/* DATING LIVE: ALBA — "Match Up" real-time game API (Vercel serverless function).
   Storage: Upstash Redis over its REST API (add the free "Upstash for Redis" integration
   in Vercel → Storage; it sets the URL and TOKEN env vars automatically).
   Locally (no env vars) it falls back to an in-memory store for testing. */

const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const TTL = 60 * 60 * 8; // rooms live 8 hours
const SIZES = [2, 4, 6];
const QN = 3; // questions per player
const LIMIT = Number(process.env.ML_LIMIT_MS) || 60000; // 60 seconds per question
const DEMO = {
  1: [
    { text: "What's your fav colour?", type: 'abcd', options: ['Shrek', 'whatever', 'I am colour blind'] },
    { text: 'What is love?', type: 'abcd', options: ['your imagination', 'I have no clue', 'need to check in the dictionary'] },
    { text: 'What do you believe in?', type: 'abcd', options: ['Santa Claus', 'money', 'myself'] }
  ],
  2: [
    { text: 'How r u?', type: 'abcd', options: ['awesome indeed', 'truly remarkable', 'alive, alive is just good enough'] },
    { text: 'When r your next travels?', type: 'abcd', options: ['when I go to the moon', 'dunno', 'in my dreams'] },
    { text: 'Why?', type: 'abcd', options: ['what', 'eh?', 'why not'] }
  ]
};

/* ---------- storage ---------- */
const mem = global.__dlMem || (global.__dlMem = new Map());
function memCmd(c) {
  const [op, k, ...a] = c.map(String);
  const now = Date.now();
  const e = mem.get(k);
  if (e && e.exp && e.exp < now) mem.delete(k);
  const cur = mem.get(k);
  switch (op.toUpperCase()) {
    case 'GET': return cur ? cur.v : null;
    case 'SET': {
      const nx = a.includes('NX'); const ex = a.indexOf('EX');
      if (nx && cur) return null;
      mem.set(k, { v: a[0], exp: ex > -1 ? now + Number(a[ex + 1]) * 1000 : 0 }); return 'OK';
    }
    case 'INCR': { const v = String(Number(cur ? cur.v : 0) + 1); mem.set(k, { v, exp: cur ? cur.exp : 0 }); return Number(v); }
    case 'HSET': { const h = cur ? cur.v : {}; let n = 0; for (let i = 0; i < a.length; i += 2) { if (!(a[i] in h)) n++; h[a[i]] = a[i + 1]; } mem.set(k, { v: h, exp: cur ? cur.exp : 0 }); return n; }
    case 'HSETNX': { const h = cur ? cur.v : {}; if (a[0] in h) return 0; h[a[0]] = a[1]; mem.set(k, { v: h, exp: cur ? cur.exp : 0 }); return 1; }
    case 'HGETALL': { const h = cur ? cur.v : {}; return Object.entries(h).flat(); }
    case 'EXPIRE': if (cur) cur.exp = now + Number(a[0]) * 1000; return cur ? 1 : 0;
    default: throw new Error('mem: ' + op);
  }
}
async function pipe(cmds) {
  if (!URL_) return cmds.map(memCmd);
  const r = await fetch(URL_.replace(/\/$/, '') + '/pipeline', {
    method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds)
  });
  if (!r.ok) throw new Error('store ' + r.status);
  const out = await r.json();
  return out.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}
const one = async c => (await pipe([c]))[0];
const hobj = arr => { const o = {}; for (let i = 0; i < (arr || []).length; i += 2) o[arr[i]] = arr[i + 1]; return o; };

/* ---------- helpers ---------- */
const K = code => ({ meta: `ml:${code}:meta`, seats: `ml:${code}:seats`, players: `ml:${code}:players`, qs: `ml:${code}:qs`, ans: `ml:${code}:ans` });
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function newCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ'; let c = ''; for (let i = 0; i < 4; i++) c += a[Math.floor(Math.random() * a.length)]; return c; }
function newId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }

async function load(code) {
  const k = K(code);
  const [meta, players, qs, ans] = await pipe([['HGETALL', k.meta], ['HGETALL', k.players], ['HGETALL', k.qs], ['HGETALL', k.ans]]);
  const m = hobj(meta);
  if (!m.size) return null;
  const P = Object.entries(hobj(players)).map(([id, j]) => Object.assign({ id }, JSON.parse(j))).sort((a, b) => a.seat - b.seat);
  const Q = hobj(qs); Object.keys(Q).forEach(id => { Q[id] = JSON.parse(Q[id]); });
  return { code, size: Number(m.size), q: Number(m.q || 0), demo: Number(m.demo || 0), meta: m, rev: m.rev == null ? -1 : Number(m.rev), host: m.host, created: Number(m.created || 0), players: P, qs: Q, ans: hobj(ans) };
}

/* questions in a mixed order, never two from the same author in a row when avoidable */
function order(room) {
  if (room.demo) return DEMO[room.demo].map((q, i) => Object.assign({ key: 'd.' + i, author: '' }, q));
  const all = [];
  room.players.forEach(p => (room.qs[p.id] || []).forEach((q, i) => all.push(Object.assign({ key: p.id + '.' + i, author: p.id }, q))));
  all.sort((a, b) => hash(room.code + a.key) - hash(room.code + b.key));
  for (let i = 1; i < all.length; i++) if (all[i].author === all[i - 1].author) {
    const j = all.findIndex((x, n) => n > i && x.author !== all[i - 1].author);
    if (j > -1) { const t = all[i]; all[i] = all[j]; all[j] = t; }
  }
  return all;
}
const same = (q, a, b) => a != null && b != null && (q.type === 'abcd' ? a === b : norm(a) !== '' && norm(a) === norm(b));

function view(room, me) {
  const N = room.size, P = room.players;
  const out = { code: room.code, size: N, me, host: room.host,
    players: P.map(p => ({ id: p.id, name: p.name, seat: p.seat, wrote: !!room.qs[p.id] })) };
  if (P.length < N) { out.phase = 'lobby'; return out; }
  if (!room.demo && P.filter(p => room.qs[p.id]).length < N) { out.phase = 'write'; out.mine = room.qs[me] || null; return out; }
  const list = order(room);
  out.total = list.length;
  if (room.q >= list.length) { out.phase = 'done'; out.results = results(room, list); return out; }
  const q = list[room.q];
  const author = P.find(p => p.id === q.author);
  const answered = P.filter(p => room.ans[p.id + '|' + q.key] != null).map(p => p.id);
  const start = Number(room.meta['t' + room.q] || Date.now());
  const left = Math.max(0, start + LIMIT - Date.now());
  const revealed = answered.length === N || room.rev === room.q || left === 0;
  out.left = revealed ? 0 : left;
  out.timeUp = left === 0 && answered.length < N && room.rev !== room.q;
  out.limit = LIMIT;
  out.demo = room.demo;
  out.phase = 'play';
  out.index = room.q;
  out.question = { key: q.key, text: q.text, type: q.type, options: q.options || null, author: author ? author.name : (room.demo ? 'DATING LIVE' : '') };
  out.answered = answered;
  out.myAnswer = room.ans[me + '|' + q.key] || null;
  out.revealed = revealed;
  if (revealed) {
    out.answers = P.map(p => ({ id: p.id, name: p.name, a: room.ans[p.id + '|' + q.key] || null }));
    const given = out.answers.filter(x => x.a != null);
    out.allSame = given.length === N && given.every(x => same(q, x.a, given[0].a));
    out.pairsNow = [];
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++)
      if (same(q, room.ans[P[i].id + '|' + q.key], room.ans[P[j].id + '|' + q.key])) out.pairsNow.push([P[i].id, P[j].id]);
  }
  return out;
}

function results(room, list) {
  const P = room.players, pairs = [];
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
    let hit = 0;
    list.forEach(q => { if (same(q, room.ans[P[i].id + '|' + q.key], room.ans[P[j].id + '|' + q.key])) hit++; });
    pairs.push({ a: P[i].id, b: P[j].id, hit, total: list.length, pct: Math.round(hit * 100 / list.length), match: hit === list.length });
  }
  pairs.sort((x, y) => y.hit - x.hit);
  const agreed = list.filter(q => { const v = P.map(p => room.ans[p.id + '|' + q.key]); return v.every(a => same(q, a, v[0])); }).map(q => q.text);
  return { pairs, agreed };
}

/* start the 60-second clock for the current question the first time anyone sees it */
async function ensureStart(room) {
  if (room.players.length < room.size) return;
  if (!room.demo && room.players.some(p => !room.qs[p.id])) return;
  const f = 't' + room.q;
  if (room.meta[f]) return;
  const now = Date.now();
  const set = await one(['HSETNX', `ml:${room.code}:meta`, f, now]);
  if (set) room.meta[f] = String(now);
  else room.meta[f] = (await one(['HGETALL', `ml:${room.code}:meta`])).reduce((v, x, i, arr) => (x === f && i % 2 === 0 ? arr[i + 1] : v), String(now));
}

/* ---------- handler ---------- */
module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const send = (s, o) => { res.statusCode = s; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  try {
    if (!URL_ && process.env.VERCEL) return send(503, { error: 'not_configured' });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const p = Object.assign({}, req.query || {}, body || {});
    const act = p.a;
    const code = clean(p.code, 4).toUpperCase();
    const me = clean(p.pid, 20);

    if (act === 'create') {
      const size = Number(p.size);
      const name = clean(p.name, 24);
      const demo = DEMO[Number(p.demo)] ? Number(p.demo) : 0;
      if (!SIZES.includes(size)) return send(400, { error: 'size' });
      if (!name) return send(400, { error: 'name' });
      for (let t = 0; t < 8; t++) {
        const c = newCode(), k = K(c), pid = newId();
        const ok = await one(['SET', `ml:${c}:lock`, '1', 'NX', 'EX', TTL]);
        if (!ok) continue;
        await pipe([
          ['HSET', k.meta, 'size', size, 'q', 0, 'host', pid, 'created', Date.now(), 'demo', demo],
          ['SET', k.seats, 1, 'EX', TTL],
          ['HSET', k.players, pid, JSON.stringify({ name, seat: 1 })],
          ['EXPIRE', k.meta, TTL], ['EXPIRE', k.players, TTL]
        ]);
        return send(200, { code: c, pid });
      }
      return send(500, { error: 'busy' });
    }

    if (!/^[A-Z]{4}$/.test(code)) return send(400, { error: 'code' });
    const k = K(code);

    if (act === 'join') {
      const room = await load(code);
      if (!room) return send(404, { error: 'noroom' });
      if (me && room.players.some(x => x.id === me)) return send(200, { code, pid: me });
      const name = clean(p.name, 24);
      if (!name) return send(400, { error: 'name' });
      if (room.players.some(x => norm(x.name) === norm(name))) return send(409, { error: 'taken' });
      const seat = await one(['INCR', k.seats]);
      if (seat > room.size) return send(409, { error: 'full' });
      const pid = newId();
      await pipe([['HSET', k.players, pid, JSON.stringify({ name, seat })]]);
      return send(200, { code, pid });
    }

    const room = await load(code);
    if (!room) return send(404, { error: 'noroom' });
    await ensureStart(room);
    const isP = room.players.some(x => x.id === me);
    if (!isP) return send(403, { error: 'notplayer' });

    if (act === 'questions') {
      if (room.players.length < room.size) return send(409, { error: 'phase' });
      if (room.qs[me]) return send(200, view(room, me));
      const arr = Array.isArray(p.questions) ? p.questions.slice(0, QN) : [];
      const qs = arr.map(q => {
        const type = q && q.type === 'abcd' ? 'abcd' : 'open';
        const o = { text: clean(q && q.text, 140), type };
        if (type === 'abcd') o.options = [0, 1, 2, 3].map(i => clean(q.options && q.options[i], 60));
        return o;
      });
      if (qs.length !== QN || qs.some(q => !q.text || (q.type === 'abcd' && q.options.some(x => !x)))) return send(400, { error: 'incomplete' });
      await pipe([['HSET', k.qs, me, JSON.stringify(qs)], ['EXPIRE', k.qs, TTL]]);
      room.qs[me] = qs;
      await ensureStart(room);
      return send(200, view(room, me));
    }

    if (act === 'answer') {
      const v = view(room, me);
      if (v.phase !== 'play' || v.question.key !== p.key) return send(409, { error: 'phase' });
      if (v.revealed) return send(200, v);
      let a;
      if (v.question.type === 'abcd') { a = String(p.answer); if (!/^[0-3]$/.test(a) || Number(a) >= v.question.options.length) return send(400, { error: 'answer' }); }
      else { a = clean(p.answer, 80); if (!a) return send(400, { error: 'answer' }); }
      await pipe([['HSET', k.ans, me + '|' + v.question.key, a], ['EXPIRE', k.ans, TTL]]);
      room.ans[me + '|' + v.question.key] = a;
      return send(200, view(room, me));
    }

    if (act === 'reveal') {
      if (me !== room.host) return send(403, { error: 'host' });
      await pipe([['HSET', k.meta, 'rev', room.q]]);
      room.rev = room.q;
      return send(200, view(room, me));
    }

    if (act === 'next') {
      const v = view(room, me);
      if (v.phase === 'play' && v.revealed && Number(p.index) === room.q) {
        const won = await one(['SET', `ml:${code}:adv:${room.q}`, '1', 'NX', 'EX', TTL]);
        if (won) { await pipe([['HSET', k.meta, 'q', room.q + 1]]); room.q += 1; await ensureStart(room); }
        else return send(200, view(await load(code), me));
      }
      return send(200, view(room, me));
    }

    return send(200, view(room, me));
  } catch (e) {
    return send(500, { error: 'server', detail: String(e && e.message || e) });
  }
};

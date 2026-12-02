/* DATING LIVE: ALBA — "Match Up" real-time game API (Vercel serverless function).
   How it plays: every player writes 3 questions and marks the answer they hope for.
   Then everyone answers everyone else's questions at the same time (60 s per question).
   Two players are a MATCH when each answered all of the other's questions exactly as hoped.
   Storage: Upstash Redis over its REST API (Vercel → Storage → "Upstash for Redis";
   it sets the URL and TOKEN env vars). Locally (no env vars) it uses an in-memory store. */

const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const TTL = 60 * 60 * 8; // rooms live 8 hours
const SIZES = [2, 4, 6];
const QN = 3; // questions per player
const LIMIT = Number(process.env.ML_LIMIT_MS) || 60000; // 60 seconds per question
const TIMEOUT = '~';

/* Demo: odd seats (Ana) own set 1, even seats (Ivo) own set 2.
   Demo round 1: set 1 hopes for A, C, C. Demo round 2: set 1 hopes for C, A, B. Set 2 always C, C, C. */
const SET1 = [
  { text: "What's your fav colour?", type: 'abcd', options: ['Shrek', 'whatever', 'I am colour blind'] },
  { text: 'What is love?', type: 'abcd', options: ['your imagination', 'I have no clue', 'need to check in the dictionary'] },
  { text: 'What do you believe in?', type: 'abcd', options: ['Santa Claus', 'money', 'myself'] }
];
const SET2 = [
  { text: 'How r u?', type: 'abcd', options: ['awesome indeed', 'truly remarkable', 'alive, alive is just good enough'] },
  { text: 'When r your next travels?', type: 'abcd', options: ['when I go to the moon', 'dunno', 'in my dreams'] },
  { text: 'Why?', type: 'abcd', options: ['what', 'eh?', 'why not'] }
];
const withKeys = (set, keys) => set.map((q, i) => Object.assign({}, q, { key: String(keys[i]) }));
const DEMO = {
  1: [withKeys(SET1, [0, 2, 2]), withKeys(SET2, [2, 2, 2])],
  2: [withKeys(SET1, [2, 0, 1]), withKeys(SET2, [2, 2, 2])]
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
  if (!cmds.length) return [];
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
const K = code => ({ meta: `ml:${code}:meta`, seats: `ml:${code}:seats`, players: `ml:${code}:players`, qs: `ml:${code}:qs`, ans: `ml:${code}:ans`, ts: `ml:${code}:ts` });
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function newCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ'; let c = ''; for (let i = 0; i < 4; i++) c += a[Math.floor(Math.random() * a.length)]; return c; }
function newId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }
const hit = (q, a) => a != null && a !== TIMEOUT && (q.type === 'abcd' ? a === q.key : norm(a) !== '' && norm(a) === norm(q.key));

async function load(code) {
  const k = K(code);
  const [meta, players, qs, ans, ts] = await pipe([['HGETALL', k.meta], ['HGETALL', k.players], ['HGETALL', k.qs], ['HGETALL', k.ans], ['HGETALL', k.ts]]);
  const m = hobj(meta);
  if (!m.size) return null;
  const P = Object.entries(hobj(players)).map(([id, j]) => Object.assign({ id }, JSON.parse(j))).sort((a, b) => a.seat - b.seat);
  const room = { code, size: Number(m.size), host: m.host, demo: Number(m.demo || 0), players: P, qs: {}, ans: hobj(ans), ts: hobj(ts) };
  const Q = hobj(qs);
  P.forEach(p => {
    if (room.demo) room.qs[p.id] = DEMO[room.demo][(p.seat - 1) % 2];
    else if (Q[p.id]) room.qs[p.id] = JSON.parse(Q[p.id]);
  });
  return room;
}

const full = room => room.players.length >= room.size;
const written = room => full(room) && room.players.every(p => room.qs[p.id]);

/* each player's queue: everyone else's questions, question 1 of each author, then question 2, then 3 */
function queue(room, pid) {
  const out = [];
  for (let i = 0; i < QN; i++) room.players.forEach(a => {
    if (a.id === pid) return;
    const q = (room.qs[a.id] || [])[i];
    if (q) out.push(Object.assign({ id: a.id + '.' + i, author: a.id, authorName: a.name }, q));
  });
  return out;
}
const answerOf = (room, pid, qid) => room.ans[pid + '|' + qid];
const current = (room, pid) => queue(room, pid).find(q => answerOf(room, pid, q.id) == null) || null;

/* start clocks and record time-outs for every player, so nobody can stall the game */
async function tick(room) {
  if (!written(room)) return;
  const now = Date.now();
  for (let guard = 0; guard < QN * 6; guard++) {
    const cmds = [];
    room.players.forEach(p => {
      const q = current(room, p.id);
      if (!q) return;
      const f = p.id + '|' + q.id, start = Number(room.ts[f] || 0);
      if (!start) { room.ts[f] = String(now); cmds.push(['HSETNX', `ml:${room.code}:ts`, f, now]); }
      else if (now - start >= LIMIT) {
        room.ans[f] = TIMEOUT; cmds.push(['HSETNX', `ml:${room.code}:ans`, f, TIMEOUT]);
        const nq = current(room, p.id);
        if (nq) { const nf = p.id + '|' + nq.id; room.ts[nf] = String(start + LIMIT); cmds.push(['HSETNX', `ml:${room.code}:ts`, nf, start + LIMIT]); }
      }
    });
    if (!cmds.length) break;
    await pipe(cmds.concat([['EXPIRE', `ml:${room.code}:ts`, TTL], ['EXPIRE', `ml:${room.code}:ans`, TTL]]));
  }
}

function view(room, me) {
  const N = room.size, P = room.players;
  const out = { code: room.code, size: N, me, host: room.host, demo: room.demo, qn: QN,
    players: P.map(p => ({ id: p.id, name: p.name, seat: p.seat, wrote: !!room.qs[p.id] })) };
  if (!full(room)) { out.phase = 'lobby'; return out; }
  if (!written(room)) { out.phase = 'write'; out.mine = room.qs[me] || null; return out; }
  const progress = P.map(p => { const qq = queue(room, p.id); return { id: p.id, done: qq.filter(q => answerOf(room, p.id, q.id) != null).length, total: qq.length }; });
  out.progress = progress;
  if (progress.every(x => x.done >= x.total)) { out.phase = 'done'; out.results = results(room); return out; }
  const mine = queue(room, me);
  out.phase = 'play';
  out.total = mine.length;
  const q = current(room, me);
  /* feedback on my last answer: did it match what the author hoped for? */
  const answered = mine.filter(x => answerOf(room, me, x.id) != null);
  const last = answered[answered.length - 1];
  if (last) {
    const a = answerOf(room, me, last.id);
    out.last = { id: last.id, text: last.text, type: last.type, options: last.options || null, author: last.authorName, mine: a === TIMEOUT ? null : a, hoped: last.key, hit: hit(last, a) };
  }
  out.index = answered.length;
  if (!q) { out.waiting = true; return out; }
  out.question = { id: q.id, text: q.text, type: q.type, options: q.options || null, author: q.authorName, authorId: q.author };
  const start = Number(room.ts[me + '|' + q.id] || Date.now());
  out.left = Math.max(0, start + LIMIT - Date.now());
  out.limit = LIMIT;
  return out;
}

function results(room) {
  const P = room.players, pairs = [];
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
    const X = P[i], Y = P[j];
    const side = (author, answerer) => (room.qs[author.id] || []).map((q, n) => {
      const a = answerOf(room, answerer.id, author.id + '.' + n);
      return { text: q.text, type: q.type, options: q.options || null, hoped: q.key, got: a == null || a === TIMEOUT ? null : a, hit: hit(q, a) };
    });
    const xy = side(X, Y), yx = side(Y, X);
    const h = xy.concat(yx).filter(r => r.hit).length, total = xy.length + yx.length;
    pairs.push({ a: X.id, b: Y.id, hit: h, total, pct: Math.round(h * 100 / total), match: h === total, aQs: xy, bQs: yx });
  }
  pairs.sort((x, y) => y.hit - x.hit);
  return { pairs };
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
          ['HSET', k.meta, 'size', size, 'host', pid, 'created', Date.now(), 'demo', demo],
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
    if (!room.players.some(x => x.id === me)) return send(403, { error: 'notplayer' });

    if (act === 'questions') {
      if (!full(room) || room.demo) return send(409, { error: 'phase' });
      if (room.qs[me]) { await tick(room); return send(200, view(room, me)); }
      const arr = Array.isArray(p.questions) ? p.questions.slice(0, QN) : [];
      const qs = arr.map(q => {
        const type = q && q.type === 'abcd' ? 'abcd' : 'open';
        const o = { text: clean(q && q.text, 140), type };
        if (type === 'abcd') { o.options = [0, 1, 2, 3].map(i => clean(q.options && q.options[i], 60)); o.key = /^[0-3]$/.test(String(q.key)) ? String(q.key) : ''; }
        else o.key = clean(q && q.key, 80);
        return o;
      });
      if (qs.length !== QN || qs.some(q => !q.text || !q.key || (q.type === 'abcd' && q.options.some(x => !x)))) return send(400, { error: 'incomplete' });
      await pipe([['HSET', k.qs, me, JSON.stringify(qs)], ['EXPIRE', k.qs, TTL]]);
      room.qs[me] = qs;
      await tick(room);
      return send(200, view(room, me));
    }

    await tick(room);

    if (act === 'answer') {
      const q = current(room, me);
      if (!q || q.id !== p.qid) return send(200, view(room, me));
      let a;
      if (q.type === 'abcd') { a = String(p.answer); if (!/^[0-3]$/.test(a) || Number(a) >= q.options.length) return send(400, { error: 'answer' }); }
      else { a = clean(p.answer, 80); if (!a) return send(400, { error: 'answer' }); }
      const f = me + '|' + q.id;
      const set = await one(['HSETNX', k.ans, f, a]);
      if (set) room.ans[f] = a;
      await pipe([['EXPIRE', k.ans, TTL]]);
      await tick(room);
      return send(200, view(room, me));
    }

    return send(200, view(room, me));
  } catch (e) {
    return send(500, { error: 'server', detail: String(e && e.message || e) });
  }
};

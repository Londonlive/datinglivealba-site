/* DATING LIVE: ALBA — "Match Up" real-time game API (Vercel serverless function).
   Game logic lives in lib/match-core.js.
   Storage: Upstash Redis (Vercel → Storage → "Upstash for Redis" sets the env vars).
   Without it, the API answers 503 not_configured and the page switches to peer-to-peer mode,
   where the host's browser runs the same game logic. Locally (not on Vercel) it uses memory. */
const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const core = require('../lib/match-core.js')({ url, token, limit: process.env.ML_LIMIT_MS, mem: global.__dlMem || (global.__dlMem = new Map()) });

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const send = (s, o) => { res.statusCode = s; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  if (!url && process.env.VERCEL) return send(503, { error: 'not_configured' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const [s, o] = await core.handle(Object.assign({}, req.query || {}, body || {}));
  send(s, o);
};

// Leaderboard server for Ice Drive. Node stdlib only: node server/board.js
// Same API the game calls (js/board-local.js forwards to it when ICE_BOARD is set):
//   GET  /drive-board?l=<board>   -> { top: [{ n, t, p, d }] }      boards: easy, mid, hard, saf-easy, saf-mid, saf-hard
//   GET  /drive-board?g=<level>   -> { tr }                         leader's ghost (slalom)
//   POST /drive-board { l, name, in, t, tr } -> { top, rank }
// Slalom anti-cheat: the client's time, penalties and ghost are ignored. The server replays the recorded key presses
// ("in": [step, gas | left<<1 | right<<2] at every change, from the first countdown step) through a step-exact copy
// of the game physics (sim.js) and takes time, penalties and ghost from that. A forged time cannot pass; a bot that
// presses keys can (it is a real run).
// ponytail: safari is not replayed yet (animals use Math.random per render frame): its time is taken as sent, in range.
// Env: PORT (8080), DATA (./data/board.json), ORIGIN (allowed CORS origins, comma-separated).
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { world, run, P } = require('./sim.js');

const PORT = +process.env.PORT || 8080, DATA = process.env.DATA || path.join(__dirname, 'data', 'board.json');
const ORIGINS = (process.env.ORIGIN || 'https://zlobinanton.ovh,http://zlobinanton.ovh').split(',');
const SLALOM = ['easy', 'mid', 'hard'], BOARDS = SLALOM.concat(SLALOM.map(l => 'saf-' + l)), TOP = 10;
// engines: same numbers as ENG in js/drive.js. Board key: <board> for std, <board>-<engine> otherwise
const ENG = { std: { thrust: 2.2, spool: 2.5 }, pro: { thrust: 3.2, spool: 3 }, rk: { thrust: 4.6, spool: 3.5 } };
const key = (l, e) => BOARDS.includes(l) && Object.hasOwn(ENG, e || 'std') ? l + (e && e !== 'std' ? '-' + e : '') : null;
const W = Object.fromEntries(SLALOM.map(l => [l, world(l)]));
const MAX_STEPS = 300 * 120, MAX_BODY = 512 * 1024;
const r2 = v => Math.round(v * 100) / 100;

let board = {};
try { board = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch (e) { /* first start */ }
function save() {
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  fs.writeFileSync(DATA + '.tmp', JSON.stringify(board));
  fs.renameSync(DATA + '.tmp', DATA);
}

// replay key presses; null if the input is malformed or the run does not finish
function replay(level, inp, e) {
  if (!Array.isArray(inp) || !inp.length || inp.length > 20000) return null;
  let prev = -1;
  for (const e of inp) {
    if (!Array.isArray(e) || !Number.isInteger(e[0]) || !Number.isInteger(e[1]) || e[0] <= prev || e[0] > MAX_STEPS || e[1] < 0 || e[1] > 7) return null;
    prev = e[0];
  }
  let i = 0, n = 0, m = 0;
  const p0 = { thrust: P.thrust, spool: P.spool };
  Object.assign(P, ENG[e || 'std']);
  const r = run(level, o => {
    while (i < inp.length && inp[i][0] <= n) m = inp[i++][1];
    o.keys.gas = !!(m & 1); o.keys.left = !!(m & 2); o.keys.right = !!(m & 4); n++;
  }, { world: W[level], tMax: MAX_STEPS / 120 + 3, trace: true });
  Object.assign(P, p0);
  if (!r.ok) return null;
  const tr = [[0, 0, 0, 0]].concat(r.trace.map(q => [r2(q[0]), r2(q[1]), r2(q[2]), Math.round(q[3] * 1000) / 1000]));
  return { t: r.t, pen: r.pen, tr };
}

const hits = new Map();   // ip -> last POST time
function limited(ip) {
  const now = Date.now(), last = hits.get(ip) || 0;
  hits.set(ip, now);
  if (hits.size > 10000) hits.clear();
  return now - last < 3000;
}

function submit(b, ip) {
  const l = String(b.l), k = key(l, b.e && String(b.e)), name = String(b.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  if (!k || !name) return [400, { error: 'Плохой запрос' }];
  if (limited(ip)) return [429, { error: 'Не так часто' }];
  let row;
  if (SLALOM.includes(l)) {
    const r = replay(l, b.in, b.e);
    if (!r) return [422, { error: 'Заезд не сходится' }];
    row = { n: name, t: r2(r.t + r.pen), p: r.pen, tr: r.tr };
  } else {
    const t = +b.t;
    if (!(t > 10 && t < 3600)) return [400, { error: 'Плохое время' }];
    row = { n: name, t: r2(t), p: 0 };
  }
  row.d = new Date().toISOString().slice(0, 10);
  let list = (board[k] || []).concat([row]).sort((a, c) => a.t - c.t).slice(0, TOP);
  list.forEach((e, k) => { if (k) delete e.tr; });   // ghost only for the leader
  board[k] = list; save();
  return [200, { top: list.map(({ n, t, p, d }) => ({ n, t, p, d })), rank: list.indexOf(row) + 1 }];
}

const server = http.createServer((req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ORIGINS.includes(req.headers.origin) ? req.headers.origin : ORIGINS[0], 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' });
    res.end(JSON.stringify(obj));
  };
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/drive-board') return send(404, { error: 'not found' });
  if (req.method === 'OPTIONS') return send(204, {});
  if (req.method === 'GET') {
    const q = u.searchParams, k = key(q.get('g') || q.get('l'), q.get('e'));
    if (!k) return send(400, { error: 'board' });
    if (q.get('g')) { const top = board[k] || []; return send(200, { tr: top[0] && top[0].tr || null }); }
    return send(200, { top: (board[k] || []).map(({ n, t, p, d }) => ({ n, t, p, d })) });
  }
  if (req.method !== 'POST') return send(405, { error: 'method' });
  let body = '', size = 0;
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { send(413, { error: 'too big' }); req.destroy(); } else body += c; });
  req.on('end', () => {
    if (size > MAX_BODY) return;
    let b; try { b = JSON.parse(body); } catch (e) { return send(400, { error: 'json' }); }
    const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress);   // set by the proxy (NPM); X-Forwarded-For carries what the client sent
    const [code, obj] = submit(b, ip);
    send(code, obj);
  });
});

if (require.main === module) server.listen(PORT, () => console.log('board on :' + PORT));
module.exports = { replay, submit };

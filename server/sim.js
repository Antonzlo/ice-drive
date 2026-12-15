// Headless port of the race physics from narwall.ru/js/drive.js (phys(), course, rocks, snow, water, gate poles, arcs).
// Same formulas, no rendering. Used to tune the autopilot; the real run happens in the game.
// Field poles (marker sticks, -2% speed on hit) are in too: with fixed steps the sim has to match the game exactly.
// ponytail: a broken field pole stays broken for the whole run; in the game it comes back if its cell leaves view and returns.
'use strict';
const P = { thrust: 2.2, drag: 0.0044, roll: 0.15, rollSnow: 1.0, snowDrag: 0.068, grip: 0.5, gripSnow: 3.5, planeOn: 6.5, planeOff: 5,
  waterDrag: 0.184, waterStop: 0.15, waterStopC: 1.5, hump: 1.7, ledge: 1.9, gripWater: 3, yaw: 1.3, spool: 2.5, bounce: 0.3 };
const CELL = 16, ZONE = 40;
const HULL = [[0.7, 0.75], [-0.7, 0.75]];
const LEVELS = {
  easy: { n: 8, step: 40, w: 10, o0: 5, o1: 4, seed: 1 },
  mid: { n: 12, step: 34, w: 7, o0: 8, o1: 6, seed: 0 },
  hard: { n: 16, step: 28, w: 5, o0: 10, o1: 6, seed: 2 }
};
function rnd(ix, iz, k) { const v = Math.sin(ix * 127.1 + iz * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); }
function soft(a, b, v) { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); }
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}
function cross(ax, az, bx, bz, cx, cz, dx, dz) {
  function o(px, pz, qx, qz, rx, rz) { return (qx - px) * (rz - pz) - (qz - pz) * (rx - px); }
  return o(ax, az, bx, bz, cx, cz) * o(ax, az, bx, bz, dx, dz) < 0 && o(cx, cz, dx, dz, ax, az) * o(cx, cz, dx, dz, bx, bz) < 0;
}

function world(level) {
  const L = LEVELS[level], COURSE = [];
  for (let i = 0; i <= L.n + 1; i++) {
    const end = i === 0 || i === L.n + 1, z = end ? 0 : (i % 2 ? 1 : -1) * (L.o0 + rnd(i, L.seed, 90) * L.o1);
    COURSE.push({ x: 15 + i * L.step, z, w: end ? 10 : L.w, kind: i === 0 ? 'start' : i === L.n + 1 ? 'finish' : 'gate' });
  }
  function nearCourse(x, z, m) {
    for (let i = 0; i < COURSE.length; i++) {
      const g = COURSE[i];
      if (Math.hypot(x - g.x, z - g.z) < g.w / 2 + m) return true;
      if (i && segDist(x, z, COURSE[i - 1].x, COURSE[i - 1].z, g.x, g.z) < 3 + m) return true;
    }
    return segDist(x, z, 0, 0, COURSE[0].x, 0) < 3 + m;
  }
  function zoneSpec(ix, iz) {
    const k = rnd(ix, iz, 50), cx = (ix + 0.5) * ZONE, cz = (iz + 0.5) * ZONE;
    const start = Math.abs(ix + 0.5) < 1.5 && Math.abs(iz + 0.5) < 1.5;
    let z = null;
    if (k < 0.45) {
      const S = 10 + rnd(ix, iz, 51) * 12, sx = 0.8 + rnd(ix, iz, 52) * 0.5;
      z = { snow: true, S, sx, rot: rnd(ix, iz, 53) * 3.14, ext: S * Math.max(1, sx) };
    } else if (k < 0.75 && !start) {
      const W0 = 9 + rnd(ix, iz, 54) * 6, f1 = rnd(ix, iz, 55) * 6.283, f2 = rnd(ix, iz, 56) * 6.283;
      z = { water: true, rf: t => W0 * (1 + 0.16 * Math.sin(3 * t + f1) + 0.09 * Math.sin(5 * t + f2)), ext: W0 * 1.25 + 0.3 };
    }
    if (!z) return null;
    const off = Math.max(0, ZONE / 2 - z.ext);
    z.x = cx + (rnd(ix, iz, 57) - 0.5) * 2 * off; z.z = cz + (rnd(ix, iz, 58) - 0.5) * 2 * off;
    return z;
  }
  function inWater(x, z, m) {
    const bx = Math.floor(x / ZONE), bz = Math.floor(z / ZONE);
    for (let ix = bx - 1; ix <= bx + 1; ix++) for (let iz = bz - 1; iz <= bz + 1; iz++) {
      const w = zoneSpec(ix, iz);
      if (w && w.water && Math.hypot(x - w.x, z - w.z) < w.rf(Math.atan2(-(z - w.z), x - w.x)) + m) return true;
    }
    return false;
  }
  function rockSpec(ix, iz) {
    const cx = (ix + 0.5) * CELL, cz = (iz + 0.5) * CELL, ox = (rnd(ix, iz, 1) - 0.5) * CELL * 0.5, oz = (rnd(ix, iz, 2) - 0.5) * CELL * 0.5;
    const start = Math.abs(ix + 0.5) < 2 && Math.abs(iz + 0.5) < 2, R = 1 + rnd(ix, iz, 3) * 1.6;
    if (rnd(ix, iz, 0) < 0.3 && !start && !inWater(cx + ox, cz + oz, R + 1) && !nearCourse(cx + ox, cz + oz, R)) return { x: cx + ox, z: cz + oz, r: R * 0.85 };
    return null;
  }
  const xMax = COURSE[COURSE.length - 1].x + 60, rocks = [], snows = [], waters = [], fpoles = [];
  for (let ix = Math.floor(-60 / CELL); ix <= Math.ceil(xMax / CELL); ix++) for (let iz = -10; iz <= 10; iz++) {
    const r = rockSpec(ix, iz); if (r) rocks.push(r);
    if (rnd(ix, iz, 8) < 0.5) {
      const cx = (ix + 0.5) * CELL, cz = (iz + 0.5) * CELL, px = (rnd(ix, iz, 10) - 0.5) * CELL * 0.9, pz = (rnd(ix, iz, 11) - 0.5) * CELL * 0.9;
      const bad = (r && Math.hypot(cx + px - r.x, cz + pz - r.z) < r.r + 0.8) || inWater(cx + px, cz + pz, 0.8) || nearCourse(cx + px, cz + pz, 0.5);
      if (!bad) fpoles.push({ x: cx + px, z: cz + pz });
    }
  }
  for (let ix = -2; ix <= Math.ceil(xMax / ZONE); ix++) for (let iz = -4; iz <= 4; iz++) {
    const z = zoneSpec(ix, iz); if (!z) continue;
    if (z.snow) snows.push(z); else waters.push({ x: z.x, z: z.z, rf: z.rf, r: z.ext });
  }
  const arcCols = [], gpoles = [];
  COURSE.forEach((cg, gi) => {
    if (cg.kind !== 'gate') { arcCols.push({ x: cg.x, z: cg.z - cg.w / 2, r: 0.38 }, { x: cg.x, z: cg.z + cg.w / 2, r: 0.38 }); return; }
    [-1, 1].forEach(sd => gpoles.push({ gi, x: cg.x, z: cg.z + sd * cg.w / 2 }));
  });
  return { COURSE, rocks, snows, waters, arcCols, gpoles, fpoles };
}

// run one race; bot(o) sets o.keys like the in-game hook. Returns { t, pen, tot, ok, gates, trace }
function run(level, bot, opt) {
  opt = opt || {};
  // drive.js v=1797280796: fixed physics step H = 1/120, countdown 3 s (boat held, heading frozen, gas and rudder live),
  // clock = steps × H from «Вперёд!», gates and gate poles checked every step
  const W = opt.world || world(level), dt = 1 / 120, tMax = opt.tMax || 120;
  // opt.s, opt.race, opt.keys: start from a live state (prediction in the extension); opt.steps: stop after that many; opt.path: gets x, z, gas per step
  const s = Object.assign({ x: 0, z: 0, psi: 0, vx: 0, vz: 0, r: 0, thr: 0, steer: 0, snow: 0, wet: 0, plane: 0, out: false }, opt.s);
  const keys = Object.assign({ gas: false, left: false, right: false }, opt.keys);
  const race = Object.assign({ st: 'ready', t: 0, k: 0, next: 0, pen: 0, hold: 3 }, opt.race);
  let left = opt.steps || Infinity;
  const gates = W.COURSE.map(cg => ({ cg }));
  const broken = new Set(), fbroken = new Set(), trace = [];
  let T = 0, hits = 0, clear = Infinity, wetT = 0, snowT = 0;   // wetT, snowT: seconds spent in water / snow (weighted by depth), for search shaping
  while (T < tMax && left-- > 0) {
    T += dt;
    bot({ s, race, gates, COURSE: W.COURSE, keys, dt, snows: W.snows, waters: W.waters, level });
    const tg = keys.gas ? 1 : 0, st = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    s.thr += (tg - s.thr) * Math.min(1, dt * P.spool);
    s.steer += (st - s.steer) * Math.min(1, dt * 2.5);
    let sn = 0;
    for (const c of W.snows) {
      const dx = s.x - c.x, dz = s.z - c.z; if (Math.abs(dx) > 40 || Math.abs(dz) > 40) continue;
      const cs = Math.cos(c.rot), si = Math.sin(c.rot);
      const d = Math.hypot((dx * cs - dz * si) / (c.S * c.sx), (dx * si + dz * cs) / c.S);
      sn = Math.max(sn, soft(0.85, 0.55, d));
    }
    s.snow = sn;
    let wet = 0;
    for (const c of W.waters) {
      const dx = s.x - c.x, dz = s.z - c.z, d = Math.hypot(dx, dz);
      if (d < c.r + 0.5) { const r = c.rf(Math.atan2(-dz, dx)); wet = Math.max(wet, soft(r + 0.25, r - 0.25, d)); }
    }
    const was = s.wet; s.wet = wet; sn *= 1 - wet; wetT += wet * dt; snowT += sn * dt;
    const sp1 = Math.hypot(s.vx, s.vz);
    if (wet < 0.05) s.plane = sp1 > P.planeOn ? 1 : 0;
    else if (s.plane && sp1 < P.planeOff) s.plane = 0; else if (!s.plane && sp1 > P.planeOn) s.plane = 1;
    if (wet < was) s.out = true; else if (wet > was) s.out = false;
    let fx = Math.cos(s.psi), fz = -Math.sin(s.psi);
    let vf = s.vx * fx + s.vz * fz, vs = -s.vx * fz + s.vz * fx;
    const av = Math.abs(vf), wr = s.plane ? P.waterDrag * av : P.hump * (av / 4) * Math.exp(1 - av / 4);
    let a = P.thrust * s.thr - P.drag * vf * av - wet * wr * Math.sign(vf) - P.snowDrag * sn * vf;
    const ledge = !s.plane && s.out && wet > 0.02 && wet < 0.98 ? P.ledge : 0;
    const off = wet * (1 - s.thr);
    a -= off * P.waterStop * vf * av;
    const fr = (P.roll + (P.rollSnow - P.roll) * sn) * (1 - wet) + ledge + off * P.waterStopC;
    if (Math.abs(vf) <= fr * dt) vf = 0; else vf -= Math.sign(vf) * fr * dt;
    vf += a * dt;
    vs *= Math.exp(-((P.grip + (P.gripSnow - P.grip) * sn) * (1 - wet) + P.gripWater * wet) * dt);
    s.vx = vf * fx - vs * fz; s.vz = vf * fz + vs * fx;
    const flow = 0.85 * s.thr + 0.15 * Math.min(1, Math.abs(vf) / 15);
    s.r += (-s.steer * P.yaw * flow - s.r) * Math.min(1, dt * (0.4 + 1.6 * flow + 2 * sn + 2 * wet));
    if (race.hold > 0) { s.vx = s.vz = s.r = 0; }
    s.psi += s.r * dt;
    const x0 = s.x, z0 = s.z;
    s.x += s.vx * dt; s.z += s.vz * dt;
    if (opt.path) opt.path.push(s.x, s.z, keys.gas ? 1 : 0);
    fx = Math.cos(s.psi); fz = -Math.sin(s.psi);
    for (const c of W.cols || (W.cols = W.rocks.concat(W.arcCols))) {
      if (Math.abs(c.x - s.x) > 6 || Math.abs(c.z - s.z) > 6) continue;
      for (const hc of HULL) {
        const px = s.x + fx * hc[0], pz = s.z + fz * hc[0], dx = px - c.x, dz = pz - c.z, d = Math.hypot(dx, dz), m = c.r + hc[1];
        if (d >= m || d < 1e-6) continue;
        const nx = dx / d, nz = dz / d, vn = s.vx * nx + s.vz * nz;
        s.x += nx * (m - d); s.z += nz * (m - d);
        if (vn < 0) {
          s.vx -= (1 + P.bounce) * vn * nx; s.vz -= (1 + P.bounce) * vn * nz; s.vx *= 0.8; s.vz *= 0.8;
          s.r += (fx * nz - fz * nx) * vn * 0.15 * Math.sign(hc[0]); hits++;
        }
      }
    }
    for (let i = 0; i < W.fpoles.length; i++) {   // field poles: break, -2% speed
      const pl = W.fpoles[i]; if (fbroken.has(i) || Math.abs(pl.x - s.x) > 3 || Math.abs(pl.z - s.z) > 3) continue;
      for (const hc of HULL) {
        if (fbroken.has(i) || Math.hypot(s.x + fx * hc[0] - pl.x, s.z + fz * hc[0] - pl.z) > hc[1] + 0.05) continue;
        fbroken.add(i); s.vx *= 0.98; s.vz *= 0.98;
      }
    }
    // race: timer, gate crossing, gate poles
    if (race.hold > 0) { race.hold -= dt; if (race.hold <= 0) { race.st = 'run'; race.t = 0; race.k = 0; } }
    if (race.st === 'run') {
      race.k++; race.t = race.k * dt;
      if (opt.trace && race.k % 12 === 0) trace.push([race.t, s.x, s.z, s.psi, s.vx, s.vz, s.thr, s.steer]);   // same samples as the game record
    }
    const g = gates[race.next];
    if (g && cross(x0, z0, s.x, s.z, g.cg.x, g.cg.z - g.cg.w / 2, g.cg.x, g.cg.z + g.cg.w / 2)) {
      if (race.next === 0) { /* start arc: just a split now */ }
      else if (race.next === gates.length - 1) { race.st = 'done'; race.next++; return { t: race.t, pen: race.pen, tot: race.t + race.pen, ok: true, gates: race.next, hits, clear, wetT, snowT, trace }; }
      race.next++;
    }
    for (let i = 0; i < W.gpoles.length; i++) {
      const pl = W.gpoles[i]; if (broken.has(i) || Math.abs(pl.x - s.x) > 3) continue;
      for (const hc of HULL) {
        const gap = Math.hypot(s.x + fx * hc[0] - pl.x, s.z + fz * hc[0] - pl.z) - hc[1] - 0.06;
        if (gap > 0 && gap < clear && !broken.has(i)) clear = gap;   // closest clean pass to any gate pole (for a safety margin in tuning)
        if (broken.has(i) || gap > 0) continue;
        broken.add(i); if (race.st === 'run') race.pen += 2;
      }
    }
  }
  return { t: race.t, pen: race.pen, tot: Infinity, ok: false, gates: race.next, hits, wetT, snowT, x: s.x, z: s.z, trace };
}

module.exports = { world, run, LEVELS, P };

// Autopilot (TAS button) and input overlay. drive.js calls window.__aeroHook at the top of every physics step;
// the bot only sets the same key flags the arrow keys set. Built from extension/inject.js in
// https://github.com/Antonzlo/ice-drive-tas (bots, physics copy, tuning).
(function () {
  'use strict';

  // ---------- autopilot ----------
  // BOT:BEGIN (v6/bot.js, written by v6/export.js)
  // v6 (v5 plus lx): follow the game's drawn line (pure pursuit) with a speed plan from its curvature.
  // Line: centripetal Catmull-Rom through start, each gate shifted toward the inner pole of the turn (game rule: w/2 - 1.2)
  // plus C.g[j][0] metres of tuning, and a 20 m run-out, as in drive.js makeLine.
  // Speed: allowed v at each point ahead = sqrt(alat * a[j] / curvature), limited by braking: v^2 <= v_ahead^2 + 2 * dec * dist.
  // Gas while speed is under the plan and the boat points roughly along its wanted velocity; otherwise coast.
  //   C.g[j] = [doff, a]   doff: extra lateral shift at gate j (m); a: corner-speed scale near gate j
  //   globals: la0, la1 (lookahead = la0 + la1 * speed, m), alat, dec, vmax, kp, kd, cg, pre
  //   lx: extra lookahead per metre off the line (approach angle to the line at most atan(1 / lx))
  function makeBot(C) {
    function wrap(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
    var L = null, idx = 0;
    function build(gs) {
      var P = [[0, 0]], gArc = [], i, k;
      for (i = 0; i < gs.length; i++) {
        var g = gs[i].cg, a = i > 0 ? gs[i - 1].cg : null, b = i + 1 < gs.length ? gs[i + 1].cg : null, off = 0;
        if (a && b) { var cr = (g.x - a.x) * (b.z - g.z) - (g.z - a.z) * (b.x - g.x); off = (cr > 0 ? 1 : cr < 0 ? -1 : 0) * (g.w / 2 - 1.2); }
        var lim = g.w / 2 - 0.7; off = Math.max(-lim, Math.min(lim, off + (C.g[i] ? C.g[i][0] : 0)));
        P.push([g.x, g.z + off]);
      }
      var last = gs[gs.length - 1].cg; P.push([last.x + 20, last.z]);
      var Q = [[2 * P[0][0] - P[1][0], 2 * P[0][1] - P[1][1]]].concat(P, [[2 * P[P.length - 1][0] - P[P.length - 2][0], 2 * P[P.length - 1][1] - P[P.length - 2][1]]]);
      function td(p, q) { return Math.sqrt(Math.hypot(q[0] - p[0], q[1] - p[1])) || 1e-4; }
      function lerp(p, q, ta, tb, t) { return [((tb - t) * p[0] + (t - ta) * q[0]) / (tb - ta), ((tb - t) * p[1] + (t - ta) * q[1]) / (tb - ta)]; }
      var pts = [], gi = [];
      for (i = 1; i + 2 < Q.length; i++) {
        var p0 = Q[i - 1], p1 = Q[i], p2 = Q[i + 1], p3 = Q[i + 2], t1 = td(p0, p1), t2 = t1 + td(p1, p2), t3 = t2 + td(p2, p3);
        var n = Math.max(4, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.5));
        for (k = 0; k < n; k++) {
          var t = t1 + (t2 - t1) * k / n;
          var A1 = lerp(p0, p1, 0, t1, t), A2 = lerp(p1, p2, t1, t2, t), A3 = lerp(p2, p3, t2, t3, t);
          var B1 = lerp(A1, A2, 0, t2, t), B2 = lerp(A2, A3, t1, t3, t);
          pts.push(lerp(B1, B2, t1, t2, t)); gi.push(i - 1);   // gi: index into P of the segment start; P[j+1] is gate j
        }
      }
      pts.push(P[P.length - 1]); gi.push(P.length - 2);
      var s = [0], kap = [0];
      for (i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      for (i = 1; i + 1 < pts.length; i++) {
        var h1 = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]), h2 = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0]);
        kap.push(Math.abs(wrap(h2 - h1)) / Math.max(1e-3, (s[i + 1] - s[i - 1]) / 2));
      }
      kap.push(0);
      // smooth curvature a little: the sampled spline is noisy at knots
      var ks = kap.map(function (v, j) { var a0 = 0, c = 0; for (var q = Math.max(0, j - 3); q <= Math.min(kap.length - 1, j + 3); q++) { a0 += kap[q]; c++; } return a0 / c; });
      // gate j sits at P index j+1: arc index where each gate is reached
      for (i = 0; i < gs.length; i++) { for (k = 0; k < pts.length && pts[k][0] < gs[i].cg.x; k++); gArc.push(k); }
      // planned speed: curvature limit, then backward pass for braking
      var v = ks.map(function (kk, j) {
        var g = Math.min(gs.length - 1, Math.max(0, gi[j])), sc = C.g[g] ? C.g[g][1] : 1;
        return Math.min(C.vmax, Math.sqrt(C.alat * sc / Math.max(1e-4, kk)));
      });
      for (i = v.length - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * C.dec * (s[i + 1] - s[i])));
      return { pts: pts, s: s, v: v, gArc: gArc };
    }
    var f = function (o) {
      var st = o.s, race = o.race, k = o.keys, gs = o.gates;
      if (!L) L = build(gs);
      if (race.st === 'done') { k.gas = k.left = k.right = false; return; }
      if (race.hold > 0) { k.gas = true; k.right = (C.pre || 0) > st.steer; k.left = !k.right; return; }
      // nearest line point, searched forward only and not past the next gate (a missed gate pulls the aim back to it)
      var nx = Math.min(race.next, gs.length - 1), hi = Math.min(L.pts.length - 1, L.gArc[nx] + 10), best = 1e9, j;
      for (j = Math.max(0, idx - 5); j <= Math.min(hi, idx + 60); j++) {
        var d = Math.hypot(L.pts[j][0] - st.x, L.pts[j][1] - st.z); if (d < best) { best = d; idx = j; }
      }
      if (idx > hi) idx = hi;
      var sp = Math.hypot(st.vx, st.vz), la = C.la0 + C.la1 * sp, t = idx;
      while (t < L.pts.length - 1 && L.s[t] - L.s[idx] < la + (C.lx || 0) * best) t++;   // off the line: aim further ahead, so the boat merges forward instead of heading straight at it
      var tx = L.pts[t][0], tz = L.pts[t][1], vp = L.v[idx];
      var dx = tx - st.x, dz = tz - st.z, dl = Math.hypot(dx, dz) || 1;
      var ex = dx / dl * vp - st.vx, ez = dz / dl * vp - st.vz;   // velocity error toward the aim point at planned speed
      var want = Math.hypot(ex, ez) > 0.3 ? Math.atan2(-ez, ex) : Math.atan2(-dz, dx);
      var e = wrap(want - st.psi);
      var u = Math.max(-1, Math.min(1, -(C.kp * e - C.kd * st.r)));
      k.right = u > st.steer; k.left = !k.right;
      k.gas = (sp < vp && Math.cos(e) > C.cg) || sp < 4;   // rudder needs prop wash
    };
    // for the extension: the planned line (to draw it) and a copy of this bot in its current state (to predict ahead)
    f.plan = function () { return L && { pts: L.pts, v: L.v, idx: idx }; };
    f.fork = function () { var b = makeBot(C); b.seed(L, idx); return b; };
    f.seed = function (l, i) { L = l; idx = i; };
    return f;
  }
  // BOT:END
  // tuned in a headless copy of the game physics (github: aero-tas), checked in the real game
  // PARAMS:BEGIN (written by v6/export.js)
  var PARAMS = {
    easy: { v: 'v6', sim: 30.79, C: {"g":[[2.9066940340850014,2.4621541122208135],[-0.4632607126297712,0.9701291723014456],[1.8236590029921662,3.384274455863179],[-0.41198260158392724,4],[0.11134978182211044,2.082779742306928],[-0.0826634787780529,2.061233374015534],[0.08084378201553781,2.9767596139711134],[-1.3647533508132932,0.7960390213467371],[0.33524173875117763,3.049108162945187],[-3,0.6516330604770371]],"la0":10.444458778563169,"la1":0.021151863944787463,"alat":31.104567924567693,"dec":26.74309931516068,"vmax":22.235252173647865,"kp":10,"kd":1.2824408777348888,"cg":-0.6195584354013235,"pre":0.5376910130436026,"lx":1.9448339589568013} },
    mid: { v: 'v6', sim: 62.87, C: {"g":[[1.8441768690497506,1.0599745511882839],[1.0740995837348049,1.797267835974352],[2.5239589996561214,2.55257712829],[-2.592679669155126,1.8252106594318538],[-1.7707054279421948,0.4881371604377111],[2.1676198433375076,3.825268096851311],[0.14771530669541813,0.49045463617586266],[-1.6189995723445911,2.074088450720572],[2.3049360856716214,2.1777776181110093],[1.2240010473523293,4],[2.321087586577558,3.5407999095543286],[-2.774096809594939,0.493459540280726],[-0.5053192939494358,1.9335541384525339],[-3,2.0749752467586555]],"la0":14.886870547950673,"la1":0.23692263818319076,"alat":22.891936414903935,"dec":22.250314352593794,"vmax":16.50307112582171,"kp":2.922384701990469,"kd":1.6141261551129287,"cg":0.1969422115536602,"pre":-0.5696428571500083,"lx":0} },
    hard: { v: 'v6', sim: 116.91, C: {"g":[[-0.16312626775499725,0.8999421038608723],[-0.4687811736617153,1.950146641302922],[0.38831031697723556,0.7749756344151568],[0.12137360662285866,2.3903873939762756],[-0.01449715889268419,0.995458112409086],[-2.721741272747395,0.7724447180500462],[0.08636489105241602,1.0234954036020187],[-2.0113763169112504,3.8470932698399265],[0.22295531776405653,1.0594245582532256],[-0.692857377982166,1.0255439692617132],[-0.6529824296259239,1.0039708944819732],[-1.5459631606032904,3.0888409167732305],[0.8926120546286054,0.489102538421798],[-1.7833163256493012,0.5971280278005301],[1.0676158876752566,2.7616287961730865],[-1.7333170963606415,0.4576255472105115],[1.899343640035645,4],[-2.9861342638293906,3.7348595786666774]],"la0":2.4504246672780368,"la1":0.770827987171164,"alat":30.24904827715552,"dec":3.0333197659968025,"vmax":50.66484583812991,"kp":8.718815808415561,"kd":0.6148918407107199,"cg":0.23003209781590037,"pre":-0.4000774044869829,"lx":0.03651206891355667} }
  };
  // PARAMS:END

  // SIM:BEGIN (v6/sim.js, written by v6/export.js)
  var SIM = (function () {
    // Headless port of the race physics from narwall.ru/js/drive.js (phys(), course, rocks, snow, water, gate poles, arcs).
    // Same formulas, no rendering. Used to tune the autopilot; the real run happens in the game.
    // Field poles (marker sticks, -2% speed on hit) are in too: with fixed steps the sim has to match the game exactly.
    // ponytail: a broken field pole stays broken for the whole run; in the game it comes back if its cell leaves view and returns.
    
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
    return { world: world, run: run };
  })();
  // SIM:END

  // SAF:BEGIN (saf/bot.js and saf/best-*.json, written by v6/export.js)
  // Safari autopilot: pick up every penguin, keep away from bears.
  // Route: C.order if given (tune.js searches it by sim time), else nearest neighbour over penguin homes, then 2-opt; a leg costs its length plus C.bp metres for
  // every bear home closer than its sight radius to the leg (bears wander about 25 m round home).
  // Driving (v4 style): aim at the live position of the next penguin, slide the aim toward the one after within C.look m,
  // want speed sqrt(v0^2 + 2 * dec * distance) capped at vmax, steer the velocity onto it. Bears closer than C.ra push the
  // wanted velocity away with weight C.ga (chasing bears count double).
  //   C: kp, kd, cg, vmax, v0, dec, look, cut, ra, ga (chasing bears), bm, br, bg, vin (walking bears), bp, rr, rg (rocks: o.rocks)
  function makeSafBot(C) {
    C = Object.assign({ ea: 0.6, vs: 0, rr: 4, rg: 2, rt: 0.5, rw: 1.8, bm: 3, br: 12, bg: 2, vin: 12, kt: 0.3 }, C);   // params added after a level was tuned
    function wrap(a) { while (a > Math.PI) { a -= 2 * Math.PI; } while (a < -Math.PI) { a += 2 * Math.PI; } return a; }
    var SEE = { easy: 20, mid: 25, hard: 32 }, order = null;
    function segDist(px, pz, ax, az, bx, bz) {
      var dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(px - ax - dx * t, pz - az - dz * t);
    }
    function plan(sf, see) {
      var P = sf.pens.map(function (p) { return [p.hx, p.hz]; }), B = sf.bears.map(function (b) { return [b.hx, b.hz]; });
      function cost(a, b) {
        var c = Math.hypot(b[0] - a[0], b[1] - a[1]);
        B.forEach(function (h) { if (segDist(h[0], h[1], a[0], a[1], b[0], b[1]) < see + 10) { c += C.bp; } });
        return c;
      }
      var left = P.map(function (_, i) { return i; }), r = [], at = [0, 0];
      while (left.length) {
        var bi = 0;
        for (var j = 1; j < left.length; j++) { if (cost(at, P[left[j]]) < cost(at, P[left[bi]])) { bi = j; } }
        r.push(left[bi]); at = P[left[bi]]; left.splice(bi, 1);
      }
      var pt = function (k) { return k < 0 ? [0, 0] : P[r[k]]; }, better = true;
      while (better) {   // 2-opt on an open path from the start
        better = false;
        for (var i = 0; i < r.length - 1; i++) {
          for (var k = i + 1; k < r.length; k++) {
            var before = cost(pt(i - 1), pt(i)) + (k + 1 < r.length ? cost(pt(k), pt(k + 1)) : 0);
            var after = cost(pt(i - 1), pt(k)) + (k + 1 < r.length ? cost(pt(i), pt(k + 1)) : 0);
            if (after < before - 1e-6) { r = r.slice(0, i).concat(r.slice(i, k + 1).reverse(), r.slice(k + 1)); better = true; }
          }
        }
      }
      return r;
    }
    var fn = function (o) {
      var s = o.s, k = o.keys, sf = o.sf;
      if (!sf || sf.st === 'done') { k.gas = k.left = k.right = false; return; }
      if (!order) { order = C.order && C.order.length === sf.pens.length ? C.order.slice() : plan(sf, SEE[o.level] || 25); fn.order = order; }   // C.order: route found by tune.js
      var todo = order.filter(function (i) { return sf.pens[i].hop < 0; });
      if (!todo.length) { k.gas = k.left = k.right = false; return; }
      var A = sf.pens[todo[0]], tx = A.x, tz = A.z, d = Math.hypot(tx - s.x, tz - s.z);
      if (todo.length > 1 && d < C.look) {
        var B = sf.pens[todo[1]], w = C.cut * (1 - d / C.look);
        tx += (B.x - tx) * w; tz += (B.z - tz) * w;
      }
      var dx = tx - s.x, dz = tz - s.z, dl = Math.hypot(dx, dz) || 1;
      // a bear on our tail (chasing, closer than 40 m): run, full speed; bears run 6 to 8 m/s, the boat tops 20 on ice
      var chased = sf.bears.some(function (b) { return b.st === 'chase' && Math.hypot(b.x - s.x, b.z - s.z) < 40; });
      // speed at the penguin depends on the turn to the next one: straight on, up to v0 + vs; a U-turn, v0
      var vA = C.v0;
      if (todo.length > 1) {
        var Bn = sf.pens[todo[1]], ix = A.x - s.x, iz = A.z - s.z, ox = Bn.x - A.x, oz = Bn.z - A.z;
        vA += C.vs * (1 + (ix * ox + iz * oz) / ((Math.hypot(ix, iz) * Math.hypot(ox, oz)) || 1)) / 2;
      }
      var v = chased ? C.vmax : Math.min(C.vmax, Math.sqrt(vA * vA + 2 * C.dec * d));
      var wx = dx / dl, wz = dz / dl, sp0 = Math.hypot(s.vx, s.vz);
      // chased: keep going the way we go (turning bleeds speed and the bear is quicker off the mark), only lean away
      if (chased && sp0 > 3) { wx = s.vx / sp0 + wx * C.kt; wz = s.vz / sp0 + wz * C.kt; }
      var see = SEE[o.level] || 25, inside = false;
      sf.bears.forEach(function (b) {
        var ex = s.x - b.x, ez = s.z - b.z, e = Math.hypot(ex, ez) || 1, nx = ex / e, nz = ez / e;
        if (b.st === 'chase') {   // on our tail: push straight away
          if (e < C.ra) { var g = C.ga * (1 - e / C.ra); wx += nx * g; wz += nz * g; }
          return;
        }
        // walking bear: its sight circle (see + bm) is an obstacle; go round it on the side we lean to, unless the
        // penguin we want is inside it: then go in fast (at least vin) and out
        var R = see + C.bm;
        if (Math.hypot(A.x - b.x, A.z - b.z) < R) { inside = true; return; }
        var gap = e - R;
        if (gap > C.br || nx * wx + nz * wz > 0) { return; }
        var tx3 = -nz, tz3 = nx; if (tx3 * wx + tz3 * wz < 0) { tx3 = -tx3; tz3 = -tz3; }
        var g2 = C.bg * (1 - Math.max(0, gap) / C.br);
        wx += (nx * 0.3 + tx3) * g2; wz += (nz * 0.3 + tz3) * g2;
      });
      if (inside) { v = Math.max(v, C.vin); }
      // rocks: look along where we are going (velocity, or the wanted direction when slow) for rr + rt * speed metres;
      // a rock whose edge comes within rw of that line gets dodged sideways, away from the side it sits on, the
      // nearer the harder. Early enough to steer round at speed instead of hitting it.
      var ul = Math.hypot(wx, wz) || 1, ux = sp0 > 3 ? s.vx / sp0 : wx / ul, uz = sp0 > 3 ? s.vz / sp0 : wz / ul, reach = C.rr + C.rt * sp0;
      (o.rocks || []).forEach(function (c) {
        var rx = c.x - s.x, rz = c.z - s.z, along = rx * ux + rz * uz;
        if (along <= -c.r || along > reach + c.r) { return; }
        var lat = -rx * uz + rz * ux;   // + : rock on the left of the line (perp = (-uz, ux))
        if (Math.abs(lat) > c.r + C.rw) { return; }
        var side = lat > 0 ? -1 : 1, g = C.rg * (1 - Math.max(0, along) / (reach + c.r)) * (1 + (c.r + C.rw - Math.abs(lat)) / (c.r + C.rw));
        wx += -uz * side * g; wz += ux * side * g;
      });
      var wl = Math.hypot(wx, wz) || 1;
      var ex2 = wx / wl * v - s.vx, ez2 = wz / wl * v - s.vz;
      var want = Math.hypot(ex2, ez2) > 0.3 ? Math.atan2(-ez2, ex2) : Math.atan2(-wz, wx);
      var e2 = wrap(want - s.psi);
      var u = Math.max(-1, Math.min(1, -(C.kp * e2 - C.kd * s.r)));
      k.right = u > s.steer; k.left = !k.right;
      var sp = Math.hypot(s.vx, s.vz);
      // the rudder works off the prop wash (yaw rate ~ 0.85 * throttle): in a turn keep the gas on or the boat will not turn
      k.gas = chased || inside || sp < 4 || Math.abs(e2) > C.ea || (sp < v && Math.cos(e2) > C.cg);
    };
    return fn;
  }
  var SAFP = {
    easy: {"kp":3.2400460098765542,"kd":0.6222809308312279,"cg":-0.1427455006447833,"vmax":18.651242303313335,"v0":6.599914238671733,"dec":6.08458320185057,"look":10.344230949573328,"cut":0.29782096781899264,"ra":31.494901858733456,"ga":0.9526451435185246,"bp":35.85254671324629,"rr":4.02749805444735,"rg":1.8924660372978386,"bm":-0.10100399626000112,"br":12.20437885162159,"bg":2.111578315641535,"vin":10.936952741973545,"kt":0.07221226155395255,"rt":0.2354824284955312,"rw":1.6076729795640208,"vs":7.536347343137649,"ea":0.6,"order":[4,9,2,5,3,0,1,7,6,8]},
    mid: {"kp":3.2649083572334647,"kd":0.5898717300919218,"cg":0.13436540383233941,"vmax":18.264302910545048,"v0":6.412667739152754,"dec":2.865037476791785,"look":11.485531260252712,"cut":0.3,"ra":22.484406007446534,"ga":2.3471568963244356,"bp":55.97897585526992,"rr":4,"rg":2.2916967417773306,"bm":3,"br":10.41059271648321,"bg":2.973783605254155,"vin":12,"kt":0.26278511873110433,"rt":0.4879360904162452,"rw":1.8495557025596758,"vs":8,"ea":0.9132044514167144},
    hard: {"kp":3.473896801389706,"kd":1,"cg":-0.15183855011446337,"vmax":18,"v0":6,"dec":1.2035122466709058,"look":9.163502949598946,"cut":0.25916080025916954,"ra":30.474112694838137,"ga":1.58739284525504,"bp":40,"rr":3.9509012358965823,"rg":2.025950395770348,"bm":3.3030682013151553,"br":14.163077670365142,"bg":1.4216722547177563,"vin":11.848272149170876,"kt":0.3,"rt":0.5280608664572056,"rw":1.9489139958512571,"vs":9.36140147753125,"ea":0.571505545177616}
  };
  // SAF:END

  // ---------- overlay ----------
  var ui = null, tas = null, shown = {};
  function build() {
    var css = document.createElement('style');
    css.textContent =
      '.atas{position:fixed;left:12px;bottom:12px;z-index:50;font:13px/1.2 system-ui,sans-serif;color:#fff;background:rgba(10,20,30,.62);border-radius:10px;padding:10px;display:grid;gap:8px;user-select:none}' +
      '.atas .keys{display:flex;gap:6px;justify-content:center}' +
      '.atas .k{width:38px;height:38px;border:2px solid rgba(255,255,255,.5);border-radius:8px;display:grid;place-items:center;font-size:18px;transition:background .05s}' +
      '.atas .k.on{background:#2fae4a;border-color:#2fae4a}' +
      '.atas .bar{height:8px;width:130px;background:rgba(255,255,255,.18);border-radius:4px;position:relative;overflow:hidden}' +
      '.atas .bar i{position:absolute;top:0;bottom:0;background:#ffd34d}' +
      '.atas .row{display:flex;align-items:center;gap:8px;justify-content:space-between}' +
      '.atas button{font:inherit;color:#fff;background:#2a62c9;border:0;border-radius:6px;padding:6px 10px;cursor:pointer}' +
      '.atas button.on{background:#d8322a}';
    document.head.appendChild(css);
    ui = document.createElement('div');
    ui.className = 'atas';
    ui.innerHTML =
      '<div class="keys"><div class="k" data-k="left">◀</div><div class="k" data-k="gas">▲</div><div class="k" data-k="right">▶</div></div>' +
      '<div class="row"><span>газ</span><div class="bar" data-b="thr"><i></i></div></div>' +
      '<div class="row"><span>руль</span><div class="bar" data-b="steer"><i></i></div></div>' +
      '<div class="row"><span data-t="spd">0 км/ч</span><button type="button">🤖 TAS</button></div>';
    document.body.appendChild(ui);
    ui.querySelector('button').addEventListener('click', function (ev) {
      ev.currentTarget.blur();   // keys go back to the game
      if (tas) { tas = 'stop'; paintBtn(); return; }   // keys are released on the next frame
      tas = 'pending';   // started on the next frame, when the level is known
      paintBtn();
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));   // restart: countdown 3-2-1
      document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR', bubbles: true }));
    });
  }
  function paintBtn(level) {
    var b = ui && ui.querySelector('button');
    if (!b) { return; }
    var on = !!tas && tas !== 'stop';
    b.classList.toggle('on', on);
    b.textContent = on ? '🤖 TAS ' + ((PARAMS[level] || {}).v || '') + ' ■' : '🤖 TAS';
  }
  function set(key, val, fn) { if (shown[key] !== val) { shown[key] = val; fn(val); } }
  function paint(o) {
    var s = o.s, k = o.keys;
    ['left', 'gas', 'right'].forEach(function (n) { set('k' + n, !!k[n], function (v) { ui.querySelector('[data-k="' + n + '"]').classList.toggle('on', v); }); });
    set('thr', Math.round(s.thr * 50), function (v) { var i = ui.querySelector('[data-b="thr"] i'); i.style.left = '0'; i.style.width = (v * 2) + '%'; });
    set('steer', Math.round(s.steer * 50), function (v) { var i = ui.querySelector('[data-b="steer"] i'); i.style.left = (50 + Math.min(0, v)) + '%'; i.style.width = Math.abs(v) + '%'; });
    set('spd', Math.round(Math.hypot(s.vx, s.vz) * 3.6), function (v) { ui.querySelector('[data-t="spd"]').textContent = v + ' км/ч'; });
  }
  document.addEventListener('DOMContentLoaded', build);

  // ---------- 3D: the bot's plan and its exact future ----------
  // Plan: the line the bot follows, coloured by planned speed (blue slow, red fast), 120 m ahead of the boat.
  // Future: every 6 physics steps a copy of the bot drives a copy of the physics (SIM, same as the game) 3 s ahead from
  // the live state; orange where it will hold gas, cyan where it coasts; a ring where the boat will be in 3 s.
  // ponytail: the copy does not know which gate poles are already broken; it only matters if it is about to hit one.
  var V = null, worlds = {};
  function ribbon(T, n, y, mat) {
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 6), 3));
    g.setAttribute('color', new T.BufferAttribute(new Float32Array(n * 8), 4));
    var ix = []; for (var i = 1; i < n; i++) { var k = i * 2; ix.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    g.setIndex(ix);
    var m = new T.Mesh(g, mat); m.frustumCulled = false; m.renderOrder = 3; m.userData.y = y;
    return m;
  }
  // xz: flat [x, z, ...]; col(i) -> [r, g, b, a] in linear space; hw: half width
  function fillRibbon(m, xz, n, hw, col) {
    var pos = m.geometry.attributes.position.array, cl = m.geometry.attributes.color.array;
    for (var i = 0; i < n; i++) {
      var a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), tx = xz[b * 2] - xz[a * 2], tz = xz[b * 2 + 1] - xz[a * 2 + 1], tl = Math.hypot(tx, tz) || 1;
      var nx = -tz / tl * hw, nz = tx / tl * hw, x = xz[i * 2], z = xz[i * 2 + 1], c = col(i);
      pos.set([x + nx, 0, z + nz, x - nx, 0, z - nz], i * 6); cl.set(c.concat(c), i * 8);
    }
    m.geometry.attributes.position.needsUpdate = m.geometry.attributes.color.needsUpdate = true;
    m.geometry.setDrawRange(0, Math.max(0, n - 1) * 6);
  }
  function lin(T, hex, hue, l) {
    var c = new T.Color(); if (hex) { c.set(hex); } else { c.setHSL(hue, 1, l); }
    if (c.convertSRGBToLinear) { c.convertSRGBToLinear(); }
    return [c.r, c.g, c.b];
  }
  function vizOff() { if (V) { V.plan.visible = V.fut.visible = V.ring.visible = false; } }
  function viz(o) {
    if (!o.h || !o.T || typeof SIM === 'undefined') { return; }
    var T = o.T;
    if (!tas || typeof tas !== 'function' || !tas.plan || o.race.st === 'done') { vizOff(); return; }
    var plan = tas.plan();
    if (!plan) { return; }
    if (!V || V.h !== o.h) {
      var mat = function () { return new T.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide }); };
      V = { h: o.h, plan: ribbon(T, 240, 0.03, mat()), fut: ribbon(T, 121, 0.05, mat()), rx: 0, rz: 0, n: 0, xz: new Float32Array(480), gas: lin(T, '#ff8a1f'), coast: lin(T, '#2fe0ff') };
      V.ring = new T.Mesh(new T.RingGeometry(0.9, 1.25, 40), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, side: T.DoubleSide }));
      V.ring.rotation.x = -Math.PI / 2; V.ring.renderOrder = 3;
      o.h.world.add(V.plan, V.fut, V.ring);
    }
    V.plan.visible = V.fut.visible = V.ring.visible = true;
    // the game draws the world around the boat: everything sits at (x - s.x, ice level, z - s.z), like its own line
    // hook runs at the top of a physics step: shift by one step so it lines up with what gets drawn after it
    var gy = o.h.ground.position.y, s = { x: o.s.x + o.s.vx / 120, z: o.s.z + o.s.vz / 120 };
    [V.plan, V.fut].forEach(function (mm) { mm.position.set(-s.x, gy + mm.userData.y, -s.z); });
    V.ring.position.set(V.rx - s.x, gy + 0.06, V.rz - s.z);
    // plan: 240 points (0.5 m apart) from the boat on
    var n = Math.min(240, plan.pts.length - plan.idx);
    for (var i = 0; i < n; i++) { V.xz[i * 2] = plan.pts[plan.idx + i][0]; V.xz[i * 2 + 1] = plan.pts[plan.idx + i][1]; }
    fillRibbon(V.plan, V.xz, n, 0.32, function (i) {
      var v = plan.v[plan.idx + i], t = Math.max(0, Math.min(1, (v - 5) / 20));
      return lin(T, null, 0.66 * (1 - t), 0.5).concat([0.75 * (1 - i / n)]);
    });
    if (V.n++ % 6) { return; }
    // future: 360 steps (3 s) of the same bot on the same physics
    var W = worlds[o.level] || (worlds[o.level] = SIM.world(o.level)), path = [];
    SIM.run(o.level, tas.fork(), { world: W, s: o.s, race: o.race, keys: o.keys, steps: 360, path: path });
    var m = Math.floor(path.length / 9), xz = [], gas = [];
    for (var j = 0; j < m; j++) { xz.push(path[j * 9], path[j * 9 + 1]); gas.push(path[j * 9 + 2]); }
    fillRibbon(V.fut, xz, m, 0.16, function (i) { return (gas[i] ? V.gas : V.coast).concat([0.95 - 0.6 * i / m]); });
    if (path.length) { V.rx = path[path.length - 3]; V.rz = path[path.length - 2]; V.k0 = o.race.k; }
    window.__aeroViz = V;   // for checking the prediction from devtools
  }

  window.__aeroHook = function (o) {
    if (tas === 'stop') { o.keys.gas = o.keys.left = o.keys.right = false; tas = null; }
    if (tas) {
      if (tas === 'pending') {   // safari (o.sf) has its own bot; no countdown there, it runs until sf.st is done
        if (o.sf) { tas = SAFP[o.level] ? makeSafBot(SAFP[o.level]) : null; paintBtn(); }
        else { var p = PARAMS[o.level]; tas = p ? makeBot(p.C) : null; paintBtn(o.level); }
      }
      if (tas && (o.sf ? o.sf.st !== 'done' : o.race.hold > 0 || o.race.st === 'run')) { tas(o); }
      if (tas && (o.sf ? o.sf.st === 'done' : o.race.st === 'done')) { tas(o); tas = null; paintBtn(); }
    }
    if (ui) { paint(o); }
    viz(o);
  };
})();

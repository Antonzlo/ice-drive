/* Сцена для js/drive.js: небо, лёд, свет, камера и условная аэролодка из простых фигур.
 * Лодка стоит в центре, мир (лёд, свет, предметы) едет и крутится под ней — это делает drive.js через model.drive().
 * Координаты лодки: x — нос, y — вверх, z — борт; низ баллонов — y = 0. */
(function () {
  var stage = document.getElementById('boat3d');
  if (!stage || !stage.hasAttribute('data-drive')) { return; }

  function hasGL() {
    try { var c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'))); }
    catch (e) { return false; }
  }
  if (!window.THREE || !hasGL()) { document.dispatchEvent(new CustomEvent('boat3d-fail')); return; }

  var T = window.THREE, UP = new T.Vector3(0, 1, 0);
  var rd = new T.WebGLRenderer({ antialias: true });
  rd.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  rd.outputEncoding = T.sRGBEncoding;
  rd.localClippingEnabled = true;   // drive.js режет нарвала по воде
  stage.insertBefore(rd.domElement, stage.firstChild);
  rd.domElement.setAttribute('role', 'img');
  rd.domElement.setAttribute('aria-label', 'Аэролодка на льду');

  var sc = new T.Scene(), cam = new T.PerspectiveCamera(26, 1, 0.1, 100);
  var hemi = new T.HemisphereLight(0xffffff, 0x5d6f84, 0.4); sc.add(hemi);
  var sun = new T.DirectionalLight(0xffffff, 0.75); sun.position.set(2, 5, 3);
  var back = new T.DirectionalLight(0xffffff, 0.3); back.position.set(-3, 2, -4);
  var turn = new T.Group(); turn.rotation.y = -0.65; sc.add(turn); turn.add(sun); turn.add(back);

  // ---------- небо: развёртка 2:1, горизонт посередине; фон (сфера) и окружение для бликов ----------
  var SW = 2048, SH = 1024, HZ = SH / 2, sk = document.createElement('canvas'); sk.width = SW; sk.height = SH;
  var k = sk.getContext('2d'), g = k.createLinearGradient(0, 0, 0, HZ), i, x;
  g.addColorStop(0, '#174a96'); g.addColorStop(0.55, '#3a78c6'); g.addColorStop(0.9, '#8db6e2'); g.addColorStop(1, '#d3e3f2');
  k.fillStyle = g; k.fillRect(0, 0, SW, HZ);
  g = k.createLinearGradient(0, HZ, 0, SH); g.addColorStop(0, '#eef2f6'); g.addColorStop(1, '#c5ced8');
  k.fillStyle = g; k.fillRect(0, HZ, SW, SH - HZ);
  function blob(W, cx, cy, r, sy, col, a) {   // мягкое пятно; у краёв развёртки шириной W — и с другой стороны
    [-W, 0, W].forEach(function (o) {
      if (cx + o + r < 0 || cx + o - r > W) { return; }
      k.save(); k.translate(cx + o, cy); k.scale(1, sy);
      var b = k.createRadialGradient(0, 0, 0, 0, 0, r); b.addColorStop(0, 'rgba(' + col + ',' + a + ')'); b.addColorStop(1, 'rgba(' + col + ',0)');
      k.fillStyle = b; k.fillRect(-r, -r, 2 * r, 2 * r); k.restore();
    });
  }
  for (i = 0; i < 46; i++) {   // кучевые облака: снизу серо-голубая тень, сверху белая шапка; у горизонта мельче
    var cx0 = Math.random() * SW, cy0 = HZ - 35 - Math.pow(Math.random(), 1.4) * 300, cs = 0.5 + (HZ - 35 - cy0) / 300 * 0.9, cp = [];
    for (var j = 0, cn = 4 + (Math.random() * 6 | 0); j < cn; j++) { cp.push([cx0 + (Math.random() - 0.5) * 140 * cs, cy0 - Math.random() * 26 * cs, (22 + Math.random() * 30) * cs]); }
    cp.forEach(function (c) { blob(SW, c[0], c[1] + 9 * cs, c[2] * 1.15, 0.5, '150,168,192', 0.45); });
    cp.forEach(function (c) { blob(SW, c[0], c[1], c[2], 0.55, '255,255,255', 0.9); });
  }
  var su = Math.atan2(3, -2) / (2 * Math.PI) * SW, sv = Math.acos(5 / Math.sqrt(38)) / Math.PI * SH;   // солнце — там же, где свет
  blob(SW, su, sv, 150, 1, '255,250,235', 0.5); blob(SW, su, sv, 26, 1, '255,255,250', 1);
  k.fillStyle = '#8fa3b6'; k.beginPath(); k.moveTo(0, HZ);   // дальние холмы
  for (x = 0; x <= SW; x += 8) { k.lineTo(x, HZ - 10 - 7 * Math.sin(x / SW * 6 * Math.PI) - 5 * Math.sin(x / SW * 22 * Math.PI + 1)); }
  k.lineTo(SW, HZ); k.fill();
  [['#4d5f62', 0.6, 1.2], ['#26332f', 1, 0]].forEach(function (row) {   // лес: два ряда елей
    k.fillStyle = row[0];
    for (x = -10; x < SW + 10; x += 1.5 + Math.random() * 3) {
      var th = (5 + Math.random() * 9 + 3 * Math.sin(x / SW * 10 * Math.PI)) * row[1], tw = th * (0.28 + Math.random() * 0.12), tb = HZ - row[2];
      k.beginPath(); k.moveTo(x - tw, tb); k.lineTo(x, tb - th); k.lineTo(x + tw, tb); k.fill();
    }
    k.fillRect(0, HZ - row[2] - 2, SW, row[2] + 2);
  });
  var et = new T.CanvasTexture(sk); et.mapping = T.EquirectangularReflectionMapping; et.encoding = T.sRGBEncoding;
  var st = new T.CanvasTexture(sk); st.encoding = T.sRGBEncoding;
  var sky = new T.Mesh(new T.SphereGeometry(50, 64, 32), new T.MeshBasicMaterial({ map: st, side: T.BackSide, depthWrite: false }));
  sky.renderOrder = -10; sc.add(sky);
  var pm = new T.PMREMGenerator(rd); sc.environment = pm.fromEquirectangular(et).texture; pm.dispose();

  // ---------- лёд: плитка 4 м (512 px, края сшиты), круг 30 м, к краю растворяется ----------
  var IS = 512, ic = document.createElement('canvas'); ic.width = ic.height = IS; k = ic.getContext('2d');
  k.fillStyle = '#c9d7e4'; k.fillRect(0, 0, IS, IS);
  for (i = 0; i < 90; i++) {
    var bx = Math.random() * IS, by = Math.random() * IS, br = 20 + Math.random() * 60, bc = Math.random() < 0.6 ? '255,255,255' : '120,150,185', ba = 0.18 + Math.random() * 0.15;
    [-IS, 0, IS].forEach(function (o) { blob(IS, bx, by + o, br, 1, bc, ba); });
  }
  function crack(x0, y0, a, n, w) {   // трещина: светлая с тёмной кромкой, иногда ветвится
    var pts = [[x0, y0]];
    for (var j = 0; j < n; j++) {
      a += (Math.random() - 0.5) * 0.9; x0 += Math.cos(a) * (6 + Math.random() * 14); y0 += Math.sin(a) * (6 + Math.random() * 14); pts.push([x0, y0]);
      if (Math.random() < 0.12 && n > 6) { crack(x0, y0, a + (Math.random() < 0.5 ? 1 : -1) * (0.6 + Math.random() * 0.6), n >> 1, w * 0.7); }
    }
    [[1, 1, 'rgba(60,85,110,.35)'], [0, 0, 'rgba(255,255,255,.75)']].forEach(function (s) {
      for (var ox = -IS; ox <= IS; ox += IS) {
        for (var oy = -IS; oy <= IS; oy += IS) {
          k.strokeStyle = s[2]; k.lineWidth = w; k.beginPath();
          pts.forEach(function (p, m) { (m ? k.lineTo : k.moveTo).call(k, p[0] + ox + s[0], p[1] + oy + s[1]); });
          k.stroke();
        }
      }
    });
  }
  for (i = 0; i < 9; i++) { crack(Math.random() * IS, Math.random() * IS, Math.random() * 6.3, 10 + (Math.random() * 14 | 0), 1.4); }
  var it = new T.CanvasTexture(ic); it.encoding = T.sRGBEncoding; it.anisotropy = 4; it.wrapS = it.wrapT = T.RepeatWrapping; it.repeat.set(15, 15);
  var gg = new T.RingGeometry(0, 30, 96, 24), gp = gg.attributes.position, ca = new Float32Array(gp.count * 4);
  for (i = 0; i < gp.count; i++) { var f = Math.max(0, Math.min(1, (30 - Math.hypot(gp.getX(i), gp.getY(i))) / 16)); ca.set([1, 1, 1, f * f * (3 - 2 * f)], i * 4); }
  gg.setAttribute('color', new T.BufferAttribute(ca, 4));
  var ground = new T.Mesh(gg, new T.MeshStandardMaterial({ map: it, roughness: 0.9, metalness: 0, envMapIntensity: 0.35, vertexColors: true, transparent: true, depthWrite: false }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; ground.renderOrder = -1; turn.add(ground);

  // мягкая тень под лодкой
  var cv = document.createElement('canvas'); cv.width = cv.height = 128;
  var cx = cv.getContext('2d'), gr = cx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(18,38,58,.6)'); gr.addColorStop(1, 'rgba(18,38,58,0)'); cx.fillStyle = gr; cx.fillRect(0, 0, 128, 128);
  var shadow = new T.Mesh(new T.PlaneGeometry(4.6, 2.4), new T.MeshBasicMaterial({ map: new T.CanvasTexture(cv), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = -0.01; turn.add(shadow);

  // ---------- условная аэролодка: два баллона, палуба, кресло, мотор с толкающим винтом в кольце, два руля ----------
  function mat(hex, rough) { return new T.MeshStandardMaterial({ color: new T.Color(hex).convertSRGBToLinear(), roughness: rough, metalness: 0, envMapIntensity: 0.35 }); }
  var M = { tube: mat('#c8322d', 0.55), deck: mat('#2b3036', 0.8), seat: mat('#e8692e', 0.7), frame: mat('#e2b423', 0.45), dark: mat('#23282e', 0.5), rudder: mat('#f1f2f3', 0.5) };
  var boat = new T.Group(); turn.add(boat);
  function add(geo, m, px, py, pz) { var o = new T.Mesh(geo, m); o.position.set(px, py, pz); boat.add(o); return o; }
  var R = 0.23, TL = 2.9;
  [-1, 1].forEach(function (sd) {   // баллон: цилиндр и полусферы на концах
    add(new T.CylinderGeometry(R, R, TL, 24).rotateZ(Math.PI / 2), M.tube, -0.1, R, sd * 0.62);
    add(new T.SphereGeometry(R, 24, 12), M.tube, -0.1 + TL / 2, R, sd * 0.62);
    add(new T.SphereGeometry(R, 24, 12), M.tube, -0.1 - TL / 2, R, sd * 0.62);
  });
  add(new T.CylinderGeometry(R * 0.9, R * 0.9, 1.24, 20).rotateX(Math.PI / 2), M.tube, 1.42, R * 1.1, 0);   // нос
  add(new T.BoxGeometry(2.9, 0.05, 1.06), M.deck, -0.1, 0.1, 0);
  add(new T.BoxGeometry(0.45, 0.32, 0.5), M.seat, -0.35, 0.28, 0);
  add(new T.BoxGeometry(0.1, 0.5, 0.5), M.seat, -0.6, 0.6, 0);
  add(new T.BoxGeometry(0.4, 0.36, 0.42), M.dark, -1.1, 0.86, 0);   // мотор на стойке
  add(new T.CylinderGeometry(0.05, 0.05, 0.62, 10), M.dark, -1.1, 0.4, 0);
  add(new T.TorusGeometry(0.68, 0.03, 8, 40).rotateY(Math.PI / 2), M.frame, -1.48, 1.0, 0);   // кольцо-ограждение винта со стойками
  [-1, 1].forEach(function (sd) { add(new T.CylinderGeometry(0.03, 0.03, 0.5, 8), M.frame, -1.48, 0.35, sd * 0.55); });   // от палубы до кольца
  var prop = new T.Group(); prop.position.set(-1.36, 1.0, 0); boat.add(prop);   // винт: крутится вокруг x (drive.js задаёт скорость)
  prop.add(new T.Mesh(new T.CylinderGeometry(0.06, 0.06, 0.12, 12).rotateZ(Math.PI / 2), M.dark));
  [0, Math.PI].forEach(function (a) { var bl = new T.Mesh(new T.BoxGeometry(0.03, 0.6, 0.11), M.dark); bl.position.y = 0.3; var g2 = new T.Group(); g2.rotation.x = a; g2.add(bl); prop.add(g2); });
  var rudders = [-0.28, 0.28].map(function (z) {   // руль: ось у передней кромки, перо — назад
    var p = new T.Group(); p.position.set(-1.62, 0.95, z); boat.add(p);
    var b = new T.Mesh(new T.BoxGeometry(0.34, 0.62, 0.03), M.rudder); b.position.x = -0.17; p.add(b);
    return p;
  });
  var props = [{ o: prop, w: 10 }];
  var rig = { set: function (a) { rudders.forEach(function (r) { r.rotation.y = a; }); } };   // а > 0 — задние кромки к +z
  var fitR = 2.2, lookY = 0.5, EYE = new T.Vector3(-0.35, 1.05, 0);

  // ---------- камера: снаружи — наклон elev и радиус кадра; изнутри — с кресла, мышью осмотреться ----------
  var w = 0, h = 0, elev = 0.2, fx = null, inside = false, yawI = 0, pitchI = -0.12, camT = null;
  function home() { return new T.Vector3(-boat.position.x, lookY - boat.position.y, 0); }
  function camBlend() {   // переключение вида — перелёт 0,6 с
    if (!camT) { return; }
    var q = (performance.now() - camT.t0) / 600;
    if (q >= 1) { camT = null; return; }
    q = q * q * (3 - 2 * q);
    cam.position.lerpVectors(camT.p, cam.position, q); cam.quaternion.copy(camT.q.clone().slerp(cam.quaternion, q)); cam.fov = camT.fov + (cam.fov - camT.fov) * q;
  }
  function fit() {
    if (!w || !h) { return; }
    cam.aspect = w / h;
    if (inside) {
      cam.fov = 2 * Math.atan(1 / cam.aspect) * 180 / Math.PI;   // 90° по горизонтали
      var E = EYE.clone().add(boat.position).applyAxisAngle(UP, turn.rotation.y);
      var D = new T.Vector3(Math.cos(pitchI) * Math.cos(yawI), Math.sin(pitchI), -Math.cos(pitchI) * Math.sin(yawI)).applyAxisAngle(UP, turn.rotation.y);
      cam.position.copy(E); cam.lookAt(E.add(D));
    } else {
      cam.fov = 26;
      var v = T.MathUtils.degToRad(cam.fov) / 2, hz = Math.atan(Math.tan(v) * cam.aspect);
      var dist = (fx ? fx.r : fitR) / Math.sin(Math.min(v, hz));
      var P = fx ? fx.p.clone().add(boat.position).applyAxisAngle(UP, turn.rotation.y) : new T.Vector3(0, lookY, 0);
      cam.position.copy(new T.Vector3(0, Math.sin(elev), Math.cos(elev)).multiplyScalar(dist)).add(P);
      cam.lookAt(P);
    }
    camBlend(); cam.updateProjectionMatrix();
  }
  new ResizeObserver(function () {
    w = stage.clientWidth; h = stage.clientHeight;
    if (w && h) { rd.setSize(w, h, false); fit(); }
  }).observe(stage);

  var povBtn = stage.querySelector('.b3d-pov');
  if (povBtn) {
    povBtn.addEventListener('click', function () {
      camT = { t0: performance.now(), p: cam.position.clone(), q: cam.quaternion.clone(), fov: cam.fov };
      inside = !inside; yawI = 0; pitchI = -0.12;
      povBtn.setAttribute('aria-pressed', String(inside));
    });
  }
  var cvs = rd.domElement, drag = null, dragY = 0;   // мышь или палец: снаружи — облёт, изнутри — взгляд
  cvs.addEventListener('pointerdown', function (e) { drag = e.clientX; dragY = e.clientY; cvs.setPointerCapture(e.pointerId); });
  cvs.addEventListener('pointermove', function (e) {
    if (drag === null) { return; }
    if (inside) { yawI += (e.clientX - drag) * 0.005; pitchI = Math.max(-1.2, Math.min(1.0, pitchI + (e.clientY - dragY) * 0.005)); }
    else { turn.rotation.y += (e.clientX - drag) * 0.012; }
    drag = e.clientX; dragY = e.clientY;
  });
  function up() { drag = null; }
  cvs.addEventListener('pointerup', up); cvs.addEventListener('pointercancel', up);

  // ---------- кадр: шаг игры, винты, отрисовка ----------
  var tick = null, world = null, last = 0;
  function loop(t) {
    var dt = last ? Math.min(t - last, 50) : 0; last = t;
    if (tick && dt) { tick(dt / 1000); }
    props.forEach(function (p) { p.o.rotation.x += dt * 0.001 * p.w; });
    fit();
    sky.rotation.y = turn.rotation.y + (world ? world.rotation.y : 0);   // небо крутится вместе с миром
    if (w && h) { rd.render(sc, cam); }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  stage.hidden = false;
  document.dispatchEvent(new CustomEvent('boat3d-ready', { detail: {
    drive: function (fn) {   // езда: fn(dt, с) — каждый кадр; мир (лёд, свет, предметы) — под лодкой
      if (!world) { world = new T.Group(); turn.add(world); world.add(ground); world.add(sun); world.add(back); }
      tick = fn;
      return {
        T: T, world: world, ground: ground, turn: turn,
        boat: function () { return boat; }, props: function () { return props; }, rig: function () { return rig; }, fitR: function () { return fitR; },
        cam: function (el, r) { elev = el; fx = r ? { p: home(), r: r } : null; }   // наклон, рад; радиус кадра, м (null — общий план)
      };
    }
  } }));
})();

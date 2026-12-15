/* Narwall Ice Drive: физика аэролодки на льду, слалом, сафари, клавиши и кнопки, камера сзади.
 * Сцена — js/boat-lite.js (model.drive): лодка стоит в центре, мир (лёд, свет, предметы) едет и крутится под ней.
 * Координаты мира, м: x, z; курс psi — поворот вокруг вертикали, нос лодки — +x модели.
 * Мир бесконечный и всегда одинаковый: клетки CELL × CELL, что в клетке — от хэша её номера (вернулся — торос на месте). */
(function () {
  var stage = document.getElementById('boat3d');
  if (!stage || !stage.hasAttribute('data-drive')) { return; }

  // физика: тяга винта, сопротивление воздуха (v²), трение, боковое сцепление (занос), руль работает в потоке винта
  var P = {
    thrust: 2.2,      // м/с² на полном газу: по льду 0→60 км/ч ~11 с
    drag: 0.0044,     // 1/м: предел на льду ~22 м/с (78 км/ч)
    roll: 0.15,       // м/с², трение скольжения по льду
    rollSnow: 1.0,    // м/с², по снегу (меньше тяги — с места по снегу трогаешься)
    snowDrag: 0.068,  // 1/с, снег ещё и тормозит пропорционально скорости (вязнет): предел ~38 км/ч
    grip: 0.5,        // 1/с, как быстро гаснет боковая скорость на льду (мало — лодку несёт боком; выравнивает в основном тяга)
    gripSnow: 3.5,    // 1/с, снег гасит занос
    planeOn: 6.5,     // м/с (23 км/ч): быстрее — лодка на глиссере (въехал с разгона — проскочил полынью)
    planeOff: 5,      // м/с (18 км/ч): медленнее — садится в воду
    waterDrag: 0.184, // 1/с, на глиссере: предел ~35 км/ч
    waterStop: 0.15,  // 1/м, сбросил газ на воде — лодка садится в воду: ×v², доля — (1 − газ)
    waterStopC: 1.5,  // м/с², то же, постоянная часть: с 40 км/ч встаёт за ~9 м (4 корпуса), ~2 с
    hump: 1.7,        // м/с², «горб» сопротивления до глиссера (пик на 4 м/с): чуть меньше тяги — с места на глиссер ~11 с, задрав нос
    ledge: 1.9,       // м/с², кромка льда, когда вылезаешь из воды не на глиссере: тяга чуть больше — ползёт
    gripWater: 3,     // 1/с, корпус в воде держит курс
    yaw: 1.3,         // рад/с, поворот при полном руле и сильном потоке
    spool: 2.5,       // 1/с, раскрутка мотора
    bounce: 0.3,      // отскок от тороса (доля скорости в него)
    tile: 4           // м, плитка текстуры льда (boat-lite.js)
  };
  var CELL = 16, NEAR = 5, ZONE = 40, SEEN = 70, FADE = 15;   // клетки, м (мелкая — торосы и вешки, крупная — снег и вода); строим ±NEAR вокруг лодки; видно до SEEN м, последние FADE м — проявляются из прозрачности
  var HULL = [[0.7, 0.75], [-0.7, 0.75]];   // лодка для столкновений: два круга вдоль оси [x от центра, радиус], м
  var keys = { gas: false, left: false, right: false };   // тормоза у аэролодки нет: сбросил газ — катится
  var s = { x: 0, z: 0, psi: 0, px: 0, pz: 0, ppsi: 0, vx: 0, vz: 0, r: 0, thr: 0, steer: 0, pitch: 0, roll: 0, lag: 0, snow: 0, wet: 0, sink: 0, plane: 0, out: false };

  var KEY = { ArrowUp: 'gas', KeyW: 'gas', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
  var help = document.querySelector('.drv-help');
  // клавиши — не игре: в списке, в поле имени, при открытом окне (таблица лидеров)
  function ownKey(e) { return !!(e.target && (/^(SELECT|INPUT)$/.test(e.target.tagName) || document.querySelector('dialog[open]'))); }
  function key(e, v) {
    if (ownKey(e)) { return; }
    var k = KEY[e.code];
    if (!k) { return; }
    e.preventDefault();   // стрелки и пробел не листают страницу
    keys[k] = v;
    if (v && help) { var hh = help; setTimeout(function () { hh.classList.add('off'); }, 4000); help = null; }
  }

  // ---------- звук: синтез WebAudio, файлов нет. Мотор — пила + субгармоника через фильтр, «бой» лопастей — модуляция громкости;
  // винт — полосовой шум; шорох — шум по снегу и льду; удар — шумовой хлопок с низким «бум».
  // Браузер разрешает звук только после действия пользователя: включаем по первой клавише или касанию
  var A = null, mute = false;
  try { mute = localStorage.getItem('drv-mute') === '1'; } catch (e) {}
  function noiseBuf(ctx) {
    var b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = b.getChannelData(0);
    for (var i = 0; i < d.length; i++) { d[i] = Math.random() * 2 - 1; }
    return b;
  }
  function audio() {
    if (A || mute) { if (A && !mute && A.ctx.state === 'suspended') { A.ctx.resume(); } return; }
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) { return; }
    var ctx = new C(), nb = noiseBuf(ctx), out = ctx.createGain();
    out.gain.value = 0.5; out.connect(ctx.destination);
    function noise(type, f, q, g0) {
      var src = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = nb; src.loop = true; fl.type = type; fl.frequency.value = f; fl.Q.value = q; g.gain.value = g0;
      src.connect(fl); fl.connect(g); g.connect(out); src.start();
      return { f: fl, g: g };
    }
    var o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), lp = ctx.createBiquadFilter(), eg = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
    o1.type = 'sawtooth'; o2.type = 'square'; lp.type = 'lowpass'; lp.Q.value = 2; eg.gain.value = 0.08;
    o1.connect(lp); o2.connect(lp); lp.connect(eg); eg.connect(out);
    lfo.type = 'sine'; lg.gain.value = 0.06; lfo.connect(lg); lg.connect(eg.gain);   // лопасти: громкость «бьёт» с частотой их прохода
    o1.start(); o2.start(); lfo.start();
    A = { ctx: ctx, nb: nb, o1: o1, o2: o2, lp: lp, eg: eg, lfo: lfo, lg: lg, prop: noise('bandpass', 500, 1.2, 0), hiss: noise('lowpass', 900, 0.7, 0), out: out };
    if (document.hidden) { ctx.suspend(); }
  }
  function sound(rpm, thr, hiss, wet) {   // rpm 0..1 — обороты; thr — газ; hiss 0..1 — шорох; wet 0..1 — по воде (плеск ярче)
    if (!A || A.ctx.state !== 'running') { return; }
    var t = A.ctx.currentTime, k = 0.06, q = mus ? 0.5 : 1;   // q — под музыку праздника мотор вдвое тише
    A.o1.frequency.setTargetAtTime(36 + 104 * rpm, t, k); A.o2.frequency.setTargetAtTime(18 + 52 * rpm, t, k);
    A.lp.frequency.setTargetAtTime(350 + 2200 * rpm, t, k);
    A.eg.gain.setTargetAtTime((0.055 + 0.075 * rpm) * q, t, k);   // мотор вдвое тише — чтобы слышно писк, рык, удары
    A.lfo.frequency.setTargetAtTime(22 + 70 * rpm, t, k); A.lg.gain.setTargetAtTime((0.03 + 0.08 * thr) * q, t, k);   // и «бой» лопастей — иначе он громче приглушённого гула
    A.prop.f.frequency.setTargetAtTime(300 + 900 * rpm, t, k); A.prop.g.gain.setTargetAtTime((0.017 + 0.14 * thr) * q, t, k);
    A.hiss.g.gain.setTargetAtTime(0.35 * hiss * q, t, 0.1); A.hiss.f.frequency.setTargetAtTime(900 + 1800 * wet, t, 0.1);
  }
  function blip(f0, f1, dur, type, vol) {   // короткий тон со скольжением частоты: писк пингвина, рык медведя
    if (!A || A.ctx.state !== 'running') { return; }
    var ctx = A.ctx, t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(A.out); o.start(t); o.stop(t + dur + 0.05);
  }
  // меню под шестерёнкой: открыть/закрыть; после выбора закрывается (кроме переключателей data-keep), клик мимо и Esc — тоже
  var gear = document.querySelector('.drv-gear'), menu = document.getElementById('drv-menu');
  function menuSet(v) { if (menu) { menu.hidden = !v; gear.setAttribute('aria-expanded', String(v)); } }
  if (gear && menu) {
    gear.addEventListener('click', function () { menuSet(menu.hidden); gear.blur(); });
    menu.addEventListener('click', function (e) { var b = e.target.closest('button'); if (b && !b.hasAttribute('data-keep')) { menuSet(false); } });
    document.addEventListener('pointerdown', function (e) { if (!menu.hidden && !menu.contains(e.target) && !gear.contains(e.target)) { menuSet(false); } });
    document.addEventListener('keydown', function (e) { if (e.code === 'Escape') { menuSet(false); } });
  }
  // ---------- музыка праздника: 8-битные циклы по 8 тактов; ноты ставятся на 0,35 с вперёд по часам звука ----------
  // party (сафари) — до мажор C–G–Am–F, 150 уд/мин: арпеджио, потом фанфара; epic (финиш слалома) — ля минор Am–F–C–G, 132 уд/мин,
  // пила с долгими нотами, бочка на каждую долю. Квадрат/пила — мелодия, треугольник — бас через октаву, шум — малый и тарелочка
  var MUS = {
    party: { bpm: 150, lead: 'square', vol: 0.045, kick: 4, root: [36, 43, 45, 41], m: [
      [72, 76, 79, 76, 84, 79, 76, 79], [74, 79, 83, 79, 86, 83, 79, 83], [76, 81, 84, 81, 88, 84, 81, 84], [77, 81, 84, 81, 86, 84, 83, 79],
      [84, 0, 84, 83, 84, 0, 79, 0], [83, 0, 83, 81, 83, 0, 79, 0], [81, 0, 84, 0, 81, 79, 76, 0], [77, 79, 81, 84, 83, 0, 86, 0]] },
    epic: { bpm: 132, lead: 'sawtooth', vol: 0.035, kick: 2, root: [33, 29, 36, 31], m: [
      [69, 0, 69, 71, 72, 0, 76, 0], [77, 0, 76, 0, 72, 0, 69, 0], [67, 0, 72, 0, 76, 0, 79, 0], [79, 0, 77, 76, 74, 0, 71, 0],
      [81, 0, 0, 79, 81, 0, 84, 0], [84, 0, 81, 0, 77, 0, 81, 0], [79, 0, 84, 0, 88, 0, 86, 84], [83, 0, 0, 0, 86, 0, 0, 0]] }
  }, mus = null;
  function tone(midi, t, d, type, vol) {
    var o = A.ctx.createOscillator(), g = A.ctx.createGain();
    o.type = type; o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g); g.connect(A.out); o.start(t); o.stop(t + d + 0.02);
  }
  function hiss(t, type, f, d, vol) {
    var src = A.ctx.createBufferSource(), fl = A.ctx.createBiquadFilter(), g = A.ctx.createGain();
    src.buffer = A.nb; fl.type = type; fl.frequency.value = f;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    src.connect(fl); fl.connect(g); g.connect(A.out); src.start(t, Math.random()); src.stop(t + d + 0.02);
  }
  function splash(power) { if (A && A.ctx.state === 'running') { hiss(A.ctx.currentTime, 'lowpass', 900, 0.6, 0.35 * power); } }
  function musicTick() {
    if (!mus || !A || A.ctx.state !== 'running') { return; }   // звук выключен — ctx стоит, ноты не копятся
    var t = A.ctx.currentTime;
    if (mus.next < t) { mus.next = t + 0.05; }   // вкладка спала — не догонять
    while (mus.next < t + 0.35) {
      var M = mus.tr, E = 30 / M.bpm, i = mus.step++, bar = Math.floor(i / 8) % 8, e = i % 8, n = M.m[bar][e], at = mus.next, len = 1;
      while (e + len < 8 && len < 4 && !M.m[bar][e + len]) { len++; }   // нота тянется на паузы за ней
      if (n) { tone(n, at, E * (len - 0.1), M.lead, M.vol); }
      tone(M.root[bar % 4] + (e % 2 ? 12 : 0), at, E * 0.9, 'triangle', 0.13);
      if (e % M.kick === 0) { var o = A.ctx.createOscillator(), g = A.ctx.createGain(); o.frequency.setValueAtTime(150, at); o.frequency.exponentialRampToValueAtTime(45, at + 0.12); g.gain.setValueAtTime(0.22, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.15); o.connect(g); g.connect(A.out); o.start(at); o.stop(at + 0.17); }
      if (e % 4 === 2) { hiss(at, 'bandpass', 1800, 0.12, 0.12); }
      if (e % 2) { hiss(at, 'highpass', 7000, 0.04, 0.05); }
      mus.next += E;
    }
  }
  function musicStart(tr) { if (mus) { return; } mus = { tr: MUS[tr], next: 0, step: 0, timer: setInterval(musicTick, 90) }; musicTick(); }
  function musicStop() { if (mus) { clearInterval(mus.timer); mus = null; } }
  function thud(power) {   // удар о торос, power 0..1
    if (!A || A.ctx.state !== 'running') { return; }
    var ctx = A.ctx, t = ctx.currentTime, src = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain(), o = ctx.createOscillator(), og = ctx.createGain();
    src.buffer = A.nb; fl.type = 'lowpass'; fl.frequency.value = 700 + 1500 * power;
    g.gain.setValueAtTime(0.9 * power, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.3);
    og.gain.setValueAtTime(0.8 * power, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    src.connect(fl); fl.connect(g); g.connect(A.out); o.connect(og); og.connect(A.out);
    src.start(t); src.stop(t + 0.4); o.start(t); o.stop(t + 0.4);
  }
  document.addEventListener('visibilitychange', function () {
    if (!A) { return; }
    if (document.hidden) { A.ctx.suspend(); } else if (!mute) { A.ctx.resume(); }
  });
  var sndBtn = document.querySelector('.drv-snd');
  function sndShow() { if (sndBtn) { sndBtn.setAttribute('aria-pressed', String(!mute)); sndBtn.title = mute ? 'Звук выключен' : 'Звук включён'; } }
  sndShow();
  if (sndBtn) {
    sndBtn.addEventListener('click', function () {
      mute = !mute; sndShow();
      try { localStorage.setItem('drv-mute', mute ? '1' : '0'); } catch (e) {}
      if (mute) { if (A) { A.ctx.suspend(); } } else { audio(); }
      sndBtn.blur();
    });
  }
  document.addEventListener('keydown', function (e) { key(e, true); if (KEY[e.code]) { audio(); } });
  document.addEventListener('keyup', function (e) { key(e, false); });
  // вид из кабины / сзади — C (как в большинстве гонок) или V (как в GTA): та же кнопка-«глаз» (boat-lite.js)
  document.addEventListener('keydown', function (e) {
    if ((e.code === 'KeyC' || e.code === 'KeyV') && !e.repeat && !ownKey(e)) { var b = document.querySelector('.b3d-pov'); if (b) { b.click(); b.blur(); } }
  });
  document.addEventListener('contextmenu', function (e) { if (!/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) { e.preventDefault(); } });   // ПКМ в игре — без меню браузера (в поле имени — можно: вставить)
  window.addEventListener('blur', function () { for (var k in keys) { keys[k] = false; } });   // ушли из окна с зажатой клавишей

  // полный экран: кнопка; на телефоне — сам при первом нажатии кнопок управления (браузер разрешает только по нажатию; на iPhone API нет)
  var fsBtn = document.querySelector('.drv-fs'), coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  function fsGo(on) {
    var d = document.documentElement;
    if (on && !document.fullscreenElement && d.requestFullscreen) { d.requestFullscreen().catch(function () {}); }
    if (!on && document.fullscreenElement && document.exitFullscreen) { document.exitFullscreen().catch(function () {}); }
  }
  if (fsBtn) {
    fsBtn.hidden = !document.fullscreenEnabled;
    fsBtn.addEventListener('click', function () { fsGo(!document.fullscreenElement); fsBtn.blur(); });
    document.addEventListener('fullscreenchange', function () {
      var on = !!document.fullscreenElement;
      fsBtn.setAttribute('aria-pressed', String(on)); fsBtn.setAttribute('aria-label', on ? 'Выйти из полного экрана' : 'Во весь экран'); fsBtn.title = fsBtn.getAttribute('aria-label');
    });
  }
  // подсказка — сразу под верхней панелью: на узком экране панель в две строки
  var hudEl = document.querySelector('.drv-hud'), msgEl = document.querySelector('.drv-msg');
  if (hudEl && msgEl && window.ResizeObserver) {
    new ResizeObserver(function () { msgEl.style.top = Math.round(hudEl.getBoundingClientRect().bottom + 8) + 'px'; }).observe(hudEl);
  }

  // кнопки на телефоне: держишь — работает; несколько пальцев сразу (газ + руль)
  Array.prototype.forEach.call(document.querySelectorAll('.drv-pad button'), function (b) {
    var k = b.getAttribute('data-k');
    function set(v) { keys[k] = v; b.classList.toggle('on', v); }
    b.addEventListener('pointerdown', function (e) { e.preventDefault(); b.setPointerCapture(e.pointerId); set(true); audio(); if (coarse) { fsGo(true); } });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { b.addEventListener(n, function () { set(false); }); });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); });   // долгое нажатие — не меню
  });

  document.addEventListener('boat3d-fail', function () {
    var f = document.querySelector('.drv-fail');
    if (f) { f.hidden = false; }
  });

  // псевдослучайное 0..1 от номера клетки и номера свойства: одно и то же при каждом проезде
  function rnd(ix, iz, k) { var v = Math.sin(ix * 127.1 + iz * 311.7 + k * 74.7) * 43758.5453; return v - Math.floor(v); }
  function soft(a, b, v) { var t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); }


  // ---------- слалом: три сложности, у каждой своя постоянная трасса и свой рекорд; старт впереди лодки (нос на +x), ворота змейкой, финиш ----------
  // средняя — прежняя трасса (seed 0)
  var LEVELS = {
    easy: { n: 8, step: 40, w: 10, o0: 5, o1: 4, seed: 1, best: 'drv2-best-easy' },   // drv2 — время от «Вперёд!»: прежние рекорды (drv-best…) несравнимы
    mid: { n: 12, step: 34, w: 7, o0: 8, o1: 6, seed: 0, best: 'drv2-best-mid' },
    hard: { n: 16, step: 28, w: 5, o0: 10, o1: 6, seed: 2, best: 'drv2-best-hard' }
  };
  var level = 'mid', COURSE = [];
  try { if (LEVELS[localStorage.getItem('drv-level')]) { level = localStorage.getItem('drv-level'); } } catch (e) {}
  // моторы: каждый следующий сильнее (тяга и раскрутка винта); у каждого свои рекорды и таблица лидеров. Те же числа — в server/board.js
  var ENG = { std: { n: 'стандарт', thrust: 2.2, spool: 2.5 }, pro: { n: 'мощный', thrust: 3.2, spool: 3 }, rk: { n: 'ракета', thrust: 4.6, spool: 3.5 } }, EORD = ['std', 'pro', 'rk'], eng = 'std';
  try { if (ENG[localStorage.getItem('drv-eng')]) { eng = localStorage.getItem('drv-eng'); } } catch (e) {}
  function engSet() { P.thrust = ENG[eng].thrust; P.spool = ENG[eng].spool; }
  function es() { return eng === 'std' ? '' : '-' + eng; }   // суффикс ключей рекордов
  engSet();
  function makeCourse() {
    var L = LEVELS[level];
    COURSE.length = 0;
    for (var i = 0; i <= L.n + 1; i++) {
      var end = i === 0 || i === L.n + 1, z = end ? 0 : (i % 2 ? 1 : -1) * (L.o0 + rnd(i, L.seed, 90) * L.o1);
      COURSE.push({ x: 15 + i * L.step, z: z, w: end ? 10 : L.w, kind: i === 0 ? 'start' : i === L.n + 1 ? 'finish' : i % 2 ? 'red' : 'blue' });
    }
  }
  makeCourse();
  function segDist(px, pz, ax, az, bx, bz) {   // расстояние от точки до отрезка
    var dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(px - ax - dx * t, pz - az - dz * t);
  }
  function nearCourse(x, z, m) {   // торосу не место в воротах и в коридоре между ними
    for (var i = 0; i < COURSE.length; i++) {
      var g = COURSE[i];
      if (Math.hypot(x - g.x, z - g.z) < g.w / 2 + m) { return true; }
      if (i && segDist(x, z, COURSE[i - 1].x, COURSE[i - 1].z, g.x, g.z) < 3 + m) { return true; }
    }
    return segDist(x, z, 0, 0, COURSE[0].x, 0) < 3 + m;   // и между стартовой точкой и стартом
  }
  function cross(ax, az, bx, bz, cx, cz, dx, dz) {   // пересекаются ли отрезки AB и CD
    function o(px, pz, qx, qz, rx, rz) { return (qx - px) * (rz - pz) - (qz - pz) * (rx - px); }
    return o(ax, az, bx, bz, cx, cz) * o(ax, az, bx, bz, dx, dz) < 0 && o(cx, cz, dx, dz, ax, az) * o(cx, cz, dx, dz, bx, bz) < 0;
  }
  function fmt(t) { var m = Math.floor(t / 60), sec = t - m * 60; return m + ':' + (sec < 10 ? '0' : '') + sec.toFixed(1); }
  document.addEventListener('boat3d-ready', function (e) {
    var spd = document.querySelector('.drv-spd b'), shown = -1;
    var h = e.detail.drive(step), T = h.T, tex = h.ground.material.map;
    h.turn.rotation.y = Math.PI / 2;   // камера сзади: нос (+x) — от камеры

    var rig = h.rig(), RUDA = 0.45;   // рули (строит boat-lite.js); до ~26° в каждую сторону
    h.ground.scale.set(2, 2, 1); tex.repeat.set(30, 30);   // лёд вдвое шире (растворяется на 28–60 м), плитка та же 4 м: дальние торосы стоят на льду

    // ---------- материалы и заготовки ----------
    function spot(stops, n) {   // круглое мягкое пятно на холсте n×n: stops — [доля радиуса, 'rgba(…)']
      var c = document.createElement('canvas'); c.width = c.height = n;
      var k = c.getContext('2d'), g = k.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
      stops.forEach(function (st) { g.addColorStop(st[0], st[1]); });
      k.fillStyle = g; k.fillRect(0, 0, n, n);
      return k;
    }
    // снег: белое пятно с неровным краем (вмятины от ветра) и зерном; края мягко уходят в лёд
    var sk = spot([[0, 'rgba(250,252,255,1)'], [0.62, 'rgba(244,248,252,.95)'], [1, 'rgba(240,245,250,0)']], 256), i;
    for (i = 0; i < 160; i++) {
      var a0 = Math.random() * 6.283, r0 = 60 + Math.random() * 60;
      sk.fillStyle = 'rgba(' + (Math.random() < 0.5 ? '255,255,255,.25' : '205,218,232,.18') + ')';
      sk.beginPath(); sk.arc(128 + Math.cos(a0) * r0, 128 + Math.sin(a0) * r0, 4 + Math.random() * 14, 0, 6.283); sk.fill();
    }
    var snowT = new T.CanvasTexture(sk.canvas); snowT.encoding = T.sRGBEncoding;
    var snowM = new T.MeshStandardMaterial({ map: snowT, transparent: true, depthWrite: false, roughness: 1, metalness: 0, envMapIntensity: 0.35 });
    var snowG = new T.CircleGeometry(1, 40); snowG.rotateX(-Math.PI / 2);
    // торос: льдины — наклонённые плиты, голубоватые, гладкие (блики неба)
    // полынья: тёмная вода с отражением неба (полупрозрачная — сквозь неё видно отражение лодки, как во льду), по краю — светлая кромка льда
    var waterM = new T.MeshStandardMaterial({ color: new T.Color('#173543').convertSRGBToLinear(), roughness: 0.06, metalness: 0.2, envMapIntensity: 1.1, transparent: true, opacity: 0.86, depthWrite: false });
    var rimM = new T.MeshStandardMaterial({ color: new T.Color('#eef4f9').convertSRGBToLinear(), roughness: 0.7, metalness: 0, envMapIntensity: 0.35, transparent: true, depthWrite: false });
    var iceM = new T.MeshStandardMaterial({ color: new T.Color('#d4e6f4').convertSRGBToLinear(), roughness: 0.25, metalness: 0, envMapIntensity: 0.8 });
    var slabG = new T.BoxGeometry(1, 1, 1);
    var poleG = new T.CylinderGeometry(0.03, 0.03, 1.6, 8); poleG.translate(0, 0.8, 0);
    var poleM = [new T.MeshStandardMaterial({ color: 0xe8692e, roughness: 0.6 }), new T.MeshStandardMaterial({ color: 0x1d2125, roughness: 0.6 })];

    // ---------- клетки мира: две сетки ----------
    // мелкая (CELL): торос (30 %) и вешка (50 %); крупная (ZONE): снежное поле (45 %) или полынья (30 %) — большие, чтобы успеть почувствовать смену.
    // У старта торосов и воды нет. Что в клетке — только от номера: zoneSpec считает поле без геометрии (торосу и вешке — не попасть в воду)
    var grids = [{ size: CELL, near: NEAR, map: {}, build: build }, { size: ZONE, near: 2, map: {}, build: buildZ }];
    var rocks = [], snows = [], waters = [], poles = [], flying = [];
    function zoneSpec(ix, iz) {
      var k = rnd(ix, iz, 50), cx = (ix + 0.5) * ZONE, cz = (iz + 0.5) * ZONE, z = null;
      var start = Math.abs(ix + 0.5) < 1.5 && Math.abs(iz + 0.5) < 1.5;
      if (k < 0.45) {
        var S = 10 + rnd(ix, iz, 51) * 12, sx = 0.8 + rnd(ix, iz, 52) * 0.5;
        z = { snow: true, S: S, sx: sx, rot: rnd(ix, iz, 53) * 3.14, ext: S * Math.max(1, sx) };
      } else if (k < 0.75 && !start) {
        var W0 = 9 + rnd(ix, iz, 54) * 6, f1 = rnd(ix, iz, 55) * 6.283, f2 = rnd(ix, iz, 56) * 6.283;
        z = { water: true, rf: function (t) { return W0 * (1 + 0.16 * Math.sin(3 * t + f1) + 0.09 * Math.sin(5 * t + f2)); }, ext: W0 * 1.25 + 0.3 };
      }
      if (!z) { return null; }
      var off = Math.max(0, ZONE / 2 - z.ext);   // поле не вылезает за свою клетку, если помещается
      z.x = cx + (rnd(ix, iz, 57) - 0.5) * 2 * off; z.z = cz + (rnd(ix, iz, 58) - 0.5) * 2 * off;
      return z;
    }
    function inWater(x, z, m) {   // точка ближе m к полынье?
      var bx = Math.floor(x / ZONE), bz = Math.floor(z / ZONE);
      for (var ix = bx - 1; ix <= bx + 1; ix++) {
        for (var iz = bz - 1; iz <= bz + 1; iz++) {
          var w = zoneSpec(ix, iz);
          if (w && w.water && Math.hypot(x - w.x, z - w.z) < w.rf(Math.atan2(-(z - w.z), x - w.x)) + m) { return true; }
        }
      }
      return false;
    }
    function rockSpec(ix, iz) {   // торос клетки без геометрии: смещение от центра клетки, размер, круг столкновения — или null
      var cx = (ix + 0.5) * CELL, cz = (iz + 0.5) * CELL, ox = (rnd(ix, iz, 1) - 0.5) * CELL * 0.5, oz = (rnd(ix, iz, 2) - 0.5) * CELL * 0.5;
      var start = Math.abs(ix + 0.5) < 2 && Math.abs(iz + 0.5) < 2, R = 1 + rnd(ix, iz, 3) * 1.6;
      if (rnd(ix, iz, 0) < 0.3 && !start && !inWater(cx + ox, cz + oz, R + 1) && !nearCourse(cx + ox, cz + oz, R)) { return { ox: ox, oz: oz, R: R, x: cx + ox, z: cz + oz, r: R * 0.85 }; }
      return null;
    }
    function build(ix, iz) {
      var g = new T.Group(), c = { g: g, x: (ix + 0.5) * CELL, z: (iz + 0.5) * CELL, ext: 0, rock: null, pole: null, mats: [] }, j;
      var rs = rockSpec(ix, iz);
      if (rs) {
        var ox = rs.ox, oz = rs.oz, R = rs.R;
        var n = 3 + Math.floor(rnd(ix, iz, 4) * 4), slabs = [];
        for (j = 0; j < n; j++) {
          var m = new T.Object3D(), q = j * 5 + 10;
          var w = 0.6 + rnd(ix, iz, q) * 0.9 * R, ht = 0.4 + rnd(ix, iz, q + 1) * 0.7 * R / 1.5;
          m.scale.set(w, ht, 0.12 + rnd(ix, iz, q + 2) * 0.15);
          var aa = rnd(ix, iz, q + 3) * 6.283, rr = rnd(ix, iz, q + 4) * R * 0.55;
          m.position.set(ox + Math.cos(aa) * rr, ht * 0.3, oz + Math.sin(aa) * rr);
          m.rotation.set((rnd(ix, iz, q + 5) - 0.5) * 0.9, aa, (rnd(ix, iz, q + 6) - 0.5) * 0.9);
          m.updateMatrix(); slabs.push(m.matrix);
        }
        var rm = new T.Mesh(merge(slabG, slabs), fadeM(iceM, c)); rm.userData.own = true; g.add(rm);   // одна деталь — один вызов отрисовки
        c.rock = { x: rs.x, z: rs.z, r: rs.r };
      }
      if (rnd(ix, iz, 8) < 0.5) {
        var px = (rnd(ix, iz, 10) - 0.5) * CELL * 0.9, pz = (rnd(ix, iz, 11) - 0.5) * CELL * 0.9;
        var bad = (c.rock && Math.hypot(c.x + px - c.rock.x, c.z + pz - c.rock.z) < c.rock.r + 0.8) || inWater(c.x + px, c.z + pz, 0.8) || nearCourse(c.x + px, c.z + pz, 0.5);   // не в торосе, не в полынье и не на трассе слалома
        if (!bad) {
          var p = new T.Mesh(poleG, fadeM(poleM[rnd(ix, iz, 9) < 0.5 ? 0 : 1], c));
          p.position.set(px, 0, pz); p.rotation.set((rnd(ix, iz, 12) - 0.5) * 0.14, 0, (rnd(ix, iz, 13) - 0.5) * 0.14); g.add(p);   // чуть вкось, до ±4°
          c.pole = { m: p, x: c.x + px, z: c.z + pz, broken: false };
        }
      }
      h.world.add(g);
      return c;
    }
    function buildZ(ix, iz) {
      var zs = zoneSpec(ix, iz), g = new T.Group(), c = { g: g, x: 0, z: 0, ext: 0, snow: null, water: null, mats: [] };
      h.world.add(g);
      if (!zs) { c.x = (ix + 0.5) * ZONE; c.z = (iz + 0.5) * ZONE; return c; }
      c.x = zs.x; c.z = zs.z; c.ext = zs.ext;
      if (zs.snow) {
        var sm = new T.Mesh(snowG, fadeM(snowM, c));
        sm.scale.set(zs.S * zs.sx, 1, zs.S); sm.rotation.y = zs.rot;
        sm.position.y = 0.01; sm.renderOrder = 0;   // над льдом (renderOrder −1)
        g.add(sm);
        c.snow = zs;
      } else {   // полынья: неровный край — радиус от угла (тот же и для физики); кромка чуть шире воды и под ней
        [[rimM, 0.4, 0.006], [waterM, 0, 0.012]].forEach(function (L) {
          var sh = new T.Shape();
          for (var u = 0; u <= 72; u++) { var t = u / 72 * 6.283, r = zs.rf(t) + L[1]; (u ? sh.lineTo : sh.moveTo).call(sh, Math.cos(t) * r, Math.sin(t) * r); }
          var wg = new T.ShapeGeometry(sh); wg.rotateX(-Math.PI / 2);   // (x, y) формы → (x, −z)
          var wm = new T.Mesh(wg, fadeM(L[0], c)); wm.userData.own = true; wm.position.y = L[2]; wm.renderOrder = 0; g.add(wm);
        });
        c.water = { x: zs.x, z: zs.z, rf: zs.rf, r: zs.ext };
      }
      return c;
    }
    // своя копия материала на клетку: прозрачность — по расстоянию (дальние проявляются)
    function fadeM(m0, c) { var m = m0.clone(); m.transparent = true; m.userData.op0 = m0.opacity; c.mats.push(m); return m; }
    // плиты тороса — в одну геометрию: box с матрицами каждой плиты
    function merge(box, mats) {
      var bp = box.attributes.position, bn = box.attributes.normal, bi = box.index.array, nv = bp.count;
      var pos = new Float32Array(nv * 3 * mats.length), nor = new Float32Array(nv * 3 * mats.length), idx = [], v = new T.Vector3(), nm = new T.Matrix3();
      mats.forEach(function (mx, j) {
        nm.getNormalMatrix(mx);
        for (var q = 0; q < nv; q++) {
          v.fromBufferAttribute(bp, q).applyMatrix4(mx); v.toArray(pos, (j * nv + q) * 3);
          v.fromBufferAttribute(bn, q).applyMatrix3(nm).normalize(); v.toArray(nor, (j * nv + q) * 3);
        }
        for (q = 0; q < bi.length; q++) { idx.push(bi[q] + j * nv); }
      });
      var g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(pos, 3)); g.setAttribute('normal', new T.BufferAttribute(nor, 3)); g.setIndex(idx);
      return g;
    }
    function drop(c) {   // убрать клетку из сцены и освободить её материалы и свою геометрию (у тороса и полыньи)
      h.world.remove(c.g);
      c.mats.forEach(function (m) { m.dispose(); });
      c.g.children.forEach(function (m) { if (m.userData.own) { m.geometry.dispose(); } });
    }
    function resetWorld() {   // другая трасса — клетки строим заново (торосы обходят новую трассу)
      grids.forEach(function (G) { for (var k in G.map) { drop(G.map[k]); } G.map = {}; });
      rocks = []; snows = []; waters = []; poles = [];
    }
    function cellsAround() {
      rocks = []; snows = []; waters = []; poles = [];
      grids.forEach(function (G) {
        var bx = Math.floor(s.x / G.size), bz = Math.floor(s.z / G.size), want = {}, k, ix, iz;
        for (ix = bx - G.near; ix <= bx + G.near; ix++) {
          for (iz = bz - G.near; iz <= bz + G.near; iz++) {
            k = ix + ',' + iz; want[k] = true;
            if (!G.map[k]) { G.map[k] = G.build(ix, iz); }
          }
        }
        for (k in G.map) {
          var c = G.map[k];
          if (!want[k]) { drop(c); delete G.map[k]; continue; }
          if (c.rock) { rocks.push(c.rock); } if (c.snow) { snows.push(c.snow); } if (c.water) { waters.push(c.water); } if (c.pole && !c.pole.broken) { poles.push(c.pole); }
        }
      });
    }

    // ---------- снежная пыль из-под кормы: точки в мировых координатах, у каждой своя прозрачность ----------
    var PN = 1600, pPos = new Float32Array(PN * 3), pCol = new Float32Array(PN * 4), pv = [], pNext = 0;
    for (i = 0; i < PN; i++) { pv.push({ vx: 0, vy: 0, vz: 0, life: 0, max: 1, c: 0 }); }
    var pGeo = new T.BufferGeometry();
    pGeo.setAttribute('position', new T.BufferAttribute(pPos, 3));
    pGeo.setAttribute('color', new T.BufferAttribute(pCol, 4));
    var dotT = new T.CanvasTexture(spot([[0, 'rgba(255,255,255,1)'], [0.5, 'rgba(255,255,255,.6)'], [1, 'rgba(255,255,255,0)']], 64).canvas);
    var dust = new T.Points(pGeo, new T.PointsMaterial({ size: 0.5, map: dotT, vertexColors: true, transparent: true, depthWrite: false }));
    dust.frustumCulled = false; dust.renderOrder = 2;
    h.world.add(dust);
    function emit(n, fx, fz, vf) {
      for (var j = 0; j < n; j++) {
        // из-под бортов по всей длине: в сторону от борта и вверх, с частью скорости лодки — облако висит рядом и отстаёт постепенно
        var p = pv[pNext], o = pNext * 3, sd = Math.random() < 0.5 ? -1 : 1, along = (Math.random() - 0.7) * 1.6, side = sd * 0.7;
        pPos[o] = s.x + fx * along - fz * side; pPos[o + 1] = 0.05; pPos[o + 2] = s.z + fz * along + fx * side;
        var blow = 1 + 4 * s.thr, out = sd * (0.8 + Math.abs(vf) * 0.12) * Math.random(), keep = 0.75;   // поток винта сдувает назад, борт — в сторону
        p.vx = s.vx * keep - fx * blow - fz * out + (Math.random() - 0.5); p.vz = s.vz * keep - fz * blow + fx * out + (Math.random() - 0.5);
        p.vy = 0.5 + Math.random() * (0.8 + Math.abs(vf) * 0.06);
        p.max = p.life = 0.6 + Math.random() * 0.8; p.c = Math.random() < s.wet ? 1.2 : tint();   // на воде — голубые брызги
        pNext = (pNext + 1) % PN;
      }
    }
    // половина крупинок серо-голубая (в тени): чисто белые на белом снегу и льду не видно
    function tint() { return Math.random() < 0.5 ? 0.5 + Math.random() * 0.5 : 0; }
    // удар о торос: веер ледяной крошки от точки удара — наружу по нормали, вверх и вдогонку лодке
    function burst(x, z, nx, nz, n) {
      for (var j = 0; j < n; j++) {
        var p = pv[pNext], o = pNext * 3, k = 1 + Math.random() * 4;
        pPos[o] = x + (Math.random() - 0.5) * 0.6; pPos[o + 1] = 0.1 + Math.random() * 0.6; pPos[o + 2] = z + (Math.random() - 0.5) * 0.6;
        p.vx = nx * k + s.vx * 0.3 + (Math.random() - 0.5) * 3; p.vz = nz * k + s.vz * 0.3 + (Math.random() - 0.5) * 3;
        p.vy = 1 + Math.random() * 3;
        p.max = p.life = 0.8 + Math.random() * 1; p.c = Math.random() < s.wet ? 1.2 : tint();
        pNext = (pNext + 1) % PN;
      }
    }
    var emitAcc = 0;
    function dustStep(dt, gy) {
      for (var j = 0; j < PN; j++) {
        var p = pv[j], o = j * 3;
        if (p.life <= 0) { pCol[j * 4 + 3] = 0; continue; }
        p.life -= dt; p.vy -= 1.6 * dt;
        var damp = Math.exp(-0.9 * dt); p.vx *= damp; p.vz *= damp;   // лёгкий снег — воздух его тормозит
        pPos[o] += p.vx * dt; pPos[o + 1] = Math.max(0.02, pPos[o + 1] + p.vy * dt); pPos[o + 2] += p.vz * dt;
        var f = p.life / p.max; pCol[j * 4] = 1 - 0.24 * p.c; pCol[j * 4 + 1] = 1 - 0.16 * p.c; pCol[j * 4 + 2] = 1 - 0.05 * p.c; pCol[j * 4 + 3] = 0.75 * f * Math.min(1, (1 - f) * 8);
      }
      pGeo.attributes.position.needsUpdate = true; pGeo.attributes.color.needsUpdate = true;
      dust.position.set(-s.x, gy, -s.z);   // частицы — в мировых координатах
    }


    // ---------- след: одна широкая полоса — дно плоское; на снегу заметная, на льду — едва; кольцевой буфер отрезков в мировых координатах
    // TN отрезков по ≥ 0,25 м: след тянется метров на 70–90, дальше лёд уже растворён
    var TN = 260, TW = 1.0, tPos = new Float32Array(TN * 6 * 3), tCol = new Float32Array(TN * 6 * 4), tNext = 0, tLast = null;
    var tGeo = new T.BufferGeometry();
    tGeo.setAttribute('position', new T.BufferAttribute(tPos, 3)); tGeo.setAttribute('color', new T.BufferAttribute(tCol, 4));
    var trail = new T.Mesh(tGeo, new T.MeshBasicMaterial({ color: new T.Color('#8a9fb8').convertSRGBToLinear(), vertexColors: true, transparent: true, depthWrite: false }));
    trail.frustumCulled = false; trail.renderOrder = 1;   // над снегом (0), под пылью (2)
    h.world.add(trail);
    function trailStep(fx, fz, sn, gy) {
      trail.position.set(-s.x, gy + 0.004, -s.z);
      var cx = s.x - fx * 0.3, cz = s.z - fz * 0.3;   // края полосы под кормой: [левый x, z, правый x, z]
      var ends = [[cx + fz * TW / 2, cz - fx * TW / 2, cx - fz * TW / 2, cz + fx * TW / 2]];
      if (!tLast || Math.hypot(s.x - tLast.x, s.z - tLast.z) > 3) { tLast = { x: s.x, z: s.z, e: ends }; return; }   // старт или рывок — без отрезка
      if (Math.hypot(s.x - tLast.x, s.z - tLast.z) < 0.25) { return; }
      var al = (0.12 + 0.5 * sn) * (1 - s.wet);   // на воде следа нет
      ends.forEach(function (e, j) {
        var a = tLast.e[j], q = tNext * 6, v = [[a[0], a[1]], [a[2], a[3]], [e[2], e[3]], [a[0], a[1]], [e[2], e[3]], [e[0], e[1]]];
        v.forEach(function (pt, m) {
          tPos.set([pt[0], 0, pt[1]], (q + m) * 3);
          tCol.set([1, 1, 1, al], (q + m) * 4);
        });
      });
      tNext = (tNext + 1) % TN; tLast = { x: s.x, z: s.z, e: ends };
      tGeo.attributes.position.needsUpdate = true; tGeo.attributes.color.needsUpdate = true;
    }

    // ---------- слалом: ворота, маяк над следующими, время, штрафы ----------
    var gateM = { red: '#d8322a', blue: '#2a62c9', start: '#2fae4a', finish: '#1d2125' };
    var flagG = new T.PlaneGeometry(0.55, 0.38); flagG.translate(0.3, 1.75, 0);
    var gpoleG = new T.CylinderGeometry(0.04, 0.04, 2, 8); gpoleG.translate(0, 1, 0);
    var whiteM = new T.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.6 });
    var beacon = new T.Mesh(new T.CylinderGeometry(0.3, 0.3, 12, 16, 1, true), new T.MeshBasicMaterial({ color: 0xffb000, transparent: true, opacity: 0.3, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }));
    beacon.geometry.translate(0, 6, 0); beacon.renderOrder = 3; h.world.add(beacon);
    var gates = [], race = { st: 'ready', t: 0, k: 0, next: 0, pen: 0, hold: 0, cd: false, wait: false, splits: [], rec: [], gi: 0 }, best = 0;
    // рекорд сложности: время, отсечки по воротам (с штрафом) и призрак — заезд по 10 точкам в секунду [t, x, z, курс]
    var bestSplits = null, ghostData = null;
    function loadBest() {
      best = 0; bestSplits = ghostData = null;
      try {
        var key = LEVELS[level].best + es();
        best = +localStorage.getItem(key) || 0;
        bestSplits = JSON.parse(localStorage.getItem(key + '-splits') || 'null');
        ghostData = JSON.parse(localStorage.getItem(key + '-ghost') || 'null');
      } catch (e1) {}
      if (!Array.isArray(ghostData) || ghostData.length < 2) { ghostData = null; }
      if (!Array.isArray(bestSplits)) { bestSplits = null; }
    }
    loadBest();
    var elTime = document.querySelector('.drv-time'), elMsg = document.querySelector('.drv-msg'), shownT = '';
    var msgT = 0;
    function pop(el) { el.classList.remove('drv-pop'); void el.offsetWidth; el.classList.add('drv-pop'); }   // перезапуск анимации появления
    // крупная надпись по ходу заезда, гаснет через 2,5 с; cls — 'pen' (штраф, красная) или 'cd' (отсчёт, огромная); sub — строка отсечки (good — зелёная)
    function msg(t, cls, sub, good) {
      if (!elMsg) { return; }
      elMsg.textContent = t; elMsg.className = 'drv-msg' + (cls ? ' ' + cls : ''); clearTimeout(msgT);
      if (sub) { var d = document.createElement('span'); d.className = 'd ' + (good ? 'good' : 'bad'); d.textContent = sub; elMsg.appendChild(document.createElement('br')); elMsg.appendChild(d); }
      if (t) { pop(elMsg); msgT = setTimeout(function () { elMsg.textContent = ''; }, cls === 'cd' ? 900 : 2500); }
    }
    function fmtD(d) { return (d < 0 ? '−' : '+') + Math.abs(d).toFixed(1).replace('.', ','); }   // разница с рекордом
    // итог заезда — карточка по центру: время, штраф и сложность, рекорд или лучшее, «Ещё раз»
    var elEnd = document.querySelector('.drv-end');
    function endCard(tot, pen, rec, old) {   // old — прежний рекорд (0 — не было)
      if (!elEnd) { return; }
      elEnd.classList.remove('saf'); elEnd.querySelector('.h').textContent = 'Финиш';
      elEnd.querySelector('.big').textContent = fmt(tot);
      elEnd.querySelector('.sub').textContent = (pen ? 'штраф +' + pen + ' с · ' : 'без штрафа · ') + 'уровень ' + LNAME[level];
      var rc = elEnd.querySelector('.rec'); rc.hidden = !rec; rc.textContent = 'Новый рекорд!' + (old ? ' ' + fmtD(tot - old) : '');
      var b = elEnd.querySelector('.best'); b.hidden = rec; b.textContent = 'Лучшее ' + fmt(best) + ' (' + fmtD(tot - best) + ')';
      elEnd.hidden = false; pop(elEnd);
    }
    if (elEnd) { elEnd.querySelector('.again').addEventListener('click', function () { restart(); this.blur(); }); }
    // ---------- таблица лидеров (/drive-board; здесь — js/board-local.js, в этом браузере): 10 лучших на сложность; после финиша — список и, если время проходит, поле для имени ----------
    var board = {}, lastRun = null, elLb0 = elEnd && elEnd.querySelector('.drv-top'), elLbF = elEnd && elEnd.querySelector('.lb-f'), elLbE = elEnd && elEnd.querySelector('.lb-e');
    function boardLoad(lv, done) {
      fetch('/drive-board?l=' + lv + '&e=' + eng).then(function (r) { return r.json(); }).then(function (d) { if (Array.isArray(d.top)) { board[lv] = d.top; } if (done) { done(); } }).catch(function () {});
    }
    function boardShow(top, me, ol) {   // me — место (1…), подсветить; ol — список (по умолчанию на финишной плашке)
      var elLb = ol || elLb0;
      if (!elLb) { return; }
      elLb.textContent = '';
      top.forEach(function (e, i) {
        var li = document.createElement('li'), n = document.createElement('span'), t = document.createElement('span');
        n.className = 'n'; n.textContent = e.n; t.className = 't'; t.textContent = fmt(e.t) + (e.p ? ' (+' + e.p + ')' : '') + (e.h ? ' ' + '♥♥♥'.slice(0, e.h) : '');   // h — жизни в сафари
        li.append(n, t); if (me === i + 1) { li.className = 'me'; }
        elLb.append(li);
      });
    }
    function boardEnd(tot) {   // на финишной плашке
      if (!elLb0) { return; }
      var top = board[lastRun.l] || [];
      boardShow(top, 0);
      elLbE.hidden = true;
      elLbF.hidden = !(top.length < 10 || tot < top[top.length - 1].t);
      if (!elLbF.hidden) { var nm = ''; try { nm = localStorage.getItem('drv-name') || ''; } catch (e8) {} elLbF.elements.name.value = nm; }
    }
    if (elLbF) {
      elLbF.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var nm = elLbF.elements.name.value.trim(), btn = elLbF.querySelector('button'), run = lastRun;
        if (!nm || !run) { return; }
        try { localStorage.setItem('drv-name', nm); } catch (e9) {}
        btn.disabled = true; elLbE.hidden = true;
        fetch('/drive-board', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ l: run.l, name: nm, t: run.t, pen: run.pen, tr: run.tr, in: run.in, e: eng }) })
          .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (x) {
            btn.disabled = false;
            if (!x.ok) { elLbE.textContent = x.d.error || 'Не получилось'; elLbE.hidden = false; return; }
            board[run.l] = x.d.top; boardShow(x.d.top, x.d.rank); elLbF.hidden = true;
            if (x.d.rank === 1 && run.l.indexOf('saf-') !== 0) { topLoad(run.l); }   // сам стал лидером — призрак лидера теперь твой
            if (!x.d.rank) { elLbE.textContent = 'В десятку не вошло'; elLbE.hidden = false; }
          })
          .catch(function () { btn.disabled = false; elLbE.textContent = 'Нет связи с сервером'; elLbE.hidden = false; });
      });
    }
    boardLoad(level);
    // кнопка с кубком: окно с таблицей, вкладки — сложности (открывается на текущей)
    var dlg = document.querySelector('.drv-board'), lbBtn = document.querySelector('.drv-lb');
    if (dlg && lbBtn && dlg.showModal) {
      var dOl = dlg.querySelector('.drv-top'), dLv = level;
      var dShow = function (lv) {   // lv — ключ таблицы: easy… или saf-easy…
        dLv = lv;
        var m = lv.indexOf('saf-') === 0 ? 'saf-' : '', base = lv.slice(m.length);
        dlg.querySelectorAll('.tabs button[data-l]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-l') === base)); });
        dlg.querySelectorAll('.tabs button[data-m]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-m') === m)); });
        boardShow(board[lv] || [], 0, dOl);
        boardLoad(lv, function () { if (dLv === lv && dlg.open) { boardShow(board[lv] || [], 0, dOl); } });   // свежая с сервера
      };
      dlg.querySelectorAll('.tabs button[data-l]').forEach(function (b) { b.addEventListener('click', function () { dShow((dLv.indexOf('saf-') === 0 ? 'saf-' : '') + b.getAttribute('data-l')); }); });
      dlg.querySelectorAll('.tabs button[data-m]').forEach(function (b) { b.addEventListener('click', function () { dShow(b.getAttribute('data-m') + dLv.replace('saf-', '')); }); });
      lbBtn.addEventListener('click', function () { for (var k in keys) { keys[k] = false; } dShow((saf ? 'saf-' : '') + level); dlg.showModal(); lbBtn.blur(); });
      dlg.addEventListener('click', function (ev) {   // клик мимо окна (по подложке) — закрыть; по полям окна — нет
        var r = dlg.getBoundingClientRect();
        if (ev.target === dlg && (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom)) { dlg.close(); }
      });
    } else if (lbBtn) { lbBtn.hidden = true; }
    // ---------- старт и финиш — надувные арки: белые трубы, на плечах START/FINISH, сверху синий баннер NARWALL с рыбой ----------
    var arcCols = [], ARC = null, ARC_R = 0.38;
    function bannerG(len, ph, back) {   // полоса на трубе (ось — z, лицом к −x; back — к +x): u — вдоль трубы слева направо, v — снизу вверх
      var r = ARC_R + 0.006, N = 12, pos = [], nor = [], uv = [], idx = [];
      for (var i = 0; i <= N; i++) {
        var f = -ph + 2 * ph * i / N, cx = (back ? 1 : -1) * Math.cos(f), cy = Math.sin(f);
        [-len / 2, len / 2].forEach(function (z) {
          pos.push(cx * r, cy * r, z); nor.push(cx, cy, 0); uv.push(back ? (len / 2 - z) / len : (z + len / 2) / len, i / N);
        });
        if (i) { var k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
      }
      var g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
      return g;
    }
    function canvasTex(w, hh, draw) {
      var c = document.createElement('canvas'); c.width = w; c.height = hh;
      var t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.anisotropy = 4;
      draw(c.getContext('2d'), t);
      return t;
    }
    function bannerM(t) { return new T.MeshStandardMaterial({ map: t, roughness: 0.45, side: T.DoubleSide }); }
    function arcKit() {
      if (ARC) { return ARC; }
      var word = function (txt) {
        return bannerM(canvasTex(512, 180, function (x) {
          x.fillStyle = '#1d2125'; x.fillRect(0, 0, 512, 180);
          x.fillStyle = '#fff'; x.font = 'italic 800 104px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
          x.fillText(txt, 256, 94, 470);
        }));
      };
      var logo = bannerM(canvasTex(1536, 252, function (x, t) {
        function paint(img) {
          x.fillStyle = '#2f80c8'; x.fillRect(0, 0, 1536, 252);   // синий логотипа сайта
          x.fillStyle = '#fff'; x.font = '400 168px sans-serif'; x.textBaseline = 'middle';
          if ('letterSpacing' in x) { x.letterSpacing = '14px'; }
          var tw = x.measureText('NARWALL').width, fw = img ? 230 : 0, gap = img ? 30 : 0, x0 = (1536 - tw - fw - gap) / 2;
          if (img) { x.drawImage(img, x0, 12, fw, fw); }
          x.fillText('NARWALL', x0 + fw + gap, 136);
          t.needsUpdate = true;
        }
        paint(null);
        var im = new Image(); im.onload = function () { paint(im); }; im.src = 'img/logo-white.png';   // рыба (нарвал) — белый контур с прозрачным фоном
      }));
      ARC = { tube: new T.MeshStandardMaterial({ color: 0xf6f7f8, roughness: 0.35 }), logo: logo, start: word('START'), finish: word('FINISH') };
      return ARC;
    }
    // арка в осях ворот: трасса вдоль x, колонны на z = ±w/2; трубы — отрезками между точками (z, y), стыки — шарами
    function makeArc(grp, c, w, kind) {
      var K = arcKit(), W = w / 2, R = ARC_R, Y1 = 2.5, Y2 = 3.5, Z2 = W - 1.8;
      var tube = fadeM(K.tube, c), sph = new T.SphereGeometry(R, 20, 12);
      function seg(a, b, mat, blen) {   // a, b — [z, y]
        var dz = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dz, dy), o = new T.Group();
        o.position.set(0, (a[1] + b[1]) / 2, (a[0] + b[0]) / 2); o.rotation.x = Math.atan2(-dy, dz);   // местная z — вдоль отрезка, местная y — «верх» надписи
        var tg = new T.CylinderGeometry(R, R, len, 24, 1, true); tg.rotateX(Math.PI / 2);
        o.add(new T.Mesh(tg, tube));
        if (mat) { var m = fadeM(mat, c); [false, true].forEach(function (bk) { o.add(new T.Mesh(bannerG(blen || len * 0.92, 0.95, bk), m)); }); }
        grp.add(o);
      }
      var L0 = [-W, 0], L1 = [-W, Y1], L2 = [-Z2, Y2], R2 = [Z2, Y2], R1 = [W, Y1], R0 = [W, 0];
      seg(L0, L1); seg(L1, L2, K[kind]); seg(L2, R2, K.logo, 4.4); seg(R2, R1, K[kind]); seg(R1, R0);
      [L1, L2, R2, R1].forEach(function (p) { var b = new T.Mesh(sph, tube); b.position.set(0, p[1], p[0]); grp.add(b); });
      arcCols.push({ x: c.x, z: c.z - W, r: R }, { x: c.x, z: c.z + W, r: R });   // колонны — препятствие, как торос
    }
    function makeGates() {
      gates.forEach(function (g) {
        g.c.g.traverse(function (o) { if (o.isMesh && o.geometry !== gpoleG && o.geometry !== flagG) { o.geometry.dispose(); } });   // свои геометрии арок
        h.world.remove(g.c.g); g.c.mats.forEach(function (m) { m.dispose(); });
      });
      arcCols = [];
      gates = COURSE.map(function (cg, gi) {
        var grp = new T.Group(), c = { g: grp, x: cg.x, z: cg.z, ext: cg.w / 2, mats: [] }, col = new T.MeshStandardMaterial({ color: new T.Color(gateM[cg.kind]).convertSRGBToLinear(), roughness: 0.6, side: T.DoubleSide });
        var g = { c: c, cg: cg, poles: [] };
        if (cg.kind === 'start' || cg.kind === 'finish') { makeArc(grp, c, cg.w, cg.kind); col.dispose(); h.world.add(grp); return g; }
        [-1, 1].forEach(function (sd) {
          var pm0 = fadeM(cg.kind === 'finish' ? whiteM : col, c), pole = new T.Mesh(gpoleG, pm0), flag = new T.Mesh(flagG, fadeM(col, c));
          pole.position.set(0, 0, sd * cg.w / 2); flag.position.copy(pole.position);
          pole.quaternion.setFromEuler(new T.Euler((rnd(gi, sd, 400) - 0.5) * 0.14, 0, (rnd(gi, sd, 401) - 0.5) * 0.14));   // чуть вкось, до ±4°
          flag.quaternion.copy(pole.quaternion).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI / 2));   // флажок — вдоль трассы, наклонён с вешкой
          grp.add(pole); grp.add(flag);
          g.poles.push({ m: pole, flag: flag, x: cg.x, z: cg.z + sd * cg.w / 2, broken: false });
        });
        col.dispose();   // в сцене — только копии (fadeM)
        h.world.add(grp);
        return g;
      });
    }
    makeGates();

    // ---------- предлагаемый трек: сплайн через ворота, в каждых — ближе к внутренней вешке поворота (запас 1,2 м); лента со стрелками на льду ----------
    var line = null;
    function makeLine() {
      if (line) { h.world.remove(line.m); line.g.dispose(); line.m.material.map.dispose(); line.m.material.dispose(); }
      line = (function () {
      var pts = [new T.Vector3(0, 0, 0)];
      COURSE.forEach(function (g, i) {
        var off = 0;
        if (i > 0 && i < COURSE.length - 1) {
          var a = COURSE[i - 1], b = COURSE[i + 1], cr = (g.x - a.x) * (b.z - g.z) - (g.z - a.z) * (b.x - g.x);   // знак — куда поворачиваем после ворот
          off = Math.sign(cr) * (g.w / 2 - 1.2);
        }
        pts.push(new T.Vector3(g.x, 0, g.z + off));
      });
      var last = COURSE[COURSE.length - 1]; pts.push(new T.Vector3(last.x + 20, 0, last.z));   // выкат за финиш
      var cv = new T.CatmullRomCurve3(pts, false, 'centripetal'), N = Math.ceil(cv.getLength()), P = cv.getSpacedPoints(N);
      var HW = 0.35, pos = new Float32Array((N + 1) * 6), uv = new Float32Array((N + 1) * 4), col = new Float32Array((N + 1) * 8), idx = [], len = 0;
      for (var i = 0; i <= N; i++) {
        var p = P[i], q = P[Math.min(N, i + 1)], o = P[Math.max(0, i - 1)], tx = q.x - o.x, tz = q.z - o.z, tl = Math.hypot(tx, tz) || 1;
        var nx = -tz / tl, nz = tx / tl;   // поперёк хода
        if (i) { len += p.distanceTo(P[i - 1]); }
        pos.set([p.x + nx * HW, 0, p.z + nz * HW, p.x - nx * HW, 0, p.z - nz * HW], i * 6);
        uv.set([len / 2.5, 1, len / 2.5, 0], i * 4);   // стрелка через 2,5 м
        if (i) { var k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
      }
      // стрелка «>» вдоль u (по ходу)
      var c = document.createElement('canvas'); c.width = c.height = 64;
      var x = c.getContext('2d'); x.strokeStyle = '#fff'; x.lineWidth = 9; x.lineCap = x.lineJoin = 'round';
      x.beginPath(); x.moveTo(18, 10); x.lineTo(44, 32); x.lineTo(18, 54); x.stroke();
      var tx2 = new T.CanvasTexture(c); tx2.wrapS = T.RepeatWrapping;
      var g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(pos, 3)); g.setAttribute('uv', new T.BufferAttribute(uv, 2)); g.setAttribute('color', new T.BufferAttribute(col, 4)); g.setIndex(idx);
      var m = new T.Mesh(g, new T.MeshBasicMaterial({ map: tx2, color: new T.Color('#19c6b4').convertSRGBToLinear(), vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide }));
      m.frustumCulled = false; m.renderOrder = 1;
      h.world.add(m);
      return { m: m, P: P, col: col, g: g };
    })();
      line.m.visible = lineOn && !free && !saf;   // как lineShow: в свободной езде и сафари трека нет
    }
    // заезд на время или свободная езда (кнопка-секундомер): без заезда — ни ворот, ни трека, ни времени
    var free = false;
    try { free = localStorage.getItem('drv-free') === '1'; } catch (e6) {}
    var raceBtn = document.querySelector('.drv-race');
    var saf = false, safBtn = document.querySelector('.drv-saf'), freeBtn = document.querySelector('.drv-free'), sf = null;   // сафари (кнопка-пингвин); sf — текущая игра
    try { saf = localStorage.getItem('drv-saf') === '1'; } catch (e9) {}
    var lineOn = true;
    try { lineOn = localStorage.getItem('drv-line') !== '0'; } catch (e3) {}
    var lineBtn = document.querySelector('.drv-line');
    function lineShow() { line.m.visible = lineOn && !free && !saf; if (lineBtn) { lineBtn.setAttribute('aria-pressed', String(lineOn)); lineBtn.disabled = free || saf; } }   // трек — только у слалома: в сафари и свободной езде пункт серый
    function lineToggle() { lineOn = !lineOn; lineShow(); try { localStorage.setItem('drv-line', lineOn ? '1' : '0'); } catch (e4) {} }
    makeLine(); lineShow();
    if (lineBtn) { lineBtn.addEventListener('click', function () { lineToggle(); lineBtn.blur(); }); }
    document.addEventListener('keydown', function (ev) { if (ev.code === 'KeyT' && !ev.repeat && !ownKey(ev) && !free && !saf) { lineToggle(); } });   // трек — только в слаломе
    function lineStep(gy) {   // лента — в мировых координатах; дальняя растворяется вместе со льдом, под самой лодкой — тоже (не мешает)
      if (!lineOn || free || saf) { return; }
      line.m.position.set(-s.x, gy + 0.02, -s.z);
      for (var i = 0; i < line.P.length; i++) {
        var d = Math.hypot(line.P[i].x - s.x, line.P[i].z - s.z), al = 0.75 * soft(58, 40, d) * soft(0.5, 3, d);
        line.col[i * 8 + 3] = line.col[i * 8 + 7] = al;
        line.col[i * 8] = line.col[i * 8 + 1] = line.col[i * 8 + 2] = line.col[i * 8 + 4] = line.col[i * 8 + 5] = line.col[i * 8 + 6] = 1;
      }
      line.g.attributes.color.needsUpdate = true;
    }
    function hello() { msg(''); }   // откуда начинать, показывает трек — без вводной надписи
    hello();
    function restart() {
      s.x = s.z = s.psi = s.vx = s.vz = s.r = s.thr = s.steer = s.px = s.pz = s.ppsi = 0; s.plane = 0; s.lag = 0; h.turn.rotation.y = Math.PI / 2;
      race = { st: 'ready', t: 0, k: 0, next: 0, pen: 0, hold: free || saf ? 0 : 3, cd: !free && !saf, wait: false, splits: [], rec: [], gi: 0, n: 0, in: [], lm: -1 }; makeGates(); safReset(); shownT = '';   // hold — отсчёт 3-2-1, лодка стоит
      if (elTime) { elTime.textContent = ''; elTime.classList.remove('run'); }
      if (elEnd) { elEnd.hidden = true; }
      hello(); if (!free && !saf) { msg('3', 'cd'); }
    }
    function freeShow() {
      [[raceBtn, !free && !saf], [safBtn, saf], [freeBtn, free]].forEach(function (q) { if (q[0]) { q[0].setAttribute('aria-pressed', String(q[1])); } });
      lineShow(); ghShow();
      var lb = document.querySelector('.drv-lv'); if (lb) { lb.disabled = free; }   // в свободной езде уровень ничего не меняет — пункт серый
    }
    freeShow();
    // режим — три кнопки в меню: слалом, сафари, свободная езда; нажатие на текущий ничего не меняет
    function setMode(m) {
      var was = saf ? 'saf' : free ? 'free' : 'race';
      if (m === was) { return; }
      free = m === 'free'; saf = m === 'saf';
      try { localStorage.setItem('drv-free', free ? '1' : '0'); localStorage.setItem('drv-saf', saf ? '1' : '0'); } catch (e7) {}
      freeShow();
      if (free && was === 'race') {   // из слалома — катаемся дальше с того же места; заезд сбрасывается
        race.st = 'ready'; race.hold = 0; race.cd = false; partyStop();
        if (elTime) { elTime.textContent = ''; elTime.classList.remove('run'); } shownT = '';
        if (elEnd) { elEnd.hidden = true; }
      } else { restart(); }   // слалом — со старта с отсчётом; сафари — заново; из сафари — убрать зверей
      if (free) { msg('Свободная езда'); }
      if (saf) { msg('Сафари', '', 'собери пингвинов, берегись медведей', true); }
    }
    [[raceBtn, 'race'], [safBtn, 'saf'], [freeBtn, 'free']].forEach(function (q) { if (q[0]) { q[0].addEventListener('click', function () { setMode(q[1]); q[0].blur(); }); } });
    document.addEventListener('keydown', function (ev) { if (ev.code === 'KeyR' && !ev.repeat && !ownKey(ev)) { restart(); } });
    // сложность — одна кнопка: три столбика (заполнено 1–3), нажатие — следующая по кругу
    var lvlBtn = document.querySelector('.drv-lv'), ORDER = ['easy', 'mid', 'hard'], LNAME = { easy: 'лёгкий', mid: 'средний', hard: 'сложный' };
    function lvlShow() {
      if (!lvlBtn) { return; }
      lvlBtn.setAttribute('data-l', String(ORDER.indexOf(level) + 1));
      lvlBtn.setAttribute('aria-label', 'Уровень: ' + LNAME[level]); lvlBtn.title = 'Уровень: ' + LNAME[level];
    }
    lvlShow();
    if (lvlBtn) {
      lvlBtn.addEventListener('click', function () {
        level = ORDER[(ORDER.indexOf(level) + 1) % ORDER.length];
        try { localStorage.setItem('drv-level', level); } catch (e5) {}
        makeCourse(); resetWorld(); makeLine(); loadBest(); restart(); lvlShow(); if (!board[level]) { boardLoad(level); } if (topGhost[level] === undefined) { topLoad(level); }
        msg('Уровень: ' + LNAME[level] + (best ? ', лучшее время ' + fmt(best) : ''));
        lvlBtn.blur();   // пробел — тормоз, а не повторное нажатие
      });
    }
    // мотор — пункт меню по кругу: стандарт → мощный → ракета; заезд заново, таблицы и рекорды — этого мотора
    var engBtn = document.querySelector('.drv-eng');
    function engShow() {
      if (!engBtn) { return; }
      engBtn.setAttribute('data-e', String(EORD.indexOf(eng) + 1));
      engBtn.setAttribute('aria-label', 'Мотор: ' + ENG[eng].n); engBtn.title = 'Мотор: ' + ENG[eng].n;
    }
    engShow();
    if (engBtn) {
      engBtn.addEventListener('click', function () {
        eng = EORD[(EORD.indexOf(eng) + 1) % EORD.length];
        try { localStorage.setItem('drv-eng', eng); } catch (e15) {}
        engSet(); board = {}; topGhost = {}; loadBest(); restart(); engShow();
        if (!saf) { boardLoad(level); topLoad(level); }
        msg('Мотор: ' + ENG[eng].n + (best ? ', лучшее время ' + fmt(best) : ''));
        engBtn.blur();
      });
    }
    var againBtn = document.querySelector('.drv-again');
    if (againBtn) { againBtn.addEventListener('click', function () { restart(); againBtn.blur(); }); }   // blur — чтобы пробел (тормоз) не нажимал кнопку
    // призрак: свой рекорд (бирюзовый) или лидер таблицы (янтарный, с сервера) — пункт меню по кругу: свой → лидер → выкл
    var ghMode = 'me', ghBtn = document.querySelector('.drv-gh'), topGhost = {}, GHN = { me: 'Призрак: свой рекорд', top: 'Призрак: лидер', off: 'Призрак: выкл' };
    try { if (GHN[localStorage.getItem('drv-ghost')]) { ghMode = localStorage.getItem('drv-ghost'); } } catch (e14) {}
    function topLoad(lv) {
      fetch('/drive-board?g=' + lv + '&e=' + eng).then(function (r) { return r.json(); }).then(function (d) { topGhost[lv] = Array.isArray(d.tr) && d.tr.length > 1 ? d.tr : null; }).catch(function () {});
    }
    function ghShow() {
      if (!ghBtn) { return; }
      ghBtn.title = GHN[ghMode]; ghBtn.setAttribute('aria-label', GHN[ghMode]); ghBtn.setAttribute('aria-pressed', String(ghMode !== 'off')); ghBtn.disabled = free || saf;
      ghostM.color.set(ghMode === 'top' ? '#ffcf5a' : '#8fe8ff').convertSRGBToLinear();
    }
    var ghost = null, ghostM = new T.MeshBasicMaterial({ color: new T.Color('#8fe8ff').convertSRGBToLinear(), transparent: true, opacity: 0.32, depthWrite: false });
    function ghostMake() {   // копия модели лодки (геометрии общие) в одном полупрозрачном материале
      var b = h.boat(); if (!b) { return; }
      var cl = b.clone(); cl.rotation.set(0, 0, 0); if (b.userData.y0 !== undefined) { cl.position.y = b.userData.y0; }
      cl.traverse(function (o) { if (o.isMesh) { o.material = ghostM; o.castShadow = o.receiveShadow = false; } });
      ghost = new T.Group(); ghost.add(cl); ghost.renderOrder = 2; h.world.add(ghost);
    }
    ghShow(); topLoad(level);
    if (ghBtn) {
      ghBtn.addEventListener('click', function () {
        ghMode = { me: 'top', top: 'off', off: 'me' }[ghMode]; race.gi = 0;   // другая запись — с начала
        try { localStorage.setItem('drv-ghost', ghMode); } catch (e15) {}
        ghShow(); ghBtn.blur();
      });
    }
    function ghostStep() {   // призрак едет рекордом по времени заезда (без штрафов)
      var G = ghMode === 'top' ? topGhost[level] : ghMode === 'me' ? ghostData : null, on = !free && !saf && race.st === 'run' && G && race.t <= G[G.length - 1][0] + 1;
      if (on && !ghost) { ghostMake(); }
      if (!ghost) { return; }
      ghost.visible = !!on;
      if (!on) { return; }
      while (race.gi < G.length - 2 && G[race.gi + 1][0] <= race.t) { race.gi++; }
      var a = G[race.gi], b = G[race.gi + 1], k = Math.max(0, Math.min(1, (race.t - a[0]) / ((b[0] - a[0]) || 1)));
      ghost.position.set(a[1] + (b[1] - a[1]) * k - s.x, 0, a[2] + (b[2] - a[2]) * k - s.z);
      ghost.rotation.y = a[3] + (b[3] - a[3]) * k;   // курс не сворачивается в ±π — интерполяция прямая
    }
    function r2(v) { return Math.round(v * 100) / 100; }
    var elCmp = document.querySelector('.drv-cmp'), cmpSvg = elCmp && elCmp.querySelector('svg'), cmpTxt = elCmp && elCmp.querySelector('span'), cmpA = null, cmpD = null;
    // компас: стрелка на экране — к следующим воротам (с учётом курса и поворота камеры мышью); прячется, когда ворота близко и впереди
    function compass(g) {
      if (!elCmp) { return; }
      var show = false;
      if (g && race.st !== 'done') {
        var dx = g.x - s.x, dz = g.z - s.z, dist = Math.hypot(dx, dz);
        var rel = Math.atan2(-dz, dx) + h.turn.rotation.y - s.psi - Math.PI / 2;   // + — левее на экране
        rel = Math.atan2(Math.sin(rel), Math.cos(rel));
        show = dist > 40 || Math.abs(rel) > 0.9;
        if (show) {
          var ang = Math.round(-rel * 180 / Math.PI), dd = Math.round(dist / 5) * 5;
          if (ang !== cmpA) { cmpA = ang; cmpSvg.style.transform = 'rotate(' + ang + 'deg)'; }
          if (dd !== cmpD) { cmpD = dd; cmpTxt.textContent = dd + ' м'; }
        }
      }
      if (elCmp.hidden === show) { elCmp.hidden = !show; }
    }
    // ---------- сафари: собрать пингвинов, не попасться медведям; 3 жизни ----------
    // места зверей постоянные для сложности (seed); медведь замечает лодку ближе see м и гонится (run м/с), в воде плывёт медленно, отстал на 60 м — бросает
    var SAF = {
      easy: { p: 10, b: 2, R: 120, see: 20, run: 6 },
      mid: { p: 15, b: 5, R: 150, see: 25, run: 7 },
      hard: { p: 20, b: 8, R: 180, see: 32, run: 8 }
    }, SAFE = 50, KO = { flip: 0.4, brk: 0.9, lose: 3, out: 2.6, black: 3.2, on: 4.3, light: 4.8, end: 6.6 }, ROLL = 1.6, LIVES = 3, BEAR = [[-0.5, 0.45], [0.2, 0.5], [0.9, 0.3]];   // круги медведя вдоль тела [x от центра, радиус], м
    function bake(parts) {   // детали [геометрия, цвет, x, y, z, sx, sy, sz, поворот z] → одна геометрия с цветом в вершинах: зверь — один вызов отрисовки
      var pos = [], nor = [], col = [], m = new T.Matrix4(), q = new T.Quaternion(), c = new T.Color();
      parts.forEach(function (p) {
        var g = p[0].index ? p[0].toNonIndexed() : p[0].clone();
        g.applyMatrix4(m.compose(new T.Vector3(p[2], p[3], p[4]), q.setFromEuler(new T.Euler(0, 0, p[8] || 0)), new T.Vector3(p[5], p[6], p[7])));
        c.set(p[1]).convertSRGBToLinear();
        pos.push.apply(pos, g.attributes.position.array); nor.push.apply(nor, g.attributes.normal.array);
        for (var k = 0; k < g.attributes.position.count; k++) { col.push(c.r, c.g, c.b); }
        g.dispose();
      });
      var out = new T.BufferGeometry();
      out.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new T.Float32BufferAttribute(nor, 3)); out.setAttribute('color', new T.Float32BufferAttribute(col, 3));
      return out;
    }
    var zS = new T.SphereGeometry(1, 14, 10), zC = new T.ConeGeometry(1, 1, 8), zCy = new T.CylinderGeometry(1, 0.85, 1, 8);
    var BK = '#1d2630', WH = '#f4f6f8', OR = '#f5a623', FUR = '#efe9d8', FUR2 = '#ded5bf';
    // пингвин ~0,75 м, нос к +x
    var penG = bake([[zS, BK, 0, 0.34, 0, 0.21, 0.34, 0.22], [zS, WH, 0.07, 0.31, 0, 0.16, 0.27, 0.18], [zS, BK, 0.02, 0.66, 0, 0.13, 0.12, 0.12],
      [zS, WH, 0.12, 0.69, 0.05, 0.025, 0.025, 0.025], [zS, WH, 0.12, 0.69, -0.05, 0.025, 0.025, 0.025], [zC, OR, 0.17, 0.65, 0, 0.035, 0.1, 0.035, -Math.PI / 2],
      [zS, BK, -0.01, 0.4, 0.21, 0.05, 0.18, 0.03], [zS, BK, -0.01, 0.4, -0.21, 0.05, 0.18, 0.03], [zS, OR, 0.07, 0.02, 0.07, 0.07, 0.02, 0.04], [zS, OR, 0.07, 0.02, -0.07, 0.07, 0.02, 0.04]]);
    // белый медведь ~2 м длиной, нос к +x
    function paws(legs) {   // лапа: плоская подушка под ногой (чуть вперёд) и три чёрных когтя спереди
      var out = [];
      legs.forEach(function (l) {
        out.push([zS, FUR2, l[0] + 0.04, 0.045, l[1], 0.16, 0.055, 0.13]);
        [-0.06, 0, 0.06].forEach(function (dz) { out.push([zS, BK, l[0] + 0.19, 0.025, l[1] + dz, 0.035, 0.016, 0.013]); });
      });
      return out;
    }
    var bearG = bake([[zS, FUR, 0, 0.72, 0, 0.75, 0.42, 0.4], [zS, FUR, -0.45, 0.76, 0, 0.42, 0.42, 0.38], [zS, FUR, 0.6, 0.78, 0, 0.32, 0.3, 0.28],
      [zS, FUR, 0.92, 0.8, 0, 0.24, 0.2, 0.19], [zS, FUR2, 1.13, 0.75, 0, 0.13, 0.1, 0.1], [zS, BK, 1.25, 0.77, 0, 0.04, 0.035, 0.05],
      [zS, BK, 1.1, 0.88, 0.09, 0.035, 0.035, 0.035], [zS, BK, 1.1, 0.88, -0.09, 0.035, 0.035, 0.035], [zS, FUR, 0.85, 0.99, 0.12, 0.05, 0.06, 0.04], [zS, FUR, 0.85, 0.99, -0.12, 0.05, 0.06, 0.04],
      [zCy, FUR, 0.45, 0.4, 0.17, 0.12, 0.8, 0.12], [zCy, FUR, 0.45, 0.4, -0.17, 0.12, 0.8, 0.12], [zCy, FUR, -0.5, 0.3, 0.2, 0.13, 0.6, 0.13], [zCy, FUR, -0.5, 0.3, -0.2, 0.13, 0.6, 0.13]].concat(paws([[0.45, 0.17], [0.45, -0.17], [-0.5, 0.2], [-0.5, -0.2]])));
    var animM = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, envMapIntensity: 0.5 });
    function blocked(x, z, m) {   // торос или полынья ближе m (по описанию клеток — работает и вдали от лодки)
      if (inWater(x, z, m)) { return true; }
      var bx = Math.floor(x / CELL), bz = Math.floor(z / CELL);
      for (var ix = bx - 1; ix <= bx + 1; ix++) { for (var iz = bz - 1; iz <= bz + 1; iz++) { var r = rockSpec(ix, iz); if (r && Math.hypot(x - r.x, z - r.z) < r.r + m) { return true; } } }
      return false;
    }
    function rockNear(x, z, m) { return rocks.some(function (c) { return Math.hypot(x - c.x, z - c.z) < c.r + m; }); }   // по построенным клеткам (у лодки)
    function safReset() {
      if (sf) { fixUp(); sf.all.forEach(function (o) { h.world.remove(o); }); }
      partyStop(); narReset(); sf = null; beacon.visible = false; blkOp = koWOp = 0; blk.style.opacity = koW.style.opacity = '0';   // заново посреди затемнения — свет сразу
      if (!saf) { return; }
      var L = SAF[level], sd = LEVELS[level].seed * 100, pts = [];
      function place(n, k, r0, gap) {   // n мест в кольце r0…R от старта: не в торосе и не в воде, не ближе gap к уже занятым
        var out = [];
        for (var i = 0; i < n; i++) {
          for (var t = 0; t < 80; t++) {
            var a = rnd(i, t + sd, k) * 6.283, r = r0 + rnd(i, t + sd, k + 1) * (L.R - r0), x = Math.cos(a) * r, z = Math.sin(a) * r;
            if (blocked(x, z, 1.5) || pts.some(function (q) { return Math.hypot(q[0] - x, q[1] - z) < gap; })) { continue; }
            pts.push([x, z]); out.push([x, z]); break;
          }
        }
        return out;
      }
      if (!board['saf-' + level]) { boardLoad('saf-' + level); }
      sf = { st: 'ready', t: 0, k: 0, rec: [], got: 0, lives: LIVES, ko: -1, koB: null, inv: 0, roll: 0, side: 1, wreck: null, pens: [], bears: [], all: [] };
      function add(g) { var o = new T.Mesh(g, animM); o.rotation.order = 'YXZ'; o.visible = false; h.world.add(o); sf.all.push(o); return o; }
      place(L.p, 200, 15, 8).forEach(function (q, i) {
        sf.pens.push({ m: add(penG), x: q[0], z: q[1], hx: q[0], hz: q[1], dir: rnd(i, sd, 210) * 6.283, v: 0, tw: rnd(i, sd, 211) * 3, hop: -1, ph: rnd(i, sd, 212) * 6 });
      });
      place(L.b, 300, SAFE + 15, 12).forEach(function (q, i) {
        sf.bears.push({ m: add(bearG), x: q[0], z: q[1], hx: q[0], hz: q[1], dir: rnd(i, sd, 310) * 6.283, want: 0, v: 0, tw: 0, st: 'walk', cool: 0, ph: 0 });
      });
    }
    // ---------- праздник победы: четыре огненных фонтана по кругу и две конфетти-пушки по бортам, залпы над лодкой ----------
    var PK = null, party = null, rockX = 0, rockZ = 0, CN = 700, SN = 900, NO = -1000;
    var CPAL = ['#ff3b5c', '#ffcf5a', '#19c6b4', '#3a8dff', '#ffffff', '#b26bff', '#7ddc2e'].map(function (c) { return new T.Color(c).convertSRGBToLinear(); });
    function partyKit() {   // заготовки — один раз на страницу
      function pts(n, mat) {
        var g = new T.BufferGeometry(), pos = new Float32Array(n * 3);
        for (var i = 0; i < n; i++) { pos[i * 3 + 1] = NO; }
        g.setAttribute('position', new T.BufferAttribute(pos, 3)); g.setAttribute('color', new T.BufferAttribute(new Float32Array(n * 3), 3));
        var o = new T.Points(g, mat); o.frustumCulled = false; o.renderOrder = 2; return o;
      }
      return {
        conf: pts(CN, new T.PointsMaterial({ size: 0.13, vertexColors: true })),   // квадратики — как конфетти
        spark: pts(SN, new T.PointsMaterial({ size: 0.3, map: dotT, vertexColors: true, transparent: true, depthWrite: false, blending: T.AdditiveBlending })),
        cd: new Float32Array(CN * 5), sd: new Float32Array(SN * 5),   // скорость (3), жизнь, фаза / макс. жизнь
        baseG: new T.CylinderGeometry(0.14, 0.2, 0.32, 12).translate(0, 0.16, 0),
        tubeG: new T.CylinderGeometry(0.11, 0.14, 0.7, 12).translate(0, 0.35, 0),
        darkM: new T.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.5, metalness: 0.4 }),
        goldM: new T.MeshStandardMaterial({ color: 0xe2b423, roughness: 0.4, metalness: 0.5 }),
        ci: 0, si: 0
      };
    }
    function partyStart(fo, ca, tr) {   // tr — мелодия (MUS); fo — фонтаны [[x, z]], ca — пушки [[x, z, куда ствол (вектор)]], в координатах мира; первый залп — изо всех пушек
      if (!PK) { PK = partyKit(); }
      partyStop();
      party = { fo: [], ca: [], acc: 0, cd: 0.3, k: 0, first: true }; musicStart(tr);
      h.world.add(PK.conf); h.world.add(PK.spark);
      fo.forEach(function (q) { var m = new T.Mesh(PK.baseG, PK.darkM); h.world.add(m); party.fo.push({ m: m, x: q[0], z: q[1] }); });
      ca.forEach(function (q) {
        var aim = q[2].normalize(), m = new T.Mesh(PK.tubeG, PK.goldM);
        m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), aim);
        h.world.add(m); party.ca.push({ m: m, x: q[0], z: q[1], aim: aim });
      });
    }
    function partySafari(ex, ez) {   // сафари: фонтаны по диагоналям за кругом пингвинов (до 6 м), пушки по бортам — ствол вверх и к лодке
      var fo = [], ca = [];
      for (var k = 0; k < 4; k++) { var a = s.psi + Math.PI / 4 + k * Math.PI / 2; fo.push([ex + Math.cos(a) * 7, ez - Math.sin(a) * 7]); }
      [1, -1].forEach(function (sd) { var a = s.psi + sd * Math.PI / 2; ca.push([ex + Math.cos(a) * 5, ez - Math.sin(a) * 5, new T.Vector3(-Math.cos(a) * 0.45, 0.89, Math.sin(a) * 0.45)]); });
      partyStart(fo, ca, 'party');
    }
    function partyFinish() {   // финиш слалома: пушки у столбов арки, ствол вверх, внутрь и чуть вперёд — залп над лодкой; фонтаны — коридором за аркой, где лодка встаёт
      var g = COURSE[COURSE.length - 1], fo = [], ca = [];
      [1, -1].forEach(function (sd) {
        ca.push([g.x + 0.8, g.z + sd * (g.w / 2 + 1.2), new T.Vector3(0.35, 0.85, -sd * 0.4)]);
        [6, 14].forEach(function (dx) { fo.push([g.x + dx, g.z + sd * 8]); });
      });
      partyStart(fo, ca, 'epic');
    }
    function partyStop() {
      musicStop();
      if (!party) { return; }
      party.fo.concat(party.ca).forEach(function (o) { h.world.remove(o.m); });
      [PK.conf, PK.spark].forEach(function (o) { h.world.remove(o); var a = o.geometry.attributes.position.array; for (var i = 1; i < a.length; i += 3) { a[i] = NO; } o.geometry.attributes.position.needsUpdate = true; });
      PK.cd.fill(0); PK.sd.fill(0); party = null;
    }
    function partyStep(dt, gy) {
      if (!party) { return; }
      var now = performance.now() / 1000, cp = PK.conf.geometry.attributes.position.array, cc = PK.conf.geometry.attributes.color.array;
      var sp = PK.spark.geometry.attributes.position.array, sc = PK.spark.geometry.attributes.color.array, cd = PK.cd, sd = PK.sd, i, j, k;
      party.fo.concat(party.ca).forEach(function (o) { o.m.position.set(o.x - s.x, gy, o.z - s.z); });
      // фонтаны: ~70 искр в секунду на каждый, бьют на 2,5–3 м
      party.acc += dt * 70 * party.fo.length;
      while (party.acc >= 1) {
        party.acc -= 1; var f = party.fo[Math.floor(Math.random() * party.fo.length)];
        i = PK.si; PK.si = (PK.si + 1) % SN; j = i * 3; k = i * 5;
        sp[j] = f.x - s.x; sp[j + 1] = gy + 0.32; sp[j + 2] = f.z - s.z;
        sd[k] = (Math.random() - 0.5) * 1.2; sd[k + 1] = 6.5 + Math.random() * 1.5; sd[k + 2] = (Math.random() - 0.5) * 1.2; sd[k + 3] = sd[k + 4] = 1.1 + Math.random() * 0.4;
      }
      // пушки: залп по очереди раз в 1,4–2,4 с
      party.cd -= dt;
      if (party.cd <= 0) {
        party.cd = 1.4 + Math.random();
        var guns = party.first ? party.ca : [party.ca[party.k++ % party.ca.length]]; party.first = false;
        for (var n = 0; n < 140 * guns.length; n++) {
          var c = guns[n % guns.length];
          i = PK.ci; PK.ci = (PK.ci + 1) % CN; j = i * 3; k = i * 5;
          var v = 9 + Math.random() * 3, col = CPAL[Math.floor(Math.random() * CPAL.length)];
          cp[j] = c.x - s.x + c.aim.x * 0.7; cp[j + 1] = gy + c.aim.y * 0.7; cp[j + 2] = c.z - s.z + c.aim.z * 0.7;
          cd[k] = (c.aim.x + (Math.random() - 0.5) * 0.5) * v; cd[k + 1] = (c.aim.y + (Math.random() - 0.5) * 0.3) * v; cd[k + 2] = (c.aim.z + (Math.random() - 0.5) * 0.5) * v;
          cd[k + 3] = 6 + Math.random() * 2; cd[k + 4] = Math.random() * 6.283;
          cc[j] = col.r; cc[j + 1] = col.g; cc[j + 2] = col.b;
        }
        thud(0.25); blip(320, 110, 0.18, 'triangle', 0.15);
      }
      // координаты — от лодки: она могла ещё чуть проехать
      var mx = s.x - (party.sx === undefined ? s.x : party.sx), mz = s.z - (party.sz === undefined ? s.z : party.sz); party.sx = s.x; party.sz = s.z;
      var kd = Math.exp(-1.8 * dt);
      for (i = 0; i < CN; i++) {   // конфетти: тормозит воздухом, падает медленно, кружится; на льду лежит, потом пропадает
        j = i * 3; k = i * 5;
        if (cp[j + 1] === NO) { continue; }
        cp[j] -= mx; cp[j + 2] -= mz;
        cd[k + 3] -= dt;
        if (cd[k + 3] <= 0) { cp[j + 1] = NO; continue; }
        if (cp[j + 1] > gy + 0.01) {
          cd[k] *= kd; cd[k + 2] *= kd; cd[k + 1] = Math.max(-1.1, cd[k + 1] * kd - 9.8 * dt);
          cp[j] += (cd[k] + Math.sin(now * 5 + cd[k + 4]) * 0.6) * dt; cp[j + 1] = Math.max(gy + 0.01, cp[j + 1] + cd[k + 1] * dt); cp[j + 2] += (cd[k + 2] + Math.cos(now * 4 + cd[k + 4]) * 0.6) * dt;
        }
      }
      for (i = 0; i < SN; i++) {   // искры: летят вверх и падают, из жёлтого в красный и гаснут
        j = i * 3; k = i * 5;
        if (sp[j + 1] === NO) { continue; }
        sp[j] -= mx; sp[j + 2] -= mz;
        sd[k + 3] -= dt;
        if (sd[k + 3] <= 0 || sp[j + 1] < gy) { sp[j + 1] = NO; continue; }
        sd[k + 1] -= 9.8 * dt;
        sp[j] += sd[k] * dt; sp[j + 1] += sd[k + 1] * dt; sp[j + 2] += sd[k + 2] * dt;
        var q = sd[k + 3] / sd[k + 4];
        sc[j] = q; sc[j + 1] = q * (0.15 + 0.6 * q); sc[j + 2] = q * q * 0.15;
      }
      ['position', 'color'].forEach(function (a) { PK.conf.geometry.attributes[a].needsUpdate = true; PK.spark.geometry.attributes[a].needsUpdate = true; });
    }
    function safHud() {
      var tt = (sf.st === 'ready' ? '0:00.0' : fmt(sf.t)) + ' · ' + sf.got + '/' + sf.pens.length + ' · ' + '♥♥♥'.slice(0, sf.lives) + '♡♡♡'.slice(0, LIVES - sf.lives);
      if (tt !== shownT && elTime) { elTime.textContent = tt; shownT = tt; elTime.classList.toggle('run', sf.st === 'run'); }
    }
    function safEnd(win) {
      sf.st = 'done'; race.st = 'done'; beacon.visible = false; compass(null);   // race.st = 'done' — лодка встаёт, камера облетает, как на финише
      if (win) {   // праздник: трое прыгают в лодке, остальные — вокруг места, где лодка встанет
        var ex = s.x + s.vx / 2.5, ez = s.z + s.vz / 2.5, SEAT = [[0.9, 0], [0.35, 0.35], [0.35, -0.35]], put = [];   // лодка гаснет как exp(−2,5 t): пробег — v / 2,5
        partySafari(ex, ez);
        sf.pens.forEach(function (p, i) {
          p.party = true; p.m.visible = true; p.ph = Math.random() * 6.283; p.js = 0.8 + Math.random() * 0.45;   // у каждого свой темп прыжков
          if (i < SEAT.length) { p.seat = SEAT[i]; p.dir0 = (Math.random() - 0.5) * 0.6; return; }
          for (var t = 0; t < 20; t++) {
            var a = Math.random() * 6.283, r = 2.5 + Math.random() * (3.5 + t * 0.2);
            p.x = ex + Math.cos(a) * r; p.z = ez + Math.sin(a) * r;
            if (!inWater(p.x, p.z, 0.3) && !rockNear(p.x, p.z, 0.4) && put.every(function (q) { return Math.hypot(q.x - p.x, q.z - p.z) > 0.7; })) { break; }   // пингвин ~0,45 м в ширину — с запасом на прыжок
          }
          put.push(p);
          p.dir = Math.atan2(p.z - ez, ex - p.x) + (Math.random() - 0.5) * 0.8;   // лицом к лодке
        });
      }
      var key = 'drv-saf-' + level + es(), old = 0; try { old = +localStorage.getItem(key) || 0; } catch (e11) {}
      var rec = win && (!old || sf.t < old);
      if (rec) { try { localStorage.setItem(key, String(sf.t)); } catch (e12) {} }
      if (elTime) { elTime.classList.remove('run'); }
      thud(0.3);
      if (!elEnd) { return; }
      elEnd.classList.toggle('saf', !win);   // таблица лидеров — только у победы
      elEnd.querySelector('.h').textContent = win ? 'Все пингвины!' : sf.koKind === 'nar' ? 'Нарвал победил' : 'Медведи победили';
      elEnd.querySelector('.big').textContent = win ? fmt(sf.t) : sf.got + ' / ' + sf.pens.length;
      elEnd.querySelector('.sub').textContent = (win ? 'жизней ' + sf.lives + ' из ' + LIVES : 'пингвинов спасено') + ' · уровень ' + LNAME[level];
      var rc = elEnd.querySelector('.rec'); rc.hidden = !rec; rc.textContent = 'Новый рекорд!' + (old ? ' ' + fmtD(sf.t - old) : '');
      var b = elEnd.querySelector('.best'); b.hidden = rec || !old; b.textContent = 'Лучшее ' + fmt(old) + (win ? ' (' + fmtD(sf.t - old) + ')' : '');
      elEnd.hidden = false; pop(elEnd);
      if (win) { lastRun = { l: 'saf-' + level, t: sf.t, pen: 0, tr: sf.rec.concat([[r2(sf.t), r2(s.x), r2(s.z)]]) }; boardEnd(sf.t); }
    }
    // контакт с медведем — пауза ~6,5 с (sf.ko — время от контакта): камера к медведю, лодка ложится на борт (KO.flip…+ROLL) и разваливается (KO.brk), затемнение (KO.out…KO.black),
    // на старте свет (…KO.light), лодка трижды моргает (…KO.end), надпись «жизней»; управления нет. Последняя жизнь — итог (KO.lose), без затемнения
    var blk = document.createElement('div'), blkOp = 0;
    blk.style.cssText = 'position:fixed;inset:0;z-index:2;background:#000;opacity:0;pointer-events:none;will-change:opacity';
    var koW = document.createElement('div'), koWOp = 0;   // одно слово крупно посередине — держится в темноте
    koW.className = 'drv-ko'; koW.textContent = 'Пойман'; koW.setAttribute('aria-hidden', 'true');
    document.body.appendChild(blk); document.body.appendChild(koW);
    // разбор лодки: крупные узлы (рама с рулями, мотор, винт) отделяются от корпуса, летят в стороны, падают и скользят по льду; в темноте — обратно
    var bx0 = new T.Box3(), bv = new T.Vector3(), bv2 = new T.Vector3(), YAX = new T.Vector3(0, 1, 0);
    function breakUp() {
      var b = h.boat(); if (!b || sf.wreck) { return; }
      h.turn.updateMatrixWorld(true);
      var inv = b.matrixWorld.clone().invert(), pr = h.props().map(function (p) { return p.o; }), sets = { frame: [], motor: [], prop: [] };
      pr.forEach(function (o) { if (o.visible) { sets.prop.push(o); } });   // винт — отдельно, на какой бы глубине он ни висел
      b.children.forEach(function (o) {   // по габариту в координатах лодки: сзади и выше баллонов — навесное; самое большое — рама
        if (!o.visible || pr.indexOf(o) >= 0) { return; }
        bx0.setFromObject(o); if (bx0.isEmpty()) { return; }
        bx0.applyMatrix4(inv); bx0.getCenter(bv); bx0.getSize(bv2);
        if (bv.x < -0.3 && bv.y > 0.5) { sets[Math.max(bv2.x, bv2.y, bv2.z) > 0.9 ? 'frame' : 'motor'].push(o); }
      });
      var w = sf.wreck = { saved: [], parts: [] };
      Object.keys(sets).forEach(function (k) {
        var list = sets[k]; if (!list.length) { return; }
        bx0.makeEmpty(); list.forEach(function (o) { bx0.expandByObject(o); });
        var g = new T.Group(); h.world.add(g); g.position.copy(h.world.worldToLocal(bx0.getCenter(bv)));
        g.updateMatrixWorld(true);
        list.forEach(function (o) { w.saved.push({ o: o, p: o.parent, pos: o.position.clone(), q: o.quaternion.clone(), sc: o.scale.clone() }); g.attach(o); });
        var a = Math.atan2(g.position.z, g.position.x) + (Math.random() - 0.5) * 1.2, v = (k === 'prop' ? 4.5 : 2.5) + Math.random() * 1.5;
        w.parts.push({ g: g, wx: g.position.x + s.x, wz: g.position.z + s.z, vx: s.vx * 0.5 + Math.cos(a) * v, vz: s.vz * 0.5 + Math.sin(a) * v, vy: 2.5 + Math.random(),
          ax: new T.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5).normalize(), wa: 4 + Math.random() * 4, wy: (Math.random() - 0.5) * 6, down: false });
      });
      shake = 1; thud(1); burst(s.x, s.z, 1, 0, 60); burst(s.x, s.z, -1, 0, 60);
    }
    function wreckStep(dt, gy) {
      var w = sf.wreck; if (!w) { return; }
      w.parts.forEach(function (p) {
        var g = p.g;
        if (p.sink) {   // упал в полынью: уходит под воду, дрейфуя и медленно кувыркаясь
          p.vx *= Math.exp(-2 * dt); p.vz *= Math.exp(-2 * dt); p.wx += p.vx * dt; p.wz += p.vz * dt;
          g.rotateOnWorldAxis(p.ax, p.wa * 0.2 * dt);
          g.position.set(p.wx - s.x, g.position.y - 0.5 * dt, p.wz - s.z);
          if (g.position.y < gy - 1.5) { g.visible = false; }
          return;
        }
        if (!p.down) { p.vy -= 9.8 * dt; g.rotateOnWorldAxis(p.ax, p.wa * dt); }
        else { var k = Math.exp(-1.2 * dt); p.vx *= k; p.vz *= k; p.wy *= Math.exp(-1.5 * dt); }   // лёд скользкий — едет далеко
        g.rotateOnWorldAxis(YAX, p.wy * dt);
        p.wx += p.vx * dt; p.wz += p.vz * dt;
        g.position.set(p.wx - s.x, g.position.y + p.vy * dt, p.wz - s.z);
        g.updateMatrixWorld(true); bx0.setFromObject(g);
        if (bx0.min.y < gy && inWater(p.wx, p.wz, -0.3)) {   // на воде держится только лодка — узел тонет
          p.sink = true; burst(p.wx, p.wz, p.vx, p.vz, 30); splash(0.4); return;
        }
        if (bx0.min.y < gy) {   // коснулся льда: подпрыгнул слабее, потом лёг и скользит
          g.position.y += gy - bx0.min.y;
          if (!p.down) { p.vy = -p.vy * 0.3; p.wa *= 0.5; if (p.vy < 1) { p.vy = 0; p.down = true; burst(p.wx, p.wz, p.vx, p.vz, 20); thud(0.3); } }
        }
      });
    }
    function fixUp() {   // собрать лодку обратно
      var w = sf && sf.wreck; if (!w) { return; }
      w.saved.forEach(function (r) { r.p.add(r.o); r.o.position.copy(r.pos); r.o.quaternion.copy(r.q); r.o.scale.copy(r.sc); });
      w.parts.forEach(function (p) { h.world.remove(p.g); });
      sf.wreck = null;
    }
    // ---------- нарвал (бренд): выныривает из полыньи дугой, бивнем вперёд; бивень в лодку — «пробит», минус жизнь ----------
    // только у воды (лодка ближе 25 м к полынье); сначала предупреждение: пузыри и тень под водой плывёт к месту прыжка. В сафари — опасен,
    // в свободной езде — безвреден (просто красиво), в слаломе его нет: случайность сломала бы честность таблицы
    var NAR = { easy: { cd: [25, 40], warn: 2 }, mid: { cd: [15, 25], warn: 1.6 }, hard: { cd: [8, 15], warn: 1.2 }, free: { cd: [20, 35], warn: 1.6 } }, JUMP = 1.2, NL = 3.5;
    var GRY = '#7d8a94', SPOT = '#4e5961', BEL = '#d9dde0', IV = '#efe6cf', IV2 = '#cbbd96';
    var narG = bake([[zS, GRY, 0, 0, 0, 1.75, 0.45, 0.45], [zS, BEL, 0.1, -0.13, 0, 1.5, 0.33, 0.38], [zS, GRY, 1.5, 0.02, 0, 0.5, 0.38, 0.38],
      [zS, SPOT, 0.4, 0.38, 0.12, 0.18, 0.04, 0.12], [zS, SPOT, -0.3, 0.36, -0.15, 0.22, 0.04, 0.14], [zS, SPOT, -0.9, 0.3, 0.08, 0.16, 0.04, 0.1], [zS, SPOT, 0.9, 0.36, -0.06, 0.14, 0.04, 0.1],
      [zS, BK, 1.72, 0.12, 0.27, 0.03, 0.03, 0.03], [zS, BK, 1.72, 0.12, -0.27, 0.03, 0.03, 0.03],
      [zC, GRY, -2.05, 0.02, 0, 0.22, 0.9, 0.16, Math.PI / 2], [zS, GRY, -2.5, 0.02, 0.32, 0.32, 0.05, 0.3], [zS, GRY, -2.5, 0.02, -0.32, 0.32, 0.05, 0.3],
      [zS, GRY, 0.8, -0.22, 0.42, 0.3, 0.04, 0.14], [zS, GRY, 0.8, -0.22, -0.42, 0.3, 0.04, 0.14]].concat([0, 1, 2, 3, 4, 5].map(function (k) {
        var r = 0.05 - k * 0.007;   // бивень — шесть колец слоновой кости вперемежку: издали как спираль
        return [zCy, k % 2 ? IV2 : IV, 2.12 + k * 0.3, 0.06, 0, r, 0.3, r, -Math.PI / 2];
      })));
    // ниже воды нарвала не рисуем: вдали полынья полупрозрачная и сама его не скрывает — режем плоскостью по уровню воды (мировые координаты)
    var narCut = new T.Plane(new T.Vector3(0, 1, 0), 0), narV = new T.Vector3();
    // тело гнётся «бананом» по дуге прыжка (кривизна uK, 1/м, в шейдере); бивень (x > 1,9 м) — прямой, продолжает касательную
    function narMk() {
      var m = animM.clone(), uK = { value: 0 };
      m.clippingPlanes = [narCut]; m.side = T.DoubleSide; m.userData.uK = uK;
      m.onBeforeCompile = function (sh) {
        sh.uniforms.uK = uK;
        sh.vertexShader = 'uniform float uK;\n' + sh.vertexShader
          .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nif (abs(uK) > 1e-4) { float th = uK * min(position.x, 1.9), c = cos(th), s = sin(th); objectNormal.xy = vec2(objectNormal.x * c + objectNormal.y * s, -objectNormal.x * s + objectNormal.y * c); }')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nif (abs(uK) > 1e-4) { float xc = min(position.x, 1.9), ex = position.x - xc, th = uK * xc, R = 1.0 / uK + position.y, c = cos(th), s = sin(th); transformed.x = R * s + ex * c; transformed.y = R * c - 1.0 / uK - ex * s; }');
      };
      return m;
    }
    function narBend(m, u) {   // доля кривизны траектории; в верхней точке — не круче 0,18 1/м (кончик хвоста ~30°)
      var sl = 12.8 * (1 - 2 * u) / (2 * NL), k = 2 * 12.8 / (4 * NL * NL) / Math.pow(1 + sl * sl, 1.5);
      m.material.userData.uK.value = Math.min(0.18, 0.6 * k);
    }
    function narCutAt(gy) { narCut.constant = -h.world.localToWorld(narV.set(0, gy + 0.014, 0)).y; }
    var narM = new T.Mesh(narG, narMk()); narM.rotation.order = 'YXZ'; narM.visible = false; h.world.add(narM);
    var narSh = new T.Mesh(new T.CircleGeometry(1, 24).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, depthWrite: false }));
    narSh.scale.set(2, 1, 0.7); narSh.renderOrder = 1; narSh.visible = false; h.world.add(narSh);
    var narR = new T.Mesh(new T.RingGeometry(0.85, 1, 40).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    narR.renderOrder = 1; narR.visible = false; h.world.add(narR);
    var nw = { st: 'idle', cd: 12, t: 0 };
    function narReset() { nw = { st: 'idle', cd: 10 + Math.random() * 6, t: 0 }; narM.visible = narSh.visible = narR.visible = false; }
    function narPlan(L) {   // место прыжка: куда лодка доедет к концу предупреждения — внутри полыньи; дуга NL м в обе стороны, концы — в воде
      var w = null, wd = 1e9;
      waters.forEach(function (c) { var d = Math.hypot(s.x - c.x, s.z - c.z) - c.r; if (d < 25 && d < wd) { wd = d; w = c; } });
      if (!w) { return null; }
      var lead = L.warn + 0.4, tx = s.x + s.vx * lead, tz = s.z + s.vz * lead, ex = tx - w.x, ez = tz - w.z, ed = Math.hypot(ex, ez), rr = w.rf(Math.atan2(-ez, ex)) - 2.5;
      if (rr < 3) { return null; }
      if (ed > rr) { tx = w.x + ex / ed * rr; tz = w.z + ez / ed * rr; }
      var inside = function (x, z) { var dx = x - w.x, dz = z - w.z; return Math.hypot(dx, dz) < w.rf(Math.atan2(-dz, dx)) - 1; };
      var a0 = Math.atan2(s.vz, s.vx) + Math.PI / 2 * (Math.random() < 0.5 ? 1 : -1);   // поперёк хода лодки
      for (var k = 0; k < 8; k++) {
        var a = a0 + k * Math.PI / 4, dx = Math.cos(a), dz = Math.sin(a);
        if (inside(tx - dx * NL, tz - dz * NL) && inside(tx + dx * NL, tz + dz * NL)) { return { ax: tx - dx * NL, az: tz - dz * NL, dx: dx, dz: dz, h: Math.atan2(-dz, dx) }; }
      }
      return null;
    }
    function narStep(dt, gy) {
      var on = saf || free;
      if (!on) { if (nw.st !== 'idle') { narReset(); } return; }
      var L = saf ? NAR[level] : NAR.free, now = performance.now() / 1000;
      if (nw.st === 'idle') {
        nw.cd -= dt;
        if (nw.cd <= 0 && !(sf && (sf.ko >= 0 || sf.st === 'done'))) {
          var pl = narPlan(L);
          if (pl) { nw = { st: 'warn', t: 0, p: pl, w: L.warn, hit: false }; blip(300, 520, 0.8, 'sine', 0.12); }   // протяжный зов
          else { nw.cd = 1; }   // воды рядом нет — проверим через секунду
        }
        return;
      }
      var p = nw.p, wy = gy + 0.014;
      nw.t += dt;
      if (nw.st === 'warn') {   // тень подплывает к месту прыжка, пузыри, кольца
        var k = Math.min(1, nw.t / nw.w);
        narSh.visible = true; narSh.material.opacity = 0.45 * k;
        narSh.position.set(p.ax - p.dx * 6 * (1 - k) - s.x, wy, p.az - p.dz * 6 * (1 - k) - s.z); narSh.rotation.y = p.h;
        var rk = (nw.t * 2) % 1; narR.visible = true; narR.material.opacity = 0.5 * (1 - rk); narR.scale.setScalar(0.5 + 2 * rk); narR.position.set(p.ax - s.x, wy, p.az - s.z);
        if (Math.random() < dt * 12) { burst(p.ax + (Math.random() - 0.5), p.az + (Math.random() - 0.5), 0, 0, 3); }
        if (nw.t >= nw.w) { nw.st = 'jump'; nw.t = 0; narSh.visible = false; splash(0.8); burst(p.ax, p.az, p.dx, p.dz, 40); }
        return;
      }
      if (nw.st === 'jump') {   // дуга: из-под воды (−1 м) до 2,2 м над водой и обратно; наклон — по касательной
        var u = Math.min(1, nw.t / JUMP), x = p.ax + p.dx * 2 * NL * u, z = p.az + p.dz * 2 * NL * u, y = wy - 1 + 12.8 * u * (1 - u);
        var pitch = Math.atan2(12.8 * (1 - 2 * u), 2 * NL);
        narM.visible = true; narM.position.set(x - s.x, y, z - s.z); narM.rotation.y = p.h; narM.rotation.z = pitch; narBend(narM, u);
        narR.material.opacity = Math.max(0, 0.6 - u); narR.scale.setScalar(1 + 4 * u);
        if (saf && sf && sf.st === 'run' && sf.ko < 0 && sf.inv <= 0 && !nw.hit) {   // бивень и голова — по высоте ниже борта (~1 м) и по кругу у корпуса
          var fx = Math.cos(s.psi), fz = -Math.sin(s.psi), cp = Math.cos(pitch), sp = Math.sin(pitch);
          [[3.8, 0.1], [2.6, 0.12], [1.5, 0.4], [0, 0.45]].forEach(function (q) {
            var qx = x + p.dx * q[0] * cp, qz = z + p.dz * q[0] * cp, qy = y + q[0] * sp;
            if (nw.hit || qy > gy + 1 || qy < gy - 0.3) { return; }
            HULL.forEach(function (hc) { if (!nw.hit && Math.hypot(s.x + fx * hc[0] - qx, s.z + fz * hc[0] - qz) < hc[1] + q[1]) { nw.hit = true; narHit(qx, qz); } });
          });
        }
        if (u >= 1) { splash(0.6); burst(x, z, p.dx, p.dz, 30); narM.visible = false; nw = { st: 'idle', cd: L.cd[0] + Math.random() * (L.cd[1] - L.cd[0]), t: 0 }; narR.visible = false; }
      }
    }
    // фоновый нарвал — для антуража: прыгает в дальних полыньях (15–55 м от лодки), без предупреждения и безвредно, во всех режимах
    var bgM = new T.Mesh(narG, narMk()); bgM.rotation.order = 'YXZ'; bgM.visible = false; h.world.add(bgM);
    var bg = { cd: 5, j: null };
    function bgNarStep(dt, gy) {
      var wy = gy + 0.014;
      if (!bg.j) {
        bg.cd -= dt; if (bg.cd > 0) { return; }
        bg.cd = 6 + Math.random() * 8;
        var c = waters.filter(function (w) { var d = Math.hypot(w.x - s.x, w.z - s.z); return d > 15 && d < 55 && w.r > NL + 2; });   // дальше 55 м полынья уже тает в дымке
        c = c[Math.floor(Math.random() * c.length)]; if (!c) { return; }
        var a = Math.random() * 6.283, dx = Math.cos(a), dz = Math.sin(a), m = Math.random() * Math.max(0, c.r * 0.5 - NL);
        var cx = c.x + Math.cos(a + 1.6) * m, cz = c.z + Math.sin(a + 1.6) * m;
        var ok = [-1, 1].every(function (k) { var x = cx + dx * NL * k - c.x, z = cz + dz * NL * k - c.z; return Math.hypot(x, z) < c.rf(Math.atan2(-z, x)) - 1; });
        if (!ok) { return; }
        bg.j = { ax: cx - dx * NL, az: cz - dz * NL, dx: dx, dz: dz, h: Math.atan2(-dz, dx), t: 0 };
        burst(bg.j.ax, bg.j.az, dx, dz, 25);
        return;
      }
      var j = bg.j; j.t += dt;
      var u = Math.min(1, j.t / JUMP), x = j.ax + j.dx * 2 * NL * u, z = j.az + j.dz * 2 * NL * u;
      bgM.visible = true; bgM.position.set(x - s.x, wy - 1 + 12.8 * u * (1 - u), z - s.z); bgM.rotation.y = j.h; bgM.rotation.z = Math.atan2(12.8 * (1 - 2 * u), 2 * NL); narBend(bgM, u);
      if (u >= 1) { burst(x, z, j.dx, j.dz, 20); bgM.visible = false; bg.j = null; }
    }
    function narHit(x, z) {   // пробит: минус жизнь, лодка оседает (вместо развала), «пробит»
      sf.lives--; sf.ko = 0; sf.koB = { x: x, z: z }; sf.koKind = 'nar'; koW.textContent = 'Пробит';
      sf.side = (x - s.x) * Math.sin(s.psi) + (z - s.z) * Math.cos(s.psi) > 0 ? -1 : 1;
      s.vx *= 0.3; s.vz *= 0.3; shake = 1; thud(0.8); splash(1); blip(900, 200, 0.5, 'sawtooth', 0.15);   // шипит воздух
    }
    function safHit(bear) {   // медведь догнал: минус жизнь; медведь замирает, потом уходит и не нападает
      sf.lives--; sf.ko = 0; sf.koB = bear; sf.koKind = 'bear'; koW.textContent = 'Пойман';
      sf.side = (bear.x - s.x) * Math.sin(s.psi) + (bear.z - s.z) * Math.cos(s.psi) > 0 ? -1 : 1;   // ложится от медведя
      bear.st = 'walk'; bear.cool = 8; bear.want = Math.atan2(bear.z - s.z, s.x - bear.x) + Math.PI; bear.v = 1; bear.tw = 5;
      s.vx *= 0.3; s.vz *= 0.3; shake = 1; thud(0.9); blip(160, 70, 0.6, 'sawtooth', 0.3);
    }
    function safTick(dt) {   // время и запись сафари — каждый шаг физики: время = шаги × dt
      if (!sf) { return; }
      if (sf.st === 'ready' && (s.thr > 0.05 || Math.hypot(s.vx, s.vz) > 0.3)) { sf.st = 'run'; sf.k = 0; sf.rec = [[0, r2(s.x), r2(s.z)]]; }
      if (sf.st === 'run') {   // запись для таблицы лидеров — раз в 0,1 с, как у заезда
        sf.k++; sf.t = sf.k * dt;
        if (sf.k % Math.round(0.1 / dt) === 0) { sf.rec.push([r2(sf.t), r2(s.x), r2(s.z)]); }
      }
    }
    function safStep(dt, fx, fz, gy) {
      if (!sf) { return; }
      var L = SAF[level], now = performance.now() / 1000, near = null, nd = 1e9;
      if (sf.ko >= 0) {
        var k0 = sf.ko; sf.ko += dt;
        if (k0 < KO.brk && sf.ko >= KO.brk && sf.koKind !== 'nar') { breakUp(); }   // пробитая нарвалом не разваливается — тонет
        if (!sf.lives) { if (sf.ko >= KO.lose) { sf.ko = -1; safEnd(false); } }   // лодка и обломки так и лежат в облёте
        else {
          if (k0 < KO.black && sf.ko >= KO.black) {   // в темноте — на старт, медведи бросают погоню (на снегу иначе не успеть разогнаться)
            s.x = s.z = s.psi = s.vx = s.vz = s.r = s.px = s.pz = s.ppsi = 0; s.lag = 0; h.turn.rotation.y = Math.PI / 2; koK = koX = 0; fixUp(); sf.roll = sf.sinkK = 0;
            sf.bears.forEach(function (b) {
              if (b.st === 'chase') { b.st = 'walk'; b.tw = 0; }
              var r = Math.hypot(b.x, b.z);
              if (r < SAFE + 10) { var k = (SAFE + 10) / (r || 1); b.x = r ? b.x * k : SAFE + 10; b.z *= k; b.dir = Math.atan2(-b.z, b.x); }   // в темноте — подальше от старта
            });
          }
          if (k0 < KO.light && sf.ko >= KO.light) { msg('Жизней: ' + sf.lives, 'pen'); }
          if (sf.ko >= KO.end) { sf.ko = -1; sf.inv = 2; }   // ещё 2 с не трогают
        }
      } else if (sf.inv > 0) { sf.inv -= dt; }
      if (sf.ko >= KO.flip && sf.ko < KO.black) {
        var kr = Math.min(1, (sf.ko - KO.flip) / ROLL);
        if (sf.koKind === 'nar') { sf.sinkK = kr; if (Math.random() < 0.3) { burst(s.x + (Math.random() - 0.5) * 2, s.z + (Math.random() - 0.5) * 2, 0, 0, 4); } }   // оседает, пузыри
        else { sf.roll = kr; }
      }
      wreckStep(dt, gy);
      var ko = sf.lives ? sf.ko : -1, op = ko < KO.out ? 0 : ko < KO.black ? (ko - KO.out) / (KO.black - KO.out) : ko < KO.on ? 1 : ko < KO.light ? 1 - (ko - KO.on) / (KO.light - KO.on) : 0;
      if (op !== blkOp) { blkOp = op; blk.style.opacity = op.toFixed(2); }
      var wo = ko < KO.out - 0.2 ? 0 : ko < KO.out + 0.3 ? (ko - KO.out + 0.2) / 0.5 : ko < KO.on ? 1 : ko < KO.on + 0.3 ? 1 - (ko - KO.on) / 0.3 : 0;
      if (wo !== koWOp) { koWOp = wo; koW.style.opacity = wo.toFixed(2); }   // только прозрачность: масштаб перерисовывал крупный текст с тенью каждый кадр
      var live = sf.st !== 'done' && sf.ko < 0;
      sf.pens.forEach(function (p) {
        if (p.party) {   // победа: прыгают с разной фазой, в лодке — на полу кокпита
          var ph = now * 6 * p.js + p.ph, jy = Math.abs(Math.sin(ph)) * 0.35, ff = Math.cos(s.psi), fs = -Math.sin(s.psi);
          if (p.seat) {   // в лодке — качаются вместе с ней: крен поднимает один борт, дифферент — нос
            p.m.position.set(ff * p.seat[0] - fs * p.seat[1], gy + 0.25 + jy - p.seat[1] * Math.sin(rockX) + p.seat[0] * Math.sin(rockZ), fs * p.seat[0] + ff * p.seat[1]); p.m.rotation.y = s.psi + p.dir0;
          }
          else { p.m.position.set(p.x - s.x, gy + jy, p.z - s.z); p.m.rotation.y = p.dir; }
          p.m.rotation.x = Math.sin(ph) * 0.15 + (p.seat ? rockX : 0); p.m.rotation.z = p.seat ? rockZ : 0;
          return;
        }
        if (p.hop >= 1) { return; }
        if (p.hop >= 0) {   // подобран: прыжок в лодку
          p.hop = Math.min(1, p.hop + dt / 0.35);
          p.x += (s.x - p.x) * Math.min(1, dt * 10); p.z += (s.z - p.z) * Math.min(1, dt * 10);
          p.m.position.set(p.x - s.x, gy + Math.sin(Math.PI * p.hop) * 1.2, p.z - s.z);
          if (p.hop >= 1) { p.m.visible = false; }
          return;
        }
        var d = Math.hypot(p.x - s.x, p.z - s.z);
        if (d < 70) {   // бродит у своего места: решение раз в 2–5 с — пойти (если впереди не вода и не торос) или постоять
          p.tw -= dt;
          if (p.tw <= 0) {
            p.tw = 2 + Math.random() * 3; p.v = 0;
            if (Math.random() < 0.5) {
              p.dir = Math.hypot(p.x - p.hx, p.z - p.hz) > 4 ? Math.atan2(p.z - p.hz, p.hx - p.x) : Math.random() * 6.283;
              var tx = p.x + Math.cos(p.dir) * 1.5, tz = p.z - Math.sin(p.dir) * 1.5;
              if (!inWater(tx, tz, 0.5) && !rockNear(tx, tz, 0.5)) { p.v = 0.35; }
            }
          }
          p.x += Math.cos(p.dir) * p.v * dt; p.z -= Math.sin(p.dir) * p.v * dt;
          if (!live) {   // игра кончилась — подбирать некому, лодку обходят
            HULL.forEach(function (hc) { var ex = p.x - s.x - fx * hc[0], ez = p.z - s.z - fz * hc[0], e = Math.hypot(ex, ez), k = (hc[1] + 0.25 - e) / e; if (k > 0 && e > 1e-6) { p.x += ex * k; p.z += ez * k; } });
          }
        }
        if (live) {
          HULL.forEach(function (hc) {
            if (p.hop < 0 && Math.hypot(s.x + fx * hc[0] - p.x, s.z + fz * hc[0] - p.z) < hc[1] + 0.8) {
              p.hop = 0; sf.got++; blip(900, 1700, 0.12, 'square', 0.12);
              msg(sf.got + ' / ' + sf.pens.length);
            }
          });
        }
        if (p.hop < 0 && d < nd) { nd = d; near = p; }
        p.m.visible = d < SEEN - 10;
        if (p.m.visible) {
          p.m.position.set(p.x - s.x, gy, p.z - s.z); p.m.rotation.y = p.dir;
          p.m.rotation.x = p.v ? Math.sin(now * 9 + p.ph) * 0.12 : 0;   // вперевалку
        }
      });
      if (live && sf.got === sf.pens.length) { safEnd(true); }
      sf.bears.forEach(function (b) {
        var dx = s.x - b.x, dz = s.z - b.z, d = Math.hypot(dx, dz);
        if (d > 150) { b.m.visible = false; return; }   // далёкие стоят
        var wetB = inWater(b.x, b.z, 0), sp;
        if (b.cool > 0) { b.cool -= dt; }
        var hunt = live && sf.inv <= 0 && b.cool <= 0;
        if (b.st !== 'chase' && hunt && d < L.see) { b.st = 'chase'; blip(140, 60, 0.7, 'sawtooth', 0.25); msg('Медведь!', 'pen'); }
        else if (b.st === 'chase' && (!hunt || d > 60)) { b.st = 'walk'; b.tw = 0; }
        if (b === sf.koB && sf.ko >= 0 && sf.ko < KO.flip + ROLL) { sp = 0; }   // поймал — стоит и смотрит
        else if (b.st === 'chase') { b.want = Math.atan2(-dz, dx); sp = L.run; }
        else {
          b.tw -= dt;
          if (Math.hypot(b.x, b.z) < SAFE) { b.want = Math.atan2(b.z, -b.x) + Math.PI; b.v = 1; b.tw = 2; }   // к старту не ходит: разворот от него
          else if (b.tw <= 0) { b.tw = 3 + Math.random() * 4; b.want = Math.hypot(b.x - b.hx, b.z - b.hz) > 25 ? Math.atan2(b.z - b.hz, b.hx - b.x) : Math.random() * 6.283; b.v = Math.random() < 0.3 ? 0 : 1; }
          sp = b.v;
        }
        if (wetB) { sp = Math.min(sp, 2.5); }   // плывёт
        var tr = Math.atan2(Math.sin(b.want - b.dir), Math.cos(b.want - b.dir));
        b.dir += tr * Math.min(1, dt * (b.st === 'chase' ? 3 : 1));
        b.x += Math.cos(b.dir) * sp * dt; b.z -= Math.sin(b.dir) * sp * dt;
        if (d < 90) {   // торосы обходит, выталкиваясь
          rocks.forEach(function (c) { var ex = b.x - c.x, ez = b.z - c.z, e = Math.hypot(ex, ez), m = c.r + 0.6; if (e < m && e > 1e-6) { b.x += ex / e * (m - e); b.z += ez / e * (m - e); } });
        }
        if (d < 40) {   // медведь — три круга вдоль тела (зад, середина, голова): лодка (в погоне — переворот, иначе упирается и нюхает), пингвины, другие медведи
          var bfx = Math.cos(b.dir), bfz = -Math.sin(b.dir);
          BEAR.forEach(function (bc) {
            var px = b.x + bfx * bc[0], pz = b.z + bfz * bc[0];
            function out(cx, cz, r) {
              var ex = px - cx, ez = pz - cz, e = Math.hypot(ex, ez), k = (r + bc[1] - e) / e;
              if (k > 0 && e > 1e-6) { b.x += ex * k; b.z += ez * k; px += ex * k; pz += ez * k; return true; }
              return false;
            }
            HULL.forEach(function (hc) {
              var hx = s.x + fx * hc[0], hz = s.z + fz * hc[0];
              if (hunt) { if (sf.ko < 0 && Math.hypot(px - hx, pz - hz) < hc[1] + bc[1]) { safHit(b); } } else { out(hx, hz, hc[1]); }
            });
            sf.pens.forEach(function (p) { if ((p.hop < 0 || p.party) && !p.seat) { out(p.x, p.z, 0.25); } });
            sf.bears.forEach(function (o) { if (o !== b) { out(o.x, o.z, 0.55); } });
          });
        }
        b.ph += dt * sp * 1.8;
        b.m.visible = d < SEEN - 10;
        if (b.m.visible) {
          var run = sp > 2 && !wetB;
          b.m.position.set(b.x - s.x, gy - (wetB ? 0.5 : 0) + (run ? Math.abs(Math.sin(b.ph)) * 0.08 : 0), b.z - s.z);
          b.m.rotation.y = b.dir; b.m.rotation.z = run ? Math.sin(b.ph) * 0.06 : 0;   // галоп
        }
      });
      beacon.visible = !!near && sf.st !== 'done';
      if (beacon.visible) { beacon.position.set(near.x - s.x, gy, near.z - s.z); beacon.material.opacity = 0.22 + 0.1 * Math.sin(performance.now() / 300); }
      compass(sf.st !== 'done' ? near : null);
      safHud();
    }
    if (saf) { restart(); }   // сохранённый режим — сразу сафари
    else if (!free) { race.wait = true; msg('Газ — старт'); }   // слалом после загрузки: отсчёт — по первому газу (иначе время не шло бы)
    function raceTick(dt, x0, z0, fx, fz) {   // логика заезда — каждый шаг физики: отсчёт, время (шаги × dt), запись, ворота, вешки ворот
      if (free || saf) { return; }
      if (race.wait) {   // отсчёт стартует с того же состояния, что и после R: газ и руль в нуле (иначе сервер не повторит заезд)
        if (keys.gas) { race.wait = false; race.hold = 3; race.cd = true; race.n = 0; race.in = []; race.lm = -1; s.thr = s.steer = 0; msg('3', 'cd'); }
        return;
      }
      if (race.hold > 0) {   // отсчёт: 3, 2, 1 — и вперёд
        var was = Math.ceil(race.hold); race.hold -= dt; var now = Math.ceil(race.hold);
        if (race.hold <= 0) {   // время — с «Вперёд!», с места: разгон до старта у всех одинаковый (иначе — развернуться и влететь в створ на полной)
          msg('Вперёд!'); thud(0.2);
          race.st = 'run'; race.t = 0; race.k = 0; race.gi = 0; race.splits = []; race.rec = [[0, r2(s.x), r2(s.z), Math.round(s.psi * 1000) / 1000]];
          if (elTime) { elTime.classList.add('run'); }
        } else if (now !== was) { msg(String(now), 'cd'); }
      }
      if (race.st === 'run') {
        race.k++; race.t = race.k * dt;   // в шагах: одинаково на любом мониторе
        if (race.k % Math.round(0.1 / dt) === 0) { race.rec.push([r2(race.t), r2(s.x), r2(s.z), Math.round(s.psi * 1000) / 1000]); }
      }
      var g = gates[race.next];
      // проезд ворот: путь лодки за кадр пересёк линию между вешками (только следующие по порядку)
      if (g && cross(x0, z0, s.x, s.z, g.cg.x, g.cg.z - g.cg.w / 2, g.cg.x, g.cg.z + g.cg.w / 2)) {
        if (race.next === 0) { race.splits[0] = race.t; }   // створ старта — первая отсечка
        else if (race.next === gates.length - 1) {
          race.st = 'done'; var tot = race.t + race.pen, rec = !best || tot < best, old = best;
          race.splits[race.next] = tot;
          if (rec) {
            best = tot; bestSplits = race.splits; ghostData = race.rec.concat([[r2(race.t), r2(s.x), r2(s.z), Math.round(s.psi * 1000) / 1000]]);
            try {
              var key = LEVELS[level].best + es();
              localStorage.setItem(key, String(tot)); localStorage.setItem(key + '-splits', JSON.stringify(bestSplits)); localStorage.setItem(key + '-ghost', JSON.stringify(ghostData));
            } catch (e2) {}   // нет места — рекорд на эту сессию
          }
          lastRun = { l: level, t: race.t, pen: race.pen, in: race.in, tr: race.rec.concat([[r2(race.t), r2(s.x), r2(s.z), Math.round(s.psi * 1000) / 1000]]) };
          var top = board[level] || [];   // праздник — за хороший результат: свой рекорд или в тройке таблицы лидеров
          if (rec || (top.length && tot < top[Math.min(2, top.length - 1)].t)) { partyFinish(); }
          msg(''); endCard(tot, race.pen, rec, old); boardEnd(tot); if (elTime) { elTime.classList.remove('run'); }
          thud(0.3);
        } else {
          var cur = race.t + race.pen, bs = bestSplits && bestSplits[race.next];
          race.splits[race.next] = cur;
          if (bs !== undefined && bs !== null) { msg('Ворота ' + race.next + ' / ' + (COURSE.length - 2), '', fmtD(cur - bs), cur <= bs); }
          else { msg('Ворота ' + race.next + ' / ' + (COURSE.length - 2)); }
        }
        race.next++;
      }
      // задел вешку ворот: ломается (как обычная), +2 с, если идёт заезд
      gates.forEach(function (gt) {
        gt.poles.forEach(function (pl) {
          if (pl.broken) { return; }
          HULL.forEach(function (hc) {
            if (pl.broken || Math.hypot(s.x + fx * hc[0] - pl.x, s.z + fz * hc[0] - pl.z) > hc[1] + 0.06) { return; }
            pl.broken = true;
            pl.flag.visible = false;
            flying.push({ m: pl.m, vx: s.vx * 0.8, vz: s.vz * 0.8, vy: 2, a: 0, w: 6 + Math.hypot(s.vx, s.vz) * 0.6 });
            pl.m.position.y = 0.05;
            burst(pl.x, pl.z, -fx, -fz, 12); thud(0.15);
            if (race.st === 'run') { race.pen += 2; msg('+2 с', 'pen'); }
          });
        });
      });
    }
    function raceVis(gy) {   // ворота, маяк, компас, время на экране — каждый кадр
      if (free || saf) {   // свободная езда и сафари: ворот нет; маяк и компас в сафари — у пингвинов
        gates.forEach(function (gt) { gt.c.g.visible = false; }); if (!saf) { beacon.visible = false; compass(null); }
        return;
      }
      // ворота: позиция и прозрачность по расстоянию, как у клеток; маяк — над следующими
      gates.forEach(function (gt) {
        var c = gt.c, rx = c.x - s.x, rz = c.z - s.z, op = soft(SEEN, SEEN - FADE, Math.max(0, Math.hypot(rx, rz) - c.ext));
        c.g.position.set(rx, gy, rz); c.g.visible = op > 0;
        if (op !== c.op) { c.op = op; c.mats.forEach(function (m) { m.opacity = op * m.userData.op0; }); }
      });
      var g = gates[race.next];
      beacon.visible = !!g;
      compass(g && g.cg);
      if (g) { beacon.position.set(g.cg.x - s.x, gy, g.cg.z - s.z); beacon.material.opacity = 0.22 + 0.1 * Math.sin(performance.now() / 300); }
      var tt = race.st === 'ready' ? '' : fmt(race.t + race.pen);
      if (tt !== shownT && elTime) { elTime.textContent = tt; shownT = tt; }
    }
    var shake = 0, endK = 0, koK = 0, koX = 0, povOut = false, povBtn = document.querySelector('.b3d-pov');
    function phys(dt) {   // один шаг физики (H): управление, среда, силы, курс, движение, торосы, вешки, заезд
      if (window.__aeroHook) { window.__aeroHook({ s: s, race: race, gates: gates, keys: keys, level: level, rocks: typeof rocks !== 'undefined' ? rocks : null, sf: typeof sf !== 'undefined' ? sf : null, h: typeof h !== 'undefined' ? h : null, T: typeof T !== 'undefined' ? T : null }); }   // автопилот (js/autopilot.js) видит состояние и ставит те же флаги клавиш
      var tg = keys.gas ? 1 : 0, st = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (!free && !saf && (race.hold > 0 || race.st === 'run')) {   // слалом: нажатия по шагам с начала отсчёта (шаг, газ|лево<<1|право<<2) — сервер по ним сам пересчитает время
        var km = tg | (keys.left ? 2 : 0) | (keys.right ? 4 : 0);
        if (km !== race.lm) { race.in.push([race.n, km]); race.lm = km; }
        race.n++;
      }
      if (race.st === 'done' || (sf && sf.ko >= 0)) { tg = 0; st = 0; }   // финиш или переворот: управление отпущено
      s.thr += (tg - s.thr) * Math.min(1, dt * P.spool);
      s.steer += (st - s.steer) * Math.min(1, dt * 2.5);   // рули перекладываются не мгновенно (~0,8 с до полной)

      // снег под лодкой: 0 — лёд, 1 — снег (мягкий край поля)
      var sn = 0;
      snows.forEach(function (c) {   // эллипс поля: в его координатах (поворот rot, растяжение sx) — единичный круг; текстура плотная до 0,62 радиуса
        var dx = s.x - c.x, dz = s.z - c.z, cs = Math.cos(c.rot), si = Math.sin(c.rot);
        var d = Math.hypot((dx * cs - dz * si) / (c.S * c.sx), (dx * si + dz * cs) / c.S);
        sn = Math.max(sn, soft(0.85, 0.55, d));
      });
      s.snow = sn;
      // вода под лодкой: 0 — лёд, 1 — полынья (полметра перехода у кромки)
      var wet = 0;
      waters.forEach(function (c) {
        var dx = s.x - c.x, dz = s.z - c.z, d = Math.hypot(dx, dz);
        if (d < c.r + 0.5) { var r = c.rf(Math.atan2(-dz, dx)); wet = Math.max(wet, soft(r + 0.25, r - 0.25, d)); }
      });
      var was = s.wet; s.wet = wet; sn *= 1 - wet;
      var sp1 = Math.hypot(s.vx, s.vz);
      if (wet < 0.05) { s.plane = sp1 > P.planeOn ? 1 : 0; }   // на льду: с какой скоростью въедем в воду, так и пойдём
      else if (s.plane && sp1 < P.planeOff) { s.plane = 0; } else if (!s.plane && sp1 > P.planeOn) { s.plane = 1; }
      if (wet < was) { s.out = true; } else if (wet > was) { s.out = false; }   // к кромке изнутри (вылезаем) или в воду

      // скорость — вдоль лодки (vf) и поперёк (vs)
      var fx = Math.cos(s.psi), fz = -Math.sin(s.psi);
      var vf = s.vx * fx + s.vz * fz, vs = -s.vx * fz + s.vz * fx;
      var av = Math.abs(vf), wr = s.plane ? P.waterDrag * av : P.hump * (av / 4) * Math.exp(1 - av / 4);   // вода: глиссер или «горб»
      var a = P.thrust * s.thr - P.drag * vf * av - wet * wr * Math.sign(vf) - P.snowDrag * sn * vf;
      var ledge = !s.plane && s.out && wet > 0.02 && wet < 0.98 ? P.ledge : 0;   // лезем на кромку льда из воды
      var off = wet * (1 - s.thr);   // на воде без газа — тормозит почти сразу, хоть с глиссера
      a -= off * P.waterStop * vf * av;
      var fr = (P.roll + (P.rollSnow - P.roll) * sn) * (1 - wet) + ledge + off * P.waterStopC;   // трение — против движения, до остановки, не назад
      if (Math.abs(vf) <= fr * dt) { vf = 0; } else { vf -= Math.sign(vf) * fr * dt; }
      vf += a * dt;
      vs *= Math.exp(-((P.grip + (P.gripSnow - P.grip) * sn) * (1 - wet) + P.gripWater * wet) * dt);
      s.vx = vf * fx - vs * fz; s.vz = vf * fz + vs * fx;

      // вправо — курс уменьшается (нос к +z модели)
      // руль: почти только поток винта — на холостых не рулит; вращение лодки на льду гасится слабо (крутит дальше), снегом и водой — сильно
      var flow = 0.85 * s.thr + 0.15 * Math.min(1, Math.abs(vf) / 15);
      s.r += (-s.steer * P.yaw * flow - s.r) * Math.min(1, dt * (0.4 + 1.6 * flow + 2 * sn + 2 * wet));   // лодка набирает вращение с запаздыванием
      if (race.hold > 0 || race.wait) { s.vx = s.vz = s.r = 0; }   // отсчёт: газ можно, лодка стоит и не доворачивает
      s.psi += s.r * dt;
      if (race.st === 'done') { var kd = Math.exp(-2.5 * dt); s.vx *= kd; s.vz *= kd; s.r *= Math.exp(-3 * dt); }   // финиш: лодка плавно встаёт (~2 с)
      if (sf && sf.ko >= 0) { var kf = Math.exp(-4 * dt); s.vx *= kf; s.vz *= kf; s.r *= kf; }
      var x0 = s.x, z0 = s.z;   // для проезда ворот
      s.x += s.vx * dt; s.z += s.vz * dt;

      // торосы: круги лодки (нос, корма) против круга тороса — выталкиваем, скорость в торос отражается с потерей
      fx = Math.cos(s.psi); fz = -Math.sin(s.psi);
      (free || saf ? rocks : rocks.concat(arcCols)).forEach(function (c) {
        HULL.forEach(function (hc) {
          var px = s.x + fx * hc[0], pz = s.z + fz * hc[0], dx = px - c.x, dz = pz - c.z, d = Math.hypot(dx, dz), m = c.r + hc[1];
          if (d >= m || d < 1e-6) { return; }
          var nx = dx / d, nz = dz / d, vn = s.vx * nx + s.vz * nz;
          s.x += nx * (m - d); s.z += nz * (m - d);
          if (vn < 0) {
            s.vx -= (1 + P.bounce) * vn * nx; s.vz -= (1 + P.bounce) * vn * nz;
            s.vx *= 0.8; s.vz *= 0.8;
            s.r += (fx * nz - fz * nx) * vn * 0.15 * Math.sign(hc[0]);   // удар в нос или корму разворачивает
            shake = Math.min(1, shake - vn * 0.08);
            burst(c.x + nx * c.r, c.z + nz * c.r, nx, nz, Math.min(160, Math.round(-vn * 25)));
            thud(Math.min(1, -vn / 12));
          }
        });
      });

      // вешки: задели — ломается, верх отлетает, внизу остаётся пенёк; клетка ушла из виду и вернулась — вешка новая
      poles.forEach(function (pl) {
        HULL.forEach(function (hc) {
          if (pl.broken || Math.hypot(s.x + fx * hc[0] - pl.x, s.z + fz * hc[0] - pl.z) > hc[1] + 0.05) { return; }
          pl.broken = true;
          var m = pl.m, stub = new T.Mesh(poleG, m.material);
          stub.position.copy(m.position); stub.rotation.copy(m.rotation); stub.scale.y = 0.18; m.parent.add(stub);
          m.scale.y = 0.82; m.position.y = 0.29;
          flying.push({ m: m, vx: s.vx * 0.8 + (Math.random() - 0.5) * 2, vz: s.vz * 0.8 + (Math.random() - 0.5) * 2, vy: 1.5 + Math.random() * 1.5, a: 0, w: 6 + Math.hypot(s.vx, s.vz) * 0.6 });
          s.vx *= 0.98; s.vz *= 0.98;
          burst(pl.x, pl.z, -fx, -fz, 12); thud(0.12);
        });
      });
      // въезд в полынью и выезд на лёд: всплеск, тряска, звук
      var sp0 = Math.hypot(s.vx, s.vz);
      if (sp0 > 2 && (was < 0.5) !== (wet < 0.5)) {
        for (var e2 = 0; e2 < 6; e2++) { var an = Math.random() * 6.283; burst(s.x, s.z, Math.cos(an), Math.sin(an), Math.round(sp0 * 2)); }
        shake = Math.min(1, shake + sp0 * 0.03); thud(Math.min(0.6, sp0 / 25));
      }
      raceTick(dt, x0, z0, fx, fz);
      safTick(dt);
      return { sn: sn, wet: wet, vf: vf, a: a };
    }
    // фиксированный шаг: физика одинакова на любой частоте кадров; кадр рисует состояние между двумя последними шагами
    var H = 1 / 120, acc = 0, PH = { sn: 0, wet: 0, vf: 0, a: 0 };
    function step(dt) {
      acc += Math.min(dt, 0.1);
      while (acc >= H) { acc -= H; s.px = s.x; s.pz = s.z; s.ppsi = s.psi; PH = phys(H); }
      var al = acc / H, rx = s.px + (s.x - s.px) * al, rz = s.pz + (s.z - s.pz) * al, rpsi = s.ppsi + (s.psi - s.ppsi) * al;
      var sn = PH.sn, wet = PH.wet, vf = PH.vf, a = PH.a, fx = Math.cos(s.psi), fz = -Math.sin(s.psi);
      dt = Math.min(dt, 0.05);
      flying = flying.filter(function (f) { return f.m.parent; });   // клетку убрали — обломок с ней
      flying.forEach(function (f) {
        var m = f.m, lie = m.position.y <= 0.031;
        if (lie) { var k = Math.exp(-3 * dt); f.vx *= k; f.vz *= k; } else { f.vy -= 9.8 * dt; }
        m.position.x += f.vx * dt; m.position.z += f.vz * dt; m.position.y = Math.max(0.03, m.position.y + f.vy * dt);
        f.a = Math.min(Math.PI / 2, f.a + f.w * dt);   // падает в сторону полёта и ложится
        var ax = new T.Vector3(f.vz, 0, -f.vx); if (ax.lengthSq() > 1e-6) { f.ax = ax.normalize(); }
        if (f.ax) { m.quaternion.setFromAxisAngle(f.ax, f.a); }
      });
      // мир под лодкой: поворот на −курс, лёд — сдвигом текстуры (плитка 4 м), клетки — сдвигом на −позицию
      // мир сдвинут на (s − отрисовка): всё, что стоит в нём от s.x, рисуется от промежуточного положения (лёд тоже — он в мире)
      var ddx = s.x - rx, ddz = s.z - rz, cr = Math.cos(rpsi), sr = Math.sin(rpsi);
      h.world.rotation.y = -rpsi; h.world.position.set(ddx * cr - ddz * sr, 0, ddx * sr + ddz * cr);
      tex.offset.set(((s.x / P.tile) % 1 + 1) % 1, ((-s.z / P.tile) % 1 + 1) % 1);
      cellsAround();
      var gy = h.ground.position.y;   // уровень льда (boat-lite.js)
      grids.forEach(function (G) {
        for (var k in G.map) {   // прозрачность — по расстоянию до края (большие поля проявляются краем)
          var c = G.map[k], rx = c.x - s.x, rz = c.z - s.z;
          c.g.position.set(rx, gy, rz);
          var op = soft(SEEN, SEEN - FADE, Math.max(0, Math.hypot(rx, rz) - c.ext));
          c.g.visible = op > 0;
          if (op !== c.op) { c.op = op; c.mats.forEach(function (m) { m.opacity = op * m.userData.op0; }); }
        }
      });

      // пыль: на льду — редкая ледяная крошка, на снегу — шлейф; больше с газом и скоростью
      var sp = Math.hypot(s.vx, s.vz);
      emitAcc += dt * (sp > 0.5 || s.thr > 0.2 ? (40 + 260 * sn + 220 * wet) * (0.3 + s.thr + sp / 10) : 0);
      var ne = Math.floor(emitAcc); emitAcc -= ne;
      if (ne) { emit(Math.min(ne, 60), fx, fz, vf); }
      dustStep(dt, gy);
      raceVis(gy);
      partyStep(dt, gy);
      safStep(dt, fx, fz, gy);
      narCutAt(gy); narStep(dt, gy);
      bgNarStep(dt, gy);
      lineStep(gy);
      ghostStep();
      trailStep(fx, fz, sn, gy);

      // крен в повороте (наружу), дифферент от разгона, тряска от удара; лодка — в координатах turn: z — нос вверх, x — крен
      var b = h.boat();
      shake *= Math.exp(-6 * dt);
      // крен и дифферент зависят от среды: лёд почти не даёт, снег — заметно, вода — сильно; до глиссера нос задран
      // крен на воде — до жути (кR 4,5: в резком повороте до ~20°), дифферент — умереннее (kS)
      var kS = (0.15 + 0.55 * sn) * (1 - wet) + 1.8 * wet, kR = (0.15 + 0.55 * sn) * (1 - wet) + 4.5 * wet, hump = 0.08 * wet * (1 - s.plane) * s.thr * soft(0.5, 3, sp);
      s.pitch += (Math.max(-0.04 * kS, Math.min(0.04 * kS, a * 0.008 * kS)) + hump - s.pitch) * Math.min(1, dt * 3);
      s.roll += (Math.max(-0.08 * kR, Math.min(0.08 * kR, s.r * vf * 0.005 * kR)) - s.roll) * Math.min(1, dt * 4);
      if (b) {
        // на воде медленно — лодка садится глубже и покачивается; быстро — глиссирует поверху
        if (b.userData.y0 === undefined) { b.userData.y0 = b.position.y; }
        var slow = wet * (1 - s.plane), now = performance.now() / 1000;
        s.sink = (s.sink || 0) + (0.06 * slow - (s.sink || 0)) * Math.min(1, dt * 2);
        b.position.y = b.userData.y0 - s.sink + slow * 0.012 * Math.sin(now * 2.1);
        var bob = slow * 0.02;
        var jig = shake * 0.05 * Math.sin(performance.now() * 0.06), bump = sn * sp * 0.0012 * Math.sin(performance.now() * 0.023);   // по снегу чуть трясёт
        b.rotation.z = s.pitch + jig + bump + bob * Math.sin(now * 1.7); b.rotation.x = s.roll + jig * 0.7 + bob * Math.sin(now * 1.3 + 1);
        b.visible = !(sf && sf.ko >= KO.light && Math.floor((sf.ko - KO.light) / 0.3) % 2 === 0);   // после затемнения — трижды моргнуть
        if (party && sf) {   // праздник сафари: лодку раскачивают прыгающие пингвины — как на волне, но чаще; разгон качки за 1,5 с
          party.rk = Math.min(1, (party.rk || 0) + dt / 1.5);
          rockX = 0.07 * party.rk * Math.sin(now * 3.4); rockZ = 0.035 * party.rk * Math.sin(now * 2.3 + 1);
          b.rotation.x += rockX; b.rotation.z += rockZ;
        } else { rockX = rockZ = 0; }
        if (sf && sf.sinkK) { var fs2 = sf.sinkK * sf.sinkK * (3 - 2 * sf.sinkK); b.position.y -= 0.55 * fs2; b.rotation.x += sf.side * 0.3 * fs2; b.rotation.z += 0.18 * fs2; }   // пробита: оседает в воду с креном на нос
        if (sf && sf.roll) { var fk = sf.roll * sf.roll * (3 - 2 * sf.roll); b.rotation.x += sf.side * Math.PI / 2 * fk; b.position.y += 0.45 * fk; }   // медленно ложится на борт
      }

      h.props().forEach(function (p) { p.w = sf && sf.ko >= 0 ? p.w * Math.exp(-1.2 * dt) : 6 + 44 * s.thr; });   // после удара — выбег винта до остановки
      // руль вправо — задние кромки рулей вправо (+z): поток вправо, корму влево, нос вправо
      if (rig && !(sf && sf.wreck)) { rig.set(s.steer * RUDA, s.thr); }   // разобрана — тяги не трогаем: они в обломках

      // камера: чуть заглядывает в поворот и отъезжает на скорости; мышью можно повернуть — прибавляем только изменение
      var lag = s.r * 0.25;
      h.turn.rotation.y += lag - s.lag; s.lag = lag;
      // финиш: камера плавно отъезжает дальше и выше игрового вида и облетает лодку
      endK = race.st === 'done' ? Math.min(1, endK + dt / 1.5) : 0;
      // из кабины облёта не видно: на финише — вид сзади, после финиша (заново, свободная езда) — обратно в кабину
      var koOn = !!(sf && sf.ko >= 0), wantOut = race.st === 'done' || koOn;   // и на медведе: из кабины сцену не видно
      if (koOn && sf.ko < KO.black && sf.koB) {   // камера разворачивается так, чтобы медведь был за лодкой, и отъезжает
        var tg = sf.koB, spread = 0, wr = sf.wreck;
        if (wr && wr.parts.length) {   // развалилась — плавно доворачиваем к центру разлёта и отъезжаем, чтобы узлы оставались в кадре
          var cx = 0, cz = 0;
          wr.parts.forEach(function (p) { cx += p.wx; cz += p.wz; spread = Math.max(spread, Math.hypot(p.wx - s.x, p.wz - s.z)); });
          cx /= wr.parts.length; cz /= wr.parts.length;
          if (Math.hypot(cx - s.x, cz - s.z) > 0.8) { tg = { x: cx, z: cz }; }
        }
        var ta = s.psi + Math.PI / 2 - Math.atan2(-(tg.z - s.z), tg.x - s.x), dta = ta - h.turn.rotation.y;
        h.turn.rotation.y += Math.atan2(Math.sin(dta), Math.cos(dta)) * Math.min(1, dt * (tg === sf.koB ? 4 : 1.5));
        koX += (Math.min(1.2, spread / 8) - koX) * Math.min(1, dt * 2);
      }
      koK = koOn && sf.ko < KO.black ? Math.min(1, koK + dt / 0.6) : Math.max(0, koK - dt / 1.5);   // последняя жизнь: плавно в облёт
      if (povBtn && wantOut !== povOut && (wantOut ? povBtn.getAttribute('aria-pressed') === 'true' : true)) { povOut = !povOut; povBtn.click(); }
      var ek = endK * endK * (3 - 2 * endK);
      if (race.st === 'done') { h.turn.rotation.y += dt * 0.35 * ek; }   // круг ~18 с
      var kk = koK * koK * (3 - 2 * koK);
      h.cam(0.2 + 0.03 * ek + 0.04 * kk, h.fitR() * ((0.9 + Math.abs(vf) * 0.012) * (1 - ek) + 1.9 * ek) * (1 + (0.6 + koX) * kk));

      // обороты: газ плюс немного от скорости (набегающий поток раскручивает винт)
      sound(Math.min(1, 0.15 + 0.75 * s.thr + sp * 0.006), s.thr, Math.min(1, sp / 12) * (0.15 + 0.85 * Math.max(sn, wet)), wet);
      var kmh = Math.round(sp * 3.6);
      if (kmh !== shown) { spd.textContent = kmh; shown = kmh; }
    }
  });
})();

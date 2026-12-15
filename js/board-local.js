/* Таблица лидеров: drive.js обращается к /drive-board. Если задан window.ICE_BOARD (адрес сервера, server/board.js),
 * запрос уходит туда; иначе отвечаем из localStorage этого браузера: топ-10 на таблицу (слалом: easy, mid, hard;
 * сафари: saf-easy…), призрак у лидера слалома, без проверки заезда. */
(function () {
  var real = window.fetch ? window.fetch.bind(window) : null;
  function load(k) { try { return JSON.parse(localStorage.getItem('ice-board-' + k)) || []; } catch (e) { return []; } }
  function save(k, v) { try { localStorage.setItem('ice-board-' + k, JSON.stringify(v)); } catch (e) {} }
  function reply(d) { return Promise.resolve({ ok: true, json: function () { return Promise.resolve(d); } }); }
  window.fetch = function (url, opt) {
    var u = String(url);
    if (u.indexOf('/drive-board') !== 0) { return real ? real(url, opt) : Promise.reject(new Error('no fetch')); }
    if (window.ICE_BOARD && real) { return real(window.ICE_BOARD + u, opt); }   // общая таблица на сервере (server/board.js)
    var q = new URLSearchParams(u.split('?')[1] || ''), sfx = function (e) { return e && e !== 'std' ? '-' + e : ''; };   // мотор: своя таблица
    if (!opt || opt.method !== 'POST') {
      if (q.get('g')) { var top = load(q.get('g') + sfx(q.get('e'))); return reply({ tr: top.length && top[0].tr ? top[0].tr : null }); }
      return reply({ top: load(q.get('l') + sfx(q.get('e'))).map(function (e) { return { n: e.n, t: e.t, p: e.p, d: e.d }; }) });
    }
    var b = JSON.parse(opt.body), l = String(b.l) + sfx(b.e), list = load(l);
    var row = { n: String(b.name).slice(0, 16), t: Math.round((b.t + b.pen) * 100) / 100, p: b.pen, d: new Date().toISOString().slice(0, 10), tr: l.indexOf('saf-') ? b.tr : null };
    list.push(row); list.sort(function (a, c) { return a.t - c.t; }); list = list.slice(0, 10);
    var rank = list.indexOf(row) + 1;
    list.forEach(function (e, i) { if (i) { e.tr = null; } });   // призрак храним только у первого
    save(l, list);
    return reply({ top: list.map(function (e) { return { n: e.n, t: e.t, p: e.p, d: e.d }; }), rank: rank });
  };
})();

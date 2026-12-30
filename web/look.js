// SPDX-License-Identifier: GPL-2.0-or-later
//
// The page's look (brief 18). Loaded before lobby.js, which tells it when the game data is there.
//
//   the art    Drawn from the visitor's own game file, in their browser: the logo and the skull of its menu, the picture of its
//              intermission, the tile of its view border, and its small letters, made into a font. Nothing of it is in this
//              site's files, and it is right for the game that is loaded (Freedoom, Heretic). A file without a lump, or a
//              broken one, leaves the page as page.css has it: plain, and complete.
//   the menu   Up and Down go through the start screen's lines, as in the game.
//   the bar    The line under the picture, and the drawer that it opens below itself (never over the picture).
//
//   DlLook.dress(FS, path)     DlLook.running(on)     DlLook.drawer(on)     DlLook.mouse(wanted)
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var root = document.documentElement;

  // ---- The game file ----------------------------------------------------------------------------------------

  function openWad(FS, path) {
    var s = FS.open(path, 'r'), size = FS.stat(path).size;
    function read(at, n) {
      if (at < 0 || n < 0 || at + n > size) { throw new Error('a lump outside the file'); }
      var b = new Uint8Array(n);
      if (n && FS.read(s, b, 0, n, at) !== n) { throw new Error('short read'); }
      return b;
    }
    var head = new DataView(read(0, 12).buffer), n = head.getInt32(4, true), at = head.getInt32(8, true), dir = {};
    if (n <= 0 || n > 200000) { throw new Error('no directory'); }
    var d = read(at, n * 16), dv = new DataView(d.buffer);
    for (var i = 0; i < n; i++) {
      var name = '';
      for (var k = 0; k < 8 && d[i * 16 + 8 + k]; k++) { name += String.fromCharCode(d[i * 16 + 8 + k]); }
      dir[name.toUpperCase()] = [dv.getInt32(i * 16, true), dv.getInt32(i * 16 + 4, true)];
    }
    return {
      has: function (name) { return Object.prototype.hasOwnProperty.call(dir, name); },
      lump: function (name) { var e = Object.prototype.hasOwnProperty.call(dir, name) && dir[name]; return e && e[1] > 0 && e[1] < 4194304 ? read(e[0], e[1]) : null; },
      close: function () { try { FS.close(s); } catch (e) { /* closed */ } }
    };
  }

  // A picture in the patch format: { w, h, top, px } with a colour number for each pixel, or -1. null for anything else.
  function patch(b) {
    if (!b || b.length < 12) { return null; }
    var dv = new DataView(b.buffer), w = dv.getUint16(0, true), h = dv.getUint16(2, true);
    if (!w || !h || w > 1024 || h > 1024 || b.length < 8 + 4 * w) { return null; }
    var px = new Int16Array(w * h).fill(-1);
    for (var x = 0; x < w; x++) {
      var o = dv.getUint32(8 + 4 * x, true);
      while (o + 1 < b.length && b[o] !== 255) {
        var y = b[o], n = b[o + 1];
        if (o + 3 + n > b.length) { return null; }
        for (var k = 0; k < n && y + k < h; k++) { px[(y + k) * w + x] = b[o + 3 + k]; }
        o += n + 4;
      }
      if (o >= b.length) { return null; }
    }
    return { w: w, h: h, top: dv.getInt16(6, true), px: px };
  }
  function raw(b, w, h) { return b && b.length >= w * h ? { w: w, h: h, top: 0, px: Int16Array.from(b.subarray(0, w * h)) } : null; }

  // Pictures side by side in one image, as a CSS url()
  function image(list, pal) {
    if (!list.length || list.some(function (p) { return !p; })) { return ''; }
    var c = document.createElement('canvas'), x0 = 0;
    c.width = list.reduce(function (n, p) { return n + p.w; }, 0);
    c.height = Math.max.apply(null, list.map(function (p) { return p.h; }));
    var g = c.getContext('2d');
    list.forEach(function (p) {
      var im = g.createImageData(p.w, p.h);
      for (var i = 0; i < p.px.length; i++) {
        var v = p.px[i];
        if (v >= 0) { im.data[4 * i] = pal[3 * v]; im.data[4 * i + 1] = pal[3 * v + 1]; im.data[4 * i + 2] = pal[3 * v + 2]; im.data[4 * i + 3] = 255; }
      }
      g.putImageData(im, x0, 0);
      x0 += p.w;
    });
    return 'url(' + c.toDataURL() + ')';
  }

  // ---- The letters, as a font ---------------------------------------------------------------------------------
  //
  // A TrueType font with a square for each pixel, and a COLR table for the shades of red: real text, so the page's words can
  // be read aloud, selected and changed as any other. 8 pixels are 1 em, so 16px and 24px are whole pixels.

  var UNIT = 128, EM = 1024;

  function Bytes() { this.a = []; }
  Bytes.prototype.u8 = function (v) { this.a.push(v & 255); return this; };
  Bytes.prototype.u16 = function (v) { this.a.push(v >> 8 & 255, v & 255); return this; };
  Bytes.prototype.u32 = function (v) { return this.u16(v >>> 16).u16(v & 65535); };
  Bytes.prototype.list = function (l) { var t = this; l.forEach(function (v) { t.u16(v); }); return this; };
  Bytes.prototype.tag = function (s) { for (var i = 0; i < 4; i++) { this.u8(s.charCodeAt(i)); } return this; };

  // The pixels as few rectangles, each a little larger than it is, so that no line shows between two of them
  function outline(w, h, on, base) {
    var done = new Uint8Array(w * h), rects = [], E = 6;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (done[y * w + x] || !on(x, y)) { continue; }
        var x2 = x, y2 = y, k, full = true;
        while (x2 + 1 < w && on(x2 + 1, y) && !done[y * w + x2 + 1]) { x2++; }
        while (full && y2 + 1 < h) {
          for (k = x; k <= x2; k++) { if (!on(k, y2 + 1) || done[(y2 + 1) * w + k]) { full = false; break; } }
          if (full) { y2++; }
        }
        for (var yy = y; yy <= y2; yy++) { for (k = x; k <= x2; k++) { done[yy * w + k] = 1; } }
        rects.push([x * UNIT - E, (base - y2 - 1) * UNIT - E, (x2 + 1) * UNIT + E, (base - y) * UNIT + E]);
      }
    }
    var b = new Bytes();
    if (!rects.length) { return { bytes: b.a, points: 0, contours: 0, box: [0, 0, 0, 0] }; }
    var box = rects.reduce(function (m, r) { return [Math.min(m[0], r[0]), Math.min(m[1], r[1]), Math.max(m[2], r[2]), Math.max(m[3], r[3])]; });
    b.u16(rects.length).list(box);
    rects.forEach(function (r, i) { b.u16(i * 4 + 3); });
    b.u16(0);
    rects.forEach(function () { b.u8(1).u8(1).u8(1).u8(1); });       // four points on the curve, with 16-bit steps
    var px = 0, py = 0, xs = [], ys = [];
    rects.forEach(function (r) {
      [[r[0], r[1]], [r[0], r[3]], [r[2], r[3]], [r[2], r[1]]].forEach(function (p) { xs.push(p[0] - px); ys.push(p[1] - py); px = p[0]; py = p[1]; });
    });
    b.list(xs).list(ys);
    while (b.a.length % 4) { b.u8(0); }
    return { bytes: b.a, points: rects.length * 4, contours: rects.length, box: box };
  }

  // chars: { code: patch }. Returns the file.
  function makeFont(chars, pal) {
    var codes = Object.keys(chars).map(Number).sort(function (a, b) { return a - b; });
    var BASE = 7, shades = [], light = function (c) { return pal[3 * c] * 3 + pal[3 * c + 1] * 6 + pal[3 * c + 2]; };
    codes.forEach(function (c) { chars[c].px.forEach(function (v) { if (v >= 0 && shades.indexOf(v) < 0) { shades.push(v); } }); });
    shades.sort(function (a, b) { return light(a) - light(b); });
    var rank = {};
    shades.forEach(function (s, i) { rank[s] = i; });
    var glyphs = [{ o: outline(0, 0, null, 0), adv: 4 }, { o: outline(0, 0, null, 0), adv: 4 }];     // none, space
    var ids = { 32: 1 }, layers = [], bases = [];
    codes.forEach(function (c) {
      ids[c] = glyphs.length;
      var p = chars[c], base = BASE + p.top;
      glyphs.push({ o: outline(p.w, p.h, function (x, y) { return p.px[y * p.w + x] >= 0; }, base), adv: p.w });
    });
    // Each shade has what is of that shade or lighter: under it, so nothing shows through between two shades
    codes.forEach(function (c) {
      var p = chars[c], first = layers.length;
      shades.forEach(function (s, i) {
        var o;
        if (i === 0) { layers.push([ids[c], 0]); return; }
        if (!p.px.includes(s)) { return; }
        o = outline(p.w, p.h, function (x, y) { var v = p.px[y * p.w + x]; return v >= 0 && rank[v] >= i; }, BASE + p.top);
        layers.push([glyphs.length, i]);
        glyphs.push({ o: o, adv: p.w });
      });
      bases.push([ids[c], first, layers.length - first]);
    });
    for (var l = 97; l <= 122; l++) { if (!ids[l] && ids[l - 32]) { ids[l] = ids[l - 32]; } }          // the game has capitals only

    var glyf = new Bytes(), loca = new Bytes(), hmtx = new Bytes(), at = 0, maxPt = 0, maxCt = 0, maxAdv = 0, box = [0, 0, 0, 0];
    glyphs.forEach(function (g) {
      loca.u32(at); at += g.o.bytes.length;
      g.o.bytes.forEach(function (v) { glyf.a.push(v); });
      hmtx.u16(g.adv * UNIT).u16(g.o.box[0]);
      maxPt = Math.max(maxPt, g.o.points); maxCt = Math.max(maxCt, g.o.contours); maxAdv = Math.max(maxAdv, g.adv * UNIT);
      box = [Math.min(box[0], g.o.box[0]), Math.min(box[1], g.o.box[1]), Math.max(box[2], g.o.box[2]), Math.max(box[3], g.o.box[3])];
    });
    loca.u32(at);

    // cmap format 4, a segment for each character
    var list = Object.keys(ids).map(Number).sort(function (a, b) { return a - b; }), seg = list.length + 1, pow = 1, lg = 0;
    while (pow * 2 <= seg) { pow *= 2; lg++; }
    var cmap = new Bytes().list([0, 1, 3, 1]).u32(12).list([4, 16 + 8 * seg, 0, 2 * seg, 2 * pow, lg, 2 * (seg - pow)]);
    cmap.list(list).u16(0xffff).u16(0).list(list).u16(0xffff).list(list.map(function (c) { return ids[c] - c; })).u16(1).list(list.map(function () { return 0; })).u16(0);

    var asc = 8 * UNIT, desc = 2 * UNIT, names = new Bytes(), str = [[1, 'Game Letters'], [2, 'Regular'], [4, 'Game Letters'], [6, 'GameLetters']], text = new Bytes();
    names.list([0, str.length, 6 + 12 * str.length]);
    str.forEach(function (s) {
      names.list([3, 1, 0x409, s[0], s[1].length * 2, text.a.length]);
      for (var i = 0; i < s[1].length; i++) { text.u16(s[1].charCodeAt(i)); }
    });
    names.a = names.a.concat(text.a);

    var colr = new Bytes().list([0, bases.length]).u32(14).u32(14 + 6 * bases.length).u16(layers.length);
    bases.forEach(function (b) { colr.list(b); });
    layers.forEach(function (x) { colr.list(x); });
    var cpal = new Bytes().list([0, shades.length, 1, shades.length]).u32(14).u16(0);
    shades.forEach(function (s) { cpal.u8(pal[3 * s + 2]).u8(pal[3 * s + 1]).u8(pal[3 * s]).u8(255); });

    var os2 = new Bytes().list([4, 6 * UNIT, 400, 5, 0, 650, 700, 0, 140, 650, 700, 0, 480, 50, 260, 0]);
    for (var z = 0; z < 10; z++) { os2.u8(0); }
    os2.u32(1).u32(0).u32(0).u32(0).tag('NONE').list([0x40, 32, 122, asc, -desc, 0, asc, desc]).u32(1).u32(0).list([5 * UNIT, 7 * UNIT, 0, 32, 1]);

    var tables = {
      'COLR': colr, 'CPAL': cpal, 'OS/2': os2, 'cmap': cmap, 'glyf': glyf,
      'head': new Bytes().u32(0x10000).u32(0x10000).u32(0).u32(0x5f0f3cf5).list([3, EM]).u32(0).u32(0).u32(0).u32(0).list(box).list([0, 8, 2, 1, 0]),
      'hhea': new Bytes().u32(0x10000).list([asc, -desc, 0, maxAdv, 0, 0, box[2], 1, 0, 0, 0, 0, 0, 0, 0, glyphs.length]),
      'hmtx': hmtx, 'loca': loca,
      'maxp': new Bytes().u32(0x10000).list([glyphs.length, maxPt, maxCt, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]),
      'name': names, 'post': new Bytes().u32(0x30000).u32(0).list([-UNIT, UNIT]).u32(0).u32(0).u32(0).u32(0).u32(0)
    };
    return sfnt(tables);
  }

  function sfnt(tables) {
    var tags = Object.keys(tables).sort(), n = tags.length, pow = 1, lg = 0;
    while (pow * 2 <= n) { pow *= 2; lg++; }
    var head = new Bytes().u32(0x10000).list([n, 16 * pow, lg, 16 * (n - pow)]), at = 12 + 16 * n, body = [], headAt = 0;
    var sum = function (a) { var s = 0; for (var i = 0; i < a.length; i += 4) { s = (s + ((a[i] << 24 | a[i + 1] << 16 | a[i + 2] << 8 | a[i + 3]) >>> 0)) % 4294967296; } return s; };
    tags.forEach(function (t) {
      var a = tables[t].a, len = a.length;
      while (a.length % 4) { a.push(0); }
      if (t === 'head') { headAt = at; }
      head.tag(t).u32(sum(a)).u32(at).u32(len);
      at += a.length;
      body.push(a);
    });
    var out = new Uint8Array(at), p = head.a.length;
    out.set(head.a);
    body.forEach(function (a) { out.set(a, p); p += a.length; });
    new DataView(out.buffer).setUint32(headAt + 8, (0xb1b0afba - sum(out) + 4294967296) % 4294967296);
    return out.buffer;
  }

  // ---- Dressing the page --------------------------------------------------------------------------------------

  var face = null;
  function setVar(name, value) { if (value) { root.style.setProperty(name, value); } else { root.style.removeProperty(name); } }

  function letters(wad) {
    var out = {}, n = 0;
    for (var c = 33; c < 96; c++) {
      var d = c - 32, p = patch(wad.lump('STCFN0' + c) || wad.lump('FONTA' + (d < 10 ? '0' : '') + d));       // Doom's, Heretic's
      if (p && p.w <= 32 && p.h <= 32) { out[c] = p; n++; }
    }
    return n >= 36 ? out : null;
  }

  function dress(FS, path) {
    var wad = null, t0 = performance.now(), got = { logo: false, back: false, tile: false, skull: false, font: false };
    try {
      wad = openWad(FS, path);
      var pal = wad.lump('PLAYPAL');
      if (!pal || pal.length < 768) { throw new Error('no palette'); }
      var first = function (names, f) { for (var i = 0; i < names.length; i++) { var p = f(wad.lump(names[i])); if (p) { return p; } } return null; };
      var full = function (b) { return b && b.length === 64000 ? raw(b, 320, 200) : patch(b); };                // Heretic's are not patches
      var flat = function (b) { return raw(b, 64, 64); };
      var logo = first(['M_DOOM', 'M_HTIC', 'M_STRIFE', 'M_CHEX'], patch);
      var back = first(['WIMAP0', 'INTERPIC', 'MAPE1', 'TITLEPIC', 'TITLE'], full);
      var tile = first(wad.has('E1M1') ? ['FLOOR7_2', 'FLAT513', 'FLOOR04'] : ['GRNROCK', 'FLOOR7_2'], flat);      // src/st_stuff.c
      var s1 = first(['M_SKULL1', 'M_SLCTR1'], patch), s2 = first(['M_SKULL2', 'M_SLCTR2'], patch);
      setVar('--logo', logo ? image([logo], pal) : '');
      if (logo) { setVar('--logo-w', String(logo.w)); setVar('--logo-h', String(logo.h)); }
      setVar('--back', back ? image([back], pal) : '');
      setVar('--tile', tile ? image([tile], pal) : '');
      var pair = s1 && s2 && s1.w === s2.w && s1.h === s2.h;
      setVar('--skull', pair ? image([s1, s2], pal) : '');
      if (pair) { setVar('--skull-w', String(s1.w)); setVar('--skull-h', String(s1.h)); }
      root.classList.toggle('logo', !!logo);
      root.classList.toggle('skull', !!pair);
      got = { logo: !!logo, back: !!back, tile: !!tile, skull: !!pair, font: false };
      var set = letters(wad), old = face;
      face = set ? new FontFace('Game Letters', makeFont(set, pal)) : null;
      if (face) {
        var mine = face;
        document.fonts.add(mine);
        mine.load().then(function () { if (face === mine) { root.classList.add('letters'); got.font = true; } },
          function (e) { console.warn('the game\'s letters:', e && e.message); if (face === mine) { root.classList.remove('letters'); } });
      } else { root.classList.remove('letters'); }
      if (old) { document.fonts.delete(old); }
    } catch (e) { console.warn('the page stays plain:', e && e.message || e); }
    finally { if (wad) { wad.close(); } }
    got.ms = Math.round(performance.now() - t0);
    window.dlLook = got;
  }

  // ---- The menu's keys ------------------------------------------------------------------------------------------

  // Before lobby.js's handler, which keeps the keys of the page's own controls from the game.
  window.addEventListener('keydown', function (e) {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.ctrlKey || e.altKey || e.metaKey) { return; }
    if (!e.target.matches || !e.target.matches('#menu .item')) { return; }
    var all = Array.prototype.filter.call(document.querySelectorAll('#menu .item'), function (i) { return i.offsetParent; });
    var to = all[(all.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length];
    e.preventDefault();
    if (to) { to.focus(); }
  }, true);

  // The files that are in use are counted on their line, which is closed
  function addons() {
    var n = $('pwadlist').children.length + ($('hiresname').textContent ? 1 : 0);
    $('addoncount').textContent = n ? '(' + n + ')' : '';
  }
  ['pwadlist', 'hiresname'].forEach(function (id) { new MutationObserver(addons).observe($(id), { childList: true, characterData: true, subtree: true }); });

  // An opened line is scrolled into view (a phone)
  document.addEventListener('toggle', function (e) {
    if (e.target.open && e.target.matches('#menu details')) { e.target.scrollIntoView({ block: 'nearest' }); }
  }, true);

  // ---- The bar under the picture ----------------------------------------------------------------------------------

  function drawer(on) {
    $('drawer').hidden = !on;
    $('morebtn').setAttribute('aria-expanded', String(!!on));
  }
  $('morebtn').addEventListener('click', function (e) {
    drawer($('drawer').hidden);
    if (e.detail) { $('canvas').focus(); }          // by mouse or finger: the game keeps the keys
  });

  function running(on) {
    $('bar').hidden = !on;
    if (!on) { drawer(false); }
  }

  // What the mouse is for right now, when the game wants it (a level is being played)
  var wanted = false;
  function hint() {
    var t = document.pointerLockElement ? 'Esc frees the mouse' : wanted ? 'Click the picture to aim with the mouse' : '';
    if ($('help').textContent !== t) { $('help').textContent = t; }
  }
  document.addEventListener('pointerlockchange', hint);

  window.DlLook = {
    dress: dress,
    running: running,
    drawer: drawer,
    mouse: function (on) { wanted = !!on && window.matchMedia('(any-pointer: fine)').matches; hint(); }
  };
})();

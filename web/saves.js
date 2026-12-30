// SPDX-License-Identifier: GPL-2.0-or-later
//
// The saved games in this browser (brief 17). Loaded before lobby.js.
//
//   the list      on the start screen: each saved game's map, name and time, with Download, and "Add a saved game..." for one
//                 from another browser or from the desktop game. Nothing here deletes or writes over one.
//   "Start from"  what the host may choose: a new game, or one of them. The game itself loads it (hostload, src/d_coop.c) and
//                 gives it to the players who join, so only the host needs the file.
//
//   DlSaves.init({ onChange() })   attach(FS, dir, sync)   refresh()   show(on)   get() -> the chosen one { value, map, ... } or null
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var FILE = /^doomsav(\d{1,2})\.dsg$/;
  var DIR = /^[A-Za-z0-9_-]{1,30}$/;       // what hostload takes
  var MAX_BYTES = 32 * 1048576;
  var FS = null, home = '', sync = null, onChange = null;
  var list = [];

  // The text at the start of a saved game (src/p_saveg.c sg_head_format), or null when it is not one.
  function header(bytes) {
    var t = '', end = Math.min(bytes.length, 4096);
    for (var i = 0; i < end && bytes[i]; i++) { t += String.fromCharCode(bytes[i]); }
    if (!/^!!Legacy_save_game\.V/.test(t) || t.indexOf('::END') < 0) { return null; }
    var line = function (key) { var m = new RegExp('^:' + key + ':(.*)$', 'm').exec(t); return m ? m[1].replace(/[^\x20-\x7e]/g, '?').trim().slice(0, 40) : ''; };
    return { name: line('name'), wad: line('wad'), map: line('map').toUpperCase(), time: line('time') };
  }

  function readHead(path) {
    var s = null;
    try {
      s = FS.open(path, 'r');
      var b = new Uint8Array(4096), n = FS.read(s, b, 0, 4096, 0);
      return header(b.subarray(0, n));
    } catch (e) { return null; }
    finally { if (s) { try { FS.close(s); } catch (e) { /* closed */ } } }
  }

  function there(p) { try { FS.stat(p); return true; } catch (e) { return false; } }

  // In the game's folder, and in the folders that its menus make there ("net")
  function scan() {
    var out = [];
    var look = function (dir) {
      FS.readdir(dir ? home + '/' + dir : home).forEach(function (n) {
        var p = (dir ? home + '/' + dir : home) + '/' + n, m = FILE.exec(n), st;
        if (n === '.' || n === '..') { return; }
        try { st = FS.stat(p); } catch (e) { return; }
        if (FS.isDir(st.mode)) { if (!dir && DIR.test(n)) { look(n); } return; }
        var h = m && readHead(p);
        if (h) { out.push({ value: (dir ? dir + '/' : '') + m[1], slot: +m[1], dir: dir, path: p, date: +st.mtime, size: st.size, name: h.name, map: h.map, wad: h.wad, time: h.time }); }
      });
    };
    if (!there(home)) { return out; }        // the game has not run here yet
    try { look(''); } catch (e) { console.warn('the saved games:', e); }
    return out.sort(function (a, b) { return b.date - a.date; });
  }

  function label(s) { return s.map + ' - ' + (s.name || 'no name') + (s.time ? ' (' + s.time + ' into the level)' : ''); }

  function render() {
    var ol = $('savelist'), sel = $('hostsave'), keep = sel.value;
    ol.textContent = '';
    while (sel.options.length > 1) { sel.remove(1); }
    list.forEach(function (s) {
      var li = document.createElement('li'), t = document.createElement('span'), b = document.createElement('button');
      t.className = 'savename';
      t.textContent = label(s) + ', slot ' + s.slot + (s.dir ? ' in ' + s.dir : '') + (s.wad ? ', ' + s.wad : '');
      b.type = 'button'; b.className = 'secondary pwbtn'; b.textContent = 'Download';
      b.setAttribute('aria-label', 'Download ' + label(s));
      b.addEventListener('click', function () { download(s); });
      li.appendChild(t); li.appendChild(b); ol.appendChild(li);
      var o = document.createElement('option');
      o.value = s.value; o.textContent = label(s);
      sel.appendChild(o);
    });
    if (list.some(function (s) { return s.value === keep; })) { sel.value = keep; }
    $('savecount').textContent = list.length ? '(' + list.length + ')' : '';
    $('hostsavewrap').hidden = !list.length;
    window.dlSaves = list;
    if (onChange) { onChange(); }
  }

  function say(text, bad) { var e = $('savemsg'); e.textContent = text; e.className = bad ? 'pwmsg bad' : 'pwmsg ok'; }

  function download(s) {
    var bytes;
    try { bytes = FS.readFile(s.path); } catch (e) { refresh(); say('That saved game is not there any more.', true); return; }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    a.download = ('doom-' + s.map + '-' + (s.name || 'save')).replace(/[^A-Za-z0-9_-]+/g, '-') + '.dsg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
  }

  // Into the first slot of the main folder that is free. 97 to 99 are the game's own (autosave).
  function add(file) {
    if (file.size > MAX_BYTES) { say(file.name + ' is not a Doom Legacy saved game.', true); return Promise.resolve(false); }
    return file.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf), h = header(bytes), slot = -1;
      if (!h) { say(file.name + ' is not a Doom Legacy saved game.', true); return false; }
      for (var i = 0; i < 97 && slot < 0; i++) { if (!there(home + '/doomsav' + i + '.dsg')) { slot = i; } }
      if (slot < 0) { say('All the slots are taken.', true); return false; }
      if (!there(home)) { FS.mkdir(home, 448); }        // 0700, as the game makes it
      FS.writeFile(home + '/doomsav' + slot + '.dsg', bytes);
      refresh();
      return sync().then(function () { say('Added to slot ' + slot + ': ' + h.map + ' - ' + h.name + '.'); return true; },
        function () { say('Added to slot ' + slot + ', but this browser could not keep it: it is gone when the page closes.', true); return true; });
    });
  }

  function refresh() { if (FS) { list = scan(); render(); } }

  window.DlSaves = {
    init: function (o) {
      onChange = o.onChange;
      $('savepick').addEventListener('change', function () {
        var files = Array.prototype.slice.call(this.files);
        this.value = '';
        files.reduce(function (p, f) { return p.then(function () { return add(f); }); }, Promise.resolve())
          .catch(function (e) { say('Could not add it: ' + (e && e.message || e), true); });
      });
      $('hostsave').addEventListener('change', function () { if (onChange) { onChange(); } });
    },
    // the game keeps its files in .doomlegacy
    attach: function (fs, dir, syncNow) { FS = fs; home = dir + '/.doomlegacy'; sync = syncNow; },
    refresh: refresh,
    show: function (on) { if (on) { refresh(); } $('savesbox').hidden = !on; },
    get: function () { var v = $('hostsave').value; return list.filter(function (s) { return s.value === v; })[0] || null; },
    add: add,
    header: header
  };
})();

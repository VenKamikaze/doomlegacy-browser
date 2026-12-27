// SPDX-License-Identifier: GPL-2.0-or-later
//
// A high-resolution texture pack in the page (brief 11): a .pk3 or .zip that the player picks, kept in this browser, for the
// game's renderers. It is never sent to the other players of a room: what a pack looks like is no part of the game, and
// a pack's licence may not allow it (DHTP's does not).
//
//   DlHires.init(options)    options: onBusy(bool), test hooks { idb: 'off' }
//   DlHires.attach(FS, dir)  the game's file system is up: dir/hires.zip is the pack; the game looks for that name (src/r_hires.c)
//   DlHires.whenReady(), DlHires.settled(), DlHires.show(on), DlHires.add(file), DlHires.remove()
//
// A pack has hundreds of megabytes (DHTP: 270 MB), so it is never read as a whole. It stays a Blob, which the browser has on disk,
// and dir/hires.zip is a file without bytes of its own: a read of a part that is not here yet fails with EAGAIN and starts
// getting it, and the game asks again in its next frame. Only the zip's list of files, at its end, is there from the start.
(function () {
  'use strict';

  var DB_NAME = 'doomlegacy-hires';
  var FILE_NAME = 'hires.zip';
  var MAX_BYTES = 2147483647;                    // the game's offsets
  var MAX_PARTS = 24;                            // pictures on their way or waiting for the game
  var EAGAIN = 6;                                // Emscripten's number
  var PICTURE = /(^|\/)(hires|textures|flats)\/(.*\/)?[^\/]{1,8}\.(png|tga|pcx)$/i;

  var $ = function (id) { return document.getElementById(id); };
  var opts = { hooks: {} };
  var db = null;
  var pack = null;                               // { name, size, count, blob }
  var tail = null, tailAt = 0, sizes = {};       // the end of the file; where each picture starts -> how long it is
  var parts = [];                                // { at, end, bytes (null: on its way), time }
  var FS = null, dir = '/work';
  var chain = Promise.resolve();
  var busyCount = 0;
  var visible = true;
  var message = null;
  var stats = { reads: 0, waits: 0, bytes: 0 };

  function mb(n) { return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB'; }
  function describe(e) { return (e && (e.message || e.name)) ? (e.message || e.name) : String(e); }

  function setBusy(d) {
    busyCount += d;
    render();
    if (opts.onBusy) { opts.onBusy(busyCount > 0); }
  }

  // ---- The zip's list of files -------------------------------------------------------------------------------

  function bytesOf(blob, from, to) { return blob.slice(from, to).arrayBuffer().then(function (b) { return new Uint8Array(b); }); }

  // Resolves to { count, wads, tail, tailAt, sizes }; rejects with what is wrong with the file.
  function readList(blob) {
    if (blob.size < 22) { return Promise.reject(new Error('is not a zip file.')); }
    if (blob.size > MAX_BYTES) { return Promise.reject(new Error('is over 2 GB.')); }
    var from = Math.max(0, blob.size - 65557);
    return bytesOf(blob, from, blob.size).then(function (end) {
      var dv = new DataView(end.buffer), e = -1;
      for (var i = end.length - 22; i >= 0; i--) { if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; } }
      if (e < 0) { throw new Error('is not a zip file, or is cut short.'); }
      var n = dv.getUint16(e + 10, true), size = dv.getUint32(e + 12, true), at = dv.getUint32(e + 16, true);
      if (n === 0xffff || at === 0xffffffff) { throw new Error('is a zip64 file, which the game cannot read.'); }
      if (at + size > blob.size) { throw new Error('is damaged: its list of files lies past its end.'); }
      return (at < from ? bytesOf(blob, at, blob.size) : Promise.resolve(end)).then(function (t) {
        var tAt = blob.size - t.length, d = new DataView(t.buffer), p = at - tAt, res = { count: 0, wads: 0, tail: t, tailAt: tAt, sizes: {} };
        for (var k = 0; k < n; k++) {
          if (p + 46 > t.length || d.getUint32(p, true) !== 0x02014b50) { throw new Error('is damaged: its list of files is not in order.'); }
          var nlen = d.getUint16(p + 28, true), name = '';
          for (var c = 0; c < nlen; c++) { name += String.fromCharCode(t[p + 46 + c]); }
          if (PICTURE.test(name)) {
            res.count++;
            // the header before a picture's bytes has a name and an extra field of its own: a little more than needed
            res.sizes[d.getUint32(p + 42, true)] = 30 + nlen + 256 + d.getUint32(p + 20, true);
          }
          if (/\.wad$/i.test(name)) { res.wads++; }
          p += 46 + nlen + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
        }
        return res;
      });
    });
  }

  // ---- The file the game sees ----------------------------------------------------------------------------------

  function find(from, to) {
    if (tail && from >= tailAt) { return { at: tailAt, bytes: tail }; }
    for (var i = 0; i < parts.length; i++) { if (parts[i].at <= from && parts[i].end >= to) { return parts[i]; } }
    return null;
  }

  function get(from, to) {
    var now = performance.now();
    if (parts.length >= MAX_PARTS) {
      // what the game has not come back for: it went out of view
      parts = parts.filter(function (p) { return !p.bytes || now - p.time < 2000; });
      if (parts.length >= MAX_PARTS) { return; }
    }
    var blob = pack.blob, part = { at: from, end: Math.min(blob.size, Math.max(to, from + (sizes[from] || 0))), bytes: null, time: now };
    parts.push(part);
    bytesOf(blob, part.at, part.end).then(function (b) { part.bytes = b; part.time = performance.now(); stats.bytes += b.length; }, function (e) {
      console.warn('the texture pack cannot be read:', e);
      part.bytes = new Uint8Array(0);           // the game takes it for a damaged file
    });
  }

  function read(stream, buffer, offset, length, position) {
    if (!pack) { return 0; }
    var end = Math.min(position + length, pack.size);
    if (position >= end) { return 0; }
    stats.reads++;
    var p = find(position, end);
    if (!p) { get(position, end); }
    if (!p || !p.bytes) { stats.waits++; throw new FS.ErrnoError(EAGAIN); }
    var got = p.bytes.subarray(position - p.at, end - p.at);
    buffer.set(got, offset);
    // the picture was read to its end (its header is read first, by itself): it is not needed again
    if (p !== tail && length > 30 && p.bytes !== tail) { parts = parts.filter(function (q) { return q !== p; }); }
    return got.length;
  }

  function putFile() {
    if (!FS) { return; }
    try { FS.unlink(dir + '/' + FILE_NAME); } catch (e) { /* not there */ }
    if (!pack) { return; }
    var node = FS.createFile(dir, FILE_NAME, {}, true, false);
    node.usedBytes = pack.size;
    node.stream_ops = Object.assign({}, node.stream_ops, { read: read, write: function () { throw new FS.ErrnoError(2); }, mmap: undefined });
  }

  // ---- IndexedDB ------------------------------------------------------------------------------------------------

  function openDb() {
    if (opts.hooks.idb === 'off' || !window.indexedDB) { return Promise.resolve(null); }
    return new Promise(function (resolve) {
      var req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = function () { req.result.createObjectStore('pack'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = req.onblocked = function () { resolve(null); };
    });
  }
  function store(mode, fn) {
    if (!db) { return Promise.reject(new Error('it does not let the page store anything')); }
    return new Promise(function (resolve, reject) {
      var t = db.transaction(['pack'], mode), r = fn(t.objectStore('pack'));
      t.oncomplete = function () { resolve(r.result); };
      t.onerror = t.onabort = function () { reject(t.error || new Error('storage full?')); };
    });
  }

  // ---- The page -------------------------------------------------------------------------------------------------

  function use(name, blob, list) {
    pack = { name: name, size: blob.size, count: list.count, blob: blob };
    tail = list.tail; tailAt = list.tailAt; sizes = list.sizes; parts = [];
    putFile();
  }

  function add(file) {
    setBusy(1);
    message = null;
    chain = chain.then(function () {
      return readList(file).then(function (list) {
        if (!list.count) {
          throw new Error(list.wads ? 'has .wad files in it, and no textures: add it under "PWADs" above.'
            : 'has no textures for the game in it (PNG, TGA or PCX files in a folder hires, textures or flats). If it holds another archive, unpack that one first.');
        }
        use(file.name, file, list);
        message = { kind: 'ok', text: 'Added ' + file.name + ' (' + list.count + ' pictures).' };
        return store('readwrite', function (s) { return s.put({ name: file.name, blob: file }, 'pack'); }).then(function () {
          return store('readonly', function (s) { return s.get('pack'); });
        }).then(function (r) { if (r && r.blob && r.blob.size === file.size) { pack.blob = r.blob; } }, function (e) {
          message = { kind: 'bad', text: file.name + ' is used for this visit only: this browser would not keep it (' + describe(e) + ').' };
        });
      });
    }).catch(function (e) { message = { kind: 'bad', text: file.name + ' ' + describe(e) }; }).then(function () { setBusy(-1); });
    return chain;
  }

  function remove() {
    setBusy(1);
    chain = chain.then(function () {
      if (pack) { message = { kind: 'note', text: 'Removed ' + pack.name + '.' }; }
      pack = null; tail = null; parts = []; sizes = {};
      putFile();
      return store('readwrite', function (s) { return s.delete('pack'); });
    }).catch(function () { /* nothing was stored */ }).then(function () { setBusy(-1); });
    return chain;
  }

  function render() {
    var box = $('hiresbox');
    if (!box) { return; }
    box.hidden = !visible;
    $('hiresname').textContent = pack ? '(' + pack.name + ', ' + mb(pack.size) + ')' : '';
    $('hiresremove').hidden = !pack;
    $('hiresremove').disabled = busyCount > 0;
    var m = $('hiresmsg');
    m.className = 'pwmsg ' + (message ? message.kind : 'note');
    m.textContent = busyCount > 0 ? 'Looking at the file...' : message ? message.text : '';
    window.dlHires = { name: pack ? pack.name : null, size: pack ? pack.size : 0, count: pack ? pack.count : 0, busy: busyCount > 0, message: message, stats: stats,
                       parts: parts.length, stored: !!db };
  }

  window.DlHires = {
    init: function (o) {
      opts = Object.assign(opts, o || {});
      opts.hooks = opts.hooks || {};
      if ($('hirespick')) {
        $('hirespick').addEventListener('change', function () {
          var f = this.files && this.files[0];
          if (f) { add(f); }
          this.value = '';
        });
        $('hiresremove').addEventListener('click', function () { remove(); });
      }
      busyCount++;
      chain = openDb().then(function (d) {
        db = d;
        return db ? store('readonly', function (s) { return s.get('pack'); }) : null;
      }).then(function (r) {
        if (!r || !r.blob) { return; }
        return readList(r.blob).then(function (list) { use(r.name, r.blob, list); });
      }).catch(function (e) {
        console.warn('texture pack store:', e);
        message = { kind: 'bad', text: 'The texture pack that was kept here cannot be read any more: add it again.' };
      }).then(function () { busyCount--; render(); });
      render();
    },
    attach: function (fs, d) { FS = fs; dir = d || '/work'; putFile(); },
    whenReady: function () { return chain; },
    settled: function () { return busyCount === 0; },
    show: function (on) { visible = !!on; render(); },
    add: add, remove: remove, readList: readList
  };
})();

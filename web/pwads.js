// SPDX-License-Identifier: GPL-2.0-or-later
//
// PWADs in the page (brief 07): adding them (.wad files, a .zip unpacked here, or a .pk3 made into a PWAD by the game's own code,
// src/w_pk3.c, brief 12: from then on it is a PWAD like any other), checking them, keeping them in
// IndexedDB, handing them to the game as -file, and the file store the game's own file transfer uses when it joins a
// room (a file the host lists that this browser already has is not downloaded again; a file downloaded is kept).
//
//   DlPwads.init(options)    options: getIwadName() (the IWAD's file name in /work), getModule() (the game's), test hooks { idb: 'off' }
//   DlPwads.attach(FS, dir)  the game's file system is up: put the kept files in dir ("/work")
//   DlPwads.args(joining)    the game's arguments: -file and the list, in order; none when joining (the host's list is used)
//   DlPwads.inspect(bytes, sha256) -> { ok, error, ... }, DlPwads.md5(bytes), DlPwads.unzip(bytes) (tests use them)
//
// The page keeps two things in its own IndexedDB database, "doomlegacy-pwads":
//   store "index"  one record per file: { md5, name, size, used (ms, last use), listed }
//   store "data"   the bytes of each file (an ArrayBuffer), by md5 (a 32-digit lower-case hex string)
//   store "meta"   { key: 'list', value: [ { md5, name }, ... ] }: the person's list, in load order
// Files in the list stay; files the game downloaded for a room are kept as a cache and the oldest are dropped when the
// store goes over CACHE_BYTES. A file is found by its MD5 because that is what the game's file list carries (d_netfil.c).
//
// Limits, and why: one game's PWADs come to at most LIMIT_BYTES (64 MB) and MAX_FILES files. Each file lives in the game's
// memory file system (the wasm heap) once it is loaded, and again in the page while it is read, checked or stored; 64 MB
// leaves room in a heap that starts at 128 MB and grows, on a phone too. The game applies the same limit to what a host
// lists (src/d_netfil.c WEB_PWAD_LIMIT): a host's pack that is bigger is refused with the size in the message.
(function () {
  'use strict';

  var DB_NAME = 'doomlegacy-pwads';
  var LIMIT_BYTES = 64 * 1048576;       // src/d_netfil.c WEB_PWAD_LIMIT
  var MAX_FILES = 16;                   // the game has room for 32 files (MAX_WADFILES), the IWAD and legacy.wad among them
  var CACHE_BYTES = 256 * 1048576;      // the store in all, listed files included: the oldest unlisted ones go first
  var MAX_NAME = 60;                    // src/d_netfil.c web_name_ok
  var NAME_OK = /^[A-Za-z0-9_+()-][A-Za-z0-9._+() -]*\.wad$/i;

  var KNOWN = window.DL_IWADS || [];
  var ENGINE_NAMES = window.DL_ENGINE_NAMES || [];
  var $ = function (id) { return document.getElementById(id); };

  var opts = { getIwadName: function () { return ''; }, hooks: {} };
  var db = null;                         // null: no IndexedDB (nothing is kept)
  var memData = {};                      // md5 -> Uint8Array, when there is no IndexedDB
  var memIndex = {};
  var list = [];                         // [{ md5, name, size }]
  var FS = null, dir = '/work';
  var stagedOnce = null;                 // Promise: the kept files are in the game's file system
  var staged = false;                    // the kept files are in the game's file system
  var busyCount = 0;
  var busyWaiters = [];
  var messages = [];
  var visible = true;
  var roomFiles = [];                    // the room's PWADs, from the game
  var storeNote = '';

  function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }
  function describe(e) { return (e && (e.message || e.name)) ? (e.message || e.name) : String(e); }

  // ---- MD5 ---------------------------------------------------------------------------------------------------
  // The game's file list carries each file's MD5 (src/md5.c); a file is found by it.
  var S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
           4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  var T = new Int32Array(64);
  for (var ti = 0; ti < 64; ti++) { T[ti] = Math.floor(Math.abs(Math.sin(ti + 1)) * 4294967296) | 0; }
  function md5(bytes) {
    var n = bytes.length;
    var a0 = 0x67452301 | 0, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476 | 0;
    var full = n - (n % 64);
    var tail = new Uint8Array(n - full + 9 <= 64 ? 64 : 128);
    tail.set(bytes.subarray(full));
    tail[n - full] = 0x80;
    var bitsLo = (n << 3) >>> 0, bitsHi = Math.floor(n / 536870912) >>> 0;
    var te = tail.length;
    tail[te - 8] = bitsLo & 255; tail[te - 7] = (bitsLo >>> 8) & 255; tail[te - 6] = (bitsLo >>> 16) & 255; tail[te - 5] = (bitsLo >>> 24) & 255;
    tail[te - 4] = bitsHi & 255; tail[te - 3] = (bitsHi >>> 8) & 255; tail[te - 2] = (bitsHi >>> 16) & 255; tail[te - 1] = (bitsHi >>> 24) & 255;
    var M = new Int32Array(16);
    function block(buf, off) {
      var i, a = a0, b = b0, c = c0, d = d0, f, g, t;
      for (i = 0; i < 16; i++, off += 4) { M[i] = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24); }
      for (i = 0; i < 64; i++) {
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
        else { f = c ^ (b | ~d); g = (7 * i) & 15; }
        t = d; d = c; c = b;
        f = (f + a + T[i] + M[g]) | 0;
        b = (b + ((f << S[i]) | (f >>> (32 - S[i])))) | 0;
        a = t;
      }
      a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
    }
    for (var i = 0; i < full; i += 64) { block(bytes, i); }
    for (i = 0; i < te; i += 64) { block(tail, i); }
    var out = '';
    [a0, b0, c0, d0].forEach(function (w) {
      for (var k = 0; k < 4; k++) { out += ('0' + ((w >>> (8 * k)) & 255).toString(16)).slice(-2); }
    });
    return out;
  }

  var CRC = (function () {
    var t = new Int32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) { c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); } t[n] = c; }
    return t;
  })();
  function crc32(bytes) {
    var c = -1;
    for (var i = 0; i < bytes.length; i++) { c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); }
    return (c ^ -1) >>> 0;
  }

  // ---- What a PWAD is ----------------------------------------------------------------------------------------

  function ascii(bytes, at, len) { var s = ''; for (var i = 0; i < len; i++) { s += String.fromCharCode(bytes[at + i]); } return s; }

  // The file's own bytes decide, not its name: a PWAD starts with "PWAD" and has its lump directory inside the file.
  // sha256: the file's SHA-256 (hex), checked against the IWADs this page knows, whatever the file is called.
  function inspect(bytes, sha256) {
    var size = bytes.length;
    if (sha256) {
      for (var k = 0; k < KNOWN.length; k++) {
        if (KNOWN[k].sha256 === sha256) {
          return { ok: false, kind: 'knowniwad', error: 'is the game\'s own data (' + KNOWN[k].game + '), not a PWAD, whatever it is called. ' +
            'IWADs are never added here and never sent to other players; use "Use your own copy..." for game data.' };
        }
      }
    }
    if (size < 12) { return { ok: false, kind: 'short', error: 'is too short to be a WAD file (' + size + ' bytes).' }; }
    var magic = ascii(bytes, 0, 4);
    if (magic === 'IWAD') {
      return { ok: false, kind: 'iwad', error: 'is an IWAD: it starts with "IWAD", so it is a game\'s own data, not a PWAD. ' +
        'IWADs are never added here and never sent to other players; use "Use your own copy..." for game data.' };
    }
    if (magic !== 'PWAD') { return { ok: false, kind: 'notwad', error: 'is not a WAD file: it does not start with PWAD.' }; }
    var dv = new DataView(bytes.buffer, bytes.byteOffset, size);
    var n = dv.getInt32(4, true), at = dv.getInt32(8, true);
    if (n < 0 || n > 1000000 || at < 12) { return { ok: false, kind: 'directory', error: 'is damaged: its header gives ' + n + ' lumps at byte ' + at + '.' }; }
    if (at + 16 * n > size) {
      return { ok: false, kind: 'truncated', error: 'is cut short: its list of ' + n + ' lumps should be at byte ' + at + ' to ' + (at + 16 * n) +
        ', past the end of the file (' + size + ' bytes). Download it again.' };
    }
    if (n === 0) { return { ok: false, kind: 'empty', error: 'has no lumps in it.' }; }
    var maps = [];
    for (var i = 0; i < n; i++) {
      var e = at + 16 * i;
      var pos = dv.getInt32(e, true), len = dv.getInt32(e + 4, true);
      if (pos < 0 || len < 0 || pos + len > size) {
        return { ok: false, kind: 'lump', error: 'is damaged: lump ' + (i + 1) + ' (' + lumpName(bytes, e + 8) + ') lies outside the file.' };
      }
      var nm = lumpName(bytes, e + 8);
      if (/^E\dM\d$/.test(nm) || /^MAP\d\d$/.test(nm)) { maps.push(nm); }
    }
    return { ok: true, lumps: n, maps: maps };
  }
  function lumpName(bytes, at) {
    var s = '';
    for (var k = 0; k < 8; k++) { var c = bytes[at + k]; if (!c) { break; } s += (c >= 32 && c < 127) ? String.fromCharCode(c) : '?'; }
    return s;
  }

  // A file name the game and the room can use: the file's own name without folders, plain characters, ending in .wad, and not
  // a name the game takes for game data or for its own legacy.wad. Returns { name, changed }.
  function cleanName(raw) {
    var base = String(raw).split(/[\\/]/).pop().replace(/[^A-Za-z0-9._+() -]/g, '_').replace(/^[. ]+/, '');
    if (!/\.wad$/i.test(base)) { base += '.wad'; }
    var stem = base.slice(0, -4);
    if (base.length > MAX_NAME) { stem = stem.slice(0, MAX_NAME - 4); base = stem + '.wad'; }
    var low = base.toLowerCase();
    var iw = (opts.getIwadName() || '').toLowerCase();
    if (low === 'legacy.wad' || low === iw || ENGINE_NAMES.indexOf(low) >= 0) { base = 'pwad-' + base; }
    if (!NAME_OK.test(base)) { base = 'pwad-' + base.replace(/^[^A-Za-z0-9]+/, ''); }
    return { name: base, changed: base !== String(raw).split(/[\\/]/).pop() };
  }

  // ---- A zip -------------------------------------------------------------------------------------------------
  // The .wad and .pk3 files in it, in the zip's order. Folders are ignored (a .wad in a folder is taken, by its own name); every other file
  // is ignored with a note. No libzip in the browser build: the central directory is read here and each file inflated with the
  // browser's own DecompressionStream('deflate-raw'). Not supported: zip64, encryption, any method but stored and deflate.
  function u16(dv, o) { return dv.getUint16(o, true); }
  function u32(dv, o) { return dv.getUint32(o, true); }

  function zipEntries(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    var n = bytes.length, eocd = -1;
    for (var i = n - 22; i >= Math.max(0, n - 22 - 65535); i--) {
      if (u32(dv, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) { throw new Error('is not a zip file (no end-of-archive record), or is cut short.'); }
    var count = u16(dv, eocd + 10), cdSize = u32(dv, eocd + 12), cdOff = u32(dv, eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) { throw new Error('is a zip64 file, which this page cannot unpack.'); }
    if (cdOff + cdSize > n) { throw new Error('is cut short: the zip\'s list of files lies past the end of the file.'); }
    var out = [], p = cdOff;
    for (var k = 0; k < count; k++) {
      if (p + 46 > n || u32(dv, p) !== 0x02014b50) { throw new Error('is damaged: the zip\'s list of files is not in order.'); }
      var flags = u16(dv, p + 8), method = u16(dv, p + 10), crc = u32(dv, p + 16), csize = u32(dv, p + 20), usize = u32(dv, p + 24);
      var nlen = u16(dv, p + 28), elen = u16(dv, p + 30), clen = u16(dv, p + 32), lho = u32(dv, p + 42);
      if (p + 46 + nlen > n) { throw new Error('is damaged: the zip\'s list of files is cut short.'); }
      var name = (flags & 0x800) ? new TextDecoder('utf-8').decode(bytes.subarray(p + 46, p + 46 + nlen)) : ascii(bytes, p + 46, nlen);
      out.push({ name: name, flags: flags, method: method, crc: crc, csize: csize, usize: usize, lho: lho });
      p += 46 + nlen + elen + clen;
    }
    return out;
  }

  function inflateRaw(data, expected) {
    if (typeof DecompressionStream !== 'function') { return Promise.reject(new Error('This browser cannot unpack zip files (no DecompressionStream): add the .wad files themselves.')); }
    var rs = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    var reader = rs.getReader();
    var chunks = [], got = 0;
    return (function pump() {
      return reader.read().then(function (r) {
        if (r.done) { return; }
        got += r.value.length;
        if (got > expected) { reader.cancel(); throw new Error('is damaged: a file in it is longer than the zip says.'); }
        chunks.push(r.value);
        return pump();
      });
    })().then(function () {
      var out = new Uint8Array(got), at = 0;
      chunks.forEach(function (c) { out.set(c, at); at += c.length; });
      return out;
    });
  }

  // Resolves to { wads: [{ name, bytes }], notes: [text], problems: [text] }
  // budget: the bytes the unpacked files may come to in all (the limit less what the list holds); counted as they are unpacked
  function unzip(bytes, zipName, budget) {
    var res = { wads: [], notes: [], problems: [] };
    var left = (budget === undefined) ? LIMIT_BYTES : budget;
    var seenAt = {};
    var entries;
    try { entries = zipEntries(bytes); } catch (e) { return Promise.reject(e); }
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    var ignored = [];
    var chain = Promise.resolve();
    entries.forEach(function (en) {
      var leaf = en.name.split('/').pop();
      if (/\/$/.test(en.name) || !leaf) { return; }                                  // a folder
      if (/^__MACOSX\//.test(en.name) || /^\._/.test(leaf)) { return; }               // a Mac's resource forks
      if (!/\.(wad|pk3)$/i.test(leaf)) { ignored.push(en.name); return; }
      chain = chain.then(function () {
        if (en.flags & 1) { res.problems.push(en.name + ' in ' + zipName + ' is encrypted: it cannot be unpacked.'); return; }
        if (en.method !== 0 && en.method !== 8) { res.problems.push(en.name + ' in ' + zipName + ' uses a zip method this page cannot unpack (' + en.method + ').'); return; }
        if (en.usize > LIMIT_BYTES) { res.problems.push(en.name + ' in ' + zipName + ' is ' + mb(en.usize) + ' unpacked, more than this page takes (' + mb(LIMIT_BYTES) + ' in all).'); return; }
        if (seenAt[en.lho]) { res.problems.push(en.name + ' in ' + zipName + ' points at the same data as ' + seenAt[en.lho] + ': it is not unpacked again.'); return; }
        seenAt[en.lho] = en.name;
        if (en.usize > left) { res.problems.push(en.name + ' in ' + zipName + ' (' + mb(en.usize) + ') is not unpacked: with what came before it would pass the ' + mb(LIMIT_BYTES) + ' this page takes of PWADs.'); return; }
        var p = en.lho;
        if (p + 30 > bytes.length || u32(dv, p) !== 0x04034b50) { res.problems.push(en.name + ' in ' + zipName + ' is damaged: its place in the zip is wrong.'); return; }
        var start = p + 30 + u16(dv, p + 26) + u16(dv, p + 28);
        if (start + en.csize > bytes.length) { res.problems.push(en.name + ' in ' + zipName + ' is cut short.'); return; }
        var raw = bytes.subarray(start, start + en.csize);
        var got = en.method === 0 ? Promise.resolve(new Uint8Array(raw)) : inflateRaw(raw, en.usize);
        return got.then(function (out) {
          if (out.length !== en.usize || crc32(out) !== en.crc) { res.problems.push(en.name + ' in ' + zipName + ' is damaged (its checksum is wrong).'); return; }
          left -= out.length;
          res.wads.push({ name: leaf, bytes: out, path: en.name });
        }, function (e) { res.problems.push(en.name + ' in ' + zipName + ': ' + describe(e)); });
      });
    });
    return chain.then(function () {
      if (ignored.length) {
        res.notes.push(zipName + ': ' + ignored.length + ' other file' + (ignored.length === 1 ? '' : 's') + ' in it ' + (ignored.length === 1 ? 'was' : 'were') +
          ' not used (' + ignored.slice(0, 4).join(', ') + (ignored.length > 4 ? ', ...' : '') + '): only .wad and .pk3 files are. A DEHACKED patch is used when it is a DEHACKED lump inside a PWAD.');
      }
      var folders = res.wads.filter(function (w) { return w.path.indexOf('/') >= 0; }).length;
      if (folders) { res.notes.push(zipName + ': ' + folders + (res.wads.some(function (w) { return /\.pk3$/i.test(w.name); }) ? ' file' : ' .wad file') + (folders === 1 ? ' is' : 's are') + ' in folders; they are taken by their own names, folders ignored.'); }
      if (!res.wads.length && !res.problems.length) { res.problems.push(zipName + ' has no .wad or .pk3 files in it.'); }
      return res;
    });
  }

  // ---- IndexedDB ---------------------------------------------------------------------------------------------

  function openDb() {
    if (opts.hooks.idb === 'off' || !window.indexedDB) { return Promise.resolve(null); }
    return new Promise(function (resolve) {
      var req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { resolve(null); return; }
      req.onupgradeneeded = function () {
        var d = req.result;
        d.createObjectStore('index', { keyPath: 'md5' });
        d.createObjectStore('data');
        d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
      req.onblocked = function () { resolve(null); };
    });
  }
  function tx(stores, mode, fn) {
    return new Promise(function (resolve, reject) {
      var t;
      try { t = db.transaction(stores, mode); } catch (e) { reject(e); return; }
      var result;
      t.oncomplete = function () { resolve(result); };
      t.onerror = function () { reject(t.error); };
      t.onabort = function () { reject(t.error || new Error('aborted')); };
      result = fn(t);
    });
  }
  function reqResult(r) { return new Promise(function (resolve, reject) { r.onsuccess = function () { resolve(r.result); }; r.onerror = function () { reject(r.error); }; }); }

  function getIndex(md5hex) {
    if (!db) { return Promise.resolve(memIndex[md5hex] || null); }
    return tx(['index'], 'readonly', function (t) { return reqResult(t.objectStore('index').get(md5hex)); }).then(function (p) { return p; });
  }
  function allIndex() {
    if (!db) { return Promise.resolve(Object.keys(memIndex).map(function (k) { return memIndex[k]; })); }
    return tx(['index'], 'readonly', function (t) { return reqResult(t.objectStore('index').getAll()); });
  }
  function getData(md5hex) {
    if (!db) { return Promise.resolve(memData[md5hex] || null); }
    return new Promise(function (resolve, reject) {
      var out = null;
      var t = db.transaction(['data'], 'readonly');
      var r = t.objectStore('data').get(md5hex);
      r.onsuccess = function () { out = r.result ? new Uint8Array(r.result) : null; };
      t.oncomplete = function () { resolve(out); };
      t.onerror = function () { reject(t.error); };
      t.onabort = function () { reject(t.error); };
    });
  }
  function putFile(rec, bytes) {
    if (!db) { memIndex[rec.md5] = rec; memData[rec.md5] = bytes; return Promise.resolve(); }
    return new Promise(function (resolve, reject) {
      var t = db.transaction(['index', 'data'], 'readwrite');
      t.objectStore('index').put(rec);
      t.objectStore('data').put(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), rec.md5);
      t.oncomplete = function () { resolve(); };
      t.onerror = function () { reject(t.error); };
      t.onabort = function () { reject(t.error || new Error('The browser would not store the file (storage full?)')); };
    });
  }
  function putIndex(rec) {
    if (!db) { memIndex[rec.md5] = rec; return Promise.resolve(); }
    return tx(['index'], 'readwrite', function (t) { t.objectStore('index').put(rec); });
  }
  function delFile(md5hex) {
    if (!db) { delete memIndex[md5hex]; delete memData[md5hex]; return Promise.resolve(); }
    return tx(['index', 'data'], 'readwrite', function (t) { t.objectStore('index').delete(md5hex); t.objectStore('data').delete(md5hex); });
  }
  function saveList() {
    var v = list.map(function (e) { return { md5: e.md5, name: e.name, size: e.size }; });
    window.dlPwadList = v.slice();
    if (!db) { return Promise.resolve(); }
    return tx(['meta'], 'readwrite', function (t) { t.objectStore('meta').put({ key: 'list', value: v }); });
  }
  function loadList() {
    if (!db) { return Promise.resolve([]); }
    return tx(['meta'], 'readonly', function (t) { return reqResult(t.objectStore('meta').get('list')); }).then(function (r) { return (r && r.value) || []; });
  }

  // Drops the oldest files that are not in the list until the store is under CACHE_BYTES.
  function trim() {
    return allIndex().then(function (all) {
      var total = 0;
      all.forEach(function (r) { total += r.size; });
      if (total <= CACHE_BYTES) { return; }
      var kept = {};
      list.forEach(function (e) { kept[e.md5] = true; });
      var old = all.filter(function (r) { return !kept[r.md5]; }).sort(function (a, b) { return a.used - b.used; });
      var chain = Promise.resolve();
      old.forEach(function (r) {
        if (total <= CACHE_BYTES) { return; }
        total -= r.size;
        chain = chain.then(function () { return delFile(r.md5); });
      });
      return chain;
    });
  }

  // ---- Busy ------------------------------------------------------------------------------------------------

  function setBusy(delta) {
    busyCount += delta;
    var ctl = $('pwadpick');
    if (ctl) { ctl.disabled = busyCount > 0; }
    if (busyCount === 0) { busyWaiters.splice(0).forEach(function (f) { f(); }); }
    if (opts.onBusy) { opts.onBusy(busyCount > 0); }
    render();
  }

  // ---- Messages --------------------------------------------------------------------------------------------

  function say(kind, text) { messages.push({ kind: kind, text: text }); }

  // ---- The list --------------------------------------------------------------------------------------------

  function totalSize() { var t = 0; list.forEach(function (e) { t += e.size; }); return t; }

  function stageFile(name, bytes) {
    if (!FS) { return; }
    try { FS.writeFile(dir + '/' + name, bytes); } catch (e) { console.warn('could not put ' + name + ' in the game\'s files:', e); }
  }
  function unstageFile(name) {
    if (!FS) { return; }
    try { FS.unlink(dir + '/' + name); } catch (e) { /* not there */ }
  }

  // One WAD's bytes, from a file the person picked or from a zip: checks it and puts it at the end of the list.
  function addWad(origName, bytes, from) {
    var label = from ? origName + ' (in ' + from + ')' : origName;
    return Promise.all([sha256(bytes), Promise.resolve(md5(bytes))]).then(function (h) {
      var insp = inspect(bytes, h[0]);
      if (!insp.ok) { say('bad', label + ' ' + insp.error); return false; }
      var dup = list.filter(function (e) { return e.md5 === h[1]; })[0];
      if (dup) { say('note', label + ' is already in the list (as ' + dup.name + ').'); return false; }
      var c = cleanName(origName);
      if (list.some(function (e) { return e.name.toLowerCase() === c.name.toLowerCase(); })) {
        say('bad', label + ': a different file named ' + c.name + ' is already in the list. Remove that one first, or rename this one.');
        return false;
      }
      if (list.length >= MAX_FILES) { say('bad', label + ' is not added: the list holds at most ' + MAX_FILES + ' files.'); return false; }
      if (totalSize() + bytes.length > LIMIT_BYTES) {
        say('bad', label + ' (' + mb(bytes.length) + ') is not added: the list would come to ' + mb(totalSize() + bytes.length) +
            ', and this page takes at most ' + mb(LIMIT_BYTES) + ' of PWADs (they are held in memory while the game runs).');
        return false;
      }
      var rec = { md5: h[1], name: c.name, size: bytes.length, used: Date.now(), listed: true };
      return putFile(rec, bytes).then(function () { return true; }, function (e) {
        storeNote = 'This browser would not keep the file ' + c.name + ' (' + describe(e) + '): it is used for this visit only.';
        memIndex[rec.md5] = rec; memData[rec.md5] = bytes;
        return true;
      }).then(function () {
        list.push({ md5: rec.md5, name: c.name, size: rec.size });
        stageFile(c.name, bytes);
        say('ok', 'Added ' + c.name + ' (' + mb(bytes.length) + ', ' + insp.lumps + ' lumps' + (insp.maps.length ? ', maps ' + insp.maps.slice(0, 6).join(', ') + (insp.maps.length > 6 ? ', ...' : '') : '') + ')' +
            (c.changed ? '; its name was changed from ' + origName + '.' : '.'));
        return true;
      });
    });
  }

  // ---- A .pk3 (brief 12) ---------------------------------------------------------------------------------------
  // The game's own code makes a PWAD of it (src/w_pk3.c), as the native game does when it loads one: with the game data's palette.
  // The PWAD is what is kept, loaded and sent to a room.

  // f(Module, path of the bytes in the game's file system), with the file there for as long as f runs. null: the game is not there yet.
  function withGame(bytes, f) {
    var M = opts.getModule ? opts.getModule() : null;
    if (!FS || !M || !M.ccall) { return null; }
    var at = dir + '/.pk3-in';
    FS.writeFile(at, bytes);
    try { return f(M, at); } finally { try { FS.unlink(at); } catch (e) { /* gone */ } }
  }
  function isPk3(bytes) { return !!withGame(bytes, function (M, at) { return M.ccall('dl_is_pk3', 'number', ['string'], [at]); }); }

  function addPk3(name, bytes, from) {
    var label = from ? name + ' (in ' + from + ')' : name;
    var iwad = opts.getIwadName();
    if (!FS || !iwad) { say('bad', label + ' is not added: choose the game data first, then add it again (its pictures are fitted to the game\'s colours).'); return Promise.resolve(false); }
    var out = dir + '/.pk3-out', wad = null, res;
    try {
      res = withGame(bytes, function (M, at) {
        return M.ccall('dl_pk3_to_wad', 'string', ['string', 'string', 'string'], [at, dir + '/' + iwad, out]);
      });
      if (res && res.charAt(0) === '+') { wad = new Uint8Array(FS.readFile(out)); }
    } catch (e) { res = '-could not be read: ' + describe(e); }
    try { FS.unlink(out); } catch (e) { /* not made */ }
    var lines = String(res || '-cannot be used').slice(1).split('\n').filter(Boolean);
    if (!wad) {
      lines.forEach(function (l, i) { say('bad', i ? l : label + ' ' + l + '.'); });
      return Promise.resolve(false);
    }
    return addWad(name, wad, from).then(function (ok) {
      if (ok) { lines.forEach(function (l) { say('note', name + ': ' + l + '.'); }); }
      return ok;
    });
  }

  function sha256(bytes) {
    return window.DlData ? DlData.sha256(bytes).then(function (r) { return r.hex; }) : Promise.resolve('');
  }

  function readFile(f) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(new Uint8Array(r.result)); };
      r.onerror = function () { reject(r.error); };
      r.readAsArrayBuffer(f);
    });
  }

  function addFiles(files) {
    var picked = Array.prototype.slice.call(files || []);
    if (!picked.length) { return Promise.resolve(); }
    messages = [];
    setBusy(1);
    var chain = Promise.resolve();
    picked.forEach(function (f) {
      chain = chain.then(function () {
        var low = f.name.toLowerCase();
        if (/\.(pk7|pke|7z|rar|ipk3|ipk7)$/.test(low)) { say('bad', f.name + ' is not supported: of archives, only .pk3 and .zip files work here.'); return; }
        if (/\.(deh|bex)$/.test(low)) { say('bad', f.name + ' is not supported as a file of its own: a DEHACKED patch works only when it is a DEHACKED lump inside a PWAD.'); return; }
        if (/\.lmp$/.test(low)) { say('bad', f.name + ' is a demo or a lump, not a PWAD: it is not used.'); return; }
        if (!/\.(wad|pk3|zip)$/.test(low)) { say('bad', f.name + ' is not a .wad, .pk3 or .zip file.'); return; }
        if (f.size > LIMIT_BYTES * (/\.(zip|pk3)$/.test(low) ? 2 : 1)) {
          say('bad', f.name + ' is ' + mb(f.size) + ', more than this page takes (' + mb(LIMIT_BYTES) + ' of PWADs in all).' +
              (/\.(zip|pk3)$/.test(low) ? ' If it is a texture pack, it goes under "High-resolution textures" below.' : ''));
          return;
        }
        return readFile(f).then(function (bytes) {
          if (/\.pk3$/.test(low) || (/\.zip$/.test(low) && isPk3(bytes))) { return addPk3(f.name, bytes, ''); }
          if (/\.zip$/.test(low)) {
            return unzip(bytes, f.name, Math.max(0, LIMIT_BYTES - totalSize())).then(function (z) {
              z.problems.forEach(function (p) { say('bad', p); });
              z.notes.forEach(function (p) { say('note', p); });
              var inner = Promise.resolve();
              z.wads.forEach(function (w) {
                inner = inner.then(function () { return (/\.pk3$/i.test(w.name) ? addPk3 : addWad)(w.name, w.bytes, f.name); });
              });
              return inner;
            }, function (e) { say('bad', f.name + ' ' + describe(e)); });
          }
          return addWad(f.name, bytes, '');
        }, function (e) { say('bad', f.name + ' could not be read: ' + describe(e)); });
      });
    });
    return chain.then(function () { return saveList(); }).then(function () { return trim(); }).catch(function (e) { say('bad', 'Something went wrong: ' + describe(e)); })
      .then(function () { setBusy(-1); });
  }

  // A change of the list is stored before the page counts it done (busy until then), so a reload right after it finds it.
  function stored(p) {
    setBusy(1);
    return p.then(function () { setBusy(-1); }, function (e) { console.warn('could not store the list:', e); setBusy(-1); });
  }
  function move(i, d) {
    var j = i + d;
    if (j < 0 || j >= list.length) { return; }
    var t = list[i]; list[i] = list[j]; list[j] = t;
    messages = [];
    render();
    stored(saveList());
  }
  function removeAt(i) {
    var e = list.splice(i, 1)[0];
    if (!e) { return Promise.resolve(); }
    unstageFile(e.name);
    messages = [];
    say('note', 'Removed ' + e.name + '.');
    render();
    return stored(saveList().then(function () { return getIndex(e.md5); }).then(function (r) {
      // it stays in the store as a downloaded file would, until the store needs the room
      if (r) { r.listed = false; return putIndex(r); }
    }));
  }
  function clearAll() {
    var all = list.splice(0, list.length);
    all.forEach(function (e) { unstageFile(e.name); });
    messages = [];
    if (all.length) { say('note', 'The list is empty.'); }
    render();
    return stored(saveList());
  }

  // ---- The page ----------------------------------------------------------------------------------------------

  function render() {
    var ol = $('pwadlist');
    if (!ol) { return; }
    while (ol.firstChild) { ol.removeChild(ol.firstChild); }
    list.forEach(function (e, i) {
      var li = document.createElement('li');
      li.setAttribute('data-name', e.name);
      var nm = document.createElement('span'); nm.className = 'pwname'; nm.textContent = e.name;
      var sz = document.createElement('span'); sz.className = 'pwsize'; sz.textContent = ' ' + mb(e.size) + ' ';
      li.appendChild(nm); li.appendChild(sz);
      [['Up', 'up', function () { move(i, -1); }, i === 0], ['Down', 'down', function () { move(i, 1); }, i === list.length - 1],
       ['Remove', 'remove', function () { removeAt(i); }, false]].forEach(function (b) {
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'secondary pwbtn ' + b[1]; btn.textContent = b[0]; btn.disabled = b[3] || busyCount > 0;
        btn.setAttribute('aria-label', b[0] + ' ' + e.name);
        btn.addEventListener('click', b[2]);
        li.appendChild(btn);
      });
      ol.appendChild(li);
    });
    var cnt = $('pwadcount');
    if (cnt) { cnt.textContent = list.length ? '(' + list.length + ', ' + mb(totalSize()) + ')' : ''; }
    var clr = $('pwadclear');
    if (clr) { clr.disabled = !list.length || busyCount > 0; }
    var msg = $('pwadmsg');
    if (msg) {
      while (msg.firstChild) { msg.removeChild(msg.firstChild); }
      var lines = messages.slice();
      if (busyCount > 0) { lines.push({ kind: 'note', text: 'Checking the files...' }); }
      if (storeNote) { lines.push({ kind: 'bad', text: storeNote }); }
      lines.forEach(function (m) {
        var p = document.createElement('div'); p.className = 'pwmsg ' + m.kind; p.textContent = m.text; msg.appendChild(p);
      });
    }
    window.dlPwads = { list: list.map(function (e) { return { name: e.name, size: e.size, md5: e.md5 }; }), messages: messages.slice(), busy: busyCount > 0,
                       total: totalSize(), db: !!db, storeNote: storeNote };
    var box = $('pwadbox');
    if (box) { box.hidden = !visible; }
    if (opts.onChange) { opts.onChange(list.slice()); }
  }

  function bind() {
    var pick = $('pwadpick');
    if (!pick) { return; }
    pick.addEventListener('change', function () {
      var files = pick.files ? Array.prototype.slice.call(pick.files) : [];
      pick.value = '';
      addFiles(files);
    });
    $('pwadclear').addEventListener('click', function () { clearAll(); });
  }

  // ---- The room's files, and the download -------------------------------------------------------------------------

  function roomFilesText(text) {
    roomFiles = String(text || '').split('\n').filter(Boolean).map(function (l) {
      var f = l.split('\t');
      return { name: f[0], size: +f[1] || 0, md5: f[2] || '' };
    });
    window.dlRoomFiles = roomFiles.slice();
    var p = $('roompwads');
    if (!p) { return; }
    if (!roomFiles.length) { p.hidden = true; p.textContent = ''; return; }
    p.hidden = false;
    p.textContent = 'PWADs of this room, in load order: ' + roomFiles.map(function (f, i) { return (i + 1) + '. ' + f.name + ' (' + mb(f.size) + ')'; }).join(', ');
  }

  var dl = { t: 0, lastShow: 0, lastBytes: 0, lastT: 0, rate: 0 };
  function progress(index, count, name, size, got) {
    var box = $('pwadget');
    if (!box) { return; }
    if (!count) { box.hidden = true; dl.lastBytes = 0; return; }
    var now = performance.now();
    if (now - dl.lastShow < 100 && got !== size) { return; }
    if (window.dlPwadLog) { window.dlPwadLog.push([Math.round(now), index, count, name, size, got]); }
    if (dl.lastT && now - dl.lastT >= 500) {
      var r = (got - dl.lastBytes) * 1000 / (now - dl.lastT);
      dl.rate = r > 0 ? r : dl.rate; dl.lastBytes = got; dl.lastT = now;
    } else if (!dl.lastT) { dl.lastT = now; dl.lastBytes = got; }
    dl.lastShow = now;
    box.hidden = false;
    var bar = $('pwadprog');
    bar.max = 100; bar.value = size ? 100 * got / size : 0;
    var rate = dl.rate > 0 ? ', ' + (dl.rate / 1024).toFixed(0) + ' KB/s' : '';
    $('pwadgettext').textContent = 'Getting the host\'s PWADs: ' + name + (count > 1 ? ' (' + index + ' of ' + count + ')' : '') + ', ' + mb(got) + ' of ' + mb(size) +
      (size ? ' (' + Math.floor(100 * got / size) + '%)' : '') + rate;
  }

  // The game asks for a file the host lists: here when the store has it (by MD5), put as DOWNLOAD/NAME.
  function fetchForGame(name, md5hex, size) {
    return getIndex(md5hex).then(function (r) {
      if (!r || r.size !== size) { return false; }
      return getData(md5hex).then(function (bytes) {
        if (!bytes || bytes.length !== size) { return false; }
        try { FS.mkdir(dir + '/DOWNLOAD'); } catch (e) { /* there */ }
        FS.writeFile(dir + '/DOWNLOAD/' + name, bytes);
        r.used = Date.now();
        if (window.dlPwadLog) { window.dlPwadFetched = (window.dlPwadFetched || []).concat([md5hex]); }    // (test pages only: dlPwadLog)
        return putIndex(r).then(function () { return true; });
      });
    }).catch(function (e) { console.warn('the file store failed:', e); return false; });
  }

  // The game holds a file it checked (its MD5 is the host's): keep it for the next join.
  var hosts = false;            // the running game has loaded files of a host, and cannot put them away (bugs.md L127)
  function keepForLater(path, name, md5hex, size) {
    hosts = true;
    var p = getIndex(md5hex).then(function (r) {
      if (r) { r.used = Date.now(); return putIndex(r); }
      var bytes;
      try { bytes = FS.readFile(path); } catch (e) { return; }
      return putFile({ md5: md5hex, name: name, size: size, used: Date.now(), listed: false }, new Uint8Array(bytes))
        .then(function () { return trim(); });
    }).catch(function (e) { console.warn('could not keep ' + name + ' for later:', e); });
    if (window.dlPwadLog) { window.dlPwadKept = (window.dlPwadKept || []).concat([md5hex]); }
    return p;
  }

  // ---- The public side ------------------------------------------------------------------------------------

  window.DlPwads = {
    LIMIT_BYTES: LIMIT_BYTES, MAX_FILES: MAX_FILES, CACHE_BYTES: CACHE_BYTES,
    inspect: inspect, md5: md5, crc32: crc32, unzip: unzip, cleanName: cleanName,
    init: function (o) {
      opts = Object.assign(opts, o || {});
      opts.hooks = opts.hooks || {};
      bind();
      render();
      stagedOnce = openDb().then(function (d) {
        db = d;
        return loadList();
      }).then(function (saved) {
        // the list as it was kept; a name that no longer has its bytes is dropped
        return Promise.all(saved.map(function (e) { return getIndex(e.md5); })).then(function (idx) {
          list = saved.filter(function (e, i) { return idx[i]; }).map(function (e) { return { md5: e.md5, name: e.name, size: e.size }; });
          if (list.length !== saved.length) { say('note', 'A file that was in the list is no longer in this browser\'s storage: it was dropped.'); }
          window.dlPwadList = list.slice();
          render();
        });
      }).catch(function (e) { console.warn('PWAD store:', e); render(); });
      return stagedOnce;
    },
    // The game's file system is up: the kept files go in dir (the game's working directory); resolves when they are there.
    attach: function (fs, d) {
      FS = fs; dir = d || '/work';
      var ready = stagedOnce || Promise.resolve();
      stagedOnce = ready.then(function () {
        var chain = Promise.resolve();
        list.slice().forEach(function (e) {
          chain = chain.then(function () {
            return getData(e.md5).then(function (bytes) { if (bytes) { stageFile(e.name, bytes); } });
          });
        });
        return chain;
      }).then(function () { staged = true; render(); });
      Module_hooks();
      return stagedOnce;
    },
    // Resolves when nothing is being checked and the kept files are in place.
    whenReady: function () {
      var p = stagedOnce || Promise.resolve();
      return p.then(function () { return busyCount === 0 ? undefined : new Promise(function (r) { busyWaiters.push(r); }); });
    },
    busy: function () { return busyCount > 0; },
    settled: function () { return staged && busyCount === 0; },
    // -file and the list, in order; nothing when the game joins a room (the host's files come over the room)
    args: function (joining) {
      if (joining || !list.length) { return []; }
      return ['-file'].concat(list.map(function (e) { return dir + '/' + e.name; }));
    },
    list: function () { return list.slice(); },
    hosts: function () { return hosts; },
    maps: function () {
      return [];   // the lobby reads the maps of each file itself (it has the file system)
    },
    files: function () { return list.map(function (e) { return dir + '/' + e.name; }); },
    show: function (on) { visible = !!on; var box = $('pwadbox'); if (box) { box.hidden = !visible; } },
    add: addFiles, clear: clearAll,
    roomFiles: roomFilesText, progress: progress,
    fetchForGame: fetchForGame, keepForLater: keepForLater,
    setOptions: function (o) { Object.assign(opts, o); }
  };

  var hooked = false;
  function Module_hooks() {
    if (hooked || !window.Module) { return; }
    hooked = true;
    var M = window.Module;
    M.dlRoomFiles = roomFilesText;
    M.dlPwadFetch = fetchForGame;
    M.dlPwadGot = keepForLater;
    M.dlPwadProgress = progress;
  }
})();

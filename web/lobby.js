// SPDX-License-Identifier: GPL-2.0-or-later
//
// Hosting and joining an online game from the page (brief 05). Loaded before page.js, which hands it what it needs
// (DlLobby.init) and calls it at a few points. Everything about rooms that is not the game's is here:
//
//   the start screen   "Host a game" and "Join a game", the host's three choices, the code field (an invite link
//                      pasted into it works), and ?host / ?join=CODE in the address, which only choose what the start button does.
//   the room panel     the room code, the invite link (this page's own address and ?join=CODE, nothing else) and how many are in,
//                      in the bar under the picture; the rest and "Leave game" in the drawer that it opens (web/look.js); fed by the game (Module.dlNetRoom, src/sdl/i_web.c I_Web_NetRoom).
//   plain words        what the network game's failures mean (the game's own line stays under it, as detail).
//
// The relay is config.js's and nothing in the address chooses it (page.js; brief 04). With none, no online game is offered
// and ?host and ?join say so and start nothing.
//
// A second game in the same page: "Leave game" runs "exitgame" in the running game (the game goes on at its title screen);
// Host and Join then send "host ..." and "connect CODE" to it (Module.dlCommands, taken by the game at the end of each pass
// of its main loop).
(function () {
  'use strict';

  // The relay's room codes: six of ABCDEFGHJKLMNPQRSTUVWXYZ23456789, in either case (src/i_vnet.c valid_room_code).
  var CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  var SKILLS = ['I\'m too young to die', 'Hey, not too rough', 'Hurt me plenty', 'Ultra-Violence', 'Nightmare!'];
  var MODES = ['Co-op', 'Deathmatch'];
  // A name is a console argument and a game argument: it must not start with - or + ("-server" would host a room)
  var NAME_RE = /^[A-Za-z0-9_.][A-Za-z0-9 _.-]{0,19}$/;

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);

  var cfg = null;               // what page.js gave: relay (the page's relay or ''), note, start(), started()
  var intent = { kind: '', code: '', error: '' };   // what the start button will do: '' (single player), 'host', 'join'
  var maps = [];                // the IWAD's maps, as the game names them (E1M1, MAP01)
  var room = null;              // the last room report: {code, joining, max, map, skill, dm, host, names[]}
  var net = { kind: 0, text: '' };
  var overlayOpen = false;      // the start screen is up over a running game (after Leave game, or "Online game")

  // ---- Codes and invite links -------------------------------------------------------------------------------

  // A room code, or an invite link (anything with ?join=CODE) to take it from. { code } or { error }.
  function parseCode(text) {
    var t = String(text || '').trim();
    if (!t) { return { error: 'Type the room code (six letters and digits, such as ABC234), or paste the invite link.' }; }
    var raw = t, game = '';
    if (/[?\/:#]/.test(t)) {
      var u = null;
      try { u = new URL(t, location.href); } catch (e) { u = null; }
      var j = u && u.searchParams.get('join');
      if (!j) { return { error: '"' + shorten(t) + '" is not a room code or an invite link with ?join=CODE in it.' }; }
      raw = j.trim();
      game = DlData.gameParam(u.searchParams.get('game'));
    }
    var up = raw.toUpperCase();
    if (!CODE_RE.test(up)) {
      return { error: '"' + shorten(raw) + '" is not a room code. A room code is six letters and digits, such as ABC234 (no I, O, 0 or 1).' };
    }
    return { code: up, game: game };
  }
  function shorten(s) { s = String(s); return s.length > 40 ? s.slice(0, 37) + '...' : s; }

  // The host's IWAD is in it by name (never where it is from), so the page of who opens it can get the right one first.
  // The relay's page has the same link: src/i_vnet.c writes the name in the template that page.js gives the game.
  function inviteLink(code) {
    var g = DlData.gameParam(iwadPath.split('/').pop());       // '' for a file with a name of the player's own
    return location.origin + location.pathname + '?' + (g ? 'game=' + g + '&' : '') + 'join=' + code;
  }
  function startPageLink() { return location.origin + location.pathname; }

  // ---- A fresh page -----------------------------------------------------------------------------------------
  //
  // A game that joined a host with PWADs keeps them until the page is loaded again: the game cannot put a file away (bugs.md
  // L127). So the way back to the start screen is a new page then, without ?host and ?join. What it should say, and the game
  // that was loaded, go through the tab's own storage. Not while a problem report waits to be saved, and not with a game file
  // that this browser could not keep: then the next game that is chosen does it, or nothing does.

  var AGAIN_KEY = 'dlAgain';
  function mustReload() {
    var d = window.dlData || {};
    return !!(cfg && cfg.started() && DlPwads.hosts() && !(d.source === 'picked' && !d.cached));
  }
  function reloadPage(query, keep) {
    var g = DlData.gameParam(iwadPath.split('/').pop());
    if (cfg.wanted() && g) { keep.game = g; }
    try { sessionStorage.setItem(AGAIN_KEY, JSON.stringify(keep)); } catch (e) { /* it only says less */ }
    var q = new URLSearchParams(location.search);
    ['host', 'join', 'game', 'map'].forEach(function (k) { q.delete(k); });
    var s = [query, q.toString()].filter(Boolean).join('&');
    var go = function () { location.replace(location.pathname + (s ? '?' + s : '')); };
    var flushed = Promise.race([cfg.flush(), new Promise(function (r) { setTimeout(r, 3000); })]);
    flushed.then(go, go);
  }
  // Back to the start screen as a new page. When the game is still in a room, it leaves first and tells the others.
  function freshStart(say) {
    openOverlay(say);
    $('menu').hidden = $('namerow').hidden = true;
    var since = performance.now();
    (function wait() {
      if (net.kind === 2 && performance.now() - since < 3000) { setTimeout(wait, 100); return; }
      setTimeout(function () { reloadPage('', { say: say }); }, 300);
    })();
  }
  function takeAgain() {
    var a = null;
    try { a = JSON.parse(sessionStorage.getItem(AGAIN_KEY)); sessionStorage.removeItem(AGAIN_KEY); } catch (e) { a = null; }
    return a || {};
  }

  // ---- What the address asks for ----------------------------------------------------------------------------

  function readAddress() {
    again = takeAgain();
    if (again.game) { cfg.want(DlData.gameParam(again.game), ''); }
    var hasHost = params.has('host');
    var hasJoin = params.has('join');
    if (!hasHost && !hasJoin) { return; }
    if (hasHost && hasJoin) { intent = { kind: '', code: '', error: 'The address has both ?host and ?join: use one of them.' }; return; }
    if (hasHost) { intent = { kind: 'host', code: '', error: '' }; return; }
    var p = parseCode(params.get('join'));
    if (p.code) { cfg.want(DlData.gameParam(params.get('game')), p.code); }
    intent = p.code ? { kind: 'join', code: p.code, error: '' } : { kind: '', code: '', error: p.error };
  }

  // ---- The game's arguments ---------------------------------------------------------------------------------

  // From a saved game: co-op on its map, and the game loads it when the room is there (web/saves.js; src/d_coop.c hostload).
  function hostChoices() {
    var s = DlSaves.get();
    if (s) { return { dm: false, skill: 3, map: /^(E\dM\d|MAP\d\d)$/.test(s.map) ? s.map : '', load: 'hostload ' + s.value }; }
    return { dm: $('hostmode').value === '1', skill: +$('hostskill').value || 3, map: $('hostmap').value || '' };
  }
  function nameArg() {
    var n = $('playername').value.trim();
    return NAME_RE.test(n) ? n : '';
  }

  // The arguments the first game gets (page.js appends them to its own).
  function args() {
    var a = [];
    var n = nameArg();
    if (n) { a.push('+name', n); }
    if (!cfg || !cfg.relay) { return a; }
    sendCommands([publicCommand()]);     // not an argument: the game's menus go back to the saved settings from those
    if (intent.kind === 'join') { a.push('-connect', intent.code); }
    if (intent.kind === 'host') {
      var h = hostChoices();
      a.push('-server', '1');
      var m = /^E(\d)M(\d)$/.exec(h.map);
      if (m) { a.push('-warp', m[1], m[2]); }
      else if (/^MAP\d\d$/.test(h.map)) { a.push('-warp', String(+h.map.slice(3))); }
      a.push('-skill', String(h.skill));
      if (h.dm) { a.push('-deathmatch', '-nomonsters'); }
      if (h.load) { sendCommands([h.load]); }
    }
    return a;
  }

  // The console lines for a game started in a game that is already running.
  function commandsFor(kind, code) {
    var out = ['exitgame'];
    if (nameArg()) { out.push('name "' + nameArg() + '"'); }
    if (kind === 'join') { out.push('connect ' + code); }
    else {
      var h = hostChoices();
      out.push('host ' + (h.dm ? 'deathmatch' : 'coop') + ' ' + h.skill + (h.map ? ' ' + h.map : ''));
      if (h.load) { out.push(h.load); }
    }
    return out;
  }
  // The save says these
  function saveChosen() {
    var s = !!DlSaves.get();
    ['hostmode', 'hostskill', 'hostmap'].forEach(function (id) { $(id).disabled = s; });
  }
  function sendCommands(lines) {
    var q = window.Module.dlCommands || (window.Module.dlCommands = []);
    lines.forEach(function (l) { q.push(l); });
  }

  // ---- Maps of the IWAD -------------------------------------------------------------------------------------

  // The IWAD's lump directory: header "IWAD", the number of lumps, the directory's offset; 16 bytes an entry.
  function readMaps(FS, path) {
    var found = [];
    var stream = null;
    try {
      stream = FS.open(path, 'r');
      var head = new Uint8Array(12);
      FS.read(stream, head, 0, 12, 0);
      var dv = new DataView(head.buffer);
      var n = dv.getInt32(4, true), at = dv.getInt32(8, true);
      if (n <= 0 || n > 200000 || at < 12) { return found; }
      var dir = new Uint8Array(n * 16);
      FS.read(stream, dir, 0, dir.length, at);
      for (var i = 0; i < n; i++) {
        var s = '';
        for (var k = 0; k < 8; k++) { var c = dir[i * 16 + 8 + k]; if (!c) { break; } s += String.fromCharCode(c); }
        if (/^E\dM\d$/.test(s) || /^MAP\d\d$/.test(s)) { found.push(s); }
      }
    } catch (e) { console.warn('could not read the map list of the game data:', e); }
    finally { if (stream) { try { FS.close(stream); } catch (e) { /* closed */ } } }
    return found;
  }

  function fillMaps() {
    var sel = $('hostmap');
    while (sel.firstChild) { sel.removeChild(sel.firstChild); }
    (maps.length ? maps : ['E1M1']).forEach(function (m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
  }

  // ---- Plain words ------------------------------------------------------------------------------------------

  // What a network game's failure means, for a player. The game's own line is kept (as detail, and in its message box).
  function plain(text) {
    var t = String(text || '');
    var m;
    if (/no relay|offers no online games/i.test(t)) { return 'This page has no online play set up: it has no relay.'; }
    if (/is not a room code/i.test(t)) { return 'That is not a room code. A room code is six letters and digits, such as ABC234.'; }
    if (/no such room/i.test(t)) { return 'There is no room with that code. Check the code, and that the host is still in the game.'; }
    if (/room is full/i.test(t)) { return 'The room is full: no more players can join.'; }
    if (/Incompatible client/i.test(t)) { return 'Different game version: your game and the host\'s are not the same version, so they cannot play together. Ask for the same version.'; }
    if ((m = /Different game data: the host plays (.+?) and you have (.+?)\.\s+Both players/i.exec(t))) { return 'You cannot join this game: the host plays ' + m[1] + ' and you have ' + m[2] + '. Both players need the same game file.'; }
    if (/you have another version of .+ than the host\./i.test(t)) { return t + ' To choose another copy, load this page again and open Settings.'; }
    // the words of the game's own PWAD notices (src/d_netfil.c) are already plain: shown as they are
    if (/^Different game data: (you have|the host has PWADs)|^Different game version: the host's legacy|^The host's (file|PWADs)|^The host has stopped sending|^The file .* from the host did not|^The file .* from the host is not a PWAD|^The host's file .* is not one this page takes/i.test(t)) { return t; }
    if ((m = /The host does not send (.+?): (it is an IWAD|it is not a PWAD)/i.exec(t))) { return 'The host does not send ' + m[1] + ': ' + m[2] + '. Only PWADs are sent, never game data.'; }
    if (/This host does not send files/i.test(t)) { return 'The host does not send its PWADs (it has file sending turned off), so you need the same PWADs as the host. Ask for them.'; }
    if (/Different game data/i.test(t)) { return 'You cannot join this game: the host uses game files that this browser does not have. Game files are never sent between players, so both players need the same ones.'; }
    if ((m = /The host does not send the IWAD (.+?): use your own copy/i.exec(t))) { return 'The host does not send the game file ' + m[1] + ': use your own copy of it.'; }
    if ((m = /Maximum players reached \(max:(\d+)\)/i.exec(t))) { return 'The game is full: it allows at most ' + m[1] + (m[1] === '1' ? ' player.' : ' players.'); }
    if (/refuses connection/i.test(t)) { return 'The host refused you: ' + t.replace(/^Server \d+ refuses connection:\s*/i, '').replace(/\s+/g, ' ') + '.'; }
    if (/Out of step with the host|was out of step with the host/i.test(t)) { return 'Your game was no longer the same as the host\'s, so it was taken out of the room.'; }
    if (/host lost the connection to you/i.test(t)) { return 'The host lost the connection to you.'; }
    if (/kicked/i.test(t)) { return 'The host removed you from the game.'; }
    if (/Server has Shutdown|host ended the game/i.test(t)) { return 'The host ended the game.'; }
    if (/host has left th(e game|is room)/i.test(t)) { return 'The host left, so the game is over.'; }
    if (/host lost its connection/i.test(t)) { return 'The host lost the connection, so the game is over.'; }
    if (/put this page away/i.test(t)) { return 'The browser had put this page away, so it left the game.'; }
    if (/Server Timeout|host stopped answering|host did not answer/i.test(t)) { return 'The host left, or can no longer be reached: it stopped answering.'; }
    if (/relay session ended|went silent|session closed|relay went/i.test(t)) { return 'The connection to the relay was lost, so the game ended.'; }
    if (/cannot create a room|cannot join room.*relay|relay unreachable|did not answer|could not be reached|ECONNREFUSED|timed out/i.test(t)) {
      return 'The relay cannot be reached. Check your connection and try again.';
    }
    if (/synchronization aborted/i.test(t)) { return 'The join was cancelled.'; }
    return '';
  }

  // ---- The page's elements ----------------------------------------------------------------------------------

  function setText(id, text) { var e = $(id); if (e) { e.textContent = text; } }

  function showOnline(on) {
    $('online').hidden = !on;
    $('namerow').hidden = !on;
  }

  function message(text, isError) {
    var e = $('onlinemsg');
    e.textContent = text || '';
    e.className = isError ? 'error' : '';
    e.hidden = !text;
  }

  function startLabel() {
    if (intent.kind === 'host') { return 'Host a game'; }
    if (intent.kind === 'join') { return 'Join room ' + intent.code; }
    return 'Single player';
  }

  // The start screen, before the game runs, once the game data is there. page.js calls it from accept().
  var iwadPath = '', pwadPaths = [], theFS = null, again = {};
  function allMaps() {
    var all = readMaps(theFS, iwadPath);
    pwadPaths.forEach(function (p) {
      readMaps(theFS, p).forEach(function (m) { if (all.indexOf(m) < 0) { all.push(m); } });     // a PWAD's maps after the IWAD's
    });
    return all;
  }
  // The person's PWADs changed (web/pwads.js): the host's map list holds their maps too.
  function pwadsChanged(FS, paths) {
    pwadPaths = paths.slice();
    if (!iwadPath) { return; }
    theFS = FS;
    var sel = $('hostmap'), keep = sel.value;
    maps = allMaps();
    fillMaps();
    if (maps.indexOf(keep) >= 0) { sel.value = keep; }
  }
  function dataReady(FS, path) {
    theFS = FS; iwadPath = path;
    DlLook.dress(FS, path);
    maps = allMaps();
    fillMaps();
    var h = $('hostmap');
    if (params.get('map') && maps.indexOf(String(params.get('map')).toUpperCase()) >= 0) { h.value = String(params.get('map')).toUpperCase(); }
    if (again.host) {
      $('hostmode').value = again.host.mode; $('hostskill').value = again.host.skill;
      if (maps.indexOf(again.host.map) >= 0) { h.value = again.host.map; }
    }
    updateStart();
    if (again.say) { message(again.say, false); }
    again = {};
  }

  // What the start screen offers, from the relay and the address.
  function updateStart() {
    var start = $('start');
    var online = !!(cfg && cfg.relay);
    var asked = intent.kind || intent.error;
    var note = cfg && cfg.note;
    showOnline(online && !cfg.started() && window.dlState === 'ready');
    if (!cfg.started()) {
      if (asked && !online) {
        // ?host or ?join on a page with no relay: say so, start nothing
        message(note ? note : 'This page cannot host or join an online game: no relay is set up for it (the "relay" entry of config.js).', true);
        start.hidden = true;
        $('plainlink').hidden = false;
        return;
      }
      if (intent.error) { message(intent.error, true); start.hidden = true; $('plainlink').hidden = false; return; }
      $('plainlink').hidden = true;
      start.textContent = startLabel();
      if (intent.kind === 'join') { $('codefield').value = intent.code; }
      hostLine(intent.kind === 'host');
    }
  }

  // With ?host the first line of the menu hosts: the host's own line has only the choices then.
  function hostLine(first) {
    $('hostbox').querySelector('summary').textContent = first ? 'Game options' : 'Host a game';
    $('hostbtn').hidden = first;
  }

  // ---- The buttons ------------------------------------------------------------------------------------------

  function go(kind, code) {
    if (!cfg) { return; }
    DlStay.forget();
    intent = { kind: kind, code: code || '', error: '' };
    message('', false);
    if (mustReload()) {
      reloadPage(kind === 'host' ? 'host' : 'join=' + code,
        kind === 'host' ? { host: { mode: $('hostmode').value, skill: $('hostskill').value, map: $('hostmap').value } } : {});
      return;
    }
    if (cfg.started()) {
      // the game is running (we left a game, or came from "Online game..."): send it the lines
      sendCommands(commandsFor(kind, code));
      closeOverlay();
    } else {
      cfg.start();
    }
  }

  function onHost() { go('host', ''); }
  function onJoin() {
    var p = parseCode($('codefield').value);
    if (!p.code) { message(p.error, true); $('codefield').focus(); return; }
    if (p.game && iwadPath && !DlData.sameGame(p.game, iwadPath.split('/').pop())) {
      // The room plays another game than the one that is loaded: a running game cannot change it, so the page opens the link
      if (cfg.started()) { location.assign(location.pathname + '?game=' + p.game + '&join=' + p.code); return; }
      intent = { kind: 'join', code: p.code, error: '' };
      message('', false);
      cfg.want(p.game, p.code);
      cfg.reload();
      return;
    }
    go('join', p.code);
  }

  // The window's capture handler for keys in our controls: the game (SDL listens on the window) must not see what is typed
  // into the code field, and page.js's own key handler (it stops Tab and Backspace while the game runs) must not either.
  function ours(el) { return !!(el && el.closest && el.closest('#overlay, #netrow, #bar, #drawer')); }
  ['keydown', 'keyup', 'keypress'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      if (!ours(e.target) || e.code === 'F11') { return; }      // F11: page.js's full screen
      e.stopImmediatePropagation();
      if (type === 'keydown' && e.key === 'Enter' && e.target.id === 'codefield') { e.preventDefault(); onJoin(); }
    }, true);
  });

  // ---- The overlay over a running game ----------------------------------------------------------------------

  function openOverlay(why) {
    DlStay.forget();
    overlayOpen = true;
    var ov = $('overlay');
    ov.hidden = false;
    $('start').hidden = true;
    $('plainlink').hidden = true;
    $('backtogame').hidden = false;
    $('status').textContent = why || '';
    $('status').className = '';
    showOnline(true);
    hostLine(false);
    Array.prototype.forEach.call(document.querySelectorAll('#menu details'), function (d) { d.open = false; });
    $('settings').hidden = $('directrow').hidden;       // the game data cannot be changed any more
    DlSaves.show(true);
    DlLook.running(false);                              // the bar is under this screen
    $('onlinemsg').hidden = true;
    if (document.pointerLockElement && document.exitPointerLock) { document.exitPointerLock(); }
    $('hostbox').querySelector('summary').focus();
  }
  function closeOverlay() {
    overlayOpen = false;
    $('overlay').hidden = true;
    $('backtogame').hidden = true;
    showOnline(false);
    DlSaves.show(false);
    $('status').textContent = '';
    DlLook.running(true);
    $('canvas').focus();
  }

  function leave() {
    if (!cfg || !cfg.started()) { return; }
    sendCommands(['exitgame']);
    if (mustReload() && !DlReport.unsaved()) { freshStart('You left the game.'); return; }
    openOverlay('You left the game.');
    renderRoom();
  }

  // ---- Direct connections (vnet 0.6) -----------------------------------------------------------------------
  //
  // The player's choice, in two boxes (the start screen and the room panel) that always say the same. It acts at once, also in
  // the middle of a game: the game reads Module.dlDirect. The words must keep saying that it shares the IP address, also the local one (vnet 0.8).

  function setDirect(on, remember) {
    on = !!on && cfg.direct !== 'never';
    window.Module.dlDirect = on;
    $('directbox').checked = on;
    $('roomdirectbox').checked = on;
    if (remember) { try { localStorage.setItem('dlDirect', on ? '1' : '0'); } catch (e) { /* no storage */ } }
    renderPaths();
  }
  function initDirect() {
    var offered = !!cfg.relay && cfg.direct !== 'never';
    $('directrow').hidden = !offered;
    $('roomdirect').hidden = !offered;
    var on = cfg.direct === 'on';
    try {
      var stored = localStorage.getItem('dlDirect');
      if (stored === '1' || stored === '0') { on = stored === '1'; }
    } catch (e) { /* no storage */ }
    if (cfg.forceDirect === '1' || cfg.forceDirect === '0') { on = cfg.forceDirect === '1'; }
    setDirect(offered && on, false);
    ['directbox', 'roomdirectbox'].forEach(function (id) {
      $(id).addEventListener('change', function () { setDirect($(id).checked, true); if (id === 'roomdirectbox') { $('canvas').focus(); } });
    });
  }
  var paths = { direct: 0, trying: 0, peers: 0 };
  function netPaths(direct, trying, peers) {
    if (paths.direct === direct && paths.trying === trying && paths.peers === peers) { return; }
    paths = { direct: direct, trying: trying, peers: peers };
    window.dlPaths = paths;
    renderPaths();
  }
  // Who this game is connected to (net_info.c): a joiner to the host, the host to everybody.
  var peers = [];
  function netPeers(text) {
    peers = String(text || '').split('\n').filter(Boolean).map(function (l) {
      var f = l.split('\t');
      return { name: f[0], rtt: +f[1], direct: f[2] === '1', why: +f[3] || 0, text: f[4] || '' };
    });
    window.dlPeers = peers;
    renderRoom();
    renderPaths();
  }
  // Why a connection is not direct, a best guess. Not when direct connections are off here (WHY_OFF_HERE): that is the player's choice.
  function whyNot() {
    var said = {};
    peers.forEach(function (p) { if (!p.direct && p.why > 1 && p.text) { (said[p.text] = said[p.text] || []).push(p.name); } });
    return Object.keys(said).map(function (t) { return said[t].join(', ') + ': ' + t + '.'; }).join(' ');
  }
  function renderPaths() {
    var t = '';
    if (paths.peers && window.Module.dlDirect) {
      if (paths.peers === 1) { t = paths.direct ? 'Connected directly.' : paths.trying ? 'Through the relay, trying a direct connection...' : 'Through the relay.'; }
      else { t = 'Direct to ' + paths.direct + ' of ' + paths.peers + (paths.direct < paths.peers ? ', the rest through the relay' : '') + (paths.trying ? ' (trying...)' : '') + '.'; }
    }
    setText('roompath', t);
    setText('roomwhy', t ? whyNot() : '');
  }

  // ---- The relay's public page (vnet 0.7) ------------------------------------------------------------------
  //
  // Whether the game this player hosts is shown on the relay's page of games. The game has the setting (sv_public, "Internet
  // Server" in its menus): these two boxes set it with a command and follow it. The words must keep saying that anyone can join.

  var pub = false;
  function setPublic(on, remember) {
    pub = !!on && cfg.publicRooms !== 'never';
    $('publicbox').checked = pub;
    $('roompublicbox').checked = pub;
    if (remember) { try { localStorage.setItem('dlPublic', pub ? '1' : '0'); } catch (e) { /* no storage */ } }
  }
  function publicCommand() { return 'sv_public ' + (pub ? '1' : '0'); }
  function initPublic() {
    var offered = !!cfg.relay && cfg.publicRooms !== 'never';
    $('publicrow').hidden = !offered;
    var on = cfg.publicRooms === 'on';
    try {
      var stored = localStorage.getItem('dlPublic');
      if (stored === '1' || stored === '0') { on = stored === '1'; }
    } catch (e) { /* no storage */ }
    if (cfg.forcePublic === '1' || cfg.forcePublic === '0') { on = cfg.forcePublic === '1'; }
    setPublic(offered && on, false);
    ['publicbox', 'roompublicbox'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        setPublic($(id).checked, true);
        if (cfg.started()) { sendCommands([publicCommand()]); }
        if (id === 'roompublicbox') { $('canvas').focus(); }
      });
    });
  }
  // The game's setting changed (its menu, its console, or our own command).
  function netPublic(on) { if (cfg && cfg.relay && cfg.publicRooms !== 'never' && on !== pub) { setPublic(on, true); } }
  // asked: 0 no, 1 yes, 2 not while new players are not allowed; listing: VNET_LISTING_*; refused: 1 no text, 2 no link
  function netListing(asked, listing, refused) {
    var t = '';
    if (asked === 2) { t = 'Not shown while the game allows no new players.'; }
    else if (listing === 1) { t = asked ? 'Asking the relay...' : 'Taking it off...'; }
    else if (listing === 2) { t = (refused & 2) ? 'It is shown, without a link to join: the relay does not allow links to this site.' : 'It is shown.'; }
    else if (listing === 3) { t = asked ? 'The relay has not confirmed it: its public page may be off.' : ''; }
    window.dlListing = { asked: asked, listing: listing, refused: refused };
    if ($('roompublicsay').textContent !== t) { setText('roompublicsay', t); }
  }

  // ---- The room panel ---------------------------------------------------------------------------------------

  function parseRoom(text) {
    var f = String(text).split('\t');
    if (f.length < 7) { return null; }
    return { code: f[0], joining: f[1] === '1', max: +f[2] || 0, map: f[3], skill: +f[4] || 0, dm: +f[5] || 0, host: f[6], names: f.slice(7) };
  }

  function renderRoom() {
    var panel = $('room');
    var inRoom = net.kind === 2 && room && room.code;
    panel.hidden = !inRoom || overlayOpen;
    $('roommore').hidden = $('leavebtn').hidden = !inRoom;
    setText('morebtn', inRoom ? 'Room' : 'Controls');
    var again = $('playagain');
    again.hidden = !(cfg && cfg.relay && cfg.started() && !overlayOpen && !inRoom && net.kind !== 1);
    setText('playagain', mustReload() ? 'Start screen' : 'Online game');
    if (!inRoom) { return; }
    setText('roomcode', room.code);
    var link = inviteLink(room.code);
    $('roomlink').value = link;
    $('roompublic').hidden = room.joining || cfg.publicRooms === 'never';     // only the host's to say
    $('invitebox').hidden = room.joining;     // a joiner needs no invite link (the host has it), but may copy the code
    var count = room.names.length;
    var most = room.max || '?';
    setText('roomcount', 'Players: ' + count + ' of ' + most);
    var left = peers.slice();
    var list = room.names.map(function (n) {
      var i = left.findIndex(function (p) { return p.name === n; });     // (two players may have one name)
      var p = i < 0 ? null : left.splice(i, 1)[0];
      return n + (n === room.host ? ' (host)' : '') + (p && p.rtt >= 0 ? ' ' + p.rtt + ' ms' : '');
    }).join(', ');
    setText('roomnames', list);
    setText('copylink', room.joining ? 'Copy room code' : 'Copy invite link');
    var what = [];
    if (room.map) { what.push('Map ' + room.map); }
    what.push(room.dm === 0 ? 'Co-op' : 'Deathmatch');
    if (room.skill >= 1 && room.skill <= 5) { what.push('Skill ' + room.skill + ' (' + SKILLS[room.skill - 1] + ')'); }
    setText('roomgame', what.join(', '));
    setText('roomrole', room.joining ? 'You joined ' + (room.host ? room.host + '\'s' : 'this') + ' room' : 'You are hosting this room');
  }

  function netRoom(text) {
    room = parseRoom(text);
    window.dlRoom = room;
    DlStay.room(room);
    renderRoom();
  }

  // page.js calls this with each network status of the game (kind: 0 none, 1 connecting, 2 in a room, 3 ended).
  function netStatus(kind, text) {
    net = { kind: kind, text: text };
    var say = $('netsay');
    var p = kind === 3 ? plain(text) : '';
    var again = DlStay.status(kind, text);
    window.dlNetPlain = p;
    // Under the picture: what a player needs to know. The game's own line is in the drawer.
    say.textContent = p || (kind === 1 || kind === 3 ? text : '');
    if (kind === 3 && !again && mustReload()) { say.textContent += ' The host\'s mods stay loaded until you go back to the start screen.'; }
    say.hidden = !say.textContent;
    say.className = kind === 3 ? 'bad' : '';
    if (kind !== 2) { room = null; window.dlRoom = null; netPeers(''); netPaths(0, 0, 0); netListing(0, 0, 0); }
    renderRoom();
  }

  function copyText(text, done) {
    function fallback() {
      var t = document.createElement('textarea');       // it must be on the page to be copied from, and the link may be in the closed drawer
      t.style.cssText = 'position:fixed;top:0;opacity:0';
      t.value = text;
      document.body.appendChild(t);
      t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      t.remove();
      done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
    } else { fallback(); }
  }

  function bind() {
    $('hostbtn').addEventListener('click', onHost);
    $('joinbtn').addEventListener('click', onJoin);
    $('copylink').addEventListener('click', function () {
      if (!room) { return; }
      var text = room.joining ? room.code : inviteLink(room.code);
      copyText(text, function (ok) {
        setText('copystate', ok ? 'Copied.' : 'Could not copy it.');
        if (!ok) { DlLook.drawer(true); }                 // the link is there, to select
        window.dlCopied = ok ? text : '';
        $('canvas').focus();
        setTimeout(function () { setText('copystate', ''); }, 2500);
      });
    });
    $('leavebtn').addEventListener('click', function () { leave(); });
    $('playagain').addEventListener('click', function () {
      if (mustReload() && !DlReport.unsaved()) { freshStart(''); return; }
      openOverlay(''); renderRoom();
    });
    $('backtogame').addEventListener('click', closeOverlay);
    var name = $('playername');
    try {
      var stored = (localStorage.getItem('dlName') || '').trim();
      name.value = NAME_RE.test(stored) ? stored : '';     // a stored value that is no longer valid is empty
    } catch (e) { /* no storage */ }
    name.addEventListener('change', function () {
      var ok = !name.value.trim() || NAME_RE.test(name.value.trim());
      name.setCustomValidity(ok ? '' : 'Letters, digits, space, . _ -; not starting with - or +; at most 20');
      if (!ok) { message('The name may use letters, digits, spaces, dots, dashes and underscores, must not start with a dash, and is at most 20 characters.', true); return; }
      try { localStorage.setItem('dlName', name.value.trim()); } catch (e) { /* no storage */ }
    });
  }

  window.DlLobby = {
    parseCode: parseCode,
    inviteLink: inviteLink,
    plain: plain,
    saveChosen: saveChosen,
    args: function () { return args(); },
    // page.js: { relay: the relay the page offers ('' none), note: why not, start(): start the game, started(): is it running }
    init: function (c) {
      cfg = c;
      DlStay.init({ connect: function (code) { sendCommands(['rejoin ' + code]); }, abort: function () { sendCommands(['exitgame']); } });
      readAddress();
      bind();
      initDirect();
      initPublic();
      fillMaps();
      updateStart();
    },
    dataReady: dataReady,
    pwadsChanged: pwadsChanged,
    netStatus: netStatus,
    netRoom: netRoom,
    netPaths: netPaths,
    netPeers: netPeers,
    netPublic: netPublic,
    netListing: netListing,
    // the game ended (the page's end state): nothing of the network game is left on the page
    ended: function () { $('room').hidden = true; showOnline(false); $('settings').hidden = true; $('playagain').hidden = true; },
    // the start button's label and what it does, for page.js
    intent: function () { return intent; },
    startLabel: startLabel,
    overlayOpen: function () { return overlayOpen; }
  };
})();

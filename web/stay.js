// SPDX-License-Identifier: GPL-2.0-or-later
//
// Staying in an online game (brief 15). Loaded before lobby.js, which tells it what happens (DlStay.*).
//
//   joining again   A player whose connection is lost (the phone changed network, the relay session died, the host dropped
//                   them because their game was out of step) joins the same room again by itself, after a short wait that
//                   grows with each try. The line under the picture says so, with "Join now" and "Stop".
//                   Not after Leave game, a kick by the host, or the end of the game; and not the host, whose room is gone.
//   the screen      While in a room, the screen is kept on (the Screen Wake Lock API, where the browser has it).
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  // The seconds before each try. After the last one it goes on with that, until GIVE_UP_MS.
  var WAITS = [1, 2, 4, 6, 10];
  var GIVE_UP_MS = 180000;      // of being online with the page in view; a phone in a pocket does not use it up

  // What the game says when a connection was lost and the room may still be there.
  var LOST = /relay session ended|Server Timeout|host stopped answering|out of step|Connection timeout|did not finish|could not wait longer/i;
  // What a try to join again may meet that is worth another try: this player's old place is not free yet, or no network yet.
  var AGAIN = /room is full|Maximum players|host did not answer|cannot join room .* on relay|relay did not answer|unreachable|timed out|ECONNREFUSED/i;
  var GONE = /no such room|Incompatible client|Different game|not accepting|is not a room code|synchronization aborted/i;

  var opts = null;              // { connect(code), plain(text) }
  var code = '';                // the room this player joined and is in, or wants to be in again
  var phase = '';               // '' nothing to do, 'wait' a try is coming, 'try' one is under way, 'over' gave up (the button is there)
  var tries = 0;
  var used = 0, countedAt = 0;  // of GIVE_UP_MS
  var due = 0;                  // when the next try is (performance.now()), 0 while it waits for the network or the page
  var ticker = 0, quietTimer = 0;

  function now() { return performance.now(); }
  function canTry() { return navigator.onLine !== false && document.visibilityState !== 'hidden'; }

  function publish() { window.dlStay = { code: code, phase: phase, tries: tries, awake: !!lock }; }

  function say() {
    var box = $('rejoin');
    if (!box) { return; }
    box.hidden = !phase;
    $('rejoinnow').hidden = phase === 'try';
    $('rejoinstop').hidden = phase === 'over';
    var t = '';
    if (phase === 'wait') {
      t = !canTry() && navigator.onLine === false ? 'No network. This page joins room ' + code + ' again when it is back.'
        : 'Joining room ' + code + ' again' + (due ? ' in ' + Math.max(1, Math.ceil((due - now()) / 1000)) + ' s' : '') + '...';
    } else if (phase === 'try') { t = 'Joining room ' + code + ' again...'; }
    else if (phase === 'over') { t = 'This page stopped trying to join room ' + code + ' again.'; }
    if ($('rejoinsay').textContent !== t) { $('rejoinsay').textContent = t; }
    publish();
  }

  function setPhase(p) {
    phase = p;
    if (p === 'wait') { if (!ticker) { ticker = setInterval(tick, 250); } }
    else { clearInterval(ticker); ticker = 0; }
    say();
  }

  function tick() {
    var t = now();
    if (!canTry()) { due = 0; countedAt = 0; say(); return; }
    if (countedAt) { used += t - countedAt; }
    countedAt = t;
    if (!due) { due = t + 1000; }           // the network or the page has just come back
    if (t >= due) { attempt(); } else { say(); }
  }

  function attempt() {
    if (!code || !opts) { return; }
    tries++;
    due = 0;
    setPhase('try');
    opts.connect(code);
  }

  function plan() {
    if (used > GIVE_UP_MS) { setPhase('over'); return; }
    due = now() + 1000 * WAITS[Math.min(tries, WAITS.length - 1)];
    countedAt = now();
    setPhase('wait');
  }

  function forget() {
    clearTimeout(quietTimer);
    code = ''; tries = 0; used = 0; countedAt = 0; due = 0;
    setPhase('');
  }

  // Each network status of the game. True when a new try is coming (the failure is not the last word).
  function status(kind, text) {
    clearTimeout(quietTimer);
    if (kind === 2) { keepAwake(true); return false; }
    if (kind === 1) { return false; }
    keepAwake(false);
    if (kind === 0) {
      // Just before a failure is told there is one of these; one that stays is the end (End Game in the game's menu).
      if (code && phase !== 'wait' && phase !== 'over') { quietTimer = setTimeout(forget, 3000); }
      return false;
    }
    if (!code || phase === 'over') { return false; }
    if (GONE.test(text) || !(LOST.test(text) || (phase === 'try' && AGAIN.test(text)))) { forget(); return false; }
    plan();
    return phase === 'wait';
  }

  // The room panel's report. The game has let this player in when it names the players.
  function room(r) {
    if (!r || !r.code) { return; }
    if (!r.joining) { if (code) { forget(); } return; }       // hosting
    if (!r.names.length) { return; }
    if (code !== r.code) { code = r.code; }
    if (phase) { window.dlRejoined = (window.dlRejoined || 0) + 1; }
    tries = 0; used = 0; due = 0;
    setPhase('');
  }

  // ---- The screen -------------------------------------------------------------------------------------------

  var lock = null, wantLock = false, asking = false;
  function keepAwake(on) {
    wantLock = on;
    if (!on) { if (lock) { var l = lock; lock = null; l.release().catch(function () {}); } publish(); return; }
    if (lock || asking || !navigator.wakeLock || document.visibilityState === 'hidden') { return; }
    asking = true;
    navigator.wakeLock.request('screen').then(function (l) {
      asking = false;
      if (!wantLock) { l.release().catch(function () {}); return; }
      lock = l;
      l.addEventListener('release', function () { if (lock === l) { lock = null; publish(); } });    // the browser takes it when the page is hidden
      publish();
    }, function (e) { asking = false; console.warn('the screen may turn off:', e && e.message); });
  }

  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { if (wantLock) { keepAwake(true); } if (phase === 'wait') { tick(); } } });
  window.addEventListener('online', function () { if (phase === 'wait') { tick(); } });

  window.DlStay = {
    init: function (o) {
      opts = o;
      $('rejoinnow').addEventListener('click', function () { if (code) { used = 0; attempt(); } $('canvas').focus(); });
      $('rejoinstop').addEventListener('click', function () {
        if (phase === 'try') { opts.abort(); }
        forget();
        $('canvas').focus();
      });
      publish();
    },
    status: status,
    room: room,
    forget: forget,            // the player leaves, or starts another game
    waits: function (list) { WAITS = list; }      // a test's
  };
})();

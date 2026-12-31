// SPDX-License-Identifier: GPL-2.0-or-later
//
// "Save problem report" (brief 16). Loaded before page.js, which hands over the game's calls (DlReport.*).
//
// The game makes the report (src/net_report.c, the console command "report"): on the host's page it has every machine's
// log and state. This gives it to the player as a download, keeps the page's own events for it (the tab hidden, the
// network lost), and makes a smaller one from the page's copy of the game's output when the game no longer runs.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var notes = [];
  var getFs = null, running = null, command = null;
  var waiting = 0;
  var unsaved = false;          // the game had a problem, and its report is not saved yet

  function note(text) {
    notes.push(new Date().toTimeString().slice(0, 8) + ' ' + text);
    if (notes.length > 60) { notes.shift(); }
  }

  // The page's lines in this machine's part of the report (called by the game)
  function page() {
    var c = navigator.connection;
    return 'page: ' + navigator.userAgent + '\n' +
      'page: ' + innerWidth + 'x' + innerHeight + ' at ' + devicePixelRatio + (c && c.effectiveType ? ', network ' + c.effectiveType : '') + '\n' +
      notes.map(function (n) { return 'page event: ' + n + '\n'; }).join('');
  }

  function say(t) { $('reportsay').textContent = t; }

  function save(text) {
    var d = new Date(), two = function (n) { return (n < 10 ? '0' : '') + n; };
    var name = 'doom-problem-report-' + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + '.txt';
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    unsaved = false;
    say('Saved as ' + name + '.');
  }

  function fromPage(why) {
    var out = (window.dlOut || []).slice(-1500), err = (window.dlErr || []).slice(-300);
    save('Doom Legacy problem report\n\nFrom the page only: ' + why + '\n\n' + page() + '\n--- the last lines of the game\'s output\n' + out.join('\n') +
      '\n\n--- and of its errors\n' + err.join('\n') + '\n');
  }

  function click() {
    if (waiting) { return; }
    if (!running()) { fromPage('the game was not running'); return; }
    say('Collecting it from the players...');
    waiting = setTimeout(function () { waiting = 0; fromPage('the game did not answer'); }, 15000);
    command('report');
    $('canvas').focus();
  }

  // From the game: 0 something went wrong and is kept, 1 the file is there, 2 it could not be made
  function game(kind, path) {
    if (kind === 0) {
      unsaved = true;
      show();
      $('netrow').appendChild($('reportrow'));       // out of the drawer, so that it is seen
      say('The game had a problem. This file helps to find out why; the host\'s has everybody\'s part.');
      return;
    }
    clearTimeout(waiting);
    var asked = waiting;
    waiting = 0;
    if (!asked) { return; }
    if (kind === 1) {
      try { save(getFs().readFile(path, { encoding: 'utf8' })); return; } catch (e) { console.warn('the report:', e); }
    }
    fromPage('the game could not write its part');
  }

  function show() { $('reportrow').hidden = false; }

  window.DlReport = {
    init: function (o) {          // { fs(), running(), command(text) }
      getFs = o.fs; running = o.running; command = o.command;
      $('reportbtn').addEventListener('click', click);
      document.addEventListener('visibilitychange', function () { note(document.hidden ? 'the page is hidden' : 'the page is in view'); });
      window.addEventListener('online', function () { note('online'); });
      window.addEventListener('offline', function () { note('offline'); });
    },
    note: note,
    unsaved: function () { return unsaved; },
    page: page,
    game: game,
    show: show,                   // there has been a network game in this page
  };
})();

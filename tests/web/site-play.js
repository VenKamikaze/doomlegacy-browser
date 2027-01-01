#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Plays on a deployed site as its visitors do (brief 06, AC6; tests/deploy/check-deploy.sh runs it): the site's public page,
// with `testMode: false`, so there are no `?test=1` hooks, no `args=` and no per-tic records in the pages. Three players:
//
//   A  a browser opens  SITE?host  and clicks the start button; the room panel shows the room code and the invite link.
//   B  a second browser opens the invite link the panel showed (read from the panel, as a person would copy it), clicks.
//   C  a native game joins with the code: doomlegacy -iwad IWAD -relay HOST:PORT -connect CODE.
//
// How it tells that they are in one game: the panel of each page is the game's own list of the players in the room
// (the game sends it to the page: web/lobby.js). Every page must list the same three names -- Alice, Bob and a third
// -- and say "Players: 3 of ..."; the joiner's panel names the host's room and code; the native game prints that it
// joined that room code and is playing the level: its -teststate text (the game's own gamestate, level time and map, one
// header line a tic) must show gamestate 1 (a level), E1M1 and a level time that keeps rising, while its log shows no
// `vnet: ending` or relay failure; and none of the three logs shows a desync, kick, relay failure or page error. A wrong code, a broken link or a relay that is not reached ends
// in a timeout of a check, not in a pass.
//
//   SITEPLAY_URL=https://game.example.org/games/doom/ SITEPLAY_UDP=game.example.org:7777 \
//     SITEPLAY_IWAD=testdata/doom1.wad SITEPLAY_TRANSPORT=wt|ws SITEPLAY_CHROMIUM_ARGS='["--host-resolver-rules=..."]' \
//     node tests/web/site-play.js [--runs N]
//
// SITEPLAY_SABOTAGE (failure proofs of the check itself):
//   badcode     the second browser opens ?join= with one letter of the code changed
//   nativecode  the native player is given a code with one letter changed
//   nolink      the second browser opens the site's address without the code (a broken invite link)
//
// The pointer lock is replaced by a no-op in the pages (headless Chromium stalls with one: bugs.md L58); nothing else in the
// page is touched, and the page is the site's own, so with testMode false it would ignore any test parameter anyway.
'use strict';
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const readline = require('readline');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('./lib.js');

const root = L.root;
const check = L.check;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const URL_ = process.env.SITEPLAY_URL || '';
const UDP = process.env.SITEPLAY_UDP || '';
const GAME = process.env.SITEPLAY_GAME || path.join(root, 'build', 'native', 'bin', 'doomlegacy');
const IWAD = process.env.SITEPLAY_IWAD || path.join(root, 'testdata', 'doom1.wad');
const TRANSPORT = process.env.SITEPLAY_TRANSPORT === 'wt' ? 'wt' : 'ws';
const SABOTAGE = process.env.SITEPLAY_SABOTAGE || '';
const FAULTS = /consistency (fault|failure)|desync|out of sync|Client repair|Report: gametic|Kick (node|player)|savegame failed|vnet: (cannot|the relay session ended|ending)|pageerror|Something went wrong|The game crashed|The game stopped with an error/i;
const CODE = /^[A-HJ-NP-Z2-9]{6}$/;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-siteplay-'));
const machines = new Set();
let browser = null;
// A native game is a detached process group: kill it on every way out (a signal, an error, a normal end).
function killNativesNow() { for (const m of machines) { if (m.kind === 'native') { try { process.kill(-m.child.pid, 'SIGKILL'); } catch (e) { /* gone */ } } } }
process.on('exit', killNativesNow);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) { process.on(sig, () => { killNativesNow(); process.exit(130); }); }
process.on('uncaughtException', (e) => { console.error(e && e.stack || e); killNativesNow(); process.exit(1); });
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* best effort */ } });

async function waitFor(fn, ms) {
  const t0 = now();
  for (;;) {
    const v = await fn();
    if (v) { return v; }
    if (now() - t0 > ms) { return null; }
    await sleep(250);
  }
}

// A person's page: the site's address with only what a person types.
async function openPage(name, url) {
  const m = { name, kind: 'browser', lines: [] };
  m.context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  m.page = await m.context.newPage();
  await m.page.addInitScript(() => { Element.prototype.requestPointerLock = function () {}; });
  m.page.on('console', (msg) => { m.lines.push(msg.text()); });
  m.page.on('pageerror', (err) => { m.lines.push('pageerror: ' + err.message); });
  m.page.on('crash', () => { m.lines.push('pageerror: the page crashed'); });
  m.page.on('dialog', (d) => { m.lines.push('pageerror: dialog ' + d.message()); d.dismiss().catch(() => {}); });
  m.text = () => m.lines.join('\n');
  m.page.setDefaultTimeout(30000);      // a hung page ends a call in 30 s, not never
  const bound = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), 15000))]);   // page.evaluate on a frozen page
  m.state = async () => { try { return (await bound(m.page.evaluate(() => window.dlState))) || 'hung'; } catch (e) { return 'gone'; } };
  m.panel = async () => {
    try {
      return await bound(m.page.evaluate(() => {
        const t = (id) => document.getElementById(id).textContent;
        return { shown: !document.getElementById('room').hidden, role: t('roomrole'), code: t('roomcode'), link: document.getElementById('roomlink').value,
          count: t('roomcount'), names: t('roomnames'), line: document.getElementById('status').textContent + ' | ' + document.getElementById('netbar').textContent };
      }));
    } catch (e) { return null; }
  };
  m.kill = async () => { try { await m.context.close(); } catch (e) { /* gone */ } };
  machines.add(m);
  await m.page.goto(url);
  m.pageState = await L.waitState(m.page, ['ready', 'nodata', 'error'], 120000).catch(() => 'timeout');
  return m;
}

function startNative(name, args) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const m = { name, kind: 'native', buf: '', dumpPath: path.join(dir, name + '.bin') };
  const env = Object.assign({}, process.env, { SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' });
  delete env.VNET_IMPAIR;
  m.child = spawn(GAME, ['-home', dir, '-iwad', IWAD, '-nosound', '-nomusic', '-noendtext', '-skill', '3', '-relay', UDP].concat(args, ['-testdump', m.dumpPath, '-teststate', '0', '3000']),
    { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  m.child.stdout.on('data', (d) => { m.buf += d; });
  m.child.stderr.on('data', (d) => { m.buf += d; });
  m.text = () => m.buf;
  m.alive = () => m.child.exitCode === null && m.child.signalCode === null;
  // What the game was doing: the header line of each tic of its -teststate text ("tic N gamestate=1 leveltime=L map=1 episode=1").
  // Read as a stream, only the header lines: the text is about 120 KB a tic (200 KB in a title demo), never held whole.
  m.heads = async () => {
    const f = m.dumpPath + '.state';
    const out = [];
    if (!fs.existsSync(f)) { return out; }
    const rl = readline.createInterface({ input: fs.createReadStream(f, { encoding: 'latin1' }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.charCodeAt(0) !== 116) { continue; }      // "t": only "tic N ..." lines are parsed
      const r = /^tic (\d+) gamestate=(-?\d+) leveltime=(\d+) map=(\d+) episode=(\d+)/.exec(line);
      if (r) { out.push({ tic: +r[1], state: +r[2], level: +r[3], map: +r[4], episode: +r[5] }); }
    }
    return out;
  };
  m.stateBytes = () => { try { return fs.statSync(m.dumpPath + '.state').size; } catch (e) { return 0; } };
  // a native game that failed to join (its log says so), or whose state text is past 150 MB without the room being complete, is stopped
  m.failed = () => /vnet: ending|vnet: (cannot|the relay session ended)/.test(m.buf) || !m.alive();
  m.kill = async () => { try { process.kill(-m.child.pid, 'SIGKILL'); } catch (e) { /* gone */ } };
  machines.add(m);
  return m;
}

async function killAll() {
  for (const m of machines) { try { await m.kill(); } catch (e) { /* gone */ } }
  machines.clear();
}

const listed = (p, names) => !!p && p.shown && names.every((n) => p.names.includes(n));
function wrong(code) { return (code[0] === 'A' ? 'B' : 'A') + code.slice(1); }

async function game(run) {
  const label = 'run ' + run;
  const base = URL_;      // the directory address, as a person types it
  // A: the host, through ?host
  const A = await openPage('A', base + '?host');
  if (!check(A.pageState === 'ready', `${label}: the ?host page got to "ready"`, A.pageState)) { return; }
  const start = await A.page.evaluate(() => document.getElementById('start').textContent);
  check(start === 'Host a game', `${label}: its start button says "Host a game"`, start);
  await A.page.fill('#playername', 'Alice'); await A.page.dispatchEvent('#playername', 'change');
  await A.page.click('#start');
  const pa = await waitFor(async () => { const p = await A.panel(); return p && p.shown && CODE.test(p.code) && p.link ? p : null; }, 60000);
  if (!check(!!pa, `${label}: the room panel shows a room code and an invite link within 60 s`, JSON.stringify(await A.panel()) + ' | ' + A.text().split('\n').slice(-6).join(' | '))) { return; }
  const code = pa.code, link = pa.link;
  console.log(`  room ${code}, invite link ${link}`);
  check(link.startsWith(`${base}?`) && /^\?(game=[a-z0-9_]+\.wad&)?join=[A-Z0-9]{6}$/.test(link.slice(base.length)) && link.endsWith(`join=${code}`), `${label}: the invite link is the site's page with the game's file name and join=CODE (${link})`, `expected ${base}?game=NAME.wad&join=${code}`);
  const transport = await waitFor(async () => (/vnet: transport (relay-\w+)/.exec(A.text()) || [])[1], 20000);
  check(transport === 'relay-' + TRANSPORT, `${label}: the host's pages reached the relay by ${TRANSPORT === 'wt' ? 'WebTransport' : 'the WebSocket'}`, String(transport));

  // B: a second browser opens the link the panel showed
  let linkB = link;
  if (SABOTAGE === 'badcode') { linkB = `${base}?join=${wrong(code)}`; }
  if (SABOTAGE === 'nolink') { linkB = base; }
  const B = await openPage('B', linkB);
  if (!check(B.pageState === 'ready', `${label}: the page opened from the link got to "ready"`, B.pageState)) { return; }
  const sb = await B.page.evaluate(() => document.getElementById('start').textContent);
  check(sb === 'Join room ' + code, `${label}: its start button says which room it joins (${sb})`, sb);
  await B.page.fill('#playername', 'Bob'); await B.page.dispatchEvent('#playername', 'change');
  await B.page.click('#start');
  const two = await waitFor(async () => { const a = await A.panel(), b = await B.panel(); return listed(a, ['Alice', 'Bob']) && listed(b, ['Alice', 'Bob']) && /Players: 2 of/.test(a.count) && /Players: 2 of/.test(b.count) ? [a, b] : null; }, 60000);
  check(!!two, `${label}: both pages list Alice and Bob, "Players: 2"`, 'A ' + JSON.stringify(await A.panel()) + ' B ' + JSON.stringify(await B.panel()));
  if (!two) { return; }
  check(two[1].code === code && two[1].role === "You joined Alice's room", `${label}: the joiner's panel shows the same room code and says "You joined Alice's room" (${two[1].role})`, JSON.stringify(two[1]));
  const tb = await waitFor(async () => (/vnet: transport (relay-\w+)/.exec(B.text()) || [])[1], 15000);
  check(tb === 'relay-' + TRANSPORT, `${label}: the joiner's page reached the relay by ${TRANSPORT === 'wt' ? 'WebTransport' : 'the WebSocket'}`, String(tb));

  // C: a native player with the code
  const nativeCode = SABOTAGE === 'nativecode' ? wrong(code) : code;
  const C = startNative('C', ['-connect', nativeCode]);
  const three = await waitFor(async () => { const a = await A.panel(), b = await B.panel(); return listed(a, ['Alice', 'Bob']) && listed(b, ['Alice', 'Bob']) && /Players: 3 of/.test(a.count) && /Players: 3 of/.test(b.count) ? [a, b] : (C.failed() || C.stateBytes() > 150e6 ? 'stop' : null); }, 60000);
  if (three === 'stop' || !three) { await C.kill(); }      // it did not join: stop it now, so its state text stops growing (the run writes at most about 150 MB)
  check(Array.isArray(three), `${label}: both pages list three players after the native player joined with the code`, 'A ' + JSON.stringify(await A.panel()) + ' B ' + JSON.stringify(await B.panel()) + ' | C: ' + C.text().split('\n').slice(-5).join(' | '));
  check(C.text().includes('vnet: joined room ' + nativeCode + ' '), `${label}: the native player's log says it joined room ${nativeCode}`, C.text().split('\n').slice(-5).join(' | '));
  if (Array.isArray(three)) {
    // (without the pings, brief 21: a joiner has the host's only)
    const set = (t) => t.split(', ').map((x) => x.replace(/ \d+ ms$/, '').replace(/ \(host\)$/, '')).sort().join(',');
    check(set(three[0].names).split(',').length === 3 && set(three[0].names) === set(three[1].names), `${label}: the two pages list the same three players (${three[0].names})`, three[0].names + ' / ' + three[1].names);
  }

  // they stay in one game and play: nobody drops, the native game is in the level (E1M1) and its level time rises, no fault in any log
  const h0 = (await C.heads()).filter((x) => x.state === 1 && x.map === 1 && x.episode === 1).length;
  if (Array.isArray(three)) { await sleep(10000); }
  const hs = await C.heads();
  const inLevel = hs.filter((x) => x.state === 1 && x.map === 1 && x.episode === 1);
  const rise = inLevel.length ? inLevel[inLevel.length - 1].level - inLevel[0].level : 0;
  const ended = /vnet: ending|vnet: (cannot|the relay session ended)/.exec(C.text());
  check(C.alive() && !ended && inLevel.length - h0 >= 100 && rise >= 100, `${label}: the native player is in E1M1 and its level time rises (${inLevel.length} tics in the level, ${inLevel.length - h0} in the last 10 s, level time +${rise})`,
    `alive ${C.alive()}, tics read ${hs.length}, gamestates ${[...new Set(hs.map((x) => x.state))]}, log: ${ended ? ended[0] : C.text().split('\n').slice(-3).join(' | ')}`);
  const a2 = await A.panel(), b2 = await B.panel();
  check(listed(a2, ['Alice', 'Bob']) && listed(b2, ['Alice', 'Bob']) && /Players: 3 of/.test(a2.count) && /Players: 3 of/.test(b2.count), `${label}: after 10 s both pages still list the three players`, JSON.stringify(a2) + JSON.stringify(b2));
  const states = [await A.state(), await B.state()];
  check(states.every((s) => s === 'running'), `${label}: both pages are running the game`, states.join(','));
  const bad = [A, B, C].filter((m) => FAULTS.test(m.text()));
  check(bad.length === 0, `${label}: no consistency fault, kick, relay failure or page error in any log`, bad.map((m) => m.name + ': ' + (FAULTS.exec(m.text()) || [''])[0]).join('; '));
  await killAll();
}

async function main() {
  const argv = process.argv.slice(2);
  let runs = 1;
  for (let i = 0; i < argv.length; i++) { if (argv[i] === '--runs') { runs = +argv[++i]; } }
  if (!URL_ || !UDP) { console.error('SITEPLAY_URL and SITEPLAY_UDP are needed (see the top of this file)'); return 2; }
  for (const f of [GAME, IWAD]) { if (!fs.existsSync(f)) { console.error(f + ' not found'); return 2; } }
  browser = await chromium.launch({ args: JSON.parse(process.env.SITEPLAY_CHROMIUM_ARGS || '[]') });
  try {
    for (let r = 1; r <= runs; r++) {
      const s0 = now();
      console.log(`== site-play run ${r}: ?host, the invite link, a native player with the code, on ${URL_}${SABOTAGE ? ' [sabotage: ' + SABOTAGE + ']' : ''}`);
      try { await game(r); } finally { await killAll(); }
      console.log(`  (run ${r} took ${Math.round((now() - s0) / 1000)} s)`);
    }
  } finally { await killAll(); try { await browser.close(); } catch (e) { /* gone */ } }
  return L.summary('site-play');
}

main().then((c) => process.exit(c), (e) => { console.error(e && e.stack || e); killAll().then(() => process.exit(1)); });

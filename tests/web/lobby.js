#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Hosting and joining from the page, the menus and the console (brief 05): Chromium pages (Playwright; never run
// `playwright install`) and native games play network games through a local vnet relay, and every machine's -testdump
// file is compared with the host's.
//
//   node tests/web/lobby.js --list                    # the scenarios
//   node tests/web/lobby.js page-host-link buttons    # these, one after the other
//   node tests/web/lobby.js --runs 3 panel            # 3 runs of each named scenario (default 1)
//   node tests/web/lobby.js                           # every scenario once
//   LOBBY_SABOTAGE=name node tests/web/lobby.js ...   # a failure proof of the test's own checks (below)
//
// What is different from tests/web/netplay.js: the page is given its relay by config.js, as a deployed page is (the test serves
// the build's config.js with the relay of the scenario), and what a person does is done as a person does it: the host
// button, the code field, the links the panel shows, the game's own menus (key presses) and its console. The only
// `?test=1` parameters are plumbing: the IWAD put in place (raw=1), no IndexedDB, dummy audio, no pointer lock (headless Chromium
// stalls with one: bugs.md L58; a person frees the mouse with Esc to use the panel, which the page's hint says), and -testdump.
//
// Failure proofs of the test's own checks:
//   LOBBY_SABOTAGE=flip      one byte of the last machine's dump is changed before the comparison: it must see the difference
//
// The helpers (relay, native players, dump comparison) are the same as netplay.js's, copied: 04b is changing that file.
'use strict';
const { chromium } = require('playwright');
const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('./lib.js');
const { DataServer } = require('./data-server.js');

const root = L.root;
const GAME = process.env.LOBBY_GAME || path.join(root, 'build', 'native', 'bin', 'doomlegacy');
const RELAY_BIN = process.env.LOBBY_RELAY || path.join(root, 'build', 'relay', 'vnet-relay');
const DOOM1 = path.join(root, 'testdata', 'doom1.wad');
const FREEDOOM1 = path.join(root, 'testdata', 'freedoom1.wad');
const DIFF = path.join(root, 'tests', 'tools', 'testdump-diff.py');
const REC = 28;
const TICRATE = 35;
const check = L.check;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const SABOTAGE = process.env.LOBBY_SABOTAGE || '';
const PLAY = +(process.env.LOBBY_PLAY || 20);          // seconds of game time every machine plays after the last join

// What in a log is a fault: as netplay.js.
const FAULTS = /consistency (fault|failure)|desync|out of sync|Client repair|Report: gametic|Kick (node|player)|savegame failed|Can.t load the level|vnet: (cannot|the relay session ended|ending)|does not fit in a vnet datagram|pageerror|Something went wrong|The game crashed|The game stopped with an error/i;

// ---- the world of a scenario: a page server, a relay, a browser ---------------------------------------------------

function ensureRelay() {
  if (!fs.existsSync(RELAY_BIN)) { execFileSync(path.join(root, 'scripts', 'build-relay.sh'), { stdio: 'inherit' }); }
}

async function startRelay(origin, extra) {
  ensureRelay();
  const args = ['-udp', '127.0.0.1:0', '-http', '127.0.0.1:0', '-origins', origin, '-v'].concat(extra || []);
  const child = spawn(RELAY_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  child.stderr.on('data', (d) => { text += d; });
  const t0 = now();
  while (!/^LISTEN /m.test(text)) {
    if (child.exitCode !== null) { throw new Error('the relay exited: ' + text); }
    if (now() - t0 > 15000) { throw new Error('the relay did not start: ' + text); }
    await sleep(50);
  }
  const line = /^LISTEN .*$/m.exec(text)[0];
  const port = (key) => { const m = new RegExp(key + '=\\S*:(\\d+)').exec(line); return m ? m[1] : ''; };
  const relay = { child, log: () => text, udp: '127.0.0.1:' + port('udp'), ws: 'ws://127.0.0.1:' + port('http') + '/vnet', stopped: false };
  relay.stop = async () => {
    if (relay.stopped) { return; }
    relay.stopped = true;
    try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { /* gone */ }
    await sleep(150);
    try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ }
  };
  return relay;
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-lobby-'));
process.on('exit', () => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ } });
const everyMachine = new Set();
const everyWorld = new Set();

// o.relay: false for a page whose config.js names no relay, a string for another relay URL (a dead one), else a relay is started
async function newWorld(o) {
  o = o || {};
  const ds = await DataServer.start(L.BUILD);
  const w = { ds, base: `http://127.0.0.1:${ds.port}/index.html`, origin: `127.0.0.1:${ds.port}`, relay: null, browser: null };
  if (o.relay !== false && typeof o.relay !== 'string') { w.relay = await startRelay(w.origin, typeof o.relayArgs === 'function' ? o.relayArgs(w) : o.relayArgs); }
  const url = typeof o.relay === 'string' ? o.relay : (w.relay ? w.relay.ws : '');
  const real = fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8');
  const text = url ? real.replace(/relay: ''/, `relay: '${url}'`).replace("stun: ''", "stun: 'none'") : real;   // no STUN: nothing outside this machine is contacted
  if (url && text === real) { throw new Error("build/wasm/bin/config.js has no relay: '' to replace"); }
  w.configText = o.config ? o.config(text) : text;
  ds.set('/config.js', () => ({ body: Buffer.from(w.configText), type: 'text/javascript' }));
  w.browser = await chromium.launch();
  everyWorld.add(w);
  w.close = async () => {
    everyWorld.delete(w);
    for (const m of everyMachine) { if (m.world === w) { try { await m.kill(); } catch (e) { /* gone */ } everyMachine.delete(m); } }
    try { await w.browser.close(); } catch (e) { /* gone */ }
    await ds.close();
    if (w.relay) { await w.relay.stop(); }
  };
  return w;
}

// ---- machines: pages and native games ----------------------------------------------------------------------------
// Both have: name, kind, text() (what the game printed), dumpTics(), dump(), alive(), quit(), kill().

// A page. o.path: what follows the page's address ("?host", "?join=CODE"); o.plumbing: false for a page with no test parameters;
// o.args: game arguments (a test hook); o.iwad: the data. Not started: the test clicks.
async function openPage(w, name, o) {
  o = o || {};
  const m = { name, kind: 'browser', world: w, lines: [], errors: [], dumpName: name + '.bin' };
  const q = new URLSearchParams();
  if (o.plumbing !== false) {
    const args = ['-nosound'].concat(o.args || [], ['-testdump', m.dumpName], process.env.LOBBY_STATE ? ['-teststate'].concat(process.env.LOBBY_STATE.split(' ')) : []);
    for (const [k, v] of Object.entries({ test: '1', persist: '0', home: '/work', audio: 'dummy', nolock: '1', raw: '1', iwad: o.iwad || '/doom1.wad', args: JSON.stringify(args) })) { q.set(k, v); }
    if (o.iwad === '') { q.delete('raw'); q.delete('iwad'); }        // the data as a visitor gets it: config.js, the browser's copies
  }
  const extra = (o.query || '') + (o.query && o.plumbing !== false ? '&' : '') + (o.plumbing !== false ? q.toString() : '');
  m.url = w.base + (o.query ? '?' + extra : (extra ? '?' + extra : ''));
  m.context = o.context || await w.browser.newContext({ viewport: o.viewport || { width: 1000, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
  m.page = await m.context.newPage();
  if (o.init) { await m.page.addInitScript(o.init); }
  m.page.on('console', (msg) => { m.lines.push(msg.text()); });
  m.page.on('pageerror', (err) => { m.errors.push('pageerror: ' + err.message); m.lines.push('pageerror: ' + err.message); });
  m.page.on('crash', () => { m.errors.push('the page crashed'); m.lines.push('pageerror: the page crashed'); });
  m.page.on('dialog', (d) => { m.errors.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  m.text = () => m.lines.join('\n');
  m.state = async () => { try { return await m.page.evaluate(() => window.dlState); } catch (err) { return 'gone'; } };
  m.alive = async () => (await m.state()) === 'running';
  m.dump = async () => {
    try {
      const b64 = await m.page.evaluate((n) => {
        const bytes = window.dlTest.readFile(n);
        if (!bytes) { return null; }
        let s = '';
        for (let i = 0; i < bytes.length; i += 32768) { s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); }
        return btoa(s);
      }, m.dumpName);
      return b64 === null ? null : Buffer.from(b64, 'base64');
    } catch (err) { return null; }
  };
  m.dumpTics = async () => {
    try { return await m.page.evaluate((n) => { const b = window.dlTest.readFile(n); return b ? Math.floor(b.length / 28) : 0; }, m.dumpName); } catch (err) { return 0; }
  };
  m.quit = async () => { try { await m.page.evaluate(() => window.dlTest.quit()); } catch (err) { /* gone */ } };
  m.waitEnd = async (ms) => {
    const t0 = now();
    while (now() - t0 < ms) { const s = await m.state(); if (s === 'ended' || s === 'error' || s === 'gone') { return s; } await sleep(100); }
    return 'timeout';
  };
  m.exitCode = async () => { try { const x = await m.page.evaluate(() => window.dlExit); return x ? x.code : undefined; } catch (err) { return undefined; } };
  m.net = async () => {
    try {
      return await m.page.evaluate(() => ({ kind: window.dlNet.kind, text: window.dlNet.text, bar: document.getElementById('netbar').textContent, barShown: !document.getElementById('netbar').hidden,
        say: document.getElementById('netsay').textContent, sayShown: !document.getElementById('netsay').hidden }));
    } catch (err) { return null; }
  };
  // what the room panel shows
  m.panel = async () => {
    try {
      return await m.page.evaluate(() => {
        const t = (id) => document.getElementById(id).textContent;
        const shown = !document.getElementById('room').hidden;
        return { shown, role: t('roomrole'), code: t('roomcode'), link: document.getElementById('roomlink').value, linkShown: !document.getElementById('invitebox').hidden,
          count: t('roomcount'), names: t('roomnames'), game: t('roomgame'), copyLabel: t('copylink'), room: window.dlRoom };
      });
    } catch (err) { return null; }
  };
  m.cmd = async (text) => { await m.page.evaluate((x) => { (window.Module.dlCommands = window.Module.dlCommands || []).push(x); }, text); };
  m.kill = async () => { try { await m.context.close(); } catch (err) { /* gone */ } };
  everyMachine.add(m);
  await m.page.goto(m.url);
  await L.waitState(m.page, ['ready', 'nodata', 'error'], 60000);
  m.pageState = await m.state();
  return m;
}

// A native game as tests/net/lib.sh starts one: headless, in a directory of its own.
function startNative(w, name, o) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  const m = { name, kind: 'native', world: w, dir, buf: '', dumpPath: path.join(dir, name + '.bin') };
  const env = Object.assign({}, process.env, { SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' });
  delete env.VNET_IMPAIR;
  const args = ['-home', dir, '-iwad', o.iwad || DOOM1, '-nosound', '-nomusic', '-noendtext', '-skill', '3']
    .concat(o.noRelay ? [] : ['-relay', (o.relayUdp || w.relay.udp)], o.args || [], ['-testdump', m.dumpPath]);
  m.child = spawn(o.game || GAME, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  m.child.stdout.on('data', (d) => { m.buf += d; });
  m.child.stderr.on('data', (d) => { m.buf += d; });
  m.exited = new Promise((r) => m.child.on('exit', (code, sig) => { m.status = code === null ? 'signal ' + sig : code; r(); }));
  m.text = () => m.buf;
  m.alive = async () => m.child.exitCode === null && m.child.signalCode === null;
  m.dump = async () => (fs.existsSync(m.dumpPath) ? fs.readFileSync(m.dumpPath) : null);
  m.dumpTics = async () => (fs.existsSync(m.dumpPath) ? Math.floor(fs.statSync(m.dumpPath).size / REC) : 0);
  m.quit = async () => { try { process.kill(m.child.pid, 'SIGTERM'); } catch (err) { /* gone */ } };
  m.waitEnd = async (ms) => { await Promise.race([m.exited, sleep(ms)]); return m.child.exitCode === null && m.child.signalCode === null ? 'timeout' : 'ended'; };
  m.exitCode = async () => m.child.exitCode;
  m.kill = async () => { try { process.kill(-m.child.pid, 'SIGKILL'); } catch (err) { /* gone */ } };
  everyMachine.add(m);
  return m;
}

async function killAll() {
  for (const m of everyMachine) { try { await m.kill(); } catch (e) { /* gone */ } }
  everyMachine.clear();
  for (const w of Array.from(everyWorld)) { try { await w.close(); } catch (e) { /* gone */ } }
}

// ---- helpers ----------------------------------------------------------------------------------------------------

async function waitFor(fn, ms) {
  const t0 = now();
  for (;;) {
    const v = await fn();
    if (v) { return v; }
    if (now() - t0 > ms) { return null; }
    await sleep(200);
  }
}

const CODE = /^[A-HJ-NP-Z2-9]{6}$/;
function logCode(m) { const r = /vnet: room code ([A-Z2-9]{6}) /.exec(m.text()); return r ? r[1] : ''; }

function compareDumps(a, b, tag) {
  const fa = path.join(tmpRoot, tag + '-a.bin'), fb = path.join(tmpRoot, tag + '-b.bin');
  fs.writeFileSync(fa, a); fs.writeFileSync(fb, b);
  const r = spawnSync('python3', ['-I', DIFF, '--common', fa, fb], { encoding: 'utf8' });
  fs.rmSync(fa, { force: true }); fs.rmSync(fb, { force: true });
  return { ok: r.status === 0, text: (r.stdout + r.stderr).trim().split('\n')[0] };
}
function records(buf) { return buf ? Math.floor(buf.length / REC) : 0; }
function firstTic(buf) { return buf && buf.length >= REC ? buf.readUInt32LE(0) : 0; }
function activity(buf) {
  const rand = new Set(), world = new Set();
  for (let i = 0; i + REC <= buf.length; i += REC) { rand.add(buf.readUInt32LE(i + 8)); world.add(buf.readUInt32LE(i + 20)); }
  return { rand: rand.size, world: world.size };
}

// The machines that play together must stay alive, play PLAY seconds after the last of them joined, and every machine's file
// must equal the host's over the tics both have. `from` (optional) = number of records to leave out at the start of each
// file (an earlier game in the same files).
async function playAndCompare(label, machines, o) {
  o = o || {};
  const host = machines[0];
  const need = (o.minTics || PLAY * TICRATE);
  const ok = await waitFor(async () => {
    for (const m of machines) { if (!(await m.alive())) { return true; } }
    for (const m of machines) { if ((await m.dumpTics()) - ((o.skip && o.skip[m.name]) || 0) < need) { return false; } }
    return true;
  }, (PLAY + 90) * 1000);
  let allAlive = true;
  for (const m of machines) { if (!(await m.alive())) { allAlive = false; } }
  check(allAlive, `${label}: every machine was still running after ${PLAY} s of game time`, machines.map((m) => m.name).join(','));
  const dumps = [];
  for (const m of machines) { const d = await m.dump(); const skip = (o.skip && o.skip[m.name]) || 0; dumps.push(d ? d.subarray(skip * REC) : d); }
  if (SABOTAGE === 'flip' && dumps.length > 1) { const d = Buffer.from(dumps[dumps.length - 1]); if (d.length > 28 * 40) { d[28 * 30 + 12] ^= 1; } dumps[dumps.length - 1] = d; }
  if (process.env.LOBBY_DEBUG && process.env.LOBBY_STATE) {
    for (const m of machines) {
      if (m.kind !== 'browser') { continue; }
      const t = await m.page.evaluate((n) => { const b = window.dlTest.readFile(n + '.state'); return b ? new TextDecoder().decode(b) : ''; }, m.dumpName);
      fs.writeFileSync(path.join(os.tmpdir(), 'lobby-state-' + m.name + '.txt'), t);
    }
  }
  if (process.env.LOBBY_DEBUG) {
    for (let k = 0; k < machines.length; k++) {
      const full = await machines[k].dump(); const runs = []; let st = 0;
      for (let i = 1; full && i <= records(full); i++) { if (i === records(full) || full.readUInt32LE(i * REC) !== full.readUInt32LE((i - 1) * REC) + 1) { runs.push(`${full.readUInt32LE(st * REC)}..${full.readUInt32LE((i - 1) * REC)}`); st = i; } }
      console.log(`  (debug ${machines[k].name}: skip ${(o.skip && o.skip[machines[k].name]) || 0}; runs of tics in the whole file: ${runs.join(' ')})`);
    }
  }
  console.log('  records: ' + machines.map((m, i) => `${m.name} ${records(dumps[i])} (from tic ${firstTic(dumps[i])})`).join(', '));
  if (!(ok && dumps.every((d) => records(d) >= need))) {
    for (const m of machines) { console.log(`  --- ${m.name}'s last lines: ` + m.text().split('\n').slice(-14).join(' | ').slice(-1400)); }
  }
  check(!!ok && dumps.every((d) => records(d) >= need), `${label}: every machine has at least ${PLAY} s of game time (${dumps.map(records).join(', ')} records)`);
  for (let i = 1; i < machines.length; i++) {
    if (!dumps[0] || !dumps[i]) { check(false, `${label}: ${host.name} and ${machines[i].name} have dump files`); continue; }
    const r = compareDumps(dumps[0], dumps[i], label.replace(/\W+/g, '-') + i);
    console.log(`  compare ${host.name} and ${machines[i].name}: ${r.text}`);
    check(r.ok, `${label}: ${host.name} and ${machines[i].name}: every tic both files have is identical`, r.text);
  }
  if (dumps[0]) {
    const act = activity(dumps[0]);
    check(act.rand > 20 && act.world > 3, `${label}: the game was not idle (${act.rand} P_Random states, ${act.world} world states)`);
  }
  const bad = machines.filter((m) => FAULTS.test(m.text()));
  check(bad.length === 0, `${label}: no consistency fault, repair, kick, vnet failure or page error in any log`, bad.map((m) => m.name + ': ' + (FAULTS.exec(m.text()) || [''])[0]).join('; '));
}

// A page in the "ready" state: its start button text, and click it. Returns the label.
async function clickStart(m) {
  const label = await m.page.evaluate(() => document.getElementById('start').textContent);
  await m.page.click('#start');
  m.startedAt = now();
  return label;
}

// The room panel of a hosting page, once the game made its room.
async function waitPanel(m, ms) {
  return waitFor(async () => { const p = await m.panel(); return p && p.shown && CODE.test(p.code) ? p : null; }, ms || 60000);
}
async function waitPlayers(m, n, ms) {
  return waitFor(async () => { const p = await m.panel(); return p && p.shown && p.room && p.room.names.length === n ? p : null; }, ms || 30000);
}

// Both pages of a scenario need the same plumbing in the copied invite link: it is the link the panel shows, plus the plumbing.
function linkWithPlumbing(w, link, name, o) {
  const q = new URLSearchParams();
  const args = ['-nosound'].concat((o && o.args) || [], ['-testdump', name + '.bin'], process.env.LOBBY_STATE ? ['-teststate'].concat(process.env.LOBBY_STATE.split(' ')) : []);
  for (const [k, v] of Object.entries({ test: '1', persist: '0', home: '/work', audio: 'dummy', nolock: '1', raw: '1', iwad: '/doom1.wad', args: JSON.stringify(args) })) { q.set(k, v); }
  return link + '&' + q.toString();
}

// Opens a page at an exact address (the invite link, with the plumbing added).
async function openAt(w, name, url, o) {
  const m = await openPage(w, name, Object.assign({}, o, { query: null, plumbing: false }));
  m.url = url;
  await m.page.goto(url);
  await L.waitState(m.page, ['ready', 'nodata', 'error'], 60000);
  m.pageState = await m.state();
  return m;
}

async function setName(m, text) { await m.page.fill('#playername', text); await m.page.dispatchEvent('#playername', 'change'); }

// ---- the scenarios ----------------------------------------------------------------------------------------------

const SCENARIOS = {};

// A page opened with ?host shows the code and the link; a second page opened with the copied link joins. Dumps identical.
SCENARIOS['page-host-link'] = { desc: '?host: the panel shows the code and the invite link; a page opened from the copied link joins; identical dumps', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { query: 'host' });
  if (!check(A.pageState === 'ready', 'the ?host page got to "ready"', A.pageState)) { return; }
  const online = await A.page.evaluate(() => ({ start: document.getElementById('start').textContent, host: !document.getElementById('hostbtn').hidden && !document.getElementById('online').hidden }));
  check(online.start === 'Host a game', 'the start button of a ?host page says "Host a game"', online.start);
  await setName(A, 'Alice');
  await clickStart(A);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'the panel shows a room code within 60 s', JSON.stringify(await A.panel()))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  const expectLink = `${w.base}?game=doom1.wad&join=${p.code}`;
  check(p.link === expectLink, `the invite link is this page's address with the IWAD's name and the code, and nothing else (${p.link})`, `expected ${expectLink}`);
  check(p.linkShown && /host/i.test(p.role) && /Players: 1 of /.test(p.count), `the host's panel: hosting, "${p.count}"`, JSON.stringify(p));
  check(p.copyLabel === 'Copy invite link', 'the host\'s button copies the invite link');
  // Copy puts the link on the clipboard
  await A.page.click('#copylink');
  const copied = await waitFor(async () => A.page.evaluate(() => window.dlCopied), 3000);
  check(copied === p.link, 'the Copy button copied the link', String(copied));
  const clip = await A.page.evaluate(() => navigator.clipboard.readText().catch((e) => 'ERR ' + e.message));
  check(clip === p.link, 'and the clipboard holds it', clip);
  // The joiner opens the link the panel showed (plus the plumbing)
  const B = await openAt(w, 'B', linkWithPlumbing(w, p.link, 'B'));
  if (!check(B.pageState === 'ready', 'the page opened from the link got to "ready"', B.pageState)) { return; }
  const bs = await B.page.evaluate(() => ({ start: document.getElementById('start').textContent, code: document.getElementById('codefield').value }));
  check(bs.start === 'Join room ' + p.code, 'its start button says which room it joins', bs.start);
  await setName(B, 'Bob');
  await clickStart(B);
  await waitPlayers(A, 2, 60000);
  const pa = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.includes('Bob') && q.room.names.includes('Alice') ? q : null; }, 15000) || await A.panel();
  check(!!pa, 'the host\'s panel counts 2 players after the join', JSON.stringify(await A.panel()));
  await waitPlayers(B, 2, 30000);
  const pb = await waitFor(async () => { const q = await B.panel(); return q && q.room && q.room.names.includes('Bob') && q.room.names.includes('Alice') ? q : null; }, 20000) || await B.panel();
  check(!!pb, 'the joiner\'s panel counts 2 players', JSON.stringify(await B.panel()));
  if (pa && pb) {
    check(pa.room.names.includes('Alice') && pa.room.names.includes('Bob'), 'the host\'s panel lists Alice and Bob', pa.names);
    check(pb.room.names.includes('Alice') && pb.room.names.includes('Bob'), 'the joiner\'s panel lists Alice and Bob', pb.names);
    check(pb.code === p.code && !pb.linkShown && /joined/.test(pb.role) && /Alice/.test(pb.role), `the joiner's panel shows the room code and the host's name (${pb.role})`, JSON.stringify(pb));
    check(pb.copyLabel === 'Copy room code', 'the joiner\'s button copies the room code');
  }
  await playAndCompare('page-host-link', [A, B]);
  await A.quit(); await B.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

// Keyboard only: Tab to the host button and Enter; Tab to the code field, paste a whole invite link, Enter. A bad code is refused with
// a message and starts nothing; a code in lower case works.
SCENARIOS['buttons'] = { desc: 'start-screen buttons, keyboard only; an invite link pasted into the code field; a bad code; a lower-case code', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A');
  if (!check(A.pageState === 'ready', 'page A got to "ready"', A.pageState)) { return; }
  const tabTo = async (m, id, max) => {
    for (let i = 0; i < (max || 8); i++) {
      if ((await m.page.evaluate(() => document.activeElement && document.activeElement.id)) === id) { return i; }
      await m.page.keyboard.press('Tab');
    }
    return (await m.page.evaluate(() => document.activeElement && document.activeElement.id)) === id ? max : -1;
  };
  const menu = (m) => m.page.evaluate(() => ({ lines: Array.from(document.querySelectorAll('#menu .item')).filter((e) => e.checkVisibility()).map((e) => e.textContent.trim()),
    open: Array.from(document.querySelectorAll('#menu details[open]')).map((d) => d.id), at: document.activeElement.textContent.trim() }));
  let seen = await menu(A);
  check(seen.lines.join('|') === 'Single player|Host a game|Join a game|Add-ons|Saved games|Settings' && !seen.open.length && seen.at === 'Single player',
    'the start screen is six lines, all closed, with the focus on the first', JSON.stringify(seen));
  await A.page.keyboard.press('ArrowUp');
  check((await menu(A)).at === 'Settings', 'Up from the first line goes to the last');
  await A.page.keyboard.press('ArrowDown'); await A.page.keyboard.press('ArrowDown'); await A.page.keyboard.press('Enter');
  seen = await menu(A);
  check(seen.at === 'Host a game' && seen.open.join() === 'hostbox' && await L.seen(A.page, '#hostbtn'), 'Down and Enter open "Host a game"', JSON.stringify(seen));
  const n = await tabTo(A, 'hostbtn');
  check(n >= 0 && n <= 6, `Tab reaches the host button (${n} presses from its line)`);
  await setName(A, 'Alice');
  await L.reveal(A.page, '#hostbtn'); await A.page.focus('#hostbtn');
  await A.page.keyboard.press('Enter');
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'Enter on the host button hosts: the panel shows a room code', JSON.stringify(await A.panel()))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  // a page that tries a bad code
  const B = await openPage(w, 'B');
  await L.reveal(B.page, '#hostbtn');
  await L.reveal(B.page, '#codefield');
  seen = await menu(B);
  check(seen.open.join() === 'joinbox', 'opening one line closes the other', JSON.stringify(seen));
  const nb = await tabTo(B, 'codefield');
  check(nb >= 0 && nb <= 2, `Tab reaches the code field (${nb} presses)`);
  await B.page.keyboard.insertText('ABC');
  await B.page.keyboard.press('Enter');
  await sleep(500);
  const bad = await B.page.evaluate(() => ({ starts: window.dlStarts, state: window.dlState, msg: document.getElementById('onlinemsg').textContent, shown: !document.getElementById('onlinemsg').hidden }));
  check(bad.starts === 0 && bad.state === 'ready' && bad.shown && /not a room code/.test(bad.msg), `"ABC" is refused with a message and no game starts (${bad.msg})`, JSON.stringify(bad));
  await L.reveal(B.page, '#codefield'); await B.page.fill('#codefield', 'ABCDEFGH23');
  await B.page.keyboard.press('Enter');
  await sleep(300);
  const bad2 = await B.page.evaluate(() => ({ starts: window.dlStarts, msg: document.getElementById('onlinemsg').textContent }));
  check(bad2.starts === 0 && /not a room code/.test(bad2.msg), 'a code of ten characters, and one with I, O, 0 or 1, are refused too', JSON.stringify(bad2));
  await L.reveal(B.page, '#codefield'); await B.page.fill('#codefield', 'A0I1O1');
  await B.page.keyboard.press('Enter');
  await sleep(300);
  check((await B.page.evaluate(() => window.dlStarts)) === 0, 'and so is a code with 0, 1, I and O in it');
  // the whole invite link, pasted
  await L.reveal(B.page, '#codefield'); await B.page.fill('#codefield', '');
  await L.reveal(B.page, '#codefield'); await B.page.focus('#codefield');
  await setName(B, 'Bob');
  await L.reveal(B.page, '#codefield'); await B.page.focus('#codefield');
  await B.page.keyboard.insertText('  ' + p.link + '  ');
  await B.page.keyboard.press('Enter');
  const pb = await waitFor(async () => { const q = await B.panel(); return q && q.shown && q.code === p.code ? q : null; }, 60000);
  check(!!pb, 'a pasted invite link joins that room', JSON.stringify(await B.panel()));
  // lower case, a bare code
  const C = await openPage(w, 'C');
  await setName(C, 'Cy');
  await L.reveal(C.page, '#codefield'); await C.page.focus('#codefield');
  await C.page.keyboard.insertText(p.code.toLowerCase());
  await C.page.keyboard.press('Enter');
  const pc = await waitFor(async () => { const q = await C.panel(); return q && q.shown && q.code === p.code ? q : null; }, 60000);
  check(!!pc, 'a code typed in lower case joins that room', JSON.stringify(await C.panel()));
  const three = await waitPlayers(A, 3, 60000);
  check(!!three, 'the host\'s panel counts 3 players', JSON.stringify(await A.panel()));
  await playAndCompare('buttons', [A, B, C]);
  await A.quit(); await B.quit(); await C.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000), C.waitEnd(15000)]);
  await w.close();
} };

// Deathmatch, skill 4 and E1M2 chosen on the page reach the game (the panel shows what the game itself reports); a joiner gets the same.
SCENARIOS['host-options'] = { desc: 'deathmatch, skill 4 and another map chosen on the page reach the game; a joiner gets the same', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A');
  if (!check(A.pageState === 'ready', 'the page got to "ready"', A.pageState)) { return; }
  const opts = await A.page.evaluate(() => ({ maps: Array.from(document.getElementById('hostmap').options).map((o) => o.value), skills: document.getElementById('hostskill').options.length, mode: document.getElementById('hostmode').value, skill: document.getElementById('hostskill').value, map: document.getElementById('hostmap').value }));
  check(opts.maps.join(',') === 'E1M1,E1M2,E1M3,E1M4,E1M5,E1M6,E1M7,E1M8,E1M9', `the map list is the IWAD's own (${opts.maps.join(',')})`);
  check(opts.mode === '0' && opts.skill === '3' && opts.map === 'E1M1', 'the defaults: co-op, skill 3, the first map', JSON.stringify(opts));
  await L.reveal(A.page, '#hostmode'); await A.page.selectOption('#hostmode', '1');
  await L.reveal(A.page, '#hostskill'); await A.page.selectOption('#hostskill', '4');
  await L.reveal(A.page, '#hostmap'); await A.page.selectOption('#hostmap', 'E1M2');
  await setName(A, 'Alice');
  await L.click(A.page, '#hostbtn');
  const pa = await waitFor(async () => { const q = await A.panel(); return q && q.shown && q.room && q.room.map === 'E1M2' ? q : null; }, 60000);
  if (!check(!!pa, 'the host\'s game is on E1M2', JSON.stringify(await A.panel()))) { return; }
  check(pa.room.dm !== 0 && pa.room.skill === 4, `the game says deathmatch ${pa.room.dm}, skill ${pa.room.skill}`, JSON.stringify(pa.room));
  check(/Map E1M2/.test(pa.game) && /Deathmatch/.test(pa.game) && /Skill 4/.test(pa.game), `the panel says so: "${pa.game}"`);
  const line = A.text().split('\n').find((l) => /E1M2|e1m2/.test(l)) || '';
  console.log('  (the game printed: ' + line.slice(0, 100) + ')');
  const B = await openAt(w, 'B', linkWithPlumbing(w, pa.link, 'B'));
  await setName(B, 'Bob');
  await clickStart(B);
  const pb = await waitFor(async () => { const q = await B.panel(); return q && q.shown && q.room && q.room.names.length === 2 && q.room.map === 'E1M2' ? q : null; }, 60000);
  check(!!pb, 'the joiner\'s game is on E1M2 with 2 players', JSON.stringify(await B.panel()));
  if (pb) { check(pb.room.dm !== 0 && pb.room.skill === 4, `and says deathmatch, skill 4 (${pb.game})`, JSON.stringify(pb.room)); }
  await playAndCompare('host-options', [A, B]);
  await A.quit(); await B.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

// No relay in config.js: no buttons; ?host and ?join say so and start nothing; a link cannot set a relay.
SCENARIOS['no-relay'] = { desc: 'config.js names no relay: no buttons; ?host and ?join start nothing; a relay in the link is ignored', run: async () => {
  const w = await newWorld({ relay: false });
  const sockets = [];
  const view = async (name, query) => {
    const m = await openPage(w, name, { query, plumbing: false });
    m.page.on('websocket', (ws) => sockets.push(ws.url()));
    await sleep(800);
    return m;
  };
  const read = (m) => m.page.evaluate(() => {
    const vis = (id) => { const e = document.getElementById(id); return !!e && !e.hidden && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    return { state: window.dlState, starts: window.dlStarts, online: vis('online'), host: vis('hostbtn'), join: vis('joinbtn'), start: vis('start'), startText: document.getElementById('start').textContent,
      msg: document.getElementById('onlinemsg').textContent, msgShown: vis('onlinemsg'), plain: vis('plainlink') };
  });
  const noRelayMsg = /no relay is set up|no relay/i;
  const m0 = await view('plain', '');
  const r0 = await read(m0);
  check(r0.state === 'ready' && r0.start && !r0.online && !r0.host && !r0.join, 'no ?host, no relay: "Single player" and no host or join buttons', JSON.stringify(r0));
  for (const [label, q] of [['?host', 'host'], ['?join=ABC234', 'join=ABC234'], ['?join=ABC234&relay=ws://127.0.0.1:1/vnet', 'join=ABC234&relay=ws%3A%2F%2F127.0.0.1%3A1%2Fvnet'], ['?host&relay=ws://127.0.0.1:1/vnet', 'host&relay=ws%3A%2F%2F127.0.0.1%3A1%2Fvnet']]) {
    const m = await view('p' + label.length, q);
    const r = await read(m);
    check(r.state === 'ready' && r.starts === 0 && !r.start && !r.host && !r.join && r.msgShown && noRelayMsg.test(r.msg) && r.plain, `${label}: says no relay is set up, offers no buttons, starts nothing, offers to play on your own (${r.msg.slice(0, 60)}...)`, JSON.stringify(r));
    await m.kill();
  }
  check(sockets.length === 0, 'no page opened a WebSocket (the relay in the link was never tried)', sockets.join(','));
  // the same links against a page whose config.js has a relay: the link's relay is not used
  const w2 = await newWorld();
  const socks2 = [];
  const m2 = await openPage(w2, 'cfg', { query: 'join=ABC234&relay=ws%3A%2F%2F127.0.0.1%3A1%2Fvnet', plumbing: false });
  m2.page.on('websocket', (ws) => socks2.push(ws.url()));
  await sleep(500);
  await m2.page.click('#start');
  await waitFor(async () => { const n = await m2.net(); return n && n.kind === 3; }, 30000);
  check(socks2.length >= 1 && socks2.every((u) => u === w2.relay.ws), `?join=CODE&relay=...: every WebSocket went to config.js's relay (${socks2.join(',')})`, `expected ${w2.relay.ws}`);
  const n2 = await m2.net();
  check(n2 && n2.kind === 3 && /no such room/.test(n2.text), `and the join ends with the relay's own answer ("${n2 && n2.text}")`);
  for (const [label, q] of [['?join=ws://evil.example/vnet', 'join=ws%3A%2F%2Fevil.example%2Fvnet'], ['?join=ABC', 'join=ABC'], ['?join=', 'join='], ['?host&join=ABC234', 'host&join=ABC234']]) {
    const m = await openPage(w2, 'x' + label.length, { query: q, plumbing: false });
    const r = await read(m);
    check(r.state === 'ready' && r.starts === 0 && !r.start && r.msgShown && r.plain, `${label}: refused with a message, nothing started (${r.msg.slice(0, 80)})`, JSON.stringify(r));
    await m.kill();
  }
  await w2.close();
  await w.close();
} };

// ---- the game's own menus and console, by key presses ----------------------------------------------------------

const down = async (m, k, ms) => { await m.page.keyboard.down(k); await sleep(ms || 110); await m.page.keyboard.up(k); await sleep(160); };
async function keys(m, list) { for (const k of list) { await down(m, k); } }
async function typeText(m, text) { for (const ch of text) { await m.page.keyboard.type(ch); await sleep(80); } }
// The game's title screen is up and takes keys (the page was started a moment ago)
async function atTitle(m) {
  await waitFor(async () => /HU_Init/.test(m.text()), 60000);
  await sleep(3500);
}
// Esc, New Game, Multiplayer: the Multiplayer menu (Setup player two is greyed: Down skips it)
const TO_MULTI = ['Escape', 'Enter', 'ArrowDown', 'ArrowDown', 'Enter'];
const CONNECT_SERVER = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'];     // Setup one, Options, Connect Server
const CREATE_SERVER = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'];   // ... Start Server

// Create Server from the Multiplayer menu hosts a room (no page buttons); a native player joins it with -relay and -connect.
SCENARIOS['menu-host'] = { desc: 'Create Server from the game\'s Multiplayer menu hosts a room; a native player joins it', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A');
  if (!check(A.pageState === 'ready', 'the page got to "ready"', A.pageState)) { return; }
  await setName(A, 'Alice');
  await clickStart(A);       // single player: "Single player"
  await atTitle(A);
  check(!/vnet: (creating|room code)/.test(A.text()), 'before the menu: no room (a plain start makes none)');
  await keys(A, TO_MULTI.concat(CREATE_SERVER));
  // the Start Server menu: Map, Skill, Coop/Deathmatch, Monsters, Bots, Wait Players, Wait Timeout, Internet Server, Server Name, Start
  await keys(A, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter']);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'Start in the menu made a room: the panel shows its code', A.text().split('\n').slice(-6).join(' | '))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  check(/vnet: room code [A-Z2-9]{6} /.test(A.text()), 'the game printed the room code on its console');
  check(/the room code is in a message box/.test(A.text()), 'and showed it in a message box');
  check(logCode(A) === p.code, 'the panel and the game say the same code');
  check(/Players: 1 of 8/.test(p.count), 'the panel counts the host', p.count);
  const N = startNative(w, 'N', { args: ['-connect', p.code] });
  const joined = await waitFor(async () => /vnet: joined room/.test(N.text()), 60000);
  check(!!joined, 'a native player joined the menu-made room with -relay and -connect');
  const two = await waitPlayers(A, 2, 60000);
  check(!!two, 'the panel counts 2 players', JSON.stringify(await A.panel()));
  await playAndCompare('menu-host', [A, N]);
  await A.quit(); await N.quit();
  await Promise.all([A.waitEnd(15000), N.waitEnd(15000)]);
  await w.close();
} };

// Connect Server, a room code typed into the menu's field, joins a running browser host's game.
SCENARIOS['menu-join'] = { desc: 'Connect Server: a room code typed into the menu\'s field joins a running game in progress', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { query: 'host' });
  await setName(A, 'Alice');
  await clickStart(A);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'the host has a room', JSON.stringify(await A.panel()))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  // the game runs a while before the second page comes
  await waitFor(async () => (await A.dumpTics()) > 10 * TICRATE, 60000);
  const B = await openPage(w, 'B');
  await setName(B, 'Bob');
  await clickStart(B);
  await atTitle(B);
  await keys(B, TO_MULTI.concat(CONNECT_SERVER));
  // the Connect Server menu: the "Room code" field is the first item: type, then Down to "Join the room", Enter
  await typeText(B, p.code.toLowerCase().slice(0, 3));
  await typeText(B, p.code.slice(3));
  await keys(B, ['ArrowDown', 'Enter']);
  const joined = await waitFor(async () => /vnet: joined room/.test(B.text()), 60000);
  check(!!joined, 'the page joined the running game through the menu (the log says "joined room")', B.text().split('\n').slice(-5).join(' | '));
  const skipB = await B.dumpTics();      // B's file starts with its title screen; the game it joined starts here (no tic runs while it connects)
  const two = await waitPlayers(A, 2, 60000);
  check(!!two, 'the host\'s panel counts 2 players', JSON.stringify(await A.panel()));
  const pb = await waitFor(async () => { const q = await B.panel(); return q && q.shown && q.code === p.code ? q : null; }, 30000);
  check(!!pb, 'the joiner\'s panel shows the room', JSON.stringify(await B.panel()));
  await playAndCompare('menu-join', [A, B], { skip: { B: skipB } });
  await A.quit(); await B.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

// "connect CODE" typed into the console joins; a bad code is refused in the console.
SCENARIOS['console-connect'] = { desc: 'connect CODE typed into the console joins; a bad code and no code are refused there', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { query: 'host' });
  await setName(A, 'Alice');
  await clickStart(A);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'the host has a room', JSON.stringify(await A.panel()))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  const B = await openPage(w, 'B');
  await setName(B, 'Bob');
  await clickStart(B);
  await atTitle(B);
  // The console stays open between the two lines (toggling it twice in a row is not reliable)
  const consoleLine = async (text) => { await typeText(B, text); await down(B, 'Enter'); await sleep(500); };
  await down(B, 'Backquote');
  await sleep(700);
  await consoleLine('connect ABC');
  check(/is not a room code/.test(B.text()), 'a bad code ("connect ABC") is refused in the console: "is not a room code"');
  const nb = await B.net();
  check(nb && nb.kind === 3 && /not a room code/.test(nb.text) && nb.sayShown && /not a room code/.test(nb.say), `and the page says so in plain words ("${nb && nb.say}")`);
  check(!/vnet: (joining|joined)/.test(B.text()), 'and nothing was joined');
  await consoleLine('connect ' + p.code.toLowerCase());
  const joined = await waitFor(async () => /vnet: joined room/.test(B.text()), 60000);
  check(!!joined, '"connect code" (lower case) typed into the console joined the room', B.text().split('\n').slice(-5).join(' | '));
  const skipB = await B.dumpTics();
  const two = await waitPlayers(A, 2, 60000);
  check(!!two, 'the host\'s panel counts 2 players', JSON.stringify(await A.panel()));
  await playAndCompare('console-connect', [A, B], { skip: { B: skipB } });
  await A.quit(); await B.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

// The panel follows joins and leaves; "Leave game" returns to the start screen; a second game in the same page works (as a
// joiner, and as a host), without a reload.
SCENARIOS['panel'] = { desc: 'the panel follows a join and a leave; Leave game returns to the start screen; a second game in the same page, joining and hosting', run: async () => {
  const w = await newWorld();
  const count = (m, re) => (m.text().match(re) || []).length;
  const A = await openPage(w, 'A', { query: 'host' });
  await setName(A, 'Alice');
  await clickStart(A);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'A hosts: the panel shows a room code', JSON.stringify(await A.panel()))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  const named = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.join() === 'Alice' ? q : null; }, 20000) || await A.panel();
  check(/Players: 1 of 8/.test(named.count) && /Alice/.test(named.names), `the panel starts with one player: "${named.count}", ${named.names}`);
  const B = await openAt(w, 'B', linkWithPlumbing(w, p.link, 'B'));
  await setName(B, 'Bob');
  await clickStart(B);
  const two = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.includes('Alice') && q.room.names.includes('Bob') ? q : null; }, 60000);
  check(!!two && /Players: 2 of 8/.test(two.count), `a join: A's panel says "${two && two.count}": ${two && two.names}`, JSON.stringify(await A.panel()));
  await waitFor(async () => (await B.dumpTics()) > 5 * TICRATE, 60000);
  // B leaves with the panel's button
  const t0 = now();
  const leaveCount = await B.dumpTics();     // B's records when it leaves: what B played before the click
  await L.click(B.page, '#leavebtn');
  const leftB = await B.page.evaluate(() => ({ overlay: !document.getElementById('overlay').hidden, online: !document.getElementById('online').hidden, host: document.getElementById('hostbox').checkVisibility(),
    start: !document.getElementById('start').hidden, status: document.getElementById('status').textContent, room: !document.getElementById('room').hidden, state: window.dlState }));
  check(leftB.overlay && leftB.online && leftB.host && !leftB.start && !leftB.room && /left the game/.test(leftB.status) && leftB.state === 'running', 'Leave game: B is back at the start screen ("You left the game."), the game goes on at its title screen, the panel is gone', JSON.stringify(leftB));
  const oneLeft = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.length === 1 ? q : null; }, 30000);
  check(!!oneLeft, `A's panel follows the leave: "${oneLeft && oneLeft.count}" ${((now() - t0) / 1000).toFixed(1)} s after the click (at most 30 s)`, JSON.stringify(await A.panel()));
  check(!!oneLeft && !oneLeft.names.includes('Bob'), 'and Bob is no longer in the list');
  check(/vnet: closed/.test(B.text()), 'B\'s game closed its room (the log says "vnet: closed")');
  // the second game in B's page: join again from the start screen, with the code typed
  await L.reveal(B.page, '#codefield'); await B.page.fill('#codefield', p.code);
  await L.click(B.page, '#joinbtn');
  await waitFor(async () => count(B, /vnet: joined room/g) >= 2, 60000);
  check(count(B, /vnet: joined room/g) === 2, 'B joined a second time without a reload (two "joined room" lines in its log)');
  const skipB = await B.dumpTics();
  const again = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.length === 2 ? q : null; }, 60000);
  check(!!again, `A's panel counts 2 players again: ${again && again.names}`, JSON.stringify(await A.panel()));
  const pb2 = await waitFor(async () => { const q = await B.panel(); return q && q.shown && q.room && q.room.names.length === 2 ? q : null; }, 30000);
  check(!!pb2 && pb2.code === p.code, 'B\'s panel is back, with the same room', JSON.stringify(await B.panel()));
  await playAndCompare('panel (B\'s second game)', [A, B], { skip: { B: skipB }, minTics: 12 * TICRATE });
  {
    // B's first session (its first join to its leave) against A over the tics both have
    const dA = await A.dump(), dB = await B.dump();
    // B's first session: its first join up to its records when Leave was clicked. (The run in the file goes on into B's title screen
    // after the leave, which the host knows nothing of, so it is cut there.)
    const first = runsOfTics(dB)[0];
    const end = Math.min(first[1], leaveCount);
    const r = compareDumps(dA, dB.subarray(first[0] * REC, end * REC), 'panel-first');
    console.log(`  compare A and B's first session (${end - first[0]} records, up to B's records at the click on Leave): ${r.text}`);
    check(end - first[0] > 3 * TICRATE && r.ok, 'panel (B\'s first session): A and B are identical over the tics they share', r.text);
  }
  // A leaves; B is told; A hosts a second game in the same page; B joins it from the start screen
  await L.click(A.page, '#leavebtn');
  const leftA = await A.page.evaluate(() => ({ overlay: !document.getElementById('overlay').hidden, host: document.getElementById('hostbox').checkVisibility(), room: !document.getElementById('room').hidden }));
  check(leftA.overlay && leftA.host && !leftA.room, 'Leave game on the host: A is back at the start screen too', JSON.stringify(leftA));
  const endB = await waitFor(async () => { const n = await B.net(); return n && n.kind === 3 ? n : null; }, 30000);
  check(!!endB && /host ended the game/.test(endB.say), `B is told in plain words: "${endB && endB.say}" (the game says "${endB && endB.text}")`);
  const roomGone = await B.panel();
  check(roomGone && !roomGone.shown, 'and B\'s panel is gone');
  const skipA = await A.dumpTics();
  await L.reveal(A.page, '#hostskill'); await A.page.selectOption('#hostskill', '2');
  await L.click(A.page, '#hostbtn');
  await waitFor(async () => count(A, /vnet: room code/g) >= 2, 60000);
  const code2 = (A.text().match(/vnet: room code ([A-Z2-9]{6})/g) || []).pop().slice(-6 - ' (you are'.length - 0).slice(0, 6);
  const p2 = await waitFor(async () => { const q = await A.panel(); return q && q.shown && q.room && q.room.names.length === 1 ? q : null; }, 60000);
  check(!!p2 && p2.code !== p.code && /Skill 2/.test(p2.game), `A hosts a second game in the same page: a new room ${p2 && p2.code} (not ${p.code}), skill 2`, JSON.stringify(await A.panel()));
  if (!p2) { return; }
  const skipA2 = skipA;
  await B.page.click('#playagain');
  await L.reveal(B.page, '#codefield'); await B.page.fill('#codefield', p2.link);      // the invite link, pasted
  await L.click(B.page, '#joinbtn');
  await waitFor(async () => count(B, /vnet: joined room/g) >= 3, 60000);
  const skipB3 = await B.dumpTics();
  const three = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.length === 2 ? q : null; }, 60000);
  check(!!three, `B joined A's second room: A's panel counts 2 again`, JSON.stringify(await A.panel()));
  await playAndCompare('panel (A\'s second game)', [A, B], { skip: { A: skipA2 === undefined ? 0 : (await firstRecordOfLastRun(A)), B: skipB3 }, minTics: 12 * TICRATE });
  await A.quit(); await B.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

// The runs of consecutive tics in a dump file: [[first record, end record], ...] (a new game, or a join, starts a run)
function runsOfTics(d) {
  const out = []; let st = 0;
  const n = records(d);
  for (let i = 1; i <= n; i++) { if (i === n || d.readUInt32LE(i * REC) !== d.readUInt32LE((i - 1) * REC) + 1) { out.push([st, i]); st = i; } }
  return out;
}

// The index of the first record of the last game in a machine's dump (the tic counter restarts when a new game begins: the last
// place where a tic is not the one after the one before it)
async function firstRecordOfLastRun(m) {
  const d = await m.dump();
  let first = 0;
  for (let i = 1; d && i * REC + 4 <= d.length; i++) { if (d.readUInt32LE(i * REC) !== d.readUInt32LE((i - 1) * REC) + 1) { first = i; } }
  return first;
}

function closedStats(text) {
  const c = /vnet: closed \(([^,]+), room ([A-Z2-9-]+)\): sent (\d+) datagrams.*?received (\d+);/.exec(text);
  const l = /largest datagram sent (\d+) bytes \(packet type (\d+)\)/.exec(text);
  return { closed: !!c, received: c ? +c[4] : 0, largest: l ? +l[1] : 0, type: l ? +l[2] : -1 };
}

// ---- the failures of section D ------------------------------------------------------------------------------------

// Waits for the page of m to show a network game that ended (kind 3); returns { secs, net } or null. The line must hold `raw` (the
// game's own words, in the bar and in window.dlNet) and the plain line (#netsay) must match `plainRe`.
async function expectEnd(m, label, raw, plainRe, bound) {
  const t0 = now();
  const n = await waitFor(async () => { const x = await m.net(); return x && x.kind === 3 ? x : null; }, bound * 1000 + 2000);
  const secs = (now() - t0) / 1000;
  check(!!n && secs <= bound, `${label}: the page shows the failure within ${bound} s (${n ? secs.toFixed(1) + ' s' : 'never'})`, JSON.stringify(await m.net()));
  if (!n) { return null; }
  check(raw.test(n.text) && raw.test(n.bar) && n.barShown, `${label}: the game's own line is in the drawer ("${n.bar.replace(/\n/g, ' ').slice(0, 100)}")`, `expected ${raw}`);
  check(n.sayShown && plainRe.test(n.say), `${label}: and in plain words: "${n.say}"`, `expected ${plainRe}`);
  check(!/Creating a room|Joining a room/.test(n.bar), `${label}: no stale "connecting" state`);
  return Object.assign({ secs }, n);
}

SCENARIOS['failures'] = { desc: 'every failure of section D: its game line and its plain words on the page, in a time bound; no WAD is ever sent', run: async () => {
  // ---- no relay: the console of a game on a page with no relay
  {
    const w = await newWorld({ relay: false });
    const A = await openPage(w, 'norelay', { plumbing: true });
    await clickStart(A);
    await atTitle(A);
    await down(A, 'Backquote'); await sleep(700);
    await typeText(A, 'connect ABC234'); await down(A, 'Enter'); await sleep(500);
    await typeText(A, 'host'); await down(A, 'Enter'); await sleep(500);
    check(/This page offers no online games/.test(A.text()), 'no relay: "connect CODE" and "host" in the console of a page without a relay say so (the game\'s log)');
    const n = await A.net();
    check(n && n.kind === 3 && /no relay is set up/.test(n.text) && n.sayShown && /no relay/.test(n.say), `no relay: the page says so: "${n && n.say}"`, JSON.stringify(n));
    check(!/vnet: (creating|joining)/.test(A.text()), 'no relay: no room was made and none was joined');
    await w.close();
  }
  // ---- a relay that cannot be reached
  {
    const w = await newWorld({ relay: 'ws://127.0.0.1:1/vnet' });
    const A = await openPage(w, 'dead', { query: 'host' });
    await clickStart(A);
    await expectEnd(A, 'relay unreachable (hosting)', /cannot create a room on relay/, /relay cannot be reached/, 15);
    const B = await openPage(w, 'dead2', { query: 'join=ABC234' });
    await clickStart(B);
    await expectEnd(B, 'relay unreachable (joining)', /cannot join room ABC234 on relay/, /relay cannot be reached/, 15);
    await w.close();
  }
  // ---- no such room
  {
    const w = await newWorld();
    const B = await openPage(w, 'noroom', { query: 'join=ABC234' });
    await clickStart(B);
    await expectEnd(B, 'no such room', /no such room/, /no room with that code/, 10);
    await w.close();
  }
  // ---- the room is full (the relay's member limit is 2)
  {
    const w = await newWorld({ relayArgs: ['-max-members', '2'] });
    const A = await openPage(w, 'A', { query: 'host' });
    await clickStart(A);
    const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
    if (!check(!!p, 'room full: the host has a room', JSON.stringify(await A.panel()))) { return; }
    check(/of 2/.test((await A.panel()).count), `room full: the panel says the room takes 2 ("${(await A.panel()).count}")`);
    const B = await openAt(w, 'B', linkWithPlumbing(w, p.link, 'B'));
    await clickStart(B);
    const two = await waitPlayers(A, 2, 60000);
    check(!!two, 'room full: the second player is in');
    const C = await openAt(w, 'C', linkWithPlumbing(w, p.link, 'C'));
    await clickStart(C);
    await expectEnd(C, 'room full', /room is full/, /room is full/, 10);
    const still = await A.panel();
    check(still && still.shown && still.room.names.length === 2, 'room full: the game in the room is not disturbed (2 players)', JSON.stringify(still));
    // ---- the host left (a clean quit): B is told at once
    const tq = now();
    await A.quit();
    await expectEnd(B, 'host left (it quit)', /Server has Shutdown/, /host ended the game/, 10);
    await w.close();
  }
  // ---- kicked, and the server refuses the join (the most players)
  {
    const w = await newWorld();
    const A = await openPage(w, 'A', { query: 'host' });
    await setName(A, 'Alice');
    await clickStart(A);
    const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
    const B = await openAt(w, 'B', linkWithPlumbing(w, p.link, 'B'));
    await setName(B, 'Bob');
    await clickStart(B);
    await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.includes('Bob') ? q : null; }, 60000);
    await A.cmd('kick Bob');
    await expectEnd(B, 'kicked', /kicked by the server/, /removed you from the game/, 15);
    const gone = await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.length === 1 ? q : null; }, 20000);
    check(!!gone, 'kicked: the host\'s panel loses Bob', JSON.stringify(await A.panel()));
    // the most players: sv_maxplayers 1
    await A.cmd('sv_maxplayers 1');
    await sleep(800);
    const C = await openAt(w, 'C', linkWithPlumbing(w, p.link, 'C'));
    await clickStart(C);
    await expectEnd(C, 'the server refuses (the most players)', /refuses connection: Maximum players reached/, /game is full: it allows at most 1 player\./, 15);
    check(/refuses connection/.test(C.text()), 'the server refuses: the game\'s own log says "refuses connection"');
    await w.close();
  }
  // ---- the relay is lost during a game; the host vanishes (its tab closes)
  {
    const w = await newWorld();
    const A = await openPage(w, 'A', { query: 'host' });
    await clickStart(A);
    const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
    const B = await openAt(w, 'B', linkWithPlumbing(w, p.link, 'B'));
    await clickStart(B);
    await waitPlayers(A, 2, 60000);
    await waitFor(async () => (await A.dumpTics()) > 5 * TICRATE, 60000);
    await A.kill();           // the host's tab closes: the page says goodbye, so this is known at once (brief 21; without it: netplay.js frozen-host, members.js old-relay)
    await expectEnd(B, 'host vanished (its tab closed)', /The host has left the game/, /The host left, so the game is over\./, 5);
    await w.close();
  }
  {
    const w = await newWorld();
    const A = await openPage(w, 'A', { query: 'host' });
    await clickStart(A);
    const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
    await waitFor(async () => (await A.dumpTics()) > 3 * TICRATE, 60000);
    await w.relay.stop();       // the relay goes away
    await expectEnd(A, 'relay lost', /relay session ended|relay went silent|session closed/, /connection to the relay was lost/, 30);
    await w.close();
  }
  // ---- another game version: a native host with NETWORK_VERSION 99 against this build
  {
    execFileSync(path.join(root, 'tests', 'web', 'build-test-variant.sh'), ['version'], { stdio: ['ignore', 'inherit', 'inherit'] });
    const OTHER = path.join(root, 'build', 'native-v99', 'bin', 'doomlegacy');
    const w = await newWorld();
    const N = startNative(w, 'N99', { game: OTHER, args: ['-server', '1', '-warp', '1', '1'] });
    const code = await waitFor(async () => logCode(N), 60000);
    if (check(!!code, 'different version: the native host (NETWORK_VERSION 99) has a room', N.text().slice(-300))) {
      const B = await openPage(w, 'B', { query: 'join=' + code });
      await clickStart(B);
      const e = await expectEnd(B, 'different version (browser joins a version 99 host)', /Incompatible client/, /Different game version/, 15);
      check(/Incompatible client: legacy \d+ net 32, this is legacy \d+ net 99/.test(N.text()), 'different version: the host\'s own log names both versions (net 32, net 99)', (/Incompatible client[^\n]*/.exec(N.text()) || [''])[0]);
      // and the other way: the browser hosts, the version 99 build joins and is refused with the same words
      const A = await openPage(w, 'A', { query: 'host' });
      await clickStart(A);
      const pa = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
      const N2 = startNative(w, 'N99b', { game: OTHER, args: ['-connect', pa.code] });
      await waitFor(async () => /refuses connection/.test(N2.text()), 30000);
      check(/Server \d+ refuses connection: Incompatible client/.test(N2.text()), 'different version: a version 99 joiner of a browser host is refused with "Incompatible client"', N2.text().split('\n').slice(-4).join(' | '));
      check(/Incompatible client: legacy \d+ net 99, this is legacy \d+ net 32/.test(A.text()), 'and the browser host\'s log says so');
      check(((await A.panel()) || {}).shown && (await A.panel()).room.names.length === 1, 'and the game in the room is not disturbed');
    }
    await w.close();
  }
  // ---- other game data: Freedoom 1 against DOOM1.WAD (no file is sent), then a native host with a PWAD (brief 07: a browser takes PWADs)
  {
    const w = await newWorld();
    const A = await openPage(w, 'A', { query: 'host', args: ['-v'] });
    await clickStart(A);
    const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
    const F = await openAt(w, 'F', linkWithPlumbing(w, p.link, 'F').replace('iwad=%2Fdoom1.wad', 'iwad=%2Ffreedoom1.wad'));
    await clickStart(F);
    const eF = await expectEnd(F, 'other game data (Freedoom 1 against DOOM1.WAD)', /Different game data: the host plays doom1\.wad and you have freedoom1\.wad/, /You cannot join this game: the host plays doom1\.wad and you have freedoom1\.wad\. Both players need the same game file/, 20);
    check(!!eF && eF.say !== eF.text, 'other game data: the plain line says it in other words than the game\'s line under it');
    check(/You cannot connect to this server|Different game data/.test(F.text()), 'other game data: the joiner\'s log says which file differs');
    check(!/TEST: file sent|Requested file/.test(F.text() + A.text()), 'other game data: no file was requested or sent (neither log has a "TEST: file sent" line)');
    check(((await A.panel()) || {}).shown && (await A.panel()).room.names.length === 1, 'and the game in the room is not disturbed');
    // another file of the same name (bugs.md L95): one byte of a demo differs
    const other = Buffer.from(fs.readFileSync(DOOM1));
    other[other.length >> 1] ^= 1;
    w.ds.set('/v2/doom1.wad', () => ({ body: other, type: 'application/octet-stream' }));
    const G = await openAt(w, 'G', linkWithPlumbing(w, p.link, 'G').replace('iwad=%2Fdoom1.wad', 'iwad=%2Fv2%2Fdoom1.wad'));
    await clickStart(G);
    await expectEnd(G, 'another version of the same game file', /Different game data: you have another version of doom1\.wad than the host\. Both players need the same file/, /another version of doom1\.wad than the host.*open Settings/, 20);
    const dir = path.join(tmpRoot, 'v2'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'doom1.wad'), other);
    const N = startNative(w, 'Nv2', { iwad: path.join(dir, 'doom1.wad'), args: ['-connect', p.code] });
    check(!!(await waitFor(async () => /another version of doom1\.wad than the host/.test(N.text()), 30000)), 'and a native joiner is told the same', N.text().split('\n').slice(-4).join(' | '));
    check((await A.panel()).room.names.length === 1, 'neither got into the room');
    await w.close();
  }
  {
    // a native host that plays with a PWAD: a browser joiner has none and (since brief 07) takes it from the host, and only it
    const pwad = path.join(tmpRoot, 'tiny.wad');
    const lump = Buffer.alloc(6000, 7);   // big enough that a transfer shows as 1,100-byte file fragments
    const head = Buffer.alloc(12); head.write('PWAD', 0); head.writeInt32LE(1, 4); head.writeInt32LE(12 + lump.length, 8);
    const entry = Buffer.alloc(16); entry.writeInt32LE(12, 0); entry.writeInt32LE(lump.length, 4); entry.write('TESTLMP1', 8);
    fs.writeFileSync(pwad, Buffer.concat([head, lump, entry]));
    const w = await newWorld();
    const N = startNative(w, 'Npwad', { args: ['-v', '+showmessages', '4', '-file', pwad, '-server', '1', '-warp', '1', '1'] });
    const code = await waitFor(async () => logCode(N), 60000);
    if (check(!!code, 'a PWAD: the native host has a room', N.text().slice(-300))) {
      const B = await openPage(w, 'B', { query: 'join=' + code });
      await clickStart(B);
      const inRoom = await waitPlayers(B, 2, 60000);
      check(!!inRoom, 'a PWAD: the browser joiner, which has none, takes it from the host and is in the room', JSON.stringify(await B.net()));
      const fileSize = await B.page.evaluate(() => { const b = window.dlTest.readFile('/work/DOWNLOAD/tiny.wad'); return b ? b.length : -1; });
      check(fileSize === 6000 + 12 + 16, 'a PWAD: tiny.wad arrived whole in the joiner\'s DOWNLOAD directory', String(fileSize));
      const got = await B.page.evaluate(() => { const b = window.dlTest.readFile('/work/DOWNLOAD/tiny.wad'); return b ? Array.from(b.subarray(0, 4)).map((c) => String.fromCharCode(c)).join('') + ':' + b.length : ''; });
      check(got === 'PWAD:6028', 'a PWAD: the file is the host\'s (it starts with PWAD, 6,028 bytes)', got);
      const dl = await B.page.evaluate(() => window.dlTest.listFiles('/work/DOWNLOAD'));
      check(JSON.stringify(dl) === JSON.stringify(['tiny.wad']), 'a PWAD: and tiny.wad is all that came (no IWAD, no other file)', JSON.stringify(dl));
      await sleep(1500);
      await N.quit();
      await N.waitEnd(10000);
      const cs = closedStats(N.text());
      check(cs.closed && cs.largest === 1100, `a PWAD: the host's largest datagram was ${cs.largest} bytes: the 6,000-byte file left as 1,100-byte fragments`, N.text().split('\n').slice(-3).join(' | '));
    }
    await w.close();
  }
  // ---- a native client whose legacy.wad is not the page's (one byte added): it asks the browser host for the file (a PWAD by its header), which never sends legacy.wad; it is answered
  {
    const dir = path.join(tmpRoot, 'modified');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(GAME, path.join(dir, 'doomlegacy'));
    fs.chmodSync(path.join(dir, 'doomlegacy'), 0o755);
    fs.writeFileSync(path.join(dir, 'legacy.wad'), Buffer.concat([fs.readFileSync(path.join(path.dirname(GAME), 'legacy.wad')), Buffer.from([0])]));
    const w = await newWorld();
    const A = await openPage(w, 'A', { query: 'host' });
    await clickStart(A);
    const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
    const M = startNative(w, 'M', { game: path.join(dir, 'doomlegacy'), args: ['-connect', p.code] });
    const t0 = now();
    const got = await waitFor(async () => /refuses connection: The host does not send legacy\.wad: use the same version of the game/.test(M.text()), 30000);
    check(!!got, `a client with a different legacy.wad is answered, with the reason, not left waiting (${((now() - t0) / 1000).toFixed(1)} s)`, M.text().split('\n').slice(-4).join(' | '));
    check(await M.alive(), 'and its game is still running, at its title screen');
    check(((await A.panel()) || {}).room && (await A.panel()).room.names.length === 1, 'and the browser host still has one player');
    await w.close();
  }
  // ---- a hostile client asks a host for the IWAD (a throwaway build: DL_TEST_ASK_FOR_IWAD): no host may send it
  {
    execFileSync(path.join(root, 'tests', 'web', 'build-test-variant.sh'), ['hostile'], { stdio: ['ignore', 'inherit', 'inherit'] });
    const HOSTILE = path.join(root, 'build', 'native-hostile', 'bin', 'doomlegacy');
    // files the client was sent: everything in its home but its own config and log
    const received = (m, name) => { try { return execFileSync('find', [m.dir, '-name', name, '-size', '+0'], { encoding: 'utf8' }).trim(); } catch (e) { return ''; } };
    // 1. a browser host: the IWAD never leaves it
    {
      const w = await newWorld();
      const A = await openPage(w, 'A', { query: 'host', args: ['-v'] });
      await clickStart(A);
      const p = await waitPlayers(A, 1, 60000) || await waitPanel(A, 60000);
      const H = startNative(w, 'H', { game: HOSTILE, args: ['-connect', p.code] });
      await waitFor(async () => /vnet: joined room/.test(H.text()), 60000);
      await sleep(12000);
      check(!received(H, 'doom1.wad'), 'a hostile client asks a browser host for the IWAD: it received no doom1.wad', received(H, 'doom1.wad'));
      check(!/TEST: file sent/.test(A.text()), 'and the browser host never started to send a file (no "TEST: file sent" line)');
      check(/refuses connection: The host does not send the IWAD doom1\.wad: use your own copy/.test(H.text()), 'and the client was answered, with the reason (not left waiting)', (/refuses[^\n]*/.exec(H.text()) || [''])[0]);
      await H.quit(); await H.waitEnd(10000);
      const cs = closedStats(H.text());
      check(cs.closed && cs.received > 0 && cs.received < 3000, `and the client received only ${cs.received} datagrams in all (a 4 MB IWAD is about 3,800 fragments of 1,100 bytes)`, H.text().split('\n').slice(-3).join(' | '));
      check(await A.alive() && ((await A.panel()) || {}).shown, 'and the browser host went on');
      await w.close();
    }
    // 2. a native host with a PWAD: the PWAD is served as upstream does, the IWAD never
    {
      const pwad = path.join(tmpRoot, 'tiny2.wad');
      const lump = Buffer.alloc(6000, 9);
      const head = Buffer.alloc(12); head.write('PWAD', 0); head.writeInt32LE(1, 4); head.writeInt32LE(12 + lump.length, 8);
      const entry = Buffer.alloc(16); entry.writeInt32LE(12, 0); entry.writeInt32LE(lump.length, 4); entry.write('TESTLMP2', 8);
      fs.writeFileSync(pwad, Buffer.concat([head, lump, entry]));
      const w = await newWorld();
      const N = startNative(w, 'Nh', { args: ['-v', '-file', pwad, '-server', '1', '-warp', '1', '1'] });
      const code = await waitFor(async () => logCode(N), 60000);
      if (check(!!code, 'a native host with a PWAD has a room', N.text().slice(-300))) {
        // the hostile client asks for the IWAD: refused, with the reason, and it gets no doom1.wad
        const H = startNative(w, 'Hn', { game: HOSTILE, args: ['-connect', code] });
        await waitFor(async () => /refuses connection: The host does not send the IWAD/.test(H.text()), 40000);
        check(/refuses connection: The host does not send the IWAD doom1\.wad: use your own copy/.test(H.text()), 'a native host refuses the IWAD whatever sv_download_files says, and the client is answered with the reason', (/refuses[^\n]*/.exec(H.text()) || [''])[0]);
        check(!received(H, 'doom1.wad'), 'and the client has no doom1.wad', received(H, 'doom1.wad'));
        check(/asked for the IWAD, doom1\.wad: not sent/i.test(N.text()), 'and the host\'s log says it refused', (/Client[^\n]*IWAD[^\n]*/.exec(N.text()) || [''])[0]);
        // an ordinary client that lacks the PWAD is sent it, as upstream does
        const L = startNative(w, 'Ln', { args: ['-connect', code] });
        await waitFor(async () => received(L, 'tiny2.wad'), 40000);
        await sleep(2000);
        check(!!received(L, 'tiny2.wad'), 'a native host serves its PWAD to a client that lacks it, as upstream does (tiny2.wad arrived)', received(L, 'tiny2.wad'));
        check(!received(L, 'doom1.wad'), 'and that client got no IWAD');
      }
      await w.close();
    }
  }
} };

// 04b's L82: a process that has played a game and then joins a room whose host refuses the join (it was too slow) must end with the
// refusal's message, not hang. The joiner plays a single-player game first (the console's `map`), then types `connect CODE`.
SCENARIOS['refused-after-game'] = { desc: 'a page that played a single-player game joins a host that refuses it (-testjoinwait 1, lat=600): it ends with the refusal, no hang', run: async () => {
  const w = await newWorld();
  const N = startNative(w, 'N', { args: ['-server', '1', '-warp', '1', '1', '-testjoinwait', '1'] });
  const code = await waitFor(async () => logCode(N), 60000);
  if (!check(!!code, 'the native host (-testjoinwait 1) has a room', N.text().slice(-300))) { return; }
  const B = await openPage(w, 'B', { query: 'impair=lat%3D600' });
  await clickStart(B);
  await atTitle(B);
  await B.cmd('map e1m1');      // the page's command queue: a single-player game
  await sleep(6000);
  const played = await B.dumpTics();
  check(played > 100, `B played a single-player game first (${played} tics in its dump)`);
  await B.cmd('exitgame');
  await sleep(800);
  await B.cmd('connect ' + code);
  const t0 = now();
  const n = await waitFor(async () => { const x = await B.net(); return x && x.kind === 3 ? x : null; }, 45000);
  if (!n) { await B.page.locator('#canvas').screenshot({ path: '/tmp/refused.png' }); console.log('  (B log: ' + B.text().split('\n').slice(-12).join(' / ').slice(-900) + ')'); }
  check(!!n, `the join ends on the page with a message, not a hang (${n ? ((now() - t0) / 1000).toFixed(1) + ' s' : 'never'})`, JSON.stringify(await B.net()));
  if (n) {
    console.log(`  (the page says: "${n.say}" / the game: "${n.text.replace(/\n/g, ' ').slice(0, 120)}")`);
    check(n.text.length > 0 && n.barShown, 'the game\'s line is under the picture', n.text);
  }
  check((await B.state()) === 'running', 'and the page is still running (the game is at its title screen, not frozen)');
  const alive = await B.page.evaluate(() => new Promise((r) => { const t = performance.now(); requestAnimationFrame(() => r(performance.now() - t)); })).catch(() => -1);
  check(alive >= 0 && alive < 2000, `the page answers (a frame in ${Math.round(alive)} ms)`);
  check(await N.alive(), 'and the host went on (still running)');
  await B.quit(); await N.quit();
  await w.close();
} };

// Fix round 1, must-fix 2: a join while a title-screen demo plays used to desync silently (the demo's settings stayed): mobjs
// differed 12 to 20 tics after the join. The page sits at its title screen for 40 s (the demo sequence runs), then joins by the console's
// `connect CODE`; then it leaves, waits 40 s at the title again, and joins as a second game from the start screen.
SCENARIOS['join-at-title'] = { desc: 'join after 40 s at the title screen, with a demo playing: by the console, and as a second game after Leave; identical dumps', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { query: 'host' });
  await setName(A, 'Alice');
  await clickStart(A);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'the host has a room', JSON.stringify(await A.panel()))) { return; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  const B = await openPage(w, 'B', { args: ['-v'] });      // -v: the game says when a demo starts
  await setName(B, 'Bob');
  await clickStart(B);
  await atTitle(B);
  await sleep(40000);
  const demos = (B.text().match(/Demo version/g) || []).length;
  check(demos >= 1, `B has been at its title screen for 40 s and a demo played (${demos} demo start${demos === 1 ? '' : 's'} in its log)`);
  await down(B, 'Backquote'); await sleep(700);
  await typeText(B, 'connect ' + p.code.toLowerCase()); await down(B, 'Enter');
  await waitFor(async () => /vnet: joined room/.test(B.text()), 60000);
  const skip1 = await B.dumpTics();
  await waitPlayers(A, 2, 60000);
  await playAndCompare('join-at-title (the console)', [A, B], { skip: { B: skip1 }, minTics: 15 * TICRATE });
  // Leave, 40 s at the title, join again from the start screen
  await L.click(B.page, '#leavebtn');
  await sleep(40000);
  const demos2 = (B.text().match(/Demo version/g) || []).length;
  check(demos2 > demos, `B waited 40 s at its title screen again and another demo played (${demos2} starts in all)`);
  await L.reveal(B.page, '#codefield'); await B.page.fill('#codefield', p.code);
  await L.click(B.page, '#joinbtn');
  await waitFor(async () => (B.text().match(/vnet: joined room/g) || []).length >= 2, 60000);
  const skip2 = await B.dumpTics();
  await waitFor(async () => { const q = await A.panel(); return q && q.room && q.room.names.length === 2 ? q : null; }, 60000);
  await playAndCompare('join-at-title (a second game after Leave)', [A, B], { skip: { B: skip2 }, minTics: 15 * TICRATE });
  await A.quit(); await B.quit();
  await Promise.all([A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

// A player's name is a console argument and a game argument: "-server" in the field, or stored from an earlier visit, must not
// become an option (it made a plain "Single player" host a public room); a stored value that is not valid is empty.
SCENARIOS['name-safety'] = { desc: 'a name that starts with - or + is refused, and a stored one is ignored: nothing hosts a room', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { init: "try { localStorage.setItem('dlName', '-server'); } catch (e) {}" });
  const f = await A.page.evaluate(() => ({ name: document.getElementById('playername').value }));
  check(f.name === '', `a stored name "-server" is ignored (the field holds "${f.name}")`);
  await setName(A, '-server');
  const msg = await A.page.evaluate(() => ({ text: document.getElementById('onlinemsg').textContent, shown: !document.getElementById('onlinemsg').hidden, valid: document.getElementById('playername').validity.valid }));
  check(msg.shown && /must not start with a dash/.test(msg.text), `typing "-server" gives a message ("${msg.text.slice(0, 60)}")`, JSON.stringify(msg));
  await clickStart(A);
  await sleep(9000);
  const created = /vnet: (creating a room|room code)/.test(A.text());
  const args = await A.page.evaluate(() => document.getElementById('testinfo').textContent);
  check(!created, 'a plain "Single player" with that name made no room', A.text().split('\n').slice(-4).join(' | '));
  check(!/"\+name"|"-server"/.test(args), 'and the game was given neither +name nor -server', args.slice(0, 200));
  // "+name" the same, a valid name works
  const B = await openPage(w, 'B', { init: "try { localStorage.setItem('dlName', 'Alice_1'); } catch (e) {}" });
  const g = await B.page.evaluate(() => document.getElementById('playername').value);
  check(g === 'Alice_1', `a stored valid name is kept ("${g}")`);
  await setName(B, '+host');
  const m2 = await B.page.evaluate(() => document.getElementById('onlinemsg').textContent);
  check(/must not start with a dash/.test(m2), 'a name starting with + is refused too');
  await w.close();
} };

// Fix round 1, should-fix 4: `host` with a map that does not exist changed nothing, and the next host works.
SCENARIOS['host-bad-map'] = { desc: 'the console\'s host with a map that does not exist says so and changes nothing; the next host works', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A');
  await setName(A, 'Alice');
  await clickStart(A);
  await atTitle(A);
  await down(A, 'Backquote'); await sleep(700);
  await typeText(A, 'host deathmatch 4 nosuchmap'); await down(A, 'Enter'); await sleep(1500);
  check(/there is no map 'nosuchmap' in this game: nothing started/.test(A.text()), 'host with a map that does not exist says so (the game\'s log)', A.text().split('\n').slice(-3).join(' | '));
  check(!/vnet: (creating|room code)/.test(A.text()), 'and made no room');
  await typeText(A, 'host coop 3 e1m2'); await down(A, 'Enter');
  const p = await waitFor(async () => { const q = await A.panel(); return q && q.shown && q.room && q.room.map === 'E1M2' ? q : null; }, 60000);
  check(!!p, 'the next host (E1M2) works: it made a room on E1M2', JSON.stringify(await A.panel()));
  await w.close();
} };

// Fix round 2, item 2: `connect` that fails must leave a running single-player game as it is (native; -testcmd types the command).
SCENARIOS['connect-fails-in-game'] = { desc: 'a connect to an address the driver cannot make, typed in a single-player level, leaves the level running (native)', run: async () => {
  const w = await newWorld();
  // with a relay "connect node" is an address the driver cannot make (the failure is in Command_connect, not in the room)
  const N = startNative(w, 'N', { noRelay: true, args: ['-warp', '1', '1', '-testcmd', '60', 'connect 256.1.1.1'] });
  const findAt = (d) => { if (!d) { return -1; } for (let i = 0; (i + 1) * REC <= d.length; i++) { if (d.readUInt32LE(i * REC) === 60) { return i; } } return -1; };
  // the dump starts with the title screen's records: wait for 12 s of records after the command's tic
  await waitFor(async () => { const d = await N.dump(); const a = findAt(d); return a > 0 && records(d) - a > 12 * TICRATE; }, 90000);
  const d = await N.dump();
  const at = findAt(d);
  check(at > 0, 'the game ran past tic 60, where the command is typed');
  console.log('  (dump: ' + records(d) + ' records, tic 60 at ' + at + ')');
  const after = d.subarray(at * REC);
  let levelRecords = 0;
  for (let i = 0; i + REC <= after.length; i += REC) { if (after.readUInt32LE(i + 20) !== 0) { levelRecords++; } }     // world word: 0 outside a level
  check(records(after) > 8 * TICRATE && levelRecords === records(after), `all ${records(after)} records after the command are in the level (${levelRecords} with a world state): the level was not ended`, String(levelRecords));
  console.log('  (N log: ' + N.text().split('\n').slice(-8).join(' / ').slice(-500) + ')');
  check(await N.alive(), 'and the game is still running');
  await N.quit();
  await w.close();
} };

// The relay's public page (vnet 0.7): a relay with -rooms, asked at /rooms.json as a visitor's browser asks for /rooms.
const withPage = (w) => ['-rooms', '-rooms-link-sites', 'http://' + w.origin];
async function listed(w) { return (await (await fetch(w.relay.ws.replace(/^ws:/, 'http:').replace(/\/vnet$/, '/rooms.json'))).json()).rooms; }
// The rooms on the page, once `ok` accepts them (null: it never did)
async function untilListed(w, ok, ms) { return waitFor(async () => { const r = await listed(w); return ok(r) ? r : null; }, ms || 30000); }
const publicBoxes = (m) => m.page.evaluate(() => ({ start: document.getElementById('publicbox').checked, startShown: !document.getElementById('publicrow').hidden, room: document.getElementById('roompublicbox').checked,
  roomShown: !document.getElementById('roompublic').hidden, say: document.getElementById('roompublicsay').textContent, words: document.getElementById('publicrow').textContent.trim() }));
const saysOf = (m, re) => waitFor(async () => { const b = await publicBoxes(m); return re.test(b.say) ? b : null; }, 20000);

SCENARIOS['public-room'] = { desc: 'a hosted game is on the relay\'s public page; its Join link joins; the box, the console and Leave game take it off', run: async () => {
  const w = await newWorld({ relayArgs: withPage });
  const A = await openPage(w, 'A', { query: 'host' });
  let b = await publicBoxes(A);
  check(b.startShown && b.start && /anyone can see it and join/i.test(b.words), 'the start screen has the box, ticked, and it says that anyone can join', JSON.stringify(b));
  await setName(A, 'Alice');
  check((await listed(w)).length === 0, 'nothing is on the page before the game is hosted');
  await clickStart(A);
  const p = await waitPanel(A, 60000);
  if (!check(!!p, 'A hosts', JSON.stringify(await A.panel()))) { return; }
  let r = await untilListed(w, (x) => x.length === 1 && /E1M1/.test(x[0].info) && !!x[0].join_url);
  if (!check(!!r, 'the room is on the relay\'s page', JSON.stringify(await listed(w)))) { return; }
  console.log('  (' + JSON.stringify(r[0]) + ')');
  check(r[0].code === p.code && r[0].game === 'Doom Legacy' && r[0].players === 1 && r[0].max_players === 8, 'with its code, the game and 1 of 8 players', JSON.stringify(r[0]));
  check(r[0].info === 'Doom shareware, E1M1, co-op, skill 3', 'and the game data, map, mode and skill; no player\'s name', r[0].info);
  check(r[0].join_url === p.link, 'the Join link is the invite link', r[0].join_url + ' / ' + p.link);
  b = await saysOf(A, /^It is shown\.$/);
  check(!!b && b.roomShown && b.room, 'the room panel says "It is shown."', JSON.stringify(await publicBoxes(A)));
  const B = await openAt(w, 'B', linkWithPlumbing(w, r[0].join_url, 'B'));
  await setName(B, 'Bob');
  await clickStart(B);
  check(!!(await waitPlayers(A, 2, 60000)), 'the page\'s Join link joins the game', JSON.stringify(await A.panel()));
  check(!!(await untilListed(w, (x) => x.length === 1 && x[0].players === 2)), 'and the page counts 2 players');
  check(!(await publicBoxes(B)).roomShown, 'a joiner has no such box: it is the host\'s to say');
  await L.click(A.page, '#roompublicbox');
  check(!!(await untilListed(w, (x) => x.length === 0, 10000)), 'unticked in the room panel: it is off the page', JSON.stringify(await listed(w)));
  await sleep(1500);
  b = await publicBoxes(A);
  check(!b.room && !b.start && b.say === '', 'and both boxes stay unticked', JSON.stringify(b));
  await A.cmd('sv_public 1');
  check(!!(await untilListed(w, (x) => x.length === 1)), 'sv_public 1 in the console: it is back');
  check((await publicBoxes(A)).room, 'and the box is ticked again');
  await A.cmd('sv_allownewplayers 0');
  check(!!(await untilListed(w, (x) => x.length === 0)) && !!(await saysOf(A, /allows no new players/)), 'it is off while the game lets nobody in, and the panel says why', JSON.stringify(await publicBoxes(A)));
  await A.cmd('sv_allownewplayers 1');
  check(!!(await untilListed(w, (x) => x.length === 1)), 'and back after that');
  await playAndCompare('public-room', [A, B]);
  await L.click(A.page, '#leavebtn');
  check(!!(await untilListed(w, (x) => x.length === 0, 10000)), 'Leave game takes it off the page');
  await w.close();
} };

// A visitor whose browser has another game than the room's (bugs.md L159). The site offers doom1.wad.
SCENARIOS['join-game'] = { desc: 'the link names the host\'s IWAD: a visitor with another one is asked for their copy before joining; the browser\'s copies; a URL there is ignored', run: async () => {
  const w = await newWorld({ relayArgs: withPage });
  const FD2 = path.join(L.root, 'testdata', 'freedoom2.wad'), D1 = path.join(L.root, 'testdata', 'doom1.wad');
  const A = await openPage(w, 'A', { query: 'host', iwad: '/freedoom2.wad' });
  await setName(A, 'Alice');
  await clickStart(A);
  const p = await waitPanel(A, 60000);
  if (!check(!!p, 'A hosts Freedoom 2', JSON.stringify(await A.panel()))) { return; }
  const r = await untilListed(w, (x) => x.length === 1 && !!x[0].join_url);
  const link = `${w.base}?game=freedoom2.wad&join=${p.code}`;
  check(!!r && r[0].join_url === link && p.link === link, 'the relay\'s Join link and the invite link both name freedoom2.wad', JSON.stringify([r, p.link]));

  const visit = async (name, query, context) => {
    const m = await openPage(w, name, { query, iwad: '', context });
    m.status = () => m.page.evaluate(() => document.getElementById('status').textContent);
    m.data = () => m.page.evaluate(() => window.dlData);
    m.shown = (id) => m.page.evaluate((i) => { const e = document.getElementById(i); return e.checkVisibility(); }, id);
    m.pick = async (f) => {
      const before = await m.status();
      await m.page.setInputFiles('#pick', f);
      await waitFor(async () => (await m.state()) === 'ready' || ((await m.state()) === 'nodata' && (await m.status()) !== before), 30000);
      return m.state();
    };
    return m;
  };
  const q = link.split('?')[1];
  const B = await visit('B', q);
  let s = await B.status();
  check(B.pageState === 'nodata' && /The room is played with freedoom2\.wad \(Freedoom: Phase 2\), which is not in this browser and not on this site/.test(s) && s.includes(p.code),
    'a visitor without it is told so and asked for their copy, before joining', s);
  check(!(await B.shown('start')) && !(await B.shown('retry')) && (await B.shown('pickwrap')) && (await B.shown('plainlink')), 'with the button to choose a file, or to play alone; none to join yet');
  check((await B.pick(D1)) === 'nodata' && /doom1\.wad.* is doom1\.wad \(Doom shareware\), and the room is played with freedoom2\.wad/.test(await B.status()), 'another game\'s file is refused', await B.status());
  check((await B.pick(FD2)) === 'ready' && (await B.data()).name === 'freedoom2.wad', 'the right file is taken', await B.status());
  check(/Join room/i.test(await B.page.evaluate(() => document.getElementById('start').textContent)), 'and the page offers to join the room');
  await setName(B, 'Bob');
  await clickStart(B);
  check(!!(await waitPlayers(A, 2, 60000)), 'B joins', JSON.stringify(await A.panel()));
  await playAndCompare('join-game', [A, B]);
  await B.page.close();

  const C = await visit('C', q, B.context);
  check(C.pageState === 'ready' && (await C.data()).name === 'freedoom2.wad' && (await C.data()).from === 'cache', 'the next time the browser has it', JSON.stringify(await C.data()));
  const D = await visit('D', '', B.context);
  check(D.pageState === 'ready' && (await D.data()).name === 'doom1.wad' && (await D.data()).source === 'download', 'a visit without a link still starts the site\'s game', JSON.stringify(await D.data()));
  await L.reveal(D.page, '#codefield'); await D.page.fill('#codefield', link);
  await L.click(D.page, '#joinbtn');
  check(!!(await waitFor(async () => (await D.state()) === 'ready' && (await D.data()).name === 'freedoom2.wad', 20000)), 'the link pasted into "Join a game" gets the room\'s game too', JSON.stringify(await D.data()));

  // The other way round: a person whose own copy is Freedoom 2, and a link to a game of the site's doom1.wad
  const E = await visit('E', '');
  await E.pick(FD2);
  await E.page.close();
  const F = await visit('F', 'game=doom1.wad&join=' + p.code, E.context);
  check(F.pageState === 'ready' && (await F.data()).name === 'doom1.wad' && (await F.data()).source === 'download', 'a link to a game of the site\'s IWAD gets that one', JSON.stringify(await F.data()));
  await F.page.close();
  const G = await visit('G', '', E.context);
  check((await G.data()).name === 'freedoom2.wad' && (await G.data()).source === 'local', 'and the person\'s own choice is kept', JSON.stringify(await G.data()));
  await G.pick(D1);
  await G.page.close();
  const H = await visit('H', q, E.context);
  check(H.pageState === 'ready' && (await H.data()).name === 'freedoom2.wad', 'a file picked before the present one is still there for its rooms', JSON.stringify(await H.data()));

  w.ds.reset();
  const evil = `http://localhost:${w.ds.port}/evil/doom2.wad`;
  const I = await visit('I', 'game=' + encodeURIComponent(evil) + '&join=' + p.code);
  check(I.pageState === 'ready' && (await I.data()).name === 'doom1.wad' && !w.ds.log.some((x) => /evil/.test(x.path)), 'an address in place of the name is ignored, nothing is fetched from it', JSON.stringify(await I.data()));

  // A file with a name of the player's own never gets into a link
  w.ds.set('/my-secret.wad', { body: fs.readFileSync(FD2) });
  const J = await openPage(w, 'J', { query: 'host', iwad: '/my-secret.wad' });
  await clickStart(J);
  const pj = await waitPanel(J, 60000);
  const rj = pj && await untilListed(w, (x) => x.some((y) => y.code === pj.code && y.join_url));
  const lj = rj && rj.find((y) => y.code === pj.code).join_url;
  check(!!rj && !/secret/.test(lj + pj.link) && lj.endsWith('join=' + pj.code), 'a file name of the player\'s own is in no link', JSON.stringify([lj, pj && pj.link]));
  for (const m of [B, C, D, E, F, G, H, I]) { check(m.errors.length === 0, `no page error (${m.name})`, m.errors.join('; ')); }
  await w.close();
} };

SCENARIOS['public-room-off'] = { desc: 'who is not on the relay\'s page: a box unticked, config.js "never", a desktop host who did not ask; and relays without the page or the link', run: async () => {
  let w = await newWorld({ relayArgs: withPage, config: (t) => t.replace("publicRooms: 'on'", "publicRooms: 'off'") });
  const host = async (world, name) => { const m = await openPage(world, name, { query: 'host' }); const b = await publicBoxes(m); await clickStart(m); await waitPanel(m, 60000); await waitPlayers(m, 1, 30000); return [m, b]; };
  let [A, b] = await host(w, 'A');
  check(b.startShown && !b.start, "publicRooms: 'off': the box is there, not ticked", JSON.stringify(b));
  const N = startNative(w, 'N', { args: ['-server', '1', '-warp', '1', '1'] });
  await waitFor(async () => logCode(N), 30000);
  await sleep(4000);
  check(!!logCode(N) && (await listed(w)).length === 0, 'neither that game nor a desktop host\'s who did not ask is on the page', JSON.stringify(await listed(w)));
  const N2 = startNative(w, 'N2', { args: ['-server', '1', '-warp', '1', '2', '+sv_public', '1'] });
  const r = await untilListed(w, (x) => x.length === 1 && /E1M2/.test(x[0].info));      // (the map comes with the level)
  check(!!r && r[0].code === logCode(N2) && !r[0].join_url, 'a desktop host with "Internet Server" on (sv_public) is, with its code and no link', JSON.stringify(r));
  check(!!(await waitFor(async () => /vnet: this room is public: anyone can join/.test(N2.text()), 5000)), 'and the game says so');
  check(![A, N, N2].some((m) => /master server/i.test(m.text())), 'nobody asked the old master server', [A, N, N2].map((m) => (/.*master server.*/i.exec(m.text()) || [''])[0]).join('; '));
  await w.close();

  w = await newWorld({ relayArgs: withPage, config: (t) => t.replace("publicRooms: 'on'", "publicRooms: 'never'") });
  [A, b] = await host(w, 'A');
  await A.cmd('sv_public 1');
  await sleep(4000);
  check(!b.startShown && !(await publicBoxes(A)).roomShown && (await listed(w)).length === 0, "publicRooms: 'never': no box, and nothing on the page, also after sv_public 1", JSON.stringify(await listed(w)));
  await w.close();

  w = await newWorld({ relayArgs: ['-rooms', '-rooms-link-sites', 'https://other.example.org'] });
  [A] = await host(w, 'A');
  check(!!(await saysOf(A, /without a link/)) && !!(await untilListed(w, (x) => x.length === 1 && !x[0].join_url)), 'a relay that does not allow links to this site: shown without one, and the panel says so', JSON.stringify(await publicBoxes(A)));
  await w.close();

  w = await newWorld();
  [A] = await host(w, 'A');
  check(!!(await saysOf(A, /has not confirmed it/)), 'a relay without the page: the panel says it is not confirmed', JSON.stringify(await publicBoxes(A)));
  check(await A.alive() && !FAULTS.test(A.text()), 'and the game goes on');
  await w.close();
} };

// The report behind bugs.md L144: a co-op game with a desktop host, a player in a page who plays for a while, whose connection
// is lost (the page stands still for longer than the 15 s timeout, as a phone's does when its network changes), and who joins
// again: from the same page, and then from a new one. Everybody runs, shoots and dies (-testplay), so that the savegame of the
// join is one of a game that has been played, and each of the two games after it must be the host's.
SCENARIOS['rejoin-after-play'] = { desc: 'a player whose connection was lost after a minute of real play joins again, from the same page and from a new one: identical dumps, no repair', run: async (r) => {
  const w = await newWorld();
  const N = startNative(w, 'N', { args: ['-server', '1', '-warp', '1', '1', '-testplay', String(100 + r)] });
  const code = await waitFor(async () => logCode(N), 60000);
  if (!check(!!code, 'the desktop host has a room', N.text().slice(-300))) { return; }
  // the run of tics that began at the host's tic `from` or later: the game after the join (the title screen's tics start at 1)
  const gameFrom = async (m, from) => {
    const d = await m.dump(), run = d && runsOfTics(d).pop();
    return run && d.readUInt32LE(run[0] * REC) >= from ? d.subarray(run[0] * REC, run[1] * REC) : Buffer.alloc(0);
  };
  const lastTic = async (m) => { const d = await m.dump(); return d.readUInt32LE((records(d) - 1) * REC); };
  const joined = (m, n) => waitFor(async () => (m.text().match(/vnet: joined room/g) || []).length >= n, 60000);
  const B = await openPage(w, 'B', { args: ['-testplay', String(200 + r)] });
  await clickStart(B);
  await atTitle(B);
  await B.cmd('connect ' + code);
  check(await joined(B, 1), 'B joined');
  await sleep(60000);
  const before = await B.dumpTics();
  check(await B.alive() && before > 40 * TICRATE, `B played for a minute (${before} records)`);
  await B.page.evaluate(() => { const t = performance.now(); while (performance.now() - t < 20000) { /* no network, no frames */ } });
  const n = await waitFor(async () => { const x = await B.net(); return x && x.kind === 3 ? x : null; }, 20000);
  check(!!n, `B stood still for 20 s and lost the connection: "${n && n.say}"`, JSON.stringify(await B.net()));
  const fromB = await lastTic(N);
  await B.cmd('connect ' + code);
  check(await joined(B, 2), 'B joined again, in the same page');
  const again = async (m, from, label) => {
    const t0 = now();
    const began = await waitFor(async () => records(await gameFrom(m, from)) > 0, 60000);
    console.log(`  ${m.name} plays ${((now() - t0) / 1000).toFixed(1)} s after it joined the room`);
    if (!began) {
      const d = await m.dump();
      console.log(`  (${m.name}: runs ${JSON.stringify(runsOfTics(d))}, last tic ${await lastTic(m)}, wanted from ${from}; the host's last tic ${await lastTic(N)})`);
      for (const x of [N, m]) { console.log(`  --- ${x.name}: ` + x.text().split('\n').slice(-16).join(' | ').slice(-1600)); }
    }
    await waitFor(async () => records(await gameFrom(m, from)) > 25 * TICRATE, 60000);
    const dM = await gameFrom(m, from), dN = await N.dump();
    const c = compareDumps(dN, dM, label.replace(/ /g, '-'));
    console.log(`  compare the host and ${m.name}'s game after the join (${records(dM)} records from tic ${firstTic(dM)}): ${c.text}`);
    check(began && records(dM) > 25 * TICRATE && c.ok, `${label}: after the join every tic is the host's`, c.text);
  };
  await again(B, fromB, 'the same page');
  await B.kill();
  const C = await openPage(w, 'C', { args: ['-testplay', String(300 + r)] });
  await clickStart(C);
  await atTitle(C);
  const fromC = await lastTic(N);
  await C.cmd('connect ' + code);
  check(await joined(C, 1), 'C joined, from a new page');
  await again(C, fromC, 'a new page');
  const bad = /consistency (fault|failure)|is out of step|Out of step|Repair:|Client repair|Consistency failure|savegame failed|pageerror/i;
  check(![N, B, C].some((m) => bad.test(m.text())), 'no fault and no repair in any log', [N, B, C].map((m) => m.name + ': ' + (bad.exec(m.text()) || [''])[0]).join('; '));
  check(await N.alive(), 'the host is still running');
  await w.close();
} };


// ---- staying in a game (brief 15, web/stay.js) ----------------------------------------------------------------------

// A page whose connection to the relay a test can lose: dlNetLoss.cut() closes the sockets (the relay session ends at once),
// dlNetLoss.deaf(true) leaves them open with nothing going either way (a phone that has changed networks).
// The screen's wake lock is counted: dlAwake is how many are held.
const LOSSY = () => {
  const Real = window.WebSocket, all = [];
  let deaf = false;
  window.WebSocket = class extends Real {
    constructor(...a) { super(...a); this.dlOld = false; all.push(this);
      this.addEventListener('message', (e) => { if (this.dlOld) { e.stopImmediatePropagation(); } }); }
    send(d) { if (!this.dlOld) { super.send(d); } }
  };
  window.dlNetLoss = {
    cut: () => { for (const s of all) { s.close(); } },
    deaf: (now) => { deaf = now; for (const s of all) { s.dlOld = deaf; } },     // only the sockets there are: a new one works
  };
  window.dlAwake = 0; window.dlAwakeAsked = 0;
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async (type) => {
    if (type !== 'screen') { throw new Error('not a screen lock'); }
    window.dlAwake++; window.dlAwakeAsked++;
    const l = new EventTarget();
    let held = true;
    l.release = async () => { if (held) { held = false; window.dlAwake--; l.dispatchEvent(new Event('release')); } };
    window.dlAwakeLast = l;
    return l;
  } } });
};
const stay = (m) => m.page.evaluate(() => ({ stay: window.dlStay, awake: window.dlAwake, asked: window.dlAwakeAsked, back: window.dlRejoined || 0,
  shown: !document.getElementById('rejoin').hidden, line: document.getElementById('rejoinsay').textContent,
  now: !document.getElementById('rejoinnow').hidden, stop: !document.getElementById('rejoinstop').hidden }));

// Bob in the native host's room, with a game of his own to lose. Returns the room code.
async function bobIn(w, N, B) {
  const code = await waitFor(async () => logCode(N), 60000);
  await setName(B, 'Bob');
  await clickStart(B);
  await atTitle(B);
  await B.cmd('connect ' + code);
  await waitPlayers(B, 2, 60000);
  return code;
}
// after a loss: Bob's page is in the room again by itself, `n` times now
async function bobBack(B, n, ms) {
  return waitFor(async () => { const s = await stay(B), p = await B.panel(); return s.back >= n && p && p.shown && p.room && p.room.names.includes('Bob') ? s : null; }, ms);
}
async function sameAfter(label, N, B) {
  const last = async () => { const d = await B.dump(), run = d && runsOfTics(d).pop(); return run ? d.subarray(run[0] * REC, run[1] * REC) : Buffer.alloc(0); };
  await waitFor(async () => records(await last()) > 8 * TICRATE, 40000);
  const b = await last(), c = compareDumps(await N.dump(), b, label.replace(/ /g, '-'));
  check(records(b) > 8 * TICRATE && c.ok, `${label}: every tic after it is the host's (${records(b)} records)`, c.text);
}

for (const kind of ['cut', 'silent']) {
  SCENARIOS['stay-' + kind] = { desc: kind === 'cut' ? 'the connection to the relay breaks: the page joins the room again by itself, twice, with the player\'s things'
    : 'the connection goes silent, as a phone\'s that changes networks: the page joins again by itself; the host closes the old one', run: async () => {
    const w = await newWorld();
    const N = startNative(w, 'N', { args: ['-server', '1', '-warp', '1', '1', '-testarm'] });
    const B = await openPage(w, 'B', { init: LOSSY, args: ['-testarm'] });
    const code = await bobIn(w, N, B);
    const s0 = await stay(B);
    check(s0.stay.code === code && !s0.shown && s0.awake === 1, 'in the room: the page remembers it, says nothing, and keeps the screen on', JSON.stringify(s0));
    await waitFor(async () => (await B.dumpTics()) > 8 * TICRATE, 40000);
    for (let n = 1; n <= (kind === 'cut' ? 2 : 1); n++) {
      await B.page.evaluate((k) => { if (k === 'cut') { window.dlNetLoss.cut(); } else { window.dlNetLoss.deaf(true); } }, kind);
      const lost = await waitFor(async () => { const s = await stay(B); return s.shown ? s : null; }, 40000);
      check(!!lost && lost.line.includes(code) && lost.stop, `loss ${n}: the page says that it joins again: "${lost && lost.line}"`, JSON.stringify(await B.net()));
      const t0 = now();
      const back = await bobBack(B, n, 40000);
      check(!!back, `Bob is in the room again by himself, ${((now() - t0) / 1000).toFixed(1)} s later`, JSON.stringify([await stay(B), await B.net()]));
      if (!back) { console.log(B.text().split('\n').slice(-25).join('\n')); console.log(N.text().split('\n').slice(-25).join('\n')); break; }
      check(!back.shown && back.awake === 1, 'the line is gone and the screen is kept on again', JSON.stringify(back));
      const seat = await waitFor(async () => (N.text().match(/got a seat at gametic \d+: health (\d+), (\d+) weapons/g) || [])[n - 1], 20000);
      check(!!seat && +/health (\d+)/.exec(seat)[1] > 100, `he has his things: ${seat}`);
      await sameAfter('loss ' + n, N, B);
    }
    const names = (await B.panel()).room.names;
    check(names.filter((x) => x === 'Bob').length === 1, `one Bob in the room (${names.join(', ')})`);
    if (kind === 'silent') { check((N.text().match(/player 1 removed/g) || []).length === 1, 'the host let the old one go, once', N.text().slice(-600)); }
    check(!/Repair:|consistency fault|out of step/i.test(N.text() + B.text()), 'nothing was out of step');
    await w.close();
  } };
}

SCENARIOS['stay-not'] = { desc: 'the page does not join again after a kick, after Leave game, after Stop, when the host ends the game, or when the room is gone', run: async () => {
  const w = await newWorld();
  let k = 0;
  const pair = async () => {
    const i = ++k;
    const N = startNative(w, 'N' + i, { args: ['-server', '1', '-warp', '1', '1'].concat(i === 1 ? ['-testcmd', '1000', 'kick Bob'] : []) });
    const B = await openPage(w, 'B' + i, { init: LOSSY });
    const code = await bobIn(w, N, B);
    return { N, B, code };
  };
  const quiet = async (B, what) => {
    await sleep(6000);
    const s = await stay(B), n = await B.net();
    check(!s.shown && s.stay.code === '' && s.back === 0 && s.awake === 0 && n.kind !== 2, `${what}: the page does not join again, and lets the screen sleep ("${n.say}")`, JSON.stringify([s, n]));
  };
  const [a, b] = await Promise.all([pair(), pair()]), [c, d] = await Promise.all([pair(), pair()]);
  await Promise.all([
    (async () => {
      const n = await waitFor(async () => { const x = await a.B.net(); return x.kind === 3 ? x : null; }, 60000);
      check(!!n && /removed you/i.test(n.say), `kicked by the host: "${n && n.say}"`);
      await quiet(a.B, 'a kick');
    })(),
    (async () => { await b.B.page.evaluate(() => document.getElementById('leavebtn').click()); await quiet(b.B, 'Leave game'); })(),
    (async () => {
      await c.B.page.evaluate(() => { window.DlStay.waits([30]); window.dlNetLoss.cut(); });
      const s = await waitFor(async () => { const x = await stay(c.B); return x.shown ? x : null; }, 30000);
      check(!!s && s.now && s.stop, 'a lost connection has "Join now" and "Stop"', JSON.stringify(s));
      const p = await c.B.page.evaluate(() => { const r = document.getElementById('rejoin').getBoundingClientRect(), g = document.getElementById('canvas').getBoundingClientRect(); return { top: r.top, bottom: g.bottom, act: document.activeElement.id }; });
      check(p.top >= p.bottom - 1 && p.act !== 'rejoinnow' && p.act !== 'rejoinstop', 'the line is under the picture and does not take the keys', JSON.stringify(p));
      await c.B.page.click('#rejoinstop');
      await quiet(c.B, 'Stop');
    })(),
    (async () => { await d.N.quit(); await waitFor(async () => (await d.B.net()).kind !== 2, 40000); await sleep(8000); await quiet(d.B, 'the host ended the game'); })(),
  ]);
  // the host's machine dies while Bob is out: the tries end with the relay's answer
  const e = await pair();
  await e.B.page.evaluate(() => { window.DlStay.waits([3]); window.dlNetLoss.cut(); });
  await e.N.kill();
  const end = await waitFor(async () => { const s = await stay(e.B), n = await e.B.net(); return !s.shown && s.stay.code === '' && n.kind === 3 ? n : null; }, 90000);
  check(!!end && end.sayShown, `the room is gone: the page stops and says so: "${end && end.say}"`, JSON.stringify([await stay(e.B), await e.B.net()]));
  check(![a, b, c, d, e].some((x) => x.B.errors.length), 'no page error', [a, b, c, d, e].map((x) => x.B.errors.join()).join());
  await w.close();
} };


// ---- the problem report (brief 16, web/report.js) and the saved games (brief 17, web/saves.js) ------------------------

async function downloadFrom(m, click) {
  const [d] = await Promise.all([m.page.waitForEvent('download', { timeout: 25000 }).catch(() => null), click()]);
  if (!d) { return null; }
  return { name: d.suggestedFilename(), path: await d.path() };
}

SCENARIOS['report'] = { desc: 'a page goes out of step on purpose: the host\'s button gives a file with both parts and the tic; a joiner\'s has its own; after the game has ended there is one from the page', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { args: ['-warp', '1', '1'] });
  await setName(A, 'Alice');
  await L.click(A.page, '#hostbtn');
  const p = await waitPanel(A, 60000);
  if (!check(!!p, 'the host has a room')) { return; }
  const B = await openPage(w, 'B', { args: ['-testdesync', '500'] });
  await setName(B, 'Bob');
  check(await B.page.evaluate(() => document.getElementById('reportrow').hidden), 'no report button before there was an online game');
  await clickStart(B);
  await atTitle(B);
  await B.cmd('connect ' + p.code);
  check(!!(await waitPlayers(B, 2, 60000)), 'B joined');
  const bad = await waitFor(async () => { const t = await A.page.evaluate(() => document.getElementById('reportsay').textContent); return /had a problem/.test(t) ? t : null; }, 60000);
  check(!!bad, `the host's page says so beside the button: "${bad}"`);
  await waitFor(async () => /The problem report is in/.test(A.text()), 30000);     // B's part has come by itself
  const d = await downloadFrom(A, () => L.click(A.page, '#reportbtn'));
  const t = d ? fs.readFileSync(d.path, 'utf8') : '';
  check(!!d && /^doom-problem-report-\d{8}-\d{4}\.txt$/.test(d.name), `the button gives a file: ${d && d.name}, ${t.length} bytes`);
  const on = /out of step on purpose at gametic (\d+)/.exec(B.text()), at = /of Bob and the host's problem 1: the same until tic (\d+), different at (\d+): random numbers/.exec(t);
  check(!!on && !!at && Math.abs(+at[2] - on[1]) <= 1, `it names the tic: ${at && at[0]}`, on && on[0]);
  check(/=== Text \d, from Bob/.test(t) && (t.match(/^page: Mozilla/gm) || []).length >= 2 && /page event: .*network game 2/.test(t), 'it has both browsers\' parts, with the pages\' own events');
  check(!/127\.0\.0\.1/.test(t), 'and no network address', (/.*127\.0\.0\.1.*/.exec(t) || [''])[0]);
  const act = await A.page.evaluate(() => document.activeElement.id);
  check(act === 'canvas', 'the game has the keys again', act);
  const db = await downloadFrom(B, () => L.click(B.page, '#reportbtn'));
  const tb = db ? fs.readFileSync(db.path, 'utf8') : '';
  check(/reason: out of step with the host/.test(tb) && /machine: client, browser/.test(tb), 'the joiner\'s button gives the joiner\'s own part');
  await B.quit(); await B.waitEnd(15000);
  const de = await downloadFrom(B, () => L.click(B.page, '#reportbtn'));
  const te = de ? fs.readFileSync(de.path, 'utf8') : '';
  check(/From the page only/.test(te) && /page: Mozilla/.test(te) && te.length > 1500, `after the game has ended the page still makes one (${te.length} bytes)`);
  check(!A.errors.length && !B.errors.length, 'no page error', A.errors.concat(B.errors).join('; '));
  await w.close();
} };

SCENARIOS['saves'] = { desc: 'a co-op game is saved, downloaded, added in another browser and hosted from there: Bob, who joins, has his things; the list and the files that are refused', run: async () => {
  const w = await newWorld();
  const A = await openPage(w, 'A', { args: ['-testarm'] });
  check(await A.page.evaluate(() => document.getElementById('hostsavewrap').hidden && !document.getElementById('savesbox').hidden), 'with no saved game there is no "Start from", but the box to add one');
  await setName(A, 'Alice');
  await L.click(A.page, '#hostbtn');
  const p = await waitPanel(A, 60000);
  if (!check(!!p, 'the host has a room')) { return; }
  const B = await openPage(w, 'B', { args: ['-testarm'] });
  await setName(B, 'Bob');
  await clickStart(B);
  await atTitle(B);
  await B.cmd('connect ' + p.code);
  check(!!(await waitPlayers(A, 2, 60000)), 'Bob joined');
  const t0 = await A.dumpTics();
  await waitFor(async () => (await A.dumpTics()) > t0 + 200, 30000);
  await A.cmd('save 5 "with Bob"');
  await sleep(1500);
  await A.page.evaluate(() => document.getElementById('leavebtn').click());
  const s = await waitFor(async () => { const x = await A.page.evaluate(() => ({ list: (window.dlSaves || []).map((v) => [v.slot, v.map, v.name]), box: !document.getElementById('savesbox').hidden })); return x.box && x.list.length ? x : null; }, 10000);
  check(!!s && JSON.stringify(s.list) === '[[5,"E1M1","with Bob"]]', 'after Leave game the start screen lists it', JSON.stringify(s));
  await A.page.click('#savesbox summary');
  const d = await downloadFrom(A, () => L.click(A.page, '#savelist button'));
  if (!check(!!d && d.name === 'doom-E1M1-with-Bob.dsg' && fs.statSync(d.path).size > 5000, `Download gives ${d && d.name}`)) { return; }
  const file = path.join(tmpRoot, 'from-friend.dsg'), junk = path.join(tmpRoot, 'junk.dsg');
  fs.copyFileSync(d.path, file); fs.writeFileSync(junk, Buffer.from('not a saved game'));
  // the same page goes on from it: the game is running
  await L.reveal(A.page, '#hostsave'); await A.page.selectOption('#hostsave', '5');
  await L.click(A.page, '#hostbtn');
  const again = await waitFor(async () => /TEST: loaded: 0 Alice \d+ 9/.test(A.text()), 60000);
  check(!!again, 'the page that has it hosts from it again: Alice has her weapons', A.text().split('\n').slice(-8).join(' | '));
  await A.kill(); await B.kill();
  // another browser
  const C = await openPage(w, 'C');
  await C.page.click('#savesbox summary');
  await C.page.setInputFiles('#savepick', junk);
  const no = await waitFor(async () => C.page.evaluate(() => document.getElementById('savemsg').textContent), 5000);
  check(/junk\.dsg is not a Doom Legacy saved game/.test(no), `a file that is none is refused: "${no}"`);
  await C.page.setInputFiles('#savepick', file);
  const yes = await waitFor(async () => { const x = await C.page.evaluate(() => document.getElementById('savemsg').textContent); return /Added/.test(x) ? x : null; }, 5000);
  check(!!yes, `the downloaded one is added: "${yes}"`);
  await L.reveal(C.page, '#hostsave'); await C.page.selectOption('#hostsave', { index: 1 });
  const dis = await C.page.evaluate(() => ['hostmode', 'hostskill', 'hostmap'].every((id) => document.getElementById(id).disabled));
  check(dis, 'the saved game says the map, the skill and the mode');
  if (process.env.LOBBY_SHOT) { await C.page.screenshot({ path: path.join(process.env.LOBBY_SHOT, 'saves.png') }); }
  await setName(C, 'Alice');
  await L.click(C.page, '#hostbtn');
  const pc = await waitPanel(C, 60000);
  const loaded = await waitFor(async () => /TEST: loaded: 0 Alice \d+ 9/.test(C.text()), 60000);
  check(!!pc && !!loaded, 'hosting from it: a room, and Alice has her weapons', C.text().split('\n').slice(-8).join(' | '));
  const D = await openPage(w, 'D');
  await setName(D, 'Bob');
  await clickStart(D);
  await atTitle(D);
  await D.cmd('connect ' + pc.code);
  const seat = await waitFor(async () => /got a seat at gametic \d+: health (\d+), (\d+) weapons/.exec(D.text()), 60000);
  check(!!seat && +seat[2] === 9, `Bob joins without the file and has his things: ${seat && seat[0]}`);
  await sameAfter('from the saved game', { dump: async () => { const x = await C.dump(), run = runsOfTics(x).pop(); return x.subarray(run[0] * REC, run[1] * REC); } }, D);
  check(![A, B, C, D].some((m) => m.errors.length), 'no page error', [A, B, C, D].map((m) => m.errors.join()).join());
  await w.close();
} };

// ---- main -------------------------------------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  let runs = 1;
  const names = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') { for (const k of Object.keys(SCENARIOS)) { console.log(k.padEnd(22) + SCENARIOS[k].desc); } return 0; }
    else if (argv[i] === '--runs') { runs = +argv[++i]; }
    else { names.push(argv[i]); }
  }
  const todo = names.length ? names : Object.keys(SCENARIOS);
  for (const n of todo) { if (!SCENARIOS[n]) { console.error('unknown scenario ' + n + ' (--list)'); return 2; } }
  for (const f of [DOOM1, FREEDOOM1]) { if (!fs.existsSync(f)) { throw new Error(f + ' not found: run scripts/fetch-test-data.sh'); } }
  if (!fs.existsSync(path.join(L.BUILD, 'doomlegacy.wasm'))) { throw new Error(L.BUILD + '/doomlegacy.wasm not found: run scripts/build-wasm.sh'); }
  const t0 = now();
  try {
    for (const n of todo) {
      for (let r = 1; r <= runs; r++) {
        const s0 = now();
        console.log(`== ${n} run ${r}: ${SCENARIOS[n].desc}`);
        try { await SCENARIOS[n].run(r); } finally { await killAll(); }
        console.log(`  (${n} run ${r} took ${Math.round((now() - s0) / 1000)} s)`);
      }
    }
  } finally { await killAll(); }
  console.log(`total ${Math.round((now() - t0) / 1000)} s`);
  return L.summary('lobby');
}

main().then((c) => process.exit(c), (e) => { console.error(e && e.stack || e); killAll().then(() => process.exit(1)); });

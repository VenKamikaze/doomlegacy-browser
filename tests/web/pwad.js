#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// PWADs in the page, and sent to joiners (brief 07): Chromium pages (Playwright; never run `playwright install`) and native games.
// The test PWADs are made at the start of a run by tests/tools/make-pwads.py from testdata/doom1.wad (none is kept in the
// repository), into a temporary directory.
//
//   node tests/web/pwad.js --list                  # the scenarios
//   node tests/web/pwad.js page refusals           # these, one after the other
//   node tests/web/pwad.js --runs 3 room           # 3 runs of each named scenario (default 1)
//   node tests/web/pwad.js                         # every scenario once
//   PWAD_SABOTAGE=name node tests/web/pwad.js ...  # a failure proof of the test's own checks (below)
//
// The page is given its relay through config.js, as a deployed page is (as tests/web/lobby.js does). `?test=1` is only plumbing:
// the IWAD put in place (raw=1), no IndexedDB for the game's own files, dummy audio, no pointer lock and -testdump. The PWAD
// store (IndexedDB) is the page's own and is used as it is.
//
// Failure proofs of the test's own checks:
//   PWAD_SABOTAGE=flip     one byte of the last machine's dump is changed before the comparison: it must see the difference
// The others are builds or page files with the change taken out (the brief's Outcome lists each run).
'use strict';
const { chromium } = require('playwright');
const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const L = require('./lib.js');
const { DataServer } = require('./data-server.js');

const root = L.root;
const GAME = process.env.PWAD_GAME || path.join(root, 'build', 'native', 'bin', 'doomlegacy');
const RELAY_BIN = process.env.PWAD_RELAY || path.join(root, 'build', 'relay', 'vnet-relay');
const DOOM1 = path.join(root, 'testdata', 'doom1.wad');
const DIFF = path.join(root, 'tests', 'tools', 'testdump-diff.py');
const MAKE = path.join(root, 'tests', 'tools', 'make-pwads.py');
const REC = 28;
const TICRATE = 35;
const check = L.check;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const SABOTAGE = process.env.PWAD_SABOTAGE || '';
const PLAY = +(process.env.PWAD_PLAY || 20);          // seconds of game time every machine plays after the last join

const FAULTS = /consistency (fault|failure)|desync|out of sync|Client repair|Report: gametic|Kick (node|player)|savegame failed|Can.t load the level|vnet: (cannot|the relay session ended|ending)|does not fit in a vnet datagram|pageerror|Something went wrong|The game crashed|The game stopped with an error/i;

// ---- the test PWADs ---------------------------------------------------------------------------------------------

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-pwad-'));
process.on('exit', () => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ } });
const PW = path.join(tmpRoot, 'pwads');
function makePwads(pads) {
  const args = ['-I', MAKE, DOOM1, PW];
  (pads || []).forEach((mb) => { args.push('--pad', String(mb)); });
  execFileSync('python3', args, { stdio: 'inherit' });
}
const pw = (name) => path.join(PW, name);
const size = (name) => fs.statSync(pw(name)).size;
const md5Of = (file) => (fs.existsSync(file) ? crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex') : 'no file');
const md5 = (name) => crypto.createHash('md5').update(fs.readFileSync(pw(name))).digest('hex');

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
  const cert = /wt_cert_sha256=([0-9a-f]{64})/.exec(line);
  const relay = { child, log: () => text, udp: '127.0.0.1:' + port('udp'), ws: 'ws://127.0.0.1:' + port('http') + '/vnet',
                  wt: port('wt') ? 'https://127.0.0.1:' + port('wt') + '/vnet' : '', cert: cert ? cert[1] : '', stopped: false };
  relay.stop = async () => {
    if (relay.stopped) { return; }
    relay.stopped = true;
    try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { /* gone */ }
    await sleep(150);
    try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ }
  };
  return relay;
}

const everyMachine = new Set();
const everyWorld = new Set();

// o.relay: false for a page whose config.js names no relay; o.relayArgs: more relay flags (-wt ... -dev-cert)
async function newWorld(o) {
  o = o || {};
  const ds = await DataServer.start(L.BUILD);
  const w = { ds, base: `http://127.0.0.1:${ds.port}/index.html`, origin: `127.0.0.1:${ds.port}`, relay: null, browser: null };
  if (o.relay !== false) { w.relay = await startRelay(w.origin, o.relayArgs); }
  const url = w.relay && o.configRelay !== false ? w.relay.ws : '';
  const real = fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8');
  const text = url ? real.replace(/relay: ''/, `relay: '${url}'`).replace("stun: ''", "stun: 'none'") : real;   // no STUN: nothing outside this machine is contacted
  if (url && text === real) { throw new Error("build/wasm/bin/config.js has no relay: '' to replace"); }
  ds.set('/config.js', () => ({ body: Buffer.from(text), type: 'text/javascript' }));
  w.browser = await chromium.launch(o.chromiumArgs ? { args: o.chromiumArgs } : {});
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

// A page. o.path: what follows the page's address ("?host", "?join=CODE"); o.args: game arguments; o.iwad: the data; o.context:
// a browser context to open it in (the same profile: the PWAD store is shared by its pages); o.start: not opened to "ready"
async function openPage(w, name, o) {
  o = o || {};
  const m = { name, kind: 'browser', world: w, lines: [], errors: [], dumpName: name + '.bin' };
  const q = new URLSearchParams();
  const args = ['-nosound'].concat(o.args || [], ['-testdump', m.dumpName]);
  const plumbing = { test: '1', persist: '0', home: '/work', audio: 'dummy', nolock: '1', raw: '1', iwad: o.iwad || '/doom1.wad', args: JSON.stringify(args) };
  if (o.fast) { plumbing.fast = '1'; }
  for (const [k, v] of Object.entries(Object.assign(plumbing, o.params || {}))) { q.set(k, v); }
  m.url = w.base + '?' + (o.query ? o.query + '&' : '') + q.toString();
  m.context = o.context || await w.browser.newContext({ viewport: { width: 1000, height: 800 } });
  m.ownContext = !o.context;
  m.page = await m.context.newPage();
  m.page.on('console', (msg) => { m.lines.push(msg.text()); });
  m.page.on('pageerror', (err) => { m.errors.push('pageerror: ' + err.message); m.lines.push('pageerror: ' + err.message); });
  m.page.on('crash', () => { m.errors.push('the page crashed'); m.lines.push('pageerror: the page crashed'); });
  m.page.on('dialog', (d) => { m.errors.push('dialog: ' + d.message()); d.dismiss().catch(() => {}); });
  m.text = () => m.lines.join('\n');
  m.out = async () => { try { return (await m.page.evaluate(() => window.dlOut.concat(window.dlErr))).join('\n'); } catch (err) { return ''; } };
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
  m.panel = async () => {
    try {
      return await m.page.evaluate(() => {
        const t = (id) => document.getElementById(id).textContent;
        const shown = !document.getElementById('room').hidden;
        return { shown, role: t('roomrole'), code: t('roomcode'), link: document.getElementById('roomlink').value, count: t('roomcount'), names: t('roomnames'),
          pwads: t('roompwads'), pwadsShown: !document.getElementById('roompwads').hidden, room: window.dlRoom };
      });
    } catch (err) { return null; }
  };
  m.kill = async () => { try { if (m.ownContext) { await m.context.close(); } else { await m.page.close(); } } catch (err) { /* gone */ } };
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
  m.out = async () => m.buf;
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
// must equal the host's over the tics both have.
async function playAndCompare(label, machines, o) {
  o = o || {};
  const host = machines[0];
  const need = (o.minTics || PLAY * TICRATE);
  const ok = await waitFor(async () => {
    for (const m of machines) { if (!(await m.alive())) { return true; } }
    for (const m of machines) { if ((await m.dumpTics()) < need) { return false; } }
    return true;
  }, (PLAY + 90) * 1000);
  let allAlive = true;
  for (const m of machines) { if (!(await m.alive())) { allAlive = false; } }
  check(allAlive, `${label}: every machine was still running after ${PLAY} s of game time`, machines.map((m) => m.name).join(','));
  const dumps = [];
  for (const m of machines) { dumps.push(await m.dump()); }
  if (SABOTAGE === 'flip' && dumps.length > 1) { const d = Buffer.from(dumps[dumps.length - 1]); if (d.length > 28 * 40) { d[28 * 30 + 12] ^= 1; } dumps[dumps.length - 1] = d; }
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

async function clickStart(m) {
  const label = await m.page.evaluate(() => document.getElementById('start').textContent);
  await m.page.click('#start');
  m.startedAt = now();
  return label;
}
async function waitPanel(m, ms) {
  return waitFor(async () => { const p = await m.panel(); return p && p.shown && CODE.test(p.code) ? p : null; }, ms || 60000);
}
async function waitPlayers(m, n, ms) {
  return waitFor(async () => { const p = await m.panel(); return p && p.shown && p.room && p.room.names.length === n ? p : null; }, ms || 30000);
}

// ---- the page's PWAD list ----------------------------------------------------------------------------------------

async function settle(m, ms) {
  await m.page.waitForFunction(() => window.dlPwads && !window.dlPwads.busy, null, { timeout: ms || 60000, polling: 50 });
}
// The list as the page shows it: names in order (the DOM), and the page's own record of it
async function listNames(m) {
  return m.page.evaluate(() => Array.from(document.querySelectorAll('#pwadlist li')).map((li) => li.getAttribute('data-name')));
}
async function messages(m) { return m.page.evaluate(() => window.dlPwads.messages.map((x) => x.kind + ': ' + x.text)); }
async function addFiles(m, names) {
  await m.page.evaluate(() => { window.dlPwads.messages = []; });
  await m.page.setInputFiles('#pwadpick', names.map(pw));
  await sleep(50);
  await settle(m);
  return messages(m);
}
async function openList(m) { await L.reveal(m.page, '#pwadlist'); }

// What the game printed about the lumps and the census of the first level
function testLines(text) { return text.split('\n').filter((l) => /^TEST: (lump|texture|wadfile|census)/.test(l)); }
function lumpFile(text, name) {
  const m = new RegExp('TEST: lump ' + name + ' file (\\S+) size (\\d+) hash ([0-9a-f]+)').exec(text);
  return m ? { file: m[1], size: +m[2], hash: m[3] } : null;
}
function lastCensus(text) {
  const all = text.split('\n').filter((l) => /^TEST: census/.test(l));
  const m = all.length ? /mobj (\d+)/.exec(all[all.length - 1]) : null;
  return m ? +m[1] : -1;
}

const LUMPS = ['-testlumps', 'E1M1', 'THINGS', 'DSPISTOL', 'TROOA1', 'FLOOR4_8', 'DOOR3_6', 'TITLEPIC', 'tex:STARTAN3', 'flat:FLOOR4_8', '-testcensus'];

// One single player game on a page that has its list, from the page's own start, until -testquit
async function playPage(m, label) {
  await clickStart(m);
  const end = await m.waitEnd(60000);
  check(end === 'ended' && (await m.exitCode()) === 0, `${label}: the game ran to -testquit and exited with status 0`, end + ' ' + (await m.exitCode()));
  return { text: await m.out(), dump: await m.dump() };
}

// The same game natively: -file in the given order, to the same tic
function playNative(w, name, files, extra) {
  const m = startNative(w, name, { noRelay: true, args: ['-warp', '1', '1', '-testquit', '140'].concat(files.length ? ['-file'].concat(files.map(pw)) : [], extra || [], LUMPS) });
  return m;
}

// ---- the scenarios ----------------------------------------------------------------------------------------------

const SCENARIOS = {};

SCENARIOS['page'] = { desc: 'AC1: add, order, remove, clear, reload; the game starts with the list in order, the second map wins; equal to native', run: async () => {
  makePwads([]);
  const w = await newWorld({ relay: false });
  const A = await openPage(w, 'A', { args: ['-skill', '3', '-warp', '1', '1', '-testquit', '140'].concat(LUMPS) });
  if (!check(A.pageState === 'ready', 'the page got to "ready"', A.pageState)) { return; }
  await openList(A);
  await settle(A);
  check((await listNames(A)).length === 0, 'the list starts empty');
  const visible = await A.page.evaluate(() => { const b = document.getElementById('pwadbox'); return b.checkVisibility(); });
  check(visible, 'the start screen offers the PWAD list');

  // two .wad files and one .zip with two .wad files
  let msgs = await addFiles(A, ['map-a.wad', 'map-b.wad']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad']), 'two .wad files are added, in the order given', JSON.stringify(await listNames(A)));
  check(msgs.filter((x) => /^ok: Added/.test(x)).length === 2, 'the page says it added each', JSON.stringify(msgs));
  check(msgs.some((x) => /map-a.wad .*maps E1M1/.test(x)), 'and which maps a file holds', JSON.stringify(msgs));
  // remove both, then the order test
  await L.click(A.page, '#pwadlist li[data-name="map-b.wad"] .remove');
  await settle(A);
  await L.click(A.page, '#pwadlist li[data-name="map-a.wad"] .remove');
  await settle(A);
  check((await listNames(A)).length === 0, 'Remove takes a file out of the list');

  await addFiles(A, ['map-a.wad']);
  msgs = await addFiles(A, ['pack.zip']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'res.wad', 'map-b.wad']), 'a .zip with two .wad files (one in a folder) adds them in the zip\'s order, by their own names', JSON.stringify(await listNames(A)));
  check(msgs.some((x) => /^note: pack.zip: 2 other files in it were not used \(docs\/readme.txt, extra.deh\)/.test(x) && /DEHACKED lump/.test(x)), 'the other files in the zip (a text file, a .deh) are named as not used', JSON.stringify(msgs));
  check(msgs.some((x) => /^note: pack.zip: 1 .wad file is in folders/.test(x)), 'and the .wad in a folder is said to be taken by its own name', JSON.stringify(msgs));
  const sizes = await A.page.evaluate(() => window.dlPwads.list.map((e) => e.size));
  check(JSON.stringify(sizes) === JSON.stringify([size('map-a.wad'), size('res.wad'), size('map-b.wad')]), 'the sizes of the unpacked files are their own', JSON.stringify(sizes));
  const md5s = await A.page.evaluate(() => window.dlPwads.list.map((e) => e.md5));
  check(JSON.stringify(md5s) === JSON.stringify([md5('map-a.wad'), md5('res.wad'), md5('map-b.wad')]), 'and their MD5s are the files\' (the game\'s file list carries MD5s)', JSON.stringify(md5s));

  // order: move map-b up, then back; Up on the first and Down on the last are disabled
  await L.click(A.page, '#pwadlist li[data-name="map-b.wad"] .up');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad', 'res.wad']), 'Up moves a file one place earlier', JSON.stringify(await listNames(A)));
  await L.click(A.page, '#pwadlist li[data-name="map-a.wad"] .down');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-b.wad', 'map-a.wad', 'res.wad']), 'Down moves a file one place later', JSON.stringify(await listNames(A)));
  const ends = await A.page.evaluate(() => [document.querySelector('#pwadlist li:first-child .up').disabled, document.querySelector('#pwadlist li:last-child .down').disabled]);
  check(ends[0] && ends[1], 'Up on the first file and Down on the last are disabled', JSON.stringify(ends));
  await L.click(A.page, '#pwadlist li[data-name="map-b.wad"] .down');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad', 'res.wad']), 'order: map-a, map-b, res', JSON.stringify(await listNames(A)));

  // the list survives a reload (the page counts a change done when it is stored: settle)
  await settle(A);
  await A.page.reload();
  await L.waitState(A.page, ['ready'], 60000);
  await settle(A);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad', 'res.wad']), 'the list, in its order, survives a reload', JSON.stringify(await listNames(A)));
  const staged = await A.page.evaluate(() => window.dlTest.listFiles('/work'));
  check(['map-a.wad', 'map-b.wad', 'res.wad'].every((n) => staged.includes(n)), 'and the files are in the game\'s working directory again', staged.join(','));

  // the game starts with them in order: the second E1M1 wins, and all that res.wad replaces is the game's
  const run1 = await playPage(A, 'page, map-a then map-b then res');
  const t1 = testLines(run1.text);
  const thingsFile = lumpFile(run1.text, 'THINGS');
  check(thingsFile && thingsFile.file === 'map-b.wad', 'the level\'s THINGS come from the second PWAD (map-b.wad), which replaces E1M1 again', JSON.stringify(thingsFile));
  const wf = testLines(run1.text).filter((l) => /wadfile/.test(l)).map((l) => l.split(' ')[3]);
  check(JSON.stringify(wf) === JSON.stringify(['doom1.wad', 'legacy.wad', 'map-a.wad', 'map-b.wad', 'res.wad']), 'the game loaded the IWAD, legacy.wad, then the list in order', JSON.stringify(wf));
  for (const n of ['DSPISTOL', 'TROOA1', 'FLOOR4_8', 'DOOR3_6', 'TITLEPIC']) {
    const f = lumpFile(run1.text, n);
    check(f && f.file === 'res.wad', `${n} (a sound, a sprite, a flat, a patch, a graphic) comes from res.wad`, JSON.stringify(f));
  }
  const flat1 = /TEST: flat FLOOR4_8 file (\S+)/.exec(run1.text);
  check(flat1 && flat1[1] === 'res.wad', 'the flat FLOOR4_8, found as a level finds it, is res.wad\'s', flat1 && flat1[1]);
  check(/TEST: texture STARTAN3 width 64 height 144 patches 1/.test(run1.text), 'the texture STARTAN3 is res.wad\'s (64 wide, one patch)', (/TEST: texture STARTAN3[^\n]*/.exec(run1.text) || [''])[0]);
  const censusB = lastCensus(run1.text);
  // the same game natively, same order, then the other order natively and in the page
  const N1 = playNative(w, 'N1', ['map-a.wad', 'map-b.wad', 'res.wad']);
  await N1.waitEnd(60000);
  const n1 = await N1.dump();
  const cmp1 = n1 && run1.dump ? compareDumps(n1, run1.dump, 'page-native') : { ok: false, text: 'no dump' };
  check(cmp1.ok && records(run1.dump) >= 100, `the page's game and the native game with the same -file order are identical (${records(run1.dump)} records)`, cmp1.text);
  check(lastCensus(N1.text()) === censusB, `and have the same number of things in the level (${censusB})`, String(lastCensus(N1.text())));
  const N0 = playNative(w, 'N0', ['map-a.wad', 'map-b.wad']);       // without res.wad
  await N0.waitEnd(60000);
  const n0 = await N0.dump();
  const cmp0 = n0 && run1.dump ? compareDumps(n0, run1.dump, 'page-nores') : { ok: true, text: '' };
  check(!cmp0.ok, 'a game without res.wad differs from the game with it (its DEHACKED lump changes the imp), so the page applied it', cmp0.text);

  // the other order: after a reload the game starts with map-b first and map-a wins
  await A.page.reload();
  await L.waitState(A.page, ['ready'], 60000);
  await settle(A);
  await openList(A);
  await L.click(A.page, '#pwadlist li[data-name="map-b.wad"] .up');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-b.wad', 'map-a.wad', 'res.wad']), 'reordered: map-b, map-a, res', JSON.stringify(await listNames(A)));
  const run2 = await playPage(A, 'page, map-b then map-a then res');
  const tf2 = lumpFile(run2.text, 'THINGS');
  check(tf2 && tf2.file === 'map-a.wad', 'with map-b first, the level\'s THINGS come from map-a.wad: the later file wins', JSON.stringify(tf2));
  const censusA = lastCensus(run2.text);
  check(censusA > 0 && censusB > 0 && censusA !== censusB, `and the level has other things (${censusA}, against ${censusB} the other way round)`);
  const N2 = playNative(w, 'N2', ['map-b.wad', 'map-a.wad', 'res.wad']);
  await N2.waitEnd(60000);
  const n2 = await N2.dump();
  const cmp2 = n2 && run2.dump ? compareDumps(n2, run2.dump, 'page-native2') : { ok: false, text: 'no dump' };
  check(cmp2.ok && records(run2.dump) >= 100, 'this order too equals the native game\'s', cmp2.text);
  const bad = A.errors.concat(A.lines.filter((l) => /pageerror|Something went wrong|The game crashed/.test(l)));
  check(bad.length === 0, 'no page error', bad.join('; '));
  await w.close();
} };

SCENARIOS['refusals'] = { desc: 'AC1: an IWAD (by its header, and by a known SHA-256 under another name), a cut-off file and a non-WAD are refused in plain words', run: async () => {
  makePwads([]);
  const w = await newWorld({ relay: false });
  const A = await openPage(w, 'A');
  if (!check(A.pageState === 'ready', 'the page got to "ready"', A.pageState)) { return; }
  await openList(A);
  await settle(A);
  const refuse = async (file, re, what) => {
    const msgs = await addFiles(A, [file]);
    const names = await listNames(A);
    check(names.length === 0 && msgs.some((x) => /^bad: /.test(x) && re.test(x)), what, JSON.stringify({ names, msgs }));
  };
  // by a known SHA-256: the IWAD under another name has the table's hash
  await refuse('iwad-renamed.wad', /iwad-renamed.wad is the game's own data \(Doom shareware 1.9\), not a PWAD, whatever it is called/, 'DOOM1.WAD copied to iwad-renamed.wad is refused by its SHA-256 ("the game\'s own data (Doom shareware 1.9)")');
  // by the header only: one byte changed, so the hash is nobody's
  await refuse('iwad-edited.wad', /iwad-edited.wad is an IWAD: it starts with "IWAD"/, 'an IWAD whose hash is unknown is refused by its header ("starts with IWAD")');
  await refuse('truncated.wad', /truncated.wad is cut short: its list of \d+ lumps should be at byte \d+ to \d+, past the end of the file \(5000 bytes\)/, 'a cut-off PWAD is refused: its lump directory is outside the file');
  await refuse('notawad.wad', /notawad.wad is too short to be a WAD file|notawad.wad is not a WAD file: it does not start with PWAD/, 'a text file named .wad is refused');
  fs.writeFileSync(path.join(PW, 'text-long.wad'), 'this is not a WAD file but it is longer than twelve bytes\n');
  await refuse('text-long.wad', /text-long.wad is not a WAD file: it does not start with PWAD/, 'a longer text file named .wad: "does not start with PWAD"');
  // files that are no WAD: a .pk3 that is no zip, a .pk7, a .deh, a .lmp, a .txt (a real .pk3: the scenario "pk3")
  for (const [ext, re] of [['pk3', /x.pk3 is not a zip file, or is over 2 GB/], ['pk7', /not supported: of archives, only .pk3 and .zip files work here/], ['deh', /not supported as a file of its own: a DEHACKED patch works only when it is a DEHACKED lump inside a PWAD/],
                           ['lmp', /is a demo or a lump, not a PWAD/], ['txt', /is not a .wad, .pk3 or .zip file/]]) {
    fs.writeFileSync(path.join(PW, 'x.' + ext), 'data\n');
    await refuse('x.' + ext, re, `a .${ext} file is refused with its reason`);
  }
  // zips
  await refuse('cut.zip', /cut.zip is not a zip file \(no end-of-archive record\), or is cut short/, 'a cut-off zip is refused');
  await refuse('nowad.zip', /nowad.zip has no .wad or .pk3 files in it/, 'a zip with no .wad or .pk3 in it is refused');
  const dm = await addFiles(A, ['damaged.zip']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-b.wad']) && dm.some((x) => /^bad: res.wad in damaged.zip: .*(valid|checksum)/i.test(x)),
        'a zip with a damaged file in it refuses that file, names it, and adds the good one', JSON.stringify(dm));
  await L.click(A.page, '#pwadclear');
  await settle(A);
  // a good file and a bad one in one pick: the good one is added, the bad one named
  const mixed = await addFiles(A, ['iwad-edited.wad', 'map-a.wad', 'truncated.wad']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad']) && mixed.filter((x) => /^bad: /.test(x)).length === 2 && mixed.filter((x) => /^ok: /.test(x)).length === 1,
        'in a pick of three, the good file is added and each bad one is named', JSON.stringify(mixed));
  const again = await addFiles(A, ['map-a.wad']);
  check((await listNames(A)).length === 1 && again.some((x) => /^note: map-a.wad is already in the list/.test(x)), 'the same file twice is said to be in the list already', JSON.stringify(again));
  // a name that clashes with the game's own files is changed
  fs.copyFileSync(pw('res.wad'), path.join(PW, 'doom1.wad'));
  fs.copyFileSync(pw('map-b.wad'), path.join(PW, 'legacy.wad'));
  const clash = await addFiles(A, ['doom1.wad', 'legacy.wad']);
  const cn = await listNames(A);
  check(JSON.stringify(cn) === JSON.stringify(['map-a.wad', 'pwad-doom1.wad', 'pwad-legacy.wad']) && clash.some((x) => /its name was changed from doom1.wad/.test(x)),
        'a PWAD named doom1.wad or legacy.wad is renamed (pwad-...) so it cannot replace the game\'s own files, and the page says so', JSON.stringify({ cn, clash }));
  // clear
  await L.click(A.page, '#pwadclear');
  await settle(A);
  check((await listNames(A)).length === 0, 'Clear list empties the list');
  await A.page.reload();
  await L.waitState(A.page, ['ready'], 60000);
  await settle(A);
  check((await listNames(A)).length === 0, 'and it stays empty after a reload');
  const bad = A.errors;
  check(bad.length === 0, 'no page error', bad.join('; '));
  await w.close();
} };

SCENARIOS['limits'] = { desc: 'the size limit of the list (64 MB) and the file count; no IndexedDB: the page still works', run: async () => {
  makePwads([]);
  // two files of 40 and 30 MB: the second takes the list over 64 MB
  const big = (mb, seed) => {
    const hdr = Buffer.alloc(12); hdr.write('PWAD', 0); hdr.writeInt32LE(1, 4);
    const body = Buffer.alloc(mb * 1048576, seed);
    hdr.writeInt32LE(12 + body.length, 8);
    const dirent = Buffer.alloc(16); dirent.writeInt32LE(12, 0); dirent.writeInt32LE(body.length, 4); dirent.write('JUNK', 8);
    fs.writeFileSync(path.join(PW, `big${mb}.wad`), Buffer.concat([hdr, body, dirent]));
  };
  big(40, 1); big(30, 2);
  const w = await newWorld({ relay: false });
  const A = await openPage(w, 'A');
  if (!check(A.pageState === 'ready', 'the page got to "ready"', A.pageState)) { return; }
  await openList(A);
  await settle(A);
  await addFiles(A, ['big40.wad']);
  const m2 = await addFiles(A, ['big30.wad']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['big40.wad']) && m2.some((x) => /^bad: big30.wad \(30.0 MB\) is not added: the list would come to 70.0 MB, and this page takes at most 64.0 MB of PWADs/.test(x)),
        'a file that takes the list past 64 MB is refused with the sizes', JSON.stringify(m2));
  check((await A.page.evaluate(() => DlPwads.LIMIT_BYTES)) === 64 * 1048576, 'the limit is 64 MB');
  const cSrc = fs.readFileSync(path.join(root, 'src', 'd_netfil.c'), 'utf8');
  check(/#define WEB_PWAD_LIMIT\s+\(64u \* 1024u \* 1024u\)/.test(cSrc), 'src/d_netfil.c has the same limit for what a host lists (WEB_PWAD_LIMIT 64 MB)');
  // sixteen files; the seventeenth is refused
  await L.click(A.page, '#pwadclear');
  await settle(A);
  const mk = (i) => {
    const hdr = Buffer.alloc(12); hdr.write('PWAD', 0); hdr.writeInt32LE(1, 4);
    const body = Buffer.alloc(100, i);
    hdr.writeInt32LE(12 + body.length, 8);
    const dirent = Buffer.alloc(16); dirent.writeInt32LE(12, 0); dirent.writeInt32LE(body.length, 4); dirent.write('LUMP' + i, 8);
    fs.writeFileSync(path.join(PW, `small${i}.wad`), Buffer.concat([hdr, body, dirent]));
  };
  const names = [];
  for (let i = 0; i < 17; i++) { mk(i); names.push(`small${i}.wad`); }
  const m3 = await addFiles(A, names);
  check((await listNames(A)).length === 16 && m3.some((x) => /^bad: small16.wad is not added: the list holds at most 16 files/.test(x)), 'the list holds 16 files; the 17th is refused', JSON.stringify(m3.slice(-2)));
  await w.close();
  // no IndexedDB: the page works, the list is for this visit only, and says so
  const w2 = await newWorld({ relay: false });
  const B = await openPage(w2, 'B', { params: { pwadidb: 'off' } });
  await openList(B);
  await settle(B);
  await addFiles(B, ['map-a.wad']);
  check(JSON.stringify(await listNames(B)) === JSON.stringify(['map-a.wad']), 'with no IndexedDB the list works for this visit');
  const hasDb = await B.page.evaluate(() => window.dlPwads.db);
  check(hasDb === false, 'and the page knows it keeps nothing');
  await B.page.reload();
  await L.waitState(B.page, ['ready'], 60000);
  await settle(B);
  check((await listNames(B)).length === 0, 'after a reload the list is empty (nothing was kept)');
  check(B.errors.length === 0, 'no page error', B.errors.join('; '));
  await w2.close();
} };

function logCode(m) { const r = /vnet: room code ([A-Z2-9]{6}) /.exec(m.text()); return r ? r[1] : ''; }
const ROOM_FILES = ['map-a.wad', 'map-b.wad', 'res.wad'];

// What a joiner's page recorded of the download (the page's own log of the game's progress reports) and of the store
async function dlInfo(m) {
  return m.page.evaluate(() => ({ log: (window.dlPwadLog || []).map((r) => r.slice(1)), fetched: window.dlPwadFetched || [], kept: window.dlPwadKept || [],
    files: window.dlTest.listFiles('/work/DOWNLOAD'), room: window.dlRoomFiles || [] }));
}

// A browser host with the files in its list; returns { w, A, code }
async function hostWithList(w, files, o) {
  const A = await openPage(w, 'A', Object.assign({ query: 'host' }, o || {}));
  if (!check(A.pageState === 'ready', 'the host page got to "ready"', A.pageState)) { return null; }
  await openList(A);
  await settle(A);
  await addFiles(A, files);
  if (!check(JSON.stringify(await listNames(A)) === JSON.stringify(files), 'the host\'s list holds ' + files.join(', '), JSON.stringify(await listNames(A)))) { return null; }
  await clickStart(A);
  const p0 = await waitPanel(A, 60000);
  if (!check(!!p0, 'the host\'s panel shows a room code', JSON.stringify(await A.panel()))) { return null; }
  const p = await waitPlayers(A, 1, 30000) || p0;
  return { A, code: p.code, panel: p };
}

SCENARIOS['hires'] = { desc: 'brief 11: a host with a texture pack, in OpenGL; the pack is no file of the room, a joiner without one stays in step', run: async () => {
  const pack = path.join(tmpRoot, 'pack.pk3');
  execFileSync('python3', [path.join(root, 'tests', 'tools', 'make-hires-pack.py'), DOOM1, pack]);
  const w = await newWorld();
  const A = await openPage(w, 'A', { query: 'host', args: ['-opengl'] });
  await A.page.setInputFiles('#hirespick', pack);
  await A.page.waitForFunction(() => window.dlHires && !window.dlHires.busy && window.dlHires.name, null, { timeout: 30000 });
  await clickStart(A);
  const p = await waitPanel(A, 60000);
  if (!check(!!p, 'the host\'s panel shows a room code', JSON.stringify(await A.panel()))) { return; }
  const B = await openPage(w, 'B', { query: 'join=' + p.code });
  await clickStart(B);
  check(!!(await waitPlayers(A, 2, 60000)), 'the joiner is in the room');
  check((await A.page.evaluate(() => window.dlHires.stats.bytes)) > 0, 'the host\'s game reads the pack');
  check(!(await B.panel()).pwadsShown && (await B.page.evaluate(() => (window.dlRoomFiles || []).length + (window.dlPwadLog || []).length)) === 0, 'the room lists no file, and the joiner gets none');
  await playAndCompare('a texture pack', [A, B]);
} };

// The .pk3 of tests/tools/make-pk3.py; what comes out of one is compared with a hand-made PWAD in tests/pk3.sh.
SCENARIOS['pk3'] = { desc: 'brief 12: a .pk3 in the list is made into a PWAD, by the same code as the native game\'s; a room gets that PWAD; bad ones are refused', run: async () => {
  execFileSync('python3', ['-I', path.join(root, 'tests', 'tools', 'make-pk3.py'), DOOM1, PW]);
  execFileSync('python3', ['-I', '-c', 'import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1] + "/wrap.zip", "w") as z:\n  z.write(sys.argv[1] + "/mod.pk3", "stuff/inner.pk3")\n  z.writestr("readme.txt", "x")', PW]);
  const w = await newWorld();
  // refused, each with its reason
  const R = await openPage(w, 'R', {});
  await openList(R); await settle(R);
  for (const [file, re] of [['iwad.pk3', /^bad: iwad.pk3 has an IWAD in it \(base.lmp\)/], ['zdoom.pk3', /^bad: zdoom.pk3 has nothing in it that Doom Legacy can use/], ['cut.pk3', /^bad: cut.pk3 is not a zip file, or is cut short/]]) {
    const msgs = await addFiles(R, [file]);
    check((await listNames(R)).length === 0 && msgs.some((x) => re.test(x)), file + ' is refused with its reason', JSON.stringify(msgs));
  }
  // a .pk3 called .zip, and one inside a .zip
  const mz = await addFiles(R, ['mod.zip', 'wrap.zip']);
  check(JSON.stringify(await listNames(R)) === JSON.stringify(['mod.zip.wad']) && mz.some((x) => /inner.pk3 \(in wrap.zip\) is already in the list \(as mod.zip.wad\)/.test(x)), 'a .zip that is a .pk3 is taken as one, and a .pk3 in a .zip too', JSON.stringify(mz));
  await R.kill();

  const A = await openPage(w, 'A', { query: 'host', args: LUMPS });
  await openList(A); await settle(A);
  const before = await A.page.evaluate(() => document.querySelectorAll('#hostmap option').length);
  const said = await addFiles(A, ['mod.pk3']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['mod.pk3.wad']) && said.some((x) => /^ok: Added mod.pk3.wad .*maps E1M1\)/.test(x)) && said.some((x) => /^note: mod.pk3: maps: 1, textures: 5, flats: 2/.test(x)), 'mod.pk3 is in the list, and the page says what is in it', JSON.stringify(said));
  check(before > 0 && (await A.page.evaluate(() => Array.from(document.querySelectorAll('#hostmap option')).some((o) => /E1M1/.test(o.value + o.textContent)))), 'the host can choose its map');
  check((await A.page.evaluate(() => window.dlTest.listFiles('/work').filter((n) => /pk3-/.test(n)).length)) === 0, 'nothing of the making of it is left behind');
  await clickStart(A);
  const p = await waitPanel(A, 60000);
  if (!check(!!p, 'the host\'s panel shows a room code', JSON.stringify(await A.panel()))) { return; }
  const B = await openPage(w, 'B', { query: 'join=' + p.code, args: LUMPS });
  await clickStart(B);
  check(!!(await waitPlayers(B, 2, 90000)), 'the browser joiner is in the room', JSON.stringify(await B.net()));
  const info = await dlInfo(B);
  check(JSON.stringify(info.files) === JSON.stringify(['mod.pk3.wad']), 'it downloaded mod.pk3.wad', JSON.stringify(info.files));
  // a native joiner makes its own of the same .pk3, the same to the byte: nothing is downloaded
  const N = startNative(w, 'N', { args: ['-connect', p.code, '-file', pw('mod.pk3')] });
  check(!!(await waitPlayers(A, 3, 60000)), 'a native player with -file mod.pk3 joins', N.text().slice(-300));
  check(!fs.existsSync(path.join(N.dir, 'DOWNLOAD')) && md5Of(path.join(N.dir, '.doomlegacy', 'pk3', 'mod.pk3.wad')) === (info.room[0] || {}).md5, 'its own mod.pk3.wad is that of the page, to the byte, and it downloads nothing', N.text().slice(-300));
  await playAndCompare('pk3 room', [A, B, N]);
  const tr = [await A.out(), await B.out()].map((x) => lumpFile(x, 'TROOA1'));
  check(tr[0] && tr[1] && tr[0].file === 'mod.pk3.wad' && tr[0].hash === tr[1].hash, 'both pages have its TROOA1', JSON.stringify(tr));
  for (const m of [A, B, N]) { await m.quit(); }
  await Promise.all([A, B, N].map((m) => m.waitEnd(15000)));

  // a native host
  const H = startNative(w, 'H', { args: ['-server', '1', '-warp', '1', '1', '-file', pw('mod.pk3')] });
  const code = await waitFor(async () => logCode(H), 30000);
  if (!check(!!code, 'a native host with -file mod.pk3 made a room', H.text().slice(-300))) { return; }
  const C = await openPage(w, 'C', { query: 'join=' + code, args: LUMPS });
  await clickStart(C);
  check(!!(await waitPlayers(C, 2, 90000)), 'a browser joiner is in it', JSON.stringify(await C.net()));
  check(JSON.stringify((await dlInfo(C)).files) === JSON.stringify(['mod.pk3.wad']), 'with the PWAD from the host');
  await playAndCompare('pk3 native host', [H, C]);
  await C.quit(); await H.quit();
  await Promise.all([C.waitEnd(15000), H.waitEnd(15000)]);
  await w.close();
} };

SCENARIOS['room'] = { desc: 'AC2: a browser host with PWADs; a browser joiner with an empty store downloads them and stays in step; a second join downloads nothing; a native joiner with -file', run: async () => {
  makePwads([]);
  const w = await newWorld();
  const h = await hostWithList(w, ROOM_FILES, { args: LUMPS });
  if (!h) { return; }
  const { A, code } = h;
  const pa = await waitFor(async () => { const p = await A.panel(); return p && p.pwadsShown && p.pwads ? p : null; }, 10000);
  const want = 'PWADs of this room, in load order: ' + ROOM_FILES.map((n, i) => `${i + 1}. ${n} (${(size(n) / 1048576).toFixed(1)} MB)`).join(', ');
  check(pa && pa.pwads === want, 'the host\'s room panel names the room\'s PWADs, in order, with their sizes', pa && pa.pwads);
  // a browser joiner with nothing in its store (a context of its own)
  const B = await openPage(w, 'B', { query: 'join=' + code, args: LUMPS });
  if (!check(B.pageState === 'ready', 'the joiner\'s page got to "ready"', B.pageState)) { return; }
  await clickStart(B);
  const pb = await waitPlayers(B, 2, 90000);
  check(!!pb, 'the joiner is in the room (2 players)', JSON.stringify(await B.panel()) + ' ' + (await B.net() || {}).text);
  const info = await dlInfo(B);
  check(JSON.stringify(info.files.sort()) === JSON.stringify(ROOM_FILES.slice().sort()), 'the joiner downloaded all three files into DOWNLOAD/', JSON.stringify(info.files));
  check(info.log.length > 0 && ROOM_FILES.every((n) => info.log.some((r) => r[2] === n)), 'the page showed the download (progress reports for each file)', JSON.stringify(info.log.slice(0, 3)));
  check(info.log.every((r) => r[1] === 3), 'with the number of files (3)');
  const last = info.log.filter((r) => r[2] === 'map-b.wad').pop();
  check(last && last[3] === size('map-b.wad') && last[4] <= last[3], 'and each file\'s size', JSON.stringify(last));
  check(info.room.length === 3 && info.room.map((f) => f.name + ':' + f.md5).join() === ROOM_FILES.map((n) => n + ':' + md5(n)).join(), 'the joiner\'s page was told the room\'s files with their MD5s', JSON.stringify(info.room));
  const pj = await B.panel();
  check(pj.pwadsShown && pj.pwads === want, 'the joiner\'s room panel lists them too', pj.pwads);
  check(info.kept.length === 3, 'the page kept each downloaded file by MD5', JSON.stringify(info.kept));
  const sentLines = (await A.out()).split('\n').filter((l) => /^TEST: file sent /.test(l));
  check(sentLines.length === 3 && ROOM_FILES.every((n) => sentLines.some((l) => l.includes(' ' + n + ' '))), 'the host sent each of the three files once (its "TEST: file sent" lines)', JSON.stringify(sentLines));
  await playAndCompare('room: browser joiner', [A, B]);
  const flatOf = (t) => { const m = /TEST: flat FLOOR4_8 file (\S+) size (\d+) hash ([0-9a-f]+)/.exec(t); return m ? m[1] + ':' + m[2] + ':' + m[3] : ''; };
  const fA = flatOf(await A.out()), fB = flatOf(await B.out());
  check(/^res.wad:/.test(fA) && fA === fB, 'the flat FLOOR4_8 is the same lump on the host and on the joiner, which loaded res.wad at run time (found through the flat lists, as a level does)', fA + ' / ' + fB);
  const tfA = lumpFile(await A.out(), 'THINGS'), tfB = lumpFile(await B.out(), 'THINGS');
  check(tfA && tfB && tfA.file === 'map-b.wad' && tfB.file === 'map-b.wad' && tfA.hash === tfB.hash, 'both machines have the same E1M1 things from map-b.wad', JSON.stringify([tfA, tfB]));
  const wfB = testLines(await B.out()).filter((l) => /wadfile/.test(l)).map((l) => l.split(' ')[3]);
  check(JSON.stringify(wfB) === JSON.stringify(['doom1.wad', 'legacy.wad'].concat(ROOM_FILES)), 'the joiner\'s files are the host\'s, in the host\'s order', JSON.stringify(wfB));
  // the same browser joins again: nothing is downloaded
  await B.quit();
  await B.waitEnd(20000);
  const B2 = await openPage(w, 'B2', { query: 'join=' + code, args: LUMPS, context: B.context });
  await clickStart(B2);
  const pb2 = await waitPlayers(B2, 2, 90000);
  check(!!pb2, 'a second join from the same browser gets into the room', JSON.stringify(await B2.panel()));
  const info2 = await dlInfo(B2);
  check(info2.log.length === 0, 'it downloads nothing (no progress report)', JSON.stringify(info2.log.slice(0, 2)));
  check(info2.fetched.length === 3, 'the page\'s store gave the game all three files (found by MD5)', JSON.stringify(info2.fetched));
  const sentBefore = (await A.out()).split('TEST: file sent').length - 1;
  await playAndCompare('room: second join', [A, B2]);
  const sentAfter = (await A.out()).split('TEST: file sent').length - 1;
  check(sentBefore === 3 && sentAfter === sentBefore, 'the host sent no file for the second join (3 files sent in all, before and after)', `${sentBefore} -> ${sentAfter}`);
  // a native player with the same files as -file
  const N = startNative(w, 'N', { args: ['-connect', code, '-file'].concat(ROOM_FILES.map(pw)) });
  const pn = await waitFor(async () => { const p = await A.panel(); return p && p.room && p.room.names.length === 3 ? p : null; }, 60000);
  check(!!pn, 'a native player with the files as -file joins (3 players)', JSON.stringify(await A.panel()));
  check(!fs.existsSync(path.join(N.dir, 'DOWNLOAD')), 'and downloads nothing');
  await playAndCompare('room: native joiner', [A, B2, N]);
  await A.quit(); await B2.quit(); await N.quit();
  await Promise.all([A.waitEnd(15000), B2.waitEnd(15000), N.waitEnd(15000)]);
  await w.close();
} };

// The game cannot put a host's PWADs away (bugs.md L127): the way back to the start screen is a new page.
SCENARIOS['back'] = { desc: 'after a room with PWADs, Leave game and "Start screen" give a page without them, with the same game file; not while a problem report is unsaved', run: async () => {
  makePwads([]);
  const w = await newWorld();
  const h = await hostWithList(w, ['res.wad'], { args: LUMPS });
  if (!h) { return; }
  const { A, code } = h;
  const join = async (name, o) => {
    const m = await openPage(w, name, Object.assign({ query: 'join=' + code, args: LUMPS }, o || {}));
    if (o && o.pick) { await m.page.setInputFiles('#pick', o.pick); await L.waitState(m.page, ['ready'], 30000); }
    await clickStart(m);
    check(!!(await waitPlayers(m, 2, 90000)), name + ' is in the room', JSON.stringify(await m.panel()));
    return m;
  };
  const fresh = (m) => waitFor(async () => { try { return await m.page.evaluate(() => (window.dlState === 'ready' && !window.dlStarts ? { url: location.search, msg: document.getElementById('onlinemsg').textContent,
    msgShown: document.getElementById('onlinemsg').checkVisibility(), start: document.getElementById('start').textContent, data: window.dlData && window.dlData.name, host: document.getElementById('hostbox').checkVisibility() } : null)); } catch (e) { return null; } }, 20000);
  const files = (t) => testLines(t).filter((l) => /wadfile/.test(l)).map((l) => l.split(' ')[3]);

  const B = await join('B');
  await L.click(B.page, '#leavebtn');
  let s = await fresh(B);
  check(!!s && !/join=/.test(s.url) && /test=1/.test(s.url) && s.start === 'Single player' && s.host && s.msgShown && s.msg === 'You left the game.', 'Leave game: a new page at its start screen, which says "You left the game."', JSON.stringify(s));
  check(!!(await waitPlayers(A, 1, 15000)), 'the host sees at once that B left', JSON.stringify(await A.panel()));
  await B.page.click('#start');
  check(!!(await waitFor(async () => files(await B.out()).length, 30000)) && files(await B.out()).join() === 'doom1.wad,legacy.wad', 'a game for one there has none of the host\'s files', files(await B.out()).join());
  await B.kill();

  // a problem report that is not saved keeps the page; the next game that is chosen loads it anew
  const C = await join('C');
  await C.page.evaluate(() => window.DlReport.game(0));
  await L.click(C.page, '#leavebtn');
  await sleep(1500);
  check(await C.page.evaluate(() => window.dlState === 'running' && !document.getElementById('overlay').hidden && window.DlReport.unsaved()), 'with an unsaved problem report the page stays');
  await L.reveal(C.page, '#hostskill');
  await C.page.selectOption('#hostskill', '4'); await C.page.selectOption('#hostmode', '1');
  await C.page.click('#hostbtn');
  s = await fresh(C);
  check(!!s && /[?&]host/.test(s.url) && s.start === 'Host a game', 'then Host game loads the page anew, with hosting first', JSON.stringify(s));
  check(await C.page.evaluate(() => document.getElementById('hostskill').value + document.getElementById('hostmode').value) === '41', 'and the choices are still there');
  await C.kill();

  // the host ends the game
  const D = await join('D');
  await A.quit(); await A.waitEnd(15000);
  const n = await waitFor(async () => { const x = await D.net(); return x && x.kind === 3 && x.say ? x : null; }, 40000);
  check(!!n && /mods stay loaded until you go back to the start screen/.test(n.say), 'when the host ends the game the page says that its mods stay: "' + (n && n.say) + '"');
  check((await D.page.textContent('#playagain')) === 'Start screen', 'and the button is "Start screen"');
  await D.page.click('#playagain');
  s = await fresh(D);
  check(!!s && !/join=/.test(s.url) && s.start === 'Single player' && !s.msgShown, 'which gives the new page', JSON.stringify(s));
  await D.kill(); await A.kill();

  // the game file of the link stays, though the site's own is another
  const FD1 = path.join(root, 'testdata', 'freedoom1.wad');
  const h2 = await hostWithList(w, ['map-a.wad'], { iwad: '/freedoom1.wad' });      // (res.wad has Doom's texture names)
  if (!h2) { return; }
  const E = await openPage(w, 'E', { query: 'game=freedoom1.wad&join=' + h2.code, params: { iwad: '', raw: '' } });
  await E.page.setInputFiles('#pick', FD1); await L.waitState(E.page, ['ready'], 30000);
  await clickStart(E);
  check(!!(await waitPlayers(E, 2, 90000)), 'E joins a Freedoom room with its own copy', JSON.stringify(await E.panel()));
  await L.click(E.page, '#leavebtn');
  s = await fresh(E);
  check(!!s && s.data === 'freedoom1.wad' && s.start === 'Single player', 'and after Leave game the page still has that game', JSON.stringify(s));
  check([B, C, D, E].every((m) => !m.errors.length), 'no page error', JSON.stringify([B, C, D, E].map((m) => m.errors)));
  await w.close();
} };

SCENARIOS['mixed'] = { desc: 'fix round 1: a joiner whose store has one of the host\'s three files gets the other two from the host: the page counts "1 of 2", "2 of 2"', run: async () => {
  makePwads([]);
  const w = await newWorld();
  const h = await hostWithList(w, ROOM_FILES, { args: LUMPS });
  if (!h) { return; }
  const ctx = await w.browser.newContext({ viewport: { width: 1000, height: 800 } });
  const B0 = await openPage(w, 'B0', { context: ctx });
  await openList(B0); await settle(B0);
  await addFiles(B0, ['map-a.wad']);                      // the store has map-a.wad
  const B = await openPage(w, 'B', { query: 'join=' + h.code, context: ctx, args: LUMPS });
  await B0.page.close();
  await clickStart(B);
  const pb = await waitPlayers(B, 2, 90000);
  check(!!pb, 'the joiner is in the room', JSON.stringify(await B.net()));
  const info = await dlInfo(B);
  check(info.fetched.length === 1 && info.fetched[0] === md5('map-a.wad'), 'map-a.wad came from the page\'s store', JSON.stringify(info.fetched));
  const idx = Array.from(new Set(info.log.map((r) => r[0] + 'of' + r[1]))).sort();
  check(JSON.stringify(idx) === JSON.stringify(['1of2', '2of2']), 'the page counted the two files it downloaded: 1 of 2 and 2 of 2 (never "2 of 1" or "3 of 2")', JSON.stringify(idx));
  check(info.log.filter((r) => r[0] === 1).every((r) => r[2] === 'map-b.wad') && info.log.filter((r) => r[0] === 2).every((r) => r[2] === 'res.wad'), 'map-b.wad is the first and res.wad the second', JSON.stringify(info.log.filter((r) => r[3] === 'x').slice(0, 1)));
  await playAndCompare('mixed', [h.A, B]);
  await h.A.quit(); await B.quit();
  await Promise.all([h.A.waitEnd(15000), B.waitEnd(15000)]);
  await w.close();
} };

SCENARIOS['native-host'] = { desc: 'AC2: a browser joiner joins a native host with PWADs and downloads them (and a second join from the same browser downloads nothing)', run: async () => {
  makePwads([]);
  const w = await newWorld();
  const H = startNative(w, 'H', { args: ['-server', '1', '-warp', '1', '1', '-file'].concat(ROOM_FILES.map(pw)) });
  const code = await waitFor(async () => logCode(H), 30000);
  if (!check(!!code, 'the native host made a room', H.text().slice(-300))) { return; }
  const B = await openPage(w, 'B', { query: 'join=' + code, args: LUMPS });
  await clickStart(B);
  const pb = await waitPlayers(B, 2, 90000);
  check(!!pb, 'the browser joiner is in the room', JSON.stringify(await B.panel()) + ' ' + JSON.stringify(await B.net()));
  const info = await dlInfo(B);
  check(JSON.stringify(info.files.sort()) === JSON.stringify(ROOM_FILES.slice().sort()), 'it downloaded the host\'s three files', JSON.stringify(info.files));
  await playAndCompare('native host', [H, B]);
  await B.quit(); await H.quit();
  await Promise.all([B.waitEnd(15000), H.waitEnd(15000)]);
  await w.close();
} };

// ---- what must not be sent, and what the joiner refuses ----------------------------------------------------------

const HOSTILE = process.env.PWAD_HOSTILE || path.join(root, 'build', 'native-hostile', 'bin', 'doomlegacy');
function serveFiles(w, names) { names.forEach((n) => w.ds.set('/' + n, () => ({ body: fs.readFileSync(pw(n)), type: 'application/octet-stream' }))); }
// what the joiner's page shows as the end of its network game
async function endNote(m, ms) {
  return waitFor(async () => { const n = await m.net(); return n && n.kind === 3 ? n : null; }, ms || 60000);
}

SCENARIOS['room-refuse'] = { desc: 'AC2: the IWAD is never sent (a hostile joiner; a PWAD slot that holds a renamed IWAD, browser host and native host); a damaged file, a too big pack, a host that leaves, extra and misordered PWADs are refused in plain words', run: async () => {
  makePwads([]);
  // a 70 MB PWAD (over the page's limit) and an IWAD kept under a PWAD's name
  { const hdr = Buffer.alloc(12); hdr.write('PWAD', 0); hdr.writeInt32LE(1, 4); const body = Buffer.alloc(70 * 1048576, 3); hdr.writeInt32LE(12 + body.length, 8);
    const d = Buffer.alloc(16); d.writeInt32LE(12, 0); d.writeInt32LE(body.length, 4); d.write('JUNK', 8); fs.writeFileSync(pw('big70.wad'), Buffer.concat([hdr, body, d])); }
  const w = await newWorld();
  serveFiles(w, ['iwad-renamed.wad', 'map-a.wad', 'map-b.wad']);

  // 1. a joiner that asks for the IWAD (the throwaway build DL_TEST_ASK_FOR_IWAD) is refused by a browser host with PWADs
  if (!process.env.PWAD_HOSTILE) { execFileSync(path.join(root, 'tests', 'web', 'build-test-variant.sh'), ['hostile'], { stdio: 'inherit' }); }
  const A = await openPage(w, 'A', { query: 'host' });
  await openList(A); await settle(A);
  await addFiles(A, ['map-a.wad', 'map-b.wad']);
  await clickStart(A);
  const pA = await waitPanel(A, 60000);
  if (!check(!!pA, 'the browser host (two PWADs) made a room', JSON.stringify(await A.panel()))) { return; }
  const H = startNative(w, 'H1', { game: HOSTILE, args: ['-connect', pA.code, '-file', pw('map-a.wad'), pw('map-b.wad')] });
  await H.waitEnd(40000);
  const ht = H.text();
  check(/The host does not send the IWAD doom1.wad: use your own copy/.test(ht), 'a joiner that asks the browser host for the IWAD is told "The host does not send the IWAD doom1.wad: use your own copy"', ht.slice(-300));
  check(/Client \d+ asked for the IWAD, doom1.wad: not sent/.test(await A.out()), 'the host logged that it did not send it');
  await H.kill();
  await A.quit(); await A.waitEnd(15000);

  // 2. a browser host whose PWAD slot holds a renamed IWAD (put in /work by the test hook, given as -file): it refuses to send it
  const A2 = await openPage(w, 'A2', { query: 'host', params: { files: '/iwad-renamed.wad' }, args: ['-file', '/work/iwad-renamed.wad'] });
  await clickStart(A2);
  const p2 = await waitPanel(A2, 60000);
  if (!check(!!p2, 'a browser host with a renamed IWAD as a PWAD made a room', JSON.stringify(await A2.panel()))) { return; }
  const J = await openPage(w, 'J', { query: 'join=' + p2.code });
  await clickStart(J);
  const e1 = await endNote(J, 90000);
  check(!!e1 && /The host does not send iwad-renamed.wad: it is an IWAD/.test(e1.text) && /Only PWADs are sent, never game data/.test(e1.say), 'a browser joiner is told, in plain words, that the host does not send it (an IWAD)', JSON.stringify(e1));
  check(/not sent, it is an IWAD/.test(await A2.out()), 'the browser host logged why it did not send the file');
  const got = await J.page.evaluate(() => window.dlTest.listFiles('/work/DOWNLOAD').length);
  check(got === 0 || (await J.page.evaluate(() => window.dlTest.listFiles('/work/DOWNLOAD'))).every((n) => !/iwad/i.test(n)) , 'and no IWAD data arrived on the joiner', String(got));
  await A2.quit(); await A2.waitEnd(15000);

  // 3. a native host with the same: it refuses too, to a native and to a browser joiner
  fs.copyFileSync(pw('iwad-renamed.wad'), path.join(tmpRoot, 'renamed.wad'));
  const NH = startNative(w, 'NH', { args: ['-server', '1', '-warp', '1', '1', '-file', path.join(tmpRoot, 'renamed.wad')] });
  const c3 = await waitFor(async () => logCode(NH), 30000);
  const J2 = await openPage(w, 'J2', { query: 'join=' + c3 });
  await clickStart(J2);
  const e3 = await endNote(J2, 90000);
  check(!!e3 && /The host does not send renamed.wad: it is an IWAD/.test(e3.text), 'a native host refuses to send a renamed IWAD to a browser joiner', JSON.stringify(e3));
  check(/not sent, it is an IWAD/.test(NH.text()), 'and logged it');
  const NJ = startNative(w, 'NJ', { args: ['-connect', c3] });
  await NJ.waitEnd(40000);
  check(/The host does not send renamed.wad: it is an IWAD/.test(NJ.text()), 'and to a native joiner', NJ.text().slice(-300));
  await NH.kill(); await NJ.kill();

  // 4. a pack over the page's limit: the joiner says so, with the size, and downloads nothing
  const NB = startNative(w, 'NB', { args: ['-server', '1', '-warp', '1', '1', '-file', pw('big70.wad')] });
  const c4 = await waitFor(async () => logCode(NB), 30000);
  const J3 = await openPage(w, 'J3', { query: 'join=' + c4 });
  await clickStart(J3);
  const e4 = await endNote(J3, 60000);
  check(!!e4 && /The host's file big70.wad is 70.0 MB, more than this page takes \(64.0 MB in all\)/.test(e4.text), 'a host\'s 70 MB PWAD: "the host\'s file big70.wad is 70.0 MB, more than this page takes (64.0 MB in all)"', JSON.stringify(e4));
  check(!!e4 && e4.say === e4.text, 'shown on the page as it is', e4 && e4.say);
  check(!/TEST: file sent/.test(NB.text()), 'and the host was never asked for it (no "TEST: file sent" line)');
  await NB.kill();

  // 5. a file that is not the one the host listed (one byte changed on the host's disk after it loaded the file)
  const damaged = path.join(tmpRoot, 'dam.wad');
  fs.copyFileSync(pw('map-a.wad'), damaged);
  const ND = startNative(w, 'ND', { args: ['-server', '1', '-warp', '1', '1', '-file', damaged] });
  const c5 = await waitFor(async () => logCode(ND), 30000);
  { const b = fs.readFileSync(damaged); b[100] ^= 0x55; fs.writeFileSync(damaged, b); }
  const J4 = await openPage(w, 'J4', { query: 'join=' + c5 });
  await clickStart(J4);
  const e5 = await endNote(J4, 90000);
  check(!!e5 && /The file dam.wad from the host did not arrive intact/.test(e5.text), 'a file whose bytes are not the ones the host listed (another MD5) is refused: "did not arrive intact"', JSON.stringify(e5));
  const left = await J4.page.evaluate(() => window.dlTest.listFiles('/work/DOWNLOAD'));
  check(left.length === 0, 'and the file is taken out of the joiner\'s file system (nothing named dam.wad is left in DOWNLOAD/)', JSON.stringify(left));
  const kept = await J4.page.evaluate(() => window.dlPwadKept || []);
  check(kept.length === 0, 'and is not kept in the page\'s store', JSON.stringify(kept));
  await ND.kill();

  // 6. a joiner that has a PWAD loaded that the host does not: refused. (the test hook gives the page -file)
  const NE = startNative(w, 'NE', { args: ['-server', '1', '-warp', '1', '1'] });
  const c6 = await waitFor(async () => logCode(NE), 30000);
  const J5 = await openPage(w, 'J5', { query: 'join=' + c6, params: { files: '/map-a.wad' }, args: ['-file', '/work/map-a.wad'] });
  await clickStart(J5);
  const e6 = await endNote(J5, 60000);
  check(!!e6 && /you have map-a.wad loaded and the host does not/.test(e6.text), 'a joiner with a PWAD loaded that the host has not is refused in plain words', JSON.stringify(e6));
  await NE.kill();
  // 7. the same files in another order
  const NO = startNative(w, 'NO', { args: ['-server', '1', '-warp', '1', '1', '-file', pw('map-a.wad'), pw('map-b.wad')] });
  const c7 = await waitFor(async () => logCode(NO), 30000);
  const J6 = await openPage(w, 'J6', { query: 'join=' + c7, params: { files: '/map-a.wad,/map-b.wad' }, args: ['-file', '/work/map-b.wad', '/work/map-a.wad'] });
  await clickStart(J6);
  const e7 = await endNote(J6, 60000);
  check(!!e7 && /you have map-b.wad loaded where the host has map-a.wad/.test(e7.text), 'the same PWADs in another order are refused in plain words', JSON.stringify(e7));
  await NO.kill();

  // 7b. a host with sv_download_files 0 answers a request instead of leaving the joiner to wait
  const NS = startNative(w, 'NS', { args: ['-server', '1', '-warp', '1', '1', '+sv_download_files', '0', '-file', pw('map-a.wad')] });
  const c7b = await waitFor(async () => logCode(NS), 30000);
  const J8 = await openPage(w, 'J8', { query: 'join=' + c7b });
  await clickStart(J8);
  const e7b = await endNote(J8, 30000);
  check(!!e7b && /does not send its PWADs \(it has file sending turned off\)/.test(e7b.say), 'a host that has file sending off answers the joiner in plain words (it does not leave it waiting)', JSON.stringify(e7b));
  await NS.kill();

  // 7c. a host that sends an IWAD kept under a PWAD's name anyway (the throwaway build DL_TEST_SEND_ANY): the joiner's own check refuses it
  const SENDANY = process.env.PWAD_SENDANY || path.join(root, 'build', 'native-sendany', 'bin', 'doomlegacy');
  if (!process.env.PWAD_SENDANY) { execFileSync(path.join(root, 'tests', 'web', 'build-test-variant.sh'), ['sendany'], { stdio: 'inherit' }); }
  const NY = startNative(w, 'NY', { game: SENDANY, args: ['-server', '1', '-warp', '1', '1', '-file', path.join(tmpRoot, 'renamed.wad')] });
  const c7c = await waitFor(async () => logCode(NY), 30000);
  const J9 = await openPage(w, 'J9', { query: 'join=' + c7c });
  await clickStart(J9);
  const e7c = await endNote(J9, 90000);
  check(!!e7c && /The file renamed.wad from the host is not a PWAD \(it does not start with PWAD\): it is not loaded/.test(e7c.text), 'a host that sends an IWAD as a PWAD anyway: the joiner refuses it by its header ("is not a PWAD")', JSON.stringify(e7c));
  const wfJ = await J9.page.evaluate(() => (window.dlOut || []).filter((l) => /^TEST: wadfile/.test(l)).length);
  check(wfJ === 0, 'and it never loaded the file as a game file');
  await NY.kill();

  // 7d. a native host with a zip as -file still sends the zip to a native joiner (upstream's ZIPWAD behaviour, unchanged outside the browser's rules)
  fs.copyFileSync(pw('pack.zip'), path.join(tmpRoot, 'pack.zip'));
  const NZ = startNative(w, 'NZ', { args: ['-server', '1', '-warp', '1', '1', '-file', path.join(tmpRoot, 'pack.zip')] });
  const c7d = await waitFor(async () => logCode(NZ), 30000);
  const NZJ = startNative(w, 'NZJ', { args: ['-connect', c7d] });
  const sentZip = await waitFor(async () => /TEST: file sent pack.zip to node/.test(NZ.text()), 30000);
  check(!!sentZip, 'a native host sends its -file pack.zip to a native joiner, as before', NZ.text().slice(-300));
  await sleep(2000);
  check(fs.existsSync(path.join(NZJ.dir, 'DOWNLOAD', 'pack.zip')) && fs.statSync(path.join(NZJ.dir, 'DOWNLOAD', 'pack.zip')).size === size('pack.zip'), 'and the joiner has the whole zip in DOWNLOAD/');
  await NZ.kill(); await NZJ.kill();

  // 8. the host leaves during the download (slow transfer: -bandwidth 5000, a 5 MB pack)
  makePwads([5]);
  const NL = startNative(w, 'NL', { args: ['-server', '1', '-warp', '1', '1', '-bandwidth', '5000', '-file', pw('pad-5.wad')] });
  const c8 = await waitFor(async () => logCode(NL), 30000);
  const J7 = await openPage(w, 'J7', { query: 'join=' + c8 });
  await clickStart(J7);
  await waitFor(async () => (await J7.page.evaluate(() => window.dlPwadLog.length)) > 3, 30000);
  const t0 = now();
  await NL.kill();
  const e8 = await endNote(J7, 60000);
  check(!!e8, 'when the host leaves during the download the page ends the join with a note', JSON.stringify(e8));
  check(!!e8 && /host (left|stopped|ended)|Server Timeout|stopped answering|sending/i.test(e8.say + e8.text), 'in plain words about the host', JSON.stringify(e8));
  console.log('  (the page says: ' + JSON.stringify(e8) + ')');
  console.log('  (the note came ' + ((now() - t0) / 1000).toFixed(1) + ' s after the host was killed)');
  const dl = await J7.page.evaluate(() => document.getElementById('pwadget').hidden);
  check(dl === true, 'and the download display is gone');
} };

// ---- a host that sends damaged fragments (the throwaway build DL_TEST_BAD_FRAGMENT, -testbadfrag N) ----------------------
SCENARIOS['badfrag'] = { desc: 'fix round 1: a fragment past the end of the file, one longer than its packet, an early end flag: the joiner stops the download in words; a duplicated and an overlapping fragment are counted once', run: async () => {
  makePwads([]);
  const BAD = process.env.PWAD_BADFRAG || path.join(root, 'build', 'native-badfrag', 'bin', 'doomlegacy');
  if (!process.env.PWAD_BADFRAG) { execFileSync(path.join(root, 'tests', 'web', 'build-test-variant.sh'), ['badfrag'], { stdio: 'inherit' }); }
  const w = await newWorld();
  for (const [kind, what] of [[1, 'a fragment past the end of the file'], [2, 'a size longer than the packet'], [3, 'an end flag too early']]) {
    const H = startNative(w, 'H' + kind, { game: BAD, args: ['-server', '1', '-warp', '1', '1', '-testbadfrag', String(kind), '-file', pw('map-a.wad'), pw('map-b.wad')] });
    const code = await waitFor(async () => logCode(H), 30000);
    const J = await openPage(w, 'J' + kind, { query: 'join=' + code });
    await clickStart(J);
    const e = await endNote(J, 60000);
    check(!!e && /The host sent a damaged piece of map-[ab].wad \(a fragment (longer than its packet|past the end of the file the host listed)\): the download was stopped/.test(e.text), `${what}: the page ends the join in words`, JSON.stringify(e));
    check(!(await J.page.evaluate(() => (window.dlTest.listFiles('/work/DOWNLOAD') || []).length)), `${what}: and the file is not left in DOWNLOAD/`, JSON.stringify(await J.page.evaluate(() => window.dlTest.listFiles('/work/DOWNLOAD'))));
    // a native joiner: the fragment is refused (logged), the game does not crash and does not write past the file
    const N = startNative(w, 'N' + kind, { args: ['-connect', code] });
    await sleep(15000);
    check((await N.alive()) && /Got_Filetxpak: a fragment/.test(N.text()), `${what}: a native joiner logs it, ignores it and goes on running`, N.text().slice(-200));
    await N.kill(); await H.kill();
    await J.kill();
  }
  // the join's savegame: a fragment far past any savegame (fix round 2): the joiner ends the join, in words, and does not wait for ever
  {
    const H5 = startNative(w, 'H5', { game: BAD, args: ['-server', '1', '-warp', '1', '1', '-testbadfrag', '5'] });
    const c5 = await waitFor(async () => logCode(H5), 30000);
    await sleep(3000);
    const J5 = await openPage(w, 'J5', { query: 'join=' + c5 });
    await clickStart(J5);
    const e5 = await endNote(J5, 60000);
    check(!!e5 && /The host sent a damaged piece of .*\(a fragment past the longest savegame this game takes\): the download was stopped/.test(e5.text), 'a savegame fragment far past any savegame: the page ends the join in words', JSON.stringify(e5));
    await H5.kill();
    const H5n = startNative(w, 'H5n', { game: BAD, args: ['-server', '1', '-warp', '1', '1', '-testbadfrag', '5'] });
    const c5n = await waitFor(async () => logCode(H5n), 30000);
    await sleep(3000);
    const N5 = startNative(w, 'N5', { args: ['-connect', c5n, '-testconnectpasses'] });
    const ended = await waitFor(async () => /a fragment past the longest savegame this game takes\): the download was stopped/.test(N5.text()), 40000);
    check(!!ended, 'a native joiner says so on its console and ends the join', N5.text().split('\n').filter((l) => !/^TEST: census/.test(l)).slice(-14).join(' | '));
    const passes = () => (N5.text().match(/TEST: connect passes/g) || []).length;
    await sleep(1000);
    const p0 = passes();
    await sleep(6000);
    check(passes() === p0, `and its connect loop has ended (the number of "connect passes" lines stays ${p0} over 6 s)`, passes() + ' lines');
    check((await N5.alive()) && !/player \d+ added/.test(N5.text().split('The host sent a damaged piece').slice(1).join('')), 'and is back at its title screen (running, in no game), not waiting for the rest', N5.text().slice(-200));
    await N5.kill(); await J5.kill(); await H5n.kill();
  }
  // a host that lists a size no file has (0xFFFFFFFD wraps a 32-bit bitmap size): joiners stop at once; run with PWAD_ASAN=path to an ASan
  // build of the game as the joiner to see the heap overflow that this used to be (a native joiner trusted the size)
  {
    const H6 = startNative(w, 'H6', { game: BAD, args: ['-server', '1', '-warp', '1', '1', '-testlistsize', '0xFFFFFFFD', '-file', pw('map-a.wad')] });
    const c6 = await waitFor(async () => logCode(H6), 30000);
    if (!check(!!c6, 'the host that lies about a size made a room', H6.text().slice(-500))) { return; }
    await sleep(3000);      // the lie starts once the host's level runs
    const J6 = await openPage(w, 'J6', { query: 'join=' + c6 });
    await clickStart(J6);
    const e6 = await endNote(J6, 60000);
    check(!!e6 && /The host lists a file, map-a.wad, of 4294967293 bytes: no file is that long/.test(e6.text), 'a browser joiner refuses a listed size no file has', JSON.stringify(e6));
    const ASAN = process.env.PWAD_ASAN || path.join(root, 'build', 'asan', 'bin', 'doomlegacy');
    const joinerBin = fs.existsSync(ASAN) ? ASAN : GAME;
    const N6 = startNative(w, 'N6', { game: joinerBin, args: ['-connect', c6] });
    const stopped = await waitFor(async () => /no file is that long/.test(N6.text()), 40000);
    await sleep(2000);
    check(!!stopped && !/AddressSanitizer|heap-buffer-overflow/.test(N6.text()), `a native joiner (${joinerBin === ASAN ? 'the ASan build' : 'the normal build'}) refuses it with no memory error`, N6.text().split('\n').filter((l) => /Sanitizer|ERROR|no file is that long/.test(l)).slice(0, 3).join(' | '));
    await N6.kill(); await J6.kill(); await H6.kill();
  }
  // the same fragment twice and an overlapping one: each byte counts once, the file completes, and the joiner is in step
  const H4 = startNative(w, 'H4', { game: BAD, args: ['-server', '1', '-warp', '1', '1', '-testbadfrag', '4', '-file', pw('map-a.wad'), pw('map-b.wad')] });
  const c4 = await waitFor(async () => logCode(H4), 30000);
  const J4 = await openPage(w, 'J4', { query: 'join=' + c4 });
  await clickStart(J4);
  const p4 = await waitPlayers(J4, 2, 90000);
  check(!!p4, 'a fragment sent twice and one that overlaps it: the download still completes and the joiner is in the room', JSON.stringify(await J4.net()));
  const sizes = await J4.page.evaluate(() => ['map-a.wad', 'map-b.wad'].map((n) => { const b = window.dlTest.readFile('/work/DOWNLOAD/' + n); return b ? b.length : -1; }));
  check(sizes[0] === size('map-a.wad') && sizes[1] === size('map-b.wad'), 'with both files whole', JSON.stringify(sizes));
  await w.close();
} };

// ---- transfer speed (AC3) --------------------------------------------------------------------------------------

// A browser host with pad-N.wad; a first joiner (C) downloads it and plays; then B, with an empty store, joins and downloads
// it while A and C play. Returns what was measured. o.transport: 'ws' or 'wt'; o.impair: the page's impairment spec.
async function speedRun(mb, o) {
  const wt = o.transport === 'wt';
  const w = await newWorld({ configRelay: false, relayArgs: wt ? ['-wt', '127.0.0.1:0', '-dev-cert'] : [] });
  const res = { mb, transport: o.transport, impair: !!o.impair };
  try {
    const params = (seed) => {
      const q = { relay: w.relay.ws };
      if (wt) { q.relay_wt = w.relay.wt; q.relay_cert = w.relay.cert; }
      if (o.impair) { q.impair = `lat=${o.lat || 30},jit=10,loss=3,dup=2,reorder=3,seed=` + seed; }
      return q;
    };
    const name = `pad-${mb}.wad`;
    const A = await openPage(w, 'A', { query: 'host', params: params(1), args: process.env.PWAD_BANDWIDTH ? ['-bandwidth', process.env.PWAD_BANDWIDTH] : [] });
    await openList(A); await settle(A);
    await addFiles(A, [name]);
    await clickStart(A);
    const p0 = await waitPanel(A, 60000);
    if (!p0) { res.error = 'no room'; return res; }
    const code = p0.code;
    const join = async (nm, seed) => {
      const B = await openPage(w, nm, { query: 'join=' + code, params: params(seed) });
      const t0 = now();
      await clickStart(B);
      return { B, t0 };
    };
    // C first (its download is measured too, with nobody else but the host)
    const c = await join('C', 2);
    const pc = await waitPlayers(c.B, 2, +(process.env.PWAD_WAIT || 20 * 60 * 1000));
    if (!pc) { res.error = 'C did not join: ' + JSON.stringify(await c.B.net()) + ' | host: ' + (await A.out()).split('\n').slice(-6).join(' | ') + ' | joiner: ' + (await c.B.out()).split('\n').slice(-6).join(' | ') + ' | progress ' + JSON.stringify((await c.B.page.evaluate(() => window.dlPwadLog)).slice(-3)); return res; }
    const ic = await dlInfo(c.B);
    const lc = (await c.B.page.evaluate(() => window.dlPwadLog)).filter((r) => r[1] === 1);
    res.first = { sec: (lc[lc.length - 1][0] - lc[0][0]) / 1000, toRoom: (now() - c.t0) / 1000 };
    res.firstKBs = size(name) / 1024 / res.first.sec;
    // control: the same two players' tic rate over 20 s with nobody downloading (the impairment alone)
    const idle = { A: [], C: [] };
    { const t1 = now(); while (now() - t1 < 20000) { idle.A.push([now(), await A.dumpTics()]); idle.C.push([now(), await c.B.dumpTics()]); await sleep(300); } }
    const rateOf = (arr) => {
      let min = Infinity;
      for (let i = 0; i < arr.length; i++) { let j = i; while (j < arr.length && arr[j][0] - arr[i][0] < 3000) { j++; } if (j < arr.length) { min = Math.min(min, (arr[j][1] - arr[i][1]) * 1000 / (arr[j][0] - arr[i][0])); } }
      return { avg: (arr[arr.length - 1][1] - arr[0][1]) * 1000 / (arr[arr.length - 1][0] - arr[0][0]), min: min === Infinity ? null : min };
    };
    res.idleA = rateOf(idle.A); res.idleC = rateOf(idle.C);
    // the tic rate of A and C while B downloads: sample the dumps
    await sleep(3000);
    const samples = { A: [], C: [] };
    const sampler = setInterval(async () => {
      try { samples.A.push([now(), await A.dumpTics()]); samples.C.push([now(), await c.B.dumpTics()]); } catch (e) { /* closing */ }
    }, 300);
    const b = await join('B', 3);
    const pb = await waitPlayers(b.B, 3, +(process.env.PWAD_WAIT || 20 * 60 * 1000));
    clearInterval(sampler);
    if (!pb) { res.error = 'B did not join: ' + JSON.stringify(await b.B.net()) + ' | host: ' + (await A.out()).split('\n').slice(-6).join(' | ') + ' | joiner: ' + (await b.B.out()).split('\n').slice(-6).join(' | ') + ' | progress ' + JSON.stringify((await b.B.page.evaluate(() => window.dlPwadLog)).slice(-3)); return res; }
    const lb = (await b.B.page.evaluate(() => window.dlPwadLog)).filter((r) => r[1] === 1);
    const startMs = lb[0][0], endMs = lb[lb.length - 1][0];
    const perfNow = await b.B.page.evaluate(() => Math.round(performance.now()));
    const wall0 = b.t0;
    res.second = { sec: (endMs - startMs) / 1000, toRoom: (now() - b.t0) / 1000 };
    res.secondKBs = size(name) / 1024 / res.second.sec;
    // the window of the download in wall-clock time: B's perf clock at the end of the download is endMs; now() - (perfNow - endMs)
    const dlEnd = now() - (perfNow - endMs), dlStart = now() - (perfNow - startMs);
    const rate = (arr) => {
      const inWin = arr.filter((s) => s[0] >= dlStart && s[0] <= dlEnd);
      if (inWin.length < 2) { return null; }
      const tics = inWin[inWin.length - 1][1] - inWin[0][1], secs = (inWin[inWin.length - 1][0] - inWin[0][0]) / 1000;
      // the slowest 3 s inside the window
      let min = Infinity;
      for (let i = 0; i < inWin.length; i++) {
        let j = i; while (j < inWin.length && inWin[j][0] - inWin[i][0] < 3000) { j++; }
        if (j < inWin.length) { min = Math.min(min, (inWin[j][1] - inWin[i][1]) * 1000 / (inWin[j][0] - inWin[i][0])); }
      }
      return { avg: tics / secs, min: min === Infinity ? null : min, secs };
    };
    res.rateA = rate(samples.A); res.rateC = rate(samples.C);
    res.plays = await b.B.alive();
    const fault = [A, c.B, b.B].filter((m) => FAULTS.test(m.text()));
    res.faults = fault.map((m) => m.name + ': ' + (FAULTS.exec(m.text()) || [''])[0]);
    res.transportOk = wt ? /relay-wt/.test(A.text() + await A.out()) : true;
    await A.quit(); await c.B.quit(); await b.B.quit();
    await Promise.all([A.waitEnd(15000), c.B.waitEnd(15000), b.B.waitEnd(15000)]);
  } finally { await w.close(); }
  return res;
}

SCENARIOS['speed'] = { desc: 'AC3: how long PWADs of 1, 5 and 20 MB take to reach a browser joiner (PWAD_SPEED=1,5,20 PWAD_TRANSPORT=ws,wt PWAD_IMPAIR=0,1), and the host\'s tic rate meanwhile', run: async () => {
  const sizes = (process.env.PWAD_SPEED || '1').split(',').map(Number);
  makePwads(sizes);
  for (const mb of sizes) {
    for (const tr of (process.env.PWAD_TRANSPORT || 'ws').split(',')) {
      for (const im of (process.env.PWAD_IMPAIR || '0').split(',')) {
        const r = await speedRun(mb, { transport: tr, impair: im === '1', lat: +process.env.PWAD_LAT || 0 });
        const f = (x) => (x === null || x === undefined ? 'n/a' : x.toFixed(1));
        console.log(`  SPEED ${mb} MB ${tr} ${im === '1' ? 'impaired' + (process.env.PWAD_LAT ? ' lat ' + process.env.PWAD_LAT + ' each way' : '') : 'clean'}: ` + (r.error ? 'ERROR ' + r.error : `first joiner ${f(r.first.sec)} s (${f(r.firstKBs)} KB/s, in the room after ${f(r.first.toRoom)} s); ` +
          `second joiner ${f(r.second.sec)} s (${f(r.secondKBs)} KB/s, in the room after ${f(r.second.toRoom)} s); host tic rate during it: avg ${f(r.rateA && r.rateA.avg)}, slowest 3 s ${f(r.rateA && r.rateA.min)}; first joiner: avg ${f(r.rateC && r.rateC.avg)}, slowest 3 s ${f(r.rateC && r.rateC.min)}; CONTROL with no download over 20 s: host ${f(r.idleA && r.idleA.avg)} / ${f(r.idleA && r.idleA.min)}, first joiner ${f(r.idleC && r.idleC.avg)} / ${f(r.idleC && r.idleC.min)}`));
        check(!r.error, `${mb} MB ${tr} ${im === '1' ? 'impaired' : 'clean'}: both joiners got the file and joined`, r.error);
        if (!r.error) {
          check(r.plays, `${mb} MB ${tr}: the second joiner plays`);
          check(r.faults.length === 0, `${mb} MB ${tr}: no consistency fault or page error`, r.faults.join('; '));
          check(r.transportOk, `${mb} MB ${tr}: the transport was ${tr}`);
          if (process.env.PWAD_LAT) { /* a long round trip: the minute is for the loopback link, not for 200 or 400 ms */ }
          else if (mb <= 5) { check(r.first.sec < 60 && r.second.sec < 60, `${mb} MB ${tr}: the file took under a minute (${f(r.first.sec)} s, ${f(r.second.sec)} s)`); }
          else { check(r.first.sec < 90 && r.second.sec < 90, `${mb} MB ${tr}: the file took under 90 s (${f(r.first.sec)} s, ${f(r.second.sec)} s)`); }
          if (r.rateA && r.rateA.secs >= 6) { check(r.rateA.avg >= 0.9 * 35 && r.rateC.avg >= 0.9 * 35, `${mb} MB ${tr}: the players in the room kept 35 tics a second while it downloaded (host ${f(r.rateA.avg)}, other ${f(r.rateC.avg)})`); }
        }
      }
    }
  }
} };

// ---- zip bombs, and the zip's CRC-32 (made here, at test time) -------------------------------------------------------

const zlib = require('zlib');
// entries: [{ name, data (Buffer), shareWith: index of an entry whose local data this one points at, declare: usize to declare, crc: override }]
function makeZip(entries) {
  const locals = [], offs = [], cds = [];
  let pos = 0;
  entries.forEach((en, i) => {
    if (en.shareWith !== undefined) { offs.push(offs[en.shareWith]); en.comp = entries[en.shareWith].comp; en.crc32 = entries[en.shareWith].crc32; en.usize = entries[en.shareWith].usize; return; }
    en.comp = zlib.deflateRawSync(en.data, { level: 9 });
    en.crc32 = zlib.crc32(en.data);
    en.usize = en.data.length;
    const nm = Buffer.from(en.name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(en.crc32, 14); lh.writeUInt32LE(en.comp.length, 18); lh.writeUInt32LE(en.usize, 22); lh.writeUInt16LE(nm.length, 26);
    const rec = Buffer.concat([lh, nm, en.comp]);
    offs.push(pos); pos += rec.length; locals.push(rec);
  });
  entries.forEach((en, i) => {
    const nm = Buffer.from(en.name);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(en.crcField !== undefined ? en.crcField : en.crc32, 16); c.writeUInt32LE(en.comp.length, 20); c.writeUInt32LE(en.declare !== undefined ? en.declare : en.usize, 24);
    c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(offs[i], 42);
    cds.push(c, nm);
  });
  const cd = Buffer.concat(cds);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(pos, 16);
  return Buffer.concat(locals.concat([cd, e]));
}
function pwadOf(n, fill) {      // a PWAD of n bytes of lump data (one lump)
  const hdr = Buffer.alloc(12); hdr.write('PWAD', 0); hdr.writeInt32LE(1, 4); hdr.writeInt32LE(12 + n, 8);
  const body = Buffer.alloc(n, fill || 0);
  const d = Buffer.alloc(16); d.writeInt32LE(12, 0); d.writeInt32LE(n, 4); d.write('JUNK', 8);
  return Buffer.concat([hdr, body, d]);
}

SCENARIOS['zips'] = { desc: 'fix round 1: a zip whose entries share one local header, one whose entries together pass the limit, and one whose CRC-32 is wrong (the data is fine) are refused', run: async () => {
  makePwads([]);
  const w = await newWorld({ relay: false });
  const A = await openPage(w, 'A');
  await openList(A); await settle(A);
  const put = (name, buf) => fs.writeFileSync(path.join(PW, name), buf);
  // 12 entries that all point at one 60 MB stream
  const big = pwadOf(60 * 1048576 - 28, 1);
  put('shared.zip', makeZip([{ name: 'a.wad', data: big }].concat(Array.from({ length: 11 }, (_, i) => ({ name: `w${i}.wad`, shareWith: 0 })))));
  const t0 = now();
  const m1 = await addFiles(A, ['shared.zip']);
  const dup = m1.filter((x) => /points at the same data as a.wad: it is not unpacked again/.test(x)).length;
  check(dup === 11, `a zip whose 12 entries share one 60 MB stream unpacks it once and refuses the other 11 (${dup}) in ${((now() - t0) / 1000).toFixed(1)} s`, JSON.stringify(m1.slice(0, 3)));
  const heap1 = await A.page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
  await L.click(A.page, '#pwadclear'); await settle(A);
  // three different 30 MB entries: the third passes the 64 MB
  put('three.zip', makeZip([0, 1, 2].map((i) => ({ name: `e${i}.wad`, data: pwadOf(30 * 1048576, i + 1) }))));
  const m2 = await addFiles(A, ['three.zip']);
  check(m2.some((x) => /e2.wad in three.zip \(30.0 MB\) is not unpacked: with what came before it would pass the 64.0 MB/.test(x)), 'three 30 MB entries: the third is not unpacked (the unpacked bytes of one zip are counted against the limit)', JSON.stringify(m2.slice(-3)));
  check((await A.page.evaluate(() => window.dlPwads.total)) <= 64 * 1048576, 'and the list is within the limit');
  await L.click(A.page, '#pwadclear'); await settle(A);
  // a zip with the list already holding 40 MB: its 30 MB entry is not unpacked at all
  put('forty.wad', pwadOf(40 * 1048576, 9));
  await addFiles(A, ['forty.wad']);
  put('one30.zip', makeZip([{ name: 'x.wad', data: pwadOf(30 * 1048576, 7) }]));
  const m3 = await addFiles(A, ['one30.zip']);
  check(m3.some((x) => /x.wad in one30.zip \(30.0 MB\) is not unpacked: with what came before it would pass/.test(x)), 'a zip is held to the room the list has left (24 MB): a 30 MB entry is not unpacked', JSON.stringify(m3));
  await L.click(A.page, '#pwadclear'); await settle(A);
  // an entry that says it is small and is not: stopped as it unpacks
  put('lying.zip', makeZip([{ name: 'l.wad', data: pwadOf(5 * 1048576, 3), declare: 1000 }]));
  const m4 = await addFiles(A, ['lying.zip']);
  check(m4.some((x) => /l.wad in lying.zip: .*longer than the zip says/.test(x)), 'an entry that is longer than its declared size is stopped as it unpacks', JSON.stringify(m4));
  // a wrong CRC-32 field, the data fine (the browser's inflate succeeds)
  const good = pwadOf(2000, 5);
  put('crc.zip', makeZip([{ name: 'c.wad', data: good, crcField: (zlib.crc32(good) ^ 0x1234) >>> 0 }]));
  const m5 = await addFiles(A, ['crc.zip']);
  check((await listNames(A)).length === 0 && m5.some((x) => /c.wad in crc.zip is damaged \(its checksum is wrong\)/.test(x)), 'a zip whose CRC-32 is wrong but whose data inflates fine is refused: "its checksum is wrong"', JSON.stringify(m5));
  put('crc-ok.zip', makeZip([{ name: 'c.wad', data: good }]));
  const m6 = await addFiles(A, ['crc-ok.zip']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['c.wad']), 'and the same zip with the right CRC-32 is added (the check is on the CRC, not on the file)', JSON.stringify(m6));
  check(A.errors.length === 0, 'no page error', A.errors.join('; '));
  await w.close();
} };

// ---- the runner ------------------------------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--list')) {
    for (const [n, s] of Object.entries(SCENARIOS)) { console.log(n.padEnd(14) + s.desc); }
    return 0;
  }
  let runs = 1;
  const ri = argv.indexOf('--runs');
  if (ri >= 0) { runs = +argv[ri + 1] || 1; argv.splice(ri, 2); }
  const names = argv.length ? argv : Object.keys(SCENARIOS);
  for (const n of names) { if (!SCENARIOS[n]) { console.error('no scenario ' + n); return 2; } }
  const sig = () => { killAll().then(() => process.exit(130)); };
  process.on('SIGINT', sig); process.on('SIGTERM', sig);
  for (const n of names) {
    for (let r = 1; r <= runs; r++) {
      console.log(`== ${n}${runs > 1 ? ' (run ' + r + ')' : ''}: ${SCENARIOS[n].desc}`);
      const t0 = now();
      try { await SCENARIOS[n].run(r); } catch (e) { check(false, `${n}: the scenario threw`, e && e.stack || String(e)); }
      await killAll();
      console.log(`   (${((now() - t0) / 1000).toFixed(1)} s)`);
    }
  }
  return L.summary('pwad.js');
}
main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });

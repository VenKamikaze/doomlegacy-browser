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
  const url = w.relay ? w.relay.ws : '';
  const real = fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8');
  const text = url ? real.replace(/relay: ''/, `relay: '${url}'`) : real;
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
  m.out = async () => { try { return (await m.page.evaluate(() => window.dlOut)).join('\n'); } catch (err) { return ''; } };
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
async function openList(m) { await m.page.evaluate(() => { document.getElementById('pwadbox').open = true; }); }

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

const LUMPS = ['-testlumps', 'E1M1', 'THINGS', 'DSPISTOL', 'TROOA1', 'FLOOR4_8', 'DOOR3_6', 'TITLEPIC', 'tex:STARTAN3', '-testcensus'];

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
  const visible = await A.page.evaluate(() => { const b = document.getElementById('pwadbox'); return !b.hidden && b.getBoundingClientRect().width > 0; });
  check(visible, 'the start screen offers the PWAD list');

  // two .wad files and one .zip with two .wad files
  let msgs = await addFiles(A, ['map-a.wad', 'map-b.wad']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad']), 'two .wad files are added, in the order given', JSON.stringify(await listNames(A)));
  check(msgs.filter((x) => /^ok: Added/.test(x)).length === 2, 'the page says it added each', JSON.stringify(msgs));
  check(msgs.some((x) => /map-a.wad .*maps E1M1/.test(x)), 'and which maps a file holds', JSON.stringify(msgs));
  // remove both, then the order test
  await A.page.click('#pwadlist li[data-name="map-b.wad"] .remove');
  await settle(A);
  await A.page.click('#pwadlist li[data-name="map-a.wad"] .remove');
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
  await A.page.click('#pwadlist li[data-name="map-b.wad"] .up');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad', 'res.wad']), 'Up moves a file one place earlier', JSON.stringify(await listNames(A)));
  await A.page.click('#pwadlist li[data-name="map-a.wad"] .down');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-b.wad', 'map-a.wad', 'res.wad']), 'Down moves a file one place later', JSON.stringify(await listNames(A)));
  const ends = await A.page.evaluate(() => [document.querySelector('#pwadlist li:first-child .up').disabled, document.querySelector('#pwadlist li:last-child .down').disabled]);
  check(ends[0] && ends[1], 'Up on the first file and Down on the last are disabled', JSON.stringify(ends));
  await A.page.click('#pwadlist li[data-name="map-b.wad"] .down');
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-a.wad', 'map-b.wad', 'res.wad']), 'order: map-a, map-b, res', JSON.stringify(await listNames(A)));

  // the list survives a reload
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
  await A.page.click('#pwadlist li[data-name="map-b.wad"] .up');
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
  // files that are no WAD: a .pk3, a .deh, a .lmp, a .txt
  for (const [ext, re] of [['pk3', /not supported: a .pk3 is a different kind of archive/], ['deh', /not supported as a file of its own: a DEHACKED patch works only when it is a DEHACKED lump inside a PWAD/],
                           ['lmp', /is a demo or a lump, not a PWAD/], ['txt', /is not a .wad or a .zip file/]]) {
    fs.writeFileSync(path.join(PW, 'x.' + ext), 'data\n');
    await refuse('x.' + ext, re, `a .${ext} file is refused with its reason`);
  }
  // zips
  await refuse('cut.zip', /cut.zip is not a zip file \(no end-of-archive record\), or is cut short/, 'a cut-off zip is refused');
  await refuse('nowad.zip', /nowad.zip has no .wad files in it/, 'a zip with no .wad in it is refused');
  const dm = await addFiles(A, ['damaged.zip']);
  check(JSON.stringify(await listNames(A)) === JSON.stringify(['map-b.wad']) && dm.some((x) => /^bad: res.wad in damaged.zip: .*(valid|checksum)/i.test(x)),
        'a zip with a damaged file in it refuses that file, names it, and adds the good one', JSON.stringify(dm));
  await A.page.click('#pwadclear');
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
  await A.page.click('#pwadclear');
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
  await A.page.click('#pwadclear');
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

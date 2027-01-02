#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Browser netplay (brief 04): Chromium pages (Playwright; never run `playwright install`) and native games play
// network games through a local vnet relay, and every machine's -testdump file is compared with the host's.
//
//   node tests/web/netplay.js --list                   # the scenarios
//   node tests/web/netplay.js ws wt                    # these, one after the other
//   node tests/web/netplay.js --runs 3 impaired        # 3 runs of each named scenario (default 1)
//   node tests/web/netplay.js                          # every scenario once
//   NETPLAY_SABOTAGE=name node tests/web/netplay.js ...   # a failure proof of the test itself (below)
//
// Failure proofs of the test's own checks (AC9; a source change is proved by a build with it reverted, see the Outcome):
//   NETPLAY_SABOTAGE=nowt      a WebTransport scenario's pages are given no relay_wt and relay_cert: they use the WebSocket, and the
//                              transport check must fail
//   NETPLAY_SABOTAGE=flip      one byte of the last machine's dump is changed before the comparison: it must see the difference
//   NETPLAY_SABOTAGE=short     the last machine's dump is cut to its first half: the length check must fail
//   NETPLAY_SABOTAGE=nogate    (testmode) page.js is served with its test-mode gate taken out: the "does nothing" checks must fail
//   NETPLAY_SABOTAGE=nomusic   (ws-music) the pages get -nomusic: the "played with real audio and music" checks must fail
//   NETPLAY_SABOTAGE=noerrpage (errors) the page's network bar is not read: the "failure visible on the page" checks must fail
//
// A deployed site (brief 06, tests/deploy/check-deploy.sh): with NETPLAY_SITE=https://game.example.org/games/doom-test/ (a test-mode
// copy of the site: config.js with testMode: true) the scenario `site` plays pages from that URL (NETPLAY_SITE_MACHINES, default bb), through the relay the site's
// config.js names, and a native game over the relay's UDP address NETPLAY_SITE_UDP (HOST:PORT); NETPLAY_SITE_TRANSPORT=wt|ws is the
// transport the pages must log, NETPLAY_CHROMIUM_ARGS a JSON array of Chromium flags (a host-resolver rule, a certificate, ...),
// NETPLAY_SITE_IWAD the native player's IWAD (default testdata/doom1.wad, the one the site serves). No local server or relay.
//
// Needs build/wasm/bin (scripts/build-wasm.sh), the native build/native/bin/doomlegacy (scripts/build-native.sh),
// testdata/freedoom1.wad (scripts/fetch-test-data.sh) and the relay (scripts/build-relay.sh, built here if it is
// missing). Run one scenario at a time on a machine that is not busy: the games run in real time and each takes a core.
//
// How a game is checked. Every machine plays Freedoom 1 E1M1 at normal pace (the pages are not given the test
// pacing: lockstep runs in real time) with -testdump, one 28-byte record of the state per game tic
// (doco/browser/building.md section 10). The test snapshots every file at one moment, after the last machine has
// played PLAY seconds since it joined, and compares each machine's file with the host's for every tic both have
// (tests/tools/testdump-diff.py --common). A joiner's file starts at its join tic.
//
// The relay is started per game, on ports it picks (UDP for the native players, the WebSocket for the pages, WebTransport
// with -dev-cert for the pages), with -origins the page's exact host:port. A page takes the relay from the test-only
// knobs of the address (?test=1&relay=ws://...&relay_wt=https://...&relay_cert=HASH&impair=SPEC).
'use strict';
const { chromium } = require('playwright');
const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serve } = require('../tools/serve.js');
const L = require('./lib.js');

const root = L.root;
const GAME = process.env.NETPLAY_GAME || path.join(root, 'build', 'native', 'bin', 'doomlegacy');
const RELAY_BIN = process.env.NETPLAY_RELAY || path.join(root, 'build', 'relay', 'vnet-relay');
const SITE = process.env.NETPLAY_SITE || '';
const IWAD_NAME = process.env.NETPLAY_IWAD || 'freedoom1.wad';      // another IWAD of testdata/ for the local scenarios (brief 06: doom1.wad)
const IWAD = SITE ? (process.env.NETPLAY_SITE_IWAD || path.join(root, 'testdata', 'doom1.wad')) : path.join(root, 'testdata', IWAD_NAME);
const DIFF = path.join(root, 'tests', 'tools', 'testdump-diff.py');
const REC = 28;                       // bytes per tic in a -testdump file
const TICRATE = 35;
const check = L.check;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const SABOTAGE = process.env.NETPLAY_SABOTAGE || '';
const GAPMAX = +(process.env.NETPLAY_GAPMAX || 5000);    // the longest allowed stretch without a poll of vnet, ms
const JOIN_RUNS = +(process.env.NETPLAY_JOIN_RUNS || 5);   // connect-spin: joins timed

// How long (seconds of game time) a game runs before a late joiner comes, and after the last join.
const JOIN_AFTER = +(process.env.NETPLAY_JOIN_AFTER || 10);
const PLAY = +(process.env.NETPLAY_PLAY || 30);
// The impairment of the impaired scenarios (every machine, its own seed): brief 04 §6.
const IMPAIR = 'lat=30,jit=10,loss=3,dup=2,reorder=3';

// What in a log is a fault: as tests/net/test-relay.sh, and what a page adds.
const FAULTS = /consistency (fault|failure)|desync|out of sync|Client repair|Report: gametic|Kick (node|player)|savegame failed|Can.t load the level|vnet: (cannot|the relay session ended|ending)|does not fit in a vnet datagram|pageerror|Something went wrong|The game crashed|The game stopped with an error/i;

// ---- relay ------------------------------------------------------------------------------------------------

function ensureRelay() {
  if (!fs.existsSync(RELAY_BIN)) { execFileSync(path.join(root, 'scripts', 'build-relay.sh'), { stdio: 'inherit' }); }
  if (!fs.existsSync(RELAY_BIN)) { throw new Error(RELAY_BIN + ' not found: run scripts/build-relay.sh'); }
}

// A relay on 127.0.0.1 with every port picked by the relay: UDP, the WebSocket (/vnet), WebTransport with a development
// certificate. The page's origin must be the exact host:port the pages are served from.
async function startRelay(origin, extra) {
  ensureRelay();
  const args = ['-udp', '127.0.0.1:0', '-http', '127.0.0.1:0', '-wt', '127.0.0.1:0', '-dev-cert', '-origins', origin, '-v'].concat(extra || []);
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
  const relay = {
    child, args, log: () => text,
    udp: '127.0.0.1:' + port('udp'),
    ws: 'ws://127.0.0.1:' + port('http') + '/vnet',
    wt: 'https://127.0.0.1:' + port('wt') + '/vnet',
    cert: (/wt_cert_sha256=(\S+)/.exec(line) || [])[1] || '',
    stun: port('stun'),
    stats: async () => (await fetch('http://127.0.0.1:' + port('stats') + '/stats')).json(),     // only with -stats
    stopped: false,
  };
  relay.stop = async () => {
    if (relay.stopped) { return; }
    relay.stopped = true;
    try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { /* gone */ }
    await sleep(150);
    try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ }
  };
  return relay;
}

// ---- the pages ----------------------------------------------------------------------------------------------

let envState = null;    // { server, browser, base, origin }
async function env() {
  if (!envState) {
    if (SITE) {
      if (!fs.existsSync(IWAD)) { throw new Error(IWAD + ' not found: run scripts/fetch-test-data.sh --only doom1'); }
      const u = new URL(SITE);
      const browser = await chromium.launch({ args: JSON.parse(process.env.NETPLAY_CHROMIUM_ARGS || '[]') });
      envState = { server: null, browser, base: new URL('index.html', SITE).href, origin: u.host };
      return envState;
    }
    if (!fs.existsSync(path.join(L.BUILD, 'doomlegacy.wasm'))) { throw new Error(L.BUILD + '/doomlegacy.wasm not found: run scripts/build-wasm.sh'); }
    if (!fs.existsSync(IWAD)) { throw new Error(IWAD + ' not found: run scripts/fetch-test-data.sh'); }
    const server = await serve(L.BUILD, {}, 0);
    const browser = await chromium.launch();
    const port = server.address().port;
    envState = { server, browser, base: `http://127.0.0.1:${port}/index.html`, origin: `127.0.0.1:${port}` };
  }
  return envState;
}
async function closeEnv() {
  if (!envState) { return; }
  try { await envState.browser.close(); } catch (e) { /* gone */ }
  if (envState.server) { await new Promise((r) => envState.server.close(r)); }
  envState = null;
}

// ---- machines -------------------------------------------------------------------------------------------------
// A machine is a page or a native game; both have: name, kind, text() (what the game printed), dumpTics(),
// dump() (the -testdump file as a Buffer, or null), alive(), quit() (a clean exit at the next tic), kill().

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-netplay-'));
process.on('exit', () => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* best effort */ } });
const everyMachine = new Set();

// o.relay: the relay; o.transport: 'wt' or 'ws'; o.args: the game's arguments; o.impair: a spec or ''; o.query: more page knobs
// brief M1: counts the audio output buffers of a page and those with sound in them (a sample above 0.003 of full scale)
const MUSIC_PROBE = `(function () {
  window.__aud = { buffers: 0, audible: 0 };
  var real = AudioContext.prototype.createScriptProcessor;
  AudioContext.prototype.createScriptProcessor = function () {
    var node = real.apply(this, arguments);
    var set = Object.getOwnPropertyDescriptor(ScriptProcessorNode.prototype, 'onaudioprocess').set, h = null;
    Object.defineProperty(node, 'onaudioprocess', { get: function () { return h; }, set: function (f) { h = f; set.call(node, function (e) {
      var r = f ? f.call(this, e) : undefined, d = e.outputBuffer.getChannelData(0), a = false;
      for (var i = 0; i < d.length; i++) { if (Math.abs(d[i]) > 0.003) { a = true; break; } }
      window.__aud.buffers++; if (a) { window.__aud.audible++; } return r; }); } });
    return node; };
})();`;

async function startBrowser(name, o) {
  const e = await env();
  const m = { name, kind: 'browser', lines: [], errors: [], dumpName: name + '.bin', ended: false };
  const q = new URLSearchParams({
    test: '1', persist: '0', home: '/work', ...(o.music ? {} : { audio: 'dummy' }), raw: '1', iwad: '/' + IWAD_NAME,
    relay: o.relay ? o.relay.ws : '', args: JSON.stringify((o.music ? (SABOTAGE === 'nomusic' ? ['-nomusic'] : []) : ['-nosound']).concat(['-skill', '3'], o.args, ['-testdump', m.dumpName])),
  });
  if (!o.relay) { q.delete('relay'); }
  if (SITE) { for (const k of ['raw', 'iwad', 'relay']) { q.delete(k); } }      // the site's own config.js gives the data and the relay
  else if (o.transport === 'wt' && SABOTAGE !== 'nowt') { q.set('relay_wt', o.relay.wt); q.set('relay_cert', o.relay.cert); }
  if (o.impair) { q.set('impair', o.impair); }
  // Direct connections (vnet 0.6): only where a scenario is about them (the web/config.js of a build may allow them by default), and
  // with no STUN server of the page's, so that nothing outside this machine is contacted.
  q.set('direct', o.direct ? '1' : '0');
  if (!SITE) { q.set('stun', 'none'); }
  for (const k of Object.keys(o.query || {})) { q.set(k, o.query[k]); }
  m.context = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
  m.page = await m.context.newPage();
  if (o.music) { await m.page.addInitScript(MUSIC_PROBE); m.music = true; }   // brief M1: real audio and music on this page
  if (o.initScript) { await m.page.addInitScript(o.initScript); }     // brief 04b: a page that is hidden before its first frame
  if (o.cpu) {                                                        // brief 04b: a slow page (Chromium's CPU throttling, through CDP)
    m.cdp = await m.context.newCDPSession(m.page);
    await m.cdp.send('Emulation.setCPUThrottlingRate', { rate: o.cpu });
  }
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
  m.status = async () => { try { return await m.page.evaluate(() => document.getElementById('status').textContent); } catch (err) { return ''; } };
  m.net = async () => { try { return await m.page.evaluate(() => ({ kind: window.dlNet.kind, text: window.dlNet.text, shown: !document.getElementById('netbar').hidden, bar: document.getElementById('netbar').textContent })); } catch (err) { return null; } };
  m.kill = async () => { try { await m.context.close(); } catch (err) { /* gone */ } };
  everyMachine.add(m);
  await m.page.goto(e.base + '?' + q);
  await L.waitState(m.page, ['ready', 'nodata', 'error'], 60000);
  const st = await m.state();
  if (st !== 'ready') { m.startError = 'the page is in state ' + st + ': ' + (await m.status()); return m; }
  await m.page.click('#start');
  m.startedAt = now();
  return m;
}

// A native game, as tests/net/lib.sh starts one: headless (SDL's dummy drivers), in a directory of its own.
function startNative(name, o) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  const m = { name, kind: 'native', dir, buf: '', dumpPath: path.join(dir, name + '.bin') };
  const env = Object.assign({}, process.env, { SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' });
  delete env.VNET_IMPAIR;
  if (o.impair) { env.VNET_IMPAIR = o.impair; }
  const args = ['-home', dir, '-iwad', IWAD, '-nosound', '-nomusic', '-noendtext', '-skill', '3', '-relay', o.relay.udp]
    .concat(o.args, ['-testdump', m.dumpPath]);
  m.child = spawn(GAME, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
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
}

// ---- helpers of the scenarios ---------------------------------------------------------------------------------

async function waitFor(fn, ms, what) {
  const t0 = now();
  for (;;) {
    const v = await fn();
    if (v) { return v; }
    if (now() - t0 > ms) { return null; }
    await sleep(250);
  }
}

function roomCode(m) { const r = /vnet: room code ([A-Z2-9]{6}) /.exec(m.text()); return r ? r[1] : ''; }

// Compare two dump files (Buffers) over the tics both have: { ok, text }.
function compareDumps(a, b, tag) {
  const fa = path.join(tmpRoot, tag + '-a.bin'), fb = path.join(tmpRoot, tag + '-b.bin');
  fs.writeFileSync(fa, a); fs.writeFileSync(fb, b);
  if (process.env.NETPLAY_KEEP_DUMPS) { fs.copyFileSync(fa, path.join(process.env.NETPLAY_KEEP_DUMPS, tag + '-a.bin')); fs.copyFileSync(fb, path.join(process.env.NETPLAY_KEEP_DUMPS, tag + '-b.bin')); }
  const r = spawnSync('python3', ['-I', DIFF, '--common', fa, fb], { encoding: 'utf8' });
  fs.rmSync(fa, { force: true }); fs.rmSync(fb, { force: true });
  return { ok: r.status === 0, text: (r.stdout + r.stderr).trim().split('\n')[0] };
}
function firstTic(buf) { return buf && buf.length >= REC ? buf.readUInt32LE(0) : 0; }
function records(buf) { return buf ? Math.floor(buf.length / REC) : 0; }
// How many distinct P_Random states and world states the file has: a game that was not idle.
function activity(buf) {
  const rand = new Set(), world = new Set();
  for (let i = 0; i + REC <= buf.length; i += REC) { rand.add(buf.readUInt32LE(i + 8)); world.add(buf.readUInt32LE(i + 20)); }
  return { rand: rand.size, world: world.size };
}

// The numbers of the "vnet: closed" and "vnet: polls" lines of a game's output.
function closedStats(text) {
  const c = /vnet: closed \(([^,]+), room ([A-Z2-9-]+)\): sent (\d+) datagrams \(impairment lost (\d+), duplicated (\d+), reordered (\d+);.*received (\d+);/.exec(text);
  const l = /largest datagram sent (\d+) bytes \(packet type (\d+)\)/.exec(text);
  const p = /vnet: polls: longest gap (\d+) ms \(game state (-?\d+) to (-?\d+)\); (\d+) gaps of 100 ms or more, (\d+) of 1 s, (\d+) of 5 s/.exec(text);
  return {
    transport: c ? c[1] : '', largest: l ? +l[1] : 0, largestType: l ? +l[2] : -1, sent: c ? +c[3] : 0, lost: c ? +c[4] : 0, dup: c ? +c[5] : 0, reordered: c ? +c[6] : 0, received: c ? +c[7] : 0,
    closed: !!c, gap: p ? +p[1] : -1, gapFrom: p ? +p[2] : -1, gapTo: p ? +p[3] : -1, gaps100: p ? +p[4] : -1, gaps1000: p ? +p[5] : -1, gaps5000: p ? +p[6] : -1,
  };
}

// ---- the scenarios --------------------------------------------------------------------------------------------
// machines: the host first; late: joins the game in progress (JOIN_AFTER seconds in).
// transport: what every page must log (wt: relay-wt, ws: relay-ws; a native player logs relay-udp).

const B = (extra) => Object.assign({ kind: 'browser' }, extra), N = (extra) => Object.assign({ kind: 'native' }, extra);
const SCENARIOS = {
  // brief 06: only with NETPLAY_SITE (above); the host and a browser from the site's page, a native player over the relay's UDP port
  // NETPLAY_SITE_MACHINES: b = a browser, n = a native player, the host first, all at the start (default bb; bbn is three machines, see bugs.md L91)
  ...(SITE ? { 'site': { desc: 'a deployed site: machines ' + (process.env.NETPLAY_SITE_MACHINES || 'bb') + ' (b browser, n native; the host first) at the start, ' + (process.env.NETPLAY_SITE_TRANSPORT === 'wt' ? 'WebTransport' : 'WebSocket'),
    transport: process.env.NETPLAY_SITE_TRANSPORT === 'wt' ? 'wt' : 'ws', machines: (process.env.NETPLAY_SITE_MACHINES || 'bb').split('').map((c) => (c === 'n' ? N() : B())) } } : {}),
  'ws': { desc: 'browser host, browser joiner at the start, WebSocket', transport: 'ws', machines: [B(), B()] },
  'ws-music': { desc: 'browser host and joiner at the start, WebSocket, with real audio and music on the host and the joiner (brief M1)', transport: 'ws', machines: [B({ music: true }), B({ music: true })] },
  'wt': { desc: 'browser host, browser joiner at the start, WebTransport', transport: 'wt', machines: [B(), B()] },
  'browser-host-native': { desc: 'browser host, native joiner at the start, WebTransport', transport: 'wt', machines: [B(), N()] },
  'native-host': { desc: 'native host, browser joiner at the start, WebTransport', transport: 'wt', machines: [N(), B()] },
  'hot-join-browser': { desc: 'browser host and joiner, a second browser joins in progress, WebTransport', transport: 'wt', machines: [B(), B(), B({ late: true })] },
  'dedicated-host': { desc: 'a dedicated native server (no player); a browser joins, then another one, WebTransport', transport: 'wt', dedicated: true, machines: [N(), B(), B({ late: true })] },
  'hot-join-native': { desc: 'native host, a browser joins in progress, WebTransport', transport: 'wt', machines: [N(), B({ late: true })] },
  'hot-join-into-browser': { desc: 'browser host, a native joins in progress, WebTransport', transport: 'wt', machines: [B(), N({ late: true })] },
  'impaired': { desc: 'browser host, browser, native (late), ' + IMPAIR + ', WebTransport', transport: 'wt', impair: IMPAIR, machines: [B(), B(), N({ late: true })] },
  'impaired-ws': { desc: 'the same over the WebSocket', transport: 'ws', impair: IMPAIR, machines: [B(), B(), N({ late: true })] },
  // F5 (bugs.md L91): the joiner walks from its first ticcmd, so a tic that the host runs with it and the others without it shows
  'wt-walk': { desc: 'browser host, browser joiner at the start that walks from its first tic, WebTransport', transport: 'wt', machines: [B({ runlag: 4 }), B({ walk: [0, 100000] })] },
  'native-walk': { desc: 'browser host, native joiner at the start that walks from its first tic, WebTransport', transport: 'wt', machines: [B({ runlag: 4 }), N({ walk: [0, 100000] })] },
  'hot-join-browser-walk': { desc: 'browser host and joiner, a second browser that walks joins in progress, WebTransport', transport: 'wt', machines: [B({ runlag: 4 }), B(), B({ late: true, walk: [0, 100000] })] },
  'hot-join-native-walk': { desc: 'browser host, a native that walks joins in progress, WebTransport', transport: 'wt', machines: [B({ runlag: 4 }), N({ late: true, walk: [0, 100000] })] },
  // vnet 0.6: direct connections (WebRTC) between the browsers; a native player stays on the relay
  'direct': { desc: 'direct connections: browser host, browser and native joiner at the start; the browsers talk directly', transport: 'ws', direct: true, machines: [B(), B(), N()] },
  'direct-hot-join': { desc: 'direct connections: browser host, a browser joins in progress (its savegame may come directly), ' + IMPAIR, transport: 'wt', direct: true, impair: IMPAIR, machines: [B(), B({ late: true })] },
  'direct-toggle': { desc: 'direct connections turned off and on again on the joiner in the middle of a game', transport: 'wt', direct: true, toggle: true, machines: [B(), B()] },
  'direct-one-sided': { desc: 'the joiner does not allow direct connections: everything stays on the relay', transport: 'ws', direct: true, stun: true, machines: [B(), B({ nodirect: true })] },
  // vnet 0.8: the relay is a STUN server too, and the pages (which have none of their own here) learn of it from the relay
  'direct-stun': { desc: 'direct connections with the STUN server of the relay, WebTransport', transport: 'wt', direct: true, stun: true, machines: [B(), B()] },
  'direct-stun-ws': { desc: 'the same over the WebSocket', transport: 'ws', direct: true, stun: true, machines: [B(), B()] },
  'bots': { desc: 'browser host with two bots, a browser joins in progress, WebTransport', transport: 'wt', bots: true, machines: [B(), B({ late: true })] },
};

// Plays one game of a scenario and checks it. run: 1, 2, ... (the seeds).
async function playGame(name, sc, run) {
  const e = await env();
  const t0 = now();
  console.log(`== ${name} run ${run}: ${sc.desc}`);
  const relay = SITE ? { udp: process.env.NETPLAY_SITE_UDP || '', ws: '', wt: '', cert: '', log: () => '', stop: async () => {} } : await startRelay(e.origin, sc.stun ? ['-stun', '127.0.0.1:0', '-stats', '127.0.0.1:0'] : []);
  const machines = [];
  const labels = ['host', 'A', 'B'];
  const startAt = {};
  try {
    const startersAtStart = sc.machines.filter((d) => !d.late).length;
    const spec = (i) => (sc.impair ? sc.impair + ',seed=' + (run * 10 + i + 1) : '');
    const make = async (i, code) => {
      const d = sc.machines[i];
      const mname = `${name}-${run}-${labels[i]}`;
      const args = [];
      if (i === 0) {
        args.push(...(sc.dedicated ? ['-dedicated'] : ['-server', String(startersAtStart)]), '-warp', '1', '1');
        if (d.runlag) { args.push('-testrunlag', String(d.runlag)); }   // F5: the host has made tics past the one that adds a joiner (L91)
        if (sc.bots) { args.push('+botgen', '1', '+botrandseed', '136', '-testaddbots', '10', '2'); }
      } else { args.push('-connect', code); }
      // F5: a joiner that is already moving: its ticcmds, from the first one it sends, are not empty (L91)
      if (d.walk) { args.push('-testwalk', String(d.walk[0]), String(d.walk[1])); }
      const o = { relay, transport: sc.transport, args, impair: spec(i), music: !!d.music, direct: !!sc.direct && !d.nodirect };
      const m = d.kind === 'browser' ? await startBrowser(mname, o) : startNative(mname, o);
      m.label = labels[i]; m.late = !!d.late;
      machines.push(m);
      startAt[i] = now();
      return m;
    };
    const host = await make(0);
    if (host.startError) { check(false, 'the host started', host.startError); return; }
    const code = await waitFor(() => roomCode(host), 60000);
    if (!check(!!code, 'the host printed a room code within 60 s', host.text().split('\n').slice(-4).join(' | '))) { return; }
    console.log(`  room ${code} on relay ${relay.udp}`);
    for (let i = 1; i < sc.machines.length; i++) {
      if (sc.machines[i].late) { continue; }
      const m = await make(i, code);
      if (m.startError) { check(false, labels[i] + ' started', m.startError); return; }
    }
    const lateIdx = sc.machines.map((d, i) => (d.late ? i : -1)).filter((i) => i > 0);
    if (lateIdx.length) {
      // let the game run: the host JOIN_AFTER seconds in, every player that joined at the start with it
      const early = machines.slice();
      const ok = await waitFor(async () => {
        for (const m of early) { if (!(await m.alive())) { return true; } }
        if ((await host.dumpTics()) <= JOIN_AFTER * TICRATE) { return false; }
        for (const m of early) { if ((await m.dumpTics()) <= TICRATE) { return false; } }
        return true;
      }, 90000);
      let allAlive = true;
      for (const m of early) { if (!(await m.alive())) { allAlive = false; } }
      if (!check(!!ok && allAlive, 'the game was running when the late joiner was due', early.map((m) => m.label).join(',') )) { return; }
      console.log(`  the late joiner comes at host tic about ${await host.dumpTics()}`);
      for (const i of lateIdx) {
        const m = await make(i, code);
        if (m.startError) { check(false, labels[i] + ' started', m.startError); return; }
      }
    }
    if (sc.toggle) {
      const [h, a] = machines;
      const paths = () => h.text().split('\n').filter((l) => /vnet: path to /.test(l)).map((l) => (/: direct$/.test(l) ? 'D' : 'r')).join('');
      const box = (on) => a.page.evaluate((v) => { const b = document.getElementById('roomdirectbox'); if (b.checked !== v) { b.click(); } }, on);
      check(!!(await waitFor(() => /D$/.test(paths()), 60000)), 'toggle: the path is direct at first');
      const shown = await waitFor(() => a.page.evaluate(() => /directly/.test(document.getElementById('roompath').textContent)), 5000);
      check(!!shown, 'toggle: the joiner\'s room panel says so');
      await box(false);
      check(!!(await waitFor(() => /D+r+$/.test(paths()), 10000)), 'toggle: the joiner turned it off, and the host is back on the relay', paths());
      await sleep(3000);
      check(!/D$/.test(paths()), 'toggle: and it stays there', paths());
      await box(true);
      check(!!(await waitFor(() => /rD$/.test(paths()), 60000)), 'toggle: turned on again, the path is direct again', paths());
    }
    // play until the last machine has PLAY seconds of game time
    const last = machines[machines.length - 1];
    const need = PLAY * TICRATE;
    await waitFor(async () => {
      for (const m of machines) { if (!(await m.alive())) { return true; } }
      return (await last.dumpTics()) >= need;
    }, (PLAY + 120) * 1000);
    await sleep(500);
    const alive = [];
    for (const m of machines) { alive.push(await m.alive()); }
    // snapshot every file at one moment, then leave (joiners first)
    const dumps = [];
    for (const m of machines) { dumps.push(await m.dump()); }
    // a dedicated server is in another state of the program than a player, which the first word of a record includes
    if (sc.dedicated) { for (const d of dumps) { for (let at = 4; d && at + 4 <= d.length; at += REC) { d.writeUInt32LE(0, at); } } }
    if (SABOTAGE === 'flip' && dumps[dumps.length - 1]) { const d = Buffer.from(dumps[dumps.length - 1]); d[Math.floor(d.length / 2 / REC) * REC + 9] ^= 0x40; dumps[dumps.length - 1] = d; }
    if (SABOTAGE === 'short' && dumps[dumps.length - 1]) { dumps[dumps.length - 1] = dumps[dumps.length - 1].subarray(0, Math.floor(dumps[dumps.length - 1].length / 2 / REC) * REC); }
    for (const m of machines.slice().reverse()) {
      await m.quit();
      await m.waitEnd(25000);
    }
    await sleep(300);
    if (process.env.NETPLAY_KEEP_DUMPS) { for (const m of machines) { fs.writeFileSync(path.join(process.env.NETPLAY_KEEP_DUMPS, m.name + '.log'), m.text()); } }
    const rstats = sc.stun && !SITE ? await relay.stats() : null;
    await relay.stop();
    const secs = Math.round((now() - t0) / 1000);

    // ---- the checks
    check(alive.every(Boolean), 'every machine was still running at the end', machines.map((m, i) => m.label + (alive[i] ? '' : ' (stopped)')).join(', '));
    const recs = dumps.map(records);
    console.log('  records: ' + machines.map((m, i) => `${m.label} ${recs[i]}`).join(', '));
    const codes = machines.filter((m) => new RegExp(`vnet: (room code|joined room) ${code} `).test(m.text())).length;
    check(codes === machines.length, `all ${machines.length} machines logged the room code ${code}`, `${codes} did`);
    for (const m of machines) {
      const want = m.kind === 'native' ? 'relay-udp' : sc.transport === 'wt' ? 'relay-wt' : 'relay-ws';
      const got = (/vnet: transport (\S+)/.exec(m.text()) || [])[1];
      check(got === want, `${m.label} (${m.kind}) logged the transport ${want}`, `it logged ${got}`);
    }
    const lastRec = recs[machines.length - 1];
    check(lastRec >= need, `the last machine has at least ${PLAY} s of game time (${lastRec} >= ${need})`);
    machines.forEach((m, i) => {
      if (m.late) {
        const ft = firstTic(dumps[i]);
        check(ft > 100, `${m.label} joined in progress (its first record is tic ${ft})`);
      }
    });
    for (let i = 1; i < machines.length; i++) {
      if (!dumps[0] || !dumps[i]) { check(false, `${machines[i].label}: a dump file to compare`, 'missing'); continue; }
      const r = compareDumps(dumps[0], dumps[i], `${name}-${run}-${i}`);
      console.log(`  compare host and ${machines[i].label}: ${r.text}`);
      check(r.ok, `host and ${machines[i].label}: every tic both files have is identical`, r.text);
    }
    for (const m of machines) {
      if (!m.music) { continue; }
      const a = await m.page.evaluate(() => window.__aud).catch(() => null);
      check(!!a && a.buffers > 100 && a.audible >= a.buffers * 0.5,
        `${m.label} played with real audio and music on: ${a ? a.audible : '?'} of ${a ? a.buffers : '?'} output buffers had sound in them`);
    }
    if (dumps[machines.length - 1]) {
      const act = activity(dumps[machines.length - 1]);
      check(act.rand >= 20 && act.world >= 3, `the game was not idle (${act.rand} P_Random states, ${act.world} world states)`);
    }
    const bad = machines.filter((m) => FAULTS.test(m.text()));
    check(bad.length === 0, 'no consistency fault, repair, kick, vnet failure or page error in any log',
      bad.map((m) => m.label + ': ' + (FAULTS.exec(m.text()) || [''])[0]).join('; '));
    for (const m of machines) {
      if (m.kind !== 'browser') { continue; }
      const ec = await m.exitCode();
      check(ec === 0 && m.errors.length === 0, `${m.label}'s page: the game exited with status 0 and the page saw no error`, `status ${ec} ${m.errors.join('; ')}`);
    }
    console.log('  largest datagram sent: ' + machines.map((m) => `${m.label} ${closedStats(m.text()).largest} bytes (type ${closedStats(m.text()).largestType})`).join(', '));
    check(machines.every((m) => { const c = closedStats(m.text()); return c.largest > 0 && c.largest <= 1100; }), 'no datagram over the 1,100 bytes vnet carries, and none refused for its size');
    // polling: the longest stretch without a call into vnet must stay well under the relay's keepalive (5 s)
    const stats = machines.map((m) => closedStats(m.text()));
    console.log('  polls: ' + machines.map((m, i) => `${m.label} longest gap ${stats[i].gap} ms (state ${stats[i].gapFrom} to ${stats[i].gapTo}), ${stats[i].gaps100} gaps over 100 ms, ${stats[i].gaps1000} over 1 s`).join('; '));
    check(machines.every((m, i) => stats[i].closed && stats[i].gap >= 0 && stats[i].gap < GAPMAX), `every machine left the room and polled vnet at least every ${GAPMAX / 1000} s (the relay's keepalive is 5 s)`,
      machines.map((m, i) => `${m.label} ${stats[i].closed ? stats[i].gap + ' ms' : 'no "vnet: closed" line'}`).join(', '));
    if (rstats) {       // it is asked when both players allow direct connections, and never otherwise
      const s = rstats, both = !sc.machines.some((d) => d.nodirect);
      check(!!relay.stun && (both ? s.stun_requests >= 2 && s.stun_replies >= 2 : s.stun_requests === 0), both ? "the browsers asked the relay's STUN server" : "nobody asked the relay's STUN server",
        JSON.stringify([relay.stun, s.stun_requests, s.stun_replies]));
    }
    // Direct connections: the counters of vnet itself, on every page
    const dstats = machines.map((m) => { const d = /vnet: direct paths: sent (\d+) datagrams, received (\d+); (\d+) came into use/.exec(m.text()); return d ? { tx: +d[1], rx: +d[2], up: +d[3] } : { tx: 0, rx: 0, up: 0 }; });
    if (sc.direct && !sc.machines.some((d) => d.nodirect)) {
      console.log('  direct: ' + machines.map((m, i) => `${m.label} sent ${dstats[i].tx} of ${stats[i].sent}, received ${dstats[i].rx} of ${stats[i].received}`).join('; '));
      machines.forEach((m, i) => {
        if (m.kind === 'native') { check(dstats[i].tx === 0 && dstats[i].rx === 0, `${m.label} (native) stayed on the relay`); return; }
        if (sc.toggle) {      // some seconds on the relay in the middle, on purpose: both ways were used, and the path came up twice
          check(dstats[i].up === 2 && dstats[i].tx > 50 && dstats[i].rx > 50 && stats[i].sent - dstats[i].tx > 50, `${m.label}: datagrams went both ways, and the direct path came into use twice`, JSON.stringify([dstats[i], stats[i].sent]));
          return;
        }
        // the host also sends to the native player, through the relay: at least a third of its datagrams are direct
        const share = i === 0 && machines.some((x) => x.kind === 'native') ? 1 / 3 : 1 / 2;
        check(dstats[i].tx > stats[i].sent * share && dstats[i].rx > stats[i].received * share, `${m.label}: most of the traffic between the browsers was direct (over ${Math.round(share * 100)} % of all datagrams, both ways)`, JSON.stringify([dstats[i], stats[i].sent, stats[i].received]));
      });
    } else {
      check(dstats.every((d) => d.tx === 0 && d.rx === 0 && d.up === 0), 'no datagram went directly from player to player: everything through the relay', JSON.stringify(dstats));
    }
    if (sc.impair) {
      let named = 0, lost = 0, dup = 0, reo = 0;
      machines.forEach((m, i) => {
        if (m.text().includes(`vnet: impairment from VNET_IMPAIR="${sc.impair},seed=`)) { named++; }
        lost += stats[i].lost; dup += stats[i].dup; reo += stats[i].reordered;
      });
      console.log(`  impairment applied (${sc.impair}): ${lost} lost, ${dup} duplicated, ${reo} reordered (all machines together)`);
      check(named === machines.length, `vnet took the impairment from VNET_IMPAIR on every machine (${named} of ${machines.length})`);
      check(lost > 0 && dup > 0 && reo > 0, `datagrams were lost, duplicated and reordered (${lost}, ${dup}, ${reo})`);
    }
    if (sc.bots) {
      for (const m of machines) { check(/TEST: bots in game: 2 /.test(m.text()), `${m.label}: the log says there were 2 bots in the game`); }
    }
    console.log(`  ${name} run ${run}: ${secs} s`);
  } finally {
    await killAll();
    await relay.stop();
  }
}

// ---- errors (brief 04 section 5) ---------------------------------------------------------------------------------
// Each case: what is done, then within a bound (seconds from the trigger) the page shows the failure (window.dlNet and the
// bar under the picture), is not left on "connecting", and the game is at its title screen (still running, still writing its
// dump) or, for a bad argument, has ended with the message on the overlay.

// True while the machine's dump file grows over 1.5 s: the game is running (at the title screen, after a failed network game).
async function growing(m) {
  const a = await m.dumpTics();
  return !!(await waitFor(async () => (await m.dumpTics()) > a, 6000));
}

// What the page shows: { kind, text, shown } (the sabotage reads nothing).
async function pageNet(m) {
  if (SABOTAGE === 'noerrpage') { return { kind: 0, text: '', shown: false, bar: '' }; }
  return m.net();
}

// Waits until the page shows a failed network game (kind 3); returns the seconds it took from t0, or -1.
async function waitFailed(m, t0, boundSecs) {
  const ok = await waitFor(async () => { const n = await pageNet(m); return n && n.kind === 3; }, (boundSecs + 5) * 1000);
  return ok ? (now() - t0) / 1000 : -1;
}

// The page of a player who lost the connection joins the room again by itself after a second, and then says how that went
// (lobby.js, stay-*).  What is looked at here is what it says first: it is told to wait longer before it tries.
const holdRejoin = (m) => m.page.evaluate(() => { window.DlStay.waits([300]); });

async function checkFailure(label, m, t0, bound, textRe, opts) {
  opts = opts || {};
  const secs = await waitFailed(m, t0, bound);
  const n = await pageNet(m);
  check(secs >= 0 && secs <= bound, `${label}: the page shows the failure within ${bound} s (${secs >= 0 ? secs.toFixed(1) + ' s' : 'never'})`, n && n.text);
  if (!(n && textRe.test(n.bar))) { console.log('  (' + label + ': the game printed: ' + m.text().split('\n').slice(-12).join(' | ').slice(-900) + ')'); }
  check(!!n && n.kind === 3 && n.shown && textRe.test(n.bar), `${label}: the bar under the picture says why ("${(n && n.bar || '').replace(/\n/g, ' ').slice(0, 110)}")`, `expected ${textRe}`);
  check(!!n && !/Creating a room|Joining a room/.test(n.bar), `${label}: no stale "connecting" state`);
  if (!opts.gameEnds) {
    // a failure of vnet ends the network game through vn_end_game, which says so; a game that merely carried on alone
    // (a solo game after a failed open) is running with a growing dump too, and would pass the checks below
    check(/vnet: ending the network game/.test(m.text()), `${label}: the game ended the network game ("vnet: ending the network game" in its log)`);
  }
  check((await m.state()) === 'running', `${label}: the game is still running (at the title screen), not stuck on a dead page`, await m.state());
  check(await growing(m), `${label}: the game goes on at the title screen (its dump keeps growing)`);
  console.log(`  ${label}: ${secs >= 0 ? secs.toFixed(1) : 'never'} s`);
}

// The game ends at once with the message on the overlay (a bad argument): state error, status text.
async function checkRefused(label, m, textRe, boundSecs) {
  const t0 = now();
  const st = await m.waitEnd((boundSecs || 15) * 1000);
  const text = await m.status();
  check(st === 'error' || st === 'ended', `${label}: the page ends within ${boundSecs || 15} s (${((now() - t0) / 1000).toFixed(1)} s, ${st})`);
  check(textRe.test(text), `${label}: the overlay says why ("${text.replace(/\n/g, ' ').slice(0, 130)}")`, `expected ${textRe}`);
  check((await m.exitCode()) !== 0, `${label}: the game's exit status is not 0 (${await m.exitCode()})`);
}

async function errorsScenario() {
  const e = await env();
  const dead = { ws: 'ws://127.0.0.1:1/vnet', wt: '', cert: '', udp: '127.0.0.1:1' };
  const base = ['-warp', '1', '1'];

  console.log('== errors: the relay is not listening (a game creates a room)');
  {
    const m = await startBrowser('err-unreach', { relay: dead, transport: 'ws', args: ['-server', '1'].concat(base) });
    const t0 = now();
    const seenConnecting = await waitFor(async () => { const n = await pageNet(m); return n && n.kind === 1; }, 8000);
    check(!!seenConnecting || SABOTAGE === 'noerrpage', 'the page showed "connecting" first');
    await checkFailure('relay not listening', m, t0, 20, /cannot create a room on relay ws:\/\/127\.0\.0\.1:1\/vnet/);
    await m.kill();
  }

  console.log('== errors: no such room');
  {
    const relay = await startRelay(e.origin);
    const m = await startBrowser('err-noroom', { relay, transport: 'ws', args: ['-connect', 'ZZZZZZ'] });
    await checkFailure('no such room', m, now(), 10, /cannot join room ZZZZZZ.*no room with that code|no such room|no room/i);
    await m.kill(); await relay.stop();
  }

  console.log('== errors: the room is full (the relay allows 2 members)');
  {
    const relay = await startRelay(e.origin, ['-max-members', '2']);
    const host = await startBrowser('err-full-host', { relay, transport: 'ws', args: ['-server', '2'].concat(base) });
    const code = await waitFor(() => roomCode(host), 60000);
    const a = await startBrowser('err-full-a', { relay, transport: 'ws', args: ['-connect', code] });
    await waitFor(async () => (await a.dumpTics()) > 35, 60000);
    const b = await startBrowser('err-full-b', { relay, transport: 'ws', args: ['-connect', code] });
    await checkFailure('room full', b, now(), 10, /room.*full|full/i);
    check((await host.alive()) && (await a.alive()), 'room full: the two players already in the room were not disturbed');
    await b.kill(); await a.kill(); await host.kill(); await relay.stop();
  }

  console.log('== errors: the relay is lost during a game (killed; it was started with -keepalive 1s)');
  {
    const relay = await startRelay(e.origin, ['-keepalive', '1s']);
    const host = await startBrowser('err-rl-host', { relay, transport: 'ws', args: ['-server', '2'].concat(base) });
    const code = await waitFor(() => roomCode(host), 60000);
    const a = await startBrowser('err-rl-a', { relay, transport: 'ws', args: ['-connect', code] });
    await waitFor(async () => (await a.dumpTics()) > 5 * TICRATE && (await host.dumpTics()) > 5 * TICRATE, 60000);
    await holdRejoin(a);
    const t0 = now();
    try { process.kill(-relay.child.pid, 'SIGKILL'); } catch (err) { /* gone */ }
    await checkFailure('relay killed (host)', host, t0, 15, /relay session ended/);
    await checkFailure('relay killed (joiner)', a, t0, 15, /relay session ended/);
    await a.kill(); await host.kill(); await relay.stop();
  }

  console.log('== errors: the relay drops a member (-session-timeout 3s; the page is frozen for 9 s)');
  {
    const relay = await startRelay(e.origin, ['-keepalive', '1s', '-session-timeout', '3s']);
    const host = await startBrowser('err-rd-host', { relay, transport: 'ws', args: ['-server', '2'].concat(base) });
    const code = await waitFor(() => roomCode(host), 60000);
    const a = await startBrowser('err-rd-a', { relay, transport: 'ws', args: ['-connect', code] });
    await waitFor(async () => (await a.dumpTics()) > 5 * TICRATE && (await host.dumpTics()) > 5 * TICRATE, 60000);
    // block the joiner's main thread: no polls, no keepalives
    // The freeze lasts 9 s, three times the relay's -session-timeout (3 s), so that the relay has dropped the member before the
    // page thaws whatever the relay's own timing (a browser may keep answering the relay's WebSocket pings for a while). What
    // is timed is then only the page's reaction after the thaw: the frame loop catching up, vnet seeing the relay's close, the
    // game ending the network game and drawing the title screen (a wipe of up to 2 s). Measured alone: 1.7 to 2.3 s; with four
    // busy processes next to it: up to 4.1 s. If the close were missed vnet's own limit is three keepalive intervals (3 s).
    // The bound is 2 s (wipe) + 3 s (that limit) + 3 s (a loaded machine) = 8 s.
    await holdRejoin(a);
    const freeze = a.page.evaluate(() => { const t = performance.now(); while (performance.now() - t < 9000) { /* frozen */ } }).catch(() => {});
    await freeze;
    const t0 = now();
    await checkFailure('member dropped by the relay', a, t0, 8, /relay session ended/);
    await a.kill(); await host.kill(); await relay.stop();
  }

  console.log('== errors: the host is gone during a game (its page is closed)');
  {
    const relay = await startRelay(e.origin);
    const host = await startBrowser('err-hg-host', { relay, transport: 'ws', args: ['-server', '2'].concat(base) });
    const code = await waitFor(() => roomCode(host), 60000);
    const a = await startBrowser('err-hg-a', { relay, transport: 'ws', args: ['-connect', code] });
    await waitFor(async () => (await a.dumpTics()) > 5 * TICRATE && (await host.dumpTics()) > 5 * TICRATE, 60000);
    await holdRejoin(a);
    const t0 = now();
    await host.kill();
    await checkFailure('host gone', a, t0, 5, /The host has left the game/, { gameEnds: true });
    await a.kill(); await relay.stop();
  }

  console.log('== errors: kicked by the host (the host runs "kick 2" at tic 400; players are numbered from 1, so 2 is the joiner)');
  {
    const relay = await startRelay(e.origin);
    const host = await startBrowser('err-kick-host', { relay, transport: 'ws', args: ['-server', '2', '-warp', '1', '1', '-testcmd', '400', 'kick 2'] });
    const code = await waitFor(() => roomCode(host), 60000);
    const a = await startBrowser('err-kick-a', { relay, transport: 'ws', args: ['-connect', code] });
    await waitFor(async () => (await a.dumpTics()) > 5 * TICRATE, 60000);
    await checkFailure('kicked', a, now(), 30, /You have been kicked by the server/, { gameEnds: true });
    await a.kill(); await host.kill(); await relay.stop();
  }

  console.log('== errors: the server refuses the connection (sv_maxplayers 1)');
  {
    const relay = await startRelay(e.origin);
    const host = await startBrowser('err-refuse-host', { relay, transport: 'ws', args: ['-server', '1', '-warp', '1', '1', '-testcmd', '5', 'sv_maxplayers 1'] });
    const code = await waitFor(() => roomCode(host), 60000);
    await waitFor(async () => (await host.dumpTics()) > 3 * TICRATE, 60000);
    const j = await startBrowser('err-refuse-join', { relay, transport: 'ws', args: ['-connect', code] });
    await checkFailure('server refuses', j, now(), 15, /Server \d+ refuses connection: .*Maximum players/, { gameEnds: true });
    await j.kill(); await host.kill(); await relay.stop();
  }

  console.log('== errors: vnet cannot make its context (an impairment spec vnet_create refuses: burst without blen); the game must not go on alone');
  {
    const relay = await startRelay(e.origin);
    const m = await startBrowser('err-create-host', { relay, transport: 'ws', args: ['-server', '1', '-warp', '1', '1'], impair: 'burst=5' });
    await checkFailure('vnet_create fails (a server)', m, now(), 10, /cannot start the vnet context/);
    await m.kill();
    const j = await startBrowser('err-create-join', { relay, transport: 'ws', args: ['-connect', 'ZZZZZZ'], impair: 'burst=5' });
    await checkFailure('vnet_create fails (a joiner)', j, now(), 10, /cannot start the vnet context/);
    await j.kill();
    // a 159-character relay URL (dot segments, which the browser removes): the reason comes before the URL, so the page
    // shows the whole message, URL included
    const head = relay.ws.replace(/\/vnet$/, '');
    const need = 159 - (head.length + '/vnet'.length);
    const longUrl = head + (need % 2 ? '/..' : '') + '/.'.repeat(Math.floor((need - (need % 2 ? 3 : 0)) / 2)) + '/vnet';
    const lm = await startBrowser('err-create-long', { relay: Object.assign({}, relay, { ws: longUrl }), transport: 'ws', args: ['-server', '1', '-warp', '1', '1'], impair: 'burst=5' });
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await checkFailure('vnet_create fails (a 159-character relay URL)', lm, now(), 10,
      new RegExp('cannot start the vnet context: .*\\(check the relay and the impairment settings; relay ' + esc(longUrl) + '\\)'));
    check(longUrl.length === 159, `the relay URL is 159 characters (${longUrl.length})`);
    await lm.kill(); await relay.stop();
  }

  console.log('== errors: -relay is not a valid URL (the game refuses it; the page shows the message)');
  const bad = [
    ['ws://', /-relay ws:\/\/: it has no host name/],
    ['127.0.0.1:7777', /-relay 127\.0\.0\.1:7777: it does not start with ws:\/\/ or wss:\/\//],
    ['http://127.0.0.1/vnet', /does not start with ws:\/\/ or wss:\/\//],
    ['ws://127.0.0.1:99999/vnet', /the port is not a number from 1 to 65535/],
    ['ws://127.0.0.1:8080', /it has no path/],
    ['ws://a b/vnet', /space or a control character/],
    ['WS://127.0.0.1:8080/vnet', /does not start with ws:\/\/ or wss:\/\/ \(in lower case\)/],
    ['Wss://example.org/vnet', /does not start with ws:\/\/ or wss:\/\/ \(in lower case\)/],
    ['ws://a@b/x', /the host name has a character that is not a letter, digit/],
    ['ws://a_b/x', /the host name has a character that is not a letter, digit/],
    ['ws://[zz]/x', /an address in \[ \] has only hex digits/],
    ['ws://[::1/x', /an address in \[ \] is not closed/],
    ['ws://[::1]x/vnet', /followed by 'x', not ':' or '\/'/],
    ['ws://' + 'h'.repeat(200) + '/vnet', /characters long \(at most 159\)/],
    ['ws://127.0.0.1:1/' + 'v'.repeat(143), /it is 160 characters long \(at most 159\)/],
  ];
  for (const [value, re] of bad) {
    const m = await startBrowser('err-badurl', { relay: dead, transport: 'ws', args: ['-server', '1'], query: { relay: value, relayraw: '1' } });
    await checkRefused(`-relay ${value.length > 40 ? value.slice(0, 20) + '...' : value}`, m, re);
    await m.kill();
  }
  {
    const m = await startBrowser('err-norelay', { relay: dead, transport: 'ws', args: ['-relay', 'ws://127.0.0.1:1/vnet', '-server', '1'], query: { relay: '' } });
    await checkRefused('-relay on a page with no relay configured', m, /this page has no relay configured/);
    await m.kill();
  }
  {
    // no -relay at all: a network game needs one in the browser
    const m = await startBrowser('err-nonet', { relay: dead, transport: 'ws', args: ['-server', '2'], query: { relay: '' } });
    await checkRefused('-server on a page with no relay', m, /relay|network/i);
    await m.kill();
  }
}

// ---- knobs (brief 04 section 3 and AC7) ---------------------------------------------------------------------------

async function knobsScenario() {
  const e = await env();
  const relay = await startRelay(e.origin);
  console.log('== knobs: the address bar has no effect without ?test=1');
  {
    const ctx = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await ctx.newPage();
    const lines = [];
    page.on('console', (msg) => lines.push(msg.text()));
    const q = new URLSearchParams({ relay: relay.ws, relay_wt: relay.wt, relay_cert: relay.cert, impair: 'loss=50', relayraw: '1',
      args: JSON.stringify(['-server', '1', '-warp', '1', '1', '-testdump', 'k.bin']), iwad: '/freedoom1.wad', persist: '0', home: '/work' });
    await page.goto(e.base + '?' + q);
    await L.waitState(page, ['ready', 'nodata', 'error'], 60000);
    check((await page.evaluate(() => window.dlState)) === 'ready', 'a page without ?test=1 loads and offers the game', await page.evaluate(() => window.dlState));
    check(await page.evaluate(() => typeof window.dlTest === 'undefined'), 'it has no test hooks (window.dlTest)');
    await page.click('#start');
    await sleep(6000);
    const r = await page.evaluate(() => ({ state: window.dlState, env: Object.keys(window.Module.ENV || {}).filter((k) => /^(DL_|VNET)/.test(k)), net: window.dlNet.kind }));
    const text = lines.join('\n');
    check(r.env.length === 0, 'the game was given none of DL_RELAY, DL_RELAY_WT, DL_RELAY_CERT and VNET_IMPAIR', r.env.join(','));
    check(!/vnet:/.test(text), 'the game printed nothing about vnet: no relay, no room, no -relay (its arguments are the page\'s own)');
    check(!/relay-ws|relay-wt|room code/.test(text) && r.net === 0, 'no network game, nothing shown about one');
    check(!/room/i.test(relay.log().replace(/LISTEN.*/, '')) , 'the relay saw no room and no member', relay.log().split('\n').slice(-3).join(' | '));
    check(r.state === 'running', 'the game runs single player (the page does not stop at the unknown arguments)', r.state);
    await ctx.close();
  }

  console.log('== knobs: a page whose config.js names a relay offers it; the address bar cannot change it');
  {
    // a page of its own origin (the relay allows one origin), with a config.js that names a second relay
    const cfg = path.join(tmpRoot, 'config-relay.js');
    const server2 = await serve(L.BUILD, { '/config.js': cfg }, 0);
    const base2 = `http://127.0.0.1:${server2.address().port}/index.html`;
    const relayC = await startRelay(`127.0.0.1:${server2.address().port}`);
    fs.writeFileSync(cfg, fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8').replace("relay: ''", "relay: '" + relayC.ws + "'"));
    const ctx = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await ctx.newPage();
    const lines = [];
    page.on('console', (msg) => lines.push(msg.text()));
    await page.goto(base2 + '?' + new URLSearchParams({ relay: 'ws://127.0.0.1:2/vnet', relay_wt: 'https://127.0.0.1:2/vnet', iwad: '/freedoom1.wad', persist: '0', home: '/work' }));
    await L.waitState(page, ['ready', 'nodata', 'error'], 60000);
    await page.click('#start');
    await sleep(5000);
    const r = await page.evaluate(() => ({ state: window.dlState, relay: window.Module.ENV.DL_RELAY, wt: window.Module.ENV.DL_RELAY_WT }));
    check(r.relay === relayC.ws, `the game was given config.js's relay (not the address bar's): ${r.relay}`);
    check(r.wt === undefined, 'the address bar\'s WebTransport address was not passed on');
    check(/vnet: relay .* selected; use -server/.test(lines.join('\n')), 'the game took -relay and waits for -server or -connect (no game started)');
    check(r.state === 'running', 'the game runs single player');
    // the same page with ?test=1: the address bar's relay, WebTransport address and certificate are ignored (any deployed page
    // accepts ?test=1), impair= and args= still act, and the game hosts a room on config.js's relay
    const lines2 = [];
    const page2 = await ctx.newPage();
    page2.on('console', (msg) => lines2.push(msg.text()));
    await page2.goto(base2 + '?' + new URLSearchParams({ test: '1', relay: 'ws://127.0.0.1:2/vnet', relay_wt: 'https://127.0.0.1:2/vnet', relay_cert: 'a'.repeat(64),
      impair: 'lat=5,seed=3', args: JSON.stringify(['-nosound', '-server', '1', '-warp', '1', '1']), raw: '1', iwad: '/freedoom1.wad', persist: '0', home: '/work', audio: 'dummy' }));
    await L.waitState(page2, ['ready', 'nodata', 'error'], 60000);
    await page2.click('#start');
    const hosted = await waitFor(() => /vnet: room code [A-Z2-9]{6}/.test(lines2.join('\n')), 30000);
    const r2 = await page2.evaluate(() => ({ relay: window.Module.ENV.DL_RELAY, wt: window.Module.ENV.DL_RELAY_WT, cert: window.Module.ENV.DL_RELAY_CERT, imp: window.Module.ENV.VNET_IMPAIR }));
    check(r2.relay === relayC.ws && r2.wt === undefined && r2.cert === undefined, 'config relay + ?test=1&relay=other: the game got config.js\'s relay and none of the address bar\'s relay, WebTransport address or certificate', JSON.stringify(r2));
    check(r2.imp === 'lat=5,seed=3', 'impair= still acts on a test page whose config.js names a relay');
    check(!!hosted && /vnet: transport relay-ws/.test(lines2.join('\n')), 'and the game hosted a room on config.js\'s relay (WebSocket: the ignored relay_wt was not tried)');
    check(/Ignored relay=/.test(lines2.join('\n')), 'the console says the address bar\'s relay was ignored');
    await ctx.close();
    await new Promise((r2s) => server2.close(r2s));
    await relayC.stop();
    // a config.js relay that is too long: a note, and no network game, also when the address names a good relay
    const cfg3 = path.join(tmpRoot, 'config-long.js');
    const longCfg = 'ws://127.0.0.1:1/' + 'v'.repeat(143);
    fs.writeFileSync(cfg3, fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8').replace("relay: ''", "relay: '" + longCfg + "'"));
    const server3 = await serve(L.BUILD, { '/config.js': cfg3 }, 0);
    const ctx3 = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
    const page3 = await ctx3.newPage();
    await page3.goto(`http://127.0.0.1:${server3.address().port}/index.html?` + new URLSearchParams({ test: '1', relay: relay.ws, persist: '0', home: '/work' }));
    await L.waitState(page3, ['ready', 'nodata', 'error'], 60000);
    const n3 = await page3.evaluate(() => document.getElementById('notes').textContent);
    check(/relay is 160 characters long \(at most 159\): no network game is offered/.test(n3), 'a config.js relay of 160 characters: the page says it is too long', n3);
    await page3.click('#start');
    await sleep(2500);
    check(await page3.evaluate(() => window.Module.ENV.DL_RELAY === undefined), 'and offers no network game, even when the address names a good relay');
    await ctx3.close();
    await new Promise((r3) => server3.close(r3));
  }

  console.log('== knobs: on a page that is not served from this machine the relay knobs are ignored (fakehost=example.org); fakehost cannot add the permission');
  {
    // the test server is on 127.0.0.1, so the page is loopback; fakehost=NAME makes it believe it is somewhere else
    // fakehost=example.org makes the page a "deployed" one, where ?test=1 acts only with testMode: true (brief 06): the page for
    // this case is served with a config.js that has it, so that the test hooks (impair=, args=) still act and only the relay's own gate is tried
    const cfgTm = path.join(tmpRoot, 'config-knobs-testmode.js');
    fs.writeFileSync(cfgTm, fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8').replace('testMode: false', 'testMode: true'));
    const serverTm = await serve(L.BUILD, { '/config.js': cfgTm }, 0);
    const baseTm = `http://127.0.0.1:${serverTm.address().port}/index.html`;
    const run = async (extra, label, wantRelay) => {
      const ctx = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
      const page = await ctx.newPage();
      const lines = [];
      page.on('console', (msg) => lines.push(msg.text()));
      await page.goto((extra.fakehost === 'example.org' ? baseTm : e.base) + '?' + new URLSearchParams(Object.assign({ test: '1', relay: relay.ws, relay_wt: relay.wt, relay_cert: relay.cert, impair: 'lat=5,seed=3',
        args: JSON.stringify(['-nosound', '-server', '1', '-warp', '1', '1']), raw: '1', iwad: '/freedoom1.wad', persist: '0', home: '/work', audio: 'dummy' }, extra)));
      await L.waitState(page, ['ready', 'nodata', 'error'], 60000);
      await page.click('#start');
      const hosted = await waitFor(() => /vnet: room code [A-Z2-9]{6}/.test(lines.join('\n')), wantRelay ? 30000 : 4000);
      const env = await page.evaluate(() => ({ r: window.Module.ENV.DL_RELAY, wt: window.Module.ENV.DL_RELAY_WT, cert: window.Module.ENV.DL_RELAY_CERT, imp: window.Module.ENV.VNET_IMPAIR }));
      await ctx.close();
      return { hosted: !!hosted, env, text: lines.join('\n') };
    };
    const off = await run({ fakehost: 'example.org' }, 'off', false);
    check(off.env.r === undefined && off.env.wt === undefined && off.env.cert === undefined, 'fakehost=example.org: the game got none of the address bar\'s relay, WebTransport address and certificate', JSON.stringify(off.env));
    check(!off.hosted && /a network game in the browser needs a relay/.test(off.text), 'and no room was made: the game refuses the network game, the page offers none');
    check(/Ignored relay=.*only on a page served from this machine/.test(off.text), 'the console says why');
    check(off.env.imp === 'lat=5,seed=3', 'impair= still acts (a test hook, unchanged)');
    const same = await run({ fakehost: 'localhost' }, 'same', true);
    check(same.hosted && same.env.r === relay.ws, 'fakehost=localhost on a loopback page changes nothing: the relay is taken and a room made');
    const rel = await run({}, 'plain', true);
    check(rel.hosted, 'without fakehost the same address makes a room');
    await new Promise((r) => serverTm.close(r));
  }

  console.log('== knobs: a relay URL of 159 characters (the limit) hosts a room');
  {
    // the path padded with dot segments, which the browser removes before it asks the relay
    const head = relay.ws.replace(/\/vnet$/, '');
    const need = 159 - (head.length + '/vnet'.length);
    const url = head + (need % 2 ? '/..' : '') + '/.'.repeat(Math.floor((need - (need % 2 ? 3 : 0)) / 2)) + '/vnet';
    check(url.length === 159, `the test URL is 159 characters long (${url.length})`);
    const m = await startBrowser('knob-long', { relay: Object.assign({}, relay, { ws: url }), transport: 'ws', args: ['-server', '1', '-warp', '1', '1'] });
    const ok = await waitFor(() => /vnet: room code [A-Z2-9]{6}/.test(m.text()), 30000);
    check(!!ok && /vnet: transport relay-ws/.test(m.text()), 'a 159-character relay URL created a room (it was not cut)', m.text().split('\n').filter((l) => /vnet:/.test(l)).join(' | '));
    await m.kill();
  }

  console.log('== knobs: with ?test=1 they act, and a bad value is refused with a message');
  {
    const good = await startBrowser('knob-good', { relay, transport: 'wt', args: ['-server', '1', '-warp', '1', '1'], impair: 'lat=5,seed=3' });
    const ok = await waitFor(() => /vnet: transport relay-wt/.test(good.text()), 30000);
    check(!!ok, 'on a test page relay, relay_wt and relay_cert took effect: the game logs relay-wt');
    check(/vnet: impairment from VNET_IMPAIR="lat=5,seed=3"/.test(good.text()), 'and impair reached vnet (it says so)');
    await good.kill();
    const cases = [
      ['relay_wt', 'http://127.0.0.1:1/vnet', /relay_wt= is not valid/],
      ['relay_wt', 'https://' + 'x'.repeat(200), /relay_wt= is 208 characters long \(at most 190\)/],
      ['relay_cert', 'abcd', /relay_cert= is not valid/],
      ['relay_cert', 'z'.repeat(64), /relay_cert= is not valid/],
      ['impair', 'loss=3;drop table', /impair= is not valid/],
      ['impair', 'loss=' + '1'.repeat(130), /impair= is 135 characters long \(at most 120\)/],
      ['relay', 'ws://', /relay= is not valid/],
      ['relay', 'WS://127.0.0.1:1/vnet', /relay= is not valid.*lower case/],
      ['relay', 'ws://127.0.0.1:1/' + 'v'.repeat(143), /relay= is 160 characters long \(at most 159\)/],
      ['relay_wt', 'HTTPS://127.0.0.1:1/vnet', /relay_wt= is not valid.*lower case/],
      ['relay', 'ws://127.0.0.1:1/vnet' + 'x'.repeat(200), /relay= is 221 characters long \(at most 159\)/],
    ];
    for (const [k, v, re] of cases) {
      const ctx = await e.browser.newContext();
      const page = await ctx.newPage();
      const q = new URLSearchParams({ test: '1', persist: '0', home: '/work', raw: '1', iwad: '/freedoom1.wad', relay: relay.ws, args: '-server 1' });
      q.set(k, v);
      await page.goto(e.base + '?' + q);
      await L.waitState(page, ['ready', 'nodata', 'error'], 30000);
      const st = await page.evaluate(() => ({ state: window.dlState, text: document.getElementById('status').textContent, starts: window.dlStarts }));
      check(st.state === 'error' && re.test(st.text) && st.starts === 0, `${k}=${v.length > 30 ? v.slice(0, 20) + '...(' + v.length + ')' : v}: refused with a message, the game did not start`, `${st.state} ${st.text}`);
      await ctx.close();
    }
    // the game's own checks (the page's passed on as they are: relayraw)
    const gcases = [
      ['relay_wt', 'http://127.0.0.1:1/vnet', /the WebTransport address must be https/],
      ['relay_wt', 'HTTPS://127.0.0.1:1/vnet', /the WebTransport address must be https.*lower case/],
      ['relay_cert', 'abcd', /the relay certificate hash must be 64 hex digits, it is 4 characters/],
      ['impair', 'loss=3;drop', /the impairment spec "loss=3;drop" is not valid/],
    ];
    for (const [k, v, re] of gcases) {
      const m = await startBrowser('knob-raw', { relay, transport: 'ws', args: ['-server', '1'], query: { [k]: v, relayraw: '1' } });
      await checkRefused(`the game refuses ${k}=${v}`, m, re);
      await m.kill();
    }
  }
  await relay.stop();
}

// ---- connect-spin (brief 04 section 4, AC8) ------------------------------------------------------------------------
// A joiner waits in CL_ConnectToServer for a host that does not answer (a native host stopped with SIGSTOP right after it
// printed its room code). -testconnectpasses makes the loop print its passes a second.

function connectPasses(text) {
  const out = [];
  const re = /TEST: connect passes: (\d+) in (\d+) tics \((\d+) a second\)/g;
  let r;
  while ((r = re.exec(text))) { out.push(+r[3]); }
  return out;
}

// ---- testmode (brief 06 section 2) -----------------------------------------------------------------------------
// ?test=1 acts on a deployed page only when config.js has testMode: true. The test server is on 127.0.0.1, so the page is
// loopback; fakehost=example.org makes it believe it is a deployed page. NETPLAY_SABOTAGE=nogate serves a page.js with the gate
// taken out (TEST = TEST_ASKED): the "off" checks must then fail.
async function testModeScenario() {
  const e = await env();
  let pageJs = path.join(L.BUILD, 'page.js');
  const mounts = {};
  const cfgText = fs.readFileSync(path.join(L.BUILD, 'config.js'), 'utf8');
  check(/testMode: false/.test(cfgText), 'the build\'s config.js has testMode: false');
  const cfgOn = path.join(tmpRoot, 'config-testmode-on.js');
  fs.writeFileSync(cfgOn, cfgText.replace('testMode: false', 'testMode: true'));
  if (SABOTAGE === 'nogate') {
    const src = fs.readFileSync(pageJs, 'utf8');
    const gated = "var TEST = TEST_ASKED && (LOOPBACK || (window.DL_CONFIG && window.DL_CONFIG.testMode === true));";
    if (!src.includes(gated)) { throw new Error('page.js has no test-mode gate line to remove'); }
    pageJs = path.join(tmpRoot, 'page-nogate.js');
    fs.writeFileSync(pageJs, src.replace(gated, 'var TEST = TEST_ASKED;'));
    mounts['/page.js'] = pageJs;
  }
  const serverOff = await serve(L.BUILD, mounts, 0);
  const serverOn = await serve(L.BUILD, Object.assign({ '/config.js': cfgOn }, mounts), 0);
  const q = new URLSearchParams({ test: '1', fakehost: 'example.org', persist: '0', home: '/work', audio: 'dummy', iwad: '/freedoom1.wad',
    args: '-nosound -warp 1 3 -skill 1' });
  const play = async (server, query, label) => {
    const ctx = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await ctx.newPage();
    const lines = [];
    page.on('console', (msg) => lines.push(msg.text()));
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html?` + query);
    await L.waitState(page, ['ready', 'nodata', 'error'], 60000);
    check((await page.evaluate(() => window.dlState)) === 'ready', label + ': the page loads and offers the game');
    // what the page hands the game: the arguments of the page's call of callMain
    await page.evaluate(() => { const o = window.Module.callMain; window.Module.callMain = function (a) { window.dlTestArgs = a.slice(); return o.apply(this, arguments); }; });
    await page.click('#start');
    await sleep(2000);
    const r = await page.evaluate(() => ({ state: window.dlState, hooks: typeof window.dlTest, info: !document.getElementById('testinfo').hidden,
      infoText: document.getElementById('testinfo').textContent, net: window.dlNet.kind, args: window.dlTestArgs || null }));
    await ctx.close();
    return Object.assign({ text: lines.join('\n') }, r);
  };
  console.log('== testmode: on a page that is not served from this machine, ?test=1 does nothing while config.js has testMode: false');
  {
    const r = await play(serverOff, q, 'deployed, testMode false');
    check(r.hooks === 'undefined' && !r.info, 'no test hooks: no window.dlTest, no "test mode" line', r.hooks + ' ' + r.infoText);
    check(r.args && !r.args.includes('-warp') && !r.args.includes('-skill') && !r.args.includes('-nosound') && r.args.length < 12, 'args=-warp 1 3 ... was not given to the game: it got only the page\'s own arguments, so it starts at the title screen, not E1M3', JSON.stringify(r.args));
    check(r.state === 'running', 'the game runs (a normal start)', r.state);
    const n = (r.text.match(/\?test=1 is ignored/g) || []).length;
    check(n === 1, 'the console says once that ?test=1 is ignored (' + n + ' times)');
  }
  console.log('== testmode: with testMode: true the hooks act');
  {
    const r = await play(serverOn, q, 'deployed, testMode true');
    check(r.hooks === 'object' && r.info && /-warp/.test(r.infoText), 'test hooks: window.dlTest and the "test mode: args=..." line', r.hooks + ' ' + r.infoText);
    check(r.args && r.args.join(' ').includes('-warp 1 3 -skill 1'), 'args=-warp 1 3 -skill 1 reached the game', JSON.stringify(r.args));
    check(!/\?test=1 is ignored/.test(r.text), 'no "ignored" message');
  }
  console.log('== testmode: relay knobs still refuse a deployed page with testMode: true; on this machine nothing changed');
  {
    const r = await play(serverOn, q + '&relay=' + encodeURIComponent('ws://127.0.0.1:2/vnet'), 'deployed, testMode true, relay=');
    check(/Ignored relay=.*only on a page served from this machine/.test(r.text), 'relay= is ignored on a deployed page even with testMode: true');
    const loop = await play(serverOff, 'test=1&persist=0&home=/work&audio=dummy&iwad=/freedoom1.wad&args=' + encodeURIComponent('-nosound -warp 1 3 -skill 1'), 'loopback, testMode false');
    check(loop.hooks === 'object' && loop.args && loop.args.join(' ').includes('-warp 1 3') && !/\?test=1 is ignored/.test(loop.text), 'a page served from this machine acts on ?test=1 with testMode: false (the tests and serve-wasm.sh)');
  }
  await new Promise((r) => serverOff.close(r));
  await new Promise((r) => serverOn.close(r));
}

// ---- site-page (brief 06): the deployed page itself, NETPLAY_SITE_PUBLIC=https://game.example.org/games/doom/ ---------------------
// The page of a real deployment: it downloads and checks the data from the site, ignores ?test=1 (testMode: false) and starts a normal game.
async function sitePageScenario() {
  const e = await env();
  const pub = process.env.NETPLAY_SITE_PUBLIC;
  if (!pub) { throw new Error('site-page needs NETPLAY_SITE_PUBLIC (the page\'s directory URL)'); }
  const ctx = await e.browser.newContext({ viewport: { width: 800, height: 600 } });
  const page = await ctx.newPage();
  const lines = [];
  page.on('console', (msg) => lines.push(msg.text()));
  page.on('pageerror', (err) => lines.push('pageerror: ' + err.message));
  console.log('== site-page: ' + pub + '?test=1&args=-warp 1 3');
  await page.goto(new URL('index.html', pub).href + '?' + new URLSearchParams({ test: '1', args: '-nosound -warp 1 3 -skill 1', persist: '0' }));
  const st = await L.waitState(page, ['ready', 'nodata', 'error'], 120000);
  check(st === 'ready', 'the page downloaded the IWAD from the site, checked it and is ready', st + ': ' + (await page.evaluate(() => document.getElementById('status').textContent)));
  check(await page.evaluate(() => typeof window.dlTest === 'undefined' && document.getElementById('testinfo').hidden), '?test=1 gave no test hooks (no window.dlTest, no "test mode" line)');
  await page.evaluate(() => { const o = window.Module.callMain; window.Module.callMain = function (a) { window.dlTestArgs = a.slice(); return o.apply(this, arguments); }; });
  await page.click('#start');
  await sleep(4000);
  const r = await page.evaluate(() => ({ state: window.dlState, args: window.dlTestArgs || null, relay: window.DL_CONFIG.relay, testMode: window.DL_CONFIG.testMode }));
  check(r.state === 'running', 'the game started and runs', r.state);
  check(r.args && !r.args.includes('-warp') && !r.args.includes('-nosound') && r.args.includes('-iwad'), 'the game got only the page\'s own arguments, not args= (it starts at the title screen)', JSON.stringify(r.args));
  check(r.testMode === false, 'config.js: testMode is false');
  check(lines.filter((l) => /\?test=1 is ignored/.test(l)).length === 1, 'the console says once that ?test=1 is ignored');
  check(!lines.some((l) => /^pageerror/.test(l)), 'no page error');
  console.log('  relay in config.js: ' + r.relay);
  await ctx.close();
}

async function spinScenario() {
  const e = await env();
  const relay = await startRelay(e.origin);
  console.log('== connect-spin: a joiner waits for a host that does not answer');
  const host = startNative('spin-host', { relay, args: ['-server', '1', '-warp', '1', '1'] });
  const code = await waitFor(() => roomCode(host), 30000);
  check(!!code, 'the native host printed a room code');
  await sleep(1500);
  process.kill(host.child.pid, 'SIGSTOP');
  const j = await startBrowser('spin-joiner', { relay, transport: 'ws', args: ['-connect', code, '-testconnectpasses'] });
  await waitFor(() => /vnet: joined room/.test(j.text()), 30000);
  await sleep(10000);
  const rates = connectPasses(j.text());
  const st = await j.state();
  console.log(`  connect loop passes a second, every 2 s: ${rates.join(', ')}`);
  const steady = rates.slice(1);       // the first window includes the start
  const worst = steady.length ? Math.max.apply(null, steady) : -1;
  check(steady.length >= 3, `the loop reported its passes (${steady.length} windows)`);
  check(worst >= 0 && worst <= 1000, `the waiting joiner's loop runs at most 1,000 passes a second (most: ${worst})`);
  check(st === 'running', 'the joiner waits in the connect loop (still running)', st);
  // Escape: the connect loop answers it
  const t0 = now();
  await j.page.keyboard.down('Escape');
  await sleep(200);
  await j.page.keyboard.up('Escape');
  const left = await waitFor(() => /vnet: closed/.test(j.text()), 5000);
  const secs = (now() - t0) / 1000;
  check(!!left && secs <= 3, `Escape ends the connect loop: the game left the room ${secs.toFixed(1)} s later`);
  check((await j.state()) === 'running' && (await growing(j)), 'and goes on at the title screen');
  const nb = await pageNet(j);
  check(!!nb && nb.kind === 3 && /synchronization aborted/.test(nb.bar), 'and the bar under the picture says "Network game synchronization aborted"', nb && nb.bar);
  process.kill(host.child.pid, 'SIGCONT');
  await j.kill(); await host.kill(); await relay.stop();

  // The same joiner against a host that answers, with a savegame to download: how long the join takes.
  console.log('== connect-spin: a join in progress with a savegame to download (how long the join takes)');
  const times = [];
  for (let r = 1; r <= JOIN_RUNS; r++) {
    const relay2 = await startRelay(e.origin);
    const h = startNative('spin2-host', { relay: relay2, args: ['-server', '1', '-warp', '1', '1', '+botgen', '1', '+botrandseed', '136', '-testaddbots', '10', '6'] });
    const code2 = await waitFor(() => roomCode(h), 30000);
    await waitFor(async () => (await h.dumpTics()) > 25 * TICRATE, 60000);
    const t1 = now();
    const jj = await startBrowser('spin2-joiner', { relay: relay2, transport: 'ws', args: ['-connect', code2, '-testconnectpasses'] });
    const joined = await waitFor(() => /vnet: joined room/.test(jj.text()), 30000);
    const tJoined = now();
    const got = await waitFor(async () => (await jj.dumpTics()) > 0, 60000);
    const tFirst = now();
    await sleep(3000);
    const same = (await jj.dumpTics()) > 40;
    times.push((tFirst - tJoined) / 1000);
    console.log(`  run ${r}: joined the room ${((tJoined - t1) / 1000).toFixed(1)} s after the start of the page; first record ${((tFirst - tJoined) / 1000).toFixed(2)} s after that; passes ${connectPasses(jj.text()).join(',')}`);
    check(!!joined && !!got && same, `run ${r}: the join in progress completed and the game runs`);
    await jj.quit(); await jj.waitEnd(15000);
    const hd = await h.kill();
    await jj.kill(); await relay2.stop();
  }
  const sorted = times.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  console.log(`  join time (room entered to first record): ${times.map((t) => t.toFixed(2)).join(', ')} s, median ${med.toFixed(2)} s`);
  check(med <= 8, `the median join takes at most 8 s (${med.toFixed(2)} s)`);
}

// ---- hidden, frozen and slow pages (brief 04b) ---------------------------------------------------------------------
// headless Chromium never hides or throttles a page, so a hidden tab is imitated, as jfsw-browser's tests do: document.hidden
// and visibilityState, a visibilitychange event, no animation frames, setTimeout and setInterval held to at least a second.
// WebSocket, WebTransport and MessageChannel are left alone (a hidden tab's network events are not throttled).

// (timers held to at least NETPLAY_HIDE_MS: 1000 is a hidden tab's, Chrome's intensive throttling after five minutes is about 60000)
const HIDE_MS = +(process.env.NETPLAY_HIDE_MS || 1000);
const HIDE_SRC = `(function () {
  if (window.__dlHid) { return; }
  var saved = { st: window.setTimeout, si: window.setInterval, raf: window.requestAnimationFrame };
  window.__dlHid = saved;
  Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return true; } });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'hidden'; } });
  window.setTimeout = function (f, ms) { var a = Array.prototype.slice.call(arguments, 2); return saved.st.apply(window, [f, Math.max(+ms || 0, ${HIDE_MS})].concat(a)); };
  window.setInterval = function (f, ms) { var a = Array.prototype.slice.call(arguments, 2); return saved.si.apply(window, [f, Math.max(+ms || 0, ${HIDE_MS})].concat(a)); };
  window.requestAnimationFrame = function () { return 0; };
  document.dispatchEvent(new Event('visibilitychange'));
})();`;
// The same with the timers held to ms (a scenario's own floor: hidden-joiner-2s)
function hideSrc(ms) { return HIDE_SRC.split('Math.max(+ms || 0, ' + HIDE_MS + ')').join('Math.max(+ms || 0, ' + ms + ')'); }
const UNHIDE_SRC = `(function () {
  var saved = window.__dlHid;
  if (!saved) { return; }
  delete document.hidden; delete document.visibilityState;
  window.setTimeout = saved.st; window.setInterval = saved.si; window.requestAnimationFrame = saved.raf;
  window.__dlHid = null;
  document.dispatchEvent(new Event('visibilitychange'));
})();`;

// The game's hidden-tab counters (src/sdl/i_web.c, Module.dlHidden.stat): wake calls from vnet, wakes let through, hidden passes
// (waits), waits entered with a wake already waiting, frames prepared for a hidden page, waits ended by the timer.
async function hiddenStat(m) {
  try { return await m.page.evaluate(() => (window.Module && window.Module.dlHidden ? window.Module.dlHidden.stat.slice() : null)); } catch (e) { return null; }
}

// Samples a machine's number of records every ms: [[time, tics], ...]. A page frozen for a while only delays its own samples.
function startSampler(m, ms) {
  const s = { m, t: [], v: [], stop: false };
  s.done = (async () => {
    while (!s.stop) {
      const n = await m.dumpTics();
      s.t.push(now()); s.v.push(n);
      await sleep(ms);
    }
  })();
  return s;
}
// The tic the machine had at time t (linear between samples; a first record of a late joiner is its join tic, not 0).
function ticAt(s, t) {
  const n = s.t.length;
  if (!n || t <= s.t[0]) { return s.v[0] || 0; }
  for (let i = 1; i < n; i++) {
    if (s.t[i] >= t) { const f = (t - s.t[i - 1]) / Math.max(1, s.t[i] - s.t[i - 1]); return s.v[i - 1] + f * (s.v[i] - s.v[i - 1]); }
  }
  return s.v[n - 1];
}
function rate(s, t0, t1) { return (ticAt(s, t1) - ticAt(s, t0)) / ((t1 - t0) / 1000); }
function fmt(x) { return x.toFixed(1); }

const NOMINAL = TICRATE;
const MINRATE = 0.9 * NOMINAL;           // the room's rate: at least 90% of 35 tics a second (AC4)

// Starts a room: the host, then the other machines that are there at the start (sc.machines[i] = { kind, ... }).
async function startRoom(name, run, sc) {
  const e = await env();
  const relay = await startRelay(e.origin);
  const room = { relay, machines: [], name };
  const labels = ['host', 'A', 'B'];
  const nstart = sc.machines.filter((d) => !d.late).length;
  const make = async (i, code) => {
    const d = sc.machines[i];
    const args = [];
    if (i === 0) {
      args.push('-server', String(sc.local ? 1 : nstart), '-warp', '1', '1');
      // a level exit, and (the intermission waits for a key, which nobody presses) the next level 120 tics later
      if (sc.exitAt) { args.push('-testcmd', String(sc.exitAt), 'exitlevel', '-testcmd', String(sc.exitAt + 120), 'map e1m2'); }
    } else { args.push('-connect', code); }
    if (i === 0 && sc.joinWait) { args.push('-testjoinwait', String(sc.joinWait)); }   // the server's limit for a joiner, seconds
    if (d.args) { args.push(...d.args); }
    const o = { relay, transport: sc.transport, args, impair: d.impair || (sc.impair ? sc.impair + ',seed=' + (run * 10 + i + 1) : ''), query: {} };
    if (sc.local) { o.args = ['-warp', '1', '1']; }
    if (d.wakeEvery) { o.query.wake_every = String(d.wakeEvery); }
    if (d.hideFromStart) { o.initScript = HIDE_SRC; }
    if (d.cpu) { o.cpu = d.cpu; }
    const m = d.kind === 'browser' ? await startBrowser(`${name}-${run}-${labels[i]}`, o) : startNative(`${name}-${run}-${labels[i]}`, o);
    m.label = labels[i]; m.idx = i; m.spec = d;
    room.machines.push(m);
    return m;
  };
  room.make = make;
  const host = await make(0);
  room.host = host;
  if (host.startError) { check(false, 'the host started', host.startError); return null; }
  if (!sc.local) {
    room.code = await waitFor(() => roomCode(host), 60000);
    if (!check(!!room.code, 'the host printed a room code within 60 s', host.text().split('\n').slice(-4).join(' | '))) { return null; }
    for (let i = 1; i < sc.machines.length; i++) {
      if (sc.machines[i].late) { continue; }
      const m = await make(i, room.code);
      if (m.startError) { check(false, labels[i] + ' started', m.startError); return null; }
    }
  }
  return room;
}

// Waits until every machine has played at least `tics` records (or one of them stops); false if the time ran out.
async function waitAllTics(machines, tics, ms) {
  return !!(await waitFor(async () => {
    for (const m of machines) { if (!(await m.alive())) { return true; } }
    for (const m of machines) { if ((await m.dumpTics()) < tics) { return false; } }
    return true;
  }, ms));
}

// The end of a game: every dump compared with the host's, faults, exit codes, activity. withFreezeLeft: the machines that were
// dropped on purpose (their dump need not agree past their drop, and their exit is not asked).
async function finishRoom(room, label, opts) {
  opts = opts || {};
  const machines = room.machines;
  const alive = [];
  for (const m of machines) { alive.push(await m.alive()); }
  const dumps = [];
  for (const m of machines) { dumps.push(await m.dump()); }
  for (const m of machines.slice().reverse()) { await m.quit(); await m.waitEnd(25000); }
  await sleep(300);
  await room.relay.stop();
  const gone = new Set(opts.left || []);
  check(machines.every((m, i) => gone.has(m.label) || alive[i]), 'every machine that should was still running at the end', machines.map((m, i) => m.label + (alive[i] ? '' : ' (stopped)')).join(', '));
  console.log('  records: ' + machines.map((m, i) => `${m.label} ${records(dumps[i])}`).join(', '));
  for (let i = 1; i < machines.length; i++) {
    if ((opts.nogame || []).includes(machines[i].label)) { console.log(`  ${machines[i].label} never played (refused before its game began): its records are the title screen's, not compared`); continue; }
    if (gone.has(machines[i].label) && (!dumps[i] || dumps[i].length === 0)) { console.log(`  ${machines[i].label} was dropped before its first tic: no dump`); continue; }
    if (!dumps[0] || !dumps[i]) { check(false, `${machines[i].label}: a dump file to compare`, 'missing'); continue; }
    let mine = dumps[i];
    if (gone.has(machines[i].label)) {
      // a machine that was dropped agrees up to the tic where it left the level (its records after are the title screen's)
      let n = 5;
      while ((n + 1) * REC <= mine.length && mine.readUInt32LE(n * REC + 16) !== 0) { n++; }
      console.log(`  ${machines[i].label} left the level at its record ${n} (tic ${mine.readUInt32LE(Math.min(n, records(mine) - 1) * REC)}), of ${records(mine)}`);
      check(n >= 100, `${machines[i].label} played at least 100 tics before it left (${n})`);
      mine = mine.subarray(0, n * REC);
    }
    const r = compareDumps(dumps[0], mine, `${room.name}-${i}`);
    console.log(`  compare host and ${machines[i].label}: ${r.text}`);
    check(r.ok, `host and ${machines[i].label}: every tic both files have is identical`, r.text);
  }
  if (dumps[0]) {
    const act = activity(dumps[0]);
    check(act.rand >= 20 && act.world >= 3, `the game was not idle (${act.rand} P_Random states, ${act.world} world states)`);
  }
  const bad = machines.filter((m) => !gone.has(m.label) && FAULTS.test(m.text()));
  check(bad.length === 0, 'no consistency fault, repair, kick, vnet failure or page error in any log', bad.map((m) => m.label + ': ' + (FAULTS.exec(m.text()) || [''])[0]).join('; '));
  for (const m of machines) {
    if (m.kind !== 'browser' || gone.has(m.label)) { continue; }
    const ec = await m.exitCode();
    check(ec === 0 && m.errors.length === 0, `${m.label}'s page: the game exited with status 0 and the page saw no error`, `status ${ec} ${m.errors.join('; ')}`);
  }
  return dumps;
}

// hidden-joiner, hidden-host, hidden-thin, hidden-from-start, hidden-level-change
async function hiddenGame(name, sc, run) {
  console.log(`== ${name} run ${run}: ${sc.desc}`);
  const t00 = now();
  let room = null;
  try {
    room = await startRoom(name, run, sc);
    if (!room) { return; }
    const machines = room.machines;
    const hid = machines.find((m) => m.spec.hide);
    const hideFrom = machines.find((m) => m.spec.hideFromStart);
    const subject = hid || hideFrom;
    const samplers = machines.map((m) => startSampler(m, 300));
    const hideAt = sc.hideAtTic || 150;
    if (!(await waitAllTics(machines, hideAt, 120000))) { check(false, `every machine reached tic ${hideAt}`); return; }
    let hideTic = 0, tHide = now();
    if (hid) {
      await hid.page.evaluate(sc.hideMs ? hideSrc(sc.hideMs) : HIDE_SRC);
      tHide = now();
      hideTic = await hid.dumpTics();
      console.log(`  ${hid.label} hidden at its tic ${hideTic} (host at ${await room.host.dumpTics()})`);
    }
    if (hideFrom) {
      // a page hidden before its first frame must still get into the game: from its start click to its first record
      const si = samplers[machines.indexOf(hideFrom)];
      const k = si.v.findIndex((v) => v > 0);
      const secs = k >= 0 ? (si.t[k] - hideFrom.startedAt) / 1000 : -1;
      console.log(`  the page hidden from the start got its first record ${secs.toFixed(1)} s after its start click`);
      check(secs >= 0 && secs <= 60, `... within 60 s (${secs.toFixed(1)} s)`);
    }
    const stat0 = subject ? await hiddenStat(subject) : null;
    // the window: from 100 tics after the hide (or from tic hideAt + 100 when the page was hidden from the start), `secs` seconds
    // (a level change has two screen wipes of the visible host, up to 2 s each, in which the room makes no tics, hidden tab or not:
    // the rate is measured on the second level, from sc.from)
    const from = sc.from || (hid ? hideTic : hideAt) + 100;
    const hostSampler = samplers[0];
    if (!(await waitFor(() => ticAt(hostSampler, now()) >= from && hostSampler.v[hostSampler.v.length - 1] >= from, 60000))) { check(false, `the host reached tic ${from}`); return; }
    const tA = now();
    await sleep(sc.secs * 1000);
    const tB = now();
    const stat1 = subject ? await hiddenStat(subject) : null;
    let ticksAfter = 0;
    if (sc.exitAt) {
      // the level change must be inside what was played: wait until the host is well into the next level
      await waitFor(async () => (await room.host.dumpTics()) >= sc.exitAt + sc.afterExit * TICRATE, 120000);
    }
    for (const s of samplers) { s.stop = true; }
    await Promise.all(samplers.map((s) => s.done));
    // rates on every machine over the window
    const rates = machines.map((m, i) => rate(samplers[i], tA, tB));
    console.log(`  window ${((tB - tA) / 1000).toFixed(0)} s from tic ${from}: ` + machines.map((m, i) => `${m.label}${m.spec.hide || m.spec.hideFromStart ? ' (hidden)' : ''} ${fmt(rates[i])} tics/s`).join(', '));
    machines.forEach((m, i) => {
      const other = !(m.spec.hide || m.spec.hideFromStart);
      check(rates[i] >= MINRATE, `${m.label}${other ? '' : ' (the hidden one)'}: at least ${fmt(MINRATE)} tics a second over the window (${fmt(rates[i])})`);
    });
    if (subject && stat0 && stat1) {
      const d = stat1.map((v, i) => v - stat0[i]);
      const secs = (tB - tA) / 1000;
      console.log(`  hidden page counters over the window: ${d[0]} wake calls from vnet, ${d[1]} let through, ${d[2]} hidden passes (${fmt(d[2] / secs)} a second), ${d[3]} entered with a wake waiting, ${d[4]} frames prepared while hidden, ${d[5]} waits ended by the timer`);
      check(d[1] > 100, `the wake was used: ${d[1]} wake-ups let through over the window (> 100)`);
      check(d[2] / secs < 150, `the hidden passes do not spin: ${fmt(d[2] / secs)} a second (< 150)`);
      check(d[2] > 5 * secs, `the hidden page was driven by passes of its own: ${d[2]} hidden passes (> ${5 * secs})`);
      check(d[4] <= 5, `the hidden page drew nothing: ${d[4]} frames prepared while hidden in the window (<= 5)`);
      if (sc.thin) { check(d[0] > d[1] * (sc.thin - 1) * 0.8, `only about every ${sc.thin}th wake-up was let through (${d[0]} calls, ${d[1]} let through)`); }
    }
    await finishRoom(room, name);
    console.log(`  ${name} run ${run}: ${Math.round((now() - t00) / 1000)} s`);
  } finally {
    await killAll();
    if (room) { await room.relay.stop(); }
  }
}

// hidden-local: a single-player game in a hidden tab still pauses: no hidden passes, a few tics a second at most; and it
// runs at full speed again when the tab is shown.
async function hiddenLocal(name, sc, run) {
  console.log(`== ${name} run ${run}: ${sc.desc}`);
  let room = null;
  try {
    room = await startRoom(name, run, sc);
    if (!room) { return; }
    const m = room.host;
    const s = startSampler(m, 300);
    if (!(await waitAllTics([m], 150, 60000))) { check(false, 'the game reached tic 150'); return; }
    await sleep(4000);
    const rBefore = rate(s, now() - 4000, now());
    // a relay is configured (the page hands it to the game as -relay) but no network game was asked for: no vnet context
    await m.page.evaluate(HIDE_SRC);
    const stat0 = await hiddenStat(m);
    const t0 = now();
    await sleep(12000);
    const t1 = now();
    const stat1 = await hiddenStat(m);
    const r = rate(s, t0 + 2000, t1);
    const d = stat1.map((v, i) => v - stat0[i]);
    console.log(`  hidden for ${((t1 - t0) / 1000).toFixed(0)} s: ${fmt(r)} tics/s, ${d[2]} hidden passes, ${d[3]} with a wake waiting, ${d[4]} frames prepared while hidden`);
    check(d[2] === 0, `no hidden-tab passes in a single-player game (${d[2]})`);
    check(r < 5, `the hidden single-player game still pauses: ${fmt(r)} tics a second (< 5)`);
    await m.page.evaluate(UNHIDE_SRC);
    const t2 = now();
    await sleep(8000);
    const t3 = now();
    s.stop = true; await s.done;
    const r2 = rate(s, t2 + 2000, t3);
    console.log(`  before the hide: ${fmt(rBefore)} tics/s; shown again: ${fmt(r2)} tics/s (first 2 s: ${fmt(rate(s, t2, t2 + 2000))}, last 3 s: ${fmt(rate(s, t3 - 3000, t3))})`);
    check(r2 >= 0.9 * rBefore, `the game runs at its old speed again when the tab is shown (${fmt(r2)} >= 90% of ${fmt(rBefore)})`);
    await m.quit(); await m.waitEnd(25000);
    check((await m.exitCode()) === 0 && m.errors.length === 0, 'the game exited with status 0 and the page saw no error');
  } finally {
    await killAll();
    if (room) { await room.relay.stop(); }
  }
}

// frozen-short: a joiner's page is stopped for 3 s (about 100 tics, more than BACKUPTICS); it catches up and every machine agrees.
// frozen-long: stopped past the server's timeout (8 s) and its own (15 s): the server drops it and the rest go on; the page, when it wakes, shows that
// the game ended. frozen-host: the host's page is stopped: every joiner ends with "Server Timeout".
async function frozenGame(name, sc, run) {
  console.log(`== ${name} run ${run}: ${sc.desc}`);
  const t00 = now();
  let room = null;
  try {
    room = await startRoom(name, run, sc);
    if (!room) { return; }
    const machines = room.machines;
    const samplers = machines.map((m) => startSampler(m, 300));
    if (!(await waitAllTics(machines, 150, 120000))) { check(false, 'every machine reached tic 150'); return; }
    const fz = machines.find((m) => m.spec.freeze);
    const others = machines.filter((m) => m !== fz);
    const ms = sc.freezeMs;
    if (sc.kind === 'long') { await holdRejoin(fz); } else if (sc.kind === 'host') { await holdRejoin(machines[1]); }
    // (a frozen host: when does the joiner's page show that the game ended? polled while the host is frozen)
    let joinerEnded = 0;
    const watch = sc.kind === 'host' ? (async () => { for (;;) { const n = await machines[1].net(); if (n && n.kind === 3) { joinerEnded = now(); return; } if (now() - tF0 > ms + 40000) { return; } await sleep(200); } })() : null;
    const tF0 = now();
    console.log(`  ${fz.label} frozen for ${ms} ms at its tic ${await fz.dumpTics()}`);
    await fz.page.evaluate((n) => { const t = performance.now(); while (performance.now() - t < n) { /* frozen */ } }, ms).catch(() => {});
    const tF1 = now();
    console.log(`  thawed after ${((tF1 - tF0) / 1000).toFixed(1)} s`);
    if (sc.kind === 'short') {
      // it catches up, and the room is at full speed again: 20 s from 10 s after the thaw
      await sleep(10000);
      const tA = now();
      await sleep(20000);
      const tB = now();
      for (const s of samplers) { s.stop = true; }
      await Promise.all(samplers.map((s) => s.done));
      const rates = machines.map((m, i) => rate(samplers[i], tA, tB));
      console.log(`  from 10 s after the thaw, 20 s: ` + machines.map((m, i) => `${m.label} ${fmt(rates[i])} tics/s`).join(', '));
      machines.forEach((m, i) => check(rates[i] >= MINRATE, `${m.label}: at least ${fmt(MINRATE)} tics a second after the thaw (${fmt(rates[i])})`));
      // the room's stall: the host's tics lost over the freeze (the clients' window is 31 tics: the server waits for the page's acks)
      const stall = ticAt(samplers[0], tF1 + 10000) - ticAt(samplers[0], tF0);
      console.log(`  the host made ${Math.round(stall)} tics from the freeze to 10 s after the thaw (${Math.round(NOMINAL * ((tF1 + 10000 - tF0) / 1000))} at full speed)`);
      await finishRoom(room, name);
    } else if (sc.kind === 'long') {
      // dropped: the page shows that the game ended; the others go on in step
      const ended = await waitFor(async () => { const n = await fz.net(); const st = await fz.state(); return (n && n.kind === 3) || st === 'ended' || st === 'error'; }, 40000);
      const n = await fz.net();
      console.log(`  the frozen page, ${((now() - tF1) / 1000).toFixed(1)} s after the thaw: state ${await fz.state()}, bar "${n && n.bar}"`);
      check(!!ended, 'the frozen page shows that the game ended (the network bar, or the page left the running state)');
      check(!!n && /Server Timeout/.test(n.bar) && !/waited|refuses/i.test(n.bar), `the bar says why (its own timeout, not the slow joiner's refusal) ("${(n && n.bar || '').replace(/\n/g, ' ').slice(0, 100)}")`, 'expected a timeout, kick or shutdown');
      const a0 = [];
      for (const m of others) { a0.push(await m.dumpTics()); }
      await sleep(8000);
      for (let i = 0; i < others.length; i++) { const n1 = await others[i].dumpTics(); check(n1 - a0[i] >= 200, `${others[i].label} went on after the drop: ${n1 - a0[i]} tics in 8 s (>= 200)`); }
      for (const s of samplers) { s.stop = true; }
      await Promise.all(samplers.map((s) => s.done));
      room.machines = machines;
      await finishRoom(room, name, { left: [fz.label] });
    } else if (sc.kind === 'host') {
      const joiner = machines[1];
      const t = await waitFor(async () => { const n = await joiner.net(); return n && n.kind === 3; }, 40000);
      await watch;
      const n = await joiner.net();
      console.log(`  the joiner's page showed the end ${joinerEnded ? ((joinerEnded - tF0) / 1000).toFixed(1) : '?'} s after the host froze (the freeze lasted ${ms / 1000} s): "${n && n.bar}"`);
      check(joinerEnded > 0 && (joinerEnded - tF0) / 1000 <= 25, `the joiner ended its network game within 25 s of the freeze (${joinerEnded ? ((joinerEnded - tF0) / 1000).toFixed(1) : 'never'} s)`);
      check(!!t, 'the joiner ended its network game');
      check(!!n && /Server Timeout/.test(n.bar), `the joiner's page says "Server Timeout" ("${(n && n.bar || '').slice(0, 80)}")`);
      for (const s of samplers) { s.stop = true; }
      await Promise.all(samplers.map((s) => s.done));
      for (const m of machines) { await m.kill(); }
      await room.relay.stop();
    }
    console.log(`  ${name} run ${run}: ${Math.round((now() - t00) / 1000)} s`);
  } finally {
    await killAll();
    if (room) { await room.relay.stop(); }
  }
}

// slow-joiner: a browser joins in progress with Chromium's CPU throttled; it ends in step with the others, or leaves with a message.
async function slowJoiner(name, sc, run) {
  console.log(`== ${name} run ${run}: ${sc.desc}`);
  const t00 = now();
  let room = null;
  try {
    room = await startRoom(name, run, sc);
    if (!room) { return; }
    const early = room.machines.slice();
    if (!(await waitAllTics(early, JOIN_AFTER * TICRATE, 120000))) { check(false, 'the game was running when the late joiner was due'); return; }
    const t0 = now();
    const idx = sc.machines.findIndex((d) => d.late);
    const late = await room.make(idx, room.code);
    if (late.startError) { check(false, 'the late joiner started', late.startError); return; }
    const samplers = room.machines.map((m) => startSampler(m, 300));
    // until it has played PLAY seconds, or has left
    const state = await waitFor(async () => {
      const n = await late.net();
      if (n && n.kind === 3) { return 'left'; }
      if (!(await late.alive())) { return 'stopped'; }
      return (await late.dumpTics()) >= PLAY * TICRATE ? 'played' : '';
    }, (PLAY + 150) * 1000);
    const joinSecs = (now() - t0) / 1000;
    const n = await late.net();
    console.log(`  the throttled joiner (${sc.machines[idx].cpu}x): ${state} after ${joinSecs.toFixed(0)} s; its first record is tic ${firstTic(await late.dump())}; bar "${n && n.bar}"`);
    for (const s of samplers) { s.stop = true; }
    await Promise.all(samplers.map((s) => s.done));
    if (state === 'played') {
      const r = rate(samplers[samplers.length - 1], now() - 20000, now());
      console.log(`  its rate over the last 20 s: ${fmt(r)} tics/s`);
      await finishRoom(room, name);
    } else {
      check(state === 'left' && !!n && /Timeout|kicked|refus|Shutdown|waited|session ended/i.test(n.bar), `the joiner left with a message ("${(n && n.bar || '').slice(0, 100)}")`, state);
      await finishRoom(room, name, { left: [late.label] });
    }
    console.log(`  ${name} run ${run}: ${Math.round((now() - t00) / 1000)} s`);
  } finally {
    await killAll();
    if (room) { await room.relay.stop(); }
  }
}


// join-drop (04b section 2): a browser joiner that downloads the savegame but never loads it or says it is ready (-testnoready) is
// refused by the server when its wait's limit passes (-testjoinwait 4); the page shows why; the room goes on in step.
async function dropJoiner(name, sc, run) {
  console.log(`== ${name} run ${run}: ${sc.desc}`);
  const t00 = now();
  let room = null;
  try {
    room = await startRoom(name, run, sc);
    if (!room) { return; }
    const early = room.machines.slice();
    if (!(await waitAllTics(early, JOIN_AFTER * TICRATE, 120000))) { check(false, 'the game was running when the late joiner was due'); return; }
    const samplers = early.map((m) => startSampler(m, 300));
    const idx = sc.machines.findIndex((d) => d.late);
    const t0 = now();
    const late = await room.make(idx, room.code);
    if (late.startError) { check(false, 'the late joiner started', late.startError); return; }
    const tJoin = now();
    const gone = await waitFor(async () => { const n = await late.net(); return n && n.kind === 3; }, (sc.joinWait + 30) * 1000);
    const tEnd = now();
    const n = await late.net();
    console.log(`  the joiner's page shows "${n && n.bar}" ${((tEnd - tJoin) / 1000).toFixed(1)} s after the joiner's page started the game (limit ${sc.joinWait} s)`);
    check(!!gone, 'the dropped joiner shows that the network game ended');
    check(!!n && new RegExp(`waited ${sc.joinWait} s`).test(n.bar), `the page says the server waited ${sc.joinWait} s ("${(n && n.bar || '').slice(0, 90)}")`);
    check((tEnd - tJoin) / 1000 >= sc.joinWait - 1, `... and not sooner than the limit minus 1 s (${((tEnd - tJoin) / 1000).toFixed(1)} s): the wait is a time`);
    check((tEnd - tJoin) / 1000 <= sc.joinWait + 8, `... within the limit and 8 s of the joiner starting (${((tEnd - tJoin) / 1000).toFixed(1)} s)`);
    if (sc.expectLoaded) {
      // the case of a joiner that had loaded (and left its connect loop) when the refusal came: its dump has its first records
      const recs = await late.dumpTics();
      check(recs >= 1, `the joiner had loaded the savegame before it was refused (${recs} records)`);
    }
    check((await late.state()) === 'running', 'the dropped joiner is at the title screen, not stuck (the game is still running)', await late.state());
    const a0 = [];
    for (const m of early) { a0.push(await m.dumpTics()); }
    await sleep(6000);
    for (let i = 0; i < early.length; i++) { const n1 = await early[i].dumpTics(); check(n1 - a0[i] >= 150, `${early[i].label} went on after the drop: ${n1 - a0[i]} tics in 6 s (>= 150)`); }
    for (const s of samplers) { s.stop = true; }
    await Promise.all(samplers.map((s) => s.done));
    // how long the room waited: the host's tics from the joiner's start to the drop
    console.log(`  the host made ${Math.round(ticAt(samplers[0], tEnd) - ticAt(samplers[0], tJoin))} tics while the room waited (${((tEnd - tJoin) / 1000).toFixed(1)} s; a window of 31 tics beyond the savegame's)`);
    await finishRoom(room, name, { left: [late.label], nogame: [late.label] });
    console.log(`  ${name} run ${run}: ${Math.round((now() - t00) / 1000)} s`);
  } finally {
    await killAll();
    if (room) { await room.relay.stop(); }
  }
}

const H = (extra) => Object.assign({ kind: 'browser' }, extra);
const HIDDEN = {
  'hidden-joiner': { desc: 'browser host, browser joiner hidden once the game runs: the room\'s rate and agreement', run: hiddenGame, transport: 'wt', secs: 30,
    machines: [H(), H({ hide: true })] },
  'hidden-joiner-2s': { desc: 'as hidden-joiner with the page\'s timers held to 2 s: the wake proof (without the wake the room collapses; with it 35 tics a second)', run: hiddenGame, transport: 'wt', secs: 30, hideMs: 2000,
    machines: [H(), H({ hide: true })] },
  'hidden-host': { desc: 'browser host hidden, native joiner', run: hiddenGame, transport: 'wt', secs: 30,
    machines: [H({ hide: true }), N()] },
  'hidden-thin': { desc: 'as hidden-joiner, only every 6th wake-up let through (a quiet peer)', run: hiddenGame, transport: 'wt', secs: 30, thin: 6,
    machines: [H(), H({ hide: true, wakeEvery: +(process.env.NETPLAY_THIN || 6) })] },
  'hidden-host-thin': { desc: 'the hidden host is woken by only every 6th wake-up: it makes the tics that are due, not one a pass', run: hiddenGame, transport: 'wt', secs: 30, thin: 6,
    machines: [H({ hide: true, wakeEvery: 6 }), N()] },
  'hidden-from-start': { desc: 'a browser joiner hidden before its first frame (it never saw one)', run: hiddenGame, transport: 'wt', secs: 30,
    machines: [H(), H({ hideFromStart: true })] },
  'hidden-level-change': { desc: 'a hidden joiner through a level exit (the host runs exitlevel at tic 450) and into the next level', run: hiddenGame, transport: 'wt', secs: 30,
    exitAt: 450, afterExit: 40, from: 650, machines: [H(), H({ hide: true })] },
  'hidden-local': { desc: 'a single-player game in a hidden tab still pauses (no hidden passes); full speed when shown', run: hiddenLocal, transport: 'wt', local: true,
    machines: [H()] },
  'frozen-short': { desc: 'a joiner frozen for 3 s: it catches up, all agree', run: frozenGame, kind: 'short', freezeMs: 3000, transport: 'wt',
    machines: [H(), H({ freeze: true }), N()] },
  'frozen-long': { desc: 'a joiner frozen for 20 s (past the host\'s 8 s and its own 15 s): dropped with a message, the rest agree', run: frozenGame, kind: 'long', freezeMs: 20000, transport: 'wt',
    machines: [H(), H({ freeze: true }), N()] },
  'frozen-host': { desc: 'the host\'s page frozen for 20 s: the joiner ends with "Server Timeout"', run: frozenGame, kind: 'host', freezeMs: 20000, transport: 'wt',
    machines: [H({ freeze: true }), H()] },
  'join-drop': { desc: 'a browser joiner that never says it is ready is refused after the 4 s limit, with a message; the room goes on', run: dropJoiner, transport: 'wt', joinWait: 4,
    machines: [H(), N(), H({ late: true, args: ['-testnoready'] })] },
  'join-late-ready': { desc: 'a browser joiner whose datagrams are 600 ms late loads just as the 1 s limit passes: it still gets the refusal and ends the game with the message', run: dropJoiner, transport: 'wt', joinWait: 1, expectLoaded: true,
    machines: [H(), N(), H({ late: true, impair: 'lat=600' })] },
  'slow-joiner': { desc: 'a browser joiner with the CPU throttled 6x joins in progress: in step, or leaves with a message', run: slowJoiner, transport: 'wt',
    machines: [H(), H(), H({ late: true, cpu: 6 })] },
};

// ---- main -------------------------------------------------------------------------------------------------------

const SPECIAL = {
  ...(SITE ? { 'site-page': { desc: 'brief 06: the deployed page (NETPLAY_SITE_PUBLIC): data downloaded, ?test=1 ignored, the game starts', run: sitePageScenario } } : {}),
  'errors': { desc: 'section 5: relay unreachable, no such room, room full, relay lost, member dropped, host gone, bad -relay', run: errorsScenario },
  'knobs': { desc: 'section 3: the address bar has no effect without ?test=1; the knobs act with it; bad values are refused', run: knobsScenario },
  'testmode': { desc: 'brief 06: ?test=1 does nothing on a deployed page unless config.js has testMode: true (fakehost=example.org); on this machine it acts', run: testModeScenario },
  'connect-spin': { desc: 'section 4: the passes a second of a waiting joiner, Escape, and the time of a join with a savegame', run: spinScenario },
};
for (const k of Object.keys(HIDDEN)) { SPECIAL[k] = { desc: HIDDEN[k].desc, run: (r) => HIDDEN[k].run(k, HIDDEN[k], r) }; }
const ALL = Object.assign({}, SCENARIOS, SPECIAL);

async function main() {
  const argv = process.argv.slice(2);
  let runs = 1;
  const names = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') {
      for (const k of Object.keys(ALL)) { console.log(k.padEnd(24) + ALL[k].desc); }
      return 0;
    } else if (argv[i] === '--runs') { runs = +argv[++i]; }
    else if (argv[i] === '-h' || argv[i] === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return 0; }
    else { names.push(argv[i]); }
  }
  const todo = names.length ? names : Object.keys(ALL);
  for (const n of todo) { if (!ALL[n]) { console.error('unknown scenario ' + n + ' (--list)'); return 2; } }
  const t0 = now();
  try {
    for (const n of todo) {
      for (let r = 1; r <= runs; r++) {
        const s0 = now();
        if (SPECIAL[n]) { await SPECIAL[n].run(r); }
        else { await playGame(n, ALL[n], r); }
        console.log(`  (${n} run ${r} took ${Math.round((now() - s0) / 1000)} s)`);
      }
    }
  } finally {
    await killAll();
    await closeEnv();
  }
  console.log(`total ${Math.round((now() - t0) / 1000)} s`);
  return L.summary('netplay');
}

main().then((c) => process.exit(c), (e) => { console.error(e && e.stack || e); killAll().then(() => closeEnv()).then(() => process.exit(1)); });

#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Who is in the room (brief 21, vnet 0.9): a player whose page is closed or loaded again is gone at once, the match ends when
// the host leaves, a departed player's address goes to the next one, and the page shows the round trips.
//
//   node tests/web/members.js --list
//   node tests/web/members.js tab reload               # these
//   node tests/web/members.js                          # all of them
//   MEMBERS_TRANSPORT=wt node tests/web/members.js tab # over WebTransport (default ws)
//
// old-relay needs a relay of vnet 0.8.0 (MEMBERS_OLD_RELAY, a path) and is refused without it:
//   git -C ext/vnet archive 4db2b9e | tar x -C SOMEWHERE; cd SOMEWHERE/relay; go build -o ../vnet-relay-080 ./cmd/vnet-relay
// old-game needs a native game of the version before (MEMBERS_OLD_GAME), the same.
// Needs build/wasm/bin, build/native/bin/doomlegacy, build/relay/vnet-relay and testdata/freedoom1.wad.
'use strict';
const { chromium } = require('playwright');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serve } = require('../tools/serve.js');
const L = require('./lib.js');

const root = L.root, check = L.check;
const RELAY = path.join(root, 'build', 'relay', 'vnet-relay');
const OLD_RELAY = process.env.MEMBERS_OLD_RELAY || '';
const OLD_GAME = process.env.MEMBERS_OLD_GAME || '';
const GAME = path.join(root, 'build', 'native', 'bin', 'doomlegacy');
const IWAD = path.join(root, 'testdata', 'freedoom1.wad');
const DIFF = path.join(root, 'tests', 'tools', 'testdump-diff.py');
const TRANSPORT = process.env.MEMBERS_TRANSPORT || 'ws';
const REC = 28, TICRATE = 35;
const SOON = 3000;        // ms: what "at once" is allowed to take, on a busy machine (the old way is 15 s)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const FAULT = /consistency (fault|failure)|out of step|Repair:|Client repair|savegame failed|pageerror|Something went wrong|The game crashed/i;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-members-'));
process.on('exit', () => { fs.rmSync(tmp, { recursive: true, force: true }); });
const machines = new Set();
let server, browser, base, origin, relay;

async function waitFor(fn, ms, step) {
  const t0 = now();
  for (;;) { const v = await fn(); if (v) { return v; } if (now() - t0 > ms) { return null; } await sleep(step || 50); }
}

async function startRelay(bin, extra) {
  const child = spawn(bin || RELAY, ['-udp', '127.0.0.1:0', '-http', '127.0.0.1:0', '-wt', '127.0.0.1:0', '-dev-cert', '-origins', origin, '-v'].concat(extra || []), { stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  for (const s of [child.stdout, child.stderr]) { s.on('data', (d) => { text += d; }); }
  if (!await waitFor(() => /^LISTEN .*\n/m.test(text), 15000)) { throw new Error('the relay did not start: ' + text); }
  const line = /^LISTEN .*$/m.exec(text)[0], port = (k) => new RegExp(k + '=\\S*:(\\d+)').exec(line)[1];
  return { child, log: () => text, udp: '127.0.0.1:' + port('udp'), ws: `ws://127.0.0.1:${port('http')}/vnet`, wt: `https://127.0.0.1:${port('wt')}/vnet`, cert: /wt_cert_sha256=(\S+)/.exec(line)[1] };
}

// A page that hosts (o.code unset) or joins. o.start: false leaves the click to the test.
async function page(name, o) {
  o = o || {};
  const m = { name, lines: [], dumpName: name + '.bin' };
  const args = ['-nosound', '-skill', '3', '+name', name].concat(o.code ? ['-connect', o.code] : ['-server', '1', '-warp', '1', '1'], o.args || [], ['-testdump', m.dumpName]);
  const q = new URLSearchParams({ test: '1', persist: '0', home: '/work', audio: 'dummy', raw: '1', iwad: '/freedoom1.wad', nolock: '1', relay: relay.ws, direct: o.direct ? '1' : '0', stun: 'none', args: JSON.stringify(args) });
  if (TRANSPORT === 'wt') { q.set('relay_wt', relay.wt); q.set('relay_cert', relay.cert); }
  m.url = base + '?' + q;
  m.context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  m.page = await m.context.newPage();
  m.page.on('console', (x) => { m.lines.push(x.text()); });
  m.page.on('pageerror', (e) => { m.lines.push('pageerror: ' + e.message); });
  m.text = () => m.lines.join('\n');
  m.start = async () => { await L.waitState(m.page, ['ready'], 60000); await m.page.click('#start'); };
  m.tics = () => m.page.evaluate((n) => { const b = window.dlTest.readFile(n); return b ? Math.floor(b.length / 28) : 0; }, m.dumpName).catch(() => 0);
  m.dump = async () => Buffer.from(await m.page.evaluate((n) => { const b = window.dlTest.readFile(n); let s = ''; for (let i = 0; b && i < b.length; i += 32768) { s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); } return btoa(s); }, m.dumpName), 'base64');
  m.net = () => m.page.evaluate(() => ({ kind: window.dlNet.kind, text: window.dlNet.text, say: document.getElementById('netsay').textContent, rejoin: !document.getElementById('rejoin').hidden, stay: window.dlStay,
    names: document.getElementById('roomnames').textContent, path: document.getElementById('roompath').textContent, why: document.getElementById('roomwhy').textContent, peers: window.dlPeers || [], room: window.dlRoom }));
  m.cmd = (t) => m.page.evaluate((x) => { (window.Module.dlCommands = window.Module.dlCommands || []).push(x); }, t);
  m.kill = async () => { await m.context.close().catch(() => {}); };
  machines.add(m);
  await m.page.goto(m.url);
  if (o.start !== false) { await m.start(); }
  return m;
}

function native(name, o) {
  const dir = path.join(tmp, name + machines.size);
  fs.mkdirSync(dir, { recursive: true });
  const m = { name, buf: '', file: path.join(dir, 'd.bin') };
  const args = ['-home', dir, '-iwad', IWAD, '-nosound', '-nomusic', '-noendtext', '-skill', '3', '-relay', relay.udp, '+name', name].concat(o.code ? ['-connect', o.code] : ['-server', '1', '-warp', '1', '1'], o.args || [], ['-testdump', m.file]);
  m.child = spawn(o.game || GAME, args, { cwd: dir, env: Object.assign({}, process.env, { SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' }), stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [m.child.stdout, m.child.stderr]) { s.on('data', (d) => { m.buf += d; }); }
  m.text = () => m.buf;
  m.tics = async () => (fs.existsSync(m.file) ? Math.floor(fs.statSync(m.file).size / REC) : 0);
  m.dump = async () => fs.readFileSync(m.file);
  m.kill = async () => { m.child.kill('SIGKILL'); };
  machines.add(m);
  return m;
}

const roomCode = async (m) => (await waitFor(() => (/vnet: room code ([A-Z2-9]{6}) /.exec(m.text()) || [])[1], 60000)) || '';
const playing = (m, secs, ms) => waitFor(async () => (await m.tics()) >= secs * TICRATE, ms || 60000, 200);
const count = (m, re) => (m.text().match(re) || []).length;
const address = (m) => (/you are 10\.0\.0\.(\d+)|address 10\.0\.0\.(\d+)|10\.0\.0\.(\d+)/.exec((m.text().match(/vnet: joined room.*/) || [''])[0]) || []).slice(1).find(Boolean) || '?';

// Each machine's last run of tics is the host's.
async function same(label, host, others) {
  const h = await host.dump();
  for (const m of others) {
    const d = await m.dump();
    let from = 0;
    for (let i = 1; i < d.length / REC; i++) { if (d.readUInt32LE(i * REC) !== d.readUInt32LE((i - 1) * REC) + 1) { from = i; } }
    const fa = path.join(tmp, 'a.bin'), fb = path.join(tmp, 'b.bin');
    fs.writeFileSync(fa, h); fs.writeFileSync(fb, d.subarray(from * REC));
    const r = spawnSync('python3', ['-I', DIFF, '--common', fa, fb], { encoding: 'utf8' });
    check(r.status === 0 && d.length / REC - from > 3 * TICRATE, `${label}: every tic of ${m.name} is the host's`, (r.stdout + r.stderr).trim().split('\n')[0]);
  }
}
function noFault(list) {
  for (const m of list) { check(!FAULT.test(m.text()), `${m.name}: nothing was out of step, no error`, (FAULT.exec(m.text()) || [''])[0]); }
}
// how long the host needs to see `n` players (or its own log a line), from now
async function seen(what, fn, ms) {
  const t0 = now(), r = await waitFor(fn, 30000), took = now() - t0;
  check(!!r && took <= ms, `${what}: after ${(took / 1000).toFixed(1)} s`, r ? '' : 'not in 30 s');
  return took;
}
// The game goes on: its tics after `ms` are what the time is worth (less half: a busy machine).
async function goesOn(m) {
  const a = await m.tics(); await sleep(3000); const b = await m.tics();
  check(b - a > 1.5 * TICRATE, `${m.name}: the game goes on (${b - a} tics in 3 s)`);
}

const S = {};

S['tab'] = { desc: 'a player closes the tab: the host drops them at once, the others play on; also a player whose machine dies (the timeout stays)', run: async () => {
  const A = await page('Alice'), code = await roomCode(A);
  const [B, C] = await Promise.all([page('Bob', { code }), page('Carol', { code })]);
  const N = native('Nat', { code });
  await Promise.all([A, B, C, N].map((m) => playing(m, 4)));
  check((await A.net()).names.split(',').length === 4, 'four players', (await A.net()).names);
  await B.page.close();
  await seen('the host drops the player whose tab was closed', async () => { const r = (await A.net()).room; return r && !r.names.includes('Bob'); }, SOON);
  check(/vnet: 10\.0\.0\.\d+ left the room/.test(A.text()), 'it is a goodbye, not a closed connection', A.text().match(/vnet: 10\.0\.0\.\d+ .*/g));
  check(/player \d removed at gametic/.test(A.text()), 'the player is taken out of the game', A.text().split('\n').slice(-8).join(' | '));
  await seen('and so is every other player', async () => { const r = (await C.net()).room; return r && !r.names.includes('Bob'); }, 1000);
  await goesOn(A);
  const t0 = now();
  N.child.kill('SIGKILL');
  await waitFor(async () => !(await A.net()).room.names.includes('Nat'), 40000);
  const took = (now() - t0) / 1000;
  check(took > 8 && took < 25, `a machine that dies is dropped after ${took.toFixed(1)} s, as before`);
  await goesOn(A);
  await same('at the end', A, [C]);
  noFault([A, C]);
} };

S['reload'] = { desc: 'a player loads the page again and joins again, three times; then goes to another address', run: async () => {
  const A = await page('Alice'), code = await roomCode(A);
  const B = await page('Bob', { code });
  await playing(B, 3);
  for (let i = 1; i <= 3; i++) {
    const gone = count(A, /vnet: 10\.0\.0\.\d+ left the room/g);
    await B.page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    await seen(`reload ${i}: the host knows that Bob is gone`, () => count(A, /vnet: 10\.0\.0\.\d+ left the room/g) > gone, SOON);
    await seen(`reload ${i}: one player is left`, async () => (await A.net()).room.names.length === 1, SOON);
    await B.start();
    const t0 = now();
    check(await playing(B, 3), `reload ${i}: Bob plays again, ${((now() - t0) / 1000).toFixed(1)} s after the start (3 s of them played)`);
    const names = (await A.net()).room.names;
    check(names.length === 2 && names.includes('Bob'), `reload ${i}: one Bob`, names.join());
  }
  await same('after three reloads', A, [B]);
  await B.page.goto('about:blank');
  await seen('Bob went to another address: one player is left', async () => (await A.net()).room.names.length === 1, SOON);
  await goesOn(A);
  noFault([A]);
} };

S['host-leaves'] = { desc: 'the host closes the tab: the match ends at once for a page and a native player, with its reason, and nobody tries to join again; also by Leave game, and for somebody who joins just then', run: async () => {
  for (const how of ['tab', 'leave']) {
    const A = await page('Alice'), code = await roomCode(A);
    const B = await page('Bob', { code }), N = native('Nat', { code });
    await Promise.all([playing(B, 4), playing(N, 4)]);
    if (how === 'tab') { await A.page.close(); } else { await A.page.evaluate(() => document.getElementById('leavebtn').click()); }
    await seen(`${how}: Bob's game has ended`, async () => (await B.net()).kind === 3, SOON);
    const n = await B.net();
    check(how === 'tab' ? /The host left, so the game is over/.test(n.say) : /The host (ended the game|left)/.test(n.say), `${how}: the page says why: "${n.say}"`, n.text);
    await seen(`${how}: the native game has ended`, () => /The host has left|Server has Shutdown|vnet: closed/i.test(N.text()), SOON);
    if (how === 'tab') {
      const C = await page('Carol', { code });
      const c = await waitFor(async () => { const x = await C.net(); return x.kind === 3 ? x : null; }, 12000);
      check(!!c && /no room with that code|host left/i.test(c.say), `a player who comes later is told: "${c && c.say}"`);
    }
    await sleep(4000);
    const q = await B.net();
    check(q.kind === 3 && !q.rejoin && q.stay.code === '', `${how}: the page does not try to join again`, JSON.stringify(q));
    noFault([B, N]);
    for (const m of [A, B, N]) { await m.kill(); }
  }
} };

S['takes-place'] = { desc: 'a new player gets the address of one who just left, five times in a row: another player, with nothing of the old one', run: async () => {
  const A = await page('Alice', { args: ['-testarm'] }), code = await roomCode(A);
  let old = await page('P0', { code });
  await playing(old, 3);
  const first = address(old);
  for (let i = 1; i <= 5; i++) {
    const next = await page('P' + i, { code, start: false });
    await L.waitState(next.page, ['ready'], 60000);
    await Promise.all([old.page.close(), (async () => { await sleep(i * 120); await next.page.click('#start'); })()]);
    await seen(`P${i - 1} is gone and P${i} is in`, async () => { const r = (await A.net()).room; return r && r.names.join() === `Alice,P${i}`; }, 12000);
    check(await playing(next, 3), `P${i} plays`);
    console.log(`  P${i} has address 10.0.0.${address(next)} (the first had ${first})`);
    const names = (await A.net()).room.names;
    check(names.join() === `Alice,P${i}`, 'nobody else is in the game', names.join());
    await same(`P${i}`, A, [next]);
    old = next;
  }
  console.log('  ' + (A.text().match(/vnet: 10\.0\.0\..*/g) || []).join('\n  '));
  noFault([A, old]);
} };

S['join-gone'] = { desc: 'a player closes the tab while the room waits for its join: the room goes on at once', run: async () => {
  const A = await page('Alice', { args: ['-testjoinwait', '60'] }), code = await roomCode(A);
  const B = await page('Bob', { code });
  await playing(B, 3);
  const C = await page('Carol', { code, start: false });
  await L.waitState(C.page, ['ready'], 60000);
  const session = await C.context.newCDPSession(C.page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 20 });     // the join takes its time
  await C.page.click('#start');
  const waits = await waitFor(() => count(A, /TEST: pause 64 applied/g) > count(A, /TEST: pause 0 applied/g), 90000, 20);
  await C.page.close();
  check(!!waits && count(A, /TEST: player \d added/g) === 2, 'the room was waiting for Carol when she left', A.text().split('\n').slice(-3).join(' | '));
  await seen('the room goes on', () => count(A, /TEST: pause 64 applied/g) === count(A, /TEST: pause 0 applied/g), SOON);
  await seen('the host knows', () => /vnet: 10\.0\.0\.\d+ (left the room|is gone)/.test(A.text()), SOON);
  await sleep(500);
  await goesOn(A); await goesOn(B);
  const names = (await A.net()).room.names;
  check(names.join() === 'Alice,Bob', 'Alice and Bob are in the game', names.join());
  await same('at the end', A, [B]);
  noFault([A, B]);
} };

S['put-away'] = { desc: 'the browser puts a page away and brings it back (pagehide, persisted): the joiner leaves at once and joins again by itself; the host is told that the game ended', run: async () => {
  const A = await page('Alice'), code = await roomCode(A);
  const B = await page('Bob', { code });
  await playing(B, 3);
  const away = (m) => m.page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); });
  await away(B);
  await seen('the host knows', () => /vnet: 10\.0\.0\.\d+ left the room/.test(A.text()), SOON);
  await B.page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
  const back = await waitFor(async () => { const r = (await A.net()).room; return r && r.names.includes('Bob') && count(B, /vnet: joined room/g) === 2; }, 30000);
  check(!!back, 'Bob is in the room again by himself', B.text().split('\n').slice(-6).join(' | '));
  await sleep(5000);
  await same('after it', A, [B]);
  await away(A);
  const n = await waitFor(async () => { const x = await A.net(); return x.kind === 3 ? x : null; }, 5000);
  check(!!n && /put this page away/.test(n.say) && !n.rejoin, `the host's page says: "${n && n.say}"`);
  await seen('Bob\'s game has ended', async () => (await B.net()).kind === 3, SOON);
  noFault([A, B]);
} };

S['ping'] = { desc: 'the page shows each connection\'s round trip and path, and why it is not direct', run: async () => {
  const A = await page('Alice', { direct: true }), code = await roomCode(A);
  const [B, C] = await Promise.all([page('Bob', { code, direct: true }), page('Carol', { code, direct: false })]);
  const N = native('Nat', { code });
  await Promise.all([B, C, N].map((m) => playing(m, 3)));
  const a = await waitFor(async () => { const x = await A.net(); return x.peers.length === 3 && x.peers.every((p) => p.rtt >= 0) && x.peers.find((p) => p.name === 'Bob').direct && x.peers.find((p) => p.name === 'Carol').why ? x : null; }, 40000);
  if (!check(!!a, 'the host knows all three round trips, Bob\'s direct path, and a reason for Carol', JSON.stringify((await A.net()).peers))) { return; }
  console.log('  ' + JSON.stringify(a.peers) + '\n  ' + a.names + '\n  ' + a.path + ' ' + a.why);
  const series = [];
  for (let i = 0; i < 10; i++) { await sleep(1000); series.push((await A.net()).peers.map((p) => p.rtt).join('/')); }
  console.log('  each second: ' + series.join('  '));
  check((await A.net()).peers.every((p) => p.rtt >= 0 && p.rtt < 250), 'each round trip is a plausible one');
  check(/^Alice \(host\)/.test(a.names) && /Bob \d+ ms/.test(a.names) && /Carol \d+ ms/.test(a.names) && /Nat \d+ ms/.test(a.names), 'the names have them', a.names);
  check(/(^|, )Carol(, Nat)?: the other player has direct paths turned off\./.test(a.why) && !/Bob:/.test(a.why), 'and the words say why Carol is not direct', a.why);
  const b = await B.net(), c = await C.net();
  check(/^Alice \(host\) \d+ ms/.test(b.names), 'a joiner sees the host\'s', b.names);
  check(c.why === '' && c.path === '', 'Carol, who chose it, is told nothing of it', c.path + c.why);
  check(![a.names, a.path, a.why, b.why].some((t) => /\d+\.\d+\.\d+\.\d+/.test(t)), 'no address is shown');
  // by eye (MEMBERS_SHOT): "netstat" draws the same in the picture, "netinfo" prints it in the console
  await A.cmd('netstat 1');
  await goesOn(A);
  if (process.env.MEMBERS_SHOT) {
    await A.page.screenshot({ path: process.env.MEMBERS_SHOT + '-netstat.png' });
    await A.page.keyboard.press('Backquote');
    await A.cmd('netinfo');
    await sleep(1500);
    await A.page.screenshot({ path: process.env.MEMBERS_SHOT + '-netinfo.png' });
  }
  noFault([A, B, C, N]);
} };

// What a relay before 0.9 cannot tell: everything else works, and the timeouts do the rest.
S['old-relay'] = { desc: 'a 0.9.0 page on a 0.8.0 relay: play, a closed tab (dropped after the timeout), a new player at once after it, the host gone', relay: () => OLD_RELAY, need: 'MEMBERS_OLD_RELAY', run: async () => {
  const A = await page('Alice'), code = await roomCode(A);
  const B = await page('Bob', { code }), N = native('Nat', { code });
  await Promise.all([playing(B, 4), playing(N, 4)]);
  check(!/came into the room|left the room/.test(A.text()), 'the relay tells nobody who is in the room');
  let t0 = now();
  await N.kill();
  await B.page.close();
  await waitFor(async () => (await A.net()).room.names.length === 1, 40000);
  let took = (now() - t0) / 1000;
  check(took > 8 && took < 20, `the two who are gone are dropped after ${took.toFixed(1)} s`);
  await goesOn(A);
  // a page that is loaded again gets the address of its old one: the old guess
  const C = await page('Carol', { code });
  await playing(C, 3);
  await C.page.reload();
  await C.start();
  check(await playing(C, 4, 60000), 'a player who loaded the page again plays again');  // (same() wants more than 3 s)
  await waitFor(async () => (await A.net()).room.names.length === 2, 20000);
  const names = (await A.net()).room.names;
  check(names.join() === 'Alice,Carol', 'one Carol', names.join());
  await same('after the reload', A, [C]);
  t0 = now();
  await A.page.close();
  const end = await waitFor(async () => { const x = await C.net(); return x.kind === 3 ? x : null; }, 40000);
  took = (now() - t0) / 1000;
  check(!!end && took < 20, `the host is gone: the game ends after ${took.toFixed(1)} s: "${end && end.say}"`);
  noFault([A]);
} };

S['old-game'] = { desc: 'a native game of the version before in the room of a new one: they play, and the new one drops it at once when it leaves', need: 'MEMBERS_OLD_GAME', run: async () => {
  const A = await page('Alice'), code = await roomCode(A);
  const N = native('Nat', { code, game: OLD_GAME });
  await playing(N, 5);
  await same('with the old game', A, [N]);
  const n = await A.net();
  check(/Nat/.test(n.names), `names: ${n.names}`);
  N.child.kill('SIGTERM');
  await seen('the old game left', async () => (await A.net()).room.names.length === 1, SOON);
  noFault([A, N]);
} };

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--list') { for (const k of Object.keys(S)) { console.log(k.padEnd(14) + S[k].desc); } return 0; }
  const all = Object.keys(S).filter((k) => !S[k].need || process.env[S[k].need]);
  for (const k of Object.keys(S)) { if (!argv.length && !all.includes(k)) { console.log(`not run: ${k} (set ${S[k].need})`); } }
  const todo = argv.length ? argv : all;
  for (const k of todo) {
    if (!S[k]) { console.error('unknown scenario ' + k); return 2; }
    if (S[k].need && !process.env[S[k].need]) { console.error(k + ' needs ' + S[k].need); return 2; }
  }
  server = await serve(L.BUILD, {}, 0);
  origin = '127.0.0.1:' + server.address().port;
  base = `http://${origin}/index.html`;
  browser = await chromium.launch();
  try {
    for (const k of todo) {
      const t0 = now();
      console.log(`== ${k} (${TRANSPORT}): ${S[k].desc}`);
      relay = await startRelay(S[k].relay ? S[k].relay() : '');
      try { await S[k].run(); } finally {
        if (process.env.MEMBERS_LOGS) { for (const m of machines) { fs.writeFileSync(path.join(process.env.MEMBERS_LOGS, `${TRANSPORT}-${k}-${m.name}.log`), m.text()); } fs.writeFileSync(path.join(process.env.MEMBERS_LOGS, `${TRANSPORT}-${k}-relay.log`), relay.log()); }
        for (const m of machines) { await m.kill(); } machines.clear(); relay.child.kill('SIGKILL');
      }
      console.log(`  (${Math.round((now() - t0) / 1000)} s)`);
    }
  } finally {
    await browser.close(); server.close();
  }
  return L.summary('members');
}
main().then((c) => process.exit(c), (e) => { console.error(e && e.stack || e); for (const m of machines) { m.kill(); } if (relay) { relay.child.kill('SIGKILL'); } process.exit(1); });

#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Gamepads in the browser (doco/browser/20-gamepads.md).  The page gets gamepads of the test's own in the place of the browser's:
// navigator.getGamepads and the event.  What the buttons do in the game is checked natively (tests/gamepad.py).
//
//   node tests/web/gamepad.js [play] [before] [unknown] [blocked] [menu]     # all, half a minute, three at a time
//
//   play      plugged in while the game runs: moves, turns evenly between the tics, fires, looks; pulled out while it is held
//   before    there before the game starts
//   unknown   the browser does not know its layout: it is no gamepad, and nothing moves by itself
//   blocked   a browser that gives no gamepads: the game starts all the same
//   menu      Options > Setup Controls > Gamepad Options with the gamepad alone; the setting is kept after a reload
'use strict';
const t = require('./lib.js');

// In the page, before anything else.
function fake() {
  const pads = [null, null, null, null];
  navigator.getGamepads = () => pads.slice();
  const tell = (type, g) => { const e = new Event(type); e.gamepad = g; window.dispatchEvent(e); };
  window.pad = {
    plug(i, mapping) {
      pads[i] = { index: i, id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', connected: true, timestamp: performance.now(),
        mapping: mapping === undefined ? 'standard' : mapping, axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
      if (mapping === '') { pads[i].axes = [0, 0, -1, 0, 0, -1]; }      // triggers at rest, where the right stick would be
      tell('gamepadconnected', pads[i]);
    },
    pull(i) { const g = pads[i]; pads[i] = null; g.connected = false; tell('gamepaddisconnected', g); },
    axis(i, a, v) { pads[i].axes[a] = v; pads[i].timestamp = performance.now(); },
    button(i, b, v) { pads[i].buttons[b] = { pressed: v > 0.1, touched: v > 0, value: v }; pads[i].timestamp = performance.now(); },
  };
}
const A = 0, B = 1, RT = 7, START = 9, UP = 12, DOWN = 13, RIGHT = 15;

function query(more) {
  return '?test=1&audio=dummy&iwad=/freedoom1.wad' + (more || '&persist=0') + '&args='
    + encodeURIComponent(JSON.stringify(['-nosound', '-warp', '1', '1', '-skill', '1', '-testview', 'view.txt']));
}
async function begin(env, more, before) {
  const o = await t.open(env, query(more), {}, fake);
  if (before) { await o.page.evaluate(before); }
  await t.waitState(o.page, 'ready'); await o.page.click('#start'); await t.waitState(o.page, 'running');
  await until(o.page, 40);
  return o;
}
async function views(page) {
  const text = await page.evaluate(() => { const b = window.dlTest.readFile('view.txt'); return b ? new TextDecoder().decode(b) : ''; });
  return text.split('\n').map((l) => l.split(' ').map(Number)).filter((r) => r.length === 13)
    .map((r) => ({ t: r[0], tic: r[1], x: r[2], y: r[3], angle: r[5], pitch: r[6], count: r[11] }));
}
async function until(page, tic) {
  for (const end = Date.now() + 60000; ;) {
    const v = await views(page);
    if ((v.length && v[v.length - 1].tic >= tic) || Date.now() > end) { return v; }
    await page.waitForTimeout(200);
  }
}
const last = (v) => v[v.length - 1];
const turn = (a, b) => ((b - a + 540) % 360) - 180;
const go = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
async function push(page, list) {
  for (const b of list) {
    await page.evaluate((n) => window.pad.button(0, n, 1), b); await page.waitForTimeout(110);
    await page.evaluate((n) => window.pad.button(0, n, 0), b); await page.waitForTimeout(140);
  }
}

async function play(env) {
  const o = await begin(env), p = o.page;
  await p.evaluate(() => window.pad.plug(0));
  await p.waitForTimeout(300);
  let a = last(await views(p));
  await p.evaluate(() => window.pad.axis(0, 1, -1)); await p.waitForTimeout(700); await p.evaluate(() => window.pad.axis(0, 1, 0));
  let b = last(await views(p));
  t.check(go(a, b) > 80, `play: plugged in while the game runs, the left stick moves the player (${go(a, b).toFixed(0)} units)`);
  await p.waitForTimeout(1200);
  const from = (await views(p)).length;
  await p.evaluate(() => window.pad.axis(0, 2, 1)); await p.waitForTimeout(700); await p.evaluate(() => window.pad.axis(0, 2, 0));
  await p.waitForTimeout(200);
  const v = (await views(p)).slice(from - 1), d = v.slice(1).map((r, i) => turn(v[i].angle, r.angle));
  const sum = d.reduce((x, y) => x + y, 0), moved = d.filter((x) => x !== 0).length;
  const same = v.slice(1).filter((r, i) => r.tic === v[i].tic && d[i] !== 0).length;
  t.check(sum < -80 && d.every((x) => x <= 0), `play: the right stick turns to the right (${(-sum).toFixed(0)} degrees)`);
  t.check(same > moved * 0.25, `play: also in the frames between the tics (${same} of ${moved})`);
  await p.evaluate(() => window.pad.axis(0, 3, -1)); await p.waitForTimeout(300); await p.evaluate(() => window.pad.axis(0, 3, 0));
  await p.waitForTimeout(100);
  t.check(last(await views(p)).pitch > 5, `play: and looks up (${last(await views(p)).pitch.toFixed(0)} degrees)`);
  const n = (await views(p)).length;
  await p.evaluate((x) => window.pad.button(0, x, 1), RT); await p.waitForTimeout(400); await p.evaluate((x) => window.pad.button(0, x, 0), RT);
  await p.waitForTimeout(300);
  const shots = (await views(p)).slice(n - 1).map((r) => r.count);
  t.check(Math.max(...shots) > shots[0], 'play: the right trigger fires');
  await p.evaluate(() => window.pad.axis(0, 2, 1)); await p.waitForTimeout(200);
  await p.evaluate(() => window.pad.pull(0)); await p.waitForTimeout(300);
  a = last(await views(p)); await p.waitForTimeout(400); b = last(await views(p));
  t.check(a.angle === b.angle && b.tic > a.tic, 'play: pulled out while a stick is held, the player stands still');
  await p.evaluate(() => window.pad.plug(1)); await p.waitForTimeout(200);
  await p.evaluate(() => window.pad.axis(1, 2, 1)); await p.waitForTimeout(300);
  t.check(last(await views(p)).angle !== b.angle, 'play: and another one takes its place');
  t.check(o.errors.length === 0, 'play: no page error', JSON.stringify(o.errors));
  await o.context.close();
}

async function before(env) {
  const o = await begin(env, null, () => window.pad.plug(0)), p = o.page;
  const a = last(await views(p));
  await p.evaluate(() => window.pad.axis(0, 0, 1)); await p.waitForTimeout(600);
  t.check(go(a, last(await views(p))) > 40, 'before: a gamepad that is there before the game starts works');
  await o.context.close();
}

async function unknown(env) {
  const o = await begin(env, null, () => window.pad.plug(0, '')), p = o.page;
  await p.evaluate(() => window.pad.axis(0, 0, 0.01));
  const a = last(await views(p)); await p.waitForTimeout(700); const b = last(await views(p));
  t.check(a.angle === b.angle && go(a, b) === 0 && b.tic > a.tic, 'unknown: a gamepad whose layout the browser does not know moves nothing by itself');
  await o.context.close();
}

async function blocked(env) {
  for (const [what, init] of [['has none', () => { navigator.getGamepads = undefined; }],
    ['refuses them', () => { navigator.getGamepads = () => { throw new DOMException('blocked', 'SecurityError'); }; }]]) {
    const o = await t.open(env, query(), {}, init);
    await t.waitState(o.page, 'ready'); await o.page.click('#start'); await t.waitState(o.page, 'running');
    const v = await until(o.page, 40);
    t.check(v.length && last(v).tic >= 40 && o.errors.length === 0, `blocked: the game starts in a browser that ${what}`, JSON.stringify(o.errors));
    await o.context.close();
  }
}

async function menu(env) {
  const o = await begin(env, '&persist=1', () => window.pad.plug(0)), p = o.page;
  await push(p, [START, DOWN, DOWN, DOWN, A, UP, A, DOWN, DOWN, DOWN, DOWN, DOWN, A]);
  if (process.env.PAD_SHOT) { await p.waitForTimeout(300); await p.locator('#canvas').screenshot({ path: process.env.PAD_SHOT + '-options.png' }); }
  await push(p, [DOWN, DOWN, DOWN, DOWN, RIGHT]);      // Swap Sticks
  if (process.env.PAD_SHOT) { await push(p, [DOWN, DOWN, A]); await p.waitForTimeout(200); await p.locator('#canvas').screenshot({ path: process.env.PAD_SHOT + '-buttons.png' }); await push(p, [B]); }
  await push(p, [B, B, B, B]);
  const swapped = async () => {
    const a = last(await views(p));
    await p.evaluate(() => window.pad.axis(0, 0, 1)); await p.waitForTimeout(500); await p.evaluate(() => window.pad.axis(0, 0, 0));
    await p.waitForTimeout(100);
    return Math.abs(turn(a.angle, last(await views(p)).angle)) > 30;
  };
  t.check(await swapped(), 'menu: the sticks are swapped with the gamepad alone, and the menu is closed again');
  await p.waitForTimeout(2500);        // written to IndexedDB
  await p.reload();
  await p.evaluate(() => window.pad.plug(0));
  await t.waitState(p, 'ready'); await p.click('#start'); await t.waitState(p, 'running');
  await until(p, 40);
  t.check(await swapped(), 'menu: still so after a reload');
  await o.context.close();
}

const SCENARIOS = { play, before, unknown, blocked, menu };
async function main() {
  const asked = process.argv.slice(2), queue = asked.length ? asked : Object.keys(SCENARIOS);
  const env = await t.start();
  try {
    await Promise.all([0, 1, 2].map(async () => { while (queue.length) { await SCENARIOS[queue.shift()](env); } }));
  } finally { await t.stop(env); }
  return t.summary('gamepad');
}
main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

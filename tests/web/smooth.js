#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Smooth motion in the browser (doco/browser/19-smooth-motion.md): the frames between the game's tics.
//
//   node tests/web/smooth.js [walk] [off] [mouse] [opengl] [menu]      # all, half a minute, three at a time
//
// The game writes down what each frame shows (-testview, src/test_dump.c). tests/smooth-motion.sh checks every number of
// it natively; here: the frames come at the display's pace, and the player's view moves in each of them.
//
//   walk    walking: as many frames as the display shows, more than one for a tic, each a little further
//   off     smoothmotion 0: one frame for each tic
//   mouse   turning with the mouse: each frame shows the last movement, before a tic has taken it, and nothing swings back
//   opengl  walking, with the GPU renderer (a software GPU here: slower)
//   menu    Options > Video Options > Smooth Motion turns it off and on; the choice is kept
'use strict';
const t = require('./lib.js');

function query(args, more) {
  return '?test=1&audio=dummy&iwad=/freedoom1.wad' + (more || '&persist=0') + '&args='
    + encodeURIComponent(JSON.stringify(['-nosound', '-warp', '1', '1', '-skill', '1', '-testview', 'view.txt'].concat(args)));
}
async function begin(env, args, more) {
  const o = await t.open(env, query(args, more));
  await t.waitState(o.page, 'ready'); await o.page.click('#start'); await t.waitState(o.page, 'running');
  return o;
}
// The frames so far: { t (tics), tic, x, y, angle }
async function views(page) {
  const text = await page.evaluate(() => { const b = window.dlTest.readFile('view.txt'); return b ? new TextDecoder().decode(b) : ''; });
  return text.split('\n').map((l) => l.split(' ').map(Number)).filter((r) => r.length === 13)
    .map((r) => ({ t: r[0], tic: r[1], x: r[2], y: r[3], angle: r[5] }));
}
async function until(page, tic) {
  const end = Date.now() + 60000;
  for (;;) {
    const v = await views(page);
    if ((v.length && v[v.length - 1].tic >= tic) || Date.now() > end) { return v; }
    await page.waitForTimeout(300);
  }
}
const between = (v, from, to) => v.filter((r) => r.tic > from && r.tic <= to);
const rate = (v) => (v.length - 1) / ((v[v.length - 1].t - v[0].t) / 35);
// How many of the steps from one frame to the next move the view, and how even the speed is (the median of the errors)
function steps(v) {
  const s = [];
  for (let i = 1; i < v.length; i++) { s.push({ d: Math.hypot(v[i].x - v[i - 1].x, v[i].y - v[i - 1].y), dt: v[i].t - v[i - 1].t }); }
  const sum = s.reduce((a, r) => ({ d: a.d + r.d, dt: a.dt + r.dt }), { d: 0, dt: 0 }), speed = sum.d / sum.dt;
  const err = s.map((r) => Math.abs(r.d - speed * r.dt) / speed).sort((a, b) => a - b);
  return { moving: s.filter((r) => r.d > 0).length / s.length, off: err[err.length >> 1], speed };
}

async function walk(env, name, args, least) {
  const o = await begin(env, ['-testwalk', '70', '110'].concat(args)), p = o.page;
  const v = between(await until(p, 125), 80, 108);
  const fps = rate(v), tics = new Set(v.map((r) => r.tic)).size, s = steps(v);
  t.check(fps >= least, `${name}: ${fps.toFixed(1)} frames a second while walking (at least ${least})`);
  t.check(v.length > tics * 1.2, `${name}: ${v.length} frames of ${tics} tics`);
  t.check(s.moving > 0.95, `${name}: the view moves in ${(s.moving * 100).toFixed(0)} % of the frames`);
  t.check(s.off < 0.25, `${name}: and evenly: half of the steps are within ${s.off.toFixed(2)} tics of the clock`);
  t.check(o.errors.length === 0, `${name}: no page error`, JSON.stringify(o.errors));
  await o.context.close();
}

async function off(env) {
  const o = await begin(env, ['-testwalk', '70', '110', '+smoothmotion', '0']);
  const v = between(await until(o.page, 125), 80, 108), tics = new Set(v.map((r) => r.tic)).size;
  t.check(v.length === tics, `off: ${v.length} frames of ${tics} tics`);
  await o.context.close();
}

async function mouse(env) {
  const o = await begin(env, []), p = o.page;
  await until(p, 70);
  // about a second of a steady hand: a movement in every frame of the display
  await p.evaluate(() => new Promise((done) => {
    let n = 0;
    const move = () => { Module._dl_mouse_motion(6, 0); if (++n < 60) { requestAnimationFrame(move); } else { done(); } };
    requestAnimationFrame(move);
  }));
  const last = (await views(p)).pop().tic;
  const all = await until(p, last + 20);
  const turn = (a, b) => ((b - a + 540) % 360) - 180;
  const moved = all.map((r, i) => i && turn(all[i - 1].angle, r.angle)).slice(1);
  const first = moved.findIndex((d) => d !== 0), end = moved.length - 1 - moved.slice().reverse().findIndex((d) => d !== 0);
  const during = moved.slice(first, end + 1), same = all.slice(1).filter((r, i) => i >= first && i <= end && r.tic === all[i].tic && moved[i] !== 0).length;
  const total = during.reduce((a, d) => a + d, 0);
  t.check(during.length > 40, `mouse: ${during.length} frames while the mouse moved`);
  t.check(during.filter((d) => d < 0).length > during.length * 0.9, `mouse: the view turned in ${during.filter((d) => d < 0).length} of them`);
  t.check(same > 10, `mouse: ${same} times without a new tic`);
  t.check(during.every((d) => d <= 0), 'mouse: never back', JSON.stringify(during.filter((d) => d > 0)));
  t.check(total < -5, `mouse: ${(-total).toFixed(1)} degrees to the right in all`);
  t.check(moved.slice(end + 1).length > 10 && moved.slice(end + 1).every((d) => d === 0), 'mouse: and it stays there');
  await o.context.close();
}

async function keys(page, list) { for (const k of list) { await t.tap(page, k, 110); await page.waitForTimeout(140); } }
async function menu(env) {
  const o = await begin(env, [], '&persist=1'), p = o.page;
  // still: how many frames in a second with the menu closed
  const still = async () => { await p.waitForTimeout(400); const a = (await views(p)).length; await p.waitForTimeout(1000); return (await views(p)).length - a; };
  await until(p, 40);
  const on = await still();
  await keys(p, ['Escape', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowUp', 'ArrowUp', 'Enter']);  // Video Options (as gpu.js)
  const line = Number(process.env.SMOOTH_LINE || 8);
  await keys(p, Array(line).fill('ArrowDown').concat(['ArrowRight']));
  if (process.env.SMOOTH_SHOT) { await p.locator('#canvas').screenshot({ path: process.env.SMOOTH_SHOT }); }
  await keys(p, ['Escape', 'Escape', 'Escape']);
  const none = await still();
  t.check(on > 45 && none > 25 && none <= 37, `menu: Smooth Motion off in the menu: ${on} frames a second, then ${none}`);
  await p.waitForTimeout(2500);        // written to IndexedDB
  await p.reload();
  await t.waitState(p, 'ready'); await p.click('#start'); await t.waitState(p, 'running');
  await until(p, 40);
  const again = await still();
  t.check(again > 25 && again <= 37, `menu: still off after a reload: ${again}`);
  await o.context.close();
}

const SCENARIOS = {
  walk: (env) => walk(env, 'walk', [], 45), off, mouse, menu,
  opengl: (env) => walk(env, 'opengl', ['-opengl', '-width', '320', '-height', '200'], 20),
};
async function main() {
  const asked = process.argv.slice(2), names = asked.length ? asked : Object.keys(SCENARIOS);
  const env = await t.start();
  try {
    const queue = names.slice();
    await Promise.all([0, 1, 2].map(async () => { while (queue.length) { await SCENARIOS[queue.shift()](env); } }));
  } finally { await t.stop(env); }
  return t.summary('smooth');
}
main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

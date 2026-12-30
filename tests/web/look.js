#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
// The page's look (brief 18): it is dressed from the game file, does without what the file lacks or has broken, and the bar and
// the drawer under the picture never cover it nor keep its keys.
//
//   node tests/web/look.js        WASM_DIR, IWAD: as for the others (lib.js)
'use strict';
const fs = require('fs');
const L = require('./lib.js');
const { check } = L;

// The game file with one lump's directory entry or data changed
function change(wad, name, f) {
  const b = Buffer.from(wad), n = b.readInt32LE(4), at = b.readInt32LE(8);
  for (let i = 0; i < n; i++) {
    const e = at + 16 * i;
    if (b.toString('latin1', e + 8, e + 16).replace(/\0.*$/, '') === name) { f(b, e, b.readInt32LE(e), b.readInt32LE(e + 4)); }
  }
  return b;
}

async function main() {
  const env = await L.start();
  const wad = fs.readFileSync(L.IWAD);
  const open = async (body, vp) => {
    const c = await env.browser.newContext({ viewport: vp || { width: 1280, height: 800 } }), p = await c.newPage();
    p.faults = [];
    p.on('pageerror', (e) => p.faults.push(e.message));
    await p.route('**/look.wad', (r) => r.fulfill({ contentType: 'application/octet-stream', body }));
    await p.goto(env.base + '?test=1&persist=0&home=/work&audio=dummy&nolock=1&iwad=/look.wad&args=' + encodeURIComponent('["-nosound","-warp","1","1"]'));
    await L.waitState(p, ['ready', 'nodata', 'error']);
    await p.waitForTimeout(500);
    p.look = () => p.evaluate(() => ({ state: window.dlState, got: window.dlLook, cls: document.documentElement.className, h1: document.querySelector('h1').textContent,
      font: getComputedStyle(document.getElementById('start')).fontFamily, start: document.getElementById('start').checkVisibility() }));
    return p;
  };
  const rects = (p) => p.evaluate(() => {
    const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height }; };
    return { pic: r('canvas'), bar: r('bar'), drawer: r('drawer'), H: innerHeight, W: innerWidth, focus: document.activeElement.id, open: document.getElementById('morebtn').getAttribute('aria-expanded') };
  });
  try {
    const p = await open(wad);
    let s = await p.look();
    check(s.state === 'ready' && s.got && s.got.logo && s.got.back && s.got.tile && s.got.skull && s.got.font, 'the logo, the backdrop, the tile, the skull and the letters come from the game file', JSON.stringify(s));
    check(s.h1 === 'Doom Legacy' && /Game Letters/.test(s.font), 'the words stay words: the heading has its text, the menu is text in the game\'s letters', JSON.stringify(s));

    for (const [what, body] of [
      ['no palette', change(wad, 'PLAYPAL', (b, e) => b.write('NOTHING\0', e + 8, 'latin1'))],
      ['a logo cut short', change(wad, 'M_DOOM', (b, e) => b.writeInt32LE(300, e + 4))],
      ['pictures full of rubbish', ['M_DOOM', 'WIMAP0', 'M_SKULL1', 'STCFN065', 'STCFN066'].reduce((b, n) => change(b, n, (x, e, at, len) => x.fill(0xfe, at + 8, at + len)), wad)],
      ['a letter of no size', change(wad, 'STCFN065', (b, e, at) => b.fill(0, at, at + 4))],
    ]) {
      const q = await open(body);
      s = await q.look();
      check(s.state === 'ready' && s.start && !q.faults.length, `${what}: the page is there all the same, and can start`, JSON.stringify([s, q.faults]));
      check(!/logo/.test(s.cls) || what === 'a letter of no size', `  ${what}: and the name is written out`, s.cls);
      await q.context().close();
    }

    for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 1024, height: 500 }]) {
      const q = await open(wad, vp);
      await q.click('#start');
      await L.waitState(q, ['running']);
      await q.waitForTimeout(1500);
      const name = vp.width + 'x' + vp.height;
      let r = await rects(q);
      check(r.bar.h > 0 && r.bar.h < 90 && r.drawer.h === 0 && r.pic.bottom <= r.bar.top && r.bar.bottom <= r.H, `${name}: one bar under the picture, the drawer closed`, JSON.stringify(r));
      const before = r.pic.h;
      await q.click('#morebtn');
      await q.waitForTimeout(1200);
      r = await rects(q);
      check(r.drawer.h > 0 && r.open === 'true' && r.pic.top >= 0 && r.pic.bottom <= r.bar.top && r.bar.bottom <= r.drawer.top && r.drawer.bottom <= r.H + 1, `${name}: the open drawer is under the picture, not over it, and on the screen`, JSON.stringify(r));
      check(r.focus === 'canvas', `${name}: after the click the keys are the game's`, r.focus);
      await q.click('#morebtn');
      await q.waitForTimeout(1200);
      r = await rects(q);
      check(r.drawer.h === 0 && Math.abs(r.pic.h - before) < 2, `${name}: closed again, the picture has its size back`, JSON.stringify([before, r.pic.h]));
      check(!q.faults.length, `${name}: no error on the page`, q.faults.join('; '));
      await q.context().close();
    }
  } finally { await L.stop(env); }
  return L.summary('look');
}
main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });

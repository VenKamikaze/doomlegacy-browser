#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The game alone on the screen (bugs.md L113): F11 and the "Full screen" button put the page's stage (the
// picture) in full screen, the picture then fills the screen at 4:3, the page's text is not shown, and F11 never
// reaches the game (it was the game's gamma key, and the browser's full screen kept the page's text in view).
//
//   node tests/web/fullscreen.js
//   WASM_DIR=build/wasm-old/bin node tests/web/fullscreen.js   # the page before the change: it fails
//
// Headless Chromium has a window but no screen: in full screen the stage gets the window's size (1000 x 800 here).

const t = require('./lib.js');

async function main() {
  const env = await t.start();
  try {
    const args = ['-nosound', '-warp', '1', '1', '-nomonsters'];
    const o = await t.open(env, '?test=1&persist=0&audio=dummy&nolock=1&iwad=/doom1.wad&args=' + encodeURIComponent(JSON.stringify(args)), undefined, () => {
      // Count the F11 key events that get past the page's own handler (on window, capturing): SDL listens after it.
      window.f11Seen = 0;
      window.addEventListener('DOMContentLoaded', () => {
        document.addEventListener('keydown', (e) => { if (e.code === 'F11') window.f11Seen++; }, true);
      });
    });
    const { page, errors } = o;
    await t.waitState(page, ['ready', 'nodata', 'error']);
    if ((await page.evaluate(() => window.dlState)) === 'ready') { await page.click('#start'); }
    await t.waitState(page, 'running');
    await page.waitForTimeout(4000);

    const state = () => page.evaluate(() => {
      const c = document.getElementById('canvas');
      const r = c.getBoundingClientRect();
      const help = document.getElementById('help');
      return {
        fs: document.fullscreenElement ? document.fullscreenElement.id : null,
        w: r.width, h: r.height, winW: window.innerWidth, winH: window.innerHeight,
        btn: !!document.getElementById('fullscreen') && !document.getElementById('fullscreen').hidden, helpShown: !!(help.offsetParent && !document.fullscreenElement),
        f11: window.f11Seen, dlState: window.dlState,
      };
    });

    const s0 = await state();
    t.check(s0.btn, 'while the game runs the page offers a "Full screen" button');
    t.check(s0.fs === null, '... and the game is not in full screen yet');

    await page.keyboard.press('F11');
    await page.waitForTimeout(1200);
    const s1 = await state();
    t.check(s1.fs === 'stage', `F11 puts the game alone on the screen (full screen element: ${s1.fs})`);
    t.check(Math.abs(s1.w / s1.h - 4 / 3) < 0.02, `... the picture is 4:3 (${s1.w} x ${s1.h})`);
    t.check(s1.w >= s1.winW - 2 || s1.h >= s1.winH - 2, `... and fills the screen in one direction (${s1.w} x ${s1.h} of ${s1.winW} x ${s1.winH})`);
    t.check(s1.f11 === 0, `... F11 does not reach the game (${s1.f11} F11 events got past the page)`);
    t.check(s1.dlState === 'running', '... the game still runs');

    await page.keyboard.press('F11');
    await page.waitForTimeout(1200);
    const s2 = await state();
    t.check(s2.fs === null, `F11 again leaves full screen (${s2.fs})`);
    t.check(s2.w < s1.w || s2.h < s1.h, `... and the picture is the page's size again (${s2.w} x ${s2.h})`);

    if (s0.btn) { await page.click('#fullscreen'); } else { await page.evaluate(() => document.getElementById('stage').requestFullscreen()); }
    await page.waitForTimeout(1200);
    const s3 = await state();
    t.check(s3.fs === 'stage', `the button does the same (${s3.fs})`);
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForTimeout(800);
    const s4 = await state();
    t.check(s4.fs === null && s4.dlState === 'running', `leaving full screen the browser's way (Escape) leaves the game running (${s4.fs}, ${s4.dlState})`);
    t.check(errors.length === 0, 'no uncaught page error', errors.join(' | '));
    await o.context.close();
  } finally {
    await t.stop(env);
  }
  return t.summary('fullscreen');
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

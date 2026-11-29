#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The game starts whatever the size of the visitor's screen (bugs.md L84).
//
//   node tests/web/screen-size.js
//   WASM_DIR=build/wasm-old/bin node tests/web/screen-size.js   # a build without the fix: the large screens fail
//
// In the browser SDL's one display mode is the screen's size in CSS pixels (emscripten_get_screen_size).
// Doom Legacy took only modes up to MAXVIDWIDTH x MAXVIDHEIGHT (1600 x 1200), so on a 1080p or larger
// screen it found no mode and stopped: "FullGraphics: setup drawmode failed, cannot use native window".
// The other browser tests use a small screen and never saw it. For each screen size, the page is
// started with the default video arguments and must, 12 s later, still be running and showing a
// picture, with no error.

const t = require('./lib.js');

const SCREENS = [[1280, 720], [1600, 1200], [1920, 1080], [2560, 1440], [3840, 2160], [1080, 1920]];

async function main() {
  const env = await t.start();
  try {
    const query = '?test=1&persist=0&home=/work&audio=dummy&iwad=/freedoom1.wad&args=' + encodeURIComponent(JSON.stringify(['-nosound']));
    for (const [w, h] of SCREENS) {
      const o = await t.open(env, query, { screen: { width: w, height: h } });
      await t.waitState(o.page, ['ready', 'nodata', 'error']);
      if ((await o.page.evaluate(() => window.dlState)) === 'ready') { await o.page.click('#start'); }
      await o.page.waitForTimeout(12000);
      const r = await o.page.evaluate(() => ({ state: window.dlState, screen: screen.width + 'x' + screen.height,
        status: document.getElementById('status').textContent }));
      const stats = r.state === 'running' ? await t.canvasStats(o.page) : { colors: 0 };
      t.check(r.screen === `${w}x${h}`, `a ${w} x ${h} screen is what the page sees (${r.screen})`);
      t.check(r.state === 'running', `... the game is running 12 s after the start (state ${r.state})`, r.status.replace(/\n/g, ' / '));
      t.check(t.notBlank(stats), `... and shows a picture (${stats.colors} colours)`);
      t.check(o.errors.length === 0, '... no uncaught page error', o.errors.join(' | '));
      await o.context.close();
    }
  } finally {
    await t.stop(env);
  }
  return t.summary('screen-size');
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

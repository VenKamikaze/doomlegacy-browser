#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Escape in full screen is the game's menu key (bugs.md L160). Real key presses (xdotool) in a real Chromium window on a
// virtual screen, because a key that Playwright sends goes past the browser's own handling of Escape.
//
//   node tests/web/fullscreen-esc.js                          # needs Xvfb (xvfb-run), openbox and xdotool
//   WASM_DIR=build/wasm-old/bin node tests/web/fullscreen-esc.js   # the page before the change: it fails
//
//  lock      with the Keyboard Lock API: Escape opens and closes the menu, full screen stays; F11 leaves it
//  no lock   a browser without it (Firefox, Safari, a page over plain http): Escape leaves full screen, the game gets the key all
//            the same, once, and the next key brings full screen back; after F11 it stays off
'use strict';
const { spawnSync, execFileSync, spawn } = require('child_process');
const { chromium } = require('playwright');
const t = require('./lib.js');

if (!process.env.DL_ESC_SCREEN) {
  for (const p of ['xvfb-run', 'xdotool', 'openbox']) {
    if (spawnSync('which', [p]).status !== 0) { console.error(`${p} is not installed (Debian: xvfb xdotool openbox; Arch: xorg-server-xvfb xdotool openbox)`); process.exit(2); }
  }
  const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x900x24', process.execPath, __filename], { stdio: 'inherit', env: Object.assign({}, process.env, { DL_ESC_SCREEN: '1' }) });
  process.exit(r.status === null ? 2 : r.status);
}

const x = (...a) => execFileSync('xdotool', a);

async function one(env, browser, lock) {
  const label = lock ? 'lock' : 'no lock';
  const page = await (await browser.newContext({ viewport: null })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (!lock) { await page.addInitScript(() => { Object.defineProperty(navigator, 'keyboard', { value: undefined }); }); }
  await page.goto(env.base + '?test=1&persist=0&audio=dummy&iwad=/doom1.wad&args=' + encodeURIComponent(JSON.stringify(['-nosound', '-warp', '1', '1'])));
  await t.waitState(page, 'ready');
  await page.click('#start');
  await t.waitState(page, 'running');
  await page.waitForTimeout(3000);
  await page.evaluate(() => { window.escs = 0; window.addEventListener('keydown', (e) => { if (e.code === 'Escape') { window.escs++; } }); });
  await page.bringToFront();
  // full: full screen; mouse: the game has the mouse, which it takes in a level and gives back in a menu; escs: Escapes the game got
  const press = async (key) => {
    x('key', key);
    await page.waitForTimeout(1000);
    return page.evaluate(() => ({ full: !!document.fullscreenElement, mouse: !!document.pointerLockElement, escs: window.escs, state: window.dlState }));
  };
  const say = (s) => JSON.stringify(s);
  let s = await press('F11');
  t.check(s.full, `${label}: F11 puts the game in full screen`, say(s));
  x('mousemove', '500', '400', 'click', '1');
  s = await press('Shift_L');
  t.check(s.mouse && s.escs === 0, `${label}: a level plays, the game has the mouse`, say(s));
  s = await press('Escape');
  t.check(s.escs === 1 && !s.mouse, `${label}: Escape opens the menu (the game got it once and gave the mouse back)`, say(s));
  t.check(s.full === lock, lock ? `${label}: ... and full screen stays` : `${label}: ... the browser has left full screen`, say(s));
  s = await press('Down');
  t.check(s.full && !s.mouse, lock ? `${label}: Down in the menu: still in full screen` : `${label}: the next key, Down in the menu, brings full screen back`, say(s));
  s = await press('Escape');
  t.check(s.escs === 2 && s.full === lock, `${label}: Escape again reaches the game once${lock ? ', full screen stays' : ''}`, say(s));
  if (!lock) { s = await press('Shift_L'); t.check(s.full, `${label}: and full screen comes back`, say(s)); }
  s = await press('F11');
  t.check(!s.full, `${label}: F11 leaves full screen`, say(s));
  const escs = s.escs;
  s = await press('Down');
  t.check(!s.full && s.escs === escs && s.state === 'running', `${label}: ... for good, without an Escape for the game`, say(s));
  t.check(errors.length === 0, `${label}: no page error`, errors.join(' | '));
  await page.context().close();
}

async function main() {
  const wm = spawn('openbox', [], { stdio: 'ignore' });
  const env = await t.start();
  const browser = await chromium.launch({ headless: false, args: ['--window-size=1000,800'] });
  try {
    await one(env, browser, true);
    await one(env, browser, false);
  } finally {
    await browser.close();
    await t.stop(env);
    wm.kill();
  }
  return t.summary('fullscreen-esc');
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

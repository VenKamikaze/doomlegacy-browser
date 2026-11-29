#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Sound effects play at their own speed whatever rate the browser's audio runs at (bugs.md L110).
//
//   node tests/web/sound-rate.js
//   WASM_DIR=build/wasm-old/bin node tests/web/sound-rate.js   # a build without the fix: 44100 and 48000 fail
//
// SDL_mixer may open the device at the browser's own rate (an AudioContext runs at 44100 or 48000 Hz on most
// machines); the game built its step table for 22050 Hz and never rebuilt it, so every effect played about
// twice as fast and high. For each rate the page's AudioContext is made with that sampleRate, a level with
// no monsters and no music is started, and the menu is opened. That plays Doom Legacy's own MENUOP (from
// legacy.wad, not DOOM1.WAD's DSSWTCHN): the time from the first to the last audible sample the game writes
// to the output must be the audible part of that lump (its samples more than 2 of 128 from silence, at the
// rate in its header; 0.299 s) within 15%.

const fs = require('fs');
const path = require('path');
const t = require('./lib.js');

const RATES = [22050, 44100, 48000];
const EXPECTED = audibleSeconds(path.join(t.BUILD, 'legacy.wad'), 'MENUOP');

// The audible part of a Doom sound lump (format 3: u16 3, u16 rate, u32 count, 8-bit unsigned samples):
// from its first to its last sample more than 2 away from 128, in seconds.
function audibleSeconds(wadfile, lump) {
  const w = fs.readFileSync(wadfile);
  const n = w.readUInt32LE(4), dir = w.readUInt32LE(8);
  for (let i = 0; i < n; i++) {
    const e = dir + 16 * i;
    if (w.toString('latin1', e + 8, e + 16).replace(/\0+$/, '') !== lump) continue;
    const pos = w.readUInt32LE(e), size = w.readUInt32LE(e + 4);
    const rate = w.readUInt16LE(pos + 2);
    let first = -1, last = -1;
    for (let k = 8; k < size; k++) { if (Math.abs(w[pos + k] - 128) > 2) { if (first < 0) first = k; last = k; } }
    return (last - first) / rate;
  }
  throw new Error(lump + ' not in ' + wadfile);
}
const ARGS = ['-nomusic', '-warp', '1', '1', '-nomonsters', '-skill', '3'];   // a quiet level, no music

async function main() {
  const env = await t.start();
  try {
    for (const rate of RATES) {
      const context = await env.browser.newContext({ viewport: { width: 1000, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(INIT, rate);
      await page.goto(env.base + '?test=1&persist=0&nolock=1&iwad=/doom1.wad&args=' + encodeURIComponent(JSON.stringify(ARGS)));
      await t.waitState(page, ['ready', 'nodata', 'error']);
      if ((await page.evaluate(() => window.dlState)) === 'ready') { await page.click('#start'); }
      await t.waitState(page, 'running');
      await page.waitForTimeout(6000);                       // the level is up and quiet
      const before = await page.evaluate(() => ({ frames: window.audioFrames, n: window.audioLog.length, rate: window.audioRate }));
      await t.tap(page, 'Escape', 120);                      // the menu opens: MENUOP
      await page.waitForTimeout(2500);
      const log = await page.evaluate((n) => window.audioLog.slice(n), before.n);
      const ctxRate = before.rate;
      t.check(ctxRate === rate, `the page's AudioContext runs at ${rate} Hz (${ctxRate})`);
      let seconds = 0;
      if (log.length) {
        const start = log[0][0] + log[0][1];
        const end = log[log.length - 1][0] + log[log.length - 1][2];
        seconds = (end - start) / ctxRate;
      }
      t.check(seconds > EXPECTED * 0.85 && seconds < EXPECTED * 1.15,
        `... the menu's sound lasts ${seconds.toFixed(3)} s at the output (MENUOP's audible part is ${EXPECTED.toFixed(3)} s; ${log.length} audible buffers)`);
      t.check(errors.length === 0, '... no uncaught page error', errors.join(' | '));
      await context.close();
    }
  } finally {
    await t.stop(env);
  }
  return t.summary('sound-rate');
}

// Every AudioContext the page makes runs at rate r; for each output buffer SDL fills that has an audible
// sample (above 0.003 of full scale), [the buffer's first frame, its first audible frame, its last] is recorded.
function INIT(r) {
  window.audioLog = []; window.audioFrames = 0; window.audioRate = 0;
  const RealAC = window.AudioContext;
  window.AudioContext = function (opts) { const c = new RealAC(Object.assign({}, opts || {}, { sampleRate: r })); window.audioRate = c.sampleRate; return c; };
  window.AudioContext.prototype = RealAC.prototype;
  const real = RealAC.prototype.createScriptProcessor;
  RealAC.prototype.createScriptProcessor = function () {
    const node = real.apply(this, arguments);
    let handler = null;
    const nativeSet = Object.getOwnPropertyDescriptor(ScriptProcessorNode.prototype, 'onaudioprocess').set;
    Object.defineProperty(node, 'onaudioprocess', {
      get() { return handler; },
      set(h) {
        handler = h;
        nativeSet.call(node, function (e) {
          const res = h ? h.call(this, e) : undefined;
          const n = e.outputBuffer.length;
          let first = -1, last = -1;
          for (let ch = 0; ch < e.outputBuffer.numberOfChannels; ch++) {
            const d = e.outputBuffer.getChannelData(ch);
            for (let i = 0; i < n; i++) {
              if (Math.abs(d[i]) > 0.003) { if (first < 0 || i < first) first = i; if (i > last) last = i; }
            }
          }
          if (first >= 0) window.audioLog.push([window.audioFrames, first, last]);
          window.audioFrames += n;
          return res;
        });
      },
    });
    return node;
  };
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

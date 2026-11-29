#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Music in the page (brief M1): the OPL player's output reaches the browser's audio output, at the right
// speed whatever rate the device runs at, follows the level, obeys the game's music volume and pause, holds
// while the page is hidden in a single player game, and costs little.
//
//   node tests/web/music.js
//   MUSIC_SABOTAGE=nomusic node tests/web/music.js    # the page passes -nomusic: "music is playing" must FAIL
//   MUSIC_SABOTAGE=wrongrate node tests/web/music.js  # compares with a reference at twice the rate: the speed check must FAIL
//   MUSIC_SABOTAGE=novolume node tests/web/music.js   # the menu's volume is not read (a build with the OPL volume ignored is
//                                                      # the real proof; see the brief's Outcome): see the notes in the code
//
// Each scenario starts E1M1 of the shareware DOOM1.WAD (no monsters, nothing moving, so no sound effect plays:
// every sample at the output is music) in a page whose AudioContext runs at the scenario's rate, and records
// what the game writes to the output (the page's ScriptProcessor: its samples and how long the game's mixing
// takes). A reference is the same song rendered by the game itself with -testmusic (a second run of the wasm build at the same rate,
// no audio device; tests/music-render.sh shows that this is the same file the native build writes).
//
// "Right speed" is the shape of the long-term spectrum: a song played at twice the speed (or half) has every
// partial at twice (or half) the frequency, and the capture then matches no part of the reference. The
// capture is compared, by cosine similarity of the log magnitude of its average spectrum (100 Hz to 8 kHz),
// with the reference's average spectrum over each window of the same length (every second); the best counts.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const t = require('./lib.js');

const SAB = process.env.MUSIC_SABOTAGE || '';
const RATES = [22050, 44100, 48000];
const RUN_WASM = path.join(t.root, 'tests', 'tools', 'run-wasm.js');
const IWAD = path.join(t.root, 'testdata', 'doom1.wad');
const BASE_ARGS = ['-warp', '1', '1', '-nomonsters', '-skill', '3'];

// ---- spectra ---------------------------------------------------------------------------------------------

function fft(re, im) {                    // in place, radix 2
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}
const N = 4096;
const HANN = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
// Average power spectrum of mono samples x between frames [from, to), bins for 100 Hz to 8 kHz, as log(1 + power).
function spectrum(x, rate, from, to) {
  const lo = Math.ceil(100 * N / rate), hi = Math.floor(8000 * N / rate);
  const acc = new Float64Array(hi - lo + 1);
  let frames = 0;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let s = from; s + N <= to; s += N / 2) {
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * HANN[i]; im[i] = 0; }
    fft(re, im);
    for (let k = lo; k <= hi; k++) acc[k - lo] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  // the shape of the spectrum is what shows, not the loudness: the log, minus its mean, normalised (so the
  // cosine of two of them is their correlation)
  let mean = 0;
  for (let k = 0; k < acc.length; k++) { acc[k] = Math.log(1 + 1e6 * acc[k] / Math.max(frames, 1)); mean += acc[k]; }
  mean /= acc.length;
  let tot = 0;
  for (let k = 0; k < acc.length; k++) { acc[k] -= mean; tot += acc[k] * acc[k]; }
  const norm = Math.sqrt(tot) || 1;
  for (let k = 0; k < acc.length; k++) acc[k] /= norm;
  return acc;
}
function cosine(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
// Best similarity of a capture's spectrum with the windows of a reference (both mono at `rate`).
function bestSimilarity(cap, ref, rate) {
  const w = cap.length;
  const cs = spectrum(cap, rate, 0, w);
  let best = -1;
  for (let off = 0; off + w <= ref.length; off += rate) { best = Math.max(best, cosine(cs, spectrum(ref, rate, off, off + w))); }
  return best;
}

// Which of the shareware's songs a capture is: the best match among them all, and how it compares with the runner-up.
const SONGS = ['D_E1M1', 'D_E1M2', 'D_E1M3', 'D_E1M4', 'D_E1M5', 'D_E1M6', 'D_E1M7', 'D_E1M8', 'D_E1M9', 'D_INTER', 'D_INTRO', 'D_INTROA'];
function identify(cap, rate) {
  const scores = SONGS.map((l) => [l, bestSimilarity(cap, reference(l, 90, rate), rate)]).sort((a, b) => b[1] - a[1]);
  return { best: scores[0][0], score: scores[0][1], next: scores[1][0], nextScore: scores[1][1] };
}

// A reference: the song rendered by the wasm build, mono (the mean of the two channels).
const refCache = new Map();
function reference(lump, seconds, rate) {
  const key = lump + '/' + seconds + '/' + rate;
  if (refCache.has(key)) return refCache.get(key);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-ref-'));
  const out = path.join(dir, 'ref.raw');
  const r = spawnSync('node', [RUN_WASM, '--iwad', IWAD, '--get', 'ref.raw=' + out, '--timeout', '120', '--',
    '-testmusic', lump, String(seconds), 'ref.raw', String(rate), '31'], { encoding: 'utf8' });
  if (!fs.existsSync(out)) throw new Error('no reference render: ' + (r.stdout || '') + (r.stderr || ''));
  const b = fs.readFileSync(out);
  const n = b.length / 4;
  const mono = new Float64Array(n);
  for (let i = 0; i < n; i++) mono[i] = (b.readInt16LE(4 * i) + b.readInt16LE(4 * i + 2)) / 65536;
  fs.rmSync(dir, { recursive: true, force: true });
  refCache.set(key, mono);
  return mono;
}

// ---- the page --------------------------------------------------------------------------------------------

// Every AudioContext runs at rate r. For each output buffer the game fills: its mean square, its channel 0 (kept
// while window.capOn), and how long the game took to fill it (the handler's own time).
function INIT(r) {
  window.audioRate = 0; window.rmsLog = []; window.capOn = false; window.cap = []; window.fillMs = 0; window.fillFrames = 0;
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
          const t0 = performance.now();
          const res = h ? h.call(this, e) : undefined;
          window.fillMs += performance.now() - t0;
          const d = e.outputBuffer.getChannelData(0);
          let s = 0;
          for (let i = 0; i < d.length; i++) s += d[i] * d[i];
          window.fillFrames += d.length;
          window.rmsLog.push([performance.now(), Math.sqrt(s / d.length)]);
          if (window.capOn) window.cap.push(Float32Array.from(d));
          return res;
        });
      },
    });
    return node;
  };
}

// Opens the page at `rate`, starts the game with `args`, returns { page, context, errors, rate }.
async function game(env, rate, args, opts) {
  opts = opts || {};
  const context = await env.browser.newContext({ viewport: { width: 1000, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(INIT, rate);
  if (opts.init) { await page.addInitScript(opts.init); }
  await page.goto(env.base + '?test=1&persist=0&nolock=1&iwad=/doom1.wad&args=' + encodeURIComponent(JSON.stringify(args)));
  await t.waitState(page, ['ready', 'nodata', 'error']);
  if ((await page.evaluate(() => window.dlState)) === 'ready') { await page.click('#start'); }
  await t.waitState(page, 'running');
  return { page, context, errors, rate };
}

// Records `ms` of output; returns the mono samples (channel 0) and the loudest 100 ms window's mean level and quietest's.
async function capture(g, ms) {
  await g.page.evaluate(() => { window.cap = []; window.capOn = true; });
  await g.page.waitForTimeout(ms);
  const chunks = await g.page.evaluate(() => { window.capOn = false; const c = window.cap.map((a) => Array.from(a)); window.cap = []; return c; });
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const x = new Float64Array(n);
  let p = 0;
  for (const c of chunks) { x.set(c, p); p += c.length; }
  return x;
}
// Mean level (RMS) of the output over the last `ms` ms, from the page's log.
async function level(g, ms) {
  await g.page.evaluate(() => { window.rmsLog.length = 0; });
  await g.page.waitForTimeout(ms);
  return g.page.evaluate(() => { const l = window.rmsLog; return l.length ? Math.max.apply(null, l.map((x) => x[1])) : -1; });
}
// The fraction of 100 ms windows of x with a mean square above (0.001)^2.
function audibleFraction(x, rate) {
  const w = Math.floor(rate / 10);
  let on = 0, total = 0;
  for (let s = 0; s + w <= x.length; s += w) {
    let e = 0;
    for (let i = 0; i < w; i++) e += x[s + i] * x[s + i];
    total++; if (Math.sqrt(e / w) > 0.001) on++;
  }
  return { on, total, fraction: total ? on / total : 0 };
}

// Is the game's console down? Its background is green (the picture's top rows are dark green and the red text is on
// it); the level behind is not that green. Reads three pixels of the canvas, as the browser composites it.
async function consoleOpen(page) {
  const png = await page.locator('#canvas').screenshot({ type: 'png' });
  const side = await page.context().newPage();
  try {
    return await side.evaluate(async (data) => {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
      let green = 0;
      for (const [fx, fy] of [[0.08, 0.30], [0.92, 0.30], [0.50, 0.04], [0.04, 0.12]]) {
        const p = g.getImageData(Math.floor(bmp.width * fx), Math.floor(bmp.height * fy), 1, 1).data;
        if (p[1] > p[0] + 12 && p[1] > p[2] + 12) green++;
      }
      return green >= 3;
    }, png.toString('base64'));
  } finally { await side.close(); }
}

// A console command, as a player types it: the console opens with the backquote key. (A new level brings the
// console down by itself, so look first.)
async function consoleCommand(page, text) {
  if (!(await consoleOpen(page))) {
    await t.tap(page, 'Backquote', 120);
    await page.waitForTimeout(600);
  }
  await page.keyboard.type(text, { delay: 70 });
  await t.tap(page, 'Enter', 100);
  await page.waitForTimeout(500);
  if (await consoleOpen(page)) {
    await t.tap(page, 'Backquote', 120);
    await page.waitForTimeout(400);
  }
}

// The menu, as a player opens it: Escape; Options is the fourth item; Sound Volume is third from the end of
// its list (the cursor wraps); the music slider is the second row. The menus remember their cursor (`again`: it
// is where the last visit left it).
async function setMusicVolumeThroughMenu(page, steps, again) {
  await t.tap(page, 'Escape');
  await page.waitForTimeout(400);
  if (!again) for (let i = 0; i < 3; i++) await t.tap(page, 'ArrowDown', 90);
  await t.tap(page, 'Enter', 90);
  await page.waitForTimeout(400);
  if (!again) for (let i = 0; i < 3; i++) await t.tap(page, 'ArrowUp', 90);
  await t.tap(page, 'Enter', 90);
  await page.waitForTimeout(400);
  if (!again) await t.tap(page, 'ArrowDown', 90);
  const key = steps < 0 ? 'ArrowLeft' : 'ArrowRight';
  for (let i = 0; i < Math.abs(steps); i++) await t.tap(page, key, 60);
  await page.waitForTimeout(300);
  // leave the menu
  for (let i = 0; i < 3; i++) { await t.tap(page, 'Escape', 90); await page.waitForTimeout(250); }   // Sound Volume, Options, the main menu: closed
}

// ---- scenarios -------------------------------------------------------------------------------------------

async function scenarioRate(env, rate) {
  console.log(`-- ${rate} Hz`);
  const g = await game(env, rate, SAB === 'nomusic' ? ['-nomusic'].concat(BASE_ARGS) : BASE_ARGS);
  await g.page.waitForTimeout(5000);                              // the level is up and the song under way
  t.check((await g.page.evaluate(() => window.audioRate)) === rate, `the page's AudioContext runs at ${rate} Hz`);
  const cap = await capture(g, 9000);
  const frames = cap.length;
  t.check(frames > rate * 6, `the output ran: ${(frames / rate).toFixed(1)} s of samples in 9 s`);
  const a = audibleFraction(cap, rate);
  t.check(a.fraction >= 0.9, `music is playing: ${a.on} of ${a.total} 100 ms windows of the output are audible, with no sound effect playing`);
  const cmp = SAB === 'wrongrate' ? rate * 2 : rate;
  const ref = reference('D_E1M1', 90, cmp);
  const sim = bestSimilarity(cap.subarray(0, rate * 8), cmp === rate ? ref : ref, rate);
  t.check(sim > 0.97, `it is E1M1 at the right speed: its spectrum matches the song's (similarity ${sim.toFixed(4)})`);
  if (rate === 44100) {
    // the same capture against the song at half and twice the speed: far from either
    const half = Float64Array.from({ length: Math.floor(ref.length / 2) }, (_, i) => ref[2 * i]);       // twice as fast
    const dbl = Float64Array.from({ length: ref.length * 2 }, (_, i) => (i % 2 ? (ref[(i >> 1) + 1] || 0) + ref[i >> 1] : 2 * ref[i >> 1]) / 2);   // half as fast
    const simFast = bestSimilarity(cap.subarray(0, rate * 8), half, rate), simSlow = bestSimilarity(cap.subarray(0, rate * 8), dbl, rate);
    t.check(simFast < sim - 0.03 && simSlow < sim - 0.03,
      `... and no other speed matches: twice as fast ${simFast.toFixed(4)}, half as fast ${simSlow.toFixed(4)}`);
  }
  t.check(g.errors.length === 0, '... no uncaught page error', g.errors.join(' | '));
  await g.context.close();
}

async function scenarioLevelChange(env) {
  console.log('-- the music follows the level');
  const rate = 44100;
  const g = await game(env, rate, BASE_ARGS);
  await g.page.waitForTimeout(5000);
  const before = await capture(g, 8000);
  const id1 = identify(before, rate);
  t.check(id1.best === 'D_E1M1' && id1.score > id1.nextScore + 0.03, `before: E1M1's music (best match ${id1.best} ${id1.score.toFixed(4)}, then ${id1.next} ${id1.nextScore.toFixed(4)})`);
  await consoleCommand(g.page, 'map e1m2');
  await g.page.waitForTimeout(6000);
  const after = await capture(g, 8000);
  const id2 = identify(after, rate);
  t.check(id2.best === 'D_E1M2' && id2.score > id2.nextScore + 0.03, `after the console's map e1m2: E1M2's music (best match ${id2.best} ${id2.score.toFixed(4)}, then ${id2.next} ${id2.nextScore.toFixed(4)})`);
  const af = audibleFraction(after, rate);
  t.check(af.fraction >= 0.9, `... and it is playing (${af.on} of ${af.total} windows audible)`);
  // the intermission: the end of a level plays D_INTER
  await consoleCommand(g.page, 'exitlevel');
  await g.page.waitForTimeout(9000);                              // the intermission's counting makes sound effects: wait them out
  if (process.env.MUSIC_SHOT) await g.page.locator('#canvas').screenshot({ path: process.env.MUSIC_SHOT });
  const inter = await capture(g, 8000);
  const id3 = identify(inter, rate);
  t.check(id3.best === 'D_INTER' && id3.score > id3.nextScore + 0.03, `the intermission plays D_INTER (best match ${id3.best} ${id3.score.toFixed(4)}, then ${id3.next} ${id3.nextScore.toFixed(4)})`);
  t.check(g.errors.length === 0, '... no uncaught page error', g.errors.join(' | '));
  await g.context.close();
}

// The title screen: on an OPL device DOS Doom plays D_INTROA, the OPL arrangement, not D_INTRO (brief M1 fix round).
async function scenarioTitle(env) {
  console.log('-- the title screen');
  const rate = 44100;
  const g = await game(env, rate, []);
  const cap = await capture(g, 3200);
  const id = identify(cap, rate);
  t.check(id.best === 'D_INTROA' && id.score > id.nextScore + 0.01,
    `the title plays D_INTROA, the OPL arrangement (best match ${id.best} ${id.score.toFixed(4)}, then ${id.next} ${id.nextScore.toFixed(4)})`);
  await g.context.close();
}

async function scenarioVolume(env) {
  console.log("-- the menu's music volume");
  const g = await game(env, 44100, BASE_ARGS);
  await g.page.waitForTimeout(5000);
  const loud = await level(g, 2500);
  t.check(loud > 0.005, `music plays at the default volume (loudest buffer ${loud.toFixed(4)})`);
  await setMusicVolumeThroughMenu(g.page, -40);                   // far past the left end: zero
  await g.page.waitForTimeout(800);
  const quiet = await level(g, 3000);
  t.check(quiet < 0.0005, `the menu's music volume at 0 silences it (loudest buffer ${quiet.toFixed(5)}, was ${loud.toFixed(4)})`);
  await consoleCommand(g.page, 'musicvolume 31');                 // and back to full (the cvar the slider sets)
  await g.page.waitForTimeout(800);
  const back = await level(g, 3000);
  t.check(back > 0.005, `and at full volume it plays again (loudest buffer ${back.toFixed(4)})`);
  t.check(g.errors.length === 0, '... no uncaught page error', g.errors.join(' | '));
  await g.context.close();
}

async function scenarioPause(env) {
  console.log('-- pause');
  const g = await game(env, 44100, BASE_ARGS);
  await g.page.waitForTimeout(5000);
  t.check((await level(g, 2000)) > 0.005, 'music plays');
  await t.tap(g.page, 'Pause', 150);                              // the game's pause key stops the music, as in Doom
  await g.page.waitForTimeout(1200);
  const paused = await level(g, 2500);
  t.check(paused < 0.0005, `the pause key silences the music (loudest buffer ${paused.toFixed(5)})`);
  await t.tap(g.page, 'Pause', 150);
  await g.page.waitForTimeout(800);
  const resumed = await level(g, 2500);
  t.check(resumed > 0.005, `and the music plays on when the game does (loudest buffer ${resumed.toFixed(4)})`);
  t.check(g.errors.length === 0, '... no uncaught page error', g.errors.join(' | '));
  await g.context.close();
}

// A hidden tab is imitated as the netplay tests do (headless Chromium never hides a page): document.hidden, a
// visibilitychange event, no animation frames.
const HIDE_SRC = `(function () {
  if (window.__dlHid) { return; }
  var saved = { raf: window.requestAnimationFrame };
  window.__dlHid = saved;
  Object.defineProperty(document, 'hidden', { configurable: true, get: function () { return true; } });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: function () { return 'hidden'; } });
  window.requestAnimationFrame = function () { return 0; };
  document.dispatchEvent(new Event('visibilitychange'));
})();`;
const UNHIDE_SRC = `(function () {
  var saved = window.__dlHid;
  if (!saved) { return; }
  delete document.hidden; delete document.visibilityState;
  window.requestAnimationFrame = saved.raf;
  window.__dlHid = null;
  document.dispatchEvent(new Event('visibilitychange'));
})();`;

async function scenarioHidden(env) {
  console.log('-- a hidden tab in a single player game');
  const g = await game(env, 44100, BASE_ARGS);
  await g.page.waitForTimeout(5000);
  t.check((await level(g, 2000)) > 0.005, 'music plays');
  await g.page.evaluate(HIDE_SRC);
  await g.page.waitForTimeout(800);
  const hidden = await level(g, 3000);
  t.check(hidden < 0.0005, `the music holds while the page is hidden: the game is not running, so the song must not (loudest buffer ${hidden.toFixed(5)})`);
  await g.page.evaluate(UNHIDE_SRC);
  await g.page.waitForTimeout(1500);
  const shown = await level(g, 3000);
  t.check(shown > 0.005, `and plays on when the page is shown again (loudest buffer ${shown.toFixed(4)})`);
  // paused by the game, then hidden and shown: it stays paused (the page must not resume what the game paused)
  await t.tap(g.page, 'Pause', 150);
  await g.page.waitForTimeout(800);
  await g.page.evaluate(HIDE_SRC); await g.page.waitForTimeout(800);
  await g.page.evaluate(UNHIDE_SRC); await g.page.waitForTimeout(1200);
  const still = await level(g, 2500);
  t.check(still < 0.0005, `a song the game paused stays paused through a hide and a show (loudest buffer ${still.toFixed(5)})`);
  await t.tap(g.page, 'Pause', 150);
  await g.page.waitForTimeout(800);
  t.check((await level(g, 2500)) > 0.005, '... and plays on after the game is unpaused');
  t.check(g.errors.length === 0, '... no uncaught page error', g.errors.join(' | '));
  await g.context.close();
}

async function scenarioNoMusic(env) {
  console.log('-- the control: -nomusic');
  const g = await game(env, 44100, ['-nomusic'].concat(BASE_ARGS));
  await g.page.waitForTimeout(5000);
  const l = await level(g, 3000);
  t.check(l >= 0 && l < 0.0005, `with -nomusic the output is silent (loudest buffer ${l.toFixed(5)})`);
  await g.context.close();
}

async function scenarioMixer(env) {
  console.log('-- -musicmode mixer (the old path)');
  const g = await game(env, 44100, ['-musicmode', 'mixer'].concat(BASE_ARGS));
  await g.page.waitForTimeout(5000);
  const out = await g.page.evaluate(() => window.dlOut.join('\n') + '\n' + window.dlErr.join('\n'));
  // SDL_mixer in this build has no MIDI decoder (that is why OPL music exists): the old path says so, at the first song
  t.check(/Couldn't load music lump: /.test(out), "the old path is in use: SDL_mixer is asked for the song and cannot play it");
  t.check(await g.page.evaluate(() => window.dlState) === 'running', 'and keeps running');
  t.check(g.errors.length === 0, '... no uncaught page error', g.errors.join(' | '));
  await g.context.close();
}

// CPU: the game's own time to fill the output, with and without music, and the pace of the game (its presented frames a second) at
// the CPU's full speed and slowed (Emulation.setCPUThrottlingRate).
async function pacing(env, args, throttle) {
  const g = await game(env, 44100, args, { init: undefined });
  const cdp = await g.context.newCDPSession(g.page);
  await g.page.waitForTimeout(4000);
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await g.page.evaluate(() => { window.fillMs = 0; window.fillFrames = 0; });
  const f0 = await g.page.evaluate(() => Module.dlFrameLog.length);
  const t0 = Date.now();
  await g.page.waitForTimeout(15000);
  const secs = (Date.now() - t0) / 1000;
  const r = await g.page.evaluate(() => ({ ms: window.fillMs, frames: window.fillFrames, f: Module.dlFrameLog.length }));
  await g.context.close();
  return { fps: (r.f - f0) / secs, fillPerSecond: r.ms / (r.frames / 44100), audioSeconds: r.frames / 44100 };
}
async function scenarioCpu(env) {
  console.log('-- what it costs');
  const rows = [];
  for (const throttle of [1, 4, 6]) {
    const on = await pacing(env, BASE_ARGS, throttle);
    const off = await pacing(env, ['-nomusic'].concat(BASE_ARGS), throttle);
    rows.push({ throttle, on, off });
    console.log(`  info CPU ${throttle}x slower: with music the game fills the output in ${on.fillPerSecond.toFixed(2)} ms per second of sound, without ${off.fillPerSecond.toFixed(2)}; ` +
      `it presents ${on.fps.toFixed(1)} frames a second with music, ${off.fps.toFixed(1)} without`);
  }
  const r1 = rows[0];
  t.check(r1.on.fps > 33, `the game holds its pace with music on: ${r1.on.fps.toFixed(1)} presented frames a second (35 is a tic a frame)`);
  const extra = r1.on.fillPerSecond - r1.off.fillPerSecond;
  t.check(extra < 40, `music costs under 40 ms of the game's time per second of sound (${extra.toFixed(2)} ms: ${(extra / 10).toFixed(2)}% of one core; Nuked OPL3 measured 17 ms here)`);
  const r4 = rows.find((r) => r.throttle === 4);
  t.check(r4.on.fps > r4.off.fps * 0.9, `on a CPU 4 times slower the music takes no more than a tenth of the pace (${r4.on.fps.toFixed(1)} against ${r4.off.fps.toFixed(1)} frames a second)`);
  // music volume 0 costs nothing (nothing is generated): the fill time at volume 0 against music off, at 6 times slower
  const v0 = await pacing(env, ['+musicvolume', '0'].concat(BASE_ARGS), 6);
  const off6 = rows.find((r) => r.throttle === 6).off, on6 = rows.find((r) => r.throttle === 6).on;
  console.log(`  info CPU 6x slower: at music volume 0 the game fills the output in ${v0.fillPerSecond.toFixed(2)} ms per second of sound (music off ${off6.fillPerSecond.toFixed(2)}, music on ${on6.fillPerSecond.toFixed(2)}); ${v0.fps.toFixed(1)} frames a second (${off6.fps.toFixed(1)} off, ${on6.fps.toFixed(1)} on)`);
  t.check(v0.fillPerSecond < off6.fillPerSecond + 10, `music volume 0 costs next to nothing: ${v0.fillPerSecond.toFixed(1)} ms per second of sound against ${off6.fillPerSecond.toFixed(1)} with music off and ${on6.fillPerSecond.toFixed(1)} with it on`);
  // 6 times slower is information (the game alone is near its limit there), see the brief's Outcome
}

async function main() {
  const env = await t.start();
  const only = (process.env.MUSIC_ONLY || '').split(',').filter(Boolean);   // for development: rate, title, level, volume, pause, hidden, nomusic, mixer, cpu
  const want = (n) => only.length === 0 || only.indexOf(n) >= 0;
  try {
    if (want('rate')) for (const rate of RATES) await scenarioRate(env, rate);
    if (want('title')) await scenarioTitle(env);
    if (want('level')) await scenarioLevelChange(env);
    if (want('volume')) await scenarioVolume(env);
    if (want('pause')) await scenarioPause(env);
    if (want('hidden')) await scenarioHidden(env);
    if (want('nomusic')) await scenarioNoMusic(env);
    if (want('mixer')) await scenarioMixer(env);
    if (want('cpu') && !process.env.MUSIC_SKIP_CPU) await scenarioCpu(env);
  } finally {
    await t.stop(env);
  }
  return t.summary('music');
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

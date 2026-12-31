#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The GPU renderer (WebGL 2) as a choice in the menu (doco/browser/09-gpu-renderer.md).
//
//   node tests/web/gpu.js [menu] [floors] [models] [fallback] [hidden]     # all, about a minute, at the same time
//   WASM_DIR=build/wasm-old/bin node tests/web/gpu.js             # a build without the renderer: FAILS
//
//   menu      In a level: Options > Video Options > Drawing Options, OpenGL and back, three times. Each time the renderer
//             asked for is the one at work, and its picture is that of the software renderer but for the filtering. The
//             resolution changes in OpenGL (F5). D makes OpenGL the default: after a reload the game starts in it.
//   floors    The map with every kind of Legacy 3D floor (tests/tools/make-3dfloor-map.py): the GPU's picture and the
//             software renderer's are the same scene, from three places. (tests/gpu-native-wasm.sh compares pixel by pixel
//             with the native OpenGL renderer.)
//   models    3D models (10-models.md) from a PWAD (tests/tools/make-model-wad.py) in both renderers. "3D models" in the Effects menu turns them off and
//             on. The page takes a PWAD that has nothing but models.
//   fallback  A browser without WebGL 2: no OpenGL in the menu, and -opengl starts in software. A browser that has it, but
//             refuses the game's canvas: software too, with a picture.
//   hidden    A hidden tab: no frame is drawn, the game goes on, and the picture is back when the tab is.
//
// The two renderers light a level differently, and the software renderer's view is a little less high. So "the same scene" is
// the correlation of the two pictures, made 32 x 24, without the status bar: 0.58 to 0.82 for the same place in both, -0.35 to
// 0.47 for different places. Pictures of one renderer are compared by the mean difference of a colour channel.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const t = require('./lib.js');

const SAME = 0.53;
const OPENGL = ['-opengl'];
const gpu = (page) => page.evaluate(() => { const g = window.Module && window.Module.dlGpu; return g ? Object.assign({}, g) : null; });
const shot = (page) => page.locator('#canvas').screenshot();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-'));
const FF = path.join(DIR, 'ff.wad'), GALLERY = path.join(DIR, 'gallery.wad'), ONLY = path.join(DIR, 'models.wad');

async function compare(page, a, b) {
  return page.evaluate(async (pngs) => {
    const small = async (p) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + p; await img.decode();
      let c = img, w = img.width, h = img.height;
      while (w > 32) {      // by halves: a plain average, no pixel is skipped
        const nw = Math.max(32, w >> 1), nh = Math.max(24, h >> 1), d = document.createElement('canvas'); d.width = nw; d.height = nh;
        d.getContext('2d').drawImage(c, 0, 0, w, h, 0, 0, nw, nh); c = d; w = nw; h = nh;
      }
      return c.getContext('2d').getImageData(0, 0, w, h).data;
    };
    const x = await small(pngs[0]), y = await small(pngs[1]);
    let diff = 0, n = 0, mx = 0, my = 0;
    const end = 32 * 22 * 4, each = (f) => { for (let i = 0; i < end; i++) { if (i % 4 !== 3) { f(x[i], y[i]); } } };
    each((p, q) => { diff += Math.abs(p - q); n++; mx += p; my += q; });
    mx /= n; my /= n;
    let xy = 0, xx = 0, yy = 0;
    each((p, q) => { xy += (p - mx) * (q - my); xx += (p - mx) ** 2; yy += (q - my) ** 2; });
    return { diff: diff / n, like: xx && yy ? xy / Math.sqrt(xx * yy) : 0 };
  }, [a.toString('base64'), b.toString('base64')]);
}
const sceneDiff = async (page, a, b) => (await compare(page, a, b)).diff;
const likeness = async (page, a, b) => (await compare(page, a, b)).like;

function query(args, iwad, more) {
  return '?test=1&audio=dummy&iwad=' + (iwad || '/freedoom1.wad') + (more || '&persist=0') + '&args=' + encodeURIComponent(JSON.stringify(['-nosound'].concat(args)));
}
async function begin(env, q, init) {
  const o = await t.open(env, q, undefined, init);
  await play(o.page);
  return o;
}
async function play(page) {
  await t.waitState(page, 'ready'); await page.click('#start'); await t.waitState(page, 'running'); await page.waitForTimeout(6000);
}
async function keys(page, list) { for (const k of list) { await t.tap(page, k, 110); await page.waitForTimeout(140); } }
const TO_DRAWMODES = ['Escape', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowUp', 'ArrowUp', 'Enter', 'Enter'];
const TO_EFFECTS = ['Escape', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter']
  .concat(Array(7).fill('ArrowDown'));                                 // to "3D models"
const TO_EFFECTS_AGAIN = ['Escape', 'Enter', 'Enter'];                 // the menus remember their lines
const out = async (page) => page.evaluate(() => window.dlOut.concat(window.dlErr).join('\n'));

async function menu(env) {
  const o = await begin(env, query(['-warp', '1', '1', '-skill', '1'], undefined, '&persist=1')), p = o.page;
  t.check((await gpu(p)) === null, 'menu: the game starts in the software renderer');
  const soft = await shot(p);
  t.check(t.notBlank(await t.analysePng(p, soft)), 'menu: ... with a picture');
  await keys(p, TO_DRAWMODES);
  await keys(p, ['ArrowUp', 'Enter']);                                  // the last one in the list: OpenGL
  for (let i = 1; i <= 3; i++) {
    await p.waitForTimeout(1500);
    const g1 = await gpu(p); await p.waitForTimeout(300); const g2 = await gpu(p);
    t.check(g1 && g2 && g2.frames > g1.frames && g2.polygons > 20, `menu: switch ${i}: OpenGL is at work`, JSON.stringify(g2));
    await keys(p, ['Escape', 'Escape', 'Escape', 'Escape']);
    const s = await shot(p), d = await likeness(p, soft, s);
    t.check(d > SAME && t.notBlank(await t.analysePng(p, s)), `menu: ... and shows the scene the software renderer showed (likeness ${d.toFixed(2)}, at least ${SAME})`);
    if (i === 3) { break; }
    // the menus remember their lines; the software renderer is the first in the list, OpenGL the last
    await keys(p, ['Escape', 'Enter', 'Enter', 'Enter', 'ArrowDown', 'Enter']);
    await p.waitForTimeout(1200);
    t.check((await gpu(p)) === null, `menu: switch ${i}: back in the software renderer`);
    await keys(p, ['Escape', 'Escape', 'Escape', 'Escape']);
    const r = await sceneDiff(p, soft, await shot(p));
    t.check(r < 1.5, `menu: ... with its picture (${r.toFixed(1)}, at most 1.5)`);
    await keys(p, ['Escape', 'Enter', 'Enter', 'Enter', 'ArrowUp', 'Enter']);
  }
  const size = () => p.evaluate(() => { const c = document.getElementById('canvas'); return c.width + 'x' + c.height; });
  const before = await size();
  await keys(p, ['F5', 'Enter']); await p.waitForTimeout(1500);   // the cursor is still on OpenGL's line, the 7th: 800 x 600
  const after = await size(), g = await gpu(p);
  await keys(p, ['Escape', 'Escape']);
  const rs = await shot(p), rd = await likeness(p, soft, rs);
  t.check(before !== after && g && rd > SAME, `menu: another resolution in OpenGL: ${before} to ${after}, still the scene (${rd.toFixed(2)})`);
  await keys(p, ['Escape', 'Enter', 'Enter', 'Enter', 'd', 'Escape', 'Escape', 'Escape', 'Escape']);
  await p.waitForTimeout(2500);                                          // written to IndexedDB
  await p.reload(); await play(p);
  t.check(!!(await gpu(p)), 'menu: D made OpenGL the default: after a reload the game starts in it');
  t.check(o.errors.length === 0 && o.consoleErrors.length === 0, 'menu: no error in the page', o.errors.concat(o.consoleErrors).slice(0, 3).join(' | '));
}

async function floors(env) {
  const one = async (walk) => {
    // both stand still at the same tic: the water is animated, and two pictures of different moments are less alike
    const args = ['-file', 'ff.wad', '-warp', '1', '-skill', '3', '-testpause', '300'].concat(walk ? ['-testwalk', '40', String(walk)] : []);
    const both = await Promise.all([[], OPENGL].map((r) => t.open(env, query(r.concat(args), '/freedoom2.wad', '&persist=0&files=/ff.wad'))));
    const pics = await Promise.all(both.map(async (o) => { await play(o.page); await o.page.waitForTimeout(6000); return { png: await shot(o.page), g: await gpu(o.page) }; }));
    const c = await t.analysePng(both[0].page, pics[1].png);
    t.check(!pics[0].g && pics[1].g && t.notBlank(c), `floors: ${walk ? 'after walking to tic ' + walk : 'from the start'}: a picture in both renderers`);
    t.check(both.every((o) => o.errors.length === 0), 'floors: ... no page error', both.map((o) => o.errors.join(' | ')).join(' '));
    await both[1].context.close();
    return { soft: pics[0].png, gpu: pics[1].png, page: both[0].page };
  };
  const views = [];
  for (const w of [0, 150, 242]) { views.push(await one(w)); }          // under the solid floors, in the water, in the fog
  // the rooms are alike: each software picture must be more like the GPU's of the same place than like those of the others
  for (let i = 0; i < views.length; i++) {
    const l = [];
    for (const v of views) { l.push(await likeness(views[0].page, views[i].soft, v.gpu)); }
    t.check(l[i] > SAME && l.every((x, k) => k === i || x < l[i] - 0.05), `floors: place ${i + 1}: the same scene in both renderers (likeness ${l.map((x) => x.toFixed(2)).join(', ')})`);
  }
}

async function models(env) {
  const args = ['-warp', '1', '-skill', '3', '-testpause', '18'];
  const both = await Promise.all([[], OPENGL].map((r) => t.open(env, query(r.concat(['-file', 'gallery.wad'], args), '/freedoom2.wad', '&persist=0&files=/gallery.wad'))));
  await Promise.all(both.map(async (o, i) => {
    const p = o.page, what = i ? 'OpenGL' : 'software';
    await play(p);
    const on = await shot(p);
    t.check(!!(await gpu(p)) === !!i && t.notBlank(await t.analysePng(p, on)), `models: ${what}: a picture`);
    await keys(p, TO_EFFECTS); await keys(p, ['ArrowLeft', 'Escape', 'Escape', 'Escape']); await p.waitForTimeout(500);
    const off = await shot(p), d1 = await sceneDiff(p, on, off);
    await keys(p, TO_EFFECTS_AGAIN); await keys(p, ['ArrowRight', 'Escape', 'Escape', 'Escape']); await p.waitForTimeout(500);
    const d2 = await sceneDiff(p, on, await shot(p));
    t.check(d1 > 3 && d2 < 0.5, `models: ${what}: "3D models" off in the menu shows the sprites, on again the models (difference ${d1.toFixed(1)}, then ${d2.toFixed(1)})`);
    t.check(o.errors.length === 0, 'models: ... no page error', o.errors.join(' | '));
  }));
  const p = both[0].page, bytes = fs.readFileSync(ONLY).toString('base64');
  const r = await p.evaluate((b) => window.DlPwads.inspect(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))), bytes);
  t.check(r.ok && r.maps.length === 0, 'models: the page takes a PWAD with nothing but models', JSON.stringify(r));
}

async function fallback(env) {
  const NONE = "const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, a) { return /webgl/.test(k) ? null : g.call(this, k, a); };";
  // the first WebGL 2 context asked of the game's canvas is refused
  const ONCE = "const g = HTMLCanvasElement.prototype.getContext; let n = 0; HTMLCanvasElement.prototype.getContext = function (k, a) { return this.id === 'canvas' && k === 'webgl2' && !n++ ? null : g.call(this, k, a); };";
  const args = OPENGL.concat(['-warp', '1', '1', '-skill', '1']);
  const [ref, none, once] = await Promise.all([begin(env, query(args.slice(1))), begin(env, query(args), NONE), begin(env, query(args), ONCE)]);
  const soft = await shot(ref.page);
  for (const [o, what] of [[none, 'without WebGL 2'], [once, 'that refuses the canvas']]) {
    const d = await sceneDiff(ref.page, soft, await shot(o.page));
    t.check((await gpu(o.page)) === null && d < 1.5, `fallback: a browser ${what}, with -opengl: the software renderer and its picture (${d.toFixed(1)})`);
    t.check(o.errors.length === 0, 'fallback: ... no page error', o.errors.join(' | '));
  }
  t.check(/OpenGL cannot start, using the software renderer/.test(await out(once.page)), 'fallback: ... and the console says so');
  await keys(none.page, TO_DRAWMODES); await keys(ref.page, TO_DRAWMODES);
  await keys(none.page, ['ArrowUp', 'Enter']); await keys(ref.page, ['ArrowUp', 'Enter']);
  await ref.page.waitForTimeout(1500);
  t.check((await gpu(ref.page)) !== null, 'fallback: the last line of the menu is OpenGL in a browser that has WebGL 2');
  t.check((await gpu(none.page)) === null && none.errors.length === 0 && (await none.page.evaluate(() => window.dlState)) === 'running',
    'fallback: ... and is not there without it');
}

async function hidden(env) {
  const o = await begin(env, query(OPENGL.concat(['-warp', '1', '1', '-skill', '1']))), p = o.page;
  const pic = await shot(p), g0 = await gpu(p);
  const set = (h) => p.evaluate((v) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, h);
  await set(true); await p.waitForTimeout(500);
  const g1 = await gpu(p); await p.waitForTimeout(1500); const g2 = await gpu(p);
  t.check(g0 && g1 && g2 && g1.frames === g2.frames, `hidden: no frame is drawn in a hidden tab (${g1 && g1.frames} and ${g2 && g2.frames})`);
  await set(false); await p.waitForTimeout(1500);
  const g3 = await gpu(p), d = await sceneDiff(p, pic, await shot(p));
  t.check(g3 && g3.frames > g2.frames + 10 && d < 1.5, `hidden: shown again, the picture is back (${g3 && g3.frames} frames, difference ${d.toFixed(1)})`);
  t.check(o.errors.length === 0, 'hidden: no page error', o.errors.join(' | '));
}

async function main() {
  const all = { menu, floors, models, fallback, hidden };
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(all);
  execFileSync('python3', [path.join(t.root, 'tests/tools/make-3dfloor-map.py'), FF]);
  execFileSync('python3', [path.join(t.root, 'tests/tools/make-model-wad.py'), GALLERY, 'gallery']);
  execFileSync('python3', [path.join(t.root, 'tests/tools/make-model-wad.py'), ONLY, 'models']);
  const env = await t.start({ '/ff.wad': FF, '/gallery.wad': GALLERY });
  try {
    // two at a time: a software GPU needs the processor
    const queue = names.slice();
    const worker = async () => { for (let n = queue.shift(); n; n = queue.shift()) { try { await all[n](env); } catch (e) { t.check(false, `${n}: ran to its end`, e.message.split('\n')[0]); } } };
    await Promise.all([worker(), worker()]);
  } finally {
    await t.stop(env);
    fs.rmSync(DIR, { recursive: true });
  }
  return t.summary('gpu');
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });

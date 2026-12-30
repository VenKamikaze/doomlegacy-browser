#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// High-resolution texture packs in the page (web/hires.js, doco/browser/11-hires-textures.md).
//
//   node tests/web/hires.js [page] [keep]       # both, about a minute, at the same time
//   WASM_DIR=build/wasm-old/bin node tests/web/hires.js             # a build without it: FAILS
//
//   page   A pack is chosen, the game shows it in OpenGL, and only the part of the file that is in view was read. "High-res
//          textures" in the menu turns it off and on. The software renderer shows none of it. The next level has it too.
//   keep   After a reload the pack is there, and gone after Remove. What is no pack is refused, with a reason, and leaves the pack
//          alone. Without IndexedDB it works for the visit.
// In a room: the scenario "hires" of tests/web/pwad.js.
//
// The pack is made here (tests/tools/make-hires-pack.py): a colour and a grid for every texture, nothing like the game's own.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const t = require('./lib.js');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hires-'));
const at = (n) => path.join(DIR, n);
const shot = (page) => page.locator('#canvas').screenshot();
const state = (page) => page.evaluate(() => window.dlHires);
const settled = (page) => page.waitForFunction(() => window.dlHires && !window.dlHires.busy, null, { timeout: 30000 });
const ROOM = ['-warp', '15', '-skill', '1'];
const query = (args, more) => '?test=1&audio=dummy&iwad=/freedoom2.wad' + (more || '&persist=0') + '&args=' + encodeURIComponent(JSON.stringify(['-nosound', '-testdump', 'tics.bin'].concat(args)));
async function keys(page, list) { for (const k of list) { await t.tap(page, k, 110); await page.waitForTimeout(140); } }
// (window.dlHires is written anew when the page takes the file)
async function choose(page, file) { await page.evaluate(() => { window.dlHires = null; }); await page.setInputFiles('#hirespick', file); await settled(page); return (await state(page)).message; }
async function play(page) {
  await t.waitState(page, 'ready'); await page.click('#start'); await t.waitState(page, 'running');
  // 170 tics of play (a record of 28 bytes each), however long this machine takes: the pictures in view are read by then
  await page.waitForFunction(() => { const b = window.dlTest.readFile('tics.bin'); return b && b.length >= 170 * 28; }, null, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(700);
}
const noError = (o, what) => t.check(o.errors.length === 0 && o.consoleErrors.length === 0, what + ': no error in the page', o.errors.concat(o.consoleErrors).slice(0, 3).join(' | '));

// The mean difference of a colour channel in the upper part of the view: the pack's colours are far from the game's.
async function differ(page, a, b) {
  return page.evaluate(async (pngs) => {
    const px = await Promise.all(pngs.map(async (p) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + p; await img.decode();
      const c = document.createElement('canvas'); c.width = 64; c.height = 48; c.getContext('2d').drawImage(img, 0, 0, 64, 48);
      return c.getContext('2d').getImageData(0, 0, 64, 32).data;
    }));
    let d = 0; for (let i = 0; i < px[0].length; i++) { d += Math.abs(px[0][i] - px[1][i]); }
    return d * 4 / 3 / px[0].length;
  }, [a.toString('base64'), b.toString('base64')]);
}

async function pageMode(env) {
  const plain = await t.open(env, query(['-opengl'].concat(ROOM))); await play(plain.page);
  const own = await shot(plain.page);
  await plain.context.close();

  const o = await t.open(env, query(['-opengl'].concat(ROOM))), p = o.page;
  await t.waitState(p, 'ready');
  await p.click('#addons > summary');
  t.check(await t.seen(p, '#hiresbox'), 'page: the start page has "High-resolution textures", under "Add-ons"');
  const m = await choose(p, at('pack.zip'));
  t.check(m && m.kind === 'ok' && /Added pack\.zip \(1\d\d\d pictures\)/.test(m.text), 'page: a pack is added', JSON.stringify(m));
  t.check(/pack\.zip, [\d.]+ MB/.test(await p.textContent('#hiresname')) && await p.isVisible('#hiresremove'), 'page: ... and its name and size are shown');
  await play(p);
  const with4 = await shot(p), d1 = await differ(p, own, with4);
  t.check(d1 > 15, `page: OpenGL shows the pack (differs by ${d1.toFixed(1)}, at least 15)`);
  const s = await state(p), size = fs.statSync(at('pack.zip')).size;
  t.check(s.stats.waits > 0 && s.stats.bytes > 0 && s.stats.bytes < size / 4, `page: only a part of the file was read (${s.stats.bytes} of ${size} bytes)`);
  // Options, Video Options, OpenGL options: "High-res textures"
  await keys(p, ['Escape', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter', 'ArrowUp', 'ArrowUp', 'Enter',
    'ArrowUp', 'Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown']);
  await keys(p, ['ArrowLeft', 'ArrowLeft']);          // 4x, 2x, Off
  await keys(p, ['Escape', 'Escape', 'Escape', 'Escape']); await p.waitForTimeout(1500);
  const off = await shot(p), d2 = await differ(p, own, off);
  t.check(d2 < 4, `page: "High-res textures" in the menu turns it off (${d2.toFixed(1)}, at most 4)`);
  await keys(p, ['Escape', 'Enter', 'Enter', 'Enter', 'ArrowRight', 'ArrowRight', 'Escape', 'Escape', 'Escape', 'Escape']); await p.waitForTimeout(2500);
  const on = await differ(p, with4, await shot(p));
  t.check(on < 4, `page: ... and on again (${on.toFixed(1)}, at most 4)`);
  noError(o, 'page');
  await o.context.close();

  const lv = async (args, file) => {
    const x = await t.open(env, query(args)); await t.waitState(x.page, 'ready');
    if (file) { await choose(x.page, file); }
    await play(x.page); const s = await shot(x.page); noError(x, 'page: ' + args.join(' ') + (file ? ' with the pack' : ''));
    await x.context.close(); return s;
  };
  const [so, sw, nx, nxp] = [await lv(ROOM), await lv(ROOM, at('pack.pk3')), await lv(['-opengl', '-warp', '15', '-skill', '1', '-testcmd', '60', 'map map07']), await lv(['-opengl', '-warp', '15', '-skill', '1', '-testcmd', '60', 'map map07'], at('pack.pk3'))];
  const x = await t.open(env, query([])); const ds = await differ(x.page, so, sw), dn = await differ(x.page, nx, nxp); await x.context.close();
  t.check(ds > 15, `page: the software renderer shows the pack too (${ds.toFixed(1)}, at least 15)`);
  t.check(dn > 15, `page: the next level has the pack too (${dn.toFixed(1)}, at least 15)`);
}

async function keepMode(env) {
  // A profile on disk, as a visitor has: a private window's IndexedDB only refers to the file.
  const real = { base: env.base, browser: { newContext: (opts) => chromium.launchPersistentContext(at('profile'), opts) } };
  const o = await t.open(real, query(['-opengl'].concat(ROOM), '&persist=1')), p = o.page;
  await t.waitState(p, 'ready'); await settled(p);
  t.check((await state(p)).name === null && !(await p.isVisible('#hiresremove')), 'keep: no pack at first');
  const bad = async (file, re, what) => { const m = await choose(p, file); t.check(m && m.kind === 'bad' && re.test(m.text), 'keep: refused: ' + what, JSON.stringify(m)); };
  await bad(at('text.zip'), /is not a zip file/, 'a file that is no zip');
  await bad(at('cut.pk3'), /cut short/, 'a pack that is cut short');
  await bad(at('wads.zip'), /add it under "PWADs"/, 'a zip with a WAD');
  await bad(at('empty.zip'), /has no textures/, 'a zip without textures');
  fs.copyFileSync(at('pack.pk3'), at('mine.pk3'));
  t.check((await choose(p, at('mine.pk3'))).kind === 'ok', 'keep: a .pk3 is added');
  await bad(at('text.zip'), /is not a zip file/, 'a bad one after a good one');
  t.check((await state(p)).name === 'mine.pk3', 'keep: ... and the good one stays');
  fs.unlinkSync(at('mine.pk3'));                      // the page has its own copy
  await p.reload(); await t.waitState(p, 'ready'); await settled(p);
  t.check((await state(p)).name === 'mine.pk3' && (await state(p)).count > 1000, 'keep: after a reload the pack is there, though the file is deleted');
  await play(p);
  t.check((await state(p)).stats.bytes > 0, 'keep: ... and the game reads it');
  await p.reload(); await t.waitState(p, 'ready'); await settled(p);
  await p.click('#addons > summary'); await p.click('#hiresremove'); await settled(p);
  t.check((await state(p)).name === null, 'keep: Remove takes it away');
  await p.reload(); await t.waitState(p, 'ready'); await settled(p);
  t.check((await state(p)).name === null, 'keep: ... for good');
  await play(p);
  t.check((await state(p)).stats.reads === 0, 'keep: ... and the game starts without');
  noError(o, 'keep');
  await o.context.close();
  const n = await t.open(env, query(['-opengl'].concat(ROOM), '&persist=0&pwadidb=off'));
  await t.waitState(n.page, 'ready'); await settled(n.page);
  const m = await choose(n.page, at('pack.pk3'));
  t.check(m && m.kind === 'bad' && /for this visit only/.test(m.text), 'keep: without IndexedDB: said to be for this visit only', JSON.stringify(m));
  await play(n.page);
  t.check((await state(n.page)).stats.bytes > 0, 'keep: ... and used');
  noError(n, 'keep, without IndexedDB');
}

(async () => {
  const py = (code) => execFileSync('python3', ['-I', '-c', code, DIR]);
  const mk = (out, layout) => execFileSync('python3', [path.join(t.root, 'tests/tools/make-hires-pack.py'), path.join(t.root, 'testdata/freedoom2.wad'), at(out), layout]);
  mk('pack.zip', 'github'); mk('pack.pk3', 'zdoom');
  py(`import sys,zipfile
d=sys.argv[1]
open(d+'/text.zip','w').write('no zip '*100)
open(d+'/cut.pk3','wb').write(open(d+'/pack.pk3','rb').read()[:200000])
zipfile.ZipFile(d+'/wads.zip','w').writestr('a.wad',b'PWAD')
zipfile.ZipFile(d+'/empty.zip','w').writestr('readme.txt',b'x')`);
  const env = await t.start();
  const all = { page: pageMode, keep: keepMode };
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(all);
  try {
    await Promise.all(want.map((n) => all[n](env).catch((e) => { t.check(false, n + ': ' + (e && e.message)); })));
  } finally { await t.stop(env); fs.rmSync(DIR, { recursive: true, force: true }); }
  process.exit(t.summary('hires'));
})();

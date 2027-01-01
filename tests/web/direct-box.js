#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The player's choice about direct connections (vnet 0.6, WebRTC): the box on the start screen, what config.js's "direct" and
// "stun" do to it, and that nothing but the player or config.js ticks it. A direct connection shows the players each other's IP
// address, so a mistake here gives somebody's address away. No game is started; the games are tests/web/netplay.js direct*.
//
//   node tests/web/direct-box.js
//   DIRECTBOX_SHOT=FILE.png node tests/web/direct-box.js      # also a picture of the start screen
'use strict';
const L = require('./lib.js');
const { check } = L;

async function main() {
  const env = await L.start();
  // config.js of a deployed site, with the properties of the case; persist: a browser profile to go on with
  async function page(cfg, query, context) {
    const c = context || await env.browser.newContext({ viewport: { width: 1000, height: 800 } });
    const p = await c.newPage();
    p.warnings = [];
    p.on('console', (m) => { if (m.type() === 'warning') { p.warnings.push(m.text()); } });
    await p.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript',
      body: 'window.DL_CONFIG = ' + JSON.stringify(Object.assign({ data: { url: 'doom1.wad', name: 'doom1.wad', size: 0, sha256: '' }, relay: 'wss://relay.example.org/vnet', testMode: true }, cfg)) + ';' }));
    await p.goto(env.base + (query || ''));
    await L.waitState(p, ['ready', 'nodata', 'error']);
    p.box = async () => { await L.reveal(p, '#directbox'); return p.evaluate(() => ({ shown: document.getElementById('directbox').checkVisibility(), ticked: document.getElementById('directbox').checked,
      room: document.getElementById('roomdirectbox').checked, game: window.Module.dlDirect, words: document.getElementById('directrow').textContent })); };
    return p;
  }
  try {
    for (const [what, cfg, query, shown, on] of [
      ['direct: \'on\'', { direct: 'on' }, '', true, true],
      ['direct: \'off\'', { direct: 'off' }, '', true, false],
      ['no "direct" (an older config.js)', {}, '', true, false],
      ['direct: true (a mistake)', { direct: true }, '', true, false],
      ['direct: \'never\'', { direct: 'never' }, '', false, false],
      ['direct: \'on\' and no relay', { direct: 'on', relay: '' }, '', false, false],
      ['?direct=1 on a page that is not on this machine', { direct: 'off' }, '?test=1&fakehost=example.org&direct=1', true, false],
    ]) {
      const p = await page(cfg, query);
      const b = await p.box();
      check(b.shown === shown && b.ticked === on && b.room === on && b.game === on, `${what}: the box is ${shown ? (on ? 'ticked' : 'not ticked') : 'not there'}, and the game is told ${on ? 'yes' : 'no'}`, JSON.stringify(b));
      if (shown) { check(/IP address/.test(b.words) && /local one/.test(b.words), '  and the box says that it shares the IP address, and the local one'); }
      if (on && process.env.DIRECTBOX_SHOT) { await p.screenshot({ path: process.env.DIRECTBOX_SHOT }); }
      await p.context().close();
    }

    let p = await page({ direct: 'on' });
    await L.click(p, '#directbox');
    let b = await p.box();
    check(!b.ticked && !b.room && !b.game, 'unticked: both boxes and the game follow at once', JSON.stringify(b));
    const ctx = p.context();
    p = await page({ direct: 'on' }, '', ctx);
    b = await p.box();
    check(!b.ticked && !b.game, 'the player\'s "no" is remembered, and wins over direct: \'on\'', JSON.stringify(b));
    await L.click(p, '#directbox');
    p = await page({ direct: 'off' }, '', ctx);
    b = await p.box();
    check(b.ticked && b.game, 'and so is a "yes" over direct: \'off\'', JSON.stringify(b));
    p = await page({ direct: 'never' }, '', ctx);
    b = await p.box();
    check(!b.shown && !b.game, 'but not over direct: \'never\'', JSON.stringify(b));
    await ctx.close();

    for (const [stun, ok] of [['', true], ['none', true], ['stun:stun.example.org:3478', true], ['stun:[2001:db8::1]:3478', true], ['stun.example.org', false], ['turn:t.example.org', false], [5, false]]) {
      p = await page({ stun });
      check(p.warnings.some((w) => /config\.js: stun is not/.test(w)) === !ok, `stun: ${JSON.stringify(stun)} is ${ok ? 'taken' : 'refused, with a note in the console'}`, p.warnings.join('; '));
      await p.context().close();
    }
    // The box for the relay's public page (vnet 0.7) follows the same rules: it shows somebody's game to everyone.
    const pubBox = async (q) => { await L.reveal(q, '#publicbox'); return q.evaluate(() => ({ shown: document.getElementById('publicbox').checkVisibility(), ticked: document.getElementById('publicbox').checked, room: document.getElementById('roompublicbox').checked })); };
    for (const [what, cfg, query, shown, on] of [
      ['publicRooms: \'on\'', { publicRooms: 'on' }, '', true, true],
      ['publicRooms: \'off\'', { publicRooms: 'off' }, '', true, false],
      ['no "publicRooms" (an older config.js)', {}, '', true, false],
      ['publicRooms: true (a mistake)', { publicRooms: true }, '', true, false],
      ['publicRooms: \'never\'', { publicRooms: 'never' }, '', false, false],
      ['publicRooms: \'on\' and no relay', { publicRooms: 'on', relay: '' }, '', false, false],
      ['?public=1 on a page that is not on this machine', { publicRooms: 'off' }, '?test=1&fakehost=example.org&public=1', true, false],
    ]) {
      p = await page(cfg, query);
      b = await pubBox(p);
      check(b.shown === shown && b.ticked === on && b.room === on, `${what}: the public-page box is ${shown ? (on ? 'ticked' : 'not ticked') : 'not there'}`, JSON.stringify(b));
      await p.context().close();
    }
    p = await page({ publicRooms: 'on' });
    await L.click(p, '#publicbox');
    p = await page({ publicRooms: 'on' }, '', p.context());
    b = await pubBox(p);
    check(!b.ticked && !b.room, 'the host\'s "no" to the public page is remembered, and wins over publicRooms: \'on\'', JSON.stringify(b));
    await p.context().close();
  } finally { await L.stop(env); }
  return L.summary('direct-box');
}
main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });

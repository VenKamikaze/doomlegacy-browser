// SPDX-License-Identifier: GPL-2.0-or-later
//
// Where the page gets the game data (brief 03). A person hosting the game edits this file, in the
// folder that is served (not in build/wasm/bin, which a rebuild overwrites). Read
// doco/browser/data-hosting.md before changing it.
//
//   url         The IWAD to download: relative to the page, or a full URL. A full URL on another
//               origin needs CORS headers (Access-Control-Allow-Origin) on the server.
//               Only the shareware DOOM1.WAD may be offered for public download (decision D14).
//   name        The file name the game sees (it picks the game by this name: doom1.wad is
//               "Doom shareware"). Not the name on the server.
//   size        Expected size in bytes (0 = not declared). With it the progress bar is right even
//               when the server compresses the response, and a wrong or cut-off file is refused.
//   sha256      Expected SHA-256 as 64 hex digits ('' = not declared). Without declared values the
//               page only checks that the file is an IWAD whose lump directory lies inside it.
//   revalidate  false (the default): once the file is stored in the browser, a reload makes no
//               request for it. true: each load asks the server "has it changed?"
//               (If-None-Match / If-Modified-Since); a 304 answer costs a few hundred bytes. The
//               server must send an ETag or Last-Modified, and on another origin must allow those
//               request headers and expose ETag and Last-Modified.
//
// Changing url, name, size or sha256 makes every browser download the file again on its next
// visit and forget the copy it had of the old url.
//
// Network games (brief 04): the property "relay" of DL_CONFIG, below, next to "data".
//
//   relay       What turns online play on (briefs 04 and 05). With a relay named here the start screen offers "Host a game"
//               and "Join a game", ?host and ?join=CODE in the page address work, the game's Multiplayer menu and
//               its console (host, connect CODE) use the relay, and the bar under the picture has the room code and the invite link.
//               With none ('', the default) the page offers none of that: ?host and ?join=CODE say no relay is set up and
//               start nothing. The relay is only ever this one: nothing in the address can choose it.
//               The vnet relay, as its WebSocket URL: ws://HOST:PORT/vnet, or wss://HOST/vnet behind TLS
//               (the page then also tries WebTransport at https://HOST/vnet and falls back to the
//               WebSocket). The scheme must be in lower case, and the URL at most 159 characters. '' (the default)
//               offers no network game: the page passes no relay and the game refuses -relay with a message.
//               When this names a relay, the page address cannot change it, not even with ?test=1 (relay=,
//               relay_wt= and relay_cert= are ignored): a page with testMode true accepts ?test=1, and a crafted link must not send
//               visitors to another relay. A page whose config.js names none takes relay= only with ?test=1 and only when
//               it is served from this machine (localhost, 127.x.x.x, ::1): elsewhere it offers no network game at all.
//               doco/browser/data-hosting.md says what the relay needs.
//
// Direct connections (vnet 0.6): the properties "direct" and "stun" of DL_CONFIG, below.
//
//   direct      Whether two browsers in a room may send the game's data straight to each other (WebRTC) and not through the relay.
//               It is faster. IT SHOWS THE PLAYERS EACH OTHER'S IP ADDRESS, which the relay otherwise hides, so it is the
//               player's choice: a box on the start screen and in the room panel, remembered by the browser. A connection is direct
//               only when both players allow it and their networks let it through; everything else stays on the relay.
//                 'on'     the box is ticked for a player who has not chosen yet
//                 'off'    the box is there, not ticked (also when this property is missing)
//                 'never'  no box, and no direct connections
//   stun        The STUN server that tells a browser its public address, as 'stun:HOST:PORT'. It sees the player's IP address and
//               nothing of the game. '' (the default) is vnet's, stun.cloudflare.com:3478; 'none' uses no server of this page's.
//               A relay with a STUN server of its own (-stun, vnet 0.8) is asked as well, always: with 'none' and no such relay
//               only players on one network find each other. doco/browser/deploy.md, "Direct connections at home".
//
// The relay's public page (vnet 0.7): the property "publicRooms" of DL_CONFIG, below.
//
//   publicRooms Whether a game hosted from this page is shown on the relay's page of games (https://RELAY/rooms), with a link that
//               joins it from here. A GAME ON THAT PAGE IS OPEN TO ANYONE, so it is the host's choice: a box on the start screen and
//               in the room panel, remembered by the browser. The relay must have its page on (-rooms) and allow this site's links
//               (-rooms-link-sites https://THIS-SITE): doco/browser/deploy.md.
//                 'on'     the box is ticked for a player who has not chosen yet
//                 'off'    the box is there, not ticked (also when this property is missing)
//                 'never'  no box, and no game is shown
//
// Test mode (brief 06): the property "testMode" of DL_CONFIG, below.
//
//   testMode    false (the default, and what a public site must keep). With true, a link with ?test=1 turns on the page's test
//               hooks on any host, among them args=, which hands the visitor's game any command-line argument (-warp, -connect,
//               -server, -file, -testdump, ...), files=, persist= and home=. With false, ?test=1 acts only on a page served from
//               this machine (localhost, 127.x.x.x, ::1: scripts/serve-wasm.sh and the tests); anywhere else it does nothing at
//               all, and the console says so once. relay=, relay_wt= and relay_cert= never act on a deployed page, with or without
//               testMode (above). Set true only on a copy of the site that exists for a test.
//
// ?iwad=<url> in the page address overrides url (name, size and sha256 are then not used: the file
// must be an IWAD, and is named after what it is).
(function () {
  'use strict';

  // Doom shareware 1.9 (id Software; free to distribute unmodified): the default (D14).
  var doom1 = {
    url: 'doom1.wad',
    name: 'doom1.wad',
    size: 4196020,
    sha256: '1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771',
    revalidate: false
  };

  // Freedoom 0.13.0, Phase 1 (BSD-3-Clause). To serve it instead, write "data: freedoom1" below.
  var freedoom1 = {
    url: 'freedoom1.wad',
    name: 'freedoom1.wad',
    size: 28795076,
    sha256: '7323bcc168c5a45ff10749b339960e98314740a734c30d4b9f3337001f9e703d',
    revalidate: false
  };

  window.DL_CONFIG_EXAMPLES = { doom1: doom1, freedoom1: freedoom1 };
  window.DL_CONFIG = {
    data: doom1,
    relay: '',
    direct: 'on',         // vnet 0.6 test build: ticked by default. 'off' lets each player tick it first
    stun: '',
    publicRooms: 'on',    // ticked by default. 'off' lets each host tick it first
    testMode: false
  };
})();

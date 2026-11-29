# 06: Deployment guide

## Goal

A person with a Linux server (Arch Linux, x86_64 or aarch64) and a domain name can put the browser game and the vnet relay online by following one document, `doco/browser/deploy.md`.
- Browser players then host and join games over `wss://`, and over WebTransport where it works.
- Desktop (native) players join the same rooms over UDP.

The guide is checked end to end in the container. It uses only placeholder host names and paths.

## Dependencies

- 03 (data download, `data-hosting.md`), 04 (browser netplay) and 04b (hidden and slow tabs): all merged.
- **05 (host and join) is being done at the same time**, in another session, on `browser/05-host-and-join`. See "Parallel work" below.

## Read first

- `README.md`: the status table, D1 to D14.
- `building.md`: §12 (browser netplay) and §13 (04b); how `scripts/build-wasm.sh` fills `build/wasm/bin`.
- `data-hosting.md`, in full: what to serve, `config.js`, MIME types, compression, caching, CORS, the Apache example, the relay section.
- The Outcomes of [03](03-data-download.md), [04](04-browser-netplay.md) and [04b](04b-hidden-slow-tabs.md).
- `code-facts.md` §13: the vnet driver, the page's relay gate, the transports, the timeouts.
- `web/config.js`, `web/page.js` (the parameters at the top), `scripts/build-wasm.sh`, `scripts/serve-wasm.sh`.
- vnet's relay:
  - `ext/vnet/relay/README.md`: every flag, the limits, WebTransport and its certificate, the proxy snippets;
  - `ext/vnet/doco/integration.md`.
- **The reference guide, read-only:** `/home/user/jfsw-browser/doco/browser/deploy.md`, and its brief `06-deployment-guide.md` with its Outcome. Reuse what they hold:
  - the structure: a placeholders table, a layout diagram, a ports table, the Apache vhosts, `ProxyPass ... upgrade=websocket`, `-trust-forwarded-for`, `-origins`;
  - the certificate copy for the relay user with a certbot deploy hook;
  - the hardened systemd unit;
  - the `curl` checks and the troubleshooting table.

  Don't copy what is specific to Shadow Warrior.

## Parallel work

Brief 05 adds the page's entry points while this brief runs:
- `?host`, `?join=CODE` and the start-screen buttons;
- the room panel with the invite link;
- the Multiplayer menu and `connect CODE`.

It changes `web/page.js`, `web/config.js` and probably adds `web/lobby.js`.

So:
- Write the guide and do the validation with what `claudeai` has now. To start a game, use the page with a test-mode `config.js` (see §2 below) and `args=`.
- Keep your own changes to `web/page.js` and `web/config.js` to the one small, separate block that §2 needs.
- When 05 is merged into `claudeai`, the coordinator will tell you. Then:
  1. merge `origin/claudeai` into your branch and resolve any conflicts;
  2. update the guide to 05's entry points;
  3. re-run the play check with `?host` and the invite link.

  If you finish first, report, and say that this step is still to do.

## What is known (check it; don't take it as given)

1. **Files to deploy.**
   - `scripts/build-wasm.sh` writes the page, its scripts, `legacy.wad`, the wasm and `config.js` into `build/wasm/bin`.
   - Some of it may be test-only.
   - The guide must list exactly the files a site needs, and nothing else.
2. **`config.js` is the one file an operator edits.** It holds `data` (the IWAD's URL, name, size and SHA-256) and `relay` (the WebSocket URL; empty means no network games).
   - A rebuild overwrites the copy in `build/wasm/bin` (data-hosting.md).
   - The guide must say how to keep the operator's copy across updates.
3. **`?test=1` still acts on a deployed page.**
   - Since 04, a deployed page ignores `relay=`, `relay_wt=` and `relay_cert=`.
   - But `args=` (any game arguments), `impair=`, `fast=`, `persist=` and the rest still work on any page.
   - So a crafted link can make a visitor's game run arbitrary command-line arguments: join a stranger's room, load other files from the browser's storage, write `-testdump` files, start with `-warp`, and so on.
   - That must end before a public deployment (§2).
4. **The relay comes only from `config.js`.**
   - A page on `https://game.example.org/doom/` with the relay behind the same Apache uses `relay: 'wss://game.example.org/vnet'`.
   - WebTransport is derived from a `wss://` URL: `https://` with the same host, port and path, on UDP. It needs the relay's `-wt` with a real certificate.
   - A `ws://` URL uses WebSocket only.
5. **The relay's limits against this game's traffic.**
   - The relay's defaults:
     - `-max-members` is 8;
     - `-client-pps` is 600 sustained (bursts twice that);
     - `-client-bps` is 600,000;
     - `-session-timeout` is 15 s.
   - Doom Legacy allows up to 32 players (`MAXPLAYERS`), and the server sends to every client every tic.
   - Measure, using vnet's counters printed when a machine leaves the room:
     - the server's datagrams a second and bytes a second, with 2, 4 and 8 players (native players are fine for the larger counts);
     - the largest burst, which is a joiner's savegame download.
   - Say in the guide whether the defaults are enough. If not, say which flag to raise, and to what, for 8 players and for 16.
   - Say what a game does when it hits `-max-members`. 04's `errors` "room full" shows the message.
6. **Timeouts.** These must work together, and the guide must say whether an operator should leave them alone:
   - the relay's session timeout (15 s);
   - the game's node timeout (15 s, "Server Timeout");
   - the join wait (20 s, `JOIN_WAIT_TICS`, 04b);
   - the relay's keepalive.
7. **Builds must match.**
   - A browser player and a desktop player can only play together on the same game build (`NETWORK_VERSION`).
   - Find out what happens today when they differ. For example: a browser with an old cached `.wasm` against a redeployed site, or a desktop player on an older checkout. 05 is making the version refusal plain; describe the result as it is when you write the guide.
   - The cache headers must make a redeploy reach every browser on its next load: `no-cache`, with revalidation, for the page, the scripts and the wasm.
   - Don't change the game for this here. If it fails badly, log it in `bugs.md` and tell the coordinator.
8. **Native players.**
   - They build from source on Arch: `scripts/setup.sh`, then `scripts/build-native.sh`. The data is their own IWAD, or the shareware `DOOM1.WAD` that `scripts/fetch-test-data.sh --only doom1` fetches.
   - They join with:
     ```
     build/native/bin/doomlegacy -iwad doom1.wad -relay game.example.org:7777 -connect CODE
     ```
     or from the menus and the console, once 05 is in.
   - This project has no Windows or macOS build. Say so.
   - Players need the same IWAD as the host. Say what happens when they don't (05 makes that message plain).
9. **The data file.**
   - The site hosts the extracted, unmodified `DOOM1.WAD` itself (data-hosting.md).
   - Say where an operator gets it: `scripts/fetch-test-data.sh --only doom1`, which checks it.
   - If the shareware archive holds a licence text, quote what it says about redistribution and name the file it is in. If it holds none, say so. Make no legal claims beyond that.
   - Registered IWADs must never be put on a public site. Players who own one pick it in the page.
   - Freedoom is an alternative (BSD-3-Clause), and data-hosting.md says how.
10. **COOP/COEP headers.** None should be needed, because the build uses no threads. Check the build flags and say so.

## In scope

### 1. `doco/browser/deploy.md`

- **A placeholders table:**
  - `game.example.org`;
  - `/srv/http/games/doom`, served at `https://game.example.org/games/doom/`;
  - `relay.example.org`, only if the relay is on another machine;
  - `you@game.example.org` for copying.

  Never use the user's real host names or paths.
- **A layout diagram and a ports table:**
  - TCP 443 and 80;
  - UDP 7777 for desktop players;
  - UDP 443 for WebTransport (optional);
  - the relay's HTTP port on 127.0.0.1 only.
- **Build the web game** on the PC.
  - The exact commands from a fresh clone: `--recurse-submodules`, the `claudeai` branch, `scripts/setup-emsdk.sh --with-ports`, `scripts/build-wasm.sh`.
  - The list of files to copy.
  - `rsync` to the server.
- **`config.js` for the site:**
  - `data` and `relay`, and the test-mode setting of §2 left off;
  - how to keep the edited copy across rebuilds;
  - a relay on another machine.
- **Apache** (Arch's `apache`, 2.4.47 or newer):
  - the modules;
  - a vhost on port 80 (the redirect and the ACME challenge) and one on 443;
  - the game's `<Directory>`, with the MIME types, compression and cache headers, consistent with data-hosting.md's example (bring it in, or link to it, without contradicting it);
  - `ProxyPass /vnet ws://127.0.0.1:PORT/vnet upgrade=websocket`, or what the relay's README says;
  - certbot on Arch, with the renewal timer and a reload hook.
- **The relay:**
  - build it with Go from `ext/vnet/relay` (native, or cross-compiled for arm64);
  - give it its own system user;
  - the WebTransport certificate copy, with a certbot deploy hook;
  - the UDP buffer sysctl, if the relay's README asks for one;
  - the systemd unit, hardened;
  - each flag explained: `-udp :7777`, `-http 127.0.0.1:PORT -trust-forwarded-for`, `-origins game.example.org` (exact, including any port), `-stats`, `-wt`, `-wt-cert` and `-wt-key`;
  - any limit raised for this game (known 5).
- **Desktop players** (known 8).
- **Check it:**
  - the `curl` checks:
    - the wasm's type and encoding;
    - the IWAD's headers;
    - the WebSocket upgrade through `/vnet`, with 101, 403 and 502 explained;
    - the relay's health endpoint, if it has one;
  - a check that the deployed page ignores `?test=1` (§2);
  - then play:
    - host in one browser and join from a second;
    - a desktop player joining by code;
    - WebTransport visible in the relay's log, or the game's `vnet: transport relay-wt` line.
- **Without TLS** (a LAN): WebSocket only, with a `ws://` relay URL in `config.js`. Say what a browser allows on a plain-http page.
- **Updating:**
  - the game: copy again, keep `config.js`, keep the builds matching (known 7);
  - the relay: a restart ends every room.
- **A troubleshooting table** for this game's own messages: the page's status line, the overlay, and the game's message boxes from 04 and 04b.

Link the guide from `README.md`, and from `building.md` and `data-hosting.md` where they mention deployment. data-hosting.md's relay section still says "until brief 05 ... `?test=1&args=-server 2`"; update it.

### 2. Test mode off on a deployed page (known 3)

- Add a `testMode` entry to `config.js`, `false` by default.
- `?test=1` and every hook it enables act only when `testMode` is `true`, **or** when the page is served from this machine (`localhost`, `127.x.x.x`, `::1`, the same `LOOPBACK` rule 04 uses). That way `scripts/serve-wasm.sh` and every existing test keep working unchanged.
- On a deployed page with `testMode: false`, `?test=1` does nothing at all, and the console says so once.
- Keep the change to one small block in `page.js`. Document it in `config.js`'s comments, data-hosting.md and deploy.md, and add it to `code-facts.md` §13.
- **Test:** a `knobs`-style case using the page's `fakehost=` hook. With a non-loopback host and `testMode: false`, `?test=1&args=-warp 1 3` starts a normal game at the title screen, not E1M3, and no test hook acts. With `testMode: true`, the hooks act.
  - Prove the case fails with the gate removed.
  - All of 04's and 04b's browser scenarios must still pass, since they run on loopback.

### 3. Validate it end to end in the container

- **Apache:**
  - Follow the guide as written, as far as a container allows. The container is not Arch: use the distribution's Apache 2.4 package, and say which one.
  - Use a self-signed certificate for `game.example.org`, mapped to 127.0.0.1 in `/etc/hosts` or by Chromium's host-resolver rule.
  - Put the game in `/srv/http/games/doom`, with data-hosting.md's IWAD settings.
- **The relay:** build it from `ext/vnet/relay` and run it with the unit's flags, under systemd if the container has it. Otherwise run the same command line by hand, and say so.
- **Play,** through Apache:
  - two browser pages over `wss://` (WebSocket through `/vnet`);
  - WebTransport, as far as a self-signed certificate allows (Chromium flags for the test only, and say which);
  - a native player through UDP 7777.

  Every machine's `-testdump` must be identical, as in 04. While 05 is not merged, start the games with a test-mode `config.js`; once it is merged, use `?host` and the invite link.
- **Run the guide's `curl` checks,** and show their output in the Outcome.
- **A script,** `tests/deploy/check-site.sh URL`, that runs the guide's checks against any site: types, encodings, cache headers, the `/vnet` upgrade, `?test=1` ignored. It is for the operator and for this validation.

### 4. Measurements (known 5 and 6)

Put them in the Outcome and the guide:
- datagrams a second and bytes a second at 2, 4 and 8 players;
- the join burst;
- the timeouts as they meet.

## Out of scope

- Brief 05's work: the lobby, the menus and the invite link.
- Music (M1).
- Windows and macOS builds.
- Docker or other web servers. A short note that Caddy or nginx work, pointing to the relay's README snippets, is enough.
- Changing vnet.
- Hosting on the user's real servers. Use placeholders only.

## Acceptance criteria

1. **AC1:** `deploy.md` exists, follows the layout of §1, uses placeholders only, and is linked from the README, `building.md` and `data-hosting.md`.
2. **AC2, test mode:** the §2 case passes, and fails with the gate removed. All of 04's and 04b's `netplay.js` scenarios pass once each, and the six other browser tests pass.
3. **AC3, the container validation:**
   - the guide, followed as written, gives a working site;
   - every `curl` check passes, with the output in the Outcome;
   - two browsers over `wss://` through Apache, and a native player over UDP, play with identical dumps, 3 runs out of 3;
   - WebTransport is shown working, or why it can't be in the container is explained.
4. **AC4:** `tests/deploy/check-site.sh` passes against the container's site and fails against a broken one. Show it with a wrong MIME type, a missing `upgrade=websocket` and `testMode: true`.
5. **AC5:** the measurements of §4 are in the guide, with what the defaults allow.
6. **AC6, after 05 is merged:** the guide is updated to 05's entry points, and the play check runs with `?host` and the invite link. If 05 merges late, the coordinator may do this step.
7. **AC7, nothing else breaks:**
   - the native build (11 warnings);
   - `demo-hash.sh` 11 of 11;
   - a fresh clone with an empty `EM_CACHE`.

## Notes

- **Git:**
  - Work on branch `browser/06-deployment-guide`, from `claudeai` at `1e58b40`. Push after each commit.
  - Never merge into `claudeai`, never touch `main`, never open a pull request, never force-push.
  - Merge `claudeai` into your branch when told.
- **Installing:** apt packages in the container are fine (Apache, certbot if wanted, openssl). Never run `playwright install`. If a network host is blocked, report it; don't work around it.
- **Never commit** game data, certificates, keys or built binaries.
- **The machine has 4 cores:** run one multi-process test at a time, and stop everything you start, including Apache and the relay.
- **Estimate:** about half of 04; mostly the guide and the validation.

## Outcome

Status: **done, 29 Nov 2026, AC6 included** (AC6 reviewed, two fix rounds, verified by the coordinator and merged; the rest merged into `claudeai` after an independent review and one fix round; the coordinator's verification is at the end; AC6 is the last section, written after 05 and M1 were merged). The implementer's report follows. Branch `browser/06-deployment-guide`; `origin/claudeai` was merged twice (the gnu17 build fix, L83, and the large-screen fix, L84), without conflicts except `bugs.md` (both sides appended rows; both kept).

**What landed**
- `doco/browser/deploy.md` (placeholders only), linked from the README, `building.md` (new section 14) and `data-hosting.md`; `data-hosting.md` corrected (a `*.wad` cache rule also caught `legacy.wad`: the guide and the example now name `doom1.wad`; the relay paragraph no longer says "until brief 05").
- `config.js` `testMode` (default `false`) and the gate in `web/page.js` (one block: `TEST = TEST_ASKED && (LOOPBACK || testMode === true)`); `code-facts.md` section 13.
- The game prints `vnet: bytes: sent B, received R` when it leaves a room (one `printf` in `src/i_vnet.c`).
- `tests/deploy/`: `check-site.sh` (operator script), `check-deploy.sh` and `run-block.py` (the guide followed in the container; adapted from jfSW's), `measure-relay.sh`.
- `tests/web/netplay.js`: scenarios `testmode`, `site`, `site-page` (the last two only with `NETPLAY_SITE`), `NETPLAY_IWAD`, `NETPLAY_KEEP_DUMPS`; the `knobs` fakehost case is served with a `testMode: true` config (otherwise the new gate would switch off the hooks that case checks; its checks are unchanged).
- Bugs: L90 (a room of 15 or more does not get going), L91 (one-record difference with shareware data and a browser guest).

**AC1.** Done (see above).

**AC2.** `testmode`: 14 checks pass (10 s); with `NETPLAY_SABOTAGE=nogate` (page.js served with the gate removed) it fails 3 checks (hooks present, `-warp 1 3` reached `callMain`, no "ignored" line). Full `netplay.js` once: 489 passed, 10 failed, all in `frozen-long` (2), `join-drop` (1) and `join-late-ready` (7). During that run another session was running `demo-hash.sh` on this machine (load average 16). The three scenarios rerun on a quiet machine: 39 passed, 0 failed. Other browser tests: `smoke` 36/0 (its first run in the chain exited 2 under the same load; rerun 36/0), `demo-page` 11/0, `persist` 12/0, `exits` 18/0, `data` 159/0, `iwad-table` 40/0. A full `netplay.js` run on a quiet machine was not repeated.

**AC3.** Ubuntu 24.04, Apache 2.4.58 (`apache2`), the guide's blocks taken as written by `check-deploy.sh` (self-signed certificate for `game.example.org`, `/etc/hosts`, relay as its own user through `setpriv`; no systemd). Default run PASS and `--ws` run PASS. Every `curl` check gave the guide's answer:
```
doomlegacy.wasm: HTTP/1.1 200 OK | Cache-Control: no-cache | Content-Type: application/wasm | Content-Encoding: gzip
doom1.wad: 200 | ETag | Cache-Control: public, max-age=86400 | application/octet-stream | gzip
curl -s --compressed .../doom1.wad | sha256sum -> 1d7d43be...c771
config.js: testMode: false, relay: 'wss://game.example.org/vnet'
/vnet upgrade: HTTP/1.1 101 Switching Protocols (403 foreign Origin; 503 relay stopped; 400 without upgrade=websocket)
127.0.0.1:8080/healthz -> ok ; 127.0.0.1:8081/stats -> {"rooms":0,...}
```
Also: 304 on revalidating the wasm, redirect on port 80, ACME path, no listing, no COOP/COEP; sizes 2,866,610 bytes wasm (1,070,694 gzip), `doom1.wad` 4,196,020 (1,773,647 gzip). Games through a test-mode copy of the site (Freedoom 1; two Chromium pages and a native player over UDP 7777, 30 s each): **3 of 3 identical dumps over WebTransport** (relay-wt, records 1069/1072/1076) and **3 of 3 over the WebSocket through Apache's `wss://`** (relay-ws), relay `/stats`: 0 rate limited, 0 dropped. WebTransport works in the container with `--webtransport-developer-mode` and the certificate's key hash given to Chromium; a real certificate needs neither. `site-page` (the deployed page): IWAD downloaded and checked through Apache, `?test=1&args=-warp 1 3` ignored (game gets only the page's own arguments), console line once.
**Caveat (L91):** the same games with the shareware `DOOM1.WAD` (the site's own data) are not identical: with a browser guest one tic's record (33 to 38) differs, all others agree (`bb` through Apache 3/3 differ, `bn` 3/3 identical). The per-tic comparison therefore uses Freedoom; everything else uses the site's `doom1.wad`.

**AC4.** `check-site.sh`: 36 checks pass on the guide's site, and it fails on each broken one (output of `tests/deploy/check-site.sh` after changing Apache's configuration or the file, then restoring it):
```
AddType text/plain .wasm:   FAIL doomlegacy.wasm: Content-Type is "text/plain", not application/wasm ...
                            FAIL doomlegacy.wasm: Content-Encoding is "", not gzip ...   (FAILED: 2)
no upgrade=websocket:       FAIL the WebSocket upgrade: 400 Bad Request: ProxyPass /vnet has no upgrade=websocket (FAILED: 1)
testMode: true in config.js: FAIL config.js has testMode: true: a link with ?test=1 hands a visitor's game any command-line arguments (FAILED: 1)
```
(A first version of the script had a pipefail race and a comment-stripping bug that dropped `wss://` URLs; both found by these runs and fixed.)

**AC5.** Measured with `tests/deploy/measure-relay.sh N` (native players, Freedoom 1 E1M1, host counters, relay defaults except `-max-members`): host datagrams a second 35 (2 players), 105 (4), 247 (8), 387 (12), 462 (14), that is 35 per other player; host bytes a second 1.2 k, 5.3 k, 22.8 k, 47.8 k, 68.7 k; a guest 35 and 770 whatever the size. Defaults (600 pps, 600 kB/s, 8 members) are enough for 8 players (41 % of pps, 4 % of bps); the defaults also suffice up to 14 players (462/s is 77 % of 600): beyond 8 only `-max-members` must be raised, `-client-pps 1000` is optional headroom; 15 and 16 players starting together stall in the game (L90; with defaults 12,227 datagrams rate limited in the stall); 15 or 16 joining one at a time were not tried. Join burst: file fragments are paced at one a tic by the game (`net_bandwidth`), so +35 datagrams/s; with an 8-player room and a late joiner the relay's frames in were median 490/s, peak 550/s (0.1 s windows), `rate_limited` 0. Room full: "cannot join room CODE on relay ...: room is full", 0.9 s, room undisturbed. Timeouts (relay 15 s session, game 15 s node, 20 s join wait, 5 s keepalive, game poll gap at most 2 s) fit together; the guide says leave them.

**AC6.** Done after 05 merged: see "AC6" below.

**AC7.** Native build: 11 warnings after the merge with the gnu17 fix; `tests/demo-hash.sh` 11 passed, 0 failed (304 s); a fresh clone of the pushed branch with an empty `EM_CACHE` (`setup-emsdk.sh --with-ports`, then `build-wasm.sh`): builds in 36 s.

**Decisions.** `<Files "doom1.wad">` instead of a `*.wad` rule; the per-tic comparison on Freedoom because of L91 (not loosened: the shareware runs are reported as failures of that comparison); `measure-relay.sh` is run with `-testnodisplay`; 16 players are reported as not working rather than measured; the page gate reuses the loopback rule with `fakehost` so that the existing tests keep their meaning; Caddy and nginx are only pointed to.

**Not tested.** Arch, certbot, systemd itself, aarch64 (cross-built only), Firefox, a real network; rooms over 14; 15 and 16 over plain UDP; the cause of L91.

### Review and coordinator verification

| Step | Result |
|---|---|
| Independent review at `d4c745e` | accept, with three small fixes: `check-site.sh` passed a `config.js` that turned test mode on in a later statement; certbot ran before Apache served port 80; the limits text said more than the table (the default `-client-pps` is enough up to 14 players). Checked and right: the gate against 16 crafted page loads through a real host name, Arch's paths and modules, `upgrade=websocket`, the systemd unit's capability and the certificate permissions, the relay flags, the cache headers, no real names in the guide. The review also diagnosed L91 (below) |
| Fix round 1 (`071c250`) | `check-site.sh` evaluates `config.js` with node (two new negative cases fail as they should); the guide starts Apache on 80, runs certbot, then adds the 443 vhost; the limits text matches the table; the nits |
| Coordinator, at `64fa223` (06 with `claudeai`'s play-test fixes merged in), clean rebuild | relay, native (11 warnings), wasm |
| `tests/deploy/check-deploy.sh` (as root: Apache 2.4.58, self-signed certificate, the relay by hand; the guide's blocks; 3 games over WebTransport and 3 over `wss://` through Apache with a native player) | PASS (128 s) |
| `netplay.js` | `testmode` 14/0, `knobs` 50/0, `ws` 13/0, `hot-join-browser` 18/0, `errors` 123/0, `hidden-joiner` 13/0 |
| Browser tests | `smoke` 36/0, `exits` 18/0, `persist` 12/0, `data` 159/0, `iwad-table` 40/0, `demo-page` 11/0, `screen-size` 24/0, `sound-rate` 9/0 |
| Other | `defaults.sh` PASS, `test-relay.sh` PASS, `demo-hash.sh` 11/11 |
| Fresh clone, empty `EM_CACHE` | wasm 47 s (`VNET=yes`), native 16 s |

**L91** (the review's diagnosis): a race when a player is added. The host has made tics past the tic that adds the player (after a stall), stores the joiner's early ticcmd in one of them (`d_clisrv.c` stores client ticcmds without checking that the player is in the game) and runs it; the tics it sends leave that player out (`cmd_player_mask`), so every other machine runs it with an empty ticcmd. With `DOOM1.WAD` the start faces 90 degrees, so one tic's angle differs and heals (absolute angles); a joiner moving or firing at that instant would differ for good. It goes to fix brief F5.

### AC6: the guide with 05's entry points (29 Nov 2026, on `claudeai` at `1f73163`: 05 and M1 merged)

**The guide (`deploy.md`).**
- The play step has no test copy of the site (`test-7f3a91c2`, `?test=1&args=`) and no paragraph about 05 being absent. It reads as a visitor plays: the host presses "Host an online game" (or opens `?host`), the room panel shows the room code and the invite link (`.../?join=CODE`; Esc frees the mouse to reach its Copy button); the others open the link, type a name and click "Click to join room CODE"; both panels then say "Players: 2 of 8"; a desktop player joins with the code; the transport lines are the same as before. The "Test mode is off" check stays, as the step before.
- Section 5 (desktop players) says which entries reach a relay: with `-relay HOST:PORT` on the command line, Multiplayer, Connect Server shows a "Room code" field, Start Server makes a room and shows its code, and the console takes `connect CODE`, `host [coop|deathmatch|altdeath] [skill] [map]` and `disconnect`; without `-relay` the menus are upstream's and do not reach the relay. The command line (`-relay HOST:7777 -connect CODE`) is what the check runs. The menus and the console are 05's code, tested by key presses in browsers (`lobby.js`), not natively, and the guide says so.
- **A real gap the new check found:** the file table and the `rsync` line did not name `lobby.js`, which 05 added and `index.html` loads. A site deployed by the guide as it stood had no host or join buttons. Fixed in the table, the `rsync` line, `data-hosting.md`'s file lists and `check-site.sh` (which now checks `lobby.js`'s type). Also fixed: `data-hosting.md` no longer says 05 is not merged; "What was checked where" describes the new play check.

**The check (`tests/web/site-play.js`, new; `check-deploy.sh` runs it).** It plays on the site's own page (`testMode: false`, the site's own `doom1.wad`), with no `?test=1` hook:
1. Chromium A opens `https://game.example.org/games/doom/?host`, types a name, clicks; the room panel must show a code and an invite link, and the link must be the page's address plus `?join=CODE`.
2. Chromium B opens the link read from A's panel, its start button must say "Click to join room CODE", it clicks.
3. A native `doomlegacy -relay game.example.org:7777 -connect CODE` (the guide's desktop-join line).
4. **How it tells the game is shared:** the panel is the game's own list of the players in the room (the game sends it to the page). Both pages must list the same three players and say "Players: 3 of 8"; B's panel must show A's room code and "You joined Alice's room"; the native log must say it joined a room; after 10 s all three are still listed, the native game is in E1M1 with a rising level time (see Fix round 1: read from its `-teststate` text), both pages are `running`, and no log has a desync, kick, relay failure or page error. The pages' transport (`relay-wt` or `relay-ws`, from the console) must be the one expected. The pages' per-tic records are not available on the site itself (they need test mode), so this check does not compare records; `check-deploy.sh` does it next to this check, through its own test-mode copy of the site (`netplay.js site`, three machines, identical records; added back in fix round 1), which plays Freedoom 1 instead of the site's shareware `doom1.wad` because of L91. `site-play.js` itself plays the site's own `doom1.wad`. The only change to the page is that `requestPointerLock` is a no-op (headless Chromium stalls with a lock, L58).
- `netplay.js site-page` is unchanged and still runs first (test mode off: `?test=1&args=-warp 1 3` ignored). The `site` scenario of `netplay.js` stays for others but `check-deploy.sh` no longer uses it. `building.md` section 14 is updated.

**Run (Ubuntu 24.04, Apache 2.4.58, the container's CPU lock held).**
- `sudo tests/deploy/check-deploy.sh` (default, WebTransport, 3 games): **PASS**, 65 ok lines; `site-play`: 48 passed, 0 failed (each game about 16 s); the relay's `/stats` after: 3 rooms, `rate_limited` 0, no queue or datagram drops. `--ws --runs 1`: PASS, `site-play` 16/0 over the WebSocket.
- The first run, before the `lobby.js` fix, failed two checks: the `rsync` line against the build's file list, and `site-play` (no host button on the page: its start button said "Click to start").

**Failure proofs** (`site-play.js` against a kept deployment, each restored afterwards):
| Change | Result |
|---|---|
| second browser opens `?join=` with one letter of the code changed (`SITEPLAY_SABOTAGE=badcode`) | 6 passed, **2 failed**: its start button names the wrong room; the panels never list two players |
| the native player given a wrong code (`nativecode`) | 11 passed, **4 failed**: no third player on either panel, the native log says `vnet: cannot ...`, a relay failure in the log |
| the second browser opens the site's address without the code (`nolink`) | 6 passed, **2 failed** |
| the host's invite link broken in the deployed `lobby.js` (`'?join='` to `'?joim='` in `inviteLink`, restored from a copy) | 5 passed, **3 failed**: the link is not `?join=CODE`, the joiner's button says "Click to start", no second player |
| the guide's `rsync` line without `lobby.js` (the first run above: the guide as it stood) | the `rsync` check and `site-play` fail (no host button) |

Not done or not tested: Arch's `httpd`, a real certificate, Firefox; the native menus and console by key presses (see above); a game of the default shareware data with per-tic records (L91; F5).

### AC6, fix round 1 (the independent review found no blocker)

1. **"The native plays on" passed for a native that never joined** (`-testdump` writes a record every gametic, title demos included; `nativecode` passed that check with `vnet: ending the network game` in the log). It now reads the native's `-teststate 0 3000` text (the game's own header line for each tic: `gamestate`, `leveltime`, `map`, `episode`) and requires at least 100 tics in the last 10 s with `gamestate=1` (a level), E1M1, a level time that rose by at least 100, the game alive, and no `vnet: ending`, `vnet: cannot` or relay-session failure in its log. AC6 point 4 above is corrected. The text file is about 120 KB a tic, so a run writes 40 to 60 MB in the temporary directory, deleted at the end; the window ends at tic 3000, which a join in the first 85 s of a game stays inside.
2. **The per-tic records are back in `check-deploy.sh`**, next to `site-play.js`: the script makes its own test-mode copy of the site (Freedoom 1, removed afterwards) and runs `netplay.js site` (two Chromium pages and a native player, every machine's `-testdump` identical). The guide does not mention the copy; its "What was checked where" says so.
3. `deploy.md`: the room panel is **under** the picture.
4. **Nits:** the menu path is Esc, New Game, Multiplayer, and Start Server opens a settings page where you choose Start; `site-play.js` checks B's transport, the joiner's panel text `You joined Alice's room`, and the room code in the native's `vnet: joined room CODE` line (the old `||` made the code check void); the stale "(or hosts)" comment is gone; native games are killed on SIGINT, SIGTERM, SIGHUP, an uncaught error and exit; a hung page ends in 15 s per `evaluate` (30 s per Playwright call) and `check-deploy.sh` wraps its node runs in `timeout`; `lobby.js` is in `building.md`'s page files. `netplay.js` and `lobby.js` have the same detached-native pattern: `bugs.md` L122 (recorded, not planned).

**Runs.** `sudo tests/deploy/check-deploy.sh` (default): **PASS**; `site-play` 51 passed, 0 failed (3 games), `netplay.js site-page` 7/0, `netplay.js site` (three machines, identical records, 3 games) 45/0. `--ws --runs 1`: PASS; `site-play` 17/0, `netplay.js site` 15/0.

**Failure proofs that changed** (against a kept deployment; restored):
| Change | Result |
|---|---|
| native given a wrong code (`nativecode`) | 11 passed, **5 failed**, including the new check "the native player is in E1M1 and its level time rises" (0 tics in the level; log `vnet: cannot`) |
| second browser with a wrong code (`badcode`) | 6 passed, 2 failed |
| the host's invite link broken in the deployed `lobby.js` (`?join=` to `?joim=`) | 5 passed, 3 failed |

### AC6, fix round 2

1. **The native's `-teststate` text could grow very large when the native was not in the room** (about 210 KB a tic in title demos; 500 MB in 78 s in a `nativecode` run), and `heads()` read it whole. The 28-byte `-testdump` record cannot replace it: its `total` word hashes `gamestate`, `leveltime` and `gamemap` (`record_tic`), and its world word is non-zero in any level, a title demo's included, so it tells a level from the title but not E1M1 from a demo. So `-teststate` stays, with three limits: `heads()` streams the file and keeps only the `tic ` header lines (never the whole text in memory); the wait for the third player stops at once when the native's log says it failed (`vnet: ending`, `vnet: cannot`, a relay-session end) or it exited, or when its state text passes 150 MB, and the native is killed then; and after a failed join nothing waits the further 10 s. A normal run writes about 60 MB (15 s in the level); a failing run writes what the native wrote before its failure line (a wrong code: it failed within a second, one tic of text, a few KB) and at most about 150 MB if the native sits silently in a title demo. The file is deleted with the run's directory.
2. `deploy.md`'s last paragraph no longer says `check-deploy.sh` "no longer compares per-tic records"; point 4 of AC6 above no longer says the comparison is "not repeated" and names the Freedoom copy and L91.

### AC6: coordinator verification (29 Nov 2026, at `402bfd8`)

An independent review of AC6 (no blocker; three should-fix and the nits, fixed in round 1), a re-review of round 1 (all fixed; one new should-fix, the native state text's size, fixed in round 2, which I read). Then a clean native, wasm and relay build, and the full default `tests/deploy/check-deploy.sh` (WebTransport, 3 games): **PASS**, 169 ok lines; `netplay.js site-page` 7 passed, `site-play.js` 51 passed, `netplay.js site` through the script's test-mode copy (identical per-tic records, three machines) 45 passed, 0 failed in each. Afterwards no `/srv/http`, no `game.example.org` line in `/etc/hosts`, no `vnet-relay` user, and no Apache, relay or game of the check running.

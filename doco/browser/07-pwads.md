# 07: PWADs in the page, and sent to joiners

## Goal

A player can add PWADs in the page (map packs, mods), as several `.wad` files or one `.zip`, and play them in single player or host a room with them. Joiners get the host's PWADs when they join, from the host through the room, and the game starts with them loaded in the host's order.

An IWAD is never sent: not by the host's slot 0, and not as a PWAD under another name (05, `bugs.md` L96).

## Read first

- `README.md`: D7, D9, D11, D14; `PROMPT.md` §0.
- The Outcomes of [03](03-data-download.md) (`web/data.js`, the IndexedDB cache, the picker, the IWAD checks) and [05](05-host-and-join.md) (`?host`, `?join=CODE`, the room panel; "no WAD transfer").
- `bugs.md` L96 and L101 (05's IWAD guard and its refusal), L62 (the game is picked by the file's name).
- `code-facts.md` §4 (the join) and §13 (the lobby).
- The code:
  - `src/d_netfil.c`:
    - `Put_Server_FileNeed` and `Get_Server_FileNeed` (the server's file list: size, name, MD5);
    - `CL_CheckFiles` and `Send_RequestFile`; the `__EMSCRIPTEN__` `|| 1` that stops a browser from downloading (brief 05);
    - `SV_SendFile`, with 05's slot-0 IWAD guard;
    - `Filetx_Ticker` (fragment size, `net_bandwidth`) and `Got_Filetxpak`;
    - `CL_Load_ServerFiles`, which adds the files at run time with `P_AddWadFile`;
  - `src/d_clisrv.c`: `CLM_download_files` in the connect loop, `cv_download_files`, `cv_SV_download_files`;
  - `src/d_net.c` `net_bandwidth` (default 3,000 bytes a second);
  - `src/w_zip.c` and `ZIPWAD` (libzip; not in the wasm build);
  - `web/page.js` (`gameArgs()`, the `/work` directory, the `?test=1` `files=` hook), `web/data.js`, `web/lobby.js`;
  - `ext/vnet/README.md`: datagrams of at most 1,100 bytes.

## In scope

1. **Adding PWADs in the page.**
   - The start screen gets a way to add PWADs: one or more `.wad` files, or one `.zip`. The page lists them in load order, with a way to reorder and remove them and to clear the list.
   - A `.zip` is unpacked by the page. The `.wad` files are taken out (with no libzip in wasm; the browser's `DecompressionStream('deflate-raw')` may be enough, otherwise a small vendored inflater with its licence). The order inside the zip is the default order. Say what happens with other files in a zip (`.deh`, `.txt`) and with nested folders.
   - Each file is checked. It must start with `PWAD` and have a lump directory inside the file. **A file that starts with `IWAD` is refused**, and so is a file whose SHA-256 is in `web/iwads.js`, whatever its name.
   - The chosen PWADs are kept in IndexedDB (03's database or a store beside it) and survive a reload. Set a size limit for the total and say why.
   - The page passes them to the game as `-file` in the list order, after the IWAD.
   - Single player works with them: a map pack's levels, a replacement texture, sprite or sound, and a `DEHACKED` lump inside a PWAD.
2. **Hosting with PWADs.** A host with PWADs loaded makes its room as 05 does. The room panel says which PWADs the room uses (names and sizes), so the person sharing the invite can tell the others.
3. **Joining a room with PWADs.**
   - Joiners get the host's PWADs over the room, through Doom Legacy's own file transfer (`PT_REQUESTFILE`, `PT_FILEFRAGMENT`): a browser may download **PWADs only**. The `|| 1` becomes a rule that lets the PWADs through and still never asks for the IWAD.
   - A file the joiner already has, with the right MD5, is not sent again: downloaded PWADs go into the same IndexedDB cache, found by MD5, and a re-join or a reload finds them.
   - **The page shows the download**: which file, its size, the progress, and a plain-words failure ("the host's map pack is 40 MB, more than this page takes"; "the host left during the download").
   - **The server side:** a host sends only files that start with `PWAD` (checked on the file's bytes, not only its slot), and refuses anything else with `SV_Send_Refuse` and a message, as 05's IWAD guard does.
   - **Load at run time, or restart with `-file`?** `CL_Load_ServerFiles` adds the files to a running game with `P_AddWadFile`. Find out whether that is enough for a PWAD that replaces textures, flats, sprites, sounds, music or `DEHACKED`, and whether the joiner then has the same state as the host (`-testdump` at the join). If it isn't, the page restarts the joiner's game with `-file` in the host's order and joins again, with the files now in the cache. Choose, and say why.
   - Native players join a browser host with PWADs as they do today (native `-file`, or a native download if `download_files` is on). A browser joins a native host with PWADs the same way, under the same rules.
4. **Transfer speed.**
   - Measure how long a 1 MB, a 5 MB and a 20 MB PWAD take to reach a browser joiner through the relay, on WebSocket and WebTransport, clean and with the default impairment.
   - `net_bandwidth` is 3,000 bytes a second by default, which would make 5 MB take half an hour. If a 5 MB file takes more than a minute, raise the file transfer's rate for browser rooms and measure again. The game must keep 35 tics a second for the players already in the room while a joiner downloads: measure that too (the room pauses during a join's savegame download; a PWAD download comes before it).
   - The join's wait for a joiner (`JOIN_WAIT_TICS`, 04b) must not end a join that is still downloading its PWADs. Say how the two interact.
5. **No `NETWORK_VERSION` change** unless the wire format changes. If it does, bump it as F4 did and say so.

## Out of scope

- `.pk3` archives (lump trees in a zip, a Doom Legacy 2 and ZDoom format), separate `.deh` and `.bex` files, and `.lmp` demos. Note what the page says when someone picks one. (`.pk3` files are taken since brief [12](12-pk3.md).)
- PWADs offered by the site in `config.js` (as `DOOM1.WAD` is, D14). Note how a later brief could add it.
- Adding a PWAD in the middle of a game (the `addfile` console command).
- Hostile peers: a host that sends a malformed WAD (`bugs.md` L43's class). Note what the joiner's checks already catch.

## Acceptance criteria

1. **AC1, the page.** A Playwright test, for example `tests/web/pwad.js`:
   - two `.wad` files and one `.zip` with two `.wad` files are added, ordered, removed and cleared; the list survives a reload;
   - the game starts with them in order: a PWAD that replaces `E1M1` and one that replaces it again, and the second one wins (`-testdump` or the level's thing count);
   - an IWAD is refused as a PWAD, by header and by a known SHA-256 under another name; a truncated file and a non-WAD are refused with plain words.
2. **AC2, a room with PWADs.** In `netplay.js` (or the new test), with a browser host and two PWADs:
   - a browser joiner with an empty cache downloads both, joins and stays in step (identical dumps, as `wt` checks);
   - a second join from the same browser downloads nothing;
   - a native joiner with the files given as `-file` joins and stays in step;
   - a browser joiner joins a native host with PWADs;
   - a joiner that asks for the IWAD (05's test variant `DL_TEST_ASK_FOR_IWAD`) is refused with a message, and a host whose PWAD slot holds a renamed IWAD refuses to send it.
3. **AC3, transfer speed**, as in scope item 4, in a table in the Outcome.
4. **AC4, the existing tests stay green:**
   - `lobby.js`, every `netplay.js` scenario with Freedoom (`DOOM1.WAD` too if F5's L116 and L117 are fixed by then; say which);
   - `data.js`, `smoke.js`, `persist.js`;
   - `test-hot-join.sh` plain and `--bots`, `test-relay.sh` clean and impaired;
   - `demo-hash.sh` 11 of 11, `asan-demos.sh` with no new site.
5. **AC5, failure proofs:** each new check fails with its change taken out (revert, run, restore), including the IWAD refusals on both sides.

**Test data:** no game data in the repository. Make the test PWADs with a script at test time from the IWAD the tests already fetch (for example a `PWAD` with a changed `E1M1` `THINGS` lump, and one padded to 20 MB for the speed test), and keep the script, not the files.

## Stop and report

- Doom Legacy's file transfer can't be made to carry a 5 MB PWAD to a browser joiner in under five minutes without a wire change bigger than F4's.
- Loading PWADs at run time leaves the joiner out of step, and a restart with `-file` would need changes well beyond the page and the join.

## Notes

- **Git:**
  - Use the branch `browser/07-pwads`, from `claudeai` (M1 and F5 merged), and push after each commit.
  - Never merge, never touch `main`, never force-push, never open a pull request.
  - Every commit ends with the two attribution lines (`PROMPT.md`). Never put model names in commits or docs.
- **Licences:** never commit a game data file, a PWAD or a built binary.
- **CPU:** the machine has 4 cores; run one multi-process test at a time.
- **Estimate:** about the size of 05.

## Outcome

Status: **done, merged into `claudeai` on 30 Nov 2026** (implemented 29 Nov 2026; one review, two fix rounds, a re-review, coordinator verification below). Branch `browser/07-pwads` from `claudeai` at `797c93a`. The play-test is the user's (steps at the end).

### What landed

- **The page** (`web/pwads.js`, new; `index.html`, `page.css`, `page.js`, `lobby.js` take small edits): "PWADs: map packs and mods" on the start screen. It takes `.wad` files and `.zip` files, lists them in load order with Up, Down, Remove and Clear list, keeps them in IndexedDB (`doomlegacy-pwads`, its own database: the list, and the bytes by MD5) and passes `-file` and the list, in order, after the IWAD. The host's map list includes the PWADs' maps. The room panel names the room's PWADs (with sizes) for a host and for a joiner. A joiner's page shows the download (file, n of m, size, percent, KB/s).
- **The game** (`src/d_netfil.c`, `d_clisrv.c`, `i_vnet.c`, `sdl/i_web.c`, `i_web.h`, `d_net.c`, `i_net.h`; all browser code behind `__EMSCRIPTEN__`, the rest small): a browser asks for the host's PWADs and only those (the `|| 1` of 05 is gone); a host sends only a file that starts with `PWAD`; the files are found in the page's store by MD5 before anything is requested; every file is checked (size limit, MD5, PWAD header) before it is loaded; files go at 400,000 bytes a second under a relay.
- **Test aids**: `tests/tools/make-pwads.py` (the test PWADs, made at test time), `-testlumps` (`src/test_dump.c`), `tests/web/pwad.js` (7 scenarios, 138 checks), `build-test-variant.sh sendany`.
- `NETWORK_VERSION` is unchanged: the wire format is the same.

### Decisions

1. **Load at run time, not restart with `-file`.** `CL_Load_ServerFiles` adds the files with `P_AddWadFile` at the title screen, before the join's savegame, and that is enough. Evidence (native, `-server 2` against a joiner with no files that downloaded `map-a.wad map-b.wad res.wad` and loaded them at run time; 875 tics): `-testlumps` printed the same file, size and hash on both machines for `E1M1`, `THINGS`, a sound (`DSPISTOL`), a sprite (`TROOA1`), a patch (`DOOR3_6`), a graphic (`TITLEPIC`) and the texture `STARTAN3` (64 wide, 144 high, one patch), and the two `-testdump` files were identical; a game without `res.wad` differs (its DEHACKED lump, the DEHACKED lump of the first version made the shotgun guy 150 (it said `Thing 3 (Imp)`; the imp is thing 12: fixed in fix round 1), changes the state), so the DEHACKED lump was applied. **Flats were not equal** (and Boom colormaps were not registered): see fix round 1. The browser joiner's dumps equal the host's in `pwad.js room` (700 records) and `native-host`; a page started with the same list equals a native game with the same `-file` order (140 records, both orders). Music was not compared (a replaced `D_` lump is only counted).
2. **Where the limit is: 64 MB of PWADs in all, 16 files** (page and game: `LIMIT_BYTES` in `pwads.js`, `WEB_PWAD_LIMIT` in `d_netfil.c`; `pwad.js limits` checks they are equal). Why: a PWAD lives in the game's memory file system (the wasm heap, which starts at 128 MB and grows) while it is loaded, and again in the page while it is read, hashed or stored; 64 MB leaves room on a phone. The runs with 20 MB PWADs worked; 64 MB itself was not run. The store as a whole is limited to 256 MB, the oldest unlisted files going first.
3. **Joining uses the host's PWADs, not the joiner's list.** A page that joins passes no `-file`; files it already has (its list is in the same store, found by MD5) are not downloaded. A joiner that has other PWADs loaded (a second game in the same page, the test hook) is refused in words if they are not the host's first ones in the host's order (`web_check_loaded`, browser only): lumps are found from the last file back, so another order is another game.
4. **Only PWADs, checked on bytes, on both sides.** Host: `SV_SendFile` reads the file's first four bytes: `IWAD` or anything but `PWAD` is refused with `SV_Send_Refuse` and a message (a native host still sends the `.deh` and `.bex` files it loaded, as upstream). The slot-0 guard of 05 stays. A browser host also never sends `legacy.wad`. Joiner: never requests slot 0 or `legacy.wad`, only plainly named `.wad` files, no more than 64 MB, then checks each file's MD5 against the host's list and its first four bytes before `P_AddWadFile`.
5. **The transfer's rate.** The default (`net_bandwidth` 3,000) is one packet a tic: 37 KB/s, not "half an hour for 5 MB" (L126). 5 MB takes 138 s there, so under a relay (every browser room) files now go at `net_file_bandwidth` 400,000 (10 packets a tic, about 370 KB/s); `-bandwidth` still sets both by hand. It is files only: raising the join's savegame too made `netplay.js join-late-ready` fail 6 of 8 (its 600 ms joiner loaded inside the 1 s limit; the unchanged build passed 8 of 8), so the savegame keeps its pace. I tried 100,000 (74 KB/s, 69 s for 5 MB), 400,000 (370 KB/s) and not higher: 400,000 is under the 64 reliable packets in flight and under a minute for 20 MB.
6. **`JOIN_WAIT_TICS` and the download.** They do not meet: the server's 20 s wait (04b) starts when the server takes a node's join request and its savegame is sent, and the PWAD download comes before the client sends that request (`CLM_download_files` before `CLM_askjoin`). While a joiner downloads, the host knows it only as a node it sends fragments to; the room does not pause for it. The joiner's own limit is a 30 s stall detector (no fragment for 30 s: "The host has stopped sending its files"); a host that goes away is caught by the node timeout first ("The host left, or can no longer be reached", 15 s measured).
7. **A zip**: `.wad` files are unpacked with `DecompressionStream('deflate-raw')` and a central-directory reader of our own (no library, no vendored inflater); stored and deflate entries, CRC-32 checked, zip64 and encryption refused with a message. Other files in a zip (`.txt`, `.deh`) are not used and are listed in a note; a `.wad` in a folder is taken by its own name (folders ignored); a `.zip` inside a zip is ignored. A `.pk3`, a loose `.deh`/`.bex` and a `.lmp` are refused with their reason. A file named like game data (`doom1.wad`, `legacy.wad`, the IWAD's own name) is renamed `pwad-...`.
8. **Not site-offered**: a later brief can add PWADs to `config.js` the way `DOOM1.WAD` is (a `pwads: [{url, name, size, sha256}]` list fetched through `DlData`'s cache into the same store, then handed to `DlPwads` as list entries).

### Acceptance criteria

| AC | Result |
|---|---|
| AC1 the page | `pwad.js page` 36/0, `refusals` 19/0, `limits` 9/0: two `.wad` files and a zip with two `.wad` files added, ordered (Up, Down), removed, cleared, kept over a reload; the game starts with them in order (`TEST: wadfile` lists `doom1.wad, legacy.wad, map-a, map-b, res`); the second E1M1 wins (`THINGS` from `map-b.wad`; reversed, from `map-a.wad`; 113 and 104 things); the page's game equals native's with the same `-file` (140 records, both orders). Refused in words: an IWAD copy under another name (SHA-256: "the game's own data (Doom shareware 1.9)"), an IWAD with one byte changed (header: "starts with IWAD"), a cut-off PWAD ("its list of 11 lumps should be at byte 55846 to 56022, past the end of the file (5000 bytes)"), two text files, a `.pk3`, `.deh`, `.lmp`, `.txt`, a cut zip, a zip with no WAD, a damaged zip; no IndexedDB: the page works and keeps nothing |
| AC2 rooms | `room` 38/0, `native-host` 8/0, `room-refuse` 23/0: a browser host with three PWADs, a browser joiner with an empty store downloads all three (progress reports for each, `DOWNLOAD/` has them), joins in progress and its dump is identical to the host's (700 records); a second join from the same browser downloads nothing (all three from the store by MD5, no `Sending`, no progress; 706 records identical); a native joiner with `-file` joins and downloads nothing (705 identical); a browser joins a native host with PWADs and downloads them (702 identical). The IWAD: the hostile joiner (`DL_TEST_ASK_FOR_IWAD`) is told "The host does not send the IWAD doom1.wad: use your own copy" by a browser host with PWADs; a host with a renamed IWAD in a PWAD slot (browser and native) refuses to send it to a browser and a native joiner ("it is an IWAD"); and a host that sends it anyway (`sendany` build) is refused by the joiner ("is not a PWAD"). More: a 70 MB pack, a file changed on the host after it listed it, a joiner with an extra PWAD, the same files in another order, `sv_download_files 0`, and a host killed during the download are each answered on the page in words |
| AC3 speed | the table below; 5 MB in 14 to 17 s, 20 MB in 55 to 66 s, the room at 35 tics a second |
| AC4 existing tests | `lobby.js` 237/0, `netplay.js` 582/0 (Freedoom; `DOOM1.WAD` not run: L116 and L117 are not fixed), `data.js` 159/0, `smoke.js` 36/0, `persist.js` 12/0, `test-hot-join.sh` PASS and `--bots` PASS, `test-relay.sh` clean and `--impair` PASS (both cases each), `demo-hash.sh` 11 of 11, `asan-demos.sh` 53 sites, 0 new. Also `test-hot-join.sh --iwad doom1.wad --server-args "-file ..."` with three PWADs: a joiner downloads them and hot-joins, 1463 records identical |
| AC5 failure proofs | below |

**Tests that changed on purpose** (`lobby.js`, `failures`, 05's rule "a browser sends and takes no files" is gone): the native host with a PWAD now has the browser joiner take it (checked: it starts with `PWAD`, 6,028 bytes, the only file that came, the host's largest datagram 1,100 bytes); the different `legacy.wad` is answered "The host does not send legacy.wad: use the same version of the game"; the hostile client's answer is the IWAD refusal's words. Nothing was loosened: each check says what is now true (L123 explains why the "no `Sending file`" checks could not be kept as they were).

### Transfer speed (AC3)

One host (a page with `pad-N.wad` in its list), a first joiner (empty store) that downloads and plays, then a second (empty store) that downloads while the host and the first play; the time is from the joiner's first to its last progress report (`PWAD_SPEED=1,5,20 PWAD_TRANSPORT=ws,wt PWAD_IMPAIR=0,1 node tests/web/pwad.js speed`; impaired: `lat=30,jit=10,loss=3,dup=2,reorder=3`). The rate is of the file's bytes. The tic rate is read from the dump files every 300 ms over the second joiner's download: average and slowest 3 s (never under 32.3 of 35 for the first joiner's slowest window; the host's under 34.6).

| Size | Transport | Link | First joiner | Second joiner | Host tics/s (avg, slowest 3 s) |
|---|---|---|---|---|---|
| 1 MB | WebSocket | clean | 2.7 s (374 KB/s) | 2.7 s | 35.0, n/a |
| 1 MB | WebSocket | impaired | 3.4 s (302 KB/s) | 3.3 s | 35.0, 35.0 |
| 1 MB | WebTransport | clean | 2.8 s | 2.6 s | 35.0, n/a |
| 1 MB | WebTransport | impaired | 3.4 s | 3.4 s | 35.1, 35.0 |
| 5 MB | WebSocket | clean | 13.8 s (371 KB/s) | 13.8 s | 34.9, 34.6 |
| 5 MB | WebSocket | impaired | 16.1 s (317 KB/s) | 16.6 s | 35.0, 34.8 |
| 5 MB | WebTransport | clean | 13.8 s | 13.8 s | 35.0, 34.9 |
| 5 MB | WebTransport | impaired | 16.4 s | 16.9 s | 35.0, 34.6 |
| 20 MB | WebSocket | clean | 55.4 s (370 KB/s) | 55.4 s | 35.0, 34.8 |
| 20 MB | WebSocket | impaired | 64.3 s | 63.2 s | 35.0, 34.6 |
| 20 MB | WebTransport | clean | 55.4 s | 55.3 s | 35.0, 34.8 |
| 20 MB | WebTransport | impaired | 66.2 s | 65.1 s | 35.0, 34.9 |

Before the change (the default 3,000 bytes a second): 1 MB 27.8 s (36.8 KB/s) and 5 MB 138.4 s measured (WebSocket, clean); 20 MB would take about 9.5 minutes (computed from the rate, not run). With `-bandwidth 100000`: 5 MB in 69 s (74 KB/s). The loopback relay is not the Internet: a real link's rate is its own. The time to be in the room after the click is the download plus 3 to 4 s. Memory was not measured.

### Failure proofs (AC5)

Each: the change taken out (page: a copy of `build/wasm/bin/pwads.js`; game: native and wasm built with the change reverted into `build/native-sab` and `build/wasm-sab`), the scenario run, the file put back. The counts are the failed checks of that run.

| Check | Taken out | Run | Result |
|---|---|---|---|
| IWAD refused by its header | `magic === 'IWAD'` made false | `refusals` | 1 failed (the file is then refused as "not a WAD", not as an IWAD) |
| not-PWAD refused | `magic !== 'PWAD'` false | `refusals` | 2 failed (two text files get through to the directory check) |
| IWAD refused by SHA-256 | the table lookup false | `refusals` | 1 failed |
| cut-off PWAD | the directory-in-file test | `refusals` | 1 failed |
| order of the list | `push` made `unshift` | `page` | 5 failed |
| the list kept over a reload | `saveList` does nothing | `page` | 13 failed |
| the list passed to the game | `args()` returns none | `page` | 13 failed |
| Up and Down | the swap removed | `page` | 3 failed |
| 64 MB limit | limit 6,400 MB | `limits` | 2 failed |
| 16 files | limit 99 | `limits` | 1 failed |
| name clash renamed | the rename removed | `refusals` | 1 failed |
| the store gives the game a file | `fetchForGame` returns false | `room` | 2 failed (it downloads again) |
| the host's check of what it sends | `if( refuse )` made `if( 0 && refuse )` | `room-refuse` | 6 failed (a renamed IWAD is sent to the browser and the native joiner; the browser joiner's own check still stops it) |
| the joiner's PWAD header check | `if( 0 )` | `room-refuse` | 1 failed (the `sendany` host's IWAD is loaded) |
| the joiner's MD5 check | `if( 0 )` | `room-refuse` | 2 failed |
| extra and misordered PWADs | `web_check_loaded` off | `room-refuse` | 2 failed |
| the size limit of a host's file | `if( 0 )` | `room-refuse` | 1 failed (the total check still refuses, with other words) |
| `sv_download_files 0` answered | the refusal removed | `room-refuse` | 1 failed |
| the IWAD guard of 05 | `if( i == 0 )` off | `room-refuse` | 2 failed (the PWAD-header check still refuses, with other words) |
| `legacy.wad` never sent | off | `lobby.js failures` | 2 failed |
| the page's store before the request | `I_Web_Pwad_Fetch` off | `room` | 2 failed |
| the file rate | `net_file_bandwidth = 0` | `speed` (5 MB) | 1 failed (138.4 s against the minute) |
| the test's own comparison | `PWAD_SABOTAGE=flip` | `native-host` | 1 failed |

### Not tested

- The 30 s stall detector (a host that keeps the connection and sends nothing; the node timeout always came first), the page's display of the download in a hidden tab, a real phone, memory use at the 64 MB limit, a real Internet link and a real relay (loopback only), `DOOM1.WAD` in `netplay.js`, music from a PWAD's `D_` lump, a `.zip` bigger than 128 MB, pk3.
- A hostile host's malformed WAD (L43's class): the joiner's checks catch a wrong size, a wrong MD5 and a missing `PWAD` header; a file with the right MD5 and header but bad lumps goes to the game's own loader. Seen once: `res.wad` made from `doom1.wad` in a game on Freedoom crashes the server (missing textures: `SKY1 not found`), which is a PWAD for another game, not a malformed one.
- Where the files are while the game runs: `DOWNLOAD/` in the memory file system stays for the page's life (a second join in the same page finds them there without the store).

### New bugs

L123 to L126 in `bugs.md` (a test that could not fail; a host with `sv_download_files 0` answered nothing; a leak in `SV_SendFile`; the rate's real value). L124 and L126's rate are fixed here.

### Play-test (the user; Arch Linux)

1. Build and a local relay (one command per block):

   ```bash
   sudo pacman -S --needed base-devel git python go sdl2 libvorbis libogg mesa glu chromium nodejs npm
   ```

   ```bash
   git fetch origin && git checkout browser/07-pwads && git submodule update --init && scripts/setup.sh && scripts/setup-emsdk.sh --with-ports && scripts/fetch-test-data.sh && scripts/build-relay.sh && scripts/build-native.sh && scripts/build-wasm.sh
   ```

   ```bash
   build/relay/vnet-relay -udp 127.0.0.1:7777 -http 127.0.0.1:7778 -origins 127.0.0.1:8000 -v
   ```

   In a second terminal: `sed -i "s|relay: ''|relay: 'ws://127.0.0.1:7778/vnet'|" build/wasm/bin/config.js && scripts/serve-wasm.sh`, then open `http://127.0.0.1:8000/`.
2. Make some PWADs to play with (they are not kept in the repository):

   ```bash
   python3 -I tests/tools/make-pwads.py testdata/doom1.wad /tmp/pw --pad 5
   ```

   Or use your own map packs and `.zip` files from idgames.
3. **Single player.** Open "PWADs: map packs and mods", press "Add PWADs..." and pick `/tmp/pw/map-a.wad` and `/tmp/pw/map-b.wad` (or a map pack's `.zip`). They appear in order; try Up, Down, Remove, Clear list, then add them again and reload the page: the list is still there. Press "Click to start", start a new game: E1M1 is the second file's (map-b has 20 imps). To see a refusal pick `testdata/doom1.wad`: "is the game's own data ..., not a PWAD".
4. **Host with PWADs.** Add `map-a.wad`, `map-b.wad`, `res.wad` and `pad-5.wad`, press "Host an online game". The room panel names the four files with their sizes. Copy the invite link.
5. **Join from another browser** (a private window or another browser has an empty store): paste the link. Under the picture: "Getting the host's PWADs: ... (n of 4), x of 5.0 MB, KB/s". It joins when it is done; leave and join again: nothing is downloaded this time (no progress line).
6. **A native player**:

   ```bash
   build/native/bin/doomlegacy -iwad testdata/doom1.wad -relay 127.0.0.1:7777 -connect CODE
   ```

   (the code from the panel): it downloads the files into `DOWNLOAD/` first, at the host's rate. Or host natively: `build/native/bin/doomlegacy -iwad testdata/doom1.wad -relay 127.0.0.1:7777 -server 1 -warp 1 1 -file /tmp/pw/map-a.wad /tmp/pw/map-b.wad` and join from the browser with `http://127.0.0.1:8000/?join=CODE`.
7. **Refusals to look at.** Add `/tmp/pw/truncated.wad`, `/tmp/pw/notawad.wad`, `/tmp/pw/cut.zip` and `/tmp/pw/damaged.zip`: each says what is wrong. Host natively with `-file` an IWAD copied under another name: the browser joiner says "The host does not send renamed.wad: it is an IWAD. Only PWADs are sent, never game data."

### Fix round 1 (the independent review)

| # | Item | What was done |
|---|---|---|
| 1 | `Got_Filetxpak` | In every build: a fragment's `size` must fit the bytes received, `position + size` the size the host listed, an end flag must equal that size (it can no longer raise `totalsize`), each byte counts once (a bitmap: a duplicate or overlapping fragment adds nothing, so a file completes whatever arrives twice), and before the join PT_FILEFRAGMENT is taken only from the server's node (`nnode == cl_servernode`). In a vnet room every member can send a datagram to every other, so before this a third member's fragments reached a joiner that was still connecting; now they are dropped (not tested: the tests have no third sender). A refused fragment fails a browser's download ("The host sent a damaged piece of map-a.wad (a fragment past the end of the file the host listed): the download was stopped."), deletes the half file, and does not reset the stall timer; a native joiner logs it and ignores the fragment. `pwad.js badfrag` (11 checks) uses the `badfrag` test build (`DL_TEST_BAD_FRAGMENT`, `-testbadfrag N`: past the end, longer than its packet, an early end flag, and one sent twice with an overlapping one). L129 |
| 2 | flats and colormaps at run time | `P_process_wadfile` now calls `R_Load_Flats` and `R_Load_ExtraColormaps` (made non-static, each frees its old list). The sectors' flat numbers are right afterwards because the joiner loads the host's files at `CLM_askjoin`, before the savegame; the savegame names no flat numbers of its own (a level's `levelflats` are made by `P_SetupLevel`, by name, through `R_FlatNumForName`, after the files are in). `-testlumps flat:NAME` resolves through `R_FlatNumForName`; `pwad.js room` compares host and joiner (it failed before: `res.wad:4096:508902d9` on the host against `doom1.wad:4096:095f2e17` on the joiner). The earlier claim that flats match was wrong. L130 |
| 3 | zip bomb | `unzip` takes a budget (the limit less what the list holds), counts unpacked bytes as they come and refuses an entry that would pass it, and refuses entries that share a local header offset; the reviewer's case (12 entries, one 60 MB stream) is made at test time (`pwad.js zips`, 8 checks: shared stream, three 30 MB entries, a list already holding 40 MB, an entry longer than it declares, a CRC-32 field gone wrong with sound data, and the same zip with the right CRC) |
| 4 | the faster rate and the ack pool | measured (5 MB, WebSocket, loss/dup/reorder as before, `lat` on every page: round trip about 200 ms and 400 ms) in the table below. The players already in the game keep their rate on average (34.9 to 35.0); the slowest 3 s of the first joiner is 32.8 at 200 ms and 28.3 at 400 ms (the control with nobody downloading: 34.6 and 33.6; an earlier control run at 400 ms alone dipped to 14.5, so the impairment alone can do it). Fragments are already low-priority packets (`PT_CANFAIL`, 6 places kept free). I tried bounding file packets by free places (a fragment needs 32 of the 64 free): it did not change the players' dips and made the download slower (70 s against 58 s at 400 ms), so it was taken out again. Nothing starves on average; the worst 3 s dips at 400 ms are 28 of 35 |
| 5 | checks that could not fail | the `|| true` line is gone (replaced by a count of the host's `TEST: file sent` lines: three files, once each). `TEST: file sent NAME to node N` (`TestDump_FileSent`, from `SV_SendFile`, printed by a game with `-testdump`) replaces the `Sending file` counts in `pwad.js` and `lobby.js` (they cannot be seen on stdout, L123); the zip's CRC-32 check has its test (damaged CRC field, sound data) |
| 6 | the DEHACKED patch | it said `Thing 3 (Imp)`, which is the shotgun guy: now `Thing 12 (Imp)`. What changed in the evidence: the page and native games with `res.wad` differ from games without it because the imps (20 of them, in `map-b.wad`'s level) have 150 hit points, not 60 |
| 7 | "n of m" | counts only the files asked of the host in this join (`via_net`); `pwad.js mixed` (12 checks): the store has `map-a.wad`, the other two come from the host and the page says "1 of 2" and "2 of 2" (before: "3 of 2", "4 of 2") |
| 8 | native behaviour | a native host built with libzip sends its `-file x.zip` again (`.zip` is allowed like `.deh` and `.bex` when `ZIPWAD` is defined; checked by `room-refuse`); the separate file and data budgets of `Filetx_Ticker` are used only when `net_file_bandwidth` is set (under a relay), so plain UDP is as before. A native zip download once: the zip arrives whole (58,653 bytes) and the joiner then waits at 100% CPU for `extra.deh`, which the host cannot open as a file: the same in the tree before 07 (`797c93a`, checked), L131. The IWAD hole of a zip is recorded with L128 |
| 9 | left behind | a file that fails its MD5 or its PWAD header, and a half file from a refused fragment, is removed from the file system (`web_discard`; `room-refuse` checks `DOWNLOAD/` is empty). The page does not restart the game module (not cheap: a module cannot be re-created without a reload): L127, with the user's effect and "reload the page" |
| 10 | the IWAD check | L128 |

**Speed rows added** (5 MB, WebSocket, first and second joiner, host and first joiner tics a second: average and slowest 3 s):

| Round trip | Link | First joiner | Second joiner | Host | First joiner (while the second downloads) |
|---|---|---|---|---|---|
| about 60 ms (the table above) | lat 30 | 16.1 s (317 KB/s) | 16.6 s | 35.0, 34.8 | 35.0, 34.9 |
| about 200 ms | lat 100 each way | 34.1 s (150 KB/s) | 33.6 s | 35.0, 34.7 | 35.0, 32.8 |
| about 400 ms | lat 200 each way | 60.7 s (84 KB/s) | 57.1 s | 34.9, 33.7 | 34.9, 28.3 |

The window of 64 reliable packets in flight and the loss limit a long round trip: 5 MB takes about a minute at 400 ms.

**Failure proofs of the round** (the change taken out, the scenario run; failed checks): zip shared entries 1 (`zips`), zip budget 2, zip CRC 1, zip inflate count 1; fragment bounds: the joiner's page crashed and the checks failed (`badfrag`, 0 passed), fragment counting 1 (the download never completes: "The host has stopped sending its files"); flats 1 (`room`); "n of m" 1 (`mixed`: "3of2", "4of2"); the file-sent line 2 (`room`); MD5 discard 1 (`room-refuse`); native zip 2 (`room-refuse`).

**Reruns** (final tree): `pwad.js` 174/0 (page 37, refusals 19, limits 9, zips 8, room 39, mixed 12, native-host 8, badfrag 11, room-refuse 26, speed 5), `lobby.js` 237/0, `netplay.js wt hot-join-browser` 31/0, `test-hot-join.sh` PASS and `--bots` PASS, `test-relay.sh` clean PASS, `demo-hash.sh` 11 of 11, `asan-demos.sh` 53 sites, 0 new. The 400 ms speed run is not bounded by the minute (the check is for the loopback link).

### Fix round 2 (the re-review)

| # | Item | What was done |
|---|---|---|
| 1 | bitmap size wrap | A listed size above 0x7FFFFFFF now stops the join in `CL_CheckFiles` (every build: "The host lists a file, map-a.wad, of 4294967293 bytes: no file is that long"), and the bitmap's size is computed in `size_t`. The reviewer's heap overflow is a test: the `badfrag` build's `-testlistsize N` lists a lying size (once the host's level runs, not to itself), and `pwad.js badfrag` has a native joiner run as the ASan build (`build/asan`, or `PWAD_ASAN`) and a browser joiner. With the fix taken out the ASan joiner prints `AddressSanitizer: heap-buffer-overflow` (the browser, which has its 64 MB plan, refuses with that message instead); with it, no report |
| 2 | savegame cap | The join's savegame (size not known) is refused past 64 MB (`SAVEGAME_SIZE_MAX`): real saves are a few MB (the hot-join saves in the tests are 36 to 40 KB; a big map with bots is well under 10 MB), 64 MB is the PWAD limit too. `badfrag` kind 5 makes the host send a savegame fragment at 0x7FFF0000: the page ends the join with "The host sent a damaged piece of ... (a fragment past the longest savegame this game takes): the download was stopped", and a native joiner prints it and ends the join. It dates from 04 |
| 3 | a native joiner that refused a fragment | `CL_Download_Refused()` is checked by the connect loop and the repair download loop; the join ends (back to the title) with the notice on the console, as the browser's does. Checked by the joiner's `-testconnectpasses` lines stopping (they go on without the check) |
| 4 | L129 | corrected, with the history |

**Failure proofs** (the change taken out, `pwad.js badfrag`; failed checks): listed size 2 (the ASan joiner reports a heap-buffer-overflow; the browser joiner's message changes to the 64 MB plan's), savegame cap 1, a native joiner's end of the join 1 (the native build with the check off keeps its connect loop going: 3 `connect passes` lines).

**Reruns** (final tree): `pwad.js` 181/0 (page 37, refusals 19, limits 9, zips 8, room 39, mixed 12, native-host 8, badfrag 18, room-refuse 26, speed 5), `lobby.js` 237/0, `netplay.js wt` 13/0, `test-hot-join.sh` PASS, `demo-hash.sh` 11 of 11, `asan-demos.sh --rebuild` 53 sites, 0 new.

### Re-review and coordinator verification (30 Nov 2026, at `892b7b9`)

**Re-review of fix round 1:** the flats fix, the zip budget, the `cl_servernode` filter and the native `Filetx_Ticker` restore held; its FLOOR4_8 repro and `zipbomb.js` (12 and 200 entries) now pass. It found the bitmap's size wrapping in uint32 (a heap overflow in a native joiner, reproduced under ASan), the join's savegame with no size cap (from 04), and a native joiner that waited for ever after a refused fragment: all three are fix round 2. Its runs: `pwad.js` 174/0, `lobby.js` 237/0, `netplay.js wt` 13/0, `speed` 5 MB at about 200 ms round trip 5/0; proofs of the fragment bounds (the joiner's page crashed) and the shared-offset refusal (1 failed). Fix round 2's three-line `CL_Download_Refused` and the size checks were read by the coordinator.

**Coordinator:** a clean native, wasm and relay build (and the `hostile`, `sendany` and `badfrag` test builds made afresh), then each test alone:

| Test | Result |
|---|---|
| `pwad.js page refusals limits zips room mixed native-host room-refuse badfrag` | 37, 19, 9, 8, 39, 12, 8, 26, 18 passed; 0 failed |
| `PWAD_SPEED=5 PWAD_TRANSPORT=wt PWAD_IMPAIR=1 pwad.js speed` | 6 passed; 16.6 s and 16.5 s; host 35.0 tics/s (slowest 3 s 34.9) |
| `lobby.js` | 237 passed, 0 failed |
| `netplay.js wt ws hot-join-browser hidden-joiner` (Freedoom) | 57 passed, 0 failed |
| `data.js`, `smoke.js`, `persist.js` | 159, 36, 12 passed; 0 failed |
| `test-hot-join.sh` plain, `--bots` | PASS, PASS |
| `test-relay.sh` (clean and impaired) | PASS |
| `demo-hash.sh` | 11 of 11 |
| `asan-demos.sh --rebuild` | 53 sites, 53 known, 0 new |
| Failure proof: `R_Load_Flats` and `R_Load_ExtraColormaps` taken out of `P_process_wadfile` | `pwad.js room` 1 failed (FLOOR4_8: `res.wad` on the host, `doom1.wad` on the joiner) |
| Fresh clone, empty `EM_CACHE` | native and wasm build with no download; `pwad.js page room` 76 passed, 0 failed |

Not run with `DOOM1.WAD` in `netplay.js` (L116, L117 open). Open after 07: L125 (a leak in `SV_SendFile`), L127 (a join's PWADs stay loaded after it ends: reload the page), L128 (an IWAD with an edited header), L131 (a native zip host's `.deh`).


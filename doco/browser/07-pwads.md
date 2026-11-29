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

- `.pk3` archives (lump trees in a zip, a Doom Legacy 2 and ZDoom format), separate `.deh` and `.bex` files, and `.lmp` demos. Note what the page says when someone picks one.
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

Status: **not started**.

# F5: A joiner's ticcmds before it is in the game (L91)

## Goal

Every machine runs the same ticcmd for every player in every tic, including the tics around the one that adds a joining player.

Today the host can run a joiner's own ticcmd for a tic that it sends to the other machines without that player. The other machines then run that player's ticcmd as empty, or as a stale one left in a reused slot.

The shareware `DOOM1.WAD`, the page's default data (D14), shows it as one tic of a different angle. A joiner that is moving or firing at that instant would leave the machines out of step for good: positions and `P_Random` differ, the consistency check repairs the joiner, and after five repairs it kicks it.

## Read first

- `bugs.md` L91, the whole entry, with the diagnosis by 06's review; L31, L35, L63, L64 and L70 (F4's and 04b's join fixes); L76 to L82 (04b's ring of tics).
- `code-facts.md` §4 (the join) and §13.
- The Outcomes of [F4](F4-hot-join-lossy.md) and [04b](04b-hidden-slow-tabs.md): the join's pause, `tic_hold`, the slot hash and the tests.
- 06's Outcome, "Review and coordinator verification", the L91 paragraph.
- The code in `src/d_clisrv.c`:
  - where the server stores a client's ticcmds into `netcmds[...][pn]` without checking that the player is in the game (about :5283);
  - `SV_Maketic`;
  - `update_player_counts` and `ticcmd_player_mask` (:4191 to :4236);
  - `SV_Send_Tics`, whose packets carry only the players in the mask (about :5397, :5415 to :5437);
  - `servertic_handler`, which copies only those players (about :5616 to :5654);
  - `D_Clear_ticcmd` (:523 to :541), which clears only `ticflags`.
- `tests/web/netplay.js` (`NETPLAY_IWAD`) and `tests/net/test-hot-join.sh` (`-testwalk`).

## What is known (check it; don't take it as given)

1. **06's review reproduced it 3 of 3 times** with `NETPLAY_IWAD=doom1.wad node tests/web/netplay.js wt`. In each run one tic (33, 34 or 35) differs, in the joiner's angle in `players` and `mobjs`.
2. **The instrumented run showed the mechanism.**
   - The host made tics 31 to 34 at gametic 31 with `cmd_player_mask` 1, player 0 only.
   - The ADDPLAYER for player 1 ran in tic 31, but the mask took the new player in only from tic 35.
   - The joiner's ticcmds had already reached the host and were stored in slot 34. The host ran tic 34 with them; the other machines ran it without them.
3. **The difference heals in one tic** because `EN_cmd_abs_angle` sets the angle from each ticcmd. Movement, buttons and `P_Random` would not heal.
4. **Freedoom never shows it.** Its E1M1 start faces 0, the same as an empty ticcmd. `DOOM1.WAD`'s start faces 90 degrees.
5. **A native joiner's timing missed the window** in 06's runs. That is luck, not safety.

## In scope

1. **A test that fails today, made first.**
   - `netplay.js` with `NETPLAY_IWAD=doom1.wad`, in the `wt` and `hot-join-browser` scenarios.
   - A joiner that is moving when it joins. Use `-testwalk FROM TO` on the joiner, starting before its first tic, so its early ticcmds are not empty.
   - Natively, `test-hot-join.sh` with a walking joiner, if the timing can be made to hit the window. 04b's `-testslowtics` or `-testimpair` may help. Find a way to make the race happen reliably, or state how often it does.
   - Show the failure before the fix with a count, for example "N of M runs differ, first at tic T in players".
2. **The fix.** Every machine treats a tic made before a player was in the game as an empty ticcmd for that player, and the server never runs a ticcmd it will not send.
   - The review proposed two ways:
     - the server clears `netcmds[btic][pn]` in `SV_Maketic` for each player not in `ticcmd_player_mask` (and does not store a client's ticcmds for such a player), and the client clears the ticcmds of the players missing from a packet's `cmd_player_mask` for each tic it copies;
     - or the server puts the joiner in the mask for every tic after its ADDPLAYER tic.
   - Choose one, say why, and keep the change small (D11). It is native netcode as well, so the same rule applies to plain UDP games.
   - Also clear a vacated slot's ticcmds on the clients. `D_Clear_ticcmd` clears only `ticflags`, so a re-joiner of a slot starts from the last player's ticcmd. 05's L86 zeroes the player struct but not `netcmds`.
3. **No `NETWORK_VERSION` change** unless the fix changes the wire format. If it does, bump the version as F4 did and say so.

## Out of scope

- L90 (15 or more players starting together).
- L73 (a slow player stops the room).
- Anything M1 does (music, in its own session, on `browser/M1-opl-music`).
- New bug numbers: L114 to L119.

## Acceptance criteria

1. **AC1, the new tests.** Each fails before the fix, with counts, and passes after it.
   - With `DOOM1.WAD`: `wt` and `hot-join-browser`, 5 of 5 each.
   - With a walking joiner: the browser and native cases, 5 of 5 each.
2. **AC2, the joins of F4 and 04b.**
   - `test-hot-join.sh`: plain, `--bots`, `--together`, `--no-force`.
   - Lossy seeds 1 to 10.
   - `--slowtics`.
   - `test-two-joiners.sh`, `test-drone.sh`, `servertic-sections.sh`, `pause-order.sh`.
   - `test-relay.sh`, clean and impaired.
3. **AC3, every `netplay.js` scenario,** once with Freedoom and once with `DOOM1.WAD`, plus `lobby.js` if 05 is merged.
4. **AC4:**
   - `demo-hash.sh` 11 of 11;
   - `bots-native-wasm.sh` identical;
   - `savegame-portable.sh`;
   - `asan-demos.sh` with no new site.
5. **AC5, failure proofs:** each part of the fix reverted makes its test fail.

## Notes

- **Git:**
  - Use the branch `browser/F5-join-ticcmd`, from `claudeai` at `e1eae6f` (05 merged), and push after each commit.
  - Never merge, never touch `main`, never force-push, never open a pull request.
- **CPU:** the machine has 4 cores; run one multi-process test at a time.
- **Estimate:** about a third of F4.

## Outcome

Status: **done, 29 Nov 2026** (an independent review, one fix round, a re-review, verified by the coordinator and merged into `claudeai`; L115 and L116 are recorded, not fixed). Branch `browser/F5-join-ticcmd`; commits `6a78d15` (tests first), `4ac8ab0` (the fix), `f633c6a` (fix round: bots, the mask), and the records.

### The fix and the choice

A tic runs an empty ticcmd (all bytes 0) for every player that was not in the game when the tic was made. `SV_Maketic` zeroes the ticcmds of players with `playeringame` false; `servertic_handler` zeroes the slot of every non-bot player when the first packet of the tic's lap arrives, so a player the packet does not name is empty and a vacated slot starts empty (`code-facts.md` section 4). 22 lines in `src/d_clisrv.c`, no wire change, `NETWORK_VERSION` stays 27.

**Why the first way and not the second** (the joiner in the mask for every tic after its add): the mask is one field for all the tics of a packet, so the second way needs a mask for each tic or a tic number of the add in the packet, a wire change, and still leaves a vacated slot stale. The first needs neither and covers the plain UDP game and the slot reuse. **What I left out of the first:** not storing a client's ticcmds for a player not in the mask. It is redundant (a ticcmd stored early and kept is sent with the player in the mask, so every machine runs the same); I tried it first and removed it. **What changed in a fix round:** the first version zeroed by `ticcmd_player_mask`; `tests/savegame-portable.sh` (bots) failed 2 of 117, because a loaded savegame leaves the mask stale, and the mask has no bots. Now by `playeringame`, and the client leaves bots' slots alone.

### Reproduction, before and after (`NETPLAY_IWAD=doom1.wad`, a walking joiner: `-testwalk 0 100000`)

| Test | Before | After |
|---|---|---|
| `netplay.js wt` | 5 of 5 differ (tic 33 to 36) | 5 of 5 identical |
| `netplay.js hot-join-browser` | 5 of 5 differ (the start joiner, tic 33 to 39) | 5 of 5 identical |
| `wt-walk` | 3 of 3 differ at tic 33 to 35; consistency fault, repair | 5 of 5 identical |
| `native-walk` | 0 of 3 (does not discriminate, see below) | 5 of 5 identical |
| `hot-join-browser-walk` | 3 of 3 (joiner tic 33 to 35, second joiner 417 to 428) | 5 of 5 identical |
| `hot-join-native-walk` | 3 of 3 (tic 374 to 380) | 5 of 5 identical |
| `test-hot-join.sh --iwad doom1.wad --together --server-args "-testrunlag 4" --client-args "-testwalk 0 100000"` | 4 of 5 (tic 36) | 5 of 5 |
| `test-rejoin.sh` (a slot used again) | 0 of 3 | 5 of 5 |

Without the host's lag a native game shows it by luck: 3 of 6 runs of `--together` with a walking joiner (tic 33 to 37). The new test-only `-testrunlag N` (the host runs its own tics N behind the ones it has made, from tic 20) makes the host have made tics past the add, as a stalled browser host has; it is what makes the native tests fail reliably. `native-walk` (a native joiner at the start) is added before the lag begins and does not discriminate; the native cases that do are `hot-join-native-walk`, `test-hot-join.sh` and `test-rejoin.sh`.

### Acceptance criteria

1. **AC1:** the six scenarios above, 5 of 5 each after the fix (65, 90, 65, 60, 90 and 70 checks passed, 0 failed), with the counts of "before" in the table. Native: `test-hot-join.sh` as above 5 of 5 (86 s).
2. **AC2:** `test-hot-join.sh` plain (57 s), `--bots` (57 s), `--together` (46 s), `--no-force` (58 s), `--lossy loss=3,dup=2,reorder=3 --seed 1 --runs 10`: 10 of 10 (581 s), `--slowtics 100 40` (60 s); `test-two-joiners.sh` (34 s), `test-drone.sh` (281 tics, 16 s), `servertic-sections.sh` (10 cases), `pause-order.sh` (285 cases); `test-relay.sh` clean (45 s) and impaired (52 s: 167 lost, 99 duplicated, 153 reordered); `test-rejoin.sh` 5 of 5 (257 s). All passed.
3. **AC3:** every `netplay.js` scenario with Freedoom: **567 passed, 0 failed** (1,544 s); `lobby.js`: 239 passed, 0 failed (485 s). With `DOOM1.WAD`: **564 passed, 3 failed (1,516 s), not met**, and not F5's: `bots` fails at the join (tic 392, 2 of 3 runs in a three-run check without F5's fix and 3 of 3 with it: `bugs.md` L116, found because this scenario had never been played with `doom1.wad`), and `hidden-local` (a speed measure in a single-player game, 3 of 4 runs without the fix) fails now and then (L117); `join-late-ready` (a timing check) failed in two earlier runs and passed in the last (L117).
4. **AC4:** `demo-hash.sh` 11 of 11 (311 s); `bots-native-wasm.sh` identical (2,800 records, 557 aim calls, 83 s); `savegame-portable.sh` 117 passed, 0 failed (577 s); `asan-demos.sh` 53 sites, 53 known, 0 new (224 s). Note: `tests/asan-known.txt` had the L10 shift sites at `g_game.c` 2209 and 2210 and they have been at 2207 and 2208 since `c9a2591`; F5 changed no line of `g_game.c`, so I moved the two lines (as `8e52209` did before).
5. **AC5, failure proofs** (`test-rejoin.sh`, 3 runs each, native builds with the part reverted): both parts reverted 0 of 3; only the `SV_Maketic` part reverted 0 of 3 (the host differs from C and B); only the client's slot clearing reverted 0 of 3 (C differs from the host at the tic after B is added: C runs A's old walking ticcmd for B). With the fix 5 of 5. The browser build with the whole fix reverted is the "before" column above.

### Added

`tests/net/test-rejoin.sh` (a host, C, A who walks and leaves, B who takes A's slot); `netplay.js` scenarios `wt-walk`, `native-walk`, `hot-join-browser-walk`, `hot-join-native-walk` and the machine options `walk` and `runlag`; `test-hot-join.sh --iwad`; game options `-testrunlag N`; `TEST: player N added/removed at gametic T` lines. New bugs: L114 (a packet after a player left, not seen), L115 (the host lagging from tic 0, probably the option's own doing), L116 (`bots` with `doom1.wad`), L117 (timing checks). Not changed: `D_Clear_ticcmd`.

### Concerns

- L116 is a real difference for a browser joining a bot game on the site's data; I did not trace it.
- The fix zeroes the ticcmds of players that leave in a resend (L114); not seen.
- `netplay.js` takes about 26 minutes a pass; AC3 is two passes and `lobby.js`.


## Fix round 1

Merged `origin/claudeai` twice (1f73163, then add3651): one conflict, in `tests/web/netplay.js` (both the walk option and M1's `music` option kept); the second merge had none. Every run below is under the shared CPU lock, with a build made after the merge of M1.

1. **`tests/asan-known.txt`:** my move was wrong (a stale `build/asan`). Back to `g_game.c` 2209 and 2210. `asan-demos.sh --rebuild`: 53 sites, 53 known, 0 new. The "since `c9a2591`" note in AC4 above is wrong; ignore it.
2. **The consistency check under `-testrunlag` is blind** (clients run ahead of the host's gametic and the server checks only tics it has run). `test-rejoin.sh` now labels its check of the logs that way; the file comparisons are what discriminate. `building.md` says so.
3. **A host that stalls instead (`-teststall MS EVERY`, new):** sleeps MS ms after every EVERYth game tic from tic 20, so the host makes several tics at once. Without the fix (`test-hot-join.sh --together`, walking joiner, `DOOM1.WAD`, 5 runs each): `70 2` 3 of 5 differ, `140 3` 2 of 5, `100 1` 3 of 5, `100 4` 1 of 5; `test-rejoin.sh` with `100 2`: 2 of 3 differ. With the lag, 3 to 4 of 5 differ without the fix (4 of 5 first, 3 of 5 in the last pass) and 3 of 3 for `test-rejoin.sh`. The stall is not more reliable, so **`-testrunlag` stays**; the stall is kept as a second hook (`HOST_HOOK="-teststall 100 2" tests/net/test-rejoin.sh`; with the fix `-teststall 100 1`: 5 of 5 identical).
4. **`bugs.md` L91** now says `playeringame`, the whole slot, and the lap reset.
5. **L115** rewritten to the facts (`netwait_handler`, no gametic check, permanent and undetected).
6. **Comments:** a bot's ticcmd is rewritten in the whole slot by `B_BuildTiccmd` (`GB_locked` is the only early return); the client now zeroes the whole slot, bots included, and `SV_Maketic` skips them only because `playeringame` is true for them. The mask version's failure in `savegame-portable.sh` checked: after `-testload` the mask is 0 with `playeringame[0]` true (a build that prints it: `mask 0 pig0 1` at maketic 2 to 6), so the human's ticcmd was zeroed every tic.
7. **The ring after a reset (nit, done):** `netcmd_tic_hash` is 16 bits, `D_Clear_ticcmd` sets `NETCMD_HASH_NONE` (0x100), and `server_cfg_handler` resets all slots when a client takes the configuration. Proof: a new `-testservertics` case (a stale ticcmd of player 1 in slot 5, a packet naming player 0 only): `servertic-sections.sh` 11 cases pass; a build whose reset does nothing fails that case (`forwardmove 50`, want 0).
8. **L116** rewritten with the reviewer's diagnosis; not fixed here.
9. `tests/deploy/check-deploy.sh`: the comment on Freedoom now says L91 is fixed; the IWAD is unchanged.

Re-run: `test-rejoin.sh` 5 of 5 (257 s); failure proofs 0 of 3 for both parts reverted, for `SV_Maketic` reverted and for the client's clearing reverted; `test-hot-join.sh --iwad doom1.wad --together` with the lag and a walking joiner: 5 of 5 (a build without the fix 2 of 5); `savegame-portable.sh --only bots` 22 passed, 0 failed; `demo-hash.sh` 11 of 11 (318 s); `netplay.js` with `DOOM1.WAD`, one run each: `wt` 13 passed, `hot-join-browser` 18, `wt-walk` 13, `hot-join-browser-walk` 18, `hot-join-native-walk` 14, none failed.

### Re-review and coordinator verification (29 Nov 2026, at `aea3cd0`)

**Re-review of fix round 1:** every finding fixed or dealt with; no new engine bug. On the two engine changes: a bot's ticcmd never comes from the server's packet (bots are not in the mask; every machine's `G_Ticker` builds it into the whole slot, `g_game.c:1767`, after the client's zeroing), and the 16-bit lap hash is read and written only in `d_clisrv.c`, never saved or sent; `NETCMD_HASH_NONE` (0x100) matches no lap. Three nits: two in `building.md` (the `-testrunlag` row's L115 sentence, no row for `-teststall`), fixed by the coordinator; and the new `-testservertics` case calls `CL_Reset_tic_ring()` itself, so no test fails if the call in `server_cfg_handler` is taken out (left as it is: the reset is one line, read in review). The re-review also ran `bots-native-wasm.sh` (identical, 2,800 records), the whole `savegame-portable.sh` (117 passed, 0 failed), `NETPLAY_IWAD=doom1.wad netplay.js wt` (13 passed) and `bots` (the L116 failure as before, at the joiner's first record, during the join's pause), and the reset proof (a build whose reset does nothing fails the new case).

**Coordinator:** a clean native, wasm and relay build, then each test alone:

| Test | Result |
|---|---|
| `tests/net/servertic-sections.sh` | 11 cases, 0 failures |
| `tests/net/test-rejoin.sh` | PASS |
| `test-hot-join.sh` plain, `--bots` | PASS, PASS |
| `test-hot-join.sh --together --iwad doom1.wad`, host `-testrunlag 4`, joiner `-testwalk 0 100000` | PASS |
| `tests/net/test-relay.sh` (impaired) | PASS |
| `NETPLAY_IWAD=doom1.wad netplay.js wt hot-join-browser wt-walk hot-join-browser-walk hot-join-native-walk` | 76 passed, 0 failed |
| `netplay.js ws hidden-joiner` (Freedoom) | 26 passed, 0 failed |
| `lobby.js` | 239 passed, 0 failed |
| `demo-hash.sh` | 11 of 11 |
| `asan-demos.sh --rebuild` | 53 sites, 53 known, 0 new; hot-join PASS |
| Fresh clone, empty `EM_CACHE` | native and wasm build with no download; `servertic-sections.sh` 11 cases |

Open after F5: L116 (a bot's pointer to a removed thing at a join: the joiner is repaired, then kicked; a fix chunk), L115 (the `PT_NETWAIT` random state without a gametic check; reachable without the hook only by reordering), L117 (timing flakes with `DOOM1.WAD`), L114.

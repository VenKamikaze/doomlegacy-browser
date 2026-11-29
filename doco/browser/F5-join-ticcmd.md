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

Status: **not started**.

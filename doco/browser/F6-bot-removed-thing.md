# F6: A bot's pointer to a removed thing (L116)

## Goal

A browser or native player that joins a game with bots stays in step with the host on the shareware `DOOM1.WAD`, the site's default data (D14), as it already does on Freedoom.

Today a bot can keep a pointer to a thing that has been removed (an item picked up, a monster gone). The host's bot goes on steering by it. A joiner's savegame cannot name a removed thing, so the joiner's bot has none. The two bots then decide differently, `B_Random` differs, and the joiner is repaired, then kicked after five repairs.

On the host it may also be a use-after-free.

## Read first

- `bugs.md` L116, the whole entry, with the review's diagnosis; L31 to L35 (F3: bots and the hot join).
- [F3](F3-bots-hot-join.md)'s Outcome: how a bot is saved and loaded at a join, and its tests.
- [F5](F5-join-ticcmd.md)'s Outcome, "Re-review and coordinator verification": `netplay.js bots` with `DOOM1.WAD` fails at the joiner's first record, during the join's pause.
- `code-facts.md` §4 (the join).
- The code:
  - `src/b_bot.h` (`bot_t`: `bestSeenItem`, `bestItem`, `closestEnemy`, `closestMissile`, `lastMobj`, and any other `mobj_t *`);
  - `src/b_game.c` (about :1101 to :1118, where the bot steers by `bestSeenItem`; where each pointer is set and cleared);
  - `src/p_saveg.c` (about :4205 `WRITE_MobjPointerID` and :4351, the bot's pointers in a savegame);
  - `src/p_mobj.c` `P_RemoveMobj`, and `src/p_tick.c` (`P_RemoveThinker`: when the memory of a removed thing is freed, and whether Doom Legacy keeps a removed thing until no pointer refers to it, as `P_SetTarget` and reference counts do in other ports).

## What is known (check it; don't take it as given)

1. **06's and F5's runs fail with `NETPLAY_IWAD=doom1.wad node tests/web/netplay.js bots`**: tic 377 to 392 differ, then a repair. A build without F5's fix fails the same.
2. **At tic 383 the only difference is bot player 2's `bbestseen`:** -2 on the host (a pointer to a thing that is no longer a live thinker) and -1 on the joiner (none).
3. **`B_Random` differs at tic 384.**
4. **Freedoom's E1M1 bot game has no such moment,** so the Freedoom bot tests pass.

## In scope

1. **A test that fails today, made first.**
   - `netplay.js bots` with `NETPLAY_IWAD=doom1.wad`: show the failure with a count, for example "N of M runs differ, first at tic T in players".
   - Natively, `test-hot-join.sh --bots --iwad doom1.wad`, if it can be made to hit the same moment. Find a way to make it happen reliably, or state how often it does.
   - Show whether the host reads freed memory: an ASan run of the host in that scenario (`asan-demos.sh`'s build, or a native ASan host with bots), or say why it cannot.
2. **The fix.** Every machine's bots hold the same pointers at every tic, and no bot holds a pointer to a removed thing.
   - The review proposed clearing the bots' pointers to a thing when it is removed (in `P_RemoveMobj`, or where the thinker is freed).
   - The other way is for the bot code to drop a pointer whose thing is no longer live, before it uses it, on every machine.
   - Choose one, say why, and keep the change small (D11). The same rule then applies to native games, demos and savegames.
   - **Demos must not change:** `demo-hash.sh` 11 of 11. Bot games are not in the demos, but check that no demo's path goes through the change. If one does, say so and stop.
   - Check the bot's other pointers too (enemy, missile, `lastMobj`) for the same flaw, and fix them in the same way.
3. **No `NETWORK_VERSION` change** unless the wire format changes. A savegame format change counts as one: if the fix changes what a savegame holds, bump the version as F4 did and say so.

## Out of scope

- L114, L115 and L117 (L117's `DOOM1.WAD` timing flakes: say if they show up, but do not fix them).
- The bots' play.

## Acceptance criteria

1. **AC1, the new tests.** Each fails before the fix, with counts, and passes after it:
   - `NETPLAY_IWAD=doom1.wad netplay.js bots`, 5 of 5;
   - the native case, if one could be made, 5 of 5.
2. **AC2, the bot joins of F3:** `test-hot-join.sh --bots` (Freedoom and `DOOM1.WAD`), `test-relay.sh --bots`, `bots-native-wasm.sh` identical, `savegame-portable.sh`.
3. **AC3, every `netplay.js` scenario** with Freedoom and with `DOOM1.WAD`. With `DOOM1.WAD`, L117's scenarios may fail on timing: say which, and how often.
4. **AC4, the rest:**
   - `lobby.js` and `pwad.js` (all);
   - `test-hot-join.sh` plain;
   - `demo-hash.sh` 11 of 11;
   - `asan-demos.sh` with no new site.
5. **AC5, failure proofs:** each part of the fix reverted makes its test fail.

## Notes

- **Git:**
  - Use the branch `browser/F6-bot-removed-thing`, from `claudeai` (07 merged), and push after each commit.
  - Never merge, never touch `main`, never force-push, never open a pull request.
  - Every commit ends with the two attribution lines (`PROMPT.md`). Never put model names in commits or docs.
- **CPU:** the machine has 4 cores; run one multi-process test at a time.
- **Estimate:** about a third of F4.

## Outcome

Status: **not started**.

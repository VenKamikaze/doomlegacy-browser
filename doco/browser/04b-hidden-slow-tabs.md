# 04b: Hidden and slow tabs, and the lossy join

## Goal

A network game keeps playing, with every machine in step, when one player is not at full speed:
- **a join over a lossy link** that today parts at one seed (L70);
- **a joiner that is slow, or far behind** when it starts: the server does not really wait for its download (L64), and a joiner more than `BACKUPTICS` (32) tics behind cannot be sent the tics it lacks (L63, L29);
- **a hidden tab** (L59): today it runs about 1 tic a second, and lockstep holds the whole room to that;
- **a frozen tab**, for a moment or for good.

Brief 04 did the same ground with every tab visible and every machine at full speed. This brief adds the cases where one machine is not. Brief 05 (the lobby) follows. It makes "switch to another tab while waiting" a normal thing to do, so a hidden tab must work by then.

## Read first

- `README.md`: D2, D4, D11, Q5.
- `bugs.md`: L70, L64, L63, L29 and L59 in full, then L31, L35 and L54 (F4's join fixes), L60 and L68.
- `code-facts.md`:
  - §4 (the join);
  - §6 (the blocking loops and their yields);
  - §13 (the vnet driver, the wake, and what 04 found about polls and gaps).
- The Outcomes of [F4](F4-hot-join-lossy.md) (the join's pause as `XD_NETWAIT`, `tic_hold`, `-testimpair`, `test-hot-join.sh --lossy --seed --runs`) and [04](04-browser-netplay.md) (`tests/web/netplay.js`, its helpers, the `errors` case that freezes a page, the poll-gap check).
- vnet's `ext/vnet/doco/integration.md`, "Hidden browser tabs", and `vnet.h` (`vnet_config.wake`). vnet is read-only.
- **The reference port's lessons, read-only.** In `/home/user/jfsw-browser/doco/browser/`:
  - `04-browser-netplay.md`, "Hidden tabs" and its Outcome's hidden-tab design and scenarios (`hidden-slave`, `hidden-thin`, `hidden-host`, `hidden-frozen`, `hidden-local`) and their failure proofs;
  - `04c-hidden-first-frame.md`: drawing changed the game state there, so a tab hidden before a level's first frame went out of step.

  jfSW is another engine with another netcode: take the method and the traps, not the code.
- The code:
  - `src/d_clisrv.c`: `SV_network_wait_timer` (:1991), its callers (:2546, :2906), `SV_network_wait_handler`, `ready_handler`, `SV_Add_Join_Waiting`, `SV_Send_Tic_Update`, `tic_hold` (:876), the `BACKUPTICS` limits (:5195, :5472), `TryRunTics` (one tic per pass for a server when more than 5 are due), `NetUpdate`;
  - `src/sdl/i_web.c` (`I_Web_Frame`, `I_Web_PassEnd`, `I_Web_Idle`), `src/sdl/i_video.c:280` (a hidden window skips `I_FinishUpdate`);
  - `src/i_vnet.c`, `web/page.js`, `tests/web/netplay.js`, `tests/net/test-hot-join.sh`, `tests/draw-independence.sh`.

## In scope

Do these in order. Each later item is easier to test once the earlier ones hold.

### 1. L70: the lossy join that parts at seed 1

- `tests/net/test-hot-join.sh --lossy loss=3,dup=2,reorder=3` fails at its default seed 1, three times in three: the players hash differs. Seeds 2 to 5 pass. A build from before 04 fails the same way. F4's verification used seeds from 1001.
- Find the first tic and the first field that differ (`tests/tools/testdump-diff.py`), and what the impairment did around the join at that seed.
- Then fix the cause. If it is the test, not the game, show that and fix the test, without loosening it.
- Proof: seeds 1 to 20, plain and `--bots`, all pass. With the fix reverted, seed 1 fails again.

### 2. L64: the server waits for a joiner's download

- `SV_network_wait_timer( 90 )` counts calls of `SV_network_wait_handler`, which happen several times a tic. So natively the wait is used up within a tic, and in the browser its length is unknown.
- Make the wait a time: tics, or `I_GetTime`. It ends when the joiner reports ready (`PT_CLIENTREADY`) or a stated limit passes, whichever comes first.
- At the limit, the joiner is dropped with a message on its screen, and on its page in the browser. The rest of the room goes on. A late joiner never makes the room wait without end.
- Say in the Outcome what the room sees while it waits, and how long the wait is measured to be: natively, and with a browser joiner.

### 3. L63 and L29: a joiner that is slow or far behind

- Today a joiner more than `BACKUPTICS` tics behind the server cannot be sent the tics it lacks, and nothing notices.
- Choose one of these and say why in the Outcome:
  - the server keeps the room paused until the joiner is within reach;
  - the joiner is sent what it lacks some other way;
  - the joiner is dropped with a message.
- Whatever you choose, a slow joiner must never diverge silently. Either it ends in step with the others, or it leaves with a message.
- **Test knobs:**
  - natively, `-testslowtics MS COUNT` makes a joiner sleep MS milliseconds in each of its first COUNT tics after loading the savegame. Check its prefix against the other `-test` arguments.
  - in the browser, Chromium's CPU throttling (`Emulation.setCPUThrottlingRate` through CDP, 4 to 6 times) on the joining page.
- `tests/asan-demos.sh`'s hot join with the ASan build (3 to 5 times slower) must still pass. That is L29's original reproduction.

### 4. L59: a hidden tab in a network game

A hidden tab gets no animation frames, and its timers run about once a second, or once a minute after five minutes. SDL clears `SDL_WINDOW_SHOWN`, so `I_FinishUpdate` returns at once. The only wait left is `I_Web_PassEnd`'s, and its timer is throttled.

- **Drive a hidden tab from the network.**
  - Set `vnet_config.wake`. The callback must not call vnet: it posts a message through a `MessageChannel`, which is not throttled. That message ends the game's yield.
  - Keep a slow timer as well (about 1 Hz is enough), for vnet's own deadlines.
- **Step what the room allows, and send at once.**
  - In a hidden tab in a network game, run every tic that is due and send this machine's tics right after.
  - Find where this machine's ticcmd is built and sent (`NetUpdate` and its callers), and check that none of it depends on drawing or on a presented frame.
  - jfSW found its input was made inside the drawing code. Here, find out; don't assume.
- **Draw nothing while hidden**, if that is cheap.
- **Only in a network game.** A hidden single-player game still pauses, as now. The same goes for a demo on the title screen.
- **A hidden host** keeps its room playing too: its joiners' datagrams wake it.
- **Drawing must not change the game state** (jfSW 04c). `tests/draw-independence.sh` shows that drawing doesn't touch the simulation; check it covers a machine that draws nothing from a level's start and through a level change. If it does not, extend it, and test both cases in a network game (§6).
- Describe the design in the Outcome and in `code-facts.md` §6 and §13.

### 5. A frozen tab

- **A short freeze:** a joiner's page stopped for 3 s, about 100 tics, which is more than `BACKUPTICS`. It catches up, and every machine agrees afterwards. This is §3's case, met in another way.
- **A long freeze:** past the server's timeout. The server drops that player with its usual message; the others go on in step. The frozen page, when it wakes, shows that the game ended.
- **A frozen host:** every joiner ends with "Server Timeout", as 04 tests for a closed host. Check it once with a frozen page.

### 6. Tests

New `tests/web/netplay.js` scenarios:

| Scenario | Machines | What it shows |
|---|---|---|
| `hidden-joiner` | browser host, browser joiner hidden once the game runs | the room's rate and agreement |
| `hidden-host` | browser host hidden, native joiner | the same |
| `hidden-thin` | as `hidden-joiner`, only every Nth wake let through (a test knob) | a quiet peer |
| `hidden-from-start` | a browser joiner hidden before its first frame | nothing drawing-dependent |
| `hidden-level-change` | a hidden joiner through a level exit (the host's `-testcmd TIC exitlevel`) | the same at the next level's first frame |
| `hidden-local` | a single-player game in a hidden tab | it still pauses: no hidden passes |
| `frozen-short` | a joiner frozen 3 s | it catches up; all agree |
| `frozen-long` | a joiner frozen past the timeout | it is dropped with a message; the rest agree |
| `slow-joiner` | a browser joiner throttled by CDP, joining in progress | it ends in step or leaves with a message (§3) |

- **Imitate a hidden tab** as jfSW did, since headless Chromium never hides a page:
  - override `document.hidden` and `visibilityState`, and dispatch `visibilitychange`;
  - stop `requestAnimationFrame`;
  - hold `setTimeout` and `setInterval` to at least 1 s;
  - leave WebSocket, WebTransport and `MessageChannel` events alone.
- **The rate:** measure tics a second on every machine over at least 30 s, starting 100 tics after the hide.
- **Native tests:**
  - `test-hot-join.sh` gains the slow-joiner case (`-testslowtics`) with a few delays;
  - the lossy runs of §1.

## Out of scope

- The lobby, room codes on screen, invite links, menus: brief 05.
- Lag cuts (sending sooner, as jfSW's 04b did): a later brief, if the play-test asks for one.
- The deployment and real certificates: brief 06.
- Changing vnet (`ext/vnet` is read-only).
- Hostile peers: L43, L66 and the bounds of the savegame loader.

## Acceptance criteria

1. **AC1, L70:** `test-hot-join.sh --lossy loss=3,dup=2,reorder=3` with seeds 1 to 20 passes all 20, and all 20 again with `--bots`. With the fix reverted, seed 1 fails.
2. **AC2, L64:** the server's wait is a time. A joiner that never reports ready is dropped at the limit with a message, and the room goes on; this is shown natively and with a browser joiner. A normal join's time is not longer than before: give the median of 5 runs before and after.
3. **AC3, slow joiners:**
   - `-testslowtics`: at least two delays, one of them putting the joiner more than 32 tics behind; 3 runs of 3 each.
   - `slow-joiner`: 3 of 3.
   - Each ends in step, or the joiner leaves with a message; never silently out of step.
   - The ASan hot join of `asan-demos.sh` passes.
4. **AC4, hidden tabs:** `hidden-joiner`, `hidden-host` and `hidden-thin` keep the room at no less than 90% of 35 tics a second, measured on the other machines, with identical dumps. 3 of 3 each. With the wake handler emptied, the rate falls well below that: the proof.
5. **AC5, nothing drawing-dependent:** `hidden-from-start` and `hidden-level-change` pass 3 of 3 with identical dumps, and `draw-independence.sh` covers both cases.
6. **AC6, single player:** `hidden-local` shows no hidden passes, and a hidden single-player game still pauses.
7. **AC7, frozen tabs:** `frozen-short` passes 3 of 3, with all machines agreeing. `frozen-long` passes 3 of 3, with the drop shown on the frozen page and the rest agreeing. A frozen host ends its joiners with "Server Timeout".
8. **AC8, failure proofs:** each new test fails with its change reverted, then passes once it is restored. Examples:
   - the wake emptied;
   - the hidden pass not sending at once;
   - the wait counted in handler calls again;
   - the slow joiner left as before;
   - drawing put back in the hidden pass;
   - the hidden pass allowed in single player.

   No test is loosened.
9. **AC9, nothing else breaks:**
   - 04's 13 scenarios pass once each, and `impaired` and `impaired-ws` 3 times;
   - every test in `tests/`, as `building.md` lists them, one multi-process test at a time;
   - the six other browser tests;
   - `demo-hash.sh` 11 of 11;
   - `asan-demos.sh` with no new site;
   - a fresh clone with an empty `EM_CACHE` builds.

## Stop and report (don't decide alone)

- A fix of §1, §2 or §3 would break demo playback (`demo-hash.sh`). The user accepts this in principle, but it needs their word and a note in the docs.
- §3's choice turns out to need a change to the savegame format or to `NETWORK_VERSION`. Breaking compatibility with older builds is accepted; say so in the Outcome and bump the version as F4 did. You don't need to stop for this.
- A hidden tab cannot be kept at 90% without changing vnet.

## Dependencies

04 (merged). Brief 05 follows.

## Notes

- **Git:**
  - Work on the branch `browser/04b-hidden-slow-tabs`, from `claudeai`, and push after each commit.
  - Never merge, never touch `claudeai` or `main`, never open a pull request, never force-push.
- **The machine has 4 cores:**
  - run one multi-process scenario at a time, and say how long each takes;
  - CPU throttling and ASan make a scenario slower: keep each under a few minutes.
- Never commit game data or built binaries. Never run `playwright install`.
- Upstream-style, small changes in the engine: `#ifdef __EMSCRIPTEN__` or new files, no reformatting (D11). A netcode fix that applies natively too is a change to upstream code: keep it small and say why it is needed natively.
- Estimate: about the size of 04.

## Outcome

Status: **done, 29 Nov 2026; the play-test is pending** (merged into `claudeai` after an independent review, two re-reviews and three fix rounds; the coordinator's verification is at the end). The implementer's first report follows, then the fix rounds. Branch `browser/04b-hidden-slow-tabs` (from `claudeai` at `3133ea3`, brief `30f2011`), commits `20bcb75` (L70 fix), `ed2aa87` (its deterministic test), `2c0be30` (the join wait, the test knobs), `28476f9` (the hidden tab, the browser scenarios), `6582a22` (test refinements) and the docs commit after them, all pushed. Nothing merged, no pull request, `claudeai` and `main` untouched, `ext/vnet` and jfsw-browser read only. No game data or binary committed.

**What changed**

- *L70 (`d_clisrv.c`, `servertic_handler`).* The cause was **not** the join's timing. The client's ring of `BACKUPTICS` tics cleared a slot when the hash of the *packet's start tic* (`tic >> 4`) differed from the slot's, so two packets of one lap whose start tics lie in different blocks of 16 (the burst a joiner that catches up gets, and a resend) cleared each other's slots, **text commands included**, after the first had told the client those tics were complete. The machines parted at tic 465, the first tic after the block 448 to 463. The hash is now the tic's own lap (`tic / BACKUPTICS`), taken per tic. F4 had read this in the code (L66, "not seen"); it is L66's first half, and probably L54.
- *L64.* The wait is a deadline in `I_GetTime` tics (`network_wait_end`, 20 s, `-testjoinwait SECONDS`). `PT_CLIENTREADY` ends it for the node (its player is added then). At the deadline `SV_Drop_Slow_Joiner` refuses the node with a message, stops its transfer and lets go of it; the client takes the refusal also while it downloads, and (fix round 1) when it is already connected: a joiner that loads just as the limit passes sends `PT_CLIENTREADY` and leaves its connect loop in one pass, so it is `CLM_connected`; the refusal of the first version was ignored there and the joiner hung (L78). The `CLM_download_done` case of the handler is never reached. A node only in `NOS_join` (a drone) is no longer waited for (L72).
- *L63, L29: no engine change.* See "§3's choice" below.
- *L59.* `vnet_config.wake = I_Web_Wake` (a message through a `MessageChannel`); in a hidden tab with a vnet context the pass's wait (`I_Web_PassEnd`, `I_Web_Idle`, `I_Web_Frame`) ends at that message, at the page becoming visible, or after 250 ms; `D_DoomLoop` does not call `D_Display` (it calls `NetUpdate`); a hidden server makes up to `BACKUPTICS/2` tics a pass. Design and what was measured: `code-facts.md` §6 and §13.
- *Tests.* New: `tests/net/test-join-wait.sh`; `-testslowtics`, `-testnoready`, `-testjoinwait`, `-testnodisplay`; `test-hot-join.sh --slowtics --server-args --client-args --expect-level-change`; a sixth case in `servertic-sections.sh`; a network stage in `draw-independence.sh`; 12 scenarios in `netplay.js` (`hidden-joiner`, `hidden-host`, `hidden-thin`, `hidden-from-start`, `hidden-level-change`, `hidden-local`, `frozen-short`, `frozen-long`, `slow-joiner` from the brief, and `hidden-host-thin`, `frozen-host`, `join-drop` added). Commands and times: `building.md` §13.
- No change to `NETWORK_VERSION` (27) or the savegame (10150): the refusal is the existing `PT_SERVERREFUSE`; a build from before this brief that is dropped for being slow ignores it in its download state and ends with "Server Timeout" 15 s later.

**Acceptance criteria**

| AC | Result |
|---|---|
| 1 L70 | `test-hot-join.sh --lossy loss=3,dup=2,reorder=3 --seed 1 --runs 20`: **20 of 20** (1,154 s), and with `--bots` **20 of 20** (1,151 s). Before: the build of `30f2011` fails seeds 1 and 6 at tic 465 (seed 1 in 2 of my 3 runs, seed 6 in 2 of 2; the brief saw seed 1 fail three times in three; one run of seed 1 on the rebuilt baseline passed). (An earlier run of mine showed seeds 5 and 6 failing: I had edited the script while the batch ran; both pass alone.) **Fix reverted:** on the final build the old hash no longer fails seeds 1 and 6 (the join wait changed the packet pattern); the proof of the revert is `servertic-sections.sh` case 6: `text command ... length 0 (want 3): FAIL` with the old hash, 6 of 6 with the new. On the first build with only this fix, seed 1 passed (the commit before the wait). |
| 2 L64 | The wait is a time. **Natively** (`test-join-wait.sh`, limit 4 s): the joiner that never says it is ready is refused 4.13 s after it started, "The server waited 4 s for your game to load, and the others could not wait longer"; the server made 37 tics meanwhile (the 31-tic window, then the room stands still), 105 in the 3 s after, and a normal joiner after it ends in step (480 records identical). **Browser** (`join-drop`, host page, native player, a browser joiner with `-testnoready`, host `-testjoinwait 4`): the page shows the message 5.0, 4.7 and 5.0 s after it started the game, the host made 65, 56 and 68 tics meanwhile, 209 in the next 6 s, host and native agree; 3 of 3. **A normal join** (median of 5): first record 0.47 s before, 0.48 s after; the end of the join's pause as the joiner executes it 0.47 s before, 0.50 s after (the pause now lasts until the joiner is ready; +0.03 s); browser joiner (room entered to first record, `connect-spin`, median of 5) 0.51 s after, 0.52 s before (brief 04). |
| 3 slow joiners | `-testslowtics`: 30 ms x 80, 60 ms x 60 (about 66 tics behind a real-time clock) and 150 ms x 30 (about 127 behind): **3 of 3 each**, all identical (1,440 to 1,467 records). `slow-joiner` (CPU throttled 6x): **3 of 3**, in step (34.2 to 34.4 tics a second over the last 20 s, first records at tics 535, 583, 530). The ASan hot join (`asan-demos.sh`, `test-hot-join.sh --bin build/asan/...`): 1,469 and 1,453 identical records, and with `--slowtics 100 20` 1,436. `asan-demos.sh`: 53 sites, 0 new (240 s). |
| 4 hidden tabs | 3 of 3 each, over 30 s from 100 tics after the hide (hidden at tic 150): `hidden-joiner` host 34.9, 34.9, 34.7 and hidden 34.7, 34.9, 34.6; `hidden-host` hidden 35.0, 34.8, 35.0 and native 34.9, 35.0, 35.0; `hidden-thin` (every 6th wake) host 34.9, 34.8, 34.8 and hidden 34.8, 35.0, 34.6 (6.5 passes a second); `hidden-host-thin` 34.9, 34.9, 34.7 and 35.0, 34.8, 34.7. Every dump identical; 1,150 to 1,170 wake-ups a window, 0 frames prepared while hidden, 38 to 39 hidden passes a second (the bound is 150). **Wake emptied:** hidden joiner 30.0 and host 30.6 tics a second (89%: the 31-tic window and a 1 s timer; not "well below"), hidden host 16.2 and 16.1 (`BACKUPTICS/2` a pass); with timers of 10 s (`NETPLAY_HIDE_MS=10000`) the room stalls: the host does not reach tic 259 in 60 s. With the wake the same 10 s timers run at 35.0 and 34.8. |
| 5 nothing drawing-dependent | `hidden-from-start`: 3 of 3 (host 35.0, 35.0, 34.9; hidden 34.7, 34.7, 34.9; identical dumps; the page's first record 26.2 to 26.6 s after its start click, most of it its own throttled timers). `hidden-level-change` (exit at tic 450, `map e1m2` at 570; rate from tic 650): 3 of 3, 35.0 and 35.0 each, identical across both level changes. `draw-independence.sh` has a network stage (a. the joiner never draws, together; b. in progress; c. the host never draws; each through `exitlevel` and the next level, `-testnodisplay`): identical 2,512 / 2,507 / 2,488 records, passed 3 times (246 s alone; 339 s with the demos). The old demo stage (`-nodraw`) did not cover a machine that draws nothing from a level's start or a level change. |
| 6 single player | `hidden-local` (a relay configured, no network game; hidden for 12 s): **3 of 3**: 0 hidden passes, 1.0, 0.9 and 1.1 tics a second (11 or 12 frames prepared: the single-player pass still draws, and `I_FinishUpdate` returns at once); shown again it returns to its old speed (34.4, 27.8, 34.1 against 34.1, 26.0, 31.9 before; the single-player page itself runs at 26 to 34 tics a second here). |
| 7 frozen | `frozen-short` (3 s): **3 of 3**, all identical, 34.6 to 35.0 tics a second from 10 s after the thaw; the room lost 100 to 118 tics (the host made 340, 361, 357 from the freeze to 10 s after the thaw against 455 to 458). `frozen-long` (20 s): **3 of 3**: the page shows "Server Timeout: the host stopped answering" (7.3 to 8.9 s after the thaw), the host and the native player go on (280 tics in 8 s) and agree for 915 to 963 tics, the frozen page agrees up to the tic it left (157 to 159). `frozen-host` (20 s): **3 of 3**, the joiner's page shows "Server Timeout" 15.1, 15.2, 15.1 s after the freeze began. |
| 8 failure proofs | below. |
| 9 nothing else breaks | 04's 13 scenarios once: **299 checks, 0 failed** (647 s); `impaired` and `impaired-ws` 3 times each: **114, 0 failed** (284 s). `smoke` 36, `demo-page` 11, `persist` 12, `exits` 18, `data` 159, `iwad-table` 40: all pass. `demo-hash.sh` **11 of 11** (295 s). Native: `test-hot-join.sh` plain, `--no-force`, `--together`, `--bots`, `--walk 330 400` pass; `test-relay.sh` clean and impaired, `--bots`, `--dedicated`, `test-relay-errors.sh`, `test-drone.sh`, `test-two-joiners.sh`, `pause-order.sh` (285), `servertic-sections.sh` (6), `savegame-portable.sh` (117 checks, 577 s), `savegame-old.sh` (12), `savegame-f3.sh` (10), `savegame-malformed.sh` (8, with the ASan build), `bots-native-wasm.sh`, `bots-level-start.sh`, `sprite-column-oob.sh` (6), `run-headless.sh --timeout 400` (206 s), `draw-independence.sh`, `asan-demos.sh` (53 sites, 0 new). A fresh clone (`--recurse-submodules`) builds natively in 9 s and the wasm with an empty `EM_CACHE` (seeded by `setup-emsdk.sh --with-ports`) in 29 s, `doomlegacy.wasm` 2.86 MB. All 12 new browser scenarios, 3 runs each: **393 checks, 0 failed** (1,591 s). |

**Failure proofs** (the change reverted or broken in a build, then restored)

| Change | Test | Result |
|---|---|---|
| the slot hash by the packet's start tic (`tic >> 4`), as before | `servertic-sections.sh` | case 6: text command length 0 (want 3): 1 failed |
| the same, in `test-hot-join.sh --lossy` seeds 1 and 6 | on `30f2011` | both fail at tic 465 (on the final build they pass: the packet pattern moved) |
| the wake emptied (`dl_wake` returns) | `hidden-joiner`, `hidden-host` | 30.6 / 30.0 and 16.2 / 16.1 tics a second, 0 wake-ups, 32 and 37 passes in 30 s: 8 failed; with 10 s timers the room stalls (the host never reaches tic 259) |
| drawing put back in the hidden pass (`hidden_pass = 0`) | `hidden-joiner` | 1,164 frames prepared while hidden: 1 failed (the rate is the same: drawing is only CPU) |
| the hidden pass allowed in single player (`I_Web_Hidden_Net` ignores the vnet context) | `hidden-local` | 12 hidden passes, 15.4 tics a second: 3 failed |
| the server's catch-up cap removed (1 tic a pass when more than 5 are due) | `hidden-host-thin` | 7.1 and 7.0 tics a second: 2 failed |
| the wait counted in handler calls again (90 calls) | `test-join-wait.sh` | refused after 0.17 s, 6 tics made, "no sooner than the limit" and the normal joiner's agreement fail: 2 failed |
| F4's hold of a joiner's tics removed (what L29 was) | `test-hot-join.sh --slowtics 150 30` and `60 60` | parts at tic 362 and 363: 2 failed each |
| drawing consumes the simulation's random numbers (`P_Random()` in `R_RenderPlayerView`) | `draw-independence.sh --net-only` | all three cases part from their first tics: FAIL |
| `I_Web_Frame` without the hidden check | `hidden-from-start` | **not detected**: the first record 28.4 s instead of 26.6 s (the page's start is throttled either way); the check is kept as read from the code (L75) |
| the hidden pass's explicit `NetUpdate` removed | `hidden-thin`, `hidden-host-thin` | **not detected**: 34.8 to 34.9 either way (`TryRunTics` already sends once per clock tic; the call keeps what `D_Display` did) |

**§3's choice: the room waits for the joiner, and a joiner that cannot be waited for is refused with a message.** There was nothing to add to the engine for a slow joiner. F4's `tic_hold` keeps the tics from the joiner's savegame on and the server makes none beyond that tic + 31 until the joiner is ready; after that the joiner is an active node and the server makes none more than 31 beyond the lowest acknowledged tic of its active nodes. So a joiner more than `BACKUPTICS` behind cannot lose a tic: the room stands still, in step, up to the limit (20 s) before it is ready and for as long as its node answers after it (15 s without a packet, `CONNECTION_TIMEOUT`). The proof is both ways: with the hold removed the slow joiner parts at once (the two failing runs above), with it 9 of 9 identical and the browser's 6x throttled joiner in step. The other two options were worse: sending the joiner something else (a second savegame) is new code in a path that took F2, F3 and F4; dropping it for being 32 tics behind would eject a player for a one-second hiccup. L63 and L29 are closed as resolved by what F4 left and what L64 completes. What it costs the room is L73 (a frozen or slow player holds everyone, up to 15 s): measured, not changed.

**The hidden tab** (`code-facts.md` §6 and §13 have the details): `vnet_config.wake` posts a message through a `MessageChannel` and calls nothing of vnet; the hidden wait ends at it, at `visibilitychange`, or at a 250 ms timer (the browser stretches it); the pass is `D_DoomLoop` without `D_Display` plus `NetUpdate`; the server's cap is `BACKUPTICS/2`. Where this machine's input is made and sent: `NetUpdate`, once per clock tic, from `TryRunTics` on every pass; `G_BuildTiccmd` reads events, not frames, so nothing depends on drawing (unlike jfSW). A client's ack is what holds the room (the 31-tic window): with the wake 39 passes a second, without it one a second and 89%. Condition: the page is hidden **and** `I_VNet_State()` is `CONNECTING` or `READY`; the page's own `document.hidden` is used, not SDL's flag (a tab hidden from the start never tells SDL, L75). A hidden single-player game or a demo has no context and waits as before.

**New bugs:** L72 (a drone counted as a joiner to wait for: fixed), L73 (a slow or frozen player stops the room up to 15 s: not changed), L74 (a thawed page says the host timed out), L75 (a tab hidden from the start never tells SDL: fixed). L70, L64, L63, L29, L59 updated; L66's first half is L70.

**Concerns and what was not tested**

- **No real hidden tab.** Headless Chromium never hides a page: the tests imitate it (`document.hidden`, `visibilitychange`, no frames, timers held to 1 s, and 10 s once). Chrome's intensive throttling (about once a minute after five minutes), the audio of a hidden tab, Firefox and Safari were not tried; the wake does not use timers, so it should hold, but the play-test must show it.
- The proof for the wake on a hidden **joiner** is weaker than the brief expects: at 1 s timers it falls to 89%, not "well below 90%", because the 31-tic window gives a 1 Hz client 31 tics a second. The host falls to 16, and 10 s timers stall the room.
- A joiner whose download legitimately takes more than 20 s (a very slow link, a huge level) is now refused; the limit is `JOIN_WAIT_TICS`. Natively a 6-bot savegame takes 0.5 s. A lost `PT_CLIENTREADY` was not injected (it is reliable and acked).
- The repair download's wait changed from 18 handler calls to `2*TICRATE` tics, and the repair path is still run by no test.
- The join's pause is now as long as the joiner's load (+0.03 s measured natively, none in a browser).
- `hidden-from-start` takes 26 s to the first record (the page's own timers at 1 s). Real Chrome may differ.
- Heap-layout dependence (L67, L68): a machine that draws and one that does not allocate differently; every comparison here was identical, which is evidence, not proof.
- `frozen-long` shows "Server Timeout: the host stopped answering" on the page that froze (L74).

**Play-test (by the user, Arch):** build (`scripts/build-relay.sh`, `scripts/build-wasm.sh`, `scripts/build-native.sh`), start a relay (`building.md` §12), host a game in one browser window, join from a second window and from the native build (`-relay 127.0.0.1:7777 -connect CODE`). Then switch to another tab with the host (or the joiner) for one minute, then for six, and back: the others must never wait, and the picture must be current at once. Join a running game from a laptop on battery or a throttled tab and see that it either plays or says why not. Pause the page in the debugger for 5 s and for 20 s.

### Fix round 1 (28 Nov 2026, after the independent review)

Commit: the one after `5239b05` ("04b fix round 1 ..."), pushed.

| Finding | Fix | Test and proof |
|---|---|---|
| 1. a joiner that is ready just as the limit passes hangs with no message | the client takes `PT_SERVERREFUSE` from its server also when `CLM_connected`; the server answers `PT_CLIENTREADY`, ticcmds and misses of a node it no longer knows with the refusal again (L78) | `test-join-wait.sh --late-ready` (relay, server `-testjoinwait 1`, joiner `VNET_IMPAIR=lat=600`): the server drops it, the joiner (1 record) gets the refusal, 105 server tics in 3 s. **Client fix reverted: FAIL**, the joiner runs on 1,364 records with 0 refusals. Browser: `join-late-ready` passes, the page shows the message 3.4 s after it started (not run with the fix reverted). The server-side repeat is **not covered**: with it removed the case still passes (the refusal was not lost); a lost refusal was not injected |
| 2. a late packet of the lap before wipes slots of this lap | tics before `gametic` are skipped in the clear, the ticcmd copy and the text commands; a packet that starts before `gametic` sets no section bit and completes only as one section (L76) | `servertic-sections.sh` case 7 (as the reviewer's sequence): without the skip `15 wrong ticcmds` and `text command length 0 (want 3)`: 2 failed. Case 5 now checks tics from 101 (tic 100 has run when the late (100,3) comes) and still tests its bits (`cl_need_tic` 103, not 131) |
| 3. a real-game proof for L70 | `test-hot-join.sh` checks the join's unpause is applied exactly once on each machine | `--slowtics 60 60 --lossy loss=3,dup=2,reorder=3`, seeds 3, 4, 5: on `5239b05` with the old hash seed 3 fails (tic 417, unpause twice on the joiner), seed 4 fails (unpause twice), seed 5 passes; on the fixed tree 3 of 3 pass, applied once on both. (With the old hash on the fixed tree they pass too: the L76 skip also removes the late stale packets, so the old hash alone is no longer a revert proof there; the reverted-hash proof is on `5239b05`.) |
| 4. a clear wake proof | scenario `hidden-joiner-2s` (page timers held to 2 s) | with the wake 35.0 and 35.0 (1,162 wakes); wake emptied, timers 2 s: **0.4 and 0.0 tics a second**, the relay session ended, 7 checks fail; timers 3 s: the host never reaches tic 252. Not the 15 tics/s the reviewer expected: the hidden client's acks come every 2 s, past the 31-tic window and the 15 s relay and node timeouts' neighbourhood, so the room stops |
| 5. nits | the check that always passed removed; `join-drop` has a lower bound ("not sooner than the limit minus 1 s": 4.7 s for 4 s); the comment in `test_dump.c` names `tests/draw-independence.sh`; `ti > end_tic`: **a real off-by-one** (the sender puts a text command below the packet's end; a text at `gametic + 32` went into the slot of the tic `gametic`), and the position of the text after a section's ticcmds was wrong when the loop stopped at the window (L77) | `servertic-sections.sh` case 8 (the slot of tic 90 overwritten with the old test: 1 failed). The position by count is read, not shown by a test |

Re-runs after the fixes: `servertic-sections.sh` 8 of 8; `test-join-wait.sh` (drop, late ready, timed join) pass; `test-hot-join.sh` plain and `--bots` pass; lossy seeds 1 to 5 **5 of 5** (289 s); the slowtics lossy case, seeds 3, 4, 5: pass, unpause once; `test-relay.sh` clean and impaired pass; `netplay.js` `hidden-joiner`, `join-drop`, `join-late-ready`, `slow-joiner`, `frozen-short`, `hot-join-browser`, `impaired`: **96 checks, 0 failed** (286 s); `demo-hash.sh` **11 of 11** (295 s). The wire protocol, `NETWORK_VERSION` and the savegame are unchanged. I agree with every finding; the only difference is the size of the effect in 4 (the room collapses, it does not fall to 15 tics a second).

### Fix round 2 (after the re-review)

| Finding | Fix | Test and proof |
|---|---|---|
| 1. the new refusal reached every dropped node, with the slow joiner's text | `SV_Drop_Slow_Joiner` marks the node (`dropped_slow`, cleared by `SV_AddNode` and `SV_Reset_NetNode`); only a marked node is answered, at most every 7 tics; a connected client takes the refusal only while its own player is not in the game (L80) | `test-join-wait.sh --timed-out` (a joiner stopped for 18 s, past the node timeout): not told "waited"; **with the round 1 code it is told: FAIL**. `frozen-long` now requires "Server Timeout" and rejects the refusal text; on the round 1 build it failed in 1 of 2 runs ("Server 1 refuses connection: The server waited 20 s..."), the first run showed "Server Timeout" (a race), on the fixed build it passes. `join-late-ready` requires that the joiner had loaded before it was refused. The ack-table load was not measured |
| 2. L76's fix made two-section packets at `gametic - 1` unusable | the start slot keeps the packet's bits while it still holds the start tic (L79) | `servertic-sections.sh` case 9 (the client at 101, (100,30) in two sections): `cl_need_tic` 101 instead of 130 without the fix, 130 with; cases 6, 7, 8 pass. The catch-up time of a joiner before and after was not measured |
| 3. nit | `test-hot-join.sh` says why `--bots` has no unpause count (the bots' randseed pause is the same net command) | comment |

Re-runs: `servertic-sections.sh` 9 of 9; `test-join-wait.sh` (drop, late ready, timed-out, timed join) and `--late-ready`: pass; `test-hot-join.sh` plain, `--bots`: pass; lossy seeds 1 to 5: **5 of 5** (290 s); slowtics lossy seed 3: pass; `test-relay.sh`: pass; `netplay.js` `frozen-long`, `frozen-short`, `join-late-ready`, `join-drop`, `hidden-joiner`, `hot-join-browser`, `impaired`: **100 checks, 0 failed** (290 s); `demo-hash.sh` **11 of 11** (299 s).

### Fix round 3

| Finding | Fix | Test and proof |
|---|---|---|
| 1. a resend completes a tic it does not carry (L81) | a packet cut at the window clears its start slot's section bits after using them | `servertic-sections.sh` case 10 (the client holds tics 100 to 101, (102,31) cut at 132, then the first section of a resend at gametic 132): `cl_need_tic` 133 (want 132) without the fix, 132 with; cases 1 to 9 pass |
| 2. `localplayer[]` never reset (L82) | `CL_Reset` sets both to 255. Checked: single player (`-warp`, `exitgame`, then `map e1m2`: the player plays again), demos (`demo-hash.sh`), the bots' level start | no test of the path itself (it needs a join from a running process); `bugs.md` L82 says brief 05 must test it |

Re-runs: `servertic-sections.sh` 10 of 10; `test-join-wait.sh` all cases; `test-hot-join.sh` plain; lossy seeds 1 to 3 **3 of 3** (175 s); `test-relay.sh`; `bots-level-start.sh`; `netplay.js` `hot-join-browser`, `frozen-short`, `impaired`: 48 checks, 0 failed; `demo-hash.sh` **11 of 11** (286 s).

### Review and coordinator verification

| Step | Result |
|---|---|
| Independent review at `5239b05` | should fix: a joiner that finished loading as the limit passed hung with no message (L78); a late packet of the lap before wiped the next lap's slots (L76, older than 04b; the new hash made a stall a silent desync). The L70 fix itself found right, and a real-game failure of the old hash found (`--slowtics 60 60 --lossy`, the join's unpause applied twice) |
| Fix round 1, re-review at `adc3508` | should fix: the repeated refusal went to every dropped node with the slow-joiner text (L80); skipping tics below `gametic` made a normal two-section packet unusable (L79). L77 read against every packet writer: it matches |
| Fix round 2, re-review at `1033abf` | merge; two small items fixed in round 3: a cut packet's start slot left complete (L81, older than 04b), `localplayer[]` never reset (L82) |
| Fix round 3 | diff read by the coordinator. Checked by hand: a single player game through E1M8's exit (`CL_Reset`, then the finale) and `map e1m1` plays on (the dumps differ from tic 62 and from tic 301 as they should; exit 0) |
| Coordinator, at `9f7fc5d`, clean rebuild | relay 1 s, native 9 s (11 warnings), wasm 13 s |
| `netplay.js`, 04b's 14 scenarios once each | `hidden-joiner` 13/0, `hidden-joiner-2s` 13/0, `hidden-host` 12/0, `hidden-thin` 14/0, `hidden-host-thin` 13/0, `hidden-from-start` 14/0, `hidden-level-change` 13/0, `hidden-local` 4/0, `frozen-short` 11/0, `frozen-long` 12/0, `frozen-host` 4/0, `join-drop` 13/0, `join-late-ready` 14/0, `slow-joiner` 9/0 |
| `netplay.js`, 04's | `ws` 13/0, `hot-join-native` 14/0, `hot-join-into-browser` 14/0, `impaired-ws` 19/0, `errors` 123/0, `knobs` 50/0 |
| Native network tests | `servertic-sections.sh` 10/10; `test-join-wait.sh` (drop and timed join, `--late-ready`, `--timed-out`) PASS; `test-hot-join.sh` and `--bots` PASS; lossy seeds 1 to 5: 5 of 5; `--slowtics 60 60` lossy seed 3 and `--slowtics 150 30` PASS; `test-relay.sh`, `test-relay-errors.sh`, `test-drone.sh`, `test-two-joiners.sh` PASS |
| Other tests | `draw-independence.sh --net-only` PASS (245 s), `bots-level-start.sh` PASS, `demo-hash.sh` 11/11, web `smoke` 36/0, `demo-page` 11/0, `persist` 12/0, `exits` 18/0 |
| Fresh clone, empty `EM_CACHE` | wasm 32 s, `VNET=yes`; native 9 s |

The run took 62 minutes, one test at a time. Not run here (the implementer's runs cover them): 3 runs of each new scenario, seeds 6 to 20, `asan-demos.sh`, `savegame-portable.sh`.

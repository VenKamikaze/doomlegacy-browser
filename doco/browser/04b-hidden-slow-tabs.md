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

Status: **not started**.

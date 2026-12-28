# F8: Out of step in the middle of a fight (L115, L149 to L156)

## Goal

Players who joined at the start, or later, or were repaired, stay in step with the host, whatever they fight and however each machine is set up.

The user's report (28 Dec 2026): three players, the host in the browser with the OpenGL renderer, co-op in `rspnhell.wad` (Respawned: Back from Hell). On MAP03, in a fight, several pauses and then "Consistency failure ... Kick node 2". The host's console log shows four repairs of one player within 100 tics, and both others repaired once on MAP01.

## What was wrong

1. **Revenants' homing missiles were timed by a counter that each machine kept for itself (L149).** They turn, and leave smoke, one tic in four, and the smoke draws random numbers. A join or a repair did not hand the counter over, so such a player was wrong three times in four, and nothing showed until a revenant fired. Each repair gave another wrong value: several pauses, then the kick. It is the one cause here that explains the repeated repairs of the report. The log holds no state of the game, so it cannot prove it.
2. **A repaired player was repaired again for what it had sent before (L154).** Also a pause, for nothing, and it counts towards the kick.
3. **A text command after a long run of tics was thrown away, and the client went on without it (L155).** After a hiccup of a second or less.
4. **The start of a game could leave a player waiting for ever, and the others with it (L156)**, or give a player the random state of before the start (L115).
5. **What one machine shows changed the game**: OpenGL (L150: 12 of 89 maps, among them MAP05, 06, 08 and 09 of this mod) and the chase camera (L153).
6. Memory that was never set (L151), and a missile linked in another place after a join (L152). No desync of the simulation was seen from either.

## What was done

See the rows in `bugs.md`. `NETWORK_VERSION` is **30**: the packets are the same, but a build from before this runs a game differently. **The page and the desktop game must be rebuilt together.**

`src/test_dump.c`: `-testarm`; `-testdump` hashes the missiles' counter in a net game, and `-teststate` prints the sector of each subsector.

## Tests

`tests/net/soak-party.py`: a host and two joiners who play with all weapons, each over its own link with delay, jitter and loss. Every tic must be the host's.

| Scenario | Before | After |
|---|---|---|
| `start`: jitter 400 ms at the start | 2 of 6 | 32 of 32 |
| `late`: the third player comes 12 s later, MAP24 | 0 of 6 | 14 of 14 |
| `repair`: put out of step twice, repaired no more than twice | 1 of 4 | 14 of 14 |
| `settings`: chase camera, view height and so on differ | 3 of 4 | 14 of 14 |
| `renderer`: the host draws with OpenGL, MAP14 | 0 of 4 | 4 of 4 |
| `rspnhell.wad` MAP03, delay 150 to 230 ms, 2 % lost: `late`, `repair`, `settings` | not run so | 18 of 18 |
| the same over MAP02 to MAP05, 140 s; and `renderer` on MAP05 | not run so | 4 of 4 |

`late` fails before in every run because the dump now holds the missiles' counter; without that it depends on a revenant firing. The mod was run on Freedoom 2, not on `doom2.wad`.

`servertic-sections.sh` has a case for L155.

## Not done

- A player who is kicked still has to join again by hand.
- Not tried on real phones and networks.

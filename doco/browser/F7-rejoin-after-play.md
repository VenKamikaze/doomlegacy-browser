# F7: Joining again after a long game (L144 to L147)

## Goal

A player who loses the connection in the middle of a co-op game, and joins again, is in step with the host and stays so.

The user's report (28 Dec 2026): desktop host, a phone in the browser; the phone changed to WiFi during the game, played on for a minute or two, froze, lost the connection, joined again, and was out of step at once.

## What was wrong

1. **The savegame of the join did not hold all that the simulation reads (L144).** This is the reported desync. The order of the game's lists of things decides who draws the next random number. It changes as monsters wake, move and die, so a join at the quiet start was fine and one after a minute of shooting was not.
2. **The repair could not repair (L145).** A small difference became garbage.
3. **A new game at the address of the old one froze the room (L146).** The relay gives a freed address out again at once: a page that is loaded again and joins within 15 s has it.
4. **The host used 255 as a player's number after a quit (L147).**

## What was done

- `src/p_saveg.c`: the section `SYNC_order`, at the end of the savegame: the class-lists, the sectors each thing touches, the order in blocks and sectors where it is not the loader's own, the players' bodies, the spawn index, the switches, and in a savegame for a client the host's `gametic`. Every number is checked when it is read. A savegame without the section still loads.
- `src/d_clisrv.c`: the savegame repair at the first fault, between two tics and from the savegame's own tic; `PT_ASKINFO` from a node of the game; the guard in `SV_Maketic`.
- `NETWORK_VERSION` is **29**: a build from before this and one from after it refuse each other. **The page and the desktop game must be rebuilt together.**
- `src/test_dump.c`: `-testplay` and `-testdesync`; `-testdump` hashes the order of the lists too.

## Tests

| Test | Before | After |
|---|---|---|
| `soak-rejoin.py --play 100`, E1M1, a rejoin after 3 s and after 20 s | 2 of 8 | 12 of 12 (90 s of play) |
| `soak-rejoin.py --same-port --gap 1` | 0 of 3 | 4 of 4 |
| `soak-rejoin.py --desync 1` | the client got a garbage state | 4 of 4 repaired |
| 12 other maps of the three test IWADs, skill 3 to 5, 40 s of play | not run | 12 of 12 |
| `lobby.js rejoin-after-play`: a desktop host; a page plays for a minute, stands still for 20 s, loses the connection, joins again in the same page; then a new page has its address | the host froze at the last step | 10 checks pass |
| `savegame-malformed.sh`: six kinds of bad data in the new section | | refused, no sanitizer report |

## Not done

- **A phone that changes its network loses the game.** Its WebSocket or WebTransport session belongs to the old network, and a vnet session that is lost is final (`ext/vnet/doco/integration.md`, "What to do on FAILED"): the player has to join again. A page that joins again by itself would be a feature of its own. Not tried with a real phone.
- The others wait up to 15 s (since 1 Jan 2027: 8 s) while a lost player is timed out (`deploy.md`, "Time-outs").

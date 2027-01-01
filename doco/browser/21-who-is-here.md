# 21: Who is in the room

**Goal.** A player who leaves is gone at once, for everybody, and each player can see how good the connections are. Asked for by the user (1 Jan 2027), with vnet 0.9.0. Before, a closed tab was noticed after 15 seconds, and a lockstep game stands still for that long.

`ext/vnet` is `5120bdc` on vnet's `claude` branch: 0.9.0, **not released** (no tag, not in `main`). Its API may still grow.

## What it does

- **A closed or reloaded tab is noticed in a fraction of a second.** The page says goodbye (`pagehide`), the relay tells the others, and the host takes the player out. The same when a player closes the tab while the room waits for its join.
- **When the host leaves, the match ends at once.** The page says "The host left, so the game is over." and does not try to join again, because that room cannot go on.
- **A new player who gets the address of one who left** is known to be another player. Before, this was a guess.
- **Ping.** The **Room** drawer has it after the names ("Alice (host), Bob 45 ms"). Each player has a connection to the host only, so the host sees everybody's and a joiner sees the host's.
- **Why a connection is not direct**, in a few words, below "Direct connections" in the same place. Nothing is said to those who turned it off themselves.
- **In the game, also natively:** `netinfo` in the console prints all this, and `netstat 1` shows the pings in the picture.

**The relay and the page both need 0.9.0 for this.** With an older one of either, everything works as before (15 seconds). The old timeouts and guesses are all still there, because a lost WiFi or a dead machine says no goodbye: that took about 15 to 20 seconds, and takes about 8 since the host waits less (`bugs.md` L73).

`NETWORK_VERSION` is the same: older native games can play in these rooms.

## The details

- **`src/i_vnet.c`**, `vn_look_at_members`: after each `vnet_poll` it takes vnet's events. Each node remembers which stay (the member's id) it was made for. A departure becomes a `PT_NODE_TIMEOUT` packet to ourselves, with the reason (`NODE_LEFT`, `NODE_LOST`), so the game drops the player as it always did, only sooner and without waiting for acknowledgements.
- **That packet comes before anything from the network** (`Net_Self_Waiting`), and nothing more is sent to a node whose machine is gone. So nothing of the old connection reaches the next player at that address.
- **A datagram can be overtaken by the notice.** For 2 seconds after a departure, one from that address makes no new node until somebody has come there.
- **The host is always `10.0.0.1`**, and the relay never gives that address to anyone else. A joiner in a room without it is told so (also one that is only joining).
- **`src/net_info.c`** has the pings, the paths and the reasons, for the page (`Module.dlNetPeers`), `netinfo` and `netstat`. They are only shown: vnet's reason is a best guess, and the game decides nothing by it.
- **`dl_page_leaves`** (`src/sdl/i_web.c`) is what the page calls in `pagehide`. It leaves the room and returns; the game finds out at its next poll, if there is one. When a browser only puts a page away and brings it back, a joiner's page joins again by itself ([15](15-rejoin.md)), and a host is told that the page had left the game.

**The ping** goes from game to game and back, so it includes up to a frame of each. It is smoothed: after a level has loaded it starts too high and takes some seconds to settle. It is not vnet's round trip to the relay, which `netinfo` prints on a line of its own.

## Tests

`node tests/web/members.js` (`--list`; `MEMBERS_TRANSPORT=wt` for WebTransport), with the host in a page:

| Scenario | Checks |
|---|---|
| `tab` | a tab is closed: the host drops the player, the others play on. A native game is killed: the timeout, as before |
| `reload` | a player loads the page again three times and joins again each time, then goes to another address |
| `host-leaves` | the host closes the tab, or uses Leave game: a page and a native player are told at once, and nobody tries again |
| `takes-place` | five players one after the other at the same address, each joining as the one before leaves |
| `join-gone` | a tab is closed in the middle of its join: the room goes on |
| `put-away` | `pagehide` and `pageshow` as for a page that is put away and brought back |
| `ping` | round trips, paths and reasons on the page; no IP address is shown |
| `old-relay` | this page on a relay of vnet 0.8.0 (`MEMBERS_OLD_RELAY`): all of it works, with the old timeouts |
| `old-game` | a native game from before this change (`MEMBERS_OLD_GAME`) in the room |

Each also compares every tic of every machine with the host's.

**Not tested:** Firefox (not on the test machine), a real network, and a browser that really puts a page with a game away (the events are made by the test).

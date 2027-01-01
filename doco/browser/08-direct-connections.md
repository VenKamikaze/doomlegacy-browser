# 08: Direct connections between browsers (vnet 0.6.0)

**Goal.** Two browsers in a room exchange the game's datagrams straight with each other over a WebRTC data channel, not through the relay, when both players allow it and their networks let them. Asked for by the user (27 Dec 2026), for testing before vnet 0.6.0 is tagged.

## What it does

- `ext/vnet` was vnet's `claude` branch at `6f89282` (0.6.0, untagged); it was 0.7.0 from [14](14-public-rooms.md) on, 0.8.0 (`4db2b9e`) for the STUN server below, and 0.9.0 since [21](21-who-is-here.md). The build needed no change: both makefiles take every `ext/vnet/src/*.c`.
- **The player decides.** A direct connection shows the players each other's IP address, which the relay hides. The start screen and the room panel have a box that says so. The choice is kept in `localStorage` (`dlDirect`) and acts at once, also in the middle of a game (`vnet_set_direct`).
- **`config.js`**: `direct` is what a player who has not chosen gets: `'on'`, `'off'` (also when missing, or anything unknown) or `'never'`. `stun` is the STUN server (`''`: vnet's default, Cloudflare's; `'none'`). **The file as shipped says `'on'` for this test**; decide what a public site should have before the merge. A site keeps its own `config.js` (`deploy.md` section 2), so it needs the field added.
- **The relay's STUN server (vnet 0.8.0).** A browser does not tell a page its address in the local network, so two players at home in different subnets found no direct way. A relay there with `-stun` and `-stun-lan` is a STUN server that sees those addresses; the pages ask the relay for it by themselves, and use it besides `config.js`'s `stun`, also with `'none'`. The other players with direct connections on then learn the local address too: the boxes say so. The game needed no change; [`deploy.md`](deploy.md#direct-connections-at-home) has the relay's settings.
- **Doom Legacy is a star**: a joiner talks only to the host. So each joiner has one path that can be direct, and the host has one for each joiner. Native players stay on the relay.
- The room panel says which path is in use ("Connected directly.", "Direct to 1 of 2, the rest through the relay.") and, if it is not direct, the likely reason ([21](21-who-is-here.md)), and the log has `vnet: path to 10.0.0.2:5029: direct` and, when the room is left, a line with the counters of direct datagrams.
- The game needs nothing for it: vnet picks the path and falls back to the relay by itself.

## Tests

| Test | Checks |
|---|---|
| `node tests/web/netplay.js direct` | browser host, browser and native joiner: the browsers' datagrams go directly (vnet's own counters), the native player's through the relay, and every machine's state is the same in every tic |
| `... direct-hot-join` | a join in progress with a direct connection, both sides impaired (loss, duplicates, reordering) |
| `... direct-toggle` | the box unticked and ticked again during a game: relay, then direct again |
| `... direct-one-sided` | one player has it off: nothing goes directly, and nobody asks the relay's STUN server |
| `... direct-stun`, `direct-stun-ws` | a relay with `-stun`: both browsers learn of it and ask it, over WebTransport and the WebSocket |
| `node tests/web/direct-box.js` | the box: what `config.js` does to it, that the choice is remembered, that a link cannot tick it on a deployed page |

Every other browser scenario runs with direct connections off, and none asks a STUN server outside the test machine. Two subnets are tested in vnet (`ext/vnet/scripts/test-lan-direct.sh`).

## To play-test

Two browsers on **different networks** (one on a phone's hotspot, say): that is what the container cannot test, because everything there is on one machine. Host in one, join in the other, and look at the room panel. A symmetric NAT on both sides, or a network that blocks UDP, stays on the relay: that is expected, there is no TURN server.

# 14: The relay's public page of games (vnet 0.7.0)

**Goal.** A game that somebody hosts can be found without being given its code: the relay shows it on its page `/rooms`, with a link that joins it. Asked for by the user (27 Dec 2026), with the move to vnet 0.7.0.

## What it does

- `ext/vnet` is vnet's `claude` branch at `5e57c8e` (0.7.0, untagged). How a game uses the room list is in its `doco/integration.md`, "Showing your room on the relay's page".
- **The host decides, because a game on that page is open to everyone.** One setting, `sv_public` ("Internet Server" in Start Server and the server options; saved):
  - in the browser two boxes show it, on the start screen and in the room panel. They set it with a console command and follow it when it is changed in the game. The choice is kept in `localStorage` (`dlPublic`) and acts at once;
  - a desktop host sets it in the menu, or with `+sv_public 1`. It is off until then.
- **`config.js`**: `publicRooms` is what a host who has not chosen gets: `'on'`, `'off'` (also when missing, or anything unknown) or `'never'` (no box, nothing shown). **The file as shipped says `'on'`**, as the user asked for the page to be used; `'off'` makes every host tick the box first, which is what vnet's guide advises.
- **What is shown**: "Doom Legacy", the number of players and the most there can be, a line such as "Doom shareware, E1M1, co-op, skill 3, 2 add-on files", the code, and the Join link. No player's name and no file's name. The line follows the map.
- **The Join link** is the page's invite link: this page's address and `?join=CODE`, nothing else. The host's PWADs need not be in it, since the game sends them to who joins (07). The game data is not in it either: a link must not lead to files that only the host may have. Who joins with other data is told which the host plays (05).
- A game that lets nobody in (`sv_allownewplayers 0`) is taken off meanwhile. Leaving the game takes it off.
- The room panel says how it went: shown, shown without a link (the relay does not allow this site's), or not confirmed (the relay has no page, or is older than 0.7.0; the game goes on as before).
- With a relay, `sv_public` no longer registers the game with upstream's old master server too: nobody could have joined through it.
- The relay needs `-rooms` and `-rooms-link-sites`, and the web server two more lines: [`deploy.md`](deploy.md#the-public-page-of-games).

Desktop hosts have no Join link, because they have no page. `DL_JOIN_URL` in the environment gives one: `https://game.example.org/games/doom/?join={code}`.

## Tests

| Test | Checks |
|---|---|
| `node tests/web/lobby.js public-room` | a page hosts: what `/rooms.json` says; its link joins; the counts; the box, the console, `sv_allownewplayers` and Leave game |
| `node tests/web/lobby.js public-room-off` | who is not on the page: `'off'`, `'never'`, a desktop host who did not ask; a desktop host who did; a relay without the page, and one that does not allow the link |
| `node tests/web/direct-box.js` | the box: what `config.js` does to it, that the choice is remembered, that a link cannot tick it on a deployed page |

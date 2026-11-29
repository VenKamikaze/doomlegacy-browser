# Playing online (brief 05)

How to host and join an online game of Doom Legacy in a browser, and with a native game, and what each failure message means. A page offers online play only when its `config.js` names a relay (`doco/browser/data-hosting.md`, brief 06 for the deployment); how a person running a site turns it on is the `relay` entry there, and nothing else.

## Hosting

1. Open the page and wait for "Click to start". The start screen has **Host an online game** with three choices next to it: the game (co-op or deathmatch), the skill (1 to 5; 3 is the default) and the map. The maps are the ones in the game data you have: no more are offered. You can type **Your name** too: it is what the others see (it is kept in this browser).
2. Press **Host an online game** (Tab to it, then Enter, works too). The game starts at once and you play. Others can join while you play: you do not wait for them.
3. The **room panel** under the picture shows the **room code** (six letters and digits, such as `ABC234`), the **invite link** and a **Copy invite link** button, who is in the game ("Players: 2 of 8: Alice (host), Bob") and the game's settings. Send the link to your friends.
4. **Leave game** ends the game for you and takes you back to the start screen, where you can host or join another one without reloading the page. If you were the host, the others are told that the host ended the game.

A link to host: `https://SITE/?host` (the same start screen, and the button says "Click to host a game"). A page cannot start by itself: the browser only lets a page play sound after a click.

While the game has the mouse (a level is playing), the panel's buttons need it back: press **Esc** (it also opens the game's menu; Esc closes it).

## Joining

- **From the link**: open the invite link. The start button says "Click to join room ABC234". Click it.
- **From the start screen**: type the room code into the code field, or paste the whole invite link there, and press Enter or **Join with a code**. Upper or lower case, it does not matter. A code is six of the letters A to Z (not I or O) and the digits 2 to 9.
- **From the game's menus**: Escape, New Game, Multiplayer, **Connect Server**: a box "Room code" (instead of the search for LAN and Internet servers, which can never find anything in a browser), type the code, move down to "Join the room", Enter.
- **From the console** (the key under Escape, `` ` ``): `connect ABC234`. `host` hosts: `host [coop|deathmatch|altdeath] [skill 1-5] [map]`, for example `host deathmatch 4 e1m2`. `disconnect` (or `exitgame`) leaves a game.
- **From the game's menu, hosting**: Multiplayer, **Start Server** (Create Server). With a relay it does not wait for other players (the menu's "Wait Players" starts at 1; raise it to wait), and a box shows the room code once the room exists.

You can join a game that is already running. You play on when you are in.

## With a native game

The native game plays in the same rooms, in any mix of browsers and native players, using the relay's UDP address (ask whoever runs it; here `relay.example.org:7777`):

```bash
doomlegacy -iwad doom1.wad -relay relay.example.org:7777 -server 1 -warp 1 1    # host (the room code is printed, and shown in a box in the game)
doomlegacy -iwad doom1.wad -relay relay.example.org:7777 -connect ABC234         # join
doomlegacy -iwad doom1.wad -relay relay.example.org:7777                         # then, in the game: Multiplayer, Connect Server, or the console: connect ABC234, host ...
```

## Both players need the same game

- **The same game file.** The game is chosen by the IWAD's file name (`doom1.wad`, `freedoom1.wad`, `doom2.wad`...). A joiner whose file is another one is refused: "You cannot join this game: the host plays doom1.wad and you have freedoom1.wad. Both players need the same game file."
- **The same extra files.** A browser never downloads game files from another player and never serves any: a joiner without the host's extra files (`-file`) is refused ("You cannot join this game: the host uses game files that this browser does not have..."), and a host in a browser ignores every request for a file, so its own game data cannot be taken by anyone in the room. A request is answered, not ignored: a player who asks a browser host for a file, or any host for its IWAD, is told "This host sends no files: you need the same <name> (and the same game version)" or "The host does not send the IWAD <name>: use your own copy", and the join ends there. A native host serves its extra files (PWADs) to native players as upstream always did (`sv_download_files`, `-nodownload`), but **never the game's own IWAD**, whoever asks and whatever the setting says. Savegames, which a join in progress needs, are not files in this sense and always travel.
- **The same game version.** "Different game version: your game and the host's are not the same version". Use the same release of the page and the native game (`NETWORK_VERSION`, in `src/d_clisrv.c`, is the protocol's number).

## What the messages mean

Each is shown on the page under the picture in plain words, with the game's own line below it in smaller type, and the game shows its own message box.

| The page says | Why |
|---|---|
| This page has no online play set up: it has no relay | `config.js` names no relay. Nothing can be hosted or joined. |
| That is not a room code | Six letters and digits (no I, O, 0 or 1), such as `ABC234`, or an invite link with `?join=CODE`. |
| There is no room with that code | The host has left, or the code is wrong. |
| The room is full | The relay's limit for a room (8 by default) is reached. |
| The relay cannot be reached | Check your connection; the relay may be down. About 5 s. |
| The connection to the relay was lost, so the game ended | The relay went away or ended your session. |
| The host ended the game | The host left (Leave game, quit). |
| The host left, or can no longer be reached | The host's tab closed or its computer stopped answering: after about 15 s. |
| The host removed you from the game | You were kicked. |
| The game is full: it allows at most N players | The host's player limit (`sv_maxplayers`). |
| Different game version / You cannot join this game | Above. |

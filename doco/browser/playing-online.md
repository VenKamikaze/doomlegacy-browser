# Playing online (brief 05)

How to host and join an online game of Doom Legacy in a browser, and with a native game, and what each failure message means. A page offers online play only when its `config.js` names a relay (`doco/browser/data-hosting.md`, brief 06 for the deployment); how a person running a site turns it on is the `relay` entry there, and nothing else.

## Hosting

1. Open the page and wait for its menu. **Host a game** opens three choices: the mode (co-op or deathmatch), the skill (1 to 5; 3 is the default) and the map. The maps are the ones in the game data you have: no more are offered. You can type **Your name** under the menu: it is what the others see (it is kept in this browser).
2. Press **Host game** (Tab to it, then Enter, works too). The game starts at once and you play. Others can join while you play: you do not wait for them.
3. The bar under the picture shows the **room code** (six letters and digits, such as `ABC234`), **Copy invite link** and "Players: 2 of 8". Send the link to your friends. **Room** opens the rest below it: who is in, the game's settings, the link itself, the boxes for the public page and direct connections.
4. **Leave game** (under **Room**) ends the game for you and takes you back to the start screen, where you can host or join another one without reloading the page. If you were the host, the others are told that the host ended the game. After a room with the host's PWADs the page loads itself anew for that, so that they are gone.

A link to host: `https://SITE/?host` (the same start screen, and its first line is "Host a game"). A page cannot start by itself: the browser only lets a page play sound after a click.

While the game has the mouse (a level is playing), the page's buttons need it back: press **Esc** (it also opens the game's menu; Esc closes it).

In full screen (F11), Esc is the game's menu key; F11 again leaves. Chrome and Edge do this fully. In Firefox and Safari the browser always leaves full screen on Esc: the menu opens all the same, and your next key or click brings full screen back.

**Going on another day.** A co-op game saves itself at the start of each level (slots 97 to 99), on every player's machine. To go on, one of you chooses the saved game at **Start from** (under **Host a game**) and hosts; the others only join, with the same name as before, and have their things again. Under **Saved games** you can download one, or add one from a file. A desktop host adds `+hostload 97` to the command line.

## Joining

- **From the link**: open the invite link. The first line of the menu says "Join room ABC234". Click it. If the room plays another game than your browser has (the link says which, `?game=doom2.wad`), the page first asks for your own copy of it, and keeps it for the next time.
- **From the start screen**: open **Join a game**, type the room code or paste the whole invite link, and press Enter or **Join**. Upper or lower case, it does not matter. A code is six of the letters A to Z (not I or O) and the digits 2 to 9.
- **From the game's menus**: Escape, New Game, Multiplayer, **Connect Server**: a box "Room code" (instead of the search for LAN and Internet servers, which can never find anything in a browser), type the code, move down to "Join the room", Enter.
- **From the console** (the key under Escape, `` ` ``): `connect ABC234`. `host` hosts: `host [coop|deathmatch|altdeath] [skill 1-5] [map]`, for example `host deathmatch 4 e1m2`. `disconnect` (or `exitgame`) leaves a game.
- **From the game's menu, hosting**: Multiplayer, **Start Server** (Create Server). With a relay it does not wait for other players (the menu's "Wait Players" starts at 1; raise it to wait), and a box shows the room code once the room exists.

You can join a game that is already running. You play on when you are in.

**When your connection breaks** (a phone that changes from WiFi to mobile data), the page joins the same room again by itself, and in co-op you get your things back. The line under the picture says so, with **Join now** and **Stop**. It gives up after 3 minutes, and does not try after you were kicked or left. The screen stays on while you play.

**How good is the connection?** Under **Room** the names have the ping to that player's game after them, and below "Direct connections" is the likely reason when one is not direct. In the console, `netinfo` prints the same, and `netstat 1` shows the pings in the picture.

**When a player closes the tab** the others play on at once. One whose WiFi is gone is waited for, for about 8 seconds (longer at the start of a level). If they come back later than that, their page joins again by itself.

**When the game went out of step**, the host's page shows **Save problem report** (at any other time it is under **Room**): a text file that says what each machine did. It has the players' names and the chat in it, no IP addresses; it goes only where you send it.

## With a native game

The native game plays in the same rooms, in any mix of browsers and native players, using the relay's UDP address (ask whoever runs it; here `relay.example.org:7777`):

```bash
doomlegacy -iwad doom1.wad -relay relay.example.org:7777 -server 1 -warp 1 1    # host (the room code is printed, and shown in a box in the game)
doomlegacy -iwad doom1.wad -relay relay.example.org:7777 -connect ABC234         # join
doomlegacy -iwad doom1.wad -relay relay.example.org:7777                         # then, in the game: Multiplayer, Connect Server, or the console: connect ABC234, host ...
```

## Both players need the same game

- **The same game file.** The game is chosen by the IWAD's file name (`doom1.wad`, `freedoom1.wad`, `doom2.wad`...). A joiner whose file is another one is refused: "You cannot join this game: the host plays doom1.wad and you have freedoom1.wad. Both players need the same game file."
  The version counts too: `doom2.wad` of Doom II 1.666 and of 1.9 are two games. "You have another version of doom2.wad than the host": load the page again and choose the right copy in **Settings**.
- **The same extra files (PWADs).** The host's PWADs come to you through the room: the game asks the host for each one you do not have and the page shows the download ("Getting the host's PWADs: map-a.wad (1 of 2), 1.2 of 5.0 MB (24%), 360 KB/s"). A file you have already (this page keeps what it downloaded, by its MD5) is not downloaded again. You play with the host's PWADs, in the host's order, not with the list on your own start screen. See [PWADs](#pwads-map-packs-and-mods).
- **The same game version.** "Different game version: your game and the host's are not the same version". Use the same release of the page and the native game (`NETWORK_VERSION`, in `src/d_clisrv.c`, is the protocol's number).

## PWADs: map packs and mods

- **Adding them.** On the start screen, **Add-ons**, **Maps and mods** takes `.wad` files, or one `.zip` with them in it (a `.wad` inside a folder is taken by its own name; other files in the zip, such as a `.txt` or a `.deh`, are ignored and listed). They load after the game data, in the list's order: a later file replaces what an earlier one has (a second map pack's `E1M1` wins). **Up**, **Down**, **Remove** and **Clear list** change the list, which this browser keeps (IndexedDB) between visits. A `.pk3`, a loose `.deh` or `.bex` and a `.lmp` are refused with their reason: a DEHACKED patch works when it is a lump inside a PWAD.
- **What is refused.** A file that starts with `IWAD`, or that is a known game file under another name (by its SHA-256), is never added: IWADs are the game's own data and are never sent to anyone. A cut-off file ("its list of lumps is past the end of the file"), a text file and a damaged zip are refused in words. A file named `doom1.wad`, `legacy.wad` or another game file's name is renamed `pwad-...`.
- **How much.** At most 16 files and 64 MB together (they are held in memory while the game runs); the page says so when a file takes the list over.
- **Hosting.** Host as usual: **Room** says which PWADs the room uses, in order, with their sizes, so you can tell the others. The host sends each file to a joiner that lacks it (about 370 KB/s through the relay: 5 MB in 14 s, 20 MB in under a minute), and sends nothing that does not start with `PWAD`.
- **Failures** (on the joiner's page): "The host's file X is 40.0 MB, more than this page takes (64.0 MB in all)", "The host does not send X: it is an IWAD", "The file X from the host did not arrive intact", "you have X loaded and the host does not", "The host left, or can no longer be reached".

## A gamepad

Plug it in and press a button on it: that is when a browser shows it to the page. The left stick moves (all the way is running), the right one turns and looks. As on an Xbox gamepad: right trigger fires, A or X opens doors, B or the left trigger jumps, the shoulder buttons change the weapon, Y takes the best one, Back is the map, Start the menu. In the menu, A chooses and B goes back. **Options > Setup Controls > Gamepad Options** changes all of it.

## The picture

The game draws a frame for each one that your display shows. On a slow computer, or to spare a battery, turn it off: **Options > Video Options > Smooth Motion** (35 frames a second). Each player chooses for themselves.

## What the messages mean

Each is shown on the page under the picture in plain words, with the game's own line under **Room**, and the game shows its own message box.

| The page says | Why |
|---|---|
| This page has no online play set up: it has no relay | `config.js` names no relay. Nothing can be hosted or joined. |
| That is not a room code | Six letters and digits (no I, O, 0 or 1), such as `ABC234`, or an invite link with `?join=CODE`. |
| There is no room with that code | The host has left, or the code is wrong. |
| The room is full | The relay's limit for a room (8 by default) is reached. |
| The relay cannot be reached | Check your connection; the relay may be down. About 5 s. |
| The connection to the relay was lost, so the game ended | The relay went away or ended your session, or your device changed its network (a phone that goes from mobile data to WiFi). The page joins again by itself. |
| The host ended the game | The host left (Leave game, quit). |
| The host left, or can no longer be reached | The host's computer stopped answering: after about 15 s. |
| The host left, so the game is over | The host closed the tab or loaded the page again. A room ends with its host: ask for a new code. |
| The host removed you from the game | You were kicked. |
| The game is full: it allows at most N players | The host's player limit (`sv_maxplayers`). |
| Different game version / You cannot join this game | Above. |

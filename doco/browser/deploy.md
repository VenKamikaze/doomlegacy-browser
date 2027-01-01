# Deploying the browser game and the relay (Arch Linux, Apache)

This guide puts the browser build of Doom Legacy on an Apache server and runs the vnet relay that network games go through, on an Arch Linux machine (x86_64 or aarch64). Browser players then host and join games over WebTransport (`wss://` where it is not available), and desktop players join the same rooms over UDP. The paths and package names are Arch's; other distributions differ mainly in where Apache keeps its configuration. What was checked, and where, is at the [end](#what-was-checked-where).

Placeholders used throughout (replace them with your own):

| Placeholder | Meaning |
|---|---|
| `game.example.org` | the public host name of the web server (and, in the simple layout, of the relay) |
| `/srv/http/games/doom` | the directory the game's files go in, served at `https://game.example.org/games/doom/` (Arch's Apache serves `/srv/http`) |
| `relay.example.org` | the relay's host name, only if the relay runs on a different machine from Apache |
| `you@game.example.org` | your login on the server, for copying files |

Nothing in the page needs to know its own URL path: it loads its files relatively, so any directory works.

## The layout

The simplest layout, and the one this guide describes first, is **one machine running both Apache and the relay**:

```
browser ──HTTPS (TCP 443)──▶ Apache ──▶ /games/doom/    the page, the game, the game data
        ──WSS  (TCP 443)──▶ Apache ──▶ /vnet ──▶ relay 127.0.0.1:8080 (WebSocket)
        ──QUIC (UDP 443)───────────────────────▶ relay :443        (WebTransport)
desktop ──UDP 7777─────────────────────────────▶ relay :7777
```

The page takes its relay **only from `config.js`** (the `relay` field): there is no default relay and no link parameter for it, so that a crafted link cannot send visitors through someone else's relay. With the relay behind the same Apache, the page on `https://game.example.org/games/doom/` uses `relay: 'wss://game.example.org/vnet'`. From a `wss://` URL the game also derives the WebTransport address, `https://game.example.org/vnet` on UDP 443, and tries it first; when nothing answers there (a firewall, a network that blocks UDP 443, or [the relay without WebTransport](#without-webtransport)) it uses the WebSocket, after up to about 3 s while it joins. A `ws://` URL means WebSocket only.

### Ports to open

On the machine's firewall, and forwarded from the router if the machine is behind NAT:

| Port | Protocol | For | Needed |
|---|---|---|---|
| 443 | TCP | Apache: the page, the game data and the browsers' WebSocket (`/vnet`) | yes |
| 80 | TCP | Apache: Let's Encrypt's HTTP challenge and the redirect to HTTPS | yes, if you use certbot's HTTP challenge |
| 7777 | UDP | the relay: desktop players | yes, for desktop players |
| 443 | UDP | the relay: WebTransport (HTTP/3) for browsers | no: without it browsers use the WebSocket (see [Without WebTransport](#without-webtransport)) |
| 3478 | UDP | the relay's STUN server | no: only with `-stun` ([Direct connections at home](#direct-connections-at-home)) |

Do **not** open 8080 or 8081: the relay's HTTP and stats listeners stay on `127.0.0.1`, and only Apache talks to them. The relay makes no outbound connections.

## 1. Build the web game

The output is WebAssembly and JavaScript, which runs the same everywhere, so build it on your usual PC (x86_64 Arch; building on an aarch64 server has not been tried). From a fresh clone:

```bash
sudo pacman -S --needed base-devel git python unzip curl rsync
git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/doomlegacy-browser ~/doomlegacy-browser
cd ~/doomlegacy-browser
scripts/setup-emsdk.sh --with-ports     # once: Emscripten 6.0.13 into ~/.cache/doomlegacy-browser/emsdk, and its SDL2 ports
scripts/build-wasm.sh                   # the browser build, into build/wasm/bin (about half a minute on 4 cores from clean)
scripts/fetch-test-data.sh --only doom1 # the shareware game data, checked, as testdata/doom1.wad
```

(`--with-ports` takes the SDL2 and Ogg libraries from this repository's `emscripten-ports` branch, because Emscripten's own download from GitHub archive URLs is blocked on some networks; on an open network plain `scripts/setup-emsdk.sh` works too. `doco/browser/building.md` has the details.)

The site needs exactly these files, and nothing else from `build/wasm/bin`:

| File | About |
|---|---|
| `index.html` | the page |
| `page.css` | its style |
| `config.js` | the site's settings: **your own copy**, see [section 2](#2-configjs-for-the-site) |
| `iwads.js`, `data.js` | the game data download, check and cache |
| `page.js` | the page's glue: start-up, keys, the pointer, the network line |
| `pwads.js` | PWADs: the list, `.zip` unpacking, the browser's store, what a joiner is sent (brief 07) |
| `hires.js` | high-resolution texture packs: chosen by the visitor, kept in their browser, never on your site (brief 11) |
| `saves.js` | the saved games of the visitor's browser: list, download, add (brief 17) |
| `stay.js` | joins the room again after a lost connection, keeps the screen awake (brief 15) |
| `report.js` | "Save problem report" (brief 16) |
| `look.js` | the page's look, drawn from the visitor's game file, and the bar under the picture (brief 18) |
| `lobby.js` | host and join from the page: the buttons, `?host` and `?join=CODE`, the room panel and the invite link (brief 05) |
| `doomlegacy.js` | Emscripten's loader |
| `doomlegacy.wasm` | the game, 2.9 MB (about 1 MB with gzip) |
| `legacy.wad` | the port's own resources (about 960 KB); part of the build, not game data |
| `doom1.wad` | the shareware game data, 4,196,020 bytes (1.8 MB with gzip); from `testdata/`, see [The game data](#the-game-data) |

None of them is test-only. The browser tests' hooks are in `page.js`, but they act only on a page served from the machine itself or when `config.js` has `testMode: true`, which a public site never has (section 2).

Copy them to the server, with your `config.js` (section 2) instead of the build's:

<!-- check-deploy: rsync -->
```bash
ssh -t you@game.example.org 'sudo install -d -o you /srv/http/games/doom'   # once (-t: sudo can ask for your password)
rsync -av --delay-updates \
    build/wasm/bin/{index.html,page.css,iwads.js,data.js,pwads.js,hires.js,saves.js,stay.js,report.js,look.js,page.js,lobby.js,doomlegacy.js,doomlegacy.wasm,legacy.wad} \
    ~/doom-site/config.js testdata/doom1.wad \
    you@game.example.org:/srv/http/games/doom/
```

`--delay-updates` puts the new files in place together at the end, so a visitor who loads the page during the copy does not get a new `doomlegacy.js` with an old `doomlegacy.wasm` (which fails: see [Troubleshooting](#troubleshooting)). rsync sends only what changed; the IWAD goes once.

No `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy` headers are needed: the build uses no threads (no `-pthread` in `scripts/wasm.mk`, and no `SharedArrayBuffer` in `doomlegacy.js`).

### The game data

The site serves `doom1.wad` itself, from the same directory, so no CORS is needed. `doco/browser/data-hosting.md` explains its headers, compression and caching; the Apache configuration below includes them. The page keeps the file in the visitor's browser (IndexedDB) and checks its size and SHA-256 before it uses it, so a visitor downloads it once.

**Where the file comes from:** `scripts/fetch-test-data.sh --only doom1` downloads `doom1.wad.zip` (`https://www.jbserver.com/downloads/games/doom/misc/shareware/doom1.wad.zip`), checks the zip's SHA-256, takes `DOOM1.WAD` out of it and checks the file against the published values (4,196,020 bytes, SHA-256 `1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771`, MD5 `f0cefca49926d00903cf57551d901abe`, shareware version 1.9). Serve that file; do not serve the zip (the page does not unpack it).

**What the licence says.** That archive holds the one file, `DOOM1.WAD`, and no licence text, so there is nothing in it to quote. The licence is in id Software's original shareware distribution (`doom19s.zip`): read its text files, and DoomWiki's DOOM1.WAD page summarises them. This guide makes no claim about what they allow; whether to serve the file is your decision (decision D14 of this project: only the shareware IWAD is offered for public download, by default). Do not repack or patch the file: the page refuses a file that is not the declared one.

**A registered `DOOM.WAD`, `DOOM2.WAD` or any other commercial IWAD must not be put on a public site.** Players who own one pick it in the page ("Use your own copy..."); the file stays on their machine. (Every player of a game needs the same IWAD as the host: see [Builds must match](#builds-must-match).) Freedoom (BSD-3-Clause) can be served instead: `data-hosting.md` says how.

## 2. `config.js` for the site

`config.js` is the one file you edit. `scripts/build-wasm.sh` copies the repository's `web/config.js` into `build/wasm/bin` whenever that file is newer than the copy there, so a rebuild can overwrite an edit made in the build directory. **Keep your own copy outside the build** and deploy that one:

```bash
mkdir -p ~/doom-site && cp web/config.js ~/doom-site/config.js      # once; then edit ~/doom-site/config.js
```

The settings part of it, for the layout above (the comments above it in the file explain every field):

<!-- check-deploy: site-config -->
```js
window.DL_CONFIG = {
  testMode: false,
  relay: 'wss://game.example.org/vnet',
  direct: 'off',
  stun: '',
  publicRooms: 'on',
  data: {
    url: 'doom1.wad',
    name: 'doom1.wad',
    size: 4196020,
    sha256: '1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771',
    revalidate: false
  }
};
```

(The file as shipped builds this object from named parts, `doom1` and `freedoom1`; the block above is the same thing written out. Either works.)

- `relay`: the relay's WebSocket URL, as the browser reaches it. Empty means no network games: the page offers none, and the game refuses them with a message.
- `direct`: whether two browsers in a room may send the game's data **straight to each other** (WebRTC) and not through the relay. It is faster, and **it shows the players each other's IP address** (with [a STUN server at home](#direct-connections-at-home) also the one in their own network), so the page asks: a box on the start screen and in the room panel. `'on'` ticks the box for a player who has not chosen yet, `'off'` (also when the field is missing) leaves it to them, `'never'` removes it. A connection is direct only if both players allow it and their networks let it through; native players, and everybody else, stay on the relay. The relay needs no change, and its `-direct=off` forbids direct connections for all its rooms.
- `stun`: the server that tells a browser its public address: `'stun:HOST:PORT'`. `''` is Cloudflare's (`stun.cloudflare.com:3478`); it learns the player's IP address and nothing of the game, and is asked only when both players allow direct connections. If your site has a privacy notice, name it there. `'none'` uses no server of the page's. The relay's own, if it has one ([below](#direct-connections-at-home)), is used in any case; without either, only players on one network connect directly.
- `publicRooms`: whether a game hosted from the page is shown on the **relay's public page of games** (`https://game.example.org/rooms`), with a link that joins it. **Anyone who sees that page can join**, so the page asks the host: a box on the start screen and in the room panel. `'on'` ticks the box for a player who has not chosen yet, `'off'` (also when the field is missing: a `config.js` from before vnet 0.7) leaves it to them, `'never'` removes it. The relay must have its page on, see [The public page of games](#the-public-page-of-games).
- `testMode` **must stay `false`**. With `true`, a link with `?test=1` turns on the page's test hooks on your site, among them `?args=`, which hands the visitor's game any command-line argument (`-warp`, `-server`, `-connect`, `-file`, `-testdump`, other game files from the browser's storage and so on). With `false`, `?test=1` does nothing on a deployed page: the page behaves as without it, and the browser console says once that it was ignored. (`?test=1` still acts on a page served from the machine itself, `localhost` or `127.x.x.x`, so `scripts/serve-wasm.sh` and the tests work; `relay=`, `relay_wt=` and `relay_cert=` never act on a deployed page, with or without `testMode`.)
- `data`: the IWAD's URL (relative to the page), name, size and SHA-256 (`data-hosting.md`). Changing any of them makes every visitor download the file again.

`?iwad=<url>` stays a public link parameter (`data-hosting.md`): a link can make a visitor's page load the IWAD from another URL, but only a file that is an IWAD.

After you update the repository, compare your copy with the new `web/config.js` (`diff web/config.js ~/doom-site/config.js`) in case a field was added.

### If the relay is on another machine

Set `relay: 'wss://relay.example.org/vnet'`. The game derives WebTransport at `https://relay.example.org/vnet` (UDP 443 on that machine). See [The relay on a different machine](#the-relay-on-a-different-machine).

### Game data from another server

`config.js`'s `data.url`, or `?iwad=<url>` on the page's address, can point to an IWAD on another HTTPS server. What that needs: the CORS header `Access-Control-Allow-Origin` with the page's origin (or `*`), a certificate the visitor's browser trusts, no login, and `https` (a page on `https` cannot fetch an `http` URL). `data-hosting.md` has the Apache lines and what the page says when one is missing.

## 3. Apache

Arch's `apache` package, 2.4.58 or later (the WebSocket proxying below needs 2.4.47, `DeflateAlterETag` 2.4.58). In `/etc/httpd/conf/httpd.conf`, make sure these modules are loaded (uncomment the lines; some are loaded already):

<!-- check-deploy: httpd-modules -->
```apache
LoadModule mime_module modules/mod_mime.so
LoadModule filter_module modules/mod_filter.so
LoadModule deflate_module modules/mod_deflate.so
LoadModule headers_module modules/mod_headers.so
LoadModule rewrite_module modules/mod_rewrite.so
LoadModule proxy_module modules/mod_proxy.so
LoadModule proxy_http_module modules/mod_proxy_http.so
LoadModule ssl_module modules/mod_ssl.so
LoadModule socache_shmcb_module modules/mod_socache_shmcb.so
```

and add `Include conf/extra/doom.conf` at the end. The configuration comes in two files, because the certificate has to be fetched while Apache already answers on port 80 and the 443 virtual host cannot start before it exists. First `/etc/httpd/conf/extra/doom.conf`, the port-80 virtual host only (if you have a `:80` virtual host already, give it the redirect and keep the ACME exception):

<!-- check-deploy: apache-site -->
```apache
<VirtualHost *:80>
    ServerName game.example.org
    DocumentRoot "/srv/http"
    # Everything to HTTPS, except Let's Encrypt's challenge files. (The host name is written out: a
    # request's own Host header must not decide where the redirect goes.)
    RewriteEngine on
    RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
    RewriteRule ^ https://game.example.org%{REQUEST_URI} [R=301,L]
</VirtualHost>
```

Then the certificate, in this order:

1. Start Apache with that file alone:

   ```bash
   sudo apachectl configtest && sudo systemctl enable --now httpd
   ```

2. Get the certificate. For a host reachable from the internet on TCP 80, `certbot` gets a Let's Encrypt one through the running Apache (`sudo pacman -S certbot`). If TCP 80 is not reachable from the internet, use certbot's DNS challenge instead.

   ```bash
   sudo certbot certonly --webroot -w /srv/http -d game.example.org
   sudo systemctl enable --now certbot-renew.timer      # the timer Arch's certbot package ships; systemctl list-timers shows it
   ```

   Add a deploy hook that reloads Apache after a renewal, `/etc/letsencrypt/renewal-hooks/deploy/httpd.sh` (then `sudo chmod +x` it):

   ```sh
   #!/bin/sh
   systemctl reload httpd
   ```

3. Now the 443 virtual host: create `/etc/httpd/conf/extra/doom-ssl.conf` (fold the `<Directory>`/`DeflateAlterETag` parts and the three proxy lines into your existing `:443` virtual host instead, if you have one), add `Include conf/extra/doom-ssl.conf` under the first `Include`, and reload:

<!-- check-deploy: apache-site-ssl -->
```apache
Listen 443
# TLS session resumption, as Arch's conf/extra/httpd-ssl.conf sets it (leave it out if you include that file)
SSLSessionCache "shmcb:/run/httpd/ssl_scache(512000)"

<VirtualHost *:443>
    ServerName game.example.org
    DocumentRoot "/srv/http"
    SSLEngine on
    SSLCertificateFile    /etc/letsencrypt/live/game.example.org/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/game.example.org/privkey.pem

    # Keep the ETag of a compressed answer as it is, so that a browser revalidating a file it has
    # gets "304 Not Modified" instead of the whole file again (Apache 2.4.58 or later; allowed here,
    # not in <Directory>). See data-hosting.md.
    DeflateAlterETag NoChange

    # The game: static files.
    <Directory "/srv/http/games/doom">
        Require all granted
        # No directory listings (Arch's <Directory "/srv/http"> turns them on).
        Options -Indexes
        AddType application/wasm .wasm
        AddType application/octet-stream .wad
        AddOutputFilterByType DEFLATE text/html text/css text/javascript application/javascript application/wasm application/octet-stream
        # Revalidate on every load, so a redeploy reaches every browser on its next load (unchanged
        # files come back as 304). The page, its scripts, the wasm and legacy.wad must always be of one build.
        Header set Cache-Control "no-cache"
        # The game data: the page keeps its own copy (IndexedDB) and never uses the HTTP cache for it;
        # this is for other clients. Only this file: legacy.wad belongs to the build and stays no-cache.
        <Files "doom1.wad">
            Header set Cache-Control "public, max-age=86400"
        </Files>
    </Directory>

    # The relay's WebSocket endpoint. Apache adds X-Forwarded-For, which the relay reads with -trust-forwarded-for.
    ProxyRequests off
    ProxyPass        /vnet http://127.0.0.1:8080/vnet upgrade=websocket
    ProxyPassReverse /vnet http://127.0.0.1:8080/vnet
    # The relay's public page of games (-rooms), and the same as data
    ProxyPass        /rooms.json http://127.0.0.1:8080/rooms.json
    ProxyPass        /rooms http://127.0.0.1:8080/rooms
</VirtualHost>
```

   ```bash
   sudo apachectl configtest && sudo systemctl reload httpd
   ```

Notes:

- `Listen 443` is only needed if nothing else in your configuration already listens on 443 (Arch's stock `conf/extra/httpd-ssl.conf` does; don't include both).
- `/rooms` and `/rooms.json` need a `ProxyPass` line each: Apache matches whole parts of a path, so `/rooms` does not cover `/rooms.json`.
- `mod_proxy_wstunnel` is not needed: `upgrade=websocket` on `ProxyPass` (Apache 2.4.47 or later) does the job.
- Every file but the IWAD is `no-cache`, the wasm and `legacy.wad` included. A long `max-age` on `doomlegacy.wasm` would let a browser keep an old wasm next to a new `doomlegacy.js` after a redeploy, and the game then fails to start. (`data-hosting.md`'s example uses a `<FilesMatch "\.wad$">` rule for the data; that would also catch `legacy.wad`, which is why the rule here names `doom1.wad`.)
- Caddy and nginx work as well: the relay's `README.md` (`ext/vnet/relay/README.md`, "TLS (`wss://`) in front of the relay") has the proxy snippets. Serve the same files with the same types and cache headers.


## 4. The relay

The relay is one static Go binary with no run-time dependencies, in this repository's `ext/vnet/relay` (its `README.md` lists every flag and limit).

### Build it

Either on the PC, from the same checkout, for the server's architecture (`GOARCH=arm64` for aarch64, `amd64` for x86_64; Go 1.24 or later, `sudo pacman -S --needed go`):

<!-- check-deploy: relay-build -->
```bash
cd ~/doomlegacy-browser/ext/vnet/relay
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -o vnet-relay-arm64 ./cmd/vnet-relay
scp vnet-relay-arm64 you@game.example.org:/tmp/vnet-relay
```

or on the server itself:

<!-- check-deploy: relay-build-server -->
```bash
sudo pacman -S --needed go git
git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/doomlegacy-browser ~/doomlegacy-browser
cd ~/doomlegacy-browser/ext/vnet/relay && CGO_ENABLED=0 go build -trimpath -o /tmp/vnet-relay ./cmd/vnet-relay
```

Install it and give it its own user:

<!-- check-deploy: relay-user -->
```bash
sudo install -m 755 /tmp/vnet-relay /usr/local/bin/vnet-relay
sudo useradd --system --no-create-home --shell /usr/bin/nologin vnet-relay
```

Check that it runs: `vnet-relay -udp 127.0.0.1:0 -http 127.0.0.1:0` prints a `LISTEN ...` line (Ctrl+C to stop).

### WebTransport's certificate

The relay serves browsers over WebTransport (QUIC on UDP 443) as well as over the WebSocket. WebTransport needs the relay to hold a real certificate for the page's relay host name (here the same Let's Encrypt one as Apache's). The relay runs as `vnet-relay`, which cannot read `/etc/letsencrypt`, so give it a copy that a certbot hook refreshes, `/etc/letsencrypt/renewal-hooks/deploy/vnet-relay.sh`. certbot runs every deploy hook after **any** renewal, so the hook copies only the game's certificate:

<!-- check-deploy: relay-cert-hook -->
```sh
#!/bin/sh
# Copies the renewed certificate where the relay can read it; the relay notices new files within a minute, no restart.
set -eu
case "${RENEWED_LINEAGE:-}" in
    ""|*/game.example.org) ;;      # run by hand, or the game's certificate was renewed
    *) exit 0 ;;                   # another site's certificate: not ours
esac
lineage="${RENEWED_LINEAGE:-/etc/letsencrypt/live/game.example.org}"
d=/etc/vnet-relay/certs
install -d -m 750 -o root -g vnet-relay "$d"
install -m 644 -o root -g vnet-relay "$lineage/fullchain.pem" "$d/fullchain.pem"
install -m 640 -o root -g vnet-relay "$lineage/privkey.pem"   "$d/privkey.pem"
```

```bash
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/vnet-relay.sh
sudo /etc/letsencrypt/renewal-hooks/deploy/vnet-relay.sh      # once now, for the first copy
```

QUIC wants bigger UDP buffers than the default (it works without, with less headroom). The file's name must end in `.conf`, or `sysctl --system` ignores it:

<!-- check-deploy: relay-sysctl -->
```bash
printf 'net.core.rmem_max=7500000\nnet.core.wmem_max=7500000\n' | sudo tee /etc/sysctl.d/90-vnet-relay.conf
sudo sysctl --system
```

### The service

`/etc/systemd/system/vnet-relay.service`:

<!-- check-deploy: relay-unit -->
```ini
[Unit]
Description=vnet relay (Doom Legacy network games)
After=network-online.target
Wants=network-online.target

[Service]
User=vnet-relay
Group=vnet-relay
ExecStart=/usr/local/bin/vnet-relay \
    -udp :7777 \
    -http 127.0.0.1:8080 -trust-forwarded-for \
    -origins game.example.org \
    -rooms -rooms-link-sites https://game.example.org \
    -stats 127.0.0.1:8081 \
    -wt :443 -wt-cert /etc/vnet-relay/certs/fullchain.pem -wt-key /etc/vnet-relay/certs/privkey.pem \
    -v
# Binding UDP 443 (WebTransport) needs this one capability, and no other.
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now vnet-relay
journalctl -u vnet-relay -f        # the LISTEN line, then "room ... created" and "closed"
```

What the flags do here:

- `-udp :7777`: desktop players, on every interface.
- `-http 127.0.0.1:8080 -trust-forwarded-for`: the WebSocket listener, reachable only by Apache. The relay takes each browser's address from the `X-Forwarded-For` header Apache adds, so its per-address limits count players, not Apache. **Never use `-trust-forwarded-for` on a listener the internet can reach directly** (`-http :8080`): anyone could then write the header and claim any address.
- `-origins game.example.org`: only pages from your site may open sessions. It is matched against the browser's `Origin` exactly, **including a port**: a page served on a non-standard port, say 8443, needs `-origins game.example.org:8443`. List several, comma separated. It is the *page's* host, wherever the relay runs. (Desktop players send no `Origin` and are not affected.)
- `-rooms -rooms-link-sites https://game.example.org`: the [public page of games](#the-public-page-of-games). Leave both out to have none.
- `-stats 127.0.0.1:8081`: counters as JSON, local only (`curl -s 127.0.0.1:8081/stats`): rooms, sessions, `websockets`, `webtransports`, and what was dropped: `rate_limited`, `ws_queue_drops`, `wt_datagram_drops` and `wt_rx_queue_drops`. All the drop counters should stay at 0. Optional; never on a public address.
- `-wt :443 ...`: WebTransport on UDP 443, so the URL the game derives from `wss://game.example.org/vnet`, `https://game.example.org/vnet`, needs no port. Apache does not use UDP 443 (it has no HTTP/3), so the two do not clash.
- `-v`: log rooms as they are created and closed. The relay's log does not name each member's transport; `/stats` counts them, and each browser's console says which one it got (`vnet: transport relay-wt` or `relay-ws`).
- Left at their defaults: `-max-members 8`, `-client-pps 600`, `-client-bps 600000`, `-session-timeout 15s`, `-keepalive 5s`, `-room-idle 30m`. [Limits and time-outs](#limits-and-time-outs-for-this-game) says when to change them.

The unit's last lines keep the relay to itself: its own user, one capability (binding UDP 443), no new privileges, a read-only system, no home directories, a private `/tmp` and no devices. It reads only its certificate copy and makes no outbound connections.

**Memory.** A WebTransport member is a QUIC connection: plan on 250 to 300 KB each in normal play, and up to about 3.5 MB each in the worst case, when every queue is full (`ext/vnet/relay/README.md`, "Sizing WebTransport"). `-max-wt` (4000 by default) caps the number of them; for a home server with a few rooms nothing needs changing, and a small machine can lower it (`-max-wt 200`: at most about 700 MB even in the worst case; browsers over the cap use the WebSocket).

Build both the page and the relay from the same `ext/vnet` (0.9.0). (An older relay still works. Before 0.9.0 it does not tell the players who has left, so a closed tab is noticed after 15 seconds instead of at once, and there are no pings; 0.7.0 has no STUN server, and one before that no public page either: games are played as before, and the room panel says that the relay has not confirmed it.)

### The public page of games

With `-rooms` the relay shows the games whose hosts want it at `https://game.example.org/rooms` (and as data at `/rooms.json`): the game, the players, a line such as "Doom shareware, E1M1, co-op, skill 3", the room code and a **Join** link. It needs all of these:

1. the relay's `-rooms`, and `-rooms-link-sites` with the *page's* address: `https://` or `http://`, the host, and the port if it is not the usual one; nothing after it. Without that address games are shown with their code and no link;
2. the two `ProxyPass` lines for `/rooms` and `/rooms.json`;
3. `publicRooms` in `config.js` (`'on'` or `'off'`, above), and the host's box ticked. A desktop host sets "Internet Server" to Yes in Start Server (or `+sv_public 1`); its game is shown with its code and no link.

Everything on the page comes from players, and it is open to everyone. The game sends no player's name and no file's name, but the relay takes what any client sends: `-rooms-info=false` shows no text at all. Check it with a game hosted:

```bash
curl -s https://game.example.org/rooms.json
```

### Direct connections at home

Two browsers on one network find each other by themselves. Two in **different subnets of your network** (a wired and a wireless one, say) usually do not, and stay on the relay: a browser does not tell a page its local address. A STUN server inside your network sees it, and the relay can be that server. If the relay stands in your network, at `192.168.1.10`, add two flags to its `ExecStart` (in the WebSocket-only drop-in, if you use that):

```
    -stun :3478 -stun-lan 192.168.1.10 \
```

Then `sudo systemctl daemon-reload && sudo systemctl restart vnet-relay`. The page needs no setting: it asks the relay. UDP 3478 to the relay must be open from every subnet with players, and UDP between the subnets.

- **The players' local addresses become visible** to the other players of the room who allow direct connections. The page's boxes say so.
- **If it does not help:** many routers show the relay your *public* address for players at home who use the public name. The relay then takes them for players from the internet and does not tell them `192.168.1.10`. Add that address: `-stun-lan-for private,203.0.113.1/32`, or `-stun-lan-for all` if it changes (players from the internet then learn the relay's local address too). In Chrome, `chrome://webrtc-internals` in a second tab lists the servers of a connection.
- **Without Cloudflare:** with `-stun :3478` alone, and UDP 3478 open to the internet, a relay on any machine can do for all players what Cloudflare's server does. Set `stun: 'none'` in `config.js`, and no third party learns a player's address. Keep to port 3478: browsers block some others.

`/stats` counts `stun_requests` and `stun_replies`. `ext/vnet/relay/README.md`, "Direct paths inside your network", has more (Docker, several addresses, a relay elsewhere).

### Without WebTransport

To run the relay on the WebSocket and UDP only (no certificate copy, no sysctl, no capability, UDP 443 closed), add a drop-in, `/etc/systemd/system/vnet-relay.service.d/websocket-only.conf`, then `sudo systemctl daemon-reload && sudo systemctl restart vnet-relay`:

<!-- check-deploy: relay-unit-ws -->
```ini
[Service]
ExecStart=
ExecStart=/usr/local/bin/vnet-relay \
    -udp :7777 \
    -http 127.0.0.1:8080 -trust-forwarded-for \
    -origins game.example.org \
    -rooms -rooms-link-sites https://game.example.org \
    -stats 127.0.0.1:8081 \
    -v
AmbientCapabilities=
CapabilityBoundingSet=
```

The empty assignments clear the main unit's values: no capabilities at all. Browsers then use the WebSocket (`relay-ws`), after up to about 3 s in which they try WebTransport while they join. To turn WebTransport back on, remove the drop-in, `daemon-reload` and restart.

### Limits and time-outs for this game

**Packet and byte rates.** The relay limits each member to `-client-pps 600` datagrams and `-client-bps 600000` bytes a second, sustained, with bursts of twice that; what is over is dropped and counted in `/stats` as `rate_limited`. The busiest member of a room is the host: the game is lockstep, and every tic (35 a second) the host sends each other player one datagram with the tics, and each player sends the host one with its input and its acknowledgement. The rate does not depend on what the players do. Measured through a local relay, with native players, Freedoom 1 E1M1, 30 s of game time (`tests/deploy/measure-relay.sh N`; the host's counters, which the game prints when it leaves the room: `vnet: closed ...` and `vnet: bytes: ...`):

| Players | Host sends, datagrams a second (per other player) | Host sends, bytes a second | A guest sends, datagrams and bytes a second |
|---|---|---|---|
| 2 | 35 (35) | 1,200 | 35, 770 |
| 4 | 105 (35) | 5,300 | 35, 770 |
| 8 | 247 (35) | 22,800 | 35, 770 |
| 12 | 387 (35) | 47,800 | 34, 770 |
| 14 | 462 (36) | 68,700 | 34, 760 |

(Measured on 4 cores with every machine's drawing switched off, `-testnodisplay`, which changes the game's own CPU use and not its traffic; the host's bytes include the start of the game, when it sends each player its configuration.) A guest's traffic does not grow with the room; the host's datagram rate grows with the players (35 per other player), and its bytes faster (a tic packet carries every player's input: about 90 bytes with 8 players, 150 with 14).

So **the relay's defaults are enough for the 8 players of its default room**: the host uses 41 % of `-client-pps` and 4 % of `-client-bps`. **They are also enough up to 14 players**, the most that was measured: the host's 462 datagrams a second are 77 % of `-client-pps` and its 68,700 bytes a second 11 % of `-client-bps`. For a room of more than 8, raise only `-max-members` to the number of players (`-max-members 14`); `-client-pps 1000` is optional headroom (the host would then use 46 %), for bursts such as a resend after a loss. **Rooms of 15 or more players were found not to work when they all start together**: the game itself stalls (`bugs.md` L90), and its resends then hit the rate limit. A room of 15 or 16 whose players join one at a time was not tried.

**A joining player** (the savegame download). The host sends the savegame as file fragments of 1,100 bytes, paced by the game at one fragment a tic (`net_bandwidth`, `src/d_netfil.c`): 35 datagrams and 38 KB a second to the joiner for as long as the download lasts (half a second for a small level, 0.5 s measured in a browser with 6 bots). Measured with an 8-player room and a late joiner (`measure-relay.sh 8 --late`), the relay's frames in, all members together, in 0.1 s windows: median 490 a second, peak 550. So a join is no burst for the relay, and `rate_limited` stayed at 0.

**What a game does when the room is full.** The relay refuses the member after `-max-members` (8 by default) with "room is full": a browser's page, or a desktop game, shows "cannot join room CODE on relay ...: room is full" and stays at its title screen, within a second (`netplay.js errors`, 0.9 s measured); the room is not disturbed. The game has a limit of its own, `sv_maxplayers` (32 by default), which the host's game checks at the join and answers with a message box, "Maximum players reached (max:32)"; the smaller of the two applies first.

**Time-outs.** Five of them meet, and **they are meant to be left as they are**:

| Where | Value | What it does |
|---|---|---|
| the relay, `-session-timeout` | 15 s | drops a member that has sent nothing for 15 s, and frees its place |
| the relay, `-keepalive` | 5 s | the interval the relay tells clients to ping at; a WebSocket ping or a QUIC keep-alive counts as life, so a hidden or throttled tab that is alive is kept |
| the game, `PLAYER_TIMEOUT` (`src/d_net.c`) | 8 s | in a game that runs, the host drops a player who has sent nothing for 8 s (everybody stands still until then). Not in the first 15 s of a level, which a slow machine may still be loading |
| the game, `CONNECTION_TIMEOUT` (`src/d_net.c`) | 15 s | a node that has sent no packet for 15 s is timed out: a joiner, or a player in the first 15 s of a level, is dropped; a player shows "Server Timeout: the host stopped answering" |
| the game, `JOIN_WAIT_TICS` (`src/d_clisrv.c`, 04b) | 20 s | the host waits this long for a joiner to load the savegame and say it is ready, then refuses it with a message and goes on |

A player who vanishes (a dead machine, lost WiFi) is let go of by the game after 8 s, and the room goes on (a player that stops stalls lockstep for the others for that long: `bugs.md` L73); the relay frees the place at 15 s. One who is back before that is told at once that the game went on, and the page joins again by itself. (A closed tab, or a player who leaves, is known at once: 21.) The game polls the relay at least every 2 s (the longest gap measured in play is the 2 s screen wipe at the start of a level), well inside the keepalive and the session timeout. The 20 s join wait is longer than both, so a joiner whose download is slow is not cut off by the relay (it keeps acknowledging) before the game's own limit. A shorter `-session-timeout` would drop players that stall for a few seconds (the relay sees silence where the game would have waited); a longer one would keep vanished players' places and change nothing in the game. `-room-idle` (30 min) closes a room that has carried no data for that long: a host waiting alone for half an hour loses the room.

**Per-address limits.** Every cap is per source address, so a LAN party behind one NAT shares 128 members, 16 rooms and 20 room joins a second. Fine for home use; the relay's `README.md` lists the flags to raise them.

### The relay on a different machine

Run it the same way on that machine, with a TLS proxy in front of `/vnet`: Apache's `ProxyPass` lines as above in a virtual host for `relay.example.org`, or the Caddy and nginx snippets in `ext/vnet/relay/README.md`. Set `relay: 'wss://relay.example.org/vnet'` in `config.js`, and keep `-origins game.example.org` (the *page's* host, not the relay's). Open the ports from the table on the relay's machine instead, and tell desktop players `relay.example.org:7777`. With WebTransport, it needs its own certificate for `relay.example.org`: put that name in the hook's `case` line and its default `lineage`.

## 5. Desktop players

There is no Windows or macOS build in this project, and no packaged Linux build: desktop players on Linux build the game from source. On Arch:

```bash
sudo pacman -S --needed git
git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/doomlegacy-browser ~/doomlegacy-browser
cd ~/doomlegacy-browser
git checkout <the commit your site runs>; git submodule update --init      # see "Builds must match" below
scripts/setup.sh                    # pacman: compiler, SDL2, SDL2_mixer, ...
scripts/build-native.sh             # build/native/bin/doomlegacy
scripts/fetch-test-data.sh --only doom1     # the shareware IWAD, as testdata/doom1.wad
```

Then join a room whose code a browser host shows:

<!-- check-deploy: desktop-join -->
```bash
build/native/bin/doomlegacy -iwad testdata/doom1.wad -relay game.example.org:7777 -connect CODE
build/native/bin/doomlegacy -iwad testdata/doom1.wad -relay game.example.org:7777 -server 4 -warp 1 1    # host a room of 4; prints its code
```

(Arch's default compiler is GCC 15, which compiles C23 unless told otherwise; the `claudeai` branch builds as `-std=gnu17`, `bugs.md` L83, so use that branch or a later one.)

`-relay` takes the relay's UDP address, `HOST:PORT` (not a URL). `-connect CODE` joins the room, in progress too; `-server N` hosts and waits for N players, so a game starts when they are in.

The game's own menus and console reach the relay too when it was started with `-relay HOST:PORT` (the relay is only named on the command line: there is no setting for it in the menus), the same way as in a browser:
- **Esc, New Game, Multiplayer, Connect Server**: a "Room code" field instead of the search for LAN and Internet servers (a relay cannot be searched); type the code, move down to "Join the room", Enter. **Multiplayer, Start Server** opens a settings page (game type, skill, map, players to wait for); choosing Start there makes the room, does not wait for other players unless you raise "Wait Players", and shows the room code in a box.
- **The console** (the key under Esc): `connect CODE` joins, `host [coop|deathmatch|altdeath] [skill 1-5] [map]` hosts (`host deathmatch 4 e1m2`), `disconnect` leaves.

The command line is what `check-deploy.sh` runs and is the route to rely on; the native menus and console are 05's code, tested in browsers by key presses (`tests/web/lobby.js`), not natively. Without `-relay` a native game's menus are the upstream ones (LAN and Internet search), which do not reach your relay.

**The same IWAD as the host.** Every player of a game needs the same IWAD. A browser host serving `doom1.wad` (shareware) is joined with the shareware `doom1.wad`; a player with a different IWAD gets a refusal or a message box from the game instead of a game (a message box: "You cannot connect to this server since it uses ...; You are using ...", `src/d_netfil.c`). Registered IWADs are the players' own: the page's picker takes one, and natively `-iwad FILE` does.

### Builds must match

A browser player and a desktop player can only play together on the **same game build**. What happens when they differ:

- **The network protocol differs** (`NETWORK_VERSION` in `src/d_clisrv.c`, 31 now): the host refuses the joiner at once, before any game data is sent. The joiner sees a message box, and a browser page's line under the picture says, "Server 1 refuses connection: Incompatible client", with the two builds' version numbers; the host's log says `Incompatible client: legacy 148 net 26, this is legacy 148 net 27`. Nothing else happens: the game in progress goes on. This is tested both ways (`tests/savegame-old.sh`, `tests/savegame-f3.sh`).
- **Only the simulation differs, or the same protocol number was kept** (a fix that changes what happens in the game without a protocol bump): the join is accepted and the machines drift apart. The game has a check of its own, which sees only the players' positions and the random number index: the host compares it with each guest's after every tic, repairs a guest that differs ("Client repair" in the log; a guest is sent the host's state), suggests a fresh savegame at the third fault and, at the fifth, kicks the guest ("Consistency failure ..., Kick node N"). What a player sees is a game that jerks, then a kick. The project bumps the protocol number whenever the network traffic changes; a change to the simulation alone is a bug to report, not something to configure around.
- **In one browser, a page and a wasm of different builds** (an old `doomlegacy.wasm` kept by a cache, or a half-finished copy): the game does not start. The page says "The game could not start: ..." or "The game crashed: LinkError: WebAssembly.instantiate(): ...". A reload fixes it once the browser has both files of one build, which `--delay-updates` and the `no-cache` headers above make sure of.
- **A page that is already open keeps its old build** until it is reloaded. After a redeploy that bumps the protocol number, a player with an old tab who joins a room hosted by a new build is refused as above; reloading the tab fixes it.

So: after a redeploy, tell desktop players which commit the site runs (the game prints its revision at start; a browser prints the same line in its console), and have them `git checkout` that commit and `scripts/build-native.sh` again.

## 6. Check it

`tests/deploy/check-site.sh` (in the repository, on any machine that can reach the site) runs every check below and a few more, and says what is wrong:

```bash
tests/deploy/check-site.sh https://game.example.org/games/doom/
```

It prints `ok:` or `FAIL:` for each check and ends with `PASS` or `FAILED`. The same checks by hand (the expected answers are under each command):

<!-- check-deploy: curl-checks -->
```bash
curl -sI -H 'Accept-Encoding: gzip' https://game.example.org/games/doom/doomlegacy.wasm | grep -iE '^HTTP|^cache-control|^content-type|^content-encoding'
#   HTTP/1.1 200 OK
#   Cache-Control: no-cache
#   Content-Type: application/wasm
#   Content-Encoding: gzip

curl -sI -H 'Accept-Encoding: gzip' https://game.example.org/games/doom/doom1.wad | grep -iE '^HTTP|^etag|^cache-control|^content-type|^content-encoding'
#   HTTP/1.1 200 OK
#   ETag: "..."
#   Cache-Control: public, max-age=86400
#   Content-Type: application/octet-stream
#   Content-Encoding: gzip

curl -s --compressed https://game.example.org/games/doom/doom1.wad | sha256sum
#   1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771  -

curl -s https://game.example.org/games/doom/config.js | grep -E '^ *(testMode|relay):'
#   testMode: false,
#   relay: 'wss://game.example.org/vnet',

curl -si --http1.1 -N --max-time 3 https://game.example.org/vnet \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://game.example.org' | head -1
#   HTTP/1.1 101 Switching Protocols
#   (403 Forbidden: the Origin is not in -origins; 502 Bad Gateway or 503 Service Unavailable: the relay is not running or is not on the port ProxyPass names; 400 Bad Request: `ProxyPass` has no `upgrade=websocket`; 200 or 404: there is no `ProxyPass` for /vnet)
```

On the server:

<!-- check-deploy: curl-server -->
```bash
curl -s 127.0.0.1:8080/healthz
#   ok
curl -s 127.0.0.1:8081/stats
#   {"rooms":0,"sessions":0,"websockets":0,"webtransports":0,...
```

The second shows the counters (the numbers are higher while people play). From another machine neither port must answer.

The `--http1.1` matters if your Apache also speaks HTTP/2: a WebSocket upgrade is an HTTP/1.1 request.

**Test mode is off** (check it before you play): open `https://game.example.org/games/doom/?test=1&args=-warp%201%203`. The page must look exactly as without `?test=1`: no line starting "test mode: args=" under the game, and the game starts at its title screen, not in a level. The console (F12) says once, "?test=1 is ignored". (With `testMode: true` in `config.js` that line appears and the game starts in E1M3: never leave that on a public site.)

Then play, as your visitors do (nothing here needs a test copy of the site or `?test=1`):

1. **Host.** In one browser open `https://game.example.org/games/doom/`, type a name, open **Host a game** and press **Host game** (or open `https://game.example.org/games/doom/?host` and click **Host a game**). The game starts at once and the bar under the picture shows the room code (six letters and digits, say `ABC234`), **Copy invite link** (`https://game.example.org/games/doom/?join=ABC234`) and "Players: 1 of 8". The game has the mouse while a level plays: press Esc to use the page's buttons, then **Copy invite link**.
2. **Join from the link.** Send the link to the others (another machine, a private window, a phone). They open it, type a name and click **Join room ABC234**: the game starts for them, in the game that is already running. Both pages now say "Players: 2 of 8", and **Room** lists the two names. More players, or a player joining later, use the same link. (A player who already has the page open can type the code into **Join a game**; a pasted invite link works there too.)
3. **A desktop player** joins the same room with its code (section 5): `build/native/bin/doomlegacy -iwad testdata/doom1.wad -relay game.example.org:7777 -connect ABC234`. The browsers' pages then say "Players: 3 of 8".
4. **The transport.** In each browser's console (F12) the game says `vnet: transport relay-wt` (WebTransport), or `relay-ws` (the WebSocket, which works as well); a desktop player says `relay-udp`. On the server `curl -s 127.0.0.1:8081/stats` shows `"webtransports":2` (no space) while two browsers play with WebTransport, and `wt_rx_queue_drops`, `wt_datagram_drops` and `rate_limited` stay 0.

If the panel never shows a code, or a joiner is told "There is no room with that code" for a code you just saw, see [Troubleshooting](#troubleshooting); the page says in plain words what failed, and the game's own line stays under it.

## Without TLS

Plain HTTP works on a LAN, but browsers allow WebTransport only on HTTPS pages, so it is WebSocket only. Use this `/etc/httpd/conf/extra/doom.conf` instead of the one in section 3 (the port-80 virtual host serves the game and the proxy; no redirect, no certificate):

<!-- check-deploy: apache-site-notls -->
```apache
<VirtualHost *:80>
    ServerName game.example.org
    DocumentRoot "/srv/http"
    DeflateAlterETag NoChange

    <Directory "/srv/http/games/doom">
        Require all granted
        Options -Indexes
        AddType application/wasm .wasm
        AddType application/octet-stream .wad
        AddOutputFilterByType DEFLATE text/html text/css text/javascript application/javascript application/wasm application/octet-stream
        Header set Cache-Control "no-cache"
        <Files "doom1.wad">
            Header set Cache-Control "public, max-age=86400"
        </Files>
    </Directory>

    ProxyRequests off
    ProxyPass        /vnet http://127.0.0.1:8080/vnet upgrade=websocket
    ProxyPassReverse /vnet http://127.0.0.1:8080/vnet
    # The relay's public page of games (-rooms), and the same as data
    ProxyPass        /rooms.json http://127.0.0.1:8080/rooms.json
    ProxyPass        /rooms http://127.0.0.1:8080/rooms
</VirtualHost>
```

Set `relay: 'ws://game.example.org/vnet'` in `config.js`. The relay runs [without WebTransport](#without-webtransport) (the drop-in; there write `-rooms-link-sites http://game.example.org`, the page's address as it is), and needs no certificate copy. The page is at `http://game.example.org/games/doom/`, and the `curl` checks are the same with `http://` (the WebSocket one with `Origin: http://game.example.org`; `check-site.sh` takes it from the URL). Desktop players are not affected: they use UDP 7777 either way.

What a browser allows on a plain `http://` page: the game runs, and so does the download and its check (where `crypto.subtle` is missing, which it is on a plain `http://` page that is not `localhost`, the page hashes in JavaScript: 42 ms for the shareware file instead of 7 ms). WebTransport is only available to secure contexts (`https://` pages and `localhost`), so the page uses the WebSocket, and the relay URL in `config.js` must match the page: `ws://` with `http://` and `wss://` with `https://` (a browser refuses a `ws://` connection from an `https://` page, and `check-site.sh` says so). `navigator.storage`, which the page uses to ask the browser to keep the data, exists only in secure contexts, so on a plain `http://` page the browser may drop the stored IWAD under storage pressure, and the page downloads it again.

## Updating

- **The game:** rebuild, copy the files again with the `rsync` above (your own `config.js`; check `diff web/config.js ~/doom-site/config.js` for new fields). Browsers get the new build on their next page load; a page that is already open keeps running the old one until it is reloaded. Tell desktop players the new commit (see [Builds must match](#builds-must-match)): a protocol change means old and new builds cannot share a room.
- **The relay:** rebuild, `sudo install` it again and `sudo systemctl restart vnet-relay`. A restart ends every room in progress: players see "the relay session ended".

## Troubleshooting

The page's line under the picture (`window.dlNet`) and the game's own message boxes are the same messages, after "Network game failed: " in the page's console.

| Message or symptom | Likely cause |
|---|---|
| the page says "Could not load doomlegacy.js. Is the page served with the build next to it?" | a file is missing from the site: run `check-site.sh` |
| the game stops at start with "FullGraphics: setup drawmode failed" on a large screen (over 1600 x 1200 CSS pixels, every 1080p desktop) | a build from before `bugs.md` L84 was fixed: rebuild from a later `claudeai`; zooming the page to 125 % works around it |
| "The game could not start: ..." or "The game crashed: LinkError: WebAssembly.instantiate(): ..." | `doomlegacy.js` and `doomlegacy.wasm` from different builds: a cached old wasm (check `Cache-Control: no-cache` with `curl`) or a copy still in progress; reload |
| "The game data could not be downloaded: ... answered 404" (or 403, 500) | `doom1.wad` is not on the site, or `data.url` in `config.js` is wrong (`data-hosting.md`) |
| "The game data could not be downloaded from ...: the server may be down or unreachable, or does not allow this page to read it" | a data server on another origin without CORS headers; or a certificate the browser does not trust |
| the data is "larger than the ... bytes this page expects", or the SHA-256 differs | the file is not the declared one (a different IWAD, a repacked or cut file); `check-site.sh` shows size and SHA-256 |
| the page offers no way to host or join, or the game says "this page has no relay configured" or "a network game in the browser needs a relay" | `relay` in the deployed `config.js` is empty |
| "cannot create a room on relay ...: relay unreachable" / "cannot join room CODE on relay ...: relay unreachable" (browser) | the relay is not running, Apache's `/vnet` proxy is missing, or the page's `Origin` is not in `-origins`: run the WebSocket `curl` check above (403 or 503) |
| "...: the relay did not answer (is its UDP address right, and is it running?)" (desktop) | UDP 7777 is not open or not forwarded, or the wrong `HOST:PORT` after `-relay` |
| "cannot join room CODE ...: no such room" | a wrong code, or the relay was restarted since the room was made |
| "cannot join room CODE ...: room is full" | the room has `-max-members` members |
| "cannot join room CODE: the host did not answer within 20 s (is the room code right, and is the host running a game?)" | the host's game is not running, or is stopped (a frozen tab) |
| "Server 1 refuses connection: Incompatible client ..." | the player's build has another `NETWORK_VERSION` than the host's (see [Builds must match](#builds-must-match)): reload the page, or rebuild the desktop game from the commit the site runs |
| "You cannot connect to this server since it uses ..." | the joiner's IWAD is not the host's |
| "Server Timeout: the host stopped answering" | the host's machine sent nothing for 15 s (closed tab, lost connection), or this page was frozen for that long (`bugs.md` L74) |
| "Server has Shutdown: the host ended the game" | the host left the game |
| "the relay session ended: session closed by the relay" | this machine was silent for 15 s, or the relay restarted or closed the room |
| a player who joins late sees "The server waited 20 s for your game to load..." | the joiner was too slow to load the savegame (the host refused it and the room goes on) |
| two players at home never connect directly, others do | they are in different subnets: [Direct connections at home](#direct-connections-at-home). A firewall between them that blocks UDP has the same effect |
| browsers always say `relay-ws`, never `relay-wt` | UDP 443 is closed or not forwarded, the WebSocket-only drop-in is loaded (`systemctl cat vnet-relay`), or the relay cannot read its certificate copy (see its log) |
| joining takes about 3 s longer than it should | the game tries WebTransport first; with UDP 443 closed and silently dropped (or the relay without WebTransport) it waits for that try to time out. Harmless |
| `?test=1` seems to do nothing on the site | as designed: `testMode` is `false` (section 2) |
| `wt_rx_queue_drops` or `wt_datagram_drops` grows in `/stats` | the relay's WebTransport queues overflowed: see the relay's README, "Sizing WebTransport" |
| `rate_limited` grows in `/stats` during games | a member sends more than `-client-pps` or `-client-bps` allow: a stalled game that resends (a room of 15 or more starting together, `bugs.md` L90), or a room of more than 14 players: see the limits above |
| the relay logs a certificate warning | the renewal hook did not run: run it by hand and check `sudo certbot renew --dry-run` |

## What was checked where

This guide was followed end to end in the project's cloud container, which is Ubuntu 24.04 (x86_64) with Ubuntu's `apache2` package (Apache 2.4.58), not Arch, by `tests/deploy/check-deploy.sh` (`doco/browser/building.md` §14 says how to run it). It takes this file's blocks as they are (each after a `check-deploy` comment: the `rsync` line, the `config.js` settings, the module lines, `doom.conf` and the one without TLS, the build lines, the `useradd` line, the unit and the WebSocket-only drop-in, the certificate hook, the sysctl line, the `curl` checks, the desktop player's command) and:

- deploys exactly the files the `rsync` line names, checking them against the file table and `build/wasm/bin`, into `/srv/http/games/doom`, with the build's `config.js` carrying the settings block of section 2;
- runs Ubuntu's Apache with a small `httpd.conf` of its own in Arch's layout (`ServerRoot`, `modules/`, `<Directory "/srv/http">` with `Indexes` as Arch has it, the seven modules the game needs besides the module lines above, autoindex among them, and `Include` of `doom.conf`; not Arch's full default file with its 26 modules and its other `Include`s), a self-signed certificate for `game.example.org` in Let's Encrypt's layout instead of a real one, and `game.example.org` mapped to 127.0.0.1 in `/etc/hosts`; `apachectl configtest` says "Syntax OK";
- builds the relay with the server build line and the aarch64 binary with the cross-compile line (checked to be an ARM aarch64 executable, not run), creates the user with the `useradd` line, runs the certificate hook as certbot would (and checks that it ignores another site's renewal), sets the two sysctl values with `sysctl -w` (and checks the file name), checks the unit with `systemd-analyze verify`, checks the unit's user and hardening lines, and runs the relay as that user with the unit's flags and capabilities, by hand (`setpriv`): the container has no systemd. It checks that the HTTP and stats listeners are on 127.0.0.1;
- runs every `curl` check of section 6 as written and compares the answers with the ones given, and a few more: the 403 and the 503, the redirect on port 80, the ACME path, a `304` for a revalidated `doomlegacy.wasm` (with `DeflateAlterETag NoChange`), no directory listing, no COOP/COEP headers; then `tests/deploy/check-site.sh` against the site;
- opens the deployed page with `?test=1&args=...` in Chromium (no test hooks, no test line, the game does not see the arguments, the IWAD downloaded through Apache and checked), then plays as the guide's play step does, on the site's own page (`testMode: false`, its own `doom1.wad`; `tests/web/site-play.js`): one Chromium opens `?host` and clicks, reads the invite link from the room panel; a second Chromium opens that link and clicks; a native `doomlegacy` joins over UDP 7777 with the code from the guide's desktop block. They are in one game when both pages' panels list the same three players ("Players: 3 of 8"), the second page's start button and panel name the same room, the native game's own state (`-teststate`) shows E1M1 with a level time that keeps rising, and no log shows a desync, kick, relay failure or page error; three times. With the guide's default the pages used WebTransport; with `--ws`, the WebSocket (the check reads `vnet: transport relay-wt` or `relay-ws` from the console). The pages cannot write per-tic records on the site itself (that needs test mode, which the site rightly lacks), so the script also makes a test-mode copy of the site next to it, only while the games run (the guide does not mention it), plays Freedoom 1 there with two Chromium pages and a native player for 30 s, three times, and compares every machine's per-tic record (`-testdump`) with the host's on every tic;
- with `--no-tls`, the same over plain HTTP and `ws://`.

Chromium reached `game.example.org` through `--host-resolver-rules` and trusted the self-signed certificate by its key hash (`--ignore-certificate-errors-spki-list`); for WebTransport it also needed `--webtransport-developer-mode` (without it Chromium refuses QUIC to a certificate that has no public root, even one it trusts otherwise). A real certificate needs none of that. The `rsync` line was run into a local directory.

Not checked there: certbot and Let's Encrypt (no public host name), the renewal timer and the Apache reload hook, systemd itself (`systemctl`, `journalctl`), `sysctl --system` reading the file (the values were set with `sysctl -w` instead), `pacman`, `ssh` to a server, Arch's own `httpd.conf`, paths and package versions, an aarch64 machine, Firefox, and a real network between the players. The shareware `DOOM1.WAD` through the same set-up shows one difference between machines, in the record of a single tic a second into the game, when a browser is the guest (`bugs.md` L91): the page, the data, the game start and the play step above are checked with it, and are what `check-deploy.sh` plays on the site's own page; the per-tic comparison is done through its test-mode copy with Freedoom, as listed above. Rooms of more than 14 players were not played (`bugs.md` L90).

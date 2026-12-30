#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Checks a deployed browser game against doco/browser/deploy.md (brief 06): the files, their types, encodings and cache
# headers, the game data, config.js (test mode off, a relay), the WebSocket upgrade through /vnet, the redirect from
# port 80. It only reads (GET and HEAD requests, one WebSocket handshake); it is for the operator, after a deployment
# and after an update, and for the container validation (tests/deploy/check-deploy.sh).
#
#   tests/deploy/check-site.sh URL [options]
#
#   URL                  the page's directory, e.g. https://game.example.org/games/doom/
#   --cacert FILE        trust this CA or certificate (a self-signed test site)
#   --insecure           do not check the certificate (never against a real site)
#   --origin ORIGIN      the Origin the WebSocket check sends (default: the URL's scheme and host)
#   --no-data            the IWAD is on another server or is not doom1.wad: skip the data checks
#   --no-relay           the site has no relay (config.js relay is ''): skip the /vnet checks
#   --any-origin         the relay is run without -origins: do not require a refusal of a foreign Origin
#   --no-redirect        do not check that http:// is redirected to https:// (a site that is http only, or has no port 80)
#   --test-mode-ok       testMode: true is expected (a test copy of the site; never a public one)
#   -h, --help
#
# Each check prints "ok:" or "FAIL:"; the exit status is 0 when none failed, 1 otherwise, 2 for a bad call.
# Needs curl, python3 (only to read the wasm's first bytes and the IWAD's hash), and a network that reaches the site.
set -uo pipefail

url=""; curl_opts=(); origin=""; data=1; relay=1; any_origin=0; redirect=1; testmode_ok=0
while [ $# -gt 0 ]; do
    case "$1" in
        --cacert) curl_opts+=(--cacert "${2:?}"); shift 2 ;;
        --insecure) curl_opts+=(-k); shift ;;
        --origin) origin="${2:?}"; shift 2 ;;
        --no-data) data=0; shift ;;
        --no-relay) relay=0; shift ;;
        --any-origin) any_origin=1; shift ;;
        --no-redirect) redirect=0; shift ;;
        --test-mode-ok) testmode_ok=1; shift ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        -*) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
        *) [ -z "$url" ] && url="$1" || { echo "one URL only" >&2; exit 2; }; shift ;;
    esac
done
[ -n "$url" ] || { echo "usage: check-site.sh URL [options] (see --help)" >&2; exit 2; }
command -v curl >/dev/null && command -v python3 >/dev/null || { echo "needs curl and python3" >&2; exit 2; }
case "$url" in http://*|https://*) ;; *) echo "URL must start with http:// or https://" >&2; exit 2 ;; esac
url="${url%/}/"
scheme="${url%%://*}"
hostport="${url#*://}"; hostport="${hostport%%/*}"
host="${hostport%%:*}"
[ -n "$origin" ] || origin="$scheme://$hostport"

fails=0
ok()   { echo "ok:   $*"; }
bad()  { echo "FAIL: $*"; fails=$((fails + 1)); }
note() { echo "== $*"; }
tmp="$(mktemp -d "${TMPDIR:-/tmp}/check-site.XXXXXX")" || exit 2
trap 'rm -rf "$tmp"' EXIT

# hdr FILE [curl options...]: the response headers of a HEAD-like request for $url$FILE (the body is not kept)
hdr() { local f="$1"; shift; curl -sI "${curl_opts[@]}" "$@" "$url$f" | tr -d '\r'; }
status() { printf '%s\n' "$1" | sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p'; }
header() { printf '%s\n' "$1" | sed -n "s/^$2: *//Ip" | tail -1; }

# ---- the page and its files -------------------------------------------------------------------------
note "the page's files at $url"
for spec in "index.html|text/html" "page.js|(text|application)/javascript" "lobby.js|(text|application)/javascript" "pwads.js|(text|application)/javascript" "hires.js|(text|application)/javascript" "look.js|(text|application)/javascript" "data.js|(text|application)/javascript" \
            "iwads.js|(text|application)/javascript" "config.js|(text|application)/javascript" "page.css|text/css" \
            "doomlegacy.js|(text|application)/javascript"; do
    f="${spec%%|*}"; ty="${spec#*|}"
    h="$(hdr "$f")"
    if [ "$(status "$h")" != 200 ]; then bad "$f: HTTP $(status "$h"), not 200 (is it deployed? deploy.md section 1 lists the files)"; continue; fi
    t="$(header "$h" content-type)"; cc="$(header "$h" cache-control)"
    printf '%s' "$t" | grep -Eqi "^($ty)" && ok "$f: 200, $t" || bad "$f: Content-Type is \"$t\", expected $ty"
    printf '%s' "$cc" | grep -qi 'no-cache' && ok "$f: Cache-Control: $cc" || bad "$f: Cache-Control is \"$cc\", not no-cache: a redeploy would not reach a returning visitor, and the files of two builds can meet (deploy.md, Apache)"
done
# the page itself at the directory URL
h="$(hdr "")"
[ "$(status "$h")" = 200 ] && printf '%s' "$(header "$h" content-type)" | grep -qi '^text/html' && ok "the directory URL serves the page (200, text/html)" \
    || bad "the directory URL answers $(status "$h") $(header "$h" content-type): no DirectoryIndex index.html, or a missing file?"

# the wasm: type, encoding, cache, and that it is wasm
h="$(hdr doomlegacy.wasm -H 'Accept-Encoding: gzip')"
[ "$(status "$h")" = 200 ] || bad "doomlegacy.wasm: HTTP $(status "$h")"
t="$(header "$h" content-type)"
[ "$t" = application/wasm ] && ok "doomlegacy.wasm: Content-Type: application/wasm" \
    || bad "doomlegacy.wasm: Content-Type is \"$t\", not application/wasm (the browser refuses to stream-compile it; AddType application/wasm .wasm)"
ce="$(header "$h" content-encoding)"
[ "$ce" = gzip ] && ok "doomlegacy.wasm: Content-Encoding: gzip (2.9 MB becomes about 1 MB)" || bad "doomlegacy.wasm: Content-Encoding is \"$ce\", not gzip (AddOutputFilterByType DEFLATE application/wasm)"
printf '%s' "$(header "$h" cache-control)" | grep -qi 'no-cache' && ok "doomlegacy.wasm: Cache-Control: no-cache" \
    || bad "doomlegacy.wasm: Cache-Control is \"$(header "$h" cache-control)\", not no-cache: a browser could keep an old wasm next to a new doomlegacy.js"
if curl -s "${curl_opts[@]}" --compressed -o "$tmp/game.wasm" "$url"doomlegacy.wasm && [ "$(head -c 4 "$tmp/game.wasm" | od -An -tx1 | tr -d ' ')" = 0061736d ]; then
    ok "doomlegacy.wasm: the downloaded bytes start with the wasm magic ($(stat -c %s "$tmp/game.wasm") bytes)"
else bad "doomlegacy.wasm: the downloaded bytes are not WebAssembly (an error page, or a proxy that rewrote them?)"; fi
etag="$(header "$h" etag)"
if [ -n "$etag" ]; then
    r="$(hdr doomlegacy.wasm -H 'Accept-Encoding: gzip' -H "If-None-Match: $etag")"
    [ "$(status "$r")" = 304 ] && ok "doomlegacy.wasm: a revalidation with its ETag gets 304 (a returning visitor downloads nothing)" \
        || bad "doomlegacy.wasm: a revalidation with its ETag ($etag) gets $(status "$r"), not 304: every page load downloads the whole wasm (DeflateAlterETag NoChange, Apache 2.4.58 or later; or the ETag is rewritten by something in front)"
else bad "doomlegacy.wasm: no ETag header"; fi

# legacy.wad (the build's own file, not game data)
h="$(hdr legacy.wad)"
[ "$(status "$h")" = 200 ] && ok "legacy.wad: 200" || bad "legacy.wad: HTTP $(status "$h")"
printf '%s' "$(header "$h" cache-control)" | grep -qi 'no-cache' && ok "legacy.wad: Cache-Control: no-cache (it belongs to the build)" \
    || bad "legacy.wad: Cache-Control is \"$(header "$h" cache-control)\": a *.wad rule meant for the game data also caught it; it must follow the build, so no-cache"

# ---- config.js ----------------------------------------------------------------------------------------
note "config.js"
curl -s "${curl_opts[@]}" -o "$tmp/config.js" "$url"config.js
# What config.js sets, evaluated (node) rather than read as text: a file can keep "testMode: false" in its object and set
# window.DL_CONFIG.testMode = true afterwards, or select another data entry (data: freedoom1).
cfg_testmode=""; relay_url=""; data_url=""; data_size=""; data_sha=""; cfg_ok=0
if command -v node >/dev/null; then
    evald="$(node -e '
        const vm = require("vm"), fs = require("fs");
        const w = {}; const ctx = vm.createContext({ window: w, console });
        try { vm.runInContext(fs.readFileSync(process.argv[1], "utf8"), ctx, { timeout: 2000 }); } catch (e) { console.log("ERROR " + e.message); process.exit(0); }
        const c = w.DL_CONFIG;
        if (!c || typeof c !== "object") { console.log("ERROR window.DL_CONFIG is not set"); process.exit(0); }
        const d = c.data || {};
        console.log("TESTMODE " + String(c.testMode));
        console.log("RELAY " + (typeof c.relay === "string" ? c.relay : ""));
        console.log("URL " + (d.url || "")); console.log("SIZE " + (d.size || 0)); console.log("SHA " + (d.sha256 || ""));
    ' "$tmp/config.js" 2>&1)"
    case "$evald" in
        ERROR*|"") bad "config.js does not evaluate: ${evald#ERROR }" ;;
        *) cfg_ok=1
           cfg_testmode="$(printf '%s\n' "$evald" | sed -n 's/^TESTMODE //p')"; relay_url="$(printf '%s\n' "$evald" | sed -n 's/^RELAY //p')"
           data_url="$(printf '%s\n' "$evald" | sed -n 's/^URL //p')"; data_size="$(printf '%s\n' "$evald" | sed -n 's/^SIZE //p')"
           data_sha="$(printf '%s\n' "$evald" | sed -n 's/^SHA //p')" ;;
    esac
else
    # no node: read it as text, and refuse what text cannot settle: any testMode assignment other than one "testMode: false"
    cfg="$(sed 's|^[[:space:]]*//.*$||' "$tmp/config.js")"
    n_tm="$(printf '%s' "$cfg" | grep -c 'testMode')"
    if [ "$n_tm" = 1 ] && printf '%s' "$cfg" | grep -Eq "testMode['\"]?: *false"; then cfg_testmode=false; cfg_ok=1
    elif printf '%s' "$cfg" | grep -Eq "testMode['\"]?: *true"; then cfg_testmode=true; cfg_ok=1
    else cfg_testmode="unclear"; cfg_ok=1; fi
    relay_url="$(printf '%s' "$cfg" | sed -n "s/^ *relay: *['\"]\([^'\"]*\)['\"].*/\1/p" | head -1)"
    data_url="$(printf '%s' "$cfg" | sed -n "s/^ *url: *['\"]\([^'\"]*\)['\"].*/\1/p" | head -1)"
    data_size="$(printf '%s' "$cfg" | sed -n "s/^ *size: *\([0-9]*\).*/\1/p" | head -1)"
    data_sha="$(printf '%s' "$cfg" | sed -n "s/^ *sha256: *['\"]\([0-9a-f]*\)['\"].*/\1/p" | head -1)"
    note "no node: config.js is read as text (install node for the exact check: a later assignment or another data entry is not seen)"
    if printf '%s' "$cfg" | grep -Eq 'DL_CONFIG\.[A-Za-z_]+ *='; then bad "config.js assigns to a property of window.DL_CONFIG after its definition (a later change of the data or of testMode): needs node to be read"; fi
    if printf '%s' "$cfg" | grep -Eq 'data: *[A-Za-z_]'; then bad "config.js selects its data by name (data: NAME): needs node to know which file"; fi
fi
if [ "$cfg_ok" = 1 ]; then
    case "$cfg_testmode" in
        true) [ "$testmode_ok" = 1 ] && ok "config.js: testMode is true (a test copy, as asked with --test-mode-ok)" \
                || bad "config.js sets testMode to true: a link with ?test=1 hands a visitor's game any command-line argument (deploy.md, config.js). Set it to false" ;;
        false) ok "config.js: testMode is false" ;;
        unclear) bad "config.js sets testMode in a way text cannot settle (an assignment other than a single testMode: false): needs node" ;;
        *) bad "config.js: testMode is \"$cfg_testmode\", not false: it is from a build before brief 06 (the page then acts on ?test=1 anywhere), or hand-edited" ;;
    esac
fi
pagejs="$(curl -s "${curl_opts[@]}" "$url"page.js)"      # (not piped into grep -q: with pipefail a match that ends the pipe early would count as a failure)
[[ "$pagejs" == *"DL_CONFIG.testMode"* ]] && ok "page.js has the test-mode gate (testMode is read)" \
    || bad "page.js does not read testMode: a build from before brief 06 acts on ?test=1 on any host"
if [ -z "$relay_url" ]; then
    [ "$relay" = 0 ] && ok "config.js: relay is empty (no network games, as asked)" || { bad "config.js: relay is empty: the page offers no network game (use --no-relay if that is meant)"; relay=0; }
else
    ok "config.js: relay: '$relay_url'"
    printf '%s' "$relay_url" | grep -Eq '^wss?://[]A-Za-z0-9.:[-]+/' || bad "config.js: relay is not a lower-case ws:// or wss:// URL with a path"
    [ "$scheme" = https ] && ! printf '%s' "$relay_url" | grep -q '^wss://' && bad "the page is https but the relay is $relay_url: a browser refuses a ws:// connection from an https page (mixed content)"
fi

# ---- the game data ------------------------------------------------------------------------------------
if [ "$data" = 1 ]; then
    note "the game data (data-hosting.md)"
    if [ -z "$data_url" ] || printf '%s' "$data_url" | grep -q '^[a-z]*://'; then
        bad "config.js data.url is \"$data_url\": not a file next to the page (use --no-data when the IWAD is on another server)"
    else
        h="$(hdr "$data_url" -H 'Accept-Encoding: gzip')"
        [ "$(status "$h")" = 200 ] || bad "$data_url: HTTP $(status "$h")"
        t="$(header "$h" content-type)"
        [ "$t" = application/octet-stream ] && ok "$data_url: Content-Type: application/octet-stream" || bad "$data_url: Content-Type is \"$t\" (AddType application/octet-stream .wad)"
        [ "$(header "$h" content-encoding)" = gzip ] && ok "$data_url: Content-Encoding: gzip (4.2 MB becomes 1.8 MB)" || bad "$data_url: not gzip-encoded (AddOutputFilterByType DEFLATE application/octet-stream)"
        [ -n "$(header "$h" etag)" ] && ok "$data_url: has an ETag" || bad "$data_url: no ETag"
        cc="$(header "$h" cache-control)"
        printf '%s' "$cc" | grep -qi 'max-age' && ok "$data_url: Cache-Control: $cc" || bad "$data_url: Cache-Control is \"$cc\" (public, max-age=86400 is recommended for the data)"
        curl -s "${curl_opts[@]}" --compressed -o "$tmp/data.wad" "$url$data_url"
        got="$(python3 -I -c 'import hashlib,sys; d=open(sys.argv[1],"rb").read(); print(len(d), hashlib.sha256(d).hexdigest())' "$tmp/data.wad")"
        if [ -n "$data_size" ] && [ -n "$data_sha" ]; then
            [ "$got" = "$data_size $data_sha" ] && ok "$data_url, downloaded and decompressed, is the file config.js declares ($data_size bytes, SHA-256 $data_sha)" \
                || bad "$data_url is \"$got\" (size, SHA-256) but config.js declares \"$data_size $data_sha\": the page would refuse it"
        else bad "config.js declares no size or sha256 for the data: the page then checks only that it is an IWAD"; fi
        case "$data_sha" in
            1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771) ok "the declared SHA-256 is the shareware DOOM1.WAD 1.9 (the only IWAD that may be offered for download, decision D14)" ;;
            7323bcc168c5a45ff10749b339960e98314740a734c30d4b9f3337001f9e703d|a8772e088847032510d97ba2312406a6998f21cbab44d4ff10696faa9c0ecd4b) ok "the declared SHA-256 is Freedoom 0.13.0 (BSD-3-Clause)" ;;
            *) bad "the declared SHA-256 is neither the shareware DOOM1.WAD nor Freedoom 0.13.0: is it a registered IWAD? Those must never be put on a public site" ;;
        esac
    fi
fi

# ---- no directory listing, no needless headers -------------------------------------------------------
note "the rest of the directory"
h="$(hdr "no-such-file-check-site")"
[ "$(status "$h")" = 404 ] && ok "a missing file answers 404" || bad "a missing file answers $(status "$h"), not 404"
h="$(hdr doomlegacy.wasm)"
printf '%s' "$h" | grep -qi '^cross-origin-\(opener\|embedder\)-policy' && bad "COOP/COEP headers are sent: none are needed (the build uses no threads), and COEP would block cross-origin data" \
    || ok "no COOP/COEP headers (none are needed: the build uses no threads)"

# ---- the relay through the web server -----------------------------------------------------------------
if [ "$relay" = 1 ] && [ -n "$relay_url" ]; then
    note "the relay: $relay_url (Origin $origin)"
    ws_http="${relay_url/#wss:/https:}"; ws_http="${ws_http/#ws:/http:}"
    upg() {  # upg ORIGIN: the status line of a WebSocket upgrade request
        curl -si "${curl_opts[@]}" --http1.1 -N --max-time 3 "$ws_http" -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
            -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H "Origin: $1" | head -1 | tr -d '\r'
    }
    r="$(upg "$origin")"
    case "$r" in
        "HTTP/1.1 101"*) ok "the WebSocket upgrade through the web server: $r" ;;
        "HTTP/1.1 403"*) bad "the WebSocket upgrade: 403 Forbidden: the relay's -origins does not list \"${origin#*://}\" (the page's host and port, exactly)" ;;
        "HTTP/1.1 502"*|"HTTP/1.1 503"*) bad "the WebSocket upgrade: ${r#HTTP/1.1 }: the relay is not running or not on the port ProxyPass names" ;;
        "HTTP/1.1 400"*) bad "the WebSocket upgrade: 400 Bad Request: ProxyPass /vnet has no upgrade=websocket (the relay got a plain request)" ;;
        "HTTP/1.1 200"*|"HTTP/1.1 404"*) bad "the WebSocket upgrade got an ordinary answer ($r): ProxyPass /vnet is missing" ;;
        "") bad "the WebSocket upgrade got no answer within 3 s (the proxy keeps the request: ProxyPass without upgrade=websocket, or the relay is hung)" ;;
        *) bad "the WebSocket upgrade: $r" ;;
    esac
    if [ "$any_origin" = 0 ] && [ "${r#HTTP/1.1 101}" != "$r" ]; then
        r="$(upg "$scheme://other.example.net")"
        case "$r" in
            "HTTP/1.1 403"*) ok "a page of another origin is refused (403): -origins is set" ;;
            *) bad "an upgrade from Origin $scheme://other.example.net got \"$r\", not 403: the relay is run without -origins (use --any-origin if that is meant)" ;;
        esac
    fi
fi

# ---- port 80 ------------------------------------------------------------------------------------------
if [ "$scheme" = https ] && [ "$redirect" = 1 ]; then
    note "port 80"
    purl="http://$host/${url#*://*/}"
    r="$(curl -s "${curl_opts[@]}" --max-time 5 -o /dev/null -D - "$purl" | tr -d '\r')"
    if [ "$(status "$r")" = 301 ] || [ "$(status "$r")" = 302 ] || [ "$(status "$r")" = 308 ]; then
        printf '%s' "$(header "$r" location)" | grep -q "^https://$hostport/" && ok "http://$host/ redirects to https ($(header "$r" location))" || bad "http://$host/ redirects to $(header "$r" location)"
    else bad "http://$host/ answers \"$(status "$r")\", not a redirect to https (--no-redirect if port 80 is not meant to be open)"; fi
fi

if [ "$fails" = 0 ]; then echo "PASS"; exit 0; fi
echo "FAILED: $fails check(s)"; exit 1

#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Settings whose defaults this port changes from upstream (README D13), as a fresh native game saves them.
#
#   tests/defaults.sh                 # build/native/bin/doomlegacy
#   tests/defaults.sh --bin FILE      # another binary (a build without the change: it fails)
#
# A game with an empty home directory plays 20 tics of E1M1 headless and quits; its config.cfg must hold:
#   tiredrun "Off"   (bugs.md L111: upstream's "easy" slows a running player to a quarter in 45 s)
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?--bin needs a file}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
iwad="$root/testdata/doom1.wad"
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy "$bin" -home "$work" -iwad "$iwad" -nosound -nomusic -noendtext \
    -warp 1 1 -testquit 20 > "$work/log" 2>&1 || { tail -5 "$work/log"; echo "the game failed" >&2; exit 2; }
cfg="$work/.doomlegacy/config.cfg"
[ -f "$cfg" ] || { echo "no config.cfg written" >&2; exit 2; }
fails=0
check() {  # name expected
    local got; got="$(sed -n "s/^$1 \"\(.*\)\"$/\1/p" "$cfg")"
    if [ "$got" = "$2" ]; then echo "   ok   $1 \"$got\""; else echo "  FAIL  $1 \"$got\" (want \"$2\")"; fails=$((fails+1)); fi
}
check tiredrun Off
if [ "$fails" = 0 ]; then echo "defaults: PASS"; else echo "defaults: $fails failed"; exit 1; fi

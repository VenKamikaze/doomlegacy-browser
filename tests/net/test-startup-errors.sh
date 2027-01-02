#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A wrong network option on the command line ends the game with its message, not with a crash (bugs.md L32).
#
#   tests/net/test-startup-errors.sh [--bin FILE]       # about 10 seconds
#
# Each option without its value, or one that this build does not have, alone and with -server, -dedicated and -connect.
# Exit status: 0 pass, 1 fail, 2 bad set-up. Runs build/asan when it is there (tests/savegame-malformed.sh builds it).
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/asan/bin/doomlegacy"; [ -x "$bin" ] || bin="$root/build/native/bin/doomlegacy"
case "${1:-}" in
    "") ;;
    --bin) bin="$(realpath "${2:?}")" ;;
    *) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; [ "$1" = -h ] || [ "$1" = --help ]; exit $(($? * 2)) ;;
esac
iwad="$root/testdata/freedoom1.wad"
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
work="$(mktemp -d "${TMPDIR:-/tmp}/startup-errors.XXXXXX")"; trap 'rm -rf "$work"' EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="detect_leaks=0"
one() {   # one NUMBER WORDS ARGUMENTS... : the game must end with status 255 and say WORDS after "Error: "
    local n="$1" words="$2" rc out; shift 2; mkdir "$work/$n"; out="$work/$n/out.txt"
    ( cd "$work/$n" && exec timeout -s KILL 50 "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext "$@" > "$out" 2>&1 < /dev/null ) 2> /dev/null
    rc=$?
    if [ "$rc" = 255 ] && grep -a '^Error: ' "$out" | grep -qF -- "$words" && ! grep -qa 'AddressSanitizer' "$out"; then echo "  ok   $*: $(grep -am1 '^Error: ' "$out")"
    else echo "  FAIL $*: exit $rc, $(grep -am1 '^Error: ' "$out" || echo 'no message')"; fi > "$work/$n/res"
}
n=0
for role in "" "-server 1" "-dedicated" "-connect 127.0.0.1"; do
    while IFS='|' read -r option words; do
        n=$((n + 1))
        # shellcheck disable=SC2086  # the roles are words
        one "$(printf %02d "$n")" "$words" $role "$option" &
        [ $((n % 4)) = 0 ] && wait
    done <<'F'
-udpport|syntax : -udpport
-clientport|syntax : -clientport
-bandwidth|usage : -bandwidth
-net|-net not supported
F
done
wait
cat "$work"/*/res
if [ "$(cat "$work"/*/res | grep -c '^  ok ')" = "$n" ]; then echo "startup-errors: PASS"; else echo "startup-errors: FAIL"; exit 1; fi

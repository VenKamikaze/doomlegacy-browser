#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Damaged savegames (bugs.md L43): each is refused, or loads and plays on, and neither reads or writes where it must not.
# And a level with a script keeps the script's variables, arrays and waits in a savegame (bugs.md L165).
#
#   tests/savegame-fuzz.sh               # 3 x 150 damaged savegames, at the same time (about a minute)
#   tests/savegame-fuzz.sh --count N     # 3 x N
#   tests/savegame-fuzz.sh --seed N      # other damage (default 1)
#   tests/savegame-fuzz.sh --bin FILE    # another binary to load with (an AddressSanitizer build)
#   tests/savegame-fuzz.sh --keep        # keep the work directory and print it
#
# Three real savegames: a level of Freedoom 1 with bots and many monsters, a small level of Freedoom 2 with scrolling walls, and
# a level with a script where lifts, crushers, a door, wind and a fading light are at work (tests/tools/make-script-wad.py).
# The game itself damages them, loads them one after the other, plays 5 tics of each that loads and draws it (-testfuzzload,
# src/test_dump.c).  A build with the sanitizers (build/asan) says what goes wrong.  Overflow in the arithmetic is not counted
# here: a thing that a damaged savegame puts 32000 units away gives that, and nothing worse.
# Exit status: 0 pass, 1 fail, 2 bad set-up.
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="$root/build/asan/bin/doomlegacy"
nat="$root/build/native/bin/doomlegacy"
count=150
seed=1
keep=0
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --count) count="${2:?}"; shift 2 ;;
        --seed) seed="${2:?}"; shift 2 ;;
        --keep) keep=1; shift ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
fd1="$root/testdata/freedoom1.wad"; fd2="$root/testdata/freedoom2.wad"
[ -f "$fd1" ] && [ -f "$fd2" ] || { echo "no Freedoom in testdata (scripts/fetch-test-data.sh)" >&2; exit 2; }
[ -x "$nat" ] || { echo "no native binary at $nat (scripts/build-native.sh)" >&2; exit 2; }
[ -x "$bin" ] || { echo "no game binary at $bin (tests/savegame-malformed.sh builds build/asan)" >&2; exit 2; }

work="$(mktemp -d "${TMPDIR:-/tmp}/savegame-fuzz.XXXXXX")"
if [ "$keep" = 1 ]; then echo "work directory: $work"; else trap 'rm -rf "$work"' EXIT; fi
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy
export ASAN_OPTIONS="halt_on_error=0:detect_leaks=0"
fail=0
ok()  { echo "  ok   $*"; }
bad() { echo "  FAIL $*"; fail=1; }

game() {   # game NAME BINARY SECONDS ARGUMENTS... : in $work/NAME, with its output in out.txt and its exit status in exit
    local dir="$work/$1" b="$2" s="$3"; shift 3
    mkdir -p "$dir/h"
    ( cd "$dir" && timeout -s KILL "$s" "$b" -home "$dir/h" -nosound -nomusic -noendtext -skill 4 "$@" > out.txt 2>&1; echo $? > exit )
}

python3 -I "$root/tests/tools/make-script-wad.py" "$fd1" E1M1 "$work/script.wad" || { echo "could not make the PWAD" >&2; exit 2; }
game bots "$nat" 60 -iwad "$fd1" -nodraw -warp 1 3 +botgen 1 +botrandseed 136 -testaddbots 10 2 -testarm -testdump x.bin -testsave 400 ../bots.sav -testquit 400 &
game scroll "$nat" 60 -iwad "$fd2" -nodraw -warp 31 -testdump x.bin -testsave 60 ../scroll.sav -testquit 60 &
game script "$nat" 60 -iwad "$fd1" -file "$work/script.wad" -nodraw -warp 1 1 -testwalk 1 60 -testdump x.bin -teststate 200 200 -testsave 60 ../script.sav -testquit 201 &
wait
for v in bots scroll script; do [ -s "$work/$v.sav" ] || { echo "could not make the savegame $v" >&2; tail -n 3 "$work/$v/out.txt" >&2; exit 2; }; done

echo "== a level with a script, saved at tic 60"
things() { awk '/^tic/ { on = ($0 ~ /leveltime=198 /) } on && /type=14 / { print $4, $5, $6, $NF }' "$1" | sort; }
game load "$bin" 60 -iwad "$fd1" -file "$work/script.wad" -nodraw -testload ../script.sav -testdump x.bin -teststate 199 202 -testquit 204
things "$work/script/x.bin.state" > "$work/a"; things "$work/load/x.bin.state" > "$work/b" 2>/dev/null
n="$(wc -l < "$work/a")"
if [ "$n" -gt 15 ] && cmp -s "$work/a" "$work/b"; then ok "138 tics after the load the script has put the same $n things in the same places"
else bad "after the load the script has done something else ($n things, and $(wc -l < "$work/b"))"; tail -n 3 "$work/load/out.txt" | cut -c1-160; fi

echo "== damaged savegames, loaded with $bin"
game fuzz-bots "$bin" 600 -iwad "$fd1" -testfuzzload ../bots.sav "$count" "$seed" &
game fuzz-scroll "$bin" 600 -iwad "$fd2" -testfuzzload ../scroll.sav "$count" "$((seed + 1000))" &
game fuzz-script "$bin" 600 -iwad "$fd1" -file "$work/script.wad" -testfuzzload ../script.sav "$count" "$((seed + 2000))" &
wait
for v in bots scroll script; do
    o="$work/fuzz-$v/out.txt"
    line="$(grep -a '^TEST: fuzz: ' "$o")"
    loaded="$(sed -n 's/^TEST: fuzz: \([0-9]*\) loaded.*/\1/p' <<< "$line")"
    refused="$(sed -n 's/.* \([0-9]*\) refused$/\1/p' <<< "$line")"
    wrong="$(grep -aE 'ERROR: AddressSanitizer|runtime error: ' "$o" | grep -avE 'signed integer overflow|left shift of|outside the range of representable|cannot be represented in type|division by zero' | sed 's/^==[0-9]*==//' | sort | uniq -c | head -5)"
    if [ "$(cat "$work/fuzz-$v/exit")" != 0 ] || [ -z "$line" ]; then
        bad "$v: the game did not get through them: exit $(cat "$work/fuzz-$v/exit") at $(grep -a '^TEST: fuzz [0-9]' "$o" | tail -n 1)"
        grep -aE 'ERROR: |^Error|    #[0-3] ' "$o" | tail -n 5 | cut -c1-160
    elif [ -n "$wrong" ]; then bad "$v: $line"; cut -c1-200 <<< "$wrong"
    elif [ $((loaded * 10)) -lt "$count" ] || [ $((refused * 10)) -lt "$count" ]; then bad "$v: the damage is not what it was meant to be: $line"
    else ok "$v: ${line#TEST: fuzz: }"; fi
done
[ "$fail" = 0 ] && echo "savegame-fuzz: PASS" || echo "savegame-fuzz: FAIL"
exit "$fail"

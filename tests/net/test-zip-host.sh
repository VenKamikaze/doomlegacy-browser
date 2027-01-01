#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A joiner of a native host that plays with a .zip (bugs.md L131). Headless games over plain UDP on loopback.
#
#   tests/net/test-zip-host.sh [--bin FILE] [--iwad NAME] [--keep DIR] [CASE...]
#
#   zip       the host has -file pack.zip (two PWADs and a .deh in it), the joiner has nothing: it gets the zip, and both
#             run the same tics on the changed map
#   have      the joiner has the same zip with -file already: nothing is sent, and both run the same tics
#   iwad      an IWAD is in the zip, under a harmless name: the host refuses to send it, and the joiner is told and stops
#   inner     another .zip is in the zip: nobody knows what is in that one, so it is not sent either
#   gone      the host's zip was deleted after it started: the joiner is told and stops
# Exit 0: all passed, 1: a check failed, 2: bad set-up.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
iwad="$root/testdata/doom1.wad"; map="1 1"; keep=""; cases=()
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --iwad) iwad="$root/testdata/${2:?}"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        zip|have|iwad|inner|gone) cases+=("$1"); shift ;;
        *) echo "unknown: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ ${#cases[@]} -gt 0 ] || cases=(zip have iwad inner gone)
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")"
if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/ziphost.XXXXXX")"; fi
if [ ${#cases[@]} -gt 1 ]; then     # all at once, each on its own ports and in its own directory
    for c in "${cases[@]}"; do "${BASH_SOURCE[0]}" --bin "$bin" --iwad "$(basename "$iwad")" --keep "$work/$c" "$c" > "$work/$c.txt" 2>&1 & done
    fail=0
    for p in $(jobs -p); do wait "$p" || fail=1; done
    for c in "${cases[@]}"; do cat "$work/$c.txt"; done | grep -v "^zip-host:"
    [ -n "$keep" ] || rm -rf "$work"
    [ "$fail" = 0 ] && echo "zip-host: PASS" || echo "zip-host: FAIL"
    exit "$fail"
fi
pids=()
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; wait 2>/dev/null; [ -n "$keep" ] || rm -rf "$work"; }
trap cleanup EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="${ASAN_OPTIONS:-halt_on_error=0:detect_leaks=0}"
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
has() { grep -qiE -- "$1" "$2" 2>/dev/null; echo $?; }
tics() { [ -f "$1" ] && echo $(( $(stat -c %s "$1") / 28 )) || echo 0; }

python3 -I "$root/tests/tools/make-pwads.py" "$iwad" "$work/wads" > /dev/null || exit 2
python3 -I - "$work/wads" <<'P' || exit 2
import sys, zipfile
d = sys.argv[1] + '/'
deh = 'Patch File for DeHackEd v3.0\nDoom version = 19\nPatch format = 6\n\nThing 2 (Trooper)\nHit points = 90\n'
def make(name, extra):
    with zipfile.ZipFile(d + name, 'w', zipfile.ZIP_DEFLATED) as z:
        z.write(d + 'res.wad', 'res.wad')
        z.write(d + 'map-b.wad', 'map-b.wad')
        z.writestr('extra.deh', deh)
        for src, as_ in extra:
            z.write(d + src, as_)
make('mod.zip', [])
make('hides.zip', [('iwad-renamed.wad', 'docs/music.dat')])
make('nested.zip', [('hides.zip', 'more.zip')])
P

run() {   # CASE ZIP [joiner's args...]: starts both, waits; sets took (s), sp, jp (ids)
    local name="$1" zip="$2"; shift 2
    local port=$((20000 + RANDOM % 20000)) i
    mkdir -p "$work/$name/s" "$work/$name/j" "$work/$name/files"
    cp "$work/wads/$zip" "$work/$name/files/$zip"
    ( cd "$work/$name/s" && exec "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext -skill 3 -server 1 -udpport "$port" -warp $map \
        -file "$work/$name/files/$zip" -testdump s.bin > out.txt 2>&1 ) &
    sp=$!; pids+=("$sp")
    for i in $(seq 1 60); do [ "$(tics "$work/$name/s/s.bin")" -ge 105 ] && break; sleep 0.5; done
    [ "$name" = gone ] && rm "$work/$name/files/$zip"
    ( cd "$work/$name/j" && exec "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext -skill 3 -connect 127.0.0.1 -udpport "$port" \
        -clientport $((port + 1)) "$@" -testdump j.bin > out.txt 2>&1 ) &
    jp=$!; pids+=("$jp")
}
stop() { kill -TERM "$sp" "$jp" 2>/dev/null; sleep 1; kill -KILL "$sp" "$jp" 2>/dev/null; wait "$sp" "$jp" 2>/dev/null; }

for c in "${cases[@]}"; do
    echo "== $c"
    d="$work/$c"
    case "$c" in
        zip|have)
            args=(); [ "$c" = have ] && args=(-file "$work/wads/mod.zip")
            run "$c" mod.zip "${args[@]}"
            for i in $(seq 1 60); do [ "$(tics "$d/j/j.bin")" -ge 350 ] && break; sleep 0.5; done
            cp "$d/s/s.bin" "$d/s.run"; cp "$d/j/j.bin" "$d/j.run" 2>/dev/null
            stop
            n="$(tics "$d/j.run")"
            check "the joiner played 10 s ($n tics)" $([ "$n" -ge 350 ]; echo $?)
            res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$d/s.run" "$d/j.run" 2>&1)"; rc=$?
            check "host and joiner: every tic both files have is identical (${res%%$'\n'*})" $rc
            check "$([ "$c" = zip ] && echo "the host sent the zip, and nothing else" || echo "the host sent nothing")" \
                $([ "$(grep -c "TEST: file sent" "$d/s/out.txt")" = "$([ "$c" = zip ] && echo 1 || echo 0)" ]; echo $?)
            [ "$c" = have ] && check "the joiner loaded what is in it" $([ "$(grep -c "Loading dehacked from extra.deh" "$d/j/out.txt")" = 1 ]; echo $?)
            [ "$c" = zip ] && check "its copy is the host's" $(cmp -s "$(find "$d/j" -iname mod.zip | head -1)" "$work/wads/mod.zip"; echo $?) ;;
        iwad|inner|gone)
            case "$c" in iwad) z=hides.zip; why="IWAD" ;; inner) z=nested.zip; why="another .zip|archive" ;; gone) z=mod.zip; why="cannot|can not|no longer" ;; esac
            run "$c" "$z"
            t0=$SECONDS
            for i in $(seq 1 40); do grep -q "refuses connection" "$d/j/out.txt" && break; sleep 0.5; done
            took=$((SECONDS - t0)); sleep 2
            check "the joiner was told within 15 s, and why ($took s: $(grep -m1 "refuses connection" "$d/j/out.txt" | cut -c1-120))" \
                $([ "$took" -le 15 ] && grep -qE "refuses connection.*($why)" "$d/j/out.txt"; echo $?)
            check "it is not in the game, and has no part of the zip" $([ "$(tics "$d/j/j.bin")" -lt 200 ] && ! find "$d/j" -iname "$z" -size +0 | grep -q .; echo $?)
            n0="$(tics "$d/s/s.bin")"; sleep 2; n1="$(tics "$d/s/s.bin")"
            check "the host plays on ($n0, then $n1 tics)" $([ "$n1" -ge $((n0 + 35)) ]; echo $?)
            check "the joiner's game still runs, in its title screen" $(kill -0 "$jp" 2>/dev/null; echo $?)
            stop ;;
    esac
done
[ "$fail" = 0 ] && echo "zip-host: PASS" || echo "zip-host: FAIL"
exit "$fail"

#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Brief M1: the native game plays music, through the OPL player into SDL_mixer's output. SDL's "disk"
# audio driver writes what the game sends to the sound device into a file (sdlaudio.raw, in the
# working directory), at the rate the game opened the device at (22,050 Hz).
#
#   tests/music-native.sh                   # E1M1 of DOOM1.WAD for 12 s
#   tests/music-native.sh --bin FILE        # test another binary
#   MUSIC_NATIVE_SABOTAGE=nomusic tests/music-native.sh   # -nomusic: "music is playing" must FAIL
#
# Checks: the file is at least 10 s of 22,050 Hz stereo; at least 90% of its 100 ms windows are audible
# (the level has no monsters and nothing moves, so no sound effect plays: it is the music); with -nomusic
# the output is silent (the control); -musicmode mixer (the old path, SDL_mixer's own MIDI player, which
# needs patches or a sound font the machine may not have) starts and the game runs. Needs scripts/build-native.sh and scripts/fetch-test-data.sh. Exits 0 when all pass.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -x "$bin" ] || { echo "no native build at $bin (scripts/build-native.sh)" >&2; exit 2; }
iwad="$root/testdata/doom1.wad"
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; fail=$((fail + 1)); }

# run NAME SECONDS ARGS...: plays with the disk audio driver in a directory of its own; leaves $work/NAME/sdlaudio.raw
run() {
    local name="$1" secs="$2"; shift 2
    mkdir -p "$work/$name"
    (cd "$work/$name" && SDL_AUDIODRIVER=disk SDL_VIDEODRIVER=dummy timeout "$secs" "$bin" -iwad "$iwad" -home "$work/$name" \
        -noendtext -warp 1 1 -nomonsters -skill 3 "$@" > "$work/$name/out.txt" 2>&1)
    return $?
}
# analyse FILE: prints "SECONDS WINDOWS AUDIBLE PEAK" for 16-bit stereo at 22050 Hz
analyse() {
    python3 -I - "$1" <<'PY'
import sys, array
a = array.array('h')
with open(sys.argv[1], 'rb') as f:
    data = f.read()
a.frombytes(data[: len(data) // 2 * 2])
w = 2205 * 2  # 100 ms of stereo frames
wins = aud = 0
peak = 0
for s in range(0, len(a) - w + 1, w):
    m = max(abs(x) for x in a[s:s + w])
    wins += 1
    peak = max(peak, m)
    if m > 100:
        aud += 1
print(len(a) / 2 / 22050.0, wins, aud, peak)
PY
}

extra=()
[ "${MUSIC_NATIVE_SABOTAGE:-}" = nomusic ] && extra=(-nomusic)
run music 13 "${extra[@]}"
set -- $(analyse "$work/music/sdlaudio.raw")
secs="$1"; wins="$2"; aud="$3"; peak="$4"
if awk "BEGIN{exit !($secs >= 10)}"; then ok "the game's output ran: $secs s of sound in 13 s"; else bad "the output is only $secs s"; fi
if [ "$wins" -gt 0 ] && [ $((aud * 10)) -ge $((wins * 9)) ] && [ "$peak" -gt 500 ]; then
    ok "music is playing: $aud of $wins 100 ms windows audible, peak $peak, with no sound effect playing"
else
    bad "music is not playing: $aud of $wins windows audible, peak $peak"
fi
run nomusic 9 -nomusic
set -- $(analyse "$work/nomusic/sdlaudio.raw")
if [ "$3" = 0 ] && [ "$4" -le 100 ]; then ok "with -nomusic the output is silent (peak $4)"; else bad "with -nomusic there is sound: $3 of $2 windows audible, peak $4"; fi
run mixer 8 -musicmode mixer
rc=$?
if [ "$rc" = 124 ]; then ok "-musicmode mixer starts and the game runs until the timeout"; else bad "-musicmode mixer: the game exited with status $rc"; fi
grep -q "Music: SDL_mixer's MIDI player" "$work/mixer/out.txt" && ok "-musicmode mixer: the game says SDL_mixer's player was chosen" || bad "-musicmode mixer: the game does not say SDL_mixer's player was chosen"
grep -q "Music: OPL3 emulation" "$work/music/out.txt" && ok "the default: the game says the OPL player is on" || bad "the default: the game does not say the OPL player is on"
! grep -q "Music: OPL3 emulation" "$work/mixer/out.txt" && ok "-musicmode mixer does not start the OPL player" || bad "-musicmode mixer started the OPL player"
echo "music-native: $pass passed, $fail failed"
[ "$fail" = 0 ]

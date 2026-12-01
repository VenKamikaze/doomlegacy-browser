#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Brief M1: the OPL music is the same on every machine. The test option -testmusic renders a song
# through the OPL player and the Nuked OPL3 emulator to a raw file (signed 16-bit little-endian
# stereo) with no audio device; the native and the wasm build must write the same bytes.
#
#   tests/music-render.sh                 # every case, native and wasm
#   tests/music-render.sh --native-only   # without the wasm build
#   tests/music-render.sh --update        # write the hashes the native build gives into tests/music-expected.txt
#   tests/music-render.sh --bin FILE      # test another native binary
#   tests/music-render.sh --keep DIR      # keep the files in DIR
#   MUSIC_RENDER_SABOTAGE=flip|short|silent tests/music-render.sh   # failure proofs of the test's own checks: one byte of every
#       wasm file changed (the comparison must FAIL), every native file cut short (the length must FAIL), every native file
#       made silence (the "it is music" check, and the hash, must FAIL)
#
# A case is: the IWAD, the music lump, the length in seconds, the rate in Hz, the music volume
# (0 to 31) the game's own menu sets, and the DMX driver (1.9, the default, or 1.666: the game's
# opl_driver setting, -testmusicdriver; or 1.1). For each case the test checks
#   - the file's length is exactly seconds x rate x 4 bytes,
#   - it is not silence (a quarter of its samples at least are not zero, the peak is over 100, and the
#     peak of its last quarter is over 100: the music has not stopped part way), or,
#     at volume 0, it is nothing but zeros,
#   - the wasm build's file is byte for byte the native file's,
#   - its SHA-256 is the one in tests/music-expected.txt (so that the music does not change by
#     accident: a different emulator or player changes it on purpose, with --update),
#   - a 1.666 or 1.1 case: its file differs from the 1.9 file of the same song (the setting changes the sound).
# Needs scripts/build-native.sh, scripts/build-wasm.sh and scripts/fetch-test-data.sh first.
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
expected="$root/tests/music-expected.txt"
wasm=1
update=0
keep=""
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --native-only) wasm=0; shift ;;
        --update) update=1; shift ;;
        --keep) keep="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done

# IWAD LUMP SECONDS RATE VOLUME [DRIVER]
cases=(
    "doom1 D_E1M1 30 44100 31"
    "doom1 D_INTER 30 44100 31"
    "doom1 D_INTRO 10 48000 31"
    "doom1 D_E1M2 20 22050 31"
    "doom1 D_E1M8 20 44100 12"
    "doom1 D_E1M1 5 44100 0"
    "freedoom1 D_E1M1 20 44100 31"
    "freedoom1 D_INTER 20 44100 31"
    "doom1 D_E1M1 30 44100 31 1.666"
    "doom1 D_INTRO 10 48000 31 1.666"
    "doom1 D_INTRO 10 48000 31 1.1"
    "doom1 D_E1M1 30 44100 31 1.1"
)

work="${keep:-$(mktemp -d)}"
mkdir -p "$work"
[ -z "$keep" ] && trap 'rm -rf "$work"' EXIT
pass=0
fail=0
ok()   { echo "PASS  $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL  $1"; fail=$((fail + 1)); }
[ -x "$bin" ] || { echo "no native build at $bin (scripts/build-native.sh)" >&2; exit 2; }
if [ "$wasm" = 1 ] && [ ! -f "$root/build/wasm/bin/doomlegacy.wasm" ]; then
    echo "no wasm build (scripts/build-wasm.sh)" >&2; exit 2
fi
[ "$update" = 1 ] && : > "$expected.new"
declare -A sums   # the 1.9 files' SHA-256, by case

for c in "${cases[@]}"; do
    set -- $c
    name="$1"; lump="$2"; secs="$3"; rate="$4"; vol="$5"; drv="${6:-1.9}"
    iwad="$root/testdata/$name.wad"
    id="$name $lump ${secs}s ${rate}Hz vol$vol"
    if [ ! -f "$iwad" ]; then echo "SKIP  $id (no $iwad)"; continue; fi
    f="$name-$lump-$secs-$rate-$vol"
    f19="$f"
    if [ "$drv" != 1.9 ]; then id="$id driver $drv"; f="$f-$drv"; fi
    home="$work/home-$f"; mkdir -p "$home"
    line="$(cd "$home" && SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy "$bin" -iwad "$iwad" -home "$home" \
        -nosound -noendtext -testmusicdriver "$drv" -testmusic "$lump" "$secs" "$work/$f.native.raw" "$rate" "$vol" 2>&1 | grep '^TEST: music ')"
    want=$((secs * rate * 4))
    case "${MUSIC_RENDER_SABOTAGE:-}" in
        short) head -c $((want / 2)) "$work/$f.native.raw" > "$work/$f.cut" && mv "$work/$f.cut" "$work/$f.native.raw" ;;
        silent) head -c "$want" /dev/zero > "$work/$f.native.raw"; line="TEST: music nonzero=0 peak=0" ;;
    esac
    got="$(stat -c %s "$work/$f.native.raw" 2>/dev/null || echo 0)"
    if [ "$got" = "$want" ]; then ok "$id: the file is $want bytes"; else bad "$id: the file is $got bytes, want $want ($line)"; continue; fi
    nonzero="$(sed -n 's/.* nonzero=\([0-9]*\) .*/\1/p' <<<"$line")"
    peak="$(sed -n 's/.* peak=\([0-9]*\) .*/\1/p' <<<"$line")"
    samples=$((secs * rate * 2))
    if [ "$vol" = 0 ]; then
        if [ "${nonzero:-1}" = 0 ] && [ "${peak:-1}" = 0 ]; then ok "$id: volume 0 is silence"; else bad "$id: volume 0 is not silence ($line)"; fi
    elif [ "${nonzero:-0}" -ge $((samples / 4)) ] && [ "${peak:-0}" -gt 100 ] \
        && tail="$(python3 -I -c 'import sys,array; d=open(sys.argv[1],"rb").read(); a=array.array("h"); a.frombytes(d[len(d)*3//4//4*4:]); print(max(abs(x) for x in a))' "$work/$f.native.raw")" \
        && [ "$tail" -gt 100 ]; then
        ok "$id: it is music (nonzero $nonzero of $samples samples, peak $peak, last quarter's peak $tail)"
    else
        bad "$id: it is silence or near it, or stops part way ($line; last quarter's peak ${tail:-?})"
    fi
    sum="$(sha256sum "$work/$f.native.raw" | cut -d' ' -f1)"
    if [ "$drv" != 1.9 ]; then
        sum19="${sums[$f19]:-}"
        if [ -z "$sum19" ]; then bad "$id: no 1.9 case of the same song to compare with"
        elif [ "$sum" != "$sum19" ]; then ok "$id: differs from the 1.9 driver's file"
        else bad "$id: the same as the 1.9 driver's file (the setting changes nothing)"; fi
    else
        sums[$f]="$sum"
    fi
    if [ "$update" = 1 ]; then
        echo "$f $sum" >> "$expected.new"
    else
        exp="$(sed -n "s/^$f \([0-9a-f]*\)$/\1/p" "$expected" 2>/dev/null)"
        if [ "$sum" = "$exp" ]; then ok "$id: SHA-256 is the expected $sum"; else bad "$id: SHA-256 is $sum, expected ${exp:-none}"; fi
    fi
    if [ "$wasm" = 1 ]; then
        node "$root/tests/tools/run-wasm.js" --iwad "$iwad" --get "w.raw=$work/$f.wasm.raw" --timeout 120 \
            -- -testmusicdriver "$drv" -testmusic "$lump" "$secs" w.raw "$rate" "$vol" > "$work/$f.wasm.log" 2>&1
        if [ "${MUSIC_RENDER_SABOTAGE:-}" = flip ]; then printf '\377' | dd of="$work/$f.wasm.raw" bs=1 seek=1000 conv=notrunc 2>/dev/null; fi
        if cmp -s "$work/$f.native.raw" "$work/$f.wasm.raw"; then
            ok "$id: wasm and native files are identical"
        else
            bad "$id: the wasm file differs from the native file ($(grep -a '^TEST: music ' "$work/$f.wasm.log" | tr -d '\r'))"
        fi
        [ -n "$keep" ] || rm -f "$work/$f.wasm.raw"
    fi
    [ -n "$keep" ] || rm -f "$work/$f.native.raw"
done
if [ "$update" = 1 ]; then mv "$expected.new" "$expected"; echo "wrote $expected"; fi
echo "music-render: $pass passed, $fail failed"
[ "$fail" = 0 ]

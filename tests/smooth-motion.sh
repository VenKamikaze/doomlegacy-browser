#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Smooth motion (brief 19, src/r_smooth.c): the frames between the tics.  A demo is played in real time with -testview,
# which writes down what each frame shows, and each frame is compared with the tics of the same demo from -timedemo
# (tests/tools/smooth-view.py): software and OpenGL, on and off, and with a chase camera.  Then the tics of all of them are compared
# (-testdump): drawing between tics must change nothing.  A minute.
#
#   tests/smooth-motion.sh [BIN]
#
# Needs scripts/build-native.sh, scripts/fetch-test-data.sh; the OpenGL part xvfb-run and Mesa's llvmpipe.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="${1:-$ROOT/build/native/bin/doomlegacy}"
[ -x "$BIN" ] || { echo "no game binary at $BIN (scripts/build-native.sh)" >&2; exit 2; }
WORK="$(mktemp -d "${TMPDIR:-/tmp}/smooth.XXXXXX")"; trap 'rm -rf "$WORK"' EXIT
DEMO=d1demo3; SECS=24
fail=0

play() { # NAME ARGS...
    local d="$WORK/$1"; shift
    mkdir -p "$d"; cp "$ROOT/testdata/demos/$DEMO.lmp" "$d/"
    ( cd "$d" && SDL_AUDIODRIVER=dummy LIBGL_ALWAYS_SOFTWARE=1 timeout 200 "${RUN[@]}" "$BIN" -home "$d" -iwad "$ROOT/testdata/doom1.wad" \
        -width 320 -height 200 -nosound -nomusic -noendtext -testview v.txt -testdump o.bin -testquit $((SECS * 35)) "$@" > out.txt 2>&1; echo $? > exit )
}
dummy=(env SDL_VIDEODRIVER=dummy); xvfb=(xvfb-run -a -s "-screen 0 800x600x24")

RUN=("${dummy[@]}"); play tics -timedemo $DEMO.lmp &
play on -playdemo $DEMO.lmp &
play off -playdemo $DEMO.lmp +smoothmotion 0 &
wait     # three at a time: a frame has its time
play chase -playdemo $DEMO.lmp +chasecam 1 &
play chase-off -playdemo $DEMO.lmp +chasecam 1 +smoothmotion 0 &
RUN=("${xvfb[@]}"); play gl -opengl -window -playdemo $DEMO.lmp &
wait

for n in tics on off chase chase-off gl; do
    [ "$(cat "$WORK/$n/exit")" = 0 ] || { echo "   FAIL $n: exit status $(cat "$WORK/$n/exit")"; tail -3 "$WORK/$n/out.txt"; fail=1; }
done
grep -qa "^Renderer  *:" "$WORK/gl/out.txt" || { echo "   FAIL gl did not use OpenGL"; fail=1; }
echo "== software";  python3 -I "$ROOT/tests/tools/smooth-view.py" "$WORK/tics/v.txt" "$WORK/on/v.txt" --least-fps 50 || fail=1
echo "== OpenGL";    python3 -I "$ROOT/tests/tools/smooth-view.py" "$WORK/tics/v.txt" "$WORK/gl/v.txt" --least-fps 40 || fail=1
echo "== off";       python3 -I "$ROOT/tests/tools/smooth-view.py" "$WORK/tics/v.txt" "$WORK/off/v.txt" --one-per-tic || fail=1
echo "== the tics are the same"
for n in on off chase gl; do
    with=tics; [ $n = chase ] && with=chase-off     # the camera is a thing of the game
    res="$(python3 -I "$ROOT/tests/tools/testdump-diff.py" "$WORK/$with/o.bin" "$WORK/$n/o.bin")" && echo "   ok   $n: $res" || { echo "   FAIL $n: $res"; fail=1; }
done
[ -n "${KEEP:-}" ] && cp -r "$WORK" "$KEEP"
echo "smooth-motion: $([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail

#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# The side of an opaque fluid (linedef 304) is seen from inside clear water (301) in the next sector, in both renderers (bugs.md L140).
#
#   tests/fluid-side.sh [BIN]        # about 10 seconds
#
# The player stands in the water of the 3D-floor map (tests/tools/make-3dfloor-map.py) and looks at the fluid, which is below the
# eyes: its side is brown, its top green. In the lower part of the picture there must be no green.
# Needs scripts/build-native.sh, testdata/freedoom2.wad, xvfb-run, python3 with Pillow.
set -u
cd "$(dirname "$0")/.."; ROOT=$PWD
BIN=$(realpath "${1:-build/native/bin/doomlegacy}"); [ -x "$BIN" ] || { echo "no native build (scripts/build-native.sh)"; exit 2; }
IWAD=$ROOT/testdata/freedoom2.wad; [ -f "$IWAD" ] || { echo "no $IWAD (scripts/fetch-test-data.sh)"; exit 2; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
python3 tests/tools/make-3dfloor-map.py "$WORK/ff.wad" > /dev/null || exit 2
export GALLIVM_PERF=nopt
shoot() {
    local d=$WORK/$1; shift; mkdir -p "$d/.doomlegacy"
    ( cd "$d" && LIBGL_ALWAYS_SOFTWARE=1 timeout 90 xvfb-run -a -s "-screen 0 1280x1024x24" "$BIN" -home "$d" -iwad "$IWAD" -file "$WORK/ff.wad" \
        -window -width 640 -height 480 -nosound -nomusic -noendtext -warp 1 -skill 3 -testwalk 40 150 -testpause 170 "$@" \
        -testcmd 180 screenshot -testquit 184 ) > "$d/log" 2>&1 < /dev/null || { echo "FAIL: the game stopped: $*"; tail -3 "$d/log"; }
}
shoot software & shoot opengl -opengl & wait
python3 - "$WORK" <<'P'
import glob, sys
from PIL import Image
bad = 0
for n in ('software', 'opengl'):
    f = glob.glob('%s/%s/**/DOOM0000.*' % (sys.argv[1], n), recursive=True)
    if not f:
        print('FAIL: no picture in', n); bad = 1; continue
    im = Image.open(f[0]).convert('RGB')
    def mean(box):
        p = im.crop(box).tobytes()
        return [sum(p[i::3]) * 3 / len(p) for i in range(3)]
    side, top = mean((40, 340, 260, 420)), mean((40, 250, 260, 290))
    ok = side[0] > side[1] and top[1] > top[0]
    print('%s: %s: below the surface red %.0f, green %.0f (the side is brown); above, red %.0f, green %.0f (the top is green)'
          % ('ok' if ok else 'FAIL', n, side[0], side[1], top[0], top[1]))
    bad |= not ok
sys.exit(bad)
P
rc=$?
[ "$rc" = 0 ] && echo "fluid-side: PASS" || echo "fluid-side: FAIL"
exit "$rc"

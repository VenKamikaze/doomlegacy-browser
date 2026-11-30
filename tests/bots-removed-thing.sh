#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# No bot holds a pointer to a thing that was removed (brief F6, bugs.md L116).
#
#   tests/bots-removed-thing.sh               # build/native/bin/doomlegacy
#   tests/bots-removed-thing.sh --bin FILE    # another game binary (to show the check fails without the fix)
#   tests/bots-removed-thing.sh --iwad NAME   # another IWAD of testdata/ (default doom1.wad)
#
# The shareware DOOM1.WAD, skill 3, E1M1, two bots (+botgen 1 +botrandseed 136, -testaddbots 10 2)
# and no human input: the same game every run. Bot 2 steers for an item that another player
# takes at about tic 375; before the fix the bot kept its pointer to that item, a removed thing
# that is no longer a live thinker (the state text shows -2), for 20 tics (375 to 395), and the
# same again at 450 to 458. A savegame leaves a removed thing out, so a joiner's bot has NULL
# there, and the two bots decide differently. The state text (-teststate 300 500) of every tic
# is read: no pointer of any bot may be -2 (the number of a pointer that is not a live thinker),
# and the bots must really have pointers (the check must have something to see).
# Exit status: 0 pass, 1 fail, 2 bad set-up.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
iwad="doom1.wad"
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --iwad) iwad="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
iwad="$root/testdata/$iwad"
[ -x "$bin" ] && [ -f "$iwad" ] || { echo "no game binary or no $iwad" >&2; exit 2; }
bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")"
work="$(mktemp -d "${TMPDIR:-/tmp}/bots-removed-thing.XXXXXX")"; trap 'rm -rf "$work"' EXIT
mkdir -p "$work/h"
( cd "$work" && SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy timeout -s KILL 120 "$bin" -home "$work/h" -iwad "$iwad" \
    -nosound -nomusic -noendtext -skill 3 -warp 1 1 +botgen 1 +botrandseed 136 -testaddbots 10 2 -nodraw \
    -testdump o.bin -teststate 300 500 -testquit 500 > out.txt 2>&1 )
python3 -I - "$work/o.bin.state" <<'PY'
import re, sys
PTRS = ('bbestseen', 'bbest', 'benemy', 'bmissile', 'bunseenenemy', 'bunseenmate', 'blast', 'bmate')
tic, tics, nset, stale = None, 0, 0, []
for l in open(sys.argv[1]):
    if l.startswith('tic '):
        tic = int(l.split()[1]); tics += 1
    elif ' bot=1 ' in l:
        f = dict(re.findall(r'(\w+)=(-?\d+)', l))
        for k in PTRS:
            v = int(f[k])
            if v >= 0: nset += 1
            elif v < -1: stale.append((tic, l.split()[1], k))
print('%d tics read, %d bot pointers set in them, %d pointers to a thing that is not a live thinker' % (tics, nset, len(stale)))
if stale:
    print('  first: tic %d, player %s, %s; last: tic %d' % (stale[0][0], stale[0][1], stale[0][2], stale[-1][0]))
fail = 0
if tics == 201 and nset >= 100:
    print('  ok   the game ran (tics 300 to 500) and the bots held pointers')
else:
    print('  FAIL the game did not run as expected (201 tics, 100 pointers)'); fail = 1
if not stale:
    print('  ok   no bot holds a pointer to a removed thing')
else:
    print('  FAIL a bot held a pointer to a removed thing'); fail = 1
sys.exit(fail)
PY
fail=$?
if [ "$fail" = 0 ]; then echo "bots-removed-thing: PASS"; else echo "bots-removed-thing: FAIL"; fi
exit "$fail"

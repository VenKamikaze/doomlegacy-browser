#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Reads two -testview files of the same demo (tests/smooth-motion.sh):
#   smooth-view.py TICS FRAMES [--least-fps N] [--one-per-tic]
# TICS: played with -timedemo, one frame a tic with everything where the tic put it.  FRAMES: played in real time.
# Every frame of FRAMES must show the state a part of the way from the tic before to its own tic, the same part for the
# viewer, the floors, the things, the scrolled walls and the weapon, and that part must grow with the clock.
import argparse
import sys

p = argparse.ArgumentParser()
p.add_argument("tics")
p.add_argument("frames")
p.add_argument("--least-fps", type=float, default=0)
p.add_argument("--one-per-tic", action="store_true")
a = p.parse_args()


def read(name):
    with open(name) as f:
        rows = [line.split() for line in f]
    return [(float(r[0]), int(r[1]), [float(v) for v in r[2:12]]) for r in rows if len(r) == 13]


X, Y, Z, ANGLE, PITCH, HEIGHTS, THINGS, SCROLL, WEAPON, COUNT = range(10)
NAMES = ["x", "y", "z", "angle", "pitch", "heights", "things", "scroll", "weapon", "count"]
# a sum over many things: each is rounded, and one that is stopped by a wall or put somewhere counts too
ROOM = {X: 0.01, Y: 0.01, Z: 0.01, ANGLE: 0.05, PITCH: 0.05, HEIGHTS: 0.02, THINGS: 0.2, SCROLL: 0.05, WEAPON: 0.01}

state = {tic: v for _, tic, v in read(a.tics)}
frames = read(a.frames)
fail = 0


def check(ok, text):
    global fail
    print(("   ok   " if ok else "   FAIL ") + text)
    fail |= not ok


secs = (frames[-1][0] - frames[0][0]) / 35
tics = frames[-1][1] - frames[0][1]
fps = len(frames) / secs
check(fps >= a.least_fps, "%d frames of %d tics in %.1f s: %.1f a second" % (len(frames), tics, secs, fps))
if a.one_per_tic:
    check(len(frames) <= tics + 1, "not more than one for each tic")

seen = dict.fromkeys(ROOM, 0)       # frames in which it moved
bad = dict.fromkeys(ROOM, 0)
first_bad = {}
parts = {}
for t, tic, v in frames:
    if tic not in state or tic - 1 not in state:
        continue
    old, new = state[tic - 1], state[tic]

    def step(k):
        d = new[k] - old[k]
        return (d + 180) % 360 - 180 if k in (ANGLE, PITCH) else d

    # the part of the way, from the one that went furthest of the viewer's
    k = max((X, Y), key=lambda i: abs(step(i)))
    if a.one_per_tic:
        part = 1.0
    elif 1 <= abs(step(k)) < 200:
        part = (v[k] - old[k]) / step(k)
        parts.setdefault(tic, []).append((t, part))
    else:
        continue
    for k in ROOM:
        if k == THINGS and old[COUNT] != new[COUNT]:
            continue
        if abs(step(k)) < 0.01:
            continue
        seen[k] += 1
        off = v[k] - (old[k] + part * step(k))
        if k in (ANGLE, PITCH):
            off = (off + 180) % 360 - 180
        if abs(off) > ROOM[k] + abs(step(k)) * 0.002:
            bad[k] += 1
            first_bad.setdefault(k, (tic, old[k], v[k], new[k], part))
for k in ROOM:
    # A thing that is teleported does not go there step by step; a few tics of a demo have that.
    least = 0.02 if k == THINGS else 0
    if seen[k]:
        check(bad[k] <= seen[k] * least, "%s: %d frames, %d wrong%s" % (NAMES[k], seen[k], bad[k], " " + str(first_bad[k]) if bad[k] else ""))
if not a.one_per_tic:
    inside = sum(1 for r in parts.values() for _, q in r if 0.02 < q < 0.98)
    wrong = sum(1 for r in parts.values() for (t0, p0), (t1, p1) in zip(r, r[1:]) if abs((p1 - p0) - (t1 - t0)) > 0.15 and p1 < 0.999)
    pairs = sum(len(r) - 1 for r in parts.values())
    check(inside > len(frames) * 0.3, "%d frames are between two tics" % inside)
    check(pairs == 0 or wrong <= pairs * 0.05, "the part follows the clock: %d pairs of frames, %d not" % (pairs, wrong))
sys.exit(fail)

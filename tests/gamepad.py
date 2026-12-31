#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Gamepads in the native game (brief 20): src/g_pad.c, src/sdl/i_gamepad.c.  Half a minute.

  tests/gamepad.py [--bin BIN] [--keep DIR] [CASE ...]

SDL's virtual gamepads, moved by a script (-testpad, src/sdl/i_gamepad.c); the game's state is read from -teststate, the
settings from the config file that the game leaves.  The browser's own part is in tests/web/gamepad.js.
"""
import concurrent.futures
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "build/native/bin/doomlegacy")
WORK = None
CASES = {}


def case(f):
    CASES[f.__name__.replace("_", "-")] = f
    return f


class Case:
    def __init__(self, name):
        self.name, self.lines, self.failed = name, [], 0
        self.dir = os.path.join(WORK, name)

    def ok(self, good, what, detail=""):
        self.lines.append(f"  {'ok  ' if good else 'FAIL'} {self.name}: {what}" + ("" if good or detail == "" else f" ({detail})"))
        self.failed += not good

    def run(self, pads, quit_at, args=(), config="", state=(1, 400), name="run", home=None):
        """Plays E1M1; pads: lines of -testpad, or (tic, text).  Returns { tic: { player: fields } }, the config, the output."""
        d = home or os.path.join(self.dir, name)
        os.makedirs(os.path.join(d, ".doomlegacy"), exist_ok=True)
        cfg = os.path.join(d, ".doomlegacy", "config.cfg")
        if config:
            open(cfg, "w").write(config)
        open(os.path.join(d, "pads.txt"), "w").write("".join(f"{t} {x}\n" for t, x in pads))
        dump = os.path.join(d, "s.bin")
        r = subprocess.run([BIN, "-home", d, "-iwad", os.path.join(ROOT, "testdata/freedoom1.wad"), "-nosound", "-nomusic", "-noendtext",
                            "-width", "320", "-height", "200", "-warp", "1", "1", "-skill", "1", "-testpad", "pads.txt",
                            "-testdump", dump, "-teststate", str(state[0]), str(state[1]), *args, "-testcmd", str(quit_at), "quit"],
                           cwd=d, env=dict(os.environ, SDL_VIDEODRIVER="dummy", SDL_AUDIODRIVER="dummy"),
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=100)
        self.ok(r.returncode == 0, f"{name}: the game ends well", f"status {r.returncode}: {r.stdout[-300:]!r}")
        open(os.path.join(d, "out.txt"), "wb").write(r.stdout)
        return states(dump + ".state"), open(cfg).read() if os.path.exists(cfg) else "", r.stdout.decode("latin-1")


def states(path):
    all_, tic, mobjs = {}, None, {}
    for line in open(path, encoding="latin-1"):
        m = re.match(r"tic (\d+)|.*\bgametic=(\d+)", line)
        if m:
            tic = int(m.group(1) or m.group(2))
            all_[tic] = {}
        m = re.match(r"player (\d+) (.*)", line)
        if m and tic is not None:
            f = {}
            for w in m.group(2).split():
                k, _, v = w.partition("=")
                f.setdefault(k, []).append(v)
            all_[tic][int(m.group(1))] = {k: [int(x) for x in v] for k, v in f.items() if re.fullmatch(r"-?\d+", v[0])}
    return all_


def place(s, tic, player=0):
    p = s[tic][player]
    return p["x"][0] / 65536, p["y"][0] / 65536


def dist(s, a, b, player=0):
    return math.dist(place(s, a, player), place(s, b, player))


def angle(s, tic, player=0):
    return (s[tic][player]["angle"][0] % 2**32) * 360 / 2**32


def press(at, *buttons, pad=0, gap=8):
    """One after the other; returns the lines and the tic after them."""
    out = []
    for b in buttons:
        out += [(at, f"{pad} {b} 1"), (at + 3, f"{pad} {b} 0")]
        at += gap
    return out, at


@case
def play(c):
    s, _, _ = c.run([(5, "0 plug"), (20, "0 ly -100"), (45, "0 ly 0"),
                     (60, "0 ly -50"), (80, "0 ly 0"), (85, "0 lx 15"), (100, "0 lx 0"),
                     (110, "0 rx 100"), (127, "0 rx 0"), (130, "0 rx 40"), (147, "0 rx 0"),
                     (150, "0 ry -100"), (160, "0 ry 0"), (178, "0 rs 1"), (181, "0 rs 0"),
                     (192, "0 rt 100"), (196, "0 rt 0"), (215, "0 lb 1"), (218, "0 lb 0")], 270, state=(1, 269))
    run, walk = dist(s, 45, 50), dist(s, 80, 85)
    c.ok(run / 5 > 12, f"the stick all the way runs ({run / 5:.1f} units a tic)")
    c.ok(3 < walk / 5 < run / 5 * 0.6, f"half of the way walks ({walk / 5:.1f})")
    c.ok(abs(place(s, 112)[1] - place(s, 90)[1]) < 0.5, "a stick that is only a little off does nothing")   # to the side
    fast, fine = (angle(s, 112) - angle(s, 135)) % 360, (angle(s, 135) - angle(s, 158)) % 360
    c.ok(70 < fast < 110, f"the right stick turns to the right ({fast:.0f} degrees in half a second)")
    c.ok(4 < fine < fast / 3, f"and finely near the middle ({fine:.0f})")
    c.ok(s[168][0]["aiming"][0] > 0, "it looks up", s[168][0]["aiming"][0])
    c.ok(s[176][0]["aiming"] == s[169][0]["aiming"], "and stays there")
    c.ok(s[190][0]["aiming"][0] == 0, "a press on the right stick looks straight ahead", s[190][0]["aiming"][0])
    c.ok(s[214][0]["ammo"][0] in (48, 49), "the right trigger fires", s[214][0]["ammo"][0])
    c.ok(s[185][0]["ready"][0] == 1 and s[268][0]["ready"][0] == 0, "the shoulder button changes the weapon")


@case
def pull(c):
    s, _, out = c.run([(5, "0 plug"), (20, "0 ly -100"), (22, "0 rt 100"), (30, "0 pull"), (90, "0 plug"),
                       (100, "0 rx 100"), (110, "0 rx 0")], 130, state=(1, 129))
    c.ok(dist(s, 25, 45) > 50, "a gamepad moves the player")
    c.ok(dist(s, 85, 95) < 1, "pulled out while it is held: the player stops", dist(s, 85, 95))
    c.ok(s[70][0]["ammo"] == s[95][0]["ammo"] and s[70][0]["ammo"][0] < 50, "and stops firing", (s[70][0]["ammo"], s[95][0]["ammo"]))
    c.ok(angle(s, 99) != angle(s, 125), "plugged in again it works again")


TO_PADS = ["start", "down", "down", "down", "a", "up", "a"] + ["down"] * 5 + ["a"]


@case
def menu(c):
    a, t = press(10, *TO_PADS, "down", "right", "down", "down", "down", "a")   # Turn Speed one up, Swap Sticks on
    b, t = press(t, "down", "down", "a", "a", "y")       # Buttons, Fire: Y
    d, t = press(t, "down", "a", "start")                # Use: Start, which the menu keeps
    e, t = press(t, "down", "x", "b", "b", "b", "b", "b")     # Jump: cleared; and out of the menus
    pads = [(5, "0 plug")] + a + b + d + e + [(t + 5, "0 rx 100"), (t + 25, "0 rx 0")]
    s, cfg, _ = c.run(pads, t + 40, state=(1, t + 39))
    c.ok(re.search(r'^padturn "?11"?', cfg, re.M), "the slider moved one step", re.findall(r"^padturn.*", cfg, re.M))
    c.ok(re.search(r'^padswap "?(1|On)"?', cfg, re.M), "Swap Sticks is on", re.findall(r"^padswap.*", cfg, re.M))
    pad = dict((m[0], m[1].strip()) for m in re.findall(r'^setpad "(\w+)"(.*)', cfg, re.M))
    c.ok(pad.get("fire") == '"pad rt" "pad y"' and pad.get("bestweapon") == "", "Fire has the Y button too, and Best Weapon no more", pad)
    c.ok(pad.get("use") == '"pad a" "pad x"' and pad.get("menuesc") == '"pad start"', "Start stays the menu's", pad)
    c.ok(pad.get("jump") == "", "Jump was cleared", pad.get("jump"))
    # the game stood still while the menu was open: it is closed again, and the right stick moves now
    c.ok(dist(s, 6, t + 35) > 30, "out of the menus the game goes on, with the sticks swapped", dist(s, 6, t + 35))
    # and the next game has it all
    s, again, _ = c.run([(5, "0 plug"), (20, "0 y 1"), (24, "0 y 0")], 60, state=(1, 59), name="again", home=os.path.join(c.dir, "run"))
    c.ok(s[55][0]["ammo"][0] < 50, "the next game fires with Y")
    c.ok(re.findall(r"^setpad.*", again, re.M) == re.findall(r"^setpad.*", cfg, re.M), "and keeps the settings")


@case
def repeat(c):
    a, t = press(10, *TO_PADS)
    # one step down with the stick, to the slider; then a second and a quarter to the right
    a += [(t, "0 ly 100"), (t + 5, "0 ly 0"), (t + 15, "0 lx 100"), (t + 60, "0 lx 0")]
    _, cfg, _ = c.run([(5, "0 plug")] + a, t + 80, state=(1, 2))
    v = int(re.search(r'^padturn "?(\d+)', cfg, re.M).group(1))
    c.ok(14 <= v <= 20, f"the left stick held to the right moves a slider on and on (10 to {v})")


@case
def joystick(c):
    bind = "bindjoyaxis 0 1 0 1 -0.0015\nbindjoyaxis 1 0 0 3 0.001\n"
    s, cfg, _ = c.run([(5, "0 stick"), (20, "0 ly -100"), (45, "0 ly 0")], 60, config=bind, state=(1, 59))
    c.ok(dist(s, 25, 45) > 50, "a joystick with axes of its own (bindjoyaxis) works as before", dist(s, 25, 45))
    c.ok(len(re.findall(r"^bindjoyaxis", cfg, re.M)) == 2, "and one that is not there keeps its axes", re.findall(r"^bindjoyaxis.*", cfg, re.M))
    s, _, _ = c.run([(5, "0 plug"), (20, "0 ly -100"), (30, "0 rt 100"), (34, "0 rt 0"), (45, "0 ly 0")], 60, config="gamepad 0\n", state=(1, 59), name="off")
    c.ok(dist(s, 10, 55) < 0.5 and s[55][0]["ammo"][0] == 50, "with 'gamepad 0' a gamepad does nothing by itself")


@case
def split(c):
    two = ("-testcmd", "3", "splitscreen 1")
    s, _, _ = c.run([(5, "0 plug"), (60, "0 ly -100"), (80, "0 ly 0")], 100, args=two, state=(1, 99), name="one")
    c.ok(1 in s[90] and dist(s, 62, 85, 1) > 50 and dist(s, 62, 85, 0) < 1, "split screen, one gamepad: it is player 2's")
    s, _, _ = c.run([(5, "0 plug"), (6, "1 plug"), (60, "0 ly -100"), (80, "0 ly 0"), (90, "1 rx 100"), (100, "1 rx 0")],
                    120, args=two, state=(1, 119), name="two")
    c.ok(dist(s, 62, 85, 0) > 50 and dist(s, 62, 85, 1) < 1, "two gamepads: the first is player 1's")
    c.ok(angle(s, 88, 1) != angle(s, 115, 1) and angle(s, 88, 0) == angle(s, 115, 0), "and the second player 2's")
    s, _, _ = c.run([(5, "0 plug"), (60, "0 ly -100"), (80, "0 ly 0")], 100, args=two, config="padplayer 1\n", state=(1, 99), name="mine")
    c.ok(dist(s, 62, 85, 0) > 50 and dist(s, 62, 85, 1) < 1, "one gamepad, 'padplayer 1': it is player 1's")
    s, _, _ = c.run([(5, "0 plug"), (6, "1 plug"), (20, "1 ly -100"), (40, "1 ly 0")], 60, state=(1, 59), name="alone")
    c.ok(dist(s, 22, 45) > 50, "in a game for one every gamepad is the player's")


@case
def save(c):
    # Save Game, the first slot, no name typed; then the menu closes and the file is there
    a, t = press(20, "start", "down", "down", "a", "down", "a", "a")
    d = os.path.join(c.dir, "run")
    c.run([(5, "0 plug")] + a, t + 30, state=(1, 2))
    files = [f for _, _, fs in os.walk(d) for f in fs if re.match(r"doomsav", f)]
    c.ok(len(files) == 1, "a gamepad alone can save the game", files)


def main(argv):
    global BIN, WORK
    keep, names = None, []
    while argv:
        a = argv.pop(0)
        if a == "--bin":
            BIN = os.path.abspath(argv.pop(0))
        elif a == "--keep":
            keep = argv.pop(0)
        else:
            names.append(a)
    if not os.access(BIN, os.X_OK):
        print(f"no game binary at {BIN} (scripts/build-native.sh)", file=sys.stderr)
        return 2
    WORK = keep or tempfile.mkdtemp(prefix="gamepad.")
    failed = passed = 0

    def one(name):
        c = Case(name)
        try:
            CASES[name](c)
        except Exception as e:      # a missing tic or file
            c.ok(False, f"{type(e).__name__}: {e}")
        return c
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        for c in pool.map(one, names or list(CASES)):
            print("\n".join(c.lines), flush=True)
            failed += c.failed
            passed += len(c.lines) - c.failed
    if not keep:
        shutil.rmtree(WORK)
    print(f"gamepad: {passed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""A long co-op game, a player whose connection is lost, and a player who joins after it.

Two native instances play (-testplay: they run about, open doors, fight, die and come back) over UDP on
loopback. After --play seconds the joiner is killed without a word, as a phone that changes its network is.
After --gap seconds a new joiner takes its place, once the host's 15 s limit has passed (--gap 20) or while
the host still has the old one (--gap 3), and plays --after seconds. Every tic that two machines both have
must be the same, and nothing may be repaired.

  soak-rejoin.py [--bin FILE] [--iwad NAME] [--map E M | --map N] [--skill N] [--seed N] [--play S] [--gap S]
                 [--after S] [--rounds N] [--host-args "..."] [--keep DIR] [--jobs N --runs N]

--desync N puts the last joiner out of step on purpose N times, 2 s apart (-testdesync), and checks that it is
repaired: the last tics of the game are the same again, and it was not kicked.

--runs N does N runs with seeds from --seed on, --jobs at a time. Exit 0 if every run passed.
"""
import argparse, concurrent.futures, os, random, re, shlex, struct, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
NAMES = ("tic", "total", "random", "players", "mobjs", "world", "specials")
FAULT = re.compile(r"onsistency (fault|failure)|Client repair|Repair:|Kick node|LoadGame:|Report: gametic")


def load(path):
    try:
        data = open(path, "rb").read()
    except OSError:
        return {}
    return {r[0]: r for r in struct.iter_unpack("<7I", data[: len(data) // 28 * 28])}


def compare(a, b):
    tics = sorted(set(a) & set(b))
    if not tics:
        return 0, None
    bad = [t for t in tics if a[t] != b[t]]
    if not bad:
        return len(tics), None
    t = bad[0]
    return len(tics), "tic %d (%d after its first), %d tics differ: %s" % (
        t, t - tics[0], len(bad), ", ".join(NAMES[i] for i in range(2, 7) if a[t][i] != b[t][i]))


def run(o, seed):
    top = o.keep or tempfile.mkdtemp(prefix="soak-rejoin.")
    work = os.path.join(top, "seed-%d" % seed)
    os.makedirs(work, exist_ok=True)
    port = random.randrange(20000, 40000)
    env = dict(os.environ, SDL_VIDEODRIVER="dummy", SDL_AUDIODRIVER="dummy")
    env.setdefault("ASAN_OPTIONS", "halt_on_error=0:detect_leaks=0")
    procs, out, ok = {}, [], True

    def start(name, args):
        d = os.path.join(work, name)
        os.makedirs(d, exist_ok=True)
        cmd = [o.bin, "-home", d, "-iwad", os.path.join(ROOT, "testdata", o.iwad), "-nosound", "-nomusic", "-noendtext",
               "-skill", str(o.skill), "-testdump", name + ".bin", "-testplay", str(seed * 10 + len(procs))] + shlex.split(o.all_args) + args
        procs[name] = subprocess.Popen(cmd, cwd=d, env=env, stdout=open(os.path.join(d, "out.txt"), "w"), stderr=subprocess.STDOUT)

    def stop(name):
        if procs[name].poll() is None:
            procs[name].kill()
        procs[name].wait()

    try:
        start("host", ["-server", "1", "-udpport", str(port), "-warp"] + o.map + shlex.split(o.host_args))
        time.sleep(4)
        names = []
        for n in range(o.rounds + 1):
            name = "join%d" % n
            extra = ["-testdesync", str(35 * (o.rounds * (o.play + o.gap) + 12)), str(o.desync)] if o.desync and n == o.rounds else []
            start(name, ["-connect", "127.0.0.1", "-udpport", str(port), "-clientport", str(port + 1 + (0 if o.same_port else n))] + extra)
            names.append(name)
            time.sleep(o.play if n < o.rounds else o.after)
            if procs["host"].poll() is not None:
                ok = False
                out.append("the host ended by itself (%s)" % procs["host"].returncode)
                break
            if procs[name].poll() is not None:
                ok = False
                out.append("%s ended by itself (%s)" % (name, procs[name].returncode))
            if n < o.rounds:
                stop(name)
                time.sleep(o.gap)
        for name in procs:
            stop(name)
        host = load(os.path.join(work, "host", "host.bin"))
        for name in names:
            mine = load(os.path.join(work, name, name + ".bin"))
            if o.desync and name == names[-1]:
                text = open(os.path.join(work, name, "out.txt"), errors="replace").read()
                times, repairs = text.count("TEST: out of step"), text.count("TEST: repaired")
                common = sorted(set(host) & set(mine))
                tail = [t for t in common[-105:] if host[t] != mine[t]]
                good = times == o.desync and repairs == o.desync and not tail and len(common) > 35 * o.after // 2
                ok = ok and good
                out.append("%s: put out of step %d times, repaired %d times; %d of the last 105 tics differ" % (name, times, repairs, len(tail)))
                continue
            n, diff = compare(host, mine)
            if diff or n < 35 * min(o.play, o.after) // 2:
                ok = False
            out.append("%s: %s" % (name, diff or "%d tics the same" % n))
        for name in procs:
            text = open(os.path.join(work, name, "out.txt"), errors="replace").read()
            lines = [l for l in text.split("\n") if FAULT.search(l)]
            if lines and not (o.desync and name in ("host", names[-1])):
                ok = False
                out.append("%s's log, %d lines: %s" % (name, len(lines), lines[0][:110]))
    finally:
        for name in procs:
            stop(name)
    return ok, "%s seed %d: %s" % ("PASS" if ok else "FAIL", seed, "; ".join(out))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--bin", default=os.path.join(ROOT, "build/native/bin/doomlegacy"))
    p.add_argument("--iwad", default="doom1.wad")
    p.add_argument("--map", nargs="+", default=["1", "1"])
    p.add_argument("--host-args", default="")
    p.add_argument("--all-args", default="", help="for the host and the joiners, such as \"-teststate 70 110\"")
    p.add_argument("--keep")
    p.add_argument("--same-port", action="store_true", help="every joiner has the address of the one before it (bugs.md L146)")
    for name, val in (("skill", 3), ("seed", 1), ("play", 120), ("gap", 20), ("after", 30), ("rounds", 1), ("desync", 0), ("jobs", 4), ("runs", 1)):
        p.add_argument("--" + name, type=int, default=val)
    o = p.parse_args()
    o.bin = os.path.abspath(o.bin)
    if o.keep:
        o.keep = os.path.abspath(o.keep)
    passed = 0
    with concurrent.futures.ThreadPoolExecutor(o.jobs) as ex:
        for ok, text in ex.map(lambda s: run(o, s), range(o.seed, o.seed + o.runs)):
            print(text, flush=True)
            passed += ok
    print("soak-rejoin: %d of %d passed" % (passed, o.runs))
    return 0 if passed == o.runs else 1


sys.exit(main())

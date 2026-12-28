#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Three machines in one co-op game, over links that are slow, lose packets and mix up their order.

A host and two joiners play (-testplay) with every weapon (-testarm), each joiner behind a UDP proxy with --delay ms and
up to --jitter ms more each way, and --loss (0 to 1) of the packets lost. Every tic that two machines both have must be the
same, and nothing may be repaired. Written for bugs.md L149 to L152 (doco/browser/F8-desync-in-a-fight.md).

  start     the joiners are there when the game begins (L152: a late packet of the wait for players)
  late      the second joiner joins 12 s into the game, on a map with revenants (L149: their missiles)
  repair    the second joiner is put out of step twice (-testdesync): once each, one repair is enough (L149)
  settings  each machine has other settings of its own; what they draw differs, the game must not
  renderer  the host draws with OpenGL, the joiners in software, on a map where OpenGL draws parts of the floor
            as another sector's (L150); needs xvfb-run

  soak-party.py [scenario ...] [--runs N] [--jobs N] [--seed N] [--iwad NAME] [--file PWAD] [--map N] [--secs S]
                [--exits TIC,TIC,..] [--delay MS] [--jitter MS] [--loss P] [--bin FILE] [--keep DIR]

Exit 0 if every run passed.
"""
import argparse, concurrent.futures, heapq, os, random, re, select, shlex, signal, socket, struct, subprocess, sys, tempfile, threading, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
NAMES = ("tic", "total", "random", "players", "mobjs", "world", "specials")
FAULT = re.compile(r"onsistency (fault|failure)|Repair:|Kick node|LoadGame:|TEST: repaired")
OWN = ("+chasecam 1 +viewheight 48 +crosshair 1",
       "+autorun 1 +splats 0 +autoaim 0 +originalweaponswitch 1 +weaponpref 987654321",
       "+rndsoundpitch 1 +translucency 0 +oof_2s 1 +monball_light 0 +invul_skymap 0 +weaponpref 123456789")
#            map   seconds  the second joiner comes after  its options             own settings  OpenGL host  jitter, at least
SCENARIOS = {
    "start":    ("16", 14, 0,  "",                    False, False, 400),
    "late":     ("24", 40, 12, "",                    False, False, 0),
    "repair":   ("16", 32, 0,  "-testdesync 500 2",   False, False, 0),
    "settings": ("16", 40, 0,  "",                    True,  False, 0),
    "renderer": ("14", 45, 0,  "",                    False, True,  0),
}


class Proxy(threading.Thread):
    """One joiner's link to the host."""
    def __init__(self, o, port, hostport, seed, jitter):
        super().__init__(daemon=True)
        self.jitter, self.o, self.host, self.client, self.rnd, self.ended = max(o.jitter, jitter), o, ("127.0.0.1", hostport), None, random.Random(seed), False
        self.near = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.near.bind(("127.0.0.1", port))
        self.far = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.far.bind(("127.0.0.1", 0))

    def run(self):
        queue, n = [], 0
        while not self.ended:
            wait = min(0.05, max(0, queue[0][0] - time.time())) if queue else 0.05
            for s in select.select([self.near, self.far], [], [], wait)[0]:
                try:
                    data, sender = s.recvfrom(65536)
                except OSError:
                    continue
                if s is self.near:
                    self.client = sender
                if self.rnd.random() < self.o.loss:
                    continue
                n += 1
                heapq.heappush(queue, (time.time() + (self.o.delay + self.rnd.random() * self.jitter) / 1000, n, s is self.near, data))
            while queue and queue[0][0] <= time.time():
                _, _, up, data = heapq.heappop(queue)
                try:
                    if up:
                        self.far.sendto(data, self.host)
                    elif self.client:
                        self.near.sendto(data, self.client)
                except OSError:
                    pass
        self.near.close()
        self.far.close()


def load(path):
    try:
        data = open(path, "rb").read()
    except OSError:
        return {}
    return {r[0]: r for r in struct.iter_unpack("<7I", data[: len(data) // 28 * 28])}


def free_ports():
    """A base such that the ports base .. base+7 are free."""
    while True:
        base = random.randrange(20000, 60000, 10)
        try:
            for i in range(8):
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s.bind(("127.0.0.1", base + i))
                s.close()
            return base
        except OSError:
            continue


def run(o, top, name, seed):
    level, secs, late, last_args, own, opengl, jitter = SCENARIOS[name]
    level, secs = o.map or level, o.secs or secs
    port, procs, links = free_ports(), [], []

    def start(i, args):
        d = os.path.join(top, "%s-%d" % (name, seed), str(i))
        os.makedirs(d)
        cmd = [o.bin, "-home", d, "-iwad", os.path.join(ROOT, "testdata", o.iwad)] + (["-file", os.path.abspath(o.file)] if o.file else [])
        cmd += ["-nosound", "-nomusic", "-noendtext", "-skill", "4", "-testdump", "L.bin", "-testarm", "-testplay", str(seed * 10 + i), "+use_mouse", "0"]
        cmd += (shlex.split(OWN[i]) if own else []) + args
        env = dict(os.environ, SDL_AUDIODRIVER="dummy")
        if opengl and i == 0:
            # -nodraw: the level is made ready for OpenGL, and nothing is drawn (some of Mesa's software renderers crash)
            cmd = ["xvfb-run", "-a", "-s", "-screen 0 1280x1024x24"] + cmd + ["-opengl", "-win", "-width", "320", "-height", "200", "-nodraw"]
            env["LIBGL_ALWAYS_SOFTWARE"] = "1"
        else:
            env["SDL_VIDEODRIVER"] = "dummy"
        procs.append(subprocess.Popen(cmd, cwd=d, env=env, stdout=open(os.path.join(d, "out.txt"), "w"), stderr=subprocess.STDOUT, start_new_session=True))
        return d

    dirs, out, ok = [], [], True
    try:
        exits = [x for t in o.exits.split(",") if t for x in ("-testcmd", t, "exitlevel")]
        dirs.append(start(0, ["-server", "2" if late else "3", "-udpport", str(port), "-warp"] + level.split() + exits))
        time.sleep(5 if opengl else 3)
        for i in (1, 2):
            if i == 2 and late:
                time.sleep(late)
            links.append(Proxy(o, port + i, port, seed * 100 + i, jitter))
            links[-1].start()
            dirs.append(start(i, ["-connect", "127.0.0.1", "-udpport", str(port + i), "-clientport", str(port + 5 + i)] + (shlex.split(last_args) if i == 2 else [])))
        time.sleep(secs - late)
        for i, p in enumerate(procs):
            if p.poll() is not None:
                ok = False
                out.append("machine %d ended by itself (%s)" % (i, p.returncode))
    finally:
        for p in procs:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            p.wait()
        for k in links:
            k.ended = True
    logs = [open(os.path.join(d, "out.txt"), errors="replace").read() for d in dirs]
    if opengl and "Creating polygons" not in logs[0]:
        ok = False
        out.append("the host did not start OpenGL")
    dumps = [load(os.path.join(d, "L.bin")) for d in dirs]
    # With settings of its own a machine has other view heights, and its camera and no blood among its things.
    fields = (2,) if own else (1,)
    for i in (1, 2):
        tics = sorted(set(dumps[0]) & set(dumps[i]))
        bad = [t for t in tics if any(dumps[0][t][f] != dumps[i][t][f] for f in fields)]
        times, repairs = logs[i].count("TEST: out of step"), logs[i].count("TEST: repaired")
        good = len(tics) > 35 * (secs - late * (i == 2)) // 3 and repairs <= times
        if times:
            tail = [t for t in bad if t in tics[-105:]]
            # No repair at all is possible: the number too many changed a puff of smoke, the next tic drew one less, and the puff went.
            good = good and not tail
            out.append("joiner %d: %d tics, put out of step %d times, repaired %d times, %d of the last 105 tics differ" % (i, len(tics), times, repairs, len(tail)))
        else:
            good = good and not bad
            out.append("joiner %d: %d tics, %d differ" % (i, len(tics), len(bad)) + (", first %d: %s" % (
                bad[0], ",".join(NAMES[k] for k in range(2, 7) if dumps[0][bad[0]][k] != dumps[i][bad[0]][k])) if bad else "") + (", repaired %d times" % repairs if repairs else ""))
        ok = ok and good
    if not last_args:
        lines = [x for x in logs[0].split("\n") if FAULT.search(x)]
        if lines:
            ok = False
            out.append("the host's log, %d lines: %s" % (len(lines), lines[0][:100]))
    return ok, "%s %s seed %d: %s" % ("PASS" if ok else "FAIL", name, seed, "; ".join(out))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("scenario", nargs="*", help="default: all")
    p.add_argument("--bin", default=os.path.join(ROOT, "build/native/bin/doomlegacy"))
    p.add_argument("--iwad", default="freedoom2.wad")
    for name, val in (("file", ""), ("map", ""), ("exits", ""), ("keep", ""), ("secs", 0), ("delay", 60), ("jitter", 30), ("loss", 0.01),
                      ("runs", 2), ("jobs", 2), ("seed", 1)):
        p.add_argument("--" + name, type=type(val), default=val)
    o = p.parse_args()
    o.bin = os.path.abspath(o.bin)
    for name in o.scenario:
        if name not in SCENARIOS:
            p.error("no scenario %s; there are %s" % (name, ", ".join(SCENARIOS)))
    top = os.path.abspath(o.keep) if o.keep else tempfile.mkdtemp(prefix="soak-party.")
    work = [(name, seed) for name in o.scenario or SCENARIOS for seed in range(o.seed, o.seed + o.runs)]
    passed = 0
    with concurrent.futures.ThreadPoolExecutor(o.jobs) as ex:
        for ok, text in ex.map(lambda w: run(o, top, *w), work):
            print(text, flush=True)
            passed += ok
    print("soak-party: %d of %d passed" % (passed, len(work)) + ("" if passed == len(work) and not o.keep else ", logs in " + top))
    return 0 if passed == len(work) else 1


if __name__ == "__main__":
    sys.exit(main())

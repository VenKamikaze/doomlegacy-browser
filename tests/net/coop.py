#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Co-op network games that go on (src/d_coop.c, doco/browser/15-rejoin.md and 17-coop-saves.md): native machines on loopback.

  back      a player with weapons is cut off (killed) and joins again at once under the same name: the old connection
            goes at once instead of after the time-out, and the player has their things again
  next      the same, and the level has changed while they were away: the weapons come back, no keys
  load      three play, the host saves, everybody goes on, the host loads: the clients have no savegame file of their own
            and get the game from the host; nobody changes places
  resume    a new host starts from the savegame of "load" with the players in another order and one of them late:
            each has their place or their things; and a stranger is a new player
  autosave  the host leaves two levels: each machine has the game of each new level's start in slots 97 and 98, and the
            next one goes to 99, 97, ...
  hostload  "hostload net/9" before the room is there: the host's game goes on from that file, and a player who joins has their
            things; the same file in a game for one has one player, with the things of the one who loads it
  notthere  the host loads a slot that is not there: nothing happens to the room

  coop.py [scenario ...] [--bin FILE] [--iwad NAME] [--keep DIR] [--jobs N]

In each, every tic that two machines both have must be the same, and nothing may be repaired. Exit 0 if all passed.
"""
import argparse, concurrent.futures, os, re, shutil, signal, socket, random, struct, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAULT = re.compile(r"onsistency (fault|failure)|Repair: node|Kick node|LoadGame:|TEST: repaired|save game sync")


def load(path):
    try:
        data = open(path, "rb").read()
    except OSError:
        return {}
    return {r[0]: r for r in struct.iter_unpack("<7I", data[: len(data) // 28 * 28])}


STARTED = []


class Room:
    def __init__(self, o, top, name):
        self.o, self.top, self.out, self.ok, self.m = o, os.path.join(top, name), [], True, {}
        self.port = self.free()
        os.makedirs(self.top)

    @staticmethod
    def free():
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

    def start(self, key, player, args, cmds=()):
        d = os.path.join(self.top, key)
        os.makedirs(d, exist_ok=True)
        cmd = [self.o.bin, "-home", d, "-iwad", os.path.join(ROOT, "testdata", self.o.iwad), "-nosound", "-nomusic", "-noendtext",
               "-skill", "3", "-testdump", "L.bin", "+name", player, "+use_mouse", "0"] + args
        for tic, text in cmds:
            cmd += ["-testcmd", str(tic), text]
        p = subprocess.Popen(cmd, cwd=d, env=dict(os.environ, SDL_AUDIODRIVER="dummy", SDL_VIDEODRIVER="dummy"),
                             stdout=open(os.path.join(d, "out.txt"), "w"), stderr=subprocess.STDOUT, start_new_session=True)
        self.m[key] = p
        STARTED.append(p)
        return d

    def host(self, args, cmds=(), key="host", player="Ann"):
        return self.start(key, player, ["-server", "1", "-udpport", str(self.port)] + args, cmds)

    def join(self, n, player, args=(), key=None, cmds=()):
        return self.start(key or player, player, ["-connect", "127.0.0.1", "-udpport", str(self.port), "-clientport", str(self.port + n)] + list(args), cmds)

    def log(self, key):
        try:
            return open(os.path.join(self.top, key, "out.txt"), errors="replace").read()
        except OSError:
            return ""

    def wait(self, key, text, secs=60):
        end = time.time() + secs
        while time.time() < end:
            if re.search(text, self.log(key)):
                return True
            time.sleep(0.2)
        self.check("%s says /%s/ within %d s" % (key, text, secs), False)
        return False

    def save(self, key, slot):
        return os.path.join(self.top, key, ".doomlegacy", "doomsav%d.dsg" % slot)

    def tics(self, key):
        return max(load(os.path.join(self.top, key, "L.bin")) or [0])

    def until(self, key, tic, secs=90):
        end = time.time() + secs
        while time.time() < end and self.tics(key) < tic:
            time.sleep(0.2)
        if self.tics(key) < tic:
            self.check("%s reaches tic %d" % (key, tic), False)

    def kill(self, key):
        try:
            os.killpg(self.m[key].pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        self.m[key].wait()

    def check(self, what, good):
        self.out.append("  %s %s" % ("ok  " if good else "FAIL", what))
        self.ok = self.ok and good

    def same(self, a, b, least):
        """The tics both have are the same, but for the one of the load, which a client runs without the savegame."""
        da, db = load(os.path.join(self.top, a, "L.bin")), load(os.path.join(self.top, b, "L.bin"))
        loads = {int(x) for k in (a, b) for x in re.findall(r"has the loaded game, going on from gametic (\d+)", self.log(k))}
        both = sorted((set(da) & set(db)) - loads)
        bad = [t for t in both if da[t][1] != db[t][1]]
        self.check("%s and %s: %d tics, %d differ%s" % (a, b, len(both), len(bad), (" from %d (%s)" % (bad[0], [i for i in range(2, 7) if da[bad[0]][i] != db[bad[0]][i]])) if bad else ""),
                   len(both) >= least and not bad)

    def end(self):
        for k in list(self.m):
            self.kill(k)
        for k in self.m:
            bad = [x for x in self.log(k).split("\n") if FAULT.search(x)]
            self.check("%s: nothing repaired" % k + (": " + bad[0][:90] if bad else ""), not bad)


ARM = ["-testarm"]
SEAT = r"TEST: player (\d+) got a seat at gametic (\d+): health (\d+), (\d+) weapons, same level (\d)"


def back(r, level=False):
    # (-testarm arms everybody at every 175th tic, so it must stop before Bob is back: the host's level change does that not;
    # the weapons are counted at the tic of the seat, which is not one of those)
    r.host(["-warp", "7"] + ARM, [(900, "map MAP08 -noresetplayers")] if level else [])
    r.wait("host", "TEST: player 0 added")
    r.join(1, "Bob", ARM)
    r.until("Bob", 420)
    r.kill("Bob")
    os.rename(os.path.join(r.top, "Bob"), os.path.join(r.top, "Bob1"))
    if level:
        r.wait("host", "TEST: player 1 removed")
        r.until("host", 1000, 60)
    t0 = time.time()
    r.join(2, "Bob", ARM)
    r.wait("host", SEAT, 40)
    m = re.search(SEAT, r.log("host"))
    if m:
        r.check("the things are back: health %s, %s weapons, same level %s, after %.0f s" % (m[3], m[4], m[5], time.time() - t0),
                int(m[3]) > 100 and int(m[4]) >= 9 and m[5] == ("0" if level else "1") and time.time() - t0 < 10)
    if not level:
        r.wait("host", "the old one, node 1, is closed", 1)
        r.check("the old player left once", r.log("host").count("TEST: player 1 removed") == 1)
    r.until("Bob", r.tics("host") + 200)
    r.end()
    r.same("host", "Bob", 150)


def scen_back(r):
    back(r)


def scen_next(r):
    back(r, True)


def three(r, cmds):
    r.host(["-warp", "7"] + ARM, cmds)
    r.wait("host", "TEST: player 0 added")
    for i, n in ((1, "Bob"), (2, "Cat")):
        r.join(i, n, ARM + ["-testwalk", "0", "100000"] if n == "Bob" else ARM)
        r.wait("host", "TEST: player %d added" % i)


def scen_load(r):
    three(r, [(700, 'save 5 "of three"'), (900, "load 5")])
    r.until("host", 850)
    for n in ("Bob", "Cat"):
        f = r.save(n, 5)
        r.check("%s has a copy of the savegame too" % n, os.path.exists(f))
        if os.path.exists(f):
            os.remove(f)
    for n in ("Bob", "Cat"):
        r.wait(n, "TEST: has the loaded game", 30)
    r.until("host", 1300)
    r.until("Bob", 1290)
    r.until("Cat", 1290)
    for n in ("host", "Bob", "Cat"):
        r.check("%s: nobody left or came" % n, "removed at gametic" not in r.log(n))
    r.end()
    for n in ("Bob", "Cat"):
        r.same("host", n, 800)


def scen_resume(r):
    three(r, [(700, 'save 5 "of three"')])
    r.until("host", 760)
    r.end()
    f = r.save("host", 5)
    if not os.path.exists(f):
        return r.check("the savegame", False)
    r.m, r.port = {}, r.free()
    os.makedirs(os.path.dirname(r.save("host2", 5)))
    shutil.copy(f, r.save("host2", 5))
    # Cat is there first and has number 1, Dan is a stranger with 2; Bob comes later.
    r.host(["-warp", "1"], [(500, "load 5")], key="host2")
    r.wait("host2", "TEST: player 0 added")
    r.join(1, "Cat", key="Cat2")
    r.wait("host2", "TEST: player 1 added")
    r.wait("Cat2", "TEST: has the loaded game", 60)
    r.join(2, "Dan", key="Dan2")
    r.wait("host2", "TEST: player 2 added", 30)
    r.join(3, "Bob", key="Bob2")
    r.wait("host2", SEAT, 40)
    m = re.search(SEAT, r.log("host2"))
    r.check("the one who came late has their things, number %s: health %s, %s weapons" % (m and m[1], m and m[3], m and m[4]),
            bool(m) and m[1] == "3" and int(m[4]) >= 9)
    r.check("nobody else got a seat", len(re.findall(SEAT, r.log("host2"))) == 1)
    t = r.tics("host2")
    for n in ("host2", "Cat2", "Dan2", "Bob2"):
        r.until(n, t + 200)
    r.end()
    w = [x for x in r.log("host2").split("\n") if "TEST: loaded" in x]
    r.check("Ann and Cat are in their places with their things: %s" % (w[-1] if w else "no line"),
            bool(w) and re.search(r"0 Ann \d+ 9.* 1 Cat \d+ 9", w[-1]) is not None)
    for n in ("Cat2", "Dan2", "Bob2"):
        r.same("host2", n, 150)


def scen_autosave(r):
    r.host(["-warp", "1"], [(200 + 150 * k, "map MAP0%d -noresetplayers" % (k + 2)) for k in range(4)])
    r.wait("host", "TEST: player 0 added")
    r.join(1, "Bob")
    for k in range(4):
        r.wait("host", r"(?s)(TEST: autosave.*){%d}" % (k + 1), 60)
    r.wait("Bob", r"(?s)(TEST: autosave.*){4}", 5)
    for n in ("host", "Bob"):
        slots = re.findall(r"TEST: autosave (\d+)", r.log(n))
        r.check("%s: slots %s" % (n, slots), slots == ["97", "98", "99", "97"])
        maps = []
        for s in (97, 98, 99):
            try:
                head = open(r.save(n, s), "rb").read(400).split(b"::END")[0].decode("latin-1")
                maps.append(re.search(":map:(.*)", head)[1] + " " + re.search(":name:(.*)", head)[1][:8])
            except (OSError, TypeError):
                maps.append("none")
        r.check("%s: %s" % (n, maps), [x[:14] for x in maps] == ["MAP05 Autosave", "MAP03 Autosave", "MAP04 Autosave"])
    r.end()
    r.same("host", "Bob", 600)


def scen_notthere(r):
    three(r, [(500, "load 42")])
    r.until("host", 800)
    r.until("Bob", 790)
    r.check("the host is told", "There is no saved game 42" in r.log("host"))
    r.check("no client gets the game again", "has the loaded game" not in r.log("Bob") + r.log("Cat"))
    r.end()
    r.same("host", "Bob", 300)


def scen_hostload(r):
    """The page's "Start from": hostload is there before the room is."""
    three(r, [(700, 'save 5 "of three"')])
    r.until("host", 760)
    r.end()
    f = r.save("host", 5)
    if not os.path.exists(f):
        return r.check("the savegame", False)
    r.m, r.port = {}, r.free()
    for who, name in (("host2", ""), ("alone", ""), ("bob", "")):
        os.makedirs(os.path.dirname(r.save(who, 5)))
        shutil.copy(f, r.save(who, 5))
    os.makedirs(os.path.join(os.path.dirname(r.save("host2", 5)), "net"))
    shutil.move(r.save("host2", 5), os.path.join(os.path.dirname(r.save("host2", 5)), "net", "doomsav9.dsg"))
    r.host(["-warp", "1", "+hostload", "net/9"], key="host2")
    r.wait("host2", "TEST: loaded: 0 Ann \\d+ 9", 30)
    r.join(1, "Cat", key="Cat2")
    r.wait("host2", SEAT, 40)
    t = r.tics("host2")
    r.until("Cat2", t + 150)
    r.same("host2", "Cat2", 100)
    # Nobody else: a game for one from the room's file. Each has their own things, and there is no second player.
    for who, name in (("alone", "Ann"), ("bob", "Bob")):
        r.start(who, name, ["-loadgame", "5", "-testquit", "300"])
    for who, name in (("alone", "Ann"), ("bob", "Bob")):
        r.wait(who, "TEST: alone: %s \\d+ 9 weapons, 1 player" % name, 30)
        r.until(who, 200)
    r.end()


SCENARIOS = {k[5:]: v for k, v in list(globals().items()) if k.startswith("scen_")}


def stopped(sig, frame):       # the script is stopped (timeout, Ctrl+C): no game stays behind (bugs.md L122)
    for p in STARTED:
        if p.poll() is None:
            p.kill()
    os._exit(128 + sig)


def main():
    signal.signal(signal.SIGTERM, stopped)
    signal.signal(signal.SIGINT, stopped)
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("scenario", nargs="*", help="default: all")
    p.add_argument("--bin", default=os.path.join(ROOT, "build/native/bin/doomlegacy"))
    p.add_argument("--iwad", default="freedoom2.wad")
    p.add_argument("--keep", default="")
    p.add_argument("--jobs", type=int, default=2)
    o = p.parse_args()
    o.bin = os.path.abspath(o.bin)
    for name in o.scenario:
        if name not in SCENARIOS:
            p.error("no scenario %s; there are %s" % (name, ", ".join(SCENARIOS)))
    top = os.path.abspath(o.keep) if o.keep else tempfile.mkdtemp(prefix="coop.")

    def one(name):
        r = Room(o, top, name)
        try:
            SCENARIOS[name](r)
        except Exception as e:
            r.check("no exception: %r" % e, False)
        finally:
            for k in list(r.m):
                r.kill(k)
        return r.ok, "%s %s\n%s" % ("PASS" if r.ok else "FAIL", name, "\n".join(r.out))

    names, passed = o.scenario or list(SCENARIOS), 0
    with concurrent.futures.ThreadPoolExecutor(o.jobs) as ex:
        for ok, text in ex.map(one, names):
            print(text, flush=True)
            passed += ok
    print("coop: %d of %d passed" % (passed, len(names)) + ("" if passed == len(names) and not o.keep else ", logs in " + top))
    if passed == len(names) and not o.keep:
        shutil.rmtree(top)
    return 0 if passed == len(names) else 1


if __name__ == "__main__":
    sys.exit(main())

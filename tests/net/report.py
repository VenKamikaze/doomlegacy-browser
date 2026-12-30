#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""The problem report (src/net_report.c, doco/browser/16-problem-report.md): native machines on loopback.

  desync    a client goes out of step on purpose: some seconds after the repair the host has a file, unasked, with that client's
            text, and it names the very tic at which the two parted
  lossy     the same, and the client loses one in ten of the packets it sends: the text is whole all the same
  asked     nothing is wrong and the host asks for the report: every client's text is in it and all tics are the same
  alone     the client that was out of step is gone before it could send anything: the host's own part is there

  report.py [scenario ...] [--bin FILE] [--iwad NAME] [--keep DIR] [--jobs N]

In each: no home directory and no network address in the file. Exit 0 if all passed.
"""
import os, re, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import coop

END = "\n--- things that live or fly"


def text_of(r, key="host", secs=60):
    f = os.path.join(r.top, key, ".doomlegacy", "problem-report.txt")
    if not r.wait(key, "The problem report is in ", secs):
        return ""
    time.sleep(0.3)
    t = open(f, errors="replace").read()
    r.check("%s's file has no home directory and no address (%d bytes)" % (key, len(t)),
            len(t) > 1000 and r.top not in t and not re.search(r"\d+\.\d+\.\d+\.\d+", t))
    return t


def three(r, bob, cmds=(), late=()):
    r.host(["-warp", "7", "-testarm"], cmds)
    r.wait("host", "TEST: player 0 added")
    r.join(1, "Bob", ["-testarm"] + bob)
    r.wait("host", "TEST: player 1 added")
    r.join(2, "Cat", ["-testarm"])
    r.wait("host", "TEST: player 2 added")


def parted(r, t):
    m = re.search(r"out of step on purpose at gametic (\d+)", r.log("Bob"))
    g = int(m[1]) if m else 0
    c = re.search(r"text \d of Bob and the host's problem 1: the same until tic (\d+), different at (\d+): random numbers,", t)
    r.check("Bob drew a number too many at the end of tic %d; the file says: %s" % (g, c[0] if c else "nothing"),
            bool(g and c) and int(c[2]) in (g, g + 1) and int(c[1]) == int(c[2]) - 1)
    part = re.search(r"(?s)=== Text 1, from Bob .*?\n(.*?)(\n=== |$)", t)
    r.check("Bob's text is whole", bool(part) and END in part[1] and "reason: out of step with the host" in part[1]
            and "Out of step with" not in part[1].split("\n--- ")[0] and part[1].count("\nt ") > 300)
    r.check("the host's own part names Bob", "Bob (node 1) is out of step" in t)


def desync(r):
    three(r, ["-testdesync", "600"])
    parted(r, text_of(r))
    r.check("one repair", r.log("host").count("Repair: node") == 1)


def lossy(r):
    three(r, ["-testdesync", "600", "-testimpair", "loss=10,seed=3"])
    parted(r, text_of(r))


def asked(r):
    three(r, [], [(700, "report")])
    t0 = time.time()
    t = text_of(r)
    for n in ("Bob", "Cat"):
        m = re.search(r"of %s and the host now: the same in all (\d+) tics" % n, t)
        r.check("%s and the host: %s" % (n, m[0] if m else "not compared"), bool(m) and int(m[1]) > 200)
    r.until("host", 900)
    r.same("host", "Bob", 600)
    r.end()


def alone(r):
    three(r, ["-testdesync", "600", "-testimpair", "loss=0"])
    r.wait("host", "is out of step, repair")
    r.kill("Bob")
    t = text_of(r)
    r.check("the host's own part is there, and says that there is nothing to compare",
            "=== This machine, problem 1" in t and "nothing to compare" in t)


if __name__ == "__main__":
    coop.SCENARIOS = {"desync": desync, "lossy": lossy, "asked": asked, "alone": alone}
    coop.__doc__ = __doc__
    sys.exit(coop.main())

#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Write a Doom II PWAD (MAP01) that shows what the software renderer does to colours, for tests/soft-colour.sh.

    tests/tools/make-light-map.py OUT.wad [plain|invulnerable|amplifier|suit|berserk]

The rooms of make-3dfloor-map.py, with coloured light in three of them (Legacy's linedef type 282) and one dark one, and at the
player's start the thing that is named: it is picked up by -testwalk 10 55, which ends at the line to the next room (nothing passes
it): so the view is the same however fast the game runs.  Each changes the colours in another way: the inverse
colormap, full light, a green palette, a red one.
"""
import importlib.util
import os
import sys

THINGS = {'plain': None, 'invulnerable': 2022, 'amplifier': 2045, 'suit': 2025, 'berserk': 2023}


def main(out, kind='plain'):
    here = os.path.dirname(os.path.abspath(__file__))
    spec = importlib.util.spec_from_file_location('ffmap', os.path.join(here, 'make-3dfloor-map.py'))
    ff = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ff)
    # the upper texture of the control line: #RRGGBB and how much, a..z
    ff.KINDS[1:9] = [(282, 0, 8, 'FLOOR0_1', '-', '#4060FFm', 160), None, (282, 0, 8, 'FLOOR0_1', '-', '#FF4000m', 160), None,
                     (282, 0, 8, 'FLOOR0_1', '-', '#20FF60z', 160), None, None, None]
    line = ff.line

    def blocking(a, b, *more):
        n = line(a, b, *more)
        if a[0] == b[0] == ff.W:
            ff.linedefs[n] = ff.linedefs[n][:2] + (ff.linedefs[n][2] | 1,) + ff.linedefs[n][3:]
        return n
    ff.line = blocking
    thing = THINGS[kind]
    ff.main(out, [(140, ff.H // 2, 0, thing, 7)] if thing else [])


if __name__ == '__main__':
    main(*sys.argv[1:])

#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Failure proofs of tests/web/lobby.js (brief 05, AC6): each mutation breaks one thing the scenario is about, rebuilds the page
(and the game, when the source changed), runs the scenario, and puts the file back (git checkout), rebuilding again.
A mutation is proved when its scenario fails.

  tests/web/lobby-sabotage.py --list
  tests/web/lobby-sabotage.py invite-link no-code-check      # these
  tests/web/lobby-sabotage.py                                # all of them (about 15 minutes)

Needs a clean checkout of the files it changes (it refuses to run on a modified one) and build/wasm/bin.
"""
import subprocess, sys, os, re

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))

# name: (file, old text, new text, scenario, rebuild the game too, what it breaks)
M = {
  'invite-link': ('web/lobby.js', "return location.origin + location.pathname + '?join=' + code; }", "return location.origin + location.pathname + '?room=' + code; }",
                  'page-host-link', False, 'the invite link is built wrongly (?room= instead of ?join=)'),
  'no-code-check': ('web/lobby.js', "if (!CODE_RE.test(up)) {", "if (false) {",
                    'buttons', False, 'the room-code check is removed: any six characters go to the game'),
  'host-map': ('web/lobby.js', "if (m) { a.push('-warp', m[1], m[2]); }", "if (false) { a.push('-warp', m[1], m[2]); }",
               'host-options', False, 'the host\'s map is not passed to the game'),
  'panel-leave': ('web/lobby.js', "    room = parseRoom(text);\n    window.dlRoom = room;", "    var next = parseRoom(text);\n    if (room && next && next.names.length < room.names.length) { return; }\n    room = next;\n    window.dlRoom = room;",
                  'panel', False, 'the panel is not updated when a player leaves'),
  'no-relay-offer': ('web/lobby.js', "var online = !!(cfg && cfg.relay);", "var online = true;",
                     'no-relay', False, 'a page with no relay offers the buttons and a start'),
  'wad-refusal': ('src/d_netfil.c', "#ifdef __EMSCRIPTEN__\n      || 1   // a browser never takes game files from another player (brief 05)\n#endif\n", "",
                  'failures', True, 'the browser takes game files from the host (the WAD refusal is removed)'),
  'connect-room-entry': ('src/m_menu.c', "    if( I_VNet_Requested() )\n    {\n        Push_Setup_Menu(&ConnectRoomdef);", "    if( 0 )\n    {\n        Push_Setup_Menu(&ConnectRoomdef);",
                         'menu-join', True, 'Connect Server has no room-code entry (the LAN search only)'),
  'menu-announce': ('src/m_menu.c', "    I_VNet_Announce_Room();   // with a relay: say the room code in a box once the room exists (brief 05)\n", "",
                    'menu-host', True, 'Create Server does not show the room code in a box'),
  'localplayer-reset': ('src/d_clisrv.c', "    localplayer[0] = localplayer[1] = 255;\n    cl_error_status = 0;", "    cl_error_status = 0;",
                        'refused-after-game', True, '04b L82 undone: a process that played a game hangs when a host refuses its join'),
  'browser-serves': ('src/d_clisrv.c', "#ifdef __EMSCRIPTEN__\n                // A browser serves no files at all", "#if 0\n                // A browser serves no files at all",
                     'failures', True, 'a browser host serves files to whoever asks (the PT_REQUESTFILE guard is removed)'),
  'native-serves-iwad': ('src/d_netfil.c', "            if( i == 0 )\n            {", "            if( 0 )\n            {",
                         'failures', True, 'a native host serves the IWAD when asked'),
  'connect-demo': ('src/d_clisrv.c', "    D_DisableDemo();\n    server = false;\n    quit_netgame_status = 0;", "    server = false;\n    quit_netgame_status = 0;",
                   'join-at-title', True, 'connect does not stop a running demo (the silent desync of the review)'),
  'name-dash': ('web/lobby.js', "var NAME_RE = /^[A-Za-z0-9_.][A-Za-z0-9 _.-]{0,19}$/;", "var NAME_RE = /^[A-Za-z0-9 _.-]{1,20}$/;",
                'name-safety', False, 'a name may start with a dash again'),
  'host-map-check': ('src/d_clisrv.c', "    else if( ! VALID_LUMP( W_CheckNumForName(mapname) ) )\n    {\n        CONS_Printf( \"\\2There is no map", "    else if( 0 )\n    {\n        CONS_Printf( \"\\2There is no map",
                     'host-bad-map', True, 'host does not check that the map exists'),
  'file-refusal': ('src/d_clisrv.c', "                    SV_Send_Refuse( nnode, text );\n                }\n                continue;", "                    (void) text;\n                }\n                continue;",
                   'failures', True, 'a browser host ignores a file request (the client waits for the file for ever)'),
  'iwad-refusal': ('src/d_netfil.c', "                SV_Send_Refuse( to_node, text );\n                return true;", "                (void) text;\n                return true;",
                   'failures', True, 'a native host that will not send its IWAD says nothing (the client waits)'),
  'connect-restore': ('src/d_clisrv.c', "        server = was_server;\n        multiplayer = was_multiplayer;\n        cl_servernode = was_servernode;\n", "",
                      'connect-fails-in-game', True, 'a failed connect leaves a single-player level stalled'),
  'slot-zero': ('src/g_game.c', "    if( ! playeringame[playernum] && p->mo == NULL )\n        memset( p, 0, sizeof(*p) );\n", "",
                'panel', True, 'L86 undone: a new player is put in a slot that kept the last player\'s struct (the players\' hash differs)'),
  'console-room': ('src/d_clisrv.c', "        address = \"room-host\";\n    }\n    // A demo that is playing", "    }\n    // A demo that is playing",
                   'console-connect', True, '"connect CODE" does not take the code as a room'),
}

# more files a mutation changes at once: name -> [(file, old, new)]. 'browser-serves' also needs the native guard off: the
# IWAD guard in SV_SendFile protects a browser host too, and the review's hole was both gone.
EXTRA = {
  'browser-serves': [('src/d_netfil.c', "            if( i == 0 )\n            {", "            if( 0 )\n            {")],
}

def sh(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, shell=True, **kw)

def main(argv):
    if '--list' in argv:
        for k, v in M.items():
            print('%-20s %-16s %s' % (k, v[3], v[5]))
        return 0
    names = argv or list(M)
    for n in names:
        if n not in M:
            print('unknown mutation', n); return 2
    results = []
    for n in names:
        f, old, new, scen, rebuild, what = M[n]
        extra = EXTRA.get(n, [])
        files = [f] + [e[0] for e in extra]
        for ff in files:
            if sh('git diff --quiet -- %s' % ff).returncode != 0:
                print('%s has changes: commit or stash them first' % ff); return 2
        path = os.path.join(ROOT, f)
        text = open(path).read()
        if text.count(old) != 1:
            print('%s: the text to change is not there exactly once (%d)' % (n, text.count(old))); return 2
        print('== %s: %s (%s, scenario %s)' % (n, what, ', '.join(files), scen), flush=True)
        try:
            open(path, 'w').write(text.replace(old, new))
            for (ef, eold, enew) in extra:
                et = open(os.path.join(ROOT, ef)).read()
                assert et.count(eold) == 1, (ef, eold)
                open(os.path.join(ROOT, ef), 'w').write(et.replace(eold, enew))
            b = sh('scripts/build-wasm.sh > /tmp/sabotage-build.log 2>&1')
            if b.returncode != 0:
                print('  the build failed: see /tmp/sabotage-build.log'); results.append((n, 'build failed')); continue
            if rebuild and f.startswith('src/'):
                sh('scripts/build-native.sh > /tmp/sabotage-native.log 2>&1')
            r = sh('timeout 1500 node tests/web/lobby.js %s' % scen, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            out = r.stdout
            m = re.search(r'lobby: (\d+) passed, (\d+) failed', out)
            fails = [l.strip() for l in out.splitlines() if l.startswith('  FAIL')]
            for l in fails[:6]:
                print('   ', l[:200])
            if len(fails) > 6:
                print('    ... and %d more' % (len(fails) - 6))
            failed = r.returncode != 0 or (m is not None and int(m.group(2)) > 0)
            counts = ('%s passed, %s failed' % (m.group(1), m.group(2))) if m else 'the scenario stopped with an error'
            results.append((n, ('FAILS as it should: ' + counts) if failed else 'PASSES (the test did not notice)'))
            print('  ->', results[-1][1], flush=True)
        finally:
            sh('git checkout -- %s' % ' '.join(files))
    sh('scripts/build-wasm.sh > /tmp/sabotage-build.log 2>&1')
    if any(f.startswith('src/') for f in [M[n][0] for n in names]):
        sh('scripts/build-native.sh > /tmp/sabotage-native.log 2>&1')
    print('\nsummary:')
    bad = 0
    for n, r in results:
        print('  %-20s %s' % (n, r))
        if not r.startswith('FAILS'):
            bad += 1
    return 1 if bad else 0

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))

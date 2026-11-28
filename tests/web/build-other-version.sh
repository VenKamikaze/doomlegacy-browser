#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A throwaway native game whose NETWORK_VERSION is another number (99), for tests/web/lobby.js `failures` (a join between two
# versions must say "different game version"). It is built into build/native-v99, from a copy of src/d_clisrv.c with the number
# changed; the source is put back as it was, with its time, so the normal build does not notice. Nothing of this is committed.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=build/native-v99
if [[ -x $OUT/bin/doomlegacy && $OUT/bin/doomlegacy -nt src/d_clisrv.c && $OUT/bin/doomlegacy -nt src/i_vnet.c && $OUT/bin/doomlegacy -nt src/d_netfil.c ]]; then
  echo "$OUT/bin/doomlegacy is up to date"
  exit 0
fi
src=src/d_clisrv.c
bak=$(mktemp)
cp -p "$src" "$bak"
trap 'cp -p "$bak" "$src"; rm -f "$bak"' EXIT
sed -i 's/^const int  NETWORK_VERSION = 27;/const int  NETWORK_VERSION = 99;/' "$src"
grep -q 'NETWORK_VERSION = 99' "$src" || { echo "NETWORK_VERSION line not found in $src" >&2; exit 1; }
LOG=$(mktemp)
scripts/build-native.sh --build "$OUT" >"$LOG" 2>&1 || { cat "$LOG" >&2; rm -f "$LOG"; exit 1; }
rm -f "$LOG"
echo "built $OUT/bin/doomlegacy (NETWORK_VERSION 99)"

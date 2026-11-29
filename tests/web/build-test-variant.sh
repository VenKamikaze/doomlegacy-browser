#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Throwaway native games for tests/web/lobby.js `failures`, built into their own directories with a compile-time switch each
# (no source file is edited; nothing is committed):
#   version  build/native-v99/bin/doomlegacy      NETWORK_VERSION 99: a join between two versions must say "different game version"
#   hostile  build/native-hostile/bin/doomlegacy  a client that asks the host for the IWAD (DL_TEST_ASK_FOR_IWAD): no host may send it
#   tests/web/build-test-variant.sh version|hostile
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-}" in
  version) out=build/native-v99;     flag=-DNETWORK_VERSION_OVERRIDE=99 ;;
  hostile) out=build/native-hostile; flag=-DDL_TEST_ASK_FOR_IWAD ;;
  *) echo "usage: $0 version|hostile" >&2; exit 2 ;;
esac
bin=$out/bin/doomlegacy
# up to date only when no file under src/ is newer than the binary
if [[ -x $bin && -z $(find src -type f -newer "$bin" -print -quit) ]]; then
  echo "$bin is up to date"; exit 0
fi
LOG=$(mktemp)
ENV_CFLAGS="$flag" scripts/build-native.sh --build "$out" >"$LOG" 2>&1 || { cat "$LOG" >&2; rm -f "$LOG"; exit 1; }
rm -f "$LOG"
echo "built $bin ($flag)"

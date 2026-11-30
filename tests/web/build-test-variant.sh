#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Throwaway native games for tests/web/lobby.js `failures`, built into their own directories with a compile-time switch each
# (no source file is edited; nothing is committed):
#   version  build/native-v99/bin/doomlegacy      NETWORK_VERSION 99: a join between two versions must say "different game version"
#   hostile  build/native-hostile/bin/doomlegacy  a client that asks the host for the IWAD (DL_TEST_ASK_FOR_IWAD): no host may send it
#   exitpoll build/native-exitpoll-asan/bin/doomlegacy  ASan build; the network game ends from I_VNet_Poll at tic 140 (DL_TEST_EXIT_IN_POLL), like a relay's death
#   sendany  build/native-sendany/bin/doomlegacy   a host that sends a file whatever it starts with (DL_TEST_SEND_ANY, brief 07): the joiner's own checks
#   tests/web/build-test-variant.sh version|hostile|exitpoll|sendany|badfrag
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-}" in
  version) out=build/native-v99;     flag=-DNETWORK_VERSION_OVERRIDE=99 ;;
  hostile) out=build/native-hostile; flag=-DDL_TEST_ASK_FOR_IWAD ;;
  exitpoll) out=build/native-exitpoll-asan; flag=-DDL_TEST_EXIT_IN_POLL ;;
  sendany) out=build/native-sendany; flag=-DDL_TEST_SEND_ANY ;;
  badfrag) out=build/native-badfrag; flag=-DDL_TEST_BAD_FRAGMENT ;;
  *) echo "usage: $0 version|hostile|exitpoll|sendany|badfrag" >&2; exit 2 ;;
esac
bin=$out/bin/doomlegacy
# up to date only when no file under src/ is newer than the binary
if [[ -x $bin && -z $(find src -type f -newer "$bin" -print -quit) ]]; then
  echo "$bin is up to date"; exit 0
fi
LOG=$(mktemp)
if [[ $1 == exitpoll ]]; then export REAL_CC="gcc -fsanitize=address,undefined -fsanitize-recover=all -fno-sanitize=alignment -fno-omit-frame-pointer -g"; fi
ENV_CFLAGS="$flag" scripts/build-native.sh --build "$out" >"$LOG" 2>&1 || { cat "$LOG" >&2; rm -f "$LOG"; exit 1; }
rm -f "$LOG"
echo "built $bin ($flag)"

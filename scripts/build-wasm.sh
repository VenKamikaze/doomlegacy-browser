#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Build the Emscripten (WebAssembly) version into build/wasm/bin: doomlegacy.{js,wasm}, the page
# (web/index.html, page.js, page.css, config.js, iwads.js, data.js, pwads.js, hires.js, saves.js, stay.js, report.js, look.js, lobby.js) and legacy.wad. scripts/serve-wasm.sh serves it.
#
#   scripts/build-wasm.sh              # incremental build, 4 jobs
#   scripts/build-wasm.sh -j2          # other make options are passed through
#   scripts/build-wasm.sh clean        # remove build/wasm
#   scripts/build-wasm.sh BUILD=build/other NOASYNC=1   # a copy without ASYNCIFY, to measure its size
#   EMSDK_DIR=/opt/emsdk scripts/build-wasm.sh
#   NOVNET=1 scripts/build-wasm.sh     # without network play (normally ext/vnet must be checked out)
#   EM_CACHE=/tmp/cache scripts/build-wasm.sh   # a private Emscripten cache (seed it with
#                                               # scripts/setup-emsdk.sh --with-ports)
#
# Needs Emscripten 6.0.13 (scripts/setup-emsdk.sh --with-ports). The software renderer and
# the GPU one (WebGL 2, doco/browser/09-gpu-renderer.md; NOGPU=1 leaves it out). The rules are in scripts/wasm.mk. Without -ffast-math.
set -euo pipefail

case "${1:-}" in
    -h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
esac

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EMSDK_DIR="${EMSDK_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/doomlegacy-browser/emsdk}"

# Network play needs the vnet submodule. Without it the build would quietly make a game that refuses
# -relay ("this build has no vnet support"), so stop unless that is asked for (NOVNET=1).
case "${1:-}" in clean) ;; *)
    if [ "${NOVNET:-}" = 1 ]; then
        set -- "$@" VNETDIR=/nonexistent
    elif [ ! -f "$root/ext/vnet/include/vnet.h" ]; then
        echo "build-wasm: ext/vnet is not checked out, so this build would have no network play." >&2
        echo "build-wasm: run  git submodule update --init  (or NOVNET=1 scripts/build-wasm.sh to build without it)" >&2
        exit 1
    fi ;;
esac

if [ ! -f "$EMSDK_DIR/emsdk_env.sh" ]; then
    echo "build-wasm: no emsdk in $EMSDK_DIR; run scripts/setup-emsdk.sh --with-ports first" >&2
    exit 1
fi
# emsdk_env.sh clears EM_CACHE; put a caller's value back.
saved_cache="${EM_CACHE:-}"
# shellcheck disable=SC1091
. "$EMSDK_DIR/emsdk_env.sh" >/dev/null 2>&1
[ -z "$saved_cache" ] || export EM_CACHE="$saved_cache"

case "$(emcc --version | head -1)" in
    *" 6.0.13 "*) ;;
    *) echo "build-wasm: expected Emscripten 6.0.13, got: $(emcc --version | head -1)" >&2; exit 1 ;;
esac

cd "$root"
jobs=(-j4)
for a in "$@"; do case "$a" in -j*) jobs=() ;; esac; done
exec make -f scripts/wasm.mk "${jobs[@]}" "$@"

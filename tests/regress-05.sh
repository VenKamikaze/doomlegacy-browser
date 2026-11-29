#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Brief 05's regression run: every test of tests/, one at a time, resumable. The result of each is a line in
# doco/browser/05-regression.log (tab separated: PASS|FAIL, seconds, command, last output line); a test with a PASS line is skipped on the next run, so a
# container restart costs at most the test that was running. After each test the log is committed and pushed
# (NO_PUSH=1 to leave that out). The log of a test's own output is in /tmp/reg-NAME.log (lost with the container).
#
#   tests/regress-05.sh            # run what has no PASS line yet
#   tests/regress-05.sh --reset    # forget the log
# After a restart: the set-up of doco/browser/building.md (setup.sh, setup-emsdk.sh --with-ports, fetch-test-data.sh,
# build-relay.sh, build-native.sh, build-wasm.sh), then this script.
cd "$(dirname "$0")/.."
LOG=doco/browser/05-regression.log
[[ ${1:-} == --reset ]] && : > "$LOG"
touch "$LOG"
TESTS=(
  "node tests/web/lobby.js --runs 3"
  "node tests/web/netplay.js"
  "node tests/web/netplay.js --runs 3 impaired"
  "node tests/web/netplay.js hidden-joiner frozen-short join-drop join-late-ready hot-join-browser errors knobs"
  "tests/net/test-join-wait.sh"
  "node tests/web/smoke.js" "node tests/web/demo-page.js" "node tests/web/persist.js" "node tests/web/exits.js"
  "node tests/web/data.js" "node tests/web/iwad-table.js"
  "tests/net/test-hot-join.sh" "tests/net/test-relay.sh" "tests/net/test-relay-errors.sh" "tests/net/pause-order.sh"
  "tests/net/servertic-sections.sh" "tests/net/test-drone.sh" "tests/net/test-two-joiners.sh"
  "tests/sprite-column-oob.sh" "tests/draw-independence.sh" "tests/demo-hash.sh" "tests/savegame-old.sh" "tests/savegame-f3.sh"
  "tests/savegame-malformed.sh" "tests/bots-level-start.sh" "tests/bots-native-wasm.sh" "tests/savegame-portable.sh"
)
# QUICK=1: only what a merge of another brief could change (the named netplay scenarios, join-wait, smoke, demo-hash)
if [[ -n ${QUICK:-} ]]; then
  TESTS=(
    "node tests/web/netplay.js hidden-joiner frozen-short join-drop join-late-ready hot-join-browser errors knobs"
    "node tests/web/netplay.js --runs 3 impaired"
    "tests/net/test-join-wait.sh" "node tests/web/smoke.js" "tests/demo-hash.sh"
  )
fi
for t in "${TESTS[@]}"; do
  if awk -F'\t' -v c="$t" '$1=="PASS" && $3==c {f=1} END {exit !f}' "$LOG"; then
    echo "skip (passed): $t"; continue
  fi
  name=$(echo "$t" | tr -c 'A-Za-z0-9.' '_')
  echo "=== $t ($(date +%T))"
  s=$(date +%s)
  $t > "/tmp/reg-$name.log" 2>&1; rc=$?
  d=$(( $(date +%s) - s ))
  last=$(tail -1 "/tmp/reg-$name.log" | cut -c1-100)
  printf '%s\t%s\t%s\t%s\n' "$([[ $rc == 0 ]] && echo PASS || echo FAIL)" "$d" "$t" "exit $rc: $last" >> "$LOG"
  tail -1 "$LOG"
  if [[ -z ${NO_PUSH:-} ]]; then
    git add "$LOG" && git commit -q -m "05: regression log" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Cx2moEg6Xhj8mEPdJcqHQZ" && git push -q origin browser/05-host-and-join 2>&1 | tail -1
  fi
done
echo ALLDONE

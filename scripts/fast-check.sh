#!/bin/sh
# Minimal check for what changed (git diff vs HEAD + untracked): Go packages (go-fast.sh), then web-ui (t-fast.mjs: vitest related, eslint changed,
# incremental tsc). Prints per-step status and time; exit 1 if any step failed. Not a gate: see docs/TESTING.md "Fast loop for agents".
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
SUMMARY=""
FAIL=0
now() { date +%s; }
step() { # name, command...
  name=$1; shift
  s=$(now)
  "$@"; rc=$?
  e=$(now)
  [ $rc -eq 0 ] && st=PASSED || { st=FAILED; FAIL=1; }
  SUMMARY="$SUMMARY
  $st  $((e - s))s  $name"
}
CH=$( (git diff --name-only HEAD; git ls-files -o --exclude-standard) )
echo "$CH" | grep -q '^backend/' && step "go (changed packages, no -race)" scripts/go-fast.sh || SUMMARY="$SUMMARY
  SKIPPED  0s  go (no backend changes)"
if echo "$CH" | grep -q '^web-ui/'; then
  step "web-ui t:fast (vitest related, eslint, tsc)" sh -c 'cd web-ui && node scripts/t-fast.mjs'
else
  SUMMARY="$SUMMARY
  SKIPPED  0s  web-ui (no changes)"
fi
echo "$CH" | grep -q '^deploy/\|^docker-compose\|^Dockerfile' && SUMMARY="$SUMMARY
  NOTE     deploy/compose files changed: run scripts/verify-compose.sh (not part of the fast loop)"
echo ""
echo "fast-check summary:$SUMMARY"
[ $FAIL -eq 0 ] && echo "fast-check: OK (NOT the gate: run the full commands before declaring done)" || echo "fast-check: FAILED"
exit $FAIL

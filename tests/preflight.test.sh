#!/bin/sh
# preflight.sh --json contract and flag handling.
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
script=$root/preflight.sh
fail() { printf '%s\n' "FAIL: $*" >&2; exit 1; }

out=$(sh "$script" --purpose application --json) || rc=$?
rc=${rc:-0}
[ "$rc" -eq 0 ] || fail "expected exit 0 when node and npm are present, got $rc"
printf '%s\n' "$out" | grep -q '"purpose":"application"' || fail "json missing purpose"
printf '%s\n' "$out" | grep -q '"name":"node"' || fail "json missing node item"
printf '%s\n' "$out" | grep -q '"name":"npm"' || fail "json missing npm item"

err=$root/tests/tmp/preflight-unknown.err
mkdir -p "$root/tests/tmp"
if sh "$script" --nope >"$err" 2>&1; then
	fail "unknown flag should be refused"
fi
grep -q 'unknown argument' "$err" || fail "unknown flag should name the argument"
printf '%s\n' "OK preflight.sh"

#!/usr/bin/env bash
# The built image, locked down as it should be run: the right exit code for good rules, broken rules and no rules.
# Usage: scripts/smoke.sh <image>
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="${1:?usage: smoke.sh <image>}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/good" "$work/broken" "$work/empty"
cp examples/fund-marketing/*.yml "$work/good/"
cp examples/fund-marketing/*.yml "$work/broken/"
sed 's/not guarante\*, //' examples/fund-marketing/rules.yml >"$work/broken/rules.yml"
chmod -R a+rX "$work"

expect() { # <exit code> <text> <folder> <command...>
  local code=0 out
  out=$(docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges --network none -v "$work/$3:/work:ro" "$IMAGE" "${@:4}" 2>&1) || code=$?
  if [ "$code" != "$1" ] || ! grep -qF -- "$2" <<<"$out"; then
    printf 'expected exit %s and "%s", got exit %s:\n%s\n' "$1" "$2" "$code" "$out"
    exit 1
  fi
  echo "ok: exit $1, $2"
}
expect 0 "PASS  59 of 59 fixtures passed" good test
expect 0 "PASS  fixtures noticed" good mutate
expect 1 "false alarm no-promised-returns" broken test
expect 2 "Could not read rules.yml" empty test

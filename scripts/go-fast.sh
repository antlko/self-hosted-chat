#!/bin/sh
# Fast Go loop: no -race, test cache allowed, persistent dev Postgres. Packages: args, else the packages with changes (git diff + untracked).
# The gate stays: cd backend && gofmt -l . && go vet ./... && go test -race -count=1 ./...
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
if [ $# -gt 0 ]; then PKGS="$*"; else
  CH=$( (git diff --name-only HEAD -- backend; git ls-files -o --exclude-standard -- backend) | grep -E '\.go$|go\.(mod|sum)$|/migrations/' || true)
  if echo "$CH" | grep -Eq 'go\.(mod|sum)'; then PKGS="./..."; else
    PKGS=$(echo "$CH" | sed 's#^backend/##; s#/[^/]*$##' | sort -u | grep -v '^$' | while read -r d; do [ -d "backend/$d" ] && echo "./$d"; done | tr '\n' ' ')
  fi
  [ -z "${PKGS% }" ] && { echo "go-fast: no changed Go packages"; exit 0; }
fi
if [ -z "${TEST_DATABASE_URL:-}" ]; then TEST_DATABASE_URL=$(scripts/dev-pg.sh start); export TEST_DATABASE_URL; fi
cd backend
BAD=$(gofmt -l $(echo "$PKGS" | sed 's#\./\.\.\.#.#') 2>/dev/null || true)
[ -n "$BAD" ] && { echo "gofmt needed:"; echo "$BAD"; exit 1; }
echo "go-fast: $PKGS"
# shellcheck disable=SC2086
go vet $PKGS && go test $PKGS

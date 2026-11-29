#!/bin/sh
# Rewrites the GHCR / GitHub owner everywhere it appears (image name, clone URLs, badge) in one pass.
#
#   scripts/set-owner.sh <new-owner>            apply to this checkout
#   scripts/set-owner.sh <new-owner> <root>     apply to another copy of the tree (used by the self-test)
#   scripts/set-owner.sh --list [root]          print the files that carry the current owner
#
# Idempotent: running it twice with the same owner changes nothing the second time. Only references to THIS project
# (`<owner>/self-hosted-chat`) are touched; research notes and `.agent-context/` mention other people's repositories and are skipped.
# GHCR requires lower-case owners, so the value is lower-cased. Full list of places: docs/RELEASE.md.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
repo="self-hosted-chat"

list_mode=0
if [ "${1:-}" = "--list" ]; then
  list_mode=1
  shift
  root="${1:-$here/..}"
  new=""
else
  [ $# -ge 1 ] || { echo "usage: $0 <new-owner> [root] | --list [root]" >&2; exit 2; }
  new="$(printf '%s' "$1" | tr 'A-Z' 'a-z')"
  root="${2:-$here/..}"
  case "$new" in
    '' | *[!a-z0-9-]* | -* | *-) echo "invalid owner '$1': use letters, digits and hyphens (GitHub user/org name)" >&2; exit 2 ;;
  esac
fi
root="$(cd "$root" && pwd)"

# The current owner is whatever the compose image says.
old="$(sed -n 's|^[[:space:]]*image:[[:space:]]*ghcr\.io/\([A-Za-z0-9-]*\)/'"$repo"'.*|\1|p' "$root/docker-compose.yml" | head -n 1)"
[ -n "$old" ] || { echo "cannot find the current owner in $root/docker-compose.yml" >&2; exit 1; }

files="$(cd "$root" && grep -rIlE "(ghcr\.io|github\.com|githubusercontent\.com)/$old/$repo|ghcr\.io-$old%2F" . \
  --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=.agent-context --exclude-dir=research \
  --exclude-dir=test-results --exclude-dir=test-results-calls --exclude=set-owner.sh | sort || true)"

if [ "$list_mode" = 1 ]; then
  echo "current owner: $old"
  printf '%s\n' "$files" | sed '/^$/d'
  exit 0
fi

if [ "$old" = "$new" ]; then
  echo "owner is already '$new'; nothing to do"
  exit 0
fi

n=0
for f in $files; do
  OLD="$old" NEW="$new" perl -pi -e '
    s{(ghcr\.io/)\Q$ENV{OLD}\E(/self-hosted-chat)}{$1$ENV{NEW}$2}g;
    s{(github\.com/)\Q$ENV{OLD}\E(/self-hosted-chat)}{$1$ENV{NEW}$2}g;
    s{(githubusercontent\.com/)\Q$ENV{OLD}\E(/self-hosted-chat)}{$1$ENV{NEW}$2}g;
    s{(ghcr\.io-)\Q$ENV{OLD}\E(%2Fself--hosted--chat)}{$1$ENV{NEW}$2}g;
  ' "$root/$f"
  n=$((n + 1))
  echo "updated $f"
done
echo "owner: $old -> $new in $n file(s). Review with: git diff"

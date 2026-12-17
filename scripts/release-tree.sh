#!/usr/bin/env bash
# Produce the production tree for one demo push without changing the checkout or Git index.
# An older demo-only file must never reach production just because it changed again.
set -euo pipefail
before=${1:?previous demo commit required}
demo=${2:?tested demo commit required}
live=${3:?current production commit required}
for ref in "$before" "$demo" "$live"; do
  [[ "$ref" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$ref^{commit}" || exit 1
done
git merge-base --is-ancestor "$before" "$demo" || { echo "Demo history changed" >&2; exit 1; }
if [[ -n "$(git rev-list --merges -1 "$before..$demo")" ]]; then
  echo "Review merge commits and release only the requested changes" >&2
  exit 1
fi
if git log --format=%s "$before..$demo" | grep -Ei '^\[demo[- ]only\]' >/dev/null; then
  echo "Demo-only release held" >&2
  exit 1
fi
if git log -1 --format=%s "$demo" | grep -q '^\[ui-only\]' && ! git diff --quiet "$before" "$demo" -- migrations; then
  echo "A migration requires a full preview build" >&2
  exit 1
fi
temp=$(mktemp -d)
trap 'rm -f "$temp/index" "$temp/index.lock"; rmdir "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
git read-tree "$live"
git diff --no-renames --name-only -z "$before" "$demo" | while IFS= read -r -d '' file; do
  if ! git --literal-pathspecs diff --quiet "$before" "$live" -- "$file"; then
    echo "Overlapping demo and production file requires reconciliation: $file" >&2
    exit 1
  fi
done
git diff --binary --no-renames --no-ext-diff "$before" "$demo" | git apply --cached --allow-empty
git diff --cached --check "$live" >&2
git write-tree

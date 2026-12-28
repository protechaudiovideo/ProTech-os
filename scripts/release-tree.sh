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
# A failed preview followed by a demo-only restore can appear in the
# workflow's catch-up range. Only discard a fully reverted prefix.
hold=$(git log --format='%H %s' "$before..$demo" |
  awk 'tolower($0) ~ /^[0-9a-f]+ \[demo[- ]only\]/ && !found {print $1; found=1}')
if [[ -n "$hold" ]]; then
  if [[ "$hold" == "$demo" || "$(git rev-parse "$hold^{tree}")" != "$(git rev-parse "$before^{tree}")" ]]; then
    echo "Demo-only release held" >&2
    exit 1
  fi
  before=$hold
fi
if git log -1 --format=%s "$demo" | grep -q '^\[ui-only\]' && ! git diff --quiet "$before" "$demo" -- migrations; then
  echo "A migration requires a full preview build" >&2
  exit 1
fi
temp=$(mktemp -d)
trap 'rm -f "$temp"/{index,index.lock,paths,preview,production}; rmdir "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
git read-tree "$live"
# A server test can share a file with unrelated held tests. A review pins
# all four file versions, including the separately assembled result. The
# release still applies the ordinary diff to production. No three-way merge.
pin=$(git log --format=%B "$before..$demo" | awk 'tolower($0) ~ /^[[:space:]]*reviewed-test-delta/ { print }')
reviewed=
if [[ -n "$pin" ]]; then
  trailer=$(git show -s --format=%B "$demo" | git interpret-trailers --parse | awk '/^Reviewed-test-delta:/ { print }')
  [[ "$pin" == "$trailer" ]] || { echo 'Test review must be a trailer of the final commit' >&2; exit 1; }
  pattern='^Reviewed-test-delta: (tests/server/[a-zA-Z0-9_-]+\.test\.ts) ([0-9a-f]{40}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([0-9a-f]{40})$'
  [[ "$pin" =~ $pattern ]] || { echo 'Expected one exact reviewed server test delta' >&2; exit 1; }
  reviewed=${BASH_REMATCH[1]}
  old_test=${BASH_REMATCH[2]}
  next_test=${BASH_REMATCH[3]}
  live_test=${BASH_REMATCH[4]}
  result_test=${BASH_REMATCH[5]}
fi

regular_test() {
  local entry
  entry=$(git --literal-pathspecs ls-tree "$1" -- "$reviewed")
  [[ "$entry" == "100644 blob $2"$'\t'"$reviewed" ]] || {
    echo "Reviewed test changed or has an unsupported mode: $reviewed" >&2; exit 1;
  }
}
git diff --no-renames --name-only -z "$before" "$demo" > "$temp/paths"
checked=
while IFS= read -r -d '' file; do
  if ! git --literal-pathspecs diff --quiet "$before" "$live" -- "$file"; then
    if [[ -z "$reviewed" || "$file" != "$reviewed" || -n "$checked" ]]; then
      echo "Overlapping demo and production file requires reconciliation: $file" >&2
      exit 1
    fi
    regular_test "$before" "$old_test"
    regular_test "$demo" "$next_test"
    regular_test "$live" "$live_test"
    checked=1
  fi
done < "$temp/paths"
[[ -z "$reviewed" || -n "$checked" ]] || { echo 'Unused server test review' >&2; exit 1; }
git diff --binary --no-renames --no-ext-diff --no-textconv "$before" "$demo" | git apply --cached --allow-empty
git diff --cached --check "$live" >&2
candidate=$(git write-tree)
if [[ -n "$checked" ]]; then
  regular_test "$candidate" "$result_test"
  # Only the index line containing blob IDs can differ. Require identical
  # text, line offsets, context, hunk boundaries and file mode.
  compare_delta() {
    git --literal-pathspecs diff --no-renames --no-ext-diff --no-textconv --no-color --full-index -U3 "$1" "$2" -- "$reviewed" |
      sed '2{/^index /d;}'
  }
  compare_delta "$before" "$demo" > "$temp/preview"
  compare_delta "$live" "$candidate" > "$temp/production"
  if ! grep -q '^@@ ' "$temp/preview" || ! cmp -s "$temp/preview" "$temp/production"; then
    echo "Reviewed test hunks differ from the proposed production change: $reviewed" >&2
    exit 1
  fi
fi
printf '%s\n' "$candidate"

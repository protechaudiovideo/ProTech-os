#!/usr/bin/env bash
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/release-tree.sh"
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT
cd "$repo"
git init -q -b main
git config user.name "Local release test"
git config user.email "local@example.invalid"
commit_fixture() {
  git add .
  git commit -qm "$1"
  git rev-parse HEAD
}
echo live > payments
echo old > feature
commit_fixture production >/dev/null
git checkout -qb demo
echo demo > payments
echo held > experiment
before=$(commit_fixture preview)
echo new > feature
echo added > addition
demo=$(commit_fixture feature)
git checkout -q main
echo independent > other
live=$(commit_fixture independent)
echo unstaged > feature
echo staged > staged
git add staged
index=$(git write-tree)
tree=$(bash "$script" "$before" "$demo" "$live")
[[ $(git show "$tree:payments") == live ]]
[[ $(git show "$tree:feature") == new ]]
[[ $(git show "$tree:other") == independent ]]
[[ $(git show "$tree:addition") == added ]]
! git cat-file -e "$tree:experiment" 2>/dev/null || exit 1
[[ $(git write-tree) == "$index" ]]
[[ $(cat feature) == unstaged ]]
[[ $(bash "$script" "$before" "$before" "$live") == $(git rev-parse "$live^{tree}") ]]
reject() {
  if bash "$script" "$@" >/dev/null 2>&1; then echo "Expected release to stop" >&2; exit 1; fi
}
reject "$demo" "$before" "$live"
conflict=$(commit_fixture overlap)
reject "$before" "$demo" "$conflict"
git checkout -q --detach "$demo"
echo held > test-only
held=$(commit_fixture '[demo-only] hold')
reject "$demo" "$held" "$live"
# A later preview cannot publish held work. An exact restore followed
# by a separate corrected preview must produce the same reviewed tree.
retry=$(git commit-tree "$(git rev-parse "$demo^{tree}")" -p "$held" -m "try again")
reject "$before" "$retry" "$live"
restore=$(git commit-tree "$(git rev-parse "$before^{tree}")" -p "$demo" -m "[demo-only] restore")
reject "$before" "$restore" "$live"
corrected=$(git commit-tree "$(git rev-parse "$demo^{tree}")" -p "$restore" -m "corrected")
[[ $(bash "$script" "$before" "$corrected" "$live") == "$tree" ]]
later=$(git commit-tree "$(git rev-parse "$held^{tree}")" -p "$corrected" -m "[Demo Only] hold")
reject "$before" "$later" "$live"
mkdir migrations
echo sql > migrations/file.sql
migration=$(commit_fixture '[ui-only] missed SQL')
reject "$held" "$migration" "$live"

# Reconcile one server test without publishing the unshipped tests below it.
git checkout -q --detach "$live"
mkdir -p tests/server
testfile=tests/server/orders.test.ts
lines() {
  printf '%s\n' 'start' "$1" 'a' 'b' 'c' 'd' 'e' 'f' "$2"
}
lines old live > "$testfile"
cp "$testfile" code.ts
main_tests=$(commit_fixture "production tests")
lines old held > "$testfile"
cp "$testfile" code.ts
old=$(commit_fixture "demo tests")
lines new held > "$testfile"
updated=$(commit_fixture "test change")
reviewed() {
  git commit-tree "$(git rev-parse "$updated^{tree}")" -p "$old" -m "Verify checkout" -m "$1"
}
from=$(git rev-parse "$old:$testfile")
to=$(git rev-parse "$updated:$testfile")
current=$(git rev-parse "$main_tests:$testfile")
result=$(lines new live | git hash-object --stdin)
pin="Reviewed-test-delta: $testfile $from $to $current $result"
ok=$(reviewed "$pin")
reject "$old" "$updated" "$main_tests"
tree=$(bash "$script" "$old" "$ok" "$main_tests")
[[ $(git rev-parse "$tree:$testfile") == "$result" ]]
[[ $(git show "$tree:$testfile") == "$(lines new live)" ]]
[[ $(git show "$ok:$testfile") == "$(lines new held)" ]]
[[ $(git diff --name-only "$main_tests" "$tree") == "$testfile" ]]
[[ $(git show "$tree:code.ts") == "$(lines old live)" ]]
reject "$old" "$ok" "$old" # unused
older=$(git commit-tree "$(git rev-parse "$ok^{tree}")" -p "$ok" -m 'Unreviewed successor')
reject "$old" "$older" "$main_tests"
body=$(git commit-tree "$(git rev-parse "$updated^{tree}")" -p "$old" -m 'Review notes' -m "$pin" -m 'Example only')
reject "$old" "$body" "$main_tests"
reject "$old" "$(reviewed "$pin"$'\n'"$pin")" "$main_tests"
reject "$old" "$(reviewed "${pin% *}")" "$main_tests"
reject "$old" "$(reviewed "${pin/$testfile/code.ts}")" "$main_tests"
for version in "$from" "$to" "$current" "$result"; do
  reject "$old" "$(reviewed "${pin/$version/0000000000000000000000000000000000000000}")" "$main_tests"
done
extra=$(git commit-tree "$(git rev-parse "$updated^{tree}")" -p "$old" -m '[demo-only] held' -m "$pin")
reject "$old" "$extra" "$main_tests"

# Even a correct resulting blob cannot approve a hunk at a different line.
git checkout -q --detach "$main_tests"
{ echo first; lines old live; } > "$testfile"
shifted=$(commit_fixture "another line on main")
later=$(git rev-parse "$shifted:$testfile")
shifted_result=$({ echo first; lines new live; } | git hash-object --stdin)
reject "$old" "$(reviewed "Reviewed-test-delta: $testfile $from $to $later $shifted_result")" "$shifted"

# No review permits a second conflict, a mode change or an application file.
git checkout -q --detach "$updated"
git update-index --chmod=+x "$testfile"
executable=$(git commit-tree "$(git write-tree)" -p "$old" -m "test" -m "$pin")
reject "$old" "$executable" "$main_tests"
git update-index --chmod=-x "$testfile"
lines new held > code.ts
git add code.ts
second=$(git commit-tree "$(git write-tree)" -p "$old" -m "test" -m "$pin")
reject "$old" "$second" "$main_tests"
lines old held > "$testfile"
git add "$testfile"
code=$(git commit-tree "$(git write-tree)" -p "$old" -m "test" -m "${pin/$testfile/code.ts}")
reject "$old" "$code" "$main_tests"
echo "Release tree checks passed"

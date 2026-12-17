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
mkdir migrations
echo sql > migrations/file.sql
migration=$(commit_fixture '[ui-only] missed SQL')
reject "$held" "$migration" "$live"
echo "Release tree checks passed"

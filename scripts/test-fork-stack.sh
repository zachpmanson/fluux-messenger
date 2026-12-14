#!/usr/bin/env bash
# Git-only regression tests. No real remotes, package installs or deployment.
set -euo pipefail
script=$(cd "$(dirname "$0")" && pwd)/sync-upstream.sh
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
git init -q -b fixture
git config user.name 'Fork test'
git config user.email 'fixture@example.invalid'
git config commit.gpgsign false
mkdir scripts
manifest=scripts/fork-stack
save() {
  git add -- "$1"
  git commit -qm "$2"
  git update-ref "refs/remotes/origin/$2" HEAD
}
reject() {
  if bash "$script" --check >output 2>&1; then echo "unexpected success: $1" >&2; exit 1; fi
  grep -Fq "$1" output || { cat output >&2; exit 1; }
}

echo base > app
save app main
main=$(git rev-parse HEAD)
echo packaging > package
save package nix
git switch -q --detach "$main"
echo parent > app
save app feat/parent
parent=$(git rev-parse HEAD)
echo child > extra
save extra feat/child
child=$(git rev-parse HEAD)
git switch -q --detach "$parent"
echo improved > app
save app feat/parent
printf 'nix main %s\nfeat/parent main %s\nfeat/child feat/parent %s\n' "$main" "$main" "$parent" > "$manifest"
# Parent advanced after child was cut. Only the child's own delta may be applied.
tree=$(bash "$script" --tree)
[[ $(git show "$tree:app") == improved && $(git show "$tree:extra") == child ]]
echo packaging > package
echo child > extra
git add package
save extra master
before=$(git rev-parse HEAD)
bash "$script" --check
[[ $tree == "$(git rev-parse 'HEAD^{tree}')" ]]
[[ $(git rev-parse HEAD) == "$before" ]]

# Preview a local stand-in for upstream; never move the mirror or the deploy ref.
git switch -q --detach "$main"
echo new > upstream-only
git add upstream-only
git commit -qm upstream
git branch main HEAD
git remote add upstream "$tmp"
bash "$script" --upstream > preview
grep -Fq upstream-only preview
[[ $(git rev-parse origin/main) == "$main" && $(git rev-parse origin/master) == "$before" ]]

# A stale local branch must not mask a missing remote topic.
git branch feat/child "$child"
git update-ref -d refs/remotes/origin/feat/child
reject 'missing origin/feat/child'
git update-ref refs/remotes/origin/feat/child "$child"
cp "$manifest" good
tail -1 good >> "$manifest"
reject 'duplicate topic'
grep -v '^feat/parent ' good > "$manifest"
reject 'needs feat/parent earlier'
head -2 good > "$manifest"
reject 'tree differs'
cp good "$manifest"
echo untracked-feature > omitted
save omitted master
reject 'tree differs'
git switch -q --detach "$main"
echo conflict > app
save app feat/other
printf 'feat/other main %s\n' "$main" >> "$manifest"
reject 'conflict applying feat/other'
echo 'Fork replay fixtures passed'

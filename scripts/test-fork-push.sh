#!/usr/bin/env bash
# Local-only integration test: exercise Git's actual pre-push arguments and stdin.
set -euo pipefail
script=$(cd "$(dirname "$0")" && pwd)/sync-upstream.sh
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
cd "$tmp"
git init -q --bare -b master target.git
git init -q -b main source
cd source
git config user.name 'Fork test'
git config user.email 'fixture@example.invalid'
git config commit.gpgsign false
git remote add origin "$tmp/target.git"
commit() { git add -- "$1"; git commit -qm "$2"; }
reject() {
  local reason=$1; shift
  if git push --atomic origin "$@" >"$tmp/log" 2>&1; then echo "unexpected success: $*" >&2; exit 1; fi
  grep -Fq "$reason" "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
}

echo app > app
commit app base
base=$(git rev-parse HEAD)
git switch -qc nix
mkdir scripts
printf 'nix main %s\n' "$base" > scripts/fork-stack
commit scripts/fork-stack packaging
git branch master
git push -q --atomic origin main nix master
bash "$script" --install-hook
bash "$script" --install-hook

# A new feature and its manifest must be evaluated together. No stale local
# branch, working file or cached remote ref can stand in for the proposed refs.
git switch -qc feat/one main
echo feature >> app
commit app feature
git switch -q nix
printf 'feat/one main %s\n' "$base" >> scripts/fork-stack
commit scripts/fork-stack inventory
git switch -q master
git restore --source=nix -- scripts/fork-stack
git restore --source=feat/one -- app
git add scripts/fork-stack
commit app composed
reject 'missing proposed feat/one' master nix
reject 'tree differs from proposed master' nix
# Use another worktree with no manifest and no tracked script to publish.
git worktree add -q --detach "$tmp/other" main
git -C "$tmp/other" push -q --atomic origin master feat/one nix
[[ $(git --git-dir="$tmp/target.git" rev-parse master) == "$(git rev-parse master)" ]]

# Inventing an apparently matching local tracking ref must not help.
echo orphan >> app
commit app orphan
git update-ref refs/remotes/origin/feat/one HEAD
reject 'tree differs from proposed master' master
reject 'refusing to delete' :feat/one
git push -q origin HEAD:refs/heads/scratch/draft
[[ $(git --git-dir="$tmp/target.git" rev-parse master) == "$(git rev-parse master^)" ]]
# Fast-forward the real topic with the same change, then publish both.
git switch -q feat/one
echo orphan >> app
commit app carried
git push -q --atomic origin feat/one master
[[ $(git --git-dir="$tmp/target.git" rev-parse master) == "$(git rev-parse master)" ]]

# Don't trample an unrelated existing hook or a custom hooks directory.
echo '# local customization' >> .git/hooks/pre-push
if bash "$script" --install-hook >"$tmp/log" 2>&1; then exit 1; fi
grep -q 'local customization' .git/hooks/pre-push
git config core.hooksPath "$tmp/custom"
if bash "$script" --install-hook >"$tmp/log" 2>&1; then exit 1; fi
[[ ! -e $tmp/custom/pre-push ]]
echo 'Fork pre-push fixtures passed'

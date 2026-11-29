#!/usr/bin/env bash
#
# Sync this fork with upstream. See FORK.md for the branch layout.
#
#   main    mirrors upstream/main (fast-forward only)
#   nix     fork infrastructure, rebased onto main
#   feat/*  one feature each, rebased onto main
#   master  the deploy branch: nix + un-upstreamed feat/* branches
#
# Rebases every carried branch onto the new upstream, rebuilds master from them,
# then runs the test suite. Stops at the first conflict and tells you where.
# Nothing is pushed — review, then push and bump ~/nix's flake.lock yourself.

set -euo pipefail

cd "$(dirname "$0")/.."

rebuild=false
case "$#:${1-}" in
  0:) ;;
  1:--rebuild) rebuild=true ;;
  *) echo "usage: $0 [--rebuild]" >&2; exit 2 ;;
esac
if [[ -v ESBUILD_BINARY_PATH ]]; then
  echo 'sync-upstream: unset ESBUILD_BINARY_PATH before installing into the shared store.' >&2
  exit 1
fi

# The same conflicts recur on every rebase; remember their resolutions.
git config rerere.enabled true

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "sync-upstream: working tree is dirty — commit or set it aside first." >&2
  exit 1
fi

STARTING_BRANCH=$(git rev-parse --abbrev-ref HEAD)
LOCKFILE_BEFORE=$(git rev-parse main:package-lock.json)

# Read the fork pin even if sync was started from main or a feature branch.
EXPECTED_PNPM=$(git show nix:package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).packageManager')
if [ "pnpm@$(pnpm --version)" != "$EXPECTED_PNPM" ]; then
  echo "sync-upstream: expected $EXPECTED_PNPM; enter the fork's nix develop shell first." >&2
  exit 1
fi

refresh_pnpm_lock() {
  echo "==> Importing package-lock.json with $EXPECTED_PNPM"
  pnpm import
  if ! git diff --quiet -- pnpm-lock.yaml; then
    git commit -m 'chore(fork): refresh pnpm lock from npm resolutions' -- pnpm-lock.yaml
    echo "    Check the Nix pnpmDeps hash for this lock before shipping (see FORK.md)."
  fi
}

echo "==> Fetching upstream"
git fetch upstream

BEFORE=$(git rev-parse --short main)
git branch -f main upstream/main
AFTER=$(git rev-parse --short main)

if [ "$BEFORE" = "$AFTER" ] && ! "$rebuild"; then
  echo "==> Already current at $AFTER; pass --rebuild to restack the fork."
  exit 0
fi
LOCKFILE_AFTER=$(git rev-parse main:package-lock.json)
echo "==> main: $BEFORE -> $AFTER"
git --no-pager log -20 --oneline "$BEFORE..$AFTER"

# Every active branch this fork carries, in the order master should stack them.
# Skip the retired audio patch even in clones that still have its branch.
CARRIED=(nix)
while IFS= read -r branch; do
  [ -n "$branch" ] && CARRIED+=("$branch")
done < <(git for-each-ref --format='%(refname:short)' \
  --exclude=refs/heads/feat/notification-audio-release 'refs/heads/feat/*')

for branch in "${CARRIED[@]}"; do
  echo "==> Rebasing $branch onto main"
  git checkout --quiet "$branch"
  if ! git rebase main; then
    echo >&2
    echo "sync-upstream: $branch hit a conflict. Resolve it, then:" >&2
    echo "    git rebase --continue && ./scripts/sync-upstream.sh --rebuild" >&2
    echo "  or abandon with: git rebase --abort" >&2
    exit 1
  fi
  if [ "$branch" = nix ] && { "$rebuild" || [ "$LOCKFILE_BEFORE" != "$LOCKFILE_AFTER" ]; }; then
    refresh_pnpm_lock
  fi
done

echo "==> Rebuilding master from ${CARRIED[*]}"
git checkout --quiet -B master main
for branch in "${CARRIED[@]}"; do
  if ! git merge --ff-only "$branch" 2>/dev/null; then
    # Not a fast-forward once more than one branch stacks up — replay its commits.
    if ! git cherry-pick "main..$branch"; then
      echo >&2
      echo "sync-upstream: replaying $branch onto master hit a conflict." >&2
      echo "    Resolve it, then: git cherry-pick --continue" >&2
      exit 1
    fi
  fi
done

# Post-rebuild cherry-picks: commits that must ride on every rebuilt master but
# cannot live on a feat/* branch (their diff context spans several feature
# branches, so a main-based feat branch can't carry them; see FORK.md). Each is
# re-applied after the rebuild, never merged into. Skip when the rebuilt tree
# already reflects the ref's content (e.g. the change was folded into a carried
# branch) so the set degrades gracefully.
echo "==> Post-rebuild cherry-picks"
git fetch origin --quiet
POST_REBUILD_CHERRY_PICKS=(
  fix/settings-merge-fix
)
for ref in "${POST_REBUILD_CHERRY_PICKS[@]}"; do
  touched=$(git show "$ref" --format= --name-only | sed '/^$/d' | tr '\n' ' ')
  if git diff --quiet master "$ref" -- $touched; then
    echo "  $ref: already reflected in master; skipping"
  else
    if ! git cherry-pick "$ref"; then
      echo >&2
      echo "sync-upstream: post-rebuild cherry-pick of $ref hit a conflict." >&2
      echo "    Resolve it, then: git cherry-pick --continue" >&2
      exit 1
    fi
    echo "  $ref: applied $(git rev-parse --short "$ref")"
  fi
done

# Carried features can change the npm lock too (e.g. Markdown's dependency).
if ! git diff --quiet nix HEAD -- package-lock.json pnpm-workspace.yaml; then
  refresh_pnpm_lock
fi

echo "==> Frozen pnpm install (use a clean worktree, not an existing npm install)"
pnpm install --frozen-lockfile

echo "==> Build SDK"
pnpm run build:sdk

echo "==> SDK Node smoke tests and shared-store patch guard"
pnpm --filter @fluux/sdk run test:node
node --test scripts/prepare-xmpp-sasl-patch.test.mjs

echo "==> Tests"
pnpm test

echo "==> Typecheck"
pnpm run typecheck

git checkout --quiet "$STARTING_BRANCH"

cat <<'EOF'

==> Tests passed. Before shipping, verify the web bundle with `nix build .#fluux`
    on rebuilt master and refresh the pnpmDeps hash if needed (see FORK.md).

    git push --force-with-lease origin main nix master
    for b in $(git for-each-ref --format='%(refname:short)' \
      --exclude=refs/heads/feat/notification-audio-release 'refs/heads/feat/*'); do
      git push --force-with-lease origin "$b"
    done

    cd ~/nix && nix flake update fluux
    git commit -am 'fluux: bump' && git push origin master
    make naboo-deploy
EOF

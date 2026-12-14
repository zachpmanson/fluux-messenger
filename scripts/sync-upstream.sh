#!/usr/bin/env bash
# Compose trees without checking out, rebasing, resetting or pushing any branch.
# Refresh origin first. Local topic branches and rerere are deliberately irrelevant.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
mode=${1:---check}
usage() { echo 'usage: scripts/sync-upstream.sh [--check|--tree|--preview|--rebuild|--upstream]' >&2; exit 2; }
(( $# <= 1 )) || usage
case $mode in --check|--tree|--preview|--rebuild|--upstream) ;; *) usage ;; esac
fail() { echo "fork replay: $*" >&2; exit 1; }

# Snapshot each explicitly named remote tip once. A topic's base is pinned so
# extending its parent doesn't silently change what the child contributes.
resolve() {
  git rev-parse --verify --quiet "refs/remotes/origin/$1^{commit}" || fail "missing origin/$1"
}
declare -A tips bases
declare -a order=()
tips[main]=$(resolve main)
while read -r name parent base extra || [[ -n $name ]]; do
  [[ -z $name || $name == '#'* ]] && continue
  [[ $name =~ ^(nix|(feat|fix|stack)/[a-z0-9-]+)$ && $parent =~ ^[a-z0-9/-]+$ &&
     $base =~ ^[0-9a-f]{40}$ && -z $extra ]] || fail "malformed row: $name"
  [[ ! -v tips[$name] ]] || fail "duplicate topic: $name"
  [[ -v tips[$parent] ]] || fail "$name needs $parent earlier in fork-stack"
  tip=$(resolve "$name")
  git merge-base --is-ancestor "$base" "${tips[$parent]}" || fail "$name: base not carried by $parent"
  git merge-base --is-ancestor "$base" "$tip" || fail "$name: base not in topic history"
  [[ $base != "$tip" ]] || fail "$name: empty topic"
  order+=("$name")
  tips[$name]=$tip
  bases[$name]=$base
done < scripts/fork-stack
[[ ${order[0]:-} == nix ]] || fail 'nix must be first'

compose() {
  local tree name result
  tree=$(git rev-parse "$1^{tree}")
  for name in "${order[@]}"; do
    # Only the named base..tip delta, never the topic's entire ancestry.
    if ! result=$(git merge-tree --write-tree --name-only --no-messages \
      --merge-base="${bases[$name]}" "$tree" "${tips[$name]}^{tree}"); then
      printf '%s\n' "$result" >&2
      fail "conflict applying $name; no branches moved"
    fi
    tree=$result
  done
  printf '%s\n' "$tree"
}

candidate=$(compose "${tips[main]}")
if [[ $mode == --tree ]]; then echo "$candidate"; exit 0; fi
master=$(resolve master)
echo "Replayed ${#order[@]} topics on ${tips[main]}: $candidate"
if [[ $mode == --preview ]]; then
  git diff --stat "$master" "$candidate"
  exit 0
fi
if [[ $candidate != "$(git rev-parse "$master^{tree}")" ]]; then
  git diff --stat "$master" "$candidate" >&2
  fail 'tree differs from origin/master; repair the inventory before syncing'
fi
echo "Exact tree match: origin/master $master"
case $mode in
  --check) exit 0 ;;
  --upstream)
    # Read-only upstream preview, gated on first reproducing the current fork.
    git fetch --no-tags upstream refs/heads/main:refs/remotes/upstream/main
    next=$(git rev-parse --verify 'refs/remotes/upstream/main^{commit}')
    git merge-base --is-ancestor "${tips[main]}" "$next" || fail 'upstream is not a fast-forward'
    next_tree=$(compose "$next")
    echo "Upstream preview on $next: $next_tree (not published)"
    git diff --stat "$candidate" "$next_tree"
    exit 0 ;;
esac

# --rebuild additionally runs the application gates against the exact tree.
[[ $(git rev-parse 'HEAD^{tree}') == "$candidate" && -z $(git status --porcelain) ]] ||
  fail 'run --rebuild in a clean checkout of the reproduced tree'
[[ ! -v ESBUILD_BINARY_PATH ]] || fail 'unset ESBUILD_BINARY_PATH before installing'
expected=$(node -p 'require("./package.json").packageManager')
[[ pnpm@$(pnpm --version) == "$expected" ]] || fail "enter nix develop for $expected"
pnpm install --frozen-lockfile
pnpm run build:sdk
pnpm --filter @fluux/sdk run test:node
node --test scripts/prepare-xmpp-sasl-patch.test.mjs
pnpm test
pnpm run typecheck

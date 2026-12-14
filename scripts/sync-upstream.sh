#!/usr/bin/env bash
# Compose trees without checking out, rebasing, resetting or pushing any branch.
# Refresh origin first. Local topic branches and rerere are deliberately irrelevant.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
fail() { echo "fork replay: $*" >&2; exit 1; }

# Install a reviewed copy, not a symlink into the invoking worktree. The shared
# checkout can be on an old branch with no scripts or manifest at push time.
install_hook() {
  local hooks target tmp
  if git config --get core.hooksPath >/dev/null; then fail 'custom core.hooksPath: review manually'; fi
  hooks=$(git rev-parse --path-format=absolute --git-path hooks)
  target=$hooks/pre-push
  mkdir -p "$hooks"
  if [[ -e $target || -L $target ]]; then
    [[ ! -L $target && -f $target && -x $target ]] && cmp -s "$0" "$target" && return 0
    fail 'existing pre-push hook differs; review it instead of overwriting it'
  fi
  tmp=$(mktemp "$hooks/.fluux-hook.XXXXXXXX")
  trap 'rm -f -- "$tmp"' RETURN
  cp "$0" "$tmp"
  chmod 755 "$tmp"
  ln "$tmp" "$target"
  echo "Installed $target"
}

# Git sends only changed refs. Read the actual destination for every other
# input, then overlay the whole proposed transaction before reading its stack.
# Never execute code from the checkout, the proposed commits or the remote.
declare -A proposed=()
if [[ ${0##*/} == pre-push ]]; then
  [[ $1 == origin ]] || fail 'push only to the configured fork (origin)'
  declare -A updates=() expected=()
  while read -r local_ref new remote_ref old; do
    case $remote_ref in
      refs/heads/main|refs/heads/master|refs/heads/nix|refs/heads/feat/*|refs/heads/stack/*|refs/heads/fix/*) ;;
      *) continue ;;
    esac
    name=${remote_ref#refs/heads/}
    [[ $name =~ ^[a-z0-9/-]+$ ]] || fail 'unsupported fork branch name'
    updates[$name]=$new
    expected[$name]=$old
  done
  (( ${#updates[@]} )) || exit 0
  heads=$(timeout 30 git ls-remote --heads -- "$2") || fail 'could not read destination heads'
  while read -r oid ref; do
    name=${ref#refs/heads/}
    [[ $name =~ ^[a-z0-9/-]+$ ]] || continue
    proposed[$name]=$oid
  done <<< "$heads"
  zero=0000000000000000000000000000000000000000
  for name in "${!updates[@]}"; do
    old=${expected[$name]}
    new=${updates[$name]}
    [[ ${proposed[$name]:-$zero} == "$old" ]] || fail "$name moved; fetch and retry"
    [[ $new != "$zero" ]] || fail "refusing to delete $name"
    [[ $old == "$zero" ]] || git merge-base --is-ancestor "$old" "$new" || fail "$name is not a fast-forward; fetch and review"
    if [[ $name == main ]]; then
      [[ $new == "$(git rev-parse --verify refs/remotes/upstream/main)" ]] || fail 'main must mirror upstream/main'
    fi
    proposed[$name]=$new
  done
  mode=push
  manifest=$(git cat-file blob "${proposed[master]:?missing destination master}:scripts/fork-stack") || fail 'missing proposed manifest'
else
  mode=${1:---check}
  usage() { echo 'usage: scripts/sync-upstream.sh [--check|--tree|--preview|--rebuild|--upstream|--install-hook]' >&2; exit 2; }
  (( $# <= 1 )) || usage
  case $mode in
    --install-hook) install_hook; exit 0 ;;
    --check|--tree|--preview|--rebuild|--upstream) ;;
    *) usage ;;
  esac
  manifest=$(<scripts/fork-stack)
fi

# Snapshot each explicitly named remote tip once. A topic's base is pinned so
# extending its parent doesn't silently change what the child contributes.
resolve() {
  if [[ $mode == push ]]; then
    [[ -n ${proposed[$1]:-} ]] || fail "missing proposed $1"
    git rev-parse --verify --quiet "${proposed[$1]}^{commit}" || fail "fetch origin before pushing: missing $1 object"
  else
    git rev-parse --verify --quiet "refs/remotes/origin/$1^{commit}" || fail "missing origin/$1"
  fi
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
done <<< "$manifest"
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
  if [[ $mode == push ]]; then fail 'tree differs from proposed master; push matching carried refs and master together with --atomic'; fi
  fail 'tree differs from origin/master; repair the inventory before syncing'
fi
if [[ $mode == push ]]; then echo "Exact tree match: proposed master $master"; exit 0; fi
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
# The OMEMO plugin consumes the library's compiled declarations during typecheck.
pnpm --filter @fluux/omemo run build
pnpm --filter @fluux/sdk run test:node
node --test scripts/prepare-xmpp-sasl-patch.test.mjs
pnpm test
pnpm run typecheck

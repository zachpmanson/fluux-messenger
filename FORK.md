# Maintaining the Fluux fork

`origin` is [Zach's fork](https://github.com/zachpmanson/fluux-messenger), serving
chat.zachmanson.com. `upstream` is ProcessOne (read only). The goal is to carry
as little as possible. Keep independently useful changes suitable for upstream;
never submit or push upstream as part of a rebuild.

## Reproduce the fork first

Use a clean, full checkout of the fork's `master`, Bash 5 and Git with
`merge-tree --write-tree --merge-base` support (tested with Git 2.54). In a fresh
clone, no local feature branches or remembered conflict resolutions are needed.

```sh
git fetch --prune origin
./scripts/sync-upstream.sh --check
```

The default is `--check`. It composes the tracked files, modes and symlinks and
requires **exact tree equality** with `origin/master`. It does not check out or
move branches, install packages, contact upstream or deploy. It reads the
working copy of [scripts/fork-stack](scripts/fork-stack) and local
`refs/remotes/origin/*`, so refresh those refs first. A missing topic, bad
base, duplicate, out-of-order dependency, merge conflict or tree mismatch is a
stop, not an invitation to reset `master`. Git writes temporary tree objects.

- `main` is the unmodified upstream mirror, fast-forward only. No fork commits.
- `nix` carries packaging, the inventory, this guide and the sync script.
- `feat/*` contains independent features or a topic layered on a named dependency.
- `stack/*` is the fork-compatible version of a feature whose original standalone
  `feat/*` branch would conflict with other topics. The older refs are preserved
  as upstream candidates, **not** applied a second time. For example, use
  `stack/xmpp-thread-panel-0191`, not the older `feat/xmpp-thread-panel` or
  `stack/xmpp-thread-panel`. The `-0191` inputs integrate with upstream's
  quote API, read positions and layout. Reply to the newest eligible message
  is now upstream behavior; do not replay `stack/reply-to-latest` or its toggle.
- `fix/*` holds explicitly listed integration tests and the composed package lock
  and dependency hash. Old settings fixes, retired notification audio, the empty
  hover branch and personal work branches are not discovered by a glob.
- `master` is the reviewed deploy tree. Naboo pins a specific commit on this
  branch. Publishing source is not permission to switch the host.

## Guard pushes in each clone

Read [AGENTS.md](AGENTS.md). From a reviewed `origin/master` checkout, run
`./scripts/sync-upstream.sh --install-hook`. This installs a standalone copy of
that script as the clone's `pre-push` hook, shared across its linked worktrees.
It is safe to repeat for an identical copy. A different existing hook or custom
`core.hooksPath` needs manual review. When updating, compare the installed copy
with the previously reviewed version before replacing it; never discard another
hook. Git doesn't propagate hooks to new clones.

For pushes to `master`, `main`, `nix`, `feat/*`, `stack/*` or `fix/*`, the hook
reads the destination heads, overlays Git's proposed ref updates and replays the
manifest **from the proposed master commit**. It doesn't run code from those
commits or trust the current checkout or cached `origin/*` refs. Missing objects,
conflicts, deletions, non-fast-forwards and a different resulting tree stop the
push. Fetch the fork and review the inputs if it fails. Scratch pushes such as
`beltino/example` don't change the stack. `bash scripts/test-fork-push.sh` tests
real pushes to a temporary local bare repository.

This is a local check, not a server policy. Git doesn't tell `pre-push` whether
`--atomic` was requested. Use it explicitly, coordinate ref holds and verify
afterward: another writer can still move a ref between inspection and publication.

## Reading and changing the stack

The ordered manifest is the **only** list of inputs. Each row is
`topic  earlier-dependency  full-base-commit`. The base must be in the history of
both the dependency and the topic. Replay applies only the topic's **net change
from that base** to the accumulated tree, using a three-way merge. A later
fast-forward of a parent doesn't silently change a child's starting point.
No existing `master` commit is an input to composition.

Several preferences insert next to each other in `settingsStore.ts`, Appearance
settings and 34 locales. Their integrated branches carry the reviewed ordering.
The thread series similarly separates panel, presentation, permissions and
quotes, toolbar, shared composer, reactions, follow behavior, counts, collapse,
badges, unread state and footer. The opening-window change also touches an SDK
thread fixture. A dependency can be needed for test or patch context, not just
runtime behavior. Don't cherry-pick a dependent branch's entire `main..topic`
range; that would duplicate its ancestors.

1. Verify the current `--check`. Work in an isolated checkout. Start an independent
   topic at `origin/main` or a dependent topic at the appropriate existing tip.
   Record the full starting SHA with `git rev-parse`. Do not branch a carried
   feature from assembled `master`. A scratch branch off `master` is fine for
   development, but extract its changes onto the right base before landing.
2. For an existing topic, fast-forward only that branch. For a new topic, add a
   row after its dependencies on `nix`. Keep new fork tooling on `nix` too.
   If a parent moved, leave existing child bases alone unless deliberately
   rebuilding their deltas. To replace a conflicting topic without rewriting
   history, make a new named integration branch and update the affected rows.
3. Stage proposed refs as remote-tracking refs in a **disposable rehearsal repo**
   (for example `git fetch /path/to/checkout refs/heads/my-change:refs/remotes/origin/feat/example`).
   Use the proposed manifest. `--preview` shows the diffstat against the last
   `origin/master`. `--tree` prints just the tree ID, without needing `master`;
   inspect `git diff origin/master "$(./scripts/sync-upstream.sh --tree)"`.
4. In a clean, disposable worktree branched from the previous `origin/master`,
   materialize the approved tree with `git restore --source="$tree" --staged
   --worktree -- .` from the root. Review the complete staged diff and commit.
   Use this candidate as the rehearsal repo's `origin/master`, rerun `--check`,
   then run `--rebuild` in a clean checkout of the matched tree for the frozen
   install, SDK and OMEMO builds, SDK Node smoke, shared-store guard, tests
   and typecheck.
   `--check` alone is a Git proof, not an application test.
5. After review and publication checks, publish only the intended refs to the
   fork in **one atomic fast-forward push**. No merge commits into `master`, no
   blanket push, no history rewrite. Recheck from freshly fetched refs. Keep the
   Nix deployment gate and any upstream contributions separate.

## Preview a newer upstream

`./scripts/sync-upstream.sh --upstream` first requires an exact current replay.
Only then does it fetch upstream `main` into `refs/remotes/upstream/main`, check
fast-forward ancestry and preview the same deltas on the new base. It does not
advance the mirror, rebase branches, change the working tree or publish. If a
conflict occurs, the failing topic and paths are reported. Resolve on isolated
branches, keeping the original bases available, and repeat the rehearsal with
the proposed mirror. Review upstreamed or obsolete changes explicitly. Run the
application gates before publishing. Never overwrite newer owner or peer work.

`bash scripts/test-fork-stack.sh` exercises the Git-only checks locally with
synthetic refs, including a missing topic, a moved parent, conflicting changes
and an unrepresented `master` edit. It does not use either real remote.

## Dependencies and packaging

Use `nix develop` (Node 24 and pnpm 11.27.0). Leave `ESBUILD_BINARY_PATH` unset:
esbuild's installer can otherwise write through a hardlink into the shared store.
Do not mix npm and pnpm installs. Keep the upstream npm lock, workspace declarations
and scripts intact for npm users. For upstream helpers that invoke npm, use
`npm run test:local`, `npm run test:package --workspace=@fluux/sdk` and
`npm run test:ios-install` from the pnpm-installed checkout.

When upstream dependencies change, explicitly run `pnpm import` on the proposed
`nix` base and again on the composed candidate if a feature changes dependency
inputs (e.g. Markdown). Check the overrides, build allowlist and `react-scan`
transitive pins against `package-lock.json`. Keep the composed-only lock and
any hash delta on `fix/composed-pnpm`, not on the upstream mirror. If a new
importer reuses existing packages, the fetcher hashes can be identical. Keep
`scripts/prepare-xmpp-sasl-patch.mjs` in sync with patch-package targets
(including both emoji-mart bundles): detach hardlinks before postinstall.
The replay script never regenerates locks or commits on your behalf.

For an offline packaging check outside a routine managed deployment, use Naboo's
nixpkgs pin:

```sh
host_nixpkgs=$(jq -r '.nodes[.nodes.root.inputs.nixpkgs].locked |
  "github:\(.owner)/\(.repo)/\(.rev)"' /var/lib/naboo-deploy/nix/flake.lock)
nix build --no-link --no-write-lock-file --override-input nixpkgs "$host_nixpkgs" .#fluux
```

The pnpm fetcher uses format 5, normalizing a SQLite SQL dump rather than raw
store or virtual-store state. For changed dependencies, set `pnpmDeps.hash` to
`""` on a scratch candidate, build `.#fluux.pnpmDeps` with the same options,
record the reported `got:` hash, independently verify with `nix build --rebuild`
and the real hash, then check the composed package. No legacy Node pin or
insecure-package exception is required. The managed gate builds its own exact
candidate; don't duplicate that build for routine releases.

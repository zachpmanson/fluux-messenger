# zachpmanson/fluux-messenger — fork layout

A personal fork of [processone/fluux-messenger](https://github.com/processone/fluux-messenger)
serving **chat.zachmanson.com**, where it replaced a converse.js fork on
2026-08-11.

The goal is to carry as little as possible. Anything that could live upstream
should be sent upstream — every feature ProcessOne merges is one this fork stops
rebasing forever.

## Branches

| Branch | Contents | Rule |
| --- | --- | --- |
| `main` | Mirrors `upstream/main` exactly | Never commit here. Fast-forward only. |
| `nix` | Fork infrastructure that upstream will never take: `flake.nix`, `.envrc`, this file, `scripts/sync-upstream.sh` | Rebased onto `main` |
| `feat/*` | One feature per branch, each a candidate PR to upstream | Rebased onto `main` |
| `master` | **The deploy branch.** `nix` plus whichever `feat/*` branches aren't upstreamed yet | Repo default; what naboo builds |

### Carried feature branch inventory

`sync-upstream.sh` rebuilds `master` from active local `feat/*` branches. Keep this
inventory aligned with those refs; each branch is a separate feature candidate
for upstream. The retired `feat/notification-audio-release` branch is deliberately
excluded; notification sounds use upstream behavior.

| Branch | Feature |
| --- | --- |
| `feat/chatbox-grow` | Composer grows up to 50vh |
| `feat/collapse-option` | Collapse option |
| `feat/css-adjustments` | CSS adjustments |
| `feat/header-presence` | Presence status in the chat header |
| `feat/hover-independent-row-highlight` | Independent row hover highlight |
| `feat/in-chat-reaction-notifications` | Floating bottom-right reaction toasts with a 10-second timeout and an open-chat toggle |
| `feat/markdown` | Markdown tables, links, nested lists and link styling |
| `feat/new-message-modal-height` | New-message modal height |
| `feat/presence-colors` | Presence palette shared with Conversations, preserving raw resource/MUC show for display |
| `feat/reaction-preview-markup` | Reaction preview markup |
| `feat/read-receipts` | Read receipts |
| `feat/rebrand-favicon` | Deployment favicon and title |
| `feat/reply-to-latest` | Opt-in Reply action on the newest message, preserving its XEP-0461 link |
| `feat/scroll-fab-render-guard` | Deduplicate scroll-to-bottom presentation updates before React dispatch, retaining urgent transition promotion |
| `feat/slash-bypass` | Slash-command bypass |
| `feat/square-avatars` | Square avatar option |
| `feat/status-tooltip` | Tooltip for truncated status messages |

`master` is the repository's default branch, and `~/nix` pins `?ref=master`
explicitly.

**`master` is a build product — rebuild it, don't merge into it.** It is
`main` + `nix` + the carried `feat/*` branches, reconstructed by
`sync-upstream.sh` on every sync, so force-pushing it is routine rather than a
recovery. Merging a PR into it via GitHub is what to avoid: rebase-merge rewrites
the commit, after which the branch's own copy is no longer the same SHA, and the
next follow-up PR from that branch shows every commit again and conflicts. (Hit
on 2026-08-11 with the Markdown follow-up, PR #10 — resolved by rebuilding.)

So: reserve pull requests for **upstream**, where they're reviewed by someone
other than you. To land a feature locally, add it to the carried set and rebuild:

```sh
git checkout -B master nix && git cherry-pick main..feat/whatever
git push --force-with-lease origin master
```

Rebase rather than merge. With a handful of commits it keeps the fork's diff
readable as "here is what we changed", which is exactly what handing a feature to
upstream needs. Force-pushing `master` after a rebase is safe: `~/nix`'s
`flake.lock` pins a commit *hash*, so rewriting history never invalidates a
past deploy.

### Patches applied after every rebuild (`fix/*`)

A rare commit cannot live on a `feat/*` branch: its diff context spans several
feature branches (it repairs the *merged* state of files those branches all
edit), so a main-based branch can't carry it — try and it conflicts at its
alphabetical rebuild slot. Such commits live on a dedicated ref and are
re-applied by `sync-upstream.sh` after it assembles master:

- **`fix/settings-merge-fix`** — the merged-settings regression guard. As of the
  2026-11-02 rebuild, the stale settingsStore/AppearanceSettings reorder repair
  has been superseded by compatibility resolutions on the carried branches.
  This ref now carries tests for all fork preferences, including reloads from
  their existing storage keys, alongside upstream reading/banner/archive state.
  Do not replay the old repair over upstream's newer settings APIs.
`sync-upstream.sh` lists them in `POST_REBUILD_CHERRY_PICKS` and cherry-picks
each onto the rebuilt master (skip-if-already-reflected, so folding one into a
carried branch later degrades gracefully). Never merge them in; always the
cherry-pick so the rebuild stays reproducible.

## Carried right now

- **nix packaging** — `flake.nix` exposes `packages.fluux` (the web bundle only;
  the Tauri desktop targets would need rustPlatform + a cargoHash + webkitgtk).
  Not upstreamable.
- **Markdown gaps** — tables, `[label](url)` links, nested lists, behind a
  setting. See PR #5 / issue #2. Upstreamable; offer it to ProcessOne.
- **Square avatars** — Profile picture shape setting (circle/square), incl.
  the MUC-icon (#11), search-dropdown and rooms-list follow-ups. Issue #6.
  Net-new UI; offer it to ProcessOne.
- **Read receipts (XEP-0333/0184)** — issue #3, now built. Net-new SDK work;
  likely wanted upstream.
- **Presence status in the chat header** — issue #4, now built. UI change.
- **Presence colors** — `feat/presence-colors`; normal away is orange and extended
  away is yellow across contacts, rooms, profiles and device indicators. UI-only:
  the SDK's simplified presence status and resource priority rules are unchanged.
- **Slash-command bypass** — issue #1, now built.
- **Rebrand (deployment identity)** — dotgrid favicon on a white circular backing
  (`icon-variants/favicon-source.svg`), `<title>Chat</title>`, and the default round,
  filled chat mark across login, PWA and native icons. Stays in this fork for
  chat.zachmanson.com.
- **Composer 50vh grow** — issue #18, now built. Likes a PR feature.
- **Status-message tooltip** — issue #19, now built. Native tooltip on the
  truncated roster status line. Likely wanted upstream.
- **Floating reaction toasts** — `feat/in-chat-reaction-notifications`; replaces
  above-composer reaction notices with clickable bottom-right toasts that close
  after 10 seconds, including for reactions to the latest message. The existing
  preference controls toasts in the open chat without affecting other chats.
- **Link underline in messages** — issue #17, now built. Folded into the
  Markdown branch (`feat/markdown`), which owns the message-body CSS block.

## Syncing

```sh
./scripts/sync-upstream.sh          # fetch, rebase nix + feat/*, run the suite
```

Then, when it's clean:

```sh
cd ~/nix
nix flake update fluux              # re-pin flake.lock to the new master
git commit -am 'fluux: bump' && git push origin master
make naboo-deploy
```

`git config rerere.enabled true` is worth setting in this checkout — the same
conflict in `messageStyles.tsx` recurs on every rebase, and rerere replays your
resolution after the first time. `sync-upstream.sh` sets it for you. Use
`./scripts/sync-upstream.sh --rebuild` after completing an interrupted rebase
or when restacking changes without a new upstream commit.

### Fork dependency tooling

The fork uses pnpm 11.27.0 with Node 24 (`nix develop`, or `corepack pnpm`
with Node 24). Keep the upstream npm lock, workspace declarations and scripts
so upstream CI and release tooling can still use npm. pnpm installs a hoisted
tree for those existing scripts and transitive imports. Use a clean worktree
when switching package managers.
Leave `ESBUILD_BINARY_PATH` unset: with an override, esbuild’s installer can
write through a hardlink into the shared store. For upstream tooling that
invokes npm internally, use `npm run test:local`,
`npm run test:package --workspace=@fluux/sdk`, and `npm run test:ios-install`
from the pnpm-installed checkout.

```sh
pnpm install --frozen-lockfile
pnpm run build:sdk
pnpm run typecheck
pnpm test
nix build --no-link .#fluux
```

`sync-upstream.sh` imports the npm lock on `nix` after upstream dependency
changes and again on the assembled `master` if carried changes alter the inputs
(e.g. Markdown). For a manual rebuild, do the same with `pnpm import` and commit
the resulting `pnpm-lock.yaml`. Keep the pnpm overrides and script allowlist in
`pnpm-workspace.yaml` aligned with the npm manifest; check the explicit
`react-scan` transitive pins against `package-lock.json` (`pnpm import` can
otherwise resolve `latest` away from npm's versions).

Naboo makes this flake follow its own nixpkgs. The standalone lock was aligned
with that pin for pnpm 11.27.0 and fetcher format 5. The fetcher archives the
normalized SQLite SQL dump, not pnpm's raw database or virtual store;
`pnpmConfigHook` reconstructs the database and installs offline. No legacy
fetch Node pin or insecure-package exception is needed.

Check the offline web package on the composed tree with Naboo's exact pin:

```sh
host_nixpkgs=$(jq -r '.nodes[.nodes.root.inputs.nixpkgs].locked |
  "github:\(.owner)/\(.repo)/\(.rev)"' /var/lib/naboo-deploy/nix/flake.lock)
nix build --no-link --no-write-lock-file --override-input nixpkgs "$host_nixpkgs" .#fluux
```

If the fetched dependencies changed, set `pnpmDeps.hash` in `flake.nix` to `""`,
build `.#fluux.pnpmDeps` with the same options, and use the reported `got:` hash.
Independently verify the archive (`nix build --rebuild` with the real hash and
`-L` so the fresh fetch is visible), then build `.#fluux` with the real hash.
Carry the hash on `nix` when the base and composed trees use the same dependency
store. If a feature changes that store, record its hash alongside the generated
lock on the composed tree and repeat this check on the next rebuild; do not add
feature dependencies to `nix` just to obtain the composed hash.

### Conflict-prone spots

- `apps/fluux/src/utils/messageStyles.tsx` — the Markdown work lives here and
  upstream actively develops it.
- `apps/fluux/src/i18n/locales/*.json` — 34 files. Custom keys sit adjacent to
  where upstream adds its own settings keys, so expect line-adjacency conflicts.
  If the Markdown PR isn't taken upstream, move those keys to the end of the
  settings block to reduce the churn.

### Resync pitfalls (hit 2026-08-20)

Lessons from a fresh-features pass on master that caught more than expected:

1. **The default sync exits early when upstream hasn't moved.** Use
   `--rebuild` if the carried set changed or if a previous attempt moved `main`
   before stopping at a conflict.
2. **New features don't restack atomically onto fresh master.** Rebuilding
   master by cherry-picking each `feat/*` individually re-conflicts on
   `messageStyles.tsx` and the locale files *whenever the feature set changed*
   — rerere only replays the old, known merge triads. Expect manual resolution.
3. **Never `git add -u` an unresolved conflicted file.** Blindly staging
   produced a master *with `<<<<<<<` markers baked into the tree* (silently
   broken software). Resolve the hunks by hand; a marker'd master is worse than
   a conflicted one.
4. **Work in throwaway worktrees.** The shared checkout may be another agent's
   working tree; move branch refs and stage cherry-picks from a worktree, never
   there.
5. **Verify `pnpmDeps.hash` with the lock that will ship** — test the rebuilt
   master, not just the `nix` branch (see the hash refresh above).
6. **Fetch before `--force-with-lease` and don't clobber the owner's push.**
   If the remote master moved mid-task, rebase onto it rather than force over
   it — the owner may have made an intentional direct commit.
7. **A canonical rebuild changes history, not necessarily content.** Confirm a
   clean rebuild with `git diff <deployed> <rebuild>` (empty = safe force-push;
   the deploy is then a no-op, `'fluux' already at latest`).
8. **Every master-only change must also sit on a carried branch**, or the next
   rebuild silently drops it. (`feat/new-message-modal-height` survived because
   it was a carried branch.)

# Fluux fork rules

**Never land a change only on `master`.** Read [FORK.md](FORK.md) before editing.
Work on Zach's `origin` fork. Upstream is read-only; `main` is its unmodified
mirror. A source push is not deployment approval.

1. Fetch `origin` and use a clean worktree at `origin/master`, not a stale local
   branch. Run `./scripts/sync-upstream.sh --check` first. Review the script and
   run `./scripts/sync-upstream.sh --install-hook` once per clone. Stop on a
   mismatch, an existing different hook or a custom hooks path. Never bypass it.
2. Use [scripts/fork-stack](scripts/fork-stack), not a glob. Extend the listed
   `feat/`, `stack/` or `fix/` topic. For a new topic, start at `origin/main` or
   a named dependency, then record its name, dependency and exact starting SHA
   in the manifest on `nix`. Fork tooling and these instructions live on `nix`.
   Topic branches may lack this file; the rules still apply.
3. Rehearse the proposed refs and require their replay to match the candidate
   tree exactly. Test the composed result. Publish the changed inputs and
   `master` together with explicit refspecs in one `git push --atomic origin`.
   Fast-forward only. Refresh `origin` and run `--check` again after publication.
   Don't edit the mirror, reset other worktrees or force a push to fix drift.

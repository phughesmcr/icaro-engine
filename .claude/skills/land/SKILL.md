---
name: land
description: Merge open PRs into dev and clean up afterwards. Use when the user says "merge", "merge all", "merge #n", "land", or asks what is waiting to be merged. Covers CI and conflict checks, docs that the PR left stale, merge order, gh pr merge --merge, updating local dev, and removing merged branches, worktrees and finished sessions.
argument-hint: "[PR numbers | all | status]"
---

# Land PRs into `dev`

Arguments: $ARGUMENTS (PR numbers, `all`, or `status` to report without
merging). With no argument, report what is waiting and ask.

Merge only what the user named in chat, or everything open if they said "all".
Never squash, rebase, force-push or enable auto-merge, and never merge into or
from `main`.

## 1. What is waiting

```bash
gh pr list --base dev --state open --json number,title,headRefName,isDraft,mergeable,mergeStateStatus,statusCheckRollup
```

For each PR, note: draft, CI (`gh pr checks <n>`), mergeable, and any order the
body states ("merge after #n"). Skip drafts unless named. For `status`, report
this table with the order you'd merge in, then stop.

## 2. Before each merge

- **CI.** Merge only on green. Read `gh pr checks <n>` once; don't poll. A PR
  whose checks are still running waits for the next `/land`: list it. If a
  check failed, skip the PR and say which.
- **Conflicts.** Find the session that owns the branch (`list_sessions`, by
  branch or PR). If it is live, message it to merge `origin/dev` in, run
  `deno task ci` and push, and move on to the next PR. Otherwise do it yourself
  in that branch's worktree (or a new one): `git merge origin/dev`, resolve
  (status-doc notes: keep both sides), `deno task ci`, push. It lands once its
  new CI run passes.
- **Docs.** The PR should update the docs it makes stale (AGENTS.md, Git
  workflow). Read its diff, then `rg` the docs for the cvars, commands, files
  and features it changed (`docs/`, `README.md`, `AGENTS.md`, `server/`
  READMEs). If a statement is now wrong or a status line lacks the PR, commit
  the fix to the PR's branch and push; it lands once CI passes again. Keep the
  doc's existing style (**Done (#n)** notes).

## 3. Merge

```bash
gh pr merge <n> --merge
```

One at a time, in dependency order; docs-only and repo-wide PRs (renames,
tooling) last. After each, re-check the next PR's `mergeable`, since `dev` has
moved.

## 4. Clean up

Run `git fetch --prune origin` first. Remove only what is merged into
`origin/dev` and has no live session or uncommitted work. List anything else
and leave it.

- **Remote branches:** GitHub deletes a PR's branch when it merges (the repo's
  "Automatically delete head branches" setting), and the fetch above prunes
  it. If one is still there, `git push origin --delete <b>`. Other remote
  branches merged into `origin/dev`
  (`git branch -r --merged origin/dev`, minus `dev` and `main`): list them and
  delete only on the user's yes.
- **Worktrees:** for each in `git worktree list`, if its branch is merged, its
  `git status --porcelain` is empty, and no live session uses it:
  `git worktree remove <path>`, then `git branch -d <branch>`. Never `--force`.
  Unmerged worktree commits, uncommitted changes and stashes: report them.
- **Local branches** merged into `origin/dev` with no worktree:
  `git branch -d <b>`.
- **Sessions** whose PR you merged and that are idle (not working, not waiting
  for the user): archive them. A session still working: leave it and say so.
- **Local `dev`:** if the main checkout is on `dev` and clean,
  `git merge --ff-only origin/dev` there; if `dev` isn't checked out anywhere,
  `git fetch origin dev:dev`. Otherwise say how far behind it is.

If a command is blocked by bash-guard, don't work around it: give the user the
command to run.

## 5. Report

Merged (with links), skipped and why, PRs still open, what was cleaned up, what
was left and why, and where local `dev` is.

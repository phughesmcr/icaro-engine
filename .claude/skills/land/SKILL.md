---
name: land
description: Merge open PRs into dev and clean up afterwards. Use when the user says "merge", "merge all", "merge #n", "land", or asks what is waiting to be merged. Covers queuing PRs with gh pr merge --merge --auto, merge order, conflicts, and removing merged worktrees and branches.
argument-hint: "[PR numbers | all | status]"
---

# Land PRs into `dev`

Arguments: $ARGUMENTS (PR numbers, `all`, or `status` to report without
merging). With no argument, report what is waiting and ask.

Merge only what the user named in chat, everything open if they said "all", or
what a standing approval from the user in chat covers. Under a standing
approval, a PR needs a passing review of its current head commit first.
Never squash, rebase or force-push, and never merge into or from `main`.

## 1. What is waiting

```bash
gh pr list --base dev --state open --json number,title,headRefName,headRefOid,isDraft,mergeable,body
```

Skip drafts unless named. Note any order a body states ("merge after #n"). For
`status`, report the list in merge order and stop.

## 2. Queue them

```bash
gh pr merge <n> --merge --auto --match-head-commit <sha>
```

`<sha>` is the commit that was reviewed, or the `headRefOid` listed in step 1 if
the user named the PR. If the head has moved since the review, have the new
commits reviewed first.

GitHub merges each PR once `dev`'s required checks pass, or at once if they
already have; a failing PR stays open. Don't read or poll CI yourself. Queue in
dependency order; a PR that must follow another waits until that one is in
`dev`, so list it instead.

A PR that conflicts with `dev` can't merge. If a live session owns its branch
(`list_sessions`, by branch or PR), message it to merge `origin/dev` in, run
`deno task ci` and push. Otherwise do it yourself in the branch's worktree, or
in the main checkout (a new worktree only if that is busy): `git merge
origin/dev`, resolve, `deno task ci`, push.

## 3. Clean up

`git fetch --prune origin`, then remove only what is merged into `origin/dev`:

- **Worktrees** whose branch is merged and whose `git status --porcelain` is
  empty: `git worktree remove <path>`, then `git branch -d <branch>`. Never
  `--force`; report any with unmerged commits or changes.
- **Local branches** merged with no worktree: `git branch -d <b>`.
- **Local `dev`**: if the main checkout is on a clean `dev`,
  `git merge --ff-only origin/dev`.

PRs queued in this run merge after it ends; the next run cleans up after them.
If bash-guard blocks a command, give the user the command to run.

## 4. Report

Queued (with links), skipped and why, what was cleaned up, and what was left.

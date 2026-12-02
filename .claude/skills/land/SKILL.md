---
name: land
description: Merge open PRs into dev and clean up afterwards. Use when the user says "merge", "merge all", "merge #n", "land", or asks what is waiting to be merged. Covers CI and conflict checks, docs that the PR left stale, merge order, folding docs/changes notes into status sections, gh pr merge --merge (or --auto while CI runs), updating local dev, and removing merged branches, worktrees and finished sessions.
argument-hint: "[PR numbers | all | status]"
---

# Land PRs into `dev`

Arguments: $ARGUMENTS (PR numbers, `all`, or `status` to report without
merging). With no argument, report what is waiting and ask.

Merge only what the user named in chat, or everything open if they said "all".
Never squash, rebase or force-push, never enable auto-merge on a PR the user
didn't name, and never merge into or from `main`.

## 1. What is waiting

```bash
gh pr list --base dev --state open --json number,title,headRefName,isDraft,mergeable,mergeStateStatus,statusCheckRollup
```

For each PR, note: draft, CI (`gh pr checks <n>`), mergeable, and any order the
body states ("merge after #n"). Skip drafts unless named. For `status`, report
this table with the order you'd merge in, then stop.

## 2. Before each merge

- **CI.** Read `gh pr checks <n>` once; don't poll. Green: merge it now.
  Still running: enable auto-merge (section 3), and GitHub queues it when
  `dev`'s required checks (`check`, `scope`, `browser-smoke`,
  `container-image`) pass. A stale branch needs no `gh pr update-branch`:
  the merge queue reruns the checks on the PR merged with `dev`. A check
  failed: skip the PR and say which.
- **Conflicts.** Find the session that owns the branch (`list_sessions`, by
  branch or PR). If it is live, message it to merge `origin/dev` in, run
  `deno task ci` and push, and move on to the next PR. Otherwise do it yourself
  in that branch's worktree (or a new one): `git merge origin/dev`, resolve
  (status-doc notes: keep both sides), `deno task ci`, push, then enable
  auto-merge on it.
- **Docs.** The PR should fix the statements it makes wrong, and leave a note
  in `docs/changes/<branch>.md` for status sections rather than editing them
  (AGENTS.md, Git workflow). Read its diff, then `rg` the docs for the cvars,
  commands, files and features it changed (`docs/`, `README.md`, `AGENTS.md`,
  `server/` READMEs). If a statement is now wrong, or a status section needs a
  note the PR lacks, commit the fix to the PR's branch and push before merging
  or enabling auto-merge. PRs opened before change notes existed edit status
  sections directly; merge those as they are.

## 3. Merge

```bash
gh pr merge <n> --merge          # CI passed: joins dev's merge queue
gh pr merge <n> --merge --auto   # CI still running: joins once it passes
```

The queue reruns the required checks on `dev` plus the PRs ahead of it and
merges in queue order. A PR whose queue run fails is dropped from the queue
with a comment; fix it and enqueue it again.

One at a time, in dependency order; docs-only and repo-wide PRs (renames,
tooling) last. After each, re-check the next PR's `mergeable`, since `dev` has
moved. The queue keeps the order PRs join it, but auto-merge joins a PR when
its own CI passes, so: enable it on a PR that must follow another
("merge after #n") only once #n is in `dev`; until then, list it.

A PR with auto-merge on, or still in the queue, merges after this run ends. A
later `/land` (or `status`) shows it merged, and cleans up after it.

## 4. Fold change notes

After merging, `git fetch origin` and list the notes in `dev`:
`git ls-tree -r --name-only origin/dev docs/changes/` (all but `README.md`).
They include notes from PRs that auto-merged since the last run. If there are
none, skip this section.

- If a fold PR is already open (branch `agent/fold-change-notes-*`), add to it;
  otherwise branch `agent/fold-change-notes-<date>` from `origin/dev` (in a
  worktree if the main checkout is busy).
- For each note: its path minus `docs/changes/` and `.md` is the branch; find
  the PR with `gh pr list --state merged --head <branch> --json number,url`.
  Write each bullet into the section it names, in that doc's style, with the
  PR number (**Done (#n)**), then `git rm` the note. If a section has been
  rewritten since and the note no longer fits, fold what still applies and say
  so in the PR body.
- `deno fmt`, `deno task ci`, then a docs-only PR (`--base dev`) listing the
  notes folded and their PRs, and `gh pr merge <n> --merge --auto` on it: the
  user's request to land covers this PR. Docs-only PRs skip the runtime checks,
  so it merges once `check` passes.

## 5. Clean up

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

## 6. Report

Merged (with links), auto-merge enabled (with links), skipped and why, PRs
still open, the fold PR and the notes it folds, what was cleaned up, what was
left and why, and where local `dev` is.

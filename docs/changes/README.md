# Change notes

A PR doesn't edit the status sections of the docs. It adds a note here, and the
`land` skill folds the notes into those sections after the PRs merge. Parallel
PRs then don't conflict over the same status lines.

## What counts as a status section

The part of a doc that records what has been done, usually with **Done (#n)**
notes or PR numbers:

- the status section of `audit/README.md`, and the "addressed" notes in the
  `audit/` track files
- a doc's status line or `## Status` section (`architecture-plan.md`,
  `design/browser-hosted-rooms.md`, `mobile-roadmap.md`, `design/agent-interface.md`,
  `librequake-content.md`, `archive/style-cleanup-plan.md`)
- the done-lists of the snapshots (`archive/port-review.md`, `archive/rerelease-gaps.md`)
- what a `README.md` index line says has been built or checked

Everything else that a change makes wrong (how a command, cvar, file or feature
works, in AGENTS.md, a README or a design doc) is still fixed in the PR itself.

## Writing a note

One file per branch, at `docs/changes/<branch>.md` (so `agent/fog-fix` writes
`docs/changes/agent/fog-fix.md`). One bullet per status section, naming the doc
and the section, then the text as it should read there, without the PR number:

```markdown
- `audit/README.md`, Status: fog from worldspawn now matches Ironwail's
  `Fog_ParseWorldspawn`, including the alpha field.
- `archive/port-review.md`, Rendering: the worldspawn fog finding is done.
```

## Folding

`land` folds the notes in `dev` once their PRs have merged. It looks up each
PR's number from the note's path, edits the sections in the doc's existing style
with the number (**Done (#n)**), deletes the notes, and opens one docs-only PR
with auto-merge on. Only `land` folds, so fold PRs don't conflict.

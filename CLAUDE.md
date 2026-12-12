# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Claude Code notes

- Set `NO_COLOR=1` on `deno` commands whose output you parse.
- Use unique names in `$TMPDIR` (other sessions share it).
- `sed` on macOS is BSD sed, and several sessions have failed with `invalid command code`, `undefined label` or a rejected `-i`. To edit a file, use the `Edit` tool. For a bulk in-place rewrite use `gsed -i` (GNU; plain `sed -i` needs a backup-suffix argument, `sed -i ''`, and BSD sed also rejects `\n`, `\+`, `\|` and `--version`). To print a range use `sed -n '10,40p' file` or the `Read` tool with `offset`/`limit`. Use another delimiter (`s|a/b|c|`) when the pattern holds `/`. For anything multi-line, use `rg`, `jq` or `uv run python`; `awk` and `date` are BSD too (`gawk`, `gdate`).
- Inside a worktree, use `Read`, `Edit`, `Write`, `Grep`, and simple single-command `Bash` calls — avoid Bash heredocs or `git -C` loops that trip worktree isolation checks.
- Do not add hooks, CI gates, allowlists/denylists, security headers, wrapper scripts, or new agent/skill files unless explicitly asked.
- If a tool call is blocked by a permission classifier, `no verdict`, or site permissions, stop retrying that tool immediately and report the block once.
- Use the `quake-c-reference` skill when a change to ported engine code needs its reference C source (id's Quake, QuakeSpasm or Ironwail).

### Context

Sessions share a fixed context window, and a session that reads too much compacts before it has done any work.

- Keep each command's output under about 8 KB: `rg -n` with `-m` or a path filter, `sed -n` ranges, `head`. Don't `cat` a large source file; find what you need in it with `rg -n "^export"` or a symbol name first, then read only that range.
- When a command's output is too large and is saved to a `tool-results/` file, search that file with `rg`; don't read it in full.
- Search many documents rather than reading them all: for PR bodies, pipe `gh pr list --state merged --json number,body` through `jq` and `rg` for the terms you need.
- A brief for a session that has to gather evidence from many files or PRs should name a cheaper route: a subagent that reads the sources and returns a summary (the brief counts as the user's request for one), or a summary the coordinating session writes to the shared notes folder first.

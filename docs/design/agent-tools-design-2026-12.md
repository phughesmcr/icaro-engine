# Phase 8: agent and MCP interfaces for engine development

Built; status and open work: [agent](../wiki/agent.md). Full text with history: `git show fe7b366:docs/design/agent-tools-design-2026-12.md`.

This is about the tools an agent uses to **build** Icaro: to inspect, drive and
verify it. `agent-interface.md` is about agents **playing** it, and its
fair-play rule (no truth tiers on a remote server) stands.

The tools and how to use them: `tools/dev/README.md` and the headers of
`src/app/dev/`. The step numbers (8.x) are those of Phase 8 in
`../archive/architecture-phases-2026-12.md`.

## Security rules

The write tools (edict writes, `view`, `eval`) are for the developer's own
machine.

1. No dev tool is a console command, cvar, QuakeC builtin or protocol message.
   So `stuffcmd`, CSQC `localcmd`, binds, configs and `icaro.cmd` can't reach
   one.
2. Nothing reachable from `main.js` or `server/game_server.ts` imports
   `src/app/dev/`. It is not on `window.icaro` or WebMCP, and not in the client
   build or the desktop app. A test walks the import graph.
3. No URL parameter loads or enables a dev tool.
4. A write (checked in one place, `src/app/dev/guard.ts`) refuses unless this
   process runs the server (`sv.active`) and every client is the loopback one,
   so a browser-hosted room with guests refuses.
5. Transport is the child's pipes (and stdio for MCP). Nothing listens on the
   network except the Vite dev server on `127.0.0.1` and the netplay harness's
   own room, a WebSocket listener on `127.0.0.1` that lasts one run
   (`tools/netplay/`, Phase 9 decision 2); the browser backend refuses a
   non-loopback `ICARO_URL`.
6. The browser backend uses its own fresh Playwright profile, never the user's
   browser.
7. A script is code with the runner's permissions: it is run from a local path
   only. Screenshots of registered content go to gitignored folders and are
   never committed.

The existing page globals are not part of this. They are a convenience for
devtools and scripts already running in the page, and neither a URL parameter
nor a server can use them. See decision 6.

## Decisions, 2026-12-03

The maintainer decided:

1. Multiplayer moves to Phase 9. Its first step is the multi-client harness.
2. The MCP server comes last (8.11).
3. `vision.md` was re-examined and deleted in the 2026-12-12 structure review (`docs/design/structure-review-2026-12.md`).
4. Steps 8.1 to 8.7 are approved. 8.8 to 8.11 are decided after a few steps have
   used them.
5. Work starts now, without waiting for Phase 7's last steps, with one session
   per step and steps that share no files run side by side.
6. The page globals stay in production builds: `perf` reads them there, and
   gating them protects nothing today.
7. Sessions learn the tools from a few lines in `AGENTS.md` (8.1) and an update
   to the `icaro-browser-check` skill (8.2). A `.mcp.json` comes with 8.11.
8. No baseline images are committed: compare against a commit.
9. The reference lookup reads pinned clones on demand. No name index is
   committed.
10. The unbuilt items of `agent-interface.md` are folded into the plan.

MCP over HTTP is for the play server (`agent_mcp.ts`) only. The dev server stays
on stdio (security rule 5).

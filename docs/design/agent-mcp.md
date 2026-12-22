# Agent MCP: one server for any client

The design for the agent API's MCP server, agreed on 21 December 2026 after an
audit of `agent-mcp` and `dev-mcp`. The project is pre-release, so nothing here
keeps compatibility with today's tools. The PR that finishes the redesign deletes
this file, after moving what is still open to [agent](../wiki/agent.md).

## Goals

- **One MCP server, `agent-mcp`**, whose `dev` profile has the tools for
  building the engine.
- **Any MCP client.** A feature that only some clients support always has a
  plain-tool fallback. Everything the model needs is in a result's text.
- **A few well-made tools plus `exec`** (code mode), held to the
  [good-mcp-server](https://github.com/glassray/good-mcp-server) rules.
- **Long actions** stay bounded calls. They become Tasks for clients that
  support them, and Events report what happens while they run.

## Process model

- **One child process per session, in every profile.** `sv`, `cl` and `qcvm`
  are module globals and `headlessInit` runs once, so two games can't share a
  process.
- **The MCP process runs no engine code and no model-written code.** It holds
  the sessions, their queues and the tool list.
- **Each child runs the session's game.** It holds the seeded start, the state
  hash and the fair-play check, so every tool and `exec` goes through the same
  check.
- **Content is chosen per session**, in `open`, not by process arguments.
- **Game state lives outside the `McpServer` instance.** Loopback HTTP can come
  later without a redesign.
- **The transport is stdio only.** Loopback HTTP would reach no client that
  stdio misses, and it would need `--allow-net`, Host/Origin checks and a token.
- **No network rests on a fixed table of child flags**, keyed by profile and
  backend. The parent's `--allow-run=deno` could start anything, so its own
  flags prove nothing. No client string reaches a child's argv unchecked.

### Code layout

- `apps/headless/agent_mcp.ts`: the entry point. It holds the profile, the
  grant check, stdio and the tools for each profile. It imports the dev tool
  module only in `dev`.
- `apps/headless/mcp/sessions.ts`: today's `tools/dev/session.ts`, moved into
  `apps/` so the import-graph test walks it.
- `apps/headless/mcp/content.ts`: content resolution.
- `apps/headless/mcp/session_child.ts`: the play operations. The dev child
  imports its operation table and adds the dev operations, so lockstep has one
  code path. The import-graph test proves the play child never reaches
  `apps/headless/dev/`.

## Profiles

The `deno task` that starts the server fixes the profile, never a client. At
start the server checks its own grants (`Deno.permissions.querySync`) and exits
if they don't match the profile.

| | `play` | `benchmark` | `dev` |
| --- | --- | --- | --- |
| Task | `agent-mcp` | `agent-mcp-bench` | `agent-mcp-dev` (named in `.mcp.json`) |
| Server | read, env, `run=deno` | same | read, write, env, `run=deno` |
| Headless child | read, env | same | read, env, `write=<session dir>` |
| Browser child | none | none | `-A` (Playwright, Vite on 127.0.0.1) |
| Tools | 14 | 9 | 18 |

- **Benchmark is strict.** It has raw input, menus and the observation, with no
  server-only information. It has no `goto`, `turn_to`, `attack`, `cmd` or
  `exec`, and `key` refuses the console keys. Scores then measure the model, not
  our macros. Scores compare only within one profile.
- **Dev writes are refused in code, three ways:**
  - only the `dev` profile lists the dev tools;
  - play and benchmark run a child that can't import the dev modules;
  - `dev_read` and `dev_write` dispatch from a fixed table of functions, not
    from any export in `apps/headless/dev/`. `devCheckWrite` still runs on every
    write.
- **A dev browser session blocks HTTP and WebSocket to anything off loopback,**
  in code, through Playwright routing. Without the lobby's WebSocket signalling,
  WebRTC can't open a room either. Agents still don't join public rooms.

## Tools

Annotations: R read-only, D destructive, I idempotent. Every tool sets
`openWorldHint: false`, and every tool without D sets `destructiveHint: false`.
Every session tool requires `session`.

| Tool | Purpose | Ann. | play | bench | dev |
| --- | --- | --- | --- | --- | --- |
| `guide` | How to play or build, by topic | R I | ✓ | ✓ | ✓ |
| `open` | New session; fixes its content. In dev also backend, checkout, size | – | ✓ | ✓ | ✓ |
| `close` | End a session and its process | D I | ✓ | ✓ | ✓ |
| `start` | New game in a session: map, skill, seed | D | ✓ | ✓ | ✓ |
| `observe` | The observation, with no tics; events by cursor | R I | ✓ | ✓ | ✓ |
| `step` | Hold buttons and turn for N tics | – | ✓ | ✓ | ✓ |
| `goto` | Walk the level graph to an entity or point | – | ✓ | – | ✓ |
| `use` | Press a button or open a door (`agentUse`) | – | ✓ | – | ✓ |
| `turn_to` | Face an entity or a yaw | I | ✓ | – | ✓ |
| `attack` | Aim and fire at an entity until an ending | – | ✓ | – | ✓ |
| `cmd` | Console text and its output, capped | D | ✓ | – | ✓ |
| `key` | Press a key | – | ✓ | ✓ | ✓ |
| `menu` | Select a menu row by id or label | – | ✓ | ✓ | ✓ |
| `exec` | Run JS against the play API, with tic and time caps | – | ✓ | – | ✓ |
| `screenshot` | Image of the view, from a browser session | – | – | – | ✓ |
| `log` | Console lines, warnings and errors since a cursor, paged | R I | – | – | ✓ |
| `dev_read` | cvars, commands, files, edicts, netplay | R I | – | – | ✓ |
| `dev_write` | edicts set, view set, freeze, thaw, draw | D | – | – | ✓ |

- **What folds in.** `map` folds into `start`, `mark` into `log` and `open`
  (cursor `next`), and `shot` and `stats` into `screenshot`.
- **Item 9 applies.** A tool that can't work isn't listed. `screenshot` is dev
  only, and on a headless session its error says to open a browser session.
- **Results.** Every result is text first. `structuredContent` with an
  `outputSchema` mirrors it, versioned (`icaro.observation/1` and so on).
  Gemini CLI never shows structured output to the model, so the text must carry
  everything. The full observation schema is served once as a resource. Macros
  return a structured outcome, not a first line of text.
- **Reads don't change state.** `observe` reads events by cursor instead of
  using them up.
- **Output is capped.** `cmd` and `log` cap their output, with paging.
- **`quit` ends the session**, not the server.
- **Errors** say what to do next and carry no local paths.

### `exec`

`exec` lets an agent loop over observe and step, or filter results, without a
model round trip. That is the reason to have it; with under 20 tools, schema
size is not. An `act` tool that takes any macro would still need a model turn for
every decision, so there is no `act` tool.

- **It runs in a Deno subprocess with no permissions,** started by the server,
  not the session child: Deno gives a subprocess no less than it asks for, so a
  child that could run `deno` could run `deno -A`, and a child loads maps and
  mods from anyone. That is about 16 ms when cached, and running out of memory kills only
  that process. A Worker with narrowed permissions needs
  `--unstable-worker-options`, and its out-of-memory crash killed the host.
- **It reaches only an allowlist of play functions,** over IPC, through the same
  fair-play check as the tools.
- **Its limits:** tics and wall time are capped, and `Math.random` is seeded.
  The result carries the call log and the state hash, so a run can be repeated.
- **Benchmark doesn't list it.**

### Long actions, Tasks and Events

- **Calls are bounded first.** A long call stays under 60 s, Codex's default
  timeout (Claude Desktop's is 240 s). When it runs out of time, it returns the
  partial observation and a resume handle, and the client steps again.
- **A call becomes a Task only when the request declares
  `io.modelcontextprotocol/tasks`.** That works on protocol 2026-07-28 only.
  Over stdio a task has no principal, so its random id is its only guard. That
  is enough with one client per process.
- **Events give progress.** Polling and push (`events/stream`) both work over
  stdio, on 2026-07-28. They report what happens during a Task, an `exec` or
  realtime play. Webhooks need outbound https and a principal, so they're out.
- **The SDK is pinned to an exact version.** The `ext/*` APIs may change in a
  minor release.

### Guidance

- **One source** for "how to play" (`agentHelp`) is served three ways: the
  `guide` tool (every client), the Skills extension (some clients) and its
  `skill://` resources through `resources/read`.
- **The server instructions stay under 4,096 characters,** Claude Code's cut-off.
  Their first 512 characters stand alone. The fair-play and seed rules come
  within the first 2,000.
- **After every change to the text, the fresh-agent test reruns** on a small
  model and on a second model.

## PR sequence

Each PR has one concern and opens on its own branch from `dev`. None touches
movement, prediction, the wire protocol or saves. One that comes to touch them
needs a separate reviewer.

1. This design.
2. Upgrade `@modelcontextprotocol/server` to 2.6.0, pinned exactly, with a
   2026-07-28 stdio test. Independent of the rest.
3. Make `quit` end the session cleanly, not the server. Today every later call
   fails. Independent.
4. Make `dev-mcp`'s `dev` tool refuse functions its description doesn't list,
   and keep local paths out of its errors. Lands before 6.
5. Move content resolution to `apps/headless/mcp/content.ts`. No behaviour
   change. After 3.
6. Mechanical move: `tools/dev/session.ts` to `apps/headless/mcp/sessions.ts`.
   After 4 and 5, while no other PR touches `src/`.
7. The play session child, `mcp/session_child.ts`, with the seed, tic count,
   hash and fair-play check moved in. It has its own test, and the import-graph
   test adds it as a root.
8. `agent-mcp` on sessions: ids, content per session, a queue per session. The
   in-process engine goes. The wiki's public-rooms Decision changes here.
9. Profiles, the grant check and the tool list for each profile. The benchmark
   rules go in their own PR if they grow large.
10. The dev profile: the dev tools in `agent-mcp`, the dispatch table, browser
    network blocking, `agent-mcp-dev` and `.mcp.json`. The AGENTS.md dev-tools
    rule and the wiki's Dev tools Decision change here.
11. Remove `dev-mcp` and every reference to it.
12. Then, each in its own PR:
    - images from `screenshot`;
    - the Skills extension (the SDK's `ext/skills`), serving the guide's text as
      `skill://` resources.

    The last of them deletes this file.

## Open

- **Clients.** Claude Code is the only client confirmed to support Tasks over
  stdio, from 2.1.304. That it uses 2.6.0's wire format is inferred: the tests
  declare the extension in the request's `_meta`, as the SDK reads it, and no
  real client has been run against the server. Claude Desktop over local stdio,
  VS Code and Cursor are unknown. A client that declares nothing gets the
  bounded call and its resume handle, which every client can use.
- **The browser block.** Whether it stops WebRTC in practice is untested.
- **Test file names.** Whether the test-layout check accepts a test file named
  after a profile (`agent_mcp_dev_test.js`) is unchecked.

## Sources

- [good-mcp-server](https://github.com/glassray/good-mcp-server)
- [Code execution with MCP (Anthropic)](https://www.anthropic.com/engineering/code-execution-with-mcp)
- [Code Mode (Cloudflare)](https://blog.cloudflare.com/code-mode/)
- [typescript-sdk v2.6.0](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.6.0)

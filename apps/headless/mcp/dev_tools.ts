// Origin: Icaro
//
// agent-mcp's dev profile (deno task agent-mcp-dev): the tools for building
// the engine that apps/headless/agent_mcp.ts lists on top of play's, and how
// a dev session opens. agent_mcp.ts imports this module only when its profile
// is dev, and no other profile lists these tools. Web-only: no C counterpart.
//
// A dev session is a sessions.ts dev child (tools/dev/headless_child.ts, or
// with backend browser tools/dev/browser_backend.js), run from this checkout
// or with checkout from another worktree of this repository (dev_root). It
// runs play's ops, on the play child's table, and the dev ops these tools
// name: screenshot, log, dev_read and dev_write. dev_read and dev_write call
// only what mcp/dev_calls.ts lists, and the child checks each call against
// that table before it imports a dev module; a write also asks devCheckWrite,
// where the server runs, so it needs a local server with loopback clients
// only. The scripts' free ops (dev, eval, serverEval) have no tool.
//
// This module imports no engine and no dev module: the import-graph test
// (tools/tests/dev_run_test.js) walks it from agent_mcp.ts.

import * as z from "zod";
import { AGENT_MCP_BASES } from "./content.ts";
import {
  dev_call_check,
  dev_call_list,
  DEV_READS,
  DEV_WRITES,
} from "./dev_calls.ts";
import type { Answer } from "./results.ts";
import { dev_open_with, type DevSession, PLAY_TIMEOUT } from "./sessions.ts";

/** The dev profile's instructions, before any session is open */
export const DEV_INSTRUCTIONS =
  `Builds and checks Icaro Engine, in sessions: play's tools, and screenshot, log, dev_read and dev_write. Call open first: it returns a session id, which every other tool but guide takes, the start map and the log's cursor. Then start {session, map, skill, seed}. close ends a session. guide {topic} explains the rest: building for the dev tools, and overview, observation, moving, fighting and menus for play.
A session runs this checkout, or with open's checkout another worktree of this repository: a session working in .claude/worktrees/<name> passes its own folder. backend headless (default) runs in lockstep, like play's sessions; backend browser renders in a Chromium page, and has fewer tools.
Each result ends "tic=N hash=H", and an observation's "next=C", the event cursor. The same seed and calls give the same hash. After a dev_write it ends "written", until the next start: the hash is then no replay's.`;

/** The guide's topic for the dev tools, which only the dev profile has */
export const DEV_GUIDE_TOPIC = "building";
export const DEV_GUIDE =
  `A session runs an engine from this checkout, or with open's checkout from another worktree of this repository. Pass your own worktree's folder, or you test someone else's code. An edit shows in the next session you open.
backend headless (default): no pixels, lockstep, seeds and every play tool.
backend browser: renders in a Chromium page, which can reach only this machine (HTTP and WebSocket off loopback are refused). It has start, step, observe, cmd and the dev tools, not goto, use, turn_to, attack, key or menu, and no seed or truth.
screenshot {session, scale, file} (browser only) returns the view as an image, with its size and luminance (near 0 is a black view); file also writes tools/dev/out/<file>, a new .png.
log {session, since} lists console lines, warnings and errors since a cursor, a page at a time: { next, more, entries }. Pass next as since to read on; more counts what is left.
dev_read and dev_write {session, module, fn, args} call the functions their descriptions list, and return the value as JSON. A write needs a game this session's process serves, with only loopback clients, and marks each result written until the next start.
step's format json gives the observation's fields unrounded.
Scripts can do more: tools/dev/README.md.`;

const DEV_SESSION = z.string().max(32).describe(
  "The session id that open returned",
);

// Game directory names; the child checks them (sys.ts comGameDirIsValid)
const DEV_NAMES = z.array(z.string().max(64)).max(16);

const DEV_OPEN_ARGS = z.strictObject({
  backend: z.enum(["headless", "browser"]).optional().describe(
    "headless (default), or browser to render",
  ),
  base: z.enum(AGENT_MCP_BASES).optional().describe(
    "The data, as the browser's ?base=: id1, rerelease, librequake or icaro (built from the checkout's content/base/). Left out: headless, the repository's data; browser, librequake",
  ),
  game: DEV_NAMES.optional().describe(
    "Game directories, as -game (a browser session takes one)",
  ),
  args: z.array(z.string().max(256)).max(32).optional().describe(
    "Further engine arguments (+set name value, ...), sent in the open request, never on the child's command line; headless only",
  ),
  renderer: z.enum(["webgpu", "webgl"]).optional().describe(
    "Browser only: the renderer (default: the engine's choice)",
  ),
  size: z.array(z.number().int().min(1).max(8192)).length(2).optional()
    .describe("Browser only: the viewport [width, height] (default 1280x720)"),
  checkout: z.string().max(4096).optional().describe(
    "Absolute path of a git worktree of this repository to run the session from, instead of this server's checkout",
  ),
  headed: z.boolean().optional().describe(
    "Browser only: show the window on this machine's screen (default false). Lockstep still holds",
  ),
});

/** The dev profile's open: its schema, description and annotations */
export const DEV_OPEN = {
  description:
    "Starts a session: an engine in a process of its own, headless or in a browser, from this checkout or another worktree of this repository. Returns its id, which every other tool takes, its start map and the log's cursor.",
  inputSchema: DEV_OPEN_ARGS,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
};

/**
 * Starts a dev session for open, and its answer by session id. An
 * abort ends the process it is starting.
 */
export async function dev_session_open(
  args: z.infer<typeof DEV_OPEN_ARGS>,
  signal: AbortSignal,
): Promise<{ session: DevSession; answer: (id: string) => Answer }> {
  const { checkout, ...rest } = args;
  const { session, opened } = await dev_open_with({
    ...rest,
    size: rest.size as [number, number] | undefined,
    root: checkout,
    timeout: PLAY_TIMEOUT,
    signal,
  });
  if (typeof opened.level !== "string") {
    await session.close();
    throw new Error(
      "open: the checkout is older than this server's dev tools: merge origin/dev into it",
    );
  }
  const backend = rest.backend ?? "headless";
  return {
    session,
    answer: (id) => ({
      text: "session " + id + ": " + backend + ", start map " + opened.level +
        ", log cursor " + opened.next + '. Begin with start {session: "' + id +
        '", map: "' + opened.level + '", skill: 1}.',
      data: {
        session: id,
        content: backend,
        map: opened.level,
        log: opened.next,
      },
    }),
  };
}

/** step's format, which only the dev profile has */
export const DEV_STEP_FORMAT = z.enum(["text", "json"]).optional().describe(
  "text (default), or json: the observation's fields (AgentObservation, apps/headless/agent/types.ts)",
);

const SHOT_ARGS = z.strictObject({
  session: DEV_SESSION,
  file: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.png$/).max(128)
    .optional().describe(
      "A new .png file name, without folders: the picture is also written to tools/dev/out/, which git ignores (default: none)",
    ),
  scale: z.number().min(0.1).max(1).optional().describe(
    "The picture's size against the view's: 0.1 to 1 (default 0.5)",
  ),
});

const LOG_ARGS = z.strictObject({
  session: DEV_SESSION,
  since: z.number().int().min(0).optional().describe(
    "A cursor: open's, or the last log's next (default 0, the log's start)",
  ),
});

const call_args = (modules: string) =>
  z.strictObject({
    session: DEV_SESSION,
    module: z.string().max(32).describe(modules),
    fn: z.string().max(64).describe("One of the module's functions listed"),
    args: z.array(z.unknown()).max(8).optional().describe(
      "Its arguments, as JSON",
    ),
  });

/**
 * A dev tool: the child op of its name, with its schema and annotations, and
 * what this server checks before it sends a call on (throws to refuse it)
 */
export type DevToolSpec = {
  description: string;
  inputSchema: z.ZodObject;
  annotations: Record<string, boolean>;
  check?: (args: Record<string, unknown>) => void;
};

/**
 * The dev tools, listed after play's: each runs the child op of its name
 * (tools/dev/headless_child.ts, tools/dev/browser_backend.js)
 */
export const DEV_TOOLS: readonly [string, DevToolSpec][] = [
  ["screenshot", {
    description:
      "Browser sessions only: a PNG of the view and its overlay, returned as an image after the text { width, height, luminance } (the image's size, and its mean luminance, 0 to 255: near 0 is a black view). scale shrinks it (default 0.5; over 2 MiB is refused). With file, also writes it to a new file under tools/dev/out/ (never over one there) and adds path, its place in the checkout. It waits out a level's loading plaque.",
    inputSchema: SHOT_ARGS,
    annotations: { destructiveHint: false, openWorldHint: false },
  }],
  ["log", {
    description:
      "Console lines, warnings and errors since a cursor, a page at a time: { next, more, entries [{ seq, kind, text }] }. Pass next as since to read on; more counts the entries left.",
    inputSchema: LOG_ARGS,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  }],
  ["dev_read", {
    description: "Reads engine state through a dev module, only these: " +
      dev_call_list("read") +
      '. Returns the function\'s value as JSON; one that returns nothing answers "ok".',
    inputSchema: call_args(Object.keys(DEV_READS).join(", ")),
    // here as well as in the child, whose code is the checkout's
    check: (args) => void dev_call_check("read", args),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  }],
  ["dev_write", {
    description: "Writes engine state through a dev module, only these: " +
      dev_call_list("write") +
      ". Needs a game this session's process serves, with only loopback clients, and marks the results written until the next start. edicts set returns the fields it wrote, read back; view draw returns { drawn, vieworg, viewangles }, drawn false headless.",
    inputSchema: call_args(Object.keys(DEV_WRITES).join(", ")),
    check: (args) => void dev_call_check("write", args),
    annotations: { destructiveHint: true, openWorldHint: false },
  }],
];

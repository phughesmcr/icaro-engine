/**
 * MCP server for building the engine: the sessions of apps/headless/mcp/sessions.ts and
 * the dev modules they call, as tools over stdio. Web-only: no C counterpart.
 *
 *   deno task dev-mcp          (stdio; .mcp.json names it)
 *
 * This process holds no engine. Each session is a child process of its own, so
 * the writes of a dev module meet guard.ts there, as under dev-run.
 *
 * There is no eval tool, and no tool passes on an op that the caller names. A
 * session runs this checkout, or with open's checkout another worktree of this
 * repository (dev_root, sessions.ts: no other folder, no ref), and a shot is a
 * file name under tools/dev/out/. Claude Code starts one server of this file
 * per session, in the main checkout's folder even for a session in a worktree
 * (.claude/worktrees/<name>), so a session there passes its own folder. apps/headless/agent_mcp.ts, which a playing agent
 * talks to, has none of this.
 *
 * The protocol is as in agent_mcp.ts: the official SDK, its serveStdio, and
 * tool calls queued to run one at a time, in arrival order.
 */

import { McpServer } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport,
} from "@modelcontextprotocol/server/stdio";
import type { StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import type { Readable, Writable } from "node:stream";
import * as z from "zod";
import { MAP_MAX_SIZE } from "../../apps/headless/agent/limits.ts";
import { dev_open, type DevSession } from "../../apps/headless/mcp/sessions.ts";

export const SERVER_INFO = { name: "icaro-dev", version: "0.1.0" };

const INSTRUCTIONS =
  "Tools for building Icaro Engine: inspect, drive and verify it in sessions of their own. " +
  "Call open first; it returns the session id that the other tools take, and the log's mark. close ends a session. " +
  "Calls run one at a time, in the order they arrive, so a step sent before a read is done by the time the read runs. " +
  "A headless session runs in lockstep: it advances only in map, cmd, step and some dev calls. " +
  "Writes (edicts set, view set and freeze) need a loaded map. See tools/dev/README.md.";

/**
 * The functions of each apps/headless/dev/ module: dev's description, and
 * the only ones dev calls (DEV_CALLS). tools/tests/dev_mcp_test.js checks
 * them against the modules' exports.
 */
export const DEV_READS: Record<string, string[]> = {
  cvars: ["get(name)", "find(pattern)"],
  commands: ["get(name)", "find(pattern)"],
  files: ["find(name)", "searchPath()", "maps()"],
  edicts: ["get(num, fields?)", "find({ classname?, field?, value?, limit? })"],
  netplay: ["read(next?)"],
};
export const DEV_WRITES: Record<string, string[]> = {
  edicts: ["set(num, { field: value })"],
  view: [
    "set({ origin?, angles?, fov? })",
    "freeze({ time?, seed?, hide? })",
    "thaw()",
    "draw()",
  ],
};

const dev_list = (table: Record<string, string[]>) =>
  Object.entries(table).map(([module, fns]) => module + " " + fns.join(", "))
    .join("; ");

// "get(num, fields?)" -> "get"
const dev_fn = (signature: string) =>
  signature.slice(0, signature.indexOf("("));

/** Module -> the function names dev may call, from both tables */
export const DEV_CALLS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const calls = new Map<string, Set<string>>();
  for (const table of [DEV_READS, DEV_WRITES]) {
    for (const [module, fns] of Object.entries(table)) {
      const names = calls.get(module) ?? new Set<string>();
      for (const fn of fns) names.add(dev_fn(fn));
      calls.set(module, names);
    }
  }
  return calls;
})();

/**
 * Refuses a module or function the description doesn't list. The error names
 * only what the caller sent and the valid names: dev would otherwise import
 * any file of apps/headless/dev/ and call any of its exports, and a missing
 * one's error carries the file's absolute path.
 */
function dev_check(module: string, fn: string): void {
  const fns = DEV_CALLS.get(module);
  if (fns === undefined) {
    throw new Error(
      "dev: no module " + JSON.stringify(module) + " (modules: " +
        [...DEV_CALLS.keys()].join(", ") + ")",
    );
  }
  if (fns.has(fn) === false) {
    throw new Error(
      "dev: " + module + " has no function " + JSON.stringify(fn) +
        " (functions: " + [...fns].join(", ") + ")",
    );
  }
}

// SESSIONS

const sessions = new Map<string, DevSession>();
let next_session = 1;

function session_of(id: string): DevSession {
  const session = sessions.get(id);
  if (session === undefined) {
    throw new Error(
      "no session " + JSON.stringify(id) + " (open: " +
        ([...sessions.keys()].join(", ") || "none") + ")",
    );
  }
  return session;
}

// Calls run one at a time, in arrival order
let call_queue: Promise<unknown> = Promise.resolve();

function queued<T>(body: () => Promise<T>): Promise<T> {
  const run = call_queue.then(body);
  call_queue = run.catch(() => {});
  return run;
}

/** Ends every session, after the calls already queued */
export function dev_mcp_close_all(): Promise<void> {
  return queued(async () => {
    const open = [...sessions.values()];
    sessions.clear();
    await Promise.all(open.map((session) => session.close()));
  });
}

// TOOLS

// A string result as it is, anything else as JSON
function tool<A>(body: (args: A) => Promise<unknown>) {
  return (args: A) =>
    queued(async () => {
      try {
        const result = await body(args);
        const text = typeof result === "string" ?
          result :
          JSON.stringify(result ?? null);
        return { content: [{ type: "text" as const, text }] };
      } catch (err) {
        const text = "error: " +
          (err instanceof Error ? err.message : String(err));
        return { content: [{ type: "text" as const, text }], isError: true };
      }
    });
}

const SESSION = z.string().describe("The id that open returned");

// A plain file name, so that it stays under tools/dev/out/
const SHOT_FILE = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.png$/)
  .describe("A .png file name, without folders; it goes under tools/dev/out/");

const OPEN_ARGS = z.strictObject({
  backend: z.enum(["headless", "browser"]).optional().describe(
    "headless (default), or browser for rendering",
  ),
  base: z.string().optional().describe(
    "id1, rerelease, librequake (default) or icaro",
  ),
  game: z.union([z.string(), z.array(z.string())]).optional().describe(
    "Game directories, as -game",
  ),
  args: z.array(z.string()).optional().describe(
    "Further engine arguments; headless only",
  ),
  renderer: z.enum(["webgpu", "webgl"]).optional().describe("Browser only"),
  size: z.array(z.number().int().positive()).length(2).optional().describe(
    "Viewport [width, height]; browser only",
  ),
  checkout: z.string().optional().describe(
    "Absolute path of a git worktree of this repository to run the session " +
      "from, instead of the checkout this server runs from. A session " +
      "working in .claude/worktrees/<name> passes its own folder to test its " +
      "branch.",
  ),
  headed: z.boolean().optional().describe(
    "Browser only: show the window on this machine's screen, to watch the " +
      "session (default false). Lockstep still holds: it moves only on " +
      "map, cmd, step and dev calls.",
  ),
});

const LOCAL = { destructiveHint: false, openWorldHint: false };
const READS = { ...LOCAL, readOnlyHint: true };

/**
 * Builds the server with the tools. serveStdio calls it once per connection.
 */
export function dev_mcp_server(): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  server.registerTool(
    "open",
    {
      description:
        "Starts a session: an engine in a process of its own, with fresh storage. " +
        "Returns { session, mark }: its id, and the log's position after start-up, for log's since.",
      inputSchema: OPEN_ARGS,
      annotations: LOCAL,
    },
    tool(async (options: z.infer<typeof OPEN_ARGS>) => {
      const { checkout, ...rest } = options;
      const session = await dev_open(
        {
          ...rest,
          root: checkout,
        } as Parameters<typeof dev_open>[0],
      );
      const id = "s" + next_session++;
      sessions.set(id, session);
      return { session: id, mark: await session.mark() };
    }),
  );

  server.registerTool(
    "map",
    {
      description: "Starts a new game on a map and waits for sign-on.",
      inputSchema: z.strictObject({ session: SESSION, name: z.string() }),
      annotations: LOCAL,
    },
    tool(async ({ session, name }: { session: string; name: string }) => {
      await session_of(session).map(name);
      return "ok";
    }),
  );

  server.registerTool(
    "cmd",
    {
      description: "Runs console text and returns the lines it printed.",
      inputSchema: z.strictObject({ session: SESSION, text: z.string() }),
      annotations: LOCAL,
    },
    tool(({ session, text }: { session: string; text: string }) =>
      session_of(session).cmd(text)
    ),
  );

  // agentStep's action and observation options, by name: an unknown one is
  // an error rather than a step without it
  const STEP_ACTION = z.strictObject({
    buttons: z.union([z.string(), z.array(z.string())]).optional().describe(
      "Held for the step, comma separated or a list: forward back moveleft " +
        "moveright left right lookup lookdown jump attack speed up down strafe use. " +
        'Left out, the ones a hold left down stay held; "" releases them',
    ),
    yaw: z.number().optional().describe(
      "Turn by this many degrees first; + turns left",
    ),
    pitch: z.number().optional().describe(
      "Look by this many degrees first; + looks down",
    ),
    face: z.number().optional().describe("Face this absolute yaw first"),
    impulse: z.number().int().min(1).max(255).optional().describe(
      "1-8 select a weapon (1 axe, 2 shotgun, ...). One the game hasn't " +
        "acted on by the step's end adds an event",
    ),
    hold: z.boolean().optional().describe(
      "Keep the buttons held after the step, until a step names buttons",
    ),
  });
  const STEP_ARGS = z.strictObject({
    session: SESSION,
    tics: z.number().int().min(0).optional().describe(
      "Tics of 1/72 s (default 1)",
    ),
    action: STEP_ACTION.optional(),
    format: z.enum(["text", "json"]).optional().describe(
      "text (default), or json: the same observation as fields " +
        "(AgentObservation, apps/headless/agent/types.ts). " +
        "state (game, loading, disconnected, demo); " +
        "ui { focus (game, menu, console, chat), menu { menu, cursor, rows } " +
        "or null }; mode; tics; " +
        "level { map, time, intermission, kills, total_kills, secrets, " +
        "total_secrets } or null; " +
        "player { x, y, z, yaw, pitch, vx, vy, vz, ground, water, dead, hp, " +
        "armor, armor_type, weapon, ammo, shells, nails, rockets, cells, " +
        "keys, powerups, impulse (queued and not acted on; 0 none), " +
        "held (buttons still down) } or null; " +
        "moved (floor distance this step); " +
        "entities [{ id, kind, dist, yaw, pitch, dz, visible, hp, facing, " +
        "x, y, z }]; more; events; " +
        "map { size, cell, yaw, x, y, z, rows } or null",
    ),
    ents: z.number().int().min(0).max(64).optional().describe(
      "Entities to list, nearest first (default 10)",
    ),
    map: z.number().int().min(0).max(MAP_MAX_SIZE).optional().describe(
      "Add an ASCII map this many 32-unit cells across (odd; default 0, none)",
    ),
  });
  server.registerTool(
    "step",
    {
      description: "Runs lockstep tics and returns the observation. " +
        "An entity's yaw and pitch are the turn that would face it, not its " +
        "own facing: step with { yaw } to turn to it. " +
        "Positions are rounded to whole units; edicts get has exact ones.",
      inputSchema: STEP_ARGS,
      annotations: LOCAL,
    },
    tool((
      { session, tics, action, format, ents, map }: z.infer<typeof STEP_ARGS>,
    ) => session_of(session).step({ tics, ...action, format, ents, map })),
  );

  const DEV_ARGS = z.strictObject({
    session: SESSION,
    module: z.string().describe([...DEV_CALLS.keys()].join(", ")),
    fn: z.string().describe("One of the module's functions that dev lists"),
    args: z.array(z.unknown()).optional().describe("Its arguments, as JSON"),
  });
  server.registerTool(
    "dev",
    {
      description:
        "Calls a developer module in the engine, only these functions. " +
        "Reads: " + dev_list(DEV_READS) + ". " +
        "Writes: " + dev_list(DEV_WRITES) + ". " +
        "edicts set returns the fields it wrote, read back, with the " +
        "edict's linked and alpha; view draw returns { drawn, vieworg, " +
        "viewangles }, drawn false headless. A function that returns " +
        'nothing answers "ok".',
      inputSchema: DEV_ARGS,
      annotations: { openWorldHint: false },
    },
    tool(({ session, module, fn, args = [] }: z.infer<typeof DEV_ARGS>) => {
      dev_check(module, fn);
      return session_of(session).dev(module, fn, ...args);
    }),
  );

  server.registerTool(
    "mark",
    {
      description: "The log's position now, for log's since.",
      inputSchema: z.strictObject({ session: SESSION }),
      annotations: READS,
    },
    tool(({ session }: { session: string }) => session_of(session).mark()),
  );

  const LOG_ARGS = z.strictObject({
    session: SESSION,
    since: z.number().int().min(0).optional().describe(
      "A mark; left out, the whole log",
    ),
  });
  server.registerTool(
    "log",
    {
      description: "Console lines, warnings and errors since a mark.",
      inputSchema: LOG_ARGS,
      annotations: READS,
    },
    tool(({ session, since }: z.infer<typeof LOG_ARGS>) =>
      session_of(session).log(since)
    ),
  );

  const SHOT_ARGS = z.strictObject({ session: SESSION, file: SHOT_FILE });
  server.registerTool(
    "shot",
    {
      description:
        "Browser only: writes a PNG of the view and overlay. Returns " +
        "{ path, width, height, luminance }, the mean luminance 0 to 255: " +
        "near 0 is a black view. It waits out a level's loading plaque.",
      inputSchema: SHOT_ARGS,
      annotations: LOCAL,
    },
    tool(async ({ session, file }: z.infer<typeof SHOT_ARGS>) => {
      const s = session_of(session);
      const path = await s.shot(file);
      return { path, ...await s.stats(file) };
    }),
  );

  server.registerTool(
    "stats",
    {
      description:
        "Browser only: the size and mean luminance (0 to 255) of a shot.",
      inputSchema: SHOT_ARGS,
      annotations: READS,
    },
    tool(({ session, file }: z.infer<typeof SHOT_ARGS>) =>
      session_of(session).stats(file)
    ),
  );

  server.registerTool(
    "close",
    {
      description: "Ends a session and its process.",
      inputSchema: z.strictObject({ session: SESSION }),
      annotations: LOCAL,
    },
    tool(async ({ session }: { session: string }) => {
      const closing = session_of(session);
      sessions.delete(session);
      await closing.close();
      return "ok";
    }),
  );

  return server;
}

/** Serves the tools on a pair of streams (stdin and stdout, or a test's) */
export function dev_mcp_serve(
  input: Readable,
  output: Writable,
): StdioServerHandle {
  return serveStdio(dev_mcp_server, {
    transport: new StdioServerTransport(input, output),
    onerror: (err: Error) => console.error("dev_mcp: " + err.message),
  });
}

// Resolves once every queued call has finished and its reply has had a turn
// to be written
async function drain(): Promise<void> {
  let q;
  do {
    q = call_queue;
    await q;
    await new Promise((r) => setTimeout(r, 0));
  } while (q !== call_queue);
}

if (import.meta.main) {
  // stdout carries only protocol messages
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  const process = (await import("node:process")).default;
  const { PassThrough } = await import("node:stream");

  const exit = () => {
    dev_mcp_close_all().finally(() => {
      process.stdout.write("", () => Deno.exit(0));
    });
  };
  // a client may signal rather than close stdin: the sessions' folders go too
  Deno.addSignalListener("SIGINT", exit);
  if (Deno.build.os !== "windows") Deno.addSignalListener("SIGTERM", exit);

  // At end of input the SDK drops replies still owed (agent_mcp.ts), so input
  // ends here only after the queued calls have answered. exit runs from here
  // too, as a client that never spoke leaves no connection to close.
  const input = new PassThrough();
  process.stdin.pipe(input, { end: false });
  process.stdin.on("end", () => {
    drain().then(() => {
      input.end();
      exit();
    });
  });
  dev_mcp_serve(input, process.stdout);
}

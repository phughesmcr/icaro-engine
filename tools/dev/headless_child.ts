/**
 * The headless backend's child (apps/headless/mcp/sessions.ts): one engine on
 * apps/headless/host.ts, in lockstep, answering the session protocol on its
 * pipes. Its storage is in memory, so every session starts fresh. Web-only: no
 * C counterpart.
 *
 *   headless_child.ts <the session's temporary folder>
 *
 * It runs the play child's game and ops (apps/headless/mcp/session_child.ts:
 * session_child_open, SESSION_OPS, session_child_run), so lockstep, the tic
 * count and the state hash have one code path, and adds the dev ops
 * (DEV_OPS). Every op takes one object and answers a SessionResult; a dev
 * op's value is its text, as JSON. After a write (dev, eval, serverEval) the
 * results are marked written until the next start or map: the hash is then no
 * replay's. {"op": "cancel", "args": [id]} stops a running step, goto or
 * attack at its next tic, as in the play child.
 */

import { Console } from "node:console";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  dev_lines,
  type DevLogEntry,
  type DevRequest,
  type DevStep,
  SESSION_PROTOCOL,
} from "../../apps/headless/mcp/sessions.ts";
import type {
  SessionEngine,
  SessionOpTable,
} from "../../apps/headless/mcp/session_child.ts";
import { dev_call_check } from "../../apps/headless/mcp/dev_calls.ts";
import { Dev_SessionOps } from "./session_ops.js";

const log: DevLogEntry[] = [];
const encoder = new TextEncoder();

function record(kind: string, text: string) {
  for (const line of text.split("\n")) {
    const trimmed = line.trimEnd();
    if (trimmed !== "") log.push({ seq: log.length, kind, text: trimmed });
  }
}

function writeAll(out: { writeSync(p: Uint8Array): number }, text: string) {
  const bytes = encoder.encode(text);
  for (let n = 0; n < bytes.length;) n += out.writeSync(bytes.subarray(n));
}

// stdout carries only replies: everything printed goes to the log, and to
// stderr for the parent to quote if this process dies. Done before the engine
// loads (it is only imported dynamically). The whole console is replaced, so
// console.table, dir, trace and the rest can't reach stdout either.
function sink(kind: string) {
  return new Writable({
    decodeStrings: false,
    write(chunk, _encoding, done) {
      record(kind, String(chunk));
      writeAll(Deno.stderr, String(chunk));
      done();
    },
  });
}

const warnings = sink("warn");
globalThis.console = new Console({
  stdout: sink("console"),
  stderr: sink("error"),
  colorMode: false,
});
console.warn = new Console({ stdout: warnings, colorMode: false }).log;

globalThis.addEventListener("unhandledrejection", (e) => {
  e.preventDefault();
  console.error("unhandled rejection:", e.reason);
});
globalThis.addEventListener("error", (e) => {
  e.preventDefault();
  console.error("uncaught:", e.error);
});

// ENGINE

const ROOT = new URL("../../", import.meta.url);

// session_ops.js's, as globalThis.__icaroDev once it has run
type Ops = {
  hook(): void;
  attach(): void;
  map(name: unknown): Promise<"ok" | "missing" | "failed">;
  cmd(text: unknown): Promise<string>;
  dev(module: unknown, fn: unknown, rest: unknown[]): Promise<string>;
  eval(source: unknown, rest: unknown[]): Promise<string>;
  serverEval(source: unknown, rest: unknown[]): Promise<string>;
};
const ops = () => (globalThis as unknown as { __icaroDev: Ops }).__icaroDev;

// Loaded by open, after the console is replaced
type Child = typeof import("../../apps/headless/mcp/session_child.ts");
let child: Child | null = null;
let engine: SessionEngine | null = null;
let table: SessionOpTable | null = null;
let written = false; // a write since the last start or map
let level = ""; // the content's start map, start's default
// The base pak, built from this checkout's content/base/ into the session's folder, so
// base: "icaro" needs no task run first and shows the sources as they are
async function build_base(dir: string): Promise<string> {
  const { Base_Build, Base_Progs } = await import(
    "../../content/base/gen/build.ts"
  );
  const { Base_ReadSources } = await import(
    "../../content/base/gen/sources.ts"
  );
  const sources = Base_ReadSources(
    fileURLToPath(new URL("content/base", ROOT)),
  );
  // the base's own layout, icaro/icaro/ (game_data.ts GD_BASE_PAK)
  await Deno.mkdir(dir + "/icaro/icaro", { recursive: true });
  const pak = dir + "/icaro/icaro/pak0.pak";
  await Deno.writeFile(pak, Base_Build(sources, Base_Progs(sources)));
  return pak;
}

// sessions.ts DevOpenOptions to headlessInit's options
async function headless_options(options: Record<string, unknown>, dir: string) {
  const {
    backend: _backend,
    base,
    game,
    args = [],
    ...unknown
  } = options;
  if (Object.keys(unknown).length > 0) {
    throw new Error(
      "open: the headless backend has no option " +
        Object.keys(unknown).join(", "),
    );
  }

  const names = await import("../../apps/headless/mcp/content.ts");
  const { comGameDirIsValid } = await import("../../src/platform/sys.ts");

  const chosen = base === undefined ?
    null :
    names.AGENT_MCP_BASES.find((b) => b === base);
  if (chosen === undefined) {
    throw new Error(
      "open: base is one of " + names.AGENT_MCP_BASES.join(", ") + ", not " +
        JSON.stringify(base),
    );
  }

  const argv: string[] = [];
  const games = game === undefined ? [] : Array.isArray(game) ? game : [game];
  for (const name of games) {
    if (typeof name !== "string" || comGameDirIsValid(name) === false) {
      throw new Error("open: bad game directory " + JSON.stringify(name));
    }
    // the mission packs' own flags also set how the engine plays them
    if (names.MISSION_PACK_FLAGS.includes("-" + name)) {
      argv.push("-" + name);
    } else {
      argv.push("-game", name);
    }
  }
  if (
    Array.isArray(args) === false ||
    (args as unknown[]).some((a) => typeof a !== "string")
  ) {
    throw new Error("open: args is a list of strings");
  }
  argv.push(...args as string[]);
  // what start's default map and the play ops go by
  const content = { base: chosen, argv, gamedirs: [] };

  // The base pak is the session's own build, mounted as a sequence (its
  // folder holds only pak0.pak) so that its folder is the first game
  // directory, the base's own icaro/, as the maps listing and `game` expect.
  // With a game, the game directories are the data folder's icaro/<game>, as
  // they are for -base icaro.
  if (chosen === "icaro") {
    const pak = await build_base(dir);
    if (games.length === 0) {
      return { content, opts: { pak, pakSequence: true, argv, gameDirs: [] } };
    }
    const { GD_ICARO_DIR } = await import(
      "../../src/platform/deno/game_data.ts"
    );
    return {
      content,
      opts: { pak, pakSequence: true, base: GD_ICARO_DIR, argv, gameDirs: [] },
    };
  }
  return { content, opts: names.agent_mcp_headless_options(content) };
}

async function open(options: Record<string, unknown>, dir: string) {
  if (engine !== null) throw new Error("open: the engine is already running");

  const { content, opts } = await headless_options(options, dir);
  const names = await import("../../apps/headless/mcp/content.ts");
  level = names.agent_mcp_content_names(content).level;
  await Dev_SessionOps(
    new URL("src/", ROOT).href,
    ROOT.href,
    (line: string) => record("console", line),
  );
  child = await import("../../apps/headless/mcp/session_child.ts");
  engine = await child.session_child_open({
    content,
    headless: opts,
    serverWorkerEntry: new URL(
      "apps/headless/dev/server_worker_entry.ts",
      ROOT,
    ),
    frames: 10, // quake.rc runs on the first frames
  });
  // the console hook again, the dev ops' own, which hands lines on to the
  // agent's events
  ops().attach();
  table = dev_ops(child);
}

// OPS

// Highest step in one call: agentStep clamps to it, this refuses instead
const MAX_TICS = 72 * 60;

async function map(name: unknown) {
  const from = log.length;
  const state = await ops().map(name);
  if (state === "missing") throw new Error('map: no map "' + name + '"');
  if (state !== "ok") {
    throw new Error(
      'map: "' + name + '" did not start\n' +
        log.slice(from).map((entry) => entry.text).join("\n"),
    );
  }
}

// A value's text, after a call that may have written
function wrote(text: string): string {
  written = true;
  return text;
}

/**
 * The dev child's ops: the play child's, with step taking whole tics only and
 * format json, and the dev ops. Each takes one object and returns its text.
 */
function dev_ops(c: Child): SessionOpTable {
  return {
    ...c.SESSION_OPS,
    start: async (
      e: SessionEngine,
      a: Parameters<Child["SESSION_OPS"]["start"]>[1],
    ) => {
      const text = await c.SESSION_OPS.start(e, a);
      written = false;
      return text;
    },
    step: async (e: SessionEngine, a: DevStep & { truth?: boolean }) => {
      const tics = a.tics ?? 1;
      if (Number.isInteger(tics) === false || tics < 0 || tics > MAX_TICS) {
        throw new Error("step: tics is a whole number from 0 to " + MAX_TICS);
      }
      if (a.format === undefined || a.format === "text") {
        return await c.SESSION_OPS.step(e, a);
      }
      if (a.format !== "json") throw new Error("step: format is text or json");
      const view = { ...c.session_view(e, a), format: "json" as const };
      return JSON.stringify(
        await e.agent.agentStep(c.session_step_action(a), tics, view),
      );
    },
    // play's cmd, answering the console's lines (as the browser child's
    // does) rather than the agent's events of them
    cmd: (_e: SessionEngine, a: { text?: unknown }) => ops().cmd(a.text),
    map: async (_e: SessionEngine, a: { name?: unknown }) => {
      await map(a.name);
      written = false;
      return "ok";
    },
    // A script's: any function of the dev modules, so it may write
    dev: async (
      _e: SessionEngine,
      a: { module?: unknown; fn?: unknown; args?: unknown },
    ) => {
      const rest = a.args ?? [];
      if (Array.isArray(rest) === false) {
        throw new Error("dev: args is a list");
      }
      return wrote(await ops().dev(a.module, a.fn, rest));
    },
    // agent-mcp's dev_read and dev_write: only what the table lists
    // (mcp/dev_calls.ts), checked before any dev module is imported. A write
    // asks devCheckWrite first, where the server runs, whatever the function
    // checks itself (view thaw checks nothing).
    dev_read: async (_e: SessionEngine, a: Record<string, unknown>) => {
      const { module, fn, args } = dev_call_check("read", a);
      return await ops().dev(module, fn, args);
    },
    dev_write: async (_e: SessionEngine, a: Record<string, unknown>) => {
      const { module, fn, args } = dev_call_check("write", a);
      await ops().dev("guard", "devCheckWrite", [
        "dev_write " + module + " " + fn,
      ]);
      written = true; // before it runs: a write that throws may have begun
      return await ops().dev(module, fn, args);
    },
    screenshot: () => {
      throw new Error(
        "screenshot: a headless session has no pixels: open one with backend browser",
      );
    },
    eval: async (_e: SessionEngine, a: { source?: unknown; arg?: unknown }) =>
      wrote(await ops().eval(a.source, "arg" in a ? [a.arg] : [])),
    serverEval: async (
      _e: SessionEngine,
      a: { source?: unknown; arg?: unknown },
    ) => wrote(await ops().serverEval(a.source, "arg" in a ? [a.arg] : [])),
    log: (_e: SessionEngine, a: { since?: unknown }) => {
      const since = a.since ?? 0;
      if (Number.isInteger(since) === false || (since as number) < 0) {
        throw new Error("log: since is a whole number from 0");
      }
      return JSON.stringify({
        next: log.length,
        entries: log.slice(since as number),
      });
    },
  };
}

// THE PROTOCOL

function reply(id: unknown, body: Record<string, unknown>) {
  writeAll(Deno.stdout, JSON.stringify({ id, ...body }) + "\n");
}

let running: unknown = null; // the id of the request running, or null

async function run(line: string, dir: string): Promise<void> {
  let id: unknown = null;
  try {
    const request = JSON.parse(line) as DevRequest;
    id = request.id;
    const { op, args = [] } = request;
    if (op === "close") {
      reply(id, { ok: true, result: null });
      // clock.ts's MessageChannel would keep the event loop alive
      Deno.exit(0);
    }
    if (op === "open") {
      await open((args[0] ?? {}) as Record<string, unknown>, dir);
      reply(id, {
        ok: true,
        result: {
          protocol: SESSION_PROTOCOL,
          profile: "dev",
          next: log.length,
          level,
        },
      });
      return;
    }
    if (engine === null || child === null || table === null) {
      throw new Error(op + ": open the session first");
    }
    ops().hook();
    engine.agent.agentCancel(false);
    running = id;
    try {
      const call = {
        options: args[1],
        progress: (progress: unknown) => reply(undefined, { progress }),
      };
      const result = await child.session_child_run(
        engine,
        op,
        args[0],
        table,
        call,
      );
      if (written === true) result.written = true;
      reply(id, { ok: true, result });
    } finally {
      running = null;
      engine.agent.agentCancel(false);
    }
  } catch (err) {
    const ran = (err as { ran?: unknown }).ran;
    reply(id, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ...(typeof ran === "number" ? { ran } : {}),
    });
  }
}

if (import.meta.main) {
  const dir = Deno.args[0];
  // Requests run one at a time, in order, but stdin is read meanwhile: a
  // cancel stops the request running at its next tic, so it isn't queued
  let queue = Promise.resolve();
  for await (const line of dev_lines(Deno.stdin.readable)) {
    if (line === "") continue;
    let request: { op?: unknown; args?: unknown[] } | null = null;
    try {
      request = JSON.parse(line);
    } catch {
      // run replies with the error
    }
    if (request !== null && request.op === "cancel") {
      // set by run, which TypeScript doesn't see from here
      const e = engine as SessionEngine | null;
      if (e !== null && running !== null && request.args?.[0] === running) {
        e.agent.agentCancel();
      }
      continue;
    }
    queue = queue.then(() => run(line, dir));
  }
  await queue;
  Deno.exit(0);
}

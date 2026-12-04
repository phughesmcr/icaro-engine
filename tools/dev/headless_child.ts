/**
 * The headless backend's child (session.ts): one engine on
 * server/headless_host.ts, in lockstep, answering the session protocol on its
 * pipes. Its storage is in memory, so every session starts fresh. Web-only: no
 * C counterpart.
 *
 *   headless_child.ts <the session's temporary folder>
 */

import { Console } from "node:console";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { dev_lines, type DevLogEntry, type DevRequest } from "./session.ts";

// Highest step in one call: Agent_Step clamps to it, this refuses instead
const MAX_TICS = 72 * 60;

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

/** eval's load: an engine module by its path from the repository root */
function load(path: string) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) === true) {
    throw new Error("load takes a path in the repository, not a URL: " + path);
  }
  const url = new URL(path.replace(/^\/+/, ""), ROOT);
  if (url.href.startsWith(ROOT.href) === false) {
    throw new Error("load: " + path + " is outside the repository");
  }
  return import(url.href);
}

type Engine = {
  agent: typeof import("../../src/games/quake/agent.ts");
  client: typeof import("../../src/core/client/client.ts");
  cmd: typeof import("../../src/core/cmd.ts");
  console: typeof import("../../src/core/console.ts");
  guard: typeof import("../../src/app/dev/guard.ts");
  pak: typeof import("../../src/core/pak.ts");
  server: typeof import("../../src/core/server/server.ts");
  tap: (text: string) => void;
};

let engine: Engine | null = null;

// The base pak, built from this checkout's base/ into the session's folder, so
// base: "icaro" needs no task run first and shows the sources as they are
async function build_base(dir: string): Promise<string> {
  const { Base_Build, Base_Progs } = await import("../base/build.js");
  const { Base_ReadSources } = await import("../base/sources.js");
  const sources = Base_ReadSources(fileURLToPath(new URL("base", ROOT)));
  await Deno.mkdir(dir + "/id1");
  const pak = dir + "/id1/pak0.pak";
  await Deno.writeFile(pak, Base_Build(sources, Base_Progs(sources)));
  return pak;
}

// session.ts DevOpenOptions to headless_init's options
async function headless_options(options: Record<string, unknown>, dir: string) {
  const { backend: _backend, base, game, args = [], ...unknown } = options;
  if (Object.keys(unknown).length > 0) {
    throw new Error(
      "open: the headless backend has no option " +
        Object.keys(unknown).join(", "),
    );
  }

  const mcp = await import("../../server/agent_mcp.ts");
  const { COM_GameDirIsValid } = await import("../../src/core/common.ts");

  const chosen = base === undefined ?
    null :
    mcp.AGENT_MCP_BASES.find((b) => b === base);
  if (chosen === undefined) {
    throw new Error(
      "open: base is one of " + mcp.AGENT_MCP_BASES.join(", ") + ", not " +
        JSON.stringify(base),
    );
  }

  const argv: string[] = [];
  const games = game === undefined ? [] : Array.isArray(game) ? game : [game];
  for (const name of games) {
    if (typeof name !== "string" || COM_GameDirIsValid(name) === false) {
      throw new Error("open: bad game directory " + JSON.stringify(name));
    }
    // the mission packs' own flags also set how the engine plays them
    if (name === "rogue" || name === "hipnotic" || name === "quoth") {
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

  // The base pak is the session's own build. With a game, the game
  // directories are the data folder's icaro/<game>, as they are for -base
  // icaro, and the base is mounted as a sequence (its folder holds only
  // pak0.pak) so that its folder is the first game directory, id1's, as the
  // maps listing expects. Without one, only the built pak is mounted.
  if (chosen === "icaro") {
    const pak = await build_base(dir);
    if (games.length === 0) return { pak, pak_sequence: false, argv };
    const { GD_ICARO_DIR } = await import("../../server/game_data.ts");
    return { pak, pak_sequence: true, base: GD_ICARO_DIR, argv };
  }
  return mcp.agent_mcp_headless_options({
    base: chosen,
    argv,
    gamedirs: [],
  });
}

async function open(options: Record<string, unknown>, dir: string) {
  if (engine !== null) throw new Error("open: the engine is already running");

  const opts = await headless_options(options, dir);
  const con = await import("../../src/core/console.ts");
  const agent = await import("../../src/games/quake/agent.ts");
  const headless = await import("../../server/headless_host.ts");

  // The console has one hook. Every line goes to the log, and on to the
  // agent's events once it is attached.
  let partial = "";
  let attached = false;
  const tap = (text: string) => {
    if (attached === true) agent.Agent_ConsoleHook(text);
    partial += agent.Agent_CleanText(text);
    const end = partial.lastIndexOf("\n");
    if (end < 0) return;
    record("console", partial.slice(0, end));
    partial = partial.slice(end + 1);
  };
  con.Con_SetAgentHook(tap);

  await headless.headless_init(opts);
  // quake.rc runs on the first frames
  for (let i = 0; i < 10; i++) {
    headless.headless_frame();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  agent.Agent_Attach("lockstep");
  attached = true;
  con.Con_SetAgentHook(tap);

  engine = {
    agent,
    client: await import("../../src/core/client/client.ts"),
    cmd: await import("../../src/core/cmd.ts"),
    console: con,
    guard: await import("../../src/app/dev/guard.ts"),
    pak: await import("../../src/core/pak.ts"),
    server: await import("../../src/core/server/server.ts"),
    tap,
  };
}

// OPS

async function map(e: Engine, name: unknown) {
  if (typeof name !== "string" || /^[^"\s;]+$/.test(name) === false) {
    throw new Error("map: bad map name " + JSON.stringify(name));
  }
  // checked before the running game ends
  if (await e.pak.COM_EnsureFile("maps/" + name + ".bsp") !== true) {
    throw new Error('map: no map "' + name + '"');
  }
  const from = log.length;
  // so that the level counts as loaded only once the new one is
  e.cmd.Cmd_ExecuteString("disconnect", e.cmd.src_command);
  await e.agent.Agent_Command("map " + name);
  const { sv } = e.server;
  if (
    sv.active !== true || sv.name.toLowerCase() !== name.toLowerCase() ||
    e.client.cls.signon !== e.client.SIGNONS
  ) {
    throw new Error(
      'map: "' + name + '" did not start\n' +
        log.slice(from).map((entry) => entry.text).join("\n"),
    );
  }
}

async function run(
  op: string,
  args: unknown[],
  dir: string,
): Promise<unknown> {
  if (op === "open") {
    return await open((args[0] ?? {}) as Record<string, unknown>, dir);
  }
  const e = engine;
  if (e === null) throw new Error(op + ": open the session first");
  // again each time: Agent_Detach and Agent_Attach take the hook
  e.console.Con_SetAgentHook(e.tap);

  switch (op) {
    case "map":
      return await map(e, args[0]);
    case "cmd": {
      const from = log.length;
      await e.agent.Agent_Command(args[0]);
      return log.slice(from).filter((entry) => entry.kind === "console")
        .map((entry) => entry.text).join("\n");
    }
    case "step": {
      const tics = args[0] as number;
      if (Number.isInteger(tics) === false || tics < 0 || tics > MAX_TICS) {
        throw new Error("step: tics is a whole number from 0 to " + MAX_TICS);
      }
      return await e.agent.Agent_Step(
        (args[1] ?? {}) as Record<string, unknown>,
        tics,
      );
    }
    case "dev": {
      const [module, fn, ...rest] = args;
      if (typeof module !== "string" || /^[a-z0-9_]+$/.test(module) !== true) {
        throw new Error("dev: bad module name " + JSON.stringify(module));
      }
      const mod = await import(
        new URL("src/app/dev/" + module + ".ts", ROOT).href
      );
      if (
        typeof fn !== "string" || Object.hasOwn(mod, fn) === false ||
        typeof mod[fn] !== "function"
      ) {
        throw new Error(
          "dev: " + module + " exports no function " + JSON.stringify(fn),
        );
      }
      return await mod[fn](...rest);
    }
    case "eval": {
      e.guard.Dev_CheckWrite("eval");
      const fn = (0, eval)("(" + args[0] + "\n)");
      if (typeof fn !== "function") {
        throw new Error("eval takes a function");
      }
      return await fn(load, args[1]);
    }
    case "mark":
      return log.length;
    case "log":
      return log.slice((args[0] ?? 0) as number);
    default:
      throw new Error("unknown op " + JSON.stringify(op));
  }
}

function reply(id: number, body: Record<string, unknown>) {
  writeAll(Deno.stdout, JSON.stringify({ id, ...body }) + "\n");
}

if (import.meta.main) {
  const dir = Deno.args[0];
  for await (const line of dev_lines(Deno.stdin.readable)) {
    if (line === "") continue;
    const { id, op, args } = JSON.parse(line) as DevRequest;
    if (op === "close") {
      reply(id, { ok: true, result: null });
      break;
    }
    try {
      const result = await run(op, args, dir);
      reply(id, { ok: true, result: result === undefined ? null : result });
    } catch (err) {
      reply(id, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // agent_clock.ts's MessageChannel would keep the event loop alive
  Deno.exit(0);
}

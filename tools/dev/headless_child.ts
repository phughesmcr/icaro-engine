/**
 * The headless backend's child (apps/headless/mcp/sessions.ts): one engine on
 * apps/headless/host.ts, in lockstep, answering the session protocol on its
 * pipes. Its storage is in memory, so every session starts fresh. Web-only: no
 * C counterpart.
 *
 *   headless_child.ts <the session's temporary folder>
 */

import { Console } from "node:console";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  dev_lines,
  type DevLogEntry,
  type DevRequest,
} from "../../apps/headless/mcp/sessions.ts";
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
  step(action: unknown, tics: unknown, opts: unknown): Promise<unknown>;
  dev(module: unknown, fn: unknown, rest: unknown[]): Promise<string>;
  eval(source: unknown, rest: unknown[]): Promise<string>;
  serverEval(source: unknown, rest: unknown[]): Promise<string>;
};
const ops = () => (globalThis as unknown as { __icaroDev: Ops }).__icaroDev;

let opened = false;

// The base pak, built from this checkout's content/base/ into the session's folder, so
// base: "icaro" needs no task run first and shows the sources as they are
async function build_base(dir: string): Promise<string> {
  const { Base_Build, Base_Progs } = await import(
    "../../content/base/gen/build.js"
  );
  const { Base_ReadSources } = await import(
    "../../content/base/gen/sources.js"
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

  const content = await import("../../apps/headless/mcp/content.ts");
  const { comGameDirIsValid } = await import("../../src/platform/sys.ts");

  const chosen = base === undefined ?
    null :
    content.AGENT_MCP_BASES.find((b) => b === base);
  if (chosen === undefined) {
    throw new Error(
      "open: base is one of " + content.AGENT_MCP_BASES.join(", ") + ", not " +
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
    if (content.MISSION_PACK_FLAGS.includes("-" + name)) {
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

  // The base pak is the session's own build, mounted as a sequence (its
  // folder holds only pak0.pak) so that its folder is the first game
  // directory, the base's own icaro/, as the maps listing and `game` expect.
  // With a game, the game directories are the data folder's icaro/<game>, as
  // they are for -base icaro.
  if (chosen === "icaro") {
    const pak = await build_base(dir);
    if (games.length === 0) return { pak, pakSequence: true, argv };
    const { GD_ICARO_DIR } = await import(
      "../../src/platform/deno/game_data.ts"
    );
    return { pak, pakSequence: true, base: GD_ICARO_DIR, argv };
  }
  return content.agent_mcp_headless_options({
    base: chosen,
    argv,
    gamedirs: [],
  });
}

async function open(options: Record<string, unknown>, dir: string) {
  if (opened === true) throw new Error("open: the engine is already running");

  const opts = await headless_options(options, dir);
  await Dev_SessionOps(
    new URL("src/", ROOT).href,
    ROOT.href,
    (line: string) => record("console", line),
  );
  const headless = await import("../../apps/headless/host.ts");
  const { contentGame } = await import("../../src/games/client_registry.ts");

  const { joinMenuPorts } = await import("../../src/ui/menu/join.ts");

  await headless.headlessInit(contentGame, {
    ...opts,
    menuPorts: joinMenuPorts,
    serverWorker: true,
    serverWorkerEntry: new URL(
      "apps/headless/dev/server_worker_entry.ts",
      ROOT,
    ),
  });
  const agent = await import("../../apps/headless/agent/api.ts");
  agent.agentServerLink(headless.headlessServerWorker());
  // quake.rc runs on the first frames
  for (let i = 0; i < 10; i++) {
    headless.headlessFrame();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  ops().attach();

  opened = true;
}

// OPS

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

async function run(
  op: string,
  args: unknown[],
  dir: string,
): Promise<unknown> {
  if (op === "open") {
    return await open((args[0] ?? {}) as Record<string, unknown>, dir);
  }
  if (opened === false) throw new Error(op + ": open the session first");
  ops().hook();

  switch (op) {
    case "map":
      return await map(args[0]);
    case "cmd":
      return await ops().cmd(args[0]);
    case "step":
      return await ops().step(args[1] ?? {}, args[0], args[2] ?? {});
    case "dev":
      return JSON.parse(await ops().dev(args[0], args[1], args.slice(2)));
    case "eval":
      return JSON.parse(await ops().eval(args[0], args.slice(1, 2)));
    case "serverEval":
      return JSON.parse(await ops().serverEval(args[0], args.slice(1, 2)));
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
  // clock.ts's MessageChannel would keep the event loop alive
  Deno.exit(0);
}

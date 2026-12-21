// Origin: Icaro
//
// The play session child: one headless game (apps/headless/host.ts) in
// lockstep, serving the play operations (start, step, goto, turn_to, attack,
// observe, cmd, key, menu) one JSON object per line on its pipes. Each process
// runs one game, because sv, cl and qcvm are module globals and headlessInit
// runs once. Web-only addition: no C counterpart. docs/design/agent-mcp.md has
// the plan this is part of.
//
//   deno run --no-prompt --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE apps/headless/mcp/session_child.ts
//
// The protocol is apps/headless/mcp/sessions.ts's, which the dev backends speak:
//
//   parent: {"id": 1, "op": "open", "args": [content]}
//   child:  {"id": 1, "ok": true, "result": {"protocol": 1}}
//   parent: {"id": 2, "op": "step", "args": [{"tics": 10}]}
//   child:  {"id": 2, "ok": true, "result": {"text": "...", "tic": 10, "hash": "..."}}
//           {"id": 3, "ok": false, "error": "message"}
//
// open comes first, once, with the content (mcp/content.ts AgentMcpContent),
// which is checked here as agent_mcp_parse_args checks a command line. Then the
// ops of SESSION_OPS, each with its tool's arguments, and close, after whose
// reply the child exits. It also exits when its stdin ends. Only replies go to
// stdout; everything the engine prints goes to stderr.
//
// {"op": "cancel", "args": [id]} has no reply: it stops request id, if it is
// still running, at its next tic (step, goto, attack), and the request then
// fails with "cancelled". start, cmd and the other ops don't stop: the
// parent kills a child that doesn't answer soon after (agent_mcp.ts).
//
// The arguments are the MCP tools' (agent_mcp.ts checks them against its
// schemas and starts a child per session, through sessions.ts play_open, with
// PLAY_BACKENDS's flags). session_child_open and session_child_run also run
// the ops in a test's own process (tests/support/agent_mcp_client.ts
// local_open).
//
// Determinism: start with a seed seeds the server's gameplay randomness
// (sysSetRandomSeed, and the server Worker's own generator) and replaces the
// clock with a virtual one that advances one tic per frame
// (sysSetClockOverride). The same seed, map, skill and calls then give the same
// state: every result carries the tics since start and a hash of the server's
// state (agentStateHashNow) to compare.
//
// Fair play: the map tier and truth: true read the server's state or geometry
// the player can't see, so an op that asks for either is refused unless a
// local server runs (sv.active); a truth left out is simply off then. The check
// runs here, in session_child_run, for every op. No bot joins a public room:
// headlessInit registers no remote transports, and the child has no network.

import type { AgentAction } from "../agent/api.ts";
import { ATTACK_DEFAULT_TICS, GOTO_DEFAULT_TICS } from "../agent/limits.ts";
import {
  agent_mcp_content_names,
  agent_mcp_headless_options,
  agent_mcp_parse_args,
  type AgentMcpContent,
} from "./content.ts";

/** open's result; a parent refuses a child that answers another */
export const SESSION_PROTOCOL = 1;

/** The engine modules the ops call, loaded by session_child_open. */
export type SessionEngine = {
  agent: typeof import("../agent/api.ts");
  sys: typeof import("../../../src/platform/sys.ts");
  cmd: typeof import("../../../src/console/cmd.ts");
  cmdState: typeof import("../../../src/console/cmd_state.ts");
  pak: typeof import("../../../src/fs/game_files.ts");
  content: AgentMcpContent;
};

/** An op's result: its text, the tics since start and the state hash. */
export type SessionResult = { text: string; tic: number; hash: string };

/** session_child_open's options */
export type SessionOpenOptions = {
  content: AgentMcpContent;
  // The server Worker's entry; the dev child passes its own
  serverWorkerEntry?: URL;
};

// Virtual clock origin, seconds (any constant works; it only has to be the
// same on every seeded start)
const CLOCK_BASE = 1;

let opened = false;
let game_origin = 0; // agentTics() when the current game started

/**
 * Loads the engine and starts the headless host in lockstep. A process runs
 * one game, so it throws when called twice.
 */
export async function session_child_open(
  options: SessionOpenOptions,
): Promise<SessionEngine> {
  if (opened === true) throw new Error("open: the game is already running");
  opened = true;
  const headless = await import("../host.ts");
  const { contentGame } = await import(
    "../../../src/games/client_registry.ts"
  );
  const { joinMenuPorts } = await import("../../../src/ui/menu/join.ts");
  await headless.headlessInit(contentGame, {
    ...agent_mcp_headless_options(options.content),
    menuPorts: joinMenuPorts,
    serverWorker: true,
    serverWorkerEntry: options.serverWorkerEntry ??
      new URL("../agent/server_worker_entry.ts", import.meta.url),
  });
  const e: SessionEngine = {
    agent: await import("../agent/api.ts"),
    pak: await import("../../../src/fs/game_files.ts"),
    sys: await import("../../../src/platform/sys.ts"),
    cmd: await import("../../../src/console/cmd.ts"),
    cmdState: await import("../../../src/console/cmd_state.ts"),
    content: options.content,
  };
  e.agent.agentServerLink(headless.headlessServerWorker());
  e.agent.agentAttach("lockstep");
  return e;
}

// OPS

type View = { ents?: number; map?: number };
type Args = Record<string, unknown>;

const view = (args: View) => ({ ents: args.ents ?? 10, map: args.map ?? 0 });

/**
 * Seeds before the map loads, after the old game is gone, so the load and
 * everything after it draw from the seeded generator and the virtual clock.
 * Without a seed, both go back to the engine's defaults.
 */
async function start(
  e: SessionEngine,
  args: { map?: string; skill?: number; seed?: number },
): Promise<string> {
  const map = args.map ?? agent_mcp_content_names(e.content).level;
  // Check the map before ending the running game
  if (await e.pak.comEnsureFile("maps/" + map + ".bsp") !== true) {
    throw new Error('no map "' + map + '"');
  }

  e.cmd.cmdExecuteString("disconnect", e.cmdState.srcCommand);
  game_origin = e.agent.agentTics();
  if (args.seed !== undefined) {
    e.sys.sysSetRandomSeed(args.seed);
    const origin = game_origin;
    e.sys.sysSetClockOverride(() =>
      CLOCK_BASE + (e.agent.agentTics() - origin) * e.agent.AGENT_TIC
    );
  } else {
    e.sys.sysSetRandomSeed(null);
    e.sys.sysSetClockOverride(null);
  }

  // a Worker's server draws from its own generator
  await e.agent.agentServerWorker()?.probe("seed", args.seed ?? null);

  return await e.agent.agentNewGame(map, args.skill ?? 1);
}

function step(e: SessionEngine, args: AgentAction & View & { tics?: number }) {
  const action: AgentAction = {};
  if (args.buttons !== undefined) action.buttons = args.buttons;
  if (args.yaw !== undefined) action.yaw = args.yaw;
  if (args.pitch !== undefined) action.pitch = args.pitch;
  if (args.face !== undefined) action.face = args.face;
  if (args.impulse !== undefined) action.impulse = args.impulse;
  if (args.hold !== undefined) action.hold = args.hold;
  return e.agent.agentStep(action, args.tics ?? 1, view(args));
}

function goto(
  e: SessionEngine,
  args: View & {
    id?: number;
    pos?: number[];
    max_tics?: number;
    stop_on_damage?: boolean;
    stop_on_enemy?: boolean;
  },
) {
  const target = args.id ?? args.pos;
  if (
    target === undefined ||
    (args.id !== undefined) === (args.pos !== undefined)
  ) {
    throw new Error("goto takes id or pos (one of them)");
  }
  return e.agent.agentGoto(target, {
    max_tics: args.max_tics ?? GOTO_DEFAULT_TICS,
    stop_on_damage: args.stop_on_damage !== false,
    stop_on_enemy: args.stop_on_enemy !== false,
    ...view(args),
  });
}

function turn_to(e: SessionEngine, args: View & { id?: number; yaw?: number }) {
  const target = args.id ??
    (args.yaw !== undefined ? { yaw: args.yaw } : undefined);
  if (
    target === undefined ||
    (args.id !== undefined) === (args.yaw !== undefined)
  ) {
    throw new Error("turn_to takes id or yaw (one of them)");
  }
  return e.agent.agentTurnTo(target, view(args));
}

function attack(
  e: SessionEngine,
  args: View & { id: number; max_tics?: number; stop_on_enemy?: boolean },
) {
  return e.agent.agentAttack(args.id, {
    max_tics: args.max_tics ?? ATTACK_DEFAULT_TICS,
    stop_on_enemy: args.stop_on_enemy !== false,
    ...view(args),
  });
}

function observe(e: SessionEngine, args: View & { truth?: boolean }) {
  return e.agent.agentObserve({
    ents: args.ents ?? 10,
    truth: args.truth !== false,
    map: args.map ?? 0,
  });
}

async function cmd(e: SessionEngine, args: { text: string }) {
  const out = await e.agent.agentCommand(args.text);
  return out !== "" ? out : "(no output)";
}

/**
 * The play operations, by tool name. Each takes its tool's arguments and
 * returns the observation's text; session_child_run adds the gate and the
 * tic count and hash.
 */
export const SESSION_OPS = {
  start,
  step,
  goto,
  turn_to,
  attack,
  observe,
  cmd,
  key: (e: SessionEngine, args: { name: string; count?: number }) =>
    e.agent.agentKey(args.name, args.count ?? 1),
  menu: (e: SessionEngine, args: { label: string }) =>
    e.agent.agentMenuSelect(args.label),
} as const;

export type SessionOp = keyof typeof SESSION_OPS;

/** A table of ops, as SESSION_OPS; the dev child passes one with its own added */
export type SessionOpTable = Readonly<
  Record<string, (e: SessionEngine, args: never) => Promise<string> | string>
>;

// The fair-play gate (see the header). start's map is a name, not a size
function require_server(e: SessionEngine, args: Args): void {
  if (e.agent.agentServerActive()) return;
  const { map, truth } = args;
  const tier = truth === true ?
    "truth" :
    typeof map === "number" && map > 0 ?
    "the map tier" :
    null;
  if (tier !== null) {
    throw new Error(tier + " needs a local server: use the start tool");
  }
}

/**
 * Runs an op of the table after the fair-play gate, and returns its text with
 * the tics since start and the state hash ("" when there is no server to
 * hash). The arguments are one object, or none.
 */
export async function session_child_run(
  e: SessionEngine,
  op: string,
  args: unknown,
  ops: SessionOpTable = SESSION_OPS,
): Promise<SessionResult> {
  if (Object.hasOwn(ops, op) === false) {
    throw new Error("unknown op " + JSON.stringify(op));
  }
  if (
    args !== undefined &&
    (typeof args !== "object" || args === null || Array.isArray(args))
  ) {
    throw new Error(op + ": the arguments are one object");
  }
  const a = (args ?? {}) as Args;
  require_server(e, a);
  const run = ops[op] as (
    e: SessionEngine,
    args: Args,
  ) => Promise<string> | string;
  const text = await run(e, a);
  const hash = await e.agent.agentStateHashNow();
  return { text, tic: e.agent.agentTics() - game_origin, hash };
}

// THE PROCESS

/** The content open sends, checked as agent_mcp_parse_args checks argv. */
async function session_content(value: unknown): Promise<AgentMcpContent> {
  const strings = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((s) => typeof s === "string");
  const c = (value ?? {}) as Partial<Record<keyof AgentMcpContent, unknown>>;
  if (
    typeof value !== "object" || value === null ||
    (c.base !== null && typeof c.base !== "string") ||
    strings(c.argv) === false || strings(c.gamedirs) === false
  ) {
    throw new Error("open: content is {base, argv, gamedirs}");
  }
  return await agent_mcp_parse_args([
    ...(c.base !== null ? ["-base", c.base as string] : []),
    ...c.argv as string[],
    ...(c.gamedirs as string[]).flatMap((name) => ["-gamedir", name]),
  ]);
}

async function serve(): Promise<void> {
  const { Console } = await import("node:console");
  const process = (await import("node:process")).default;
  const { TextLineStream } = await import("@std/streams/text-line-stream");
  // stdout carries only replies, so the whole console goes to stderr, before
  // the engine loads
  globalThis.console = new Console({
    stdout: process.stderr,
    stderr: process.stderr,
    colorMode: false,
  });

  const encoder = new TextEncoder();
  const reply = (id: unknown, body: Record<string, unknown>) => {
    const bytes = encoder.encode(JSON.stringify({ id, ...body }) + "\n");
    for (let n = 0; n < bytes.length;) {
      n += Deno.stdout.writeSync(bytes.subarray(n));
    }
  };

  // Requests run one at a time, in order, but stdin is read meanwhile: a
  // cancel stops the request running at its next tic, so it isn't queued
  let e = null as SessionEngine | null; // set by run, read by the reader
  let running: unknown = null; // the id of the request running, or null
  const run = async (line: string) => {
    let id: unknown = null;
    try {
      const request = JSON.parse(line) as {
        id: number;
        op: string;
        args?: unknown[];
      };
      id = request.id;
      const { op, args = [] } = request;
      if (op === "close") {
        reply(id, { ok: true, result: null });
        Deno.exit(0);
      }
      if (op === "open") {
        const content = await session_content(args[0]);
        e = await session_child_open({ content });
        reply(id, { ok: true, result: { protocol: SESSION_PROTOCOL } });
        return;
      }
      if (e === null) throw new Error(op + ": open the session first");
      e.agent.agentCancel(false);
      running = id;
      try {
        reply(id, {
          ok: true,
          result: await session_child_run(e, op, args[0]),
        });
      } finally {
        running = null;
        e.agent.agentCancel(false);
      }
    } catch (err) {
      reply(id, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
  let queue = Promise.resolve();
  const lines = Deno.stdin.readable.pipeThrough(new TextDecoderStream())
    .pipeThrough(new TextLineStream());
  for await (const line of lines) {
    if (line === "") continue;
    // {"op": "cancel", "args": [id]}: no reply; a request no longer running
    // (it answered before the cancel came) is left alone
    let request: { op?: unknown; args?: unknown[] } | null = null;
    try {
      request = JSON.parse(line);
    } catch {
      // run replies with the error
    }
    if (request !== null && request.op === "cancel") {
      const target = request.args?.[0];
      if (e !== null && running !== null && target === running) {
        e.agent.agentCancel();
      }
      continue;
    }
    queue = queue.then(() => run(line));
  }
  await queue;
  // clock.ts's MessageChannel would keep the event loop alive
  Deno.exit(0);
}

if (import.meta.main) await serve();

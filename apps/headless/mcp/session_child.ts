// Origin: Icaro
//
// The play session child: one headless game (apps/headless/host.ts) in
// lockstep, serving the play operations (start, step, goto, turn_to, attack,
// observe, cmd, key, menu) one JSON object per line on its pipes. Each process
// runs one game, because sv, cl and qcvm are module globals and headlessInit
// runs once. Web-only addition: no C counterpart. docs/design/agent-mcp.md has
// the plan this is part of.
//
//   deno run --no-prompt --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE apps/headless/mcp/session_child.ts [--benchmark]
//
// --benchmark (BENCHMARK_FLAG, which sessions.ts's fixed table adds for the
// benchmark profile) puts the child in benchmark mode for its whole life; no
// request can change it. open's reply names the profile.
//
// The protocol is apps/headless/mcp/sessions.ts's, which the dev backends speak:
//
//   parent: {"id": 1, "op": "open", "args": [content]}
//   child:  {"id": 1, "ok": true, "result": {"protocol": 1, "profile": "play"}}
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
// the player can't see. truth is off unless an op asks for it, and an op that
// asks for either is refused unless a local server runs (sv.active). The check
// runs here, in session_child_run, for every op. No bot joins a public room:
// headlessInit registers no remote transports, and the child has no network.
//
// Benchmark (docs/wiki/agent.md): raw input, the menus and the observation,
// with nothing a player couldn't see. Only BENCHMARK_OPS run (no goto,
// turn_to, attack or cmd); truth: true and the map tier are refused even with
// a local server; the entity list has only what is in the player's line of
// sight, past walls and brush entities (seen). key refuses the console keys, a
// key bound to toggleconsole and any key but escape while the console takes
// the keys, and key and menu refuse the Options menu's "Go to console". Each
// refusal is an error that names the profile, so a client that writes to the
// child's pipes directly is refused too. Impulses are raw input: a QuakeC
// cheat sent as one (id's impulse 9) is not refused.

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

/** The rules a child plays by: play's, or benchmark's stricter ones */
export type SessionProfile = "play" | "benchmark";

/** The child's argument for benchmark mode (sessions.ts's table passes it) */
export const BENCHMARK_FLAG = "--benchmark";

/** The engine modules the ops call, loaded by session_child_open. */
export type SessionEngine = {
  agent: typeof import("../agent/api.ts");
  sys: typeof import("../../../src/platform/sys.ts");
  cmd: typeof import("../../../src/console/cmd.ts");
  cmdState: typeof import("../../../src/console/cmd_state.ts");
  pak: typeof import("../../../src/fs/game_files.ts");
  // benchmark's key and menu checks
  editor: typeof import("../../../src/console/keys/editor.ts");
  bindings: typeof import("../../../src/console/keys/bindings.ts");
  console: typeof import("../../../src/console/console.ts");
  content: AgentMcpContent;
  profile: SessionProfile;
};

/** An op's result: its text, the tics since start and the state hash. */
export type SessionResult = { text: string; tic: number; hash: string };

/** session_child_open's options */
export type SessionOpenOptions = {
  content: AgentMcpContent;
  // The server Worker's entry; the dev child passes its own
  serverWorkerEntry?: URL;
  profile?: SessionProfile; // default play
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
    editor: await import("../../../src/console/keys/editor.ts"),
    bindings: await import("../../../src/console/keys/bindings.ts"),
    console: await import("../../../src/console/console.ts"),
    content: options.content,
    profile: options.profile ?? "play",
  };
  e.agent.agentServerLink(headless.headlessServerWorker());
  e.agent.agentAttach("lockstep");
  return e;
}

// OPS

type View = { ents?: number; map?: number; truth?: boolean };
type Args = Record<string, unknown>;

// What an observation reports: truth only when asked for (play), and in
// benchmark only what is in sight (benchmark_gate refuses truth first)
const facts = (e: SessionEngine, args: { truth?: boolean }) => ({
  truth: args.truth === true,
  seen: e.profile === "benchmark",
});
const view = (e: SessionEngine, args: View) => ({
  ents: args.ents ?? 10,
  map: args.map ?? 0,
  ...facts(e, args),
});

/**
 * Seeds before the map loads, after the old game is gone, so the load and
 * everything after it draw from the seeded generator and the virtual clock.
 * Without a seed, both go back to the engine's defaults.
 */
async function start(
  e: SessionEngine,
  args: { map?: string; skill?: number; seed?: number; truth?: boolean },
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

  return await e.agent.agentNewGame(
    map,
    args.skill ?? 1,
    false,
    facts(e, args),
  );
}

function step(e: SessionEngine, args: AgentAction & View & { tics?: number }) {
  const action: AgentAction = {};
  if (args.buttons !== undefined) action.buttons = args.buttons;
  if (args.yaw !== undefined) action.yaw = args.yaw;
  if (args.pitch !== undefined) action.pitch = args.pitch;
  if (args.face !== undefined) action.face = args.face;
  if (args.impulse !== undefined) action.impulse = args.impulse;
  if (args.hold !== undefined) action.hold = args.hold;
  return e.agent.agentStep(action, args.tics ?? 1, view(e, args));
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
    ...view(e, args),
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
  return e.agent.agentTurnTo(target, view(e, args));
}

function attack(
  e: SessionEngine,
  args: View & { id: number; max_tics?: number; stop_on_enemy?: boolean },
) {
  return e.agent.agentAttack(args.id, {
    max_tics: args.max_tics ?? ATTACK_DEFAULT_TICS,
    stop_on_enemy: args.stop_on_enemy !== false,
    ...view(e, args),
  });
}

function observe(e: SessionEngine, args: View) {
  return e.agent.agentObserve(view(e, args));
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

// BENCHMARK

const BENCHMARK = "not in the benchmark profile";

// The Options menu's row that opens the console (src/ui/menu/options.ts)
const CONSOLE_ROW = "options.console";

// The open menu's row that agentMenuSelect would pick for label, or null
function menu_row(e: SessionEngine, label: string): string | null {
  const open = e.agent.agentMenu();
  if (open === null) return null;
  const want = label.toLowerCase();
  const row = open.rows.find((r) => r.id.toLowerCase() === want) ??
    open.rows.find((r) => r.label.toLowerCase() === want) ??
    open.rows.find((r) => r.label.toLowerCase().includes(want));
  return row?.id ?? null;
}

// After a key or menu: a console that opened anyway is closed, and refused
function console_closed(e: SessionEngine, op: string, text: string): string {
  if (e.agent.agentUI().focus !== "console") return text;
  e.console.conToggleConsoleF();
  throw new Error(op + ": the console is " + BENCHMARK + "; it was closed");
}

// key, refusing the console: its keys, a key bound to toggleconsole, and any
// key but escape while the console takes the keys (also with no game, when it
// is forced up). One press at a time, each checked.
function benchmark_key(
  e: SessionEngine,
  args: { name: string; count?: number },
): string {
  const { name } = args;
  const code = Object.hasOwn(e.agent.AGENT_KEYS, name) ?
    e.agent.AGENT_KEYS[name] :
    typeof name === "string" && name.length === 1 ?
    name.toLowerCase().charCodeAt(0) :
    null;
  const bound = code !== null ? e.bindings.keyGetBinding(code) : null;
  if (
    name === "`" || name === "~" ||
    (bound !== null &&
      bound.trimStart().toLowerCase().startsWith("toggleconsole"))
  ) {
    throw new Error(
      "key " + JSON.stringify(name) + ": the console is " + BENCHMARK,
    );
  }
  // as agentKey clamps it
  const count = Math.max(1, Math.min(64, Math.floor(Number(args.count) || 1)));
  let text = "";
  for (let i = 0; i < count; i++) {
    if (name !== "escape" && e.editor.keyIsConsoleActive()) {
      throw new Error(
        "key " + JSON.stringify(name) + ": the console is " + BENCHMARK +
          " (escape opens the menu; start begins a game)",
      );
    }
    const open = name === "enter" ? e.agent.agentMenu() : null;
    if (open !== null && open.rows[open.cursor]?.id === CONSOLE_ROW) {
      throw new Error("key enter: Go to console is " + BENCHMARK);
    }
    text = console_closed(e, "key", e.agent.agentKey(name, 1));
  }
  return text;
}

function benchmark_menu(e: SessionEngine, args: { label: string }): string {
  if (menu_row(e, String(args.label)) === CONSOLE_ROW) {
    throw new Error("menu: Go to console is " + BENCHMARK);
  }
  return console_closed(e, "menu", e.agent.agentMenuSelect(args.label));
}

/**
 * The benchmark profile's operations: the observation and raw input, with
 * play's start, step and observe (view gives them seen) and key and menu
 * without the console. No goto, turn_to, attack or cmd.
 */
export const BENCHMARK_OPS = {
  start,
  step,
  observe,
  key: benchmark_key,
  menu: benchmark_menu,
} as const;

// Benchmark's gate, before an op runs: the op is one of BENCHMARK_OPS, and it
// asks for no truth and no map tier, with a local server or without
function benchmark_gate(op: string, args: Args): void {
  if (Object.hasOwn(BENCHMARK_OPS, op) === false) {
    throw new Error(
      op + " is " + BENCHMARK + " (it has " +
        Object.keys(BENCHMARK_OPS).join(", ") + ")",
    );
  }
  if (args.truth !== undefined && args.truth !== false) {
    throw new Error(op + ": truth is " + BENCHMARK);
  }
  // start's map is a name, not a size
  if (typeof args.map === "number" && args.map !== 0) {
    throw new Error(op + ": the map tier is " + BENCHMARK);
  }
}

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
 * hash). The arguments are one object, or none. A benchmark engine runs
 * BENCHMARK_OPS, whatever table is passed, after benchmark_gate.
 */
export async function session_child_run(
  e: SessionEngine,
  op: string,
  args: unknown,
  ops: SessionOpTable = SESSION_OPS,
): Promise<SessionResult> {
  const table: SessionOpTable = e.profile === "benchmark" ? BENCHMARK_OPS : ops;
  if (
    Object.hasOwn(table, op) === false &&
    (e.profile !== "benchmark" || Object.hasOwn(SESSION_OPS, op) === false)
  ) {
    throw new Error("unknown op " + JSON.stringify(op));
  }
  if (
    args !== undefined &&
    (typeof args !== "object" || args === null || Array.isArray(args))
  ) {
    throw new Error(op + ": the arguments are one object");
  }
  const a = (args ?? {}) as Args;
  if (e.profile === "benchmark") benchmark_gate(op, a);
  require_server(e, a);
  const run = table[op] as (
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
  // The profile is the command line's, fixed for the child's life
  const flags = Deno.args.join(" ");
  if (flags !== "" && flags !== BENCHMARK_FLAG) {
    console.error("session_child: takes no arguments but " + BENCHMARK_FLAG);
    Deno.exit(2);
  }
  const profile: SessionProfile = flags === BENCHMARK_FLAG ?
    "benchmark" :
    "play";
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
        e = await session_child_open({ content, profile });
        reply(id, {
          ok: true,
          result: { protocol: SESSION_PROTOCOL, profile },
        });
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

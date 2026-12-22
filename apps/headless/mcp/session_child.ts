// Origin: Icaro
//
// The play session child: one headless game (apps/headless/host.ts) in
// lockstep, serving the play operations (start, step, goto, use, turn_to, attack,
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
//   child:  {"id": 1, "ok": true, "result": {"protocol": 2, "profile": "play"}}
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
// still running, at its next tic (step, goto, use, attack), and the request then
// fails with "cancelled". start, cmd and the other ops don't stop: the
// parent kills a child that doesn't answer soon after (agent_mcp.ts).
//
// A long op (LONG_OPS: step, goto, use, attack) takes a second argument,
// {"budget_ms": N}: past N ms of wall time it parks at its next tic, between two
// tics, with its own state kept (agent/clock.ts agentPark), and the request
// answers the observation there and a handle to go on (SessionResult paused).
// {"op": "step", "args": [{"resume": handle}, {"budget_ms": N}]} lets the
// parked op run on with a fresh budget, and answers as the op would have had
// it not been parked: pause and resume are one run. Any other request to the
// session first cancels the parked op, as a cancel at its tic does, and says so
// (SessionResult dropped); so does a resume with another handle. While a long
// op runs, the child also writes a line of its own, unasked, about once a
// second (PROGRESS_MS): {"progress": {"tic": 120, "status": {...}}}. The status
// is the one an observation without truth has, so a benchmark child's shows
// what its observations show and no more. mcp/sessions.ts hands the lines on.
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
// exec (mcp/exec.ts) runs model-written JS in a Deno process with no grants,
// started by the agent-mcp server, not by this child: this child has no
// --allow-run, since Deno doesn't limit what a subprocess may do and a child
// loads maps and mods from anyone. Its calls reach this child as the tools'
// requests do, so this gate and the tic count and hash are the tools'. It has
// no op here, and benchmark's tool list has none.
//
// Benchmark (docs/wiki/agent.md): raw input, the menus and the observation,
// with nothing a player couldn't see. Only BENCHMARK_OPS run (no goto, use,
// turn_to, attack or cmd); truth: true and the map tier are refused even with
// a local server; the entity list has only what is in the player's line of
// sight, past walls and brush entities (seen). key refuses the console keys, a
// key bound to toggleconsole and any key but escape while the console takes
// the keys, and key and menu refuse the Options menu's "Go to console". Each
// refusal is an error that names the profile, so a client that writes to the
// child's pipes directly is refused too. An impulse is sent only if it is on
// the game's list (AgentGame.fairImpulses: Quake's weapons, not id's cheats 9,
// 11 and 255), and no save loads: benchmark_commands wraps the impulse and
// load commands that every route ends in, and step, key and menu refuse the
// routes they know first (step's impulse, a key bound to one or to load, a
// Load menu slot). sv_autoload stays 0. Each result's record lists the
// impulses sent and the loads tried, with their tics (SessionRecord).

import type { AgentAction, AgentReport } from "../agent/api.ts";
import type { AgentStatus } from "../agent/types.ts";
import { ATTACK_DEFAULT_TICS, GOTO_DEFAULT_TICS } from "../agent/limits.ts";
import {
  agent_mcp_content_names,
  agent_mcp_headless_options,
  agent_mcp_parse_args,
  type AgentMcpContent,
} from "./content.ts";
import { SESSION_PROTOCOL } from "./sessions.ts";

// open's result names it; a parent refuses a child that answers another
export { SESSION_PROTOCOL };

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
  // benchmark's impulse and load checks
  gameClient: typeof import("../../../src/host/game_client.ts");
  screen: typeof import("../../../src/ui/screen/screen.ts");
  cvar: typeof import("../../../src/console/cvar_registry.ts");
  serverCvars: typeof import("../../../src/sim/server_cvars.ts");
  tokenize: typeof import("../../../src/util/tokenize.ts");
  content: AgentMcpContent;
  profile: SessionProfile;
  // the text's facts, which the op running fills (SessionResult.data)
  report: AgentReport;
};

/**
 * An impulse sent or refused, or a load refused, in a benchmark run: the tic
 * (since the start of the game it was sent in), the numbers an impulse
 * command named, or the save a load named.
 */
export type SessionRecord =
  | { tic: number; impulse: number[]; refused: boolean }
  | { tic: number; load: string; refused: true };

/**
 * An op's result: its text, the tics since start and the state hash. An op
 * that answers an observation, or key and menu their ui, also has data: the
 * text's facts as fields. A benchmark result also has the record: every
 * impulse and load since the last call that acts, so a refused call's (an
 * error) comes with the next one. observe only reads it.
 */
export type SessionResult = {
  text: string;
  data?: AgentReport;
  tic: number;
  hash: string;
  // the game's tics the op ran (exec's cap counts them)
  ran?: number;
  record?: SessionRecord[];
  // a dev session's, once a write (dev_write, eval) has changed the game
  // since its start: the hash is then no replay's
  written?: boolean;
  // a long op that ran out of its budget: the tics it ran, and the handle that
  // goes on (the op's own arguments: {resume})
  paused?: SessionPaused;
  // the op of a paused call that this request dropped, for the answer to say so
  dropped?: string;
};

/** A long op that stopped at its budget: the tics it ran, and how to go on */
export type SessionPaused = { done: number; resume: string };

/** What a long op reports about once a second: where it is, as an observation shows it */
export type SessionProgress = { tic: number; status: AgentStatus | null };

/** The ops that take a budget and report progress */
export const LONG_OPS: ReadonlySet<string> = new Set([
  "step",
  "goto",
  "use",
  "attack",
]);

/** The wait between two progress reports, ms */
export const PROGRESS_MS = 1000;

/** The longest budget an op may be given, ms */
const BUDGET_MAX = 3_600_000;

/** What the caller of an op may add: a time budget, and where progress goes */
export type SessionCall = {
  budget_ms?: number;
  progress?: (p: SessionProgress) => void;
};

// A call's options from the request's second argument, which is {budget_ms},
// or none, and the function that sends progress on
function session_call(
  value: unknown,
  progress?: SessionCall["progress"],
): SessionCall {
  if (value === undefined) return { progress };
  const budget = (value as { budget_ms?: unknown } | null)?.budget_ms;
  if (
    typeof value !== "object" || value === null || Array.isArray(value) ||
    Object.keys(value).some((k) => k !== "budget_ms") ||
    (budget !== undefined &&
      (typeof budget !== "number" || budget > BUDGET_MAX || !(budget >= 1)))
  ) {
    throw new Error(
      "the second argument is {budget_ms}, a number from 1 to " + BUDGET_MAX,
    );
  }
  return { progress, ...(budget !== undefined ? { budget_ms: budget } : {}) };
}

/** A record entry as the MCP server's footer shows it, one line each */
export function session_record_line(r: SessionRecord): string {
  return "record tic=" + r.tic +
    ("load" in r ?
      " load=" + JSON.stringify(r.load) :
      " impulse=" + r.impulse.join(",")) +
    (r.refused ? " refused" : "");
}

/** session_child_open's options */
export type SessionOpenOptions = {
  content: AgentMcpContent;
  // The server Worker's entry; the dev child passes its own
  serverWorkerEntry?: URL;
  profile?: SessionProfile; // default play
  // The dev child's own: headlessInit's content options in place of the
  // content's (its icaro base is a pak built from this checkout), and host
  // frames to run before lockstep, in which quake.rc's and +args' commands run
  headless?: ReturnType<typeof agent_mcp_headless_options>;
  frames?: number;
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
    ...(options.headless ?? agent_mcp_headless_options(options.content)),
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
    gameClient: await import("../../../src/host/game_client.ts"),
    screen: await import("../../../src/ui/screen/screen.ts"),
    cvar: await import("../../../src/console/cvar_registry.ts"),
    serverCvars: await import("../../../src/sim/server_cvars.ts"),
    tokenize: await import("../../../src/util/tokenize.ts"),
    content: options.content,
    profile: options.profile ?? "play",
    report: {},
  };
  e.agent.agentServerLink(headless.headlessServerWorker());
  for (let i = 0; i < (options.frames ?? 0); i++) {
    headless.headlessFrame();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  e.agent.agentAttach("lockstep");
  if (e.profile === "benchmark") benchmark_commands(e);
  return e;
}

// OPS

type View = { ents?: number; map?: number; truth?: boolean };
type Args = Record<string, unknown>;

// What an observation reports: truth only when asked for (play), and in
// benchmark only what is in sight (benchmark_gate refuses truth first)
const facts = (e: SessionEngine, args: { truth?: boolean }) => ({
  report: e.report,
  truth: args.truth === true,
  seen: e.profile === "benchmark",
});
/** An observation's options from an op's arguments (the dev child's step too) */
export const session_view = (e: SessionEngine, args: View) => ({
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

/** step's action from its arguments (the dev child's step too) */
export function session_step_action(args: AgentAction): AgentAction {
  const action: AgentAction = {};
  if (args.buttons !== undefined) action.buttons = args.buttons;
  if (args.yaw !== undefined) action.yaw = args.yaw;
  if (args.pitch !== undefined) action.pitch = args.pitch;
  if (args.face !== undefined) action.face = args.face;
  if (args.impulse !== undefined) action.impulse = args.impulse;
  if (args.hold !== undefined) action.hold = args.hold;
  return action;
}

function step(e: SessionEngine, args: AgentAction & View & { tics?: number }) {
  return e.agent.agentStep(
    session_step_action(args),
    args.tics ?? 1,
    session_view(e, args),
  );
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
    ...session_view(e, args),
  });
}

// a door or button, or without id the one the player faces or can reach
function use(
  e: SessionEngine,
  args: View & {
    id?: number;
    max_tics?: number;
    stop_on_damage?: boolean;
    stop_on_enemy?: boolean;
  },
) {
  return e.agent.agentUse(args.id ?? null, {
    max_tics: args.max_tics ?? GOTO_DEFAULT_TICS,
    stop_on_damage: args.stop_on_damage !== false,
    stop_on_enemy: args.stop_on_enemy !== false,
    ...session_view(e, args),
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
  return e.agent.agentTurnTo(target, session_view(e, args));
}

function attack(
  e: SessionEngine,
  args: View & { id: number; max_tics?: number; stop_on_enemy?: boolean },
) {
  return e.agent.agentAttack(args.id, {
    max_tics: args.max_tics ?? ATTACK_DEFAULT_TICS,
    stop_on_enemy: args.stop_on_enemy !== false,
    ...session_view(e, args),
  });
}

// Reads the events from a cursor, or those no other op has returned, and
// leaves them unread, so that observe changes nothing
function observe(e: SessionEngine, args: View & { since?: number }) {
  const { since = "unread" } = args;
  if (since !== "unread" && (Number.isInteger(since) === false || since < 0)) {
    throw new Error("observe: since is a whole number from 0");
  }
  return e.agent.agentObserve({ ...session_view(e, args), since });
}

async function cmd(e: SessionEngine, args: { text: string }) {
  const out = await e.agent.agentCommand(args.text);
  return out !== "" ? out : "(no output)";
}

function key(e: SessionEngine, args: { name: string; count?: number }) {
  const text = e.agent.agentKey(args.name, args.count ?? 1);
  e.report.ui = e.agent.agentUIFacts();
  return text;
}

function menu(e: SessionEngine, args: { label: string }) {
  const text = e.agent.agentMenuSelect(args.label);
  e.report.ui = e.agent.agentUIFacts();
  return text;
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
  use,
  turn_to,
  attack,
  observe,
  cmd,
  key,
  menu,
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

// THE RECORD, IMPULSES AND LOADS

// What the next result's record lists (SessionResult.record)
let record: SessionRecord[] = [];

const tic_now = (e: SessionEngine) => e.agent.agentTics() - game_origin;

// Impulse 0 sends none (default.cfg binds 0 to it)
function impulse_fair(e: SessionEngine, n: number): boolean {
  return n === 0 ||
    e.gameClient.gameClientState.agent.fairImpulses().includes(n);
}

// "impulse 9 is not in the benchmark profile (the game's fair impulses:
// 1-8, 10, 12)"
function impulse_refused(e: SessionEngine, values: number[]): Error {
  const list = e.gameClient.gameClientState.agent.fairImpulses();
  const runs: string[] = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    runs.push(j - i >= 2 ? list[i] + "-" + list[j] : String(list[i]));
    if (j - i === 1) runs.push(String(list[j]));
    i = j;
  }
  return new Error(
    "impulse " + values.join(" ") + " is " + BENCHMARK +
      (runs.length > 0 ?
        " (the game's fair impulses: " + runs.join(", ") + ")" :
        " (this game has none)"),
  );
}

const LOAD_REFUSED = "loading a save is " + BENCHMARK + " (saving is)";

// The Load menu's slot rows (src/ui/menu/save.ts mSaveRows): "load.s0" loads s0
const LOAD_ROW = "load.";

// A key's binding, refused before it is pressed: an impulse off the game's
// list, or a load. Only the binding's own commands; one an alias runs is the
// commands' (benchmark_commands).
function binding_check(e: SessionEngine, name: string, bound: string): void {
  for (const part of bound.split(/[;\n]/)) {
    const words = part.trim().split(/\s+/).map((w) => w.replace(/^"|"$/g, ""));
    const command = words[0].toLowerCase();
    if (command === "impulse") {
      const values = words.length > 1 ?
        words.slice(1).map((w) => e.tokenize.qAtoi(w)) :
        [0];
      if (values.every((v) => impulse_fair(e, v))) continue;
      record.push({ tic: tic_now(e), impulse: values, refused: true });
      throw new Error(
        "key " + JSON.stringify(name) + ": " +
          impulse_refused(e, values).message,
      );
    }
    if (command === "load") {
      record.push({ tic: tic_now(e), load: words[1] ?? "", refused: true });
      throw new Error("key " + JSON.stringify(name) + ": " + LOAD_REFUSED);
    }
  }
}

// A Load menu row, refused before it is chosen
function load_row_check(e: SessionEngine, op: string, id: string | null): void {
  if (id === null || id.startsWith(LOAD_ROW) === false) return;
  record.push({
    tic: tic_now(e),
    load: id.slice(LOAD_ROW.length),
    refused: true,
  });
  throw new Error(op + ": " + LOAD_REFUSED);
}

/**
 * The commands every route reaches, the menus', a key's binding, an alias's
 * and step's impulse (agentStep sends it as one): impulse sends only the
 * game's fair impulses, and load loads nothing. Both go in the record, at the
 * tic they ran. A refusal here can come in a later step than the key that
 * queued it, so it doesn't fail the call: it is in the record, and on the
 * console. The checks before (benchmark_step, binding_check, load_row_check)
 * give the error first for the routes they know.
 */
function benchmark_commands(e: SessionEngine): void {
  const { cmdIndex } = e.cmdState.cmdState;
  const impulse = cmdIndex.get("impulse");
  const load = cmdIndex.get("load");
  const send = impulse?.fn ?? null;
  if (impulse === undefined || load === undefined || send === null) {
    throw new Error("open: the game has no impulse or load command");
  }
  impulse.fn = (ctx) => {
    const argc = Math.max(2, e.cmd.cmdArgc());
    const values: number[] = [];
    for (let i = 1; i < argc; i++) {
      values.push(e.tokenize.qAtoi(e.cmd.cmdArgv(i)));
    }
    if (values.every((v) => v === 0)) return send(ctx);
    const refused = values.some((v) => impulse_fair(e, v) === false);
    record.push({ tic: tic_now(e), impulse: values, refused });
    if (refused === false) return send(ctx);
    e.console.conPrintf("%s\n", impulse_refused(e, values).message);
  };
  load.fn = (ctx) => {
    // hostLoadgameF ignores the others too
    if (ctx.source !== e.cmdState.srcCommand) return;
    record.push({ tic: tic_now(e), load: e.cmd.cmdArgv(1), refused: true });
    // the Load menu begins the loading plaque before it queues load
    e.screen.scrEndLoadingPlaque();
    e.console.conPrintf("load: %s\n", LOAD_REFUSED);
  };
}

// sv_autoload loads the last save when the player restarts after death
// (svAutoLoad), in the server Worker, past the page's load command: benchmark
// keeps it 0, as WinQuake has none. Deliberate deviation from Icaro's default
// of 2, so a benchmark that dies plays the level from its start. Set before
// each op, as the menu's reset to defaults puts it back; the page's cvars
// mirror to the Worker.
function no_autoload(e: SessionEngine): void {
  if (e.serverCvars.sv_autoload.value !== 0) {
    e.cvar.cvarSet("sv_autoload", "0");
  }
}

// step, refusing an impulse off the game's list before any tic runs
function benchmark_step(
  e: SessionEngine,
  args: AgentAction & View & { tics?: number },
) {
  const { impulse } = args;
  if (
    impulse !== undefined && impulse !== 0 &&
    (typeof impulse !== "number" || impulse_fair(e, impulse) === false)
  ) {
    const values = [Number(impulse)];
    if (typeof impulse === "number") {
      record.push({ tic: tic_now(e), impulse: values, refused: true });
    }
    throw new Error("step: " + impulse_refused(e, values).message);
  }
  return step(e, args);
}

// key, refusing the console: its keys, a key bound to toggleconsole, and any
// key but escape while the console takes the keys (also with no game, when it
// is forced up). Also an impulse off the game's list or a load, by a key's
// binding in the game and by enter on a Load menu slot. One press at a time,
// each checked.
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
    const row = open !== null ? open.rows[open.cursor]?.id ?? null : null;
    if (row === CONSOLE_ROW) {
      throw new Error("key enter: Go to console is " + BENCHMARK);
    }
    load_row_check(e, "key enter", row);
    // a key in the game runs its binding (in the next frame)
    if (bound !== null && e.agent.agentUI().focus === "game") {
      binding_check(e, name, bound);
    }
    text = console_closed(e, "key", key(e, { name }));
  }
  return text;
}

function benchmark_menu(e: SessionEngine, args: { label: string }): string {
  const row = menu_row(e, String(args.label));
  if (row === CONSOLE_ROW) {
    throw new Error("menu: Go to console is " + BENCHMARK);
  }
  load_row_check(e, "menu", row);
  return console_closed(e, "menu", menu(e, args));
}

/**
 * The benchmark profile's operations: the observation and raw input, with
 * play's start and observe (view gives them seen), step with the game's fair
 * impulses, and key and menu without the console or a load. No goto,
 * use, turn_to, attack or cmd.
 */
export const BENCHMARK_OPS = {
  start,
  step: benchmark_step,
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
  call: { options?: unknown; progress?: SessionCall["progress"] } = {},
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
  const limits = session_call(call.options, call.progress);
  // a paused op goes on only for its own {resume}; any other request drops it
  const held = parks.get(e);
  let dropped: string | undefined;
  let resumed: Parked | undefined;
  if (held !== undefined) {
    if (
      LONG_OPS.has(op) && a.resume === held.handle && op === held.op &&
      Object.keys(a).length === 1
    ) resumed = held;
    else dropped = await park_drop(e, held);
  }
  if (a.resume !== undefined && resumed === undefined) {
    throw new Error(
      op + ": " + SESSION_RESUME_ERROR +
        (dropped !== undefined ?
          " (the paused " + dropped + " was dropped by this call)" :
          ""),
    );
  }
  if (resumed === undefined) {
    if (e.profile === "benchmark") {
      benchmark_gate(op, a);
      no_autoload(e);
    }
    require_server(e, a);
    e.report = {};
  }
  const run = table[op] as (
    e: SessionEngine,
    args: Args,
  ) => Promise<string> | string;
  const tics0 = e.agent.agentTics();
  let out;
  try {
    out = await run_long(e, op, a, limits, resumed, () => run(e, a));
  } catch (err) {
    // an op that failed after some tics (a cancel) still ran them
    if (err instanceof Error) {
      (err as { ran?: number }).ran = e.agent.agentTics() - tics0;
    }
    throw err;
  }
  const ran = e.agent.agentTics() - tics0;
  const hash = await e.agent.agentStateHashNow();
  const result: SessionResult = { text: out.text, tic: tic_now(e), hash, ran };
  if (out.paused !== undefined) result.paused = out.paused;
  if (dropped !== undefined) result.dropped = dropped;
  // a paused call's facts are those of the observation it answered; the op's
  // own are filled when it ends
  const data = out.data ?? e.report;
  if (Object.keys(data).length > 0) result.data = data;
  if (e.profile === "benchmark") {
    result.record = record;
    if (op !== "observe") record = [];
  }
  return result;
}

// LONG OPS

const SESSION_RESUME_ERROR =
  "nothing is paused under that handle: a call to the session since, or a close, dropped it. Send the call again with its own arguments";

// A long op that ran out of its budget, parked between two tics: its promise,
// which ends the way the op does, and what it is
type Parked = {
  handle: string;
  op: string;
  args: Args; // the op's own, for the observation a pause answers
  ended: Promise<string>;
};
const parks = new WeakMap<SessionEngine, Parked>();

// Stops a parked op where it stands, as a cancel at its tic does, and waits
// for it to let go (a step releases its buttons). Answers its name.
async function park_drop(e: SessionEngine, held: Parked): Promise<string> {
  parks.delete(e);
  e.agent.agentCancel();
  e.agent.agentUnpark();
  try {
    await held.ended;
  } catch {
    // cancelled, as asked: the op's next tic took the flag with it
  }
  return held.op;
}

// Where the game is, as an observation without truth shows it. It only reads
// (agentObserve would push stat events, read the event log and rebuild a level's
// graph), so that it can run between two tics, or during one, without changing
// what the game or the next observation shows.
function progress_sample(e: SessionEngine): SessionProgress {
  return { tic: tic_now(e), status: e.agent.agentStatus(false) };
}

const PARKED = Symbol("parked");

// Runs a long op under the call's budget and progress, or lets a parked one go
// on. Past the budget the op parks at its next tic, and the answer is the
// observation as it stands, with the handle that lets it go on.
async function run_long(
  e: SessionEngine,
  op: string,
  a: Args,
  call: SessionCall,
  resumed: Parked | undefined,
  run: () => Promise<string> | string,
): Promise<{ text: string; paused?: SessionPaused; data?: AgentReport }> {
  const { budget_ms, progress } = call;
  if (
    LONG_OPS.has(op) === false ||
    (budget_ms === undefined && progress === undefined)
  ) {
    if (resumed === undefined) return { text: await run() };
    parks.delete(e);
    e.agent.agentUnpark();
    return { text: await resumed.ended };
  }
  const tic0 = tic_now(e);
  let arrived!: (value: typeof PARKED) => void;
  const parked = new Promise<typeof PARKED>((resolve) => arrived = resolve);
  const budget = budget_ms === undefined ? undefined : setTimeout(() => {
    e.agent.agentPark().then(() => arrived(PARKED));
  }, budget_ms);
  const ticker = progress === undefined ?
    undefined :
    setInterval(() => progress(progress_sample(e)), PROGRESS_MS);
  try {
    let ended: Promise<string>;
    if (resumed !== undefined) {
      parks.delete(e);
      ended = resumed.ended;
      e.agent.agentUnpark();
    } else {
      ended = (async () => await run())();
    }
    const first = await Promise.race([ended, parked]);
    if (first !== PARKED) return { text: first };
    const handle = crypto.randomUUID();
    const view = resumed?.args ?? a;
    parks.set(e, { handle, op, args: view, ended });
    ended.catch(() => {}); // a parked op that is dropped ends in an error
    const data: AgentReport = {};
    const text = e.agent.agentObserve({
      ...session_view(e, view),
      report: data,
    });
    return { text, data, paused: { done: tic_now(e) - tic0, resume: handle } };
  } finally {
    clearTimeout(budget);
    clearInterval(ticker);
    e.agent.agentParkWithdraw();
  }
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
        const call = {
          options: args[1],
          progress: (progress: SessionProgress) =>
            reply(undefined, { progress }),
        };
        reply(id, {
          ok: true,
          result: await session_child_run(e, op, args[0], SESSION_OPS, call),
        });
      } finally {
        running = null;
        e.agent.agentCancel(false);
      }
    } catch (err) {
      const ran = (err as { ran?: unknown }).ran;
      reply(id, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        ...(typeof ran === "number" ? { ran } : {}),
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

// Origin: Icaro
//
// MCP server for agents: plays Quake headless (apps/headless/host.ts) and
// exposes the agent API of apps/headless/agent/api.ts (window.icaro in the
// browser) as MCP tools, so Claude Code and other MCP clients can play
// without a browser. Web-only addition: no C counterpart. How agents play is
// on docs/wiki/agent.md.
//
//   deno task agent-mcp         (the play profile)
//   deno task agent-mcp-bench   (the benchmark profile: --profile=benchmark)
//   deno task agent-mcp-dev     (the dev profile: --profile=dev; .mcp.json)
//   claude mcp add icaro -- deno run --no-prompt --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE --allow-run=deno apps/headless/agent_mcp.ts
//
// All run from the repository root. The command line picks the profile
// (AGENT_MCP_PROFILE_ARGS), and takes no other argument; no client can change
// it.
//
// Profiles: play lists guide, open, close, start, step, goto, use, turn_to,
// attack, observe, cmd, key, menu and exec. benchmark lists guide, open, close,
// start, step, observe, key and menu, without truth or the map tier, and starts benchmark
// children (sessions.ts), which enforce its rules themselves
// (mcp/session_child.ts): this process only hides the tools. dev, for
// building the engine, lists play's tools (step with format) and
// mcp/dev_tools.ts's: screenshot, log, dev_read and dev_write. Its open also
// takes a backend (headless or browser), a checkout and a size, and starts a
// dev child (tools/dev/), which runs the play child's ops and the dev ops.
// This process imports mcp/dev_tools.ts only in dev, and only dev lists its
// tools. Play and benchmark have no screenshot: there are no pixels headless.
//
// Sessions: open starts a session, a child process of its own that runs one
// headless game (mcp/session_child.ts, started by mcp/sessions.ts
// play_open), because sv, cl and qcvm are module globals and headlessInit
// runs once a process. open fixes the session's content (mcp/content.ts: the
// repository's data, or a base and game directories of the game data folder)
// and returns its id, which every other tool takes; a connection has at most
// AGENT_MCP_MAX_SESSIONS open. close is queued like any call: it ends the
// session and its process after the calls sent before it, and the calls sent
// after it fail.
//
// Cancellation (notifications/cancelled): a cancelled call still queued is
// dropped. One running is asked to stop (mcp/session_child.ts cancel): step,
// goto, use and attack stop at their next tic and the session runs on, where that
// tic left it, so a run with a cancelled call no longer replays. A call that
// hasn't stopped within AGENT_MCP_CANCEL_GRACE (start, cmd) is ended with its
// process, and the session with it. The SDK sends no reply to a cancelled
// call.
//
// Long calls (mcp/long_calls.ts): step, goto, use and attack run for at most
// AGENT_MCP_CALL_BUDGET (55 s of wall time). A call that runs out of it stops
// where it is, parked between two tics with its own state kept, answers the
// observation there with a paused field and a handle, and the call with that
// handle alone (resume) lets it go on, a new budget to it: the same run as one
// call. Any other call to the session drops the parked one first, and says so.
// A request that declares the
// io.modelcontextprotocol/tasks extension (protocol 2026-07-28 only) instead
// becomes a Task, with AGENT_MCP_TASK_BUDGET (5 min) and its status message
// following the game's progress; tasks/cancel stops it as a cancel does. The
// events extension (the SDK's ext/events, polling and events/stream over stdio,
// no webhooks) lists one event, icaro.progress, from a long call or a task: its
// status line only, so a benchmark agent learns from it what its observation
// shows.
// This process runs no game: it holds the tools, the sessions and their queues,
// and of the engine imports only src/platform/sys.ts, for open's name check
// (comGameDirIsValid, through mcp/content.ts).
//
// Grants: at start this process checks its own grants against its profile's
// table (AGENT_MCP_GRANTS, deno.json's task flags) with
// Deno.permissions.querySync, and exits naming each one that differs: one it
// needs and lacks, or one it has unscoped and shouldn't (net, write, sys, ffi,
// import, any env or run). Deno can't list grants, so a scoped extra
// (--allow-net=host) passes; the children's fixed flags, not these, are what
// keeps the games off the network. dev also writes each session's temporary
// folder, which it makes and removes (a browser child, under -A, writes the
// screenshots): unscoped, as a task can't name $TMPDIR on every system
// (--allow-write=$TMPDIR is an empty path where it is unset), and its
// --allow-run=deno could write anyway. Its
// children's flags are sessions.ts DEV_BACKENDS's. It reads the game data folder (src/platform/deno/data_dir.ts:
// $ICARO_DATA, else ~/.quake), wherever it is, hence the unscoped --allow-read
// (a task can't name a folder resolved at run time), and runs deno for the
// children. --allow-run=deno could start anything, so no network rests on the
// children's flags: sessions.ts PLAY_BACKENDS's fixed read and env, with no
// network and no write, keyed by profile. No client string reaches a child's argv; the content
// goes in its open request, checked here and again in the child. The SDK and
// zod are npm packages mapped in the root deno.json and pinned in the
// workspace deno.lock. apps/room-server/deno.json inherits that import map.
//
// Protocol: the official MCP TypeScript SDK (@modelcontextprotocol/server)
// over stdio. serveStdio serves both protocol eras from one factory: clients
// that open with initialize (2024-11-05 to 2025-11-25) and 2026-07-28
// clients (server/discover, and a _meta envelope on each request). The SDK checks tool arguments against the
// zod schemas below before a handler runs. A bad argument comes back as a
// tool result with isError, and so does an error a handler throws.
//
// Each game runs in lockstep: it advances only inside start, step, goto, use,
// attack and cmd, one tic (1/72 s) at a time, so thinking time costs nothing. The SDK
// runs requests concurrently, so each session's calls are queued here and run
// one at a time, in arrival order, from open (a call to a session still
// opening waits for it). Sessions run independently, each in its own process.
//
// Determinism and fair play: the seeded start, the state hash and the
// fair-play check are mcp/session_child.ts's, so they hold in every session:
// truth is off unless a call asks for it, and with the map tier it needs a
// local server, and benchmark's rules (impulses on the game's list, no load)
// hold too. This server adds "tic=N hash=H" to each result, after a
// benchmark's record lines (session_record_line), and to an observation's
// "next=C", the event cursor.
//
// Results: every result is text first, and structured output with the same
// facts and no others (mcp/results.ts), as some clients show their model only
// one of the two. Each tool's outputSchema names a version
// (icaro.observation/1); the whole observation schema is one resource, not
// repeated on each tool. observe changes nothing: it reads events by cursor and
// leaves them for the next call that acts. cmd and log answer a page at a time
// (PAGE_CHARS). guide answers agent/guide.ts's topics, with no session; the
// same text is the Skills extension's skill://icaro files (mcp/skills.ts).
//
// A child that ends (a crash, or a call with no reply in sessions.ts's
// timeout, after which it is killed) fails that call and every later one with
// an error that names the session. The child's stderr isn't shown: its stack
// traces name local paths. No error names one (agent_mcp_scrub): the data
// folder becomes <data>, the checkout ".", the home folder "~".
//
// At the end of stdin the server answers the calls already queued, then ends
// every session; on SIGINT or SIGTERM it ends them at once, without answering
// what is queued (close_all), and on a second signal it exits without waiting.
// A child also exits when its stdin ends, so none outlives a server that is
// killed.
//
// stdout belongs to the protocol, so the stdio entry point sends console output
// to stderr.
//
// No bot joins a public room: headlessInit registers no remote transports, and
// a play or benchmark session's child has no network. A dev browser session's
// page reaches only this machine (tools/dev/browser_backend.js
// Dev_BlockOffLoopback).

import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport,
} from "@modelcontextprotocol/server/stdio";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import {
  AGENT_MCP_BASES,
  agent_mcp_content_names,
  agent_mcp_parse_args,
  type AgentMcpContent,
  MISSION_PACK_FLAGS,
} from "./mcp/content.ts";
// A leaf module with no engine state: the schemas need the limits
import {
  ATTACK_DEFAULT_TICS,
  ATTACK_MAX_TICS,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
  MAP_MAX_SIZE,
} from "./agent/limits.ts";
import {
  EXEC_DEFAULT_MS,
  EXEC_DEFAULT_TICS,
  EXEC_MAX_CODE,
  EXEC_MAX_MS,
  EXEC_MAX_TICS,
  exec_session,
  kill_runners,
} from "./mcp/exec.ts";
import {
  agent_instructions,
  GUIDE_BUTTONS,
  type GuideProfile,
} from "./agent/guide.ts";
import {
  type Answer,
  cmd_page,
  mcp_hints,
  OBSERVATION_SCHEMA,
  OBSERVATION_URI,
  op_answer,
  type OpResult,
  OUTPUTS,
  result_data,
} from "./mcp/results.ts";
// Its engine loads only in a child (session_child_open)
import {
  PROGRESS_MS,
  SESSION_PROTOCOL,
  session_record_line,
  type SessionOp,
} from "./mcp/session_child.ts";
import {
  LONG_TOOLS,
  LongCalls,
  type LongCallsOptions,
  paused_answer,
} from "./mcp/long_calls.ts";
import { play_open, type PlayProfile } from "./mcp/sessions.ts";
import {
  guide_skills,
  guide_text,
  guide_topics,
  type GuideExtra,
} from "./mcp/skills.ts";
import { GD_DATA_DIR } from "../../src/platform/deno/game_data.ts";

export const SERVER_INFO = { name: "icaro-engine", version: "0.3.0" };

// PROFILES

/** The profiles: the deno task that starts the server picks one, never a client */
export type AgentMcpProfile = PlayProfile | "dev";

/** The command line that picks each profile (deno.json's agent-mcp tasks) */
export const AGENT_MCP_PROFILE_ARGS: Record<AgentMcpProfile, string[]> = {
  play: [],
  benchmark: ["--profile=benchmark"],
  dev: ["--profile=dev"],
};

/** The deno task that starts each profile */
export const AGENT_MCP_TASKS: Record<AgentMcpProfile, string> = {
  play: "agent-mcp",
  benchmark: "agent-mcp-bench",
  dev: "agent-mcp-dev",
};

/** The profile a command line picks, or null for one that picks none */
export function agent_mcp_profile(args: string[]): AgentMcpProfile | null {
  for (const [name, picks] of Object.entries(AGENT_MCP_PROFILE_ARGS)) {
    if (picks.join(" ") === args.join(" ")) return name as AgentMcpProfile;
  }
  return null;
}

// A grant, and whether the profile has it
type Grant = [Deno.PermissionDescriptor, boolean];

const env = (variable: string): Deno.PermissionDescriptor => ({
  name: "env",
  variable,
});

// play and benchmark: read anywhere (the game data folder is resolved at run
// time), the data folder's variables and deno for the children; nothing else
const PLAY_GRANTS: readonly Grant[] = [
  [{ name: "read" }, true],
  [env("ICARO_DATA"), true],
  [env("HOME"), true],
  [env("USERPROFILE"), true],
  [{ name: "run", command: "deno" }, true],
  [{ name: "env" }, false],
  [{ name: "run" }, false],
  [{ name: "write" }, false],
  [{ name: "net" }, false],
  [{ name: "sys" }, false],
  [{ name: "ffi" }, false],
  [{ name: "import" }, false],
];

// dev: play's, and write (a session's folder and its screenshots)
const DEV_GRANTS: readonly Grant[] = PLAY_GRANTS.map(([d, want]): Grant =>
  d.name === "write" ? [d, true] : [d, want]
);

/** Each profile's grants, as its deno.json task gives them */
export const AGENT_MCP_GRANTS: Record<AgentMcpProfile, readonly Grant[]> = {
  play: PLAY_GRANTS,
  benchmark: PLAY_GRANTS,
  dev: DEV_GRANTS,
};

// A grant's name as a flag gives it: run=deno, env=HOME, net
function grant_name(d: Deno.PermissionDescriptor): string {
  const scope = "variable" in d ?
    d.variable :
    "command" in d ?
    d.command :
    undefined;
  return d.name + (scope !== undefined ? "=" + String(scope) : "");
}

/**
 * Where this process's grants differ from the profile's: a message for each,
 * empty when they match. query is Deno.permissions.querySync, or a test's.
 */
export function agent_mcp_grant_check(
  profile: AgentMcpProfile,
  query: (d: Deno.PermissionDescriptor) => { state: Deno.PermissionState } = (
    d,
  ) => Deno.permissions.querySync(d),
): string[] {
  const wrong: string[] = [];
  for (const [d, want] of AGENT_MCP_GRANTS[profile]) {
    const has = query(d).state === "granted";
    if (has !== want) {
      wrong.push(grant_name(d) + (has ? " is granted" : " is not granted"));
    }
  }
  return wrong;
}

const BUTTONS_DESC = "Buttons held for the step, comma separated: " +
  GUIDE_BUTTONS +
  '. Left out, the ones a hold left down stay held; "" releases them';

// Out-of-range values are errors, not clamped, so a logged call replays as
// it was written
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const ents = int(0, 64).optional().describe("Entities to list (default 10)");
const stop_on_enemy = z.boolean().optional().describe(
  "Stop when a monster comes into sight that no goto or attack has reported yet (default true)",
);
const map = int(0, MAP_MAX_SIZE).optional().describe(
  "Add an ASCII map this many 32-unit cells across (odd; 21 is a good size; default 0, none)",
);
// Off unless asked for: what a player can't see (mcp/session_child.ts)
const truth = z.boolean().optional().describe(
  "Add what only the game's server knows: monster hp, doors, buttons, exits, teleporters (default false; needs a local server)",
);

// Tool argument schemas. Strict: an unknown argument is an error.

const SESSION = z.string().max(32).describe(
  "The session id that open returned",
);

// Game directory names; mcp/content.ts agent_mcp_parse_args checks them
const NAMES = z.array(z.string().max(64)).max(16);

const OPEN_ARGS = z.strictObject({
  base: z.enum(AGENT_MCP_BASES).optional().describe(
    "The data, as the browser's ?base=: id1 is id's own, the game data folder's id1/; rerelease, librequake and icaro are its <name>/ (icaro: deno task base-build). Left out, the repository's data",
  ),
  game: NAMES.optional().describe(
    "Game directories of the base, as -game: rogue, hipnotic and quoth are the mission packs, with their flags",
  ),
  gamedir: NAMES.optional().describe(
    "Directories of the game data folder mounted over those, as -gamedir",
  ),
});

const CLOSE_ARGS = z.strictObject({ session: SESSION });

const START_ARGS = z.strictObject({
  session: SESSION,
  map: z.string().regex(/^[A-Za-z0-9_]+$/).optional().describe(
    "Map name (default: the session's start map, which open names)",
  ),
  skill: int(0, 3).optional().describe(
    "0 easy, 1 normal (default), 2 hard, 3 nightmare",
  ),
  seed: z.number().int().optional().describe(
    "Seeds the gameplay randomness and the clock. Omit for an unseeded game",
  ),
  truth,
});

const STEP_ARGS = z.strictObject({
  session: SESSION,
  resume: z.string().optional().describe(
    "The handle of a paused call: it goes on from where it stopped, with a new time limit. Send nothing else. A wrong handle, or any other call to the session, drops the paused call",
  ),
  buttons: z.string().optional().describe(BUTTONS_DESC),
  yaw: z.number().optional().describe(
    "Turn by this many degrees first; + turns left",
  ),
  pitch: z.number().optional().describe(
    "Look by this many degrees first; + looks down",
  ),
  face: z.number().optional().describe("Face this absolute yaw first"),
  impulse: int(1, 255).optional().describe(
    "1-8 select a weapon in a game that has them (Quake: 1 axe, 2 shotgun, ...)",
  ),
  tics: int(0, 72 * 60).optional().describe(
    "Tics to run (default 1; 72 = 1 s)",
  ),
  hold: z.boolean().optional().describe(
    "Keep the buttons held after the step, until a step names buttons",
  ),
  ents,
  truth,
  map,
});

const GOTO_ARGS = z.strictObject({
  session: SESSION,
  resume: z.string().optional().describe(
    "The handle of a paused call: it goes on from where it stopped, with a new time limit. Send nothing else. A wrong handle, or any other call to the session, drops the paused call",
  ),
  id: int(1, 65535).optional().describe(
    "Entity number, as #id in the observation",
  ),
  pos: z.array(z.number()).length(3).optional().describe(
    "A point [x, y, z] instead of an entity",
  ),
  max_tics: int(1, GOTO_MAX_TICS).optional().describe(
    "Give up after this many tics (default " + GOTO_DEFAULT_TICS +
      " = 30 s; at most " + GOTO_MAX_TICS + ")",
  ),
  stop_on_damage: z.boolean().optional().describe(
    "Stop when hurt (default true)",
  ),
  stop_on_enemy,
  ents,
  truth,
  map,
});

const USE_ARGS = z.strictObject({
  session: SESSION,
  resume: z.string().optional().describe(
    "The handle of a paused call: it goes on from where it stopped, with a new time limit. Send nothing else. A wrong handle, or any other call to the session, drops the paused call",
  ),
  id: int(1, 65535).optional().describe(
    "The button's or door's number, as #id in the observation (default: the one you face or can reach)",
  ),
  max_tics: GOTO_ARGS.shape.max_tics,
  stop_on_damage: GOTO_ARGS.shape.stop_on_damage,
  stop_on_enemy,
  ents,
  truth,
  map,
});

const TURN_TO_ARGS = z.strictObject({
  session: SESSION,
  id: int(1, 65535).optional().describe(
    "Entity number to face, as #id in the observation",
  ),
  yaw: z.number().optional().describe("An absolute yaw to face instead"),
  ents,
  truth,
  map,
});

const ATTACK_ARGS = z.strictObject({
  session: SESSION,
  resume: z.string().optional().describe(
    "The handle of a paused call: it goes on from where it stopped, with a new time limit. Send nothing else. A wrong handle, or any other call to the session, drops the paused call",
  ),
  id: int(1, 65535).optional().describe(
    "Entity number, as #id in the observation (needed unless resume)",
  ),
  max_tics: int(1, ATTACK_MAX_TICS).optional().describe(
    "Give up after this many tics (default " + ATTACK_DEFAULT_TICS +
      " = 10 s; at most " + ATTACK_MAX_TICS + ")",
  ),
  stop_on_enemy,
  ents,
  truth,
  map,
});

const OBSERVE_ARGS = z.strictObject({
  session: SESSION,
  since: z.number().int().min(0).optional().describe(
    "List the events from this cursor, an earlier result's next (default: those no other call has returned)",
  ),
  ents,
  truth,
  map,
});

const CMD_ARGS = z.strictObject({
  session: SESSION,
  text: z.string().optional().describe("Console text to run"),
  from: z.number().int().min(0).optional().describe(
    "Instead of text: read the last output from this character on, and run nothing",
  ),
});

const EXEC_ARGS = z.strictObject({
  session: SESSION,
  code: z.string().min(1).max(EXEC_MAX_CODE).describe(
    "The body of an async function: JS that calls start, step, goto, use, turn_to, attack, observe, cmd, key and menu, each with the tool's arguments as one object (no session), and returns what to show",
  ),
  seed: z.number().int().min(0).max(0xffffffff).optional().describe(
    "Seeds Math.random (default 1)",
  ),
  max_tics: int(1, EXEC_MAX_TICS).optional().describe(
    "The game's tics the calls may run in all (default " + EXEC_DEFAULT_TICS +
      "; at most " + EXEC_MAX_TICS + ")",
  ),
  max_ms: int(1000, EXEC_MAX_MS).optional().describe(
    "Wall time the code may run (default " + EXEC_DEFAULT_MS +
      "; at most " + EXEC_MAX_MS + ")",
  ),
});

const KEY_ARGS = z.strictObject({
  session: SESSION,
  name: z.string(),
  count: int(1, 64).optional().describe("Presses (default 1)"),
});

const MENU_ARGS = z.strictObject({ session: SESSION, label: z.string() });

// Benchmark's: no truth and no map tier (the child refuses them too)
const BENCH_START_ARGS = START_ARGS.omit({ truth: true });
const BENCH_STEP_ARGS = STEP_ARGS.omit({ truth: true, map: true });
const BENCH_OBSERVE_ARGS = OBSERVE_ARGS.omit({ truth: true, map: true });

// SESSIONS

/** A session as this server drives it: a mcp/sessions.ts DevSession, or a test's */
export type AgentMcpSession = {
  request(op: string, ...args: unknown[]): Promise<unknown>;
  close(): Promise<void>; // resolves once its process has ended
  // ends its process now, and a call in flight with it; why, if given, is
  // then its ended
  kill(why?: string): void;
  // asks the call in flight to stop at its next tic (mcp/session_child.ts)
  cancel(): void;
  // Why no more calls can run (its first line names no local path), or null
  readonly ended: string | null;
  // where a long call's progress lines go (mcp/long_calls.ts watch), or null
  onprogress?: ((progress: unknown) => void) | null;
};

/** Starts a session on content. An abort ends the process it is starting. */
export type AgentMcpOpener = (
  content: AgentMcpContent,
  signal: AbortSignal,
) => Promise<AgentMcpSession>;

/** How many sessions a connection may have open at once, by default */
export const AGENT_MCP_MAX_SESSIONS = 8;

/**
 * How long a cancelled call has to stop, by default, before its session's
 * process is killed: step, goto and attack stop at their next tic; start,
 * cmd and the others don't stop
 */
export const AGENT_MCP_CANCEL_GRACE = 2000;

/**
 * The opener agent_mcp_serve uses by default: a session child of its own,
 * started with the profile's fixed flags (sessions.ts), which must say it
 * runs that profile
 */
export async function agent_mcp_open_child(
  content: AgentMcpContent,
  signal?: AbortSignal,
  profile: PlayProfile = "play",
): Promise<AgentMcpSession> {
  const { session, opened } = await play_open(content, { signal, profile });
  const o = opened as { protocol?: unknown; profile?: unknown } | null;
  if (o?.protocol !== SESSION_PROTOCOL || o.profile !== profile) {
    await session.close();
    throw new Error(
      o?.protocol !== SESSION_PROTOCOL ?
        "open: the session child speaks another protocol, so this checkout " +
        "has changed since agent-mcp started: restart agent-mcp" :
        "open: the session child runs another profile: restart agent-mcp",
    );
  }
  return session;
}

/** open's arguments as the content they name, checked as a command line is */
async function open_content(
  args: z.infer<typeof OPEN_ARGS>,
): Promise<AgentMcpContent> {
  const argv = [
    ...(args.base !== undefined ? ["-base", args.base] : []),
    // the mission packs' own flags also set how the engine plays them
    ...(args.game ?? []).flatMap((name) =>
      MISSION_PACK_FLAGS.includes("-" + name) ? ["-" + name] : ["-game", name]
    ),
    ...(args.gamedir ?? []).flatMap((name) => ["-gamedir", name]),
  ];
  try {
    return await agent_mcp_parse_args(argv);
  } catch (err) {
    throw new Error("open: " + (err instanceof Error ? err.message : err), {
      cause: err,
    });
  }
}

// open's result: the session's id and the maps its content starts on
function open_answer(id: string, content: AgentMcpContent): Answer {
  const { title, level, next } = agent_mcp_content_names(content);
  const then = next !== level ? { then: next } : {};
  return {
    text: "session " + id + ": Quake (" + title + "), start map " + level +
      (next !== level ? ", then " + next : "") +
      '. Begin with start {session: "' + id + '", map: "' + level +
      '", skill: 1}.',
    data: { session: id, content: title, map: level, ...then },
  };
}

type Reply = {
  content: (
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: "image/png" }
  )[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

// A tool's reply: the text, and the same as structured output
function reply(tool: string, { text, data, image }: Answer): Reply {
  return {
    content: [
      { type: "text", text },
      ...(image !== undefined ?
        [{
          type: "image" as const,
          data: image,
          mimeType: "image/png" as const,
        }] :
        []),
    ],
    structuredContent: result_data(tool, data),
  };
}

// The local paths an error may name, and what they become: a child's errors
// name folders (headless_init's "<folder> not found"), and errors carry no
// local paths. Each is matched with either separator after it, and bare.
const CHECKOUT = new URL("../../", import.meta.url);
const HOME = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE");

function local_path(path: string, name: string): [string, string][] {
  const bare = path.replace(/[\\/]+$/, "");
  if (bare === "") return [];
  const spellings = bare.includes("\\") ?
    [bare, bare.replaceAll("\\", "/")] :
    [bare];
  return spellings.flatMap((p): [string, string][] => [
    [p + "/", name + "/"],
    [p + "\\", name + "\\"],
    [p, name],
  ]);
}

// Longest first, so a folder inside another becomes its own name
const LOCAL_PATHS: [string, string][] = [
  ...local_path(CHECKOUT.href, "."),
  ...local_path(fileURLToPath(CHECKOUT), "."),
  ...local_path(GD_DATA_DIR, "<data>"),
  ...(HOME !== undefined ? local_path(HOME, "~") : []),
].sort((a, b) => b[0].length - a[0].length);

/** text without the local paths it names */
export function agent_mcp_scrub(text: string): string {
  for (const [path, name] of LOCAL_PATHS) text = text.replaceAll(path, name);
  return text;
}

// A tool's error reply
function reply_error(err: unknown): Reply {
  const text = "error: " + (err instanceof Error ? err.message : String(err));
  return {
    content: [{ type: "text", text: mcp_hints(agent_mcp_scrub(text)) }],
    isError: true,
  };
}

type Entry = {
  id: string;
  abort: AbortController; // ends a child still opening
  opening: Promise<AgentMcpSession>; // settles once open has
  queue: Promise<unknown>; // the session's last call; never rejects
  busy: boolean; // a call is running in it
  close_reply: Promise<Reply> | null; // close's, queued
  closed: Promise<void> | null; // once ending: settles when its process has ended
};

/**
 * The sessions of one connection, and their queues: each session's calls run
 * one at a time, in arrival order, and sessions run independently. It lives
 * outside the McpServer instance.
 */
export class AgentMcpSessions {
  #open: AgentMcpOpener;
  #max: number;
  #entries = new Map<string, Entry>(); // open or opening
  #closing = new Map<string, Entry>(); // until its process has ended
  #closed = new Set<string>(); // ids closed, so that their calls say so
  #next = 1;
  #pending = new Set<Promise<Reply>>(); // calls not yet answered
  #grace: number;

  constructor(
    open: AgentMcpOpener,
    max = AGENT_MCP_MAX_SESSIONS,
    grace = AGENT_MCP_CANCEL_GRACE,
  ) {
    this.#open = open;
    this.#max = max;
    this.#grace = grace;
  }

  // Counts a call until it is answered
  #track(run: Promise<Reply>): Promise<Reply> {
    this.#pending.add(run);
    run.finally(() => this.#pending.delete(run));
    return run;
  }

  // Runs body after the session's earlier calls, unless it has closed or the
  // call was cancelled. A cancel while it runs asks the child to stop it
  // (AgentMcpSession.cancel), and kills the child if it hasn't within #grace.
  // A cancelled call's reply isn't sent: the SDK drops it.
  #queue(
    entry: Entry,
    tool: string,
    body: (s: AgentMcpSession) => Promise<Answer>,
    signal?: AbortSignal,
  ): Promise<Reply> {
    const { id } = entry;
    const closed = () => reply_error("session " + id + " is closed");
    const cancelled = () => reply_error("cancelled");
    const aborted = () => signal !== undefined && signal.aborted;
    const run = entry.queue.then(async () => {
      if (entry.closed !== null) return closed();
      if (aborted()) return cancelled();
      let s: AgentMcpSession;
      try {
        s = await entry.opening;
      } catch (err) {
        if (entry.closed !== null) return closed();
        return reply_error(
          "session " + id + " did not open: " +
            (err instanceof Error ? err.message : String(err)),
        );
      }
      if (aborted()) return cancelled();
      entry.busy = true;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const on_cancel = () => {
        s.cancel();
        grace = setTimeout(() =>
          s.kill(
            "the call was cancelled and didn't stop within " + this.#grace +
              " ms",
          ), this.#grace);
      };
      signal?.addEventListener("abort", on_cancel, { once: true });
      try {
        return reply(tool, await body(s));
      } catch (err) {
        if (entry.closed !== null) return closed();
        if (s.ended === null) return reply_error(err);
        return reply_error(
          "session " + id + " has ended: " + s.ended.split("\n")[0] +
            ". Close it and open a new one.",
        );
      } finally {
        entry.busy = false;
        signal?.removeEventListener("abort", on_cancel);
        clearTimeout(grace);
      }
    });
    entry.queue = run;
    return this.#track(run);
  }

  // Why a call names a session that isn't open
  #missing(id: string): Error {
    if (this.#closed.has(id)) {
      return new Error("session " + id + " is closed: open a new one");
    }
    return new Error(
      "no session " + JSON.stringify(id) + " (open: " +
        ([...this.#entries.keys()].join(", ") || "none") + ")",
    );
  }

  // Ends a session: a queued close, once the calls before it have run, or
  // close_all at once, when queued calls fail and a call in flight (or an
  // open) ends with its process. Resolves once that has ended.
  #end(entry: Entry): Promise<void> {
    if (entry.closed === null) {
      this.#entries.delete(entry.id);
      this.#closing.set(entry.id, entry);
      this.#closed.add(entry.id);
      entry.abort.abort();
      entry.closed = (async () => {
        try {
          const s = await entry.opening.catch(() => null);
          if (s === null) return;
          if (entry.busy === true) s.kill();
          await s.close();
        } catch {
          // closed as far as it can be
        } finally {
          this.#closing.delete(entry.id);
        }
      })();
    }
    return entry.closed;
  }

  /**
   * open: makes the id at once, so calls to it queue behind the open. A
   * failed or cancelled open leaves no session.
   */
  open(args: z.infer<typeof OPEN_ARGS>, signal?: AbortSignal): Promise<Reply> {
    return this.open_with(async (abort) => {
      const c = await open_content(args);
      return {
        session: await this.#open(c, abort),
        answer: (id) => open_answer(id, c),
      };
    }, signal);
  }

  /**
   * open on a starter of the caller's: the dev profile's (mcp/dev_tools.ts).
   * start resolves with the session and its answer by id; its signal
   * aborts when the open is cancelled or the session closed while it opens.
   */
  open_with(
    start: (signal: AbortSignal) => Promise<{
      session: AgentMcpSession;
      answer: (id: string) => Answer;
    }>,
    signal?: AbortSignal,
  ): Promise<Reply> {
    if (this.#entries.size >= this.#max) {
      return this.#track(Promise.resolve(reply_error(
        "open: " + this.#max + " sessions are open (" +
          [...this.#entries.keys()].join(", ") + "): close one first",
      )));
    }
    const id = "s" + this.#next++;
    const abort = new AbortController();
    signal?.addEventListener("abort", () => abort.abort(), { once: true });
    const started = start(abort.signal);
    const opening = started.then((o) => o.session);
    const entry: Entry = {
      id,
      abort,
      opening,
      queue: opening.catch(() => {}),
      busy: false,
      close_reply: null,
      closed: null,
    };
    this.#entries.set(id, entry);
    opening.catch(() => {
      if (this.#entries.get(id) === entry) this.#entries.delete(id);
    });
    return this.#track((async () => {
      try {
        return reply("open", (await started).answer(id));
      } catch (err) {
        if (abort.signal.aborted === false) return reply_error(err);
        return reply_error("session " + id + " was closed while it opened");
      }
    })());
  }

  /** A call of a tool to a session */
  call(
    id: string,
    tool: string,
    body: (s: AgentMcpSession) => Promise<Answer>,
    signal?: AbortSignal,
  ): Promise<Reply> {
    const entry = this.#entries.get(id);
    if (entry === undefined) {
      return this.#track(Promise.resolve(reply_error(this.#missing(id))));
    }
    return this.#queue(entry, tool, body, signal);
  }

  /**
   * close: queued like any call, so it ends the session and its process after
   * the calls sent before it, and resolves once the process has ended. Calls
   * sent after it say the session is closed; closing it again waits for the
   * first close.
   */
  close(id: string): Promise<Reply> {
    const closed = () =>
      reply("close", {
        text: "session " + id + " is closed",
        data: { session: id },
      });
    const entry = this.#entries.get(id);
    if (entry !== undefined) {
      this.#entries.delete(id);
      this.#closing.set(id, entry);
      this.#closed.add(id);
      const run = entry.queue.then(() => this.#end(entry)).then(closed);
      entry.queue = entry.close_reply = run;
      return this.#track(run);
    }
    const closing = this.#closing.get(id);
    if (closing !== undefined) {
      return this.#track(
        closing.close_reply ?? closing.closed!.then(closed), // one of them is set while closing
      );
    }
    return this.#track(Promise.resolve(
      this.#closed.has(id) ? closed() : reply_error(this.#missing(id)),
    ));
  }

  /**
   * Resolves once every call has been answered and its reply has had a turn
   * to be written, including calls that arrived meanwhile
   */
  async drain(): Promise<void> {
    do {
      await Promise.all(this.#pending);
      await new Promise((r) => setTimeout(r, 0));
    } while (this.#pending.size > 0);
  }

  /**
   * Ends every session at once, those still opening or closing too: calls
   * still queued fail, and a call in flight ends with its process. Resolves
   * once all the processes have ended.
   */
  close_all(): Promise<void> {
    kill_runners(); // a loop in exec's process would see nothing else end
    const entries = [...this.#entries.values(), ...this.#closing.values()];
    return Promise.all(entries.map((e) => this.#end(e))).then(() => {});
  }
}

// TOOLS

// An op's answer with the footer, and the footer's facts in its data
function stamped(
  { text, data, image }: Answer,
  r: OpResult,
  next = "",
): Answer {
  // a request that ran first dropped the call a pause left parked
  if (r.dropped !== undefined) {
    text = "the paused " + r.dropped + " was dropped: this call ran first\n" +
      text;
    data = { ...data, dropped: r.dropped };
  }
  // benchmark's record, a line each, before the footer's last line
  for (const entry of r.record ?? []) text += "\n" + session_record_line(entry);
  const written = r.written === true;
  return {
    ...(image !== undefined ? { image } : {}),
    text: text + "\ntic=" + r.tic + (r.hash !== "" ? " hash=" + r.hash : "") +
      next + (written ? " written" : ""),
    data: {
      ...data,
      tic: r.tic,
      ...(r.hash !== "" ? { hash: r.hash } : {}),
      ...(r.record !== undefined ? { record: r.record } : {}),
      ...(written ? { written } : {}),
    },
  };
}

// A long op's resume is the handle alone, and its own arguments otherwise
function resume_check(op: string, args: Record<string, unknown>): void {
  if (args.resume !== undefined) {
    if (
      Object.keys(args).some((k) => k !== "resume" && args[k] !== undefined)
    ) {
      throw new Error(op + ": resume takes the handle and nothing else");
    }
  } else if (op === "attack" && args.id === undefined) {
    throw new Error("attack takes id (or resume)");
  }
}

// Runs a play op in the session's child (or in dev a dev op, named as its
// tool). The schema has checked that session is a string. A long op (step,
// goto, use, attack) runs under a time budget, and past it answers where it
// stopped; a request that declares Tasks gets a task instead, which runs on
// with a longer budget. Its progress becomes events (mcp/long_calls.ts).
function tool(
  sessions: AgentMcpSessions,
  op: SessionOp | string,
  long: LongCalls,
  check?: (args: Record<string, unknown>) => void,
) {
  const bounded = LONG_TOOLS.has(op);
  // the answer to an op's result, with the footer
  const answer = (
    id: string,
    args: Record<string, unknown>,
    r: OpResult,
    budget: number,
  ): Answer => {
    let a = op_answer(op, args, r);
    if (r.paused !== undefined) {
      const p = paused_answer(op, id, r.paused, budget);
      a = { text: p.line + "\n" + a.text, data: { ...a.data, ...p.data } };
    }
    const next = r.data?.next;
    return stamped(a, r, next !== undefined ? " next=" + next : "");
  };
  return (
    { session, ...args }: Record<string, unknown>,
    ctx: ServerContext,
  ) => {
    const id = session as string;
    const run = (
      signal: AbortSignal,
      budget: number,
      status?: (message: string) => void,
    ) =>
      sessions.call(id, op, async (s) => {
        check?.(args);
        if (bounded === true) resume_check(op, args);
        if (bounded === false) {
          return answer(id, args, await s.request(op, args) as OpResult, 0);
        }
        const unwatch = long.watch(s, id, op, status);
        try {
          const r = await s.request(op, args, {
            budget_ms: budget,
          }) as OpResult;
          long.ended(id, op, r.paused === undefined ? "done" : "paused", r.tic);
          return answer(id, args, r, budget);
        } catch (err) {
          long.ended(
            id,
            op,
            signal.aborted ? "cancelled" : "failed",
          );
          throw err;
        } finally {
          unwatch();
        }
      }, signal);
    if (bounded === false) return run(ctx.mcpReq.signal, 0);
    if (long.wants_task(ctx)) return long.task(ctx, run);
    return run(ctx.mcpReq.signal, long.call_budget);
  };
}

// exec: the code's calls are requests to the session's child, one each, from
// here (mcp/exec.ts): the child has no process to start. It runs here, not in
// the child, so its time is its own max_ms (at most 55 s, a call's budget) and
// it is never parked. It is still watched: the child's progress lines of a long
// call it makes, and a report after a call once a second (PROGRESS_MS) from the
// observation that call returned, become events; a request that declares
// Tasks gets a task, whose status message follows them and which tasks/cancel
// stops as a cancel does (mcp/long_calls.ts).
function exec_tool(sessions: AgentMcpSessions, long: LongCalls) {
  return (
    { session, ...args }: Record<string, unknown>,
    ctx: ServerContext,
  ) => {
    const id = session as string;
    const run = (
      signal: AbortSignal,
      _budget: number,
      status?: (message: string) => void,
    ) =>
      sessions.call(id, "exec", async (s) => {
        const unwatch = long.watch(s, id, "exec", status);
        let last = -Infinity; // the first call reports at once
        const watched = {
          request: async (op: string, ...a: unknown[]) => {
            const r = await s.request(op, a[0] as Record<string, unknown>);
            const now = performance.now();
            const o = r as OpResult;
            if (now - last >= PROGRESS_MS && o.data?.status !== undefined) {
              last = now;
              long.report(
                id,
                "exec",
                { tic: o.tic, status: o.data.status },
                status,
              );
            }
            return r;
          },
          cancel: () => s.cancel(),
        };
        try {
          const { result, tic, hash } = await exec_session(
            watched,
            args,
            signal,
          );
          const r = { text: JSON.stringify(result), tic, hash };
          long.ended(id, "exec", "done", tic);
          return stamped(op_answer("exec", args, r), r);
        } catch (err) {
          long.ended(id, "exec", signal.aborted ? "cancelled" : "failed");
          throw err;
        } finally {
          unwatch();
        }
      }, signal);
    if (long.wants_task(ctx)) return long.task(ctx, run);
    return run(ctx.mcpReq.signal, 0);
  };
}

// cmd: runs text, and keeps what it printed until the next, for from to read
// in pages. Reading a page runs no op but observe, for the tic and hash.
function cmd_tool(sessions: AgentMcpSessions) {
  const outputs = new WeakMap<AgentMcpSession, string>();
  return (args: z.infer<typeof CMD_ARGS>, ctx: ToolContext) => {
    const { session, text, from } = args;
    return sessions.call(session, "cmd", async (s) => {
      if ((text === undefined) === (from === undefined)) {
        throw new Error("cmd takes text or from (one of them)");
      }
      if (text !== undefined) {
        outputs.delete(s);
        const r = await s.request("cmd", { text }) as OpResult;
        outputs.set(s, r.text);
        return stamped(cmd_page(r.text, 0), r);
      }
      const all = outputs.get(s);
      if (all === undefined) {
        throw new Error("cmd: no output to read yet: send text first");
      }
      const page = cmd_page(all, from!); // one of them is set
      const r = await s.request("observe", { ents: 0 }) as OpResult;
      return stamped(page, r);
    }, ctx.mcpReq.signal);
  };
}

// What a tool handler is given besides its arguments: the request's signal
// aborts on notifications/cancelled
type ToolContext = { mcpReq: { signal: AbortSignal } };

const LOCAL = { destructiveHint: false, openWorldHint: false };

// A tool's name, description, schema and annotations
type ToolSpec = {
  description: string;
  inputSchema: z.ZodObject;
  annotations: Record<string, boolean>;
};

const READ = {
  ...LOCAL,
  readOnlyHint: true,
  idempotentHint: true,
};

const KEY_DESC =
  "Presses a key for the menus or console: one character, or enter escape up down left right tab backspace space ` ~";
const BENCH_KEY_DESC =
  "Presses a key for the menus: one character, or enter escape up down left right tab backspace space. The console's keys are refused, and while the console is up (with no game) only escape, which opens the menu";

// The play ops each profile lists, in order, with what it lists them as.
// dev's step also takes a format (mcp/dev_tools.ts DEV_STEP_FORMAT).
function play_tools(
  profile: AgentMcpProfile,
  dev: DevTools | null = null,
): [SessionOp | "exec", ToolSpec][] {
  const bench = profile === "benchmark";
  const step: ToolSpec = {
    description:
      "Holds buttons and turns for a number of tics (1/72 s each), then returns the observation. Past a minute it waits where it is and gives a handle: call it again with resume (any other call drops it). A cancel stops it at its next tic.",
    inputSchema: bench ?
      BENCH_STEP_ARGS :
      dev !== null ?
      STEP_ARGS.extend({ format: dev.DEV_STEP_FORMAT }) :
      STEP_ARGS,
    annotations: { ...LOCAL, idempotentHint: false },
  };
  const start: ToolSpec = {
    description:
      "Starts a new single-player game and returns the first observation. A seed makes the run reproducible.",
    inputSchema: bench ? BENCH_START_ARGS : START_ARGS,
    // it ends the session's game
    annotations: { ...LOCAL, destructiveHint: true, idempotentHint: false },
  };
  const observe: ToolSpec = {
    description:
      "Returns the observation without advancing the game or changing anything. Lists the events no other call has returned, or those from a cursor.",
    inputSchema: bench ? BENCH_OBSERVE_ARGS : OBSERVE_ARGS,
    annotations: READ,
  };
  const key: ToolSpec = {
    description: bench ? BENCH_KEY_DESC : KEY_DESC,
    inputSchema: KEY_ARGS,
    annotations: LOCAL,
  };
  const menu: ToolSpec = {
    description:
      "Selects the open menu row with that id, or whose label contains the text (main, single player, multiplayer and quit menus, Options and its pages)." +
      (bench ? " Options' Go to console is refused." : ""),
    inputSchema: MENU_ARGS,
    annotations: LOCAL,
  };
  if (bench) {
    return [
      ["start", start],
      ["step", step],
      ["observe", observe],
      ["key", key],
      ["menu", menu],
    ];
  }
  return [
    ["start", start],
    ["step", step],
    ["goto", {
      description:
        "Walks to an entity (#id from the observation) or a point along the level's walk graph, then returns the observation. The first line says how it ended: arrived, blocked (and by what), took damage, new enemy, died, level changed, no path, or timeout. Past a minute it waits where it is and gives a handle: call it again with resume (any other call drops it). A cancel stops it at its next tic.",
      inputSchema: GOTO_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    }],
    ["use", {
      description:
        "Presses a button or opens a door (#id, or the one you face or can reach): walks into it, or shoots one that is shot, then returns the observation. The first line says how it ended: fired, already pressed, already moving, didn't fire or doesn't open by touch (and what opens it), or as goto ends. Past a minute it waits where it is and gives a handle: call it again with resume (any other call drops it). A cancel stops it at its next tic.",
      inputSchema: USE_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    }],
    ["turn_to", {
      description:
        "Faces an entity (#id, aiming at its centre) or an absolute yaw at once, without advancing the game, then returns the observation.",
      inputSchema: TURN_TO_ARGS,
      annotations: { ...LOCAL, idempotentHint: true },
    }],
    ["attack", {
      description:
        "Aims at an entity (#id) every tic and fires while it is in sight, without moving, then returns the observation. The first line says how it ended: killed, gone, out of sight, out of ammo, out of reach (axe), new enemy, died, level changed, or timeout. Past a minute it waits where it is and gives a handle: call it again with resume (any other call drops it). A cancel stops it at its next tic.",
      inputSchema: ATTACK_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    }],
    ["observe", observe],
    ["cmd", {
      description:
        `Runs Quake console text (e.g. "god", "give s 50", "map <name>") and returns what it printed, a page at a time: from: N reads on, and runs nothing. In a game it runs one tic, or two when a local server runs it and replies (its QuakeC sees the command with the next move; more for a remote server).`,
      inputSchema: CMD_ARGS,
      // quit and map end the game
      annotations: { ...LOCAL, destructiveHint: true },
    }],
    ["key", key],
    ["menu", menu],
    ["exec", {
      description:
        "Runs JavaScript against the play functions, to loop over observe and step without a call each. The code is the body of an async function: start, step, goto, use, turn_to, attack, observe, cmd, key and menu are its parameters, each taking the tool's arguments as one object (no session) and resolving with the observation's fields and its text, tic and hash. Return what you want to see. It runs with no files, network or environment, for at most max_tics game tics and max_ms ms, with Math.random seeded. The result lists the calls, the tics used and the seed: with the footer's hash they repeat the run.",
      inputSchema: EXEC_ARGS,
      // it may start a game or run quit
      annotations: { ...LOCAL, destructiveHint: true, idempotentHint: false },
    }],
  ];
}

/** mcp/dev_tools.ts, which only the dev profile imports */
export type DevTools = typeof import("./mcp/dev_tools.ts");

/**
 * Builds the server with the profile's tools, over a connection's sessions.
 * serveStdio calls it once per connection. A tool the profile doesn't have
 * isn't listed; the benchmark child refuses its ops too. The dev profile
 * needs mcp/dev_tools.ts, passed in as dev.
 */
export function agent_mcp_server(
  sessions: AgentMcpSessions,
  profile: AgentMcpProfile = "play",
  dev: DevTools | null = null,
  limits: LongCallsOptions = {},
): McpServer {
  if ((profile === "dev") !== (dev !== null)) {
    throw new Error("agent_mcp_server: the dev tools are the dev profile's");
  }
  const words: GuideProfile = profile === "benchmark" ? "benchmark" : "play";
  // the profile's own topic, for the guide tool and the skill alike
  const extra: GuideExtra | null = dev !== null ?
    { topic: dev.DEV_GUIDE_TOPIC, text: dev.DEV_GUIDE } :
    null;
  const long = new LongCalls({ scrub: agent_mcp_scrub, ...limits });
  const server = new McpServer(SERVER_INFO, {
    instructions: dev !== null ?
      dev.DEV_INSTRUCTIONS :
      agent_instructions(words),
    // Tasks and Events, served to 2026-07-28 clients only, and the guide as
    // a skill, served to clients that ask for the Skills extension
    extensions: [...long.extensions, guide_skills(words, extra)],
  });
  server.server.onclose = () => long.close();

  const topics = guide_topics(words, extra);
  server.registerTool("guide", {
    description: "How to play" + (dev !== null ? " or build" : "") +
      ", by topic. Needs no session.",
    inputSchema: z.strictObject({
      topic: z.enum(topics).optional().describe("Default overview"),
    }),
    outputSchema: OUTPUTS.guide,
    annotations: READ,
  }, ({ topic = "overview" }: { topic?: string }) => {
    const text = guide_text(topic, words, extra);
    return reply("guide", { text, data: { topic, text } });
  });

  server.registerResource("observation", OBSERVATION_URI, {
    description: "The JSON Schema of an observation's structured output",
    mimeType: "application/schema+json",
  }, () => ({
    contents: [{
      uri: OBSERVATION_URI,
      mimeType: "application/schema+json",
      text: JSON.stringify(z.toJSONSchema(OBSERVATION_SCHEMA)),
    }],
  }));

  if (dev !== null) {
    server.registerTool(
      "open",
      { ...dev.DEV_OPEN, outputSchema: OUTPUTS.open },
      (args: Parameters<DevTools["dev_session_open"]>[0], ctx: ToolContext) =>
        sessions.open_with(
          (signal) => dev.dev_session_open(args, signal),
          ctx.mcpReq.signal,
        ),
    );
  } else {
    server.registerTool(
      "open",
      {
        description:
          "Starts a session: a headless game in a process of its own, on the repository's data or the content base, game and gamedir name. Returns its id, which every other tool takes, and its start map.",
        inputSchema: OPEN_ARGS,
        outputSchema: OUTPUTS.open,
        annotations: { ...LOCAL, idempotentHint: false },
      },
      (args: z.infer<typeof OPEN_ARGS>, ctx: ToolContext) =>
        sessions.open(args, ctx.mcpReq.signal),
    );
  }

  server.registerTool("close", {
    description:
      "Ends a session and its process, after the calls sent to it before.",
    inputSchema: CLOSE_ARGS,
    outputSchema: OUTPUTS.close,
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  }, ({ session }: { session: string }) => sessions.close(session));

  for (const [op, spec] of play_tools(profile, dev)) {
    const outputSchema = OUTPUTS[op];
    if (op === "cmd") {
      server.registerTool(
        op,
        { ...spec, inputSchema: CMD_ARGS, outputSchema },
        cmd_tool(sessions),
      );
    } else if (op === "exec") {
      server.registerTool(
        op,
        { ...spec, outputSchema },
        exec_tool(sessions, long),
      );
    } else {
      server.registerTool(
        op,
        { ...spec, outputSchema },
        tool(sessions, op, long),
      );
    }
  }
  for (const [op, { check, ...spec }] of dev?.DEV_TOOLS ?? []) {
    server.registerTool(
      op,
      { ...spec, outputSchema: OUTPUTS[op] },
      tool(sessions, op, long, check),
    );
  }
  return server;
}

/** agent_mcp_serve's options */
export type AgentMcpServeOptions = {
  profile?: AgentMcpProfile; // the tools listed, and the children (default play)
  dev?: DevTools; // mcp/dev_tools.ts, which the dev profile needs
  open?: AgentMcpOpener; // how a play session starts (default: a child of the profile)
  max_sessions?: number; // open at once (default AGENT_MCP_MAX_SESSIONS)
  cancel_grace?: number; // ms (default AGENT_MCP_CANCEL_GRACE)
  call_budget?: number; // ms a long call runs (default AGENT_MCP_CALL_BUDGET)
  task_budget?: number; // ms one as a task runs (default AGENT_MCP_TASK_BUDGET)
  onclose?: () => void; // after the connection has closed
};

/**
 * Serves MCP over a pair of streams (the process's stdin and stdout, or a
 * test's), one JSON-RPC message per line. Closing the connection, or the
 * handle, ends its sessions.
 */
export function agent_mcp_serve(
  input: Readable,
  output: Writable,
  options: AgentMcpServeOptions = {},
): { close(): Promise<void>; sessions: AgentMcpSessions } {
  const { profile = "play" } = options;
  const dev = options.dev ?? null;
  const sessions = new AgentMcpSessions(
    options.open ??
      ((content, signal) => {
        // the dev profile's open is dev_tools.ts's, which needs no opener
        if (profile === "dev") throw new Error("open: no play sessions in dev");
        return agent_mcp_open_child(content, signal, profile);
      }),
    options.max_sessions,
    options.cancel_grace,
  );
  const handle = serveStdio(() => {
    const server = agent_mcp_server(sessions, profile, dev, {
      ...(options.call_budget !== undefined ?
        { call_budget: options.call_budget } :
        {}),
      ...(options.task_budget !== undefined ?
        { task_budget: options.task_budget } :
        {}),
    });
    // agent_mcp_server's own onclose ends the tasks
    const ended = server.server.onclose;
    server.server.onclose = () => {
      ended?.();
      sessions.close_all().finally(() => options.onclose?.());
    };
    return server;
  }, {
    transport: new StdioServerTransport(input, output),
    onerror: (err: Error) => console.error("agent_mcp: " + err.message),
  });
  return {
    sessions,
    async close() {
      await handle.close();
      await sessions.close_all();
    },
  };
}

if (import.meta.main) {
  // stdout carries only protocol messages
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  const profile = agent_mcp_profile(Deno.args);
  if (profile === null) {
    console.error(
      "agent_mcp: takes no arguments but --profile=benchmark (deno task agent-mcp-bench) or --profile=dev (deno task agent-mcp-dev): open chooses each session's content (base, game, gamedir)",
    );
    Deno.exit(2);
  }
  const wrong = agent_mcp_grant_check(profile);
  if (wrong.length > 0) {
    console.error(
      "agent_mcp: the " + profile + " profile's grants don't match: " +
        wrong.join(", ") + ". Start it with deno task " +
        AGENT_MCP_TASKS[profile] + ".",
    );
    Deno.exit(2);
  }
  // the dev tools load only in dev
  const dev = profile === "dev" ? await import("./mcp/dev_tools.ts") : null;
  await serve_process_stdio(profile, dev);
}

// The stdio entry point: serves until stdin ends or a signal
async function serve_process_stdio(
  profile: AgentMcpProfile,
  dev: DevTools | null,
): Promise<void> {
  const process = (await import("node:process")).default;
  const { PassThrough } = await import("node:stream");
  let served: { sessions: AgentMcpSessions } | null = null;
  let exiting = false;
  const exit = () => {
    if (exiting === true) return;
    exiting = true;
    (served?.sessions.close_all() ?? Promise.resolve()).finally(() => {
      process.stdout.write("", () => Deno.exit(0));
    });
  };
  // A second signal doesn't wait for the children: they see stdin end
  const signalled = () => {
    if (exiting === false) return exit();
    kill_runners();
    Deno.exit(1);
  };
  Deno.addSignalListener("SIGINT", signalled);
  if (Deno.build.os !== "windows") Deno.addSignalListener("SIGTERM", signalled);

  // At end of input the SDK closes the connection and drops replies still
  // owed, so input ends here only after the queued calls have answered
  // (a client may pipe a script of calls and close stdin). exit runs from
  // here too, as a client that never spoke leaves no connection to close.
  const input = new PassThrough();
  process.stdin.pipe(input, { end: false });
  process.stdin.on("end", () => {
    served?.sessions.drain().then(() => {
      input.end();
      exit();
    });
  });
  served = agent_mcp_serve(input, process.stdout, {
    profile,
    ...(dev !== null ? { dev } : {}),
    onclose: exit,
  });
}

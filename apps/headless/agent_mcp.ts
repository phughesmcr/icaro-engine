// Origin: Icaro
//
// MCP server for agents: plays Quake headless (apps/headless/host.ts) and
// exposes the agent API of apps/headless/agent/api.ts (window.icaro in the
// browser) as MCP
// tools, so Claude Code and other MCP clients can play without a browser.
// Web-only addition: no C counterpart. The design is
// docs/design/agent-interface.md ("MCP server on Deno").
//
//   deno task agent-mcp                    (stdio)
//   deno task agent-mcp --http [--port n]  (HTTP: agent_mcp_http.ts)
//   claude mcp add icaro -- deno run --no-prompt --allow-read --allow-env=ICARO_DATA,HOME,USERPROFILE apps/headless/agent_mcp.ts
//
// Both run from the repository root. They read the game data folder
// (src/platform/deno/data_dir.ts: $ICARO_DATA, else ~/.quake), wherever it is, hence the
// unscoped --allow-read (a task can't name a folder resolved at run time).
// With no arguments the repository's data (src/platform/deno/game_data.ts) is mounted.
// Arguments after the command choose other content in that folder (see
// agent_mcp_parse_args). They are arguments of the process, not of the start
// tool, because content mounts before hostInit, which runs once. The SDK
// and zod are npm packages mapped in the root deno.json and pinned in the
// workspace deno.lock. apps/room-server/deno.json inherits that import map.
//
// Protocol: the official MCP TypeScript SDK (@modelcontextprotocol/server)
// over stdio (agent_mcp_http.ts serves the same tools over HTTP, to the 2025
// revisions only). serveStdio serves both protocol eras from one factory: clients
// that open with initialize (2024-11-05 to 2025-11-25) and 2026-07-28
// clients (server/discover, and a _meta envelope on each request). The SDK checks tool arguments against the
// zod schemas below before a handler runs. A bad argument comes back as a
// tool result with isError, and so does an error a handler throws.
//
// The game runs in lockstep: it advances only inside start, step, goto,
// attack and rl_step, one tic (1/72 s) at a time, so thinking time costs
// nothing. The SDK runs requests concurrently, so tool calls are queued here
// and run one at a time, in arrival order.
//
// Determinism: start with a seed seeds the server's gameplay randomness
// (sysSetRandomSeed) and replaces the clock with a virtual one that
// advances one tic per frame (sysSetClockOverride). The same seed, map,
// skill and calls then give the same state: every result ends with the tic
// count and a hash of the server's state (agentStateHash) to compare.
//
// The engine prints to console.log, and stdout belongs to the protocol, so
// the stdio entry point sends console output to stderr before it loads the
// engine. Engine modules are loaded on the first tool call.
//
// Fair play: the map tier and truth: true read the server's state or geometry
// the player can't see, so a call that asks for either is refused unless a
// local server runs (sv.active); a truth left out is simply off then. No bot
// joins a public room: headlessInit registers no remote transports, and the
// task allows the network on 127.0.0.1 only.

import { McpServer } from "@modelcontextprotocol/server";
import {
  serveStdio,
  StdioServerTransport,
} from "@modelcontextprotocol/server/stdio";
import type { StdioServerHandle } from "@modelcontextprotocol/server/stdio";
import type { Readable, Writable } from "node:stream";
import * as z from "zod";
import {
  agent_mcp_http_args,
  agent_mcp_http_listen,
  agent_mcp_http_token,
  HTTP_HOSTNAME,
  HTTP_PATH,
} from "./agent_mcp_http.ts";
import {
  GD_BASE_DIR,
  GD_BASE_MAPS,
  GD_DATA_DIR,
  GD_ICARO_DIR,
  GD_MAPS,
  GD_TITLE,
} from "../../src/platform/deno/game_data.ts";
// A leaf module with no engine state: the schemas need the limits before the
// engine loads
import {
  ATTACK_DEFAULT_TICS,
  ATTACK_MAX_TICS,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
  MAP_MAX_SIZE,
  RL_DEFAULT_TICS,
  RL_MAX_ENTS,
  RL_MAX_RAYS,
  RL_MAX_TICS,
} from "./agent/limits.ts";
import type { AgentAction } from "./agent/api.ts";

/** The engine modules the tools call, loaded on the first call. */
type Engine = {
  agent: typeof import("./agent/api.ts");
  sys: typeof import("../../src/platform/sys.ts");
  cmd: typeof import("../../src/console/cmd.ts");
  cmdState: typeof import("../../src/console/cmd_state.ts");
  pak: typeof import("../../src/fs/game_files.ts");
};

export const SERVER_INFO = { name: "icaro-engine", version: "0.2.0" };

// Virtual clock origin, seconds (any constant works; it only has to be the
// same on every seeded start)
const CLOCK_BASE = 1;

// CONTENT

const MISSION_PACK_FLAGS = ["-rogue", "-hipnotic", "-quoth"];

// -base names: apps/web/src/main.ts's ?base= (baseDirs in
// src/games/quake/products.ts, URLCFG_BASE_DIRS in
// src/platform/browser/url_config.ts, and id1;
// apps/headless/tests/agent_mcp_content_test.js checks that they agree)
export const AGENT_MCP_BASES = [
  "id1",
  "rerelease",
  "librequake",
  "icaro",
] as const;
type Base = typeof AGENT_MCP_BASES[number];

/** The content the process's arguments chose */
export type AgentMcpContent = {
  base: Base | null; // null: the repository's data (src/platform/deno/game_data.ts)
  argv: string[]; // the engine's game flags: -hipnotic, -game <dir>...
  gamedirs: string[]; // -gamedir names: <data>/<name>
  serverWorker?: boolean; // -serverworker: the server in a Worker
};

const DEFAULT_CONTENT: AgentMcpContent = { base: null, argv: [], gamedirs: [] };

export const AGENT_MCP_USAGE = `arguments: [--http [--port <n>]] [-base ${
  AGENT_MCP_BASES.join("|")
}] [-rogue] [-hipnotic] [-quoth] [-game <name>]... [-gamedir <name>]... [-serverworker]`;

/**
 * Parses the server's command line. Throws on anything it doesn't know.
 *
 * -base <name>: the data, as the browser's ?base=. id1 is id's own data,
 *   <data>/id1/, with game directories in <data>. rerelease and librequake are
 *   <data>/<name>, holding id1/ and the game directories, and so is icaro
 *   (Icaro's own base, `deno task base-build`). Without -base, the
 *   repository's data (src/platform/deno/game_data.ts).
 * -rogue, -hipnotic, -quoth, -game <name>: common.c COM_InitFilesystem's game
 *   directories, <basedir>/<name>, with their mission-pack flags.
 * -gamedir <name>: mounts <data>/<name> over those, whatever the base
 *   (headlessInit's gameDirs). It sets no mission-pack flags.
 *
 * A <name> must pass sys.ts comGameDirIsValid, so no argument can name a
 * path.
 */
export async function agent_mcp_parse_args(
  args: string[],
): Promise<AgentMcpContent> {
  const { comGameDirIsValid } = await import("../../src/platform/sys.ts");
  const content: AgentMcpContent = { base: null, argv: [], gamedirs: [] };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (MISSION_PACK_FLAGS.includes(arg)) {
      content.argv.push(arg);
    } else if (arg === "-base") {
      const name = args[++i];
      const base = AGENT_MCP_BASES.find((b) => b === name);
      if (base === undefined) {
        throw new Error(
          "-base takes " + AGENT_MCP_BASES.join(", ") + ", not " +
            JSON.stringify(name ?? ""),
        );
      }
      if (content.base !== null) throw new Error("-base is given twice");
      content.base = base;
    } else if (arg === "-serverworker") {
      content.serverWorker = true;
    } else if (arg === "-game" || arg === "-gamedir") {
      const name = args[++i];
      if (name === undefined || comGameDirIsValid(name) === false) {
        throw new Error(
          arg + " takes a game directory name, not " +
            JSON.stringify(name ?? ""),
        );
      }
      if (arg === "-game") content.argv.push(arg, name);
      else content.gamedirs.push(name);
    } else {
      throw new Error("unknown argument " + JSON.stringify(arg));
    }
  }

  return content;
}

/** headlessInit's options for content; <data> is the game data folder. */
export function agent_mcp_headless_options(content: AgentMcpContent) {
  const data_dir = GD_DATA_DIR.slice(0, -1);
  const opts: {
    base?: string;
    pak?: string;
    pakSequence?: boolean;
    argv: string[];
    gameDirs: string[];
  } = {
    argv: content.argv.slice(),
    gameDirs: content.gamedirs.map((name) => data_dir + "/" + name),
  };

  if (content.base === "librequake") {
    opts.base = GD_BASE_DIR;
  } else if (content.base === "rerelease") {
    opts.base = data_dir + "/rerelease";
  } else if (content.base === "id1") {
    opts.base = data_dir;
  } else if (content.base === "icaro") {
    opts.base = GD_ICARO_DIR;
  }

  return opts;
}

// Whether content is the repository's data alone, whose maps GD_MAPS names
function is_repository_data(content: AgentMcpContent): boolean {
  return (content.base === null || content.base === "librequake") &&
    content.argv.length === 0 && content.gamedirs.length === 0;
}

// What the tool texts call the content, and the maps they name. Other data
// has its own maps: every id game and most mods have a start map.
function content_names(content: AgentMcpContent) {
  if (is_repository_data(content)) {
    return { title: GD_TITLE, level: GD_MAPS.level, next: GD_MAPS.next };
  }
  if (
    content.base === "icaro" && content.argv.length === 0 &&
    content.gamedirs.length === 0
  ) {
    return {
      title: "-base icaro",
      level: GD_BASE_MAPS.hub,
      next: GD_BASE_MAPS.next,
    };
  }
  const words = [
    "-base " + (content.base ?? "librequake"),
    ...content.argv,
    ...content.gamedirs.map((name) => "-gamedir " + name),
  ];
  return { title: words.join(" "), level: "start", next: "start" };
}

let content: AgentMcpContent = DEFAULT_CONTENT;

/**
 * Chooses what the engine mounts. The process has one host, so it throws once
 * the engine has started to load.
 */
export function agent_mcp_set_content(chosen: AgentMcpContent): void {
  if (engine !== null) {
    throw new Error("agent_mcp_set_content: the engine is already loaded");
  }
  content = chosen;
}

// The client reads this, and the tools' descriptions, before the paks are
// mounted, and they choose the game module (icaro-module.txt). So it has to be
// true of every module.
const instructions = (names: ReturnType<typeof content_names>) =>
  `Plays Quake (${names.title}) headless. The game is frozen between calls and advances only in start, step, goto and attack (72 tics = 1 s of game time).
Start with start {map: "${names.level}", skill: 1}. Each result is an observation:
- a status line (map, time, hp, kills, secrets, pos, yaw, pitch; also armor, weapon, ammo and keys in a game that has them);
- entity lines "#id kind distance yawN [pitchN] [hidden] [hpN]": step with {yaw: N} to face one;
- events since the last call (pickups, damage, messages, level changes);
- with map: N (step, goto, turn_to, attack, observe), an N x N ASCII map of 32-unit cells around you, turned so you are "^" at the centre facing up (left is left): . floor at your height, + higher (a ledge or stairs up), - lower (a drop), # wall, ~ water, ! slime or lava, blank nothing to stand on or not in view; D door, L lift, B button, E exit, T teleporter, M monster, P player, w weapon, k key, i other item, x explosive box, * projectile;
- "tic=N hash=H": tics since start and a hash of the game state.
step holds buttons for N tics, then releases them; with hold: true they stay down until a step names buttons (buttons: "" releases): buttons forward back moveleft moveright left right lookup lookdown jump attack speed up down strafe use. yaw: degrees, + turns left. pitch: + looks down. face: absolute yaw. impulse 1-8 selects a weapon in a game that has them.
Walk into buttons and doors to use them; shoot some buttons. "exit" entities are level exits: walk into them.
goto {id} or goto {pos: [x, y, z]} walks there along the level's walk graph (doors, lifts, teleporters, drops and jumps included) and stops early when hurt; when blocked it names what blocks the way and how it opens (a key, a button #id, shoot it).
turn_to {id} faces an entity (or {yaw} an absolute yaw) without advancing the game. attack {id} aims at it every tic and fires while it is in sight, until it is killed, gone, out of sight, you are out of ammo (or have only the axe and are out of reach), hurt to death, or max_tics; it doesn't move.
goto and attack also stop when a monster comes into sight ("new enemy #id kind ..."): attack it, or call again with stop_on_enemy: false. Each monster stops only one call.
cmd runs console commands (god, give, map ${names.next}, ...). key and menu drive the menus.
rl_spec and rl_step are for RL programs, not for reading: a fixed-size numeric observation (JSON), a MultiDiscrete action and a reward.
screenshot has no pixels here (no renderer headless): it says so. Read the observation's text instead.`;

const BUTTONS_DESC =
  'Buttons held for the step, comma separated: forward back moveleft moveright left right lookup lookdown jump attack speed up down strafe use. Left out, the ones a hold left down stay held; "" releases them';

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

// Tool argument schemas. Strict: an unknown argument is an error.

// The screen tier needs WebGL, which the headless host doesn't have
const SCREENSHOT_HEADLESS =
  "screenshot: not available headless: this server has no renderer, so no pixels. Play in a browser (?agent=lockstep) for icaro.screenshot(width), a JPEG data URL, and icaro.screen_rgba(width, height), RGBA bytes; here, the observation's text, entity lines and map describe the view.";

const SCREENSHOT_ARGS = z.strictObject({
  width: int(32, 1920).optional().describe("Image width in pixels"),
});
const MAP_NAME = z.string().regex(/^[A-Za-z0-9_]+$/).optional();
const start_map = (level: string) =>
  MAP_NAME.describe(
    "Map name, e.g. " + level + " (default)" +
      (level !== GD_MAPS.hub ? " or " + GD_MAPS.hub : ""),
  );
const START_ARGS = z.strictObject({
  map: start_map(GD_MAPS.level),
  skill: int(0, 3).optional().describe(
    "0 easy, 1 normal (default), 2 hard, 3 nightmare",
  ),
  seed: z.number().int().optional().describe(
    "Seeds the gameplay randomness and the clock. Omit for an unseeded game",
  ),
});

const STEP_ARGS = z.strictObject({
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
  map,
});

const GOTO_ARGS = z.strictObject({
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
  map,
});

const TURN_TO_ARGS = z.strictObject({
  id: int(1, 65535).optional().describe(
    "Entity number to face, as #id in the observation",
  ),
  yaw: z.number().optional().describe("An absolute yaw to face instead"),
  ents,
  map,
});

const ATTACK_ARGS = z.strictObject({
  id: int(1, 65535).describe("Entity number, as #id in the observation"),
  max_tics: int(1, ATTACK_MAX_TICS).optional().describe(
    "Give up after this many tics (default " + ATTACK_DEFAULT_TICS +
      " = 10 s; at most " + ATTACK_MAX_TICS + ")",
  ),
  stop_on_enemy,
  ents,
  map,
});

const RL_LAYOUT = {
  ents: int(0, RL_MAX_ENTS).optional().describe(
    "Entity slots, nearest first (default 16)",
  ),
  rays: int(0, RL_MAX_RAYS).optional().describe(
    "Wall-distance rays at eye height, evenly round from straight ahead (default 32)",
  ),
  map: int(0, MAP_MAX_SIZE).optional().describe(
    "Map tier cells across as codes (0 none, the default; else odd, 5 or more)",
  ),
  truth: z.boolean().optional().describe(
    "Server-side facts (monster hp, doors, exits). Default true",
  ),
};

const RL_SPEC_ARGS = z.strictObject(RL_LAYOUT);

const RL_STEP_ARGS = z.strictObject({
  action: z.array(z.number().int().min(0)).length(8).describe(
    "move strafe turn look attack jump speed weapon: one index each (rl_spec's action.values)",
  ),
  tics: int(0, RL_MAX_TICS).optional().describe(
    "Tics to run (default " + RL_DEFAULT_TICS + "); fewer if the episode ends",
  ),
  reward: z.strictObject({
    kill: z.number().optional(),
    secret: z.number().optional(),
    hurt: z.number().optional(),
    death: z.number().optional(),
    exit: z.number().optional(),
    tic: z.number().optional(),
  }).optional().describe("Reward weights over the defaults in rl_spec"),
  ...RL_LAYOUT,
});

const OBSERVE_ARGS = z.strictObject({
  ents,
  truth: z.boolean().optional().describe(
    "Add server-side facts (monster hp, doors, exits). Default true",
  ),
  map,
});

const CMD_ARGS = z.strictObject({ text: z.string() });

const KEY_ARGS = z.strictObject({
  name: z.string(),
  count: int(1, 64).optional().describe("Presses (default 1)"),
});

const MENU_ARGS = z.strictObject({ label: z.string() });

// ENGINE

let engine: Promise<Engine> | null = null;
let game_origin = 0; // agentTics() when the current game started

// Loads the engine and starts the headless host in lockstep (once)
export function agent_mcp_engine(): Promise<Engine> {
  if (engine !== null) return engine;
  const chosen = content;
  engine = (async () => {
    const headless = await import("./host.ts");
    const { contentGame } = await import("../../src/games/client_registry.ts");
    const { joinMenuPorts } = await import("../../src/ui/menu/join.ts");
    await headless.headlessInit(contentGame, {
      ...agent_mcp_headless_options(chosen),
      menuPorts: joinMenuPorts,
      ...(chosen.serverWorker === true && {
        serverWorker: true,
        serverWorkerEntry: new URL(
          "./agent/server_worker_entry.ts",
          import.meta.url,
        ),
      }),
    });
    const e: Engine = {
      agent: await import("./agent/api.ts"),
      pak: await import("../../src/fs/game_files.ts"),
      sys: await import("../../src/platform/sys.ts"),
      cmd: await import("../../src/console/cmd.ts"),
      cmdState: await import("../../src/console/cmd_state.ts"),
    };
    e.agent.agentServerLink(headless.headlessServerWorker());
    e.agent.agentAttach("lockstep");
    return e;
  })();
  return engine;
}

// The browser hints in api.ts's text name window.icaro calls
function mcp_text(text: string): string {
  return text.replaceAll('icaro.new_game("lq_e1m1", 1)', "the start tool")
    .replaceAll("icaro.cmd", "the cmd tool");
}

async function footer(e: Engine): Promise<string> {
  const hash = await e.agent.agentStateHashNow();
  return "tic=" + (e.agent.agentTics() - game_origin) +
    (hash !== "" ? " hash=" + hash : "");
}

/**
 * Seeds before the map loads, after the old game is gone, so the load and
 * everything after it draw from the seeded generator and the virtual clock.
 * Without a seed, both go back to the engine's defaults.
 */
async function agent_mcp_start(
  e: Engine,
  args: z.infer<typeof START_ARGS>,
): Promise<string> {
  const map = args.map ?? content_names(content).level;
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

// TOOLS

// Calls run one at a time, in arrival order
let call_queue: Promise<unknown> = Promise.resolve();

// The fair-play gate (see the header). start's map is a name, not a size
function require_server(e: Engine, args: unknown): void {
  if (e.agent.agentServerActive()) return;
  const { map, truth } = (args ?? {}) as { map?: unknown; truth?: unknown };
  const tier = truth === true ?
    "truth" :
    typeof map === "number" && map > 0 ?
    "the map tier" :
    null;
  if (tier !== null) {
    throw new Error(tier + " needs a local server: use the start tool");
  }
}

// Wraps a tool body: queues it, loads the engine, applies the gate unless the
// tool reads no game state, and adds the footer
function tool<A>(
  body: (e: Engine, args: A) => Promise<string> | string,
  gated = true,
) {
  return (args: A) => {
    const run = call_queue.then(async () => {
      try {
        const e = await agent_mcp_engine();
        if (gated === true) require_server(e, args);
        const text = await body(e, args);
        return {
          content: [{
            type: "text" as const,
            text: mcp_text(text) + "\n" + await footer(e),
          }],
        };
      } catch (err) {
        const text = "error: " +
          (err instanceof Error ? err.message : String(err));
        return { content: [{ type: "text" as const, text }], isError: true };
      }
    });
    call_queue = run.catch(() => {});
    return run;
  };
}

// Resolves once every queued call has finished and its reply has had a turn
// to be written
export async function agent_mcp_drain(): Promise<void> {
  let q;
  do {
    q = call_queue;
    await q;
    await new Promise((r) => setTimeout(r, 0));
  } while (q !== call_queue);
}

const LOCAL = { destructiveHint: false, openWorldHint: false };

/**
 * Builds the server with the tools. serveStdio calls it once per connection.
 */
export function agent_mcp_server(): McpServer {
  const names = content_names(content);
  const server = new McpServer(SERVER_INFO, {
    instructions: instructions(names),
  });

  server.registerTool("start", {
    description:
      "Starts a new single-player game and returns the first observation. A seed makes the run reproducible.",
    inputSchema: START_ARGS.extend({ map: start_map(names.level) }),
    annotations: { ...LOCAL, idempotentHint: false },
  }, tool(agent_mcp_start));

  server.registerTool(
    "step",
    {
      description:
        "Holds buttons and turns for a number of tics (1/72 s each), then returns the observation.",
      inputSchema: STEP_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    },
    tool((e, args: z.infer<typeof STEP_ARGS>) => {
      const action: AgentAction = {};
      if (args.buttons !== undefined) action.buttons = args.buttons;
      if (args.yaw !== undefined) action.yaw = args.yaw;
      if (args.pitch !== undefined) action.pitch = args.pitch;
      if (args.face !== undefined) action.face = args.face;
      if (args.impulse !== undefined) action.impulse = args.impulse;
      if (args.hold !== undefined) action.hold = args.hold;
      return e.agent.agentStep(action, args.tics ?? 1, {
        ents: args.ents ?? 10,
        map: args.map ?? 0,
      });
    }),
  );

  server.registerTool(
    "goto",
    {
      description:
        "Walks to an entity (#id from the observation) or a point along the level's walk graph, then returns the observation. The first line says how it ended: arrived, blocked (and by what), took damage, new enemy, died, level changed, no path, or timeout.",
      inputSchema: GOTO_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    },
    tool((e, args: z.infer<typeof GOTO_ARGS>) => {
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
        ents: args.ents ?? 10,
        map: args.map ?? 0,
      });
    }),
  );

  server.registerTool(
    "turn_to",
    {
      description:
        "Faces an entity (#id, aiming at its centre) or an absolute yaw at once, without advancing the game, then returns the observation.",
      inputSchema: TURN_TO_ARGS,
      annotations: { ...LOCAL, idempotentHint: true },
    },
    tool((e, args: z.infer<typeof TURN_TO_ARGS>) => {
      const target = args.id ??
        (args.yaw !== undefined ? { yaw: args.yaw } : undefined);
      if (
        target === undefined ||
        (args.id !== undefined) === (args.yaw !== undefined)
      ) {
        throw new Error("turn_to takes id or yaw (one of them)");
      }
      return e.agent.agentTurnTo(target, {
        ents: args.ents ?? 10,
        map: args.map ?? 0,
      });
    }),
  );

  server.registerTool(
    "attack",
    {
      description:
        "Aims at an entity (#id) every tic and fires while it is in sight, without moving, then returns the observation. The first line says how it ended: killed, gone, out of sight, out of ammo, out of reach (axe), new enemy, died, level changed, or timeout.",
      inputSchema: ATTACK_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    },
    tool((e, args: z.infer<typeof ATTACK_ARGS>) =>
      e.agent.agentAttack(args.id, {
        max_tics: args.max_tics ?? ATTACK_DEFAULT_TICS,
        stop_on_enemy: args.stop_on_enemy !== false,
        ents: args.ents ?? 10,
        map: args.map ?? 0,
      })
    ),
  );

  server.registerTool(
    "observe",
    {
      description:
        "Returns the observation without advancing the game. Events are returned once.",
      inputSchema: OBSERVE_ARGS,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool((e, args: z.infer<typeof OBSERVE_ARGS>) =>
      e.agent.agentObserve({
        ents: args.ents ?? 10,
        truth: args.truth !== false,
        map: args.map ?? 0,
      })
    ),
  );

  server.registerTool(
    "rl_spec",
    {
      description:
        "For RL programs: the layout of rl_step's numeric observation (size, field offsets, per-element low and high), its action components, and the default reward weights, as JSON.",
      inputSchema: RL_SPEC_ARGS,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool(
      (e, args: z.infer<typeof RL_SPEC_ARGS>) =>
        JSON.stringify(e.agent.agentRLSpec(args)),
      false,
    ),
  );

  server.registerTool(
    "rl_step",
    {
      description:
        "For RL programs: applies an action vector for some tics and returns one line of JSON {obs, reward, terminated, why, tics} (layout from rl_spec, values to 3 decimals). Start a game with start first; after terminated, start again.",
      inputSchema: RL_STEP_ARGS,
      annotations: { ...LOCAL, idempotentHint: false },
    },
    tool(async (e, args: z.infer<typeof RL_STEP_ARGS>) => {
      const { action, tics, ...opts } = args;
      const r = await e.agent.agentRLStep(
        action,
        tics ?? RL_DEFAULT_TICS,
        opts,
      );
      return JSON.stringify({
        obs: Array.from(r.obs, (v: number) => Math.round(v * 1000) / 1000),
        reward: Math.round(r.reward * 1e6) / 1e6,
        terminated: r.terminated,
        why: r.why,
        tics: r.tics,
      });
    }),
  );

  server.registerTool(
    "cmd",
    {
      description:
        `Runs Quake console text (e.g. "god", "give s 50", "map ${names.next}") and returns what it printed. In a game it runs one tic, or two when a local server runs it and replies (its QuakeC sees the command with the next move; more for a remote server).`,
      inputSchema: CMD_ARGS,
      annotations: LOCAL,
    },
    tool(async (e, args: z.infer<typeof CMD_ARGS>) => {
      const out = await e.agent.agentCommand(args.text);
      return out !== "" ? out : "(no output)";
    }),
  );

  server.registerTool(
    "key",
    {
      description:
        "Presses a key for the menus or console: one character, or enter escape up down left right tab backspace space ` ~",
      inputSchema: KEY_ARGS,
      annotations: LOCAL,
    },
    tool((e, args: z.infer<typeof KEY_ARGS>) =>
      e.agent.agentKey(args.name, args.count ?? 1)
    ),
  );

  server.registerTool(
    "menu",
    {
      description:
        "Selects the open menu row with that id, or whose label contains the text (main, single player, multiplayer and quit menus, Options and its pages).",
      inputSchema: MENU_ARGS,
      annotations: LOCAL,
    },
    tool((e, args: z.infer<typeof MENU_ARGS>) =>
      e.agent.agentMenuSelect(args.label)
    ),
  );

  server.registerTool(
    "screenshot",
    {
      description:
        "An image of the view. Not available here: this server plays headless, with no renderer, so it always returns an error. In a browser, icaro.screenshot() and icaro.screen_rgba() give the pixels.",
      inputSchema: SCREENSHOT_ARGS,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    tool(() => {
      throw new Error(SCREENSHOT_HEADLESS);
    }),
  );

  return server;
}

/**
 * Serves MCP over a pair of streams (the process's stdin and stdout, or a
 * test's), one JSON-RPC message per line.
 */
export function agent_mcp_serve(
  input: Readable,
  output: Writable,
  onclose?: () => void,
): StdioServerHandle {
  return serveStdio(() => {
    const server = agent_mcp_server();
    if (onclose !== undefined) server.server.onclose = onclose;
    return server;
  }, {
    transport: new StdioServerTransport(input, output),
    onerror: (err: Error) => console.error("agent_mcp: " + err.message),
  });
}

if (import.meta.main) {
  // stdout carries only protocol messages: engine output goes to stderr
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  let port: number | null = null;
  try {
    const args = agent_mcp_http_args(Deno.args);
    port = args.port;
    agent_mcp_set_content(await agent_mcp_parse_args(args.rest));
  } catch (err) {
    console.error(
      "agent_mcp: " + (err instanceof Error ? err.message : String(err)),
    );
    console.error(AGENT_MCP_USAGE);
    Deno.exit(2);
  }
  if (port !== null) {
    const { token, path } = await agent_mcp_http_token(GD_DATA_DIR);
    agent_mcp_http_listen({ token, port, server: agent_mcp_server });
    console.error(
      "agent_mcp: http://" + HTTP_HOSTNAME + ":" + port + HTTP_PATH +
        ", bearer token in " + path,
    );
  } else {
    await serve_process_stdio();
  }
}

// The stdio entry point: serves until stdin ends
async function serve_process_stdio(): Promise<void> {
  const process = (await import("node:process")).default;
  const { PassThrough } = await import("node:stream");
  // At end of input the SDK closes the connection and drops replies still
  // owed, so input ends here only after the queued calls have answered
  // (a client may pipe a script of calls and close stdin).
  const input = new PassThrough();
  process.stdin.pipe(input, { end: false });
  process.stdin.on("end", () => {
    agent_mcp_drain().then(() => input.end());
  });
  // clock.ts's MessageChannel keeps the event loop alive: exit once the
  // connection is closed and stdout has flushed
  agent_mcp_serve(input, process.stdout, () => {
    process.stdout.write("", () => Deno.exit(0));
  });
}

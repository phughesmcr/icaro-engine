/// <reference lib="dom" />
// Icaro Engine: agent interface
// Web-only addition with no C counterpart. It lets an LLM agent or an RL
// harness play: compact text observations, an event log, held buttons and
// look deltas, and a lockstep clock so the game only advances when the agent
// steps it. The design is in docs/design/agent-interface.md. src/app/main.ts exposes it as
// window.icaro. Nothing here touches window or document at import time.

import {
  ca_connected,
  cl,
  cl_entities,
  cls,
  type entity_t,
  SIGNONS,
} from "../../core/client/client.ts";
import {
  IT_ARMOR1,
  IT_ARMOR2,
  IT_ARMOR3,
  IT_AXE,
  IT_GRENADE_LAUNCHER,
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_KEY1,
  IT_KEY2,
  IT_LIGHTNING,
  IT_NAILGUN,
  IT_QUAD,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUIT,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
  PITCH,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_NAILS,
  STAT_ROCKETS,
  STAT_SECRETS,
  STAT_SHELLS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  YAW,
} from "./quakedef.ts";
import { Cmd_ExecuteString, src_command } from "../../core/cmd.ts";
import { Cvar_FindVar, type cvar_t } from "../../core/cvar.ts";
import { IN_SetAgentDriven } from "../../platform/input_port.ts";
import { Host_Frame } from "../../core/host.ts";
import { Con_SetAgentHook } from "../../core/console.ts";
import { SCR_SetAgentHook } from "../../core/client/gl_screen.ts";
import {
  m_advanced,
  m_advpage,
  M_AgentState,
  m_credits,
  m_gameoptions,
  m_help,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_maps,
  M_MenuRows,
  m_mods,
  m_multiplayer,
  m_net,
  m_none,
  m_options,
  m_quit,
  m_save,
  m_search,
  m_setup,
  m_singleplayer,
  m_slist,
  m_touch,
  m_video,
  type MenuRow,
} from "./menu.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
  key_console,
  key_menu,
  key_message,
} from "../../core/keys.ts";
import { sv } from "../../core/server/server.ts";
import { type edict_t, PR_GetString } from "../../core/progs.ts";
import { trace_t } from "../../core/server/world.ts";
import { CL_ClampPitch } from "../../core/client/cl_input.ts";
import { qcvm } from "../../core/progs_state.ts";
import { key_state } from "../../core/key_state.ts";
import type { Vec3Read } from "../../core/mathlib.ts";
import type { model_t } from "../../core/mod_types.ts";
import { Agent_EnemyReset, Agent_NavBuild } from "./agent_nav.ts";
import { Agent_Map, Agent_MapText, MAP_DEFAULT_SIZE } from "./agent_map.ts";
import { Agent_WorldTrace, RL_REWARD } from "./agent_rl.ts";
import { Agent_Rendering } from "./agent_screen.ts";

export {
  Agent_Attack,
  Agent_Command,
  Agent_Goto,
  Agent_Key,
  Agent_MenuSelect,
  Agent_NavGraph,
  Agent_NewGame,
  Agent_StartsLoad,
  Agent_TurnTo,
  Agent_Use,
  ATTACK_DEFAULT_TICS,
  ATTACK_MAX_TICS,
  GOTO_DEFAULT_TICS,
  GOTO_MAX_TICS,
} from "./agent_nav.ts";
export { Agent_Map, MAP_DEFAULT_SIZE, MAP_MAX_SIZE } from "./agent_map.ts";
export {
  Agent_RLObserve,
  Agent_RLSpec,
  Agent_RLStep,
  RL_CLASSES,
  RL_DEFAULT_ENTS,
  RL_DEFAULT_RAYS,
  RL_DEFAULT_TICS,
  RL_MAX_ENTS,
  RL_MAX_RAYS,
  RL_MAX_TICS,
  RL_REWARD,
  RL_VERSION,
} from "./agent_rl.ts";
export {
  Agent_ScreenRGBA,
  Agent_Screenshot,
  Agent_ViewBuffers,
  SCREEN_MAX,
  SCREEN_MIN,
} from "./agent_screen.ts";

export const AGENT_TIC = 1 / 72; // one step tic: one 72 Hz game tick

// TYPES

/** 'realtime' leaves the game running; 'lockstep' freezes it between steps. */
export type AgentMode = "off" | "realtime" | "lockstep";

/** What an observation reports (opts of Agent_Observe and the macros). */
export interface AgentObserveOpts {
  /** entities listed (default 10, 0 for none) */
  ents?: number;
  /** events since the last observation (default true) */
  events?: boolean;
  /** with a local server, add its truth (default true) */
  truth?: boolean;
  /** true or the cells across (Agent_Map), false for none */
  map?: boolean | number;
  format?: "text" | "json";
}

/** Agent_Step's action: buttons held for the step, and look changes. */
export interface AgentStepOpts extends AgentObserveOpts {
  /** false: the step's tics draw nothing (lockstep only) */
  render?: boolean;
}

export interface AgentAction {
  /** 'forward,attack' or [ 'forward', 'attack' ] */
  buttons?: string | string[] | null;
  /** degrees, + turns left */
  yaw?: number;
  /** degrees, + looks down */
  pitch?: number;
  /** absolute yaw */
  face?: number;
  impulse?: number;
  /** leave the buttons held after the step */
  hold?: boolean;
}

/** Agent_Goto's opts. */
export interface AgentGotoOpts extends AgentObserveOpts {
  max_tics?: number;
  stop_on_damage?: boolean;
  stop_on_enemy?: boolean;
}

/** Agent_Attack's opts. */
export interface AgentAttackOpts extends AgentObserveOpts {
  max_tics?: number;
  stop_on_enemy?: boolean;
}

/** The open menu (Agent_Menu). */
export interface AgentMenu {
  menu: string;
  /** index into rows, or -1 (the quit menu has no cursor) */
  cursor: number;
  rows: MenuRow[];
}

/** A point for goto: [ x, y, z ] or { x, y, z }. */
export interface AgentXYZ {
  x: number;
  y: number;
  z: number;
}

/** One entity line of an observation (Agent_Describe). */
export interface AgentEntity {
  id: number;
  kind: string | null;
  dist: number;
  yaw: number;
  pitch: number;
  dz: number;
  visible: boolean | null;
  hp: number | null;
  x: number;
  y: number;
  z: number;
}

/** Agent_Entities' list; `more` counts the ones left out. */
export type AgentEntities = AgentEntity[] & { more?: number };

/** Agent_Map's result. */
export interface AgentMapView {
  size: number;
  cell: number;
  yaw: number;
  x: number;
  y: number;
  z: number;
  rows: string[];
}

/** Agent_Observe with format 'json'. */
export interface AgentObservation {
  status: string;
  ui: string;
  mode: AgentMode;
  tics: number;
  entities: AgentEntities;
  more: number;
  events: string[];
  map: AgentMapView | null;
}

/** The rl layout (Agent_RLLayout). */
export interface AgentRLOpts extends Omit<AgentObserveOpts, "map"> {
  /** map cells across: 0 or odd, 5-41 */
  map?: number;
  rays?: number;
  /** weights over RL_REWARD */
  reward?: Partial<Record<keyof typeof RL_REWARD, number>>;
  /** false: rl_step's tics draw nothing */
  render?: boolean;
}

/** Agent_RLStep's result. */
export interface AgentRLResult {
  obs: Float32Array;
  reward: number;
  terminated: boolean;
  why: string;
  tics: number;
}

// STATE

export let agent_mode: AgentMode = "off";
let agent_tics = 0; // tics stepped in lockstep since attach

// Event log: a ring of short text lines with sequence numbers
const EVENT_MAX = 256;
const agent_events: string[] = new Array(EVENT_MAX).fill("");
export let event_seq = 0; // number of events ever pushed
export let event_read = 0; // first event not yet returned by Agent_Observe
let con_partial = ""; // console text since the last newline

// Previous values, for the stat-change events
const prev_stats = new Int32Array(32);
let prev_items = 0;
let prev_map = "";
let prev_intermission = 0;
let prev_valid = false;

// Buttons held for the current step (names from AGENT_BUTTONS)
export const held_buttons = new Set<string>();
export const AGENT_KEYNUM = "4095"; // a key number no real key uses, so KeyUp matches our KeyDown

// cvars that lockstep pins, with the values to restore on detach
const LOCKSTEP_CVARS = [["host_framerate", String(AGENT_TIC)], [
  "host_timescale",
  "0",
], ["host_maxfps", "72"]];
const saved_cvars = new Map<string, string>();

export function set_event_read(seq: number) {
  event_read = seq;
}

// TABLES

// Action button names to the client's +/- commands
export const AGENT_BUTTONS: Record<string, string> = {
  forward: "forward",
  back: "back",
  moveleft: "moveleft",
  moveright: "moveright",
  left: "left",
  right: "right",
  lookup: "lookup",
  lookdown: "lookdown",
  jump: "jump",
  attack: "attack",
  speed: "speed",
  up: "moveup",
  down: "movedown",
  strafe: "strafe",
  use: "use",
};

// Model names (without progs/ or maps/ and the extension) to short kinds.
// id1 only; anything else reports its file name.
const MODEL_KINDS: Record<string, string | undefined> = {
  soldier: "grunt",
  dog: "dog",
  ogre: "ogre",
  knight: "knight",
  hknight: "death_knight",
  demon: "fiend",
  shambler: "shambler",
  zombie: "zombie",
  wizard: "scrag",
  fish: "fish",
  shalrath: "vore",
  enforcer: "enforcer",
  tarbaby: "spawn",
  oldone: "shub",
  boss: "chthon",
  player: "player",
  backpack: "backpack",
  g_shot: "super_shotgun",
  g_nail: "nailgun",
  g_nail2: "super_nailgun",
  g_rock: "grenade_launcher",
  g_rock2: "rocket_launcher",
  g_light: "thunderbolt",
  quaddama: "quad",
  invulner: "pentagram",
  suit: "biosuit",
  invisibl: "ring",
  w_g_key: "gold_key",
  m_g_key: "gold_key",
  b_g_key: "gold_key",
  w_s_key: "silver_key",
  m_s_key: "silver_key",
  b_s_key: "silver_key",
  end1: "rune",
  end2: "rune",
  end3: "rune",
  end4: "rune",
  b_shell0: "shells",
  b_shell1: "shells_big",
  b_nail0: "nails",
  b_nail1: "nails_big",
  b_rock0: "rockets",
  b_rock1: "rockets_big",
  b_batt0: "cells",
  b_batt1: "cells_big",
  b_bh10: "health_small",
  b_bh25: "health",
  b_bh100: "megahealth",
  b_explob: "explobox",
  b_exbox2: "explobox",
  missile: "rocket_proj",
  grenade: "grenade_proj",
  spike: "nail_proj",
  s_spike: "nail_proj",
  laser: "laser_proj",
  k_spike: "knight_proj",
  w_spike: "scrag_proj",
  v_spike: "vore_proj",
  zom_gib: "zombie_gib_proj",
  lavaball: "lavaball",
};
export const FL_MONSTER = 32; // server.h

const ARMOR_SKINS = ["green_armor", "yellow_armor", "red_armor"];

// Models never worth listing: gibs, heads, sprites, the view model
const SKIP_MODEL = /^(gib[0-9]|h_|v_|s_|bubble|flame|lavaball_sm)/;

// Brush entity classnames (server truth) to kinds; others are skipped. id's
// QuakeC renames doors (secret ones too), lifts and trains as they spawn; the
// walk graph, read from the map file, and newer mods have the func_ names
export const BRUSH_KINDS: Record<string, string | undefined> = {
  func_door: "door",
  func_door_secret: "secret_door",
  func_button: "button",
  func_plat: "lift",
  func_train: "train",
  door: "door",
  plat: "lift",
  train: "train",
  func_episodegate: "gate",
  func_bossgate: "gate",
};

/** A brush entity's kind from server truth; undefined to skip it. */
export function Agent_BrushKind(ed: edict_t): string | undefined {
  const name = PR_GetString(ed.v.classname);
  // A renamed secret door keeps its use function (doors.qc)
  if (name === "door" && ed.v.use !== 0) {
    const use = qcvm.pr_functions![ed.v.use]; // loaded with the server
    if (PR_GetString(use.s_name) === "fd_secret_use") return "secret_door";
  }
  return BRUSH_KINDS[name];
}

// Invisible triggers worth reporting from server truth
export const TRIGGER_KINDS: Record<string, string | undefined> = {
  trigger_changelevel: "exit",
  trigger_teleport: "teleport",
};

export const WEAPON_NAMES: [number, string][] = [
  [IT_AXE, "axe"],
  [IT_SHOTGUN, "shotgun"],
  [IT_SUPER_SHOTGUN, "super_shotgun"],
  [IT_NAILGUN, "nailgun"],
  [IT_SUPER_NAILGUN, "super_nailgun"],
  [IT_GRENADE_LAUNCHER, "grenade_launcher"],
  [IT_ROCKET_LAUNCHER, "rocket_launcher"],
  [IT_LIGHTNING, "thunderbolt"],
];

// The menus' names, as Agent_UIText and Agent_Menu report them
const MENU_NAMES: Record<number, string | undefined> = {
  [m_none]: "none",
  [m_main]: "main",
  [m_singleplayer]: "singleplayer",
  [m_load]: "load",
  [m_save]: "save",
  [m_multiplayer]: "multiplayer",
  [m_setup]: "setup",
  [m_net]: "net",
  [m_options]: "options",
  [m_video]: "video",
  [m_keys]: "keys",
  [m_help]: "help",
  [m_quit]: "quit",
  [m_lanconfig]: "lanconfig",
  [m_gameoptions]: "gameoptions",
  [m_search]: "search",
  [m_slist]: "serverlist",
  [m_credits]: "credits",
  [m_touch]: "touch",
  [m_advanced]: "advanced",
  [m_advpage]: "advanced_page",
  [m_maps]: "maps",
  [m_mods]: "mods",
};
export const AGENT_KEYS: Record<string, number> = {
  enter: K_ENTER,
  escape: K_ESCAPE,
  up: K_UPARROW,
  down: K_DOWNARROW,
  left: K_LEFTARROW,
  right: K_RIGHTARROW,
  tab: K_TAB,
  backspace: K_BACKSPACE,
  "`": 96,
  "~": 126,
  space: 32,
};

// EVENTS

export function Agent_PushEvent(text: string) {
  agent_events[event_seq % EVENT_MAX] = text;
  event_seq++;
}

// Quake text: bit 7 picks the gold font, 1 and 2 lead colored lines, 10 is
// newline. Keep printable ASCII.
export function Agent_CleanText(txt: string): string {
  let out = "";
  for (let i = 0; i < txt.length; i++) {
    let c = txt.charCodeAt(i) & 127;
    if (c === 10) {
      out += "\n";
      continue;
    }
    if (c < 32) {
      if (c === 1 || c === 2) continue;
      c = 32;
    }
    out += String.fromCharCode(c);
  }

  return out;
}

// Console lines that are loading chatter, not game events
const AGENT_NOISE =
  /^(meshing |Connecting to local|VERSION [0-9.]+ SERVER|Loading |execing |Unknown command "?(startdemos|demos)|couldn't exec|Client .* removed$|[0-9]+ demo\(s\) in loop$|CL_ParseStartSoundPacket: sound_num [0-9]+ not precached$)/;

// Exported for tools/dev/headless_child.ts, which takes the console's one hook
// to keep a log and passes each line on
export function Agent_ConsoleHook(txt: string) {
  con_partial += Agent_CleanText(txt);
  let nl;
  while ((nl = con_partial.indexOf("\n")) >= 0) {
    const line = con_partial.substring(0, nl).trim();
    con_partial = con_partial.substring(nl + 1);
    // Skip blank lines and the console's ruler lines (Agent_CleanText
    // turned its bar characters into spaces)
    if (
      line.length > 0 && /^[- ]+$/.test(line) === false &&
      AGENT_NOISE.test(line) === false
    ) {
      Agent_PushEvent("msg: " + line);
    }
  }
}

function Agent_CenterHook(str: string) {
  const text = Agent_CleanText(str).split("\n").map((s) => s.trim()).filter((
    s,
  ) => s.length > 0).join(" / ");
  if (text.length > 0) {
    Agent_PushEvent("center: " + text);
  }
}

let mapname_model: model_t | null = null;
let mapname = "";
export function Agent_MapName() {
  if (cl.worldmodel === null || cls.state !== ca_connected) {
    return "";
  }
  if (cl.worldmodel !== mapname_model) {
    mapname_model = cl.worldmodel;
    mapname = cl.worldmodel.name.replace(/^maps\//, "").replace(/\.bsp$/, "");
  }

  return mapname;
}

// Events from stat changes since the last check
function Agent_StatEvents() {
  const map = Agent_MapName();
  if (map === "" || cls.signon !== SIGNONS) {
    prev_valid = false;
    return;
  }

  const st = cl.stats;
  if (prev_valid === false || map !== prev_map) {
    // A new level, or the same one reloaded after a disconnect
    Agent_PushEvent(
      "level: " + map + (cl.levelname !== "" ? ' "' + cl.levelname + '"' : ""),
    );
    prev_map = map;
    Agent_NavBuild(); // a reload of the same map may differ in skill
    Agent_EnemyReset();
  } else {
    const dh = st[STAT_HEALTH] - prev_stats[STAT_HEALTH];
    if (dh < 0) {
      Agent_PushEvent("hurt: " + dh + " hp (now " + st[STAT_HEALTH] + ")");
    }
    if (st[STAT_HEALTH] <= 0 && prev_stats[STAT_HEALTH] > 0) {
      Agent_PushEvent("died: press attack or jump to respawn");
    }
    if (st[STAT_MONSTERS] > prev_stats[STAT_MONSTERS]) {
      Agent_PushEvent(
        "kill: " + st[STAT_MONSTERS] + "/" + st[STAT_TOTALMONSTERS],
      );
    }
    if (st[STAT_SECRETS] > prev_stats[STAT_SECRETS]) {
      Agent_PushEvent(
        "secret: " + st[STAT_SECRETS] + "/" + st[STAT_TOTALSECRETS],
      );
    }
    const gained = cl.items & ~prev_items;
    if (gained & (IT_KEY1 | IT_KEY2)) {
      Agent_PushEvent("key: " + Agent_Keys(gained));
    }
  }

  if (cl.intermission !== 0 && prev_intermission === 0) {
    Agent_PushEvent("intermission: level done; press attack to continue");
  }
  prev_intermission = cl.intermission;

  for (let i = 0; i < 32; i++) prev_stats[i] = st[i];
  prev_items = cl.items;
  prev_valid = true;
}

// ATTACH AND CLOCK

/**
 * mode 'realtime' leaves the game running; 'lockstep' freezes it between
 * Agent_Step calls (src/app/main.ts stops calling Host_Frame) and pins the frame time
 * to one tic, so each step tic is exactly 1/72 s of game time.
 */
export function Agent_Attach(mode: string = "realtime"): AgentMode {
  if (mode !== "realtime" && mode !== "lockstep") {
    throw new Error('mode must be "realtime" or "lockstep"');
  }

  Con_SetAgentHook(Agent_ConsoleHook);
  SCR_SetAgentHook(Agent_CenterHook);

  if (mode === "lockstep" && agent_mode !== "lockstep") {
    // Set the fields directly: Cvar_Set would save the archived
    // host_maxfps to localStorage, losing the player's value if the page
    // closes before detach
    for (const [name, value] of LOCKSTEP_CVARS) {
      const v = Cvar_FindVar(name);
      if (v === null) continue;
      saved_cvars.set(name, v.string);
      Agent_PinCvar(v, value);
    }
  } else if (mode === "realtime" && agent_mode === "lockstep") {
    Agent_RestoreCvars();
  }

  agent_mode = mode;
  IN_SetAgentDriven(true);
  return agent_mode;
}

function Agent_PinCvar(v: cvar_t, value: string) {
  v.string = value;
  v.value = Number.parseFloat(value) || 0;
}

function Agent_RestoreCvars() {
  for (const [name, value] of saved_cvars) {
    const v = Cvar_FindVar(name);
    if (v !== null) Agent_PinCvar(v, value);
  }

  saved_cvars.clear();
}

export function Agent_Detach() {
  Agent_ReleaseButtons();
  if (agent_mode === "lockstep") Agent_RestoreCvars();
  Con_SetAgentHook(null);
  SCR_SetAgentHook(null);
  agent_mode = "off";
  IN_SetAgentDriven(false);
  con_partial = "";
}

export function Agent_Mode() {
  return agent_mode;
}

// Tics stepped in lockstep since the first attach (map loads included). A
// virtual clock built on it (server/agent_mcp.ts) advances exactly with the
// game.
export function Agent_Tics() {
  return agent_tics;
}

// src/app/main.ts skips its own Host_Frame while this is true
export function Agent_Lockstep() {
  return agent_mode === "lockstep";
}

export function Agent_Ready() {
  return cls.state === ca_connected && cls.signon === SIGNONS &&
    cl.worldmodel !== null;
}

// One lockstep tic. The extra microsecond keeps the frame above
// _Host_FilterTime's host_maxfps gate; host_framerate makes the game time
// exactly one tic regardless.
export function Agent_Tic() {
  Host_Frame(AGENT_TIC + 1e-6);
  agent_tics++;
  Agent_StatEvents();
}

// Let promises and fetches (map loads) settle. A MessageChannel task is not
// throttled in background tabs the way setTimeout is.
let yield_channel: MessageChannel | null = null;
const yield_waiting: (() => void)[] = []; // one resolver per posted message, in order
export function Agent_Yield(): Promise<void> {
  if (typeof MessageChannel === "undefined") {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (yield_channel === null) {
    yield_channel = new MessageChannel();
    yield_channel.port1.onmessage = () => {
      const resolve = yield_waiting.shift();
      if (resolve !== undefined) resolve();
    };
  }

  return new Promise((resolve) => {
    yield_waiting.push(resolve);
    yield_channel!.port2.postMessage(0); // created above
  });
}

// The async calls run one at a time, in call order, so two never step the
// game together (which would break "exactly N tics")
let agent_queue: Promise<unknown> = Promise.resolve();
export function Agent_Serial<T>(fn: () => Promise<T> | T): Promise<T> {
  const run = agent_queue.then(fn, fn);
  agent_queue = run.catch(() => {});
  return run;
}

// Longest wait in lockstep, in tics: a load that fails (a Host_Error while
// spawning) gives up after this, not after timeout_ms of frames run as fast
// as they go, which headless is hundreds of thousands of tics
const AGENT_WAIT_TICS = 72 * 120;

// Runs frames (lockstep) or waits (realtime) until done() is true, letting
// fetches settle between frames. Returns done().
export async function Agent_WaitFor(
  done: () => boolean,
  timeout_ms = 15000,
): Promise<boolean> {
  const start = performance.now();
  let tics = 0;
  while (
    done() === false && performance.now() - start < timeout_ms &&
    tics < AGENT_WAIT_TICS
  ) {
    if (agent_mode === "lockstep") {
      Agent_Tic();
      tics++;
    }
    await Agent_Yield();
    if (agent_mode !== "lockstep") {
      await new Promise((r) => setTimeout(r, 1000 / 72));
    }
  }

  return done();
}

// Wait until a connection or map load in progress has finished
export function Agent_Settle(timeout_ms = 15000): Promise<boolean> {
  return Agent_WaitFor(() => Agent_Loading() === false, timeout_ms);
}

// True while a connection or map load is in progress
export function Agent_Loading() {
  if (cls.state === ca_connected && cls.signon !== SIGNONS) return true;
  return cls.state !== ca_connected && sv.active === true;
}

// ACTIONS

export function Agent_SetButtons(names: Set<string>) {
  for (const name of held_buttons) {
    if (names.has(name)) continue;
    Cmd_ExecuteString(
      "-" + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
      src_command,
    );
    held_buttons.delete(name);
  }

  for (const name of names) {
    if (held_buttons.has(name)) continue;
    Cmd_ExecuteString(
      "+" + AGENT_BUTTONS[name] + " " + AGENT_KEYNUM,
      src_command,
    );
    held_buttons.add(name);
  }
}

export function Agent_ReleaseButtons() {
  Agent_SetButtons(new Set());
}

// Parses 'forward,attack' or [ 'forward', 'attack' ] into a set of names
function Agent_ParseButtons(buttons: unknown): Set<string> {
  const names = new Set<string>();
  if (buttons === undefined || buttons === null || buttons === "") return names;
  const list = Array.isArray(buttons) ?
    buttons :
    String(buttons).split(/[\s,+]+/);
  for (const raw of list) {
    const name = String(raw).trim().toLowerCase();
    if (name === "") continue;
    if (Object.hasOwn(AGENT_BUTTONS, name) === false) {
      throw new Error(
        'unknown button "' + name + '" (expected ' +
          Object.keys(AGENT_BUTTONS).join(", ") + ")",
      );
    }
    names.add(name);
  }

  return names;
}

function Agent_ApplyLook(action: AgentAction) {
  if (typeof action.yaw === "number" && Number.isFinite(action.yaw)) {
    cl.viewangles[YAW] = Agent_AngleMod(cl.viewangles[YAW] + action.yaw);
  }
  if (typeof action.pitch === "number" && Number.isFinite(action.pitch)) {
    cl.viewangles[PITCH] += action.pitch;
    CL_ClampPitch();
  }

  if (typeof action.face === "number" && Number.isFinite(action.face)) {
    cl.viewangles[YAW] = Agent_AngleMod(action.face);
  }
}

export function Agent_AngleMod(a: number) {
  a %= 360;
  return a < 0 ? a + 360 : a;
}

/**
 * action: { buttons: 'forward,attack', yaw: deg (+ turns left), pitch: deg
 * (+ looks down), face: absolute yaw, impulse: n }. The buttons are held for
 * `tics` tics (1/72 s each) and released after. Look changes apply at once.
 * Returns the observation text (with the events since the last observation).
 */
export function Agent_Step(
  action: AgentAction = {},
  tics = 1,
  opts: AgentStepOpts = {},
): Promise<string | AgentObservation> {
  return Agent_Serial(() =>
    Agent_Rendering(opts.render, () => Agent_StepNow(action, tics, opts))
  );
}

async function Agent_StepNow(
  action: AgentAction,
  tics: number,
  opts: AgentObserveOpts,
) {
  if (agent_mode === "off") Agent_Attach("realtime");
  tics = Math.max(0, Math.min(72 * 60, Math.floor(Number(tics) || 0)));

  if (Agent_Loading()) await Agent_Settle();

  const names = Agent_ParseButtons(action.buttons);
  Agent_ApplyLook(action);
  if (
    Number.isInteger(action.impulse) && action.impulse! > 0 && // isInteger rules out undefined
    action.impulse! < 256
  ) {
    Cmd_ExecuteString("impulse " + action.impulse, src_command);
  }
  Agent_SetButtons(names);

  if (agent_mode === "lockstep") {
    for (let i = 0; i < tics; i++) {
      Agent_Tic();
      // A level change mid-step: finish loading before counting on
      if (Agent_Loading()) await Agent_Settle();
    }
  } else {
    const end = cl.time + tics * AGENT_TIC;
    const start = performance.now();
    while (
      cl.time < end && performance.now() - start < tics * 1000 / 72 + 1000
    ) {
      await new Promise((r) => setTimeout(r, 1000 / 72));
      Agent_StatEvents();
    }
  }

  if (action.hold !== true) Agent_ReleaseButtons();
  return Agent_Observe(opts);
}

// OBSERVATIONS

/**
 * The open menu as text: its name, the cursor and its rows (ids, labels, kinds
 * and values: M_MenuRows). Null when no menu has the keyboard, or the open one
 * has no rows.
 */
export function Agent_Menu(): AgentMenu | null {
  if (key_state.key_dest !== key_menu) return null;
  const rows = M_MenuRows();
  if (rows === null) return null;
  const ms = M_AgentState();
  return { menu: MENU_NAMES[ms.state]!, cursor: ms.cursor, rows: rows };
}

// One line describing what has keyboard focus
export function Agent_UIText() {
  if (key_state.key_dest === key_menu) {
    const ms = M_AgentState();
    const open = Agent_Menu();
    let s = "ui=menu:" + (MENU_NAMES[ms.state] ?? ms.state);
    if (open !== null) {
      s += " items=[" + open.rows.map((r, i) =>
        (i === ms.cursor ? ">" : "") + r.label +
        (r.value !== null ? ": " + r.value : "")
      ).join("|") + "]";
    } else if (ms.cursor >= 0) s += " cursor=" + ms.cursor;
    return s + " (keys: up/down/enter/escape)";
  }

  if (key_state.key_dest === key_console) {
    return "ui=console (escape closes; or use icaro.cmd)";
  }
  if (key_state.key_dest === key_message) return "ui=chat";
  return "ui=game";
}

// The server sends the weapon as a byte (SV_WriteClientdataToMessage), so
// the axe (4096) arrives as 0
export function Agent_HoldsAxe() {
  return cl.stats[STAT_ACTIVEWEAPON] === 0 && (cl.items & IT_AXE) !== 0;
}

function Agent_Weapon() {
  const w = cl.stats[STAT_ACTIVEWEAPON];
  if (Agent_HoldsAxe()) return "axe";
  for (const [bit, name] of WEAPON_NAMES) {
    if (w === bit) return name;
  }
  return String(w);
}

function Agent_Keys(items: number): string {
  const k = [];
  if (items & IT_KEY1) k.push("silver");
  if (items & IT_KEY2) k.push("gold");
  return k.length > 0 ? k.join("+") : "-";
}

function Agent_Powerups(items: number): string {
  const p = [];
  if (items & IT_QUAD) p.push("quad");
  if (items & IT_INVULNERABILITY) p.push("pent");
  if (items & IT_INVISIBILITY) p.push("ring");
  if (items & IT_SUIT) p.push("suit");
  return p.join("+");
}

function Agent_ArmorType(items: number): string {
  if (items & IT_ARMOR3) return "red";
  if (items & IT_ARMOR2) return "yellow";
  if (items & IT_ARMOR1) return "green";
  return "";
}

// Status line: one line of numbers that matter every turn
export function Agent_StatusText() {
  if (cls.demoplayback) {
    return 'state=demo (start a game: icaro.new_game("lq_e1m1", 1))';
  }
  if (cls.state !== ca_connected) {
    return 'state=disconnected (start a game: icaro.new_game("lq_e1m1", 1))';
  }
  if (cls.signon !== SIGNONS || cl.worldmodel === null) return "state=loading";

  const st = cl.stats;
  const me = cl_entities[cl.viewentity];
  const org = me !== undefined && me !== null ? me.origin : null;
  const armor = Agent_ArmorType(cl.items);
  const pu = Agent_Powerups(cl.items);
  let s = Agent_MapName() + " t=" + cl.time.toFixed(1);
  if (cl.intermission !== 0) s += " INTERMISSION";
  else if (st[STAT_HEALTH] <= 0) s += " DEAD";
  s += " hp=" + st[STAT_HEALTH] + " armor=" + st[STAT_ARMOR] +
    (armor !== "" ? "(" + armor + ")" : "");
  s += " weapon=" + Agent_Weapon() + " ammo=" + st[STAT_AMMO];
  s += " [sh" + st[STAT_SHELLS] + " nl" + st[STAT_NAILS] + " rk" +
    st[STAT_ROCKETS] + " ce" + st[STAT_CELLS] + "]";
  s += " keys=" + Agent_Keys(cl.items) + (pu !== "" ? " powerups=" + pu : "");
  s += " kills=" + st[STAT_MONSTERS] + "/" + st[STAT_TOTALMONSTERS] +
    " secrets=" + st[STAT_SECRETS] + "/" + st[STAT_TOTALSECRETS];
  if (org !== null) {
    s += " pos=" + Math.round(org[0]) + "," + Math.round(org[1]) + "," +
      Math.round(org[2]);
  }
  s += " yaw=" + Math.round(cl.viewangles[YAW]) + " pitch=" +
    Math.round(cl.viewangles[PITCH]);
  s += cl.onground ? " ground" : " air";
  if (cl.inwater) s += " water";
  return s;
}

// Scratch for the line-of-sight trace (Golden Rule #4)
export const los_trace = new trace_t();
export const los_start = new Float32Array(3);
const los_end = new Float32Array(3);

export function Agent_LineOfSight(from: Vec3Read, to: Vec3Read): boolean {
  return Agent_WorldTrace(from, to) === 1;
}

export function Agent_ModelKind(ent: entity_t): string | null {
  const name = ent.model!.name; // callers skip entities with no model
  if (name.charCodeAt(0) === 42) return null; // '*': brush entity, kind from the server
  const base = name.replace(/^(progs|maps)\//, "").replace(
    /\.(mdl|spr|bsp)$/,
    "",
  );
  if (SKIP_MODEL.test(base)) return "";
  if (base === "armor") return ARMOR_SKINS[ent.skinnum] ?? "armor";
  return MODEL_KINDS[base] ?? base;
}

// The server's edict for a client entity, when this game runs a local server
export function Agent_Edict(num: number): edict_t | null {
  if (sv.active !== true || num >= sv.num_edicts) return null;
  const ed = sv.edicts![num]; // an active server has its edicts
  return ed === undefined || ed === null || ed.free === true ? null : ed;
}

/**
 * The nearest entities the client knows about, with the yaw and pitch change
 * that would face each one (so `yaw` can be passed straight to Agent_Step).
 * With a local server, `truth` adds monster health, brush entity kinds and
 * the level's exits and teleporters.
 */
export function Agent_Entities(max = 10, truth = true): AgentEntities {
  if (Agent_Ready() === false) return [];
  const me = cl_entities[cl.viewentity];
  if (me === undefined || me === null) return [];
  const useTruth = truth === true && sv.active === true;

  los_start[0] = me.origin[0];
  los_start[1] = me.origin[1];
  los_start[2] = me.origin[2] + 22; // DEFAULT_VIEWHEIGHT

  const list: AgentEntities = [];
  for (let i = 1; i < cl.num_entities; i++) {
    if (i === cl.viewentity) continue;
    const ent = cl_entities[i];
    if (ent === undefined || ent === null || ent.model === null) continue;
    if (ent.msgtime !== cl.mtime[0]) continue; // not in the latest update: out of view
    let kind: string | null | undefined = Agent_ModelKind(ent);
    if (kind === "") continue;

    const ed = useTruth ? Agent_Edict(i) : null;
    let hp: number | null = null;
    if (kind === null) {
      // Brush entity: report doors, buttons and lifts at their centre
      if (ed === null) continue;
      kind = Agent_BrushKind(ed);
      if (kind === undefined) continue;
      los_end[0] = (ed.v.absmin[0] + ed.v.absmax[0]) / 2;
      los_end[1] = (ed.v.absmin[1] + ed.v.absmax[1]) / 2;
      los_end[2] = (ed.v.absmin[2] + ed.v.absmax[2]) / 2;
    } else {
      // The model's centre: item origins sit on the floor
      const m = ent.model;
      los_end[0] = ent.origin[0] + (m.mins[0] + m.maxs[0]) / 2;
      los_end[1] = ent.origin[1] + (m.mins[1] + m.maxs[1]) / 2;
      los_end[2] = ent.origin[2] + (m.mins[2] + m.maxs[2]) / 2;
      if (ed !== null && (ed.v.flags & FL_MONSTER) !== 0) {
        if (ed.v.health <= 0) continue; // corpse
        hp = Math.round(ed.v.health);
      }
    }

    list.push(Agent_Describe(i, kind, los_end, hp, true));
  }

  if (useTruth) {
    for (let i = 1; i < sv.num_edicts; i++) {
      const ed = Agent_Edict(i);
      if (ed === null) continue;
      const kind = TRIGGER_KINDS[PR_GetString(ed.v.classname)];
      if (kind === undefined) continue;
      los_end[0] = (ed.v.absmin[0] + ed.v.absmax[0]) / 2;
      los_end[1] = (ed.v.absmin[1] + ed.v.absmax[1]) / 2;
      los_end[2] = (ed.v.absmin[2] + ed.v.absmax[2]) / 2;
      list.push(Agent_Describe(i, kind, los_end, null, false));
    }
  }

  list.sort((a, b) => a.dist - b.dist);
  list.more = Math.max(0, list.length - max);
  if (list.length > max) list.length = max;
  return list;
}

export function Agent_Describe(
  num: number,
  kind: string | null,
  pos: Vec3Read,
  hp: number | null,
  check_los: boolean,
): AgentEntity {
  const dx = pos[0] - los_start[0];
  const dy = pos[1] - los_start[1];
  const dz = pos[2] - los_start[2];
  const flat = Math.hypot(dx, dy);
  let yaw = Math.atan2(dy, dx) * 180 / Math.PI - cl.viewangles[YAW];
  yaw = ((yaw % 360) + 540) % 360 - 180;
  // Quake pitch is positive looking down
  const pitch = -Math.atan2(dz, flat) * 180 / Math.PI - cl.viewangles[PITCH];
  return {
    id: num,
    kind: kind,
    dist: Math.round(Math.hypot(flat, dz)),
    yaw: Math.round(yaw),
    pitch: Math.round(pitch),
    dz: Math.round(dz),
    visible: check_los ? Agent_LineOfSight(los_start, pos) : null,
    hp: hp,
    x: Math.round(pos[0]),
    y: Math.round(pos[1]),
    z: Math.round(pos[2]),
  };
}

export function Agent_EntityLine(e: AgentEntity): string {
  let s = "#" + e.id + " " + e.kind + " " + e.dist + "u yaw" +
    (e.yaw >= 0 ? "+" : "") + e.yaw;
  if (Math.abs(e.pitch) >= 5) {
    s += " pitch" + (e.pitch >= 0 ? "+" : "") + e.pitch;
  }
  if (e.visible === false) s += " hidden";
  if (e.hp !== null) s += " hp" + e.hp;
  return s;
}

export function Agent_EventsSince(seq: number): string[] {
  const out = [];
  for (let i = Math.max(seq, event_seq - EVENT_MAX); i < event_seq; i++) {
    out.push(agent_events[i % EVENT_MAX]);
  }
  return out;
}

/**
 * opts: { ents: max entities (default 10, 0 for none), events: true,
 * truth: true, map: false | true | cells across (Agent_Map; true is 21),
 * format: 'text' | 'json' }. Text is the compact default; json returns an
 * object for programs.
 */
export function Agent_Observe(
  opts: AgentObserveOpts & { format: "json" },
): AgentObservation;
export function Agent_Observe(
  opts?: AgentObserveOpts & { format?: "text" },
): string;
export function Agent_Observe(
  opts?: AgentObserveOpts,
): string | AgentObservation;
export function Agent_Observe(
  opts: AgentObserveOpts = {},
): string | AgentObservation {
  Agent_StatEvents();
  const max = opts.ents ?? 10;
  const ents: AgentEntities = max > 0 ?
    Agent_Entities(max, opts.truth !== false) :
    [];
  const events = opts.events === false ? [] : Agent_EventsSince(event_read);
  if (opts.events !== false) event_read = event_seq;
  const status = Agent_StatusText();
  const ui = Agent_UIText();
  const want_map = opts.map === true ||
    (typeof opts.map === "number" && opts.map > 0);
  const map = want_map ?
    Agent_Map(
      typeof opts.map === "number" ? opts.map : MAP_DEFAULT_SIZE,
      opts.truth !== false,
    ) :
    null;

  if (opts.format === "json") {
    return {
      status,
      ui,
      mode: agent_mode,
      tics: agent_tics,
      entities: ents,
      more: ents.more ?? 0,
      events,
      map,
    };
  }

  let s = status;
  if (ui !== "ui=game") s += "\n" + ui;
  if (map !== null) s += "\n" + Agent_MapText(map);
  for (const e of ents) s += "\n" + Agent_EntityLine(e);
  if ((ents.more ?? 0) > 0) s += "\n(+" + ents.more + " farther)";
  for (const ev of events) s += "\n" + ev;
  return s;
}

const fnv = (h: number, x: number) => Math.imul(h ^ x, 16777619) >>> 0;
const hash_time = new Float64Array(1);
const hash_time_bits = new Int32Array(hash_time.buffer);

/**
 * FNV-1a over the local server's gameplay state (sv.time, the QuakeC globals
 * and every field of every edict) and the client's stats, as 8 hex digits.
 * Two runs from the same seed and actions give the same hash. '' without a
 * local server.
 */
export function Agent_StateHash(): string {
  if (sv.active !== true) return "";
  hash_time[0] = sv.time;
  let h = fnv(fnv(0x811c9dc5, hash_time_bits[0]), hash_time_bits[1]);
  for (let i = 0; i < qcvm.pr_globals_int!.length; i++) { // loaded with the server
    h = fnv(h, qcvm.pr_globals_int![i]);
  }
  for (let e = 0; e < sv.num_edicts; e++) {
    const ent = sv.edicts![e]; // sv.active
    h = fnv(h, ent.free === true ? 1 : 0);
    if (ent.free === true) continue;
    const fields = ent._intView;
    for (let i = 0; i < fields.length; i++) {
      h = fnv(h, fields[i]);
    }
  }

  for (let i = 0; i < 32; i++) {
    h = fnv(h, cl.stats[i]);
  }
  return h.toString(16).padStart(8, "0");
}

export const AGENT_HELP = `Icaro Engine (Quake) agent API: window.icaro
Start:  await icaro.new_game('lq_e1m1', 1)   // map, skill 0-3; returns an observation
Clock:  icaro.attach('lockstep')  // game frozen between steps (best for agents)
        icaro.attach('realtime')  // game runs; steps wait in real time
        icaro.mode(), icaro.detach()  // current mode; stop (game runs again)
Act:    await icaro.step({ buttons: 'forward,attack', yaw: 30, pitch: 0, impulse: 2 }, 18)
        buttons held for N tics (72 tics = 1 s), then released.
        buttons: ${Object.keys(AGENT_BUTTONS).join(" ")}
        yaw: degrees, + turns left. pitch: + looks down. face: absolute yaw.
        impulse: 1-8 weapon select (1 axe, 2 shotgun, 3 super shotgun, 4 nailgun, ...).
        The use button is not Quake's way to press things (see icaro.use).
Walk:   await icaro.goto(12) or icaro.goto([x, y, z], { max_tics: 2160 })  // lockstep only
        walks to entity #12 or a point on the level's walk graph; the first line says
        how it ended: arrived, blocked by #id (and what opens it), took damage, no path...
        goto and attack stop when a monster comes into sight: "new enemy #id kind ...";
        { stop_on_enemy: false } walks on (each monster stops one macro, once).
Use:    await icaro.use(12) or icaro.use()  // lockstep, local game: press button or open
        door #12 (or the one you face or can reach): walks into it, or shoots one that is
        shot. The first line says: fired, already pressed, didn't fire (and what opens it)...
Fight:  icaro.turn_to(12) or icaro.turn_to({ yaw: 90 })  // face #12 or a yaw, at once
        await icaro.attack(12, { max_tics: 720 })  // lockstep: aim and fire until it ends;
        the first line says how: killed, gone, out of sight, out of ammo, died...
Look:   icaro.observe()   // status line, ui, nearest entities, events since last call
        entity line: #id kind distance yawN [pitchN] [hidden] [hpN]
        yawN is the yaw change that faces it: step({ yaw: N }).
        exit = level exit trigger (walk into it).
Map:    icaro.observe({ map: 21 })  // also the opts of step, goto, turn_to and attack
        21x21 cells of 32 units, turned so you are ^ at the centre facing up (left is left):
        . floor at your height  + higher  - lower  # wall  ~ water  ! slime/lava
        blank: nothing to stand on, or not in view.  D door  L lift  B button
        E exit  T teleporter  M monster  P player  w weapon  k key  i item  x box  * shot
Menus:  icaro.key('down'|'up'|'enter'|'escape'|'y'|...), icaro.menu('Single Player')
        icaro.menu_rows()  // { menu, cursor, rows: [{ id, label, kind, value }] } or null;
        icaro.menu('options.crosshair')  // menu() takes a row id or label text
Console: await icaro.cmd('god')   // returns what it printed (lockstep, in game: runs one or two tics)
Image:  use your browser's own screenshot tool (icaro.screenshot() returns a data URL)
Pixels: icaro.screen_rgba(84, 0, true)  // { width, height, data }: RGBA bytes of the view at
        that width (height 0 keeps the aspect); false leaves out the HUD, menus and console
Buffers: await icaro.view_buffers(84)  // { width, height, depth, labels }, row by row from
        the top left: depth in units along the view (0: nothing), label = entity #id (0: world)
Skip:   step and rl_step take { render: false } (lockstep): their tics draw nothing
Options: icaro.observe({ ents: 20, map: 21, format: 'json', truth: false })
RL:     icaro.rl_spec({ ents: 16, rays: 32, map: 0 })  // fixed-size vector layout and action space
        await icaro.rl_step([1, 0, 5, 2, 0, 0, 1, 0], 4)  // -> { obs, reward, terminated, why }
        icaro.rl_observe(opts)  // the vector now (Float32Array, reused: slice() to keep)`;

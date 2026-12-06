// Origin: Icaro
// Icaro Engine: agent interface, types, tables and the event log
// Web-only: the base of the agent_*.ts modules. agent.ts is
// their public face; none of them imports it.

import { ca_connected, cl, cls } from "../../../core/client/client.ts";
import {
  IT_AXE,
  IT_GRENADE_LAUNCHER,
  IT_KEY1,
  IT_KEY2,
  IT_LIGHTNING,
  IT_NAILGUN,
  IT_ROCKET_LAUNCHER,
  IT_SHOTGUN,
  IT_SUPER_NAILGUN,
  IT_SUPER_SHOTGUN,
} from "../quakedef.ts";
import {
  m_advanced,
  m_advpage,
  m_credits,
  m_gameoptions,
  m_help,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_maps,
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
} from "../../shared/menu_state.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
} from "../../../core/keys.ts";
import { type edict_t, PR_GetString } from "../../../core/progs/progs.ts";
import { qcvm } from "../../../core/progs/progs_state.ts";
import type { model_t } from "../../../core/model/mod_types.ts";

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
  /**
   * 'forward,attack' or [ 'forward', 'attack' ]. Left out, the buttons held
   * stay as they are; '', [] or null releases them.
   */
  buttons?: string | string[] | null;
  /** degrees, + turns left */
  yaw?: number;
  /** degrees, + looks down */
  pitch?: number;
  /** absolute yaw */
  face?: number;
  /** sent once, in the step's first move that goes out (a level drops two) */
  impulse?: number;
  /** leave the buttons held after the step, until a step names buttons */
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
  /** the way a model entity faces (absolute yaw, 0 to 359); null for brushes */
  facing: number | null;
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

/** Whether a game is up, as the text status line's state= says. */
export type AgentState = "game" | "loading" | "disconnected" | "demo";

/** What has keyboard focus, and the menu that is open. */
export interface AgentUI {
  focus: "game" | "menu" | "console" | "chat";
  menu: AgentMenu | null;
}

/** The level's facts, as the client knows them. */
export interface AgentLevel {
  map: string;
  /** cl.time, seconds */
  time: number;
  intermission: boolean;
  kills: number;
  total_kills: number;
  secrets: number;
  total_secrets: number;
}

/**
 * The player, as the client knows them: not rounded here, so the position is
 * as precise as the protocol sends it (1/8 unit under protocol 15), with
 * absolute angles.
 */
export interface AgentPlayer {
  x: number;
  y: number;
  z: number;
  /** view angles in degrees: yaw absolute (+ turns left), pitch + looks down */
  yaw: number;
  pitch: number;
  /** velocity, units a second */
  vx: number;
  vy: number;
  vz: number;
  ground: boolean;
  water: boolean;
  dead: boolean;
  hp: number;
  armor: number;
  armor_type: "green" | "yellow" | "red" | null;
  weapon: string;
  /** the held weapon's ammo, then each kind */
  ammo: number;
  shells: number;
  nails: number;
  rockets: number;
  cells: number;
  keys: string[];
  powerups: string[];
  /**
   * An impulse queued on the player's edict that the game hasn't acted on yet
   * (0: none). null without a local server, or with truth off.
   */
  impulse: number | null;
  /** buttons still held after the step (a held step's) */
  held: string[];
}

/**
 * Agent_Observe with format 'json': the text observation's facts as fields.
 * level and player are null until a game is up.
 */
export interface AgentObservation {
  state: AgentState;
  ui: AgentUI;
  mode: AgentMode;
  tics: number;
  level: AgentLevel | null;
  player: AgentPlayer | null;
  /**
   * Agent_Step: how far the player got across the floor (x and y) during the
   * step. null from Agent_Observe, and after a level change.
   */
  moved: number | null;
  entities: AgentEntities;
  more: number;
  events: string[];
  map: AgentMapView | null;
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

// Event log: a ring of short text lines with sequence numbers
export const EVENT_MAX = 256;
export const agent_events: string[] = new Array(EVENT_MAX).fill("");
export let event_seq = 0; // number of events ever pushed
let con_partial = ""; // console text since the last newline

export function set_con_partial(value: string) {
  con_partial = value;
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
export const MODEL_KINDS: Record<string, string | undefined> = {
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
export const ARMOR_SKINS = ["green_armor", "yellow_armor", "red_armor"];

// Models never worth listing: gibs, heads, sprites, the view model
export const SKIP_MODEL = /^(gib[0-9]|h_|v_|s_|bubble|flame|lavaball_sm)/;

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
export const MENU_NAMES: Record<number, string | undefined> = {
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
export function Agent_CenterHook(str: string) {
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

/** The keys held: silver, gold */
export function Agent_KeyList(items: number): string[] {
  const k = [];
  if (items & IT_KEY1) k.push("silver");
  if (items & IT_KEY2) k.push("gold");
  return k;
}
export function Agent_Keys(items: number): string {
  const k = Agent_KeyList(items);
  return k.length > 0 ? k.join("+") : "-";
}

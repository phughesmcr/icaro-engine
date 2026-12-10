// Origin: Icaro
// Icaro Engine: agent interface, types, tables and the event log
// Web-only: the base of the agent_*.ts modules. agent.ts is
// their public face; none of them imports it.

import { cl, cls } from "../client/client.ts";
import { ca_connected } from "../host/client_host.ts";
import type { ClientMenuRow } from "../game/game_module.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
} from "../../platform/ports/input_port.ts";
import { type Edict, prGetString } from "../progs/progs.ts";
import { qcvm } from "../progs/progs_state.ts";
import type { model_t } from "../model/mod_types.ts";
import type { NavGraph } from "./nav.ts";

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
  rows: readonly ClientMenuRow[];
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
  /**
   * Present when the game has a combat loadout (Quake). Left out when it
   * doesn't (Icaro's base: health and messages only).
   */
  armor?: number;
  armor_type?: string | null;
  weapon?: string;
  /** the held weapon's ammo, then each kind */
  ammo?: number;
  shells?: number;
  nails?: number;
  rockets?: number;
  cells?: number;
  keys?: readonly string[];
  powerups?: readonly string[];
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

/**
 * The agent's own state across calls: its clock, event log and walk graph.
 * (The game's state that Agent_State reports is AgentState.)
 */
export interface agent_state_t {
  /** set by Agent_Attach and Agent_Detach */
  mode: AgentMode;
  /** tics stepped in lockstep since the first attach (map loads included) */
  tics: number;
  /** number of events ever pushed */
  event_seq: number;
  /** first event not yet returned by Agent_Observe */
  event_read: number;
  /** nav.ts walk graph of the current level, or null */
  nav_graph: NavGraph | null;
  /** nav_graph.link_cost as built */
  goto_base_cost: Float32Array | null;
}

export const agent_state: agent_state_t = {
  mode: "off",
  tics: 0,
  event_seq: 0,
  event_read: 0,
  nav_graph: null,
  goto_base_cost: null,
};
let con_partial = ""; // console text since the last newline

export function set_con_partial(value: string): void {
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
export function Agent_BrushKind(ed: Edict): string | undefined {
  const name = prGetString(ed.v.classname);
  // A renamed secret door keeps its use function (doors.qc)
  if (name === "door" && ed.v.use !== 0) {
    const use = qcvm.prFunctions[ed.v.use]; // loaded with the server
    if (prGetString(use.sName) === "fd_secret_use") return "secret_door";
  }
  return BRUSH_KINDS[name];
}

// Invisible triggers worth reporting from server truth
export const TRIGGER_KINDS: Record<string, string | undefined> = {
  trigger_changelevel: "exit",
  trigger_teleport: "teleport",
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

export function Agent_PushEvent(text: string): void {
  agent_events[agent_state.event_seq % EVENT_MAX] = text;
  agent_state.event_seq++;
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
export function Agent_ConsoleHook(txt: string): void {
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
export function Agent_CenterHook(str: string): void {
  const text = Agent_CleanText(str).split("\n").map((s) => s.trim()).filter((
    s,
  ) => s.length > 0).join(" / ");
  if (text.length > 0) {
    Agent_PushEvent("center: " + text);
  }
}
let mapname_model: model_t | null = null;
let mapname = "";
export function Agent_MapName(): string {
  if (cl.worldmodel === null || cls.state !== ca_connected) {
    return "";
  }
  if (cl.worldmodel !== mapname_model) {
    mapname_model = cl.worldmodel;
    mapname = cl.worldmodel.name.replace(/^maps\//, "").replace(/\.bsp$/, "");
  }

  return mapname;
}

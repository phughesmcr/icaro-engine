// Origin: Icaro
// Icaro Engine: agent interface, types, tables and the event log
// Web-only: the base of the modules in this folder. api.ts is
// their public face; none of them imports it.

import { cl, cls } from "../../../src/client/session.ts";
import { ca_connected } from "../../../src/host/client_port.ts";
import type { ClientMenuRow } from "../../../src/game-api/game_module.ts";
import type { AgentCombat } from "../../../src/game-api/agent_game.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
} from "../../../src/platform/key_codes.ts";
import type { AgentServerEdict } from "./server_truth.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type { NavGraph } from "./walk_grid.ts";

// TYPES

/** 'realtime' leaves the game running; 'lockstep' freezes it between steps. */
export type AgentMode = "off" | "realtime" | "lockstep";

/** What an observation reports (opts of agentObserve and the macros). */
export interface AgentObserveOpts {
  /** entities listed (default 10, 0 for none) */
  ents?: number;
  /** events since the last observation (default true) */
  events?: boolean;
  /** with a local server, add its truth (default true) */
  truth?: boolean;
  /**
   * list only the entities in the player's line of sight, and count only
   * those in more (default false: also those in the latest update that a wall
   * hides, marked hidden)
   */
  seen?: boolean;
  /** true or the cells across (agentMap), false for none */
  map?: boolean | number;
  format?: "text" | "json";
  /**
   * list the events from this cursor (an AgentFacts next), or "unread" ones,
   * and leave them unread. Left out, the unread ones, which are then read
   */
  since?: number | "unread";
  /** filled with the text's facts as fields, by agentObserve and the macros */
  report?: AgentReport;
}

/** How a macro ended. AgentOutcome's reason is the text's words for it. */
export type AgentEnding =
  | "arrived"
  | "facing"
  | "fired"
  | "killed"
  | "already_pressed"
  | "already_moving"
  | "blocked"
  | "no_path"
  | "not_fired"
  | "needs_trigger"
  | "remapped_movement"
  | "gone"
  | "out_of_sight"
  | "out_of_ammo"
  | "out_of_reach"
  | "took_damage"
  | "new_enemy"
  | "died"
  | "level_changed"
  | "level_done"
  | "load_failed"
  | "timeout";

/** A macro's first line, as fields. */
export interface AgentOutcome {
  call: string;
  /** "#12", "480,-352,88" or "yaw 90" */
  target: string;
  ended: AgentEnding;
  reason: string;
  tics: number;
}

/** The status line, as fields rounded as it rounds them. */
export interface AgentStatus extends Partial<Omit<AgentCombat, "clause">> {
  map: string;
  time: number;
  intermission: boolean;
  dead: boolean;
  hp: number;
  kills: number;
  total_kills: number;
  secrets: number;
  total_secrets: number;
  pos: [number, number, number] | null;
  yaw: number;
  pitch: number;
  ground: boolean;
  water: boolean;
  noclip: boolean;
}

/** agentUIText's facts. */
export interface AgentUIFacts {
  focus: AgentUI["focus"];
  menu: {
    name: string;
    cursor: number;
    items: { label: string; value: string | null }[];
  } | null;
}

/**
 * What a text observation says, as fields, and nothing it doesn't say: a
 * client that shows its model only one of the two loses and gains nothing.
 */
export interface AgentFacts {
  state: AgentState;
  status: AgentStatus | null;
  ui: AgentUIFacts;
  map: AgentMapView | null;
  /** pitch is left out where the text leaves it out (under 5 degrees) */
  entities: {
    id: number;
    kind: string | null;
    dist: number;
    yaw: number;
    pitch?: number;
    hidden: boolean;
    hp?: number;
  }[];
  more: number;
  /** events from the cursor that the log no longer has */
  missed: number;
  events: string[];
  /** the cursor after the last event */
  next: number;
}
export type AgentReport = Partial<AgentFacts> & { outcome?: AgentOutcome };

/** agentStep's action: buttons held for the step, and look changes. */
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

/** agentGoto's opts. */
export interface AgentGotoOpts extends AgentObserveOpts {
  max_tics?: number;
  stop_on_damage?: boolean;
  stop_on_enemy?: boolean;
}

/** agentAttack's opts. */
export interface AgentAttackOpts extends AgentObserveOpts {
  max_tics?: number;
  stop_on_enemy?: boolean;
}

/** The open menu (agentMenu). */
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

/** One entity line of an observation (agentDescribe). */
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

/** agentEntities' list; `more` counts the ones left out. */
export type AgentEntities = AgentEntity[] & { more?: number };

/** agentMap's result. */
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
 * agentObserve with format 'json': the text observation's facts as fields.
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
   * agentStep: how far the player got across the floor (x and y) during the
   * step. null from agentObserve, and after a level change.
   */
  moved: number | null;
  entities: AgentEntities;
  more: number;
  events: string[];
  map: AgentMapView | null;
}

// STATE

// Event log: a ring of short text lines with sequence numbers
export const EVENT_MAX = 256;
export const agentEvents: string[] = new Array(EVENT_MAX).fill("");

/**
 * The agent's own state across calls: its clock, event log and walk graph.
 * (The game's state that agentState reports is AgentState.)
 */
interface AgentStore {
  /** set by agentAttach and agentDetach */
  mode: AgentMode;
  /** tics stepped in lockstep since the first attach (map loads included) */
  tics: number;
  /** number of events ever pushed */
  eventSeq: number;
  /** first event not yet returned by agentObserve */
  eventRead: number;
  /** walk_grid.ts walk graph of the current level, or null */
  navGraph: NavGraph | null;
  /** navGraph.linkCost as built */
  gotoBaseCost: Float32Array | null;
  /** agentCancel asked the call running to stop at its next tic */
  cancel: boolean;
  /** the events pushed while agentCommand runs, past the ring's length; or null */
  said: string[] | null;
}

export const agentStore: AgentStore = {
  mode: "off",
  tics: 0,
  eventSeq: 0,
  eventRead: 0,
  navGraph: null,
  gotoBaseCost: null,
  cancel: false,
  said: null,
};
let conPartial = ""; // console text since the last newline

export function setConPartial(value: string): void {
  conPartial = value;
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
export function agentBrushKind(ed: AgentServerEdict): string | undefined {
  // A renamed secret door keeps its use function (doors.qc)
  if (ed.secretDoor === true) return "secret_door";
  return BRUSH_KINDS[ed.v.classname];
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

export function agentPushEvent(text: string): void {
  agentEvents[agentStore.eventSeq % EVENT_MAX] = text;
  agentStore.eventSeq++;
  agentStore.said?.push(text);
}

// Quake text: bit 7 picks the gold font, 1 and 2 lead colored lines, 10 is
// newline. Keep printable ASCII.
export function agentCleanText(txt: string): string {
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
  /^(meshing |Connecting to local|VERSION [0-9.]+ SERVER|Loading |execing |Unknown command "?(startdemos|demos)|couldn't exec|Client .* removed$|[0-9]+ demo\(s\) in loop$)/;

// The `rate`s a remote server has still to answer, oldest first: true for one
// cmd asked to end its wait, false for one the command asked itself
export const agentRateAsked: boolean[] = [];
// A whole svc_print, as the server answers `rate`
const AGENT_RATE_REPLY = /^Current rate is \d+\n$/;
let rateHidden = false; // the print being read answers cmd's own question

// What the server prints ahead of a level's serverinfo (svSendServerinfo)
const AGENT_NEW_LEVEL = /VERSION [0-9.]+ SERVER \(/;

// Takes each of the server's prints ahead of the console and the client program
export function agentServerPrintHook(str: string): void {
  // a new level: the server drops what it hadn't sent, answers included
  if (AGENT_NEW_LEVEL.test(str)) agentRateAsked.length = 0;
  rateHidden = AGENT_RATE_REPLY.test(str) && agentRateAsked.shift() === true;
}

// Exported for tools/dev/headless_child.ts, which takes the console's one hook
// to keep a log and passes each line on
export function agentConsoleHook(txt: string): void {
  // The answer to cmd's own `rate` is no event, but it still ends a line that
  // a print before it left open
  if (rateHidden && AGENT_RATE_REPLY.test(txt)) {
    rateHidden = false;
    txt = "\n";
  }

  conPartial += agentCleanText(txt);
  let nl;
  while ((nl = conPartial.indexOf("\n")) >= 0) {
    const line = conPartial.substring(0, nl).trim();
    conPartial = conPartial.substring(nl + 1);
    // Skip blank lines and the console's ruler lines (agentCleanText
    // turned its bar characters into spaces)
    if (
      line.length > 0 && /^[- ]+$/.test(line) === false &&
      AGENT_NOISE.test(line) === false
    ) {
      agentPushEvent("msg: " + line);
    }
  }
}
export function agentCenterHook(str: string): void {
  const text = agentCleanText(str).split("\n").map((s) => s.trim()).filter((
    s,
  ) => s.length > 0).join(" / ");
  if (text.length > 0) {
    agentPushEvent("center: " + text);
  }
}
let mapnameModel: Model | null = null;
let mapname = "";
export function agentMapName(): string {
  if (cl.worldmodel === null || cls.state !== ca_connected) {
    return "";
  }
  if (cl.worldmodel !== mapnameModel) {
    mapnameModel = cl.worldmodel;
    mapname = cl.worldmodel.name.replace(/^maps\//, "").replace(/\.bsp$/, "");
  }

  return mapname;
}

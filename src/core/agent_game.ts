// Origin: Icaro
// What a game tells the agent (src/games/quake/agent/): weapons, items, keys,
// the game part of the RL view, and the words that name them. Bound once, with
// the rest of the client half (game_client.ts). A host with no game gets
// NO_AGENT_GAME.

/** One combat observation. Absent when the game has no weapons, ammo or armour. */
export interface AgentCombat {
  armor: number;
  armor_type: string | null;
  weapon: string;
  ammo: number;
  shells: number;
  nails: number;
  rockets: number;
  cells: number;
  keys: readonly string[];
  powerups: readonly string[];
  /**
   * The status line from the space before "armor" through powerups. Empty
   * when combat() is null; Quake's starts with " armor=".
   */
  clause: string;
}

/** One RL status field the game adds, in observation order. */
export interface AgentRLField {
  readonly name: string;
  readonly low: number;
  readonly high: number;
}

/**
 * Sentences help() and the MCP tools splice in. Quake's reproduce the text
 * those had when the agent knew only Quake.
 */
export interface AgentText {
  /** Between "Icaro Engine" and " agent API", such as " (Quake)". */
  readonly title: string;
  /** The impulse line of help(), with no indent. */
  readonly impulse: string;
  /** The use-button line of help(), with no indent. */
  readonly use: string;
  /** help()'s attack endings, after "the first line says how: ". */
  readonly attackHow: string;
  /**
   * help()'s player fields from "ground" through the comma before "held".
   * A newline in it is part of the text.
   */
  readonly playerFacts: string;
  /** MCP instructions: the facts inside "a status line (...)". */
  readonly mcpStatus: string;
  /**
   * MCP instructions: the sentence after "face: absolute yaw." Empty leaves
   * that as the end of the line.
   */
  readonly mcpImpulse: string;
  /** MCP instructions: the paragraph about opening things. */
  readonly mcpUse: string;
  /** MCP instructions: the attack sentence's "until it is ..." list. */
  readonly mcpAttackUntil: string;
  /** The attack tool's description. */
  readonly mcpAttackTool: string;
  /** The step tool's impulse argument description. */
  readonly mcpImpulseArg: string;
}

/** "melee" spends no ammo; "ammo" stops at none; "none" never stops for it. */
export type AgentWeaponLimit = "melee" | "ammo" | "none";

/**
 * The game's part of the agent. Read at an observation or a step, never from
 * a name looked up per frame. The sets and arrays are the game's own, built
 * once.
 */
export interface AgentGame {
  readonly text: AgentText;
  /** "" skips the model. Anything else is the kind, or the file name. */
  modelKind(base: string, skin: number): string;
  readonly monsterKinds: ReadonlySet<string>;
  /**
   * A map glyph for a content kind, or 0 when the agent should use the shared
   * brush glyphs (door, lift, exit) or the item glyph.
   */
  mapGlyph(kind: string): number;
  /** Null when this game has no weapons, ammo, armour or keys. */
  combat(): AgentCombat | null;
  /** The "key:" event's text, or "" when this gain includes no key. */
  keysGained(gained: number): string;
  weaponLimit(): AgentWeaponLimit;
  /** Status fields written between health and the shared pose. */
  readonly rlStatus: readonly AgentRLField[];
  /** Writes rlStatus.length values at obs[at]. Allocates nothing. */
  rlFill(obs: Float32Array, at: number): void;
  /**
   * The RL class of a content kind, or 0 when it is a shared kind (a player,
   * a door, an exit) or not one of this game's.
   */
  rlClass(kind: string): number;
  /** Values of the weapon action. Index 0 keeps the current weapon. */
  readonly rlWeaponValues: readonly number[];
  /**
   * The impulse command for each weapon value, or null when none of them
   * fires one. Index 0 is never sent.
   */
  readonly rlImpulses: readonly string[] | null;
}

const NO_KINDS: ReadonlySet<string> = new Set();
const NO_WEAPON_VALUES: readonly number[] = [0];

const NO_TEXT: AgentText = {
  title: "",
  impulse: "This game has no weapons to select.",
  use: "See icaro.use.",
  attackHow: "killed, gone, out of sight, died...",
  playerFacts: "ground, water, dead, hp, ",
  mcpStatus: "map, time, hp, pos, yaw, pitch",
  mcpImpulse: "",
  mcpUse:
    'Walk into buttons and doors. "exit" entities are level exits: walk into them.',
  mcpAttackUntil: "killed, gone, out of sight, hurt to death, or max_tics",
  mcpAttackTool:
    "Aims at an entity (#id) every tic and fires while it is in sight, without moving, then returns the observation. The first line says how it ended: killed, gone, out of sight, new enemy, died, level changed, or timeout.",
  mcpImpulseArg: "No game is loaded",
};

/** The agent description of a host with no game: health and messages only. */
export const NO_AGENT_GAME: AgentGame = {
  text: NO_TEXT,
  modelKind: (base) => base,
  monsterKinds: NO_KINDS,
  mapGlyph: () => 0,
  combat: () => null,
  keysGained: () => "",
  weaponLimit: () => "none",
  rlStatus: [],
  rlFill() {},
  rlClass: () => 0,
  rlWeaponValues: NO_WEAPON_VALUES,
  rlImpulses: null,
};

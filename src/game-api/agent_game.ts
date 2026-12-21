// Origin: Icaro
// What a game tells the agent (apps/headless/agent/): weapons, items, keys
// and the words that name them. Bound once, with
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

/**
 * Sentences help() splices in. The MCP server's text is its own, as it is sent
 * before the game is chosen.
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
  /**
   * The impulses a fair player sends (the benchmark profile refuses the rest,
   * mcp/session_child.ts): weapon selection, not QuakeC's cheats. Read when an
   * impulse is checked, as the content mounted can add some. A game with no
   * other list returns QUAKE_FAIR_IMPULSES.
   */
  fairImpulses(): readonly number[];
}

/**
 * Quake's fair impulses: 1-8 select a weapon, 10 the next and 12 the previous.
 * Not id's cheats (weapons.qc ImpulseCommands), which work in single player:
 * 9 every weapon, ammo and key, 11 the runes, 255 the quad.
 */
export const QUAKE_FAIR_IMPULSES: readonly number[] = Object.freeze([
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  10,
  12,
]);

export const NO_KINDS: ReadonlySet<string> = new Set();

const NO_TEXT: AgentText = {
  title: "",
  impulse: "This game has no weapons to select.",
  use: "See icaro.use.",
  attackHow: "killed, gone, out of sight, died...",
  playerFacts: "ground, water, dead, hp, ",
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
  fairImpulses: () => QUAKE_FAIR_IMPULSES,
};

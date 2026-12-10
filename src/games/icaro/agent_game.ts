// Origin: Icaro
// What the agent knows of Icaro's own game: health and messages, and no
// weapons, ammo, armour or keys. The RL status is the shared pose only, so
// its spec is smaller than Quake's. Doors and exits stay the agent's: both
// games use the same QuakeC profile.

import type { AgentGame, AgentText } from "../../core/game/agent_game.ts";

const TEXT: AgentText = {
  title: "",
  impulse: "This game has no weapons to select.",
  use: "Walk into a button or door, or shoot one that is shot (see icaro.use).",
  attackHow: "killed, gone, out of sight, died...",
  playerFacts: "ground, water, dead, hp, ",
};

const NO_KINDS: ReadonlySet<string> = new Set();
const NO_WEAPON_VALUES: readonly number[] = [0];

/** Icaro's ClientGame.agent. A model keeps its file name. */
export const icaroAgent: AgentGame = {
  text: TEXT,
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

// Origin: Icaro
// What the agent knows of Icaro's own game: health and messages, and no
// weapons, ammo, armour or keys. The RL status is the shared pose only, so
// its spec is smaller than Quake's. Doors and exits stay the agent's: both
// games use the same QuakeC profile.

import type { AgentGame, AgentText } from "../../core/agent_game.ts";

const TEXT: AgentText = {
  title: "",
  impulse: "This game has no weapons to select.",
  use: "Walk into a button or door, or shoot one that is shot (see icaro.use).",
  attackHow: "killed, gone, out of sight, died...",
  playerFacts: "ground, water, dead, hp, ",
  mcpStatus: "map, time, hp, kills, secrets, pos, yaw, pitch",
  mcpImpulse: "",
  mcpUse:
    'Walk into buttons and doors; shoot some buttons. "exit" entities are level exits: walk into them.',
  mcpAttackUntil: "killed, gone, out of sight, hurt to death, or max_tics",
  mcpAttackTool:
    "Aims at an entity (#id) every tic and fires while it is in sight, without moving, then returns the observation. The first line says how it ended: killed, gone, out of sight, new enemy, died, level changed, or timeout.",
  mcpImpulseArg: "This game has no weapons",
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

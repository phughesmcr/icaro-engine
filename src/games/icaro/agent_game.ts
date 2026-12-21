// Origin: Icaro
// What the agent knows of Icaro's own game: health and messages, and no
// weapons, ammo, armour or keys. Doors and exits stay the agent's: both
// games use the same QuakeC profile. The portal game (content/portal/) plays
// with this module too, so the impulse line says how its portals open.

import type { AgentGame, AgentText } from "../../game-api/agent_game.ts";
import { NO_KINDS } from "../../game-api/agent_game.ts";

const NO_IMPULSES: readonly number[] = Object.freeze([]);

const TEXT: AgentText = {
  title: "",
  impulse: "This game has no weapons to select. In the portal game " +
    "(?game=portal), buttons attack and use open a portal each, where you " +
    "aim: the first and the second.",
  use: "Walk into a button or door, or shoot one that is shot (see icaro.use).",
  attackHow: "killed, gone, out of sight, died...",
  playerFacts: "ground, water, dead, hp, ",
};

/** Icaro's RegisteredGame.agent (client_registry.ts). A model keeps its file name. */
export const icaroAgent: AgentGame = {
  text: TEXT,
  modelKind: (base) => base,
  monsterKinds: NO_KINDS,
  mapGlyph: () => 0,
  combat: () => null,
  keysGained: () => "",
  weaponLimit: () => "none",
  // Neither game's QuakeC reads the player's impulse (content/base/qc and
  // content/portal/qc; portal.qc's .impulse is a portal's size)
  fairImpulses: () => NO_IMPULSES,
};

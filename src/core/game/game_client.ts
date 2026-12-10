// Origin: Icaro
// The installed client half of the game module (docs/design/engine-interfaces.md 2.7,
// as phase 4 decided it in docs/archive/architecture-phases-2026-12.md). The
// engine client (cl_*, client.ts, view.ts, the engine half of gl_screen.ts) and
// core's keys.ts and console.ts call game code only through the GameClient and
// the temp-entity table held here; their types are game_module.ts's.
//
// Quake's client calls menu.c, sbar.c and cl_tent.c directly.
//
// This module imports only types and agent_game.ts, which imports nothing, so
// any module can import it without joining a cycle or changing which modules
// load, or in which order.

import { type AgentGame, NO_AGENT_GAME } from "./agent_game.ts";
import type { ClientAssets, GameClient, TempEntities } from "./game_module.ts";

export interface game_client_state_t {
  /** The game's client half, or null before CL_Host_Register */
  client: GameClient | null;
  /** The game's temp entities, or null before CL_Host_Register */
  tempEntities: TempEntities | null;
  /**
   * The game profile id the client accepts (ClientGame.protocol.id), or ""
   * before CL_Host_Register
   */
  protocolId: string;
  /** The game's content names, or NO_CLIENT_ASSETS before CL_Host_Register */
  assets: ClientAssets;
  /** The game's agent description, or NO_AGENT_GAME before CL_Host_Register */
  agent: AgentGame;
}

/** The content names of a host with no game client: none. */
export const NO_CLIENT_ASSETS: ClientAssets = {
  playerModel: null,
  doubleSizeModels: [],
  fullLightModels: [],
  noLerpModels: [],
  translatedPic: null,
};

/** The installed game client. CL_Host_Register writes it. */
export const game_client_state: game_client_state_t = {
  client: null,
  tempEntities: null,
  protocolId: "",
  assets: NO_CLIENT_ASSETS,
  agent: NO_AGENT_GAME,
};

export { NO_AGENT_GAME };

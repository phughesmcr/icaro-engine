// Origin: Icaro
// The installed client half of the game module. The
// engine client (cl_*, client.ts, view.ts, the engine half of gl_screen.c in ui/screen/) and
// core's keys.ts and console.ts call game code only through the GameClient and
// the temp-entity table held here; their types are game_module.ts's.
//
// Quake's client calls menu.c, sbar.c and cl_tent.c directly.
//
// This module imports only types and agent_game.ts, which imports nothing, so
// any module can import it without joining a cycle or changing which modules
// load, or in which order.

import { type AgentGame, NO_AGENT_GAME } from "../game-api/agent_game.ts";
import type {
  ClientAssets,
  ClientGame,
  GameClient,
  TempEntities,
} from "../game-api/game_module.ts";

interface GameClientState {
  /** The game's client half, or null before clHostRegister */
  client: GameClient | null;
  /** The game's temp entities, or null before clHostRegister */
  tempEntities: TempEntities | null;
  /**
   * The game profile id the client accepts (ClientGame.protocol.id), or ""
   * before clHostRegister
   */
  protocolId: string;
  /** The game profile's svc handlers (ClientGame.protocol.svcs) */
  svcs: ClientGame["protocol"]["svcs"];
  /** The game's content names, or NO_CLIENT_ASSETS before clHostRegister */
  assets: ClientAssets;
  /** The game's agent description, or NO_AGENT_GAME before clHostRegister */
  agent: AgentGame;
}

/** The content names of a host with no game client: none. */
export const NO_CLIENT_ASSETS: ClientAssets = {
  playerModel: null,
  doubleSizeModels: [],
  fullLightModels: [],
  noLerpModels: [],
  noShadowModels: [],
  translatedPic: null,
};

/** The installed game client. clHostRegister writes it. */
export const gameClientState: GameClientState = {
  client: null,
  tempEntities: null,
  protocolId: "",
  svcs: [],
  assets: NO_CLIENT_ASSETS,
  agent: NO_AGENT_GAME,
};

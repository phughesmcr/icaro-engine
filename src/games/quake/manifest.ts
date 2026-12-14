// Origin: Icaro
// Quake's manifest (GameManifest, src/game-api/game_module.ts): what every realm
// loads of Quake, the page too. It is Quake's row in src/games/manifests.ts. It
// imports nothing from src/server/; the server half is game.ts.

import type { GameManifest } from "../../game-api/game_module.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import { defaultCfg } from "./default_cfg.ts";

export const quakeManifest: GameManifest = {
  name: "quake",
  protocolId: ICARO_GAME_QUAKE,
  defaultCfg,
  // give writes Quake's item bits, which stay in the game (game.ts svGiveF)
  commands: ["give"],
};

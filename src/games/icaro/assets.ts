// Origin: Icaro
// The files of Icaro's base (docs/wiki/base-content.md) that the engine treats
// specially (GameAssets and ClientAssets, src/game-api/game_module.ts).

import type { ClientAssets, GameAssets } from "../../game-api/game_module.ts";

const PLAYER_MODEL = "progs/player.mdl";

/** The player setup menu's picture, drawn in the player's colours */
export const PLAYER_PIC = "gfx/menuplyr.lmp";

/** The names the server uses: icaroGame.assets. */
export const icaroAssets: GameAssets = {
  playerModel: PLAYER_MODEL,
};

/** The names the client and the renderer use: icaroClientGame.assets. */
export const icaroClientAssets: ClientAssets = {
  playerModel: PLAYER_MODEL,
  doubleSizeModels: [],
  fullLightModels: [],
  noLerpModels: [],
  noShadowModels: [],
  translatedPic: PLAYER_PIC,
};

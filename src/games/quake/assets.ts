// Origin: Icaro; WinQuake/sv_main.c; WinQuake/sv_phys.c; WinQuake/gl_rmain.c; WinQuake/gl_draw.c; QW/client/cl_parse.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/gl_model.c
// The models, picture and sounds of Quake's that the engine treats specially
// (GameAssets and ClientAssets, src/core/game/game_module.ts). In C the engine
// compares and looks up these names itself.

import type { ClientAssets, GameAssets } from "../../core/game/game_module.ts";

const PLAYER_MODEL = "progs/player.mdl";

/** The player setup menu's picture, drawn in the player's colours */
export const MENUPLYR_PIC = "gfx/menuplyr.lmp";

/** The names the server uses: quakeGame.assets. */
export const quakeAssets: GameAssets = {
  playerModel: PLAYER_MODEL,
  landSound: "demon/dland2.wav",
  splashSound: "misc/h2ohit1.wav",
};

/** The names the client and the renderer use: quakeClientGame.assets. */
export const quakeClientAssets: ClientAssets = {
  playerModel: PLAYER_MODEL,
  doubleSizeModels: ["progs/eyes.mdl"],
  // Mod_SetExtraFlags (QuakeSpasm gl_model.c): id's flames, and Chthon
  fullLightModels: ["progs/flame2.mdl", "progs/flame.mdl", "progs/boss.mdl"],
  // QuakeSpasm's r_nolerp_list default
  noLerpModels: [
    "progs/flame.mdl",
    "progs/flame2.mdl",
    "progs/braztall.mdl",
    "progs/brazshrt.mdl",
    "progs/longtrch.mdl",
    "progs/flame_pyre.mdl",
    "progs/v_saw.mdl",
    "progs/v_xfist.mdl",
    "progs/h2stuff/newfire.mdl",
  ],
  // QuakeSpasm's and Ironwail's r_noshadow_list default
  noShadowModels: [
    "progs/flame2.mdl",
    "progs/flame.mdl",
    "progs/bolt1.mdl",
    "progs/bolt2.mdl",
    "progs/bolt3.mdl",
    "progs/laser.mdl",
  ],
  translatedPic: MENUPLYR_PIC,
};

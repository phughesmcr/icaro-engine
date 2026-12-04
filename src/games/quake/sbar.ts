/// <reference lib="dom" />
// Ported from: WinQuake/sbar.c, WinQuake/sbar.h -- status bar / HUD code
// The modern HUD (hudstyle 1 and 2) is ported from Ironwail Quake/sbar.c.

import { Cmd_AddCommand } from "../../core/cmd.ts";
import { skill, teamplay } from "../../core/host.ts";
import {
  Draw_GetCanvasScale,
  Draw_GetOverlayCanvas,
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_ResetClipping,
  Draw_SetCanvasScale,
  Draw_SetClipRect,
  Draw_SetExternals,
} from "../../core/gl_draw.ts";
import { COM_SkipPath, COM_StripExtension } from "../../core/common.ts";
import { scr_viewsize } from "../../core/client/scr_state.ts";
import { vid, VID_GetPixelRatio } from "../../platform/vid_state.ts";
import { URL_SAFE } from "../../platform/trust.ts";
import { INPUT_RegisterPort } from "../../platform/input_port.ts";
import { CL_GetDisplayPing } from "../../core/client/cl_pred.ts";
import {
  HIT_LASER_CANNON_BIT,
  HIT_MJOLNIR_BIT,
  HIT_PROXIMITY_GUN,
  HIT_PROXIMITY_GUN_BIT,
  IT_ARMOR1,
  IT_ARMOR2,
  IT_ARMOR3,
  IT_CELLS,
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_KEY1,
  IT_KEY2,
  IT_NAILS,
  IT_QUAD,
  IT_ROCKETS,
  IT_SHELLS,
  IT_SHOTGUN,
  MAX_SCOREBOARD,
  RIT_ARMOR1,
  RIT_ARMOR2,
  RIT_ARMOR3,
  RIT_CELLS,
  RIT_LAVA_NAILGUN,
  RIT_LAVA_NAILS,
  RIT_MULTI_ROCKETS,
  RIT_NAILS,
  RIT_PLASMA_AMMO,
  RIT_ROCKETS,
  RIT_SHELLS,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_HEALTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_SHELLS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
} from "./quakedef.ts";
import { host_timing } from "../../core/host_state.ts";
import { sbar_state } from "./sbar_state.ts";
import { cl } from "../../core/client/client.ts";
import {
  CL_CanDrawCSQCHud,
  CL_CanDrawCSQCScores,
  CL_DrawCSQCHud,
  CL_DrawCSQCIntermission,
  CL_HasCSQCHud,
} from "../../core/client/cl_csqc.ts";
import { key_menu } from "../../core/keys.ts";
import { key_state } from "../../core/key_state.ts";
import { com_args_state } from "../../core/com_args_state.ts";
import { qc_services } from "./qc_services.ts";
import type { ClientPic } from "../../core/game_module.ts";
import type { model_t } from "../../core/gl_model.ts";

// STATUS BAR CONSTANTS

export const SBAR_HEIGHT = 24;
const STAT_MINUS = 10; // num frame for '-' stats digit

const GAME_DEATHMATCH = 1;

// HUD CVARS
//
// gl_screen.c has these in Ironwail; they moved here with the HUD when
// gl_screen.ts split (phase 4B). gl_screen_hud.ts registers them.

// QuakeSpasm and Ironwail default scr_sbaralpha to 0.75: below 1 the status
// bar is translucent and drawn over a full-height view (SCR_CalcRefdef). Icaro
// took the same default (it used to be 1); 1 keeps the opaque WinQuake bar
// with the view shrunk above it.
export const scr_sbaralpha = {
  name: "scr_sbaralpha",
  string: "0.75",
  value: 0.75,
  archive: true,
  flags: URL_SAFE,
};
// Ironwail gl_screen.c scr_hudstyle, named "hudstyle": 0 classic, 1 modern
// with the ammo counts at the bottom centre, 2 modern with them at the right,
// 3 QuakeWorld. Deviation: Ironwail defaults it to 2; 0 keeps the classic
// status bar. 3 draws the classic bar here (the QW layout isn't ported).
export const scr_hudstyle = {
  name: "hudstyle",
  string: "0",
  value: 0,
  archive: true,
};
export const HUD_CLASSIC = 0;
export const HUD_MODERN_CENTERAMMO = 1;
export const HUD_MODERN_SIDEAMMO = 2;
export const HUD_QUAKEWORLD = 3;

/** Ironwail SCR_HUDStyle_f: hudstyle as a style, CLAMP (0, val, 3). */
export function SCR_HudStyle() {
  const val = Math.trunc(scr_hudstyle.value);
  if (!(val > 0)) return HUD_CLASSIC;
  return val < HUD_QUAKEWORLD ? val : HUD_QUAKEWORLD;
}

/** Whether the modern HUD (hudstyle 1 or 2) draws instead of the status bar */
export function SCR_ModernHud() {
  const style = SCR_HudStyle();
  return style === HUD_MODERN_CENTERAMMO || style === HUD_MODERN_SIDEAMMO;
}

// FitzQuake/Ironwail HUD scale, in physical pixels per 320x200 pixel.
// Deviation: Ironwail defaults it to 1; 0 here keeps the automatic UI scale.
export const scr_sbarscale = {
  name: "scr_sbarscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

// STATUS BAR STATE

// Write-only, kept so the sbar.c reset sites still map 1:1. Its reader, the
// `sb_updates >= vid.numpages` early-out in Sbar_Draw, is left out: the canvas
// overlay is cleared every frame, so the HUD must redraw every frame.
// deno-lint-ignore no-unused-vars
let sb_updates = 0; // if >= vid.numpages, no update needed

// Pic references (loaded in Sbar_Init)
const sb_nums: ClientPic[][] = [
  new Array(11).fill(null),
  new Array(11).fill(null),
];
let sb_colon: ClientPic = null;
let sb_slash: ClientPic = null;
let sb_ibar: ClientPic = null;
let sb_sbar: ClientPic = null;
let sb_scorebar: ClientPic = null;

const sb_weapons: ClientPic[][] = [];
for (let i = 0; i < 7; i++) sb_weapons[i] = new Array(8).fill(null);

const sb_ammo: ClientPic[] = new Array(4).fill(null);
const sb_sigil: ClientPic[] = new Array(4).fill(null);
const sb_armor: ClientPic[] = new Array(3).fill(null);
let sb_disc: ClientPic = null; // draw_disc, which gl_draw.ts keeps private
const sb_items: ClientPic[] = new Array(32).fill(null);

const sb_faces: ClientPic[][] = [];
for (let i = 0; i < 7; i++) sb_faces[i] = new Array(2).fill(null);

let sb_face_invis: ClientPic = null;
let sb_face_quad: ClientPic = null;
let sb_face_invuln: ClientPic = null;
let sb_face_invis_invuln: ClientPic = null;

let sb_showscores = false;

// Rogue mission pack
const rsb_invbar: ClientPic[] = new Array(2).fill(null);
const rsb_weapons: ClientPic[] = new Array(5).fill(null);
const rsb_items: ClientPic[] = new Array(2).fill(null);
const rsb_ammo: ClientPic[] = new Array(3).fill(null);
let rsb_teambord: ClientPic = null;

// Hipnotic mission pack
const hsb_weapons: ClientPic[][] = [];
for (let i = 0; i < 7; i++) hsb_weapons[i] = new Array(5).fill(null);
const hipweapons = [
  HIT_LASER_CANNON_BIT,
  HIT_MJOLNIR_BIT,
  4,
  HIT_PROXIMITY_GUN_BIT,
];
const hsb_items: ClientPic[] = new Array(2).fill(null);

// Scoreboard state
const fragsort = new Array(MAX_SCOREBOARD).fill(0);
let scoreboardlines = 0;

// The virtual screen the status bar is laid out on (the UI canvas)
const _vid = {
  get width() {
    return Draw_GetVirtualWidth();
  },
  get height() {
    return Draw_GetVirtualHeight();
  },
};

// Sbar_ShowScores / Sbar_DontShowScores
//
// Tab key down/up
export function Sbar_ShowScores() {
  if (sb_showscores) return;
  sb_showscores = true;
  sb_updates = 0;
}

export function Sbar_DontShowScores() {
  sb_showscores = false;
  sb_updates = 0;
}

export function Sbar_Changed() {
  sb_updates = 0; // update next frame
}

export function Sbar_Init() {
  Draw_SetExternals({ Sbar_Changed });

  for (let i = 0; i < 10; i++) {
    sb_nums[0][i] = qc_services.Draw_PicFromWad("num_" + i);
    sb_nums[1][i] = qc_services.Draw_PicFromWad("anum_" + i);
  }

  sb_nums[0][10] = qc_services.Draw_PicFromWad("num_minus");
  sb_nums[1][10] = qc_services.Draw_PicFromWad("anum_minus");

  sb_colon = qc_services.Draw_PicFromWad("num_colon");
  sb_slash = qc_services.Draw_PicFromWad("num_slash");

  sb_weapons[0][0] = qc_services.Draw_PicFromWad("inv_shotgun");
  sb_weapons[0][1] = qc_services.Draw_PicFromWad("inv_sshotgun");
  sb_weapons[0][2] = qc_services.Draw_PicFromWad("inv_nailgun");
  sb_weapons[0][3] = qc_services.Draw_PicFromWad("inv_snailgun");
  sb_weapons[0][4] = qc_services.Draw_PicFromWad("inv_rlaunch");
  sb_weapons[0][5] = qc_services.Draw_PicFromWad("inv_srlaunch");
  sb_weapons[0][6] = qc_services.Draw_PicFromWad("inv_lightng");

  sb_weapons[1][0] = qc_services.Draw_PicFromWad("inv2_shotgun");
  sb_weapons[1][1] = qc_services.Draw_PicFromWad("inv2_sshotgun");
  sb_weapons[1][2] = qc_services.Draw_PicFromWad("inv2_nailgun");
  sb_weapons[1][3] = qc_services.Draw_PicFromWad("inv2_snailgun");
  sb_weapons[1][4] = qc_services.Draw_PicFromWad("inv2_rlaunch");
  sb_weapons[1][5] = qc_services.Draw_PicFromWad("inv2_srlaunch");
  sb_weapons[1][6] = qc_services.Draw_PicFromWad("inv2_lightng");

  for (let i = 0; i < 5; i++) {
    sb_weapons[2 + i][0] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_shotgun",
    );
    sb_weapons[2 + i][1] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_sshotgun",
    );
    sb_weapons[2 + i][2] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_nailgun",
    );
    sb_weapons[2 + i][3] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_snailgun",
    );
    sb_weapons[2 + i][4] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_rlaunch",
    );
    sb_weapons[2 + i][5] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_srlaunch",
    );
    sb_weapons[2 + i][6] = qc_services.Draw_PicFromWad(
      "inva" + (i + 1) + "_lightng",
    );
  }

  sb_ammo[0] = qc_services.Draw_PicFromWad("sb_shells");
  sb_ammo[1] = qc_services.Draw_PicFromWad("sb_nails");
  sb_ammo[2] = qc_services.Draw_PicFromWad("sb_rocket");
  sb_ammo[3] = qc_services.Draw_PicFromWad("sb_cells");

  sb_armor[0] = qc_services.Draw_PicFromWad("sb_armor1");
  sb_armor[1] = qc_services.Draw_PicFromWad("sb_armor2");
  sb_armor[2] = qc_services.Draw_PicFromWad("sb_armor3");

  // Draw_Init loads this as draw_disc; sbar.c draws it over the armour icon
  sb_disc = qc_services.Draw_PicFromWad("disc");

  sb_items[0] = qc_services.Draw_PicFromWad("sb_key1");
  sb_items[1] = qc_services.Draw_PicFromWad("sb_key2");
  sb_items[2] = qc_services.Draw_PicFromWad("sb_invis");
  sb_items[3] = qc_services.Draw_PicFromWad("sb_invuln");
  sb_items[4] = qc_services.Draw_PicFromWad("sb_suit");
  sb_items[5] = qc_services.Draw_PicFromWad("sb_quad");

  sb_sigil[0] = qc_services.Draw_PicFromWad("sb_sigil1");
  sb_sigil[1] = qc_services.Draw_PicFromWad("sb_sigil2");
  sb_sigil[2] = qc_services.Draw_PicFromWad("sb_sigil3");
  sb_sigil[3] = qc_services.Draw_PicFromWad("sb_sigil4");

  sb_faces[4][0] = qc_services.Draw_PicFromWad("face1");
  sb_faces[4][1] = qc_services.Draw_PicFromWad("face_p1");
  sb_faces[3][0] = qc_services.Draw_PicFromWad("face2");
  sb_faces[3][1] = qc_services.Draw_PicFromWad("face_p2");
  sb_faces[2][0] = qc_services.Draw_PicFromWad("face3");
  sb_faces[2][1] = qc_services.Draw_PicFromWad("face_p3");
  sb_faces[1][0] = qc_services.Draw_PicFromWad("face4");
  sb_faces[1][1] = qc_services.Draw_PicFromWad("face_p4");
  sb_faces[0][0] = qc_services.Draw_PicFromWad("face5");
  sb_faces[0][1] = qc_services.Draw_PicFromWad("face_p5");

  sb_face_invis = qc_services.Draw_PicFromWad("face_invis");
  sb_face_invuln = qc_services.Draw_PicFromWad("face_invul2");
  sb_face_invis_invuln = qc_services.Draw_PicFromWad("face_inv2");
  sb_face_quad = qc_services.Draw_PicFromWad("face_quad");

  Cmd_AddCommand("+showscores", Sbar_ShowScores);
  Cmd_AddCommand("-showscores", Sbar_DontShowScores);

  sb_sbar = qc_services.Draw_PicFromWad("sbar");
  sb_ibar = qc_services.Draw_PicFromWad("ibar");
  sb_scorebar = qc_services.Draw_PicFromWad("scorebar");

  //MED 01/04/97 added new hipnotic weapons
  if (com_args_state.hipnotic) {
    hsb_weapons[0][0] = qc_services.Draw_PicFromWad("inv_laser");
    hsb_weapons[0][1] = qc_services.Draw_PicFromWad("inv_mjolnir");
    hsb_weapons[0][2] = qc_services.Draw_PicFromWad("inv_gren_prox");
    hsb_weapons[0][3] = qc_services.Draw_PicFromWad("inv_prox_gren");
    hsb_weapons[0][4] = qc_services.Draw_PicFromWad("inv_prox");

    hsb_weapons[1][0] = qc_services.Draw_PicFromWad("inv2_laser");
    hsb_weapons[1][1] = qc_services.Draw_PicFromWad("inv2_mjolnir");
    hsb_weapons[1][2] = qc_services.Draw_PicFromWad("inv2_gren_prox");
    hsb_weapons[1][3] = qc_services.Draw_PicFromWad("inv2_prox_gren");
    hsb_weapons[1][4] = qc_services.Draw_PicFromWad("inv2_prox");

    for (let i = 0; i < 5; i++) {
      hsb_weapons[2 + i][0] = qc_services.Draw_PicFromWad(
        "inva" + (i + 1) + "_laser",
      );
      hsb_weapons[2 + i][1] = qc_services.Draw_PicFromWad(
        "inva" + (i + 1) + "_mjolnir",
      );
      hsb_weapons[2 + i][2] = qc_services.Draw_PicFromWad(
        "inva" + (i + 1) + "_gren_prox",
      );
      hsb_weapons[2 + i][3] = qc_services.Draw_PicFromWad(
        "inva" + (i + 1) + "_prox_gren",
      );
      hsb_weapons[2 + i][4] = qc_services.Draw_PicFromWad(
        "inva" + (i + 1) + "_prox",
      );
    }

    hsb_items[0] = qc_services.Draw_PicFromWad("sb_wsuit");
    hsb_items[1] = qc_services.Draw_PicFromWad("sb_eshld");
  }

  if (com_args_state.rogue) {
    rsb_invbar[0] = qc_services.Draw_PicFromWad("r_invbar1");
    rsb_invbar[1] = qc_services.Draw_PicFromWad("r_invbar2");

    rsb_weapons[0] = qc_services.Draw_PicFromWad("r_lava");
    rsb_weapons[1] = qc_services.Draw_PicFromWad("r_superlava");
    rsb_weapons[2] = qc_services.Draw_PicFromWad("r_gren");
    rsb_weapons[3] = qc_services.Draw_PicFromWad("r_multirock");
    rsb_weapons[4] = qc_services.Draw_PicFromWad("r_plasma");

    rsb_items[0] = qc_services.Draw_PicFromWad("r_shield1");
    rsb_items[1] = qc_services.Draw_PicFromWad("r_agrav1");

    // PGM 01/19/97 - team color border
    rsb_teambord = qc_services.Draw_PicFromWad("r_teambord");

    rsb_ammo[0] = qc_services.Draw_PicFromWad("r_ammolava");
    rsb_ammo[1] = qc_services.Draw_PicFromWad("r_ammomulti");
    rsb_ammo[2] = qc_services.Draw_PicFromWad("r_ammoplasma");
  }
}

// DRAWING ROUTINES
//
// drawing routines are relative to the status bar location

function Sbar_DrawPic(x: number, y: number, pic: ClientPic) {
  if (!pic) return;

  if (cl.gametype === GAME_DEATHMATCH) {
    qc_services.Draw_Pic(x, y + (_vid.height - SBAR_HEIGHT), pic);
  } else {
    qc_services.Draw_Pic(
      x + ((_vid.width - 320) >> 1),
      y + (_vid.height - SBAR_HEIGHT),
      pic,
    );
  }
}

// Sbar_DrawPicAlpha -- johnfitz
//
// Ported from QuakeSpasm Quake/sbar.c: the status bar backgrounds are drawn
// with scr_sbaralpha
function Sbar_DrawPicAlpha(
  x: number,
  y: number,
  pic: ClientPic,
  alpha: number,
) {
  if (alpha >= 1) {
    Sbar_DrawPic(x, y, pic);
    return;
  }

  const canvas = Draw_GetOverlayCanvas();
  if (canvas === null) return;

  // Draw_Init took this canvas's 2D context, so getContext returns it
  const ctx = canvas.getContext("2d")!;
  const oldAlpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha > 0 ? alpha : 0;
  Sbar_DrawPic(x, y, pic);
  ctx.globalAlpha = oldAlpha;
}

/** Draws one solid graphics character */
function Sbar_DrawCharacter(x: number, y: number, num: number) {
  if (cl.gametype === GAME_DEATHMATCH) {
    qc_services.Draw_Character(x + 4, y + _vid.height - SBAR_HEIGHT, num);
  } else {
    qc_services.Draw_Character(
      x + ((_vid.width - 320) >> 1) + 4,
      y + _vid.height - SBAR_HEIGHT,
      num,
    );
  }
}

function Sbar_DrawString(x: number, y: number, str: string) {
  if (cl.gametype === GAME_DEATHMATCH) {
    for (let i = 0; i < str.length; i++) {
      qc_services.Draw_Character(
        x + i * 8,
        y + _vid.height - SBAR_HEIGHT,
        str.charCodeAt(i),
      );
    }
  } else {
    for (let i = 0; i < str.length; i++) {
      qc_services.Draw_Character(
        x + ((_vid.width - 320) >> 1) + i * 8,
        y + _vid.height - SBAR_HEIGHT,
        str.charCodeAt(i),
      );
    }
  }
}

/** Draws a number with the large status bar font */
export function Sbar_DrawNum(
  x: number,
  y: number,
  num: number,
  digits: number,
  color: number,
) {
  Sbar_DrawNumWith(Sbar_DrawPic, x, y, num, digits, color);
}

/** Sbar_DrawNum through drawPic (the classic or the modern HUD's) */
function Sbar_DrawNumWith(
  drawPic: (x: number, y: number, pic: ClientPic) => void,
  x: number,
  y: number,
  num: number,
  digits: number,
  color: number,
) {
  // Sbar_itoa: integer to decimal, with a leading '-' for negatives
  const str = String(Math.trunc(num));
  const l = str.length;
  let ptr = 0;

  if (l > digits) {
    ptr += l - digits; // keep the rightmost digits
  }
  if (l < digits) {
    x += (digits - l) * 24;
  }

  while (ptr < l) {
    const c = str.charCodeAt(ptr);
    const frame = (c === 45) ? STAT_MINUS : c - 48; // '-' : '0'

    drawPic(x, y, sb_nums[color] ? sb_nums[color][frame] : null);
    x += 24;
    ptr++;
  }
}

function Sbar_DrawInventory() {
  if (com_args_state.rogue) {
    if (cl.stats[STAT_ACTIVEWEAPON] >= RIT_LAVA_NAILGUN) {
      Sbar_DrawPicAlpha(0, -24, rsb_invbar[0], scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    } else {
      Sbar_DrawPicAlpha(0, -24, rsb_invbar[1], scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    }
  } else {
    Sbar_DrawPicAlpha(0, -24, sb_ibar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
  }

  // flashon is function-scope as in sbar.c; the weapons loops set it and
  // the items loops below reset it first (sbar.c: flashon = 0 before items).
  let flashon = 0;

  // weapons
  for (let i = 0; i < 7; i++) {
    if (cl.items & (IT_SHOTGUN << i)) {
      const time = cl.item_gettime[i];
      flashon = Math.floor((cl.time - time) * 10);
      if (flashon >= 10) {
        if (cl.stats[STAT_ACTIVEWEAPON] === (IT_SHOTGUN << i)) {
          flashon = 1;
        } else {
          flashon = 0;
        }
      } else {
        flashon = (flashon % 5) + 2;
      }

      Sbar_DrawPic(i * 24, -16, sb_weapons[flashon][i]);

      if (flashon > 1) {
        sb_updates = 0; // force update to remove flash
      }
    }
  }

  // MED 01/04/97
  // hipnotic weapons
  if (com_args_state.hipnotic) {
    let grenadeflashing = 0;
    for (let i = 0; i < 4; i++) {
      if (cl.items & (1 << hipweapons[i])) {
        const time = cl.item_gettime[hipweapons[i]];
        flashon = Math.floor((cl.time - time) * 10);
        if (flashon >= 10) {
          if (cl.stats[STAT_ACTIVEWEAPON] === (1 << hipweapons[i])) {
            flashon = 1;
          } else {
            flashon = 0;
          }
        } else {
          flashon = (flashon % 5) + 2;
        }

        // check grenade launcher
        if (i === 2) {
          if (cl.items & HIT_PROXIMITY_GUN) {
            if (flashon) {
              grenadeflashing = 1;
              Sbar_DrawPic(96, -16, hsb_weapons[flashon][2]);
            }
          }
        } else if (i === 3) {
          if (cl.items & (IT_SHOTGUN << 4)) {
            if (flashon && !grenadeflashing) {
              Sbar_DrawPic(96, -16, hsb_weapons[flashon][3]);
            } else if (!grenadeflashing) {
              Sbar_DrawPic(96, -16, hsb_weapons[0][3]);
            }
          } else {
            Sbar_DrawPic(96, -16, hsb_weapons[flashon][4]);
          }
        } else {
          Sbar_DrawPic(176 + (i * 24), -16, hsb_weapons[flashon][i]);
        }

        if (flashon > 1) {
          sb_updates = 0; // force update to remove flash
        }
      }
    }
  }

  if (com_args_state.rogue) {
    // check for powered up weapon.
    if (cl.stats[STAT_ACTIVEWEAPON] >= RIT_LAVA_NAILGUN) {
      for (let i = 0; i < 5; i++) {
        if (cl.stats[STAT_ACTIVEWEAPON] === (RIT_LAVA_NAILGUN << i)) {
          Sbar_DrawPic((i + 2) * 24, -16, rsb_weapons[i]);
        }
      }
    }
  }

  // ammo counts
  for (let i = 0; i < 4; i++) {
    const num = String(cl.stats[STAT_SHELLS + i]).padStart(3, " ");
    if (num[0] !== " ") {
      Sbar_DrawCharacter((6 * i + 1) * 8 - 2, -24, 18 + num.charCodeAt(0) - 48);
    }
    if (num[1] !== " ") {
      Sbar_DrawCharacter((6 * i + 2) * 8 - 2, -24, 18 + num.charCodeAt(1) - 48);
    }
    if (num[2] !== " ") {
      Sbar_DrawCharacter((6 * i + 3) * 8 - 2, -24, 18 + num.charCodeAt(2) - 48);
    }
  }

  // As in sbar.c, items never flash: flashon is reset here, so the flash
  // test below is always false and new items are drawn at once.
  flashon = 0;
  // items
  for (let i = 0; i < 6; i++) {
    if (cl.items & (1 << (17 + i))) {
      const time = cl.item_gettime[17 + i];
      if (time !== 0 && time > cl.time - 2 && flashon) {
        // flash frame
        sb_updates = 0;
      } else {
        //MED 01/04/97 changed keys
        if (!com_args_state.hipnotic || (i > 1)) {
          Sbar_DrawPic(192 + i * 16, -16, sb_items[i]);
        }
      }

      if (time !== 0 && time > cl.time - 2) {
        sb_updates = 0;
      }
    }
  }

  //MED 01/04/97 added hipnotic items
  // hipnotic items
  if (com_args_state.hipnotic) {
    for (let i = 0; i < 2; i++) {
      if (cl.items & (1 << (24 + i))) {
        const time = cl.item_gettime[24 + i];
        if (time !== 0 && time > cl.time - 2 && flashon) {
          // flash frame
          sb_updates = 0;
        } else {
          Sbar_DrawPic(288 + i * 16, -16, hsb_items[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sb_updates = 0;
        }
      }
    }
  }

  if (com_args_state.rogue) {
    // new rogue items
    for (let i = 0; i < 2; i++) {
      if (cl.items & (1 << (29 + i))) {
        const time = cl.item_gettime[29 + i];
        if (time !== 0 && time > cl.time - 2 && flashon) {
          // flash frame
          sb_updates = 0;
        } else {
          Sbar_DrawPic(288 + i * 16, -16, rsb_items[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sb_updates = 0;
        }
      }
    }
  } else {
    // sigils
    for (let i = 0; i < 4; i++) {
      if (cl.items & (1 << (28 + i))) {
        const time = cl.item_gettime[28 + i];
        if (time !== 0 && time > cl.time - 2 && flashon) {
          // flash frame
          sb_updates = 0;
        } else {
          Sbar_DrawPic(320 - 32 + i * 8, -16, sb_sigil[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sb_updates = 0;
        }
      }
    }
  }
}

function Sbar_DrawFrags() {
  if (cl.scores == null) return;

  Sbar_SortFrags();

  // draw the text
  const l = scoreboardlines <= 4 ? scoreboardlines : 4;

  let x = 23;
  let xofs;
  if (cl.gametype === GAME_DEATHMATCH) {
    xofs = 0;
  } else {
    xofs = (_vid.width - 320) >> 1;
  }
  const y = _vid.height - SBAR_HEIGHT - 23;

  for (let i = 0; i < l; i++) {
    const k = fragsort[i];
    const s = cl.scores[k];
    if (s == null || s.name == null || s.name.length === 0) {
      continue;
    }

    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = Sbar_ColorForMap(top);
    bottom = Sbar_ColorForMap(bottom);

    qc_services.Draw_Fill(xofs + x * 8 + 10, y, 28, 4, top);
    qc_services.Draw_Fill(xofs + x * 8 + 10, y + 4, 28, 3, bottom);

    // draw number
    const f = s.frags;
    const num = String(f).padStart(3, " ");

    Sbar_DrawCharacter((x + 1) * 8, -24, num.charCodeAt(0));
    Sbar_DrawCharacter((x + 2) * 8, -24, num.charCodeAt(1));
    Sbar_DrawCharacter((x + 3) * 8, -24, num.charCodeAt(2));

    if (k === cl.viewentity - 1) {
      Sbar_DrawCharacter(x * 8 + 2, -24, 16);
      Sbar_DrawCharacter((x + 4) * 8 - 4, -24, 17);
    }

    x += 4;
  }
}

function Sbar_SortFrags() {
  // sort by frags
  scoreboardlines = 0;
  const maxclients = cl.maxclients || 16;

  for (let i = 0; i < maxclients; i++) {
    if (
      cl.scores && cl.scores[i] && cl.scores[i].name &&
      cl.scores[i].name.length > 0
    ) {
      fragsort[scoreboardlines] = i;
      scoreboardlines++;
    }
  }

  // bubble sort by frags (descending)
  for (let i = 0; i < scoreboardlines; i++) {
    for (let j = 0; j < scoreboardlines - 1 - i; j++) {
      // scoreboardlines is 0 unless the loop above found cl.scores
      if (cl.scores![fragsort[j]].frags < cl.scores![fragsort[j + 1]].frags) {
        const k = fragsort[j];
        fragsort[j] = fragsort[j + 1];
        fragsort[j + 1] = k;
      }
    }
  }
}

function Sbar_ColorForMap(m: number) {
  return m < 128 ? m + 8 : m + 8;
}

// Sbar_DrawScrollString -- johnfitz
//
// scroll the string inside a glscissor region
function Sbar_DrawScrollString(
  x: number,
  y: number,
  width: number,
  str: string,
) {
  // Sbar_DrawString centres the 320-wide bar outside deathmatch; clip the same way
  const xofs = cl.gametype === GAME_DEATHMATCH ? 0 : (_vid.width - 320) >> 1;
  Draw_SetClipRect(x + xofs, 0, width, _vid.height);

  const len = str.length * 8 + 40;
  const ofs = Math.floor(host_timing.realtime * 30) % len;
  Sbar_DrawString(x - ofs, y, str);
  // Ironwail draws three '/' with Sbar_DrawCharacter, which has no +4 there;
  // the port's keeps id's +4, so draw them as a string to line up
  Sbar_DrawString(x - ofs + len - 32, y, "///");
  Sbar_DrawString(x - ofs + len, y, str);

  Draw_ResetClipping();
}

/**
 * Mirrors Ironwail Mod_SanitizeMapDescription (gl_model.c): removes colors,
 * replaces newlines (and a literal backslash-n) with spaces, collapses runs of
 * spaces and trims both ends.
 */
function Sbar_SanitizeMapDescription(src: string) {
  let dst = "";
  for (let i = 0; i < src.length; i++) {
    let c = src.charCodeAt(i) & 0x7f; // remove color
    if (c === 10 || c === 13) { // replace newlines with spaces
      c = 32;
    } else if (c === 92 && src.charCodeAt(i + 1) === 110) { // replace '\\' followed by 'n' with space
      c = 32;
      i++;
    }

    // remove leading spaces, replace consecutive spaces with single one
    if (c !== 32 || (dst.length > 0 && dst.charCodeAt(dst.length - 1) !== c)) {
      dst += String.fromCharCode(c);
    }
  }

  // remove trailing space, if any
  if (dst.length > 0 && dst.charCodeAt(dst.length - 1) === 32) {
    dst = dst.substring(0, dst.length - 1);
  }

  return dst;
}

// Sbar_SoloScoreboard strings, rebuilt only when what they show changes
// (Golden Rule #4: the scoreboard is drawn every frame while it is up)
let solo_monsters = -1;
let solo_totalmonsters = -1;
let solo_kills = "";
let solo_secrets = -1;
let solo_totalsecrets = -1;
let solo_secretsstr = "";
let solo_skill = -1;
let solo_skillstr = "";
let solo_levelname: string | null = null;
let solo_worldmodel: model_t | null = null;
let solo_title = "";

// Sbar_SoloScoreboard -- johnfitz -- new layout
//
// Deviation: id's layout (Monsters, Secrets, Time and the level name) is
// replaced by Ironwail's: kills and secrets either side, the skill between
// them, and "level name (mapname)" above, scrolling when wider than the bar.
// The Time field is gone, as in QuakeSpasm and Ironwail; scr_clock shows it.
export function Sbar_SoloScoreboard() {
  if (
    cl.stats[STAT_MONSTERS] !== solo_monsters ||
    cl.stats[STAT_TOTALMONSTERS] !== solo_totalmonsters
  ) {
    solo_monsters = cl.stats[STAT_MONSTERS];
    solo_totalmonsters = cl.stats[STAT_TOTALMONSTERS];
    solo_kills = "Kills: " + solo_monsters + "/" + solo_totalmonsters;
  }

  const left = 8 + solo_kills.length * 8;
  Sbar_DrawString(8, 12, solo_kills);

  if (
    cl.stats[STAT_SECRETS] !== solo_secrets ||
    cl.stats[STAT_TOTALSECRETS] !== solo_totalsecrets
  ) {
    solo_secrets = cl.stats[STAT_SECRETS];
    solo_totalsecrets = cl.stats[STAT_TOTALSECRETS];
    solo_secretsstr = "Secrets: " + solo_secrets + "/" + solo_totalsecrets;
  }

  const right = 312 - solo_secretsstr.length * 8;
  Sbar_DrawString(right, 12, solo_secretsstr);

  // QuakeSpasm customization:
  const sk = Math.trunc(skill.value + 0.5);
  if (sk !== solo_skill) {
    solo_skill = sk;
    solo_skillstr = "skill " + sk;
  }

  Sbar_DrawString(
    ((left + right) >> 1) - solo_skillstr.length * 4,
    12,
    solo_skillstr,
  );

  // cl.mapname (Ironwail CL_ParseServerInfo) isn't kept by the port's client
  // state; derive it from the world model's name the same way
  const worldmodel = cl.worldmodel;
  if (cl.levelname !== solo_levelname || worldmodel !== solo_worldmodel) {
    solo_levelname = cl.levelname;
    solo_worldmodel = worldmodel;
    const mapname = worldmodel !== null ?
      COM_StripExtension(COM_SkipPath(worldmodel.name)) :
      "";
    if (solo_levelname.length > 0) {
      solo_title = Sbar_SanitizeMapDescription(solo_levelname) + " (" +
        mapname + ")";
    } else {
      solo_title = mapname;
    }
  }

  const len = solo_title.length;
  if (len > 40) {
    Sbar_DrawScrollString(0, 4, 320, solo_title);
  } else {
    Sbar_DrawString(160 - len * 4, 4, solo_title);
  }
}

function Sbar_DrawScoreboard() {
  Sbar_SoloScoreboard();
  if (cl.gametype === GAME_DEATHMATCH) {
    Sbar_DeathmatchOverlay();
  }
}

/** Returns the health face to display */
function Sbar_DrawFace() {
  let f;

  // PGM 01/19/97 - team color drawing
  // PGM 03/02/97 - fixed so color swatch only appears in CTF modes
  if (
    com_args_state.rogue &&
    (cl.maxclients !== 1) &&
    (teamplay.value > 3) &&
    (teamplay.value < 7)
  ) {
    // sbar.c reads cl.scores unchecked: CL_ParseServerInfo allocates it
    const s = cl.scores![cl.viewentity - 1];
    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = Sbar_ColorForMap(top);
    bottom = Sbar_ColorForMap(bottom);

    let xofs;
    if (cl.gametype === GAME_DEATHMATCH) {
      xofs = 113;
    } else {
      xofs = ((_vid.width - 320) >> 1) + 113;
    }

    Sbar_DrawPic(112, 0, rsb_teambord);
    qc_services.Draw_Fill(xofs, _vid.height - SBAR_HEIGHT + 3, 22, 9, top);
    qc_services.Draw_Fill(xofs, _vid.height - SBAR_HEIGHT + 12, 22, 9, bottom);

    // draw number
    f = s.frags;
    const num = String(f).padStart(3, " ");

    if (top === 8) {
      if (num[0] !== " ") {
        Sbar_DrawCharacter(109, 3, 18 + num.charCodeAt(0) - 48);
      }
      if (num[1] !== " ") {
        Sbar_DrawCharacter(116, 3, 18 + num.charCodeAt(1) - 48);
      }
      if (num[2] !== " ") {
        Sbar_DrawCharacter(123, 3, 18 + num.charCodeAt(2) - 48);
      }
    } else {
      Sbar_DrawCharacter(109, 3, num.charCodeAt(0));
      Sbar_DrawCharacter(116, 3, num.charCodeAt(1));
      Sbar_DrawCharacter(123, 3, num.charCodeAt(2));
    }

    return;
  }
  // PGM 01/19/97 - team color drawing

  Sbar_DrawPic(112, 0, Sbar_FacePic());
}

/** Ironwail Sbar_FacePic: the face for the current items and health */
function Sbar_FacePic() {
  if (
    (cl.items & (IT_INVISIBILITY | IT_INVULNERABILITY)) ===
      (IT_INVISIBILITY | IT_INVULNERABILITY)
  ) {
    return sb_face_invis_invuln;
  }
  if (cl.items & IT_QUAD) return sb_face_quad;
  if (cl.items & IT_INVISIBILITY) return sb_face_invis;
  if (cl.items & IT_INVULNERABILITY) return sb_face_invuln;

  const health = cl.stats[STAT_HEALTH];
  let f = health >= 100 ? 4 : Math.floor(health / 20);
  if (f < 0) f = 0;
  if (f > 4) f = 4;

  // pain animation
  let anim = 0;
  if (cl.time <= cl.faceanimtime) {
    anim = 1;
    sb_updates = 0; // make sure the anim gets drawn over
  }
  return sb_faces[f][anim];
}

/** Ironwail Sbar_ArmorPic: the armour icon, the disc when invulnerable */
function Sbar_ArmorPic() {
  if ((cl.items & IT_INVULNERABILITY) !== 0) return sb_disc;
  if (com_args_state.rogue) {
    if ((cl.items & RIT_ARMOR3) !== 0) return sb_armor[2];
    if ((cl.items & RIT_ARMOR2) !== 0) return sb_armor[1];
    if ((cl.items & RIT_ARMOR1) !== 0) return sb_armor[0];
  } else {
    if ((cl.items & IT_ARMOR3) !== 0) return sb_armor[2];
    if ((cl.items & IT_ARMOR2) !== 0) return sb_armor[1];
    if ((cl.items & IT_ARMOR1) !== 0) return sb_armor[0];
  }
  return null;
}

/** Ironwail Sbar_AmmoPic: the icon of the current ammo type */
function Sbar_AmmoPic() {
  if (com_args_state.rogue) {
    if ((cl.items & RIT_SHELLS) !== 0) return sb_ammo[0];
    if ((cl.items & RIT_NAILS) !== 0) return sb_ammo[1];
    if ((cl.items & RIT_ROCKETS) !== 0) return sb_ammo[2];
    if ((cl.items & RIT_CELLS) !== 0) return sb_ammo[3];
    if ((cl.items & RIT_LAVA_NAILS) !== 0) return rsb_ammo[0];
    if ((cl.items & RIT_PLASMA_AMMO) !== 0) return rsb_ammo[1];
    if ((cl.items & RIT_MULTI_ROCKETS) !== 0) return rsb_ammo[2];
  } else {
    if ((cl.items & IT_SHELLS) !== 0) return sb_ammo[0];
    if ((cl.items & IT_NAILS) !== 0) return sb_ammo[1];
    if ((cl.items & IT_ROCKETS) !== 0) return sb_ammo[2];
    if ((cl.items & IT_CELLS) !== 0) return sb_ammo[3];
  }
  return null;
}

/** Ironwail Sbar_InventoryBarPic */
function Sbar_InventoryBarPic() {
  if (com_args_state.rogue) {
    return rsb_invbar[cl.stats[STAT_ACTIVEWEAPON] < RIT_LAVA_NAILGUN ? 1 : 0];
  }
  return sb_ibar;
}

// Ironwail's modern HUD (hudstyle 1 and 2), from Ironwail Quake/sbar.c:
// Sbar_Draw's modern branch, Sbar_DrawInventory2, Sbar_DrawFrags2 and
// Sbar_DrawSigils. It is laid out on the whole screen (CANVAS_SBAR2), so the
// Sbar2_ helpers take canvas coordinates, with Ironwail's +24 on pics and
// characters (its Sbar_DrawPic). The scoreboard and the sigils stay on the
// classic status bar canvas.
const SBAR2_MARGIN_X = 16;
const SBAR2_MARGIN_Y = 10;

/**
 * Ironwail CANVAS_SBAR2: CLAMP (1, scr_sbarscale, min (w / 400, h / 225)),
 * in physical pixels per canvas pixel. Deviation: scr_sbarscale 0 (Icaro's
 * automatic default) takes the UI scale, autoScale.
 */
export function Sbar2_CanvasScale(
  sbarscale: number,
  width: number,
  height: number,
  autoScale: number,
) {
  const max = Math.min(width / 400, height / 225);
  const s = sbarscale > 0 ? sbarscale : autoScale;
  if (s < 1) return 1;
  return s > max ? max : s;
}

function Sbar2_SetCanvas() {
  const dpr = VID_GetPixelRatio();
  Draw_SetCanvasScale(
    Sbar2_CanvasScale(
      scr_sbarscale.value,
      Math.floor(vid.width * dpr),
      Math.floor(vid.height * dpr),
      Draw_GetCanvasScale(0),
    ),
  );
}

function Sbar2_DrawPic(x: number, y: number, pic: ClientPic) {
  if (pic == null) return;
  qc_services.Draw_Pic(x, y + 24, pic);
}

function Sbar2_DrawCharacter(x: number, y: number, num: number) {
  qc_services.Draw_Character(x, y + 24, num);
}

function Sbar2_DrawString(x: number, y: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    Sbar2_DrawCharacter(x + i * 8, y, str.charCodeAt(i));
  }
}

/** Ironwail Sbar_DrawSmallNum: "%3i" of CLAMP (0, num, 999), small digits */
function Sbar2_DrawSmallNum(x: number, y: number, num: number) {
  const n = num > 0 ? (num < 999 ? Math.trunc(num) : 999) : 0;
  if (n >= 100) Sbar2_DrawCharacter(x, y, 18 + Math.trunc(n / 100));
  if (n >= 10) Sbar2_DrawCharacter(x + 8, y, 18 + Math.trunc(n / 10) % 10);
  Sbar2_DrawCharacter(x + 16, y, 18 + n % 10);
}

/**
 * Ironwail Draw_SubPic: the part of pic at (s, t), sw by th in texture
 * coordinates, drawn into w by h at (x, y), with alpha.
 */
function Sbar2_DrawSubPic(
  x: number,
  y: number,
  w: number,
  h: number,
  pic: ClientPic,
  s: number,
  t: number,
  sw: number,
  th: number,
  alpha: number,
) {
  if (pic == null || pic.canvas == null) return;
  const canvas = Draw_GetOverlayCanvas();
  if (canvas === null) return;
  // Draw_Init took this canvas's 2D context, so getContext returns it
  const ctx = canvas.getContext("2d")!;
  const oldAlpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha > 0 ? (alpha < 1 ? alpha : 1) : 0;
  ctx.drawImage(
    pic.canvas,
    s * pic.width,
    t * pic.height,
    sw * pic.width,
    th * pic.height,
    x,
    y,
    w,
    h,
  );
  ctx.globalAlpha = oldAlpha;
}

/** Ironwail's weapon flash frame: 0 owned, 1 active, 2-6 just picked up */
function Sbar2_FlashFrame(time: number, active: boolean) {
  const flashon = Math.floor((cl.time - time) * 10);
  if (flashon >= 10) return active ? 1 : 0;
  return (flashon % 5) + 2;
}

/** Ironwail Sbar_DrawInventory2 */
function Sbar2_DrawInventory(style: number) {
  const right = _vid.width;
  const bottom = _vid.height;
  const full = scr_viewsize.value < 110;

  // weapons
  if (full) {
    const ROW_HEIGHT = 16;
    const x = right + 1;
    let y = Math.floor((bottom - 148) * 0.5 + ROW_HEIGHT * 7 * 0.5 + 0.5);
    if (com_args_state.hipnotic) y += 12; // move down a bit to accomodate the extra weapons

    for (let i = 0; i < 7; i++) {
      if ((cl.items & (IT_SHOTGUN << i)) === 0) continue;
      let active = cl.stats[STAT_ACTIVEWEAPON] === (IT_SHOTGUN << i);
      const flashon = Sbar2_FlashFrame(cl.item_gettime[i], active);
      let pic;
      if (
        com_args_state.rogue && i >= 2 &&
        cl.stats[STAT_ACTIVEWEAPON] === (RIT_LAVA_NAILGUN << (i - 2))
      ) {
        pic = rsb_weapons[i - 2]; // powered up weapon
        active = true;
      } else {
        pic = sb_weapons[flashon][i];
      }
      Sbar2_DrawPic(x - (active ? 24 : 18), y - ROW_HEIGHT * i, pic);
      if (flashon > 1) sb_updates = 0; // force update to remove flash
    }

    if (com_args_state.hipnotic) {
      let grenadeflashing = false;
      for (let i = 0; i < 4; i++) {
        if ((cl.items & (1 << hipweapons[i])) === 0) continue;
        const active = cl.stats[STAT_ACTIVEWEAPON] === (1 << hipweapons[i]);
        const flashon = Sbar2_FlashFrame(
          cl.item_gettime[hipweapons[i]],
          active,
        );
        const wx = x - (active ? 24 : 18);
        if (i === 2) {
          // check grenade launcher
          if ((cl.items & HIT_PROXIMITY_GUN) !== 0 && flashon !== 0) {
            grenadeflashing = true;
            Sbar2_DrawPic(wx, y - ROW_HEIGHT * 4, hsb_weapons[flashon][2]);
          }
        } else if (i === 3) {
          if ((cl.items & (IT_SHOTGUN << 4)) !== 0) {
            if (!grenadeflashing) {
              Sbar2_DrawPic(
                wx,
                y - ROW_HEIGHT * 4,
                hsb_weapons[flashon !== 0 ? flashon : 0][3],
              );
            }
          } else {
            Sbar2_DrawPic(wx, y - ROW_HEIGHT * 4, hsb_weapons[flashon][4]);
          }
        } else {
          Sbar2_DrawPic(wx, y - ROW_HEIGHT * (i + 7), hsb_weapons[flashon][i]);
        }
        if (flashon > 1) sb_updates = 0; // force update to remove flash
      }
    }
  }

  // ammo counts
  if (full) {
    const pic = Sbar_InventoryBarPic();
    if (style === HUD_MODERN_SIDEAMMO) {
      // right side, 2x2
      const ITEM_WIDTH = 52;
      const x = right - SBAR2_MARGIN_X - ITEM_WIDTH * 2;
      const y = bottom - SBAR2_MARGIN_Y - 60;
      for (let i = 0; i < 2; i++) {
        Sbar2_DrawSubPic(
          x,
          y + 24 - 10 * i,
          ITEM_WIDTH * 2,
          10,
          pic,
          i * (2 * 48 / 320),
          0,
          2 * 48 / 320,
          10 / 24,
          scr_sbaralpha.value,
        );
      }
      for (let i = 0; i < 4; i++) {
        Sbar2_DrawSmallNum(
          x + 11 + ITEM_WIDTH * (i & 1),
          y - 10 * (i >> 1),
          cl.stats[STAT_SHELLS + i],
        );
      }
    } else {
      // bottom center, 4x1
      const x = Math.floor(right * 0.5 + 0.5) - 96;
      const y = bottom - 9;
      Sbar2_DrawSubPic(
        x,
        y,
        192,
        10,
        pic,
        0,
        0,
        192 / 320,
        10 / 24,
        scr_sbaralpha.value,
      );
      for (let i = 0; i < 4; i++) {
        Sbar2_DrawSmallNum(x + 10 + 48 * i, y - 24, cl.stats[STAT_SHELLS + i]);
      }
    }
  }

  // items
  let x;
  let y;
  if (full && style === HUD_MODERN_SIDEAMMO) {
    x = right - SBAR2_MARGIN_X - 16;
    y = bottom - SBAR2_MARGIN_Y - 68 - 20;
  } else {
    x = right - SBAR2_MARGIN_X - 20;
    y = bottom - SBAR2_MARGIN_Y - 68;
  }

  // hipnotic keys
  if (com_args_state.hipnotic) {
    for (let i = 0; i < 2; i++) {
      if ((cl.items & (IT_KEY1 << i)) !== 0 && sb_items[i] !== null) {
        Sbar2_DrawPic(x, y + 6, sb_items[i]);
        y -= sb_items[i]!.height; // checked !== null above
      }
    }
  }

  for (let i = 0; i < 6; i++) {
    if (i === 2) {
      if (!full) break; // just the keys in the mini HUD
      x = SBAR2_MARGIN_X + 4;
      y = bottom - SBAR2_MARGIN_Y - 66;
      if (
        (cl.items & IT_INVULNERABILITY) !== 0 || cl.stats[STAT_ARMOR] > 0
      ) {
        y -= 24; // armor row is visible, move starting position above it
      }
    }
    if ((cl.items & (1 << (17 + i))) !== 0) {
      const time = cl.item_gettime[17 + i];
      //MED 01/04/97 changed keys
      if (!com_args_state.hipnotic || i > 1) {
        Sbar2_DrawPic(x, y, sb_items[i]);
        y -= 16;
      }
      if (time !== 0 && time > cl.time - 2) sb_updates = 0;
    }
  }

  if (full) {
    if (com_args_state.hipnotic) {
      for (let i = 0; i < 2; i++) {
        if ((cl.items & (1 << (24 + i))) !== 0) {
          const time = cl.item_gettime[24 + i];
          Sbar2_DrawPic(x, y, hsb_items[i]);
          y -= 16;
          if (time !== 0 && time > cl.time - 2) sb_updates = 0;
        }
      }
    }
    if (com_args_state.rogue) {
      for (let i = 0; i < 2; i++) {
        if ((cl.items & (1 << (29 + i))) !== 0) {
          const time = cl.item_gettime[29 + i];
          Sbar2_DrawPic(x, y, rsb_items[i]);
          y -= 16;
          if (time !== 0 && time > cl.time - 2) sb_updates = 0;
        }
      }
    }
  }
}

/** Ironwail Sbar_DrawFrags2: the frag list down the left side */
function Sbar2_DrawFrags() {
  if (cl.scores == null) return;
  Sbar_SortFrags();

  const x = 0;
  let y = Math.floor(_vid.height * 0.25);
  y -= (scoreboardlines >> 2) << 3;
  if (y < 40) y = 40;

  for (let i = 0; i < scoreboardlines; i++, y += 8) {
    const s = cl.scores[fragsort[i]];
    if (s == null || s.name == null || s.name.length === 0) continue;

    qc_services.Draw_Fill(
      x + 6,
      y + 1,
      28,
      4,
      Sbar_ColorForMap(s.colors & 0xf0),
    );
    qc_services.Draw_Fill(
      x + 6,
      y + 5,
      28,
      3,
      Sbar_ColorForMap((s.colors & 15) << 4),
    );

    // "%3i"
    const f = Math.trunc(s.frags);
    const neg = f < 0;
    const a = neg ? -f : f;
    for (let d = 0, v = a; d < 3; d++) {
      const cx = x + 24 - d * 8;
      if (d === 0 || v > 0) {
        Sbar2_DrawCharacter(cx, y - 24, 48 + v % 10);
        v = Math.trunc(v / 10);
      } else if (neg) {
        Sbar2_DrawCharacter(cx, y - 24, 45); // '-'
        break;
      }
    }

    // brackets
    if (fragsort[i] === cl.viewentity - 1) {
      Sbar2_DrawCharacter(x + 2, y - 24, 16);
      Sbar2_DrawCharacter(x + 28, y - 24, 17);
    }

    // name
    if (scr_viewsize.value < 110) Sbar2_DrawString(x + 40, y - 24, s.name);
  }
}

/**
 * Ironwail Sbar_DrawSigils: the runes flash in for three seconds after one is
 * picked up, and show with the scoreboard. Deviation: Icaro's client has no
 * cl.spawntime, so a level start doesn't show them as Ironwail's does.
 */
function Sbar_DrawSigils(style: number) {
  if (com_args_state.rogue || (cl.items & (15 << 28)) === 0) return;
  if (cl.stats[STAT_HEALTH] <= 0) return;

  let t = 0;
  for (let i = 0; i < 4; i++) {
    if ((cl.items & (1 << (28 + i))) !== 0) {
      const gettime = cl.item_gettime[28 + i];
      if (gettime > t) t = gettime;
    }
  }
  if (!sb_showscores && (cl.time - t > 3 || scr_viewsize.value >= 120)) {
    return;
  }

  const x = 160 - 32 / 2;
  let y;
  if (sb_showscores) y = -20;
  else if (style === HUD_MODERN_CENTERAMMO) y = -8;
  else y = -4;
  Sbar2_DrawSubPic(
    x + ((_vid.width - 320) >> 1),
    y + _vid.height - SBAR_HEIGHT,
    32,
    16,
    sb_ibar,
    1 - 32 / 320,
    8 / 24,
    32 / 320,
    16 / 24,
    1,
  );

  for (let i = 0; i < 4; i++) {
    if ((cl.items & (1 << (28 + i))) === 0) continue;
    let a = cl.time - cl.item_gettime[28 + i];
    if (a < 0) a = 0;
    if (a >= 1) {
      a = 1;
    } else {
      a = 1 - Math.floor(Math.abs((a * 5) % 2 - 1) * 3 + 0.5) / 3;
    }
    Sbar2_DrawPicAlpha(x + i * 8, y, sb_sigil[i], a);
  }
}

/** Sbar_DrawPicAlpha on the classic canvas, centred whatever the game type */
function Sbar2_DrawPicAlpha(
  x: number,
  y: number,
  pic: ClientPic,
  alpha: number,
) {
  if (pic == null) return;
  const canvas = Draw_GetOverlayCanvas();
  if (canvas === null) return;
  // Draw_Init took this canvas's 2D context, so getContext returns it
  const ctx = canvas.getContext("2d")!;
  const oldAlpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha > 0 ? alpha : 0;
  qc_services.Draw_Pic(
    x + ((_vid.width - 320) >> 1),
    y + _vid.height - SBAR_HEIGHT,
    pic,
  );
  ctx.globalAlpha = oldAlpha;
}

// Icaro: the screen area the HUD covers, for the touch controls to keep clear
// of (no reference). The rectangles are in CSS pixels from the top left of the
// game canvas, so a caller needn't know which canvas scale each style uses.
const SBAR_FOOTPRINT_MAX = 4;
const sbar_footprint: { x: number; y: number; w: number; h: number }[] = [];
for (let i = 0; i < SBAR_FOOTPRINT_MAX; i++) {
  sbar_footprint.push({ x: 0, y: 0, w: 0, h: 0 });
}

function Sbar_FootprintRect(
  n: number,
  k: number,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const r = sbar_footprint[n];
  r.x = x * k;
  r.y = y * k;
  r.w = w * k;
  r.h = h * k;
  return n + 1;
}

/**
 * The HUD's current footprint: a reused array (don't keep or change it) of
 * four { x, y, w, h } rectangles in CSS pixels from the canvas's top left;
 * the unused ones are 0 by 0. All are unused at viewsize 120 and in the
 * intermission. The classic bar is one
 * 320-wide rectangle sb_lines tall (24 while the scoreboard shows); the
 * modern HUD's are its bottom corners, the hudstyle 1 ammo strip and the
 * weapon column. Items stacked above the corners aren't included.
 */
export function Sbar_GetFootprint() {
  // a client program's HUD (CSQC) draws where it likes: no status bar here
  if (CL_HasCSQCHud()) return Sbar_FootprintEnd(0);

  let n = 0;
  const dpr = VID_GetPixelRatio();
  const physW = Math.floor(vid.width * dpr);
  const physH = Math.floor(vid.height * dpr);
  const style = SCR_HudStyle();
  const modern = style === HUD_MODERN_CENTERAMMO ||
    style === HUD_MODERN_SIDEAMMO;
  const scores = sb_showscores || cl.stats[STAT_HEALTH] <= 0;

  if (
    cl.intermission || scr_viewsize.value >= 120 ||
    (!modern && sbar_state.sb_lines === 0)
  ) {
    return Sbar_FootprintEnd(0);
  }

  if (!modern || scores) {
    // the classic canvas (CANVAS_SBAR)
    const scale = Draw_GetCanvasScale(scr_sbarscale.value);
    const w = Math.ceil(physW / scale);
    const h = Math.ceil(physH / scale);
    const lines = modern || sb_showscores ? SBAR_HEIGHT : sbar_state.sb_lines;
    const x = cl.gametype === GAME_DEATHMATCH ? 0 : (w - 320) >> 1;
    n = Sbar_FootprintRect(n, scale / dpr, x, h - lines, 320, lines);
  } else {
    // CANVAS_SBAR2, as Sbar2_Draw lays it out
    const scale = Sbar2_CanvasScale(
      scr_sbarscale.value,
      physW,
      physH,
      Draw_GetCanvasScale(0),
    );
    const k = scale / dpr;
    const right = Math.ceil(physW / scale);
    const bottom = Math.ceil(physH / scale);
    const full = scr_viewsize.value < 110;
    // face, health and armour; the ammo count and icon (the side ammo grid
    // sits in the same 48 rows)
    const top = bottom - SBAR2_MARGIN_Y - 48;
    n = Sbar_FootprintRect(n, k, SBAR2_MARGIN_X, top, 104, 48);
    n = Sbar_FootprintRect(n, k, right - SBAR2_MARGIN_X - 128, top, 128, 48);
    if (full) {
      if (style === HUD_MODERN_CENTERAMMO) {
        const x = Math.floor(right * 0.5 + 0.5) - 96;
        n = Sbar_FootprintRect(n, k, x, bottom - 9, 192, 9);
      }
      let y = Math.floor((bottom - 148) * 0.5 + 16 * 7 * 0.5 + 0.5);
      if (com_args_state.hipnotic) y += 12;
      const rows = com_args_state.hipnotic ? 11 : 7;
      // Sbar2_DrawPic's +24: row i is drawn at y - 16 * i + 24
      const y0 = y + 24 - 16 * (rows - 1);
      n = Sbar_FootprintRect(n, k, right - 24, y0, 24, 16 * rows);
    }
  }
  return Sbar_FootprintEnd(n);
}

function Sbar_FootprintEnd(n: number) {
  for (let i = n; i < SBAR_FOOTPRINT_MAX; i++) {
    const r = sbar_footprint[i];
    r.x = 0;
    r.y = 0;
    r.w = 0;
    r.h = 0;
  }
  return sbar_footprint;
}

/** Ironwail Sbar_Draw, modern branch: hudstyle 1 and 2 */
function Sbar2_Draw(style: number) {
  if (sb_showscores || cl.stats[STAT_HEALTH] <= 0) {
    Sbar_DrawPicAlpha(0, 0, sb_scorebar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    Sbar_DrawScoreboard();
    sb_updates = 0;
  } else if (scr_viewsize.value < 120) {
    Sbar2_SetCanvas();

    const invuln = (cl.items & IT_INVULNERABILITY) !== 0;
    const armor = invuln ? 666 : cl.stats[STAT_ARMOR];
    const health = cl.stats[STAT_HEALTH];

    let x = SBAR2_MARGIN_X;
    const y = _vid.height - SBAR2_MARGIN_Y - 48;
    Sbar2_DrawPic(x, y, Sbar_FacePic());
    Sbar_DrawNumWith(Sbar2_DrawPic, x + 32, y, health, 3, health <= 25 ? 1 : 0);

    if (armor > 0) {
      Sbar_DrawNumWith(
        Sbar2_DrawPic,
        x + 32,
        y - 24,
        armor,
        3,
        invuln || armor <= 25 ? 1 : 0,
      );
      Sbar2_DrawPic(x, y - 24, Sbar_ArmorPic());
    }

    x = _vid.width - SBAR2_MARGIN_X - 24;
    const pic = Sbar_AmmoPic();
    if (pic !== null) {
      Sbar2_DrawPic(x, y, pic);
      x -= 32;
    }
    const ammo = cl.stats[STAT_AMMO];
    Sbar_DrawNumWith(Sbar2_DrawPic, x - 48, y, ammo, 3, ammo <= 10 ? 1 : 0);

    Sbar2_DrawInventory(style);
    if (cl.maxclients !== 1) Sbar2_DrawFrags();
    Draw_SetCanvasScale(scr_sbarscale.value); // back to CANVAS_SBAR
  }

  Sbar_DrawSigils(style);
}

export function Sbar_Draw() {
  // Force redraw every frame — canvas overlay is cleared each frame
  sb_updates = 0;

  // Ironwail: a client program's CSQC_DrawHud replaces all of this, drawn on
  // this canvas; at a cutscene too, being before the intermission test
  if (CL_CanDrawCSQCHud()) {
    const hasScores = CL_DrawCSQCHud(
      sb_showscores,
      key_state.key_dest === key_menu,
    );
    if (
      hasScores === false && cl.gametype === GAME_DEATHMATCH &&
      (sb_showscores || cl.stats[STAT_HEALTH] <= 0)
    ) {
      Sbar_DeathmatchOverlay();
    }
    return;
  }

  // Deviation (FitzQuake/Ironwail): id's C has no such check. Intermission
  // 3 (svc_cutscene) reaches Sbar_Draw through SCR_UpdateScreen's else
  // branch and drew the status bar over the cutscene.
  if (cl.intermission) {
    return; //johnfitz -- never draw sbar during intermission
  }

  // Ironwail: hudstyle 1 and 2 draw the modern HUD instead of the bar
  const style = SCR_HudStyle();
  if (style === HUD_MODERN_CENTERAMMO || style === HUD_MODERN_SIDEAMMO) {
    Sbar2_Draw(style);
    if (cl.gametype === GAME_DEATHMATCH) Sbar_DrawPing();
    return;
  }

  if (sbar_state.sb_lines > 24) {
    Sbar_DrawInventory();
    if (cl.maxclients !== 1) {
      Sbar_DrawFrags();
    }
  }

  if (sb_showscores || cl.stats[STAT_HEALTH] <= 0) {
    Sbar_DrawPicAlpha(0, 0, sb_scorebar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    Sbar_DrawScoreboard();
    sb_updates = 0;
  } else if (sbar_state.sb_lines > 0) {
    Sbar_DrawPicAlpha(0, 0, sb_sbar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha

    // keys (hipnotic only)
    //MED 01/04/97 moved keys here so they would not be overwritten
    if (com_args_state.hipnotic) {
      if (cl.items & IT_KEY1) {
        Sbar_DrawPic(209, 3, sb_items[0]);
      }
      if (cl.items & IT_KEY2) {
        Sbar_DrawPic(209, 12, sb_items[1]);
      }
    }

    // armor
    if ((cl.items & IT_INVULNERABILITY) !== 0) {
      Sbar_DrawNum(24, 0, 666, 3, 1);
      Sbar_DrawPic(0, 0, sb_disc);
    } else {
      Sbar_DrawNum(
        24,
        0,
        cl.stats[STAT_ARMOR],
        3,
        cl.stats[STAT_ARMOR] <= 25 ? 1 : 0,
      );
      const pic = Sbar_ArmorPic();
      if (pic !== null) Sbar_DrawPic(0, 0, pic);
    }

    // face
    Sbar_DrawFace();

    // health
    Sbar_DrawNum(
      136,
      0,
      cl.stats[STAT_HEALTH],
      3,
      cl.stats[STAT_HEALTH] <= 25 ? 1 : 0,
    );

    // ammo icon
    const ammopic = Sbar_AmmoPic();
    if (ammopic !== null) Sbar_DrawPic(224, 0, ammopic);

    // ammo count
    Sbar_DrawNum(
      248,
      0,
      cl.stats[STAT_AMMO],
      3,
      cl.stats[STAT_AMMO] <= 10 ? 1 : 0,
    );
  }

  if (_vid.width > 320) {
    if (cl.gametype === GAME_DEATHMATCH) {
      Sbar_MiniDeathmatchOverlay();
    }
  }

  // Draw ping in deathmatch
  if (cl.gametype === GAME_DEATHMATCH) {
    Sbar_DrawPing();
  }
}

/**
 * Draw ping (latency) in the top-right corner during deathmatch. Not in the C.
 * The round trip is measured on the client from the transport ack, as QW's
 * client does (CL_GetDisplayPing). cl.server_ping, the server's tick-quantised
 * NQ sample (stat STAT_PING), is the fallback when there is no ack (loopback). It reads above the
 * network round trip by the wait for the server tick and for the client frame
 * that reads the reply: about 12 ms at a 72 Hz send rate and 60 fps.
 */
function Sbar_DrawPing() {
  let pingMs = CL_GetDisplayPing(host_timing.realtime);
  if (pingMs === -1) {
    pingMs = cl.server_ping;
  }
  const str = pingMs + "ms";

  // Draw in top-right corner
  const x = _vid.width - str.length * 8 - 8;
  const y = 8;

  for (let i = 0; i < str.length; i++) {
    qc_services.Draw_Character(x + i * 8, y, str.charCodeAt(i));
  }
}

function Sbar_DeathmatchOverlay() {
  const pic = qc_services.Draw_CachePic("gfx/ranking.lmp");
  if (pic != null) {
    // M_DrawPic centers on 320x200
    qc_services.Draw_Pic(
      ((320 - pic.width) / 2) + ((_vid.width - 320) >> 1),
      8 + ((_vid.height - 200) >> 1),
      pic,
    );
  }

  // scores
  Sbar_SortFrags();

  // draw the text
  const l = scoreboardlines;

  const x = 80 + ((_vid.width - 320) >> 1);
  let y = 40;
  for (let i = 0; i < l; i++) {
    const k = fragsort[i];
    // scoreboardlines is 0 unless Sbar_SortFrags found cl.scores
    const s = cl.scores![k];
    if (s == null || s.name == null || s.name.length === 0) {
      continue;
    }

    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = Sbar_ColorForMap(top);
    bottom = Sbar_ColorForMap(bottom);

    qc_services.Draw_Fill(x, y, 40, 4, top);
    qc_services.Draw_Fill(x, y + 4, 40, 4, bottom);

    // draw number
    const f = s.frags;
    const num = String(f).padStart(3, " ");

    qc_services.Draw_Character(x + 8, y, num.charCodeAt(0));
    qc_services.Draw_Character(x + 16, y, num.charCodeAt(1));
    qc_services.Draw_Character(x + 24, y, num.charCodeAt(2));

    if (k === cl.viewentity - 1) {
      qc_services.Draw_Character(x - 8, y, 12);
    }

    // draw name
    for (let j = 0; j < s.name.length; j++) {
      qc_services.Draw_Character(x + 64 + j * 8, y, s.name.charCodeAt(j));
    }

    y += 10;
  }
}

export function Sbar_MiniDeathmatchOverlay() {
  if (_vid.width < 512 || sbar_state.sb_lines === 0) {
    return;
  }

  // scores
  Sbar_SortFrags();

  // draw the text
  let y = _vid.height - sbar_state.sb_lines;
  const numlines = Math.floor(sbar_state.sb_lines / 8);
  if (numlines < 3) {
    return;
  }

  // find us
  let i;
  for (i = 0; i < scoreboardlines; i++) {
    if (fragsort[i] === cl.viewentity - 1) {
      break;
    }
  }

  if (i === scoreboardlines) { // we're not there
    i = 0;
  } // figure out start
  else {
    i = i - Math.floor(numlines / 2);
  }

  if (i > scoreboardlines - numlines) {
    i = scoreboardlines - numlines;
  }
  if (i < 0) {
    i = 0;
  }

  const x = 324;
  for (; i < scoreboardlines && y < _vid.height - 8; i++) {
    const k = fragsort[i];
    // scoreboardlines is 0 unless Sbar_SortFrags found cl.scores
    const s = cl.scores![k];
    if (s == null || s.name == null || s.name.length === 0) {
      continue;
    }

    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = Sbar_ColorForMap(top);
    bottom = Sbar_ColorForMap(bottom);

    qc_services.Draw_Fill(x, y + 1, 40, 3, top);
    qc_services.Draw_Fill(x, y + 4, 40, 4, bottom);

    // draw number
    const f = s.frags;
    const num = String(f).padStart(3, " ");

    qc_services.Draw_Character(x + 8, y, num.charCodeAt(0));
    qc_services.Draw_Character(x + 16, y, num.charCodeAt(1));
    qc_services.Draw_Character(x + 24, y, num.charCodeAt(2));

    if (k === cl.viewentity - 1) {
      qc_services.Draw_Character(x, y, 16);
      qc_services.Draw_Character(x + 32, y, 17);
    }

    // draw name
    for (let j = 0; j < s.name.length; j++) {
      qc_services.Draw_Character(x + 48 + j * 8, y, s.name.charCodeAt(j));
    }

    y += 8;
  }
}

/** Draw large numbers for intermission screen */
function Sbar_IntermissionNumber(
  x: number,
  y: number,
  num: number,
  digits: number,
  color: number,
) {
  const str = String(Math.abs(num));
  let ptr = 0;

  if (str.length > digits) {
    ptr = str.length - digits;
  }
  if (str.length < digits) {
    x += (digits - str.length) * 24;
  }

  for (let i = ptr; i < str.length; i++) {
    const c = str.charCodeAt(i);
    let frame;
    if (c === 45) { // '-'
      frame = STAT_MINUS;
    } else {
      frame = c - 48; // '0' is 48
    }

    if (sb_nums[color] && sb_nums[color][frame]) {
      qc_services.Draw_TransPic(x, y, sb_nums[color][frame]);
    }
    x += 24;
  }
}

export function Sbar_IntermissionOverlay() {
  // Ironwail: a client program's CSQC_DrawScores, on its own canvas
  if (CL_CanDrawCSQCScores()) {
    Draw_SetCanvasScale(scr_sbarscale.value);
    try {
      CL_DrawCSQCIntermission(sb_showscores);
    } finally {
      Draw_SetCanvasScale(0);
    }
    return;
  }

  if (cl.gametype === GAME_DEATHMATCH) {
    Sbar_DeathmatchOverlay();
    return;
  }

  // Deviation (FitzQuake/Ironwail CANVAS_MENU): id's C draws at fixed
  // 320x200 positions, which sit in the top-left corner of our wider virtual
  // screen. Keep id's layout and centre the 320x200 block.
  const xofs = (_vid.width - 320) >> 1;
  const yofs = (_vid.height - 200) >> 1;

  const pic_complete = qc_services.Draw_CachePic("gfx/complete.lmp");
  if (pic_complete) {
    qc_services.Draw_Pic(xofs + 64, yofs + 24, pic_complete);
  }

  const pic_inter = qc_services.Draw_CachePic("gfx/inter.lmp");
  if (pic_inter) {
    qc_services.Draw_TransPic(xofs + 0, yofs + 56, pic_inter);
  }

  // time
  const dig = Math.floor(cl.completed_time / 60);
  Sbar_IntermissionNumber(xofs + 160, yofs + 64, dig, 3, 0);
  const num = Math.floor(cl.completed_time) - dig * 60;
  if (sb_colon) {
    qc_services.Draw_TransPic(xofs + 234, yofs + 64, sb_colon);
  }
  if (sb_nums[0][Math.floor(num / 10)]) {
    qc_services.Draw_TransPic(
      xofs + 246,
      yofs + 64,
      sb_nums[0][Math.floor(num / 10)],
    );
  }
  if (sb_nums[0][num % 10]) {
    qc_services.Draw_TransPic(xofs + 266, yofs + 64, sb_nums[0][num % 10]);
  }

  // secrets
  Sbar_IntermissionNumber(
    xofs + 160,
    yofs + 104,
    cl.stats[STAT_SECRETS],
    3,
    0,
  );
  if (sb_slash) {
    qc_services.Draw_TransPic(xofs + 232, yofs + 104, sb_slash);
  }
  Sbar_IntermissionNumber(
    xofs + 240,
    yofs + 104,
    cl.stats[STAT_TOTALSECRETS],
    3,
    0,
  );

  // kills
  Sbar_IntermissionNumber(
    xofs + 160,
    yofs + 144,
    cl.stats[STAT_MONSTERS],
    3,
    0,
  );
  if (sb_slash) {
    qc_services.Draw_TransPic(xofs + 232, yofs + 144, sb_slash);
  }
  Sbar_IntermissionNumber(
    xofs + 240,
    yofs + 144,
    cl.stats[STAT_TOTALMONSTERS],
    3,
    0,
  );
}

export function Sbar_FinaleOverlay() {
  const pic = qc_services.Draw_CachePic("gfx/finale.lmp");
  if (pic) {
    qc_services.Draw_TransPic((_vid.width - pic.width) / 2, 16, pic);
  }
}

INPUT_RegisterPort({ sbarGetFootprint: Sbar_GetFootprint });

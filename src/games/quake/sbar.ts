/// <reference lib="dom" />
// Origin: WinQuake/sbar.c; WinQuake/sbar.h; QW/client/sbar.c; QuakeSpasm Quake/sbar.c; Ironwail Quake/sbar.c; Ironwail Quake/gl_model.c
// status bar / HUD code
// The modern HUD (hudstyle 1 and 2, Ironwail) is sbar2.ts; what the two bars
// share is sbar_common.ts.

import { cmdAddCommand } from "../../core/console/cmd.ts";
import { skill, teamplay } from "../../core/server/server.ts";
import {
  Draw_GetCanvasScale,
  Draw_GetOverlayCanvas,
  Draw_ResetClipping,
  Draw_SetCanvasScale,
  Draw_SetClipRect,
  Draw_SetExternals,
} from "../../core/draw/gl_draw.ts";
import { comSkipPath, comStripExtension } from "../../core/common/path.ts";
import { scr_viewsize } from "../../core/draw/scr_state.ts";
import { vid, VID_GetPixelRatio } from "../../platform/vid_state.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import { clGetDisplayPing } from "../../core/client/cl_pred.ts";
import {
  HIT_PROXIMITY_GUN,
  IT_INVULNERABILITY,
  IT_KEY1,
  IT_KEY2,
  IT_SHOTGUN,
  RIT_LAVA_NAILGUN,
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
import { host_timing } from "../../core/host/host_state.ts";
import { sbar_state } from "./sbar_state.ts";
import { cl, cls } from "../../core/client/client.ts";
import { NET_DiagLoss } from "../../core/net/net_diag.ts";
import {
  clCanDrawCSQCHud,
  clCanDrawCSQCScores,
  clDrawCSQCHud,
  clDrawCSQCIntermission,
  clHasCSQCHud,
} from "../../core/client/cl_csqc.ts";
import { key_menu } from "../../core/keys/keys.ts";
import { keyState } from "../../core/keys/key_state.ts";
import { quake_args_state } from "./content.ts";
import { qc_services } from "../shared/qc_services.ts";
import type { ClientPic } from "../../core/game/game_module.ts";
import type { model_t } from "../../core/model/mod_types.ts";
import {
  _vid,
  fragsort,
  hipweapons,
  hsb_items,
  hsb_weapons,
  HUD_MODERN_CENTERAMMO,
  HUD_MODERN_SIDEAMMO,
  rsb_ammo,
  rsb_invbar,
  rsb_items,
  rsb_weapons,
  sb_ammo,
  sb_armor,
  sb_faces,
  sb_items,
  sb_nums,
  sb_pics,
  sb_sigil,
  sb_weapons,
  Sbar_AmmoPic,
  Sbar_ArmorPic,
  Sbar_ColorForMap,
  Sbar_DrawNumWith,
  Sbar_FacePic,
  SBAR_HEIGHT,
  Sbar_SortFrags,
  scoreboardlines,
  SCR_HudStyle,
  scr_sbaralpha,
  STAT_MINUS,
} from "./sbar_common.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import {
  Sbar2_CanvasScale,
  Sbar2_Draw,
  SBAR2_MARGIN_X,
  SBAR2_MARGIN_Y,
  Sbar_DrawSigils,
} from "./sbar2.ts";

const GAME_DEATHMATCH = 1;

// Pic references only the classic bar and the overlays read (Sbar_Init)
let sb_colon: ClientPic = null;
let sb_slash: ClientPic = null;
let sb_sbar: ClientPic = null;
let sb_scorebar: ClientPic = null;
let rsb_teambord: ClientPic = null;

// Sbar_ShowScores / Sbar_DontShowScores
//
// Tab key down/up
export function Sbar_ShowScores(): void {
  if (sbar_state.sb_showscores) return;
  sbar_state.sb_showscores = true;
  sbar_state.sb_updates = 0;
}

export function Sbar_DontShowScores(): void {
  sbar_state.sb_showscores = false;
  sbar_state.sb_updates = 0;
}

export function Sbar_Changed(): void {
  sbar_state.sb_updates = 0; // update next frame
}

export function Sbar_Init(): void {
  Draw_SetExternals({ Sbar_Changed });
  // not at import: the other games' HUDs are loaded too (client_games.ts)
  INPUT_RegisterPort({ sbarGetFootprint: Sbar_GetFootprint });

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
  sb_pics.sb_disc = qc_services.Draw_PicFromWad("disc");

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

  sb_pics.sb_face_invis = qc_services.Draw_PicFromWad("face_invis");
  sb_pics.sb_face_invuln = qc_services.Draw_PicFromWad("face_invul2");
  sb_pics.sb_face_invis_invuln = qc_services.Draw_PicFromWad("face_inv2");
  sb_pics.sb_face_quad = qc_services.Draw_PicFromWad("face_quad");

  cmdAddCommand("+showscores", Sbar_ShowScores);
  cmdAddCommand("-showscores", Sbar_DontShowScores);

  sb_sbar = qc_services.Draw_PicFromWad("sbar");
  sb_pics.sb_ibar = qc_services.Draw_PicFromWad("ibar");
  sb_scorebar = qc_services.Draw_PicFromWad("scorebar");

  //MED 01/04/97 added new hipnotic weapons
  if (quake_args_state.hipnotic) {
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

  if (quake_args_state.rogue) {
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

function Sbar_DrawPic(x: number, y: number, pic: ClientPic | undefined) {
  // undefined too: callers index the pic arrays with stats
  if (pic === null || pic === undefined) return;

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
): void {
  Sbar_DrawNumWith(Sbar_DrawPic, x, y, num, digits, color);
}

function Sbar_DrawInventory() {
  if (quake_args_state.rogue) {
    if (cl.stats[STAT_ACTIVEWEAPON] >= RIT_LAVA_NAILGUN) {
      Sbar_DrawPicAlpha(0, -24, rsb_invbar[0], scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    } else {
      Sbar_DrawPicAlpha(0, -24, rsb_invbar[1], scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    }
  } else {
    Sbar_DrawPicAlpha(0, -24, sb_pics.sb_ibar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
  }

  // flashon is function-scope as in sbar.c; the weapons loops set it and
  // the items loops below reset it first (sbar.c: flashon = 0 before items).
  let flashon = 0;

  // weapons
  for (let i = 0; i < 7; i++) {
    if (cl.items & (IT_SHOTGUN << i)) {
      const time = cl.itemGettime[i];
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
        sbar_state.sb_updates = 0; // force update to remove flash
      }
    }
  }

  // MED 01/04/97
  // hipnotic weapons
  if (quake_args_state.hipnotic) {
    let grenadeflashing = 0;
    for (let i = 0; i < 4; i++) {
      if (cl.items & (1 << hipweapons[i])) {
        const time = cl.itemGettime[hipweapons[i]];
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
            if (flashon !== 0) {
              grenadeflashing = 1;
              Sbar_DrawPic(96, -16, hsb_weapons[flashon][2]);
            }
          }
        } else if (i === 3) {
          if (cl.items & (IT_SHOTGUN << 4)) {
            if (flashon !== 0 && grenadeflashing === 0) {
              Sbar_DrawPic(96, -16, hsb_weapons[flashon][3]);
            } else if (grenadeflashing === 0) {
              Sbar_DrawPic(96, -16, hsb_weapons[0][3]);
            }
          } else {
            Sbar_DrawPic(96, -16, hsb_weapons[flashon][4]);
          }
        } else {
          Sbar_DrawPic(176 + (i * 24), -16, hsb_weapons[flashon][i]);
        }

        if (flashon > 1) {
          sbar_state.sb_updates = 0; // force update to remove flash
        }
      }
    }
  }

  if (quake_args_state.rogue) {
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
      const time = cl.itemGettime[17 + i];
      if (time !== 0 && time > cl.time - 2 && flashon !== 0) {
        // flash frame
        sbar_state.sb_updates = 0;
      } else {
        //MED 01/04/97 changed keys
        if (!quake_args_state.hipnotic || (i > 1)) {
          Sbar_DrawPic(192 + i * 16, -16, sb_items[i]);
        }
      }

      if (time !== 0 && time > cl.time - 2) {
        sbar_state.sb_updates = 0;
      }
    }
  }

  //MED 01/04/97 added hipnotic items
  // hipnotic items
  if (quake_args_state.hipnotic) {
    for (let i = 0; i < 2; i++) {
      if (cl.items & (1 << (24 + i))) {
        const time = cl.itemGettime[24 + i];
        if (time !== 0 && time > cl.time - 2 && flashon !== 0) {
          // flash frame
          sbar_state.sb_updates = 0;
        } else {
          Sbar_DrawPic(288 + i * 16, -16, hsb_items[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sbar_state.sb_updates = 0;
        }
      }
    }
  }

  if (quake_args_state.rogue) {
    // new rogue items
    for (let i = 0; i < 2; i++) {
      if (cl.items & (1 << (29 + i))) {
        const time = cl.itemGettime[29 + i];
        if (time !== 0 && time > cl.time - 2 && flashon !== 0) {
          // flash frame
          sbar_state.sb_updates = 0;
        } else {
          Sbar_DrawPic(288 + i * 16, -16, rsb_items[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sbar_state.sb_updates = 0;
        }
      }
    }
  } else {
    // sigils
    for (let i = 0; i < 4; i++) {
      if (cl.items & (1 << (28 + i))) {
        const time = cl.itemGettime[28 + i];
        if (time !== 0 && time > cl.time - 2 && flashon !== 0) {
          // flash frame
          sbar_state.sb_updates = 0;
        } else {
          Sbar_DrawPic(320 - 32 + i * 8, -16, sb_sigil[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sbar_state.sb_updates = 0;
        }
      }
    }
  }
}

function Sbar_DrawFrags() {
  if (cl.scores.length === 0) return;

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
export function Sbar_SoloScoreboard(): void {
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
      comStripExtension(comSkipPath(worldmodel.name)) :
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
    quake_args_state.rogue &&
    (cl.maxclients !== 1) &&
    (teamplay.value > 3) &&
    (teamplay.value < 7)
  ) {
    // sbar.c reads cl.scores unchecked: CL_ParseServerInfo allocates it
    const s = cl.scores[cl.viewentity - 1];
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

// Icaro: the screen area the HUD covers, for the touch controls to keep clear
// of (no reference). The rectangles are in CSS pixels from the top left of the
// game canvas, so a caller needn't know which canvas scale each style uses.
const SBAR_FOOTPRINT_MAX = 4;
/** A screen rectangle the status bar covers (Sbar_GetFootprint). */
export interface SbarRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const sbar_footprint: SbarRect[] = [];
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
export function Sbar_GetFootprint(): SbarRect[] {
  // a client program's HUD (CSQC) draws where it likes: no status bar here
  if (clHasCSQCHud()) return Sbar_FootprintEnd(0);

  let n = 0;
  const dpr = VID_GetPixelRatio();
  const physW = Math.floor(vid.width * dpr);
  const physH = Math.floor(vid.height * dpr);
  const style = SCR_HudStyle();
  const modern = style === HUD_MODERN_CENTERAMMO ||
    style === HUD_MODERN_SIDEAMMO;
  const scores = sbar_state.sb_showscores || cl.stats[STAT_HEALTH] <= 0;

  if (
    cl.intermission !== 0 || scr_viewsize.value >= 120 ||
    (!modern && sbar_state.sb_lines === 0)
  ) {
    return Sbar_FootprintEnd(0);
  }

  if (!modern || scores) {
    // the classic canvas (CANVAS_SBAR)
    const scale = Draw_GetCanvasScale(scr_sbarscale.value);
    const w = Math.ceil(physW / scale);
    const h = Math.ceil(physH / scale);
    const lines = modern || sbar_state.sb_showscores ?
      SBAR_HEIGHT :
      sbar_state.sb_lines;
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
      if (quake_args_state.hipnotic) y += 12;
      const rows = quake_args_state.hipnotic ? 11 : 7;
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

export function Sbar_Draw(): void {
  // Force redraw every frame — canvas overlay is cleared each frame
  sbar_state.sb_updates = 0;

  // Ironwail: a client program's CSQC_DrawHud replaces all of this, drawn on
  // this canvas; at a cutscene too, being before the intermission test
  if (clCanDrawCSQCHud()) {
    const hasScores = clDrawCSQCHud(
      sbar_state.sb_showscores,
      keyState.keyDest === key_menu,
    );
    if (
      hasScores === false && cl.gametype === GAME_DEATHMATCH &&
      (sbar_state.sb_showscores || cl.stats[STAT_HEALTH] <= 0)
    ) {
      Sbar_DeathmatchOverlay();
    }
    return;
  }

  // Deviation (FitzQuake/Ironwail): id's C has no such check. Intermission
  // 3 (svc_cutscene) reaches Sbar_Draw through SCR_UpdateScreen's else
  // branch and drew the status bar over the cutscene.
  if (cl.intermission !== 0) {
    return; //johnfitz -- never draw sbar during intermission
  }

  // Ironwail: hudstyle 1 and 2 draw the modern HUD instead of the bar
  const style = SCR_HudStyle();
  if (style === HUD_MODERN_CENTERAMMO || style === HUD_MODERN_SIDEAMMO) {
    if (sbar_state.sb_showscores || cl.stats[STAT_HEALTH] <= 0) {
      Sbar_DrawPicAlpha(0, 0, sb_scorebar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
      Sbar_DrawScoreboard();
      sbar_state.sb_updates = 0;
    } else if (scr_viewsize.value < 120) {
      Sbar2_Draw(style);
    }
    Sbar_DrawSigils(style);
    if (cl.gametype === GAME_DEATHMATCH) Sbar_DrawPing();
    return;
  }

  if (sbar_state.sb_lines > 24) {
    Sbar_DrawInventory();
    if (cl.maxclients !== 1) {
      Sbar_DrawFrags();
    }
  }

  if (sbar_state.sb_showscores || cl.stats[STAT_HEALTH] <= 0) {
    Sbar_DrawPicAlpha(0, 0, sb_scorebar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    Sbar_DrawScoreboard();
    sbar_state.sb_updates = 0;
  } else if (sbar_state.sb_lines > 0) {
    Sbar_DrawPicAlpha(0, 0, sb_sbar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha

    // keys (hipnotic only)
    //MED 01/04/97 moved keys here so they would not be overwritten
    if (quake_args_state.hipnotic) {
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
      Sbar_DrawPic(0, 0, sb_pics.sb_disc);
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
 * client does (clGetDisplayPing). cl.serverPing, the server's tick-quantised
 * NQ sample (stat STAT_PING), is the fallback when there is no ack (loopback). It reads above the
 * network round trip by the wait for the server tick and for the client frame
 * that reads the reply: about 12 ms at a 72 Hz send rate and 60 fps.
 */
function Sbar_DrawPing() {
  let pingMs = clGetDisplayPing(host_timing.realtime);
  if (pingMs === -1) {
    pingMs = cl.serverPing;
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
    // as C's M_DrawPic: centred across, not down, so the title stays above
    // the rows
    qc_services.Draw_Pic(
      ((320 - pic.width) / 2) + ((_vid.width - 320) >> 1),
      8,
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
    const s = cl.scores[k];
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

    if (k === cl.viewentity - 1) Sbar_DrawLoss(x + 192, y);

    y += 10;
  }
}

// the string is rebuilt only when the figure changes (Golden Rule #4)
let sbar_loss = -1;
let sbar_lossstring = "";

/**
 * QW/client/sbar.c Sbar_DeathmatchOverlay's pl column, for our own row only:
 * the protocol carries no one else's. Over 25 % it is in the other charset,
 * as in QW. Nothing on loopback or in a demo.
 */
function Sbar_DrawLoss(x: number, y: number) {
  if (cls.demoplayback) return;
  const loss = NET_DiagLoss(cls.netcon);
  if (loss < 0) return;
  if (loss !== sbar_loss) {
    sbar_loss = loss;
    sbar_lossstring = String(loss).padStart(3, " ") + "%pl";
  }
  const high = loss > 25 ? 128 : 0;
  for (let i = 0; i < sbar_lossstring.length; i++) {
    qc_services.Draw_Character(
      x + i * 8,
      y,
      sbar_lossstring.charCodeAt(i) | high,
    );
  }
}

export function Sbar_MiniDeathmatchOverlay(): void {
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
    const s = cl.scores[k];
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
  const str = String(num); // C Sbar_itoa keeps the minus sign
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

export function Sbar_IntermissionOverlay(): void {
  // Ironwail: a client program's CSQC_DrawScores, on its own canvas
  if (clCanDrawCSQCScores()) {
    Draw_SetCanvasScale(scr_sbarscale.value);
    try {
      clDrawCSQCIntermission(sbar_state.sb_showscores);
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
  if (pic_complete !== null) {
    qc_services.Draw_Pic(xofs + 64, yofs + 24, pic_complete);
  }

  const pic_inter = qc_services.Draw_CachePic("gfx/inter.lmp");
  if (pic_inter !== null) {
    qc_services.Draw_TransPic(xofs + 0, yofs + 56, pic_inter);
  }

  // time
  const dig = Math.floor(cl.completedTime / 60);
  Sbar_IntermissionNumber(xofs + 160, yofs + 64, dig, 3, 0);
  const num = Math.floor(cl.completedTime) - dig * 60;
  if (sb_colon !== null) {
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
  if (sb_slash !== null) {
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
  if (sb_slash !== null) {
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

export function Sbar_FinaleOverlay(): void {
  const pic = qc_services.Draw_CachePic("gfx/finale.lmp");
  if (pic !== null) {
    qc_services.Draw_TransPic((_vid.width - pic.width) / 2, 16, pic);
  }
}

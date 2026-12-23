/// <reference lib="dom" />
// Origin: WinQuake/sbar.c; WinQuake/sbar.h; QW/client/sbar.c; QuakeSpasm Quake/sbar.c; Ironwail Quake/sbar.c; Ironwail Quake/gl_model.c
// status bar / HUD code
// The modern HUD (hudstyle 1 and 2, Ironwail) is status_bar_alt.ts; what the two bars
// share is status_bar_common.ts.

import { cmdAddCommand, cmdArgv } from "../../console/cmd.ts";
import { skill, teamplay } from "../../sim/rules_cvars.ts";
import {
  drawGetAlpha,
  drawGetCanvasScale,
  drawResetClipping,
  drawSetAlpha,
  drawSetCanvasScale,
  drawSetClipRect,
  drawSetExternals,
} from "../../ui/canvas.ts";
import { mMenuCanvasScale } from "../../ui/menu/draw.ts";
import { comSkipPath, comStripExtension } from "../../fs/path.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { scrScores } from "../../ui/screen/cvars.ts";
import { vid, vidGetPixelRatio } from "../../platform/vid_state.ts";
import { conState } from "../../console/console_state.ts";
import { sbarDrawTouch } from "./status_bar_touch.ts";
import { touchSetFootprint } from "../../platform/ports/touch_port.ts";
import { key_menu } from "../../platform/key_codes.ts";
import { clGetDisplayPing } from "../../client/predict/prediction.ts";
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
} from "./constants.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { sbarState } from "./status_bar_state.ts";
import { cl, cls } from "../../client/session.ts";
import { netDiagLoss } from "../../net/diagnostics.ts";
import {
  clCanDrawCSQCHud,
  clCanDrawCSQCScores,
  clCSQCConsoleCommand,
  clDrawCSQCHud,
  clDrawCSQCIntermission,
  clHasCSQCHud,
} from "../../client/csqc/program.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { quakeArgsState } from "./content.ts";
import { qcServices } from "../shared/qc_services.ts";
import type { ClientPic } from "../../game-api/game_module.ts";
import type { Model } from "../../sim/model/types.ts";
import {
  _vid,
  fragsort,
  hipweapons,
  hsbItems,
  hsbWeapons,
  HUD_MODERN_CENTERAMMO,
  HUD_MODERN_SIDEAMMO,
  rsbAmmo,
  rsbInvbar,
  rsbItems,
  rsbWeapons,
  sbAmmo,
  SBAR_HEIGHT,
  sbarAmmoPic,
  sbarArmorPic,
  sbarColorForMap,
  sbarDrawNumWith,
  sbarFacePic,
  sbArmor,
  sbarSortFrags,
  sbarTouchHud,
  sbFaces,
  sbItems,
  sbNums,
  sbPics,
  sbSigil,
  sbWeapons,
  scoreboardlines,
  scr_sbaralpha,
  scrHudStyle,
  STAT_MINUS,
} from "./status_bar_common.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";
import {
  SBAR2_MARGIN_X,
  SBAR2_MARGIN_Y,
  sbar2CanvasScale,
  sbar2Draw,
  sbarDrawSigils,
} from "./status_bar_alt.ts";
import { GAME_DEATHMATCH } from "../../net/protocol/protocol_defs.ts";

// Pic references only the classic bar and the overlays read (sbarInit)
/** @see WinQuake/sbar.c sb_colon */
let sbColon: ClientPic = null;
/** @see WinQuake/sbar.c sb_slash */
let sbSlash: ClientPic = null;
/** @see WinQuake/sbar.c sb_sbar */
let sbSbar: ClientPic = null;
/** @see WinQuake/sbar.c sb_scorebar */
let sbScorebar: ClientPic = null;
/** @see WinQuake/sbar.c rsb_teambord */
let rsbTeambord: ClientPic = null;

// sbarShowScores / sbarDontShowScores
//
// Tab key down/up
/** @see WinQuake/sbar.c Sbar_ShowScores */
function sbarShowScores(): void {
  // Quakespasm-Spiked Sbar_ShowScores: the program is told; the answer is not
  clCSQCConsoleCommand(cmdArgv(0));
  if (sbarState.sbShowscores) return;
  sbarState.sbShowscores = true;
  scrScores.held = true;
  sbarState.sbUpdates = 0;
}

/** @see WinQuake/sbar.c Sbar_DontShowScores */
function sbarDontShowScores(): void {
  clCSQCConsoleCommand(cmdArgv(0));
  sbarState.sbShowscores = false;
  scrScores.held = false;
  sbarState.sbUpdates = 0;
}

/** @see WinQuake/sbar.c Sbar_Changed */
export function sbarChanged(): void {
  sbarState.sbUpdates = 0; // update next frame
}

/** @see WinQuake/sbar.c Sbar_Init */
export function sbarInit(): void {
  drawSetExternals({ sbarChanged });
  // not at import: the other games' HUDs are loaded too (client_registry.ts)
  touchSetFootprint(sbarGetFootprint);

  for (let i = 0; i < 10; i++) {
    sbNums[0][i] = qcServices.drawPicFromWad("num_" + i);
    sbNums[1][i] = qcServices.drawPicFromWad("anum_" + i);
  }

  sbNums[0][10] = qcServices.drawPicFromWad("num_minus");
  sbNums[1][10] = qcServices.drawPicFromWad("anum_minus");

  sbColon = qcServices.drawPicFromWad("num_colon");
  sbSlash = qcServices.drawPicFromWad("num_slash");

  sbWeapons[0][0] = qcServices.drawPicFromWad("inv_shotgun");
  sbWeapons[0][1] = qcServices.drawPicFromWad("inv_sshotgun");
  sbWeapons[0][2] = qcServices.drawPicFromWad("inv_nailgun");
  sbWeapons[0][3] = qcServices.drawPicFromWad("inv_snailgun");
  sbWeapons[0][4] = qcServices.drawPicFromWad("inv_rlaunch");
  sbWeapons[0][5] = qcServices.drawPicFromWad("inv_srlaunch");
  sbWeapons[0][6] = qcServices.drawPicFromWad("inv_lightng");

  sbWeapons[1][0] = qcServices.drawPicFromWad("inv2_shotgun");
  sbWeapons[1][1] = qcServices.drawPicFromWad("inv2_sshotgun");
  sbWeapons[1][2] = qcServices.drawPicFromWad("inv2_nailgun");
  sbWeapons[1][3] = qcServices.drawPicFromWad("inv2_snailgun");
  sbWeapons[1][4] = qcServices.drawPicFromWad("inv2_rlaunch");
  sbWeapons[1][5] = qcServices.drawPicFromWad("inv2_srlaunch");
  sbWeapons[1][6] = qcServices.drawPicFromWad("inv2_lightng");

  for (let i = 0; i < 5; i++) {
    sbWeapons[2 + i][0] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_shotgun",
    );
    sbWeapons[2 + i][1] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_sshotgun",
    );
    sbWeapons[2 + i][2] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_nailgun",
    );
    sbWeapons[2 + i][3] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_snailgun",
    );
    sbWeapons[2 + i][4] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_rlaunch",
    );
    sbWeapons[2 + i][5] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_srlaunch",
    );
    sbWeapons[2 + i][6] = qcServices.drawPicFromWad(
      "inva" + (i + 1) + "_lightng",
    );
  }

  sbAmmo[0] = qcServices.drawPicFromWad("sb_shells");
  sbAmmo[1] = qcServices.drawPicFromWad("sb_nails");
  sbAmmo[2] = qcServices.drawPicFromWad("sb_rocket");
  sbAmmo[3] = qcServices.drawPicFromWad("sb_cells");

  sbArmor[0] = qcServices.drawPicFromWad("sb_armor1");
  sbArmor[1] = qcServices.drawPicFromWad("sb_armor2");
  sbArmor[2] = qcServices.drawPicFromWad("sb_armor3");

  // Draw_Init loads this as draw_disc; sbar.c draws it over the armour icon
  sbPics.sbDisc = qcServices.drawPicFromWad("disc");

  sbItems[0] = qcServices.drawPicFromWad("sb_key1");
  sbItems[1] = qcServices.drawPicFromWad("sb_key2");
  sbItems[2] = qcServices.drawPicFromWad("sb_invis");
  sbItems[3] = qcServices.drawPicFromWad("sb_invuln");
  sbItems[4] = qcServices.drawPicFromWad("sb_suit");
  sbItems[5] = qcServices.drawPicFromWad("sb_quad");

  sbSigil[0] = qcServices.drawPicFromWad("sb_sigil1");
  sbSigil[1] = qcServices.drawPicFromWad("sb_sigil2");
  sbSigil[2] = qcServices.drawPicFromWad("sb_sigil3");
  sbSigil[3] = qcServices.drawPicFromWad("sb_sigil4");

  sbFaces[4][0] = qcServices.drawPicFromWad("face1");
  sbFaces[4][1] = qcServices.drawPicFromWad("face_p1");
  sbFaces[3][0] = qcServices.drawPicFromWad("face2");
  sbFaces[3][1] = qcServices.drawPicFromWad("face_p2");
  sbFaces[2][0] = qcServices.drawPicFromWad("face3");
  sbFaces[2][1] = qcServices.drawPicFromWad("face_p3");
  sbFaces[1][0] = qcServices.drawPicFromWad("face4");
  sbFaces[1][1] = qcServices.drawPicFromWad("face_p4");
  sbFaces[0][0] = qcServices.drawPicFromWad("face5");
  sbFaces[0][1] = qcServices.drawPicFromWad("face_p5");

  sbPics.sbFaceInvis = qcServices.drawPicFromWad("face_invis");
  sbPics.sbFaceInvuln = qcServices.drawPicFromWad("face_invul2");
  sbPics.sbFaceInvisInvuln = qcServices.drawPicFromWad("face_inv2");
  sbPics.sbFaceQuad = qcServices.drawPicFromWad("face_quad");

  cmdAddCommand("+showscores", sbarShowScores);
  cmdAddCommand("-showscores", sbarDontShowScores);

  sbSbar = qcServices.drawPicFromWad("sbar");
  sbPics.sbIbar = qcServices.drawPicFromWad("ibar");
  sbScorebar = qcServices.drawPicFromWad("scorebar");

  //MED 01/04/97 added new hipnotic weapons
  if (quakeArgsState.hipnotic) {
    hsbWeapons[0][0] = qcServices.drawPicFromWad("inv_laser");
    hsbWeapons[0][1] = qcServices.drawPicFromWad("inv_mjolnir");
    hsbWeapons[0][2] = qcServices.drawPicFromWad("inv_gren_prox");
    hsbWeapons[0][3] = qcServices.drawPicFromWad("inv_prox_gren");
    hsbWeapons[0][4] = qcServices.drawPicFromWad("inv_prox");

    hsbWeapons[1][0] = qcServices.drawPicFromWad("inv2_laser");
    hsbWeapons[1][1] = qcServices.drawPicFromWad("inv2_mjolnir");
    hsbWeapons[1][2] = qcServices.drawPicFromWad("inv2_gren_prox");
    hsbWeapons[1][3] = qcServices.drawPicFromWad("inv2_prox_gren");
    hsbWeapons[1][4] = qcServices.drawPicFromWad("inv2_prox");

    for (let i = 0; i < 5; i++) {
      hsbWeapons[2 + i][0] = qcServices.drawPicFromWad(
        "inva" + (i + 1) + "_laser",
      );
      hsbWeapons[2 + i][1] = qcServices.drawPicFromWad(
        "inva" + (i + 1) + "_mjolnir",
      );
      hsbWeapons[2 + i][2] = qcServices.drawPicFromWad(
        "inva" + (i + 1) + "_gren_prox",
      );
      hsbWeapons[2 + i][3] = qcServices.drawPicFromWad(
        "inva" + (i + 1) + "_prox_gren",
      );
      hsbWeapons[2 + i][4] = qcServices.drawPicFromWad(
        "inva" + (i + 1) + "_prox",
      );
    }

    hsbItems[0] = qcServices.drawPicFromWad("sb_wsuit");
    hsbItems[1] = qcServices.drawPicFromWad("sb_eshld");
  }

  if (quakeArgsState.rogue) {
    rsbInvbar[0] = qcServices.drawPicFromWad("r_invbar1");
    rsbInvbar[1] = qcServices.drawPicFromWad("r_invbar2");

    rsbWeapons[0] = qcServices.drawPicFromWad("r_lava");
    rsbWeapons[1] = qcServices.drawPicFromWad("r_superlava");
    rsbWeapons[2] = qcServices.drawPicFromWad("r_gren");
    rsbWeapons[3] = qcServices.drawPicFromWad("r_multirock");
    rsbWeapons[4] = qcServices.drawPicFromWad("r_plasma");

    rsbItems[0] = qcServices.drawPicFromWad("r_shield1");
    rsbItems[1] = qcServices.drawPicFromWad("r_agrav1");

    // PGM 01/19/97 - team color border
    rsbTeambord = qcServices.drawPicFromWad("r_teambord");

    rsbAmmo[0] = qcServices.drawPicFromWad("r_ammolava");
    rsbAmmo[1] = qcServices.drawPicFromWad("r_ammomulti");
    rsbAmmo[2] = qcServices.drawPicFromWad("r_ammoplasma");
  }
}

// DRAWING ROUTINES
//
// drawing routines are relative to the status bar location

/** @see WinQuake/sbar.c Sbar_DrawPic */
function sbarDrawPic(x: number, y: number, pic: ClientPic | undefined) {
  // undefined too: callers index the pic arrays with stats
  if (pic === null || pic === undefined) return;

  if (cl.gametype === GAME_DEATHMATCH) {
    qcServices.drawPic(x, y + (_vid.height - SBAR_HEIGHT), pic);
  } else {
    qcServices.drawPic(
      x + ((_vid.width - 320) >> 1),
      y + (_vid.height - SBAR_HEIGHT),
      pic,
    );
  }
}

// sbarDrawPicAlpha -- johnfitz
//
// Ported from QuakeSpasm Quake/sbar.c: the status bar backgrounds are drawn
// with scr_sbaralpha
/** @see QuakeSpasm Quake/sbar.c Sbar_DrawPicAlpha */
function sbarDrawPicAlpha(
  x: number,
  y: number,
  pic: ClientPic,
  alpha: number,
) {
  if (alpha >= 1) {
    sbarDrawPic(x, y, pic);
    return;
  }

  const oldAlpha = drawGetAlpha();
  drawSetAlpha(alpha > 0 ? alpha : 0);
  sbarDrawPic(x, y, pic);
  drawSetAlpha(oldAlpha);
}

/**
 * Draws one solid graphics character
 * @see WinQuake/sbar.c Sbar_DrawCharacter
 */
function sbarDrawCharacter(x: number, y: number, num: number) {
  if (cl.gametype === GAME_DEATHMATCH) {
    qcServices.drawCharacter(x + 4, y + _vid.height - SBAR_HEIGHT, num);
  } else {
    qcServices.drawCharacter(
      x + ((_vid.width - 320) >> 1) + 4,
      y + _vid.height - SBAR_HEIGHT,
      num,
    );
  }
}

/** @see WinQuake/sbar.c Sbar_DrawString */
function sbarDrawString(x: number, y: number, str: string) {
  if (cl.gametype === GAME_DEATHMATCH) {
    for (let i = 0; i < str.length; i++) {
      qcServices.drawCharacter(
        x + i * 8,
        y + _vid.height - SBAR_HEIGHT,
        str.charCodeAt(i),
      );
    }
  } else {
    for (let i = 0; i < str.length; i++) {
      qcServices.drawCharacter(
        x + ((_vid.width - 320) >> 1) + i * 8,
        y + _vid.height - SBAR_HEIGHT,
        str.charCodeAt(i),
      );
    }
  }
}

/**
 * Draws a number with the large status bar font
 * @see WinQuake/sbar.c Sbar_DrawNum
 */
export function sbarDrawNum(
  x: number,
  y: number,
  num: number,
  digits: number,
  color: number,
): void {
  sbarDrawNumWith(sbarDrawPic, x, y, num, digits, color);
}

/** @see WinQuake/sbar.c Sbar_DrawInventory */
function sbarDrawInventory() {
  if (quakeArgsState.rogue) {
    if (cl.stats[STAT_ACTIVEWEAPON] >= RIT_LAVA_NAILGUN) {
      sbarDrawPicAlpha(0, -24, rsbInvbar[0], scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    } else {
      sbarDrawPicAlpha(0, -24, rsbInvbar[1], scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    }
  } else {
    sbarDrawPicAlpha(0, -24, sbPics.sbIbar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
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

      sbarDrawPic(i * 24, -16, sbWeapons[flashon][i]);

      if (flashon > 1) {
        sbarState.sbUpdates = 0; // force update to remove flash
      }
    }
  }

  // MED 01/04/97
  // hipnotic weapons
  if (quakeArgsState.hipnotic) {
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
              sbarDrawPic(96, -16, hsbWeapons[flashon][2]);
            }
          }
        } else if (i === 3) {
          if (cl.items & (IT_SHOTGUN << 4)) {
            if (flashon !== 0 && grenadeflashing === 0) {
              sbarDrawPic(96, -16, hsbWeapons[flashon][3]);
            } else if (grenadeflashing === 0) {
              sbarDrawPic(96, -16, hsbWeapons[0][3]);
            }
          } else {
            sbarDrawPic(96, -16, hsbWeapons[flashon][4]);
          }
        } else {
          sbarDrawPic(176 + (i * 24), -16, hsbWeapons[flashon][i]);
        }

        if (flashon > 1) {
          sbarState.sbUpdates = 0; // force update to remove flash
        }
      }
    }
  }

  if (quakeArgsState.rogue) {
    // check for powered up weapon.
    if (cl.stats[STAT_ACTIVEWEAPON] >= RIT_LAVA_NAILGUN) {
      for (let i = 0; i < 5; i++) {
        if (cl.stats[STAT_ACTIVEWEAPON] === (RIT_LAVA_NAILGUN << i)) {
          sbarDrawPic((i + 2) * 24, -16, rsbWeapons[i]);
        }
      }
    }
  }

  // ammo counts
  for (let i = 0; i < 4; i++) {
    const num = String(cl.stats[STAT_SHELLS + i]).padStart(3, " ");
    if (num[0] !== " ") {
      sbarDrawCharacter((6 * i + 1) * 8 - 2, -24, 18 + num.charCodeAt(0) - 48);
    }
    if (num[1] !== " ") {
      sbarDrawCharacter((6 * i + 2) * 8 - 2, -24, 18 + num.charCodeAt(1) - 48);
    }
    if (num[2] !== " ") {
      sbarDrawCharacter((6 * i + 3) * 8 - 2, -24, 18 + num.charCodeAt(2) - 48);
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
        sbarState.sbUpdates = 0;
      } else {
        //MED 01/04/97 changed keys
        if (!quakeArgsState.hipnotic || (i > 1)) {
          sbarDrawPic(192 + i * 16, -16, sbItems[i]);
        }
      }

      if (time !== 0 && time > cl.time - 2) {
        sbarState.sbUpdates = 0;
      }
    }
  }

  //MED 01/04/97 added hipnotic items
  // hipnotic items
  if (quakeArgsState.hipnotic) {
    for (let i = 0; i < 2; i++) {
      if (cl.items & (1 << (24 + i))) {
        const time = cl.itemGettime[24 + i];
        if (time !== 0 && time > cl.time - 2 && flashon !== 0) {
          // flash frame
          sbarState.sbUpdates = 0;
        } else {
          sbarDrawPic(288 + i * 16, -16, hsbItems[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sbarState.sbUpdates = 0;
        }
      }
    }
  }

  if (quakeArgsState.rogue) {
    // new rogue items
    for (let i = 0; i < 2; i++) {
      if (cl.items & (1 << (29 + i))) {
        const time = cl.itemGettime[29 + i];
        if (time !== 0 && time > cl.time - 2 && flashon !== 0) {
          // flash frame
          sbarState.sbUpdates = 0;
        } else {
          sbarDrawPic(288 + i * 16, -16, rsbItems[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sbarState.sbUpdates = 0;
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
          sbarState.sbUpdates = 0;
        } else {
          sbarDrawPic(320 - 32 + i * 8, -16, sbSigil[i]);
        }

        if (time !== 0 && time > cl.time - 2) {
          sbarState.sbUpdates = 0;
        }
      }
    }
  }
}

/** @see WinQuake/sbar.c Sbar_DrawFrags */
function sbarDrawFrags() {
  if (cl.scores.length === 0) return;

  sbarSortFrags();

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
    top = sbarColorForMap(top);
    bottom = sbarColorForMap(bottom);

    qcServices.drawFill(xofs + x * 8 + 10, y, 28, 4, top);
    qcServices.drawFill(xofs + x * 8 + 10, y + 4, 28, 3, bottom);

    // draw number
    const f = s.frags;
    const num = String(f).padStart(3, " ");

    sbarDrawCharacter((x + 1) * 8, -24, num.charCodeAt(0));
    sbarDrawCharacter((x + 2) * 8, -24, num.charCodeAt(1));
    sbarDrawCharacter((x + 3) * 8, -24, num.charCodeAt(2));

    if (k === cl.viewentity - 1) {
      sbarDrawCharacter(x * 8 + 2, -24, 16);
      sbarDrawCharacter((x + 4) * 8 - 4, -24, 17);
    }

    x += 4;
  }
}

// sbarDrawScrollString -- johnfitz
//
// scroll the string inside a glscissor region
/** @see QuakeSpasm Quake/sbar.c Sbar_DrawScrollString */
function sbarDrawScrollString(
  x: number,
  y: number,
  width: number,
  str: string,
) {
  // sbarDrawString centres the 320-wide bar outside deathmatch; clip the same way
  const xofs = cl.gametype === GAME_DEATHMATCH ? 0 : (_vid.width - 320) >> 1;
  drawSetClipRect(x + xofs, 0, width, _vid.height);

  const len = str.length * 8 + 40;
  const ofs = Math.floor(hostTiming.realtime * 30) % len;
  sbarDrawString(x - ofs, y, str);
  // Ironwail draws three '/' with Sbar_DrawCharacter, which has no +4 there;
  // the port's keeps id's +4, so draw them as a string to line up
  sbarDrawString(x - ofs + len - 32, y, "///");
  sbarDrawString(x - ofs + len, y, str);

  drawResetClipping();
}

/**
 * Mirrors Ironwail Mod_SanitizeMapDescription (gl_model.c): removes colors,
 * replaces newlines (and a literal backslash-n) with spaces, collapses runs of
 * spaces and trims both ends.
 * @see Ironwail Quake/gl_model.c Mod_SanitizeMapDescription
 */
function sbarSanitizeMapDescription(src: string) {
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

// sbarSoloScoreboard strings, rebuilt only when what they show changes
// (Golden Rule #4: the scoreboard is drawn every frame while it is up)
let soloMonsters = -1;
let soloTotalmonsters = -1;
let soloKills = "";
let soloSecrets = -1;
let soloTotalsecrets = -1;
let soloSecretsstr = "";
let soloSkill = -1;
let soloSkillstr = "";
let soloLevelname: string | null = null;
let soloWorldmodel: Model | null = null;
let soloTitle = "";

// sbarSoloScoreboard -- johnfitz -- new layout
//
// Deviation: id's layout (Monsters, Secrets, Time and the level name) is
// replaced by Ironwail's: kills and secrets either side, the skill between
// them, and "level name (mapname)" above, scrolling when wider than the bar.
// The Time field is gone, as in Ironwail (QuakeSpasm still draws it, between
// the secrets and the level name); there the clock shows while the scores are
// up (scrIsClockVisible), at the bottom right.
/** @see WinQuake/sbar.c Sbar_SoloScoreboard */
export function sbarSoloScoreboard(): void {
  if (
    cl.stats[STAT_MONSTERS] !== soloMonsters ||
    cl.stats[STAT_TOTALMONSTERS] !== soloTotalmonsters
  ) {
    soloMonsters = cl.stats[STAT_MONSTERS];
    soloTotalmonsters = cl.stats[STAT_TOTALMONSTERS];
    soloKills = "Kills: " + soloMonsters + "/" + soloTotalmonsters;
  }

  const left = 8 + soloKills.length * 8;
  sbarDrawString(8, 12, soloKills);

  if (
    cl.stats[STAT_SECRETS] !== soloSecrets ||
    cl.stats[STAT_TOTALSECRETS] !== soloTotalsecrets
  ) {
    soloSecrets = cl.stats[STAT_SECRETS];
    soloTotalsecrets = cl.stats[STAT_TOTALSECRETS];
    soloSecretsstr = "Secrets: " + soloSecrets + "/" + soloTotalsecrets;
  }

  const right = 312 - soloSecretsstr.length * 8;
  sbarDrawString(right, 12, soloSecretsstr);

  // QuakeSpasm customization:
  const sk = Math.trunc(skill.value + 0.5);
  if (sk !== soloSkill) {
    soloSkill = sk;
    soloSkillstr = "skill " + sk;
  }

  sbarDrawString(
    ((left + right) >> 1) - soloSkillstr.length * 4,
    12,
    soloSkillstr,
  );

  // cl.mapname (Ironwail CL_ParseServerInfo) isn't kept by the port's client
  // state; derive it from the world model's name the same way
  const worldmodel = cl.worldmodel;
  if (cl.levelname !== soloLevelname || worldmodel !== soloWorldmodel) {
    soloLevelname = cl.levelname;
    soloWorldmodel = worldmodel;
    const mapname = worldmodel !== null ?
      comStripExtension(comSkipPath(worldmodel.name)) :
      "";
    if (soloLevelname.length > 0) {
      soloTitle = sbarSanitizeMapDescription(soloLevelname) + " (" +
        mapname + ")";
    } else {
      soloTitle = mapname;
    }
  }

  const len = soloTitle.length;
  if (len > 40) {
    sbarDrawScrollString(0, 4, 320, soloTitle);
  } else {
    sbarDrawString(160 - len * 4, 4, soloTitle);
  }
}

/** @see WinQuake/sbar.c Sbar_DrawScoreboard */
function sbarDrawScoreboard() {
  sbarSoloScoreboard();
  if (cl.gametype === GAME_DEATHMATCH) {
    sbarDeathmatchOverlayOverBar();
  }
}

/**
 * Sbar_DeathmatchOverlay while the bar's canvas is current. It goes on the
 * menu's, as QuakeSpasm's does: 320x200 always fits there, and 16 rows need
 * all 200 lines, which a large scr_sbarscale doesn't leave a phone. More
 * players go in two columns (DM_ROWS).
 */
function sbarDeathmatchOverlayOverBar(): void {
  drawSetCanvasScale(mMenuCanvasScale());
  try {
    sbarDeathmatchOverlay();
  } finally {
    drawSetCanvasScale(scr_sbarscale.value);
  }
}

/**
 * Returns the health face to display
 * @see WinQuake/sbar.c Sbar_DrawFace
 */
function sbarDrawFace() {
  let f;

  // PGM 01/19/97 - team color drawing
  // PGM 03/02/97 - fixed so color swatch only appears in CTF modes
  if (
    quakeArgsState.rogue &&
    (cl.maxclients !== 1) &&
    (teamplay.value > 3) &&
    (teamplay.value < 7)
  ) {
    // sbar.c reads cl.scores unchecked: CL_ParseServerInfo allocates it
    const s = cl.scores[cl.viewentity - 1];
    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = sbarColorForMap(top);
    bottom = sbarColorForMap(bottom);

    let xofs;
    if (cl.gametype === GAME_DEATHMATCH) {
      xofs = 113;
    } else {
      xofs = ((_vid.width - 320) >> 1) + 113;
    }

    sbarDrawPic(112, 0, rsbTeambord);
    qcServices.drawFill(xofs, _vid.height - SBAR_HEIGHT + 3, 22, 9, top);
    qcServices.drawFill(xofs, _vid.height - SBAR_HEIGHT + 12, 22, 9, bottom);

    // draw number
    f = s.frags;
    const num = String(f).padStart(3, " ");

    if (top === 8) {
      if (num[0] !== " ") {
        sbarDrawCharacter(109, 3, 18 + num.charCodeAt(0) - 48);
      }
      if (num[1] !== " ") {
        sbarDrawCharacter(116, 3, 18 + num.charCodeAt(1) - 48);
      }
      if (num[2] !== " ") {
        sbarDrawCharacter(123, 3, 18 + num.charCodeAt(2) - 48);
      }
    } else {
      sbarDrawCharacter(109, 3, num.charCodeAt(0));
      sbarDrawCharacter(116, 3, num.charCodeAt(1));
      sbarDrawCharacter(123, 3, num.charCodeAt(2));
    }

    return;
  }
  // PGM 01/19/97 - team color drawing

  sbarDrawPic(112, 0, sbarFacePic());
}

// Icaro: the screen area the HUD covers, for the touch controls to keep clear
// of (no reference). The rectangles are in CSS pixels from the top left of the
// game canvas, so a caller needn't know which canvas scale each style uses.
const SBAR_FOOTPRINT_MAX = 4;
/** A screen rectangle the status bar covers (sbarGetFootprint). */
interface SbarRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const sbarFootprint: SbarRect[] = [];
for (let i = 0; i < SBAR_FOOTPRINT_MAX; i++) {
  sbarFootprint.push({ x: 0, y: 0, w: 0, h: 0 });
}

function sbarFootprintRect(
  n: number,
  k: number,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const r = sbarFootprint[n];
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
 * 320-wide rectangle sbLines tall (24 while the scoreboard shows); the
 * modern HUD's are its bottom corners, the hudstyle 1 ammo strip and the
 * weapon column. Items stacked above the corners aren't included.
 */
export function sbarGetFootprint(): SbarRect[] {
  // a client program's HUD (CSQC) draws where it likes: no status bar here
  if (clHasCSQCHud()) return sbarFootprintEnd(0);

  let n = 0;
  const dpr = vidGetPixelRatio();
  const physW = Math.floor(vid.width * dpr);
  const physH = Math.floor(vid.height * dpr);
  const style = scrHudStyle();
  const modern = style === HUD_MODERN_CENTERAMMO ||
    style === HUD_MODERN_SIDEAMMO;
  const scores = sbarState.sbShowscores || cl.stats[STAT_HEALTH] <= 0;
  // Icaro's touch HUD is at the top, where no button needs to move for it
  const touch = sbarTouchHud();

  if (
    cl.intermission !== 0 || scr_viewsize.value >= 120 ||
    (touch && !scores) ||
    (!modern && !touch && sbarState.sbLines === 0)
  ) {
    return sbarFootprintEnd(0);
  }

  if (!modern || touch || scores) {
    // the classic canvas (CANVAS_SBAR)
    const scale = drawGetCanvasScale(scr_sbarscale.value);
    const w = Math.ceil(physW / scale);
    const h = Math.ceil(physH / scale);
    const lines = modern || touch || sbarState.sbShowscores ?
      SBAR_HEIGHT :
      sbarState.sbLines;
    const x = cl.gametype === GAME_DEATHMATCH ? 0 : (w - 320) >> 1;
    n = sbarFootprintRect(n, scale / dpr, x, h - lines, 320, lines);
  } else {
    // CANVAS_SBAR2, as sbar2Draw lays it out
    const scale = sbar2CanvasScale(
      scr_sbarscale.value,
      physW,
      physH,
      drawGetCanvasScale(0),
    );
    const k = scale / dpr;
    const right = Math.ceil(physW / scale);
    const bottom = Math.ceil(physH / scale);
    const full = scr_viewsize.value < 110;
    // face, health and armour; the ammo count and icon (the side ammo grid
    // sits in the same 48 rows)
    const top = bottom - SBAR2_MARGIN_Y - 48;
    n = sbarFootprintRect(n, k, SBAR2_MARGIN_X, top, 104, 48);
    n = sbarFootprintRect(n, k, right - SBAR2_MARGIN_X - 128, top, 128, 48);
    if (full) {
      if (style === HUD_MODERN_CENTERAMMO) {
        const x = Math.floor(right * 0.5 + 0.5) - 96;
        n = sbarFootprintRect(n, k, x, bottom - 9, 192, 9);
      }
      let y = Math.floor((bottom - 148) * 0.5 + 16 * 7 * 0.5 + 0.5);
      if (quakeArgsState.hipnotic) y += 12;
      const rows = quakeArgsState.hipnotic ? 11 : 7;
      // sbar2DrawPic's +24: row i is drawn at y - 16 * i + 24
      const y0 = y + 24 - 16 * (rows - 1);
      n = sbarFootprintRect(n, k, right - 24, y0, 24, 16 * rows);
    }
  }
  return sbarFootprintEnd(n);
}

function sbarFootprintEnd(n: number) {
  for (let i = n; i < SBAR_FOOTPRINT_MAX; i++) {
    const r = sbarFootprint[i];
    r.x = 0;
    r.y = 0;
    r.w = 0;
    r.h = 0;
  }
  return sbarFootprint;
}

/** @see WinQuake/sbar.c Sbar_Draw */
export function sbarDraw(): void {
  // Force redraw every frame: the 2D list is rebuilt each frame
  sbarState.sbUpdates = 0;
  conState.conHudTop = 0; // the touch HUD, or CSQC, sets it again below

  // Ironwail: a client program's CSQC_DrawHud replaces all of this, drawn on
  // this canvas; at a cutscene too, being before the intermission test
  if (clCanDrawCSQCHud()) {
    const hasScores = clDrawCSQCHud(
      sbarState.sbShowscores,
      keyState.keyDest === key_menu,
    );
    if (
      hasScores === false && cl.gametype === GAME_DEATHMATCH &&
      (sbarState.sbShowscores || cl.stats[STAT_HEALTH] <= 0)
    ) {
      sbarDeathmatchOverlayOverBar();
    }
    return;
  }

  // Deviation (FitzQuake/Ironwail): id's C has no such check. Intermission
  // 3 (svc_cutscene) reaches sbarDraw through scrUpdateScreen's else
  // branch and drew the status bar over the cutscene.
  if (cl.intermission !== 0) {
    return; //johnfitz -- never draw sbar during intermission
  }

  // Ironwail: hudstyle 1 and 2 draw the modern HUD instead of the bar
  // Icaro: by touch, the HUD is along the top instead of either
  const style = scrHudStyle();
  const touch = sbarTouchHud();
  if (
    touch || style === HUD_MODERN_CENTERAMMO ||
    style === HUD_MODERN_SIDEAMMO
  ) {
    const scores = sbarState.sbShowscores || cl.stats[STAT_HEALTH] <= 0;
    const deathmatch = cl.gametype === GAME_DEATHMATCH;
    if (scores) {
      sbarDrawPicAlpha(0, 0, sbScorebar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
      sbarDrawScoreboard();
      sbarState.sbUpdates = 0;
    } else if (scr_viewsize.value < 120) {
      if (touch) sbarDrawTouch(deathmatch ? sbarPingText() : null);
      else sbar2Draw(style);
    }
    // the touch HUD has the runes in its own rows
    if (!touch || scores) sbarDrawSigils(style);
    // and the ping under them
    if (deathmatch && (!touch || scores)) sbarDrawPing();
    return;
  }

  if (sbarState.sbLines > 24) {
    sbarDrawInventory();
    if (cl.maxclients !== 1) {
      sbarDrawFrags();
    }
  }

  if (sbarState.sbShowscores || cl.stats[STAT_HEALTH] <= 0) {
    sbarDrawPicAlpha(0, 0, sbScorebar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha
    sbarDrawScoreboard();
    sbarState.sbUpdates = 0;
  } else if (sbarState.sbLines > 0) {
    sbarDrawPicAlpha(0, 0, sbSbar, scr_sbaralpha.value); //johnfitz -- scr_sbaralpha

    // keys (hipnotic only)
    //MED 01/04/97 moved keys here so they would not be overwritten
    if (quakeArgsState.hipnotic) {
      if (cl.items & IT_KEY1) {
        sbarDrawPic(209, 3, sbItems[0]);
      }
      if (cl.items & IT_KEY2) {
        sbarDrawPic(209, 12, sbItems[1]);
      }
    }

    // armor
    if ((cl.items & IT_INVULNERABILITY) !== 0) {
      sbarDrawNum(24, 0, 666, 3, 1);
      sbarDrawPic(0, 0, sbPics.sbDisc);
    } else {
      sbarDrawNum(
        24,
        0,
        cl.stats[STAT_ARMOR],
        3,
        cl.stats[STAT_ARMOR] <= 25 ? 1 : 0,
      );
      const pic = sbarArmorPic();
      if (pic !== null) sbarDrawPic(0, 0, pic);
    }

    // face
    sbarDrawFace();

    // health
    sbarDrawNum(
      136,
      0,
      cl.stats[STAT_HEALTH],
      3,
      cl.stats[STAT_HEALTH] <= 25 ? 1 : 0,
    );

    // ammo icon
    const ammopic = sbarAmmoPic();
    if (ammopic !== null) sbarDrawPic(224, 0, ammopic);

    // ammo count
    sbarDrawNum(
      248,
      0,
      cl.stats[STAT_AMMO],
      3,
      cl.stats[STAT_AMMO] <= 10 ? 1 : 0,
    );
  }

  if (_vid.width > 320) {
    if (cl.gametype === GAME_DEATHMATCH) {
      sbarMiniDeathmatchOverlay();
    }
  }

  // Draw ping in deathmatch
  if (cl.gametype === GAME_DEATHMATCH) {
    sbarDrawPing();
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
function sbarPingText(): string {
  let pingMs = clGetDisplayPing(hostTiming.realtime);
  if (pingMs === -1) {
    pingMs = cl.serverPing;
  }
  return pingMs + "ms";
}

function sbarDrawPing() {
  const str = sbarPingText();

  // Draw in top-right corner
  const x = _vid.width - str.length * 8 - 8;
  const y = 8;

  for (let i = 0; i < str.length; i++) {
    qcServices.drawCharacter(x + i * 8, y, str.charCodeAt(i));
  }
}

/** Rows in a column of the deathmatch overlay: 16 fill the 200 lines (y 40 to 200) */
const DM_ROWS = 16;

/** @see WinQuake/sbar.c Sbar_DeathmatchOverlay */
export function sbarDeathmatchOverlay() {
  const pic = qcServices.drawCachePic("gfx/ranking.lmp");
  if (pic != null) {
    // as C's M_DrawPic: centred across, not down, so the title stays above
    // the rows
    qcServices.drawPic(
      ((320 - pic.width) / 2) + ((_vid.width - 320) >> 1),
      8,
      pic,
    );
  }

  // scores
  sbarSortFrags();

  // draw the text
  const l = scoreboardlines;

  // Deviation: Quake's overlay is one column, which fills the 200 lines at 16
  // players. With more, two columns of 16 rows take up to 32 players, and
  // past that the lowest rows are left out, never the player's own.
  const wide = l > DM_ROWS;
  const rows = wide ? 2 * DM_ROWS : DM_ROWS;
  const own = cl.viewentity - 1;
  let ownRank = -1;
  if (l > rows) {
    for (let i = 0; i < l; i++) {
      if (fragsort[i] === own) {
        ownRank = i;
        break;
      }
    }
  }
  const left = (_vid.width - 320) >> 1;
  let shown = 0;
  for (let i = 0; i < l && shown < rows; i++) {
    // the last row is the player's own when it ranks below the rows
    const rank = (ownRank >= rows && shown === rows - 1) ? ownRank : i;
    const k = fragsort[rank];
    // scoreboardlines is 0 unless sbarSortFrags found cl.scores
    const s = cl.scores[k];
    if (s == null || s.name == null || s.name.length === 0) {
      continue;
    }
    const col = wide ? (shown >= DM_ROWS ? 1 : 0) : 0;
    // two columns: [own marker over the box][box 32][name 15 chars] is 152
    // wide, so the right column ends on the canvas edge and 8 px of the
    // left one's width stay free before it
    const x = wide ? left + 8 + col * 160 : 80 + left;
    const y = 40 + (wide ? shown - col * DM_ROWS : shown) * 10;
    shown++;

    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = sbarColorForMap(top);
    bottom = sbarColorForMap(bottom);

    const fillW = wide ? 32 : 40;
    qcServices.drawFill(x, y, fillW, 4, top);
    qcServices.drawFill(x, y + 4, fillW, 4, bottom);

    // draw number
    const f = s.frags;
    const num = String(f).padStart(3, " ");

    qcServices.drawCharacter(x + 8, y, num.charCodeAt(0));
    qcServices.drawCharacter(x + 16, y, num.charCodeAt(1));
    qcServices.drawCharacter(x + 24, y, num.charCodeAt(2));

    if (k === own) {
      qcServices.drawCharacter(wide ? x : x - 8, y, 12);
    }

    // draw name
    const nameX = x + (wide ? 32 : 64);
    const nameLen = wide ? Math.min(s.name.length, 15) : s.name.length;
    for (let j = 0; j < nameLen; j++) {
      qcServices.drawCharacter(nameX + j * 8, y, s.name.charCodeAt(j));
    }

    if (k === own && wide === false) sbarDrawLoss(x + 192, y);
  }
}

// the string is rebuilt only when the figure changes (Golden Rule #4)
let sbarLoss = -1;
let sbarLossstring = "";

/**
 * QW/client/sbar.c Sbar_DeathmatchOverlay's pl column, for our own row only:
 * the protocol carries no one else's. Over 25 % it is in the other charset,
 * as in QW. Nothing on loopback or in a demo.
 */
function sbarDrawLoss(x: number, y: number) {
  if (cls.demoplayback) return;
  const loss = netDiagLoss(cls.netcon);
  if (loss < 0) return;
  if (loss !== sbarLoss) {
    sbarLoss = loss;
    sbarLossstring = String(loss).padStart(3, " ") + "%pl";
  }
  const high = loss > 25 ? 128 : 0;
  for (let i = 0; i < sbarLossstring.length; i++) {
    qcServices.drawCharacter(
      x + i * 8,
      y,
      sbarLossstring.charCodeAt(i) | high,
    );
  }
}

/** @see WinQuake/sbar.c Sbar_MiniDeathmatchOverlay */
function sbarMiniDeathmatchOverlay(): void {
  if (_vid.width < 512 || sbarState.sbLines === 0) {
    return;
  }

  // scores
  sbarSortFrags();

  // draw the text
  let y = _vid.height - sbarState.sbLines;
  const numlines = Math.floor(sbarState.sbLines / 8);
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
    // scoreboardlines is 0 unless sbarSortFrags found cl.scores
    const s = cl.scores[k];
    if (s == null || s.name == null || s.name.length === 0) {
      continue;
    }

    // draw background
    let top = s.colors & 0xf0;
    let bottom = (s.colors & 15) << 4;
    top = sbarColorForMap(top);
    bottom = sbarColorForMap(bottom);

    qcServices.drawFill(x, y + 1, 40, 3, top);
    qcServices.drawFill(x, y + 4, 40, 4, bottom);

    // draw number
    const f = s.frags;
    const num = String(f).padStart(3, " ");

    qcServices.drawCharacter(x + 8, y, num.charCodeAt(0));
    qcServices.drawCharacter(x + 16, y, num.charCodeAt(1));
    qcServices.drawCharacter(x + 24, y, num.charCodeAt(2));

    if (k === cl.viewentity - 1) {
      qcServices.drawCharacter(x, y, 16);
      qcServices.drawCharacter(x + 32, y, 17);
    }

    // draw name
    for (let j = 0; j < s.name.length; j++) {
      qcServices.drawCharacter(x + 48 + j * 8, y, s.name.charCodeAt(j));
    }

    y += 8;
  }
}

/**
 * Draw large numbers for intermission screen
 * @see WinQuake/sbar.c Sbar_IntermissionNumber
 */
function sbarIntermissionNumber(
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

    if (sbNums[color] && sbNums[color][frame]) {
      qcServices.drawTransPic(x, y, sbNums[color][frame]);
    }
    x += 24;
  }
}

/** @see WinQuake/sbar.c Sbar_IntermissionOverlay */
export function sbarIntermissionOverlay(): void {
  conState.conHudTop = 0; // no HUD for the finale's text to stay below
  // Ironwail: a client program's CSQC_DrawScores, on its own canvas
  if (clCanDrawCSQCScores()) {
    drawSetCanvasScale(scr_sbarscale.value);
    try {
      clDrawCSQCIntermission(sbarState.sbShowscores);
    } finally {
      drawSetCanvasScale(0);
    }
    return;
  }

  if (cl.gametype === GAME_DEATHMATCH) {
    sbarDeathmatchOverlay();
    return;
  }

  // Deviation (FitzQuake/Ironwail CANVAS_MENU): id's C draws at fixed
  // 320x200 positions, which sit in the top-left corner of our wider virtual
  // screen. Keep id's layout and centre the 320x200 block.
  const xofs = (_vid.width - 320) >> 1;
  const yofs = (_vid.height - 200) >> 1;

  const picComplete = qcServices.drawCachePic("gfx/complete.lmp");
  if (picComplete !== null) {
    qcServices.drawPic(xofs + 64, yofs + 24, picComplete);
  }

  const picInter = qcServices.drawCachePic("gfx/inter.lmp");
  if (picInter !== null) {
    qcServices.drawTransPic(xofs + 0, yofs + 56, picInter);
  }

  // time
  const dig = Math.floor(cl.completedTime / 60);
  sbarIntermissionNumber(xofs + 160, yofs + 64, dig, 3, 0);
  const num = Math.floor(cl.completedTime) - dig * 60;
  if (sbColon !== null) {
    qcServices.drawTransPic(xofs + 234, yofs + 64, sbColon);
  }
  if (sbNums[0][Math.floor(num / 10)]) {
    qcServices.drawTransPic(
      xofs + 246,
      yofs + 64,
      sbNums[0][Math.floor(num / 10)],
    );
  }
  if (sbNums[0][num % 10]) {
    qcServices.drawTransPic(xofs + 266, yofs + 64, sbNums[0][num % 10]);
  }

  // secrets
  sbarIntermissionNumber(
    xofs + 160,
    yofs + 104,
    cl.stats[STAT_SECRETS],
    3,
    0,
  );
  if (sbSlash !== null) {
    qcServices.drawTransPic(xofs + 232, yofs + 104, sbSlash);
  }
  sbarIntermissionNumber(
    xofs + 240,
    yofs + 104,
    cl.stats[STAT_TOTALSECRETS],
    3,
    0,
  );

  // kills
  sbarIntermissionNumber(
    xofs + 160,
    yofs + 144,
    cl.stats[STAT_MONSTERS],
    3,
    0,
  );
  if (sbSlash !== null) {
    qcServices.drawTransPic(xofs + 232, yofs + 144, sbSlash);
  }
  sbarIntermissionNumber(
    xofs + 240,
    yofs + 144,
    cl.stats[STAT_TOTALMONSTERS],
    3,
    0,
  );
}

/** @see WinQuake/sbar.c Sbar_FinaleOverlay */
export function sbarFinaleOverlay(): void {
  conState.conHudTop = 0;
  const pic = qcServices.drawCachePic("gfx/finale.lmp");
  if (pic !== null) {
    qcServices.drawTransPic((_vid.width - pic.width) / 2, 16, pic);
  }
}

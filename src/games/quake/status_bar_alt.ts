/// <reference lib="dom" />
// Origin: Ironwail Quake/sbar.c; Ironwail Quake/gl_draw.c
// the modern HUD (hudstyle 1 and 2):
// Sbar_Draw's modern branch, Sbar_DrawInventory2, Sbar_DrawFrags2,
// Sbar_DrawSigils and Sbar_DrawSmallNum; drawSubPic and CANVAS_SBAR2 are from
// Quake/gl_draw.c (Draw_SubPic, GL_SetCanvas).
//
// It is laid out on the whole screen (CANVAS_SBAR2), so the sbar2* helpers take
// canvas coordinates, with Ironwail's +24 on pics and characters (its
// Sbar_DrawPic). The scoreboard and the sigils stay on the classic status bar
// canvas.

import {
  drawGetAlpha,
  drawGetCanvasScale,
  drawSetAlpha,
  drawSetCanvasScale,
} from "../../ui/canvas.ts";
import { drawSubPicScaled } from "../../ui/pics.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { vid, vidGetPixelRatio } from "../../platform/vid_state.ts";
import {
  HIT_PROXIMITY_GUN,
  IT_INVULNERABILITY,
  IT_KEY1,
  IT_SHOTGUN,
  RIT_LAVA_NAILGUN,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_HEALTH,
  STAT_SHELLS,
} from "./constants.ts";
import { sbarState } from "./status_bar_state.ts";
import { cl } from "../../client/session.ts";
import { quakeArgsState } from "./content.ts";
import { qcServices } from "../shared/qc_services.ts";
import type { ClientPic } from "../../game-api/game_module.ts";
import {
  _vid,
  fragsort,
  hipweapons,
  hsbItems,
  hsbWeapons,
  HUD_MODERN_CENTERAMMO,
  HUD_MODERN_SIDEAMMO,
  rsbItems,
  rsbWeapons,
  SBAR_HEIGHT,
  sbarAmmoPic,
  sbarArmorPic,
  sbarColorForMap,
  sbarDrawNumWith,
  sbarFacePic,
  sbarInventoryBarPic,
  sbarSortFrags,
  sbItems,
  sbPics,
  sbSigil,
  sbWeapons,
  scoreboardlines,
  scr_sbaralpha,
} from "./status_bar_common.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";

export const SBAR2_MARGIN_X = 16;
export const SBAR2_MARGIN_Y = 10;

/**
 * Ironwail CANVAS_SBAR2: CLAMP (1, scr_sbarscale, min (w / 400, h / 225)),
 * in physical pixels per canvas pixel. Deviation: scr_sbarscale 0 (Icaro's
 * automatic default) takes the UI scale, autoScale.
 * @see Ironwail Quake/gl_draw.c GL_SetCanvas
 */
export function sbar2CanvasScale(
  sbarscale: number,
  width: number,
  height: number,
  autoScale: number,
): number {
  const max = Math.min(width / 400, height / 225);
  const s = sbarscale > 0 ? sbarscale : autoScale;
  if (s < 1) return 1;
  return s > max ? max : s;
}

function sbar2SetCanvas() {
  const dpr = vidGetPixelRatio();
  drawSetCanvasScale(
    sbar2CanvasScale(
      scr_sbarscale.value,
      Math.floor(vid.width * dpr),
      Math.floor(vid.height * dpr),
      drawGetCanvasScale(0),
    ),
  );
}

function sbar2DrawPic(x: number, y: number, pic: ClientPic) {
  if (pic == null) return;
  qcServices.drawPic(x, y + 24, pic);
}

function sbar2DrawCharacter(x: number, y: number, num: number) {
  qcServices.drawCharacter(x, y + 24, num);
}

function sbar2DrawString(x: number, y: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    sbar2DrawCharacter(x + i * 8, y, str.charCodeAt(i));
  }
}

/**
 * Ironwail Sbar_DrawSmallNum: "%3i" of CLAMP (0, num, 999), small digits
 * @see Ironwail Quake/sbar.c Sbar_DrawSmallNum
 */
function sbar2DrawSmallNum(x: number, y: number, num: number) {
  const n = num > 0 ? (num < 999 ? Math.trunc(num) : 999) : 0;
  if (n >= 100) sbar2DrawCharacter(x, y, 18 + Math.trunc(n / 100));
  if (n >= 10) sbar2DrawCharacter(x + 8, y, 18 + Math.trunc(n / 10) % 10);
  sbar2DrawCharacter(x + 16, y, 18 + n % 10);
}

/**
 * Ironwail Draw_SubPic: the part of pic at (s, t), sw by th in texture
 * coordinates, drawn into w by h at (x, y), with alpha.
 * @see Ironwail Quake/gl_draw.c Draw_SubPic
 */
function sbar2DrawSubPic(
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
  if (pic == null) return;
  drawSubPicScaled(
    x,
    y,
    w,
    h,
    pic,
    s,
    t,
    sw,
    th,
    null,
    alpha > 0 ? (alpha < 1 ? alpha : 1) : 0,
  );
}

/** Ironwail's weapon flash frame: 0 owned, 1 active, 2-6 just picked up */
function sbar2FlashFrame(time: number, active: boolean) {
  const flashon = Math.floor((cl.time - time) * 10);
  if (flashon >= 10) return active ? 1 : 0;
  return (flashon % 5) + 2;
}

// Where the weapon column goes, for sbar2DrawColumnWeapon
let columnX = 0;
let columnY = 0;

function sbar2DrawColumnWeapon(row: number, pic: ClientPic, active: boolean) {
  sbar2DrawPic(columnX - (active ? 24 : 18), columnY - 16 * row, pic);
}

/**
 * The weapons the player has, as Sbar_DrawInventory2 picks them: draw gets
 * each one's row (0 to 6 the shotgun to the lightning gun, 7 and 8 hipnotic's
 * laser cannon and Mjolnir), its picture for this moment and whether it is the
 * one in hand.
 * @see Ironwail Quake/sbar.c Sbar_DrawInventory2
 */
export function sbarEachWeapon(
  draw: (row: number, pic: ClientPic, active: boolean) => void,
): void {
  for (let i = 0; i < 7; i++) {
    if ((cl.items & (IT_SHOTGUN << i)) === 0) continue;
    let active = cl.stats[STAT_ACTIVEWEAPON] === (IT_SHOTGUN << i);
    const flashon = sbar2FlashFrame(cl.itemGettime[i], active);
    let pic;
    if (
      quakeArgsState.rogue && i >= 2 &&
      cl.stats[STAT_ACTIVEWEAPON] === (RIT_LAVA_NAILGUN << (i - 2))
    ) {
      pic = rsbWeapons[i - 2]; // powered up weapon
      active = true;
    } else {
      pic = sbWeapons[flashon][i];
    }
    draw(i, pic, active);
    if (flashon > 1) sbarState.sbUpdates = 0; // force update to remove flash
  }

  if (!quakeArgsState.hipnotic) return;
  let grenadeflashing = false;
  for (let i = 0; i < 4; i++) {
    if ((cl.items & (1 << hipweapons[i])) === 0) continue;
    const active = cl.stats[STAT_ACTIVEWEAPON] === (1 << hipweapons[i]);
    const flashon = sbar2FlashFrame(cl.itemGettime[hipweapons[i]], active);
    if (i === 2) {
      // check grenade launcher
      if ((cl.items & HIT_PROXIMITY_GUN) !== 0 && flashon !== 0) {
        grenadeflashing = true;
        draw(4, hsbWeapons[flashon][2], active);
      }
    } else if (i === 3) {
      if ((cl.items & (IT_SHOTGUN << 4)) !== 0) {
        if (!grenadeflashing) {
          draw(4, hsbWeapons[flashon !== 0 ? flashon : 0][3], active);
        }
      } else {
        draw(4, hsbWeapons[flashon][4], active);
      }
    } else {
      draw(i + 7, hsbWeapons[flashon][i], active);
    }
    if (flashon > 1) sbarState.sbUpdates = 0; // force update to remove flash
  }
}

/**
 * The four ammo counts in a row, 192 by 10, its top left at (x, y)
 * @see Ironwail Quake/sbar.c Sbar_DrawInventory2
 */
export function sbar2DrawAmmoStrip(x: number, y: number): void {
  sbar2DrawSubPic(
    x,
    y,
    192,
    10,
    sbarInventoryBarPic(),
    0,
    0,
    192 / 320,
    10 / 24,
    scr_sbaralpha.value,
  );
  for (let i = 0; i < 4; i++) {
    sbar2DrawSmallNum(x + 10 + 48 * i, y - 24, cl.stats[STAT_SHELLS + i]);
  }
}

/**
 * Ironwail Sbar_DrawInventory2
 * @see Ironwail Quake/sbar.c Sbar_DrawInventory2
 */
function sbar2DrawInventory(style: number) {
  const right = _vid.width;
  const bottom = _vid.height;
  const full = scr_viewsize.value < 110;

  // weapons
  if (full) {
    let y = Math.floor((bottom - 148) * 0.5 + 16 * 7 * 0.5 + 0.5);
    if (quakeArgsState.hipnotic) y += 12; // move down a bit to accomodate the extra weapons
    columnX = right + 1;
    columnY = y;
    sbarEachWeapon(sbar2DrawColumnWeapon);
  }

  // ammo counts
  if (full) {
    const pic = sbarInventoryBarPic();
    if (style === HUD_MODERN_SIDEAMMO) {
      // right side, 2x2
      const ITEM_WIDTH = 52;
      const x = right - SBAR2_MARGIN_X - ITEM_WIDTH * 2;
      const y = bottom - SBAR2_MARGIN_Y - 60;
      for (let i = 0; i < 2; i++) {
        sbar2DrawSubPic(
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
        sbar2DrawSmallNum(
          x + 11 + ITEM_WIDTH * (i & 1),
          y - 10 * (i >> 1),
          cl.stats[STAT_SHELLS + i],
        );
      }
    } else {
      // bottom center, 4x1
      sbar2DrawAmmoStrip(Math.floor(right * 0.5 + 0.5) - 96, bottom - 9);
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
  if (quakeArgsState.hipnotic) {
    for (let i = 0; i < 2; i++) {
      if ((cl.items & (IT_KEY1 << i)) !== 0 && sbItems[i] !== null) {
        sbar2DrawPic(x, y + 6, sbItems[i]);
        y -= sbItems[i]!.height; // checked !== null above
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
      const time = cl.itemGettime[17 + i];
      //MED 01/04/97 changed keys
      if (!quakeArgsState.hipnotic || i > 1) {
        sbar2DrawPic(x, y, sbItems[i]);
        y -= 16;
      }
      if (time !== 0 && time > cl.time - 2) sbarState.sbUpdates = 0;
    }
  }

  if (full) {
    if (quakeArgsState.hipnotic) {
      for (let i = 0; i < 2; i++) {
        if ((cl.items & (1 << (24 + i))) !== 0) {
          const time = cl.itemGettime[24 + i];
          sbar2DrawPic(x, y, hsbItems[i]);
          y -= 16;
          if (time !== 0 && time > cl.time - 2) sbarState.sbUpdates = 0;
        }
      }
    }
    if (quakeArgsState.rogue) {
      for (let i = 0; i < 2; i++) {
        if ((cl.items & (1 << (29 + i))) !== 0) {
          const time = cl.itemGettime[29 + i];
          sbar2DrawPic(x, y, rsbItems[i]);
          y -= 16;
          if (time !== 0 && time > cl.time - 2) sbarState.sbUpdates = 0;
        }
      }
    }
  }
}

/**
 * Ironwail Sbar_DrawFrags2: the frag list down the left side
 * @see Ironwail Quake/sbar.c Sbar_DrawFrags2
 */
export function sbar2DrawFrags(minY = 40): void {
  if (cl.scores.length === 0) return;
  sbarSortFrags();

  const x = 0;
  let y = Math.floor(_vid.height * 0.25);
  y -= (scoreboardlines >> 2) << 3;
  if (y < minY) y = minY; // Icaro: below the touch HUD (status_bar_touch.ts)

  for (let i = 0; i < scoreboardlines; i++, y += 8) {
    const s = cl.scores[fragsort[i]];
    if (s == null || s.name == null || s.name.length === 0) continue;

    qcServices.drawFill(
      x + 6,
      y + 1,
      28,
      4,
      sbarColorForMap(s.colors & 0xf0),
    );
    qcServices.drawFill(
      x + 6,
      y + 5,
      28,
      3,
      sbarColorForMap((s.colors & 15) << 4),
    );

    // "%3i"
    const f = Math.trunc(s.frags);
    const neg = f < 0;
    const a = neg ? -f : f;
    for (let d = 0, v = a; d < 3; d++) {
      const cx = x + 24 - d * 8;
      if (d === 0 || v > 0) {
        sbar2DrawCharacter(cx, y - 24, 48 + v % 10);
        v = Math.trunc(v / 10);
      } else if (neg) {
        sbar2DrawCharacter(cx, y - 24, 45); // '-'
        break;
      }
    }

    // brackets
    if (fragsort[i] === cl.viewentity - 1) {
      sbar2DrawCharacter(x + 2, y - 24, 16);
      sbar2DrawCharacter(x + 28, y - 24, 17);
    }

    // name
    if (scr_viewsize.value < 110) sbar2DrawString(x + 40, y - 24, s.name);
  }
}

/**
 * Ironwail Sbar_DrawSigils: the runes flash in for three seconds after one is
 * picked up, and show with the scoreboard. Deviation: Icaro's client has no
 * cl.spawntime, so a level start doesn't show them as Ironwail's does.
 * @see Ironwail Quake/sbar.c Sbar_DrawSigils
 */
export function sbarDrawSigils(style: number): void {
  if (quakeArgsState.rogue || (cl.items & (15 << 28)) === 0) return;
  if (cl.stats[STAT_HEALTH] <= 0) return;

  let t = 0;
  for (let i = 0; i < 4; i++) {
    if ((cl.items & (1 << (28 + i))) !== 0) {
      const gettime = cl.itemGettime[28 + i];
      if (gettime > t) t = gettime;
    }
  }
  if (
    !sbarState.sbShowscores && (cl.time - t > 3 || scr_viewsize.value >= 120)
  ) {
    return;
  }

  const x = 160 - 32 / 2;
  let y;
  if (sbarState.sbShowscores) y = -20;
  else if (style === HUD_MODERN_CENTERAMMO) y = -8;
  else y = -4;
  sbar2DrawSubPic(
    x + ((_vid.width - 320) >> 1),
    y + _vid.height - SBAR_HEIGHT,
    32,
    16,
    sbPics.sbIbar,
    1 - 32 / 320,
    8 / 24,
    32 / 320,
    16 / 24,
    1,
  );

  for (let i = 0; i < 4; i++) {
    if ((cl.items & (1 << (28 + i))) === 0) continue;
    let a = cl.time - cl.itemGettime[28 + i];
    if (a < 0) a = 0;
    if (a >= 1) {
      a = 1;
    } else {
      a = 1 - Math.floor(Math.abs((a * 5) % 2 - 1) * 3 + 0.5) / 3;
    }
    sbar2DrawPicAlpha(x + i * 8, y, sbSigil[i], a);
  }
}

/** sbarDrawPicAlpha on the classic canvas, centred whatever the game type */
function sbar2DrawPicAlpha(
  x: number,
  y: number,
  pic: ClientPic,
  alpha: number,
) {
  if (pic == null) return;
  const oldAlpha = drawGetAlpha();
  drawSetAlpha(alpha > 0 ? alpha : 0);
  qcServices.drawPic(
    x + ((_vid.width - 320) >> 1),
    y + _vid.height - SBAR_HEIGHT,
    pic,
  );
  drawSetAlpha(oldAlpha);
}

/**
 * Ironwail Sbar_Draw, modern branch: the HUD itself, for hudstyle 1 and 2.
 * sbarDraw (status_bar.ts) calls it, and draws the scoreboard in its place.
 * @see Ironwail Quake/sbar.c Sbar_Draw
 */
export function sbar2Draw(style: number): void {
  sbar2SetCanvas();

  const invuln = (cl.items & IT_INVULNERABILITY) !== 0;
  const armor = invuln ? 666 : cl.stats[STAT_ARMOR];
  const health = cl.stats[STAT_HEALTH];

  let x = SBAR2_MARGIN_X;
  const y = _vid.height - SBAR2_MARGIN_Y - 48;
  sbar2DrawPic(x, y, sbarFacePic());
  sbarDrawNumWith(sbar2DrawPic, x + 32, y, health, 3, health <= 25 ? 1 : 0);

  if (armor > 0) {
    sbarDrawNumWith(
      sbar2DrawPic,
      x + 32,
      y - 24,
      armor,
      3,
      invuln || armor <= 25 ? 1 : 0,
    );
    sbar2DrawPic(x, y - 24, sbarArmorPic());
  }

  x = _vid.width - SBAR2_MARGIN_X - 24;
  const pic = sbarAmmoPic();
  if (pic !== null) {
    sbar2DrawPic(x, y, pic);
    x -= 32;
  }
  const ammo = cl.stats[STAT_AMMO];
  sbarDrawNumWith(sbar2DrawPic, x - 48, y, ammo, 3, ammo <= 10 ? 1 : 0);

  sbar2DrawInventory(style);
  if (cl.maxclients !== 1) sbar2DrawFrags();
  drawSetCanvasScale(scr_sbarscale.value); // back to CANVAS_SBAR
}

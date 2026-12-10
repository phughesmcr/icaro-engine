/// <reference lib="dom" />
// Origin: Ironwail Quake/sbar.c; Ironwail Quake/gl_draw.c
// the modern HUD (hudstyle 1 and 2):
// Sbar_Draw's modern branch, Sbar_DrawInventory2, Sbar_DrawFrags2,
// Sbar_DrawSigils and Sbar_DrawSmallNum; Draw_SubPic and CANVAS_SBAR2 are from
// Quake/gl_draw.c (Draw_SubPic, GL_SetCanvas).
//
// It is laid out on the whole screen (CANVAS_SBAR2), so the Sbar2_ helpers take
// canvas coordinates, with Ironwail's +24 on pics and characters (its
// Sbar_DrawPic). The scoreboard and the sigils stay on the classic status bar
// canvas.

import {
  Draw_GetCanvasScale,
  Draw_GetOverlayCanvas,
  Draw_SetCanvasScale,
} from "../../core/draw/gl_draw.ts";
import { scr_viewsize } from "../../core/draw/scr_state.ts";
import { vid, VID_GetPixelRatio } from "../../platform/vid_state.ts";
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
} from "./quakedef.ts";
import { sbar_state } from "./sbar_state.ts";
import { cl } from "../../core/client/client.ts";
import { quake_args_state } from "./content.ts";
import { qc_services } from "../shared/qc_services.ts";
import type { ClientPic } from "../../core/game/game_module.ts";
import {
  _vid,
  fragsort,
  hipweapons,
  hsb_items,
  hsb_weapons,
  HUD_MODERN_CENTERAMMO,
  HUD_MODERN_SIDEAMMO,
  rsb_items,
  rsb_weapons,
  sb_items,
  sb_pics,
  sb_sigil,
  sb_weapons,
  Sbar_AmmoPic,
  Sbar_ArmorPic,
  Sbar_ColorForMap,
  Sbar_DrawNumWith,
  Sbar_FacePic,
  SBAR_HEIGHT,
  Sbar_InventoryBarPic,
  Sbar_SortFrags,
  scoreboardlines,
  scr_sbaralpha,
} from "./sbar_common.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";

export const SBAR2_MARGIN_X = 16;
export const SBAR2_MARGIN_Y = 10;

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
): number {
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
    if (quake_args_state.hipnotic) y += 12; // move down a bit to accomodate the extra weapons

    for (let i = 0; i < 7; i++) {
      if ((cl.items & (IT_SHOTGUN << i)) === 0) continue;
      let active = cl.stats[STAT_ACTIVEWEAPON] === (IT_SHOTGUN << i);
      const flashon = Sbar2_FlashFrame(cl.itemGettime[i], active);
      let pic;
      if (
        quake_args_state.rogue && i >= 2 &&
        cl.stats[STAT_ACTIVEWEAPON] === (RIT_LAVA_NAILGUN << (i - 2))
      ) {
        pic = rsb_weapons[i - 2]; // powered up weapon
        active = true;
      } else {
        pic = sb_weapons[flashon][i];
      }
      Sbar2_DrawPic(x - (active ? 24 : 18), y - ROW_HEIGHT * i, pic);
      if (flashon > 1) sbar_state.sb_updates = 0; // force update to remove flash
    }

    if (quake_args_state.hipnotic) {
      let grenadeflashing = false;
      for (let i = 0; i < 4; i++) {
        if ((cl.items & (1 << hipweapons[i])) === 0) continue;
        const active = cl.stats[STAT_ACTIVEWEAPON] === (1 << hipweapons[i]);
        const flashon = Sbar2_FlashFrame(
          cl.itemGettime[hipweapons[i]],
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
        if (flashon > 1) sbar_state.sb_updates = 0; // force update to remove flash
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
  if (quake_args_state.hipnotic) {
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
      const time = cl.itemGettime[17 + i];
      //MED 01/04/97 changed keys
      if (!quake_args_state.hipnotic || i > 1) {
        Sbar2_DrawPic(x, y, sb_items[i]);
        y -= 16;
      }
      if (time !== 0 && time > cl.time - 2) sbar_state.sb_updates = 0;
    }
  }

  if (full) {
    if (quake_args_state.hipnotic) {
      for (let i = 0; i < 2; i++) {
        if ((cl.items & (1 << (24 + i))) !== 0) {
          const time = cl.itemGettime[24 + i];
          Sbar2_DrawPic(x, y, hsb_items[i]);
          y -= 16;
          if (time !== 0 && time > cl.time - 2) sbar_state.sb_updates = 0;
        }
      }
    }
    if (quake_args_state.rogue) {
      for (let i = 0; i < 2; i++) {
        if ((cl.items & (1 << (29 + i))) !== 0) {
          const time = cl.itemGettime[29 + i];
          Sbar2_DrawPic(x, y, rsb_items[i]);
          y -= 16;
          if (time !== 0 && time > cl.time - 2) sbar_state.sb_updates = 0;
        }
      }
    }
  }
}

/** Ironwail Sbar_DrawFrags2: the frag list down the left side */
function Sbar2_DrawFrags() {
  if (cl.scores.length === 0) return;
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
export function Sbar_DrawSigils(style: number): void {
  if (quake_args_state.rogue || (cl.items & (15 << 28)) === 0) return;
  if (cl.stats[STAT_HEALTH] <= 0) return;

  let t = 0;
  for (let i = 0; i < 4; i++) {
    if ((cl.items & (1 << (28 + i))) !== 0) {
      const gettime = cl.itemGettime[28 + i];
      if (gettime > t) t = gettime;
    }
  }
  if (
    !sbar_state.sb_showscores && (cl.time - t > 3 || scr_viewsize.value >= 120)
  ) {
    return;
  }

  const x = 160 - 32 / 2;
  let y;
  if (sbar_state.sb_showscores) y = -20;
  else if (style === HUD_MODERN_CENTERAMMO) y = -8;
  else y = -4;
  Sbar2_DrawSubPic(
    x + ((_vid.width - 320) >> 1),
    y + _vid.height - SBAR_HEIGHT,
    32,
    16,
    sb_pics.sb_ibar,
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

/**
 * Ironwail Sbar_Draw, modern branch: the HUD itself, for hudstyle 1 and 2.
 * Sbar_Draw (sbar.ts) calls it, and draws the scoreboard in its place.
 */
export function Sbar2_Draw(style: number): void {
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

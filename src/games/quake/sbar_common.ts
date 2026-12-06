// Origin: WinQuake/sbar.c; Ironwail Quake/sbar.c; Ironwail Quake/gl_screen.c
// What the classic status bar (sbar.ts, WinQuake sbar.c) and the modern HUD
// (sbar2.ts, Ironwail Quake/sbar.c) share: the HUD cvars, the loaded pics, the
// face, armour and ammo pickers, the frag sort and the big numbers. In C these
// are all in sbar.c. It imports neither bar, so they can't form a cycle.

import {
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
} from "../../core/client/gl_draw.ts";
import { URL_SAFE } from "../../platform/trust.ts";
import {
  HIT_LASER_CANNON_BIT,
  HIT_MJOLNIR_BIT,
  HIT_PROXIMITY_GUN_BIT,
  IT_ARMOR1,
  IT_ARMOR2,
  IT_ARMOR3,
  IT_CELLS,
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_NAILS,
  IT_QUAD,
  IT_ROCKETS,
  IT_SHELLS,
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
  STAT_HEALTH,
} from "./quakedef.ts";
import { sbar_state } from "./sbar_state.ts";
import { cl } from "../../core/client/client.ts";
import { com_args_state } from "../../core/com_args_state.ts";
import type { ClientPic } from "../../core/game_module.ts";

// STATUS BAR CONSTANTS

export const SBAR_HEIGHT = 24;
export const STAT_MINUS = 10; // num frame for '-' stats digit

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

// PICS, loaded by Sbar_Init (sbar.ts)

export const sb_nums: ClientPic[][] = [
  new Array(11).fill(null),
  new Array(11).fill(null),
];
/**
 * The pics Sbar_Init (sbar.ts) loads that both bars read and that are single
 * values in sbar.c; fields under the C names. draw_disc is gl_draw.ts's own
 * private pic, so sb_disc is a second load of it.
 */
export const sb_pics = {
  sb_ibar: null as ClientPic,
  sb_disc: null as ClientPic,
  sb_face_invis: null as ClientPic,
  sb_face_quad: null as ClientPic,
  sb_face_invuln: null as ClientPic,
  sb_face_invis_invuln: null as ClientPic,
};

export const sb_weapons: ClientPic[][] = [];
for (let i = 0; i < 7; i++) sb_weapons[i] = new Array(8).fill(null);

export const sb_ammo: ClientPic[] = new Array(4).fill(null);
export const sb_sigil: ClientPic[] = new Array(4).fill(null);
export const sb_armor: ClientPic[] = new Array(3).fill(null);
export const sb_items: ClientPic[] = new Array(32).fill(null);

export const sb_faces: ClientPic[][] = [];
for (let i = 0; i < 7; i++) sb_faces[i] = new Array(2).fill(null);

// Rogue mission pack
export const rsb_invbar: ClientPic[] = new Array(2).fill(null);
export const rsb_weapons: ClientPic[] = new Array(5).fill(null);
export const rsb_items: ClientPic[] = new Array(2).fill(null);
export const rsb_ammo: ClientPic[] = new Array(3).fill(null);

// Hipnotic mission pack
export const hsb_weapons: ClientPic[][] = [];
for (let i = 0; i < 7; i++) hsb_weapons[i] = new Array(5).fill(null);
export const hipweapons = [
  HIT_LASER_CANNON_BIT,
  HIT_MJOLNIR_BIT,
  4,
  HIT_PROXIMITY_GUN_BIT,
];
export const hsb_items: ClientPic[] = new Array(2).fill(null);

// Scoreboard state
export const fragsort = new Array(MAX_SCOREBOARD).fill(0);
export let scoreboardlines = 0;

// The virtual screen the status bar is laid out on (the UI canvas)
export const _vid = {
  get width() {
    return Draw_GetVirtualWidth();
  },
  get height() {
    return Draw_GetVirtualHeight();
  },
};

export function Sbar_SortFrags() {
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

export function Sbar_ColorForMap(m: number) {
  return m < 128 ? m + 8 : m + 8;
}

/** Ironwail Sbar_FacePic: the face for the current items and health */
export function Sbar_FacePic() {
  if (
    (cl.items & (IT_INVISIBILITY | IT_INVULNERABILITY)) ===
      (IT_INVISIBILITY | IT_INVULNERABILITY)
  ) {
    return sb_pics.sb_face_invis_invuln;
  }
  if (cl.items & IT_QUAD) return sb_pics.sb_face_quad;
  if (cl.items & IT_INVISIBILITY) return sb_pics.sb_face_invis;
  if (cl.items & IT_INVULNERABILITY) return sb_pics.sb_face_invuln;

  const health = cl.stats[STAT_HEALTH];
  let f = health >= 100 ? 4 : Math.floor(health / 20);
  if (f < 0) f = 0;
  if (f > 4) f = 4;

  // pain animation
  let anim = 0;
  if (cl.time <= cl.faceanimtime) {
    anim = 1;
    sbar_state.sb_updates = 0; // make sure the anim gets drawn over
  }
  return sb_faces[f][anim];
}

/** Ironwail Sbar_ArmorPic: the armour icon, the disc when invulnerable */
export function Sbar_ArmorPic() {
  if ((cl.items & IT_INVULNERABILITY) !== 0) return sb_pics.sb_disc;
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
export function Sbar_AmmoPic() {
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
export function Sbar_InventoryBarPic() {
  if (com_args_state.rogue) {
    return rsb_invbar[cl.stats[STAT_ACTIVEWEAPON] < RIT_LAVA_NAILGUN ? 1 : 0];
  }
  return sb_pics.sb_ibar;
}

/** Sbar_DrawNum through drawPic (the classic or the modern HUD's) */
export function Sbar_DrawNumWith(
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

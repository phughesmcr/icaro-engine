// Origin: WinQuake/sbar.c; Ironwail Quake/sbar.c; Ironwail Quake/gl_screen.c
// What the classic status bar (status_bar.ts, WinQuake sbar.c) and the modern HUD
// (status_bar_alt.ts, Ironwail Quake/sbar.c) share: the HUD cvars, the loaded pics, the
// face, armour and ammo pickers, the frag sort and the big numbers. In C these
// are all in sbar.c. It imports neither bar, so they can't form a cycle.

import { drawGetVirtualHeight, drawGetVirtualWidth } from "../../ui/canvas.ts";
import { URL_SAFE } from "../../platform/trust.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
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
} from "./constants.ts";
import { sbarState } from "./status_bar_state.ts";
import { MAX_SERVER_CLIENTS } from "../../sim/limits.ts";
import { cl } from "../../client/session.ts";
import { quakeArgsState } from "./content.ts";
import type { ClientPic } from "../../game-api/game_module.ts";

// STATUS BAR CONSTANTS

export const SBAR_HEIGHT = 24;
export const STAT_MINUS = 10; // num frame for '-' stats digit

// HUD CVARS
//
// gl_screen.c has these in Ironwail; they moved here with the HUD when
// gl_screen.ts split (phase 4B). status_hud.ts registers them.

// QuakeSpasm and Ironwail default scr_sbaralpha to 0.75: below 1 the status
// bar is translucent and drawn over a full-height view (scrCalcRefdef). Icaro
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
// 3 QuakeWorld. Defaults to 2, as Ironwail. 3 draws the classic bar here (the
// QW layout isn't ported). The touch HUD (touch_hud) replaces it on touch.
/** @see Ironwail Quake/gl_screen.c scr_hudstyle */
export const scr_hudstyle = {
  name: "hudstyle",
  string: "2",
  value: 2,
  archive: true,
  flags: URL_SAFE,
};
// Icaro: a HUD along the top for touch screens (status_bar_touch.ts), in place
// of hudstyle's while the player plays by touch. No reference has one.
export const touch_hud = {
  name: "touch_hud",
  string: "1",
  value: 1,
  archive: true,
};

/** Whether the touch HUD draws instead of hudstyle's */
export function sbarTouchHud(): boolean {
  return touchArea.active && touch_hud.value !== 0;
}

export const HUD_CLASSIC = 0;
export const HUD_MODERN_CENTERAMMO = 1;
export const HUD_MODERN_SIDEAMMO = 2;
export const HUD_QUAKEWORLD = 3;

/**
 * Ironwail SCR_HUDStyle_f: hudstyle as a style, CLAMP (0, val, 3).
 * @see Ironwail Quake/gl_screen.c SCR_HUDStyle_f
 */
export function scrHudStyle(): number {
  const val = Math.trunc(scr_hudstyle.value);
  if (!(val > 0)) return HUD_CLASSIC;
  return val < HUD_QUAKEWORLD ? val : HUD_QUAKEWORLD;
}

/** Whether the modern HUD (hudstyle 1 or 2) draws instead of the status bar */
export function scrModernHud(): boolean {
  const style = scrHudStyle();
  return style === HUD_MODERN_CENTERAMMO || style === HUD_MODERN_SIDEAMMO;
}

// PICS, loaded by sbarInit (status_bar.ts)

/** @see WinQuake/sbar.c sb_nums */
export const sbNums: ClientPic[][] = [
  new Array(11).fill(null),
  new Array(11).fill(null),
];
/**
 * The pics sbarInit (status_bar.ts) loads that both bars read and that are single
 * values in sbar.c; each field cites its C global. draw_disc is draw_init.ts's own
 * private pic, so sbDisc is a second load of it.
 */
export const sbPics = {
  /** @see WinQuake/sbar.c sb_ibar */
  sbIbar: null as ClientPic,
  sbDisc: null as ClientPic,
  /** @see WinQuake/sbar.c sb_face_invis */
  sbFaceInvis: null as ClientPic,
  /** @see WinQuake/sbar.c sb_face_quad */
  sbFaceQuad: null as ClientPic,
  /** @see WinQuake/sbar.c sb_face_invuln */
  sbFaceInvuln: null as ClientPic,
  /** @see WinQuake/sbar.c sb_face_invis_invuln */
  sbFaceInvisInvuln: null as ClientPic,
};

/** @see WinQuake/sbar.c sb_weapons */
export const sbWeapons: ClientPic[][] = [];
for (let i = 0; i < 7; i++) sbWeapons[i] = new Array(8).fill(null);

/** @see WinQuake/sbar.c sb_ammo */
export const sbAmmo: ClientPic[] = new Array(4).fill(null);
/** @see WinQuake/sbar.c sb_sigil */
export const sbSigil: ClientPic[] = new Array(4).fill(null);
/** @see WinQuake/sbar.c sb_armor */
export const sbArmor: ClientPic[] = new Array(3).fill(null);
/** @see WinQuake/sbar.c sb_items */
export const sbItems: ClientPic[] = new Array(32).fill(null);

/** @see WinQuake/sbar.c sb_faces */
export const sbFaces: ClientPic[][] = [];
for (let i = 0; i < 7; i++) sbFaces[i] = new Array(2).fill(null);

// Rogue mission pack
/** @see WinQuake/sbar.c rsb_invbar */
export const rsbInvbar: ClientPic[] = new Array(2).fill(null);
/** @see WinQuake/sbar.c rsb_weapons */
export const rsbWeapons: ClientPic[] = new Array(5).fill(null);
/** @see WinQuake/sbar.c rsb_items */
export const rsbItems: ClientPic[] = new Array(2).fill(null);
/** @see WinQuake/sbar.c rsb_ammo */
export const rsbAmmo: ClientPic[] = new Array(3).fill(null);

// Hipnotic mission pack
/** @see WinQuake/sbar.c hsb_weapons */
export const hsbWeapons: ClientPic[][] = [];
for (let i = 0; i < 7; i++) hsbWeapons[i] = new Array(5).fill(null);
export const hipweapons = [
  HIT_LASER_CANNON_BIT,
  HIT_MJOLNIR_BIT,
  4,
  HIT_PROXIMITY_GUN_BIT,
];
/** @see WinQuake/sbar.c hsb_items */
export const hsbItems: ClientPic[] = new Array(2).fill(null);

// Scoreboard state
export const fragsort = new Array(MAX_SCOREBOARD).fill(0);
export let scoreboardlines = 0;

// The virtual screen the status bar is laid out on (the UI canvas)
export const _vid = {
  get width() {
    return drawGetVirtualWidth();
  },
  get height() {
    return drawGetVirtualHeight();
  },
};

/** @see WinQuake/sbar.c Sbar_SortFrags */
export function sbarSortFrags(): void {
  // sort by frags
  scoreboardlines = 0;
  const maxclients = cl.maxclients || MAX_SERVER_CLIENTS;

  for (let i = 0; i < maxclients; i++) {
    if (
      i < cl.scores.length && cl.scores[i].name.length > 0
    ) {
      fragsort[scoreboardlines] = i;
      scoreboardlines++;
    }
  }

  // bubble sort by frags (descending)
  for (let i = 0; i < scoreboardlines; i++) {
    for (let j = 0; j < scoreboardlines - 1 - i; j++) {
      // scoreboardlines is 0 unless the loop above found cl.scores
      if (cl.scores[fragsort[j]].frags < cl.scores[fragsort[j + 1]].frags) {
        const k = fragsort[j];
        fragsort[j] = fragsort[j + 1];
        fragsort[j + 1] = k;
      }
    }
  }
}

/** @see WinQuake/sbar.c Sbar_ColorForMap */
export function sbarColorForMap(m: number): number {
  return m < 128 ? m + 8 : m + 8;
}

/**
 * Ironwail Sbar_FacePic: the face for the current items and health
 * @see Ironwail Quake/sbar.c Sbar_FacePic
 */
export function sbarFacePic(): ClientPic {
  if (
    (cl.items & (IT_INVISIBILITY | IT_INVULNERABILITY)) ===
      (IT_INVISIBILITY | IT_INVULNERABILITY)
  ) {
    return sbPics.sbFaceInvisInvuln;
  }
  if (cl.items & IT_QUAD) return sbPics.sbFaceQuad;
  if (cl.items & IT_INVISIBILITY) return sbPics.sbFaceInvis;
  if (cl.items & IT_INVULNERABILITY) return sbPics.sbFaceInvuln;

  const health = cl.stats[STAT_HEALTH];
  let f = health >= 100 ? 4 : Math.floor(health / 20);
  if (f < 0) f = 0;
  if (f > 4) f = 4;

  // pain animation
  let anim = 0;
  if (cl.time <= cl.faceanimtime) {
    anim = 1;
    sbarState.sbUpdates = 0; // make sure the anim gets drawn over
  }
  return sbFaces[f][anim];
}

/**
 * Ironwail Sbar_ArmorPic: the armour icon, the disc when invulnerable
 * @see Ironwail Quake/sbar.c Sbar_ArmorPic
 */
export function sbarArmorPic(): ClientPic {
  if ((cl.items & IT_INVULNERABILITY) !== 0) return sbPics.sbDisc;
  if (quakeArgsState.rogue) {
    if ((cl.items & RIT_ARMOR3) !== 0) return sbArmor[2];
    if ((cl.items & RIT_ARMOR2) !== 0) return sbArmor[1];
    if ((cl.items & RIT_ARMOR1) !== 0) return sbArmor[0];
  } else {
    if ((cl.items & IT_ARMOR3) !== 0) return sbArmor[2];
    if ((cl.items & IT_ARMOR2) !== 0) return sbArmor[1];
    if ((cl.items & IT_ARMOR1) !== 0) return sbArmor[0];
  }
  return null;
}

/**
 * Ironwail Sbar_AmmoPic: the icon of the current ammo type
 * @see Ironwail Quake/sbar.c Sbar_AmmoPic
 */
export function sbarAmmoPic(): ClientPic {
  if (quakeArgsState.rogue) {
    if ((cl.items & RIT_SHELLS) !== 0) return sbAmmo[0];
    if ((cl.items & RIT_NAILS) !== 0) return sbAmmo[1];
    if ((cl.items & RIT_ROCKETS) !== 0) return sbAmmo[2];
    if ((cl.items & RIT_CELLS) !== 0) return sbAmmo[3];
    if ((cl.items & RIT_LAVA_NAILS) !== 0) return rsbAmmo[0];
    if ((cl.items & RIT_PLASMA_AMMO) !== 0) return rsbAmmo[1];
    if ((cl.items & RIT_MULTI_ROCKETS) !== 0) return rsbAmmo[2];
  } else {
    if ((cl.items & IT_SHELLS) !== 0) return sbAmmo[0];
    if ((cl.items & IT_NAILS) !== 0) return sbAmmo[1];
    if ((cl.items & IT_ROCKETS) !== 0) return sbAmmo[2];
    if ((cl.items & IT_CELLS) !== 0) return sbAmmo[3];
  }
  return null;
}

/**
 * Ironwail Sbar_InventoryBarPic
 * @see Ironwail Quake/sbar.c Sbar_InventoryBarPic
 */
export function sbarInventoryBarPic(): ClientPic {
  if (quakeArgsState.rogue) {
    return rsbInvbar[cl.stats[STAT_ACTIVEWEAPON] < RIT_LAVA_NAILGUN ? 1 : 0];
  }
  return sbPics.sbIbar;
}

/**
 * sbarDrawNum through drawPic (the classic or the modern HUD's)
 * @see Ironwail Quake/sbar.c Sbar_DrawNum
 */
export function sbarDrawNumWith(
  drawPic: (x: number, y: number, pic: ClientPic) => void,
  x: number,
  y: number,
  num: number,
  digits: number,
  color: number,
): void {
  // Deviation (QuakeSpasm/Ironwail, not id): cap high values at 999 instead of
  // truncating to the rightmost digits. Negatives are not clamped there
  // either, so -1250 still shows its rightmost digits.
  // Sbar_itoa: integer to decimal, with a leading '-' for negatives
  const str = String(Math.min(999, Math.trunc(num)));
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

    drawPic(x, y, sbNums[color] ? sbNums[color][frame] : null);
    x += 24;
    ptr++;
  }
}

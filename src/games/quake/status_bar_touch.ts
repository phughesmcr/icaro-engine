// Origin: Icaro
// The touch HUD (touch_hud): Quake's status bar along the top, where thumbs
// don't cover it, clear of the touch buttons, as Icaro's own base game's HUD is
// (content/base/csqc/hud.qc HUD_Layout). The pictures and what each means are
// the status bar's.

import {
  drawGetAlpha,
  drawGetCanvasScale,
  drawSetAlpha,
  drawSetCanvasScale,
} from "../../ui/canvas.ts";
import { conState } from "../../console/console_state.ts";
import { scr_viewsize } from "../../client/cvars.ts";
import { cl } from "../../client/session.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import { vid } from "../../platform/vid_state.ts";
import type { ClientPic } from "../../game-api/game_module.ts";
import {
  IT_INVULNERABILITY,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_HEALTH,
} from "./constants.ts";
import { quakeArgsState } from "./content.ts";
import { qcServices } from "../shared/qc_services.ts";
import {
  _vid,
  hsbItems,
  rsbItems,
  sbarAmmoPic,
  sbarArmorPic,
  sbarDrawNumWith,
  sbarFacePic,
  sbItems,
  sbPics,
  sbSigil,
} from "./status_bar_common.ts";
import {
  sbar2DrawAmmoStrip,
  sbar2DrawFrags,
  sbarEachWeapon,
} from "./status_bar_alt.ts";
import { scr_sbarscale } from "../shared/hud_cvars.ts";

// Armour, health and ammo, each a picture and three digits, and two gaps
const GROUP = 96;
const GAP = 4;
export const TOUCH_HUD_WIDTH = GROUP * 3 + GAP * 2;
const MARGIN = 8;

// Armour and health, as one group
const STATS = GROUP * 2 + GAP;

/** Where the HUD's parts go (sbarTouchPlace) */
export interface TouchHudPlace {
  /** the top of both groups */
  top: number;
  /** the left of armour and health */
  statsX: number;
  /** the left of the ammo number */
  ammoX: number;
  /** what the rows under the ammo are flush with */
  edge: number;
  /** whether edge is their left side, not their right */
  alignLeft: boolean;
  /** whether health comes before armour, to be nearest the left corner */
  healthFirst: boolean;
}

const place: TouchHudPlace = {
  top: 0,
  statsX: 0,
  ammoX: 0,
  edge: 0,
  alignLeft: false,
  healthFirst: false,
};

/**
 * Lays the HUD across the top of a screen `screenW` wide: armour and health
 * beside the touch buttons, and ammo with its rows (`rows` wide) in the other
 * corner. Where the two don't fit, they are one block in that corner, under
 * the buttons if it has to be. `mirrored` is touch_lefthanded, whose buttons
 * are on the right; barLeft and barRight are both 0 while there are none.
 * Everything is in the canvas's units. Returns a reused object.
 */
export function sbarTouchPlace(
  screenW: number,
  rows: number,
  safeLeft: number,
  safeTop: number,
  safeRight: number,
  mirrored: boolean,
  barLeft: number,
  barRight: number,
  barBottom: number,
): TouchHudPlace {
  const near = safeLeft + MARGIN;
  const far = screenW - safeRight - MARGIN;
  const statsX = mirrored ?
    (barRight > 0 ? Math.min(far, barLeft - MARGIN) : far) - STATS :
    Math.max(near, barRight + MARGIN);
  const split = mirrored ?
    near + rows + MARGIN <= statsX :
    statsX + STATS + MARGIN <= far - rows;

  place.top = safeTop + MARGIN;
  place.alignLeft = mirrored;
  if (split) {
    place.statsX = statsX;
    place.edge = mirrored ? near : far;
    place.ammoX = mirrored ? near : far - GROUP;
    place.healthFirst = !mirrored;
    return place;
  }

  const left = mirrored ? near : far - TOUCH_HUD_WIDTH;
  const under = mirrored ?
    barRight > 0 && left + TOUCH_HUD_WIDTH + MARGIN > barLeft :
    left - MARGIN < barRight;
  if (under && barBottom > 0) {
    place.top = Math.max(place.top, barBottom + MARGIN / 2);
  }
  place.statsX = left;
  place.ammoX = left + STATS + GAP;
  place.edge = mirrored ? left : far;
  place.healthFirst = mirrored;
  return place;
}

// Where a row `width` wide starts
function rowX(width: number): number {
  return place.alignLeft ? place.edge : place.edge - width;
}

// A dark plate behind numbers, to read them against a bright sky
function drawPlate(x: number, y: number, width: number) {
  const alpha = drawGetAlpha();
  drawSetAlpha(0.4);
  qcServices.drawFill(x - 2, y - 2, width + 4, 28, 0);
  drawSetAlpha(alpha);
}

let weaponX = 0;
let weaponY = 0;

// As the status bar lays them out: 24 apart, hipnotic's two after the lightning gun
function drawWeapon(row: number, pic: ClientPic) {
  if (pic == null) return;
  const x = row < 7 ? row * 24 : 176 + (row - 7) * 24;
  qcServices.drawPic(weaponX + x, weaponY, pic);
}

let itemX = 0;
let itemY = 0;

function drawItem(bit: number, pic: ClientPic | null, width: number) {
  if ((cl.items & (1 << bit)) === 0 || pic == null) return;
  qcServices.drawPic(itemX, itemY, pic);
  itemX += width;
}

// Keys and powerups, then a mission pack's own, or the runes
function drawItems(y: number) {
  const rogue = quakeArgsState.rogue;
  const hipnotic = quakeArgsState.hipnotic;
  let width = 0;
  for (let bit = 17; bit < 23; bit++) {
    if ((cl.items & (1 << bit)) !== 0) width += 16;
  }
  if (hipnotic) {
    for (let bit = 24; bit < 26; bit++) {
      if ((cl.items & (1 << bit)) !== 0) width += 16;
    }
  }
  for (let bit = rogue ? 29 : 28; bit < (rogue ? 31 : 32); bit++) {
    if ((cl.items & (1 << bit)) !== 0) width += rogue ? 16 : 8;
  }

  itemX = rowX(width);
  itemY = y;
  for (let i = 0; i < 6; i++) drawItem(17 + i, sbItems[i], 16);
  if (hipnotic) {
    for (let i = 0; i < 2; i++) drawItem(24 + i, hsbItems[i], 16);
  }
  if (rogue) {
    for (let i = 0; i < 2; i++) drawItem(29 + i, rsbItems[i], 16);
  } else {
    for (let i = 0; i < 4; i++) drawItem(28 + i, sbSigil[i], 8);
  }
}

function drawPic(x: number, y: number, pic: ClientPic) {
  if (pic == null) return; // as sbarDrawPic: data may lack one
  qcServices.drawPic(x, y, pic);
}

// A picture and its number; nothing for a picture the data doesn't have
function drawGroup(x: number, y: number, pic: ClientPic | null, n: number) {
  if (pic != null) qcServices.drawPic(x, y, pic);
  sbarDrawNumWith(drawPic, x + 24, y, n, 3, n <= 25 ? 1 : 0);
}

/**
 * The touch HUD, drawn over the view. `ping` is deathmatch's readout, or null.
 * Messages start below it. Leaves the status bar's canvas current.
 */
export function sbarDrawTouch(ping: string | null): void {
  const upright = vid.height > vid.width;
  // An upright phone fits more units across each inch, so use more of them
  // (hud.qc HUD_Layout); the canvas never gets narrower than 320
  drawSetCanvasScale(
    drawGetCanvasScale(scr_sbarscale.value) * (upright ? 1.5 : 1),
  );
  const screenW = _vid.width;
  const unit = vid.width > 0 ? screenW / vid.width : 1; // units in a CSS pixel
  sbarTouchPlace(
    screenW,
    quakeArgsState.hipnotic ? 224 : 192,
    Math.ceil(touchArea.insetLeft * unit),
    Math.ceil(touchArea.insetTop * unit),
    Math.ceil(touchArea.insetRight * unit),
    touchArea.leftHanded,
    Math.floor(touchArea.barLeft * unit),
    Math.ceil(touchArea.barRight * unit),
    Math.ceil(touchArea.barBottom * unit),
  );
  const top = Math.floor(place.top);
  const statsX = Math.floor(place.statsX);
  const armorX = place.healthFirst ? statsX + GROUP + GAP : statsX;
  const healthX = place.healthFirst ? statsX : statsX + GROUP + GAP;

  // a number turns red when low, and invulnerability's armour always is
  const invuln = (cl.items & IT_INVULNERABILITY) !== 0;
  const armor = invuln ? 666 : cl.stats[STAT_ARMOR];
  const armorPic = invuln ? sbPics.sbDisc : armor > 0 ? sbarArmorPic() : null;
  if (armorPic === null) drawPlate(healthX, top, GROUP);
  else drawPlate(statsX, top, STATS);
  if (armorPic !== null) {
    qcServices.drawPic(armorX, top, armorPic);
    sbarDrawNumWith(
      drawPic,
      armorX + 24,
      top,
      armor,
      3,
      invuln || armor <= 25 ? 1 : 0,
    );
  }
  drawGroup(healthX, top, sbarFacePic(), cl.stats[STAT_HEALTH]);
  const ammoPic = sbarAmmoPic();
  if (ammoPic !== null) {
    const n = cl.stats[STAT_AMMO];
    const x = Math.floor(place.ammoX);
    drawPlate(x, top, GROUP);
    qcServices.drawPic(x, top, ammoPic);
    sbarDrawNumWith(drawPic, x + 24, top, n, 3, n <= 10 ? 1 : 0);
  }

  let y = top + 28;
  // viewsize 110 keeps the numbers and drops the inventory, as the bar does
  if (scr_viewsize.value < 110) {
    sbar2DrawAmmoStrip(rowX(192), y);
    y += 12;
    weaponX = rowX(quakeArgsState.hipnotic ? 224 : 192);
    weaponY = y;
    sbarEachWeapon(drawWeapon);
    y += 18;
    drawItems(y);
    y += 18;
  }

  if (ping !== null) {
    const x = rowX(ping.length * 8);
    for (let i = 0; i < ping.length; i++) {
      qcServices.drawCharacter(x + i * 8, y, ping.charCodeAt(i));
    }
    y += 10;
  }
  if (_vid.height > 0) conState.conHudTop = y * vid.height / _vid.height;

  if (cl.maxclients !== 1) sbar2DrawFrags(Math.ceil(y));
  drawSetCanvasScale(scr_sbarscale.value); // back to CANVAS_SBAR
}

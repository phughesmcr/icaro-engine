// Origin: Icaro
// The touch HUD (touch_hud): Quake's status bar as rows in a top corner, where
// thumbs don't cover it, at the far end of the row of touch buttons. Icaro's
// own base game does the same (content/base/csqc/hud.qc HUD_Layout). The
// pictures and what each means are the status bar's.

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

/** A HUD's row of numbers, and the rows under it (sbarTouchPlace) */
export interface TouchHudPlace {
  left: number;
  top: number;
  /** whether the HUD is in the left corner (touch_lefthanded's buttons) */
  onLeft: boolean;
}

const place: TouchHudPlace = { left: 0, top: 0, onLeft: false };

/**
 * Where a HUD `width` wide goes on a screen `screenW` wide: the top corner away
 * from the touch buttons, or under them where it doesn't fit beside them. With
 * no buttons (barLeft and barRight 0) it is the top right corner. Everything is
 * in the canvas's units. Returns a reused object.
 */
export function sbarTouchPlace(
  screenW: number,
  width: number,
  safeLeft: number,
  safeTop: number,
  safeRight: number,
  barLeft: number,
  barRight: number,
  barBottom: number,
): TouchHudPlace {
  const onLeft = barLeft + barRight > screenW;
  const left = onLeft ?
    safeLeft + MARGIN :
    screenW - safeRight - MARGIN - width;
  const under = onLeft ?
    left + width + MARGIN > barLeft :
    left - MARGIN < barRight;
  let top = safeTop + MARGIN;
  if (under && barBottom > 0) top = Math.max(top, barBottom + MARGIN / 2);
  place.left = left;
  place.top = top;
  place.onLeft = onLeft;
  return place;
}

// Where a row `width` wide starts: flush with the HUD's own corner
function rowX(width: number): number {
  return place.onLeft ? place.left : place.left + TOUCH_HUD_WIDTH - width;
}

let weaponX = 0;
let weaponY = 0;

// As the status bar lays them out: 24 apart, hipnotic's two after the lightning gun
function drawWeapon(row: number, pic: ClientPic) {
  if (pic === null) return;
  const x = row < 7 ? row * 24 : 176 + (row - 7) * 24;
  qcServices.drawPic(weaponX + x, weaponY, pic);
}

let itemX = 0;
let itemY = 0;

function drawItem(bit: number, pic: ClientPic | null, width: number) {
  if ((cl.items & (1 << bit)) === 0 || pic === null) return;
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
  qcServices.drawPic(x, y, pic);
}

// A picture and its number; nothing for a picture the data doesn't have
function drawGroup(x: number, y: number, pic: ClientPic | null, n: number) {
  if (pic !== null) qcServices.drawPic(x, y, pic);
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
    TOUCH_HUD_WIDTH,
    Math.ceil(touchArea.insetLeft * unit),
    Math.ceil(touchArea.insetTop * unit),
    Math.ceil(touchArea.insetRight * unit),
    touchArea.barLeft * unit,
    touchArea.barRight * unit,
    touchArea.barBottom * unit,
  );
  const left = Math.floor(place.left);
  const top = Math.floor(place.top);

  // armour, health, ammo: the status bar's order; a number turns red when low
  const invuln = (cl.items & IT_INVULNERABILITY) !== 0;
  const armor = invuln ? 666 : cl.stats[STAT_ARMOR];
  const armorPic = invuln ? sbPics.sbDisc : armor > 0 ? sbarArmorPic() : null;
  // a dark plate, to read the numbers against a bright sky
  const plate = armorPic !== null ? left : left + GROUP + GAP;
  const alpha = drawGetAlpha();
  drawSetAlpha(0.4);
  qcServices.drawFill(
    plate - 2,
    top - 2,
    left + TOUCH_HUD_WIDTH - plate + 4,
    28,
    0,
  );
  drawSetAlpha(alpha);

  if (armorPic !== null) {
    qcServices.drawPic(left, top, armorPic);
    sbarDrawNumWith(
      drawPic,
      left + 24,
      top,
      armor,
      3,
      invuln || armor <= 25 ? 1 : 0,
    );
  }
  drawGroup(
    left + GROUP + GAP,
    top,
    sbarFacePic(),
    cl.stats[STAT_HEALTH],
  );
  const ammoPic = sbarAmmoPic();
  if (ammoPic !== null) {
    const n = cl.stats[STAT_AMMO];
    const x = left + (GROUP + GAP) * 2;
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

  if (cl.maxclients !== 1) sbar2DrawFrags();
  drawSetCanvasScale(scr_sbarscale.value); // back to CANVAS_SBAR
}

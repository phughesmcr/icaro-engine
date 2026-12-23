// Origin: WinQuake/menu.c; Ironwail Quake/menu.c; Ironwail Quake/gl_screen.c; Ironwail Quake/gl_draw.c
// what the menu screens draw with
// Also where a row is under the mouse or a finger, for the screens' rowAt.

import { URL_SAFE } from "../../platform/trust.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";
import { touchArea } from "../../platform/ports/touch_port.ts";
import { vidGetPixelRatio } from "../../platform/vid_state.ts";
import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "../canvas.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import type { ClientPic } from "../../game-api/game_module.ts";
import { BOTTOM_RANGE, TOP_RANGE } from "../../render/frontend/refdef.ts";

// The virtual screen the menus are laid out on (the UI canvas)
export const _vid = {
  get width() {
    return drawGetVirtualWidth();
  },
  get height() {
    return drawGetVirtualHeight();
  },
};

// Ironwail (gl_screen.c) menu scale, in physical pixels per 320x200 pixel.
// Deviation: Ironwail defaults it to 1; 0 here keeps the automatic UI
// scale, as scr_sbarscale and scr_conscale do (screen/cvars.ts).
export const scr_menuscale = {
  name: "scr_menuscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Ironwail GL_SetCanvas( CANVAS_MENU ): CLAMP( 1, scr_menuscale, the most
 * that fits 320x200 ), for drawSetCanvasScale. 0 is the automatic scale.
 *
 * Deviation (web-only): while the menu takes taps (touchMenuShown), the scale
 * is the most that fits, whatever scr_menuscale says: a smaller menu only
 * shrinks what a finger taps, and a game's config may set a size meant for a
 * desktop (LibreQuake sets 3). A 740x360 phone at DPR 2 gets 3.6, not the
 * whole-number UI scale's 3.
 */
export function mMenuCanvasScale(): number {
  const touchFit = touchMenuShown();
  if (!touchFit && !(scr_menuscale.value > 0)) {
    return 0;
  }

  // scale 1: the virtual screen is the physical one
  drawSetCanvasScale(1);
  const max = Math.min(
    drawGetVirtualWidth() / 320,
    drawGetVirtualHeight() / 200,
  );
  drawSetCanvasScale(0);

  const s = touchFit ? max : scr_menuscale.value;
  return s < 1 ? 1 : (s > max ? max : s);
}

/** A big row's height in menu units: 43 CSS px on a 740x360 phone */
export const M_BIG_ROW = 24;
const FINGER = 44; // CSS px
const SYS_BAR = 60; // CSS px down to the bottom of the Back / keyboard bar

/**
 * What a menu can use, in menu units. A tap outside top to bottom goes back;
 * an upright phone has room above and below the 320x200 box.
 */
export const menuRoom = { row: M_BIG_ROW, height: 200, top: 0, bottom: 200 };

/** mMenuCanvasScale, for a menu about to be drawn or hit: sizes menuRoom too */
export function mMeasureMenu(): number {
  const scale = mMenuCanvasScale();
  menuRoom.row = M_BIG_ROW;
  menuRoom.height = 200;
  if (touchMenuShown()) {
    const css = scale / vidGetPixelRatio(); // CSS px in a menu unit
    const edge = SYS_BAR + Math.max(touchArea.insetTop, touchArea.insetBottom);
    drawSetCanvasScale(scale);
    const height = Math.floor(drawGetVirtualHeight() - 2 * edge / css);
    drawSetCanvasScale(0);
    menuRoom.row = Math.max(M_BIG_ROW, Math.floor(FINGER / css));
    menuRoom.height = Math.max(200, height);
  }
  return scale;
}

// DRAWING HELPERS

/**
 * Draws one solid graphics character
 * @see WinQuake/menu.c M_DrawCharacter
 */
export function mDrawCharacter(cx: number, line: number, num: number): void {
  qcServices.drawCharacter(
    cx + ((_vid.width - 320) >> 1),
    line + ((_vid.height - 200) >> 1),
    num,
  );
}

/** @see WinQuake/menu.c M_Print */
export function mPrint(cx: number, cy: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    mDrawCharacter(cx, cy, str.charCodeAt(i) + 128);
    cx += 8;
  }
}

/** @see WinQuake/menu.c M_PrintWhite */
export function mPrintWhite(cx: number, cy: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    mDrawCharacter(cx, cy, str.charCodeAt(i));
    cx += 8;
  }
}

/** Not in C: a box in a palette colour */
export function mFill(
  x: number,
  y: number,
  w: number,
  h: number,
  color: number,
): void {
  qcServices.drawFill(
    x + ((_vid.width - 320) >> 1),
    y + ((_vid.height - 200) >> 1),
    w,
    h,
    color,
  );
}

/** @see WinQuake/menu.c M_DrawTransPic */
export function mDrawTransPic(x: number, y: number, pic: ClientPic): void {
  if (pic !== null) {
    qcServices.drawTransPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
    );
  }
}

/** Part of a pic: the whole width of its rows, unless srcX and srcW are given */
export function mDrawSubPic(
  x: number,
  y: number,
  pic: ClientPic,
  srcY: number,
  srcH: number,
  srcX = 0,
  srcW: number = pic !== null ? pic.width : 0,
): void {
  if (pic !== null) {
    qcServices.drawSubPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      srcY,
      srcH,
      srcX,
      srcW,
    );
  }
}

const PIC_ROW = 20; // pixels from one row of a picture of rows to the next

/**
 * Draws one row of a picture that holds a menu's rows (gfx/mainmenu.lmp), with
 * a line of text at y in its middle; the text when the picture has no such row.
 */
export function mDrawPicRow(
  y: number,
  pic: ClientPic,
  row: number,
  text: string,
): void {
  const top = row * PIC_ROW;
  if (pic === null || pic.height < top + PIC_ROW) {
    mPrint(74, y, text);
    return;
  }
  mDrawSubPic(72, y - 6, pic, top, PIC_ROW);
}

/** The menu cursor at a row of text */
export function mDrawCursor(x: number, y: number): void {
  mDrawCharacter(x, y, 12 + ((Math.floor(hostTiming.realtime * 4)) & 1));
}

/** The menu cursor at a row of pictures, whose middle line of text is at y */
export function mDrawDot(y: number): void {
  const f = Math.floor(hostTiming.hostTime * 10) % 6;
  mDrawTransPic(
    54,
    y - 6,
    qcServices.drawCachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

/** @see WinQuake/menu.c M_DrawPic */
export function mDrawPic(x: number, y: number, pic: ClientPic): void {
  if (pic !== null) {
    qcServices.drawPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
    );
  }
}

/** @see WinQuake/menu.c M_DrawTransPicTranslate */
export function mDrawTransPicTranslate(
  x: number,
  y: number,
  pic: ClientPic,
): void {
  if (pic != null) {
    qcServices.drawTransPicTranslate(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      translationTable,
    );
  }
}

/** @see WinQuake/menu.c M_DrawTextBox */
export function mDrawTextBox(
  x: number,
  y: number,
  width: number,
  lines: number,
): void {
  let cx, cy, n;
  let p;

  // draw left side
  cx = x;
  cy = y;
  p = qcServices.drawCachePic("gfx/box_tl.lmp");
  mDrawTransPic(cx, cy, p);
  p = qcServices.drawCachePic("gfx/box_ml.lmp");
  for (n = 0; n < lines; n++) {
    cy += 8;
    mDrawTransPic(cx, cy, p);
  }

  p = qcServices.drawCachePic("gfx/box_bl.lmp");
  mDrawTransPic(cx, cy + 8, p);

  // draw middle
  cx += 8;
  while (width > 0) {
    cy = y;
    p = qcServices.drawCachePic("gfx/box_tm.lmp");
    mDrawTransPic(cx, cy, p);
    p = qcServices.drawCachePic("gfx/box_mm.lmp");
    for (n = 0; n < lines; n++) {
      cy += 8;
      if (n === 1) {
        p = qcServices.drawCachePic("gfx/box_mm2.lmp");
      }
      mDrawTransPic(cx, cy, p);
    }

    p = qcServices.drawCachePic("gfx/box_bm.lmp");
    mDrawTransPic(cx, cy + 8, p);
    width -= 2;
    cx += 16;
  }

  // draw right side
  cy = y;
  p = qcServices.drawCachePic("gfx/box_tr.lmp");
  mDrawTransPic(cx, cy, p);
  p = qcServices.drawCachePic("gfx/box_mr.lmp");
  for (n = 0; n < lines; n++) {
    cy += 8;
    mDrawTransPic(cx, cy, p);
  }

  p = qcServices.drawCachePic("gfx/box_br.lmp");
  mDrawTransPic(cx, cy + 8, p);
}

// TRANSLATION TABLE (for player color)

const identityTable = new Uint8Array(256);
const translationTable = new Uint8Array(256);

/** @see WinQuake/menu.c M_BuildTranslationTable */
export function mBuildTranslationTable(top: number, bottom: number): void {
  for (let j = 0; j < 256; j++) {
    identityTable[j] = j;
  }

  translationTable.set(identityTable);

  if (top < 128) {
    for (let j = 0; j < 16; j++) {
      translationTable[TOP_RANGE + j] = identityTable[top + j];
    }
  } else {
    for (let j = 0; j < 16; j++) {
      translationTable[TOP_RANGE + j] = identityTable[top + 15 - j];
    }
  }

  if (bottom < 128) {
    for (let j = 0; j < 16; j++) {
      translationTable[BOTTOM_RANGE + j] = identityTable[bottom + j];
    }
  } else {
    for (let j = 0; j < 16; j++) {
      translationTable[BOTTOM_RANGE + j] = identityTable[bottom + 15 - j];
    }
  }
}

// SLIDERS AND CHECKBOXES

const SLIDER_RANGE = 10;

/** @see WinQuake/menu.c M_DrawSlider */
export function mDrawSlider(x: number, y: number, range: number): void {
  if (range < 0) {
    range = 0;
  }
  if (range > 1) {
    range = 1;
  }

  mDrawCharacter(x - 8, y, 128);
  for (let i = 0; i < SLIDER_RANGE; i++) {
    mDrawCharacter(x + i * 8, y, 129);
  }
  mDrawCharacter(x + SLIDER_RANGE * 8, y, 130);
  mDrawCharacter(x + Math.floor((SLIDER_RANGE - 1) * 8 * range), y, 131);
}

/** @see WinQuake/menu.c M_DrawCheckbox */
export function mDrawCheckbox(
  x: number,
  y: number,
  on: boolean,
): void {
  if (on) {
    mPrint(x, y, "on");
  } else {
    mPrint(x, y, "off");
  }
}

/** @see Ironwail Quake/menu.c M_DrawEllipsisBar */
export function mDrawEllipsisBar(x: number, y: number, cols: number): void {
  while (cols > 0) {
    mDrawCharacter(x, y, 46 | 128); // '.'
    cols -= 2;
    x += 16;
  }
}

// Row of an evenly spaced list under menu y, or -1
export function mRowAt(
  vy: number,
  top: number,
  height: number,
  count: number,
): number {
  if (vy < top || vy >= top + count * height) {
    return -1;
  }
  return Math.floor((vy - top) / height);
}

// Row of a cursor table (setup, game options) under menu y, or -1
export function mTableRowAt(
  vy: number,
  table: readonly number[],
  count: number,
): number {
  for (let i = 0; i < count; i++) {
    if (vy >= table[i] - 4 && vy < table[i] + 12) {
      return i;
    }
  }

  return -1;
}

// Sliders are drawn at x=220 (end caps at 212 and 300); the thumb moves over
// 72px. Taps from the left cap on map to a position along it.
export const SLIDER_TAP_LEFT = 208;

export function mSliderTapFraction(vx: number): number {
  return Math.min(Math.max((vx - 220) / ((SLIDER_RANGE - 1) * 8), 0), 1);
}

// Origin: WinQuake/menu.c; Ironwail Quake/menu.c; Ironwail Quake/gl_screen.c; Ironwail Quake/gl_draw.c
// what the menu screens draw with
// Also where a row is under the mouse or a finger, for the screens' rowAt.

import { URL_SAFE } from "../../platform/trust.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";
import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
  drawSetCanvasScale,
} from "../canvas.ts";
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

export function mDrawSubPic(
  x: number,
  y: number,
  pic: ClientPic,
  srcY: number,
  srcH: number,
): void {
  if (pic !== null) {
    qcServices.drawSubPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      srcY,
      srcH,
    );
  }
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

// Row of an evenly spaced list under menu y, or -1. Within slack units
// above or below the list, the nearest end row.
export function mRowAt(
  vy: number,
  top: number,
  height: number,
  count: number,
  slack = 0,
): number {
  if (count <= 0) {
    return -1;
  }
  const bottom = top + count * height;
  if (vy < top) {
    return vy >= top - slack ? 0 : -1;
  }
  if (vy >= bottom) {
    return vy < bottom + slack ? count - 1 : -1;
  }
  return Math.floor((vy - top) / height);
}

// BIG ROWS
//
// Web-only: a list with rows tall enough for a finger. A list too long for the
// screen scrolls with its cursor and gets a "More" button under it.

/** A big row's height in menu units: 43 CSS px on a 740x360 phone */
export const M_BIG_ROW = 24;
const BIG_ROWS_FIT = 7; // under a title, with no "More" button
const BIG_X = 52; // clear of the plaque
const BIG_W = 260;

/** How many of count big rows show at once */
export function mBigRowsShown(count: number): number {
  return count <= BIG_ROWS_FIT ? count : BIG_ROWS_FIT - 1;
}

/** The first row shown: first, moved no further than it takes to show cursor */
export function mBigRowsFirst(
  first: number,
  cursor: number,
  count: number,
): number {
  const shown = mBigRowsShown(count);
  if (cursor < first) first = cursor;
  else if (cursor >= first + shown) first = cursor - shown + 1;
  return Math.max(0, Math.min(first, count - shown));
}

/** The first row after a tap on "More": the next lot, or the top again */
export function mBigRowsNext(first: number, count: number): number {
  const shown = mBigRowsShown(count);
  return first + shown >= count ? 0 : Math.min(first + shown, count - shown);
}

/** The row (of count, scrolled to first) under menu y, or -1 */
export function mBigRowAt(
  vy: number,
  top: number,
  first: number,
  count: number,
): number {
  const row = mRowAt(vy, top, M_BIG_ROW, mBigRowsShown(count));
  return row < 0 ? -1 : first + row;
}

/** The block behind one big row, whose text goes 8 units under y */
export function mDrawBigRow(y: number): void {
  mFill(BIG_X, y + 1, BIG_W, M_BIG_ROW - 2, 0);
}

/** Whether menu y is on the "More" button of a list that has one */
export function mBigMoreAt(vy: number, top: number, count: number): boolean {
  const shown = mBigRowsShown(count);
  return shown < count && vy >= top + shown * M_BIG_ROW;
}

/** The "More" button under a list too long to show at once */
export function mDrawBigMore(top: number, first: number, count: number): void {
  const shown = mBigRowsShown(count);
  if (shown >= count) return;
  const y = top + shown * M_BIG_ROW;
  const label = first + shown >= count ? "Back to the top" : "More...";
  mDrawBigRow(y);
  mPrintWhite(BIG_X + ((BIG_W - label.length * 8) >> 1), y + 8, label);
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

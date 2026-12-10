// Origin: WinQuake/menu.c; Ironwail Quake/menu.c; Ironwail Quake/gl_screen.c; Ironwail Quake/gl_draw.c
// what the menu screens draw with
// Also where a row is under the mouse or a finger, for the screens' rowAt.

import { URL_SAFE } from "../../../platform/trust.ts";
import { Touch_MenuShown } from "../../../platform/ports/input_port.ts";
import {
  Draw_GetVirtualHeight,
  Draw_GetVirtualWidth,
  Draw_SetCanvasScale,
} from "../../../core/draw/gl_draw.ts";
import { qc_services } from "../qc_services.ts";
import type { ClientPic } from "../../../core/game/game_module.ts";

// The virtual screen the menus are laid out on (the UI canvas)
export const _vid = {
  get width() {
    return Draw_GetVirtualWidth();
  },
  get height() {
    return Draw_GetVirtualHeight();
  },
};

// Ironwail (gl_screen.c) menu scale, in physical pixels per 320x200 pixel.
// Deviation: Ironwail defaults it to 1; 0 here keeps the automatic UI
// scale, as scr_sbarscale and scr_conscale do (gl_screen.ts).
export const scr_menuscale = {
  name: "scr_menuscale",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};

/**
 * Ironwail GL_SetCanvas( CANVAS_MENU ): CLAMP( 1, scr_menuscale, the most
 * that fits 320x200 ), for Draw_SetCanvasScale. 0 is the automatic scale.
 *
 * Deviation (web-only, docs/mobile-roadmap.md B3): while the menu takes
 * taps (Touch_MenuShown), the automatic scale is the most that fits rather
 * than the whole-number UI scale. A 740x360 phone at DPR 2 gets 3.6
 * instead of 3, so menu rows are a fifth taller under the finger.
 */
export function M_MenuCanvasScale(): number {
  const touchFit = !(scr_menuscale.value > 0);
  if (touchFit && !Touch_MenuShown()) {
    return 0;
  }

  // scale 1: the virtual screen is the physical one
  Draw_SetCanvasScale(1);
  const max = Math.min(
    Draw_GetVirtualWidth() / 320,
    Draw_GetVirtualHeight() / 200,
  );
  Draw_SetCanvasScale(0);

  const s = touchFit ? max : scr_menuscale.value;
  return s < 1 ? 1 : (s > max ? max : s);
}

// DRAWING HELPERS

/** Draws one solid graphics character */
export function M_DrawCharacter(cx: number, line: number, num: number): void {
  qc_services.Draw_Character(
    cx + ((_vid.width - 320) >> 1),
    line + ((_vid.height - 200) >> 1),
    num,
  );
}

export function M_Print(cx: number, cy: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    M_DrawCharacter(cx, cy, str.charCodeAt(i) + 128);
    cx += 8;
  }
}

export function M_PrintWhite(cx: number, cy: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    M_DrawCharacter(cx, cy, str.charCodeAt(i));
    cx += 8;
  }
}

export function M_DrawTransPic(x: number, y: number, pic: ClientPic): void {
  if (pic !== null) {
    qc_services.Draw_TransPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
    );
  }
}

export function M_DrawSubPic(
  x: number,
  y: number,
  pic: ClientPic,
  srcY: number,
  srcH: number,
): void {
  if (pic !== null) {
    qc_services.Draw_SubPic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      srcY,
      srcH,
    );
  }
}

export function M_DrawPic(x: number, y: number, pic: ClientPic): void {
  if (pic !== null) {
    qc_services.Draw_Pic(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
    );
  }
}

export function M_DrawTransPicTranslate(
  x: number,
  y: number,
  pic: ClientPic,
): void {
  if (pic != null) {
    qc_services.Draw_TransPicTranslate(
      x + ((_vid.width - 320) >> 1),
      y + ((_vid.height - 200) >> 1),
      pic,
      translationTable,
    );
  }
}

export function M_DrawTextBox(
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
  p = qc_services.Draw_CachePic("gfx/box_tl.lmp");
  M_DrawTransPic(cx, cy, p);
  p = qc_services.Draw_CachePic("gfx/box_ml.lmp");
  for (n = 0; n < lines; n++) {
    cy += 8;
    M_DrawTransPic(cx, cy, p);
  }

  p = qc_services.Draw_CachePic("gfx/box_bl.lmp");
  M_DrawTransPic(cx, cy + 8, p);

  // draw middle
  cx += 8;
  while (width > 0) {
    cy = y;
    p = qc_services.Draw_CachePic("gfx/box_tm.lmp");
    M_DrawTransPic(cx, cy, p);
    p = qc_services.Draw_CachePic("gfx/box_mm.lmp");
    for (n = 0; n < lines; n++) {
      cy += 8;
      if (n === 1) {
        p = qc_services.Draw_CachePic("gfx/box_mm2.lmp");
      }
      M_DrawTransPic(cx, cy, p);
    }

    p = qc_services.Draw_CachePic("gfx/box_bm.lmp");
    M_DrawTransPic(cx, cy + 8, p);
    width -= 2;
    cx += 16;
  }

  // draw right side
  cy = y;
  p = qc_services.Draw_CachePic("gfx/box_tr.lmp");
  M_DrawTransPic(cx, cy, p);
  p = qc_services.Draw_CachePic("gfx/box_mr.lmp");
  for (n = 0; n < lines; n++) {
    cy += 8;
    M_DrawTransPic(cx, cy, p);
  }

  p = qc_services.Draw_CachePic("gfx/box_br.lmp");
  M_DrawTransPic(cx, cy + 8, p);
}

// TRANSLATION TABLE (for player color)

const TOP_RANGE = 16;
const BOTTOM_RANGE = 96;

const identityTable = new Uint8Array(256);
const translationTable = new Uint8Array(256);

export function M_BuildTranslationTable(top: number, bottom: number): void {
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

export function M_DrawSlider(x: number, y: number, range: number): void {
  if (range < 0) {
    range = 0;
  }
  if (range > 1) {
    range = 1;
  }

  M_DrawCharacter(x - 8, y, 128);
  for (let i = 0; i < SLIDER_RANGE; i++) {
    M_DrawCharacter(x + i * 8, y, 129);
  }
  M_DrawCharacter(x + SLIDER_RANGE * 8, y, 130);
  M_DrawCharacter(x + Math.floor((SLIDER_RANGE - 1) * 8 * range), y, 131);
}

export function M_DrawCheckbox(
  x: number,
  y: number,
  on: boolean,
): void {
  if (on) {
    M_Print(x, y, "on");
  } else {
    M_Print(x, y, "off");
  }
}

export function M_DrawEllipsisBar(x: number, y: number, cols: number): void {
  while (cols > 0) {
    M_DrawCharacter(x, y, 46 | 128); // '.'
    cols -= 2;
    x += 16;
  }
}

// Row of an evenly spaced list under menu y, or -1. Within slack units
// above or below the list, the nearest end row.
export function M_RowAt(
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

// Row of a cursor table (setup, game options) under menu y, or -1
export function M_TableRowAt(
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

export function M_SliderTapFraction(vx: number): number {
  return Math.min(Math.max((vx - 220) / ((SLIDER_RANGE - 1) * 8), 0), 1);
}

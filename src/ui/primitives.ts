// Origin: WinQuake/gl_draw.c; Ironwail Quake/gl_draw.c; FTEQW engine/client/pr_csqc.c
// Fills, the tile clear, the loading disc and the CSQC program's shapes
// The CSQC functions follow Ironwail (3fa96fe) Quake/gl_draw.c and pr_cmds.c

import type { GLPic } from "../platform/ports/render_port.ts";
import {
  D2D_WHITE,
  d2dDrawFan,
  d2dDrawImage,
  d2dDrawLine,
  d2dDrawRotImage,
  d2dFillRect,
  d2dRGBA,
  d2dSetAlpha,
  d2dSetBlend,
} from "./draw2d.ts";
import { D2D_BLEND_ALPHA } from "../platform/ports/draw_flags.ts";
import {
  _curAlpha,
  _exColor,
  _sbarChanged,
  _vid,
  hostBasepal,
} from "./canvas.ts";
import { drawBacktile, drawDisc } from "./draw_init.ts";
import { drawPic } from "./pics.ts";

/**
 * This repeats a 64*64 tile graphic to fill the screen around a sized down
 * refresh window. The tile starts at the screen's top left, and its quads are
 * cut at the rectangle's edges.
 * @see WinQuake/gl_draw.c Draw_TileClear
 */
export function drawTileClear(
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const tile = drawBacktile !== null ? drawBacktile.image : undefined;
  if (tile === undefined) {
    d2dFillRect(x, y, w, h, d2dRGBA(0x20, 0x20, 0x20, 255));
    return;
  }

  const tw = tile.width;
  const th = tile.height;
  if (!(w > 0 && h > 0 && tw > 0 && th > 0)) return;

  const x1 = x + w;
  const y1 = y + h;
  for (let ty = Math.floor(y / th) * th; ty < y1; ty += th) {
    const top = ty < y ? y : ty;
    const bottom = ty + th > y1 ? y1 : ty + th;
    for (let tx = Math.floor(x / tw) * tw; tx < x1; tx += tw) {
      const left = tx < x ? x : tx;
      const right = tx + tw > x1 ? x1 : tx + tw;
      d2dDrawImage(
        tile,
        left - tx,
        top - ty,
        right - left,
        bottom - top,
        left,
        top,
        right - left,
        bottom - top,
        D2D_WHITE,
      );
    }
  }
}

/**
 * Fills a box of pixels with a single color
 * @see WinQuake/gl_draw.c Draw_Fill
 */
export function drawFill(
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
): void {
  if (hostBasepal !== null && c >= 0 && c < 256) {
    d2dFillRect(
      x,
      y,
      w,
      h,
      d2dRGBA(
        hostBasepal[c * 3],
        hostBasepal[c * 3 + 1],
        hostBasepal[c * 3 + 2],
        255,
      ),
    );
  } else {
    d2dFillRect(x, y, w, h, D2D_WHITE);
  }
}

/** @see WinQuake/gl_draw.c Draw_FadeScreen */
export function drawFadeScreen(): void {
  d2dFillRect(0, 0, _vid.width, _vid.height, d2dRGBA(0, 0, 0, 204));

  if (_sbarChanged !== null) _sbarChanged();
}

/**
 * Draws the little blue disc in the corner of the screen.
 * Call before beginning any disc IO.
 * @see WinQuake/gl_draw.c Draw_BeginDisc
 */
export function drawBeginDisc(): void {
  if (drawDisc === null) return;
  drawPic(_vid.width - 24, 0, drawDisc);
}

/**
 * Erases the disc icon.
 * Call after completing any disc IO
 * @see WinQuake/gl_draw.c Draw_EndDisc
 */
export function drawEndDisc(): void {
  // Nothing to do in GL mode
}

// CSQC drawing -- Ironwail
//
// What the client's drawing builtins call. Positions and sizes are in the
// current canvas's virtual pixels (drawSetCanvasScale). Colours are three
// floats of 0..1 and alpha one, rounded to bytes as GL_SetCanvasColor does.
// Ironwail ignores the builtins' drawflag, and so do these. The classic HUD and
// menus keep their own functions above.

/**
 * drawfill (gl_draw.c Draw_FillEx): a box in a colour
 * @see Ironwail Quake/gl_draw.c Draw_FillEx
 */
export function drawFillEx(
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: ArrayLike<number>,
  alpha: number,
): void {
  if (!(alpha > 0)) return;
  d2dSetAlpha(1); // the colour's alpha replaces the list's
  d2dFillRect(x, y, w, h, _exColor(rgb, alpha));
  d2dSetAlpha(_curAlpha);
}

/** The vertex colour of a CSQC colour (0..1 floats) and alpha, as drawfill's */
export function drawPackColor(rgb: ArrayLike<number>, alpha: number): number {
  return _exColor(rgb, alpha);
}

/**
 * Blends what the next drawing builtins append (D2D_BLEND_*) until
 * drawSetBlend(D2D_BLEND_ALPHA): FTE's drawflag argument.
 */
export function drawSetBlend(mode: number): void {
  d2dSetBlend(mode);
}

/**
 * R_BeginPolygon with is2d (FTE): a polygon of n vertices, each x, y, s, t in
 * verts and a colour from drawPackColor in colors, as a triangle fan. A null
 * pic is a flat colour. The colours' alpha replaces the list's.
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonEnd
 */
export function drawPolygonEx(
  pic: GLPic | null,
  verts: Float32Array,
  colors: Uint32Array,
  n: number,
  blend: number,
): void {
  d2dSetAlpha(1);
  d2dSetBlend(blend);
  d2dDrawFan(pic === null ? null : pic.image ?? null, verts, colors, n);
  d2dSetBlend(D2D_BLEND_ALPHA);
  d2dSetAlpha(_curAlpha);
}

/**
 * drawline: a line of a width between two points, in virtual pixels
 * @see FTEQW engine/client/pr_csqc.c PF_cl_drawline
 */
export function drawLineEx(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  rgb: ArrayLike<number>,
  alpha: number,
  blend: number,
): void {
  if (!(alpha > 0)) return;
  d2dSetAlpha(1);
  d2dSetBlend(blend);
  d2dDrawLine(x0, y0, x1, y1, width, _exColor(rgb, alpha));
  d2dSetBlend(D2D_BLEND_ALPHA);
  d2dSetAlpha(_curAlpha);
}

/**
 * drawrotpic and drawrotsubpic: the part of the pic at (s1, t1) of size
 * (sw, th), in fractions of the pic, in the rectangle (minX, minY) to (maxX,
 * maxY) from the pivot, turned about it by an angle in degrees.
 * @see FTEQW engine/client/pr_csqc.c PF_CL_drawrotpic
 */
export function drawRotPicEx(
  pic: GLPic | null,
  s1: number,
  t1: number,
  sw: number,
  th: number,
  pivotX: number,
  pivotY: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  degrees: number,
  rgb: ArrayLike<number>,
  alpha: number,
  blend: number,
): void {
  if (pic === null || pic.image === undefined || !(alpha > 0)) return;
  d2dSetAlpha(1);
  d2dSetBlend(blend);
  d2dDrawRotImage(
    pic.image,
    s1 * pic.width,
    t1 * pic.height,
    sw * pic.width,
    th * pic.height,
    pivotX,
    pivotY,
    minX,
    minY,
    maxX,
    maxY,
    degrees,
    _exColor(rgb, alpha),
  );
  d2dSetBlend(D2D_BLEND_ALPHA);
  d2dSetAlpha(_curAlpha);
}

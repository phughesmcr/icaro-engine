/// <reference lib="dom" />
// Origin: Icaro; Ironwail Quake/gl_draw.c
// Web-only. Ironwail gl_draw.c (3fa96fe) GL_SetCanvasColor multiplies every
// texel by a canvas colour as it draws; a 2D context cannot, so the overlay
// draws from tinted copies of the pic's canvas (gl_draw.ts).
//
// The copies are cached in a fixed number of slots. A slot owns its canvas and
// keeps it when it is given another pic or colour, so a HUD that animates a
// colour never makes more than TINT_SLOTS canvases. Alpha is not part of a
// copy: it is the context's globalAlpha.

import { Canvas2D_DrawRestorable } from "./canvas2d.ts";

/** The most tinted copies kept */
export const TINT_SLOTS = 64;

/** The most colour strings kept; the cache starts over when it is full */
const MAX_STYLES = 256;

interface tint_slot_t {
  canvas: HTMLCanvasElement;
  source: HTMLCanvasElement | null;
  rgb: number;
  /** the _epoch it was painted in, or -1 when it has to be painted again */
  epoch: number;
  /** _clock when last drawn, for finding the least recently used */
  used: number;
}

const _slots: tint_slot_t[] = [];
// source canvas -> packed colour -> slot (no string keys: nothing is
// allocated to look one up)
const _bySource = new Map<HTMLCanvasElement, Map<number, tint_slot_t>>();
const _styles = new Map<number, string>();
let _clock = 0;
let _epoch = 0;

/** Ironwail GL_SetCanvasColor: CLAMP( 0.f, v * 255.f + 0.5f, 255.f ) */
export function DrawTint_Byte(v: number): number {
  const b = v * 255 + 0.5;
  if (!(b > 0)) return 0;
  return b < 255 ? Math.trunc(b) : 255;
}

/** A colour of 0..1 floats as 0xRRGGBB */
export function DrawTint_Pack(rgb: ArrayLike<number>): number {
  return (DrawTint_Byte(rgb[0]) << 16) | (DrawTint_Byte(rgb[1]) << 8) |
    DrawTint_Byte(rgb[2]);
}

/** The fillStyle string of a packed colour */
export function DrawTint_Style(rgb: number): string {
  let style = _styles.get(rgb);
  if (style === undefined) {
    if (_styles.size >= MAX_STYLES) _styles.clear();
    style = "rgb(" + (rgb >> 16) + "," + ((rgb >> 8) & 255) + "," +
      (rgb & 255) + ")";
    _styles.set(rgb, style);
  }

  return style;
}

/**
 * A source canvas was painted again after a lost context, so the copies made
 * from it may hold the blank it was before. Browsers need not restore canvases
 * in the order they were made: each copy is painted again when next drawn.
 */
export function DrawTint_Invalidate(): void {
  _epoch++;
}

/** Forgets every copy. The slots keep their canvases, to be given out again. */
export function DrawTint_Clear(): void {
  _bySource.clear();
  for (const slot of _slots) {
    slot.source = null;
    slot.used = 0;
  }
}

/**
 * Multiplies the copy's colour by rgb and keeps the source's alpha. Exact for
 * the palette's pics, whose alpha is 0 or 255; a partly transparent texel
 * would come out nearer the colour than GL's product.
 */
function _paint(slot: tint_slot_t, source: HTMLCanvasElement) {
  const canvas = slot.canvas;
  // setting a size clears the canvas and its state, so only when it changes
  if (canvas.width !== source.width) canvas.width = source.width;
  if (canvas.height !== source.height) canvas.height = source.height;

  const ctx = canvas.getContext("2d")!; // a canvas of our own
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = DrawTint_Style(slot.rgb);
  ctx.fillRect(0, 0, source.width, source.height);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  slot.epoch = _epoch;
}

/** A new slot, or once there are TINT_SLOTS the least recently drawn one */
function _takeSlot(): tint_slot_t {
  if (_slots.length < TINT_SLOTS) {
    const slot: tint_slot_t = {
      canvas: document.createElement("canvas"),
      source: null,
      rgb: 0,
      epoch: -1,
      used: 0,
    };
    // now, and after each lost context: only marks the copy for painting
    Canvas2D_DrawRestorable<CanvasRenderingContext2D>(slot.canvas, function () {
      slot.epoch = -1;
    });
    _slots.push(slot);
    return slot;
  }

  let oldest = _slots[0];
  for (let i = 1; i < _slots.length; i++) {
    if (_slots[i].used < oldest.used) oldest = _slots[i];
  }

  if (oldest.source !== null) {
    const colors = _bySource.get(oldest.source)!; // set with oldest.source
    colors.delete(oldest.rgb);
    if (colors.size === 0) _bySource.delete(oldest.source);
  }

  return oldest;
}

/** source multiplied by the packed colour rgb; white is source itself */
export function DrawTint_Get(
  source: HTMLCanvasElement,
  rgb: number,
): HTMLCanvasElement {
  if (rgb === 0xffffff) return source;

  let colors = _bySource.get(source);
  let slot = colors?.get(rgb);
  if (slot === undefined) {
    slot = _takeSlot();
    slot.source = source;
    slot.rgb = rgb;
    slot.epoch = -1;

    // looked up again: taking a slot may have dropped the source's map
    colors = _bySource.get(source);
    if (colors === undefined) {
      colors = new Map();
      _bySource.set(source, colors);
    }
    colors.set(rgb, slot);
  }

  if (slot.epoch !== _epoch) _paint(slot, source);
  slot.used = ++_clock;
  return slot.canvas;
}

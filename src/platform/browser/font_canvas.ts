// Origin: Icaro
/**
 * The browser's side of CSQC fonts (`core/client/cl_csqc_font.ts`): a font
 * file is given to the `FontFace` API, and each glyph is drawn into a canvas
 * and read back as white with alpha. Icaro parses no font file itself.
 * @module
 */
import type { FontBackend, FontGlyph } from "../../core/client/cl_csqc_font.ts";

interface Canvas2D {
  canvas: { width: number; height: number };
  font: string;
  fillStyle: string;
  textBaseline: string;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): {
    width: number;
    actualBoundingBoxLeft: number;
    actualBoundingBoxRight: number;
    actualBoundingBoxAscent: number;
    actualBoundingBoxDescent: number;
    fontBoundingBoxAscent?: number;
  };
  getImageData(
    x: number,
    y: number,
    w: number,
    h: number,
  ): { data: Uint8ClampedArray };
}

let ctx: Canvas2D | null = null;

function context(): Canvas2D | null {
  if (ctx !== null) return ctx;
  const canvas = typeof OffscreenCanvas !== "undefined" ?
    new OffscreenCanvas(8, 8) :
    typeof document !== "undefined" ?
    document.createElement("canvas") :
    null;
  if (canvas === null) return null;
  ctx = canvas.getContext("2d", {
    willReadFrequently: true,
  }) as unknown as Canvas2D | null;
  return ctx;
}

const PAD = 2;

export const fontCanvasBackend: FontBackend = {
  async load(bytes, family) {
    if (typeof FontFace === "undefined" || typeof document === "undefined") {
      return false;
    }
    const face = new FontFace(family, bytes.slice().buffer);
    await face.load();
    document.fonts.add(face);
    return true;
  },

  glyph(family, px, code): FontGlyph | null {
    const c = context();
    if (c === null) return null;
    const ch = String.fromCharCode(code);
    c.font = px + 'px "' + family + '"';
    const m = c.measureText(ch);
    const advance = m.width;
    const left = Math.floor(m.actualBoundingBoxLeft) + PAD;
    const width = Math.ceil(m.actualBoundingBoxRight) + left + PAD;
    const above = Math.ceil(m.actualBoundingBoxAscent) + PAD;
    const height = above + Math.ceil(m.actualBoundingBoxDescent) + PAD;
    if (!(width > 2 * PAD && height > 2 * PAD) || ch === " ") {
      return { width: 0, height: 0, left: 0, top: 0, advance, rgba: NONE };
    }
    c.canvas.width = width;
    c.canvas.height = height;
    c.font = px + 'px "' + family + '"'; // a resize resets the context
    c.fillStyle = "#fff";
    c.textBaseline = "alphabetic";
    c.clearRect(0, 0, width, height);
    c.fillText(ch, left, above);
    const data = c.getImageData(0, 0, width, height).data;
    return {
      width,
      height,
      left: -left,
      top: above,
      advance,
      rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  },

  ascent(family, px) {
    const c = context();
    if (c === null) return px;
    c.font = px + 'px "' + family + '"';
    const m = c.measureText("M");
    return m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent;
  },
};

const NONE = new Uint8Array(0);

// Origin: FTEQW engine/client/pr_csqc.c; DarkPlaces prvm_cmds.c
/**
 * CSQC fonts: `findfont`, `loadfont` and the `drawfont` global, which picks the
 * font `drawstring`, `drawrawstring` and `stringwidth` use.
 *
 * A font file (TrueType or OpenType) is read from the paks and handed to a
 * backend, in the browser the `FontFace` API: Icaro parses no font itself.
 * Each glyph is rasterised by the backend the first time it is drawn, at the
 * size the program loaded, and kept as a picture in the 2D atlas. Until the
 * font has loaded, and for a font that fails to, the character set is drawn,
 * as DarkPlaces does for a font it can't load.
 *
 * Deviations from FTEQW and DarkPlaces: a slot has up to 16 sizes and there
 * are 32 slots; `loadfont`'s options (`scale=`, `outline=`, `blur=`,
 * `voffset=`, a colour or format after `?`) are ignored; `drawfontscale` is
 * ignored; a font draws no `\1`/`\2` prefix (it is skipped), and codes above
 * 255 are drawn as `?`.
 *
 * @module
 */
import { conPrintf } from "../../console/print.ts";
import { d2dCreateImage, d2dDrawImage } from "../../ui/draw2d.ts";
import type { D2DImage } from "../../platform/ports/render_port.ts";
import { drawPackColor } from "../../ui/draw.ts";
import { comLoadFile } from "../../fs/game_files.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import {
  prGlobalFloat,
  prGlobalString,
  prSetGlobalFloat,
} from "../../vm/progs.ts";
import { type Builtin, qcvm } from "../../vm/progs_state.ts";

export const CSQC_FONT_SLOTS = 32;
export const CSQC_FONT_SIZES = 16;
/** The first and last character drawn from a font (the rest are `?`) */
const FIRST = 32;
const LAST = 255;

/** A glyph as a backend rasterises it: white with alpha, straight, top row first */
export interface FontGlyph {
  readonly width: number;
  readonly height: number;
  /** pixels from the pen to the glyph's left edge */
  readonly left: number;
  /** pixels from the baseline up to the glyph's top edge */
  readonly top: number;
  /** pixels the pen moves on */
  readonly advance: number;
  readonly rgba: Uint8Array;
}

/** What loads and rasterises fonts: the browser's `FontFace` and a canvas */
export interface FontBackend {
  /** Registers the font file under family; false when it can't be used */
  load(bytes: Uint8Array, family: string): Promise<boolean>;
  /** The glyph of a character at px, or null for none (a space has width only) */
  glyph(family: string, px: number, code: number): FontGlyph | null;
  /** Pixels from the top of the em box to the baseline */
  ascent(family: string, px: number): number;
}

interface GlyphEntry {
  image: D2DImage | null;
  left: number;
  top: number;
  advance: number;
}

interface FontSize {
  px: number;
  glyphs: (GlyphEntry | undefined)[];
  ascent: number;
}

/**
 * A font file the backend has been given, and the glyphs made from it. Faces
 * outlive the program: a program loaded again finds its glyphs (atlas space is
 * never given back) and its `FontFace`, whose family name stays taken.
 */
interface Face {
  family: string;
  /** "loading" until the backend has the file */
  state: "loading" | "ready" | "failed";
  sizes: Map<number, FontSize>;
}

interface CsqcFont {
  name: string;
  /** what loadfont was given, to answer the same call again with the same font */
  request: string;
  face: Face;
  sizes: FontSize[];
}

let backend: FontBackend | null = null;
const fonts: (CsqcFont | undefined)[] = new Array(CSQC_FONT_SLOTS);
const faces = new Map<string, Face>();
let _serial = 0;

/** Sets what loads fonts; null in a build with none (the character set is used) */
export function csqcFontSetBackend(b: FontBackend | null): void {
  if (b !== backend) {
    // the faces were the old backend's
    faces.clear();
    fonts.fill(undefined);
  }
  backend = b;
}

/** The size of a face, made once */
function faceSize(face: Face, px: number): FontSize {
  let size = face.sizes.get(px);
  if (size === undefined) {
    size = { px, glyphs: [], ascent: 0 };
    face.sizes.set(px, size);
  }
  return size;
}

/** The slot of the font named name (not 0's default), or -1 */
export function csqcFontFind(name: string): number {
  if (name === "" || name === "default") return 0;
  for (let i = 1; i < CSQC_FONT_SLOTS; i++) {
    if (fonts[i]?.name === name) return i;
  }
  return -1;
}

/**
 * Loads facename (a file in the paks: as named, or with `.ttf` or `.otf`
 * added) at sizes (integers in pixels, separated by spaces; at most 16)
 * into slot, or the first free one when slot is under 1. Returns the slot, or
 * -1. The font draws from the character set until its file has loaded.
 * @see DarkPlaces prvm_cmds.c VM_loadfont
 */
export function csqcFontLoad(
  name: string,
  facename: string,
  sizes: string,
  slot: number,
): number {
  slot = Math.trunc(slot);
  if (slot < 1 || slot >= CSQC_FONT_SLOTS) {
    slot = csqcFontFind(name);
    if (slot < 1) {
      for (let i = 1; i < CSQC_FONT_SLOTS; i++) {
        if (fonts[i] === undefined) {
          slot = i;
          break;
        }
      }
    }
    if (slot < 1) return -1;
  }

  const request = facename + "\0" + sizes;
  if (fonts[slot]?.name === name && fonts[slot]?.request === request) {
    return slot;
  }

  // the face name is a file, with the face's options after a "?" left off
  const base = facename.split(/[:?]/)[0];
  let file: ArrayBuffer | null = null;
  let path = base;
  for (const candidate of [base, base + ".ttf", base + ".otf"]) {
    file = comLoadFile(candidate);
    if (file !== null) {
      path = candidate;
      break;
    }
  }
  if (file === null) conPrintf("loadfont: no font file %s\n", base);

  let face: Face | undefined = file !== null && backend !== null ?
    faces.get(path + "\0" + file.byteLength) :
    undefined;
  if (file === null || backend === null) {
    face = { family: "", state: "failed", sizes: new Map() };
  } else if (face === undefined) {
    const made: Face = {
      family: "icaro-csqc-" + _serial++,
      state: "loading",
      sizes: new Map(),
    };
    face = made;
    faces.set(path + "\0" + file.byteLength, made);
    backend.load(new Uint8Array(file), made.family).then((ok) => {
      made.state = ok ? "ready" : "failed";
      if (!ok) conPrintf("loadfont: %s can't be used\n", base);
    }, (e) => {
      made.state = "failed";
      conPrintf("loadfont: %s: %s\n", base, String(e));
    });
  }

  const list: FontSize[] = [];
  const seen = new Set<number>();
  for (const token of sizes.split(/\s+/)) {
    const px = Number.parseInt(token, 10);
    // `scale=`, `outline=` and the like are FTEQW's options: ignored
    if (token.includes("=") || !(px >= 4 && px <= 256) || seen.has(px)) {
      continue;
    }
    seen.add(px);
    if (list.length < CSQC_FONT_SIZES) list.push(faceSize(face, px));
  }
  if (list.length === 0) list.push(faceSize(face, 16));
  list.sort((a, b) => a.px - b.px);

  fonts[slot] = { name, request, face, sizes: list };
  return slot;
}

/** The loaded font of slot, or null when the character set is used */
function usable(slot: number): CsqcFont | null {
  slot = Math.trunc(slot);
  if (slot < 1 || slot >= CSQC_FONT_SLOTS || backend === null) return null;
  const font = fonts[slot];
  return font !== undefined && font.face.state === "ready" ? font : null;
}

/** The loaded size nearest the height asked for */
function nearest(font: CsqcFont, height: number): FontSize {
  let best = font.sizes[0];
  for (let i = 1; i < font.sizes.length; i++) {
    if (
      Math.abs(font.sizes[i].px - height) < Math.abs(best.px - height)
    ) best = font.sizes[i];
  }
  return best;
}

function glyphOf(font: CsqcFont, size: FontSize, code: number): GlyphEntry {
  if (code < FIRST || code > LAST) code = 63; // ?
  let g = size.glyphs[code];
  if (g === undefined) {
    const raster = backend!.glyph(font.face.family, size.px, code);
    if (raster === null) {
      g = { image: null, left: 0, top: 0, advance: size.px * 0.5 };
    } else {
      g = {
        image: raster.width > 0 && raster.height > 0 ?
          d2dCreateImage(raster.width, raster.height, raster.rgba) :
          null,
        left: raster.left,
        top: raster.top,
        advance: raster.advance,
      };
    }
    size.glyphs[code] = g;
  }
  return g;
}

/**
 * Draws text from slot at (x, y), the top left of a line w by h pixels, and
 * returns true; false when the slot has no loaded font and the caller draws
 * the character set.
 */
export function csqcFontDraw(
  slot: number,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  rgb: ArrayLike<number>,
  alpha: number,
  skip: number,
): boolean {
  const font = usable(slot);
  if (font === null) return false;
  const size = nearest(font, h);
  if (size.ascent === 0) {
    size.ascent = backend!.ascent(font.face.family, size.px);
  }
  const sx = w / size.px;
  const sy = h / size.px;
  const color = drawPackColor(rgb, alpha);
  let pen = x;
  for (let i = skip; i < text.length; i++) {
    const g = glyphOf(font, size, text.charCodeAt(i));
    if (g.image !== null) {
      d2dDrawImage(
        g.image,
        0,
        0,
        g.image.width,
        g.image.height,
        pen + g.left * sx,
        y + (size.ascent - g.top) * sy,
        g.image.width * sx,
        g.image.height * sy,
        color,
      );
    }
    pen += g.advance * sx;
  }
  return true;
}

/**
 * The width of text in slot at a line w by h pixels, or -1 when the slot has
 * no loaded font.
 */
export function csqcFontWidth(
  slot: number,
  w: number,
  h: number,
  text: string,
  skip: number,
): number {
  const font = usable(slot);
  if (font === null) return -1;
  const size = nearest(font, h);
  const sx = w / size.px;
  let width = 0;
  for (let i = skip; i < text.length; i++) {
    width += glyphOf(font, size, text.charCodeAt(i)).advance * sx;
  }
  return width;
}

/** Drops every font, when the program unloads */
export function csqcFontClear(): void {
  fonts.fill(undefined);
}

/**
 * findfont #356 (name): the slot of a font `loadfont` made, or -1
 * @see DarkPlaces prvm_cmds.c VM_findfont
 */
function pfFindfont(): void {
  prSetGlobalFloat(OFS_RETURN, csqcFontFind(prGlobalString(OFS_PARM0)));
}

/**
 * loadfont #357 (slotname, facename, sizes, slot): the slot, or -1
 * @see DarkPlaces prvm_cmds.c VM_loadfont
 */
function pfLoadfont(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    csqcFontLoad(
      prGlobalString(OFS_PARM0),
      prGlobalString(OFS_PARM1),
      prGlobalString(OFS_PARM2),
      qcvm.prArgc > 3 ? prGlobalFloat(OFS_PARM3) : -1,
    ),
  );
}

/** The rows of the client's builtin table */
export const csqcFontRows: [string, Builtin, number][] = [
  ["findfont", pfFindfont, 356],
  ["loadfont", pfLoadfont, 357],
];

// Origin: Icaro
/**
 * The 2D command list (docs/design/csqc-full-design.md, "2D on the GPU"):
 * what the HUD, menus, console and CSQC's 2D builtins append to, in draw order,
 * and what the renderer draws in one orthographic pass over the finished 3D
 * view (src/render/draw2d_pass.ts).
 *
 * A command is a textured quad whose vertices are written, as it is appended,
 * into buffers allocated once. Nothing is allocated per frame. Positions are
 * pixels of the 2D screen (the canvas's CSS size times vidGetPixelRatio), so
 * the canvas scale, alpha and clip rectangle in force when a quad is appended
 * are baked into it.
 *
 * Pictures live in RGBA pages. Small ones share atlas pages, large ones have a
 * page of their own, and every atlas page has a white texel, so a fill batches
 * with the pictures around it. Consecutive quads that use one page and one
 * clip rectangle form a batch: the renderer makes one draw call per batch. All
 * of this is plain typed arrays: the renderer uploads them and the pages' pixels
 * stay here, so a lost GPU context is repaired from them.
 *
 * @module
 */

/** The most quads a frame holds; indices are 16 bits, four vertices each */
export const D2D_MAX_QUADS = 16383;

/** The most batches a frame holds */
export const D2D_MAX_BATCHES = 512;

/** A page's side, in texels */
export const D2D_ATLAS_SIZE = 1024;

/** The longest side of a picture that goes to an atlas page */
const ATLAS_MAX_IMAGE = 256;

/** The most atlas pages; a picture past it gets a page of its own */
const MAX_ATLAS_PAGES = 4;

/** The vertex colour that leaves texels alone: every channel at 255 */
export const D2D_WHITE = 0xffffffff;

/** How many Int32s one batch takes in D2DList.batches */
export const D2D_BATCH_INTS = 9;
/** Offsets in a batch: the page's id */
export const D2D_B_TEX = 0;
/** 1 when the batch is clipped to the rectangle after it */
export const D2D_B_CLIP = 1;
/** The clip rectangle: x, y, width, height, in 2D pixels from the top left */
export const D2D_B_CX = 2;
export const D2D_B_CY = 3;
export const D2D_B_CW = 4;
export const D2D_B_CH = 5;
/** The first quad, and how many */
export const D2D_B_START = 6;
export const D2D_B_COUNT = 7;
/** The blend mode (D2D_BLEND_*) */
export const D2D_B_BLEND = 8;

/** The blend modes. Src is the pixel drawn, dst the one under it. */
/** src by its alpha, dst by one minus it */
export const D2D_BLEND_ALPHA = 0;
/** src times src alpha, plus dst (FTE's DRAWFLAG_ADDITIVE) */
export const D2D_BLEND_ADD = 1;
/** src times dst (DRAWFLAG_MODULATE) */
export const D2D_BLEND_MODULATE = 2;

/**
 * A page of pixels the renderer makes a GPU texture of. The renderer keeps its
 * copy in step through version.
 */
export interface D2DTexture {
  /** Index in the pages' list; never reused */
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** RGBA, 8 bits a channel, straight alpha, top row first */
  readonly pixels: Uint8Array;
  /** Raised when pixels change */
  version: number;
  /** An atlas page, with a white texel at its top left */
  readonly atlas: boolean;
  /** The picture on a page of its own was released: the renderer drops it */
  released: boolean;
  /**
   * Not texels but a render target the renderer draws a scene into (a CSQC
   * program's `VF_RT_DESTCOLOUR0`); `pixels` is empty
   */
  readonly target: D2DTarget | null;
}

/** How the renderer makes the render target of a page */
export interface D2DTarget {
  /** `VF_RT_*` format: 1 RGBA8, 2 RGBA16F, 3 RGBA32F */
  readonly format: number;
  /** Sampled with Nearest (a negative format) and not Linear */
  readonly nearest: boolean;
}

/** A picture: a rectangle of a page */
export interface D2DImage {
  readonly tex: D2DTexture;
  /** Texels from the page's top left */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What the renderer reads; the arrays are filled up to quads and batchCount */
export interface D2DList {
  /** x, y of four vertices a quad */
  readonly pos: Float32Array;
  /** u, v of four vertices a quad, in 0..1 of the page */
  readonly uv: Float32Array;
  /** Four vertices a quad, each 0xAABBGGRR as bytes r, g, b, a */
  readonly color: Uint8Array;
  readonly batches: Int32Array;
  quads: number;
  batchCount: number;
  /** The 2D screen's size in pixels */
  width: number;
  height: number;
}

const pos = new Float32Array(D2D_MAX_QUADS * 8);
const uv = new Float32Array(D2D_MAX_QUADS * 8);
const colorBuf = new ArrayBuffer(D2D_MAX_QUADS * 16);
const color = new Uint8Array(colorBuf);
const color32 = new Uint32Array(colorBuf);
const batches = new Int32Array(D2D_MAX_BATCHES * D2D_BATCH_INTS);

/** The frame's list. Read by the renderer; written only by this module. */
export const d2dList: D2DList = {
  pos,
  uv,
  color,
  batches,
  quads: 0,
  batchCount: 0,
  width: 0,
  height: 0,
};

/** Every page ever made, by id; a released page's slot is null */
const pages: (D2DTexture | null)[] = [];

/** Pages released since the renderer last looked: it disposes their textures */
export const d2dReleased: D2DTexture[] = [];

/** The page with this id, or null once it is released */
export function d2dGetTexture(id: number): D2DTexture | null {
  return id >= 0 && id < pages.length ? pages[id] : null;
}

/** The number of page ids handed out (the renderer's table needs no more) */
export function d2dPageCount(): number {
  return pages.length;
}

// ATLAS

interface Shelf {
  y: number;
  height: number;
  x: number;
}

interface AtlasPage {
  tex: D2DTexture;
  shelves: Shelf[];
  /** The y below the last shelf */
  bottom: number;
}

const atlasPages: AtlasPage[] = [];

const NO_PIXELS = new Uint8Array(0);

function makePage(
  width: number,
  height: number,
  atlas: boolean,
  target: D2DTarget | null = null,
): D2DTexture {
  const tex: D2DTexture = {
    id: pages.length,
    width,
    height,
    pixels: target === null ? new Uint8Array(width * height * 4) : NO_PIXELS,
    version: 1,
    atlas,
    released: false,
    target,
  };
  pages.push(tex);
  return tex;
}

function makeAtlasPage(): AtlasPage {
  const tex = makePage(D2D_ATLAS_SIZE, D2D_ATLAS_SIZE, true);
  // the white texel fills are drawn with: a 2x2 block at the top left, so
  // that sampling it at the block's centre never reads a neighbour
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 2; x++) {
      tex.pixels.fill(
        255,
        (y * tex.width + x) * 4,
        (y * tex.width + x) * 4 + 4,
      );
    }
  }
  const page: AtlasPage = { tex, shelves: [], bottom: 2 };
  atlasPages.push(page);
  return page;
}

/**
 * A free rectangle of an atlas page, by shelves: a picture goes on the first
 * shelf that is tall enough and has the width, else starts a shelf. The
 * rectangle comes back in out[0] (page) and out[1], out[2] (x, y); false when
 * no page has room.
 */
function atlasAlloc(width: number, height: number, out: Int32Array): boolean {
  for (let p = 0; p < atlasPages.length; p++) {
    const page = atlasPages[p];
    const size = page.tex.width;
    for (let i = 0; i < page.shelves.length; i++) {
      const shelf = page.shelves[i];
      if (shelf.height >= height && shelf.x + width <= size) {
        out[0] = p;
        out[1] = shelf.x;
        out[2] = shelf.y;
        shelf.x += width;
        return true;
      }
    }
    if (page.bottom + height <= page.tex.height) {
      page.shelves.push({ y: page.bottom, height, x: width });
      out[0] = p;
      out[1] = 0;
      out[2] = page.bottom;
      page.bottom += height;
      return true;
    }
  }
  return false;
}

const _alloc = new Int32Array(3);

/**
 * Makes a picture of width x height texels, blank (transparent) or from rgba,
 * 4 bytes a texel, top row first. Small pictures go to the atlas, unless
 * dynamic: one that is written again and again has a page of its own, so the
 * atlas isn't sent whole each time.
 */
export function d2dCreateImage(
  width: number,
  height: number,
  rgba: Uint8Array | null = null,
  dynamic = false,
): D2DImage {
  let image: D2DImage | null = null;

  if (!dynamic && width <= ATLAS_MAX_IMAGE && height <= ATLAS_MAX_IMAGE) {
    if (atlasPages.length === 0) makeAtlasPage();
    let found = atlasAlloc(width, height, _alloc);
    if (!found && atlasPages.length < MAX_ATLAS_PAGES) {
      makeAtlasPage();
      found = atlasAlloc(width, height, _alloc);
    }
    if (found) {
      image = {
        tex: atlasPages[_alloc[0]].tex,
        x: _alloc[1],
        y: _alloc[2],
        width,
        height,
      };
    }
  }

  if (image === null) {
    image = {
      tex: makePage(width, height, false),
      x: 0,
      y: 0,
      width,
      height,
    };
  }

  if (rgba !== null) d2dWriteImage(image, rgba);
  return image;
}

/**
 * A picture that is a render target of width x height, on a page of its own.
 * The renderer draws scenes into it; release it with d2dReleaseImage.
 */
export function d2dCreateTargetImage(
  width: number,
  height: number,
  format: number,
  nearest: boolean,
): D2DImage {
  return {
    tex: makePage(width, height, false, { format, nearest }),
    x: 0,
    y: 0,
    width,
    height,
  };
}

/** Replaces a picture's texels with rgba (its size, 4 bytes a texel) */
export function d2dWriteImage(image: D2DImage, rgba: Uint8Array): void {
  const tex = image.tex;
  const rowBytes = image.width * 4;
  for (let row = 0; row < image.height; row++) {
    const src = row * rowBytes;
    tex.pixels.set(
      rgba.subarray(src, src + rowBytes),
      ((image.y + row) * tex.width + image.x) * 4,
    );
  }
  tex.version++;
}

/**
 * Gives a picture's texels up. A picture on a page of its own frees the page;
 * an atlas rectangle stays where it is.
 */
export function d2dReleaseImage(image: D2DImage): void {
  const tex = image.tex;
  if (tex.atlas || tex.released) return;
  tex.released = true;
  pages[tex.id] = null;
  d2dReleased.push(tex);
}

// STATE

let _scale = 1;
let _alpha = 1;
let _blend = D2D_BLEND_ALPHA;
let _batchBlend = D2D_BLEND_ALPHA;
let _clipOn = false;
let _clipEmpty = false;
let _cx = 0;
let _cy = 0;
let _cw = 0;
let _ch = 0;
/** Raised by every clip change, so a batch can tell it is the clip's */
let _clipSerial = 0;
let _batchSerial = -1;
let _curTex = -1;
let _overflowWarned = false;

/**
 * Starts a frame: empties the list and sets the 2D screen's size, in pixels.
 * Scale, alpha and clip go back to their defaults.
 */
export function d2dBeginFrame(width: number, height: number): void {
  d2dList.quads = 0;
  d2dList.batchCount = 0;
  d2dList.width = width;
  d2dList.height = height;
  _scale = 1;
  _alpha = 1;
  _blend = D2D_BLEND_ALPHA;
  _clipOn = false;
  _clipEmpty = false;
  _clipSerial++;
  _batchSerial = -1;
  _curTex = -1;
}

/**
 * Empties the list after the renderer drew it mid-frame (a scene is drawn
 * over what came before it): later draws start a list of their own. The
 * screen's size, scale, alpha, blend and clip carry on.
 */
export function d2dFlushList(): void {
  d2dList.quads = 0;
  d2dList.batchCount = 0;
  _batchSerial = -1;
  _curTex = -1;
}

let _passSkipped = false;

/**
 * Icaro: true leaves the renderer's 2D pass out of the frames drawn next, so
 * the canvas holds the 3D view alone (the agent API's screen_rgba without its
 * overlay).
 */
export function d2dSetPassSkipped(skipped: boolean): void {
  _passSkipped = skipped;
}

/** Whether the renderer leaves the 2D pass out (d2dSetPassSkipped) */
export function d2dPassSkipped(): boolean {
  return _passSkipped;
}

/** Pixels per virtual pixel for what is appended next */
export function d2dSetScale(scale: number): void {
  _scale = scale;
}

/**
 * How what is appended next is blended (D2D_BLEND_*); a frame starts with
 * D2D_BLEND_ALPHA. An unknown mode is D2D_BLEND_ALPHA.
 */
export function d2dSetBlend(mode: number): void {
  _blend = mode === D2D_BLEND_ADD || mode === D2D_BLEND_MODULATE ?
    mode :
    D2D_BLEND_ALPHA;
}

/**
 * Alpha that multiplies what is appended next (a canvas's globalAlpha), 0..1.
 */
export function d2dSetAlpha(alpha: number): void {
  _alpha = alpha;
}

/** Restricts what is appended next to a rectangle, in virtual pixels */
export function d2dSetClip(
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  // out to whole pixels, as a scissor is; inside the screen
  let x0 = Math.floor(x * _scale);
  let y0 = Math.floor(y * _scale);
  let x1 = Math.ceil((x + width) * _scale);
  let y1 = Math.ceil((y + height) * _scale);
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > d2dList.width) x1 = d2dList.width;
  if (y1 > d2dList.height) y1 = d2dList.height;

  _clipOn = true;
  _clipEmpty = !(x1 > x0 && y1 > y0);
  _cx = x0;
  _cy = y0;
  _cw = _clipEmpty ? 0 : x1 - x0;
  _ch = _clipEmpty ? 0 : y1 - y0;
  _clipSerial++;
}

/** Lifts the clip rectangle */
export function d2dResetClip(): void {
  if (!_clipOn) return;
  _clipOn = false;
  _clipEmpty = false;
  _clipSerial++;
}

/**
 * Where the next quad goes: the batch to extend, opening a new one when the
 * page or the clip differs. Returns false when the frame is full.
 */
function openBatch(texId: number): boolean {
  if (d2dList.quads >= D2D_MAX_QUADS) {
    warnOverflow();
    return false;
  }

  if (
    texId === _curTex && _clipSerial === _batchSerial &&
    _blend === _batchBlend
  ) return true;

  if (d2dList.batchCount >= D2D_MAX_BATCHES) {
    warnOverflow();
    return false;
  }

  const o = d2dList.batchCount * D2D_BATCH_INTS;
  batches[o + D2D_B_TEX] = texId;
  batches[o + D2D_B_CLIP] = _clipOn ? 1 : 0;
  batches[o + D2D_B_CX] = _cx;
  batches[o + D2D_B_CY] = _cy;
  batches[o + D2D_B_CW] = _cw;
  batches[o + D2D_B_CH] = _ch;
  batches[o + D2D_B_START] = d2dList.quads;
  batches[o + D2D_B_COUNT] = 0;
  batches[o + D2D_B_BLEND] = _blend;
  d2dList.batchCount++;
  _curTex = texId;
  _batchSerial = _clipSerial;
  _batchBlend = _blend;
  return true;
}

function warnOverflow(): void {
  if (_overflowWarned) return;
  _overflowWarned = true;
  console.warn("2D command list full: dropping draws");
}

/** The vertex colour of a colour 0..255 a channel, and an alpha 0..1 */
function packColor(rgba: number): number {
  if (_alpha >= 1) return rgba;
  const a = (rgba >>> 24) * (_alpha > 0 ? _alpha : 0) + 0.5;
  return ((rgba & 0xffffff) | (Math.trunc(a) << 24)) >>> 0;
}

/** A vertex colour from bytes 0..255 */
export function d2dRGBA(r: number, g: number, b: number, a: number): number {
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

function pushQuad(
  x: number,
  y: number,
  w: number,
  h: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  rgba: number,
): void {
  const q = d2dList.quads;
  const x0 = x * _scale;
  const y0 = y * _scale;
  const x1 = (x + w) * _scale;
  const y1 = (y + h) * _scale;

  let o = q * 8;
  pos[o] = x0;
  pos[o + 1] = y0;
  pos[o + 2] = x1;
  pos[o + 3] = y0;
  pos[o + 4] = x1;
  pos[o + 5] = y1;
  pos[o + 6] = x0;
  pos[o + 7] = y1;
  uv[o] = u0;
  uv[o + 1] = v0;
  uv[o + 2] = u1;
  uv[o + 3] = v0;
  uv[o + 4] = u1;
  uv[o + 5] = v1;
  uv[o + 6] = u0;
  uv[o + 7] = v1;

  o = q * 4;
  color32[o] = rgba;
  color32[o + 1] = rgba;
  color32[o + 2] = rgba;
  color32[o + 3] = rgba;

  d2dList.quads = q + 1;
  batches[(d2dList.batchCount - 1) * D2D_BATCH_INTS + D2D_B_COUNT]++;
}

/**
 * Appends a quad of a picture: the texels (sx, sy, sw, sh) of image, drawn into
 * (x, y, w, h) in virtual pixels, multiplied by rgba (D2D_WHITE for none) and
 * the current alpha. A rectangle outside the picture is clipped to it, which
 * draws nothing for the part that is outside.
 */
export function d2dDrawImage(
  image: D2DImage,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: number,
): void {
  if (_clipEmpty || w === 0 || h === 0 || sw === 0 || sh === 0) return;

  // a negative size is the rectangle it spans, as a canvas's drawImage takes it
  if (sw < 0) {
    sx += sw;
    sw = -sw;
  }
  if (sh < 0) {
    sy += sh;
    sh = -sh;
  }
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }

  // GL would clamp to the edge texels outside the picture; a canvas draws
  // nothing there, and so does this: the part of the source inside the picture
  // is drawn into the matching part of the destination
  const fx = w / sw;
  const fy = h / sh;
  if (sx < 0) {
    x -= sx * fx;
    w += sx * fx;
    sw += sx;
    sx = 0;
  }
  if (sy < 0) {
    y -= sy * fy;
    h += sy * fy;
    sh += sy;
    sy = 0;
  }
  if (sx + sw > image.width) {
    const over = sx + sw - image.width;
    w -= over * fx;
    sw -= over;
  }
  if (sy + sh > image.height) {
    const over = sy + sh - image.height;
    h -= over * fy;
    sh -= over;
  }
  if (!(sw > 0 && sh > 0)) return;
  if (!openBatch(image.tex.id)) return;

  const tex = image.tex;
  const invX = 1 / tex.width;
  const invY = 1 / tex.height;
  pushQuad(
    x,
    y,
    w,
    h,
    (image.x + sx) * invX,
    (image.y + sy) * invY,
    (image.x + sx + sw) * invX,
    (image.y + sy + sh) * invY,
    packColor(rgba),
  );
}

/** Appends a box of one colour, as drawn by the page the last quad used */
export function d2dFillRect(
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: number,
): void {
  if (_clipEmpty || !(w > 0 && h > 0)) return;

  // any atlas page has a white texel; stay on the page in use to stay in the
  // batch
  let texId = _curTex;
  const cur = texId >= 0 ? pages[texId] : null;
  if (cur === null || cur.atlas === false) {
    if (atlasPages.length === 0) makeAtlasPage();
    texId = atlasPages[0].tex.id;
  }
  if (!openBatch(texId)) return;

  const tex = pages[texId]!; // an atlas page is never released
  // the centre of the 2x2 white block
  const u = 1 / tex.width;
  const v = 1 / tex.height;
  pushQuad(x, y, w, h, u, v, u, v, packColor(rgba));
}

// POLYGONS, LINES AND TURNED PICTURES
//
// What FTE's polygon, drawline and drawrotpic builtins append. A triangle is a
// quad whose fourth vertex repeats its third, so the second of the quad's two
// triangles has no area: the list, its indices and the renderer stay as they
// are, at the cost of four vertices a triangle.

// one quad: x, y of four vertices; s, t (0..1 of the page) and a colour each
const _qp = new Float32Array(8);
const _qs = new Float32Array(8);
const _qc = new Uint32Array(4);

/** Appends the quad in _qp, _qs and _qc to the open batch */
function pushScratchQuad(): void {
  const q = d2dList.quads;
  const o = q * 8;
  for (let i = 0; i < 8; i += 2) {
    pos[o + i] = _qp[i] * _scale;
    pos[o + i + 1] = _qp[i + 1] * _scale;
  }
  uv.set(_qs, o);
  const c = q * 4;
  color32[c] = _qc[0];
  color32[c + 1] = _qc[1];
  color32[c + 2] = _qc[2];
  color32[c + 3] = _qc[3];
  d2dList.quads = q + 1;
  batches[(d2dList.batchCount - 1) * D2D_BATCH_INTS + D2D_B_COUNT]++;
}

/** The page a drawing with no picture (a fill) goes on, and its white texel */
function whitePage(): number {
  let texId = _curTex;
  const cur = texId >= 0 ? pages[texId] : null;
  if (cur === null || cur.atlas === false) {
    if (atlasPages.length === 0) makeAtlasPage();
    texId = atlasPages[0].tex.id;
  }
  return texId;
}

/**
 * Appends a polygon as a triangle fan: n vertices of x, y, s, t in verts (four
 * floats each, x and y in virtual pixels, s and t in fractions of the picture)
 * and a colour each in colors. A null picture is a flat colour.
 *
 * Deviation: s and t are held to 0..1, where GL repeats (the picture is a
 * rectangle of an atlas page).
 * @returns false when the list could not hold it
 * @see FTEQW engine/client/pr_csqc.c PF_R_PolygonEnd
 */
export function d2dDrawFan(
  image: D2DImage | null,
  verts: Float32Array,
  colors: Uint32Array,
  n: number,
): boolean {
  if (_clipEmpty || n < 3) return true;
  const texId = image === null ? whitePage() : image.tex.id;
  const tex = pages[texId]!;
  let u0 = 1 / tex.width;
  let v0 = 1 / tex.height;
  let du = 0;
  let dv = 0;
  if (image !== null) {
    u0 = image.x / tex.width;
    v0 = image.y / tex.height;
    du = image.width / tex.width;
    dv = image.height / tex.height;
  }

  for (let i = 1; i + 1 < n; i++) {
    if (!openBatch(texId)) return false;
    for (let k = 0; k < 3; k++) {
      const v = k === 0 ? 0 : i + k - 1;
      const s = verts[v * 4 + 2];
      const t = verts[v * 4 + 3];
      _qp[k * 2] = verts[v * 4];
      _qp[k * 2 + 1] = verts[v * 4 + 1];
      _qs[k * 2] = u0 + (s > 0 ? (s < 1 ? s : 1) : 0) * du;
      _qs[k * 2 + 1] = v0 + (t > 0 ? (t < 1 ? t : 1) : 0) * dv;
      _qc[k] = packColor(colors[v]);
    }
    // the fourth vertex is the third again: a triangle
    _qp[6] = _qp[4];
    _qp[7] = _qp[5];
    _qs[6] = _qs[4];
    _qs[7] = _qs[5];
    _qc[3] = _qc[2];
    pushScratchQuad();
  }
  return true;
}

/**
 * Appends a line of the given width between two points, in virtual pixels,
 * the width across the line: a quad centred on it.
 * @see FTEQW engine/client/r_2d.c R2D_Line
 */
export function d2dDrawLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  rgba: number,
): void {
  if (_clipEmpty) return;
  let dx = x1 - x0;
  let dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!(len > 0) || !(width > 0)) return;
  // half the width, turned a quarter
  const h = width * 0.5 / len;
  dx *= h;
  dy *= h;
  const texId = whitePage();
  if (!openBatch(texId)) return;
  const tex = pages[texId]!;
  const u = 1 / tex.width;
  const v = 1 / tex.height;
  _qp[0] = x0 - dy;
  _qp[1] = y0 + dx;
  _qp[2] = x1 - dy;
  _qp[3] = y1 + dx;
  _qp[4] = x1 + dy;
  _qp[5] = y1 - dx;
  _qp[6] = x0 + dy;
  _qp[7] = y0 - dx;
  for (let i = 0; i < 8; i += 2) {
    _qs[i] = u;
    _qs[i + 1] = v;
  }
  const c = packColor(rgba);
  _qc[0] = c;
  _qc[1] = c;
  _qc[2] = c;
  _qc[3] = c;
  pushScratchQuad();
}

/**
 * Appends a rectangle of a picture turned about a pivot. The rectangle's
 * corners are (minX, minY) and (maxX, maxY) from the pivot, before the turn;
 * (sx, sy, sw, sh) are the texels it shows. The angle is in degrees and turns
 * the way the picture's top goes towards its right (clockwise on the screen).
 * @see FTEQW engine/client/r_2d.c R2D_Image2dQuad
 */
export function d2dDrawRotImage(
  image: D2DImage,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  pivotX: number,
  pivotY: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  degrees: number,
  rgba: number,
): void {
  if (_clipEmpty || sw === 0 || sh === 0) return;
  if (!openBatch(image.tex.id)) return;
  const rad = degrees * (Math.PI / 180);
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const tex = image.tex;
  const invX = 1 / tex.width;
  const invY = 1 / tex.height;
  const u0 = (image.x + sx) * invX;
  const v0 = (image.y + sy) * invY;
  const u1 = (image.x + sx + sw) * invX;
  const v1 = (image.y + sy + sh) * invY;

  // top left, top right, bottom right, bottom left
  for (let k = 0; k < 4; k++) {
    const lx = k === 1 || k === 2 ? maxX : minX;
    const ly = k >= 2 ? maxY : minY;
    _qp[k * 2] = pivotX + lx * cs - ly * sn;
    _qp[k * 2 + 1] = pivotY + lx * sn + ly * cs;
    _qs[k * 2] = k === 1 || k === 2 ? u1 : u0;
    _qs[k * 2 + 1] = k >= 2 ? v1 : v0;
  }
  const c = packColor(rgba);
  _qc[0] = c;
  _qc[1] = c;
  _qc[2] = c;
  _qc[3] = c;
  pushScratchQuad();
}

// The pages' font: the menu's small letters (content/base/fonts/small.glyphs) as
// a WOFF file for the launcher and the Game data page (apps/web/src/page_ui.ts).
// Like the rest of the launcher's art it is built, never committed. Plain
// JavaScript with no Deno or Node API and integer arithmetic only, so the bytes
// are the same on every platform.

import { Deflate_Zlib } from "../../../tools/formats/deflate.js";
import { GLYPH_SIZE, Glyphs_Get, Glyphs_Parse } from "./glyphs.ts";

/** Font units to a glyph pixel: a text size of 8 px draws each as one pixel */
const UNIT = 8;
const EM = GLYPH_SIZE * UNIT;
const ASCENT = 7 * UNIT;
const DESCENT = UNIT;
/** An empty glyph's width in pixels, as the menu spaces its words */
const SPACE = 4;

const FIRST = 0x20;
const LAST = 0x7e;
const ELLIPSIS = 0x2026;

/** A rectangle of ink, in pixels from the left of its glyph's ink */
type Rect = [left: number, top: number, right: number, bottom: number];

/** The columns a glyph's ink takes */
type Ink = readonly [first: number, columns: number];

/** A table of the font, its bytes padded to a multiple of 4 */
interface FontTable {
  tag: string;
  /** Its bytes without the padding */
  length: number;
  bytes: Uint8Array<ArrayBuffer>;
}

/** Big-endian bytes, as the font's tables hold numbers */
class Table {
  readonly bytes: number[] = [];

  u8(...values: number[]): this {
    for (const v of values) this.bytes.push(v & 255);
    return this;
  }
  u16(...values: number[]): this {
    for (const v of values) this.u8(v >> 8, v);
    return this;
  }
  u32(...values: number[]): this {
    for (const v of values) this.u16(v >>> 16, v);
    return this;
  }
  text(s: string): this {
    for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i));
    return this;
  }
  /** Zeros up to a multiple of n bytes */
  pad(n: number): this {
    while (this.bytes.length % n !== 0) this.u8(0);
    return this;
  }
}

/**
 * A glyph's rectangles: each run of pixels in a row, as far down as the rows
 * below repeat it.
 */
function rectangles(bits: Uint8Array, left: number): Rect[] {
  const open = new Map<number, Rect>();
  const out: Rect[] = [];
  for (let y = 0; y < GLYPH_SIZE; y++) {
    const runs = new Set<number>();
    for (let x = 0; x < GLYPH_SIZE; x++) {
      if (bits[y * GLYPH_SIZE + x] !== 1) continue;
      const from = x;
      while (x < GLYPH_SIZE && bits[y * GLYPH_SIZE + x] === 1) x++;
      const key = from * 16 + x;
      runs.add(key);
      const above = open.get(key);
      if (above !== undefined) {
        above[3] = y + 1;
        continue;
      }
      const rect: Rect = [from - left, y, x - left, y + 1];
      open.set(key, rect);
      out.push(rect);
    }
    for (const key of [...open.keys()]) {
      if (runs.has(key) === false) open.delete(key);
    }
  }
  return out;
}

/** The glyph's ink, or null for none */
function ink(bits: Uint8Array): Ink | null {
  let left = GLYPH_SIZE;
  let right = -1;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== 1) continue;
    left = Math.min(left, i % GLYPH_SIZE);
    right = Math.max(right, i % GLYPH_SIZE);
  }
  return right === -1 ? null : [left, right - left + 1];
}

// A glyf table entry of rects, each a contour of four points on the curve
function outline(rects: readonly Rect[]): Table {
  const table = new Table();
  if (rects.length === 0) return table;
  const up = (y: number) => ASCENT - y * UNIT;
  table.u16(
    rects.length,
    0,
    up(Math.max(...rects.map((r) => r[3]))),
    Math.max(...rects.map((r) => r[2])) * UNIT,
    up(Math.min(...rects.map((r) => r[1]))),
  );
  rects.forEach((_, i) => table.u16(i * 4 + 3));
  table.u16(0); // no instructions
  const xs = [];
  const ys = [];
  const flags = [];
  let px = 0;
  let py = 0;
  for (const [l, t, r, b] of rects) {
    for (const [x, y] of [[l, b], [l, t], [r, t], [r, b]]) {
      const dx = x * UNIT - px;
      const dy = up(y) - py;
      px += dx;
      py += dy;
      // each step fits a byte; the flags' bits 4 and 5 are its sign, and with
      // no byte (bits 1 and 2 off) say that it is the same as the last
      let flag = 1;
      if (dx === 0) flag |= 16;
      else {
        flag |= 2 | (dx > 0 ? 16 : 0);
        xs.push(Math.abs(dx));
      }
      if (dy === 0) flag |= 32;
      else {
        flag |= 4 | (dy > 0 ? 32 : 0);
        ys.push(Math.abs(dy));
      }
      flags.push(flag);
    }
  }
  return table.u8(...flags, ...xs, ...ys).pad(4);
}

function checksum(bytes: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum = (sum + (((bytes[i] << 24) | ((bytes[i + 1] ?? 0) << 16) |
      ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0)) >>> 0)) >>> 0;
  }
  return sum;
}

function cmapTable(count: number): Table {
  // format 4: ASCII as one run, the ellipsis, and the end every table has
  const segments = [
    [FIRST, LAST, 1 - FIRST],
    [ELLIPSIS, ELLIPSIS, count - 1 - ELLIPSIS],
    [0xffff, 0xffff, 1],
  ];
  const n = segments.length;
  return new Table()
    .u16(0, 1, 3, 1).u32(12)
    .u16(4, 16 + n * 8, 0, n * 2, 4, 1, n * 2 - 4)
    .u16(...segments.map((s) => s[1]), 0)
    .u16(...segments.map((s) => s[0]))
    .u16(...segments.map((s) => s[2]))
    .u16(...segments.map(() => 0));
}

function nameTable(): Table {
  const names: [id: number, text: string][] = [
    [1, "Icaro"],
    [2, "Regular"],
    [4, "Icaro"],
    [6, "Icaro"],
  ];
  const table = new Table().u16(0, names.length, 6 + names.length * 12);
  let at = 0;
  for (const [id, text] of names) {
    table.u16(3, 1, 0x409, id, text.length * 2, at);
    at += text.length * 2;
  }
  for (const [, text] of names) {
    for (const c of text) table.u16(c.charCodeAt(0));
  }
  return table;
}

/** The font's tables, in the order of their names */
function tables(glyphText: string): FontTable[] {
  const source = Glyphs_Parse(glyphText);
  const dot = Glyphs_Get(source, 0x2e);
  const dots = new Uint8Array(GLYPH_SIZE * GLYPH_SIZE);
  const dotInk = ink(dot);
  if (dotInk === null) throw new Error("WebFont_Build: the full stop is blank");
  const [dotLeft, dotWidth] = dotInk;
  for (let i = 0; i < dot.length; i++) {
    if (dot[i] !== 1) continue;
    for (let n = 0; n < 3; n++) dots[i - dotLeft + n * (dotWidth + 1)] = 1;
  }
  const bitmaps: Uint8Array[] = [new Uint8Array(GLYPH_SIZE * GLYPH_SIZE)]; // .notdef
  for (let code = FIRST; code <= LAST; code++) {
    bitmaps.push(Glyphs_Get(source, code));
  }
  bitmaps.push(dots);

  const glyf = new Table();
  const loca = new Table().u16(0);
  const hmtx = new Table();
  let points = 0;
  let contours = 0;
  let widest = 0;
  for (const bits of bitmaps) {
    const found = ink(bits);
    const rects = found === null ? [] : rectangles(bits, found[0]);
    contours = Math.max(contours, rects.length);
    points = Math.max(points, rects.length * 4);
    const width = (found === null ? SPACE : found[1] + 1) * UNIT;
    widest = Math.max(widest, width);
    hmtx.u16(width, 0);
    glyf.bytes.push(...outline(rects).bytes);
    loca.u16(glyf.bytes.length / 2);
  }

  const count = bitmaps.length;
  const made: [tag: string, table: Table][] = [
    [
      "OS/2",
      new Table()
        .u16(4, widest, 400, 5, 0)
        .u16(EM / 2, EM / 2, 0, UNIT, EM / 2, EM / 2, 0, EM / 2)
        .u16(UNIT, EM / 2, 0)
        .u8(0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
        .u32(1, 0, 0, 0)
        .text("ICAR")
        .u16(0x40 | 0x80, FIRST, ELLIPSIS)
        .u16(ASCENT, -DESCENT, 0, ASCENT, DESCENT)
        .u32(1, 0)
        .u16(5 * UNIT, 7 * UNIT, 0, FIRST, 1),
    ],
    ["cmap", cmapTable(count)],
    ["glyf", glyf],
    [
      "head",
      new Table()
        .u32(0x10000, 0x10000, 0, 0x5f0f3cf5)
        .u16(0xb, EM).u32(0, 0, 0, 0)
        .u16(0, -DESCENT, widest, ASCENT, 0, GLYPH_SIZE, 2, 0, 0),
    ],
    [
      "hhea",
      new Table().u32(0x10000)
        .u16(ASCENT, -DESCENT, 0, widest, 0, 0, widest, 1, 0, 0)
        .u16(0, 0, 0, 0, 0, count),
    ],
    ["hmtx", hmtx],
    ["loca", loca],
    [
      "maxp",
      new Table().u32(0x10000)
        .u16(count, points, contours, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0),
    ],
    ["name", nameTable()],
    ["post", new Table().u32(0x30000, 0).u16(-UNIT, UNIT).u32(0, 0, 0, 0, 0)],
  ];
  return made.map(([tag, table]) => ({
    tag,
    length: table.bytes.length,
    bytes: new Uint8Array(table.pad(4).bytes),
  }));
}

/**
 * The font as a WOFF file. glyphText: small.glyphs' text, which needs every
 * printable ASCII character.
 */
export function WebFont_Build(glyphText: string): Uint8Array<ArrayBuffer> {
  const list = tables(glyphText)
    .map((t) => ({ ...t, sum: checksum(t.bytes) }));
  const n = list.length;

  // the checksum that head keeps is of the whole font as an OpenType file
  let entry = 16;
  while (entry * 2 <= n * 16) entry *= 2;
  const directory = new Table().u32(0x10000)
    .u16(n, entry, Math.clz32(16) - Math.clz32(entry), n * 16 - entry);
  let at = 12 + n * 16;
  for (const t of list) {
    directory.text(t.tag).u32(t.sum, at, t.length);
    at += t.bytes.length;
  }
  const openTypeSize = at;
  const whole = list.reduce((sum, t) => sum + t.sum, checksum(directory.bytes));
  const head = list.find((t) => t.tag === "head");
  if (head === undefined) throw new Error("WebFont_Build: no head table");
  new DataView(head.bytes.buffer).setUint32(8, (0xb1b0afba - whole) >>> 0);

  const packed = list.map((t) => {
    const raw = t.bytes.subarray(0, t.length);
    const small = Deflate_Zlib(raw);
    return small.length < raw.length ? small : raw;
  });
  const out = new Table();
  const body = new Table();
  const start = 44 + n * 20;
  list.forEach((t, i) => {
    out.text(t.tag)
      .u32(start + body.bytes.length, packed[i].length, t.length, t.sum);
    for (const b of packed[i]) body.bytes.push(b);
    body.pad(4);
  });
  return new Uint8Array(
    new Table().text("wOFF").u32(0x10000, start + body.bytes.length)
      .u16(n, 0).u32(openTypeSize).u16(1, 0).u32(0, 0, 0, 0, 0).bytes
      .concat(out.bytes, body.bytes),
  );
}

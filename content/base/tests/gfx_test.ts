// The base's 2D art tooling (docs/wiki/base-content.md): the glyph source
// format, conchars, the WAD2 writer (round-tripped through src/fs/wad.ts),
// the generated pics, their determinism, and the PNG renderer.

import { assertEqual, assertExists } from "../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import {
  wCleanupName,
  wGetLumpinfo,
  wGetLumpName,
  wLoadWadFile,
} from "../../../src/fs/wad.ts";
import {
  COLOUR_INK,
  Conchars_Build,
  GLYPH_FIRST,
  GLYPH_LAST,
  GOLD_INK,
  INK,
  SHADOW,
} from "../gen/conchars.ts";
import { Gfx_Build } from "../gen/gfx.ts";
import { Glyphs_Get, Glyphs_Parse } from "../gen/glyphs.ts";
import { Source_Get } from "../gen/lump.ts";
import { Png_Encode } from "../../../tools/formats/png.ts";
import { Render_Art } from "../gen/render.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { WAD_TYP_QPIC, Wad_Write } from "../../../tools/formats/wad.ts";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

function throws(fn: () => void, pattern: RegExp, message: string): void {
  try {
    fn();
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (pattern.test(text) === false) {
      throw new Error(`${message}: wrong error: ${text}`);
    }
    return;
  }
  throw new Error(message + ": did not throw");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const A_ROWS = [
  ".###....",
  "#...#...",
  "#...#...",
  "#####...",
  "#...#...",
  "#...#...",
  "#...#...",
  "........",
];

function glyphText(
  code: number | string,
  rows: readonly string[],
  label = "",
): string {
  return "glyph " + code + (label === "" ? "" : " " + label) + "\n" +
    rows.join("\n") + "\n";
}

// The committed source, and all of it, as a Map of codes to rows
const sources = Base_ReadSources(BASE_DIR);
const GLYPH_TEXT = new TextDecoder().decode(
  Source_Get(sources, "fonts/small.glyphs"),
);
const PALETTE = Source_Get(sources, "gfx/palette.lmp");

Deno.test("glyphs: a grid parses to its bits, in decimal or hex, with a label", () => {
  const text = "; a comment\n\n" + glyphText("0x41", A_ROWS, "A") +
    "\n" + glyphText(66, A_ROWS) + "glyph 0xFF\n" + A_ROWS.join("\n") + "\n";
  const glyphs = Glyphs_Parse(text);
  assertEqual(glyphs.size, 3, "glyphs");
  const a = Glyphs_Get(glyphs, 0x41);
  assertEqual(a.length, 64, "64 bits");
  assertEqual(a.slice(0, 8).join(""), "01110000", "row 0");
  assertEqual(a.slice(24, 32).join(""), "11111000", "row 3");
  assertEqual(glyphs.has(66), true, "decimal code");
  assertEqual(glyphs.has(255), true, "0xFF");
});

Deno.test("glyphs: CR line ends and no final newline are fine", () => {
  const text = glyphText(65, A_ROWS).replaceAll("\n", "\r\n").trimEnd();
  assertEqual(
    Glyphs_Get(Glyphs_Parse(text), 65).slice(0, 8).join(""),
    "01110000",
    "row 0",
  );
});

Deno.test("glyphs: '#' starts no comment, ';' only at a line start", () => {
  // a row of '#' is a row, not a comment
  const rows = Array(8).fill("########");
  assertEqual(
    Glyphs_Get(Glyphs_Parse(glyphText(1, rows)), 1).every((v) => v === 1),
    true,
    "all ink",
  );
  throws(
    () =>
      Glyphs_Parse(glyphText(1, rows).replace("\n########", "\n; ########")),
    /has 7 rows/,
    "a commented row is gone",
  );
});

Deno.test("glyphs: bad source is refused, naming the line", () => {
  const ok = glyphText(65, A_ROWS);
  throws(
    () => Glyphs_Parse("glyph\n" + A_ROWS.join("\n")),
    /line 1: bad glyph header/,
    "no code",
  );
  throws(
    () => Glyphs_Parse("glyph x\n" + A_ROWS.join("\n")),
    /line 1: bad glyph header/,
    "bad code",
  );
  throws(
    () => Glyphs_Parse("glyph 0x41g\n" + A_ROWS.join("\n")),
    /bad glyph header/,
    "bad hex",
  );
  throws(
    () => Glyphs_Parse(glyphText(256, A_ROWS)),
    /line 1: character code 256 is over 255/,
    "over 255",
  );
  throws(
    () => Glyphs_Parse(ok + ok),
    /line 10: duplicate glyph 65/,
    "duplicate",
  );
  throws(
    () => Glyphs_Parse(A_ROWS.join("\n")),
    /line 1: a grid row outside a glyph/,
    "row with no header",
  );
  throws(
    () => Glyphs_Parse("???\n"),
    /line 1: a grid row outside/,
    "stray line",
  );
  throws(
    () => Glyphs_Parse(glyphText(65, A_ROWS.slice(0, 7))),
    /line 1: glyph 65 has 7 rows, not 8/,
    "a short glyph at the end",
  );
  throws(
    () => Glyphs_Parse(glyphText(65, A_ROWS.slice(0, 7)) + ok),
    /line 1: glyph 65 has 7 rows/,
    "a short glyph before the next",
  );
  throws(
    () => Glyphs_Parse(glyphText(65, [...A_ROWS, "........"])),
    /line 10: glyph 65 has more than 8 rows/,
    "a long glyph",
  );
  throws(
    () => Glyphs_Parse(glyphText(65, [".###...", ...A_ROWS.slice(1)])),
    /line 2: a row is exactly 8/,
    "a 7-character row",
  );
  throws(
    () => Glyphs_Parse(glyphText(65, [".###.....", ...A_ROWS.slice(1)])),
    /line 2: a row is exactly 8/,
    "a 9-character row",
  );
  throws(
    () => Glyphs_Parse(glyphText(65, [".##x....", ...A_ROWS.slice(1)])),
    /line 2: a row is exactly 8/,
    "a bad character",
  );
});

Deno.test("glyphs: the committed source is exactly printable ASCII", () => {
  const glyphs = Glyphs_Parse(GLYPH_TEXT);
  assertEqual(glyphs.size, GLYPH_LAST - GLYPH_FIRST + 1, "95 glyphs");
  for (let code = GLYPH_FIRST; code <= GLYPH_LAST; code++) {
    assertEqual(glyphs.has(code), true, "glyph " + code);
    const ink = Glyphs_Get(glyphs, code).reduce((n, v) => n + v, 0);
    if (code === 0x20) assertEqual(ink, 0, "space is blank");
    else if (ink < 1) throw new Error("glyph " + code + " is blank");
  }
  // every printable glyph is distinct from the others
  const seen = new Map<string, number>();
  for (const [code, bits] of glyphs) {
    const key = bits.join("");
    if (seen.has(key)) {
      throw new Error(
        "glyphs " + seen.get(key) + " and " + code + " are alike",
      );
    }
    seen.set(key, code);
  }
});

function cell(chars: Uint8Array, code: number): Uint8Array[] {
  const out = [];
  const ox = (code & 15) * 8, oy = (code >> 4) * 8;
  for (let y = 0; y < 8; y++) {
    out.push(chars.slice((oy + y) * 128 + ox, (oy + y) * 128 + ox + 8));
  }
  return out;
}

function inkOf(chars: Uint8Array, code: number): number {
  return cell(chars, code).flatMap((r) => [...r]).filter((v) => v !== 0).length;
}

Deno.test("conchars: 128x128, transparent 0, plain text in the grey ramp", () => {
  const glyphs = Glyphs_Parse(GLYPH_TEXT);
  const chars = Conchars_Build(glyphs);
  assertEqual(chars.length, 128 * 128, "size");

  // Draw_ConbackVersion stamps ASCII into the console background as
  // 0x60 + index, so those cells use indices 1-15 only
  for (let code = 32; code < 127; code++) {
    for (const v of cell(chars, code).flatMap((r) => [...r])) {
      if (v !== 0 && v !== INK && v !== SHADOW) {
        throw new Error("char " + code + " has index " + v);
      }
    }
  }
  assertEqual(INK <= 15 && SHADOW >= 1, true, "ink within 1-15");
  assertEqual(inkOf(chars, 32), 0, "space is blank");
  assertEqual(inkOf(chars, 0), 0, "0 is blank");

  // 'A': the ink is the source's, and the shadow falls down-right of it
  const a = cell(chars, 65);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const on = Glyphs_Get(glyphs, 65)[y * 8 + x] === 1;
      assertEqual(a[y][x] === INK, on, "A ink at " + x + "," + y);
    }
  }
  assertEqual(a[7][6], SHADOW, "shadow down and right of the ink at (5,6)");
  assertEqual(a[0][2], INK, "the top bar");
  assertEqual(a[7][0], 0, "no shadow below the font's own bottom row");
});

Deno.test("conchars: the coloured half is the first half recoloured", () => {
  const chars = Conchars_Build(Glyphs_Parse(GLYPH_TEXT));
  for (let code = 32; code < 127; code++) {
    if (code >= 48 && code <= 57) continue; // digits too, below
    const plain = cell(chars, code).flatMap((r) => [...r]);
    const coloured = cell(chars, code + 128).flatMap((r) => [...r]);
    for (let i = 0; i < 64; i++) {
      assertEqual(coloured[i] === 0, plain[i] === 0, "mask of " + code);
      if (plain[i] === INK) {
        assertEqual(coloured[i], COLOUR_INK, "ink of " + code);
      }
    }
  }
  assertEqual(inkOf(chars, 128 + 65) > 0, true, "coloured A");
});

Deno.test("conchars: the codes Quake's code draws by number are drawn", () => {
  const chars = Conchars_Build(Glyphs_Parse(GLYPH_TEXT));

  // text cursor (console.ts 10 + blink, and 11 in insert mode)
  assertEqual(inkOf(chars, 10), 0, "10 is blank");
  assertEqual(inkOf(chars, 11), 64, "11 is a block");
  // menu cursor (12 + blink)
  assertEqual(inkOf(chars, 12) > 0 && inkOf(chars, 13) > 0, true, "arrows");
  assertEqual(
    cell(chars, 12).join() === cell(chars, 13).join(),
    false,
    "arrows differ",
  );
  // brackets
  assertEqual(cell(chars, 16).join(), cell(chars, 0x5b).join(), "[");
  assertEqual(cell(chars, 17).join(), cell(chars, 0x5d).join(), "]");
  // gold digits (sbar: 18 + digit)
  for (let d = 0; d < 10; d++) {
    const gold = cell(chars, 18 + d).flatMap((r) => [...r]);
    const plain = cell(chars, 48 + d).flatMap((r) => [...r]);
    for (let i = 0; i < 64; i++) {
      assertEqual(gold[i] === 0, plain[i] === 0, "gold digit " + d);
      if (plain[i] === INK) assertEqual(gold[i], GOLD_INK, "gold ink " + d);
    }
  }
  // the console bar: \x1d \x1e \x1f join into one line, rows 3-4
  const left = cell(chars, 29), mid = cell(chars, 30), right = cell(chars, 31);
  assertEqual(mid[3].join(), Array(8).fill(INK).join(), "bar row 3");
  assertEqual(mid[4].join(), Array(8).fill(INK).join(), "bar row 4");
  assertEqual(mid[2].join(), Array(8).fill(0).join(), "bar is thin");
  assertEqual(left[3][7], INK, "the left cap runs into the bar");
  assertEqual(right[3][0], INK, "the right cap runs into the bar");
  assertEqual(left[1][4], INK, "the left cap");
  assertEqual(right[1][3], INK, "the right cap");
  // the slider (menu.ts M_DrawSlider: 128 left, 129 bar, 130 right, 131 handle)
  for (let code = 128; code <= 131; code++) {
    assertEqual(inkOf(chars, code) > 0, true, "slider " + code);
  }
  assertEqual(
    cell(chars, 129)[3].join(),
    Array(8).fill(COLOUR_INK).join(),
    "slider bar",
  );
  assertEqual(
    inkOf(chars, 131) > inkOf(chars, 128),
    true,
    "the handle is the biggest",
  );
  // 1-9 and 14, 15, 28 are left blank
  for (const code of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15, 28, 127]) {
    assertEqual(inkOf(chars, code), 0, "blank " + code);
  }
});

Deno.test("conchars: a missing or extra glyph is refused", () => {
  const glyphs = Glyphs_Parse(GLYPH_TEXT);

  const missing = new Map(glyphs);
  missing.delete(0x41);
  throws(() => Conchars_Build(missing), /missing glyph 65/, "missing");

  for (const code of [0, 10, 29, 127, 128, 200]) {
    const extra = new Map(glyphs);
    extra.set(code, new Uint8Array(64));
    throws(
      () => Conchars_Build(extra),
      /is not printable ASCII/,
      "extra " + code,
    );
  }
});

function entryNames(wad: Uint8Array): string[] {
  const view = new DataView(wad.buffer, wad.byteOffset, wad.byteLength);
  const count = view.getInt32(4, true);
  const dir = view.getInt32(8, true);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    let name = "";
    for (let j = 0; j < 16 && wad[dir + i * 32 + 16 + j] !== 0; j++) {
      name += String.fromCharCode(wad[dir + i * 32 + 16 + j]);
    }
    names.push(name);
  }
  return names;
}

Deno.test("wad: Wad_Write round-trips through src/fs/wad.ts", () => {
  const lumps = [
    { name: "zeta", type: WAD_TYP_QPIC, data: new Uint8Array([1, 2, 3]) },
    { name: "alpha", type: 68, data: new Uint8Array([9, 8, 7, 6, 5]) },
    { name: "a_16char_name_x", type: 66, data: new Uint8Array(0) },
    { name: "mid_1", type: 64, data: new Uint8Array(8).fill(7) },
    { name: "*water", type: 68, data: new Uint8Array(4).fill(6) },
    { name: "+0button", type: 68, data: new Uint8Array(4).fill(5) },
  ];
  const wad = Wad_Write(lumps);
  assertEqual(
    entryNames(wad).join(),
    "*water,+0button,a_16char_name_x,alpha,mid_1,zeta",
    "sorted",
  );

  // the engine reads it back; a copy so that its view owns a fresh buffer
  wLoadWadFile(wad.slice().buffer);
  for (const lump of lumps) {
    const info = wGetLumpinfo(lump.name);
    assertEqual(info.name, lump.name, "name");
    assertEqual(info.type, lump.type, lump.name + " type");
    assertEqual(info.size, lump.data.length, lump.name + " size");
    assertEqual(info.disksize, lump.data.length, lump.name + " disksize");
    assertEqual(info.compression, 0, lump.name + " compression");
    assertEqual(info.filepos % 4, 0, lump.name + " is 4-byte aligned");
    const view = wGetLumpName(lump.name);
    assertEqual(
      sameBytes(
        view.data.subarray(view.offset, view.offset + view.size),
        lump.data,
      ),
      true,
      lump.name + " bytes",
    );
  }
  // lookup is case-insensitive, as in C
  assertEqual(wGetLumpinfo("ALPHA").name, "alpha", "case");
  assertEqual(wCleanupName("MiD_1"), "mid_1", "cleanup");
  throws(
    () => wGetLumpinfo("nothere"),
    /not found/,
    "a missing lump is fatal, as in C",
  );
});

Deno.test("wad: the padding is zero, the order of input does not matter", () => {
  const lumps = [
    { name: "a", type: 66, data: new Uint8Array([255]) },
    { name: "b", type: 66, data: new Uint8Array([254, 254]) },
    { name: "c", type: 66, data: new Uint8Array([253, 253, 253, 253, 253]) },
  ];
  const a = Wad_Write(lumps);
  const b = Wad_Write(lumps.slice().reverse());
  assertEqual(sameBytes(a, b), true, "order of input");
  // 12 header, then 1 + 3 pad, 2 + 2 pad, 5 + 3 pad, then 3 entries
  assertEqual(a.length, 12 + 4 + 4 + 8 + 3 * 32, "length");
  assertEqual(a.slice(13, 16).join(), "0,0,0", "pad after a");
  assertEqual(a.slice(18, 20).join(), "0,0", "pad after b");
  assertEqual(a.slice(25, 28).join(), "0,0,0", "pad after c");
  // entry: the 2 bytes after the type and compression are zero, and so is
  // the rest of the 16-byte name
  const dir = 28;
  assertEqual(a.slice(dir + 14, dir + 16).join(), "0,0", "entry pad");
  assertEqual(
    a.slice(dir + 17, dir + 32).every((v) => v === 0),
    true,
    "name pad",
  );
});

Deno.test("wad: bad names, types and duplicates are refused", () => {
  const lump = (name: string, type = 66) => ({
    name,
    type,
    data: new Uint8Array(1),
  });
  const bads = ["", "Upper", "has space", "a-b", "a*", "x".repeat(16), "café"];
  for (const bad of bads) {
    throws(() => Wad_Write([lump(bad)]), /bad lump name/, JSON.stringify(bad));
  }
  // a number matches the pattern as text, as a name read from JSON may be
  throws(() => Wad_Write([lump(JSON.parse("5"))]), /bad lump name/, "5");
  assertEqual(
    Wad_Write([lump("x".repeat(15))]).length > 0,
    true,
    "15 characters fit",
  );
  throws(
    () => Wad_Write([lump("a"), lump("a")]),
    /duplicate lump a/,
    "duplicate",
  );
  throws(() => Wad_Write([lump("a", 256)]), /bad type/, "type 256");
  throws(() => Wad_Write([lump("a", -1)]), /bad type/, "type -1");
  throws(() => Wad_Write([lump("a", 1.5)]), /bad type/, "type 1.5");
  assertEqual(Wad_Write([]).length, 12, "an empty wad is its header");
});

/** A qpic's width, height and indices */
function qpic(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  assertEqual(bytes.length, 8 + width * height, "qpic length");
  return { width, height, data: bytes.subarray(8) };
}

Deno.test("gfx: gfx.wad holds conchars and the four pics, with the engine's sizes", () => {
  const gfx = Gfx_Build(GLYPH_TEXT, PALETTE);
  // the HUD lumps are in it too (menus_test.ts)
  const names = entryNames(gfx.wad);
  for (const name of ["backtile", "conchars", "disc", "net", "turtle"]) {
    assertEqual(names.includes(name), true, name + " is in gfx.wad");
  }
  wLoadWadFile(gfx.wad.slice().buffer);
  assertEqual(wGetLumpinfo("conchars").size, 16384, "conchars");

  const sizes = {
    backtile: [64, 64],
    disc: [24, 24],
    net: [32, 32],
    turtle: [32, 32],
  };
  for (const [name, [w, h]] of Object.entries(sizes)) {
    const view = wGetLumpName(name);
    const pic = qpic(view.data.subarray(view.offset, view.offset + view.size));
    assertEqual(pic.width + "x" + pic.height, w + "x" + h, name);
    // not blank, not one flat colour
    assertEqual(new Set(pic.data).size > 2, true, name + " has detail");
  }

  // the menu, screen and help pictures follow it (menus_test.ts)
  assertEqual(gfx.lmps[0].name, "gfx/conback.lmp", "first loose file");
  const conback = qpic(gfx.lmps[0].data);
  assertEqual(conback.width + "x" + conback.height, "320x200", "conback");
  assertEqual(conback.data.includes(255), false, "conback is opaque");
});

Deno.test("gfx: the pics use transparency where they should", () => {
  const gfx = Gfx_Build(GLYPH_TEXT, PALETTE);
  wLoadWadFile(gfx.wad.slice().buffer);
  const pic = (name: string) => {
    const v = wGetLumpName(name);
    return qpic(v.data.subarray(v.offset, v.offset + v.size));
  };
  for (const name of ["disc", "net", "turtle"]) {
    assertEqual(
      pic(name).data.includes(255),
      true,
      name + " has transparent pixels",
    );
    assertEqual(pic(name).data[0], 255, name + " corner");
  }
  assertEqual(pic("backtile").data.includes(255), false, "backtile is opaque");

  // backtile tiles: the drawing repeats every 16 pixels along the diagonals
  // and is made to wrap at 64, so a tile and its neighbour join on the lattice
  const tile = pic("backtile").data;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const onLattice = ((x + y) & 15) === 0 || ((x - y) & 15) === 0;
      assertEqual(
        tile[y * 64 + x] === 36,
        onLattice,
        "lattice at " + x + "," + y,
      );
    }
  }
});

Deno.test("gfx: two builds are byte-identical", () => {
  const a = Gfx_Build(GLYPH_TEXT, PALETTE);
  const b = Gfx_Build(GLYPH_TEXT, PALETTE);
  assertEqual(sameBytes(a.wad, b.wad), true, "gfx.wad");
  assertEqual(sameBytes(a.conchars, b.conchars), true, "conchars");
  assertEqual(a.lmps.length, b.lmps.length, "loose file count");
  for (let i = 0; i < a.lmps.length; i++) {
    assertEqual(a.lmps[i].name, b.lmps[i].name, "name " + i);
    assertEqual(
      sameBytes(a.lmps[i].data, b.lmps[i].data),
      true,
      a.lmps[i].name,
    );
  }
});

Deno.test("png: Png_Encode writes a valid PNG", async () => {
  const rgb = new Uint8Array(3 * 4 * 2).map((_, i) => i * 7);
  const png = await Png_Encode(4, 2, rgb);
  assertEqual(png.slice(0, 8).join(), "137,80,78,71,13,10,26,10", "signature");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assertEqual(view.getUint32(16), 4, "width");
  assertEqual(view.getUint32(20), 2, "height");
  assertEqual(png[24] + "," + png[25], "8,2", "8-bit RGB");

  // walk the chunks: IHDR, IDAT, IEND, each with a correct CRC
  const types: string[] = [];
  let pos = 8;
  let idat = null;
  while (pos < png.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(...png.slice(pos + 4, pos + 8));
    types.push(type);
    let c = 0xffffffff;
    for (let i = pos + 4; i < pos + 8 + len; i++) {
      c ^= png[i];
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    assertEqual(
      (c ^ 0xffffffff) >>> 0,
      view.getUint32(pos + 8 + len),
      type + " crc",
    );
    if (type === "IDAT") idat = png.slice(pos + 8, pos + 8 + len);
    pos += 12 + len;
  }
  assertEqual(types.join(), "IHDR,IDAT,IEND", "chunks");

  assertExists(idat, "an IDAT chunk");
  // the pixels come back out of the zlib stream, a filter byte per row
  const raw = new Uint8Array(
    await new Response(
      new Blob([idat]).stream().pipeThrough(new DecompressionStream("deflate")),
    ).arrayBuffer(),
  );
  assertEqual(raw.length, (12 + 1) * 2, "raw length");
  assertEqual(raw[0] + "," + raw[13], "0,0", "filter none");
  assertEqual(sameBytes(raw.slice(1, 13), rgb.slice(0, 12)), true, "row 0");
  assertEqual(sameBytes(raw.slice(14, 26), rgb.slice(12, 24)), true, "row 1");
});

Deno.test("png: Render_Art renders every picture sheet", async () => {
  const files = await Render_Art(sources);
  assertEqual(
    Object.keys(files).sort().join(),
    [
      "conback.png",
      "conchars.png",
      "faces.png",
      "help0.png",
      "help1.png",
      "help2.png",
      "help3.png",
      "help4.png",
      "help5.png",
      "hud-bars.png",
      "hud-icons.png",
      "hud-numbers.png",
      "menus.png",
      "pics.png",
    ].join(),
    "files",
  );
  const dims = (png: Uint8Array) => {
    const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
    return v.getUint32(16) + "x" + v.getUint32(20);
  };
  assertEqual(dims(files["conchars.png"]), "512x512", "conchars x4");
  assertEqual(dims(files["conback.png"]), "960x600", "conback x3");
  assertEqual(files["pics.png"].length > 100, true, "pics");
});

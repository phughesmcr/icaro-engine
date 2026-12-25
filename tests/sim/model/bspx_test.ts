// BSPX lump table and RGBLIGHTING (Quakespasm-Spiked Q1BSPX_Setup,
// Q1BSPX_FindLump and Mod_LoadLighting). Every map here is synthetic:
// commercial data must never be committed.

import { assertEqual } from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import { Model } from "../../../src/sim/model/types.ts";
import type {
  BspxLump,
  SyntheticFormat,
} from "../../../tools/formats/synthetic_bsp.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const model_mod = await import("../../../src/sim/model/load.ts");
await import("../../../src/client/session.ts");
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
const { TR_AsDedicated, TR_BindClient } = await import(
  "../../support/render_bind.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();

const LIGHT_LEN = 128; // smallMap's lit face reads from lightofs 64

function monoLighting() {
  const out = new Uint8Array(LIGHT_LEN);
  for (let i = 0; i < LIGHT_LEN; i++) out[i] = i;
  return out;
}

// RGB samples: r = 10, g = 20, b = sample number
function rgbLighting(samples: number): Uint8Array {
  const out = new Uint8Array(samples * 3);
  for (let i = 0; i < samples; i++) {
    out[i * 3] = 10;
    out[i * 3 + 1] = 20;
    out[i * 3 + 2] = i & 255;
  }
  return out;
}

function addFile(name: string, bytes: Uint8Array): void {
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
}

let mapSerial = 0;

function loadBytes(bytes: Uint8Array, lit: Uint8Array | null = null): Model {
  const name = "maps/__bspx_" + (mapSerial++);
  addFile(name + ".bsp", bytes);
  if (lit !== null) addFile(name + ".lit", lit);
  return model_mod.modForName(name + ".bsp", true);
}

function mapWith(
  bspx: BspxLump[],
  { mono = true, bsp2 = false }: { mono?: boolean; bsp2?: SyntheticFormat } =
    {},
): Uint8Array {
  const lighting = mono ? monoLighting() : undefined;
  return writeMap(bsp2, { ...smallMap(), lighting, bspx });
}

function assertRgb(mod: Model, message: string): void {
  assertEqual(mod.litfile, true, message + ": litfile");
  assertEqual(mod.lightdata?.length, LIGHT_LEN * 3, message + ": RGB length");
  assertEqual(mod.lightdata?.[70 * 3], 10, message + ": red");
  assertEqual(mod.lightdata?.[70 * 3 + 1], 20, message + ": green");
  assertEqual(mod.lightdata?.[70 * 3 + 2], 70, message + ": blue");
  assertEqual(mod.surfaces?.sampleOffset[1], 64 * 3, message + ": lightofs*3");
}

function assertMono(mod: Model, message: string, lightofs = [64]): void {
  assertEqual(mod.litfile, false, message + ": litfile");
  assertEqual(mod.lightdata?.length, LIGHT_LEN, message + ": mono length");
  assertEqual(mod.lightdata?.[70], 70, message + ": mono sample");
  assertEqual(
    mod.surfaces?.sampleOffset.slice(1, 2).join(),
    lightofs.join(),
    message + ": lightofs",
  );
}

Deno.test("RGBLIGHTING is used as RGB lightdata when there is no .lit", () => {
  assertRgb(
    loadBytes(mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]])),
    "BSP29",
  );
  assertRgb(
    loadBytes(mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]], {
      bsp2: true,
    })),
    "BSP2",
  );
  assertRgb(
    loadBytes(mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]], {
      bsp2: "2psb",
    })),
    "2PSB",
  );
});

Deno.test("RGBLIGHTING is found among unknown lumps, which are ignored", () => {
  const mod = loadBytes(mapWith([
    ["LIGHTINGDIR", new Uint8Array(2)],
    ["SOMETHING_NEW", new Uint8Array(13)],
    ["RGBLIGHTING", rgbLighting(LIGHT_LEN)],
  ]));
  assertRgb(mod, "mixed table");
});

// E5BGR9 words: mantissas r, g, b and the shared exponent in the top 5 bits
function e5bgr9(
  samples: number,
  r: number,
  g: number,
  b: number,
  e: number,
): Uint8Array {
  const out = new Uint8Array(samples * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples; i++) {
    view.setUint32(i * 4, (r | g << 9 | b << 18 | e << 27) >>> 0, true);
  }
  return out;
}

function hdrLit(words: Uint8Array): Uint8Array {
  const lit = new Uint8Array(8 + words.length);
  lit.set(new TextEncoder().encode("QLIT"), 0);
  new DataView(lit.buffer).setInt32(4, 0x10001, true);
  lit.set(words, 8);
  return lit;
}

// exponent 16: a mantissa m is m * 2^-8, so byte m/2; 511 at exponent 17 clips
const HDR = e5bgr9(LIGHT_LEN, 256, 128, 2, 16);

function assertHdr(mod: Model, message: string): void {
  assertEqual(mod.litfile, true, message + ": litfile");
  assertEqual(mod.lightdata?.length, LIGHT_LEN * 3, message + ": RGB length");
  assertEqual(
    mod.lightdata?.subarray(0, 3).join(),
    "128,64,1",
    message + ": decoded",
  );
  assertEqual(mod.surfaces?.sampleOffset[1], 64 * 3, message + ": lightofs*3");
}

Deno.test("LIGHTING_E5BGR9 is the lighting before RGBLIGHTING", () => {
  const lumps: BspxLump[] = [
    ["RGBLIGHTING", rgbLighting(LIGHT_LEN)],
    ["LIGHTING_E5BGR9", HDR],
  ];
  assertHdr(loadBytes(mapWith(lumps)), "with mono");
  assertHdr(loadBytes(mapWith(lumps, { mono: false })), "no mono lump");

  const bright = loadBytes(mapWith([
    ["LIGHTING_E5BGR9", e5bgr9(LIGHT_LEN, 511, 0, 0, 17)],
  ]));
  assertEqual(bright.lightdata?.[0], 255, "over 255/128 clips");
});

Deno.test("an HDR .lit (version 0x10001) is the lighting", () => {
  assertHdr(loadBytes(mapWith([]), hdrLit(HDR)), "HDR .lit");
  assertMono(
    loadBytes(mapWith([]), hdrLit(HDR.subarray(4))),
    "an HDR .lit of the wrong size",
  );
});

Deno.test("a good .lit wins over RGBLIGHTING (Quakespasm-Spiked order)", () => {
  const lit = new Uint8Array(8 + LIGHT_LEN * 3);
  lit.set(new TextEncoder().encode("QLIT"), 0);
  lit[4] = 1;
  lit.fill(99, 8);
  const mod = loadBytes(
    mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]]),
    lit,
  );
  assertEqual(mod.litfile, true, "litfile");
  assertEqual(mod.lightdata?.[70 * 3], 99, ".lit red");
});

Deno.test("RGBLIGHTING of the wrong size is ignored for the mono lump", () => {
  assertMono(
    loadBytes(mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN - 1)]])),
    "short",
  );
  assertMono(
    loadBytes(mapWith([["RGBLIGHTING", new Uint8Array(0)]])),
    "empty",
  );
});

Deno.test("RGBLIGHTING is the only lighting when the mono lump is empty", () => {
  const mod = loadBytes(
    mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]], { mono: false }),
  );
  assertRgb(mod, "no mono lump");
});

Deno.test("a bad BSPX table is ignored and the map still loads", () => {
  const good = mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]]);
  const view = new DataView(good.buffer);
  let tableAt = -1; // the table's "BSPX"
  for (let i = 0; i + 4 <= good.length && tableAt < 0; i += 4) {
    if (
      good[i] === 0x42 && good[i + 1] === 0x53 && good[i + 2] === 0x50 &&
      good[i + 3] === 0x58
    ) tableAt = i;
  }

  const badMagic = good.slice();
  badMagic[tableAt + 3] = 0x59; // "BSPY"
  assertMono(loadBytes(badMagic), "bad magic");

  const negCount = good.slice();
  new DataView(negCount.buffer).setInt32(tableAt + 4, -1, true);
  assertMono(loadBytes(negCount), "negative count");

  const hugeCount = good.slice();
  new DataView(hugeCount.buffer).setInt32(tableAt + 4, 1 << 20, true);
  assertMono(loadBytes(hugeCount), "count past the end of the file");

  const pastEnd = good.slice();
  new DataView(pastEnd.buffer).setInt32(
    tableAt + 8 + 28,
    view.getInt32(tableAt + 8 + 28, true) + 4096,
    true,
  );
  assertMono(loadBytes(pastEnd), "lump past the end of the file");

  const negOfs = good.slice();
  new DataView(negOfs.buffer).setInt32(tableAt + 8 + 24, -4, true);
  assertMono(loadBytes(negOfs), "negative lump offset");

  // a table cut off after its magic
  const cut = good.slice(0, tableAt + 6);
  assertMono(loadBytes(cut), "truncated table");
});

Deno.test("a BSP without a BSPX table, or with an empty one, loads as before", () => {
  assertMono(loadBytes(mapWith([])), "no table");
  const plain = writeMap(false, { ...smallMap(), lighting: monoLighting() });
  // an empty table: "BSPX" and a zero count after the lumps
  const empty = new Uint8Array(plain.length + 8);
  empty.set(plain, 0);
  empty.set(new TextEncoder().encode("BSPX"), plain.length);
  assertMono(loadBytes(empty), "empty table");
});

Deno.test("a dedicated server does not read RGBLIGHTING", () => {
  // game_server.ts: modSetLoadClientAssets(false), no uploader
  TR_AsDedicated(() => {
    assertMono(
      loadBytes(mapWith([["RGBLIGHTING", rgbLighting(LIGHT_LEN)]])),
      "dedicated",
      [],
    );
  });
});

Deno.test("parseBspxTable and findBspxLump validate bounds and handle corrupt tables directly", async () => {
  const {
    BSP_FORMAT_29,
    findBspxLump,
    parseBspxTable,
  } = await import("../../../src/sim/model/bsp_bspx.ts");
  const { HEADER_LUMPS, LUMP_ENTITIES } = await import(
    "../../../src/sim/model/bspfile.ts"
  );

  /** `ofs` and `len` replace what the entry says of its data */
  type Entry = [name: string, data: Uint8Array, ofs?: number, len?: number];

  // Build a minimal valid BSPX buffer with two entries, including duplicate name
  function makeBspxBuffer(entries: Entry[], lumpEnd = 128) {
    const tableOfs = (lumpEnd + 3) & ~3;
    let payloadOfs = tableOfs + 8 + entries.length * 32;
    let total = payloadOfs;
    for (const [, data] of entries) total += (data.length + 3) & ~3;

    const bytes = new Uint8Array(total);
    const view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("BSPX"), tableOfs);
    view.setInt32(tableOfs + 4, entries.length, true);
    for (let i = 0; i < entries.length; i++) {
      const [name, data, overrideOfs, overrideLen] = entries[i];
      const e = tableOfs + 8 + i * 32;
      bytes.set(new TextEncoder().encode(name), e);
      const ofs = overrideOfs !== undefined ? overrideOfs : payloadOfs;
      const len = overrideLen !== undefined ? overrideLen : data.length;
      view.setInt32(e + 24, ofs, true);
      view.setInt32(e + 28, len, true);
      if (data.length > 0 && payloadOfs + data.length <= total) {
        bytes.set(data, payloadOfs);
      }
      payloadOfs += (data.length + 3) & ~3;
    }

    const lumps = Array.from({ length: HEADER_LUMPS }, () => ({
      fileofs: 0,
      filelen: 0,
    }));
    lumps[0] = { fileofs: 124, filelen: lumpEnd - 124 };
    return { bytes, view, lumps, tableOfs };
  }

  const ok = makeBspxBuffer([
    ["RGBLIGHTING", new Uint8Array([1, 2, 3])],
    ["RGBLIGHTING", new Uint8Array([9, 9, 9, 9])], // duplicate: first wins
    ["LMSHIFT", new Uint8Array([4, 5])],
  ]);
  const table = parseBspxTable(ok.bytes, ok.view, ok.lumps);
  assertEqual(table !== null, true, "valid table parsed");
  const ctx = {
    mod: new Model(),
    bytes: ok.bytes,
    view: ok.view,
    format: BSP_FORMAT_29,
    lumps: ok.lumps,
    bspxLumps: table,
  };
  assertEqual(
    findBspxLump(ctx, "RGBLIGHTING")?.filelen,
    3,
    "first duplicate entry wins",
  );
  assertEqual(findBspxLump(ctx, "LMSHIFT")?.filelen, 2, "second lump found");
  assertEqual(findBspxLump(ctx, "MISSING"), null, "missing lump returns null");
  assertEqual(
    findBspxLump({ ...ctx, bspxLumps: null }, "RGBLIGHTING"),
    null,
    "null table returns null",
  );

  // Short standard lump directory
  assertEqual(
    parseBspxTable(ok.bytes, ok.view, ok.lumps.slice(0, HEADER_LUMPS - 1)),
    null,
    "short lump directory rejected",
  );

  // Negative standard lump offset / length
  const negStdOfs = ok.lumps.map((l) => ({ ...l }));
  negStdOfs[1] = { fileofs: -4, filelen: 4 };
  assertEqual(
    parseBspxTable(ok.bytes, ok.view, negStdOfs),
    null,
    "negative standard lump offset rejected",
  );

  const negStdLen = ok.lumps.map((l) => ({ ...l }));
  negStdLen[1] = { fileofs: 4, filelen: -4 };
  assertEqual(
    parseBspxTable(ok.bytes, ok.view, negStdLen),
    null,
    "negative standard lump length rejected",
  );

  // Standard lump past EOF
  const pastStd = ok.lumps.map((l) => ({ ...l }));
  pastStd[1] = { fileofs: ok.bytes.length, filelen: 4 };
  assertEqual(
    parseBspxTable(ok.bytes, ok.view, pastStd),
    null,
    "standard lump past EOF rejected",
  );

  // Truncated BSPX entry table and corrupt entry spans
  const shortView = new DataView(ok.bytes.buffer, 0, ok.tableOfs + 6);
  assertEqual(
    parseBspxTable(ok.bytes, shortView, ok.lumps),
    null,
    "DataView truncated mid-header rejected",
  );

  const negEntryLen = makeBspxBuffer([
    ["RGBLIGHTING", new Uint8Array(4), 128, -8],
  ]);
  assertEqual(
    parseBspxTable(negEntryLen.bytes, negEntryLen.view, negEntryLen.lumps),
    null,
    "negative BSPX lump length rejected",
  );

  const overflowEntry = makeBspxBuffer([
    ["RGBLIGHTING", new Uint8Array(4), 0x7ffffff0, 32],
  ]);
  assertEqual(
    parseBspxTable(
      overflowEntry.bytes,
      overflowEntry.view,
      overflowEntry.lumps,
    ),
    null,
    "overflowing BSPX lump span rejected",
  );

  // Diagnostic callback reports misaligned non-entity standard lumps and BSPX lumps
  const diags: unknown[][] = [];
  const mis = makeBspxBuffer([["RGBLIGHTING", new Uint8Array(4), 129, 3]], 129);
  mis.lumps[LUMP_ENTITIES] = { fileofs: 125, filelen: 4 }; // entities exempt
  mis.lumps[1] = { fileofs: 125, filelen: 4 }; // misaligned standard lump
  const misTable = parseBspxTable(
    mis.bytes,
    mis.view,
    mis.lumps,
    "maps/test.bsp",
    (fmt, ...args) => diags.push([fmt, ...args]),
  );
  assertEqual(misTable !== null, true, "misaligned but in-bounds table loads");
  assertEqual(diags.length, 2, "both standard and BSPX misalignment reported");
});

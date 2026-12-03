// Icaro's own base pak (docs/base-content.md step 1): the builder is
// deterministic and pinned, fits its budget, holds the core files, and
// src/core/pak.ts exempts that pak, and only that pak, from com_modified.

import { fileURLToPath } from "node:url";
import { com_args_state } from "../src/core/com_args_state.ts";
import {
  BASE_PAK_SHA256,
  BASE_PAK_SIZE,
  COM_LoadPackFile,
} from "../src/core/pak.ts";
import { SHA256_Hex } from "../src/core/sha256.ts";
import { COM_GameDirIsValid } from "../src/platform/sys.ts";
import {
  Base_Build,
  BASE_COPIED_FILES,
  BASE_GENERATOR_SOURCES,
  BASE_PAK_BUDGET,
  BASE_PAK_PATH,
} from "../tools/base/build.js";
import { Colormap_Build } from "../tools/base/colormap.js";
import { Pak_Write } from "../tools/base/pak.js";
import { Base_ReadSources } from "../tools/base/sources.js";

const BASE_DIR = fileURLToPath(new URL("../base", import.meta.url));

// LibreQuake's gfx/palette.lmp, which is also byte-identical to id's
const PALETTE_SHA256 =
  "6b20b5bc4ea965ef1852b05670d043ca16148a0ecad4e63028121c8aebc268fe";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

async function webCryptoHex(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

function build() {
  return Base_Build(Base_ReadSources(BASE_DIR));
}

// The names and sizes in a pak's directory
function directory(pak) {
  const view = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  const ofs = view.getInt32(4, true);
  const len = view.getInt32(8, true);
  const names = [];
  for (let i = 0; i < len / 64; i++) {
    let name = "";
    for (let j = 0; j < 56 && pak[ofs + i * 64 + j] !== 0; j++) {
      name += String.fromCharCode(pak[ofs + i * 64 + j]);
    }
    names.push(name);
  }
  return names;
}

// Runs fn with com_modified false, then puts it back
function withModifiedFlag(fn) {
  const saved = com_args_state.com_modified;
  com_args_state.com_modified = false;
  try {
    fn();
  } finally {
    com_args_state.com_modified = saved;
  }
}

Deno.test("base: two builds give identical bytes, pinned in pak.ts", async () => {
  const a = build();
  const b = build();
  assertEqual(a.byteLength, b.byteLength, "same size");
  assertEqual(a.every((v, i) => v === b[i]), true, "same bytes");

  // The pins src/core/pak.ts recognises the pak by: update them with the
  // sources (deno task base-build prints both)
  assertEqual(a.byteLength, BASE_PAK_SIZE, "BASE_PAK_SIZE");
  assertEqual(await webCryptoHex(a), BASE_PAK_SHA256, "BASE_PAK_SHA256");
});

Deno.test("base: the synchronous SHA-256 agrees with Web Crypto", async () => {
  // empty, one block short of the length field, over it, and several blocks
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const bytes = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
    assertEqual(SHA256_Hex(bytes), await webCryptoHex(bytes), "length " + n);
  }
  // not at the start of its buffer
  const big = new Uint8Array(300).map((_, i) => i & 255);
  assertEqual(
    SHA256_Hex(big.subarray(7, 200)),
    await webCryptoHex(big.slice(7, 200)),
    "a view",
  );
});

Deno.test("base: the pak is within its 2 MiB budget", () => {
  assertEqual(BASE_PAK_BUDGET, 2 * 1024 * 1024, "the budget");
  const size = build().byteLength;
  if (size > BASE_PAK_BUDGET) throw new Error("pak is " + size + " bytes");
});

Deno.test("base: the build refuses an over-budget pak or a stray source", () => {
  const sources = Base_ReadSources(BASE_DIR);
  const big = new Map(sources);
  big.set("quake.rc", new Uint8Array(BASE_PAK_BUDGET));
  let threw = false;
  try {
    Base_Build(big);
  } catch {
    threw = true;
  }
  assertEqual(threw, true, "over budget");

  const stray = new Map(sources);
  stray.set("stray.dat", new Uint8Array(4));
  threw = false;
  try {
    Base_Build(stray);
  } catch {
    threw = true;
  }
  assertEqual(threw, true, "unexpected source");
});

Deno.test("base: a generator's source is required, and the glyph source is not copied", () => {
  const sources = Base_ReadSources(BASE_DIR);
  assertEqual(BASE_GENERATOR_SOURCES.join(), "fonts/small.glyphs", "sources");
  for (const name of BASE_GENERATOR_SOURCES) {
    assertEqual(sources.has(name), true, name + " is committed");
    assertEqual(
      BASE_COPIED_FILES.includes(name),
      false,
      name + " is not copied",
    );
  }
  assertEqual(
    directory(build()).includes("fonts/small.glyphs"),
    false,
    "not in the pak",
  );

  const without = new Map(sources);
  without.delete("fonts/small.glyphs");
  let threw = false;
  try {
    Base_Build(without);
  } catch (e) {
    threw = /missing fonts\/small.glyphs/.test(e.message);
  }
  assertEqual(threw, true, "missing glyph source");

  // a bad glyph source fails the build with the parser's message
  const bad = new Map(sources);
  bad.set(
    "fonts/small.glyphs",
    new TextEncoder().encode("glyph 65\n.###....\n"),
  );
  threw = false;
  try {
    Base_Build(bad);
  } catch (e) {
    threw = /has 1 rows, not 8/.test(e.message);
  }
  assertEqual(threw, true, "bad glyph source");
});

Deno.test("base: the pak holds the core files", () => {
  const pak = build();
  const names = directory(pak);
  const want = [
    "docs/librequake-copying",
    "gfx.wad",
    "gfx/colormap.lmp",
    "gfx/conback.lmp",
    "gfx/palette.lmp",
    "progs.dat",
    "progs/player.mdl",
    "quake.rc",
  ];
  // plus the loose menu, screen and help pictures (base_menus_test.js lists
  // them all), the sounds (base_sounds_test.js) and the two maps
  // (base_maps_test.js): they are the only other files, under gfx/, sound/
  // and maps/
  const core = names.filter((n) => want.includes(n));
  assertEqual(core.join(","), want.join(","), "core files, sorted");
  for (const n of names) {
    if (want.includes(n)) continue;
    assertEqual(
      /^gfx\/[a-z0-9_]+\.lmp$/.test(n) ||
        /^sound\/[a-z0-9_]+\/[a-z0-9_]+\.wav$/.test(n) ||
        /^maps\/[a-z0-9_]+\.bsp$/.test(n),
      true,
      "extra file " + n,
    );
  }
  assertEqual(
    names.length,
    want.length + 29 + 6 + 6 + 13 + 2,
    "directory size",
  );
  for (const name of BASE_COPIED_FILES) {
    assertEqual(names.includes(name), true, name);
  }
  assertEqual(BASE_PAK_PATH, "icaro/id1/pak0.pak", "BASE_PAK_PATH");

  const pack = COM_LoadPackFile("base.pak", pak.buffer.slice(0));
  const sizes = new Map(pack.files.map((f) => [f.name, f.filelen]));
  assertEqual(sizes.get("gfx/palette.lmp"), 768, "palette.lmp size");
  assertEqual(sizes.get("gfx/colormap.lmp"), 16384, "colormap.lmp size");
  assertEqual(sizes.get("gfx/conback.lmp"), 8 + 320 * 200, "conback.lmp size");
  assertEqual(sizes.get("gfx.wad") > 16384, true, "gfx.wad holds conchars");

  const rc = new TextDecoder().decode(
    new Uint8Array(
      pak.buffer,
      pack.files.find((f) => f.name === "quake.rc").filepos,
      sizes.get("quake.rc"),
    ),
  );
  for (
    const line of [
      "exec default.cfg",
      "exec config.cfg",
      "exec autoexec.cfg",
      "stuffcmds",
    ]
  ) {
    assertEqual(rc.includes(line + "\n"), true, "quake.rc has " + line);
  }
  assertEqual(rc.includes("\r"), false, "quake.rc is LF");
});

Deno.test("base: the palette is LibreQuake's, and the licence text ships with it", async () => {
  const sources = Base_ReadSources(BASE_DIR);
  assertEqual(
    await webCryptoHex(sources.get("gfx/palette.lmp")),
    PALETTE_SHA256,
    "palette",
  );
  const licence = new TextDecoder().decode(
    sources.get("docs/librequake-copying"),
  );
  assertEqual(
    licence.includes("Contributors to the LibreQuake project"),
    true,
    "copyright line",
  );
  assertEqual(
    licence.includes("Neither the name of the LibreQuake project"),
    true,
    "BSD 3-clause clause",
  );
});

Deno.test("base: the colormap is Quake's shape, with fullbrights unshaded", () => {
  const palette = Base_ReadSources(BASE_DIR).get("gfx/palette.lmp");
  const cm = Colormap_Build(palette);
  assertEqual(cm.byteLength, 16384, "64 rows of 256");
  for (let level = 0; level < 64; level++) {
    for (let c = 224; c < 256; c++) {
      assertEqual(cm[level * 256 + c], c, "fullbright " + c);
    }
  }
  // the last row is black, for every shaded colour
  for (let c = 0; c < 224; c++) {
    assertEqual(cm[63 * 256 + c], 0, "row 63 colour " + c);
  }
  // a bright row maps white to a near-white colour
  assertEqual(palette[cm[0 * 256 + 15] * 3] > 200, true, "row 0 stays bright");
});

Deno.test("base: Pak_Write sorts, packs and refuses bad names", () => {
  const entry = (name, text) => ({
    name,
    data: new TextEncoder().encode(text),
  });
  const a = Pak_Write([
    entry("b/two", "22"),
    entry("a/one", "1"),
    entry("B/up", "3"),
  ]);
  const b = Pak_Write([
    entry("B/up", "3"),
    entry("a/one", "1"),
    entry("b/two", "22"),
  ]);
  assertEqual(
    a.every((v, i) => v === b[i]) && a.length === b.length,
    true,
    "order of input",
  );
  assertEqual(directory(a).join(","), "B/up,a/one,b/two", "code unit order");
  assertEqual(a.length, 12 + 1 + 1 + 2 + 3 * 64, "no padding");

  for (const bad of ["", "x".repeat(56), "sp ace", "café"]) {
    let threw = false;
    try {
      Pak_Write([entry(bad, "x")]);
    } catch {
      threw = true;
    }
    assertEqual(threw, true, "refuses " + JSON.stringify(bad));
  }
  let threw = false;
  try {
    Pak_Write([entry("a", "1"), entry("a", "2")]);
  } catch {
    threw = true;
  }
  assertEqual(threw, true, "refuses a duplicate");
});

Deno.test("base: Icaro's own pak is not a modified game", () => {
  const pak = build();
  withModifiedFlag(() => {
    COM_LoadPackFile("pak0.pak", pak.buffer.slice(0));
    assertEqual(com_args_state.com_modified, false, "not modified");
  });
});

Deno.test("base: any other pak is still modified, however it is named", () => {
  const pak = build();

  // one byte changed, the directory the same
  const flipped = pak.slice();
  flipped[12] ^= 1; // the first byte of the first file
  assertEqual(
    SHA256_Hex(flipped) === BASE_PAK_SHA256,
    false,
    "the flip changes the hash",
  );
  withModifiedFlag(() => {
    COM_LoadPackFile("pak0.pak", flipped.buffer.slice(0));
    assertEqual(com_args_state.com_modified, true, "one byte flipped");
  });

  // Icaro's directory and name, someone else's files, same length
  const forged = Pak_Write(
    BASE_COPIED_FILES.map((name) => ({ name, data: new Uint8Array(1) })),
  );
  withModifiedFlag(() => {
    COM_LoadPackFile("icaro/id1/pak0.pak", forged.buffer.slice(0));
    assertEqual(
      com_args_state.com_modified,
      true,
      "forged pak under Icaro's path",
    );
  });

  // an extra file
  const extra = Pak_Write([
    ...BASE_COPIED_FILES.map((name) => ({ name, data: new Uint8Array(1) })),
    { name: "progs/extra.dat", data: new Uint8Array(1) },
  ]);
  withModifiedFlag(() => {
    COM_LoadPackFile("pak0.pak", extra.buffer.slice(0));
    assertEqual(com_args_state.com_modified, true, "another pak");
  });
});

Deno.test("base: Icaro's pak after a third-party pak leaves com_modified set", () => {
  const other = Pak_Write([{ name: "maps/x.bsp", data: new Uint8Array(4) }]);
  withModifiedFlag(() => {
    COM_LoadPackFile("pak0.pak", other.buffer.slice(0));
    assertEqual(com_args_state.com_modified, true, "the other pak");
    COM_LoadPackFile("pak0.pak", build().buffer.slice(0));
    assertEqual(com_args_state.com_modified, true, "still set");
  });
});

Deno.test("base: icaro is a reserved game directory", () => {
  assertEqual(COM_GameDirIsValid("icaro"), false, "icaro");
  assertEqual(COM_GameDirIsValid("ICARO"), false, "ICARO");
  assertEqual(COM_GameDirIsValid("icaro2"), true, "icaro2");
});

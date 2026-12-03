// Icaro's own base pak (docs/base-content.md step 1): the builder fits its
// budget and holds the core files, and src/core/pak.ts exempts a pak that holds
// the base's marker file, and no other, from com_modified. The pak here is
// built without progs.dat (no QuakeC compiler needed); tests/base_qc_test.js
// builds it with.

import { fileURLToPath } from "node:url";
import { com_args_state } from "../src/core/com_args_state.ts";
import { BASE_PAK_MARKER, COM_LoadPackFile } from "../src/core/pak.ts";
import { COM_GameDirIsValid } from "../src/platform/sys.ts";
import {
  Base_Build,
  BASE_COPIED_FILES,
  BASE_GENERATOR_SOURCES,
  BASE_PAK_BUDGET,
  BASE_PAK_MARKER as BUILD_MARKER,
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

Deno.test("base: the marker file is the one pak.ts looks for, and progs.dat is packed when given", () => {
  assertEqual(BUILD_MARKER, BASE_PAK_MARKER, "marker name");
  const sources = Base_ReadSources(BASE_DIR);
  assertEqual(directory(build()).includes("progs.dat"), false, "no progs");
  assertEqual(directory(build()).includes(BASE_PAK_MARKER), true, "marker");
  const progs = new Uint8Array([1, 2, 3, 4]);
  const pak = Base_Build(sources, progs);
  assertEqual(directory(pak).includes("progs.dat"), true, "progs.dat packed");
  const pack = COM_LoadPackFile("base.pak", pak.buffer.slice(0));
  const f = pack.files.find((e) => e.name === "progs.dat");
  assertEqual(
    new Uint8Array(pak.buffer, f.filepos, f.filelen).join(),
    "1,2,3,4",
    "the bytes as given",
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
    "icaro-base.txt",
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
  // Icaro's name and files, without the marker
  const pak = Base_Build(Base_ReadSources(BASE_DIR));
  const without = Pak_Write(
    BASE_COPIED_FILES.map((name) => ({ name, data: new Uint8Array(1) })),
  );
  assertEqual(directory(without).includes(BASE_PAK_MARKER), false, "no marker");
  withModifiedFlag(() => {
    COM_LoadPackFile("icaro/id1/pak0.pak", without.buffer.slice(0));
    assertEqual(
      com_args_state.com_modified,
      true,
      "no marker, under Icaro's path",
    );
  });

  // the marker is a name in the directory, whatever the pak is called
  withModifiedFlag(() => {
    COM_LoadPackFile("renamed.pak", pak.buffer.slice(0));
    assertEqual(com_args_state.com_modified, false, "the marker, renamed");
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

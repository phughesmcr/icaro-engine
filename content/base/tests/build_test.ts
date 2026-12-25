// Icaro's own base pak (docs/wiki/base-content.md): the builder fits its
// budget and holds the core files. The pak here is
// built without progs.dat; content/base/tests/qc_test.ts builds it with the committed
// one.

import {
  assertEqual,
  assertExists,
  assertThrows,
} from "../../../tests/support/assert.ts";
import { fileURLToPath } from "node:url";
import { comLoadPackFile } from "../../../src/fs/game_files.ts";
import { GAME_MODULE_FILE } from "../../../src/fs/pak_format.ts";
import {
  Base_Build,
  BASE_COPIED_FILES,
  BASE_GENERATOR_SOURCES,
  BASE_MODULE_FILE,
  BASE_PAK_BUDGET,
  BASE_PAK_PATH,
} from "../gen/build.ts";
import { Colormap_Build } from "../gen/colormap.ts";
import { Pak_Write } from "../../../tools/formats/pak.js";
import { Source_Get } from "../gen/lump.ts";
import { Base_ReadSources } from "../gen/sources.ts";

const BASE_DIR = fileURLToPath(new URL("../", import.meta.url));

// Quake's gfx/palette.lmp, as in id1/pak0.pak (public domain, THIRD_PARTY.md)
const PALETTE_SHA256 =
  "6b20b5bc4ea965ef1852b05670d043ca16148a0ecad4e63028121c8aebc268fe";

async function webCryptoHex(
  bytes: Uint8Array,
): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
  );
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

function build() {
  return Base_Build(Base_ReadSources(BASE_DIR));
}

// The names and sizes in a pak's directory
function directory(pak: Uint8Array): string[] {
  const view = new DataView(pak.buffer, pak.byteOffset, pak.byteLength);
  const ofs = view.getInt32(4, true);
  const len = view.getInt32(8, true);
  const names: string[] = [];
  for (let i = 0; i < len / 64; i++) {
    let name = "";
    for (let j = 0; j < 56 && pak[ofs + i * 64 + j] !== 0; j++) {
      name += String.fromCharCode(pak[ofs + i * 64 + j]);
    }
    names.push(name);
  }
  return names;
}

Deno.test("base: the module file is the one pak.ts looks for, and progs.dat is packed when given", () => {
  assertEqual(BASE_MODULE_FILE, GAME_MODULE_FILE, "the module file's name");
  const sources = Base_ReadSources(BASE_DIR);
  assertEqual(directory(build()).includes("progs.dat"), false, "no progs");
  assertEqual(
    directory(build()).includes(BASE_MODULE_FILE),
    true,
    BASE_MODULE_FILE,
  );
  const progs = new Uint8Array([1, 2, 3, 4]);
  const pak = Base_Build(sources, progs);
  assertEqual(directory(pak).includes("progs.dat"), true, "progs.dat packed");
  const pack = comLoadPackFile("base.pak", pak.buffer.slice(0));
  const f = pack.files.find((e) => e.name === "progs.dat");
  assertExists(f, "progs.dat");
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
  assertThrows(() => Base_Build(big), /budget/, "over budget");

  const stray = new Map(sources);
  stray.set("stray.dat", new Uint8Array(4));
  assertThrows(() => Base_Build(stray), /stray\.dat/, "unexpected source");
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
    threw = e instanceof Error &&
      /missing fonts\/small.glyphs/.test(e.message);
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
    threw = e instanceof Error && /has 1 rows, not 8/.test(e.message);
  }
  assertEqual(threw, true, "bad glyph source");
});

Deno.test("base: the pak holds the core files", () => {
  const pak = build();
  const names = directory(pak);
  const want = [
    "csprogs.dat",
    "gfx.wad",
    "gfx/colormap.lmp",
    "gfx/conback.lmp",
    "gfx/palette.lmp",
    "icaro-module.txt",
    "particles/weather.cfg",
    "progs/pickup.mdl",
    "progs/player.mdl",
    "quake.rc",
  ];
  // plus the loose menu, screen and help pictures (menus_test.ts lists
  // them all), the sounds (sounds_test.ts) and the two maps
  // (maps_test.ts): they are the only other files, under gfx/, sound/
  // and maps/
  const core = names.filter((n) => want.includes(n));
  assertEqual(core.join(","), want.join(","), "core files, sorted");
  for (const n of names) {
    if (want.includes(n)) continue;
    assertEqual(
      /^gfx\/[a-z0-9_]+\.lmp$/.test(n) ||
        /^sound\/[a-z0-9_]+\/[a-z0-9_]+\.wav$/.test(n) ||
        /^maps\/[a-z0-9_]+\.(bsp|lit)$/.test(n),
      true,
      "extra file " + n,
    );
  }
  assertEqual(
    names.length,
    want.length + 31 + 6 + 6 + 19 + 3,
    "directory size",
  );
  for (const name of BASE_COPIED_FILES) {
    assertEqual(names.includes(name), true, name);
  }
  assertEqual(BASE_PAK_PATH, "icaro/icaro/pak0.pak", "BASE_PAK_PATH");

  const pack = comLoadPackFile("base.pak", pak.buffer.slice(0));
  const sizes = new Map(pack.files.map((f) => [f.name, f.filelen]));
  assertEqual(sizes.get("gfx/palette.lmp"), 768, "palette.lmp size");
  assertEqual(sizes.get("gfx/colormap.lmp"), 16384, "colormap.lmp size");
  assertEqual(sizes.get("gfx/conback.lmp"), 8 + 320 * 200, "conback.lmp size");
  const wadSize = sizes.get("gfx.wad");
  assertExists(wadSize, "gfx.wad");
  assertEqual(wadSize > 16384, true, "gfx.wad holds conchars");

  const rcFile = pack.files.find((f) => f.name === "quake.rc");
  assertExists(rcFile, "quake.rc");
  const rc = new TextDecoder().decode(
    new Uint8Array(pak.buffer, rcFile.filepos, rcFile.filelen),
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

Deno.test("base: the palette is Quake's, as in id1's pak0.pak", async () => {
  const sources = Base_ReadSources(BASE_DIR);
  assertEqual(
    await webCryptoHex(Source_Get(sources, "gfx/palette.lmp")),
    PALETTE_SHA256,
    "palette",
  );
});

Deno.test("base: the colormap is Quake's shape, with fullbrights unshaded", () => {
  const palette = Source_Get(
    Base_ReadSources(BASE_DIR),
    "gfx/palette.lmp",
  );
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
  const entry = (name: string, text: string) => ({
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
    assertThrows(
      () => Pak_Write([entry(bad, "x")]),
      /bad entry name/,
      "refuses " + JSON.stringify(bad),
    );
  }
  assertThrows(
    () => Pak_Write([entry("a", "1"), entry("a", "2")]),
    /duplicate/,
    "refuses a duplicate",
  );
});

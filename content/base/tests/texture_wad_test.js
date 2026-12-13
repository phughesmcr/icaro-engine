// icaro.wad (content/base/gen/texture_wad.js): Icaro's map textures as a WAD2 for
// qbsp, its miptex lumps, its determinism, the starter template's use of it,
// and the refusal to write it into the repository.

import {
  assert,
  assertEqual,
  assertThrows,
} from "../../../tests/support/assert.js";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MAPTEX_FLOOR,
  MAPTEX_MIPLEVELS,
  MAPTEX_SIZE,
  MAPTEX_SKIP,
  MAPTEX_TRIGGER,
  MAPTEX_WALL,
} from "../gen/maptex.js";
import {
  TEXTURE_WAD_PATH,
  TextureWad_Build,
  TextureWad_Textures,
  TextureWad_Write,
} from "../gen/texture_wad.js";
import { WAD_TYP_MIPTEX } from "../../../tools/formats/wad.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The lumps of a WAD2: [ { name, type, data } ], in directory order */
function readWad(wad) {
  const view = new DataView(wad.buffer, wad.byteOffset, wad.byteLength);
  assertEqual(
    String.fromCharCode(wad[0], wad[1], wad[2], wad[3]),
    "WAD2",
    "magic",
  );
  const count = view.getInt32(4, true);
  const dir = view.getInt32(8, true);
  const lumps = [];
  for (let i = 0; i < count; i++) {
    const e = dir + i * 32;
    const pos = view.getInt32(e, true);
    const size = view.getInt32(e + 8, true);
    let name = "";
    for (let j = 0; j < 16 && wad[e + 16 + j] !== 0; j++) {
      name += String.fromCharCode(wad[e + 16 + j]);
    }
    lumps.push({
      name,
      type: wad[e + 12],
      data: wad.subarray(pos, pos + size),
    });
  }
  return lumps;
}

/** The texture names on the brush faces of a .map's source */
function mapTextures(source) {
  const names = new Set();
  for (const m of source.matchAll(/^\s*\(.*\)\s*\(.*\)\s*\(.*\)\s+(\S+)/gm)) {
    names.add(m[1]);
  }
  return names;
}

Deno.test("texture wad: the same bytes on every build", () => {
  const a = TextureWad_Build();
  const b = TextureWad_Build();
  assertEqual(a.length, b.length, "length");
  assert(a.every((v, i) => v === b[i]), "bytes");
});

Deno.test("texture wad: holds the floor, wall, trigger and skip", () => {
  const names = readWad(TextureWad_Build()).map((l) => l.name).sort();
  assertEqual(
    names.join(),
    [MAPTEX_FLOOR, MAPTEX_WALL, MAPTEX_TRIGGER, MAPTEX_SKIP].sort().join(),
    "lumps",
  );
});

Deno.test("texture wad: each lump is a miptex with its four mips", () => {
  const textures = new Map(TextureWad_Textures().map((t) => [t.name, t]));
  for (const lump of readWad(TextureWad_Build())) {
    const tex = textures.get(lump.name);
    assert(tex !== undefined, lump.name + " is a map texture");
    assertEqual(lump.type, WAD_TYP_MIPTEX, lump.name + " type");
    const d = lump.data;
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let name = "";
    for (let j = 0; j < 16 && d[j] !== 0; j++) {
      name += String.fromCharCode(d[j]);
    }
    assertEqual(name, lump.name, "miptex name");
    assertEqual(view.getInt32(16, true), MAPTEX_SIZE, lump.name + " width");
    assertEqual(view.getInt32(20, true), MAPTEX_SIZE, lump.name + " height");
    let ofs = 40;
    for (let level = 0; level < MAPTEX_MIPLEVELS; level++) {
      assertEqual(
        view.getInt32(24 + level * 4, true),
        ofs,
        lump.name + " mip " + level + " offset",
      );
      ofs += (MAPTEX_SIZE >> level) * (MAPTEX_SIZE >> level);
    }
    assertEqual(d.length, ofs, lump.name + " size");
    for (let i = 40; i < d.length; i++) {
      // the 2D drawer and the world treat 224 and up as fullbright
      assert(d[i] < 224, lump.name + " pixel " + i + " is not fullbright");
      assertEqual(d[i], tex.pixels[i - 40], lump.name + " pixel " + i);
    }
  }
});

Deno.test("texture wad: the starter template's map uses only its textures", () => {
  const source = readFileSync(ROOT + "templates/game/maps/start.map", "utf8");
  assert(
    /^"wad" "icaro\.wad"$/m.test(source),
    "the worldspawn names icaro.wad",
  );
  const inWad = new Set(readWad(TextureWad_Build()).map((l) => l.name));
  const used = mapTextures(source);
  assert(used.size > 0, "the map has faces");
  for (const name of used) {
    assert(inWad.has(name), name + " is in icaro.wad");
  }
});

Deno.test("texture wad: written to a file, never into the repository", () => {
  assertEqual(TEXTURE_WAD_PATH, "icaro/icaro.wad", "under the data folder");
  const dir = Deno.makeTempDirSync({ prefix: "icaro-texture-wad-" });
  try {
    const out = dir + "/sub/icaro.wad";
    const size = TextureWad_Write(out);
    const wad = readFileSync(out);
    assertEqual(wad.length, size, "size");
    assertEqual(wad.length, TextureWad_Build().length, "the built bytes");

    const inRepo = ROOT + "templates/icaro.wad";
    assertThrows(
      () => TextureWad_Write(inRepo),
      /in the repository/,
      "a path in the repository",
    );
    assert(!existsSync(inRepo), "nothing written in the repository");
    assertThrows(
      () => TextureWad_Write(dir + "/icaro.pak"),
      /a \.wad file/,
      "not a .wad",
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

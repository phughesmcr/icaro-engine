// icaro.wad (content/base/gen/texture_wad.ts): Icaro's map textures as a WAD2 for
// qbsp, its miptex lumps, its determinism, the starter template's use of it,
// and the refusal to write it into the repository.

import {
  assert,
  assertEqual,
  assertExists,
  assertThrows,
} from "../../../tests/support/assert.ts";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { WadLump } from "../gen/lump.ts";
import { Maptex_All, MAPTEX_MIPLEVELS } from "../gen/maptex.ts";
import {
  TEXTURE_WAD_PATH,
  TextureWad_Build,
  TextureWad_Write,
} from "../gen/texture_wad.ts";
import { WAD_TYP_MIPTEX } from "../../../tools/formats/wad.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** What is read here of TrenchBroom's GameConfig.cfg */
interface GameConfig {
  tags: {
    brush: { material?: string }[];
    brushface: { pattern: string }[];
  };
}

/** The lumps of a WAD2, in directory order */
function readWad(wad: Uint8Array): WadLump[] {
  const view = new DataView(wad.buffer, wad.byteOffset, wad.byteLength);
  assertEqual(
    String.fromCharCode(wad[0], wad[1], wad[2], wad[3]),
    "WAD2",
    "magic",
  );
  const count = view.getInt32(4, true);
  const dir = view.getInt32(8, true);
  const lumps: WadLump[] = [];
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

Deno.test("texture wad: the same bytes on every build", () => {
  const a = TextureWad_Build();
  const b = TextureWad_Build();
  assertEqual(a.length, b.length, "length");
  assert(a.every((v, i) => v === b[i]), "bytes");
});

Deno.test("texture wad: holds the surfaces, liquids, sky and tool textures", () => {
  const names = readWad(TextureWad_Build()).map((l) => l.name);
  assertEqual(
    names.join(" "),
    "*lava *slime *tele *water +0icaro_button +aicaro_button clip " +
      "icaro_door icaro_floor icaro_floor2 icaro_invite icaro_light icaro_metal " +
      "icaro_wall icaro_wall2 skip sky_icaro trigger",
    "lumps",
  );
});

Deno.test("texture wad: the editor's tool tags name textures it holds", () => {
  const config: GameConfig = JSON.parse(readFileSync(
    ROOT + "content/trenchbroom/Icaro/GameConfig.cfg",
    "utf8",
  ));
  const names = Maptex_All().map((t) => t.name);
  const tags = config.tags.brushface.map((t) => t.pattern);
  assertEqual(tags.sort().join(), "clip,skip", "face tags");
  const brush = config.tags.brush.map((t) => t.material)
    .filter((name) => name !== undefined);
  for (const name of [...tags, ...brush]) {
    assert(names.includes(name), name + " is in icaro.wad");
  }
});

Deno.test("texture wad: each lump is a miptex with its four mips", () => {
  // the world treats 224 and up as fullbright
  const glows = ["*lava", "*tele", "+aicaro_button", "icaro_light"];
  const textures = new Map(Maptex_All().map((t) => [t.name, t]));
  for (const lump of readWad(TextureWad_Build())) {
    const tex = textures.get(lump.name);
    assertExists(tex, lump.name + " is a map texture");
    assertEqual(lump.type, WAD_TYP_MIPTEX, lump.name + " type");
    const d = lump.data;
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let name = "";
    for (let j = 0; j < 16 && d[j] !== 0; j++) {
      name += String.fromCharCode(d[j]);
    }
    assertEqual(name, lump.name, "miptex name");
    // the engine reads a sky as two 128x128 layers; qbsp wants multiples of 16
    const sky = name.startsWith("sky");
    const height = sky ? 128 : name.startsWith("+") ? 32 : 64;
    const width = sky ? 256 : height;
    assertEqual(view.getInt32(16, true), width, lump.name + " width");
    assertEqual(view.getInt32(20, true), height, lump.name + " height");
    let ofs = 40;
    for (let level = 0; level < MAPTEX_MIPLEVELS; level++) {
      assertEqual(
        view.getInt32(24 + level * 4, true),
        ofs,
        lump.name + " mip " + level + " offset",
      );
      ofs += (width >> level) * (height >> level);
    }
    assertEqual(d.length, ofs, lump.name + " size");
    for (let i = 40; i < d.length; i++) {
      assertEqual(d[i], tex.pixels[i - 40], lump.name + " pixel " + i);
    }
    assertEqual(
      tex.pixels.some((c) => c >= 224),
      glows.includes(name),
      lump.name + " has fullbright pixels",
    );
  }
});

Deno.test("texture wad: the sky's near layer has clear and cloudy parts, its far layer no hole", () => {
  const tex = Maptex_All().find((t) => t.name === "sky_icaro");
  assertExists(tex, "sky_icaro");
  const sky = tex.mips[0];
  let clear = 0;
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      if (sky.get(x, y) === 0) clear++;
      assert(sky.get(128 + x, y) !== 0, "far layer at " + x + "," + y);
    }
  }
  assert(clear > 2000 && clear < 14000, clear + " clear pixels");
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

    const inRepo = ROOT + "content/icaro.wad";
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

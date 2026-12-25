// BSPX lightmap scale lumps (Quakespasm-Spiked Mod_LoadFaces). Every map here
// is synthetic: commercial data must never be committed.

import { assertEqual } from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import { assertBrush, type BrushModel } from "../../support/model_parts.ts";
import type { BspxLump } from "../../../tools/formats/synthetic_bsp.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../../src/render/world_surfaces.ts");

const model_mod = await import("../../../src/sim/model/load.ts");
await import("../../../src/client/session.ts");
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
const { mod_ignorelmscale, worldspawnKey } = await import(
  "../../../src/sim/model/bsp_lightscale.ts"
);
const { TR_BindClient } = await import("../../support/render_bind.ts");
await import("../../support/model_bind.ts");
TR_BindClient();

let mapSerial = 0;

function load(
  bspx: BspxLump[],
  opts: { light?: number; entities?: string } = {},
): BrushModel {
  const map = {
    ...smallMap(),
    lighting: new Uint8Array(opts.light ?? 512),
    bspx,
    entities: opts.entities,
  };
  const bytes = writeMap(false, map);
  const name = "maps/__lmscale_" + (mapSerial++) + ".bsp";
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const mod = model_mod.modForName(name, true);
  assertBrush(mod);
  return mod;
}

function ints(values: number[]): Uint8Array {
  return new Uint8Array(new Int32Array(values).buffer);
}

function shorts(values: number[]): Uint8Array {
  return new Uint8Array(new Uint16Array(values).buffer);
}

function worldspawn(key: string, value: string): string {
  return '{\n"classname" "worldspawn"\n"' + key + '" "' + value + '"\n}\n';
}

// struct decoupled_lm_info_s for each of smallMap's two faces
function decoupled(
  faces: { size: number[]; offset: number; vecs: number[] }[],
): Uint8Array {
  const out = new Uint8Array(faces.length * 40);
  const view = new DataView(out.buffer);
  faces.forEach((f, i) => {
    view.setUint16(i * 40, f.size[0], true);
    view.setUint16(i * 40 + 2, f.size[1], true);
    view.setInt32(i * 40 + 4, f.offset, true);
    f.vecs.forEach((v, j) => view.setFloat32(i * 40 + 8 + j * 4, v, true));
  });
  return out;
}

const lit = (mod: BrushModel, i: number) =>
  mod.surfaces.sampleOffset[i] === -1 ? null : mod.surfaces.sampleOffset[i];

Deno.test("LMSHIFT and LMOFFSET give a face smaller samples at its own offset", () => {
  const mod = load([
    ["LMSHIFT", new Uint8Array([3, 5])],
    ["LMOFFSET", ints([0, 200])],
  ]);
  const { lmshift, extents } = mod.surfaces;
  assertEqual(lmshift[0], 3, "8 texels a sample");
  assertEqual(extents.slice(0, 2).join(), "64,64", "64 texel square");
  assertEqual(lit(mod, 0), 0, "LMOFFSET replaces lightofs -1");
  assertEqual(lmshift[1], 5, "32 texels a sample");
  assertEqual(lit(mod, 1), 200, "second offset");
});

Deno.test("a face whose samples would end outside the light data is unlit", () => {
  const mod = load([["LMOFFSET", ints([-1, 510])]]);
  assertEqual(lit(mod, 0), null, "-1");
  assertEqual(lit(mod, 1), null, "past the end");
});

Deno.test("worldspawn lightmap_scale sets the sample size, with or without _", () => {
  for (const key of ["lightmap_scale", "_lightmap_scale"]) {
    const mod = load([], { entities: worldspawn(key, "8") });
    assertEqual(mod.surfaces.lmshift[0], 3, key);
  }
  for (const value of ["", "0", "eight", "-8"]) {
    const mod = load([], { entities: worldspawn("lightmap_scale", value) });
    assertEqual(mod.surfaces.lmshift[0], 4, "default for " + value);
  }
  assertEqual(worldspawnKey('{ "a" "}" "b" "2" }', "b"), "2", "quoted brace");
});

Deno.test("DECOUPLED_LM gives a face its own vectors and size, over LMSHIFT", () => {
  const face = {
    size: [3, 5],
    offset: 8,
    vecs: [0.03125, 0, 0, 1, 0, 0.0625, 0, 2],
  };
  const mod = load([
    ["DECOUPLED_LM", decoupled([face, { ...face, offset: -1 }])],
    ["LMSHIFT", new Uint8Array([3, 3])],
  ], { entities: worldspawn("lightmap_scale", "8") });
  const s = mod.surfaces;
  assertEqual(s.lmshift[0], 4, "texels are 16 a sample");
  assertEqual(s.texturemins.slice(0, 2).join(), "0,0", "no texture minimum");
  assertEqual(s.extents.slice(0, 2).join(), "32,64", "3 by 5 samples");
  assertEqual(s.lmvecs?.slice(0, 4).join(), "0.5,0,0,16", "s vector");
  assertEqual(s.lmvecs?.slice(4, 8).join(), "0,1,0,32", "t vector");
  assertEqual(lit(mod, 0), 8, "its offset");
  assertEqual(lit(mod, 1), null, "no samples");
});

Deno.test("LMSTYLE16, else LMSTYLE, replaces a face's styles", () => {
  const wide = load([
    ["LMSTYLE16", shorts([3, 0xffff, 300, 2])],
    ["LMSTYLE", new Uint8Array([9, 9])],
  ]);
  assertEqual(wide.surfaces.styles.slice(0, 4).join(), "3,255,255,255");
  assertEqual(wide.surfaces.styles.slice(4, 8).join(), "254,2,255,255");

  const narrow = load([
    ["LMSTYLE", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 255, 255, 255, 255, 255])],
  ]);
  assertEqual(
    narrow.surfaces.styles.slice(0, 4).join(),
    "1,2,3,4",
    "four of the six",
  );
  assertEqual(narrow.surfaces.styles.slice(4, 8).join(), "7,255,255,255");
});

Deno.test("mod_ignorelmscale loads the map as vanilla would", () => {
  const old = mod_ignorelmscale.value;
  try {
    mod_ignorelmscale.value = 1;
    const mod = load([["LMSHIFT", new Uint8Array([3, 3])]], {
      entities: worldspawn("lightmap_scale", "8"),
    });
    assertEqual(mod.surfaces.lmshift[0], 4);
    assertEqual(mod.surfaces.lmshift[1], 4);
  } finally {
    mod_ignorelmscale.value = old;
  }
});

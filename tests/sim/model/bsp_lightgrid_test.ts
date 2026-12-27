// The BSPX LIGHTGRID_OCTREE lump (Quakespasm-Spiked gl_rlight.c): parsing,
// sampling, and entities lit from it.

import { assertEqual, assertExists, assertNear } from "../../support/assert.ts";
import { handPack } from "../../support/hand_pack.ts";
import type { Model } from "../../../src/sim/model/types.ts";
import type { SyntheticMap } from "../../../tools/formats/synthetic_bsp.ts";

await import("../../../src/render/world_surfaces.ts");
const { parseLightGrid, sampleLightGrid } = await import(
  "../../../src/sim/model/bsp_lightgrid.ts"
);
const model_mod = await import("../../../src/sim/model/load.ts");
const gl_rlight_fe = await import(
  "../../../src/render/frontend/dynamic_light.ts"
);
const { dLightStyleValue } = await import(
  "../../../src/render/shared/tables.ts"
);
const { mod_lightgrid } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const { comAddPack } = await import("../../../src/fs/game_files.ts");
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
const { TR_AsDedicated, TR_BindClient } = await import(
  "../../support/render_bind.ts"
);
await import("../../support/model_bind.ts");
TR_BindClient();

const LEAF = 0x80000000;
const MISSING = 0x40000000;

/** A lit sample, as [style, r, g, b] for each style; null is occluded */
type GridSample = [style: number, r: number, g: number, b: number][] | null;

interface GridFixture {
  nodes?: { mid: number[]; children: number[] }[];
  leafs: { mins: number[]; size: number[]; samples: GridSample[] }[];
  root?: number;
  mins?: number[];
}

// A lump: grid step 32 from the origin
function makeGrid(
  { nodes = [], leafs, root = LEAF, mins = [0, 0, 0] }: GridFixture,
): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  const int = (v: number) =>
    bytes.push(...new Uint8Array(new Int32Array([v]).buffer));
  const float = (v: number) =>
    bytes.push(...new Uint8Array(new Float32Array([v]).buffer));
  [32, 32, 32].forEach(float);
  [2, 2, 2].forEach(int);
  mins.forEach(float);
  bytes.push(4); // numstyles
  int(root);
  int(nodes.length);
  for (const n of nodes) {
    n.mid.forEach(int);
    n.children.forEach(int);
  }
  int(leafs.length);
  for (const leaf of leafs) {
    leaf.mins.forEach(int);
    leaf.size.forEach(int);
    for (const sample of leaf.samples) {
      if (sample === null) {
        bytes.push(255);
        continue;
      }
      bytes.push(sample.length, ...sample.flat());
    }
  }
  return new Uint8Array(bytes);
}

const NORMAL = new Int32Array(256).fill(256);

function sample(
  lump: Uint8Array,
  x: number,
  y: number,
  z: number,
  styles = NORMAL,
): number[] {
  const out = new Float32Array(3);
  const grid = parseLightGrid(lump);
  assertExists(grid);
  sampleLightGrid(grid, x, y, z, styles, out);
  return [...out];
}

// A 2x2x2 leaf lit 0 on the low x side and 200 on the high, in style 0
const RAMP = makeGrid({
  leafs: [{
    mins: [0, 0, 0],
    size: [2, 2, 2],
    samples: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [[0, (i & 1) * 200, 10, 20]]),
  }],
});

Deno.test("sampleLightGrid interpolates the eight samples around the point", () => {
  const [r, g, b] = sample(RAMP, 8, 5, 20);
  assertNear(r, 50, 1e-4, "a quarter of the way along x");
  assertNear(g, 10, 1e-4, "g");
  assertNear(b, 20, 1e-4, "b");
});

Deno.test("sampleLightGrid scales each style by its lightstyle value", () => {
  const lump = makeGrid({
    leafs: [{
      mins: [0, 0, 0],
      size: [1, 1, 1],
      samples: [[[0, 10, 0, 0], [7, 0, 20, 0]]],
    }],
  });
  const styles = new Int32Array(256).fill(256);
  styles[7] = 128;
  const [r, g] = sample(lump, 0, 0, 0, styles);
  assertNear(r, 10, 1e-4, "style 0");
  assertNear(g, 10, 1e-4, "style 7 at half");
});

Deno.test("sampleLightGrid averages over the samples the grid has", () => {
  // one sample only, the others outside the leaf
  const lump = makeGrid({
    leafs: [{ mins: [0, 0, 0], size: [1, 1, 1], samples: [[[0, 80, 80, 80]]] }],
  });
  assertNear(sample(lump, 16, 16, 16)[0], 80, 1e-4, "outside samples skipped");
  assertEqual(sample(lump, 200, 0, 0)[0], 0, "no samples: black");
});

Deno.test("sampleLightGrid walks the octree and skips missing children", () => {
  // split at cell 1: the child for x >= 1 is a leaf, the others are missing
  const children = new Array(8).fill(MISSING);
  children[0] = LEAF | 0;
  children[4] = LEAF | 1;
  const lump = makeGrid({
    root: 0,
    nodes: [{ mid: [1, 4, 4], children }],
    leafs: [
      { mins: [0, 0, 0], size: [1, 1, 1], samples: [[[0, 100, 0, 0]]] },
      { mins: [1, 0, 0], size: [1, 1, 1], samples: [[[0, 0, 100, 0]]] },
    ],
  });
  const [r, g] = sample(lump, 16, 0, 0);
  assertNear(r, 50, 1e-4, "low leaf");
  assertNear(g, 50, 1e-4, "high leaf");
});

Deno.test("parseLightGrid rejects a truncated lump or one with bytes left over", () => {
  assertEqual(parseLightGrid(RAMP) === null, false, "whole");
  for (const length of [0, 20, 45, RAMP.length - 1]) {
    assertEqual(parseLightGrid(RAMP.subarray(0, length)), null, "" + length);
  }
  const long = new Uint8Array(RAMP.length + 1);
  long.set(RAMP);
  assertEqual(parseLightGrid(long), null, "trailing byte");
});

let mapSerial = 0;

function loadMap(lump: Uint8Array): Model {
  const name = "maps/__grid_" + (mapSerial++) + ".bsp";
  const map: SyntheticMap = {
    ...smallMap(),
    lighting: new Uint8Array(128).fill(30),
    bspx: [["LIGHTGRID_OCTREE", lump]],
  };
  const bytes = writeMap(false, map);
  comAddPack(handPack({
    files: [{ name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  return model_mod.modForName(name, true);
}

Deno.test("R_LightPoint lights from the map's grid unless mod_lightgrid is 0", () => {
  const lump = makeGrid({
    mins: [0, 0, 100],
    leafs: [{
      mins: [0, 0, 0],
      size: [1, 1, 1],
      samples: [[[0, 90, 60, 30]]],
    }],
  });
  const worldmodel = loadMap(lump);
  const old = mod_lightgrid.value;
  const style = dLightStyleValue[0];
  try {
    dLightStyleValue[0] = 256;
    mod_lightgrid.value = 1;
    // a point in mid-air, where the floor trace would not be asked
    const p = [0, 0, 100];
    assertEqual(gl_rlight_fe.rLightPoint(p, { worldmodel }), 60, "grid mean");
    assertEqual([...gl_rlight_fe.lightcolor].join(), "90,60,30", "grid colour");

    mod_lightgrid.value = 0;
    gl_rlight_fe.rLightPoint(p, { worldmodel });
    assertEqual(gl_rlight_fe.lightcolor[0] === 90, false, "floor trace");
  } finally {
    mod_lightgrid.value = old;
    dLightStyleValue[0] = style;
  }
});

Deno.test("a dedicated server does not read the light grid", () => {
  TR_AsDedicated(() => {
    assertEqual(loadMap(RAMP).lightgrid, null, "no grid");
  });
});

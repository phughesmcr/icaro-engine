import { assertEqual, assertThrows } from "../support/assert.ts";
import {
  makeBrushModel,
  type NodeFixture,
  type SurfaceFixture,
} from "../support/brush_model.ts";
import { handPack } from "../support/hand_pack.ts";
import type { PlaneFixture } from "../support/hull.ts";
import type { Model } from "../../src/sim/model/types.ts";
// QuakeSpasm/Ironwail fixes in the GL model loader and renderer: model load
// errors that drop to the console instead of killing the page or room,
// rLightPoint's trace (deep BSPs, sample-less surfaces, 8192 units, the
// raised retry start), and water turbulence that stops with cl.time.

// Bootstrap the renderer's existing circular module graph in its safe order.
await import("../../src/render/world_surfaces.ts");

await import("../../src/render/scene_passes.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const gl_rlight_fe = await import(
  "../../src/render/frontend/dynamic_light.ts"
);
const { dLightStyleValue } = await import("../../src/render/shared/tables.ts");
const bspfile = await import("../../src/sim/model/bspfile.ts");
const { cl } = await import("../../src/client/session.ts");
const { comAddPack } = await import("../../src/fs/game_files.ts");
const { TR_BindClient } = await import(
  "../support/render_bind.ts"
);
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");
TR_BindClient();

// Model load errors

Deno.test("a missing model with crash set is a Host_Error, not a Sys_Error", () => {
  assertThrows(
    () => model_mod.modForName("progs/__no_such_model.mdl", true),
    /^Host_Error: Mod_LoadModel: progs\/__no_such_model\.mdl not found/,
    "crash true",
  );
  assertEqual(
    model_mod.modForName("progs/__no_such_model_2.mdl", false),
    null,
    "crash false",
  );
});

// A BSP29 with one texture and the lumps modLoadBrushModel needs.
function buildBspWithTexture(width: number, height: number): Uint8Array {
  const lumps: Uint8Array[] = [];
  const numleafs = 2;

  const planes = new Uint8Array(20);
  new DataView(planes.buffer).setFloat32(0, 1, true);
  lumps[bspfile.LUMP_PLANES] = planes;

  const leafs = new Uint8Array(numleafs * 28);
  const lv = new DataView(leafs.buffer);
  for (let i = 0; i < numleafs; i++) {
    lv.setInt32(i * 28, i === 0 ? -2 : -1, true);
    lv.setInt32(i * 28 + 4, -1, true);
  }

  lumps[bspfile.LUMP_LEAFS] = leafs;

  const nodes = new Uint8Array(24);
  const nv = new DataView(nodes.buffer);
  nv.setUint16(4, 0xffff, true);
  nv.setUint16(6, 0xfffe, true);
  lumps[bspfile.LUMP_NODES] = nodes;

  const clipnodes = new Uint8Array(8);
  const cv = new DataView(clipnodes.buffer);
  cv.setInt32(0, 0, true);
  cv.setUint16(4, 0xffff, true);
  cv.setUint16(6, 0xfffe, true);
  lumps[bspfile.LUMP_CLIPNODES] = clipnodes;

  const models = new Uint8Array(64);
  const mv = new DataView(models.buffer);
  for (let j = 0; j < 3; j++) {
    mv.setFloat32(j * 4, -64, true);
    mv.setFloat32(12 + j * 4, 64, true);
  }

  mv.setInt32(52, numleafs - 1, true);
  lumps[bspfile.LUMP_MODELS] = models;

  let pixels = 0;
  for (let m = 0; m < 4; m++) pixels += (width >> m) * (height >> m);
  const tex = new Uint8Array(8 + 40 + pixels);
  const tv = new DataView(tex.buffer);
  tv.setInt32(0, 1, true);
  tv.setInt32(4, 8, true);
  const name = "odd";
  for (let c = 0; c < name.length; c++) tex[8 + c] = name.charCodeAt(c);
  tv.setUint32(8 + 16, width, true);
  tv.setUint32(8 + 20, height, true);
  let mipofs = 40;
  for (let m = 0; m < 4; m++) {
    tv.setUint32(8 + 24 + m * 4, mipofs, true);
    mipofs += (width >> m) * (height >> m);
  }

  lumps[bspfile.LUMP_TEXTURES] = tex;

  const header = 4 + bspfile.HEADER_LUMPS * 8;
  let size = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    size += lumps[i] !== undefined ? (lumps[i].length + 3) & ~3 : 0;
  }

  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, bspfile.BSPVERSION, true);
  let ofs = header;
  for (let i = 0; i < bspfile.HEADER_LUMPS; i++) {
    const lump = lumps[i];
    const len = lump !== undefined ? lump.length : 0;
    view.setInt32(4 + i * 8, len > 0 ? ofs : 0, true);
    view.setInt32(4 + i * 8 + 4, len, true);
    if (len > 0) {
      bytes.set(lump, ofs);
      ofs += (len + 3) & ~3;
    }
  }

  return bytes;
}

Deno.test("a texture that is not 16 aligned loads with a warning", async () => {
  const { conSetPrintFunctions } = await import("../../src/console/print.ts");
  // QuakeSpasm and Ironwail gl_model.c Mod_LoadTextures: Con_Warning, after
  // the zero size check, so a zero sized texture gets only that message.
  const printed: string[] = [];
  const load = (width: number, height: number) => {
    const bytes = buildBspWithTexture(width, height);
    const name = "maps/__odd_texture_" + width + "x" + height + ".bsp";
    comAddPack(handPack({
      files: [{ name: name, filepos: 0, filelen: bytes.length }],
      data: bytes.buffer,
    }));
    printed.length = 0;
    const mod = model_mod.modForName(name, true);
    return { mod, text: printed.join("") };
  };
  conSetPrintFunctions((msg) => printed.push(msg), () => {});
  try {
    for (const [width, height] of [[24, 8], [20, 12]]) {
      const { mod, text } = load(width, height);
      assertEqual(mod.numtextures, 1, "numtextures");
      assertEqual(mod.textures?.[0]?.width, width, "texture width");
      assertEqual(mod.textures?.[0]?.height, height, "texture height");
      const warning = "\x02Warning: Texture odd (" + width + " x " + height +
        ") is not 16 aligned\n";
      if (!text.includes(warning)) {
        throw new Error(width + "x" + height + " warning: " + text);
      }
    }

    const aligned = load(16, 32).text;
    if (aligned.includes("16 aligned")) {
      throw new Error("16x32 warned: " + aligned);
    }

    const zero = load(24, 0);
    assertEqual(zero.mod.textures?.[0], null, "zero sized texture skipped");
    if (
      !zero.text.includes("Zero sized texture odd") ||
      zero.text.includes("16 aligned")
    ) {
      throw new Error("24x0 warnings: " + zero.text);
    }
  } finally {
    conSetPrintFunctions(null, null);
  }
});

// rLightPoint

const LEAF = { contents: -1 };

function zPlane(dist: number): PlaneFixture {
  return { type: 2, normal: [0, 0, 1], dist };
}

// A lightmapped surface on plane, 128x128 units around the origin. With
// samples, every luxel is `value` in light style 0.
function surface(plane: PlaneFixture, value: number | null): SurfaceFixture {
  return {
    plane,
    texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
    texturemins: [-64, -64],
    extents: [128, 128],
    samples: value === null ? null : new Uint8Array(9 * 9).fill(value),
    styles: [0, 255, 255, 255],
  };
}

// A node at z = dist and the light value of each surface on it (see surface)
interface LitNode {
  dist: number;
  surfaces: (number | null)[];
}

// Each node's back child is the next.
function worldOf(nodes: LitNode[]): Model {
  const surfaces: SurfaceFixture[] = [];
  const out = nodes.map((n) => {
    const plane = zPlane(n.dist);
    const node: NodeFixture = {
      plane,
      children: [LEAF, LEAF],
      firstsurface: surfaces.length,
      numsurfaces: n.surfaces.length,
    };
    for (const value of n.surfaces) surfaces.push(surface(plane, value));
    return node;
  });
  for (let i = 0; i + 1 < out.length; i++) out[i].children[1] = out[i + 1];
  return makeBrushModel({ root: out[0], surfaces });
}

function withWorld(worldmodel: Model, fn: () => void): void {
  const oldWorld = cl.worldmodel;
  const oldStyle = dLightStyleValue[0];
  try {
    cl.worldmodel = worldmodel;
    dLightStyleValue[0] = 256;
    fn();
  } finally {
    cl.worldmodel = oldWorld;
    dLightStyleValue[0] = oldStyle;
  }
}

const ORIGIN = new Float32Array([0, 0, 0]);

Deno.test("R_LightPoint traces through more than 32 planes", () => {
  const nodes: LitNode[] = [];
  for (let i = 0; i < 48; i++) {
    nodes.push({ dist: -10 * (i + 1), surfaces: [] });
  }
  nodes[47].surfaces.push(90);
  withWorld(worldOf(nodes), () => {
    assertEqual(gl_rlight_fe.rLightPoint(ORIGIN, cl), 90, "light at depth 47");
  });
});

Deno.test("R_LightPoint looks past a lightmapped surface without samples", () => {
  // id returns black here; QuakeSpasm and Ironwail use the lit surface
  withWorld(worldOf([{ dist: -100, surfaces: [null, 100] }]), () => {
    assertEqual(
      gl_rlight_fe.rLightPoint(ORIGIN, cl),
      100,
      "overlapping lit surface",
    );
  });

  // a lit surface more than 8 units past the sample-less one stays black
  withWorld(
    worldOf([{ dist: -100, surfaces: [null] }, {
      dist: -200,
      surfaces: [100],
    }]),
    () => {
      assertEqual(
        gl_rlight_fe.rLightPoint(ORIGIN, cl),
        0,
        "lit surface 100 units further",
      );
    },
  );

  withWorld(
    worldOf([{ dist: -100, surfaces: [null] }, {
      dist: -105,
      surfaces: [100],
    }]),
    () => {
      assertEqual(
        gl_rlight_fe.rLightPoint(ORIGIN, cl),
        100,
        "lit surface 5 units further",
      );
    },
  );
});

Deno.test("R_LightPoint traces 8192 units down", () => {
  withWorld(worldOf([{ dist: -3000, surfaces: [70] }]), () => {
    assertEqual(
      gl_rlight_fe.rLightPoint(ORIGIN, cl),
      70,
      "floor 3000 units down",
    );
  });

  withWorld(worldOf([{ dist: -9000, surfaces: [70] }]), () => {
    assertEqual(
      gl_rlight_fe.rLightPoint(ORIGIN, cl),
      0,
      "floor 9000 units down",
    );
  });
});

Deno.test("R_LightPoint ofs starts the trace above the point", () => {
  withWorld(worldOf([{ dist: 10, surfaces: [60] }]), () => {
    assertEqual(
      gl_rlight_fe.rLightPoint(ORIGIN, cl),
      0,
      "origin under the floor",
    );
    assertEqual(
      gl_rlight_fe.rLightPoint(ORIGIN, cl, 20),
      60,
      "retry from 20 units up",
    );
    assertEqual(gl_rlight_fe.lightspot[2], 10, "lightspot on the floor");
  });
});

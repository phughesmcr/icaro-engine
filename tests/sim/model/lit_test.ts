// .lit coloured lighting, on surfaces and water.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { frontState } from "../../../src/render/frontend/state.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  makeBrushModel,
  type SurfaceFixture,
} from "../../support/brush_model.ts";
import { Model } from "../../../src/sim/model/types.ts";
import { handPack } from "../../support/hand_pack.ts";
import { assertBrush, type BrushModel } from "../../support/model_parts.ts";
import type { SyntheticMap } from "../../../tools/formats/synthetic_bsp.ts";

const gl_lightmap = await import("../../../src/render/lightmap.ts");
const { BLOCK_HEIGHT, BLOCK_WIDTH } = await import(
  "../../../src/platform/ports/scene_port.ts"
);
const gl_lightmap_fe = await import("../../../src/render/frontend/lightmap.ts");
const { r_litwater } = await import(
  "../../../src/render/frontend/refdef.ts"
);
const gl_water = await import("../../../src/render/water.ts");
const { fillMaterials } = await import("../../support/brush_draw.ts");
await import("../../../src/render/scene_passes.ts");
const types_mod = await import("../../../src/sim/model/types_brush.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const gl_rlight_fe = await import(
  "../../../src/render/frontend/dynamic_light.ts"
);
const { dLightStyleValue } = await import(
  "../../../src/render/shared/tables.ts"
);
const { gl_overbright, r_fullbright } = await import(
  "../../../src/render/shared/cvars.ts"
);
const { gl_texsort } = await import("../../../src/render/frontend/refdef.ts");
const { cl, clDlights } = await import("../../../src/client/session.ts");
const {
  comAddPack,
  comAddPakSequence,
  comEnsureFile,
  comFindFile,
  comSetLazyPakSize,
  comSetLooseFileBasePaths,
} = await import("../../../src/fs/game_files.ts");
const { COM_LAZY_PAK_SIZE } = await import(
  "../../../src/fs/readers.ts"
);
const { writeMap, smallMap } = await import(
  "../../../tools/formats/synthetic_bsp.ts"
);
const {
  TR_AsDedicated,
  TR_BindClient,
  TR_BlendLightmaps,
  TR_BuildLightmaps,
  clFrame,
} = await import(
  "../../support/render_bind.ts"
);
const { TL_PlaneData, TL_Texel } = await import(
  "../../support/lightmap_sample.ts"
);
TR_BindClient();
const bspfile = await import("../../../src/sim/model/bspfile.ts");
await import("../../support/model_bind.ts");

// Mod_LoadLighting

const LIGHT_LEN = 128;

// smallMap's lit face reads from lightofs 64

function monoLighting() {
  const out = new Uint8Array(LIGHT_LEN);
  for (let i = 0; i < LIGHT_LEN; i++) out[i] = i;
  return out;
}

// A .lit: "QLIT", version, then r, g, b for each mono sample
function makeLit(
  filelen: number,
  { magic = "QLIT", version = 1, extra = 0 }: {
    magic?: string;
    version?: number;
    extra?: number;
  } = {},
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(8 + filelen * 3 + extra);
  bytes.set(new TextEncoder().encode(magic), 0);
  new DataView(bytes.buffer).setInt32(4, version, true);
  for (let i = 0; i < filelen; i++) {
    bytes[8 + i * 3] = 200;
    bytes[8 + i * 3 + 1] = 100;
    bytes[8 + i * 3 + 2] = i & 255;
  }

  return bytes;
}

function addFile(name: string, bytes: Uint8Array): void {
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
}

let mapSerial = 0;

// Adds maps/<name>.bsp (with a mono lighting lump), and its .lit if given,
// before (litFirst: a lower search path) or after the map. Returns the model.
function loadMap(lit: Uint8Array | null, litFirst = false): Model {
  const name = "maps/__lit_" + (mapSerial++);
  const map = { ...smallMap(), lighting: monoLighting() };
  if (lit !== null && litFirst) addFile(name + ".lit", lit);
  addFile(name + ".bsp", writeMap(false, map));
  if (lit !== null && !litFirst) addFile(name + ".lit", lit);
  return model_mod.modForName(name + ".bsp", true);
}

function assertMono(mod: Model, message: string, lightofs = [64]): void {
  assertEqual(mod.litfile, false, message + ": litfile");
  assertEqual(mod.lightdata?.length, LIGHT_LEN, message + ": mono lightdata");
  assertEqual(mod.lightdata?.[70], 70, message + ": mono sample");
  assertEqual(
    mod.surfaces?.sampleOffset.slice(1, 2).join(),
    lightofs.join(),
    message + ": lightofs",
  );
}

Deno.test("Mod_LoadLighting uses a good .lit as RGB lightdata", () => {
  const mod = loadMap(makeLit(LIGHT_LEN));
  assertEqual(mod.litfile, true, "litfile");
  assertEqual(mod.lightdata?.length, LIGHT_LEN * 3, "RGB lightdata");
  assertEqual(mod.lightdata?.[70 * 3], 200, "red");
  assertEqual(mod.lightdata?.[70 * 3 + 1], 100, "green");
  assertEqual(mod.lightdata?.[70 * 3 + 2], 70, "blue");
  assertEqual(mod.surfaces?.sampleOffset[1], 64 * 3, "lightofs * 3");
  assertEqual(mod.surfaces?.sampleOffset[0], -1, "lightofs -1 has no samples");
});

Deno.test("Mod_LoadLighting falls back to the mono data for a missing or bad .lit", () => {
  assertMono(loadMap(null), "no .lit");
  assertMono(loadMap(makeLit(LIGHT_LEN, { magic: "QLIX" })), "bad magic");
  assertMono(loadMap(makeLit(LIGHT_LEN, { version: 2 })), "version 2");
  assertMono(loadMap(makeLit(LIGHT_LEN, { extra: 3 })), "outdated size");
  assertMono(loadMap(new Uint8Array(3)), "shorter than the header");
});

Deno.test("Mod_LoadLighting ignores a .lit from a lower search path than its map", () => {
  assertMono(loadMap(makeLit(LIGHT_LEN), true), "lower .lit");
  assertEqual(loadMap(makeLit(LIGHT_LEN), false).litfile, true, "higher .lit");
});

Deno.test("a dedicated server does not read the .lit", () => {
  // game_server.ts: modSetLoadClientAssets(false), no uploader
  TR_AsDedicated(() => {
    assertMono(loadMap(makeLit(LIGHT_LEN)), "dedicated", []);
  });
});

// comEnsureFile fetches the .lit with its map

const MAP_SIZE = 40000;

// deferred: over the 32k of the b_*.bsp item models

// A pack of entries [ name, Uint8Array ]: header, bodies, then the directory
function makePak(
  entries: [name: string, body: Uint8Array][],
): Uint8Array<ArrayBuffer> {
  let dirofs = 12;
  for (const [, body] of entries) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let pos = 12;
  entries.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

type Files = ReadonlyMap<string, Uint8Array<ArrayBuffer>>;

// Stub fetch serving files by URL, honouring Range; logs each request
function stubFetch(files: Files, log: string[]): typeof fetch {
  return (input, init) => {
    const url = String(input);
    const body = files.get(url);
    const range = new Headers(init?.headers).get("range");
    log.push(url + (range === null ? "" : " " + range));
    if (body === undefined) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }
    if (range === null) {
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    assertExists(m, range);
    const start = parseInt(m[1], 10);
    const end = Math.min(parseInt(m[2], 10), body.length - 1);
    return Promise.resolve(
      new Response(body.slice(start, end + 1), {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${body.length}` },
      }),
    );
  };
}

async function withStubFetch(
  files: Files,
  fn: (log: string[]) => Promise<void>,
): Promise<void> {
  const wasModified = comArgsState.comModified;
  const realFetch = globalThis.fetch;
  const log: string[] = [];
  comSetLazyPakSize(0);
  globalThis.fetch = stubFetch(files, log);
  try {
    await fn(log);
  } finally {
    comSetLazyPakSize(COM_LAZY_PAK_SIZE);
    comSetLooseFileBasePaths(["static/"]);
    globalThis.fetch = realFetch;
    comArgsState.comModified = wasModified; // test paks are not the original pak0
  }
}

Deno.test("COM_EnsureFile on a map in a lazy pak also fetches its .lit", async () => {
  const lit = makeLit(4);
  const pak = makePak([
    ["maps/litpak.bsp", new Uint8Array(MAP_SIZE).fill(7)],
    ["maps/litpak.lit", lit],
    ["maps/nolitpak.bsp", new Uint8Array(MAP_SIZE).fill(8)],
  ]);
  await withStubFetch(
    new Map([["http://lit.test/a/pak0.pak", pak]]),
    async (log) => {
      assertEqual(
        await comAddPakSequence("http://lit.test/a/pak0.pak"),
        1,
        "pak added",
      );
      assertEqual(
        comFindFile("maps/litpak.lit"),
        null,
        ".lit deferred at load",
      );

      assertEqual(await comEnsureFile("maps/litpak.bsp"), true, "map fetched");
      const found = comFindFile("maps/litpak.lit");
      assertEqual(found !== null, true, ".lit fetched with the map");
      assertEqual(found?.size, lit.length, ".lit size");

      // a map with no .lit in its pak costs no extra request
      const before = log.length;
      assertEqual(
        await comEnsureFile("maps/nolitpak.bsp"),
        true,
        "second map fetched",
      );
      assertEqual(
        log.length,
        before + 1,
        "one request: " + log.slice(before).join(", "),
      );
    },
  );
});

Deno.test("COM_EnsureFile on a loose map also fetches a loose .lit", async () => {
  // Under Deno, loose files are read from disk
  const dir = await Deno.makeTempDir();
  const lit = makeLit(4);
  try {
    await Deno.mkdir(dir + "/maps");
    await Deno.writeFile(
      dir + "/maps/__loose_lit.bsp",
      new Uint8Array(100).fill(1),
    );
    await Deno.writeFile(dir + "/maps/__loose_lit.lit", lit);
    await Deno.writeFile(
      dir + "/maps/__loose_nolit.bsp",
      new Uint8Array(100).fill(2),
    );
    await withStubFetch(new Map(), async () => {
      comSetLooseFileBasePaths([dir + "/"]);
      assertEqual(
        await comEnsureFile("maps/__loose_lit.bsp"),
        true,
        "loose map",
      );
      assertEqual(
        comFindFile("maps/__loose_lit.lit")?.size,
        lit.length,
        "loose .lit",
      );
      assertEqual(
        comFindFile("maps/__loose_lit.lit")?.pathId,
        0,
        "loose files rank lowest",
      );
      assertEqual(
        await comEnsureFile("maps/__loose_nolit.bsp"),
        true,
        "a missing .lit does not fail the map",
      );
      assertEqual(comFindFile("maps/__loose_nolit.lit"), null, "no .lit");
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Lightmap build and upload

interface LitSurface extends SurfaceFixture {
  rgb: boolean;
  /** Where withLightmaps put it */
  model?: Model;
  num?: number;
}

// A 2x2-luxel surface with light style 0. samples: the luxel values, one a
// luxel (mono) or three (rgb). withLightmaps adds its model and number.
const makeSurface = (samples: Uint8Array, rgb: boolean): LitSurface => ({
  extents: [16, 16],
  styles: [0, 255, 255, 255],
  dlightframe: -1,
  samples,
  rgb,
  texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
});

/** The surface's table and its number there, once withLightmaps has placed it */
function placed({ model, num }: LitSurface) {
  assertExists(model?.surfaces);
  assertExists(num);
  return { model, surfaces: model.surfaces, num };
}

// Luxel (s, t) of the surface as the world shader lights it, "r,g,b"
function texel(surf: LitSurface, s: number, t: number): string {
  const { surfaces, num } = placed(surf);
  return TL_Texel(surfaces, num, s, t);
}

// The dlight plane's four bytes at luxel (s, t) of the surface
function dlightTexel(surf: LitSurface, s: number, t: number): string {
  const { surfaces, num } = placed(surf);
  const { lightmaptexturenum, lightS, lightT } = surfaces;
  const data = TL_PlaneData(lightmaptexturenum[num], 3);
  assertExists(data);
  const p = ((lightT[num] + t) * BLOCK_WIDTH + lightS[num] + s) * 4;
  return Array.from(data.subarray(p, p + 4)).join(",");
}

// Runs fn after buildLightmaps on a world of the given surfaces, the mono ones
// of a lit world in a model of their own file, then restores the client's
// models and the renderer.
function withLightmaps(
  litfile: boolean,
  surfaces: LitSurface[],
  fn: () => void,
): void {
  const oldFrame = frontState.rFrameCount;
  const oldModel = cl.modelPrecache[1];
  const oldNext = cl.modelPrecache[2];
  const oldWorldmodel = cl.worldmodel;
  const oldStyle = dLightStyleValue[0];
  const oldOverbright = gl_overbright.value;

  try {
    dLightStyleValue[0] = 256;
    // GLQuake's >> 7; the gl_overbright tests below set it to 1
    gl_overbright.value = 0;
    const load = (name: string, rgb: boolean) => {
      const list = surfaces.filter((s) => s.rgb === rgb);
      const model = makeBrushModel({ name, litfile: rgb, surfaces: list });
      list.forEach((s, num) => Object.assign(s, { model, num }));
      return model;
    };
    const world = load("maps/__lit_world.bsp", litfile);
    cl.worldmodel = world;
    cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = litfile ? load("maps/b_mono.bsp", false) : null;
    TR_BuildLightmaps();
    fn();
  } finally {
    dLightStyleValue[0] = oldStyle;
    cl.modelPrecache[1] = oldModel;
    cl.modelPrecache[2] = oldNext;
    cl.worldmodel = oldWorldmodel;
    TR_BuildLightmaps();
    gl_overbright.value = oldOverbright;
    frontState.rFrameCount = oldFrame;
  }
}

Deno.test("a lit map builds RGB lightmaps, and mono surfaces in it stay grey", () => {
  // style 256 doubles each sample (blocklights >> 7), clamped at 255
  const rgb = makeSurface(
    new Uint8Array([10, 50, 100, 0, 0, 0, 200, 1, 2, 3, 4, 5]),
    true,
  );
  const mono = makeSurface(new Uint8Array([30, 0, 0, 0]), false);
  withLightmaps(true, [rgb, mono], () => {
    assertEqual(texel(rgb, 0, 0), "20,100,200", "rgb luxel");
    assertEqual(texel(rgb, 1, 0), "0,0,0", "dark luxel");
    assertEqual(texel(rgb, 0, 1), "255,2,4", "clamped red");
    assertEqual(texel(rgb, 1, 1), "6,8,10", "last luxel");
    assertEqual(texel(mono, 0, 0), "60,60,60", "mono surface in a lit map");
  });
});

Deno.test("a map without a .lit has one mono plane", () => {
  const mono = makeSurface(new Uint8Array([30, 40, 50, 60]), false);
  withLightmaps(false, [mono], () => {
    assertEqual(texel(mono, 0, 0), "60,60,60", "first luxel");
    assertEqual(texel(mono, 1, 1), "120,120,120", "last luxel");
    assertEqual(TL_PlaneData(0, 1), null, "no second plane");
  });
});

Deno.test("dynamic lights add their colour to RGB lightmaps", () => {
  const saved = clDlights.map(({ radius, minlight, origin }) => ({
    radius,
    minlight,
    origin: origin.slice(),
  }));
  const rgb = makeSurface(new Uint8Array(12), true);
  try {
    withLightmaps(true, [rgb], () => {
      for (const light of clDlights) {
        light.radius = 0;
        light.minlight = 0;
      }

      frontState.rFrameCount = 9;
      const { model, surfaces } = placed(rgb);
      surfaces.dlightframe[0] = 9;
      surfaces.dlightbits[0] = 1;
      clDlights[0].radius = 100;
      clDlights[0].origin.set([0, 0, 0]);

      gl_lightmap_fe.rBuildDynamicLightmap(
        model,
        0,
        clFrame,
        frontState.rFrameCount,
      );
      // luxel (0, 0) is at the light: 100 units, 200 after >> 7
      assertEqual(
        dlightTexel(rgb, 0, 0),
        "200,200,200,0",
        "white dlight, alpha byte untouched",
      );
      const [r, g, b] = dlightTexel(rgb, 1, 0).split(",");
      assertEqual(r === g && g === b, true, "second luxel grey");

      // a coloured dlight (the 2021 quad glow) scales each channel
      clDlights[0].color.set([0.25, 0.25, 1]);
      gl_lightmap_fe.rBuildDynamicLightmap(
        model,
        0,
        clFrame,
        frontState.rFrameCount,
      );
      assertEqual(dlightTexel(rgb, 0, 0), "50,50,200,0", "blue dlight");

      // the row upload leaves the plane's data as it is
      // (dlightTexel made the plane array, which the upload then marks)
      const array = gl_lightmap.rLightmapArray(0, 3);
      assertExists(array);
      const version = array.version;
      gl_lightmap.rUploadLightmapRect(surfaces.lightmaptexturenum[0], {
        l: 0,
        t: surfaces.lightT[0],
        w: 2,
        h: 2,
      }, null);
      assertEqual(array.version, version + 1, "uploaded");
      assertEqual(dlightTexel(rgb, 0, 0), "50,50,200,0", "uploaded rgb luxel");
    });
  } finally {
    clDlights.forEach((l, i) => {
      l.radius = saved[i].radius;
      l.minlight = saved[i].minlight;
      l.origin.set(saved[i].origin);
      l.color.fill(1);
    });
  }
});

// rLightPoint

// One node at z = 0 holding one 128x128 surface around the origin (9x9 luxels)
function lightPointWorld(
  samples: Uint8Array,
  rgb: boolean,
  surface: SurfaceFixture = {},
): Model {
  const plane = { type: 2, normal: [0, 0, 1] }, leaf = { contents: -1 };
  return makeBrushModel({
    litfile: rgb,
    root: { plane, children: [leaf, leaf], numsurfaces: 1 },
    surfaces: [{
      plane,
      texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
      texturemins: [-64, -64],
      extents: [128, 128],
      samples,
      styles: [0, 255, 255, 255],
      ...surface,
    }],
  });
}

function lightPoint(world: Model): string {
  const oldWorld = cl.worldmodel;
  const oldStyle = dLightStyleValue[0];
  try {
    cl.worldmodel = world;
    dLightStyleValue[0] = 256;
    const r = gl_rlight_fe.rLightPoint(new Float32Array([0, 0, 16]), cl);
    return r + " " + Array.from(gl_rlight_fe.lightcolor).join(",");
  } finally {
    cl.worldmodel = oldWorld;
    dLightStyleValue[0] = oldStyle;
  }
}

Deno.test("R_LightPoint reads RGB samples into lightcolor and returns their mean", () => {
  const samples = new Uint8Array(9 * 9 * 3);
  for (let i = 0; i < 9 * 9; i++) samples.set([90, 30, 31], i * 3);
  assertEqual(
    lightPoint(lightPointWorld(samples, true)),
    "50 90,30,31",
    "coloured light",
  );

  assertEqual(
    lightPoint(lightPointWorld(new Uint8Array(9 * 9).fill(77), false)),
    "77 77,77,77",
    "mono light",
  );
  assertEqual(
    lightPoint(new Model()),
    "255 255,255,255",
    "no light data",
  );
});

// Search-path priority across pak sequences

Deno.test("paks of one game directory share a search path; a .lit from a lower directory is ignored", async () => {
  const bsp = writeMap(false, { ...smallMap(), lighting: monoLighting() });
  const lit = makeLit(LIGHT_LEN);
  const files: Files = new Map([
    // base directory: a map in pak0 with its .lit in pak1, and a .lit
    // for the game directory's map
    ["http://lit.test/base/pak0.pak", makePak([["maps/__seq_a.bsp", bsp]])],
    [
      "http://lit.test/base/pak1.pak",
      makePak([["maps/__seq_a.lit", lit], ["maps/__seq_b.lit", lit]]),
    ],
    // game directory, searched first
    [
      "http://lit.test/game/pak0.pak",
      makePak([["maps/__seq_b.bsp", bsp], ["maps/__seq_c.lit", lit]]),
    ],
  ]);
  await withStubFetch(files, async () => {
    assertEqual(
      await comAddPakSequence("http://lit.test/base/pak0.pak"),
      2,
      "base paks",
    );
    assertEqual(
      await comAddPakSequence("http://lit.test/game/pak0.pak"),
      1,
      "game pak",
    );
    // a base map with a game-directory .lit
    comAddPack(
      handPack({
        files: [{ name: "maps/__seq_c.bsp", filepos: 0, filelen: bsp.length }],
        data: bsp.buffer,
      }),
      0,
    );

    for (
      const name of ["maps/__seq_a.bsp", "maps/__seq_b.bsp", "maps/__seq_c.bsp"]
    ) {
      assertEqual(await comEnsureFile(name), true, name);
    }
    assertEqual(
      comFindFile("maps/__seq_a.lit")?.pathId,
      comFindFile("maps/__seq_a.bsp")?.pathId,
      "one id per directory",
    );

    assertEqual(
      model_mod.modForName("maps/__seq_a.bsp", true).litfile,
      true,
      ".lit in pak1 for a map in pak0",
    );
    assertMono(
      model_mod.modForName("maps/__seq_b.bsp", true),
      ".lit in a lower directory",
    );
    assertEqual(
      model_mod.modForName("maps/__seq_c.bsp", true).litfile,
      true,
      ".lit in a higher directory",
    );
  });
});

// Lightmap rebuilds

Deno.test("r_fullbright lights RGB and mono surfaces fully", () => {
  const rgb = makeSurface(
    new Uint8Array([10, 50, 100, 0, 0, 0, 200, 1, 2, 3, 4, 5]),
    true,
  );
  const mono = makeSurface(new Uint8Array([30, 0, 0, 0]), false);
  const oldFullbright = r_fullbright.value;
  const oldTexsort = gl_texsort.value;
  withLightmaps(true, [rgb, mono], () => {
    try {
      gl_texsort.value = 1;
      r_fullbright.value = 1;
      TR_BlendLightmaps();
      assertEqual(texel(rgb, 1, 1), "255,255,255", "fullbright rgb surface");
      assertEqual(texel(mono, 0, 0), "255,255,255", "fullbright mono surface");

      r_fullbright.value = 0;
      TR_BlendLightmaps();
      assertEqual(texel(rgb, 0, 0), "20,100,200", "rgb surface back");
      assertEqual(texel(rgb, 1, 1), "6,8,10", "last rgb luxel back");
      assertEqual(texel(mono, 0, 0), "60,60,60", "mono surface back");
    } finally {
      r_fullbright.value = oldFullbright;
      TR_BlendLightmaps();
      gl_texsort.value = oldTexsort;
    }
  });
});

Deno.test("a mono map after a lit map goes back to one mono plane", () => {
  withLightmaps(
    true,
    [makeSurface(new Uint8Array(12).fill(9), true)],
    () => {},
  );

  const mono = makeSurface(new Uint8Array([30, 40, 50, 60]), false);
  withLightmaps(false, [mono], () => {
    assertEqual(texel(mono, 1, 1), "120,120,120", "mono texel");
  });
});

// gl_overbright (QuakeSpasm r_brush.c R_BuildLightMap)

Deno.test("R_LightmapByte: GLQuake shifts by 7, gl_overbright by 8", () => {
  // 8.8 light: a sample times style 256
  for (
    const [sample, glq, ob] of [
      [0, 0, 0],
      [30, 60, 30],
      [127, 254, 127],
      [128, 255, 128],
      [200, 255, 200],
      [255, 255, 255],
    ]
  ) {
    const t = sample * 256;
    assertEqual(gl_lightmap_fe.rLightmapByte(t, false), glq, `glq ${sample}`);
    assertEqual(gl_lightmap_fe.rLightmapByte(t, true), ob, `ob ${sample}`);
  }
  // styles and dlights add past one sample's 255: clamped either way
  assertEqual(
    gl_lightmap_fe.rLightmapByte(600 * 256, true),
    255,
    "ob clamps at 255",
  );
});

Deno.test("gl_overbright keeps light above 128, toggled without a rebuild", () => {
  const rgb = makeSurface(
    new Uint8Array([10, 50, 200, 0, 0, 0, 200, 1, 2, 3, 4, 5]),
    true,
  );
  const mono = makeSurface(new Uint8Array([30, 0, 0, 200]), false);
  const oldTexsort = gl_texsort.value;
  withLightmaps(true, [rgb, mono], () => {
    try {
      gl_texsort.value = 1;
      assertEqual(texel(rgb, 0, 0), "20,100,255", "glquake clamps blue");

      gl_overbright.value = 1;
      TR_BlendLightmaps();
      assertEqual(texel(rgb, 0, 0), "10,50,200", "half scale, blue kept");
      assertEqual(texel(rgb, 0, 1), "200,1,2", "bright red kept");
      assertEqual(texel(mono, 0, 0), "30,30,30", "mono half scale");
      assertEqual(texel(mono, 1, 1), "200,200,200", "mono bright kept");

      gl_overbright.value = 0;
      TR_BlendLightmaps();
      assertEqual(texel(rgb, 0, 0), "20,100,255", "back to glquake");
      assertEqual(texel(mono, 1, 1), "255,255,255", "mono clamped again");
    } finally {
      gl_overbright.value = 0;
      TR_BlendLightmaps();
      gl_texsort.value = oldTexsort;
    }
  });
});

Deno.test("r_fullbright with gl_overbright lights at half so the shader shows x1", () => {
  assertEqual(gl_lightmap_fe.rFullLight(false), 255 * 256, "glquake fill");
  assertEqual(gl_lightmap_fe.rFullLight(true), 128 * 256, "overbright fill");
  const rgb = makeSurface(
    new Uint8Array([10, 50, 100, 0, 0, 0, 200, 1, 2, 3, 4, 5]),
    true,
  );
  const mono = makeSurface(new Uint8Array([30, 0, 0, 0]), false);
  const oldFullbright = r_fullbright.value;
  const oldTexsort = gl_texsort.value;
  withLightmaps(true, [rgb, mono], () => {
    try {
      gl_texsort.value = 1;
      gl_overbright.value = 1;
      r_fullbright.value = 1;
      TR_BlendLightmaps();
      // 128 doubled by the shader is 256/255: texture x1 after its clamp
      assertEqual(texel(rgb, 1, 1), "128,128,128", "fullbright rgb at half");
      assertEqual(texel(mono, 0, 0), "128,128,128", "fullbright mono at half");
    } finally {
      r_fullbright.value = oldFullbright;
      gl_overbright.value = 0;
      TR_BlendLightmaps();
      gl_texsort.value = oldTexsort;
    }
  });
});

Deno.test("R_LightPoint samples a scaled face and a DECOUPLED_LM face", () => {
  // 8 texels a sample: (0, 0) is sample 8 of a row of 17
  const samples = new Uint8Array(17 * 17);
  samples[8 * 17 + 8] = 40;
  const shifted = lightPointWorld(samples, false, { lmshift: 3 });
  assertEqual(lightPoint(shifted), "40 40,40,40", "LMSHIFT 3");

  // its own vectors: (0, 0) is texel (16, 32), sample (1, 2) of a row of 3
  const ownSamples = new Uint8Array(3 * 3);
  ownSamples[2 * 3 + 1] = 90;
  const own = lightPointWorld(ownSamples, false, {
    lmvecs: [[1, 0, 0, 16], [0, 1, 0, 32]],
    texturemins: [0, 0],
    extents: [32, 32],
  });
  assertEqual(lightPoint(own), "90 90,90,90", "DECOUPLED_LM");
});

Deno.test("GL_BuildLightmaps starts at the current gl_overbright", () => {
  const mono = makeSurface(new Uint8Array([30, 0, 0, 200]), false);
  const old = gl_overbright.value;
  try {
    // withLightmaps pins 0, so set it inside and rebuild as a new map would
    withLightmaps(false, [mono], () => {
      gl_overbright.value = 1;
      TR_BuildLightmaps();
      assertEqual(texel(mono, 0, 0), "30,30,30", "built at half scale");
      assertEqual(texel(mono, 1, 1), "200,200,200", "bright kept");
    });
  } finally {
    gl_overbright.value = old;
  }
});

// smallMap with *water1 on face 0 and TEX_SPECIAL *slime0 on face 1
function liquidMap(
  { waterLightofs = 0, lit = true }: {
    waterLightofs?: number;
    lit?: boolean;
  } = {},
): SyntheticMap {
  const map: SyntheticMap = {
    ...smallMap(),
    texinfo: 2,
    textures: [
      // a texture offset: the warp polys' s/t leave it out, the lightmap's
      // coordinates must not
      { name: "*water1", flags: 0, offset: [24, -40] },
      { name: "*slime0", flags: bspfile.TEX_SPECIAL },
    ],
    lighting: lit ? new Uint8Array(LIGHT_LEN).fill(100) : undefined,
  };
  map.faces[0].texinfo = 0;
  map.faces[0].lightofs = waterLightofs;
  map.faces[1].texinfo = 1;
  return map;
}

function loadMapWater(map: SyntheticMap): BrushModel {
  const name = "maps/__litwater_" + (mapSerial++) + ".bsp";
  const bytes = writeMap(false, map);
  comAddPack(handPack({
    files: [{ name: name, filepos: 0, filelen: bytes.length }],
    data: bytes.buffer,
  }));
  const mod = model_mod.modForName(name, true);
  assertBrush(mod);
  return mod;
}

Deno.test("a liquid face with samples and no TEX_SPECIAL is lit water", () => {
  const mod = loadMapWater(liquidMap());
  assertEqual(mod.haslitwater, true, "haslitwater");

  const { flags, extents, texturemins } = mod.surfaces;
  const [water, slime] = flags;
  assertEqual(
    water & types_mod.SURF_DRAWTURB,
    types_mod.SURF_DRAWTURB,
    "turb",
  );
  assertEqual(water & types_mod.SURF_DRAWTILED, 0, "not tiled");
  assertEqual(
    water & types_mod.SURF_DRAWWATER,
    types_mod.SURF_DRAWWATER,
    "water flag",
  );
  assertEqual(extents[0], 80, "real s extent");
  assertEqual(extents[1], 80, "real t extent");
  assertEqual(texturemins[0], 16, "real s texturemin (offset 24)");
  assertEqual(gl_lightmap_fe.rIsLitTurb(water), true, "R_IsLitTurb");

  assertEqual(
    slime & types_mod.SURF_DRAWTILED,
    types_mod.SURF_DRAWTILED,
    "TEX_SPECIAL is tiled",
  );
  assertEqual(extents[2], 16384, "tiled s extent");
  assertEqual(texturemins[3], -8192, "tiled t texturemin");
  assertEqual(
    slime & types_mod.SURF_DRAWSLIME,
    types_mod.SURF_DRAWSLIME,
    "slime flag",
  );
  assertEqual(
    gl_lightmap_fe.rIsLitTurb(slime),
    false,
    "TEX_SPECIAL is not lit",
  );
});

Deno.test("only a non-TEX_SPECIAL liquid with samples marks the map", () => {
  // The TEX_SPECIAL slime has samples (lightofs 64) but doesn't count
  const unlit = loadMapWater(liquidMap({ waterLightofs: -1 }));
  assertEqual(unlit.haslitwater, false, "no samples");
  // QuakeSpasm/Ironwail: still not tiled; its lightmap is black
  assertEqual(
    gl_lightmap_fe.rIsLitTurb(unlit.surfaces.flags[0]),
    true,
    "not tiled",
  );

  const nolight = loadMapWater(liquidMap({ lit: false }));
  assertEqual(nolight.haslitwater, false, "no lighting lump");
});

Deno.test("r_litwater draws lit water with its lightmap, else fullbright", () => {
  const oldWorldmodel = cl.worldmodel;
  const oldModels = cl.modelPrecache.slice();
  const oldLitWater = r_litwater.value;
  const oldFrame = frontState.rFrameCount;
  const mod = loadMapWater(liquidMap());
  const { flags, lightmaptexturenum, texturemins, lightS, lightT } =
    mod.surfaces; // 0 is water, 1 slime

  try {
    cl.worldmodel = mod;
    cl.modelPrecache.fill(null);
    cl.modelPrecache[1] = mod;
    TR_BuildLightmaps();

    assertEqual(lightmaptexturenum[0] >= 0, true, "lit water lightmap");
    assertEqual(gl_lightmap_fe.rIsLitTurb(flags[1]), false, "slime");

    // the world's liquids are drawn by one batch per (texture, lit lightmap)
    const batches = gl_water.rWaterBatchMeshes();
    assertEqual(batches.length, 2, "a batch each for the water and the slime");
    const waterBatch = batches.find((b) => b.name.startsWith("water_*water1"));
    const slimeBatch = batches.find((b) => b.name.startsWith("water_*slime0"));
    if (waterBatch === undefined || slimeBatch === undefined) {
      throw new Error("batches: " + batches.map((b) => b.name).join(", "));
    }
    assertEqual(
      slimeBatch.name.includes("_lm"),
      false,
      "TEX_SPECIAL slime is an unlit group",
    );

    r_litwater.value = 1;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(
      waterBatch.material.userData.quakeKind,
      "turb-lit",
      "lit material",
    );
    assertEqual(
      waterBatch.material instanceof MeshBasicNodeMaterial &&
        waterBatch.material.lightMap !== null,
      true,
      "lit material has lightMap",
    );
    assertEqual(waterBatch.material.side, THREE.FrontSide, "front faces only");
    const uv1 = waterBatch.geometry.attributes.uv1;
    if (uv1 === undefined) throw new Error("lit water geometry has no uv1");
    // buildSurfaceDisplayList's formula, with s = x + 24 and t = y - 40:
    // (s - texturemins + lightS*16 + 8) / (BLOCK_WIDTH*16)
    assertEqual(texturemins[0], 16, "texturemins with the offset");
    const pos = waterBatch.geometry.attributes.position;
    for (let i = 0; i < uv1.array.length / 2; i++) {
      const s = (pos.array[i * 3] + 24 - texturemins[0] +
        lightS[0] * 16 + 8) / (BLOCK_WIDTH * 16);
      const t = (pos.array[i * 3 + 1] - 40 - texturemins[1] +
        lightT[0] * 16 + 8) / (BLOCK_HEIGHT * 16);
      if (
        Math.abs(uv1.array[i * 2] - s) > 1e-6 ||
        Math.abs(uv1.array[i * 2 + 1] - t) > 1e-6
      ) {
        throw new Error(
          `uv1 ${i}: expected ${s}, ${t}, got ${uv1.array[i * 2]}, ` +
            uv1.array[i * 2 + 1],
        );
      }
    }

    assertEqual(
      slimeBatch.material.userData.quakeKind,
      "turb",
      "TEX_SPECIAL stays fullbright",
    );

    r_litwater.value = 0;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(
      waterBatch.material.userData.quakeKind,
      "turb",
      "r_litwater 0",
    );

    r_litwater.value = 1;
    mod.haslitwater = false;
    fillMaterials();
    gl_water.rUpdateWaterBatches();
    assertEqual(
      waterBatch.material.userData.quakeKind,
      "turb",
      "a map without lit water",
    );
  } finally {
    mod.haslitwater = true;
    r_litwater.value = oldLitWater;
    cl.worldmodel = oldWorldmodel;
    cl.modelPrecache.splice(0, cl.modelPrecache.length, ...oldModels);
    TR_BuildLightmaps();
    frontState.rFrameCount = oldFrame;
  }
});

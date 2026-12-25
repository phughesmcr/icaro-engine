// Lightstyles on the GPU: the planes buildLightmaps lays out, put through
// the world shader's formula (lightmap_sample.ts), against the lightmaps
// QuakeSpasm's R_BuildLightMap (r_brush.c at 13f16f2) would build on the CPU.
// Every surface here is synthetic.

import type { DLight } from "../../src/sim/entity_types.ts";
import type { SurfaceTable } from "../../src/sim/model/types_brush.ts";
import type { Model } from "../../src/sim/model/types.ts";
import type { SurfaceFixture, TexinfoFixture } from "../support/brush_model.ts";
import { assertEqual, assertExists } from "../support/assert.ts";

// Bootstrap the renderer's existing circular module graph in its safe order.
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { rUpdateSurfaceLightmap } = await import(
  "../../src/render/frontend/lightmap.ts"
);
const gl_world_meshes = await import("../../src/render/world_meshes.ts");
const { worldDescBuild } = await import(
  "../../src/render/frontend/world_desc.ts"
);

await import("../../src/render/scene_passes.ts");
const gl_rlight_fe = await import(
  "../../src/render/frontend/dynamic_light.ts"
);
const { r_stains, stainChangedSurfaces, stainMaps } = await import(
  "../../src/fx/stain.ts"
);
const { dLightStyleValue } = await import("../../src/render/shared/tables.ts");
const { gl_overbright, r_fullbright } = await import(
  "../../src/render/shared/cvars.ts"
);
const { gl_texsort } = await import("../../src/render/frontend/refdef.ts");
const mats = await import("../../src/render/materials/lightmap_nodes.ts");
const { frontState } = await import("../../src/render/frontend/state.ts");
const { cl, clDlights, clLightstyle } = await import(
  "../../src/client/session.ts"
);
const { clFrame, TR_BindClient, TR_BlendLightmaps, TR_BuildLightmaps } =
  await import(
    "../support/render_bind.ts"
  );
const { TL_Light, TL_PlaneData } = await import(
  "../support/lightmap_sample.ts"
);
const { makeBrushModel, square } = await import("../support/brush_model.ts");
TR_BindClient();

const SMAX = 5;
const TMAX = 4;
const SIZE = SMAX * TMAX;

// deterministic samples over the whole byte range
function noise(length: number, seed: number) {
  const out = new Uint8Array(length);
  let x = seed * 2654435761 >>> 0;
  for (let i = 0; i < length; i++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) + i >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

interface StyledSurface extends SurfaceFixture {
  styles: Uint8Array;
  samples: Uint8Array;
  texinfo: TexinfoFixture;
  /** Of a model with a .lit */
  rgb: boolean;
  /** Where withWorld put it */
  surfaces?: SurfaceTable;
  num?: number;
}

// A SMAX x TMAX luxel surface on the z = 0 plane with the given styles; rgb:
// of a model with a .lit
function makeSurface(
  styles: number[],
  rgb: boolean,
  seed: number,
): StyledSurface {
  const all = [255, 255, 255, 255];
  styles.forEach((s, i) => all[i] = s);
  return {
    extents: [(SMAX - 1) * 16, (TMAX - 1) * 16],
    styles: new Uint8Array(all),
    dlightframe: -1,
    samples: noise(SIZE * styles.length * (rgb ? 3 : 1), seed),
    rgb,
    plane: { normal: [0, 0, 1] },
    texinfo: { vecs: [[1, 0, 0, 0], [0, 1, 0, 0]] },
  };
}

// QuakeSpasm r_brush.c R_BuildLightMap, with id's R_AddDynamicLights for a
// surface on z = 0 whose s and t are x and y: the light of every channel of
// every luxel (C stores 255 - light).
function referenceLightmap(
  surf: StyledSurface,
  lit: boolean,
  dlight: DLight | null,
): number[] {
  const channels = lit ? 3 : 1;
  const blocklights = new Array<number>(SIZE * channels).fill(0);
  let offset = 0;
  for (let maps = 0; maps < 4 && surf.styles[maps] !== 255; maps++) {
    const scale = dLightStyleValue[surf.styles[maps]];
    for (let i = 0; i < SIZE; i++) {
      for (let c = 0; c < channels; c++) {
        blocklights[i * channels + c] += scale *
          (surf.rgb ?
            surf.samples[offset + i * 3 + c] :
            surf.samples[offset + i]);
      }
    }
    offset += SIZE * (surf.rgb ? 3 : 1);
  }

  if (dlight !== null) {
    const dist = dlight.origin[2];
    const rad = dlight.radius - Math.abs(dist);
    const minlight = rad - dlight.minlight;
    for (let t = 0; t < TMAX; t++) {
      let td = (dlight.origin[1] - t * 16) | 0;
      if (td < 0) td = -td;
      for (let s = 0; s < SMAX; s++) {
        let sd = (dlight.origin[0] - s * 16) | 0;
        if (sd < 0) sd = -sd;
        const d = sd > td ? sd + (td >> 1) : td + (sd >> 1);
        if (d >= minlight) continue;
        for (let c = 0; c < channels; c++) {
          blocklights[(t * SMAX + s) * channels + c] +=
            ((rad - d) * (lit ? dlight.color[c] : 1) * 256) | 0;
        }
      }
    }
  }

  const shift = gl_overbright.value !== 0 ? 8 : 7;
  return blocklights.map((t) => Math.min(t >> shift, 255));
}

// Throws where the shader's light and the reference's differ by a level. The
// reference floors each channel's sum once; the shader keeps the fraction (and
// the dlight plane floors its own part), so they differ by less than one level.
function compare(
  surf: StyledSurface,
  lit: boolean,
  dlight: DLight | null,
  label: string,
) {
  const want = referenceLightmap(surf, lit, dlight);
  const { surfaces, num } = surf;
  assertExists(surfaces);
  assertExists(num);
  for (let t = 0; t < TMAX; t++) {
    for (let s = 0; s < SMAX; s++) {
      const got = TL_Light(surfaces, num, s, t);
      for (let c = 0; c < 3; c++) {
        const i = (t * SMAX + s) * (lit ? 3 : 1) + (lit ? c : 0);
        const diff = Math.abs(got[c] - want[i]);
        if (!(diff < 1)) {
          throw new Error(
            `${label} luxel ${s},${t} channel ${c}: ` +
              `reference ${want[i]}, shader ${got[c]}`,
          );
        }
      }
    }
  }
}

const STYLE_STRINGS = [
  "m",
  "mmnmmommommnonmmonqnmmo", // FLICKER
  "abcdefghijklmnopqrstuvwxyzyxwvutsrqponmlkjihgfedcb", // SLOW STRONG PULSE
  "mmmmmaaaaammmmmaaaaaabcdefgabcdefg", // CANDLE
  "az",
  "zzzz",
];

// Runs fn after buildLightmaps on a world of the surfaces (those that are mono
// in a .lit map are another model's), with the lights styles animating, then
// restores the client and the renderer.
function withWorld(
  litfile: boolean,
  surfaces: StyledSurface[],
  fn: (world: Model) => void,
) {
  const saved = {
    frame: frontState.rFrameCount,
    model: cl.modelPrecache[1],
    next: cl.modelPrecache[2],
    worldmodel: cl.worldmodel,
    styles: Array.from(dLightStyleValue),
    maps: STYLE_STRINGS.map((_, i) => clLightstyle[i].map),
    overbright: gl_overbright.value,
    fullbright: r_fullbright.value,
    lerp: gl_rlight_fe.r_lerplightstyles.value,
    texsort: gl_texsort.value,
    dlights: clDlights.map((l) => ({
      radius: l.radius,
      minlight: l.minlight,
      origin: Array.from(l.origin),
      color: Array.from(l.color),
    })),
  };
  try {
    STYLE_STRINGS.forEach((map, i) => setStyle(i, map));
    gl_texsort.value = 1;
    r_fullbright.value = 0;
    const load = (name: string, lit: boolean) => {
      const own = surfaces.filter((s) => s.rgb === lit);
      const model = makeBrushModel({ name, litfile: lit, surfaces: own });
      own.forEach((s, num) =>
        Object.assign(s, { surfaces: model.surfaces, num })
      );
      return model;
    };
    const world = load("maps/__styles_world.bsp", litfile);
    cl.worldmodel = world;
    cl.modelPrecache[1] = world;
    cl.modelPrecache[2] = litfile ?
      load("maps/__styles_mono.bsp", false) :
      null;
    for (const light of clDlights) light.radius = 0;
    TR_BuildLightmaps();
    fn(world);
  } finally {
    saved.maps.forEach((map, i) => setStyle(i, map));
    dLightStyleValue.set(saved.styles);
    cl.modelPrecache[1] = saved.model;
    cl.modelPrecache[2] = saved.next;
    cl.worldmodel = saved.worldmodel;
    gl_overbright.value = saved.overbright;
    r_fullbright.value = saved.fullbright;
    gl_rlight_fe.r_lerplightstyles.value = saved.lerp;
    gl_texsort.value = saved.texsort;
    saved.dlights.forEach((l, i) => {
      clDlights[i].radius = l.radius;
      clDlights[i].minlight = l.minlight;
      clDlights[i].origin.set(l.origin);
      clDlights[i].color.set(l.color);
    });
    TR_BuildLightmaps();
    frontState.rFrameCount = saved.frame;
  }
}

function setStyle(i: number, map: string) {
  clLightstyle[i].map = map;
  clLightstyle[i].length = map.length;
}

// A frame at time: the styles' values, each surface's turn, the uploads
function drawFrame(world: Model, time: number) {
  frontState.rFrameCount++;
  gl_rlight_fe.rAnimateLight({ time }, clLightstyle);
  for (let k = 0; k < world.numsurfaces; k++) {
    rUpdateSurfaceLightmap(world, k, clFrame, frontState.rFrameCount);
  }
  TR_BlendLightmaps();
}

const TIMES = [0.05, 0.33, 1.27, 2.5, 4.99];

/** Block 0's data for a plane the map must have. */
function planeData(plane: number): Uint8Array {
  const data = TL_PlaneData(0, plane);
  assertExists(data, `plane ${plane}`);
  return data;
}

// planes: how many style planes the map must get
function checkParity(
  litfile: boolean,
  surfaces: StyledSurface[],
  planes: number,
) {
  withWorld(litfile, surfaces, (world) => {
    for (let p = 0; p < 3; p++) {
      assertEqual(TL_PlaneData(0, p) !== null, p < planes, `plane ${p}`);
    }
    for (const lerp of [1, 0]) {
      gl_rlight_fe.r_lerplightstyles.value = lerp;
      for (const overbright of [1, 0]) {
        gl_overbright.value = overbright;
        for (const time of TIMES) {
          drawFrame(world, time);
          surfaces.forEach((surf, i) => {
            const label =
              `surface ${i} lerp ${lerp} ob ${overbright} t ${time}`;
            compare(surf, litfile, null, label);
          });
        }
      }
    }
  });
}

Deno.test("shader light matches R_BuildLightMap: mono map, 1 to 4 styles", () => {
  checkParity(false, [
    makeSurface([0], false, 1),
    makeSurface([1, 2], false, 2),
    makeSurface([3, 1, 4], false, 3),
    makeSurface([2, 5, 1, 3], false, 4),
    makeSurface([5], false, 5),
  ], 1);
});

Deno.test("shader light matches R_BuildLightMap: .lit map, three planes", () => {
  checkParity(true, [
    makeSurface([0], true, 11),
    makeSurface([1, 2], true, 12),
    makeSurface([3, 1, 4], true, 13),
    makeSurface([2, 5, 1, 3], true, 14),
    makeSurface([4, 2], false, 15), // a mono model in a .lit map
    makeSurface([1, 2, 3], false, 16),
  ], 3);
});

Deno.test("shader light matches R_BuildLightMap: .lit maps of one and two planes", () => {
  checkParity(true, [makeSurface([2], true, 21)], 1);
  checkParity(true, [
    makeSurface([2], true, 22),
    makeSurface([1, 4], true, 23),
  ], 2);
});

Deno.test("the styles' values interpolate and an animated style rebuilds nothing", () => {
  const surf = makeSurface([2, 1], true, 31);
  withWorld(true, [surf], (world) => {
    gl_overbright.value = 1;
    gl_rlight_fe.r_lerplightstyles.value = 1;
    drawFrame(world, 0.33);
    const first = mats.glGetLightstyle(2);
    const block = gl_lightmap.lightmapTextures[0];
    const dlight = gl_lightmap.lightmapDlightTextures[0];
    const data = [0, 1].map((p) => planeData(p).slice());
    const versions = `${block.version},${dlight.version}`;

    drawFrame(world, 0.35);
    const second = mats.glGetLightstyle(2);
    assertEqual(first !== second, true, "interpolated within one letter");
    assertEqual(
      second,
      dLightStyleValue[2] / 256,
      "uniform follows d_lightstylevalue",
    );
    assertEqual(`${block.version},${dlight.version}`, versions, "no upload");
    data.forEach((before, p) => {
      assertEqual(
        planeData(p).every((v, i) => v === before[i]),
        true,
        `plane ${p} unchanged`,
      );
    });
  });
});

Deno.test("dynamic lights go into the dlight plane and leave it", () => {
  for (const litfile of [true, false]) {
    const surf = makeSurface([1], litfile, 41);
    withWorld(litfile, [surf], (world) => {
      const { surfaces } = world;
      assertExists(surfaces);
      const light = clDlights[0];
      light.radius = 90;
      light.minlight = 8;
      light.origin.set([20, 10, 6]);
      light.color.set([1, 0.5, 0.25]);
      for (const overbright of [1, 0]) {
        gl_overbright.value = overbright;
        surfaces.dlightframe[0] = frontState.rFrameCount + 1;
        surfaces.dlightbits[0] = 1;
        drawFrame(world, 0.33);
        assertEqual(mats.glGetDynamicLightmaps(), true, "plane sampled");
        compare(surf, litfile, light, `dlight ob ${overbright}`);

        // the light has gone: its luxels are cleared
        drawFrame(world, 0.33);
        assertEqual(mats.glGetDynamicLightmaps(), false, "plane not sampled");
        assertEqual(surfaces.cachedDlight[0], 0, "no longer cached");
        const plane = planeData(3);
        assertEqual(
          plane.every((v, i) => i % 4 === 3 || v === 0),
          true,
          "dlight plane cleared",
        );
        compare(surf, litfile, null, `after dlight ob ${overbright}`);
      }
    });
  }
});

Deno.test("lmStyles carries a surface's styles up to the first 255", () => {
  const surf = makeSurface([3, 1], true, 51);
  surf.styles[3] = 7; // never read: the list ends at the first 255
  surf.verts = square(16).slice(1);
  surf.texinfo.texture = { width: 16, height: 16 };
  const model = makeBrushModel({ surfaces: [surf], leafs: [null] });
  const geometry = gl_world_meshes.rWorldSurfaceGeometry(
    worldDescBuild(model),
    0,
  );
  const attribute = geometry.attributes.lmStyles;
  assertEqual(attribute.normalized, true, "bytes arrive over 255");
  assertEqual(
    Array.from(attribute.array.subarray(0, 12)).join(","),
    "3,1,255,255,3,1,255,255,3,1,255,255",
    "per vertex",
  );
});

// Gives the world's surface 0 a stain of `color` on its first luxel, or takes
// it away again (null), as addStain and lessenStains do.
function setStain({ surfaces }: Model, color: number[] | null) {
  assertExists(surfaces);
  stainMaps.clear();
  if (color !== null) {
    const stain = new Uint8Array(SIZE * 3).fill(255);
    stain.set(color);
    stainMaps.set(0, stain);
  }
  surfaces.stained[0] = color !== null ? 1 : 0;
  surfaces.stainChanged[0] = 1;
  stainChangedSurfaces.push(0);
}

Deno.test("a stain darkens a surface's planes, and fades back to its light", () => {
  const saved = r_stains.value;
  try {
    r_stains.value = 1;
    for (const litfile of [true, false]) {
      // mono samples of a map without a .lit still get colour planes
      const surf = makeSurface([0, 1], litfile, 43);
      withWorld(litfile, [surf], (world) => {
        const planes = () => [0, 1].map((p) => planeData(p).slice());
        const before = planes();
        setStain(world, [255, 128, 0]);
        drawFrame(world, 0.33);
        const after = planes();
        for (let p = 0; p < 2; p++) {
          assertEqual(after[p][0], (127 + before[p][0] * 255) >> 8, "red");
          assertEqual(after[p][1], (127 + before[p][1] * 128) >> 8, "green");
          assertEqual(after[p][2], 0, "blue");
        }

        // faded away: the samples are written as they were
        setStain(world, null);
        drawFrame(world, 0.33);
        assertEqual(planes().join(), before.join());
      });
    }
  } finally {
    r_stains.value = saved;
  }
});

Deno.test("turned on during a mono map, r_stains darkens it in grey", () => {
  const surf = makeSurface([0], false, 44);
  withWorld(false, [surf], (world) => {
    const before = planeData(0)[0];
    setStain(world, [255, 90, 0]);
    drawFrame(world, 0.33);
    assertEqual(planeData(0)[0], (127 + before * 115) >> 8);
    stainMaps.clear();
  });
});

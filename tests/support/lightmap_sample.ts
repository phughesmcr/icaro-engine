// What the world shader computes for a luxel, in JS, for headless tests: the
// formula of materials/lightmap_nodes.ts _quakeLightNode over the planes' data
// and the current uniforms. rBlendLightmaps sets those, as in a frame.

import { assertExists, assertInstanceOf } from "./assert.ts";
import type { SurfaceTable } from "../../src/sim/model/types_brush.ts";

await import("../../src/render/world_surfaces.ts");
const gl_lightmap = await import("../../src/render/lightmap.ts");
const { BLOCK_HEIGHT, BLOCK_WIDTH } = await import(
  "../../src/platform/ports/scene_port.ts"
);
const gl_lightmap_fe = await import("../../src/render/frontend/lightmap.ts");
const mats = await import("../../src/render/materials/lightmap_nodes.ts");
const { WORLD_ARRAY_MAX_LAYERS } = await import(
  "../../src/render/world_arrays.ts"
);

const GL_LUMINANCE = 0x1909;
const DLIGHT_PLANE = 3;

/** The data of block's plane, or null when the map has no such plane. */
export function TL_PlaneData(block: number, plane: number): Uint8Array | null {
  const array = gl_lightmap.rLightmapArray(
    Math.floor(block / WORLD_ARRAY_MAX_LAYERS),
    plane,
  );
  if (array === null) return null;
  const bytes = BLOCK_WIDTH * BLOCK_HEIGHT * 4;
  const layer = block % WORLD_ARRAY_MAX_LAYERS;
  const { data } = array.image;
  assertInstanceOf(data, Uint8Array);
  return data.subarray(layer * bytes, (layer + 1) * bytes);
}

/**
 * Luxel (s, t) of surface `surf` as [r, g, b] on the byte scale (0 to 255), before the
 * gl_overbright scale. Not rounded: the shader works in floats.
 */
export function TL_Light(
  surfaces: SurfaceTable,
  surf: number,
  s: number,
  t: number,
): number[] {
  const full = mats.glGetFullLight();
  if (full > 0) return [full * 255, full * 255, full * 255];

  const block = surfaces.lightmaptexturenum[surf];
  const p = ((surfaces.lightT[surf] + t) * BLOCK_WIDTH +
    surfaces.lightS[surf] + s) * 4;
  const planes = [0, 1, 2].map((k) => TL_PlaneData(block, k))
    .filter((data) => data !== null)
    .map((data) => Array.from(data.subarray(p, p + 4)));

  // the lmStyles attribute: 255 from the first 255 on
  const styles: number[] = [];
  let end = false;
  for (let k = 0; k < 4; k++) {
    const style = surfaces.styles[surf * 4 + k];
    end = end || style === 255;
    styles.push(end ? 255 : style);
  }
  const v = styles.map((style) => mats.glGetLightstyle(style));
  const dot = (a: number[]) =>
    a[0] * v[0] + a[1] * v[1] + a[2] * v[2] + a[3] * v[3];
  const kind = styles[2] < 255 ? 2 : styles[1] < 255 ? 1 : 0;

  let sum: number[];
  if (gl_lightmap_fe.lightmapState.format === GL_LUMINANCE) {
    const m = dot(planes[0]);
    sum = [m, m, m];
  } else if (planes.length === 1 || kind === 0) {
    sum = [0, 1, 2].map((c) => planes[0][c] * v[0]);
  } else if (planes.length === 2 || kind === 1) {
    sum = [0, 1, 2].map((c) => planes[0][c] * v[0] + planes[1][c] * v[1]);
  } else {
    sum = planes.map(dot);
  }

  if (mats.glGetDynamicLightmaps()) {
    const dlight = TL_PlaneData(block, DLIGHT_PLANE);
    assertExists(dlight);
    sum = sum.map((x, c) => x + dlight[p + c]);
  }
  return sum.map((x) => Math.min(x, 255));
}

/** TL_Light rounded, as "r,g,b". */
export function TL_Texel(
  surfaces: SurfaceTable,
  surf: number,
  s: number,
  t: number,
): string {
  return TL_Light(surfaces, surf, s, t).map((x) => Math.round(x)).join(",");
}

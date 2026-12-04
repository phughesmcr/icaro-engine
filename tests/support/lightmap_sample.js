// What the world shader computes for a luxel, in JS, for headless tests: the
// formula of gl_materials.ts _quakeLightNode over the planes' data and the
// current uniforms. R_BlendLightmaps sets those, as in a frame.

await import("../../src/render/gl_rsurf.ts");
const gl_lightmap = await import("../../src/render/gl_lightmap.ts");
const mats = await import("../../src/render/gl_materials.ts");
const { r_state } = await import("../../src/render/r_state.ts");
const { WORLD_ARRAY_MAX_LAYERS } = await import(
  "../../src/render/gl_world_arrays.ts"
);

const GL_LUMINANCE = 0x1909;
const DLIGHT_PLANE = 3;

/** The data of block's plane, or null when the map has no such plane. */
export function TL_PlaneData(block, plane) {
  const array = gl_lightmap.R_LightmapArray(
    Math.floor(block / WORLD_ARRAY_MAX_LAYERS),
    plane,
  );
  if (array === null) return null;
  const bytes = gl_lightmap.BLOCK_WIDTH * gl_lightmap.BLOCK_HEIGHT * 4;
  const layer = block % WORLD_ARRAY_MAX_LAYERS;
  return array.image.data.subarray(layer * bytes, (layer + 1) * bytes);
}

/**
 * Luxel (s, t) of surf as [r, g, b] on the byte scale (0 to 255), before the
 * gl_overbright scale. Not rounded: the shader works in floats.
 */
export function TL_Light(surf, s, t) {
  const full = mats.GL_GetFullLight();
  if (full > 0) return [full * 255, full * 255, full * 255];

  const block = surf.lightmaptexturenum;
  const p = ((surf.light_t + t) * gl_lightmap.BLOCK_WIDTH + surf.light_s + s) *
    4;
  const planes = [0, 1, 2].map((k) => TL_PlaneData(block, k))
    .filter((data) => data !== null)
    .map((data) => Array.from(data.subarray(p, p + 4)));

  // the lmStyles attribute: 255 from the first 255 on
  const styles = [];
  let end = false;
  for (let k = 0; k < 4; k++) {
    end = end || surf.styles[k] === 255;
    styles.push(end ? 255 : surf.styles[k]);
  }
  const v = styles.map((style) => mats.GL_GetLightstyle(style));
  const dot = (a) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2] + a[3] * v[3];
  const kind = styles[2] < 255 ? 2 : styles[1] < 255 ? 1 : 0;

  let sum;
  if (r_state.gl_lightmap_format === GL_LUMINANCE) {
    const m = dot(planes[0]);
    sum = [m, m, m];
  } else if (planes.length === 1 || kind === 0) {
    sum = [0, 1, 2].map((c) => planes[0][c] * v[0]);
  } else if (planes.length === 2 || kind === 1) {
    sum = [0, 1, 2].map((c) => planes[0][c] * v[0] + planes[1][c] * v[1]);
  } else {
    sum = planes.map(dot);
  }

  if (mats.GL_GetDynamicLightmaps()) {
    const dlight = TL_PlaneData(block, DLIGHT_PLANE);
    sum = sum.map((x, c) => x + dlight[p + c]);
  }
  return sum.map((x) => Math.min(x, 255));
}

/** TL_Light rounded, as "r,g,b". */
export function TL_Texel(surf, s, t) {
  return TL_Light(surf, s, t).map((x) => Math.round(x)).join(",");
}

// Origin: Ironwail Quake/gl_texmgr.c; Ironwail Quake/gl_shaders.h
// r_softemu, r_softemu_metric, GLPalette_UpdateLookupTable and
// GLPalette_Postprocess (gl_texmgr.c), and palette_init_compute_shader,
// NOISE_FUNCTIONS and postprocess_fragment_shader (gl_shaders.h).
//
// r_softemu, software renderer emulation: the finished 3D view is reduced to
// the 256-colour palette, as the software renderer drew it. Each colour is
// looked up in a 128x128x128 table of nearest palette entries (drawn into a
// 2048x1024 RenderTarget by a TSL NodeMaterial so it runs natively on both
// WebGPU and WebGL2); the view blend, contrast and gamma are then applied to
// the palette colour in gamma.ts.

import * as THREE from "three";
import { RenderTarget } from "three/webgpu";
import type { RendererLike } from "../platform/vid_state.ts";
import { d8to24table } from "../platform/vid_state.ts";
import { srgbToLinearValue } from "../sim/mathlib.ts";
import {
  glCreateSoftEmuLutMaterial,
  type SoftEmuLutMaterial,
} from "./materials.ts";
import { rBound } from "./bound.ts";
import { threeTables } from "./scene_tables.ts";

/** Ironwail r_softemu (gl_texmgr.c): 0 to 3, see above. Archived. */
export const r_softemu = {
  name: "r_softemu",
  string: "0",
  value: 0,
  archive: true,
};

/**
 * Ironwail r_softemu_metric (gl_texmgr.c): the colour distance for the
 * lookup. -1 automatic, 0 naive RGB, 1 Riemersma, 2 OKLab. Archived.
 */
export const r_softemu_metric = {
  name: "r_softemu_metric",
  string: "-1",
  value: -1,
  archive: true,
};

export const SOFTEMU_OFF = 0;
export const SOFTEMU_FINE = 1;
export const SOFTEMU_COARSE = 2;
export const SOFTEMU_BANDED = 3;
const SOFTEMU_NUMMODES = 4;

export const SOFTEMU_METRIC_NAIVE = 0;
export const SOFTEMU_METRIC_RIEMERSMA = 1;
export const SOFTEMU_METRIC_OKLAB = 2;
const SOFTEMU_METRIC_COUNT = 3;

/** Ironwail gl_rmain.c NOISESCALE */
export const SOFTEMU_NOISESCALE = 9 / 255;

/** Ironwail TexMgr_SoftEmu_f: CLAMP (0, (int)r_softemu.value, 3). */
export function rSoftEmuMode(value: number): number {
  const n = Math.trunc(value);
  if (!(n > 0)) return SOFTEMU_OFF;
  return n < SOFTEMU_NUMMODES ? n : SOFTEMU_NUMMODES - 1;
}

/**
 * Ironwail GLPalette_UpdateLookupTable's metric: r_softemu_metric clamped,
 * or when it is negative OKLab, except naive RGB for mode 3 in a map whose
 * lighting is not coloured (no .lit).
 */
export function rSoftEmuMetric(
  metric: number,
  softemu: number,
  inMapWithoutLit: boolean,
): number {
  if (metric < 0) {
    return softemu === SOFTEMU_BANDED && inMapWithoutLit === true ?
      SOFTEMU_METRIC_NAIVE :
      SOFTEMU_METRIC_OKLAB;
  }
  const n = Math.trunc(metric);
  return n < SOFTEMU_METRIC_COUNT ? n : SOFTEMU_METRIC_COUNT - 1;
}

/**
 * Ironwail NormalizeColor: an 8-bit colour in the metric's space, written to
 * out[o..o+2].
 */
export function rSoftEmuNormalize(
  r8: number,
  g8: number,
  b8: number,
  metric: number,
  out: Float32Array,
  o: number,
): void {
  let r = r8 / 255;
  let g = g8 / 255;
  let b = b8 / 255;
  if (metric >= SOFTEMU_METRIC_RIEMERSMA) {
    r = srgbToLinearValue(r);
    g = srgbToLinearValue(g);
    b = srgbToLinearValue(b);
  }
  if (metric >= SOFTEMU_METRIC_OKLAB) {
    // Bjorn Ottosson's OKLab
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    r = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    g = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  }
  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
}

/** Ironwail ColorDistanceSquared, on normalized colours. */
export function rSoftEmuDistance(
  c0: Float32Array,
  o0: number,
  c1: Float32Array,
  o1: number,
  metric: number,
): number {
  let dr = c1[o1] - c0[o0];
  const dg = c1[o1 + 1] - c0[o0 + 1];
  let db = c1[o1 + 2] - c0[o0 + 2];
  if (metric === SOFTEMU_METRIC_RIEMERSMA) {
    const rmean = (c0[o0] + c1[o1]) * 0.5;
    return dr * dr * (2 + rmean) + dg * dg * 4 + db * db * (3 - rmean);
  }
  if (metric === SOFTEMU_METRIC_OKLAB) {
    dr *= 1.25; // lightness
    db *= 1.5; // blue-yellow
  }
  return dr * dr + dg * dg + db * db;
}

/**
 * Ironwail's 16x16 Bayer value (bayer01) for a pixel, 0 to 255/256.
 */
export function rSoftEmuBayer(x: number, y: number): number {
  const cx = x & 15;
  const cy = (y ^ x) & 15;
  const v = ((cy & 1) << 7) | ((cx & 1) << 6) | ((cy & 2) << 4) |
    ((cx & 2) << 3) | ((cy & 4) << 1) | (cx & 4) | ((cy & 8) >> 2) |
    ((cx & 8) >> 3);
  return v / 256;
}

interface SoftEmuLut {
  target: RenderTarget;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  material: SoftEmuLutMaterial;
  palette: THREE.DataTexture; // 512x1 RGBA float: normalized, then plain colours
  data: Float32Array; // palette.image.data
}

// Created on first use (no THREE objects at import time)
let lut: SoftEmuLut | null = null;
let lutValid = false;
let lutMetric = -1;
const lutPaletteCache = new Uint32Array(256);

function rSoftEmuCreate(): SoftEmuLut {
  const target = new RenderTarget(2048, 1024, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false,
  });
  const data = new Float32Array(512 * 4);
  const palette = new THREE.DataTexture(
    data,
    512,
    1,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  palette.minFilter = THREE.NearestFilter;
  palette.magFilter = THREE.NearestFilter;
  palette.generateMipmaps = false;

  const material = glCreateSoftEmuLutMaterial(palette);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  lut = { target, scene, camera, material, palette, data };
  return lut;
}

/** The current mode, from r_softemu. */
export function rSoftEmuActive(): number {
  return rSoftEmuMode(r_softemu.value);
}

/**
 * Ironwail GLPalette_UpdateLookupTable: the lookup table for the current
 * palette and metric, rebuilt when either changes. Returns its texture.
 */
export function rSoftEmuLookupTable(
  renderer: RendererLike,
  softemu: number,
): THREE.Texture {
  const cl = rBound.rWorld;
  // signon: the front-end writes it at the end of each frame too, which runs
  // on frames with no view
  const inMapWithoutLit = threeTables.view.signon === true &&
    cl !== null && cl.worldmodel !== null &&
    cl.worldmodel.litfile !== true;
  const metric = rSoftEmuMetric(
    r_softemu_metric.value,
    softemu,
    inMapWithoutLit,
  );

  const l = lut === null ? rSoftEmuCreate() : lut;

  let same = lutValid === true && metric === lutMetric;
  for (let i = 0; i < 256 && same; i++) {
    if (lutPaletteCache[i] !== d8to24table[i]) same = false;
  }
  if (same) return l.target.texture;

  lutMetric = metric;
  lutPaletteCache.set(d8to24table);
  const data = l.data;
  for (let i = 0; i < 256; i++) {
    const c = d8to24table[i];
    const r = c & 0xff;
    const g = (c >>> 8) & 0xff;
    const b = (c >>> 16) & 0xff;
    rSoftEmuNormalize(r, g, b, metric, data, i * 4);
    data[i * 4 + 3] = 1;
    data[(256 + i) * 4] = r / 255;
    data[(256 + i) * 4 + 1] = g / 255;
    data[(256 + i) * 4 + 2] = b / 255;
    data[(256 + i) * 4 + 3] = 1;
  }
  l.palette.needsUpdate = true;
  l.material.userData.uMetric.value = metric;

  const oldTarget = renderer.getRenderTarget();
  const autoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.setRenderTarget(l.target);
  renderer.render(l.scene, l.camera);
  renderer.setRenderTarget(oldTarget);
  renderer.autoClear = autoClear;
  lutValid = true;
  return l.target.texture;
}

/** After a GPU context/device restore the table's contents are gone. */
export function rSoftEmuContextRestored(): void {
  lutValid = false;
}

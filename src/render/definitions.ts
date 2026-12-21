// Origin: WinQuake/glquake.h; WinQuake/gl_rmain.c; QuakeSpasm Quake/gl_rmain.c; QuakeSpasm Quake/gl_texmgr.c
// GL definitions and state variables

import { URL_SAFE } from "../platform/trust.ts";
import * as THREE from "three";
import {
  GL_LINEAR,
  GL_LINEAR_MIPMAP_LINEAR,
  GL_LINEAR_MIPMAP_NEAREST,
  GL_NEAREST,
  GL_NEAREST_MIPMAP_LINEAR,
  GL_NEAREST_MIPMAP_NEAREST,
  glTexFilter,
} from "./shared/texture_filter.ts";
import { vidState } from "../platform/vid_state.ts";
import type { CvarDesc } from "../platform/cvar_desc.ts";
import type { BrushSkyFace } from "./brush_meshes.ts";
import type { Node } from "three/webgpu";
import { gl_max_size } from "./shared/cvars.ts";
import { type DecodedImage, texmgrAlphaEdgeFix } from "../fs/image.ts";

// RENDERER-SIDE SHAPES
//
// What the renderer keeps for an entity is in its render key's record
// (draw_cache.ts), not on the Entity, so nothing in core names three.js.

/**
 * A texture the renderer built, behind a handle of core's (texture_handles.ts
 * rTexture). _fullbright is its fullbright layer, which the handle names
 * too; _cutout marks a fence texture world_meshes.ts alpha-tests; _external
 * marks one an external image replaces, from when it is asked for
 * (model_upload.ts glLoadExternalTexture). world_arrays.ts leaves it out until its
 * _extSize is known.
 */
export type QuakeTexture = THREE.Texture & {
  _fullbright?: QuakeTexture | null;
  _cutout?: boolean;
  _external?: boolean;
  /**
   * The size of its external image once shrunk, with whether a glow image of
   * that size comes too, from the images' headers (model_upload.ts); null when
   * a header couldn't be read or the sizes disagree. Unset until read.
   */
  _extSize?: { width: number; height: number; glow: boolean } | null;
};

/** A texture built here, as the renderer's QuakeTexture. */
export function asQuakeTexture(texture: THREE.Texture): QuakeTexture {
  return texture as QuakeTexture;
}

/**
 * A scene with three's WebGPU fog node (Renderer reads scene.fogNode; the
 * Scene typings don't declare it). scene_passes.ts rSetupFog sets it.
 */
export type FogScene = THREE.Scene & { fogNode?: Node | null };

/** QuakeObject3D._quakeLabel of a weapon: view buffers leave it out. */
export const QUAKE_LABEL_GUN = -1;

/**
 * A three.js object the renderer draws for an instance. _quakeLabel is the
 * instance's label (InstanceTable.label), QUAKE_LABEL_GUN for a weapon, and
 * null or unset for what no instance owns; view_buffers.ts reads it.
 */
export type QuakeObject3D<T extends THREE.Object3D = THREE.Object3D> = T & {
  _quakeLabel?: number | null;
};

/** brush_draw.ts rDrawBrushModel: a child mesh of a brush group whose texture animates. */
export interface BrushAnimSurface {
  childIdx: number;
  /** its texture's row in the view's material table */
  material: number;
  lmTex: THREE.Texture | null;
}

/** water.ts rBuildBrushLiquids: a liquid mesh of a brush group. */
export interface BrushLiquid {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  /** The lightmap block of a lit liquid, else -1. */
  lmNum: number;
  /** its texture's row in the view's material table */
  material: number;
}

/** One layer's geometry of a sky surface. */
interface SkyGeometryCache {
  geometry: THREE.BufferGeometry;
  vertexCount: number;
}

/**
 * What sky_chain.ts rDrawSkySurfaces reads of a sky surface (a geometry a
 * layer, none once disposed) and the meshes it caches on it: a brush entity's
 * face moved into world space. The world's sky is one batch (rBuildWorldSky).
 */
export interface SkySurface {
  _skyGeoCache?: SkyGeometryCache | null;
  _skyGeoCache2?: SkyGeometryCache | null;
  _skyMesh?: THREE.Mesh | null;
  _skyMesh2?: THREE.Mesh | null;
}

/** brush_draw.ts rDrawBrushSky: a brush entity's sky faces. */
export interface BrushSky {
  /** The model's faces (brush_meshes.ts), in its space. */
  source: readonly BrushSkyFace[];
  /** Each one moved into world space. */
  faces: SkySurface[];
  /** The origin, quaternion and scale the faces were last moved by. */
  pose: Float64Array;
}

// GL DEFINITIONS AND STATE

// RENDER STATE VARIABLES

// glquake.h's render state is r_state (render_state.ts), apart from what lives
// with the code that writes it, mostly scene_passes.ts and refdef.ts (rRefdef,
// rOrigin, vpn, vright, vup).

// CVARS (placeholder objects matching Cvar structure)

export const r_speeds: CvarDesc = { name: "r_speeds", string: "0", value: 0 };
export const r_lightmap: CvarDesc = {
  name: "r_lightmap",
  string: "0",
  value: 0,
};
/**
 * gl_clear defaults to 1 as in QuakeSpasm and Ironwail (gl_rmain.c), not
 * GLQuake's 0, which leaves the previous frame in pixels the view doesn't
 * cover (the "HOM" effect outside the level, Quake Info Pool bug list).
 * Deliberate deviation from WinQuake/gl_rmain.c.
 * @see QuakeSpasm Quake/gl_rmain.c gl_clear
 */
export const gl_clear: CvarDesc = { name: "gl_clear", string: "1", value: 1 };
/**
 * r_clearcolor: the palette index of the colour gl_clear fills the view with,
 * default 2 and archived as in QuakeSpasm and Ironwail.
 * @see QuakeSpasm Quake/gl_rmain.c r_clearcolor
 */
export const r_clearcolor: CvarDesc = {
  name: "r_clearcolor",
  string: "2",
  value: 2,
  archive: true,
};
export const gl_cull: CvarDesc = { name: "gl_cull", string: "1", value: 1 };
export const gl_smoothmodels: CvarDesc = {
  name: "gl_smoothmodels",
  string: "1",
  value: 1,
};
export const gl_affinemodels: CvarDesc = {
  name: "gl_affinemodels",
  string: "0",
  value: 0,
};
/**
 * 1 draws the view blend (damage, bonus, powerups, liquids) as a quad over the
 * view, as GLQuake does. Deviation: 0 doesn't drop the tint, it applies it in
 * the gamma pass as WinQuake's palette shift did (rPolyBlend, gamma.ts);
 * gl_cshiftpercent turns tints off.
 * @see WinQuake/gl_rmain.c gl_polyblend
 */
export const gl_polyblend: CvarDesc = {
  name: "gl_polyblend",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
export const gl_reporttjunctions: CvarDesc = {
  name: "gl_reporttjunctions",
  string: "0",
  value: 0,
};

export const gl_doubleeyes: CvarDesc = {
  name: "gl_doubleeys",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
export const gl_picmip: CvarDesc = {
  name: "gl_picmip",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const gl_finish: CvarDesc = { name: "gl_finish", string: "0", value: 0 };
// gl_vidnt.c registers gl_ztrick in VID_Init. It alternates the depth range
// each frame to skip glClear(GL_DEPTH_BUFFER_BIT) on 1990s cards. Obsolete
// under WebGL/Three.js: the renderer clears depth itself. Kept registered for
// config compatibility.
export const gl_ztrick: CvarDesc = { name: "gl_ztrick", string: "1", value: 1 };

// gl_draw.c gl_filter_min / gl_filter_max live in the three-free
// texture_filter.ts.

// The GL filter enum as the matching Three.js filter constant. Only the
// modes[] values reach here (drawTextureModeF rejects any other name).
export function glThreeFilter(
  filter: number,
): THREE.MinificationTextureFilter {
  switch (filter) {
    case GL_NEAREST:
      return THREE.NearestFilter;
    case GL_LINEAR:
      return THREE.LinearFilter;
    case GL_NEAREST_MIPMAP_NEAREST:
      return THREE.NearestMipmapNearestFilter;
    case GL_LINEAR_MIPMAP_NEAREST:
      return THREE.LinearMipmapNearestFilter;
    case GL_NEAREST_MIPMAP_LINEAR:
      return THREE.NearestMipmapLinearFilter;
    case GL_LINEAR_MIPMAP_LINEAR:
      return THREE.LinearMipmapLinearFilter;
  }

  throw new Error(
    "GL_ThreeFilter: unknown GL filter 0x" + Number(filter).toString(16),
  );
}

/**
 * gl_draw.c GL_Upload32: a mipmapped texture gets gl_filter_min / gl_filter_max,
 * any other texture gets glFilterMax both ways.
 */
export function glSetTextureFilter(
  texture: THREE.Texture,
  mipmap: boolean,
): void {
  texture.minFilter = glThreeFilter(
    mipmap ? glTexFilter.glFilterMin : glTexFilter.glFilterMax,
  );
  // glFilterMax is only ever GL_NEAREST or GL_LINEAR (drawTextureModeF
  // modes[].maximize), a magnification filter
  texture.magFilter = glThreeFilter(
    glTexFilter.glFilterMax,
  ) as THREE.MagnificationTextureFilter;
}

// Track all game textures for filter updates
export const _allGameTextures: THREE.Texture[] = [];

export function glRegisterTexture(texture: THREE.Texture | null): void {
  if (texture != null && _allGameTextures.includes(texture) === false) {
    _allGameTextures.push(texture);
  }
}

// glScaledTextureSize
//
// The size GL_Upload32 (gl_draw.c) uploads a texture at: shifted down by
// gl_picmip, then clamped to gl_max_size. GLQuake first rounds up to a power of
// two; WebGL2 takes any size, so the port skips that and only ever shrinks.
// Never below 1 texel (C has no floor; a huge picmip would upload 0x0).
// Returns the shared _scaledSize scratch object.
const _scaledSize = { width: 0, height: 0 };

export function glScaledTextureSize(
  width: number,
  height: number,
  mip: number = gl_picmip.value,
  maxSize: number = gl_max_size.value,
): { width: number; height: number } {
  // JS shifts wrap at 32; past 30 every size floors to 1 anyway.
  const shift = Math.min(30, Math.max(0, mip | 0));
  let scaledWidth = width >> shift;
  let scaledHeight = height >> shift;

  // 0 sets no cap (QuakeSpasm and Ironwail gl_texmgr.c)
  if (maxSize > 0) {
    if (scaledWidth > maxSize) scaledWidth = maxSize | 0;
    if (scaledHeight > maxSize) scaledHeight = maxSize | 0;
  }

  _scaledSize.width = Math.max(1, scaledWidth);
  _scaledSize.height = Math.max(1, scaledHeight);
  return _scaledSize;
}

/**
 * GL_ResampleTexture (gl_draw.c) point-samples 32-bit texels; doing the same on
 * 8-bit palette indices picks the same source texels, so the base and fullbright
 * textures split from the result keep matching sizes.
 */
export function glResampleTexture8(
  data: ArrayLike<number>,
  inwidth: number,
  inheight: number,
  outwidth: number,
  outheight: number,
): Uint8Array {
  const out = new Uint8Array(outwidth * outheight);
  const fracstep = (inwidth * 0x10000 / outwidth) | 0;

  for (let i = 0; i < outheight; i++) {
    const inrow = inwidth * ((i * inheight / outheight) | 0);
    let frac = fracstep >> 1;

    for (let j = 0; j < outwidth; j++) {
      out[i * outwidth + j] = data[inrow + (frac >> 16)];
      frac += fracstep;
    }
  }

  return out;
}

/**
 * Halves one axis of RGBA pixels in place: `lines` lines of `count` texels,
 * `step` bytes apart, written `outLine` bytes apart where they were `line`.
 * Each new texel averages the two it covers, rounding down as C does.
 *
 * Deliberate deviations from QuakeSpasm:
 * - An odd count's new texels each cover a little over two old ones, and
 *   average the three they touch by how much they cover. C pairs the texels off, which shifts the
 *   image (and, for a width, slants it, its pairs running on over the rows).
 * - byAlpha weights the colours by alpha, so a fence's see-through texels,
 *   often black or pink in a replacement image, don't tint its edges.
 * @see QuakeSpasm Quake/gl_texmgr.c TexMgr_MipMapW
 * @see QuakeSpasm Quake/gl_texmgr.c TexMgr_MipMapH
 */
function glHalveAxis(
  data: Uint8Array,
  count: number,
  step: number,
  lines: number,
  line: number,
  outLine: number,
  byAlpha: boolean,
): void {
  const half = count >> 1;
  const odd = (count & 1) === 1;
  const total = odd ? count : 2;

  for (let l = 0; l < lines; l++) {
    for (let i = 0; i < half; i++) {
      const a = l * line + i * 2 * step;
      const b = a + step;
      const c = odd ? b + step : b;
      let wa = odd ? half - i : 1;
      let wb = odd ? half : 1;
      let wc = odd ? i + 1 : 0;
      const alpha = wa * data[a + 3] + wb * data[b + 3] + wc * data[c + 3];
      let sum = total;
      if (byAlpha && alpha !== 0) {
        wa *= data[a + 3];
        wb *= data[b + 3];
        wc *= data[c + 3];
        sum = alpha;
      }

      const out = l * outLine + i * step;
      for (let k = 0; k < 3; k++) {
        data[out + k] =
          (wa * data[a + k] + wb * data[b + k] + wc * data[c + k]) / sum | 0;
      }
      data[out + 3] = alpha / total | 0;
    }
  }
}

/**
 * The size glShrinkImage makes of a width by height image: each axis halved
 * until it is no longer than glScaledTextureSize's.
 */
export function glShrunkSize(
  width: number,
  height: number,
  mip: number,
  maxSize: number,
): { width: number; height: number } {
  const target = glScaledTextureSize(width, height, mip, maxSize);
  while (width > target.width) width >>= 1;
  while (height > target.height) height >>= 1;
  return { width, height };
}

/**
 * An external image shrunk to gl_picmip and gl_max_size, or the image itself
 * when they ask for nothing. Each axis is halved until it is no longer than
 * glScaledTextureSize's, so the result tiles and lines up as the image did.
 * It reuses the image's pixels, then copies the result out, so that the
 * full-size buffer can be freed. cutout marks an alpha-tested image.
 *
 * Deliberate deviation: an 8-bit texture is point-sampled instead (id's
 * GL_ResampleTexture), as its palette indices can't be averaged.
 * @see QuakeSpasm Quake/gl_texmgr.c TexMgr_LoadImage32
 */
export function glShrinkImage(
  image: DecodedImage,
  cutout: boolean,
  mip: number,
  maxSize: number,
): DecodedImage {
  const target = glShrunkSize(image.width, image.height, mip, maxSize);
  let { width, height } = image;
  if (width === target.width && height === target.height) return image;

  const { data } = image;
  while (width > target.width) {
    const half = width >> 1;
    glHalveAxis(data, width, 4, height, width * 4, half * 4, cutout);
    width = half;
  }
  while (height > target.height) {
    glHalveAxis(data, height, width * 4, width, 4, 4, cutout);
    height >>= 1;
  }

  const small = data.slice(0, width * height * 4);
  if (cutout) texmgrAlphaEdgeFix(small, width, height);
  return { data: small, width, height };
}

// gl_cull
//
// R_SetupGL (gl_rmain.c) enables GL_CULL_FACE only while gl_cull is set. Three.js
// culls per material, so materials that are culled by default register here and
// flip between FrontSide and DoubleSide when the cvar changes. Materials that are
// intrinsically DoubleSide (sky, particles) never register.

// Weak references: alias material caches live on model headers that can be
// dropped without disposing their materials, so the registry must not keep
// them alive.
const _cullMaterials = new Set<WeakRef<THREE.Material>>();
const _cullMaterialRefs = new WeakMap<
  THREE.Material,
  WeakRef<THREE.Material>
>();
let _cullValue = 1;
// Materials replaced without dispose() leave dead refs behind; sweep them
// whenever the set doubles, so it stays proportional to live materials.
let _cullPruneAt = 256;

function _pruneCullMaterials(): void {
  for (const ref of _cullMaterials) {
    if (ref.deref() === undefined) _cullMaterials.delete(ref);
  }

  _cullPruneAt = Math.max(256, _cullMaterials.size * 2);
}

function _onCullMaterialDispose(event: { target: THREE.Material }): void {
  const ref = _cullMaterialRefs.get(event.target);
  if (ref !== undefined) _cullMaterials.delete(ref);
  _cullMaterialRefs.delete(event.target);
  event.target.removeEventListener("dispose", _onCullMaterialDispose);
}

function glCullSide(): THREE.Side {
  return gl_cull.value !== 0 ? THREE.FrontSide : THREE.DoubleSide;
}

export function glRegisterCullMaterial<M extends THREE.Material | null>(
  material: M,
): M {
  if (material == null || _cullMaterialRefs.has(material)) return material;
  material.side = glCullSide();
  const ref = new WeakRef(material);
  _cullMaterialRefs.set(material, ref);
  _cullMaterials.add(ref);
  material.addEventListener("dispose", _onCullMaterialDispose);
  if (_cullMaterials.size >= _cullPruneAt) _pruneCullMaterials();
  return material;
}

// Called once per frame from rSetupGL; only walks the set when gl_cull changes.
export function glUpdateCull(): void {
  if (gl_cull.value === _cullValue) return;
  _cullValue = gl_cull.value;

  const side = glCullSide();
  for (const ref of _cullMaterials) {
    const material = ref.deref();
    if (material === undefined) {
      _cullMaterials.delete(ref);
      continue;
    }

    material.side = side;
    material.needsUpdate = true;
  }
}

export function glUnregisterTexture(texture: THREE.Texture | null): void {
  if (texture == null) return;
  const index = _allGameTextures.indexOf(texture);
  if (index !== -1) _allGameTextures.splice(index, 1);
}

function nearestBothWays(texture: THREE.Texture): boolean {
  return texture.minFilter === THREE.NearestFilter &&
    texture.magFilter === THREE.NearestFilter;
}

/**
 * The loop at the end of gl_draw.c Draw_TextureMode_f: "change all the existing
 * mipmap texture objects". As in C, textures without mipmaps keep the filter
 * they were loaded with.
 *
 * On WebGPU, three compiles a texture that is nearest both ways into the shader
 * as a textureLoad of level 0, with no sampler (WGSLNodeBuilder.isUnfilterable),
 * and doesn't rebuild the shader when only the filter changes. So a switch into
 * or out of GL_NEAREST rebuilds them all, once.
 */
export function glUpdateTextureFiltering(): void {
  let rebuild = false;
  for (const texture of _allGameTextures) {
    if (texture != null && texture.generateMipmaps === true) {
      const nearest = nearestBothWays(texture);
      glSetTextureFilter(texture, true);
      texture.needsUpdate = true;
      if (nearestBothWays(texture) !== nearest) rebuild = true;
    }
  }

  const renderer = vidState.renderer;
  if (
    rebuild && renderer !== null &&
    renderer.backend?.isWebGPUBackend === true &&
    renderer.contextNode !== undefined
  ) {
    renderer.contextNode.needsUpdate = true;
  }
}

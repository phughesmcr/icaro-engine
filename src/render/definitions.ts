// Origin: WinQuake/glquake.h; WinQuake/gl_rmain.c; QuakeSpasm Quake/gl_rmain.c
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
} from "./frontend/texture_filter.ts";
import type { CvarDesc } from "../platform/vid_state.ts";
import type { Entity } from "../sim/entity_types.ts";
import type {
  AliasHdr,
  GLPoly,
  MSurface,
  Texture,
} from "../sim/model/types.ts";
import type { GpuTexture } from "../platform/ports/render_port.ts";
import type { AliasMaterial } from "./materials.ts";
import type { AliasPoseTemplate, MD5Model } from "./model/md5_mesh.ts";
import type { SkelTemplate } from "./skeleton_draw.ts";
import type { Node } from "three/webgpu";

// RENDERER-SIDE SHAPES
//
// Fields the renderer hangs on core and three.js objects. Core declares empty
// slots for them (render_port.ts GpuTextureSlots and EntitySlots: the port
// can't name three.js) and this module fills the slots, so GpuTexture and
// Entity read as the renderer's types wherever this module is in the
// program, and nothing in core imports three or src/render/. Every field is
// optional: a plain Entity or Texture assigns to them.
declare module "../platform/ports/render_port.ts" {
  /**
   * The three.js texture behind core's GpuTexture handle (model_upload.ts,
   * player_skin.ts). _cutout marks a fence texture world_meshes.ts
   * alpha-tests.
   * (_fullbright, its fullbright layer, is on GpuTexture itself.)
   */
  interface GpuTextureSlots extends THREE.Texture {
    _cutout?: boolean;
  }

  /**
   * The per-entity meshes, geometry and materials the renderer caches on an
   * Entity (mesh.ts, scene_passes.ts, brush_draw.ts, entity_alpha.ts).
   * _clearEntityMeshCache (scene_passes.ts) resets them.
   */
  interface EntitySlots {
    // mesh.ts rDrawAliasModel
    _aliasMesh?:
      | QuakeObject3D<THREE.Mesh<THREE.BufferGeometry, AliasMaterial>>
      | null;
    _aliasGeo?: THREE.BufferGeometry | null;
    _aliasColorArray?: Float32Array | null;
    _aliasPaliashdr?: AliasHdr | null;
    _aliasPosenum?: number;
    _aliasPose1?: number;
    _aliasLerpMaterial?: AliasMaterial | null;
    _playerMaterial?: AliasMaterial | null;
    _playerSkinTexture?: GpuTexture | null;
    // mesh.ts glDrawAliasShadow
    _aliasShadowMesh?: QuakeObject3D<THREE.Mesh> | null;
    _aliasShadowGeo?: THREE.BufferGeometry | null;
    _aliasShadowPosArray?: Float32Array | null;
    _aliasShadowVertCount?: number;
    // scene_passes.ts rDrawViewModel: base material to its depth-hacked clone
    _viewmodelMaterials?: Map<AliasMaterial, AliasMaterial> | null;
    // scene_passes.ts rDrawSpriteModel
    _spriteMesh?: QuakeObject3D<THREE.Mesh> | null;
    // brush_draw.ts rDrawBrushModel
    _brushGroup?: QuakeObject3D<THREE.Group> | null;
    _brushGroupFrame?: number;
    _brushAnimSurfaces?: BrushAnimSurface[] | null;
    _brushLiquids?: BrushLiquid[] | null;
    _brushSky?: BrushSky | null;
    // entity_alpha.ts
    _entalphaApplied?: boolean;
  }
}

/**
 * A texture the uploader built: core's GpuTexture, which is a three.js texture
 * once this module is in the program (GpuTextureSlots above).
 */
export type QuakeTexture = GpuTexture;

/**
 * Mints core's GpuTexture handle (a brand with no runtime form) from a
 * texture built here, at an upload site.
 */
export function asQuakeTexture(texture: THREE.Texture): QuakeTexture {
  return texture as QuakeTexture;
}

/**
 * An alias header as the renderer sees it: md5 is the MD5 replacement mesh
 * md5_mesh.ts hangs on an .md5mesh header, and the rest are the caches mesh.ts
 * and md5_mesh.ts hang on a header (the culling sphere, the pose templates, the
 * shared index and uvs, the materials per skin).
 */
export type RenderAliasHeader = AliasHdr & {
  md5?: MD5Model | null;
  posevertsCount?: number;
  _cullCenter?: number[];
  _cullRadius?: number;
  _geoCache?: Map<number, AliasPoseTemplate> | null;
  _indexAttr?: THREE.BufferAttribute | null;
  _uvAttr?: THREE.BufferAttribute | null;
  /** The bind-pose mesh and bone texture a skeletal model is skinned from */
  _skelTemplate?: SkelTemplate | null;
  _materialCache?:
    | Map<GpuTexture | null, (AliasMaterial | null)[]>
    | null;
};

/**
 * A scene with three's WebGPU fog node (Renderer reads scene.fogNode; the
 * Scene typings don't declare it). scene_passes.ts rSetupFog sets it.
 */
export type FogScene = THREE.Scene & { fogNode?: Node | null };

/** A three.js object the renderer draws for an entity; _quakeOwner is it. */
export type QuakeObject3D<T extends THREE.Object3D = THREE.Object3D> = T & {
  _quakeOwner?: RenderEntity | null;
};

/** brush_draw.ts rDrawBrushModel: a child mesh of a brush group whose texture animates. */
export interface BrushAnimSurface {
  childIdx: number;
  baseTex: Texture;
  lmTex: THREE.Texture | null;
}

/** water.ts rBuildBrushLiquids: a liquid mesh of a brush group. */
export interface BrushLiquid {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  /** The lightmap block of a lit liquid, else -1. */
  lmNum: number;
  surfaces: MSurface[];
}

/** A cached sky geometry (sky_chain.ts emitSkyPolysQuake). */
interface SkyGeometryCache {
  geometry: THREE.BufferGeometry;
  vertexCount: number;
}

/**
 * What sky_chain.ts rDrawSkyChain reads of a sky surface, and what it caches
 * on it: a world MSurface, or a brush entity's face moved into world space.
 */
export interface SkySurface {
  polys: GLPoly | null;
  texturechain: SkySurface | null;
  _skyGeoCache?: SkyGeometryCache | null;
  _skyGeoCache2?: SkyGeometryCache | null;
  _skyMesh?: THREE.Mesh | null;
  _skyMesh2?: THREE.Mesh | null;
}

/** brush_draw.ts rDrawBrushSky: a brush entity's sky faces. */
export interface BrushSky {
  /** The model's surfaces and first surface the faces were taken from. */
  surfaces: MSurface[];
  first: number;
  faces: { source: MSurface; world: SkySurface }[];
  /** The origin, quaternion and scale the world polys were last moved by. */
  pose: Float64Array;
}

/** Entity, with the renderer's cached fields (EntitySlots above). */
export type RenderEntity = Entity;

// GL DEFINITIONS AND STATE

/** glquake.h */
export const BACKFACE_EPSILON = 0.01;

// RENDER STATE VARIABLES

// glquake.h's render state is r_state (render_state.ts), apart from what lives
// with the code that writes it, mostly scene_passes.ts and refdef.ts (rRefdef,
// rOrigin, vpn, vright, vup).

/** @see WinQuake/gl_rmain.c d_lightstylevalue */
export const dLightStyleValue = new Int32Array(256);

// CVARS (placeholder objects matching Cvar structure)

export const r_norefresh: CvarDesc = {
  name: "r_norefresh",
  string: "0",
  value: 0,
};
export const r_drawentities: CvarDesc = {
  name: "r_drawentities",
  string: "1",
  value: 1,
};
export const r_drawworld: CvarDesc = {
  name: "r_drawworld",
  string: "1",
  value: 1,
};
export const r_drawviewmodel: CvarDesc = {
  name: "r_drawviewmodel",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
export const r_speeds: CvarDesc = { name: "r_speeds", string: "0", value: 0 };
/**
 * r_pos 1 prints the view's position and angles every frame, instead of
 * r_speeds' line (QuakeSpasm and Ironwail gl_rmain.c).
 * @see Ironwail Quake/gl_rmain.c r_pos
 */
export const r_pos: CvarDesc = { name: "r_pos", string: "0", value: 0 };
export const r_fullbright: CvarDesc = {
  name: "r_fullbright",
  string: "0",
  value: 0,
};
export const r_lightmap: CvarDesc = {
  name: "r_lightmap",
  string: "0",
  value: 0,
};
/**
 * FitzQuake's overbright lighting (QuakeSpasm gl_rmain.c, registered in
 * gl_rmisc.c R_Init). gl_overbright stores lightmaps at half scale, so light
 * above GLQuake's 128-sample clamp survives, and doubles them in the world
 * shader (lightmap.ts). gl_overbright_models doubles alias model light
 * (scene_passes.ts rSetupAliasLighting, mesh.ts). Both default to 1 and are
 * archived, as in QuakeSpasm; 0 gives GLQuake's lighting. Ironwail keeps only
 * gl_overbright_models and always overbrights the world.
 */
export const gl_overbright: CvarDesc = {
  name: "gl_overbright",
  string: "1",
  value: 1,
  archive: true,
};
export const gl_overbright_models: CvarDesc = {
  name: "gl_overbright_models",
  string: "1",
  value: 1,
  archive: true,
};
/**
 * 0 lights the palette's fullbright colours (224 up) like any other, drops
 * external glow images and turns off the flames' full light. 1 by default and
 * archived, as in QuakeSpasm and Ironwail.
 *
 * @see QuakeSpasm Quake/gl_rmain.c gl_fullbrights
 */
export const gl_fullbrights: CvarDesc = {
  name: "gl_fullbrights",
  string: "1",
  value: 1,
  archive: true,
};
export const r_shadows: CvarDesc = {
  name: "r_shadows",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const r_mirroralpha: CvarDesc = {
  name: "r_mirroralpha",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
export const r_wateralpha: CvarDesc = {
  name: "r_wateralpha",
  string: "1",
  value: 1,
  archive: true,
  flags: URL_SAFE,
};
export const r_dynamic: CvarDesc = {
  name: "r_dynamic",
  string: "1",
  value: 1,
  archive: true, // QuakeSpasm gl_rmain.c (CVAR_ARCHIVE)
  flags: URL_SAFE,
};
export const r_novis: CvarDesc = {
  name: "r_novis",
  string: "0",
  value: 0,
  archive: true,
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
export const gl_texsort: CvarDesc = {
  name: "gl_texsort",
  string: "1",
  value: 1,
};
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
export const gl_keeptjunctions: CvarDesc = {
  name: "gl_keeptjunctions",
  string: "0",
  value: 0,
};
export const gl_reporttjunctions: CvarDesc = {
  name: "gl_reporttjunctions",
  string: "0",
  value: 0,
};
/**
 * Light entities from the map's BSPX light grid, when it has one.
 * @see Quakespasm-Spiked Quake/gl_model.c mod_lightgrid
 */
export const mod_lightgrid: CvarDesc = {
  name: "mod_lightgrid",
  string: "1",
  value: 1,
};

/**
 * 0 (the default, as in QuakeSpasm; Ironwail has no such cvar) adds dynamic
 * lights to the lightmaps. 1 draws GLQuake's additive coronas instead
 * (dynamic_light.ts rRenderDlights) and leaves the world unlit, as GLQuake, whose
 * default is 1, does. Archived as in QuakeSpasm.
 */
export const gl_flashblend: CvarDesc = {
  name: "gl_flashblend",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
export const gl_nocolors: CvarDesc = {
  name: "gl_nocolors",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const gl_doubleeyes: CvarDesc = {
  name: "gl_doubleeys",
  string: "1",
  value: 1,
  flags: URL_SAFE,
};
/**
 * gl_max_size defaults to 0 (no cap) as in QuakeSpasm and Ironwail, not id's
 * 1024, which downsizes larger textures. Deliberate deviation from
 * WinQuake/gl_draw.c.
 * @see QuakeSpasm Quake/gl_texmgr.c gl_max_size
 */
export const gl_max_size: CvarDesc = {
  name: "gl_max_size",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const gl_picmip: CvarDesc = {
  name: "gl_picmip",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const gl_playermip: CvarDesc = {
  name: "gl_playermip",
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
export const gl_subdivide_size: CvarDesc = {
  name: "gl_subdivide_size",
  string: "128",
  value: 128,
  archive: true,
};

// gl_draw.c gl_filter_min / gl_filter_max live in the three-free
// texture_filter.ts (docs/design/engine-interfaces.md 3.1, 2D).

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
): { width: number; height: number } {
  // JS shifts wrap at 32; past 30 every size floors to 1 anyway.
  const shift = Math.min(30, Math.max(0, mip | 0));
  let scaledWidth = width >> shift;
  let scaledHeight = height >> shift;

  // 0 sets no cap (QuakeSpasm and Ironwail gl_texmgr.c)
  if (gl_max_size.value > 0) {
    if (scaledWidth > gl_max_size.value) scaledWidth = gl_max_size.value | 0;
    if (scaledHeight > gl_max_size.value) scaledHeight = gl_max_size.value | 0;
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

/**
 * The loop at the end of gl_draw.c Draw_TextureMode_f: "change all the existing
 * mipmap texture objects". As in C, textures without mipmaps keep the filter
 * they were loaded with.
 */
export function glUpdateTextureFiltering(): void {
  for (const texture of _allGameTextures) {
    if (texture != null && texture.generateMipmaps === true) {
      glSetTextureFilter(texture, true);
      texture.needsUpdate = true;
    }
  }
}

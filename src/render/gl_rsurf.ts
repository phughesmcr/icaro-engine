// Ported from: WinQuake/gl_rsurf.c -- surface-related refresh code
// gl_overbright: QuakeSpasm Quake/r_brush.c (R_BuildLightMap,
// R_RebuildAllLightmaps) and r_world.c (the world shader's doubling), which
// Ironwail Quake/gl_shaders.h keeps on always.

import * as THREE from "three";
import { GL_RegisterCullMaterial } from "./glquake.ts";
import { Sys_Error } from "../platform/sys.ts";
import { Sky_GetSkyBox } from "./gl_sky.ts";
import {
  WORLD_ARRAY_MAX_LAYERS,
  WorldArrays_Add,
  WorldArrays_Animate,
  WorldArrays_Build,
  WorldArrays_Reset,
  type WorldTextureRef,
} from "./gl_world_arrays.ts";
import { R_MergeBatchDraws } from "./gl_world_batch.ts";
import {
  GL_CreateSkyBoxMaterial,
  GL_CreateSkyMaterial,
  GL_CreateTurbMaterial,
  GL_CreateWorldArrayMaterial,
  GL_CreateWorldMaterial,
  GL_SetAlphaSkySpeed,
  GL_SetLightmapOnly,
  GL_SetLightmapScale,
  GL_SetSkyBoxCubemap,
  GL_SetSkyOrigin,
  GL_SetSolidSkySpeed,
  GL_SetTurbTime,
  GL_SetWaterWarpTime,
  GL_UpdateWorldMaterialTextures,
} from "./gl_materials.ts";

/**
 * R_WarpTime: the clock for water turbulence and the sky scroll. id uses
 * realtime, so both keep moving while the game is paused. Deliberate deviation
 * (QuakeSpasm/Ironwail): use cl.time, which stops with the game. The underwater
 * vertex warp stays on realtime as in id; QuakeSpasm and Ironwail don't
 * have it.
 */
function R_WarpTime(): number {
  return r_bound.r_frame !== null ? r_bound.r_frame.time : 0;
}

/**
 * The frame clock the per-surface readers share: [0] cl.time, [1] realtime.
 * The RenderFrame clock getters return doubles, so every read allocated a heap
 * number (about 15 KB a frame on lqdm4); R_DrawWorld, R_DrawBrushModel and
 * R_DrawWaterSurfaces read it once each through R_ReadFrameClock, and
 * R_TextureAnimationFrame and R_DrawTurbSurface read this scratch. A typed
 * array element read does not allocate; a module `let` double would.
 */
const r_clock = new Float64Array(2);

/** Reads the frame clock into r_clock: once per frame entry, never per surface. */
export function R_ReadFrameClock(): void {
  const frame = r_bound.r_frame;
  if (frame !== null) {
    r_clock[0] = frame.time;
    r_clock[1] = frame.realtime;
  } else {
    r_clock[0] = 0;
    r_clock[1] = 0;
  }
}

export function R_WaterWarpTime(time: number): number {
  const period = Math.PI * 2;
  const t = time % period;
  return t < 0 ? t + period : t;
}

/**
 * r_litwater (QuakeSpasm/Ironwail gl_rmain.c, registered in gl_rmisc.ts): when
 * the map has lit water (model_t haslitwater), its lightmapped liquid faces
 * are drawn with their lightmaps, as Ironwail's WORLDSHADER_WATER does: the
 * texture coordinates warp, the lightmap's don't. With 0, or on a map whose
 * liquids are all TEX_SPECIAL, they are drawn fullbright as before.
 */
export const r_litwater = { name: "r_litwater", string: "1", value: 1 };

/**
 * A liquid face with a lightmap: SURF_DRAWTURB without SURF_DRAWTILED
 * (mod_brush.ts Mod_LoadFaces, from QuakeSpasm/Ironwail)
 */
export function R_IsLitTurb(s: msurface_t): boolean {
  return (s.flags & (SURF_DRAWTURB | SURF_DRAWTILED)) === SURF_DRAWTURB;
}

/** QuakeSpasm/Ironwail R_DrawBrushModels_Water's choice of program */
function R_LitWaterActive(): boolean {
  const cl = r_bound.r_world;
  return cl !== null && cl.worldmodel != null &&
    cl.worldmodel.haslitwater === true && r_litwater.value !== 0;
}

let skyBoxMaterial: SkyBoxNodeMaterial | null = null;

function R_SkyBoxMaterial(cubemap: THREE.CubeTexture): SkyBoxNodeMaterial {
  if (skyBoxMaterial === null) {
    skyBoxMaterial = GL_CreateSkyBoxMaterial(cubemap);
  } else {
    GL_SetSkyBoxCubemap(skyBoxMaterial, cubemap);
  }

  return skyBoxMaterial;
}

/**
 * Fence ('{') textures: Ironwail's world shader (WORLDSHADER_ALPHATEST)
 * discards a texel whose alpha is below 0.666 (QuakeSpasm: glAlphaFunc
 * GL_GREATER 0.666 with GL_ALPHA_TEST on for SURF_DRAWFENCE). They stay in the
 * opaque pass with depth writes, as Ironwail's BP_ALPHATEST does.
 */
export const FENCE_ALPHATEST = 0.666;

/**
 * The alphaTest for a world or brush material drawn with diffuse: gl_model.ts
 * GL_LoadTexture sets _cutout on a fence texture that has transparent texels.
 */
export function R_SurfaceAlphaTest(diffuse: QuakeTexture | null): number {
  return diffuse != null && diffuse._cutout === true ? FENCE_ALPHATEST : 0;
}

function createQuakeLightmapMaterial(
  diffuseMap: QuakeTexture | null,
  lightmapTex: THREE.Texture | null,
  underwater = false,
): WorldNodeMaterial {
  const material = GL_CreateWorldMaterial({
    diffuseMap,
    lightmapTex,
    fullbrightMap: diffuseMap != null && diffuseMap._fullbright != null ?
      diffuseMap._fullbright :
      null,
    underwater,
    alphaTest: R_SurfaceAlphaTest(diffuseMap),
  });
  return GL_RegisterCullMaterial(material);
}
import {
  ENTALPHA_DECODE,
  ENTALPHA_DEFAULT,
  ENTSCALE_DECODE,
  MAX_DLIGHTS,
  MAX_MODELS,
  MAX_VISEDICTS,
} from "../core/engine_defs.ts";
import { R_StoreEfrags } from "../core/gl_refrag.ts";
import { R_MarkLights } from "./gl_rlight.ts";
import { r_origin, r_refdef } from "../core/render.ts";
// gl_rmain.c globals from their owners, not gl_rmain.ts, which imports this
// module: the cvars and glquake.h constants from glquake.ts, frustum culling
// and modelorg from gl_frustum.ts
import {
  BACKFACE_EPSILON,
  d_lightstylevalue,
  gl_flashblend,
  gl_keeptjunctions,
  gl_texsort,
  MAXLIGHTMAPS,
  r_dynamic,
  r_fullbright,
  r_lightmap,
  r_mirroralpha,
  r_novis,
  r_wateralpha,
  VERTEXSIZE,
} from "./glquake.ts";
import { modelorg, R_CullBox } from "./gl_frustum.ts";
import { PLANE_X, PLANE_Y, PLANE_Z } from "../core/bspfile.ts";
import {
  glpoly_t,
  SURF_DRAWSKY,
  SURF_DRAWTILED,
  SURF_DRAWTURB,
  SURF_PLANEBACK,
  SURF_UNDERWATER,
} from "../core/mod_types.ts";
import {
  DotProduct,
  VectorCopy,
  VectorMA,
  VectorNormalize,
} from "../core/mathlib.ts";
import {
  Mod_LeafPVS,
  r_lavaalpha,
  r_slimealpha,
  r_telealpha,
  SURF_DRAWLAVA,
  SURF_DRAWSLIME,
  SURF_DRAWTELE,
  SURF_DRAWWATER,
} from "../core/gl_model.ts";
import { GL_CheckAnisotropy } from "./gl_model_upload.ts";
import { COM_Parse } from "../core/common.ts";
import { gl_overbright } from "./glquake.ts";
import { R_MirrorGate } from "./gl_rmirror.ts";
import {
  isXRActive,
  VID_RegisterContextRestoredHook,
  vid_state,
} from "../platform/vid_state.ts";
import { r_state } from "./r_state.ts";
import { r_bound } from "../core/r_bind.ts";
import { model_state } from "../core/model_state.ts";
import { parse_state } from "../core/parse_state.ts";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import type {
  mleaf_t,
  mnode_t,
  model_t,
  msurface_t,
  mvertex_t,
  texture_t,
} from "../core/mod_types.ts";
import type { Vec3Read } from "../core/mathlib.ts";
import type {
  RendererBackendLike,
  RendererLike,
} from "../platform/vid_state.ts";
import type { SkyBoxNodeMaterial, WorldNodeMaterial } from "./gl_materials.ts";
import type {
  BrushAnimSurface,
  BrushLiquid,
  BrushSky,
  QuakeObject3D,
  QuakeTexture,
  RenderEntity,
  SkySurface,
} from "./glquake.ts";

/** A cached water or sky geometry (EmitWaterPolysQuake, EmitSkyPolysQuake). */
interface TurbGeometryCache {
  geometry: THREE.BufferGeometry;
  vertexCount: number;
}

/**
 * A surface with what this file caches on it: the water and sky geometry
 * built once, and the meshes that draw it. Every field is optional, so an
 * msurface_t assigns to it.
 */
type RenderSurface = msurface_t & {
  _waterGeoCache?: TurbGeometryCache | null;
  _skyGeoCache?: TurbGeometryCache | null;
  _skyGeoCache2?: TurbGeometryCache | null;
  _waterMesh?: THREE.Mesh | null;
  /** Drawn by a world water batch (R_BuildWaterBatches), not by a Mesh of its own. */
  _waterBatched?: boolean;
  _skyMesh?: THREE.Mesh | null;
  _skyMesh2?: THREE.Mesh | null;
};

/** A world texture with the batch key R_CollectWorldBatchGroups gives it. */
type BatchTexture = texture_t & { _buildId?: number };

/** A world mirror surface (R_BuildWorldMeshes), drawn by gl_rmirror.ts. */
export interface MirrorItem {
  surf: msurface_t;
  geom: THREE.BufferGeometry;
  texture: QuakeTexture | null;
  batch: THREE.BatchedMesh;
  instanceId: number;
}

/** A world batch instance and the leaves whose visibility shows it. */
export interface WorldInstanceVis {
  batch: THREE.BatchedMesh;
  batchIndex: number;
  instanceId: number;
  leaves: mleaf_t[];
}

/** One surface of a world water batch group (R_CollectWaterBatchGroups). */
export interface WaterSurfaceData {
  leaves: mleaf_t[];
  surf: msurface_t;
  /** as WorldSurfaceData.order */
  order: number;
}

/**
 * The world's liquid surfaces sharing a texture and, for a lit group, a
 * lightmap block (lmNum; -1 for an unlit group).
 */
export interface WaterBatchGroup {
  texture: texture_t;
  lmNum: number;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WaterSurfaceData[];
}

/** One world water batch: its mesh and what R_UpdateWaterBatches picks from. */
interface WaterBatch {
  mesh: THREE.BatchedMesh;
  texture: texture_t;
  /** the lightmap block of a lit group, -1 for an unlit one */
  lmNum: number;
  /** a surface of the group: its flags pick the liquid's alpha cvar */
  surf: msurface_t;
}

/** One surface of a world batch group (R_CollectWorldBatchGroups). */
export interface WorldSurfaceData {
  leaves: mleaf_t[];
  surf: msurface_t;
  /**
   * Where the surface sorts in a batch: its first leaf, then its index in the
   * model. Surfaces of one leaf, which the PVS shows together, sit together.
   */
  order: number;
  mirrorGeom: THREE.BufferGeometry | null | undefined;
}

/** The world surfaces sharing a texture, lightmap block and underwater flag. */
export interface WorldBatchGroup {
  texture: BatchTexture;
  lmNum: number;
  underwater: boolean;
  totalVerts: number;
  totalGeoms: number;
  surfaceData: WorldSurfaceData[];
}

/** Surfaces of a brush model that R_DrawBrushModel merges into one mesh. */
interface BrushSurfaceGroup {
  polys: (glpoly_t | null)[];
  normals: (Vec3Read | null)[];
  baseTex: texture_t;
  lmTex: THREE.DataTexture;
}

/**
 * The maps R_UpdateAnimatedMaterial swaps on a material that is not a world
 * material.
 */
type AnimatedMaterial = THREE.Material & {
  map?: THREE.Texture | null;
  emissive?: THREE.Color;
  emissiveMap?: THREE.Texture | null;
};

/** three's WebGLBackend, whose copyTextureToTexture R_UploadLightmapRect calls. */
interface WebGLLightmapBackend extends RendererBackendLike {
  copyTextureToTexture(
    srcTexture: THREE.Texture,
    dstTexture: THREE.Texture,
    srcRegion: { min: { x: number; y: number }; max: { x: number; y: number } },
    dstPosition: { x: number; y: number; z: number },
  ): void;
}

// Constants

export const BLOCK_WIDTH = 128;
export const BLOCK_HEIGHT = 128;
// Deliberate deviation, from QuakeSpasm r_brush.c: GLQuake had a fixed 64
// blocks and Sys_Error'd "AllocBlock: full" past them, which maps with many
// large surfaces hit now that extents go to 2000 (gl_model.ts). AllocBlock
// adds blocks on demand up to MAX_SANITY_LIGHTMAPS. MAX_LIGHTMAPS is only how
// many blocks are allocated at start-up, so id-sized maps allocate none.
export const MAX_LIGHTMAPS = 64;
const MAX_SANITY_LIGHTMAPS = 1 << 20;

const GL_LUMINANCE = 0x1909;
const GL_RGBA = 0x1908;

// Module-level state (skytexturenum, mirrortexturenum, lightmap_count and
// gl_lightmap_format are in r_state.ts)

// 1 (GL_LUMINANCE), or 4 (GL_RGBA) when a model has .lit coloured lighting
let lightmap_bytes = 1;

/**
 * gl_overbright as the lightmaps were last built: QuakeSpasm's R_BuildLightMap
 * reads the cvar, but here GL_BuildLightmaps and R_CheckLightmapCvars latch it,
 * so a block never mixes the two scales with the shader's _lightmapScale.
 */
let lightmap_overbright = false;

/**
 * The blocklights fill for r_fullbright or a world with no light data: id's
 * 255 * 256, or 128 * 256 with gl_overbright so the shader's doubling shows
 * the texture at x1 (to 1/255), as QuakeSpasm's texture-only
 * r_fullbright_cheatsafe path does (gl_rmain.c R_SetupView).
 */
export function R_FullLight(overbright: boolean): number {
  return overbright === true ? 128 * 256 : 255 * 256;
}

/**
 * R_BuildLightMap's "bound, invert, and shift" for one channel: blocklights
 * holds 8.8 light, a sample times its style (256 is normal). GLQuake shifts by
 * 7, so sample 128 is full light and brighter samples clamp. QuakeSpasm's
 * gl_overbright shifts by 8 and the shader doubles it, which keeps samples up
 * to 255. Returns the stored byte, 255 - light.
 */
export function R_LightmapByte(t: number, overbright: boolean): number {
  t >>= overbright === true ? 8 : 7;
  if (t > 255) t = 255;
  return 255 - t;
}

// Deliberate deviation: GLQuake's 18*18 only fits 256-unit extents (WinQuake's
// limit), not GLQuake's own 512, and writes past it were dropped. Size it for
// one whole lightmap block as QuakeSpasm does: 2000-unit extents (gl_model.ts
// MAX_SURFACE_EXTENTS) give at most 126x126 luxels. GL_BuildLightmaps makes
// it three times bigger (r, g, b a luxel) the first time a map has a .lit.
let blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT);

// Cached buffers for R_AddDynamicLights (Golden Rule #4)
const _dlight_impact = new Float32Array(3);
const _dlight_local = new Float32Array(2);

// Cached buffers for BuildSurfaceDisplayList colinear elimination (Golden Rule #4)
const _colinear_v1 = new Float32Array(3);
const _colinear_v2 = new Float32Array(3);

// Flag to track if PVS changed and visibility needs update
let _visibilityNeedsUpdate = true;

// glRect_t equivalent
class glRect_t {
  declare l: number;
  declare t: number;
  declare w: number;
  declare h: number;
  constructor() {
    this.l = 0;
    this.t = 0;
    this.w = 0;
    this.h = 0;
  }
}

// Per-block state, indexed by lightmap block number. Each array holds at
// least lightmap_count blocks; GL_GrowLightmaps adds more (QuakeSpasm's
// realloc of lightmaps[] in AllocBlock).
const lightmap_polys: (glpoly_t | null)[] = [];
const lightmap_modified: boolean[] = [];
const lightmap_rectchange: glRect_t[] = [];

// the lightmap texture data needs to be kept in main memory
// so texsubimage can update properly. One array per block, as QuakeSpasm's
// lightmaps[i].data, so adding a block never moves the others.
const lightmaps: Uint8Array[] = [];

// QuakeSpasm: AllocBlock only fills the newest block, so one column-height
// array is enough (allocated[column] = height used so far).
const allocated = new Int32Array(BLOCK_WIDTH);
let last_lightmap_allocated = 0;

/**
 * Makes sure the per-block arrays hold at least count blocks. Runs at start-up
 * for MAX_LIGHTMAPS blocks and again from AllocBlock at map load if a map
 * needs more, never per frame.
 */
function GL_GrowLightmaps(count: number): void {
  while (lightmaps.length < count) {
    lightmap_polys.push(null);
    lightmap_modified.push(false);
    lightmap_rectchange.push(new glRect_t());
    lightmaps.push(new Uint8Array(4 * BLOCK_WIDTH * BLOCK_HEIGHT));
  }
}

GL_GrowLightmaps(MAX_LIGHTMAPS);

// For gl_texsort 0
let skychain: msurface_t | null = null;
let waterchain: msurface_t | null = null;

// The turbsin table (gl_warp.c) is computed in R_PatchTurbVertexShader.

export const gl_solid_format = 3;
export const gl_alpha_format = 4;

export const gl_mtexable = false;

// external references
let r_pcurrentvertbase: mvertex_t[] | null = null;
let currentmodel: model_t | null = null;
let nColinElim = 0;

// Three.js geometry cache for BSP surfaces
let worldGroup: THREE.Group | null = null; // world BSP

/**
 * Marks an object whose local transform is the identity for good (the world
 * group, its batches and its water and sky meshes; a brush entity's child
 * meshes, which only follow their group). three.js then skips updateMatrix
 * for it each frame (1000+ objects on lq_e1m1). matrixWorld still follows the
 * parent through the scene's force flag, so XR's scene.scale keeps working.
 * Never use it on an object that is posed (brush entity groups, the camera).
 */
function R_SetStatic<T extends THREE.Object3D>(object: T): T {
  object.matrixAutoUpdate = false;
  return object;
}

// PVS visibility using BatchedMesh for efficient rendering
// instanceVisInfo: Array<{batch: BatchedMesh, instanceId: number, leaves: leaf[]}>
// Each instance tracks all leaves that contain its surface - visible if ANY leaf is visible
const instanceVisInfo: WorldInstanceVis[] = [];

// Mirror surfaces of the world: surf -> { surf, geom, texture, batch, instanceId }.
// Rebuilt with the world meshes. mirrorItems is the visible subset on the
// mirror plane, filled by R_MirrorChain each frame.
const worldMirrors = new Map<msurface_t, MirrorItem>();
const mirrorItems: MirrorItem[] = [];

// All BatchedMesh objects for the world (one per texture/lightmap combo)
const worldBatchedMeshes: THREE.BatchedMesh[] = [];

// Visible instances per world batch (indexed like worldBatchedMeshes),
// sized per map by R_BuildWorldMeshes and refilled by R_UpdateWorldVisibility
let _worldBatchVisibleCount = new Uint32Array(0);

// Animated materials within the cached world batches.
const worldAnimatedMeshes: {
  mesh: THREE.BatchedMesh;
  baseTexture: texture_t;
}[] = [];

// Pre-allocated scratch arrays to avoid per-frame allocations
const _cullBoxMaxs = new Float32Array(3); // for R_CullBox in R_RecursiveWorldNode

// Water/sky mesh tracking: Set-based approach to add/remove from scene
// without creating/disposing meshes every frame
let _waterMeshesInScene = new Set<THREE.Mesh>();
const _waterMeshesThisFrame = new Set<THREE.Mesh>();

// Surfaces holding a cached water or sky geometry (EmitWaterPolysQuake,
// EmitSkyPolysQuake). The renderer keeps a geometry's GL buffers until
// dispose(), so GL_BuildLightmaps disposes them all, not just the meshes
// still in the scene at the map change.
const _turbSkySurfaces = new Set<
  SkySurface & { _waterGeoCache?: TurbGeometryCache | null }
>();

// The world's water batches (R_BuildWaterBatches), one BatchedMesh per
// (texture, lit lightmap block). They live in a group of their own, not
// worldGroup's children, which build_bench hashes; each is also in
// worldBatchedMeshes and instanceVisInfo, so the PVS pass shows them.
let waterGroup: THREE.Group | null = null;
const _waterBatches: WaterBatch[] = [];

// Water/sky material caches: texture -> material (avoid per-frame material creation)
const _waterMaterialCache = new Map<number, MeshBasicNodeMaterial>();
// Lit water materials, keyed by texture, lightmap block and opacity bucket
const _litWaterMaterialCache = new Map<number, MeshBasicNodeMaterial>();
// brush entities' liquids (_getBrushWaterMaterial)
const _brushWaterMaterialCache = new Map<number, MeshBasicNodeMaterial>();

// Brush entity rendering support
// currentRenderGroup is the THREE.Group that surface renderers add meshes to.
// Defaults to worldGroup, but temporarily swapped to a brush entity group
// during R_DrawBrushModel (equivalent of glPushMatrix/glPopMatrix).
let currentRenderGroup: THREE.Group | null = null;
const brushEntityGroups: THREE.Group[] = []; // per-frame brush entity groups to dispose next frame

// Material cache for brush entities - keyed by "diffuseId_lightmapId"
// Materials are reused across frames to avoid shader recompilation
const _brushMaterialCache = new Map<string, WorldNodeMaterial>();

// Track all brush entity groups for disposal on map change
const _allBrushEntityGroups = new Set<QuakeObject3D<THREE.Group>>();

// Pre-allocated scratch arrays for R_DrawBrushModel (avoid per-call allocations)
const _brushMins = new Float32Array(3);
const _brushMaxs = new Float32Array(3);
const _brushTemp = new Float32Array(3);
const _brushForward = new Float32Array(3);
const _brushRight = new Float32Array(3);
const _brushUp = new Float32Array(3);
const _brushPlaneNormal = new Float32Array(3);

// Liquid alpha
//
// Deliberate deviation, from QuakeSpasm (gl_rmisc.c, by ericw): lava, slime
// and teleporters can have their own alpha (r_lavaalpha, r_slimealpha,
// r_telealpha; 0 falls back to r_wateralpha), and a map's worldspawn can set
// _wateralpha, _lavaalpha, _slimealpha and _telealpha. GLQuake applies
// r_wateralpha to every liquid, which the defaults keep.
//
// QS reparses the worldspawn in R_NewMap and its cvar callbacks override the
// map's values when a cvar is set. This port's cvars have no callbacks and
// R_NewMap is in gl_rmisc.ts, so the values are parsed lazily after
// GL_BuildLightmaps (which R_NewMap calls) and a cvar is applied once its value
// changes.
//
// Ironwail (gl_rmisc.c R_ParseWorldspawn at 3fa96fe) also keeps a liquid
// opaque at map load, whatever the cvars say, when the map's vis can't see
// through it (contentstransparent, from Mod_CheckWaterVis), so the void behind
// it doesn't show. The worldspawn keys apply whatever the vis: the mapper
// asked for them. Setting a cvar during the map still applies it to every
// liquid (Ironwail's callbacks only warn), until the next map load. QS gates
// neither; GLQuake has neither the keys nor the gate.
let map_wateralpha = 1;
let map_lavaalpha = 0;
let map_slimealpha = 0;
let map_telealpha = 0;
let map_fallbackalpha = 1;
let _liquidAlphaWorld: model_t | null = null; // the worldmodel the map_*alpha values are for
// the cvar values last applied, standing in for QS's cvar callbacks
let _seenWaterAlpha = 1;
let _seenLavaAlpha = 0;
let _seenSlimeAlpha = 0;
let _seenTeleAlpha = 0;

// R_ParseWorldspawn (Ironwail gl_rmisc.c)
function R_ParseWorldspawn(worldmodel: model_t | null): void {
  // Ironwail always has a worldmodel here; without one there is no vis to
  // gate on, so the cvars apply as they are.
  const vised = worldmodel !== null ?
    worldmodel.contentstransparent :
    (SURF_DRAWWATER | SURF_DRAWLAVA | SURF_DRAWSLIME | SURF_DRAWTELE);

  map_fallbackalpha = r_wateralpha.value;
  map_wateralpha = (vised & SURF_DRAWWATER) !== 0 ? r_wateralpha.value : 1;
  map_lavaalpha = (vised & SURF_DRAWLAVA) !== 0 ? r_lavaalpha.value : 1;
  map_telealpha = (vised & SURF_DRAWTELE) !== 0 ? r_telealpha.value : 1;
  map_slimealpha = (vised & SURF_DRAWSLIME) !== 0 ? r_slimealpha.value : 1;

  if (worldmodel === null || worldmodel.entities === null) {
    return;
  }

  let data = COM_Parse(worldmodel.entities);
  if (data === null || parse_state.com_token !== "{") {
    return; // error
  }

  while (true) {
    data = COM_Parse(data);
    if (data === null) {
      return; // error
    }
    // COM_Parse rewrote com_token: drop the "{" narrowing from above
    if ((parse_state.com_token as string) === "}") {
      break; // end of worldspawn
    }
    const key = (parse_state.com_token.charAt(0) === "_" ?
      parse_state.com_token.substring(1) :
      parse_state.com_token)
      .replace(/ +$/, "");
    data = COM_Parse(data);
    if (data === null) {
      return; // error
    }
    let value = parseFloat(parse_state.com_token);
    if (Number.isNaN(value)) {
      value = 0; // atof
    }

    // whatever the vis (see above)
    if (key === "wateralpha") {
      map_wateralpha = value;
    } else if (key === "lavaalpha") {
      map_lavaalpha = value;
    } else if (key === "telealpha") {
      map_telealpha = value;
    } else if (key === "slimealpha") {
      map_slimealpha = value;
    }
  }
}

function R_UpdateLiquidAlpha(): void {
  const worldmodel = r_bound.r_world !== null ?
    r_bound.r_world.worldmodel :
    null;
  if (worldmodel !== _liquidAlphaWorld) {
    _liquidAlphaWorld = worldmodel;
    R_ParseWorldspawn(worldmodel);
    _seenWaterAlpha = r_wateralpha.value;
    _seenLavaAlpha = r_lavaalpha.value;
    _seenSlimeAlpha = r_slimealpha.value;
    _seenTeleAlpha = r_telealpha.value;
  }

  // R_SetWateralpha_f and its siblings
  if (r_wateralpha.value !== _seenWaterAlpha) {
    _seenWaterAlpha = r_wateralpha.value;
    map_wateralpha = _seenWaterAlpha;
    map_fallbackalpha = _seenWaterAlpha;
  }

  if (r_lavaalpha.value !== _seenLavaAlpha) {
    _seenLavaAlpha = r_lavaalpha.value;
    map_lavaalpha = _seenLavaAlpha;
  }

  if (r_slimealpha.value !== _seenSlimeAlpha) {
    _seenSlimeAlpha = r_slimealpha.value;
    map_slimealpha = _seenSlimeAlpha;
  }

  if (r_telealpha.value !== _seenTeleAlpha) {
    _seenTeleAlpha = r_telealpha.value;
    map_telealpha = _seenTeleAlpha;
  }
}

// GL_WaterAlphaForSurface (QS gl_rmisc.c GL_WaterAlphaForTextureType)
export function GL_WaterAlphaForSurface(fa: msurface_t): number {
  R_UpdateLiquidAlpha();
  if (fa.flags & SURF_DRAWLAVA) {
    return map_lavaalpha > 0 ? map_lavaalpha : map_fallbackalpha;
  } else if (fa.flags & SURF_DRAWTELE) {
    return map_telealpha > 0 ? map_telealpha : map_fallbackalpha;
  } else if (fa.flags & SURF_DRAWSLIME) {
    return map_slimealpha > 0 ? map_slimealpha : map_fallbackalpha;
  } else {
    return map_wateralpha;
  }
}

// Whether any liquid is translucent (R_DrawWaterSurfaces' early out)
function R_AnyLiquidTranslucent(): boolean {
  R_UpdateLiquidAlpha();
  return map_wateralpha !== 1 ||
    (map_lavaalpha > 0 ? map_lavaalpha : map_fallbackalpha) !== 1 ||
    (map_telealpha > 0 ? map_telealpha : map_fallbackalpha) !== 1 ||
    (map_slimealpha > 0 ? map_slimealpha : map_fallbackalpha) !== 1;
}

/**
 * Returns a cached material for the world's water/turb surfaces. Keyed by
 * texture object, opacity bucket and side: batched water (batched) is
 * FrontSide, a surface drawn on its own (R_DrawTurbSurface) DoubleSide.
 */
function _getWaterMaterial(
  t: texture_t | null,
  opacity: number,
  batched = false,
): MeshBasicNodeMaterial {
  // Use texture + opacity bucket as key
  const opKey = opacity < 1.0 ? 0 : 1;
  const key = (t && t.gl_texture) ? t.gl_texture : null;
  const cacheKey = ((key ? key.id * 2 + opKey : opKey) * 2) +
    (batched ? 1 : 0);

  let material = _waterMaterialCache.get(cacheKey);
  if (!material) {
    material = GL_CreateTurbMaterial({
      diffuseMap: key,
      transparent: opKey === 0,
      opacity,
      side: batched ? THREE.FrontSide : THREE.DoubleSide,
    });
    _waterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== opacity) material.opacity = opacity;

  return material;
}

/**
 * Returns a cached material for a lit water surface (r_litwater): the turb
 * texture times its lightmap block (TSL NodeMaterial). Liquids have no
 * fullbright layer (Ironwail loads them without one), so lit *lava is
 * darkened by its lightmap too.
 */
function _getLitWaterMaterial(
  t: texture_t | null,
  lightmapnum: number,
  opacity: number,
  batched = false,
): MeshBasicNodeMaterial {
  const opKey = opacity < 1.0 ? 0 : 1;
  const tex = (t && t.gl_texture) ? t.gl_texture : null;
  const cacheKey = (((tex !== null ? tex.id + 1 : 0) * MAX_SANITY_LIGHTMAPS +
            lightmapnum) * 2 + opKey) * 2 + (batched ? 1 : 0);

  let material = _litWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    const lightmapTex = lightmapTextures[lightmapnum];
    lightmap_gpu_used[lightmapnum] = 1;
    material = GL_CreateTurbMaterial({
      diffuseMap: tex,
      lightmapTex,
      transparent: opKey === 0,
      opacity,
      side: batched ? THREE.FrontSide : THREE.DoubleSide,
    });
    _litWaterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== opacity) material.opacity = opacity;

  return material;
}

/**
 * Returns a cached material for a brush entity's liquid, lit while lmNum >= 0.
 * Keyed by texture, lightmap block and alpha byte, not shared with the world's:
 * an entity's own alpha must not change another's. Back faces are culled
 * (gl_cull), and a blended one doesn't write depth (QuakeSpasm
 * R_BeginTransparentDrawing, Ironwail GLS_NO_ZWRITE).
 */
function _getBrushWaterMaterial(
  t: texture_t | null,
  lmNum: number,
  alpha: number,
): MeshBasicNodeMaterial {
  const tex = (t !== null && t.gl_texture) ? t.gl_texture : null;
  const alphaKey = alpha < 1 ? Math.max(0, Math.floor(alpha * 255)) : 255;
  const cacheKey = (((tex !== null ? tex.id + 1 : 0) *
      (MAX_SANITY_LIGHTMAPS + 1) + lmNum + 1) * 256) + alphaKey;

  let material = _brushWaterMaterialCache.get(cacheKey);
  if (material === undefined) {
    if (lmNum >= 0) lightmap_gpu_used[lmNum] = 1;
    material = GL_RegisterCullMaterial(GL_CreateTurbMaterial({
      diffuseMap: tex,
      lightmapTex: lmNum >= 0 ? lightmapTextures[lmNum] : null,
      transparent: alpha < 1,
      opacity: alpha,
    }));
    material.depthWrite = alpha >= 1;
    _brushWaterMaterialCache.set(cacheKey, material);
  }
  if (material.opacity !== alpha) material.opacity = alpha;

  return material;
}

/**
 * Draws a turb surface into renderGroup: lit, with its lightmap kept up to
 * date as R_RenderDynamicLightmaps does for the world, while R_IsLitTurb and
 * R_LitWaterActive; else fullbright.
 */
function R_DrawTurbSurface(
  s: RenderSurface,
  t: texture_t | null,
  renderGroup: THREE.Group,
): void {
  if (s._waterBatched === true) {
    // The world's liquid is drawn by its water batch (R_UpdateWaterBatches);
    // all that is left of the surface's turn is its lightmap.
    if (R_IsLitTurb(s) && R_LitWaterActive()) {
      R_UpdateSurfaceLightmap(s);
    }
    return;
  }

  const geometry = EmitWaterPolysQuake(s, r_clock[0]);
  if (geometry === null) {
    return;
  }

  const alpha = GL_WaterAlphaForSurface(s);
  let material;
  if (R_IsLitTurb(s) && R_LitWaterActive()) {
    R_UpdateSurfaceLightmap(s);
    material = _getLitWaterMaterial(t, s.lightmaptexturenum, alpha);
  } else {
    material = _getWaterMaterial(t, alpha);
  }
  _getWaterMesh(s, geometry, material, renderGroup);
}

/**
 * Returns a cached Mesh for a water/turb surface. Cached on the surface object.
 */
function _getWaterMesh(
  s: RenderSurface,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  renderGroup: THREE.Group,
): THREE.Mesh {
  let mesh = s._waterMesh;
  if (!mesh) {
    mesh = R_SetStatic(new THREE.Mesh(geometry, material));
    s._waterMesh = mesh;
  } else {
    if (mesh.geometry !== geometry) mesh.geometry = geometry;
    if (mesh.material !== material) mesh.material = material;
  }

  // Ensure mesh is in the correct parent group
  if (mesh.parent !== renderGroup) {
    if (mesh.parent) mesh.parent.remove(mesh);
    renderGroup.add(mesh);
  }

  _waterMeshesThisFrame.add(mesh);
  _waterMeshesInScene.add(mesh);

  return mesh;
}

// R_TextureAnimation
//
// Returns the proper texture for a given time and base texture

export function R_TextureAnimation(
  base: texture_t,
  entityFrame = r_state.currententity != null ? r_state.currententity.frame : 0,
): texture_t {
  R_ReadFrameClock();
  return R_TextureAnimationFrame(base, entityFrame);
}

/**
 * R_TextureAnimation on the clock R_ReadFrameClock last read: the per-surface
 * and per-frame loops call this, after one read for the whole frame.
 */
function R_TextureAnimationFrame(
  base: texture_t,
  entityFrame = r_state.currententity != null ? r_state.currententity.frame : 0,
): texture_t {
  let count;

  if (entityFrame != null && entityFrame !== 0) {
    if (base.alternate_anims != null) {
      base = base.alternate_anims;
    }
  }

  if (base.anim_total === 0) {
    return base;
  }

  // r_clock[0] is 0 until a frame is bound
  const reletive = ((r_clock[0] * 10) | 0) % base.anim_total;

  count = 0;
  while (base.anim_min > reletive || base.anim_max <= reletive) {
    base = base.anim_next!; // null is the broken cycle below
    if (base == null) {
      Sys_Error("R_TextureAnimation: broken cycle");
    }
    if (++count > 100) {
      Sys_Error("R_TextureAnimation: infinite cycle");
    }
  }

  return base;
}

export function R_UpdateAnimatedMaterial(
  material: AnimatedMaterial,
  baseTexture: texture_t,
  entityFrame = 0,
): boolean {
  R_ReadFrameClock();
  return R_UpdateAnimatedMaterialFrame(material, baseTexture, entityFrame);
}

/** R_UpdateAnimatedMaterial on the clock R_ReadFrameClock last read. */
function R_UpdateAnimatedMaterialFrame(
  material: AnimatedMaterial,
  baseTexture: texture_t,
  entityFrame: number,
): boolean {
  const animatedTexture = R_TextureAnimationFrame(baseTexture, entityFrame);
  const diffuse =
    animatedTexture != null && animatedTexture.gl_texture != null ?
      animatedTexture.gl_texture :
      baseTexture.gl_texture;

  if (material.userData?.quakeWorld !== undefined) {
    const fullbright = diffuse != null && diffuse._fullbright != null ?
      diffuse._fullbright :
      null;
    return GL_UpdateWorldMaterialTextures(material, diffuse, fullbright);
  }

  const hadMap = material.map != null;
  const hasMap = diffuse != null;
  const supportsEmissive = material.emissive != null;
  const fullbright =
    supportsEmissive && diffuse != null && diffuse._fullbright != null ?
      diffuse._fullbright :
      null;
  const oldFullbright = supportsEmissive && material.emissiveMap != null ?
    material.emissiveMap :
    null;

  if (material.map === diffuse && oldFullbright === fullbright) {
    return false;
  }

  material.map = diffuse;
  if (hadMap !== hasMap) {
    material.needsUpdate = true;
  }

  if (supportsEmissive) {
    const hadFullbright = oldFullbright != null;
    const hasFullbright = fullbright != null;
    material.emissiveMap = fullbright;
    // supportsEmissive: emissive is set
    if (hasFullbright) {
      material.emissive!.setRGB(1, 1, 1);
    } else {
      material.emissive!.setRGB(0, 0, 0);
    }

    if (hadFullbright !== hasFullbright) {
      material.needsUpdate = true;
    }
  }

  return true;
}

// DrawGLPoly
//
// Draws a polygon. In Three.js, we build BufferGeometry from the glpoly_t
// vertex data and add it to the scene.

export function DrawGLPoly(
  p: glpoly_t | null,
  planeNormal: Vec3Read | null,
): THREE.BufferGeometry | undefined {
  if (!p || p.numverts < 3) return;

  const numTriangles = p.numverts - 2;

  // One buffer for the four attribute arrays: a big map builds tens of
  // thousands of these, and one allocation costs less than four.
  const slab = new ArrayBuffer(numTriangles * 30 * 4);
  const positions = new Float32Array(slab, 0, numTriangles * 9);
  const normals = new Float32Array(slab, numTriangles * 36, numTriangles * 9);
  const uvs = new Float32Array(slab, numTriangles * 72, numTriangles * 6);
  const lmUvs = new Float32Array(slab, numTriangles * 96, numTriangles * 6);

  // Use plane normal for flat shading (BSP surfaces are planar)
  R_FillPolyArrays(
    p,
    planeNormal ? planeNormal[0] : 0,
    planeNormal ? planeNormal[1] : 0,
    planeNormal ? planeNormal[2] : 1,
    positions,
    normals,
    uvs,
    lmUvs,
  );

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUvs, 2));

  return geometry;
}

/**
 * Writes DrawGLPoly's non-indexed triangle list for p (numverts >= 3) into
 * the four attribute arrays, which hold at least (numverts - 2) * 3 vertices.
 * (nx, ny, nz) is the flat-shading normal.
 */
function R_FillPolyArrays(
  p: glpoly_t,
  nx: number,
  ny: number,
  nz: number,
  positions: THREE.TypedArray,
  normals: THREE.TypedArray,
  uvs: THREE.TypedArray,
  lmUvs: THREE.TypedArray,
): void {
  // glpoly_t stores verts as flat array: [x,y,z,s,t,ls,lt] per vertex
  // (BuildSurfaceDisplayList's; only gl_warp.ts builds per-vertex ones)
  const verts = p.verts as Float32Array;
  const numTriangles = p.numverts - 2;

  for (let i = 0; i < numTriangles; i++) {
    // triangle fan: vertex 0, i+2, i+1 (reversed winding for Three.js CCW front faces)
    const i0 = 0;
    const i1 = i + 2;
    const i2 = i + 1;

    // position (x, y, z)
    positions[i * 9 + 0] = verts[i0 * VERTEXSIZE + 0];
    positions[i * 9 + 1] = verts[i0 * VERTEXSIZE + 1];
    positions[i * 9 + 2] = verts[i0 * VERTEXSIZE + 2];

    positions[i * 9 + 3] = verts[i1 * VERTEXSIZE + 0];
    positions[i * 9 + 4] = verts[i1 * VERTEXSIZE + 1];
    positions[i * 9 + 5] = verts[i1 * VERTEXSIZE + 2];

    positions[i * 9 + 6] = verts[i2 * VERTEXSIZE + 0];
    positions[i * 9 + 7] = verts[i2 * VERTEXSIZE + 1];
    positions[i * 9 + 8] = verts[i2 * VERTEXSIZE + 2];

    // normals (same for all vertices - flat shading)
    normals[i * 9 + 0] = nx;
    normals[i * 9 + 1] = ny;
    normals[i * 9 + 2] = nz;

    normals[i * 9 + 3] = nx;
    normals[i * 9 + 4] = ny;
    normals[i * 9 + 5] = nz;

    normals[i * 9 + 6] = nx;
    normals[i * 9 + 7] = ny;
    normals[i * 9 + 8] = nz;

    // texture UVs (s, t) at offsets 3, 4
    uvs[i * 6 + 0] = verts[i0 * VERTEXSIZE + 3];
    uvs[i * 6 + 1] = verts[i0 * VERTEXSIZE + 4];

    uvs[i * 6 + 2] = verts[i1 * VERTEXSIZE + 3];
    uvs[i * 6 + 3] = verts[i1 * VERTEXSIZE + 4];

    uvs[i * 6 + 4] = verts[i2 * VERTEXSIZE + 3];
    uvs[i * 6 + 5] = verts[i2 * VERTEXSIZE + 4];

    // lightmap UVs (ls, lt) at offsets 5, 6
    lmUvs[i * 6 + 0] = verts[i0 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 1] = verts[i0 * VERTEXSIZE + 6];

    lmUvs[i * 6 + 2] = verts[i1 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 3] = verts[i1 * VERTEXSIZE + 6];

    lmUvs[i * 6 + 4] = verts[i2 * VERTEXSIZE + 5];
    lmUvs[i * 6 + 5] = verts[i2 * VERTEXSIZE + 6];
  }
}

// _mergeGLPolys
//
// Merges multiple glpoly_t into a single BufferGeometry. Used to batch
// brush entity surfaces that share the same material into one draw call.

function _mergeGLPolys(
  polys: (glpoly_t | null)[],
  planeNormals: (Vec3Read | null)[],
): THREE.BufferGeometry | null {
  // Count total triangles across all polys
  let totalTriangles = 0;
  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    if (poly != null && poly.numverts >= 3) {
      totalTriangles += poly.numverts - 2;
    }
  }

  if (totalTriangles === 0) return null;

  const positions = new Float32Array(totalTriangles * 9);
  const normals = new Float32Array(totalTriangles * 9);
  const uvs = new Float32Array(totalTriangles * 6);
  const lmUvs = new Float32Array(totalTriangles * 6);

  let triOffset = 0;

  for (let p = 0; p < polys.length; p++) {
    const poly = polys[p];
    if (poly == null || poly.numverts < 3) continue;

    const planeNormal = planeNormals[p];
    const nx = planeNormal != null ? planeNormal[0] : 0;
    const ny = planeNormal != null ? planeNormal[1] : 0;
    const nz = planeNormal != null ? planeNormal[2] : 1;

    const numverts = poly.numverts;
    // BuildSurfaceDisplayList's flat array (see R_FillPolyArrays)
    const verts = poly.verts as Float32Array;
    const numTriangles = numverts - 2;

    for (let i = 0; i < numTriangles; i++) {
      const i0 = 0;
      const i1 = i + 2;
      const i2 = i + 1;

      const posBase = (triOffset + i) * 9;
      const uvBase = (triOffset + i) * 6;

      positions[posBase + 0] = verts[i0 * VERTEXSIZE + 0];
      positions[posBase + 1] = verts[i0 * VERTEXSIZE + 1];
      positions[posBase + 2] = verts[i0 * VERTEXSIZE + 2];

      positions[posBase + 3] = verts[i1 * VERTEXSIZE + 0];
      positions[posBase + 4] = verts[i1 * VERTEXSIZE + 1];
      positions[posBase + 5] = verts[i1 * VERTEXSIZE + 2];

      positions[posBase + 6] = verts[i2 * VERTEXSIZE + 0];
      positions[posBase + 7] = verts[i2 * VERTEXSIZE + 1];
      positions[posBase + 8] = verts[i2 * VERTEXSIZE + 2];

      normals[posBase + 0] = nx;
      normals[posBase + 1] = ny;
      normals[posBase + 2] = nz;

      normals[posBase + 3] = nx;
      normals[posBase + 4] = ny;
      normals[posBase + 5] = nz;

      normals[posBase + 6] = nx;
      normals[posBase + 7] = ny;
      normals[posBase + 8] = nz;

      uvs[uvBase + 0] = verts[i0 * VERTEXSIZE + 3];
      uvs[uvBase + 1] = verts[i0 * VERTEXSIZE + 4];

      uvs[uvBase + 2] = verts[i1 * VERTEXSIZE + 3];
      uvs[uvBase + 3] = verts[i1 * VERTEXSIZE + 4];

      uvs[uvBase + 4] = verts[i2 * VERTEXSIZE + 3];
      uvs[uvBase + 5] = verts[i2 * VERTEXSIZE + 4];

      lmUvs[uvBase + 0] = verts[i0 * VERTEXSIZE + 5];
      lmUvs[uvBase + 1] = verts[i0 * VERTEXSIZE + 6];

      lmUvs[uvBase + 2] = verts[i1 * VERTEXSIZE + 5];
      lmUvs[uvBase + 3] = verts[i1 * VERTEXSIZE + 6];

      lmUvs[uvBase + 4] = verts[i2 * VERTEXSIZE + 5];
      lmUvs[uvBase + 5] = verts[i2 * VERTEXSIZE + 6];
    }

    triOffset += numTriangles;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("uv1", new THREE.BufferAttribute(lmUvs, 2));

  return geometry;
}

// DrawGLWaterPoly
//
// Warp the vertex coordinates. GLQuake recomputes the moved vertices on the
// CPU every frame. The port builds the world once, so this returns the same
// static geometry as DrawGLPoly, and R_BuildWorldMeshes gives it a material
// that does the warp in its vertex shader (R_PatchWaterWarpVertexShader). The lightmap UVs ride
// along, which covers DrawGLWaterPolyLightmap too.

export function DrawGLWaterPoly(
  p: glpoly_t | null,
  planeNormal: Vec3Read | null,
): THREE.BufferGeometry | undefined {
  return DrawGLPoly(p, planeNormal);
}

// EmitWaterPolysQuake
//
// Builds water geometry with warped UVs in Quake coordinate space.
// Unlike gl_warp.ts version, keeps coordinates in Quake space to match
// the world geometry and camera setup.

function EmitWaterPolysQuake(
  fa: RenderSurface,
  time: number,
): THREE.BufferGeometry | null {
  // The turbulence runs in the vertex shader (R_PatchTurbVertexShader), so
  // the geometry is built once per surface and only the clock changes.
  GL_SetTurbTime(R_WaterWarpTime(time));

  let cached = fa._waterGeoCache;

  if (!cached) {
    // First time: build positions, UVs, indices and cache them
    const posArr: number[] = [];
    const uvArr: number[] = [];
    const lmArr: number[] | null = R_IsLitTurb(fa) ? [] : null;
    const idxArr: number[] = [];
    let vertexCount = 0;

    for (let p = fa.polys; p; p = p.next) {
      const startVert = vertexCount;
      const numverts = p.numverts;

      for (let i = 0; i < numverts; i++) {
        let vx, vy, vz, os, ot;

        if (p.verts instanceof Float32Array) {
          const vi = i * VERTEXSIZE;
          vx = p.verts[vi + 0];
          vy = p.verts[vi + 1];
          vz = p.verts[vi + 2];
          os = p.verts[vi + 3];
          ot = p.verts[vi + 4];
        } else {
          const v = p.verts[i];
          vx = v[0];
          vy = v[1];
          vz = v[2];
          os = v[3];
          ot = v[4];
        }

        posArr.push(vx, vy, vz);
        uvArr.push(os, ot); // unwarped s/t; the shader adds the turbulence
        if (lmArr !== null) {
          // BuildSurfaceDisplayList's lightmap coordinates: os/ot are the
          // texture's s/t without the vecs[3] offset (gl_warp.ts
          // SubdividePolygon, as in C)
          lmArr.push(
            (os + fa.texinfo!.vecs[0][3] - fa.texturemins[0] +
              fa.light_s * 16 + 8) / (BLOCK_WIDTH * 16),
            (ot + fa.texinfo!.vecs[1][3] - fa.texturemins[1] +
              fa.light_t * 16 + 8) / (BLOCK_HEIGHT * 16),
          );
        }
        vertexCount++;
      }

      for (let i = 2; i < numverts; i++) {
        idxArr.push(startVert, startVert + i - 1, startVert + i);
      }
    }

    if (posArr.length === 0) {
      return null;
    }

    const positions = new Float32Array(posArr);
    const uvs = new Float32Array(uvArr);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    if (lmArr !== null) {
      geometry.setAttribute(
        "uv1",
        new THREE.BufferAttribute(new Float32Array(lmArr), 2),
      );
    }
    geometry.setIndex(idxArr);
    geometry.computeVertexNormals();

    cached = { geometry, vertexCount };
    fa._waterGeoCache = cached;
    _turbSkySurfaces.add(fa);
  }

  return cached.geometry;
}

/**
 * Disposes every cached water and sky geometry and drops the caches, so a
 * surface that is drawn again rebuilds its geometry.
 */
function R_DisposeTurbSkyGeometry(): void {
  for (const fa of _turbSkySurfaces) {
    if (fa._waterGeoCache) fa._waterGeoCache.geometry.dispose();
    if (fa._skyGeoCache) fa._skyGeoCache.geometry.dispose();
    if (fa._skyGeoCache2) fa._skyGeoCache2.geometry.dispose();
    fa._waterGeoCache = null;
    fa._skyGeoCache = null;
    fa._skyGeoCache2 = null;
  }

  _turbSkySurfaces.clear();
}

// EmitSkyPolysQuake
//
// Builds sky geometry in Quake coordinate space.
// layer: 0 = solid layer, 1 = alpha layer

function EmitSkyPolysQuake(
  fa: SkySurface,
  layer: number,
): THREE.BufferGeometry | null {
  // The UVs are computed in the vertex shader (R_PatchSkyVertexShader) from
  // r_origin and speedscale, so the geometry is static and built once.

  // We use two caches per surface: _skyGeoCache (solid layer) and _skyGeoCache2 (alpha layer)
  const cacheKey = layer === 1 ? "_skyGeoCache2" : "_skyGeoCache";
  let cached = fa[cacheKey];

  if (!cached) {
    // First time: build positions and indices
    const posArr: number[] = [];
    const idxArr: number[] = [];
    let vertexCount = 0;

    for (let p = fa.polys; p; p = p.next) {
      const startVert = vertexCount;
      const numverts = p.numverts;

      for (let i = 0; i < numverts; i++) {
        let vx, vy, vz;

        if (p.verts instanceof Float32Array) {
          const vi = i * VERTEXSIZE;
          vx = p.verts[vi + 0];
          vy = p.verts[vi + 1];
          vz = p.verts[vi + 2];
        } else {
          const v = p.verts[i];
          vx = v[0];
          vy = v[1];
          vz = v[2];
        }

        posArr.push(vx, vy, vz);
        vertexCount++;
      }

      for (let i = 2; i < numverts; i++) {
        idxArr.push(startVert, startVert + i - 1, startVert + i);
      }
    }

    if (posArr.length === 0) {
      return null;
    }

    const positions = new Float32Array(posArr);
    const uvs = new Float32Array(vertexCount * 2); // unused: the shader sets vMapUv

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(idxArr);

    cached = { geometry, vertexCount };
    fa[cacheKey] = cached;
    _turbSkySurfaces.add(fa);
  }

  return cached.geometry;
}

// R_DrawSequentialPoly
//
// Systems that have fast state and texture changes can just do everything
// as it passes with no need to sort

export function R_DrawSequentialPoly(s: msurface_t): void {
  // normal lightmaped poly
  if (!(s.flags & (SURF_DRAWSKY | SURF_DRAWTURB | SURF_UNDERWATER))) {
    R_RenderDynamicLightmaps(s);
    return;
  }

  // subdivided water surface warp
  if (s.flags & SURF_DRAWTURB) {
    const renderGroup = currentRenderGroup || worldGroup;
    if (s.polys && renderGroup) {
      // a drawn surface has a texture (Mod_LoadTexinfo)
      R_ReadFrameClock(); // the engine sends turb surfaces to waterchain
      R_DrawTurbSurface(
        s,
        R_TextureAnimationFrame(s.texinfo!.texture!),
        renderGroup,
      );
    }

    return;
  }

  // subdivided sky warp
  if (s.flags & SURF_DRAWSKY) {
    // Sky rendering -- skip for now (needs sky texture setup)
    return;
  }

  // underwater warped with lightmap
  // (the warp itself is in the world material: see DrawGLWaterPoly)
  R_RenderDynamicLightmaps(s);
}

// R_RenderBrushPoly

export function R_RenderBrushPoly(fa: msurface_t): void {
  let maps;

  ++r_state.c_brush_polys;

  if (fa.flags & SURF_DRAWSKY) {
    // Sky surfaces are rendered via skychain in R_DrawSkyChain, not here
    return;
  }

  // a drawn surface has a texture (Mod_LoadTexinfo)
  // (the clock is the one R_DrawWorld read for this frame)
  const t = R_TextureAnimationFrame(fa.texinfo!.texture!);

  if (fa.flags & SURF_DRAWTURB) {
    const renderGroup = currentRenderGroup || worldGroup;
    if (fa.polys && renderGroup) {
      R_DrawTurbSurface(fa, t, renderGroup);
    }

    return;
  }

  // C draws the texture pass here: DrawGLWaterPoly for SURF_UNDERWATER,
  // else DrawGLPoly. The port's world geometry is built once in
  // R_BuildWorldMeshes, which makes that choice per surface.

  // add the poly to the proper lightmap chain
  if (fa.polys) {
    fa.polys.chain = lightmap_polys[fa.lightmaptexturenum];
    lightmap_polys[fa.lightmaptexturenum] = fa.polys;
  }

  // check for lightmap modification
  for (maps = 0; maps < MAXLIGHTMAPS && fa.styles[maps] !== 255; maps++) {
    if (d_lightstylevalue[fa.styles[maps]] !== fa.cached_light[maps]) {
      // dynamic -- need to rebuild lightmap
      if (r_dynamic.value) {
        lightmap_modified[fa.lightmaptexturenum] = true;
        const theRect = lightmap_rectchange[fa.lightmaptexturenum];
        if (fa.light_t < theRect.t) {
          if (theRect.h) {
            theRect.h += theRect.t - fa.light_t;
          }
          theRect.t = fa.light_t;
        }

        if (fa.light_s < theRect.l) {
          if (theRect.w) {
            theRect.w += theRect.l - fa.light_s;
          }
          theRect.l = fa.light_s;
        }

        const smax = (fa.extents[0] >> 4) + 1;
        const tmax = (fa.extents[1] >> 4) + 1;
        if ((theRect.w + theRect.l) < (fa.light_s + smax)) {
          theRect.w = (fa.light_s - theRect.l) + smax;
        }
        if ((theRect.h + theRect.t) < (fa.light_t + tmax)) {
          theRect.h = (fa.light_t - theRect.t) + tmax;
        }

        const offset = fa.light_t * BLOCK_WIDTH * lightmap_bytes +
          fa.light_s * lightmap_bytes;
        R_BuildLightMap(
          fa,
          lightmaps[fa.lightmaptexturenum],
          offset,
          BLOCK_WIDTH * lightmap_bytes,
        );
      }

      break;
    }
  }

  // Also check if dynamic this frame or dynamic previously
  if (fa.dlightframe === r_state.r_framecount || fa.cached_dlight) {
    if (r_dynamic.value) {
      lightmap_modified[fa.lightmaptexturenum] = true;
      const theRect = lightmap_rectchange[fa.lightmaptexturenum];
      if (fa.light_t < theRect.t) {
        if (theRect.h) {
          theRect.h += theRect.t - fa.light_t;
        }
        theRect.t = fa.light_t;
      }

      if (fa.light_s < theRect.l) {
        if (theRect.w) {
          theRect.w += theRect.l - fa.light_s;
        }
        theRect.l = fa.light_s;
      }

      const smax = (fa.extents[0] >> 4) + 1;
      const tmax = (fa.extents[1] >> 4) + 1;
      if ((theRect.w + theRect.l) < (fa.light_s + smax)) {
        theRect.w = (fa.light_s - theRect.l) + smax;
      }
      if ((theRect.h + theRect.t) < (fa.light_t + tmax)) {
        theRect.h = (fa.light_t - theRect.t) + tmax;
      }

      const offset = fa.light_t * BLOCK_WIDTH * lightmap_bytes +
        fa.light_s * lightmap_bytes;
      R_BuildLightMap(
        fa,
        lightmaps[fa.lightmaptexturenum],
        offset,
        BLOCK_WIDTH * lightmap_bytes,
      );
    }
  }
}

// R_RenderDynamicLightmaps (multitexture path)

export function R_RenderDynamicLightmaps(fa: msurface_t): void {
  ++r_state.c_brush_polys;

  if (fa.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) {
    return;
  }

  if (fa.polys) {
    fa.polys.chain = lightmap_polys[fa.lightmaptexturenum];
    lightmap_polys[fa.lightmaptexturenum] = fa.polys;
  }

  R_UpdateSurfaceLightmap(fa);
}

/**
 * The second half of R_RenderDynamicLightmaps: rebuilds the surface's part of
 * its lightmap block when a lightstyle or dlight changed it. Lit water
 * (R_DrawTurbSurface) uses it alone: its polys are warp polygons, not
 * lightmap chain polys.
 */
function R_UpdateSurfaceLightmap(fa: msurface_t): void {
  let maps;

  // check for lightmap modification
  for (maps = 0; maps < MAXLIGHTMAPS && fa.styles[maps] !== 255; maps++) {
    if (d_lightstylevalue[fa.styles[maps]] !== fa.cached_light[maps]) {
      if (r_dynamic.value) {
        lightmap_modified[fa.lightmaptexturenum] = true;
        const theRect = lightmap_rectchange[fa.lightmaptexturenum];
        if (fa.light_t < theRect.t) {
          if (theRect.h) {
            theRect.h += theRect.t - fa.light_t;
          }
          theRect.t = fa.light_t;
        }

        if (fa.light_s < theRect.l) {
          if (theRect.w) {
            theRect.w += theRect.l - fa.light_s;
          }
          theRect.l = fa.light_s;
        }

        const smax = (fa.extents[0] >> 4) + 1;
        const tmax = (fa.extents[1] >> 4) + 1;
        if ((theRect.w + theRect.l) < (fa.light_s + smax)) {
          theRect.w = (fa.light_s - theRect.l) + smax;
        }
        if ((theRect.h + theRect.t) < (fa.light_t + tmax)) {
          theRect.h = (fa.light_t - theRect.t) + tmax;
        }

        const offset = fa.light_t * BLOCK_WIDTH * lightmap_bytes +
          fa.light_s * lightmap_bytes;
        R_BuildLightMap(
          fa,
          lightmaps[fa.lightmaptexturenum],
          offset,
          BLOCK_WIDTH * lightmap_bytes,
        );
      }

      break;
    }
  }

  if (fa.dlightframe === r_state.r_framecount || fa.cached_dlight) {
    if (r_dynamic.value) {
      lightmap_modified[fa.lightmaptexturenum] = true;
      const theRect = lightmap_rectchange[fa.lightmaptexturenum];
      if (fa.light_t < theRect.t) {
        if (theRect.h) {
          theRect.h += theRect.t - fa.light_t;
        }
        theRect.t = fa.light_t;
      }

      if (fa.light_s < theRect.l) {
        if (theRect.w) {
          theRect.w += theRect.l - fa.light_s;
        }
        theRect.l = fa.light_s;
      }

      const smax = (fa.extents[0] >> 4) + 1;
      const tmax = (fa.extents[1] >> 4) + 1;
      if ((theRect.w + theRect.l) < (fa.light_s + smax)) {
        theRect.w = (fa.light_s - theRect.l) + smax;
      }
      if ((theRect.h + theRect.t) < (fa.light_t + tmax)) {
        theRect.h = (fa.light_t - theRect.t) + tmax;
      }

      const offset = fa.light_t * BLOCK_WIDTH * lightmap_bytes +
        fa.light_s * lightmap_bytes;
      R_BuildLightMap(
        fa,
        lightmaps[fa.lightmaptexturenum],
        offset,
        BLOCK_WIDTH * lightmap_bytes,
      );
    }
  }
}

// R_AddDynamicLights

export function R_AddDynamicLights(surf: msurface_t): void {
  const cl_dlights = r_bound.r_frame !== null ? r_bound.r_frame.dlights : null;
  if (!cl_dlights) return;

  const smax = (surf.extents[0] >> 4) + 1;
  const tmax = (surf.extents[1] >> 4) + 1;
  // C reads surf->texinfo and surf->plane unchecked: R_MarkLights only
  // marks faces, which have both
  const tex = surf.texinfo!;

  for (let lnum = 0; lnum < MAX_DLIGHTS; lnum++) {
    if (!(surf.dlightbits[lnum >> 5] & (1 << (lnum & 31)))) {
      continue; // not lit by this light
    }

    const dl = cl_dlights[lnum];
    let rad = dl.radius;
    let dist = DotProduct(dl.origin, surf.plane!.normal) - surf.plane!.dist;
    rad -= Math.abs(dist);
    let minlight = dl.minlight;
    if (rad < minlight) {
      continue;
    }
    minlight = rad - minlight;

    // Use cached buffers to avoid per-call allocations (Golden Rule #4)
    const impact = _dlight_impact;
    for (let i = 0; i < 3; i++) {
      impact[i] = dl.origin[i] - surf.plane!.normal[i] * dist;
    }

    const local = _dlight_local;
    local[0] = DotProduct(impact, tex.vecs[0]) + tex.vecs[0][3];
    local[1] = DotProduct(impact, tex.vecs[1]) + tex.vecs[1][3];

    local[0] -= surf.texturemins[0];
    local[1] -= surf.texturemins[1];

    for (let t = 0; t < tmax; t++) {
      // gl_rsurf.c R_AddDynamicLights: sd and td are int, so the float
      // difference truncates toward zero.
      let td = (local[1] - t * 16) | 0;
      if (td < 0) td = -td;

      for (let s = 0; s < smax; s++) {
        let sd = (local[0] - s * 16) | 0;
        if (sd < 0) sd = -sd;

        if (sd > td) {
          dist = sd + (td >> 1);
        } else {
          dist = td + (sd >> 1);
        }

        if (dist < minlight) {
          if (lightmap_bytes === 4) {
            // QuakeSpasm (lit support via lordhavoc): each channel
            // scaled by the dlight's colour (cred, cgreen, cblue)
            const bl = (t * smax + s) * 3;
            blocklights[bl] += ((rad - dist) * dl.color[0] * 256) | 0;
            blocklights[bl + 1] += ((rad - dist) * dl.color[1] * 256) | 0;
            blocklights[bl + 2] += ((rad - dist) * dl.color[2] * 256) | 0;
          } else {
            blocklights[t * smax + s] += ((rad - dist) * 256) | 0;
          }
        }
      }
    }
  }
}

// R_BuildLightMap
//
// Combine and scale multiple lightmaps into the 8.8 format in blocklights

export function R_BuildLightMap(
  surf: msurface_t,
  dest: Uint8Array,
  destOffset: number,
  stride: number,
): void {
  const smax = (surf.extents[0] >> 4) + 1;
  const tmax = (surf.extents[1] >> 4) + 1;
  const size = smax * tmax;
  const lightmap = surf.samples;
  let lightmapOffset = surf.sampleOffset || 0;

  surf.cached_dlight = surf.dlightframe === r_state.r_framecount;

  if (lightmap_bytes === 4) {
    R_BuildLightMapRGBA(surf, dest, destOffset, stride);
    return;
  }

  // set to full bright if no light data
  // C code: r_fullbright.value || !cl.worldmodel->lightdata
  // This checks the WORLD's lightdata, not the individual surface's samples.
  // Surfaces with no samples but in a lit world should be dark, not fullbright.
  if (
    r_fullbright.value ||
    (r_bound.r_world !== null && r_bound.r_world.worldmodel != null &&
      r_bound.r_world.worldmodel.lightdata == null)
  ) {
    const full = R_FullLight(lightmap_overbright);
    for (let i = 0; i < size; i++) {
      blocklights[i] = full;
    }
  } else {
    // clear to no light
    for (let i = 0; i < size; i++) {
      blocklights[i] = 0;
    }

    // add all the lightmaps
    if (lightmap != null) {
      for (
        let maps = 0;
        maps < MAXLIGHTMAPS && surf.styles[maps] !== 255;
        maps++
      ) {
        const scale = d_lightstylevalue[surf.styles[maps]];
        surf.cached_light[maps] = scale; // 8.8 fraction
        for (let i = 0; i < size; i++) {
          blocklights[i] += lightmap[lightmapOffset + i] * scale;
        }
        lightmapOffset += size; // skip to next lightmap
      }
    }

    // add all the dynamic lights
    if (surf.dlightframe === r_state.r_framecount) {
      R_AddDynamicLights(surf);
    }
  }

  // bound, invert, and shift
  // store as luminance (single byte per texel)
  const overbright = lightmap_overbright;
  stride -= smax;
  let bl = 0; // index into blocklights
  let di = destOffset;

  for (let i = 0; i < tmax; i++, di += stride) {
    for (let j = 0; j < smax; j++) {
      dest[di] = R_LightmapByte(blocklights[bl++], overbright);
      di++;
    }
  }
}

/**
 * R_BuildLightMap for GL_RGBA blocks, used when a model has a .lit: QuakeSpasm's
 * "lit support via lordhavoc" version, which keeps r, g and b in blocklights. It
 * bounds, inverts and shifts each channel as the GL_LUMINANCE case does, so a
 * white .lit looks like the mono map. Surfaces without RGB
 * samples (a model with no .lit in a map that has one) add their mono sample to
 * all three channels. The fourth byte is never read.
 */
function R_BuildLightMapRGBA(
  surf: msurface_t,
  dest: Uint8Array,
  destOffset: number,
  stride: number,
): void {
  const smax = (surf.extents[0] >> 4) + 1;
  const tmax = (surf.extents[1] >> 4) + 1;
  const size = smax * tmax;
  const size3 = size * 3;
  const lightmap = surf.samples;
  let lightmapOffset = surf.sampleOffset || 0;

  if (
    r_fullbright.value ||
    (r_bound.r_world !== null && r_bound.r_world.worldmodel != null &&
      r_bound.r_world.worldmodel.lightdata == null)
  ) {
    const full = R_FullLight(lightmap_overbright);
    for (let i = 0; i < size3; i++) {
      blocklights[i] = full;
    }
  } else {
    // clear to no light
    for (let i = 0; i < size3; i++) {
      blocklights[i] = 0;
    }

    // add all the lightmaps
    if (lightmap != null) {
      for (
        let maps = 0;
        maps < MAXLIGHTMAPS && surf.styles[maps] !== 255;
        maps++
      ) {
        const scale = d_lightstylevalue[surf.styles[maps]];
        surf.cached_light[maps] = scale; // 8.8 fraction
        if (surf.rgbsamples === true) {
          for (let i = 0; i < size3; i++) {
            blocklights[i] += lightmap[lightmapOffset + i] * scale;
          }
          lightmapOffset += size3; // skip to next lightmap
        } else {
          for (let i = 0, bl = 0; i < size; i++, bl += 3) {
            const v = lightmap[lightmapOffset + i] * scale;
            blocklights[bl] += v;
            blocklights[bl + 1] += v;
            blocklights[bl + 2] += v;
          }

          lightmapOffset += size;
        }
      }
    }

    // add all the dynamic lights
    if (surf.dlightframe === r_state.r_framecount) {
      R_AddDynamicLights(surf);
    }
  }

  // bound, invert, and shift
  const overbright = lightmap_overbright;
  stride -= smax * 4;
  let bl = 0; // index into blocklights
  let di = destOffset;

  for (let i = 0; i < tmax; i++, di += stride) {
    for (let j = 0; j < smax; j++, di += 4) {
      for (let c = 0; c < 3; c++) {
        dest[di + c] = R_LightmapByte(blocklights[bl++], overbright);
      }
    }
  }
}

// R_DrawBrushModel

// Euler object reused for brush entity rotation (avoid per-frame allocation)
const _brushEuler = new THREE.Euler(0, 0, 0, "ZYX");

export function R_DrawBrushModel(e: RenderEntity): void {
  // Use pre-allocated scratch arrays to avoid per-call allocations
  const mins = _brushMins;
  const maxs = _brushMaxs;
  let rotated;

  const clmodel = e.model;
  if (!clmodel) return;

  // QuakeSpasm gl_rmain.c R_CullModelForEntity: the box scales with the entity
  const scale = ENTSCALE_DECODE(e.scale);
  if (e.angles[0] || e.angles[1] || e.angles[2]) {
    rotated = true;
    for (let i = 0; i < 3; i++) {
      mins[i] = e.origin[i] - clmodel.radius * scale;
      maxs[i] = e.origin[i] + clmodel.radius * scale;
    }
  } else {
    rotated = false;
    VectorMA(e.origin, scale, clmodel.mins, mins);
    VectorMA(e.origin, scale, clmodel.maxs, maxs);
  }

  if (R_CullBox(mins, maxs)) {
    return;
  }

  // The clock for this entity's texture animation and dlight expiry
  R_ReadFrameClock();
  const time = r_clock[0];

  // Calculate dynamic lighting for non-instanced brush models.
  const cl = r_bound.r_frame;
  const cl_dlights = cl !== null ? cl.dlights : null;
  if (
    clmodel.firstmodelsurface !== 0 && gl_flashblend.value === 0 &&
    cl !== null && cl_dlights !== null
  ) {
    // a brush model has nodes and surfaces (Mod_LoadBrushModel)
    const root = clmodel.nodes![clmodel.hulls[0].firstclipnode];
    for (let k = 0; k < MAX_DLIGHTS; k++) {
      const light = cl_dlights[k];
      if (light.die < time || light.radius === 0) {
        continue;
      }

      R_MarkLights(light, k, root, clmodel.surfaces!);
    }
  }

  // Update dynamic lightmaps for brush entity surfaces (flickering lights, etc.)
  // This must happen every frame, even when using cached geometry, because
  // the lightmap textures are shared with world surfaces and need updating.
  if (clmodel.surfaces && clmodel.nummodelsurfaces) {
    const startSurf = clmodel.firstmodelsurface;
    for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
      const psurf = clmodel.surfaces[startSurf + i];
      if (psurf) R_RenderDynamicLightmaps(psurf);
    }
  }

  // Check if we have a cached brush group for this entity
  // Invalidate cache if entity.frame changed (for texture animation, e.g. buttons)
  let brushGroup = e._brushGroup;
  if (brushGroup && e._brushGroupFrame !== e.frame) {
    // Frame changed - dispose old group and rebuild
    _allBrushEntityGroups.delete(brushGroup);
    brushGroup._quakeOwner = null;
    if (brushGroup.parent) brushGroup.parent.remove(brushGroup);
    // a brush group holds only the meshes built below
    for (const child of brushGroup.children as THREE.Mesh[]) {
      if (child.geometry) child.geometry.dispose();
      // Don't dispose materials - they're cached in _brushMaterialCache
    }
    brushGroup = null;
    e._brushGroup = null;
    e._brushAnimSurfaces = null;
  }

  if (brushGroup == null) {
    // First time drawing this entity - build and cache the group.
    // Surfaces sharing the same base texture + lightmap are merged into
    // a single BufferGeometry so a 6-face box becomes 1 draw call.
    brushGroup = new THREE.Group();
    let animSurfaces: BrushAnimSurface[] | null = null;
    let liquids: BrushLiquid[] | null = null;

    if (clmodel.surfaces && clmodel.nummodelsurfaces) {
      // First pass: collect surfaces grouped by (baseTex, lightmap)
      const surfaceGroups: BrushSurfaceGroup[] = [];
      const startSurf = clmodel.firstmodelsurface;

      for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
        const psurf = clmodel.surfaces[startSurf + i];
        if (psurf == null) continue;
        if (psurf.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) continue;
        if (psurf.polys == null) continue;

        // Get plane normal, flip if SURF_PLANEBACK
        let planeNormal: Vec3Read | null = null;
        if (psurf.plane != null) {
          const pn = psurf.plane.normal;
          if (psurf.flags & SURF_PLANEBACK) {
            planeNormal = new Float32Array([-pn[0], -pn[1], -pn[2]]);
          } else {
            planeNormal = pn;
          }
        }

        // BuildSurfaceDisplayList read the texture of a surface with polys
        const baseTex = psurf.texinfo!.texture!;
        const lmTex = lightmapTextures[psurf.lightmaptexturenum];
        if (lmTex != null) lightmap_gpu_used[psurf.lightmaptexturenum] = 1;

        // Find existing group with same baseTex and lightmap (object reference match)
        let group: BrushSurfaceGroup | null = null;
        for (let g = 0; g < surfaceGroups.length; g++) {
          if (
            surfaceGroups[g].baseTex === baseTex &&
            surfaceGroups[g].lmTex === lmTex
          ) {
            group = surfaceGroups[g];
            break;
          }
        }

        if (group === null) {
          group = { polys: [], normals: [], baseTex, lmTex };
          surfaceGroups.push(group);
        }

        group.polys.push(psurf.polys);
        group.normals.push(planeNormal);
      }

      // Second pass: create one merged mesh per group
      let childIdx = 0;
      for (let g = 0; g < surfaceGroups.length; g++) {
        const group = surfaceGroups[g];
        const geom = _mergeGLPolys(group.polys, group.normals);
        if (geom == null) continue;

        const t = R_TextureAnimationFrame(group.baseTex);
        const diffuse = (t != null && t.gl_texture != null) ?
          t.gl_texture :
          null;
        const lmTex = group.lmTex;

        // Use cached material to avoid shader recompilation
        const diffuseId = diffuse != null ? diffuse.id : 0;
        const lmId = lmTex != null ? lmTex.id : 0;
        const matKey = `${diffuseId}_${lmId}`;
        let material = _brushMaterialCache.get(matKey);
        if (material == null) {
          material = (diffuse != null && lmTex != null) ?
            createQuakeLightmapMaterial(diffuse, lmTex) :
            GL_RegisterCullMaterial(
              GL_CreateWorldMaterial({
                diffuseMap: diffuse,
                alphaTest: R_SurfaceAlphaTest(diffuse),
              }),
            );
          _brushMaterialCache.set(matKey, material);
        }

        const mesh = R_SetStatic(new THREE.Mesh(geom, material));
        brushGroup.add(mesh);

        // Track surfaces with time-based animation for per-frame material updates
        if (
          group.baseTex != null &&
          (group.baseTex.anim_total > 0 ||
            group.baseTex.alternate_anims != null)
        ) {
          if (animSurfaces == null) animSurfaces = [];
          animSurfaces.push({ childIdx, baseTex: group.baseTex, lmTex });
        }

        childIdx++;
      }

      // after the solid meshes: childIdx above indexes those
      liquids = R_BuildBrushLiquids(clmodel, brushGroup);
    }

    // Cache on entity and track for disposal on map change
    e._brushGroup = brushGroup;
    e._brushGroupFrame = e.frame;
    e._brushAnimSurfaces = animSurfaces;
    e._brushLiquids = liquids;
    brushGroup._quakeOwner = e;
    _allBrushEntityGroups.add(brushGroup);
  }

  // Update materials for surfaces with time-based texture animation
  // Geometry stays cached — only materials are swapped each frame
  if (e._brushAnimSurfaces != null) {
    const children = brushGroup.children;
    for (let a = 0; a < e._brushAnimSurfaces.length; a++) {
      const anim = e._brushAnimSurfaces[a];
      const t = R_TextureAnimationFrame(anim.baseTex);
      const diffuse = (t && t.gl_texture) ? t.gl_texture : null;
      // the child mesh R_DrawBrushModel built with a world material
      const child = children[anim.childIdx] as
        | THREE.Mesh<THREE.BufferGeometry, WorldNodeMaterial>
        | undefined;
      if (child == null) continue;

      // Check if texture actually changed
      const currentMap = child.material.map;
      if (currentMap === diffuse) continue;

      // Swap to the correct material (reuse from cache)
      const diffuseId = diffuse ? diffuse.id : 0;
      const lmId = anim.lmTex ? anim.lmTex.id : 0;
      const matKey = `${diffuseId}_${lmId}`;
      let material = _brushMaterialCache.get(matKey);
      if (!material) {
        material = (diffuse && anim.lmTex) ?
          createQuakeLightmapMaterial(diffuse, anim.lmTex) :
          GL_RegisterCullMaterial(
            GL_CreateWorldMaterial({
              diffuseMap: diffuse,
              alphaTest: R_SurfaceAlphaTest(diffuse),
            }),
          );
        _brushMaterialCache.set(matKey, material);
      }

      child.material = material;
    }
  }

  // Update transform (position/rotation may change each frame for doors, etc.)
  brushGroup.position.set(e.origin[0], e.origin[1], e.origin[2]);
  // QuakeSpasm gl_rmain.c R_RotateForEntity: about the model's origin
  brushGroup.scale.setScalar(scale);

  if (rotated) {
    // "stupid quake bug" — negate pitch before R_RotateForEntity
    const pitch = -e.angles[0];
    const yaw = e.angles[1];
    const roll = e.angles[2];

    _brushEuler.set(
      roll * (Math.PI / 180),
      -pitch * (Math.PI / 180),
      yaw * (Math.PI / 180),
    );
    brushGroup.quaternion.setFromEuler(_brushEuler);
  } else {
    brushGroup.quaternion.identity();
  }

  // Add to scene (will be removed next frame by R_DrawWorld cleanup)
  if (r_state.scene && !brushGroup.parent) r_state.scene.add(brushGroup);
  brushEntityGroups.push(brushGroup);

  R_UpdateBrushLiquids(e);
  R_DrawBrushSky(e, clmodel, brushGroup.quaternion, scale);

  // Upload any modified lightmaps (matches original C: R_BlendLightmaps called
  // at end of R_DrawBrushModel to ensure brush entity lightmap changes are applied)
  R_BlendLightmaps();
}

// A brush entity's liquid faces
//
// id gl_rsurf.c R_DrawBrushModel draws them with the model's other faces
// (R_RenderBrushPoly to EmitWaterPolys); QuakeSpasm R_DrawTextureChains_Water
// and Ironwail R_DrawBrushModels_Water add lit water and the entity's alpha.
// Unlike a sky face they stay in the posed brush group, one mesh per (texture,
// lit lightmap block). The material's FrontSide stands in for id's per-face
// test of the viewer's side.

/** Merges the model's liquid faces into meshes added to the brush group. */
function R_BuildBrushLiquids(
  clmodel: model_t,
  brushGroup: THREE.Group,
): BrushLiquid[] | null {
  const groups: { lmNum: number; surfaces: msurface_t[] }[] = [];
  for (let i = 0; i < clmodel.nummodelsurfaces; i++) {
    const surf = clmodel.surfaces![clmodel.firstmodelsurface + i];
    if (surf == null || (surf.flags & SURF_DRAWTURB) === 0) continue;
    if (!surf.polys) continue;

    const texture = surf.texinfo!.texture;
    const lmNum = R_IsLitTurb(surf) ? surf.lightmaptexturenum : -1;
    let group = groups.find((g) =>
      g.lmNum === lmNum && g.surfaces[0].texinfo!.texture === texture
    );
    if (group === undefined) {
      group = { lmNum, surfaces: [] };
      groups.push(group);
    }
    group.surfaces.push(surf);
  }

  if (groups.length === 0) return null;

  return groups.map(({ lmNum, surfaces }) => {
    const names = lmNum >= 0 ? ["position", "uv", "uv1"] : ["position", "uv"];
    const data: number[][] = names.map(() => []);
    for (const surf of surfaces) {
      // a scratch geometry: copy it before the next surface
      const source = R_WaterSurfaceGeometry(surf, lmNum >= 0);
      names.forEach((name, i) => {
        for (const value of source.attributes[name].array) data[i].push(value);
      });
    }

    const geometry = new THREE.BufferGeometry();
    names.forEach((name, i) => {
      geometry.setAttribute(
        name,
        new THREE.Float32BufferAttribute(data[i], name === "position" ? 3 : 2),
      );
    });

    // R_UpdateBrushLiquids picks the material before the mesh is drawn
    const mesh = R_SetStatic(
      new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry),
    );
    brushGroup.add(mesh);
    return { mesh, lmNum, surfaces };
  });
}

/**
 * Each draw of a brush entity: the turbulence clock, its lit liquids' lightmaps
 * and each liquid's material for its alpha and r_litwater. The entity's own
 * alpha replaces the liquid's (QuakeSpasm GL_WaterAlphaForEntitySurface).
 */
function R_UpdateBrushLiquids(e: RenderEntity): void {
  const liquids = e._brushLiquids;
  if (liquids === null || liquids === undefined) return;

  GL_SetTurbTime(R_WaterWarpTime(r_clock[0]));
  const litActive = R_LitWaterActive();

  for (let i = 0; i < liquids.length; i++) {
    const liquid = liquids[i];
    const surfaces = liquid.surfaces;
    const lmNum = litActive ? liquid.lmNum : -1;
    if (lmNum >= 0) {
      for (let j = 0; j < surfaces.length; j++) {
        R_UpdateSurfaceLightmap(surfaces[j]);
      }
    }

    // a drawn surface has a texture (Mod_LoadTexinfo)
    const material = _getBrushWaterMaterial(
      R_TextureAnimationFrame(surfaces[0].texinfo!.texture!),
      lmNum,
      e.alpha === ENTALPHA_DEFAULT ?
        GL_WaterAlphaForSurface(surfaces[0]) :
        ENTALPHA_DECODE(e.alpha),
    );
    if (liquid.mesh.material !== material) liquid.mesh.material = material;
  }
}

// A brush entity's sky faces
//
// QuakeSpasm gl_sky.c Sky_ProcessEntities (id: R_RenderBrushPoly to
// EmitBothSkyLayers): the faces turned to the viewer, moved into world space
// and drawn as the world's are. The sky materials sample by vertex position,
// so these can't be children of the posed brush group. The entity's scale is
// applied as Ironwail's R_InitBModelInstance does for every face; QuakeSpasm
// leaves sky faces unscaled.

const _brushSkyVec = new THREE.Vector3();
const _brushSkyInverse = new THREE.Quaternion();

function R_BuildBrushSky(
  surfaces: msurface_t[],
  first: number,
  count: number,
): BrushSky {
  const faces: BrushSky["faces"] = [];
  for (let i = first; i < first + count; i++) {
    const source = surfaces[i];
    if (!source || !(source.flags & SURF_DRAWSKY) || !source.polys) continue;

    // a copy of the polys to move, with the same vertex counts
    let polys: glpoly_t | null = null;
    let tail: glpoly_t | null = null;
    for (let p: glpoly_t | null = source.polys; p; p = p.next) {
      const copy = new glpoly_t();
      copy.numverts = p.numverts;
      copy.verts = new Float32Array(p.numverts * VERTEXSIZE);
      if (tail === null) polys = copy;
      else tail.next = copy;
      tail = copy;
    }

    faces.push({ source, world: { polys, texturechain: null } });
  }

  // NaN matches no pose, so the first draw moves the polys
  return { surfaces, first, faces, pose: new Float64Array(8).fill(NaN) };
}

function R_DisposeBrushSky(sky: BrushSky): void {
  for (const { world } of sky.faces) {
    if (world._skyGeoCache) world._skyGeoCache.geometry.dispose();
    if (world._skyGeoCache2) world._skyGeoCache2.geometry.dispose();
    _turbSkySurfaces.delete(world);
  }
}

/** Copies moved polys into a geometry EmitSkyPolysQuake built from them. */
function R_MoveSkyGeometry(
  geometry: THREE.BufferGeometry,
  polys: glpoly_t | null,
): void {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  let out = 0;
  for (let p = polys; p; p = p.next) {
    const verts = p.verts as Float32Array; // R_BuildBrushSky's copy
    for (let i = 0; i < p.numverts; i++) {
      const v = i * VERTEXSIZE;
      position.setXYZ(out++, verts[v], verts[v + 1], verts[v + 2]);
    }
  }
  position.needsUpdate = true;
  geometry.computeBoundingSphere();
}

function R_MoveBrushSky(
  sky: BrushSky,
  origin: Vec3Read,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  for (const { source, world } of sky.faces) {
    let to = world.polys;
    for (let p = source.polys; p && to; p = p.next, to = to.next) {
      const out = to.verts as Float32Array; // R_BuildBrushSky's copy
      for (let i = 0; i < p.numverts; i++) {
        // one array per vertex (SubdividePolygon), or one flat array
        if (p.verts instanceof Float32Array) {
          _brushSkyVec.fromArray(p.verts, i * VERTEXSIZE);
        } else {
          _brushSkyVec.fromArray(p.verts[i]);
        }
        _brushSkyVec.multiplyScalar(scale).applyQuaternion(rotation);
        const v = i * VERTEXSIZE;
        out[v] = _brushSkyVec.x + origin[0];
        out[v + 1] = _brushSkyVec.y + origin[1];
        out[v + 2] = _brushSkyVec.z + origin[2];
      }
    }

    if (world._skyGeoCache) {
      R_MoveSkyGeometry(world._skyGeoCache.geometry, world.polys);
    }
    if (world._skyGeoCache2) {
      R_MoveSkyGeometry(world._skyGeoCache2.geometry, world.polys);
    }
  }
}

function R_DrawBrushSky(
  e: RenderEntity,
  clmodel: model_t,
  rotation: THREE.Quaternion,
  scale: number,
): void {
  const surfaces = clmodel.surfaces;
  if (!surfaces) return;

  let sky = e._brushSky;
  if (
    sky == null || sky.surfaces !== surfaces ||
    sky.first !== clmodel.firstmodelsurface
  ) {
    if (sky != null) R_DisposeBrushSky(sky);
    sky = R_BuildBrushSky(
      surfaces,
      clmodel.firstmodelsurface,
      clmodel.nummodelsurfaces,
    );
    e._brushSky = sky;
  }

  if (sky.faces.length === 0) return;

  const origin = e.origin;
  const pose = sky.pose;
  if (
    pose[0] !== origin[0] || pose[1] !== origin[1] || pose[2] !== origin[2] ||
    pose[3] !== rotation.x || pose[4] !== rotation.y ||
    pose[5] !== rotation.z || pose[6] !== rotation.w || pose[7] !== scale
  ) {
    R_MoveBrushSky(sky, origin, rotation, scale);
    pose[0] = origin[0];
    pose[1] = origin[1];
    pose[2] = origin[2];
    pose[3] = rotation.x;
    pose[4] = rotation.y;
    pose[5] = rotation.z;
    pose[6] = rotation.w;
    pose[7] = scale;
  }

  // the viewer turned into the model's axes, for the backface test (in world
  // units: the plane's distance is scaled instead)
  _brushSkyInverse.copy(rotation).invert();
  _brushSkyVec.set(
    r_refdef.vieworg[0] - origin[0],
    r_refdef.vieworg[1] - origin[1],
    r_refdef.vieworg[2] - origin[2],
  ).applyQuaternion(_brushSkyInverse);

  let chain: SkySurface | null = null;
  for (let i = 0; i < sky.faces.length; i++) {
    const { source, world } = sky.faces[i];
    const plane = source.plane!; // Mod_LoadFaces sets every surface's plane
    const dot = _brushSkyVec.x * plane.normal[0] +
      _brushSkyVec.y * plane.normal[1] + _brushSkyVec.z * plane.normal[2] -
      plane.dist * scale;
    if (
      (source.flags & SURF_PLANEBACK) ?
        dot < -BACKFACE_EPSILON :
        dot > BACKFACE_EPSILON
    ) {
      world.texturechain = chain;
      chain = world;
    }
  }

  if (chain !== null) R_DrawSkyChain(chain);
}

// R_RecursiveWorldNode

export function R_RecursiveWorldNode(node: mnode_t | mleaf_t | null): void {
  if (!node) return;

  if (node.contents === -2) { // CONTENTS_SOLID
    return;
  }

  if (node.visframe !== r_state.r_visframecount) {
    return;
  }

  // Use pre-allocated scratch array for maxs to avoid per-call allocation
  _cullBoxMaxs[0] = node.minmaxs[3];
  _cullBoxMaxs[1] = node.minmaxs[4];
  _cullBoxMaxs[2] = node.minmaxs[5];
  if (R_CullBox(node.minmaxs, _cullBoxMaxs)) {
    return;
  }

  // if a leaf node, draw stuff
  if (node.contents < 0) {
    const pleaf = node as mleaf_t; // C: pleaf = (mleaf_t *)node

    const framecount = r_state.r_framecount;
    if (pleaf.firstmarksurface && pleaf.nummarksurfaces) {
      for (let c = 0; c < pleaf.nummarksurfaces; c++) {
        pleaf.firstmarksurface[c].visframe = framecount;
      }
    }

    // deal with model fragments in this leaf
    const cl = r_bound.r_frame;
    if (pleaf.efrags && cl !== null) {
      cl.numvisedicts = R_StoreEfrags(
        pleaf.efrags,
        cl.visedicts,
        cl.numvisedicts,
        MAX_VISEDICTS,
        framecount,
      );
    }

    return;
  }

  // node is just a decision point, so go down the appropriate sides

  // find which side of the node we are on
  // not a leaf (C reads node->plane unchecked)
  const plane = (node as mnode_t).plane!;
  let dot;

  switch (plane.type) {
    case PLANE_X:
      dot = modelorg[0] - plane.dist;
      break;
    case PLANE_Y:
      dot = modelorg[1] - plane.dist;
      break;
    case PLANE_Z:
      dot = modelorg[2] - plane.dist;
      break;
    default:
      dot = DotProduct(modelorg, plane.normal) - plane.dist;
      break;
  }

  const side = dot >= 0 ? 0 : 1;

  // recurse down the children, front side first
  R_RecursiveWorldNode((node as mnode_t).children[side]);

  // draw stuff
  const c = (node as mnode_t).numsurfaces;

  if (c) {
    const cl_ref = r_bound.r_world;
    const worldmodel = cl_ref ? cl_ref.worldmodel : null;

    if (worldmodel && worldmodel.surfaces) {
      // Only render surfaces within the world model's surface range.
      // Submodel surfaces (triggers, doors, etc.) share the global
      // surfaces array but must not be drawn during world traversal.
      const worldSurfEnd = worldmodel.firstmodelsurface +
        worldmodel.nummodelsurfaces;
      // nothing in the loop writes these
      const framecount = r_state.r_framecount;
      const mirror = r_state.mirror;
      const mirrortexturenum = r_state.mirrortexturenum;

      for (let ci = 0; ci < c; ci++) {
        const surfIdx = (node as mnode_t).firstsurface + ci;
        if (surfIdx < worldmodel.firstmodelsurface || surfIdx >= worldSurfEnd) {
          continue;
        }

        const surf = worldmodel.surfaces[surfIdx];
        if (!surf) continue;

        if (surf.visframe !== framecount) {
          continue;
        }

        // don't backface underwater surfaces, because they warp
        if (
          !(surf.flags & SURF_UNDERWATER) &&
          ((dot < 0) !== !!(surf.flags & SURF_PLANEBACK))
        ) {
          continue; // wrong side
        }

        // if sorting by texture, just store it out
        if (gl_texsort.value) {
          if (
            !mirror ||
            // a world face has a texture (Mod_LoadTexinfo); textures is set
            // when there are surfaces
            surf.texinfo!.texture !== worldmodel.textures![mirrortexturenum]
          ) {
            surf.texturechain = surf.texinfo!.texture!.texturechain;
            surf.texinfo!.texture!.texturechain = surf;
          }
        } else if (surf.flags & SURF_DRAWSKY) {
          surf.texturechain = skychain;
          skychain = surf;
        } else if (surf.flags & SURF_DRAWTURB) {
          surf.texturechain = waterchain;
          waterchain = surf;
        } else {
          R_DrawSequentialPoly(surf);
        }
      }
    }
  }

  // recurse down the back side
  R_RecursiveWorldNode((node as mnode_t).children[side ? 0 : 1]);
}

// R_DrawWorld

export function R_DrawWorld(): void {
  const cl_ref = r_bound.r_world;
  if (!cl_ref || !cl_ref.worldmodel) return;
  // R_Init creates the world entity before any frame
  r_state.r_worldentity!.model = cl_ref.worldmodel;
  r_state.r_worldentity!.frame = 0;
  r_state.currententity = r_state.r_worldentity;

  VectorCopy(r_refdef.vieworg, modelorg);
  GL_CheckAnisotropy();
  R_UpdateWorldTextureAnimations(); // reads the frame clock into r_clock
  GL_SetWaterWarpTime(R_WaterWarpTime(r_clock[1]));

  r_state.currenttexture = -1;

  // clear lightmap polys
  for (let i = 0; i < r_state.lightmap_count; i++) {
    lightmap_polys[i] = null;
  }

  // create world group if needed
  if (!worldGroup) {
    worldGroup = R_SetStatic(new THREE.Group());
    worldGroup.name = "quake_world";
    if (r_state.scene) r_state.scene.add(worldGroup);
  }

  // Begin new water/sky frame: clear "this frame" set
  _waterMeshesThisFrame.clear();

  // Remove brush entity groups from scene (don't dispose - they're cached on entities)
  for (let i = 0; i < brushEntityGroups.length; i++) {
    const group = brushEntityGroups[i];
    if (group.parent) group.parent.remove(group);
  }

  brushEntityGroups.length = 0;

  // Set currentRenderGroup to worldGroup for world surface rendering
  currentRenderGroup = worldGroup;

  R_RecursiveWorldNode(cl_ref.worldmodel.nodes![0]); // a loaded map has nodes

  // Update mesh visibility based on PVS (leaf visframe set by R_MarkLeaves)
  R_UpdateWorldVisibility();
  R_UpdateWaterBatches();

  DrawTextureChains();

  R_BlendLightmaps();
}

/**
 * Remove water/sky meshes that were in the scene last frame but not rendered
 * this frame. Called from R_RenderView after all water rendering is done.
 */
export function R_CleanupWaterMeshes(): void {
  for (const mesh of _waterMeshesInScene) {
    if (!_waterMeshesThisFrame.has(mesh)) {
      if (mesh.parent) mesh.parent.remove(mesh);
      _waterMeshesInScene.delete(mesh);
    }
  }
}

// DrawTextureChains

export function DrawTextureChains(): void {
  const cl_ref = r_bound.r_world;
  if (!cl_ref || !cl_ref.worldmodel) return;

  if (!gl_texsort.value) {
    if (skychain) {
      R_DrawSkyChain(skychain);
      skychain = null;
    }

    return;
  }

  const worldmodel = cl_ref.worldmodel;
  const mirrortexturenum = r_state.mirrortexturenum;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures![i]; // set when numtextures > 0
    if (!t) continue;

    let s = t.texturechain;
    if (!s) continue;

    // QuakeSpasm Sky_ProcessTextureChains: every sky texture's chain, not
    // only skytexturenum's (id's other sky chains reach EmitBothSkyLayers
    // through R_RenderBrushPoly, which here skips them). All sample the one
    // cloud pair, the last sky texture loaded (Sky_LoadTexture); Ironwail
    // keeps a pair per texture.
    if (s.flags & SURF_DRAWSKY) {
      R_DrawSkyChain(s);
    } else if (
      i === mirrortexturenum &&
      R_MirrorGate(r_mirroralpha.value, isXRActive())
    ) {
      R_MirrorChain(s);
    } else {
      if ((s.flags & SURF_DRAWTURB) && GL_WaterAlphaForSurface(s) !== 1.0) {
        continue; // draw translucent water later
      }

      for (; s; s = s.texturechain) {
        R_RenderBrushPoly(s);
      }
    }

    t.texturechain = null;
  }
}

// R_BlendLightmaps

// R_CheckLightmapCvars
//
// GLQuake reads r_fullbright in R_BuildLightMap (fill with full light) and
// r_lightmap in R_BlendLightmaps. Here the lightmaps are textures on the
// materials, so a change of r_fullbright rebuilds every lightmap block and
// r_lightmap flips the shared shader uniform. A change of gl_overbright
// rebuilds them too, as QuakeSpasm's GL_Overbright_f callback runs
// R_RebuildAllLightmaps (gl_rmisc.c, r_brush.c).
let _oldFullbright = 0;

/** Latches gl_overbright for R_BuildLightMap and the world shader's scale. */
function R_LatchOverbright(): void {
  lightmap_overbright = gl_overbright.value !== 0;
  GL_SetLightmapScale(lightmap_overbright === true ? 2 : 1);
}

function R_CheckLightmapCvars(): void {
  GL_SetLightmapOnly(r_lightmap.value ? 1 : 0);

  const fullbright = r_fullbright.value ? 1 : 0;
  const overbright = gl_overbright.value !== 0;
  if (
    fullbright === _oldFullbright && overbright === lightmap_overbright
  ) {
    return;
  }
  _oldFullbright = fullbright;
  R_LatchOverbright();

  // Same models as GL_BuildLightmaps; inline submodels ('*n') share the
  // world's surface array.
  const cl = r_bound.r_world;
  if (cl === null) return;
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = cl.model_precache[j];
    if (m == null) {
      break;
    }
    if (m.surfaces == null || (m.name && m.name.charAt(0) === "*")) {
      continue;
    }

    for (let i = 0; i < m.numsurfaces; i++) {
      const surf = m.surfaces[i];
      // the surfaces GL_CreateSurfaceLightmap gave a lightmap
      if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTILED)) {
        continue;
      }

      const offset = (surf.light_t * BLOCK_WIDTH + surf.light_s) *
        lightmap_bytes;
      R_BuildLightMap(
        surf,
        lightmaps[surf.lightmaptexturenum],
        offset,
        BLOCK_WIDTH * lightmap_bytes,
      );
      lightmap_modified[surf.lightmaptexturenum] = true;

      // R_BlendLightmaps uploads only lightmap_rectchange, so mark the
      // whole block.
      const theRect = lightmap_rectchange[surf.lightmaptexturenum];
      theRect.l = 0;
      theRect.t = 0;
      theRect.w = BLOCK_WIDTH;
      theRect.h = BLOCK_HEIGHT;
    }
  }
}

/**
 * Converts texels start to end of a lightmap block (255 - light: GL_LUMINANCE,
 * one byte a texel, or GL_RGBA, r, g and b in four bytes) to the RGBA
 * brightness of its texture.
 */
function R_LightmapToRGBA(
  src: Uint8Array,
  dstData: THREE.TypedArray,
  start: number,
  end: number,
): void {
  if (lightmap_bytes === 4) {
    for (let p = start * 4, e = end * 4; p < e; p += 4) {
      dstData[p] = 255 - src[p];
      dstData[p + 1] = 255 - src[p + 1];
      dstData[p + 2] = 255 - src[p + 2];
      dstData[p + 3] = 255;
    }

    return;
  }

  for (let p = start; p < end; p++) {
    const val = 255 - src[p];
    dstData[p * 4] = val;
    dstData[p * 4 + 1] = val;
    dstData[p * 4 + 2] = val;
    dstData[p * 4 + 3] = 255;
  }
}

// R_UploadLightmapRect
//
// The upload half of R_BlendLightmaps for lightmap block i. GLQuake sends only
// the changed rows:
// 	glTexSubImage2D (GL_TEXTURE_2D, 0, 0, theRect->t, BLOCK_WIDTH, theRect->h, ...)
// Three.js has no sub-image upload on the texture itself, so convert those rows
// of the block (255 - light) to the texture's RGBA brightness and, on WebGL2,
// hand them to the backend's copyTextureToTexture, which sends CPU data with one
// texSubImage2D (R_UploadLightmapRows); on WebGPU, or without a renderer
// (tests, server), re-upload the block.
//
// The world's batches sample the lightmap arrays (R_BuildWorldMeshes), whose
// layers share the block textures' data, so the same converted rows serve
// both. A block's own texture is then uploaded only if something else samples
// it (lightmap_gpu_used: a brush entity, lit water, a world batch that kept a
// texture of its own): a block the array alone shows is sent once, not twice.
// WebGL2 sends the rect's rows into the array's layer. Three.js has no row
// range for an array layer on WebGPU: addLayerUpdate re-sends the whole layer,
// 64 KB, which is what the block texture's re-upload sends too, so WebGPU is
// not slower than before for a block it shows only through the array.
let _lightmapUploadSrc: THREE.DataTexture | null = null; // shares the block's image
const _lightmapSrcRegion = {
  min: { x: 0, y: 0 },
  max: { x: BLOCK_WIDTH, y: 0 },
};
const _lightmapDstPosition = { x: 0, y: 0, z: 0 };

/**
 * Sends rows t to t + h of block tex's image into dst (layer z of a lightmap
 * array, or the block's own texture at z 0) with WebGL2's texSubImage, after
 * the renderer has uploaded dst if it is still pending.
 *
 * It takes that path only for a source texture the renderer has never seen.
 * renderer.copyTextureToTexture registers its source first (a version-0 source
 * gets a placeholder with no storage), so the backend then copies through a
 * framebuffer from a zero-size attachment: GL_INVALID_FRAMEBUFFER_OPERATION on
 * every call and no update. So call the backend directly, after
 * renderer.initTexture, which is the other half of what
 * renderer.copyTextureToTexture does.
 */
function R_UploadLightmapRows(
  tex: THREE.DataTexture,
  dst: THREE.Texture,
  z: number,
  theRect: glRect_t,
  r: RendererLike,
): void {
  // Never passed to the renderer itself, so the backend never holds GPU state
  // for it.
  if (_lightmapUploadSrc === null) {
    _lightmapUploadSrc = new THREE.DataTexture();
  }
  _lightmapUploadSrc.image = tex.image;

  _lightmapSrcRegion.min.y = theRect.t;
  _lightmapSrcRegion.max.y = theRect.t + theRect.h;
  _lightmapDstPosition.y = theRect.t;
  _lightmapDstPosition.z = z;
  // isWebGLBackend: three's WebGL2 renderer, which has initTexture, and its
  // WebGLBackend
  r.initTexture!(dst);
  (r.backend as WebGLLightmapBackend).copyTextureToTexture(
    _lightmapUploadSrc,
    dst,
    _lightmapSrcRegion,
    _lightmapDstPosition,
  );
}

export function R_UploadLightmapRect(
  i: number,
  theRect: glRect_t,
  r: RendererLike | null,
): void {
  const tex = lightmapTextures[i];
  if (tex == null || tex.image == null || tex.image.data == null) {
    return;
  }
  if (theRect.h <= 0) {
    return;
  }

  R_LightmapToRGBA(
    lightmaps[i],
    tex.image.data,
    theRect.t * BLOCK_WIDTH,
    (theRect.t + theRect.h) * BLOCK_WIDTH,
  );

  const webgl = r !== null && r.backend?.isWebGLBackend === true;
  const n = Math.floor(i / WORLD_ARRAY_MAX_LAYERS);
  const array = _lightmapArrays[n];
  if (array !== undefined) {
    const layer = i % WORLD_ARRAY_MAX_LAYERS;
    if (r === null) {
      array.needsUpdate = true;
    } else if (webgl) {
      R_UploadLightmapRows(tex, array, layer, theRect, r);
    } else if (_lightmapArrayFresh[n]) {
      // never uploaded: a layer update would send only that layer
      r.initTexture!(array);
      _lightmapArrayFresh[n] = false;
    } else {
      array.addLayerUpdate(layer);
      array.needsUpdate = true;
    }
    if (lightmap_gpu_used[i] !== 1) return;
  }

  // WebGPUBackend.copyTextureToTexture is a GPU-to-GPU
  // GPUCommandEncoder.copyTextureToTexture, which fails validation for a
  // CPU-only DataTexture backed by a 1x1 placeholder GPUTexture, so WebGPU
  // sends the 128x128 RGBA block via needsUpdate (device.queue.writeTexture).
  if (r == null || !webgl) {
    tex.needsUpdate = true;
    return;
  }

  R_UploadLightmapRows(tex, tex, 0, theRect, r);
}

/**
 * Web-only (see gl_contextloss.ts). After a WebGL context restore every lightmap
 * texture must be uploaded again from scratch. Three.js does that on its own
 * from the texture's image data, but that data is only current for rows
 * R_UploadLightmapRect has already converted: rows changed while the context
 * was lost (animated styles, dynamic lights) are still waiting in
 * lightmap_rectchange. Mark every block fully modified, so the next
 * R_BlendLightmaps converts and uploads all of it, and bump each texture's
 * version so the whole image is sent as a fresh texture.
 */
export function R_LightmapsContextRestored(): void {
  for (let i = 0; i < r_state.lightmap_count; i++) {
    lightmap_modified[i] = true;
    const theRect = lightmap_rectchange[i];
    theRect.l = 0;
    theRect.t = 0;
    theRect.w = BLOCK_WIDTH;
    theRect.h = BLOCK_HEIGHT;

    const tex = lightmapTextures[i];
    if (tex != null) tex.needsUpdate = true;
  }
  // forEach skips the arrays no batch made
  _lightmapArrays.forEach((array, n) => {
    array!.needsUpdate = true;
    _lightmapArrayFresh[n] = true;
  });
}

VID_RegisterContextRestoredHook(R_LightmapsContextRestored);

export function R_BlendLightmaps(): void {
  R_CheckLightmapCvars();

  // GLQuake returns here when gl_texsort is 0 (gl_rsurf.c R_BlendLightmaps:
  // "if (!gl_texsort.value) return;"), because R_DrawSequentialPoly then
  // uploads each changed block itself as it binds it (the
  // glTexSubImage2D in its lightmapped and underwater branches). The port's
  // R_DrawSequentialPoly binds no lightmap, and R_DrawBrushModel marks blocks
  // through R_RenderDynamicLightmaps whatever gl_texsort is, so the upload
  // loop below runs in both modes. Without it light styles and dynamic
  // lights froze with gl_texsort 0. There is no separate blend pass to
  // skip: the lightmaps are textures on the world materials.

  // In Three.js, lightmaps are applied as texture maps on materials
  // rather than blended separately. This function handles the
  // lightmap texture updates.

  for (let i = 0; i < r_state.lightmap_count; i++) {
    // Check if this lightmap was modified (by world or brush entity surfaces)
    // Don't require lightmap_polys[i] to be set - brush entities may use
    // lightmap atlases that have no visible world surfaces this frame.
    if (lightmap_modified[i]) {
      lightmap_modified[i] = false;
      const theRect = lightmap_rectchange[i];

      R_UploadLightmapRect(i, theRect, vid_state.renderer);
      theRect.l = BLOCK_WIDTH;
      theRect.t = BLOCK_HEIGHT;
      theRect.h = 0;
      theRect.w = 0;
    }

    // Lightmap polys are blended via material in Three.js path
    // No need for explicit GL blend state
  }
}

// R_DrawWaterSurfaces

export function R_DrawWaterSurfaces(): void {
  const cl_ref = r_bound.r_world;
  R_ReadFrameClock();

  if (!R_AnyLiquidTranslucent() && gl_texsort.value) {
    return;
  }

  if (!gl_texsort.value) {
    if (!waterchain) {
      return;
    }

    for (let s: msurface_t | null = waterchain; s; s = s.texturechain) {
      if (s.polys && worldGroup) {
        R_DrawTurbSurface(s, s.texinfo!.texture, worldGroup); // a face
      }
    }

    waterchain = null;
  } else {
    // r_world.worldmodel is a getter: read it once, not per texture
    const worldmodel = cl_ref !== null ? cl_ref.worldmodel : null;
    if (worldmodel === null || worldmodel === undefined) return;

    for (let i = 0; i < worldmodel.numtextures; i++) {
      const t = worldmodel.textures![i]; // set when numtextures > 0
      if (!t) continue;

      let s = t.texturechain;
      if (!s) continue;

      if (!(s.flags & SURF_DRAWTURB)) {
        continue;
      }

      for (; s; s = s.texturechain) {
        if (s.polys && worldGroup) {
          R_DrawTurbSurface(s, t, worldGroup);
        }
      }

      t.texturechain = null;
    }
  }

  // R_DrawWorld uploaded the lightmaps before these were drawn: upload what
  // lit water changed this frame, not next
  if (R_LitWaterActive()) {
    R_BlendLightmaps();
  }
}

// R_MarkLeaves

// Cached buffer for r_novis solid visibility (matches C's static byte solid[4096])
let _markleaves_solid = new Uint8Array(4096);

export function R_MarkLeaves(): void {
  // r_world.worldmodel is a getter (cl_frame.ts cl_world): read it once, not
  // twice per leaf in the loop below.
  const worldmodel = r_bound.r_world !== null ?
    r_bound.r_world.worldmodel :
    null;
  if (worldmodel === null || worldmodel === undefined) return;

  if (r_state.r_oldviewleaf === r_state.r_viewleaf && !r_novis.value) {
    _visibilityNeedsUpdate = false;
    return;
  }

  if (r_state.mirror) {
    // Mirror rendering - keep visibility from main view, don't update
    _visibilityNeedsUpdate = false;
    return;
  }

  _visibilityNeedsUpdate = true;
  const visframecount = ++r_state.r_visframecount;
  r_state.r_oldviewleaf = r_state.r_viewleaf;

  let vis;
  if (r_novis.value || r_state.r_viewleaf == null) {
    // mark everything visible (also when r_viewleaf is null - player outside map)
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (_markleaves_solid.length < numBytes) {
      _markleaves_solid = new Uint8Array(numBytes);
    }

    _markleaves_solid.fill(0xff, 0, numBytes);
    vis = _markleaves_solid;
  } else {
    vis = Mod_LeafPVS(r_state.r_viewleaf, worldmodel);
  }

  if (!vis) return;

  for (let i = 0; i < worldmodel.numleafs; i++) {
    if (vis[i >> 3] & (1 << (i & 7))) {
      // a loaded map has leafs
      let node: mnode_t | mleaf_t | null = worldmodel.leafs![i + 1];
      if (!node) continue;

      while (node) {
        if (node.visframe === visframecount) {
          break;
        }
        node.visframe = visframecount;
        node = node.parent;
      }
    }
  }
}

// R_MirrorChain

// GLQuake's R_NewMap picks the mirror texture by this name prefix.
export function R_IsMirrorTexture(t: texture_t | null | undefined): boolean {
  return t != null && typeof t.name === "string" &&
    t.name.substring(0, 10) === "window02_1";
}

export function R_MirrorChain(s: msurface_t | null): void {
  if (r_state.mirror) {
    return;
  }

  const plane = s!.plane; // DrawTextureChains passes a non-empty chain
  r_state.mirror = true;
  r_state.mirror_plane = plane;

  // GLQuake draws every surface in the chain with the first one's plane.
  // Only the coplanar ones are mirrored here; any others stay as ordinary
  // world surfaces.
  mirrorItems.length = 0;
  for (; s; s = s.texturechain) {
    if (s.plane !== plane) {
      continue;
    }

    const item = worldMirrors.get(s);
    if (item !== undefined) {
      mirrorItems.push(item);
    }
  }
}

// The mirror surfaces on mirror_plane that R_MirrorChain found this frame.
export function R_GetMirrorItems(): MirrorItem[] {
  return mirrorItems;
}

function R_ClearMirrors(): void {
  for (const item of worldMirrors.values()) {
    item.geom.dispose();
  }
  worldMirrors.clear();
  mirrorItems.length = 0;
}

// R_DrawSkyChain

let solidSkyMaterial: MeshBasicNodeMaterial | null = null;
let alphaSkyMaterial: MeshBasicNodeMaterial | null = null;

/**
 * Split out of R_DrawSkyChain (web-only) so R_WarmupMeshes can build the sky
 * materials before the first frame. The code is unchanged.
 */
function R_EnsureSkyMaterials(): void {
  // Create or update sky materials from the sky textures (TSL NodeMaterials)
  if (model_state.solidskytexture && !solidSkyMaterial) {
    solidSkyMaterial = GL_CreateSkyMaterial({
      map: model_state.solidskytexture,
      layer: "solid",
    });
  }

  if (model_state.alphaskytexture && !alphaSkyMaterial) {
    alphaSkyMaterial = GL_CreateSkyMaterial({
      map: model_state.alphaskytexture,
      layer: "alpha",
    });
  }

  // Fallback if sky textures not loaded
  if (!solidSkyMaterial) {
    solidSkyMaterial = GL_CreateSkyMaterial({
      map: null,
      layer: "solid",
      fallbackColor: 0x3366aa,
    });
  }
}

function R_DrawSkyChain(s: SkySurface): void {
  if (!worldGroup) return;

  R_EnsureSkyMaterials();

  // Skybox (gl_sky.ts): drawn on the sky surfaces in place of both layers
  const sky = Sky_GetSkyBox();
  const solidMaterial = sky !== null ?
    R_SkyBoxMaterial(sky.cubemap) :
    solidSkyMaterial!; // R_EnsureSkyMaterials made it

  // Solid sky layer (background, speed = time*8)
  const time = R_WarpTime();
  let solidSpeed = time * 8;
  solidSpeed -= (solidSpeed | 0) & ~127;
  GL_SetSolidSkySpeed(solidSpeed);
  GL_SetSkyOrigin(r_origin[0], r_origin[1], r_origin[2]);

  for (let fa: SkySurface | null = s; fa; fa = fa.texturechain) {
    if (!fa.polys) continue;

    const geometry = EmitSkyPolysQuake(fa, 0);
    if (geometry) {
      // Cache sky mesh on surface, keyed by layer
      let mesh = fa._skyMesh;
      if (!mesh) {
        mesh = R_SetStatic(new THREE.Mesh(geometry, solidMaterial));
        fa._skyMesh = mesh;
      } else {
        if (mesh.geometry !== geometry) mesh.geometry = geometry;
        mesh.material = solidMaterial;
      }

      if (mesh.parent !== worldGroup) {
        if (mesh.parent) mesh.parent.remove(mesh);
        worldGroup.add(mesh);
      }

      _waterMeshesThisFrame.add(mesh);
      _waterMeshesInScene.add(mesh);
    }
  }

  // Alpha sky layer (overlay, speed = time*16)
  if (alphaSkyMaterial && sky === null) {
    let alphaSpeed = time * 16;
    alphaSpeed -= (alphaSpeed | 0) & ~127;
    GL_SetAlphaSkySpeed(alphaSpeed);

    for (let fa: SkySurface | null = s; fa; fa = fa.texturechain) {
      if (!fa.polys) continue;

      const geometry = EmitSkyPolysQuake(fa, 1);
      if (geometry) {
        let mesh = fa._skyMesh2;
        if (!mesh) {
          mesh = R_SetStatic(new THREE.Mesh(geometry, alphaSkyMaterial));
          fa._skyMesh2 = mesh;
        } else {
          if (mesh.geometry !== geometry) mesh.geometry = geometry;
          mesh.material = alphaSkyMaterial;
        }

        if (mesh.parent !== worldGroup) {
          if (mesh.parent) mesh.parent.remove(mesh);
          worldGroup.add(mesh);
        }

        _waterMeshesThisFrame.add(mesh);
        _waterMeshesInScene.add(mesh);
      }
    }
  }
}

// R_WarmupMeshes
//
// Web-only (gl_warmup.ts). Three.js builds a water or sky program the first
// time one is drawn, and the world's sky and water meshes only exist once a
// frame has drawn them. This returns one throwaway mesh per material the
// level's textures will use, with the geometry attributes the real meshes
// have, so gl_warmup.ts can compile their programs behind the loading
// plaque. The meshes are never added to the scene. The water materials are
// the ones DrawGLWaterPoly will use (cached by texture); the sky ones are
// the ones R_DrawSkyChain will use.

let _warmWaterGeometry: THREE.BufferGeometry | null = null;
let _warmWaterBatch: THREE.BatchedMesh | null = null;
let _warmSkyGeometry: THREE.BufferGeometry | null = null;
const _warmMeshes: THREE.Mesh[] = [];

function R_WarmupGeometry(withNormals: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(9), 3),
  );
  if (withNormals === true) {
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(9), 3),
    );
  }
  geometry.setAttribute(
    "uv",
    new THREE.BufferAttribute(new Float32Array(6), 2),
  );
  if (withNormals === true) {
    geometry.setAttribute(
      "uv1",
      new THREE.BufferAttribute(new Float32Array(6), 2),
    );
  }
  return geometry;
}

function R_WarmupMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export function R_WarmupMeshes(
  worldmodel: model_t | null | undefined,
): THREE.Mesh[] {
  _warmMeshes.length = 0;
  if (
    worldmodel === null || worldmodel === undefined ||
    worldmodel.textures === null || worldmodel.textures === undefined
  ) return _warmMeshes;

  let water: texture_t | null = null;
  let hasSky = false;
  for (let i = 0; i < worldmodel.numtextures; i++) {
    const t = worldmodel.textures[i];
    if (
      t === null || t === undefined || t.name === null || t.name === undefined
    ) continue;
    if (
      water === null && t.name.charCodeAt(0) === 42 && t.gl_texture !== null &&
      t.gl_texture !== undefined
    ) water = t; // '*'
    if (t.name.substring(0, 3) === "sky") hasSky = true;
  }

  if (water !== null) {
    if (_warmWaterGeometry === null) {
      _warmWaterGeometry = R_WarmupGeometry(true);
    }
    // the opaque and the r_wateralpha < 1 (transparent) variants
    _warmMeshes.push(
      R_WarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 1)),
    );
    _warmMeshes.push(
      R_WarmupMesh(_warmWaterGeometry, _getWaterMaterial(water, 0.5)),
    );
    // the world's liquids are BatchedMeshes with a FrontSide material (a
    // program of their own); the real batches cover the opaque variant
    if (_warmWaterBatch === null) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(9), 3),
      );
      geometry.setAttribute(
        "uv",
        new THREE.BufferAttribute(new Float32Array(6), 2),
      );
      _warmWaterBatch = new THREE.BatchedMesh(1, 3, 0);
      _warmWaterBatch.frustumCulled = false;
      _warmWaterBatch.addInstance(_warmWaterBatch.addGeometry(geometry));
    }
    _warmWaterBatch.material = _getWaterMaterial(water, 0.5, true);
    _warmMeshes.push(_warmWaterBatch);
  }

  if (hasSky === true) {
    if (_warmSkyGeometry === null) _warmSkyGeometry = R_WarmupGeometry(false);
    R_EnsureSkyMaterials();
    const sky = Sky_GetSkyBox();
    _warmMeshes.push(
      R_WarmupMesh(
        _warmSkyGeometry,
        // R_EnsureSkyMaterials made solidSkyMaterial
        sky !== null ? R_SkyBoxMaterial(sky.cubemap) : solidSkyMaterial!,
      ),
    );
    if (sky === null && alphaSkyMaterial !== null) {
      _warmMeshes.push(R_WarmupMesh(_warmSkyGeometry, alphaSkyMaterial));
    }
  }

  return _warmMeshes;
}

// AllocBlock
//
// Returns a texture number and the position inside it

export function AllocBlock(
  w: number,
  h: number,
  outX: { value: number },
  outY: { value: number },
): number {
  // ericw (QuakeSpasm) -- rather than searching starting at lightmap 0 every
  // time, start at the last lightmap we allocated a surface in. This makes
  // AllocBlock much faster on large levels, at a cost of not quite packing
  // lightmaps as tightly (uses ~5% more lightmaps).
  for (
    let texnum = last_lightmap_allocated;
    texnum < MAX_SANITY_LIGHTMAPS;
    texnum++
  ) {
    if (texnum === r_state.lightmap_count) {
      r_state.lightmap_count++;
      GL_GrowLightmaps(r_state.lightmap_count);
      // QuakeSpasm callocs each new block; blocks here are reused
      // across maps, so clear the old map's state instead.
      lightmaps[texnum].fill(0);
      lightmap_polys[texnum] = null;
      lightmap_modified[texnum] = false;
      // as we're only tracking one texture, we don't need multiple
      // copies of allocated any more.
      allocated.fill(0);
    }

    let best = BLOCK_HEIGHT;

    for (let i = 0; i < BLOCK_WIDTH - w; i++) {
      let best2 = 0;
      let j;

      for (j = 0; j < w; j++) {
        if (allocated[i + j] >= best) {
          break;
        }
        if (allocated[i + j] > best2) {
          best2 = allocated[i + j];
        }
      }

      if (j === w) {
        // this is a valid spot
        outX.value = i;
        outY.value = best = best2;
      }
    }

    if (best + h > BLOCK_HEIGHT) {
      continue;
    }

    for (let i = 0; i < w; i++) {
      allocated[outX.value + i] = best + h;
    }

    last_lightmap_allocated = texnum;
    return texnum;
  }

  Sys_Error("AllocBlock: full");
}

// BuildSurfaceDisplayList
//
// Reconstructs polygon from BSP edges and computes texture coordinates.
// In Three.js, we build BufferGeometry instead of glpoly_t display lists.

export function BuildSurfaceDisplayList(fa: msurface_t): void {
  if (!currentmodel) return;

  // GL_BuildLightmaps sets currentmodel and r_pcurrentvertbase from a loaded
  // brush model; Mod_LoadFaces gives every face a texinfo with a texture
  const pedges = currentmodel.edges!;
  const lnumverts = fa.numedges;

  // create glpoly_t equivalent
  const poly = {
    next: fa.polys,
    flags: fa.flags,
    numverts: lnumverts,
    verts: new Float32Array(lnumverts * VERTEXSIZE),
    chain: null,
  };

  fa.polys = poly;

  for (let i = 0; i < lnumverts; i++) {
    const lindex = currentmodel.surfedges![fa.firstedge + i];
    let vec;

    if (lindex > 0) {
      const r_pedge = pedges[lindex];
      vec = r_pcurrentvertbase![r_pedge.v[0]].position;
    } else {
      const r_pedge = pedges[-lindex];
      vec = r_pcurrentvertbase![r_pedge.v[1]].position;
    }

    // texture coordinates
    let s = DotProduct(vec, fa.texinfo!.vecs[0]) + fa.texinfo!.vecs[0][3];
    s /= fa.texinfo!.texture!.width;

    let t = DotProduct(vec, fa.texinfo!.vecs[1]) + fa.texinfo!.vecs[1][3];
    t /= fa.texinfo!.texture!.height;

    const vi = i * VERTEXSIZE;
    poly.verts[vi + 0] = vec[0];
    poly.verts[vi + 1] = vec[1];
    poly.verts[vi + 2] = vec[2];
    poly.verts[vi + 3] = s;
    poly.verts[vi + 4] = t;

    // lightmap texture coordinates
    s = DotProduct(vec, fa.texinfo!.vecs[0]) + fa.texinfo!.vecs[0][3];
    s -= fa.texturemins[0];
    s += fa.light_s * 16;
    s += 8;
    s /= BLOCK_WIDTH * 16;

    t = DotProduct(vec, fa.texinfo!.vecs[1]) + fa.texinfo!.vecs[1][3];
    t -= fa.texturemins[1];
    t += fa.light_t * 16;
    t += 8;
    t /= BLOCK_HEIGHT * 16;

    poly.verts[vi + 5] = s;
    poly.verts[vi + 6] = t;
  }

  // remove co-linear points
  if (!gl_keeptjunctions.value && !(fa.flags & SURF_UNDERWATER)) {
    let numverts = poly.numverts;
    for (let i = 0; i < numverts; i++) {
      const prevIdx = ((i + numverts - 1) % numverts) * VERTEXSIZE;
      const thisIdx = i * VERTEXSIZE;
      const nextIdx = ((i + 1) % numverts) * VERTEXSIZE;

      // Use cached buffers to avoid per-iteration allocations (Golden Rule #4)
      const v1 = _colinear_v1;
      const v2 = _colinear_v2;

      v1[0] = poly.verts[thisIdx + 0] - poly.verts[prevIdx + 0];
      v1[1] = poly.verts[thisIdx + 1] - poly.verts[prevIdx + 1];
      v1[2] = poly.verts[thisIdx + 2] - poly.verts[prevIdx + 2];
      VectorNormalize(v1);

      v2[0] = poly.verts[nextIdx + 0] - poly.verts[prevIdx + 0];
      v2[1] = poly.verts[nextIdx + 1] - poly.verts[prevIdx + 1];
      v2[2] = poly.verts[nextIdx + 2] - poly.verts[prevIdx + 2];
      VectorNormalize(v2);

      const COLINEAR_EPSILON = 0.001;
      if (
        (Math.abs(v1[0] - v2[0]) <= COLINEAR_EPSILON) &&
        (Math.abs(v1[1] - v2[1]) <= COLINEAR_EPSILON) &&
        (Math.abs(v1[2] - v2[2]) <= COLINEAR_EPSILON)
      ) {
        // remove this vertex by shifting subsequent vertices
        for (let j = i + 1; j < numverts; j++) {
          for (let k = 0; k < VERTEXSIZE; k++) {
            poly.verts[(j - 1) * VERTEXSIZE + k] =
              poly.verts[j * VERTEXSIZE + k];
          }
        }

        numverts--;
        nColinElim++;
        i--;
      }
    }

    poly.numverts = numverts;
  }
}

// GL_CreateSurfaceLightmap

export function GL_CreateSurfaceLightmap(surf: msurface_t): void {
  // QuakeSpasm/Ironwail: SURF_DRAWTILED (sky, TEX_SPECIAL liquids); a lit
  // liquid gets a lightmap (R_IsLitTurb)
  if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTILED)) {
    return;
  }

  const smax = (surf.extents[0] >> 4) + 1;
  const tmax = (surf.extents[1] >> 4) + 1;

  const outX = { value: 0 };
  const outY = { value: 0 };
  surf.lightmaptexturenum = AllocBlock(smax, tmax, outX, outY);
  surf.light_s = outX.value;
  surf.light_t = outY.value;

  const offset = (surf.light_t * BLOCK_WIDTH + surf.light_s) * lightmap_bytes;
  R_BuildLightMap(
    surf,
    lightmaps[surf.lightmaptexturenum],
    offset,
    BLOCK_WIDTH * lightmap_bytes,
  );
}

// GL_BuildLightmaps
//
// Builds the lightmap texture with all the surfaces from all brush models.
// In Three.js, we create THREE.DataTexture objects for each lightmap atlas.

export const lightmapTextures: THREE.DataTexture[] = [];

// The lightmap blocks as layers of texture arrays, which the world's merged
// batches sample (a vertex names its block's layer). One array holds
// WORLD_ARRAY_MAX_LAYERS blocks, the layers every device allows, so array n
// has blocks n * WORLD_ARRAY_MAX_LAYERS onwards: block i is layer
// i % WORLD_ARRAY_MAX_LAYERS of it. The block textures' data are views of the
// arrays' data, so converting rows for one updates the other.
// R_BuildWorldMeshes makes an array when a batch uses it.
const _lightmapArrays: (THREE.DataArrayTexture | undefined)[] = [];
// the data every block texture and array views: one RGBA block a layer
let _lightmapShared: Uint8Array | null = null;
// by array: not yet uploaded whole by the renderer (a layer update would send
// only one layer of it)
const _lightmapArrayFresh: boolean[] = [];
// 1 for a block something other than the array samples (R_UploadLightmapRect)
const lightmap_gpu_used: number[] = [];

// R_BuildWorldMeshes
//
// Surfaces whose textures fit a texture array (gl_world_arrays.ts) go into one
// BatchedMesh per (texture size, lit, underwater, fence, map region), each
// surface an instance with its texture layer and lightmap page in vertex
// attributes; the rest keep one BatchedMesh per (texture, lightmap) combo.
// Visibility is toggled via setVisibleAt(). A batch's surfaces are in leaf
// order (WorldSurfaceData.order), so the ones the PVS shows sit side by side
// and R_MergeBatchDraws (gl_world_batch.ts) draws each run as one call.

// Batch key for each texture_t, assigned on first use (was Math.random())
let _batchBuildId = 0;

function R_BuildWorldMeshes(): void {
  const cl_ref = r_bound.r_world;
  if (!cl_ref || !cl_ref.worldmodel) return;

  if (!worldGroup) {
    worldGroup = R_SetStatic(new THREE.Group());
    worldGroup.name = "quake_world";
    if (r_state.scene) r_state.scene.add(worldGroup);
  }

  const worldmodel = cl_ref.worldmodel;

  // Clear previous batch data
  instanceVisInfo.length = 0;
  R_ClearMirrors();
  worldBatchedMeshes.length = 0;
  worldAnimatedMeshes.length = 0;

  // Build a mapping from surface to ALL leaves that contain it.
  // A surface is visible if ANY of its containing leaves is visible (PVS).
  const surfaceToLeaves = new Map<msurface_t, mleaf_t[]>();

  for (let leafIdx = 1; leafIdx <= worldmodel.numleafs; leafIdx++) {
    const leaf = worldmodel.leafs![leafIdx]; // a loaded map has leafs
    if (!leaf) continue;
    if (leaf.contents === -2) continue; // CONTENTS_SOLID

    if (leaf.firstmarksurface && leaf.nummarksurfaces > 0) {
      for (let j = 0; j < leaf.nummarksurfaces; j++) {
        const surf = leaf.firstmarksurface[j];
        if (!surf) continue;

        if (!surfaceToLeaves.has(surf)) {
          surfaceToLeaves.set(surf, []);
        }

        surfaceToLeaves.get(surf)!.push(leaf); // set above
      }
    }
  }

  // First pass: collect geometry data per (texture, lightmap)
  const batchGroups = R_CollectWorldBatchGroups(worldmodel, surfaceToLeaves);

  // Identity matrix for all geometries (already in world space)
  const identityMatrix = new THREE.Matrix4();

  // Second pass: the surfaces whose textures fit texture arrays go to merged
  // batches (a few dozen for a map), the rest to a batch a (texture, lightmap
  // block) as before
  R_ReadFrameClock();
  const merge = R_MergeWorldBatchGroups(batchGroups);
  WorldArrays_Build();
  WorldArrays_Animate(R_WorldArrayFrame);
  for (const m of merge.merged) {
    const material = GL_RegisterCullMaterial(GL_CreateWorldArrayMaterial({
      diffuseArray: m.ref.cls.diffuseArray!,
      fullbrightArray: m.ref.cls.fullbrightArray,
      layerMap: m.ref.cls.layerMap,
      lightmapArray: m.lit ? R_LightmapArray(m.lightmapArray) : null,
      underwater: m.underwater,
      alphaTest: m.cutout ? FENCE_ALPHATEST : 0,
    }));
    const batchedMesh = new THREE.BatchedMesh(
      m.totalGeoms,
      m.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );
    R_NameWorldBatch(
      batchedMesh,
      "world_" + m.ref.cls.w + "x" + m.ref.cls.h + "_c" + m.ref.cls.id +
        (m.lit ? "_lit" : "_unlit") + (m.cutout ? "_fence" : "") +
        "_r" + m.cell + (m.lightmapArray > 0 ? "_lm" + m.lightmapArray : ""),
      m.underwater,
    );
    for (const item of m.items) {
      const geoId = batchedMesh.addGeometry(
        R_WorldSurfaceGeometry(
          item.sd,
          item.ref.code,
          item.sd.surf.lightmaptexturenum % WORLD_ARRAY_MAX_LAYERS,
        ),
      );
      const instanceId = batchedMesh.addInstance(geoId);
      batchedMesh.setMatrixAt(instanceId, identityMatrix);
      R_AddWorldInstance(batchedMesh, instanceId, item.sd, item.t);
    }
    worldGroup.add(batchedMesh);
    worldBatchedMeshes.push(batchedMesh);
  }

  for (const group of merge.rest) {
    const t = group.texture;
    const animTex = R_TextureAnimationFrame(t, 0);
    const diffuse = animTex != null && animTex.gl_texture != null ?
      animTex.gl_texture :
      t.gl_texture;
    const lmTex = lightmapTextures[group.lmNum];
    if (lmTex != null) lightmap_gpu_used[group.lmNum] = 1;
    const material = R_CreateWorldMaterial(diffuse, lmTex, group.underwater);

    // Create BatchedMesh with capacity for all geometries in this group
    const batchedMesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );

    // Name for debugging (texture name + lightmap number); underwater
    // batches skip frustum culling
    R_InitWorldBatch(batchedMesh, group);

    // Add each surface's geometry to the batch
    for (const surfData of group.surfaceData) {
      // Add geometry, then create an instance of it. addGeometry copies the
      // vertices, so a scratch geometry carries them.
      const geoId = batchedMesh.addGeometry(R_WorldSurfaceGeometry(surfData));
      const instanceId = batchedMesh.addInstance(geoId);
      batchedMesh.setMatrixAt(instanceId, identityMatrix);
      R_AddWorldInstance(batchedMesh, instanceId, surfData, t);
    }

    worldGroup.add(batchedMesh);
    worldBatchedMeshes.push(batchedMesh);
    if (t.anim_total > 0) {
      worldAnimatedMeshes.push({ mesh: batchedMesh, baseTexture: t });
    }
  }

  // The liquids (a group of their own: see waterGroup)
  R_BuildWaterBatches(worldmodel, surfaceToLeaves);

  // Batches stay visible until R_UpdateWorldVisibility first runs for this map
  _worldBatchVisibleCount = new Uint32Array(worldBatchedMeshes.length);
}

/** Registers a world instance for the PVS pass and, on a mirror, gl_rmirror. */
function R_AddWorldInstance(
  batchedMesh: THREE.BatchedMesh,
  instanceId: number,
  surfData: WorldSurfaceData,
  t: BatchTexture,
): void {
  // Store instance with ALL its leaves for visibility updates
  // Surface is visible if ANY of its leaves is visible
  instanceVisInfo.push({
    batch: batchedMesh,
    batchIndex: worldBatchedMeshes.length,
    instanceId: instanceId,
    leaves: surfData.leaves,
  });

  if (surfData.mirrorGeom != null) {
    worldMirrors.set(surfData.surf, {
      surf: surfData.surf,
      geom: surfData.mirrorGeom,
      texture: t.gl_texture,
      batch: batchedMesh,
      instanceId: instanceId,
    });
  }
}

/** The texture of base's animation on the clock R_ReadFrameClock last read. */
function R_WorldArrayFrame(base: texture_t): QuakeTexture | null {
  return R_TextureAnimationFrame(base, 0).gl_texture;
}

/**
 * Lightmap array n over the blocks' shared data, made on first use for the
 * map (null without blocks for it).
 */
export function R_LightmapArray(n = 0): THREE.DataArrayTexture | null {
  const made = _lightmapArrays[n];
  if (made !== undefined) return made;
  const first = n * WORLD_ARRAY_MAX_LAYERS;
  const layers = Math.min(
    r_state.lightmap_count - first,
    WORLD_ARRAY_MAX_LAYERS,
  );
  if (_lightmapShared === null || layers <= 0) return null;
  const blockBytes = BLOCK_WIDTH * BLOCK_HEIGHT * 4;
  const arr = new THREE.DataArrayTexture(
    _lightmapShared.subarray(
      first * blockBytes,
      (first + layers) * blockBytes,
    ),
    BLOCK_WIDTH,
    BLOCK_HEIGHT,
    layers,
  );
  arr.name = "world_lightmaps";
  arr.format = THREE.RGBAFormat;
  arr.type = THREE.UnsignedByteType;
  arr.minFilter = THREE.LinearFilter;
  arr.magFilter = THREE.LinearFilter;
  arr.generateMipmaps = false;
  arr.flipY = false;
  // the raw lightmap byte, as the block textures hold it
  arr.colorSpace = THREE.NoColorSpace;
  arr.needsUpdate = true;
  _lightmapArrayFresh[n] = true;
  _lightmapArrays[n] = arr;
  return arr;
}

/** A merged world batch: surfaces of many textures, and so of many groups. */
export interface WorldMergedBatch {
  ref: WorldTextureRef;
  lit: boolean;
  /** the lightmap array its blocks are in (R_LightmapArray), 0 when unlit */
  lightmapArray: number;
  underwater: boolean;
  cutout: boolean;
  /** the map region (R_WorldBatchRegions), 0 for an underwater batch */
  cell: number;
  totalVerts: number;
  totalGeoms: number;
  items: { sd: WorldSurfaceData; ref: WorldTextureRef; t: BatchTexture }[];
}

/**
 * The edge of a map region (R_MergeWorldBatchGroups), in map units. A merged
 * batch spans one region, so Three.js's whole-batch frustum test still drops
 * the ones off screen: a batch spanning the map is never culled, and the
 * prototype (docs/perf-world-batches-2026-12.md) then drew every surface the
 * PVS shows, +7 to +19% triangles and +20-30% WebGPU draws. The edge is the
 * larger of the least and a fraction of the map's longest side.
 */
export const WORLD_REGION_MIN_EDGE = 512;
export const WORLD_REGIONS_PER_SIDE = 6;

/**
 * Second pass of R_BuildWorldMeshes: merges the groups of
 * R_CollectWorldBatchGroups whose textures fit texture arrays by (array,
 * lit, lightmap array, underwater, fence, map region) and returns the groups
 * that don't. It leaves every batch's surfaces in WorldSurfaceData.order.
 * The region is a cell of a grid over the surfaces' centres, taken in surface
 * order, so the batches and their instances come out in the same order every
 * time. An underwater batch is not split: it skips the frustum test anyway
 * (R_InitWorldBatch).
 */
export function R_MergeWorldBatchGroups(
  batchGroups: Map<number, WorldBatchGroup>,
): { merged: WorldMergedBatch[]; rest: WorldBatchGroup[] } {
  const rest: WorldBatchGroup[] = [];
  const kept: { group: WorldBatchGroup; ref: WorldTextureRef }[] = [];
  let min0 = Infinity;
  let min1 = Infinity;
  let min2 = Infinity;
  let max0 = -Infinity;
  let max1 = -Infinity;
  let max2 = -Infinity;

  for (const group of batchGroups.values()) {
    const ref = WorldArrays_Add(group.texture);
    if (ref === null) {
      rest.push(group);
      continue;
    }
    kept.push({ group, ref });
    for (const sd of group.surfaceData) {
      R_SurfaceCenter(sd.surf, _regionCenter);
      if (_regionCenter[0] < min0) min0 = _regionCenter[0];
      if (_regionCenter[1] < min1) min1 = _regionCenter[1];
      if (_regionCenter[2] < min2) min2 = _regionCenter[2];
      if (_regionCenter[0] > max0) max0 = _regionCenter[0];
      if (_regionCenter[1] > max1) max1 = _regionCenter[1];
      if (_regionCenter[2] > max2) max2 = _regionCenter[2];
    }
  }

  const longest = Math.max(max0 - min0, max1 - min1, max2 - min2);
  const edge = Math.max(
    WORLD_REGION_MIN_EDGE,
    longest / WORLD_REGIONS_PER_SIDE,
  );

  const merged: WorldMergedBatch[] = [];
  // key (array, lightmap array, lit, underwater, fence) -> region -> batch
  const byKey = new Map<number, Map<number, WorldMergedBatch>>();
  for (const { group, ref } of kept) {
    const t = group.texture;
    const diffuse = R_TextureAnimationFrame(t, 0).gl_texture ?? t.gl_texture;
    const cutout = R_SurfaceAlphaTest(diffuse) !== 0;
    const lit = lightmapTextures[group.lmNum] != null;
    const lightmapArray = lit ?
      Math.floor(group.lmNum / WORLD_ARRAY_MAX_LAYERS) :
      0;
    // fewer than 65536 texture arrays
    const key = (lightmapArray * 65536 + ref.cls.id) * 8 + (lit ? 1 : 0) +
      (group.underwater ? 2 : 0) + (cutout ? 4 : 0);
    let regions = byKey.get(key);
    if (regions === undefined) {
      regions = new Map();
      byKey.set(key, regions);
    }
    for (const sd of group.surfaceData) {
      let cell = 0;
      if (!group.underwater) {
        R_SurfaceCenter(sd.surf, _regionCenter);
        // up to 255 cells a side
        const ix = Math.min(255, ((_regionCenter[0] - min0) / edge) | 0);
        const iy = Math.min(255, ((_regionCenter[1] - min1) / edge) | 0);
        const iz = Math.min(255, ((_regionCenter[2] - min2) / edge) | 0);
        cell = ix + 256 * (iy + 256 * iz);
      }
      let m = regions.get(cell);
      if (m === undefined) {
        m = {
          ref,
          lit,
          lightmapArray,
          underwater: group.underwater,
          cutout,
          cell,
          totalVerts: 0,
          totalGeoms: 0,
          items: [],
        };
        regions.set(cell, m);
        merged.push(m);
      }
      m.totalVerts += (sd.surf.polys!.numverts - 2) * 3;
      m.totalGeoms++;
      m.items.push({ sd, ref, t });
    }
  }
  // Order each batch's surfaces by leaf, so the ones the PVS shows sit side by
  // side in its vertex buffer and WorldBatchedMesh draws them as one
  for (const m of merged) m.items.sort((a, b) => a.sd.order - b.sd.order);
  for (const group of rest) {
    group.surfaceData.sort((a, b) => a.order - b.order);
  }
  return { merged, rest };
}

const _regionCenter = new Float32Array(3);

/** The mean of a surface's polygon vertices, into out. */
function R_SurfaceCenter(surf: msurface_t, out: Float32Array): void {
  const p = surf.polys!; // R_CollectWorldBatchGroups kept surfaces with polys
  const verts = p.verts as Float32Array;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < p.numverts; i++) {
    x += verts[i * VERTEXSIZE];
    y += verts[i * VERTEXSIZE + 1];
    z += verts[i * VERTEXSIZE + 2];
  }
  out[0] = x / p.numverts;
  out[1] = y / p.numverts;
  out[2] = z / p.numverts;
}

/**
 * First pass of R_BuildWorldMeshes: group the world's drawn surfaces by
 * (texture, lightmap). SURF_UNDERWATER surfaces get their own groups, because
 * gl_rsurf.c draws them with DrawGLWaterPoly and here their batch takes the
 * warping material.
 */
export function R_CollectWorldBatchGroups(
  worldmodel: model_t,
  surfaceToLeaves: Map<msurface_t, mleaf_t[]>,
): Map<number, WorldBatchGroup> {
  // Each surface stores its geometry and ALL leaves that contain it
  // Structure: batchGroups: Map<texKey, { texture, lmNum, totalVerts, totalGeoms, surfaceData: Array<{geom, leaves}> }>
  const batchGroups = new Map<number, WorldBatchGroup>();

  R_NumberLeaves(worldmodel);

  const surfStart = worldmodel.firstmodelsurface || 0;
  const surfEnd = surfStart +
    (worldmodel.nummodelsurfaces || worldmodel.numsurfaces);

  for (let k = surfStart; k < surfEnd; k++) {
    const surf = worldmodel.surfaces![k]; // a loaded map has surfaces
    if (!surf) continue;
    if (surf.flags & (SURF_DRAWSKY | SURF_DRAWTURB)) continue;
    if (!surf.polys) continue;
    if (!surf.texinfo || !surf.texinfo.texture) continue;

    const t: BatchTexture = surf.texinfo.texture;
    if (!t.gl_texture) continue;

    // Get all leaves that contain this surface
    const leaves = surfaceToLeaves.get(surf);
    if (!leaves || leaves.length === 0) continue;

    // DrawGLPoly draws nothing for fewer than 3 vertices
    if (surf.polys.numverts < 3) continue;

    // gl_rsurf.c R_RenderBrushPoly: SURF_UNDERWATER surfaces take
    // DrawGLWaterPoly (the same static geometry as DrawGLPoly), and their
    // batch gets the warping material. R_BuildWorldMeshes writes the
    // vertices into the batch (R_WorldSurfaceGeometry), so no per-surface
    // BufferGeometry is built here.
    const underwater = (surf.flags & SURF_UNDERWATER) !== 0;

    // by name: mirrortexturenum is only set after the world meshes are built
    const isMirrorTexture = R_IsMirrorTexture(t);

    const lmNum = surf.lightmaptexturenum;
    // numeric key (texture id, lightmap block < 2^20, underwater bit): no
    // string built per surface
    const texKey = (t._buildId || (t._buildId = ++_batchBuildId)) * 2097152 +
      lmNum * 2 +
      (underwater ? 1 : 0);

    let group = batchGroups.get(texKey);
    if (group === undefined) {
      group = {
        texture: t,
        lmNum: lmNum,
        underwater: underwater,
        totalVerts: 0,
        totalGeoms: 0,
        surfaceData: [],
      };
      batchGroups.set(texKey, group);
    }

    const vertCount = (surf.polys.numverts - 2) * 3;

    group.totalVerts += vertCount;
    group.totalGeoms++;
    group.surfaceData.push({
      leaves: leaves,
      surf: surf,
      order: R_SurfaceOrder(leaves, k),
      mirrorGeom: isMirrorTexture ?
        DrawGLPoly(surf.polys, R_SurfacePlaneNormal(surf, _surfNormal)) :
        null,
    });
  }

  _leafNumbers.clear();
  return batchGroups;
}

// leaf -> its index in the model, for R_CollectWorldBatchGroups
const _leafNumbers = new Map<mleaf_t, number>();

/** Fills _leafNumbers for worldmodel (and R_SurfaceOrder). */
function R_NumberLeaves(worldmodel: model_t): void {
  _leafNumbers.clear();
  for (let i = 1; i <= worldmodel.numleafs; i++) {
    _leafNumbers.set(worldmodel.leafs![i], i);
  }
}

/**
 * WorldSurfaceData.order of the surface numbered k that lies in leaves: the
 * number of the first leaf (R_BuildWorldMeshes lists them in leaf order) times
 * 2^24, plus k.
 */
function R_SurfaceOrder(leaves: mleaf_t[], k: number): number {
  return (_leafNumbers.get(leaves[0]) ?? 0) * 16777216 + k;
}

// R_SurfacePlaneNormal scratch (read before the next call)
const _surfNormal = new Float32Array(3);

/**
 * The flat-shading normal DrawGLPoly takes for surf: its plane's normal,
 * flipped into out for SURF_PLANEBACK (the surface faces away from the
 * plane), or null without a plane.
 */
function R_SurfacePlaneNormal(
  surf: msurface_t,
  out: Float32Array,
): Vec3Read | null {
  if (!surf.plane) return null;
  const pn = surf.plane.normal;
  if ((surf.flags & SURF_PLANEBACK) === 0) return pn;
  out[0] = -pn[0];
  out[1] = -pn[1];
  out[2] = -pn[2];
  return out;
}

// Scratch BufferGeometry per triangle count for R_WorldSurfaceGeometry; kept
// across map loads (world polygons have few distinct vertex counts)
const _worldScratchGeoms = new Map<number, THREE.BufferGeometry>();
// the same with texLayer and lmPage attributes (merged batches)
const _worldLayerScratchGeoms = new Map<number, THREE.BufferGeometry>();

/**
 * Fills and returns a scratch geometry holding DrawGLPoly's vertices for a
 * collected world surface. Building a BufferGeometry and four BufferAttributes
 * per surface (each with an id property and a UUID) cost more than the rest of
 * the world mesh build; BatchedMesh.addGeometry copies the arrays, so one
 * geometry per triangle count serves every surface.
 */
export function R_WorldSurfaceGeometry(
  surfData: { surf: msurface_t },
  texLayer: number | null = null,
  lmPage = 0,
): THREE.BufferGeometry {
  const surf = surfData.surf;
  const p = surf.polys!; // R_CollectWorldBatchGroups kept surfaces with polys
  const numTriangles = p.numverts - 2;
  // a merged batch's vertices also carry the texture layer and lightmap block
  const scratch = texLayer !== null ?
    _worldLayerScratchGeoms :
    _worldScratchGeoms;
  let geometry = scratch.get(numTriangles);
  if (geometry === undefined) {
    const n = numTriangles * 3;
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(n * 3), 3),
    );
    geometry.setAttribute(
      "normal",
      new THREE.BufferAttribute(new Float32Array(n * 3), 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(n * 2), 2),
    );
    geometry.setAttribute(
      "uv1",
      new THREE.BufferAttribute(new Float32Array(n * 2), 2),
    );
    if (texLayer !== null) {
      geometry.setAttribute(
        "texLayer",
        new THREE.BufferAttribute(new Float32Array(n), 1),
      );
      geometry.setAttribute(
        "lmPage",
        new THREE.BufferAttribute(new Float32Array(n), 1),
      );
    }
    scratch.set(numTriangles, geometry);
  }
  if (texLayer !== null) {
    geometry.attributes.texLayer.array.fill(texLayer);
    geometry.attributes.lmPage.array.fill(lmPage < 0 ? 0 : lmPage);
  }

  const n = R_SurfacePlaneNormal(surf, _surfNormal);
  const attrs = geometry.attributes;
  R_FillPolyArrays(
    p,
    n !== null ? n[0] : 0,
    n !== null ? n[1] : 0,
    n !== null ? n[2] : 1,
    attrs.position.array,
    attrs.normal.array,
    attrs.uv.array,
    attrs.uv1.array,
  );
  return geometry;
}

/**
 * Names a world batch and sets how Three.js culls and sorts it.
 *
 * Every batch skips the per-instance work BatchedMesh does by default: sorting
 * instances by depth and testing each one against the frustum. Both run on
 * every frame for every batch while either is on, and re-upload the batch's
 * indirect texture. The world is static and the PVS (setVisibleAt) already picks
 * the surfaces, so with both off BatchedMesh does that work only when visibility
 * changes. In E1M1 this halved the frame time of a busy view (GPU included).
 * A batch with no instance in the PVS is hidden whole by
 * R_SetWorldBatchVisibility. What is left shown draws as one call per run of
 * neighbouring instances (R_MergeBatchDraws), not one per instance: on WebGPU
 * every instance was a draw.
 * C culls BSP nodes, not single surfaces, against the frustum (R_CullBox in
 * R_RecursiveWorldNode); the whole-batch bounding-sphere test stays on.
 *
 * An underwater group also turns that off: the warp moves vertices up to 8
 * units past the static bounds Three.js culls with, so culling could drop a
 * surface still on screen.
 */
export function R_InitWorldBatch(
  batchedMesh: THREE.BatchedMesh,
  group: WorldBatchGroup,
): void {
  const texName = group.texture.name || "";
  R_NameWorldBatch(
    batchedMesh,
    `world_${texName}_lm${group.lmNum}`,
    group.underwater,
  );
}

/** R_InitWorldBatch for a batch named name. */
function R_NameWorldBatch(
  batchedMesh: THREE.BatchedMesh,
  name: string,
  underwater: boolean,
): void {
  R_SetStatic(batchedMesh);
  batchedMesh.name = name + (underwater ? "_underwater" : "");

  batchedMesh.sortObjects = false;
  batchedMesh.perObjectFrustumCulled = false;
  R_MergeBatchDraws(batchedMesh);
  if (underwater) batchedMesh.frustumCulled = false;
}

export function R_CreateWorldMaterial(
  diffuse: QuakeTexture | null,
  lmTex: THREE.Texture | null | undefined,
  underwater: boolean,
): WorldNodeMaterial {
  if (lmTex) {
    return createQuakeLightmapMaterial(diffuse, lmTex, underwater);
  }

  const material = GL_CreateWorldMaterial({
    diffuseMap: diffuse,
    underwater: underwater === true,
    alphaTest: R_SurfaceAlphaTest(diffuse),
  });

  return GL_RegisterCullMaterial(material);
}

/**
 * First pass of R_BuildWaterBatches: group the world's turbulent surfaces
 * (SURF_DRAWTURB: water, slime, lava, teleporters) by texture and, for a lit
 * surface (R_IsLitTurb), lightmap block. The texture fixes the liquid, so
 * every surface of a group has the same alpha cvar.
 *
 * Deliberate deviation: GLQuake (gl_rsurf.c R_DrawWaterSurfaces, gl_warp.c
 * EmitWaterPolys) draws a liquid polygon by polygon as the BSP walk reaches
 * it. Here the static polygons are batched and the PVS shows them, as for the
 * world's other surfaces (R_CollectWorldBatchGroups); the batch's FrontSide
 * material stands in for the walk's per-surface test of the viewer's side.
 */
export function R_CollectWaterBatchGroups(
  worldmodel: model_t,
  surfaceToLeaves: Map<msurface_t, mleaf_t[]>,
): Map<number, WaterBatchGroup> {
  const groups = new Map<number, WaterBatchGroup>();
  R_NumberLeaves(worldmodel);

  const surfStart = worldmodel.firstmodelsurface || 0;
  const surfEnd = surfStart +
    (worldmodel.nummodelsurfaces || worldmodel.numsurfaces);

  for (let k = surfStart; k < surfEnd; k++) {
    const surf = worldmodel.surfaces![k]; // a loaded map has surfaces
    if (!surf) continue;
    if ((surf.flags & SURF_DRAWTURB) === 0) continue;
    if (!surf.polys) continue;
    if (!surf.texinfo || !surf.texinfo.texture) continue;

    const leaves = surfaceToLeaves.get(surf);
    if (!leaves || leaves.length === 0) continue;

    let tris = 0;
    for (let p: glpoly_t | null = surf.polys; p; p = p.next) {
      if (p.numverts >= 3) tris += p.numverts - 2;
    }
    if (tris === 0) continue;

    const t: BatchTexture = surf.texinfo.texture;
    const lmNum = R_IsLitTurb(surf) ? surf.lightmaptexturenum : -1;
    const key = (t._buildId || (t._buildId = ++_batchBuildId)) * 2097152 +
      lmNum + 1;

    let group = groups.get(key);
    if (group === undefined) {
      group = {
        texture: t,
        lmNum: lmNum,
        totalVerts: 0,
        totalGeoms: 0,
        surfaceData: [],
      };
      groups.set(key, group);
    }

    group.totalVerts += tris * 3;
    group.totalGeoms++;
    group.surfaceData.push({
      leaves: leaves,
      surf: surf,
      order: R_SurfaceOrder(leaves, k),
    });
  }

  _leafNumbers.clear();
  // neighbours in a batch, so R_MergeBatchDraws can draw the shown ones at once
  for (const group of groups.values()) {
    group.surfaceData.sort((a, b) => a.order - b.order);
  }
  return groups;
}

// Scratch BufferGeometry per (triangle count, lit) for R_WaterSurfaceGeometry
const _waterScratchGeoms = new Map<number, THREE.BufferGeometry>();

/**
 * Fills and returns a scratch geometry holding a liquid surface's warp
 * polygons as DrawGLPoly's non-indexed triangle list (the winding the world
 * batches use): position, the unwarped s/t that the material's vertex shader
 * turbulates, and for a lit surface its lightmap coordinates (uv1, as
 * EmitWaterPolysQuake computes them). BatchedMesh.addGeometry copies it.
 */
export function R_WaterSurfaceGeometry(
  surf: msurface_t,
  lit: boolean,
): THREE.BufferGeometry {
  let tris = 0;
  for (let p: glpoly_t | null = surf.polys; p; p = p.next) {
    if (p.numverts >= 3) tris += p.numverts - 2;
  }

  const cacheKey = tris * 2 + (lit ? 1 : 0);
  let geometry = _waterScratchGeoms.get(cacheKey);
  if (geometry === undefined) {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(tris * 9), 3),
    );
    geometry.setAttribute(
      "uv",
      new THREE.BufferAttribute(new Float32Array(tris * 6), 2),
    );
    if (lit) {
      geometry.setAttribute(
        "uv1",
        new THREE.BufferAttribute(new Float32Array(tris * 6), 2),
      );
    }
    _waterScratchGeoms.set(cacheKey, geometry);
  }

  const positions = geometry.attributes.position.array;
  const uvs = geometry.attributes.uv.array;
  const lmUvs = lit ? geometry.attributes.uv1.array : null;
  const info = surf.texinfo!; // R_CollectWaterBatchGroups checked it
  const sOffset = info.vecs[0][3] - surf.texturemins[0] + surf.light_s * 16 + 8;
  const tOffset = info.vecs[1][3] - surf.texturemins[1] + surf.light_t * 16 + 8;

  let v = 0; // output vertex
  for (let p: glpoly_t | null = surf.polys; p; p = p.next) {
    const numverts = p.numverts;
    const flat = p.verts instanceof Float32Array;
    for (let i = 0; i < numverts - 2; i++) {
      // triangle fan: vertex 0, i+2, i+1 (R_FillPolyArrays' winding)
      for (let c = 0; c < 3; c++) {
        const vi = c === 0 ? 0 : (c === 1 ? i + 2 : i + 1);
        let vx, vy, vz, os, ot;
        if (flat) {
          const f = p.verts as Float32Array;
          const o = vi * VERTEXSIZE;
          vx = f[o];
          vy = f[o + 1];
          vz = f[o + 2];
          os = f[o + 3];
          ot = f[o + 4];
        } else {
          const a = (p.verts as Float32Array[])[vi];
          vx = a[0];
          vy = a[1];
          vz = a[2];
          os = a[3];
          ot = a[4];
        }
        positions[v * 3] = vx;
        positions[v * 3 + 1] = vy;
        positions[v * 3 + 2] = vz;
        uvs[v * 2] = os;
        uvs[v * 2 + 1] = ot;
        if (lmUvs !== null) {
          // os/ot are the texture's s/t without the vecs[3] offset (gl_warp.ts
          // SubdividePolygon, as in C)
          lmUvs[v * 2] = (os + sOffset) / (BLOCK_WIDTH * 16);
          lmUvs[v * 2 + 1] = (ot + tOffset) / (BLOCK_HEIGHT * 16);
        }
        v++;
      }
    }
  }

  return geometry;
}

/**
 * R_BuildWorldMeshes' second pass for the liquids: one BatchedMesh per
 * R_CollectWaterBatchGroups group, in waterGroup, with an instance per
 * surface shown by the PVS (instanceVisInfo, worldBatchedMeshes) like the
 * world's batches. A brush entity's liquid is in its brush group
 * (R_BuildBrushLiquids).
 */
function R_BuildWaterBatches(
  worldmodel: model_t,
  surfaceToLeaves: Map<msurface_t, mleaf_t[]>,
): void {
  if (waterGroup === null) {
    waterGroup = R_SetStatic(new THREE.Group());
    waterGroup.name = "quake_water";
  }
  if (waterGroup.parent === null && r_state.scene) {
    r_state.scene.add(waterGroup);
  }

  const identityMatrix = new THREE.Matrix4();
  const groups = R_CollectWaterBatchGroups(worldmodel, surfaceToLeaves);
  for (const group of groups.values()) {
    const lit = group.lmNum >= 0;
    const material = R_WaterBatchMaterial(group.texture, group.lmNum, 1);
    const mesh = new THREE.BatchedMesh(
      group.totalGeoms,
      group.totalVerts,
      0, // no indices (non-indexed geometry)
      material,
    );
    // static, no per-instance sort or frustum test (R_InitWorldBatch): the
    // PVS picks the surfaces. The warp moves texels, not vertices, so the
    // batch's bounds stay right.
    R_SetStatic(mesh);
    mesh.name = `water_${group.texture.name || ""}` +
      (lit ? `_lm${group.lmNum}` : "");
    mesh.sortObjects = false;
    mesh.perObjectFrustumCulled = false;
    // an opaque batch; a translucent one is sorted and takes Three.js's draws
    R_MergeBatchDraws(mesh);

    for (const data of group.surfaceData) {
      const geoId = mesh.addGeometry(R_WaterSurfaceGeometry(data.surf, lit));
      const instanceId = mesh.addInstance(geoId);
      mesh.setMatrixAt(instanceId, identityMatrix);
      instanceVisInfo.push({
        batch: mesh,
        batchIndex: worldBatchedMeshes.length,
        instanceId: instanceId,
        leaves: data.leaves,
      });
      (data.surf as RenderSurface)._waterBatched = true;
    }

    waterGroup.add(mesh);
    worldBatchedMeshes.push(mesh);
    _waterBatches.push({
      mesh: mesh,
      texture: group.texture,
      lmNum: group.lmNum,
      surf: group.surfaceData[0].surf,
    });
  }
}

/** Tests only: the world's water batches, in build order. */
export function R_WaterBatchMeshes(): THREE.BatchedMesh[] {
  return _waterBatches.map((batch) => batch.mesh);
}

/** The FrontSide material for a world water batch: lit (lmNum >= 0) or not. */
function R_WaterBatchMaterial(
  t: texture_t,
  lmNum: number,
  alpha: number,
): MeshBasicNodeMaterial {
  if (lmNum >= 0 && R_LitWaterActive()) {
    return _getLitWaterMaterial(t, lmNum, alpha, true);
  }
  return _getWaterMaterial(t, alpha, true);
}

/**
 * Each frame, after the PVS pass: sets the turbulence clock and gives every
 * shown water batch the material for its liquid's current alpha cvar
 * (GL_WaterAlphaForSurface) and for r_litwater. The materials come from the
 * caches, so nothing is created per frame.
 */
export function R_UpdateWaterBatches(): void {
  if (_waterBatches.length === 0) return;

  if (waterGroup !== null && waterGroup.parent === null && r_state.scene) {
    r_state.scene.add(waterGroup);
  }

  GL_SetTurbTime(R_WaterWarpTime(r_clock[0]));
  for (let i = 0; i < _waterBatches.length; i++) {
    const batch = _waterBatches[i];
    if (!batch.mesh.visible) continue;
    const material = R_WaterBatchMaterial(
      batch.texture,
      batch.lmNum,
      GL_WaterAlphaForSurface(batch.surf),
    );
    if (batch.mesh.material !== material) batch.mesh.material = material;
    // A translucent batch draws its instances back to front, as the old
    // per-surface meshes were sorted: the layers write depth, so a near face
    // drawn first would hide the far one. An opaque batch skips the sort.
    batch.mesh.sortObjects = material.transparent;
  }
}

function R_UpdateWorldTextureAnimations(): void {
  R_ReadFrameClock();
  WorldArrays_Animate(R_WorldArrayFrame);
  for (let i = 0; i < worldAnimatedMeshes.length; i++) {
    const animated = worldAnimatedMeshes[i];
    R_UpdateAnimatedMaterialFrame(
      animated.mesh.material,
      animated.baseTexture,
      0,
    );
  }
}

// R_UpdateWorldVisibility
//
// Called each frame after R_MarkLeaves. Uses BatchedMesh.setVisibleAt() to
// toggle visibility. A surface is visible if ANY of its containing leaves
// is in the PVS (has visframe === r_visframecount). A batch with no visible
// instance is hidden whole (R_SetWorldBatchVisibility).

function R_UpdateWorldVisibility(): void {
  // Skip update if viewleaf hasn't changed (PVS is the same)
  if (!_visibilityNeedsUpdate) return;

  R_SetWorldBatchVisibility(
    instanceVisInfo,
    worldBatchedMeshes,
    _worldBatchVisibleCount,
    r_state.r_visframecount,
  );
}

/**
 * The body of R_UpdateWorldVisibility, which has no C counterpart: GLQuake walks
 * the BSP and draws only the surfaces it reaches, so it has nothing to hide.
 *
 * Sets each world instance visible when any of its leaves has visframe ===
 * visframecount, then hides every batch with no visible instance. Three.js
 * still binds the program, uniforms and textures for a visible BatchedMesh
 * whose instances are all hidden; on big maps most batches are empty, and
 * that cost several milliseconds a frame. counts holds one slot per batch.
 */
export function R_SetWorldBatchVisibility(
  visInfo: WorldInstanceVis[],
  batches: THREE.BatchedMesh[],
  counts: Uint32Array,
  visframecount: number,
): void {
  counts.fill(0);

  for (let i = 0; i < visInfo.length; i++) {
    const info = visInfo[i];
    const leaves = info.leaves;

    // Surface is visible if ANY of its leaves is visible
    let visible = false;
    for (let j = 0; j < leaves.length; j++) {
      if (leaves[j].visframe === visframecount) {
        visible = true;
        break;
      }
    }

    info.batch.setVisibleAt(info.instanceId, visible);
    if (visible) counts[info.batchIndex]++;
  }

  for (let i = 0; i < batches.length; i++) {
    batches[i].visible = counts[i] > 0;
  }
}

export function GL_BuildLightmaps(): void {
  // a new map: reparse its worldspawn's liquid alpha (QS R_NewMap)
  _liquidAlphaWorld = null;

  const cl_ref = r_bound.r_world;
  if (!cl_ref) return;

  // Dispose old BatchedMesh objects. A water batch's material is shared (the
  // water material caches dispose it below).
  for (const batchedMesh of worldBatchedMeshes) {
    const isWater = batchedMesh.parent === waterGroup && waterGroup !== null;
    if (batchedMesh.parent) batchedMesh.parent.remove(batchedMesh);
    batchedMesh.dispose();
    if (batchedMesh.material && !isWater) batchedMesh.material.dispose();
  }

  _waterBatches.length = 0;
  worldBatchedMeshes.length = 0;
  worldAnimatedMeshes.length = 0;
  WorldArrays_Reset();

  // Dispose any other children in worldGroup (water/sky meshes added dynamically)
  if (worldGroup) {
    while (worldGroup.children.length > 0) {
      // the world batches and the water and sky meshes
      const child = worldGroup.children[0] as THREE.Mesh<
        THREE.BufferGeometry,
        THREE.Material
      >;
      worldGroup.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    }
  }

  // Clear PVS instance visibility info
  instanceVisInfo.length = 0;
  R_ClearMirrors();

  // Force visibility update on first frame after map load
  _visibilityNeedsUpdate = true;

  // Clear water/sky mesh caches
  for (const mesh of _waterMeshesInScene) {
    if (mesh.parent) mesh.parent.remove(mesh);
  }

  _waterMeshesInScene = new Set();
  _waterMeshesThisFrame.clear();
  R_DisposeTurbSkyGeometry();
  for (const mat of _waterMaterialCache.values()) mat.dispose();
  _waterMaterialCache.clear();
  for (const mat of _litWaterMaterialCache.values()) mat.dispose();
  _litWaterMaterialCache.clear();
  for (const mat of _brushWaterMaterialCache.values()) mat.dispose();
  _brushWaterMaterialCache.clear();

  // Clear brush entity material cache (dispose old materials first)
  for (const mat of _brushMaterialCache.values()) mat.dispose();
  _brushMaterialCache.clear();

  // Dispose all cached brush entity groups (geometry disposal)
  for (const group of _allBrushEntityGroups) {
    const owner = group._quakeOwner;
    if (owner != null && owner._brushGroup === group) {
      owner._brushGroup = null;
      owner._brushGroupFrame = undefined;
      owner._brushAnimSurfaces = null;
    }
    group._quakeOwner = null;
    if (group.parent) group.parent.remove(group);
    for (const child of group.children as THREE.Mesh[]) { // brush meshes
      if (child.geometry) child.geometry.dispose();
    }
  }

  _allBrushEntityGroups.clear();
  brushEntityGroups.length = 0;

  // Reset sky materials so they pick up new sky textures
  if (solidSkyMaterial) {
    solidSkyMaterial.dispose();
    solidSkyMaterial = null;
  }
  if (alphaSkyMaterial) {
    alphaSkyMaterial.dispose();
    alphaSkyMaterial = null;
  }

  // Three.js materials do not own or dispose the textures they reference.
  for (let i = 0; i < lightmapTextures.length; i++) {
    const texture = lightmapTextures[i];
    if (texture != null) texture.dispose();
  }

  lightmapTextures.length = 0;
  // forEach skips the arrays no batch made
  _lightmapArrays.forEach((array) => array!.dispose());
  _lightmapArrays.length = 0;
  _lightmapArrayFresh.length = 0;
  _lightmapShared = null;
  lightmap_gpu_used.length = 0;

  // clear allocation (QuakeSpasm: blocks are added again by AllocBlock)
  last_lightmap_allocated = 0;
  r_state.lightmap_count = 0;

  r_state.r_framecount = 1; // no dlightcache

  // set lightmap format -- use luminance (1 byte per texel), or RGBA for
  // .lit coloured lighting (QuakeSpasm keeps every map RGBA; this port only
  // those that need it). The blocks always hold 4 bytes a texel.
  let litfile = false;
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = cl_ref.model_precache ? cl_ref.model_precache[j] : null;
    if (!m) break;
    if (m.litfile === true) {
      litfile = true;
      break;
    }
  }

  R_LatchOverbright();

  if (litfile) {
    r_state.gl_lightmap_format = GL_RGBA;
    lightmap_bytes = 4;
    if (blocklights.length < BLOCK_WIDTH * BLOCK_HEIGHT * 3) {
      blocklights = new Uint32Array(BLOCK_WIDTH * BLOCK_HEIGHT * 3);
    }
  } else {
    r_state.gl_lightmap_format = GL_LUMINANCE;
    lightmap_bytes = 1;
  }

  // build lightmaps for all brush models
  for (let j = 1; j < MAX_MODELS; j++) {
    const m = cl_ref.model_precache ? cl_ref.model_precache[j] : null;
    if (!m) break;
    if (m.name && m.name.charAt(0) === "*") {
      continue;
    }

    r_pcurrentvertbase = m.vertexes;
    currentmodel = m;

    if (m.surfaces) {
      // Iterate ALL surfaces (m->numsurfaces), not just the world model's
      // own range. The world model's surfaces array includes submodel
      // surfaces (doors, platforms, buttons) which also need polys built.
      // This matches the original C: for (i=0; i<m->numsurfaces; i++)
      for (let i = 0; i < m.numsurfaces; i++) {
        GL_CreateSurfaceLightmap(m.surfaces[i]);

        if (m.surfaces[i].flags & SURF_DRAWTURB) {
          continue;
        }
        if (m.surfaces[i].flags & SURF_DRAWSKY) {
          continue;
        }

        BuildSurfaceDisplayList(m.surfaces[i]);
      }
    }
  }

  // upload all lightmaps that were filled as Three.js DataTextures; their
  // data is one buffer, so the lightmap arrays can share it
  const blockBytes = BLOCK_WIDTH * BLOCK_HEIGHT * 4;
  _lightmapShared = r_state.lightmap_count > 0 ?
    new Uint8Array(blockBytes * r_state.lightmap_count) :
    null;
  for (let i = 0; i < r_state.lightmap_count; i++) {
    lightmap_modified[i] = false;
    lightmap_rectchange[i].l = BLOCK_WIDTH;
    lightmap_rectchange[i].t = BLOCK_HEIGHT;
    lightmap_rectchange[i].w = 0;
    lightmap_rectchange[i].h = 0;

    // Create Three.js DataTexture from lightmap data
    // R_BuildLightMap stores 255-brightness (Quake subtractive format).
    // Three.js lightMap is multiplicative, so invert to get brightness.
    // Use RGBA format — LuminanceFormat is not supported in WebGL 2.
    const pixelCount = BLOCK_WIDTH * BLOCK_HEIGHT;
    const data = _lightmapShared!.subarray(
      i * blockBytes,
      (i + 1) * blockBytes,
    );
    R_LightmapToRGBA(lightmaps[i], data, 0, pixelCount);

    const texture = new THREE.DataTexture(
      data,
      BLOCK_WIDTH,
      BLOCK_HEIGHT,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.flipY = false;
    // The raw lightmap byte: R_PatchLightmapShader modulates on encoded
    // values, as GLQuake does
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;

    lightmapTextures[i] = texture;
  }

  // Build cached meshes for all world surfaces (after lightmap textures are ready)
  R_BuildWorldMeshes();
}

// Stub for external dependency

// Mod_LeafPVS: imported from gl_model.ts at top of file

// cl is imported from client.ts at the top of this file

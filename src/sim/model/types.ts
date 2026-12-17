/**
 * Model format constants (`modelgen.h`, `spritegn.h`, `gl_model.h`) and
 * in-memory model structures (`M*`, `AliasHdr`, `MSprite`, `Model`)
 * shared by the model loaders and model cache.
 *
 * Imports nothing from the loaders or model cache so `load.ts` and
 * `alias.ts` can instantiate these structs at module load.
 *
 * Origin: WinQuake/bspfile.h; WinQuake/gl_model.h; WinQuake/modelgen.h; WinQuake/spritegn.h; QuakeSpasm Quake/gl_model.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_model.h; Quakespasm-Spiked Quake/protocol.h
 *
 * @module
 */

import type { LightGrid } from "./bsp_lightgrid.ts";
import { URL_SAFE } from "../../platform/trust.ts";
import { MAX_DLIGHTS } from "../limits.ts";
import { type Efrag } from "../entity_types.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  MAX_MAP_HULLS,
  MAXLIGHTMAPS,
  MIPLEVELS,
  NUM_AMBIENTS,
} from "./bspfile.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";
import type { SkelModel } from "./skeleton.ts";

// modelgen.h constants

/** Alias model (`.mdl`) format version number. */
export const ALIAS_VERSION: number = 6;

/** Skin-coordinate vertex flag indicating a vertex lies on the back/front seam. */
export const ALIAS_ONSEAM: number = 0x0020;

// SyncType

/** Synchronized animation timing across all entities using the model. */
export const ST_SYNC = 0 as const;

/** Randomized animation phase offset per entity. */
export const ST_RAND = 1 as const;

/**
 * Animation synchronization mode (`ST_SYNC` or `ST_RAND`).
 * @see WinQuake/modelgen.h synctype_t
 */
export type SyncType = typeof ST_SYNC | typeof ST_RAND;

// AliasFrameType

/** Single-pose alias frame entry. */
export const ALIAS_SINGLE = 0 as const;

/** Multi-pose animated alias frame group entry. */
export const ALIAS_GROUP = 1 as const;

/**
 * Alias frame entry discriminant (`ALIAS_SINGLE` or `ALIAS_GROUP`).
 * @see WinQuake/modelgen.h aliasframetype_t
 */
export type AliasFrameType = typeof ALIAS_SINGLE | typeof ALIAS_GROUP;

// AliasSkinType

/** Single-frame alias skin entry. */
export const ALIAS_SKIN_SINGLE = 0 as const;

/** Multi-frame animated alias skin group entry. */
export const ALIAS_SKIN_GROUP = 1 as const;

/**
 * Alias skin entry discriminant (`ALIAS_SKIN_SINGLE` or `ALIAS_SKIN_GROUP`).
 * @see WinQuake/modelgen.h aliasskintype_t
 */
export type AliasSkinType =
  | typeof ALIAS_SKIN_SINGLE
  | typeof ALIAS_SKIN_GROUP;

/** Triangle flag indicating the triangle faces the front half of the skin. */
export const DT_FACES_FRONT: number = 0x0010;

/** Little-endian `"IDPO"` magic header for Quake `.mdl` alias models. */
export const IDPOLYHEADER: number = ("O".charCodeAt(0) << 24) +
  ("P".charCodeAt(0) << 16) + ("D".charCodeAt(0) << 8) + "I".charCodeAt(0);

/** Scaling ratio applied to an alias model's base size metric. */
export const ALIAS_BASE_SIZE_RATIO: number = 1.0 / 11.0;

/** Maximum allowed height in pixels for an alias model skin. */
export const MAX_LBM_HEIGHT: number = 480;

// spritegn.h constants

/** Sprite model (`.spr`) format version number. */
export const SPRITE_VERSION: number = 1;

/**
 * A 32-bit sprite's version: frames hold RGBA texels.
 * @see Quakespasm-Spiked Quake/gl_model.c Mod_LoadSpriteModel
 */
export const SPRITE32_VERSION: number = 32;

/** Sprite billboard facing the view plane while staying vertically upright. */
export const SPR_VP_PARALLEL_UPRIGHT = 0 as const;

/** Sprite billboard facing the camera origin while staying vertically upright. */
export const SPR_FACING_UPRIGHT = 1 as const;

/** Sprite billboard always parallel to the view plane. */
export const SPR_VP_PARALLEL = 2 as const;

/** Sprite oriented according to the entity's own angles. */
export const SPR_ORIENTED = 3 as const;

/** Sprite parallel to the view plane and rotated by entity roll. */
export const SPR_VP_PARALLEL_ORIENTED = 4 as const;

// SpriteFrameType

/** Single-image sprite frame entry. */
export const SPR_SINGLE = 0 as const;

/** Multi-image animated sprite frame group entry. */
export const SPR_GROUP = 1 as const;

/**
 * Sprite frame entry discriminant (`SPR_SINGLE` or `SPR_GROUP`).
 * @see WinQuake/spritegn.h spriteframetype_t
 */
export type SpriteFrameType = typeof SPR_SINGLE | typeof SPR_GROUP;

/** Little-endian `"IDSP"` magic header for Quake `.spr` sprite models. */
export const IDSPRITEHEADER: number = ("P".charCodeAt(0) << 24) +
  ("S".charCodeAt(0) << 16) + ("D".charCodeAt(0) << 8) + "I".charCodeAt(0);

// gl_model.h -- entity effects

/** Entity effect flag: surround entity with floating yellow particles. */
export const EF_BRIGHTFIELD: number = 1;

/** Entity effect flag: momentary dynamic flash at the entity origin. */
export const EF_MUZZLEFLASH: number = 2;

/** Entity effect flag: large persistent dynamic light around the entity. */
export const EF_BRIGHTLIGHT: number = 4;

/** Entity effect flag: smaller persistent dynamic light around the entity. */
export const EF_DIMLIGHT: number = 8;

/**
 * Entity effect flags: blue and red lights, DarkPlaces' and QuakeSpasm-Spiked's.
 * @see Quakespasm-Spiked Quake/protocol.h EF_BLUE, EF_RED
 */
export const EF_BLUE: number = 64;
export const EF_RED: number = 128;

// Surface flags

/** Surface normal points opposite its BSP plane normal. */
export const SURF_PLANEBACK: number = 2;

/** Surface renders with scrolling sky layers. */
export const SURF_DRAWSKY: number = 4;

/** Surface renders as a sprite. */
export const SURF_DRAWSPRITE: number = 8;

/** Surface renders with turbulent liquid warp. */
export const SURF_DRAWTURB: number = 0x10;

/** Surface uses tiled texture coordinates. */
export const SURF_DRAWTILED: number = 0x20;

/** Surface renders as background geometry. */
export const SURF_DRAWBACKGROUND: number = 0x40;

/** Surface polygon lies underwater and receives underwater warp. */
export const SURF_UNDERWATER: number = 0x80;

// Deliberate deviation, from QuakeSpasm (gl_model.h): which liquid a
// SURF_DRAWTURB surface is, so water.ts can give lava, slime and
// teleporters their own alpha (r_lavaalpha, r_slimealpha, r_telealpha)

/** Liquid subtype flag for lava surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWLAVA: number = 0x400;

/** Liquid subtype flag for slime surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWSLIME: number = 0x800;

/** Liquid subtype flag for teleporter surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWTELE: number = 0x1000;

/** Liquid subtype flag for water surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWWATER: number = 0x2000;

// Deliberate deviation, from QuakeSpasm (gl_rmain.c): per-liquid alpha.
// 0 means "use r_wateralpha", so the defaults keep GLQuake's look. QS
// registers them in R_Init (gl_rmisc.c); here Mod_Init does.

/** Per-liquid lava alpha override cvar (`0` falls back to `r_wateralpha`). */
export const r_lavaalpha: CvarDesc = {
  name: "r_lavaalpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

/** Per-liquid slime alpha override cvar (`0` falls back to `r_wateralpha`). */
export const r_slimealpha: CvarDesc = {
  name: "r_slimealpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

/** Per-liquid teleporter alpha override cvar (`0` falls back to `r_wateralpha`). */
export const r_telealpha: CvarDesc = {
  name: "r_telealpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

// Plane sides

/** Point or polygon lies in front of a splitting plane. */
export const SIDE_FRONT: number = 0;

/** Point or polygon lies behind a splitting plane. */
export const SIDE_BACK: number = 1;

/** Point or polygon lies on a splitting plane. */
export const SIDE_ON: number = 2;

/** Floats per `GLPoly` vertex: `x, y, z, s, t, lightmap s, lightmap t`. */
export const VERTEXSIZE: number = 7;

// Model types

/** Brush (`.bsp` or inline `*n`) model type discriminant. */
export const mod_brush = 0 as const;

/** Sprite (`.spr`) model type discriminant. */
export const mod_sprite = 1 as const;

/** Alias (`.mdl`) model type discriminant. */
export const mod_alias = 2 as const;

/**
 * A precached model in a format this engine doesn't load: nothing draws it
 * and its bounds are empty. Quakespasm-Spiked's `mod_ext_invalid`.
 */
export const mod_ext_invalid = 3 as const;

/**
 * Discriminant union for `Model.type` (`mod_brush`, `mod_sprite`, `mod_alias`).
 * @see WinQuake/gl_model.h modtype_t
 */
type ModType =
  | typeof mod_brush
  | typeof mod_sprite
  | typeof mod_ext_invalid
  | typeof mod_alias;

// MD5 replacement load states (Model.md5state)

/** MD5 replacement has not yet been searched for (`r_enhancedmodels` was `0`). */
export const MD5_UNTRIED = 0 as const;

/** MD5 replacement `.md5mesh`/`.md5anim` files are currently being fetched. */
export const MD5_PENDING = 1 as const;

/** MD5 replacement lookup finished (`md5hdr` holds the loaded header or `null`). */
export const MD5_DONE = 2 as const;

/** Lifecycle state of a model's `.md5mesh` replacement lookup. */
type MD5State =
  | typeof MD5_UNTRIED
  | typeof MD5_PENDING
  | typeof MD5_DONE;

// Entity effect flags (model flags from MDL header)

/** Model flag: leave a rocket smoke trail. */
export const EF_ROCKET: number = 1;

/** Model flag: leave a grenade smoke trail. */
export const EF_GRENADE: number = 2;

/** Model flag: leave a blood gib trail. */
export const EF_GIB: number = 4;

/** Model flag: rotate continuously (bonus items). */
export const EF_ROTATE: number = 8;

/** Model flag: leave a green wizard tracer trail. */
export const EF_TRACER: number = 16;

/** Model flag: leave a small zombie gib blood trail. */
export const EF_ZOMGIB: number = 32;

/** Model flag: leave an orange tracer trail and rotate. */
export const EF_TRACER2: number = 64;

/** Model flag: leave a purple vore tracer trail. */
export const EF_TRACER3: number = 128;

// Deliberate deviation, from FitzQuake/QuakeSpasm (gl_model.h): flags that
// aren't in the mdl, set by modSetExtraFlags.

/** Extra model flag disabling frame interpolation when animating (`modSetExtraFlags`). */
export const MOD_NOLERP: number = 256;

/** Extra model flag: the model casts no shadow with r_shadows (`modSetExtraFlags`). */
export const MOD_NOSHADOW: number = 512;

// Deliberate deviation, from MarkV/QSS via QuakeSpasm and Ironwail
// (gl_model.h): a model flag that makes palette index 255 transparent in
// the mdl's skins. Mods set it in the mdl header; id's models don't.

/** Model header flag making palette index 255 transparent in `.mdl` skins. */
export const MF_HOLEY: number = 1 << 14;

// Alias model limits

/** Maximum number of skins per alias model. */
export const MAX_SKINS: number = 32;

// Deliberate deviation: Ironwail's limits (@see Ironwail Quake/gl_model.h).
// GLQuake had 1024 vertices, 256 frames and 2048 triangles.

/** Maximum number of vertices in an alias model (Ironwail limit). */
export const MAXALIASVERTS: number = 0x7fff;

/** Past this a developer warning: QuakeSpasm stops here (Ironwail's value). */
export const MAXALIASVERTS_QS: number = 2000;

/** Maximum number of frames in an alias model (QuakeSpasm limit). */
export const MAXALIASFRAMES: number = 1024;

/** Past this a developer warning: QuakeSpasm stops here. No triangle limit. */
export const MAXALIASTRIS_QS: number = 4096;

// Deliberate deviation: QuakeSpasm's surface extents limit, 512 in GLQuake

/** Maximum lightmapped surface extent in texels (QuakeSpasm limit). */
export const MAX_SURFACE_EXTENTS: number = 2000;

/**
 * The most lightmap samples a side a BSPX-scaled face may have: allocBlock
 * places nothing as wide as a lightmap block (256).
 */
export const MAX_LIGHTMAP_SAMPLES = 255;

// In-memory model structures (m*_t)

// Typed-array fields can be views into a caller's slab: `new Float32Array( 3 )`
// per struct costs ~6x a view over a shared buffer in V8 (a BSP has tens of
// thousands of structs), and each backing store adds GC work. A struct built
// without a slab allocates its own, as before. Slab offsets are 4-aligned.

/**
 * In-memory BSP vertex position (`gl_model.h`).
 * @see WinQuake/gl_model.h mvertex_t
 */
export class MVertex {
  /** 3-component world-space vertex position (`x, y, z`). */
  position: Float32Array;

  /** Creates a vertex backed by `buffer` at `byteOffset` or its own `Float32Array(3)`. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.position = buffer !== null ?
      new Float32Array(buffer, byteOffset, 3) :
      new Float32Array(3);
  }
}

/**
 * In-memory BSP splitting plane (`gl_model.h`).
 * @see WinQuake/gl_model.h mplane_t
 */
export class MPlane {
  /** Unit surface normal (`x, y, z`). */
  normal: Float32Array;
  /** Plane distance from origin along `normal`. */
  dist = 0;
  /** Axial classification (`PLANE_X..PLANE_ANYZ`) for fast side tests. */
  type = 0;
  /** Normal component sign bitmask (`signx + (signy << 1) + (signz << 2)`). */
  signbits = 0;

  /** Creates a plane backed by `buffer` at `byteOffset` or its own `Float32Array(3)`. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.normal = buffer !== null ?
      new Float32Array(buffer, byteOffset, 3) :
      new Float32Array(3);
  }
}

/**
 * In-memory BSP miptex texture descriptor and animation chain (`gl_model.h`).
 * @see WinQuake/gl_model.h texture_t
 */
export class Texture {
  /** Texture name from the miptex header (up to 16 chars). */
  name = "";
  /** Texture width in texels. */
  width = 0;
  /** Texture height in texels. */
  height = 0;
  /** Quake 64 only: surface texture coordinates are divided by twice this
   * when positive. @see QuakeSpasm Quake/gl_model.h texture_t.shift */
  shift = 0;
  /**
   * Legacy numeric GL texture identifier slot.
   * @see WinQuake/gl_model.h texture_t.gl_texturenum
   */
  glTextureNum = 0;
  /**
   * Total tenths of a second in the animation sequence (`0` = non-animated).
   * @see WinQuake/gl_model.h texture_t.anim_total
   */
  animTotal = 0;
  /**
   * Minimum animation tick (inclusive) for this frame.
   * @see WinQuake/gl_model.h texture_t.anim_min
   */
  animMin = 0;
  /**
   * Maximum animation tick (exclusive) for this frame.
   * @see WinQuake/gl_model.h texture_t.anim_max
   */
  animMax = 0;
  /**
   * Next texture in the primary animation sequence.
   * @see WinQuake/gl_model.h texture_t.anim_next
   */
  animNext: Texture | null = null;
  /**
   * Alternate animation chain used by brush models in frame 1.
   * @see WinQuake/gl_model.h texture_t.alternate_anims
   */
  alternateAnims: Texture | null = null;
  /** Byte offsets of the four mipmap levels within `pixels`. */
  offsets: Uint32Array = new Uint32Array(MIPLEVELS);
  /** Raw 8-bit palette-indexed mipmap pixel data, if retained. */
  pixels: Uint8Array | null = null;
  // Not in C: the renderer's texture (GL_LoadTexture in Mod_LoadTextures, or
  // the uploader's createFallbackTexture). Sky textures leave it unset.
  /**
   * Renderer texture handle (scene_port.ts SceneResources), -1 when unset or
   * dedicated.
   */
  glTexture = -1;
}

/**
 * In-memory BSP edge referencing two vertex indices (`gl_model.h`).
 * @see WinQuake/gl_model.h medge_t
 */
export class MEdge {
  // Deliberate deviation (Ironwail medge_t): unsigned int vertex
  // numbers, so BSP2 maps with more than 65535 vertexes load. The C
  // holds unsigned shorts.
  /** Start and end vertex indices (32-bit unsigned for BSP2 compatibility). */
  v: Uint32Array;
  /** Software-renderer edge cache offset (kept for C parity). */
  cachededgeoffset = 0;

  /** Creates an edge backed by `buffer` at `byteOffset` or its own `Uint32Array(2)`. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.v = buffer !== null ?
      new Uint32Array(buffer, byteOffset, 2) :
      new Uint32Array(2);
  }
}

/**
 * In-memory BSP texture projection descriptor (`gl_model.h`).
 * @see WinQuake/gl_model.h mtexinfo_t
 */
export class MTexInfo {
  /** S and T projection vectors (`[sVec4, tVec4]`). */
  vecs: [Float32Array, Float32Array];
  /** Mipmap scale adjustment factor. */
  mipadjust = 0;
  /** Resolved `Texture` referenced by this texinfo. */
  texture: Texture | null = null;
  /** Surface/texinfo flags (`TEX_SPECIAL`, etc.). */
  flags = 0;

  /** Creates a texinfo backed by `buffer` at `byteOffset` or its own `Float32Array` pair. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.vecs = buffer !== null ?
      [
        new Float32Array(buffer, byteOffset, 4),
        new Float32Array(buffer, byteOffset + 16, 4),
      ] :
      [new Float32Array(4), new Float32Array(4)];
  }
}

/**
 * Subdivided GL polygon vertex list for a BSP surface (`gl_model.h`).
 * @see WinQuake/gl_model.h glpoly_t
 */
export class GLPoly {
  /** Next polygon in the surface's subdivided polygon list. */
  next: GLPoly | null = null;
  /** Number of vertices in this polygon. */
  numverts = 0;
  /** Polygon flags (such as `SURF_UNDERWATER`). */
  flags = 0;
  // VERTEXSIZE floats a vertex (xyz s1t1 s2t2): one flat array from
  // world_surfaces.ts buildSurfaceDisplayList, or one array per vertex from
  // warp.ts subdividePolygon
  /** Vertex data (`VERTEXSIZE` floats per vertex, flat or per-vertex array). */
  verts: Float32Array | Float32Array[] = [];
}

/**
 * Returns the number of bytes per `MSurface` slab slot, laid out as
 * `texturemins` (`Int32` x 2), `dlightbits` (`Uint32` words),
 * `extents` (`Int32` x 2), and `styles` (`Uint8` x `MAXLIGHTMAPS`, 4-aligned).
 */
export function MSURFACE_SLAB_BYTES(): number {
  return 8 + ((MAX_DLIGHTS + 31) >> 5) * 4 + 8 +
    ((MAXLIGHTMAPS + 3) & ~3);
}

/**
 * In-memory BSP renderable face / surface (`gl_model.h`).
 * @see WinQuake/gl_model.h msurface_t
 */
export class MSurface {
  /** Frame counter marking when this surface was last marked visible. */
  visframe = 0;
  /** Stamp of the dynamic light run whose PVS lists this surface (`rMarkLights`). */
  dlightpvs = 0;

  /** Splitting plane on which this surface lies. */
  plane: MPlane | null = null;
  /** Surface flags (`SURF_*`). */
  flags = 0;

  /** First index into `model.surfedges[]` (negative entries traverse edges backwards). */
  firstedge = 0;
  /** Number of edges forming the surface polygon. */
  numedges = 0;

  /** Minimum S/T texture coordinates (32-bit int per Ironwail for large BSP2 maps). */
  texturemins: Int32Array;
  /** Dynamic light bitmask words (one bit per dynamic light, QuakeSpasm). */
  dlightbits: Uint32Array;
  /** Surface S/T extents in lightmap texels (texture texels unless `lmvecs`). */
  extents: Int32Array;
  /** LightStyle indices for up to `MAXLIGHTMAPS` lighting layers (`255` = unused). */
  styles: Uint8Array;

  /**
   * log2 of the lightmap texels a sample covers: 4 (16 texels) unless BSPX
   * `LMSHIFT` or the worldspawn `lightmap_scale` says otherwise.
   */
  lmshift = 4;
  /**
   * The S and T vectors from a point to lightmap texels when `DECOUPLED_LM`
   * gives the face its own (`texturemins` is then 0); `null` is the texinfo's.
   */
  lmvecs: Float32Array[] | null = null;

  /**
   * Lightmap atlas S origin in luxels.
   * @see WinQuake/gl_model.h msurface_t.light_s
   */
  lightS = 0;
  /**
   * Lightmap atlas T origin in luxels.
   * @see WinQuake/gl_model.h msurface_t.light_t
   */
  lightT = 0;

  /** Head of polygon list (multiple polygons when subdivided/warped). */
  polys: GLPoly | null = null;

  /** Texture projection and `Texture` descriptor for this surface. */
  texinfo: MTexInfo | null = null;

  // lighting info
  // Not ported: id's cached_light (gl_model.h), the style values a lightmap
  // was built with, which gl_rsurf.c compares to rebuild it. The world shader
  // reads the styles' values itself, as Ironwail (no cached_light) does.
  /** Frame number when `dlightbits` was last updated. */
  dlightframe = 0;

  /** Assigned lightmap atlas page index. */
  lightmaptexturenum = 0;
  /**
   * True if dynamic light contribution is currently baked into the cached lightmap.
   * @see WinQuake/gl_model.h msurface_t.cached_dlight
   */
  cachedDlight = false;
  /** An RGB multiplier of the light a luxel (stain.ts), from the first stain on. */
  stain: Uint8Array | null = null;
  /** Whether `stain` still darkens anything. */
  stained = false;
  /** Whether the renderer has yet to apply `stain`. */
  stainChanged = false;
  /** Reference to the model's `lightdata` buffer containing this face's lightmap samples. */
  samples: Uint8Array | null = null;
  /** Byte offset into `samples` where this surface's lightmap data begins. */
  sampleOffset = 0;
  // Not in C: samples are RGB triplets from a .lit (see Mod_LoadLighting)
  /** True when `samples` holds 3-byte RGB `.lit` triplets instead of monochrome bytes. */
  rgbsamples = false;

  /** Creates a surface whose typed-array fields view `buffer` at `byteOffset` or allocate independently. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    // Deliberate deviation (Ironwail, gl_model.h): texturemins is
    // `int`, not id's `short`. Large BSP2 maps (the rerelease's mg3
    // map7) have texture-space minimums beyond +-32768, which wrap in
    // 16 bits and move the lightmap origin. Values that fit in a short
    // (all of id's maps) are unchanged. extents is `int` too: BSPX
    // lightmap samples may cover more than 16 texels.
    const dlightwords = (MAX_DLIGHTS + 31) >> 5;
    if (buffer !== null) {
      this.texturemins = new Int32Array(buffer, byteOffset, 2);
      this.dlightbits = new Uint32Array(buffer, byteOffset + 8, dlightwords);
      this.extents = new Int32Array(
        buffer,
        byteOffset + 8 + dlightwords * 4,
        2,
      );
      this.styles = new Uint8Array(
        buffer,
        byteOffset + 16 + dlightwords * 4,
        MAXLIGHTMAPS,
      );
    } else {
      this.texturemins = new Int32Array(2);
      this.dlightbits = new Uint32Array(dlightwords);
      this.extents = new Int32Array(2);
      this.styles = new Uint8Array(MAXLIGHTMAPS);
    }
  }
}

/**
 * In-memory internal BSP tree node (`gl_model.h`).
 * @see WinQuake/gl_model.h mnode_t
 */
export class MNode {
  // common with leaf
  /** Always `0` for internal nodes (negative values indicate `MLeaf`). */
  contents = 0;
  /** Frame counter indicating this node must be traversed when equal to current `rVisFrameCount`. */
  visframe = 0;

  /** Axis-aligned bounding box (`minx, miny, minz, maxx, maxy, maxz`) for frustum culling. */
  minmaxs: Float32Array;

  /** Parent BSP node, or `null` for the tree root. */
  parent: MNode | null = null;

  // node specific
  /** Splitting plane separating front (`children[0]`) and back (`children[1]`). */
  plane: MPlane | null = null;
  /** Front and back child nodes or leafs. */
  children: [MNode | MLeaf | null, MNode | MLeaf | null] = [null, null];

  /** Index of the first surface owned by this node. */
  firstsurface = 0;
  /** Number of surfaces owned by this node. */
  numsurfaces = 0;

  /** Creates a node backed by `buffer` at `byteOffset` or its own `Float32Array(6)`. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.minmaxs = buffer !== null ?
      new Float32Array(buffer, byteOffset, 6) :
      new Float32Array(6);
  }
}

/**
 * Returns the number of bytes per `MLeaf` slab slot: `minmaxs` (`Float32` x 6)
 * followed by `ambientSoundLevel` (`Uint8` x `NUM_AMBIENTS`, 4-aligned).
 */
export function MLEAF_SLAB_BYTES(): number {
  return 24 + ((NUM_AMBIENTS + 3) & ~3);
}

/**
 * In-memory BSP tree leaf (`gl_model.h`).
 * @see WinQuake/gl_model.h mleaf_t
 */
export class MLeaf {
  // common with node
  /** Negative `CONTENTS_*` classification differentiating leafs from `MNode`. */
  contents = 0;
  /** Frame counter indicating this leaf is visible in the current PVS traversal. */
  visframe = 0;

  /** Axis-aligned bounding box (`minx, miny, minz, maxx, maxy, maxz`) for frustum culling. */
  minmaxs: Float32Array;

  /** Parent BSP node, or `null` if detached. */
  parent: MNode | null = null;
  /** Leaf index assigned by `loadLeafs`; declared up front to keep V8 hidden class fixed. */
  _leafIndex = 0;

  // leaf specific
  /**
   * Model's compressed PVS buffer, or `null` when the leaf has no visibility data.
   * @see WinQuake/gl_model.h mleaf_t.compressed_vis
   */
  compressedVis: Uint8Array | null = null;
  /** Byte offset into `compressedVis` where this leaf's RLE PVS row begins. */
  compressedVisOffset = 0;
  /** Linked list of static entity fragments (`Efrag`) touching this leaf. */
  efrags: Efrag | null = null;

  // C: a pointer into marksurfaces; Mod_LoadLeafs stores the leaf's slice
  /** Slice of surfaces touching this leaf (`0` before `loadLeafs` populates it). */
  firstmarksurface: MSurface[] | 0 = 0;
  /** Number of marksurfaces referenced by this leaf. */
  nummarksurfaces = 0;
  /** BSP sequence key for leaf contents queries. */
  key = 0;
  /**
   * Per-channel ambient sound volume levels (`NUM_AMBIENTS` bytes).
   * @see WinQuake/gl_model.h mleaf_t.ambient_sound_level
   */
  ambientSoundLevel: Uint8Array;

  /** Creates a leaf backed by `buffer` at `byteOffset` or its own typed arrays. */
  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.minmaxs = buffer !== null ?
      new Float32Array(buffer, byteOffset, 6) :
      new Float32Array(6);
    this.ambientSoundLevel = buffer !== null ?
      new Uint8Array(buffer, byteOffset + 24, NUM_AMBIENTS) :
      new Uint8Array(NUM_AMBIENTS);
  }
}

/**
 * The clipnodes of a collision hull, a typed array for each field, with the
 * splitting plane's values held beside the node instead of its number.
 *
 * Deliberate deviation (QuakeSpasm mclipnode_t): int children, so clipnode and
 * hull 0 node indices past 32767 don't wrap.
 * @see WinQuake/bspfile.h dclipnode_t
 */
export class HullTree {
  /** Child in front of the plane: a clipnode, or `CONTENTS_*` when negative. */
  declare child0: Int32Array;
  /** Child behind the plane: a clipnode, or `CONTENTS_*` when negative. */
  declare child1: Int32Array;
  /** The plane's type (`PLANE_X..PLANE_ANYZ`). */
  declare type: Int8Array;
  /** The plane's normal, three values a node. */
  declare normal: Float32Array;
  /** The plane's distance from the origin along its normal. */
  declare dist: Float64Array;

  /** Creates a tree of `count` clipnodes, all zero. */
  constructor(count: number) {
    this.child0 = new Int32Array(count);
    this.child1 = new Int32Array(count);
    this.type = new Int8Array(count);
    this.normal = new Float32Array(count * 3);
    this.dist = new Float64Array(count);
  }

  /** Fills clipnode `i`, copying the values of `plane`. */
  setNode(i: number, plane: MPlane, child0: number, child1: number): void {
    this.child0[i] = child0;
    this.child1[i] = child1;
    this.type[i] = plane.type;
    this.normal[i * 3] = plane.normal[0];
    this.normal[i * 3 + 1] = plane.normal[1];
    this.normal[i * 3 + 2] = plane.normal[2];
    this.dist[i] = plane.dist;
  }

  /**
   * Fills the six clipnodes of a box hull, so that the six floats of a
   * bounding box can be stored in `dist` to get a proper hull.
   * @see WinQuake/world.c SV_InitBoxHull
   */
  setBox(): void {
    this.normal.fill(0);
    for (let i = 0; i < 6; i++) {
      const inside = i !== 5 ? i + 1 : CONTENTS_SOLID;
      this.child0[i] = (i & 1) === 0 ? CONTENTS_EMPTY : inside;
      this.child1[i] = (i & 1) === 0 ? inside : CONTENTS_EMPTY;
      this.type[i] = i >> 1;
      this.normal[i * 3 + (i >> 1)] = 1;
    }
  }
}

/**
 * BSP collision hull descriptor (`gl_model.h`).
 * @see WinQuake/gl_model.h hull_t
 */
export class Hull {
  /** The clipnodes, which submodels and hulls 1 and 2 share; null when not loaded. */
  tree: HullTree | null = null;
  /** Root clipnode index for this hull. */
  firstclipnode = 0;
  /** Inclusive last valid clipnode index for this hull. */
  lastclipnode = 0;
  /**
   * Minimum bounding-box extent represented by this hull.
   * @see WinQuake/model.h hull_t.clip_mins
   */
  clipMins: Float32Array = new Float32Array(3);
  /**
   * Maximum bounding-box extent represented by this hull.
   * @see WinQuake/model.h hull_t.clip_maxs
   */
  clipMaxs: Float32Array = new Float32Array(3);
}

// Sprite model structures

/**
 * Single decoded sprite image frame (`gl_model.h`).
 * @see WinQuake/gl_model.h mspriteframe_t
 */
export class MSpriteFrame {
  /** Frame width in pixels. */
  width = 0;
  /** Frame height in pixels. */
  height = 0;
  /** Distance from sprite origin to top edge. */
  up = 0;
  /** Distance from sprite origin to bottom edge. */
  down = 0;
  /** Distance from sprite origin to left edge. */
  left = 0;
  /** Distance from sprite origin to right edge. */
  right = 0;
  /**
   * Uploaded texture handle (-1 until `modLoadSpriteFrame`, or dedicated).
   * The C's 0 is a valid handle here.
   * @see WinQuake/gl_model.h mspriteframe_t.gl_texturenum
   */
  glTextureNum = -1;
}

/**
 * Animated sequence of sprite frames (`gl_model.h`).
 * @see WinQuake/gl_model.h mspritegroup_t
 */
export class MSpriteGroup {
  /** Number of frames in this animated group. */
  numframes = 0;
  /** Cumulative end-time intervals in seconds for each frame. */
  intervals: Float32Array | null = null;
  /** Sprite frames belonging to this group. */
  frames: MSpriteFrame[] = [];
}

/**
 * Tagged frame slot inside `msprite_t.frames` (`gl_model.h`).
 * @see WinQuake/gl_model.h mspriteframedesc_t
 */
export class MSpriteFrameDesc {
  /** Frame kind (`SPR_SINGLE` or `SPR_GROUP`). */
  type: SpriteFrameType = SPR_SINGLE;
  /** Single frame or animated frame group. */
  frameptr: MSpriteFrame | MSpriteGroup | null = null;
}

/**
 * In-memory decoded sprite model header (`gl_model.h`).
 * @see WinQuake/gl_model.h msprite_t
 */
export class MSprite {
  /**
   * Billboard orientation mode (`SPR_*`), as the file has it: C loads any
   * value, and `spriteAxes` (`render/frontend/instances.ts`) skips one it doesn't know.
   */
  type: number = SPR_VP_PARALLEL_UPRIGHT;
  /** Maximum frame width across all frames. */
  maxwidth = 0;
  /** Maximum frame height across all frames. */
  maxheight = 0;
  /** Total number of frame descriptors. */
  numframes = 0;
  /** Beam length parameter from the `.spr` header. */
  beamlength = 0;
  /** Unused C cache pointer slot kept for parity. */
  cachespot: unknown = null;
  /** Array of frame descriptors. */
  frames: MSpriteFrameDesc[] = [];
}

// Alias model structures

/**
 * Quantized alias model vertex and normal table index (`modelgen.h`).
 * @see WinQuake/modelgen.h trivertx_t
 */
export class TriVertx {
  /** Quantized 8-bit coordinates `[x, y, z]`. */
  v: Uint8Array = new Uint8Array(3);
  /** Index into the 162-entry Quake vertex normal table. */
  lightnormalindex = 0;
}

/**
 * Alias model skin texture coordinate vertex (`modelgen.h`).
 * @see WinQuake/modelgen.h stvert_t
 */
export class STVert {
  /** Non-zero (`ALIAS_ONSEAM`) if this vertex sits on the back/front skin seam. */
  onseam = 0;
  /** Horizontal skin coordinate in pixels. */
  s = 0;
  /** Vertical skin coordinate in pixels. */
  t = 0;
}

/**
 * On-disk alias model triangle descriptor (`modelgen.h`).
 * @see WinQuake/modelgen.h dtriangle_t
 */
export class DTriangle {
  /** Non-zero when the triangle faces the front half of the skin. */
  facesfront = 0;
  /** Three vertex indices into the alias vertex list. */
  vertindex: Int32Array = new Int32Array(3);
}

/**
 * In-memory alias model triangle descriptor (`gl_model.h`).
 * @see WinQuake/gl_model.h mtriangle_t
 */
export class MTriangle {
  /** Non-zero when the triangle faces the front half of the skin. */
  facesfront = 0;
  /** Three vertex indices into the alias vertex list. */
  vertindex: Int32Array = new Int32Array(3);
}

/**
 * Alias model animation frame or frame-group descriptor (`gl_model.h`).
 * @see WinQuake/gl_model.h maliasframedesc_t
 */
export class MAliasFrameDesc {
  /** Index of the first pose in `AliasHdr.posedata` for this frame. */
  firstpose = 0;
  /** Number of poses in this frame (`1` for single frames, `> 1` for groups). */
  numposes = 0;
  /** Duration in seconds per pose for animated frame groups. */
  interval = 0;
  /** Quantized minimum bounding-box corner across this frame. */
  bboxmin: TriVertx = new TriVertx();
  /** Quantized maximum bounding-box corner across this frame. */
  bboxmax: TriVertx = new TriVertx();
  /** Legacy frame index slot. */
  frame = 0;
  /** Frame name from the `.mdl` file (up to 16 chars). */
  name = "";
  /**
   * Whether the poses repeat. A frame group of an `.mdl` always does; an
   * IQM's non-looping animation holds its last pose (FTEQW `IQM_LOOP`).
   */
  loop = true;
}

/**
 * In-memory decoded alias (`.mdl`) or MD5 replacement model header (`gl_model.h`).
 * @see WinQuake/gl_model.h aliashdr_t
 */
export class AliasHdr {
  /** Magic header identifier (`IDPOLYHEADER`). */
  ident = 0;
  /** Format version (`ALIAS_VERSION`). */
  version = 0;
  /** Per-axis scale converting quantized `TriVertx` coords to model units. */
  scale: Float32Array = new Float32Array(3);
  /**
   * Per-axis translation added after scaling quantized vertex coords.
   * @see WinQuake/gl_model.h aliashdr_t.scale_origin
   */
  scaleOrigin: Float32Array = new Float32Array(3);
  /** Bounding sphere radius around the model origin. */
  boundingradius = 0;
  /** Eye offset vector from the `.mdl` header. */
  eyeposition: Float32Array = new Float32Array(3);
  /** Number of skins in the model. */
  numskins = 0;
  /** Skin texture width in pixels. */
  skinwidth = 0;
  /** Skin texture height in pixels. */
  skinheight = 0;
  /** Number of vertices per pose. */
  numverts = 0;
  /** Number of triangles in the mesh. */
  numtris = 0;
  /** Number of frame descriptors in `frames`. */
  numframes = 0;
  /** Animation synchronization mode (`ST_SYNC` or `ST_RAND`). */
  synctype = 0;
  /** Model effect/behaviour flags (`EF_*`, `MF_HOLEY`, etc.). */
  flags = 0;
  /** Average triangle area metric from the `.mdl` header. */
  size = 0;

  /** Total number of vertex poses across all frames and frame groups. */
  numposes = 0;
  // the C's pose vertex count; Mod_LoadAliasModel replaces it, for the
  // renderer's display lists, with one view of the model file's TriVertx
  // bytes (v[3], lightnormalindex) per pose; mesh.ts releases it
  /** Pose vertex count, or per-pose raw `TriVertx` views during display-list build. */
  poseverts: number | Uint8Array[] = 0;
  // One Uint8Array per pose, four bytes per vertex in display-list order
  // (v[3], lightnormalindex; POSEVERT_MISSING in the last for a vertex the
  // pose lacks), which the front-end's aliasMakeDisplayLists fills from poseverts.
  // Not objects: a model's vertexes as {v: [x, y, z], lightnormalindex}
  // were 70 bytes each, about 20 MB on lq_e1m1.
  /** Per-pose packed 4-byte vertex streams in display-list order. */
  posedata: Uint8Array[] | null = null;
  /** GL strip/fan display-list command stream with embedded `s`/`t` coordinates. */
  commands: Int32Array | number[] | null = null;
  // [MAX_SKINS][4]; unloaded slots hold -1 where the C's hold 0, which is a
  // valid handle here (mesh.ts)
  /**
   * `[MAX_SKINS][4]` table of skin texture handles (-1 when unloaded).
   * @see WinQuake/gl_model.h aliashdr_t.gl_texturenum
   */
  glTextureNum: number[][] = [];
  /**
   * Mesh handle (scene_port.ts SceneResources), given by the renderer's alias
   * hooks as the model loads; -1 with no renderer.
   */
  mesh = -1;
  /** `[MAX_SKINS]` raw 8-bit skin pixel arrays retained for recolourable player skins (`0` when unused). */
  texels: (number | Uint8Array | null)[] = [];
  /** Frame descriptors indexed by entity frame number. */
  frames: MAliasFrameDesc[] = [];
  /**
   * The bones and skinned mesh of a skeletal model: an IQM's own, or the
   * MD5 replacement the renderer hangs on an `.md5mesh` header.
   */
  md5?: SkelModel | null;
  // Not in C: the loader's stverts and triangles, set by Mod_LoadAliasModel
  // only when a renderer will build the display lists
  /** Temporary loader `STVert` array used when building display lists. */
  stverts: STVert[] | undefined = undefined;
  /** Temporary loader `MTriangle` array used when building display lists. */
  triangles: MTriangle[] | undefined = undefined;

  /** Initializes `glTextureNum` and `texels` slots for all `MAX_SKINS` entries. */
  constructor() {
    // Initialize glTextureNum as 2D array
    for (let i = 0; i < MAX_SKINS; i++) {
      this.glTextureNum[i] = [-1, -1, -1, -1];
      this.texels[i] = 0;
    }
  }
}

// DModel -- on-disk submodel structure

/**
 * On-disk BSP brush submodel header (`bspfile.h`).
 * @see WinQuake/bspfile.h dmodel_t
 */
export class DModel {
  /** Minimum bounding-box corner of the submodel. */
  mins: Float32Array = new Float32Array(3);
  /** Maximum bounding-box corner of the submodel. */
  maxs: Float32Array = new Float32Array(3);
  /** Submodel origin offset. */
  origin: Float32Array = new Float32Array(3);
  /** Root node / clipnode index for each of `MAX_MAP_HULLS`. */
  headnode: Int32Array = new Int32Array(MAX_MAP_HULLS);
  /** Number of visible leafs inside this submodel (excluding solid leaf 0). */
  visleafs = 0;
  /** First face index owned by this submodel. */
  firstface = 0;
  /** Number of faces owned by this submodel. */
  numfaces = 0;
}

/** Payload stored in `Model.cache.data` for cached alias and sprite models. */
export type ModelCacheData = AliasHdr | MSprite | null;

// Whole model

/**
 * Unified in-memory model record for brush, sprite, and alias models (`gl_model.h`).
 * @see WinQuake/gl_model.h model_t
 */
export class Model {
  /** Model path or inline brush submodel name (`"*1"`, `"maps/e1m1.bsp"`, etc.). */
  name = "";
  /** A brush model's file version (0 for other models).
   * @see QuakeSpasm Quake/gl_model.h qmodel_t.bspversion */
  bspversion = 0;
  /** When true, the model must be loaded from disk before use (bmodels and sprites). */
  needload = false;

  /** Model kind discriminant (`mod_brush`, `mod_sprite`, or `mod_alias`). */
  type: ModType = mod_brush;
  /** Number of animation frames. */
  numframes = 0;
  /** Animation synchronization mode (`ST_SYNC` or `ST_RAND`). */
  synctype = 0;

  /** Combined model header and extra flags (`EF_*`, `MOD_NOLERP`, `MF_HOLEY`). */
  flags = 0;
  /** True if the active game module lists this model in `doubleSizeModels`. */
  doublesize = false;
  /** True if the active game module lists this model in `fullLightModels`. */
  fulllight = false;
  /** Snapshot of `r_nolerp_list` from which `MOD_NOLERP` was last computed. */
  extraFlagsList: string | null = null;
  /** Snapshot of `r_noshadow_list` from which `MOD_NOSHADOW` was last computed. */
  extraNoShadowList: string | null = null;

  // alias model: the .md5mesh replacement (modLoadMD5Replacement)
  /** Lifecycle state of the `.md5mesh` replacement lookup (`MD5_*`). */
  md5state: MD5State = MD5_UNTRIED;
  /** Loaded MD5 replacement `AliasHdr`, or `null` when unavailable. */
  md5hdr: AliasHdr | null = null;

  // volume occupied by the model graphics
  /** Minimum graphical bounding-box corner. */
  mins: Float32Array = new Float32Array(3);
  /** Maximum graphical bounding-box corner. */
  maxs: Float32Array = new Float32Array(3);
  /** Bounding sphere radius computed from `mins`/`maxs`. */
  radius = 0;

  // solid volume for clipping
  /** True when the model uses an explicit clip bounding box. */
  clipbox = false;
  /** Minimum clip bounding-box corner. */
  clipmins: Float32Array = new Float32Array(3);
  /** Maximum clip bounding-box corner. */
  clipmaxs: Float32Array = new Float32Array(3);

  // brush model
  /** First surface index belonging to this brush model or inline submodel. */
  firstmodelsurface = 0;
  /** Number of surfaces belonging to this brush model or inline submodel. */
  nummodelsurfaces = 0;

  /** Total number of inline brush submodels in the BSP. */
  numsubmodels = 0;
  /** Array of `DModel` submodel headers. */
  submodels: DModel[] | null = null;

  /** Number of BSP planes. */
  numplanes = 0;
  /** Array of BSP planes. */
  planes: MPlane[] | null = null;

  /** Number of visible leafs, not counting solid leaf 0. */
  numleafs = 0;
  /** Array of BSP leafs (`leafs[0]` is the shared solid leaf). */
  leafs: MLeaf[] | null = null;

  /** Number of BSP vertices. */
  numvertexes = 0;
  /** Array of BSP vertices. */
  vertexes: MVertex[] | null = null;

  /** Number of BSP edges. */
  numedges = 0;
  /** Array of BSP edges. */
  edges: MEdge[] | null = null;

  /** Number of BSP tree nodes. */
  numnodes = 0;
  /** Array of BSP tree nodes. */
  nodes: MNode[] | null = null;

  /** Number of texinfo entries. */
  numtexinfo = 0;
  /** Array of texinfo descriptors. */
  texinfo: MTexInfo[] | null = null;

  /** Number of BSP surfaces. */
  numsurfaces = 0;
  /** Array of BSP surfaces. */
  surfaces: MSurface[] | null = null;

  /** Number of signed surfedge entries. */
  numsurfedges = 0;
  /** Signed edge index table for surface polygon reconstruction. */
  surfedges: Int32Array | null = null;

  /** Number of BSP clipnodes. */
  numclipnodes = 0;

  /** Number of marksurface entries. */
  nummarksurfaces = 0;
  /** Flat array of surface references indexed by leaf slices. */
  marksurfaces: MSurface[] | null = null;

  /** Collision hulls (`MAX_MAP_HULLS` entries initialized in the constructor). */
  hulls: Hull[] = [];

  /** Number of miptex slots in `textures`. */
  numtextures = 0;
  /** Array of loaded `Texture` descriptors (`null` for missing miptex entries). */
  textures: (Texture | null)[] | null = null;

  /** Compressed PVS visibility lump bytes. */
  visdata: Uint8Array | null = null;
  /** QuakeSpasm flag ensuring `Mod_DecompressVis` warns at most once per model. */
  viswarn = false;
  /** Raw lightmap lump bytes (monochrome or `.lit` RGB). */
  lightdata: Uint8Array | null = null;
  /** Ironwail flag indicating `lightdata` holds RGB triplets from a `.lit` file. */
  litfile = false;
  /** QuakeSpasm/Ironwail flag indicating at least one liquid surface has lightmap data. */
  haslitwater = false;
  /**
   * The BSPX light grid entities are lit from, or null.
   * @see Quakespasm-Spiked Quake/gl_model.h qmodel_s.lightgrid
   */
  lightgrid: LightGrid | null = null;
  /** Entity lump text string. */
  entities: string | null = null;
  /** Bitmask of `SURF_DRAW*` liquid types that vis sees through (`modCheckWaterVis`). */
  contentstransparent = 0;

  // additional model data
  /** `cache_user_t` equivalent storing decoded alias or sprite model headers. */
  cache: { data: ModelCacheData } = { data: null };
  /** The texture handles this model owns, freed by `modClearAll`. */
  _textures: Set<number> = new Set<number>();

  /** Initializes all `MAX_MAP_HULLS` collision hull slots. */
  constructor() {
    for (let i = 0; i < MAX_MAP_HULLS; i++) {
      this.hulls[i] = new Hull();
    }
  }
}

/** Zero-cost type guard returning `true` when `mod` is a brush model (`mod_brush`). */
export function isBrushModel(
  mod: Model,
): mod is Model & { type: typeof mod_brush } {
  return mod.type === mod_brush;
}

/** Zero-cost type guard returning `true` when `mod` is an alias model (`mod_alias`). */
export function isAliasModel(
  mod: Model,
): mod is Model & { type: typeof mod_alias } {
  return mod.type === mod_alias;
}

/** Zero-cost type guard returning `true` when `mod` is a sprite model (`mod_sprite`). */
export function isSpriteModel(
  mod: Model,
): mod is Model & { type: typeof mod_sprite } {
  return mod.type === mod_sprite;
}

/**
 * Zero-cost type guard narrowing a BSP tree entry to `MLeaf` when its
 * `contents` field is negative (matching Quake's `node->contents < 0` test).
 */
export function isLeafNode(node: MNode | MLeaf): node is MLeaf {
  return node.contents < 0;
}

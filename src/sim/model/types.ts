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

// Deliberate deviation: Ironwail's limits (@see Ironwail Quake/gl_model.h MAXALIASVERTS).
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

// A loaded map's planes, texinfo, surfaces, nodes and leafs are each one table:
// an array for every field of the C struct, read by the struct's number where
// the C holds a pointer. A typed array costs V8 60 bytes or more however short
// it is, and a map has up to hundreds of thousands of these structs, so an
// object each took more memory than their values. A map's submodels share its
// tables.

/**
 * One plane with its own normal, for planes that aren't a map's: the view
 * frustum's. A map's are in its `PlaneTable`.
 * @see WinQuake/gl_model.h mplane_t
 */
export class MPlane {
  /** Unit surface normal (`x, y, z`). */
  normal: Float32Array = new Float32Array(3);
  /** Plane distance from origin along `normal`. */
  dist = 0;
  /** Axial classification (`PLANE_X..PLANE_ANYZ`) for fast side tests. */
  type = 0;
  /** Normal component sign bitmask (`signx + (signy << 1) + (signz << 2)`). */
  signbits = 0;
}

/**
 * A map's planes.
 * @see WinQuake/gl_model.h mplane_t
 */
export class PlaneTable {
  /** Number of planes. */
  declare readonly length: number;
  /** Unit normals, three values a plane. */
  declare readonly normal: Float32Array;
  /** Distances from the origin along the normals. */
  declare readonly dist: Float32Array;
  /** Axial classifications (`PLANE_X..PLANE_ANYZ`), a byte as in the C. */
  declare readonly type: Uint8Array;

  /** Creates a table of `count` planes, all zero. */
  constructor(count: number) {
    this.length = count;
    this.normal = new Float32Array(count * 3);
    this.dist = new Float32Array(count);
    this.type = new Uint8Array(count);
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
 * A map's texture projections.
 *
 * Not kept: the C's mipadjust, which only its software renderer reads.
 * @see WinQuake/gl_model.h mtexinfo_t
 */
export class TexinfoTable {
  /** Number of texinfos. */
  declare readonly length: number;
  /** S then T projection vectors, eight values a texinfo. */
  declare readonly vecs: Float32Array;
  /** Flags (`TEX_SPECIAL`). */
  declare readonly flags: Int32Array;
  /** The texture each one projects. */
  declare readonly texture: (Texture | null)[];

  /** Creates a table of `count` texinfos, all zero and without textures. */
  constructor(count: number) {
    this.length = count;
    this.vecs = new Float32Array(count * 8);
    this.flags = new Int32Array(count);
    this.texture = new Array<Texture | null>(count).fill(null);
  }
}

/**
 * A polygon of a surface, which the renderer makes to read its vertices from
 * as it builds a map's geometry, and doesn't keep.
 * @see WinQuake/gl_model.h glpoly_t
 */
export class GLPoly {
  /** Next polygon in the surface's subdivided polygon list. */
  declare readonly next: GLPoly | null;
  /** Number of vertices in this polygon. */
  declare numverts: number;
  /** Vertex data, `VERTEXSIZE` floats a vertex (xyz s1t1 s2t2). */
  declare readonly verts: Float32Array;

  /** Creates a polygon of `numverts` vertices, all zero, before `next`. */
  constructor(numverts: number, next: GLPoly | null = null) {
    this.next = next;
    this.numverts = numverts;
    this.verts = new Float32Array(numverts * VERTEXSIZE);
  }
}

/** 32-bit words of `SurfaceTable.dlightbits` a surface, a bit for each light. */
export const DLIGHT_WORDS: number = (MAX_DLIGHTS + 31) >> 5;

/**
 * A map's surfaces, the world's and its submodels'.
 *
 * Only a renderer reads the fields from `texturemins` down, so a table made
 * without `drawn` leaves their arrays empty: a write does nothing and a read
 * gives undefined.
 *
 * Not ported: id's cached_light, the style values a lightmap was built with,
 * which gl_rsurf.c compares to rebuild it. The world shader reads the styles'
 * values itself, as Ironwail (no cached_light) does.
 * @see WinQuake/gl_model.h msurface_t
 */
export class SurfaceTable {
  /** Number of surfaces. */
  declare readonly length: number;
  /** Plane number. */
  declare readonly plane: Int32Array;
  /** Flags (`SURF_*`). */
  declare readonly flags: Int32Array;
  /** First index into `model.surfedges` (a negative surfedge runs backwards). */
  declare readonly firstedge: Int32Array;
  /** Number of edges around the surface. */
  declare readonly numedges: Int32Array;
  /** Texinfo number. */
  declare readonly texinfo: Int32Array;

  /**
   * Minimum S and T texture coordinates, two values a surface.
   *
   * Deliberate deviation (Ironwail, gl_model.h): `int`, not id's `short`.
   * Large BSP2 maps (the rerelease's mg3 map7) have texture-space minimums
   * beyond +-32768, which wrap in 16 bits and move the lightmap origin.
   */
  declare readonly texturemins: Int32Array;
  /**
   * S and T extents in lightmap texels (texture texels unless `lmvecs`), two
   * values a surface. `int` too: BSPX samples may cover more than 16 texels.
   */
  declare readonly extents: Int32Array;
  /** Light styles, `MAXLIGHTMAPS` a surface (`255` = unused). */
  declare readonly styles: Uint8Array;
  /**
   * log2 of the lightmap texels a sample covers: 4 (16 texels) unless BSPX
   * `LMSHIFT` or the worldspawn `lightmap_scale` says otherwise.
   */
  declare readonly lmshift: Uint8Array;
  /**
   * The S and T vectors from a point to lightmap texels, eight values a
   * surface, when `DECOUPLED_LM` gives every face its own (`texturemins` is
   * then 0); `null` is the texinfo's.
   */
  lmvecs: Float32Array | null = null;
  /** Where the surface's light samples start in `model.lightdata`, -1 for none. */
  declare readonly sampleOffset: Int32Array;

  /** Frame counter of the last frame that saw the surface. */
  declare readonly visframe: Int32Array;
  /** Stamp of the dynamic light run whose PVS lists the surface (`rMarkLights`). */
  declare readonly dlightpvs: Int32Array;
  /** Frame number when `dlightbits` was last updated. */
  declare readonly dlightframe: Int32Array;
  /** Dynamic lights that reach the surface (QuakeSpasm), `DLIGHT_WORDS` a surface. */
  declare readonly dlightbits: Uint32Array;
  /**
   * 1 while the surface's cached lightmap holds a dynamic light.
   * @see WinQuake/gl_model.h msurface_t.cached_dlight
   */
  declare readonly cachedDlight: Uint8Array;
  /** Lightmap atlas page. */
  declare readonly lightmaptexturenum: Int32Array;
  /** Lightmap atlas S origin in luxels. @see WinQuake/gl_model.h msurface_t.light_s */
  declare readonly lightS: Int16Array;
  /** Lightmap atlas T origin in luxels. @see WinQuake/gl_model.h msurface_t.light_t */
  declare readonly lightT: Int16Array;
  /** 1 while the surface's stain (stain.ts) still darkens anything. */
  declare readonly stained: Uint8Array;
  /** 1 while the renderer has yet to apply the surface's stain. */
  declare readonly stainChanged: Uint8Array;

  /** Creates a table of `count` surfaces, all zero, with the renderer's fields if `drawn`. */
  constructor(count: number, drawn: boolean) {
    this.length = count;
    this.plane = new Int32Array(count);
    this.flags = new Int32Array(count);
    this.firstedge = new Int32Array(count);
    this.numedges = new Int32Array(count);
    this.texinfo = new Int32Array(count);

    const n = drawn ? count : 0;
    this.texturemins = new Int32Array(n * 2);
    this.extents = new Int32Array(n * 2);
    this.styles = new Uint8Array(n * MAXLIGHTMAPS);
    this.lmshift = new Uint8Array(n);
    this.sampleOffset = new Int32Array(n);
    this.visframe = new Int32Array(n);
    this.dlightpvs = new Int32Array(n);
    this.dlightframe = new Int32Array(n);
    this.dlightbits = new Uint32Array(n * DLIGHT_WORDS);
    this.cachedDlight = new Uint8Array(n);
    this.lightmaptexturenum = new Int32Array(n);
    this.lightS = new Int16Array(n);
    this.lightT = new Int16Array(n);
    this.stained = new Uint8Array(n);
    this.stainChanged = new Uint8Array(n);
  }
}

/**
 * The nodes of a map's BSP tree, with the splitting plane's values held beside
 * the node instead of its number. Node 0 is the root.
 *
 * Only a renderer reads the fields from `parent` down (see `SurfaceTable`).
 * @see WinQuake/gl_model.h mnode_t
 */
export class NodeTable {
  /** Number of nodes. */
  declare readonly length: number;
  /** The plane's type (`PLANE_X..PLANE_ANYZ`). */
  declare readonly type: Uint8Array;
  /** The plane's normal, three values a node. */
  declare readonly normal: Float32Array;
  /** The plane's distance from the origin along its normal. */
  declare readonly dist: Float64Array;
  /** The signs of the plane's normal (`signx + (signy << 1) + (signz << 2)`). */
  declare readonly signbits: Uint8Array;
  /**
   * The child in front of the plane, then the one behind it: a node number, or
   * `~leaf` when negative. The C tells the two apart by the child's contents.
   */
  declare readonly children: Int32Array;
  /** First surface on the node's plane. */
  declare readonly firstsurface: Int32Array;
  /** Number of surfaces on the node's plane. */
  declare readonly numsurfaces: Int32Array;

  /** Parent node, -1 for the root. */
  declare readonly parent: Int32Array;
  /** Bounding boxes, mins then maxs, six values a node. */
  declare readonly minmaxs: Float32Array;
  /** `rVisFrameCount` when the node last held a leaf in the PVS. */
  declare readonly visframe: Int32Array;

  /** Creates a table of `count` nodes, all zero, with the renderer's fields if `drawn`. */
  constructor(count: number, drawn: boolean) {
    this.length = count;
    this.type = new Uint8Array(count);
    this.normal = new Float32Array(count * 3);
    this.dist = new Float64Array(count);
    this.signbits = new Uint8Array(count);
    this.children = new Int32Array(count * 2);
    this.firstsurface = new Int32Array(count);
    this.numsurfaces = new Int32Array(count);

    const n = drawn ? count : 0;
    this.parent = new Int32Array(n).fill(-1);
    this.minmaxs = new Float32Array(n * 6);
    this.visframe = new Int32Array(n);
  }

  /** Copies the values of plane `planenum` to node `i`. */
  setPlane(i: number, planes: PlaneTable, planenum: number): void {
    const n = planes.normal;
    const x = n[planenum * 3];
    const y = n[planenum * 3 + 1];
    const z = n[planenum * 3 + 2];
    this.type[i] = planes.type[planenum];
    this.normal[i * 3] = x;
    this.normal[i * 3 + 1] = y;
    this.normal[i * 3 + 2] = z;
    this.dist[i] = planes.dist[planenum];
    this.signbits[i] = (x < 0 ? 1 : 0) | (y < 0 ? 2 : 0) | (z < 0 ? 4 : 0);
  }
}

/**
 * The leafs of a map's BSP tree. Leaf 0 is the solid one all solid space shares.
 *
 * Only a renderer reads the fields from `parent` down (see `SurfaceTable`).
 * @see WinQuake/gl_model.h mleaf_t
 */
export class LeafTable {
  /** Number of leafs. */
  declare readonly length: number;
  /** `CONTENTS_*`. */
  declare readonly contents: Int32Array;
  /** Where the leaf's compressed PVS row starts in `model.visdata`, -1 for none. */
  declare readonly visofs: Int32Array;
  /** First of the leaf's surfaces in `model.marksurfaces`. */
  declare readonly firstmarksurface: Int32Array;
  /** Number of the leaf's surfaces in `model.marksurfaces`. */
  declare readonly nummarksurfaces: Int32Array;
  /**
   * Ambient sound levels, `NUM_AMBIENTS` a leaf.
   * @see WinQuake/gl_model.h mleaf_t.ambient_sound_level
   */
  declare readonly ambientSoundLevel: Uint8Array;

  /** Parent node, -1 for a leaf no node names. */
  declare readonly parent: Int32Array;
  /** Bounding boxes, mins then maxs, six values a leaf. */
  declare readonly minmaxs: Float32Array;
  /** `rVisFrameCount` when the leaf was last in the PVS. */
  declare readonly visframe: Int32Array;
  /** 1 if the leaf holds a liquid surface (`SURF_DRAWTURB`). */
  declare readonly liquid: Uint8Array;
  /** Static entities in each leaf; null until the map has one (efrags.ts). */
  efrags: (Efrag | null)[] | null = null;

  /** Creates a table of `count` leafs, all zero, with the renderer's fields if `drawn`. */
  constructor(count: number, drawn: boolean) {
    this.length = count;
    this.contents = new Int32Array(count);
    this.visofs = new Int32Array(count).fill(-1);
    this.firstmarksurface = new Int32Array(count);
    this.nummarksurfaces = new Int32Array(count);
    this.ambientSoundLevel = new Uint8Array(count * NUM_AMBIENTS);

    const n = drawn ? count : 0;
    this.parent = new Int32Array(n).fill(-1);
    this.minmaxs = new Float32Array(n * 6);
    this.visframe = new Int32Array(n);
    this.liquid = new Uint8Array(n);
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
  declare type: Uint8Array;
  /** The plane's normal, three values a node. */
  declare normal: Float32Array;
  /** The plane's distance from the origin along its normal. */
  declare dist: Float64Array;

  /** Creates a tree of `count` clipnodes, all zero, or with `nodes`' planes. */
  constructor(count: number, nodes: NodeTable | null = null) {
    this.child0 = new Int32Array(count);
    this.child1 = new Int32Array(count);
    if (nodes !== null) {
      this.type = nodes.type;
      this.normal = nodes.normal;
      this.dist = nodes.dist;
    } else {
      this.type = new Uint8Array(count);
      this.normal = new Float32Array(count * 3);
      this.dist = new Float64Array(count);
    }
  }

  /** Fills clipnode `i`, copying the values of plane `planenum`. */
  setNode(
    i: number,
    planes: PlaneTable,
    planenum: number,
    child0: number,
    child1: number,
  ): void {
    this.child0[i] = child0;
    this.child1[i] = child1;
    this.type[i] = planes.type[planenum];
    this.normal[i * 3] = planes.normal[planenum * 3];
    this.normal[i * 3 + 1] = planes.normal[planenum * 3 + 1];
    this.normal[i * 3 + 2] = planes.normal[planenum * 3 + 2];
    this.dist[i] = planes.dist[planenum];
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
  /** The map's planes. */
  planes: PlaneTable | null = null;

  /** Number of visible leafs, not counting solid leaf 0. */
  numleafs = 0;
  /** The map's leafs. */
  leafs: LeafTable | null = null;

  /** Number of BSP vertices. */
  numvertexes = 0;
  /**
   * Vertex positions, three values each.
   * @see WinQuake/gl_model.h mvertex_t
   */
  vertexes: Float32Array | null = null;

  /** Number of BSP edges. */
  numedges = 0;
  /**
   * Each edge's start and end vertex numbers, with one spare edge at the end.
   * Deliberate deviation (Ironwail medge_t): 32 bits, as a BSP2 map can have
   * more than 65,535 vertexes. The C holds unsigned shorts.
   * @see WinQuake/gl_model.h medge_t
   */
  edges: Uint32Array | null = null;

  /** Number of BSP tree nodes. */
  numnodes = 0;
  /** The map's nodes. */
  nodes: NodeTable | null = null;

  /** Number of texinfo entries. */
  numtexinfo = 0;
  /** The map's texinfos. */
  texinfo: TexinfoTable | null = null;

  /** Number of BSP surfaces. */
  numsurfaces = 0;
  /** The map's surfaces. */
  surfaces: SurfaceTable | null = null;

  /** Number of signed surfedge entries. */
  numsurfedges = 0;
  /** Signed edge index table for surface polygon reconstruction. */
  surfedges: Int32Array | null = null;

  /** Number of BSP clipnodes. */
  numclipnodes = 0;

  /** Number of marksurface entries. */
  nummarksurfaces = 0;
  /** The surface numbers the leafs' slices index. */
  marksurfaces: Int32Array | null = null;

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
 * Where corner `n` of a surface starts in `model.vertexes`. A surfedge's sign
 * says which end of its edge is the corner. 0 has no sign: the C takes edge
 * 0's start in CalcSurfaceExtents and its end in BuildSurfaceDisplayList, so
 * the drawing code and the walk grid pass 1 as `zeroEnd`. Map compilers leave
 * edge 0 unused.
 */
export function surfaceVertex(
  model: Model,
  surf: number,
  n: number,
  zeroEnd: 0 | 1 = 0,
): number {
  // a loaded brush model has all four, and the loader checked the numbers
  const e = model.surfedges![model.surfaces!.firstedge[surf] + n];
  const end = e > 0 ? 0 : e < 0 ? 1 : zeroEnd;
  return model.edges![Math.abs(e) * 2 + end] * 3;
}

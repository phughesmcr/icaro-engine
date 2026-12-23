// Origin: WinQuake/bspfile.h; WinQuake/gl_model.h; WinQuake/modelgen.h; WinQuake/spritegn.h; QuakeSpasm Quake/gl_model.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_model.h; Quakespasm-Spiked Quake/protocol.h
// model structures and constants: brush (.bsp) models

import { MAX_DLIGHTS } from "../limits.ts";
import type { Efrag } from "../entity_types.ts";
import {
  CONTENTS_EMPTY,
  CONTENTS_SOLID,
  MAXLIGHTMAPS,
  MIPLEVELS,
  NUM_AMBIENTS,
} from "./bspfile.ts";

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
// SURF_DRAWTURB surface is, so the renderer can give lava, slime and
// teleporters their own alpha (r_lavaalpha, r_slimealpha, r_telealpha;
// render/frontend/refdef.ts)

/** Liquid subtype flag for lava surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWLAVA: number = 0x400;

/** Liquid subtype flag for slime surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWSLIME: number = 0x800;

/** Liquid subtype flag for teleporter surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWTELE: number = 0x1000;

/** Liquid subtype flag for water surfaces (QuakeSpasm `gl_model.h`). */
export const SURF_DRAWWATER: number = 0x2000;

// Plane sides

/** Point or polygon lies in front of a splitting plane. */
export const SIDE_FRONT: number = 0;

/** Point or polygon lies behind a splitting plane. */
export const SIDE_BACK: number = 1;

/** Point or polygon lies on a splitting plane. */
export const SIDE_ON: number = 2;

/** Floats per `GLPoly` vertex: `x, y, z, s, t, lightmap s, lightmap t`. */
export const VERTEXSIZE: number = 7;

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
  /** The .bsp the nodes came from, for an error message; "" for a box. */
  file = "";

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

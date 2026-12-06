// Origin: WinQuake/gl_model.h; WinQuake/modelgen.h; WinQuake/spritegn.h; QuakeSpasm Quake/gl_model.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_model.h
// Model constants and the in-memory model structures (m*_t, aliashdr_t,
// msprite_t, model_t), which the loaders and the model cache share.
// Imports nothing from the loaders or the model cache: model.ts and
// mod_alias.ts build these structs at module load, so this module has to
// evaluate before them.

import { URL_SAFE } from "../../platform/trust.ts";
import { type efrag_t, MAX_DLIGHTS } from "../engine_defs.ts";
import {
  MAX_MAP_HULLS,
  MAXLIGHTMAPS,
  MIPLEVELS,
  NUM_AMBIENTS,
} from "../bspfile.ts";
import type { CvarDesc } from "../../platform/vid_state.ts";
import type { GpuTexture } from "../render_port.ts";

// modelgen.h constants

export const ALIAS_VERSION = 6;
export const ALIAS_ONSEAM = 0x0020;

// synctype_t
export const ST_SYNC = 0;
export const ST_RAND = 1;

// aliasframetype_t
export const ALIAS_SINGLE = 0;
export const ALIAS_GROUP = 1;

// aliasskintype_t
export const ALIAS_SKIN_SINGLE = 0;
export const ALIAS_SKIN_GROUP = 1;

export const DT_FACES_FRONT = 0x0010;

// little-endian "IDPO"
export const IDPOLYHEADER = ("O".charCodeAt(0) << 24) +
  ("P".charCodeAt(0) << 16) + ("D".charCodeAt(0) << 8) + "I".charCodeAt(0);

export const ALIAS_BASE_SIZE_RATIO = 1.0 / 11.0;
export const MAX_LBM_HEIGHT = 480;

// spritegn.h constants

export const SPRITE_VERSION = 1;

export const SPR_VP_PARALLEL_UPRIGHT = 0;
export const SPR_FACING_UPRIGHT = 1;
export const SPR_VP_PARALLEL = 2;
export const SPR_ORIENTED = 3;
export const SPR_VP_PARALLEL_ORIENTED = 4;

// spriteframetype_t
export const SPR_SINGLE = 0;
export const SPR_GROUP = 1;

// little-endian "IDSP"
export const IDSPRITEHEADER = ("P".charCodeAt(0) << 24) +
  ("S".charCodeAt(0) << 16) + ("D".charCodeAt(0) << 8) + "I".charCodeAt(0);

// gl_model.h -- entity effects

export const EF_BRIGHTFIELD = 1;
export const EF_MUZZLEFLASH = 2;
export const EF_BRIGHTLIGHT = 4;
export const EF_DIMLIGHT = 8;

// Surface flags

export const SURF_PLANEBACK = 2;
export const SURF_DRAWSKY = 4;
export const SURF_DRAWSPRITE = 8;
export const SURF_DRAWTURB = 0x10;
export const SURF_DRAWTILED = 0x20;
export const SURF_DRAWBACKGROUND = 0x40;
export const SURF_UNDERWATER = 0x80;
// Deliberate deviation, from QuakeSpasm (gl_model.h): which liquid a
// SURF_DRAWTURB surface is, so gl_water.ts can give lava, slime and
// teleporters their own alpha (r_lavaalpha, r_slimealpha, r_telealpha)
export const SURF_DRAWLAVA = 0x400;
export const SURF_DRAWSLIME = 0x800;
export const SURF_DRAWTELE = 0x1000;
export const SURF_DRAWWATER = 0x2000;

// Deliberate deviation, from QuakeSpasm (gl_rmain.c): per-liquid alpha.
// 0 means "use r_wateralpha", so the defaults keep GLQuake's look. QS
// registers them in R_Init (gl_rmisc.c); here Mod_Init does.
export const r_lavaalpha: CvarDesc = {
  name: "r_lavaalpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const r_slimealpha: CvarDesc = {
  name: "r_slimealpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};
export const r_telealpha: CvarDesc = {
  name: "r_telealpha",
  string: "0",
  value: 0,
  flags: URL_SAFE,
};

// Plane sides

export const SIDE_FRONT = 0;
export const SIDE_BACK = 1;
export const SIDE_ON = 2;

/** Floats per glpoly_t vertex: x, y, z, s, t, lightmap s, lightmap t. */
export const VERTEXSIZE = 7;

// Model types

export const mod_brush = 0;
export const mod_sprite = 1;
export const mod_alias = 2;

// Entity effect flags (model flags from MDL header)

export const EF_ROCKET = 1; // leave a trail
export const EF_GRENADE = 2; // leave a trail
export const EF_GIB = 4; // leave a trail
export const EF_ROTATE = 8; // rotate (bonus items)
export const EF_TRACER = 16; // green split trail
export const EF_ZOMGIB = 32; // small blood trail
export const EF_TRACER2 = 64; // orange split trail + rotate
export const EF_TRACER3 = 128; // purple trail

// Deliberate deviation, from FitzQuake/QuakeSpasm (gl_model.h): flags that
// aren't in the mdl, set by Mod_SetExtraFlags.
export const MOD_NOLERP = 256; // don't lerp when animating

// Deliberate deviation, from MarkV/QSS via QuakeSpasm and Ironwail
// (gl_model.h): a model flag that makes palette index 255 transparent in
// the mdl's skins. Mods set it in the mdl header; id's models don't.
export const MF_HOLEY = 1 << 14;

// Alias model limits

export const MAX_SKINS = 32;
// Deliberate deviation: QuakeSpasm's limits, were 1024, 256 and 2048 in
// GLQuake. gl_mesh.ts sizes its BuildTris buffers from MAXALIASTRIS and keeps
// its own copy of it (import cycle), so change both together.
export const MAXALIASVERTS = 2400;
export const MAXALIASFRAMES = 1024;
export const MAXALIASTRIS = 4096;

// Deliberate deviation: QuakeSpasm's surface extents limit, 512 in GLQuake
export const MAX_SURFACE_EXTENTS = 2000;

// In-memory model structures (m*_t)

// Typed-array fields can be views into a caller's slab: `new Float32Array( 3 )`
// per struct costs ~6x a view over a shared buffer in V8 (a BSP has tens of
// thousands of structs), and each backing store adds GC work. A struct built
// without a slab allocates its own, as before. Slab offsets are 4-aligned.
export class mvertex_t {
  position: Float32Array;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.position = buffer !== null ?
      new Float32Array(buffer, byteOffset, 3) :
      new Float32Array(3);
  }
}

export class mplane_t {
  normal: Float32Array;
  dist = 0;
  type = 0; // for texture axis selection and fast side tests
  signbits = 0; // signx + signy<<1 + signz<<2

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.normal = buffer !== null ?
      new Float32Array(buffer, byteOffset, 3) :
      new Float32Array(3);
  }
}

export class texture_t {
  name = "";
  width = 0;
  height = 0;
  gl_texturenum = 0;
  texturechain: msurface_t | null = null; // for gl_texsort drawing
  anim_total = 0; // total tenths in sequence ( 0 = no)
  anim_min = 0;
  anim_max = 0;
  anim_next: texture_t | null = null; // in the animation sequence
  alternate_anims: texture_t | null = null; // bmodels in frame 1 use these
  offsets = new Uint32Array(MIPLEVELS); // four mip maps stored
  pixels: Uint8Array | null = null; // raw pixel data
  // Not in C: the renderer's texture (GL_LoadTexture in Mod_LoadTextures, or
  // the uploader's createFallbackTexture). Sky textures leave it unset.
  declare gl_texture: GpuTexture | null;
}

export class medge_t {
  // Deliberate deviation (Ironwail medge_t): unsigned int vertex
  // numbers, so BSP2 maps with more than 65535 vertexes load. The C
  // holds unsigned shorts.
  v: Uint32Array;
  cachededgeoffset = 0;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.v = buffer !== null ?
      new Uint32Array(buffer, byteOffset, 2) :
      new Uint32Array(2);
  }
}

export class mtexinfo_t {
  vecs: [Float32Array, Float32Array];
  mipadjust = 0;
  texture: texture_t | null = null;
  flags = 0;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.vecs = buffer !== null ?
      [
        new Float32Array(buffer, byteOffset, 4),
        new Float32Array(buffer, byteOffset + 16, 4),
      ] :
      [new Float32Array(4), new Float32Array(4)];
  }
}

export class glpoly_t {
  next: glpoly_t | null = null;
  chain: glpoly_t | null = null;
  numverts = 0;
  flags = 0; // for SURF_UNDERWATER
  // VERTEXSIZE floats a vertex (xyz s1t1 s2t2): one flat array from
  // gl_rsurf.ts BuildSurfaceDisplayList, or one array per vertex from
  // gl_warp.ts SubdividePolygon
  verts: Float32Array | Float32Array[] = [];
}

// Bytes of typed-array storage per msurface_t slab slot, in the order
// texturemins (Int32 x2), dlightbits (Uint32 words), extents (Int16 x2),
// styles (Uint8 x MAXLIGHTMAPS)
export function MSURFACE_SLAB_BYTES(): number {
  return 8 + ((MAX_DLIGHTS + 31) >> 5) * 4 + 4 +
    ((MAXLIGHTMAPS + 3) & ~3);
}

export class msurface_t {
  visframe = 0; // should be drawn when node is crossed

  plane: mplane_t | null = null;
  flags = 0;

  firstedge = 0; // look up in model->surfedges[], negative numbers
  numedges = 0; // are backwards edges

  texturemins: Int32Array;
  dlightbits: Uint32Array;
  extents: Int16Array;
  styles: Uint8Array;

  light_s = 0;
  light_t = 0; // gl lightmap coordinates

  polys: glpoly_t | null = null; // multiple if warped
  texturechain: msurface_t | null = null;

  texinfo: mtexinfo_t | null = null;

  // lighting info
  // Not ported: id's cached_light (gl_model.h), the style values a lightmap
  // was built with, which gl_rsurf.c compares to rebuild it. The world shader
  // reads the styles' values itself, as Ironwail (no cached_light) does.
  dlightframe = 0;
  // QuakeSpasm: one bit per dynamic light, in 32-bit words (dlightbits, above)

  lightmaptexturenum = 0;
  cached_dlight = false; // true if dynamic light in cache
  samples: Uint8Array | null = null; // [numstyles*surfsize]
  sampleOffset = 0; // offset into lightdata
  // Not in C: samples are RGB triplets from a .lit (see Mod_LoadLighting)
  rgbsamples = false;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    // Deliberate deviation (Ironwail, gl_model.h): texturemins is
    // `int`, not id's `short`. Large BSP2 maps (the rerelease's mg3
    // map7) have texture-space minimums beyond +-32768, which wrap in
    // 16 bits and move the lightmap origin. Values that fit in a short
    // (all of id's maps) are unchanged. extents stays `short`, as in
    // Ironwail: lightmapped faces are capped at MAX_SURFACE_EXTENTS.
    const dlightwords = (MAX_DLIGHTS + 31) >> 5;
    if (buffer !== null) {
      this.texturemins = new Int32Array(buffer, byteOffset, 2);
      this.dlightbits = new Uint32Array(buffer, byteOffset + 8, dlightwords);
      this.extents = new Int16Array(
        buffer,
        byteOffset + 8 + dlightwords * 4,
        2,
      );
      this.styles = new Uint8Array(
        buffer,
        byteOffset + 12 + dlightwords * 4,
        MAXLIGHTMAPS,
      );
    } else {
      this.texturemins = new Int32Array(2);
      this.dlightbits = new Uint32Array(dlightwords);
      this.extents = new Int16Array(2);
      this.styles = new Uint8Array(MAXLIGHTMAPS);
    }
  }
}

export class mnode_t {
  // common with leaf
  contents = 0; // 0, to differentiate from leafs
  visframe = 0; // node needs to be traversed if current

  minmaxs: Float32Array; // for bounding box culling

  parent: mnode_t | null = null;

  // node specific
  plane: mplane_t | null = null;
  children: [mnode_t | mleaf_t | null, mnode_t | mleaf_t | null] = [null, null];

  firstsurface = 0;
  numsurfaces = 0;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.minmaxs = buffer !== null ?
      new Float32Array(buffer, byteOffset, 6) :
      new Float32Array(6);
  }
}

// minmaxs (Float32 x6) then ambient_sound_level (Uint8 x NUM_AMBIENTS)
export function MLEAF_SLAB_BYTES(): number {
  return 24 + ((NUM_AMBIENTS + 3) & ~3);
}

export class mleaf_t {
  // common with node
  contents = 0; // will be a negative contents number
  visframe = 0; // node needs to be traversed if current

  minmaxs: Float32Array; // for bounding box culling

  parent: mnode_t | null = null;
  _leafIndex = 0; // set by Mod_LoadLeafs; declared here so the shape doesn't change

  // leaf specific
  compressed_vis: Uint8Array | null = null; // Uint8Array slice
  compressed_vis_offset = 0;
  efrags: efrag_t | null = null;

  // C: a pointer into marksurfaces; Mod_LoadLeafs stores the leaf's slice
  firstmarksurface: msurface_t[] | 0 = 0;
  nummarksurfaces = 0;
  key = 0; // BSP sequence number for leaf's contents
  ambient_sound_level: Uint8Array;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.minmaxs = buffer !== null ?
      new Float32Array(buffer, byteOffset, 6) :
      new Float32Array(6);
    this.ambient_sound_level = buffer !== null ?
      new Uint8Array(buffer, byteOffset + 24, NUM_AMBIENTS) :
      new Uint8Array(NUM_AMBIENTS);
  }
}

export class dclipnode_t {
  planenum = 0;
  // Deliberate deviation (QuakeSpasm mclipnode_t): int children, so
  // clipnode and hull 0 node indices past 32767 don't wrap. dclipnode_t
  // holds short children.
  children: Int32Array;

  constructor(buffer: ArrayBuffer | null = null, byteOffset = 0) {
    this.children = buffer !== null ?
      new Int32Array(buffer, byteOffset, 2) :
      new Int32Array(2);
  }
}

export class hull_t {
  clipnodes: dclipnode_t[] | null = null;
  planes: mplane_t[] | null = null;
  firstclipnode = 0;
  lastclipnode = 0;
  clip_mins = new Float32Array(3);
  clip_maxs = new Float32Array(3);
}

// Sprite model structures

export class mspriteframe_t {
  width = 0;
  height = 0;
  up = 0;
  down = 0;
  left = 0;
  right = 0;
  gl_texturenum: GpuTexture | null | 0 = 0; // 0 until Mod_LoadSpriteFrame
}

export class mspritegroup_t {
  numframes = 0;
  intervals: Float32Array | null = null;
  frames: mspriteframe_t[] = [];
}

export class mspriteframedesc_t {
  type = 0; // spriteframetype_t
  frameptr: mspriteframe_t | mspritegroup_t | null = null;
}

export class msprite_t {
  type = 0;
  maxwidth = 0;
  maxheight = 0;
  numframes = 0;
  beamlength = 0;
  cachespot: unknown = null;
  frames: mspriteframedesc_t[] = [];
}

// Alias model structures

export class trivertx_t {
  v = new Uint8Array(3);
  lightnormalindex = 0;
}

export class stvert_t {
  onseam = 0;
  s = 0;
  t = 0;
}

export class dtriangle_t {
  facesfront = 0;
  vertindex = new Int32Array(3);
}

export class mtriangle_t {
  facesfront = 0;
  vertindex = new Int32Array(3);
}

export class maliasframedesc_t {
  firstpose = 0;
  numposes = 0;
  interval = 0;
  bboxmin = new trivertx_t();
  bboxmax = new trivertx_t();
  frame = 0;
  name = "";
}

/**
 * The byte after a pose vertex's lightnormalindex marks a vertex the display
 * list names but the pose lacks (a malformed model): GL_DrawAliasFrame puts it
 * at the origin, as the C does with a null vertex. Real normal indexes are
 * under 162.
 */
export const POSEVERT_MISSING = 255;

export class aliashdr_t {
  ident = 0;
  version = 0;
  scale = new Float32Array(3);
  scale_origin = new Float32Array(3);
  boundingradius = 0;
  eyeposition = new Float32Array(3);
  numskins = 0;
  skinwidth = 0;
  skinheight = 0;
  numverts = 0;
  numtris = 0;
  numframes = 0;
  synctype = 0;
  flags = 0;
  size = 0;

  numposes = 0;
  // the C's pose vertex count; Mod_LoadAliasModel replaces it, for the
  // renderer's display lists, with one view of the model file's trivertx_t
  // bytes (v[3], lightnormalindex) per pose; gl_mesh.ts releases it
  poseverts: number | Uint8Array[] = 0;
  // One Uint8Array per pose, four bytes per vertex in display-list order
  // (v[3], lightnormalindex; POSEVERT_MISSING in the last for a vertex the
  // pose lacks), which GL_MakeAliasModelDisplayLists fills from poseverts.
  // Not objects: a model's vertexes as {v: [x, y, z], lightnormalindex}
  // were 70 bytes each, about 20 MB on lq_e1m1.
  posedata: Uint8Array[] | null = null;
  // gl command list with embedded s/t (gl_mesh.ts stores an Int32Array)
  commands: Int32Array | number[] | null = null;
  // [MAX_SKINS][4]; unloaded slots hold 0, as in the C (gl_mesh.ts)
  gl_texturenum: (GpuTexture | null | 0)[][] = [];
  texels: (number | Uint8Array | null)[] = []; // [MAX_SKINS] - only for player skins
  frames: maliasframedesc_t[] = [];
  // Not in C: the loader's stverts and triangles, set by Mod_LoadAliasModel
  // only when a renderer will build the display lists
  declare stverts?: stvert_t[];
  declare triangles?: mtriangle_t[];

  constructor() {
    // Initialize gl_texturenum as 2D array
    for (let i = 0; i < MAX_SKINS; i++) {
      this.gl_texturenum[i] = [0, 0, 0, 0];
      this.texels[i] = 0;
    }
  }
}

// dmodel_t -- on-disk submodel structure

export class dmodel_t {
  mins = new Float32Array(3);
  maxs = new Float32Array(3);
  origin = new Float32Array(3);
  headnode = new Int32Array(MAX_MAP_HULLS);
  visleafs = 0;
  firstface = 0;
  numfaces = 0;
}

// Whole model

export class model_t {
  name = "";
  needload = false; // bmodels and sprites don't cache normally

  type = 0; // modtype_t
  numframes = 0;
  synctype = 0;

  flags = 0;
  doublesize = false; // in the game's doubleSizeModels (Mod_SetExtraFlags)
  fulllight = false; // in the game's fullLightModels (Mod_SetExtraFlags)
  extraflags_list: string | null = null; // r_nolerp_list the MOD_ flags were built from (Mod_SetExtraFlags)

  // alias model: the .md5mesh replacement (Mod_LoadMD5Replacement)
  md5state = 0; // MD5_UNTRIED, MD5_PENDING or MD5_DONE
  md5hdr: aliashdr_t | null = null; // its aliashdr_t, or null when there is none

  // volume occupied by the model graphics
  mins = new Float32Array(3);
  maxs = new Float32Array(3);
  radius = 0;

  // solid volume for clipping
  clipbox = false;
  clipmins = new Float32Array(3);
  clipmaxs = new Float32Array(3);

  // brush model
  firstmodelsurface = 0;
  nummodelsurfaces = 0;

  numsubmodels = 0;
  submodels: dmodel_t[] | null = null;

  numplanes = 0;
  planes: mplane_t[] | null = null;

  numleafs = 0; // number of visible leafs, not counting 0
  leafs: mleaf_t[] | null = null;

  numvertexes = 0;
  vertexes: mvertex_t[] | null = null;

  numedges = 0;
  edges: medge_t[] | null = null;

  numnodes = 0;
  nodes: mnode_t[] | null = null;

  numtexinfo = 0;
  texinfo: mtexinfo_t[] | null = null;

  numsurfaces = 0;
  surfaces: msurface_t[] | null = null;

  numsurfedges = 0;
  surfedges: Int32Array | null = null;

  numclipnodes = 0;
  clipnodes: dclipnode_t[] | null = null;

  nummarksurfaces = 0;
  marksurfaces: msurface_t[] | null = null;

  hulls: hull_t[] = [];

  numtextures = 0;
  textures: (texture_t | null)[] | null = null;

  visdata: Uint8Array | null = null;
  viswarn = false; // QuakeSpasm: Mod_DecompressVis warned once
  lightdata: Uint8Array | null = null;
  litfile = false; // Ironwail: lightdata is RGB from a .lit
  haslitwater = false; // QuakeSpasm/Ironwail: a liquid face has a lightmap
  entities: string | null = null;
  contentstransparent = 0; // SURF_DRAW* liquids the vis sees through (Mod_CheckWaterVis)

  // additional model data
  cache: { data: aliashdr_t | msprite_t | null } = { data: null }; // cache_user_t equivalent
  _threeTextures = new Set<GpuTexture>();

  constructor() {
    for (let i = 0; i < MAX_MAP_HULLS; i++) {
      this.hulls[i] = new hull_t();
    }
  }
}

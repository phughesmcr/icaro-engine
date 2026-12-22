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
import { MAX_MAP_HULLS } from "./bspfile.ts";
import {
  Hull,
  LeafTable,
  NodeTable,
  PlaneTable,
  SurfaceTable,
  TexinfoTable,
  Texture,
} from "./types_brush.ts";
import { MSprite } from "./types_sprite.ts";
import { AliasHdr } from "./types_alias.ts";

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

/**
 * Entity effect flags Quakespasm-Spiked and DarkPlaces have: additive
 * blending (bit 32, which the 2021 rerelease uses for its pent light, so
 * Icaro's server sends it only to a program that defines EF_ADDITIVE as 32,
 * prFindSupportedEffects), no shadow, drawn at full brightness, a green light,
 * and no flags from the model (spin, trails).
 * @see Quakespasm-Spiked Quake/protocol.h EF_ADDITIVE, EF_FULLBRIGHT, EF_NOSHADOW, EF_GREEN, EF_NOMODELFLAGS
 */
export const EF_ADDITIVE: number = 32;
export const EF_FULLBRIGHT: number = 1 << 9;
export const EF_NOSHADOW: number = 1 << 12;
export const EF_GREEN: number = 1 << 18;
export const EF_NOMODELFLAGS: number = 1 << 23;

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
  /** Animation synchronization mode (`ST_SYNC`, `ST_RAND` or `ST_FRAMETIME`). */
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

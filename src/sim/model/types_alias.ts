// Origin: WinQuake/bspfile.h; WinQuake/gl_model.h; WinQuake/modelgen.h; WinQuake/spritegn.h; QuakeSpasm Quake/gl_model.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_model.h; Quakespasm-Spiked Quake/protocol.h
// model structures and constants: alias (.mdl) models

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
 * An animation that starts at 0 when the entity's frame or model changes
 * (`syncbase` holds minus the start time). Deviation: not in id's synctype_t; it
 * is Quakespasm-Spiked's ST_FRAMETIME. Icaro gives it to IQM models; a .mdl or
 * .spr file that stores synctype 2 gets it too, as in Quakespasm-Spiked.
 * @see Quakespasm-Spiked Quake/r_alias.c R_SetupAliasFrame
 */
export const ST_FRAMETIME = 2 as const;

/**
 * Animation synchronization mode (`ST_SYNC`, `ST_RAND` or `ST_FRAMETIME`).
 * @see WinQuake/modelgen.h synctype_t
 */
export type SyncType = typeof ST_SYNC | typeof ST_RAND | typeof ST_FRAMETIME;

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

// Alias model limits

/** Maximum number of skins per alias model. */
export const MAX_SKINS: number = 32;

// Deliberate deviation: Ironwail's limits (@see Ironwail Quake/gl_model.h MAXALIASVERTS).
// GLQuake had 1024 vertices, 256 frames and 2048 triangles.

/** Maximum number of vertices in an alias model (Ironwail limit). */
export const MAXALIASVERTS: number = 0x7fff;

/**
 * Past this a developer warning. Ironwail's MAXALIASVERTS_QS; QuakeSpasm's own
 * MAXALIASVERTS is 2400 (gl_model.h).
 */
export const MAXALIASVERTS_QS: number = 2000;

/** Maximum number of frames in an alias model (QuakeSpasm limit). */
export const MAXALIASFRAMES: number = 1024;

/** Past this a developer warning: QuakeSpasm stops here. No triangle limit. */
export const MAXALIASTRIS_QS: number = 4096;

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

/** A mesh of an .md5mesh after the first: its GPU mesh and its own skins. */
export interface AliasSurface {
  /** Mesh handle, as AliasHdr.mesh */
  mesh: number;
  /** `[skin][4]` texture handles, as AliasHdr.glTextureNum */
  glTextureNum: number[][];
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
  /** Animation synchronization mode (`ST_SYNC`, `ST_RAND` or `ST_FRAMETIME`). */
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
  /**
   * The meshes of an .md5mesh after the first, drawn with the first's pose
   * (`md5.extra`, in its order): each its own mesh handle and skins.
   */
  surfaces?: AliasSurface[];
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

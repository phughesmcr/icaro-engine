// Origin: WinQuake/bspfile.h; WinQuake/gl_model.h; WinQuake/modelgen.h; WinQuake/spritegn.h; QuakeSpasm Quake/gl_model.h; QuakeSpasm Quake/gl_rmain.c; Ironwail Quake/gl_model.h; Quakespasm-Spiked Quake/protocol.h
// model structures and constants: sprite (.spr) models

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

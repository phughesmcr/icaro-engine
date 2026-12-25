// Origin: WinQuake/quakedef.h; WinQuake/render.h; WinQuake/client.h; Quakespasm-Spiked Quake/quakedef.h; Quakespasm-Spiked Quake/render.h; FTEQW engine/client/pr_csqc.c
// The canonical entity structures (EntityState, DLight, Efrag, Entity).
// Imports no renderer or game module, so core and dedicated servers can
// import it.

import { type AliasHdr, ST_FRAMETIME, ST_RAND } from "./model/types_alias.ts";
import type { Model } from "./model/types.ts";
import { ENTSCALE_DEFAULT, LERP_RESETANIM, LERP_RESETMOVE } from "./limits.ts";

// The vectors of EntityState and Entity are views of one ArrayBuffer per
// struct: a small Float32Array with a buffer of its own costs the JS heap about
// twice as much, and a client holds thousands of both.
const VEC3_BYTES = 12;

/** A CSQC custom skin as the renderer reads it (src/client/csqc/skin.ts) */
export interface EntityCustomSkin {
  /** An image in the paks that replaces the model's skin, "" for none */
  readonly image: string;
  /**
   * The images of `replace` lines that name a surface (an IQM's mesh name),
   * and the one that names none (the empty surface); a model of one surface
   * wears `image`.
   */
  readonly surfaces?: ReadonlyMap<string, string>;
  readonly fallback?: string;
  /** The colours of a player's skin: 0x1000000 + 0xRRGGBB, 0 to 13, or -1 for none */
  readonly upper: number;
  readonly lower: number;
}

/**
 * Networked baseline/delta entity state (`quakedef.h`).
 * @see WinQuake/quakedef.h entity_state_t
 */
export class EntityState {
  /** Entity slot number (QW delta compression). */
  number = 0;
  /** `PE_*` delta bitmask (`PE_SOLID` is carried by `solid`). */
  flags = 0;
  /** World-space origin (`x, y, z`). */
  origin: Float32Array;
  /** Euler angles (`pitch, yaw, roll`). */
  angles: Float32Array;
  /** Precached model index. */
  modelindex = 0;
  /** Animation frame index. */
  frame = 0;
  /** Player colourmap index. */
  colormap = 0;
  /** Alias model skin index. */
  skin = 0;
  /** Entity effect flags (`EF_*`). */
  effects = 0;
  /** `PS_*` solidity bits sent with `PE_SOLID`. */
  solid = 0;
  /** Minimum bounding-box corner for `PS_BOX`. */
  mins: Float32Array;
  /** Maximum bounding-box corner for `PS_BOX`. */
  maxs: Float32Array;
  /** `ENTALPHA_*` opacity byte (Ironwail `EntityState`), sent with `PE_ALPHA`. */
  alpha = 0;
  /** `ENTSCALE_*` scale byte (`16` = `1.0`). */
  scale: number = ENTSCALE_DEFAULT;
  /** `.colormod` as colormodEncode packs it (PE_COLORMOD), 0 for untinted. */
  colormod = 0;
  /** `.tag_entity`'s entity number, 0 for none (PE_TAGINFO) */
  tagEntity = 0;
  /** `.tag_index`, a byte (PE_TAGINFO) */
  tagIndex = 0;
  /**
   * The moment of the next think as `momentToWire` writes it (PE_LERPFINISH),
   * 0 for none: the think interval is the 0.1 s the client assumes.
   */
  lerpFinish = 0;
  /** `.traileffectnum` (PE_TRAILEFFECT), 0 for none. */
  trailEffect = 0;
  /** `.emiteffectnum` (PE_EMITEFFECT), 0 for none. */
  emitEffect = 0;
  /** PE_PUSHSTOP's value: a `PUSHSTOP_*` or the moment a pusher stops at. */
  pushStop = 0;

  /** Allocates the four vec3 fields over one shared `ArrayBuffer`. */
  constructor() {
    const slab = new ArrayBuffer(4 * VEC3_BYTES);
    this.origin = new Float32Array(slab, 0, 3);
    this.angles = new Float32Array(slab, VEC3_BYTES, 3);
    this.mins = new Float32Array(slab, 2 * VEC3_BYTES, 3);
    this.maxs = new Float32Array(slab, 3 * VEC3_BYTES, 3);
  }

  /** Copies every scalar and vector component from `other` into `this`. */
  copyFrom(other: EntityState): void {
    this.number = other.number;
    this.flags = other.flags;
    this.origin[0] = other.origin[0];
    this.origin[1] = other.origin[1];
    this.origin[2] = other.origin[2];
    this.angles[0] = other.angles[0];
    this.angles[1] = other.angles[1];
    this.angles[2] = other.angles[2];
    this.modelindex = other.modelindex;
    this.frame = other.frame;
    this.colormap = other.colormap;
    this.skin = other.skin;
    this.effects = other.effects;
    this.solid = other.solid;
    this.mins[0] = other.mins[0];
    this.mins[1] = other.mins[1];
    this.mins[2] = other.mins[2];
    this.maxs[0] = other.maxs[0];
    this.maxs[1] = other.maxs[1];
    this.maxs[2] = other.maxs[2];
    this.alpha = other.alpha;
    this.scale = other.scale;
    this.colormod = other.colormod;
    this.tagEntity = other.tagEntity;
    this.tagIndex = other.tagIndex;
    this.lerpFinish = other.lerpFinish;
    this.trailEffect = other.trailEffect;
    this.emitEffect = other.emitEffect;
    this.pushStop = other.pushStop;
  }
}

/** @see WinQuake/client.h dlight_t */
export class DLight {
  origin = new Float32Array(3);
  radius = 0;
  die = 0; // stop lighting after this time
  decay = 0; // drop this each second
  minlight = 0; // don't add when contributing less
  key = 0;
  color = new Float32Array([1, 1, 1]); // johnfitz -- lit support via lordhavoc
}

/**
 * Static entity fragment linking an `Entity` into a BSP `mleaf_t` (`render.h`).
 * @see WinQuake/render.h efrag_t
 */
export class Efrag {
  /** Number of the BSP leaf containing this entity fragment, -1 for none. */
  leaf = -1;
  /** Next entity fragment in the same leaf. */
  leafnext: Efrag | null = null;
  /** Owning static entity. */
  entity: Entity | null = null;
  /** Next entity fragment belonging to the same entity. */
  entnext: Efrag | null = null;
}

/**
 * Client-side renderable entity (`render.h`).
 * @see WinQuake/render.h entity_t
 */
export class Entity {
  /** Model changed; force efrag relinking. */
  forcelink = false;

  /**
   * Network update type tag.
   * @see WinQuake/render.h entity_t.update_type
   */
  updateType = 0;

  /** Baseline state used to fill defaults during server updates. */
  baseline: EntityState = new EntityState();

  /** Timestamp of the most recent server update. */
  msgtime = 0;
  /**
   * Last two server origin updates (`[0]` is newest).
   * @see WinQuake/render.h entity_t.msg_origins
   */
  msgOrigins: [Float32Array, Float32Array];
  /** Interpolated world-space origin. */
  origin: Float32Array;
  /**
   * Last two server angle updates (`[0]` is newest).
   * @see WinQuake/render.h entity_t.msg_angles
   */
  msgAngles: [Float32Array, Float32Array];
  /** Interpolated Euler angles. */
  angles: Float32Array;
  /** Assigned model (`null` means invisible/unlinked). */
  model: Model | null = null;
  /** Linked list of BSP leaf efrags for static entities. */
  efrag: Efrag | null = null;
  /** Current animation frame index. */
  frame = 0;
  /** Random animation phase offset for `ST_RAND` models, minus the start time of an `ST_FRAMETIME` animation. */
  syncbase = 0;
  /**
   * Whose shirt and pants colours the alias skin wears: a scoreboard slot
   * plus one (`1..cl.maxclients`), or `0` for the skin as it is. C holds
   * `cl.scores[n].translations` here and gl_rmain.c recovers the player
   * with pointer arithmetic; the number is kept instead, as Quakespasm-Spiked
   * keeps `netstate.colormap`, so a corpse the progs gave a player's
   * `colormap` is coloured too.
   * @see WinQuake/render.h entity_t.colormap
   */
  colormap = 0;
  /** Active entity effect flags (`EF_*`). */
  effects = 0;
  /**
   * Drawn additively: `EF_ADDITIVE` from a server whose bit 32 means that
   * (Icaro's, not the rerelease's pent light), set when the client links it.
   */
  additive = false;
  /** Active alias skin index. */
  skinnum = 0;
  /** `ENTALPHA_*` alpha byte (`0` = opaque). */
  alpha = 0;
  /** `ENTSCALE_*` scale byte (`16` = `1.0`). */
  scale: number = ENTSCALE_DEFAULT;
  /**
   * `.colormod`, packed as EntityState.colormod is: red, green and blue bytes
   * of 32 for 1.0, or 0 for untinted. It multiplies the entity's light.
   * @see Quakespasm-Spiked Quake/render.h entity_t.netstate.colormod
   */
  colormod = 0;
  /**
   * The entity this one is attached to (`setattachment`), 0 for none, and the
   * tag index. `clAttachEntities` moves the entity to where they put it.
   * @see Quakespasm-Spiked Quake/render.h entity_t.netstate.tagentity
   */
  tagEntity = 0;
  tagIndex = 0;
  /**
   * A static entity's particle effect (`cl.particlePrecache` number), or 0.
   * @see Quakespasm-Spiked Quake/quakedef.h entity_state_t.emiteffectnum
   */
  emiteffectnum = 0;

  /** A static entity its model's `r_effect` stands in for: not drawn */
  replacedByEffect = false;
  /** Last frame in which this entity appeared in an active leaf. */
  visframe = 0;

  /** Last frame in which `dlightbits` was refreshed. */
  dlightframe = 0;
  /** Dynamic light bitmask affecting this entity. */
  dlightbits = 0;

  /**
   * Trivial-accept frustum culling hint.
   * @see WinQuake/render.h entity_t.trivial_accept
   */
  trivialAccept = 0;

  /** Last server sequence that updated this entity from packet entities. */
  _lastPESeq = 0;

  // johnfitz -- lerping (FitzQuake/QuakeSpasm render.h; see LERP_*).
  // A new entity starts with nothing to lerp from.
  /** Interpolation control bitmask (`LERP_*`). */
  lerpflags: number = LERP_RESETMOVE | LERP_RESETANIM;
  /** Animation lerp start timestamp. */
  lerpstart = 0;
  /** Animation lerp duration in seconds. */
  lerptime = 0;
  /** Server-provided target timestamp for `LERP_FINISH`. */
  lerpfinish = 0;
  /**
   * While attached: the slide (r_lerpmove) is the top parent's, and
   * `slideFinish` is its `lerpfinish` (0: the usual 0.1 s). Apart from
   * `lerpfinish`, which times the entity's own animation blend.
   */
  slideInherit = false;
  slideFinish = 0;
  /**
   * With `LERP_EXPLICIT`, the second frame and the blend towards it, and
   * the animation time in seconds of each frame (a framegroup's pose).
   * @see Quakespasm-Spiked Quake/render.h entity_t.lerp.snap
   */
  frame2 = 0;
  lerpfrac = 0;
  frame1time = 0;
  frame2time = 0;
  /**
   * The skin matrices (12 floats a joint) of the pose a CSQC program built
   * for this entity, drawn instead of the model's animation; null for none.
   * @see FTEQW engine/client/pr_csqc.c cs_getframestate skeletonindex
   */
  skelBones: Float32Array | null = null;
  /**
   * What a CSQC program's custom skin makes the entity wear (an image of
   * the paks, and colours of a player's skin), or null for the model's own.
   * @see FTEQW engine/client/pr_csqc.c setcustomskin
   */
  customSkin: EntityCustomSkin | null = null;
  /**
   * The light a CSQC program gave the entity (`addentity_lighting`): the
   * direction, average and range, three floats each. `lightKnown` says they
   * are used instead of the light at the entity's origin.
   * @see FTEQW engine/client/pr_csqc.c PF_R_AddEntityLighting
   */
  lightKnown = false;
  readonly lightGiven = new Float32Array(9);
  /** `EFLAGS_VIEWMODEL` and `EFLAGS_EXTERIORMODEL`, of a CSQC entity */
  eflags = 0;
  /**
   * The entity a CSQC program's edict stands for: its `.entnum`, else minus
   * the edict's number. 0 for the engine's own, which have `_entityIndex`.
   * @see FTEQW engine/client/pr_csqc.c CopyCSQCEdictToEntity (`keynum`)
   */
  csqcKey = 0;
  /** Previous alias pose index for frame interpolation. */
  previouspose = 0;
  /** Current alias pose index for frame interpolation. */
  currentpose = 0;
  /** Transform lerp start timestamp. */
  movelerpstart = 0;
  /** Previous origin for transform lerping. */
  previousorigin: Float32Array;
  /** Current origin for transform lerping. */
  currentorigin: Float32Array;
  /** Previous angles for transform lerping. */
  previousangles: Float32Array;
  /** Current angles for transform lerping. */
  currentangles: Float32Array;
  /** Alias header whose poses `previouspose`/`currentpose` index (port-only guard). */
  _lerphdr: AliasHdr | null = null;
  /** `cl_entities` index, set by `CL_EnsureEntities` (C: `ent - cl_entities`). */
  declare _entityIndex?: number;
  /**
   * The renderer's cache id, from 1, given the first time the entity is
   * drawn in a map; 0 until then. render/frontend/instances.ts assigns and
   * zeroes it (port-only).
   */
  renderKey = 0;

  /** Allocates the ten vec3 fields over one shared `ArrayBuffer`. */
  constructor() {
    const slab = new ArrayBuffer(10 * VEC3_BYTES);
    this.msgOrigins = [
      new Float32Array(slab, 0, 3),
      new Float32Array(slab, VEC3_BYTES, 3),
    ];
    this.origin = new Float32Array(slab, 2 * VEC3_BYTES, 3);
    this.msgAngles = [
      new Float32Array(slab, 3 * VEC3_BYTES, 3),
      new Float32Array(slab, 4 * VEC3_BYTES, 3),
    ];
    this.angles = new Float32Array(slab, 5 * VEC3_BYTES, 3);
    this.previousorigin = new Float32Array(slab, 6 * VEC3_BYTES, 3);
    this.currentorigin = new Float32Array(slab, 7 * VEC3_BYTES, 3);
    this.previousangles = new Float32Array(slab, 8 * VEC3_BYTES, 3);
    this.currentangles = new Float32Array(slab, 9 * VEC3_BYTES, 3);
  }
}

/**
 * The `syncbase` of an entity that has a new model: a random phase for
 * `ST_RAND`, `-time` for `ST_FRAMETIME` (the animation starts now; the sign
 * matches Ironwail and Quakespasm-Spiked, so every model adds `syncbase`), else 0.
 * @see QuakeSpasm Quake/cl_parse.c CL_ParseUpdate
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseEntityUpdate
 */
export function entSyncBaseForModel(model: Model, time: number): number {
  if (model.synctype === ST_RAND) return (Math.random() * 0x7fff | 0) / 0x7fff;
  return model.synctype === ST_FRAMETIME ? -time : 0.0;
}

/** An `ST_FRAMETIME` model's animation starts again when its frame changes. */
export function entRestartSyncOnFrame(ent: Entity, time: number): void {
  if (ent.model !== null && ent.model.synctype === ST_FRAMETIME) {
    ent.syncbase = -time;
  }
}

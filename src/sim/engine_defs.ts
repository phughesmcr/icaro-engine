// Origin: WinQuake/quakedef.h; WinQuake/server.h; WinQuake/sv_move.c; WinQuake/sv_phys.c; QuakeSpasm Quake/quakedef.h; QuakeSpasm Quake/protocol.h; Ironwail Quake/quakedef.h; Ironwail Quake/protocol.h; Quakespasm-Spiked Quake/server.h
// Core engine limits, entity encoding, canonical render/entity structures, and
// the shared render scene contract (docs/archive/architecture-plan-2026-11.md
// steps 7-8, G1/G2/G5). Imports nothing from the renderer or game layer so both
// core and dedicated servers can import it without pulling in Three.js or gl_*.

import type { AliasHdr, MLeaf, MNode, Model } from "./model/types.ts";
import type { EntitySlots } from "../platform/ports/render_port.ts";
import { CONTENTS_CLIP, CONTENTS_SOLID } from "./model/bspfile.ts";

export const VERSION = 1.09;
export const GLQUAKE_VERSION = 1.00;

// angles
export const PITCH = 0; // up / down
export const YAW = 1; // left / right
export const ROLL = 2; // fall over

export const MAX_QPATH = 64; // max length of a quake game pathname
export const MAX_OSPATH = 128; // max length of a filesystem pathname

export const ON_EPSILON = 0.1; // point on plane side epsilon

/**
 * The highest ledge walking movement climbs.
 * @see WinQuake/sv_phys.c STEPSIZE
 * @see WinQuake/sv_move.c STEPSIZE
 */
export const STEPSIZE = 18;

// edict->solid values (server.h)

export const SOLID_NOT = 0; // no interaction with other objects
export const SOLID_TRIGGER = 1; // touch on edge, but not blocking
export const SOLID_BBOX = 2; // touch on edge, block
export const SOLID_SLIDEBOX = 3; // touch on edge, but not an onground
export const SOLID_BSP = 4; // bsp clip, touch on edge, block
// Quakespasm-Spiked's SOLID_EXT_CORPSE: a box that slideboxes and other
// corpses pass through (world.ts)
export const SOLID_CORPSE = 5;

/**
 * A trigger touched only where its brushes are, not across its whole box.
 * @see Quakespasm-Spiked Quake/server.h SOLID_EXT_BSPTRIGGER
 */
export const SOLID_BSPTRIGGER = 22;

/**
 * Whether a solid entity with this `skin` blocks movement. A negative skin
 * makes it a volume of those contents (water, ladder and so on), and only the
 * solid and clip ones block.
 * @see Quakespasm-Spiked Quake/world.c SV_ClipToLinks
 */
export function brushBlocks(skin: number): boolean {
  const contents = skin | 0;
  return skin >= 0 || contents === CONTENTS_SOLID || contents === CONTENTS_CLIP;
}

/**
 * Deliberate deviation, QuakeSpasm's and Ironwail's size (id: 8000). Big
 * mods need it: an Arcane Dimensions map's serverinfo (the precache lists)
 * is over 8000 bytes, and so are some messages in LibreQuake's demos.
 */
export const MAX_MSGLEN = 64000; // max length of a reliable message
// QuakeSpasm's and Ironwail's size (quakedef.h; id: 1024): MAX_DATAGRAM sizes
// sv.datagram and the local client's datagram, so a big map's entities fit one
// frame. A nonlocal client gets at most DATAGRAM_MTU, so its datagrams aren't
// fragmented (see svClientDatagramSize). It must stay within MAX_MSGLEN: a
// demo records the local client's datagrams as they are.
export const MAX_DATAGRAM = 64000; // max length of unreliable message
export const DATAGRAM_MTU = 1400; // FitzQuake: actual limit for unreliable messages to nonlocal clients
export const MAX_DATAGRAM_ID = 1024;

// per-level limits (Ironwail's limits for the 2021 rerelease maps)
export const MIN_EDICTS = 256; // johnfitz -- lowest allowed value for max_edicts cvar
export const MAX_EDICTS = 32000; // johnfitz -- highest allowed value for max_edicts cvar
export const MAX_LIGHTSTYLES = 64;
export const MAX_MODELS = 4096; // johnfitz -- was 256
/** @see Quakespasm-Spiked Quake/quakedef.h MAX_PARTICLETYPES */
export const MAX_PARTICLETYPES = 2048;
export const MAX_SOUNDS = 2048; // johnfitz -- was 256

/**
 * Player slots the client reads from a server: cl.maxclients, the scoreboard
 * and what is kept per player. QSS's limit, so its servers and demos with more
 * than 16 slots load.
 * @see Quakespasm-Spiked Quake/quakedef.h MAX_SCOREBOARD
 */
export const MAX_SCOREBOARD = 255;
/**
 * Players this server hosts
 * @see WinQuake/quakedef.h MAX_SCOREBOARD
 */
export const MAX_SERVER_CLIENTS = 16;
export const MAX_SCOREBOARDNAME = 32;

export const SAVEGAME_COMMENT_LENGTH = 39;

export const MAX_STYLESTRING = 64;

// stats are integers communicated to the client by the server
// (quakedef.h in id's C and QuakeSpasm: the engine's stats layout, read by
// svc_updatestat and svc_clientdata)
// Ironwail's sizes: id's MAX_CL_STATS is 32, which stays the part
// svc_updatestat carries custom stats in (svWriteStats).
export const MAX_CL_BASE_STATS = 32;
export const MAX_CL_STATS = 256;
/** Ironwail: the first stat SV_WriteStats may send */
export const STAT_NONCLIENT = 11;
export const STAT_HEALTH = 0;
export const STAT_FRAGS = 1;
export const STAT_WEAPON = 2;
export const STAT_AMMO = 3;
export const STAT_ARMOR = 4;
export const STAT_WEAPONFRAME = 5;
export const STAT_SHELLS = 6;
export const STAT_NAILS = 7;
export const STAT_ROCKETS = 8;
export const STAT_CELLS = 9;
export const STAT_ACTIVEWEAPON = 10;
export const STAT_TOTALSECRETS = 11;
export const STAT_TOTALMONSTERS = 12;
export const STAT_SECRETS = 13; // bumped on client side by svc_foundsecret
export const STAT_MONSTERS = 14; // bumped by svc_killedmonster
export const STAT_PING = 15; // client round-trip time in milliseconds
/**
 * Ironwail's cl.stats mirror of cl.items, for CSQC. It shares STAT_PING's
 * number: under PROTOCOL_ICARO the client keeps the ping it is sent in
 * cl.serverPing instead, so cl.stats[15] is the items there too (STAT_PING is
 * only Icaro's wire number).
 */
export const STAT_ITEMS = 15;
// Quakespasm-Spiked quakedef.h: with PEXT2_PREDINFO these stats take the
// place of svc_clientdata's fields
export const STAT_VIEWHEIGHT = 16;
export const STAT_IDEALPITCH = 25;
export const STAT_PUNCHANGLE_X = 26;
export const STAT_PUNCHANGLE_Y = 27;
export const STAT_PUNCHANGLE_Z = 28;

export const SOUND_CHANNELS = 8;

/**
 * quakedef.h quakeparms_t: the host system specifies the base of the
 * directory tree, the command line parms passed to the program, and the
 * amount of memory available for the program to use. host_state.ts types the
 * parms hostInit's caller fills.
 * @see WinQuake/quakedef.h quakeparms_t
 */
export class QuakeParms {
  basedir = "";
  cachedir = "";
  argc = 0;
  argv: string[] = [];
}

// Deliberate deviation: 64 as in QuakeSpasm/Ironwail (id: 32). msurface_t
// dlightbits is a word array sized from this (types.ts), so lights 32 and
// up get their own bits (dynamic_light.ts rMarkLights).
export const MAX_DLIGHTS = 64;
// Deliberate deviation: raised to Ironwail's value (id: 256).
export const MAX_VISEDICTS = 16384;

// Entity alpha
// Ported from: Ironwail Quake/protocol.h (johnfitz)

export const ENTALPHA_DEFAULT = 0; // entity's alpha is "default" (i.e. water obeys r_wateralpha) -- must be zero so zeroed out memory works
export const ENTALPHA_ZERO = 1; // entity is invisible (lowest possible alpha)
export const ENTALPHA_ONE = 255; // entity is fully opaque (highest possible alpha)

/**
 * server convert to byte to send to client
 * @see Ironwail Quake/protocol.h ENTALPHA_ENCODE
 */
export function entAlphaEncode(a: number): number {
  if (a === 0) return ENTALPHA_DEFAULT;
  const x = Math.min(255, Math.max(1, a * 254 + 1));
  return (x > 0 ? x + 0.5 : x - 0.5) | 0; // Q_rint
}

/**
 * client convert to float for rendering
 * @see Ironwail Quake/protocol.h ENTALPHA_DECODE
 */
export function entAlphaDecode(a: number): number {
  return a === ENTALPHA_DEFAULT ? 1.0 : (a - 1) / 254;
}

/**
 * server convert to float for savegame
 * @see Ironwail Quake/protocol.h ENTALPHA_TOSAVE
 */
export function entAlphaToSave(a: number): number {
  return a === ENTALPHA_DEFAULT ?
    0.0 :
    (a === ENTALPHA_ZERO ? -1.0 : (a - 1) / 254);
}

// Entity scale
// Ported from: QuakeSpasm Quake/protocol.h (also Ironwail and QSS)

export const ENTSCALE_DEFAULT = 16; // Equivalent to float 1.0f due to byte packing.

/**
 * server convert to byte to send to client
 * @see Ironwail Quake/protocol.h ENTSCALE_ENCODE
 */
export function entScaleEncode(a: number): number {
  return a !== 0 ? (a * ENTSCALE_DEFAULT) & 0xFF : ENTSCALE_DEFAULT;
}

/**
 * client convert to float for rendering
 * @see Ironwail Quake/protocol.h ENTSCALE_DECODE
 */
export function entScaleDecode(a: number): number {
  return a / ENTSCALE_DEFAULT;
}

// Deliberate deviation, from FitzQuake/QuakeSpasm (render.h): entity_t
// lerpflags for r_lerpmodels and r_lerpmove.
export const LERP_MOVESTEP = 1 << 0; // this is a MOVETYPE_STEP entity, enable movement lerp
export const LERP_RESETANIM = 1 << 1; // disable anim lerping until next anim frame
export const LERP_RESETANIM2 = 1 << 2; // set this and previous flag to disable anim lerping for two anim frames
export const LERP_RESETMOVE = 1 << 3; // disable movement lerping until next origin/angles change
export const LERP_FINISH = 1 << 4; // use lerpfinish time from server update instead of assuming interval of 0.1
/**
 * Not in FitzQuake: the poses and blend come from the entity's `frame`,
 * `frame2`, `lerpfrac`, `frame1time` and `frame2time` (a CSQC program's
 * `addentity`), not from the server's updates.
 * @see Quakespasm-Spiked Quake/render.h LERP_EXPLICIT
 */
export const LERP_EXPLICIT = 1 << 5;

/**
 * `entity_t.eflags` of an entity a CSQC program added: drawn with the view's
 * weapon model, or only in the player's own view.
 * @see Quakespasm-Spiked Quake/render.h EFLAGS_VIEWMODEL
 * @see Quakespasm-Spiked Quake/render.h EFLAGS_EXTERIORMODEL
 */
export const EFLAGS_VIEWMODEL = 4;
export const EFLAGS_EXTERIORMODEL = 8;

// The vectors of EntityState and Entity are views of one ArrayBuffer per
// struct: a small Float32Array with a buffer of its own costs the JS heap about
// twice as much, and a client holds thousands of both.
const VEC3_BYTES = 12;

/** A CSQC custom skin as the renderer reads it (src/client/csqc/skin.ts) */
export interface EntityCustomSkin {
  /** An image in the paks that replaces the model's skin, "" for none */
  readonly image: string;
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
  /** BSP leaf containing this entity fragment. */
  leaf: MLeaf | null = null;
  /** Next entity fragment in the same leaf. */
  leafnext: Efrag | null = null;
  /** Owning static entity. */
  entity: Entity | null = null;
  /** Next entity fragment belonging to the same entity. */
  entnext: Efrag | null = null;
}

/**
 * The renderer's fields on an entity (render_port.ts EntitySlots); a type-only
 * merge, so the class and its JS are unchanged.
 * @see WinQuake/render.h entity_t
 */
export interface Entity extends EntitySlots {}

/** Client-side renderable entity (`render.h`). */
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
  /** Random animation phase offset for `ST_RAND` models. */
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
  /** Active alias skin index. */
  skinnum = 0;
  /** `ENTALPHA_*` alpha byte (`0` = opaque). */
  alpha = 0;
  /** `ENTSCALE_*` scale byte (`16` = `1.0`). */
  scale: number = ENTSCALE_DEFAULT;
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
  /** For brush models, first world BSP node splitting the bmodel (or `null`). */
  topnode: MNode | null = null;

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

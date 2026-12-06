// Core engine limits, entity encoding, canonical render/entity structures, and
// the shared render scene contract (docs/archive/architecture-plan-2026-11.md
// steps 7-8, G1/G2/G5). Imports nothing from the renderer or game layer so both
// core and dedicated servers can import it without pulling in Three.js or gl_*.

import type {
  aliashdr_t,
  mleaf_t,
  mnode_t,
  model_t,
} from "./model/mod_types.ts";
import type {
  DebugEdict,
  DebugServerView,
  EntitySlots,
} from "./render_port.ts";
import { R_SetDebugServer } from "./r_bind.ts";

export const VERSION = 1.09;
export const GLQUAKE_VERSION = 1.00;

// angles
export const PITCH = 0; // up / down
export const YAW = 1; // left / right
export const ROLL = 2; // fall over

export const MAX_QPATH = 64; // max length of a quake game pathname
export const MAX_OSPATH = 128; // max length of a filesystem pathname

export const ON_EPSILON = 0.1; // point on plane side epsilon

// edict->solid values (server.h)

export const SOLID_NOT = 0; // no interaction with other objects
export const SOLID_TRIGGER = 1; // touch on edge, but not blocking
export const SOLID_BBOX = 2; // touch on edge, block
export const SOLID_SLIDEBOX = 3; // touch on edge, but not an onground
export const SOLID_BSP = 4; // bsp clip, touch on edge, block

/**
 * Deliberate deviation, QuakeSpasm's and Ironwail's size (id: 8000). Big
 * mods need it: an Arcane Dimensions map's serverinfo (the precache lists)
 * is over 8000 bytes, and so are some messages in LibreQuake's demos.
 */
export const MAX_MSGLEN = 64000; // max length of a reliable message
// QuakeSpasm's and Ironwail's size (quakedef.h; id: 1024): MAX_DATAGRAM sizes
// sv.datagram and the local client's datagram, so a big map's entities fit one
// frame. A nonlocal client gets at most DATAGRAM_MTU, so its datagrams aren't
// fragmented (see SV_ClientDatagramSize). It must stay within MAX_MSGLEN: a
// demo records the local client's datagrams as they are.
export const MAX_DATAGRAM = 64000; // max length of unreliable message
export const DATAGRAM_MTU = 1400; // FitzQuake: actual limit for unreliable messages to nonlocal clients
export const MAX_DATAGRAM_ID = 1024;

// per-level limits (Ironwail's limits for the 2021 rerelease maps)
export const MIN_EDICTS = 256; // johnfitz -- lowest allowed value for max_edicts cvar
export const MAX_EDICTS = 32000; // johnfitz -- highest allowed value for max_edicts cvar
export const MAX_LIGHTSTYLES = 64;
export const MAX_MODELS = 4096; // johnfitz -- was 256
export const MAX_SOUNDS = 2048; // johnfitz -- was 256

export const MAX_SCOREBOARD = 16;
export const MAX_SCOREBOARDNAME = 32;

export const SAVEGAME_COMMENT_LENGTH = 39;

export const MAX_STYLESTRING = 64;

// stats are integers communicated to the client by the server
// (quakedef.h in id's C and QuakeSpasm: the engine's stats layout, read by
// svc_updatestat and svc_clientdata)
// Ironwail's sizes: id's MAX_CL_STATS is 32, which stays the part
// svc_updatestat carries custom stats in (SV_WriteStats).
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
 * number: the client keeps the ping it is sent in cl.server_ping instead, so
 * cl.stats[15] is the items there (STAT_PING is only the wire's number).
 */
export const STAT_ITEMS = 15;

export const SOUND_CHANNELS = 8;

/**
 * quakedef.h quakeparms_t: the host system specifies the base of the
 * directory tree, the command line parms passed to the program, and the
 * amount of memory available for the program to use. host_state.ts types the
 * parms Host_Init's caller fills.
 */
export class quakeparms_t {
  basedir = "";
  cachedir = "";
  argc = 0;
  argv: string[] = [];
}

// Deliberate deviation: 64 as in QuakeSpasm/Ironwail (id: 32). msurface_t
// dlightbits is a word array sized from this (mod_types.ts), so lights 32 and
// up get their own bits (gl_rlight.ts R_MarkLights).
export const MAX_DLIGHTS = 64;
// Deliberate deviation: raised to Ironwail's value (id: 256).
export const MAX_VISEDICTS = 16384;

// Entity alpha
// Ported from: Ironwail Quake/protocol.h (johnfitz)

export const ENTALPHA_DEFAULT = 0; // entity's alpha is "default" (i.e. water obeys r_wateralpha) -- must be zero so zeroed out memory works
export const ENTALPHA_ZERO = 1; // entity is invisible (lowest possible alpha)
export const ENTALPHA_ONE = 255; // entity is fully opaque (highest possible alpha)

/** server convert to byte to send to client */
export function ENTALPHA_ENCODE(a: number): number {
  if (a === 0) return ENTALPHA_DEFAULT;
  const x = Math.min(255, Math.max(1, a * 254 + 1));
  return (x > 0 ? x + 0.5 : x - 0.5) | 0; // Q_rint
}

/** client convert to float for rendering */
export function ENTALPHA_DECODE(a: number): number {
  return a === ENTALPHA_DEFAULT ? 1.0 : (a - 1) / 254;
}

/** server convert to float for savegame */
export function ENTALPHA_TOSAVE(a: number): number {
  return a === ENTALPHA_DEFAULT ?
    0.0 :
    (a === ENTALPHA_ZERO ? -1.0 : (a - 1) / 254);
}

// Entity scale
// Ported from: QuakeSpasm Quake/protocol.h (also Ironwail and QSS)

export const ENTSCALE_DEFAULT = 16; // Equivalent to float 1.0f due to byte packing.

/** server convert to byte to send to client */
export function ENTSCALE_ENCODE(a: number): number {
  return a !== 0 ? (a * ENTSCALE_DEFAULT) & 0xFF : ENTSCALE_DEFAULT;
}

/** client convert to float for rendering */
export function ENTSCALE_DECODE(a: number): number {
  return a / ENTSCALE_DEFAULT;
}

// Deliberate deviation, from FitzQuake/QuakeSpasm (render.h): entity_t
// lerpflags for r_lerpmodels and r_lerpmove.
export const LERP_MOVESTEP = 1 << 0; // this is a MOVETYPE_STEP entity, enable movement lerp
export const LERP_RESETANIM = 1 << 1; // disable anim lerping until next anim frame
export const LERP_RESETANIM2 = 1 << 2; // set this and previous flag to disable anim lerping for two anim frames
export const LERP_RESETMOVE = 1 << 3; // disable movement lerping until next origin/angles change
export const LERP_FINISH = 1 << 4; // use lerpfinish time from server update instead of assuming interval of 0.1

// The vectors of entity_state_t and entity_t are views of one ArrayBuffer per
// struct: a small Float32Array with a buffer of its own costs the JS heap about
// twice as much, and a client holds thousands of both.
const VEC3_BYTES = 12;

// entity_state_t - baseline state for entity
export class entity_state_t {
  number = 0; // entity number (QW delta compression)
  flags = 0; // PE_* delta bits (QW delta compression); PE_SOLID is carried by solid
  origin: Float32Array;
  angles: Float32Array;
  modelindex = 0;
  frame = 0;
  colormap = 0;
  skin = 0;
  effects = 0;
  solid = 0; // PS_* bits, sent with PE_SOLID
  mins: Float32Array; // box for PS_BOX
  maxs: Float32Array;
  alpha = 0; // ENTALPHA_* byte (Ironwail entity_state_t), sent with PE_ALPHA
  scale = ENTSCALE_DEFAULT;

  constructor() {
    const slab = new ArrayBuffer(4 * VEC3_BYTES);
    this.origin = new Float32Array(slab, 0, 3);
    this.angles = new Float32Array(slab, VEC3_BYTES, 3);
    this.mins = new Float32Array(slab, 2 * VEC3_BYTES, 3);
    this.maxs = new Float32Array(slab, 3 * VEC3_BYTES, 3);
  }

  copyFrom(other: entity_state_t): void {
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

export class dlight_t {
  origin = new Float32Array(3);
  radius = 0;
  die = 0; // stop lighting after this time
  decay = 0; // drop this each second
  minlight = 0; // don't add when contributing less
  key = 0;
  color = new Float32Array([1, 1, 1]); // johnfitz -- lit support via lordhavoc
}

export class efrag_t {
  leaf: mleaf_t | null = null;
  leafnext: efrag_t | null = null; // next efrag in same leaf
  entity: entity_t | null = null; // owning entity
  entnext: efrag_t | null = null; // next efrag for same entity
}

/**
 * The renderer's fields on an entity (render_port.ts EntitySlots); a type-only
 * merge, so the class and its JS are unchanged.
 */
export interface entity_t extends EntitySlots {}

export class entity_t {
  forcelink = false; // model changed

  update_type = 0;

  baseline = new entity_state_t(); // to fill in defaults in updates

  msgtime = 0; // time of last update
  msg_origins: [Float32Array, Float32Array]; // last two updates (0 is newest)
  origin: Float32Array;
  msg_angles: [Float32Array, Float32Array]; // last two updates (0 is newest)
  angles: Float32Array;
  model: model_t | null = null; // NULL = no model
  efrag: efrag_t | null = null; // linked list of efrags
  frame = 0;
  syncbase = 0; // for client-side animations
  colormap: Uint8Array | null = null; // byte pointer
  effects = 0; // light, particles, etc
  skinnum = 0; // for Alias models
  alpha = 0; // johnfitz -- alpha (ENTALPHA_*; 0 is opaque)
  scale = ENTSCALE_DEFAULT; // ENTSCALE_* byte (QuakeSpasm render.h), 16 is 1.0
  visframe = 0; // last frame this entity was found in an active leaf

  dlightframe = 0; // dynamic lighting
  dlightbits = 0;

  // FIXME: could turn these into a union
  trivial_accept = 0;
  topnode: mnode_t | null = null; // for bmodels, first world node that splits bmodel, or NULL if not split

  _lastPESeq = 0; // last server sequence this entity was updated from packet entities (for interpolation)

  // johnfitz -- lerping (FitzQuake/QuakeSpasm render.h; see LERP_*).
  // A new entity starts with nothing to lerp from.
  lerpflags = LERP_RESETMOVE | LERP_RESETANIM;
  lerpstart = 0; // animation lerping
  lerptime = 0; // animation lerping
  lerpfinish = 0; // lerping -- server sent us a more accurate interval, use it instead of 0.1
  previouspose = 0; // animation lerping
  currentpose = 0; // animation lerping
  movelerpstart = 0; // transform lerping
  previousorigin: Float32Array; // transform lerping
  currentorigin: Float32Array; // transform lerping
  previousangles: Float32Array; // transform lerping
  currentangles: Float32Array; // transform lerping
  _lerphdr: aliashdr_t | null = null; // aliashdr the poses above index (port-only guard)
  /** cl_entities index, set by CL_EnsureEntities (C: ent - cl_entities) */
  declare _entityIndex?: number;

  constructor() {
    const slab = new ArrayBuffer(10 * VEC3_BYTES);
    this.msg_origins = [
      new Float32Array(slab, 0, 3),
      new Float32Array(slab, VEC3_BYTES, 3),
    ];
    this.origin = new Float32Array(slab, 2 * VEC3_BYTES, 3);
    this.msg_angles = [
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

/** What sv_main.ts registers: its live server objects and SV_FatPVS. */
export interface DebugServerHooks {
  getSv: () => {
    active: boolean;
    num_edicts: number;
    edicts: DebugEdict[] | null;
    models: (model_t | null | undefined)[];
  };
  getSvPlayer: () => DebugEdict | null;
  SV_FatPVS: (org: Float32Array) => Uint8Array;
}

/**
 * Registers the local server for r_showbboxes (gl_rdebug.ts) as a
 * DebugServerView (docs/design/engine-interfaces.md 2.2): the renderer sees the
 * server only through it. sv_main.ts calls this once at import. Edicts are
 * the server's own objects, not wrappers, so the view allocates nothing.
 */
export function R_SetDebugServerHooks(hooks: DebugServerHooks): void {
  const { getSv, getSvPlayer, SV_FatPVS } = hooks;
  const view: DebugServerView = {
    active: () => {
      const sv = getSv();
      return sv.active === true && sv.edicts !== null;
    },
    numEdicts: () => getSv().num_edicts,
    edict: (n: number) => (getSv().edicts as DebugEdict[])[n],
    player: () => getSvPlayer(),
    model: (index: number) => {
      const models = getSv().models;
      const m = index >= 0 && index < models.length ? models[index] : null;
      return m !== null && m !== undefined ? m : null;
    },
    fatPVS: (org: Float32Array) => SV_FatPVS(org),
  };
  R_SetDebugServer(view);
}

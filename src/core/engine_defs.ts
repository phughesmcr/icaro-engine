// Core engine limits, entity encoding, canonical render/entity structures, and
// the shared render scene contract (docs/architecture-plan.md steps 7-8, G1/G2/G5).
// Imports nothing from the renderer or game layer so both core and dedicated
// servers can import it without pulling in Three.js or gl_*.

import type { aliashdr_t, mleaf_t, mnode_t, model_t } from "./mod_types.ts";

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
 * Deliberate deviation, QuakeSpasm's and Ironwail's size (id: 8000). Big
 * mods need it: an Arcane Dimensions map's serverinfo (the precache lists)
 * is over 8000 bytes, and so are some messages in LibreQuake's demos.
 */
export const MAX_MSGLEN = 64000; // max length of a reliable message
// Deliberate deviation, after FitzQuake/QuakeSpasm: MAX_DATAGRAM (id: 1024)
// sizes the server's buffers and the local client's datagram, and a nonlocal
// client gets at most DATAGRAM_MTU, so its datagrams aren't fragmented (see
// SV_ClientDatagramSize).
export const MAX_DATAGRAM = 4096; // max length of unreliable message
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

// Deliberate deviation: 64 as in QuakeSpasm/Ironwail (id: 32). msurface_t
// dlightbits is a word array sized from this (mod_types.ts), so lights 32 and
// up get their own bits (gl_rlight.js R_MarkLights).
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

// entity_state_t - baseline state for entity
export class entity_state_t {
  number = 0; // entity number (QW delta compression)
  flags = 0; // PE_* delta bits (QW delta compression); PE_SOLID is carried by solid
  origin = new Float32Array(3);
  angles = new Float32Array(3);
  modelindex = 0;
  frame = 0;
  colormap = 0;
  skin = 0;
  effects = 0;
  solid = 0; // PS_* bits, sent with PE_SOLID
  mins = new Float32Array(3); // box for PS_BOX
  maxs = new Float32Array(3);
  alpha = 0; // ENTALPHA_* byte (Ironwail entity_state_t), sent with PE_ALPHA
  scale = ENTSCALE_DEFAULT;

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

export class entity_t {
  forcelink = false; // model changed

  update_type = 0;

  baseline = new entity_state_t(); // to fill in defaults in updates

  msgtime = 0; // time of last update
  msg_origins: [Float32Array, Float32Array] = [
    new Float32Array(3), // last two updates (0 is newest)
    new Float32Array(3),
  ];
  origin = new Float32Array(3);
  msg_angles: [Float32Array, Float32Array] = [
    new Float32Array(3), // last two updates (0 is newest)
    new Float32Array(3),
  ];
  angles = new Float32Array(3);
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
  previousorigin = new Float32Array(3); // transform lerping
  currentorigin = new Float32Array(3); // transform lerping
  previousangles = new Float32Array(3); // transform lerping
  currentangles = new Float32Array(3); // transform lerping
  _lerphdr: aliashdr_t | null = null; // aliashdr the poses above index (port-only guard)
}

export interface CvarValueHolder {
  value: number;
}

export interface LightStyleLike {
  length: number;
  map: string;
}

export interface RenderSceneHooks {
  cl?: unknown;
  cls?: unknown;
  dlights?: dlight_t[] | null;
  entities?: entity_t[] | null;
  lightstyle?: LightStyleLike[] | null;
  static_entities?: entity_t[] | null;
  temp_entities?: entity_t[] | null;
  visedicts?: entity_t[] | null;
  getNumVisEdicts?: () => number;
  setNumVisEdicts?: (val: number) => void;
  isDedicated?: () => boolean;
  isConnectedAndSignedOn?: () => boolean;
  getRealtime?: () => number;
}

export interface ViewHooks {
  chase_active?: CvarValueHolder;
  v_gamma?: CvarValueHolder;
  v_contrast?: CvarValueHolder;
  V_CalcBlend?: () => void;
  V_SetContentsColor?: (contents: number) => void;
}

export interface DebugServerHooks {
  getSv?: () => unknown;
  getSvPlayer?: () => unknown;
  SV_FatPVS?:
    | ((org: Float32Array | number[], worldmodel: model_t) => Uint8Array)
    | null;
}

export interface RenderScene {
  cl: unknown;
  cls: unknown;
  dlights: dlight_t[] | null;
  entities: entity_t[] | null;
  lightstyle: LightStyleLike[] | null;
  static_entities: entity_t[] | null;
  temp_entities: entity_t[] | null;
  visedicts: entity_t[] | null;
  getNumVisEdicts: () => number;
  setNumVisEdicts: (val: number) => void;
  isDedicated: () => boolean;
  isConnectedAndSignedOn: () => boolean;
  getRealtime: () => number;
  chase_active: CvarValueHolder;
  v_gamma: CvarValueHolder;
  v_contrast: CvarValueHolder;
  V_CalcBlend: () => void;
  V_SetContentsColor: (contents: number) => void;
  getSv: () => unknown;
  getSvPlayer: () => unknown;
  SV_FatPVS:
    | ((org: Float32Array | number[], worldmodel: model_t) => Uint8Array)
    | null;
}

/**
 * Shared render scene contract (G1/G5). The game layer (client.js, host.js,
 * view.js, chase.js, sv_main.js) registers live references once at init so
 * per-frame rendering reads directly without allocations.
 */
export const r_scene: RenderScene = {
  cl: null,
  cls: null,
  dlights: null,
  entities: null,
  lightstyle: null,
  static_entities: null,
  temp_entities: null,
  visedicts: null,
  getNumVisEdicts: () => 0,
  setNumVisEdicts: (_val: number) => {},
  isDedicated: () => false,
  isConnectedAndSignedOn: () => false,
  getRealtime: () => 0,
  chase_active: { value: 0 },
  v_gamma: { value: 1 },
  v_contrast: { value: 1 },
  V_CalcBlend: () => {},
  V_SetContentsColor: (_contents: number) => {},
  getSv: () => null,
  getSvPlayer: () => null,
  SV_FatPVS: null,
};

/** Sets client/host fields on the shared render scene. */
export function R_SetScene(hooks: RenderSceneHooks): void {
  if (hooks.cl !== undefined) r_scene.cl = hooks.cl;
  if (hooks.cls !== undefined) r_scene.cls = hooks.cls;
  if (hooks.dlights !== undefined) r_scene.dlights = hooks.dlights;
  if (hooks.entities !== undefined) r_scene.entities = hooks.entities;
  if (hooks.lightstyle !== undefined) r_scene.lightstyle = hooks.lightstyle;
  if (hooks.static_entities !== undefined) {
    r_scene.static_entities = hooks.static_entities;
  }
  if (hooks.temp_entities !== undefined) {
    r_scene.temp_entities = hooks.temp_entities;
  }
  if (hooks.visedicts !== undefined) r_scene.visedicts = hooks.visedicts;
  if (hooks.getNumVisEdicts !== undefined) {
    r_scene.getNumVisEdicts = hooks.getNumVisEdicts;
  }
  if (hooks.setNumVisEdicts !== undefined) {
    r_scene.setNumVisEdicts = hooks.setNumVisEdicts;
  }
  if (hooks.isDedicated !== undefined) r_scene.isDedicated = hooks.isDedicated;
  if (hooks.isConnectedAndSignedOn !== undefined) {
    r_scene.isConnectedAndSignedOn = hooks.isConnectedAndSignedOn;
  }
  if (hooks.getRealtime !== undefined) r_scene.getRealtime = hooks.getRealtime;
}

/** Sets view/chase hooks on the shared render scene (G5). */
export function R_SetViewHooks(hooks: ViewHooks): void {
  if (hooks.chase_active !== undefined) {
    r_scene.chase_active = hooks.chase_active;
  }
  if (hooks.v_gamma !== undefined) r_scene.v_gamma = hooks.v_gamma;
  if (hooks.v_contrast !== undefined) r_scene.v_contrast = hooks.v_contrast;
  if (hooks.V_CalcBlend !== undefined) r_scene.V_CalcBlend = hooks.V_CalcBlend;
  if (hooks.V_SetContentsColor !== undefined) {
    r_scene.V_SetContentsColor = hooks.V_SetContentsColor;
  }
}

/** Sets local-server hooks used by r_showbboxes (gl_rdebug.js). */
export function R_SetDebugServerHooks(hooks: DebugServerHooks): void {
  if (hooks.getSv !== undefined) r_scene.getSv = hooks.getSv;
  if (hooks.getSvPlayer !== undefined) r_scene.getSvPlayer = hooks.getSvPlayer;
  if (hooks.SV_FatPVS !== undefined) r_scene.SV_FatPVS = hooks.SV_FatPVS;
}

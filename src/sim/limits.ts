// Origin: WinQuake/quakedef.h; WinQuake/server.h; WinQuake/sv_move.c; WinQuake/sv_phys.c; QuakeSpasm Quake/quakedef.h; QuakeSpasm Quake/protocol.h; Ironwail Quake/quakedef.h; Ironwail Quake/protocol.h; Quakespasm-Spiked Quake/server.h
// Core engine limits and entity encoding. Imports nothing from the renderer or game layer so both
// core and dedicated servers can import it without pulling in Three.js or gl_*.

import {
  BROWSER_HOST_MAX_PLAYERS,
  ROOM_MAX_PLAYERS,
} from "../platform/player_limits.ts";
import { CONTENTS_CLIP, CONTENTS_SOLID } from "./model/bspfile.ts";

export const VERSION = 1.09;
/** server.h: the parms a player carries to the next level */
export const NUM_SPAWN_PARMS = 16;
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
 * A portal: traces that reach it pass through the hole it cuts in the world
 * (sim/portal.ts), and its own box or brushes are clipped as a point. Linked
 * apart from the area nodes and clipped after every other entity.
 * @see FTEQW engine/common/pr_common.h SOLID_PORTAL
 */
export const SOLID_PORTAL = 21;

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
/** Light styles in a savegame's fixed lines, and the ones demos and protocol 999 hold */
export const MAX_LIGHTSTYLES = 64;
/** Light styles the server holds and sends: svc_lightstyle's byte, as in the client's MAX_CL_LIGHTSTYLES */
export const MAX_SV_LIGHTSTYLES = 256;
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
 * Players a dedicated room hosts (id's limit is 16).
 * @see WinQuake/quakedef.h MAX_SCOREBOARD
 */
export const MAX_SERVER_CLIENTS = ROOM_MAX_PLAYERS;
/** Players a room hosted in a browser holds: see BROWSER_HOST_MAX_PLAYERS */
export const MAX_BROWSER_HOST_CLIENTS = BROWSER_HOST_MAX_PLAYERS;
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

// Entity tints (`.colormod`), as PE_COLORMOD carries them

/** A colormod byte of 1.0, as Quakespasm-Spiked's netstate.colormod has it */
export const COLORMOD_ONE = 32;

/**
 * An entity's `.colormod` vector as the packed tint EntityState.colormod
 * holds: red, green and blue bytes (value * 32, truncated as Quakespasm-Spiked's
 * sv_main.c does, to 255 at most), red lowest. 0 is untinted: a zero vector,
 * which Quakespasm-Spiked also reads as no tint, and a vector of 1 1 1. A tint
 * whose bytes all truncate to 0 is black, not untinted, so it packs as a red
 * byte of 1 (nearly black), as 0 is taken.
 */
export function colormodEncode(r: number, g: number, b: number): number {
  if (r === 0 && g === 0 && b === 0) return 0;
  const rb = colormodByte(r);
  const gb = colormodByte(g);
  const bb = colormodByte(b);
  if (rb === COLORMOD_ONE && gb === COLORMOD_ONE && bb === COLORMOD_ONE) {
    return 0;
  }
  return (rb | (gb << 8) | (bb << 16)) || 1;
}

/** The packed tint of three bytes as a Quakespasm-Spiked netstate holds them */
export function colormodFromBytes(r: number, g: number, b: number): number {
  if (r === COLORMOD_ONE && g === COLORMOD_ONE && b === COLORMOD_ONE) return 0;
  return ((r & 0xFF) | ((g & 0xFF) << 8) | ((b & 0xFF) << 16)) || 1;
}

function colormodByte(v: number): number {
  const n = Math.trunc(v * COLORMOD_ONE);
  return n >= 255 ? 255 : n > 0 ? n : 0; // NaN is 0
}

/** The tint's channel `k` (0 red, 1 green, 2 blue) as a multiplier, 1 for none */
export function colormodChannel(packed: number, k: number): number {
  return packed === 0 ? 1 : ((packed >> (8 * k)) & 0xFF) / COLORMOD_ONE;
}

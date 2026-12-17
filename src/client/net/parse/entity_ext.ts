// Origin: Icaro; QuakeSpasm Quake/cl_parse.c
// PROTOCOL_ICARO's entity extensions: scale, think intervals, effects and
// pusher stops.

import { clAddEntityEffects, clResetEntEffects } from "../../slots.ts";
import { ENTSCALE_DEFAULT, MAX_EDICTS } from "../../../sim/limits.ts";
import { Entity } from "../../../sim/entity_types.ts";
import { msgReadByte, msgReadShort } from "../../../net/msg_read.ts";
import {
  ICAP_OPT_PUSHSTOP,
  PE_ENT_MASK,
  PROTOCOL_ICARO,
  PUSHSTOP_UNCAPPED,
} from "../../../net/protocol/protocol_defs.ts";
import { clIcaro } from "./state.ts";
import { cl } from "../../session.ts";
import { rAddEfrags, rRemoveEfrags } from "../../../render/frontend/efrags.ts";

// Entity scale under PROTOCOL_ICARO (ICARO_EXT_ENTSCALE in protocol.ts): the
// ENTSCALE_* byte of each entity number for the latest datagram. Entities
// not in clEntscaleNums have ENTSCALE_DEFAULT; the list lets a reset touch
// only the entries a datagram set. clRelinkEntities copies them to
// clEntities (connection.ts).
const clEntscale = new Uint8Array(MAX_EDICTS).fill(ENTSCALE_DEFAULT);
const clEntscaleNums = new Uint16Array(MAX_EDICTS);
let clEntscaleCount = 0;
export let clEntscaleFresh = false; // set by ICARO_EXT_ENTSCALE until the packet entities
// The static entity ICARO_EXT_STATICSCALE applies to: the last one parsed
export let clStaticScalable: Entity | null = null;

export function clSetEntscaleFresh(fresh: boolean): void {
  clEntscaleFresh = fresh;
}

export function clSetStaticScalable(ent: Entity | null): void {
  clStaticScalable = ent;
}

/** The ENTSCALE_* byte for an entity number under PROTOCOL_ICARO */
export function clEntityScale(num: number): number {
  return num < MAX_EDICTS ? clEntscale[num] : ENTSCALE_DEFAULT;
}

export function clResetEntScale() {
  for (let i = 0; i < clEntscaleCount; i++) {
    clEntscale[clEntscaleNums[i]] = ENTSCALE_DEFAULT;
  }
  clEntscaleCount = 0;
}

/** ICARO_EXT_ENTSCALE: [short entnum] [byte scale] pairs, the whole state */
export function clParseEntScale(length: number) {
  clResetEntScale();
  const count = (length / 3) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const scale = msgReadByte();
    if (num >= MAX_EDICTS) {
      continue;
    }
    if (clEntscale[num] === ENTSCALE_DEFAULT) {
      clEntscaleNums[clEntscaleCount++] = num;
    }
    clEntscale[num] = scale;
  }
  clEntscaleFresh = true;
}

// Think intervals under PROTOCOL_ICARO (ICARO_EXT_LERPFINISH in
// protocol.ts): U_LERPFINISH's byte per entity number for the latest datagram,
// 0 for none, and that datagram's time. clRelinkEntities sets lerpfinish and
// LERP_FINISH from them (connection.ts).
const clLerpfinish = new Uint8Array(MAX_EDICTS);
const clLerpfinishNums = new Uint16Array(MAX_EDICTS);
let clLerpfinishCount = 0;
let clLerpfinishMsgtime = 0;
export let clLerpfinishFresh = false; // set by the message until the packet entities

export function clSetLerpfinishFresh(fresh: boolean): void {
  clLerpfinishFresh = fresh;
}

/**
 * The lerpfinish time of an entity number under PROTOCOL_ICARO, as QuakeSpasm
 * cl_parse.c CL_ParseUpdate computes it from U_LERPFINISH, or 0 for none
 */
export function clEntityLerpFinish(num: number): number {
  if (num >= MAX_EDICTS || clLerpfinish[num] === 0) {
    return 0;
  }
  return clLerpfinishMsgtime + clLerpfinish[num] / 255;
}

/** The ICARO_EXT_LERPFINISH byte of an entity number (0 for none) */
export function clEntityLerpFinishByte(num: number): number {
  return num < MAX_EDICTS ? clLerpfinish[num] : 0;
}

export function clResetLerpFinish() {
  for (let i = 0; i < clLerpfinishCount; i++) {
    clLerpfinish[clLerpfinishNums[i]] = 0;
  }
  clLerpfinishCount = 0;
}

/** ICARO_EXT_LERPFINISH: [short entnum] [byte time] pairs, the whole state */
export function clParseLerpFinish(length: number) {
  clResetLerpFinish();
  clLerpfinishMsgtime = cl.mtime[0]; // svc_time comes first
  const count = (length / 3) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const time = msgReadByte();
    if (num >= MAX_EDICTS) {
      continue;
    }
    if (clLerpfinish[num] === 0) {
      clLerpfinishNums[clLerpfinishCount++] = num;
    }
    clLerpfinish[num] = time;
  }
  clLerpfinishFresh = true;
}

// Particle effects under PROTOCOL_ICARO (ICARO_EXT_ENTEFFECTS): each entity
// number's trail and emit effect for the latest datagram, kept as entity scale
// is. clLinkPacketEntities draws them (connection.ts).
export let clEffectsFresh = false; // set by the message until the packet entities
export let clStaticEmitter: Entity | null = null;

export function clSetEffectsFresh(fresh: boolean): void {
  clEffectsFresh = fresh;
}

export function clSetStaticEmitter(ent: Entity | null): void {
  clStaticEmitter = ent;
}

/** ICARO_EXT_ENTEFFECTS: [short entnum] [short trail] [short emit], all */
export function clParseEntEffects(length: number) {
  clResetEntEffects();
  const count = (length / 6) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const trail = msgReadShort() & 0x3fff;
    const emit = msgReadShort() & 0x3fff;
    if (num >= MAX_EDICTS) {
      continue;
    }
    clAddEntityEffects(num, trail, emit);
  }
  clEffectsFresh = true;
}

/**
 * ICARO_EXT_STATICSCALE: the scale of the static entity just parsed
 * (QuakeSpasm's B_SCALE in svc_spawnstatic2). CL_ParseStatic linked it into
 * the world at the default scale, so it is linked again at its own size.
 */
export function clParseStaticScale() {
  const ent = clStaticScalable!; // clParseSvcIcaroExt checked it
  clStaticScalable = null;
  ent.baseline.scale = msgReadByte();
  ent.scale = ent.baseline.scale;
  rRemoveEfrags(ent);
  rAddEfrags(ent);
}

// Pusher stops under PROTOCOL_ICARO (ICARO_EXT_PUSHSTOP): for the latest
// datagram, the server time each moving pusher it lists stops moving at (its
// time plus the msec sent; Infinity for PUSHSTOP_UNCAPPED), 0 for none, and
// the datagram's time, at which a pusher it doesn't list is still. A pusher is
// one some datagram has listed since the hello (clPushKnown); another brush
// entity isn't told about. clFindMovers caps lift prediction with them
// (prediction.ts).
const clPushstop = new Float64Array(MAX_EDICTS);
const clPushKnown = new Uint8Array(MAX_EDICTS);
const clPushstopNums = new Uint16Array(MAX_EDICTS);
let clPushstopCount = 0;
let clPushstopMsgtime = -1; // -1: no datagram since the hello
export let clPushstopFresh = false; // set by the message until the packet entities

export function clSetPushstopFresh(fresh: boolean): void {
  clPushstopFresh = fresh;
}

/**
 * Forgets the stops, for a datagram at msgtime that listed none (-1: none,
 * at the hello, which forgets which entities are pushers too)
 */
export function clResetPushStop(msgtime: number) {
  for (let i = 0; i < clPushstopCount; i++) {
    clPushstop[clPushstopNums[i]] = 0;
  }
  clPushstopCount = 0;
  clPushstopMsgtime = msgtime;
  if (msgtime < 0) {
    clPushKnown.fill(0);
  }
}

/** ICARO_EXT_PUSHSTOP: [short entnum] [short msec] pairs, the whole state */
export function clParsePushStop(length: number) {
  const time = cl.mtime[0]; // svc_time comes first
  clResetPushStop(time);
  const count = (length / 4) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const msec = msgReadShort() & 0x7fff;
    if (num >= MAX_EDICTS || msec === 0) {
      continue;
    }
    if (clPushstop[num] === 0) {
      clPushstopNums[clPushstopCount++] = num;
    }
    clPushstop[num] = msec === PUSHSTOP_UNCAPPED ?
      Infinity :
      time + msec / 1000;
    clPushKnown[num] = 1;
  }
  clPushstopFresh = true;
}

/**
 * The server time a brush entity stops moving at, from the latest datagram:
 * that datagram's time for a pusher it didn't list, Infinity for one whose
 * think doesn't stop it. -1 when the server doesn't send ICARO_EXT_PUSHSTOP
 * (another protocol, or an older Icaro server or demo), no datagram has come
 * since the hello, or no datagram since has listed it (it isn't a pusher).
 */
export function clPusherStopTime(num: number): number {
  if (
    cl.protocol !== PROTOCOL_ICARO || clIcaro.optional.length === 0 ||
    (clIcaro.optional[0] & ICAP_OPT_PUSHSTOP) === 0 || clPushstopMsgtime < 0
  ) {
    return -1;
  }
  if (num >= MAX_EDICTS || clPushKnown[num] === 0) {
    return -1;
  }
  const stop = clPushstop[num];
  return stop > 0 ? stop : clPushstopMsgtime;
}

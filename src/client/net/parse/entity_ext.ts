// Origin: Icaro; QuakeSpasm Quake/cl_parse.c
// PROTOCOL_ICARO's entity extension fields: scale, think time, particle
// effects and pusher stops. They are fields of the packet entity delta
// (PE_SCALE and its neighbours, entities.ts) and of svc_playerinfo
// (clientdata.ts), kept per entity number for the latest datagram so that the
// rest of the client reads them as it did when they were lists of their own.

import { clResetEntEffects, clSetEntityEffects } from "../../slots.ts";
import {
  ENTSCALE_DEFAULT,
  MAX_EDICTS,
  MAX_SERVER_CLIENTS,
} from "../../../sim/limits.ts";
import {
  momentFromWire,
  PROTOCOL_ICARO,
  PUSHSTOP_NONE,
  PUSHSTOP_STILL,
  PUSHSTOP_UNCAPPED,
} from "../../../net/protocol/protocol_defs.ts";
import type { PacketEntities } from "../../../net/protocol/packet_entities.ts";
import { cl } from "../../session.ts";

// Entity scale under PROTOCOL_ICARO: the ENTSCALE_* byte of each entity number
// for the latest datagram (ENTSCALE_DEFAULT for one that isn't in it).
// clRelinkEntities copies it to clEntities (connection.ts).
const clEntscale = new Uint8Array(MAX_EDICTS).fill(ENTSCALE_DEFAULT);
// Players' `.colormod` (PF_COLORMOD) as colormodEncode packs it, by entity
// number 1 to maxclients; clRelinkEntities copies it. Packet entities keep
// theirs in the snapshot (EntityState.colormod).
const clPlayerColormod = new Int32Array(MAX_SERVER_CLIENTS + 1);
// Think times: the server time of each entity number's next think, as
// QuakeSpasm cl_parse.c CL_ParseUpdate makes lerpfinish of U_LERPFINISH, or 0
// for none. clRelinkEntities sets lerpfinish and LERP_FINISH from them
// (connection.ts).
const clLerpfinish = new Float64Array(MAX_EDICTS);
// Pusher stops, for the latest datagram: -1 for an entity the server doesn't
// call a pusher (extrapolate it), 0 for a pusher that isn't moving,
// Infinity for one whose think doesn't stop it, else the server time it stops
// moving at. clFindMovers caps lift prediction with them (prediction.ts).
const clPushstop = new Float64Array(MAX_EDICTS).fill(-1);
// The entities a packet entity snapshot gave values other than the defaults,
// so that the next one resets those and no more. Players (svc_playerinfo
// comes before the packet entities in a datagram) aren't in the list.
const clPublished = new Uint16Array(MAX_EDICTS);
let clPublishedCount = 0;
// The server time of the datagram those values are of
let clExtMsgtime = -1;

/** A player's packed `.colormod`, from the entity number 1 to maxclients */
export function clPlayerColormodOf(num: number): number {
  return num <= MAX_SERVER_CLIENTS ? clPlayerColormod[num] : 0;
}

/** The ENTSCALE_* byte for an entity number under PROTOCOL_ICARO */
export function clEntityScale(num: number): number {
  return num < MAX_EDICTS ? clEntscale[num] : ENTSCALE_DEFAULT;
}

/**
 * The lerpfinish time of an entity number under PROTOCOL_ICARO, as QuakeSpasm
 * cl_parse.c CL_ParseUpdate computes it from U_LERPFINISH, or 0 for none
 */
export function clEntityLerpFinish(num: number): number {
  return num < MAX_EDICTS ? clLerpfinish[num] : 0;
}

/**
 * The 999 demo form of the same time (QuakeSpasm's U_LERPFINISH byte): the
 * seconds from the latest message's time to the entity's lerpfinish, in
 * 1/255 s, 1 to 255; 0 for none. A think more than a second ahead is cut to
 * 255, which is all the byte holds.
 */
export function clEntityLerpFinishByte(num: number): number {
  const finish = clEntityLerpFinish(num);
  if (finish === 0) return 0;
  const byte = Math.round((finish - cl.mtime[0]) * 255);
  return byte < 1 ? 1 : byte > 255 ? 255 : byte;
}

/**
 * The server time a brush entity stops moving at, from the latest datagram:
 * that datagram's time for a pusher that isn't moving, Infinity for one whose
 * think doesn't stop it. -1 for an entity the server doesn't call a pusher
 * (a brush moved by setorigin, or a NOCLIP or FLY one, which prediction
 * extrapolates), another protocol, or a stream with no datagram yet.
 */
export function clPusherStopTime(num: number): number {
  if (cl.protocol !== PROTOCOL_ICARO || num >= MAX_EDICTS) {
    return -1;
  }
  const stop = clPushstop[num];
  return stop === 0 ? clExtMsgtime : stop;
}

/**
 * The server time a think moment names, as QuakeSpasm's lerpfinish is: after
 * the datagram's time, by at most a second, which is all its byte holds. A
 * moment at or before the time (the byte of U_LERPFINISH rounding to 0, which
 * the server avoided by sending 1) would make the lerp divide by nothing, so
 * it is put 1/255 s after.
 */
function clThinkTime(wire: number, mtime: number): number {
  const time = momentFromWire(wire, mtime);
  return time > mtime ? (time < mtime + 1 ? time : mtime + 1) : mtime + 1 / 255;
}

/**
 * The stop of a pusher as clPushstop holds it, from a PE_PUSHSTOP value
 * (PUSHSTOP_*, or a moment) and the datagram's time
 */
function clPushStopTime(wire: number, mtime: number): number {
  if (wire === PUSHSTOP_NONE) return -1;
  if (wire === PUSHSTOP_STILL) return 0;
  if (wire === PUSHSTOP_UNCAPPED) return Infinity;
  const stop = momentFromWire(wire, mtime);
  return stop > 0 ? stop : 0.001; // 0 would read as still
}

/**
 * Makes a snapshot's packet entity fields the latest datagram's, as
 * clParsePacketEntities has just built it (`mtime` is the datagram's server
 * time). An entity not in it, or whose values are the defaults, has the
 * defaults.
 */
export function clPublishEntityExt(
  packet: PacketEntities,
  mtime: number,
): void {
  for (let i = 0; i < clPublishedCount; i++) {
    const num = clPublished[i];
    clEntscale[num] = ENTSCALE_DEFAULT;
    clLerpfinish[num] = 0;
    clPushstop[num] = -1;
    clSetEntityEffects(num, 0, 0);
  }
  clPublishedCount = 0;
  clExtMsgtime = mtime;

  const count = packet.numEntities;
  const numbers = packet.number;
  const scale = packet.scale;
  const lerpFinish = packet.lerpFinish;
  const trail = packet.trailEffect;
  const emit = packet.emitEffect;
  const pushStop = packet.pushStop;
  for (let i = 0; i < count; i++) {
    if (
      scale[i] === ENTSCALE_DEFAULT && lerpFinish[i] === 0 && trail[i] === 0 &&
      emit[i] === 0 && pushStop[i] === PUSHSTOP_NONE
    ) {
      continue;
    }
    const num = numbers[i];
    if (num >= MAX_EDICTS) {
      continue;
    }
    clPublished[clPublishedCount++] = num;
    clEntscale[num] = scale[i];
    clLerpfinish[num] = lerpFinish[i] !== 0 ?
      clThinkTime(lerpFinish[i], mtime) :
      0;
    clPushstop[num] = clPushStopTime(pushStop[i], mtime);
    clSetEntityEffects(num, trail[i], emit[i]);
  }
}

/**
 * A player's fields from svc_playerinfo (PF_SCALE and its neighbours), each
 * of them the default when the message didn't carry it. `num` is the player's
 * entity number, 1 to maxclients.
 */
export function clSetPlayerExt(
  num: number,
  scale: number,
  lerpFinish: number,
  trail: number,
  emit: number,
  colormod: number,
): void {
  if (num >= MAX_EDICTS) {
    return;
  }
  if (num <= MAX_SERVER_CLIENTS) clPlayerColormod[num] = colormod;
  clEntscale[num] = scale;
  clLerpfinish[num] = lerpFinish !== 0 ?
    clThinkTime(lerpFinish, cl.mtime[0]) :
    0;
  clSetEntityEffects(num, trail, emit);
}

/** Forgets every entity's values: svc_serverinfo, and a new level */
export function clResetEntityExt(): void {
  clPlayerColormod.fill(0);
  clEntscale.fill(ENTSCALE_DEFAULT);
  clLerpfinish.fill(0);
  clPushstop.fill(-1);
  clPublishedCount = 0;
  clExtMsgtime = -1;
  clResetEntEffects();
}

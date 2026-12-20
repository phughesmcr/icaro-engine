// Origin: Icaro
// PE_PUSHSTOP: where a pusher stops, and whether its think left it moving on.

import { MAX_EDICTS } from "../sim/limits.ts";
import {
  momentToWire,
  PUSHSTOP_HORIZON_MS,
  PUSHSTOP_NONE,
  PUSHSTOP_STILL,
  PUSHSTOP_UNCAPPED,
} from "../net/protocol/protocol_defs.ts";
import { sv } from "./state.ts";
import { MOVETYPE_PUSH } from "../sim/edict_constants.ts";
import type { Edict } from "../vm/edict_mem.ts";

// Per edict: its last think left it moving as it was moving before, and the
// freetime of the edict that did, so a reused slot starts unmarked
const svPushThroughThink = new Uint8Array(MAX_EDICTS);
const svPushThroughFreetime = new Float64Array(MAX_EDICTS);

/**
 * Notes a pusher's think, which SV_Physics_Pusher runs where it stops moving
 * it (svPhysicsPusher). One that moved before it and moves after it (a
 * rerelease func_bob, a train that turns at a corner with no wait) keeps
 * moving through its thinks, so svPushStopWire sends it uncapped. One that
 * stops at its think (a lift, a door, id1's train at a corner), or starts
 * from still at one (id1's train_next), keeps the stop.
 */
export function svNotePusherThink(ent: Edict, movedBefore: boolean): void {
  const v = ent.v.velocity;
  const moves = v[0] !== 0 || v[1] !== 0 || v[2] !== 0;
  const num = ent.index;
  if (num < 0 || num >= MAX_EDICTS) {
    return;
  }
  svPushThroughThink[num] = movedBefore && moves ? 1 : 0;
  svPushThroughFreetime[num] = ent.freetime;
}

/**
 * Not in C: clears every pusher's mark, for a new level: a never-freed edict has
 * freetime 0 on every level, so the freetime alone doesn't tell its marks apart
 */
export function svResetPusherMarks(): void {
  svPushThroughThink.fill(0);
  svPushThroughFreetime.fill(0);
}

/** Whether ent's last think left it moving on (svNotePusherThink) */
export function svPusherMovesOn(ent: Edict): boolean {
  const num = ent.index;
  return num >= 0 && num < MAX_EDICTS && svPushThroughThink[num] !== 0 &&
    svPushThroughFreetime[num] === ent.freetime;
}

/**
 * Not in C: PE_PUSHSTOP's value for an entity, which tells prediction where a
 * lift or a door stops (protocol_defs.ts, PUSHSTOP_*). A MOVETYPE_PUSH entity
 * with a velocity and a think ahead (nextthink > ltime) is moving, and
 * SV_Physics_Pusher moves it until that think (movetime stops at
 * nextthink - ltime), before the progs can stop or turn it: the value is the
 * moment it stops, sv.time + nextthink - ltime. A pusher that has kept moving
 * through its last think, or has more than PUSHSTOP_HORIZON_MS left, is
 * PUSHSTOP_UNCAPPED. One that isn't moving now but has been seen to move since
 * it was spawned (ent.pushSeen) is PUSHSTOP_STILL; one never seen to
 * (hipnotic's func_movewall, moved by setorigin with no velocity) and any
 * other entity is PUSHSTOP_NONE, which the client extrapolates as it does
 * any mover. An edict number reused by another entity starts from
 * PUSHSTOP_NONE, as Edict.reset clears pushSeen.
 *
 * The moment must not change from one snapshot to the next while it is the
 * same one: sv.time - ltime isn't constant, as ltime is a float32 that gains
 * the frame time in steps, so it wanders by microseconds and would cross a
 * millisecond now and then. ent.pushMoment, the last moment sent in
 * milliseconds, is kept while the new one is within PUSHSTOP_JITTER_MS of it;
 * a pusher blocked or stopped for a frame (its ltime doesn't advance) slides
 * by more than that and is sent again.
 * @see WinQuake/sv_phys.c SV_Physics_Pusher
 */
export function svPushStopWire(ent: Edict): number {
  if (ent.v.movetype !== MOVETYPE_PUSH) {
    return PUSHSTOP_NONE;
  }
  const v = ent.v.velocity;
  const left = ent.v.nextthink - ent.v.ltime;
  if ((v[0] === 0 && v[1] === 0 && v[2] === 0) || !(left > 0)) {
    ent.pushMoment = 0;
    return ent.pushSeen ? PUSHSTOP_STILL : PUSHSTOP_NONE;
  }
  ent.pushSeen = true;
  if (svPusherMovesOn(ent) || left * 1000 >= PUSHSTOP_HORIZON_MS) {
    ent.pushMoment = 0;
    return PUSHSTOP_UNCAPPED;
  }
  const moment = Math.round((sv.time + left) * 1000);
  if (Math.abs(moment - ent.pushMoment) > PUSHSTOP_JITTER_MS) {
    ent.pushMoment = moment;
  }
  return momentToWire(ent.pushMoment / 1000);
}

/** svPushStopWire keeps a moment this many ms off the one it is sent as */
const PUSHSTOP_JITTER_MS = 2;

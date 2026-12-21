// Origin: WinQuake/sv_phys.c; Quakespasm-Spiked Quake/sv_phys.c; Ironwail Quake/sv_phys.c
// Brush entities that move and carry or block what they meet: SV_PushMove,
// SV_PushRotate and SV_Physics_Pusher.

import { conWarning } from "../console/print.ts";
import {
  angleVectors,
  dotProduct,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "../sim/mathlib.ts";
import {
  MAX_EDICTS,
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_NOT,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../sim/limits.ts";
import {
  type Edict,
  prEdictToProg,
  prNextEdict,
  prProgToEdict,
} from "../vm/edict_mem.ts";
import { prGetString } from "../vm/progs_strings.ts";
import { prGlobalStruct, qcvm } from "../vm/progs.ts";
import { pr_checkextension } from "../vm/progs_init.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { sv, svs } from "./state.ts";
import {
  FL_ONGROUND,
  MOVETYPE_FOLLOW,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_PUSH,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import { DIST_EPSILON } from "../sim/hull.ts";
import { svClipMoveToEntity } from "../sim/world_clip.ts";
import { svLinkEdict, svTestEntityPosition } from "../sim/world.ts";
import { Trace } from "../sim/trace.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { sv_gameplayfix_elevators } from "../sim/server_cvars.ts";
import { svNotePusherThink } from "./pusher_stop.ts";
import { svPushEntity } from "./phys_world.ts";

// The edicts a push moved, and where each came from, shared by svPushMove and
// svPushRotate (C's moved_edict and moved_from). moved_from grows on demand
// (movedFromSlot) rather than holding MAX_EDICTS (32000) vectors from the
// start. A push empties the list when it ends (clearPushMove).
const _movedEdict: (Edict | null)[] = new Array(MAX_EDICTS);
const _movedFrom: Float32Array[] = [];

// moved_from[ i ], allocated on first use
function movedFromSlot(i: number): Float32Array {
  while (_movedFrom.length <= i) {
    _movedFrom.push(new Float32Array(3));
  }
  return _movedFrom[i];
}

// Cached buffers for svPushMove (Golden Rule #4)
const _pushmoveMins = new Float32Array(3);
const _pushmoveMaxs = new Float32Array(3);
const _pushmoveMove = new Float32Array(3);
const _pushmovePushorig = new Float32Array(3);
// the edicts that another one stopped, and whether each rides the pusher
const _pushmoveWaiting: (Edict | null)[] = new Array(MAX_EDICTS);
const _pushmoveWaitingRides = new Uint8Array(MAX_EDICTS);
// by moved slot: 1 if the push cleared FL_ONGROUND of a rider it left behind
const _pushmoveGroundLost = new Uint8Array(MAX_EDICTS);

// Cached buffers for svPushRotate (Golden Rule #4)
const _pushrotateAmove = new Float32Array(3);
const _pushrotateA = new Float32Array(3);
const _pushrotatePushorig = new Float32Array(3);
const _pushrotateOrigin = new Float32Array(3);
const _pushrotateLinear = new Float32Array(3);
const _pushrotateEntorig = new Float32Array(3);
const _pushrotateMove = new Float32Array(3);
const _pushrotateOrg = new Float32Array(3);
const _pushrotateOrg2 = new Float32Array(3);
const _pushrotateForward = new Float32Array(3);
const _pushrotateRight = new Float32Array(3);
const _pushrotateUp = new Float32Array(3);

const _inpusherTrace = new Trace();

/**
 * Drops this module's scratch edicts for a new map. A push empties its moved
 * list when it ends, but a host error in QuakeC it calls skips that.
 */
export function svClearPushScratch(): void {
  _inpusherTrace.ent = null;
  _movedEdict.fill(null);
  _pushmoveWaiting.fill(null);
}

/**
 * Whether `check` is inside `pusher`. A contents volume blocks nothing, so its
 * own brushes are tested.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
 */
function insidePusher(pusher: Edict, check: Edict): boolean {
  if (pusher.v.skin < 0) {
    return svClipMoveToEntity(
      sv.world,
      pusher,
      check.v.origin,
      check.v.mins,
      check.v.maxs,
      check.v.origin,
      _inpusherTrace,
    ).startsolid;
  }
  return svTestEntityPosition(sv.world, check) !== null;
}

/**
 * Turns a brush entity by its avelocity, carrying what rides it or is in the
 * way: id's QUAKE2 code, which ignores velocity. Not in it: as
 * Quakespasm-Spiked and FTEQW, the pusher also travels by its velocity.
 * @see WinQuake/sv_phys.c SV_PushRotate
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMoveAngles
 */
export function svPushRotate(pusher: Edict, movetime: number): void {
  // Use cached buffers instead of allocating per-call
  const amove = _pushrotateAmove;
  const a = _pushrotateA;
  const pushorig = _pushrotatePushorig;
  const entorig = _pushrotateEntorig;
  const move = _pushrotateMove;
  const org = _pushrotateOrg;
  const org2 = _pushrotateOrg2;
  const forward = _pushrotateForward;
  const right = _pushrotateRight;
  const up = _pushrotateUp;
  const movedEdict = _movedEdict;
  const movedFrom = _movedFrom;

  // If no angular velocity, just advance time
  if (
    pusher.v.avelocity[0] === 0 && pusher.v.avelocity[1] === 0 &&
    pusher.v.avelocity[2] === 0
  ) {
    pusher.v.ltime += movetime;
    return;
  }

  // Calculate angular movement
  for (let i = 0; i < 3; i++) {
    amove[i] = pusher.v.avelocity[i] * movetime;
  }

  // Build rotation matrix (negate for proper coordinate transform)
  vectorSubtract(vec3Origin, amove, a);
  angleVectors(a, forward, right, up);

  vectorCopy(pusher.v.angles, pushorig);
  const origin = _pushrotateOrigin;
  const linear = _pushrotateLinear;
  vectorCopy(pusher.v.origin, origin);
  for (let i = 0; i < 3; i++) {
    linear[i] = pusher.v.velocity[i] * movetime;
  }

  // Move the pusher to its final position
  vectorAdd(pusher.v.origin, linear, pusher.v.origin);
  vectorAdd(pusher.v.angles, amove, pusher.v.angles);
  pusher.v.ltime += movetime;
  svLinkEdict(sv.world, pusher, false);

  // See if any solid entities are inside the final position
  let numMoved = 0;
  let check = prNextEdict(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = prNextEdict(check)) {
    if (check.free) {
      continue;
    }
    if (neverPushed(check)) {
      continue;
    }

    // If the entity is standing on the pusher, it will definitely be moved
    if (
      !(((check.v.flags | 0) & FL_ONGROUND) &&
        prProgToEdict(check.v.groundentity) === pusher)
    ) {
      if (
        check.v.absmin[0] >= pusher.v.absmax[0] ||
        check.v.absmin[1] >= pusher.v.absmax[1] ||
        check.v.absmin[2] >= pusher.v.absmax[2] ||
        check.v.absmax[0] <= pusher.v.absmin[0] ||
        check.v.absmax[1] <= pusher.v.absmin[1] ||
        check.v.absmax[2] <= pusher.v.absmin[2]
      ) {
        continue;
      }

      // See if the ent's bbox is inside the pusher's final position
      if (!insidePusher(pusher, check)) {
        continue;
      }
    }

    // Remove the onground flag for non-players
    if (check.v.movetype !== MOVETYPE_WALK) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    vectorCopy(check.v.origin, entorig);
    vectorCopy(check.v.origin, movedFromSlot(numMoved));
    movedEdict[numMoved] = check;
    numMoved++;

    // Calculate destination position by rotating around pusher origin, then
    // add the pusher's own travel
    vectorSubtract(check.v.origin, origin, org);
    org2[0] = dotProduct(org, forward);
    org2[1] = -dotProduct(org, right);
    org2[2] = dotProduct(org, up);
    vectorSubtract(org2, org, move);
    vectorAdd(move, linear, move);

    // Try moving the contacted entity. C forces the pusher back to
    // SOLID_BSP afterwards; restore its own solid instead, as in
    // SV_PushMove (Ironwail has no SV_PushRotate; same fix here).
    const solidBackup = pusher.v.solid;
    if (
      solidBackup === SOLID_BSP ||
      solidBackup === SOLID_BBOX ||
      solidBackup === SOLID_SLIDEBOX
    ) {
      pusher.v.solid = SOLID_NOT;
      svPushEntity(check, move);
      pusher.v.solid = solidBackup;
    }

    // a contents volume (water) cannot crush or block: the entity enters it
    if (pusher.v.skin < 0) {
      vectorAdd(check.v.angles, amove, check.v.angles);
      continue;
    }

    // If it is still inside the pusher, block
    const block = svTestEntityPosition(sv.world, check);
    if (block) {
      // Fail the move
      if (check.v.mins[0] === check.v.maxs[0]) {
        continue;
      }
      if (
        check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER ||
        check.v.solid === SOLID_BSPTRIGGER
      ) {
        // Corpse
        check.v.mins[0] = check.v.mins[1] = 0;
        vectorCopy(check.v.mins, check.v.maxs);
        continue;
      }

      vectorCopy(entorig, check.v.origin);
      svLinkEdict(sv.world, check, true);

      vectorCopy(pushorig, pusher.v.angles);
      vectorCopy(origin, pusher.v.origin);
      svLinkEdict(sv.world, pusher, false);
      pusher.v.ltime -= movetime;

      // If the pusher has a "blocked" function, call it
      if (pusher.v.blocked) {
        const globals = prGlobalStruct();
        globals.self = prEdictToProg(pusher);
        globals.other = prEdictToProg(check);
        prExecuteProgram(pusher.v.blocked);
      }

      // Move back any entities we already moved
      for (let i = 0; i < numMoved; i++) {
        vectorCopy(movedFrom[i], movedEdict[i]!.v.origin);
        vectorSubtract(
          movedEdict[i]!.v.angles,
          amove,
          movedEdict[i]!.v.angles,
        );
        svLinkEdict(sv.world, movedEdict[i]!, false);
      }
      clearPushMove(numMoved);
      return;
    } else {
      // Entity was successfully moved, add angular movement
      vectorAdd(check.v.angles, amove, check.v.angles);
    }
  }

  clearPushMove(numMoved);
}

/**
 * Moves a brush entity by its velocity, carrying what rides it or is in the
 * way, or leaves everything in place if something is stuck.
 *
 * Deviation: id's pushes each edict once, in slot order, so one that touches
 * the rider ahead of it, in a later slot, is stopped by them, ends up inside
 * a rising pusher, and holds it for good. Here it waits until the others have
 * been pushed, and the move fails only once nothing that waits can move.
 * @see WinQuake/sv_phys.c SV_PushMove
 */
export function svPushMove(pusher: Edict, movetime: number): void {
  // Use cached buffers to avoid per-call allocations (Golden Rule #4)
  const mins = _pushmoveMins;
  const maxs = _pushmoveMaxs;
  const move = _pushmoveMove;
  const pushorig = _pushmovePushorig;
  const waiting = _pushmoveWaiting;

  if (
    pusher.v.velocity[0] === 0 && pusher.v.velocity[1] === 0 &&
    pusher.v.velocity[2] === 0
  ) {
    pusher.v.ltime += movetime;
    return;
  }

  for (let i = 0; i < 3; i++) {
    move[i] = pusher.v.velocity[i] * movetime;
    mins[i] = pusher.v.absmin[i] + move[i];
    maxs[i] = pusher.v.absmax[i] + move[i];
  }

  vectorCopy(pusher.v.origin, pushorig);

  // move the pusher to it's final position
  vectorAdd(pusher.v.origin, move, pusher.v.origin);
  pusher.v.ltime += movetime;
  svLinkEdict(sv.world, pusher, false);

  // see if any solid entities are inside the final position
  let numMoved = 0;
  let numWaiting = 0;
  // numMoved when the first of those that wait was tried
  let movedBefore = 0;
  let check = prNextEdict(sv.edicts![0]);
  for (let e = 1; e < sv.numEdicts; e++, check = prNextEdict(check)) {
    if (check.free) {
      continue;
    }
    if (neverPushed(check)) {
      continue;
    }

    // if the entity is standing on the pusher, it will definately be moved
    const riding = ((check.v.flags | 0) & FL_ONGROUND) !== 0 &&
      prProgToEdict(check.v.groundentity) === pusher;
    if (!riding) {
      if (
        check.v.absmin[0] >= maxs[0] ||
        check.v.absmin[1] >= maxs[1] ||
        check.v.absmin[2] >= maxs[2] ||
        check.v.absmax[0] <= mins[0] ||
        check.v.absmax[1] <= mins[1] ||
        check.v.absmax[2] <= mins[2]
      ) {
        continue;
      }

      // see if the ent's bbox is inside the pusher's final position
      if (!insidePusher(pusher, check)) {
        continue;
      }
    }

    // remove the onground flag for non-players, except from a rider, which
    // keeps it while the push carries it (see pushKeepsGround and pushEdict)
    if (
      check.v.movetype !== MOVETYPE_WALK && !(riding && pushKeepsGround(check))
    ) {
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
    }

    const result = pushEdict(pusher, check, riding, numMoved);
    if (result === PUSH_STUCK) {
      failPushMove(pusher, check, movetime, numMoved);
      return;
    }
    if (result === PUSH_WAITS) {
      if (numWaiting === 0) {
        movedBefore = numMoved;
      }
      waiting[numWaiting] = check;
      _pushmoveWaitingRides[numWaiting] = riding ? 1 : 0;
      numWaiting++;
    } else {
      numMoved++;
    }
  }

  while (numWaiting > 0) {
    if (numMoved === movedBefore) {
      failPushMove(pusher, waiting[0]!, movetime, numMoved);
      return; // nothing has made way since
    }
    movedBefore = numMoved;
    const tries = numWaiting;
    numWaiting = 0;
    for (let i = 0; i < tries; i++) {
      const ent = waiting[i]!;
      if (ent.free) {
        continue; // removed by a touch function
      }
      const rides = _pushmoveWaitingRides[i];
      const result = pushEdict(pusher, ent, rides !== 0, numMoved);
      if (result === PUSH_STUCK) {
        failPushMove(pusher, ent, movetime, numMoved);
        return;
      }
      if (result === PUSH_WAITS) {
        waiting[numWaiting] = ent;
        _pushmoveWaitingRides[numWaiting] = rides;
        numWaiting++;
      } else {
        numMoved++;
      }
    }
  }

  clearPushMove(numMoved);
}

/**
 * Whether a rider that a pusher carries keeps FL_ONGROUND, so that a grenade
 * or an item on a lift doesn't fall and land again every frame. Not in id's,
 * which clears it for riders too: as Quakespasm-Spiked, unless
 * pr_checkextension is 0. Deviation: Quakespasm-Spiked keeps it whatever
 * becomes of the rider, so one that a wall stops while the pusher goes on
 * hangs in the air for good; here the flag goes if the push didn't carry it
 * the whole way.
 * @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
 */
function pushKeepsGround(check: Edict): boolean {
  return check.v.movetype !== MOVETYPE_WALK && pr_checkextension.value !== 0;
}

// What became of an edict that pushEdict pushed
const PUSH_MOVED = 0;
const PUSH_STUCK = 1;
/** Stopped by an edict that the pusher may yet push out of its way */
const PUSH_WAITS = 2;

/**
 * Pushes one edict by _pushmoveMove. Records it as moved edict number slot,
 * and puts it back where it was unless it moved.
 */
function pushEdict(
  pusher: Edict,
  check: Edict,
  riding: boolean,
  slot: number,
): number {
  const from = movedFromSlot(slot);
  vectorCopy(check.v.origin, from);
  _movedEdict[slot] = check;
  _pushmoveGroundLost[slot] = 0;

  // try moving the contacted entity
  // C forces the pusher back to SOLID_BSP afterwards, so a non-solid
  // pusher turns solid. Like Ironwail (quake-info-pool qfix
  // movetype_push), restore its own solid, and only a solid pusher
  // pushes.
  const solidBackup = pusher.v.solid;
  let block: Edict | null = null;
  let stopper: Edict | null = null;
  let carried = false;
  if (
    solidBackup === SOLID_BSP ||
    solidBackup === SOLID_BBOX ||
    solidBackup === SOLID_SLIDEBOX
  ) {
    pusher.v.solid = SOLID_NOT;
    const trace = svPushEntity(check, _pushmoveMove);
    stopper = trace.ent;
    carried = trace.fraction === 1;
    // if it is still inside the pusher, block. A contents volume (water) is
    // tested while not solid, so only something else can block it
    if (pusher.v.skin < 0) {
      block = svTestEntityPosition(sv.world, check);
      pusher.v.solid = solidBackup;
    } else {
      pusher.v.solid = solidBackup;
      block = svTestEntityPosition(sv.world, check);
    }
  } else {
    block = svTestEntityPosition(sv.world, check);
  }
  if (!block) {
    if (riding && !carried && pushKeepsGround(check)) {
      // left behind: it kept FL_ONGROUND for the push, and loses it now.
      // failPushMove gives it back if the push is undone
      check.v.flags = (check.v.flags | 0) & ~FL_ONGROUND;
      _pushmoveGroundLost[slot] = 1;
    }
    return PUSH_MOVED;
  }

  // fail the move
  if (check.v.mins[0] === check.v.maxs[0]) {
    return PUSH_MOVED;
  }
  if (
    check.v.solid === SOLID_NOT || check.v.solid === SOLID_TRIGGER ||
    check.v.solid === SOLID_BSPTRIGGER
  ) {
    // corpse
    check.v.mins[0] = check.v.mins[1] = 0;
    vectorCopy(check.v.mins, check.v.maxs);
    return PUSH_MOVED;
  }

  // try moving the entity up a bit if it's blocked by the pusher while
  // also standing on it
  // @see Ironwail Quake/sv_phys.c SV_PushMove
  // Deviation: no map_checks warning (neither the cvar nor its check exists)
  if (
    riding && block === pusher &&
    (sv_gameplayfix_elevators.value >= 2 ||
      (sv_gameplayfix_elevators.value !== 0 &&
        check.index <= svs.maxclients))
  ) {
    check.v.origin[2] += DIST_EPSILON;
    if (svTestEntityPosition(sv.world, check) === null) {
      return PUSH_MOVED;
    }
  }

  vectorCopy(from, check.v.origin);
  if (stopper !== null && !neverPushed(stopper)) {
    svLinkEdict(sv.world, check, false);
    return PUSH_WAITS;
  }
  return PUSH_STUCK;
}

/**
 * Puts the pusher, check, which is stuck, and the numMoved edicts that moved
 * back where they were, and calls the pusher's blocked function.
 */
function failPushMove(
  pusher: Edict,
  check: Edict,
  movetime: number,
  numMoved: number,
): void {
  const movedEdict = _movedEdict;
  const movedFrom = _movedFrom;
  // back at its origin already, but the blocked function may move it
  movedEdict[numMoved] = check;
  vectorCopy(check.v.origin, movedFromSlot(numMoved));
  svLinkEdict(sv.world, check, true);

  vectorCopy(_pushmovePushorig, pusher.v.origin);
  svLinkEdict(sv.world, pusher, false);
  pusher.v.ltime -= movetime;

  // if the pusher has a "blocked" function, call it
  // otherwise, just stay in place until the obstacle is gone
  if (pusher.v.blocked) {
    const globals = prGlobalStruct();
    globals.self = prEdictToProg(pusher);
    globals.other = prEdictToProg(check);
    prExecuteProgram(pusher.v.blocked);
  }

  // move back any entities we already moved
  for (let i = 0; i <= numMoved; i++) {
    vectorCopy(movedFrom[i], movedEdict[i]!.v.origin);
    if (i < numMoved && _pushmoveGroundLost[i] !== 0) {
      movedEdict[i]!.v.flags = (movedEdict[i]!.v.flags | 0) | FL_ONGROUND;
    }
    svLinkEdict(sv.world, movedEdict[i]!, false);
  }
  clearPushMove(numMoved + 1);
}

/**
 * Drops the edicts of the numMoved moved slots and of the waiting list. Not in
 * C, whose moved_edict is on the stack: a module array would keep the edicts,
 * and through them the map's word block, after the map ends.
 */
function clearPushMove(numMoved: number): void {
  for (let i = 0; i < numMoved; i++) {
    _movedEdict[i] = null;
  }
  for (let i = 0; _pushmoveWaiting[i] != null; i++) {
    _pushmoveWaiting[i] = null;
  }
}

/** Whether a pusher goes by ent whatever happens (svPushMove and svPushRotate) */
function neverPushed(ent: Edict): boolean {
  return ent.v.movetype === MOVETYPE_PUSH ||
    ent.v.movetype === MOVETYPE_NONE ||
    ent.v.movetype === MOVETYPE_FOLLOW ||
    ent.v.movetype === MOVETYPE_NOCLIP;
}

/** @see WinQuake/sv_phys.c SV_Physics_Pusher */
export function svPhysicsPusher(ent: Edict): void {
  const oldltime = ent.v.ltime;

  const thinktime = ent.v.nextthink;
  let movetime: number;
  if (thinktime < ent.v.ltime + hostTiming.hostFrametime) {
    movetime = thinktime - ent.v.ltime;
    if (movetime < 0) {
      movetime = 0;
    }
  } else {
    movetime = hostTiming.hostFrametime;
  }

  if (movetime) {
    // Deviation from id, whose rotation is #ifdef QUAKE2 (avelocity ignored):
    // as Quakespasm-Spiked, a pusher rotates only for a progs that has asked
    // checkextension for DP_SV_ROTATINGBMODEL. Otherwise its avelocity is
    // ignored, with one warning per progs, so the 2021 re-release's progs
    // (which never ask) don't rotate, as in Ironwail.
    // @see Quakespasm-Spiked Quake/sv_phys.c SV_PushMove
    let rotate = false;
    if (
      ent.v.avelocity[0] !== 0 || ent.v.avelocity[1] !== 0 ||
      ent.v.avelocity[2] !== 0
    ) {
      if (qcvm.rotatingBmodel === true) {
        rotate = true;
      } else if (qcvm.warnedRotatingBmodel === false) {
        conWarning(
          'MOVETYPE_PUSH("%s") has avelocity, but DP_SV_ROTATINGBMODEL is not enabled\n',
          prGetString(ent.v.classname),
        );
        qcvm.warnedRotatingBmodel = true;
      }
    }
    if (rotate) {
      svPushRotate(ent, movetime);
    } else {
      svPushMove(ent, movetime); // advances ent.v.ltime if not blocked
    }
  }

  if (thinktime > oldltime && thinktime <= ent.v.ltime) {
    ent.v.nextthink = 0;
    const vel = ent.v.velocity;
    const movedBefore = vel[0] !== 0 || vel[1] !== 0 || vel[2] !== 0;
    const globals = prGlobalStruct();
    globals.time = sv.time;
    globals.self = prEdictToProg(ent);
    globals.other = prEdictToProg(sv.edicts![0]);
    prExecuteProgram(ent.v.think);
    if (ent.free) {
      return;
    }
    // Icaro (no reference): for PE_PUSHSTOP, whether it moves on
    svNotePusherThink(ent, movedBefore);
  }
}

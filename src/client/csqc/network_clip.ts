// Origin: Quakespasm-Spiked Quake/world.c; DarkPlaces cl_collision.c; FTEQW engine/server/world.c
// CSQC's traces against what the server sent: its brush entities (doors,
// func_wall, lifts), its other solid entities and the other players. The
// program's own edicts are csqcWorld's (entities.ts); these have no edict
// on the client, so a trace that stops at one names the world, as in
// Quakespasm-Spiked, DarkPlaces and FTEQW, and `trace_networkentity` (DP's
// and FTE's global) its entity number.
//
// Which ones count, as Quakespasm-Spiked, whose cl.entities holds the
// players too. Each is where it is drawn, or at the snapshot's origin while
// it isn't drawn yet (QSS skips one not in the last message). A water,
// ladder or other contents volume (a negative skin) is moved through, as on
// the server (world_clip.ts).
// - a brush entity the server sends as PS_BSP;
// - one sent as PS_BOX (a monster, an exploding box), unless the move is
//   MOVE_NOMONSTERS. DarkPlaces clips none of these, FTEQW neither;
// - another player who is alive, unless the move is MOVE_NOMONSTERS, as in
//   DarkPlaces (FTEQW clips none). Deviation, as DarkPlaces: never the local
//   player, whom Quakespasm-Spiked clips too, so that a trace from the
//   player's own origin starts solid. Deviation, for the same reason: nor the
//   player viewed (cl.viewentity), whom a spectator traces from.
// The server decides solidity for each client (physents.ts physentSolid),
// so the local player's own missiles are never hit, as in prediction.
//
// Same as Quakespasm-Spiked: a box is clipped as the trace's box, never
// MOVE_MISSILE's, since the client isn't told which are monsters.
//
// Deviations from Quakespasm-Spiked:
// - the nearer hit is kept, and one the trace starts in only adds the
//   startsolid and allsolid flags, as FTEQW. QSS, and the server for its
//   boxes (svClipToTouch), take the one started in, which would let a trace
//   from inside a monster or a player pass through walls;
// - a brush entity's angles are not used, as the server's own clip does not
//   rotate brush models either;
// - entities outside the move's box are skipped (QSS culls none, FTEQW does);
// - DarkPlaces' and FTEQW's MOVE_WORLDONLY (3) is MOVE_NORMAL, as on the
//   server.

import { brushBlocks } from "../../sim/limits.ts";
import { PF_DEAD, PS_BOX, PS_BSP } from "../../net/protocol/protocol_defs.ts";
import {
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { mod_brush } from "../../sim/model/types.ts";
import type { Hull } from "../../sim/model/types_brush.ts";
import { playerMaxs, playerMins } from "../../sim/pmove/pmove_state.ts";
import { MOVE_NOMONSTERS, Trace } from "../../sim/trace.ts";
import { svHullForBox, svRecursiveHullCheck } from "../../sim/world_hull.ts";
import type { Edict } from "../../vm/edict_mem.ts";
import {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
  clGetValidSequence,
} from "../predict/prediction.ts";
import { cl, clEntities } from "../session.ts";

// scratch (Golden Rule #4): one trace runs no QuakeC, so nothing re-enters
const _origin = new Float32Array(3); // a snapshot entity's, out of its arrays
const _entMins = new Float32Array(3);
const _entMaxs = new Float32Array(3);
const _trace = new Trace();
const _boxMins = new Float32Array(3);
const _boxMaxs = new Float32Array(3);
const _offset = new Float32Array(3);
const _startL = new Float32Array(3);
const _endL = new Float32Array(3);
const _hullMins = new Float32Array(3);
const _hullMaxs = new Float32Array(3);

// the move's arguments, for the clips of one call
let _start: Vec3Read = _boxMins;
let _end: Vec3Read = _boxMins;
let _world: Edict | null = null;
// the entity number of the nearest server entity hit, 0 for none
let _hit = 0;

/**
 * Clips the move from start to end, of a box mins..maxs, against the server's
 * solid entities and the other players, into `trace`, which holds the move
 * already clipped against the world and the program's edicts. A trace that
 * one of them now ends names `world`. Returns the entity number of the one
 * that ends it, 0 if none does.
 * @see Quakespasm-Spiked Quake/world.c World_ClipToNetwork
 */
export function csqcClipToNetwork(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  world: Edict,
  trace: Trace,
): number {
  const seq = clGetValidSequence();
  if (seq === 0 || trace.allsolid) return 0;
  _start = start;
  _end = end;
  _world = world;
  _hit = 0;

  // the box of the whole move (world_clip.ts svMoveBounds)
  for (let i = 0; i < 3; i++) {
    const lo = start[i] < end[i] ? start[i] : end[i];
    const hi = start[i] < end[i] ? end[i] : start[i];
    _boxMins[i] = lo + mins[i] - 1;
    _boxMaxs[i] = hi + maxs[i] + 1;
  }
  // deliberate: not masked as QSS's SV_Move does (type & 3), to match Icaro's
  // server (world_clip.ts), which has none of traceline's extra flags
  const nomonsters = type === MOVE_NOMONSTERS;
  clipEntities(mins, maxs, nomonsters, trace);
  if (!nomonsters && !trace.allsolid) clipPlayers(mins, maxs, trace);
  // not kept past the call: they hold the program's fields and globals
  _world = null;
  _start = _end = _boxMins;
  return _hit;
}

// the server's solid entities of the last valid snapshot
function clipEntities(
  mins: Vec3Read,
  maxs: Vec3Read,
  nomonsters: boolean,
  trace: Trace,
): void {
  const eframe = clGetEntityFrame(clGetValidSequence());
  if (eframe.invalid) return;
  const pak = eframe.packetEntities;
  for (let i = 0; i < pak.numEntities; i++) {
    const solid = pak.solid[i];
    if ((solid & PS_BSP) === 0 && ((solid & PS_BOX) === 0 || nomonsters)) {
      continue;
    }
    // the skin arrives as its byte; a negative one is a contents volume
    const skin = pak.skin[i];
    if (!brushBlocks(skin >= 128 ? skin - 256 : skin)) continue;
    // only what the cull and the clip read, not the whole state (pak.load):
    // tracetoss comes here for each of its steps
    const number = pak.number[i];
    const ent = clEntities[number];
    // where it is drawn, once it is (connection.ts clLinkPacketEntities)
    let origin = ent.origin;
    if (ent.msgtime !== cl.mtime[0]) {
      readVec(pak.origin, i, _origin);
      origin = _origin;
    }
    if ((solid & PS_BSP) !== 0) {
      const model = cl.modelPrecache[pak.modelindex[i]];
      if (
        model === null || model === undefined || model.type !== mod_brush ||
        model.hulls === null
      ) continue;
      if (outside(origin, model.mins, model.maxs)) continue;

      // explicit hulls in the BSP model (world_hull.ts svHullForEntity)
      const size = maxs[0] - mins[0];
      const hull = size < 3 ?
        model.hulls[0] :
        size <= 32 ?
        model.hulls[1] :
        model.hulls[2];
      vectorSubtract(hull.clipMins, mins, _offset);
      vectorAdd(_offset, origin, _offset);
      if (clipHull(hull, trace)) _hit = number;
    } else {
      readVec(pak.mins, i, _entMins);
      readVec(pak.maxs, i, _entMaxs);
      if (clipBox(origin, _entMins, _entMaxs, mins, maxs, trace)) _hit = number;
    }
    if (trace.allsolid) return;
  }
}

// entity i's vector in one of packetEntities' arrays
function readVec(from: Float32Array, i: number, out: Float32Array): void {
  const at = 3 * i;
  out[0] = from[at];
  out[1] = from[at + 1];
  out[2] = from[at + 2];
}

// the other players who are alive, where they are drawn
function clipPlayers(mins: Vec3Read, maxs: Vec3Read, trace: Trace): void {
  const local = cl.playerentity - 1;
  const viewed = cl.viewentity - 1;
  const serverSequence = clGetServerSequence();
  for (let j = 0; j < cl.maxclients; j++) {
    if (j === local || j === viewed) continue;
    const player = clGetPredictedPlayer(j);
    if (
      player === null || player.serverSequence !== serverSequence ||
      player.modelindex <= 0 || (player.flags & PF_DEAD) !== 0
    ) continue;
    if (clipBox(player.origin, playerMins, playerMaxs, mins, maxs, trace)) {
      _hit = j + 1;
    }
    if (trace.allsolid) return;
  }
}

// whether a box at origin is clear of the move's box
function outside(origin: Vec3Read, mins: Vec3Read, maxs: Vec3Read): boolean {
  for (let i = 0; i < 3; i++) {
    if (
      _boxMins[i] > origin[i] + maxs[i] || _boxMaxs[i] < origin[i] + mins[i]
    ) return true;
  }
  return false;
}

// a box entity, entMins..entMaxs at origin (world_hull.ts svHullForEntity)
function clipBox(
  origin: Vec3Read,
  entMins: Vec3Read,
  entMaxs: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  trace: Trace,
): boolean {
  if (outside(origin, entMins, entMaxs)) return false;
  vectorSubtract(entMins, maxs, _hullMins);
  vectorSubtract(entMaxs, mins, _hullMaxs);
  vectorCopy(origin, _offset);
  return clipHull(svHullForBox(_hullMins, _hullMaxs), trace);
}

/**
 * The move through hull at _offset (world_clip.ts svClipMoveToEntity), kept
 * in trace if it is the nearer, or the trace has hit nothing and starts in
 * it. Returns whether it replaced the trace.
 * @see FTEQW engine/server/world.c World_ClipToNetwork
 */
function clipHull(hull: Hull, trace: Trace): boolean {
  const t = _trace;
  t.allsolid = true;
  t.startsolid = false;
  t.inopen = false;
  t.inwater = false;
  t.fraction = 1;
  vectorCopy(_end, t.endpos);
  t.plane.normal[0] = t.plane.normal[1] = t.plane.normal[2] = 0;
  t.plane.dist = 0;
  t.ent = null;

  vectorSubtract(_start, _offset, _startL);
  vectorSubtract(_end, _offset, _endL);
  svRecursiveHullCheck(hull, hull.firstclipnode, 0, 1, _startL, _endL, t);
  if (t.fraction !== 1) vectorAdd(t.endpos, _offset, t.endpos);

  const inside = t.allsolid || t.startsolid;
  const replaces = inside && trace.fraction === 1;
  if (t.fraction < trace.fraction || replaces) {
    const startsolid = trace.startsolid;
    trace.allsolid = t.allsolid;
    trace.startsolid = t.startsolid || startsolid;
    trace.inopen = t.inopen;
    trace.inwater = t.inwater;
    trace.fraction = t.fraction;
    vectorCopy(t.endpos, trace.endpos);
    vectorCopy(t.plane.normal, trace.plane.normal);
    trace.plane.dist = t.plane.dist;
    trace.ent = _world;
    return true;
  }
  if (inside) {
    trace.startsolid = true;
    if (t.allsolid) trace.allsolid = true;
  }
  return false;
}

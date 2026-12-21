// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: tracing a move, through portals, and NetQuake's trace

import {
  angleVectors,
  dotProduct,
  vec3Origin,
  type Vec3Read,
  vectorAdd,
  vectorAngles,
  vectorCopy,
  vectorMA,
  vectorScale,
  vectorSubtract,
} from "../mathlib.ts";
import { DIST_EPSILON } from "../hull.ts";
import { brushBlocks } from "../limits.ts";
import {
  cutPortalHoles,
  pmHullForBox,
  pmRecursiveHullCheck,
  portalHull,
  testPlayerPosition,
} from "./pmove_hull.ts";
import {
  PhysEnt,
  playerMaxs,
  playerMins,
  pmove,
  PmTrace,
} from "./pmove_state.ts";

const _pmMoveMins = new Float32Array(3);
const _pmMoveMaxs = new Float32Array(3);
const _pmMoveOffset = new Float32Array(3);
const _pmMoveStartL = new Float32Array(3);
const _pmMoveEndL = new Float32Array(3);

// Cached PmTrace buffers (must be after class definition)
const _pmMoveTotal = new PmTrace();
const _pmMoveTrace = new PmTrace();
const _pmNqTotal = new PmTrace();
const _pmNqTrace = new PmTrace();
const _pmPointStartL = new Float32Array(3);
const _pmPointEndL = new Float32Array(3);

/**
 * Trace player from start to end, returns trace result
 * @see QW/client/pmovetst.c PM_PlayerMove
 */
export function tracePlayerMove(start: Vec3Read, end: Vec3Read): PmTrace {
  const total = _pmMoveTotal;
  total.allsolid = false;
  total.startsolid = false;
  total.inopen = false;
  total.inwater = false;
  total.fraction = 1;
  total.ent = -1;
  total.plane.dist = 0;
  total.plane.normal[0] = 0;
  total.plane.normal[1] = 0;
  total.plane.normal[2] = 0;
  vectorCopy(end, total.endpos);

  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // get the clipping hull
    let hull;
    if (pe.isportal) {
      hull = portalHull(pe);
    } else if (pe.model !== null) {
      hull = pe.model.hulls[1];
    } else {
      vectorSubtract(pe.mins, playerMaxs, _pmMoveMins);
      vectorSubtract(pe.maxs, playerMins, _pmMoveMaxs);
      hull = pmHullForBox(_pmMoveMins, _pmMoveMaxs);
    }

    const offset = _pmMoveOffset;
    vectorCopy(pe.origin, offset);

    const startL = _pmMoveStartL;
    const endL = _pmMoveEndL;
    vectorSubtract(start, offset, startL);
    vectorSubtract(end, offset, endL);

    // fill in a default trace
    const trace = _pmMoveTrace;
    trace.allsolid = true;
    trace.startsolid = false;
    trace.inopen = false;
    trace.inwater = false;
    trace.fraction = 1;
    trace.ent = -1;
    trace.plane.dist = 0;
    trace.plane.normal[0] = 0;
    trace.plane.normal[1] = 0;
    trace.plane.normal[2] = 0;
    vectorCopy(end, trace.endpos);

    // trace a line through the apropriate clipping hull
    pmRecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      startL,
      endL,
      trace,
    );

    // don't let the world stop the player inside a portal's hole
    let hit = i;
    if (i === 0 && pmove.work.firstPortal < pmove.numphysent) {
      const portal = cutPortalHoles(
        playerMins,
        playerMaxs,
        startL,
        endL,
        trace,
        DIST_EPSILON,
      );
      if (portal !== -1) hit = portal;
    }

    if (trace.allsolid) {
      trace.startsolid = true;
    }
    if (pe.isportal) {
      // portals never block a trace that starts in them, which would loop
      trace.startsolid = false;
      trace.allsolid = false;
    }
    if (trace.startsolid) {
      trace.fraction = 0;
    }

    // did we clip the move?
    if (trace.fraction < total.fraction) {
      // fix trace up by the offset
      vectorAdd(trace.endpos, offset, trace.endpos);
      total.allsolid = trace.allsolid;
      total.startsolid = trace.startsolid;
      total.inopen = trace.inopen;
      total.inwater = trace.inwater;
      total.fraction = trace.fraction;
      vectorCopy(trace.endpos, total.endpos);
      vectorCopy(trace.plane.normal, total.plane.normal);
      total.plane.dist = trace.plane.dist;
      total.ent = hit;
    }
  }

  return total;
}

/**
 * tracePlayerMove for a test that moves nothing: the ground, an edge, room
 * ahead. A portal it reaches is not hit: the player goes on into it (a
 * player within a unit of a floor portal's plane isn't on the ground).
 *
 * Deviation: FTE's categorize trace is PM_PlayerTracePortals, which can turn
 * the velocity and view of a player who doesn't move; here only a move that
 * goes into the portal crosses it.
 * @see FTEQW engine/common/pmove.c PM_CategorizePosition
 */
export function tracePlayerProbe(start: Vec3Read, end: Vec3Read): PmTrace {
  const trace = tracePlayerMove(start, end);
  if (trace.ent < 0 || !pmove.physents[trace.ent].isportal) return trace;
  trace.allsolid = false;
  trace.startsolid = false;
  trace.fraction = 1;
  trace.ent = -1;
  vectorCopy(end, trace.endpos);
  trace.plane.normal.fill(0);
  trace.plane.dist = 0;
  return trace;
}

/** C's struct assignment ( a = b ) for pmtrace_t */
function pmTraceCopy(src: PmTrace, dst: PmTrace): void {
  dst.allsolid = src.allsolid;
  dst.startsolid = src.startsolid;
  dst.inopen = src.inopen;
  dst.inwater = src.inwater;
  dst.fraction = src.fraction;
  vectorCopy(src.endpos, dst.endpos);
  vectorCopy(src.plane.normal, dst.plane.normal);
  dst.plane.dist = src.plane.dist;
  dst.ent = src.ent;
}

const _pmPortalFirst = new PmTrace();
const _pmPortalFrom = new Float32Array(3);
const _pmPortalRest = new Float32Array(3);
const _pmPortalOrg = new Float32Array(3);
const _pmPortalVel = new Float32Array(3);
const _pmPortalMove = new Float32Array(3);
const _pmPortalUp = new Float32Array(3);
const _pmPortalF = new Float32Array(3);
const _pmPortalR = new Float32Array(3);
const _pmPortalU = new Float32Array(3);
const _pmPortalAng = new Float32Array(3);
const _pmPortalExitF = new Float32Array(3);
const _pmPortalExitR = new Float32Array(3);
const _pmPortalExitU = new Float32Array(3);
/** pmove's gravity direction, which Quake's never changes: FTE's default */
const PORTAL_GRAVITY = new Float32Array([0, 0, -1]);

/**
 * The fraction of the move the last tracePlayerPortals went before it went
 * through a portal, or -1 if it didn't
 */
export let tookPortal = -1;
/** Crossings in the bound move: a step's caller tests it for a change */
export let crossings = 0;

/** Rounds each axis to the 1/8 unit, as FTE does a portal's exit */
function roundEighth(v: Float32Array): void {
  for (let i = 0; i < 3; i++) v[i] = Math.floor(v[i] * 8 + 0.5) / 8;
}

/**
 * Moves an exit origin into the hole of the portal it came out on, so the
 * box fits: inside each edge by 24 units, as the hole is cut (portal.ts).
 * That portal is the nearest whose plane is within a unit and whose centre
 * is within half its size and the entry's of the point, across (two portals
 * on one floor share a plane); entry itself only if no other is.
 *
 * Not in FTE, whose pmove holes are all 128 square: with each hole its own
 * size, a player who enters one near its edge would not fit the other at the
 * same place, and FTE refuses the crossing.
 */
function moveIntoExitHole(o: Float32Array, entry: PhysEnt): void {
  let best = -1;
  let bestDist = Infinity;
  let self = -1;
  for (let j = pmove.work.firstPortal; j < pmove.numphysent; j++) {
    const pe = pmove.physents[j];
    angleVectors(pe.angles, _pmPortalExitF, _pmPortalExitR, _pmPortalExitU);
    const dx = o[0] - pe.origin[0];
    const dy = o[1] - pe.origin[1];
    const dz = o[2] - pe.origin[2];
    const plane = dx * _pmPortalExitF[0] + dy * _pmPortalExitF[1] +
      dz * _pmPortalExitF[2];
    if (Math.abs(plane) > 1) continue;
    // a point a hole could have sent here: not across the map
    const reach = (pe.size + entry.size) / 2;
    const right = dx * _pmPortalExitR[0] + dy * _pmPortalExitR[1] +
      dz * _pmPortalExitR[2];
    const up = dx * _pmPortalExitU[0] + dy * _pmPortalExitU[1] +
      dz * _pmPortalExitU[2];
    if (!(Math.abs(right) <= reach && Math.abs(up) <= reach)) continue;
    if (pe === entry) {
      self = j;
      continue;
    }
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestDist) {
      best = j;
      bestDist = d;
    }
  }
  if (best === -1) best = self;
  if (best === -1) return;
  const pe = pmove.physents[best];
  // a margin over the 1/8 unit the exit is rounded to
  const limit = pe.size / 2 - 24 - 0.25;
  if (!(limit > 0)) return; // no box fits
  angleVectors(pe.angles, _pmPortalExitF, _pmPortalExitR, _pmPortalExitU);
  for (let axis = 0; axis < 2; axis++) {
    const dir = axis === 0 ? _pmPortalExitR : _pmPortalExitU;
    const off = (o[0] - pe.origin[0]) * dir[0] +
      (o[1] - pe.origin[1]) * dir[1] + (o[2] - pe.origin[2]) * dir[2];
    const by = off > limit ? limit - off : off < -limit ? -limit - off : 0;
    if (by !== 0) vectorMA(o, by, dir, o);
  }
}

/**
 * Moves org through the portal of physent pe with the rest of the move: org,
 * move and pmove's velocity and angles go into _pmPortalOrg, _pmPortalMove,
 * _pmPortalVel and _pmPortalAng. False if the portal has no transform or the
 * player doesn't fit on the far side.
 * @see FTEQW engine/common/pmove.c PM_PortalTransform
 */
function portalTransit(pe: PhysEnt, org: Vec3Read, move: Vec3Read): boolean {
  const transform = pmove.portalTransform;
  if (transform === null) return false;
  const o = _pmPortalOrg;
  vectorCopy(org, o);
  vectorCopy(pmove.velocity, _pmPortalVel);
  vectorCopy(move, _pmPortalMove);
  vectorCopy(PORTAL_GRAVITY, _pmPortalUp);
  if (
    !transform(
      pe.info,
      o,
      pmove.angles,
      _pmPortalVel,
      _pmPortalMove,
      _pmPortalUp,
    )
  ) {
    return false;
  }
  // a callback's NaN or infinity would put the player nowhere
  for (let i = 0; i < 3; i++) {
    if (
      !Number.isFinite(o[i]) || !Number.isFinite(_pmPortalVel[i]) ||
      !Number.isFinite(_pmPortalMove[i])
    ) {
      return false;
    }
  }
  moveIntoExitHole(o, pe);
  roundEighth(o);
  // the far side may be blocked: back out
  if (!testPlayerPosition(o, true)) return false;

  // floor to wall: keep enough speed to leave the portal. FTE divides by a
  // zero speed too.
  if (dotProduct(_pmPortalUp, PORTAL_GRAVITY) < 0.7) {
    const f = dotProduct(_pmPortalVel, _pmPortalVel);
    if (f < 200 * 200 && f > 0) {
      vectorScale(_pmPortalVel, 200 / Math.sqrt(f), _pmPortalVel);
    }
  }

  // the view too, from where the player comes out
  angleVectors(pmove.angles, _pmPortalF, _pmPortalR, _pmPortalU);
  vectorCopy(o, _pmPortalFrom);
  if (
    !transform(
      pe.info,
      _pmPortalFrom,
      pmove.angles,
      _pmPortalF,
      _pmPortalR,
      _pmPortalU,
    )
  ) {
    return false;
  }
  vectorAngles(_pmPortalF, _pmPortalU, _pmPortalAng);
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(_pmPortalAng[i])) return false;
  }
  return true;
}

/**
 * tracePlayerMove for a move the player makes: if it reaches a portal, the
 * rest of the move goes on from the far side, and velocity and the view are
 * turned. Sets tookPortal; pmove.crossedPortal and crossings count the
 * crossing.
 *
 * Deviation: FTE takes a crossing at a fraction of 0 as none, and goes on
 * with the clip planes it had.
 * @see FTEQW engine/common/pmove.c PM_PlayerTracePortals
 */
export function tracePlayerPortals(start: Vec3Read, end: Vec3Read): PmTrace {
  tookPortal = -1;
  const trace = tracePlayerMove(start, end);
  if (trace.ent < 0 || !pmove.physents[trace.ent].isportal) return trace;

  // the transform runs QuakeC, and the exit trace reuses tracePlayerMove's
  const first = _pmPortalFirst;
  pmTraceCopy(trace, first);
  vectorSubtract(end, first.endpos, _pmPortalRest);
  if (!portalTransit(pmove.physents[first.ent], first.endpos, _pmPortalRest)) {
    return first;
  }

  // follow the portal: start again from the far side
  vectorCopy(_pmPortalOrg, _pmPortalFrom);
  vectorAdd(_pmPortalFrom, _pmPortalMove, _pmPortalMove);
  const exit = tracePlayerMove(_pmPortalFrom, _pmPortalMove);
  // Not in FTE, and defensive: the exit point fits, so the trace from it
  // starts in solid only on a plane's edge; a crossing that can't move the
  // player isn't one
  if (exit.startsolid) return first;
  roundEighth(exit.endpos);
  if (!testPlayerPosition(exit.endpos)) return first;
  tookPortal = first.fraction;
  crossings++;
  pmove.crossedPortal = true;
  vectorCopy(_pmPortalAng, pmove.angles);
  vectorCopy(_pmPortalVel, pmove.velocity);
  return exit;
}

/**
 * SV_Move (WinQuake world.c) for the predicted player, over the physents:
 * physents[0] is the world, which svMoveInto clips first, then
 * svClipToLinks's merge. With nomonsters it is MOVE_NOMONSTERS with a point
 * (hull 0 of the BSP physents: the edge-friction probe in svUserFriction,
 * and QuakeC traceline ( ..., TRUE, ... )); otherwise MOVE_NORMAL with the
 * player's box (hull 1, and a box hull for every other physent).
 *
 * Unlike pmPlayerMove, a trace that starts in solid keeps NetQuake's
 * result: svClipMoveToEntity doesn't zero its fraction, so a move out of
 * solid goes through and a probe from inside a brush that never leaves it
 * reports fraction 1; and the merge takes any trace that starts in solid.
 *
 * Portals are svMoveInto's: their holes, the trace's own box square, are cut
 * out of the world's trace before any other physent, and they are clipped
 * last (as they come), whatever nomonsters says. Nothing moves through
 * them: the server moves objects through no portal yet (docs/wiki/server.md).
 */
export function nqTraceMove(
  start: Vec3Read,
  end: Vec3Read,
  nomonsters: boolean,
): PmTrace {
  const total = _pmNqTotal;
  total.allsolid = false;
  total.startsolid = false;
  total.inopen = false;
  total.inwater = false;
  total.fraction = 1;
  total.ent = -1;
  total.plane.dist = 0;
  total.plane.normal.fill(0);
  vectorCopy(end, total.endpos);

  let first = true;
  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // svHullForEntity
    let hull;
    if (pe.isportal) {
      hull = portalHull(pe);
    } else if (pe.model !== null) {
      hull = pe.model.hulls[nomonsters ? 0 : 1];
      if (hull === undefined) {
        continue;
      }
    } else {
      if (nomonsters) {
        continue; // MOVE_NOMONSTERS clips only SOLID_BSP
      }
      vectorSubtract(pe.mins, playerMaxs, _pmMoveMins);
      vectorSubtract(pe.maxs, playerMins, _pmMoveMaxs);
      hull = pmHullForBox(_pmMoveMins, _pmMoveMaxs);
    }

    // svClipToLinks: might intersect, so do an exact clip
    if (first === false && total.allsolid) {
      return total;
    }

    // svClipMoveToEntity
    const trace = first ? total : _pmNqTrace;
    trace.allsolid = true;
    trace.startsolid = false;
    trace.inopen = false;
    trace.inwater = false;
    trace.fraction = 1;
    trace.ent = -1;
    trace.plane.dist = 0;
    trace.plane.normal.fill(0);
    vectorCopy(end, trace.endpos);

    vectorSubtract(start, pe.origin, _pmPointStartL);
    vectorSubtract(end, pe.origin, _pmPointEndL);

    pmRecursiveHullCheck(
      hull,
      hull.firstclipnode,
      0,
      1,
      _pmPointStartL,
      _pmPointEndL,
      trace,
    );

    // fix trace up by the offset
    if (trace.fraction !== 1) {
      vectorAdd(trace.endpos, pe.origin, trace.endpos);
    }

    if (pe.isportal) {
      trace.startsolid = false; // as svClipMoveToEntity
      trace.allsolid = false;
    }

    // did we clip the move?
    if (trace.fraction < 1 || trace.startsolid) {
      trace.ent = i;
    }

    if (first && pmove.work.firstPortal < pmove.numphysent) {
      const portal = cutPortalHoles(
        nomonsters ? vec3Origin : playerMins,
        nomonsters ? vec3Origin : playerMaxs,
        start,
        end,
        trace,
        0,
      );
      if (portal !== -1) trace.ent = portal;
      else if (trace.fraction === 1 && !trace.startsolid) trace.ent = -1;
    }

    if (first) {
      first = false; // the world's trace is svMoveInto's starting clip.trace
      continue;
    }

    if (
      trace.allsolid || trace.startsolid || trace.fraction < total.fraction
    ) {
      trace.ent = i;
      const startsolid = total.startsolid;
      pmTraceCopy(trace, total);
      if (startsolid) {
        total.startsolid = true;
      }
    }
  }

  return total;
}

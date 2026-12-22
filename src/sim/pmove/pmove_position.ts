// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: wire rounding of the origin, nudging out of solids and unrounding

import { vectorCopy } from "../mathlib.ts";
import { testPlayerPosition } from "./pmove_hull.ts";
import { pmove } from "./pmove_state.ts";

const _pmNudgeBase = new Float32Array(3);
const _pmNudged = new Float32Array(3);
const _pmNudgeSign = [0, -1, 1];

// pmUnroundOrigin's steps along each axis, within half a wire step (1/16)
// of the origin received, and its candidates, nearest first
const UNROUND_CLEARANCE = 1 / 32; // SV_RecursiveHullCheck's DIST_EPSILON
const UNROUND_STEPS = [0, 1, -1, 2, -2];
const _unroundCandidates: number[][] = [];
for (const x of UNROUND_STEPS) {
  for (const y of UNROUND_STEPS) {
    for (const z of UNROUND_STEPS) {
      _unroundCandidates.push([x, y, z]);
    }
  }
}
_unroundCandidates.sort((a, b) =>
  Math.abs(a[0]) + Math.abs(a[1]) + Math.abs(a[2]) - Math.abs(b[0]) -
  Math.abs(b[1]) - Math.abs(b[2])
);
const _unroundPoint = new Float32Array(3);

/**
 * Without snap, as QW: the origin if it is clear, else the first of its
 * neighbours 1/8 away along each axis that is; the origin as it was if none
 * is. With snap, the same around the origin the wire would send, rounded to
 * the nearest 1/8 unit (msgWriteCoord's rounding), as Quakespasm-Spiked's
 * PM_NudgePosition does for 1/8-unit coordinates (Icaro's wire for entities
 * other than players; a player's origin is floats since #1486).
 * Deviation: QW's snap is overwritten before it is tested, so QW moves from
 * the origin as it was. pmove's own arm snaps a step that starts still and in
 * a solid (stillAndStuck: the wire rounded a player into a plat's floor),
 * rounding the height up (snapUp) so that it never sets the player flush on a
 * floor it was above. Quakespasm-Spiked snaps every step, which loses a
 * step's motion under 1/16 unit on an axis (a slight heading, a slow walk),
 * and snapping every still step left a player flush against a wall they had
 * stood by, to stick walking along it. A player clear of solid but held by a
 * corner's rounding is freed by pmTryUnstick in pmGroundMove instead. Its
 * further axial and step-up tries are not ported.
 * @see QW/client/pmove.c NudgePosition
 * @see Quakespasm-Spiked Quake/pmove.c PM_NudgePosition
 */
/**
 * f as the wire sends it: rounded to the nearest 1/8 unit, halves away from
 * zero, as msgWriteCoord's Q_rint
 * @see Quakespasm-Spiked Quake/pmove.c PM_NudgePosition
 */
export function pmWireCoord(f: number): number {
  const x = f * 8;
  return Math.trunc(x > 0 ? x + 0.5 : x - 0.5) / 8;
}

export const STUCK_NONE = 0;
const STUCK_SOLID = 1; // in a solid: the wire rounded it into a plat's floor

/**
 * Whether a step that starts still is in a solid, for nudgePosition's snap.
 * Icaro's own test: snapping every still step set a player who had stood by
 * a wall flush against it and the floor, and they stuck walking along it.
 */
export function stillAndStuck(): number {
  const v = pmove.velocity;
  if (v[0] !== 0 || v[1] !== 0 || v[2] !== 0) {
    return STUCK_NONE;
  }
  if (!testPlayerPosition(pmove.origin)) {
    return STUCK_SOLID;
  }
  return STUCK_NONE;
}

/**
 * f rounded up to the 1/8 unit: the snap's height, so that it never sets the
 * player flush on a floor it was above (a flush contact stops a walk at a
 * floor's seam)
 */
function snapUp(f: number): number {
  return Math.ceil(f * 8) / 8;
}

export function nudgePosition(snap: boolean) {
  const base = _pmNudgeBase;
  vectorCopy(pmove.origin, base);

  const nudged = _pmNudged;
  for (let i = 0; i < 3; i++) {
    nudged[i] = snap ?
      (i === 2 ? snapUp(base[i]) : pmWireCoord(base[i])) :
      base[i];
  }

  const sign = _pmNudgeSign;

  for (let z = 0; z <= 2; z++) {
    for (let x = 0; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        pmove.origin[0] = nudged[0] + (sign[x] * 1.0 / 8);
        pmove.origin[1] = nudged[1] + (sign[y] * 1.0 / 8);
        pmove.origin[2] = nudged[2] + (sign[z] * 1.0 / 8);
        if (testPlayerPosition(pmove.origin)) {
          return;
        }
      }
    }
  }

  vectorCopy(base, pmove.origin);
}

/**
 * Whether the player's box at pos, and moved UNROUND_CLEARANCE either way
 * along each axis, is out of solid. Leaves pos as it was.
 */
function clearOfSolid(pos: Float32Array): boolean {
  if (!testPlayerPosition(pos)) {
    return false;
  }

  for (let i = 0; i < 3; i++) {
    const at = pos[i];
    pos[i] = at - UNROUND_CLEARANCE;
    const below = testPlayerPosition(pos);
    pos[i] = at + UNROUND_CLEARANCE;
    const above = testPlayerPosition(pos);
    pos[i] = at;
    if (!below || !above) {
      return false;
    }
  }

  return true;
}

/**
 * Moves an origin received on the wire, rounded to 1/8 unit, off the
 * surfaces the rounding put it in or against. The server's own origin stops
 * 1/32 short of them: replayed from the rounded one, a move can start inside
 * an angled wall, or too near it to slide along, and stick where the server's
 * didn't. Takes the nearest point within the rounding (1/16 along each axis)
 * that is clear, over the physents; leaves the origin if none is.
 * The client unrounds only for NetQuake's fly arm: pmove's own walk starts
 * from the rounded origin on both sides (nudgePosition), and this would
 * move it off.
 */
export function unroundOrigin(origin: Float32Array): void {
  for (let i = 0; i < _unroundCandidates.length; i++) {
    const step = _unroundCandidates[i];
    for (let j = 0; j < 3; j++) {
      _unroundPoint[j] = origin[j] + step[j] * UNROUND_CLEARANCE;
    }
    if (clearOfSolid(_unroundPoint)) {
      origin.set(_unroundPoint);
      return;
    }
  }
}

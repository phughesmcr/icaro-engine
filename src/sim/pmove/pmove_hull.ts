// Origin: QW/client/pmove.c; QW/client/pmovetst.c; WinQuake/sv_user.c; WinQuake/sv_phys.c; WinQuake/world.c; WinQuake/view.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; Quakespasm-Spiked Quake/sv_phys.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/common/pmove.c; FTEQW engine/common/pmovetst.c
// player movement: hull and contents tests, and whether a player position is clear

import {
  vec3Origin,
  type Vec3Read,
  type Vec3Write,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "../mathlib.ts";
import {
  DIST_EPSILON,
  hullForBox,
  hullInitBox,
  hullLogHooks,
  hullPointContents,
  hullRecursiveCheck,
} from "../hull.ts";
import { Hull } from "../model/types_brush.ts";
import {
  CONTENTS_CURRENT_0,
  CONTENTS_CURRENT_DOWN,
  CONTENTS_EMPTY,
  CONTENTS_SKY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../model/bspfile.ts";
import { brushBlocks } from "../limits.ts";
import { portalCSG } from "../portal.ts";
import { PhysEnt, pmove, PmTrace } from "./pmove_state.ts";

const _pmTestposOffset = new Float32Array(3);
const _pmTestposTest = new Float32Array(3);

// Box hull for non-BSP collision (other players): hull.ts's
/**
 * @see QW/client/pmovetst.c PM_InitBoxHull
 */
export function pmInitBoxHull(): void {
  hullInitBox();
}

/** @see QW/client/pmovetst.c PM_HullForBox */
export function pmHullForBox(mins: Vec3Read, maxs: Vec3Read): Hull {
  return hullForBox(mins, maxs);
}

const HULL1_MINS = new Float32Array([-16, -16, -24]);
const HULL2_MINS = new Float32Array([-32, -32, -24]);
const _pmHullBoxMins = new Float32Array(3);
const _pmHullBoxMaxs = new Float32Array(3);

/**
 * The hull that clips a box of mins..maxs against pe, as the server's
 * svHullForEntity chooses it: a BSP model's hull 0 for a width under 3,
 * hull 1 up to 32, hull 2 above (a model with fewer hulls gives its last),
 * else a box hull grown by the box. `offset` is filled with what to
 * subtract from the box's origin to get a point for the hull: pe's origin,
 * moved by how far the box's mins are from the hull's (nothing for the
 * standard player in hull 1).
 * @see WinQuake/world.c SV_HullForEntity
 */
export function pmHullFor(
  pe: PhysEnt,
  mins: Vec3Read,
  maxs: Vec3Read,
  offset: Vec3Write,
): Hull {
  const model = pe.model;
  if (model !== null) {
    const hulls = model.hulls;
    const width = maxs[0] - mins[0];
    let at = width < 3 ? 0 : width <= 32 ? 1 : 2;
    if (hulls[at] === undefined) at = hulls.length - 1;
    // the hull's own box, as the loader sets it (bsp_tree.ts: hull 1 is
    // -16 -16 -24, hull 2 -32 -32 -24, hull 0 a point), here by number so
    // that both sides take it from the same place
    const clip = at === 0 ? vec3Origin : at === 1 ? HULL1_MINS : HULL2_MINS;
    vectorSubtract(clip, mins, offset);
    vectorAdd(offset, pe.origin, offset);
    return hulls[at];
  }
  vectorSubtract(pe.mins, maxs, _pmHullBoxMins);
  vectorSubtract(pe.maxs, mins, _pmHullBoxMaxs);
  vectorCopy(pe.origin, offset);
  return pmHullForBox(_pmHullBoxMins, _pmHullBoxMaxs);
}

/** @see QW/client/pmovetst.c PM_HullPointContents */
export function pmHullPointContents(
  hull: Hull,
  num: number,
  p: Vec3Read,
): number {
  return hullPointContents(hull, num, p, hullLogHooks);
}

/** @see QW/client/pmovetst.c PM_PointContents */
export function pointContents(p: Vec3Read): number {
  if (pmove.numphysent === 0 || pmove.physents[0].model === null) {
    return CONTENTS_EMPTY;
  }

  // water, slime, lava or sky brush entities, as world_contents.ts svEntityContents
  for (let i = 1; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    let contents = pe.contents;
    // brush models only, as world.ts entityContents
    if (contents >= 0 || pe.model === null) {
      continue;
    }
    if (contents <= CONTENTS_CURRENT_0 && contents >= CONTENTS_CURRENT_DOWN) {
      contents = CONTENTS_WATER;
    }
    if (contents > CONTENTS_WATER || contents < CONTENTS_SKY) {
      continue;
    }
    if (insidePhysent(pe, p, false)) {
      return contents;
    }
  }

  const hull = pmove.physents[0].model.hulls[0];
  return pmHullPointContents(hull, hull.firstclipnode, p);
}

/** @see QW/client/pmovetst.c PM_RecursiveHullCheck */
export function pmRecursiveHullCheck(
  hull: Hull,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: PmTrace,
): boolean {
  return hullRecursiveCheck(hull, num, p1f, p2f, p1, p2, trace, hullLogHooks);
}

/** Whether a point, or the player's box at `pos`, is inside `pe` */
export function insidePhysent(
  pe: PhysEnt,
  pos: Vec3Read,
  playerBox: boolean,
): boolean {
  const hull = pmHullFor(
    pe,
    playerBox ? pmove.mins : vec3Origin,
    playerBox ? pmove.maxs : vec3Origin,
    _pmTestposOffset,
  );
  vectorSubtract(pos, _pmTestposOffset, _pmTestposTest);
  return pmHullPointContents(hull, hull.firstclipnode, _pmTestposTest) ===
    CONTENTS_SOLID;
}

/** Whether the last testPlayerPosition passed only through a portal's hole */
export let testInHole = false;

/**
 * Returns false if the given player position is not valid (in solid). A
 * position in a portal's hole is valid; one whose origin is inside a portal's
 * model or box is not, unless `ignorePortals`. Sets testInHole.
 *
 * Deviation: FTE cuts the holes out of every brush physent; here only out of
 * the world, as the server's traces do (world_clip.ts svClipToPortals), so a door
 * in a hole still blocks.
 * @see QW/client/pmovetst.c PM_TestPlayerPosition
 * @see FTEQW engine/common/pmovetst.c PM_TestPlayerPosition
 */
export function testPlayerPosition(
  pos: Vec3Read,
  ignorePortals = false,
): boolean {
  testInHole = false;
  for (let i = 0; i < pmove.numphysent; i++) {
    const pe = pmove.physents[i];
    if (!brushBlocks(pe.contents)) {
      continue;
    }

    // get the clipping hull
    let hull;
    if (pe.isportal) {
      if (ignorePortals) continue;
      hull = portalHull(pe);
      vectorCopy(pe.origin, _pmTestposOffset);
    } else {
      hull = pmHullFor(pe, pmove.mins, pmove.maxs, _pmTestposOffset);
    }

    vectorSubtract(pos, _pmTestposOffset, _pmTestposTest);

    if (
      pmHullPointContents(hull, hull.firstclipnode, _pmTestposTest) ===
        CONTENTS_SOLID
    ) {
      if (i === 0 && inPortalHole(pos)) {
        testInHole = true;
        continue;
      }
      return false;
    }
  }

  return true;
}

/**
 * The hull a portal physent is clipped by, with the player's origin only:
 * its model's point hull, or its box.
 *
 * Deviation: FTE grows a portal with no model by the player's box, as any
 * box, and so does the server here (world_clip.ts svClipMoveToEntity). The
 * player then stops before the portal's plane and can't pass; FTE's comment
 * on SOLID_PORTAL says that traces against a portal are point-sized.
 */
export function portalHull(pe: PhysEnt): Hull {
  if (pe.model !== null && pe.model.hulls[0] !== undefined) {
    return pe.model.hulls[0];
  }
  return pmHullForBox(pe.mins, pe.maxs);
}

const _pmHoleTrace = {
  allsolid: true,
  startsolid: true,
  fraction: 1,
  endpos: new Float32Array(3),
  plane: { normal: new Float32Array(3), dist: 0 },
};

/**
 * Whether a portal's hole takes the player's box at pos out of the world
 * @see FTEQW engine/common/pmovetst.c PM_TestPlayerPosition
 */
function inPortalHole(pos: Vec3Read): boolean {
  for (let j = pmove.work.firstPortal; j < pmove.numphysent; j++) {
    const pe = pmove.physents[j];
    const t = _pmHoleTrace;
    t.allsolid = true;
    t.startsolid = true;
    t.fraction = 1;
    vectorCopy(pos, t.endpos);
    portalCSG(
      pe.origin,
      pe.angles,
      pe.size,
      pmove.mins,
      pmove.maxs,
      pos,
      pos,
      t,
      DIST_EPSILON,
    );
    if (!t.allsolid) return true;
  }
  return false;
}

/**
 * Cuts the portals' holes out of the world's trace, physents[0]'s, of the box
 * mins..maxs from start to end. Returns the physent of the portal the trace
 * now ends at, or -1.
 *
 * Deviation: FTE cuts its trace so far at each portal's turn, after the
 * other physents, so a door in a hole lets a trace through. Here the world's
 * trace is cut before any is merged, as the server's are (world.ts
 * svMoveInto).
 * @see FTEQW engine/common/pmovetst.c PM_PlayerTrace
 */
export function cutPortalHoles(
  mins: Vec3Read,
  maxs: Vec3Read,
  start: Vec3Read,
  end: Vec3Read,
  trace: PmTrace,
  backoff: number,
): number {
  let hit = -1;
  for (let j = pmove.work.firstPortal; j < pmove.numphysent; j++) {
    const pe = pmove.physents[j];
    if (
      portalCSG(
        pe.origin,
        pe.angles,
        pe.size,
        mins,
        maxs,
        start,
        end,
        trace,
        backoff,
      )
    ) {
      hit = j;
    } else if (trace.fraction === 1 && !trace.startsolid) {
      hit = -1; // let through: it hits nothing (world_clip.ts svClipToPortals)
    }
  }
  return hit;
}

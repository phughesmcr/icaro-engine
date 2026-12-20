// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c; FTEQW engine/server/world.c
// world queries: area nodes, linking an entity into them, and touching triggers

import { clearLink, insertLinkBefore, removeLink } from "./link.ts";
import {
  boxOnNodeSide,
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "./mathlib.ts";
import { FL_ITEM } from "./edict_constants.ts";
import { AreaNode, type World } from "./world_state.ts";
import { CONTENTS_SOLID } from "./model/bspfile.ts";
import {
  MAX_EDICTS,
  SOLID_BSPTRIGGER,
  SOLID_NOT,
  SOLID_PORTAL,
  SOLID_TRIGGER,
} from "./limits.ts";
import type { Edict } from "../vm/edict_mem.ts";
import type { LeafTable, NodeTable } from "./model/types_brush.ts";
import { Trace } from "./trace.ts";
import {
  type AreaLink,
  EV_ABSMAX,
  EV_ABSMIN,
  EV_SOLID,
  EV_TOUCH,
  worldDeps,
} from "./world_deps.ts";
import { svClipMoveToEntity } from "./world_clip.ts";

// ENTITY AREA CHECKING

const AREA_DEPTH = 4;

/** @see WinQuake/world.c SV_CreateAreaNode */
export function svCreateAreaNode(
  world: World,
  depth: number,
  mins: Vec3Read,
  maxs: Vec3Read,
): AreaNode {
  const anode = world.areanodes[world.numAreanodes];
  world.numAreanodes++;

  clearLink(anode.triggerEdicts);
  clearLink(anode.solidEdicts);

  if (depth === AREA_DEPTH) {
    anode.axis = -1;
    anode.children[0] = null;
    anode.children[1] = null;
    return anode;
  }

  const size = new Float32Array(3);
  vectorSubtract(maxs, mins, size);
  if (size[0] > size[1]) {
    anode.axis = 0;
  } else {
    anode.axis = 1;
  }

  anode.dist = 0.5 * (maxs[anode.axis] + mins[anode.axis]);

  const mins1 = new Float32Array(3);
  const mins2 = new Float32Array(3);
  const maxs1 = new Float32Array(3);
  const maxs2 = new Float32Array(3);
  vectorCopy(mins, mins1);
  vectorCopy(mins, mins2);
  vectorCopy(maxs, maxs1);
  vectorCopy(maxs, maxs2);

  maxs1[anode.axis] = anode.dist;
  mins2[anode.axis] = anode.dist;

  anode.children[0] = svCreateAreaNode(world, depth + 1, mins2, maxs2);
  anode.children[1] = svCreateAreaNode(world, depth + 1, mins1, maxs1);

  return anode;
}

/** @see WinQuake/world.c SV_UnlinkEdict */
export function svUnlinkEdict(ent: Edict): void {
  if (ent.area.prev === null || ent.area.prev === ent.area) {
    return; // not linked in anywhere
  }
  removeLink(ent.area);
  ent.area.prev = ent.area;
  ent.area.next = ent.area;
}

/**
 * Not in C: Ironwail's (from Spike). Appends to touch_list the triggers at or
 * below node that touch ent, without running QuakeC, so the area lists can't
 * change under the walk. Mirrors the tests of C's SV_TouchLinks.
 */
function svAreaTriggerEdicts(
  ent: Edict,
  node: AreaNode,
  listspace: number,
): void {
  // the entvars are read straight from the edicts' typed arrays: this is the
  // walk every svLinkEdict makes, and the v.* accessors cost more than the tests
  const ef = ent._floatView;

  // touch linked edicts
  for (
    let l: AreaLink = node.triggerEdicts.next;
    l !== node.triggerEdicts;
    l = l.next
  ) {
    const touch = l._owner; // EDICT_FROM_AREA(l)
    if (touch === undefined || touch === ent) {
      continue;
    }
    const tf = touch._floatView;
    if (
      touch._intView[EV_TOUCH] === 0 ||
      (tf[EV_SOLID] !== SOLID_TRIGGER && tf[EV_SOLID] !== SOLID_BSPTRIGGER)
    ) {
      continue;
    }
    if (
      ef[EV_ABSMIN] > tf[EV_ABSMAX] ||
      ef[EV_ABSMIN + 1] > tf[EV_ABSMAX + 1] ||
      ef[EV_ABSMIN + 2] > tf[EV_ABSMAX + 2] ||
      ef[EV_ABSMAX] < tf[EV_ABSMIN] ||
      ef[EV_ABSMAX + 1] < tf[EV_ABSMIN + 1] ||
      ef[EV_ABSMAX + 2] < tf[EV_ABSMIN + 2]
    ) {
      continue;
    }

    if (touchCount - touchBase === listspace) {
      return; // should never happen
    }

    touchList[touchCount++] = touch;
  }

  // recurse down both sides
  if (node.axis === -1) {
    return;
  }

  if (ef[EV_ABSMAX + node.axis] > node.dist) {
    svAreaTriggerEdicts(ent, node.children[0]!, listspace);
  }
  if (ef[EV_ABSMIN + node.axis] < node.dist) {
    svAreaTriggerEdicts(ent, node.children[1]!, listspace);
  }
}

// svTouchLinks' list of triggers to touch. A touch function can relink an
// entity and so reenter svTouchLinks; each call uses the slots from
// touch_count up (Ironwail takes a fresh hunk block per call). Sized for
// one full call, it grows only if nested calls need more.
const touchList: (Edict | null)[] = new Array(MAX_EDICTS).fill(null);
let touchCount = 0;
let touchBase = 0;

/**
 * C walks the area node's trigger list while it runs QuakeC touch functions,
 * which can unlink or relink triggers and corrupt the walk. Like Ironwail
 * (ericw, from Spike), collect the touching triggers first, then check each one
 * again before calling its touch function, since an earlier touch may have
 * removed or moved it.
 * @see WinQuake/world.c SV_TouchLinks
 */
export function svTouchLinks(world: World, ent: Edict): void {
  const oldBase = touchBase;
  const start = touchCount;
  touchBase = start;

  try {
    svAreaTriggerEdicts(ent, world.areanodes[0], world.source.numEdicts);
    const end = touchCount;

    for (let i = start; i < end; i++) {
      const touch = touchList[i]!;

      // re-validate in case a touch function had side effects that
      // make edicts later in the list no longer touch
      if (touch === ent) {
        continue;
      }
      const solid = touch.v.solid;
      if (
        touch.v.touch === 0 ||
        (solid !== SOLID_TRIGGER && solid !== SOLID_BSPTRIGGER)
      ) {
        continue;
      }
      if (
        ent.v.absmin[0] > touch.v.absmax[0] ||
        ent.v.absmin[1] > touch.v.absmax[1] ||
        ent.v.absmin[2] > touch.v.absmax[2] ||
        ent.v.absmax[0] < touch.v.absmin[0] ||
        ent.v.absmax[1] < touch.v.absmin[1] ||
        ent.v.absmax[2] < touch.v.absmin[2]
      ) {
        continue;
      }
      // a SOLID_BSPTRIGGER is touched only inside its brushes
      if (
        solid === SOLID_BSPTRIGGER &&
        !svClipMoveToEntity(
          world,
          touch,
          ent.v.origin,
          ent.v.mins,
          ent.v.maxs,
          ent.v.origin,
          touchHullTrace,
        ).startsolid
      ) {
        continue;
      }

      const globals = worldDeps.prGlobalStruct();
      const oldSelf = globals.self;
      const oldOther = globals.other;
      globals.self = worldDeps.prEdictToProg(touch);
      globals.other = worldDeps.prEdictToProg(ent);
      globals.time = world.source.time;
      worldDeps.prExecuteProgram(touch.v.touch);
      globals.self = oldSelf;
      globals.other = oldOther;
    }
  } finally {
    // free this call's slots (Hunk_FreeToLowMark)
    touchList.fill(null, start, touchCount);
    touchCount = start;
    touchBase = oldBase;
  }
}

/**
 * Lists the leafs below `node` that the box `absmin`-`absmax` touches in
 * `ent.leafnums`, which a solid leaf never joins.
 * @see WinQuake/world.c SV_FindTouchedLeafs
 */
export function svFindTouchedLeafs(
  ent: Edict,
  nodes: NodeTable,
  leafs: LeafTable,
  node: number,
  absmin: Vec3Read,
  absmax: Vec3Read,
): void {
  // recurse down the contacted sides
  const sides = boxOnNodeSide(absmin, absmax, nodes, node);
  for (let side = 0; side < 2; side++) {
    if ((sides & (1 << side)) === 0) continue;

    const child = nodes.children[node * 2 + side];
    if (child >= 0) {
      svFindTouchedLeafs(ent, nodes, leafs, child, absmin, absmax);
    } else if (
      leafs.contents[~child] !== CONTENTS_SOLID && ent.numLeafs !== 16 // MAX_ENT_LEAFS
    ) {
      // leaf 0 is the solid leaf, and bit 0 of a PVS row is leaf 1
      ent.leafnums[ent.numLeafs] = ~child - 1;
      ent.numLeafs++;
    }
  }
}

export function svLinkEdictImpl(
  world: World,
  ent: Edict,
  touchTriggers: boolean,
): void {
  if (ent.area.prev !== null && ent.area.prev !== ent.area) {
    svUnlinkEdict(ent); // unlink from old position
  }

  if (ent === world.source.edicts![0]) {
    return; // don't add the world
  }

  if (ent.free) {
    return;
  }

  // set the abs box
  vectorAdd(ent.v.origin, ent.v.mins, ent.v.absmin);
  vectorAdd(ent.v.origin, ent.v.maxs, ent.v.absmax);

  // to make items easier to pick up and allow them to be grabbed off
  // of shelves, the abs sizes are expanded
  if ((ent.v.flags | 0) & FL_ITEM) {
    ent.v.absmin[0] -= 15;
    ent.v.absmin[1] -= 15;
    ent.v.absmax[0] += 15;
    ent.v.absmax[1] += 15;
  } else {
    // because movement is clipped an epsilon away from an actual edge,
    // we must fully check even when bounding boxes don't quite touch
    ent.v.absmin[0] -= 1;
    ent.v.absmin[1] -= 1;
    ent.v.absmin[2] -= 1;
    ent.v.absmax[0] += 1;
    ent.v.absmax[1] += 1;
    ent.v.absmax[2] += 1;
  }

  // link to PVS leafs
  ent.numLeafs = 0;
  const worldmodel = world.source.worldmodel;
  if (
    ent.v.modelindex && worldmodel && worldmodel.nodes && worldmodel.leafs
  ) {
    svFindTouchedLeafs(
      ent,
      worldmodel.nodes,
      worldmodel.leafs,
      0,
      ent.v.absmin,
      ent.v.absmax,
    );
  }

  if (ent.v.solid === SOLID_NOT) {
    return;
  }

  // We use _owner on the link to reference back to the edict (EDICT_FROM_AREA)
  (ent.area as AreaLink)._owner = ent;
  // a portal is linked apart, and clipped after everything else
  if (ent.v.solid === SOLID_PORTAL) {
    insertLinkBefore(ent.area, world.portalEdicts);
    if (touchTriggers) svTouchLinks(world, ent);
    return;
  }

  // find the first node that the ent's box crosses
  let node = world.areanodes[0];
  while (true) {
    if (node.axis === -1) {
      break;
    }
    if (ent.v.absmin[node.axis] > node.dist) {
      node = node.children[0]!;
    } else if (ent.v.absmax[node.axis] < node.dist) {
      node = node.children[1]!;
    } else {
      break; // crosses the node
    }
  }

  // link it in
  if (ent.v.solid === SOLID_TRIGGER || ent.v.solid === SOLID_BSPTRIGGER) {
    insertLinkBefore(ent.area, node.triggerEdicts);
  } else {
    insertLinkBefore(ent.area, node.solidEdicts);
  }

  // if touch_triggers, touch all entities at this node and descend for more
  if (touchTriggers) {
    svTouchLinks(world, ent);
  }
}

export const touchHullTrace = new Trace();

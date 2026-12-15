// Origin: WinQuake/world.c; WinQuake/world.h; Ironwail Quake/world.c; Quakespasm-Spiked Quake/world.c
// world query functions

// entities never clip against themselves, or their owner
//
// line of sight checks trace->crosscontent, but bullets don't

import { sysError } from "../platform/sys.ts";
import { conDPrintf } from "../console/print.ts";
import { clearLink, insertLinkBefore, Link, removeLink } from "../sim/link.ts";
import {
  boxOnPlaneSide,
  vectorAdd,
  vectorCopy,
  vectorSubtract,
} from "../sim/mathlib.ts";
import { FL_ITEM, FL_MONSTER } from "../sim/edict_constants.ts";
import { AREA_NODES, AreaNode, type World } from "../sim/world_state.ts";
import {
  CONTENTS_CURRENT_0,
  CONTENTS_CURRENT_DOWN,
  CONTENTS_EMPTY,
  CONTENTS_LADDER,
  CONTENTS_SKY,
  CONTENTS_SOLID,
  CONTENTS_WATER,
} from "../sim/model/bspfile.ts";
import {
  brushBlocks,
  MAX_EDICTS,
  SOLID_BSP,
  SOLID_BSPTRIGGER,
  SOLID_CORPSE,
  SOLID_NOT,
  SOLID_SLIDEBOX,
  SOLID_TRIGGER,
} from "../sim/limits.ts";
import type { edCallTouch, edHasTouch } from "../vm/handlers.ts";
import type { prEdictToProg, prGetString, prProgToEdict } from "../vm/progs.ts";
import type { prGlobalStruct } from "../vm/progs_state.ts";
import type { Edict } from "../vm/progs.ts";
import type { MLeaf, MNode, Model } from "../sim/model/types.ts";
import { vec3Origin } from "../sim/mathlib.ts";
import type { Vec3Read, Vec3Write } from "../sim/mathlib.ts";
import { MOVE_MISSILE, MOVE_NOMONSTERS, Trace } from "../sim/trace.ts";

/**
 * What the world queries call in the VM that owns the world, the server's or
 * CSQC's: touch functions, edict numbers and the extension cvar, and the
 * strings svCheckVelocity names an entity by. src/sim/ may not import
 * src/vm/, so src/wire/world.ts fills this record (stage 4 PR 12).
 */
export interface WorldDeps {
  edHasTouch: typeof edHasTouch;
  edCallTouch: typeof edCallTouch;
  prEdictToProg: typeof prEdictToProg;
  prProgToEdict: typeof prProgToEdict;
  prGlobalStruct: typeof prGlobalStruct;
  prGetString: typeof prGetString;
  /** vm/builtins/core.ts: 0 turns off the corpse pass-through */
  pr_checkextension: { readonly value: number };
}

function unwired(name: string): never {
  return sysError("%s: the world's VM calls are not wired", name);
}

export const worldDeps: WorldDeps = {
  edHasTouch: () => unwired("edHasTouch"),
  edCallTouch: () => unwired("edCallTouch"),
  prEdictToProg: () => unwired("prEdictToProg"),
  prProgToEdict: () => unwired("prProgToEdict"),
  prGlobalStruct: () => unwired("prGlobalStruct"),
  prGetString: () => unwired("prGetString"),
  pr_checkextension: {
    get value(): number {
      return unwired("pr_checkextension");
    },
  },
};

/** Fills worldDeps; the wiring calls it (src/wire/world.ts). */
export function worldInstall(deps: WorldDeps): void {
  Object.assign(worldDeps, deps);
}

// Pre-allocated scratch vectors for svRecursiveHullCheck (indexed by recursion depth).
// Grow this pool on demand because valid BSP hulls can be deeper than the common case.
const _hullMidPool: Float32Array[] = [];
for (let i = 0; i < 32; i++) _hullMidPool[i] = new Float32Array(3);

// EntVars slots read straight from an edict's typed arrays ( Edict
// _floatView / _intView ) by the walks below. The layout is fixed by
// progdefs.h ( PROGHEADER_CRC ); progdefs.ts has the same numbers in its
// accessors.

const EV_ABSMIN = 1;
const EV_ABSMAX = 4;
const EV_SOLID = 9;
const EV_SKIN = 31;
const EV_FLAGS = 76;
const EV_SIZE = 39;
const EV_TOUCH = 42;
const EV_OWNER = 95;

// MoveClip - internal structure for svMove

/** MoveClip's vectors before svMoveInto first sets them */
const moveclipUnset: Vec3Read = new Float32Array(3);

/** @see WinQuake/world.c moveclip_t */
class MoveClip {
  declare boxmins: Float32Array;
  declare boxmaxs: Float32Array;
  declare mins: Vec3Read;
  declare maxs: Vec3Read;
  declare mins2: Float32Array;
  declare maxs2: Float32Array;
  declare start: Vec3Read;
  declare end: Vec3Read;
  declare trace: Trace;
  declare type: number;
  declare passedict: Edict | null;
  /** Not in C: edicts 1 to this, the players, are left to SV_ClipToLagged */
  declare skipclients: number;
  /** Not in C: the world being moved in, which svMoveInto sets */
  declare world: World;

  constructor() {
    this.boxmins = new Float32Array(3); // enclose the test object along entire move
    this.boxmaxs = new Float32Array(3);
    this.mins = moveclipUnset; // size of the moving object
    this.maxs = moveclipUnset;
    this.mins2 = new Float32Array(3); // size when clipping against monsters
    this.maxs2 = new Float32Array(3);
    this.start = moveclipUnset;
    this.end = moveclipUnset;
    this.trace = new Trace();
    this.type = 0;
    this.passedict = null;
    this.skipclients = 0;
  }
}

// HULL BOXES

/** a clipnode as the box hull's objects and types.ts DClipNode hold it */
interface ClipNodeLike {
  planenum: number;
  children: ArrayLike<number>;
}

/** a plane as the box hull's objects and types.ts MPlane hold it */
interface PlaneLike {
  normal: ArrayLike<number>;
  dist: number;
  type: number;
}

/**
 * Hull as svHullForEntity returns it: a loaded model's Hull, or the box
 * hull, whose clipnodes and planes are plain objects.
 */
interface HullLike {
  clipnodes: ClipNodeLike[] | null;
  planes: PlaneLike[] | null;
  firstclipnode: number;
  lastclipnode: number;
  /** @see WinQuake/model.h hull_t.clip_mins */
  clipMins: Float32Array;
  /** @see WinQuake/model.h hull_t.clip_maxs */
  clipMaxs: Float32Array;
}

// boxHull and supporting structures for svHullForBox
/** @see WinQuake/world.c box_hull */
const boxHull: HullLike = {
  clipnodes: null,
  planes: null,
  firstclipnode: 0,
  lastclipnode: 5,
  clipMins: new Float32Array(3),
  clipMaxs: new Float32Array(3),
};

/** @see WinQuake/world.c box_clipnodes */
const boxClipnodes: { planenum: number; children: number[] }[] = new Array(
  6,
);
for (let i = 0; i < 6; i++) {
  boxClipnodes[i] = {
    planenum: 0,
    children: [0, 0],
  };
}

/** @see WinQuake/world.c box_planes */
const boxPlanes: { normal: Float32Array; dist: number; type: number }[] =
  new Array(6);
for (let i = 0; i < 6; i++) {
  boxPlanes[i] = {
    normal: new Float32Array(3),
    dist: 0,
    type: 0,
  };
}

/**
 * Set up the planes and clipnodes so that the six floats of a bounding box
 * can just be stored out and get a proper Hull structure.
 * @see WinQuake/world.c SV_InitBoxHull
 */
export function svInitBoxHull(): void {
  boxHull.clipnodes = boxClipnodes;
  boxHull.planes = boxPlanes;
  boxHull.firstclipnode = 0;
  boxHull.lastclipnode = 5;

  for (let i = 0; i < 6; i++) {
    boxClipnodes[i].planenum = i;

    const side = i & 1;

    boxClipnodes[i].children[side] = CONTENTS_EMPTY;
    if (i !== 5) {
      boxClipnodes[i].children[side ^ 1] = i + 1;
    } else {
      boxClipnodes[i].children[side ^ 1] = CONTENTS_SOLID;
    }

    boxPlanes[i].type = i >> 1;
    boxPlanes[i].normal[0] = 0;
    boxPlanes[i].normal[1] = 0;
    boxPlanes[i].normal[2] = 0;
    boxPlanes[i].normal[i >> 1] = 1;

    hullFlatFill(boxFlat, boxHull, i, boxClipnodes[i]);
  }
}

/**
 * To keep everything totally uniform, bounding boxes are turned into small
 * BSP trees instead of being compared directly.
 * @see WinQuake/world.c SV_HullForBox
 */
export function svHullForBox(
  mins: Vec3Read,
  maxs: Vec3Read,
): HullLike {
  boxPlanes[0].dist = maxs[0];
  boxPlanes[1].dist = mins[0];
  boxPlanes[2].dist = maxs[1];
  boxPlanes[3].dist = mins[1];
  boxPlanes[4].dist = maxs[2];
  boxPlanes[5].dist = mins[2];

  boxFlat.dist[0] = maxs[0];
  boxFlat.dist[1] = mins[0];
  boxFlat.dist[2] = maxs[1];
  boxFlat.dist[3] = mins[1];
  boxFlat.dist[4] = maxs[2];
  boxFlat.dist[5] = mins[2];

  return boxHull;
}

// svHullForEntity
//
// Returns a hull that can be used for testing or clipping an object of mins/maxs
// size.
// Offset is filled in to contain the adjustment that must be added to the
// testing object's origin to get a point to use with the returned hull.

// Scratch vectors for svHullForEntity (Golden Rule #4). svHullForBox
// copies the bounds into boxPlanes, so reusing them across calls is safe.
const hullSize = new Float32Array(3);
const hullHullmins = new Float32Array(3);
const hullHullmaxs = new Float32Array(3);

/** @see WinQuake/world.c SV_HullForEntity */
export function svHullForEntity(
  world: World,
  ent: Edict,
  mins: Vec3Read,
  maxs: Vec3Read,
  offset: Vec3Write,
  origin: Vec3Read = ent.v.origin, // not in C: antilag.ts's rewound one
): HullLike {
  let hull: HullLike;

  // decide which clipping hull to use, based on the size
  // id's C calls Sys_Error for a SOLID_BSP that isn't MOVETYPE_PUSH or has no
  // brush model; QuakeSpasm and Ironwail Host_Error. Deviation, as
  // Quakespasm-Spiked SV_HullForEntity and FTEQW World_ClipMoveToEntity: any
  // movetype clips with the model's hulls, and a SOLID_BSP with no brush model
  // clips as its box, so one QuakeC bug doesn't end a room.
  // (an index past the model list reads undefined)
  const solid = ent.v.solid;
  const model: Model | null | undefined =
    solid === SOLID_BSP || solid === SOLID_BSPTRIGGER ?
      world.source.model(ent.v.modelindex | 0) :
      null;

  if (model !== null && model !== undefined && model.type === 0) { // mod_brush
    // explicit hulls in the BSP model
    const size = hullSize;
    vectorSubtract(maxs, mins, size);
    if (size[0] < 3) {
      hull = model.hulls[0];
    } else if (size[0] <= 32) {
      hull = model.hulls[1];
    } else {
      hull = model.hulls[2];
    }

    // calculate an offset value to center the origin
    vectorSubtract(hull.clipMins, mins, offset);
    vectorAdd(offset, origin, offset);
  } else {
    // create a temp hull from bounding box sizes
    const hullmins = hullHullmins;
    const hullmaxs = hullHullmaxs;
    vectorSubtract(ent.v.mins, maxs, hullmins);
    vectorSubtract(ent.v.maxs, mins, hullmaxs);
    hull = svHullForBox(hullmins, hullmaxs);

    vectorCopy(origin, offset);
  }

  return hull;
}

// ENTITY AREA CHECKING

const AREA_DEPTH = 4;

/** @see WinQuake/world.c SV_CreateAreaNode */
function svCreateAreaNode(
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

/** @see WinQuake/world.c SV_ClearWorld */
export function svClearWorld(world: World): void {
  svInitBoxHull();

  // Not in C, whose traces are on the stack: the module's scratch traces
  // would keep the last map's edicts, and with them its whole field block.
  // Each move writes them before it reads them.
  touchHullTrace.ent = null;
  contentsTrace.ent = null;
  clipTouchTrace.ent = null;
  svMoveClip.trace.ent = null;
  svMoveClip.passedict = null;

  for (let i = 0; i < AREA_NODES; i++) {
    world.areanodes[i] = new AreaNode();
  }

  world.numAreanodes = 0;

  const worldmodel = world.source.worldmodel;
  if (worldmodel && worldmodel.mins && worldmodel.maxs) {
    svCreateAreaNode(world, 0, worldmodel.mins, worldmodel.maxs);
  } else {
    // fallback: create with large bounds
    const mins = new Float32Array([-4096, -4096, -4096]);
    const maxs = new Float32Array([4096, 4096, 4096]);
    svCreateAreaNode(world, 0, mins, maxs);
  }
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

/** Link with the edict svLinkEdict sets on it (EDICT_FROM_AREA) */
interface AreaLink extends Link {
  _owner?: Edict;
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
      // a QuakeC touch word, or a TS touch (edHasTouch, inline)
      (touch._intView[EV_TOUCH] === 0 && touch.tsTouch === 0) ||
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
        !worldDeps.edHasTouch(touch) ||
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
      worldDeps.edCallTouch(touch, ent);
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

/** @see WinQuake/world.c SV_FindTouchedLeafs */
export function svFindTouchedLeafs(
  ent: Edict,
  node: MNode | MLeaf | null,
): void {
  svFindTouchedLeafsR(ent, node, ent.v.absmin, ent.v.absmax);
}

// svLeafTree
//
// A flat copy of a world model's BSP tree: the plane of each node as doubles
// holding the values the plane objects hold ( normal x y z and dist, four per
// node ), its type and signbits, its two children ( a node number, or
// ~leafIndex for a leaf ), and which leaves are solid. Walking it with the
// same arithmetic as the object tree gives the same answers without
// chasing node, plane and children objects. Not in C. Built on first use for
// each model, and null when the model's root is a leaf.
class LeafTree {
  declare plane: Float64Array;
  declare type: Int32Array;
  declare signbits: Int32Array;
  declare child: Int32Array;
  declare solid: Uint8Array;

  constructor(nodecount: number) {
    this.plane = new Float64Array(nodecount * 4);
    this.type = new Int32Array(nodecount);
    this.signbits = new Int32Array(nodecount);
    this.child = new Int32Array(nodecount * 2);
    this.solid = new Uint8Array(0); // by leaf index
  }
}

export type { LeafTree };

let leaftreeModel: Model | null = null;
let leaftreeRoot: MNode | null = null;
let leaftree: LeafTree | null = null;

export function svLeafTree(model: Model): LeafTree | null {
  const root = model.nodes![0];
  if (model === leaftreeModel && root === leaftreeRoot) {
    return leaftree;
  }

  leaftreeModel = model;
  leaftreeRoot = root;
  leaftree = null;
  if (root.contents < 0) {
    return null;
  }

  const nodes: MNode[] = [root];
  const ids = new Map<MNode | MLeaf, number>([[root, 0]]);
  const leafs: MLeaf[] = [];

  // number the nodes breadth first
  for (let i = 0; i < nodes.length; i++) {
    for (let side = 0; side < 2; side++) {
      const c = nodes[i].children[side]!;
      if (c.contents >= 0 && !ids.has(c)) {
        ids.set(c, nodes.length);
        nodes.push(c as MNode); // contents >= 0: a node
      }
    }
  }

  const tree = new LeafTree(nodes.length);
  let maxleaf = -1;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const plane = node.plane!;
    tree.plane[i * 4] = plane.normal[0];
    tree.plane[i * 4 + 1] = plane.normal[1];
    tree.plane[i * 4 + 2] = plane.normal[2];
    tree.plane[i * 4 + 3] = plane.dist;
    tree.type[i] = plane.type;
    tree.signbits[i] = plane.signbits;

    for (let side = 0; side < 2; side++) {
      const c = node.children[side]!;
      if (c.contents < 0) {
        // contents < 0: a leaf
        tree.child[i * 2 + side] = ~(c as MLeaf)._leafIndex;
        leafs.push(c as MLeaf);
        if ((c as MLeaf)._leafIndex > maxleaf) {
          maxleaf = (c as MLeaf)._leafIndex;
        }
      } else {
        tree.child[i * 2 + side] = ids.get(c)!;
      }
    }
  }

  tree.solid = new Uint8Array(maxleaf + 1);
  for (const leaf of leafs) {
    tree.solid[leaf._leafIndex] = leaf.contents === CONTENTS_SOLID ? 1 : 0;
  }

  leaftree = tree;
  return tree;
}

// svFindTouchedLeafs( ent, sv.worldmodel.nodes[ 0 ] ) over the flat tree.
// node is a node number from svLeafTree; boxOnPlaneSide is open coded.
export function svFindTouchedLeafsFlat(
  ent: Edict,
  tree: LeafTree,
  node: number,
  absmin: Vec3Read,
  absmax: Vec3Read,
): void {
  const o = node << 2;
  const type = tree.type[node];
  const pdist = tree.plane[o + 3];
  let sides: number;

  if (type < 3) {
    // fast axial cases
    if (pdist <= absmin[type]) {
      sides = 1;
    } else if (pdist >= absmax[type]) {
      sides = 2;
    } else {
      sides = 3;
    }
  } else {
    // general case: the far corner for dist1 and the near one for dist2
    // are picked per axis by the sign of the normal, as boxOnPlaneSide's
    // signbits cases do
    const s = tree.signbits[node];
    const nx = tree.plane[o], ny = tree.plane[o + 1], nz = tree.plane[o + 2];
    const dist1 = nx * ((s & 1) ? absmin[0] : absmax[0]) +
      ny * ((s & 2) ? absmin[1] : absmax[1]) +
      nz * ((s & 4) ? absmin[2] : absmax[2]);
    const dist2 = nx * ((s & 1) ? absmax[0] : absmin[0]) +
      ny * ((s & 2) ? absmax[1] : absmin[1]) +
      nz * ((s & 4) ? absmax[2] : absmin[2]);
    sides = 0;
    if (dist1 >= pdist) {
      sides = 1;
    }
    if (dist2 < pdist) {
      sides |= 2;
    }
  }

  // recurse down the contacted sides
  for (let side = 0; side < 2; side++) {
    if (!(sides & (1 << side))) {
      continue;
    }

    const c = tree.child[(node << 1) + side];
    if (c >= 0) {
      svFindTouchedLeafsFlat(ent, tree, c, absmin, absmax);
    } else {
      const leafIndex = ~c;
      if (tree.solid[leafIndex] === 1 || ent.numLeafs === 16) { // MAX_ENT_LEAFS
        continue;
      }

      // C: leafnum = leaf - sv.worldmodel->leafs - 1
      ent.leafnums[ent.numLeafs] = leafIndex - 1;
      ent.numLeafs++;
    }
  }
}

function svFindTouchedLeafsR(
  ent: Edict,
  node: MNode | MLeaf | null,
  absmin: Vec3Read,
  absmax: Vec3Read,
): void {
  if (node === null) {
    return;
  }

  if (node.contents === CONTENTS_SOLID) {
    return;
  }

  // add an efrag if the node is a leaf
  if (node.contents < 0) {
    if (ent.numLeafs === 16) { // MAX_ENT_LEAFS
      return;
    }

    // leaf = (mleaf_t *)node
    // C: leafnum = leaf - sv.worldmodel->leafs - 1
    // The -1 is because leafs[0] is the solid leaf and PVS bit 0 = leafs[1]
    const leafnum = ((node as MLeaf)._leafIndex !== undefined ?
      (node as MLeaf)._leafIndex :
      0) - 1;

    ent.leafnums[ent.numLeafs] = leafnum;
    ent.numLeafs++;
    return;
  }

  // NODE_MIXED
  const splitplane = (node as MNode).plane!;
  const sides = boxOnPlaneSide(absmin, absmax, splitplane);

  // recurse down the contacted sides
  if (sides & 1) {
    svFindTouchedLeafsR(ent, (node as MNode).children[0], absmin, absmax);
  }

  if (sides & 2) {
    svFindTouchedLeafsR(ent, (node as MNode).children[1], absmin, absmax);
  }
}

export function svLinkEdict(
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
  if (ent.v.modelindex && worldmodel && worldmodel.nodes) {
    const tree = svLeafTree(worldmodel);
    if (tree !== null) {
      svFindTouchedLeafsFlat(ent, tree, 0, ent.v.absmin, ent.v.absmax);
    } else {
      svFindTouchedLeafs(ent, worldmodel.nodes[0]);
    }
  }

  if (ent.v.solid === SOLID_NOT) {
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
  // We use _owner on the link to reference back to the edict (EDICT_FROM_AREA)
  (ent.area as AreaLink)._owner = ent;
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

// POINT TESTING IN HULLS

// Flattened hulls
//
// hull.clipnodes is an array of {planenum, children} objects and hull.planes an
// array of {normal, dist, type} objects. Walking them chases two pointers per
// node. The first time a hull is traced through, its tree is copied into typed
// arrays indexed by node number, with the plane resolved. The values are the
// same ones, so every distance comes out bit for bit as before. Brush models'
// clipnodes and planes are not changed once loaded. The box hull is the exception:
// svHullForBox writes its distances into boxFlat.dist directly.
class HullFlat {
  declare planes: PlaneLike[] | null;
  declare child0: Int32Array;
  declare child1: Int32Array;
  declare type: Int8Array;
  declare normal: Float32Array;
  declare dist: Float64Array;

  constructor(count: number) {
    this.planes = null;
    this.child0 = new Int32Array(count);
    this.child1 = new Int32Array(count);
    this.type = new Int8Array(count);
    this.normal = new Float32Array(count * 3);
    this.dist = new Float64Array(count);
  }
}

const hullFlats = new WeakMap<ClipNodeLike[], HullFlat>(); // clipnodes array -> HullFlat
const boxFlat = new HullFlat(6);

function hullFlatFill(
  f: HullFlat,
  hull: HullLike,
  i: number,
  node: ClipNodeLike,
): void {
  const plane = hull.planes![node.planenum];
  f.child0[i] = node.children[0];
  f.child1[i] = node.children[1];
  f.type[i] = plane.type;
  f.normal[i * 3] = plane.normal[0];
  f.normal[i * 3 + 1] = plane.normal[1];
  f.normal[i * 3 + 2] = plane.normal[2];
  f.dist[i] = plane.dist;
}

function hullFlat(hull: HullLike): HullFlat {
  const clipnodes = hull.clipnodes!;
  if (clipnodes === boxClipnodes) {
    return boxFlat;
  }

  let f = hullFlats.get(clipnodes);
  if (
    f !== undefined && f.planes === hull.planes &&
    f.child0.length === clipnodes.length
  ) {
    return f;
  }

  const count = clipnodes.length;
  f = new HullFlat(count);
  f.planes = hull.planes;
  for (let i = 0; i < count; i++) {
    const node = clipnodes[i];
    if (node === undefined || node === null) {
      continue; // not a node (unfilled slot); the bounds check rejects it
    }
    hullFlatFill(f, hull, i, node);
  }

  hullFlats.set(clipnodes, f);
  return f;
}

// svHullPointContents
function hullPointContents(
  f: HullFlat,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p: Vec3Read,
): number {
  const p0 = p[0], p1 = p[1], p2 = p[2];
  const type = f.type, dist = f.dist, normal = f.normal;

  while (num >= 0) {
    if (num < firstclipnode || num > lastclipnode) {
      sysError("SV_HullPointContents: bad node number");
    }

    const t = type[num];
    let d: number;
    if (t === 0) {
      d = p0 - dist[num];
    } else if (t === 1) {
      d = p1 - dist[num];
    } else if (t === 2) {
      d = p2 - dist[num];
    } else {
      d = normal[num * 3] * p0 + normal[num * 3 + 1] * p1 +
        normal[num * 3 + 2] * p2 - dist[num];
    }
    if (d < 0) {
      num = f.child1[num];
    } else {
      num = f.child0[num];
    }
  }

  return num;
}

/** @see WinQuake/world.c SV_HullPointContents */
export function svHullPointContents(
  hull: HullLike,
  num: number,
  p: Vec3Read,
): number {
  return hullPointContents(
    hullFlat(hull),
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p,
  );
}

export function svPointContents(world: World, p: Vec3Read): number {
  const worldmodel = world.source.worldmodel;
  if (!worldmodel || !worldmodel.hulls) {
    return CONTENTS_EMPTY;
  }

  let cont = svHullPointContents(worldmodel.hulls[0], 0, p);
  if (cont <= CONTENTS_CURRENT_0 && cont >= CONTENTS_CURRENT_DOWN) {
    cont = CONTENTS_WATER;
  }
  return cont;
}

const touchHullTrace = new Trace();
const contentsTrace = new Trace();

/**
 * The first linked entity with a negative `skin` that a box at `origin` is
 * inside: a ladder when `ladder`, otherwise a water, slime, lava or sky volume.
 * Returns its contents (currents as water), or null.
 */
function entityContentsInNode(
  world: World,
  node: AreaNode,
  origin: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  ladder: boolean,
): number | null {
  for (
    let l: AreaLink = node.solidEdicts.next;
    l !== node.solidEdicts;
    l = l.next
  ) {
    const touch = l._owner;
    if (touch === undefined) continue;
    const tf = touch._floatView;
    // fluids come from brush models only (QSS traces MOVE_NOMONSTERS)
    if (
      tf[EV_SKIN] >= 0 || tf[EV_SOLID] === SOLID_NOT ||
      (!ladder && tf[EV_SOLID] !== SOLID_BSP)
    ) {
      continue;
    }

    let contents = tf[EV_SKIN] | 0;
    if (contents <= CONTENTS_CURRENT_0 && contents >= CONTENTS_CURRENT_DOWN) {
      contents = CONTENTS_WATER;
    }
    if (
      ladder ?
        contents !== CONTENTS_LADDER :
        contents > CONTENTS_WATER || contents < CONTENTS_SKY
    ) {
      continue;
    }

    if (
      origin[0] + mins[0] > tf[EV_ABSMAX] ||
      origin[1] + mins[1] > tf[EV_ABSMAX + 1] ||
      origin[2] + mins[2] > tf[EV_ABSMAX + 2] ||
      origin[0] + maxs[0] < tf[EV_ABSMIN] ||
      origin[1] + maxs[1] < tf[EV_ABSMIN + 1] ||
      origin[2] + maxs[2] < tf[EV_ABSMIN + 2]
    ) {
      continue;
    }

    if (
      svClipMoveToEntity(
        world,
        touch,
        origin,
        mins,
        maxs,
        origin,
        contentsTrace,
      )
        .startsolid
    ) {
      return contents;
    }
  }

  if (node.axis === -1) return null;

  let found: number | null = null;
  if (origin[node.axis] + maxs[node.axis] > node.dist) {
    found = entityContentsInNode(
      world,
      node.children[0]!,
      origin,
      mins,
      maxs,
      ladder,
    );
  }
  if (found === null && origin[node.axis] + mins[node.axis] < node.dist) {
    found = entityContentsInNode(
      world,
      node.children[1]!,
      origin,
      mins,
      maxs,
      ladder,
    );
  }
  return found;
}

/**
 * The water, slime, lava or sky volume an entity's negative `skin` makes at
 * `p`, or null. Unlike QSS, a ladder volume isn't water (as FTEQW
 * SV_CheckWater, which counts only fluids).
 * @see Quakespasm-Spiked Quake/world.c SV_PointContentsAllBsps
 */
export function svEntityContents(world: World, p: Vec3Read): number | null {
  return entityContentsInNode(
    world,
    world.areanodes[0],
    p,
    vec3Origin,
    vec3Origin,
    false,
  );
}

/** Whether `ent`'s box is inside a ladder volume (skin CONTENTS_LADDER) */
export function inLadder(world: World, ent: Edict): boolean {
  return entityContentsInNode(
    world,
    world.areanodes[0],
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    true,
  ) !== null;
}

/**
 * This could be a lot more efficient... Returns the entity that has `ent`
 * stuck (the world when a trace names none), as Ironwail does, not always the
 * world as id's: sv_gameplayfix_elevators needs to know the pusher.
 * @see Ironwail Quake/world.c SV_TestEntityPosition
 */
export function svTestEntityPosition(world: World, ent: Edict): Edict | null {
  const trace = svMove(
    world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    ent.v.origin,
    ent.v.solid === SOLID_BSPTRIGGER ? MOVE_NOMONSTERS : 0,
    ent,
  );

  if (trace.startsolid) {
    return trace.ent ?? world.source.edicts![0];
  }

  return null;
}

// LINE TESTING IN HULLS

// 1/32 epsilon to keep floating point happy
export const DIST_EPSILON = 0.03125;

// svRecursiveHullCheck
//
// The C recurses for every branch; the cases that end in a tail call (both
// points on one side, passing the node) loop here instead.
function hullRecursiveCheck(
  f: HullFlat,
  firstclipnode: number,
  lastclipnode: number,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: Trace,
  depth: number,
): boolean {
  const type = f.type, dist = f.dist, normal = f.normal;

  while (true) {
    // check for empty
    if (num < 0) {
      if (num !== CONTENTS_SOLID) {
        trace.allsolid = false;
        if (num === CONTENTS_EMPTY) {
          trace.inopen = true;
        } else {
          trace.inwater = true;
        }
      } else {
        trace.startsolid = true;
      }

      return true; // empty
    }

    if (num < firstclipnode || num > lastclipnode) {
      sysError("SV_RecursiveHullCheck: bad node number");
    }

    // find the point distances
    const ty = type[num];
    const pd = dist[num];
    let t1: number, t2: number;
    if (ty < 3) {
      t1 = p1[ty] - pd;
      t2 = p2[ty] - pd;
    } else {
      const n0 = normal[num * 3],
        n1 = normal[num * 3 + 1],
        n2 = normal[num * 3 + 2];
      t1 = n0 * p1[0] + n1 * p1[1] + n2 * p1[2] - pd;
      t2 = n0 * p2[0] + n1 * p2[1] + n2 * p2[2] - pd;
    }

    if (t1 >= 0 && t2 >= 0) {
      num = f.child0[num];
      continue;
    }

    if (t1 < 0 && t2 < 0) {
      num = f.child1[num];
      continue;
    }

    // put the crosspoint DIST_EPSILON pixels on the near side
    let frac: number;
    if (t1 < 0) {
      frac = (t1 + DIST_EPSILON) / (t1 - t2);
    } else {
      frac = (t1 - DIST_EPSILON) / (t1 - t2);
    }
    if (frac < 0) {
      frac = 0;
    }
    if (frac > 1) {
      frac = 1;
    }

    let midf = p1f + (p2f - p1f) * frac;
    // Use pre-allocated scratch vector from pool (indexed by recursion depth)
    let mid = _hullMidPool[depth];
    if (mid == null) {
      mid = new Float32Array(3);
      _hullMidPool[depth] = mid;
    }
    mid[0] = p1[0] + frac * (p2[0] - p1[0]);
    mid[1] = p1[1] + frac * (p2[1] - p1[1]);
    mid[2] = p1[2] + frac * (p2[2] - p1[2]);

    const side = (t1 < 0) ? 1 : 0;
    const near = side === 0 ? f.child0[num] : f.child1[num];
    const far = side === 0 ? f.child1[num] : f.child0[num];

    // move up to the node
    if (
      !hullRecursiveCheck(
        f,
        firstclipnode,
        lastclipnode,
        near,
        p1f,
        midf,
        p1,
        mid,
        trace,
        depth + 1,
      )
    ) {
      return false;
    }

    if (
      hullPointContents(f, firstclipnode, lastclipnode, far, mid) !==
        CONTENTS_SOLID
    ) {
      // go past the node
      num = far;
      p1f = midf;
      p1 = mid;
      depth++;
      continue;
    }

    if (trace.allsolid) {
      return false; // never got out of the solid area
    }

    // the other side of the node is solid, this is the impact point
    if (side === 0) {
      trace.plane.normal[0] = normal[num * 3];
      trace.plane.normal[1] = normal[num * 3 + 1];
      trace.plane.normal[2] = normal[num * 3 + 2];
      trace.plane.dist = pd;
    } else {
      // VectorSubtract( vec3_origin, plane.normal, trace.plane.normal )
      trace.plane.normal[0] = 0 - normal[num * 3];
      trace.plane.normal[1] = 0 - normal[num * 3 + 1];
      trace.plane.normal[2] = 0 - normal[num * 3 + 2];
      trace.plane.dist = -pd;
    }

    while (
      hullPointContents(
        f,
        firstclipnode,
        lastclipnode,
        firstclipnode,
        mid,
      ) === CONTENTS_SOLID
    ) {
      // shouldn't really happen, but does occasionally
      frac -= 0.1;
      if (!(frac >= 0)) {
        if (frac < 0) {
          trace.fraction = midf;
          vectorCopy(mid, trace.endpos);
          conDPrintf("backup past 0\n");
          return false;
        }
        // Deviation (FTEQW's "nan in traceline"): a non-finite start or end
        // makes frac NaN, which C's frac < 0 never catches, so the loop ran
        // forever. Stop at the segment's start instead.
        trace.fraction = 0;
        vectorCopy(p1, trace.endpos);
        conDPrintf("nan in traceline\n");
        return false;
      }

      midf = p1f + (p2f - p1f) * frac;
      for (let i = 0; i < 3; i++) {
        mid[i] = p1[i] + frac * (p2[i] - p1[i]);
      }
    }

    trace.fraction = midf;
    vectorCopy(mid, trace.endpos);

    return false;
  }
}

/** @see WinQuake/world.c SV_RecursiveHullCheck */
export function svRecursiveHullCheck(
  hull: HullLike,
  num: number,
  p1f: number,
  p2f: number,
  p1: Vec3Read,
  p2: Vec3Read,
  trace: Trace,
  depth = 0,
): boolean {
  return hullRecursiveCheck(
    hullFlat(hull),
    hull.firstclipnode,
    hull.lastclipnode,
    num,
    p1f,
    p2f,
    p1,
    p2,
    trace,
    depth,
  );
}

// svClipMoveToEntity
//
// Handles selection or creation of a clipping hull, and offseting (and
// eventually rotation) of the end points
//
// C returns the trace_t by value. Here the caller passes the trace to fill
// in, so no Trace is allocated per entity clipped (Golden Rule #4).
const clipOffset = new Float32Array(3);
const clipStartL = new Float32Array(3);
const clipEndL = new Float32Array(3);

/** @see WinQuake/world.c SV_ClipMoveToEntity */
export function svClipMoveToEntity(
  world: World,
  ent: Edict,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  trace: Trace,
  origin: Vec3Read = ent.v.origin, // not in C: antilag.ts's rewound one
): Trace {
  // fill in a default trace (C: memset to 0, then these)
  trace.allsolid = true;
  trace.startsolid = false;
  trace.inopen = false;
  trace.inwater = false;
  trace.fraction = 1;
  vectorCopy(end, trace.endpos);
  trace.plane.normal[0] = 0;
  trace.plane.normal[1] = 0;
  trace.plane.normal[2] = 0;
  trace.plane.dist = 0;
  trace.ent = null;

  // get the clipping hull
  const offset = clipOffset;
  const hull = svHullForEntity(world, ent, mins, maxs, offset, origin);

  const startL = clipStartL;
  const endL = clipEndL;
  vectorSubtract(start, offset, startL);
  vectorSubtract(end, offset, endL);

  // trace a line through the apropriate clipping hull
  svRecursiveHullCheck(hull, hull.firstclipnode, 0, 1, startL, endL, trace);

  // fix trace up by the offset
  if (trace.fraction !== 1) {
    vectorAdd(trace.endpos, offset, trace.endpos);
  }

  // did we clip the move?
  if (trace.fraction < 1 || trace.startsolid) {
    trace.ent = ent;
  }

  return trace;
}

// Scratch trace for svClipToLinks. svMove never runs QuakeC, so it is not
// re-entered while this is in use.
const clipTouchTrace = new Trace();

// C's struct assignment ( a = b ) for trace_t
function traceCopy(src: Trace, dst: Trace): void {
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

/**
 * svClipToLinks' exact clip of one edict, at origin, and its keeping the
 * nearer trace. Not in C as a function: antilag.ts's rewound players are
 * clipped by it too (svClipToLagged).
 */
function svClipToTouch(
  touch: Edict,
  clip: MoveClip,
  origin: Vec3Read,
): void {
  const trace = clipTouchTrace;
  if ((touch._floatView[EV_FLAGS] | 0) & FL_MONSTER) {
    svClipMoveToEntity(
      clip.world,
      touch,
      clip.start,
      clip.mins2,
      clip.maxs2,
      clip.end,
      trace,
      origin,
    );
  } else {
    svClipMoveToEntity(
      clip.world,
      touch,
      clip.start,
      clip.mins,
      clip.maxs,
      clip.end,
      trace,
      origin,
    );
  }

  if (
    trace.allsolid || trace.startsolid || trace.fraction < clip.trace.fraction
  ) {
    trace.ent = touch;
    // C assigns the struct by value; copy out of the scratch trace
    if (clip.trace.startsolid) {
      traceCopy(trace, clip.trace);
      clip.trace.startsolid = true;
    } else {
      traceCopy(trace, clip.trace);
    }

    // Unreachable, as in world.c SV_ClipToLinks; kept to mirror the C.
    // deno-lint-ignore no-dupe-else-if
  } else if (trace.startsolid) {
    clip.trace.startsolid = true;
  }
}

/**
 * Not in id's: as Quakespasm-Spiked and FTEQW, a corpse and a slidebox, or two
 * corpses, pass through each other, unless pr_checkextension is 0. Missiles
 * and brush movers still hit corpses.
 * @see Quakespasm-Spiked Quake/world.c SV_ClipToLinks
 * @see FTEQW engine/server/world.c World_ClipToLinks
 */
function svCorpsePasses(passedict: Edict, touchSolid: number): boolean {
  const solid = passedict._floatView[EV_SOLID];
  return ((touchSolid === SOLID_CORPSE &&
    (solid === SOLID_SLIDEBOX || solid === SOLID_CORPSE)) ||
    (touchSolid === SOLID_SLIDEBOX && solid === SOLID_CORPSE)) &&
    worldDeps.pr_checkextension.value !== 0;
}

/**
 * Mins and maxs enclose the entire area swept by the move
 * @see WinQuake/world.c SV_ClipToLinks
 */
function svClipToLinks(node: AreaNode, clip: MoveClip): void {
  // entvars are read straight from the edicts' typed arrays, as in
  // svAreaTriggerEdicts
  const passedict = clip.passedict;
  const pf = passedict ? passedict._floatView : null;
  const boxmins = clip.boxmins;
  const boxmaxs = clip.boxmaxs;

  // touch linked edicts
  let l: AreaLink = node.solidEdicts.next;
  while (l !== node.solidEdicts) {
    const next = l.next;
    const touch = l._owner; // EDICT_FROM_AREA(l)
    if (touch === undefined) {
      l = next;
      continue;
    }

    // Not in C: antilag.ts clips these players itself, where they were
    if (touch.index <= clip.skipclients && touch.index > 0) {
      l = next;
      continue;
    }

    const tf = touch._floatView;
    const solid = tf[EV_SOLID];

    if (solid === SOLID_NOT) {
      l = next;
      continue;
    }

    if (touch === passedict) {
      l = next;
      continue;
    }

    // id's C calls Sys_Error: QuakeC set solid to SOLID_TRIGGER on a linked
    // solid without relinking it. Deviation (FTEQW World_ClipToLinks): skip
    // it by its current solid, so one QuakeC bug doesn't end a room.
    if (solid === SOLID_TRIGGER || solid === SOLID_BSPTRIGGER) {
      l = next;
      continue;
    }

    if (clip.type === MOVE_NOMONSTERS && solid !== SOLID_BSP) {
      l = next;
      continue;
    }

    if (
      boxmins[0] > tf[EV_ABSMAX] ||
      boxmins[1] > tf[EV_ABSMAX + 1] ||
      boxmins[2] > tf[EV_ABSMAX + 2] ||
      boxmaxs[0] < tf[EV_ABSMIN] ||
      boxmaxs[1] < tf[EV_ABSMIN + 1] ||
      boxmaxs[2] < tf[EV_ABSMIN + 2]
    ) {
      l = next;
      continue;
    }

    if (passedict && pf![EV_SIZE] && !tf[EV_SIZE]) {
      l = next;
      continue; // points never interact
    }

    // a water, ladder or other contents volume is moved through
    if (tf[EV_SKIN] < 0 && !brushBlocks(tf[EV_SKIN])) {
      l = next;
      continue;
    }

    if (passedict && svCorpsePasses(passedict, solid)) {
      l = next;
      continue;
    }

    // might intersect, so do an exact clip
    if (clip.trace.allsolid) {
      return;
    }

    if (passedict) {
      // don't clip against own missiles. As id, no zero test: an owner of 0
      // is the world, so a trace that ignores the world passes every entity
      // with no owner. FTEQW (World_Move) hits them instead.
      if (worldDeps.prProgToEdict(touch._intView[EV_OWNER]) === passedict) {
        l = next;
        continue;
      }

      // don't clip against owner
      const passOwner = passedict._intView[EV_OWNER];
      if (passOwner !== 0 && worldDeps.prProgToEdict(passOwner) === touch) {
        l = next;
        continue;
      }
    }

    svClipToTouch(touch, clip, touch.v.origin);

    l = next;
  }

  // recurse down both sides
  if (node.axis === -1) {
    return;
  }

  if (boxmaxs[node.axis] > node.dist) {
    svClipToLinks(node.children[0]!, clip);
  }
  if (boxmins[node.axis] < node.dist) {
    svClipToLinks(node.children[1]!, clip);
  }
}

/** @see WinQuake/world.c SV_MoveBounds */
function svMoveBounds(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  boxmins: Vec3Write,
  boxmaxs: Vec3Write,
): void {
  for (let i = 0; i < 3; i++) {
    if (end[i] > start[i]) {
      boxmins[i] = start[i] + mins[i] - 1;
      boxmaxs[i] = end[i] + maxs[i] + 1;
    } else {
      boxmins[i] = end[i] + mins[i] - 1;
      boxmaxs[i] = start[i] + maxs[i] + 1;
    }
  }
}

// svMove

// svMove never runs QuakeC, so one moveclip_t serves every call
const svMoveClip = new MoveClip();

export function svMove(
  world: World,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
): Trace {
  // C returns the trace by value, and callers keep it across later SV_Move
  // calls, so this one Trace is still new each call.
  return svMoveInto(
    world,
    start,
    mins,
    maxs,
    end,
    type,
    passedict,
    new Trace(),
  );
}

/**
 * svMove filling in a Trace the caller owns, for callers that finish with
 * the trace before their next svMove and before anything that can run QuakeC,
 * and so can reuse one scratch Trace instead of allocating one per move.
 */
export function svMoveInto(
  world: World,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
  trace: Trace,
): Trace {
  const clip = svMoveClip;

  // clip to world
  clip.world = world;
  clip.trace = svClipMoveToEntity(
    world,
    world.source.edicts![0],
    start,
    mins,
    maxs,
    end,
    trace,
  );

  clip.start = start;
  clip.end = end;
  clip.mins = mins;
  clip.maxs = maxs;
  clip.type = type;
  clip.passedict = passedict;

  if (type === MOVE_MISSILE) {
    for (let i = 0; i < 3; i++) {
      clip.mins2[i] = -15;
      clip.maxs2[i] = 15;
    }
  } else {
    vectorCopy(mins, clip.mins2);
    vectorCopy(maxs, clip.maxs2);
  }

  // create the bounding box of the entire move
  svMoveBounds(start, clip.mins2, clip.maxs2, end, clip.boxmins, clip.boxmaxs);

  // clip to entities
  svClipToLinks(world.areanodes[0], clip);

  return clip.trace;
}

/**
 * Not in C: SV_MoveInto with players 1 to count clipped at origins[n - 1]
 * instead of where they are, for antilag.ts. The rest of the world and
 * the edicts are clipped as svMoveInto does.
 */
export function svMoveLaggedInto(
  world: World,
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict | null,
  trace: Trace,
  origins: readonly Vec3Read[],
  count: number,
): Trace {
  const clip = svMoveClip;
  clip.skipclients = count;
  try {
    svMoveInto(world, start, mins, maxs, end, type, passedict, trace);
  } finally {
    clip.skipclients = 0;
  }
  svClipToLagged(clip, origins, count);
  return clip.trace;
}

/** svClipToLinks' tests for players 1 to count, at origins[n - 1] */
function svClipToLagged(
  clip: MoveClip,
  origins: readonly Vec3Read[],
  count: number,
): void {
  const passedict = clip.passedict;
  const boxmins = clip.boxmins;
  const boxmaxs = clip.boxmaxs;
  const edicts = clip.world.source.edicts!;
  for (let n = 1; n <= count; n++) {
    const touch = edicts[n];
    if (touch === undefined || touch.free) continue;
    // only what svClipToLinks would have found linked
    const area = touch.area;
    if (area.prev === null || area.prev === area) continue;
    const tf = touch._floatView;
    const solid = tf[EV_SOLID];
    if (
      solid === SOLID_NOT || solid === SOLID_TRIGGER ||
      solid === SOLID_BSPTRIGGER || !brushBlocks(tf[EV_SKIN])
    ) {
      continue;
    }
    if (touch === passedict) continue;
    if (clip.type === MOVE_NOMONSTERS && solid !== SOLID_BSP) continue;

    // its absmin and absmax at the origin, as svLinkEdict sets them
    const origin = origins[n - 1];
    const mins = touch.v.mins;
    const maxs = touch.v.maxs;
    let outside = false;
    for (let i = 0; i < 3; i++) {
      if (
        boxmins[i] > origin[i] + maxs[i] + 1 ||
        boxmaxs[i] < origin[i] + mins[i] - 1
      ) {
        outside = true;
        break;
      }
    }
    if (outside) continue;

    if (passedict && passedict._floatView[EV_SIZE] && !tf[EV_SIZE]) {
      continue; // points never interact
    }

    if (passedict && svCorpsePasses(passedict, solid)) continue;

    if (clip.trace.allsolid) {
      return;
    }

    if (passedict) {
      // as svClipToLinks
      if (worldDeps.prProgToEdict(touch._intView[EV_OWNER]) === passedict) {
        continue;
      }
      const passOwner = passedict._intView[EV_OWNER];
      if (passOwner !== 0 && worldDeps.prProgToEdict(passOwner) === touch) {
        continue;
      }
    }

    svClipToTouch(touch, clip, origin);
  }
}

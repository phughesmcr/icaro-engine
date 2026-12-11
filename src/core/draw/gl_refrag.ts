// Origin: WinQuake/gl_refrag.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_refrag.c
// entity fragment functions

import { CONTENTS_SOLID } from "../model/bspfile.ts";
import { Efrag, type Entity, ENTSCALE_DECODE } from "../common/engine_defs.ts";
import type { MLeaf, MNode, Model, MPlane } from "../model/mod_types.ts";

// ENTITY FRAGMENT FUNCTIONS

/** @see WinQuake/gl_refrag.c r_pefragtopnode */
let rPefragtopnode: MNode | null = null;
let lastlink: Efrag | null = null;
const rEmins = new Float32Array(3);
const rEmaxs = new Float32Array(3);

/** The parts of the client's cl the efrag code reads and writes */
export interface EfragClientState {
  readonly worldmodel: Model | null;
  /** @see WinQuake/client.h client_state_t.free_efrags */
  freeEfrags: Efrag | null;
}

/** The client state, set once by rEfragInit; efrags are skipped until then */
let _cl: EfragClientState | null = null;
export function rEfragInit(cl: EfragClientState): void {
  _cl = cl;
}

/**
 * Returns 1 if box is entirely on front side of plane,
 * 2 if entirely on back side, or 3 if crossing the plane
 */
function BOX_ON_PLANE_SIDE(
  emins: Float32Array,
  emaxs: Float32Array,
  p: MPlane,
) {
  const normal = p.normal;
  const dist = p.dist;

  // Fast axial cases
  if (p.type < 3) {
    if (dist <= emins[p.type]) {
      return 1;
    }
    if (dist >= emaxs[p.type]) {
      return 2;
    }
    return 3;
  }

  // General case
  let dist1, dist2;

  switch (p.signbits) {
    case 0:
      dist1 = normal[0] * emaxs[0] + normal[1] * emaxs[1] +
        normal[2] * emaxs[2];
      dist2 = normal[0] * emins[0] + normal[1] * emins[1] +
        normal[2] * emins[2];
      break;
    case 1:
      dist1 = normal[0] * emins[0] + normal[1] * emaxs[1] +
        normal[2] * emaxs[2];
      dist2 = normal[0] * emaxs[0] + normal[1] * emins[1] +
        normal[2] * emins[2];
      break;
    case 2:
      dist1 = normal[0] * emaxs[0] + normal[1] * emins[1] +
        normal[2] * emaxs[2];
      dist2 = normal[0] * emins[0] + normal[1] * emaxs[1] +
        normal[2] * emins[2];
      break;
    case 3:
      dist1 = normal[0] * emins[0] + normal[1] * emins[1] +
        normal[2] * emaxs[2];
      dist2 = normal[0] * emaxs[0] + normal[1] * emaxs[1] +
        normal[2] * emins[2];
      break;
    case 4:
      dist1 = normal[0] * emaxs[0] + normal[1] * emaxs[1] +
        normal[2] * emins[2];
      dist2 = normal[0] * emins[0] + normal[1] * emins[1] +
        normal[2] * emaxs[2];
      break;
    case 5:
      dist1 = normal[0] * emins[0] + normal[1] * emaxs[1] +
        normal[2] * emins[2];
      dist2 = normal[0] * emaxs[0] + normal[1] * emins[1] +
        normal[2] * emaxs[2];
      break;
    case 6:
      dist1 = normal[0] * emaxs[0] + normal[1] * emins[1] +
        normal[2] * emins[2];
      dist2 = normal[0] * emins[0] + normal[1] * emaxs[1] +
        normal[2] * emaxs[2];
      break;
    case 7:
      dist1 = normal[0] * emins[0] + normal[1] * emins[1] +
        normal[2] * emins[2];
      dist2 = normal[0] * emaxs[0] + normal[1] * emaxs[1] +
        normal[2] * emaxs[2];
      break;
    default:
      dist1 = dist2 = 0; // shut up compiler
      break;
  }

  let sides = 0;
  if (dist1 >= dist) sides = 1;
  if (dist2 < dist) sides |= 2;

  return sides;
}

/**
 * gl_rmisc.c R_NewMap: "clear out efrags in case the level hasn't been
 * reloaded". Split out so a client with no renderer (the headless host) still
 * clears them: modForName keeps the world model across a reload of the same
 * map, and a leaf list left pointing at efrags clClearState has recycled
 * could link an efrag to itself.
 */
export function rClearLeafEfrags(
  worldmodel: Model | null | undefined,
): void {
  if (worldmodel === null || worldmodel === undefined) return;
  if (worldmodel.leafs === null || worldmodel.leafs === undefined) return;
  for (let i = 0; i < worldmodel.numleafs; i++) {
    worldmodel.leafs[i].efrags = null;
  }
}

/**
 * Call when removing an object from the world or moving it to another position
 * @see WinQuake/gl_refrag.c R_RemoveEfrags
 */
export function rRemoveEfrags(ent: Entity): void {
  if (_cl == null) return;

  let ef = ent.efrag;

  while (ef != null) {
    // Remove from leaf's efrag list
    const leaf = ef.leaf;
    if (leaf != null && leaf.efrags != null) {
      if (leaf.efrags === ef) {
        leaf.efrags = ef.leafnext;
      } else {
        let prev: Efrag | null = leaf.efrags;
        while (prev != null && prev.leafnext !== ef) {
          prev = prev.leafnext;
        }

        if (prev != null) {
          prev.leafnext = ef.leafnext;
        }
      }
    }

    const old = ef;
    ef = ef.entnext;

    // Put it on the free list
    old.entnext = _cl.freeEfrags;
    _cl.freeEfrags = old;
  }

  ent.efrag = null;
}

// rGetEfrag
//
// Deliberate deviation, from QuakeSpasm (gl_refrag.c R_GetEfrag): id stops
// with "Too many efrags!" once its MAX_EFRAGS pool is used up. With
// MAX_STATIC_ENTITIES raised to 4096, grow the free list in batches instead.
// clClearState rebuilds the free list from clEfrags only, so the extra
// efrags last until the next map, as QuakeSpasm's hunk allocations do.
const EXTRA_EFRAGS = 128;

/** @see QuakeSpasm Quake/gl_refrag.c R_GetEfrag */
function rGetEfrag(cl: EfragClientState): Efrag {
  let ef = cl.freeEfrags;
  if (ef === null) {
    ef = new Efrag();
    for (let i = 1; i < EXTRA_EFRAGS; i++) {
      const next = new Efrag();
      next.entnext = ef;
      ef = next;
    }
  }

  cl.freeEfrags = ef.entnext;
  return ef;
}

// C's r_addent global is the ent parameter here, and the client state rides along
/** @see WinQuake/gl_refrag.c R_SplitEntityOnNode */
function rSplitEntityOnNode(
  node: MNode | MLeaf | null,
  ent: Entity,
  cl: EfragClientState,
): void {
  if (node == null) return;
  if (node.contents === CONTENTS_SOLID) return;

  // Add an efrag if the node is a leaf
  if (node.contents < 0) {
    if (rPefragtopnode == null) {
      rPefragtopnode = node as MNode; // C stores the leaf as an mnode_t *
    }

    const leaf = node as MLeaf; // contents < 0: a leaf (C casts too)

    // Grab an efrag off the free list
    const ef = rGetEfrag(cl);

    ef.entity = ent;

    // Add the entity link
    if (lastlink != null) {
      lastlink.entnext = ef;
    } else {
      ent.efrag = ef;
    }

    lastlink = ef;
    ef.entnext = null;

    // Set the leaf links
    ef.leaf = leaf;
    ef.leafnext = leaf.efrags;
    leaf.efrags = ef;

    return;
  }

  // NODE_MIXED - recurse down the contacted sides
  const splitplane = (node as MNode).plane!; // a node has a plane
  const sides = BOX_ON_PLANE_SIDE(rEmins, rEmaxs, splitplane);

  if (sides === 3) {
    // Split on this plane
    if (rPefragtopnode == null) {
      rPefragtopnode = node as MNode;
    }
  }

  // Recurse down the contacted sides
  if (sides & 1) {
    rSplitEntityOnNode((node as MNode).children[0], ent, cl);
  }

  if (sides & 2) {
    rSplitEntityOnNode((node as MNode).children[1], ent, cl);
  }
}

/** @see WinQuake/gl_refrag.c R_AddEfrags */
export function rAddEfrags(ent: Entity): void {
  const cl = _cl;
  if (cl === null) return;
  // undefined too: a model index past cl.modelPrecache, as a bad message sends
  if (ent.model === null || ent.model === undefined) return;

  // Initialize the entity's efrag chain
  lastlink = null;
  rPefragtopnode = null;

  const entmodel = ent.model;

  // QuakeSpasm gl_refrag.c: the bounds times ENTSCALE_DECODE(ent->scale)
  const scalefactor = ENTSCALE_DECODE(ent.scale);
  for (let i = 0; i < 3; i++) {
    rEmins[i] = ent.origin[i] + scalefactor * entmodel.mins[i];
    rEmaxs[i] = ent.origin[i] + scalefactor * entmodel.maxs[i];
  }

  // undefined too: cl.modelPrecache[1] when the server sent no models
  const worldmodel = cl.worldmodel;
  if (
    worldmodel !== null && worldmodel !== undefined && worldmodel.nodes !== null
  ) {
    rSplitEntityOnNode(worldmodel.nodes[0], ent, cl);
  }

  ent.topnode = rPefragtopnode;
}

/**
 * Add efrags to the visible entity list
 * @see WinQuake/gl_refrag.c R_StoreEfrags
 */
export function rStoreEfrags(
  ppefrag: Efrag | null,
  clVisedicts: (Entity | null)[],
  clNumvisedicts: number,
  MAX_VISEDICTS: number,
  rFrameCount: number,
): number {
  let pefrag = ppefrag;

  while (pefrag != null) {
    const pent = pefrag.entity!; // an efrag on a leaf has its entity

    const clmodel = pent.model;

    if (
      clmodel != null && pent.visframe !== rFrameCount &&
      clNumvisedicts < MAX_VISEDICTS
    ) {
      // QSS: a model its r_effect replaces is only its particles
      // (clEmitStatics sets the flag, and goes by visframe)
      if (!pent.replacedByEffect) {
        clVisedicts[clNumvisedicts] = pent;
        clNumvisedicts++;
      }

      // Mark that we've recorded this entity for this frame
      pent.visframe = rFrameCount;
    }

    pefrag = pefrag.leafnext;
  }

  return clNumvisedicts;
}

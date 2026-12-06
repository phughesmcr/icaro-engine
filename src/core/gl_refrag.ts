// Origin: WinQuake/gl_refrag.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_refrag.c
// entity fragment functions

import { CONTENTS_SOLID } from "./bspfile.ts";
import { efrag_t, type entity_t, ENTSCALE_DECODE } from "./engine_defs.ts";
import type { mleaf_t, mnode_t, model_t, mplane_t } from "./model/mod_types.ts";

// ENTITY FRAGMENT FUNCTIONS

let r_pefragtopnode: mnode_t | null = null;
let lastlink: efrag_t | null = null;
const r_emins = new Float32Array(3);
const r_emaxs = new Float32Array(3);
let r_addent: entity_t | null = null;

/** The parts of the client's cl the efrag code reads and writes */
export interface EfragClientState {
  readonly worldmodel: model_t | null;
  free_efrags: efrag_t | null;
}

/** What R_Efrag_SetExternals takes */
export interface EfragExternals {
  cl?: EfragClientState;
}

// External references (set via setters)
let _cl: EfragClientState | null = null;

export function R_Efrag_SetExternals(externals: EfragExternals) {
  if (externals.cl) _cl = externals.cl;
}

/**
 * Returns 1 if box is entirely on front side of plane,
 * 2 if entirely on back side, or 3 if crossing the plane
 */
function BOX_ON_PLANE_SIDE(
  emins: Float32Array,
  emaxs: Float32Array,
  p: mplane_t,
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
 * clears them: Mod_ForName keeps the world model across a reload of the same
 * map, and a leaf list left pointing at efrags CL_ClearState has recycled
 * could link an efrag to itself.
 */
export function R_ClearLeafEfrags(worldmodel: model_t | null | undefined) {
  if (worldmodel === null || worldmodel === undefined) return;
  if (worldmodel.leafs === null || worldmodel.leafs === undefined) return;
  for (let i = 0; i < worldmodel.numleafs; i++) {
    worldmodel.leafs[i].efrags = null;
  }
}

/**
 * Call when removing an object from the world or moving it to another position
 */
export function R_RemoveEfrags(ent: entity_t) {
  if (_cl == null) return;

  let ef = ent.efrag;

  while (ef != null) {
    // Remove from leaf's efrag list
    const leaf = ef.leaf;
    if (leaf != null && leaf.efrags != null) {
      if (leaf.efrags === ef) {
        leaf.efrags = ef.leafnext;
      } else {
        let prev: efrag_t | null = leaf.efrags;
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
    old.entnext = _cl.free_efrags;
    _cl.free_efrags = old;
  }

  ent.efrag = null;
}

// R_GetEfrag
//
// Deliberate deviation, from QuakeSpasm (gl_refrag.c R_GetEfrag): id stops
// with "Too many efrags!" once its MAX_EFRAGS pool is used up. With
// MAX_STATIC_ENTITIES raised to 4096, grow the free list in batches instead.
// CL_ClearState rebuilds the free list from cl_efrags only, so the extra
// efrags last until the next map, as QuakeSpasm's hunk allocations do.
const EXTRA_EFRAGS = 128;

// _cl is read unchecked: R_AddEfrags, the only caller, returns while it is null
function R_GetEfrag() {
  if (_cl!.free_efrags === null) {
    let head: efrag_t | null = null;
    for (let i = 0; i < EXTRA_EFRAGS; i++) {
      const ef = new efrag_t();
      ef.entnext = head;
      head = ef;
    }

    _cl!.free_efrags = head;
  }

  const ef = _cl!.free_efrags!; // refilled above when empty
  _cl!.free_efrags = ef.entnext;
  return ef;
}

function R_SplitEntityOnNode(node: mnode_t | mleaf_t | null) {
  if (node == null) return;
  if (node.contents === CONTENTS_SOLID) return;

  // Add an efrag if the node is a leaf
  if (node.contents < 0) {
    if (r_pefragtopnode == null) {
      r_pefragtopnode = node as mnode_t; // C stores the leaf as an mnode_t *
    }

    const leaf = node as mleaf_t; // contents < 0: a leaf (C casts too)

    // Grab an efrag off the free list
    const ef = R_GetEfrag();

    ef.entity = r_addent;

    // Add the entity link
    if (lastlink != null) {
      lastlink.entnext = ef;
    } else {
      r_addent!.efrag = ef; // set by R_AddEfrags before the walk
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
  const splitplane = (node as mnode_t).plane!; // a node has a plane
  const sides = BOX_ON_PLANE_SIDE(r_emins, r_emaxs, splitplane);

  if (sides === 3) {
    // Split on this plane
    if (r_pefragtopnode == null) {
      r_pefragtopnode = node as mnode_t;
    }
  }

  // Recurse down the contacted sides
  if (sides & 1) {
    R_SplitEntityOnNode((node as mnode_t).children[0]);
  }

  if (sides & 2) {
    R_SplitEntityOnNode((node as mnode_t).children[1]);
  }
}

export function R_AddEfrags(ent: entity_t) {
  if (_cl == null) return;
  if (ent.model == null) return;

  r_addent = ent;

  // Initialize the entity's efrag chain
  lastlink = null;
  r_pefragtopnode = null;

  const entmodel = ent.model;

  // QuakeSpasm gl_refrag.c: the bounds times ENTSCALE_DECODE(ent->scale)
  const scalefactor = ENTSCALE_DECODE(ent.scale);
  for (let i = 0; i < 3; i++) {
    r_emins[i] = ent.origin[i] + scalefactor * entmodel.mins[i];
    r_emaxs[i] = ent.origin[i] + scalefactor * entmodel.maxs[i];
  }

  if (_cl.worldmodel != null && _cl.worldmodel.nodes != null) {
    R_SplitEntityOnNode(_cl.worldmodel.nodes[0]);
  }

  ent.topnode = r_pefragtopnode;
}

/** Add efrags to the visible entity list */
export function R_StoreEfrags(
  ppefrag: efrag_t | null,
  cl_visedicts: (entity_t | null)[],
  cl_numvisedicts: number,
  MAX_VISEDICTS: number,
  r_framecount: number,
) {
  let pefrag = ppefrag;

  while (pefrag != null) {
    const pent = pefrag.entity!; // an efrag on a leaf has its entity

    const clmodel = pent.model;

    if (
      clmodel != null && pent.visframe !== r_framecount &&
      cl_numvisedicts < MAX_VISEDICTS
    ) {
      cl_visedicts[cl_numvisedicts] = pent;
      cl_numvisedicts++;

      // Mark that we've recorded this entity for this frame
      pent.visframe = r_framecount;
    }

    pefrag = pefrag.leafnext;
  }

  return cl_numvisedicts;
}

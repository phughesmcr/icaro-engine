// Origin: WinQuake/gl_refrag.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_refrag.c
// entity fragment functions

import { PScript_ReplacesModel } from "../client/part_script.ts";
import { CONTENTS_SOLID } from "../model/bspfile.ts";
import { Efrag, type Entity, ENTSCALE_DECODE } from "../common/engine_defs.ts";
import type {
  mleaf_t,
  mnode_t,
  model_t,
  mplane_t,
} from "../model/mod_types.ts";

// ENTITY FRAGMENT FUNCTIONS

let r_pefragtopnode: mnode_t | null = null;
let lastlink: Efrag | null = null;
const r_emins = new Float32Array(3);
const r_emaxs = new Float32Array(3);

/** The parts of the client's cl the efrag code reads and writes */
export interface EfragClientState {
  readonly worldmodel: model_t | null;
  free_efrags: Efrag | null;
}

/** The client state, set once by R_Efrag_Init; efrags are skipped until then */
let _cl: EfragClientState | null = null;
export function R_Efrag_Init(cl: EfragClientState): void {
  _cl = cl;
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
export function R_ClearLeafEfrags(
  worldmodel: model_t | null | undefined,
): void {
  if (worldmodel === null || worldmodel === undefined) return;
  if (worldmodel.leafs === null || worldmodel.leafs === undefined) return;
  for (let i = 0; i < worldmodel.numleafs; i++) {
    worldmodel.leafs[i].efrags = null;
  }
}

/**
 * Call when removing an object from the world or moving it to another position
 */
export function R_RemoveEfrags(ent: Entity): void {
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

function R_GetEfrag(cl: EfragClientState): Efrag {
  let ef = cl.free_efrags;
  if (ef === null) {
    ef = new Efrag();
    for (let i = 1; i < EXTRA_EFRAGS; i++) {
      const next = new Efrag();
      next.entnext = ef;
      ef = next;
    }
  }

  cl.free_efrags = ef.entnext;
  return ef;
}

// C's r_addent global is the ent parameter here, and the client state rides along
function R_SplitEntityOnNode(
  node: mnode_t | mleaf_t | null,
  ent: Entity,
  cl: EfragClientState,
): void {
  if (node == null) return;
  if (node.contents === CONTENTS_SOLID) return;

  // Add an efrag if the node is a leaf
  if (node.contents < 0) {
    if (r_pefragtopnode == null) {
      r_pefragtopnode = node as mnode_t; // C stores the leaf as an mnode_t *
    }

    const leaf = node as mleaf_t; // contents < 0: a leaf (C casts too)

    // Grab an efrag off the free list
    const ef = R_GetEfrag(cl);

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
    R_SplitEntityOnNode((node as mnode_t).children[0], ent, cl);
  }

  if (sides & 2) {
    R_SplitEntityOnNode((node as mnode_t).children[1], ent, cl);
  }
}

export function R_AddEfrags(ent: Entity): void {
  const cl = _cl;
  if (cl === null) return;
  // undefined too: a model index past cl.model_precache, as a bad message sends
  if (ent.model === null || ent.model === undefined) return;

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

  // undefined too: cl.model_precache[1] when the server sent no models
  const worldmodel = cl.worldmodel;
  if (
    worldmodel !== null && worldmodel !== undefined && worldmodel.nodes !== null
  ) {
    R_SplitEntityOnNode(worldmodel.nodes[0], ent, cl);
  }

  ent.topnode = r_pefragtopnode;
}

/** Add efrags to the visible entity list */
export function R_StoreEfrags(
  ppefrag: Efrag | null,
  cl_visedicts: (Entity | null)[],
  cl_numvisedicts: number,
  MAX_VISEDICTS: number,
  r_framecount: number,
): number {
  let pefrag = ppefrag;

  while (pefrag != null) {
    const pent = pefrag.entity!; // an efrag on a leaf has its entity

    const clmodel = pent.model;

    if (
      clmodel != null && pent.visframe !== r_framecount &&
      cl_numvisedicts < MAX_VISEDICTS
    ) {
      // QSS: a model its r_effect replaces is only its particles
      // (CL_EmitStatics goes by visframe)
      if (!PScript_ReplacesModel(clmodel.name, pent.emiteffectnum)) {
        cl_visedicts[cl_numvisedicts] = pent;
        cl_numvisedicts++;
      }

      // Mark that we've recorded this entity for this frame
      pent.visframe = r_framecount;
    }

    pefrag = pefrag.leafnext;
  }

  return cl_numvisedicts;
}

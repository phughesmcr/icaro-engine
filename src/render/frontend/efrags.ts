// Origin: WinQuake/gl_refrag.c; WinQuake/gl_rmisc.c; QuakeSpasm Quake/gl_refrag.c
// entity fragment functions

import { CONTENTS_SOLID } from "../../sim/model/bspfile.ts";
import { entScaleDecode } from "../../sim/limits.ts";
import { Efrag, type Entity } from "../../sim/entity_types.ts";
import { boxOnNodeSide } from "../../sim/mathlib.ts";
import type { Model } from "../../sim/model/types.ts";

// ENTITY FRAGMENT FUNCTIONS

let lastlink: Efrag | null = null;
const rEmins = new Float32Array(3);
const rEmaxs = new Float32Array(3);

/** The parts of the client's cl the efrag code reads and writes */
interface EfragClientState {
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
  if (worldmodel.leafs === null) return;
  worldmodel.leafs.efrags = null;
}

/**
 * Call when removing an object from the world or moving it to another position
 * @see WinQuake/gl_refrag.c R_RemoveEfrags
 */
export function rRemoveEfrags(ent: Entity): void {
  if (_cl == null) return;

  const world = _cl.worldmodel;
  const heads = world === null || world === undefined || world.leafs === null ?
    null :
    world.leafs.efrags;
  let ef = ent.efrag;

  while (ef != null) {
    // Remove from leaf's efrag list
    const leaf = ef.leaf;
    if (leaf >= 0 && heads !== null) {
      if (heads[leaf] === ef) {
        heads[leaf] = ef.leafnext;
      } else {
        let prev = heads[leaf];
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
// no limit on static entities, grow the free list in batches instead.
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

/**
 * Links `ent` to the leafs its box touches at or below `node` (a child number:
 * `~leaf` when negative). C's r_addent global is the ent parameter.
 *
 * Not kept: the C's r_pefragtopnode, the first node that splits the entity,
 * which only its software renderer reads.
 * @see WinQuake/gl_refrag.c R_SplitEntityOnNode
 */
function rSplitEntityOnNode(
  world: Model,
  node: number,
  ent: Entity,
  cl: EfragClientState,
): void {
  // rAddEfrags checked that the world has both
  const nodes = world.nodes!;
  const leafs = world.leafs!;

  // Add an efrag if the node is a leaf
  if (node < 0) {
    const leaf = ~node;
    if (leafs.contents[leaf] === CONTENTS_SOLID) return;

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
    if (leafs.efrags === null) {
      leafs.efrags = new Array<Efrag | null>(leafs.length).fill(null);
    }
    ef.leaf = leaf;
    ef.leafnext = leafs.efrags[leaf];
    leafs.efrags[leaf] = ef;

    return;
  }

  // NODE_MIXED - recurse down the contacted sides
  const sides = boxOnNodeSide(rEmins, rEmaxs, nodes, node);
  if ((sides & 1) !== 0) {
    rSplitEntityOnNode(world, nodes.children[node * 2], ent, cl);
  }
  if ((sides & 2) !== 0) {
    rSplitEntityOnNode(world, nodes.children[node * 2 + 1], ent, cl);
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

  const entmodel = ent.model;

  // QuakeSpasm gl_refrag.c: the bounds times ENTSCALE_DECODE(ent->scale)
  const scalefactor = entScaleDecode(ent.scale);
  for (let i = 0; i < 3; i++) {
    rEmins[i] = ent.origin[i] + scalefactor * entmodel.mins[i];
    rEmaxs[i] = ent.origin[i] + scalefactor * entmodel.maxs[i];
  }

  // undefined too: cl.modelPrecache[1] when the server sent no models
  const worldmodel = cl.worldmodel;
  if (
    worldmodel !== null && worldmodel !== undefined &&
    worldmodel.nodes !== null && worldmodel.leafs !== null
  ) {
    rSplitEntityOnNode(worldmodel, 0, ent, cl);
  }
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

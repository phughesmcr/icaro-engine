// Origin: WinQuake/pr_cmds.c
// checkclient: the client a monster may see, found through the PVS and remembered for a while.

import { type Model } from "../../sim/model/types.ts";
import { type NodeTable } from "../../sim/model/types_brush.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import {
  prBuiltinEdict,
  prEdictNum,
  prEdicts,
  prReturnEdict,
} from "../../vm/edict_mem.ts";
import { prGlobalStruct } from "../../vm/progs.ts";
import { svs, svServer } from "../state.ts";
import { vectorAdd } from "../../sim/mathlib.ts";

// pfCheckclient
//
// Returns a client (or object that has a client enemy) that would be a
// valid target.
let checkpvs: Uint8Array | null = null;

// Reused by the builtins, which QuakeC calls many times a frame. None of these
// builtins runs QuakeC while its scratch is live.
const newcheckOrg = new Float32Array(3);
const checkclientView = new Float32Array(3);

// The last leaf found for each entity's view point, by entity number: a
// monster standing still asks about the same point every frame. A slot holds
// x, y, z and the leaf number; NaN never matches, so an empty slot misses.
let leafmemoKey = new Float32Array(0);

let leafmemoLeaf = new Int32Array(0);

let leafmemoNodes: NodeTable | null = null; // of the map the memo's leafs are in

/** `modPointInLeaf( p, model )`, remembering the answer for entnum */
export function pfLeafIndexForPoint(
  p: ArrayLike<number>,
  model: Model,
  entnum: number,
): number {
  if (model.nodes !== leafmemoNodes) {
    leafmemoNodes = model.nodes;
    leafmemoKey.fill(NaN);
  }

  if (entnum >= leafmemoLeaf.length) {
    const size = Math.max(entnum + 1, leafmemoLeaf.length * 2, 256);
    leafmemoKey = new Float32Array(size * 3).fill(NaN);
    leafmemoLeaf = new Int32Array(size);
  }

  const k = entnum * 3;
  const key = leafmemoKey;
  if (key[k] !== p[0] || key[k + 1] !== p[1] || key[k + 2] !== p[2]) {
    key[k] = p[0];
    key[k + 1] = p[1];
    key[k + 2] = p[2];
    leafmemoLeaf[entnum] = modPointInLeaf(p, model);
  }
  return leafmemoLeaf[entnum];
}

/** @see WinQuake/pr_cmds.c PF_newcheckclient */
function pfNewcheckclient(check: number): number {
  // cycle to the next one
  if (check < 1) {
    check = 1;
  }
  if (check > svs.maxclients) {
    check = svs.maxclients;
  }

  let i;
  if (check === svs.maxclients) {
    i = 1;
  } else {
    i = check + 1;
  }

  let ent;
  for (;; i++) {
    if (i === svs.maxclients + 1) {
      i = 1;
    }

    ent = prEdictNum(i);

    if (i === check) {
      break; // didn't find anything else
    }

    if (ent.free) {
      continue;
    }
    if (ent.v.health <= 0) {
      continue;
    }
    if ((ent.v.flags | 0) & 128) { // FL_NOTARGET
      continue;
    }

    // anything that is a client, or has a client as an enemy
    break;
  }

  // get the PVS for the entity
  const worldmodel = svServer().worldmodel;
  if (worldmodel !== null) {
    const org = newcheckOrg;
    vectorAdd(ent.v.origin, ent.v.view_ofs, org);
    const leaf = modPointInLeaf(org, worldmodel);
    const pvs = modLeafPVS(leaf, worldmodel);
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (!checkpvs || checkpvs.length < numBytes) {
      checkpvs = new Uint8Array(numBytes);
    }
    checkpvs.set(pvs.subarray(0, numBytes));
  }

  return i;
}

/** @see WinQuake/pr_cmds.c PF_checkclient */
export function pfCheckclient(): void {
  const sv = svServer();

  // find a new check if on a new frame
  if (sv.time - sv.lastchecktime >= 0.1) {
    sv.lastcheck = pfNewcheckclient(
      sv.lastcheck,
    );
    sv.lastchecktime = sv.time;
  }

  // return check if it might be visible
  const ent = prEdictNum(sv.lastcheck);
  if (ent.free || ent.v.health <= 0) {
    prReturnEdict(prEdicts()[0]);
    return;
  }

  // if current entity can't possibly see the check entity, return 0
  if (sv.worldmodel !== null && checkpvs) {
    const self = prBuiltinEdict(prGlobalStruct().self);
    const view = checkclientView;
    vectorAdd(self.v.origin, self.v.view_ofs, view);
    const l = pfLeafIndexForPoint(view, sv.worldmodel, self.index) -
      1;
    if (l < 0 || !(checkpvs[l >> 3] & (1 << (l & 7)))) {
      prReturnEdict(prEdicts()[0]);
      return;
    }
  }

  // might be able to see it
  prReturnEdict(ent);
}

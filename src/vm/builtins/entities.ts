// Origin: Quakespasm-Spiked Quake/pr_ext.c
/**
 * The entity builtins that need only the VM's edicts, shared by the server's
 * and the client's tables: `findfloat`, `findflags` and the `findchain`
 * family, over edict_find.ts's searches, and `copyentity`'s copy of the fields.
 *
 * @module
 */

import { conDPrintf, conWarning } from "../../console/print.ts";
import { prGlobalString } from "../progs_strings.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import { modPointInLeaf } from "../../sim/model/load.ts";
import type { Model } from "../../sim/model/types.ts";
import { edAlloc } from "../edict.ts";
import { edFindFlags, edFindFloat, edFindString } from "../edict_find.ts";
import {
  type Edict,
  MAX_ENT_LEAFS,
  prEdictNum,
  prEdicts,
  prEdictToProg,
  prGlobalEdict,
  prReturnEdict,
} from "../edict_mem.ts";
import { OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_RETURN } from "../opcodes.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  qcvm,
} from "../progs.ts";

// the edict a search found, or the world for -1
function returnFound(e: number): void {
  prReturnEdict(prEdicts()[e >= 0 ? e : 0]);
}

/**
 * findfloat #98 (start, .float field, float match)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_findfloat
 */
export function pfFindfloat(): void {
  returnFound(
    edFindFloat(
      prGlobalInt(OFS_PARM0) + 1,
      prGlobalInt(OFS_PARM1),
      prGlobalFloat(OFS_PARM2),
    ),
  );
}

/**
 * findflags #449 (start, .float field, float mask)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_findflags
 */
export function pfFindflags(): void {
  returnFound(
    edFindFlags(
      prGlobalInt(OFS_PARM0) + 1,
      prGlobalInt(OFS_PARM1),
      prGlobalFloat(OFS_PARM2) | 0,
    ),
  );
}

/**
 * The chain of the edicts a search (edict_find.ts) finds, linked through
 * `.chain` or the field of a third argument. The last found is the head, as in
 * id.
 */
function findChain(
  next: (from: number, field: number, match: number) => number,
  match: number,
): void {
  const field = prGlobalInt(OFS_PARM0);
  const chainField = qcvm.prArgc > 2 ? prGlobalInt(OFS_PARM2) : -1;
  let chain = prEdicts()[0];
  for (let e = next(1, field, match); e >= 0; e = next(e + 1, field, match)) {
    const ed = prEdictNum(e);
    if (chainField >= 0) ed._intView[chainField] = prEdictToProg(chain);
    else ed.v.chain = prEdictToProg(chain);
    chain = ed;
  }
  prReturnEdict(chain);
}

/**
 * findchain #402 (.string field, string match, [.entity chain])
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_findchain
 */
export function pfFindchain(): void {
  findChain(edFindString, prGlobalInt(OFS_PARM1));
}

/**
 * findchainfloat #403
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_findchainfloat
 */
export function pfFindchainfloat(): void {
  findChain(edFindFloat, prGlobalFloat(OFS_PARM1));
}

/**
 * findchainflags #450
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_findchainflags
 */
export function pfFindchainflags(): void {
  findChain(edFindFlags, prGlobalFloat(OFS_PARM1) | 0);
}

/**
 * copyentity #400 (src, [dst]) without the link, which is each table's own:
 * all of src's fields, into dst or a new edict.
 * Deviation: QSS's byte count looks short; every field is copied here.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_copyentity
 */
export function edCopyentity(): Edict {
  const src = prGlobalEdict(OFS_PARM0);
  const dst = qcvm.prArgc < 2 ? edAlloc() : prGlobalEdict(OFS_PARM1);
  if (src.free || dst.free) {
    conWarning("PF_copyentity: entity is free\n");
  }
  dst._intView.set(src._intView.subarray(0, dst._intView.length));
  dst.alpha = src.alpha;
  dst.sendinterval = src.sendinterval;
  return dst;
}

/**
 * checkpvs #240 (viewpos, viewee): whether the entity is in a leaf the
 * position sees, in `worldmodel`. An entity that is not linked, or has no
 * model, is never.
 * Deviation: an entity in MAX_ENT_LEAFS leaves or more is always true, where
 * Quakespasm-Spiked tests only the leaves it holds.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkpvs
 */
export function prCheckpvs(worldmodel: Model | null): void {
  const viewee = prGlobalEdict(OFS_PARM1);
  prSetGlobalFloat(OFS_RETURN, 0);
  if (worldmodel === null || viewee.numLeafs === 0) return;
  // as many leaves as an entity holds is "everywhere" (svFindTouchedLeafs)
  if (viewee.numLeafs >= MAX_ENT_LEAFS) {
    prSetGlobalFloat(OFS_RETURN, 1);
    return;
  }
  const pvs = modLeafPVS(
    modPointInLeaf(prGlobalVector(OFS_PARM0), worldmodel),
    worldmodel,
  );
  for (let i = 0; i < viewee.numLeafs; i++) {
    const leaf = viewee.leafnums[i];
    if ((pvs[leaf >> 3] & (1 << (leaf & 7))) !== 0) {
      prSetGlobalFloat(OFS_RETURN, 1);
      return;
    }
  }
}

/**
 * setattachment #443 (ent, tagent, tagname): the entity follows another's
 * origin and angles, as an offset from them (its `.tag_entity`); the world
 * as the parent detaches it. The client draws it there, whether the program
 * is the server's (PE_TAGINFO) or a client program's own (csqc/entities.ts).
 * Deviation: Quakespasm-Spiked keeps the two fields and ignores the tag name;
 * no model here has tags to look up, so a name is reported not found and the
 * entity follows the origin, as there. An entity can't be attached to itself.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_setattachment
 */
export function pfSetattachment(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const parent = prGlobalEdict(OFS_PARM1);
  const name = prGlobalString(OFS_PARM2);
  const ext = qcvm.extfields;
  if (name.length !== 0) {
    conDPrintf("PF_setattachment: tag %s not found\n", name);
  }
  if (ext.tag_entity >= 0) {
    e._intView[ext.tag_entity] = parent.index === 0 || parent === e ?
      0 :
      prEdictToProg(parent);
  }
  if (ext.tag_index >= 0) e._floatView[ext.tag_index] = 0;
}

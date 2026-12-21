// Origin: Quakespasm-Spiked Quake/pr_ext.c
/**
 * The entity builtins that need only the VM's edicts, shared by the server's
 * and the client's tables: `findfloat`, `findflags` and the `findchain`
 * family, over edict_find.ts's searches, and `copyentity`'s copy of the fields.
 *
 * @module
 */

import { conWarning } from "../../console/print.ts";
import { edAlloc } from "../edict.ts";
import { edFindFlags, edFindFloat, edFindString } from "../edict_find.ts";
import {
  type Edict,
  prEdictNum,
  prEdicts,
  prEdictToProg,
  prGlobalEdict,
  prReturnEdict,
} from "../edict_mem.ts";
import { OFS_PARM0, OFS_PARM1, OFS_PARM2 } from "../opcodes.ts";
import { prGlobalFloat, prGlobalInt, qcvm } from "../progs.ts";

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

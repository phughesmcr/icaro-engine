/**
 * FTE's memory builtins (memalloc and the rest, #384 to #390), over the VM's
 * pointers (pr_pointer.ts). A pointer from memalloc is also a string: a
 * program may pass it to a builtin that takes one.
 *
 * Origin: Icaro; FTEQW engine/common/pr_bgcmd.c; FTEQW engine/qclib/initlib.c
 *
 * @module
 */

import { OFS_PARM0, OFS_PARM1, OFS_PARM2, OFS_RETURN } from "./pr_comp.ts";
import { prRunError } from "./pr_exec.ts";
import {
  prHeapAlloc,
  prHeapFree,
  prPtrCopy,
  prPtrFill,
  prPtrGetInt,
  prPtrSetInt,
} from "./pr_pointer.ts";
import { qcvm } from "./progs_state.ts";

/**
 * pointer(int size) memalloc = #384: a zeroed block, or null and an error
 * for a size beyond the limits
 * @see FTEQW engine/common/pr_bgcmd.c PF_memalloc
 */
export function pfMemalloc(): void {
  const size = qcvm.prGlobalsInt[OFS_PARM0];
  const p = prHeapAlloc(size);
  if (p === 0) {
    prRunError("memalloc: can't allocate " + size + " bytes");
  }
  qcvm.prGlobalsInt[OFS_RETURN] = p;
}

/**
 * void(pointer p) memfree = #385
 * @see FTEQW engine/common/pr_bgcmd.c PF_memfree
 */
export function pfMemfree(): void {
  prHeapFree(qcvm.prGlobalsInt[OFS_PARM0]);
}

/**
 * void(pointer dst, pointer src, int size, optional int srcoffset, optional
 * int dstoffset) memcpy = #386. Not the argument order FTE documents, but the
 * one its code reads: source offset, then destination's.
 * @see FTEQW engine/common/pr_bgcmd.c PF_memcpy
 */
export function pfMemcpy(): void {
  const gi = qcvm.prGlobalsInt;
  const size = gi[OFS_PARM2];
  const srcOffset = qcvm.prArgc > 3 ? gi[OFS_PARM2 + 3] : 0;
  const dstOffset = qcvm.prArgc > 4 ? gi[OFS_PARM2 + 6] : 0;
  if (size < 0) prRunError("memcpy: invalid size " + size);
  prPtrCopy(gi[OFS_PARM0] + dstOffset, gi[OFS_PARM1] + srcOffset, size);
}

/**
 * void(pointer dst, int val, int size, optional int offset) memfill8 = #387
 * @see FTEQW engine/common/pr_bgcmd.c PF_memfill8
 */
export function pfMemfill8(): void {
  const gi = qcvm.prGlobalsInt;
  const size = gi[OFS_PARM2];
  const offset = qcvm.prArgc > 3 ? gi[OFS_PARM2 + 3] : 0;
  if (size < 0) prRunError("memfill8: invalid size " + size);
  prPtrFill(gi[OFS_PARM0] + offset, gi[OFS_PARM1], size);
}

/**
 * int(pointer p, float index) memgetval = #388: the 32 bits at p + index * 4
 * @see FTEQW engine/qclib/initlib.c PF_memgetval
 */
export function pfMemgetval(): void {
  const vm = qcvm;
  const p = vm.prGlobalsInt[OFS_PARM0] +
    Math.trunc(vm.prGlobalsFloat[OFS_PARM1]) * 4;
  vm.prGlobalsInt[OFS_RETURN] = prPtrGetInt(p);
}

/**
 * void(pointer p, float index, int val) memsetval = #389
 * @see FTEQW engine/qclib/initlib.c PF_memsetval
 */
export function pfMemsetval(): void {
  const vm = qcvm;
  const p = vm.prGlobalsInt[OFS_PARM0] +
    Math.trunc(vm.prGlobalsFloat[OFS_PARM1]) * 4;
  prPtrSetInt(p, vm.prGlobalsInt[OFS_PARM2]);
}

/**
 * pointer(pointer p, float bytes) memptradd = #390: p + bytes, for a whole
 * number of 32-bit words
 * @see FTEQW engine/common/pr_bgcmd.c PF_memptradd
 */
export function pfMemptradd(): void {
  const vm = qcvm;
  const ofs = vm.prGlobalsFloat[OFS_PARM1];
  if (ofs !== Math.trunc(ofs)) prRunError("memptradd: non-integer offset");
  if ((ofs & 3) !== 0) prRunError("memptradd: offset is not 32-bit aligned");
  vm.prGlobalsInt[OFS_RETURN] = (vm.prGlobalsInt[OFS_PARM0] + ofs) | 0;
}

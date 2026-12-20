/**
 * Origin: Icaro; FTEQW engine/qclib/execloop.h; FTEQW engine/qclib/initlib.c; FTEQW engine/common/pr_bgcmd.c
 *
 * QuakeC pointers for programs FTE's compiler wrote (progs version 7, or any
 * program with its opcodes): a pointer is a byte address in one 32-bit space
 * the active VM owns, and every access is checked against that VM's memory.
 *
 * FTE's space is one block, in which a `string_t`, a pointer and an
 * `&global` are all offsets from the string table. Icaro's memory is several
 * typed arrays instead, so the address names the array in its top bits:
 *
 * | bit 31 | bits 28 to 30 | the address is                                     |
 * | ------ | ------------- | -------------------------------------------------- |
 * | 0      | 0             | a byte of the string table: a `string_t` (0 is null) |
 * | 0      | 1             | a byte of the globals                              |
 * | 0      | 2             | a byte of the `memalloc` heap                      |
 * | 1      | the rest      | an edict's field: `index << prEdictShift` + byte   |
 *
 * Arithmetic within a region is linear, as `OP_ADD_PIW` and `OP_GLOBALADDRESS`
 * need. Id's pointers (`OP_ADDRESS` in a version 6 program) are not these:
 * exec.ts keeps them as they were.
 *
 * @module
 */

import { conPrintf } from "../console/print.ts";
import { MAX_EDICTS } from "../sim/limits.ts";
import { prEdictTable } from "./edict_mem.ts";
import { qcvm } from "./progs.ts";
import { STRINGTEMP_BUFFERS, STRINGTEMP_LENGTH } from "./progs_strings.ts";

/** A pointer that names no memory of the VM, or an access that leaves it */
export class PRPointerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PRPointerError";
  }
}

/** The address of byte 0 of the globals */
export const PTR_GLOBALS = 0x10000000;
/** The address of byte 0 of the heap */
export const PTR_HEAP = 0x20000000;
/** The bit that makes an address an edict's */
export const PTR_EDICT = 0x80000000 | 0;

/** Deliberate limit (FTE's memalloc stops at 16 MB a block): total heap */
export const HEAP_MAX = 64 * 1024 * 1024;
/** FTE's PF_memalloc limit for one block */
export const HEAP_BLOCK_MAX = 16 * 1024 * 1024;

// What resolve found: the memory a range lies in, and where. Module scratch,
// so an access allocates nothing.
let rBytes: Uint8Array | null = null;
let rWords: Int32Array | null = null;
let rOfs = 0;

function fault(p: number, len: number, write: boolean): never {
  throw new PRPointerError(
    "bad pointer " + (write ? "write" : "read") + " (" +
      (p >>> 0).toString(16) + ", " + len + " bytes" +
      (p === 0 ? ", null pointer" : "") + ")",
  );
}

/**
 * Finds the memory p..p+len lies in, for a read or a write, in rBytes (bytes)
 * or rWords (words) at rOfs, or throws PRPointerError. A range may not leave
 * its region, and a write may not go to a string that isn't a temporary one.
 */
function resolve(p: number, len: number, write: boolean): void {
  const vm = qcvm;
  if (len < 0) fault(p, len, write);

  if (p < 0) {
    // an edict's field
    const shift = vm.prEdictShift;
    const off = p & 0x7FFFFFFF;
    const index = off >>> shift;
    const byte = off & ((1 << shift) - 1);
    // not prEdicts(), whose plain Error with no map loaded would kill the room
    const edicts = prEdictTable().edicts;
    if (edicts === null) fault(p, len, write);
    const ed = index < edicts.length ? edicts[index] : undefined;
    if (ed === undefined) fault(p, len, write);
    const words = ed._intView;
    if (byte + len > words.length << 2) fault(p, len, write);
    rBytes = null;
    rWords = words;
    rOfs = byte;
    return;
  }

  const region = p >>> 28;
  const ofs = p & 0x0FFFFFFF;
  if (region === 0) {
    if (p === 0 || ofs + len > vm.prStringsSize) fault(p, len, write);
    if (write) {
      // a temporary string's buffer, as FTE's PR_GetWriteTempStringPtr
      const start = vm.prStringTempOfs;
      if (
        start < 0 || ofs < start ||
        ofs + len > start + STRINGTEMP_BUFFERS * STRINGTEMP_LENGTH
      ) {
        fault(p, len, write);
      }
    }
    rBytes = vm.prStringsData;
    rWords = null;
    rOfs = ofs;
  } else if (region === 1) {
    const words = vm.prGlobalsInt;
    if (ofs + len > words.length << 2) fault(p, len, write);
    rBytes = null;
    rWords = words;
    rOfs = ofs;
  } else if (region === 2) {
    if (ofs + len > vm.prHeap.length) fault(p, len, write);
    rBytes = vm.prHeap;
    rWords = null;
    rOfs = ofs;
  } else {
    fault(p, len, write);
  }
}

function byteAt(o: number): number {
  if (rBytes !== null) return rBytes[o];
  return (rWords![o >> 2] >>> ((o & 3) << 3)) & 0xFF;
}

function setByteAt(o: number, v: number): void {
  if (rBytes !== null) {
    rBytes[o] = v;
    return;
  }
  const words = rWords!;
  const shift = (o & 3) << 3;
  words[o >> 2] = (words[o >> 2] & ~(0xFF << shift)) | ((v & 0xFF) << shift);
}

/** The address of a global's byte offset: OP_GLOBALADDRESS */
export function prPtrGlobal(byteOfs: number): number {
  return PTR_GLOBALS + byteOfs;
}

/**
 * The address of byte byteOfs of edict index's fields: OP_ADDRESS. Throws for
 * an edict number the address space can't hold.
 */
export function prPtrEdict(index: number, byteOfs: number): number {
  const shift = qcvm.prEdictShift;
  if (index < 0 || index >= MAX_EDICTS || index >>> (31 - shift) !== 0) {
    throw new PRPointerError(
      "edict " + index + " is out of reach of a pointer (" +
        (1 << shift >> 2) + " fields)",
    );
  }
  return PTR_EDICT | (index << shift) | (byteOfs & ((1 << shift) - 1));
}

/** The int32 at p (OP_LOADP_I and the rest of the 4-byte loads) */
export function prPtrGetInt(p: number): number {
  resolve(p, 4, false);
  if (rWords !== null && (rOfs & 3) === 0) return rWords[rOfs >> 2];
  return byteAt(rOfs) | (byteAt(rOfs + 1) << 8) | (byteAt(rOfs + 2) << 16) |
    (byteAt(rOfs + 3) << 24);
}

/** Writes the int32 v at p (OP_STOREP_I and the rest of the 4-byte stores) */
export function prPtrSetInt(p: number, v: number): void {
  resolve(p, 4, true);
  if (rWords !== null && (rOfs & 3) === 0) {
    rWords[rOfs >> 2] = v;
    return;
  }
  setByteAt(rOfs, v);
  setByteAt(rOfs + 1, v >> 8);
  setByteAt(rOfs + 2, v >> 16);
  setByteAt(rOfs + 3, v >> 24);
}

/** Checks the 12 bytes of a vector at p, so a store writes all or none */
export function prPtrCheckVector(p: number, write: boolean): void {
  resolve(p, 12, write);
}

/** The unsigned byte at p (OP_LOADP_U8, OP_LOADP_C) */
export function prPtrGetU8(p: number): number {
  resolve(p, 1, false);
  return byteAt(rOfs);
}

/** Writes the low byte of v at p (OP_STOREP_I8, OP_STOREP_C) */
export function prPtrSetU8(p: number, v: number): void {
  resolve(p, 1, true);
  setByteAt(rOfs, v);
}

/** The unsigned 16-bit value at p (OP_LOADP_U16) */
export function prPtrGetU16(p: number): number {
  resolve(p, 2, false);
  return byteAt(rOfs) | (byteAt(rOfs + 1) << 8);
}

/** Writes the low 16 bits of v at p (OP_STOREP_I16) */
export function prPtrSetU16(p: number, v: number): void {
  resolve(p, 2, true);
  setByteAt(rOfs, v);
  setByteAt(rOfs + 1, v >> 8);
}

/**
 * Copies n bytes from src to dst, whichever memory each is in, as memmove
 * does (memcpy, FTE's PF_memcpy). Both ranges are checked before a byte moves.
 */
export function prPtrCopy(dst: number, src: number, n: number): void {
  if (n === 0) return;
  resolve(src, n, false);
  const srcBytes = rBytes;
  const srcWords = rWords;
  const srcOfs = rOfs;
  resolve(dst, n, true);
  if (rBytes !== null && srcBytes === rBytes) {
    rBytes.copyWithin(rOfs, srcOfs, srcOfs + n);
    return;
  }
  if (rWords !== null && srcWords === rWords) {
    // the same words: the bytes may overlap, so go the way that is safe
    const dOfs = rOfs;
    if (dOfs <= srcOfs) {
      for (let i = 0; i < n; i++) {
        rBytes = null;
        rWords = srcWords;
        const v = byteAt(srcOfs + i);
        setByteAt(dOfs + i, v);
      }
    } else {
      for (let i = n - 1; i >= 0; i--) {
        const v = byteAt(srcOfs + i);
        setByteAt(dOfs + i, v);
      }
    }
    return;
  }
  // different memories can't overlap: read each byte from src's, write dst's
  const dBytes = rBytes;
  const dWords = rWords;
  const dOfs = rOfs;
  for (let i = 0; i < n; i++) {
    rBytes = srcBytes;
    rWords = srcWords;
    const v = byteAt(srcOfs + i);
    rBytes = dBytes;
    rWords = dWords;
    setByteAt(dOfs + i, v);
  }
}

/** Sets n bytes at dst to the low byte of v (memfill8) */
export function prPtrFill(dst: number, v: number, n: number): void {
  if (n === 0) return;
  resolve(dst, n, true);
  if (rBytes !== null) {
    rBytes.fill(v & 0xFF, rOfs, rOfs + n);
    return;
  }
  for (let i = 0; i < n; i++) setByteAt(rOfs + i, v);
}

/** Checks the n bytes at p, so a builtin can refuse before it moves any */
export function prPtrCheck(p: number, n: number, write: boolean): void {
  resolve(p, n, write);
}

/**
 * Writes the low bytes of text's n characters from index from at p (fread).
 * The range is checked first, so it all goes or none.
 */
export function prPtrWriteChars(
  p: number,
  text: string,
  from: number,
  n: number,
): void {
  if (n === 0) return;
  resolve(p, n, true);
  for (let i = 0; i < n; i++) setByteAt(rOfs + i, text.charCodeAt(from + i));
}

// The characters prPtrReadChars builds a string from at a time
const CHARS_CHUNK = 8192;
const charsScratch = new Uint8Array(CHARS_CHUNK);

/**
 * The n bytes at p as a string of one character a byte (fwrite). The range
 * is checked first.
 */
export function prPtrReadChars(p: number, n: number): string {
  if (n === 0) return "";
  resolve(p, n, false);
  let text = "";
  for (let done = 0; done < n; done += CHARS_CHUNK) {
    const count = Math.min(CHARS_CHUNK, n - done);
    for (let i = 0; i < count; i++) charsScratch[i] = byteAt(rOfs + done + i);
    text += String.fromCharCode.apply(
      null,
      (count === CHARS_CHUNK ?
        charsScratch :
        charsScratch.subarray(0, count)) as unknown as number[],
    );
  }
  return text;
}

// The heap. Blocks are 4-byte aligned and zeroed when handed out. A pointer
// may reach any byte of the heap, not only its own block, as in FTE, whose
// arena check is the whole of the memory it has handed out.

/**
 * Allocates a zeroed block of size bytes and returns its address, or 0 when
 * size is beyond the limits (FTE's PF_memalloc). A freed block is reused
 * first (the smallest that fits); the scan is over the freed blocks only, and
 * a block past the heap's top costs nothing more than the top itself.
 * @see FTEQW engine/common/pr_bgcmd.c PF_memalloc
 */
export function prHeapAlloc(size: number): number {
  const vm = qcvm;
  if (size <= 0) size = 1; // FTE: 0 becomes 1
  if (size > HEAP_BLOCK_MAX) return 0;
  size = (size + 3) & ~3;

  // best fit among the freed blocks
  const freeOfs = vm.prHeapFreeOfs;
  const freeSize = vm.prHeapFreeSize;
  const count = vm.prHeapFreeCount;
  let best = -1;
  let bestSize = 0;
  for (let i = 0; i < count; i++) {
    const fsize = freeSize[i];
    if (fsize >= size && (best < 0 || fsize < bestSize)) {
      best = i;
      bestSize = fsize;
    }
  }
  if (best >= 0) {
    const ofs = freeOfs[best];
    if (bestSize > size) {
      // keep the rest of it free
      freeOfs[best] = ofs + size;
      freeSize[best] = bestSize - size;
    } else {
      freeOfs.copyWithin(best, best + 1, count);
      freeSize.copyWithin(best, best + 1, count);
      vm.prHeapFreeCount = count - 1;
    }
    vm.prHeap.fill(0, ofs, ofs + size);
    vm.prHeapBlocks.set(ofs, size);
    return PTR_HEAP + ofs;
  }

  // past the last block. The top is the end of the furthest block ever
  // handed out, live or freed: freeing never lowers it (a freed block at the
  // top stays on the free list).
  const top = vm.prHeapTop;
  if (top + size > HEAP_MAX) return 0;
  if (top + size > vm.prHeap.length) {
    const grown = new Uint8Array(
      Math.min(HEAP_MAX, Math.max(top + size, vm.prHeap.length * 2, 4096)),
    );
    grown.set(vm.prHeap);
    vm.prHeap = grown;
  }
  vm.prHeapTop = top + size;
  vm.prHeapBlocks.set(top, size);
  return PTR_HEAP + top;
}

/**
 * Frees the block p is the address of. As FTE's PF_memfree, a pointer that
 * isn't a live block is reported and ignored, not a program error; null is
 * ignored.
 * @see FTEQW engine/common/pr_bgcmd.c PF_memfree
 */
export function prHeapFree(p: number): void {
  if (p === 0) return;
  const vm = qcvm;
  const ofs = p - PTR_HEAP;
  const size = p >= PTR_HEAP && p < PTR_HEAP + HEAP_MAX ?
    vm.prHeapBlocks.get(ofs) :
    undefined;
  if (size === undefined) {
    conPrintf("memfree: %x is not an allocated block\n", p >>> 0);
    return;
  }
  vm.prHeapBlocks.delete(ofs);

  // The free list is kept sorted by offset, with neighbours merged, so
  // freeing a run of blocks makes room for a big one. Find where the block
  // goes (the first freed block past it) and join it to the ones either side.
  let freeOfs = vm.prHeapFreeOfs;
  let freeSize = vm.prHeapFreeSize;
  const count = vm.prHeapFreeCount;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (freeOfs[mid] < ofs) lo = mid + 1;
    else hi = mid;
  }
  const joinsPrev = lo > 0 && freeOfs[lo - 1] + freeSize[lo - 1] === ofs;
  const joinsNext = lo < count && ofs + size === freeOfs[lo];
  if (joinsPrev) {
    freeSize[lo - 1] += size;
    if (joinsNext) {
      freeSize[lo - 1] += freeSize[lo];
      freeOfs.copyWithin(lo, lo + 1, count);
      freeSize.copyWithin(lo, lo + 1, count);
      vm.prHeapFreeCount = count - 1;
    }
  } else if (joinsNext) {
    freeOfs[lo] = ofs;
    freeSize[lo] += size;
  } else {
    if (count === freeOfs.length) {
      // grows by doubling, so the cost is amortized
      const cap = Math.max(16, count * 2);
      const o = new Int32Array(cap);
      const sz = new Int32Array(cap);
      o.set(freeOfs);
      sz.set(freeSize);
      freeOfs = vm.prHeapFreeOfs = o;
      freeSize = vm.prHeapFreeSize = sz;
    }
    freeOfs.copyWithin(lo + 1, lo, count);
    freeSize.copyWithin(lo + 1, lo, count);
    freeOfs[lo] = ofs;
    freeSize[lo] = size;
    vm.prHeapFreeCount = count + 1;
  }
}

/** Drops the heap: a program was loaded over the VM's memory */
export function prHeapClear(): void {
  const vm = qcvm;
  vm.prHeap = new Uint8Array(0);
  vm.prHeapBlocks.clear();
  vm.prHeapFreeCount = 0;
  vm.prHeapTop = 0;
}

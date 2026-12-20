/**
 * The active VM's strings: a string is an offset into its table (PR_GetString,
 * prGetString), the temp strings ftos and vtos return, the zoned strings
 * strzone makes, and the strings an edict parse appends. A string builtin
 * reaches them here, not through the VM's tables.
 *
 * Origin: WinQuake/progs.h; Ironwail Quake/progs.h; Ironwail Quake/pr_cmds.c; WinQuake/pr_edict.c
 *
 * @module
 */

import { qcvm } from "./progs.ts";
import { Edict } from "./edict_mem.ts";

// Temp string buffers for pfFtos/pfVtos, at the end of prStringsData.
// Deliberate deviation from id (pr_cmds.c pr_string_temp[128], one shared
// buffer), taken from Ironwail/QuakeSpasm (pr_cmds.c PR_GetTempString): a
// ring of buffers, so bprint( ftos( a ), ftos( b ) ) prints both values rather
// than b twice. Ironwail declares 1024 buffers but indexes them with a byte,
// so only 256 are ever used; we reserve those 256. Each is Ironwail's 1024
// bytes, which the string extension builtins (strcat, substring, sprintf,
// argv) need; id's 128 was only ever filled by ftos and vtos. Each VM has its
// own ring, at qcvm.prStringTempOfs of its string table.
export const STRINGTEMP_BUFFERS = 256;

export const STRINGTEMP_LENGTH = 1024;

/** Sets the string table and the count of its bytes in use. */
export function prSetStringsData(d: Uint8Array): void {
  qcvm.prStringsData = d;
  qcvm.prStringsSize = d.length;
}

// Write a string into the next pr_string_temp buffer (STRINGTEMP_LENGTH bytes
// with its NUL) and return its offset into pr_strings_data. Mirrors Ironwail's
// PR_GetTempString: pre-increment a byte index, so the first buffer used is 1.
export function prSetTempString(str: string): number {
  const vm = qcvm;
  vm.prStringTempindex = (vm.prStringTempindex + 1) & 0xff;
  const ofs = vm.prStringTempOfs +
    ((STRINGTEMP_BUFFERS - 1) & vm.prStringTempindex) * STRINGTEMP_LENGTH;

  const data = vm.prStringsData;
  const len = Math.min(str.length, STRINGTEMP_LENGTH - 1); // leave room for the NUL
  for (let i = 0; i < len; i++) {
    data[ofs + i] = str.charCodeAt(i);
  }

  data[ofs + len] = 0; // null terminator
  return ofs;
}

// Zoned strings for the strzone/strunzone builtins. Ironwail Z_Mallocs each
// one and tracks it in qcvm->knownzone; here each is a block in
// prStringsData, and strunzone puts the block on a free list that later
// strzone calls reuse, so a mod that zones strings every frame doesn't grow
// the string table without bound. The lists are the VM's, since the offsets
// are into its table; a progs load clears them, because it replaces the table.

export function prZoneString(str: string): number {
  const { prZoneLive, prZoneFree } = qcvm;
  const need = str.length + 1;

  // best fit among the freed blocks
  let best = -1;
  for (let i = 0; i < prZoneFree.length; i++) {
    const size = prZoneFree[i].size;
    if (size >= need && (best < 0 || size < prZoneFree[best].size)) {
      best = i;
    }
  }

  if (best < 0) {
    const ofs = prAppendString(str);
    prZoneLive.set(ofs, need);
    return ofs;
  }

  const block = prZoneFree[best];
  prZoneFree.splice(best, 1);
  const data = qcvm.prStringsData;
  for (let i = 0; i < str.length; i++) {
    data[block.ofs + i] = str.charCodeAt(i) & 0xff;
  }
  data[block.ofs + str.length] = 0;
  prZoneLive.set(block.ofs, block.size);
  return block.ofs;
}

// Returns false if ofs is not a live zoned string
export function prUnzoneString(ofs: number): boolean {
  const { prZoneLive, prZoneFree } = qcvm;
  const size = prZoneLive.get(ofs);
  if (size === undefined) {
    return false;
  }

  prZoneLive.delete(ofs);
  prZoneFree.push({ ofs, size });
  qcvm.prStringsData[ofs] = 0; // a stale reference now reads as ""
  return true;
}

export function prClearZoneStrings(): void {
  qcvm.prZoneLive.clear();
  qcvm.prZoneFree.length = 0;
}

// Append a NUL-terminated string (one byte per character, Latin-1, as
// PR_GetString decodes it) and return its offset. This stands in for C's
// Hunk_Alloc in edNewString. Capacity doubles, so spawning a map's entities
// reallocates the table a few times rather than once per string.
export function prAppendString(str: string): number {
  const ofs = qcvm.prStringsSize;
  const end = ofs + str.length + 1;

  let data = qcvm.prStringsData;
  if (end > data.length) {
    const grown = new Uint8Array(Math.max(end, data.length * 2));
    grown.set(data.subarray(0, ofs));
    data = qcvm.prStringsData = grown;
  }

  for (let i = 0; i < str.length; i++) {
    data[ofs + i] = str.charCodeAt(i) & 0xff;
  }
  data[end - 1] = 0;

  qcvm.prStringsSize = end;
  return ofs;
}

/** @see WinQuake/progs.h G_STRING */
export function prGlobalString(o: number): string {
  return prGetString(qcvm.prGlobalsInt[o]);
}

// String table helpers

/** prGetString's recent strings, each in the slot its bytes hash to */
const STRING_SLOTS = 1024;

const STRING_SLOT_LENGTH = 64; // the longest kept

const recentStrings = new Array<string>(STRING_SLOTS).fill("");

/**
 * pointer.ts PTR_HEAP: where a memalloc'd string starts. Not imported, since
 * pointer.ts imports this module.
 */
const HEAP_STRING_BASE = 0x20000000;

/**
 * A QuakeC string as a JS one. One read before comes from recentStrings and
 * allocates nothing. That is found by its bytes, never by its offset, so a
 * temp string or a reused block can't read as what it held before.
 * @see QW/server/pr_exec.c PR_GetString
 */
export function prGetString(ofs: number): string {
  // Bound by the bytes in use, not the buffer: prAppendString leaves zeroed
  // spare capacity past prStringsSize.
  const data = qcvm.prStringsData;
  const size = qcvm.prStringsSize;
  if (ofs < 0 || ofs >= size) {
    // Not in C: a pointer from memalloc is a string too, as in FTE
    // (pointer.ts PTR_HEAP)
    const heap = qcvm.prHeap;
    const at = ofs - HEAP_STRING_BASE;
    if (at < 0 || at >= heap.length) return "";
    let h = "";
    for (let i = at; i < heap.length && heap[i] !== 0; i++) {
      h += String.fromCharCode(heap[i]);
    }
    return h;
  }

  let end = ofs;
  let hash = 0; // 24 bits, so that it stays a small integer
  for (; end < size && data[end] !== 0; end++) {
    hash = (hash * 31 + data[end]) & 0xffffff;
  }
  const length = end - ofs;
  if (length === 0) return "";

  const slot = hash % STRING_SLOTS;
  const recent = recentStrings[slot];
  if (recent.length === length) {
    let i = 0;
    while (i < length && recent.charCodeAt(i) === data[ofs + i]) i++;
    if (i === length) return recent;
  }

  let s = "";
  for (let i = ofs; i < end; i++) s += String.fromCharCode(data[i]);
  if (length <= STRING_SLOT_LENGTH) recentStrings[slot] = s;
  return s;
}

/**
 * strcmp( prGetString( a ), prGetString( b ) ) for OP_EQ_S, OP_NE_S, OP_CASE and
 * pfFind, comparing the bytes in place without building JS strings. An offset
 * is read as prGetString reads it: a byte of the string table, a byte of the
 * memalloc heap (pointer.ts PTR_HEAP), or, if it is neither, "". A string runs
 * to its NUL or to the end of its memory.
 */
export function prStrcmpOfs(a: number, b: number): number {
  if (a === b) {
    return 0;
  }

  const data = qcvm.prStringsData;
  const size = qcvm.prStringsSize;
  let da = data;
  let db = data;
  let ea = size;
  let eb = size;
  if (!(a >= 0 && a < size)) {
    const heap = qcvm.prHeap;
    const at = a - HEAP_STRING_BASE;
    if (at >= 0 && at < heap.length) {
      da = heap;
      ea = heap.length;
      a = at;
    } else {
      a = size; // "": the first byte read is past the end
    }
  }
  if (!(b >= 0 && b < size)) {
    const heap = qcvm.prHeap;
    const at = b - HEAP_STRING_BASE;
    if (at >= 0 && at < heap.length) {
      db = heap;
      eb = heap.length;
      b = at;
    } else {
      b = size;
    }
  }

  for (;; a++, b++) {
    const ca = a < ea ? da[a] : 0;
    const cb = b < eb ? db[b] : 0;
    if (ca !== cb) {
      return ca < cb ? -1 : 1;
    }
    if (ca === 0) {
      return 0;
    }
  }
}

/**
 * Whether prGetString( ofs ) is "", for OP_NOT_S, without building the string.
 * The null offset, an offset that names no string, and a string that starts with
 * a NUL are all empty.
 * @see QW/server/pr_exec.c OP_NOT_S (!a->string || !*PR_GetString(a->string))
 */
export function prStringIsEmpty(ofs: number): boolean {
  if (ofs >= 0 && ofs < qcvm.prStringsSize) {
    return qcvm.prStringsData[ofs] === 0;
  }
  const heap = qcvm.prHeap;
  const at = ofs - HEAP_STRING_BASE;
  return !(at >= 0 && at < heap.length) || heap[at] === 0;
}

/** @see WinQuake/progs.h E_STRING */
export function prEdictString(e: Edict, o: number): string {
  return prGetString(e._fieldAccessor.getInt32(o));
}

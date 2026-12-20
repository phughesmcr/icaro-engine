/**
 * The whole-table searches by a field behind QuakeC's find, findfloat,
 * findflags and findchain. Each returns the first edict at or after `from`
 * that is in use and matches, or -1.
 *
 * Not in C, which steps through the edicts: these step the index through the
 * table's word block (edict_mem.ts EdictRows), and read an edict's record only for
 * a row that may match. Rows the block can't answer for go through the edicts,
 * one by one: see blockRows.
 *
 * Origin: WinQuake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
 *
 * @module
 */

import {
  edBlock,
  type Edict,
  prEdictNum,
  prEdicts,
  prEdictTable,
} from "./edict_mem.ts";
import { type EdictTable } from "./progs.ts";
import { prStrcmpOfs } from "./progs_strings.ts";

/**
 * How many rows, from 0, a search may read from the table's block: 0 for a
 * table without one, or a field outside the edicts' own, which on the block is
 * a neighbour's word and through the edict's view is undefined. Records past
 * the rows have a buffer of their own (edGrowEdicts), or aren't there yet.
 */
function blockRows(table: EdictTable, edicts: Edict[], field: number): number {
  const block = edBlock(edicts);
  if (block === null || field < 0 || field >= edicts[0]._entityfields) return 0;
  return Math.min(
    table.numEdicts,
    table.maxEdicts, // past it is prEdictNum's Host_Error
    edicts.length,
    block.capacity,
  );
}

/**
 * The first edict from `from` whose string field equals the string at offset
 * `match`, by their bytes: offsets differ for equal strings. An unset field is
 * "", so "" finds it.
 * @see WinQuake/pr_cmds.c PF_Find
 */
export function edFindString(
  from: number,
  field: number,
  match: number,
): number {
  const table = prEdictTable();
  const edicts = prEdicts();
  const rows = blockRows(table, edicts, field);
  let e = from;
  if (e >= 0 && e < rows) {
    const block = edBlock(edicts)!;
    const ints = block.ints;
    const words = block.words;
    // The last offset that didn't match, which neighbours often share. NaN
    // equals no word; -1 is a word, and reads as "".
    let miss = NaN;
    for (let o = e * words + field; e < rows; e++, o += words) {
      const s = ints[o];
      if (s === miss || edicts[e].free) continue;
      if (prStrcmpOfs(s, match) === 0) return e;
      miss = s;
    }
  }
  // the edicts the block can't answer for
  for (const n = table.numEdicts; e < n; e++) {
    const ed = prEdictNum(e);
    if (!ed.free && prStrcmpOfs(ed._intView[field], match) === 0) return e;
  }
  return -1;
}

/**
 * The first edict from `from` whose float field equals `match`
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindFloat
 */
export function edFindFloat(
  from: number,
  field: number,
  match: number,
): number {
  const table = prEdictTable();
  const edicts = prEdicts();
  const rows = blockRows(table, edicts, field);
  let e = from;
  if (e >= 0 && e < rows) {
    const block = edBlock(edicts)!;
    const floats = block.floats;
    const words = block.words;
    for (let o = e * words + field; e < rows; e++, o += words) {
      if (floats[o] === match && !edicts[e].free) return e;
    }
  }
  // the edicts the block can't answer for
  for (const n = table.numEdicts; e < n; e++) {
    const ed = prEdictNum(e);
    if (!ed.free && ed._floatView[field] === match) return e;
  }
  return -1;
}

/**
 * The first edict from `from` whose float field has a bit of `mask`
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindFlags
 */
export function edFindFlags(from: number, field: number, mask: number): number {
  const table = prEdictTable();
  const edicts = prEdicts();
  const rows = blockRows(table, edicts, field);
  let e = from;
  if (e >= 0 && e < rows) {
    const block = edBlock(edicts)!;
    const floats = block.floats;
    const words = block.words;
    for (let o = e * words + field; e < rows; e++, o += words) {
      if (((floats[o] | 0) & mask) !== 0 && !edicts[e].free) return e;
    }
  }
  // the edicts the block can't answer for
  for (const n = table.numEdicts; e < n; e++) {
    const ed = prEdictNum(e);
    if (!ed.free && ((ed._floatView[field] | 0) & mask) !== 0) return e;
  }
  return -1;
}

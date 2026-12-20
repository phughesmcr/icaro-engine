/**
 * Origin: Icaro; FTEQW engine/client/pr_csqc.c; FTEQW engine/qclib/pr_multi.c
 *
 * Client programs built against another engine's CSQC header: FTE's full one
 * (CRC 22390) and DarkPlaces' (52195). Each header declares the system
 * globals and entity fields the engine reads in an order of its own, where the
 * profile's progdefs (QSS's CSQC header for the client) fix them, so a program
 * with either is made to fit before it runs:
 *
 * - **Fields** are moved. Every field the engine reads is put at the offset
 *   of EntVars, and the program's other fields follow them. The program finds
 *   a field through the `ev_field` globals and the field defs, which are
 *   rewritten to match, so no statement changes. A field the header lacks is
 *   a zeroed slot, which nothing reads a value from.
 * - **Globals** stay where they are, because statements address them directly.
 *   GlobalVars reads and writes them through a map from its fixed offsets to
 *   the program's, and a global the program lacks is a spare slot after the
 *   last one (FTE's `junk`).
 *
 * FTE finds both by name as well (`PR_FindGlobal`, and `PR_RegisterFieldVar`,
 * which pins an engine field to its offset and moves the program's to it).
 * @module
 */

import {
  type DDef,
  DEF_SAVEGLOBAL,
  ev_entity,
  ev_field,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
} from "./opcodes.ts";
import type { ProgsFile } from "./progs_load.ts";
import { EdictFieldAccessor } from "./progs.ts";
import { ENTVARS_COUNT, entVarsFields } from "./entvars.ts";
import { GLOBALVARS_COUNT, globalVarsFields } from "./progdefs.ts";

/** The header CRC of FTE's full CSQC (`PROGHEADER_CRC_CSQC`) */
export const PROGHEADER_CRC_FTE_CSQC = 22390;
/** The header CRC of DarkPlaces' CSQC (`PROGHEADER_CRC_CSQC_DP`) */
export const PROGHEADER_CRC_DP_CSQC = 52195;

/**
 * Whose header a client program was built against: "profile" for the
 * profile's own, which fixes the system globals and fields.
 * @see FTEQW engine/common/pr_common.h PROGHEADER_CRC_CSQC
 */
export type PrHeaderKind = "profile" | "fte" | "dp";

/**
 * The header CRCs of server game code and of menu progs, which no client
 * program is built against: FTE runs them only as "simple CSQC", which
 * Icaro does not.
 */
const SERVER_CRCS = new Set([
  5927, // NetQuake
  54730, // QuakeWorld
  26940, // the pre-release
  32401, // Tenebrae
  38488, // Hexen II
  26905, // Hexen II Mission Pack
  14046, // Hexen II demo
  10020, // MenuQC
]);

/**
 * The kind of a client program's header, or null when the engine doesn't run
 * its CRC: those of server game code. As FTE does, any other is run with its
 * globals and fields found by name, and its kind is FTE's: a csprogs compiled
 * against an older or a mod's own copy of the system defs has its own CRC.
 * @see FTEQW engine/client/pr_csqc.c CSQC_CheckHeaderCrc
 */
export function prHeaderKind(
  crc: number,
  profileCrc: number,
): PrHeaderKind | null {
  if (crc === profileCrc) return "profile";
  if (crc === PROGHEADER_CRC_DP_CSQC) return "dp";
  if (SERVER_CRCS.has(crc)) return null;
  return "fte";
}

/** progdefs' [name, offset, type] and [name, offset, slots, type] rows */
const globalRows = globalVarsFields as unknown as [string, number, string][];
const fieldRows = entVarsFields as unknown as [
  string,
  number,
  number,
  string,
][];

/** The globals the engine can't run without; FTE has no such rule */
const REQUIRED_GLOBALS = ["self", "time"];

/** A def's name in the program's string table */
function defName(strings: Uint8Array, def: DDef): string {
  let end = def.sName;
  while (end < strings.length && strings[end] !== 0) end++;
  let name = "";
  for (let i = def.sName; i < end; i++) name += String.fromCharCode(strings[i]);
  return name;
}

/** The def type progdefs' type name stands for */
function defType(name: string): number {
  switch (name) {
    case "float":
      return ev_float;
    case "vec3":
      return ev_vector;
    case "string":
      return ev_string;
    case "int":
      return ev_entity;
    default:
      return ev_function;
  }
}

/** A def's slots: a vector's three, any other type's one */
function defSlots(def: DDef): number {
  return (def.type & ~DEF_SAVEGLOBAL) === ev_vector ? 3 : 1;
}

/**
 * Puts the entity fields the engine reads at EntVars' offsets, and the
 * program's others after them. Rewrites the field defs and every `ev_field`
 * global, and returns the program's new slots per entity.
 * @see FTEQW engine/qclib/pr_multi.c QC_RegisterFieldVar
 */
export function prRelocateFields(file: ProgsFile): number {
  const { strings, fielddefs, globaldefs } = file;
  const std = new Map<string, [string, number, number, string]>();
  for (const row of fieldRows) std.set(row[0], row);

  // the std fields the program has, as ranges of old slots with their new ones
  const ranges: { from: number; slots: number; to: number }[] = [];
  const matched = new Set<string>();
  for (const def of fielddefs) {
    const name = defName(strings, def);
    const row = std.get(name);
    if (row === undefined || matched.has(name)) continue;
    if ((def.type & ~DEF_SAVEGLOBAL) !== defType(row[3])) continue;
    matched.add(name);
    ranges.push({ from: def.ofs, slots: defSlots(def), to: row[1] });
  }

  const inRange = (ofs: number) =>
    ranges.find((r) => ofs >= r.from && ofs < r.from + r.slots);

  // the others keep their places in relation to each other, after ENTVARS_COUNT
  let lowest = Infinity;
  for (const def of fielddefs) {
    if (inRange(def.ofs) === undefined) lowest = Math.min(lowest, def.ofs);
  }
  const shift = lowest === Infinity ? 0 : ENTVARS_COUNT - lowest;
  const relocate = (ofs: number) => {
    const r = inRange(ofs);
    return r !== undefined ? r.to + (ofs - r.from) : ofs + shift;
  };

  let slots = ENTVARS_COUNT;
  for (const def of fielddefs) {
    def.ofs = relocate(def.ofs);
    slots = Math.max(slots, def.ofs + defSlots(def));
  }
  // a vector's `_x` def and the def of the whole share a global: once
  const ints = new Int32Array(file.globals);
  const done = new Set<number>();
  for (const def of globaldefs) {
    if ((def.type & ~DEF_SAVEGLOBAL) !== ev_field || done.has(def.ofs)) {
      continue;
    }
    done.add(def.ofs);
    ints[def.ofs] = relocate(ints[def.ofs]);
  }
  // the slots the program reserved past its last def
  return Math.max(slots, file.header.entityfields + shift);
}

/** A GlobalVars accessor that reads the program's offsets for its own */
export class MappedFieldAccessor extends EdictFieldAccessor {
  declare _map: Int32Array;

  constructor(
    buffer: ArrayBuffer,
    byteOffset: number,
    length: number,
    map: Int32Array,
  ) {
    super(buffer, byteOffset, length);
    this._map = map;
  }

  override getFloat(ofs: number): number {
    return this._floatView[this._map[ofs]];
  }

  override setFloat(ofs: number, v: number): void {
    this._floatView[this._map[ofs]] = v;
  }

  override getInt32(ofs: number): number {
    return this._intView[this._map[ofs]];
  }

  override setInt32(ofs: number, v: number): void {
    this._intView[this._map[ofs]] = v;
  }

  override getVector(ofs: number): Float32Array {
    return super.getVector(this._map[ofs]);
  }

  override setVector(ofs: number, v: ArrayLike<number>): void {
    super.setVector(this._map[ofs], v);
  }
}

/** What prNamedGlobals found: GlobalVars' map, or why the program is refused */
export interface NamedGlobals {
  /** the program's globals with GLOBALVARS_COUNT spare slots after them */
  globals: ArrayBuffer;
  /** the program's offset of each of GlobalVars' fixed offsets */
  map: Int32Array;
}

/**
 * Finds the globals the engine reads by name. Replaces file.globals with a
 * copy that has a spare slot per offset of GlobalVars after the last global,
 * for the ones the program lacks. Returns a message when one it needs is
 * missing.
 * @see FTEQW engine/client/pr_csqc.c CSQC_FindGlobals
 */
export function prNamedGlobals(file: ProgsFile): NamedGlobals | string {
  const { strings, globaldefs, header } = file;
  const found = new Map<string, DDef>();
  for (const def of globaldefs) {
    const name = defName(strings, def);
    if (!found.has(name)) found.set(name, def);
  }

  const spare = header.numglobals;
  const map = new Int32Array(GLOBALVARS_COUNT);
  // the slots the program reserves for itself (OFS_*) stay where they are
  for (let i = 0; i < GLOBALVARS_COUNT; i++) map[i] = spare + i;
  for (const [name, ofs, kind] of globalRows) {
    const def = found.get(name);
    if (def === undefined) continue;
    if ((def.type & ~DEF_SAVEGLOBAL) !== defType(kind)) continue;
    map[ofs] = def.ofs;
    if (kind === "vec3") {
      map[ofs + 1] = def.ofs + 1;
      map[ofs + 2] = def.ofs + 2;
    }
  }
  for (const name of REQUIRED_GLOBALS) {
    const ofs = globalRows.find((row) => row[0] === name)![1];
    if (map[ofs] >= spare) return `no global ${name}`;
  }

  const globals = new ArrayBuffer((spare + GLOBALVARS_COUNT) * 4);
  new Uint8Array(globals).set(new Uint8Array(file.globals, 0, spare * 4));
  return { globals, map };
}

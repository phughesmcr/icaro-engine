/**
 * Reads a progs.dat or csprogs.dat into tables, without touching a VM. C casts
 * the loaded file to its structs (pr_edict.c PR_LoadProgs); pr_edict.ts
 * installs the tables this returns in the active VM.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c
 *
 * @module
 */

import { crcInit, crcProcessByte, crcValue } from "../common/crc.ts";
import {
  DDef,
  DEF_SAVEGLOBAL,
  DFunction,
  DPrograms,
  DStatement,
  MAX_PARMS,
  OP_GOTO,
  OP_IF,
  OP_IFNOT,
} from "./pr_comp.ts";
import { ENTVARS_COUNT, GLOBALVARS_COUNT } from "../server/progdefs.ts";

/** sizeof(dprograms_t): 15 int32s */
export const DPROGRAMS_SIZE = 15 * 4;
const DSTATEMENT_SIZE = 8;
const DDEF_SIZE = 8;
const DFUNCTION_SIZE = 7 * 4 + MAX_PARMS;

/** A progs file's tables */
export interface ProgsFile {
  header: DPrograms;
  /** crcBlock of the whole file */
  crc: number;
  /** a view of the file's bytes */
  strings: Uint8Array;
  statements: DStatement[];
  functions: DFunction[];
  globaldefs: DDef[];
  fielddefs: DDef[];
  /** a copy, which the program writes to */
  globals: ArrayBuffer;
}

function prFileCRC(fileData: ArrayBuffer): number {
  const bytes = new Uint8Array(fileData);
  let crc = crcInit();
  for (let i = 0; i < bytes.length; i++) {
    crc = crcProcessByte(crc, bytes[i]);
  }

  return crcValue(crc);
}

export function prParseHeader(fileData: ArrayBuffer): DPrograms {
  const view = new DataView(fileData);
  const int = (index: number): number => view.getInt32(index * 4, true);

  const header = new DPrograms();
  header.version = int(0);
  header.crc = int(1);
  header.ofsStatements = int(2);
  header.numstatements = int(3);
  header.ofsGlobaldefs = int(4);
  header.numglobaldefs = int(5);
  header.ofsFielddefs = int(6);
  header.numfielddefs = int(7);
  header.ofsFunctions = int(8);
  header.numfunctions = int(9);
  header.ofsStrings = int(10);
  header.numstrings = int(11);
  header.ofsGlobals = int(12);
  header.numglobals = int(13);
  header.entityfields = int(14);
  return header;
}

/**
 * Not in C, which trusts these: why the header doesn't fit a file of size
 * bytes, or null if it does. Every lump it names must lie in the file, an
 * edict's fields must be addressable (16 bits, pr_exec.ts) and hold the system
 * fields (entvars_t), and the globals must hold the parms and the system
 * globals (globalvars_t). The engine reads and writes both without checking.
 */
export function prHeaderError(
  header: DPrograms,
  size: number,
): string | null {
  const fits = (ofs: number, count: number, bytes: number): boolean =>
    ofs >= 0 && count >= 0 && ofs + count * bytes <= size;

  if (
    !fits(header.ofsStatements, header.numstatements, DSTATEMENT_SIZE) ||
    !fits(header.ofsGlobaldefs, header.numglobaldefs, DDEF_SIZE) ||
    !fits(header.ofsFielddefs, header.numfielddefs, DDEF_SIZE) ||
    !fits(header.ofsFunctions, header.numfunctions, DFUNCTION_SIZE) ||
    !fits(header.ofsStrings, header.numstrings, 1) ||
    !fits(header.ofsGlobals, header.numglobals, 4) ||
    header.entityfields < 0 || header.entityfields > 0x10000
  ) {
    return "is truncated or malformed";
  }
  if (header.numglobals < GLOBALVARS_COUNT) {
    return "has " + header.numglobals + " globals, fewer than the " +
      GLOBALVARS_COUNT + " system globals";
  }
  if (header.entityfields < ENTVARS_COUNT) {
    return "has " + header.entityfields + " entity fields, fewer than the " +
      ENTVARS_COUNT + " system fields";
  }
  return null;
}

/**
 * Deliberate deviation from id, whose operands are all signed: global offsets
 * are unsigned, as in QuakeSpasm and Ironwail (pr_exec.c OPA, OPB, OPC), so a
 * progs can have 65536 globals. Branch offsets stay signed.
 */
function prParseStatements(
  view: DataView,
  ofs: number,
  count: number,
): DStatement[] {
  const statements: DStatement[] = [];
  for (let i = 0; i < count; i++, ofs += DSTATEMENT_SIZE) {
    const st = new DStatement();
    st.op = view.getUint16(ofs, true);
    st.a = st.op === OP_GOTO ?
      view.getInt16(ofs + 2, true) :
      view.getUint16(ofs + 2, true);
    st.b = st.op === OP_IF || st.op === OP_IFNOT ?
      view.getInt16(ofs + 4, true) :
      view.getUint16(ofs + 4, true);
    st.c = view.getUint16(ofs + 6, true);
    statements.push(st);
  }

  return statements;
}

function prParseFunctions(
  view: DataView,
  ofs: number,
  count: number,
): DFunction[] {
  const functions: DFunction[] = [];
  for (let i = 0; i < count; i++, ofs += DFUNCTION_SIZE) {
    const f = new DFunction();
    f.firstStatement = view.getInt32(ofs, true);
    f.parmStart = view.getInt32(ofs + 4, true);
    f.locals = view.getInt32(ofs + 8, true);
    f.profile = view.getInt32(ofs + 12, true);
    f.sName = view.getInt32(ofs + 16, true);
    f.sFile = view.getInt32(ofs + 20, true);
    f.numparms = view.getInt32(ofs + 24, true);
    for (let j = 0; j < MAX_PARMS; j++) {
      f.parmSize[j] = view.getUint8(ofs + 28 + j);
    }
    functions.push(f);
  }

  return functions;
}

function prParseDefs(view: DataView, ofs: number, count: number): DDef[] {
  const defs: DDef[] = [];
  for (let i = 0; i < count; i++, ofs += DDEF_SIZE) {
    const def = new DDef();
    def.type = view.getUint16(ofs, true);
    def.ofs = view.getUint16(ofs + 2, true);
    def.sName = view.getInt32(ofs + 4, true);
    defs.push(def);
  }

  return defs;
}

/**
 * The tables of a progs file whose header the caller has checked, or the
 * message of the error in them
 */
export function prParseProgs(
  fileData: ArrayBuffer,
  header: DPrograms,
): ProgsFile | string {
  const view = new DataView(fileData);

  const fielddefs = prParseDefs(
    view,
    header.ofsFielddefs,
    header.numfielddefs,
  );
  if (fielddefs.some((def) => (def.type & DEF_SAVEGLOBAL) !== 0)) {
    return "PR_LoadProgs: pr_fielddefs[i].type & DEF_SAVEGLOBAL";
  }

  return {
    header,
    crc: prFileCRC(fileData),
    strings: new Uint8Array(fileData, header.ofsStrings, header.numstrings),
    statements: prParseStatements(
      view,
      header.ofsStatements,
      header.numstatements,
    ),
    functions: prParseFunctions(
      view,
      header.ofsFunctions,
      header.numfunctions,
    ),
    globaldefs: prParseDefs(
      view,
      header.ofsGlobaldefs,
      header.numglobaldefs,
    ),
    fielddefs,
    globals: new Uint8Array(
      fileData,
      header.ofsGlobals,
      header.numglobals * 4,
    ).slice().buffer,
  };
}

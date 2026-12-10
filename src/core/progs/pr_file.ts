/**
 * Reads a progs.dat or csprogs.dat into tables, without touching a VM. C casts
 * the loaded file to its structs (pr_edict.c PR_LoadProgs); pr_edict.ts
 * installs the tables this returns in the active VM.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c
 *
 * @module
 */

import { CRC_Init, CRC_ProcessByte, CRC_Value } from "../common/crc.ts";
import {
  ddef_t,
  DEF_SAVEGLOBAL,
  dfunction_t,
  dprograms_t,
  dstatement_t,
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
export interface progs_file_t {
  header: dprograms_t;
  /** CRC_Block of the whole file */
  crc: number;
  /** a view of the file's bytes */
  strings: Uint8Array;
  statements: dstatement_t[];
  functions: dfunction_t[];
  globaldefs: ddef_t[];
  fielddefs: ddef_t[];
  /** a copy, which the program writes to */
  globals: ArrayBuffer;
}

function PR_FileCRC(fileData: ArrayBuffer): number {
  const bytes = new Uint8Array(fileData);
  let crc = CRC_Init();
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_ProcessByte(crc, bytes[i]);
  }

  return CRC_Value(crc);
}

export function PR_ParseHeader(fileData: ArrayBuffer): dprograms_t {
  const view = new DataView(fileData);
  const int = (index: number): number => view.getInt32(index * 4, true);

  const header = new dprograms_t();
  header.version = int(0);
  header.crc = int(1);
  header.ofs_statements = int(2);
  header.numstatements = int(3);
  header.ofs_globaldefs = int(4);
  header.numglobaldefs = int(5);
  header.ofs_fielddefs = int(6);
  header.numfielddefs = int(7);
  header.ofs_functions = int(8);
  header.numfunctions = int(9);
  header.ofs_strings = int(10);
  header.numstrings = int(11);
  header.ofs_globals = int(12);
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
export function PR_HeaderError(
  header: dprograms_t,
  size: number,
): string | null {
  const fits = (ofs: number, count: number, bytes: number): boolean =>
    ofs >= 0 && count >= 0 && ofs + count * bytes <= size;

  if (
    !fits(header.ofs_statements, header.numstatements, DSTATEMENT_SIZE) ||
    !fits(header.ofs_globaldefs, header.numglobaldefs, DDEF_SIZE) ||
    !fits(header.ofs_fielddefs, header.numfielddefs, DDEF_SIZE) ||
    !fits(header.ofs_functions, header.numfunctions, DFUNCTION_SIZE) ||
    !fits(header.ofs_strings, header.numstrings, 1) ||
    !fits(header.ofs_globals, header.numglobals, 4) ||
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
function PR_ParseStatements(
  view: DataView,
  ofs: number,
  count: number,
): dstatement_t[] {
  const statements: dstatement_t[] = [];
  for (let i = 0; i < count; i++, ofs += DSTATEMENT_SIZE) {
    const st = new dstatement_t();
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

function PR_ParseFunctions(
  view: DataView,
  ofs: number,
  count: number,
): dfunction_t[] {
  const functions: dfunction_t[] = [];
  for (let i = 0; i < count; i++, ofs += DFUNCTION_SIZE) {
    const f = new dfunction_t();
    f.first_statement = view.getInt32(ofs, true);
    f.parm_start = view.getInt32(ofs + 4, true);
    f.locals = view.getInt32(ofs + 8, true);
    f.profile = view.getInt32(ofs + 12, true);
    f.s_name = view.getInt32(ofs + 16, true);
    f.s_file = view.getInt32(ofs + 20, true);
    f.numparms = view.getInt32(ofs + 24, true);
    for (let j = 0; j < MAX_PARMS; j++) {
      f.parm_size[j] = view.getUint8(ofs + 28 + j);
    }
    functions.push(f);
  }

  return functions;
}

function PR_ParseDefs(view: DataView, ofs: number, count: number): ddef_t[] {
  const defs: ddef_t[] = [];
  for (let i = 0; i < count; i++, ofs += DDEF_SIZE) {
    const def = new ddef_t();
    def.type = view.getUint16(ofs, true);
    def.ofs = view.getUint16(ofs + 2, true);
    def.s_name = view.getInt32(ofs + 4, true);
    defs.push(def);
  }

  return defs;
}

/**
 * The tables of a progs file whose header the caller has checked, or the
 * message of the error in them
 */
export function PR_ParseProgs(
  fileData: ArrayBuffer,
  header: dprograms_t,
): progs_file_t | string {
  const view = new DataView(fileData);

  const fielddefs = PR_ParseDefs(
    view,
    header.ofs_fielddefs,
    header.numfielddefs,
  );
  if (fielddefs.some((def) => (def.type & DEF_SAVEGLOBAL) !== 0)) {
    return "PR_LoadProgs: pr_fielddefs[i].type & DEF_SAVEGLOBAL";
  }

  return {
    header,
    crc: PR_FileCRC(fileData),
    strings: new Uint8Array(fileData, header.ofs_strings, header.numstrings),
    statements: PR_ParseStatements(
      view,
      header.ofs_statements,
      header.numstatements,
    ),
    functions: PR_ParseFunctions(
      view,
      header.ofs_functions,
      header.numfunctions,
    ),
    globaldefs: PR_ParseDefs(
      view,
      header.ofs_globaldefs,
      header.numglobaldefs,
    ),
    fielddefs,
    globals: new Uint8Array(
      fileData,
      header.ofs_globals,
      header.numglobals * 4,
    ).slice().buffer,
  };
}

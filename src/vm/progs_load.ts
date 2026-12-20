/**
 * Reads a progs.dat or csprogs.dat into tables, without touching a VM. C casts
 * the loaded file to its structs (pr_edict.c PR_LoadProgs); progs_init.ts
 * installs the tables this returns in the active VM.
 *
 * Origin: WinQuake/pr_edict.c; Ironwail Quake/pr_edict.c
 *
 * @module
 */

import { crcInit, crcProcessByte, crcValue } from "../util/crc.ts";
import {
  DDef,
  DEF_SAVEGLOBAL,
  DFunction,
  DPrograms,
  ev_vector,
  MAX_PARMS,
  OP_ADDRESS,
  OP_BITOR,
  OP_CASE,
  OP_CASERANGE,
  OP_CONV_FU64,
  OP_CSTATE,
  OP_CWSTATE,
  OP_GADDRESS,
  OP_GOTO,
  OP_IF,
  OP_IF_F,
  OP_IF_S,
  OP_IFNOT,
  OP_IFNOT_F,
  OP_IFNOT_S,
  OP_POP,
  OP_PUSH,
  OP_STOREP_ENT,
  OP_STOREP_F,
  OP_STOREP_FLD,
  OP_STOREP_FNC,
  OP_STOREP_I,
  OP_STOREP_S,
  OP_STOREP_V,
  OP_SWITCH_E,
  OP_SWITCH_F,
  OP_SWITCH_FNC,
  OP_SWITCH_I,
  OP_SWITCH_S,
  OP_SWITCH_V,
  OP_UNUSED,
  OPX_ADDRESS,
  OPX_STOREP_V,
  prDefType,
  PROG_EXTENDEDVERSION,
  PROG_SECONDARYVERSION16,
  PROG_SECONDARYVERSION32,
  PROG_VERSION,
} from "./opcodes.ts";
import { ENTVARS_COUNT } from "./entvars.ts";
import { GLOBALVARS_COUNT } from "./progdefs.ts";

/** sizeof(dprograms_t): 15 int32s */
export const DPROGRAMS_SIZE = 15 * 4;
/**
 * Version 7's header: id's 15 int32s and eight of FTE's
 * @see FTEQW engine/qclib/pr_comp.h dprograms_t
 */
const DPROGRAMS7_SIZE = 23 * 4;
const DFUNCTION_SIZE = 7 * 4 + MAX_PARMS;

/** A progs file's tables */
export interface ProgsFile {
  header: DPrograms;
  /** crcBlock of the whole file */
  crc: number;
  /** a view of the file's bytes */
  strings: Uint8Array;
  /** four int32 a statement: op, a, b, c */
  code: Int32Array;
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

  // FTE's extension, which only version 7 has, and only if the file is long
  // enough for it (prHeaderError refuses a version 7 file that isn't)
  if (
    header.version === PROG_EXTENDEDVERSION &&
    fileData.byteLength >= DPROGRAMS7_SIZE
  ) {
    header.ofsfiles = int(15);
    header.ofslinenums = int(16);
    header.ofsbodylessfuncs = int(17);
    header.numbodylessfuncs = int(18);
    header.ofsTypes = int(19);
    header.numtypes = int(20);
    header.blockscompressed = int(21);
    header.secondaryversion = int(22);
    header.bits = header.secondaryversion === PROG_SECONDARYVERSION32 ? 32 : 16;
  }
  return header;
}

/**
 * Whether a progs file's version is one the VM runs: 6, or FTE's 7 with
 * either of its own secondary versions. Not in C, which checks only 6. The
 * other version 7 formats (Hexen II's, KKQWSV's) and FTE's compressed blocks
 * are refused. Returns the reason, or null.
 * @see FTEQW engine/qclib/pr_edict.c PR_LoadProgs
 */
export function prVersionError(header: DPrograms): string | null {
  if (header.version === PROG_VERSION) {
    return null;
  }
  if (header.version !== PROG_EXTENDEDVERSION) {
    return "has wrong version number (" + header.version + " should be " +
      PROG_VERSION + " or " + PROG_EXTENDEDVERSION + ")";
  }
  if (
    header.secondaryversion !== PROG_SECONDARYVERSION16 &&
    header.secondaryversion !== PROG_SECONDARYVERSION32
  ) {
    return "is a version 7 progs this engine can't run (not FTE's)";
  }
  if (header.blockscompressed !== 0) {
    // Deliberate deviation from FTE, which inflates them (zlib)
    return "has compressed blocks, which are not supported";
  }
  return null;
}

/**
 * Not in C, which trusts these: why the header doesn't fit a file of size
 * bytes, or null if it does. Every lump it names must lie in the file, an
 * edict's fields must be addressable (16 bits, exec.ts) and hold the system
 * fields (EntVars), and the globals must hold the parms and the system
 * globals (GlobalVars). The engine reads and writes both without checking.
 * A program built for another engine's header (layout.ts) is made to fit
 * those two, so only the profile's own is held to their sizes (fixedLayout).
 */
export function prHeaderError(
  header: DPrograms,
  size: number,
  fixedLayout = true,
): string | null {
  const fits = (ofs: number, count: number, bytes: number): boolean =>
    ofs >= 0 && count >= 0 && ofs + count * bytes <= size;

  // a 32-bit file's statements and defs are twice, and 12 bytes for a def
  const wide = header.bits === 32;
  const statementSize = wide ? 16 : 8;
  const defSize = wide ? 12 : 8;
  if (header.version === PROG_EXTENDEDVERSION && size < DPROGRAMS7_SIZE) {
    return "is truncated or malformed";
  }
  if (
    !fits(header.ofsStatements, header.numstatements, statementSize) ||
    !fits(header.ofsGlobaldefs, header.numglobaldefs, defSize) ||
    !fits(header.ofsFielddefs, header.numfielddefs, defSize) ||
    !fits(header.ofsFunctions, header.numfunctions, DFUNCTION_SIZE) ||
    !fits(header.ofsStrings, header.numstrings, 1) ||
    !fits(header.ofsGlobals, header.numglobals, 4) ||
    header.entityfields < 0 || header.entityfields > 0x10000
  ) {
    return "is truncated or malformed";
  }
  if (!fixedLayout) return null;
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
 * Which of a statement's operands are signed jump offsets, not unsigned global
 * offsets: 1 for a, 2 for b and 4 for c, and 0 for the rest.
 * @see FTEQW engine/qclib/pr_edict.c PR_LoadProgs
 */
function prSignedOperands(op: number): number {
  switch (op) {
    case OP_GOTO:
      return 1;
    case OP_IF:
    case OP_IFNOT:
    case OP_IF_S:
    case OP_IFNOT_S:
    case OP_IF_F:
    case OP_IFNOT_F:
    case OP_SWITCH_F:
    case OP_SWITCH_V:
    case OP_SWITCH_S:
    case OP_SWITCH_E:
    case OP_SWITCH_FNC:
    case OP_SWITCH_I:
    case OP_CASE:
      return 2;
    case OP_CASERANGE:
      return 4;
    default:
      return 0;
  }
}

/**
 * Deliberate deviation from id, whose operands are all signed: global offsets
 * are unsigned, as in QuakeSpasm and Ironwail (pr_exec.c OPA, OPB, OPC), so a
 * progs can have 65536 globals. Branch offsets stay signed. A version 7 file's
 * statements are 16 or 32 bits wide (FTE's dstatement16_t and dstatement32_t).
 */
function prParseStatements(
  view: DataView,
  ofs: number,
  count: number,
  bits: number,
): Int32Array {
  const code = new Int32Array(count * 4);
  const wide = bits === 32;
  const size = wide ? 16 : 8;
  for (let i = 0, o = 0; i < count; i++, o += 4, ofs += size) {
    if (wide) {
      // an opcode past 2^31 reads back unsigned (prExtendStatements); such an
      // offset can't be a global of this VM either way
      code[o] = view.getUint32(ofs, true);
      code[o + 1] = view.getInt32(ofs + 4, true);
      code[o + 2] = view.getInt32(ofs + 8, true);
      code[o + 3] = view.getInt32(ofs + 12, true);
    } else {
      const op = view.getUint16(ofs, true);
      const signed = prSignedOperands(op);
      code[o] = op;
      code[o + 1] = (signed & 1) !== 0 ?
        view.getInt16(ofs + 2, true) :
        view.getUint16(ofs + 2, true);
      code[o + 2] = (signed & 2) !== 0 ?
        view.getInt16(ofs + 4, true) :
        view.getUint16(ofs + 4, true);
      code[o + 3] = (signed & 4) !== 0 ?
        view.getInt16(ofs + 6, true) :
        view.getUint16(ofs + 6, true);
    }
  }

  return code;
}

/**
 * Rewrites the statements of a program with FTE's opcodes (version 7) for the
 * interpreter, and returns the message of the first one it can't run, or null.
 * Opcodes whose meaning differs from id's get Icaro's own (OPX_*, opcodes.ts);
 * the interpreter's version 6 cases stay as they are. Deliberate deviation:
 * FTE's stack opcodes (OP_PUSH, OP_POP), its Hexen 2 state ops (OP_CSTATE,
 * OP_CWSTATE), OP_GADDRESS, OP_UNUSED and any number past FTE's last one are
 * refused at load, not when run.
 * @see FTEQW engine/qclib/pr_edict.c PR_LoadProgs
 */
export function prExtendStatements(code: Int32Array): string | null {
  for (let o = 0; o < code.length; o += 4) {
    const op = code[o] >>> 0;
    switch (op) {
      case OP_ADDRESS:
        code[o] = OPX_ADDRESS;
        break;
      case OP_STOREP_V:
        code[o] = OPX_STOREP_V;
        break;
      case OP_STOREP_F:
      case OP_STOREP_S:
      case OP_STOREP_ENT:
      case OP_STOREP_FLD:
      case OP_STOREP_FNC:
        code[o] = OP_STOREP_I;
        break;
      case OP_CSTATE:
      case OP_CWSTATE:
      case OP_GADDRESS:
      case OP_UNUSED:
      case OP_PUSH:
      case OP_POP:
        return "statement " + o / 4 + ": opcode " + op + " is not supported";
      default:
        if (op > OP_CONV_FU64) {
          return "statement " + o / 4 + ": unknown opcode " + op;
        }
    }
  }

  return null;
}

/**
 * A version 6 program has id's opcodes only, as in every engine but FTE's: one
 * past OP_BITOR stays "Bad opcode" when it runs (the interpreter's switch,
 * which runs FTE's for a version 7 file, takes it for a number it has no case
 * for once 0x10000 is set).
 */
function prHideExtendedOps(code: Int32Array): void {
  for (let o = 0; o < code.length; o += 4) {
    if (code[o] > OP_BITOR) code[o] |= 0x10000;
  }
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

/** FTE's ddef16_t (id's) or ddef32_t */
function prParseDefs(
  view: DataView,
  ofs: number,
  count: number,
  bits: number,
): DDef[] {
  const defs: DDef[] = [];
  const wide = bits === 32;
  for (let i = 0; i < count; i++, ofs += wide ? 12 : 8) {
    const def = new DDef();
    if (wide) {
      def.type = view.getUint32(ofs, true);
      def.ofs = view.getUint32(ofs + 4, true);
      def.sName = view.getInt32(ofs + 8, true);
    } else {
      def.type = view.getUint16(ofs, true);
      def.ofs = view.getUint16(ofs + 2, true);
      def.sName = view.getInt32(ofs + 4, true);
    }
    defs.push(def);
  }

  return defs;
}

/**
 * Not in C, which trusts the file: the message for the first def of defs whose
 * words (a vector's three, else one) lie outside the limit words of what it
 * indexes, or null. The type doesn't excuse a def: the engine finds a global
 * or field by its name (edFindFieldOffset("alpha")) and reads and writes at
 * the offset, whatever type it says.
 */
function prDefsError(defs: DDef[], limit: number, what: string): string | null {
  // def 0 is qcc's null def, at offset 0 even in a progs with no fields
  for (let i = 1; i < defs.length; i++) {
    const def = defs[i];
    const words = prDefType(def.type) === ev_vector ? 3 : 1;
    if (def.ofs + words > limit) {
      return what + " def " + i + " (" + def.ofs +
        ") is outside the " + limit + " " + what + "s";
    }
  }
  return null;
}

/**
 * Not in C, which trusts the file: the message for the first function whose
 * locals or parms the engine can't copy, or null. A negative locals or
 * parmStart, and a parmStart past the globals, can't be a function's;
 * prEnterFunction loops over its numparms (a negative one, fteqcc's mark of a
 * function with a variable number of parms, copies none), so a huge number
 * would hang it. A builtin's (negative first statement) record is not read; a
 * function that starts at statement 0 is called like any other. The end of
 * parmStart + locals is not checked against the globals: fteqcc counts an
 * extra word in locals for each component of a local vector the code uses,
 * so the last function's can run past them, and a read there is 0 and a write
 * is dropped (an Int32Array's).
 */
function prFunctionsError(
  functions: DFunction[],
  numglobals: number,
): string | null {
  for (let i = 0; i < functions.length; i++) {
    const f = functions[i];
    if (f.firstStatement < 0) continue;
    if (f.locals < 0 || f.parmStart < 0 || f.parmStart > numglobals) {
      return "function " + i + " has " + f.locals +
        " locals at " + f.parmStart + ", outside the " + numglobals +
        " globals";
    }
    if (f.numparms > MAX_PARMS) {
      return "function " + i + " has " + f.numparms +
        " parms, more than " + MAX_PARMS;
    }
  }
  return null;
}

/**
 * The tables of a progs file whose header the caller has checked, or the
 * message of the error in them. The message names no file (the caller knows
 * which one it is loading: progs.dat, csprogs.dat), except C's own text, which
 * starts "PR_LoadProgs:".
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
    header.bits,
  );
  if (fielddefs.some((def) => (def.type & DEF_SAVEGLOBAL) !== 0)) {
    return "PR_LoadProgs: pr_fielddefs[i].type & DEF_SAVEGLOBAL";
  }

  const fieldError = prDefsError(fielddefs, header.entityfields, "field");
  if (fieldError !== null) return fieldError;

  const globaldefs = prParseDefs(
    view,
    header.ofsGlobaldefs,
    header.numglobaldefs,
    header.bits,
  );
  const globalError = prDefsError(globaldefs, header.numglobals, "global");
  if (globalError !== null) return globalError;

  const functions = prParseFunctions(
    view,
    header.ofsFunctions,
    header.numfunctions,
  );
  const functionError = prFunctionsError(functions, header.numglobals);
  if (functionError !== null) return functionError;

  const code = prParseStatements(
    view,
    header.ofsStatements,
    header.numstatements,
    header.bits,
  );
  if (header.version === PROG_EXTENDEDVERSION) {
    const error = prExtendStatements(code);
    if (error !== null) return error; // the caller names the file
  } else {
    prHideExtendedOps(code);
  }

  return {
    header,
    crc: prFileCRC(fileData),
    strings: new Uint8Array(fileData, header.ofsStrings, header.numstrings),
    code,
    functions,
    globaldefs,
    fielddefs,
    globals: new Uint8Array(
      fileData,
      header.ofsGlobals,
      header.numglobals * 4,
    ).slice().buffer,
  };
}

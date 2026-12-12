/**
 * The definitions a progs file shares with qcc: types, opcodes and the layout
 * of its tables. C's func_t and string_t are plain numbers here.
 *
 * Origin: WinQuake/pr_comp.h; Ironwail Quake/pr_comp.h
 *
 * @module
 */

/** EType: the type of a def, without DEF_SAVEGLOBAL */
export const ev_void = 0;
export const ev_string = 1;
export const ev_float = 2;
export const ev_vector = 3;
export const ev_entity = 4;
export const ev_field = 5;
export const ev_function = 6;
export const ev_pointer = 7;
/** Ironwail pr_comp.h: a 32-bit integer, which only extension defs use */
export const ev_ext_integer = 8;

/** @see WinQuake/pr_comp.h etype_t */
type EType =
  | typeof ev_void
  | typeof ev_string
  | typeof ev_float
  | typeof ev_vector
  | typeof ev_entity
  | typeof ev_field
  | typeof ev_function
  | typeof ev_pointer
  | typeof ev_ext_integer;

// global offsets for parameter passing
export const OFS_NULL = 0;
export const OFS_RETURN = 1;
export const OFS_PARM0 = 4; // leave 3 ofs for each parm to hold vectors
export const OFS_PARM1 = 7;
export const OFS_PARM2 = 10;
export const OFS_PARM3 = 13;
export const OFS_PARM4 = 16;
export const OFS_PARM5 = 19;
export const OFS_PARM6 = 22;
export const OFS_PARM7 = 25;
export const RESERVED_OFS = 28;

// opcodes
export const OP_DONE = 0;
export const OP_MUL_F = 1;
export const OP_MUL_V = 2;
export const OP_MUL_FV = 3;
export const OP_MUL_VF = 4;
export const OP_DIV_F = 5;
export const OP_ADD_F = 6;
export const OP_ADD_V = 7;
export const OP_SUB_F = 8;
export const OP_SUB_V = 9;

export const OP_EQ_F = 10;
export const OP_EQ_V = 11;
export const OP_EQ_S = 12;
export const OP_EQ_E = 13;
export const OP_EQ_FNC = 14;

export const OP_NE_F = 15;
export const OP_NE_V = 16;
export const OP_NE_S = 17;
export const OP_NE_E = 18;
export const OP_NE_FNC = 19;

export const OP_LE = 20;
export const OP_GE = 21;
export const OP_LT = 22;
export const OP_GT = 23;

export const OP_LOAD_F = 24;
export const OP_LOAD_V = 25;
export const OP_LOAD_S = 26;
export const OP_LOAD_ENT = 27;
export const OP_LOAD_FLD = 28;
export const OP_LOAD_FNC = 29;

export const OP_ADDRESS = 30;

export const OP_STORE_F = 31;
export const OP_STORE_V = 32;
export const OP_STORE_S = 33;
export const OP_STORE_ENT = 34;
export const OP_STORE_FLD = 35;
export const OP_STORE_FNC = 36;

export const OP_STOREP_F = 37;
export const OP_STOREP_V = 38;
export const OP_STOREP_S = 39;
export const OP_STOREP_ENT = 40;
export const OP_STOREP_FLD = 41;
export const OP_STOREP_FNC = 42;

export const OP_RETURN = 43;
export const OP_NOT_F = 44;
export const OP_NOT_V = 45;
export const OP_NOT_S = 46;
export const OP_NOT_ENT = 47;
export const OP_NOT_FNC = 48;
export const OP_IF = 49;
export const OP_IFNOT = 50;
export const OP_CALL0 = 51;
export const OP_CALL1 = 52;
export const OP_CALL2 = 53;
export const OP_CALL3 = 54;
export const OP_CALL4 = 55;
export const OP_CALL5 = 56;
export const OP_CALL6 = 57;
export const OP_CALL7 = 58;
export const OP_CALL8 = 59;
export const OP_STATE = 60;
export const OP_GOTO = 61;
export const OP_AND = 62;
export const OP_OR = 63;

export const OP_BITAND = 64;
export const OP_BITOR = 65;

// FTE's opcodes past id's, numbered as qclib/pr_comp.h's enum is. FTE's
// OP_LE_F to OP_GT_F, OP_IF_I, OP_IFNOT_I, OP_AND_F, OP_OR_F, OP_BITAND_F and
// OP_BITOR_F are id's OP_LE to OP_GT, OP_IF, OP_IFNOT, OP_AND, OP_OR, OP_BITAND
// and OP_BITOR above.
export const OP_MULSTORE_F = 66;
export const OP_MULSTORE_VF = 67;
export const OP_MULSTOREP_F = 68;
export const OP_MULSTOREP_VF = 69;
export const OP_DIVSTORE_F = 70;
export const OP_DIVSTOREP_F = 71;
export const OP_ADDSTORE_F = 72;
export const OP_ADDSTORE_V = 73;
export const OP_ADDSTOREP_F = 74;
export const OP_ADDSTOREP_V = 75;
export const OP_SUBSTORE_F = 76;
export const OP_SUBSTORE_V = 77;
export const OP_SUBSTOREP_F = 78;
export const OP_SUBSTOREP_V = 79;
export const OP_FETCH_GBL_F = 80;
export const OP_FETCH_GBL_V = 81;
export const OP_FETCH_GBL_S = 82;
export const OP_FETCH_GBL_E = 83;
export const OP_FETCH_GBL_FNC = 84;
export const OP_CSTATE = 85;
export const OP_CWSTATE = 86;
export const OP_THINKTIME = 87;
export const OP_BITSETSTORE_F = 88;
export const OP_BITSETSTOREP_F = 89;
export const OP_BITCLRSTORE_F = 90;
export const OP_BITCLRSTOREP_F = 91;
export const OP_RAND0 = 92;
export const OP_RAND1 = 93;
export const OP_RAND2 = 94;
export const OP_RANDV0 = 95;
export const OP_RANDV1 = 96;
export const OP_RANDV2 = 97;
export const OP_SWITCH_F = 98;
export const OP_SWITCH_V = 99;
export const OP_SWITCH_S = 100;
export const OP_SWITCH_E = 101;
export const OP_SWITCH_FNC = 102;
export const OP_CASE = 103;
export const OP_CASERANGE = 104;
export const OP_CALL1H = 105;
export const OP_CALL2H = 106;
export const OP_CALL3H = 107;
export const OP_CALL4H = 108;
export const OP_CALL5H = 109;
export const OP_CALL6H = 110;
export const OP_CALL7H = 111;
export const OP_CALL8H = 112;
export const OP_STORE_I = 113;
export const OP_STORE_IF = 114;
export const OP_STORE_FI = 115;
export const OP_ADD_I = 116;
export const OP_ADD_FI = 117;
export const OP_ADD_IF = 118;
export const OP_SUB_I = 119;
export const OP_SUB_FI = 120;
export const OP_SUB_IF = 121;
export const OP_CONV_ITOF = 122;
export const OP_CONV_FTOI = 123;
export const OP_LOADP_ITOF = 124;
export const OP_LOADP_FTOI = 125;
export const OP_LOAD_I = 126;
export const OP_STOREP_I = 127;
export const OP_STOREP_IF = 128;
export const OP_STOREP_FI = 129;
export const OP_BITAND_I = 130;
export const OP_BITOR_I = 131;
export const OP_MUL_I = 132;
export const OP_DIV_I = 133;
export const OP_EQ_I = 134;
export const OP_NE_I = 135;
export const OP_IFNOT_S = 136;
export const OP_IF_S = 137;
export const OP_NOT_I = 138;
export const OP_DIV_VF = 139;
export const OP_BITXOR_I = 140;
export const OP_RSHIFT_I = 141;
export const OP_LSHIFT_I = 142;
export const OP_GLOBALADDRESS = 143;
export const OP_ADD_PIW = 144;
export const OP_LOADA_F = 145;
export const OP_LOADA_V = 146;
export const OP_LOADA_S = 147;
export const OP_LOADA_ENT = 148;
export const OP_LOADA_FLD = 149;
export const OP_LOADA_FNC = 150;
export const OP_LOADA_I = 151;
export const OP_STORE_P = 152;
export const OP_LOAD_P = 153;
export const OP_LOADP_F = 154;
export const OP_LOADP_V = 155;
export const OP_LOADP_S = 156;
export const OP_LOADP_ENT = 157;
export const OP_LOADP_FLD = 158;
export const OP_LOADP_FNC = 159;
export const OP_LOADP_I = 160;
export const OP_LE_I = 161;
export const OP_GE_I = 162;
export const OP_LT_I = 163;
export const OP_GT_I = 164;
export const OP_LE_IF = 165;
export const OP_GE_IF = 166;
export const OP_LT_IF = 167;
export const OP_GT_IF = 168;
export const OP_LE_FI = 169;
export const OP_GE_FI = 170;
export const OP_LT_FI = 171;
export const OP_GT_FI = 172;
export const OP_EQ_IF = 173;
export const OP_EQ_FI = 174;
export const OP_ADD_SF = 175;
export const OP_SUB_S = 176;
export const OP_STOREP_C = 177;
export const OP_LOADP_C = 178;
export const OP_MUL_IF = 179;
export const OP_MUL_FI = 180;
export const OP_MUL_VI = 181;
export const OP_MUL_IV = 182;
export const OP_DIV_IF = 183;
export const OP_DIV_FI = 184;
export const OP_BITAND_IF = 185;
export const OP_BITOR_IF = 186;
export const OP_BITAND_FI = 187;
export const OP_BITOR_FI = 188;
export const OP_AND_I = 189;
export const OP_OR_I = 190;
export const OP_AND_IF = 191;
export const OP_OR_IF = 192;
export const OP_AND_FI = 193;
export const OP_OR_FI = 194;
export const OP_NE_IF = 195;
export const OP_NE_FI = 196;
export const OP_GSTOREP_I = 197;
export const OP_GSTOREP_F = 198;
export const OP_GSTOREP_ENT = 199;
export const OP_GSTOREP_FLD = 200;
export const OP_GSTOREP_S = 201;
export const OP_GSTOREP_FNC = 202;
export const OP_GSTOREP_V = 203;
export const OP_GADDRESS = 204;
export const OP_GLOAD_I = 205;
export const OP_GLOAD_F = 206;
export const OP_GLOAD_FLD = 207;
export const OP_GLOAD_ENT = 208;
export const OP_GLOAD_S = 209;
export const OP_GLOAD_FNC = 210;
export const OP_BOUNDCHECK = 211;
export const OP_UNUSED = 212;
export const OP_PUSH = 213;
export const OP_POP = 214;
export const OP_SWITCH_I = 215;
export const OP_GLOAD_V = 216;
export const OP_IF_F = 217;
export const OP_IFNOT_F = 218;
export const OP_STOREF_V = 219;
export const OP_STOREF_F = 220;
export const OP_STOREF_S = 221;
export const OP_STOREF_I = 222;
export const OP_STOREP_I8 = 223;
export const OP_LOADP_U8 = 224;
export const OP_LE_U = 225;
export const OP_LT_U = 226;
export const OP_DIV_U = 227;
export const OP_RSHIFT_U = 228;
export const OP_ADD_I64 = 229;
export const OP_SUB_I64 = 230;
export const OP_MUL_I64 = 231;
export const OP_DIV_I64 = 232;
export const OP_BITAND_I64 = 233;
export const OP_BITOR_I64 = 234;
export const OP_BITXOR_I64 = 235;
export const OP_LSHIFT_I64I = 236;
export const OP_RSHIFT_I64I = 237;
export const OP_LE_I64 = 238;
export const OP_LT_I64 = 239;
export const OP_EQ_I64 = 240;
export const OP_NE_I64 = 241;
export const OP_LE_U64 = 242;
export const OP_LT_U64 = 243;
export const OP_DIV_U64 = 244;
export const OP_RSHIFT_U64I = 245;
export const OP_STORE_I64 = 246;
export const OP_STOREP_I64 = 247;
export const OP_STOREF_I64 = 248;
export const OP_LOAD_I64 = 249;
export const OP_LOADA_I64 = 250;
export const OP_LOADP_I64 = 251;
export const OP_CONV_UI64 = 252;
export const OP_CONV_II64 = 253;
export const OP_CONV_I64I = 254;
export const OP_CONV_FD = 255;
export const OP_CONV_DF = 256;
export const OP_CONV_I64F = 257;
export const OP_CONV_FI64 = 258;
export const OP_CONV_I64D = 259;
export const OP_CONV_DI64 = 260;
export const OP_ADD_D = 261;
export const OP_SUB_D = 262;
export const OP_MUL_D = 263;
export const OP_DIV_D = 264;
export const OP_LE_D = 265;
export const OP_LT_D = 266;
export const OP_EQ_D = 267;
export const OP_NE_D = 268;
export const OP_STOREP_I16 = 269;
export const OP_LOADP_I16 = 270;
export const OP_LOADP_U16 = 271;
export const OP_LOADP_I8 = 272;
export const OP_BITEXTEND_I = 273;
export const OP_BITEXTEND_U = 274;
export const OP_BITCOPY_I = 275;
export const OP_CONV_UF = 276;
export const OP_CONV_FU = 277;
export const OP_CONV_U64D = 278;
export const OP_CONV_DU64 = 279;
export const OP_CONV_U64F = 280;
export const OP_CONV_FU64 = 281;

// Icaro's own opcodes, which a program's load (pr_edict.ts) writes in place of
// two of id's, so the interpreter's v6 cases stay as they are. In a program
// with FTE's opcodes OP_ADDRESS is a byte pointer (pr_pointer.ts) and
// OP_STOREP_V takes an index, as FTE's do (execloop.h); OP_STOREP_F, _S, _ENT,
// _FLD and _FNC become FTE's OP_STOREP_I, which they equal there.
export const OPX_ADDRESS = 300;
export const OPX_STOREP_V = 301;
/** One past the last opcode the interpreter runs */
export const OPX_COUNT = 302;

// DStatement - bytecode statement
/** @see WinQuake/pr_comp.h dstatement_t */
export class DStatement {
  // declare: typed fields without emitted class fields (5T0)
  declare op: number;
  declare a: number;
  declare b: number;
  declare c: number;

  constructor() {
    this.op = 0; // unsigned short
    // unsigned short global offsets; a branch offset (OP_GOTO's a, OP_IF and
    // OP_IFNOT's b) is a short
    this.a = 0;
    this.b = 0;
    this.c = 0;
  }
}

// DEF_SAVEGLOBAL flag
export const DEF_SAVEGLOBAL = 1 << 15;

/**
 * Icaro: a def's EType, or -1 for a number no EType has. A program's types
 * aren't checked when it loads, so C switches on the raw number and its
 * default case takes the rest; this lets a switch name every EType.
 */
export function prDefType(type: number): EType | -1 {
  const t = type & ~DEF_SAVEGLOBAL;
  return t >= ev_void && t <= ev_ext_integer ? t as EType : -1;
}

// DDef - definition of a global or field
/** @see WinQuake/pr_comp.h ddef_t */
export class DDef {
  declare type: number;
  declare ofs: number;
  /** @see WinQuake/pr_comp.h ddef_t.s_name */
  declare sName: number;

  constructor() {
    this.type = 0; // unsigned short - if DEF_SAVEGLOBAL bit is set, needs saving
    this.ofs = 0; // unsigned short
    this.sName = 0; // int - offset into pr_strings
  }
}

export const MAX_PARMS = 8;

// dfunction_t - QuakeC function definition
/** @see WinQuake/pr_comp.h dfunction_t */
export class DFunction {
  /** @see WinQuake/pr_comp.h dfunction_t.first_statement */
  declare firstStatement: number;
  /** @see WinQuake/pr_comp.h dfunction_t.parm_start */
  declare parmStart: number;
  declare locals: number;
  declare profile: number;
  /** @see WinQuake/pr_comp.h dfunction_t.s_name */
  declare sName: number;
  /** @see WinQuake/pr_comp.h dfunction_t.s_file */
  declare sFile: number;
  declare numparms: number;
  /** @see WinQuake/pr_comp.h dfunction_t.parm_size */
  declare parmSize: Uint8Array;

  constructor() {
    this.firstStatement = 0; // int - negative numbers are builtins
    this.parmStart = 0; // int
    this.locals = 0; // int - total ints of parms + locals

    this.profile = 0; // int - runtime profiling

    this.sName = 0; // int - offset into pr_strings
    this.sFile = 0; // int - source file defined in

    this.numparms = 0; // int
    this.parmSize = new Uint8Array(MAX_PARMS); // byte[8]
  }
}

export const PROG_VERSION = 6;
/**
 * The version FTE's compiler writes for its own targets, with the extended
 * header below.
 * @see FTEQW engine/qclib/pr_comp.h PROG_EXTENDEDVERSION
 */
export const PROG_EXTENDEDVERSION = 7;
/**
 * Version 7's secondaryversion for 16-bit statements and defs ("1FTE" xor
 * "PROG"), which are id's layout
 * @see FTEQW engine/qclib/pr_comp.h PROG_SECONDARYVERSION16
 */
export const PROG_SECONDARYVERSION16 = 0x021B1461;
/**
 * Version 7's secondaryversion for 32-bit statements and defs ("1FTE" xor
 * "32B ")
 * @see FTEQW engine/qclib/pr_comp.h PROG_SECONDARYVERSION32
 */
export const PROG_SECONDARYVERSION32 = 0x65167402;

// DPrograms - progs.dat file header
/** @see WinQuake/pr_comp.h dprograms_t */
export class DPrograms {
  declare version: number;
  declare crc: number;
  /** @see WinQuake/pr_comp.h dprograms_t.ofs_statements */
  declare ofsStatements: number;
  declare numstatements: number;
  /** @see WinQuake/pr_comp.h dprograms_t.ofs_globaldefs */
  declare ofsGlobaldefs: number;
  declare numglobaldefs: number;
  /** @see WinQuake/pr_comp.h dprograms_t.ofs_fielddefs */
  declare ofsFielddefs: number;
  declare numfielddefs: number;
  /** @see WinQuake/pr_comp.h dprograms_t.ofs_functions */
  declare ofsFunctions: number;
  declare numfunctions: number;
  /** @see WinQuake/pr_comp.h dprograms_t.ofs_strings */
  declare ofsStrings: number;
  declare numstrings: number;
  /** @see WinQuake/pr_comp.h dprograms_t.ofs_globals */
  declare ofsGlobals: number;
  declare numglobals: number;
  declare entityfields: number;
  // Version 7's extension of the header (FTEQW engine/qclib/pr_comp.h
  // dprograms_t, after entityfields); 0 in a version 6 file
  declare ofsfiles: number;
  declare ofslinenums: number;
  declare ofsbodylessfuncs: number;
  declare numbodylessfuncs: number;
  declare ofsTypes: number;
  declare numtypes: number;
  declare blockscompressed: number;
  declare secondaryversion: number;
  /**
   * Icaro: the width of a statement's and a def's fields, 16 or 32 bits (the
   * file's secondaryversion)
   */
  declare bits: number;

  constructor() {
    this.version = 0;
    this.crc = 0; // check of header file

    this.ofsStatements = 0;
    this.numstatements = 0; // statement 0 is an error

    this.ofsGlobaldefs = 0;
    this.numglobaldefs = 0;

    this.ofsFielddefs = 0;
    this.numfielddefs = 0;

    this.ofsFunctions = 0;
    this.numfunctions = 0; // function 0 is an empty

    this.ofsStrings = 0;
    this.numstrings = 0; // first string is a null string

    this.ofsGlobals = 0;
    this.numglobals = 0;

    this.entityfields = 0;

    this.ofsfiles = 0;
    this.ofslinenums = 0;
    this.ofsbodylessfuncs = 0;
    this.numbodylessfuncs = 0;
    this.ofsTypes = 0;
    this.numtypes = 0;
    this.blockscompressed = 0;
    this.secondaryversion = 0;
    this.bits = 16;
  }
}

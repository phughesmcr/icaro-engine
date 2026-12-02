// The QuakeC VM's state: the globals WinQuake's progs.h extern's and
// pr_edict.c and pr_exec.c define, in one object the VM owns. The object is
// Ironwail's qcvm_t (progs.h), which gathers the same state for its two VMs;
// the fields keep WinQuake's names, so the code still reads against id's C.
//
// One plain data object, every field initialised here in a fixed order and
// none behind an accessor: the interpreter (pr_exec.ts) and the builtins read
// these fields on every call, so they must stay monomorphic loads. Hot loops
// read a field into a local once, where the C reads the global.
//
// pr_statements and pr_strings_data are written through PR_SetStatements and
// PR_SetStringsData (progs.ts), which keep pr_code and pr_strings_size in step
// with them. Every other field is written directly.
//
// The last three fields are call slots, not C state: pr_edict.c functions
// that pr_exec.c calls on its trace and error paths. PR_Init fills them, so
// pr_exec.ts need not import pr_edict.ts, which imports it.

import type {
  ddef_t,
  dfunction_t,
  dprograms_t,
  dstatement_t,
} from "./pr_comp.ts";
import type { edict_t, EdictFieldAccessor } from "./progs.ts";

/** A QuakeC builtin: reads its parms from, and returns into, pr_globals. */
export type builtin_t = () => void;

/**
 * globalvars_t: the progs' global variables (progdefs.h), built by the game
 * profile's createGlobalvars over pr_globals. Its fields are the game's.
 */
// deno-lint-ignore no-explicit-any
export type globalvars_t = any;

export interface qcvm_t {
  /** dprograms_t: the loaded progs.dat header */
  progs: dprograms_t | null;
  pr_functions: dfunction_t[] | null;
  /** the string table's bytes (Latin-1, NUL-terminated strings) */
  pr_strings_data: Uint8Array | null;
  /**
   * Bytes of pr_strings_data in use; PR_AppendString leaves zeroed spare
   * capacity past it.
   */
  pr_strings_size: number;
  pr_globaldefs: ddef_t[] | null;
  pr_fielddefs: ddef_t[] | null;
  pr_statements: dstatement_t[] | null;
  /**
   * pr_statements flattened to four int32 per statement (op, a, b, c) for the
   * interpreter loop. Not in C; set only by PR_SetStatements, so it always
   * matches pr_statements.
   */
  pr_code: Int32Array | null;
  pr_global_struct: globalvars_t;
  /** the same memory as pr_global_struct */
  pr_globals: EdictFieldAccessor | null;
  /** float view of pr_globals */
  pr_globals_float: Float32Array | null;
  /** int view of pr_globals */
  pr_globals_int: Int32Array | null;
  /** in bytes (C: sizeof edict_t fields portion) */
  pr_edict_size: number;
  pr_crc: number;
  /**
   * Offset of the PR_SetTempString ring in pr_strings_data (Ironwail's
   * pr_string_temp buffers; see progs.ts).
   */
  pr_string_temp_ofs: number;
  pr_builtins: builtin_t[] | null;
  pr_numbuiltins: number;
  pr_argc: number;
  pr_trace: boolean;
  pr_xfunction: dfunction_t | null;
  pr_xstatement: number;
  /**
   * Ironwail's qcvm->effects_mask (set by PR_LoadProgs): the effects bits the
   * server sends. The 2021 rerelease light bits are on only for a progs that
   * defines them (PR_FindSupportedEffects).
   */
  pr_effects_mask: number;
  /**
   * pr_edict.c PR_GlobalString, for pr_exec.c's PR_PrintStatement (trace and
   * run-time errors). pr_exec.ts doesn't import pr_edict.ts, which imports
   * it; set by PR_Init.
   */
  PR_GlobalString: (ofs: number) => string;
  /** pr_edict.c PR_GlobalStringNoContents, as PR_GlobalString */
  PR_GlobalStringNoContents: (ofs: number) => string;
  /**
   * pr_edict.c ED_Print, for PR_ExecuteProgram's NULL function error; set
   * by PR_Init
   */
  ED_Print: (ed: edict_t) => void;
}

function PR_NotInitialised(): never {
  throw new Error("pr_edict.ts: PR_Init has not run");
}

/** The QuakeC VM (Ironwail's qcvm; WinQuake's progs.h globals). */
export const qcvm: qcvm_t = {
  progs: null,
  pr_functions: null,
  pr_strings_data: null,
  pr_strings_size: 0,
  pr_globaldefs: null,
  pr_fielddefs: null,
  pr_statements: null,
  pr_code: null,
  pr_global_struct: null,
  pr_globals: null,
  pr_globals_float: null,
  pr_globals_int: null,
  pr_edict_size: 0,
  pr_crc: 0,
  pr_string_temp_ofs: -1,
  pr_builtins: null,
  pr_numbuiltins: 0,
  pr_argc: 0,
  pr_trace: false,
  pr_xfunction: null,
  pr_xstatement: 0,
  pr_effects_mask: -1,
  PR_GlobalString: PR_NotInitialised,
  PR_GlobalStringNoContents: PR_NotInitialised,
  ED_Print: PR_NotInitialised,
};

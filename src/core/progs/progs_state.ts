// Origin: WinQuake/progs.h; WinQuake/pr_edict.c; WinQuake/pr_exec.c; Ironwail Quake/progs.h; Ironwail Quake/pr_edict.c
// The QuakeC VM's state: the globals WinQuake's progs.h extern's and
// pr_edict.c and pr_exec.c define, in one object the VM owns. The object is
// Ironwail's qcvm_t (progs.h), which gathers the same state for its two VMs;
// the fields keep WinQuake's names, so the code still reads against id's C.
//
// As in Ironwail there are two VMs, the server's and the client's (CSQC,
// docs/design/csqc-design-2026-12.md), and the global qcvm names the active
// one, switched by PR_SwitchQCVM. Deliberate deviation from Ironwail, which has
// no active VM outside a switch: the server's is active by default.
//
// Plain data objects, both built by PR_NewQCVM with every field initialised in
// a fixed order and none behind an accessor: the interpreter (pr_exec.ts) and
// the builtins read these fields on every call, so they must stay monomorphic
// loads. Hot loops read a field into a local once, where the C reads the
// global.
//
// pr_statements and pr_strings_data are written through PR_SetStatements and
// PR_SetStringsData (progs.ts), which keep pr_code and pr_strings_size in step
// with them. Every other field is written directly.

import { Sys_Error } from "../../platform/sys.ts";
import type {
  ddef_t,
  dfunction_t,
  dprograms_t,
  dstatement_t,
} from "./pr_comp.ts";
import type { edict_t, EdictFieldAccessor } from "./progs.ts";
import type { globalvars_t as progdefs_globalvars_t } from "../server/progdefs.ts";

// Deliberate deviation from id (32 and 2048): Ironwail/QuakeSpasm's limits
// (progs.h), so deeply recursive mods don't hit "stack overflow"
export const MAX_STACK_DEPTH = 1024;
export const LOCALSTACK_SIZE = 16384;

/** A QuakeC builtin: reads its parms from, and returns into, pr_globals. */
export type builtin_t = () => void;

/** prstack_t: a caller's statement and function, saved by PR_EnterFunction */
export interface prstack_t {
  s: number;
  f: dfunction_t | null;
}

/**
 * globalvars_t (progdefs.ts): the progs' global variables, built by the game
 * profile's createGlobalvars over pr_globals. Its fields are the game's.
 */
export type globalvars_t = progdefs_globalvars_t;

/**
 * A VM's edicts: Ironwail's qcvm->edicts, num_edicts and max_edicts. The
 * server VM's stay in server_t (server.ts), which has these fields.
 */
export interface edict_table_t {
  /** null in server_t until a map loads; PR_Edicts (progs.ts) checks */
  edicts: edict_t[] | null;
  num_edicts: number;
  max_edicts: number;
  /** server_t's state; 0 elsewhere, so the world edict stays writable */
  state: number;
}

/**
 * Not in C (pr_edict.c has hash tables, ht_fields and friends): one def
 * table's names, indexed, and the table and count they were built from.
 */
export interface pr_index_t {
  map: Map<string, number> | null;
  defs: readonly { s_name: number }[] | null;
  count: number;
}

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
  /**
   * null until PR_LoadProgs. Code that runs only with a progs loaded reads it
   * through PR_GlobalStruct.
   */
  pr_global_struct: globalvars_t | null;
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
   * null for the server VM, whose edicts are server_context.sv's, read live
   * (PR_EdictTable, progs.ts)
   */
  edict_table: edict_table_t | null;
  /** pr_exec.c's call stack, in qcvm_t as in Ironwail */
  pr_stack: prstack_t[];
  pr_depth: number;
  localstack: Int32Array;
  localstack_used: number;
  /** C: static byte pr_string_tempindex */
  pr_string_tempindex: number;
  /** strzone's blocks: offset -> size in bytes, with the NUL (progs.ts) */
  pr_zone_live: Map<number, number>;
  /** the blocks strunzone freed (progs.ts) */
  pr_zone_free: { ofs: number; size: number }[];
  /** G_VECTOR's views, by slot, and the pr_globals_float they are on */
  g_vector_views: (Float32Array | null)[];
  g_vector_floats: Float32Array | null;
  ht_fields: pr_index_t;
  ht_functions: pr_index_t;
  ht_globals: pr_index_t;
  /**
   * The last tokenize's tokens (pr_builtins.ts). Ironwail's are one static
   * array; per VM here so one program never reads the other's.
   */
  qctoken: string[];
}

function PR_NewIndex(): pr_index_t {
  return { map: null, defs: null, count: 0 };
}

function PR_NewEdictTable(): edict_table_t {
  return { edicts: [], num_edicts: 0, max_edicts: 0, state: 0 };
}

function PR_NewQCVM(edict_table: edict_table_t | null): qcvm_t {
  const pr_stack: prstack_t[] = new Array(MAX_STACK_DEPTH);
  for (let i = 0; i < MAX_STACK_DEPTH; i++) {
    pr_stack[i] = { s: 0, f: null };
  }

  return {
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
    edict_table,
    pr_stack,
    pr_depth: 0,
    localstack: new Int32Array(LOCALSTACK_SIZE),
    localstack_used: 0,
    pr_string_tempindex: 0,
    pr_zone_live: new Map(),
    pr_zone_free: [],
    g_vector_views: [],
    g_vector_floats: null,
    ht_fields: PR_NewIndex(),
    ht_functions: PR_NewIndex(),
    ht_globals: PR_NewIndex(),
    qctoken: [],
  };
}

/** The server's VM (Ironwail's sv.qcvm; WinQuake's progs.h globals). */
export const sv_qcvm: qcvm_t = PR_NewQCVM(null);

/** The client's VM (Ironwail's cl.qcvm), for CSQC. */
export const cl_qcvm: qcvm_t = PR_NewQCVM(PR_NewEdictTable());

/** The active VM (Ironwail's global qcvm). */
export let qcvm: qcvm_t = sv_qcvm;

export function set_qcvm(vm: qcvm_t): void {
  qcvm = vm;
}

/** The active VM's pr_global_struct, for code that runs only with a progs */
export function PR_GlobalStruct(): globalvars_t {
  const globals = qcvm.pr_global_struct;
  if (globals === null) throw new Error("PR_GlobalStruct: no progs loaded");
  return globals;
}

/**
 * Ironwail pr_edict.c: makes nvm the active VM, or the server's again for
 * null. Only from the server's VM may another be switched to. A program
 * running in the VM switched away from is untouched, so a caller switches back
 * (in a finally) before returning to it.
 */
export function PR_SwitchQCVM(nvm: qcvm_t | null): void {
  if (nvm !== null && qcvm !== sv_qcvm) {
    Sys_Error("PR_SwitchQCVM: A qcvm was already active");
  }

  set_qcvm(nvm !== null ? nvm : sv_qcvm);
}

/**
 * Ironwail pr_edict.c: unloads a VM, builtins included. The server's is never
 * cleared: SV_SpawnServer loads over it (PR_LoadProgs).
 */
export function PR_ClearProgs(vm: qcvm_t): void {
  if (vm === sv_qcvm) {
    Sys_Error("PR_ClearProgs: the server's qcvm");
  }

  Object.assign(vm, PR_NewQCVM(PR_NewEdictTable()));
}

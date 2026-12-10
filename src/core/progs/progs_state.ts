/**
 * The QuakeC VM's state: the globals WinQuake's progs.h extern's and pr_edict.c
 * and pr_exec.c define, in one object the VM owns. The object is Ironwail's
 * qcvm_t (progs.h), which gathers the same state for its two VMs; the fields
 * keep WinQuake's names, so the code still reads against id's C.
 *
 * As in Ironwail there are two VMs, the server's and the client's (CSQC,
 * docs/design/csqc-design-2026-12.md), and the global qcvm names the active
 * one, switched by PR_SwitchQCVM. Deliberate deviation from Ironwail, which
 * has no active VM outside a switch: the server's is active by default.
 *
 * Origin: WinQuake/progs.h; WinQuake/pr_edict.c; WinQuake/pr_exec.c; Ironwail Quake/progs.h; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/progs.h
 *
 * @module
 */

// Plain data objects, both built by prNewQCVM with every field initialised in
// a fixed order and none behind an accessor: the interpreter (pr_exec.ts) and
// the builtins read these fields on every call, so they must stay monomorphic
// loads. Hot loops read a field into a local once, where the C reads the
// global.
//
// prStatements and prStringsData are written through prSetStatements and
// prSetStringsData (progs.ts), which keep prCode and prStringsSize in step
// with them. Every other field is written directly.

import { Sys_Error } from "../../platform/sys.ts";
import { PROTOCOL_ICARO } from "../common/protocol_defs.ts";
import type { DDef, DFunction, DPrograms, DStatement } from "./pr_comp.ts";
import type { Edict } from "./progs.ts";
import type { GlobalVars as ProgdefsGlobalVars } from "../server/progdefs.ts";

// Deliberate deviation from id (32 and 2048): Ironwail/QuakeSpasm's limits
// (progs.h), so deeply recursive mods don't hit "stack overflow"
export const MAX_STACK_DEPTH = 1024;
export const LOCALSTACK_SIZE = 16384;

/**
 * A QuakeC builtin: reads its parms from, and returns into, pr_globals.
 * @see WinQuake/progs.h builtin_t
 */
export type Builtin = () => void;

/**
 * PrStack: a caller's statement and function, saved by prEnterFunction
 * @see WinQuake/pr_exec.c prstack_t
 */
export interface PrStack {
  s: number;
  f: DFunction | null;
}

/**
 * GlobalVars (progdefs.ts): the progs' global variables, over prGlobals
 * @see WinQuake/progdefs.q1 globalvars_t
 */
export type GlobalVars = ProgdefsGlobalVars;

/**
 * A VM's edicts: Ironwail's qcvm->edicts, num_edicts and max_edicts. The
 * server VM's stay in Server (server.ts), which has these fields.
 */
export interface EdictTable {
  /** null in Server until a map loads; prEdicts (progs.ts) checks */
  edicts: Edict[] | null;
  /** @see Ironwail Quake/progs.h qcvm_t.num_edicts */
  numEdicts: number;
  /** @see Ironwail Quake/progs.h qcvm_t.max_edicts */
  maxEdicts: number;
  /** Server's state; 0 elsewhere, so the world edict stays writable */
  state: number;
}

/**
 * Not in C (pr_edict.c has hash tables, ht_fields and friends): one def
 * table's names, indexed, and the table they were built from.
 */
export interface PrIndex {
  map: Map<string, number>;
  defs: readonly { sName: number }[] | null;
}

/**
 * Typed access to 32-bit slots of an ArrayBuffer, where C has eval_t: an
 * edict's fields, or prGlobals
 */
export class EdictFieldAccessor {
  declare _buffer: ArrayBuffer;
  /** starting byte offset in _buffer */
  declare _byteOffset: number;
  /** number of 32-bit slots */
  declare _length: number;
  declare _floatView: Float32Array;
  declare _intView: Int32Array;
  /** lazily allocated cache of getVector views, by slot */
  declare _vectors: (Float32Array | null)[] | null;

  constructor(buffer: ArrayBuffer, byteOffset: number, length: number) {
    this._buffer = buffer;
    this._byteOffset = byteOffset;
    this._length = length;
    this._floatView = new Float32Array(buffer, byteOffset, length);
    this._intView = new Int32Array(buffer, byteOffset, length);
    this._vectors = null;
  }

  getFloat(ofs: number): number {
    return this._floatView[ofs];
  }

  setFloat(ofs: number, v: number): void {
    this._floatView[ofs] = v;
  }

  getInt32(ofs: number): number {
    return this._intView[ofs];
  }

  setInt32(ofs: number, v: number): void {
    this._intView[ofs] = v;
  }

  getVector(ofs: number): Float32Array {
    // The view aliases the same bytes every time, so build it once per slot
    // instead of allocating a typed array on every field read.
    let vectors = this._vectors;
    if (vectors === null) {
      vectors = this._vectors = new Array<Float32Array | null>(this._length)
        .fill(null);
    }

    let v = vectors[ofs];
    if (v === null || v === undefined) {
      v = new Float32Array(this._buffer, this._byteOffset + ofs * 4, 3);
      if (ofs >= 0 && ofs < vectors.length) vectors[ofs] = v;
    }

    return v;
  }

  setVector(ofs: number, v: ArrayLike<number>): void {
    this._floatView[ofs] = v[0];
    this._floatView[ofs + 1] = v[1];
    this._floatView[ofs + 2] = v[2];
  }

  // Clear a range of slots to zero
  clear(startOfs: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this._intView[startOfs + i] = 0;
    }
  }

  // Clear all slots
  clearAll(): void {
    this._intView.fill(0);
  }
}

/**
 * A VM. Its program's tables are empty until one loads.
 * @see Ironwail Quake/progs.h qcvm_t
 */
export interface Qcvm {
  /** the loaded progs.dat's header; null until one loads */
  progs: DPrograms | null;
  /** @see WinQuake/pr_edict.c pr_functions */
  prFunctions: DFunction[];
  /** the string table's bytes (Latin-1, NUL-terminated strings) */
  prStringsData: Uint8Array;
  /**
   * Bytes of prStringsData in use; prAppendString leaves zeroed spare
   * capacity past it.
   */
  prStringsSize: number;
  /** @see WinQuake/pr_edict.c pr_globaldefs */
  prGlobaldefs: DDef[];
  /** @see WinQuake/pr_edict.c pr_fielddefs */
  prFielddefs: DDef[];
  /** @see WinQuake/pr_edict.c pr_statements */
  prStatements: DStatement[];
  /**
   * prStatements flattened to four int32 per statement (op, a, b, c) for the
   * interpreter loop. Not in C; set only by PR_SetStatements, so it always
   * matches prStatements.
   */
  prCode: Int32Array;
  /**
   * null until prLoadProgs. Code that runs only with a progs loaded reads it
   * through prGlobalStruct.
   * @see WinQuake/pr_edict.c pr_global_struct
   */
  prGlobalStruct: GlobalVars | null;
  /**
   * the same memory as prGlobalStruct
   * @see WinQuake/pr_edict.c pr_globals
   */
  prGlobals: EdictFieldAccessor;
  /** float view of prGlobals */
  prGlobalsFloat: Float32Array;
  /** int view of prGlobals */
  prGlobalsInt: Int32Array;
  /** @see WinQuake/pr_edict.c pr_crc */
  prCrc: number;
  /**
   * Offset of the PR_SetTempString ring in pr_strings_data (Ironwail's
   * pr_string_temp buffers; see progs.ts).
   */
  prStringTempOfs: number;
  /** @see WinQuake/pr_cmds.c pr_builtins */
  prBuiltins: Builtin[];
  /** @see WinQuake/pr_cmds.c pr_numbuiltins */
  prNumbuiltins: number;
  /** @see WinQuake/pr_exec.c pr_argc */
  prArgc: number;
  /** @see WinQuake/pr_exec.c pr_trace */
  prTrace: boolean;
  /** @see WinQuake/pr_exec.c pr_xfunction */
  prXfunction: DFunction | null;
  /** @see WinQuake/pr_exec.c pr_xstatement */
  prXstatement: number;
  /**
   * Ironwail's qcvm->effects_mask (set by PR_LoadProgs): the effects bits the
   * server sends. The 2021 rerelease light bits are on only for a progs that
   * defines them (prFindSupportedEffects).
   * @see QuakeSpasm Quake/pr_edict.c pr_effects_mask
   */
  prEffectsMask: number;
  /**
   * The progs has asked checkextension for DP_SV_ROTATINGBMODEL, so a
   * MOVETYPE_PUSH with avelocity rotates (svPhysicsPusher). Cleared when
   * a progs loads.
   * @see Quakespasm-Spiked Quake/progs.h qcvm_t.rotatingbmodel
   */
  rotatingBmodel: boolean;
  /**
   * The once-per-progs warning that a pusher's avelocity was ignored has
   * been printed.
   * @see Quakespasm-Spiked Quake/progs.h qcvm_t.warned_rotatingbmodel
   */
  warnedRotatingBmodel: boolean;
  /**
   * The progs is the 2021 rerelease's (it has `ex_centerprint` and no
   * `centerprint`), whose builtin numbers clash with some extensions', so
   * checkextension declines those. Set when a server progs loads.
   * @see Quakespasm-Spiked Quake/progs.h qcvm_t.brokenbouncemissile
   */
  qexProgs: boolean;
  /**
   * The progs means the 2021 rerelease's lights by effect bits 16, 32 and 64,
   * so the server sends its quad and pent as `EF_BLUE` and `EF_RED`. Cleared
   * when the progs asks for `DP_EF_RED` or `DP_EF_BLUE`.
   * @see Quakespasm-Spiked Quake/progs.h qcvm_t.brokeneffects
   */
  brokenEffects: boolean;
  /**
   * The protocol this VM's entities travel in, which decides whether
   * checkextension offers `DP_ENT_ALPHA` and `DP_ENT_SCALE`: the server's is
   * always `PROTOCOL_ICARO`; the client's is the connection's or demo's.
   * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkextension
   */
  protocol: number;
  /**
   * null for the server VM, whose edicts are server_context.sv's, read live
   * (prEdictTable, progs.ts)
   */
  edictTable: EdictTable | null;
  /**
   * pr_exec.c's call stack, in qcvm_t as in Ironwail
   * @see WinQuake/pr_exec.c pr_stack
   */
  prStack: PrStack[];
  /** @see WinQuake/pr_exec.c pr_depth */
  prDepth: number;
  localstack: Int32Array;
  /** @see WinQuake/pr_exec.c localstack_used */
  localstackUsed: number;
  /**
   * C: static byte pr_string_tempindex
   * @see QuakeSpasm Quake/pr_cmds.c pr_string_tempindex
   */
  prStringTempindex: number;
  /** strzone's blocks: offset -> size in bytes, with the NUL (progs.ts) */
  prZoneLive: Map<number, number>;
  /** the blocks strunzone freed (progs.ts) */
  prZoneFree: { ofs: number; size: number }[];
  /** G_VECTOR's views, by slot, and the prGlobalsFloat they are on */
  gVectorViews: (Float32Array | null)[];
  gVectorFloats: Float32Array | null;
  /** @see Ironwail Quake/progs.h qcvm_t.ht_fields */
  htFields: PrIndex;
  /** @see Ironwail Quake/progs.h qcvm_t.ht_functions */
  htFunctions: PrIndex;
  /** @see Ironwail Quake/progs.h qcvm_t.ht_globals */
  htGlobals: PrIndex;
  /**
   * The last tokenize's tokens (pr_builtins.ts). Ironwail's are one static
   * array; per VM here so one program never reads the other's.
   */
  qctoken: string[];
}

function prNewIndex(): PrIndex {
  return { map: new Map(), defs: null };
}

function prNewEdictTable(): EdictTable {
  return { edicts: [], numEdicts: 0, maxEdicts: 0, state: 0 };
}

function prNewQCVM(edictTable: EdictTable | null): Qcvm {
  const prStack: PrStack[] = new Array(MAX_STACK_DEPTH);
  for (let i = 0; i < MAX_STACK_DEPTH; i++) {
    prStack[i] = { s: 0, f: null };
  }

  const prGlobals = new EdictFieldAccessor(new ArrayBuffer(0), 0, 0);

  return {
    progs: null,
    prFunctions: [],
    prStringsData: new Uint8Array(0),
    prStringsSize: 0,
    prGlobaldefs: [],
    prFielddefs: [],
    prStatements: [],
    prCode: new Int32Array(0),
    prGlobalStruct: null,
    prGlobals,
    prGlobalsFloat: prGlobals._floatView,
    prGlobalsInt: prGlobals._intView,
    prCrc: 0,
    prStringTempOfs: -1,
    prBuiltins: [],
    prNumbuiltins: 0,
    prArgc: 0,
    prTrace: false,
    prXfunction: null,
    prXstatement: 0,
    prEffectsMask: -1,
    rotatingBmodel: false,
    warnedRotatingBmodel: false,
    qexProgs: false,
    brokenEffects: false,
    protocol: PROTOCOL_ICARO,
    edictTable,
    prStack,
    prDepth: 0,
    localstack: new Int32Array(LOCALSTACK_SIZE),
    localstackUsed: 0,
    prStringTempindex: 0,
    prZoneLive: new Map(),
    prZoneFree: [],
    gVectorViews: [],
    gVectorFloats: null,
    htFields: prNewIndex(),
    htFunctions: prNewIndex(),
    htGlobals: prNewIndex(),
    qctoken: [],
  };
}

/** The server's VM (Ironwail's sv.qcvm; WinQuake's progs.h globals). */
export const svQcvm: Qcvm = prNewQCVM(null);

/** The client's VM (Ironwail's cl.qcvm), for CSQC. */
export const clQcvm: Qcvm = prNewQCVM(prNewEdictTable());

/** The active VM (Ironwail's global qcvm). */
export let qcvm: Qcvm = svQcvm;

export function setQcvm(vm: Qcvm): void {
  qcvm = vm;
}

/** The active VM's prGlobalStruct, for code that runs only with a progs */
export function prGlobalStruct(): GlobalVars {
  const globals = qcvm.prGlobalStruct;
  if (globals === null) throw new Error("PR_GlobalStruct: no progs loaded");
  return globals;
}

/**
 * Ironwail pr_edict.c: makes nvm the active VM, or the server's again for
 * null. Only from the server's VM may another be switched to. A program
 * running in the VM switched away from is untouched, so a caller switches back
 * (in a finally) before returning to it.
 * @see Ironwail Quake/pr_edict.c PR_SwitchQCVM
 */
export function prSwitchQCVM(nvm: Qcvm | null): void {
  if (nvm !== null && qcvm !== svQcvm) {
    Sys_Error("PR_SwitchQCVM: A qcvm was already active");
  }

  setQcvm(nvm !== null ? nvm : svQcvm);
}

/**
 * Ironwail pr_edict.c: unloads a VM, builtins included. The server's is never
 * cleared: svSpawnServer loads over it (prLoadProgs).
 * @see Ironwail Quake/pr_edict.c PR_ClearProgs
 */
export function prClearProgs(vm: Qcvm): void {
  if (vm === svQcvm) {
    Sys_Error("PR_ClearProgs: the server's qcvm");
  }

  Object.assign(vm, prNewQCVM(prNewEdictTable()));
}

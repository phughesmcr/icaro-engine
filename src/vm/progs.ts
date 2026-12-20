/**
 * Edicts, and access to the active VM's globals, strings and edicts: progs.h's
 * macros (G_FLOAT, E_STRING, PROG_TO_EDICT) as functions (prGlobalFloat,
 * prEdictString, prProgToEdict).
 *
 * Origin: WinQuake/progs.h; QuakeSpasm Quake/progs.h; Ironwail Quake/progs.h; Ironwail Quake/pr_cmds.c; WinQuake/pr_edict.c; WinQuake/pr_exec.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/progs.h
 *
 * @module
 */

import { Link } from "../sim/link.ts";
import { sysError } from "../platform/sys.ts";
import { EntityState } from "../sim/entity_types.ts";
import {
  type DDef,
  type DFunction,
  type DPrograms,
  OFS_RETURN,
} from "./opcodes.ts";
import type { ProgsProfile } from "../game-api/game_module.ts";
import { EntVars } from "./entvars.ts";
import { type GlobalVars } from "./progdefs.ts";
import { comHostError } from "../net/sizebuf.ts";
import type { Server, ServerStatic } from "../server/state.ts";
import { PROTOCOL_ICARO } from "../net/protocol/protocol_defs.ts";
import type { PrThread } from "./thread.ts";
import type { PrHeaderKind } from "./layout.ts";
import type { QcFiles } from "./builtins/files.ts";
import type { Search } from "./builtins/search.ts";
import type { StrbufState } from "./string_buffer.ts";
import type { JsonState } from "./json.ts";

// The QuakeC VM's state: the globals WinQuake's progs.h extern's and pr_edict.c
// and pr_exec.c define, in one object the VM owns. The object is Ironwail's
// qcvm_t (progs.h), which gathers the same state for its two VMs; the fields
// keep WinQuake's names, so the code still reads against id's C.
//
// As in Ironwail there are two VMs, the server's and the client's, and the
// global qcvm names the active one, switched by PR_SwitchQCVM. Deliberate
// deviation from Ironwail, which has no active VM outside a switch: the
// server's is active by default.
//
// Plain data objects, both built by prNewQCVM with every field initialised in
// a fixed order and none behind an accessor: the interpreter (exec.ts) and
// the builtins read these fields on every call, so they must stay monomorphic
// loads. Hot loops read a field into a local once, where the C reads the
// global.
//
// prStringsData is written through prSetStringsData (below), which keeps
// prStringsSize in step with it. Every other field is written directly.

// Deliberate deviation from id (32 and 2048): Ironwail/QuakeSpasm's limits
// (progs.h), so deeply recursive mods don't hit "stack overflow"
export const MAX_STACK_DEPTH = 1024;
export const LOCALSTACK_SIZE = 16384;

/**
 * host.c: the skill the current level was spawned at, which can differ from
 * the skill cvar the user changes meanwhile (svSpawnServer sets it,
 * edLoadFromFile reads it). One value for the server, whichever VM is current.
 * @see WinQuake/host_cmd.c current_skill
 */
export const serverSkill = { current: 0 };

/**
 * A QuakeC builtin: reads its parms from, and returns into, prGlobals.
 * @see WinQuake/progs.h builtin_t
 */
export type Builtin = () => void;

/**
 * PrStack: a caller's statement and function, saved by prEnterFunction
 * @see WinQuake/pr_exec.c prstack_t
 */
interface PrStack {
  s: number;
  f: DFunction | null;
}

/**
 * A VM's edicts: Ironwail's qcvm->edicts, num_edicts and max_edicts. The
 * server VM's stay in Server (server/state.ts), which has these fields.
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
 * Ironwail's extfields (progs.h): the offsets of the optional fields a program
 * may define, found once per program by name when it loads, -1 where it has
 * none. A VM has its own, as Ironwail's qcvm->extfields. The server's are read
 * through edict.ts prExtfields; the client's are filled by
 * prLoadClientProgs.
 * @see Ironwail Quake/progs.h qcvm_t.extfields
 * @see Quakespasm-Spiked Quake/progs.h QCEXTFIELDS_ALL
 */
export interface ExtFields {
  alpha: number;
  scale: number;
  traileffectnum: number;
  emiteffectnum: number;
  gravity: number;
  items2: number;
  // a client's extra buttons and move, for QuakeC (client_move.ts)
  button3: number;
  button4: number;
  button5: number;
  button6: number;
  button7: number;
  button8: number;
  movement: number;
  // which clients an entity is sent to (entity_send.ts)
  nodrawtoclient: number;
  drawonlytoclient: number;
  viewmodelforclient: number;
  exteriormodeltoclient: number;
  customizeentityforclient: number;
  // CSQC entities (csqc.ts): the function .SendEntity(entity to, float
  // changedflags) and the floats .SendFlags and .pvsflags
  SendEntity: number;
  SendFlags: number;
  pvsflags: number;
  // what the client's program draws and is drawn with (entities.ts)
  colormod: number;
  frame2: number;
  lerpfrac: number;
  frame1time: number;
  frame2time: number;
  // DarkPlaces' and FTE's third and fourth frames of a blend (the header
  // kinds' alias path, entities.ts csqcBlendFrames)
  frame3: number;
  frame4: number;
  lerpfrac3: number;
  lerpfrac4: number;
  frame3time: number;
  frame4time: number;
  renderflags: number;
  entnum: number;
  drawmask: number;
  predraw: number;
  customphysics: number;
  pmove_flags: number;
  /** FTE's portal callback (pmove_driver.ts svPortalTransform) */
  camera_transform: number;
  tag_entity: number;
  tag_index: number;
  // skeletons and the base frame (skeleton_object.ts)
  skeletonindex: number;
  basebone: number;
  baseframe: number;
  baseframe2: number;
  baseframe1time: number;
  baseframe2time: number;
  baselerpfrac: number;
}

function prNewExtfields(): ExtFields {
  return {
    alpha: -1,
    scale: -1,
    traileffectnum: -1,
    emiteffectnum: -1,
    gravity: -1,
    items2: -1,
    button3: -1,
    button4: -1,
    button5: -1,
    button6: -1,
    button7: -1,
    button8: -1,
    movement: -1,
    nodrawtoclient: -1,
    drawonlytoclient: -1,
    viewmodelforclient: -1,
    exteriormodeltoclient: -1,
    customizeentityforclient: -1,
    SendEntity: -1,
    SendFlags: -1,
    pvsflags: -1,
    colormod: -1,
    frame2: -1,
    lerpfrac: -1,
    frame1time: -1,
    frame2time: -1,
    frame3: -1,
    frame4: -1,
    lerpfrac3: -1,
    lerpfrac4: -1,
    frame3time: -1,
    frame4time: -1,
    renderflags: -1,
    entnum: -1,
    drawmask: -1,
    predraw: -1,
    customphysics: -1,
    pmove_flags: -1,
    camera_transform: -1,
    tag_entity: -1,
    tag_index: -1,
    skeletonindex: -1,
    basebone: -1,
    baseframe: -1,
    baseframe2: -1,
    baseframe1time: -1,
    baseframe2time: -1,
    baselerpfrac: -1,
  };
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
 * Not in C: the cache slot of each offset getVector has been asked for, so
 * that an edict keeps an array of the few vectors in use, not one entry a
 * field. Slots start at 1; 0 is none yet.
 */
interface VectorSlots {
  readonly of: Int32Array;
  count: number;
}

/**
 * One table a word block. A program's edicts are rows of one block
 * (prAllocEdicts), so they share a field layout and nothing else does.
 */
const vectorSlots = new WeakMap<ArrayBuffer, VectorSlots>();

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
  /** getVector's views, by VectorSlots' slot; entry 0 stays null */
  declare _vectors: (Float32Array | null)[] | null;
  /** null until the first getVector, as is _vectors */
  declare _slots: VectorSlots | null;

  constructor(buffer: ArrayBuffer, byteOffset: number, length: number) {
    this._buffer = buffer;
    this._byteOffset = byteOffset;
    this._length = length;
    this._floatView = new Float32Array(buffer, byteOffset, length);
    this._intView = new Int32Array(buffer, byteOffset, length);
    this._vectors = null;
    this._slots = null;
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
    // The view aliases the same bytes every time, so build it once per offset
    // instead of allocating a typed array on every field read.
    const slots = this._slots;
    const vectors = this._vectors;
    if (slots !== null && vectors !== null) {
      // undefined for an offset outside the table, which fails the test too
      const slot = slots.of[ofs];
      if (slot < vectors.length) {
        const v = vectors[slot];
        if (v !== null) return v;
      }
    }
    return this._addVector(ofs);
  }

  /** getVector's first read of an offset from this accessor */
  _addVector(ofs: number): Float32Array {
    // The view's own range, not the buffer's: once edicts share one block
    // (prAllocEdicts), a view past this accessor's end would be the next row's.
    if (ofs < 0 || ofs + 3 > this._length) {
      throw new PRVectorRangeError(
        `getVector: offset ${ofs} is outside ${this._length} words`,
      );
    }

    let slots = this._slots;
    if (slots === null) {
      let shared = vectorSlots.get(this._buffer);
      // the globals have two accessors on one buffer, of different lengths
      if (shared === undefined || shared.of.length < this._length) {
        shared = { of: new Int32Array(this._length), count: 0 };
        vectorSlots.set(this._buffer, shared);
      }
      slots = this._slots = shared;
    }
    let slot = slots.of[ofs];
    if (slot === 0) slot = slots.of[ofs] = ++slots.count;

    let vectors = this._vectors;
    if (vectors === null || slot >= vectors.length) {
      // room for every offset seen so far, and no spare as push would leave
      const grown = new Array<Float32Array | null>(slots.count + 1).fill(null);
      if (vectors !== null) {
        for (let i = 0; i < vectors.length; i++) grown[i] = vectors[i];
      }
      vectors = this._vectors = grown;
    }

    const v = new Float32Array(this._buffer, this._byteOffset + ofs * 4, 3);
    vectors[slot] = v;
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
 * What a VM's builtins keep for it: its handles and their caps are its own, and
 * unloading the VM (prClearProgs) frees all of it. The modules named at each
 * field own its layout.
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_ShutdownExtensions
 */
export interface QcvmBuiltins {
  /** open files and the folder rule (builtins/files.ts) */
  files: QcFiles;
  /** `search_begin`'s searches, by handle (builtins/search.ts) */
  searches: (Search | null)[];
  /** string buffers and hash tables, table 0 included (string_buffer.ts) */
  strbuf: StrbufState;
  /** JSON trees (json.ts) */
  json: JsonState;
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
  /**
   * The statements, four int32 each (op, a, b, c), where C has an array of
   * dstatement_t
   * @see WinQuake/pr_edict.c pr_statements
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
   * null for the server VM, whose edicts are progsDeps.sv's, read live
   * (prEdictTable, progs.ts)
   */
  edictTable: EdictTable | null;
  /** @see Ironwail Quake/progs.h qcvm_t.extfields */
  extfields: ExtFields;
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
  /**
   * FTE's memalloc heap, which a pointer into region 2 addresses (pointer.ts).
   * Never cached across statements: memalloc may replace it.
   */
  prHeap: Uint8Array;
  /** the live blocks of prHeap: offset -> size in bytes */
  prHeapBlocks: Map<number, number>;
  /**
   * the freed blocks of prHeap, which memalloc reuses: the first
   * prHeapFreeCount of these two arrays, sorted by offset, no two adjoining
   */
  prHeapFreeOfs: Int32Array;
  prHeapFreeSize: Int32Array;
  prHeapFreeCount: number;
  /** the end of the furthest block memalloc ever handed out (never lowered) */
  prHeapTop: number;
  /** log2 of the bytes between one edict's pointers and the next's (pointer.ts) */
  prEdictShift: number;
  /**
   * The depth prExecuteProgram returns at: the frames above it belong to the
   * running call, and a thread (thread.ts) captures those
   */
  prExitDepth: number;
  /** a builtin (abort, sleep) has ended the running call; the loop unwinds */
  prAbort: boolean;
  /** QC threads (thread.ts): the forks and sleeps waiting to resume */
  prThreads: PrThread[];
  /** slots of prThreads that hold no waiting thread while prThreadsRun works */
  prThreadsStale: number;
  /**
   * The header the program was built against: the profile's own (QSS's CSQC
   * header for the client), or the CRC of FTE's full CSQC or DarkPlaces'
   * (layout.ts). "profile" programs have the system globals and fields
   * where the profile's progdefs put them.
   */
  prHeaderKind: PrHeaderKind;
  /** prGlobalVector's views, by slot, and the prGlobalsFloat they are on */
  gVectorViews: (Float32Array | null)[];
  gVectorFloats: Float32Array | null;
  /** @see Ironwail Quake/progs.h qcvm_t.ht_fields */
  htFields: PrIndex;
  /** @see Ironwail Quake/progs.h qcvm_t.ht_functions */
  htFunctions: PrIndex;
  /** @see Ironwail Quake/progs.h qcvm_t.ht_globals */
  htGlobals: PrIndex;
  /**
   * The last tokenize's tokens (builtins/core.ts). Ironwail's are one static
   * array; per VM here so one program never reads the other's.
   */
  qctoken: string[];
  /**
   * Where each of the last tokenize's tokens starts and ends in its string,
   * for argv_start_index and argv_end_index (builtins/core.ts).
   * @see Quakespasm-Spiked Quake/pr_ext.c qctoken
   */
  qctokenStart: number[];
  qctokenEnd: number[];
  /** what the builtins keep for this VM (see QcvmBuiltins) */
  builtinState: QcvmBuiltins;
}

function prNewBuiltinState(): QcvmBuiltins {
  return {
    files: { handles: [], folder: null },
    searches: [],
    strbuf: { buffers: [], tables: [], table0: null, chars: 0 },
    json: { nodes: new Map(), next: 1 },
  };
}

function prNewIndex(): PrIndex {
  return { map: new Map(), defs: null };
}

function prNewEdictTable(): EdictTable {
  return { edicts: [], numEdicts: 0, maxEdicts: 0, state: 0 };
}

function prNewQCVM(edictTable: EdictTable | null): Qcvm {
  // One frame past the limit: PR_EnterFunction saves the caller's frame before
  // it checks the depth, and PR_StackTrace stores the running function at
  // prStack[prDepth]. C writes pr_stack[MAX_STACK_DEPTH] out of bounds there
  // (deliberate deviation: an undefined entry is a TypeError, not a stack
  // overflow).
  const prStack: PrStack[] = new Array(MAX_STACK_DEPTH + 1);
  for (let i = 0; i <= MAX_STACK_DEPTH; i++) {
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
    extfields: prNewExtfields(),
    prStack,
    prDepth: 0,
    localstack: new Int32Array(LOCALSTACK_SIZE),
    localstackUsed: 0,
    prStringTempindex: 0,
    prZoneLive: new Map(),
    prZoneFree: [],
    prHeap: new Uint8Array(0),
    prHeapBlocks: new Map(),
    prHeapFreeOfs: new Int32Array(0),
    prHeapFreeSize: new Int32Array(0),
    prHeapFreeCount: 0,
    prHeapTop: 0,
    prEdictShift: 0,
    prExitDepth: 0,
    prAbort: false,
    prThreads: [],
    prThreadsStale: 0,
    prHeaderKind: "profile",
    gVectorViews: [],
    gVectorFloats: null,
    htFields: prNewIndex(),
    htFunctions: prNewIndex(),
    htGlobals: prNewIndex(),
    qctoken: [],
    qctokenStart: [],
    qctokenEnd: [],
    builtinState: prNewBuiltinState(),
  };
}

/** The server's VM (Ironwail's sv.qcvm; WinQuake's progs.h globals). */
export const svQcvm: Qcvm = prNewQCVM(null);

/** The client's VM (Ironwail's cl.qcvm), for CSQC. */
export const clQcvm: Qcvm = prNewQCVM(prNewEdictTable());

/** The active VM (Ironwail's global qcvm). */
export let qcvm: Qcvm = svQcvm;

function setQcvm(vm: Qcvm): void {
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
    sysError("PR_SwitchQCVM: A qcvm was already active");
  }

  setQcvm(nvm !== null ? nvm : svQcvm);
}

const unloadHooks: ((vm: Qcvm) => void)[] = [];

/**
 * Has `hook` run on a VM when it unloads (prClearProgs), before the VM is
 * reset. For what a builtin module keeps that is more than memory, such as
 * files that are written back; a module calls it when it loads, because the
 * module that holds the code imports this one.
 */
export function prOnUnload(hook: (vm: Qcvm) => void): void {
  unloadHooks.push(hook);
}

/**
 * Ironwail pr_edict.c: the one unload of a VM, for any caller: the program
 * (strings, code, globals, edicts), what its builtins keep (open files, saved
 * as `fclose` would, searches, buffers, hash tables including table 0, JSON,
 * the folder rule, tokens), its memalloc heap, threads and call stack all go,
 * and the VM is the one it was before a progs loaded. Quakespasm-Spiked's
 * PR_ShutdownExtensions is the builtins' part of it. A VM with no progs
 * loaded is unloaded too (a builtin may have run with none).
 *
 * The client's builtin table goes too (the caller sets it again). The server's
 * VM stays the object the engine holds, and keeps what is bound once in
 * prInit: its builtin table and `extfields` object (edict.ts prExtfields); the
 * next prLoadProgs loads into it.
 *
 * Deviation: the references clear a VM whose progs is loaded only.
 * @see Ironwail Quake/pr_edict.c PR_ClearProgs
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_ShutdownExtensions
 */
export function prClearProgs(vm: Qcvm): void {
  try {
    for (const hook of unloadHooks) hook(vm);
  } finally {
    const server = vm === svQcvm;
    const fresh = prNewQCVM(server ? null : prNewEdictTable());
    if (server) {
      fresh.prBuiltins = vm.prBuiltins;
      fresh.prNumbuiltins = vm.prNumbuiltins;
      fresh.extfields = vm.extfields;
      Object.assign(vm.extfields, prNewExtfields());
    }
    Object.assign(vm, fresh);
  }
}

/** hostError lives in host/abort.ts, above the VM and the server modules. */
export interface ProgsDeps {
  /**
   * The local server (server/state.ts), or null until the wiring gives it. The
   * VM and the builtins read it through svServer.
   */
  sv: Server | null;
  /** persistent server info, or null: read through svServerStatic */
  svs: ServerStatic | null;
  /** host.c: shuts down the server and client and unwinds to Host_Frame */
  hostError(error: string, ...args: unknown[]): never;
}

export const progsDeps: ProgsDeps = {
  sv: null,
  svs: null,
  // comHostError calls the hook the wiring gives it, and otherwise throws a
  // HostError (unit tests)
  hostError(error: string, ...args: unknown[]): never {
    return comHostError(
      args.length === 0 ? String(error) : [error, ...args].join(" "),
    );
  },
};

/** Fills progsDeps; the wiring calls it (src/wire/server.ts). */
export function progsInstall(deps: ProgsDeps): void {
  Object.assign(progsDeps, deps);
}

/** progsDeps.sv, for code that runs only once the wiring has given it */
export function svServer(): Server {
  const sv = progsDeps.sv;
  if (sv === null) throw new Error("SV_Server: progsDeps.sv is not wired");
  return sv;
}

/** progsDeps.svs, for code that runs only once the wiring has given it */
export function svServerStatic(): ServerStatic {
  const svs = progsDeps.svs;
  if (svs === null) {
    throw new Error("SV_ServerStatic: progsDeps.svs is not wired");
  }
  return svs;
}

/**
 * What the VM keeps of the game's QuakeC profile (GameModule.progs): set by
 * prInit, which uses the rest of it at once.
 */
export const prProfile: {
  headerCrc: ProgsProfile["headerCrc"];
  initProgsBuiltins: ProgsProfile["initProgsBuiltins"];
} = {
  headerCrc: 0,
  initProgsBuiltins: () => {},
};

export const MAX_ENT_LEAFS = 16;

// Edict - entity dictionary entry
/** @see WinQuake/progs.h edict_t */
export class Edict {
  // The fields here and in EdictFieldAccessor (above) are `declare`d: emitted class
  // fields start as undefined, which widens V8's field representations, and
  // the server reads these on every frame.
  /** entity number (replaces pointer arithmetic) */
  declare index: number;
  declare free: boolean;
  /** linked to a division node or leaf */
  declare area: Link;
  /** @see WinQuake/progs.h edict_t.num_leafs */
  declare numLeafs: number;
  declare leafnums: Int32Array;
  declare baseline: EntityState;
  /** sv.time when the object was freed */
  declare freetime: number;
  /** johnfitz -- ENTALPHA_* byte, from the "alpha" key or field */
  declare alpha: number;
  /**
   * A map's traileffect and emiteffect, when the progs declares no
   * .traileffectnum or .emiteffectnum to hold them (QSS adds the fields)
   * @see Quakespasm-Spiked Quake/pr_edict.c ED_ParseEdict
   */
  declare traileffectnum: number;
  declare emiteffectnum: number;
  /**
   * Ironwail progs.h: mod overrides waterlevel (physics.ts
   * SV_Physics_Client). As in the C, ED_ClearEdict leaves it and
   * sendforcewater alone; each svSpawnServer makes new edicts.
   */
  declare forcewater: boolean;
  /** Ironwail: forcewater has changed and needs to be sent to the client */
  declare sendforcewater: boolean;
  /** johnfitz -- send time until nextthink to client for better lerp timing */
  declare sendinterval: boolean;
  /**
   * Not in C: a MOVETYPE_PUSH entity that has been seen moving by its velocity
   * since it was spawned, which the client tells from one moved by setorigin
   * (svPushStopWire, pusher_stop.ts)
   */
  declare pushSeen: boolean;
  /** The pusher's stop moment last sent, in ms, 0 for none (svPushStopWire) */
  declare pushMoment: number;
  /** v.frame and the think time before the last think (physics.ts) */
  declare oldframe: number;
  declare oldthinktime: number;
  declare _fieldBuffer: ArrayBuffer;
  declare _fieldAccessor: EdictFieldAccessor;
  /** the accessor's views, for the interpreter's field opcodes */
  declare _intView: Int32Array;
  declare _floatView: Float32Array;
  /** C exported fields from progs (entvars_t) */
  declare v: EntVars;
  /** slots of field data, for clearing and edGrowEdicts */
  declare _entityfields: number;

  /**
   * @param block - the table's word block, whose row `index` this edict's
   * fields view; without one the edict has a buffer of its own
   */
  constructor(
    index: number,
    entityfields: number,
    block: WordBlock | null = null,
  ) {
    this.index = index;
    this.free = false;

    this.area = new Link();

    this.numLeafs = 0;
    // Deliberate deviation (Ironwail edict_t): int leaf numbers, since
    // BSP2 maps may have more than 32767 leafs. The C holds shorts.
    this.leafnums = new Int32Array(MAX_ENT_LEAFS);

    this.baseline = new EntityState();

    this.freetime = 0.0;

    this.alpha = 0; // Ironwail edict_t
    this.traileffectnum = 0;
    this.emiteffectnum = 0;
    this.forcewater = false; // Ironwail edict_t
    this.sendforcewater = false;
    this.sendinterval = false; // QuakeSpasm progs.h edict_t
    this.pushSeen = false;
    this.pushMoment = 0;
    this.oldframe = 0.0;
    this.oldthinktime = 0.0;

    // The field data: entityfields int/float slots, the v (entvars) fields
    // and then the progs' own. In a table they are the edict's row of the
    // block, as C's sv.edicts is one allocation.
    this._fieldBuffer = block !== null ?
      block.ints.buffer as ArrayBuffer :
      new ArrayBuffer(entityfields * 4);
    this._fieldAccessor = new EdictFieldAccessor(
      this._fieldBuffer,
      block !== null ? index * block.words * 4 : 0,
      entityfields,
    );
    this._intView = this._fieldAccessor._intView;
    this._floatView = this._fieldAccessor._floatView;

    this.v = new EntVars(this._fieldAccessor);

    this._entityfields = entityfields;
  }

  // Clear entity variable fields (memset &e->v to 0)
  clearFields(): void {
    this._fieldAccessor.clearAll();
  }

  /**
   * Back to a new edict's state, as Ironwail zeroes a whole edict_t (and sets
   * baseline.scale to ENTSCALE_DEFAULT) when it takes one past num_edicts. A
   * load (hostLoadgameF) leaves edicts the map spawned there.
   * @see Ironwail Quake/pr_edict.c ED_Alloc
   */
  reset(): void {
    this.free = false;
    this.area.prev = this.area;
    this.area.next = this.area;
    this.numLeafs = 0;
    this.leafnums.fill(0);
    this.baseline.copyFrom(NEW_BASELINE);
    this.freetime = 0.0;
    this.alpha = 0;
    this.traileffectnum = 0;
    this.emiteffectnum = 0;
    this.forcewater = false;
    this.sendforcewater = false;
    this.sendinterval = false;
    this.pushSeen = false;
    this.pushMoment = 0;
    this.oldframe = 0.0;
    this.oldthinktime = 0.0;
    this.clearFields();
  }
}

/** A new edict's baseline, for Edict.reset; never written */
const NEW_BASELINE = new EntityState();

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

// typeSize[etype] - number of int/float slots per type
/**
 * Index 8 is ev_ext_integer: one slot, as QSS's pr_edict.c would have it (its
 * type_size has 8 entries, so reads past them) and FTEQW's qcc_cmdlib.c
 * type_size does. A def whose type has no entry is not saved or printed, as
 * Ironwail's ED_Write and ED_Print skip type >= NUM_TYPE_SIZES (QSS reads past
 * the table).
 * @see WinQuake/pr_edict.c type_size
 */
export const typeSize = [1, 1, 1, 3, 1, 1, 1, 1, 1];

/** Sets the string table and the count of its bytes in use. */
export function prSetStringsData(d: Uint8Array): void {
  qcvm.prStringsData = d;
  qcvm.prStringsSize = d.length;
}

// The VM raises hostError through progsDeps. Kept in progs.ts so prEdictNum
// and prNumForEdict can use it.
export function prHostError(error: string): never {
  progsDeps.hostError(error);
  sysError("PR_HostError: Host_Error returned");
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

// Global access helper macros (ported as functions)
// These are the C macros G_FLOAT, G_INT, G_VECTOR, G_STRING, etc.

/** @see WinQuake/progs.h G_FLOAT */
export function prGlobalFloat(o: number): number {
  return qcvm.prGlobalsFloat[o];
}

/** @see WinQuake/progs.h G_FLOAT */
export function prSetGlobalFloat(o: number, v: number): void {
  qcvm.prGlobalsFloat[o] = v;
}

/** @see WinQuake/progs.h G_INT */
export function prGlobalInt(o: number): number {
  return qcvm.prGlobalsInt[o];
}

/** @see WinQuake/progs.h G_INT */
export function prSetGlobalInt(o: number, v: number): void {
  qcvm.prGlobalsInt[o] = v;
}

// prGlobalVector keeps the views it has made, by slot, for the prGlobalsFloat they
// were made on (qcvm.gVectorViews and gVectorFloats). A view aliases the
// same bytes every time, so builtins that read a vector parameter get the one
// view instead of allocating a typed array per call, as
// EdictFieldAccessor.getVector does.
/** @see WinQuake/progs.h G_VECTOR */
export function prGlobalVector(o: number): Float32Array {
  const vm = qcvm;
  const floats = vm.prGlobalsFloat;
  if (vm.gVectorFloats !== floats) {
    vm.gVectorFloats = floats;
    vm.gVectorViews = new Array<Float32Array | null>(floats.length).fill(
      null,
    );
  }

  const views = vm.gVectorViews;
  let v = views[o];
  if (v === null || v === undefined) {
    v = new Float32Array(floats.buffer, floats.byteOffset + o * 4, 3);
    if (o >= 0 && o < views.length) views[o] = v;
  }

  return v;
}

/** @see WinQuake/progs.h G_STRING */
export function prGlobalString(o: number): string {
  return prGetString(qcvm.prGlobalsInt[o]);
}

/** @see WinQuake/progs.h G_FUNCTION */
export function prGlobalFunction(o: number): number {
  return qcvm.prGlobalsInt[o];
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

// Edict number <-> pointer helpers
// In C these use byte pointer arithmetic on qcvm->edicts.
// In JS we use an array of Edict objects.

/**
 * The active VM's edicts (Ironwail's qcvm->edicts, num_edicts, max_edicts).
 * The server's are server/state.ts's Server, which core reaches through
 * progsDeps.
 */
export function prEdictTable(): EdictTable {
  const table = qcvm.edictTable;
  return table !== null ? table : svServer();
}

/** prEdictTable's edicts, for code that runs only once they are allocated */
export function prEdicts(): Edict[] {
  const edicts = prEdictTable().edicts;
  if (edicts === null) throw new Error("PR_Edicts: no map loaded");
  return edicts;
}

/** @see WinQuake/pr_edict.c EDICT_NUM */
export function prEdictNum(n: number): Edict {
  const sv = prEdictTable();
  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= sv.maxEdicts) {
    prHostError("prEdictNum: bad number " + n);
  }

  const edicts = prEdicts();
  if (n >= edicts.length) {
    edGrowEdicts(n + 1);
  }

  return edicts[n];
}

/**
 * Not in C, which allocates all sv.max_edicts edicts at map load. The field
 * data is allocated whole, as the table's word block (prAllocEdicts), but
 * the Edict records, each with its links, leafs and baseline, start smaller
 * (svSpawnServer) and grow here, up to sv.maxEdicts, each taking its row of
 * the block. edAlloc keeps one edict past sv.numEdicts, so prNextEdict
 * of the last edict is a free one, as with C's fixed array.
 */
export function edGrowEdicts(count: number): void {
  const maxEdicts = prEdictTable().maxEdicts;
  const edicts = prEdicts();
  if (count > maxEdicts) {
    count = maxEdicts;
  }
  const entityfields = edicts[0]._entityfields;
  const block = edBlock(edicts);
  // rows past the block (a test's table grown past its capacity) keep a
  // buffer of their own, as every edict did before the block
  const rows = block !== null ? block.capacity : 0;
  for (let i = edicts.length; i < count; i++) {
    edicts.push(new Edict(i, entityfields, i < rows ? block : null));
  }
}

/** A table's field data, one row an edict: `index * words + ofs` */
export interface WordBlock {
  readonly ints: Int32Array;
  readonly floats: Float32Array;
  /** the row stride */
  readonly words: number;
  /** how many rows */
  readonly capacity: number;
}

/** prAllocEdicts' edicts: the records, with the block their fields view */
export interface EdictRows extends Array<Edict> {
  block: WordBlock;
}

/** The block a table's edicts view, or null for one built by hand */
export function edBlock(edicts: Edict[]): WordBlock | null {
  const block = (edicts as Partial<EdictRows>).block;
  return block !== undefined ? block : null;
}

/** @see WinQuake/pr_edict.c NUM_FOR_EDICT */
export function prNumForEdict(e: Edict): number {
  const n = e.index;

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= prEdictTable().numEdicts) {
    prHostError("prNumForEdict: bad pointer");
  }

  return n;
}

/** @see WinQuake/progs.h NEXT_EDICT */
export function prNextEdict(e: Edict): Edict {
  return prEdicts()[e.index + 1];
}

/** @see WinQuake/progs.h EDICT_TO_PROG */
export function prEdictToProg(e: Edict): number {
  return e.index;
}

/**
 * C's PROG_TO_EDICT is pointer arithmetic into an array of sv.max_edicts
 * edicts, all zeroed at map load. sv.edicts grows on demand here (see
 * edGrowEdicts), so an edict number past the allocated ones but below
 * sv.maxEdicts grows the array, as prEdictNum does, and reads a zeroed edict.
 * Numbers outside [0, sv.maxEdicts) still return undefined: C reads past the
 * array there. prExecuteProgram turns the TypeError of an edict opcode, and
 * a builtin's PRBadEdictError, into a prRunError.
 * @see WinQuake/progs.h PROG_TO_EDICT
 */
export function prProgToEdict(e: number): Edict {
  const edicts = prEdicts();
  const ed = edicts[e];
  if (
    ed !== undefined || e < edicts.length ||
    e >= prEdictTable().maxEdicts ||
    // not in C: a client program's table grows at spawn only (edAlloc), so a
    // stray number can't allocate edicts
    qcvm.edictTable !== null
  ) {
    return ed;
  }

  edGrowEdicts(e + 1);
  return edicts[e];
}

// Edict field access helpers (match C macros)
// E_FLOAT, E_INT, E_VECTOR, E_STRING (prEdictFloat, prEdictInt, ...)

/** @see WinQuake/progs.h E_FLOAT */
export function prEdictFloat(e: Edict, o: number): number {
  return e._fieldAccessor.getFloat(o);
}

/** @see WinQuake/progs.h E_FLOAT */
export function prSetEdictFloat(e: Edict, o: number, v: number): void {
  e._fieldAccessor.setFloat(o, v);
}

/** @see WinQuake/progs.h E_INT */
export function prEdictInt(e: Edict, o: number): number {
  return e._fieldAccessor.getInt32(o);
}

/** @see WinQuake/progs.h E_INT */
export function prSetEdictInt(e: Edict, o: number, v: number): void {
  e._fieldAccessor.setInt32(o, v);
}

/** @see WinQuake/progs.h E_VECTOR */
export function prEdictVector(e: Edict, o: number): Float32Array {
  return e._fieldAccessor.getVector(o);
}

/** @see WinQuake/progs.h E_STRING */
export function prEdictString(e: Edict, o: number): string {
  return prGetString(e._fieldAccessor.getInt32(o));
}

// prGlobalEdict, prGlobalEdictNum (G_EDICT, G_EDICTNUM) - read edict from globals

/**
 * A vector read or written outside an accessor's words (EdictFieldAccessor.getVector).
 * prExecuteProgram makes it a prRunError, which this module can't call. Not
 * every RangeError is one: V8 raises it for a stack overflow or an array length
 * as well, which are engine bugs and stay exceptions.
 */
export class PRVectorRangeError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "PRVectorRangeError";
  }
}

/**
 * A builtin's edict argument or global that names no edict. prExecuteProgram makes it
 * a prRunError, which this module can't call: exec.ts imports it.
 */
export class PRBadEdictError extends Error {
  constructor(readonly num: number) {
    super("bad edict number " + num);
  }
}

/**
 * PROG_TO_EDICT for a builtin or an FTE opcode, which reads the number from a global (self,
 * msg_entity, an argument).
 */
export function prBuiltinEdict(n: number): Edict {
  const ed = prProgToEdict(n);
  // Not in C, which reads past the edicts (FTEQW reads the world instead):
  // a builtin given an edict there is none of is a run error
  if (ed === undefined) {
    throw new PRBadEdictError(n);
  }
  return ed;
}

/** @see WinQuake/progs.h G_EDICT */
export function prGlobalEdict(o: number): Edict {
  return prBuiltinEdict(qcvm.prGlobalsInt[o]);
}

/** @see WinQuake/progs.h G_EDICTNUM */
export function prGlobalEdictNum(o: number): number {
  return prNumForEdict(prGlobalEdict(o));
}

/** @see WinQuake/pr_cmds.c RETURN_EDICT */
export function prReturnEdict(e: Edict): void {
  qcvm.prGlobalsInt[OFS_RETURN] = prEdictToProg(e);
}

/**
 * The QuakeC VM: Qcvm, the state of the server's and the client's VM (the
 * globals progs.h extern's), the switch between them, the VM's unload, and
 * access to the active VM's globals (progs.h's G_FLOAT and G_VECTOR as
 * functions: prGlobalFloat). Its edicts are edict_mem.ts and its strings
 * progs_strings.ts.
 *
 * Origin: WinQuake/progs.h; QuakeSpasm Quake/progs.h; Ironwail Quake/progs.h; Ironwail Quake/pr_cmds.c; WinQuake/pr_edict.c; WinQuake/pr_exec.c; Ironwail Quake/pr_edict.c; Quakespasm-Spiked Quake/progs.h
 *
 * @module
 */

import { sysError } from "../platform/sys.ts";
import { type DDef, type DFunction, type DPrograms } from "./opcodes.ts";
import type { ProgsProfile } from "../game-api/game_module.ts";
import { type GlobalVars } from "./progdefs.ts";
import { comHostError } from "../net/sizebuf.ts";
import { PROTOCOL_ICARO } from "../net/protocol/protocol_defs.ts";
import type { PrThread } from "./thread.ts";
import type { PrHeaderKind } from "./layout.ts";
import type { QcFiles } from "./builtins/files.ts";
import type { Search } from "./builtins/search.ts";
import type { StrbufState } from "./string_buffer.ts";
import type { JsonState } from "./json.ts";
import type { Edict } from "./edict_mem.ts";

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
// prStringsData is written through prSetStringsData (progs_strings.ts), which keeps
// prStringsSize in step with it. Every other field is written directly.

// Deliberate deviation from id (32 and 2048): Ironwail's and
// Quakespasm-Spiked's limits (progs.h; QuakeSpasm has 64 and 2048), so deeply recursive mods don't hit "stack overflow"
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
 * A VM's edicts: Ironwail's qcvm->edicts, num_edicts and max_edicts, with the
 * settings edAlloc grows and reuses them by. The client VM's is made here
 * (prNewEdictTable); the server VM's is the server's own state, Server
 * (server/state.ts), which the wiring binds to svQcvm.
 */
export interface EdictTable {
  /** null in the server's until a map loads; prEdicts (edict_mem.ts) checks */
  edicts: Edict[] | null;
  /** @see Ironwail Quake/progs.h qcvm_t.num_edicts */
  numEdicts: number;
  /** @see Ironwail Quake/progs.h qcvm_t.max_edicts */
  maxEdicts: number;
  /** Server's state; 0 elsewhere, so the world edict stays writable */
  state: number;
  /**
   * Not in C: how many edicts edAlloc leaves alone, from 0: the world and the
   * server's clients (Quakespasm-Spiked qcvm_t.reserved_edicts), the world only
   * for the client VM
   */
  reservedEdicts: number;
  /**
   * Not in C, where qcvm->edicts is all max_edicts at load: edAlloc grows the
   * records in multiples of this, one past numEdicts (1: exactly that; the
   * client VM's grow in chunks, for memory on low-end devices)
   */
  growChunk: number;
  /** server started with nomonsters: ED_LoadFromFile skips monster_* (Ironwail) */
  nomonsters: boolean;
  /** the time edAlloc and edFree stamp and compare: the server's, the program's */
  clock(): number;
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
  // how a MOVETYPE_BOUNCE entity bounces (physics.ts svPhysicsToss)
  bouncefactor: number;
  bouncestop: number;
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
    bouncefactor: -1,
    bouncestop: -1,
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
   * pr_string_temp buffers; see progs_strings.ts).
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
   * The progs has asked checkextension for DP_SV_PRECACHEANYTIME, or has been
   * warned of precaching after loading, so it isn't warned again. Cleared
   * when a progs loads.
   * @see Quakespasm-Spiked Quake/progs.h qcvm_t.precacheanytime
   */
  precacheAnyTime: boolean;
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
   * when the progs asks for `DP_EF_RED` or `DP_EF_BLUE`, which only keeps
   * its bits 64 and 128 raw (entity_send.ts svWireEffects).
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
   * This VM's edicts (prEdictTable, edict_mem.ts). The server VM's is
   * Server, which the wiring binds to svQcvm; until then an empty one.
   */
  edictTable: EdictTable;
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
  /** strzone's blocks: offset -> size in bytes, with the NUL (progs_strings.ts) */
  prZoneLive: Map<number, number>;
  /** the blocks strunzone freed (progs_strings.ts) */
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
   * The last tokenize's tokens (builtins/tokenize.ts). Ironwail's are one static
   * array; per VM here so one program never reads the other's.
   */
  qctoken: string[];
  /**
   * Where each of the last tokenize's tokens starts and ends in its string,
   * for argv_start_index and argv_end_index (builtins/tokenize.ts).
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

/**
 * How many edicts the client VM's table grows by (not in C, where qcvm->edicts
 * is all max_edicts at load, which costs too much memory on a low-end device)
 */
const CLIENT_EDICT_CHUNK = 64;

/**
 * An empty table with the client VM's settings: its edicts are the program's,
 * timed by the program's `time` (the VM that is active when it runs) and
 * grown in chunks of CLIENT_EDICT_CHUNK; only the world is reserved.
 */
export function prNewEdictTable(edicts: Edict[] | null = []): EdictTable {
  return {
    edicts,
    numEdicts: 0,
    maxEdicts: 0,
    state: 0,
    reservedEdicts: 1,
    growChunk: CLIENT_EDICT_CHUNK,
    nomonsters: false,
    clock: () => prGlobalStruct().time,
  };
}

function prNewQCVM(edictTable: EdictTable): Qcvm {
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
    precacheAnyTime: false,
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
export const svQcvm: Qcvm = prNewQCVM(prNewEdictTable(null));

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
    // the server's table is the server's own state, which a program unload
    // leaves as it is
    const fresh = prNewQCVM(server ? vm.edictTable : prNewEdictTable());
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
  /** host.c: shuts down the server and client and unwinds to Host_Frame */
  hostError(error: string, ...args: unknown[]): never;
}

export const progsDeps: ProgsDeps = {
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

// The VM raises hostError through progsDeps. Kept in progs.ts so edict_mem.ts's
// prEdictNum and prNumForEdict can use it.
export function prHostError(error: string): never {
  progsDeps.hostError(error);
  sysError("PR_HostError: Host_Error returned");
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

/** @see WinQuake/progs.h G_FUNCTION */
export function prGlobalFunction(o: number): number {
  return qcvm.prGlobalsInt[o];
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

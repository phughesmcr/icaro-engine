/**
 * Edicts, and access to the active VM's globals, strings and edicts: progs.h's
 * macros (G_FLOAT, E_STRING, PROG_TO_EDICT) as functions (prGlobalFloat,
 * prEdictString, prProgToEdict).
 *
 * Origin: WinQuake/progs.h; QuakeSpasm Quake/progs.h; Ironwail Quake/progs.h; Ironwail Quake/pr_cmds.c
 *
 * @module
 */

import { Link } from "../sim/link.ts";
import { sysError } from "../platform/sys.ts";
import { EntityState } from "../sim/entity_types.ts";
import { OFS_RETURN } from "./opcodes.ts";
import type { DStatement } from "./opcodes.ts";
import type { ProgsProfile } from "../game-api/game_module.ts";
import { EntVars } from "./progdefs.ts";
import { comHostError } from "../net/sizebuf.ts";
import { EdictFieldAccessor, type EdictTable, qcvm } from "./progs_state.ts";
import type { Server, ServerStatic } from "../server/state.ts";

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
  // The fields here and in EdictFieldAccessor (progs_state.ts) are `declare`d: emitted class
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
/** @see WinQuake/pr_edict.c type_size */
export const typeSize = [1, 1, 1, 3, 1, 1, 1, 1];

/** Sets the string table and the count of its bytes in use. */
export function prSetStringsData(d: Uint8Array): void {
  qcvm.prStringsData = d;
  qcvm.prStringsSize = d.length;
}

/**
 * Sets prStatements and builds prCode, the flat copy of it the interpreter
 * reads, so the two always match.
 */
export function prSetStatements(s: DStatement[]): void {
  qcvm.prStatements = s;

  const code = new Int32Array(s.length * 4);
  for (let i = 0; i < s.length; i++) {
    const st = s[i];
    code[i * 4] = st.op;
    code[i * 4 + 1] = st.a;
    code[i * 4 + 2] = st.b;
    code[i * 4 + 3] = st.c;
  }

  qcvm.prCode = code;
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
    const at = ofs - 0x20000000;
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
 * strcmp( prGetString( a ), prGetString( b ) ) for OP_EQ_S, OP_NE_S and pfFind,
 * comparing the bytes in prStringsData without building JS strings. An offset
 * outside the table reads as "", and so does a string with no NUL before the end
 * of the table, as in prGetString.
 */
export function prStrcmpOfs(a: number, b: number): number {
  if (a === b) {
    return 0;
  }

  const data = qcvm.prStringsData;
  const size = qcvm.prStringsSize;
  if (!(a >= 0 && a < size)) a = size;
  if (!(b >= 0 && b < size)) b = size;

  for (;; a++, b++) {
    const ca = a < size ? data[a] : 0;
    const cb = b < size ? data[b] : 0;
    if (ca !== cb) {
      return ca < cb ? -1 : 1;
    }
    if (ca === 0) {
      return 0;
    }
  }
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
 * A builtin's edict argument or global that names no edict. prExecuteProgram makes it
 * a prRunError, which this module can't call: exec.ts imports it.
 */
export class PRBadEdictError extends Error {
  constructor(readonly num: number) {
    super("bad edict number " + num);
  }
}

/**
 * PROG_TO_EDICT for a builtin, which reads the number from a global (self,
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

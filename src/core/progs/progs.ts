// Origin: WinQuake/progs.h; QuakeSpasm Quake/progs.h; Ironwail Quake/progs.h; Ironwail Quake/pr_cmds.c
// program execution definitions

import { link_t } from "../common/common.ts";
import { Sys_Error } from "../../platform/sys.ts";
import { entity_state_t } from "../engine_defs.ts";
import { OFS_RETURN } from "./pr_comp.ts";
import type { dstatement_t } from "./pr_comp.ts";
import type { cvar_t } from "../console/cvar.ts";
import type { entvars_t, globalvars_t } from "../server/progdefs.ts";
import { server_context, SV_Server } from "../server_context.ts";
import { type edict_table_t, qcvm } from "./progs_state.ts";

/**
 * The QuakeC VM profile (docs/archive/architecture-plan-2026-11.md step 9, G3).
 * PR_Init fills the game's part from GameModule.progs (game_module.ts).
 * progdefs.ts sets the engine's field layout (createEntvars, createGlobalvars)
 * when it loads, until it moves to core; the rest are the engine's defaults.
 */
export interface pr_profile_t {
  /** progdefs.h PROGHEADER_CRC: the header CRC a progs.dat must carry */
  headerCrc: number;
  /** builds an edict's entvars_t over its fields (progdefs.ts) */
  createEntvars: ((fields: EdictFieldAccessor) => entvars_t) | null;
  /** builds pr_global_struct over pr_globals (progdefs.ts) */
  createGlobalvars: ((globals: EdictFieldAccessor) => globalvars_t) | null;
  /** pr_cmds.c: installs the builtin table (PR_Init) */
  initBuiltins: (() => void) | null;
  /** Per-progs builtin setup after a progs.dat loads (PR_LoadProgs) */
  initProgsBuiltins: (() => void) | null;
  /** pr_checkextension, registered by PR_Init when not null */
  checkextensionCvar: cvar_t | null;
  /** "%5.1f" for ED_Print and friends */
  format5_1f: (v: number) => string;
  ss_active: number;
  qexQuadLight: number;
  qexPentaLight: number;
  qexCandleLight: number;
  /**
   * pr_edict.c PR_GlobalString, for pr_exec.c's PR_PrintStatement (trace and
   * run-time errors). pr_exec.ts doesn't import pr_edict.ts, which imports
   * it; set by PR_Init, as are the next two.
   */
  PR_GlobalString: (ofs: number) => string;
  /** pr_edict.c PR_GlobalStringNoContents, as PR_GlobalString */
  PR_GlobalStringNoContents: (ofs: number) => string;
  /** pr_edict.c ED_Print, for PR_ExecuteProgram's NULL function error */
  ED_Print: (ed: edict_t) => void;
}

function PR_NotInitialised(): never {
  throw new Error("pr_edict.ts: PR_Init has not run");
}

export const pr_profile: pr_profile_t = {
  headerCrc: 0,
  createEntvars: null,
  createGlobalvars: null,
  initBuiltins: null,
  initProgsBuiltins: null,
  checkextensionCvar: null,
  // "%5.1f", as pr_builtins.ts PF_Format5_1f
  format5_1f: (v: number): string => {
    const s = v.toFixed(1);
    return s.length < 5 ? " ".repeat(5 - s.length) + s : s;
  },
  ss_active: 1, // server.h ss_active
  qexQuadLight: 16, // EF_QEX_QUADLIGHT (server.ts)
  qexPentaLight: 32, // EF_QEX_PENTALIGHT
  qexCandleLight: 64, // EF_QEX_CANDLELIGHT
  PR_GlobalString: PR_NotInitialised,
  PR_GlobalStringNoContents: PR_NotInitialised,
  ED_Print: PR_NotInitialised,
};

export const MAX_ENT_LEAFS = 16;

// eval_t - union type for accessing progs data as different types
// In C this is a union of string, float, vector[3], function, int, edict.
// In JS we provide accessor helpers on the backing ArrayBuffer.

// EdictFieldAccessor - provides typed access to an ArrayBuffer region
// Used for both pr_globals and per-edict field data.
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

// edict_t - entity dictionary entry
export class edict_t {
  // The fields here and in EdictFieldAccessor are `declare`d: emitted class
  // fields start as undefined, which widens V8's field representations, and
  // the server reads these on every frame.
  /** entity number (replaces pointer arithmetic) */
  declare index: number;
  declare free: boolean;
  /** linked to a division node or leaf */
  declare area: link_t;
  declare num_leafs: number;
  declare leafnums: Int32Array;
  declare baseline: entity_state_t;
  /** sv.time when the object was freed */
  declare freetime: number;
  /** johnfitz -- ENTALPHA_* byte, from the "alpha" key or field */
  declare alpha: number;
  /**
   * Ironwail progs.h: mod overrides waterlevel (sv_phys.ts
   * SV_Physics_Client). As in the C, ED_ClearEdict leaves it and
   * sendforcewater alone; each SV_SpawnServer makes new edicts.
   */
  declare forcewater: boolean;
  /** Ironwail: forcewater has changed and needs to be sent to the client */
  declare sendforcewater: boolean;
  /** johnfitz -- send time until nextthink to client for better lerp timing */
  declare sendinterval: boolean;
  /** v.frame and the think time before the last think (sv_phys.ts) */
  declare oldframe: number;
  declare oldthinktime: number;
  declare _fieldBuffer: ArrayBuffer;
  declare _fieldAccessor: EdictFieldAccessor;
  /** the accessor's views, for the interpreter's field opcodes */
  declare _intView: Int32Array;
  declare _floatView: Float32Array;
  /** C exported fields from progs (entvars_t) */
  declare v: entvars_t;
  /** slots of field data, for clearing and ED_GrowEdicts */
  declare _entityfields: number;

  constructor(index: number, entityfields: number) {
    this.index = index;
    this.free = false;

    this.area = new link_t();

    this.num_leafs = 0;
    // Deliberate deviation (Ironwail edict_t): int leaf numbers, since
    // BSP2 maps may have more than 32767 leafs. The C holds shorts.
    this.leafnums = new Int32Array(MAX_ENT_LEAFS);

    this.baseline = new entity_state_t();

    this.freetime = 0.0;

    this.alpha = 0; // Ironwail edict_t
    this.forcewater = false; // Ironwail edict_t
    this.sendforcewater = false;
    this.sendinterval = false; // QuakeSpasm progs.h edict_t
    this.oldframe = 0.0;
    this.oldthinktime = 0.0;

    // Allocate field data backing buffer
    // entityfields is the number of int/float slots for the v (entvars) fields
    // Additional fields from progs come immediately after
    this._fieldBuffer = new ArrayBuffer(entityfields * 4);
    this._fieldAccessor = new EdictFieldAccessor(
      this._fieldBuffer,
      0,
      entityfields,
    );
    this._intView = this._fieldAccessor._intView;
    this._floatView = this._fieldAccessor._floatView;

    // C exported fields from progs (entvars_t). progdefs.ts sets
    // createEntvars when it loads; null is left only for an edict built
    // without it (unit tests that never read v).
    const createEntvars = pr_profile.createEntvars;
    this.v = createEntvars !== null ?
      createEntvars(this._fieldAccessor) :
      null as unknown as entvars_t;

    this._entityfields = entityfields;
  }

  // Clear entity variable fields (memset &e->v to 0)
  clearFields(): void {
    this._fieldAccessor.clearAll();
  }
}

// Progs module state: the VM's globals are the fields of the active qcvm
// (progs_state.ts). PR_SetStatements and PR_SetStringsData write the two that
// carry derived state; everything else writes qcvm's fields directly.

// Temp string buffers for PF_ftos/PF_vtos, at the end of pr_strings_data.
// Deliberate deviation from id (pr_cmds.c pr_string_temp[128], one shared
// buffer), taken from Ironwail/QuakeSpasm (pr_cmds.c PR_GetTempString): a
// ring of buffers, so bprint( ftos( a ), ftos( b ) ) prints both values rather
// than b twice. Ironwail declares 1024 buffers but indexes them with a byte,
// so only 256 are ever used; we reserve those 256. Each is Ironwail's 1024
// bytes, which the string extension builtins (strcat, substring, sprintf,
// argv) need; id's 128 was only ever filled by ftos and vtos. Each VM has its
// own ring, at qcvm.pr_string_temp_ofs of its string table.
export const STRINGTEMP_BUFFERS = 256;
export const STRINGTEMP_LENGTH = 1024;

// type_size[etype] - number of int/float slots per type
export const type_size = [1, 1, 1, 3, 1, 1, 1, 1];

/** Sets the string table and the count of its bytes in use. */
export function PR_SetStringsData(d: Uint8Array | null): void {
  qcvm.pr_strings_data = d;
  qcvm.pr_strings_size = d != null ? d.length : 0;
}

/**
 * Sets pr_statements and builds pr_code, the flat copy of it the interpreter
 * reads, so the two always match.
 */
export function PR_SetStatements(s: dstatement_t[] | null): void {
  qcvm.pr_statements = s;
  if (s === null || s === undefined) {
    qcvm.pr_code = null;
    return;
  }

  const code = new Int32Array(s.length * 4);
  for (let i = 0; i < s.length; i++) {
    const st = s[i];
    code[i * 4] = st.op;
    code[i * 4 + 1] = st.a;
    code[i * 4 + 2] = st.b;
    code[i * 4 + 3] = st.c;
  }

  qcvm.pr_code = code;
}

// Host_Error lives in host.ts, above core; the VM raises it through
// server_context (server_context.ts), which host.ts fills. Kept in progs.ts so
// EDICT_NUM and NUM_FOR_EDICT can use it.
export function PR_HostError(error: string): never {
  server_context.Host_Error(error);
  Sys_Error("PR_HostError: Host_Error returned");
}

// Write a string into the next pr_string_temp buffer (STRINGTEMP_LENGTH bytes
// with its NUL) and return its offset into pr_strings_data. Mirrors Ironwail's
// PR_GetTempString: pre-increment a byte index, so the first buffer used is 1.
export function PR_SetTempString(str: string): number {
  const vm = qcvm;
  vm.pr_string_tempindex = (vm.pr_string_tempindex + 1) & 0xff;
  const ofs = vm.pr_string_temp_ofs +
    ((STRINGTEMP_BUFFERS - 1) & vm.pr_string_tempindex) * STRINGTEMP_LENGTH;

  const data = vm.pr_strings_data!;
  const len = Math.min(str.length, STRINGTEMP_LENGTH - 1); // leave room for the NUL
  for (let i = 0; i < len; i++) {
    data[ofs + i] = str.charCodeAt(i);
  }

  data[ofs + len] = 0; // null terminator
  return ofs;
}

// Zoned strings for the strzone/strunzone builtins. Ironwail Z_Mallocs each
// one and tracks it in qcvm->knownzone; here each is a block in
// pr_strings_data, and strunzone puts the block on a free list that later
// strzone calls reuse, so a mod that zones strings every frame doesn't grow
// the string table without bound. The lists are the VM's, since the offsets
// are into its table; a progs load clears them, because it replaces the table.

export function PR_ZoneString(str: string): number {
  const { pr_zone_live, pr_zone_free } = qcvm;
  const need = str.length + 1;

  // best fit among the freed blocks
  let best = -1;
  for (let i = 0; i < pr_zone_free.length; i++) {
    const size = pr_zone_free[i].size;
    if (size >= need && (best < 0 || size < pr_zone_free[best].size)) {
      best = i;
    }
  }

  if (best < 0) {
    const ofs = PR_AppendString(str);
    pr_zone_live.set(ofs, need);
    return ofs;
  }

  const block = pr_zone_free[best];
  pr_zone_free.splice(best, 1);
  const data = qcvm.pr_strings_data!;
  for (let i = 0; i < str.length; i++) {
    data[block.ofs + i] = str.charCodeAt(i) & 0xff;
  }
  data[block.ofs + str.length] = 0;
  pr_zone_live.set(block.ofs, block.size);
  return block.ofs;
}

// Returns false if ofs is not a live zoned string
export function PR_UnzoneString(ofs: number): boolean {
  const { pr_zone_live, pr_zone_free } = qcvm;
  const size = pr_zone_live.get(ofs);
  if (size === undefined) {
    return false;
  }

  pr_zone_live.delete(ofs);
  pr_zone_free.push({ ofs, size });
  qcvm.pr_strings_data![ofs] = 0; // a stale reference now reads as ""
  return true;
}

export function PR_ClearZoneStrings(): void {
  qcvm.pr_zone_live.clear();
  qcvm.pr_zone_free.length = 0;
}

// Append a NUL-terminated string (one byte per character, Latin-1, as
// PR_GetString decodes it) and return its offset. This stands in for C's
// Hunk_Alloc in ED_NewString. Capacity doubles, so spawning a map's entities
// reallocates the table a few times rather than once per string.
export function PR_AppendString(str: string): number {
  const ofs = qcvm.pr_strings_size;
  const end = ofs + str.length + 1;

  let data = qcvm.pr_strings_data!;
  if (end > data.length) {
    const grown = new Uint8Array(Math.max(end, data.length * 2));
    grown.set(data.subarray(0, ofs));
    data = qcvm.pr_strings_data = grown;
  }

  for (let i = 0; i < str.length; i++) {
    data[ofs + i] = str.charCodeAt(i) & 0xff;
  }
  data[end - 1] = 0;

  qcvm.pr_strings_size = end;
  return ofs;
}

// Global access helper macros (ported as functions)
// These match the C macros: G_FLOAT, G_INT, G_VECTOR, G_STRING, etc.

// The pr_globals views are null only before PR_LoadProgs, which sets them
// before any QuakeC runs.

export function G_FLOAT(o: number): number {
  return qcvm.pr_globals_float![o];
}

export function G_FLOAT_SET(o: number, v: number): void {
  qcvm.pr_globals_float![o] = v;
}

export function G_INT(o: number): number {
  return qcvm.pr_globals_int![o];
}

export function G_INT_SET(o: number, v: number): void {
  qcvm.pr_globals_int![o] = v;
}

// G_VECTOR keeps the views it has made, by slot, for the pr_globals_float they
// were made on (qcvm.g_vector_views and g_vector_floats). A view aliases the
// same bytes every time, so builtins that read a vector parameter get the one
// view instead of allocating a typed array per call, as
// EdictFieldAccessor.getVector does.
export function G_VECTOR(o: number): Float32Array {
  const vm = qcvm;
  const floats = vm.pr_globals_float!;
  if (vm.g_vector_floats !== floats) {
    vm.g_vector_floats = floats;
    vm.g_vector_views = new Array<Float32Array | null>(floats.length).fill(
      null,
    );
  }

  const views = vm.g_vector_views;
  let v = views[o];
  if (v === null || v === undefined) {
    v = new Float32Array(floats.buffer, floats.byteOffset + o * 4, 3);
    if (o >= 0 && o < views.length) views[o] = v;
  }

  return v;
}

export function G_STRING(o: number): string {
  return PR_GetString(qcvm.pr_globals_int![o]);
}

export function G_FUNCTION(o: number): number {
  return qcvm.pr_globals_int![o];
}

// String table helpers

export function PR_GetString(ofs: number): string {
  // Bound by the bytes in use, not the buffer: PR_AppendString leaves zeroed
  // spare capacity past pr_strings_size.
  const data = qcvm.pr_strings_data!;
  const size = qcvm.pr_strings_size;
  if (ofs < 0 || ofs >= size) return "";

  let s = "";
  for (let i = ofs; i < size; i++) {
    if (data[i] === 0) break;
    s += String.fromCharCode(data[i]);
  }

  return s;
}

/**
 * strcmp( PR_GetString( a ), PR_GetString( b ) ) for OP_EQ_S, OP_NE_S and PF_Find,
 * comparing the bytes in pr_strings_data without building JS strings. An offset
 * outside the table reads as "", and so does a string with no NUL before the end
 * of the table, as in PR_GetString.
 */
export function PR_strcmp_ofs(a: number, b: number): number {
  if (a === b) {
    return 0;
  }

  const data = qcvm.pr_strings_data!;
  const size = qcvm.pr_strings_size;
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
// In JS we use an array of edict_t objects.

/**
 * The active VM's edicts (Ironwail's qcvm->edicts, num_edicts, max_edicts).
 * The server's are server.ts's server_t, which core reaches through
 * server_context.
 */
export function PR_EdictTable(): edict_table_t {
  const table = qcvm.edict_table;
  return table !== null ? table : SV_Server();
}

/** PR_EdictTable's edicts, for code that runs only once they are allocated */
export function PR_Edicts(): edict_t[] {
  const edicts = PR_EdictTable().edicts;
  if (edicts === null) throw new Error("PR_Edicts: no map loaded");
  return edicts;
}

export function EDICT_NUM(n: number): edict_t {
  const sv = PR_EdictTable();
  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= sv.max_edicts) {
    PR_HostError("EDICT_NUM: bad number " + n);
  }

  const edicts = PR_Edicts();
  if (n >= edicts.length) {
    ED_GrowEdicts(n + 1);
  }

  return edicts[n];
}

/**
 * Not in C, which allocates all sv.max_edicts edicts at map load. With
 * MAX_EDICTS at 32000 (quakedef.ts) that would cost tens of megabytes per
 * map, so sv.edicts starts smaller (SV_SpawnServer) and grows here, up to
 * sv.max_edicts. ED_Alloc keeps one edict past sv.num_edicts, so NEXT_EDICT
 * of the last edict is a free one, as with C's fixed array.
 */
export function ED_GrowEdicts(count: number): void {
  const max_edicts = PR_EdictTable().max_edicts;
  const edicts = PR_Edicts();
  if (count > max_edicts) {
    count = max_edicts;
  }
  const entityfields = edicts[0]._entityfields;
  for (let i = edicts.length; i < count; i++) {
    edicts.push(new edict_t(i, entityfields));
  }
}

export function NUM_FOR_EDICT(e: edict_t): number {
  const n = e.index;

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= PR_EdictTable().num_edicts) {
    PR_HostError("NUM_FOR_EDICT: bad pointer");
  }

  return n;
}

export function NEXT_EDICT(e: edict_t): edict_t {
  return PR_Edicts()[e.index + 1];
}

export function EDICT_TO_PROG(e: edict_t): number {
  return e.index;
}

/**
 * C's PROG_TO_EDICT is pointer arithmetic into an array of sv.max_edicts
 * edicts, all zeroed at map load. sv.edicts grows on demand here (see
 * ED_GrowEdicts), so an edict number past the allocated ones but below
 * sv.max_edicts grows the array, as EDICT_NUM does, and reads a zeroed edict.
 * Numbers outside [0, sv.max_edicts) still return undefined: C reads past the
 * array there, and PR_ExecuteProgram turns the TypeError into a PR_RunError.
 */
export function PROG_TO_EDICT(e: number): edict_t {
  const edicts = PR_Edicts();
  const ed = edicts[e];
  if (
    ed !== undefined || e < edicts.length ||
    e >= PR_EdictTable().max_edicts
  ) {
    return ed;
  }

  ED_GrowEdicts(e + 1);
  return edicts[e];
}

// Edict field access helpers (match C macros)
// E_FLOAT, E_INT, E_VECTOR, E_STRING

export function E_FLOAT(e: edict_t, o: number): number {
  return e._fieldAccessor.getFloat(o);
}

export function E_FLOAT_SET(e: edict_t, o: number, v: number): void {
  e._fieldAccessor.setFloat(o, v);
}

export function E_INT(e: edict_t, o: number): number {
  return e._fieldAccessor.getInt32(o);
}

export function E_INT_SET(e: edict_t, o: number, v: number): void {
  e._fieldAccessor.setInt32(o, v);
}

export function E_VECTOR(e: edict_t, o: number): Float32Array {
  return e._fieldAccessor.getVector(o);
}

export function E_STRING(e: edict_t, o: number): string {
  return PR_GetString(e._fieldAccessor.getInt32(o));
}

// G_EDICT, G_EDICTNUM - read edict from globals

export function G_EDICT(o: number): edict_t {
  return PROG_TO_EDICT(qcvm.pr_globals_int![o]);
}

export function G_EDICTNUM(o: number): number {
  return NUM_FOR_EDICT(G_EDICT(o));
}

export function RETURN_EDICT(e: edict_t): void {
  qcvm.pr_globals_int![OFS_RETURN] = EDICT_TO_PROG(e);
}

// Ported from: WinQuake/progs.h -- program execution definitions

import { link_t } from "./common.js";
import { Sys_Error } from "../platform/sys.ts";
import { entity_state_t } from "./engine_defs.ts";
import { OFS_RETURN } from "./pr_comp.js";
import { server_context } from "./server_context.ts";
import { qcvm } from "./progs_state.ts";

/**
 * Game-layer QuakeC VM profile (docs/architecture-plan.md step 9, G3).
 * Registered by the game layer (progdefs.js, pr_cmds.js, server.ts,
 * sv_main.js, world.js) before loading progs.dat.
 */
export const pr_profile = {
  headerCrc: 0,
  createEntvars: null,
  createGlobalvars: null,
  initBuiltins: null,
  initProgsBuiltins: null,
  checkextensionCvar: null,
  format5_1f: (v) => {
    const s = v.toFixed(1);
    return s.length < 5 ? " ".repeat(5 - s.length) + s : s;
  },
  unlinkEdict: null,
  reserveSignonSpace: null,
  // pr_cmds.c PF_changeyaw, which sv_move.c SV_StepDirection calls directly
  /** @type {(() => void) | null} */
  changeyaw: null,
  ss_active: 1,
  qexQuadLight: 16,
  qexPentaLight: 32,
  qexCandleLight: 64,
};

/** Registers game-specific QuakeC VM hooks and struct factories. */
export function PR_RegisterProfile(hooks) {
  if (hooks.headerCrc !== undefined) pr_profile.headerCrc = hooks.headerCrc;
  if (hooks.createEntvars !== undefined) {
    pr_profile.createEntvars = hooks.createEntvars;
  }
  if (hooks.createGlobalvars !== undefined) {
    pr_profile.createGlobalvars = hooks.createGlobalvars;
  }
  if (hooks.initBuiltins !== undefined) {
    pr_profile.initBuiltins = hooks.initBuiltins;
  }
  if (hooks.initProgsBuiltins !== undefined) {
    pr_profile.initProgsBuiltins = hooks.initProgsBuiltins;
  }
  if (hooks.checkextensionCvar !== undefined) {
    pr_profile.checkextensionCvar = hooks.checkextensionCvar;
  }
  if (hooks.format5_1f !== undefined) pr_profile.format5_1f = hooks.format5_1f;
  if (hooks.unlinkEdict !== undefined) {
    pr_profile.unlinkEdict = hooks.unlinkEdict;
  }
  if (hooks.reserveSignonSpace !== undefined) {
    pr_profile.reserveSignonSpace = hooks.reserveSignonSpace;
  }
  if (hooks.changeyaw !== undefined) pr_profile.changeyaw = hooks.changeyaw;
  if (hooks.ss_active !== undefined) pr_profile.ss_active = hooks.ss_active;
  if (hooks.qexQuadLight !== undefined) {
    pr_profile.qexQuadLight = hooks.qexQuadLight;
  }
  if (hooks.qexPentaLight !== undefined) {
    pr_profile.qexPentaLight = hooks.qexPentaLight;
  }
  if (hooks.qexCandleLight !== undefined) {
    pr_profile.qexCandleLight = hooks.qexCandleLight;
  }
}

export const MAX_ENT_LEAFS = 16;

// eval_t - union type for accessing progs data as different types
// In C this is a union of string, float, vector[3], function, int, edict.
// In JS we provide accessor helpers on the backing ArrayBuffer.

// EdictFieldAccessor - provides typed access to an ArrayBuffer region
// Used for both pr_globals and per-edict field data.
export class EdictFieldAccessor {
  constructor(buffer, byteOffset, length) {
    // buffer: ArrayBuffer
    // byteOffset: starting byte offset
    // length: number of 32-bit slots
    this._buffer = buffer;
    this._byteOffset = byteOffset;
    this._length = length;
    this._floatView = new Float32Array(buffer, byteOffset, length);
    this._intView = new Int32Array(buffer, byteOffset, length);
    this._vectors = null; // lazily allocated cache of getVector views, by slot
  }

  getFloat(ofs) {
    return this._floatView[ofs];
  }

  setFloat(ofs, v) {
    this._floatView[ofs] = v;
  }

  getInt32(ofs) {
    return this._intView[ofs];
  }

  setInt32(ofs, v) {
    this._intView[ofs] = v;
  }

  getVector(ofs) {
    // The view aliases the same bytes every time, so build it once per slot
    // instead of allocating a typed array on every field read.
    let vectors = this._vectors;
    if (vectors === null) {
      vectors = this._vectors = new Array(this._length).fill(null);
    }

    let v = vectors[ofs];
    if (v === null || v === undefined) {
      v = new Float32Array(this._buffer, this._byteOffset + ofs * 4, 3);
      if (ofs >= 0 && ofs < vectors.length) vectors[ofs] = v;
    }

    return v;
  }

  setVector(ofs, v) {
    this._floatView[ofs] = v[0];
    this._floatView[ofs + 1] = v[1];
    this._floatView[ofs + 2] = v[2];
  }

  // Clear a range of slots to zero
  clear(startOfs, count) {
    for (let i = 0; i < count; i++) {
      this._intView[startOfs + i] = 0;
    }
  }

  // Clear all slots
  clearAll() {
    this._intView.fill(0);
  }
}

// edict_t - entity dictionary entry
export class edict_t {
  constructor(index, entityfields) {
    this.index = index; // entity number (replaces pointer arithmetic)
    this.free = false;

    this.area = new link_t(); // linked to a division node or leaf

    this.num_leafs = 0;
    // Deliberate deviation (Ironwail edict_t): int leaf numbers, since
    // BSP2 maps may have more than 32767 leafs. The C holds shorts.
    this.leafnums = new Int32Array(MAX_ENT_LEAFS);

    this.baseline = new entity_state_t();

    this.freetime = 0.0; // sv.time when the object was freed

    this.alpha = 0; // johnfitz -- ENTALPHA_* byte, from the "alpha" key or field (Ironwail edict_t)

    // Allocate field data backing buffer
    // entityfields is the number of int/float slots for the v (entvars) fields
    // Additional fields from progs come immediately after
    this._fieldBuffer = new ArrayBuffer(entityfields * 4);
    this._fieldAccessor = new EdictFieldAccessor(
      this._fieldBuffer,
      0,
      entityfields,
    );
    // The accessor's views, for the interpreter's field opcodes
    this._intView = this._fieldAccessor._intView;
    this._floatView = this._fieldAccessor._floatView;

    // C exported fields from progs (entvars_t, via registered game profile)
    this.v = pr_profile.createEntvars !== null ?
      pr_profile.createEntvars(this._fieldAccessor) :
      null;

    // Store entityfields count for clearing
    this._entityfields = entityfields;
  }

  // Clear entity variable fields (memset &e->v to 0)
  clearFields() {
    this._fieldAccessor.clearAll();
  }
}

// Progs module state: the VM's globals are the fields of qcvm
// (progs_state.ts). PR_SetStatements and PR_SetStringsData write the two that
// carry derived state; everything else writes qcvm's fields directly.

// Temp string buffers for PF_ftos/PF_vtos, at the end of pr_strings_data.
// Deliberate deviation from id (pr_cmds.c pr_string_temp[128], one shared
// buffer), taken from Ironwail/QuakeSpasm (pr_cmds.c PR_GetTempString): a
// ring of buffers, so bprint( ftos( a ), ftos( b ) ) prints both values rather
// than b twice. Ironwail declares 1024 buffers but indexes them with a byte,
// so only 256 are ever used; we reserve those 256. Each is Ironwail's 1024
// bytes, which the string extension builtins (strcat, substring, sprintf,
// argv) need; id's 128 was only ever filled by ftos and vtos. The ring starts
// at qcvm.pr_string_temp_ofs.
export const STRINGTEMP_BUFFERS = 256;
export const STRINGTEMP_LENGTH = 1024;
let pr_string_tempindex = 0; // C: static byte pr_string_tempindex

// type_size[etype] - number of int/float slots per type
export const type_size = [1, 1, 1, 3, 1, 1, 1, 1];

/** Sets the string table and the count of its bytes in use. */
export function PR_SetStringsData(d) {
  qcvm.pr_strings_data = d;
  qcvm.pr_strings_size = d != null ? d.length : 0;
}

/**
 * Sets pr_statements and builds pr_code, the flat copy of it the interpreter
 * reads, so the two always match.
 */
export function PR_SetStatements(s) {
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

// Host_Error lives in host.js, above core; the VM raises it through
// server_context (server_context.ts), which host.js fills. Kept in progs.js so
// EDICT_NUM and NUM_FOR_EDICT can use it.
export function PR_HostError(error) {
  server_context.Host_Error(error);
  Sys_Error("PR_HostError: Host_Error returned");
}

// Write a string into the next pr_string_temp buffer (STRINGTEMP_LENGTH bytes
// with its NUL) and return its offset into pr_strings_data. Mirrors Ironwail's
// PR_GetTempString: pre-increment a byte index, so the first buffer used is 1.
export function PR_SetTempString(str) {
  pr_string_tempindex = (pr_string_tempindex + 1) & 0xff;
  const ofs = qcvm.pr_string_temp_ofs +
    ((STRINGTEMP_BUFFERS - 1) & pr_string_tempindex) * STRINGTEMP_LENGTH;

  const data = qcvm.pr_strings_data;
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
// the string table without bound. PR_LoadProgs clears both lists, because it
// replaces the string table.
const pr_zone_live = new Map(); // offset -> block size in bytes, with the NUL
const pr_zone_free = []; // { ofs, size }

export function PR_ZoneString(str) {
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
  const data = qcvm.pr_strings_data;
  for (let i = 0; i < str.length; i++) {
    data[block.ofs + i] = str.charCodeAt(i) & 0xff;
  }
  data[block.ofs + str.length] = 0;
  pr_zone_live.set(block.ofs, block.size);
  return block.ofs;
}

// Returns false if ofs is not a live zoned string
export function PR_UnzoneString(ofs) {
  const size = pr_zone_live.get(ofs);
  if (size === undefined) {
    return false;
  }

  pr_zone_live.delete(ofs);
  pr_zone_free.push({ ofs, size });
  qcvm.pr_strings_data[ofs] = 0; // a stale reference now reads as ""
  return true;
}

export function PR_ClearZoneStrings() {
  pr_zone_live.clear();
  pr_zone_free.length = 0;
}

// Append a NUL-terminated string (one byte per character, Latin-1, as
// PR_GetString decodes it) and return its offset. This stands in for C's
// Hunk_Alloc in ED_NewString. Capacity doubles, so spawning a map's entities
// reallocates the table a few times rather than once per string.
export function PR_AppendString(str) {
  const ofs = qcvm.pr_strings_size;
  const end = ofs + str.length + 1;

  let data = qcvm.pr_strings_data;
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

export function G_FLOAT(o) {
  return qcvm.pr_globals_float[o];
}

export function G_FLOAT_SET(o, v) {
  qcvm.pr_globals_float[o] = v;
}

export function G_INT(o) {
  return qcvm.pr_globals_int[o];
}

export function G_INT_SET(o, v) {
  qcvm.pr_globals_int[o] = v;
}

// The views G_VECTOR has made, by slot, for the pr_globals_float they were made
// on. A view aliases the same bytes every time, so builtins that read a
// vector parameter get the one view instead of allocating a typed array per
// call, as EdictFieldAccessor.getVector does.
let g_vector_views = null;
let g_vector_floats = null;

export function G_VECTOR(o) {
  const floats = qcvm.pr_globals_float;
  if (g_vector_floats !== floats) {
    g_vector_floats = floats;
    g_vector_views = new Array(floats.length).fill(null);
  }

  let v = g_vector_views[o];
  if (v === null || v === undefined) {
    v = new Float32Array(floats.buffer, floats.byteOffset + o * 4, 3);
    if (o >= 0 && o < g_vector_views.length) g_vector_views[o] = v;
  }

  return v;
}

export function G_STRING(o) {
  return PR_GetString(qcvm.pr_globals_int[o]);
}

export function G_FUNCTION(o) {
  return qcvm.pr_globals_int[o];
}

// String table helpers

export function PR_GetString(ofs) {
  // Bound by the bytes in use, not the buffer: PR_AppendString leaves zeroed
  // spare capacity past pr_strings_size.
  const data = qcvm.pr_strings_data;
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
 * PR_strcmp( PR_GetString( a ), PR_GetString( b ) ) for OP_EQ_S, OP_NE_S and PF_Find,
 * comparing the bytes in pr_strings_data without building JS strings. An offset
 * outside the table reads as "", and so does a string with no NUL before the end
 * of the table, as in PR_GetString.
 */
export function PR_strcmp_ofs(a, b) {
  if (a === b) {
    return 0;
  }

  const data = qcvm.pr_strings_data;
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
// In C these use byte pointer arithmetic on sv.edicts.
// In JS we use an array of edict_t objects.

// sv is server.ts's server_t, which core reaches through server_context.

export function EDICT_NUM(n) {
  const sv = server_context.sv;
  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= sv.max_edicts) {
    PR_HostError("EDICT_NUM: bad number " + n);
  }

  if (n >= sv.edicts.length) {
    ED_GrowEdicts(n + 1);
  }

  return sv.edicts[n];
}

/**
 * Not in C, which allocates all sv.max_edicts edicts at map load. With
 * MAX_EDICTS at 32000 (quakedef.js) that would cost tens of megabytes per
 * map, so sv.edicts starts smaller (SV_SpawnServer) and grows here, up to
 * sv.max_edicts. ED_Alloc keeps one edict past sv.num_edicts, so NEXT_EDICT
 * of the last edict is a free one, as with C's fixed array.
 */
export function ED_GrowEdicts(count) {
  const sv = server_context.sv;
  const edicts = sv.edicts;
  if (count > sv.max_edicts) {
    count = sv.max_edicts;
  }
  const entityfields = edicts[0]._entityfields;
  for (let i = edicts.length; i < count; i++) {
    edicts.push(new edict_t(i, entityfields));
  }
}

export function NUM_FOR_EDICT(e) {
  const n = e.index;

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation)
  if (n < 0 || n >= server_context.sv.num_edicts) {
    PR_HostError("NUM_FOR_EDICT: bad pointer");
  }

  return n;
}

export function NEXT_EDICT(e) {
  return server_context.sv.edicts[e.index + 1];
}

export function EDICT_TO_PROG(e) {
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
export function PROG_TO_EDICT(e) {
  const edicts = server_context.sv.edicts;
  const ed = edicts[e];
  if (
    ed !== undefined || e < edicts.length ||
    e >= server_context.sv.max_edicts
  ) {
    return ed;
  }

  ED_GrowEdicts(e + 1);
  return edicts[e];
}

// Edict field access helpers (match C macros)
// E_FLOAT, E_INT, E_VECTOR, E_STRING

export function E_FLOAT(e, o) {
  return e._fieldAccessor.getFloat(o);
}

export function E_FLOAT_SET(e, o, v) {
  e._fieldAccessor.setFloat(o, v);
}

export function E_INT(e, o) {
  return e._fieldAccessor.getInt32(o);
}

export function E_INT_SET(e, o, v) {
  e._fieldAccessor.setInt32(o, v);
}

export function E_VECTOR(e, o) {
  return e._fieldAccessor.getVector(o);
}

export function E_STRING(e, o) {
  return PR_GetString(e._fieldAccessor.getInt32(o));
}

// G_EDICT, G_EDICTNUM - read edict from globals

export function G_EDICT(o) {
  return PROG_TO_EDICT(qcvm.pr_globals_int[o]);
}

export function G_EDICTNUM(o) {
  return NUM_FOR_EDICT(G_EDICT(o));
}

export function RETURN_EDICT(e) {
  qcvm.pr_globals_int[OFS_RETURN] = EDICT_TO_PROG(e);
}

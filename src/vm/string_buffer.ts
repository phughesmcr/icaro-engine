// Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/common/pr_bgcmd.c

/**
 * String buffers (`DP_QC_STRINGBUFFERS`: `buf_create` and the `bufstr_*`
 * family) and FTE's hash tables (`FTE_QC_HASHTABLES`), for any VM. Both are
 * the active VM's: a handle names a slot in the table of the VM that made it,
 * and unloading the VM (prClearProgs) frees them, hash table 0 with them. The VM is
 * untrusted, so the counts and sizes are capped where the references' are
 * not.
 * @module
 */

import { conDPrintf, conWarning } from "../console/print.ts";
import {
  saveIsString,
  saveParseCount,
  saveParseWord,
  saveQuote,
  saveString,
  saveTokens,
  saveWord,
} from "./save_text.ts";
import { cvarSortedList } from "../console/cvar.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
} from "./opcodes.ts";
import {
  prGlobalFloat,
  prGlobalInt,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  type Qcvm,
  qcvm,
} from "./progs.ts";
import {
  prGlobalString,
  prSetTempString,
  STRINGTEMP_LENGTH,
} from "./progs_strings.ts";

/** Buffers a program may hold (QSS: `NUMSTRINGBUFS`) */
export const MAX_STRBUFS = 64;
/** Strings in one buffer. Deviation: the references grow without a bound. */
const MAX_STRBUF_ENTRIES = 65536;
/** Characters a VM may keep in buffers and hash tables together */
const MAX_STRBUF_CHARS = 8 * 1024 * 1024;
/** Hash tables a program may hold */
export const MAX_HASHTABLES = 64;
/** Entries in one hash table */
const MAX_HASH_ENTRIES = 65536;

/** FTE's `typeandflags` bits for `hash_add` */
const HASH_REPLACE = 256;
const HASH_ADD = 512;

/** QuakeC's etypes, as hash tables take them */
const EV_STRING = 1;
const EV_VECTOR = 3;
const EV_ENTITY = 4;

interface HashEntry {
  key: string;
  type: number;
  /** a string's text; unused for the other types */
  text: string;
  /**
   * the three words of the other types, raw: a float view would quiet a
   * signalling NaN, and so change an int
   */
  words: Int32Array | null;
  /** its place in the table's `entries` */
  index: number;
}

export interface HashTable {
  defaultType: number;
  entries: HashEntry[];
  byKey: Map<string, HashEntry[]>;
}

/** A VM's string buffers and hash tables (Qcvm.builtinState.strbuf) */
export interface StrbufState {
  buffers: (Array<string | null> | null)[];
  tables: (HashTable | null)[];
  /**
   * the game-persistent table, #0, made on first use. It outlives the
   * server's map change (prLoadProgs) and goes when the VM unloads.
   */
  table0: HashTable | null;
  chars: number;
}

function state(): StrbufState {
  return qcvm.builtinState.strbuf;
}

// buffers -- Quakespasm-Spiked pr_ext.c

function bufferOf(parm: number): Array<string | null> | null {
  const handle = Math.trunc(prGlobalFloat(parm));
  if (handle < 1) return null;
  return state().buffers[handle - 1] ?? null;
}

function charge(delta: number): boolean {
  const s = state();
  if (delta > 0 && s.chars + delta > MAX_STRBUF_CHARS) {
    conDPrintf("QC: string buffers are full\n");
    return false;
  }
  s.chars = Math.max(0, s.chars + delta);
  return true;
}

function bufferChars(buf: Array<string | null>): number {
  let n = 0;
  for (const s of buf) if (s !== null) n += s.length + 1;
  return n;
}

/**
 * float(optional string type, optional float flags) buf_create = #460. Only
 * the type "string" exists; -1 for any other or when every slot is taken.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_create
 */
export function pfBufCreate(): void {
  const type = qcvm.prArgc > 0 ? prGlobalString(OFS_PARM0) : "string";
  if (type.toLowerCase() !== "string") {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }

  const buffers = state().buffers;
  let i = buffers.findIndex((b) => b === null || b === undefined);
  if (i < 0) {
    if (buffers.length >= MAX_STRBUFS) {
      prSetGlobalFloat(OFS_RETURN, -1);
      return;
    }
    i = buffers.length;
  }
  buffers[i] = [];
  prSetGlobalFloat(OFS_RETURN, i + 1);
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_del */
export function pfBufDel(): void {
  const buf = bufferOf(OFS_PARM0);
  if (buf === null) return;
  charge(-bufferChars(buf));
  state().buffers[Math.trunc(prGlobalFloat(OFS_PARM0)) - 1] = null;
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_getsize */
export function pfBufGetsize(): void {
  const buf = bufferOf(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, buf === null ? 0 : buf.length);
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_copy */
export function pfBufCopy(): void {
  const from = bufferOf(OFS_PARM0);
  const to = bufferOf(OFS_PARM1);
  if (from === null || to === null || from === to) return;
  const need = bufferChars(from) - bufferChars(to);
  if (!charge(need)) return;
  to.length = 0;
  for (const s of from) to.push(s);
}

/**
 * void(float bufhandle, float sortprefixlen, float backward) buf_sort = #464:
 * the holes go, then the strings sort by their first sortprefixlen characters
 * (0 for all of them)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_sort
 */
export function pfBufSort(): void {
  const buf = bufferOf(OFS_PARM0);
  if (buf === null) return;
  const prefix = Math.trunc(prGlobalFloat(OFS_PARM1));
  const backward = prGlobalFloat(OFS_PARM2) !== 0;
  const strings = buf.filter((s): s is string => s !== null);
  const key = (s: string) => prefix > 0 ? s.substring(0, prefix) : s;
  strings.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const c = ka < kb ? -1 : ka > kb ? 1 : 0;
    return backward ? -c : c;
  });
  buf.length = 0;
  for (const s of strings) buf.push(s);
}

/**
 * string(float bufhandle, string glue) buf_implode = #465. Deviation: the
 * result is cut where a temp string ends, as in Quakespasm-Spiked, without
 * its message. The glue is put only after something is joined, which leaves
 * out the glue after a leading empty string, as in both references.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_implode
 */
export function pfBufImplode(): void {
  const buf = bufferOf(OFS_PARM0);
  if (buf === null) {
    prSetGlobalInt(OFS_RETURN, 0);
    return;
  }
  const glue = prGlobalString(OFS_PARM1);
  let out = "";
  for (const s of buf) {
    if (s === null) continue;
    if (out.length > 0) out += glue;
    out += s;
    if (out.length >= STRINGTEMP_LENGTH) break;
  }
  prSetGlobalInt(OFS_RETURN, prSetTempString(out));
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_bufstr_get */
export function pfBufstrGet(): void {
  const buf = bufferOf(OFS_PARM0);
  const idx = Math.trunc(prGlobalFloat(OFS_PARM1));
  const s = buf !== null && idx >= 0 && idx < buf.length ? buf[idx] : null;
  prSetGlobalInt(OFS_RETURN, s === null ? 0 : prSetTempString(s));
}

function storeString(buf: Array<string | null>, idx: number, s: string) {
  const old = buf[idx];
  const delta = s.length + 1 -
    (old !== null && old !== undefined ? old.length + 1 : 0);
  if (!charge(delta)) return false;
  while (buf.length <= idx) buf.push(null);
  buf[idx] = s;
  return true;
}

/** The active VM's buffer for a handle (a float), or null: for `buf_loadfile`. */
export function prStrbufOf(handle: number): Array<string | null> | null {
  const h = Math.trunc(handle);
  if (h < 1) return null;
  return state().buffers[h - 1] ?? null;
}

/** Adds a string at the end of a buffer; false when the buffer is full. */
export function prStrbufPush(buf: Array<string | null>, text: string): boolean {
  return buf.length < MAX_STRBUF_ENTRIES && storeString(buf, buf.length, text);
}

/**
 * void(float bufhandle, float string_index, string str) bufstr_set = #467.
 * Deviation: an index past MAX_STRBUF_ENTRIES is dropped.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_bufstr_set
 */
export function pfBufstrSet(): void {
  const buf = bufferOf(OFS_PARM0);
  const idx = Math.trunc(prGlobalFloat(OFS_PARM1));
  if (buf === null || idx < 0 || idx >= MAX_STRBUF_ENTRIES) return;
  storeString(buf, idx, prGlobalString(OFS_PARM2));
}

/**
 * float(float bufhandle, string str, float order) bufstr_add = #468: at the
 * end for a nonzero order, else in the first hole
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_bufstr_add
 */
export function pfBufstrAdd(): void {
  const buf = bufferOf(OFS_PARM0);
  if (buf === null) {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  let idx = buf.length;
  if (prGlobalFloat(OFS_PARM2) === 0) {
    const hole = buf.indexOf(null);
    if (hole >= 0) idx = hole;
  }
  if (
    idx >= MAX_STRBUF_ENTRIES ||
    !storeString(buf, idx, prGlobalString(OFS_PARM1))
  ) {
    prSetGlobalFloat(OFS_RETURN, -1);
    return;
  }
  prSetGlobalFloat(OFS_RETURN, idx);
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_bufstr_free */
export function pfBufstrFree(): void {
  const buf = bufferOf(OFS_PARM0);
  const idx = Math.trunc(prGlobalFloat(OFS_PARM1));
  if (buf === null || idx < 0 || idx >= buf.length) return;
  const s = buf[idx];
  if (s !== null) charge(-(s.length + 1));
  buf[idx] = null;
}

/** Whether text matches a pattern with `*` and `?` (FTE's `wildcmp`) */
export function prWildcmp(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      mark = t;
    } else if (
      p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])
    ) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

/**
 * float(float bufhandle, string match, float matchtype, optional float
 * firstidx, optional float step) bufstr_find = #537. The match types: 1 the
 * whole string, 2 its start, 3 its end, 4 anywhere in it, 5 (and 0) a
 * pattern.
 * @see FTEQW engine/common/pr_bgcmd.c PF_bufstr_find
 */
export function pfBufstrFind(): void {
  prSetGlobalFloat(OFS_RETURN, -1);
  const buf = bufferOf(OFS_PARM0);
  if (buf === null) return;
  const match = prGlobalString(OFS_PARM1);
  let type = Math.trunc(prGlobalFloat(OFS_PARM2));
  if (type === 0) type = 5;
  let idx = qcvm.prArgc > 3 ? Math.trunc(prGlobalFloat(OFS_PARM3)) : 0;
  const step = qcvm.prArgc > 4 ? Math.trunc(prGlobalFloat(OFS_PARM4)) : 1;
  if (idx < 0 || step <= 0) return;
  for (; idx < buf.length; idx += step) {
    const s = buf[idx];
    if (s === null) continue;
    let hit: boolean;
    switch (type) {
      case 1:
        hit = s === match;
        break;
      case 2:
        hit = s.startsWith(match);
        break;
      case 3:
        hit = s.endsWith(match);
        break;
      case 4:
        hit = s.includes(match);
        break;
      default:
        hit = prWildcmp(match, s);
    }
    if (hit) {
      prSetGlobalFloat(OFS_RETURN, idx);
      return;
    }
  }
}

function cvarMatches(pattern: string, name: string): boolean {
  if (pattern === "") return true;
  if (/[*?]/.test(pattern)) return prWildcmp(pattern, name);
  return name.startsWith(pattern);
}

/**
 * void(float bufhandle, string pattern, string antipattern) buf_cvarlist =
 * #517: the names of the cvars that match pattern and not antipattern,
 * sorted. Deviation: Quakespasm-Spiked sorts by a stale prefix length left by
 * `buf_sort` (none at first), so its list is in no order.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_buf_cvarlist
 */
export function pfBufCvarlist(): void {
  const buf = bufferOf(OFS_PARM0);
  if (buf === null) return;
  const pattern = prGlobalString(OFS_PARM1);
  const anti = prGlobalString(OFS_PARM2);
  charge(-bufferChars(buf));
  buf.length = 0;
  for (const v of cvarSortedList()) {
    if (!cvarMatches(pattern, v.name)) continue;
    if (anti !== "" && cvarMatches(anti, v.name)) continue;
    if (buf.length >= MAX_STRBUF_ENTRIES || !charge(v.name.length + 1)) break;
    buf.push(v.name);
  }
}

// hash tables -- FTEQW pr_bgcmd.c

function tableOf(handle: number): HashTable | null {
  const s = state();
  if (handle === 0) {
    s.table0 ??= { defaultType: EV_STRING, entries: [], byKey: new Map() };
    return s.table0;
  }
  return s.tables[handle - 1] ?? null;
}

function checkTable(parm: number): HashTable | null {
  const table = tableOf(Math.trunc(prGlobalFloat(parm)));
  if (table === null) conDPrintf("QC: invalid hash table\n");
  return table;
}

function entryChars(e: HashEntry): number {
  return e.key.length + e.text.length + 16;
}

/** A VM's hash table 0, or null if the program never used it */
export function prStrbufTable0(vm: Qcvm): HashTable | null {
  return vm.builtinState.strbuf.table0;
}

/**
 * Gives a VM that was just cleared (prClearProgs) the hash table 0 it had,
 * with its text counted against the character cap again
 */
export function prStrbufRestoreTable0(vm: Qcvm, table: HashTable | null): void {
  const s = vm.builtinState.strbuf;
  s.table0 = table;
  s.chars = 0;
  if (table === null) return;
  for (const e of table.entries) s.chars += entryChars(e);
}

// Takes the last entry into the freed place, so the cost is constant. FTEQW
// lists keys in its bucket order, which a game cannot rely on either.
function unlinkEntry(table: HashTable, entry: HashEntry): void {
  const entries = table.entries;
  const last = entries.pop()!;
  if (last !== entry) {
    entries[entry.index] = last;
    last.index = entry.index;
  }
  const list = table.byKey.get(entry.key)!;
  list.splice(list.indexOf(entry), 1);
  if (list.length === 0) table.byKey.delete(entry.key);
}

function removeEntry(table: HashTable, entry: HashEntry): void {
  unlinkEntry(table, entry);
  charge(-entryChars(entry));
}

/**
 * hashtable(float tabsize, optional float defaulttype) hash_createtab =
 * #287. The bucket count is of no use here; the type is a QuakeC etype
 * (default a vector).
 * @see FTEQW engine/common/pr_bgcmd.c PF_hash_createtab
 */
export function pfHashCreatetab(): void {
  const tables = state().tables;
  let i = tables.findIndex((t) => t === null || t === undefined);
  if (i < 0) {
    if (tables.length >= MAX_HASHTABLES) {
      // Deviation: FTEQW grows without a bound and returns 0 only when out of
      // memory, which is its persistent table's handle. -1 is no table, and
      // every builtin treats it as one that holds nothing.
      prSetGlobalFloat(OFS_RETURN, -1);
      return;
    }
    i = tables.length;
  }
  const type = qcvm.prArgc > 1 ? Math.trunc(prGlobalFloat(OFS_PARM1)) : 0;
  tables[i] = {
    defaultType: type === 0 ? EV_VECTOR : type,
    entries: [],
    byKey: new Map(),
  };
  // handle 0 is the game's own table
  prSetGlobalFloat(OFS_RETURN, i + 1);
}

/** @see FTEQW engine/common/pr_bgcmd.c PF_hash_destroytab */
export function pfHashDestroytab(): void {
  const handle = Math.trunc(prGlobalFloat(OFS_PARM0));
  const table = handle >= 1 ? state().tables[handle - 1] ?? null : null;
  if (table === null) return;
  for (const e of table.entries) charge(-entryChars(e));
  state().tables[handle - 1] = null;
}

/**
 * void(hashtable table, string name, __variant value, optional float
 * typeandflags) hash_add = #289. A name already in the table is replaced,
 * unless HASH_ADD (512) is set without HASH_REPLACE (256).
 * @see FTEQW engine/common/pr_bgcmd.c PF_hash_add
 */
export function pfHashAdd(): void {
  const table = checkTable(OFS_PARM0);
  const key = prGlobalString(OFS_PARM1);
  if (table === null || key === "") return;
  const flags = qcvm.prArgc > 3 ? Math.trunc(prGlobalFloat(OFS_PARM3)) : 0;
  let type = flags & 0xff;
  if (type === 0) type = table.defaultType;

  const entry: HashEntry = {
    key,
    type,
    text: "",
    words: null,
    index: 0,
  };
  if (type === EV_STRING) {
    entry.text = prGlobalString(OFS_PARM2);
  } else {
    entry.words = new Int32Array(3);
    for (let i = 0; i < 3; i++) entry.words[i] = prGlobalInt(OFS_PARM2 + i);
  }

  const existing = table.byKey.get(key);
  const old = existing !== undefined &&
      ((flags & HASH_ADD) === 0 || (flags & HASH_REPLACE) !== 0) ?
    existing[0] :
    undefined;
  // Deviation: the caps are checked with the old entry's room freed, before
  // it is taken out, so a refused replace keeps the old value.
  if (table.entries.length - (old === undefined ? 0 : 1) >= MAX_HASH_ENTRIES) {
    return;
  }
  if (!charge(entryChars(entry) - (old === undefined ? 0 : entryChars(old)))) {
    return;
  }
  if (old !== undefined) unlinkEntry(table, old);
  entry.index = table.entries.length;
  table.entries.push(entry);
  const list = table.byKey.get(key);
  if (list === undefined) table.byKey.set(key, [entry]);
  else list.push(entry);
}

// an entry's value into the return slots
function returnEntry(e: HashEntry): void {
  if (e.type === EV_STRING) {
    prSetGlobalInt(OFS_RETURN, prSetTempString(e.text));
  } else {
    const words = e.words!;
    for (let i = 0; i < 3; i++) prSetGlobalInt(OFS_RETURN + i, words[i]);
  }
}

/**
 * __variant(hashtable table, string name, optional __variant deflt, optional
 * float requiretype, optional float index) hash_get = #290
 * @see FTEQW engine/common/pr_bgcmd.c PF_hash_get
 */
export function pfHashGet(): void {
  const table = checkTable(OFS_PARM0);
  const key = prGlobalString(OFS_PARM1);
  const argc = qcvm.prArgc;
  const require = argc > 3 ? Math.trunc(prGlobalFloat(OFS_PARM3)) : 0;
  let index = argc > 4 ? Math.trunc(prGlobalFloat(OFS_PARM4)) : 0;

  if (table !== null) {
    for (const e of table.byKey.get(key) ?? []) {
      if (require !== 0 && e.type !== require) continue;
      if (index-- > 0) continue;
      returnEntry(e);
      return;
    }
  }

  // not found: the default as it was passed ('0 0 0' without one)
  for (let i = 0; i < 3; i++) {
    prSetGlobalInt(OFS_RETURN + i, argc > 2 ? prGlobalInt(OFS_PARM2 + i) : 0);
  }
}

/** @see FTEQW engine/common/pr_bgcmd.c PF_hash_delete */
export function pfHashDelete(): void {
  const table = checkTable(OFS_PARM0);
  const key = prGlobalString(OFS_PARM1);
  const first = table?.byKey.get(key)?.[0];
  if (table === null || first === undefined) {
    const r = prGlobalVector(OFS_RETURN);
    r[0] = r[1] = r[2] = 0;
    return;
  }
  returnEntry(first);
  removeEntry(table, first);
}

/** @see FTEQW engine/common/pr_bgcmd.c PF_hash_getkey */
export function pfHashGetkey(): void {
  const table = checkTable(OFS_PARM0);
  const idx = Math.trunc(prGlobalFloat(OFS_PARM1));
  const e = table !== null && idx >= 0 ? table.entries[idx] : undefined;
  prSetGlobalInt(OFS_RETURN, e === undefined ? 0 : prSetTempString(e.key));
}

/**
 * void(hashtable table, void(string key, __variant val) callback, optional
 * string name) hash_getcb = #293. Deviation: nothing, as FTEQW's, whose body
 * is commented out.
 * @see FTEQW engine/common/pr_bgcmd.c PF_hash_getcb
 */
export function pfHashGetcb(): void {
  checkTable(OFS_PARM0);
}

// savegames -- Icaro; FTEQW pr_bgcmd.c PR_buf_savegame, PR_hash_savegame

/**
 * Frees every buffer and table, table 0 too. A loaded game has what its save
 * holds, not what the new level's spawn functions made.
 */
export function prStrbufClear(): void {
  const s = state();
  s.buffers.length = 0;
  s.tables.length = 0;
  s.table0 = null;
  s.chars = 0;
}

/**
 * Adds the savegame lines of the active VM's buffers and hash tables, table 0
 * included, all of them (FTEQW's save only the buffers a program flags, and
 * writes a float with %f). A handle comes back as the number it had.
 * Lines: `qc.buffer <handle> <length>`, then `qc.bufstr <handle> <index>
 * "<text>"` for each string that is not a hole; `qc.hashtable <handle>
 * <defaulttype>`, then `qc.hash <handle> <place among its key> <type> "<key>"`
 * and the string, or the value's three words in hex, for each entry, in the
 * order hash_getkey numbers them.
 */
export function prStrbufSave(lines: string[]): void {
  const s = state();
  for (let i = 0; i < s.buffers.length; i++) {
    const buf = s.buffers[i];
    if (buf === null || buf === undefined) continue;
    lines.push(`qc.buffer ${i + 1} ${buf.length}`);
    for (let j = 0; j < buf.length; j++) {
      const str = buf[j];
      if (str !== null) lines.push(`qc.bufstr ${i + 1} ${j} ${saveQuote(str)}`);
    }
  }
  if (s.table0 !== null && s.table0.entries.length > 0) {
    saveTable(lines, 0, s.table0);
  }
  for (let i = 0; i < s.tables.length; i++) {
    const table = s.tables[i];
    if (table !== null && table !== undefined) saveTable(lines, i + 1, table);
  }
}

function saveTable(lines: string[], handle: number, table: HashTable): void {
  lines.push(`qc.hashtable ${handle} ${table.defaultType}`);
  for (const e of table.entries) {
    const place = table.byKey.get(e.key)!.indexOf(e);
    const head = `qc.hash ${handle} ${place} ${e.type} ${saveQuote(e.key)}`;
    if (e.type === EV_STRING) {
      lines.push(`${head} ${saveQuote(e.text)}`);
    } else {
      const w = e.words!;
      lines.push(
        `${head} ${saveWord(w[0])} ${saveWord(w[1])} ${saveWord(w[2])}`,
      );
    }
  }
}

interface StagedBuffer {
  length: number;
  strings: Map<number, string>;
  damaged: boolean;
}

interface StagedEntry {
  key: string;
  type: number;
  place: number;
  text: string;
  words: Int32Array | null;
}

interface StagedTable {
  defaultType: number;
  entries: StagedEntry[];
  damaged: boolean;
}

/**
 * Makes the buffers and tables the lines of a save hold, in the active VM,
 * which prStrbufClear emptied. A save can be damaged or made by hand: every
 * count, handle, type and size is checked against the limits the builtins
 * keep, and a buffer or table with a bad line is left out whole, with a
 * warning, rather than loaded in part. Lines that are not these are ignored.
 * `numEdicts` bounds an entity entry.
 */
export function prStrbufLoad(
  lines: readonly string[],
  numEdicts: number,
): void {
  const buffers = new Map<number, StagedBuffer>();
  const tables = new Map<number, StagedTable>();
  const dropped = new Set<string>();
  const bad = (what: string) => {
    if (!dropped.has(what)) {
      dropped.add(what);
      conWarning(`savegame: ${what} is damaged and was not loaded\n`);
    }
  };

  for (const line of lines) {
    if (!line.startsWith("qc.buf") && !line.startsWith("qc.hash")) continue;
    const tok = saveTokens(line);
    if (tok === null) {
      // not a line: whose it was, by its first number, is left out whole
      const m = /^qc\.(bufstr|hash) (\d+) /.exec(line);
      const owner = m === null ?
        undefined :
        m[1] === "bufstr" ?
        buffers.get(Number(m[2])) :
        tables.get(Number(m[2]));
      if (owner !== undefined) owner.damaged = true;
      bad("a line of string buffers or hash tables");
      continue;
    }
    switch (tok[0]) {
      case "qc.buffer": {
        const handle = saveParseCount(tok[1] ?? "", MAX_STRBUFS);
        const length = saveParseCount(tok[2] ?? "", MAX_STRBUF_ENTRIES);
        if (handle < 1 || length < 0 || tok.length !== 3) {
          bad("a string buffer");
        } else if (buffers.has(handle)) {
          buffers.get(handle)!.damaged = true;
          bad(`string buffer ${handle}`);
        } else {
          buffers.set(handle, { length, strings: new Map(), damaged: false });
        }
        break;
      }
      case "qc.bufstr": {
        const handle = saveParseCount(tok[1] ?? "", MAX_STRBUFS);
        const buf = buffers.get(handle);
        if (buf === undefined) {
          bad("a string of a buffer that is not there");
          break;
        }
        const index = saveParseCount(tok[2] ?? "", MAX_STRBUF_ENTRIES);
        if (
          index < 0 || index >= buf.length || tok.length !== 4 ||
          !saveIsString(tok[3]) || buf.strings.has(index)
        ) {
          buf.damaged = true;
          bad(`string buffer ${handle}`);
        } else {
          buf.strings.set(index, saveString(tok[3]));
        }
        break;
      }
      case "qc.hashtable": {
        const handle = saveParseCount(tok[1] ?? "", MAX_HASHTABLES);
        const type = saveParseCount(tok[2] ?? "", 255);
        if (handle < 0 || type < 1 || tok.length !== 3) {
          bad("a hash table");
        } else if (tables.has(handle)) {
          tables.get(handle)!.damaged = true;
          bad(`hash table ${handle}`);
        } else {
          tables.set(handle, {
            defaultType: type,
            entries: [],
            damaged: false,
          });
        }
        break;
      }
      case "qc.hash": {
        const handle = saveParseCount(tok[1] ?? "", MAX_HASHTABLES);
        const table = tables.get(handle);
        if (table === undefined) {
          bad("an entry of a hash table that is not there");
          break;
        }
        const entry = stageEntry(tok, numEdicts);
        if (entry === null || table.entries.length >= MAX_HASH_ENTRIES) {
          table.damaged = true;
          bad(`hash table ${handle}`);
        } else {
          table.entries.push(entry);
        }
        break;
      }
      default:
        bad("a line of string buffers or hash tables");
    }
  }

  // what is left must fit the character cap, as it did when it was made
  const s = state();
  let chars = 0;
  for (const [handle, staged] of buffers) {
    if (staged.damaged) continue;
    let n = 0;
    for (const str of staged.strings.values()) n += str.length + 1;
    if (chars + n > MAX_STRBUF_CHARS) {
      bad(`string buffer ${handle} (the buffers are too big)`);
      continue;
    }
    chars += n;
    const buf: Array<string | null> = new Array(staged.length).fill(null);
    for (const [index, str] of staged.strings) buf[index] = str;
    while (s.buffers.length < handle) s.buffers.push(null);
    s.buffers[handle - 1] = buf;
  }
  for (const [handle, staged] of tables) {
    if (staged.damaged) continue;
    let n = 0;
    for (const e of staged.entries) n += e.key.length + e.text.length + 16;
    if (chars + n > MAX_STRBUF_CHARS) {
      bad(`hash table ${handle} (the tables are too big)`);
      continue;
    }
    chars += n;
    const table = buildTable(staged);
    if (handle === 0) {
      s.table0 = table;
    } else {
      while (s.tables.length < handle) s.tables.push(null);
      s.tables[handle - 1] = table;
    }
  }
  s.chars = chars;
}

// `qc.hash <handle> <place> <type> "<key>" <value>`, or null if it is damaged
function stageEntry(tok: string[], numEdicts: number): StagedEntry | null {
  const place = saveParseCount(tok[2] ?? "", MAX_HASH_ENTRIES);
  const type = saveParseCount(tok[3] ?? "", 255);
  const key = tok[4];
  if (place < 0 || type < 1 || key === undefined || !saveIsString(key)) {
    return null;
  }
  if (saveString(key) === "") return null; // hash_add takes none
  if (type === EV_STRING) {
    if (tok.length !== 6 || !saveIsString(tok[5])) return null;
    return {
      key: saveString(key),
      type,
      place,
      text: saveString(tok[5]),
      words: null,
    };
  }
  if (tok.length !== 8) return null;
  const words = new Int32Array(3);
  for (let i = 0; i < 3; i++) {
    const w = saveParseWord(tok[5 + i]);
    if (w === null) return null;
    words[i] = w;
  }
  if (type === EV_ENTITY && (words[0] < 0 || words[0] >= numEdicts)) {
    return null;
  }
  return { key: saveString(key), type, place, text: "", words };
}

function buildTable(staged: StagedTable): HashTable {
  const table: HashTable = {
    defaultType: staged.defaultType,
    entries: [],
    byKey: new Map(),
  };
  for (const e of staged.entries) {
    const entry: HashEntry = {
      key: e.key,
      type: e.type,
      text: e.text,
      words: e.words,
      index: table.entries.length,
    };
    table.entries.push(entry);
    const list = table.byKey.get(e.key);
    if (list === undefined) table.byKey.set(e.key, [entry]);
    else list.push(entry);
  }
  // the entries of one key are in the order hash_get's index counts them
  let places: Map<HashEntry, number> | null = null;
  for (const list of table.byKey.values()) {
    if (list.length < 2) continue;
    if (places === null) {
      places = new Map();
      staged.entries.forEach((e, i) => places!.set(table.entries[i], e.place));
    }
    list.sort((a, b) => places!.get(a)! - places!.get(b)!);
  }
  return table;
}

// Origin: Icaro
// Web-only developer tool: find, read and write the
// server's edicts, with the client's entity of the same number beside each
// (Phase 8 step 8.7, docs/design/agent-tools-design-2026-12.md). A dev session
// calls these as dev("edicts", "find", { classname: "monster_*" }),
// dev("edicts", "get", 1) or dev("edicts", "set", 1, { health: 200 }), headless
// or on the Vite dev server, so arguments and results are plain JSON. Nothing
// the game or the room server loads may import src/app/dev/.
//
// All three need this process to run the server (a map loaded). set also
// passes guard.ts's write check, then writes each value as a map's key would
// be read (pr_edict.ts ED_ParseEpair, so a backslash in a string is an escape)
// and relinks the edict (SV_LinkEdict, without touching triggers). It runs no
// QuakeC and has none of a builtin's side effects: writing model leaves
// modelindex alone (setmodel sets both), and a player's view turns only with
// fixangle set to 1. Field names are the progs' own, without ED_ParseEdict's
// "angle" and "light" rewrites.
//
// get leaves out zero fields and the _x/_y/_z defs, as ED_Write does; naming
// fields returns them whatever they hold. The client entity is whatever
// cl_entities has at that number: current says whether the last server message
// updated it.

import { cl_state } from "../../core/client/cl_state.ts";
import {
  cl,
  cl_entities,
  cl_visedicts,
  cls,
} from "../../core/client/client.ts";
import { ca_connected, SIGNONS } from "../../core/host/client_host.ts";
import {
  ENTALPHA_ENCODE,
  type entity_state_t,
  type entity_t,
} from "../../core/common/engine_defs.ts";
import {
  type ddef_t,
  DEF_SAVEGLOBAL,
  ev_entity,
  ev_field,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
} from "../../core/progs/pr_comp.ts";
import {
  ED_FindField,
  ED_FindFunction,
  ED_ParseEpair,
} from "../../core/progs/pr_edict.ts";
import { ED_FieldAtOfs } from "../../core/progs/pr_print.ts";
import { type edict_t, PR_GetString } from "../../core/progs/progs.ts";
import { qcvm } from "../../core/progs/progs_state.ts";
import { sv } from "../../core/server/server.ts";
import { SV_LinkEdict } from "../../core/server/world.ts";
import { Dev_Matches } from "./cvars.ts";
import { Dev_CheckWrite } from "./guard.ts";

/**
 * A vector is [x, y, z], an entity its number, a function or field its name.
 * A number that JSON can't hold arrives as a string ("NaN", "Infinity").
 */
export type dev_value_t = number | string | (number | string)[];

export interface dev_field_t {
  type:
    | "float"
    | "vector"
    | "string"
    | "entity"
    | "function"
    | "field"
    | "other";
  value: dev_value_t;
}

export interface dev_edict_row_t {
  num: number;
  classname: string;
  targetname: string;
  /** the model field's name, as the QuakeC set it */
  model: string;
  origin: (number | string)[];
}

export interface dev_query_t {
  /** a classname; * and ? are wildcards */
  classname?: string;
  /** a field name: with no value, edicts where it isn't zero */
  field?: string;
  /** the value the field holds, matched whole (no wildcards) */
  value?: unknown;
  /** rows returned, 100 if left out */
  limit?: number;
}

export interface dev_found_t {
  /** every match, of which edicts holds the first limit */
  total: number;
  /** edicts in use or free: numbers run from 0 to count - 1 */
  count: number;
  edicts: dev_edict_row_t[];
}

export interface dev_state_t {
  origin: (number | string)[];
  angles: (number | string)[];
  modelindex: number;
  frame: number;
  colormap: number;
  skin: number;
  effects: number;
  alpha: number;
  scale: number;
}

export interface dev_client_entity_t {
  model: string | null;
  frame: number;
  skinnum: number;
  effects: number;
  /** ENTALPHA_* and ENTSCALE_* bytes */
  alpha: number;
  scale: number;
  /** where it was last drawn or relinked to */
  origin: (number | string)[];
  angles: (number | string)[];
  /** the last two updates, newest first */
  msg_origins: (number | string)[][];
  msg_angles: (number | string)[][];
  msgtime: number;
  /** updated by the last server message */
  current: boolean;
  /** in this frame's visible entity list (the player's own isn't) */
  drawn: boolean;
  forcelink: boolean;
  lerpflags: number;
  lerpstart: number;
  lerptime: number;
  lerpfinish: number;
  previouspose: number;
  currentpose: number;
  movelerpstart: number;
  previousorigin: (number | string)[];
  currentorigin: (number | string)[];
  previousangles: (number | string)[];
  currentangles: (number | string)[];
  baseline: dev_state_t;
}

export interface dev_edict_t {
  num: number;
  free: boolean;
  /** none for a free edict */
  fields: Record<string, dev_field_t>;
  /** what the server holds outside the progs */
  server: {
    /** in the area grid: solid or a trigger */
    linked: boolean;
    num_leafs: number;
    /** sv.time when it was freed */
    freetime: number;
    /** the ENTALPHA_* byte */
    alpha: number;
    baseline: dev_state_t;
  };
  /** null until the local client has signed on, or with no such slot */
  client: dev_client_entity_t | null;
}

/** set's reply: the fields it wrote, read back, and whether the edict is linked */
export interface dev_edict_written_t {
  num: number;
  fields: Record<string, dev_field_t>;
  server: {
    linked: boolean;
    /** the ENTALPHA_* byte */
    alpha: number;
  };
}

const DEFAULT_LIMIT = 100;

function Dev_CheckServer(): void {
  if (sv.active !== true) {
    throw new Error("edicts: this process runs no server (load a map)");
  }
}

// Not EDICT_NUM, which grows sv.edicts and ends the server on a bad number
function Dev_Edict(num: number): edict_t {
  Dev_CheckServer();
  if (!Number.isInteger(num) || num < 0 || num >= sv.num_edicts) {
    throw new Error(
      "edicts: no edict " + JSON.stringify(num) + " (0 to " +
        (sv.num_edicts - 1) + ")",
    );
  }
  return sv.edicts![num];
}

function Dev_Field(name: string): ddef_t {
  const def = ED_FindField(name);
  if (def === null) throw new Error("edicts: the progs has no field " + name);
  return def;
}

function Dev_Number(n: number): number | string {
  return Number.isFinite(n) ? n : String(n);
}

function Dev_Vector(v: ArrayLike<number>): (number | string)[] {
  return [Dev_Number(v[0]), Dev_Number(v[1]), Dev_Number(v[2])];
}

function Dev_Value(ed: edict_t, def: ddef_t): dev_field_t {
  const a = ed._fieldAccessor;
  const ofs = def.ofs;
  switch (def.type & ~DEF_SAVEGLOBAL) {
    case ev_float:
      return { type: "float", value: Dev_Number(a.getFloat(ofs)) };
    case ev_vector:
      return { type: "vector", value: Dev_Vector(a.getVector(ofs)) };
    case ev_string:
      return { type: "string", value: PR_GetString(a.getInt32(ofs)) };
    case ev_entity:
      return { type: "entity", value: a.getInt32(ofs) };
    case ev_function: {
      // a number out of range stays a number
      const i = a.getInt32(ofs);
      const f = qcvm.pr_functions[i];
      return {
        type: "function",
        value: f !== undefined ? PR_GetString(f.s_name) : i,
      };
    }
    case ev_field: {
      const i = a.getInt32(ofs);
      const f = ED_FieldAtOfs(i);
      return {
        type: "field",
        value: f !== null ? PR_GetString(f.s_name) : i,
      };
    }
    default:
      return { type: "other", value: a.getInt32(ofs) };
  }
}

/** Whether every slot of the field is zero, as ED_Write tests it */
function Dev_IsZero(ed: edict_t, def: ddef_t): boolean {
  const size = (def.type & ~DEF_SAVEGLOBAL) === ev_vector ? 3 : 1;
  for (let j = 0; j < size; j++) {
    if (ed._fieldAccessor.getInt32(def.ofs + j) !== 0) return false;
  }
  return true;
}

/** The fields ED_Write would save */
function Dev_SetFields(ed: edict_t): Record<string, dev_field_t> {
  const fields: Record<string, dev_field_t> = {};
  for (let i = 1; i < qcvm.pr_fielddefs.length; i++) {
    const def = qcvm.pr_fielddefs[i];
    const name = PR_GetString(def.s_name);
    if (name.length >= 2 && name[name.length - 2] === "_") continue;

    if (!Dev_IsZero(ed, def)) fields[name] = Dev_Value(ed, def);
  }
  return fields;
}

function Dev_State(s: entity_state_t): dev_state_t {
  return {
    origin: Dev_Vector(s.origin),
    angles: Dev_Vector(s.angles),
    modelindex: s.modelindex,
    frame: s.frame,
    colormap: s.colormap,
    skin: s.skin,
    effects: s.effects,
    alpha: s.alpha,
    scale: s.scale,
  };
}

function Dev_Drawn(ent: entity_t): boolean {
  for (let i = 0; i < cl_state.cl_numvisedicts; i++) {
    if (cl_visedicts[i] === ent) return true;
  }
  return false;
}

function Dev_ClientEntity(num: number): dev_client_entity_t | null {
  if (cls.state !== ca_connected || cls.signon !== SIGNONS) return null;
  if (num >= cl_entities.length) return null;

  const e = cl_entities[num];
  return {
    model: e.model !== null ? e.model.name : null,
    frame: e.frame,
    skinnum: e.skinnum,
    effects: e.effects,
    alpha: e.alpha,
    scale: e.scale,
    origin: Dev_Vector(e.origin),
    angles: Dev_Vector(e.angles),
    msg_origins: e.msg_origins.map(Dev_Vector),
    msg_angles: e.msg_angles.map(Dev_Vector),
    msgtime: e.msgtime,
    current: e.msgtime === cl.mtime[0],
    drawn: Dev_Drawn(e),
    forcelink: e.forcelink,
    lerpflags: e.lerpflags,
    lerpstart: e.lerpstart,
    lerptime: e.lerptime,
    lerpfinish: e.lerpfinish,
    previouspose: e.previouspose,
    currentpose: e.currentpose,
    movelerpstart: e.movelerpstart,
    previousorigin: Dev_Vector(e.previousorigin),
    currentorigin: Dev_Vector(e.currentorigin),
    previousangles: Dev_Vector(e.previousangles),
    currentangles: Dev_Vector(e.currentangles),
    baseline: Dev_State(e.baseline),
  };
}

/** Edict num; with names, just those fields */
export function get(num: number, names?: string[] | null): dev_edict_t {
  const ed = Dev_Edict(num);

  let fields: Record<string, dev_field_t> = {};
  if (names !== undefined && names !== null) {
    for (const name of names) {
      const def = Dev_Field(name);
      if (ed.free !== true) fields[name] = Dev_Value(ed, def);
    }
  } else if (ed.free !== true) {
    fields = Dev_SetFields(ed);
  }

  return {
    num,
    free: ed.free,
    fields,
    server: {
      linked: ed.area.prev !== null && ed.area.prev !== ed.area,
      num_leafs: ed.num_leafs,
      freetime: ed.freetime,
      alpha: ed.alpha,
      baseline: Dev_State(ed.baseline),
    },
    client: Dev_ClientEntity(num),
  };
}

function Dev_ParseNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(Math.fround(n)) ? n : null;
}

/**
 * value as the text ED_ParseEpair reads, or a throw: it reads a bad number as
 * 0, and a bad entity number ends the server.
 */
function Dev_Text(def: ddef_t, name: string, value: unknown): string {
  const wants = (what: string) =>
    new Error(
      "edicts: " + name + " wants " + what + ", not " + JSON.stringify(value),
    );

  switch (def.type & ~DEF_SAVEGLOBAL) {
    case ev_float: {
      const n = Dev_ParseNumber(value);
      if (n === null) throw wants("a number");
      return String(n);
    }
    case ev_vector: {
      const parts: unknown[] = Array.isArray(value) ?
        value :
        typeof value === "string" ?
        value.trim().split(/\s+/) :
        [];
      const v = parts.map(Dev_ParseNumber);
      if (v.length !== 3 || v.includes(null)) throw wants("three numbers");
      return v.join(" ");
    }
    case ev_entity: {
      const n = Dev_ParseNumber(value);
      if (n === null || !Number.isInteger(n) || n < 0 || n >= sv.num_edicts) {
        throw wants("an edict number from 0 to " + (sv.num_edicts - 1));
      }
      return String(n);
    }
    case ev_string:
      // the string table holds one byte a character, ending at a NUL
      if (
        typeof value !== "string" ||
        [...value].some((c) => c === "\0" || c.codePointAt(0)! > 0xff)
      ) {
        throw wants("a Latin-1 string");
      }
      return value;
    case ev_function:
      if (typeof value !== "string" || ED_FindFunction(value) === null) {
        throw wants("the name of a function in the progs");
      }
      return value;
    case ev_field:
      if (typeof value !== "string" || ED_FindField(value) === null) {
        throw wants("the name of a field in the progs");
      }
      return value;
    default:
      throw new Error("edicts: " + name + " has a type that can't be written");
  }
}

/** Whether ed's field holds what text (from Dev_Text) would write */
function Dev_Holds(ed: edict_t, def: ddef_t, text: string): boolean {
  const { type, value } = Dev_Value(ed, def);
  switch (type) {
    case "float":
      return ed._fieldAccessor.getFloat(def.ofs) === Math.fround(Number(text));
    case "vector": {
      const v = ed._fieldAccessor.getVector(def.ofs);
      return text.split(" ").every((p, i) => v[i] === Math.fround(Number(p)));
    }
    case "entity":
      return value === Number(text);
    default:
      return value === text;
  }
}

/** The edicts in use that match every part of the query, in number order */
export function find(query?: dev_query_t | null): dev_found_t {
  Dev_CheckServer();
  // JSON has no undefined, so a part left empty may arrive as null
  const classname = query?.classname ?? null;
  const field = query?.field ?? null;
  const value = query?.value ?? null;
  const limit = query?.limit ?? DEFAULT_LIMIT;
  if (value !== null && field === null) {
    throw new Error("edicts: a value needs a field");
  }
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error("edicts: limit wants a whole number, 0 or more");
  }

  const def = field !== null ? Dev_Field(field) : null;
  const text = def !== null && value !== null ?
    Dev_Text(def, field!, value) :
    null;

  // "" with no such field in the progs
  const stringField = (ed: edict_t, name: string): string => {
    const d = ED_FindField(name);
    return d !== null ? PR_GetString(ed._fieldAccessor.getInt32(d.ofs)) : "";
  };

  const edicts: dev_edict_row_t[] = [];
  let total = 0;
  for (let num = 0; num < sv.num_edicts; num++) {
    const ed = sv.edicts![num];
    if (ed.free === true) continue;

    const own = stringField(ed, "classname");
    if (classname !== null && !Dev_Matches(classname, own)) continue;
    if (
      def !== null &&
      (text !== null ? !Dev_Holds(ed, def, text) : Dev_IsZero(ed, def))
    ) {
      continue;
    }

    total++;
    if (edicts.length < limit) {
      edicts.push({
        num,
        classname: own,
        targetname: stringField(ed, "targetname"),
        model: stringField(ed, "model"),
        origin: Dev_Vector(ed.v.origin),
      });
    }
  }

  return { total, count: sv.num_edicts, edicts };
}

/**
 * Writes fields of edict num and relinks it, all or none: every name and value
 * is checked before the first write. "alpha" is accepted whether or not the
 * progs has the field, as in a map. Returns the fields written, read back,
 * and the edict's link and alpha: get has the rest.
 */
export function set(
  num: number,
  values: Record<string, unknown>,
): dev_edict_written_t {
  Dev_CheckWrite("edicts set");

  const ed = Dev_Edict(num);
  if (ed.free === true) throw new Error("edicts: edict " + num + " is free");
  if (
    typeof values !== "object" || values === null || Array.isArray(values) ||
    Object.keys(values).length === 0
  ) {
    throw new Error("edicts: set wants { field: value, ... }");
  }

  const writes: { def: ddef_t; text: string }[] = [];
  const names: string[] = [];
  let alpha: number | null = null;
  for (const [name, value] of Object.entries(values)) {
    // ED_ParseEdict's alpha, for a progs with no .alpha
    if (name === "alpha") {
      alpha = Dev_ParseNumber(value);
      if (alpha === null) throw new Error("edicts: alpha wants a number");
      if (ED_FindField(name) === null) continue;
    }
    const def = Dev_Field(name);
    writes.push({ def, text: Dev_Text(def, name, value) });
    names.push(name);
  }

  if (alpha !== null) ed.alpha = ENTALPHA_ENCODE(alpha);
  for (const { def, text } of writes) {
    ED_ParseEpair(ed._fieldAccessor, def, text);
  }
  SV_LinkEdict(ed, false);

  const written = get(num, names);
  return {
    num,
    fields: written.fields,
    server: { linked: written.server.linked, alpha: written.server.alpha },
  };
}

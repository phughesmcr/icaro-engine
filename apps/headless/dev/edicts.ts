// Origin: Icaro
// Web-only developer tool: find, read and write the
// server's edicts, with the client's entity of the same number beside each. A dev session
// calls these as dev("edicts", "find", { classname: "monster_*" }),
// dev("edicts", "get", 1) or dev("edicts", "set", 1, { health: 200 }), headless
// or on the Vite dev server, so arguments and results are plain JSON. Nothing
// the game or the room server loads may import apps/headless/dev/.
//
// All three need this process to run the server (a map loaded). set also
// passes guard.ts's write check, then writes each value as a map's key would
// be read (edict_text.ts edParseEpair, so a backslash in a string is an escape)
// and relinks the edict (svLinkEdict, without touching triggers). It runs no
// QuakeC and has none of a builtin's side effects: writing model leaves
// modelindex alone (setmodel sets both), and a player's view turns only with
// fixangle set to 1. Field names are the progs' own, without edParseEdict's
// "angle" and "light" rewrites.
//
// get leaves out zero fields and the _x/_y/_z defs, as edWrite does; naming
// fields returns them whatever they hold. The client entity is whatever
// clEntities has at that number: current says whether the last server message
// updated it.

import { clState } from "../../../src/client/client_state.ts";
import {
  cl,
  clEntities,
  cls,
  clVisedicts,
} from "../../../src/client/session.ts";
import { ca_connected, SIGNONS } from "../../../src/host/client_port.ts";
import { entAlphaEncode } from "../../../src/sim/limits.ts";
import {
  type Entity,
  type EntityState,
} from "../../../src/sim/entity_types.ts";
import {
  type DDef,
  DEF_SAVEGLOBAL,
  ev_entity,
  ev_field,
  ev_float,
  ev_function,
  ev_string,
  ev_vector,
} from "../../../src/vm/opcodes.ts";
import { edFindField, edFindFunction } from "../../../src/vm/edict.ts";
import { edParseEpair } from "../../../src/vm/edict_text.ts";
import { edFieldAtOfs } from "../../../src/vm/value_print.ts";
import { type Edict } from "../../../src/vm/edict_mem.ts";
import { prGetString } from "../../../src/vm/progs_strings.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { sv } from "../../../src/server/state.ts";
import { svLinkEdict } from "../../../src/sim/world.ts";
import { devMatches } from "./cvars.ts";
import { devCheckWrite } from "./guard.ts";

/**
 * A vector is [x, y, z], an entity its number, a function or field its name.
 * A number that JSON can't hold arrives as a string ("NaN", "Infinity").
 */
type DevValue = number | string | (number | string)[];

interface DevField {
  type:
    | "float"
    | "vector"
    | "string"
    | "entity"
    | "function"
    | "field"
    | "other";
  value: DevValue;
}

interface DevEdictRow {
  num: number;
  classname: string;
  targetname: string;
  /** the model field's name, as the QuakeC set it */
  model: string;
  origin: (number | string)[];
}

interface DevQuery {
  /** a classname; * and ? are wildcards */
  classname?: string;
  /** a field name: with no value, edicts where it isn't zero */
  field?: string;
  /** the value the field holds, matched whole (no wildcards) */
  value?: unknown;
  /** rows returned, 100 if left out */
  limit?: number;
}

interface DevFound {
  /** every match, of which edicts holds the first limit */
  total: number;
  /** edicts in use or free: numbers run from 0 to count - 1 */
  count: number;
  edicts: DevEdictRow[];
}

interface DevState {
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

interface DevClientEntity {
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
  baseline: DevState;
}

export interface DevEdict {
  num: number;
  free: boolean;
  /** none for a free edict */
  fields: Record<string, DevField>;
  /** what the server holds outside the progs */
  server: {
    /** in the area grid: solid or a trigger */
    linked: boolean;
    num_leafs: number;
    /** sv.time when it was freed */
    freetime: number;
    /** the ENTALPHA_* byte */
    alpha: number;
    baseline: DevState;
  };
  /** null until the local client has signed on, or with no such slot */
  client: DevClientEntity | null;
}

/** set's reply: the fields it wrote, read back, and whether the edict is linked */
interface DevEdictWritten {
  num: number;
  fields: Record<string, DevField>;
  server: {
    linked: boolean;
    /** the ENTALPHA_* byte */
    alpha: number;
  };
}

const DEFAULT_LIMIT = 100;

function devCheckServer(): void {
  if (sv.active !== true) {
    throw new Error("edicts: this process runs no server (load a map)");
  }
}

// Not prEdictNum, which grows sv.edicts and ends the server on a bad number
function devEdict(num: number): Edict {
  devCheckServer();
  if (!Number.isInteger(num) || num < 0 || num >= sv.numEdicts) {
    throw new Error(
      "edicts: no edict " + JSON.stringify(num) + " (0 to " +
        (sv.numEdicts - 1) + ")",
    );
  }
  return sv.edicts![num];
}

function devField(name: string): DDef {
  const def = edFindField(name);
  if (def === null) throw new Error("edicts: the progs has no field " + name);
  return def;
}

function devNumber(n: number): number | string {
  return Number.isFinite(n) ? n : String(n);
}

function devVector(v: ArrayLike<number>): (number | string)[] {
  return [devNumber(v[0]), devNumber(v[1]), devNumber(v[2])];
}

function devValue(ed: Edict, def: DDef): DevField {
  const a = ed._fieldAccessor;
  const ofs = def.ofs;
  switch (def.type & ~DEF_SAVEGLOBAL) {
    case ev_float:
      return { type: "float", value: devNumber(a.getFloat(ofs)) };
    case ev_vector:
      return { type: "vector", value: devVector(a.getVector(ofs)) };
    case ev_string:
      return { type: "string", value: prGetString(a.getInt32(ofs)) };
    case ev_entity:
      return { type: "entity", value: a.getInt32(ofs) };
    case ev_function: {
      // a number out of range stays a number
      const i = a.getInt32(ofs);
      const f = qcvm.prFunctions[i];
      return {
        type: "function",
        value: f !== undefined ? prGetString(f.sName) : i,
      };
    }
    case ev_field: {
      const i = a.getInt32(ofs);
      const f = edFieldAtOfs(i);
      return {
        type: "field",
        value: f !== null ? prGetString(f.sName) : i,
      };
    }
    default:
      return { type: "other", value: a.getInt32(ofs) };
  }
}

/** Whether every slot of the field is zero, as edWrite tests it */
function devIsZero(ed: Edict, def: DDef): boolean {
  const size = (def.type & ~DEF_SAVEGLOBAL) === ev_vector ? 3 : 1;
  for (let j = 0; j < size; j++) {
    if (ed._fieldAccessor.getInt32(def.ofs + j) !== 0) return false;
  }
  return true;
}

/** The fields edWrite would save */
function devSetFields(ed: Edict): Record<string, DevField> {
  const fields: Record<string, DevField> = {};
  for (let i = 1; i < qcvm.prFielddefs.length; i++) {
    const def = qcvm.prFielddefs[i];
    const name = prGetString(def.sName);
    if (name.length >= 2 && name[name.length - 2] === "_") continue;

    if (!devIsZero(ed, def)) fields[name] = devValue(ed, def);
  }
  return fields;
}

function devState(s: EntityState): DevState {
  return {
    origin: devVector(s.origin),
    angles: devVector(s.angles),
    modelindex: s.modelindex,
    frame: s.frame,
    colormap: s.colormap,
    skin: s.skin,
    effects: s.effects,
    alpha: s.alpha,
    scale: s.scale,
  };
}

function devDrawn(ent: Entity): boolean {
  for (let i = 0; i < clState.clNumvisedicts; i++) {
    if (clVisedicts[i] === ent) return true;
  }
  return false;
}

export function devClientEntity(num: number): DevClientEntity | null {
  if (cls.state !== ca_connected || cls.signon !== SIGNONS) return null;
  if (num >= clEntities.length) return null;

  const e = clEntities[num];
  return {
    model: e.model !== null ? e.model.name : null,
    frame: e.frame,
    skinnum: e.skinnum,
    effects: e.effects,
    alpha: e.alpha,
    scale: e.scale,
    origin: devVector(e.origin),
    angles: devVector(e.angles),
    msg_origins: e.msgOrigins.map(devVector),
    msg_angles: e.msgAngles.map(devVector),
    msgtime: e.msgtime,
    current: e.msgtime === cl.mtime[0],
    drawn: devDrawn(e),
    forcelink: e.forcelink,
    lerpflags: e.lerpflags,
    lerpstart: e.lerpstart,
    lerptime: e.lerptime,
    lerpfinish: e.lerpfinish,
    previouspose: e.previouspose,
    currentpose: e.currentpose,
    movelerpstart: e.movelerpstart,
    previousorigin: devVector(e.previousorigin),
    currentorigin: devVector(e.currentorigin),
    previousangles: devVector(e.previousangles),
    currentangles: devVector(e.currentangles),
    baseline: devState(e.baseline),
  };
}

/** Edict num; with names, just those fields */
export function get(num: number, names?: string[] | null): DevEdict {
  const ed = devEdict(num);

  let fields: Record<string, DevField> = {};
  if (names !== undefined && names !== null) {
    for (const name of names) {
      const def = devField(name);
      if (ed.free !== true) fields[name] = devValue(ed, def);
    }
  } else if (ed.free !== true) {
    fields = devSetFields(ed);
  }

  return {
    num,
    free: ed.free,
    fields,
    server: {
      linked: ed.area.prev !== null && ed.area.prev !== ed.area,
      num_leafs: ed.numLeafs,
      freetime: ed.freetime,
      alpha: ed.alpha,
      baseline: devState(ed.baseline),
    },
    client: devClientEntity(num),
  };
}

function devParseNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(Math.fround(n)) ? n : null;
}

/**
 * value as the text edParseEpair reads, or a throw: it reads a bad number as
 * 0, and a bad entity number ends the server.
 */
function devText(def: DDef, name: string, value: unknown): string {
  const wants = (what: string) =>
    new Error(
      "edicts: " + name + " wants " + what + ", not " + JSON.stringify(value),
    );

  switch (def.type & ~DEF_SAVEGLOBAL) {
    case ev_float: {
      const n = devParseNumber(value);
      if (n === null) throw wants("a number");
      return String(n);
    }
    case ev_vector: {
      const parts: unknown[] = Array.isArray(value) ?
        value :
        typeof value === "string" ?
        value.trim().split(/\s+/) :
        [];
      const v = parts.map(devParseNumber);
      if (v.length !== 3 || v.includes(null)) throw wants("three numbers");
      return v.join(" ");
    }
    case ev_entity: {
      const n = devParseNumber(value);
      if (n === null || !Number.isInteger(n) || n < 0 || n >= sv.numEdicts) {
        throw wants("an edict number from 0 to " + (sv.numEdicts - 1));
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
      if (typeof value !== "string" || edFindFunction(value) === null) {
        throw wants("the name of a function in the progs");
      }
      return value;
    case ev_field:
      if (typeof value !== "string" || edFindField(value) === null) {
        throw wants("the name of a field in the progs");
      }
      return value;
    default:
      throw new Error("edicts: " + name + " has a type that can't be written");
  }
}

/** Whether ed's field holds what text (from devText) would write */
function devHolds(ed: Edict, def: DDef, text: string): boolean {
  const { type, value } = devValue(ed, def);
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
export function find(query?: DevQuery | null): DevFound {
  devCheckServer();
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

  const def = field !== null ? devField(field) : null;
  const text = def !== null && value !== null ?
    devText(def, field!, value) :
    null;

  // "" with no such field in the progs
  const stringField = (ed: Edict, name: string): string => {
    const d = edFindField(name);
    return d !== null ? prGetString(ed._fieldAccessor.getInt32(d.ofs)) : "";
  };

  const edicts: DevEdictRow[] = [];
  let total = 0;
  for (let num = 0; num < sv.numEdicts; num++) {
    const ed = sv.edicts![num];
    if (ed.free === true) continue;

    const own = stringField(ed, "classname");
    if (classname !== null && !devMatches(classname, own)) continue;
    if (
      def !== null &&
      (text !== null ? !devHolds(ed, def, text) : devIsZero(ed, def))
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
        origin: devVector(ed.v.origin),
      });
    }
  }

  return { total, count: sv.numEdicts, edicts };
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
): DevEdictWritten {
  devCheckWrite("edicts set");

  const ed = devEdict(num);
  if (ed.free === true) throw new Error("edicts: edict " + num + " is free");
  if (
    typeof values !== "object" || values === null || Array.isArray(values) ||
    Object.keys(values).length === 0
  ) {
    throw new Error("edicts: set wants { field: value, ... }");
  }

  const writes: { def: DDef; text: string }[] = [];
  const names: string[] = [];
  let alpha: number | null = null;
  for (const [name, value] of Object.entries(values)) {
    // edParseEdict's alpha, for a progs with no .alpha
    if (name === "alpha") {
      alpha = devParseNumber(value);
      if (alpha === null) throw new Error("edicts: alpha wants a number");
      if (edFindField(name) === null) continue;
    }
    const def = devField(name);
    writes.push({ def, text: devText(def, name, value) });
    names.push(name);
  }

  if (alpha !== null) ed.alpha = entAlphaEncode(alpha);
  for (const { def, text } of writes) {
    edParseEpair(ed._fieldAccessor, def, text);
  }
  svLinkEdict(sv.world, ed, false);

  const written = get(num, names);
  return {
    num,
    fields: written.fields,
    server: { linked: written.server.linked, alpha: written.server.alpha },
  };
}

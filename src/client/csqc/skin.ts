// Origin: FTEQW engine/client/pr_csqc.c; FTEQW engine/gl/gl_alias.c
/**
 * CSQC's custom skins: `setcustomskin`, `loadcustomskin`, `applycustomskin`
 * and `releasecustomskin` (FTEQW's, `FTE_QC_CUSTOMSKINS`). A skin is a small
 * text file (or the text a program gives) that tells the renderer what an
 * entity wears instead of its model's own skin.
 *
 * What is drawn: `replace "surface" "image"` (an image in the paks, in place
 * of the model's skin: a surface is an IQM's mesh name, and the empty surface
 * name is the fallback for the meshes no line names. A model of one surface
 * wears the fallback, or else the first `replace`), and `q1upper` and `q1lower` (the top and bottom colours of a
 * player's skin, as `0xRRGGBB` or a colour 0 to 13). Read and ignored, with
 * one warning each: `compose`, `geomset`, `meshgroup`, `qwskin`, `h2class` and
 * the legacy `surface,shader` lines.
 *
 * The id rules are FTEQW's, as its source reads: `loadcustomskin` returns a
 * 1-based id the program owns until `releasecustomskin`; `applycustomskin`
 * stores the id on the entity without a reference of its own; `setcustomskin`
 * with a file name keeps the skin loaded for good, and without one the entity
 * owns the skin until it is given another or removed. An id that has been
 * released draws nothing: the entity wears its model's skin.
 *
 * Deviations: `compose`, `geomset` and the others above are not drawn; at most
 * `CSQC_MAX_SKINS` skins are held, and `loadfile`-style names are read from
 * the paks only.
 *
 * @module
 */
import { conPrintf } from "../../console/print.ts";
import { comLoadFileAsString } from "../../fs/game_files.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../../vm/opcodes.ts";
import {
  type Builtin,
  prGlobalFloat,
  prSetGlobalFloat,
  qcvm,
} from "../../vm/progs.ts";
import { type Edict, prGlobalEdict } from "../../vm/edict_mem.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";

export const CSQC_MAX_SKINS = 256;

/** Added to a `0xRRGGBB` colour, to tell it from a colour 0 to 13 */
export const SKIN_RGB = 0x1000000;

/** No colour override */
export const SKIN_NO_COLOR = -1;

/** A skin as the renderer reads it: what to draw instead of the model's own */
export interface CsqcSkin {
  /** The id a program holds (1-based); not reused while the skin is held */
  readonly id: number;
  /** File name of a registered skin, "" for one a program gave as text */
  readonly name: string;
  /** The image of `replace` for a model of one surface, "" for none */
  readonly image: string;
  /** The images of `replace` lines that name a surface, by name */
  readonly surfaces: ReadonlyMap<string, string>;
  /** The image of the `replace` that names no surface, "" for none */
  readonly fallback: string;
  /** `q1upper` and `q1lower`: SKIN_RGB + 0xRRGGBB, a colour 0 to 13, or SKIN_NO_COLOR */
  readonly upper: number;
  readonly lower: number;
  refs: number;
}

const skins = new Map<number, CsqcSkin>();
const byName = new Map<string, CsqcSkin>();
let nextId = 1;
const warned = new Set<string>();

/** The skin each edict wears (negative: not owned), by edict number */
let skinobject = new Int32Array(64);
/** The edict's `freetime` when the skin was set: a later one means it was freed */
let skinFreetime = new Float64Array(64);

function warnOnce(what: string): void {
  if (warned.has(what)) return;
  warned.add(what);
  conPrintf("customskin: %s is not drawn\n", what);
}

function parseColor(token: string): number {
  if (/^0x[0-9a-f]+$/i.test(token)) {
    return SKIN_RGB | (Number.parseInt(token, 16) & 0xffffff);
  }
  const n = Number.parseInt(token, 10);
  return n >= 0 && n <= 13 ? n : SKIN_NO_COLOR;
}

interface Parsed {
  image: string;
  surfaces: Map<string, string>;
  fallback: string;
  upper: number;
  lower: number;
}

// one skin file: lines of space-separated, optionally quoted, tokens
function parseSkin(text: string): Parsed {
  let first = "";
  let fallback = "";
  const surfaces = new Map<string, string>();
  let upper = SKIN_NO_COLOR;
  let lower = SKIN_NO_COLOR;
  for (const line of text.split(/\r?\n/)) {
    const tokens = line.match(/"[^"]*"|[^\s,"]+/g);
    if (tokens === null) continue;
    const t = tokens.map((x) => x.startsWith('"') ? x.slice(1, -1) : x);
    switch (t[0].toLowerCase()) {
      case "replace":
        if (t.length >= 3) {
          if (t[1] === "") fallback = t[2];
          else {
            if (first === "") first = t[2];
            // the first line of a surface wins, as FTEQW's search finds it
            if (surfaces.has(t[1]) === false) surfaces.set(t[1], t[2]);
          }
        }
        break;
      case "q1upper":
        if (t.length >= 2) upper = parseColor(t[1]);
        break;
      case "q1lower":
        if (t.length >= 2) lower = parseColor(t[1]);
        break;
      case "compose":
      case "geomset":
      case "meshgroup":
      case "qwskin":
      case "h2class":
        warnOnce(t[0]);
        break;
      default:
        if (t[0].startsWith("tag_")) break;
        if (line.includes(",")) warnOnce("surface,shader");
        break;
    }
  }
  return {
    image: fallback !== "" ? fallback : first,
    surfaces,
    fallback,
    upper,
    lower,
  };
}

function addSkin(name: string, text: string): CsqcSkin | null {
  if (skins.size >= CSQC_MAX_SKINS) {
    conPrintf("customskin: only %d skins are held\n", CSQC_MAX_SKINS);
    return null;
  }
  const p = parseSkin(text);
  while (skins.has(nextId) || nextId <= 0) nextId = (nextId + 1) & 0x7fffff;
  const skin: CsqcSkin = {
    id: nextId++,
    name,
    image: p.image,
    surfaces: p.surfaces,
    fallback: p.fallback,
    upper: p.upper,
    lower: p.lower,
    refs: 1,
  };
  skins.set(skin.id, skin);
  if (name !== "") byName.set(name, skin);
  return skin;
}

/** A skin from a file (shared by name, one more reference) or from text */
function makeSkin(name: string, data: string): CsqcSkin | null {
  if (data !== "") return addSkin("", data);
  const old = byName.get(name);
  if (old !== undefined) {
    old.refs++;
    return old;
  }
  const text = comLoadFileAsString(name);
  return text === null ? null : addSkin(name, text);
}

function wipe(id: number): void {
  const skin = skins.get(Math.abs(id));
  if (skin === undefined) return;
  if (--skin.refs > 0) return;
  skins.delete(skin.id);
  if (skin.name !== "" && byName.get(skin.name) === skin) {
    byName.delete(skin.name);
  }
}

function grow(n: number): void {
  if (n < skinobject.length) return;
  const size = Math.max(n + 1, skinobject.length * 2);
  const a = new Int32Array(size);
  a.set(skinobject);
  skinobject = a;
  const b = new Float64Array(size);
  b.set(skinFreetime);
  skinFreetime = b;
}

/** What an edict wears: its skinobject, or 0 once it has been freed since */
function held(ed: Edict): number {
  const i = ed.index;
  if (i >= skinobject.length || skinobject[i] === 0) return 0;
  if (ed.free || ed.freetime !== skinFreetime[i]) {
    // freed since: an owned skin goes with it
    if (skinobject[i] > 0) wipe(skinobject[i]);
    skinobject[i] = 0;
    return 0;
  }
  return skinobject[i];
}

function setHeld(ed: Edict, value: number): void {
  grow(ed.index);
  const old = held(ed);
  if (old > 0) wipe(old); // only a positive skin is the entity's own
  skinobject[ed.index] = value;
  skinFreetime[ed.index] = ed.freetime;
}

/** The skin an edict wears, or null for its model's own */
export function csqcSkinOf(ed: Edict): CsqcSkin | null {
  const id = held(ed);
  return id === 0 ? null : skins.get(Math.abs(id)) ?? null;
}

/** Drops every skin, at the program's load and unload */
export function csqcSkinClear(): void {
  skins.clear();
  byName.clear();
  skinobject.fill(0);
  nextId = 1;
  warned.clear();
}

/** The number of skins held (tests) */
export function csqcSkinCount(): number {
  return skins.size;
}

/** `varstring`: the arguments from index on, joined (PF_VarString) */
function varString(first: number): string {
  let s = "";
  for (let i = first; i < qcvm.prArgc; i++) {
    s += prGlobalString(OFS_PARM0 + i * 3);
  }
  return s;
}

/**
 * setcustomskin #376 (entity e, string skinfilename, optional string skindata)
 * @see FTEQW engine/client/pr_csqc.c PF_cs_setcustomskin
 */
function pfSetcustomskin(): void {
  const ed = prGlobalEdict(OFS_PARM0);
  const name = prGlobalString(OFS_PARM1);
  const data = varString(2);
  setHeld(ed, 0); // the entity's own previous skin goes
  if (name === "" && data === "") return;
  const skin = makeSkin(name, data);
  if (skin === null) return;
  // a file name's skin stays loaded; only an entity's own text is owned
  setHeld(ed, name !== "" ? -skin.id : skin.id);
}

/**
 * loadcustomskin #377 (string skinfilename, optional string skindata)
 * @see FTEQW engine/client/pr_csqc.c PF_cs_loadcustomskin
 */
function pfLoadcustomskin(): void {
  const name = prGlobalString(OFS_PARM0);
  const data = varString(1);
  const skin = name === "" && data === "" ? null : makeSkin(name, data);
  prSetGlobalFloat(OFS_RETURN, skin === null ? 0 : skin.id);
}

/**
 * applycustomskin #378 (entity e, float skinobj)
 * @see FTEQW engine/client/pr_csqc.c PF_cs_applycustomskin
 */
function pfApplycustomskin(): void {
  const ed = prGlobalEdict(OFS_PARM0);
  const id = prGlobalFloat(OFS_PARM1) | 0;
  setHeld(ed, id === 0 ? 0 : -Math.abs(id));
}

/**
 * releasecustomskin #379 (float skinobj)
 * @see FTEQW engine/client/pr_csqc.c PF_cs_releasecustomskin
 */
function pfReleasecustomskin(): void {
  const id = prGlobalFloat(OFS_PARM0) | 0;
  if (id !== 0) wipe(id);
}

/** The rows of the client's builtin table */
export const csqcSkinRows: [string, Builtin, number][] = [
  ["setcustomskin", pfSetcustomskin, 376],
  ["loadcustomskin", pfLoadcustomskin, 377],
  ["applycustomskin", pfApplycustomskin, 378],
  ["releasecustomskin", pfReleasecustomskin, 379],
];

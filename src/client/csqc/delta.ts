/**
 * Origin: Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/client/pr_csqc.c
 *
 * CSQC's view of the engine's own network entities: `deltalisten`, which lets
 * a program take over drawing the entities of a model, and `getentity`, which
 * reads one entity's lerped state.
 *
 * Each frame the client's relink calls `csqcDeltaStart`, then
 * `csqcDeltaUpdate` for each entity it is about to add to the scene, then
 * `csqcDeltaEnd` (FTEQW's `CSQC_DeltaStart`, `CSQC_DeltaUpdate` and
 * `CSQC_DeltaEnd`). An entity whose model has a listener is mirrored by an edict
 * of the program (`drawmask` `MASK_DELTA`); the listener runs with `self` set
 * to it and `isnew` as its argument, and a true return means the program draws
 * the entity, so the engine does not. A mirror whose entity was not offered in
 * the frame is removed (`CSQC_Ent_Remove` if the program has it, else a free).
 *
 * Only a full program may use either builtin (`csqc_nogameaccess`).
 *
 * As in FTEQW the hook runs before the engine's lights, after the origin is
 * lerped. An entity the program takes gets none of them, and its model's trail
 * (a player's own trail effect) is drawn unless `RSES_NOTRAILS`.
 *
 * Deviations from FTEQW:
 * - `RSES_NOLIGHTS` is kept and ignored, as FTEQW defines it and never reads
 *   it; `RSES_NOLERP`, `RSES_NOROTATE` and `RSES_NOTRAILS` are honoured.
 * - The view entity is offered by the packet-entity loop always, by the player
 *   loop only when it is drawn (the chase camera), and by the NetQuake loop
 *   never.
 * - A taken player (`svc_playerinfo`) still gets the engine's emitted effects
 *   (`clPlayerEffects`), which a taken packet entity does not.
 * - A mirror holds the entity's number, model, origin, angles, frame, skin,
 *   effects, colormap, alpha, scale and colormod. The solid, movetype,
 *   velocity, glowmod and fatness fields are left as the program set them:
 *   Icaro's entity state does not carry them. The tag fields are not
 *   mirrored either, though the state has them (PE_TAGINFO): an attached
 *   entity's mirror holds its offset from the parent as its origin, which a
 *   program that draws it must not take for a place in the world.
 * - A listener is looked up by the model's name when the entity is offered, so
 *   a model the server precaches after the call is found too (FTEQW binds the
 *   names the server has precached at the call; `"*"` is every model).
 * - `getentity` is QSS's `PF_cl_getrenderentity`, with the fields it has.
 *   The colour of a player's pants and shirt come from the scoreboard's
 *   colours; any other entity has none (Icaro keeps no colormap byte for
 *   them). `GE_MINS` to `GE_LIGHT`, `GE_MODELINDEX2`, `GE_FATNESS` to
 *   `GE_RTRADIUS` and `GE_GRAVITYDIR` return zero, as in QSS.
 *
 * @module
 */

import { conPrintf } from "../../console/print.ts";
import {
  colormodChannel,
  entAlphaDecode,
  ENTSCALE_DEFAULT,
  MAX_EDICTS,
  MAX_MODELS,
} from "../../sim/limits.ts";
import { type Entity } from "../../sim/entity_types.ts";
import { angleVectors, vectorCopy } from "../../sim/mathlib.ts";
import { mod_alias, type Model } from "../../sim/model/types.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { edAlloc, edFree } from "../../vm/edict.ts";
import {
  type Builtin,
  prGlobalFloat,
  prGlobalInt,
  prGlobalStruct,
  prSetGlobalFloat,
  qcvm,
} from "../../vm/progs.ts";
import { prEdictNum } from "../../vm/edict_mem.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { d8to24table } from "../../platform/vid_state.ts";
import { cl, clEntities } from "../session.ts";
import { csqcNet } from "./net.ts";
import { DELTA_NOTRAILS, DELTA_TAKEN } from "../client_state.ts";

/** `deltalisten`'s `flags` */
export const RSES_NOLERP = 1;
export const RSES_NOROTATE = 2;
export const RSES_NOTRAILS = 4;
export const RSES_NOLIGHTS = 8;

/** The `drawmask` of a mirror: the engine's entities (FTEQW's `MASK_DELTA`) */
export const MASK_DELTA = 1;

/** `getentity`'s fields, FTEQW's `GE_*` */
export const GE_MAXENTS = -1;
export const GE_ACTIVE = 0;
export const GE_ORIGIN = 1;
export const GE_FORWARD = 2;
export const GE_RIGHT = 3;
export const GE_UP = 4;
export const GE_SCALE = 5;
export const GE_ORIGINANDVECTORS = 6;
export const GE_ALPHA = 7;
export const GE_COLORMOD = 8;
export const GE_PANTSCOLOR = 9;
export const GE_SHIRTCOLOR = 10;
export const GE_SKIN = 11;
export const GE_MINS = 12;
export const GE_MAXS = 13;
export const GE_ABSMIN = 14;
export const GE_ABSMAX = 15;
export const GE_MODELINDEX = 200;
export const GE_EFFECTS = 202;
export const GE_FRAME = 203;
export const GE_ANGLES = 204;
export const GE_TAGENTITY = 215;
export const GE_TAGINDEX = 216;
export const GE_TRAILEFFECTNUM = 218;

interface Listener {
  func: number;
  flags: number;
}

// the listeners: a model's name, and "*" for every model
const byName = new Map<string, Listener>();
let everyModel: Listener | null = null;
let allowed = false;

// The mirror edict (its index) of each engine entity, 0 for none, and the
// entity each edict mirrors: an edict the program freed and the table reused
// is not taken for the old entity's
let mirrorOf = new Int32Array(0);
let ownerOf = new Int32Array(0);
// the frame each entity was last offered in, and its model then
let seenIn = new Int32Array(0);
let modelOf: (Model | null)[] = [];
let indexOf = new Int32Array(0);
let mirrors = 0;
let frameStamp = 0;
/** The tables grow by this many entries */
const CHUNK = 64;

/** Forgets the listeners and the mirrors, at the program's load and unload */
export function csqcDeltaClear(): void {
  byName.clear();
  everyModel = null;
  allowed = false;
  mirrorOf = new Int32Array(0);
  ownerOf = new Int32Array(0);
  seenIn = new Int32Array(0);
  modelOf = [];
  indexOf = new Int32Array(0);
  mirrors = 0;
  frameStamp = 0;
}

/** At the program's load: only a full program may listen or read */
export function csqcDeltaLoad(full: boolean): void {
  csqcDeltaClear();
  allowed = full;
}

/** Whether a listener is registered, so the frame's hooks have work */
export function csqcDeltaActive(): boolean {
  return byName.size !== 0 || everyModel !== null || mirrors !== 0;
}

function grow(entnum: number): void {
  if (entnum >= MAX_EDICTS) return;
  if (entnum < mirrorOf.length) return;
  const size = Math.min(MAX_EDICTS, entnum + CHUNK);
  const a = new Int32Array(size);
  a.set(mirrorOf);
  mirrorOf = a;
  const s = new Int32Array(size);
  s.set(seenIn);
  seenIn = s;
  const i = new Int32Array(size);
  i.set(indexOf);
  indexOf = i;
  while (modelOf.length < size) modelOf.push(null);
}

function growOwners(index: number): void {
  if (index < ownerOf.length) return;
  const o = new Int32Array(index + CHUNK).fill(-1);
  o.set(ownerOf);
  ownerOf = o;
}

/** The mirror's edict index of entnum, or 0 (it has none or the program freed it) */
function mirrorIndex(entnum: number): number {
  if (entnum >= mirrorOf.length) return 0;
  const index = mirrorOf[entnum];
  if (index <= 0) return 0;
  if (prEdictNum(index).free === false && ownerOf[index] === entnum) {
    return index;
  }
  mirrorOf[entnum] = 0; // the program freed it
  mirrors--;
  return 0;
}

/**
 * The server's index of model: the one precached under it, cached for the
 * entity until its model changes
 */
function modelIndexOf(entnum: number, model: Model): number {
  if (entnum < modelOf.length && modelOf[entnum] === model) {
    return indexOf[entnum];
  }
  let found = 0;
  for (let i = 1; i < MAX_MODELS; i++) {
    if (cl.modelPrecache[i] === model) {
      found = i;
      break;
    }
  }
  if (entnum < modelOf.length) {
    modelOf[entnum] = model;
    indexOf[entnum] = found;
  }
  return found;
}

/**
 * CSQC_Ent_Remove for the mirror of entnum, or a free when the program has
 * none
 * @see FTEQW engine/client/pr_csqc.c CSQC_EntRemove
 */
function removeMirror(entnum: number): void {
  const index = mirrorIndex(entnum);
  if (index === 0) return;
  mirrorOf[entnum] = 0;
  mirrors--;
  const g = prGlobalStruct();
  const self = g.self;
  g.self = index;
  if (csqcNet.entRemove !== 0) {
    csqcNet.execute(csqcNet.entRemove);
  } else {
    edFree(prEdictNum(index));
  }
  g.self = self;
}

/**
 * The start of a frame's entities: every mirror not offered before the end
 * is gone
 * @see FTEQW engine/client/pr_csqc.c CSQC_DeltaStart
 */
export function csqcDeltaStart(): void {
  frameStamp = (frameStamp + 1) | 0;
}

/**
 * Whether the program draws the engine's entity entnum, with its state
 * (lerped, as the relink made it) in ent: runs the listener of its model
 * on the mirror. 0 when it does not, else DELTA_TAKEN, with DELTA_NOTRAILS
 * when the listener's flags have RSES_NOTRAILS.
 * @see FTEQW engine/client/pr_csqc.c CSQC_DeltaUpdate
 */
export function csqcDeltaUpdate(ent: Entity, entnum: number): number {
  const model = ent.model;
  const listener = model === null ? null : byName.get(model.name) ?? everyModel;
  if (listener === null || listener === undefined) {
    if (mirrors !== 0) removeMirror(entnum);
    return 0;
  }
  if (entnum >= MAX_EDICTS) return 0;
  grow(entnum);
  const ext = qcvm.extfields;

  let index = mirrorIndex(entnum);
  const isnew = index === 0;
  if (isnew) {
    index = edAlloc().index;
    mirrorOf[entnum] = index;
    growOwners(index);
    ownerOf[index] = entnum;
    mirrors++;
  }
  const ed = prEdictNum(index);
  const noLerp = (listener.flags & RSES_NOLERP) !== 0;
  const noRotate = (listener.flags & RSES_NOROTATE) !== 0;
  vectorCopy(noLerp ? ent.msgOrigins[0] : ent.origin, ed.v.origin);
  if (noRotate && model !== null && (model.flags & 0x0008) !== 0) {
    // EF_ROTATE: the angles the server sent, not the spin the relink made
    vectorCopy(ent.msgAngles[0], ed.v.angles);
  } else {
    vectorCopy(noLerp ? ent.msgAngles[0] : ent.angles, ed.v.angles);
  }
  ed.v.modelindex = modelIndexOf(entnum, model!);
  ed.v.frame = ent.frame;
  ed.v.skin = ent.skinnum;
  ed.v.effects = ent.effects;
  ed.v.colormap = ent.colormap;
  if (ext.entnum >= 0) ed._floatView[ext.entnum] = entnum;
  if (ext.drawmask >= 0) ed._floatView[ext.drawmask] = MASK_DELTA;
  if (ext.alpha >= 0) {
    ed._floatView[ext.alpha] = ent.alpha === 0 ? 0 : entAlphaDecode(ent.alpha);
  }
  if (ext.scale >= 0) ed._floatView[ext.scale] = ent.scale / ENTSCALE_DEFAULT;
  if (ext.colormod >= 0) {
    for (let k = 0; k < 3; k++) {
      ed._floatView[ext.colormod + k] = colormodChannel(ent.colormod, k);
    }
  }
  seenIn[entnum] = frameStamp;

  const g = prGlobalStruct();
  const self = g.self;
  g.self = index;
  prSetGlobalFloat(OFS_PARM0, isnew ? 1 : 0);
  csqcNet.execute(listener.func);
  g.self = self;
  if (prGlobalFloat(OFS_RETURN) === 0) return 0;
  return (listener.flags & RSES_NOTRAILS) !== 0 ?
    DELTA_TAKEN | DELTA_NOTRAILS :
    DELTA_TAKEN;
}

/**
 * The end of a frame's entities: the mirrors of entities that left it
 * @see FTEQW engine/client/pr_csqc.c CSQC_DeltaEnd
 */
export function csqcDeltaEnd(): void {
  for (let n = 1; mirrors !== 0 && n < mirrorOf.length; n++) {
    if (mirrorOf[n] > 0 && seenIn[n] !== frameStamp) removeMirror(n);
  }
}

/**
 * deltalisten #371 (modelname, function, flags): the program draws the
 * engine's entities of the model, or of every model with "*"
 * @see FTEQW engine/client/pr_csqc.c PF_DeltaListen
 */
function pfDeltalisten(): void {
  const name = prGlobalString(OFS_PARM0);
  const fnum = prGlobalInt(OFS_PARM1);
  const flags = prGlobalFloat(OFS_PARM2) | 0;
  if (allowed === false) {
    conPrintf("deltalisten: game access is blocked\n");
    return;
  }
  if (fnum <= 0 || fnum >= qcvm.prFunctions.length) {
    conPrintf("deltalisten: Bad function index\n");
    return;
  }
  const listener = { func: fnum, flags };
  if (name === "*") {
    // every model, even those not precached yet: any one before is replaced
    byName.clear();
    everyModel = listener;
  } else {
    byName.set(name, listener);
  }
}

// getentity

const scratchAngles = new Float32Array(3);
const scratchFwd = new Float32Array(3);
const scratchRight = new Float32Array(3);
const scratchUp = new Float32Array(3);

function returnVector(x: number, y: number, z: number): void {
  const f = qcvm.prGlobalsFloat;
  f[OFS_RETURN] = x;
  f[OFS_RETURN + 1] = y;
  f[OFS_RETURN + 2] = z;
}

/** The angles an entity's vectors are made from: an alias model's pitch is inverted */
function vectorAngles(ent: Entity): Float32Array {
  vectorCopy(ent.angles, scratchAngles);
  if (ent.model !== null && ent.model.type === mod_alias) {
    scratchAngles[0] = -scratchAngles[0];
  }
  return scratchAngles;
}

/** The colour of the scoreboard's colour nibble `shift` for the entity's player */
function playerColour(ent: Entity, shirt: boolean): void {
  const slot = ent.colormap - 1;
  if (slot < 0 || slot >= cl.scores.length) {
    returnVector(0, 0, 0);
    return;
  }
  const colors = cl.scores[slot].colors;
  const palette = shirt ? (colors & 0xf0) + 8 : ((colors & 0x0f) << 4) + 8;
  const rgb = d8to24table[palette];
  returnVector(
    (rgb & 255) / 255,
    ((rgb >> 8) & 255) / 255,
    ((rgb >> 16) & 255) / 255,
  );
}

/**
 * getentity #504 (entnum, field): one engine entity's lerped state, by `GE_*`
 * number; zero when the program is not a full one or the entity has no model
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_getrenderentity
 */
function pfGetentity(): void {
  const entnum = prGlobalFloat(OFS_PARM0);
  const field = prGlobalFloat(OFS_PARM1) | 0;
  returnVector(0, 0, 0);
  if (allowed === false) {
    conPrintf("getentity: not permitted\n");
    return;
  }
  if (field === GE_MAXENTS) {
    prSetGlobalFloat(OFS_RETURN, cl.numEntities);
    return;
  }
  if (!(entnum >= 0 && entnum < cl.numEntities)) return;
  const ent = clEntities[entnum | 0];
  if (ent === undefined || ent.model === null) return;

  switch (field) {
    case GE_ACTIVE:
      prSetGlobalFloat(OFS_RETURN, 1);
      break;
    case GE_ORIGIN:
      returnVector(ent.origin[0], ent.origin[1], ent.origin[2]);
      break;
    case GE_ORIGINANDVECTORS: {
      returnVector(ent.origin[0], ent.origin[1], ent.origin[2]);
      const g = prGlobalStruct();
      angleVectors(vectorAngles(ent), g.v_forward, g.v_right, g.v_up);
      break;
    }
    case GE_FORWARD:
      angleVectors(vectorAngles(ent), scratchFwd, scratchRight, scratchUp);
      returnVector(scratchFwd[0], scratchFwd[1], scratchFwd[2]);
      break;
    case GE_RIGHT:
      angleVectors(vectorAngles(ent), scratchFwd, scratchRight, scratchUp);
      returnVector(scratchRight[0], scratchRight[1], scratchRight[2]);
      break;
    case GE_UP:
      angleVectors(vectorAngles(ent), scratchFwd, scratchRight, scratchUp);
      returnVector(scratchUp[0], scratchUp[1], scratchUp[2]);
      break;
    case GE_SCALE:
      prSetGlobalFloat(OFS_RETURN, ent.scale / ENTSCALE_DEFAULT);
      break;
    case GE_ALPHA:
      prSetGlobalFloat(OFS_RETURN, entAlphaDecode(ent.alpha));
      break;
    case GE_COLORMOD:
      returnVector(
        colormodChannel(ent.colormod, 0),
        colormodChannel(ent.colormod, 1),
        colormodChannel(ent.colormod, 2),
      );
      break;
    case GE_PANTSCOLOR:
      playerColour(ent, false);
      break;
    case GE_SHIRTCOLOR:
      playerColour(ent, true);
      break;
    case GE_SKIN:
      prSetGlobalFloat(OFS_RETURN, ent.skinnum);
      break;
    // the model's box, scaled, which is what FTE and DarkPlaces guess it as
    case GE_MINS:
    case GE_MAXS:
    case GE_ABSMIN:
    case GE_ABSMAX: {
      const box = field === GE_MINS || field === GE_ABSMIN ?
        ent.model.mins :
        ent.model.maxs;
      const scale = ent.scale / ENTSCALE_DEFAULT;
      const base = field >= GE_ABSMIN ? ent.origin : null;
      returnVector(
        box[0] * scale + (base !== null ? base[0] : 0),
        box[1] * scale + (base !== null ? base[1] : 0),
        box[2] * scale + (base !== null ? base[2] : 0),
      );
      break;
    }
    case GE_MODELINDEX:
      grow(entnum | 0);
      prSetGlobalFloat(OFS_RETURN, modelIndexOf(entnum | 0, ent.model));
      break;
    case GE_EFFECTS:
      prSetGlobalFloat(OFS_RETURN, ent.effects);
      break;
    case GE_FRAME:
      prSetGlobalFloat(OFS_RETURN, ent.frame);
      break;
    case GE_ANGLES:
      returnVector(ent.angles[0], ent.angles[1], ent.angles[2]);
      break;
    default:
      // QSS prints "not implemented" for the rest; they read as zero
      break;
  }
}

/** The client's rows for the engine's entities */
export const csqcDeltaRows: [string, Builtin, number][] = [
  ["deltalisten", pfDeltalisten, 371],
  ["getentity", pfGetentity, 504],
  // DarkPlaces' name for the same number
  ["getentityvec", pfGetentity, 504],
];

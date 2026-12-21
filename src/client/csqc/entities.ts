/**
 * CSQC's edicts: the client program's world and models, id's entity builtins
 * run on its own edicts, the scene entities (`addentity`, `addentities`),
 * attachments, and the reflection of entity fields. A client edict is an
 * `Edict` of the client VM's table (edict_mem.ts); the renderer draws the
 * stable `Entity` each one has.
 *
 * Every builtin runs with the client's VM active (`prSwitchQCVM`).
 * Deviation: QSS runs the server's builtins on `cl.qcvm`; these are copies
 * that read the client's edict table and `csqcWorld`, so the server's hot
 * path is untouched.
 *
 * Origin: Quakespasm-Spiked Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c; Quakespasm-Spiked Quake/cl_main.c; Quakespasm-Spiked Quake/world.c; Icaro
 *
 * @module
 */
import { conDPrintf, conWarning } from "../../console/print.ts";
import {
  EFLAGS_EXTERIORMODEL,
  EFLAGS_VIEWMODEL,
  ENTALPHA_DEFAULT,
  entAlphaEncode,
  ENTSCALE_DEFAULT,
  entScaleEncode,
  LERP_EXPLICIT,
  LERP_RESETANIM,
  LERP_RESETMOVE,
  MAX_MODELS,
} from "../../sim/limits.ts";
import { Entity } from "../../sim/entity_types.ts";
import {
  angleVectors,
  vec3Origin,
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorLength,
  vectorScale,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import { sv_gravity, sv_maxvelocity } from "../../sim/phys_cvars.ts";
import { svCheckVelocity } from "../../sim/check_velocity.ts";
import {
  svClearWorld,
  svLinkEdict,
  svMoveInto,
  svPointContents,
} from "../../sim/world.ts";
import { svTouchLinks } from "../../sim/world_link.ts";
import { modForName, modPointInLeaf } from "../../sim/model/load.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import { SkelFrameState } from "../../sim/model/skeleton.ts";
import { mod_brush, type Model } from "../../sim/model/types.ts";
import {
  DEF_SAVEGLOBAL,
  ev_float,
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_PARM5,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { edAlloc, edFindField, edFindGlobal, edFree } from "../../vm/edict.ts";
import { edParseEpair } from "../../vm/edict_text.ts";
import { edFindFlags, edFindFloat, edFindString } from "../../vm/edict_find.ts";
import { prExecuteProgram, prRunError } from "../../vm/exec.ts";
import { prUglyValueString } from "../../vm/value_print.ts";
import * as pfMath from "../../vm/builtins/math.ts";
import {
  type Builtin,
  clQcvm,
  prGlobalFloat,
  prGlobalInt,
  prGlobalStruct,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../../vm/progs.ts";
import {
  type Edict,
  prEdictNum,
  prEdicts,
  prEdictTable,
  prEdictToProg,
  prGlobalEdict,
  prProgToEdict,
  prReturnEdict,
} from "../../vm/edict_mem.ts";
import {
  prAppendString,
  prGlobalString,
  prSetTempString,
} from "../../vm/progs_strings.ts";
import { MOVE_NORMAL, Trace } from "../../sim/trace.ts";
import {
  AREA_NODES,
  AreaNode,
  World,
  type WorldSource,
} from "../../sim/world_state.ts";
import { cl } from "../session.ts";
import { csqcSkelClear, csqcSkelEntityPose } from "./skeleton_object.ts";
import { csqcSkinClear, csqcSkinOf } from "./skin.ts";
import { csqcViewAdd } from "./view.ts";
import { csqcClipToNetwork } from "./network_clip.ts";

/**
 * `renderflags` of `addentity`.
 * @see Quakespasm-Spiked Quake/pr_ext.c RF_VIEWMODEL
 */
export const RF_VIEWMODEL = 1;
export const RF_EXTERNALMODEL = 2;
export const RF_DEPTHHACK = 4;
export const RF_ADDITIVE = 8;
export const RF_USEAXIS = 16;
export const RF_NOSHADOW = 32;
export const RF_WEIRDFRAMETIMES = 64;

// models -- Quakespasm-Spiked pr_cmds.c CL_Precache_Model

// The program's own models: model_name_csqc and model_precache_csqc, index 1
// first. A program's modelindex for one is the index negated.
const csqcModelNames: string[] = [""];
const csqcModels: (Model | null)[] = [null];
// the string a model's name has in the program's table, by modelindex
const csqcNameStrings = new Map<number, number>();

/**
 * The model a program's `modelindex` names: a server model for a positive
 * index and the program's own for a negative.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PR_CSQC_GetModel
 */
export function csqcModel(index: number): Model | null {
  if (index < 0) {
    return -index < csqcModels.length ? csqcModels[-index] : null;
  }
  return index < MAX_MODELS ? cl.modelPrecache[index] ?? null : null;
}

// the name of the model an index names
function csqcModelName(index: number): string {
  if (index < 0) {
    return -index < csqcModelNames.length ? csqcModelNames[-index] : "";
  }
  const model = index < MAX_MODELS ? cl.modelPrecache[index] : null;
  return model !== null && model !== undefined ? model.name : "";
}

/**
 * Loads the model name if the server and the program have not, and returns
 * its index: the server's if it has it, else the program's, negated.
 * Deviation: a model that is not found is null, not QSS's invalid model, and
 * keeps its slot, as there.
 * @see Quakespasm-Spiked Quake/pr_cmds.c CL_Precache_Model
 */
export function csqcPrecacheModel(name: string): number {
  if (name.length === 0) return 0;
  for (let i = 1; i < MAX_MODELS; i++) {
    const model = cl.modelPrecache[i];
    if (model === null || model === undefined) {
      continue;
    }
    if (model.name === name) return i;
  }
  for (let i = 1; i < csqcModelNames.length; i++) {
    if (csqcModelNames[i] === name) return -i;
  }
  if (csqcModelNames.length >= MAX_MODELS) {
    prRunError("CL_Precache_Model: implementme");
  }
  const i = csqcModelNames.length;
  csqcModelNames.push(name);
  csqcModels.push(modForName(name, false));
  return -i;
}

// the string of the name of a model, for `.model`
function csqcModelString(index: number): number {
  let s = csqcNameStrings.get(index);
  if (s === undefined) {
    s = prAppendString(csqcModelName(index));
    csqcNameStrings.set(index, s);
  }
  return s;
}

// the world -- Quakespasm-Spiked world.c, on cl.qcvm

/** What the client's world reads of the client program */
const csqcWorldSource: WorldSource = {
  get worldmodel() {
    return cl.worldmodel;
  },
  get edicts() {
    return clQcvm.edictTable.edicts;
  },
  get numEdicts() {
    return clQcvm.edictTable.numEdicts;
  },
  model: csqcModel,
  get time() {
    return cl.time;
  },
};

/** The areanodes of the program's edicts: the server's are `sv.world` */
export const csqcWorld = new World(csqcWorldSource);

// the Entity of each edict, so the renderer's state on it lasts
const csqcEntities: (Entity | undefined)[] = [];

/**
 * Forgets the program's models and entities, at its load and unload.
 * Called with the client's VM active, after its edicts are made, for a load.
 */
export function csqcEntsClear(): void {
  csqcModelNames.length = 1;
  csqcModels.length = 1;
  csqcNameStrings.clear();
  csqcEntities.length = 0;
  csqcSkelClear();
  csqcSkinClear();
  // the builtins' trace would keep an unloaded program's edict, and with it
  // the program's whole field block; each builtin writes it before reading
  scratchTrace.ent = null;
  traceNetworkEntityOfs = -1;
  // nor may the areanodes keep its edicts linked once it unloads: a later
  // load that is refused, or none, never reaches csqcEntsInit's
  // svClearWorld, which also needs a world model
  for (let i = 0; i < AREA_NODES; i++) {
    csqcWorld.areanodes[i] = new AreaNode();
  }
  csqcWorld.numAreanodes = 0;
}

/** The world's areanodes, once the program's world edict is set */
export function csqcEntsInit(): void {
  csqcEntsClear();
  svClearWorld(csqcWorld);
  const def = edFindGlobal("trace_networkentity");
  traceNetworkEntityOfs =
    def !== null && (def.type & ~DEF_SAVEGLOBAL) === ev_float ? def.ofs : -1;
}

// scratch for the builtins (Golden Rule #4)
const scratchTrace = new Trace();
// DarkPlaces' and FTEQW's trace_networkentity, if the program has it, -1 if
// not, and the server's entity that ended the last trace (0 for none)
let traceNetworkEntityOfs = -1;
let traceNetworkEntity = 0;
const scratchMove = new Float32Array(3);
const scratchEnd = new Float32Array(3);
const scratchOrigin = new Float32Array(3);
const scratchVelocity = new Float32Array(3);
const scratchDelta = new Float32Array(3);

function csqcWorldEdict(): Edict {
  return prEdicts()[0];
}

// the entity a builtin's parameter names, for the program's own table
function csqcEdictParm(ofs: number): Edict {
  return prGlobalEdict(ofs);
}

// builtins -- pr_cmds.c, on the program's edicts

/**
 * makevectors #1
 * @see WinQuake/pr_cmds.c PF_makevectors
 */
function pfMakevectors(): void {
  const g = prGlobalStruct();
  angleVectors(prGlobalVector(OFS_PARM0), g.v_forward, g.v_right, g.v_up);
}

/**
 * setorigin #2
 * @see WinQuake/pr_cmds.c PF_setorigin
 */
function pfSetorigin(): void {
  const e = csqcEdictParm(OFS_PARM0);
  vectorCopy(prGlobalVector(OFS_PARM1), e.v.origin);
  svLinkEdict(csqcWorld, e, false);
}

// the entity's box, linked
function csqcSetBounds(e: Edict, mins: Float32Array, maxs: Float32Array): void {
  for (let i = 0; i < 3; i++) {
    if (mins[i] > maxs[i]) prRunError("backwards mins/maxs");
  }
  vectorCopy(mins, e.v.mins);
  vectorCopy(maxs, e.v.maxs);
  vectorSubtract(maxs, mins, e.v.size);
  svLinkEdict(csqcWorld, e, false);
}

/**
 * setsize #4
 * @see WinQuake/pr_cmds.c PF_setsize
 */
function pfSetsize(): void {
  csqcSetBounds(
    csqcEdictParm(OFS_PARM0),
    prGlobalVector(OFS_PARM1),
    prGlobalVector(OFS_PARM2),
  );
}

// model, modelindex and the box of a model, for setmodel and setmodelindex
function csqcSetModelIndex(e: Edict, index: number, nameOfs: number): void {
  const mod = csqcModel(index);
  e.v.model = mod !== null ? nameOfs : 0;
  e.v.modelindex = index;
  // as sv_gameplayfix_setmodelrealbox 0: a brush model's clip box, and an
  // alias model's its real bounds (the server's PF_setmodel)
  if (mod !== null) {
    const mins = mod.type === mod_brush ? mod.clipmins : mod.mins;
    const maxs = mod.type === mod_brush ? mod.clipmaxs : mod.maxs;
    vectorCopy(mins, e.v.mins);
    vectorCopy(maxs, e.v.maxs);
    vectorSubtract(maxs, mins, e.v.size);
  } else {
    vectorCopy(vec3Origin, e.v.mins);
    vectorCopy(vec3Origin, e.v.maxs);
    vectorCopy(vec3Origin, e.v.size);
  }
  svLinkEdict(csqcWorld, e, false);
}

/**
 * setmodel #3: a model not yet loaded is, as in QSS, loaded and takes the
 * program's next slot.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_setmodel
 */
function pfSetmodel(): void {
  const e = csqcEdictParm(OFS_PARM0);
  const index = csqcPrecacheModel(prGlobalString(OFS_PARM1));
  csqcSetModelIndex(e, index, prGlobalInt(OFS_PARM1));
  // setmodel on the world swaps the map (QSS); the server's is the map here
}

/**
 * setmodelindex #333
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_setmodelindex
 */
function pfSetmodelindex(): void {
  const e = csqcEdictParm(OFS_PARM0);
  const index = prGlobalFloat(OFS_PARM1) | 0;
  csqcSetModelIndex(e, index, csqcModelString(index));
}

/**
 * modelnameforindex #334
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_modelnameforidx
 */
function pfModelnameforindex(): void {
  const index = prGlobalFloat(OFS_PARM0) | 0;
  prSetGlobalInt(
    OFS_RETURN,
    csqcModel(index) !== null ? prSetTempString(csqcModelName(index)) : 0,
  );
}

/**
 * precache_model #20 and precache_model2 #75: returns the name, as QSS.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PF_cl_precache_model
 */
function pfPrecacheModel(): void {
  const name = prGlobalString(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
  if (name.length === 0 || name.charCodeAt(0) <= 32) {
    prRunError("Bad string");
  }
  csqcPrecacheModel(name);
}

/**
 * getmodelindex #200 (FTE): precache_model, but returns the index.
 * @see FTEQW engine/client/pr_csqc.c PF_cs_getmodelindex
 */
function pfGetmodelindex(): void {
  const name = prGlobalString(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, csqcPrecacheModel(name));
}

/**
 * spawn #14
 * @see WinQuake/pr_cmds.c PF_Spawn
 */
function pfSpawn(): void {
  prReturnEdict(edAlloc());
}

/**
 * remove #15. Not in QSS, which frees the world too: as the server's
 * remove, the world is kept.
 * @see WinQuake/pr_cmds.c PF_Remove
 */
function pfRemove(): void {
  const ed = csqcEdictParm(OFS_PARM0);
  if (ed.index === 0) {
    conDPrintf("remove: cannot free the world entity\n");
    return;
  }
  edFree(ed);
}

/**
 * wasfreed #353
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_WasFreed
 */
function pfWasfreed(): void {
  prSetGlobalFloat(OFS_RETURN, csqcEdictParm(OFS_PARM0).free ? 1 : 0);
}

/**
 * copyentity #400 (src, [dst]): all of src's fields, then linked.
 * Deviation: QSS's byte count looks short; every field is copied here.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_copyentity
 */
function pfCopyentity(): void {
  const src = csqcEdictParm(OFS_PARM0);
  const dst = qcvm.prArgc < 2 ? edAlloc() : csqcEdictParm(OFS_PARM1);
  if (src.free || dst.free) {
    conWarning("PF_copyentity: entity is free\n");
  }
  dst._intView.set(src._intView.subarray(0, dst._intView.length));
  dst.alpha = src.alpha;
  dst.sendinterval = src.sendinterval;
  svLinkEdict(csqcWorld, dst, false);
  prReturnEdict(dst);
}

/**
 * edict_num #459 (entitybyindex)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_edict_for_num
 */
function pfEdictNum(): void {
  prReturnEdict(prEdictNum(prGlobalFloat(OFS_PARM0) | 0));
}

/**
 * num_for_edict #512
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_num_for_edict
 */
function pfNumForEdict(): void {
  prSetGlobalFloat(OFS_RETURN, csqcEdictParm(OFS_PARM0).index);
}

/**
 * etof (by name): an entity's number as a float
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_etof
 */
function pfEtof(): void {
  prSetGlobalFloat(OFS_RETURN, prGlobalInt(OFS_PARM0));
}

/**
 * ftoe (by name): the entity of a number
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_ftoe
 */
function pfFtoe(): void {
  prReturnEdict(prEdictNum(prGlobalFloat(OFS_PARM0) | 0));
}

// finding

/**
 * nextent #47
 * @see WinQuake/pr_cmds.c PF_nextent
 */
function pfNextent(): void {
  const table = prEdictTable();
  let i = prGlobalInt(OFS_PARM0);
  for (;;) {
    i++;
    if (i >= table.numEdicts) {
      prReturnEdict(csqcWorldEdict());
      return;
    }
    const ent = prEdictNum(i);
    if (!ent.free) {
      prReturnEdict(ent);
      return;
    }
  }
}

// the edict a search found, or the world for -1
function csqcReturnFound(e: number): void {
  prReturnEdict(prEdicts()[e >= 0 ? e : 0]);
}

/**
 * find #18 (start, .string field, string match)
 * @see WinQuake/pr_cmds.c PF_Find
 */
function pfFind(): void {
  csqcReturnFound(
    edFindString(
      prGlobalInt(OFS_PARM0) + 1,
      prGlobalInt(OFS_PARM1),
      prGlobalInt(OFS_PARM2),
    ),
  );
}

/**
 * findfloat #98 (start, .float field, float match)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindFloat
 */
function pfFindfloat(): void {
  csqcReturnFound(
    edFindFloat(
      prGlobalInt(OFS_PARM0) + 1,
      prGlobalInt(OFS_PARM1),
      prGlobalFloat(OFS_PARM2),
    ),
  );
}

/**
 * findflags #449 (start, .float field, float mask)
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindFlags
 */
function pfFindflags(): void {
  csqcReturnFound(
    edFindFlags(
      prGlobalInt(OFS_PARM0) + 1,
      prGlobalInt(OFS_PARM1),
      prGlobalFloat(OFS_PARM2) | 0,
    ),
  );
}

/**
 * The chain of the edicts a search (edict_find.ts) finds, linked through
 * `chainField`, which is a third argument or `.chain`. The last found is the
 * head, as in id.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindChain
 */
function csqcFindChain(
  next: (from: number, field: number, match: number) => number,
  match: number,
): void {
  const field = prGlobalInt(OFS_PARM0);
  const chainField = qcvm.prArgc > 2 ? prGlobalInt(OFS_PARM2) : -1;
  let chain = csqcWorldEdict();
  for (let e = next(1, field, match); e >= 0; e = next(e + 1, field, match)) {
    const ed = prEdictNum(e);
    if (chainField >= 0) ed._intView[chainField] = prEdictToProg(chain);
    else ed.v.chain = prEdictToProg(chain);
    chain = ed;
  }
  prReturnEdict(chain);
}

/**
 * findchain #402 (.string field, string match, [.entity chain])
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindChain
 */
function pfFindchain(): void {
  csqcFindChain(edFindString, prGlobalInt(OFS_PARM1));
}

/**
 * findchainfloat #403
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindChainFloat
 */
function pfFindchainfloat(): void {
  csqcFindChain(edFindFloat, prGlobalFloat(OFS_PARM1));
}

/**
 * findchainflags #450
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_FindChainFlags
 */
function pfFindchainflags(): void {
  csqcFindChain(edFindFlags, prGlobalFloat(OFS_PARM1) | 0);
}

/**
 * findradius #22: the edicts with a solid within the radius of the origin,
 * from the middle of their boxes, chained through `.chain`.
 * @see WinQuake/pr_cmds.c PF_findradius
 */
function pfFindradius(): void {
  const org = prGlobalVector(OFS_PARM0);
  const rad = prGlobalFloat(OFS_PARM1);
  let chain = csqcWorldEdict();
  const n = prEdictTable().numEdicts;
  for (let i = 1; i < n; i++) {
    const ent = prEdictNum(i);
    if (ent.free || ent.v.solid === 0) continue;
    for (let j = 0; j < 3; j++) {
      scratchDelta[j] = org[j] -
        (ent.v.origin[j] + (ent.v.mins[j] + ent.v.maxs[j]) * 0.5);
    }
    if (vectorLength(scratchDelta) > rad) continue;
    ent.v.chain = prEdictToProg(chain);
    chain = ent;
  }
  prReturnEdict(chain);
}

/**
 * findbox #566 (vector mins, vector maxs, [.entity chain]): the edicts with a
 * solid whose box touches the box, chained through `.chain` or the field of a
 * third argument (DarkPlaces' `findbox_tofield`).
 * @see DarkPlaces clvm_cmds.c VM_CL_findbox
 */
function pfFindbox(): void {
  const mins = prGlobalVector(OFS_PARM0);
  const maxs = prGlobalVector(OFS_PARM1);
  const chainField = qcvm.prArgc > 2 ? prGlobalInt(OFS_PARM2) : -1;
  let chain = csqcWorldEdict();
  const n = prEdictTable().numEdicts;
  for (let i = 1; i < n; i++) {
    const ent = prEdictNum(i);
    if (ent.free || ent.v.solid === 0) continue;
    const a = ent.v.absmin;
    const b = ent.v.absmax;
    if (
      a[0] > maxs[0] || a[1] > maxs[1] || a[2] > maxs[2] ||
      b[0] < mins[0] || b[1] < mins[1] || b[2] < mins[2]
    ) continue;
    if (chainField >= 0) ent._intView[chainField] = prEdictToProg(chain);
    else ent.v.chain = prEdictToProg(chain);
    chain = ent;
  }
  prReturnEdict(chain);
}

// the world

/**
 * pointcontents #41
 * @see WinQuake/pr_cmds.c PF_pointcontents
 */
function pfPointcontents(): void {
  prSetGlobalFloat(
    OFS_RETURN,
    svPointContents(csqcWorld, prGlobalVector(OFS_PARM0)),
  );
}

// the trace_ globals of a trace
function csqcSetTraceGlobals(trace: Trace): void {
  const g = prGlobalStruct();
  g.trace_allsolid = trace.allsolid ? 1 : 0;
  g.trace_startsolid = trace.startsolid ? 1 : 0;
  g.trace_fraction = trace.fraction;
  vectorCopy(trace.endpos, g.trace_endpos);
  vectorCopy(trace.plane.normal, g.trace_plane_normal);
  g.trace_plane_dist = trace.plane.dist;
  g.trace_ent = prEdictToProg(
    trace.ent !== null ? trace.ent : csqcWorldEdict(),
  );
  g.trace_inopen = trace.inopen ? 1 : 0;
  g.trace_inwater = trace.inwater ? 1 : 0;
  if (traceNetworkEntityOfs >= 0) {
    prSetGlobalFloat(traceNetworkEntityOfs, traceNetworkEntity);
  }
}

/**
 * The move through the program's world and then what the server sent
 * (network_clip.ts), into scratchTrace, as Quakespasm-Spiked's SV_Move on
 * the client's VM
 * @see Quakespasm-Spiked Quake/world.c SV_Move
 */
function csqcMove(
  start: Vec3Read,
  mins: Vec3Read,
  maxs: Vec3Read,
  end: Vec3Read,
  type: number,
  passedict: Edict,
): Trace {
  svMoveInto(csqcWorld, start, mins, maxs, end, type, passedict, scratchTrace);
  traceNetworkEntity = csqcClipToNetwork(
    start,
    mins,
    maxs,
    end,
    type,
    csqcWorldEdict(),
    scratchTrace,
  );
  return scratchTrace;
}

// NaN in a trace's end points is zeroed in the program's own vectors, as in
// the server's traceline (and QSS's)
function csqcZeroNaN(v: Float32Array): void {
  if (Number.isNaN(v[0]) || Number.isNaN(v[1]) || Number.isNaN(v[2])) {
    v[0] = v[1] = v[2] = 0;
  }
}

/**
 * traceline #16 (start, end, nomonsters, ignore): the world, the program's
 * edicts and the solid entities the server sent (csqcMove). One of the
 * server's that ends the trace is `trace_ent` world, as in Quakespasm-Spiked
 * and DarkPlaces, and `trace_networkentity` its number.
 * @see WinQuake/pr_cmds.c PF_traceline
 * @see Quakespasm-Spiked Quake/world.c World_ClipToNetwork
 */
function pfTraceline(): void {
  const v1 = prGlobalVector(OFS_PARM0);
  const v2 = prGlobalVector(OFS_PARM1);
  csqcZeroNaN(v1);
  csqcZeroNaN(v2);
  csqcSetTraceGlobals(
    csqcMove(
      v1,
      vec3Origin,
      vec3Origin,
      v2,
      prGlobalFloat(OFS_PARM2) | 0,
      prGlobalEdict(OFS_PARM3),
    ),
  );
}

/**
 * tracebox #90 (start, mins, maxs, end, nomonsters, ignore), against what
 * traceline's is
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_tracebox
 */
function pfTracebox(): void {
  const v1 = prGlobalVector(OFS_PARM0);
  const v2 = prGlobalVector(OFS_PARM3);
  csqcZeroNaN(v1);
  csqcZeroNaN(v2);
  csqcSetTraceGlobals(
    csqcMove(
      v1,
      prGlobalVector(OFS_PARM1),
      prGlobalVector(OFS_PARM2),
      v2,
      prGlobalFloat(OFS_PARM4) | 0,
      prGlobalEdict(OFS_PARM5),
    ),
  );
}

/**
 * tracetoss #64: follows the entity's toss path for up to ten seconds, to
 * the first hit that isn't `ignore`.
 * Each step is clipped as traceline is (csqcMove).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_TraceToss
 */
function pfTracetoss(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  if (ent.index === 0) conWarning("tracetoss: can not use world entity\n");
  const ignore = prGlobalEdict(OFS_PARM1);

  const own = qcvm.extfields.gravity >= 0 ?
    ent._floatView[qcvm.extfields.gravity] :
    0;
  const gravity = (own !== 0 ? own : 1) * sv_gravity.value * 0.05;
  vectorCopy(ent.v.origin, scratchOrigin);
  vectorCopy(ent.v.velocity, scratchVelocity);
  svCheckVelocity(ent);

  for (let i = 0; i < 200; i++) {
    scratchVelocity[2] -= gravity;
    vectorScale(scratchVelocity, 0.05, scratchMove);
    vectorAdd(scratchOrigin, scratchMove, scratchEnd);
    csqcMove(
      scratchOrigin,
      ent.v.mins,
      ent.v.maxs,
      scratchEnd,
      MOVE_NORMAL,
      ent,
    );
    vectorCopy(scratchTrace.endpos, scratchOrigin);
    if (
      scratchTrace.fraction < 1 && scratchTrace.ent !== null &&
      scratchTrace.ent !== ignore
    ) break;

    const speed = vectorLength(scratchVelocity);
    if (speed > sv_maxvelocity.value) {
      vectorScale(
        scratchVelocity,
        sv_maxvelocity.value / speed,
        scratchVelocity,
      );
    }
  }
  scratchTrace.fraction = 0;
  csqcSetTraceGlobals(scratchTrace);
}

/**
 * touchtriggers #279 ([ent], [origin]): runs the touch functions of the
 * triggers the entity is in, from `origin` if given.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_touchtriggers
 */
function pfTouchtriggers(): void {
  const e = qcvm.prArgc > 0 ?
    csqcEdictParm(OFS_PARM0) :
    prProgToEdict(prGlobalStruct().self)!;
  if (qcvm.prArgc > 1) vectorCopy(prGlobalVector(OFS_PARM1), e.v.origin);
  svLinkEdict(csqcWorld, e, false);
  svTouchLinks(csqcWorld, e);
}

/**
 * checkpvs #240 (viewpos, viewee): whether the entity is in a leaf the
 * position sees. An entity that is not linked, or has no model, is never.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_checkpvs
 */
function pfCheckpvs(): void {
  const viewee = prGlobalEdict(OFS_PARM1);
  const worldmodel = cl.worldmodel;
  if (worldmodel === null || viewee.numLeafs === 0) {
    prSetGlobalFloat(OFS_RETURN, 0);
    return;
  }
  // as many leaves as an entity holds is "everywhere" (svFindTouchedLeafs)
  if (viewee.numLeafs >= 16) {
    prSetGlobalFloat(OFS_RETURN, 1);
    return;
  }
  const pvs = modLeafPVS(
    modPointInLeaf(prGlobalVector(OFS_PARM0), worldmodel),
    worldmodel,
  );
  for (let i = 0; i < viewee.numLeafs; i++) {
    const leaf = viewee.leafnums[i];
    if ((pvs[leaf >> 3] & (1 << (leaf & 7))) !== 0) {
      prSetGlobalFloat(OFS_RETURN, 1);
      return;
    }
  }
  prSetGlobalFloat(OFS_RETURN, 0);
}

// attachments

/**
 * setattachment #443 (ent, tagent, tagname): the entity follows another's
 * origin and angles (`addentity` applies it). Deviation: QSS keeps the two
 * fields and ignores them; no model here has tags to look up, so a tag name
 * is ignored.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_setattachment
 */
function pfSetattachment(): void {
  const e = csqcEdictParm(OFS_PARM0);
  const parent = csqcEdictParm(OFS_PARM1);
  const name = prGlobalString(OFS_PARM2);
  const ext = qcvm.extfields;
  if (name.length !== 0) {
    conDPrintf("PF_setattachment: tag %s not found\n", name);
  }
  if (ext.tag_entity >= 0) {
    e._intView[ext.tag_entity] = parent.index === 0 ? 0 : prEdictToProg(parent);
  }
  if (ext.tag_index >= 0) e._floatView[ext.tag_index] = 0;
}

const MAX_ATTACH_DEPTH = 10;
const attachForward = new Float32Array(3);
const attachRight = new Float32Array(3);
const attachUp = new Float32Array(3);
const attachAngles = new Float32Array(3);

// the entity's origin and angles in the world, following its tag_entity
// chain: its origin is an offset in the parent's axes, and its angles add
function csqcAttach(
  ed: Edict,
  origin: Float32Array,
  angles: Float32Array,
): void {
  const ext = qcvm.extfields;
  vectorCopy(ed.v.origin, origin);
  vectorCopy(ed.v.angles, angles);
  let cur = ed;
  for (let depth = 0; depth < MAX_ATTACH_DEPTH; depth++) {
    const parentNum = ext.tag_entity >= 0 ? cur._intView[ext.tag_entity] : 0;
    if (parentNum <= 0) return;
    const parent = prProgToEdict(parentNum);
    if (parent === undefined || parent.free || parent === cur) return;
    attachAngles[0] = parent.v.angles[0];
    attachAngles[1] = parent.v.angles[1];
    attachAngles[2] = parent.v.angles[2];
    angleVectors(attachAngles, attachForward, attachRight, attachUp);
    const ox = origin[0];
    const oy = origin[1];
    const oz = origin[2];
    for (let i = 0; i < 3; i++) {
      origin[i] = parent.v.origin[i] + attachForward[i] * ox -
        attachRight[i] * oy + attachUp[i] * oz;
    }
    // not the parent's axes composed with the child's: the angles add
    for (let i = 0; i < 3; i++) angles[i] += parent.v.angles[i];
    cur = parent;
  }
}

// the scene

// the Entity the renderer draws an edict as
function csqcEntityOf(ed: Edict): Entity {
  let e = csqcEntities[ed.index];
  if (e === undefined) {
    e = new Entity();
    csqcEntities[ed.index] = e;
  }
  return e;
}

const _blendFrame = new Int32Array(4);
const _blendTime = new Float32Array(4);
const _blendWeight = new Float32Array(4);

/**
 * A DarkPlaces or FTE program blends up to four frames: `frame` takes what
 * `lerpfrac`, `lerpfrac3` and `lerpfrac4` leave of the weight, and each of
 * `frame2` to `frame4` the weight its own fraction gives. The alias renderer
 * blends two poses, so the two heaviest are blended, in proportion to their
 * weights; with no weight on the third and fourth that is the program's own
 * blend, and nothing here changes it.
 * @see DarkPlaces prvm_cmds.c VM_GenerateFrameGroupBlend
 */
function csqcBlendFrames(ed: Edict, e: Entity): void {
  const ext = qcvm.extfields;
  const f = ed._floatView;
  const frames = _blendFrame;
  const times = _blendTime;
  const weights = _blendWeight;
  frames[0] = e.frame;
  frames[1] = e.frame2;
  frames[2] = ext.frame3 >= 0 ? f[ext.frame3] | 0 : 0;
  frames[3] = ext.frame4 >= 0 ? f[ext.frame4] | 0 : 0;
  times[0] = e.frame1time;
  times[1] = e.frame2time;
  times[2] = ext.frame3time >= 0 ? f[ext.frame3time] : 0;
  times[3] = ext.frame4time >= 0 ? f[ext.frame4time] : 0;
  weights[1] = ext.lerpfrac >= 0 ? f[ext.lerpfrac] : 0;
  weights[2] = ext.lerpfrac3 >= 0 ? f[ext.lerpfrac3] : 0;
  weights[3] = ext.lerpfrac4 >= 0 ? f[ext.lerpfrac4] : 0;
  if (weights[2] <= 0 && weights[3] <= 0) return;
  weights[0] = 1 - weights[1] - weights[2] - weights[3];
  for (let i = 0; i < 4; i++) if (weights[i] < 0) weights[i] = 0;

  let first = 0;
  for (let i = 1; i < 4; i++) if (weights[i] > weights[first]) first = i;
  let second = first === 0 ? 1 : 0;
  for (let i = 0; i < 4; i++) {
    if (i !== first && weights[i] > weights[second]) second = i;
  }
  const total = weights[first] + weights[second];
  if (total <= 0) return;
  e.frame = frames[first];
  e.frame1time = times[first];
  e.frame2 = frames[second];
  e.frame2time = times[second];
  e.lerpfrac = weights[second] / total;
}

const scratchFrameState = new SkelFrameState();

/**
 * An edict's frames, as a program sets them: `frame`, `frame2`, `lerpfrac`
 * and the times of the two, and the bones before `basebone` (from 1) in the
 * `baseframe` fields. With `RF_WEIRDFRAMETIMES` a time is the start time of
 * its frame. Returns the edict's `renderflags`.
 * @see FTEQW engine/client/pr_csqc.c cs_getframestate
 */
export function csqcReadFrameState(ed: Edict, fs: SkelFrameState): number {
  const ext = qcvm.extfields;
  const f = ed._floatView;
  const rf = ext.renderflags >= 0 ? f[ext.renderflags] | 0 : 0;
  const weird = (rf & RF_WEIRDFRAMETIMES) !== 0;
  const time = weird ? prGlobalStruct().time : 0;

  const reg = fs.reg;
  reg.frame1 = ed.v.frame | 0;
  reg.frame2 = ext.frame2 >= 0 ? f[ext.frame2] | 0 : 0;
  const lerpfrac = ext.lerpfrac >= 0 ? f[ext.lerpfrac] : 0;
  reg.lerp = lerpfrac < 0 ? 0 : lerpfrac > 1 ? 1 : lerpfrac;
  reg.time1 = ext.frame1time >= 0 ? f[ext.frame1time] : 0;
  reg.time2 = ext.frame2time >= 0 ? f[ext.frame2time] : 0;
  if (weird) {
    reg.time1 = time - reg.time1;
    reg.time2 = time - reg.time2;
  }

  // the base frame covers the bones before the 1-based `basebone`
  const basebone = ext.basebone >= 0 ? f[ext.basebone] | 0 : 0;
  fs.endbone = basebone > 1 ? basebone - 1 : 0;
  const base = fs.base;
  if (fs.endbone > 0) {
    base.frame1 = ext.baseframe >= 0 ? f[ext.baseframe] | 0 : 0;
    base.frame2 = ext.baseframe2 >= 0 ? f[ext.baseframe2] | 0 : 0;
    const baselerp = ext.baselerpfrac >= 0 ? f[ext.baselerpfrac] : 0;
    base.lerp = baselerp < 0 ? 0 : baselerp > 1 ? 1 : baselerp;
    base.time1 = ext.baseframe1time >= 0 ? f[ext.baseframe1time] : 0;
    base.time2 = ext.baseframe2time >= 0 ? f[ext.baseframe2time] : 0;
    if (weird) {
      base.time1 = time - base.time1;
      base.time2 = time - base.time2;
    }
  }
  return rf;
}

/**
 * Adds the edict to the scene. Not added: a model that is not found, or a
 * full list.
 * Honoured: origin, angles (through an attachment), skin, frame, `frame2`,
 * `lerpfrac`, `frame1time`, `frame2time`, `alpha` (0 is the default),
 * `scale` (0 is 1), `renderflags` `RF_VIEWMODEL`, `RF_EXTERNALMODEL` and
 * `RF_WEIRDFRAMETIMES`, and on a model with bones `skeletonindex` and the
 * `basebone` and `baseframe` fields (`skeleton_object.ts`; the shadow and the
 * culling sphere are still the animation's). `colormod` and the other `RF_*`
 * flags are not drawn yet. `.effects` is not copied, as in QSS.
 * @see Quakespasm-Spiked Quake/pr_ext.c PR_addentity_internal
 */
function csqcAddEdict(ed: Edict): Entity | null {
  const model = csqcModel(ed.v.modelindex | 0);
  if (model === null) return null;

  const ext = qcvm.extfields;
  const e = csqcEntityOf(ed);
  csqcAttach(ed, e.origin, e.angles);
  e.model = model;
  e.skinnum = ed.v.skin | 0;
  e.effects = 0;
  e.colormap = 0;
  e.customSkin = csqcSkinOf(ed);
  e.lightKnown = false;
  const alpha = ext.alpha >= 0 ? ed._floatView[ext.alpha] : 0;
  e.alpha = alpha !== 0 ? entAlphaEncode(alpha) : ENTALPHA_DEFAULT;
  const scale = ext.scale >= 0 ? ed._floatView[ext.scale] : 0;
  e.scale = scale !== 0 ? entScaleEncode(scale) : ENTSCALE_DEFAULT;
  e.lerpflags = LERP_EXPLICIT | LERP_RESETANIM | LERP_RESETMOVE;
  const fs = scratchFrameState;
  const rf = csqcReadFrameState(ed, fs);
  e.frame = fs.reg.frame1;
  e.frame2 = fs.reg.frame2;
  e.lerpfrac = fs.reg.lerp;
  e.frame1time = fs.reg.time1;
  e.frame2time = fs.reg.time2;
  if (ext.lerpfrac3 >= 0 || ext.lerpfrac4 >= 0) csqcBlendFrames(ed, e);
  csqcSkelEntityPose(
    e,
    model,
    ext.skeletonindex >= 0 ? ed._floatView[ext.skeletonindex] : 0,
    fs,
  );

  e.eflags = (rf & RF_VIEWMODEL) !== 0 ? EFLAGS_VIEWMODEL : 0;
  if ((rf & RF_EXTERNALMODEL) !== 0) e.eflags |= EFLAGS_EXTERIORMODEL;
  csqcViewAdd(e);
  return e;
}

/**
 * addentity #302
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_addentity
 */
function pfAddentity(): void {
  csqcAddEdict(csqcEdictParm(OFS_PARM0));
}

/**
 * addentity_lighting (by name) (entity e, vector light_dir, vector
 * light_avg, vector light_range): addentity, lit by the light given instead
 * of the light at its origin.
 * @see FTEQW engine/client/pr_csqc.c PF_R_AddEntityLighting
 */
function pfAddentityLighting(): void {
  const ed = csqcEdictParm(OFS_PARM0);
  const e = csqcAddEdict(ed);
  if (e === null) return;
  const given = e.lightGiven;
  for (let i = 0; i < 3; i++) {
    given[i] = prGlobalVector(OFS_PARM1)[i];
    given[3 + i] = prGlobalVector(OFS_PARM2)[i];
    given[6 + i] = prGlobalVector(OFS_PARM3)[i];
  }
  e.lightKnown = true;
}

/**
 * The program's edicts of the mask, in order, to the scene: `drawmask`
 * and `predraw`, which returns nonzero to skip the edict.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cs_addentities
 */
export function csqcAddEntities(mask: number): void {
  const ext = qcvm.extfields;
  if (ext.drawmask < 0) return;
  const table = prEdictTable();
  const g = prGlobalStruct();
  for (let i = 1; i < table.numEdicts; i++) {
    const ed = prEdictNum(i);
    if (ed.free || ((ed._floatView[ext.drawmask] | 0) & mask) === 0) continue;
    const predraw = ext.predraw >= 0 ? ed._intView[ext.predraw] : 0;
    if (predraw !== 0) {
      const oldSelf = g.self;
      g.self = prEdictToProg(ed);
      prExecuteProgram(predraw);
      g.self = oldSelf;
      if (ed.free || prGlobalFloat(OFS_RETURN) !== 0) continue;
    }
    csqcAddEdict(ed);
  }
}

// entity field reflection -- pr_ext.c

// the field a number names, or null
function csqcFieldDef(n: number) {
  const defs = qcvm.prFielddefs;
  return n >= 0 && n < defs.length ? defs[n] : null;
}

/** numentityfields #496 */
function pfNumentityfields(): void {
  prSetGlobalFloat(OFS_RETURN, qcvm.prFielddefs.length);
}

/**
 * findentityfield (by name): the number of a field, 0 for none
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_findentityfield
 */
function pfFindentityfield(): void {
  const def = edFindField(prGlobalString(OFS_PARM0));
  prSetGlobalFloat(
    OFS_RETURN,
    def !== null ? qcvm.prFielddefs.indexOf(def) : 0,
  );
}

/**
 * entityfieldref (by name): the field a number names, as a `.field`
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_entityfieldref
 */
function pfEntityfieldref(): void {
  const def = csqcFieldDef(prGlobalFloat(OFS_PARM0) | 0);
  prSetGlobalInt(OFS_RETURN, def !== null ? def.ofs : 0);
}

/** entityfieldname #497 */
function pfEntityfieldname(): void {
  const def = csqcFieldDef(prGlobalFloat(OFS_PARM0) | 0);
  prSetGlobalInt(OFS_RETURN, def !== null ? def.sName : 0);
}

/** entityfieldtype #498: `ev_*` */
function pfEntityfieldtype(): void {
  const def = csqcFieldDef(prGlobalFloat(OFS_PARM0) | 0);
  prSetGlobalFloat(OFS_RETURN, def !== null ? def.type & ~DEF_SAVEGLOBAL : 0);
}

/** getentityfieldstring #499 (field, ent) */
function pfGetentityfieldstring(): void {
  const def = csqcFieldDef(prGlobalFloat(OFS_PARM0) | 0);
  const ent = csqcEdictParm(OFS_PARM1);
  prSetGlobalInt(
    OFS_RETURN,
    def !== null ?
      prSetTempString(
        prUglyValueString(def.type, ent._fieldAccessor, def.ofs),
      ) :
      0,
  );
}

/** putentityfieldstring #500 (field, ent, string): whether it parsed */
function pfPutentityfieldstring(): void {
  const def = csqcFieldDef(prGlobalFloat(OFS_PARM0) | 0);
  const ent = csqcEdictParm(OFS_PARM1);
  const ok = def !== null &&
    edParseEpair(ent._fieldAccessor, def, prGlobalString(OFS_PARM2));
  prSetGlobalFloat(OFS_RETURN, ok ? 1 : 0);
}

/**
 * The client's rows for the edicts: name, builtin, number (0 counts down
 * from the table's end, reached by name).
 */
export const csqcEntRows: [string, Builtin, number][] = [
  ["makevectors", pfMakevectors, 1],
  ["setorigin", pfSetorigin, 2],
  ["setmodel", pfSetmodel, 3],
  ["setsize", pfSetsize, 4],
  ["spawn", pfSpawn, 14],
  ["remove", pfRemove, 15],
  ["traceline", pfTraceline, 16],
  ["find", pfFind, 18],
  ["precache_model", pfPrecacheModel, 20],
  ["findradius", pfFindradius, 22],
  ["findbox", pfFindbox, 566], // DarkPlaces, FTE
  ["pointcontents", pfPointcontents, 41],
  ["nextent", pfNextent, 47],
  ["tracetoss", pfTracetoss, 64],
  ["precache_model2", pfPrecacheModel, 75],
  ["tracebox", pfTracebox, 90],
  ["findfloat", pfFindfloat, 98],
  ["anglemod", pfMath.pfAnglemod, 102],
  ["getmodelindex", pfGetmodelindex, 200],
  ["checkpvs", pfCheckpvs, 240],
  ["touchtriggers", pfTouchtriggers, 279],
  ["addentity", pfAddentity, 302],
  ["addentity_lighting", pfAddentityLighting, 0],
  ["setmodelindex", pfSetmodelindex, 333],
  ["modelnameforindex", pfModelnameforindex, 334],
  ["wasfreed", pfWasfreed, 353],
  ["copyentity", pfCopyentity, 400],
  ["findchain", pfFindchain, 402],
  ["findchainfloat", pfFindchainfloat, 403],
  ["setattachment", pfSetattachment, 443],
  ["findflags", pfFindflags, 449],
  ["findchainflags", pfFindchainflags, 450],
  ["edict_num", pfEdictNum, 459],
  ["numentityfields", pfNumentityfields, 496],
  ["entityfieldname", pfEntityfieldname, 497],
  ["entityfieldtype", pfEntityfieldtype, 498],
  ["getentityfieldstring", pfGetentityfieldstring, 499],
  ["putentityfieldstring", pfPutentityfieldstring, 500],
  ["num_for_edict", pfNumForEdict, 512],
  ["etof", pfEtof, 0],
  ["ftoe", pfFtoe, 0],
  ["findentityfield", pfFindentityfield, 0],
  ["entityfieldref", pfEntityfieldref, 0],
];

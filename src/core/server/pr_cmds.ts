// Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
// QuakeC built-in functions
// The server VM's builtin table and the builtins that need server state. The
// ones Ironwail shares with its client VM are in ../pr_builtins.ts.

import { SV_BroadcastPrintf } from "./sv_send.ts";
import {
  Con_DPrintf,
  Con_Printf,
  Con_Warning,
  MSG_WriteAngle,
  MSG_WriteByte,
  MSG_WriteChar,
  MSG_WriteCoord,
  MSG_WriteLong,
  MSG_WriteShort,
  MSG_WriteString,
  type sizebuf_t,
} from "../common/common.ts";
import { LOC_GetString } from "../common/loc.ts";
import {
  anglemod,
  AngleVectors,
  DotProduct,
  Length,
  M_PI,
  vec3_origin,
  VectorAdd,
  VectorCopy,
  VectorMA,
  VectorNormalize,
  VectorScale,
  VectorSubtract,
} from "../common/mathlib.ts";
import {
  ENTALPHA_ZERO,
  MAX_CL_STATS,
  MAX_LIGHTSTYLES,
  MAX_MODELS,
  MAX_SOUNDS,
  VERSION,
} from "../common/engine_defs.ts";
import { Cvar_FindVar } from "../console/cvar.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_string,
  ev_vector,
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
  OFS_RETURN,
} from "../progs/pr_comp.ts";
import {
  EDICT_NUM,
  type edict_t,
  EDICT_TO_PROG,
  G_EDICT,
  G_EDICTNUM,
  G_FLOAT,
  G_FLOAT_SET,
  G_INT,
  G_INT_SET,
  G_STRING,
  G_VECTOR,
  NUM_FOR_EDICT,
  PR_BuiltinEdict,
  PR_Edicts,
  PR_GetString,
  PR_HostError,
  PR_SetTempString,
  PR_strcmp_ofs,
  RETURN_EDICT,
} from "../progs/progs.ts";
import { Q_FloatToInt } from "../progs/pr_sprintf.ts";
import {
  ED_Alloc,
  ED_FindFieldOffset,
  ED_Free,
  ED_PrintEdicts,
  ED_PrintNum,
  pr_extfields,
} from "../progs/pr_edict.ts";
import {
  PF_particleeffectnum,
  PF_pointparticles,
  PF_trailparticles,
} from "./pr_particles.ts";
import { sv_gravity } from "../common/phys_cvars.ts";
import { SV_CheckVelocity, sv_maxvelocity } from "./sv_phys.ts";
import { ED_Print } from "../progs/pr_print.ts";
import { PR_RunError } from "../progs/pr_exec.ts";
import {
  MOVE_NORMAL,
  SV_LeafTree,
  SV_LinkEdict,
  SV_Move,
  SV_PointContents,
  trace_t,
} from "./world.ts";
import type { leaftree_t } from "./world.ts";
import { SV_AntilagMoveInto, SV_AntilagOrigin } from "./sv_antilag.ts";
import { mod_brush, type model_t } from "../model/mod_types.ts";
import { Sys_Random } from "../../platform/sys.ts";
import { SOLID_BSP } from "../common/engine_defs.ts";
import {
  SV_CheckBottom,
  SV_movestep,
  SV_MoveToGoal as SV_MoveToGoal_Real,
} from "./sv_move.ts";
import {
  sv_aim,
  SV_LocalSound,
  SV_ModelIndex,
  SV_ReserveSignonSpace,
  SV_StartParticle,
  SV_StartSound,
  SV_WriteStaticEffects,
  SV_WriteStaticScale,
} from "./sv_main.ts";
import { Cbuf_AddText } from "../console/cmd.ts";
import { SV_ExecuteUserCommand } from "./sv_user.ts";
import {
  PF_getsurfaceclippedpoint,
  PF_getsurfacenearpoint,
  PF_getsurfacenormal,
  PF_getsurfacenumpoints,
  PF_getsurfacepoint,
  PF_getsurfacetexture,
} from "./pr_surfaces.ts";
import {
  PF_fclose,
  PF_fgets,
  PF_fopen,
  PF_fputs,
  PR_CloseFiles,
} from "./pr_files.ts";
import {
  customstat_t,
  FL_FLY,
  FL_ONGROUND,
  FL_SWIM,
  MOVETYPE_PUSH,
  NUM_PING_TIMES,
  ss_active,
  ss_loading,
  sv_customstats,
  svs,
  teamplay,
} from "./server.ts";
import { Mod_ForName, Mod_PointInLeaf } from "../model/model.ts";
import { Mod_LeafPVS } from "../model/mod_shared.ts";
import {
  ICARO_BASELINE_BITS,
  svc_centerprint,
  svc_lightstyle,
  svc_print,
  svc_spawnstatic2,
  svc_spawnstaticsound2,
  svc_stufftext,
  svc_temp_entity,
  svc_updatecolors,
  TEDP_PARTICLERAIN,
  TEDP_PARTICLESNOW,
} from "../common/protocol_defs.ts";
import { type builtin_t, PR_GlobalStruct, qcvm } from "../progs/progs_state.ts";
import { PR_ParmKey } from "./progdefs.ts";
import { server_context, SV_Server } from "../host/server_context.ts";
import {
  PF_acos,
  PF_anglemod,
  PF_ArgC,
  PF_ArgV,
  PF_asin,
  PF_atan,
  PF_atan2,
  PF_bound,
  PF_break,
  PF_ceil,
  PF_checkcommand,
  PF_checkextension,
  PF_chr2str,
  PF_Cos,
  PF_crossproduct,
  PF_cvar,
  PF_cvar_defstring,
  PF_cvar_set,
  PF_cvar_string,
  PF_cvar_type,
  PF_dprint,
  PF_etos,
  PF_fabs,
  PF_Fixme,
  PF_floor,
  PF_ftoi,
  PF_ftos,
  PF_htos,
  PF_infoadd,
  PF_infoget,
  PF_itof,
  PF_itos,
  PF_localcmd,
  PF_max,
  PF_min,
  PF_mod,
  PF_normalize,
  PF_pow,
  PF_print,
  PF_random,
  PF_randomvec,
  PF_rint,
  PF_Sin,
  PF_sprintf,
  PF_Sqrt,
  PF_stof,
  PF_stoh,
  PF_stoi,
  PF_stov,
  PF_str2chr,
  PF_strcat,
  PF_strconv,
  PF_strdecolorize,
  PF_strftime,
  PF_strireplace,
  PF_strlen,
  PF_strlennocol,
  PF_strncasecmp,
  PF_strncmp,
  PF_strpad,
  PF_strreplace,
  PF_strstrofs,
  PF_strtolower,
  PF_strtoupper,
  PF_strunzone,
  PF_strzone,
  PF_substring,
  PF_tan,
  PF_Tokenize,
  PF_tokenize_console,
  PF_tokenizebyseparator,
  PF_traceoff,
  PF_traceon,
  PF_VarString,
  PF_vectoangles,
  PF_vectorvectors,
  PF_vectoyaw,
  PF_vlen,
  PF_vtos,
  PR_ClearQCTokens,
} from "../progs/pr_builtins.ts";

// BUILT-IN FUNCTIONS

// svs.clients and qcvm.pr_xfunction carry "!": a builtin runs only from loaded
// progs on a running server, and C reads them unchecked.

/**
 * This is a TERMINAL error, which will kill off the entire server.
 * Dumps self.
 *
 * error(value)
 */
function PF_error(): void {
  const s = PF_VarString(0);
  Con_Printf(
    "======SERVER ERROR in %s:\n%s\n",
    PR_GetString(qcvm.pr_xfunction!.s_name),
    s,
  );
  const ed = PR_BuiltinEdict(PR_GlobalStruct().self);
  ED_Print(ed);

  PR_HostError("Program error");
}

/**
 * Dumps out self, then an error message. The program is aborted and self is
 * removed, but the level can continue.
 *
 * objerror(value)
 */
function PF_objerror(): void {
  const s = PF_VarString(0);
  Con_Printf(
    "======OBJECT ERROR in %s:\n%s\n",
    PR_GetString(qcvm.pr_xfunction!.s_name),
    s,
  );
  const ed = PR_BuiltinEdict(PR_GlobalStruct().self);
  ED_Print(ed);
  ED_Free(ed);

  // Deviation from id's C, which called Host_Error( "Program error" ) here
  // and ended the level. Ironwail and QuakeSpasm comment it out (johnfitz:
  // "by design, this should not be fatal"): self is freed and play goes on.
}

/**
 * Writes new values for v_forward, v_up, and v_right based on angles
 * makevectors(vector)
 */
function PF_makevectors(): void {
  const ang = G_VECTOR(OFS_PARM0);
  const globals = PR_GlobalStruct();
  const forward = globals.v_forward;
  const right = globals.v_right;
  const up = globals.v_up;
  AngleVectors(ang, forward, right, up);
}

/** setorigin (entity, origin) */
function PF_setorigin(): void {
  const e = G_EDICT(OFS_PARM0);
  const org = G_VECTOR(OFS_PARM1);
  VectorCopy(org, e.v.origin);
  SV_LinkEdict(e, false);
}

/**
 * the size box is rotated by the current angle
 *
 * setsize (entity, minvector, maxvector)
 */
function PF_setsize(): void {
  const e = G_EDICT(OFS_PARM0);
  const min = G_VECTOR(OFS_PARM1);
  const max = G_VECTOR(OFS_PARM2);

  for (let i = 0; i < 3; i++) {
    if (min[i] > max[i]) {
      PR_RunError("backwards mins/maxs");
    }
  }

  VectorCopy(min, e.v.mins);
  VectorCopy(max, e.v.maxs);
  VectorSubtract(max, min, e.v.size);

  SV_LinkEdict(e, false);
}

/** setmodel(entity, model) */
function PF_setmodel(): void {
  const e = G_EDICT(OFS_PARM0);
  const m = G_STRING(OFS_PARM1);

  // check to see if model was properly precached
  let i = 0;
  if (SV_Server().model_precache) {
    for (i = 0; i < SV_Server().model_precache.length; i++) {
      if (SV_Server().model_precache[i] == null) break;
      if (SV_Server().model_precache[i] === m) break;
    }

    if (
      i >= SV_Server().model_precache.length ||
      SV_Server().model_precache[i] == null
    ) {
      PR_RunError("no precache: " + m + "\n");
    }
  }

  e.v.model = G_INT(OFS_PARM1);
  e.v.modelindex = i;

  // Set mins/maxs from model if available. Deviation from id, which copies
  // mod.mins/maxs for every type: "johnfitz -- correct physics cullboxes for
  // bmodels", a brush model's clip box, and an alias model's box is its real
  // bounds (Mod_LoadAliasModel), not id's +/-16.
  // @see Ironwail Quake/pr_cmds.c PF_setmodel
  const mod = SV_Server().models[i];
  if (mod !== null) {
    const mins = mod.type === mod_brush ? mod.clipmins : mod.mins;
    const maxs = mod.type === mod_brush ? mod.clipmaxs : mod.maxs;
    VectorCopy(mins, e.v.mins);
    VectorCopy(maxs, e.v.maxs);
    VectorSubtract(maxs, mins, e.v.size);
  } else {
    VectorCopy(vec3_origin, e.v.mins);
    VectorCopy(vec3_origin, e.v.maxs);
    VectorCopy(vec3_origin, e.v.size);
  }

  SV_LinkEdict(e, false);
}

/**
 * broadcast print to everyone on server
 *
 * bprint(value)
 */
function PF_bprint(): void {
  const s = PF_VarString(0);
  SV_BroadcastPrintf("%s", s);
}

/**
 * single print to a specific client
 *
 * sprint(clientent, value)
 */
function PF_sprint(): void {
  const entnum = G_EDICTNUM(OFS_PARM0);
  const s = PF_VarString(1);

  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    Con_Printf("tried to sprint to a non-client\n");
    return;
  }

  const client = svs.clients[entnum - 1];
  if (client) {
    MSG_WriteByte(client.message, svc_print);
    MSG_WriteString(client.message, s);
  }
}

/**
 * single print to a specific client
 *
 * centerprint(clientent, value)
 */
function PF_centerprint(): void {
  const entnum = G_EDICTNUM(OFS_PARM0);
  const s = PF_VarString(1);

  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    Con_Printf("tried to sprint to a non-client\n");
    return;
  }

  const client = svs.clients[entnum - 1];
  if (client) {
    MSG_WriteByte(client.message, svc_centerprint);
    MSG_WriteString(client.message, s);
  }
}

/**
 * DarkPlaces' rain and snow: (vector min, vector max, vector velocity,
 * float count, float colour), unreliably to every client. Quakespasm-Spiked
 * leaves out the clients without FTE's protocol extensions; all of Icaro's
 * speak PROTOCOL_ICARO.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_te_particlerain
 */
function sendWeather(type: number): void {
  const count = Math.min(G_FLOAT(OFS_PARM3), 65535);
  // 43: more than the message takes
  const { datagram } = SV_Server();
  if (count < 1 || datagram.cursize > datagram.maxsize - 43) return;
  MSG_WriteByte(datagram, svc_temp_entity);
  MSG_WriteByte(datagram, type);
  for (let parm = OFS_PARM0; parm <= OFS_PARM2; parm += 3) {
    const v = G_VECTOR(parm);
    for (let i = 0; i < 3; i++) MSG_WriteCoord(datagram, v[i]);
  }
  MSG_WriteShort(datagram, count | 0);
  MSG_WriteByte(datagram, G_FLOAT(OFS_PARM4) | 0);
}

/** te_particlerain = #409 */
function PF_te_particlerain(): void {
  sendWeather(TEDP_PARTICLERAIN);
}

/** te_particlesnow = #410 */
function PF_te_particlesnow(): void {
  sendWeather(TEDP_PARTICLESNOW);
}

/** particle(origin, color, count) */
function PF_particle(): void {
  const org = G_VECTOR(OFS_PARM0);
  const dir = G_VECTOR(OFS_PARM1);
  const color = G_FLOAT(OFS_PARM2);
  const count = G_FLOAT(OFS_PARM3);
  SV_StartParticle(org, dir, color, count);
}

/** sv.signon, the buffer being filled; SV_SpawnServer makes the first one */
function PF_Signon(): sizebuf_t {
  const signon = SV_Server().signon;
  if (signon === null) throw new Error("PF_Signon: no map loaded");
  return signon;
}

function PF_ambientsound(): void {
  const pos = G_VECTOR(OFS_PARM0);
  const samp = G_STRING(OFS_PARM1);
  const vol = G_FLOAT(OFS_PARM2);
  const attenuation = G_FLOAT(OFS_PARM3);

  // find the sound in the precache list
  let soundnum;
  for (soundnum = 0; soundnum < MAX_SOUNDS; soundnum++) {
    if (SV_Server().sound_precache[soundnum] == null) break;
    if (samp === SV_Server().sound_precache[soundnum]) break;
  }

  if (
    soundnum >= MAX_SOUNDS || SV_Server().sound_precache[soundnum] == null
  ) {
    Con_Printf("no precache: %s\n", samp);
    return;
  }

  // PROTOCOL_ICARO (protocol.ts): 4-byte coords and, in
  // svc_spawnstaticsound2, a short sound index
  SV_ReserveSignonSpace(1 + 3 * 4 + 2 + 1 + 1);

  // write it to the signon buffer
  const signon = PF_Signon();
  MSG_WriteByte(signon, svc_spawnstaticsound2);
  for (let i = 0; i < 3; i++) {
    MSG_WriteCoord(signon, pos[i]);
  }

  MSG_WriteShort(signon, soundnum); // C: a byte
  MSG_WriteByte(signon, (vol * 255) | 0);
  MSG_WriteByte(signon, (attenuation * 64) | 0);
}

/**
 * Each entity can have eight independent sound sources, like voice,
 * weapon, feet, etc.
 */
function PF_sound(): void {
  const entity = G_EDICT(OFS_PARM0);
  const channel = G_FLOAT(OFS_PARM1) | 0;
  const sample = G_STRING(OFS_PARM2);
  const volume = (G_FLOAT(OFS_PARM3) * 255) | 0;
  const attenuation = G_FLOAT(OFS_PARM4);

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation), so a
  // bad QuakeC sound() call ends the map instead of killing the engine. As
  // Quakespasm-Spiked, SV_StartSound clamps a volume over 1 and takes
  // channels up to 255.
  if (volume < 0) {
    PR_HostError("SV_StartSound: volume = " + volume);
  }

  if (attenuation < 0 || attenuation > 4) {
    PR_HostError("SV_StartSound: attenuation = " + attenuation.toFixed(6));
  }

  if (channel < 0 || channel > 255) {
    PR_HostError("SV_StartSound: channel = " + channel);
  }

  SV_StartSound(entity, channel, sample, volume, attenuation);
}

/**
 * Used for use tracing and shot targeting
 *
 * traceline (vector1, vector2, tryents, ignore)
 */
function PF_traceline(): void {
  const v1 = G_VECTOR(OFS_PARM0);
  const v2 = G_VECTOR(OFS_PARM1);
  const nomonsters = G_FLOAT(OFS_PARM2) | 0;
  const ent = G_EDICT(OFS_PARM3);

  // Deliberate deviation from id, taken from Ironwail/QuakeSpasm: some
  // progs.dat pass NaN vectors, which would poison the trace. Zero them in
  // place (G_VECTOR is a view on the globals), warning when developer is set.
  const v1nan = Number.isNaN(v1[0]) || Number.isNaN(v1[1]) ||
    Number.isNaN(v1[2]);
  const v2nan = Number.isNaN(v2[0]) || Number.isNaN(v2[1]) ||
    Number.isNaN(v2[2]);
  if (v1nan || v2nan) {
    Con_DPrintf(
      "NAN in traceline:\nv1(" + v1[0].toFixed(6) + " " + v1[1].toFixed(6) +
        " " + v1[2].toFixed(6) +
        ") v2(" + v2[0].toFixed(6) + " " + v2[1].toFixed(6) + " " +
        v2[2].toFixed(6) +
        ")\nentity " + NUM_FOR_EDICT(ent) + "\n",
    );
    if (v1nan) {
      v1[0] = v1[1] = v1[2] = 0;
    }
    if (v2nan) {
      v2[0] = v2[1] = v2[2] = 0;
    }
  }

  // the trace is copied into the globals below, before any other SV_Move or
  // QuakeC, so one scratch trace_t serves every traceline
  if (traceline_trace === null) {
    traceline_trace = new trace_t();
  }
  // Not in C: a player's shots find the others where its frame drew them
  // (sv_antilag.ts)
  const trace = SV_AntilagMoveInto(
    v1,
    vec3_origin,
    vec3_origin,
    v2,
    nomonsters,
    ent,
    traceline_trace,
  );

  PR_SetTraceGlobals(trace);
}

// the trace_ globals of traceline and tracetoss
function PR_SetTraceGlobals(trace: trace_t): void {
  const globals = PR_GlobalStruct();
  globals.trace_allsolid = trace.allsolid ? 1 : 0;
  globals.trace_startsolid = trace.startsolid ? 1 : 0;
  globals.trace_fraction = trace.fraction;
  VectorCopy(trace.endpos, globals.trace_endpos);
  VectorCopy(trace.plane.normal, globals.trace_plane_normal);
  globals.trace_plane_dist = trace.plane.dist;
  if (trace.ent != null) {
    globals.trace_ent = EDICT_TO_PROG(trace.ent);
  } else {
    globals.trace_ent = EDICT_TO_PROG(
      PR_Edicts()[0],
    );
  }
  globals.trace_inopen = trace.inopen ? 1 : 0;
  globals.trace_inwater = trace.inwater ? 1 : 0;
}

/**
 * void(entity ent, entity ignore) tracetoss = #64: follows the entity's toss
 * path for up to ten seconds, to the first hit that isn't `ignore`, and
 * leaves the last move in the trace_ globals, with a fraction of 0. As
 * there, the path starts from the velocity before SV_CheckVelocity.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_TraceToss
 */
function PF_tracetoss(): void {
  const ent = G_EDICT(OFS_PARM0);
  if (ent === PR_Edicts()[0]) {
    Con_Warning("tracetoss: can not use world entity\n");
  }
  const ignore = G_EDICT(OFS_PARM1);

  const own = pr_extfields.gravity >= 0 ?
    ent._fieldAccessor.getFloat(pr_extfields.gravity) :
    0;
  const gravity = (own !== 0 ? own : 1) * sv_gravity.value * 0.05;
  const origin = new Float32Array(ent.v.origin);
  const velocity = new Float32Array(ent.v.velocity);
  const move = new Float32Array(3);
  const end = new Float32Array(3);
  SV_CheckVelocity(ent);

  let trace!: trace_t;
  for (let i = 0; i < 200; i++) {
    velocity[2] -= gravity;
    VectorScale(velocity, 0.05, move);
    VectorAdd(origin, move, end);
    trace = SV_Move(origin, ent.v.mins, ent.v.maxs, end, MOVE_NORMAL, ent);
    VectorCopy(trace.endpos, origin);
    if (trace.fraction < 1 && trace.ent !== null && trace.ent !== ignore) break;

    const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
    if (speed > sv_maxvelocity.value) {
      VectorScale(velocity, sv_maxvelocity.value / speed, velocity);
    }
  }

  trace.fraction = 0;
  PR_SetTraceGlobals(trace);
}

// PF_checkclient
//
// Returns a client (or object that has a client enemy) that would be a
// valid target.
let checkpvs: Uint8Array | null = null;
let traceline_trace: trace_t | null = null; // PF_traceline's scratch trace_t, made on first use

// Scratch vectors for builtins (Golden Rule #4). None of these builtins runs
// QuakeC while its scratch is live, except PF_walkmove, whose SV_movestep
// calls touch functions only after its last use of move.
const newcheck_org = new Float32Array(3);
const checkclient_view = new Float32Array(3);
const findradius_eorg = new Float32Array(3);
const walkmove_move = new Float32Array(3);
const droptofloor_end = new Float32Array(3);
const aim_start = new Float32Array(3);
const aim_dir = new Float32Array(3);
const aim_end = new Float32Array(3);
const aim_bestdir = new Float32Array(3);
// PF_aim's traces: each is read before the next and no QuakeC runs between
const aim_trace = new trace_t();

// PF_checkclient's per-call leaf lookup, which Mod_PointInLeaf spends a lot of
// time on over the node objects ( every monster that is looking for a target
// calls it each frame ). It walks world.ts's flat copy of the BSP tree, which
// holds the same plane values as doubles and applies the same test, so it
// picks the same leaf.

// The last leaf found for each entity's view point, by entity number: a
// monster standing still asks about the same point every frame. A slot holds
// x, y, z and the leaf index; NaN never matches, so an empty slot misses.
let leafmemo_key = new Float32Array(0);
let leafmemo_leaf = new Int32Array(0);
let leafmemo_tree: leaftree_t | null = null; // the SV_LeafTree the memo's leaves belong to

// Mod_PointInLeaf( p, model )._leafIndex, remembering the answer for entnum
export function PF_LeafIndexForPoint(
  p: ArrayLike<number>,
  model: model_t,
  entnum: number,
): number {
  const tree = SV_LeafTree(model);
  if (tree === null) {
    return Mod_PointInLeaf(p, model)._leafIndex;
  }

  if (tree !== leafmemo_tree) {
    leafmemo_tree = tree;
    leafmemo_key.fill(NaN);
  }

  if (entnum >= leafmemo_leaf.length) {
    const size = Math.max(entnum + 1, leafmemo_leaf.length * 2, 256);
    leafmemo_key = new Float32Array(size * 3).fill(NaN);
    leafmemo_leaf = new Int32Array(size);
  }

  const k = entnum * 3;
  const key = leafmemo_key;
  if (key[k] === p[0] && key[k + 1] === p[1] && key[k + 2] === p[2]) {
    return leafmemo_leaf[entnum];
  }

  const plane = tree.plane;
  const child = tree.child;
  const x = p[0], y = p[1], z = p[2];
  let node = 0;

  do {
    const o = node << 2;
    const d = x * plane[o] + y * plane[o + 1] + z * plane[o + 2] - plane[o + 3];
    node = child[(node << 1) + (d > 0 ? 0 : 1)];
  } while (node >= 0);

  key[k] = p[0];
  key[k + 1] = p[1];
  key[k + 2] = p[2];
  leafmemo_leaf[entnum] = ~node;
  return ~node;
}

function PF_newcheckclient(check: number): number {
  // cycle to the next one
  if (check < 1) {
    check = 1;
  }
  if (check > svs.maxclients) {
    check = svs.maxclients;
  }

  let i;
  if (check === svs.maxclients) {
    i = 1;
  } else {
    i = check + 1;
  }

  let ent;
  for (;; i++) {
    if (i === svs.maxclients + 1) {
      i = 1;
    }

    ent = EDICT_NUM(i);

    if (i === check) {
      break; // didn't find anything else
    }

    if (ent.free) {
      continue;
    }
    if (ent.v.health <= 0) {
      continue;
    }
    if ((ent.v.flags | 0) & 128) { // FL_NOTARGET
      continue;
    }

    // anything that is a client, or has a client as an enemy
    break;
  }

  // get the PVS for the entity
  const worldmodel = SV_Server().worldmodel;
  if (worldmodel !== null) {
    const org = newcheck_org;
    VectorAdd(ent.v.origin, ent.v.view_ofs, org);
    const leaf = Mod_PointInLeaf(org, worldmodel);
    const pvs = Mod_LeafPVS(leaf, worldmodel);
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (!checkpvs || checkpvs.length < numBytes) {
      checkpvs = new Uint8Array(numBytes);
    }
    checkpvs.set(pvs.subarray(0, numBytes));
  }

  return i;
}

function PF_checkclient(): void {
  const sv = SV_Server();

  // find a new check if on a new frame
  if (sv.time - sv.lastchecktime >= 0.1) {
    sv.lastcheck = PF_newcheckclient(
      sv.lastcheck,
    );
    sv.lastchecktime = sv.time;
  }

  // return check if it might be visible
  const ent = EDICT_NUM(sv.lastcheck);
  if (ent.free || ent.v.health <= 0) {
    RETURN_EDICT(PR_Edicts()[0]);
    return;
  }

  // if current entity can't possibly see the check entity, return 0
  if (sv.worldmodel !== null && checkpvs) {
    const self = PR_BuiltinEdict(PR_GlobalStruct().self);
    const view = checkclient_view;
    VectorAdd(self.v.origin, self.v.view_ofs, view);
    // get leaf index: leaf._leafIndex is set during BSP load
    const l = PF_LeafIndexForPoint(view, sv.worldmodel, self.index) -
      1;
    if (l < 0 || !(checkpvs[l >> 3] & (1 << (l & 7)))) {
      RETURN_EDICT(PR_Edicts()[0]);
      return;
    }
  }

  // might be able to see it
  RETURN_EDICT(ent);
}

/**
 * Sends text over to the client's execution buffer
 *
 * stuffcmd (clientent, value)
 */
function PF_stuffcmd(): void {
  const entnum = G_EDICTNUM(OFS_PARM0);
  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    PR_RunError("Parm 0 not a client");
  }

  const str = G_STRING(OFS_PARM1);
  const client = svs.clients[entnum - 1];
  if (client) {
    MSG_WriteByte(client.message, svc_stufftext);
    MSG_WriteString(client.message, str);
  }
}

/**
 * Returns a chain of entities that have origins within a spherical area
 *
 * findradius (origin, radius)
 */
function PF_findradius(): void {
  let chain = PR_Edicts()[0];

  const org = G_VECTOR(OFS_PARM0);
  const rad = G_FLOAT(OFS_PARM1);

  const eorg = findradius_eorg;

  for (let i = 1; i < SV_Server().num_edicts; i++) {
    const ent = EDICT_NUM(i);
    if (ent.free) {
      continue;
    }
    if (ent.v.solid === 0) { // SOLID_NOT
      continue;
    }
    for (let j = 0; j < 3; j++) {
      eorg[j] = org[j] -
        (ent.v.origin[j] + (ent.v.mins[j] + ent.v.maxs[j]) * 0.5);
    }
    if (Length(eorg) > rad) {
      continue;
    }

    ent.v.chain = EDICT_TO_PROG(chain);
    chain = ent;
  }

  RETURN_EDICT(chain);
}

function PF_Spawn(): void {
  const ed = ED_Alloc();
  RETURN_EDICT(ed);
}

function PF_Remove(): void {
  const ed = G_EDICT(OFS_PARM0);
  // Not in C, which frees any edict: freeing the world clears its solid and
  // model, so SV_HullForEntity drops the world hull and all world collision,
  // and freeing a client's edict breaks that player. FTEQW's ED_CanFree
  // (engine/server/pr_cmds.c) refuses both; it prints the player warning even
  // without developer, here both are developer prints.
  if (ed.index <= svs.maxclients) {
    Con_DPrintf(
      ed.index === 0 ?
        "remove: cannot free the world entity\n" :
        "remove: cannot free player entities\n",
    );
    return;
  }
  ED_Free(ed);
}

// entity (entity start, .string field, string match) find = #5;
function PF_Find(): void {
  let e = G_EDICTNUM(OFS_PARM0);
  const f = G_INT(OFS_PARM1);

  // The search string and each entity's field are compared in the string
  // table, not as JS strings: this loop visits every entity on each call. An
  // empty string is a valid search that matches entities whose field is
  // empty or unset ( C tests char pointers here, which are never NULL ).
  const s = G_INT(OFS_PARM2);

  for (e++; e < SV_Server().num_edicts; e++) {
    const ed = EDICT_NUM(e);
    if (ed.free) {
      continue;
    }
    if (PR_strcmp_ofs(ed._intView[f], s) === 0) {
      RETURN_EDICT(ed);
      return;
    }
  }

  RETURN_EDICT(PR_Edicts()[0]);
}

function PR_CheckEmptyString(s: string | null): void {
  if (s == null || s.length === 0 || s.charCodeAt(0) <= 32) {
    PR_RunError("Bad string");
  }
}

// After loading, only a name already precached is accepted: a client has no
// way to learn a new one (Quakespasm-Spiked pr_cmds.c adds it and sends
// svcdp_precache). id errors for both.
function PR_CheckLatePrecache(names: (string | null)[], name: string): void {
  if (SV_Server().state !== ss_loading && !names?.includes(name)) {
    PR_RunError("PF_Precache_*: Precache can only be done in spawn functions");
  }
}

function PF_precache_file(): void {
  // precache_file is only used to copy files with qcc, it does nothing
  G_INT_SET(OFS_RETURN, G_INT(OFS_PARM0));
}

function PF_precache_sound(): void {
  const s = G_STRING(OFS_PARM0);
  G_INT_SET(OFS_RETURN, G_INT(OFS_PARM0));
  PR_CheckEmptyString(s);

  PR_CheckLatePrecache(SV_Server().sound_precache, s);

  if (SV_Server().sound_precache) {
    for (let i = 0; i < MAX_SOUNDS; i++) {
      if (SV_Server().sound_precache[i] == null) {
        SV_Server().sound_precache[i] = s;
        return;
      }

      if (SV_Server().sound_precache[i] === s) {
        return;
      }
    }

    PR_RunError("PF_precache_sound: overflow");
  }
}

function PF_precache_model(): void {
  const s = G_STRING(OFS_PARM0);
  G_INT_SET(OFS_RETURN, G_INT(OFS_PARM0));
  PR_CheckEmptyString(s);

  PR_CheckLatePrecache(SV_Server().model_precache, s);

  if (SV_Server().model_precache) {
    for (let i = 0; i < MAX_MODELS; i++) {
      if (SV_Server().model_precache[i] == null) {
        SV_Server().model_precache[i] = s;
        // Quakespasm-Spiked: only the world (model 1) has to load
        SV_Server().models[i] = Mod_ForName(s, i === 1);
        if (SV_Server().models[i] === null) {
          Con_Warning("Mod_LoadModel: " + s + " not found\n");
        }
        return;
      }

      if (SV_Server().model_precache[i] === s) {
        return;
      }
    }

    PR_RunError("PF_precache_model: overflow");
  }
}

function PF_coredump(): void {
  ED_PrintEdicts();
}

function PF_eprint(): void {
  ED_PrintNum(G_EDICTNUM(OFS_PARM0));
}

/** float(float yaw, float dist) walkmove */
function PF_walkmove(): void {
  const globals = PR_GlobalStruct();
  const ent = PR_BuiltinEdict(globals.self);
  const yaw = G_FLOAT(OFS_PARM0);
  const dist = G_FLOAT(OFS_PARM1);

  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    G_FLOAT_SET(OFS_RETURN, 0);
    return;
  }

  const yawRad = Math.fround(yaw * M_PI * 2 / 360); // C's float yaw
  const move = walkmove_move;
  move[0] = Math.cos(yawRad) * dist;
  move[1] = Math.sin(yawRad) * dist;
  move[2] = 0;

  // save program state, because SV_movestep may call other progs
  const oldf = qcvm.pr_xfunction;
  const oldself = globals.self;

  G_FLOAT_SET(OFS_RETURN, SV_movestep(ent, move, true) ? 1 : 0);

  // restore program state
  qcvm.pr_xfunction = oldf;
  globals.self = oldself;
}

/** void() droptofloor */
function PF_droptofloor(): void {
  const ent = PR_BuiltinEdict(PR_GlobalStruct().self);

  const end = droptofloor_end;
  VectorCopy(ent.v.origin, end);
  end[2] -= 256;

  const trace = SV_Move(
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    end,
    MOVE_NORMAL,
    ent,
  );

  if (trace.fraction === 1 || trace.allsolid) {
    G_FLOAT_SET(OFS_RETURN, 0);
  } else {
    VectorCopy(trace.endpos, ent.v.origin);
    SV_LinkEdict(ent, false);
    ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
    // the trace hit something (fraction < 1), so it has an ent; C reads it
    ent.v.groundentity = EDICT_TO_PROG(trace.ent!);
    G_FLOAT_SET(OFS_RETURN, 1);
  }
}

/** void(float style, string value) lightstyle */
function PF_lightstyle(): void {
  const style = G_FLOAT(OFS_PARM0) | 0;
  const val = G_STRING(OFS_PARM1);

  // Deliberate deviation from id, taken from Ironwail/QuakeSpasm: bounds
  // check the style, which id used unchecked to index sv.lightstyles and
  // sent to clients (whose CL_ParseServerMessage Sys_Errors on >= 64)
  if (style < 0 || style >= MAX_LIGHTSTYLES) {
    Con_DPrintf("PF_lightstyle: invalid style " + style + "\n");
    return;
  }

  // change the string in sv
  if (SV_Server().lightstyles) {
    SV_Server().lightstyles[style] = val;
  }

  // send message to all clients on this server
  if (SV_Server().state !== ss_active) {
    return;
  }

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client) continue;
    if (client.active || client.spawned) {
      MSG_WriteChar(client.message, svc_lightstyle);
      MSG_WriteChar(client.message, style);
      MSG_WriteString(client.message, val);
    }
  }
}

function PF_checkbottom(): void {
  const ent = G_EDICT(OFS_PARM0);
  G_FLOAT_SET(OFS_RETURN, SV_CheckBottom(ent) ? 1 : 0);
}

function PF_pointcontents(): void {
  const v = G_VECTOR(OFS_PARM0);
  G_FLOAT_SET(OFS_RETURN, SV_PointContents(v));
}

/** entity nextent(entity) */
function PF_nextent(): void {
  let i = G_EDICTNUM(OFS_PARM0);

  while (true) {
    i++;
    if (i === SV_Server().num_edicts) {
      RETURN_EDICT(PR_Edicts()[0]);
      return;
    }

    const ent = EDICT_NUM(i);
    if (!ent.free) {
      RETURN_EDICT(ent);
      return;
    }
  }
}

// PF_aim
//
// Pick a vector for the player to shoot along
// vector aim(entity, missilespeed)
const DAMAGE_AIM = 2;

function PF_aim(): void {
  const ent = G_EDICT(OFS_PARM0);
  const teamplayValue = teamplay.value;
  // speed = G_FLOAT( OFS_PARM1 ); // not used in original C

  const start = aim_start;
  const dir = aim_dir;
  const end = aim_end;
  const bestdir = aim_bestdir;

  VectorCopy(ent.v.origin, start);
  start[2] += 20;

  // try sending a trace straight
  const globals = PR_GlobalStruct();
  VectorCopy(globals.v_forward, dir);
  VectorMA(start, 2048, dir, end);
  // Not in C: a player's aim, like its traceline, finds the others where its
  // frame drew them (sv_antilag.ts)
  const tr = SV_AntilagMoveInto(
    start,
    vec3_origin,
    vec3_origin,
    end,
    MOVE_NORMAL,
    ent,
    aim_trace,
  );
  if (
    tr.ent && tr.ent.v.takedamage === DAMAGE_AIM &&
    (teamplayValue === 0 || ent.v.team <= 0 || ent.v.team !== tr.ent.v.team)
  ) {
    const ret = G_VECTOR(OFS_RETURN);
    VectorCopy(globals.v_forward, ret);
    return;
  }

  // try all possible entities
  VectorCopy(dir, bestdir);
  let bestdist = sv_aim.value;
  let bestent = null;

  for (let i = 1; i < SV_Server().num_edicts; i++) {
    const check = EDICT_NUM(i);
    if (check.v.takedamage !== DAMAGE_AIM) {
      continue;
    }
    if (check === ent) {
      continue;
    }
    if (teamplayValue !== 0 && ent.v.team > 0 && ent.v.team === check.v.team) {
      continue; // don't aim at teammate
    }

    const origin = SV_AntilagOrigin(check, ent);
    for (let j = 0; j < 3; j++) {
      end[j] = origin[j] + 0.5 * (check.v.mins[j] + check.v.maxs[j]);
    }
    VectorSubtract(end, start, dir);
    VectorNormalize(dir);
    const dist = DotProduct(dir, globals.v_forward);
    if (dist < bestdist) {
      continue; // too far to turn
    }
    const tr2 = SV_AntilagMoveInto(
      start,
      vec3_origin,
      vec3_origin,
      end,
      MOVE_NORMAL,
      ent,
      aim_trace,
    );
    if (tr2.ent === check) {
      // can shoot at this one
      bestdist = dist;
      bestent = check;
    }
  }

  const ret = G_VECTOR(OFS_RETURN);
  if (bestent != null) {
    VectorSubtract(SV_AntilagOrigin(bestent, ent), ent.v.origin, dir);
    const dist = DotProduct(dir, globals.v_forward);
    VectorScale(globals.v_forward, dist, end);
    end[2] = dir[2];
    VectorNormalize(end);
    VectorCopy(end, ret);
  } else {
    VectorCopy(bestdir, ret);
  }
}

/** This was a major timewaster in progs, so it was converted to C */
function PF_changeyaw(): void {
  const ent = PR_BuiltinEdict(PR_GlobalStruct().self);
  const current = anglemod(ent.v.angles[1]);
  const ideal = ent.v.ideal_yaw;
  const speed = ent.v.yaw_speed;

  if (current === ideal) {
    return;
  }

  let move = ideal - current;
  if (ideal > current) {
    if (move >= 180) {
      move = move - 360;
    }
  } else {
    if (move <= -180) {
      move = move + 360;
    }
  }

  if (move > 0) {
    if (move > speed) {
      move = speed;
    }
  } else {
    if (move < -speed) {
      move = -speed;
    }
  }

  ent.v.angles[1] = anglemod(current + move);
}

// MESSAGE WRITING

const MSG_BROADCAST = 0; // unreliable to all
const MSG_ONE = 1; // reliable to one (msg_entity)
const MSG_ALL = 2; // reliable to all
const MSG_INIT = 3; // write to the init string

function WriteDest(): sizebuf_t | null {
  const dest = G_FLOAT(OFS_PARM0) | 0;

  switch (dest) {
    case MSG_BROADCAST:
      return SV_Server().datagram;
    case MSG_ONE: {
      const ent = PR_BuiltinEdict(PR_GlobalStruct().msg_entity);
      const entnum = NUM_FOR_EDICT(ent);
      if (entnum < 1 || entnum > (svs.maxclients || 1)) {
        PR_RunError("WriteDest: not a client");
        return null;
      }

      const client = svs.clients[entnum - 1];
      return client.message;
    }

    case MSG_ALL:
      return SV_Server().reliable_datagram;
    case MSG_INIT:
      return PF_Signon();
    default:
      PR_RunError("WriteDest: bad destination");
      return null;
  }
}

function PF_WriteByte(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteByte(dest, G_FLOAT(OFS_PARM1) | 0);
}

function PF_WriteChar(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteChar(dest, G_FLOAT(OFS_PARM1) | 0);
}

function PF_WriteShort(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteShort(dest, G_FLOAT(OFS_PARM1) | 0);
}

function PF_WriteLong(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteLong(dest, G_FLOAT(OFS_PARM1) | 0);
}

function PF_WriteCoord(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteCoord(dest, G_FLOAT(OFS_PARM1));
}

function PF_WriteAngle(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteAngle(dest, G_FLOAT(OFS_PARM1));
}

function PF_WriteString(): void {
  const dest = WriteDest();
  // Ironwail localizes this too: svc_finale "$qc_finale_end"
  if (dest) MSG_WriteString(dest, LOC_GetString(G_STRING(OFS_PARM1)));
}

function PF_WriteEntity(): void {
  const dest = WriteDest();
  if (dest) MSG_WriteShort(dest, NUM_FOR_EDICT(G_EDICT(OFS_PARM1)));
}

function PF_makestatic(): void {
  const ent = G_EDICT(OFS_PARM0);

  //johnfitz -- don't send invisible static entities
  if (ent.alpha === ENTALPHA_ZERO) {
    ED_Free(ent);
    return;
  }
  //johnfitz

  // svc_spawnstatic2 with a short model index, a short frame and an alpha
  // byte (ICARO_BASELINE_BITS), and PROTOCOL_ICARO's 4-byte coords
  SV_ReserveSignonSpace(1 + 1 + 2 + 2 + 2 + 3 * (4 + 1) + 1);

  const signon = PF_Signon();
  MSG_WriteByte(signon, svc_spawnstatic2);
  MSG_WriteByte(signon, ICARO_BASELINE_BITS);
  MSG_WriteShort(signon, ent.v.modelindex | 0);
  MSG_WriteShort(signon, ent.v.frame | 0);
  MSG_WriteByte(signon, ent.v.colormap | 0);
  MSG_WriteByte(signon, ent.v.skin | 0);
  for (let i = 0; i < 3; i++) {
    MSG_WriteCoord(signon, ent.v.origin[i]);
    MSG_WriteAngle(signon, ent.v.angles[i]);
  }
  MSG_WriteByte(signon, ent.alpha); //johnfitz -- alpha
  SV_WriteStaticScale(ent); // QuakeSpasm B_SCALE, as an Icaro extension
  SV_WriteStaticEffects(ent);

  // throw the entity away now
  ED_Free(ent);
}

/**
 * What an entity the progs has no spawn function for becomes: misc_model and
 * func_detail_illusionary a static entity, and the other ericw-tools detail
 * classes, left in a map compiled without them, a solid brush model. False if
 * the classname is none of these; otherwise the entity is spawned or freed.
 * @see Quakespasm-Spiked Quake/pr_cmds.c PR_spawnfunc_misc_model
 * @see FTEQW engine/server/pr_cmds.c PR_FallbackSpawn_Misc_Model,
 *   PR_FallbackSpawn_Func_Detail
 */
function PF_SpawnFallback(ent: edict_t, classname: string): boolean {
  const isStatic = classname === "misc_model" ||
    classname === "func_detail_illusionary";
  if (
    !isStatic && classname !== "func_detail" &&
    classname !== "func_detail_wall" && classname !== "func_detail_fence" &&
    classname !== "func_group"
  ) {
    return false;
  }

  const mdl = ED_FindFieldOffset("mdl");
  if (ent.v.model === 0 && mdl >= 0) {
    ent.v.model = ent._fieldAccessor.getInt32(mdl);
  }

  // Deviations: QSS and FTE give an entity with no model "*null", and a
  // missing model costs them a warning. Here such an entity is freed, as is
  // one naming a format the model loader would stop on (a map's .md3).
  const name = PR_GetString(ent.v.model);
  const mod = /^\*|\.(mdl|spr|bsp)$/i.test(name) ?
    Mod_ForName(name, false) :
    null;
  if (mod === null || (!isStatic && mod.type !== mod_brush)) {
    if (name !== "") Con_Printf("%s: can't use model %s\n", classname, name);
    ED_Free(ent);
    return true;
  }

  if (isStatic && ent.v.angles[1] < 0) {
    ent.v.angles[1] = Sys_Random() * 360; // as Arcane Dimensions
  }

  G_INT_SET(OFS_PARM0, ent.v.model);
  PF_precache_model();

  if (isStatic) {
    ent.v.modelindex = SV_ModelIndex(name);
    G_INT_SET(OFS_PARM0, EDICT_TO_PROG(ent));
    PF_makestatic();
  } else {
    ent.v.solid = SOLID_BSP;
    ent.v.movetype = MOVETYPE_PUSH;
    G_INT_SET(OFS_PARM0, EDICT_TO_PROG(ent));
    G_INT_SET(OFS_PARM1, ent.v.model);
    PF_setmodel();
  }
  return true;
}

function PF_setspawnparms(): void {
  const ent = G_EDICT(OFS_PARM0);
  const i = NUM_FOR_EDICT(ent);
  if (i < 1 || i > svs.maxclients) {
    PR_RunError("Entity is not a client");
  }

  // copy spawn parms out of the client_t
  const client = svs.clients[i - 1];
  for (let j = 0; j < 16; j++) { // NUM_SPAWN_PARMS = 16
    PR_GlobalStruct()[PR_ParmKey(j)] = client.spawn_parms[j];
  }
}

function PF_changelevel(): void {
  // make sure we don't issue two changelevels
  if (svs.changelevel_issued) {
    return;
  }
  svs.changelevel_issued = true;

  const s = G_STRING(OFS_PARM0);
  Cbuf_AddText("changelevel " + s + "\n");
}

function SV_MoveToGoal(): void {
  SV_MoveToGoal_Real();
}

// EXTENSION BUILT-INS
//
// Not in id's Quake. Ported from Ironwail's pr_cmds.c, with its builtin
// numbers but for #79 and #80 (Quakespasm-Spiked's; pr_extbuiltins), so that mods written for QuakeSpasm-family engines (Arcane
// Dimensions and others) load. Before these, any call past #78 ended the map
// with "Bad builtin call number".

// 2021 re-release: float() ex_finaleFinished. The KEX progs bind it by name
// (Ironwail numbers it #79, Quakespasm-Spiked doesn't; pr_extbuiltins).
function PF_finalefinished(): void {
  G_FLOAT_SET(OFS_RETURN, 0);
}

// 2021 re-release update 3: float( entity playerEnt ) ex_CheckPlayerEXFlags.
// The KEX engine returns the player's PEF_CHANGEONLYNEW / PEF_CHANGENEVER
// weapon-switch preferences; Ironwail (pr_cmds.c PF_CheckPlayerEXFlags) has
// no such settings and returns 0, so pickups switch weapons as in id's QC.
function PF_CheckPlayerEXFlags(): void {
  G_FLOAT_SET(OFS_RETURN, 0);
}

// 2021 re-release update 3: float( float movedist, vector goal )
// ex_walkpathtogoal. The KEX engine paths monsters along its .nav graphs;
// Ironwail (pr_cmds.c PF_walkpathtogoal) returns 0 (PATH_ERROR), and the QC
// falls back to movetogoal.
function PF_walkpathtogoal(): void {
  G_FLOAT_SET(OFS_RETURN, 0); // PATH_ERROR
}

/**
 * Ported from Ironwail's pr_cmds.c (2021 re-release builtin): plays a sound
 * that only the given client hears.
 *
 * localsound(clientent, sample)
 */
function PF_localsound(): void {
  const entnum = G_EDICTNUM(OFS_PARM0);
  const sample = G_STRING(OFS_PARM1);

  if (entnum < 1 || entnum > svs.maxclients) {
    Con_Printf("tried to localsound to a non-client\n");
    return;
  }

  SV_LocalSound(svs.clients[entnum - 1], sample);
}

/**
 * The cvars Quakespasm-Spiked flags CVAR_SERVERINFO that Icaro has; their
 * values are its serverinfo (Cvar_SetQuick copies each change in, and an
 * empty value removes the key). Its pm_* movement cvars aren't ported.
 */
const SERVERINFO_CVARS: ReadonlySet<string> = new Set([
  "hostname",
  "fraglimit",
  "timelimit",
  "teamplay",
  "samelevel",
  "noexit",
  "skill",
  "deathmatch",
  "coop",
  "sv_maxspeed",
  "sv_friction",
  "sv_gravity",
]);

/**
 * infokey's lookup: a key of the serverinfo for `world`, or of a client's
 * userinfo for a player, or null where there is none. NetQuake has no
 * userinfo strings: a client has only the keys Quakespasm-Spiked answers
 * itself (ip, ping, protocol, name, topcolor, bottomcolor, team, *VIP,
 * *spectator, csqcactive), and the serverinfo only its cvars and *version.
 * Not ported: the `serverinfo` and `setinfo` commands that add other keys,
 * and Quakespasm-Spiked's *csprogs keys.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_internal
 */
function infoKey(entnum: number, key: string): string | null {
  if (entnum === 0) {
    if (key === "*version") {
      return "Icaro " + VERSION.toFixed(2); // QSS: ENGINE_NAME_AND_VER
    }
    if (SERVERINFO_CVARS.has(key) === false) return null;
    const cvar = Cvar_FindVar(key);
    return cvar !== null && cvar.string !== "" ? cvar.string : null;
  }
  if (entnum > svs.maxclients || svs.clients[entnum - 1].active === false) {
    return null;
  }
  const client = svs.clients[entnum - 1];
  switch (key) {
    case "ip":
      return client.netconnection !== null ? client.netconnection.address : "";
    case "ping": {
      let total = 0;
      for (let j = 0; j < NUM_PING_TIMES; j++) {
        total = Math.fround(total + client.ping_times[j]);
      }
      return Math.fround(total / NUM_PING_TIMES).toFixed(6); // "%f"
    }
    case "protocol":
      // QSS names protocols 15, 666 and 999; anything else is ""
      return "";
    case "name":
      return client.name;
    case "topcolor":
      return String(client.colors >> 4);
    case "bottomcolor":
      return String(client.colors & 15);
    case "team": // "nq doesn't really do teams. qw does though. yay compat?"
      return "t" + ((client.colors & 15) + 1);
    case "*VIP":
    case "*spectator":
      return "";
    case "csqcactive": // the server doesn't run CSQC for its clients
      return "0";
    default:
      return null;
  }
}

/**
 * string(entity e, string key) infokey = #80 (FTE_QC_INFOKEY): a serverinfo
 * key for `world`, a userinfo key for a player, or the null string.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_s
 */
function PF_infokey(): void {
  const r = infoKey(G_EDICTNUM(OFS_PARM0), G_STRING(OFS_PARM1));
  G_INT_SET(OFS_RETURN, r !== null ? PR_SetTempString(r) : 0);
}

/**
 * float(entity e, string key) infokeyf: infokey as a float (atof), 0 where
 * there is no key.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_f
 */
function PF_infokeyf(): void {
  const r = infoKey(G_EDICTNUM(OFS_PARM0), G_STRING(OFS_PARM1));
  const f = r !== null ? parseFloat(r) : 0; // C's atof
  G_FLOAT_SET(OFS_RETURN, Number.isNaN(f) ? 0 : f);
}

// The registrations live in server.ts, where SV_WriteStats reads them.
export { sv_customstats };

function PR_CustomStat(idx: number, type: number): customstat_t | null {
  if (idx < 0 || idx >= MAX_CL_STATS) {
    return null;
  }
  // Ironwail's test below; the switch has already refused strings
  const isString = type === ev_string;
  switch (type) {
    case ev_ext_integer:
    case ev_float:
    case ev_vector:
    case ev_entity:
      break;
    default:
      return null;
  }

  let i;
  for (i = 0; i < sv_customstats.length; i++) {
    const stat = sv_customstats[i];
    if (
      stat.idx === idx && (stat.type === ev_string) === isString
    ) {
      break;
    }
  }
  if (i === sv_customstats.length) {
    sv_customstats.push({ idx: 0, type: 0, fld: 0 });
  }
  const stat = sv_customstats[i];
  stat.idx = idx;
  stat.type = type;
  stat.fld = 0;
  return stat;
}

/**
 * void(float num, float type, .__variant fld) clientstat = #232
 *
 * As in Ironwail, QuakeSpasm-Spiked and QuakeSpasm, ev_string is refused,
 * although Arcane Dimensions asks for string stats.
 */
function PF_clientstat(): void {
  const idx = Q_FloatToInt(G_FLOAT(OFS_PARM0));
  const type = Q_FloatToInt(G_FLOAT(OFS_PARM1));
  const fldofs = G_INT(OFS_PARM2);
  const stat = PR_CustomStat(idx, type);
  if (stat === null) {
    return;
  }
  stat.fld = fldofs;
}

// server/client stuff

/**
 * void(entity e, string s) clientcommand = #440: runs s as if client e had
 * sent it.
 *
 * Ironwail's Cmd_ExecuteString runs only client commands for src_client.
 * Icaro's runs anything, and the server checks a client's commands against
 * id's list first (SV_ClientCommandAllowed), so SV_ExecuteUserCommand checks
 * the same list here, and sets host_client to the client and back.
 */
function PF_clientcommand(): void {
  const ed = G_EDICT(OFS_PARM0);
  const str = G_STRING(OFS_PARM1);
  const i = NUM_FOR_EDICT(ed) - 1;
  if (i >= 0 && i < svs.maxclients && svs.clients[i].active) {
    SV_ExecuteUserCommand(svs.clients[i], str, true);
  } else {
    Con_Printf("PF_clientcommand: not a client\n");
  }
}

/**
 * void(entity e, float colors) setcolors = #401 (DP_SV_SETCOLOR): a player's
 * shirt (bits 4-7) and trouser (bits 0-3) colours, and with a change, its team
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_setcolors
 * @see Quakespasm-Spiked Quake/cl_main.c SV_UpdateInfo
 */
function PF_setcolors(): void {
  const i = G_EDICTNUM(OFS_PARM0) - 1;
  const colors = Q_FloatToInt(G_FLOAT(OFS_PARM1)) & 255;
  if (i < 0 || i >= svs.maxclients) {
    Con_Printf("tried to setcolor a non-client\n");
    return;
  }

  const client = svs.clients[i];
  if (client.colors === colors) return;
  client.colors = colors;
  G_EDICT(OFS_PARM0).v.team = (colors & 15) + 1;

  const datagram = SV_Server().reliable_datagram;
  MSG_WriteByte(datagram, svc_updatecolors);
  MSG_WriteByte(datagram, i);
  MSG_WriteByte(datagram, colors);
}

// Builtin dispatch table
// This matches the C pr_builtin[] array exactly

const pr_builtin = [
  PF_Fixme, // #0
  PF_makevectors, // void(entity e) makevectors = #1;
  PF_setorigin, // void(entity e, vector o) setorigin = #2;
  PF_setmodel, // void(entity e, string m) setmodel = #3;
  PF_setsize, // void(entity e, vector min, vector max) setsize = #4;
  PF_Fixme, // void(entity e, vector min, vector max) setabssize = #5;
  PF_break, // void() break = #6;
  PF_random, // float() random = #7;
  PF_sound, // void(entity e, float chan, string samp) sound = #8;
  PF_normalize, // vector(vector v) normalize = #9;
  PF_error, // void(string e) error = #10;
  PF_objerror, // void(string e) objerror = #11;
  PF_vlen, // float(vector v) vlen = #12;
  PF_vectoyaw, // float(vector v) vectoyaw = #13;
  PF_Spawn, // entity() spawn = #14;
  PF_Remove, // void(entity e) remove = #15;
  PF_traceline, // float(vector v1, vector v2, float tryents) traceline = #16;
  PF_checkclient, // entity() clientlist = #17;
  PF_Find, // entity(entity start, .string fld, string match) find = #18;
  PF_precache_sound, // void(string s) precache_sound = #19;
  PF_precache_model, // void(string s) precache_model = #20;
  PF_stuffcmd, // void(entity client, string s) stuffcmd = #21;
  PF_findradius, // entity(vector org, float rad) findradius = #22;
  PF_bprint, // void(string s) bprint = #23;
  PF_sprint, // void(entity client, string s) sprint = #24;
  PF_dprint, // void(string s) dprint = #25;
  PF_ftos, // void(string s) ftos = #26;
  PF_vtos, // void(string s) vtos = #27;
  PF_coredump, // #28
  PF_traceon, // #29
  PF_traceoff, // #30
  PF_eprint, // void(entity e) debug print an entire entity = #31
  PF_walkmove, // float(float yaw, float dist) walkmove = #32
  PF_Fixme, // #33
  PF_droptofloor, // #34
  PF_lightstyle, // #35
  PF_rint, // #36
  PF_floor, // #37
  PF_ceil, // #38
  PF_Fixme, // #39
  PF_checkbottom, // #40
  PF_pointcontents, // #41
  PF_Fixme, // #42
  PF_fabs, // #43
  PF_aim, // #44
  PF_cvar, // #45
  PF_localcmd, // #46
  PF_nextent, // #47
  PF_particle, // #48
  PF_changeyaw, // #49
  PF_Fixme, // #50
  PF_vectoangles, // #51

  PF_WriteByte, // #52
  PF_WriteChar, // #53
  PF_WriteShort, // #54
  PF_WriteLong, // #55
  PF_WriteCoord, // #56
  PF_WriteAngle, // #57
  PF_WriteString, // #58
  PF_WriteEntity, // #59

  PF_Fixme, // #60 (Quake2: sin; set from pr_extbuiltins)
  PF_Fixme, // #61 (Quake2: cos; set from pr_extbuiltins)
  PF_Fixme, // #62 (Quake2: sqrt; set from pr_extbuiltins)
  PF_Fixme, // #63 (Quake2: changepitch)
  PF_Fixme, // #64 (Quake2: TraceToss)
  PF_Fixme, // #65 (Quake2: etos; set from pr_extbuiltins)
  PF_Fixme, // #66 (Quake2: WaterMove)

  SV_MoveToGoal, // #67
  PF_precache_file, // #68
  PF_makestatic, // #69

  PF_changelevel, // #70
  PF_Fixme, // #71

  PF_cvar_set, // #72
  PF_centerprint, // #73

  PF_ambientsound, // #74

  PF_precache_model, // #75 precache_model2
  PF_precache_sound, // #76 precache_sound2 is different only for qcc
  PF_precache_file, // #77

  PF_setspawnparms, // #78
];

// Names of id's builtins, for the name remap in PR_InitProgsBuiltins
// (Ironwail's pr_builtindefs). Index is the builtin number.
const pr_builtin_names = [
  null,
  "makevectors",
  "setorigin",
  "setmodel",
  "setsize",
  null,
  "break",
  "random",
  "sound",
  "normalize",
  "error",
  "objerror",
  "vlen",
  "vectoyaw",
  "spawn",
  "remove",
  "traceline",
  "checkclient",
  "find",
  "precache_sound",
  "precache_model",
  "stuffcmd",
  "findradius",
  "bprint",
  "sprint",
  "dprint",
  "ftos",
  "vtos",
  "coredump",
  "traceon",
  "traceoff",
  "eprint",
  "walkmove",
  null,
  "droptofloor",
  "lightstyle",
  "rint",
  "floor",
  "ceil",
  null,
  "checkbottom",
  "pointcontents",
  null,
  "fabs",
  "aim",
  "cvar",
  "localcmd",
  "nextent",
  "particle",
  "ChangeYaw",
  null,
  "vectoangles",
  "WriteByte",
  "WriteChar",
  "WriteShort",
  "WriteLong",
  "WriteCoord",
  "WriteAngle",
  "WriteString",
  "WriteEntity",
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  "movetogoal",
  "precache_file",
  "makestatic",
  "changelevel",
  null,
  "cvar_set",
  "centerprint",
  "ambientsound",
  "precache_model2",
  "precache_sound2",
  "precache_file2",
  "setspawnparms",
];

// Extension builtins: Ironwail's pr_builtindefs past id's #1-#78, in its
// order and with its numbers and extension tags (pr_extnames; null for none).
// Number 0 means Ironwail gives it none: QuakeC declares it "= #0" and
// PR_InitProgsBuiltins binds it by name to a slot counting down from the top
// of the table, in this order. The CSQC-only rows (#316-#352) have no server
// builtin in Ironwail either, so they stay PF_Fixme: calling them is
// "unimplemented builtin", as there.
/** A pr_extbuiltins row: name, builtin, number (0: none), extension tag. */
export type pr_extbuiltin_t = [
  name: string,
  func: builtin_t,
  number: number,
  ext: string | null,
];

export const pr_extbuiltins: pr_extbuiltin_t[] = [
  ["sin", PF_Sin, 60, "DP_QC_SINCOSSQRTPOW"], // float(float angle)
  ["cos", PF_Cos, 61, "DP_QC_SINCOSSQRTPOW"], // float(float angle)
  ["sqrt", PF_Sqrt, 62, "DP_QC_SINCOSSQRTPOW"], // float(float value)
  ["etos", PF_etos, 65, "DP_QC_ETOS"], // string(entity ent)
  // Deviation from Ironwail, which gives #79 and #80 to the 2021 re-release's
  // finaleFinished and localsound: Quakespasm-Spiked's numbers, as FTEQW's.
  // #79 is unassigned (PF_Fixme), #80 is infokey, and the re-release's
  // progs, which never call either by number, reach theirs by name (the
  // ex_* rows below). Their rows' slots count down as before.
  // @see Quakespasm-Spiked Quake/pr_ext.c extensionbuiltins
  ["infokey", PF_infokey, 80, null], // string(entity e, string key)
  ["stof", PF_stof, 81, "FRIK_FILE"], // float(string)
  ["ex_centerprint", PF_centerprint, 0, null], // void(entity client, string s, ...)
  ["ex_bprint", PF_bprint, 0, null], // void(string s, ...)
  ["ex_sprint", PF_sprint, 0, null], // void(entity client, string s, ...)
  ["ex_finalefinished", PF_finalefinished, 0, null], // float()
  ["ex_CheckPlayerEXFlags", PF_CheckPlayerEXFlags, 0, null], // float(entity playerEnt)
  ["ex_walkpathtogoal", PF_walkpathtogoal, 0, null], // float(float movedist, vector goal)
  ["ex_localsound", PF_localsound, 0, null], // void(entity client, string sample)
  ["min", PF_min, 94, "DP_QC_MINMAXBOUND"], // float(float a, float b, ...)
  ["max", PF_max, 95, "DP_QC_MINMAXBOUND"], // float(float a, float b, ...)
  ["bound", PF_bound, 96, "DP_QC_MINMAXBOUND"], // float(float minimum, float val, float maximum)
  ["pow", PF_pow, 97, "DP_QC_SINCOSSQRTPOW"], // float(float value, float exp)
  ["checkextension", PF_checkextension, 99, null], // float(string extname)
  ["fopen", PF_fopen, 110, "FRIK_FILE"], // float(string filename, float mode)
  ["fclose", PF_fclose, 111, "FRIK_FILE"], // void(float fhandle)
  ["fgets", PF_fgets, 112, "FRIK_FILE"], // string(float fhandle)
  ["fputs", PF_fputs, 113, "FRIK_FILE"], // void(float fhandle, string s, ...)
  ["strlen", PF_strlen, 114, "FRIK_FILE"], // float(string s)
  ["strcat", PF_strcat, 115, "FRIK_FILE"], // string(string s1, ...)
  ["substring", PF_substring, 116, "FRIK_FILE"], // string(string s, float start, float length)
  ["stov", PF_stov, 117, "FRIK_FILE"], // vector(string s)
  ["strzone", PF_strzone, 118, "FRIK_FILE"], // string(string s, ...)
  ["strunzone", PF_strunzone, 119, "FRIK_FILE"], // void(string s)
  ["str2chr", PF_str2chr, 222, "FTE_STRINGS"], // float(string str, float index)
  ["chr2str", PF_chr2str, 223, "FTE_STRINGS"], // string(float chr, ...)
  ["strconv", PF_strconv, 224, "FTE_STRINGS"], // string(float ccase, float redalpha, float redchars, string str, ...)
  ["clientstat", PF_clientstat, 232, null], // void(float num, float type, .__variant fld)
  ["mod", PF_mod, 245, null], // float(float a, float n)
  ["ftoi", PF_ftoi, 0, null], // int(float)
  ["itof", PF_itof, 0, null], // float(int)
  ["checkcommand", PF_checkcommand, 294, "FTE_QC_CHECKCOMMAND"], // float(string name)
  ["iscachedpic", PF_Fixme, 316, null],
  ["precache_pic", PF_Fixme, 317, null],
  ["drawgetimagesize", PF_Fixme, 318, null],
  ["drawcharacter", PF_Fixme, 320, null],
  ["drawrawstring", PF_Fixme, 321, null],
  ["drawpic", PF_Fixme, 322, null],
  ["drawfill", PF_Fixme, 323, null],
  ["drawsetcliparea", PF_Fixme, 324, null],
  ["drawresetcliparea", PF_Fixme, 325, null],
  ["drawstring", PF_Fixme, 326, null],
  ["stringwidth", PF_Fixme, 327, null],
  ["drawsubpic", PF_Fixme, 328, null],
  ["getstati", PF_Fixme, 330, null],
  ["getstatf", PF_Fixme, 331, null],
  ["getstats", PF_Fixme, 332, null],
  ["getplayerkeyvalue", PF_Fixme, 348, null],
  ["getplayerkeyfloat", PF_Fixme, 0, null],
  ["registercommand", PF_Fixme, 352, null],
  ["vectorvectors", PF_vectorvectors, 432, "DP_QC_VECTORVECTORS"], // void(vector dir)
  ["setcolors", PF_setcolors, 401, null], // void(entity e, float colors)
  ["getsurfacenumpoints", PF_getsurfacenumpoints, 434, null], // float(entity e, float s)
  ["getsurfacepoint", PF_getsurfacepoint, 435, null], // vector(entity e, float s, float n)
  ["getsurfacenormal", PF_getsurfacenormal, 436, null], // vector(entity e, float s)
  ["getsurfacetexture", PF_getsurfacetexture, 437, null], // string(entity e, float s)
  ["getsurfacenearpoint", PF_getsurfacenearpoint, 438, null], // float(entity e, vector p)
  ["getsurfaceclippedpoint", PF_getsurfaceclippedpoint, 439, null], // vector(entity e, float s, vector p)
  ["clientcommand", PF_clientcommand, 440, "KRIMZON_SV_PARSECLIENTCOMMAND"], // void(entity e, string s)
  ["tokenize", PF_Tokenize, 441, "KRIMZON_SV_PARSECLIENTCOMMAND"], // float(string s)
  ["argv", PF_ArgV, 442, "KRIMZON_SV_PARSECLIENTCOMMAND"], // string(float n)
  ["argc", PF_ArgC, 0, null], // float()
  ["asin", PF_asin, 471, "DP_QC_ASINACOSATANATAN2TAN"], // float(float s)
  ["acos", PF_acos, 472, "DP_QC_ASINACOSATANATAN2TAN"], // float(float c)
  ["atan", PF_atan, 473, "DP_QC_ASINACOSATANATAN2TAN"], // float(float t)
  ["atan2", PF_atan2, 474, "DP_QC_ASINACOSATANATAN2TAN"], // float(float c, float s)
  ["tan", PF_tan, 475, "DP_QC_ASINACOSATANATAN2TAN"], // float(float a)
  ["te_particlerain", PF_te_particlerain, 409, null], // void(vector min, vector max, vector vel, float count, float color)
  ["te_particlesnow", PF_te_particlesnow, 410, null], // void(vector min, vector max, vector vel, float count, float color)
  ["particleeffectnum", PF_particleeffectnum, 335, null], // float(string effectname)
  ["trailparticles", PF_trailparticles, 336, null], // void(float effectnum, entity ent, vector start, vector end)
  ["pointparticles", PF_pointparticles, 337, null], // void(float effectnum, vector origin, optional vector dir, optional float count)
  ["tokenize_console", PF_tokenize_console, 514, "DP_QC_TOKENIZE_CONSOLE"], // float(string str)
  ["sprintf", PF_sprintf, 627, "DP_QC_SPRINTF"], // string(string fmt, ...)
  // Quakespasm-Spiked, numberless: last, so the slots above keep Ironwail's
  ["infokeyf", PF_infokeyf, 0, null], // float(entity e, string key)
  // Quakespasm-Spiked's string, cvar and maths extensions (its numbers);
  // crossproduct is numberless, so it stays after infokeyf
  ["tracetoss", PF_tracetoss, 64, null], // void(entity ent, entity ignore)
  ["randomvec", PF_randomvec, 91, null], // vector()
  ["anglemod", PF_anglemod, 102, null], // float(float value)
  ["strstrofs", PF_strstrofs, 221, "FTE_STRINGS"], // float(string s, string sub, ...)
  ["strpad", PF_strpad, 225, "FTE_STRINGS"], // string(float pad, string s, ...)
  ["infoadd", PF_infoadd, 226, "FTE_STRINGS"], // string(string old, string key, string value, ...)
  ["infoget", PF_infoget, 227, "FTE_STRINGS"], // string(string info, string key)
  ["strncmp", PF_strncmp, 228, "FTE_STRINGS"], // float(string s1, string s2, ...)
  ["strcasecmp", PF_strncasecmp, 229, "FTE_STRINGS"], // float(string s1, string s2)
  ["strncasecmp", PF_strncasecmp, 230, "FTE_STRINGS"], // float(string s1, string s2, float len, ...)
  ["stoi", PF_stoi, 259, null], // int(string s)
  ["itos", PF_itos, 260, null], // string(int i)
  ["stoh", PF_stoh, 261, null], // int(string s)
  ["htos", PF_htos, 262, null], // string(int i)
  ["print", PF_print, 339, null], // void(string s, ...)
  ["cvar_string", PF_cvar_string, 448, null], // string(string cvarname)
  ["strlennocol", PF_strlennocol, 476, null], // float(string s)
  ["strdecolorize", PF_strdecolorize, 477, null], // string(string s)
  ["strftime", PF_strftime, 478, "DP_QC_STRFTIME"], // string(float uselocaltime, string format, ...)
  ["tokenizebyseparator", PF_tokenizebyseparator, 479, null], // float(string s, string sep, ...)
  ["strtolower", PF_strtolower, 480, "DP_QC_STRING_CASE_FUNCTIONS"], // string(string s)
  ["strtoupper", PF_strtoupper, 481, "DP_QC_STRING_CASE_FUNCTIONS"], // string(string s)
  ["cvar_defstring", PF_cvar_defstring, 482, null], // string(string cvarname)
  ["strreplace", PF_strreplace, 484, null], // string(string search, string replace, string s)
  ["strireplace", PF_strireplace, 485, null], // string(string search, string replace, string s)
  ["cvar_type", PF_cvar_type, 495, null], // float(string cvarname)
  ["crossproduct", PF_crossproduct, 0, null], // vector(vector v1, vector v2)
];

// Ironwail's MAX_BUILTINS. Every slot is filled (PF_Fixme where nothing is
// ported), so an unported extension number is "unimplemented builtin" when
// called, not "Bad builtin call number" when reached.
const MAX_BUILTINS = 1280;

// name -> builtin number, for every builtin (id's and the extensions)
const pr_builtin_numbers = new Map<string, number>();

const pr_builtin_table = (function () {
  const table = new Array(MAX_BUILTINS).fill(PF_Fixme);
  for (let i = 0; i < pr_builtin.length; i++) {
    table[i] = pr_builtin[i];
    if (pr_builtin_names[i]) {
      pr_builtin_numbers.set(pr_builtin_names[i]!, i); // checked above
    }
  }

  // as Ironwail, numberless builtins count down from MAX_BUILTINS - 2
  let next = MAX_BUILTINS - 2;
  for (const [name, func, number] of pr_extbuiltins) {
    const n = number !== 0 ? number : next--;
    table[n] = func;
    pr_builtin_numbers.set(name, n);
  }

  // Deliberate deviation from Ironwail: the re-release progs declare
  // "finaleFinished = #0:ex_finaleFinished" (capital F), but Ironwail
  // registers "ex_finalefinished", and the name match is case-sensitive.
  // Unbound, the "= #0" function returns 0 anyway; bind the progs' name
  // to the same slot so it reaches PF_finalefinished. Not a table row, so
  // the numberless slots above keep Ironwail's numbers.
  pr_builtin_numbers.set(
    "ex_finaleFinished",
    pr_builtin_numbers.get("ex_finalefinished")!, // a pr_extbuiltins row
  );

  return table;
})();

/**
 * Called by PR_LoadProgs once the server's progs is parsed. Mirrors the second
 * half of Ironwail's PR_InitBuiltins: a function declared "= #0" (no
 * statements, parms or locals) is bound by name to the builtin with that name.
 * Also resets the state the extension builtins keep per progs: tokens and the
 * clientstat registrations.
 */
export function PR_InitProgsBuiltins(): void {
  for (let i = 0; i < qcvm.pr_functions.length; i++) {
    const func = qcvm.pr_functions[i];
    if (
      func.first_statement !== 0 || func.parm_start !== 0 || func.locals !== 0
    ) {
      continue;
    }

    const number = pr_builtin_numbers.get(PR_GetString(func.s_name));
    if (number !== undefined) {
      func.first_statement = -number;
    }
  }

  PR_ClearQCTokens();
  sv_customstats.length = 0;
  PR_CloseFiles();
}

/** Registers the builtin function table. Called during PR_Init. */
export function PR_InitBuiltins(): void {
  qcvm.pr_builtins = pr_builtin_table;
  qcvm.pr_numbuiltins = MAX_BUILTINS;
}

// sv_move.ts SV_StepDirection calls the changeyaw builtin, as sv_move.c does
server_context.PF_changeyaw = PF_changeyaw;
server_context.PF_SpawnFallback = PF_SpawnFallback;

// Origin: WinQuake/pr_cmds.c; Ironwail Quake/pr_cmds.c; Quakespasm-Spiked Quake/pr_ext.c
// QuakeC built-in functions
// The server VM's builtin table and the builtins that need server state. The
// ones Ironwail shares with its client VM are in ../builtins/core.ts.

import { pfAbort, pfFork, pfSleep } from "../../vm/thread.ts";
import {
  pfMemalloc,
  pfMemcpy,
  pfMemfill8,
  pfMemfree,
  pfMemgetval,
  pfMemptradd,
  pfMemsetval,
} from "../../vm/builtins/memalloc.ts";
import {
  svBroadcastPrintf,
  svLocalSound,
  svStartParticle,
  svStartSound,
} from "../messages.ts";
import { conDPrintf, conPrintf, conWarning } from "../../console/print.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../../net/msg_write.ts";
import { type SizeBuf, szWrite } from "../../net/sizebuf.ts";
import {
  svc_cdtrack,
  svc_cutscene,
  svc_finale,
  svc_intermission,
} from "../../net/protocol/protocol_defs.ts";
import { locGetString } from "../../console/loc.ts";
import {
  anglemod,
  angleVectors,
  dotProduct,
  M_PI,
  vec3Origin,
  vectorAdd,
  vectorCopy,
  vectorLength,
  vectorMA,
  vectorNormalize,
  vectorScale,
  vectorSubtract,
} from "../../sim/mathlib.ts";
import {
  ENTALPHA_ZERO,
  ENTSCALE_DEFAULT,
  MAX_CL_STATS,
  MAX_LIGHTSTYLES,
  MAX_MODELS,
  MAX_SOUNDS,
  VERSION,
} from "../../sim/limits.ts";
import { cvarFindVar } from "../../console/cvar.ts";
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
} from "../../vm/opcodes.ts";
import {
  type Edict,
  prBuiltinEdict,
  prEdictNum,
  prEdicts,
  prEdictToProg,
  prGetString,
  prGlobalEdict,
  prGlobalEdictNum,
  prGlobalFloat,
  prGlobalInt,
  prGlobalString,
  prGlobalVector,
  prHostError,
  prNumForEdict,
  prReturnEdict,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
} from "../../vm/progs.ts";
import { qFloatToInt } from "../../vm/qc_sprintf.ts";
import {
  edAlloc,
  edFindFieldOffset,
  edFindGlobal,
  edFree,
  prExtfields,
} from "../../vm/edict.ts";
import {
  pfParticleeffectnum,
  pfPointparticles,
  pfTrailparticles,
  svEmitEffect,
} from "./particles.ts";
import { sv_gravity, sv_maxvelocity } from "../../sim/phys_cvars.ts";
import { svCheckVelocity } from "../../sim/check_velocity.ts";
import { edFindString } from "../../vm/edict_find.ts";
import { edPrint } from "../../vm/value_print.ts";
import { prRunError } from "../../vm/exec.ts";
import { svLinkEdict, svMoveInto, svPointContents } from "../../sim/world.ts";
import { MOVE_NORMAL, Trace } from "../../sim/trace.ts";
import { svAntilagMoveInto, svAntilagOrigin } from "../antilag.ts";
import {
  mod_brush,
  type Model,
  type NodeTable,
} from "../../sim/model/types.ts";
import { sysRandom } from "../../platform/sys.ts";
import { SOLID_BSP } from "../../sim/limits.ts";
import { svCheckBottom, svMovestep, svMoveToGoal } from "../monster_move.ts";

import { svEntScale } from "../entity_send.ts";
import { svModelIndex } from "../precache.ts";
import { pfRunstandardplayerphysics } from "../qc_overrides.ts";
import { svReserveSignonSpace } from "../signon_buffer.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { svExecuteUserCommand } from "../player.ts";
import {
  pfGetsurfaceclippedpoint,
  pfGetsurfacenearpoint,
  pfGetsurfacenormal,
  pfGetsurfacenumpoints,
  pfGetsurfacepoint,
  pfGetsurfacetexture,
} from "./surfaces.ts";
import {
  pfFclose,
  pfFgets,
  pfFopen,
  pfFputs,
  prCloseFiles,
} from "../../vm/builtins/files.ts";
import {
  CustomStat,
  NUM_PING_TIMES,
  svClientPlays,
  svCsqcEntityBuffer,
  svCustomstats,
  svMulticastBuffer,
  svs,
} from "../state.ts";
import { teamplay } from "../../sim/rules_cvars.ts";
import {
  DAMAGE_AIM,
  FL_FLY,
  FL_ONGROUND,
  FL_SWIM,
  MOVETYPE_PUSH,
  ss_active,
  ss_loading,
} from "../../sim/edict_constants.ts";
import { modForName, modPointInLeaf } from "../../sim/model/load.ts";
import { modLeafPVS } from "../../sim/model/known.ts";
import {
  B_EMITEFFECT,
  B_SCALE,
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
} from "../../net/protocol/protocol_defs.ts";
import {
  type Builtin,
  prGlobalStruct,
  qcvm,
  svQcvm,
} from "../../vm/progs_state.ts";
import { prParmKey } from "../../vm/progdefs.ts";
import {
  MAX_BUILTINS,
  pfAcos,
  pfAnglemod,
  pfArgC,
  pfArgV,
  pfAsin,
  pfAtan,
  pfAtan2,
  pfBound,
  pfBreak,
  pfCeil,
  pfCheckcommand,
  pfCheckextension,
  pfChr2str,
  pfCos,
  pfCrossproduct,
  pfCvar,
  pfCvarDefstring,
  pfCvarSet,
  pfCvarString,
  pfCvarType,
  pfDprint,
  pfEtos,
  pfFabs,
  pfFixme,
  pfFloor,
  pfFtoi,
  pfFtos,
  pfHtos,
  pfInfoadd,
  pfInfoget,
  pfItof,
  pfItos,
  pfLocalcmd,
  pfMax,
  pfMin,
  pfMod,
  pfNormalize,
  pfPow,
  pfPrint,
  pfRandom,
  pfRandomvec,
  pfRint,
  pfSin,
  pfSprintf,
  pfSqrt,
  pfStof,
  pfStoh,
  pfStoi,
  pfStov,
  pfStr2chr,
  pfStrcat,
  pfStrconv,
  pfStrdecolorize,
  pfStrftime,
  pfStrireplace,
  pfStrlen,
  pfStrlennocol,
  pfStrncasecmp,
  pfStrncmp,
  pfStrpad,
  pfStrreplace,
  pfStrstrofs,
  pfStrtolower,
  pfStrtoupper,
  pfStrunzone,
  pfStrzone,
  pfSubstring,
  pfTan,
  pfTokenize,
  pfTokenizebyseparator,
  pfTokenizeConsole,
  pfTraceoff,
  pfTraceon,
  pfVarString,
  pfVectoangles,
  pfVectorvectors,
  pfVectoyaw,
  pfVlen,
  pfVtos,
  prClearQCTokens,
} from "../../vm/builtins/core.ts";
import { pfCoredump, pfEprint } from "../../vm/shared_builtins.ts";
import { svServer } from "../../vm/progs.ts";
import { sv_aim } from "../../sim/server_cvars.ts";

// BUILT-IN FUNCTIONS

// svs.clients and qcvm.prXfunction carry "!": a builtin runs only from loaded
// progs on a running server, and C reads them unchecked.

/**
 * This is a TERMINAL error, which will kill off the entire server.
 * Dumps self.
 *
 * error(value)
 * @see WinQuake/pr_cmds.c PF_error
 */
function pfError(): void {
  const s = pfVarString(0);
  conPrintf(
    "======SERVER ERROR in %s:\n%s\n",
    prGetString(qcvm.prXfunction!.sName),
    s,
  );
  const ed = prBuiltinEdict(prGlobalStruct().self);
  edPrint(ed);

  prHostError("Program error");
}

/**
 * Dumps out self, then an error message. The program is aborted and self is
 * removed, but the level can continue.
 *
 * objerror(value)
 * @see WinQuake/pr_cmds.c PF_objerror
 */
function pfObjerror(): void {
  const s = pfVarString(0);
  conPrintf(
    "======OBJECT ERROR in %s:\n%s\n",
    prGetString(qcvm.prXfunction!.sName),
    s,
  );
  const ed = prBuiltinEdict(prGlobalStruct().self);
  edPrint(ed);
  edFree(ed);

  // Deviation from id's C, which called Host_Error( "Program error" ) here
  // and ended the level. Ironwail and QuakeSpasm comment it out (johnfitz:
  // "by design, this should not be fatal"): self is freed and play goes on.
}

/**
 * Writes new values for v_forward, v_up, and v_right based on angles
 * makevectors(vector)
 * @see WinQuake/pr_cmds.c PF_makevectors
 */
function pfMakevectors(): void {
  const ang = prGlobalVector(OFS_PARM0);
  const globals = prGlobalStruct();
  const forward = globals.v_forward;
  const right = globals.v_right;
  const up = globals.v_up;
  angleVectors(ang, forward, right, up);
}

/**
 * setorigin (entity, origin)
 * @see WinQuake/pr_cmds.c PF_setorigin
 */
function pfSetorigin(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const org = prGlobalVector(OFS_PARM1);
  vectorCopy(org, e.v.origin);
  svLinkEdict(svServer().world, e, false);
}

/**
 * the size box is rotated by the current angle
 *
 * setsize (entity, minvector, maxvector)
 * @see WinQuake/pr_cmds.c PF_setsize
 */
function pfSetsize(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const min = prGlobalVector(OFS_PARM1);
  const max = prGlobalVector(OFS_PARM2);

  for (let i = 0; i < 3; i++) {
    if (min[i] > max[i]) {
      prRunError("backwards mins/maxs");
    }
  }

  vectorCopy(min, e.v.mins);
  vectorCopy(max, e.v.maxs);
  vectorSubtract(max, min, e.v.size);

  svLinkEdict(svServer().world, e, false);
}

/**
 * setmodel(entity, model)
 * @see WinQuake/pr_cmds.c PF_setmodel
 */
function pfSetmodel(): void {
  const e = prGlobalEdict(OFS_PARM0);
  const m = prGlobalString(OFS_PARM1);

  // check to see if model was properly precached
  let i = 0;
  if (svServer().modelPrecache) {
    for (i = 0; i < svServer().modelPrecache.length; i++) {
      if (svServer().modelPrecache[i] == null) break;
      if (svServer().modelPrecache[i] === m) break;
    }

    if (
      i >= svServer().modelPrecache.length ||
      svServer().modelPrecache[i] == null
    ) {
      prRunError("no precache: " + m + "\n");
    }
  }

  e.v.model = prGlobalInt(OFS_PARM1);
  e.v.modelindex = i;

  // Set mins/maxs from model if available. Deviation from id, which copies
  // mod.mins/maxs for every type: "johnfitz -- correct physics cullboxes for
  // bmodels", a brush model's clip box, and an alias model's box is its real
  // bounds (Mod_LoadAliasModel), not id's +/-16.
  // @see Ironwail Quake/pr_cmds.c PF_setmodel
  const mod = svServer().models[i];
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

  svLinkEdict(svServer().world, e, false);
}

/**
 * broadcast print to everyone on server
 *
 * bprint(value)
 * @see WinQuake/pr_cmds.c PF_bprint
 */
function pfBprint(): void {
  const s = pfVarString(0);
  svBroadcastPrintf("%s", s);
}

/**
 * single print to a specific client
 *
 * sprint(clientent, value)
 * @see WinQuake/pr_cmds.c PF_sprint
 */
function pfSprint(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  const s = pfVarString(1);

  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    conPrintf("tried to sprint to a non-client\n");
    return;
  }

  const client = svs.clients[entnum - 1];
  if (client) {
    msgWriteByte(client.message, svc_print);
    msgWriteString(client.message, s);
  }
}

/**
 * single print to a specific client
 *
 * centerprint(clientent, value)
 * @see WinQuake/pr_cmds.c PF_centerprint
 */
function pfCenterprint(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  const s = pfVarString(1);

  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    conPrintf("tried to sprint to a non-client\n");
    return;
  }

  const client = svs.clients[entnum - 1];
  if (client) {
    msgWriteByte(client.message, svc_centerprint);
    msgWriteString(client.message, s);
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
  const count = Math.min(prGlobalFloat(OFS_PARM3), 65535);
  // 43: more than the message takes
  const { datagram } = svServer();
  if (count < 1 || datagram.cursize > datagram.maxsize - 43) return;
  msgWriteByte(datagram, svc_temp_entity);
  msgWriteByte(datagram, type);
  for (let parm = OFS_PARM0; parm <= OFS_PARM2; parm += 3) {
    const v = prGlobalVector(parm);
    for (let i = 0; i < 3; i++) msgWriteCoord(datagram, v[i]);
  }
  msgWriteShort(datagram, count | 0);
  msgWriteByte(datagram, prGlobalFloat(OFS_PARM4) | 0);
}

/**
 * te_particlerain = #409
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_te_particlerain
 */
function pfTeParticlerain(): void {
  sendWeather(TEDP_PARTICLERAIN);
}

/**
 * te_particlesnow = #410
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_sv_te_particlesnow
 */
function pfTeParticlesnow(): void {
  sendWeather(TEDP_PARTICLESNOW);
}

/**
 * particle(origin, color, count)
 * @see WinQuake/pr_cmds.c PF_particle
 */
function pfParticle(): void {
  const org = prGlobalVector(OFS_PARM0);
  const dir = prGlobalVector(OFS_PARM1);
  const color = prGlobalFloat(OFS_PARM2);
  const count = prGlobalFloat(OFS_PARM3);
  svStartParticle(org, dir, color, count);
}

/** sv.signon, the buffer being filled; svSpawnServer makes the first one */
function pfSignon(): SizeBuf {
  const signon = svServer().signon;
  if (signon === null) throw new Error("PF_Signon: no map loaded");
  return signon;
}

/** @see WinQuake/pr_cmds.c PF_ambientsound */
function pfAmbientsound(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const samp = prGlobalString(OFS_PARM1);
  const vol = prGlobalFloat(OFS_PARM2);
  const attenuation = prGlobalFloat(OFS_PARM3);

  // find the sound in the precache list
  let soundnum;
  for (soundnum = 0; soundnum < MAX_SOUNDS; soundnum++) {
    if (svServer().soundPrecache[soundnum] == null) break;
    if (samp === svServer().soundPrecache[soundnum]) break;
  }

  if (
    soundnum >= MAX_SOUNDS || svServer().soundPrecache[soundnum] == null
  ) {
    conPrintf("no precache: %s\n", samp);
    return;
  }

  // PROTOCOL_ICARO (protocol.ts): 4-byte coords and, in
  // svc_spawnstaticsound2, a short sound index
  svReserveSignonSpace(1 + 3 * 4 + 2 + 1 + 1);

  // write it to the signon buffer
  const signon = pfSignon();
  msgWriteByte(signon, svc_spawnstaticsound2);
  for (let i = 0; i < 3; i++) {
    msgWriteCoord(signon, pos[i]);
  }

  msgWriteShort(signon, soundnum); // C: a byte
  msgWriteByte(signon, (vol * 255) | 0);
  msgWriteByte(signon, (attenuation * 64) | 0);
}

/**
 * Each entity can have eight independent sound sources, like voice,
 * weapon, feet, etc.
 * @see WinQuake/pr_cmds.c PF_sound
 */
function pfSound(): void {
  const entity = prGlobalEdict(OFS_PARM0);
  const channel = prGlobalFloat(OFS_PARM1) | 0;
  const sample = prGlobalString(OFS_PARM2);
  const volume = (prGlobalFloat(OFS_PARM3) * 255) | 0;
  const attenuation = prGlobalFloat(OFS_PARM4);

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation), so a
  // bad QuakeC sound() call ends the map instead of killing the engine. As
  // Quakespasm-Spiked, SV_StartSound clamps a volume over 1 and takes
  // channels up to 255.
  if (volume < 0) {
    prHostError("SV_StartSound: volume = " + volume);
  }

  if (attenuation < 0 || attenuation > 4) {
    prHostError("SV_StartSound: attenuation = " + attenuation.toFixed(6));
  }

  if (channel < 0 || channel > 255) {
    prHostError("SV_StartSound: channel = " + channel);
  }

  svStartSound(entity, channel, sample, volume, attenuation);
}

/**
 * Used for use tracing and shot targeting
 *
 * traceline (vector1, vector2, tryents, ignore)
 * @see WinQuake/pr_cmds.c PF_traceline
 */
function pfTraceline(): void {
  const v1 = prGlobalVector(OFS_PARM0);
  const v2 = prGlobalVector(OFS_PARM1);
  const nomonsters = prGlobalFloat(OFS_PARM2) | 0;
  const ent = prGlobalEdict(OFS_PARM3);

  // Deliberate deviation from id, taken from Ironwail/QuakeSpasm: some
  // progs.dat pass NaN vectors, which would poison the trace. Zero them in
  // place (G_VECTOR is a view on the globals), warning when developer is set.
  const v1nan = Number.isNaN(v1[0]) || Number.isNaN(v1[1]) ||
    Number.isNaN(v1[2]);
  const v2nan = Number.isNaN(v2[0]) || Number.isNaN(v2[1]) ||
    Number.isNaN(v2[2]);
  if (v1nan || v2nan) {
    conDPrintf(
      "NAN in traceline:\nv1(" + v1[0].toFixed(6) + " " + v1[1].toFixed(6) +
        " " + v1[2].toFixed(6) +
        ") v2(" + v2[0].toFixed(6) + " " + v2[1].toFixed(6) + " " +
        v2[2].toFixed(6) +
        ")\nentity " + prNumForEdict(ent) + "\n",
    );
    if (v1nan) {
      v1[0] = v1[1] = v1[2] = 0;
    }
    if (v2nan) {
      v2[0] = v2[1] = v2[2] = 0;
    }
  }

  // the trace is copied into the globals below, before any other svMove or
  // QuakeC, so one scratch trace_t serves every traceline
  if (tracelineTrace === null) {
    tracelineTrace = new Trace();
  }
  // Not in C: a player's shots find the others where its frame drew them
  // (antilag.ts)
  const trace = svAntilagMoveInto(
    v1,
    vec3Origin,
    vec3Origin,
    v2,
    nomonsters,
    ent,
    tracelineTrace,
  );

  prSetTraceGlobals(trace);
}

// the trace_ globals of traceline and tracetoss
function prSetTraceGlobals(trace: Trace): void {
  const globals = prGlobalStruct();
  globals.trace_allsolid = trace.allsolid ? 1 : 0;
  globals.trace_startsolid = trace.startsolid ? 1 : 0;
  globals.trace_fraction = trace.fraction;
  vectorCopy(trace.endpos, globals.trace_endpos);
  vectorCopy(trace.plane.normal, globals.trace_plane_normal);
  globals.trace_plane_dist = trace.plane.dist;
  if (trace.ent != null) {
    globals.trace_ent = prEdictToProg(trace.ent);
  } else {
    globals.trace_ent = prEdictToProg(
      prEdicts()[0],
    );
  }
  globals.trace_inopen = trace.inopen ? 1 : 0;
  globals.trace_inwater = trace.inwater ? 1 : 0;
}

/**
 * void(entity ent, entity ignore) tracetoss = #64: follows the entity's toss
 * path for up to ten seconds, to the first hit that isn't `ignore`, and
 * leaves the last move in the trace_ globals, with a fraction of 0. As
 * there, the path starts from the velocity before svCheckVelocity.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_TraceToss
 */
function pfTracetoss(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  if (ent === prEdicts()[0]) {
    conWarning("tracetoss: can not use world entity\n");
  }
  const ignore = prGlobalEdict(OFS_PARM1);

  const own = prExtfields.gravity >= 0 ?
    ent._fieldAccessor.getFloat(prExtfields.gravity) :
    0;
  const gravity = (own !== 0 ? own : 1) * sv_gravity.value * 0.05;
  const origin = new Float32Array(ent.v.origin);
  const velocity = new Float32Array(ent.v.velocity);
  const move = new Float32Array(3);
  const end = new Float32Array(3);
  svCheckVelocity(ent);

  const trace = tossTrace;
  for (let i = 0; i < 200; i++) {
    velocity[2] -= gravity;
    vectorScale(velocity, 0.05, move);
    vectorAdd(origin, move, end);
    svMoveInto(
      svServer().world,
      origin,
      ent.v.mins,
      ent.v.maxs,
      end,
      MOVE_NORMAL,
      ent,
      trace,
    );
    vectorCopy(trace.endpos, origin);
    if (trace.fraction < 1 && trace.ent !== null && trace.ent !== ignore) break;

    const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
    if (speed > sv_maxvelocity.value) {
      vectorScale(velocity, sv_maxvelocity.value / speed, velocity);
    }
  }

  trace.fraction = 0;
  prSetTraceGlobals(trace);
}

// pfCheckclient
//
// Returns a client (or object that has a client enemy) that would be a
// valid target.
let checkpvs: Uint8Array | null = null;
let tracelineTrace: Trace | null = null; // pfTraceline's scratch Trace, made on first use

// Scratch vectors for builtins (Golden Rule #4). None of these builtins runs
// QuakeC while its scratch is live, except pfWalkmove, whose svMovestep
// calls touch functions only after its last use of move.
const newcheckOrg = new Float32Array(3);
const checkclientView = new Float32Array(3);
const findradiusEorg = new Float32Array(3);
const walkmoveMove = new Float32Array(3);
const droptofloorEnd = new Float32Array(3);
const aimStart = new Float32Array(3);
const aimDir = new Float32Array(3);
const aimEnd = new Float32Array(3);
const aimBestdir = new Float32Array(3);
// pfAim's traces: each is read before the next and no QuakeC runs between
const aimTrace = new Trace();
// read before the builtin returns, with no QuakeC in between
const tossTrace = new Trace();
const droptofloorTrace = new Trace();

/**
 * Drops this module's scratch edicts for a new map. Not in C, whose traces are
 * on the stack: a scratch trace would keep the last map's edicts, and with
 * them its whole field block. Each use writes it before reading it.
 */
export function svClearBuiltinScratch(): void {
  if (tracelineTrace !== null) tracelineTrace.ent = null;
  aimTrace.ent = null;
  tossTrace.ent = null;
  droptofloorTrace.ent = null;
}

// The last leaf found for each entity's view point, by entity number: a
// monster standing still asks about the same point every frame. A slot holds
// x, y, z and the leaf number; NaN never matches, so an empty slot misses.
let leafmemoKey = new Float32Array(0);
let leafmemoLeaf = new Int32Array(0);
let leafmemoNodes: NodeTable | null = null; // of the map the memo's leafs are in

/** `modPointInLeaf( p, model )`, remembering the answer for entnum */
export function pfLeafIndexForPoint(
  p: ArrayLike<number>,
  model: Model,
  entnum: number,
): number {
  if (model.nodes !== leafmemoNodes) {
    leafmemoNodes = model.nodes;
    leafmemoKey.fill(NaN);
  }

  if (entnum >= leafmemoLeaf.length) {
    const size = Math.max(entnum + 1, leafmemoLeaf.length * 2, 256);
    leafmemoKey = new Float32Array(size * 3).fill(NaN);
    leafmemoLeaf = new Int32Array(size);
  }

  const k = entnum * 3;
  const key = leafmemoKey;
  if (key[k] !== p[0] || key[k + 1] !== p[1] || key[k + 2] !== p[2]) {
    key[k] = p[0];
    key[k + 1] = p[1];
    key[k + 2] = p[2];
    leafmemoLeaf[entnum] = modPointInLeaf(p, model);
  }
  return leafmemoLeaf[entnum];
}

/** @see WinQuake/pr_cmds.c PF_newcheckclient */
function pfNewcheckclient(check: number): number {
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

    ent = prEdictNum(i);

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
  const worldmodel = svServer().worldmodel;
  if (worldmodel !== null) {
    const org = newcheckOrg;
    vectorAdd(ent.v.origin, ent.v.view_ofs, org);
    const leaf = modPointInLeaf(org, worldmodel);
    const pvs = modLeafPVS(leaf, worldmodel);
    const numBytes = (worldmodel.numleafs + 7) >> 3;
    if (!checkpvs || checkpvs.length < numBytes) {
      checkpvs = new Uint8Array(numBytes);
    }
    checkpvs.set(pvs.subarray(0, numBytes));
  }

  return i;
}

/** @see WinQuake/pr_cmds.c PF_checkclient */
function pfCheckclient(): void {
  const sv = svServer();

  // find a new check if on a new frame
  if (sv.time - sv.lastchecktime >= 0.1) {
    sv.lastcheck = pfNewcheckclient(
      sv.lastcheck,
    );
    sv.lastchecktime = sv.time;
  }

  // return check if it might be visible
  const ent = prEdictNum(sv.lastcheck);
  if (ent.free || ent.v.health <= 0) {
    prReturnEdict(prEdicts()[0]);
    return;
  }

  // if current entity can't possibly see the check entity, return 0
  if (sv.worldmodel !== null && checkpvs) {
    const self = prBuiltinEdict(prGlobalStruct().self);
    const view = checkclientView;
    vectorAdd(self.v.origin, self.v.view_ofs, view);
    const l = pfLeafIndexForPoint(view, sv.worldmodel, self.index) -
      1;
    if (l < 0 || !(checkpvs[l >> 3] & (1 << (l & 7)))) {
      prReturnEdict(prEdicts()[0]);
      return;
    }
  }

  // might be able to see it
  prReturnEdict(ent);
}

/**
 * Sends text over to the client's execution buffer
 *
 * stuffcmd (clientent, value)
 * @see WinQuake/pr_cmds.c PF_stuffcmd
 */
function pfStuffcmd(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  if (entnum < 1 || entnum > (svs.maxclients || 1)) {
    prRunError("Parm 0 not a client");
  }

  const str = prGlobalString(OFS_PARM1);
  const client = svs.clients[entnum - 1];
  if (client) {
    msgWriteByte(client.message, svc_stufftext);
    msgWriteString(client.message, str);
  }
}

/**
 * Returns a chain of entities that have origins within a spherical area
 *
 * findradius (origin, radius)
 * @see WinQuake/pr_cmds.c PF_findradius
 */
function pfFindradius(): void {
  let chain = prEdicts()[0];

  const org = prGlobalVector(OFS_PARM0);
  const rad = prGlobalFloat(OFS_PARM1);

  const eorg = findradiusEorg;

  for (let i = 1; i < svServer().numEdicts; i++) {
    const ent = prEdictNum(i);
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
    if (vectorLength(eorg) > rad) {
      continue;
    }

    ent.v.chain = prEdictToProg(chain);
    chain = ent;
  }

  prReturnEdict(chain);
}

/** @see WinQuake/pr_cmds.c PF_Spawn */
function pfSpawn(): void {
  const ed = edAlloc();
  prReturnEdict(ed);
}

/** @see WinQuake/pr_cmds.c PF_Remove */
function pfRemove(): void {
  const ed = prGlobalEdict(OFS_PARM0);
  // Not in C, which frees any edict: freeing the world clears its solid and
  // model, so svHullForEntity drops the world hull and all world collision,
  // and freeing a client's edict breaks that player. FTEQW's ED_CanFree
  // (engine/server/pr_cmds.c) refuses both; it prints the player warning even
  // without developer, here both are developer prints.
  if (ed.index <= svs.maxclients) {
    conDPrintf(
      ed.index === 0 ?
        "remove: cannot free the world entity\n" :
        "remove: cannot free player entities\n",
    );
    return;
  }
  edFree(ed);
}

// entity (entity start, .string field, string match) find = #5;
/** @see WinQuake/pr_cmds.c PF_Find */
function pfFind(): void {
  const start = prGlobalEdictNum(OFS_PARM0);
  const f = prGlobalInt(OFS_PARM1);

  // The search string and each entity's field are compared in the string
  // table, not as JS strings: the search visits every entity on each call. An
  // empty string is a valid search that matches entities whose field is
  // empty or unset ( C tests char pointers here, which are never NULL ).
  const s = prGlobalInt(OFS_PARM2);

  const e = edFindString(start + 1, f, s);
  prReturnEdict(prEdicts()[e >= 0 ? e : 0]);
}

/** @see WinQuake/pr_cmds.c PR_CheckEmptyString */
function prCheckEmptyString(s: string | null): void {
  if (s == null || s.length === 0 || s.charCodeAt(0) <= 32) {
    prRunError("Bad string");
  }
}

// After loading, only a name already precached is accepted: a client has no
// way to learn a new one (Quakespasm-Spiked pr_cmds.c adds it and sends
// svcdp_precache). id errors for both.
function prCheckLatePrecache(names: (string | null)[], name: string): void {
  if (svServer().state !== ss_loading && !names?.includes(name)) {
    prRunError("PF_Precache_*: Precache can only be done in spawn functions");
  }
}

/** @see WinQuake/pr_cmds.c PF_precache_file */
function pfPrecacheFile(): void {
  // precache_file is only used to copy files with qcc, it does nothing
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
}

/** @see WinQuake/pr_cmds.c PF_precache_sound */
function pfPrecacheSound(): void {
  const s = prGlobalString(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
  prCheckEmptyString(s);

  prCheckLatePrecache(svServer().soundPrecache, s);

  if (svServer().soundPrecache) {
    for (let i = 0; i < MAX_SOUNDS; i++) {
      if (svServer().soundPrecache[i] == null) {
        svServer().soundPrecache[i] = s;
        return;
      }

      if (svServer().soundPrecache[i] === s) {
        return;
      }
    }

    prRunError("PF_precache_sound: overflow");
  }
}

/** @see WinQuake/pr_cmds.c PF_precache_model */
function pfPrecacheModel(): void {
  const s = prGlobalString(OFS_PARM0);
  prSetGlobalInt(OFS_RETURN, prGlobalInt(OFS_PARM0));
  prCheckEmptyString(s);

  prCheckLatePrecache(svServer().modelPrecache, s);

  if (svServer().modelPrecache) {
    for (let i = 0; i < MAX_MODELS; i++) {
      if (svServer().modelPrecache[i] == null) {
        svServer().modelPrecache[i] = s;
        // Quakespasm-Spiked: only the world (model 1) has to load
        svServer().models[i] = modForName(s, i === 1);
        if (svServer().models[i] === null) {
          conWarning("Mod_LoadModel: " + s + " not found\n");
        }
        return;
      }

      if (svServer().modelPrecache[i] === s) {
        return;
      }
    }

    prRunError("PF_precache_model: overflow");
  }
}

/**
 * float(float yaw, float dist) walkmove
 * @see WinQuake/pr_cmds.c PF_walkmove
 */
function pfWalkmove(): void {
  const globals = prGlobalStruct();
  const ent = prBuiltinEdict(globals.self);
  const yaw = prGlobalFloat(OFS_PARM0);
  const dist = prGlobalFloat(OFS_PARM1);

  if (!((ent.v.flags | 0) & (FL_ONGROUND | FL_FLY | FL_SWIM))) {
    prSetGlobalFloat(OFS_RETURN, 0);
    return;
  }

  const yawRad = Math.fround(yaw * M_PI * 2 / 360); // C's float yaw
  const move = walkmoveMove;
  move[0] = Math.cos(yawRad) * dist;
  move[1] = Math.sin(yawRad) * dist;
  move[2] = 0;

  // save program state, because svMovestep may call other progs
  const oldf = qcvm.prXfunction;
  const oldself = globals.self;

  prSetGlobalFloat(OFS_RETURN, svMovestep(ent, move, true) ? 1 : 0);

  // restore program state
  qcvm.prXfunction = oldf;
  globals.self = oldself;
}

/**
 * void() droptofloor
 * @see WinQuake/pr_cmds.c PF_droptofloor
 */
function pfDroptofloor(): void {
  const ent = prBuiltinEdict(prGlobalStruct().self);

  const end = droptofloorEnd;
  vectorCopy(ent.v.origin, end);
  end[2] -= 256;

  const trace = svMoveInto(
    svServer().world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    end,
    MOVE_NORMAL,
    ent,
    droptofloorTrace,
  );

  if (trace.fraction === 1 || trace.allsolid) {
    prSetGlobalFloat(OFS_RETURN, 0);
  } else {
    vectorCopy(trace.endpos, ent.v.origin);
    svLinkEdict(svServer().world, ent, false);
    ent.v.flags = (ent.v.flags | 0) | FL_ONGROUND;
    // the trace hit something (fraction < 1), so it has an ent; C reads it
    ent.v.groundentity = prEdictToProg(trace.ent!);
    prSetGlobalFloat(OFS_RETURN, 1);
  }
}

/**
 * void(float style, string value) lightstyle
 * @see WinQuake/pr_cmds.c PF_lightstyle
 */
function pfLightstyle(): void {
  const style = prGlobalFloat(OFS_PARM0) | 0;
  const val = prGlobalString(OFS_PARM1);

  // Deliberate deviation from id, taken from Ironwail/QuakeSpasm: bounds
  // check the style, which id used unchecked to index sv.lightstyles and
  // sent to clients (whose clParseServerMessage stops on >= 64)
  if (style < 0 || style >= MAX_LIGHTSTYLES) {
    conDPrintf("PF_lightstyle: invalid style " + style + "\n");
    return;
  }

  // change the string in sv
  if (svServer().lightstyles) {
    svServer().lightstyles[style] = val;
  }

  // send message to all clients on this server
  if (svServer().state !== ss_active) {
    return;
  }

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client) continue;
    if (client.active || client.spawned) {
      msgWriteChar(client.message, svc_lightstyle);
      msgWriteChar(client.message, style);
      msgWriteString(client.message, val);
    }
  }
}

/** @see WinQuake/pr_cmds.c PF_checkbottom */
function pfCheckbottom(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, svCheckBottom(ent) ? 1 : 0);
}

/** @see WinQuake/pr_cmds.c PF_pointcontents */
function pfPointcontents(): void {
  const v = prGlobalVector(OFS_PARM0);
  prSetGlobalFloat(OFS_RETURN, svPointContents(svServer().world, v));
}

/**
 * entity nextent(entity)
 * @see WinQuake/pr_cmds.c PF_nextent
 */
function pfNextent(): void {
  let i = prGlobalEdictNum(OFS_PARM0);

  while (true) {
    i++;
    if (i === svServer().numEdicts) {
      prReturnEdict(prEdicts()[0]);
      return;
    }

    const ent = prEdictNum(i);
    if (!ent.free) {
      prReturnEdict(ent);
      return;
    }
  }
}

// pfAim
//
// Pick a vector for the player to shoot along
// vector aim(entity, missilespeed)

/** @see WinQuake/pr_cmds.c PF_aim */
function pfAim(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  const teamplayValue = teamplay.value;
  // speed = G_FLOAT( OFS_PARM1 ); // not used in original C

  const start = aimStart;
  const dir = aimDir;
  const end = aimEnd;
  const bestdir = aimBestdir;

  vectorCopy(ent.v.origin, start);
  start[2] += 20;

  // try sending a trace straight
  const globals = prGlobalStruct();
  vectorCopy(globals.v_forward, dir);
  vectorMA(start, 2048, dir, end);
  // Not in C: a player's aim, like its traceline, finds the others where its
  // frame drew them (antilag.ts)
  const tr = svAntilagMoveInto(
    start,
    vec3Origin,
    vec3Origin,
    end,
    MOVE_NORMAL,
    ent,
    aimTrace,
  );
  if (
    tr.ent && tr.ent.v.takedamage === DAMAGE_AIM &&
    (teamplayValue === 0 || ent.v.team <= 0 || ent.v.team !== tr.ent.v.team)
  ) {
    const ret = prGlobalVector(OFS_RETURN);
    vectorCopy(globals.v_forward, ret);
    return;
  }

  // try all possible entities
  vectorCopy(dir, bestdir);
  let bestdist = sv_aim.value;
  let bestent = null;

  for (let i = 1; i < svServer().numEdicts; i++) {
    const check = prEdictNum(i);
    if (check.v.takedamage !== DAMAGE_AIM) {
      continue;
    }
    if (check === ent) {
      continue;
    }
    if (teamplayValue !== 0 && ent.v.team > 0 && ent.v.team === check.v.team) {
      continue; // don't aim at teammate
    }

    const origin = svAntilagOrigin(check, ent);
    for (let j = 0; j < 3; j++) {
      end[j] = origin[j] + 0.5 * (check.v.mins[j] + check.v.maxs[j]);
    }
    vectorSubtract(end, start, dir);
    vectorNormalize(dir);
    const dist = dotProduct(dir, globals.v_forward);
    if (dist < bestdist) {
      continue; // too far to turn
    }
    const tr2 = svAntilagMoveInto(
      start,
      vec3Origin,
      vec3Origin,
      end,
      MOVE_NORMAL,
      ent,
      aimTrace,
    );
    if (tr2.ent === check) {
      // can shoot at this one
      bestdist = dist;
      bestent = check;
    }
  }

  const ret = prGlobalVector(OFS_RETURN);
  if (bestent != null) {
    vectorSubtract(svAntilagOrigin(bestent, ent), ent.v.origin, dir);
    const dist = dotProduct(dir, globals.v_forward);
    vectorScale(globals.v_forward, dist, end);
    end[2] = dir[2];
    vectorNormalize(end);
    vectorCopy(end, ret);
  } else {
    vectorCopy(bestdir, ret);
  }
}

/**
 * This was a major timewaster in progs, so it was converted to C
 * @see WinQuake/pr_cmds.c PF_changeyaw
 */
export function pfChangeyaw(): void {
  const ent = prBuiltinEdict(prGlobalStruct().self);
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
/** What `multicast` sends (server/state.ts svMulticastBuffer) */
const MSG_MULTICAST = 4;
/** What SendEntity writes: the bytes of one CSQC entity update (csqc.ts) */
const MSG_ENTITY = 5;

/** @see WinQuake/pr_cmds.c WriteDest */
function writeDest(): SizeBuf | null {
  const dest = prGlobalFloat(OFS_PARM0) | 0;

  switch (dest) {
    case MSG_BROADCAST:
      return svServer().datagram;
    case MSG_ONE: {
      const ent = prBuiltinEdict(prGlobalStruct().msg_entity);
      const entnum = prNumForEdict(ent);
      if (entnum < 1 || entnum > (svs.maxclients || 1)) {
        prRunError("WriteDest: not a client");
        return null;
      }

      const client = svs.clients[entnum - 1];
      return client.message;
    }

    case MSG_ALL:
      return svServer().reliableDatagram;
    case MSG_INIT:
      return pfSignon();
    case MSG_MULTICAST:
      return svMulticastBuffer();
    case MSG_ENTITY: // Quakespasm-Spiked reuses its multicast buffer
      return svCsqcEntityBuffer();
    default:
      prRunError("WriteDest: bad destination");
      return null;
  }
}

// the targets of multicast, as Quakespasm-Spiked's multicast_t
const MULTICAST_ALL_U = 0;
const MULTICAST_PHS_U = 1;
const MULTICAST_PVS_U = 2;
const MULTICAST_ALL_R = 3;
const MULTICAST_PHS_R = 4;
const MULTICAST_PVS_R = 5;
const MULTICAST_ONE_U = 6;
const MULTICAST_ONE_R = 7;
const MULTICAST_INIT = 8;

/**
 * void(vector where, float to) multicast = #82 (EXT_CSQC): sends what
 * WriteByte and the rest wrote to MSG_MULTICAST to the clients `to` names,
 * and empties it.
 *
 * As Quakespasm-Spiked's `SV_Multicast`: the `_U` PVS form goes to the
 * private datagram of each client whose leaf the PVS of `where` sees, and the
 * `_R` one to its reliable message. `ALL` goes to `sv.datagram` and
 * `sv.reliableDatagram`, and so does PHS, which Quakespasm-Spiked does not
 * implement (a PHS message reaches every client, which costs bandwidth but
 * drops nothing a client could hear). `ONE_U` and `ONE_R` go to the client
 * `msg_entity` names.
 * @see Quakespasm-Spiked Quake/pr_ext.c SV_Multicast
 */
function pfMulticast(): void {
  const org = prGlobalVector(OFS_PARM0);
  let to = qFloatToInt(prGlobalFloat(OFS_PARM1));
  const sv = svServer();
  const buf = svMulticastBuffer();
  const msg = buf.data.subarray(0, buf.cursize);
  const clients = svs.clients;
  const n = svs.maxclients;

  if (to === MULTICAST_INIT && sv.state !== ss_loading) {
    // a message for the signon, and for the players already on
    szWrite(pfSignon(), msg, msg.length);
    to = MULTICAST_ALL_R;
  }

  switch (to) {
    case MULTICAST_INIT:
      szWrite(pfSignon(), msg, msg.length);
      break;
    case MULTICAST_ALL_U:
    case MULTICAST_PHS_U:
      szWrite(sv.datagram, msg, msg.length);
      break;
    case MULTICAST_ALL_R:
    case MULTICAST_PHS_R:
      szWrite(sv.reliableDatagram, msg, msg.length);
      break;
    case MULTICAST_PVS_R:
    case MULTICAST_PVS_U: {
      const pvs = sv.worldmodel === null ?
        null :
        modLeafPVS(modPointInLeaf(org, sv.worldmodel), sv.worldmodel);
      for (let i = 0; i < n; i++) {
        const client = clients[i];
        if (client.active === false || client.edict === null) continue;
        if (pvs !== null) {
          const cluster =
            modPointInLeaf(client.edict.v.origin, sv.worldmodel!) -
            1;
          // the world's own leaf is 0, which sees everything
          if (
            cluster >= 0 && (pvs[cluster >> 3] & (1 << (cluster & 7))) === 0
          ) {
            continue;
          }
        }
        szWrite(
          to === MULTICAST_PVS_R ? client.message : client.datagram,
          msg,
          msg.length,
        );
      }
      break;
    }
    case MULTICAST_ONE_U:
    case MULTICAST_ONE_R: {
      const ent = prBuiltinEdict(prGlobalStruct().msg_entity);
      const i = prNumForEdict(ent) - 1;
      if (i >= 0 && i < n && clients[i].active) {
        szWrite(
          to === MULTICAST_ONE_R ? clients[i].message : clients[i].datagram,
          msg,
          msg.length,
        );
      }
      break;
    }
  }
  buf.cursize = 0;
  buf.overflowed = false;
}

/** @see WinQuake/pr_cmds.c PF_WriteByte */
function pfWriteByte(): void {
  const dest = writeDest();
  if (dest) {
    const value = prGlobalFloat(OFS_PARM1) | 0;
    msgWriteByte(dest, value);
    svNoteIntermission(prGlobalFloat(OFS_PARM0) | 0, value);
  }
}

/**
 * Not in C. Remembers an intermission the progs sent (svc_intermission, or the
 * finale or cutscene), so that a guest whose place was held is shown it when
 * it comes back (svSendRejoinState). A byte straight after svc_cdtrack is its
 * track, not a message.
 */
let _lastDest = -1;
let _lastValue = -1;
function svNoteIntermission(dest: number, value: number): void {
  const afterTrack = _lastDest === dest && _lastValue === svc_cdtrack;
  _lastDest = dest;
  _lastValue = value;
  if (afterTrack) return;
  const kind = value === svc_intermission ?
    1 :
    value === svc_finale ?
    2 :
    value === svc_cutscene ?
    3 :
    0;
  if (kind === 0) return;
  if (dest === MSG_ALL) {
    for (let i = 0; i < svs.maxclients; i++) {
      const client = svs.clients[i];
      if (svClientPlays(client)) client.rejoinIntermission = kind;
    }
  } else if (dest === MSG_ONE) {
    const num = prNumForEdict(prBuiltinEdict(prGlobalStruct().msg_entity));
    if (num >= 1 && num <= svs.maxclients) {
      svs.clients[num - 1].rejoinIntermission = kind;
    }
  }
}

/** @see WinQuake/pr_cmds.c PF_WriteChar */
function pfWriteChar(): void {
  const dest = writeDest();
  if (dest) msgWriteChar(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteShort */
function pfWriteShort(): void {
  const dest = writeDest();
  if (dest) msgWriteShort(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteLong */
function pfWriteLong(): void {
  const dest = writeDest();
  if (dest) msgWriteLong(dest, prGlobalFloat(OFS_PARM1) | 0);
}

/** @see WinQuake/pr_cmds.c PF_WriteCoord */
function pfWriteCoord(): void {
  const dest = writeDest();
  if (dest) msgWriteCoord(dest, prGlobalFloat(OFS_PARM1));
}

/** @see WinQuake/pr_cmds.c PF_WriteAngle */
function pfWriteAngle(): void {
  const dest = writeDest();
  if (dest) msgWriteAngle(dest, prGlobalFloat(OFS_PARM1));
}

/** @see WinQuake/pr_cmds.c PF_WriteString */
function pfWriteString(): void {
  const dest = writeDest();
  // Ironwail localizes this too: svc_finale "$qc_finale_end"
  if (dest) msgWriteString(dest, locGetString(prGlobalString(OFS_PARM1)));
}

/** @see WinQuake/pr_cmds.c PF_WriteEntity */
function pfWriteEntity(): void {
  const dest = writeDest();
  if (dest) msgWriteShort(dest, prNumForEdict(prGlobalEdict(OFS_PARM1)));
}

/** @see WinQuake/pr_cmds.c PF_makestatic */
export function pfMakestatic(): void {
  const ent = prGlobalEdict(OFS_PARM0);

  //johnfitz -- don't send invisible static entities
  if (ent.alpha === ENTALPHA_ZERO) {
    edFree(ent);
    return;
  }
  //johnfitz

  // svc_spawnstatic2 with a short model index, a short frame and an alpha
  // byte (ICARO_BASELINE_BITS), PROTOCOL_ICARO's 4-byte coords, and when the
  // entity has them QuakeSpasm's scale (B_SCALE) and an emit effect
  // (B_EMITEFFECT), which come after the alpha
  const scale = svEntScale(ent);
  const emit = svEmitEffect(ent);
  svReserveSignonSpace(1 + 1 + 2 + 2 + 2 + 3 * (4 + 1) + 1 + 1 + 2);

  const signon = pfSignon();
  msgWriteByte(signon, svc_spawnstatic2);
  msgWriteByte(
    signon,
    ICARO_BASELINE_BITS | (scale !== ENTSCALE_DEFAULT ? B_SCALE : 0) |
      (emit !== 0 ? B_EMITEFFECT : 0),
  );
  msgWriteShort(signon, ent.v.modelindex | 0);
  msgWriteShort(signon, ent.v.frame | 0);
  msgWriteByte(signon, ent.v.colormap | 0);
  msgWriteByte(signon, ent.v.skin | 0);
  for (let i = 0; i < 3; i++) {
    msgWriteCoord(signon, ent.v.origin[i]);
    msgWriteAngle(signon, ent.v.angles[i]);
  }
  msgWriteByte(signon, ent.alpha); //johnfitz -- alpha
  if (scale !== ENTSCALE_DEFAULT) msgWriteByte(signon, scale);
  if (emit !== 0) msgWriteShort(signon, emit);

  // throw the entity away now
  edFree(ent);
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
export function pfSpawnFallback(ent: Edict, classname: string): boolean {
  const isStatic = classname === "misc_model" ||
    classname === "func_detail_illusionary";
  if (
    !isStatic && classname !== "func_detail" &&
    classname !== "func_detail_wall" && classname !== "func_detail_fence" &&
    classname !== "func_group"
  ) {
    return false;
  }

  const mdl = edFindFieldOffset("mdl");
  if (ent.v.model === 0 && mdl >= 0) {
    ent.v.model = ent._fieldAccessor.getInt32(mdl);
  }

  // Deviations: QSS and FTE give an entity with no model "*null", and a
  // missing model costs them a warning. Here such an entity is freed, as is
  // one naming a format the model loader would stop on (a map's .md3).
  const name = prGetString(ent.v.model);
  const mod = /^\*|\.(mdl|spr|bsp)$/i.test(name) ?
    modForName(name, false) :
    null;
  if (mod === null || (!isStatic && mod.type !== mod_brush)) {
    if (name !== "") conPrintf("%s: can't use model %s\n", classname, name);
    edFree(ent);
    return true;
  }

  if (isStatic && ent.v.angles[1] < 0) {
    ent.v.angles[1] = sysRandom() * 360; // as Arcane Dimensions
  }

  prSetGlobalInt(OFS_PARM0, ent.v.model);
  pfPrecacheModel();

  if (isStatic) {
    ent.v.modelindex = svModelIndex(name);
    prSetGlobalInt(OFS_PARM0, prEdictToProg(ent));
    pfMakestatic();
  } else {
    ent.v.solid = SOLID_BSP;
    ent.v.movetype = MOVETYPE_PUSH;
    prSetGlobalInt(OFS_PARM0, prEdictToProg(ent));
    prSetGlobalInt(OFS_PARM1, ent.v.model);
    pfSetmodel();
  }
  return true;
}

/** @see WinQuake/pr_cmds.c PF_setspawnparms */
function pfSetspawnparms(): void {
  const ent = prGlobalEdict(OFS_PARM0);
  const i = prNumForEdict(ent);
  if (i < 1 || i > svs.maxclients) {
    prRunError("Entity is not a client");
  }

  // copy spawn parms out of the Client
  const client = svs.clients[i - 1];
  for (let j = 0; j < 16; j++) { // NUM_SPAWN_PARMS = 16
    prGlobalStruct()[prParmKey(j)] = client.spawnParms[j];
  }
}

/** @see WinQuake/pr_cmds.c PF_changelevel */
function pfChangelevel(): void {
  // make sure we don't issue two changelevels
  if (svs.changelevelIssued) {
    return;
  }
  svs.changelevelIssued = true;

  let s = prGlobalString(OFS_PARM0);
  // Deviation: a server with a map list plays the next one, whatever map
  // QuakeC asks for when a match ends (with samelevel, the same one again)
  if (svs.mapRotation.length > 0) {
    svs.mapRotationIndex = (svs.mapRotationIndex + 1) % svs.mapRotation.length;
    s = svs.mapRotation[svs.mapRotationIndex];
  }
  cbufAddText("changelevel " + s + "\n");
}

// EXTENSION BUILT-INS
//
// Not in id's Quake. Ported from Ironwail's pr_cmds.c, with its builtin
// numbers but for #79 and #80 (Quakespasm-Spiked's; pr_extbuiltins), so that mods written for QuakeSpasm-family engines (Arcane
// Dimensions and others) load. Before these, any call past #78 ended the map
// with "Bad builtin call number".

// 2021 re-release: float() ex_finaleFinished. The KEX progs bind it by name
// (Ironwail numbers it #79, Quakespasm-Spiked doesn't; pr_extbuiltins).
/** @see QuakeSpasm Quake/pr_cmds.c PF_finalefinished */
function pfFinalefinished(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
}

// 2021 re-release update 3: float( entity playerEnt ) ex_CheckPlayerEXFlags.
// The KEX engine returns the player's PEF_CHANGEONLYNEW / PEF_CHANGENEVER
// weapon-switch preferences; Ironwail (pr_cmds.c PF_CheckPlayerEXFlags) has
// no such settings and returns 0, so pickups switch weapons as in id's QC.
/** @see QuakeSpasm Quake/pr_cmds.c PF_CheckPlayerEXFlags */
function pfCheckPlayerEXFlags(): void {
  prSetGlobalFloat(OFS_RETURN, 0);
}

// 2021 re-release update 3: float( float movedist, vector goal )
// ex_walkpathtogoal. The KEX engine paths monsters along its .nav graphs;
// Ironwail (pr_cmds.c PF_walkpathtogoal) returns 0 (PATH_ERROR), and the QC
// falls back to movetogoal.
/** @see QuakeSpasm Quake/pr_cmds.c PF_walkpathtogoal */
function pfWalkpathtogoal(): void {
  prSetGlobalFloat(OFS_RETURN, 0); // PATH_ERROR
}

/**
 * Ported from Ironwail's pr_cmds.c (2021 re-release builtin): plays a sound
 * that only the given client hears.
 *
 * localsound(clientent, sample)
 * @see QuakeSpasm Quake/pr_cmds.c PF_localsound
 */
function pfLocalsound(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  const sample = prGlobalString(OFS_PARM1);

  if (entnum < 1 || entnum > svs.maxclients) {
    conPrintf("tried to localsound to a non-client\n");
    return;
  }

  svLocalSound(svs.clients[entnum - 1], sample);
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
    const cvar = cvarFindVar(key);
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
        total = Math.fround(total + client.pingTimes[j]);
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
    case "csqcactive": // it has sent enablecsqc (csqc.ts)
      return client.csqcActive ? "1" : "0";
    default:
      return null;
  }
}

/**
 * string(entity e, string key) infokey = #80 (FTE_QC_INFOKEY): a serverinfo
 * key for `world`, a userinfo key for a player, or the null string.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_s
 * @see QW/server/pr_cmds.c PF_infokey
 */
function pfInfokey(): void {
  const r = infoKey(prGlobalEdictNum(OFS_PARM0), prGlobalString(OFS_PARM1));
  prSetGlobalInt(OFS_RETURN, r !== null ? prSetTempString(r) : 0);
}

/**
 * float(entity e, string key) infokeyf: infokey as a float (atof), 0 where
 * there is no key.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_infokey_f
 */
function pfInfokeyf(): void {
  const r = infoKey(prGlobalEdictNum(OFS_PARM0), prGlobalString(OFS_PARM1));
  const f = r !== null ? parseFloat(r) : 0; // C's atof
  prSetGlobalFloat(OFS_RETURN, Number.isNaN(f) ? 0 : f);
}

// The registrations live in server/state.ts, where svWriteStats reads them.

/** @see Ironwail Quake/pr_cmds.c PR_CustomStat */
function prCustomStat(idx: number, type: number): CustomStat | null {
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
  for (i = 0; i < svCustomstats.length; i++) {
    const stat = svCustomstats[i];
    if (
      stat.idx === idx && (stat.type === ev_string) === isString
    ) {
      break;
    }
  }
  if (i === svCustomstats.length) {
    svCustomstats.push({ idx: 0, type: 0, fld: 0 });
  }
  const stat = svCustomstats[i];
  stat.idx = idx;
  stat.type = type;
  stat.fld = 0;
  stat.glob = undefined;
  return stat;
}

/**
 * void(float num, float type, .__variant fld) clientstat = #232
 *
 * As in Ironwail, QuakeSpasm-Spiked and QuakeSpasm, ev_string is refused,
 * although Arcane Dimensions asks for string stats.
 * @see Ironwail Quake/pr_cmds.c PF_clientstat
 */
function pfClientstat(): void {
  const idx = qFloatToInt(prGlobalFloat(OFS_PARM0));
  const type = qFloatToInt(prGlobalFloat(OFS_PARM1));
  const fldofs = prGlobalInt(OFS_PARM2);
  const stat = prCustomStat(idx, type);
  if (stat === null) {
    return;
  }
  stat.fld = fldofs;
}

/**
 * void(float num, float type, string name) globalstat = #233 (EXT_CSQC_1):
 * a stat that reads the global `name`, the same for every client. A name the
 * progs has no global of registers nothing, as Quakespasm-Spiked's.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_globalstat
 */
function pfGlobalstat(): void {
  const idx = qFloatToInt(prGlobalFloat(OFS_PARM0));
  const type = qFloatToInt(prGlobalFloat(OFS_PARM1));
  const def = edFindGlobal(prGlobalString(OFS_PARM2));
  if (def === null) {
    return;
  }
  const stat = prCustomStat(idx, type);
  if (stat === null) {
    return;
  }
  stat.glob = def.ofs;
}

// server/client stuff

/**
 * void(entity e, string s) clientcommand = #440: runs s as if client e had
 * sent it.
 *
 * Ironwail's Cmd_ExecuteString runs only client commands for src_client.
 * Icaro's runs anything, and the server checks a client's commands against
 * id's list first (svClientCommandAllowed), so svExecuteUserCommand checks
 * the same list here, and sets hostClient to the client and back.
 * @see Ironwail Quake/pr_cmds.c PF_clientcommand
 */
function pfClientcommand(): void {
  const ed = prGlobalEdict(OFS_PARM0);
  const str = prGlobalString(OFS_PARM1);
  const i = prNumForEdict(ed) - 1;
  if (i >= 0 && i < svs.maxclients && svs.clients[i].active) {
    svExecuteUserCommand(svs.clients[i], str, true);
  } else {
    conPrintf("PF_clientcommand: not a client\n");
  }
}

/**
 * void(entity e, float colors) setcolors = #401 (DP_SV_SETCOLOR): a player's
 * shirt (bits 4-7) and trouser (bits 0-3) colours, and with a change, its team
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_setcolors
 * @see Quakespasm-Spiked Quake/cl_main.c SV_UpdateInfo
 */
function pfSetcolors(): void {
  const i = prGlobalEdictNum(OFS_PARM0) - 1;
  const colors = qFloatToInt(prGlobalFloat(OFS_PARM1)) & 255;
  if (i < 0 || i >= svs.maxclients) {
    conPrintf("tried to setcolor a non-client\n");
    return;
  }

  const client = svs.clients[i];
  if (client.colors === colors) return;
  client.colors = colors;
  prGlobalEdict(OFS_PARM0).v.team = (colors & 15) + 1;

  const datagram = svServer().reliableDatagram;
  msgWriteByte(datagram, svc_updatecolors);
  msgWriteByte(datagram, i);
  msgWriteByte(datagram, colors);
}

// Builtin dispatch table
// This matches the C pr_builtin[] array exactly

/** @see WinQuake/pr_cmds.c pr_builtin */
const prBuiltin = [
  pfFixme, // #0
  pfMakevectors, // void(entity e) makevectors = #1;
  pfSetorigin, // void(entity e, vector o) setorigin = #2;
  pfSetmodel, // void(entity e, string m) setmodel = #3;
  pfSetsize, // void(entity e, vector min, vector max) setsize = #4;
  pfFixme, // void(entity e, vector min, vector max) setabssize = #5;
  pfBreak, // void() break = #6;
  pfRandom, // float() random = #7;
  pfSound, // void(entity e, float chan, string samp) sound = #8;
  pfNormalize, // vector(vector v) normalize = #9;
  pfError, // void(string e) error = #10;
  pfObjerror, // void(string e) objerror = #11;
  pfVlen, // float(vector v) vlen = #12;
  pfVectoyaw, // float(vector v) vectoyaw = #13;
  pfSpawn, // entity() spawn = #14;
  pfRemove, // void(entity e) remove = #15;
  pfTraceline, // float(vector v1, vector v2, float tryents) traceline = #16;
  pfCheckclient, // entity() clientlist = #17;
  pfFind, // entity(entity start, .string fld, string match) find = #18;
  pfPrecacheSound, // void(string s) precache_sound = #19;
  pfPrecacheModel, // void(string s) precache_model = #20;
  pfStuffcmd, // void(entity client, string s) stuffcmd = #21;
  pfFindradius, // entity(vector org, float rad) findradius = #22;
  pfBprint, // void(string s) bprint = #23;
  pfSprint, // void(entity client, string s) sprint = #24;
  pfDprint, // void(string s) dprint = #25;
  pfFtos, // void(string s) ftos = #26;
  pfVtos, // void(string s) vtos = #27;
  pfCoredump, // #28
  pfTraceon, // #29
  pfTraceoff, // #30
  pfEprint, // void(entity e) debug print an entire entity = #31
  pfWalkmove, // float(float yaw, float dist) walkmove = #32
  pfFixme, // #33
  pfDroptofloor, // #34
  pfLightstyle, // #35
  pfRint, // #36
  pfFloor, // #37
  pfCeil, // #38
  pfFixme, // #39
  pfCheckbottom, // #40
  pfPointcontents, // #41
  pfFixme, // #42
  pfFabs, // #43
  pfAim, // #44
  pfCvar, // #45
  pfLocalcmd, // #46
  pfNextent, // #47
  pfParticle, // #48
  pfChangeyaw, // #49
  pfFixme, // #50
  pfVectoangles, // #51

  pfWriteByte, // #52
  pfWriteChar, // #53
  pfWriteShort, // #54
  pfWriteLong, // #55
  pfWriteCoord, // #56
  pfWriteAngle, // #57
  pfWriteString, // #58
  pfWriteEntity, // #59

  pfFixme, // #60 (Quake2: sin; set from prExtbuiltins)
  pfFixme, // #61 (Quake2: cos; set from prExtbuiltins)
  pfFixme, // #62 (Quake2: sqrt; set from prExtbuiltins)
  pfFixme, // #63 (Quake2: changepitch)
  pfFixme, // #64 (Quake2: TraceToss)
  pfFixme, // #65 (Quake2: etos; set from prExtbuiltins)
  pfFixme, // #66 (Quake2: WaterMove)

  svMoveToGoal, // #67
  pfPrecacheFile, // #68
  pfMakestatic, // #69

  pfChangelevel, // #70
  pfFixme, // #71

  pfCvarSet, // #72
  pfCenterprint, // #73

  pfAmbientsound, // #74

  pfPrecacheModel, // #75 precache_model2
  pfPrecacheSound, // #76 precache_sound2 is different only for qcc
  pfPrecacheFile, // #77

  pfSetspawnparms, // #78
];

// Names of id's builtins, for the name remap in prInitProgsBuiltins
// (Ironwail's pr_builtindefs). Index is the builtin number.
const prBuiltinNames = [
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
// order and with its numbers and extension tags (prExtnames; null for none).
// Number 0 means Ironwail gives it none: QuakeC declares it "= #0" and
// prInitProgsBuiltins binds it by name to a slot counting down from the top
// of the table, in this order. The CSQC-only rows (#316-#352) have no server
// builtin in Ironwail either, so they stay PF_Fixme: calling them is
// "unimplemented builtin", as there. #347 is Quakespasm-Spiked's server
// builtin as well (qc_overrides.ts).
/** A prExtbuiltins row: name, builtin, number (0: none), extension tag. */
type PrExtBuiltin = [
  name: string,
  func: Builtin,
  number: number,
  ext: string | null,
];

export const prExtbuiltins: PrExtBuiltin[] = [
  ["sin", pfSin, 60, "DP_QC_SINCOSSQRTPOW"], // float(float angle)
  ["cos", pfCos, 61, "DP_QC_SINCOSSQRTPOW"], // float(float angle)
  ["sqrt", pfSqrt, 62, "DP_QC_SINCOSSQRTPOW"], // float(float value)
  ["etos", pfEtos, 65, "DP_QC_ETOS"], // string(entity ent)
  // Deviation from Ironwail, which gives #79 and #80 to the 2021 re-release's
  // finaleFinished and localsound: Quakespasm-Spiked's numbers, as FTEQW's.
  // #79 is unassigned (pfFixme), #80 is infokey, and the re-release's
  // progs, which never call either by number, reach theirs by name (the
  // ex_* rows below). Their rows' slots count down as before.
  // @see Quakespasm-Spiked Quake/pr_ext.c extensionbuiltins
  ["infokey", pfInfokey, 80, null], // string(entity e, string key)
  ["stof", pfStof, 81, "FRIK_FILE"], // float(string)
  ["ex_centerprint", pfCenterprint, 0, null], // void(entity client, string s, ...)
  ["ex_bprint", pfBprint, 0, null], // void(string s, ...)
  ["ex_sprint", pfSprint, 0, null], // void(entity client, string s, ...)
  ["ex_finalefinished", pfFinalefinished, 0, null], // float()
  ["ex_CheckPlayerEXFlags", pfCheckPlayerEXFlags, 0, null], // float(entity playerEnt)
  ["ex_walkpathtogoal", pfWalkpathtogoal, 0, null], // float(float movedist, vector goal)
  ["ex_localsound", pfLocalsound, 0, null], // void(entity client, string sample)
  ["min", pfMin, 94, "DP_QC_MINMAXBOUND"], // float(float a, float b, ...)
  ["max", pfMax, 95, "DP_QC_MINMAXBOUND"], // float(float a, float b, ...)
  ["bound", pfBound, 96, "DP_QC_MINMAXBOUND"], // float(float minimum, float val, float maximum)
  ["pow", pfPow, 97, "DP_QC_SINCOSSQRTPOW"], // float(float value, float exp)
  ["checkextension", pfCheckextension, 99, null], // float(string extname)
  ["fopen", pfFopen, 110, "FRIK_FILE"], // float(string filename, float mode)
  ["fclose", pfFclose, 111, "FRIK_FILE"], // void(float fhandle)
  ["fgets", pfFgets, 112, "FRIK_FILE"], // string(float fhandle)
  ["fputs", pfFputs, 113, "FRIK_FILE"], // void(float fhandle, string s, ...)
  ["strlen", pfStrlen, 114, "FRIK_FILE"], // float(string s)
  ["strcat", pfStrcat, 115, "FRIK_FILE"], // string(string s1, ...)
  ["substring", pfSubstring, 116, "FRIK_FILE"], // string(string s, float start, float length)
  ["stov", pfStov, 117, "FRIK_FILE"], // vector(string s)
  ["strzone", pfStrzone, 118, "FRIK_FILE"], // string(string s, ...)
  ["strunzone", pfStrunzone, 119, "FRIK_FILE"], // void(string s)
  ["str2chr", pfStr2chr, 222, "FTE_STRINGS"], // float(string str, float index)
  ["chr2str", pfChr2str, 223, "FTE_STRINGS"], // string(float chr, ...)
  ["strconv", pfStrconv, 224, "FTE_STRINGS"], // string(float ccase, float redalpha, float redchars, string str, ...)
  ["clientstat", pfClientstat, 232, null], // void(float num, float type, .__variant fld)
  ["globalstat", pfGlobalstat, 233, null], // void(float num, float type, string name)
  ["multicast", pfMulticast, 82, null], // void(vector where, float to)
  ["mod", pfMod, 245, null], // float(float a, float n)
  ["ftoi", pfFtoi, 0, null], // int(float)
  ["itof", pfItof, 0, null], // float(int)
  ["checkcommand", pfCheckcommand, 294, "FTE_QC_CHECKCOMMAND"], // float(string name)
  ["iscachedpic", pfFixme, 316, null],
  ["precache_pic", pfFixme, 317, null],
  ["drawgetimagesize", pfFixme, 318, null],
  ["drawcharacter", pfFixme, 320, null],
  ["drawrawstring", pfFixme, 321, null],
  ["drawpic", pfFixme, 322, null],
  ["drawfill", pfFixme, 323, null],
  ["drawsetcliparea", pfFixme, 324, null],
  ["drawresetcliparea", pfFixme, 325, null],
  ["drawstring", pfFixme, 326, null],
  ["stringwidth", pfFixme, 327, null],
  ["drawsubpic", pfFixme, 328, null],
  ["getstati", pfFixme, 330, null],
  ["getstatf", pfFixme, 331, null],
  ["getstats", pfFixme, 332, null],
  ["runstandardplayerphysics", pfRunstandardplayerphysics, 347, null], // void(entity e)
  ["getplayerkeyvalue", pfFixme, 348, null],
  ["getplayerkeyfloat", pfFixme, 0, null],
  ["registercommand", pfFixme, 352, null],
  ["vectorvectors", pfVectorvectors, 432, "DP_QC_VECTORVECTORS"], // void(vector dir)
  ["setcolors", pfSetcolors, 401, null], // void(entity e, float colors)
  ["getsurfacenumpoints", pfGetsurfacenumpoints, 434, null], // float(entity e, float s)
  ["getsurfacepoint", pfGetsurfacepoint, 435, null], // vector(entity e, float s, float n)
  ["getsurfacenormal", pfGetsurfacenormal, 436, null], // vector(entity e, float s)
  ["getsurfacetexture", pfGetsurfacetexture, 437, null], // string(entity e, float s)
  ["getsurfacenearpoint", pfGetsurfacenearpoint, 438, null], // float(entity e, vector p)
  ["getsurfaceclippedpoint", pfGetsurfaceclippedpoint, 439, null], // vector(entity e, float s, vector p)
  ["clientcommand", pfClientcommand, 440, "KRIMZON_SV_PARSECLIENTCOMMAND"], // void(entity e, string s)
  ["tokenize", pfTokenize, 441, "KRIMZON_SV_PARSECLIENTCOMMAND"], // float(string s)
  ["argv", pfArgV, 442, "KRIMZON_SV_PARSECLIENTCOMMAND"], // string(float n)
  ["argc", pfArgC, 0, null], // float()
  ["asin", pfAsin, 471, "DP_QC_ASINACOSATANATAN2TAN"], // float(float s)
  ["acos", pfAcos, 472, "DP_QC_ASINACOSATANATAN2TAN"], // float(float c)
  ["atan", pfAtan, 473, "DP_QC_ASINACOSATANATAN2TAN"], // float(float t)
  ["atan2", pfAtan2, 474, "DP_QC_ASINACOSATANATAN2TAN"], // float(float c, float s)
  ["tan", pfTan, 475, "DP_QC_ASINACOSATANATAN2TAN"], // float(float a)
  ["te_particlerain", pfTeParticlerain, 409, null], // void(vector min, vector max, vector vel, float count, float color)
  ["te_particlesnow", pfTeParticlesnow, 410, null], // void(vector min, vector max, vector vel, float count, float color)
  ["particleeffectnum", pfParticleeffectnum, 335, null], // float(string effectname)
  ["trailparticles", pfTrailparticles, 336, null], // void(float effectnum, entity ent, vector start, vector end)
  ["pointparticles", pfPointparticles, 337, null], // void(float effectnum, vector origin, optional vector dir, optional float count)
  ["tokenize_console", pfTokenizeConsole, 514, "DP_QC_TOKENIZE_CONSOLE"], // float(string str)
  ["sprintf", pfSprintf, 627, "DP_QC_SPRINTF"], // string(string fmt, ...)
  // Quakespasm-Spiked, numberless: last, so the slots above keep Ironwail's
  ["infokeyf", pfInfokeyf, 0, null], // float(entity e, string key)
  // Quakespasm-Spiked's string, cvar and maths extensions (its numbers);
  // crossproduct is numberless, so it stays after infokeyf
  ["tracetoss", pfTracetoss, 64, null], // void(entity ent, entity ignore)
  ["randomvec", pfRandomvec, 91, null], // vector()
  ["anglemod", pfAnglemod, 102, null], // float(float value)
  ["strstrofs", pfStrstrofs, 221, "FTE_STRINGS"], // float(string s, string sub, ...)
  ["strpad", pfStrpad, 225, "FTE_STRINGS"], // string(float pad, string s, ...)
  ["infoadd", pfInfoadd, 226, "FTE_STRINGS"], // string(string old, string key, string value, ...)
  ["infoget", pfInfoget, 227, "FTE_STRINGS"], // string(string info, string key)
  ["strncmp", pfStrncmp, 228, "FTE_STRINGS"], // float(string s1, string s2, ...)
  ["strcasecmp", pfStrncasecmp, 229, "FTE_STRINGS"], // float(string s1, string s2)
  ["strncasecmp", pfStrncasecmp, 230, "FTE_STRINGS"], // float(string s1, string s2, float len, ...)
  ["stoi", pfStoi, 259, null], // int(string s)
  ["itos", pfItos, 260, null], // string(int i)
  ["stoh", pfStoh, 261, null], // int(string s)
  ["htos", pfHtos, 262, null], // string(int i)
  ["print", pfPrint, 339, null], // void(string s, ...)
  ["cvar_string", pfCvarString, 448, null], // string(string cvarname)
  ["strlennocol", pfStrlennocol, 476, null], // float(string s)
  ["strdecolorize", pfStrdecolorize, 477, null], // string(string s)
  ["strftime", pfStrftime, 478, "DP_QC_STRFTIME"], // string(float uselocaltime, string format, ...)
  ["tokenizebyseparator", pfTokenizebyseparator, 479, null], // float(string s, string sep, ...)
  ["strtolower", pfStrtolower, 480, "DP_QC_STRING_CASE_FUNCTIONS"], // string(string s)
  ["strtoupper", pfStrtoupper, 481, "DP_QC_STRING_CASE_FUNCTIONS"], // string(string s)
  ["cvar_defstring", pfCvarDefstring, 482, null], // string(string cvarname)
  ["strreplace", pfStrreplace, 484, null], // string(string search, string replace, string s)
  ["strireplace", pfStrireplace, 485, null], // string(string search, string replace, string s)
  ["cvar_type", pfCvarType, 495, null], // float(string cvarname)
  ["crossproduct", pfCrossproduct, 0, null], // vector(vector v1, vector v2)
  ["fork", pfFork, 210, null], // float(optional float sleeptime)
  ["abort", pfAbort, 211, null], // void(optional __variant ret)
  ["sleep", pfSleep, 212, null], // void(float sleeptime)
  ["memalloc", pfMemalloc, 384, null], // __variant*(int size)
  ["memfree", pfMemfree, 385, null], // void(__variant *ptr)
  ["memcpy", pfMemcpy, 386, null], // void(__variant *dst, __variant *src, int size)
  ["memfill8", pfMemfill8, 387, null], // void(__variant *dst, int val, int size)
  ["memgetval", pfMemgetval, 388, null], // __variant(__variant *dst, float ofs)
  ["memsetval", pfMemsetval, 389, null], // void(__variant *dst, float ofs, __variant val)
  ["memptradd", pfMemptradd, 390, null], // __variant*(__variant *base, int ofs)
];

// Ironwail's MAX_BUILTINS. Every slot is filled (PF_Fixme where nothing is
// ported), so an unported extension number is "unimplemented builtin" when
// called, not "Bad builtin call number" when reached.

// name -> builtin number, for every builtin (id's and the extensions)
const prBuiltinNumbers = new Map<string, number>();

const prBuiltinTable = (function () {
  const table = new Array(MAX_BUILTINS).fill(pfFixme);
  for (let i = 0; i < prBuiltin.length; i++) {
    table[i] = prBuiltin[i];
    if (prBuiltinNames[i]) {
      prBuiltinNumbers.set(prBuiltinNames[i]!, i); // checked above
    }
  }

  // as Ironwail, numberless builtins count down from MAX_BUILTINS - 2
  let next = MAX_BUILTINS - 2;
  for (const [name, func, number] of prExtbuiltins) {
    const n = number !== 0 ? number : next--;
    table[n] = func;
    prBuiltinNumbers.set(name, n);
  }

  // Deliberate deviation from Ironwail: the re-release progs declare
  // "finaleFinished = #0:ex_finaleFinished" (capital F), but Ironwail
  // registers "ex_finalefinished", and the name match is case-sensitive.
  // Unbound, the "= #0" function returns 0 anyway; bind the progs' name
  // to the same slot so it reaches pfFinalefinished. Not a table row, so
  // the numberless slots above keep Ironwail's numbers.
  prBuiltinNumbers.set(
    "ex_finaleFinished",
    prBuiltinNumbers.get("ex_finalefinished")!, // a prExtbuiltins row
  );

  return table;
})();

/**
 * Called by prLoadProgs once the server's progs is parsed. Mirrors the second
 * half of Ironwail's PR_InitBuiltins: a function declared "= #0" (no
 * statements, parms or locals) is bound by name to the builtin with that name.
 * Also resets the state the extension builtins keep per progs: tokens and the
 * clientstat registrations.
 */
export function prInitProgsBuiltins(): void {
  for (let i = 0; i < qcvm.prFunctions.length; i++) {
    const func = qcvm.prFunctions[i];
    if (
      func.firstStatement !== 0 || func.parmStart !== 0 || func.locals !== 0
    ) {
      continue;
    }

    const number = prBuiltinNumbers.get(prGetString(func.sName));
    if (number !== undefined) {
      func.firstStatement = -number;
    }
  }

  prClearQCTokens();
  svCustomstats.length = 0;
  prCloseFiles(svQcvm);
}

/**
 * Registers the builtin function table. Called during prInit.
 * @see Ironwail Quake/pr_edict.c PR_InitBuiltins
 */
export function prInitBuiltins(): void {
  qcvm.prBuiltins = prBuiltinTable;
  qcvm.prNumbuiltins = MAX_BUILTINS;
}

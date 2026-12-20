// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; QW/server/sv_user.c
// server code for moving users

import { joinLog } from "../platform/join_log.ts";
import { sysError, sysPrintf } from "../platform/sys.ts";
import { svMoveInto } from "../sim/world.ts";
import { MOVE_NOMONSTERS, Trace } from "../sim/trace.ts";
import {
  ANTILAG_NONE,
  svAntilagBegin,
  svAntilagClampViewtime,
  svAntilagEnd,
  svAntilagNoteAck,
} from "./antilag.ts";
import { svCsqcAck } from "./csqc.ts";
import { svTeleportTurn } from "./teleport.ts";
import {
  cbufInsertText,
  cmdClientNames,
  cmdExecuteString,
} from "../console/cmd.ts";
import { srcClient } from "../console/cmd_state.ts";
import { netGetMessage } from "../net/driver.ts";
import { vCalcRoll as _vCalcRoll } from "../sim/view_roll.ts";
import {
  nqAccelerate,
  nqAirAccelerate,
  nqDropPunchAngle,
  nqFriction,
  nqFrictionProbe,
  nqNoclipMove,
  nqWaterMove,
  nqWishVelocity,
} from "../sim/nq_move.ts";
import {
  clc_delta,
  clc_disconnect,
  clc_icaro_ext,
  clc_move,
  CLC_MOVE_BACKUP,
  clc_nop,
  clc_stringcmd,
  clcfte_qcrequest,
  ICARO_EXT_CSDOWNLOAD,
  ICARO_EXT_PACKET,
  ICARO_PACKET_BURST,
  ICARO_PACKET_MAX,
  ICARO_PACKET_RATE,
  QCREQUEST_ARGS,
  QCREQUEST_UINT32,
} from "../net/protocol/protocol_defs.ts";
import { conDPrintf } from "../console/print.ts";
import {
  msgBeginReading,
  msgReadAngle16,
  msgReadByte,
  msgReadChar,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
  msgState,
} from "../net/msg_read.ts";
import {
  M_PI,
  vec3Origin,
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorMA,
} from "../sim/mathlib.ts";
import { ON_EPSILON, PITCH, ROLL, YAW } from "../sim/limits.ts";
import {
  svMoveInto as svMoveSeamInto,
  svPhysicsClientStep,
  svPlayerPostThink,
} from "./physics.ts";
import { moveSteps } from "../sim/pmove/move_steps.ts";
import { svPmoveEligible } from "./pmove_driver.ts";
import {
  svInputStep,
  svRunClientCommandStep,
  svRunPlayerPhysics,
} from "./qc_overrides.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_string,
  ev_vector,
  ev_void,
  OFS_PARM0,
  OFS_RETURN,
} from "../vm/opcodes.ts";
import {
  CLIENT_COMMAND_SIZE,
  edFindFunctionIndex,
  prExtfields,
  prExtfuncs,
} from "../vm/edict.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import {
  type Edict,
  prEdictNum,
  prEdictToProg,
  prGlobalFloat,
  prGlobalStruct,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
  qcvm,
} from "../vm/progs.ts";
import type { Client } from "./state.ts";
import { svClientPrintf } from "./messages.ts";
import {
  CSDOWNLOAD_NONE,
  CSDOWNLOAD_REFUSE,
  NUM_PING_TIMES,
  sv,
  SV_MOVE_FLOOD_BURST,
  SV_MOVE_FLOOD_RATE,
  svClientPlays,
  svs,
  svUser,
} from "./state.ts";
import {
  FL_ONGROUND,
  FL_WATERJUMP,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import { netState } from "../net/globals.ts";
import {
  pm_bunnyspeedcap,
  sv_accelerate,
  sv_altnoclip,
  sv_edgefriction,
  sv_friction,
  sv_idealpitchscale,
  sv_maxspeed,
  sv_stopspeed,
} from "../sim/server_cvars.ts";

/** What a client's message handling calls out to; src/wire/server.ts installs it. */
export interface PlayerDeps {
  /** host.c in C, client_drop.ts here: drops host_client */
  svDropClient(
    client: Client,
    crash: boolean,
    reason?: string,
    hold?: boolean | "silent",
  ): void;
  /** the local player's client, wherever it runs */
  localClient(): { readonly inGame: boolean };
}

export const playerDeps: PlayerDeps = {
  svDropClient: () => sysError("SV_DropClient: not registered"),
  localClient: () => sysError("LocalClient: not registered"),
};

/** Fills playerDeps; the wiring calls it (src/wire/server.ts). */
export function playerInstall(deps: PlayerDeps): void {
  Object.assign(playerDeps, deps);
}

// C's movement functions read the globals host_client and sv_player; here
// they take the client or its edict, as QuakeWorld's server passes the client.
// SV_RunClients still sets sv_player, which C reads where it isn't the moving
// edict: svWalkMove's waterjump test, and svSetIdealPitch for
// svWriteClientdataToMessage. A client's commands get theirs as the command
// context's client (svExecuteUserCommand), not a global.

const MAX_FORWARD = 6;

// module-level state (matching C static/global variables)
const wishdir = new Float32Array(3);
let wishspeed = 0;

// Cached buffers to avoid per-frame allocations (Golden Rule #4)
const _idealpitchZ = new Float32Array(MAX_FORWARD);
const _idealpitchTop = new Float32Array(3);
const _idealpitchBottom = new Float32Array(3);
const _idealpitchTrace = new Trace();
const _userfrictionTrace = new Trace();
const _airmoveWishvel = new Float32Array(3);
const _clientthinkVAngle = new Float32Array(3);
const _userfrictionStart = new Float32Array(3);
const _userfrictionStop = new Float32Array(3);

// world. C's unchecked float * globals: SV_ClientThink sets them before any
// move function reads them.
let angles: Float32Array = null!; // float *
let origin: Float32Array = null!; // float *
let velocity: Float32Array = null!; // float *

// qboolean in C: SV_ClientThink stores flags & FL_ONGROUND
let onground: boolean | number = false;

let cmd: Client["cmd"] = { forwardmove: 0, sidemove: 0, upmove: 0 };

// The roll a client's view gets (view_roll.ts), a call target tests stub
// (SV_User_TestHooks). In C it is a plain call; production binds it once, here.
let vCalcRoll = _vCalcRoll;

/** The call targets svUserTestHooks can replace. */
interface SvUserHooks {
  vCalcRoll?: typeof _vCalcRoll;
}

/**
 * Test-only: replaces vCalcRoll and returns the one it replaced, for the test
 * to pass back in its finally. Production code never calls it.
 */
export function svUserTestHooks(
  hooks: SvUserHooks,
): SvUserHooks {
  const prev: SvUserHooks = {};
  if (hooks.vCalcRoll !== undefined) {
    prev.vCalcRoll = vCalcRoll;
    vCalcRoll = hooks.vCalcRoll;
  }
  return prev;
}

/**
 * Whether s begins with the command word name, in any case: what follows must
 * end the word as comParse would
 */
function svCommandIs(s: string, name: string): boolean {
  if (!qStrncasecmp(s, name, name.length)) return false;
  return s.length === name.length || s.charCodeAt(name.length) <= 32 ||
    "{}()':".includes(s[name.length]);
}

/** @see WinQuake/common.c Q_strncasecmp */
function qStrncasecmp(s1: string, s2: string, n: number): boolean {
  return s1.substring(0, n).toLowerCase() === s2.substring(0, n).toLowerCase();
}

/**
 * The commands a client may send (id's list in svReadClientMessage). Also
 * checked by pfClientcommand, which runs a command as if a client had sent
 * it. Web-only: the list is the commands registered with the CLIENT_OK flag
 * (platform/trust.ts). Deliberate deviation: id matches each name as a
 * prefix, so "sayfoo" passed on say's flag and a command that merely started
 * with a listed name would have too (#294); here the whole word must match,
 * in any case. hostInit and game_server.ts register them before netInit,
 * so before any client message.
 */
export function svClientCommandAllowed(s: string): boolean {
  const names = cmdClientNames();
  for (let i = 0; i < names.length; i++) {
    if (svCommandIs(s, names[i])) return true;
  }

  // id's list also names ban (net_dgrm.c NET_Ban_f, built with BAN_TEST),
  // which this port doesn't register, so no command carries its flag. Kept
  // as id had it: a client's "ban..." line passes here, and cmdExecuteString
  // then finds no command and, for srcClient, runs no alias or cvar
  // (QuakeSpasm).
  return svCommandIs(s, "ban");
}

/**
 * sv_user.c SV_ReadClientMessage (Ironwail): a progs with SV_ParseClientCommand
 * gets a client's command in place of the engine, and runs what it wants run
 * with clientcommand. spawn, begin and prespawn stay the engine's, so that a
 * client can always join. Returns whether the progs got s.
 */
function svQCParseClientCommand(client: Client, s: string): boolean {
  const fnum = prExtfuncs.SV_ParseClientCommand;
  if (
    fnum === 0 || qStrncasecmp(s, "spawn", 5) ||
    qStrncasecmp(s, "begin", 5) || qStrncasecmp(s, "prespawn", 8)
  ) {
    return false;
  }

  const ofs = prExtfuncs.clientCommand;
  const data = qcvm.prStringsData;
  const length = Math.min(s.length, CLIENT_COMMAND_SIZE - 1);
  for (let i = 0; i < length; i++) {
    data[ofs + i] = s.charCodeAt(i) & 0xff;
  }
  data[ofs + length] = 0;

  prSetGlobalInt(OFS_PARM0, ofs);
  prGlobalStruct().time = sv.time;
  prGlobalStruct().self = prEdictToProg(client.edict!);
  prExecuteProgram(fnum);
  return true;
}

/**
 * clcfte_qcrequest, the client program's sendevent: reads up to seven typed
 * arguments and an event name, and runs the progs' CSEv_<name>_<types> with
 * the client's player as self (CSEv_<name> with none). False when the message
 * is bad, which drops the client; an event the progs has no function for is
 * a line printed to the client. Only a spawned client's event runs.
 * Deviations: the 64-bit and double types QSS reads are a bad message here,
 * the VM having none, and a bad entity number is the world as in QSS.
 * @see Quakespasm-Spiked Quake/sv_user.c SV_ReadQCRequest
 */
export function svReadQcRequest(client: Client): boolean {
  const types: string[] = [];
  // the arguments go to the parms as read; a client that is not spawned
  // has its event read and dropped, so the stream stays in step
  const run = client.spawned === true && client.edict !== null;
  const numEdicts = sv.numEdicts;
  for (let i = 0;;) {
    const ev = msgReadByte();
    if ((msgState.msgBadRead as boolean) === true) return false;
    if (ev === ev_void) break;
    if (i >= QCREQUEST_ARGS) return false; // more than there is room for
    const ofs = OFS_PARM0 + i * 3;
    switch (ev) {
      case ev_float:
        types.push("f");
        if (run) prSetGlobalFloat(ofs, msgReadFloat());
        else msgReadFloat();
        break;
      case ev_vector:
        types.push("v");
        for (let c = 0; c < 3; c++) {
          const value = msgReadFloat();
          if (run) prSetGlobalFloat(ofs + c, value);
        }
        break;
      case ev_ext_integer:
      case QCREQUEST_UINT32: {
        types.push(ev === ev_ext_integer ? "i" : "u");
        const value = msgReadLong();
        if (run) prSetGlobalInt(ofs, value);
        break;
      }
      case ev_string: {
        types.push("s");
        const value = msgReadString();
        if (run) prSetGlobalInt(ofs, prSetTempString(value));
        break;
      }
      case ev_entity: {
        types.push("e");
        let e = msgReadShort() & 0xffff;
        if (e >= numEdicts) e = 0;
        if (run) prSetGlobalInt(ofs, prEdictToProg(prEdictNum(e)));
        break;
      }
      default:
        return false; // a type this VM has no value for
    }
    i++;
  }
  const name = msgReadString();
  if (msgState.msgBadRead === true) return false;
  if (run === false) return true;

  const fname = types.length > 0 ?
    "CSEv_" + name + "_" + types.join("") :
    "CSEv_" + name;
  const fnum = edFindFunctionIndex(fname);
  if (fnum <= 0) {
    svClientPrintf(client, 'qcrequest "%s" not supported\n', fname);
    return true;
  }
  prGlobalStruct().time = sv.time;
  prGlobalStruct().self = prEdictToProg(client.edict!);
  prExecuteProgram(fnum);
  return true;
}

/** @see WinQuake/sv_user.c SV_SetIdealPitch */
export function svSetIdealPitch(ent: Edict): void {
  // Use cached buffers instead of allocating per-call
  const z = _idealpitchZ;
  const top = _idealpitchTop;
  const bottom = _idealpitchBottom;

  if (!((ent.v.flags | 0) & FL_ONGROUND)) {
    return;
  }

  const angleval = ent.v.angles[YAW] * M_PI * 2 / 360;
  const sinval = Math.sin(angleval);
  const cosval = Math.cos(angleval);

  for (let i = 0; i < MAX_FORWARD; i++) {
    top[0] = ent.v.origin[0] + cosval * (i + 3) * 12;
    top[1] = ent.v.origin[1] + sinval * (i + 3) * 12;
    top[2] = ent.v.origin[2] +
      ent.v.view_ofs[2];

    bottom[0] = top[0];
    bottom[1] = top[1];
    bottom[2] = top[2] - 160;

    const tr = svMoveSeamInto(
      sv.world,
      top,
      vec3Origin,
      vec3Origin,
      bottom,
      MOVE_NOMONSTERS,
      ent,
      _idealpitchTrace,
    );
    if (tr.allsolid) {
      return; // looking at a wall, leave ideal the way is was
    }

    if (tr.fraction === 1) {
      return; // near a dropoff
    }

    z[i] = top[2] + tr.fraction * (bottom[2] - top[2]);
  }

  let dir = 0;
  let steps = 0;
  for (let j = 1; j < MAX_FORWARD; j++) {
    // C declares step and dir as int, so each height step is truncated
    const step = (z[j] - z[j - 1]) | 0;
    if (step > -ON_EPSILON && step < ON_EPSILON) {
      continue;
    }

    if (dir && (step - dir > ON_EPSILON || step - dir < -ON_EPSILON)) {
      return; // mixed changes
    }

    steps++;
    dir = step;
  }

  if (dir === 0) {
    ent.v.idealpitch = 0;
    return;
  }

  if (steps < 2) {
    return;
  }
  ent.v.idealpitch = -dir * sv_idealpitchscale.value;
}

/** @see WinQuake/sv_user.c SV_UserFriction */
export function svUserFriction(ent: Edict): void {
  const start = _userfrictionStart;
  const stop = _userfrictionStop;
  const speed = nqFrictionProbe(origin, velocity, ent.v.mins[2], start, stop);
  if (speed === 0) {
    return;
  }

  const trace = svMoveSeamInto(
    sv.world,
    start,
    vec3Origin,
    vec3Origin,
    stop,
    MOVE_NOMONSTERS,
    ent,
    _userfrictionTrace,
  );

  nqFriction(
    velocity,
    speed,
    trace.fraction === 1.0,
    sv_friction.value,
    sv_edgefriction.value,
    sv_stopspeed.value,
    hostTiming.hostFrametime,
  );
}

/** @see WinQuake/sv_user.c SV_WaterMove */
export function svWaterMove(ent: Edict, onladder = false): void {
  nqWaterMove(
    velocity,
    ent.v.v_angle,
    cmd.forwardmove,
    cmd.sidemove,
    cmd.upmove,
    onladder,
    ent.v.button2 !== 0,
    sv_maxspeed.value,
    sv_friction.value,
    sv_accelerate.value,
    hostTiming.hostFrametime,
  );
}

/** @see WinQuake/sv_user.c SV_WaterJump */
function svWaterJump(ent: Edict): void {
  if (
    sv.time > ent.v.teleport_time ||
    ent.v.waterlevel === 0
  ) {
    ent.v.flags = (ent.v.flags | 0) &
      ~FL_WATERJUMP;
    ent.v.teleport_time = 0;
  }

  ent.v.velocity[0] = ent.v.movedir[0];
  ent.v.velocity[1] = ent.v.movedir[1];
}

/** @see WinQuake/sv_user.c SV_AirMove */
export function svAirMove(ent: Edict): void {
  // Use cached buffer instead of allocating per-call
  const wishvel = _airmoveWishvel;
  // Not in id's: bug #5, see nq_move.ts capAcceleratedSpeed
  const speedcap = pm_bunnyspeedcap.value > 0 ?
    sv_maxspeed.value * pm_bunnyspeedcap.value :
    Infinity;

  wishspeed = nqWishVelocity(
    ent.v.angles,
    cmd.forwardmove,
    cmd.sidemove,
    cmd.upmove,
    sv.time < ent.v.teleport_time, // don't let you back into teleporter
    (ent.v.movetype | 0) === MOVETYPE_WALK,
    sv_maxspeed.value,
    wishvel,
    wishdir,
  );

  if (ent.v.movetype === MOVETYPE_NOCLIP) {
    // noclip
    vectorCopy(wishvel, velocity);
  } else if (onground) {
    svUserFriction(ent);
    nqAccelerate(
      velocity,
      wishdir,
      wishspeed,
      sv_accelerate.value,
      hostTiming.hostFrametime,
    );
  } else {
    // not on ground, so little effect on velocity
    nqAirAccelerate(
      velocity,
      wishvel,
      wishspeed,
      sv_accelerate.value,
      hostTiming.hostFrametime,
      speedcap,
    );
  }
}

/**
 * the move fields specify an intended velocity in pix/sec
 * the angle fields specify an exact angular motion in degrees
 * @see WinQuake/sv_user.c SV_ClientThink
 * @see FTEQW engine/server/sv_user.c SV_ClientThink
 */
export function svClientThink(client: Client, accelerate = true): void {
  const ent = client.edict!;
  // FTEQW: a progs' SV_PlayerPhysics replaces all of it, unless the progs
  // moves its players itself (SV_RunClientCommand)
  if (
    prExtfuncs.SV_PlayerPhysics !== 0 && prExtfuncs.SV_RunClientCommand === 0
  ) {
    svRunPlayerPhysics(client);
    return;
  }
  // Use cached buffer instead of allocating per-call
  const v_angle = _clientthinkVAngle;

  if (ent.v.movetype === MOVETYPE_NONE) {
    return;
  }

  onground = (ent.v.flags | 0) & FL_ONGROUND;

  origin = ent.v.origin;
  velocity = ent.v.velocity;

  nqDropPunchAngle(ent.v.punchangle, hostTiming.hostFrametime);

  // if dead, behave differently
  if (ent.v.health <= 0) {
    return;
  }

  // angles
  // show 1/3 the pitch angle and all the roll angle
  cmd = client.cmd;
  angles = ent.v.angles;

  vectorAdd(
    ent.v.v_angle,
    ent.v.punchangle,
    v_angle,
  );
  angles[ROLL] = vCalcRoll(
    ent.v.angles,
    ent.v.velocity,
  ) *
    4;
  if (ent.v.fixangle === 0) {
    angles[PITCH] = -v_angle[PITCH] / 3;
    angles[YAW] = v_angle[YAW];
  }

  // a pmove step: playerMove accelerates, after PlayerPreThink
  if (!accelerate) {
    return;
  }

  if ((ent.v.flags | 0) & FL_WATERJUMP) {
    svWaterJump(ent);
    return;
  }

  // walk
  //
  // johnfitz -- alternate noclip
  if (
    ent.v.movetype === MOVETYPE_NOCLIP &&
    sv_altnoclip.value !== 0
  ) {
    // johnfitz SV_NoclipMove
    nqNoclipMove(
      velocity,
      ent.v.v_angle,
      cmd.forwardmove,
      cmd.sidemove,
      cmd.upmove,
      sv_maxspeed.value,
    );
    return;
  }

  if (
    (ent.v.waterlevel >= 2 || client.onladder === true) &&
    (ent.v.movetype !== MOVETYPE_NOCLIP)
  ) {
    svWaterMove(ent, client.onladder === true);
    return;
  }

  svAirMove(ent);
}

/**
 * A token bucket's tokens at `now`: `tokens` at `last`, plus `rate` a second,
 * up to `burst`. Not in C.
 */
function svBucketRefill(
  tokens: number,
  last: number,
  now: number,
  rate: number,
  burst: number,
): number {
  return Math.min(tokens + Math.max(0, now - last) * rate, burst);
}

/**
 * The move flood limit (server/state.ts SV_MOVE_FLOOD_RATE): takes one move from the
 * client's bucket at `now`, or returns false if it is empty. Not in C.
 */
export function svMoveAllowed(client: Client, now: number): boolean {
  client.moveTokens = svBucketRefill(
    client.moveTokens,
    client.moveTime,
    now,
    SV_MOVE_FLOOD_RATE,
    SV_MOVE_FLOOD_BURST,
  );
  client.moveTime = now;
  if (client.moveTokens < 1) return false;
  client.moveTokens--;
  return true;
}

// PROTOCOL_ICARO revision 5 (not in C): each clc_move carries up to
// CLC_MOVE_BACKUP moves, oldest first, with their lengths, and the server runs
// every new one on its own as it reads it, as QW's SV_ExecuteClientMessage and
// SV_RunCmd do (QW/server/sv_user.c), instead of WinQuake's one SV_ClientThink
// and svPhysicsClient a frame with the newest. Each move is one svClientThink
// and svPhysicsClientStep with hostFrametime set to its length, on pmove's
// physics where svPmoveEligible says so and on NetQuake's otherwise, as the
// client's prediction runs it. PlayerPostThink runs
// once after a packet's moves, as QW's SV_PostRunCmd (svRunPostThink).

/** One move of a clc_move */
interface SvMove {
  sequence: number;
  msec: number;
  angles: Float32Array;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  buttons: number;
  impulse: number;
  /**
   * Revision 6: the server time the move's frame drew other players at, or
   * ANTILAG_NONE (antilag.ts)
   */
  viewtime: number;
  /** Revision 9: the newest turn of the view its client had seen */
  teleports: number;
  /**
   * Revision 19: the portal crossings its client's view was turned by that
   * no turn it had seen stands for (its prediction's)
   */
  predicted: number;
}

function svNewMove(): SvMove {
  return {
    sequence: 0,
    msec: 0,
    angles: new Float32Array(3),
    forwardmove: 0,
    sidemove: 0,
    upmove: 0,
    buttons: 0,
    impulse: 0,
    viewtime: ANTILAG_NONE,
    teleports: 0,
    predicted: 0,
  };
}

const _moves: SvMove[] = [];
for (let i = 0; i < CLC_MOVE_BACKUP; i++) _moves.push(svNewMove());
const _fillmove = svNewMove();

// The PlayerPostThink a client's run moves owe (svRunPostThink): its client,
// and the last step's length and the last run move's antilag view time
let _postClient: Client | null = null;
let _postFrametime = 0;
let _postViewtime = ANTILAG_NONE;

/**
 * How far a client's moves may run ahead of the move clock, in seconds: a
 * client sends what its own clock measured, so a faster clock or a burst after
 * a stall is cut here, as is a client that claims more time than it had.
 */
export const SV_MOVE_LEAD = 0.25;
/**
 * How far they may fall behind it before the server moves the player itself,
 * with its last movement and no buttons (QW repeats lastcmd for lost
 * packets), so a stalled or hidden tab still falls and thinks
 */
export const SV_MOVE_LAG = 0.25;
// The longest move read, in ms. No 255 cap: host_timescale can make a tick
// longer (input.ts clSendMove).
const SV_MOVE_MAX_MSEC = 1000;

// The seconds the server has run moves for: svRunClients adds each frame's
// hostFrametime. It never goes back, so a client's cmdTime is only ever
// compared with it.
let svMoveclock = 0;

/**
 * Not in C. A client's moves arrive whenever its frames end, so how much of
 * its time a tick holds varies: a player sending 15 ms moves to a 60 Hz tick
 * gets one move in most ticks and two in about one tick of ten. Other clients
 * are sent its player at the tick's time instead (svPlayerTickOrigin): moved
 * on by its velocity for as long as its state is behind the tick (back, if
 * ahead), by moveLead, the average of how far cmdTime runs ahead of the move
 * clock over this many seconds. Quake III's g_smoothClients does the same.
 */
export const SV_MOVE_LEAD_SMOOTH = 0.5;
/** The furthest a player's state is moved to the tick, in seconds (Q3's 50 ms) */
export const SV_MOVE_AGE_MAX = 0.05;

/** The move clock, in seconds (for tests) */
export function svMoveClock(): number {
  return svMoveclock;
}

/** Whether a 16-bit move sequence comes after the last one run */
function svMoveIsNew(sequence: number, last: number): boolean {
  if (last < 0) return true;
  const ahead = (sequence - last) & 0xffff;
  return ahead !== 0 && ahead < 0x8000;
}

/**
 * Whether the client's moves run now: NetQuake's SV_RunClients test (a
 * spawned client, not paused, and single player not in the console or menus)
 */
function svMovesRun(client: Client): boolean {
  return client.spawned &&
    !sv.paused &&
    (svs.maxclients > 1 || playerDeps.localClient().inGame);
}

/**
 * DP_INPUTBUTTONS: button3 to button8 and .movement, for a progs that
 * declares them.
 * @see Quakespasm-Spiked Quake/sv_user.c SV_ReadClientMove
 */
function svSetExtInputs(ent: Edict, m: SvMove): void {
  const fields = prExtfields;
  const accessor = ent._fieldAccessor;
  const bits = m.buttons;
  if (fields.button3 >= 0) accessor.setFloat(fields.button3, (bits >> 2) & 1);
  if (fields.button4 >= 0) accessor.setFloat(fields.button4, (bits >> 3) & 1);
  if (fields.button5 >= 0) accessor.setFloat(fields.button5, (bits >> 4) & 1);
  if (fields.button6 >= 0) accessor.setFloat(fields.button6, (bits >> 5) & 1);
  if (fields.button7 >= 0) accessor.setFloat(fields.button7, (bits >> 6) & 1);
  if (fields.button8 >= 0) accessor.setFloat(fields.button8, (bits >> 7) & 1);
  const movement = fields.movement;
  if (movement >= 0) {
    accessor.setFloat(movement, m.forwardmove);
    accessor.setFloat(movement + 1, m.sidemove);
    accessor.setFloat(movement + 2, m.upmove);
  }
}

/** Puts move m's view angles, buttons, impulse and movement on the client */
function svApplyMove(client: Client, m: SvMove, impulse: number): void {
  const ent = client.edict!;
  vectorCopy(m.angles, ent.v.v_angle);
  ent.v.button0 = m.buttons & 1;
  ent.v.button2 = (m.buttons & 2) >> 1;
  svSetExtInputs(ent, m);
  if (impulse !== 0) {
    ent.v.impulse = impulse;
  }
  const move = client.cmd;
  move.forwardmove = m.forwardmove;
  move.sidemove = m.sidemove;
  move.upmove = m.upmove;
}

/**
 * Runs one move for the client: QW sv_user.c SV_RunCmd with NetQuake's
 * physics. The move's time is cut to what the move clock allows
 * (SV_MOVE_LEAD), and it runs as the steps moveSteps cuts it into,
 * the impulse with the first (QW), then PlayerPostThink. Returns the
 * milliseconds it ran.
 * @see QW/server/sv_user.c SV_RunCmd
 */
export function svRunCmd(client: Client, m: SvMove): number {
  const ran = svRunMoveSteps(client, m);
  svRunPostThink(client);
  return ran;
}

/**
 * svRunCmd without PlayerPostThink, which it leaves to svRunPostThink: a
 * packet's moves run their steps one after another and PlayerPostThink once
 * (QW SV_ExecuteClientMessage's SV_PreRunCmd, SV_RunCmd and SV_PostRunCmd).
 */
function svRunMoveSteps(client: Client, m: SvMove): number {
  let msec = m.msec;
  if (!(msec > 0)) msec = 0; // NaN too
  if (msec > SV_MOVE_MAX_MSEC) msec = SV_MOVE_MAX_MSEC;
  const room = (svMoveclock + SV_MOVE_LEAD - client.cmdTime) * 1000;
  if (msec > room) msec = room > 0 ? room : 0;

  if (msec === 0) {
    // nothing to run: the next move or fill sees its buttons and impulse
    svApplyMove(client, m, m.impulse);
    return 0;
  }
  client.cmdTime += msec / 1000;

  const num = svs.clients.indexOf(client) + 1;
  const steps = moveSteps(msec);
  const step = msec / steps;

  const frametime = hostTiming.hostFrametime;
  const globals = qcvm.prGlobalStruct;
  const qcframetime = globals !== null ? globals.frametime : 0;
  try {
    hostTiming.hostFrametime = step * 0.001;
    if (globals !== null) globals.frametime = hostTiming.hostFrametime;
    // revision 6: its shots find the others where its frame drew them
    const viewtime = svAntilagClampViewtime(client, m.viewtime);
    svAntilagBegin(client.edict!, viewtime);
    for (let i = 0; i < steps && svClientPlays(client); i++) {
      const impulse = i === 0 ? m.impulse : 0;
      svApplyMove(client, m, impulse);
      svInputStep(step, m.buttons, impulse, m.sequence);
      if (prExtfuncs.SV_RunClientCommand !== 0) {
        // the progs' own movement: SV_ClientThink's preamble, then the
        // function (qc_overrides.ts). Deviation: the preamble writes .angles
        // from v_angle; Quakespasm-Spiked's path leaves them to the progs
        svClientThink(client, false);
        const ran = svRunClientCommandStep(client, client.edict!);
        svPortalStepTurn(client, m);
        if (ran) {
          _postClient = client;
          _postFrametime = hostTiming.hostFrametime;
          _postViewtime = viewtime;
        } else {
          _postClient = null;
        }
        continue;
      }
      // pmove or NetQuake's physics, chosen before PlayerPreThink, so a step
      // is never accelerated twice.
      // Deviation: a PlayerPreThink that makes the player ineligible (a
      // .pausetime write, a movetype change) leaves that one step on
      // NetQuake's walk without SV_ClientThink's acceleration; the next step
      // chooses again.
      const pmove = svPmoveEligible(client.edict!);
      svClientThink(client, !pmove);
      const stepped = svPhysicsClientStep(
        client.edict!,
        num,
        pmove ? step : 0,
        m.buttons,
      );
      svPortalStepTurn(client, m);
      if (stepped) {
        _postClient = client;
        _postFrametime = hostTiming.hostFrametime;
        _postViewtime = viewtime;
      } else {
        _postClient = null; // freed, or not in the server
      }
    }
  } finally {
    svAntilagEnd();
    hostTiming.hostFrametime = frametime;
    if (globals !== null) globals.frametime = qcframetime;
    client.portalTurnMove = -1;
    client.portalStepTurned = false;
  }
  return msec;
}

/**
 * After a step: if it crossed a portal, which turned the view, the move's
 * next steps go on turned, as the client's prediction runs them
 * (pmove_driver.ts svPmoveWriteBack)
 */
function svPortalStepTurn(client: Client, m: SvMove): void {
  if (client.portalStepTurned === false) return;
  client.portalStepTurned = false;
  if (client.edict !== null) vectorCopy(client.edict.v.v_angle, m.angles);
}

/**
 * Runs the PlayerPostThink that client's run moves owe, once, with the last
 * step's frametime and buttons, inside antilag at the last run move's view
 * time: PlayerPostThink fires the weapons. Nothing if no move ran, or the
 * client was dropped or its player freed since.
 * @see QW/server/sv_user.c SV_PostRunCmd
 */
function svRunPostThink(client: Client): void {
  if (_postClient !== client) return;
  _postClient = null;
  const ent = client.edict;
  if (!svClientPlays(client) || ent === null || ent.free) return;
  const frametime = hostTiming.hostFrametime;
  const globals = qcvm.prGlobalStruct;
  const qcframetime = globals !== null ? globals.frametime : 0;
  try {
    hostTiming.hostFrametime = _postFrametime;
    if (globals !== null) globals.frametime = _postFrametime;
    svAntilagBegin(ent, _postViewtime);
    svPlayerPostThink(ent);
  } finally {
    svAntilagEnd();
    hostTiming.hostFrametime = frametime;
    if (globals !== null) globals.frametime = qcframetime;
  }
}

/** The longest ping, in seconds, a client's clc_move can report */
const MAX_PING_TIME = 4;

/**
 * Reads a revision 5 clc_move and runs each move newer than the last one
 * run. A count outside 1 to CLC_MOVE_BACKUP is a bad read, which drops the
 * client. Moves read while the player can't move (not spawned, paused) still
 * set the sequence the server acknowledges and the client's buttons.
 * @see WinQuake/sv_user.c SV_ReadClientMove
 */
export function svReadClientMove(client: Client): void {
  const ping = msgReadFloat();
  const count = msgReadByte();
  if (count < 1 || count > CLC_MOVE_BACKUP) {
    msgState.msgBadRead = true;
    return;
  }
  for (let i = 0; i < count; i++) {
    const m = _moves[i];
    m.sequence = msgReadShort() & 0xffff;
    m.msec = msgReadFloat();
    // Deliberate deviation from WinQuake's MSG_ReadAngle: CL_SendMove sends
    // 16-bit angles, as FitzQuake's protocol does
    // (johnfitz -- 16-bit angles for PROTOCOL_FITZQUAKE).
    for (let j = 0; j < 3; j++) {
      m.angles[j] = msgReadAngle16();
    }
    m.forwardmove = msgReadShort();
    m.sidemove = msgReadShort();
    m.upmove = msgReadShort();
    m.buttons = msgReadByte();
    m.impulse = msgReadByte();
    m.viewtime = msgReadFloat(); // revision 6; NaN rewinds nothing
    m.teleports = msgReadByte(); // revision 9
    m.predicted = msgReadByte(); // revision 19
  }
  if (msgState.msgBadRead) {
    return;
  }

  // Not in C. Loopback is the player at this machine, who may run faster
  // than the wall clock (lockstep dev tools)
  const sock = client.netconnection;
  if (
    sock !== null && sock !== undefined && sock.driver !== 0 &&
    !svMoveAllowed(client, netState.netTime)
  ) {
    if (client.movesLimited++ === 0) {
      sysPrintf("%s is flooding moves; ignoring the excess\n", client.name);
    }
    return;
  }

  // Not in C: the ping is the client's word, and NaN would make the average
  // differ from the last one sent, so datagram.ts rewrites STAT_PING every
  // frame. A sample that isn't a number is dropped, and any other is held to
  // 0..MAX_PING_TIME seconds.
  const latency = sv.time - ping;
  if (Number.isFinite(latency)) {
    client.pingTimes[client.numPings % NUM_PING_TIMES] = Math.min(
      Math.max(latency, 0),
      MAX_PING_TIME,
    );
    client.numPings++;
  }

  const runs = svMovesRun(client);
  for (let i = 0; i < count; i++) {
    const m = _moves[i];
    // made before a turn of the view the client hadn't seen: turned by it,
    // repeated ones too, as the newest gives lastcmd its angles
    svTeleportTurn(client, m.teleports, m.predicted, m.angles);
    if (!svMoveIsNew(m.sequence, client.moveSequence)) {
      continue;
    }
    client.moveSequence = m.sequence;
    if (runs) {
      client.runsMoves = true;
      svRunMoveSteps(client, m);
      if (!client.active) {
        _postClient = null;
        return; // the QuakeC dropped it
      }
    } else {
      svApplyMove(client, m, m.impulse);
    }
  }
  svRunPostThink(client);
  if (!client.active) return; // the QuakeC dropped it

  // Save the newest command for svWritePlayersToClient (player angle
  // broadcasting)
  const newest = _moves[count - 1];
  vectorCopy(newest.angles, client.lastcmd.angles);
  client.lastcmd.forwardmove = newest.forwardmove;
  client.lastcmd.sidemove = newest.sidemove;
  client.lastcmd.upmove = newest.upmove;
  client.lastcmd.buttons = newest.buttons;
}

/**
 * Moves a client whose moves run as they arrive but have fallen more than
 * SV_MOVE_LAG behind the move clock, up to that, with its last movement and
 * no buttons (QW's SV_ExecuteClientMessage repeats lastcmd with buttons
 * cleared). Its prediction is wrong for this time, as QW's is for a lost
 * packet. A progs with SV_RunClientCommand gets no fill: the time passes.
 */
function svFillMoves(client: Client): void {
  const behind = svMoveclock - SV_MOVE_LAG - client.cmdTime;
  if (!(behind > 0)) return;
  if (prExtfuncs.SV_RunClientCommand !== 0) {
    // the progs moves its players only by their commands, as
    // Quakespasm-Spiked's SV_RunClientCommand does: the time passes
    client.cmdTime += behind;
    return;
  }
  const m = _fillmove;
  const ent = client.edict!;
  vectorCopy(ent.v.v_angle, m.angles);
  const last = client.cmd;
  m.forwardmove = last.forwardmove;
  m.sidemove = last.sidemove;
  m.upmove = last.upmove;
  m.buttons = 0;
  m.impulse = 0;
  m.viewtime = ANTILAG_NONE;
  m.msec = behind * 1000;
  svRunCmd(client, m);
}

// svReadClientMessage
//
// Returns false if the client should be killed

// Maximum messages to process per client per frame.
// Prevents infinite loops from async message queuing and
// protects against malicious clients spamming messages to freeze the server.
const MAX_RELIABLE_PER_CLIENT = 10;
// Moves: the transports' MAX_UNRELIABLE_RUN_SERVER (channel.ts)
const MAX_UNRELIABLE_PER_CLIENT = 32;

/**
 * Not in C: ICARO_EXT_PACKET, the client program's sendpacket. The server
 * progs' SV_ParseConnectionlessPacket(sender, body) gets it with self the
 * client's player, as FTE gives a packet from a connected client; a progs
 * without one drops it, as does a client that isn't spawned or has sent more
 * than ICARO_PACKET_RATE a second (ICARO_PACKET_BURST at once). Returns
 * whether the progs took it (its return value, FTE's PR_GameCodePacket).
 * Deviation: the sender is the client's own address and the packet came over
 * its game connection, not UDP.
 * @see FTEQW engine/server/pr_cmds.c PR_GameCodePacket
 */
export function svParsePacket(
  client: Client,
  body: string,
  now: number,
): boolean {
  return svPacketAdmit(client, now) && svRunPacket(client, body);
}

/**
 * Whether a packet from `client` will be run, spending one of its tokens if
 * so: the checks svParsePacket makes before it runs the progs, apart so the
 * message reader can skip the body of a packet that will be refused.
 */
function svPacketAdmit(client: Client, now: number): boolean {
  if (
    prExtfuncs.SV_ParseConnectionlessPacket === 0 || client.spawned === false ||
    client.edict === null
  ) {
    return false;
  }
  client.packetTokens = svBucketRefill(
    client.packetTokens,
    client.packetTime,
    now,
    ICARO_PACKET_RATE,
    ICARO_PACKET_BURST,
  );
  client.packetTime = now;
  if (client.packetTokens < 1) return false;
  client.packetTokens--;
  return true;
}

/** Runs SV_ParseConnectionlessPacket for a packet svPacketAdmit took */
function svRunPacket(client: Client, body: string): boolean {
  const fnum = prExtfuncs.SV_ParseConnectionlessPacket;
  const edict = client.edict;
  if (edict === null) return false;
  const address = client.netconnection !== null ?
    client.netconnection.address :
    "";
  prSetGlobalInt(OFS_PARM0, prSetTempString(address));
  prSetGlobalInt(OFS_PARM0 + 3, prSetTempString(body));
  prGlobalStruct().time = sv.time;
  prGlobalStruct().self = prEdictToProg(edict);
  prExecuteProgram(fnum);
  return prGlobalFloat(OFS_RETURN) !== 0;
}

/**
 * Not in C: ICARO_EXT_CSDOWNLOAD's request, as player.ts reads it. The
 * program goes only to the client that names the identity the server spawned
 * with, and only once at a time; anything else is refused.
 */
export function svRequestCsprogs(
  client: Client,
  hash: number,
  size: number,
): void {
  if (client.csdownloadPos !== CSDOWNLOAD_NONE) return;
  client.csdownloadPos = sv.csprogsData !== null && size === sv.csprogsSize &&
      (hash >>> 0) === (sv.csprogsHash >>> 0) ?
    0 :
    CSDOWNLOAD_REFUSE;
  if (client.csdownloadPos === CSDOWNLOAD_REFUSE) {
    joinLog(
      "Download refused",
      client.netconnection !== null ? client.netconnection.address : "",
      "the client program asked for isn't this server's",
    );
  }
}

/** Why svReadClientMessage last returned false: svDropClient's reason */
let svReadFailure = "";

/**
 * svReadClientMessage's false, with svDropClient's reason ("" for a lost
 * connection, whose socket has it). A client that isn't in the game yet gets
 * its one log line from svDropClient, so log is only for one that is.
 */
function svReadFailed(client: Client, reason: string, log: string): false {
  svReadFailure = reason;
  if (client.spawned) sysPrintf("SV_ReadClientMessage: %s\n", log);
  return false;
}

/** @see WinQuake/sv_user.c SV_ReadClientMessage */
export function svReadClientMessage(client: Client): boolean {
  // QW sv_user.c SV_ExecuteClientMessage: the client's commands run with its
  // edict as svPlayer (svExecuteUserCommand passes the client)
  svUser.svPlayer = client.edict;
  let ret;
  let reliableProcessed = 0;
  let unreliableProcessed = 0;

  // C's `goto nextmsg` reads on until NET_GetMessage returns 0, whatever the
  // last message's type
  for (;;) {
    // Hard limit to prevent infinite loops and spam attacks
    if (
      reliableProcessed >= MAX_RELIABLE_PER_CLIENT ||
      unreliableProcessed >= MAX_UNRELIABLE_PER_CLIENT
    ) {
      return true;
    }

    ret = netGetMessage(client.netconnection);

    if (ret === -1) {
      return svReadFailed(client, "", "NET_GetMessage failed");
    }

    if (ret === 0) {
      return true;
    }

    if (ret === 2) unreliableProcessed++;
    else reliableProcessed++;

    msgBeginReading();

    // Mark message time so PF_MSEC reflects how old this client's move is.
    client.localtime = sv.time;

    // Reset deltaSequence — no delta unless client requests it. Deviation:
    // QW's SV_ExecuteClientMessage does this once per packet, which holds a
    // move and the reliable data. Icaro sends them as separate messages
    // (clSendCmd), and clc_delta goes only in the unreliable one (clSendMove),
    // so a reliable message (chat, a name, a command) mustn't clear what the
    // move just asked for.
    if (ret === 2) client.deltaSequence = -1;

    let nextmsg = false;
    while (true) {
      if (!client.active) {
        return false; // a command caused an error
      }

      if (msgState.msgBadRead) {
        return svReadFailed(client, "bad message", "badread");
      }

      const cmdByte = msgReadChar();

      switch (cmdByte) {
        case -1:
          nextmsg = true;
          break; // end of message (goto nextmsg)

        default:
          return svReadFailed(
            client,
            "unknown command in a message",
            "unknown command char " + cmdByte,
          );

        case clc_nop:
          break;

        case clc_delta: {
          const sequence = msgReadByte();
          // Not in C: a move of the last level can arrive after the begin, and
          // its snapshots are not a base for this one (the client refuses a
          // delta from them)
          const age = ((client.outgoingSequence & 255) - sequence) & 255;
          if (client.outgoingSequence - age < client.levelSequence) break;
          client.deltaSequence = sequence;
          svAntilagNoteAck(client, sequence);
          svCsqcAck(client, sequence);
          break;
        }

        case clc_icaro_ext: {
          // Not in C: an Icaro extension (protocol.ts). Ids the server
          // doesn't know are skipped by their length. A length past the
          // end of the message is a bad client.
          const id = msgReadShort() & 0xffff;
          const length = msgReadShort() & 0xffff;
          if (
            msgState.msgBadRead ||
            msgState.msgReadCount + length > msgState.netMessage.cursize
          ) {
            return svReadFailed(client, "bad message", "bad clc_icaro_ext");
          }
          let left = length;
          if (id === ICARO_EXT_CSDOWNLOAD && length >= 8) {
            // the program's identity: all it can ask for (revision 12)
            const hash = msgReadLong();
            const size = msgReadLong() >>> 0;
            left -= 8;
            svRequestCsprogs(client, hash, size);
          } else if (id === ICARO_EXT_PACKET && length <= ICARO_PACKET_MAX) {
            // the client program's sendpacket (revision 13)
            // Deviation: the progs hook, spawned state and token bucket are
            // checked before the body is built, so a client that floods
            // refused packets costs a skip, not up to ICARO_PACKET_MAX
            // string appends each. One fromCharCode over the bytes (not a
            // "latin1" TextDecoder, which is windows-1252 for 0x80-0x9f).
            if (svPacketAdmit(client, netState.netTime)) {
              const start = msgState.msgReadCount;
              const body = String.fromCharCode(
                ...msgState.netMessage.data.subarray(start, start + length),
              );
              msgState.msgReadCount = start + length;
              left = 0;
              svRunPacket(client, body);
            }
          }
          for (let i = 0; i < left; i++) {
            msgReadByte();
          }
          break;
        }

        case clc_stringcmd:
          svExecuteUserCommand(client, msgReadString(), false);
          break;

        case clcfte_qcrequest:
          if (svReadQcRequest(client) === false) {
            return svReadFailed(
              client,
              "bad message",
              "bad clcfte_qcrequest",
            );
          }
          break;

        case clc_disconnect:
          svReadFailure = "the client disconnected";
          return false;

        case clc_move:
          svReadClientMove(client);
          break;
      }

      if (nextmsg) break;
    }
  }
}

/**
 * Runs s as client's command: sv_user.c SV_ReadClientMessage's clc_stringcmd
 * (from the client, fromProgs false) and Ironwail pr_cmds.c PF_clientcommand
 * (fromProgs true). Named for QW sv_user.c SV_ExecuteUserCommand. The one
 * place a client's command gets its client: C's host_client global is the
 * context's client here, so clientcommand nests with no save and restore.
 * @see QW/server/sv_user.c SV_ExecuteUserCommand
 */
export function svExecuteUserCommand(
  client: Client,
  s: string,
  fromProgs: boolean,
): void {
  if (fromProgs === false && svQCParseClientCommand(client, s)) return;

  if (svClientCommandAllowed(s)) {
    cmdExecuteString(s, srcClient, { client });
  } else if (fromProgs === false && client.privileged) {
    cbufInsertText(s); // runs later, from the console
  } else {
    conDPrintf("%s tried to %s\n", client.name, s);
  }
}

/** @see WinQuake/sv_user.c SV_RunClients */
export function svRunClients(): void {
  svMoveclock += hostTiming.hostFrametime;

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];

    if (!svClientPlays(client)) {
      continue;
    }

    svUser.svPlayer = client.edict;

    // a held client has no connection to read: it sends no moves
    if (client.active && !svReadClientMessage(client)) {
      // a lost connection (no reason) holds the place; a misbehaving or
      // leaving client doesn't
      playerDeps.svDropClient(
        client,
        false,
        svReadFailure,
        svReadFailure === "",
      );
      continue;
    }

    if (!client.spawned) {
      // clear client movement until a new packet is received
      const clientCmd = client.cmd;
      clientCmd.forwardmove = 0;
      clientCmd.sidemove = 0;
      clientCmd.upmove = 0;
      client.cmdTime = svMoveclock;
      continue;
    }

    // always pause in single player if in console or menus
    if (!svMovesRun(client)) {
      client.cmdTime = svMoveclock;
    } else if (client.runsMoves) {
      // revision 5: its moves ran as they were read
      svFillMoves(client);
      svUpdateMoveAge(client);
      continue;
    } else {
      // no move yet this level: NetQuake's frame, and its moves' time
      // starts from now
      const ent = client.edict!;
      svInputStep(
        hostTiming.hostFrametime * 1000,
        (ent.v.button0 !== 0 ? 1 : 0) | (ent.v.button2 !== 0 ? 2 : 0),
        0,
        0,
      );
      svClientThink(client);
      client.cmdTime = svMoveclock;
    }
    client.moveLead = 0;
    client.moveAge = 0;
    client.tickOriginTime = -1; // sv.time starts again each level
  }
}

/**
 * Not in C: averages how far the client's moves run ahead of the move clock,
 * and sets how far behind this tick that leaves its player (SV_MOVE_LEAD_SMOOTH)
 */
function svUpdateMoveAge(client: Client): void {
  const lead = client.cmdTime - svMoveclock;
  const k = hostTiming.hostFrametime / SV_MOVE_LEAD_SMOOTH;
  client.moveLead += (lead - client.moveLead) * (k < 1 ? k : 1);
  let age = client.moveLead - lead;
  if (age > SV_MOVE_AGE_MAX) age = SV_MOVE_AGE_MAX;
  else if (age < -SV_MOVE_AGE_MAX) age = -SV_MOVE_AGE_MAX;
  client.moveAge = age;
}

const _tickEnd = new Float32Array(3);
const _tickTrace = new Trace();

/**
 * Drops this module's scratch edict for a new map. Not in C, whose traces are
 * on the stack: a scratch trace would keep the last map's edicts, and with
 * them its whole field block. Each use writes it before reading it.
 */
export function svClearPlayerScratch(): void {
  _tickTrace.ent = null;
  _idealpitchTrace.ent = null;
  _userfrictionTrace.ent = null;
}

/**
 * Not in C: where other clients are sent the client's player this tick, its
 * origin moved on by its velocity for moveAge seconds and stopped by the
 * world, so that every snapshot holds a tick's worth of its movement
 * (SV_MOVE_LEAD_SMOOTH). Worked out once a tick. Its own client is sent the
 * origin itself, which its prediction replays from.
 */
export function svPlayerTickOrigin(client: Client): Vec3Read {
  const ent = client.edict!;
  const age = client.moveAge;
  const v = ent.v.velocity;
  if (age === 0 || (v[0] === 0 && v[1] === 0 && v[2] === 0)) {
    return ent.v.origin;
  }
  const out = client.tickOrigin;
  if (client.tickOriginTime === sv.time) return out;
  client.tickOriginTime = sv.time;
  vectorMA(ent.v.origin, age, v, _tickEnd);
  if (ent.v.movetype === MOVETYPE_NOCLIP) {
    vectorCopy(_tickEnd, out);
    return out;
  }
  const trace = svMoveInto(
    sv.world,
    ent.v.origin,
    ent.v.mins,
    ent.v.maxs,
    _tickEnd,
    MOVE_NOMONSTERS,
    ent,
    _tickTrace,
  );
  vectorCopy(trace.allsolid ? ent.v.origin : trace.endpos, out);
  return out;
}

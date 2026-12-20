// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; QW/server/sv_user.c
// A client's moves: the move clock, running a clc_move's moves, the flood limits.

import { sysPrintf } from "../platform/sys.ts";
import { svMoveInto } from "../sim/world.ts";
import { MOVE_NOMONSTERS, Trace } from "../sim/trace.ts";
import {
  ANTILAG_NONE,
  svAntilagBegin,
  svAntilagClampViewtime,
  svAntilagEnd,
} from "./antilag.ts";
import { svClientThink } from "./client_think.ts";
import { svTeleportTurn } from "./teleport.ts";
import { CLC_MOVE_BACKUP } from "../net/protocol/protocol_defs.ts";
import {
  msgReadAngle16,
  msgReadByte,
  msgReadFloat,
  msgReadShort,
  msgState,
} from "../net/msg_read.ts";
import { type Vec3Read, vectorCopy, vectorMA } from "../sim/mathlib.ts";
import {
  svPhysicsCommandStep,
  svPhysicsPmoveStep,
  svPlayerPostThink,
} from "./physics.ts";
import { moveSteps } from "../sim/pmove/move_steps.ts";
import { svPmoveEligible } from "./pmove_driver.ts";
import { svInputStep, svRunClientCommandStep } from "./qc_overrides.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { prExtfields } from "../vm/edict.ts";
import { prExtfuncs } from "../vm/progs_init.ts";
import { type Edict } from "../vm/edict_mem.ts";
import { qcvm } from "../vm/progs.ts";
import type { Client } from "./state.ts";
import {
  localClientPort,
  NUM_PING_TIMES,
  sv,
  SV_MOVE_FLOOD_BURST,
  SV_MOVE_FLOOD_RATE,
  svClientPlays,
  svs,
} from "./state.ts";
import { MOVETYPE_NOCLIP } from "../sim/edict_constants.ts";
import { netState } from "../net/globals.ts";

/**
 * A token bucket's tokens at `now`: `tokens` at `last`, plus `rate` a second,
 * up to `burst`. Not in C.
 */
export function svBucketRefill(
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
  client.move.tokens = svBucketRefill(
    client.move.tokens,
    client.move.tokenTime,
    now,
    SV_MOVE_FLOOD_RATE,
    SV_MOVE_FLOOD_BURST,
  );
  client.move.tokenTime = now;
  if (client.move.tokens < 1) return false;
  client.move.tokens--;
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
 * with its last movement and no buttons (QW repeats lastcmd (move.last here) for lost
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
 * ahead), by move.lead, the average of how far move.cmdTime runs ahead of the move
 * clock over this many seconds. Quake III's g_smoothClients does the same.
 */
export const SV_MOVE_LEAD_SMOOTH = 0.5;
/** The furthest a player's state is moved to the tick, in seconds (Q3's 50 ms) */
export const SV_MOVE_AGE_MAX = 0.05;

/** Runs the move clock on by the frame's time: svRunClients calls it once a frame */
export function svAdvanceMoveClock(): void {
  svMoveclock += hostTiming.hostFrametime;
}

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
export function svMovesRun(client: Client): boolean {
  return client.spawned &&
    !sv.paused &&
    (svs.maxclients > 1 || localClientPort.localClient().inGame);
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
  const room = (svMoveclock + SV_MOVE_LEAD - client.move.cmdTime) * 1000;
  if (msec > room) msec = room > 0 ? room : 0;

  if (msec === 0) {
    // nothing to run: the next move or fill sees its buttons and impulse
    svApplyMove(client, m, m.impulse);
    return 0;
  }
  client.move.cmdTime += msec / 1000;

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
      const stepped = pmove ?
        svPhysicsPmoveStep(client, client.edict!, m.buttons, step) :
        svPhysicsCommandStep(client, client.edict!, m.buttons);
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
    client.teleport.portalTurnMove = -1;
    client.teleport.portalStepTurned = false;
  }
  return msec;
}

/**
 * After a step: if it crossed a portal, which turned the view, the move's
 * next steps go on turned, as the client's prediction runs them
 * (pmove_driver.ts svPmoveWriteBack)
 */
function svPortalStepTurn(client: Client, m: SvMove): void {
  if (client.teleport.portalStepTurned === false) return;
  client.teleport.portalStepTurned = false;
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
    if (client.move.limited++ === 0) {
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
    // repeated ones too, as the newest gives move.last its angles
    svTeleportTurn(client, m.teleports, m.predicted, m.angles);
    if (!svMoveIsNew(m.sequence, client.move.sequence)) {
      continue;
    }
    client.move.sequence = m.sequence;
    if (runs) {
      client.move.runs = true;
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
  vectorCopy(newest.angles, client.move.last.angles);
  client.move.last.forwardmove = newest.forwardmove;
  client.move.last.sidemove = newest.sidemove;
  client.move.last.upmove = newest.upmove;
  client.move.last.buttons = newest.buttons;
}

/**
 * Moves a client whose moves run as they arrive but have fallen more than
 * SV_MOVE_LAG behind the move clock, up to that, with its last movement and
 * no buttons (QW's SV_ExecuteClientMessage repeats lastcmd (move.last here) with buttons
 * cleared). Its prediction is wrong for this time, as QW's is for a lost
 * packet. A progs with SV_RunClientCommand gets no fill: the time passes.
 */
export function svFillMoves(client: Client): void {
  const behind = svMoveclock - SV_MOVE_LAG - client.move.cmdTime;
  if (!(behind > 0)) return;
  if (prExtfuncs.SV_RunClientCommand !== 0) {
    // the progs moves its players only by their commands, as
    // Quakespasm-Spiked's SV_RunClientCommand does: the time passes
    client.move.cmdTime += behind;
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

/**
 * Not in C: averages how far the client's moves run ahead of the move clock,
 * and sets how far behind this tick that leaves its player (SV_MOVE_LEAD_SMOOTH)
 */
export function svUpdateMoveAge(client: Client): void {
  const lead = client.move.cmdTime - svMoveclock;
  const k = hostTiming.hostFrametime / SV_MOVE_LEAD_SMOOTH;
  client.move.lead += (lead - client.move.lead) * (k < 1 ? k : 1);
  let age = client.move.lead - lead;
  if (age > SV_MOVE_AGE_MAX) age = SV_MOVE_AGE_MAX;
  else if (age < -SV_MOVE_AGE_MAX) age = -SV_MOVE_AGE_MAX;
  client.move.age = age;
}

const _tickEnd = new Float32Array(3);
const _tickTrace = new Trace();

/**
 * Not in C: where other clients are sent the client's player this tick, its
 * origin moved on by its velocity for move.age seconds and stopped by the
 * world, so that every snapshot holds a tick's worth of its movement
 * (SV_MOVE_LEAD_SMOOTH). Worked out once a tick. Its own client is sent the
 * origin itself, which its prediction replays from.
 */
export function svPlayerTickOrigin(client: Client): Vec3Read {
  const ent = client.edict!;
  const age = client.move.age;
  const v = ent.v.velocity;
  if (age === 0 || (v[0] === 0 && v[1] === 0 && v[2] === 0)) {
    return ent.v.origin;
  }
  const out = client.move.tickOrigin;
  if (client.move.tickOriginTime === sv.time) return out;
  client.move.tickOriginTime = sv.time;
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

/** Drops this module's scratch edict for a new map (svClearPlayerScratch) */
export function svClearMoveScratch(): void {
  _tickTrace.ent = null;
}

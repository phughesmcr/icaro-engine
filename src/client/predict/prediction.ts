// Origin: Icaro; QW/client/cl_pred.c; QW/client/cl_ents.c; QW/client/cl_parse.c; QW/server/sv_main.c; Ironwail Quake/cl_main.c
// Client-side prediction for smooth movement with low server tick rates

import { SERVER_OK } from "../../platform/trust.ts";
import { angleVectors, vectorCopy, vectorSubtract } from "../../sim/mathlib.ts";
import type { Vec3Read } from "../../sim/mathlib.ts";
import { conPrintf } from "../../console/print.ts";
import { qAtof } from "../../util/tokenize.ts";
import { cvarRegisterVariable } from "../../console/cvar.ts";
import { Cvar } from "../../console/cvar_registry.ts";
import { cmdAddCommand, cmdArgc, cmdArgv } from "../../console/cmd.ts";
import {
  createMovevars,
  createPlayerMove,
  MAX_PHYSENTS,
  playerMaxs,
  playerMins,
  playerMove,
  PM_MOVETYPE_FLY,
  PM_MOVETYPE_NOCLIP,
  PM_MOVETYPE_WALK,
  pmClearPhysents,
  pmGetOnGround,
  pmGetWaterType,
  pmHullPointContents,
  pmoveInit,
  pmPlayerMove,
  pmUnroundOrigin,
} from "../../sim/pmove/pmove.ts";
import type { PlayerMove, PmUsercmd } from "../../sim/pmove/pmove.ts";
import { nqDropPunchAngle } from "../../sim/nq_move.ts";
import { moveSteps } from "../../sim/pmove/move_steps.ts";
import { CONTENTS_EMPTY, CONTENTS_SOLID } from "../../sim/model/bspfile.ts";
import { cl, clEntities, cls } from "../session.ts";
import { ca_connected } from "../../host/client_port.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { localServer } from "../../host/local_server.ts";
import { key_console, key_game, key_menu } from "../../platform/key_codes.ts";
import { netDiagChoke, netDiagLoss } from "../../net/diagnostics.ts";
import { ROLL, STAT_HEALTH } from "../../sim/limits.ts";
import {
  PacketEntities,
  PF_DEAD,
  PF_FLY,
  PF_NOCLIP,
  PF_NOPREDICT,
  PF_TELEPORT,
  PS_BOX,
  PS_BSP,
  TELEPORT_RING,
} from "../../net/protocol/protocol_defs.ts";
import {
  applyTurns,
  quatThen,
  TURN_PORTAL,
  TURN_SET,
  turnView,
  viewTurn,
} from "../../sim/teleport_turn.ts";
import { clAddPortals, clPortalTransform } from "./portals.ts";
import { isXRActive, xrGetAimAngles } from "../../platform/vid_state.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { clState } from "../client_state.ts";
import { clPusherStopTime } from "../net/parse/entity_ext.ts";
import {
  clLerpFromSequence,
  clLerpPlayer,
  clLerpRecordPlayer,
} from "../lerp.ts";
import { EntityState } from "../../sim/entity_types.ts";

/** The client's player move state, which every prediction call passes */
export const clientMove = createPlayerMove();
// FTE's csqc_world camera_transform: the engine's half turn until the client
// program has one (portals.ts)
clientMove.portalTransform = clPortalTransform;
/** The movevars the server sent (clMovevarsF) */
export const clientMovevars = createMovevars();

// Not in C: CL_QuantizeAngle and CL_MoveAngles belong with cl_input.c's
// CL_SendMove. Prediction must use the same
// angles, and they live here so this module needn't import input.ts,
// which imports it.

const _xrAimAngles = new Float32Array(3);

/**
 * The angle the server gets back from msgWriteAngle16 / msgReadAngle16
 * in clc_move: truncated to 1/65536 of a turn, as a signed short.
 */
export function clQuantizeAngle(f: number): number {
  let s = ((f * 65536 / 360) | 0) & 65535;
  if (s > 32767) {
    s -= 65536;
  }
  return s * (360.0 / 65536);
}

/**
 * The angles clSendMove sends: the view angles, or in XR the controller's
 * aim, so weapons fire where it points. The server also moves the player
 * along them, so prediction must use the same ones (IN-3).
 */
export function clMoveAngles(): Float32Array {
  if (isXRActive() && xrGetAimAngles(_xrAimAngles)) {
    return _xrAimAngles;
  }
  return cl.viewangles;
}

// CVars
export const cl_nopred = new Cvar("cl_nopred", "0");
const cl_pushlatency = new Cvar("pushlatency", "-999");
export const cl_solid_players = new Cvar("cl_solid_players", "1");
/**
 * QW's name. Deviation from QW, which defaults it to 1: at 0 other players are
 * drawn smoothly, a little in the past, between two snapshots they were sent
 * in (lerp.ts, or Ironwail cl_main.c CL_LerpPoint where that has no render
 * time). At 1 they are extrapolated from the newest, as QW's CL_LinkPlayers
 * does. A snapshot goes out each server tick: 60 a second at the default
 * sys_ticrate, from a dedicated server or a browser-hosted room.
 */
export const cl_predict_players = new Cvar("cl_predict_players", "0");

/** QW usercmd_t as svc_playerinfo carries it: pmove's fields and the impulse */
interface PlayerUsercmd extends PmUsercmd {
  impulse: number;
}

// Predicted player structure (for other players)
class PredictedPlayer {
  declare active: boolean;
  declare origin: Float32Array;
  declare velocity: Float32Array;
  declare stateOrigin: Float32Array;
  declare stateVelocity: Float32Array;
  declare prevOrigin: Float32Array;
  declare prevAngles: Float32Array;
  declare angles: Float32Array;
  declare mtime: number;
  declare modelindex: number;
  declare msgtime: number;
  declare frame: number;
  declare flags: number;
  declare skin: number;
  declare effects: number;
  declare weaponframe: number;
  declare alpha: number;
  declare msec: number;
  declare serverSequence: number;
  declare cmd: PlayerUsercmd;

  constructor() {
    this.active = false;
    this.origin = new Float32Array(3); // Predicted origin (output, for rendering)
    this.velocity = new Float32Array(3); // Last known velocity
    // Server state from svc_playerinfo. Prediction always starts from
    // here (QW keeps it in frame->playerstate), never from .origin.
    this.stateOrigin = new Float32Array(3);
    this.stateVelocity = new Float32Array(3);
    // What interpolation starts from: the previous snapshot's stateOrigin
    // and cmd.angles
    this.prevOrigin = new Float32Array(3);
    this.prevAngles = new Float32Array(3);
    this.angles = new Float32Array(3); // Command angles to draw with
    this.mtime = -1; // Server time (cl.mtime[0]) of the last update
    this.modelindex = 0;
    this.msgtime = 0; // When the state was valid, in realtime
    this.frame = 0;
    this.flags = 0; // PF_DEAD, PF_GIB, etc.
    this.skin = 0;
    this.effects = 0;
    this.weaponframe = 0;
    this.alpha = 0; // ENTALPHA_* byte, PF_ALPHA (0 is ENTALPHA_DEFAULT)
    this.msec = 0; // Time since last server frame
    this.serverSequence = -1; // Last svc_serversequence this player was updated in
    // Movement command for physics prediction
    this.cmd = {
      msec: 0,
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
      impulse: 0,
    };
  }
}

// Array of predicted players (indices 1-maxclients are players)
export const MAX_CLIENTS = 16;
/** @see QW/client/cl_ents.c predicted_players */
const predictedPlayers: PredictedPlayer[] = [];
for (let i = 0; i < MAX_CLIENTS; i++) {
  predictedPlayers.push(new PredictedPlayer());
}

// Command buffer for prediction
const UPDATE_BACKUP = 64; // Must be power of 2
const UPDATE_MASK = UPDATE_BACKUP - 1;

// Player state for prediction
/** @see QW/client/client.h player_state_t */
export class PlayerState {
  declare origin: Float32Array;
  declare velocity: Float32Array;
  declare viewangles: Float32Array;
  declare onground: boolean;
  declare oldbuttons: number;
  declare waterjumptime: number;
  declare weaponframe: number;
  declare waterlevel: number;
  declare watertype: number;
  declare onladder: boolean;
  declare entangles: Float32Array;
  declare nqvalid: boolean;
  declare movedir: Float32Array;
  declare teleporttime: number;
  declare punchangle: Float32Array;
  /** msec past the snapshot's server time, which places moving brushes */
  declare movertime: number;
  /**
   * The move into this state went through a portal, and crossTurn is how it
   * turned the view (teleport_turn.ts: x y z w)
   */
  declare crossed: boolean;
  declare crossTurn: Float64Array;

  constructor() {
    this.origin = new Float32Array(3);
    this.velocity = new Float32Array(3);
    this.viewangles = new Float32Array(3);
    this.onground = false;
    this.oldbuttons = 0;
    this.waterjumptime = 0;
    this.weaponframe = 0;
    // NetQuake-physics edict state (see pmove.ts pmNQPlayerMove)
    this.waterlevel = -1; // -1 = unknown, recomputed from origin
    this.watertype = CONTENTS_EMPTY;
    this.onladder = false;
    this.entangles = new Float32Array(3); // ent->v.angles
    this.nqvalid = false; // entangles are a NQ step's
    this.movedir = new Float32Array(3);
    this.teleporttime = 0; // seconds of ent->v.teleport_time left
    this.punchangle = new Float32Array(3);
    this.movertime = 0;
    this.crossed = false;
    this.crossTurn = new Float64Array(4);
  }

  copyFrom(other: PlayerState): void {
    vectorCopy(other.origin, this.origin);
    vectorCopy(other.velocity, this.velocity);
    vectorCopy(other.viewangles, this.viewangles);
    this.onground = other.onground;
    this.oldbuttons = other.oldbuttons;
    this.waterjumptime = other.waterjumptime;
    this.weaponframe = other.weaponframe;
    this.waterlevel = other.waterlevel;
    this.watertype = other.watertype;
    this.onladder = other.onladder;
    vectorCopy(other.entangles, this.entangles);
    this.nqvalid = other.nqvalid;
    vectorCopy(other.movedir, this.movedir);
    this.teleporttime = other.teleporttime;
    vectorCopy(other.punchangle, this.punchangle);
    this.movertime = other.movertime;
    this.crossed = other.crossed;
    this.crossTurn.set(other.crossTurn);
  }

  clear(): void {
    this.origin.fill(0);
    this.velocity.fill(0);
    this.viewangles.fill(0);
    this.onground = false;
    this.oldbuttons = 0;
    this.waterjumptime = 0;
    this.weaponframe = 0;
    this.waterlevel = -1;
    this.watertype = CONTENTS_EMPTY;
    this.onladder = false;
    this.entangles.fill(0);
    this.nqvalid = false;
    this.movedir.fill(0);
    this.teleporttime = 0;
    this.punchangle.fill(0);
    this.movertime = 0;
    this.crossed = false;
    this.crossTurn.fill(0);
  }
}

// Frame structure - stores command and resulting state for prediction
/** @see QW/client/client.h frame_t */
export class Frame {
  declare cmd: PmUsercmd;
  /** The impulse the command sent, for the clc_moves that repeat it */
  declare impulse: number;
  declare sequence: number;
  declare senttime: number;
  /** cl.time when the command was made: a program's input_servertime */
  declare servertime: number;
  declare receivedtime: number;
  /**
   * The server time the frame drew other players at (lerp.ts
   * clLerpTime), or -1: clc_move sends it with the command
   */
  declare viewtime: number;
  /**
   * Revision 9: the angles clc_move sends, and the newest turn of the view
   * (svc_icaro_teleport) seen when the command was made. cmd.angles are
   * these turned by the turns since, as the server turns them (clTeleportNote).
   * Revision 19: and the portal crossings the view had been turned by that
   * no turn seen stands for, which clc_move sends too.
   */
  declare sentAngles: Float32Array;
  declare teleports: number;
  declare predicted: number;
  declare playerstate: PlayerState;

  constructor() {
    this.cmd = {
      msec: 0,
      angles: new Float32Array(3),
      forwardmove: 0,
      sidemove: 0,
      upmove: 0,
      buttons: 0,
    };
    this.impulse = 0;
    this.sequence = -1; // Absolute client command sequence stored in this slot
    this.senttime = 0; // Time command was sent
    this.servertime = 0;
    this.receivedtime = -1; // time the ack for this command arrived, or -1 (QW frame_t)
    this.viewtime = -1;
    this.sentAngles = new Float32Array(3);
    this.teleports = 0;
    this.predicted = 0;
    this.playerstate = new PlayerState();
  }
}

// Entity frame structure - stores packet entity snapshots from server
// Separate from prediction frames because they use different sequence namespaces
class EntityFrame {
  /** @see QW/client/client.h frame_t.packet_entities */
  declare packetEntities: PacketEntities;
  declare invalid: boolean;
  declare serverSequence: number;

  constructor() {
    this.packetEntities = new PacketEntities();
    this.invalid = false; // set if parse error
    // server's outgoing sequence for this frame, -1 until one arrives
    // (FTEQW's frameid)
    this.serverSequence = -1;
  }
}

// Prediction frame buffer (indexed by client outgoingSequence)
const frames: Frame[] = [];
for (let i = 0; i < UPDATE_BACKUP; i++) {
  frames.push(new Frame());
}

// Entity frame buffer (indexed by serverSequence)
const entityFrames: EntityFrame[] = [];
for (let i = 0; i < UPDATE_BACKUP; i++) {
  entityFrames.push(new EntityFrame());
}

/**
 * A history of fixed-size records that never allocates. Record i (counting
 * from 0 since startup) starts at (i % capacity) * stride in data, and the
 * oldest still held is max(0, total - capacity).
 */
export class NetMetricRing {
  declare readonly capacity: number;
  declare readonly stride: number;
  declare readonly data: Float64Array;
  declare total: number;

  constructor(capacity: number, stride: number) {
    this.capacity = capacity;
    this.stride = stride;
    this.data = new Float64Array(capacity * stride);
    this.total = 0;
  }

  /** Counts a new record and returns the offset in data to write it at */
  next(): number {
    return (this.total++ % this.capacity) * this.stride;
  }
}

// Netcode metrics (Icaro, no reference), read by apps/headless/dev/netplay.ts and
// summed up by netstats. Only the view player's and the others' svc_playerinfo feed them, so protocols
// without it record nothing. They are kept across clResetPrediction, so a
// script can read them after a level change or a disconnect.

/**
 * Per acknowledged move: [command sequence, realtime, predicted origin x y z,
 * server origin x y z]
 */
export const clPrederrors = new NetMetricRing(1024, 8);

/**
 * Per snapshot, for each other player also seen in an earlier one: [player
 * number, server sequence, realtime, server sequences since the earlier one,
 * distance between the server origins]
 */
export const clPlayermoves = new NetMetricRing(4096, 5);

/**
 * Per predicted frame: [realtime, how far corrections moved the drawn view,
 * beyond the player's own movement, and how far this frame's replay moved
 * what the last view showed, before smoothing]
 */
export const clViewcorrections = new NetMetricRing(1024, 3);

/**
 * What the view adds to clSimorg so that a correction decays instead of
 * snapping (Icaro, no reference). Prediction never reads it.
 */
export const clSimsmooth = new Float32Array(3);
const SMOOTH_MSEC = 100; // time constant of the decay
const SMOOTH_SNAP = 64; // further out than this, the view snaps
// With a brush entity moving: the first snapshot of a lift or door that
// started a round trip ago moves a rider by the brush's speed times that, up
// to about 100 units at speed 400, which is a correction and not a teleport
const SMOOTH_SNAP_MOVER = 128;
let _smoothTime = 0;

// The command clPredictMove last predicted into each frame's playerstate
const _predictedSequence = new Int32Array(UPDATE_BACKUP).fill(-1);
// The acknowledged move's predicted origin, held until the server's arrives:
// clSetServerState overwrites the frame's before svc_playerinfo is parsed
const _ackorigin = new Float32Array(3);
let _acksequence = -1; // -1 = no comparison pending

// Revision 9 (teleport.ts): the newest turn of the view seen, and each
// turn's kind and rotation by number (revision 19)
let _teleports = 0;
const _turnKind = new Uint8Array(TELEPORT_RING);
const _turnRotation = new Float32Array(TELEPORT_RING * 4);
// the identity, until a turn fills a slot (teleport.ts svTeleportReset)
for (let i = 3; i < TELEPORT_RING * 4; i += 4) _turnRotation[i] = 1;

// Portal crossings (docs/wiki/netplay.md). The view is turned once by each
// crossing the prediction makes: they wait, oldest first, for the turn the
// server numbers for the same crossing. One the server hasn't made by the
// time the move after next is acknowledged was undone (the portal moved or
// closed), and its turn is taken back.
const CROSS_MAX = 8;
const CROSS_SLACK = 2;
const _crossSeq = new Int32Array(CROSS_MAX);
// float32, as the server keeps the same turn (teleport.ts)
const _crossTurn = new Float32Array(CROSS_MAX * 4);
let _crossCount = 0;
// the waiting crossings the replay has matched, or run past, so far
let _crossMatched = 0;
const _crossBack = new Float64Array(4);
// the roll a crossing's turn gave the view, which eases back to level
let _portalRoll = 0;

// Sequence tracking
let outgoingSequence = 0; // Next command to send
let incomingSequence = 0; // Last acknowledged command from server
let validsequence = 0; // Last valid packet-entity server sequence (0 = no valid data yet)
let serverSequence = 0; // Latest server frame sequence received (from svc_serversequence)
let hasServerState = false; // Have authoritative local player state for prediction baseline
// the command whose state is the server's, as received: see pmUnroundOrigin
let _roundedSequence = -1;

// Predicted position (used for rendering)
export const clSimorg = new Float32Array(3); // Simulated/predicted origin
export const clSimvel = new Float32Array(3); // Simulated/predicted velocity
export const clSimangles = new Float32Array(3); // Simulated angles

// Estimated latency for timing
let clsLatency = 0;

// HUD ping readout (sbarDrawPing): the last clCalcPing result, in ms or
// -1, and when it was taken. QW's scoreboard asks for new ping times every
// two seconds (QW/client/sbar.c Sbar_DeathmatchOverlay, cl.last_ping_request).
let clDisplayping = -1;
let clLastPingRequest = 0;

// Prediction target time, in the realtime / senttime clock. QW stores this
// in cl.time, but here cl.time stays in server time for clLerpPoint,
// dlights and the rest of the NQ client (PRED-1).
let clPredtime = 0;

// clGetOutgoingSequence / clGetIncomingSequence
export function clGetOutgoingSequence(): number {
  return outgoingSequence;
}
export function clGetIncomingSequence(): number {
  return incomingSequence;
}

/**
 * Called when we receive valid entity/player data from server.
 * Set to 0 to invalidate (e.g., on error or disconnect).
 */
export function clSetValidSequence(seq: number): void {
  _validTime = cl.mtime[0];
  validsequence = seq;
  // Not in C: the snapshots read since the last move went out, for
  // clc_delta, so the server can tell one it never got (csqc.ts)
  if (seq === 0) {
    ackedCount = 0;
  } else if (ackedCount === 0 || acked[ackedCount - 1] !== seq) {
    if (ackedCount === ACKED_MAX) {
      acked.copyWithin(0, 1);
      ackedCount--;
    }
    acked[ackedCount++] = seq;
  }
}

const ACKED_MAX = 8;
const acked = new Int32Array(ACKED_MAX);
let ackedCount = 0;

/**
 * The snapshots read since this was last called, oldest first (at most the
 * last 8), in `clAckedSequences`. Returns how many.
 */
export function clTakeAckedSequences(): number {
  const count = ackedCount;
  ackedCount = 0;
  return count;
}

/** What clTakeAckedSequences counted */
export const clAckedSequences: Int32Array = acked;

/** Returns the current validsequence value. */
export function clGetValidSequence(): number {
  return validsequence;
}

/** Access the prediction frame buffer (indexed by client outgoingSequence). */
export function clGetFrame(seq: number): Frame {
  return frames[seq & UPDATE_MASK];
}

/**
 * Access the entity frame buffer (indexed by serverSequence).
 * Separate from prediction frames to avoid namespace conflicts.
 */
export function clGetEntityFrame(seq: number): EntityFrame {
  return entityFrames[seq & UPDATE_MASK];
}

// clGetServerSequence / clSetServerSequence
//
// Server frame sequence tracking for delta compression.
export function clGetServerSequence(): number {
  return serverSequence;
}
export function clSetServerSequence(seq: number): void {
  serverSequence = seq;
}

/** Called when server acknowledges a command */
export function clAcknowledgeCommand(sequence: number): void {
  const newestSent = outgoingSequence - 1;
  if (newestSent < 0) {
    return;
  }

  if (sequence > newestSent) {
    sequence = newestSent;
  }

  if (sequence <= incomingSequence) {
    return;
  }

  const frame = frames[sequence & UPDATE_MASK];
  if (frame.sequence !== sequence) {
    return;
  }

  incomingSequence = sequence;

  if (_predictedSequence[sequence & UPDATE_MASK] === sequence) {
    vectorCopy(frame.playerstate.origin, _ackorigin);
    _acksequence = sequence;
  } else {
    _acksequence = -1; // never predicted: nothing to compare
  }

  if (frame.senttime > 0) {
    const observedRTT = hostTiming.realtime - frame.senttime;
    if (observedRTT >= 0 && observedRTT < 2.0) {
      if (clsLatency <= 0) {
        clsLatency = observedRTT;
      } else {
        clsLatency = clsLatency * 0.75 + observedRTT * 0.25;
      }
    }
  }
}

/**
 * svc_moveack: the server names the newest move it read, as QW's netchan
 * acknowledges a sequence (QW/client/net_chan.c), so nothing is guessed.
 * low is its low 16 bits; now is the ack's arrival time (realtime).
 */
export function clAcknowledgeMove(
  low: number,
  now: number = hostTiming.realtime,
): void {
  const newestSent = outgoingSequence - 1;
  // below the acknowledged one: stale, or from before a level change
  const sequence = newestSent - ((newestSent - low) & 0xffff);
  if (newestSent < 0 || sequence <= incomingSequence) {
    return;
  }

  clAcknowledgeCommand(sequence);
  // QW/client/cl_parse.c CL_ParseClientdata: frame->receivedtime = realtime
  const frame = frames[sequence & UPDATE_MASK];
  if (incomingSequence === sequence && frame.receivedtime === -1) {
    frame.receivedtime = now;
  }
}

/**
 * QW/server/sv_main.c SV_CalcPing, measured on the client: the average round
 * trip, in ms, of the commands in the frame window that the server
 * acknowledged (receivedtime - senttime, as QW's CL_ParseClientdata computes
 * latency). Our server only acks inside its sys_ticrate tick, so a sample
 * includes the wait for that tick (up to one client send interval, since the
 * ack names the newest command that arrived) and up to a client frame before
 * the reply is read: input-to-response time, as QW's ping also counts the
 * client's reply delay.
 *
 * The HUD can't use the server's NQ sample (svReadClientMove's sv.time minus
 * the echoed svc_time): on a dedicated server both are tick times, so every
 * sample is 0 or 50 ms.
 *
 * Deviation: returns -1, not QW's 9999, when there is no sample, so the caller
 * can fall back to cl.serverPing (loopback has none).
 */
export function clCalcPing(): number {
  let ping = 0;
  let count = 0;
  for (let i = 0; i < UPDATE_BACKUP; i++) {
    const frame = frames[i];
    if (frame.receivedtime === -1) {
      continue;
    }

    // QW's "Odd latency" bounds (clParseClientdata)
    const latency = frame.receivedtime - frame.senttime;
    if (latency < 0 || latency > 1.0) {
      continue;
    }

    ping += latency;
    count++;
  }

  if (count === 0) {
    return -1;
  }

  return Math.round((ping / count) * 1000);
}

/**
 * The ping the HUD shows, in ms, or -1 if there is no client measurement.
 * Refreshed from clCalcPing every two seconds, as QW's scoreboard refreshes
 * its ping times (QW/client/sbar.c). Until the first sample it keeps trying
 * every call.
 */
export function clGetDisplayPing(now: number): number {
  if (clDisplayping === -1 || now - clLastPingRequest > 2) {
    clLastPingRequest = now;
    clDisplayping = clCalcPing();
  }

  return clDisplayping;
}

/** Store a command for prediction replay */
export function clStoreCommand(
  cmd: PmUsercmd,
  senttime: number,
  impulse: number = 0,
  viewtime: number = -1,
  servertime: number = 0,
): number {
  const sequence = outgoingSequence;
  const framenum = outgoingSequence & UPDATE_MASK;
  const frame = frames[framenum];

  // Copy command
  frame.cmd.msec = cmd.msec;
  vectorCopy(cmd.angles, frame.cmd.angles);
  frame.cmd.forwardmove = cmd.forwardmove;
  frame.cmd.sidemove = cmd.sidemove;
  frame.cmd.upmove = cmd.upmove;
  frame.cmd.buttons = cmd.buttons;
  frame.impulse = impulse;
  frame.sequence = sequence;
  frame.senttime = senttime;
  frame.servertime = servertime;
  frame.receivedtime = -1; // we haven't gotten a reply yet (QW CL_SendCmd)
  frame.viewtime = viewtime;
  vectorCopy(cmd.angles, frame.sentAngles);
  frame.teleports = _teleports;
  frame.predicted = _crossCount;

  outgoingSequence++;

  return sequence;
}

// Movetype for the local prediction run: the view player's movetype from its
// last playerinfo (PF_NOCLIP / PF_FLY)
let _clPredmovetype = PM_MOVETYPE_WALK;
/** clRunPlayerPhysics is running a program's #347 move (CSQC) */
let _clProgramMove = false;
// The view player's movetype from its last playerinfo (PF_NOCLIP / PF_FLY)
let _clServermovetype = PM_MOVETYPE_WALK;
// from the view player's own prediction: clientMove is shared with the others
let _viewOnLadder = false;

/** Web-only: the view player flies, is in noclip or is on a ladder */
export function clViewFliesOrClimbs(): boolean {
  return _clServermovetype !== PM_MOVETYPE_WALK || _viewOnLadder;
}
// Seconds of the view player's teleport_time left, from its last playerinfo
let _clServerteleport = 0;
// The view player's PF_NOPREDICT from its last playerinfo: the server's
// position, unpredicted
let _clServerNoPredict = false;

// Temporary player state for other-player prediction
const _predFrom = new PlayerState();
const _predTo = new PlayerState();

// Cached buffers for clPredictUsercmd split-command path (Golden Rule #4)
const _splitTemp = [new PlayerState(), new PlayerState()];
// The longest move CL_PredictUsercmd runs, in msec (FTEQW cl_pred.c's cap)
const MAX_PRED_MSEC = 1000;

/**
 * Calculate predicted positions for all other players.
 * Uses full physics prediction (clPredictUsercmd) when movement commands
 * are available from svc_playerinfo, otherwise the server position.
 * Ported from QuakeWorld cl_ents.c
 *
 * Every call starts from the server state (stateOrigin / stateVelocity),
 * so calling this more than once per frame doesn't compound the
 * extrapolation. Other players are traced against the world and brush
 * entities only, as in QW, where clPredictMove has restored numphysent
 * before clSetUpPlayerPrediction(true) runs. The physents are built here,
 * so the result does not depend on whatever the last clPredictMove left in
 * pmove (it also includes the player being predicted), and it also works on
 * a listen server, where clPredictMove never runs.
 *
 * Not in QW: unless cl_predict_players is set, other players are not
 * extrapolated but put `frac` (clLerpPoint's) of the way from the previous
 * snapshot to the newest, and so does dopred = false (demo playback, which
 * does not extrapolate).
 * @see QW/client/cl_ents.c CL_SetUpPlayerPrediction
 */
export function clSetUpPlayerPrediction(
  dopred: boolean,
  frac: number = 1,
): void {
  // Calculate player time - slightly ahead to compensate for latency
  let playertime = hostTiming.realtime - clsLatency + 0.02;
  if (playertime > hostTiming.realtime) {
    playertime = hostTiming.realtime;
  }

  let physentsReady = false;

  // Process all potential player slots
  // Ported from QW cl_ents.c - reads from predicted_players[] data
  // (populated by clSetPlayerInfo from svc_playerinfo messages)
  for (let j = 0; j < MAX_CLIENTS; j++) {
    const pplayer = predictedPlayers[j];

    // QuakeWorld behavior: only consider players updated in the current
    // server frame. This avoids stale players lingering as active.
    if (pplayer.serverSequence !== serverSequence) {
      pplayer.active = false;
      continue;
    }

    // Skip if no model
    if (pplayer.modelindex <= 0) {
      pplayer.active = false;
      continue;
    }

    pplayer.active = true;

    // For the local player, use our predicted position
    if (j + 1 === cl.playerentity) {
      if (clState.clPredictionActive) {
        vectorCopy(clSimorg, pplayer.origin);
        vectorCopy(clSimvel, pplayer.velocity);
      } else {
        vectorCopy(pplayer.stateOrigin, pplayer.origin);
        vectorCopy(pplayer.stateVelocity, pplayer.velocity);
      }
      continue;
    }

    vectorCopy(pplayer.stateOrigin, pplayer.origin);
    vectorCopy(pplayer.stateVelocity, pplayer.velocity);
    vectorCopy(pplayer.cmd.angles, pplayer.angles);

    // Demos hold every frame the server sent, so nothing is extrapolated,
    // but the players are still put between the snapshots.
    if (dopred === false || cl_predict_players.value === 0) {
      // at the render time (lerp.ts); not in its snapshot yet, the newest
      if (clLerpFromSequence() < 0) {
        clInterpolatePlayer(pplayer, frac);
      } else {
        clLerpPlayer(j, pplayer.origin, pplayer.angles);
      }
      continue;
    }

    // Only predict half the move to minimize overruns (QW: msec = 500 * dt)
    let msec = (500 * (playertime - pplayer.msgtime)) | 0;

    if (msec <= 0) {
      continue; // No prediction - keep svc_playerinfo origin as-is
    }

    // Dead players get no user control on the NQ server
    // (svClientThink) and the QC tosses the body; keep them where
    // the server put them.
    if ((pplayer.flags & PF_DEAD) !== 0) {
      continue;
    }
    // nor where the server doesn't move them as prediction can
    if ((pplayer.flags & PF_NOPREDICT) !== 0) {
      continue;
    }

    if (msec > 255) {
      msec = 255;
    }

    if (physentsReady === false) {
      clSetPhysentsWorld();
      physentsReady = true;
    }

    // Build player state from svc_playerinfo data
    _predFrom.clear();
    vectorCopy(pplayer.stateOrigin, _predFrom.origin);
    vectorCopy(pplayer.stateVelocity, _predFrom.velocity);
    vectorCopy(pplayer.cmd.angles, _predFrom.viewangles);
    _predFrom.weaponframe = pplayer.weaponframe;
    // FL_ONGROUND is not sent for other players: playerMove finds the ground

    // Set the prediction time on the command
    pplayer.cmd.msec = msec;

    // Run full physics prediction
    clPredictUsercmd(_predFrom, _predTo, pplayer.cmd, false, false);

    // Use the predicted result
    vectorCopy(_predTo.origin, pplayer.origin);
  }
}

/**
 * Ironwail cl_main.c CL_RelinkEntities' lerp of origin and angles, for a
 * player: clSetPlayerInfo has made prev equal the newest where there is
 * nothing to lerp from.
 */
function clInterpolatePlayer(pplayer: PredictedPlayer, frac: number) {
  for (let i = 0; i < 3; i++) {
    pplayer.origin[i] = pplayer.prevOrigin[i] +
      frac * (pplayer.stateOrigin[i] - pplayer.prevOrigin[i]);

    let d = pplayer.cmd.angles[i] - pplayer.prevAngles[i];
    if (d > 180) {
      d -= 360;
    } else if (d < -180) {
      d += 360;
    }
    pplayer.angles[i] = pplayer.prevAngles[i] + frac * d;
  }
}

/**
 * Whether the new snapshot has nothing to be lerped from: the player was not
 * in the previous message (Ironwail CL_ParseUpdate's forcelink), or moved over
 * 100 units on an axis, a teleport (clRelinkEntities).
 */
function clPlayerSnaps(pplayer: PredictedPlayer, origin: Vec3Read) {
  return pplayer.mtime !== cl.mtime[1] ||
    Math.abs(origin[0] - pplayer.stateOrigin[0]) > 100 ||
    Math.abs(origin[1] - pplayer.stateOrigin[1]) > 100 ||
    Math.abs(origin[2] - pplayer.stateOrigin[2]) > 100;
}

// Moving brush entities (lifts, doors, trains). Not in QW, whose
// clSetSolidEntities leaves every one at its snapshot origin, so a replay
// that runs past the snapshot is off by the brush's travel in that time. Here
// the last two snapshots give each one a velocity, and the replay moves it on
// as the NQ server does (WinQuake sv_phys.c): the player moves first, then
// the pusher, which takes along a rider or whatever it moves into
// (svPushMove). Turning brushes (svPushRotate) are not predicted.

// Server time of the packet entities in validsequence: clSetServerState runs
// on svc_playerinfo, before they are parsed
let _validTime = 0;

// A snapshot further than this from the last one says nothing about velocity
const MOVER_MAX_GAP = 0.5;
// sv_maxvelocity's default: faster than this is a teleport, not a move
const MOVER_MAX_SPEED = 2000;
// How far past the snapshot a brush is moved on, in time and in units. A lift
// that stops is overshot by up to this travel, which has to stay within what
// the view smooths (SMOOTH_SNAP)
const MOVER_MAX_MSEC = 500;
const MOVER_MAX_TRAVEL = 48;

// The brush entities of the last two snapshots, in entity number order, and
// the newer one's velocities (Golden Rule #4)
const _brushNum = [
  new Int32Array(MAX_PHYSENTS),
  new Int32Array(MAX_PHYSENTS),
];
const _brushOrigin = [
  new Float32Array(3 * MAX_PHYSENTS),
  new Float32Array(3 * MAX_PHYSENTS),
];
const _brushVelocity = new Float32Array(3 * MAX_PHYSENTS);
const _brushCount = [0, 0];
let _brushFlip = 0; // which holds the newer one
let _brushTime = -1; // its server time

// The physents in motion during clPredictMove, and their snapshot origins
const _moverPhysent = new Int32Array(MAX_PHYSENTS);
const _moverBrush = new Int32Array(MAX_PHYSENTS);
const _moverBase = new Float32Array(3 * MAX_PHYSENTS);
const _moverLimit = new Float64Array(MAX_PHYSENTS); // msec it is moved on
let _moverCount = 0;
const _moverPoint = new Float32Array(3);

function clResetMovers() {
  _brushCount[0] = 0;
  _brushCount[1] = 0;
  _brushTime = -1;
  _moverCount = 0;
}

/** Takes each brush entity's velocity from the snapshot at server time time */
function clTrackMovers(time: number) {
  const delta = time - _brushTime;
  if (delta === 0) {
    return;
  }
  const usable = _brushTime >= 0 && delta > 0 && delta <= MOVER_MAX_GAP;
  _brushTime = time;

  const last = _brushFlip;
  _brushFlip ^= 1;
  const num = _brushNum[_brushFlip];
  const origin = _brushOrigin[_brushFlip];
  let count = 0;
  let old = 0;

  const eframe = entityFrames[validsequence & UPDATE_MASK];
  const pak = eframe.packetEntities;
  const total = validsequence === 0 || eframe.invalid ? 0 : pak.numEntities;
  for (let i = 0; i < total && count < MAX_PHYSENTS; i++) {
    if ((pak.solid[i] & PS_BSP) === 0) {
      continue;
    }

    const number = pak.number[i];
    while (old < _brushCount[last] && _brushNum[last][old] < number) {
      old++;
    }
    const known = usable && old < _brushCount[last] &&
      _brushNum[last][old] === number;
    let speed = 0;
    for (let j = 0; j < 3; j++) {
      const at = 3 * count + j;
      origin[at] = pak.origin[3 * i + j];
      _brushVelocity[at] = known ?
        (origin[at] - _brushOrigin[last][3 * old + j]) / delta :
        0;
      speed = Math.max(speed, Math.abs(_brushVelocity[at]));
    }
    if (speed > MOVER_MAX_SPEED) {
      _brushVelocity.fill(0, 3 * count, 3 * count + 3);
    }
    num[count++] = number;
  }
  _brushCount[_brushFlip] = count;
}

/** Lists the physents in motion, after clSetupPMove built them */
function clFindMovers() {
  _moverCount = 0;
  const num = _brushNum[_brushFlip];
  const count = _brushCount[_brushFlip];
  for (let i = 1; i < clientMove.numphysent; i++) {
    const pent = clientMove.physents[i];
    if (pent.model === null) {
      continue;
    }
    let brush = 0;
    while (brush < count && num[brush] !== pent.info) {
      brush++;
    }
    if (brush === count) {
      continue;
    }
    const at = 3 * brush;
    const x = _brushVelocity[at];
    const y = _brushVelocity[at + 1];
    const z = _brushVelocity[at + 2];
    const speed = Math.sqrt(x * x + y * y + z * z);
    if (speed === 0) {
      continue;
    }
    let limit = Math.min(MOVER_MAX_MSEC, MOVER_MAX_TRAVEL / speed * 1000);
    // where the server stops it (PE_PUSHSTOP): a lift at the end of
    // its travel, which the snapshots alone show only a snapshot later
    const stop = clPusherStopTime(pent.info);
    if (stop >= 0) {
      const left = (stop - _validTime) * 1000;
      // a stop is never before its datagram, which _validTime is; the guard
      // keeps a negative limit from moving it backwards
      limit = Math.min(limit, left > 0 ? left : 0);
    }
    _moverLimit[_moverCount] = limit;
    _moverPhysent[_moverCount] = i;
    _moverBrush[_moverCount] = brush;
    for (let j = 0; j < 3; j++) {
      _moverBase[3 * _moverCount + j] = pent.origin[j];
    }
    _moverCount++;
  }
}

/** Puts moving brush i where it is msec past the snapshot */
function clPlaceMover(i: number, msec: number) {
  const origin = clientMove.physents[_moverPhysent[i]].origin;
  const brush = 3 * _moverBrush[i];
  const seconds = Math.min(msec, _moverLimit[i]) / 1000;
  for (let j = 0; j < 3; j++) {
    origin[j] = _moverBase[3 * i + j] + _brushVelocity[brush + j] * seconds;
  }
}

function clPlaceMovers(msec: number) {
  for (let i = 0; i < _moverCount; i++) {
    clPlaceMover(i, msec);
  }
}

/**
 * Draws the first count moving brushes msec past the snapshot, the time of the
 * view, so a rider stays on the floor it was predicted on. clRelinkEntities,
 * which runs first, has lerped them between the last two snapshots.
 */
function clDrawMovers(count: number, msec: number) {
  for (let i = 0; i < count; i++) {
    const pent = clientMove.physents[_moverPhysent[i]];
    const ent = clEntities[pent.info];
    if (ent.model !== pent.model) {
      continue; // not drawn this frame
    }
    clPlaceMover(i, msec);
    vectorCopy(pent.origin, ent.origin);
    clPlaceMover(i, 0);
  }
}

/**
 * After the player's move, from msec to msec past the snapshot: each brush
 * moves on, taking the player along if they stand on it or it moves into them.
 * Anything else stops the player where it is (svPushMove would reverse the
 * brush instead, which the next snapshot shows).
 */
function clRunMovers(from: number, to: number) {
  for (let i = 0; i < _moverCount; i++) {
    const travel = (Math.min(to, _moverLimit[i]) -
      Math.min(from, _moverLimit[i])) / 1000;
    if (travel <= 0) {
      continue;
    }

    const index = _moverPhysent[i];
    // The ground a unit down, not pmove's onground: a step too short for
    // gravity to reach the floor again leaves that unset
    let carried = false;
    if (clientMove.velocity[2] <= 180) {
      vectorCopy(clientMove.origin, _moverPoint);
      _moverPoint[2] -= 1;
      const trace = pmPlayerMove(clientMove, clientMove.origin, _moverPoint);
      carried = trace.ent === index && trace.plane.normal[2] >= 0.7;
    }

    clPlaceMover(i, to);
    const pent = clientMove.physents[index];
    if (!carried) {
      const hull = pent.model!.hulls[1];
      vectorSubtract(clientMove.origin, pent.origin, _moverPoint);
      if (
        pmHullPointContents(hull, hull.firstclipnode, _moverPoint) !==
          CONTENTS_SOLID
      ) {
        continue;
      }
    }

    // svPushEntity: the move is traced without the pusher, so a player on
    // its very surface still goes with it
    const brush = 3 * _moverBrush[i];
    for (let j = 0; j < 3; j++) {
      _moverPoint[j] = clientMove.origin[j] +
        _brushVelocity[brush + j] * travel;
    }
    // passed over as a volume of no contents, not swapped out of the list,
    // so the portals stay last (pmBind)
    const contents = pent.contents;
    pent.contents = CONTENTS_EMPTY;
    const trace = pmPlayerMove(clientMove, clientMove.origin, _moverPoint);
    pent.contents = contents;
    if (!trace.allsolid) {
      vectorCopy(trace.endpos, clientMove.origin);
    }
  }
}

// A packet entity whose vectors make a physent
const _physentState = new EntityState();

/**
 * physents[0] = world, then the solid brush entities. QW does this in
 * clSetSolidEntities, called once per parsed packet; the port rebuilds it
 * for each user so stale player boxes are never left behind.
 */
function clSetPhysentsWorld() {
  clientMove.numphysent = 0;

  if (cl.worldmodel != null) {
    clientMove.physents[0].model = cl.worldmodel;
    clientMove.physents[0].origin.fill(0);
    clientMove.physents[0].info = 0;
    clientMove.physents[0].contents = 0;
    clientMove.physents[0].isportal = false;
    clientMove.numphysent = 1;
  }

  // Add brush entities (doors, platforms) as collision objects
  clSetSolidEntities();
}

/**
 * The contents volume a solid entity's skin makes it (world.ts
 * svEntityContents), or 0. A negative skin arrives as its byte; no model has
 * 128 skins.
 */
function skinContents(skin: number): number {
  return skin >= 128 ? skin - 256 : 0;
}

/**
 * Add solid entities (doors, platforms, lifts, monsters) as collision
 * objects for prediction.
 * Ported from QuakeWorld cl_ents.c
 *
 * QW guesses from the model (hull 1 has a non-zero headnode) because its
 * server never sets U_SOLID. Here the server sends each entity's solidity
 * with PE_SOLID (entity_delta.ts svSetStateSolid): PS_BSP for SOLID_BSP brush
 * entities, which collide with the model's hulls as in QW, and PS_BOX with
 * the entity's v.mins/v.maxs for SOLID_BBOX and SOLID_SLIDEBOX (monsters,
 * exploding boxes). Corpses are SOLID_NOT, so they are not sent as solid.
 *
 * Brush entities go in first, so a crowd of monsters can't push a door or
 * lift out of a full physents list.
 * @see QW/client/cl_ents.c CL_SetSolidEntities
 */
function clSetSolidEntities() {
  if (validsequence === 0) {
    return;
  }

  const eframe = entityFrames[validsequence & UPDATE_MASK];
  if (eframe.invalid) {
    return;
  }

  const pak = eframe.packetEntities;

  // Build solid physents from the current packet-entity snapshot.
  // This mirrors QuakeWorld's CL_SetSolidEntities, which uses the
  // authoritative frame data rather than potentially stale clEntities.
  for (let i = 0; i < pak.numEntities; i++) {
    if ((pak.solid[i] & PS_BSP) === 0 || pak.modelindex[i] === 0) {
      continue;
    }
    const state = pak.load(i, _physentState);

    const model = cl.modelPrecache[state.modelindex];
    if (model == null || model.hulls == null) {
      continue;
    }

    const hull = model.hulls[1];
    if (hull == null) {
      continue;
    }

    if (hull.firstclipnode === 0 && !model.clipbox) {
      continue;
    }

    if (clientMove.numphysent >= clientMove.physents.length) {
      return;
    }

    const pent = clientMove.physents[clientMove.numphysent];
    pent.model = model;
    vectorCopy(state.origin, pent.origin);
    pent.info = state.number;
    pent.contents = skinContents(state.skin);
    pent.isportal = false;
    clientMove.numphysent++;
  }

  for (let i = 0; i < pak.numEntities; i++) {
    if ((pak.solid[i] & PS_BOX) === 0) {
      continue;
    }

    if (clientMove.numphysent >= clientMove.physents.length) {
      return;
    }

    const state = pak.load(i, _physentState);
    const pent = clientMove.physents[clientMove.numphysent];
    pent.model = null; // SOLID_BBOX / SOLID_SLIDEBOX: box collision
    vectorCopy(state.origin, pent.origin);
    vectorCopy(state.mins, pent.mins);
    vectorCopy(state.maxs, pent.maxs);
    pent.info = state.number;
    pent.contents = skinContents(state.skin);
    pent.isportal = false;
    clientMove.numphysent++;
  }
}

/**
 * Set up pmove state for prediction of the local player: world, brush
 * entities, then other players at their server positions.
 */
function clSetupPMove() {
  clSetPhysentsWorld();
}

/**
 * Add other players as collision entities for prediction.
 * Ported from QuakeWorld cl_ents.c. QW uses the positions from
 * clSetUpPlayerPrediction(false), i.e. the server positions.
 * @see QW/client/cl_ents.c CL_SetSolidPlayers
 */
function clSetSolidPlayers(playernum: number) {
  if (cl_solid_players.value === 0) {
    return;
  }

  for (let j = 0; j < MAX_CLIENTS; j++) {
    // Don't overflow the physents array
    if (clientMove.numphysent >= clientMove.physents.length) {
      break;
    }

    const pplayer = predictedPlayers[j];

    // not present this frame
    if (pplayer.serverSequence !== serverSequence || pplayer.modelindex <= 0) {
      continue;
    }

    // Don't add ourselves
    if (j === playernum) {
      continue;
    }

    // Skip dead players - they don't block movement (PF_DEAD flag)
    if ((pplayer.flags & PF_DEAD) !== 0) {
      continue;
    }

    // Add as a solid physics entity using the server position
    const pent = clientMove.physents[clientMove.numphysent];
    pent.model = null; // Use box collision, not BSP
    vectorCopy(pplayer.stateOrigin, pent.origin);
    vectorCopy(playerMins, pent.mins);
    vectorCopy(playerMaxs, pent.maxs);
    pent.info = j; // Store player number
    pent.contents = 0;
    pent.isportal = false;

    clientMove.numphysent++;
  }
}

/**
 * Get the predicted position for a player (for rendering).
 * Returns null if player is not active.
 */
export function clGetPredictedPlayer(
  playernum: number,
): PredictedPlayer | null {
  if (playernum < 0 || playernum >= MAX_CLIENTS) {
    return null;
  }

  const pplayer = predictedPlayers[playernum];
  if (!pplayer.active) {
    return null;
  }

  return pplayer;
}

/**
 * Called from clParsePlayerInfo to set player state from server.
 * This stores the QuakeWorld-style player info for prediction.
 */
export function clSetPlayerInfo(
  playernum: number,
  origin: Vec3Read,
  velocity: Vec3Read,
  frame: number,
  flags: number,
  skin: number,
  effects: number,
  weaponframe: number,
  msec: number,
  cmd: PlayerUsercmd | null,
  modelindex: number | null,
  teleport: number,
  alpha: number = 0,
): void {
  if (playernum < 0 || playernum >= MAX_CLIENTS) {
    return;
  }

  const pplayer = predictedPlayers[playernum];

  // before stateOrigin and serverSequence are overwritten
  if (playernum + 1 !== cl.playerentity && pplayer.serverSequence >= 0) {
    clRecordPlayerMove(playernum, pplayer, origin);
  }

  // QW cl_ents.c CL_ParsePlayerinfo's parsecounttime: when the acknowledged
  // command was sent, so clSetUpPlayerPrediction's latency cancels out.
  // Arrival time where no command is acknowledged (demos).
  const acked = frames[incomingSequence & UPDATE_MASK];
  const sent = acked.sequence === incomingSequence && acked.senttime > 0 ?
    acked.senttime :
    hostTiming.realtime;

  // What to lerp from, before the state is overwritten. A second message
  // with the same server time (paused) leaves it.
  const repeat = pplayer.mtime === cl.mtime[0];
  const snap = repeat === false && clPlayerSnaps(pplayer, origin);
  if (repeat === false && snap === false) {
    vectorCopy(pplayer.stateOrigin, pplayer.prevOrigin);
    vectorCopy(pplayer.cmd.angles, pplayer.prevAngles);
  }

  pplayer.active = true;
  pplayer.msgtime = sent - msec * 0.001;
  pplayer.mtime = cl.mtime[0];
  pplayer.serverSequence = serverSequence;

  if (playernum + 1 === cl.playerentity) {
    _clServermovetype = (flags & PF_NOCLIP) !== 0 ?
      PM_MOVETYPE_NOCLIP :
      (flags & PF_FLY) !== 0 ?
      PM_MOVETYPE_FLY :
      PM_MOVETYPE_WALK;
    _clServerteleport = (flags & PF_TELEPORT) !== 0 ?
      (teleport || 0) * 0.01 :
      0;
    _clServerNoPredict = (flags & PF_NOPREDICT) !== 0;
  }

  vectorCopy(origin, pplayer.stateOrigin);
  vectorCopy(velocity, pplayer.stateVelocity);
  vectorCopy(origin, pplayer.origin);
  vectorCopy(velocity, pplayer.velocity);
  pplayer.frame = frame;
  pplayer.flags = flags;
  pplayer.skin = skin;
  pplayer.effects = effects;
  pplayer.weaponframe = weaponframe;
  pplayer.alpha = alpha;
  pplayer.msec = msec;
  if (modelindex != null) {
    pplayer.modelindex = modelindex;
  }

  // Copy movement command if provided
  if (cmd != null) {
    pplayer.cmd.msec = cmd.msec;
    vectorCopy(cmd.angles, pplayer.cmd.angles);
    pplayer.cmd.forwardmove = cmd.forwardmove;
    pplayer.cmd.sidemove = cmd.sidemove;
    pplayer.cmd.upmove = cmd.upmove;
    pplayer.cmd.buttons = cmd.buttons;
    pplayer.cmd.impulse = cmd.impulse;
  }

  clLerpRecordPlayer(
    serverSequence,
    playernum,
    origin,
    pplayer.cmd.angles,
    snap,
  );

  if (snap) {
    vectorCopy(origin, pplayer.prevOrigin);
    vectorCopy(pplayer.cmd.angles, pplayer.prevAngles);
  }

  // If this is the local player, bridge QW-style svc_playerinfo data
  // into the NQ-style entity system. Players are excluded from
  // svc_packetentities, so clEntities[viewentity] is never updated
  // by entity updates. Without this, the NQ camera (vCalcRefdef)
  // reads stale [0,0,0] from the entity.
  if (playernum + 1 === cl.playerentity) {
    const ent = clEntities[cl.playerentity];

    // Update entity origin directly — vCalcRefdef reads ent.origin
    // for the camera position in single player (sv.active).
    // clRelinkEntities may skip this entity (null model), so we
    // can't rely on it to interpolate msg_origins into ent.origin.
    vectorCopy(origin, ent.origin);

    // Also update msg_origins for interpolation if clRelinkEntities
    // does process the entity (e.g., after model is set)
    vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
    vectorCopy(origin, ent.msgOrigins[0]);

    // Update msgtime so clRelinkEntities doesn't cull the entity
    ent.msgtime = cl.mtime[0];

    if (_acksequence >= 0) {
      clRecordPredictionError(origin);
    }

    // Update prediction frame for clPredictMove (multiplayer path)
    clSetServerState(origin, velocity, cl.onground);
  }
}

// netstats (Icaro, no reference): the rings' figures in a build without
// apps/headless/dev/. The rings go on filling behind the console and the menu (the
// view's holds 17 s at 60 fps), so the figures are also taken just before the
// first record written there.

/** Per metric in clNetStats: count, mean, p95, seconds the records span */
const NETSTATS_STRIDE = 4;
const NETSTATS_NAMES = ["pred error", "view corr", "remote step"] as const;
const _netstatsSorted = new Float64Array(clPlayermoves.capacity);
const _netstatsLive = new Float64Array(
  NETSTATS_NAMES.length * NETSTATS_STRIDE,
);
const _netstatsHeld = new Float64Array(_netstatsLive.length);
let _netstatsHasHeld = false;
/** No record has been written with the console or the menu up */
let _netstatsPlaying = false;

function clNetStatsMenuUp(): boolean {
  return keyState.keyDest === key_console ||
    keyState.keyDest === key_menu;
}

/**
 * One ring's figures into out at at. valueAt is the record's field to sum up,
 * or -1 for the distance from the predicted origin to the server's.
 */
function clNetStat(
  out: Float64Array,
  at: number,
  ring: NetMetricRing,
  timeAt: number,
  valueAt: number,
) {
  const data = ring.data;
  const count = Math.min(ring.total, ring.capacity);
  let sum = 0;
  let oldest = Infinity;
  let newest = -Infinity;
  for (let i = 0; i < count; i++) {
    const r = i * ring.stride;
    const value = valueAt >= 0 ? data[r + valueAt] : Math.hypot(
      data[r + 5] - data[r + 2],
      data[r + 6] - data[r + 3],
      data[r + 7] - data[r + 4],
    );
    _netstatsSorted[i] = value;
    sum += value;
    oldest = Math.min(oldest, data[r + timeAt]);
    newest = Math.max(newest, data[r + timeAt]);
  }

  // unused slots sort to the end
  _netstatsSorted.fill(Infinity, count);
  _netstatsSorted.sort();

  out[at] = count;
  out[at + 1] = count > 0 ? sum / count : 0;
  // nearest rank, as tools/netplay's summaries
  out[at + 2] = count > 0 ? _netstatsSorted[Math.ceil(0.95 * count) - 1] : 0;
  out[at + 3] = count > 0 ? newest - oldest : 0;
}

function clSumNetStats(out: Float64Array) {
  clNetStat(out, 0, clPrederrors, 1, -1);
  clNetStat(out, NETSTATS_STRIDE, clViewcorrections, 0, 1);
  clNetStat(out, 2 * NETSTATS_STRIDE, clPlayermoves, 2, 4);
}

/** Called before each record is written */
function clWatchNetStats() {
  if (!clNetStatsMenuUp()) {
    _netstatsPlaying = true;
  } else if (_netstatsPlaying) {
    _netstatsPlaying = false;
    _netstatsHasHeld = true;
    clSumNetStats(_netstatsHeld);
  }
}

/**
 * What netstats prints, for prediction error, drawn-view correction and
 * remote-player step in turn: count, mean, p95 and seconds spanned. With the
 * console or the menu up, as they were when it opened. The array is reused.
 */
export function clNetStats(): Float64Array {
  if (clNetStatsMenuUp() && !_netstatsPlaying && _netstatsHasHeld) {
    return _netstatsHeld;
  }

  clSumNetStats(_netstatsLive);
  return _netstatsLive;
}

function clNetStatsF() {
  const stats = clNetStats();
  conPrintf(
    stats === _netstatsHeld ?
      "netcode, in units, before the menu\n" :
      "netcode, in units\n",
  );
  conPrintf("            count   mean    p95  secs\n");
  for (let i = 0; i < NETSTATS_NAMES.length; i++) {
    const at = i * NETSTATS_STRIDE;
    if (stats[at] === 0) {
      conPrintf("%-11s%6i\n", NETSTATS_NAMES[i], 0);
      continue;
    }

    conPrintf(
      "%-11s%6i%7.2f%7.2f%6.0f\n",
      NETSTATS_NAMES[i],
      stats[at],
      stats[at + 1],
      stats[at + 2],
      stats[at + 3],
    );
  }

  if (cls.state !== ca_connected || cls.demoplayback) return;
  // -1 on loopback, which isn't counted: a host's own client prints no more
  const loss = netDiagLoss(cls.netcon);
  if (loss < 0) return;
  const ping = clCalcPing();
  if (ping >= 0) conPrintf("ping %i ms\n", ping);
  conPrintf("loss %i%%, choked %i%%\n", loss, netDiagChoke(cls.netcon));
}

function clRecordPredictionError(origin: Vec3Read) {
  clWatchNetStats();
  const data = clPrederrors.data;
  const at = clPrederrors.next();
  data[at] = _acksequence;
  data[at + 1] = hostTiming.realtime;
  for (let i = 0; i < 3; i++) {
    data[at + 2 + i] = _ackorigin[i];
    data[at + 5 + i] = origin[i];
  }

  _acksequence = -1;
}

function clRecordPlayerMove(
  playernum: number,
  pplayer: PredictedPlayer,
  origin: Vec3Read,
) {
  const gap = serverSequence - pplayer.serverSequence;
  if (gap <= 0) {
    return;
  }

  const dx = origin[0] - pplayer.stateOrigin[0];
  const dy = origin[1] - pplayer.stateOrigin[1];
  const dz = origin[2] - pplayer.stateOrigin[2];
  clWatchNetStats();
  const data = clPlayermoves.data;
  const at = clPlayermoves.next();
  data[at] = playernum;
  data[at + 1] = serverSequence;
  data[at + 2] = hostTiming.realtime;
  data[at + 3] = gap;
  data[at + 4] = Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Predict the result of a single user command
 *
 * QW splits moves over 50 ms by recursing on halves (integer msec, so 255 ms
 * runs as 8 x 31 ms). Deviation: this runs the steps the server runs the
 * move in (moveSteps: fractional halves above 100 ms, so 255 ms is 4 x
 * 63.75 ms), in either mode, iteratively with two scratch states. A move
 * longer than MAX_PRED_MSEC runs as that long.
 *
 * dead defaults to the local player's health, as in QW.
 * @see QW/client/cl_pred.c CL_PredictUsercmd
 */
export function clPredictUsercmd(
  from: PlayerState,
  to: PlayerState,
  cmd: PmUsercmd,
  spectator: boolean,
  dead?: boolean,
): void {
  if (dead === undefined) {
    dead = cl.stats[STAT_HEALTH] <= 0;
  }

  // the server's arms: pmove's own for a WALK player, NetQuake's for NOCLIP
  // and FLY, which svPhysicsClientStep still runs (stage 5 PR 6). A
  // program's #347 flies by pmove's own arm, PM_FLY, as the server's does
  const nq = spectator !== true &&
    (_clPredmovetype === PM_MOVETYPE_NOCLIP ||
      (_clPredmovetype === PM_MOVETYPE_FLY && !_clProgramMove));

  // Deviation: QW's msec is a byte. This one isn't (input.ts), so bound
  // it as FTEQW (cl_pred.c) does, which predicts no more than a second;
  // Infinity would halve forever
  const whole = cmd.msec > MAX_PRED_MSEC ? MAX_PRED_MSEC : cmd.msec;
  const steps = moveSteps(whole);
  const msec = whole / steps;

  // a step through a portal turns the view for the steps after it, as the
  // server's svRunMoveSteps goes on with the turned v_angle
  const step = _stepCmd;
  step.msec = cmd.msec;
  vectorCopy(cmd.angles, step.angles);
  step.forwardmove = cmd.forwardmove;
  step.sidemove = cmd.sidemove;
  step.upmove = cmd.upmove;
  step.buttons = cmd.buttons;
  let crossed = false;
  let src = from;
  for (let i = 0; i < steps; i++) {
    const dst = (i === steps - 1) ? to : _splitTemp[i & 1];
    clPredictUsercmdStep(src, dst, step, msec, spectator, dead, nq);
    if (clientMove.crossedPortal) {
      viewTurn(step.angles, clientMove.angles, _stepTurn);
      if (crossed) quatThen(_crossStep, _stepTurn, _crossStep);
      else _crossStep.set(_stepTurn);
      crossed = true;
      vectorCopy(clientMove.angles, step.angles);
    }
    src = dst;
  }
  to.crossed = crossed;
  if (crossed) to.crossTurn.set(_crossStep);
}

const _stepCmd: PmUsercmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};
const _stepTurn = new Float64Array(4);
const _crossStep = new Float64Array(4);

/**
 * Runs one move of player physics for a program's entity, the way prediction
 * runs the view player's: on the world and the solid entities of the last
 * packet, whatever state the entity has, then the physents `addPhysents`
 * adds (the program's own solids, csqc/input.ts). The movetype is pmove's
 * (PM_MOVETYPE_*); dead entities don't jump or swim up.
 *
 * Deviation: the hull is the standard player's, as in prediction. Quakespasm-
 * Spiked's PF_both_pmove sizes it from the entity's mins and maxs, but the
 * BSP hulls here are fixed (pmove.ts).
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_both_pmove
 */
export function clRunPlayerPhysics(
  from: PlayerState,
  to: PlayerState,
  cmd: PmUsercmd,
  movetype: number,
  dead: boolean,
  addPhysents: ((state: PlayerMove) => void) | null,
): void {
  const oldphysent = clientMove.numphysent;
  const oldmovetype = _clPredmovetype;
  // Not FTE's csqc_world yet: a program's move lists no portals, so none
  // from its own world (pmAddWorldPhysents) are taken for the packet's
  const transform = clientMove.portalTransform;
  clientMove.portalTransform = null;
  clSetPhysentsWorld();
  // after the packet's, so the movers' physents keep their places
  if (addPhysents !== null) addPhysents(clientMove);
  _clPredmovetype = movetype;
  _clProgramMove = true;
  try {
    clPredictUsercmd(from, to, cmd, false, dead);
  } finally {
    _clPredmovetype = oldmovetype;
    _clProgramMove = false;
    clientMove.numphysent = oldphysent;
    clientMove.portalTransform = transform;
  }
}

function clPredictUsercmdStep(
  from: PlayerState,
  to: PlayerState,
  cmd: PmUsercmd,
  msec: number,
  spectator: boolean,
  dead: boolean,
  nq: boolean,
) {
  vectorCopy(from.origin, clientMove.origin);
  vectorCopy(cmd.angles, clientMove.angles);
  vectorCopy(from.velocity, clientMove.velocity);

  clientMove.oldbuttons = from.oldbuttons;
  clientMove.waterjumptime = from.waterjumptime;
  clientMove.dead = dead;
  clientMove.spectator = spectator;

  clientMove.nqphysics = nq;
  clientMove.movetype = _clPredmovetype;
  clientMove.onground = from.onground;
  clientMove.waterlevel = from.waterlevel;
  clientMove.watertype = from.watertype;
  clientMove.onladder = from.onladder;
  vectorCopy(from.entangles, clientMove.entangles);
  clientMove.nqvalid = from.nqvalid;
  vectorCopy(from.movedir, clientMove.movedir);
  clientMove.teleporttime = from.teleporttime;
  vectorCopy(from.punchangle, clientMove.punchangle);

  clientMove.cmd.msec = msec;
  vectorCopy(cmd.angles, clientMove.cmd.angles);
  clientMove.cmd.forwardmove = cmd.forwardmove;
  clientMove.cmd.sidemove = cmd.sidemove;
  clientMove.cmd.upmove = cmd.upmove;
  clientMove.cmd.buttons = cmd.buttons;

  const start = from.movertime;
  to.movertime = start + msec;
  const movers = _moverCount > 0 && spectator !== true;
  if (movers) {
    clPlaceMovers(start);
  }

  playerMove(clientMove, clientMovevars);

  if (movers) {
    clRunMovers(start, start + msec);
  }

  to.waterjumptime = clientMove.waterjumptime;
  vectorCopy(clientMove.origin, to.origin);
  vectorCopy(clientMove.angles, to.viewangles);
  vectorCopy(clientMove.velocity, to.velocity);
  to.weaponframe = from.weaponframe;

  // Deviation: QW stores the command's buttons here, so a jump held through
  // a fall never jumps on landing. Keep pmove's flag on both arms, as the
  // server keeps FL_JUMPRELEASED (re-set only when the button is up).
  // @see QW/client/cl_pred.c CL_PredictUsercmd
  to.oldbuttons = clientMove.oldbuttons;
  to.teleporttime = clientMove.teleporttime;
  if (nq) {
    to.onground = clientMove.onground;
    to.waterlevel = clientMove.waterlevel;
    to.watertype = clientMove.watertype;
    to.onladder = clientMove.onladder;
    vectorCopy(clientMove.entangles, to.entangles);
    to.nqvalid = clientMove.nqvalid;
    vectorCopy(clientMove.movedir, to.movedir);
    vectorCopy(clientMove.punchangle, to.punchangle);
  } else {
    to.onground = pmGetOnGround(clientMove) !== -1; // Use proper onground from pmove
    to.waterlevel = -1; // QW levels mean something else; recompute if switched
    to.watertype = pmGetWaterType(clientMove);
    to.onladder = false;
    to.nqvalid = false;
    vectorCopy(from.movedir, to.movedir);
    // the server's svClientThink still drops it on a pmove step
    vectorCopy(from.punchangle, to.punchangle);
    nqDropPunchAngle(to.punchangle, msec * 0.001);
  }
}

/** Bound on each _movevars value: far above any real cvar, yet finite. */
const MOVEVARS_LIMIT = 1e9;
const movevarsArgs = new Float64Array(16);

/**
 * Console command handler for _movevars. The server sends this via svc_stufftext
 * during signon to sync physics parameters for client-side prediction.
 * Matches original QuakeWorld's movevars protocol (QW/server/sv_user.c:98-108).
 *
 * Optional extra arguments 11, 12 and 13 carry the NetQuake edgefriction,
 * sv_maxvelocity and sv_altnoclip cvars for the NetQuake-physics mode;
 * servers that don't send them leave the WinQuake defaults. Optional extra
 * arguments 14 and 15 are the mask of the server's sv_gameplayfix_*
 * movement options (phys_cvars.ts NQFIX_*) and its pm_bunnyspeedcap, sent
 * only when one is on, so a _movevars without them means none: they are
 * reset, not left as an earlier server set them.
 *
 * Deviation (FTEQW-style hardening): each value is bounded to
 * +-MOVEVARS_LIMIT, and a command with a NaN is ignored. qAtof returns
 * Infinity for a long number, and a non-finite gravity or speed hung the
 * hull trace in prediction. QW's C trusts the server here.
 */
function clMovevarsF() {
  const argc = cmdArgc();
  if (argc < 11) {
    return;
  }

  const v = movevarsArgs;
  const count = argc < 17 ? argc - 1 : 16;
  for (let i = 0; i < count; i++) {
    let x = qAtof(cmdArgv(i + 1));
    if (Number.isNaN(x)) {
      conPrintf("_movevars: ignored a value that is not a number\n");
      return;
    }
    if (x > MOVEVARS_LIMIT) x = MOVEVARS_LIMIT;
    else if (x < -MOVEVARS_LIMIT) x = -MOVEVARS_LIMIT;
    v[i] = x;
  }

  clientMovevars.gravity = v[0];
  clientMovevars.stopspeed = v[1];
  clientMovevars.maxspeed = v[2];
  clientMovevars.spectatormaxspeed = v[3];
  clientMovevars.accelerate = v[4];
  clientMovevars.airaccelerate = v[5];
  clientMovevars.wateraccelerate = v[6];
  clientMovevars.friction = v[7];
  clientMovevars.waterfriction = v[8];
  clientMovevars.entgravity = v[9];
  if (count >= 11) {
    clientMovevars.edgefriction = v[10];
  }
  if (count >= 12) {
    clientMovevars.maxvelocity = v[11];
  }
  if (count >= 13) {
    clientMovevars.altnoclip = v[12];
  }
  clientMovevars.gameplayfix = count >= 14 ? v[13] | 0 : 0;
  clientMovevars.bunnyspeedcap = count >= 15 ? v[14] : 0;
  // the QuakeC water drag the server predicts (sv_predict_waterdrag)
  clientMovevars.waterdrag = count >= 16 ? v[15] : 0;
}

// Renderer/network isolation: the partial command clPredictMove runs
// between ticks, and the state it predicts
const _partialcmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};
const _partialstate = new PlayerState();

/**
 * Renderer/network isolation (host.ts): render frames run between the 72 Hz
 * commands, and without this the view would stay on the last command's
 * state until the next one. Not in QW, which sends a command every frame.
 *
 * Predicts from the newest command's state (last) for the game time that
 * hasn't been sent yet (hostNetaccum), with the newest command's moves and
 * buttons and the angles the next command will send. The next command
 * covers that same time, so the view runs on into it rather than snapping.
 * With no time to predict, the state is the newest command's.
 */
function clPredictPartialMove(last: Frame) {
  const msec = hostTiming.hostNetaccum * 1000;
  if (msec <= 0) {
    _partialstate.copyFrom(last.playerstate);
    return;
  }

  clPredictUsercmd(
    last.playerstate,
    _partialstate,
    clPartialCmd(last, msec),
    false,
  );
}

/** The command the next tick would send, msec long so far */
function clPartialCmd(last: Frame, msec: number): PmUsercmd {
  const cmd = _partialcmd;
  cmd.msec = msec < 255 ? msec : 255;
  const angles = clMoveAngles();
  for (let i = 0; i < 3; i++) {
    cmd.angles[i] = clQuantizeAngle(angles[i]);
  }
  cmd.forwardmove = last.cmd.forwardmove;
  cmd.sidemove = last.cmd.sidemove;
  cmd.upmove = last.cmd.upmove;
  cmd.buttons = last.cmd.buttons;
  return cmd;
}

// What the last frame's view showed, so that a replay from a newer snapshot
// can predict the same instant again: the difference is the correction
const VIEW_NONE = 0; // nothing to compare
const VIEW_LERP = 1; // fraction _view_param of the way into command _view_seq
const VIEW_PARTIAL = 2; // _view_param msec past command _view_seq
let _viewMode = VIEW_NONE;
let _viewSeq = 0;
let _viewParam = 0;
const _viewOrigin = new Float32Array(3);
// The command VIEW_PARTIAL ran past the stored ones (Golden Rule #4)
const _viewCmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};
let _viewSnapshot = false; // a server state arrived since that view
const _viewMoved = new Float32Array(3);
const _viewStates = [new PlayerState(), new PlayerState()];

function clRecordView(
  mode: number,
  seq: number,
  param: number,
  origin: Vec3Read,
  cmd: PmUsercmd | null = null,
) {
  _viewMode = mode;
  _viewSeq = seq;
  _viewParam = param;
  vectorCopy(origin, _viewOrigin);
  if (cmd !== null) {
    _viewCmd.msec = cmd.msec;
    vectorCopy(cmd.angles, _viewCmd.angles);
    _viewCmd.forwardmove = cmd.forwardmove;
    _viewCmd.sidemove = cmd.sidemove;
    _viewCmd.upmove = cmd.upmove;
    _viewCmd.buttons = cmd.buttons;
  }
}

/**
 * The state of command seq under this frame's replay, which reached command
 * last: seq is run on from there if the replay stopped short of it
 */
function clViewState(seq: number, last: number): PlayerState {
  let state = frames[Math.min(seq, last) & UPDATE_MASK].playerstate;
  for (let s = last + 1; s <= seq; s++) {
    const to = _viewStates[s & 1];
    clPredictUsercmd(state, to, frames[s & UPDATE_MASK].cmd, false);
    state = to;
  }
  return state;
}

/**
 * Into _view_moved: where this frame's replay puts the instant the last view
 * showed, less where that view was. Zero without a newer server state.
 */
function clViewMoved(last: number) {
  _viewMoved.fill(0);
  const snapshot = _viewSnapshot;
  _viewSnapshot = false;
  const seq = _viewSeq;
  if (
    !snapshot || _viewMode === VIEW_NONE ||
    seq < incomingSequence || seq >= outgoingSequence
  ) {
    return;
  }

  const state = clViewState(seq, last);
  if (_viewMode === VIEW_PARTIAL) {
    const to = _viewStates[(seq + 1) & 1];
    clPredictUsercmd(state, to, _viewCmd, false);
    vectorSubtract(to.origin, _viewOrigin, _viewMoved);
  } else if (seq === incomingSequence) {
    vectorSubtract(state.origin, _viewOrigin, _viewMoved);
  } else {
    const from = frames[(seq - 1) & UPDATE_MASK].playerstate.origin;
    for (let i = 0; i < 3; i++) {
      _viewMoved[i] = from[i] + _viewParam * (state.origin[i] - from[i]) -
        _viewOrigin[i];
    }
  }
}

/**
 * Takes the frame's correction into the view's offset, which decays, and
 * records both the correction and how far it moved the drawn view
 */
function clCorrectView(last: number) {
  clViewMoved(last);
  const msec = Math.max(0, (hostTiming.realtime - _smoothTime) * 1000);
  _smoothTime = hostTiming.realtime;
  const keep = Math.exp(-msec / SMOOTH_MSEC);

  const x = _viewMoved[0];
  const y = _viewMoved[1];
  const z = _viewMoved[2];
  // the older corrections' offset decays; this one is hidden whole at first
  let ox = clSimsmooth[0] * keep - x;
  let oy = clSimsmooth[1] * keep - y;
  let oz = clSimsmooth[2] * keep - z;
  const snap = _moverCount > 0 ? SMOOTH_SNAP_MOVER : SMOOTH_SNAP;
  if (Math.hypot(ox, oy, oz) > snap) {
    ox = oy = oz = 0;
  }

  clWatchNetStats();
  const at = clViewcorrections.next();
  clViewcorrections.data[at] = hostTiming.realtime;
  clViewcorrections.data[at + 1] = Math.hypot(
    x + ox - clSimsmooth[0],
    y + oy - clSimsmooth[1],
    z + oz - clSimsmooth[2],
  );
  clViewcorrections.data[at + 2] = Math.hypot(x, y, z);

  clSimsmooth[0] = ox;
  clSimsmooth[1] = oy;
  clSimsmooth[2] = oz;
}

/** The view has nothing to carry on from: no comparison and no offset */
function clDropView() {
  _viewMode = VIEW_NONE;
  clSimsmooth.fill(0);
}

/**
 * Web-only: whether the client is in step with its server, which is then not
 * predicted: only on a lockstep step (hostFrameStep), which runs the server's
 * tick and reads its reply in the same frame. Any other server, single
 * player's included, ticks in a Worker on its own clock, a frame behind the
 * input, so its client predicts and interpolates as a joiner does.
 * A player the server doesn't move as prediction can is PF_NOPREDICT's.
 */
export function clServerInStep(): boolean {
  return hostTiming.hostStepped;
}

/**
 * Whether this tab's single-player server stands still: in the console or a
 * menu it runs neither the player's moves nor its physics (svMovesRun,
 * serverFrame), though it acknowledges the moves and sends snapshots. The
 * prediction stands still with it, as for a pause. Icaro's own: QW's client
 * has no listen server; NetQuake's doesn't predict.
 */
function clLocalServerStill(): boolean {
  const server = localServer();
  return server.active && server.maxClients <= 1 &&
    keyState.keyDest !== key_game;
}

/**
 * Main prediction function - called each frame to predict local player position
 * @see QW/client/cl_pred.c CL_PredictMove
 */
export function clPredictMove(): void {
  if (cl_pushlatency.value > 0) {
    cl_pushlatency.value = 0;
  }

  if (cl.paused !== 0 || clLocalServerStill()) {
    return;
  }

  // Calculate the time we want to be at. QW writes this to cl.time; the
  // port keeps it separate so cl.time stays in server time (PRED-1).
  clPredtime = hostTiming.realtime - clsLatency -
    cl_pushlatency.value * 0.001;
  if (clPredtime > hostTiming.realtime) {
    clPredtime = hostTiming.realtime;
  }

  if (cl.intermission !== 0) {
    clDropView();
    return;
  }

  // Check if we have authoritative local-player state to predict from
  if (hasServerState === false) {
    return;
  }

  // Check if we have valid frames to predict from
  if (outgoingSequence - incomingSequence >= UPDATE_BACKUP - 1) {
    clDropView();
    return;
  }

  vectorCopy(cl.viewangles, clSimangles);

  // Get the last acknowledged frame from server
  const from = frames[incomingSequence & UPDATE_MASK];

  // If prediction is disabled, just use server position. A dead player
  // gets no user control on the NQ server (svClientThink returns early)
  // and the QC tosses the body, so use the server position then too, as for
  // a player the server doesn't move as prediction can (PF_NOPREDICT).
  if (
    cl_nopred.value !== 0 || clServerInStep() || _clServerNoPredict ||
    cl.stats[STAT_HEALTH] <= 0
  ) {
    vectorCopy(from.playerstate.velocity, clSimvel);
    vectorCopy(from.playerstate.origin, clSimorg);
    clState.clSimonground = from.playerstate.onground ? 0 : -1;
    clState.clPredictionActive = true;
    clDropView();
    // no replay to match the crossings waiting for their turns with: those
    // the server has not turned the view for are undone all the same
    if (clUndoStaleCrossings()) {
      clRebuildMoves();
      vectorCopy(cl.viewangles, clSimangles);
    }
    return;
  }

  // Set up pmove for collision: world and brush entities, then the
  // other players, which are dropped again afterwards (QW oldphysent)
  clSetupPMove();
  clTrackMovers(_validTime);
  clFindMovers();
  // before the other players, whose positions here are stale
  if (_roundedSequence === incomingSequence) {
    if (_clServermovetype !== PM_MOVETYPE_NOCLIP) {
      pmUnroundOrigin(clientMove, from.playerstate.origin);
    }
    _roundedSequence = -1;
  }
  const oldphysent = clientMove.numphysent;
  clSetSolidPlayers(cl.playerentity - 1);
  // last: a physent after them would switch them off (pmove.ts pmBind)
  clAddPortalsOfPacket();
  clReplayBegin();

  // The server sends the view player's movetype with its playerinfo
  _clPredmovetype = _clServermovetype;

  // Predict forward from acknowledged state
  let to = null;
  let lastFrom = from;
  let i;

  for (
    i = 1;
    i < UPDATE_BACKUP - 1 && incomingSequence + i < outgoingSequence;
    i++
  ) {
    to = frames[(incomingSequence + i) & UPDATE_MASK];
    clPredictUsercmd(lastFrom.playerstate, to.playerstate, to.cmd, false);
    _predictedSequence[(incomingSequence + i) & UPDATE_MASK] = to.sequence;
    if (to.playerstate.crossed) clReplayCrossing(to);

    if (to.senttime >= clPredtime) {
      break;
    }

    lastFrom = to;
  }

  // Before the view below, which shares the scratch state
  const newest = to !== null ? to.sequence : incomingSequence;
  clReplayEnd(newest);
  // the view's angles as the replay's crossings left them (the gun's, the
  // view's roll)
  vectorCopy(cl.viewangles, clSimangles);
  _viewOnLadder = (to ?? from).playerstate.onladder;
  if (i !== UPDATE_BACKUP - 1) {
    clCorrectView(newest);
  } else {
    clDropView();
  }

  // Between isolated ticks, run on from the newest command. If the server
  // has acknowledged it already (no command to predict), from the
  // acknowledged state, whose command is the newest.
  let partial = false;
  let partialMsec = 0;
  if (hostTiming.hostNetinterval > 0 && i !== UPDATE_BACKUP - 1) {
    const last = to !== null ? to : from;
    // sequence is -1 in a slot no command has used (after a reset)
    if (last.sequence >= 0 && last.sequence === outgoingSequence - 1) {
      clPredictPartialMove(last);
      partialMsec = Math.max(0, hostTiming.hostNetaccum * 1000);
      partial = true;
    }
  }

  const movers = _moverCount;
  clPlaceMovers(0);
  _moverCount = 0;
  clientMove.numphysent = oldphysent;
  _clPredmovetype = PM_MOVETYPE_WALK;

  if (partial) {
    // no time to predict leaves _partialcmd stale: the command's own state
    if (partialMsec > 0) {
      clRecordView(
        VIEW_PARTIAL,
        newest,
        partialMsec,
        _partialstate.origin,
        _partialcmd,
      );
    } else {
      clRecordView(VIEW_LERP, newest, 1, _partialstate.origin);
    }
    clDrawMovers(movers, _partialstate.movertime);
    vectorCopy(_partialstate.velocity, clSimvel);
    vectorCopy(_partialstate.origin, clSimorg);
    clState.clSimonground = _partialstate.onground ? 0 : -1;
    clState.clPredictionActive = true;
    return;
  }

  // net hasn't delivered packets in a long time...
  if (i === UPDATE_BACKUP - 1 || to == null) {
    // every command acknowledged: the view stays on the server's state
    if (to === null) {
      clRecordView(VIEW_LERP, newest, 1, clSimorg);
    }
    clDrawMovers(movers, 0);
    return;
  }

  // Interpolate some fraction of the final frame
  let f;
  if (to.senttime === lastFrom.senttime) {
    f = 0;
  } else {
    f = (clPredtime - lastFrom.senttime) / (to.senttime - lastFrom.senttime);
    if (f < 0) f = 0;
    if (f > 1) f = 1;
  }

  // Check for teleport (large position change), or a portal's crossing,
  // which may be a short way through the wall
  for (let i = 0; i < 3; i++) {
    if (
      to.playerstate.crossed ||
      Math.abs(lastFrom.playerstate.origin[i] - to.playerstate.origin[i]) > 128
    ) {
      // Teleported, so don't lerp
      clDrawMovers(movers, to.playerstate.movertime);
      vectorCopy(to.playerstate.velocity, clSimvel);
      vectorCopy(to.playerstate.origin, clSimorg);
      clState.clSimonground = to.playerstate.onground ? 0 : -1;
      clState.clPredictionActive = true;
      clDropView();
      return;
    }
  }

  const start = lastFrom.playerstate.movertime;
  clDrawMovers(movers, start + f * (to.playerstate.movertime - start));

  // Interpolate position and velocity
  for (let i = 0; i < 3; i++) {
    clSimorg[i] = lastFrom.playerstate.origin[i] +
      f * (to.playerstate.origin[i] - lastFrom.playerstate.origin[i]);
    clSimvel[i] = lastFrom.playerstate.velocity[i] +
      f * (to.playerstate.velocity[i] - lastFrom.playerstate.velocity[i]);
  }

  // with the commands run out the view is the newest one's state, though f is 0
  clRecordView(VIEW_LERP, newest, to === lastFrom ? 1 : f, clSimorg);

  // Set predicted onground state (use the latest predicted frame)
  clState.clSimonground = to.playerstate.onground ? 0 : -1;
  clState.clPredictionActive = true;
}

/**
 * Called when we receive authoritative state from server
 * Updates the acknowledged frame's player state
 */
export function clSetServerState(
  origin: Vec3Read,
  velocity: Vec3Read,
  onground: boolean,
): void {
  const frame = frames[incomingSequence & UPDATE_MASK];
  vectorCopy(origin, frame.playerstate.origin);
  vectorCopy(velocity, frame.playerstate.velocity);
  frame.playerstate.onground = onground;
  // waterlevel belongs to the predicted origin, not the server's
  frame.playerstate.waterlevel = -1;
  // the server's teleport_time and punchangle for the acknowledged move
  frame.playerstate.teleporttime = _clServerteleport;
  vectorCopy(cl.punchangle, frame.playerstate.punchangle);
  hasServerState = true;
  _viewSnapshot = true;
  frame.playerstate.movertime = 0;
  _roundedSequence = incomingSequence;
}

/** @see QW/client/cl_pred.c CL_InitPrediction */
export function clInitPrediction(): void {
  cvarRegisterVariable(cl_pushlatency);
  cvarRegisterVariable(cl_nopred);
  cvarRegisterVariable(cl_solid_players);
  cvarRegisterVariable(cl_predict_players);
  // SERVER_OK: signon.ts svWriteMovevars, every signon (prediction)
  cmdAddCommand("_movevars", clMovevarsF, SERVER_OK);
  cmdAddCommand("netstats", clNetStatsF);
  pmoveInit();
}

/** The newest turn of the view seen (svc_icaro_teleport), for clc_move */
export function clTeleportCount(): number {
  return _teleports;
}

/**
 * The turns of the view in an svc_icaro_teleport: the newest one's number,
 * and the last `count` turns up to it, oldest first, each its kind (TURN_*),
 * for a crossing the sequence of the move that made it, and its rotation (4
 * floats). The new ones are kept by number, and taken in order:
 * - a TURN_SET (svc_setangle's) sets the view, by `takeSet` with its index,
 *   and the crossings waiting for their turns are forgotten: the view is set
 *   whatever they did;
 * - a crossing stands for the waiting crossing the prediction turned the
 *   view by that is nearest its move, no more than CROSS_SLACK moves either
 *   side (the older of two as near), and the view is turned by the
 *   difference between the two turns (none, unless the portal moved); else
 *   the prediction missed it and the view is turned by it.
 * Turns older than those here, lost, are none; the waiting crossings made
 * before the first crossing here were among them, and are forgotten as
 * they are, that many lost turns counted crossings, as the moves that
 * counted them skip them on the server.
 * Then the commands are turned for the turns since they were made, as the
 * server will turn them (clRebuildMoves), so their replay goes the way the
 * server runs them.
 */
export function clTeleportNote(
  newest: number,
  count: number,
  kinds: ArrayLike<number>,
  sequences: ArrayLike<number>,
  rotations: ArrayLike<number>,
  takeSet: ((index: number) => void) | null,
): void {
  const behind = (newest - _teleports) & 255;
  if (behind === 0) return;
  const mask = TELEPORT_RING - 1;
  const fresh = behind < count ? behind : count;
  // turns the client never got (more than a message carries): none
  const lost = behind - fresh;
  for (let n = lost < TELEPORT_RING ? lost : TELEPORT_RING; n > 0; n--) {
    const at = (newest - fresh - n + 1) & mask;
    _turnKind[at] = TURN_SET;
    _turnRotation.fill(0, at * 4, at * 4 + 3);
    _turnRotation[at * 4 + 3] = 1;
  }
  // the first crossing's move here: the crossings waiting from before it
  // had their turns among those lost
  let first = false;
  let firstSeq = 0;
  for (let e = count - fresh; e < count && !first; e++) {
    if (kinds[e] !== TURN_PORTAL) continue;
    first = true;
    firstSeq = outgoingSequence - ((outgoingSequence - sequences[e]) & 0xffff);
  }
  let forgot = 0;
  let got = false;
  for (let e = count - fresh; e < count; e++) {
    const at = (newest - (count - 1 - e)) & mask;
    const kind = kinds[e];
    _turnKind[at] = kind;
    for (let i = 0; i < 4; i++) {
      _turnRotation[at * 4 + i] = rotations[e * 4 + i];
    }
    if (kind === TURN_PORTAL && !clUnitTurn(_turnRotation, at * 4)) {
      // a broken one: none, so no move is turned to NaN
      _turnRotation.fill(0, at * 4, at * 4 + 3);
      _turnRotation[at * 4 + 3] = 1;
    }
    if (kind !== TURN_PORTAL) {
      if (lost > 0 && first) {
        let n = clCrossingsBefore(firstSeq);
        // not the one the first crossing here would have matched
        const c = clNearestCrossing(firstSeq);
        if (!got && c >= 0 && c < n) n--;
        forgot += n;
      }
      _crossCount = 0;
      if (takeSet !== null) takeSet(e);
      continue;
    }
    got = true;
    // the sequence's 16 bits, as the newest command near it
    const seq = outgoingSequence -
      ((outgoingSequence - sequences[e]) & 0xffff);
    // as kept: a broken one is none, for the view as for the moves
    for (let i = 0; i < 4; i++) _crossBack[i] = _turnRotation[at * 4 + i];
    const c = clNearestCrossing(seq);
    if (c >= 0) {
      // the crossing the prediction made: the view keeps its turn, and
      // takes the server's instead where they differ
      clCrossingInverse(c, _crossInverse);
      quatThen(_crossInverse, _crossBack, _crossBack);
      if (Math.abs(_crossBack[3]) < TURN_SAME) clTurnView(_crossBack);
      clForgetCrossing(c);
    } else {
      // one the prediction missed
      quatThen(TURN_NONE, _crossBack, _crossBack);
      clTurnView(_crossBack);
    }
  }
  // the crossings waiting whose turns were among those lost, made before
  // the first one here: forgotten as they are, not turned back, and the
  // oldest lost turns crossings with no turn, as the moves that counted
  // them skip them on the server
  if (lost > 0 && first) {
    const before = clCrossingsBefore(firstSeq);
    for (let n = before; n > 0; n--) clForgetCrossing(0);
    forgot += before;
    // the lost slots the ring still holds, not wrapping onto those here
    const room = TELEPORT_RING - fresh;
    const filled = lost < room ? lost : room;
    for (let n = filled; n > 0 && forgot > 0; n--, forgot--) {
      _turnKind[(newest - fresh - n + 1) & mask] = TURN_PORTAL;
    }
  }
  _teleports = newest;
  clRebuildMoves();
}

// cos of half the angle under which two turns are taken for one (0.01 deg)
const TURN_SAME = Math.cos(0.01 * Math.PI / 360);
const _crossInverse = new Float64Array(4);
const TURN_NONE = new Float64Array([0, 0, 0, 1]);

/**
 * The waiting crossing nearest command seq, no more than CROSS_SLACK from
 * it (the oldest of two as near), or -1
 */
function clNearestCrossing(seq: number): number {
  let best = -1;
  let bestOff = CROSS_SLACK + 1;
  for (let c = 0; c < _crossCount; c++) {
    const off = Math.abs(_crossSeq[c] - seq);
    if (off < bestOff) {
      best = c;
      bestOff = off;
    }
  }
  return best;
}

/** out = the inverse of waiting crossing c's turn */
function clCrossingInverse(c: number, out: Float64Array): void {
  const at = c * 4;
  out[0] = -_crossTurn[at];
  out[1] = -_crossTurn[at + 1];
  out[2] = -_crossTurn[at + 2];
  out[3] = _crossTurn[at + 3];
}
const _rebuildSkip = new Int32Array(1);

/**
 * Turns each command the server has not answered from its angles as sent,
 * as the server will turn it (teleport.ts svTeleportTurn): by the turns
 * numbered since the turn it had seen, then the crossings still waiting for
 * theirs that were made before it, leaving out the first `predicted`
 * crossings among them, which its angles have already.
 */
function clRebuildMoves(): void {
  const mask = TELEPORT_RING - 1;
  let first = outgoingSequence - UPDATE_BACKUP + 1;
  if (first < 0) first = 0;
  for (let s = first; s < outgoingSequence; s++) {
    const frame = frames[s & UPDATE_MASK];
    if (frame.sequence !== s) continue;
    const angles = frame.cmd.angles;
    vectorCopy(frame.sentAngles, angles);
    const behind = (_teleports - frame.teleports) & 255;
    if (behind > mask) continue;
    _rebuildSkip[0] = frame.predicted;
    applyTurns(
      angles,
      _rebuildSkip,
      _teleports,
      frame.teleports,
      _turnKind,
      _turnRotation,
      mask,
    );
    for (let c = 0; c < _crossCount && _crossSeq[c] < s; c++) {
      if (_rebuildSkip[0] > 0) {
        _rebuildSkip[0]--;
        continue;
      }
      for (let i = 0; i < 4; i++) _crossBack[i] = _crossTurn[c * 4 + i];
      turnView(angles, _crossBack);
    }
  }
}
/**
 * The view turned by the rotation q (teleport_turn.ts), as a crossing turns
 * it: what it is looking at now, not where it looked when the move was made.
 *
 * Deviation from FTEQW, whose view keeps pmove's angles: the roll the turn
 * gives (floor to wall) goes to the view alone, and eases back to level
 * (clPortalRoll); the moves keep the view's own roll.
 */
function clTurnView(q: ArrayLike<number>): void {
  const roll = cl.viewangles[ROLL];
  turnView(cl.viewangles, q);
  let add = cl.viewangles[ROLL] - roll;
  add -= 360 * Math.round(add / 360);
  _portalRoll += add;
  _portalRoll -= 360 * Math.round(_portalRoll / 360);
  cl.viewangles[ROLL] = roll;
}

// seconds the roll a crossing gave the view takes to fall to 1/e
const PORTAL_ROLL_TIME = 0.12;

/**
 * The roll a portal crossing gave the view, for vCalcViewRoll to add, eased
 * back to level by `frametime` seconds more
 */
export function clPortalRoll(frametime: number): number {
  if (_portalRoll === 0) return 0;
  _portalRoll *= Math.exp(-(frametime > 0 ? frametime : 0) / PORTAL_ROLL_TIME);
  if (Math.abs(_portalRoll) < 0.05) _portalRoll = 0;
  return _portalRoll;
}

/** How many of the crossings waiting were made before move seq */
function clCrossingsBefore(seq: number): number {
  let n = 0;
  while (n < _crossCount && _crossSeq[n] < seq) n++;
  return n;
}

/** Whether the 4 numbers of q at `at` are a finite rotation, not zero */
function clUnitTurn(q: ArrayLike<number>, at: number): boolean {
  const len = q[at] * q[at] + q[at + 1] * q[at + 1] + q[at + 2] * q[at + 2] +
    q[at + 3] * q[at + 3];
  return len > 0.5 && len < 2;
}

/**
 * The replay's crossings, in order, are the crossings waiting for the
 * server's turns, in order: a crossing's turn comes with the acknowledgement
 * of its move, so the replay from the acknowledged frame runs each again (a
 * move or two later, if a correction moved it). clReplayCrossing matches the
 * next with frame's: one in another command (a correction moved it) or with
 * another turn (a portal moved) is updated, the view taking the difference;
 * one past those waiting is new, and turns the view. clReplayEnd turns back
 * those the replay, up to its last command, made no more: the portal moved or
 * closed. Each change turns the commands made since as the server will
 * (clRebuildMoves).
 */
function clReplayCrossing(frame: Frame): void {
  const turn = frame.playerstate.crossTurn;
  const e = _crossMatched;
  if (e < _crossCount) {
    _crossMatched++;
    const at = e * 4;
    // the difference: the new turn after the old one's inverse
    clCrossingInverse(e, _crossBack);
    quatThen(_crossBack, turn, _crossBack);
    const turned = Math.abs(_crossBack[3]) < TURN_SAME;
    if (turned) {
      clTurnView(_crossBack);
      for (let i = 0; i < 4; i++) _crossTurn[at + i] = turn[i];
    }
    if (turned || _crossSeq[e] !== frame.sequence) {
      _crossSeq[e] = frame.sequence;
      clRebuildMoves();
    }
    return;
  }
  if (_crossCount === CROSS_MAX) return; // the server's turn will come
  _crossMatched++;
  clTurnView(turn);
  _crossSeq[_crossCount] = frame.sequence;
  for (let i = 0; i < 4; i++) _crossTurn[_crossCount * 4 + i] = turn[i];
  _crossCount++;
  clRebuildMoves();
}

/**
 * Before a replay: the replay's crossings are matched with every waiting
 * one, those of acknowledged moves too. The server's turn for a crossing
 * comes with the acknowledgement of its move (datagram.ts), so one still
 * waiting there is one the server hasn't made, or not yet: the replay from
 * the acknowledged state finds it a move or two later, or not at all
 * (clReplayEnd)
 */
function clReplayBegin(): void {
  _crossMatched = 0;
}

/**
 * Without a replay (prediction off): the crossings the server has not turned
 * the view for CROSS_SLACK moves after their own was acknowledged are turned
 * back. True if any was.
 */
function clUndoStaleCrossings(): boolean {
  let changed = false;
  while (_crossCount > 0 && _crossSeq[0] + CROSS_SLACK <= incomingSequence) {
    clCrossingInverse(0, _crossBack);
    clTurnView(_crossBack);
    clForgetCrossing(0);
    changed = true;
  }
  return changed;
}

/**
 * After a replay up to command `last`: the waiting crossings up to it that
 * the replay made no more are turned back
 */
function clReplayEnd(last: number): void {
  let changed = false;
  while (_crossMatched < _crossCount && _crossSeq[_crossMatched] <= last) {
    clCrossingInverse(_crossMatched, _crossBack);
    clTurnView(_crossBack);
    clForgetCrossing(_crossMatched);
    changed = true;
  }
  if (changed) clRebuildMoves();
}

/** Drops waiting crossing e, the rest moving up */
function clForgetCrossing(e: number): void {
  for (let c = e + 1; c < _crossCount; c++) {
    _crossSeq[c - 1] = _crossSeq[c];
    for (let i = 0; i < 4; i++) {
      _crossTurn[(c - 1) * 4 + i] = _crossTurn[c * 4 + i];
    }
  }
  _crossCount--;
}

/** The packet's portals, after every other physent (portals.ts) */
function clAddPortalsOfPacket(): void {
  if (validsequence === 0) return;
  const eframe = entityFrames[validsequence & UPDATE_MASK];
  if (eframe.invalid) return;
  clAddPortals(clientMove, eframe.packetEntities);
}

const _rotF = new Float32Array(3);
const _rotL = new Float32Array(3);
const _rotU = new Float32Array(3);
const _rotOf = new Float32Array(3);
const _rotOu = new Float32Array(3);
const _rotR = new Float32Array(3);
const _rotU0 = new Float32Array(3);

/**
 * CL_RotateMoves (FTEQW's, builtin 638): turns the angles of the commands the
 * server has not yet answered by `rotation`, as FTEQW does for a program that
 * has just turned the view itself (CSQC_Parse_SetAngles); the replay of the
 * prediction then goes the way the server will run them. The commands as
 * sent are not touched. A turn of the view that Icaro's own revision 9 tells
 * of (clTeleportNote) turns them already, so the caller leaves those out.
 * @see FTEQW engine/client/pr_csqc.c PF_cl_RotateMoves
 */
export function clRotateMoves(rotation: Vec3Read): void {
  angleVectors(rotation, _rotF, _rotL, _rotU);
  // FTEQW's AngleVectorsFLU: forward, left, up
  for (let i = 0; i < 3; i++) _rotL[i] = -_rotL[i];
  let first = outgoingSequence - UPDATE_BACKUP + 1;
  if (first <= incomingSequence) first = incomingSequence + 1;
  for (let s = Math.max(first, 0); s < outgoingSequence; s++) {
    const frame = frames[s & UPDATE_MASK];
    if (frame.sequence !== s) continue;
    const angles = frame.cmd.angles;
    angleVectors(angles, _rotOf, _rotR, _rotOu);
    // each into the turned frame: (v . forward, v . left, v . up)
    const fx = _rotOf[0] * _rotF[0] + _rotOf[1] * _rotF[1] +
      _rotOf[2] * _rotF[2];
    const fy = _rotOf[0] * _rotL[0] + _rotOf[1] * _rotL[1] +
      _rotOf[2] * _rotL[2];
    const fz = _rotOf[0] * _rotU[0] + _rotOf[1] * _rotU[1] +
      _rotOf[2] * _rotU[2];
    const ux = _rotOu[0] * _rotF[0] + _rotOu[1] * _rotF[1] +
      _rotOu[2] * _rotF[2];
    const uy = _rotOu[0] * _rotL[0] + _rotOu[1] * _rotL[1] +
      _rotOu[2] * _rotL[2];
    const uz = _rotOu[0] * _rotU[0] + _rotOu[1] * _rotU[1] +
      _rotOu[2] * _rotU[2];
    // VectorAngles(forward, up): pitch and yaw from the forward vector, then
    // the roll that brings the up vector onto the one given
    const flat = Math.sqrt(fx * fx + fy * fy);
    let pitch: number;
    let yaw: number;
    if (flat === 0) {
      yaw = 0;
      pitch = fz > 0 ? -90 : 90;
    } else {
      yaw = Math.atan2(fy, fx) * (180 / Math.PI);
      pitch = Math.atan2(-fz, flat) * (180 / Math.PI);
    }
    const sp = Math.sin(pitch * (Math.PI / 180));
    const cp = Math.cos(pitch * (Math.PI / 180));
    const sy = Math.sin(yaw * (Math.PI / 180));
    const cy = Math.cos(yaw * (Math.PI / 180));
    _rotU0[0] = sp * cy;
    _rotU0[1] = sp * sy;
    _rotU0[2] = cp;
    const along = ux * sy + uy * -cy; // up . the unrolled right
    const alongUp = ux * _rotU0[0] + uy * _rotU0[1] + uz * _rotU0[2];
    angles[0] = pitch;
    angles[1] = yaw;
    angles[2] = Math.atan2(along, alongUp) * (180 / Math.PI);
  }
}

/** Called on level change or disconnect */
export function clResetPrediction(): void {
  clResetMovers();
  pmClearPhysents(clientMove);
  _teleports = 0;
  _turnKind.fill(TURN_SET);
  _turnRotation.fill(0);
  for (let i = 3; i < TELEPORT_RING * 4; i += 4) _turnRotation[i] = 1;
  _crossCount = 0;
  _crossMatched = 0;
  _portalRoll = 0;
  outgoingSequence = 0;
  incomingSequence = 0;
  validsequence = 0;
  serverSequence = 0;
  hasServerState = false;
  _roundedSequence = -1;
  clsLatency = 0;
  clDisplayping = -1;
  clLastPingRequest = 0;
  clPredtime = 0;
  _clPredmovetype = PM_MOVETYPE_WALK;
  _clServermovetype = PM_MOVETYPE_WALK;
  _viewOnLadder = false;
  _clServerteleport = 0;
  _clServerNoPredict = false;
  clDropView();
  _viewSnapshot = false;
  _smoothTime = 0;

  // sequences restart; the metric rings keep their records
  _predictedSequence.fill(-1);
  _acksequence = -1;

  clSimorg.fill(0);
  clSimvel.fill(0);
  clSimangles.fill(0);
  clState.clSimonground = -1;
  clState.clPredictionActive = false;

  for (let i = 0; i < UPDATE_BACKUP; i++) {
    frames[i].sequence = -1;
    frames[i].senttime = 0;
    frames[i].receivedtime = -1;
    frames[i].playerstate.clear(); // incl. waterjumptime, oldbuttons, onground
    entityFrames[i].packetEntities.numEntities = 0;
    entityFrames[i].invalid = false;
    entityFrames[i].serverSequence = -1;
  }

  // Players from the previous map must not match serverSequence 0
  for (let i = 0; i < MAX_CLIENTS; i++) {
    const pplayer = predictedPlayers[i];
    pplayer.active = false;
    pplayer.serverSequence = -1;
    pplayer.modelindex = 0;
    pplayer.flags = 0;
    pplayer.alpha = 0;
    pplayer.origin.fill(0);
    pplayer.velocity.fill(0);
    pplayer.stateOrigin.fill(0);
    pplayer.stateVelocity.fill(0);
    pplayer.prevOrigin.fill(0);
    pplayer.prevAngles.fill(0);
    pplayer.angles.fill(0);
    pplayer.mtime = -1;
    pplayer.cmd.angles.fill(0);
  }
}

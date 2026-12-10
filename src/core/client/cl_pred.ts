// Origin: Icaro; QW/client/cl_pred.c; QW/client/cl_ents.c; QW/client/cl_parse.c; QW/server/sv_main.c; Ironwail Quake/cl_main.c
// Client-side prediction for smooth movement with low server tick rates

import { SERVER_OK } from "../../platform/trust.ts";
import { VectorCopy, VectorSubtract } from "../common/mathlib.ts";
import type { Vec3Read } from "../common/mathlib.ts";
import { Con_Printf, Q_atof } from "../common/common.ts";
import { Cvar_RegisterVariable, cvar_t } from "../console/cvar.ts";
import { Cmd_AddCommand, Cmd_Argc, Cmd_Argv } from "../console/cmd.ts";
import {
  MAX_PHYSENTS,
  movevars,
  player_maxs,
  player_mins,
  PlayerMove,
  PM_GetOnGround,
  PM_GetWaterType,
  PM_HullPointContents,
  PM_MOVETYPE_FLY,
  PM_MOVETYPE_NOCLIP,
  PM_MOVETYPE_WALK,
  PM_NQ_CheckGround,
  PM_PlayerMove,
  pmove,
  Pmove_Init,
} from "./pmove.ts";
import type { pm_usercmd_t } from "./pmove.ts";
import { CONTENTS_EMPTY, CONTENTS_SOLID } from "../model/bspfile.ts";
import {
  ca_connected,
  cl,
  cl_entities,
  cls,
  packet_entities_t,
} from "./client.ts";
import { keyState } from "../keys/key_state.ts";
import { key_console, key_menu } from "../../platform/ports/input_port.ts";
import { NET_DiagChoke, NET_DiagLoss } from "../net/net_diag.ts";
import { STAT_HEALTH } from "../common/engine_defs.ts";
import {
  PF_DEAD,
  PF_FLY,
  PF_NOCLIP,
  PF_TELEPORT,
  PS_BOX,
  PS_BSP,
} from "../common/protocol_defs.ts";
import { localServer } from "../host/local_server.ts";
import { isXRActive, XR_GetAimAngles } from "../../platform/vid_state.ts";
import { host_timing } from "../host/host_state.ts";
import { cl_state } from "./cl_state.ts";
import {
  CL_LerpFromSequence,
  CL_LerpPlayer,
  CL_LerpRecordPlayer,
} from "./cl_lerp.ts";

// Not in C: CL_QuantizeAngle and CL_MoveAngles belong with cl_input.c's
// CL_SendMove (cl_input.ts re-exports them). Prediction must use the same
// angles, and they live here so this module needn't import cl_input.ts,
// which imports it.

const _xrAimAngles = new Float32Array(3);

/**
 * The angle the server gets back from MSG_WriteAngle16 / MSG_ReadAngle16
 * in clc_move: truncated to 1/65536 of a turn, as a signed short.
 */
export function CL_QuantizeAngle(f: number): number {
  let s = ((f * 65536 / 360) | 0) & 65535;
  if (s > 32767) {
    s -= 65536;
  }
  return s * (360.0 / 65536);
}

/**
 * The angles CL_SendMove sends: the view angles, or in XR the controller's
 * aim, so weapons fire where it points. The server also moves the player
 * along them, so prediction must use the same ones (IN-3).
 */
export function CL_MoveAngles(): Float32Array {
  if (isXRActive() && XR_GetAimAngles(_xrAimAngles)) {
    return _xrAimAngles;
  }
  return cl.viewangles;
}

// CVars
export const cl_nopred = new cvar_t("cl_nopred", "0");
export const cl_pushlatency = new cvar_t("pushlatency", "-999");
export const cl_solid_players = new cvar_t("cl_solid_players", "1");
/**
 * QW's name. Deviation from QW, which defaults it to 1: at 0 other players are
 * drawn one snapshot behind, between the last two (Ironwail cl_main.c
 * CL_LerpPoint), since Icaro's server sends only 20 a second. At 1 they are
 * extrapolated from the newest, as QW's CL_LinkPlayers does.
 */
export const cl_predict_players = new cvar_t("cl_predict_players", "0");
// 1 = predict with pmove's NetQuake-physics mode, which mirrors what the
// server runs (sv_user.ts / sv_phys.ts). 0 = original QuakeWorld pmove.
export const cl_nqpmove = new cvar_t("cl_nqpmove", "1");

/** QW usercmd_t as svc_playerinfo carries it: pmove's fields and the impulse */
export interface player_usercmd_t extends pm_usercmd_t {
  impulse: number;
}

// Predicted player structure (for other players)
class predicted_player_t {
  declare active: boolean;
  declare origin: Float32Array;
  declare velocity: Float32Array;
  declare state_origin: Float32Array;
  declare state_velocity: Float32Array;
  declare prev_origin: Float32Array;
  declare prev_angles: Float32Array;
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
  declare cmd: player_usercmd_t;

  constructor() {
    this.active = false;
    this.origin = new Float32Array(3); // Predicted origin (output, for rendering)
    this.velocity = new Float32Array(3); // Last known velocity
    // Server state from svc_playerinfo. Prediction always starts from
    // here (QW keeps it in frame->playerstate), never from .origin.
    this.state_origin = new Float32Array(3);
    this.state_velocity = new Float32Array(3);
    // What interpolation starts from: the previous snapshot's state_origin
    // and cmd.angles
    this.prev_origin = new Float32Array(3);
    this.prev_angles = new Float32Array(3);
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
const MAX_CLIENTS = 16;
const predicted_players: predicted_player_t[] = [];
for (let i = 0; i < MAX_CLIENTS; i++) {
  predicted_players.push(new predicted_player_t());
}

// Command buffer for prediction
const UPDATE_BACKUP = 64; // Must be power of 2
const UPDATE_MASK = UPDATE_BACKUP - 1;

// Player state for prediction
export class player_state_t {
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
  declare oldorigin: Float32Array;
  declare nqvalid: boolean;
  declare movedir: Float32Array;
  declare teleporttime: number;
  declare punchangle: Float32Array;
  /** msec past the snapshot's server time, which places moving brushes */
  declare movertime: number;

  constructor() {
    this.origin = new Float32Array(3);
    this.velocity = new Float32Array(3);
    this.viewangles = new Float32Array(3);
    this.onground = false;
    this.oldbuttons = 0;
    this.waterjumptime = 0;
    this.weaponframe = 0;
    // NetQuake-physics edict state (see pmove.ts PM_NQ_PlayerMove)
    this.waterlevel = -1; // -1 = unknown, recomputed from origin
    this.watertype = CONTENTS_EMPTY;
    this.onladder = false;
    this.entangles = new Float32Array(3); // ent->v.angles
    this.oldorigin = new Float32Array(3); // ent->v.oldorigin
    this.nqvalid = false; // entangles and oldorigin are a NQ step's
    this.movedir = new Float32Array(3);
    this.teleporttime = 0; // seconds of ent->v.teleport_time left
    this.punchangle = new Float32Array(3);
    this.movertime = 0;
  }

  copyFrom(other: player_state_t): void {
    VectorCopy(other.origin, this.origin);
    VectorCopy(other.velocity, this.velocity);
    VectorCopy(other.viewangles, this.viewangles);
    this.onground = other.onground;
    this.oldbuttons = other.oldbuttons;
    this.waterjumptime = other.waterjumptime;
    this.weaponframe = other.weaponframe;
    this.waterlevel = other.waterlevel;
    this.watertype = other.watertype;
    this.onladder = other.onladder;
    VectorCopy(other.entangles, this.entangles);
    VectorCopy(other.oldorigin, this.oldorigin);
    this.nqvalid = other.nqvalid;
    VectorCopy(other.movedir, this.movedir);
    this.teleporttime = other.teleporttime;
    VectorCopy(other.punchangle, this.punchangle);
    this.movertime = other.movertime;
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
    this.oldorigin.fill(0);
    this.nqvalid = false;
    this.movedir.fill(0);
    this.teleporttime = 0;
    this.punchangle.fill(0);
    this.movertime = 0;
  }
}

// Frame structure - stores command and resulting state for prediction
export class frame_t {
  declare cmd: pm_usercmd_t;
  /** The impulse the command sent, for the clc_moves that repeat it */
  declare impulse: number;
  declare sequence: number;
  declare netsequence: number;
  declare senttime: number;
  declare receivedtime: number;
  /**
   * The server time the frame drew other players at (cl_lerp.ts
   * CL_LerpTime), or -1: revision 6's clc_move sends it with the command
   */
  declare viewtime: number;
  declare playerstate: player_state_t;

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
    this.netsequence = -1; // Transport-level packet sequence used to send this command
    this.senttime = 0; // Time command was sent
    this.receivedtime = -1; // time the ack for this command arrived, or -1 (QW frame_t)
    this.viewtime = -1;
    this.playerstate = new player_state_t();
  }
}

// Entity frame structure - stores packet entity snapshots from server
// Separate from prediction frames because they use different sequence namespaces
class entity_frame_t {
  declare packet_entities: packet_entities_t;
  declare invalid: boolean;
  declare server_sequence: number;

  constructor() {
    this.packet_entities = new packet_entities_t();
    this.invalid = false; // set if parse error
    // server's outgoing sequence for this frame, -1 until one arrives
    // (FTEQW's frameid)
    this.server_sequence = -1;
  }
}

// Prediction frame buffer (indexed by client outgoing_sequence)
const frames: frame_t[] = [];
for (let i = 0; i < UPDATE_BACKUP; i++) {
  frames.push(new frame_t());
}

// Entity frame buffer (indexed by server_sequence)
const entity_frames: entity_frame_t[] = [];
for (let i = 0; i < UPDATE_BACKUP; i++) {
  entity_frames.push(new entity_frame_t());
}

/**
 * A history of fixed-size records that never allocates. Record i (counting
 * from 0 since startup) starts at (i % capacity) * stride in data, and the
 * oldest still held is max(0, total - capacity).
 */
export class netmetric_ring_t {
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

// Netcode metrics (Icaro, no reference), read by src/app/dev/netplay.ts and
// summed up by netstats. Only the view player's and the others' svc_playerinfo feed them, so protocols
// without it record nothing. They are kept across CL_ResetPrediction, so a
// script can read them after a level change or a disconnect.

/**
 * Per acknowledged move: [command sequence, realtime, predicted origin x y z,
 * server origin x y z]
 */
export const cl_prederrors = new netmetric_ring_t(1024, 8);

/**
 * Per snapshot, for each other player also seen in an earlier one: [player
 * number, server sequence, realtime, server sequences since the earlier one,
 * distance between the server origins]
 */
export const cl_playermoves = new netmetric_ring_t(4096, 5);

/**
 * Per predicted frame: [realtime, how far corrections moved the drawn view,
 * beyond the player's own movement, and how far this frame's replay moved
 * what the last view showed, before smoothing]
 */
export const cl_viewcorrections = new netmetric_ring_t(1024, 3);

/**
 * What the view adds to cl_simorg so that a correction decays instead of
 * snapping (Icaro, no reference). Prediction never reads it.
 */
export const cl_simsmooth = new Float32Array(3);
const SMOOTH_MSEC = 100; // time constant of the decay
const SMOOTH_SNAP = 64; // further out than this, the view snaps
let _smooth_time = 0;

// The command CL_PredictMove last predicted into each frame's playerstate
const _predicted_sequence = new Int32Array(UPDATE_BACKUP).fill(-1);
// The acknowledged move's predicted origin, held until the server's arrives:
// CL_SetServerState overwrites the frame's before svc_playerinfo is parsed
const _ackorigin = new Float32Array(3);
let _acksequence = -1; // -1 = no comparison pending

// Sequence tracking
let outgoing_sequence = 0; // Next command to send
let incoming_sequence = 0; // Last acknowledged command from server
let validsequence = 0; // Last valid packet-entity server sequence (0 = no valid data yet)
let server_sequence = 0; // Latest server frame sequence received (from svc_serversequence)
let has_server_state = false; // Have authoritative local player state for prediction baseline

// Predicted position (used for rendering)
export const cl_simorg = new Float32Array(3); // Simulated/predicted origin
export const cl_simvel = new Float32Array(3); // Simulated/predicted velocity
export const cl_simangles = new Float32Array(3); // Simulated angles

// Estimated latency for timing
let cls_latency = 0;

// HUD ping readout (Sbar_DrawPing): the last CL_CalcPing result, in ms or
// -1, and when it was taken. QW's scoreboard asks for new ping times every
// two seconds (QW/client/sbar.c Sbar_DeathmatchOverlay, cl.last_ping_request).
let cl_displayping = -1;
let cl_last_ping_request = 0;

// Prediction target time, in the realtime / senttime clock. QW stores this
// in cl.time, but here cl.time stays in server time for CL_LerpPoint,
// dlights and the rest of the NQ client (PRED-1).
let cl_predtime = 0;

/** Called when we receive server updates to estimate latency */
export function CL_SetLatency(latency: number): void {
  cls_latency = latency;
}

/** Returns the current estimated latency in seconds */
export function CL_GetLatency(): number {
  return cls_latency;
}

// CL_GetOutgoingSequence / CL_GetIncomingSequence
export function CL_GetOutgoingSequence(): number {
  return outgoing_sequence;
}
export function CL_GetIncomingSequence(): number {
  return incoming_sequence;
}

/**
 * Called when we receive valid entity/player data from server.
 * Set to 0 to invalidate (e.g., on error or disconnect).
 */
export function CL_SetValidSequence(seq: number): void {
  _valid_time = cl.mtime[0];
  validsequence = seq;
}

/** Returns the current validsequence value. */
export function CL_GetValidSequence(): number {
  return validsequence;
}

/** Access the prediction frame buffer (indexed by client outgoing_sequence). */
export function CL_GetFrame(seq: number): frame_t {
  return frames[seq & UPDATE_MASK];
}

/**
 * Access the entity frame buffer (indexed by server_sequence).
 * Separate from prediction frames to avoid namespace conflicts.
 */
export function CL_GetEntityFrame(seq: number): entity_frame_t {
  return entity_frames[seq & UPDATE_MASK];
}

// CL_GetServerSequence / CL_SetServerSequence
//
// Server frame sequence tracking for delta compression.
export function CL_GetServerSequence(): number {
  return server_sequence;
}
export function CL_SetServerSequence(seq: number): void {
  server_sequence = seq;
}

/** Called when server acknowledges a command */
export function CL_AcknowledgeCommand(sequence: number): void {
  const newestSent = outgoing_sequence - 1;
  if (newestSent < 0) {
    return;
  }

  if (sequence > newestSent) {
    sequence = newestSent;
  }

  if (sequence <= incoming_sequence) {
    return;
  }

  const frame = frames[sequence & UPDATE_MASK];
  if (frame.sequence !== sequence) {
    return;
  }

  incoming_sequence = sequence;

  if (_predicted_sequence[sequence & UPDATE_MASK] === sequence) {
    VectorCopy(frame.playerstate.origin, _ackorigin);
    _acksequence = sequence;
  } else {
    _acksequence = -1; // never predicted: nothing to compare
  }

  if (frame.senttime > 0) {
    const observedRTT = host_timing.realtime - frame.senttime;
    if (observedRTT >= 0 && observedRTT < 2.0) {
      if (cls_latency <= 0) {
        cls_latency = observedRTT;
      } else {
        cls_latency = cls_latency * 0.75 + observedRTT * 0.25;
      }
    }
  }
}

// Whether the stream numbers moves (PROTOCOL_ICARO revision 3 and up):
// CL_SetProtocol sets it, and CL_SendMove and the acknowledgement read it
export let cl_moveacks = true;
export function CL_SetMoveAcks(value: boolean): void {
  cl_moveacks = value;
}

// Whether the server runs each move for its own length as it reads it
// (PROTOCOL_ICARO revision 5, sv_user.ts SV_RunCmd): CL_SendMove sends the
// lengths and repeats the last moves, and CL_PredictMove replays the moves
// one by one, as QW's does, instead of modelling the server's frames
export let cl_movemsec = true;
export function CL_SetMoveMsec(value: boolean): void {
  cl_movemsec = value;
}

// Whether each move carries the time its frame drew other players at
// (PROTOCOL_ICARO revision 6, sv_antilag.ts): CL_SetProtocol sets it
export let cl_moveviewtime = true;
export function CL_SetMoveViewTime(value: boolean): void {
  cl_moveviewtime = value;
}

/**
 * svc_moveack: the server names the newest move it read, as QW's netchan
 * acknowledges a sequence (QW/client/net_chan.c), so nothing is guessed.
 * low is its low 16 bits; now is the ack's arrival time (realtime).
 */
export function CL_AcknowledgeMove(
  low: number,
  now: number = host_timing.realtime,
): void {
  const newestSent = outgoing_sequence - 1;
  // below the acknowledged one: stale, or from before a level change
  const sequence = newestSent - ((newestSent - low) & 0xffff);
  if (newestSent < 0 || sequence <= incoming_sequence) {
    return;
  }

  CL_AcknowledgeCommand(sequence);
  // QW/client/cl_parse.c CL_ParseClientdata: frame->receivedtime = realtime
  const frame = frames[sequence & UPDATE_MASK];
  if (incoming_sequence === sequence && frame.receivedtime === -1) {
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
 * The HUD can't use the server's NQ sample (SV_ReadClientMove's sv.time minus
 * the echoed svc_time): on a dedicated server both are tick times, so every
 * sample is 0 or 50 ms.
 *
 * Deviation: returns -1, not QW's 9999, when there is no sample, so the caller
 * can fall back to cl.server_ping (loopback and the guessed-ack path have none).
 */
export function CL_CalcPing(): number {
  let ping = 0;
  let count = 0;
  for (let i = 0; i < UPDATE_BACKUP; i++) {
    const frame = frames[i];
    if (frame.receivedtime === -1) {
      continue;
    }

    // QW's "Odd latency" bounds (CL_ParseClientdata)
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
 * Refreshed from CL_CalcPing every two seconds, as QW's scoreboard refreshes
 * its ping times (QW/client/sbar.c). Until the first sample it keeps trying
 * every call.
 */
export function CL_GetDisplayPing(now: number): number {
  if (cl_displayping === -1 || now - cl_last_ping_request > 2) {
    cl_last_ping_request = now;
    cl_displayping = CL_CalcPing();
  }

  return cl_displayping;
}

function _CL_SequenceGTE(sequence: number, baseline: number): boolean {
  return ((sequence - baseline) | 0) >= 0;
}

/**
 * Map a transport-level packet ack to the newest predicted command sent
 * in a packet with sequence <= transport ack. `now` is the ack's arrival
 * time (realtime; tests pass their own clock).
 */
export function CL_AcknowledgeTransportSequence(
  transportAckSequence: number,
  now: number = host_timing.realtime,
): void {
  const newestSent = outgoing_sequence - 1;
  if (newestSent < 0) {
    return;
  }

  const searchEnd = Math.max(
    incoming_sequence + 1,
    outgoing_sequence - UPDATE_BACKUP + 1,
  );
  for (let seq = newestSent; seq >= searchEnd; seq--) {
    const frame = frames[seq & UPDATE_MASK];
    if (frame.sequence !== seq || frame.netsequence < 0) {
      continue;
    }

    if (_CL_SequenceGTE(transportAckSequence, frame.netsequence)) {
      CL_AcknowledgeCommand(seq);

      // QW/client/cl_parse.c CL_ParseClientdata: frame->receivedtime =
      // realtime for the acknowledged command. Only the first ack is
      // stamped: unlike QW's server, which replies once per client
      // packet, ours sends every tick, so later datagrams can ack it again.
      if (incoming_sequence === seq && frame.receivedtime === -1) {
        frame.receivedtime = now;
      }

      return;
    }
  }
}

/**
 * Find which command sequence corresponds to the server update.
 * When we receive a server update at `currentTime`, we acknowledge commands
 * that were sent more than RTT ago.
 * Returns the sequence number, or -1 if not found.
 */
export function CL_FindAcknowledgedSequence(currentTime: number): number {
  // Conservative ack estimate:
  // 1) only consider commands old enough to have likely completed a round trip
  // 2) never regress
  // 3) never jump past the newest command we have sent
  const newestSent = outgoing_sequence - 1;
  if (newestSent <= incoming_sequence) {
    return -1;
  }

  // Require a minimum age before assuming the server has processed a command.
  // Without this guard, high send rates can incorrectly "ack" the newest command
  // every frame, collapsing prediction.
  let minAckAge = cls_latency > 0 ? cls_latency : 0.1;
  if (minAckAge < 0.02) minAckAge = 0.02;
  if (minAckAge > 1.0) minAckAge = 1.0;
  const ackCutoffTime = currentTime - minAckAge;

  let bestSeq = -1;
  const searchStart = newestSent;
  const searchEnd = Math.max(
    incoming_sequence + 1,
    outgoing_sequence - UPDATE_BACKUP + 1,
  );
  for (let seq = searchStart; seq >= searchEnd; seq--) {
    const frame = frames[seq & UPDATE_MASK];
    if (
      frame.sequence === seq && frame.senttime > 0 &&
      frame.senttime <= ackCutoffTime
    ) {
      bestSeq = seq;
      break;
    }
  }

  // Startup fallback: if latency estimate is still settling, advance by at most one
  // command that has at least been sent before now.
  if (bestSeq < 0) {
    const nextSeq = incoming_sequence + 1;
    if (nextSeq <= newestSent) {
      const nextFrame = frames[nextSeq & UPDATE_MASK];
      if (
        nextFrame.sequence === nextSeq && nextFrame.senttime > 0 &&
        nextFrame.senttime <= currentTime
      ) {
        bestSeq = nextSeq;
      }
    }
  }

  if (bestSeq <= incoming_sequence) {
    return -1;
  }

  const ackFrame = frames[bestSeq & UPDATE_MASK];
  if (ackFrame.sequence === bestSeq && ackFrame.senttime > 0) {
    const observedRTT = currentTime - ackFrame.senttime;
    if (observedRTT >= 0 && observedRTT < 2.0) {
      // Exponential moving average
      if (cls_latency <= 0) {
        cls_latency = observedRTT;
      } else {
        cls_latency = cls_latency * 0.75 + observedRTT * 0.25;
      }
    }
  }

  return bestSeq;
}

/** Store a command for prediction replay */
export function CL_StoreCommand(
  cmd: pm_usercmd_t,
  senttime: number,
  netsequence: number = -1,
  impulse: number = 0,
  viewtime: number = -1,
): number {
  const sequence = outgoing_sequence;
  const framenum = outgoing_sequence & UPDATE_MASK;
  const frame = frames[framenum];

  // Copy command
  frame.cmd.msec = cmd.msec;
  VectorCopy(cmd.angles, frame.cmd.angles);
  frame.cmd.forwardmove = cmd.forwardmove;
  frame.cmd.sidemove = cmd.sidemove;
  frame.cmd.upmove = cmd.upmove;
  frame.cmd.buttons = cmd.buttons;
  frame.impulse = impulse;
  frame.sequence = sequence;
  frame.netsequence = netsequence;
  frame.senttime = senttime;
  frame.receivedtime = -1; // we haven't gotten a reply yet (QW CL_SendCmd)
  frame.viewtime = viewtime;

  outgoing_sequence++;

  return sequence;
}

/**
 * Records the transport sequence of a stored command that the net_fakelag cvars
 * delayed: -1 until the driver sends it (Icaro; no reference).
 */
export function CL_SetCommandNetSequence(
  sequence: number,
  netsequence: number,
): void {
  const frame = frames[sequence & UPDATE_MASK];
  if (frame.sequence === sequence) frame.netsequence = netsequence;
}

// Movetype for the local prediction run: the view player's movetype from its
// last playerinfo (PF_NOCLIP / PF_FLY)
let _cl_predmovetype = PM_MOVETYPE_WALK;
// The view player's movetype from its last playerinfo (PF_NOCLIP / PF_FLY)
let _cl_servermovetype = PM_MOVETYPE_WALK;
// Seconds of the view player's teleport_time left, from its last playerinfo
let _cl_serverteleport = 0;

// Temporary player state for other-player prediction
const _predFrom = new player_state_t();
const _predTo = new player_state_t();

// Cached buffers for CL_PredictUsercmd split-command path (Golden Rule #4)
const _splitTemp = [new player_state_t(), new player_state_t()];
// The longest move CL_PredictUsercmd runs, in msec (FTEQW cl_pred.c's cap)
const MAX_PRED_MSEC = 1000;

/**
 * Calculate predicted positions for all other players.
 * Uses full physics prediction (CL_PredictUsercmd) when movement commands
 * are available from svc_playerinfo, otherwise the server position.
 * Ported from QuakeWorld cl_ents.c
 *
 * Every call starts from the server state (state_origin / state_velocity),
 * so calling this more than once per frame doesn't compound the
 * extrapolation. Other players are traced against the world and brush
 * entities only, as in QW, where CL_PredictMove has restored numphysent
 * before CL_SetUpPlayerPrediction(true) runs. The physents are built here,
 * so the result does not depend on whatever the last CL_PredictMove left in
 * pmove (it also includes the player being predicted), and it also works on
 * a listen server, where CL_PredictMove never runs.
 *
 * Not in QW: unless cl_predict_players is set, other players are not
 * extrapolated but put `frac` (CL_LerpPoint's) of the way from the previous
 * snapshot to the newest. dopred = false gives the newest (demo playback).
 */
export function CL_SetUpPlayerPrediction(
  dopred: boolean,
  frac: number = 1,
): void {
  // Calculate player time - slightly ahead to compensate for latency
  let playertime = host_timing.realtime - cls_latency + 0.02;
  if (playertime > host_timing.realtime) {
    playertime = host_timing.realtime;
  }

  let physentsReady = false;
  const nq = cl_nqpmove.value !== 0;

  // Process all potential player slots
  // Ported from QW cl_ents.c - reads from predicted_players[] data
  // (populated by CL_SetPlayerInfo from svc_playerinfo messages)
  for (let j = 0; j < MAX_CLIENTS; j++) {
    const pplayer = predicted_players[j];

    // QuakeWorld behavior: only consider players updated in the current
    // server frame. This avoids stale players lingering as active.
    if (pplayer.serverSequence !== server_sequence) {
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
    if (j + 1 === cl.viewentity) {
      if (cl_state.cl_prediction_active) {
        VectorCopy(cl_simorg, pplayer.origin);
        VectorCopy(cl_simvel, pplayer.velocity);
      } else {
        VectorCopy(pplayer.state_origin, pplayer.origin);
        VectorCopy(pplayer.state_velocity, pplayer.velocity);
      }
      continue;
    }

    VectorCopy(pplayer.state_origin, pplayer.origin);
    VectorCopy(pplayer.state_velocity, pplayer.velocity);
    VectorCopy(pplayer.cmd.angles, pplayer.angles);

    if (dopred === false) {
      continue;
    }

    if (cl_predict_players.value === 0) {
      // at the render time (cl_lerp.ts); not in its snapshot yet, the newest
      if (CL_LerpFromSequence() < 0) {
        CL_InterpolatePlayer(pplayer, frac);
      } else {
        CL_LerpPlayer(j, pplayer.origin, pplayer.angles);
      }
      continue;
    }

    // Only predict half the move to minimize overruns (QW: msec = 500 * dt)
    let msec = (500 * (playertime - pplayer.msgtime)) | 0;

    if (msec <= 0) {
      continue; // No prediction - keep svc_playerinfo origin as-is
    }

    // Dead players get no user control on the NQ server
    // (SV_ClientThink) and the QC tosses the body; keep them where
    // the server put them.
    if ((pplayer.flags & PF_DEAD) !== 0) {
      continue;
    }

    if (msec > 255) {
      msec = 255;
    }

    if (physentsReady === false) {
      CL_SetPhysentsWorld();
      physentsReady = true;
    }

    // Build player state from svc_playerinfo data
    _predFrom.clear();
    VectorCopy(pplayer.state_origin, _predFrom.origin);
    VectorCopy(pplayer.state_velocity, _predFrom.velocity);
    VectorCopy(pplayer.cmd.angles, _predFrom.viewangles);
    _predFrom.weaponframe = pplayer.weaponframe;
    // FL_ONGROUND is not sent for other players; estimate it
    if (nq) {
      _predFrom.onground = PM_NQ_CheckGround(
        _predFrom.origin,
        _predFrom.velocity,
      );
    }

    // Set the prediction time on the command
    pplayer.cmd.msec = msec;

    // Run full physics prediction
    CL_PredictUsercmd(_predFrom, _predTo, pplayer.cmd, false, false);

    // Use the predicted result
    VectorCopy(_predTo.origin, pplayer.origin);
  }
}

/**
 * Ironwail cl_main.c CL_RelinkEntities' lerp of origin and angles, for a
 * player: CL_SetPlayerInfo has made prev equal the newest where there is
 * nothing to lerp from.
 */
function CL_InterpolatePlayer(pplayer: predicted_player_t, frac: number) {
  for (let i = 0; i < 3; i++) {
    pplayer.origin[i] = pplayer.prev_origin[i] +
      frac * (pplayer.state_origin[i] - pplayer.prev_origin[i]);

    let d = pplayer.cmd.angles[i] - pplayer.prev_angles[i];
    if (d > 180) {
      d -= 360;
    } else if (d < -180) {
      d += 360;
    }
    pplayer.angles[i] = pplayer.prev_angles[i] + frac * d;
  }
}

/**
 * Whether the new snapshot has nothing to be lerped from: the player was not
 * in the previous message (Ironwail CL_ParseUpdate's forcelink), or moved over
 * 100 units on an axis, a teleport (CL_RelinkEntities).
 */
function CL_PlayerSnaps(pplayer: predicted_player_t, origin: Vec3Read) {
  return pplayer.mtime !== cl.mtime[1] ||
    Math.abs(origin[0] - pplayer.state_origin[0]) > 100 ||
    Math.abs(origin[1] - pplayer.state_origin[1]) > 100 ||
    Math.abs(origin[2] - pplayer.state_origin[2]) > 100;
}

// Moving brush entities (lifts, doors, trains). Not in QW, whose
// CL_SetSolidEntities leaves every one at its snapshot origin, so a replay
// that runs past the snapshot is off by the brush's travel in that time. Here
// the last two snapshots give each one a velocity, and the replay moves it on
// as the NQ server does (WinQuake sv_phys.c): the player moves first, then
// the pusher, which takes along a rider or whatever it moves into
// (SV_PushMove). Turning brushes (SV_PushRotate) are not predicted.

// Server time of the packet entities in validsequence: CL_SetServerState runs
// on svc_playerinfo, before they are parsed
let _valid_time = 0;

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
const _brush_num = [
  new Int32Array(MAX_PHYSENTS),
  new Int32Array(MAX_PHYSENTS),
];
const _brush_origin = [
  new Float32Array(3 * MAX_PHYSENTS),
  new Float32Array(3 * MAX_PHYSENTS),
];
const _brush_velocity = new Float32Array(3 * MAX_PHYSENTS);
const _brush_count = [0, 0];
let _brush_flip = 0; // which holds the newer one
let _brush_time = -1; // its server time

// The physents in motion during CL_PredictMove, and their snapshot origins
const _mover_physent = new Int32Array(MAX_PHYSENTS);
const _mover_brush = new Int32Array(MAX_PHYSENTS);
const _mover_base = new Float32Array(3 * MAX_PHYSENTS);
const _mover_limit = new Float64Array(MAX_PHYSENTS); // msec it is moved on
let _mover_count = 0;
const _mover_point = new Float32Array(3);

function CL_ResetMovers() {
  _brush_count[0] = 0;
  _brush_count[1] = 0;
  _brush_time = -1;
  _mover_count = 0;
}

/** Takes each brush entity's velocity from the snapshot at server time time */
function CL_TrackMovers(time: number) {
  const delta = time - _brush_time;
  if (delta === 0) {
    return;
  }
  const usable = _brush_time >= 0 && delta > 0 && delta <= MOVER_MAX_GAP;
  _brush_time = time;

  const last = _brush_flip;
  _brush_flip ^= 1;
  const num = _brush_num[_brush_flip];
  const origin = _brush_origin[_brush_flip];
  let count = 0;
  let old = 0;

  const eframe = entity_frames[validsequence & UPDATE_MASK];
  const pak = eframe.packet_entities;
  const total = validsequence === 0 || eframe.invalid ? 0 : pak.num_entities;
  for (let i = 0; i < total && count < MAX_PHYSENTS; i++) {
    const state = pak.entities[i];
    if ((state.solid & PS_BSP) === 0) {
      continue;
    }

    while (old < _brush_count[last] && _brush_num[last][old] < state.number) {
      old++;
    }
    const known = usable && old < _brush_count[last] &&
      _brush_num[last][old] === state.number;
    let speed = 0;
    for (let j = 0; j < 3; j++) {
      const at = 3 * count + j;
      origin[at] = state.origin[j];
      _brush_velocity[at] = known ?
        (origin[at] - _brush_origin[last][3 * old + j]) / delta :
        0;
      speed = Math.max(speed, Math.abs(_brush_velocity[at]));
    }
    if (speed > MOVER_MAX_SPEED) {
      _brush_velocity.fill(0, 3 * count, 3 * count + 3);
    }
    num[count++] = state.number;
  }
  _brush_count[_brush_flip] = count;
}

/** Lists the physents in motion, after CL_SetupPMove built them */
function CL_FindMovers() {
  _mover_count = 0;
  const num = _brush_num[_brush_flip];
  const count = _brush_count[_brush_flip];
  for (let i = 1; i < pmove.numphysent; i++) {
    const pent = pmove.physents[i];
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
    const x = _brush_velocity[at];
    const y = _brush_velocity[at + 1];
    const z = _brush_velocity[at + 2];
    const speed = Math.sqrt(x * x + y * y + z * z);
    if (speed === 0) {
      continue;
    }
    _mover_limit[_mover_count] = Math.min(
      MOVER_MAX_MSEC,
      MOVER_MAX_TRAVEL / speed * 1000,
    );
    _mover_physent[_mover_count] = i;
    _mover_brush[_mover_count] = brush;
    for (let j = 0; j < 3; j++) {
      _mover_base[3 * _mover_count + j] = pent.origin[j];
    }
    _mover_count++;
  }
}

/** Puts moving brush i where it is msec past the snapshot */
function CL_PlaceMover(i: number, msec: number) {
  const origin = pmove.physents[_mover_physent[i]].origin;
  const brush = 3 * _mover_brush[i];
  const seconds = Math.min(msec, _mover_limit[i]) / 1000;
  for (let j = 0; j < 3; j++) {
    origin[j] = _mover_base[3 * i + j] + _brush_velocity[brush + j] * seconds;
  }
}

function CL_PlaceMovers(msec: number) {
  for (let i = 0; i < _mover_count; i++) {
    CL_PlaceMover(i, msec);
  }
}

/**
 * Draws the first count moving brushes msec past the snapshot, the time of the
 * view, so a rider stays on the floor it was predicted on. CL_RelinkEntities,
 * which runs first, has lerped them between the last two snapshots.
 */
function CL_DrawMovers(count: number, msec: number) {
  for (let i = 0; i < count; i++) {
    const pent = pmove.physents[_mover_physent[i]];
    const ent = cl_entities[pent.info];
    if (ent.model !== pent.model) {
      continue; // not drawn this frame
    }
    CL_PlaceMover(i, msec);
    VectorCopy(pent.origin, ent.origin);
    CL_PlaceMover(i, 0);
  }
}

/**
 * After the player's move, from msec to msec past the snapshot: each brush
 * moves on, taking the player along if they stand on it or it moves into them.
 * Anything else stops the player where it is (SV_PushMove would reverse the
 * brush instead, which the next snapshot shows).
 */
function CL_RunMovers(from: number, to: number) {
  for (let i = 0; i < _mover_count; i++) {
    const travel = (Math.min(to, _mover_limit[i]) -
      Math.min(from, _mover_limit[i])) / 1000;
    if (travel <= 0) {
      continue;
    }

    const index = _mover_physent[i];
    // The ground a unit down, not pmove's onground: a step too short for
    // gravity to reach the floor again leaves that unset
    let carried = false;
    if (pmove.velocity[2] <= 180) {
      VectorCopy(pmove.origin, _mover_point);
      _mover_point[2] -= 1;
      const trace = PM_PlayerMove(pmove.origin, _mover_point);
      carried = trace.ent === index && trace.plane.normal[2] >= 0.7;
    }

    CL_PlaceMover(i, to);
    const pent = pmove.physents[index];
    if (!carried) {
      const hull = pent.model!.hulls[1];
      VectorSubtract(pmove.origin, pent.origin, _mover_point);
      if (
        PM_HullPointContents(hull, hull.firstclipnode, _mover_point) !==
          CONTENTS_SOLID
      ) {
        continue;
      }
    }

    // SV_PushEntity: the move is traced without the pusher, so a player on
    // its very surface still goes with it
    const brush = 3 * _mover_brush[i];
    for (let j = 0; j < 3; j++) {
      _mover_point[j] = pmove.origin[j] + _brush_velocity[brush + j] * travel;
    }
    const end = --pmove.numphysent;
    pmove.physents[index] = pmove.physents[end];
    pmove.physents[end] = pent;
    const trace = PM_PlayerMove(pmove.origin, _mover_point);
    pmove.physents[end] = pmove.physents[index];
    pmove.physents[index] = pent;
    pmove.numphysent++;
    if (!trace.allsolid) {
      VectorCopy(trace.endpos, pmove.origin);
    }
  }
}

/**
 * physents[0] = world, then the solid brush entities. QW does this in
 * CL_SetSolidEntities, called once per parsed packet; the port rebuilds it
 * for each user so stale player boxes are never left behind.
 */
function CL_SetPhysentsWorld() {
  pmove.numphysent = 0;

  if (cl.worldmodel != null) {
    pmove.physents[0].model = cl.worldmodel;
    pmove.physents[0].origin.fill(0);
    pmove.physents[0].info = 0;
    pmove.physents[0].contents = 0;
    pmove.numphysent = 1;
  }

  // Add brush entities (doors, platforms) as collision objects
  CL_SetSolidEntities();
}

/**
 * The contents volume a solid entity's skin makes it (world.ts
 * SV_EntityContents), or 0. A negative skin arrives as its byte; no model has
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
 * with PE_SOLID (sv_main.ts SV_SetStateSolid): PS_BSP for SOLID_BSP brush
 * entities, which collide with the model's hulls as in QW, and PS_BOX with
 * the entity's v.mins/v.maxs for SOLID_BBOX and SOLID_SLIDEBOX (monsters,
 * exploding boxes). Corpses are SOLID_NOT, so they are not sent as solid.
 *
 * Brush entities go in first, so a crowd of monsters can't push a door or
 * lift out of a full physents list.
 */
function CL_SetSolidEntities() {
  if (validsequence === 0) {
    return;
  }

  const eframe = entity_frames[validsequence & UPDATE_MASK];
  if (eframe.invalid) {
    return;
  }

  const pak = eframe.packet_entities;

  // Build solid physents from the current packet-entity snapshot.
  // This mirrors QuakeWorld's CL_SetSolidEntities, which uses the
  // authoritative frame data rather than potentially stale cl_entities.
  for (let i = 0; i < pak.num_entities; i++) {
    const state = pak.entities[i];
    if ((state.solid & PS_BSP) === 0 || state.modelindex === 0) {
      continue;
    }

    const model = cl.model_precache[state.modelindex];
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

    if (pmove.numphysent >= pmove.physents.length) {
      return;
    }

    const pent = pmove.physents[pmove.numphysent];
    pent.model = model;
    VectorCopy(state.origin, pent.origin);
    pent.info = state.number;
    pent.contents = skinContents(state.skin);
    pmove.numphysent++;
  }

  for (let i = 0; i < pak.num_entities; i++) {
    const state = pak.entities[i];
    if ((state.solid & PS_BOX) === 0) {
      continue;
    }

    if (pmove.numphysent >= pmove.physents.length) {
      return;
    }

    const pent = pmove.physents[pmove.numphysent];
    pent.model = null; // SOLID_BBOX / SOLID_SLIDEBOX: box collision
    VectorCopy(state.origin, pent.origin);
    VectorCopy(state.mins, pent.mins);
    VectorCopy(state.maxs, pent.maxs);
    pent.info = state.number;
    pent.contents = skinContents(state.skin);
    pmove.numphysent++;
  }
}

/**
 * Set up pmove state for prediction of the local player: world, brush
 * entities, then other players at their server positions.
 */
function CL_SetupPMove() {
  CL_SetPhysentsWorld();
}

/**
 * Add other players as collision entities for prediction.
 * Ported from QuakeWorld cl_ents.c. QW uses the positions from
 * CL_SetUpPlayerPrediction(false), i.e. the server positions.
 */
function CL_SetSolidPlayers(playernum: number) {
  if (cl_solid_players.value === 0) {
    return;
  }

  for (let j = 0; j < MAX_CLIENTS; j++) {
    // Don't overflow the physents array
    if (pmove.numphysent >= pmove.physents.length) {
      break;
    }

    const pplayer = predicted_players[j];

    // not present this frame
    if (pplayer.serverSequence !== server_sequence || pplayer.modelindex <= 0) {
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
    const pent = pmove.physents[pmove.numphysent];
    pent.model = null; // Use box collision, not BSP
    VectorCopy(pplayer.state_origin, pent.origin);
    VectorCopy(player_mins, pent.mins);
    VectorCopy(player_maxs, pent.maxs);
    pent.info = j; // Store player number
    pent.contents = 0;

    pmove.numphysent++;
  }
}

/**
 * Get the predicted position for a player (for rendering).
 * Returns null if player is not active.
 */
export function CL_GetPredictedPlayer(
  playernum: number,
): predicted_player_t | null {
  if (playernum < 0 || playernum >= MAX_CLIENTS) {
    return null;
  }

  const pplayer = predicted_players[playernum];
  if (!pplayer.active) {
    return null;
  }

  return pplayer;
}

/**
 * Called from CL_ParsePlayerInfo to set player state from server.
 * This stores the QuakeWorld-style player info for prediction.
 */
export function CL_SetPlayerInfo(
  playernum: number,
  origin: Vec3Read,
  velocity: Vec3Read,
  frame: number,
  flags: number,
  skin: number,
  effects: number,
  weaponframe: number,
  msec: number,
  cmd: player_usercmd_t | null,
  modelindex: number | null,
  teleport: number,
  alpha: number = 0,
): void {
  if (playernum < 0 || playernum >= MAX_CLIENTS) {
    return;
  }

  const pplayer = predicted_players[playernum];

  // before state_origin and serverSequence are overwritten
  if (playernum + 1 !== cl.viewentity && pplayer.serverSequence >= 0) {
    CL_RecordPlayerMove(playernum, pplayer, origin);
  }

  // QW cl_ents.c CL_ParsePlayerinfo's parsecounttime: when the acknowledged
  // command was sent, so CL_SetUpPlayerPrediction's latency cancels out.
  // Arrival time where no command is acknowledged (demos).
  const acked = frames[incoming_sequence & UPDATE_MASK];
  const sent = acked.sequence === incoming_sequence && acked.senttime > 0 ?
    acked.senttime :
    host_timing.realtime;

  // What to lerp from, before the state is overwritten. A second message
  // with the same server time (paused) leaves it.
  const repeat = pplayer.mtime === cl.mtime[0];
  const snap = repeat === false && CL_PlayerSnaps(pplayer, origin);
  if (repeat === false && snap === false) {
    VectorCopy(pplayer.state_origin, pplayer.prev_origin);
    VectorCopy(pplayer.cmd.angles, pplayer.prev_angles);
  }

  pplayer.active = true;
  pplayer.msgtime = sent - msec * 0.001;
  pplayer.mtime = cl.mtime[0];
  pplayer.serverSequence = server_sequence;

  if (playernum + 1 === cl.viewentity) {
    _cl_servermovetype = (flags & PF_NOCLIP) !== 0 ?
      PM_MOVETYPE_NOCLIP :
      (flags & PF_FLY) !== 0 ?
      PM_MOVETYPE_FLY :
      PM_MOVETYPE_WALK;
    _cl_serverteleport = (flags & PF_TELEPORT) !== 0 ?
      (teleport || 0) * 0.01 :
      0;
  }

  VectorCopy(origin, pplayer.state_origin);
  VectorCopy(velocity, pplayer.state_velocity);
  VectorCopy(origin, pplayer.origin);
  VectorCopy(velocity, pplayer.velocity);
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
    VectorCopy(cmd.angles, pplayer.cmd.angles);
    pplayer.cmd.forwardmove = cmd.forwardmove;
    pplayer.cmd.sidemove = cmd.sidemove;
    pplayer.cmd.upmove = cmd.upmove;
    pplayer.cmd.buttons = cmd.buttons;
    pplayer.cmd.impulse = cmd.impulse;
  }

  CL_LerpRecordPlayer(
    server_sequence,
    playernum,
    origin,
    pplayer.cmd.angles,
    snap,
  );

  if (snap) {
    VectorCopy(origin, pplayer.prev_origin);
    VectorCopy(pplayer.cmd.angles, pplayer.prev_angles);
  }

  // If this is the local player, bridge QW-style svc_playerinfo data
  // into the NQ-style entity system. Players are excluded from
  // svc_packetentities, so cl_entities[viewentity] is never updated
  // by entity updates. Without this, the NQ camera (V_CalcRefdef)
  // reads stale [0,0,0] from the entity.
  if (playernum + 1 === cl.viewentity) {
    const ent = cl_entities[cl.viewentity];

    // Update entity origin directly — V_CalcRefdef reads ent.origin
    // for the camera position in single player (sv.active).
    // CL_RelinkEntities may skip this entity (null model), so we
    // can't rely on it to interpolate msg_origins into ent.origin.
    VectorCopy(origin, ent.origin);

    // Also update msg_origins for interpolation if CL_RelinkEntities
    // does process the entity (e.g., after model is set)
    VectorCopy(ent.msg_origins[0], ent.msg_origins[1]);
    VectorCopy(origin, ent.msg_origins[0]);

    // Update msgtime so CL_RelinkEntities doesn't cull the entity
    ent.msgtime = cl.mtime[0];

    if (_acksequence >= 0) {
      CL_RecordPredictionError(origin);
    }

    // Update prediction frame for CL_PredictMove (multiplayer path)
    CL_SetServerState(origin, velocity, cl.onground);
  }
}

// netstats (Icaro, no reference): the rings' figures in a build without
// src/app/dev/. The rings go on filling behind the console and the menu (the
// view's holds 17 s at 60 fps), so the figures are also taken just before the
// first record written there.

/** Per metric in CL_NetStats: count, mean, p95, seconds the records span */
const NETSTATS_STRIDE = 4;
const NETSTATS_NAMES = ["pred error", "view corr", "remote step"] as const;
const _netstats_sorted = new Float64Array(cl_playermoves.capacity);
const _netstats_live = new Float64Array(
  NETSTATS_NAMES.length * NETSTATS_STRIDE,
);
const _netstats_held = new Float64Array(_netstats_live.length);
let _netstats_has_held = false;
/** No record has been written with the console or the menu up */
let _netstats_playing = false;

function CL_NetStatsMenuUp(): boolean {
  return keyState.keyDest === key_console ||
    keyState.keyDest === key_menu;
}

/**
 * One ring's figures into out at at. valueAt is the record's field to sum up,
 * or -1 for the distance from the predicted origin to the server's.
 */
function CL_NetStat(
  out: Float64Array,
  at: number,
  ring: netmetric_ring_t,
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
    _netstats_sorted[i] = value;
    sum += value;
    oldest = Math.min(oldest, data[r + timeAt]);
    newest = Math.max(newest, data[r + timeAt]);
  }

  // unused slots sort to the end
  _netstats_sorted.fill(Infinity, count);
  _netstats_sorted.sort();

  out[at] = count;
  out[at + 1] = count > 0 ? sum / count : 0;
  // nearest rank, as tools/netplay's summaries
  out[at + 2] = count > 0 ? _netstats_sorted[Math.ceil(0.95 * count) - 1] : 0;
  out[at + 3] = count > 0 ? newest - oldest : 0;
}

function CL_SumNetStats(out: Float64Array) {
  CL_NetStat(out, 0, cl_prederrors, 1, -1);
  CL_NetStat(out, NETSTATS_STRIDE, cl_viewcorrections, 0, 1);
  CL_NetStat(out, 2 * NETSTATS_STRIDE, cl_playermoves, 2, 4);
}

/** Called before each record is written */
function CL_WatchNetStats() {
  if (!CL_NetStatsMenuUp()) {
    _netstats_playing = true;
  } else if (_netstats_playing) {
    _netstats_playing = false;
    _netstats_has_held = true;
    CL_SumNetStats(_netstats_held);
  }
}

/**
 * What netstats prints, for prediction error, drawn-view correction and
 * remote-player step in turn: count, mean, p95 and seconds spanned. With the
 * console or the menu up, as they were when it opened. The array is reused.
 */
export function CL_NetStats(): Float64Array {
  if (CL_NetStatsMenuUp() && !_netstats_playing && _netstats_has_held) {
    return _netstats_held;
  }

  CL_SumNetStats(_netstats_live);
  return _netstats_live;
}

function CL_NetStats_f() {
  const stats = CL_NetStats();
  Con_Printf(
    stats === _netstats_held ?
      "netcode, in units, before the menu\n" :
      "netcode, in units\n",
  );
  Con_Printf("            count   mean    p95  secs\n");
  for (let i = 0; i < NETSTATS_NAMES.length; i++) {
    const at = i * NETSTATS_STRIDE;
    if (stats[at] === 0) {
      Con_Printf("%-11s%6i\n", NETSTATS_NAMES[i], 0);
      continue;
    }

    Con_Printf(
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
  const loss = NET_DiagLoss(cls.netcon);
  if (loss < 0) return;
  const ping = CL_CalcPing();
  if (ping >= 0) Con_Printf("ping %i ms\n", ping);
  Con_Printf("loss %i%%, choked %i%%\n", loss, NET_DiagChoke(cls.netcon));
}

function CL_RecordPredictionError(origin: Vec3Read) {
  CL_WatchNetStats();
  const data = cl_prederrors.data;
  const at = cl_prederrors.next();
  data[at] = _acksequence;
  data[at + 1] = host_timing.realtime;
  for (let i = 0; i < 3; i++) {
    data[at + 2 + i] = _ackorigin[i];
    data[at + 5 + i] = origin[i];
  }

  _acksequence = -1;
}

function CL_RecordPlayerMove(
  playernum: number,
  pplayer: predicted_player_t,
  origin: Vec3Read,
) {
  const gap = server_sequence - pplayer.serverSequence;
  if (gap <= 0) {
    return;
  }

  const dx = origin[0] - pplayer.state_origin[0];
  const dy = origin[1] - pplayer.state_origin[1];
  const dz = origin[2] - pplayer.state_origin[2];
  CL_WatchNetStats();
  const data = cl_playermoves.data;
  const at = cl_playermoves.next();
  data[at] = playernum;
  data[at + 1] = server_sequence;
  data[at + 2] = host_timing.realtime;
  data[at + 3] = gap;
  data[at + 4] = Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// The NQ server (WinQuake SV_RunClients, then SV_Physics) moves a player once
// per server frame, by the frame's length and with the newest move's input,
// however many moves it read. QW/server/sv_user.c SV_RunCmd moves once per
// command, by its msec, so there QW's CL_PredictUsercmd per command matches.
// Not in QW: against a slow server (longer than STEP_MIN_MSEC a frame) the
// replay moves once per server frame too. No wire change: the frame's length
// comes from the snapshots' server times, and where it starts from the moves
// each one acknowledges.

// Frames this short or shorter are replayed per command: 72 Hz and up
const STEP_MIN_MSEC = 1500 / 72;
const STEP_SAMPLES = 16;
const STEP_MIN_SAMPLES = 4;

// Seconds per server frame between successive snapshots
const _step_samples = new Float64Array(STEP_SAMPLES);
const _step_sorted = new Float64Array(STEP_SAMPLES);
let _step_count = 0;
let _step_next = 0;
let _step_time = -1; // server time of the last snapshot
// The server's frame in msec, or 0 to replay per command
let _step_msec = 0;
// How long after the acknowledged command, in msec of commands, the server
// frame that read it ran: between 0 and one command
let _step_phase = 0;
let _step_acked = 0; // the acknowledged command of the last snapshot
let _step_choked = 0; // frames held back before the snapshot being read

// Against a fast server (replayed move by move), jitter makes a frame read no
// move or several, yet it still moves the player once. So the state a snapshot
// holds can be further on than its acknowledged move: by how much more server
// time than command time has passed since the least delayed recent ack.
const AHEAD_SAMPLES = 32; // about half a second of snapshots
const AHEAD_MAX_MSEC = 250;
// Server time less acknowledged command time, summed since a reset
const _ahead_samples = new Float64Array(AHEAD_SAMPLES);
let _ahead_count = 0;
let _ahead_next = 0;
let _ahead_offset = 0;
// That time in msec, and the server's frame
let _ahead_msec = 0;
let _frame_msec = 0;

function CL_ResetAhead() {
  _ahead_count = 0;
  _ahead_next = 0;
  _ahead_offset = 0;
  _ahead_msec = 0;
}

/** ran msec of server time passed while the acknowledgement moved moved msec */
function CL_TrackAhead(ran: number, moved: number) {
  _ahead_offset += ran - moved;
  _ahead_samples[_ahead_next] = _ahead_offset;
  _ahead_next = (_ahead_next + 1) % AHEAD_SAMPLES;
  if (_ahead_count < AHEAD_SAMPLES) {
    _ahead_count++;
  }
  let least = _ahead_offset;
  for (let i = 0; i < _ahead_count; i++) {
    least = Math.min(least, _ahead_samples[i]);
  }
  _ahead_msec = Math.min(_ahead_offset - least, AHEAD_MAX_MSEC);
}

/** svc_chokecount: count snapshots were held back before the one being read */
export function CL_SetChokeCount(count: number): void {
  _step_choked = count;
}

/** Takes the frame length and phase from the snapshot at server time time */
function CL_TrackServerFrame(time: number) {
  const delta = time - _step_time;
  const first = _step_time < 0;
  const choked = _step_choked;
  _step_choked = 0;
  if (delta === 0) {
    return;
  }
  _step_time = time;
  const acked = _step_acked;
  _step_acked = incoming_sequence;
  if (first || delta < 0 || delta > 0.5) {
    CL_ResetAhead();
    return;
  }

  // The msec of the commands the acknowledgement moved on by
  let moved = 0;
  const comparable = incoming_sequence - acked < UPDATE_BACKUP;
  if (comparable) {
    for (let seq = acked + 1; seq <= incoming_sequence; seq++) {
      moved += frames[seq & UPDATE_MASK].cmd.msec;
    }
  }
  if (comparable && acked > 0) {
    CL_TrackAhead(delta * 1000, moved);
  } else {
    CL_ResetAhead();
  }

  // The gap spans the frames choked in it too (rate), which would otherwise
  // read as one long frame
  _step_samples[_step_next] = delta / (1 + choked);
  _step_next = (_step_next + 1) % STEP_SAMPLES;
  if (_step_count < STEP_SAMPLES) {
    _step_count++;
  }
  if (_step_count < STEP_MIN_SAMPLES) {
    return;
  }

  // The median, so a lost snapshot (twice the frame) doesn't count
  for (let i = 0; i < _step_count; i++) {
    const value = _step_samples[i];
    let at = i;
    while (at > 0 && _step_sorted[at - 1] > value) {
      _step_sorted[at] = _step_sorted[at - 1];
      at--;
    }
    _step_sorted[at] = value;
  }
  // host_frametime is clamped to 0.1 (WinQuake Host_FilterTime)
  const msec = Math.min(_step_sorted[(_step_count - 1) >> 1] * 1000, 100);
  _frame_msec = msec;
  _step_msec = msec > STEP_MIN_MSEC ? msec : 0;
  if (_step_msec === 0 || !comparable) {
    return;
  }

  // The server ran whole frames while the acknowledgement moved on by the
  // commands between; the difference moves the phase, within its bounds
  const ran = Math.round(delta * 1000 / _step_msec) * _step_msec;
  const limit = frames[incoming_sequence & UPDATE_MASK].cmd.msec;
  _step_phase = Math.max(0, Math.min(limit, _step_phase + ran - moved));
}

// The command a server frame runs, or part of one (Golden Rule #4)
const _stepcmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};
// Scratch states: frames no stored command ends, and the view's
const _stepstates = [new player_state_t(), new player_state_t()];
const _viewstates = [new player_state_t(), new player_state_t()];

/** cmd's input for msec, with the buttons in pressed held too */
function CL_PredictStep(
  from: player_state_t,
  to: player_state_t,
  cmd: pm_usercmd_t,
  msec: number,
  pressed: number,
) {
  _stepcmd.msec = msec;
  VectorCopy(cmd.angles, _stepcmd.angles);
  _stepcmd.forwardmove = cmd.forwardmove;
  _stepcmd.sidemove = cmd.sidemove;
  _stepcmd.upmove = cmd.upmove;
  _stepcmd.buttons = cmd.buttons | pressed;
  CL_PredictUsercmd(from, to, _stepcmd, false);
}

/**
 * Predict the result of a single user command
 *
 * QW splits moves over 50 ms by recursing on halves (integer msec, so 255 ms
 * runs as 8 x 31 ms). The port's recursion shared one split command and
 * one temp state across levels, so deeper levels overwrote the outer
 * level's msec. This runs the same steps iteratively with two scratch
 * states. NetQuake mode splits only above 100 ms, the server's longest
 * frame (Host_FilterTime clamps host_frametime to 0.1), and keeps
 * fractional msec. A move longer than MAX_PRED_MSEC runs as that long.
 *
 * dead defaults to the local player's health, as in QW.
 */
export function CL_PredictUsercmd(
  from: player_state_t,
  to: player_state_t,
  cmd: pm_usercmd_t,
  spectator: boolean,
  dead?: boolean,
): void {
  if (dead === undefined) {
    dead = cl.stats[STAT_HEALTH] <= 0;
  }

  const nq = cl_nqpmove.value !== 0 && spectator !== true;
  const limit = nq ? 100 : 50;

  // Deviation: QW's msec is a byte. This one isn't (cl_input.ts), so bound
  // it as FTEQW (cl_pred.c) does, which predicts no more than a second;
  // Infinity would halve forever
  let msec = cmd.msec > MAX_PRED_MSEC ? MAX_PRED_MSEC : cmd.msec;
  let steps = 1;
  while (msec > limit) {
    msec = nq ? msec / 2 : Math.floor(msec / 2);
    steps *= 2;
  }

  let src = from;
  for (let i = 0; i < steps; i++) {
    const dst = (i === steps - 1) ? to : _splitTemp[i & 1];
    CL_PredictUsercmdStep(src, dst, cmd, msec, spectator, dead, nq);
    src = dst;
  }
}

function CL_PredictUsercmdStep(
  from: player_state_t,
  to: player_state_t,
  cmd: pm_usercmd_t,
  msec: number,
  spectator: boolean,
  dead: boolean,
  nq: boolean,
) {
  VectorCopy(from.origin, pmove.origin);
  VectorCopy(cmd.angles, pmove.angles);
  VectorCopy(from.velocity, pmove.velocity);

  pmove.oldbuttons = from.oldbuttons;
  pmove.waterjumptime = from.waterjumptime;
  pmove.dead = dead;
  pmove.spectator = spectator;

  pmove.nqphysics = nq;
  pmove.movetype = _cl_predmovetype;
  pmove.onground = from.onground;
  pmove.waterlevel = from.waterlevel;
  pmove.watertype = from.watertype;
  pmove.onladder = from.onladder;
  VectorCopy(from.entangles, pmove.entangles);
  VectorCopy(from.oldorigin, pmove.oldorigin);
  pmove.nqvalid = from.nqvalid;
  VectorCopy(from.movedir, pmove.movedir);
  pmove.teleporttime = from.teleporttime;
  VectorCopy(from.punchangle, pmove.punchangle);

  pmove.cmd.msec = msec;
  VectorCopy(cmd.angles, pmove.cmd.angles);
  pmove.cmd.forwardmove = cmd.forwardmove;
  pmove.cmd.sidemove = cmd.sidemove;
  pmove.cmd.upmove = cmd.upmove;
  pmove.cmd.buttons = cmd.buttons;

  const start = from.movertime;
  to.movertime = start + msec;
  const movers = _mover_count > 0 && spectator !== true;
  if (movers) {
    CL_PlaceMovers(start);
  }

  PlayerMove();

  if (movers) {
    CL_RunMovers(start, start + msec);
  }

  to.waterjumptime = pmove.waterjumptime;
  VectorCopy(pmove.origin, to.origin);
  VectorCopy(pmove.angles, to.viewangles);
  VectorCopy(pmove.velocity, to.velocity);
  to.weaponframe = from.weaponframe;

  if (nq) {
    // FL_JUMPRELEASED is only re-set when the button is up, so keep
    // pmove's flag rather than QW's "last buttons"
    to.oldbuttons = pmove.oldbuttons;
    to.onground = pmove.onground;
    to.waterlevel = pmove.waterlevel;
    to.watertype = pmove.watertype;
    to.onladder = pmove.onladder;
    VectorCopy(pmove.entangles, to.entangles);
    VectorCopy(pmove.oldorigin, to.oldorigin);
    to.nqvalid = pmove.nqvalid;
    VectorCopy(pmove.movedir, to.movedir);
    to.teleporttime = pmove.teleporttime;
    VectorCopy(pmove.punchangle, to.punchangle);
  } else {
    to.oldbuttons = pmove.cmd.buttons;
    to.onground = PM_GetOnGround() !== -1; // Use proper onground from pmove
    to.waterlevel = -1; // QW levels mean something else; recompute if switched
    to.watertype = PM_GetWaterType();
    to.onladder = false;
    to.nqvalid = false;
    VectorCopy(from.movedir, to.movedir);
    to.teleporttime = from.teleporttime;
    VectorCopy(from.punchangle, to.punchangle);
  }
}

/** Bound on each _movevars value: far above any real cvar, yet finite. */
const MOVEVARS_LIMIT = 1e9;
const movevars_args = new Float64Array(13);

/**
 * Console command handler for _movevars. The server sends this via svc_stufftext
 * during signon to sync physics parameters for client-side prediction.
 * Matches original QuakeWorld's movevars protocol (QW/server/sv_user.c:98-108).
 *
 * Optional extra arguments 11, 12 and 13 carry the NetQuake edgefriction,
 * sv_maxvelocity and sv_altnoclip cvars for the NetQuake-physics mode;
 * servers that don't send them leave the WinQuake defaults.
 *
 * Deviation (FTEQW-style hardening): each value is bounded to
 * +-MOVEVARS_LIMIT, and a command with a NaN is ignored. Q_atof returns
 * Infinity for a long number, and a non-finite gravity or speed hung the
 * hull trace in prediction. QW's C trusts the server here.
 */
function CL_Movevars_f() {
  const argc = Cmd_Argc();
  if (argc < 11) {
    return;
  }

  const v = movevars_args;
  const count = argc < 14 ? argc - 1 : 13;
  for (let i = 0; i < count; i++) {
    let x = Q_atof(Cmd_Argv(i + 1));
    if (Number.isNaN(x)) {
      Con_Printf("_movevars: ignored a value that is not a number\n");
      return;
    }
    if (x > MOVEVARS_LIMIT) x = MOVEVARS_LIMIT;
    else if (x < -MOVEVARS_LIMIT) x = -MOVEVARS_LIMIT;
    v[i] = x;
  }

  movevars.gravity = v[0];
  movevars.stopspeed = v[1];
  movevars.maxspeed = v[2];
  movevars.spectatormaxspeed = v[3];
  movevars.accelerate = v[4];
  movevars.airaccelerate = v[5];
  movevars.wateraccelerate = v[6];
  movevars.friction = v[7];
  movevars.waterfriction = v[8];
  movevars.entgravity = v[9];
  if (count >= 11) {
    movevars.edgefriction = v[10];
  }
  if (count >= 12) {
    movevars.maxvelocity = v[11];
  }
  if (count >= 13) {
    movevars.altnoclip = v[12];
  }
}

// Renderer/network isolation: the partial command CL_PredictMove runs
// between ticks, and the state it predicts
const _partialcmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};
const _partialstate = new player_state_t();

/**
 * Renderer/network isolation (host.ts): render frames run between the 72 Hz
 * commands, and without this the view would stay on the last command's
 * state until the next one. Not in QW, which sends a command every frame.
 *
 * Predicts from the newest command's state (last) for the game time that
 * hasn't been sent yet (host_netaccum), with the newest command's moves and
 * buttons and the angles the next command will send. The next command
 * covers that same time, so the view runs on into it rather than snapping.
 * With no time to predict, the state is the newest command's.
 */
function CL_PredictPartialMove(last: frame_t) {
  const msec = host_timing.host_netaccum * 1000;
  if (msec <= 0) {
    _partialstate.copyFrom(last.playerstate);
    return;
  }

  CL_PredictUsercmd(
    last.playerstate,
    _partialstate,
    CL_PartialCmd(last, msec),
    false,
  );
}

/** The command the next tick would send, msec long so far */
function CL_PartialCmd(last: frame_t, msec: number): pm_usercmd_t {
  const cmd = _partialcmd;
  cmd.msec = msec < 255 ? msec : 255;
  const angles = CL_MoveAngles();
  for (let i = 0; i < 3; i++) {
    cmd.angles[i] = CL_QuantizeAngle(angles[i]);
  }
  cmd.forwardmove = last.cmd.forwardmove;
  cmd.sidemove = last.cmd.sidemove;
  cmd.upmove = last.cmd.upmove;
  cmd.buttons = last.cmd.buttons;
  return cmd;
}

/**
 * The view against a slow server, time msec past the acknowledged state, into
 * _partialstate: whole server frames as far as a later command shows they are
 * over, then command by command, since which one a frame ends with is not yet
 * known. count commands follow the acknowledged one; rest is the input for
 * time they don't cover.
 */
function CL_PredictStepView(count: number, time: number, rest: pm_usercmd_t) {
  let state = frames[incoming_sequence & UPDATE_MASK].playerstate;
  let prev = frames[incoming_sequence & UPDATE_MASK];
  let flip = 0;
  let steps = 0;
  let elapsed = 0;
  let start = 0; // elapsed before the first command of the unfinished frame
  let first = 1; // that command
  let pressed = 0;

  for (let i = 1; i <= count; i++) {
    const frame = frames[(incoming_sequence + i) & UPDATE_MASK];
    const end = (steps + 1) * _step_msec;
    if (
      elapsed + frame.cmd.msec > end + _step_phase + 0.01 && end <= time
    ) {
      CL_PredictStep(
        state,
        _viewstates[flip],
        prev.cmd,
        _step_msec,
        pressed,
      );
      state = _viewstates[flip];
      flip ^= 1;
      steps++;
      pressed = 0;
      start = elapsed;
      first = i;
    }
    pressed |= frame.cmd.buttons & ~prev.cmd.buttons;
    elapsed += frame.cmd.msec;
    prev = frame;
  }

  let left = time - steps * _step_msec;
  elapsed = start;
  for (let i = first; i <= count && left > 0; i++) {
    const cmd = frames[(incoming_sequence + i) & UPDATE_MASK].cmd;
    const msec = Math.min(cmd.msec, left);
    CL_PredictStep(state, _viewstates[flip], cmd, msec, 0);
    state = _viewstates[flip];
    flip ^= 1;
    left -= msec;
  }
  if (left > 0) {
    CL_PredictStep(state, _viewstates[flip], rest, Math.min(left, 255), 0);
    state = _viewstates[flip];
  }
  _partialstate.copyFrom(state);
}

// What the last frame's view showed, so that a replay from a newer snapshot
// can predict the same instant again: the difference is the correction
const VIEW_NONE = 0; // nothing to compare
const VIEW_LERP = 1; // fraction _view_param of the way into command _view_seq
const VIEW_PARTIAL = 2; // _view_param msec past command _view_seq
const VIEW_STEP = 3; // server frames, _view_param msec past _view_seq's end
let _view_mode = VIEW_NONE;
let _view_seq = 0;
let _view_param = 0;
const _view_origin = new Float32Array(3);
// The command VIEW_PARTIAL and VIEW_STEP ran past the stored ones (Golden
// Rule #4)
const _view_cmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
};
let _view_snapshot = false; // a server state arrived since that view
const _view_moved = new Float32Array(3);
const _view_states = [new player_state_t(), new player_state_t()];

function CL_RecordView(
  mode: number,
  seq: number,
  param: number,
  origin: Vec3Read,
  cmd: pm_usercmd_t | null = null,
) {
  _view_mode = mode;
  _view_seq = seq;
  _view_param = param;
  VectorCopy(origin, _view_origin);
  if (cmd !== null) {
    _view_cmd.msec = cmd.msec;
    VectorCopy(cmd.angles, _view_cmd.angles);
    _view_cmd.forwardmove = cmd.forwardmove;
    _view_cmd.sidemove = cmd.sidemove;
    _view_cmd.upmove = cmd.upmove;
    _view_cmd.buttons = cmd.buttons;
  }
}

/**
 * The state of command seq under this frame's replay, which reached command
 * last: seq is run on from there if the replay stopped short of it
 */
function CL_ViewState(seq: number, last: number): player_state_t {
  let state = frames[Math.min(seq, last) & UPDATE_MASK].playerstate;
  for (let s = last + 1; s <= seq; s++) {
    const to = _view_states[s & 1];
    CL_PredictUsercmd(state, to, frames[s & UPDATE_MASK].cmd, false);
    state = to;
  }
  return state;
}

/**
 * Into _view_moved: where this frame's replay puts the instant the last view
 * showed, less where that view was. Zero without a newer server state.
 */
function CL_ViewMoved(last: number, step: number) {
  _view_moved.fill(0);
  const snapshot = _view_snapshot;
  _view_snapshot = false;
  const seq = _view_seq;
  if (
    !snapshot || _view_mode === VIEW_NONE ||
    (_view_mode === VIEW_STEP) !== (step > 0) ||
    seq < incoming_sequence || seq >= outgoing_sequence
  ) {
    return;
  }

  if (_view_mode === VIEW_STEP) {
    let elapsed = 0;
    for (let s = incoming_sequence + 1; s <= seq; s++) {
      elapsed += frames[s & UPDATE_MASK].cmd.msec;
    }
    CL_PredictStepView(
      seq - incoming_sequence,
      elapsed + _view_param - _step_phase,
      _view_cmd,
    );
    VectorSubtract(_partialstate.origin, _view_origin, _view_moved);
    return;
  }

  const state = CL_ViewState(seq, last);
  if (_view_mode === VIEW_PARTIAL) {
    const to = _view_states[(seq + 1) & 1];
    CL_PredictUsercmd(state, to, _view_cmd, false);
    VectorSubtract(to.origin, _view_origin, _view_moved);
  } else if (seq === incoming_sequence) {
    VectorSubtract(state.origin, _view_origin, _view_moved);
  } else {
    const from = frames[(seq - 1) & UPDATE_MASK].playerstate.origin;
    for (let i = 0; i < 3; i++) {
      _view_moved[i] = from[i] + _view_param * (state.origin[i] - from[i]) -
        _view_origin[i];
    }
  }
}

/**
 * Takes the frame's correction into the view's offset, which decays, and
 * records both the correction and how far it moved the drawn view
 */
function CL_CorrectView(last: number, step: number) {
  CL_ViewMoved(last, step);
  const msec = Math.max(0, (host_timing.realtime - _smooth_time) * 1000);
  _smooth_time = host_timing.realtime;
  const keep = Math.exp(-msec / SMOOTH_MSEC);

  const x = _view_moved[0];
  const y = _view_moved[1];
  const z = _view_moved[2];
  // the older corrections' offset decays; this one is hidden whole at first
  let ox = cl_simsmooth[0] * keep - x;
  let oy = cl_simsmooth[1] * keep - y;
  let oz = cl_simsmooth[2] * keep - z;
  if (Math.hypot(ox, oy, oz) > SMOOTH_SNAP) {
    ox = oy = oz = 0;
  }

  CL_WatchNetStats();
  const at = cl_viewcorrections.next();
  cl_viewcorrections.data[at] = host_timing.realtime;
  cl_viewcorrections.data[at + 1] = Math.hypot(
    x + ox - cl_simsmooth[0],
    y + oy - cl_simsmooth[1],
    z + oz - cl_simsmooth[2],
  );
  cl_viewcorrections.data[at + 2] = Math.hypot(x, y, z);

  cl_simsmooth[0] = ox;
  cl_simsmooth[1] = oy;
  cl_simsmooth[2] = oz;
}

/** The view has nothing to carry on from: no comparison and no offset */
function CL_DropView() {
  _view_mode = VIEW_NONE;
  cl_simsmooth.fill(0);
}

/**
 * Main prediction function - called each frame to predict local player position
 */
export function CL_PredictMove(): void {
  if (cl_pushlatency.value > 0) {
    cl_pushlatency.value = 0;
  }

  if (cl.paused !== 0) {
    return;
  }

  // Calculate the time we want to be at. QW writes this to cl.time; the
  // port keeps it separate so cl.time stays in server time (PRED-1).
  cl_predtime = host_timing.realtime - cls_latency -
    cl_pushlatency.value * 0.001;
  if (cl_predtime > host_timing.realtime) {
    cl_predtime = host_timing.realtime;
  }

  if (cl.intermission !== 0) {
    CL_DropView();
    return;
  }

  // Check if we have authoritative local-player state to predict from
  if (has_server_state === false) {
    return;
  }

  // Check if we have valid frames to predict from
  if (outgoing_sequence - incoming_sequence >= UPDATE_BACKUP - 1) {
    CL_DropView();
    return;
  }

  VectorCopy(cl.viewangles, cl_simangles);

  // Get the last acknowledged frame from server
  const from = frames[incoming_sequence & UPDATE_MASK];

  const nq = cl_nqpmove.value !== 0;

  // If prediction is disabled, just use server position. A dead player
  // gets no user control on the NQ server (SV_ClientThink returns early)
  // and the QC tosses the body, so use the server position then too.
  if (
    cl_nopred.value !== 0 || localServer().active ||
    (nq && cl.stats[STAT_HEALTH] <= 0)
  ) {
    VectorCopy(from.playerstate.velocity, cl_simvel);
    VectorCopy(from.playerstate.origin, cl_simorg);
    cl_state.cl_simonground = from.playerstate.onground ? 0 : -1;
    cl_state.cl_prediction_active = true;
    CL_DropView();
    return;
  }

  // Set up pmove for collision: world and brush entities, then the
  // other players, which are dropped again afterwards (QW oldphysent)
  CL_SetupPMove();
  CL_TrackMovers(_valid_time);
  CL_FindMovers();
  const oldphysent = pmove.numphysent;
  CL_SetSolidPlayers(cl.viewentity - 1);

  // The server sends the view player's movetype with its playerinfo
  _cl_predmovetype = _cl_servermovetype;

  // Predict forward from acknowledged state
  let to = null;
  let lastFrom = from;
  let i;

  // Against a slow server, each command's state is the one the server would
  // send on acknowledging it: whole frames past the acknowledged state.
  // steps counts them, base is the state the newest started from, prev the
  // command before this one.
  const frames_model = nq && cl_movemsec === false;
  const step = frames_model ? _step_msec : 0;
  let steps = 0;
  let base = from.playerstate;
  let prev = from;
  let pressed = 0;
  let elapsed = 0;

  // Against a fast one, the msec the acknowledged state holds beyond its
  // command, and how far past that state the replay has reached
  const ahead = frames_model && step === 0 && _frame_msec > 0 ? _ahead_msec : 0;
  let reached = 0;

  for (
    i = 1;
    i < UPDATE_BACKUP - 1 && incoming_sequence + i < outgoing_sequence;
    i++
  ) {
    to = frames[(incoming_sequence + i) & UPDATE_MASK];
    if (step > 0) {
      elapsed += to.cmd.msec;
      // A frame reads the commands sent before it runs, and may find one
      // more than the phase says (jitter). An acknowledgement means at
      // least one frame has run.
      const late = Math.min(to.cmd.msec, 1000 / 72);
      const frame = Math.max(
        1,
        Math.ceil((elapsed - _step_phase - late - 0.01) / step),
      );
      if (frame > steps) {
        base = prev.playerstate;
        pressed = 0;
        // frames a command longer than one covers alone
        for (let s = steps + 1; s < frame; s++) {
          CL_PredictStep(base, _stepstates[s & 1], to.cmd, step, 0);
          base = _stepstates[s & 1];
        }
        steps = frame;
      }
      pressed |= to.cmd.buttons & ~prev.cmd.buttons;
      CL_PredictStep(base, to.playerstate, to.cmd, step, pressed);
      prev = to;
    } else if (ahead > 0) {
      // A command the state already covers shows as the next server frame
      // from it; later ones run on only past what it covers
      elapsed += to.cmd.msec;
      const at = elapsed - ahead;
      pressed |= to.cmd.buttons & ~prev.cmd.buttons;
      if (at <= _frame_msec) {
        CL_PredictStep(
          from.playerstate,
          to.playerstate,
          to.cmd,
          _frame_msec,
          pressed,
        );
        reached = _frame_msec;
      } else {
        CL_PredictStep(
          lastFrom.playerstate,
          to.playerstate,
          to.cmd,
          at - reached,
          0,
        );
        reached = at;
      }
      prev = to;
    } else {
      CL_PredictUsercmd(lastFrom.playerstate, to.playerstate, to.cmd, false);
    }
    _predicted_sequence[(incoming_sequence + i) & UPDATE_MASK] = to.sequence;

    if (to.senttime >= cl_predtime) {
      break;
    }

    lastFrom = to;
  }

  // Before the view below, which shares the scratch state
  const newest = to !== null ? to.sequence : incoming_sequence;
  if (i !== UPDATE_BACKUP - 1) {
    CL_CorrectView(newest, step);
  } else {
    CL_DropView();
  }

  // Between isolated ticks, run on from the newest command. If the server
  // has acknowledged it already (no command to predict), from the
  // acknowledged state, whose command is the newest.
  let partial = false;
  let partialMsec = 0;
  if (host_timing.host_netinterval > 0 && i !== UPDATE_BACKUP - 1) {
    const last = to !== null ? to : from;
    // sequence is -1 in a slot no command has used (after a reset)
    if (last.sequence >= 0 && last.sequence === outgoing_sequence - 1) {
      if (step === 0) {
        CL_PredictPartialMove(last);
        partialMsec = Math.max(0, host_timing.host_netaccum * 1000);
      }
      partial = true;
    }
  }

  // Against a slow server the view runs from the acknowledged state: as far
  // as the commands and the unsent time reach, less the phase, plus half a
  // command (the phase's mean)
  if (step > 0 && i !== UPDATE_BACKUP - 1 && (to !== null || partial)) {
    const last = to !== null ? to : from;
    let time = elapsed + last.cmd.msec / 2 - _step_phase;
    if (partial) {
      time += Math.min(host_timing.host_netaccum * 1000, 255);
    } else if (last.senttime > cl_predtime) {
      time -= (last.senttime - cl_predtime) * 1000;
    }
    const rest = partial ? CL_PartialCmd(last, 0) : last.cmd;
    CL_PredictStepView(newest - incoming_sequence, time, rest);
    CL_RecordView(
      VIEW_STEP,
      newest,
      time + _step_phase - elapsed,
      _partialstate.origin,
      rest,
    );
    partial = true;
  }

  const movers = _mover_count;
  CL_PlaceMovers(0);
  _mover_count = 0;
  pmove.numphysent = oldphysent;
  _cl_predmovetype = PM_MOVETYPE_WALK;

  if (partial) {
    if (step === 0) {
      // no time to predict leaves _partialcmd stale: the command's own state
      if (partialMsec > 0) {
        CL_RecordView(
          VIEW_PARTIAL,
          newest,
          partialMsec,
          _partialstate.origin,
          _partialcmd,
        );
      } else {
        CL_RecordView(VIEW_LERP, newest, 1, _partialstate.origin);
      }
    }
    CL_DrawMovers(movers, _partialstate.movertime);
    VectorCopy(_partialstate.velocity, cl_simvel);
    VectorCopy(_partialstate.origin, cl_simorg);
    cl_state.cl_simonground = _partialstate.onground ? 0 : -1;
    cl_state.cl_prediction_active = true;
    return;
  }

  // net hasn't delivered packets in a long time...
  if (i === UPDATE_BACKUP - 1 || to == null) {
    // every command acknowledged: the view stays on the server's state
    if (to === null) {
      CL_RecordView(VIEW_LERP, newest, 1, cl_simorg);
    }
    CL_DrawMovers(movers, 0);
    return;
  }

  // Interpolate some fraction of the final frame
  let f;
  if (to.senttime === lastFrom.senttime) {
    f = 0;
  } else {
    f = (cl_predtime - lastFrom.senttime) / (to.senttime - lastFrom.senttime);
    if (f < 0) f = 0;
    if (f > 1) f = 1;
  }

  // Check for teleport (large position change)
  for (let i = 0; i < 3; i++) {
    if (
      Math.abs(lastFrom.playerstate.origin[i] - to.playerstate.origin[i]) > 128
    ) {
      // Teleported, so don't lerp
      CL_DrawMovers(movers, to.playerstate.movertime);
      VectorCopy(to.playerstate.velocity, cl_simvel);
      VectorCopy(to.playerstate.origin, cl_simorg);
      cl_state.cl_simonground = to.playerstate.onground ? 0 : -1;
      cl_state.cl_prediction_active = true;
      CL_DropView();
      return;
    }
  }

  const start = lastFrom.playerstate.movertime;
  CL_DrawMovers(movers, start + f * (to.playerstate.movertime - start));

  // Interpolate position and velocity
  for (let i = 0; i < 3; i++) {
    cl_simorg[i] = lastFrom.playerstate.origin[i] +
      f * (to.playerstate.origin[i] - lastFrom.playerstate.origin[i]);
    cl_simvel[i] = lastFrom.playerstate.velocity[i] +
      f * (to.playerstate.velocity[i] - lastFrom.playerstate.velocity[i]);
  }

  // with the commands run out the view is the newest one's state, though f is 0
  CL_RecordView(VIEW_LERP, newest, to === lastFrom ? 1 : f, cl_simorg);

  // Set predicted onground state (use the latest predicted frame)
  cl_state.cl_simonground = to.playerstate.onground ? 0 : -1;
  cl_state.cl_prediction_active = true;
}

/**
 * Called when we receive authoritative state from server
 * Updates the acknowledged frame's player state
 */
export function CL_SetServerState(
  origin: Vec3Read,
  velocity: Vec3Read,
  onground: boolean,
): void {
  const frame = frames[incoming_sequence & UPDATE_MASK];
  VectorCopy(origin, frame.playerstate.origin);
  VectorCopy(velocity, frame.playerstate.velocity);
  frame.playerstate.onground = onground;
  // waterlevel belongs to the predicted origin, not the server's
  frame.playerstate.waterlevel = -1;
  // the server's teleport_time and punchangle for the acknowledged move
  frame.playerstate.teleporttime = _cl_serverteleport;
  VectorCopy(cl.punchangle, frame.playerstate.punchangle);
  has_server_state = true;
  _view_snapshot = true;
  frame.playerstate.movertime = 0;
  CL_TrackServerFrame(cl.mtime[0]);
}

export function CL_InitPrediction(): void {
  Cvar_RegisterVariable(cl_pushlatency);
  Cvar_RegisterVariable(cl_nopred);
  Cvar_RegisterVariable(cl_solid_players);
  Cvar_RegisterVariable(cl_predict_players);
  Cvar_RegisterVariable(cl_nqpmove);
  // SERVER_OK: sv_main.ts SV_WriteMovevars, every signon (prediction)
  Cmd_AddCommand("_movevars", CL_Movevars_f, SERVER_OK);
  Cmd_AddCommand("netstats", CL_NetStats_f);
  Pmove_Init();
}

/** Called on level change or disconnect */
export function CL_ResetPrediction(): void {
  CL_ResetMovers();
  outgoing_sequence = 0;
  incoming_sequence = 0;
  validsequence = 0;
  server_sequence = 0;
  has_server_state = false;
  cls_latency = 0;
  cl_displayping = -1;
  cl_last_ping_request = 0;
  cl_predtime = 0;
  _cl_predmovetype = PM_MOVETYPE_WALK;
  _cl_servermovetype = PM_MOVETYPE_WALK;
  _cl_serverteleport = 0;
  _step_count = 0;
  _step_next = 0;
  _step_time = -1;
  _step_msec = 0;
  _step_phase = 0;
  _step_acked = 0;
  _step_choked = 0;
  _frame_msec = 0;
  CL_ResetAhead();
  CL_DropView();
  _view_snapshot = false;
  _smooth_time = 0;

  // sequences restart; the metric rings keep their records
  _predicted_sequence.fill(-1);
  _acksequence = -1;

  cl_simorg.fill(0);
  cl_simvel.fill(0);
  cl_simangles.fill(0);
  cl_state.cl_simonground = -1;
  cl_state.cl_prediction_active = false;

  for (let i = 0; i < UPDATE_BACKUP; i++) {
    frames[i].sequence = -1;
    frames[i].netsequence = -1;
    frames[i].senttime = 0;
    frames[i].receivedtime = -1;
    frames[i].playerstate.clear(); // incl. waterjumptime, oldbuttons, onground
    entity_frames[i].packet_entities.num_entities = 0;
    entity_frames[i].invalid = false;
    entity_frames[i].server_sequence = -1;
  }

  // Players from the previous map must not match server_sequence 0
  for (let i = 0; i < MAX_CLIENTS; i++) {
    const pplayer = predicted_players[i];
    pplayer.active = false;
    pplayer.serverSequence = -1;
    pplayer.modelindex = 0;
    pplayer.flags = 0;
    pplayer.alpha = 0;
    pplayer.origin.fill(0);
    pplayer.velocity.fill(0);
    pplayer.state_origin.fill(0);
    pplayer.state_velocity.fill(0);
    pplayer.prev_origin.fill(0);
    pplayer.prev_angles.fill(0);
    pplayer.angles.fill(0);
    pplayer.mtime = -1;
    pplayer.cmd.angles.fill(0);
  }
}

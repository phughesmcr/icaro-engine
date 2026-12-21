// Origin: Icaro
// Revision 21's snapshot base: svc_serversequence names the snapshot this
// message's players, client data and packet entities are deltas from, and
// each reader takes its base and its record from here (docs/wiki/net.md,
// "Snapshot deltas"). Deltas are decoded against the record kept for the
// base, never against cl.*, and stored as this snapshot's record.

import { msgReadByte, msgReadLong } from "../../../net/msg_read.ts";
import { PE_UPDATE_BACKUP } from "../../../net/protocol/protocol_defs.ts";
import { SnapshotPlayers } from "../../../net/protocol/snapshot_state.ts";
import {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
  clSetServerSequence,
  MAX_CLIENTS,
} from "../../predict/prediction.ts";

/** No svc_serversequence in this message: the reliable stream */
const SNAP_NONE = 0;
/** A snapshot whose base the client has, or a full one */
const SNAP_ACCEPTED = 1;
/** A snapshot whose base the client doesn't have: read, then dropped */
const SNAP_REFUSED = 2;

const snap = {
  state: SNAP_NONE,
  /** the snapshot's sequence */
  sequence: 0,
  /** the base's sequence, or -1 for none */
  base: -1,
};

// What a message that is no snapshot, or a refused one, decodes into: never
// a base, and of a refused snapshot never applied
let _scratchPlayers: SnapshotPlayers | null = null;
let _scratchClientdata = new Int32Array(0);

/** At the start of each server message (clParseServerMessage) */
export function clSnapshotReset(): void {
  snap.state = SNAP_NONE;
  snap.base = -1;
}

/**
 * svc_serversequence: the snapshot's sequence and (revision 21) the age of its
 * base. A base is refused as clParsePacketEntities refuses one: too old,
 * flushed, or never received (its frame holds another sequence's).
 * @see QW/client/cl_ents.c CL_ParsePacketEntities
 */
export function clParseSvcServersequence(_cmd: number): void {
  const seq = msgReadLong();
  const age = msgReadByte();
  const last = clGetServerSequence();
  clSetServerSequence(seq);
  snap.sequence = seq;
  snap.base = -1;
  snap.state = SNAP_ACCEPTED;
  if (age !== 0) {
    const base = seq - age;
    const frame = clGetEntityFrame(base);
    if (
      age >= PE_UPDATE_BACKUP - 1 || frame.invalid ||
      frame.serverSequence !== base
    ) {
      snap.state = SNAP_REFUSED;
    } else {
      snap.base = base;
    }
  }
  if (snap.state === SNAP_ACCEPTED) {
    clGetEntityFrame(seq).players.present = 0;
  } else {
    // Deviation: in QW a lost entity packet still applies svc_playerinfo,
    // which is never a delta. A refused one applies none, so keep the players
    // of the last snapshot present (and solid to prediction) as they were,
    // until a full snapshot comes.
    for (let j = 0; j < MAX_CLIENTS; j++) {
      const p = clGetPredictedPlayer(j);
      if (p !== null && p.serverSequence === last) p.serverSequence = seq;
    }
  }
}

/** Whether this message's state is to be applied: false in a refused snapshot */
export function clSnapshotApplies(): boolean {
  return snap.state !== SNAP_REFUSED;
}

/**
 * What clParsePacketEntities checks a snapshot against: -2 when this message
 * has no svc_serversequence, -3 when its base was refused, -1 for a full
 * snapshot, else the base's sequence
 */
export function clSnapshotBase(): number {
  return snap.state === SNAP_NONE ?
    -2 :
    snap.state === SNAP_REFUSED ?
    -3 :
    snap.base;
}

/** The players of the base, or null for none (each from the default state) */
export function clSnapshotPlayersFrom(): SnapshotPlayers | null {
  return snap.state === SNAP_ACCEPTED && snap.base !== -1 ?
    clGetEntityFrame(snap.base).players :
    null;
}

/** Where this message's players go: the snapshot's record, or a scratch */
export function clSnapshotPlayersTo(): SnapshotPlayers {
  if (snap.state === SNAP_ACCEPTED) {
    return clGetEntityFrame(snap.sequence).players;
  }
  if (_scratchPlayers === null) _scratchPlayers = new SnapshotPlayers();
  _scratchPlayers.present = 0;
  return _scratchPlayers;
}

/**
 * The base's client data of `fields` values (the profile's reader's size), or
 * null for none (from the profile's defaults)
 */
export function clSnapshotClientdataFrom(fields: number): Int32Array | null {
  if (snap.state !== SNAP_ACCEPTED || snap.base === -1) return null;
  const from = clGetEntityFrame(snap.base).clientdata;
  return from.length === fields ? from : null;
}

/** Where this message's client data of `fields` values goes */
export function clSnapshotClientdataTo(fields: number): Int32Array {
  if (snap.state === SNAP_ACCEPTED) {
    const frame = clGetEntityFrame(snap.sequence);
    // once, or for a new game profile
    if (frame.clientdata.length !== fields) {
      frame.clientdata = new Int32Array(fields);
    }
    return frame.clientdata;
  }
  if (_scratchClientdata.length !== fields) {
    _scratchClientdata = new Int32Array(fields);
  }
  return _scratchClientdata;
}

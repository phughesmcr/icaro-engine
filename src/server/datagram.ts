// Origin: WinQuake/sv_main.c; QW/server/sv_send.c; QW/client/net_chan.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/sv_main.c
// Each frame's messages to the clients, within their rate.

import { svSendParticlePrecaches } from "./builtins/particles.ts";
import { svSendLatePrecaches } from "./precache.ts";
import { EF_MUZZLEFLASH } from "../sim/model/types.ts";
import { conPrintf } from "../console/print.ts";
import {
  msgWriteByte,
  msgWriteChar,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_write.ts";
import { szClear, szWrite } from "../net/sizebuf.ts";
import {
  DATAGRAM_MTU,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_PARTICLETYPES,
  STAT_PING,
} from "../sim/limits.ts";
import {
  PE_UPDATE_MASK,
  svc_chokecount,
  svc_moveack,
  svc_nop,
  svc_serversequence,
  svc_signonnum,
  svc_stufftext,
  svc_time,
  svc_updatefrags,
  svc_updatestat,
} from "../net/protocol/protocol_defs.ts";
import {
  Client,
  DropHold,
  NUM_PING_TIMES,
  PRESPAWN_DONE,
  PRESPAWN_FLUSH,
  PRESPAWN_SIGNONBUFS,
  PRESPAWN_SIGNONMSG,
  sv,
  svCustomstats,
  svMulticastClear,
  svs,
} from "./state.ts";
import type { NetSocket } from "../net/socket.ts";
import {
  netCanSendMessage,
  netCanSendUnreliableMessage,
  netSendMessage,
  netSendUnreliableMessage,
} from "../net/driver.ts";
import { netState } from "../net/globals.ts";
import {
  svClearDatagramMarks,
  svCopyClientDatagram,
  svCopyServerDatagram,
} from "./messages.ts";
import { vectorAdd } from "../sim/mathlib.ts";
import { prExtfields } from "../vm/edict.ts";
import { prNextEdict } from "../vm/edict_mem.ts";
import {
  svCsqcActive,
  svCsqcCarryFlags,
  svCsqcSnapshot,
  svCsqcWriteEntities,
} from "./csqc.ts";
import { svPlayerTickOrigin } from "./client_move.ts";
import { svAntilagRecordPlayer, svAntilagRecordTick } from "./antilag.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { svAddPortalsToPVS, svAddSkyRoomToPVS, svFatPVS } from "./pvs.ts";
import {
  svBuildEntityCandidates,
  svEcValid,
  svSetEcValid,
} from "./candidates.ts";
import {
  svWriteEntitiesToClient,
  svWritePlayersToClient,
} from "./entity_send.ts";
import { svSnapshotBaseAge } from "./entity_delta.ts";
import {
  svClientdataFields,
  svWriteClientdataToMessage,
} from "./client_data.ts";
import { svWriteStats } from "./stats.ts";
import { svSendCsprogs } from "./csprogs_send.ts";
import { svCheckEntGravity, svCheckMovevars } from "./signon.ts";
import { svDropClient } from "./client_drop.ts";

// FRAME UPDATES

/** @see WinQuake/sv_main.c SV_ClearDatagram */
export function svClearDatagram() {
  szClear(sv.datagram);
  sv.datagram.overflowed = false;
  svMulticastClear();
  svClearDatagramMarks(); // PROTO-1
}

/**
 * Not in C: records where other clients are sent each player this tick, for
 * antilag.ts to rewind hitscan to (svWritePlayersToClient's origin)
 */
function svRecordPlayers(): void {
  svAntilagRecordTick(sv.time);
  for (let j = 0; j < svs.maxclients; j++) {
    const cl = svs.clients[j];
    if (cl.active === false || cl.spawned === false) continue;
    const ent = cl.edict;
    if (ent == null || ent.v == null) continue;
    svAntilagRecordPlayer(j, svPlayerTickOrigin(cl));
  }
}

// svSetIdealPitch traces six times, and every datagram of a send asks it about
// the same edict (sv_player). Only QuakeC can change what it reads between
// them: SendEntity, or what clears svEcValid (a disconnect or a customizer).
let _idealPitchSet = false;

/** @see WinQuake/sv_main.c SV_SendClientMessages */
export function svSendClientMessages() {
  _idealPitchSet = false;

  // update frags, names, etc
  svUpdateToReliableMessages();

  svBuildEntityCandidates();
  svSetEcValid(true);
  svRecordPlayers();

  // build individual updates
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];

    if (!client.active) {
      continue;
    }

    if (client.spawned) {
      // effect names numbered since this client signed on
      if (client.lateidx < sv.latePrecache.length) {
        svSendLatePrecaches(client);
      }
      if (client.particleidx < MAX_PARTICLETYPES) {
        svSendParticlePrecaches(client);
      }
      svSendCsprogs(client);
      if (!svSendClientDatagram(client)) {
        continue;
      }
    } else {
      // the player isn't totally in the game yet
      // send small keepalive messages if too much time has passed
      // send a full message when the next signon stage has been requested
      // some other message data (name changes, etc) may accumulate
      // between signon stages
      if (!client.sendsignon) {
        if (hostTiming.realtime - client.lastMessage > 5) {
          svSendNop(client);
        }
        continue; // don't send out non-signon messages
      }

      // johnfitz/Ironwail: the signon goes out one buffer per message.
      // Ironwail sends several at once to a local client; here a buffer
      // is about half of client.message, so two rarely fit anyway.
      if (client.sendsignon === PRESPAWN_SIGNONBUFS) {
        if (client.signonidx < sv.numSignonBuffers) {
          const signon = sv.signonBuffers[client.signonidx];
          if (
            client.message.cursize + signon.cursize <= client.message.maxsize
          ) {
            szWrite(client.message, signon.data, signon.cursize);
            client.signonidx++;
          }
        }

        if (client.signonidx === sv.numSignonBuffers) {
          client.sendsignon = PRESPAWN_SIGNONMSG;
        }
      }

      // QSS's particle precaches, over as many messages as they take
      if (
        client.sendsignon === PRESPAWN_SIGNONMSG &&
        // both, not the first that doesn't finish
        (svSendLatePrecaches(client) ? svSendParticlePrecaches(client) : false)
      ) {
        if (client.message.cursize + 2 < client.message.maxsize) {
          msgWriteByte(client.message, svc_signonnum);
          msgWriteByte(client.message, 2);
          client.sendsignon = PRESPAWN_FLUSH;
          client.signon.owed = true;
        }
      }
    }

    // check for an overflowed message
    if (client.message.overflowed) {
      svDropClient(client, true, "its reliable message overflowed");
      client.message.overflowed = false;
      continue;
    }

    if (client.message.cursize || client.dropasap) {
      if (!netCanSendMessage(client.netconnection)) {
        continue;
      }

      if (client.dropasap) {
        svDropClient(client, false); // went to another level
      } else {
        // Reliable bytes count against the budget but are never held back
        // (QW chokes them with the packet). The signon isn't counted, or a
        // low rate would stall the first snapshots behind it.
        const length = client.message.cursize;
        if (netSendMessage(client.netconnection, client.message) === -1) {
          svDropClient(client, true, "", DropHold.Silent); // lost: hold the place
        } else if (client.spawned) {
          svRateCharge(client, length);
        }
        szClear(client.message);
        client.lastMessage = hostTiming.realtime;
        if (client.sendsignon === PRESPAWN_FLUSH) {
          client.sendsignon = PRESPAWN_DONE;
        }
      }
    }
  }

  svSetEcValid(false);

  // clear muzzle flashes
  svCleanupEnts();
}

/**
 * Ironwail sv_main.c SV_WriteUnderwaterOverride: tells the client when the
 * forced underwater state (physics.ts svPhysicsClient) changes.
 * @see Ironwail Quake/sv_main.c SV_WriteUnderwaterOverride
 */
function svWriteUnderwaterOverride(client: Client): void {
  const ent = client.edict;
  if (ent === null || ent.sendforcewater === false) {
    return;
  }

  ent.sendforcewater = false;
  msgWriteByte(client.message, svc_stufftext);
  msgWriteString(client.message, `//v_water ${ent.forcewater ? 1 : 0}\n`);
}

/** @see WinQuake/sv_main.c SV_UpdateToReliableMessages */
export function svUpdateToReliableMessages() {
  const resent = svCheckMovevars();

  // check for changes to be sent over the reliable streams
  for (let i = 0; i < svs.maxclients; i++) {
    const hclient = svs.clients[i];

    if (hclient.edict && hclient.oldFrags !== hclient.edict.v.frags) {
      for (let j = 0; j < svs.maxclients; j++) {
        const client = svs.clients[j];
        if (!client.active) {
          continue;
        }
        msgWriteByte(client.message, svc_updatefrags);
        msgWriteByte(client.message, i);
        msgWriteShort(client.message, hclient.edict.v.frags);
      }

      hclient.oldFrags = hclient.edict.v.frags;
    }
  }

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client.active) {
      continue;
    }
    // Deviation: Ironwail writes stats from serverinfo on, where
    // hostSpawnF's szClear can drop one it has recorded as sent. Here
    // they wait for "begin". Nothing is written when nothing is registered.
    if (client.spawned && svCustomstats.length > 0) {
      svWriteStats(client);
    }
    // The same deviation as the stats: Ironwail writes this before "begin"
    // too, where it could be lost to that szClear.
    if (client.spawned) {
      svWriteUnderwaterOverride(client);
    }
    szWrite(
      client.message,
      sv.reliableDatagram.data,
      sv.reliableDatagram.cursize,
    );
    // after the broadcast, whose _movevars has entgravity 1
    if (client.spawned && client.edict !== null) {
      svCheckEntGravity(client, resent);
    }
  }

  szClear(sv.reliableDatagram);
  sv.reliableDatagram.overflowed = false;
}

// svSendClientDatagram

// Cached buffers for svSendClientDatagram (avoid per-frame allocations)
const _scdBuf = new Uint8Array(MAX_DATAGRAM);

const _scdMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _scdBuf,
  maxsize: MAX_DATAGRAM,
  cursize: 0,
};

const _scdOrg = new Float32Array(3);

// Cached buffers for svSendNop (avoid per-call allocations)
const _sendNopBuf = new Uint8Array(4);

const _sendNopMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _sendNopBuf,
  maxsize: 4,
  cursize: 0,
};

/**
 * The most a client's per-frame datagram may hold. FitzQuake/QuakeSpasm give
 * the local client MAX_DATAGRAM and every other client DATAGRAM_MTU, so a
 * network datagram isn't fragmented. Deliberate deviation: a network client's
 * driver knows the path's limit (less the transport header) and puts it in
 * sock.maxdatagram. That is clamped to
 * [MAX_DATAGRAM_ID, DATAGRAM_MTU]; unknown is id's MAX_DATAGRAM. The floor keeps
 * room for the clientdata and an empty packetentities, which are written
 * unconditionally; a larger message than the path takes still goes out, on
 * the driver's reliable fallback.
 */
export function svClientDatagramSize(sock: NetSocket): number {
  // johnfitz -- if client is nonlocal, use smaller max size so packets aren't fragmented
  if (sock.address === "LOCAL") {
    return MAX_DATAGRAM;
  }

  const size = sock.maxdatagram;
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return MAX_DATAGRAM_ID;
  }

  return Math.min(DATAGRAM_MTU, Math.max(MAX_DATAGRAM_ID, Math.floor(size)));
}

/** QW/client/net_chan.c MAX_BACKUP: the bytes that may be owed */
const RATE_MAX_BACKUP = 200;

/**
 * Bytes a message costs beyond its payload: the channel byte and
 * [magic][sequence][ack] header (framing.ts), as QW counts its netchan
 * header and not UDP's
 */
const RATE_PACKET_OVERHEAD = 10;

/**
 * QW/client/net_chan.c Netchan_CanPacket: whether the client's budget allows
 * another packet at `now`
 */
export function svRateCanPacket(client: Client, now: number): boolean {
  return client.rate.cleartime <
    now + RATE_MAX_BACKUP / client.rate.bytesPerSec;
}

/**
 * QW/client/net_chan.c Netchan_Transmit's cleartime: charges a message of
 * `length` bytes to a network client's budget. A paused server owes nothing,
 * as in C; loopback is memory and has no budget.
 */
export function svRateCharge(
  client: Client,
  length: number,
  now: number = netState.netTime,
): void {
  const sock = client.netconnection;
  if (sock === null || sock.driver === 0) return;
  if (sv.paused) {
    client.rate.cleartime = now;
    return;
  }
  const time = (length + RATE_PACKET_OVERHEAD) / client.rate.bytesPerSec;
  client.rate.cleartime = Math.max(client.rate.cleartime, now) + time;
}

/**
 * Whether this frame's snapshot is held back, counting it if so
 * (QW/server/sv_send.c SV_SendClientMessages): the transport is backed up, or
 * the client's budget is spent. Loopback has no budget and counts nothing.
 */
function svChokeClient(client: Client): boolean {
  const sock = client.netconnection!;
  // refreshes netTime, the budget's clock
  const ready = netCanSendUnreliableMessage(sock);
  if (sock.driver === 0) return ready === false;
  if (
    ready === true &&
    (sv.paused || svRateCanPacket(client, netState.netTime))
  ) {
    return false;
  }
  client.rate.chokecount++;
  return true;
}

/** @see WinQuake/sv_main.c SV_SendClientDatagram */
function svSendClientDatagram(client: Client): boolean {
  // QW-style send gating: skip building expensive per-frame datagrams and try
  // again next frame. What the frame's sv.datagram held is lost to a choked
  // client, as with a dropped packet (QW keeps a datagram per client).
  if (svChokeClient(client)) {
    // the SendFlags of this frame are cleared before the next one
    if (svCsqcActive(client)) svCsqcCarryFlags(client);
    return true;
  }

  _scdMsg.allowoverflow = false;
  _scdMsg.overflowed = false;
  _scdMsg.cursize = 0;
  // johnfitz/QuakeSpasm: a nonlocal client gets a smaller limit. The
  // playerinfo and packet entity writers stop at msg.maxsize and defer the
  // rest; sv.datagram is appended below, whole if it fits, else as many of
  // its first messages as fit (svCopyServerDatagram, PROTO-1).
  _scdMsg.maxsize = svClientDatagramSize(client.netconnection!);

  msgWriteByte(_scdMsg, svc_time);
  msgWriteFloat(_scdMsg, sv.time);

  // Write server sequence number for delta compression, and (revision 21)
  // the age of the snapshot the players, the client data and the packet
  // entities are deltas from (svSnapshotBaseAge, which each writer asks)
  const age = svSnapshotBaseAge(client);
  msgWriteByte(_scdMsg, svc_serversequence);
  msgWriteLong(_scdMsg, client.outgoingSequence);
  msgWriteByte(_scdMsg, age);

  // before svc_clientdata, whose reader takes the acknowledgement
  if (client.move.sequence >= 0) {
    msgWriteByte(_scdMsg, svc_moveack);
    msgWriteShort(_scdMsg, client.move.sequence);
  }

  // Not in a loopback stream: nothing there counts it
  if (client.rate.chokecount > 0) {
    msgWriteByte(_scdMsg, svc_chokecount);
    msgWriteByte(_scdMsg, Math.min(client.rate.chokecount, 255));
    client.rate.chokecount = 0;
  }

  // this frame's record of the client data, and the base's
  const frame = client.frames[client.outgoingSequence & PE_UPDATE_MASK];
  const fields = svClientdataFields();
  if (frame.clientdata.length !== fields) {
    frame.clientdata = new Int32Array(fields); // once, or a new game profile
  }
  const from = age !== 0 ?
    client.frames[(client.outgoingSequence - age) & PE_UPDATE_MASK]
      .clientdata :
    null;
  svWriteClientdataToMessage(
    client.edict!,
    _scdMsg,
    !_idealPitchSet || !svEcValid,
    from !== null && from.length === fields ? from : null,
    frame.clientdata,
  );
  _idealPitchSet = true;

  // Send ping stat (average of recent ping samples, in milliseconds)
  if (client.numPings > 0) {
    let totalPing = 0;
    const count = Math.min(client.numPings, NUM_PING_TIMES);
    for (let i = 0; i < count; i++) {
      totalPing += client.pingTimes[i];
    }

    const pingMs = Math.round((totalPing / count) * 1000);
    if (pingMs !== client.oldPing) {
      msgWriteByte(_scdMsg, svc_updatestat);
      msgWriteByte(_scdMsg, STAT_PING);
      msgWriteLong(_scdMsg, pingMs);
      client.oldPing = pingMs;
    }
  }

  // Send player info for other players (QuakeWorld-style prediction)
  vectorAdd(client.edict!.v.origin, client.edict!.v.view_ofs, _scdOrg);
  const pvs = svFatPVS(_scdOrg);
  svAddSkyRoomToPVS(_scdOrg);
  svAddPortalsToPVS(pvs);
  svWritePlayersToClient(client, client.edict!, pvs, _scdMsg);

  // the program's own entities (SendEntity), before the packet entities
  // that take what the datagram has left
  if (svCsqcActive(client)) {
    svCsqcSnapshot(client, client.edict!, pvs);
    svCsqcWriteEntities(client, _scdMsg);
    _idealPitchSet = false;
  }

  // QW-style delta-compressed entity updates
  svWriteEntitiesToClient(client, client.edict!, pvs, _scdMsg);

  // copy the private datagram if there is space
  svCopyClientDatagram(client.datagram, _scdMsg);

  // copy the server datagram if there is space
  svCopyServerDatagram(_scdMsg);

  // Record frame senttime and increment sequence
  frame.senttime = sv.time;
  client.outgoingSequence++;

  // send the datagram
  const sendResult = netSendUnreliableMessage(client.netconnection, _scdMsg);
  if (sendResult === -1) {
    conPrintf(
      "SV_SendClientDatagram: NET_SendUnreliableMessage returned -1, dropping client %s\n",
      client.name,
    );
    svDropClient(client, true, "", DropHold.Silent); // lost: hold the place
    return false;
  }
  svRateCharge(client, _scdMsg.cursize);

  return true;
}

/**
 * Send a nop message without trashing or sending the accumulated client
 * message buffer
 * @see WinQuake/sv_main.c SV_SendNop
 */
function svSendNop(client: Client): void {
  // Use cached buffer instead of allocating per-call
  _sendNopMsg.cursize = 0;

  msgWriteChar(_sendNopMsg, svc_nop);

  if (netSendUnreliableMessage(client.netconnection, _sendNopMsg) === -1) {
    svDropClient(client, true, "", DropHold.Silent); // lost: hold the place
  }
  client.lastMessage = hostTiming.realtime;
}

/** @see WinQuake/sv_main.c SV_CleanupEnts */
function svCleanupEnts() {
  if (!sv.edicts || !sv.edicts[0]) {
    return;
  }

  // clear muzzle flashes from all edicts
  let ent = prNextEdict(sv.edicts[0]);
  for (let e = 1; e < sv.numEdicts; e++, ent = prNextEdict(ent)) {
    ent.v.effects = (ent.v.effects | 0) & ~EF_MUZZLEFLASH;
  }

  // and the SendFlags every client has taken (Quakespasm-Spiked)
  const flags = prExtfields.SendFlags;
  if (flags >= 0) {
    ent = prNextEdict(sv.edicts[0]);
    for (let e = 1; e < sv.numEdicts; e++, ent = prNextEdict(ent)) {
      ent._fieldAccessor.setFloat(flags, 0);
    }
  }
}

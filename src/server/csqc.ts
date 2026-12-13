// Origin: Quakespasm-Spiked Quake/sv_main.c; Quakespasm-Spiked Quake/host_cmd.c
/**
 * CSQC entities, the server's side. An edict with a .SendEntity function and a
 * .SendFlags field is a CSQC entity for a client that sent enablecsqc: that
 * client gets it as an update the program writes (svcdp_csqcentities), while
 * the entity is in its PVS, and not as a packet entity. A progs without the
 * two fields never gets here; nothing in this file runs for it.
 *
 * Each client has a mask of pending SendFlags for every entity. Each datagram
 * ORs in the entity's SendFlags, runs SendEntity for what is pending, and
 * logs which flags it sent in the frame of that datagram; a frame the client
 * does not acknowledge returns its flags to the mask (SVFTE_Ack and
 * SVFTE_DroppedFrame in Quakespasm-Spiked).
 *
 * Deviations from Quakespasm-Spiked (docs/design/csqc-full-design.md):
 * - An update is `short number [byte high] short length bytes`, and the list
 *   ends with a short 0, so a client with no program can skip it and a demo
 *   plays without one (CSQC_ENT_* in protocol_defs.ts).
 * - It is written before the packet entities, with at most half of what is
 *   left of the datagram, so neither can starve the other. An update larger
 *   than that half is dropped with a warning (QSS retries it forever).
 * - A client sends a clc_delta for each snapshot it has read since its last
 *   move (the newest eight), so a frame that arrived is acknowledged and only
 *   a lost one is taken as dropped.
 * - A player edict with a SendEntity still gets its svc_playerinfo.
 * - customizeentityforclient runs once per entity for a client, as for
 *   packet entities, and viewmodelforclient and exteriormodeltoclient are not
 *   consulted (a CSQC entity has no view model flag).
 *
 * @module
 */

import { conDPrintf } from "../console/console.ts";
import { MAX_EDICTS } from "../sim/engine_defs.ts";
import {
  CSQC_ENT_LONG,
  CSQC_ENT_MAX_BYTES,
  CSQC_ENT_REMOVE,
  PE_UPDATE_BACKUP,
  PE_UPDATE_MASK,
  svcdp_csqcentities,
} from "../net/protocol/protocol_defs.ts";
import { msgWriteByte, msgWriteShort } from "../net/msg_io.ts";
import { szWrite } from "../net/sizebuf.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { OFS_PARM0, OFS_PARM1, OFS_RETURN } from "../vm/opcodes.ts";
import { prExtfields } from "../vm/edict.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import {
  type Edict,
  MAX_ENT_LEAFS,
  prEdictNum,
  prEdictToProg,
  prSetGlobalFloat,
  prSetGlobalInt,
} from "../vm/progs.ts";
import { prGlobalStruct, qcvm } from "../vm/progs_state.ts";
import {
  type Client,
  sv,
  svCsqcEntityBuffer,
  svs,
} from "../host/server_defs.ts";
import { svCustomizeEntity, svCustomizer } from "./sv_main.ts";

/**
 * A client has been sent this entity (and removing it needs a remove).
 * @see Quakespasm-Spiked Quake/server.h SENDFLAG_PRESENT
 */
export const SENDFLAG_PRESENT = 0x80000000;
/**
 * The client needs a remove for it: from the entity leaving its PVS or the
 * game, or from a remove that was lost.
 * @see Quakespasm-Spiked Quake/server.h SENDFLAG_REMOVE
 */
export const SENDFLAG_REMOVE = 0x40000000;
/**
 * The SendFlags bits the program may use. A program that sets SendFlags to -1
 * does not touch PRESENT or REMOVE.
 * @see Quakespasm-Spiked Quake/server.h SENDFLAG_USABLE
 */
export const SENDFLAG_USABLE = 0x00ffffff;

/** @see Quakespasm-Spiked Quake/server.h PVSF_MODE_MASK */
export const PVSF_MODE_MASK = 0x3;
/**
 * Not sent while out of the PVS, but not removed either (the client keeps it).
 * @see Quakespasm-Spiked Quake/server.h PVSF_NOREMOVE
 */
export const PVSF_NOREMOVE = 0x80;
/** @see Quakespasm-Spiked Quake/server.h PVSF_NOTRACECHECK */
export const PVSF_NOTRACECHECK = 0x1;
/** @see Quakespasm-Spiked Quake/server.h PVSF_USEPHS */
export const PVSF_USEPHS = 0x2;
/** @see Quakespasm-Spiked Quake/server.h PVSF_IGNOREPVS */
export const PVSF_IGNOREPVS = 0x3;

/** The SendEntity function's offset in `ent`, 0 for none */
function sendEntityFunction(ent: Edict): number {
  const ofs = prExtfields.SendEntity;
  return ofs < 0 || ent.free ? 0 : ent._fieldAccessor.getInt32(ofs);
}

/** SendFlags as the unsigned bits the masks hold */
function sendFlags(ent: Edict): number {
  return (ent._fieldAccessor.getFloat(prExtfields.SendFlags) & SENDFLAG_USABLE);
}

function pvsFlags(ent: Edict): number {
  const ofs = prExtfields.pvsflags;
  return ofs < 0 ? 0 : ent._fieldAccessor.getFloat(ofs) | 0;
}

/** Whether the progs has CSQC entities at all */
export function svCsqcHasFields(): boolean {
  return prExtfields.SendEntity >= 0 && prExtfields.SendFlags >= 0;
}

/** Whether `client` is sent CSQC entities (it sent enablecsqc, and the progs has some) */
export function svCsqcActive(client: Client): boolean {
  return client.csqcActive && client.csqcBits !== null && svCsqcHasFields();
}

/**
 * Whether `ent` is a CSQC entity, which a client that takes them gets as an
 * update and not as a packet entity.
 */
export function svCsqcIsEntity(ent: Edict): boolean {
  return sendEntityFunction(ent) !== 0;
}

/**
 * Returns the flags a frame logged to the entities, and empties it.
 * @see Quakespasm-Spiked Quake/sv_main.c SVFTE_DroppedFrame
 */
function dropFrame(client: Client, frameIndex: number): void {
  const frame = client.frames[frameIndex & PE_UPDATE_MASK];
  if (frame.csqcSequence === -1) return;
  const bits = client.csqcBits;
  if (bits !== null) {
    for (let i = 0; i < frame.csqcCount; i++) {
      const num = frame.csqcNums[i];
      bits[num] = (bits[num] | frame.csqcBits[i]) >>> 0;
    }
  }
  frame.csqcSequence = -1;
  frame.csqcCount = 0;
}

/**
 * The client's clc_delta: it has read snapshot `sequence` (a byte; the newest
 * outgoing one it can mean). Snapshots between the last one acknowledged and
 * it are taken as dropped, and their flags go back to the entities; this
 * one's are done with.
 * @see Quakespasm-Spiked Quake/sv_main.c SVFTE_Ack
 */
export function svCsqcAck(client: Client, sequence: number): void {
  if (client.csqcBits === null) return;
  const age = ((client.outgoingSequence & 255) - (sequence & 255)) & 255;
  if (age === 0 || age >= PE_UPDATE_BACKUP - 1) return; // the frame being built, or too old
  const acked = client.outgoingSequence - age;
  if (acked <= client.csqcLastAck) return; // stale or repeated
  let first = client.csqcLastAck + 1;
  if (acked - first >= PE_UPDATE_BACKUP) first = acked - PE_UPDATE_BACKUP + 1;
  for (let s = first; s < acked; s++) dropFrame(client, s);
  const frame = client.frames[acked & PE_UPDATE_MASK];
  if (frame.csqcSequence === acked) {
    frame.csqcSequence = -1;
    frame.csqcCount = 0;
  }
  client.csqcLastAck = acked;
}

/**
 * Empties the client's masks and logs: a new level, or a program that stopped.
 * @see Quakespasm-Spiked Quake/sv_main.c SVFTE_SetupFrames
 */
export function svCsqcReset(client: Client): void {
  client.csqcActive = false;
  client.csqcLastAck = -1;
  if (client.csqcBits !== null) client.csqcBits.fill(0);
  for (let i = 0; i < client.frames.length; i++) {
    client.frames[i].csqcSequence = -1;
    client.frames[i].csqcCount = 0;
  }
}

/**
 * The client's program takes CSQC entities (enablecsqc), or does not
 * (disablecsqc: its entities go to it as packet entities again).
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_EnableCSQC_f
 */
export function svCsqcEnable(client: Client, enable: boolean): void {
  if (!enable) {
    svCsqcReset(client);
    return;
  }
  client.csqcActive = true;
  if (client.csqcBits === null) {
    client.csqcBits = new Uint32Array(MAX_EDICTS);
    return;
  }
  // re-flag the entities it has as needing a resend
  const bits = client.csqcBits;
  for (let e = 1; e < bits.length; e++) {
    if ((bits[e] & SENDFLAG_PRESENT) !== 0) {
      bits[e] = (bits[e] | SENDFLAG_USABLE) >>> 0;
    }
  }
}

/**
 * A datagram a client is not sent (svChokeClient): the SendFlags this frame
 * is the only time the program sets, as svCleanupEnts clears them, go into
 * the masks of the entities the client has. The others get every bit when
 * they come into its PVS.
 */
export function svCsqcCarryFlags(client: Client): void {
  const bits = client.csqcBits!;
  for (let e = 1; e < sv.numEdicts; e++) {
    if ((bits[e] & SENDFLAG_PRESENT) === 0) continue;
    const ent = prEdictNum(e);
    if (ent.free || sendEntityFunction(ent) === 0) continue;
    bits[e] = (bits[e] | sendFlags(ent)) >>> 0;
  }
}

/** Whether the client's PVS (and the fields that name it) lets it have `ent` */
function inPvs(ent: Edict, pvs: Uint8Array): boolean {
  if (ent.numLeafs >= MAX_ENT_LEAFS) return true; // sv_main.c: the leafs it kept may miss the visible one
  for (let i = 0; i < ent.numLeafs; i++) {
    const leafnum = ent.leafnums[i];
    if ((pvs[leafnum >> 3] & (1 << (leafnum & 7))) !== 0) return true;
  }
  return false;
}

/** nodrawtoclient and drawonlytoclient, as the packet entities honour them */
function hiddenFrom(ent: Edict, viewer: number): boolean {
  const fields = prExtfields;
  const accessor = ent._fieldAccessor;
  if (
    fields.nodrawtoclient >= 0 &&
    accessor.getInt32(fields.nodrawtoclient) === viewer
  ) return true;
  if (fields.drawonlytoclient >= 0) {
    const only = accessor.getInt32(fields.drawonlytoclient);
    if (only !== 0 && only !== viewer) return true;
  }
  return false;
}

/**
 * Sets each entity's pending bits for this datagram: all of them for one the
 * client has come to see, its SendFlags for one it has, and a remove for one
 * that left (unless it has PVSF_NOREMOVE).
 * @see Quakespasm-Spiked Quake/sv_main.c SVFTE_BuildSnapshotForClient
 */
export function svCsqcSnapshot(
  client: Client,
  clent: Edict,
  pvs: Uint8Array,
): void {
  const bits = client.csqcBits!;
  const viewer = prEdictToProg(clent);
  const clentnum = svs.clients.indexOf(client) + 1;

  for (let e = 1; e < sv.numEdicts; e++) {
    const ent = prEdictNum(e);
    const pending = bits[e];

    if (ent.free || sendEntityFunction(ent) === 0) {
      // gone, or no longer a CSQC entity: the client has one to remove
      if (pending !== 0) bits[e] = (pending | SENDFLAG_REMOVE) >>> 0;
      continue;
    }

    let visible = true;
    const custom = svCustomizer(ent);
    if (custom !== 0 && !svCustomizeEntity(custom, ent, clent)) {
      visible = false;
    } else if (hiddenFrom(ent, viewer)) {
      visible = false;
    } else if (e !== clentnum) { // the viewer's own is always sent
      const mode = pvsFlags(ent) & PVSF_MODE_MASK;
      // QSS has no PHS and sends those as widely as asked: all of the map
      if (mode !== PVSF_IGNOREPVS && mode !== PVSF_USEPHS) {
        visible = inPvs(ent, pvs);
      }
    }

    if (!visible) {
      if (pending !== 0 && (pvsFlags(ent) & PVSF_NOREMOVE) === 0) {
        bits[e] = (pending | SENDFLAG_REMOVE) >>> 0;
      }
    } else if ((pending & SENDFLAG_PRESENT) === 0) {
      bits[e] = (pending | SENDFLAG_USABLE) >>> 0; // new to it: every bit
    } else {
      bits[e] = (pending | sendFlags(ent)) >>> 0; // what SendEntity must say
    }
  }
}

/** Not in C: the warning for an update that never fits, once per entity */
let warned = -1;

/**
 * Writes the pending entities, as many as fit in half the room the datagram
 * has (never more than half a datagram for one): an svcdp_csqcentities list, ended by a short 0. Each is a remove or an
 * update, whose bytes are what SendEntity wrote with MSG_ENTITY.
 * @see Quakespasm-Spiked Quake/sv_main.c SVFTE_WriteCSQCEntitiesToClient
 */
export function svCsqcWriteEntities(
  client: Client,
  msg: SizeBufLike,
): void {
  const bits = client.csqcBits!;
  const sequence = client.outgoingSequence;
  const frame = client.frames[sequence & PE_UPDATE_MASK];
  dropFrame(client, sequence); // flags a frame that is 64 behind never had acknowledged

  const half = (msg.maxsize - msg.cursize) >> 1;
  const limit = msg.cursize + half - 2; // the terminator
  const scratch = svCsqcEntityBuffer();
  const globals = prGlobalStruct();
  const saveSelf = globals.self;
  const clent = client.edict!;
  let wroteHeader = false;

  for (let e = 1; e < sv.numEdicts; e++) {
    const pending = bits[e];
    if ((pending & ~SENDFLAG_PRESENT) === 0) continue;

    let logbits = 0;
    let next = pending;
    const ent = prEdictNum(e);
    let remove = (pending & SENDFLAG_REMOVE) !== 0;
    let update = false;
    let body = 0;

    if (!remove) {
      if (ent.free) {
        remove = (pending & SENDFLAG_PRESENT) !== 0;
        next = 0;
      } else {
        scratch.cursize = 0;
        scratch.overflowed = false;
        globals.self = prEdictToProg(ent);
        prSetGlobalInt(OFS_PARM0, prEdictToProg(clent));
        prSetGlobalFloat(OFS_PARM1, pending & SENDFLAG_USABLE);
        prSetGlobalFloat(OFS_PARM1 + 1, 0);
        prSetGlobalFloat(OFS_PARM1 + 2, 0);
        prExecuteProgram(sendEntityFunction(ent));
        const sent = qcvm.prGlobalsFloat![OFS_RETURN] !== 0;
        if (ent.free) {
          // it freed itself
          remove = (pending & SENDFLAG_PRESENT) !== 0;
          next = 0;
        } else if (sent) {
          update = true;
          body = scratch.cursize;
          if (scratch.overflowed || body > CSQC_ENT_MAX_BYTES) {
            body = -1;
          }
          next = SENDFLAG_PRESENT;
          logbits = pending & SENDFLAG_USABLE;
        } else {
          remove = (pending & SENDFLAG_PRESENT) !== 0;
          next = 0;
        }
      }
    }

    // what it takes: the number, a long number's third byte, and the length
    const header = (e >= CSQC_ENT_LONG ? 3 : 2) + (remove ? 0 : 2);
    const size = (wroteHeader ? 0 : 1) + header + (body > 0 ? body : 0);
    if (!remove && !update) {
      bits[e] = next >>> 0; // it has nothing to say
      continue;
    }
    if (body < 0 || (!remove && size + 2 > (msg.maxsize >> 1))) {
      // never fits: give up these flags. A present entity is asked again when
      // its SendFlags change, a new one at the next datagram, as for one that
      // declines.
      if (warned !== e) {
        conDPrintf(
          "CSQC entity %d: update of %d bytes dropped\n",
          e,
          scratch.cursize,
        );
        warned = e;
      }
      bits[e] = (pending & SENDFLAG_PRESENT) >>> 0;
      continue;
    }
    if (msg.cursize + size > limit) {
      continue; // it keeps every flag for the next datagram; a smaller one may fit
    }

    if (!wroteHeader) {
      msgWriteByte(msg, svcdp_csqcentities);
      wroteHeader = true;
    }
    if (remove) {
      logbits = SENDFLAG_REMOVE;
      next = 0;
    }
    const high = e >= CSQC_ENT_LONG;
    msgWriteShort(
      msg,
      (remove ? CSQC_ENT_REMOVE : 0) |
        (high ? CSQC_ENT_LONG | (e & 0x3fff) : e),
    );
    if (high) msgWriteByte(msg, e >> 14);
    if (!remove) {
      msgWriteShort(msg, body);
      szWrite(msg, scratch.data, body);
    }
    bits[e] = next >>> 0;
    if (logbits !== 0) {
      if (frame.csqcSequence !== sequence) {
        frame.csqcSequence = sequence;
        frame.csqcCount = 0;
      }
      frame.csqcNums[frame.csqcCount] = e;
      frame.csqcBits[frame.csqcCount] = logbits;
      frame.csqcCount++;
    }
  }

  globals.self = saveSelf;
  if (wroteHeader) msgWriteShort(msg, 0);
}

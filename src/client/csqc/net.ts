/**
 * CSQC's network side: the server's entities in the program (CSQC_Ent_Spawn,
 * CSQC_Ent_Update and CSQC_Ent_Remove, run from svcdp_csqcentities), the
 * builtins that read what the server's program wrote (`readbyte` to
 * `readentitynum`, `ReadPicture`), CSQC_Parse_Event (svcfte_cgamepacket),
 * CSQC_Parse_TempEntity (svc_temp_entity, before the engine's own parse), and
 * `sendevent`, which the server runs as CSEv_<name>_<args> (clcfte_qcrequest).
 *
 * The program reads the message only inside CSQC_Ent_Update and
 * CSQC_Parse_Event. An update in the sized form (PROTOCOL_ICARO) has a length,
 * and the caller sets the read position to its end whatever the program read,
 * so a program that reads too little or too much does not lose the next svc
 * (FTEQW warns the same way).
 *
 * Deviations from Quakespasm-Spiked:
 * - A server entity whose edict the program freed (or whose slot the table
 *   gave to another server entity) is new again at its next update, as
 *   FTEQW's `remove` leaves it.
 * - The sized form (revision 11) says how long an update is (FTEQW's "sized").
 * - `sendevent` takes strings, floats, vectors, entities and 32-bit integers
 *   (`s f v e i u`): this VM has no double or 64-bit types, so `F`, `I` and `U`
 *   are a warning and the event is not sent. Before signon is over the event
 *   is held and sent after `begin`, as a `cmd` is (program.ts, PR 2).
 * - `ReadPicture` reads the picture's name and skips its data; nothing is
 *   downloaded or precached.
 *
 * Origin: Quakespasm-Spiked Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_tent.c; Quakespasm-Spiked Quake/pr_ext.c; FTEQW engine/client/pr_clcmd.c; FTEQW engine/client/pr_csqc.c
 *
 * @module
 */

import { conDPrintf } from "../../console/print.ts";
import {
  msgReadAngle,
  msgReadByte,
  msgReadChar,
  msgReadCoord,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
} from "../../net/msg_read.ts";
import {
  msgWriteByte,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../../net/msg_write.ts";
import { SizeBuf, szWrite } from "../../net/sizebuf.ts";
import { MAX_EDICTS } from "../../sim/limits.ts";
import { msgState } from "../../net/msg_state.ts";
import {
  clc_icaro_ext,
  clcfte_qcrequest,
  ICARO_EXT_PACKET,
  ICARO_PACKET_BURST,
  ICARO_PACKET_MAX,
  ICARO_PACKET_RATE,
  QCREQUEST_UINT32,
} from "../../net/protocol/protocol_defs.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { ca_connected, SIGNONS } from "../../host/client_port.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_string,
  ev_vector,
  ev_void,
  OFS_PARM0,
  OFS_RETURN,
} from "../../vm/opcodes.ts";
import { edAlloc, edFree } from "../../vm/edict.ts";
import { prRunError } from "../../vm/exec.ts";
import {
  prEdictNum,
  prGlobalEdict,
  prGlobalFloat,
  prGlobalInt,
  prGlobalString,
  prGlobalVector,
  prSetGlobalFloat,
  prSetGlobalInt,
  prSetTempString,
} from "../../vm/progs.ts";
import { prGlobalStruct, qcvm } from "../../vm/progs_state.ts";
import { cls } from "../session.ts";

type Builtin = () => void;

/** The program's entry points for the network, 0 for none, and its state */
export const csqcNet = {
  /** CSQC_Ent_Update(float isnew), for the server's own program only */
  entUpdate: 0,
  /** CSQC_Ent_Remove() */
  entRemove: 0,
  /** CSQC_Ent_Spawn(float entnum): FTEQW's, sets `self` to the new entity */
  entSpawn: 0,
  /** CSQC_Parse_Event() */
  parseEvent: 0,
  /** CSQC_Parse_TempEntity(): returns whether it took the message */
  parseTempEntity: 0,
  /** Runs a function number in the client's VM, which is active */
  execute: (_fnum: number): void => {},
  /** The reads are allowed: inside CSQC_Ent_Update or CSQC_Parse_Event */
  mayRead: false,
  /** FTE's replacement deltas: an entity number past 0x7fff has a byte more */
  wideEntities: false,
};

// The client edict (its index) of each server entity, -1 for none, and the
// server entity each client edict was made for: an edict the program freed
// and the table reused is not taken for the old entity's
let byNumber = new Int32Array(0);
let ownerOf = new Int32Array(0);
/** QSS grows its table by this many entries */
const ENT_CHUNK = 64;

/** Forgets the server's entities, and the program's entry points */
export function csqcNetClear(): void {
  byNumber = new Int32Array(0);
  ownerOf = new Int32Array(0);
  csqcNet.entUpdate = csqcNet.entRemove = csqcNet.entSpawn = 0;
  csqcNet.parseEvent = csqcNet.parseTempEntity = 0;
  csqcNet.mayRead = false;
  held.length = 0;
  packetTokens = ICARO_PACKET_BURST;
  packetTime = 0;
}

/**
 * Finds the entry points of the loaded program. The server's own program
 * (`full`) takes entities, as Quakespasm-Spiked zeroes them for the HUD set; an
 * event may go to any.
 * @see Quakespasm-Spiked Quake/host.c CL_LoadCSProgs
 */
export function csqcNetLoad(
  find: (name: string) => number,
  full: boolean,
  execute: (fnum: number) => void,
): void {
  csqcNet.execute = execute;
  csqcNet.entUpdate = full ? find("CSQC_Ent_Update") : 0;
  csqcNet.entRemove = full ? find("CSQC_Ent_Remove") : 0;
  csqcNet.entSpawn = full ? find("CSQC_Ent_Spawn") : 0;
  csqcNet.parseEvent = find("CSQC_Parse_Event");
  csqcNet.parseTempEntity = find("CSQC_Parse_TempEntity");
}

function growTables(entnum: number): void {
  if (entnum >= MAX_EDICTS) {
    prRunError("CSQC entity " + entnum + " is past MAX_EDICTS");
  }
  if (entnum >= byNumber.length) {
    const size = Math.min(MAX_EDICTS, entnum + ENT_CHUNK);
    const next = new Int32Array(size).fill(-1);
    next.set(byNumber);
    byNumber = next;
  }
}

function growOwners(index: number): void {
  if (index >= ownerOf.length) {
    const next = new Int32Array(index + ENT_CHUNK).fill(-1);
    next.set(ownerOf);
    ownerOf = next;
  }
}

/**
 * The client edict (its index) of the server's entity, or -1 when it has none
 * or the program has freed it
 */
function entityOf(entnum: number): number {
  if (entnum >= byNumber.length) return -1;
  const index = byNumber[entnum];
  if (index <= 0) return -1;
  return prEdictNum(index).free === false && ownerOf[index] === entnum ?
    index :
    -1;
}

/**
 * CSQC_Ent_Remove for server entity entnum, or a free when the program has
 * none: the server removed it (or it left the player's PVS)
 * @see Quakespasm-Spiked Quake/cl_parse.c CSQC_ClearCsEdictForSSQC
 */
export function csqcNetEntRemove(entnum: number): void {
  if (entnum >= byNumber.length) return;
  const index = entityOf(entnum);
  byNumber[entnum] = -1;
  if (index < 0) return; // the program already freed it

  const g = prGlobalStruct();
  const self = g.self;
  g.self = index;
  if (csqcNet.entRemove !== 0) {
    csqcNet.execute(csqcNet.entRemove);
  } else {
    edFree(prEdictNum(index));
  }
  g.self = self;
}

/**
 * CSQC_Ent_Spawn (if the program has it) and CSQC_Ent_Update for the server's
 * entity entnum, whose bytes the program reads
 * @see Quakespasm-Spiked Quake/cl_parse.c CSQC_UpdateCsEdictForSSQC
 * @see FTEQW engine/client/pr_csqc.c CSQC_ParseEntities
 */
export function csqcNetEntUpdate(entnum: number): void {
  growTables(entnum);
  const g = prGlobalStruct();
  const self = g.self;

  let index = entityOf(entnum);
  const isnew = index < 0;
  if (isnew) {
    if (csqcNet.entSpawn !== 0) {
      g.self = 0;
      prSetGlobalFloat(OFS_PARM0, entnum);
      csqcNet.execute(csqcNet.entSpawn);
      // the program made it, and may have made it any entity
      index = g.self;
      if (index <= 0 || prEdictNum(index).free === true) {
        index = edAlloc().index;
        setEntnum(index, entnum);
      }
    } else {
      index = edAlloc().index;
      setEntnum(index, entnum);
    }
    growOwners(index);
    ownerOf[index] = entnum;
    byNumber[entnum] = index;
  }

  prSetGlobalFloat(OFS_PARM0, isnew ? 1 : 0);
  g.self = index;
  csqcNet.mayRead = true;
  try {
    csqcNet.execute(csqcNet.entUpdate);
  } finally {
    csqcNet.mayRead = false;
  }
  if (csqcNet.entSpawn !== 0) {
    // the program may have swapped the entity for another (FTEQW)
    const now = g.self;
    if (now > 0 && now !== index && prEdictNum(now).free === false) {
      growOwners(now);
      ownerOf[now] = entnum;
      byNumber[entnum] = now;
    }
  }
  g.self = self;
}

function setEntnum(index: number, entnum: number): void {
  const ofs = qcvm.extfields.entnum;
  if (ofs >= 0) prEdictNum(index)._fieldAccessor.setFloat(ofs, entnum);
}

/**
 * CSQC_Parse_Event, which reads the rest of its message with the `read`
 * builtins
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseServerMessage
 */
export function csqcNetParseEvent(): void {
  csqcNet.mayRead = true;
  try {
    csqcNet.execute(csqcNet.parseEvent);
  } finally {
    csqcNet.mayRead = false;
  }
}

/**
 * CSQC_Parse_TempEntity, which reads the message after the svc with the
 * `read` builtins. Returns what it did: true took it, false leaves it to the
 * engine, which reads from where the program started.
 * @see Quakespasm-Spiked Quake/cl_tent.c CL_ParseTEnt
 */
export function csqcNetParseTempEntity(): boolean {
  csqcNet.mayRead = true;
  try {
    csqcNet.execute(csqcNet.parseTempEntity);
  } finally {
    csqcNet.mayRead = false;
  }
  return prGlobalFloat(OFS_RETURN) !== 0;
}

// reading -- pr_ext.c PF_cl_read*

/** Run error unless the program is in an update or an event, and in bounds */
function readAllowed(name: string): void {
  if (csqcNet.mayRead === false) {
    prRunError(name + " is not valid at this time");
  }
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readbyte */
function pfReadbyte(): void {
  readAllowed("readbyte");
  prSetGlobalFloat(OFS_RETURN, msgReadByte());
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readchar */
function pfReadchar(): void {
  readAllowed("readchar");
  prSetGlobalFloat(OFS_RETURN, msgReadChar());
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readshort */
function pfReadshort(): void {
  readAllowed("readshort");
  prSetGlobalFloat(OFS_RETURN, msgReadShort());
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readlong */
function pfReadlong(): void {
  readAllowed("readlong");
  prSetGlobalFloat(OFS_RETURN, msgReadLong());
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readcoord */
function pfReadcoord(): void {
  readAllowed("readcoord");
  prSetGlobalFloat(OFS_RETURN, msgReadCoord());
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readangle */
function pfReadangle(): void {
  readAllowed("readangle");
  prSetGlobalFloat(OFS_RETURN, msgReadAngle());
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readstring */
function pfReadstring(): void {
  readAllowed("readstring");
  prSetGlobalInt(OFS_RETURN, prSetTempString(msgReadString()));
}

/** @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readfloat */
function pfReadfloat(): void {
  readAllowed("readfloat");
  prSetGlobalFloat(OFS_RETURN, msgReadFloat());
}

/**
 * readentitynum #368: the server's number of an entity, a short (Icaro's
 * WriteEntity); with FTE's replacement deltas a number past 0x7fff has a
 * byte more, as QSS reads it
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_readentitynum
 * @see Quakespasm-Spiked Quake/common.c MSG_ReadEntity
 */
function pfReadentitynum(): void {
  readAllowed("readentitynum");
  let e = msgReadShort() & 0xffff;
  if (csqcNet.wideEntities === true && (e & 0x8000) !== 0) {
    e = ((e & 0x7fff) << 8) | msgReadByte();
  }
  prSetGlobalFloat(OFS_RETURN, e);
}

/**
 * ReadPicture #501: a picture's name, then its data's length and bytes.
 * Returns the name; the data is skipped.
 * @see FTEQW engine/client/pr_csqc.c PF_ReadPicture
 */
function pfReadpicture(): void {
  readAllowed("ReadPicture");
  const name = msgReadString();
  const size = msgReadShort() & 0xffff;
  msgState.msgReadCount += size;
  prSetGlobalInt(OFS_RETURN, prSetTempString(name));
}

// sendevent -- pr_ext.c PF_cl_sendevent

const eventBuf = new SizeBuf();
eventBuf.data = new Uint8Array(4096);
eventBuf.maxsize = 4096;
eventBuf.allowoverflow = true;

/** Events sent before signon was over, held for after `begin` */
const held: Uint8Array[] = [];
const MAX_HELD_EVENTS = 32;

/**
 * Writes the event to the connection, or holds it until signon is over
 * (`cmd` is held the same way, program.ts). Nothing goes during a demo.
 */
function sendEvent(): void {
  if (cls.state !== ca_connected || cls.demoplayback === true) return;
  if (eventBuf.overflowed === true) {
    conDPrintf("sendevent: the event is too big\n");
    return;
  }
  if (cls.signon < SIGNONS - 1) {
    if (held.length >= MAX_HELD_EVENTS) {
      conDPrintf("sendevent: too many events held until signon is over\n");
      return;
    }
    held.push(eventBuf.data.slice(0, eventBuf.cursize));
    return;
  }
  writeHeld(eventBuf.data, eventBuf.cursize);
}

function writeHeld(data: Uint8Array, size: number): void {
  if (cls.message.cursize + size > cls.message.maxsize) {
    conDPrintf("sendevent: the connection's message is full\n");
    return; // the event is lost; the connection stays
  }
  szWrite(cls.message, data, size);
}

/** `begin` has been sent: the events held until now go after it */
export function csqcNetSignonBegun(): void {
  if (held.length === 0) return;
  for (const event of held) writeHeld(event, event.length);
  held.length = 0;
}

/**
 * sendevent #359 (name, argument types, up to six values: a call has eight
 * parms and the name and the types take two): the server runs
 * CSEv_<name>_<types>. Types: s string, f float, v vector, e entity (the
 * server's number of it), i and u 32-bit integer. A type this VM cannot hold
 * (F, I, U) is a warning, and the event is not sent.
 * @see Quakespasm-Spiked Quake/pr_ext.c PF_cl_sendevent
 */
function pfSendevent(): void {
  const name = prGlobalString(OFS_PARM0);
  const types = prGlobalString(OFS_PARM0 + 3);
  const buf = eventBuf;
  buf.cursize = 0;
  buf.overflowed = false;

  msgWriteByte(buf, clcfte_qcrequest);
  let count = 0;
  // a call has eight parms, and the name and the types take two
  for (let a = 2; a < 8 && count < types.length; a++, count++) {
    const ofs = OFS_PARM0 + a * 3;
    switch (types[count]) {
      case "s":
        msgWriteByte(buf, ev_string);
        msgWriteString(buf, prGlobalString(ofs));
        break;
      case "f":
        msgWriteByte(buf, ev_float);
        msgWriteFloat(buf, prGlobalFloat(ofs));
        break;
      case "i":
        msgWriteByte(buf, ev_ext_integer);
        msgWriteLong(buf, prGlobalInt(ofs));
        break;
      case "u":
        msgWriteByte(buf, QCREQUEST_UINT32);
        msgWriteLong(buf, prGlobalInt(ofs));
        break;
      case "v": {
        const v = prGlobalVector(ofs);
        msgWriteByte(buf, ev_vector);
        msgWriteFloat(buf, v[0]);
        msgWriteFloat(buf, v[1]);
        msgWriteFloat(buf, v[2]);
        break;
      }
      case "e": {
        // the server's number of it: ours means nothing to the server
        const ed = prGlobalEdict(ofs);
        const ofsNum = qcvm.extfields.entnum;
        const number = ofsNum >= 0 ? ed._fieldAccessor.getFloat(ofsNum) : 0;
        msgWriteByte(buf, ev_entity);
        msgWriteShort(buf, number);
        break;
      }
      default:
        conDPrintf(
          "sendevent: argument type '%s' is not supported\n",
          types[count],
        );
        return;
    }
  }
  msgWriteByte(buf, ev_void);
  msgWriteString(buf, name);
  sendEvent();
}

/** FTE's NETERR_*, sendpacket's return values (net.h) */
export const NETERR_SENT = 0;
export const NETERR_NOROUTE = 1;
export const NETERR_DISCONNECTED = 2;
export const NETERR_MTU = 3;
export const NETERR_CLOGGED = 4;

// The sendpacket limit's bucket, as the server's (net/protocol/protocol_defs.ts ICARO_PACKET_RATE)
let packetTokens = ICARO_PACKET_BURST;
let packetTime = 0;

/** A server's address without its scheme, case or closing slash */
function addressKey(address: string): string {
  return address.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/\/+$/, "");
}

/**
 * float(string dest, string content, ...) sendpacket = #242: FTE's
 * out-of-band packet, which here goes only to the server the client is
 * connected to (a browser has no UDP), as a message on the game connection
 * for the server program's SV_ParseConnectionlessPacket. The content is the
 * parms after dest joined, at most ICARO_PACKET_MAX bytes; FTE's four 0xff
 * bytes in front are not sent. Returns NETERR_SENT, NETERR_NOROUTE for any
 * other address, NETERR_DISCONNECTED when the signon isn't over (or in a
 * demo), NETERR_MTU for a long packet and NETERR_CLOGGED past the rate or the
 * connection's room.
 * @see FTEQW engine/client/pr_clcmd.c PF_cl_SendPacket
 */
function pfSendpacket(): void {
  const dest = prGlobalString(OFS_PARM0);
  let content = "";
  for (let a = 1; a < qcvm.prArgc; a++) {
    content += prGlobalString(OFS_PARM0 + a * 3);
  }
  prSetGlobalFloat(OFS_RETURN, sendPacket(dest, content));
}

function sendPacket(dest: string, content: string): number {
  if (cls.state !== ca_connected || cls.demoplayback === true) {
    return NETERR_DISCONNECTED;
  }
  if (
    cls.netcon === null ||
    addressKey(dest) !== addressKey(cls.netcon.address)
  ) {
    return NETERR_NOROUTE;
  }
  if (cls.signon < SIGNONS) return NETERR_DISCONNECTED;
  if (content.length > ICARO_PACKET_MAX) return NETERR_MTU;

  const now = hostTiming.realtime;
  const tokens = Math.min(
    packetTokens + Math.max(0, now - packetTime) * ICARO_PACKET_RATE,
    ICARO_PACKET_BURST,
  );
  if (tokens < 1) {
    packetTokens = tokens;
    packetTime = now;
    return NETERR_CLOGGED;
  }
  const buf = cls.message;
  if (buf.cursize + 5 + content.length > buf.maxsize) return NETERR_CLOGGED;
  packetTokens = tokens - 1;
  packetTime = now;

  msgWriteByte(buf, clc_icaro_ext);
  msgWriteShort(buf, ICARO_EXT_PACKET);
  msgWriteShort(buf, content.length);
  for (let i = 0; i < content.length; i++) {
    msgWriteByte(buf, content.charCodeAt(i) & 0xff);
  }
  return NETERR_SENT;
}

/** The rows for the program's builtin table: name, builtin, number */
export const csqcNetRows: [string, Builtin, number][] = [
  ["sendevent", pfSendevent, 359],
  ["readbyte", pfReadbyte, 360],
  ["ReadByte", pfReadbyte, 360],
  ["readchar", pfReadchar, 361],
  ["ReadChar", pfReadchar, 361],
  ["readshort", pfReadshort, 362],
  ["ReadShort", pfReadshort, 362],
  ["readlong", pfReadlong, 363],
  ["ReadLong", pfReadlong, 363],
  ["readcoord", pfReadcoord, 364],
  ["ReadCoord", pfReadcoord, 364],
  ["readangle", pfReadangle, 365],
  ["ReadAngle", pfReadangle, 365],
  ["readstring", pfReadstring, 366],
  ["ReadString", pfReadstring, 366],
  ["readfloat", pfReadfloat, 367],
  ["ReadFloat", pfReadfloat, 367],
  ["readentitynum", pfReadentitynum, 368],
  ["ReadPicture", pfReadpicture, 501],
  ["sendpacket", pfSendpacket, 242],
];

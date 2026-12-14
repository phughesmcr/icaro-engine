// Origin: Quakespasm-Spiked Quake/cl_parse.c; FTEQW engine/client/pr_csqc.c
// The FTE and DarkPlaces messages of a stream with FTE extensions.

import { conDPrintf } from "../../../console/print.ts";
import {
  msgReadByte,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
} from "../../../net/msg_read.ts";
import {
  CSQC_ENT_LONG,
  CSQC_ENT_REMOVE,
  PEXT2_PREDINFO,
  PEXT2_REPLACEMENTDELTAS,
  PEXT2_VOICECHAT,
} from "../../../net/protocol/protocol_defs.ts";
import { cl } from "../../session.ts";
import { vectorCopy } from "../../../sim/mathlib.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { csqcNet } from "../../csqc/net.ts";
import { clState } from "../../client_state.ts";
import {
  clFte,
  fteParseEntitiesUpdate,
  fteParseSpawnBaseline,
  fteReadAngle16,
  fteSetStat,
} from "../fte.ts";
import { msgState } from "../../../net/msg_state.ts";
import { VERSION_FTE } from "./entities.ts";
import { clParseStatic } from "./effects.ts";
import { _setAngles, clParseSvcTime } from "./svc.ts";

// The messages of a stream with FTE extensions (Quakespasm-Spiked cl_parse.c
// CL_ParseServerMessage). The 15, 666 and 999 messages stay, so these add to
// them; PROTOCOL_ICARO takes no extensions.

function clCheckFte(bit: number, name: string): void {
  if ((clFte.pext2 & bit) === 0) {
    clientHostCalls.hostError("Received " + name + " but extension not active");
  }
}

export function clParseSvcTimeFte(cmd: number) {
  clParseSvcTime(cmd);
  // the server's ack of our move sequence
  if ((clFte.pext2 & PEXT2_PREDINFO) !== 0) msgReadShort();
}

export function clParseSvcUpdatestatFte(_cmd: number) {
  const i = msgReadByte();
  const value = msgReadLong();
  fteSetStat(i, value, value);
}

export function clParseSvcdpUpdatestatbyte(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcdp_updatestatbyte");
  const i = msgReadByte();
  const value = msgReadByte();
  fteSetStat(i, value, value);
}

export function clParseSvcfteUpdatestatfloat(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updatestatfloat");
  const i = msgReadByte();
  const value = msgReadFloat();
  fteSetStat(i, Math.trunc(value) | 0, value);
}

// CSQC's string stats: nothing here reads them
export function clParseSvcfteUpdatestatstring(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updatestatstring");
  msgReadByte();
  msgReadString();
}

export function clParseSvcfteSpawnstatic2(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_spawnstatic2");
  clParseStatic(VERSION_FTE);
}

export function clParseSvcfteSpawnbaseline2(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_spawnbaseline2");
  fteParseSpawnBaseline();
}

export function clParseSvcfteUpdateentities(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updateentities");
  fteParseEntitiesUpdate();
}

export function clParseSvcfteSetangledelta(_cmd: number) {
  for (let i = 0; i < 3; i++) {
    _setAngles[i] = fteReadAngle16();
  }
  const hook = clState.csqcParseSetAngles;
  if (hook !== null && hook(_setAngles, true)) return;
  for (let i = 0; i < 3; i++) cl.viewangles[i] += _setAngles[i];
  vectorCopy(cl.viewangles, cl.setangles);
}

// Voice chat is not played: [byte] sender, gen, seq, [short] length, data
export function clParseSvcfteVoicechat(_cmd: number) {
  clCheckFte(PEXT2_VOICECHAT, "svcfte_voicechat");
  for (let i = 0; i < 3; i++) msgReadByte();
  for (let i = msgReadShort() & 0xffff; i > 0; i--) msgReadByte();
}

/**
 * svcdp_csqcentities in QSS's form (a 999 demo with FTE's extensions): no
 * length, so each update is read by CSQC_Ent_Update alone, and a client with
 * no program (or the HUD set) cannot go on.
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseCSQCEntitiesUpdate
 */
export function clParseSvcdpCsqcentities(_cmd: number) {
  const update = clState.csqcEntUpdate;
  const remove = clState.csqcEntRemove;
  if (update === null || remove === null) {
    clientHostCalls.hostError("Received svc_csqcentities but unable to parse");
  }
  csqcNet.wideEntities = (clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0;
  for (;;) {
    let entnum = msgReadShort() & 0xffff;
    const removeFlag = (entnum & CSQC_ENT_REMOVE) !== 0;
    if (csqcNet.wideEntities === true && (entnum & CSQC_ENT_LONG) !== 0) {
      entnum = (entnum & 0x3fff) | (msgReadByte() << 14);
    } else {
      entnum &= ~CSQC_ENT_REMOVE;
    }
    if (
      (entnum === 0 && removeFlag === false) || msgState.msgBadRead === true
    ) {
      return; // the end of the list
    }
    if (removeFlag === true) {
      if (entnum !== 0) remove(entnum);
    } else {
      update(entnum);
    }
  }
}

/**
 * svcdp_csqcentities in PROTOCOL_ICARO (revision 11): the list of entries
 * csqc.ts writes (CSQC_ENT_* in protocol_defs.ts), each update with its
 * length. A client with no program skips them by it, and one with a program
 * runs CSQC_Ent_Update on each and goes on from the end of the update
 * whatever the program read (FTEQW's "sized" form).
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseCSQCEntitiesUpdate
 * @see FTEQW engine/client/pr_csqc.c CSQC_ParseEntities
 */
export function clParseSvcdpCsqcentitiesSized(_cmd: number) {
  const update = clState.csqcEntUpdate;
  const remove = clState.csqcEntRemove;
  csqcNet.wideEntities = false;
  for (;;) {
    const word = msgReadShort() & 0xffff;
    if (msgState.msgBadRead === true) {
      clientHostCalls.hostError(
        "CL_ParseServerMessage: svc_csqcentities overruns the message",
      );
    }
    if (word === 0) return; // the end of the list
    let entnum = word & 0x3fff;
    // a number past 14 bits
    if ((word & CSQC_ENT_LONG) !== 0) entnum |= msgReadByte() << 14;
    if ((word & CSQC_ENT_REMOVE) !== 0) {
      if (remove !== null && entnum !== 0) remove(entnum);
      continue;
    }
    const length = msgReadShort() & 0xffff;
    if (
      (msgState.msgBadRead as boolean) === true ||
      msgState.msgReadCount + length > msgState.netMessage.cursize
    ) {
      clientHostCalls.hostError(
        "CL_ParseServerMessage: svc_csqcentities overruns the message",
      );
    }
    const end = msgState.msgReadCount + length;
    if (update !== null && entnum !== 0) update(entnum);
    if (msgState.msgReadCount !== end && update !== null) {
      conDPrintf(
        "CSQC entity %d: the program read %d of %d bytes\n",
        entnum,
        msgState.msgReadCount - (end - length),
        length,
      );
    }
    if ((msgState.msgBadRead as boolean) === true) {
      clientHostCalls.hostError(
        "CL_ParseServerMessage: svc_csqcentities overruns the message",
      );
    }
    msgState.msgReadCount = end; // an update that was read short or long
  }
}

/**
 * svcfte_cgamepacket: the rest is CSQC_Parse_Event's to read. Without the
 * program's handler the message cannot be skipped, as in QSS.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseServerMessage
 */
export function clParseSvcfteCgamepacket(_cmd: number) {
  const event = clState.csqcParseEvent;
  if (event === null) {
    clientHostCalls.hostError("CSQC_Parse_Event: Missing or incompatible CSQC");
  }
  csqcNet.wideEntities = (clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0;
  event();
}

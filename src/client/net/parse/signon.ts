// Origin: Icaro; WinQuake/cl_parse.c
// Keepalives while a signon loads, and the PROTOCOL_ICARO hello.

import { conDPrintf, conPrintf } from "../../../console/print.ts";
import {
  msgReadByte,
  msgReadLong,
  msgReadShort,
  msgReadString,
} from "../../../net/msg_read.ts";
import { msgWriteByte } from "../../../net/msg_write.ts";
import { szClear } from "../../../net/sizebuf.ts";
import { sysFloatTime } from "../../../platform/sys.ts";
import {
  clc_nop,
  ICAP_REQUIRED_KNOWN,
  ICARO_REVISION,
  svc_nop,
} from "../../../net/protocol/protocol_defs.ts";
import { cls } from "../../session.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { localServer } from "../../../host/local_server.ts";
import { netSendMessage } from "../../../net/driver.ts";
import { clGetMessage } from "../demo.ts";
import { gameClientState } from "../../../host/game_client.ts";
import { msgState } from "../../../net/msg_state.ts";
import { clIcaro } from "./state.ts";

// clKeepaliveMessage
//
// When the client is taking a long time to load stuff, send keepalive messages
// so the server doesn't disconnect.
let _keepaliveLastmsg = 0;
// netMessage is saved here while the queued messages are read (C's olddata)
let _keepaliveOlddata: Uint8Array | null = null;

/** @see WinQuake/cl_parse.c CL_KeepaliveMessage */
export function clKeepaliveMessage(): void {
  if (localServer().active) {
    return; // no need if server is local
  }
  if (cls.demoplayback) {
    return;
  }

  // read messages from server, should just be nops
  const oldsize = msgState.netMessage.cursize;
  if (
    _keepaliveOlddata === null ||
    _keepaliveOlddata.length < msgState.netMessage.data.length
  ) {
    _keepaliveOlddata = new Uint8Array(msgState.netMessage.data.length);
  }
  _keepaliveOlddata.set(msgState.netMessage.data.subarray(0, oldsize));

  let ret;
  do {
    ret = clGetMessage();
    switch (ret) {
      case 0:
        break; // nothing waiting
      case 1:
        clientHostCalls.hostError("CL_KeepaliveMessage: received a message");
        break;
      case 2:
        // C reads the byte with MSG_ReadByte, which would move the
        // read cursor of the message being parsed; peek at it instead.
        // clGetMessage has already dropped the nops, so this is a
        // real datagram. C errors here. Here the transports don't
        // order datagrams with the reliable stream, so an entity
        // update sent before a level change can still arrive after
        // svc_serverinfo: drop it instead (deviation for our transport).
        if (msgState.netMessage.data[0] !== svc_nop) {
          conDPrintf("CL_KeepaliveMessage: dropped a stale datagram\n");
        }
        break;
      default:
        clientHostCalls.hostError("CL_KeepaliveMessage: CL_GetMessage failed");
    }
  } while (ret > 0);

  msgState.netMessage.data.set(_keepaliveOlddata.subarray(0, oldsize));
  msgState.netMessage.cursize = oldsize;

  // check time
  const time = sysFloatTime();
  if (time - _keepaliveLastmsg < 5) {
    return;
  }
  _keepaliveLastmsg = time;

  // write out a nop
  // Precaching runs synchronously, so the transport only puts this on the
  // wire once control returns to the event loop.
  conPrintf("--> client to server keepalive\n");

  msgWriteByte(cls.message, clc_nop);
  netSendMessage(cls.netcon, cls.message);
  szClear(cls.message);
}

/**
 * Reads the rest of PROTOCOL_ICARO's versioned hello after the marker
 * (protocol.ts) into clIcaro. A revision, game
 * profile or required capability bit this client can't read is a hostError
 * that names it. Unknown optional bits are kept but don't matter: they only
 * gate svc_icaro_ext ids, which the client skips.
 */
export function clParseIcaroHello() {
  const revision = msgReadShort();
  if (revision !== ICARO_REVISION) {
    clientHostCalls.hostError(
      "Server uses Icaro revision " + revision + ", not " + ICARO_REVISION +
        (revision > ICARO_REVISION ?
          ". Reload the page." :
          ". It is from an older build: a room's host must reload the page, " +
          "a server must be updated."),
    );
  }

  const game = msgReadString();
  if (game !== gameClientState.protocolId) {
    clientHostCalls.hostError("This client can't play " + game);
  }
  clIcaro.game = game;

  let missing = "";
  const nreq = msgReadByte();
  for (let w = 0; w < nreq; w++) {
    const word = msgReadLong() >>> 0;
    clIcaro.required.push(word);
    const known = w < ICAP_REQUIRED_KNOWN.length ? ICAP_REQUIRED_KNOWN[w] : 0;
    const unknown = (word & ~known) >>> 0;
    if (unknown !== 0) {
      missing += (missing.length > 0 ? ", " : "") + w + ":0x" +
        unknown.toString(16).padStart(8, "0");
    }
  }
  const nopt = msgReadByte();
  for (let w = 0; w < nopt; w++) {
    clIcaro.optional.push(msgReadLong() >>> 0);
  }
  clIcaro.csprogsHash = msgReadLong() >>> 0;
  clIcaro.csprogsSize = msgReadLong() >>> 0;
  if (missing.length > 0) {
    clientHostCalls.hostError(
      "Server uses Icaro features this client lacks (required " + missing +
        "). Update the client.",
    );
  }
}

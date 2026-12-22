// Origin: WinQuake/sv_user.c; QuakeSpasm Quake/sv_user.c; Ironwail Quake/sv_user.c; Quakespasm-Spiked Quake/sv_user.c; QW/server/sv_user.c
// Reading a client's messages: clc_* parsing, commands, QC requests and packets.

import { joinLog } from "../platform/join_log.ts";
import { sysPrintf } from "../platform/sys.ts";
import { svAntilagNoteAck } from "./antilag.ts";
import { svBucketRefill, svReadClientMove } from "./client_move.ts";
import { svCsqcAck } from "./csqc.ts";
import {
  cbufInsertText,
  cmdClientNames,
  cmdExecuteString,
} from "../console/cmd.ts";
import { srcClient } from "../console/cmd_state.ts";
import { netGetMessage } from "../net/driver.ts";
import {
  clc_delta,
  clc_disconnect,
  clc_icaro_ext,
  clc_move,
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
  msgReadByte,
  msgReadChar,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
  msgState,
} from "../net/msg_read.ts";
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
import { CLIENT_COMMAND_SIZE, prExtfuncs } from "../vm/progs_init.ts";
import { edFindFunctionIndex } from "../vm/edict.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prEdictNum, prEdictToProg } from "../vm/edict_mem.ts";
import {
  prGlobalFloat,
  prGlobalStruct,
  prSetGlobalFloat,
  prSetGlobalInt,
  qcvm,
} from "../vm/progs.ts";
import { prSetTempString } from "../vm/progs_strings.ts";
import type { Client } from "./state.ts";
import { svClientPrintf } from "./messages.ts";
import {
  CSDOWNLOAD_NONE,
  CSDOWNLOAD_REFUSE,
  sv,
  SV_COMMAND_FLOOD_BURST,
  SV_COMMAND_FLOOD_RATE,
  svUser,
} from "./state.ts";
import { netState } from "../net/globals.ts";
import { netIsLocalServerSocket } from "../net/transports.ts";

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
  client.rate.packetTokens = svBucketRefill(
    client.rate.packetTokens,
    client.rate.packetTime,
    now,
    ICARO_PACKET_RATE,
    ICARO_PACKET_BURST,
  );
  client.rate.packetTime = now;
  if (client.rate.packetTokens < 1) return false;
  client.rate.packetTokens--;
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
 * Not in C: ICARO_EXT_CSDOWNLOAD's request, as client_messages.ts reads it. The
 * program goes only to the client that names the identity the server spawned
 * with, and only once at a time; anything else is refused.
 */
export function svRequestCsprogs(
  client: Client,
  hash: number,
  size: number,
): void {
  if (client.csqc.downloadPos !== CSDOWNLOAD_NONE) return;
  client.csqc.downloadPos =
    sv.csprogsData !== null && size === sv.csprogsSize &&
      (hash >>> 0) === (sv.csprogsHash >>> 0) ?
      0 :
      CSDOWNLOAD_REFUSE;
  if (client.csqc.downloadPos === CSDOWNLOAD_REFUSE) {
    joinLog(
      "Download refused",
      client.netconnection !== null ? client.netconnection.address : "",
      "the client program asked for isn't this server's",
    );
  }
}

/**
 * Whether a command from `client` will be run, spending one of its tokens if
 * so. Not in C. None runs once its own reliable buffer has overflowed: it is
 * about to be dropped. The local player is not limited, nor are the signon's
 * three commands, so that a config's burst can't keep a client from joining
 * (each is taken once, hostPreSpawnF and the rest). QuakeC's clientcommand
 * doesn't come through here. A command past the limit (SV_COMMAND_FLOOD_RATE)
 * is ignored without a word: a reply would fill the sender's own buffer.
 */
function svCommandAdmit(client: Client, s: string, now: number): boolean {
  if (client.message.overflowed) return false;
  if (netIsLocalServerSocket(client.netconnection)) return true;
  if (
    client.spawned === false &&
    (svCommandIs(s, "prespawn") || svCommandIs(s, "spawn") ||
      svCommandIs(s, "begin"))
  ) {
    return true;
  }
  client.rate.commandTokens = svBucketRefill(
    client.rate.commandTokens,
    client.rate.commandTime,
    now,
    SV_COMMAND_FLOOD_RATE,
    SV_COMMAND_FLOOD_BURST,
  );
  client.rate.commandTime = now;
  if (client.rate.commandTokens < 1) return false;
  client.rate.commandTokens--;
  return true;
}

/** Why svReadClientMessage last returned false: svDropClient's reason */
let svReadFailure = "";

/** Why svReadClientMessage last returned false, for svRunClients */
export function svReadFailureReason(): string {
  return svReadFailure;
}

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

        case clc_stringcmd: {
          // read either way, so that what follows it in the message is too
          const command = msgReadString();
          if (svCommandAdmit(client, command, netState.netTime)) {
            svExecuteUserCommand(client, command, false);
          }
          break;
        }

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

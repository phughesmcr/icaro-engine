// Origin: Icaro; WinQuake/net_main.c
// The driver layer: sockets' send and receive, init, shutdown and poll.

import { sysError, sysFloatTime } from "../platform/sys.ts";
import { comCheckParm } from "../console/args.ts";
import { conPrintf } from "../console/print.ts";
import { qAtoi } from "../util/tokenize.ts";
import { szAlloc } from "./sizebuf.ts";
import {
  NET_MAXMESSAGE,
  netMessage,
  netPort,
  type NetReceived,
  type NetSent,
  type SizeBufLike,
} from "./framing.ts";
import { netChannelSetStaleHandler } from "./channel.ts";
import { cmdAddCommand } from "../console/cmd.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { hostname, netCounts, netDrivers, NetSocket } from "./socket.ts";
import { netFreeQSocket } from "./socket_pool.ts";
import { netState } from "./globals.ts";
import {
  netDiagIncoming,
  netDiagSent,
  netDiagStale,
  showdrop,
  showpackets,
} from "./diagnostics.ts";
import {
  loopCanSendMessage,
  loopCanSendUnreliableMessage,
  loopCheckNewConnections,
  loopClose,
  loopConnect,
  loopGetMessage,
  loopInit,
  loopListen,
  loopSearchForHosts,
  loopSendMessage,
  loopSendUnreliableMessage,
  loopShutdown,
} from "./loopback.ts";
import { MAX_SERVER_CLIENTS } from "../sim/limits.ts";
import { comArgsState } from "../console/args_state.ts";
import { msgState } from "./msg_state.ts";
import { ICARO_REVISION } from "./protocol/protocol_defs.ts";
import {
  _browser,
  netConnectionDead,
  netLocalDriver,
  netSetRtcDriverLevel,
  netSetWsDriverLevel,
} from "./transports.ts";
import { netRtcLobbyURL } from "./rooms.ts";
import {
  maxPlayersF,
  netListenF,
  netPortF,
  netSlistF,
  netStatsF,
  setNetTime,
  slistPoll,
  slistPollTime,
  slistSend,
  slistSendTime,
} from "./commands.ts";
import {
  net_fakejitter,
  net_fakelag,
  net_fakeloss,
  net_fakeseed,
  netFaked,
  netFakeFlush,
  netFakeForget,
  netFakeGetMessage,
  netFakeOut,
  netFakeSend,
  netFakeSock,
} from "./fake_link.ts";

// QW/server/sv_main.c timeout (65 s); WinQuake's net_main.c has 300
const net_messagetimeout = new Cvar("net_messagetimeout", "65");

// hostname is net.ts's (net.h extern's it), with netMessage

/** @see WinQuake/net_main.c NET_CheckNewConnections */
export function netCheckNewConnections(): NetSocket | null {
  setNetTime();

  // svCheckForNewClients calls sysError when it gets a connection with no
  // free client slot. Leave connections queued in their driver until a slot
  // frees up (the driver times out ones that wait too long).
  if (netHasFreeClientSlot() === false) {
    return null;
  }

  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (netDrivers[i].initialized === false) {
      continue;
    }
    if (i !== 0 && netState.listening === false) {
      continue;
    }
    const ret = netDrivers[i].checkNewConnections();
    if (ret != null) {
      netFakeForget(ret); // a pooled qsocket that was once a client's
      return ret;
    }
  }

  return null;
}

function netHasFreeClientSlot(): boolean {
  const svs = netPort.svs;
  if (svs === null || svs.clients.length === 0) {
    return true;
  }

  const max = Math.min(svs.maxclients, svs.clients.length);
  for (let i = 0; i < max; i++) {
    if (svs.clients[i] != null && !svs.clients[i].active) {
      return true;
    }
  }

  return false;
}

/**
 * Web addition: a kicked player stays out until the server shuts down, where
 * their driver can know them again (WebRTC).
 */
export function netRefuse(sock: NetSocket | null): void {
  if (sock === null || sock.disconnected) return;
  netDrivers[sock.driver].refuse?.(sock);
}

/** Web addition: the server shut down, and its room with it. */
export function netForgetRefused(): void {
  for (let d = 0; d < netState.netNumDrivers; d++) {
    netDrivers[d].forgetRefused?.();
  }
}

/** @see WinQuake/net_main.c NET_Close */
export function netClose(sock: NetSocket | null): void {
  if (sock === null) {
    return;
  }

  if (sock.disconnected) {
    return;
  }

  setNetTime();

  // delayed sends, the clc_disconnect among them, go before the close
  if (netFakeSock === sock) netFakeFlush(true);
  netFakeForget(sock);

  // call the driver_Close function
  netDrivers[sock.driver].close(sock);

  netFreeQSocket(sock);
}

/**
 * If there is a complete message, return it in netMessage
 *
 * returns 0 if no data is waiting
 * returns 1 if a message was received
 * returns 2 if an unreliable message was received
 * returns -1 if connection is invalid
 * @see WinQuake/net_main.c NET_GetMessage
 */
export function netGetMessage(sock: NetSocket | null): NetReceived {
  if (sock === null) {
    return -1;
  }

  if (sock.disconnected) {
    conPrintf("NET_GetMessage: disconnected socket\n");
    return -1;
  }

  setNetTime();

  const faked = netFaked(sock);
  const ret = faked ?
    netFakeGetMessage(sock) :
    netDrivers[sock.driver].qGetMessage(sock);

  // Web-only: remember that the connection died, so clDisconnect can tell
  // a lost connection (reconnect) from a deliberate disconnect.
  if (ret === -1) {
    sock.lost = true;
  }

  // see if this connection has timed out
  if (ret === 0 && sock.driver) {
    if (netState.netTime - sock.lastMessageTime > net_messagetimeout.value) {
      sock.lost = true;
      sock.lostReason = "timed out, nothing came for net_messagetimeout";
      netClose(sock);
      return -1;
    }
  }

  if (ret > 0) {
    if (sock.driver) {
      sock.lastMessageTime = netState.netTime;
      // a faked socket's were counted as the driver handed them over
      if (faked === false) {
        netDiagIncoming(sock, ret, netMessage.cursize);
      }
      if (ret === 1) {
        netCounts.messagesReceived++;
      } else if (ret === 2) {
        netCounts.unreliableMessagesReceived++;
      }
    }
  }

  return ret;
}

/**
 * Try to send a complete length+message unit over the reliable stream.
 * returns 0 if the message cannot be delivered reliably, but the connection
 * 		is still considered valid
 * returns 1 if the message was sent properly
 * returns -1 if the connection died
 * @see WinQuake/net_main.c NET_SendMessage
 */
export function netSendMessage(
  sock: NetSocket | null,
  data: SizeBufLike,
): NetSent {
  if (sock === null) {
    return -1;
  }

  if (sock.disconnected) {
    conPrintf("NET_SendMessage: disconnected socket\n");
    return -1;
  }

  setNetTime();
  const r = netFaked(sock) ?
    netFakeSend(sock, data, true) :
    netDrivers[sock.driver].qSendMessage(sock, data);
  if (r === -1 && netConnectionDead(sock) === true) {
    sock.lost = true; // web-only, see netGetMessage
  }
  if (r === 1 && sock.driver) netCounts.messagesSent++;
  if (r === 1) netDiagSent(sock, true, data.cursize);

  return r;
}

/** @see WinQuake/net_main.c NET_SendUnreliableMessage */
export function netSendUnreliableMessage(
  sock: NetSocket | null,
  data: SizeBufLike,
): NetSent {
  if (sock === null) {
    return -1;
  }

  if (sock.disconnected) {
    conPrintf("NET_SendMessage: disconnected socket\n");
    return -1;
  }

  setNetTime();
  const r = netFaked(sock) ?
    netFakeSend(sock, data, false) :
    netDrivers[sock.driver].sendUnreliableMessage(sock, data);
  if (r === -1 && netConnectionDead(sock) === true) {
    sock.lost = true; // web-only, see netGetMessage
  }
  if (r === 1 && sock.driver) netCounts.unreliableMessagesSent++;
  if (r === 1) netDiagSent(sock, false, data.cursize);

  return r;
}

/**
 * Returns true or false if the given qsocket can currently accept a
 * message to be transmitted.
 * @see WinQuake/net_main.c NET_CanSendMessage
 */
export function netCanSendMessage(sock: NetSocket | null): boolean {
  if (sock === null) {
    return false;
  }

  if (sock.disconnected) {
    return false;
  }

  setNetTime();

  let r = netDrivers[sock.driver].canSendMessage(sock);
  if (netFaked(sock)) {
    netFakeFlush(false);
    r = r && netFakeOut!.fit(NET_MAXMESSAGE) !== -1;
  }

  return r;
}

/**
 * Returns true or false if the given qsocket can currently accept an
 * unreliable message to be transmitted.
 */
export function netCanSendUnreliableMessage(
  sock: NetSocket | null,
): boolean {
  if (sock === null) {
    return false;
  }

  if (sock.disconnected) {
    return false;
  }

  setNetTime();

  const r = netDrivers[sock.driver].canSendUnreliableMessage(sock);

  return r;
}

/**
 * This is a reliable *blocking* send to all attached clients.
 * @see WinQuake/net_main.c NET_SendToAll
 */
export function netSendToAll(data: SizeBufLike, blocktime: number): number {
  const start = sysFloatTime();
  let count = 0;
  // The C leaves these uninitialized, so a slot with no netconnection,
  // which the first loop skips, holds whatever was on the stack. Starting
  // at false made the second loop wait on empty slots until blocktime ran
  // out (5 s in hostShutdownServer) whenever a remote client was
  // connected. True means "nothing to send", which is what an empty slot
  // needs.
  const state1 = new Array(MAX_SERVER_CLIENTS).fill(true);
  const state2 = new Array(MAX_SERVER_CLIENTS).fill(true);
  const svs = netPort.svs;
  // clients is empty until the server allocates its client slots
  if (svs === null || svs.clients.length === 0) return 0;
  const clients = svs.clients;

  for (let i = 0; i < svs.maxclients; i++) {
    const client = clients[i];
    if (client.netconnection === null) {
      continue;
    }
    if (client.active) {
      if (client.netconnection.driver === 0) {
        netSendMessage(client.netconnection, data);
        state1[i] = true;
        state2[i] = true;
        continue;
      }

      count++;
      state1[i] = false;
      state2[i] = false;
    } else {
      state1[i] = true;
      state2[i] = true;
    }
  }

  // For browser/loopback, the while loop is essentially instant
  while (count) {
    count = 0;
    for (let i = 0; i < svs.maxclients; i++) {
      const client = clients[i];

      if (!state1[i]) {
        if (netCanSendMessage(client.netconnection)) {
          state1[i] = true;
          netSendMessage(client.netconnection, data);
        } else {
          netGetMessage(client.netconnection);
        }

        count++;
        continue;
      }

      if (!state2[i]) {
        if (netCanSendMessage(client.netconnection)) {
          state2[i] = true;
        } else {
          netGetMessage(client.netconnection);
        }

        count++;
        continue;
      }
    }

    if ((sysFloatTime() - start) > blocktime) {
      break;
    }
  }

  return count;
}

/** @see WinQuake/net_main.c NET_Init */
export function netInit(): void {
  let i = comCheckParm("-port");
  if (i === 0) {
    i = comCheckParm("-udpport");
  }
  if (i === 0) {
    i = comCheckParm("-ipxport");
  }

  if (i !== 0) {
    if (i < comArgsState.comArgc - 1) {
      netState.defaultNetHostPort = qAtoi(comArgsState.comArgv[i + 1]);
    } else {
      sysError("NET_Init: you must specify a number after -port");
    }
  }

  netState.netHostPort = netState.defaultNetHostPort;

  if (comCheckParm("-listen")) {
    netState.listening = true;
  }

  // Web-only: a page has no client slots of its own, but takes a socket for
  // each joiner it relays to its Worker, which refuses those over its limit
  netState.netNumSockets = netPort.svs !== null ?
    netPort.svs.maxclientslimit :
    MAX_SERVER_CLIENTS;
  // non-dedicated, add one more for client
  netState.netNumSockets++;

  setNetTime();

  // allocate space for network message buffer
  szAlloc(netMessage, NET_MAXMESSAGE);

  // Share the canonical netMessage with msg_read.ts (msgRead* functions)
  msgState.netMessage = netMessage;

  cvarRegisterVariable(net_messagetimeout);
  cvarRegisterVariable(hostname);
  cvarRegisterVariable(net_fakelag);
  cvarRegisterVariable(net_fakejitter);
  cvarRegisterVariable(net_fakeloss);
  cvarRegisterVariable(net_fakeseed);
  cvarRegisterVariable(showpackets);
  cvarRegisterVariable(showdrop);
  netChannelSetStaleHandler((sock, sequence, reliable, size) =>
    netDiagStale(sock as NetSocket, sequence, reliable, size)
  );

  cmdAddCommand("slist", netSlistF);
  cmdAddCommand("listen", netListenF);
  cmdAddCommand("maxplayers", maxPlayersF);
  cmdAddCommand("port", netPortF);
  cmdAddCommand("net_stats", netStatsF);

  // Set up the loopback driver (driver 0) for single-player
  netSetWsDriverLevel(-1);
  netSetRtcDriverLevel(-1);
  netState.netNumDrivers = 1;
  netDrivers[0] = netLocalDriver !== null ? netLocalDriver : {
    name: "Loopback",
    initialized: false,
    init: loopInit,
    listen: loopListen,
    searchForHosts: loopSearchForHosts,
    connect: loopConnect,
    checkNewConnections: loopCheckNewConnections,
    qGetMessage: loopGetMessage,
    qSendMessage: loopSendMessage,
    sendUnreliableMessage: loopSendUnreliableMessage,
    canSendMessage: loopCanSendMessage,
    canSendUnreliableMessage: loopCanSendUnreliableMessage,
    close: loopClose,
    shutdown: loopShutdown,
  };

  // Browser remote transports (registered by apps/web/src/compose.ts via net_browser.ts)
  if (_browser.ws !== null && _browser.ws.available() === true) {
    const d = netState.netNumDrivers;
    netState.netNumDrivers = d + 1;
    netDrivers[d] = _browser.ws.driver;
    netSetWsDriverLevel(d);
  }

  if (_browser.rtc !== null && _browser.rtc.available() === true) {
    const d = netState.netNumDrivers;
    netState.netNumDrivers = d + 1;
    netDrivers[d] = _browser.rtc.driver;
    netSetRtcDriverLevel(d);
    _browser.rtc.initLobby(
      netRtcLobbyURL,
      () => netState.listening,
      ICARO_REVISION,
    );
  }

  // initialize all the drivers
  const numdrivers = netState.netNumDrivers;
  for (let d = 0; d < numdrivers; d++) {
    const driver = netDrivers[d];
    if (driver.init(d) === false) {
      continue;
    }
    driver.initialized = true;
    if (netState.listening) {
      driver.listen(true);
    }
  }

  conPrintf("NET_Init complete\n");
}

/** @see WinQuake/net_main.c NET_Shutdown */
export function netShutdown(): void {
  setNetTime();

  // newest first, as C's list is
  for (const sock of [...netState.netActiveSockets].reverse()) {
    netClose(sock);
  }

  // shutdown the drivers
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (netDrivers[i].initialized === true) {
      netDrivers[i].shutdown();
      netDrivers[i].initialized = false;
    }
  }
}

/** @see WinQuake/net_main.c NET_Poll */
export function netPoll(): void {
  setNetTime();

  netFakeFlush(false);

  if (slistSendTime <= netState.netTime) slistSend();
  if (slistPollTime <= netState.netTime) slistPoll();
}

// Origin: Icaro; WinQuake/net_main.c; WinQuake/net_dgrm.c
// network main module

import {
  SYS_DEFAULT_LOBBY,
  sysCommandArgIsSafe,
  sysConnectURL,
  sysError,
  sysFloatTime,
  sysParseLobbyURL,
} from "../../platform/sys.ts";
import {
  comCheckParm,
  conDPrintf,
  conPrintf,
  qAtoi,
  szAlloc,
} from "../common/common.ts";
import {
  NET_MAXMESSAGE,
  netMessage,
  netRegisterPort,
} from "../../platform/net/net_framing.ts";
import {
  netChannelIsNewerSequence,
  netChannelSetStaleHandler,
} from "../../platform/net/net_channel.ts";
import {
  cbufAddText,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
} from "../console/cmd.ts";
import { cvarRegisterVariable, cvarSet } from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  hostcache,
  hostname,
  netCounts,
  type NetDriver,
  netDrivers,
  NetSocket,
} from "./net.ts";
import type {
  NetReceived,
  NetSent,
  SizeBufLike,
} from "../../platform/net/net_framing.ts";
import { netFreeQSocket, netNewQSocket } from "./net_qsocket.ts";
import { netState } from "./net_state.ts";
import {
  netDiagIncoming,
  netDiagSent,
  netDiagStale,
  showdrop,
  showpackets,
} from "./net_diag.ts";
import { serverContext } from "../host/server_context.ts";
import {
  localServer,
  localServerForward,
  localServerLink,
} from "../host/local_server.ts";

import {
  loopCanSendMessage,
  loopCanSendUnreliableMessage,
  loopCheckNewConnections,
  loopClose,
  loopConnect,
  loopGetMessage,
  loopInit,
  loopIsClientSocket,
  loopIsServerSocket,
  loopListen,
  loopSearchForHosts,
  loopSendMessage,
  loopSendUnreliableMessage,
  loopShutdown,
} from "./net_loop.ts";

import { MAX_SERVER_CLIENTS } from "../common/engine_defs.ts";
import { comArgsState } from "../common/com_args_state.ts";
import { msgState } from "../common/msg_state.ts";

// Module-level state

// net_main.c's static `listening` is netState.listening (net_state.ts).

// Browser remote transports and lobby helpers registered by the browser entry
// (src/app/net_browser.ts). Dedicated servers and headless runs leave this
// empty
// and register only their own drivers (or use loopback alone).
/** A lobby's room record (its id, and the port of a room on a server) */
export interface NetRoom {
  id: string | number;
  port?: number | string | null;
}

/** Settings for a new room; netCreateRoom adds the Turnstile token */
export type NetRoomConfig = Record<string, unknown>;

/** WebTransport's remote driver and lobby calls (net_webtransport.ts) */
export interface NetWtTransport {
  available: () => boolean;
  driver: NetDriver;
  queryRooms: (serverUrl: string) => Promise<unknown>;
  createRoom: (
    serverUrl: string,
    config: NetRoomConfig,
  ) => Promise<unknown>;
}

/** WebSocket's remote driver and lobby calls (net_websocket.ts) */
export interface NetWsTransport extends NetWtTransport {
  isWebSocketURL?: (url: string) => boolean;
  toWebSocketURL: (url: string) => string;
  defaultServer: () => string;
  pageIsLocal: () => boolean;
  serverBase: (serverUrl: string) => string;
  lobbyURL: (serverUrl: string) => string | null;
  roomURL: (serverUrl: string, roomId: string) => string;
}

/** WebRTC's driver and browser-hosted rooms (net_webrtc.ts, net_rtclobby.ts) */
export interface NetRtcTransport {
  available: () => boolean;
  driver: NetDriver;
  isRoomAddress: (host: string | null) => boolean;
  abortConnect?: () => void;
  initLobby: (
    lobbyUrl: () => string | null,
    listening: () => boolean,
  ) => void;
  canHost: () => boolean;
  hostRoom: (
    config: NetRoomConfig,
    spawnCount: number,
    exitRules: boolean,
  ) => Promise<unknown>;
  roomCodePattern: RegExp;
}

/** What the browser entry registers (net_browser.ts) */
export interface NetBrowserTransports {
  wt: NetWtTransport | null;
  ws: NetWsTransport | null;
  rtc: NetRtcTransport | null;
  /** urlCfgLobbyServer: the checked lobby address, or null */
  lobbyServerCheck: ((server: string) => string | null) | null;
  getTurnstileToken:
    | ((sitekey: string, action: string) => Promise<string>)
    | null;
}

/**
 * Web-only: a driver that takes loopback's place as netDrivers[0] when the
 * tab's server runs in a Worker (docs/design/server-worker.md): one end of
 * the MessagePort connection (src/platform/net/net_msgport.ts).
 */
export interface NetLocalDriver extends NetDriver {
  /** "client" on the page, "server" in the Worker */
  readonly side: "client" | "server";
  /** whether sock is this driver's current connection */
  isConnection(sock: NetSocket | null): boolean;
}

let netLocalDriver: NetLocalDriver | null = null;

/**
 * Web-only: puts driver in loopback's place, or loopback back with null.
 * netInit reads it, so call it first.
 */
export function netSetLocalDriver(driver: NetLocalDriver | null): void {
  netLocalDriver = driver;
}

/**
 * Whether sock is the client's end of the connection to this tab's server:
 * loopback's, or the local driver's on the page (net_loop.c's
 * loopClient).
 */
export function netIsLocalClientSocket(sock: NetSocket | null): boolean {
  if (netLocalDriver !== null) {
    return netLocalDriver.side === "client" &&
      netLocalDriver.isConnection(sock);
  }
  return loopIsClientSocket(sock);
}

/**
 * Whether sock is the server's end of the connection to this tab's player:
 * loopback's, or the local driver's in the Worker (net_loop.c's
 * loopServer).
 */
export function netIsLocalServerSocket(sock: NetSocket | null): boolean {
  if (netLocalDriver !== null) {
    return netLocalDriver.side === "server" &&
      netLocalDriver.isConnection(sock);
  }
  return loopIsServerSocket(sock);
}

let _browser: NetBrowserTransports = {
  wt: null,
  ws: null,
  rtc: null,
  lobbyServerCheck: null,
  getTurnstileToken: null,
};

/**
 * Registers browser remote transports (WebTransport, WebSocket, WebRTC) and
 * lobby/Turnstile hooks. Call before netInit() in browser entries.
 */
export function netSetBrowserTransports(
  config: Partial<NetBrowserTransports> | null | undefined,
): void {
  _browser = {
    wt: config?.wt ?? null,
    ws: config?.ws ?? null,
    rtc: config?.rtc ?? null,
    lobbyServerCheck: config?.lobbyServerCheck ?? null,
    getTurnstileToken: config?.getTurnstileToken ?? null,
  };
}

// Driver levels of the browser's remote transports, -1 when not registered
// (see netInit). The game server replaces these slots with its own drivers.
let netWtDriverLevel = -1;
let netWsDriverLevel = -1;
let netRtcDriverLevel = -1;

// Web-only (no C counterpart). Set while the client re-runs a connect behind
// the player's back (cl_reconnect.ts): the drivers then skip the menu pages
// they show on failure, because the caller retries or reports for itself.
let netConnectIsQuiet = false;
export function netSetQuietConnect(quiet: boolean): void {
  netConnectIsQuiet = quiet;
}
export function netQuietConnect(): boolean {
  return netConnectIsQuiet;
}

// Web-only. clDisconnect gives up on any connect in flight. A WebRTC connect
// is aborted here. WebTransport and WebSocket connects run on to their own
// deadline, and clEstablishConnection closes a socket that still arrives.
let netConnectGeneration = 0;
export function netAbortConnect(): void {
  netConnectGeneration++;
  if (_browser.rtc !== null && _browser.rtc.abortConnect !== undefined) {
    _browser.rtc.abortConnect();
  }
}

// Web-only. The WebTransport driver sets this when it couldn't open its
// transport at all (UDP blocked, no QUIC route) and left the failure for
// netConnect to retry over WebSocket; netConnect clears it.
let netWtUnreachable = false;
export function netSetTransportUnreachable(value: boolean): void {
  netWtUnreachable = value;
}

let slistStartTime = 0;
let slistLastShown = 0;
// When netPoll next runs slistSend and slistPoll (C: PollProcedures, which
// its UDP, IPX and modem code schedules too)
let slistSendTime = Infinity;
let slistPollTime = Infinity;

// QW/server/sv_main.c timeout (65 s); WinQuake's net_main.c has 300
const net_messagetimeout = new Cvar("net_messagetimeout", "65");
// hostname is net.ts's (net.h extern's it), with netMessage

// Fake network conditions (Icaro; no reference in id, QuakeSpasm or Ironwail).
// They act only on the connection this client made with netConnect to another
// machine: never on loopback, never on a server's sockets, so a player hosting
// a room doesn't affect the guests. Not saved. They carry neither URL_SAFE nor
// SERVER_OK (platform/trust.ts), so no link or remote server can set them.

/** Delay in ms added to each message, each way (round trip: twice this) */
const net_fakelag = new Cvar("net_fakelag", "0");
/** A further 0 to this many ms, random per message; order is kept */
const net_fakejitter = new Cvar("net_fakejitter", "0");
/** Percent of unreliable messages lost, each way; reliables are never lost */
const net_fakeloss = new Cvar("net_fakeloss", "0");
/** Seed of the jitter and loss sequences, restarted on each connection */
const net_fakeseed = new Cvar("net_fakeseed", "1");

/** Cap on net_fakelag and net_fakejitter, in ms */
const NET_FAKE_MAX_MS = 2000;
const NET_FAKE_SLOTS = 1024;
const NET_FAKE_BYTES = 1 << 20;

/**
 * One direction's delayed messages: a FIFO of slots over a ring of bytes,
 * allocated once, so queueing a message allocates nothing.
 */
class NetFakeQueue {
  readonly data = new Uint8Array(NET_FAKE_BYTES);
  readonly offset = new Int32Array(NET_FAKE_SLOTS);
  readonly length = new Int32Array(NET_FAKE_SLOTS);
  readonly reliable = new Uint8Array(NET_FAKE_SLOTS);
  readonly release = new Float64Array(NET_FAKE_SLOTS);
  /** Incoming: the socket's ackSequence as the driver read it */
  readonly ack = new Int32Array(NET_FAKE_SLOTS);
  head = 0;
  count = 0;
  lastRelease = 0;
  lossState = 0;
  jitterState = 0;

  reset(lossSeed: number, jitterSeed: number): void {
    this.head = 0;
    this.count = 0;
    this.lastRelease = 0;
    this.lossState = lossSeed >>> 0;
    this.jitterState = jitterSeed >>> 0;
  }

  /** Where a message of len bytes would go, or -1 if there is no room */
  fit(len: number): number {
    // an empty message still takes a byte, so that no two share an offset
    const size = Math.max(len, 1);
    if (this.count === 0) return size <= NET_FAKE_BYTES ? 0 : -1;
    if (this.count === NET_FAKE_SLOTS) return -1;

    const first = this.offset[this.head];
    const last = (this.head + this.count - 1) % NET_FAKE_SLOTS;
    const end = this.offset[last] + Math.max(this.length[last], 1);
    if (this.offset[last] < first) { // wrapped
      return end + size <= first ? end : -1;
    }
    if (end + size <= NET_FAKE_BYTES) return end;
    return size <= first ? 0 : -1;
  }

  /** Copies a message in and returns its slot; the caller has checked fit() */
  push(
    src: Uint8Array,
    len: number,
    reliable: number,
    release: number,
  ): number {
    const at = this.fit(len);
    const slot = (this.head + this.count) % NET_FAKE_SLOTS;
    for (let i = 0; i < len; i++) this.data[at + i] = src[i];
    this.offset[slot] = at;
    this.length[slot] = len;
    this.reliable[slot] = reliable;
    // jitter never reorders: no transport here delivers out of order
    this.lastRelease = Math.max(release, this.lastRelease);
    this.release[slot] = this.lastRelease;
    this.count++;
    return slot;
  }

  due(time: number): boolean {
    return this.count > 0 && this.release[this.head] <= time;
  }

  /** Copies the oldest message into buf, removes it and returns its slot */
  shift(buf: SizeBufLike): number {
    const slot = this.head;
    const at = this.offset[slot];
    const len = this.length[slot];
    for (let i = 0; i < len; i++) buf.data[i] = this.data[at + i];
    buf.cursize = len;
    this.head = (slot + 1) % NET_FAKE_SLOTS;
    this.count--;
    return slot;
  }
}

/** The sockets netConnect made to another machine */
const netFakeClients = new WeakSet<NetSocket>();

// The queues are made the first time the fake cvars are used
let netFakeIn: NetFakeQueue | null = null;
let netFakeOut: NetFakeQueue | null = null;
let netFakeScratch: SizeBufLike | null = null;
/** The socket whose messages the queues hold */
let netFakeSock: NetSocket | null = null;
let netFakeSeeded = 0;
/** The driver failed to send a queued message */
let netFakeSendFailed = false;

function netFakeReset(): void {
  netFakeSock = null;
  netFakeSendFailed = false;
}

function netFakeAdopt(sock: NetSocket | null): void {
  if (sock === null || sock.driver === 0) return;
  netFakeClients.add(sock);
}

function netFakeForget(sock: NetSocket): void {
  if (netFakeSock === sock) netFakeReset();
  netFakeClients.delete(sock);
}

/**
 * Whether sock's messages go through the delay queues: it is this client's
 * remote connection, and a fake cvar is set or messages are still queued.
 */
function netFaked(sock: NetSocket): boolean {
  if (sock.driver === 0 || netFakeClients.has(sock) === false) return false;

  const active = net_fakelag.value > 0 || net_fakejitter.value > 0 ||
    net_fakeloss.value > 0;
  const queued = netFakeSock === sock &&
    (netFakeIn!.count > 0 || netFakeOut!.count > 0 ||
      netFakeSendFailed === true);
  if (active === false && queued === false) return false;

  const seed = net_fakeseed.value | 0;
  if (netFakeSock !== sock || netFakeSeeded !== seed) {
    if (netFakeIn === null || netFakeOut === null) {
      netFakeIn = new NetFakeQueue();
      netFakeOut = new NetFakeQueue();
      netFakeScratch = {
        allowoverflow: false,
        overflowed: false,
        data: new Uint8Array(NET_MAXMESSAGE),
        maxsize: NET_MAXMESSAGE,
        cursize: 0,
      };
    }
    if (netFakeSock !== sock) {
      netFakeReset();
      netFakeSock = sock;
      netFakeIn.reset(0, 0);
      netFakeOut.reset(0, 0);
    }
    // four streams, so one setting or direction doesn't shift another's
    netFakeSeeded = seed;
    netFakeIn.lossState = (seed ^ 0x1f123bb5) >>> 0;
    netFakeIn.jitterState = (seed ^ 0x5a827999) >>> 0;
    netFakeOut.lossState = (seed ^ 0x6ed9eba1) >>> 0;
    netFakeOut.jitterState = (seed ^ 0x8f1bbcdc) >>> 0;
  }
  return true;
}

/** mulberry32: the value in [0, 1) for a stream's state */
function netFakeRandom(state: number): number {
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Whether net_fakeloss takes the next unreliable message of a direction */
function netFakeLost(q: NetFakeQueue): boolean {
  q.lossState = (q.lossState + 0x6d2b79f5) >>> 0;
  return netFakeRandom(q.lossState) * 100 < net_fakeloss.value;
}

/**
 * Whether net_fakeloss takes the message the driver has just handed over. One
 * that survives is counted now, while the socket holds its sequence.
 */
function netFakeArrival(
  sock: NetSocket,
  q: NetFakeQueue,
  r: number,
): boolean {
  if (r === 2 && netFakeLost(q)) return true;
  netDiagIncoming(sock, r, netMessage.cursize);
  return false;
}

/** When a direction's next message is due */
function netFakeRelease(q: NetFakeQueue): number {
  q.jitterState = (q.jitterState + 0x6d2b79f5) >>> 0;
  const lag = Math.min(Math.max(net_fakelag.value, 0), NET_FAKE_MAX_MS);
  const jitter = Math.min(Math.max(net_fakejitter.value, 0), NET_FAKE_MAX_MS);
  return netState.netTime +
    (lag + jitter * netFakeRandom(q.jitterState)) / 1000;
}

/**
 * Hands the driver the queued sends that are due (all of them if all).
 * True once the driver has failed one on a dead connection.
 */
function netFakeFlush(all: boolean): boolean {
  const sock = netFakeSock;
  const q = netFakeOut;
  const buf = netFakeScratch;
  if (sock === null || q === null || buf === null) return false;
  if (sock.disconnected === true) {
    netFakeReset();
    return false;
  }

  const driver = netDrivers[sock.driver];
  while (q.count > 0 && (all === true || q.due(netState.netTime))) {
    const slot = q.shift(buf);
    const r = q.reliable[slot] === 1 ?
      driver.qSendMessage(sock, buf) :
      driver.sendUnreliableMessage(sock, buf);
    netDiagSent(sock, q.reliable[slot] === 1, buf.cursize);
    if (r === -1 && netConnectionDead(sock) === true) {
      sock.lost = true; // web-only, see netGetMessage
      netFakeSendFailed = true;
    }
  }
  return netFakeSendFailed;
}

/** netSend(Unreliable)Message through the delay queue */
function netFakeSend(
  sock: NetSocket,
  data: SizeBufLike,
  reliable: boolean,
): NetSent {
  const q = netFakeOut!;
  if (netFakeFlush(false)) return -1;

  if (reliable === false && netFakeLost(q)) {
    netCounts.fakeDroppedSent++;
    return 1; // as far as the sender knows
  }

  const len = data.cursize;
  if (len > NET_MAXMESSAGE || q.fit(len) === -1) {
    if (reliable === false) {
      netCounts.fakeDroppedSent++;
      return 1;
    }
    // never lose or reorder a reliable: send what waits, then this
    netFakeFlush(true);
    return netDrivers[sock.driver].qSendMessage(sock, data);
  }

  q.push(
    data.data,
    len,
    reliable === true ? 1 : 0,
    netFakeRelease(q),
  );
  return netFakeFlush(false) ? -1 : 1;
}

/** The driver's qGetMessage through the delay queue */
function netFakeGetMessage(sock: NetSocket): NetReceived {
  const q = netFakeIn!;
  netFakeFlush(false);

  const driver = netDrivers[sock.driver];
  // The driver reads the peer's ack off each packet as it takes it. Hold that
  // back with the message, or showpackets prints an ack before the packet it
  // came with.
  const ackSequence = sock.ackSequence;
  let closed = false;
  // with no room, the driver keeps what it has, under its own limits
  while (q.fit(netMessage.maxsize) !== -1) {
    const r = driver.qGetMessage(sock);
    if (r !== 1 && r !== 2) {
      closed = r === -1;
      break;
    }
    if (netFakeArrival(sock, q, r)) {
      netCounts.fakeDroppedReceived++;
      continue;
    }
    const slot = q.push(
      netMessage.data,
      netMessage.cursize,
      r === 1 ? 1 : 0,
      netFakeRelease(q),
    );
    q.ack[slot] = sock.ackSequence;
  }
  sock.ackSequence = ackSequence;

  if (q.due(netState.netTime)) {
    const slot = q.shift(netMessage);
    if (netChannelIsNewerSequence(q.ack[slot], sock.ackSequence)) {
      sock.ackSequence = q.ack[slot];
    }
    return q.reliable[slot] === 1 ? 1 : 2;
  }

  // a closed connection is reported after what it sent has arrived
  return closed === true && q.count === 0 ? -1 : 0;
}

/** @see WinQuake/net_main.c SetNetTime */
export function setNetTime(): number {
  netState.netTime = sysFloatTime();
  return netState.netTime;
}

/** @see WinQuake/net_main.c NET_Listen_f */
function netListenF() {
  if (cmdArgc() !== 2) {
    conPrintf('"listen" is "' + (netState.listening ? 1 : 0) + '"\n');
    return;
  }

  netState.listening = qAtoi(cmdArgv(1)) ? true : false;

  // Web-only: a server in a Worker listens there too. Here, the page's
  // WebRTC driver answers a room's joiners and relays them to it.
  if (localServerLink() !== null) localServerForward();

  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (netDrivers[i].initialized === false) {
      continue;
    }
    netDrivers[i].listen(netState.listening);
  }
}

/** @see WinQuake/net_main.c MaxPlayers_f */
function maxPlayersF() {
  // Web-only: a server in a Worker takes it, and listens there by the rule
  // below. The page listens by it too, for its WebRTC driver to answer the
  // room's joiners; the Worker's server, which checks the number, decides.
  if (localServerLink() !== null) {
    localServerForward();
    if (cmdArgc() !== 2 || localServer().active === true) return;
    const n = qAtoi(cmdArgv(1));
    if (n <= 1 && netState.listening) cbufAddText("listen 0\n");
    if (n > 1 && !netState.listening) cbufAddText("listen 1\n");
    return;
  }

  const { sv, svs } = serverContext;
  if (sv === null || svs === null) return;
  if (cmdArgc() !== 2) {
    conPrintf('"maxplayers" is "' + svs.maxclients + '"\n');
    return;
  }

  if (sv.active) {
    conPrintf("maxplayers can not be changed while a server is running.\n");
    return;
  }

  let n = qAtoi(cmdArgv(1));
  if (n < 1) {
    n = 1;
  }
  if (n > svs.maxclientslimit) {
    n = svs.maxclientslimit;
    conPrintf('"maxplayers" set to "' + n + '"\n');
  }

  if ((n === 1) && netState.listening) {
    cbufAddText("listen 0\n");
  }

  if ((n > 1) && (!netState.listening)) {
    cbufAddText("listen 1\n");
  }

  svs.maxclients = n;
  if (n === 1) {
    cvarSet("deathmatch", "0");
  } else {
    cvarSet("deathmatch", "1");
  }
}

/** @see WinQuake/net_main.c NET_Port_f */
function netPortF() {
  if (cmdArgc() !== 2) {
    conPrintf('"port" is "' + netState.netHostPort + '"\n');
    return;
  }

  const n = qAtoi(cmdArgv(1));
  if (n < 1 || n > 65534) {
    conPrintf("Bad value, must be between 1 and 65534\n");
    return;
  }

  netState.defaultNetHostPort = n;
  netState.netHostPort = n;

  if (netState.listening) {
    // force a change to the new port
    cbufAddText("listen 0\n");
    cbufAddText("listen 1\n");
  }
}

/** @see WinQuake/net_main.c PrintSlistHeader */
function printSlistHeader() {
  conPrintf("Server          Map             Users\n");
  conPrintf("--------------- --------------- -----\n");
  slistLastShown = 0;
}

/** @see WinQuake/net_main.c PrintSlist */
function printSlist() {
  const count = netState.hostCacheCount;
  for (let n = slistLastShown; n < count; n++) {
    if (hostcache[n].maxusers) {
      conPrintf(
        "%-15.15s %-15.15s %2u/%2u\n",
        hostcache[n].name,
        hostcache[n].map,
        hostcache[n].users,
        hostcache[n].maxusers,
      );
    } else {
      conPrintf(
        "%-15.15s %-15.15s\n",
        hostcache[n].name,
        hostcache[n].map,
      );
    }
  }

  slistLastShown = netState.hostCacheCount;
}

/** @see WinQuake/net_main.c PrintSlistTrailer */
function printSlistTrailer() {
  if (netState.hostCacheCount) {
    conPrintf("== end list ==\n\n");
  } else {
    conPrintf("No Quake servers found.\n\n");
  }
}

/** @see WinQuake/net_main.c NET_Slist_f */
export function netSlistF(): void {
  if (netState.slistInProgress) {
    return;
  }

  if (!netState.slistSilent) {
    conPrintf("Looking for Quake servers...\n");
    printSlistHeader();
  }

  netState.slistInProgress = true;
  slistStartTime = sysFloatTime();

  slistSendTime = slistStartTime;
  slistPollTime = slistStartTime + 0.1;

  netState.hostCacheCount = 0;
}

/** @see WinQuake/net_main.c Slist_Send */
function slistSend() {
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (!netState.slistLocal && i === 0) {
      continue;
    }
    if (netDrivers[i].initialized === false) {
      continue;
    }
    netDrivers[i].searchForHosts(true);
  }

  const time = sysFloatTime();
  slistSendTime = time - slistStartTime < 0.5 ? time + 0.75 : Infinity;
}

/** @see WinQuake/net_main.c Slist_Poll */
function slistPoll() {
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (!netState.slistLocal && i === 0) {
      continue;
    }
    if (netDrivers[i].initialized === false) {
      continue;
    }
    netDrivers[i].searchForHosts(false);
  }

  if (!netState.slistSilent) {
    printSlist();
  }

  const time = sysFloatTime();
  if (time - slistStartTime < 1.5) {
    slistPollTime = time + 0.1;
    return;
  }
  slistPollTime = Infinity;

  if (!netState.slistSilent) {
    printSlistTrailer();
  }
  netState.slistInProgress = false;
  netState.slistSilent = false;
  netState.slistLocal = true;
}

/**
 * Web-only (no C counterpart). A send that fails is a lost connection only when
 * the driver has given up on it; a message too large fails without that.
 */
function netConnectionDead(sock: NetSocket): boolean {
  const conn = sock.driverdata;
  if (conn == null) return true;
  if (typeof conn !== "object") return false;
  return ("connected" in conn && conn.connected === false) ||
    ("error" in conn && conn.error !== undefined && conn.error !== null);
}

/**
 * Web-only (no C counterpart). True when a failed WebTransport connect may be
 * retried over WebSocket: the WebSocket driver is ready and the page didn't
 * force WebTransport with ?transport=wt.
 */
export function netWebSocketFallbackAvailable(): boolean {
  return _netDriverReady(netWsDriverLevel) &&
    _netPageParam("transport") !== "wt";
}

function _netIsWebSocketURL(url: string): boolean {
  if (_browser.ws !== null && _browser.ws.isWebSocketURL !== undefined) {
    return _browser.ws.isWebSocketURL(url);
  }
  return typeof url === "string" && /^wss?:\/\//i.test(url);
}

/**
 * Web-only (no C counterpart). WebTransport rides on QUIC (UDP), which some
 * networks block. When the WebTransport driver reports it couldn't open its
 * transport (not that the server refused the player), try the same address once
 * over wss:// before giving up. netUseWebSocket only chooses a transport up
 * front, so this is the only place a failed WebTransport falls back.
 */
function netWebSocketFallback(
  promise: Promise<NetSocket | null>,
  host: string,
): Promise<NetSocket | null> {
  const generation = netConnectGeneration;
  return promise.then((sock) => {
    if (sock || netWtUnreachable === false) {
      return sock;
    }

    netWtUnreachable = false;
    if (generation !== netConnectGeneration) return null; // given up
    conPrintf("WebTransport is unreachable, trying WebSocket...\n");
    const wsUrl = _browser.ws !== null ?
      _browser.ws.toWebSocketURL(host) :
      host;
    return netDrivers[netWsDriverLevel].connect(wsUrl);
  });
}

/** Marks the socket netConnect made, or will make, for the fake cvars */
function netFakeAdoptConnect(
  result: NetSocket | null | Promise<NetSocket | null>,
): NetSocket | null | Promise<NetSocket | null> {
  if (result instanceof Promise) {
    // registered before the caller's, so it runs first
    result.then(netFakeAdopt, () => {});
  } else {
    netFakeAdopt(result);
  }
  return result;
}

/**
 * Connects to a host. For local connections, this is synchronous.
 * For remote connections (WebTransport or WebSocket), this returns a Promise.
 * @see WinQuake/net_main.c NET_Connect
 */
export function netConnect(
  host: string | null,
): NetSocket | null | Promise<NetSocket | null> {
  return netFakeAdoptConnect(_netConnect(host));
}

function _netConnect(
  host: string | null,
): NetSocket | null | Promise<NetSocket | null> {
  setNetTime();

  if (host && host.length === 0) {
    host = null;
  }

  if (host) {
    if (host.toLowerCase() === "local") {
      // only use loopback driver
      if (netDrivers[0].initialized === false) {
        return null;
      }
      const ret = netDrivers[0].connect(host);
      return ret;
    }

    if (netState.hostCacheCount) {
      const count = netState.hostCacheCount;
      for (let n = 0; n < count; n++) {
        if (host.toLowerCase() === hostcache[n].name.toLowerCase()) {
          host = hostcache[n].cname;
          break;
        }
      }
    }
  }

  // rtc:<ROOMCODE> joins a browser-hosted room over WebRTC
  const isRtcRoom = _browser.rtc !== null ?
    _browser.rtc.isRoomAddress(host) === true :
    (typeof host === "string" && /^rtc:/i.test(host) && host.length > 4);
  if (isRtcRoom === true) {
    if (_netDriverReady(netRtcDriverLevel) === false) {
      conPrintf("NET_Connect: WebRTC not available for remote connection\n");
      return null;
    }

    return netDrivers[netRtcDriverLevel].connect(host);
  }

  // Check if this looks like a remote address (not 'local')
  // For remote connections, ONLY use a remote driver - never fallback to loopback
  if (host && host !== "local") {
    // ws:// and wss:// addresses use the WebSocket driver; any other
    // address uses the page's transport (netUseWebSocket)
    const useWebSocket = _netIsWebSocketURL(host) || netUseWebSocket();
    const level = useWebSocket ? netWsDriverLevel : netWtDriverLevel;
    if (
      level < 0 || level >= netState.netNumDrivers ||
      !netDrivers[level].initialized
    ) {
      conPrintf(
        "NET_Connect: %s not available for remote connection\n",
        useWebSocket ? "WebSocket" : "WebTransport",
      );
      return null;
    }

    // Remote Connect is async, return the promise
    // If it fails, the error will propagate - do NOT fallback to loopback
    netWtUnreachable = false;
    const ret = netDrivers[level].connect(
      useWebSocket && _browser.ws !== null ?
        _browser.ws.toWebSocketURL(host) :
        host,
    );
    if (ret && useWebSocket === false && ret instanceof Promise) {
      return netWebSocketFallback(ret, host);
    }
    if (ret) return ret;

    // The driver failed to start connection
    conPrintf("NET_Connect: failed to connect to %s\n", host);
    return null;
  }

  // Local connection - use loopback driver
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (netDrivers[i].initialized === false) {
      continue;
    }
    const ret = netDrivers[i].connect(host);
    if (ret) {
      return ret;
    }
  }

  return null;
}

// Remote transport choice (no C counterpart)
//
// The browser client reaches lobbies and rooms over WebTransport or, where
// WebTransport is missing or an HTTP-only proxy sits in front (Cloudflare
// Tunnel), over WebSocket. Page parameters:
//   ?transport=ws        use WebSocket
//   ?transport=wt        use WebTransport (if the browser has it)
//   ?server=<url>        the lobby; a ws:// or wss:// URL implies WebSocket,
//                        any other scheme WebTransport. One that isn't the
//                        page's default is asked about first
// Without either, a page on localhost uses WebTransport and the local lobby
// (SYS_DEFAULT_LOBBY), and a page on any other host uses WebSocket and the
// lobby at /mp on its own host (wsDefaultServer): WebTransport's default
// lobby, https://localhost:4433, can't work for a public page, and WebTransport
// doesn't reach a lobby behind Cloudflare (docs/archive/always-on-hosting.md).

function _netPageParam(name: string): string | null {
  const loc = globalThis.location;
  if (loc == null || typeof loc.search !== "string") return null;
  return new URLSearchParams(loc.search).get(name);
}

function _netDriverReady(level: number): boolean {
  return level >= 0 && level < netState.netNumDrivers &&
    netDrivers[level].initialized === true;
}

/**
 * The transport decision behind netUseWebSocket, from its inputs: whether
 * each driver is ready, the page's ?transport= and ?server= (null when
 * absent), and whether the page is local (wsPageIsLocal). An empty ?server=
 * counts as absent, as in netLobbyServer.
 */
export function netChooseWebSocket(
  wtReady: boolean,
  wsReady: boolean,
  transport: string | null,
  server: string | null,
  pageIsLocal: boolean,
): boolean {
  if (wtReady === false) return true;
  if (wsReady === false) return false;

  if (transport === "ws") return true;
  if (transport === "wt") return false;

  if (server !== null && server.length > 0) return _netIsWebSocketURL(server);

  return pageIsLocal === false;
}

/** True when remote connections should use the WebSocket driver. */
export function netUseWebSocket(): boolean {
  return netChooseWebSocket(
    _netDriverReady(netWtDriverLevel),
    _netDriverReady(netWsDriverLevel),
    _netPageParam("transport"),
    _netPageParam("server"),
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
}

/**
 * True when the browser has a remote transport at all: WebTransport or
 * WebSocket for lobby rooms, or WebRTC for rooms hosted in browsers.
 */
export function netMultiplayerAvailable(): boolean {
  return _netDriverReady(netWtDriverLevel) ||
    _netDriverReady(netWsDriverLevel) ||
    _netDriverReady(netRtcDriverLevel);
}

// The ?server= lobby the player said yes to (netAcceptLobby), for this page
// load only: it is never stored
let netAcceptedLobby: string | null = null;

// The lobby for a page with no ?server=, over WebSocket or WebTransport
function _netDefaultLobby(useWebSocket: boolean): string | null {
  if (useWebSocket) {
    if (_browser.ws === null) return null;
    return sysParseLobbyURL(_browser.ws.defaultServer());
  }
  return SYS_DEFAULT_LOBBY;
}

function _netCheckPageLobby(server: string): string | null {
  return _browser.lobbyServerCheck !== null ?
    _browser.lobbyServerCheck(server) :
    sysParseLobbyURL(server);
}

/**
 * The valid ?server= lobby the player has yet to say yes to, or null. A link
 * can name any lobby, so one that isn't the page's default (what it would use
 * with no ?server=) isn't connected to until netAcceptLobby
 * (multiplayer-security.md, S7).
 */
export function netUnconfirmedLobby(): string | null {
  const server = _netPageParam("server");
  if (server === null || server.length === 0) return null;
  const lobby = _netCheckPageLobby(server);
  if (lobby === null || lobby === netAcceptedLobby) return null;
  const useWebSocket = netChooseWebSocket(
    _netDriverReady(netWtDriverLevel),
    _netDriverReady(netWsDriverLevel),
    _netPageParam("transport"),
    null,
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
  return lobby === _netDefaultLobby(useWebSocket) ? null : lobby;
}

/** The player's yes to netUnconfirmedLobby's lobby, until the page goes */
export function netAcceptLobby(lobby: string): void {
  netAcceptedLobby = lobby;
}

/**
 * The lobby URL: ?server= checked by urlCfgLobbyServer, or the transport's
 * default. Null when ?server= is not a valid lobby address, or names a lobby
 * the player hasn't said yes to (callers refuse to connect rather than fall
 * back to a default).
 */
export function netLobbyServer(): string | null {
  const server = _netPageParam("server");
  if (server !== null && server.length > 0) {
    if (netUnconfirmedLobby() !== null) return null;
    return _netCheckPageLobby(server);
  }
  return _netDefaultLobby(netUseWebSocket());
}

// A WebSocket connect address built on a checked lobby, or null.
function _netWebSocketConnectURL(
  serverUrl: string,
  build: (lobby: string) => string,
): string | null {
  const lobby = sysParseLobbyURL(serverUrl);
  if (lobby === null) return null;
  const url = build(lobby);
  return sysCommandArgIsSafe(url) ? url : null;
}

function _netServerUsesWebSocket(serverUrl: string): boolean {
  return _netIsWebSocketURL(serverUrl) || netUseWebSocket();
}

// netQueryRooms / netCreateRoom
//
// The lobby's room list, and a new room, over the chosen transport.
export function netQueryRooms(serverUrl: string): Promise<unknown> {
  if (_netServerUsesWebSocket(serverUrl)) {
    if (_browser.ws === null) {
      return Promise.reject(new Error("WebSocket transport not registered"));
    }
    return _browser.ws.queryRooms(serverUrl);
  }
  if (_browser.wt === null) {
    return Promise.reject(new Error("WebTransport transport not registered"));
  }
  return _browser.wt.queryRooms(serverUrl);
}

function _netCreateRoomOnce(
  serverUrl: string,
  config: NetRoomConfig,
): Promise<unknown> {
  if (_netServerUsesWebSocket(serverUrl)) {
    if (_browser.ws === null) {
      return Promise.reject(new Error("WebSocket transport not registered"));
    }
    return _browser.ws.createRoom(serverUrl, config);
  }
  if (_browser.wt === null) {
    return Promise.reject(new Error("WebTransport transport not registered"));
  }
  return _browser.wt.createRoom(serverUrl, config);
}

// Where netCreateRoom gets a Turnstile token; tests replace it
let netTurnstileTokenOverride: NetBrowserTransports[
  "getTurnstileToken"
] = null;

export function netSetTurnstileTokenSource(
  getToken: NetBrowserTransports["getTurnstileToken"],
): void {
  netTurnstileTokenOverride = getToken !== null ? getToken : null;
}

function _netGetTurnstileToken(
  sitekey: string,
  action: string,
): Promise<string> {
  const fn = netTurnstileTokenOverride ?? _browser.getTurnstileToken;
  if (fn === null) {
    return Promise.reject(new Error("Turnstile verification is not available"));
  }
  return fn(sitekey, action);
}

/** netLobbyVerifyError's error: the Turnstile challenge to answer */
export interface NetVerifyError extends Error {
  turnstile: { sitekey: string; action: string };
}

function _netIsVerifyError(e: unknown): e is NetVerifyError {
  return e !== null && typeof e === "object" && "turnstile" in e &&
    e.turnstile !== undefined;
}

// A lobby that checks room creation answers a first request with
// LOBBY_VERIFY (lobby/turnstile.ts): show the widget, then ask once more
// with its token.
export async function netCreateRoom(
  serverUrl: string,
  config: NetRoomConfig,
): Promise<unknown> {
  try {
    return await _netCreateRoomOnce(serverUrl, config);
  } catch (error) {
    if (_netIsVerifyError(error) === false) throw error;
    const token = await _netGetTurnstileToken(
      error.turnstile.sitekey,
      error.turnstile.action,
    );

    try {
      return await _netCreateRoomOnce(serverUrl, {
        ...config,
        turnstile: token,
      });
    } catch (retryError) {
      // The lobby refused the token it asked for
      if (_netIsVerifyError(retryError)) {
        throw new Error("Verification failed. Try again.");
      }
      throw retryError;
    }
  }
}

/**
 * The error for a LOBBY_VERIFY reply to a room request: its `turnstile` is
 * { sitekey, action }, for netCreateRoom.
 */
export function netLobbyVerifyError(
  data: Uint8Array,
): NetVerifyError | Error {
  let challenge = null;

  try {
    challenge = JSON.parse(new TextDecoder().decode(data));
  } catch {
    challenge = null;
  }

  if (
    challenge === null || typeof challenge !== "object" ||
    typeof challenge.sitekey !== "string" || challenge.sitekey === "" ||
    typeof challenge.action !== "string" || challenge.action === ""
  ) {
    return new Error("Invalid verification request from server");
  }

  const error: NetVerifyError = Object.assign(
    new Error("Verification required"),
    { turnstile: { sitekey: challenge.sitekey, action: challenge.action } },
  );
  return error;
}

/**
 * The connect address that joins room roomId through the lobby (which
 * re-creates a room that has expired). The result is quoted into a `connect`
 * command, so the lobby is checked and the room id encoded: null when either
 * could end the quoted argument (see sysConnectURL).
 */
export function netLobbyJoinURL(
  serverUrl: string | null,
  roomId: string | number,
): string | null {
  if (serverUrl === null) return null;

  // A room hosted in a browser: the WebRTC driver joins it through the
  // lobby (src/platform/browser/net/net_rtclobby.ts)
  if (
    _browser.rtc !== null &&
    _browser.rtc.roomCodePattern.test(String(roomId))
  ) {
    return "rtc:" + roomId;
  }

  if (_netServerUsesWebSocket(serverUrl)) {
    const ws = _browser.ws;
    if (ws === null) return null;
    return _netWebSocketConnectURL(serverUrl, (lobby) => {
      const params = new URLSearchParams();
      params.set("room", String(roomId));
      return ws.serverBase(lobby) + "?" + params.toString();
    });
  }

  return sysConnectURL(serverUrl, roomId, null);
}

/**
 * Web addition: the lobby address for rooms hosted in browsers. Their
 * signalling needs a lobby socket that stays open, which only the WebSocket
 * lobby has, so this is null when the page reaches its lobby over
 * WebTransport.
 */
export function netRtcLobbyURL(): string | null {
  if (_browser.ws === null) return null;
  const server = netLobbyServer();
  if (server === null || _netServerUsesWebSocket(server) === false) {
    return null;
  }
  return _browser.ws.lobbyURL(server);
}

// netCanHostInBrowser / netHostRoom
//
// Web addition: host a room in this browser
// (src/platform/browser/net/net_rtclobby.ts). The caller
// starts the listen server; netHostRoom registers it with the lobby once its
// map is up.
export function netCanHostInBrowser(): boolean {
  return _netDriverReady(netRtcDriverLevel) &&
    _browser.rtc !== null &&
    _browser.rtc.canHost() === true;
}

/**
 * Whether Start Game's Host on starts at "This browser", from its inputs:
 * whether this browser can host, and the page's ?server= (null when absent)
 * and whether the page is local (wsPageIsLocal). Off localhost with no
 * ?server=, the lobby is the Cloudflare one (lobby/worker/), which can't
 * start rooms on a server, so "Lobby server" would fail there. An empty
 * ?server= counts as absent, as in netLobbyServer.
 */
export function netChooseHostInBrowser(
  canHost: boolean,
  server: string | null,
  pageIsLocal: boolean,
): boolean {
  if (canHost === false) return false;
  if (server !== null && server.length > 0) return false;
  return pageIsLocal === false;
}

/** Start Game's first Host on choice: true for "This browser". */
export function netDefaultHostInBrowser(): boolean {
  return netChooseHostInBrowser(
    netCanHostInBrowser(),
    _netPageParam("server"),
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
}

export function netHostRoom(
  config: NetRoomConfig,
  spawnCount: number,
  exitRules: boolean,
): Promise<unknown> {
  if (_browser.rtc === null) {
    return Promise.reject(new Error("WebRTC hosting not available"));
  }
  return _browser.rtc.hostRoom(config, spawnCount, exitRules);
}

/**
 * The connect address of a room the lobby has just returned: its own port for
 * WebTransport, the lobby's /room/<id> proxy path for WebSocket. Null when
 * the lobby, room id or port is not safe to quote into a `connect` command.
 */
export function netRoomURL(
  serverUrl: string | null,
  room: NetRoom,
): string | null {
  if (serverUrl === null) return null;

  if (_netServerUsesWebSocket(serverUrl)) {
    const ws = _browser.ws;
    if (ws === null) return null;
    return _netWebSocketConnectURL(
      serverUrl,
      (lobby) => ws.roomURL(lobby, String(room.id)),
    );
  }

  if (room.port == null) {
    return netLobbyJoinURL(serverUrl, room.id);
  }

  return sysConnectURL(serverUrl, null, Number(room.port));
}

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
  const svs = serverContext.svs;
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
  const svs = serverContext.svs;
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

/**
 * net_dgrm.c's NET_Stats_f, for the counters this port has: it has no
 * datagram driver, so no packet counts and no per-socket report.
 * @see WinQuake/net_dgrm.c NET_Stats_f
 */
function netStatsF(): void {
  const c = netCounts;
  conPrintf("unreliable messages sent   = %i\n", c.unreliableMessagesSent);
  conPrintf("unreliable messages recv   = %i\n", c.unreliableMessagesReceived);
  conPrintf("reliable messages sent     = %i\n", c.messagesSent);
  conPrintf("reliable messages received = %i\n", c.messagesReceived);
  conPrintf("fake loss dropped sent     = %i\n", c.fakeDroppedSent);
  conPrintf("fake loss dropped recv     = %i\n", c.fakeDroppedReceived);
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

  netState.netNumSockets = serverContext.svs !== null ?
    serverContext.svs.maxclientslimit :
    1;
  // non-dedicated, add one more for client
  netState.netNumSockets++;

  setNetTime();

  // allocate space for network message buffer
  szAlloc(netMessage, NET_MAXMESSAGE);

  // Share the canonical netMessage with common.ts (msgRead* functions)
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
  netWtDriverLevel = -1;
  netWsDriverLevel = -1;
  netRtcDriverLevel = -1;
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

  // Browser remote transports (registered by src/app/main.ts via net_browser.ts)
  if (_browser.wt !== null && _browser.wt.available() === true) {
    const d = netState.netNumDrivers;
    netState.netNumDrivers = d + 1;
    netDrivers[d] = _browser.wt.driver;
    netWtDriverLevel = d;
  }

  if (_browser.ws !== null && _browser.ws.available() === true) {
    const d = netState.netNumDrivers;
    netState.netNumDrivers = d + 1;
    netDrivers[d] = _browser.ws.driver;
    netWsDriverLevel = d;
  }

  if (_browser.rtc !== null && _browser.rtc.available() === true) {
    const d = netState.netNumDrivers;
    netState.netNumDrivers = d + 1;
    netDrivers[d] = _browser.rtc.driver;
    netRtcDriverLevel = d;
    _browser.rtc.initLobby(netRtcLobbyURL, () => netState.listening);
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

netRegisterPort({
  conPrintf,
  conDPrintf,
  newQSocket: netNewQSocket,
  freeQSocket: netFreeQSocket,
  quietConnect: netQuietConnect,
  lobbyVerifyError: netLobbyVerifyError,
  setTransportUnreachable: netSetTransportUnreachable,
  webSocketFallbackAvailable: netWebSocketFallbackAvailable,
  cvarSet,
});

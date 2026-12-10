// Origin: Icaro; WinQuake/net_main.c; WinQuake/net_dgrm.c
// network main module

import {
  Sys_CommandArgIsSafe,
  Sys_ConnectURL,
  SYS_DEFAULT_LOBBY,
  Sys_Error,
  Sys_FloatTime,
  Sys_ParseLobbyURL,
} from "../../platform/sys.ts";
import {
  COM_CheckParm,
  Con_DPrintf,
  Con_Printf,
  Q_atoi,
  SZ_Alloc,
} from "../common/common.ts";
import { NET_RegisterPort } from "../../platform/net/net_framing.ts";
import { NetChannel_IsNewerSequence } from "../../platform/net/net_channel.ts";
import {
  Cbuf_AddText,
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
} from "../console/cmd.ts";
import { Cvar_RegisterVariable, Cvar_Set, cvar_t } from "../console/cvar.ts";
import {
  hostcache,
  hostname,
  net_counts,
  type net_driver_t,
  net_drivers,
  NET_MAXMESSAGE,
  net_message,
  qsocket_t,
} from "./net.ts";
import type {
  NetReceived,
  NetSent,
  SizeBufLike,
} from "../../platform/net/net_framing.ts";
import { NET_FreeQSocket, NET_NewQSocket } from "./net_qsocket.ts";
import { net_state } from "./net_state.ts";
import {
  NET_DiagIncoming,
  NET_DiagSent,
  showdrop,
  showpackets,
} from "./net_diag.ts";
import { server_context } from "../host/server_context.ts";
import {
  localServer,
  localServerForward,
  localServerLink,
} from "../host/local_server.ts";

export { hostname, NET_FreeQSocket, NET_NewQSocket };
import {
  Loop_CanSendMessage,
  Loop_CanSendUnreliableMessage,
  Loop_CheckNewConnections,
  Loop_Close,
  Loop_Connect,
  Loop_GetMessage,
  Loop_Init,
  Loop_IsClientSocket,
  Loop_IsServerSocket,
  Loop_Listen,
  Loop_SearchForHosts,
  Loop_SendMessage,
  Loop_SendUnreliableMessage,
  Loop_Shutdown,
} from "./net_loop.ts";

import { MAX_SCOREBOARD } from "../common/engine_defs.ts";
import { com_args_state } from "../common/com_args_state.ts";
import { msg_state } from "../common/msg_state.ts";

// Module-level state

// net_main.c's static `listening` is net_state.listening (net_state.ts).

// Browser remote transports and lobby helpers registered by the browser entry
// (src/app/net_browser.ts). Dedicated servers and headless runs leave this
// empty
// and register only their own drivers (or use loopback alone).
/** A lobby's room record (its id, and the port of a room on a server) */
export interface net_room_t {
  id: string | number;
  port?: number | string | null;
}

/** Settings for a new room; NET_CreateRoom adds the Turnstile token */
export type net_room_config_t = Record<string, unknown>;

/** WebTransport's remote driver and lobby calls (net_webtransport.ts) */
export interface net_wt_transport_t {
  available: () => boolean;
  driver: net_driver_t;
  queryRooms: (serverUrl: string) => Promise<unknown>;
  createRoom: (
    serverUrl: string,
    config: net_room_config_t,
  ) => Promise<unknown>;
}

/** WebSocket's remote driver and lobby calls (net_websocket.ts) */
export interface net_ws_transport_t extends net_wt_transport_t {
  isWebSocketURL?: (url: string) => boolean;
  toWebSocketURL: (url: string) => string;
  defaultServer: () => string;
  pageIsLocal: () => boolean;
  serverBase: (serverUrl: string) => string;
  lobbyURL: (serverUrl: string) => string | null;
  roomURL: (serverUrl: string, roomId: string) => string;
}

/** WebRTC's driver and browser-hosted rooms (net_webrtc.ts, net_rtclobby.ts) */
export interface net_rtc_transport_t {
  available: () => boolean;
  driver: net_driver_t;
  isRoomAddress: (host: string | null) => boolean;
  abortConnect?: () => void;
  initLobby: (
    lobbyUrl: () => string | null,
    listening: () => boolean,
  ) => void;
  canHost: () => boolean;
  hostRoom: (
    config: net_room_config_t,
    spawnCount: number,
    exitRules: boolean,
  ) => Promise<unknown>;
  roomCodePattern: RegExp;
}

/** What the browser entry registers (net_browser.ts) */
export interface net_browser_transports_t {
  wt: net_wt_transport_t | null;
  ws: net_ws_transport_t | null;
  rtc: net_rtc_transport_t | null;
  /** URLCfg_LobbyServer: the checked lobby address, or null */
  lobbyServerCheck: ((server: string) => string | null) | null;
  getTurnstileToken:
    | ((sitekey: string, action: string) => Promise<string>)
    | null;
}

/**
 * Web-only: a driver that takes loopback's place as net_drivers[0] when the
 * tab's server runs in a Worker (docs/design/server-worker.md): one end of
 * the MessagePort connection (src/platform/net/net_msgport.ts).
 */
export interface net_local_driver_t extends net_driver_t {
  /** "client" on the page, "server" in the Worker */
  readonly side: "client" | "server";
  /** whether sock is this driver's current connection */
  isConnection(sock: qsocket_t | null): boolean;
}

let net_localdriver: net_local_driver_t | null = null;

/**
 * Web-only: puts driver in loopback's place, or loopback back with null.
 * NET_Init reads it, so call it first.
 */
export function NET_SetLocalDriver(driver: net_local_driver_t | null): void {
  net_localdriver = driver;
}

/**
 * Whether sock is the client's end of the connection to this tab's server:
 * loopback's, or the local driver's on the page (net_loop.c's
 * loop_client).
 */
export function NET_IsLocalClientSocket(sock: qsocket_t | null): boolean {
  if (net_localdriver !== null) {
    return net_localdriver.side === "client" &&
      net_localdriver.isConnection(sock);
  }
  return Loop_IsClientSocket(sock);
}

/**
 * Whether sock is the server's end of the connection to this tab's player:
 * loopback's, or the local driver's in the Worker (net_loop.c's
 * loop_server).
 */
export function NET_IsLocalServerSocket(sock: qsocket_t | null): boolean {
  if (net_localdriver !== null) {
    return net_localdriver.side === "server" &&
      net_localdriver.isConnection(sock);
  }
  return Loop_IsServerSocket(sock);
}

let _browser: net_browser_transports_t = {
  wt: null,
  ws: null,
  rtc: null,
  lobbyServerCheck: null,
  getTurnstileToken: null,
};

/**
 * Registers browser remote transports (WebTransport, WebSocket, WebRTC) and
 * lobby/Turnstile hooks. Call before NET_Init() in browser entries.
 */
export function NET_SetBrowserTransports(
  config: Partial<net_browser_transports_t> | null | undefined,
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
// (see NET_Init). The game server replaces these slots with its own drivers.
let net_wtdriverlevel = -1;
let net_wsdriverlevel = -1;
let net_rtcdriverlevel = -1;

// Web-only (no C counterpart). Set while the client re-runs a connect behind
// the player's back (cl_reconnect.ts): the drivers then skip the menu pages
// they show on failure, because the caller retries or reports for itself.
let net_quietconnect = false;
export function NET_SetQuietConnect(quiet: boolean): void {
  net_quietconnect = quiet;
}
export function NET_QuietConnect(): boolean {
  return net_quietconnect;
}

// Web-only. CL_Disconnect gives up on any connect in flight. A WebRTC connect
// is aborted here. WebTransport and WebSocket connects run on to their own
// deadline, and CL_EstablishConnection closes a socket that still arrives.
let net_connectgeneration = 0;
export function NET_AbortConnect(): void {
  net_connectgeneration++;
  if (_browser.rtc !== null && _browser.rtc.abortConnect !== undefined) {
    _browser.rtc.abortConnect();
  }
}

// Web-only. The WebTransport driver sets this when it couldn't open its
// transport at all (UDP blocked, no QUIC route) and left the failure for
// NET_Connect to retry over WebSocket; NET_Connect clears it.
let net_wt_unreachable = false;
export function NET_SetTransportUnreachable(value: boolean): void {
  net_wt_unreachable = value;
}

let slistStartTime = 0;
let slistLastShown = 0;
// When NET_Poll next runs Slist_Send and Slist_Poll (C: PollProcedures, which
// its UDP, IPX and modem code schedules too)
let slistSendTime = Infinity;
let slistPollTime = Infinity;

// QW/server/sv_main.c timeout (65 s); WinQuake's net_main.c has 300
const net_messagetimeout = new cvar_t("net_messagetimeout", "65");
// hostname is net.ts's (net.h extern's it), with net_message

// Fake network conditions (Icaro; no reference in id, QuakeSpasm or Ironwail).
// They act only on the connection this client made with NET_Connect to another
// machine: never on loopback, never on a server's sockets, so a player hosting
// a room doesn't affect the guests. Not saved. They carry neither URL_SAFE nor
// SERVER_OK (platform/trust.ts), so no link or remote server can set them.

/** Delay in ms added to each message, each way (round trip: twice this) */
const net_fakelag = new cvar_t("net_fakelag", "0");
/** A further 0 to this many ms, random per message; order is kept */
const net_fakejitter = new cvar_t("net_fakejitter", "0");
/** Percent of unreliable messages lost, each way; reliables are never lost */
const net_fakeloss = new cvar_t("net_fakeloss", "0");
/** Seed of the jitter and loss sequences, restarted on each connection */
const net_fakeseed = new cvar_t("net_fakeseed", "1");

/** Cap on net_fakelag and net_fakejitter, in ms */
const NET_FAKE_MAX_MS = 2000;
const NET_FAKE_SLOTS = 1024;
const NET_FAKE_BYTES = 1 << 20;

/**
 * One direction's delayed messages: a FIFO of slots over a ring of bytes,
 * allocated once, so queueing a message allocates nothing.
 */
class net_fake_queue_t {
  readonly data = new Uint8Array(NET_FAKE_BYTES);
  readonly offset = new Int32Array(NET_FAKE_SLOTS);
  readonly length = new Int32Array(NET_FAKE_SLOTS);
  readonly reliable = new Uint8Array(NET_FAKE_SLOTS);
  readonly release = new Float64Array(NET_FAKE_SLOTS);
  /** Outgoing: the sender's tag for the sequence callback, or -1 */
  readonly tag = new Int32Array(NET_FAKE_SLOTS);
  /** Incoming: the socket's ackSequence and hasAck as the driver read it */
  readonly ack = new Int32Array(NET_FAKE_SLOTS);
  readonly hasAck = new Uint8Array(NET_FAKE_SLOTS);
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
    this.tag[slot] = -1;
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

/**
 * Told the transport sequence of a delayed unreliable message: -1 when it is
 * taken for the delay queue, then the number the driver sends it with. A
 * message that fake loss or a full queue drops keeps -1.
 */
export type net_sequenced_t = (tag: number, sequence: number) => void;
let net_fake_sequenced: net_sequenced_t | null = null;

/** The sockets NET_Connect made to another machine */
const net_fake_clients = new WeakSet<qsocket_t>();

// The queues are made the first time the fake cvars are used
let net_fake_in: net_fake_queue_t | null = null;
let net_fake_out: net_fake_queue_t | null = null;
let net_fake_scratch: SizeBufLike | null = null;
/** The socket whose messages the queues hold */
let net_fake_sock: qsocket_t | null = null;
let net_fake_seeded = 0;
/** The driver failed to send a queued message */
let net_fake_send_failed = false;

function NET_FakeReset(): void {
  net_fake_sock = null;
  net_fake_send_failed = false;
}

function NET_FakeAdopt(sock: qsocket_t | null): void {
  if (sock === null || sock.driver === 0) return;
  net_fake_clients.add(sock);
}

function NET_FakeForget(sock: qsocket_t): void {
  if (net_fake_sock === sock) NET_FakeReset();
  net_fake_clients.delete(sock);
}

/**
 * Whether sock's messages go through the delay queues: it is this client's
 * remote connection, and a fake cvar is set or messages are still queued.
 */
function NET_Faked(sock: qsocket_t): boolean {
  if (sock.driver === 0 || net_fake_clients.has(sock) === false) return false;

  const active = net_fakelag.value > 0 || net_fakejitter.value > 0 ||
    net_fakeloss.value > 0;
  const queued = net_fake_sock === sock &&
    (net_fake_in!.count > 0 || net_fake_out!.count > 0 ||
      net_fake_send_failed === true);
  if (active === false && queued === false) return false;

  const seed = net_fakeseed.value | 0;
  if (net_fake_sock !== sock || net_fake_seeded !== seed) {
    if (net_fake_in === null || net_fake_out === null) {
      net_fake_in = new net_fake_queue_t();
      net_fake_out = new net_fake_queue_t();
      net_fake_scratch = {
        allowoverflow: false,
        overflowed: false,
        data: new Uint8Array(NET_MAXMESSAGE),
        maxsize: NET_MAXMESSAGE,
        cursize: 0,
      };
    }
    if (net_fake_sock !== sock) {
      NET_FakeReset();
      net_fake_sock = sock;
      net_fake_in.reset(0, 0);
      net_fake_out.reset(0, 0);
    }
    // four streams, so one setting or direction doesn't shift another's
    net_fake_seeded = seed;
    net_fake_in.lossState = (seed ^ 0x1f123bb5) >>> 0;
    net_fake_in.jitterState = (seed ^ 0x5a827999) >>> 0;
    net_fake_out.lossState = (seed ^ 0x6ed9eba1) >>> 0;
    net_fake_out.jitterState = (seed ^ 0x8f1bbcdc) >>> 0;
  }
  return true;
}

/** mulberry32: the value in [0, 1) for a stream's state */
function NET_FakeRandom(state: number): number {
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Whether net_fakeloss takes the next unreliable message of a direction */
function NET_FakeLost(q: net_fake_queue_t): boolean {
  q.lossState = (q.lossState + 0x6d2b79f5) >>> 0;
  return NET_FakeRandom(q.lossState) * 100 < net_fakeloss.value;
}

/**
 * Whether net_fakeloss takes the message the driver has just handed over. One
 * that survives is counted now, while the socket holds its sequence.
 */
function NET_FakeArrival(
  sock: qsocket_t,
  q: net_fake_queue_t,
  r: number,
): boolean {
  if (r === 2 && NET_FakeLost(q)) return true;
  NET_DiagIncoming(sock, r, net_message.cursize);
  return false;
}

/** When a direction's next message is due */
function NET_FakeRelease(q: net_fake_queue_t): number {
  q.jitterState = (q.jitterState + 0x6d2b79f5) >>> 0;
  const lag = Math.min(Math.max(net_fakelag.value, 0), NET_FAKE_MAX_MS);
  const jitter = Math.min(Math.max(net_fakejitter.value, 0), NET_FAKE_MAX_MS);
  return net_state.net_time +
    (lag + jitter * NET_FakeRandom(q.jitterState)) / 1000;
}

/**
 * Hands the driver the queued sends that are due (all of them if all).
 * True once the driver has failed one on a dead connection.
 */
function NET_FakeFlush(all: boolean): boolean {
  const sock = net_fake_sock;
  const q = net_fake_out;
  const buf = net_fake_scratch;
  if (sock === null || q === null || buf === null) return false;
  if (sock.disconnected === true) {
    NET_FakeReset();
    return false;
  }

  const driver = net_drivers[sock.driver];
  while (q.count > 0 && (all === true || q.due(net_state.net_time))) {
    const slot = q.shift(buf);
    if (q.tag[slot] !== -1 && net_fake_sequenced !== null) {
      // the number the driver takes next
      net_fake_sequenced(q.tag[slot], sock.sendSequence | 0);
    }
    const r = q.reliable[slot] === 1 ?
      driver.QSendMessage(sock, buf) :
      driver.SendUnreliableMessage(sock, buf);
    NET_DiagSent(sock, q.reliable[slot] === 1, buf.cursize);
    if (r === -1 && NET_ConnectionDead(sock) === true) {
      sock.lost = true; // web-only, see NET_GetMessage
      net_fake_send_failed = true;
    }
  }
  return net_fake_send_failed;
}

/** NET_Send(Unreliable)Message through the delay queue */
function NET_FakeSend(
  sock: qsocket_t,
  data: SizeBufLike,
  reliable: boolean,
  tag = -1,
  sequenced: net_sequenced_t | null = null,
): NetSent {
  const q = net_fake_out!;
  if (sequenced !== null) {
    net_fake_sequenced = sequenced;
    sequenced(tag, -1); // not sent yet
  }
  if (NET_FakeFlush(false)) return -1;

  if (reliable === false && NET_FakeLost(q)) {
    net_counts.fakeDroppedSent++;
    return 1; // as far as the sender knows
  }

  const len = data.cursize;
  if (len > NET_MAXMESSAGE || q.fit(len) === -1) {
    if (reliable === false) {
      net_counts.fakeDroppedSent++;
      return 1;
    }
    // never lose or reorder a reliable: send what waits, then this
    NET_FakeFlush(true);
    return net_drivers[sock.driver].QSendMessage(sock, data);
  }

  const slot = q.push(
    data.data,
    len,
    reliable === true ? 1 : 0,
    NET_FakeRelease(q),
  );
  if (sequenced !== null) q.tag[slot] = tag;
  return NET_FakeFlush(false) ? -1 : 1;
}

/** The driver's QGetMessage through the delay queue */
function NET_FakeGetMessage(sock: qsocket_t): NetReceived {
  const q = net_fake_in!;
  NET_FakeFlush(false);

  const driver = net_drivers[sock.driver];
  // The driver reads the peer's ack off each packet as it takes it. Hold that
  // back with the message, or the client sees an ack before the snapshot it
  // came with and matches it to a newer move than that snapshot has run.
  const ackSequence = sock.ackSequence;
  const hasAck = sock.hasAck;
  let closed = false;
  // with no room, the driver keeps what it has, under its own limits
  while (q.fit(net_message.maxsize) !== -1) {
    const r = driver.QGetMessage(sock);
    if (r !== 1 && r !== 2) {
      closed = r === -1;
      break;
    }
    if (NET_FakeArrival(sock, q, r)) {
      net_counts.fakeDroppedReceived++;
      continue;
    }
    const slot = q.push(
      net_message.data,
      net_message.cursize,
      r === 1 ? 1 : 0,
      NET_FakeRelease(q),
    );
    q.ack[slot] = sock.ackSequence;
    q.hasAck[slot] = sock.hasAck === true ? 1 : 0;
  }
  sock.ackSequence = ackSequence;
  sock.hasAck = hasAck;

  if (q.due(net_state.net_time)) {
    const slot = q.shift(net_message);
    if (NetChannel_IsNewerSequence(q.ack[slot], sock.ackSequence)) {
      sock.ackSequence = q.ack[slot];
    }
    if (q.hasAck[slot] === 1) sock.hasAck = true;
    return q.reliable[slot] === 1 ? 1 : 2;
  }

  // a closed connection is reported after what it sent has arrived
  return closed === true && q.count === 0 ? -1 : 0;
}

export function SetNetTime(): number {
  net_state.net_time = Sys_FloatTime();
  return net_state.net_time;
}

function NET_Listen_f() {
  if (Cmd_Argc() !== 2) {
    Con_Printf('"listen" is "' + (net_state.listening ? 1 : 0) + '"\n');
    return;
  }

  net_state.listening = Q_atoi(Cmd_Argv(1)) ? true : false;

  // Web-only: a server in a Worker listens there too. Here, the page's
  // WebRTC driver answers a room's joiners and relays them to it.
  if (localServerLink() !== null) localServerForward();

  const numdrivers = net_state.net_numdrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (net_drivers[i].initialized === false) {
      continue;
    }
    net_drivers[i].Listen(net_state.listening);
  }
}

function MaxPlayers_f() {
  // Web-only: a server in a Worker takes it, and listens there by the rule
  // below. The page listens by it too, for its WebRTC driver to answer the
  // room's joiners; the Worker's server, which checks the number, decides.
  if (localServerLink() !== null) {
    localServerForward();
    if (Cmd_Argc() !== 2 || localServer().active === true) return;
    const n = Q_atoi(Cmd_Argv(1));
    if (n <= 1 && net_state.listening) Cbuf_AddText("listen 0\n");
    if (n > 1 && !net_state.listening) Cbuf_AddText("listen 1\n");
    return;
  }

  const { sv, svs } = server_context;
  if (sv === null || svs === null) return;
  if (Cmd_Argc() !== 2) {
    Con_Printf('"maxplayers" is "' + svs.maxclients + '"\n');
    return;
  }

  if (sv.active) {
    Con_Printf("maxplayers can not be changed while a server is running.\n");
    return;
  }

  let n = Q_atoi(Cmd_Argv(1));
  if (n < 1) {
    n = 1;
  }
  if (n > svs.maxclientslimit) {
    n = svs.maxclientslimit;
    Con_Printf('"maxplayers" set to "' + n + '"\n');
  }

  if ((n === 1) && net_state.listening) {
    Cbuf_AddText("listen 0\n");
  }

  if ((n > 1) && (!net_state.listening)) {
    Cbuf_AddText("listen 1\n");
  }

  svs.maxclients = n;
  if (n === 1) {
    Cvar_Set("deathmatch", "0");
  } else {
    Cvar_Set("deathmatch", "1");
  }
}

function NET_Port_f() {
  if (Cmd_Argc() !== 2) {
    Con_Printf('"port" is "' + net_state.net_hostport + '"\n');
    return;
  }

  const n = Q_atoi(Cmd_Argv(1));
  if (n < 1 || n > 65534) {
    Con_Printf("Bad value, must be between 1 and 65534\n");
    return;
  }

  net_state.DEFAULTnet_hostport = n;
  net_state.net_hostport = n;

  if (net_state.listening) {
    // force a change to the new port
    Cbuf_AddText("listen 0\n");
    Cbuf_AddText("listen 1\n");
  }
}

function PrintSlistHeader() {
  Con_Printf("Server          Map             Users\n");
  Con_Printf("--------------- --------------- -----\n");
  slistLastShown = 0;
}

function PrintSlist() {
  const count = net_state.hostCacheCount;
  for (let n = slistLastShown; n < count; n++) {
    if (hostcache[n].maxusers) {
      Con_Printf(
        "%-15.15s %-15.15s %2u/%2u\n",
        hostcache[n].name,
        hostcache[n].map,
        hostcache[n].users,
        hostcache[n].maxusers,
      );
    } else {
      Con_Printf(
        "%-15.15s %-15.15s\n",
        hostcache[n].name,
        hostcache[n].map,
      );
    }
  }

  slistLastShown = net_state.hostCacheCount;
}

function PrintSlistTrailer() {
  if (net_state.hostCacheCount) {
    Con_Printf("== end list ==\n\n");
  } else {
    Con_Printf("No Quake servers found.\n\n");
  }
}

export function NET_Slist_f(): void {
  if (net_state.slistInProgress) {
    return;
  }

  if (!net_state.slistSilent) {
    Con_Printf("Looking for Quake servers...\n");
    PrintSlistHeader();
  }

  net_state.slistInProgress = true;
  slistStartTime = Sys_FloatTime();

  slistSendTime = slistStartTime;
  slistPollTime = slistStartTime + 0.1;

  net_state.hostCacheCount = 0;
}

function Slist_Send() {
  const numdrivers = net_state.net_numdrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (!net_state.slistLocal && i === 0) {
      continue;
    }
    if (net_drivers[i].initialized === false) {
      continue;
    }
    net_drivers[i].SearchForHosts(true);
  }

  const time = Sys_FloatTime();
  slistSendTime = time - slistStartTime < 0.5 ? time + 0.75 : Infinity;
}

function Slist_Poll() {
  const numdrivers = net_state.net_numdrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (!net_state.slistLocal && i === 0) {
      continue;
    }
    if (net_drivers[i].initialized === false) {
      continue;
    }
    net_drivers[i].SearchForHosts(false);
  }

  if (!net_state.slistSilent) {
    PrintSlist();
  }

  const time = Sys_FloatTime();
  if (time - slistStartTime < 1.5) {
    slistPollTime = time + 0.1;
    return;
  }
  slistPollTime = Infinity;

  if (!net_state.slistSilent) {
    PrintSlistTrailer();
  }
  net_state.slistInProgress = false;
  net_state.slistSilent = false;
  net_state.slistLocal = true;
}

/**
 * Web-only (no C counterpart). A send that fails is a lost connection only when
 * the driver has given up on it; a message too large fails without that.
 */
function NET_ConnectionDead(sock: qsocket_t): boolean {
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
export function NET_WebSocketFallbackAvailable(): boolean {
  return _NET_DriverReady(net_wsdriverlevel) &&
    _NET_PageParam("transport") !== "wt";
}

function _NET_IsWebSocketURL(url: string): boolean {
  if (_browser.ws !== null && _browser.ws.isWebSocketURL !== undefined) {
    return _browser.ws.isWebSocketURL(url);
  }
  return typeof url === "string" && /^wss?:\/\//i.test(url);
}

/**
 * Web-only (no C counterpart). WebTransport rides on QUIC (UDP), which some
 * networks block. When the WebTransport driver reports it couldn't open its
 * transport (not that the server refused the player), try the same address once
 * over wss:// before giving up. NET_UseWebSocket only chooses a transport up
 * front, so this is the only place a failed WebTransport falls back.
 */
function NET_WebSocketFallback(
  promise: Promise<qsocket_t | null>,
  host: string,
): Promise<qsocket_t | null> {
  const generation = net_connectgeneration;
  return promise.then((sock) => {
    if (sock || net_wt_unreachable === false) {
      return sock;
    }

    net_wt_unreachable = false;
    if (generation !== net_connectgeneration) return null; // given up
    Con_Printf("WebTransport is unreachable, trying WebSocket...\n");
    const wsUrl = _browser.ws !== null ?
      _browser.ws.toWebSocketURL(host) :
      host;
    return net_drivers[net_wsdriverlevel].Connect(wsUrl);
  });
}

/** Marks the socket NET_Connect made, or will make, for the fake cvars */
function NET_FakeAdoptConnect(
  result: qsocket_t | null | Promise<qsocket_t | null>,
): qsocket_t | null | Promise<qsocket_t | null> {
  if (result instanceof Promise) {
    // registered before the caller's, so it runs first
    result.then(NET_FakeAdopt, () => {});
  } else {
    NET_FakeAdopt(result);
  }
  return result;
}

/**
 * Connects to a host. For local connections, this is synchronous.
 * For remote connections (WebTransport or WebSocket), this returns a Promise.
 */
export function NET_Connect(
  host: string | null,
): qsocket_t | null | Promise<qsocket_t | null> {
  return NET_FakeAdoptConnect(_NET_Connect(host));
}

function _NET_Connect(
  host: string | null,
): qsocket_t | null | Promise<qsocket_t | null> {
  SetNetTime();

  if (host && host.length === 0) {
    host = null;
  }

  if (host) {
    if (host.toLowerCase() === "local") {
      // only use loopback driver
      if (net_drivers[0].initialized === false) {
        return null;
      }
      const ret = net_drivers[0].Connect(host);
      return ret;
    }

    if (net_state.hostCacheCount) {
      const count = net_state.hostCacheCount;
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
    if (_NET_DriverReady(net_rtcdriverlevel) === false) {
      Con_Printf("NET_Connect: WebRTC not available for remote connection\n");
      return null;
    }

    return net_drivers[net_rtcdriverlevel].Connect(host);
  }

  // Check if this looks like a remote address (not 'local')
  // For remote connections, ONLY use a remote driver - never fallback to loopback
  if (host && host !== "local") {
    // ws:// and wss:// addresses use the WebSocket driver; any other
    // address uses the page's transport (NET_UseWebSocket)
    const useWebSocket = _NET_IsWebSocketURL(host) || NET_UseWebSocket();
    const level = useWebSocket ? net_wsdriverlevel : net_wtdriverlevel;
    if (
      level < 0 || level >= net_state.net_numdrivers ||
      !net_drivers[level].initialized
    ) {
      Con_Printf(
        "NET_Connect: %s not available for remote connection\n",
        useWebSocket ? "WebSocket" : "WebTransport",
      );
      return null;
    }

    // Remote Connect is async, return the promise
    // If it fails, the error will propagate - do NOT fallback to loopback
    net_wt_unreachable = false;
    const ret = net_drivers[level].Connect(
      useWebSocket && _browser.ws !== null ?
        _browser.ws.toWebSocketURL(host) :
        host,
    );
    if (ret && useWebSocket === false && ret instanceof Promise) {
      return NET_WebSocketFallback(ret, host);
    }
    if (ret) return ret;

    // The driver failed to start connection
    Con_Printf("NET_Connect: failed to connect to %s\n", host);
    return null;
  }

  // Local connection - use loopback driver
  const numdrivers = net_state.net_numdrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (net_drivers[i].initialized === false) {
      continue;
    }
    const ret = net_drivers[i].Connect(host);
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
// lobby at /mp on its own host (WS_DefaultServer): WebTransport's default
// lobby, https://localhost:4433, can't work for a public page, and WebTransport
// doesn't reach a lobby behind Cloudflare (docs/archive/always-on-hosting.md).

function _NET_PageParam(name: string): string | null {
  const loc = globalThis.location;
  if (loc == null || typeof loc.search !== "string") return null;
  return new URLSearchParams(loc.search).get(name);
}

function _NET_DriverReady(level: number): boolean {
  return level >= 0 && level < net_state.net_numdrivers &&
    net_drivers[level].initialized === true;
}

/**
 * The transport decision behind NET_UseWebSocket, from its inputs: whether
 * each driver is ready, the page's ?transport= and ?server= (null when
 * absent), and whether the page is local (WS_PageIsLocal). An empty ?server=
 * counts as absent, as in NET_LobbyServer.
 */
export function NET_ChooseWebSocket(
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

  if (server !== null && server.length > 0) return _NET_IsWebSocketURL(server);

  return pageIsLocal === false;
}

/** True when remote connections should use the WebSocket driver. */
export function NET_UseWebSocket(): boolean {
  return NET_ChooseWebSocket(
    _NET_DriverReady(net_wtdriverlevel),
    _NET_DriverReady(net_wsdriverlevel),
    _NET_PageParam("transport"),
    _NET_PageParam("server"),
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
}

/**
 * True when the browser has a remote transport at all: WebTransport or
 * WebSocket for lobby rooms, or WebRTC for rooms hosted in browsers.
 */
export function NET_MultiplayerAvailable(): boolean {
  return _NET_DriverReady(net_wtdriverlevel) ||
    _NET_DriverReady(net_wsdriverlevel) ||
    _NET_DriverReady(net_rtcdriverlevel);
}

// The ?server= lobby the player said yes to (NET_AcceptLobby), for this page
// load only: it is never stored
let net_acceptedlobby: string | null = null;

// The lobby for a page with no ?server=, over WebSocket or WebTransport
function _NET_DefaultLobby(useWebSocket: boolean): string | null {
  if (useWebSocket) {
    if (_browser.ws === null) return null;
    return Sys_ParseLobbyURL(_browser.ws.defaultServer());
  }
  return SYS_DEFAULT_LOBBY;
}

function _NET_CheckPageLobby(server: string): string | null {
  return _browser.lobbyServerCheck !== null ?
    _browser.lobbyServerCheck(server) :
    Sys_ParseLobbyURL(server);
}

/**
 * The valid ?server= lobby the player has yet to say yes to, or null. A link
 * can name any lobby, so one that isn't the page's default (what it would use
 * with no ?server=) isn't connected to until NET_AcceptLobby
 * (multiplayer-security.md, S7).
 */
export function NET_UnconfirmedLobby(): string | null {
  const server = _NET_PageParam("server");
  if (server === null || server.length === 0) return null;
  const lobby = _NET_CheckPageLobby(server);
  if (lobby === null || lobby === net_acceptedlobby) return null;
  const useWebSocket = NET_ChooseWebSocket(
    _NET_DriverReady(net_wtdriverlevel),
    _NET_DriverReady(net_wsdriverlevel),
    _NET_PageParam("transport"),
    null,
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
  return lobby === _NET_DefaultLobby(useWebSocket) ? null : lobby;
}

/** The player's yes to NET_UnconfirmedLobby's lobby, until the page goes */
export function NET_AcceptLobby(lobby: string): void {
  net_acceptedlobby = lobby;
}

/**
 * The lobby URL: ?server= checked by URLCfg_LobbyServer, or the transport's
 * default. Null when ?server= is not a valid lobby address, or names a lobby
 * the player hasn't said yes to (callers refuse to connect rather than fall
 * back to a default).
 */
export function NET_LobbyServer(): string | null {
  const server = _NET_PageParam("server");
  if (server !== null && server.length > 0) {
    if (NET_UnconfirmedLobby() !== null) return null;
    return _NET_CheckPageLobby(server);
  }
  return _NET_DefaultLobby(NET_UseWebSocket());
}

// A WebSocket connect address built on a checked lobby, or null.
function _NET_WebSocketConnectURL(
  serverUrl: string,
  build: (lobby: string) => string,
): string | null {
  const lobby = Sys_ParseLobbyURL(serverUrl);
  if (lobby === null) return null;
  const url = build(lobby);
  return Sys_CommandArgIsSafe(url) ? url : null;
}

function _NET_ServerUsesWebSocket(serverUrl: string): boolean {
  return _NET_IsWebSocketURL(serverUrl) || NET_UseWebSocket();
}

// NET_QueryRooms / NET_CreateRoom
//
// The lobby's room list, and a new room, over the chosen transport.
export function NET_QueryRooms(serverUrl: string): Promise<unknown> {
  if (_NET_ServerUsesWebSocket(serverUrl)) {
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

function _NET_CreateRoomOnce(
  serverUrl: string,
  config: net_room_config_t,
): Promise<unknown> {
  if (_NET_ServerUsesWebSocket(serverUrl)) {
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

// Where NET_CreateRoom gets a Turnstile token; tests replace it
let net_turnstile_token_override: net_browser_transports_t[
  "getTurnstileToken"
] = null;

export function NET_SetTurnstileTokenSource(
  getToken: net_browser_transports_t["getTurnstileToken"],
): void {
  net_turnstile_token_override = getToken !== null ? getToken : null;
}

function _NET_GetTurnstileToken(
  sitekey: string,
  action: string,
): Promise<string> {
  const fn = net_turnstile_token_override ?? _browser.getTurnstileToken;
  if (fn === null) {
    return Promise.reject(new Error("Turnstile verification is not available"));
  }
  return fn(sitekey, action);
}

/** NET_LobbyVerifyError's error: the Turnstile challenge to answer */
export interface net_verify_error_t extends Error {
  turnstile: { sitekey: string; action: string };
}

function _NET_IsVerifyError(e: unknown): e is net_verify_error_t {
  return e !== null && typeof e === "object" && "turnstile" in e &&
    e.turnstile !== undefined;
}

// A lobby that checks room creation answers a first request with
// LOBBY_VERIFY (lobby/turnstile.ts): show the widget, then ask once more
// with its token.
export async function NET_CreateRoom(
  serverUrl: string,
  config: net_room_config_t,
): Promise<unknown> {
  try {
    return await _NET_CreateRoomOnce(serverUrl, config);
  } catch (error) {
    if (_NET_IsVerifyError(error) === false) throw error;
    const token = await _NET_GetTurnstileToken(
      error.turnstile.sitekey,
      error.turnstile.action,
    );

    try {
      return await _NET_CreateRoomOnce(serverUrl, {
        ...config,
        turnstile: token,
      });
    } catch (retryError) {
      // The lobby refused the token it asked for
      if (_NET_IsVerifyError(retryError)) {
        throw new Error("Verification failed. Try again.");
      }
      throw retryError;
    }
  }
}

/**
 * The error for a LOBBY_VERIFY reply to a room request: its `turnstile` is
 * { sitekey, action }, for NET_CreateRoom.
 */
export function NET_LobbyVerifyError(
  data: Uint8Array,
): net_verify_error_t | Error {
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

  const error: net_verify_error_t = Object.assign(
    new Error("Verification required"),
    { turnstile: { sitekey: challenge.sitekey, action: challenge.action } },
  );
  return error;
}

/**
 * The connect address that joins room roomId through the lobby (which
 * re-creates a room that has expired). The result is quoted into a `connect`
 * command, so the lobby is checked and the room id encoded: null when either
 * could end the quoted argument (see Sys_ConnectURL).
 */
export function NET_LobbyJoinURL(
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

  if (_NET_ServerUsesWebSocket(serverUrl)) {
    const ws = _browser.ws;
    if (ws === null) return null;
    return _NET_WebSocketConnectURL(serverUrl, (lobby) => {
      const params = new URLSearchParams();
      params.set("room", String(roomId));
      return ws.serverBase(lobby) + "?" + params.toString();
    });
  }

  return Sys_ConnectURL(serverUrl, roomId, null);
}

/**
 * Web addition: the lobby address for rooms hosted in browsers. Their
 * signalling needs a lobby socket that stays open, which only the WebSocket
 * lobby has, so this is null when the page reaches its lobby over
 * WebTransport.
 */
export function NET_RtcLobbyURL(): string | null {
  if (_browser.ws === null) return null;
  const server = NET_LobbyServer();
  if (server === null || _NET_ServerUsesWebSocket(server) === false) {
    return null;
  }
  return _browser.ws.lobbyURL(server);
}

// NET_CanHostInBrowser / NET_HostRoom
//
// Web addition: host a room in this browser
// (src/platform/browser/net/net_rtclobby.ts). The caller
// starts the listen server; NET_HostRoom registers it with the lobby once its
// map is up.
export function NET_CanHostInBrowser(): boolean {
  return _NET_DriverReady(net_rtcdriverlevel) &&
    _browser.rtc !== null &&
    _browser.rtc.canHost() === true;
}

/**
 * Whether Start Game's Host on starts at "This browser", from its inputs:
 * whether this browser can host, and the page's ?server= (null when absent)
 * and whether the page is local (WS_PageIsLocal). Off localhost with no
 * ?server=, the lobby is the Cloudflare one (lobby/worker/), which can't
 * start rooms on a server, so "Lobby server" would fail there. An empty
 * ?server= counts as absent, as in NET_LobbyServer.
 */
export function NET_ChooseHostInBrowser(
  canHost: boolean,
  server: string | null,
  pageIsLocal: boolean,
): boolean {
  if (canHost === false) return false;
  if (server !== null && server.length > 0) return false;
  return pageIsLocal === false;
}

/** Start Game's first Host on choice: true for "This browser". */
export function NET_DefaultHostInBrowser(): boolean {
  return NET_ChooseHostInBrowser(
    NET_CanHostInBrowser(),
    _NET_PageParam("server"),
    _browser.ws !== null ? _browser.ws.pageIsLocal() : true,
  );
}

export function NET_HostRoom(
  config: net_room_config_t,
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
export function NET_RoomURL(
  serverUrl: string | null,
  room: net_room_t,
): string | null {
  if (serverUrl === null) return null;

  if (_NET_ServerUsesWebSocket(serverUrl)) {
    const ws = _browser.ws;
    if (ws === null) return null;
    return _NET_WebSocketConnectURL(
      serverUrl,
      (lobby) => ws.roomURL(lobby, String(room.id)),
    );
  }

  if (room.port == null) {
    return NET_LobbyJoinURL(serverUrl, room.id);
  }

  return Sys_ConnectURL(serverUrl, null, Number(room.port));
}

export function NET_CheckNewConnections(): qsocket_t | null {
  SetNetTime();

  // SV_CheckForNewClients calls Sys_Error when it gets a connection with no
  // free client slot. Leave connections queued in their driver until a slot
  // frees up (the driver times out ones that wait too long).
  if (NET_HasFreeClientSlot() === false) {
    return null;
  }

  const numdrivers = net_state.net_numdrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (net_drivers[i].initialized === false) {
      continue;
    }
    if (i !== 0 && net_state.listening === false) {
      continue;
    }
    const ret = net_drivers[i].CheckNewConnections();
    if (ret != null) {
      NET_FakeForget(ret); // a pooled qsocket that was once a client's
      return ret;
    }
  }

  return null;
}

function NET_HasFreeClientSlot(): boolean {
  const svs = server_context.svs;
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

export function NET_Close(sock: qsocket_t | null): void {
  if (!sock) {
    return;
  }

  if (sock.disconnected) {
    return;
  }

  SetNetTime();

  // delayed sends, the clc_disconnect among them, go before the close
  if (net_fake_sock === sock) NET_FakeFlush(true);
  NET_FakeForget(sock);

  // call the driver_Close function
  net_drivers[sock.driver].Close(sock);

  NET_FreeQSocket(sock);
}

/**
 * If there is a complete message, return it in net_message
 *
 * returns 0 if no data is waiting
 * returns 1 if a message was received
 * returns 2 if an unreliable message was received
 * returns -1 if connection is invalid
 */
export function NET_GetMessage(sock: qsocket_t | null): NetReceived {
  if (!sock) {
    return -1;
  }

  if (sock.disconnected) {
    Con_Printf("NET_GetMessage: disconnected socket\n");
    return -1;
  }

  SetNetTime();

  const faked = NET_Faked(sock);
  const ret = faked ?
    NET_FakeGetMessage(sock) :
    net_drivers[sock.driver].QGetMessage(sock);

  // Web-only: remember that the connection died, so CL_Disconnect can tell
  // a lost connection (reconnect) from a deliberate disconnect.
  if (ret === -1) {
    sock.lost = true;
  }

  // see if this connection has timed out
  if (ret === 0 && sock.driver) {
    if (net_state.net_time - sock.lastMessageTime > net_messagetimeout.value) {
      sock.lost = true;
      NET_Close(sock);
      return -1;
    }
  }

  if (ret > 0) {
    if (sock.driver) {
      sock.lastMessageTime = net_state.net_time;
      // a faked socket's were counted as the driver handed them over
      if (faked === false) {
        NET_DiagIncoming(sock, ret, net_message.cursize);
      }
      if (ret === 1) {
        net_counts.messagesReceived++;
      } else if (ret === 2) {
        net_counts.unreliableMessagesReceived++;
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
 */
export function NET_SendMessage(
  sock: qsocket_t | null,
  data: SizeBufLike,
): NetSent {
  if (!sock) {
    return -1;
  }

  if (sock.disconnected) {
    Con_Printf("NET_SendMessage: disconnected socket\n");
    return -1;
  }

  SetNetTime();
  const r = NET_Faked(sock) ?
    NET_FakeSend(sock, data, true) :
    net_drivers[sock.driver].QSendMessage(sock, data);
  if (r === -1 && NET_ConnectionDead(sock) === true) {
    sock.lost = true; // web-only, see NET_GetMessage
  }
  if (r === 1 && sock.driver) net_counts.messagesSent++;
  if (r === 1) NET_DiagSent(sock, true, data.cursize);

  return r;
}

/**
 * `sequenced`, with `tag`, is for a sender that records the message's transport
 * sequence: it is only called when the fake cvars delay the message, as the
 * driver otherwise numbers it now, with sock.sendSequence.
 */
export function NET_SendUnreliableMessage(
  sock: qsocket_t | null,
  data: SizeBufLike,
  tag = -1,
  sequenced: net_sequenced_t | null = null,
): NetSent {
  if (!sock) {
    return -1;
  }

  if (sock.disconnected) {
    Con_Printf("NET_SendMessage: disconnected socket\n");
    return -1;
  }

  SetNetTime();
  const r = NET_Faked(sock) ?
    NET_FakeSend(sock, data, false, tag, sequenced) :
    net_drivers[sock.driver].SendUnreliableMessage(sock, data);
  if (r === -1 && NET_ConnectionDead(sock) === true) {
    sock.lost = true; // web-only, see NET_GetMessage
  }
  if (r === 1 && sock.driver) net_counts.unreliableMessagesSent++;
  if (r === 1) NET_DiagSent(sock, false, data.cursize);

  return r;
}

/**
 * Returns true or false if the given qsocket can currently accept a
 * message to be transmitted.
 */
export function NET_CanSendMessage(sock: qsocket_t | null): boolean {
  if (!sock) {
    return false;
  }

  if (sock.disconnected) {
    return false;
  }

  SetNetTime();

  let r = net_drivers[sock.driver].CanSendMessage(sock);
  if (NET_Faked(sock)) {
    NET_FakeFlush(false);
    r = r && net_fake_out!.fit(NET_MAXMESSAGE) !== -1;
  }

  return r;
}

/**
 * Returns true or false if the given qsocket can currently accept an
 * unreliable message to be transmitted.
 */
export function NET_CanSendUnreliableMessage(
  sock: qsocket_t | null,
): boolean {
  if (!sock) {
    return false;
  }

  if (sock.disconnected) {
    return false;
  }

  SetNetTime();

  const r = net_drivers[sock.driver].CanSendUnreliableMessage(sock);

  return r;
}

/** This is a reliable *blocking* send to all attached clients. */
export function NET_SendToAll(data: SizeBufLike, blocktime: number): number {
  const start = Sys_FloatTime();
  let count = 0;
  // The C leaves these uninitialized, so a slot with no netconnection,
  // which the first loop skips, holds whatever was on the stack. Starting
  // at false made the second loop wait on empty slots until blocktime ran
  // out (5 s in Host_ShutdownServer) whenever a remote client was
  // connected. True means "nothing to send", which is what an empty slot
  // needs.
  const state1 = new Array(MAX_SCOREBOARD).fill(true);
  const state2 = new Array(MAX_SCOREBOARD).fill(true);
  const svs = server_context.svs;
  // clients is empty until the server allocates its client slots
  if (svs === null || svs.clients.length === 0) return 0;
  const clients = svs.clients;

  for (let i = 0; i < svs.maxclients; i++) {
    const client = clients[i];
    if (!client.netconnection) {
      continue;
    }
    if (client.active) {
      if (client.netconnection.driver === 0) {
        NET_SendMessage(client.netconnection, data);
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
        if (NET_CanSendMessage(client.netconnection)) {
          state1[i] = true;
          NET_SendMessage(client.netconnection, data);
        } else {
          NET_GetMessage(client.netconnection);
        }

        count++;
        continue;
      }

      if (!state2[i]) {
        if (NET_CanSendMessage(client.netconnection)) {
          state2[i] = true;
        } else {
          NET_GetMessage(client.netconnection);
        }

        count++;
        continue;
      }
    }

    if ((Sys_FloatTime() - start) > blocktime) {
      break;
    }
  }

  return count;
}

/**
 * net_dgrm.c's NET_Stats_f, for the counters this port has: it has no
 * datagram driver, so no packet counts and no per-socket report.
 */
function NET_Stats_f(): void {
  const c = net_counts;
  Con_Printf("unreliable messages sent   = %i\n", c.unreliableMessagesSent);
  Con_Printf("unreliable messages recv   = %i\n", c.unreliableMessagesReceived);
  Con_Printf("reliable messages sent     = %i\n", c.messagesSent);
  Con_Printf("reliable messages received = %i\n", c.messagesReceived);
  Con_Printf("fake loss dropped sent     = %i\n", c.fakeDroppedSent);
  Con_Printf("fake loss dropped recv     = %i\n", c.fakeDroppedReceived);
}

export function NET_Init(): void {
  let i = COM_CheckParm("-port");
  if (i === 0) {
    i = COM_CheckParm("-udpport");
  }
  if (i === 0) {
    i = COM_CheckParm("-ipxport");
  }

  if (i !== 0) {
    if (i < com_args_state.com_argc - 1) {
      net_state.DEFAULTnet_hostport = Q_atoi(com_args_state.com_argv[i + 1]);
    } else {
      Sys_Error("NET_Init: you must specify a number after -port");
    }
  }

  net_state.net_hostport = net_state.DEFAULTnet_hostport;

  if (COM_CheckParm("-listen")) {
    net_state.listening = true;
  }

  net_state.net_numsockets = server_context.svs !== null ?
    server_context.svs.maxclientslimit :
    1;
  // non-dedicated, add one more for client
  net_state.net_numsockets++;

  SetNetTime();

  // allocate space for network message buffer
  SZ_Alloc(net_message, NET_MAXMESSAGE);

  // Share the canonical net_message with common.ts (MSG_Read* functions)
  msg_state.net_message = net_message;

  Cvar_RegisterVariable(net_messagetimeout);
  Cvar_RegisterVariable(hostname);
  Cvar_RegisterVariable(net_fakelag);
  Cvar_RegisterVariable(net_fakejitter);
  Cvar_RegisterVariable(net_fakeloss);
  Cvar_RegisterVariable(net_fakeseed);
  Cvar_RegisterVariable(showpackets);
  Cvar_RegisterVariable(showdrop);

  Cmd_AddCommand("slist", NET_Slist_f);
  Cmd_AddCommand("listen", NET_Listen_f);
  Cmd_AddCommand("maxplayers", MaxPlayers_f);
  Cmd_AddCommand("port", NET_Port_f);
  Cmd_AddCommand("net_stats", NET_Stats_f);

  // Set up the loopback driver (driver 0) for single-player
  net_wtdriverlevel = -1;
  net_wsdriverlevel = -1;
  net_rtcdriverlevel = -1;
  net_state.net_numdrivers = 1;
  net_drivers[0] = net_localdriver !== null ? net_localdriver : {
    name: "Loopback",
    initialized: false,
    Init: Loop_Init,
    Listen: Loop_Listen,
    SearchForHosts: Loop_SearchForHosts,
    Connect: Loop_Connect,
    CheckNewConnections: Loop_CheckNewConnections,
    QGetMessage: Loop_GetMessage,
    QSendMessage: Loop_SendMessage,
    SendUnreliableMessage: Loop_SendUnreliableMessage,
    CanSendMessage: Loop_CanSendMessage,
    CanSendUnreliableMessage: Loop_CanSendUnreliableMessage,
    Close: Loop_Close,
    Shutdown: Loop_Shutdown,
  };

  // Browser remote transports (registered by src/app/main.ts via net_browser.ts)
  if (_browser.wt !== null && _browser.wt.available() === true) {
    const d = net_state.net_numdrivers;
    net_state.net_numdrivers = d + 1;
    net_drivers[d] = _browser.wt.driver;
    net_wtdriverlevel = d;
  }

  if (_browser.ws !== null && _browser.ws.available() === true) {
    const d = net_state.net_numdrivers;
    net_state.net_numdrivers = d + 1;
    net_drivers[d] = _browser.ws.driver;
    net_wsdriverlevel = d;
  }

  if (_browser.rtc !== null && _browser.rtc.available() === true) {
    const d = net_state.net_numdrivers;
    net_state.net_numdrivers = d + 1;
    net_drivers[d] = _browser.rtc.driver;
    net_rtcdriverlevel = d;
    _browser.rtc.initLobby(NET_RtcLobbyURL, () => net_state.listening);
  }

  // initialize all the drivers
  const numdrivers = net_state.net_numdrivers;
  for (let d = 0; d < numdrivers; d++) {
    const driver = net_drivers[d];
    if (driver.Init(d) === false) {
      continue;
    }
    driver.initialized = true;
    if (net_state.listening) {
      driver.Listen(true);
    }
  }

  Con_Printf("NET_Init complete\n");
}

export function NET_Shutdown(): void {
  SetNetTime();

  // newest first, as C's list is
  for (const sock of [...net_state.net_activeSockets].reverse()) {
    NET_Close(sock);
  }

  // shutdown the drivers
  const numdrivers = net_state.net_numdrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (net_drivers[i].initialized === true) {
      net_drivers[i].Shutdown();
      net_drivers[i].initialized = false;
    }
  }
}

export function NET_Poll(): void {
  SetNetTime();

  NET_FakeFlush(false);

  if (slistSendTime <= net_state.net_time) Slist_Send();
  if (slistPollTime <= net_state.net_time) Slist_Poll();
}

NET_RegisterPort({
  conPrintf: Con_Printf,
  conDPrintf: Con_DPrintf,
  newQSocket: NET_NewQSocket,
  freeQSocket: NET_FreeQSocket,
  quietConnect: NET_QuietConnect,
  lobbyVerifyError: NET_LobbyVerifyError,
  setTransportUnreachable: NET_SetTransportUnreachable,
  webSocketFallbackAvailable: NET_WebSocketFallbackAvailable,
  cvarSet: Cvar_Set,
});

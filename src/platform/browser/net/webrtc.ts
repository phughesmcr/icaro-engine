/// <reference lib="dom" />
// Origin: Icaro
// WebRTC network driver for browser-hosted rooms
// New module: a player's tab hosts a listen server and
// other players join it peer to peer over RTCDataChannels. The design is
// docs/design/browser-hosted-rooms.md (added with the design PR, #195).
//
// One driver serves both roles:
//   - client: rtcConnect( 'rtc:<ROOMCODE>' ) offers a peer connection to the
//     room's host and runs the usual ICARO hello on it.
//   - host: while listening, each offer from a joiner gets a peer connection;
//     a valid hello gets a qsocket, which rtcCheckNewConnections hands to
//     svCheckForNewClients like any network client.
//
// Each peer connection carries two data channels:
//   'reliable'    ordered, reliable: the hello, its reply, and qSendMessage
//   'unreliable'  ordered: false, maxRetransmits: 0: sendUnreliableMessage
// The joiner creates both. One channel message is one packet, with no length
// prefix since SCTP keeps message boundaries: the hello and reply are
// websocket.ts's, and every later message is
// [magic:u8][sequence:u32le][ack:u32le][quake payload] (see
// src/net/framing.ts).
//
// Signalling is injected, so this driver knows nothing of the lobby:
//   rtcSetSignaller( {
//     send( to, kind, data ),   // kind: 'offer' | 'answer' | 'candidate'
//     iceServers(),             // optional: RTCIceServer[] or a Promise of one
//     iceLifetimeMs(),          // optional: how long a joiner's last, or null
//     renewIce( code ),         // optional: a Promise of a joiner's fresh ones
//     join( code ),             // optional: before a joiner's offer; resolves
//                               // to a session, or rejects (error.lobby: shown)
//     leave( session )          // optional: the joiner's connect is over
//   } )
//   rtcHandleSignal( from, kind, data )  // every signal the lobby relays here
// A joiner addresses the host by room code, and the lobby presents the host's
// signals to the joiner with from = that room code. The host addresses each
// joiner by the id the lobby gives it. offer and answer data is
// { type, sdp }; candidate data is an RTCIceCandidateInit.
//
// ICE restart: a connected joiner restarts ICE (RTCPeerConnection.restartIce)
// when its connection is disconnected or fails, and after renewing TURN
// credentials, before the old ones expire. The lobby socket is gone by then,
// so the offer, answer and candidates cross the open reliable channel as
// string messages (game packets are binary): { kind, id, data }. The channels,
// the socket and queued reliable messages are untouched. It needs a path that
// still carries data: on a dead one the offer never arrives and the
// connection closes as before.
//
// Peers are untrusted: offers are ignored unless listening, handshaking peers
// are capped (past the cap a new offer evicts the oldest), a peer that sends
// no hello in time is dropped, and channel messages and queues are capped as
// in the server drivers.
//
// The host's own tab-close handling and the listen-server rules are not here
// (design, "Listen-server rules").
//
// A room whose server runs in a Worker
// splits the host's side at the data channel, since a Worker has no
// RTCPeerConnection. The page, with rtcSetHostRelay, keeps each joiner's
// peer connection, signalling, ICE restart, hello timeout and closing drain,
// and hands its channels' messages to the relay. The Worker, with
// rtcInit(level, false), takes each joiner through rtcAdoptPeer and runs
// the rest over channel proxies (RTCChannelLike, rtc_relay.ts): the hello,
// its socket and reply, the packet sequence and the sends. The page learns
// of the accept from the reply it relays, and keeps the in-band restart
// signals that follow it.

import type { JoinStep } from "../../../net/framing.ts";
import {
  ConnectTimeoutError,
  NetClosingSet,
  NetConnectAttempt,
  netFailConnect,
  netWithTimeout,
} from "../../../net/connect.ts";
import {
  HANDSHAKE_ACCEPT,
  HANDSHAKE_REJECT,
  NET_MAX_PACKET_BYTES,
  NET_MAXMESSAGE,
  NET_PACKET_HEADER_BYTES,
  netMessage,
  type NetPort,
  netPort,
  type NetReceived,
  type NetSent,
  type QSocket,
  type SizeBufLike,
} from "../../../net/framing.ts";
import {
  MAX_PENDING_BYTES_SERVER,
  MAX_PENDING_MESSAGES_CLIENT,
  MAX_PENDING_MESSAGES_SERVER,
  MAX_QUEUED_UNRELIABLE_CLIENT,
  MAX_UNRELIABLE_RUN_SERVER,
  netChannelBuildHandshakeReply,
  netChannelBuildHello,
  netChannelEnsureSequencer,
  netChannelInitSocketSequence,
  netChannelParseHandshakeReply,
  NetChannelSequencer,
  netChannelValidateClientHello,
  netSecretPending,
  type PendingPacket,
} from "../../../net/channel.ts";
import { netResumeRoom, netResumeSecret } from "../../../net/resume_secret.ts";
import { rtcRoomCertificate } from "./room_certificate.ts";

/** A signal's kind (see the header) */
type RTCSignalKind = "offer" | "answer" | "candidate";

/** The signaller rtcSetSignaller installs (see the header) */
export interface RTCSignaller {
  send(to: string, kind: RTCSignalKind, data: unknown): void;
  iceServers?(): RTCIceServer[] | Promise<RTCIceServer[]>;
  /** how long the servers iceServers() gives a joiner last; null: forever */
  iceLifetimeMs?(): number | null;
  /** a connected joiner's fresh ICE servers for room `code` */
  renewIce?(code: string): Promise<RTCIceServer[]>;
  /** throws if room `code`, just joined, runs content this page doesn't */
  checkContent?(code: string): void;
  /** resolves to a session that leave() takes */
  join?(code: string): Promise<unknown>;
  leave?(session: unknown): void;
}

/**
 * An Error a signaller rejects with. lobby: its message is for the player;
 * roomGone: the room no longer exists; roomAway: its code is held for a host
 * that may be back. The lobby (rtc_lobby.ts) also sets turnstile and cancelled for its own callers.
 */
export interface RTCLobbyError extends Error {
  lobby?: boolean;
  roomGone?: boolean;
  roomAway?: boolean;
  cancelled?: boolean;
  turnstile?: { sitekey: string; action: string };
  /** where a join failed; none on an error with its own remedy */
  step?: JoinStep;
}

/**
 * A relayed signal's data: parsed JSON from an untrusted peer, so every field
 * is checked before use (arrays are objects here too)
 */
type RTCSignalData =
  | string
  | number
  | boolean
  | null
  | undefined
  | { readonly [key: string]: unknown };

/** An offer or answer that passed _rtcValidDescription */
interface RTCDescription {
  readonly [key: string]: unknown;
  type: RTCSdpType;
  sdp: string;
}

/** What the send functions read of a sizebuf_t */
type RTCMessage = Pick<SizeBufLike, "data" | "cursize">;

const conPrintf = (...args: Parameters<NetPort["conPrintf"]>) =>
  netPort.conPrintf(...args);
const conDPrintf = (...args: Parameters<NetPort["conDPrintf"]>) =>
  netPort.conDPrintf(...args);
const szClear = (buf: SizeBufLike) => netPort.szClear(buf);
const szWrite = (buf: SizeBufLike, data: Uint8Array, len: number) =>
  netPort.szWrite(buf, data, len);
const clrGiveUp = (reason: string) => netPort.giveUpReconnect(reason);
const netNewQSocket = (
  driver: number,
  pending?: number,
  secret?: Uint8Array | null,
) => netPort.newQSocket(driver, pending, secret);
const netFreeQSocket = (sock: QSocket) => netPort.freeQSocket(sock);
const netQuietConnect = () => netPort.quietConnect();
const mClearReturnOnError = () => netPort.clearReturnOnError();

let rtcInitialized = false;
let rtcListening = false;

// This driver's index in netDrivers (net_dgrm.c's myDriverLevel)
let rtcDriverlevel = -1;

let rtcSignaller: RTCSignaller | null = null;

export const RTC_CHANNEL_RELIABLE = "reliable";
export const RTC_CHANNEL_UNRELIABLE = "unreliable";

// Timeouts, as in the WebSocket drivers. The connect deadline is shorter than
// clEstablishConnection's 60 s so a connect never completes after its caller
// gave up.
let RTC_CONNECT_TIMEOUT_MS = 25000;
// Joiner: the wait for the reply to its hello, within the connect deadline
let RTC_HANDSHAKE_TIMEOUT_MS = 10000;
// Host: from a joiner's offer to its hello. It matches the joiner's connect
// deadline, so this deadline never drops a joiner that is still trying: that
// deadline started before the offer was sent, so it ends first. ICE through a
// TURN relay on a poor network can take most of it.
let RTC_HOST_HELLO_TIMEOUT_MS = RTC_CONNECT_TIMEOUT_MS;
// Host: from the reliable channel's arrival to the hello, within the deadline
// above. A joiner sends its hello as soon as the channel opens, so only a
// peer that stalls on purpose (or has gone) needs more than a round trip.
let RTC_HOST_OPEN_HELLO_TIMEOUT_MS = 5000;
let RTC_PENDING_ACCEPT_TIMEOUT_MS = 30000;
let RTC_CLOSE_FLUSH_MS = 1000;
const RTC_CLOSE_POLL_MS = 20;

// ICE restart. A joiner restarts if still disconnected after the first;
// either end gives a failed connection the second to come back before closing
// it, which also bounds the wait for a restart's answer. The host ignores
// restarts closer together than the third, and a joiner whose renewal fails
// tries again after the fourth.
let RTC_ICE_DISCONNECT_MS = 3000;
let RTC_ICE_RESTART_TIMEOUT_MS = 10000;
let RTC_ICE_RESTART_MIN_MS = 2000;
let RTC_ICE_RETRY_MS = 60000;
// A joiner renews its TURN credentials this far through their life
const RTC_ICE_RENEW_FRACTION = 0.5;

// Host: peer connections that have offered but not yet been accepted. Each
// offer costs a peer connection, so they are capped; past the cap a new offer
// evicts the oldest, so joiners that stall can't lock real ones out. A full
// room's worth, so friends who all open the link at once get in.
const RTC_MAX_HANDSHAKING = 16; // MAX_SERVER_CLIENTS

// Remote candidates accepted per peer connection, queued (before the remote
// description is set) or added. A real browser trickles a handful.
const RTC_MAX_CANDIDATES = 64;
const RTC_MAX_SDP_BYTES = 64 * 1024;
const RTC_MAX_CANDIDATE_BYTES = 1024;
// In-band signals: one's length, and how many per restart
const RTC_MAX_CONTROL_LENGTH = RTC_MAX_SDP_BYTES + 1024;
const RTC_MAX_CONTROLS = 2 * RTC_MAX_CANDIDATES;

// Inbound queue. A data channel can't be paused, so a peer that stops reading
// (a hidden tab) bounds its unreliable messages (the newest
// MAX_QUEUED_UNRELIABLE_CLIENT on a guest, runs of MAX_UNRELIABLE_RUN_SERVER
// on a host); past this many queued messages
// the connection is dropped. Host and client values follow
// the WebSocket server and client drivers.
const RTC_MAX_PENDING_MESSAGES_HOST = MAX_PENDING_MESSAGES_SERVER;
const RTC_MAX_PENDING_MESSAGES_CLIENT = MAX_PENDING_MESSAGES_CLIENT;

// Outbound backpressure, in bytes a channel has queued but not yet handed to
// SCTP. Unreliable messages are dropped past the first limit,
// rtcCanSendMessage reports false past the second, and past the third the
// connection is treated as dead.
const RTC_MAX_UNRELIABLE_BUFFERED = 16 * 1024;
const RTC_MAX_RELIABLE_BUFFERED = 256 * 1024;
const RTC_HARD_BUFFERED = 1024 * 1024;

// Largest unreliable packet, header included. A data-channel message bigger
// than the path MTU (about 1,200 bytes of payload after DTLS and SCTP) is
// fragmented, and losing one fragment loses it all, so larger ones go on the
// reliable channel instead.
const RTC_MAX_UNRELIABLE_BYTES = 1200;

// What the host tells svClientDatagramSize a joiner can take: the largest
// payload that still fits RTC_MAX_UNRELIABLE_BYTES with its header.
// svClientDatagramSize clamps it to MAX_DATAGRAM_ID (1024) at least.
const RTC_HOST_MAXDATAGRAM = RTC_MAX_UNRELIABLE_BYTES - NET_PACKET_HEADER_BYTES;

// Room codes the client accepts in rtc:<code>
const RTC_ROOM_CODE = /^[A-Za-z0-9_-]{1,32}$/;

// Host: every peer by the lobby's id for it (handshaking or connected)
const rtcPeers = new Map<string, RTCConnection>();
// Host: sockets that passed the hello, waiting for rtcCheckNewConnections
const rtcPending: QSocket[] = [];
// Every connection that has a qsocket, both roles
const rtcConnections = new Map<QSocket, RTCConnection>(); // NetSocket -> RTCConnection
// Client: the connection being made or in use (one at a time)
let rtcClient: RTCConnection | null = null;
let rtcAttempt: RTCConnectAttempt | null = null;
// Counts rtcAbortConnect, for a connect that has no attempt yet
let rtcAborts = 0;

// Closed client connections whose close has not finished, and the
// rtcConnect calls waiting for them (see NetClosingSet)
const rtcClosing = new NetClosingSet<RTCConnection>();

let rtcNextPeer = 1;

/**
 * What a connection uses of an RTCDataChannel: the browser's own, or in a
 * server Worker a proxy of one on the page (rtc_relay.ts).
 */
export interface RTCChannelLike {
  readonly label: string;
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  binaryType: BinaryType;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onopen: ((event: Event) => void) | null;
  onclose: ((event: Event) => void) | null;
  onerror: ((event: RTCErrorEvent) => void) | null;
}

/** The page's side of one joiner, for the relay: its channels, out. */
export interface RTCRelayLink {
  /**
   * Sends on a channel; the channel's bufferedAmount after, or -1 when it
   * isn't open or the send threw.
   */
  send(reliable: boolean, data: string | Uint8Array<ArrayBuffer>): number;
  /** Closes the joiner's connection, after what was sent drains. */
  close(): void;
}

/** The relay's side of one joiner, for the page: its channels, in. */
interface RTCRelayPeer {
  /** A channel is open. */
  opened(reliable: boolean): void;
  /** A message the joiner sent: an ArrayBuffer, or a string. */
  message(reliable: boolean, data: unknown): void;
  /** A channel's buffer went below its low mark. */
  drained(reliable: boolean, bufferedAmount: number): void;
  /** The connection is gone; nothing more comes for it. */
  closed(): void;
}

/** Takes the page's joiners to a server in a Worker (rtcSetHostRelay). */
export interface RTCHostRelay {
  /** `peerKey`: what rtcRefuse knows a returning browser by, or null. */
  join(
    address: string,
    link: RTCRelayLink,
    peerKey: string | null,
  ): RTCRelayPeer;
}

let rtcRelay: RTCHostRelay | null = null;

/** Why a joiner `kick` removed is refused, and the joiner stops retrying. */
const RTC_REMOVED_REASON = "The host removed you";

// Joiners this room's host kicked, by peerKey, until its server shuts down
const rtcRefused = new Set<string>();
/** Secrets of kicked players who had no connection (kept per room, never logged) */
let rtcRefusedSecrets: Uint8Array[] = [];

/** A joiner a server in a Worker took from the page (rtcAdoptPeer). */
export interface RTCAdoptedPeer {
  /** One of its channels, as the page's ondatachannel took it. */
  attach(channel: RTCChannelLike): void;
}

// Outgoing packet scratch: [header:9][payload]. RTCDataChannel.send copies an
// ArrayBufferView's bytes before it returns, so one buffer serves every send.
const rtcSendbuf = new Uint8Array(NET_PACKET_HEADER_BYTES + NET_MAXMESSAGE);
const rtcSendview = new DataView(rtcSendbuf.buffer);

class RTCConnection {
  declare role: "host" | "client";
  declare remoteId: string;
  declare address: string;
  declare pc: RTCPeerConnection | null;
  declare reliable: RTCChannelLike | null;
  declare unreliable: RTCChannelLike | null;
  declare remoteDescriptionSet: boolean;
  declare earlyCandidates: RTCIceCandidateInit[];
  declare candidateCount: number;
  declare accepted: boolean;
  /** client: the host's answer has arrived */
  declare answered: boolean;
  declare answerWaiter: {
    resolve: () => void;
    reject: (error: Error) => void;
    received: boolean;
  } | null;
  declare openWaiter: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null;
  declare replyResolve: ((payload: Uint8Array | null) => void) | null;
  declare connected: boolean;
  /** null, or why the connection failed */
  declare error: unknown;
  declare sock: QSocket | null;
  declare sequencer: NetChannelSequencer;
  declare pendingMessages: PendingPacket[];
  declare closing: boolean;
  declare closeFinished: boolean;
  declare dead: boolean;
  declare closeDeadline: number;
  declare closeTimer: ReturnType<typeof setTimeout> | null;
  declare handshakeTimer: ReturnType<typeof setTimeout> | null;
  /** host: when the wait for the hello ends at the latest (performance.now) */
  declare handshakeDeadline: number;
  /** host on a relaying page: the hello went to the server Worker */
  declare helloRelayed: boolean;
  declare pendingAcceptTimer: ReturnType<typeof setTimeout> | null;
  declare oversizedLogged: boolean;
  declare oversizedSendLogged: boolean;
  /** a restart is under way */
  declare restartPending: boolean;
  /** joiner: the latest restart offer's id */
  declare restartId: number;
  /** host: when it last took a restart offer */
  declare restartAt: number;
  /** in-band signals received since the last restart */
  declare controlCount: number;
  /** joiner: how long its TURN credentials last */
  declare iceLifetimeMs: number | null;
  declare restartTimer: ReturnType<typeof setTimeout> | null;
  declare disconnectTimer: ReturnType<typeof setTimeout> | null;
  declare failTimer: ReturnType<typeof setTimeout> | null;
  declare renewTimer: ReturnType<typeof setTimeout> | null;
  /** host on a page whose server is in a Worker: where its messages go */
  declare relayPeer: RTCRelayPeer | null;
  /** host in a server Worker (rtcAdoptPeer): its channels are proxies */
  declare adopted: boolean;
  /** host: the joiner's certificate fingerprint, from its offer */
  declare peerKey: string | null;
  /** joiner: this room's certificate (room_certificate.ts) */
  declare certificate: RTCCertificate | null;

  constructor(role: "host" | "client", remoteId: string, address: string) {
    this.role = role; // 'host' or 'client'
    this.peerKey = null;
    this.certificate = null;
    this.remoteId = remoteId; // signalling id of the other end
    this.address = address;
    this.pc = null;
    this.reliable = null;
    this.unreliable = null;

    // Signalling
    this.remoteDescriptionSet = false;
    this.earlyCandidates = [];
    this.candidateCount = 0;

    // Handshake
    this.accepted = false; // hello and reply done
    this.answered = false;
    this.answerWaiter = null; // client: waiting for the host's answer
    this.openWaiter = null; // client: waiting for the reliable channel
    this.replyResolve = null; // client: waiting for the handshake reply

    this.connected = false;
    this.error = null;
    this.sock = null;
    this.sequencer = new NetChannelSequencer({
      maxPendingMessages: role === "host" ?
        RTC_MAX_PENDING_MESSAGES_HOST :
        RTC_MAX_PENDING_MESSAGES_CLIENT,
      // Only a host: a guest reads the server's 64 KB messages
      maxPendingBytes: role === "host" ? MAX_PENDING_BYTES_SERVER : 0,
      // A host keeps its guest's moves; a guest every update, with its events
      maxUnreliableRun: role === "host" ? MAX_UNRELIABLE_RUN_SERVER : 0,
      maxQueuedUnreliable: role === "host" ? 0 : MAX_QUEUED_UNRELIABLE_CLIENT,
    });
    this.pendingMessages = this.sequencer.pendingMessages;

    // Close
    this.closing = false;
    this.closeFinished = false;
    this.dead = false; // the transport is gone
    this.closeDeadline = 0;
    this.closeTimer = null;
    this.handshakeTimer = null;
    this.handshakeDeadline = Infinity;
    this.helloRelayed = false;
    this.pendingAcceptTimer = null;

    this.oversizedLogged = false;
    this.oversizedSendLogged = false;

    // ICE restart
    this.restartPending = false;
    this.restartId = 0;
    this.restartAt = -Infinity;
    this.controlCount = 0;
    this.iceLifetimeMs = null;
    this.restartTimer = null;
    this.disconnectTimer = null;
    this.failTimer = null;
    this.renewTimer = null;
    this.relayPeer = null;
    this.adopted = false;
  }
}

/** sock's connection (C: void *driverdata), null once it has closed */
function _rtcConnection(sock: QSocket): RTCConnection | null {
  return sock.driverdata as RTCConnection | null;
}

// Configuration
export function rtcSetTimeouts(
  {
    connectMs,
    handshakeMs,
    hostHelloMs,
    openHelloMs,
    pendingAcceptMs,
    closeFlushMs,
    iceDisconnectMs,
    iceRestartMs,
    iceRestartMinMs,
    iceRetryMs,
  }: {
    iceDisconnectMs?: number;
    iceRestartMs?: number;
    iceRestartMinMs?: number;
    iceRetryMs?: number;
    connectMs?: number;
    handshakeMs?: number;
    hostHelloMs?: number;
    openHelloMs?: number;
    pendingAcceptMs?: number;
    closeFlushMs?: number;
  } = {},
): void {
  if (connectMs !== undefined && connectMs > 0) {
    RTC_CONNECT_TIMEOUT_MS = connectMs;
  }
  if (handshakeMs !== undefined && handshakeMs > 0) {
    RTC_HANDSHAKE_TIMEOUT_MS = handshakeMs;
  }
  if (hostHelloMs !== undefined && hostHelloMs > 0) {
    RTC_HOST_HELLO_TIMEOUT_MS = hostHelloMs;
  }
  if (openHelloMs !== undefined && openHelloMs > 0) {
    RTC_HOST_OPEN_HELLO_TIMEOUT_MS = openHelloMs;
  }
  if (pendingAcceptMs !== undefined && pendingAcceptMs > 0) {
    RTC_PENDING_ACCEPT_TIMEOUT_MS = pendingAcceptMs;
  }
  if (closeFlushMs !== undefined && closeFlushMs > 0) {
    RTC_CLOSE_FLUSH_MS = closeFlushMs;
  }
  if (iceDisconnectMs !== undefined && iceDisconnectMs > 0) {
    RTC_ICE_DISCONNECT_MS = iceDisconnectMs;
  }
  if (iceRestartMs !== undefined && iceRestartMs > 0) {
    RTC_ICE_RESTART_TIMEOUT_MS = iceRestartMs;
  }
  if (iceRestartMinMs !== undefined && iceRestartMinMs > 0) {
    RTC_ICE_RESTART_MIN_MS = iceRestartMinMs;
  }
  if (iceRetryMs !== undefined && iceRetryMs > 0) {
    RTC_ICE_RETRY_MS = iceRetryMs;
  }
}

export function rtcSetSignaller(
  signaller: RTCSignaller | null | undefined,
): void {
  rtcSignaller = signaller !== null && signaller !== undefined ?
    signaller :
    null;
}

/** True for an rtc:<code> address, which netConnect hands to this driver. */
export function rtcIsRoomAddress(host: string | null): host is string {
  return typeof host === "string" && host.length > 4 &&
    host.slice(0, 4).toLowerCase() === "rtc:";
}

/**
 * `peers` false: a server Worker's driver, which has no RTCPeerConnection
 * and takes its joiners from the page (rtcAdoptPeer).
 */
export function rtcInit(level: number, peers = true): boolean {
  if (peers === true && typeof RTCPeerConnection === "undefined") {
    conPrintf("WebRTC not available in this browser\n");
    return false;
  }

  if (
    peers === true && rtcInitialized === false && typeof window !== "undefined"
  ) {
    // Send a clean disconnect when the page is hidden for good (browser only)
    window.addEventListener("pagehide", _onPageHide);
  }

  rtcDriverlevel = level;
  rtcInitialized = true;
  conPrintf("WebRTC driver initialized\n");

  return true;
}

// The client's connection only: closing the host's peers when its tab goes
// is part of the listen-server rules.
function _onPageHide() {
  const conn = rtcClient;
  if (conn === null) return;

  try {
    // No clc_disconnect, which would say the player left on purpose: a reload
    // or a phone putting the page away is a lost transport to the server,
    // which holds the place (sv_holdtime) for it to come back to
    _rtcFinishClose(conn);
  } catch {
    // Ignore errors during shutdown
  }
}

export function rtcShutdown(): void {
  if (rtcAttempt !== null) {
    rtcAttempt.abort(new Error("WebRTC shut down"));
  }

  for (const conn of rtcPeers.values()) _rtcFinishClose(conn);
  for (const conn of rtcConnections.values()) _rtcFinishClose(conn);
  if (rtcClient !== null) _rtcFinishClose(rtcClient);

  for (const sock of rtcPending) {
    sock.driverdata = null;
    netFreeQSocket(sock);
  }

  rtcPending.length = 0;
  rtcPeers.clear();
  rtcConnections.clear();
  rtcClient = null;
  rtcListening = false;
  rtcInitialized = false;
  rtcRefused.clear();
  rtcRefusedSecrets = [];
}

/**
 * Host: refuses this joiner's browser until the room ends. Web addition:
 * WinQuake's kick only drops.
 */
export function rtcRefuse(sock: QSocket): void {
  const conn = _rtcConnection(sock);
  if (conn !== null && conn.peerKey !== null) rtcRefused.add(conn.peerKey);
}

/** The room ended with its server: the next one starts with nobody refused. */
export function rtcForgetRefused(): void {
  rtcRefused.clear();
  rtcRefusedSecrets = [];
}

/** Host: refuses the browser that holds secret (a kicked held player). */
export function rtcRefuseSecret(secret: Uint8Array): void {
  rtcRefusedSecrets.push(secret.slice());
}

/**
 * Host: accept offers while listening. Stopping drops the peers that have not
 * been handed to the server yet; connected players stay.
 */
export function rtcListen(state: boolean): void {
  rtcListening = state === true;
  if (rtcListening === true) return;

  for (const conn of [...rtcPeers.values()]) {
    // a relayed joiner never has a socket here: the Worker's server took it
    // once the page has seen its accept
    const taken = conn.relayPeer !== null ?
      conn.accepted :
      conn.sock !== null && rtcPending.includes(conn.sock) === false;
    if (taken === false) _rtcDropUnaccepted(conn);
  }
}

/**
 * The page of a room whose server runs in a Worker: each joiner's channels
 * go to `relay` from the time their peer connection opens one (null: they
 * stay here, as before).
 */
export function rtcSetHostRelay(relay: RTCHostRelay | null): void {
  rtcRelay = relay;
}

/**
 * A server Worker's driver: a joiner the page's peer connection took, whose
 * channels come as proxies. It needs a valid hello as any other, and isn't
 * taken while not listening. `address` is the page's name for it.
 */
export function rtcAdoptPeer(
  address: string,
  peerKey: string | null = null,
): RTCAdoptedPeer {
  const conn = new RTCConnection("host", address, address);
  conn.adopted = true;
  conn.peerKey = peerKey;
  if (rtcListening === true) {
    const old = rtcPeers.get(address);
    if (old !== undefined) {
      rtcPeers.delete(address);
      if (old.sock !== null) {
        _rtcProtocolError(old, "replaced by a new connection");
      } else _rtcFinishClose(old);
    }
    rtcPeers.set(address, conn);
  } else _rtcFinishClose(conn);
  return {
    attach(channel) {
      const taken = channel.label === RTC_CHANNEL_RELIABLE ?
        conn.reliable :
        channel.label === RTC_CHANNEL_UNRELIABLE ?
        conn.unreliable :
        undefined;
      if (conn.closeFinished === true || taken !== null) {
        try {
          channel.close();
        } catch { /* ignore */ }
        if (conn.closeFinished === false) {
          _rtcProtocolError(conn, "unexpected data channel");
        }
        return;
      }
      _rtcAttachChannel(conn, channel);
    },
  };
}

/** No broadcast discovery: rooms are listed by the lobby */
export function rtcSearchForHosts(_xmit: boolean): void {
}

/** How many of each the driver holds, for tests (rtcGetStatsForTest). */
interface RTCStatsForTest {
  peers: number;
  handshaking: number;
  pending: number;
  connections: number;
  closing: number;
  client: boolean;
}

export function rtcGetStatsForTest(): RTCStatsForTest {
  let handshaking = 0;
  for (const conn of rtcPeers.values()) {
    if (conn.accepted === false) handshaking++;
  }

  return {
    peers: rtcPeers.size,
    handshaking,
    pending: rtcPending.length,
    connections: rtcConnections.size,
    closing: rtcClosing.size,
    client: rtcClient !== null,
  };
}

// Signalling
function _rtcSignal(to: string, kind: RTCSignalKind, data: unknown) {
  if (rtcSignaller === null) return;

  try {
    rtcSignaller.send(to, kind, data);
  } catch (error) {
    conDPrintf(
      "WebRTC: signal to " + to + " failed: " + (error as Error).message +
        "\n",
    );
  }
}

async function _rtcIceServers(): Promise<RTCIceServer[]> {
  if (
    rtcSignaller === null || typeof rtcSignaller.iceServers !== "function"
  ) {
    return [];
  }

  try {
    const servers = await rtcSignaller.iceServers();
    return Array.isArray(servers) ? servers : [];
  } catch {
    return [];
  }
}

function _rtcValidDescription(
  data: RTCSignalData,
  type: "offer" | "answer",
): data is RTCDescription {
  return data !== null && typeof data === "object" && data.type === type &&
    typeof data.sdp === "string" && data.sdp.length <= RTC_MAX_SDP_BYTES;
}

// The offer's certificate fingerprint, which DTLS then holds the joiner to:
// what a returning browser is known by. Null (no line) refuses nobody.
function _rtcPeerKey(offer: RTCDescription): string | null {
  const line = /^a=fingerprint:sha-256 ([0-9A-F:]+)\s*$/im.exec(offer.sdp);
  return line === null ? null : line[1].toUpperCase();
}

// A copy holding only the RTCIceCandidateInit fields, or null if malformed
function _rtcValidCandidate(
  data: RTCSignalData,
): RTCIceCandidateInit | null {
  if (data === null || typeof data !== "object") return null;
  if (
    typeof data.candidate !== "string" ||
    data.candidate.length > RTC_MAX_CANDIDATE_BYTES
  ) return null;

  const sdpMid = typeof data.sdpMid === "string" ? data.sdpMid : null;
  const sdpMLineIndex = Number.isInteger(data.sdpMLineIndex) ?
    data.sdpMLineIndex as number : // Number.isInteger: a number
    null;
  if (sdpMid === null && sdpMLineIndex === null) return null;

  return { candidate: data.candidate, sdpMid, sdpMLineIndex };
}

function _rtcCandidateInit(candidate: RTCIceCandidate): RTCIceCandidateInit {
  if (typeof candidate.toJSON === "function") return candidate.toJSON();
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
  };
}

/**
 * Every signal the lobby relays to this tab. Offers are for the host role;
 * answers, and candidates from the room code, are for the client's connection.
 */
export function rtcHandleSignal(
  from: unknown,
  kind: unknown,
  data: RTCSignalData,
): void {
  if (rtcInitialized === false || typeof from !== "string") return;

  if (kind === "offer") {
    _rtcOnOffer(from, data);
    return;
  }

  const client = rtcClient;

  if (kind === "answer") {
    if (client !== null && client.remoteId === from) {
      _rtcOnAnswer(client, data);
    }
    return;
  }

  if (kind === "candidate") {
    const peer = rtcPeers.get(from);
    if (peer !== undefined) {
      _rtcAddCandidate(peer, data);
      return;
    }

    if (client !== null && client.remoteId === from) {
      _rtcAddCandidate(client, data);
    }
  }
}

function _rtcAddCandidate(conn: RTCConnection, data: RTCSignalData) {
  if (conn.closing === true || conn.dead === true) return;

  const candidate = _rtcValidCandidate(data);
  if (candidate === null) return;
  if (conn.candidateCount >= RTC_MAX_CANDIDATES) return;
  conn.candidateCount++;

  if (conn.remoteDescriptionSet !== true) {
    // addIceCandidate before setRemoteDescription is an error
    conn.earlyCandidates.push(candidate);
    return;
  }

  // The remote description is set, so the peer connection exists
  conn.pc!.addIceCandidate(candidate).catch(() => {});
}

// Called once the peer connection has its remote description
function _rtcFlushCandidates(conn: RTCConnection) {
  conn.remoteDescriptionSet = true;
  const candidates = conn.earlyCandidates;
  conn.earlyCandidates = [];
  for (const candidate of candidates) {
    conn.pc!.addIceCandidate(candidate).catch(() => {});
  }
}

// setConfiguration refuses one that leaves the certificate out
function _rtcConfiguration(
  conn: RTCConnection,
  iceServers: RTCIceServer[],
): RTCConfiguration {
  return conn.certificate === null ?
    { iceServers } :
    { iceServers, certificates: [conn.certificate] };
}

// Peer connection wiring, both roles
function _rtcCreatePeerConnection(
  conn: RTCConnection,
  iceServers: RTCIceServer[],
): RTCPeerConnection {
  const pc = new RTCPeerConnection(_rtcConfiguration(conn, iceServers));
  conn.pc = pc;

  pc.onicecandidate = (event) => {
    if (
      event.candidate === null || event.candidate === undefined ||
      conn.closing === true
    ) return;
    const init = _rtcCandidateInit(event.candidate);
    // After the handshake the joiner has left the lobby
    if (conn.accepted === true) {
      _rtcSendControl(conn, "candidate", conn.restartId, init);
    } else {
      _rtcSignal(conn.remoteId, "candidate", init);
    }
  };

  // 'disconnected' can recover by itself, and a restart may recover 'failed'
  pc.onconnectionstatechange = () => {
    const state = pc.connectionState;
    if (state === "connected") _rtcClearRecovery(conn);
    else if (state === "disconnected") _rtcOnIceDisconnected(conn);
    else if (state === "failed") _rtcOnIceFailed(conn);
    else if (state === "closed") _rtcOnTransportClosed(conn);
  };

  return pc;
}

function _rtcCanRestart(conn: RTCConnection): boolean {
  return conn.connected === true && conn.closing !== true &&
    conn.dead !== true &&
    _rtcChannelOpen(conn.reliable);
}

function _rtcClearRecovery(conn: RTCConnection) {
  if (conn.disconnectTimer !== null) {
    clearTimeout(conn.disconnectTimer);
    conn.disconnectTimer = null;
  }
  if (conn.failTimer !== null) {
    clearTimeout(conn.failTimer);
    conn.failTimer = null;
  }
}

function _rtcOnIceDisconnected(conn: RTCConnection) {
  // Only the joiner offers, so the two ends never offer at once
  if (conn.role !== "client" || conn.disconnectTimer !== null) return;
  if (_rtcCanRestart(conn) === false) return;
  conn.disconnectTimer = setTimeout(() => {
    conn.disconnectTimer = null;
    if (conn.pc!.connectionState === "disconnected") _rtcRestartIce(conn);
  }, RTC_ICE_DISCONNECT_MS);
}

function _rtcOnIceFailed(conn: RTCConnection) {
  if (_rtcCanRestart(conn) === false) {
    _rtcOnTransportClosed(conn);
    return;
  }
  if (conn.failTimer === null) {
    conn.failTimer = setTimeout(() => {
      conn.failTimer = null;
      _rtcOnTransportClosed(conn);
    }, RTC_ICE_RESTART_TIMEOUT_MS);
  }
  if (conn.role === "client") _rtcRestartIce(conn);
}

// A signal over the reliable channel, outside the game's packet sequence
function _rtcSendControl(
  conn: RTCConnection,
  kind: RTCSignalKind,
  id: number,
  data: unknown,
) {
  if (conn.closing === true || _rtcChannelOpen(conn.reliable) === false) {
    return;
  }
  try {
    conn.reliable!.send(JSON.stringify({ kind, id, data }));
  } catch (error) {
    conDPrintf(
      "WebRTC: signal to " + conn.address + " failed: " +
        (error as Error).message + "\n",
    );
  }
}

// New TURN credentials, for the next ICE restart. A STUN-only list (the
// lobby's fallback) never replaces servers that may still work.
function _rtcSetIceServers(
  conn: RTCConnection,
  iceServers: RTCIceServer[],
): boolean {
  if (_rtcHasTurn(iceServers) === false) return false;
  try {
    conn.pc!.setConfiguration(_rtcConfiguration(conn, iceServers));
    return true;
  } catch (error) {
    conDPrintf(
      "WebRTC: setConfiguration failed: " + (error as Error).message + "\n",
    );
    return false;
  }
}

function _rtcHasTurn(iceServers: RTCIceServer[]): boolean {
  return iceServers.some((server) => typeof server.username === "string");
}

// Joiner: offer an ICE restart. A restart still unanswered is left to run.
async function _rtcRestartIce(conn: RTCConnection) {
  if (conn.restartPending === true || _rtcCanRestart(conn) === false) return;
  conn.restartPending = true;
  const id = ++conn.restartId;
  conn.candidateCount = 0;
  conn.controlCount = 0;
  conn.restartTimer = setTimeout(() => {
    conn.restartTimer = null;
    conn.restartPending = false;
    // Renewed credentials may not be in use yet: try again soon
    if (conn.iceLifetimeMs !== null) _rtcScheduleRenew(conn, RTC_ICE_RETRY_MS);
  }, RTC_ICE_RESTART_TIMEOUT_MS);

  // A connected client has its peer connection
  const pc = conn.pc!;
  const stale = () => conn.closing === true || conn.restartId !== id;
  try {
    conDPrintf("WebRTC: restarting ICE\n");
    pc.restartIce();
    const offer = await pc.createOffer();
    if (stale() === true) return;
    await pc.setLocalDescription(offer);
    if (stale() === true) return;
    _rtcSendControl(conn, "offer", id, { type: offer.type, sdp: offer.sdp });
  } catch (error) {
    conDPrintf(
      "WebRTC: ICE restart failed: " + (error as Error).message + "\n",
    );
  }
}

// Host: answer a joiner's restart with its newest ICE servers
async function _rtcAnswerRestart(
  conn: RTCConnection,
  id: number,
  offer: RTCDescription,
) {
  const now = performance.now();
  if (
    conn.restartPending === true ||
    now - conn.restartAt < RTC_ICE_RESTART_MIN_MS
  ) return;
  conn.restartPending = true;
  conn.restartAt = now;
  conn.restartId = id;
  conn.candidateCount = 0;
  conn.controlCount = 0;

  // An accepted host connection has its peer connection
  const pc = conn.pc!;
  const closed = () => conn.closing === true;
  try {
    const iceServers = await _rtcIceServers();
    if (closed() === true) return;
    _rtcSetIceServers(conn, iceServers);
    // Candidates arriving meanwhile queue behind this in the browser
    await pc.setRemoteDescription({ type: offer.type, sdp: offer.sdp });
    const answer = await pc.createAnswer();
    if (closed() === true) return;
    await pc.setLocalDescription(answer);
    _rtcSendControl(conn, "answer", id, {
      type: answer.type,
      sdp: answer.sdp,
    });
  } catch (error) {
    conDPrintf(
      "WebRTC: ICE restart from " + conn.address + " failed: " +
        (error as Error).message + "\n",
    );
  } finally {
    conn.restartPending = false;
  }
}

function _rtcOnRestartAnswer(
  conn: RTCConnection,
  id: number,
  answer: RTCDescription,
) {
  if (conn.restartPending !== true || conn.restartId !== id) return;
  // An accepted client connection has its peer connection
  conn.pc!.setRemoteDescription({ type: answer.type, sdp: answer.sdp }).then(
    () => {
      if (conn.restartId !== id) return;
      conn.restartPending = false;
      if (conn.restartTimer !== null) {
        clearTimeout(conn.restartTimer);
        conn.restartTimer = null;
      }
    },
    (error) => {
      conDPrintf("WebRTC: bad restart answer: " + error.message + "\n");
    },
  );
}

// An in-band signal from the other end, which is untrusted
function _rtcOnControl(conn: RTCConnection, text: string) {
  if (conn.closing === true || conn.dead === true) return;

  let signal:
    | { kind?: unknown; id?: unknown; data?: RTCSignalData }
    | null = null;
  if (
    text.length <= RTC_MAX_CONTROL_LENGTH &&
    ++conn.controlCount <= RTC_MAX_CONTROLS
  ) {
    try {
      signal = JSON.parse(text);
    } catch { /* refused below */ }
  }
  if (
    signal === null || typeof signal !== "object" ||
    typeof signal.id !== "number"
  ) {
    _rtcProtocolError(conn, "bad signal");
    return;
  }

  const data = signal.data ?? null;
  if (signal.kind === "candidate") {
    _rtcAddCandidate(conn, data);
  } else if (signal.kind === "offer" && conn.role === "host") {
    if (_rtcValidDescription(data, "offer") === true) {
      _rtcAnswerRestart(conn, signal.id, data);
    }
  } else if (signal.kind === "answer" && conn.role === "client") {
    if (_rtcValidDescription(data, "answer") === true) {
      _rtcOnRestartAnswer(conn, signal.id, data);
    }
  }
}

function _rtcScheduleRenew(conn: RTCConnection, ms: number) {
  if (conn.renewTimer !== null) clearTimeout(conn.renewTimer);
  conn.renewTimer = setTimeout(() => {
    conn.renewTimer = null;
    _rtcRenewIce(conn);
  }, ms);
}

// Joiner: fetch fresh TURN credentials and move onto them with an ICE restart,
// so a relayed connection outlives the ones it started with
async function _rtcRenewIce(conn: RTCConnection) {
  let iceServers: RTCIceServer[] = [];
  try {
    iceServers = await rtcSignaller!.renewIce!(conn.remoteId);
  } catch (error) {
    conDPrintf(
      "WebRTC: no fresh ICE servers: " + (error as Error).message + "\n",
    );
  }
  if (conn.closing === true || conn.dead === true) return;

  // An accepted client connection has its peer connection and lifetime
  if (
    _rtcSetIceServers(conn, iceServers) === false ||
    conn.restartPending === true
  ) {
    _rtcScheduleRenew(conn, RTC_ICE_RETRY_MS);
    return;
  }
  _rtcScheduleRenew(conn, conn.iceLifetimeMs! * RTC_ICE_RENEW_FRACTION);
  _rtcRestartIce(conn);
}

function _rtcAttachChannel(conn: RTCConnection, channel: RTCChannelLike) {
  channel.binaryType = "arraybuffer";

  if (channel.label === RTC_CHANNEL_RELIABLE) {
    conn.reliable = channel;
    channel.onmessage = (event) => _rtcOnReliable(conn, event.data);
  } else {
    conn.unreliable = channel;
    channel.onmessage = (event) => {
      if (conn.accepted === true) _rtcOnMessage(conn, event.data, false);
    };
  }

  // Either channel closing ends the connection. A closed unreliable channel
  // can't be reopened, and the reliable one carries everything else.
  channel.onclose = () => _rtcOnTransportClosed(conn);
  channel.onerror = () => {
    if (conn.closing !== true && conn.connected === true) {
      conPrintf("WebRTC connection error\n");
      conn.error = new Error("WebRTC data channel error");
    }
  };
}

/**
 * Host, on a page whose server is in a Worker: the channel's messages go to
 * the relay, but for the in-band restart signals after the accept, which
 * this page's peer connection answers.
 */
function _rtcAttachRelayed(
  conn: RTCConnection,
  channel: RTCDataChannel,
  relay: RTCHostRelay,
) {
  channel.binaryType = "arraybuffer";
  const reliable = channel.label === RTC_CHANNEL_RELIABLE;
  if (reliable) conn.reliable = channel;
  else conn.unreliable = channel;
  if (conn.relayPeer === null) {
    conn.relayPeer = relay.join(
      conn.address,
      _rtcRelayLink(conn),
      conn.peerKey,
    );
  }
  const peer = conn.relayPeer;

  channel.onmessage = (event) => {
    if (conn.closing === true || conn.dead === true) return;
    if (
      reliable && typeof event.data === "string" && conn.accepted === true
    ) {
      _rtcOnControl(conn, event.data);
      return;
    }
    if (reliable && conn.accepted === false && conn.helloRelayed === false) {
      // The joiner has said hello. What is left is the server's answer, which
      // can take a while (a map loading), so the offer's deadline applies.
      conn.helloRelayed = true;
      _rtcArmHandshake(conn, Infinity);
    }
    peer.message(reliable, event.data);
  };
  channel.onopen = () => peer.opened(reliable);
  if (channel.readyState === "open") peer.opened(reliable);
  channel.bufferedAmountLowThreshold =
    (reliable ? RTC_MAX_RELIABLE_BUFFERED : RTC_MAX_UNRELIABLE_BUFFERED) / 2;
  channel.onbufferedamountlow = () =>
    peer.drained(reliable, channel.bufferedAmount);
  channel.onclose = () => _rtcOnTransportClosed(conn);
  channel.onerror = () => {
    if (conn.closing !== true) conn.error = new Error("data channel error");
  };
}

/**
 * What the relay sends a relayed joiner goes out on its channels here. The
 * first reliable message is the server's reply to the hello: an accept makes
 * this end connected, so it can answer ICE restarts, and ends the hello wait.
 */
function _rtcRelayLink(conn: RTCConnection): RTCRelayLink {
  return {
    send(reliable, data) {
      const channel = reliable ? conn.reliable : conn.unreliable;
      if (conn.closing === true || _rtcChannelOpen(channel) === false) {
        return -1;
      }
      if (reliable && conn.accepted === false && typeof data !== "string") {
        const reply = netChannelParseHandshakeReply(data);
        if (reply.ok === true && reply.accepted === true) {
          conn.accepted = true;
          conn.connected = true;
          if (conn.handshakeTimer !== null) {
            clearTimeout(conn.handshakeTimer);
            conn.handshakeTimer = null;
          }
        }
      }
      try {
        channel.send(data);
      } catch {
        return -1;
      }
      return _rtcBuffered(channel);
    },
    close() {
      _rtcCloseConnection(conn);
    },
  };
}

/**
 * Host: (re)start the wait for conn's hello: ms from now, but never past the
 * deadline its offer set.
 */
function _rtcArmHandshake(conn: RTCConnection, ms: number) {
  if (conn.handshakeTimer !== null) clearTimeout(conn.handshakeTimer);
  const left = Math.max(
    0,
    Math.min(ms, conn.handshakeDeadline - performance.now()),
  );
  conn.handshakeTimer = setTimeout(() => {
    conn.handshakeTimer = null;
    if (conn.accepted === true || conn.closing === true) return;
    conPrintf("WebRTC %s: handshake timed out\n", conn.address);
    _rtcFinishClose(conn);
  }, left);
}

/**
 * Host: a joiner offers a peer connection. It gets RTC_HOST_HELLO_TIMEOUT_MS
 * from now to open the reliable channel, and RTC_HOST_OPEN_HELLO_TIMEOUT_MS
 * from then to send a valid hello. With RTC_MAX_HANDSHAKING peers already
 * waiting, the oldest is dropped to make room: refusing the newcomer let a
 * few offers that never finish lock every real joiner out until they timed
 * out. Before ICE completes the host can't tell a stalled joiner from a slow
 * one, and the lobby's id is one per joiner session (a repeat replaces the
 * old connection, below), so offer order is all it has to go on. A flood fast
 * enough to evict a real joiner before its ICE completes is for the lobby's
 * rate limits.
 */
function _rtcOnOffer(from: string, data: RTCSignalData) {
  if (rtcListening !== true) return;
  if (_rtcValidDescription(data, "offer") === false) return;

  // A new offer from a lobby id we already have is that joiner starting
  // over (its old connection may not have failed here yet): the new one
  // replaces it. A socket the server holds reports the loss through
  // rtcQGetMessage, as any other dropped connection.
  const old = rtcPeers.get(from);
  if (old !== undefined) {
    rtcPeers.delete(from);
    if (old.sock !== null) {
      _rtcProtocolError(old, "replaced by a new connection");
    } else _rtcFinishClose(old);
  }

  // Peers still handshaking, the oldest first: a Map iterates in insertion
  // order, and a replaced id was deleted and set again. One being rejected
  // holds its peer connection while its reply drains, so it counts, and goes
  // first if it is the oldest.
  let handshaking = 0;
  let oldest: RTCConnection | null = null;
  for (const peer of rtcPeers.values()) {
    if (peer.accepted === true) continue;
    handshaking++;
    if (oldest === null) oldest = peer;
  }

  if (handshaking >= RTC_MAX_HANDSHAKING && oldest !== null) {
    conDPrintf(
      "WebRTC: too many joiners handshaking, dropping %s\n",
      oldest.address,
    );
    _rtcFinishClose(oldest);
  }

  const conn = new RTCConnection("host", from, "rtc:peer" + (rtcNextPeer++));
  rtcPeers.set(from, conn);

  conn.peerKey = _rtcPeerKey(data);
  conn.handshakeDeadline = performance.now() + RTC_HOST_HELLO_TIMEOUT_MS;
  _rtcArmHandshake(conn, RTC_HOST_HELLO_TIMEOUT_MS);

  _rtcAnswerOffer(conn, data).catch((error) => {
    if (conn.closing === true) return;
    conPrintf(
      "WebRTC %s: could not answer: %s\n",
      conn.address,
      error.message,
    );
    _rtcFinishClose(conn);
  });
}

async function _rtcAnswerOffer(
  conn: RTCConnection,
  offer: RTCDescription,
) {
  const iceServers = await _rtcIceServers();
  if (conn.closing === true) return;

  const pc = _rtcCreatePeerConnection(conn, iceServers);
  pc.ondatachannel = (event) => {
    const channel = event.channel;
    const label = channel.label;
    const taken = label === RTC_CHANNEL_RELIABLE ?
      conn.reliable :
      label === RTC_CHANNEL_UNRELIABLE ?
      conn.unreliable :
      undefined;
    if (taken !== null) {
      // Unknown label, or a second channel with the same one
      try {
        channel.close();
      } catch { /* ignore */ }
      _rtcProtocolError(conn, "unexpected data channel");
      return;
    }

    if (rtcRelay !== null) _rtcAttachRelayed(conn, channel, rtcRelay);
    else _rtcAttachChannel(conn, channel);

    // ICE, DTLS and SCTP are done, and the joiner sends its hello at once
    if (
      label === RTC_CHANNEL_RELIABLE && conn.accepted === false &&
      conn.closing === false
    ) {
      _rtcArmHandshake(conn, RTC_HOST_OPEN_HELLO_TIMEOUT_MS);
    }
  };

  // Each await can close the connection; TypeScript keeps the first check's
  // narrowing across them, so these read closing as a plain boolean
  await pc.setRemoteDescription({ type: offer.type, sdp: offer.sdp });
  if ((conn.closing as boolean) === true) return;
  _rtcFlushCandidates(conn);

  const answer = await pc.createAnswer();
  if ((conn.closing as boolean) === true) return;
  await pc.setLocalDescription(answer);
  if ((conn.closing as boolean) === true) return;

  _rtcSignal(conn.remoteId, "answer", {
    type: answer.type,
    sdp: answer.sdp,
  });
}

/**
 * The first reliable message is the handshake: the hello on the host, the reply
 * on the client. Every later one is a game packet.
 */
function _rtcOnReliable(conn: RTCConnection, raw: unknown) {
  if (conn.accepted === true) {
    if (typeof raw === "string") {
      _rtcOnControl(conn, raw);
      return;
    }
    _rtcOnMessage(conn, raw, true);
    return;
  }

  if (conn.role === "host") {
    _rtcOnHello(conn, raw);
    return;
  }

  // Client: the reply. Mark the handshake done at once, so packets the host
  // sends straight after it queue before rtcConnect resumes.
  const resolve = conn.replyResolve;
  if (resolve === null) return;
  conn.replyResolve = null;
  conn.accepted = true;
  resolve(raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(0));
}

function _rtcSendHandshakeReply(
  conn: RTCConnection,
  status: number,
  reason: string,
) {
  try {
    // The reliable channel delivered the hello this answers
    conn.reliable!.send(netChannelBuildHandshakeReply(status, reason));
  } catch {
    // The channel's close event reports a dead connection
  }
}

/**
 * Host: reply with an accept and queue the socket for rtcCheckNewConnections,
 * or with a reject and close.
 */
function _rtcOnHello(conn: RTCConnection, raw: unknown) {
  if (conn.closing === true) return;

  if (conn.handshakeTimer !== null) {
    clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
  }

  const hello = netChannelValidateClientHello(raw);
  if (hello.ok === false) {
    conPrintf("Rejecting %s: %s\n", conn.address, hello.logReason);
    _rtcReject(conn, hello.rejectReason);
    return;
  }

  // Before "Server is full", which a joiner retries
  if (
    (conn.peerKey !== null && rtcRefused.has(conn.peerKey)) ||
    netSecretPending(
      rtcRefusedSecrets.map((s) => ({ resumeSecret: s })),
      hello.secret,
    )
  ) {
    conPrintf("Refusing %s: removed from this room\n", conn.address);
    _rtcReject(conn, RTC_REMOVED_REASON);
    return;
  }

  // Count the sockets still waiting to be accepted, so offers in one frame
  // can't claim more sockets than there are free client slots
  const sock = netSecretPending(rtcPending, hello.secret) ?
    null :
    netNewQSocket(rtcDriverlevel, rtcPending.length, hello.secret);
  if (sock === null) {
    conPrintf("No free client slots for %s\n", conn.address);
    _rtcReject(conn, "Server is full");
    return;
  }

  conn.accepted = true;
  conn.connected = true;

  const now = performance.now() / 1000;
  sock.address = conn.address;
  sock.driverdata = conn;
  sock.connecttime = now;
  sock.lastMessageTime = now;
  netChannelInitSocketSequence(sock);
  sock.maxdatagram = RTC_HOST_MAXDATAGRAM;
  sock.resumeSecret = hello.secret;
  conn.sock = sock;

  _rtcSendHandshakeReply(conn, HANDSHAKE_ACCEPT, "");

  rtcPending.push(sock);
  conn.pendingAcceptTimer = setTimeout(() => {
    conn.pendingAcceptTimer = null;
    if (rtcPending.includes(sock) === false || sock.driverdata !== conn) {
      return;
    }
    conPrintf("Connection %s was never accepted, closing\n", conn.address);
    _rtcDropUnaccepted(conn);
  }, RTC_PENDING_ACCEPT_TIMEOUT_MS);

  conPrintf("Connection from %s\n", conn.address);
}

function _rtcReject(conn: RTCConnection, reason: string) {
  _rtcSendHandshakeReply(conn, HANDSHAKE_REJECT, reason);
  _rtcCloseConnection(conn);
}

/**
 * Host: close a peer the server never took, freeing its socket if it has one.
 */
function _rtcDropUnaccepted(conn: RTCConnection) {
  const sock = conn.sock;
  if (sock !== null) {
    const idx = rtcPending.indexOf(sock);
    if (idx !== -1) rtcPending.splice(idx, 1);
    sock.driverdata = null;
    conn.sock = null;
    netFreeQSocket(sock);
  }

  _rtcCloseConnection(conn);
}

export function rtcCheckNewConnections(): QSocket | null {
  while (rtcPending.length > 0) {
    const sock = rtcPending.shift()!;
    const conn = _rtcConnection(sock);
    if (sock.disconnected === true) continue;

    if (conn === null || conn.connected !== true) {
      conPrintf("Skipped disconnected socket in pending queue\n");
      sock.driverdata = null;
      if (conn !== null) {
        conn.sock = null;
        _rtcCloseConnection(conn);
      }

      netFreeQSocket(sock);
      continue;
    }

    if (conn.pendingAcceptTimer !== null) {
      clearTimeout(conn.pendingAcceptTimer);
      conn.pendingAcceptTimer = null;
    }

    rtcConnections.set(sock, conn);
    return sock;
  }

  return null;
}

// Connect attempt
//
// The deadline only rejects what the connect is waiting on: the attempt tracks
// no pipe, and _rtcConnectAttempt closes the peer connection when it throws.
class RTCConnectAttempt extends NetConnectAttempt<RTCPeerConnection> {
  /** where the connect has got to, for a failure's report */
  step: JoinStep = "lobby";
  declare conn: RTCConnection | null;
  /** the signaller's join( code ), if it has one */
  declare lobbyJoin: Promise<unknown> | null;

  constructor(timeoutMs: number, quiet: boolean) {
    super(timeoutMs, quiet);
    this.conn = null;
    this.lobbyJoin = null;
  }
}

// Client: resolves when the reliable channel opens; _rtcFinishClose rejects
// (called once the client has created its channels)
function _rtcWaitOpen(conn: RTCConnection): Promise<void> {
  const channel = conn.reliable!;
  if (channel.readyState === "open") return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    conn.openWaiter = { resolve, reject };
    channel.onopen = () => {
      channel.onopen = null;
      conn.openWaiter = null;
      resolve();
    };
  });
}

/** Join a browser-hosted room: host is "rtc:<ROOMCODE>". */
export async function rtcConnect(
  host: string | null,
): Promise<QSocket | null> {
  // Read before the first await, as the WebSocket driver does
  const quiet = netQuietConnect();

  if (rtcInitialized === false) {
    conPrintf("WebRTC not initialized\n");
    return null;
  }

  const code = rtcIsRoomAddress(host) ? host.slice(4) : "";
  // A null host has the empty code, which the pattern refuses anyway
  if (host === null || RTC_ROOM_CODE.test(code) === false) {
    conPrintf("WebRTC: bad room address " + host + "\n");
    return netFailConnect("Bad room address", quiet, false);
  }

  if (rtcSignaller === null) {
    conPrintf("WebRTC: no lobby to reach room " + code + "\n");
    return netFailConnect("Not connected to the lobby", quiet, false, {
      host,
      kind: "failed",
      step: "lobby",
    });
  }

  // clEstablishConnection has just closed the previous connection.
  const aborts = rtcAborts;
  await rtcClosing.wait();
  if (aborts !== rtcAborts) return null;

  if (rtcAttempt !== null) {
    rtcAttempt.abort(new Error("superseded by a new connect"));
  }

  conPrintf("WebRTC connecting to room " + code + "\n");

  const attempt = new RTCConnectAttempt(RTC_CONNECT_TIMEOUT_MS, quiet);
  rtcAttempt = attempt;

  try {
    return await _rtcConnectAttempt(attempt, code, host);
  } finally {
    attempt.finish();
    if (rtcAttempt === attempt) rtcAttempt = null;
    _rtcLobbyLeave(attempt);
  }
}

/**
 * Client: give up on the connect in flight, if any (netAbortConnect). It
 * resolves null and reports no error.
 */
export function rtcAbortConnect(): void {
  rtcAborts++;

  const attempt = rtcAttempt;
  if (attempt === null) return;
  rtcAttempt = null;
  attempt.abort(new Error("cancelled"));
}

// The signaller's optional join( code ): find the room through the lobby
// before the offer. It may refuse with an Error whose `lobby` is true and
// whose message the player sees ("Room is full").
function _rtcLobbyJoin(
  attempt: RTCConnectAttempt,
  code: string,
): Promise<unknown> {
  if (rtcSignaller === null || typeof rtcSignaller.join !== "function") {
    return Promise.resolve(null);
  }
  // Read again when the microtask runs, as before: a signaller replaced or
  // removed by then throws into this join's rejection
  attempt.lobbyJoin = Promise.resolve().then(() => rtcSignaller!.join!(code));
  return attempt.lobbyJoin;
}

// The signaller's optional leave( session ): the connect is over, accepted or
// not, so the joiner's lobby session can go. A join still in flight (the
// attempt timed out or was superseded) is left when it resolves.
function _rtcLobbyLeave(attempt: RTCConnectAttempt) {
  if (attempt.lobbyJoin === null) return;
  const signaller = rtcSignaller;
  attempt.lobbyJoin.then((session) => {
    if (signaller !== null && typeof signaller.leave === "function") {
      signaller.leave(session);
    }
  }, () => {});
}

async function _rtcConnectAttempt(
  attempt: RTCConnectAttempt,
  code: string,
  host: string,
): Promise<QSocket | null> {
  const conn = new RTCConnection("client", code, host);
  attempt.conn = conn;

  try {
    await attempt.wait(_rtcLobbyJoin(attempt, code));
    rtcSignaller?.checkContent?.(code); // only for a connect still wanted
    const iceServers = await attempt.wait(_rtcIceServers());
    // Read now: the signaller forgets them once the connect is over
    const lifetimeMs = rtcSignaller?.iceLifetimeMs?.() ?? null;
    conn.certificate = await attempt.wait(rtcRoomCertificate(code));

    if (rtcClient !== null) _rtcFinishClose(rtcClient);
    rtcClient = conn;

    const pc = _rtcCreatePeerConnection(conn, iceServers);
    _rtcAttachChannel(
      conn,
      pc.createDataChannel(RTC_CHANNEL_RELIABLE, { ordered: true }),
    );
    _rtcAttachChannel(
      conn,
      pc.createDataChannel(RTC_CHANNEL_UNRELIABLE, {
        ordered: false,
        maxRetransmits: 0,
      }),
    );

    const offer = await attempt.wait(pc.createOffer());
    await attempt.wait(pc.setLocalDescription(offer));
    const answered = new Promise<void>((resolve, reject) => {
      conn.answerWaiter = { resolve, reject, received: false };
    });
    attempt.step = "host";
    _rtcSignal(code, "offer", {
      type: offer.type,
      sdp: offer.sdp,
    });

    await attempt.wait(answered);
    attempt.step = "direct";
    await attempt.wait(_rtcWaitOpen(conn));

    conPrintf("WebRTC connection established\n");
    attempt.step = "host"; // the handshake's reply is the host's
    conn.answered = false;

    // Connect handshake: the host assigns a client slot or says why not
    const { promise: replyPromise, resolve: replyResolve } = Promise
      .withResolvers<Uint8Array | null>();
    conn.replyResolve = replyResolve;
    // Created above, and _rtcWaitOpen saw it open
    conn.reliable!.send(
      netChannelBuildHello(netResumeSecret(netResumeRoom(host))),
    );
    const payload = await attempt.wait(
      netWithTimeout(replyPromise, RTC_HANDSHAKE_TIMEOUT_MS, null),
    );

    if (payload === null) {
      throw new Error("no handshake reply from host");
    }

    const reply = netChannelParseHandshakeReply(
      payload,
      "invalid handshake reply",
      "The host",
    );
    if (reply.ok === false) {
      throw new Error(reply.error);
    }

    if (reply.versionMismatch === true) {
      conDPrintf("Host revision " + reply.version + "\n");
    }

    if (reply.accepted === false) {
      conPrintf("Host refused connection: " + reply.reason + "\n");
      _rtcFinishClose(conn);
      if (attempt.quiet === true && reply.reason === RTC_REMOVED_REASON) {
        clrGiveUp(reply.reason); // no retry will get in
      }
      return netFailConnect(reply.reason, attempt.quiet, false);
    }

    if (attempt.aborted === true || conn.dead === true) {
      throw new Error("connection lost during the handshake");
    }

    // No await from here on: the socket is either handed to the caller or
    // never allocated, so a failed connect cannot leak it.
    const sock = netNewQSocket(rtcDriverlevel);
    if (sock === null) {
      throw new Error("no free sockets");
    }

    sock.address = host;
    netChannelInitSocketSequence(sock);

    conn.accepted = true;
    conn.connected = true;
    conn.sock = sock;
    sock.driverdata = conn;
    rtcConnections.set(sock, conn);

    // Renew TURN credentials before they expire. A joiner given STUN only (the
    // lobby's fallback) renews too: the host's relay needs the restart.
    if (
      lifetimeMs !== null && rtcSignaller !== null &&
      typeof rtcSignaller.renewIce === "function"
    ) {
      conn.iceLifetimeMs = lifetimeMs;
      _rtcScheduleRenew(conn, lifetimeMs * RTC_ICE_RENEW_FRACTION);
    }

    // Connected: a later failure no longer returns to the Join menu
    mClearReturnOnError();
    return sock;
  } catch (caught) {
    // An Error: the attempt's own, a WebRTC call's, or the signaller's
    // (RTCLobbyError)
    const error = caught as RTCLobbyError;
    // An answer that came but failed to apply is past the host's part
    if (conn.answered === true) attempt.step = "direct";
    _rtcFinishClose(conn);

    // A newer rtcConnect or rtcAbortConnect took over: skip this driver's
    // own error message.
    if (rtcAttempt !== attempt && attempt.aborted === true) {
      conDPrintf("WebRTC connect to " + code + " superseded\n");
      return null;
    }

    if (error !== null && typeof error === "object" && error.lobby === true) {
      conPrintf("WebRTC: " + error.message + "\n");
      // Web-only: a reconnect to a room the lobby no longer has (its host
      // left) can never succeed, so end the retries now. Other lobby
      // errors (a full room still holding our dropped slot, a rate limit,
      // an unreachable lobby) may pass, so the retries go on.
      if (attempt.quiet === true && error.roomGone === true) {
        clrGiveUp("The host has left the room");
        return null;
      }
      if (error.roomGone === true) {
        // its code is dead: a reload must not join it again
        return netFailConnect(error.message, attempt.quiet, true, {
          host,
          kind: "ended",
        });
      }
      return netFailConnect(
        error.message,
        attempt.quiet,
        false,
        error.roomAway === true ?
          { host, kind: "away" } :
          error.step !== undefined ?
          { host, kind: "failed", step: error.step } :
          undefined,
      );
    }

    if (attempt.aborted === true && error instanceof ConnectTimeoutError) {
      conPrintf(
        "WebRTC connect timed out after %d seconds\n",
        RTC_CONNECT_TIMEOUT_MS / 1000,
      );
      return netFailConnect(
        "Connection timed out - the host may have left",
        attempt.quiet,
        false,
        { host, kind: "failed", step: attempt.step },
      );
    }

    conPrintf("WebRTC connect failed: " + error.message + "\n");
    return netFailConnect(
      "Could not connect to the room",
      attempt.quiet,
      false,
      { host, kind: "failed", step: attempt.step },
    );
  }
}

function _rtcOnAnswer(conn: RTCConnection, data: RTCSignalData) {
  const waiter = conn.answerWaiter;
  if (waiter === null || waiter.received === true || conn.closing === true) {
    return;
  }
  if (_rtcValidDescription(data, "answer") === false) return;
  waiter.received = true;
  conn.answered = true;
  // The answer waiter is set after the peer connection is made
  conn.pc!.setRemoteDescription({ type: data.type, sdp: data.sdp }).then(() => {
    if (conn.closing === true) return;
    conn.answerWaiter = null;
    _rtcFlushCandidates(conn);
    waiter.resolve();
  }, (error) => {
    conPrintf("WebRTC: bad answer from host: " + error.message + "\n");
    _rtcOnTransportClosed(conn);
  });
}

/** Queue one received game packet for rtcQGetMessage. */
function _rtcOnMessage(conn: RTCConnection, raw: unknown, reliable: boolean) {
  if (conn.connected !== true && conn.accepted !== true) return;
  if (conn.closing === true || conn.dead === true || conn.error !== null) {
    return;
  }

  if (!(raw instanceof ArrayBuffer) || raw.byteLength < 1) {
    _rtcProtocolError(conn, "malformed message");
    return;
  }

  if (raw.byteLength > NET_MAX_PACKET_BYTES) {
    if (reliable === false) {
      if (conn.oversizedLogged !== true) {
        conn.oversizedLogged = true;
        conPrintf(
          "Dropping oversized message from %s (%d bytes)\n",
          conn.address,
          raw.byteLength,
        );
      }
      return;
    }

    _rtcProtocolError(
      conn,
      "oversized reliable message (" + raw.byteLength + " bytes)",
    );
    return;
  }

  if (conn.sequencer.push(reliable, new Uint8Array(raw)) === false) {
    _rtcProtocolError(conn, "receive queue overflow");
  }
}

function _rtcProtocolError(conn: RTCConnection, reason: string) {
  conPrintf("WebRTC %s: %s, disconnecting\n", conn.address, reason);
  conn.connected = false;
  conn.error = new Error(reason);
  conn.sequencer.clear();

  // A peer that never got a socket has nothing to report to
  if (conn.sock === null) _rtcFinishClose(conn);
}

/**
 * A channel closed or the peer connection failed. A socket the server or
 * client is using is left for rtcQGetMessage to report: it delivers what is
 * queued, then -1 (leading to svDropClient, or the client's reconnect or
 * hostError, then netClose). A
 * host socket still pending is freed here.
 */
function _rtcOnTransportClosed(conn: RTCConnection) {
  if (conn.dead === true) return;
  conn.dead = true;

  // a relayed joiner's server says so, when its proxy closes
  if (
    conn.closing !== true && conn.connected === true && conn.relayPeer === null
  ) {
    conPrintf("WebRTC connection %s closed\n", conn.address);
  }
  conn.connected = false;

  // Client: wake a connect still waiting for the reply
  if (conn.replyResolve !== null) {
    const resolve = conn.replyResolve;
    conn.replyResolve = null;
    resolve(null);
  }

  const sock = conn.sock;
  if (sock !== null && rtcPending.includes(sock) === true) {
    _rtcDropUnaccepted(conn);
    return;
  }

  _rtcFinishClose(conn);
}

/** Returns 0 = no message, 1 = reliable, 2 = unreliable, -1 = error */
export function rtcQGetMessage(sock: QSocket): NetReceived {
  const conn = _rtcConnection(sock);
  if (conn === null) return -1;

  const seq = netChannelEnsureSequencer(conn);
  if (conn.connected !== true && seq.pendingCount === 0) {
    return -1;
  }

  for (;;) {
    const next = seq.nextPacket(sock);
    if (next === null) break;

    // Never let a peer-sized payload overflow netMessage (szWrite
    // would call sysError and kill the tab)
    if (next.payload.length > netMessage.maxsize) {
      if (next.reliable === false) {
        if (conn.oversizedLogged !== true) {
          conn.oversizedLogged = true;
          conPrintf(
            "Dropping oversized message from %s (%d bytes)\n",
            conn.address,
            next.payload.length,
          );
        }
        continue;
      }

      _rtcProtocolError(
        conn,
        "oversized reliable message (" + next.payload.length + " bytes)",
      );
      return -1;
    }

    szClear(netMessage);
    szWrite(netMessage, next.payload, next.payload.length);

    return next.reliable === true ? 1 : 2;
  }

  if (conn.connected === true) {
    return 0;
  }

  return -1;
}

function _rtcBuffered(channel: RTCChannelLike): number {
  const amount = channel.bufferedAmount;
  return typeof amount === "number" ? amount : 0;
}

// True only for an open channel; false for a closed one too, not only null
function _rtcChannelOpen(
  channel: RTCChannelLike | null,
): channel is RTCChannelLike {
  return channel !== null && channel.readyState === "open";
}

/**
 * [magic][sequence][ack][payload] from the send scratch buffer. The ack is the
 * highest sequence received on either channel, so a joiner's moves are
 * acknowledged whichever channel they came on.
 */
function _rtcSendPacket(
  sock: QSocket,
  conn: RTCConnection,
  channel: RTCChannelLike,
  data: RTCMessage,
) {
  const length = data.cursize;
  netChannelEnsureSequencer(conn).writePacketInto(
    sock,
    rtcSendbuf,
    rtcSendview,
    0,
    data.data,
    length,
  );
  channel.send(rtcSendbuf.subarray(0, NET_PACKET_HEADER_BYTES + length));
}

/** A connection _rtcCheckSendable passed: its reliable channel is open */
type RTCSendable = RTCConnection & { reliable: RTCChannelLike };

// Common checks before a send; returns false if the connection can't send.
function _rtcCheckSendable(conn: RTCConnection): conn is RTCSendable {
  if (conn.error !== null || conn.connected !== true) {
    conn.connected = false;
    return false;
  }

  if (_rtcChannelOpen(conn.reliable) === false) {
    conn.connected = false;
    return false;
  }

  if (_rtcBuffered(conn.reliable) >= RTC_HARD_BUFFERED) {
    conPrintf("WebRTC %s: send buffer stalled, disconnecting\n", conn.address);
    conn.connected = false;
    conn.error = new Error("send buffer stalled");
    return false;
  }

  return true;
}

/** Send a reliable message. SCTP handles ordering and retransmission. */
export function rtcQSendMessage(sock: QSocket, data: RTCMessage): NetSent {
  const conn = _rtcConnection(sock);
  if (conn === null || conn.connected !== true) return -1;
  if (_rtcCheckSendable(conn) === false) return -1;

  // One message is one data-channel message of up to NET_MAX_PACKET_BYTES
  // (64009) bytes. That is under RFC 8841's 65536-byte default for a peer
  // that states no max-message-size, and under the 262144 that Chromium
  // reports (docs/design/browser-hosted-rooms.md). A smaller limit makes send()
  // throw, and the catch below closes the connection.
  if (data.cursize > NET_MAXMESSAGE) {
    conPrintf(
      "RTC_QSendMessage: message too large (%d bytes)\n",
      data.cursize,
    );
    return -1;
  }

  try {
    _rtcSendPacket(sock, conn, conn.reliable, data);
  } catch (error) {
    conPrintf("RTC_QSendMessage error: " + (error as Error).message + "\n");
    conn.connected = false;
    conn.error = error;
    return -1;
  }

  return 1;
}

// A dropped unreliable message. The client still uses up a sequence number,
// so commands stored for prediction keep distinct sequences (as
// websocket.ts); the host uses none (as apps/room-server/websocket_server.ts).
function _rtcDropUnreliable(sock: QSocket, conn: RTCConnection): NetSent {
  if (conn.role === "client") {
    sock.sendSequence = (sock.sendSequence + 1) | 0;
  }
  return 1;
}

/**
 * Send on the unreliable channel. A message too large for one unfragmented
 * packet goes on the reliable channel instead; one that can't go out now
 * (channel not open yet, or backed up) is dropped.
 */
export function rtcSendUnreliableMessage(
  sock: QSocket,
  data: RTCMessage,
): NetSent {
  const conn = _rtcConnection(sock);
  if (conn === null || conn.connected !== true) {
    conDPrintf("RTC_SendUnreliableMessage: no connection\n");
    return -1;
  }

  if (_rtcCheckSendable(conn) === false) return -1;

  if (data.cursize > NET_MAXMESSAGE) return _rtcDropUnreliable(sock, conn);

  if (NET_PACKET_HEADER_BYTES + data.cursize > RTC_MAX_UNRELIABLE_BYTES) {
    if (conn.oversizedSendLogged !== true) {
      conn.oversizedSendLogged = true;
      conPrintf(
        "RTC_SendUnreliableMessage: %d-byte message to %s exceeds %d; using the reliable channel\n",
        NET_PACKET_HEADER_BYTES + data.cursize,
        conn.address,
        RTC_MAX_UNRELIABLE_BYTES,
      );
    }

    if (_rtcBuffered(conn.reliable) >= RTC_MAX_RELIABLE_BUFFERED) {
      return _rtcDropUnreliable(sock, conn);
    }
    return rtcQSendMessage(sock, data);
  }

  const channel = conn.unreliable;
  if (
    _rtcChannelOpen(channel) === false ||
    _rtcBuffered(channel) >= RTC_MAX_UNRELIABLE_BUFFERED
  ) {
    return _rtcDropUnreliable(sock, conn);
  }

  try {
    _rtcSendPacket(sock, conn, channel, data);
  } catch {
    // Unreliable: a failed send is a dropped message; the next reliable
    // send or the close event reports a dead connection.
  }

  return 1;
}

export function rtcCanSendMessage(sock: QSocket): boolean {
  const conn = _rtcConnection(sock);
  if (conn === null) return false;

  return conn.connected === true && _rtcChannelOpen(conn.reliable) &&
    _rtcBuffered(conn.reliable) < RTC_MAX_RELIABLE_BUFFERED;
}

/**
 * Client: true while connected, as wsCanSendUnreliableMessage: a message that
 * can't go out is dropped and still uses its sequence number. Host: false while
 * the unreliable channel can't take a message, so svSendClientDatagram skips
 * building it (QW-style gating, as the server drivers do).
 */
export function rtcCanSendUnreliableMessage(sock: QSocket): boolean {
  const conn = _rtcConnection(sock);
  if (conn === null) return false;

  if (conn.connected !== true || _rtcChannelOpen(conn.reliable) === false) {
    return false;
  }
  if (conn.role === "client") return true;

  return _rtcChannelOpen(conn.unreliable) &&
    _rtcBuffered(conn.unreliable) < RTC_MAX_UNRELIABLE_BUFFERED;
}

/**
 * Graceful close: stop delivering messages, let the reliable channel drain
 * what is queued (svc_disconnect, a kick or reject reason, clc_disconnect),
 * then close the channel, which SCTP does after the data already sent. The
 * peer connection closes once the channel has, or after RTC_CLOSE_FLUSH_MS.
 */
function _rtcCloseConnection(conn: RTCConnection) {
  if (conn.closing === true) return;
  conn.closing = true;
  conn.connected = false;
  _rtcClearTimers(conn);
  if (conn.role === "client" && conn.closeFinished !== true) {
    rtcClosing.add(conn);
  }

  // A server Worker's joiner: its proxies close at once, after what was sent
  // (the port keeps the order), and the page drains the real channel. The
  // proxy's bufferedAmount includes what was just sent, so waiting for it to
  // read 0 here would wait out RTC_CLOSE_FLUSH_MS.
  if (
    conn.adopted === true || conn.dead === true ||
    _rtcChannelOpen(conn.reliable) === false
  ) {
    _rtcFinishClose(conn);
    return;
  }

  conn.closeDeadline = performance.now() + RTC_CLOSE_FLUSH_MS;
  _rtcPollClose(conn);
}

function _rtcPollClose(conn: RTCConnection) {
  conn.closeTimer = null;
  if (conn.closeFinished === true) return;

  if (conn.dead === true || performance.now() >= conn.closeDeadline) {
    _rtcFinishClose(conn);
    return;
  }

  // _rtcCloseConnection polls only a connection whose channel was open
  const channel = conn.reliable!;
  if (channel.readyState === "open" && _rtcBuffered(channel) === 0) {
    // The channel's close event (_rtcOnTransportClosed) finishes
    try {
      channel.close();
    } catch {
      _rtcFinishClose(conn);
      return;
    }
  }

  conn.closeTimer = setTimeout(() => _rtcPollClose(conn), RTC_CLOSE_POLL_MS);
}

function _rtcClearTimers(conn: RTCConnection) {
  if (conn.handshakeTimer !== null) {
    clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
  }

  if (conn.pendingAcceptTimer !== null) {
    clearTimeout(conn.pendingAcceptTimer);
    conn.pendingAcceptTimer = null;
  }

  if (conn.closeTimer !== null) {
    clearTimeout(conn.closeTimer);
    conn.closeTimer = null;
  }

  if (conn.restartTimer !== null) {
    clearTimeout(conn.restartTimer);
    conn.restartTimer = null;
  }

  if (conn.renewTimer !== null) {
    clearTimeout(conn.renewTimer);
    conn.renewTimer = null;
  }

  _rtcClearRecovery(conn);
}

/**
 * Release the peer connection. Messages already queued stay for
 * rtcQGetMessage while a socket still points here.
 */
function _rtcFinishClose(conn: RTCConnection) {
  if (conn.closeFinished === true) return;
  conn.closeFinished = true;
  conn.closing = true;
  conn.connected = false;
  conn.dead = true;
  _rtcClearTimers(conn);

  if (conn.replyResolve !== null) {
    const resolve = conn.replyResolve;
    conn.replyResolve = null;
    resolve(null);
  }

  if (conn.openWaiter !== null) {
    const waiter = conn.openWaiter;
    conn.openWaiter = null;
    waiter.reject(new Error("data channel closed"));
  }

  if (conn.answerWaiter !== null) {
    const waiter = conn.answerWaiter;
    conn.answerWaiter = null;
    waiter.reject(
      new Error("peer connection closed before the answer applied"),
    );
  }

  for (const channel of [conn.reliable, conn.unreliable]) {
    if (channel === null) continue;
    channel.onopen = null;
    channel.onmessage = null;
    channel.onclose = null;
    channel.onerror = null;
    try {
      channel.close();
    } catch { /* ignore */ }
  }

  if (conn.relayPeer !== null) {
    for (const channel of [conn.reliable, conn.unreliable]) {
      if (channel !== null) {
        (channel as RTCDataChannel).onbufferedamountlow = null;
      }
    }
    const peer = conn.relayPeer;
    conn.relayPeer = null;
    peer.closed();
  }

  const pc = conn.pc;
  if (pc !== null) {
    pc.onicecandidate = null;
    pc.onconnectionstatechange = null;
    pc.ondatachannel = null;
    try {
      pc.close();
    } catch { /* ignore */ }
  }

  if (conn.role === "host") {
    if (rtcPeers.get(conn.remoteId) === conn) rtcPeers.delete(conn.remoteId);
    conDPrintf("Connection closed: " + conn.address + "\n");
  } else if (rtcClient === conn && conn.sock === null) {
    rtcClient = null;
  }

  rtcClosing.finished(conn);
}

/**
 * Close a connection. The socket is detached at once (netClose frees it
 * straight after); the close finishes in the background.
 */
export function rtcClose(sock: QSocket): void {
  const conn = _rtcConnection(sock);
  if (conn === null) return;

  rtcConnections.delete(sock);
  const idx = rtcPending.indexOf(sock);
  if (idx !== -1) rtcPending.splice(idx, 1);

  conn.sock = null;
  sock.driverdata = null;
  conn.sequencer.clear();
  if (rtcClient === conn) rtcClient = null;

  _rtcCloseConnection(conn);
}

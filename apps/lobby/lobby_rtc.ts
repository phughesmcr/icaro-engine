// Lobby for browser-hosted rooms: the state machine behind the Cloudflare
// lobby Worker (apps/lobby/worker/) and the local lobby (local_lobby.ts).
// The design is docs/design/browser-hosted-rooms.md,
// "Signalling and the lobby". New module, with no C counterpart.
//
// A browser tab hosts a room by sending LOBBY_HOST on a lobby socket it keeps
// open; the room lasts as long as that socket and its heartbeats. A host that
// loses the socket takes the room back under the same code with the ticket its
// LOBBY_HOST got (`resume`): for lostRoomMs the lobby holds the code under
// "host:<code>" in its store, unless the host said the room ended. A joiner
// sends LOBBY_JOIN with the room code and keeps its socket open while it
// connects. Both then trade WebRTC offers, answers and ICE candidates through
// LOBBY_SIGNAL, which the lobby relays without reading the SDP. The lobby
// sets `from` on every relayed signal, and only relays a joiner's signals to
// the room it joined and a host's signals to peers that joined its room.
//
// Nothing here uses Deno, Worker or socket APIs, and nothing keeps a timer:
// the caller passes `now`, sends the frames each call returns, and calls
// prune() now and then to learn which sockets to close. A request also drops
// stale sessions, never its own; the next prune() returns those too. A
// Durable Object loses its memory when it hibernates, so each session's state
// is a plain record (record()) that the caller can store with its socket and
// hand back to restore(), and the per-IP limits and TURN sessions live in a
// LobbyStore (lobby_protocol.ts) that the caller may make durable.
//
// TURN credentials go to a session, not a request. A host gets them with its
// room and fresh ones with a heartbeat once iceRefreshMs has passed, for as
// long as the room lasts. A joiner gets them with its join, along with a
// renewal ticket (`renew` in its LOBBY_ROOMS) that LOBBY_RENEW must present:
// one renewal per ticket per renewal interval, while the room lasts and for
// at most turnSessionMs. A LOBBY_JOIN that presents a live ticket for the same
// room (a reconnect) skips Turnstile and keeps the ticket, once per renewal
// interval like LOBBY_RENEW (sooner, Turnstile again). Every mint also
// spends the IP's hourly budget; past it, the client gets STUN only.
//
// Frames and their type bytes are in src/net/protocol/lobby.ts. JSON payloads:
//   LOBBY_HOST       { map, maxPlayers, hostName, options, public, base,
//                    revision, turnstile }; base is the ?base= name of the
//                    host's content, revision its ICARO_REVISION
//                    resume: true asks for a host ticket. { room, ticket,
//                    players } more takes that room back
//   LOBBY_HEARTBEAT  { players }                 host only, every 30 s;
//                    { ended: true } before a host closes its room
//   LOBBY_SIGNAL     { to, kind, data }          kind: offer | answer | candidate
//   LOBBY_LIST       { rtc: true, info }         to list public rooms hosted in
//                                                browsers; an empty LIST doesn't.
//                                                With info: true the reply is
//                                                { publicRooms, rooms }, and
//                                                publicRooms false means the
//                                                lobby lists no player rooms
//   LOBBY_JOIN       the room code as text, or { room, turnstile, renew }:
//                    the code, a Turnstile token and a renewal ticket
//   LOBBY_RENEW      { room, renew }: a connected joiner's fresh ICE
//                    servers, answered with LOBBY_ROOMS and LOBBY_ICE
// Replies:
//   LOBBY_ROOMS          the room list, after LOBBY_LIST; the room record,
//                        after LOBBY_HOST or LOBBY_JOIN, where public is false
//                        whatever the host asked if publicRooms is off; a
//                        joiner's has iceTtl (seconds) and its renewal
//                        ticket (renew) with TURN configured
//   LOBBY_ICE            RTCIceServer[] for this client, after LOBBY_ROOMS;
//                        a host may get fresh ones later, in reply to a
//                        heartbeat, for new connections and ICE restarts
//   LOBBY_SIGNAL_RELAY   { from, kind, data }
//   LOBBY_VERIFY         { sitekey, action }: send the request again with a
//                        Turnstile token in `turnstile` (apps/lobby/turnstile.ts);
//                        a LOBBY_HOST's action is create_room, a
//                        LOBBY_JOIN's join_room
//   LOBBY_ERROR          text
// A joiner sees signals from the room under the code it addressed them to; a
// host sees each joiner under a peer id the lobby made up.

import {
  LOBBY_ERROR,
  LOBBY_HEARTBEAT,
  LOBBY_HOST,
  LOBBY_ICE,
  LOBBY_JOIN,
  LOBBY_RENEW,
  LOBBY_ROOMS,
  LOBBY_SIGNAL,
  LOBBY_SIGNAL_RELAY,
  LOBBY_VERIFY,
} from "../../src/net/protocol/lobby.ts";
import {
  createMemoryStore,
  createRateLimiter,
  createStoredRateLimiter,
  Lobby_AdmitCreate,
  Lobby_IpKey,
  Lobby_ParseBlockedHosts,
  Lobby_RoomNameAllowed,
  Lobby_StoreSweep,
} from "./lobby_protocol.ts";
import type { LobbyStore, RateLimiter } from "./lobby_protocol.ts";
import {
  TURNSTILE_ACTION_JOIN_ROOM,
  type TurnstileOutcome,
} from "./turnstile.ts";
import {
  DEFAULT_MAP,
  Room_ClampMaxPlayers,
  Room_RandomCode,
  Room_SanitizeGameOptions,
  Room_SanitizeHostName,
  Room_SanitizeMapName,
} from "../../src/games/shared/room_config.ts";
import type { GameOptions } from "../../src/games/shared/room_config.ts";

/** A frame to send: the session it goes to, its type and its payload. */
export interface LobbyFrame {
  to: string;
  type: number;
  data: Uint8Array;
}

/** An RTCIceServer as Lobby_FilterIceServers keeps it. */
export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** Which side of a room a session is. */
export type RtcRole = "host" | "joiner";

/** A browser-hosted room, as its host's session holds it. */
export interface RtcRoom {
  id: string;
  map: string;
  maxPlayers: number;
  players: number;
  hostName: string;
  public: boolean;
  lastHeartbeat: number;
  /** when the host's ICE servers were minted */
  iceAt: number;
  /** the ?base= name of the host's content, which joiners need too */
  base?: string;
  /** the host's ICARO_REVISION, which a joiner compares before connecting */
  revision?: number;
  options?: GameOptions;
}

/** A room as LOBBY_ROOMS and LOBBY_LIST show it. */
export interface RtcRoomRecord {
  id: string;
  transport: "rtc";
  map: string;
  maxPlayers: number;
  players: number;
  hostName: string;
  public: boolean;
  base?: string;
  revision?: number;
  options?: GameOptions;
  /** to a joiner: how long its ICE servers last, in seconds */
  iceTtl?: number;
  /** to a joiner: the ticket its LOBBY_RENEW presents */
  renew?: string;
  /** to a host that asked (`resume`): what takes the room back */
  ticket?: string;
}

/** A joiner's TURN session, in the store under "turn:<ticket>". */
interface RtcTurnSession {
  /** the room's code */
  room: string;
  /** when the session began: renewals stop turnSessionMs after it */
  since: number;
  /** when its newest credentials were minted */
  at: number;
  /** when those credentials expire, and the record with them */
  until: number;
}

/** A code held for its host, in the store under "host:<code>". */
interface RtcHold {
  ticket: string;
  /** when it was last written */
  at: number;
  /** when the code is free again */
  until: number;
}

/** A LOBBY_JOIN's payload (Lobby_ParseRtcJoin). */
export interface RtcJoinRequest {
  /** the code as the client wrote it */
  text: string;
  /** the code in capitals, as RTC_ROOM_CODE_PATTERN tests it */
  code: string;
  turnstile: unknown;
  renew: unknown;
}

/** One lobby socket's state. A host's session always has a room. */
interface RtcSession {
  sid: string;
  ip: string;
  role: RtcRole | null;
  openedAt: number;
  room: RtcRoom | null;
  joined: string | null;
  peerId: string | null;
  alias: string | null;
  /** true once dropped as stale */
  expired: boolean;
}

/** What record() returns and restore() takes back. */
export interface RtcSessionRecord {
  ip: string;
  role: RtcRole | null;
  openedAt: number;
  room: RtcRoom | null;
  joined: string | null;
  peerId: string | null;
  alias: string | null;
}

/** RtcLobby's limits (RTC_LOBBY_LIMITS). */
export type RtcLobbyLimits = typeof RTC_LOBBY_LIMITS;

/** Turnstile_Check for a LOBBY_HOST's token, bound to the lobby's config. */
export type RtcTurnstile = (
  token: unknown,
  ip: string,
  action: string,
) => TurnstileOutcome | Promise<TurnstileOutcome>;

/** RtcLobby's constructor options; its comment says what each does. */
export interface RtcLobbyOptions {
  iceServers?: (ip: string, role: RtcRole) => unknown;
  iceRefreshMs?: number | null;
  randomBytes?: (n: number) => Uint8Array;
  limits?: RtcLobbyLimits;
  iceTtlSeconds?: number | null;
  turnstile?: RtcTurnstile | null;
  blockedHosts?: string;
  publicRooms?: boolean;
  store?: LobbyStore;
}

// Codes of rooms hosted in browsers: 8 characters, without the easily
// confused 0, O, 1 and I. A private room's code is all that keeps it
// private: 32^8 is about 10^12.
export const RTC_ROOM_CODE_LENGTH = 8;
export const RTC_ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;

// STUN only: what a lobby without TURN credentials gives its clients
export const RTC_DEFAULT_ICE_SERVERS: IceServer[] = [{
  urls: ["stun:stun.cloudflare.com:3478"],
}];

export const RTC_LOBBY_LIMITS = {
  maxSessions: 1000, // Open lobby sockets, all clients
  maxSessionsPerIp: 16, // Open lobby sockets per client IP
  maxIdleSessionsPerIp: 4, // Of those, ones that haven't hosted or joined
  maxRooms: 500, // Browser-hosted rooms, all clients
  maxHostsPerIp: 2, // Rooms hosted from one client IP
  maxJoinersPerIp: 8, // Joiners still signalling, per client IP
  maxJoinersPerIpPerRoom: 2, // Of those, ones joining the same room
  hostsPerIpPerWindow: 5, // LOBBY_HOST per IP per window
  hostWindowMs: 60 * 1000,
  // LOBBY_HOSTs taking a held room back, apart from hostsPerIpPerWindow: a
  // dropped network shouldn't cost a host the rooms it may create
  restoresPerIpPerWindow: 10,
  restoreWindowMs: 60 * 1000,
  lostRoomMs: 60 * 60 * 1000, // A lost room's code is held this long
  holdRefreshMs: 10 * 60 * 1000, // Heartbeats rewrite the hold this often
  joinMissesPerIpPerWindow: 20, // JOINs for unknown room codes per IP per window
  joinMissWindowMs: 60 * 1000,
  joinsPerIpPerWindow: 10, // JOINs that found a room, per IP per window
  joinWindowMs: 60 * 1000, // (each one may mint TURN credentials)
  // TURN credentials minted per IP per window (hosts, joins, renewals). A
  // host refreshing every 2.5 minutes (the deployed 10-minute TTL) mints 24
  // an hour, and each of its joiners 13; players behind one address rarely
  // need TURN to reach each other.
  turnMintsPerIpPerWindow: 120,
  turnMintWindowMs: 60 * 60 * 1000,
  turnSessionMs: 12 * 60 * 60 * 1000, // A joiner's renewals stop this long after its join
  storeSweepMs: 5 * 60 * 1000, // How often prune() drops expired stored entries
  messagesPerSessionPerWindow: 400, // Frames per host's or joiner's socket per window
  messageWindowMs: 10 * 1000,
  maxRequestBytes: 4096, // Any request but LOBBY_SIGNAL
  maxSignalBytes: 16 * 1024, // LOBBY_SIGNAL (an offer's SDP)
  heartbeatTimeoutMs: 90 * 1000, // A host silent this long has gone
  joinerLifetimeMs: 2 * 60 * 1000, // A joiner has this long to connect
  requestTimeoutMs: 10 * 1000, // A socket that hasn't hosted or joined
  maxListedRooms: 100, // Public rooms in one LOBBY_LIST reply
};

// After a failed refresh, a host's next try for fresh ICE servers
const ICE_RETRY_MS = 60 * 1000;

// A joiner renews halfway through its credentials' life (webrtc.ts
// RTC_ICE_RENEW_FRACTION); a renewal sooner than this fraction of it is
// refused, which leaves room for timers that fire early
const TURN_RENEW_MIN_FRACTION = 0.4;

/**
 * LOBBY_ERROR for a LOBBY_HOST or LOBBY_JOIN on a socket the lobby gave up
 * on before it could answer. It must not start with "Room not found", which
 * a client reads as the room having ended.
 */
export const LOBBY_TIMED_OUT = "The lobby timed out. Try again.";

const ROOM_NOT_FOUND = "Room not found. The game may have ended.";
// A held code. It mustn't start with "Room not found": guests keep retrying,
// and their renewal tickets are kept
const ROOM_AWAY = "Host reconnecting. Try again.";
// A room that can't be taken back. A host gives up on "Can't restore the room"
// (rtc_lobby.ts RTCLOBBY_ROOM_LOST)
const ROOM_LOST = "Can't restore the room: the lobby no longer holds it";
const ROOM_BLOCKED =
  "Can't restore the room: this lobby doesn't allow rooms from your network";
const TOO_MANY_ATTEMPTS = "Too many attempts. Wait a minute and try again.";

// A public room's name is its host's player name, so the error says so
const RENEW_REFUSED = "Renewal refused. Rejoin the room.";
const NO_NEW_ICE = "No new ICE servers. Try again later.";

const NAME_NOT_ALLOWED =
  "That name can't be listed. Change your player name, or host a private room.";
const HOST_BLOCKED = "This lobby doesn't allow rooms from your network.";

const SIGNAL_KINDS = new Set(["offer", "answer", "candidate"]);
const PEER_ID_PATTERN = /^p[A-HJ-NP-Z2-9]{12}$/;
// A renewal ticket: 24 characters of 32, 120 bits
const TICKET_LENGTH = 24;
const TICKET_PATTERN = /^[A-HJ-NP-Z2-9]{24}$/;

const _encoder = new TextEncoder();
const _decoder = new TextDecoder();

// Both TICKET_LENGTH long; every character is compared, so the time taken
// doesn't say how much of a guess was right
function _sameTicket(a: string, b: string): boolean {
  let differ = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) {
    differ |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return differ === 0;
}

// A host's player count, within its room's size
function _setPlayers(room: RtcRoom, players: unknown): void {
  if (typeof players !== "number" || Number.isFinite(players) === false) return;
  room.players = Math.max(0, Math.min(room.maxPlayers, Math.trunc(players)));
}

/**
 * True if a LOBBY_LIST payload asks for rooms hosted in browsers too. A client
 * that can't join them sends an empty LIST and would try to reach a listed
 * room on a port.
 */
export function Lobby_WantsRtcRooms(data: Uint8Array): boolean {
  if (data.length === 0) return false;
  const request = _parseJson(data);
  return request !== null && request.rtc === true;
}

/**
 * True if a LOBBY_LIST payload asks for { publicRooms, rooms } in place of the
 * bare array, which is all an older client reads.
 */
export function Lobby_WantsListInfo(data: Uint8Array): boolean {
  return _parseJson(data)?.info === true;
}

/**
 * A LOBBY_JOIN's payload: the room code as text, or the JSON object
 * { room, turnstile, renew } a client sends with a Turnstile token or a
 * renewal ticket.
 */
export function Lobby_ParseRtcJoin(data: Uint8Array): RtcJoinRequest {
  const raw = _decoder.decode(data).trim();
  // Malformed JSON names no room
  const request = raw.startsWith("{") ? _parseJson(data) ?? {} : null;
  const text = request === null ?
    raw :
    typeof request.room === "string" ?
    request.room.trim() :
    "";
  return {
    text,
    code: text.toUpperCase(),
    turnstile: request?.turnstile,
    renew: request?.renew,
  };
}

/**
 * Keep the iceServers entries a browser can use: Cloudflare's TURN service
 * also offers port 53, which browsers block, so a TURN URL on it only times
 * out (developers.cloudflare.com/realtime/turn/generate-credentials/).
 */
export function Lobby_FilterIceServers(servers: unknown): IceServer[] {
  if (Array.isArray(servers) === false) return [];
  const out: IceServer[] = [];
  for (const item of servers) {
    if (item === null || typeof item !== "object") continue;
    const server = item as Record<string, unknown>;
    const list = Array.isArray(server.urls) ?
      server.urls :
      typeof server.urls === "string" ?
      [server.urls] :
      [];
    const urls = list.filter((url: unknown): url is string =>
      typeof url === "string" && /:53(\?|$)/.test(url) === false
    );
    if (urls.length === 0) continue;
    const entry: IceServer = { urls };
    if (typeof server.username === "string") entry.username = server.username;
    if (typeof server.credential === "string") {
      entry.credential = server.credential;
    }
    out.push(entry);
  }
  return out;
}

function _parseJson(data: Uint8Array): Record<string, unknown> | null {
  try {
    const value = JSON.parse(_decoder.decode(data));
    return value !== null && typeof value === "object" &&
        Array.isArray(value) === false ?
      value :
      null;
  } catch {
    return null;
  }
}

function _frame(to: string, type: number, value: unknown): LobbyFrame {
  const data = typeof value === "string" ?
    _encoder.encode(value) :
    _encoder.encode(JSON.stringify(value));
  return { to, type, data };
}

function _error(to: string, message: string): LobbyFrame {
  return _frame(to, LOBBY_ERROR, message);
}

function _roomRecord(room: RtcRoom): RtcRoomRecord {
  const record: RtcRoomRecord = {
    id: room.id,
    transport: "rtc",
    map: room.map,
    maxPlayers: room.maxPlayers,
    players: room.players,
    hostName: room.hostName,
    public: room.public,
  };
  if (room.base !== undefined) record.base = room.base;
  if (room.revision !== undefined) record.revision = room.revision;
  if (room.options !== undefined) record.options = room.options;
  return record;
}

export class RtcLobby {
  iceServers: (ip: string, role: RtcRole) => unknown;
  iceRefreshMs: number | null;
  iceTtlSeconds: number | null;
  turnstile: RtcTurnstile | null;
  randomBytes: (n: number) => Uint8Array;
  limits: RtcLobbyLimits;
  /** client IPs that may not host (BLOCKED_HOSTS) */
  blockedHosts: Set<string>;
  /** false: no room is public, whatever its host asks (PUBLIC_ROOMS) */
  publicRooms: boolean;
  /** session id -> session */
  sessions: Map<string, RtcSession>;
  /** room code -> host session */
  rooms: Map<string, RtcSession>;
  /** peer id -> joiner session */
  peers: Map<string, RtcSession>;
  /** ids of dropped sessions, until prune() returns them */
  expired: string[];
  hostLimiter: RateLimiter;
  restoreLimiter: RateLimiter;
  joinMissLimiter: RateLimiter;
  joinLimiter: RateLimiter;
  turnMintLimiter: RateLimiter;
  messageLimiter: RateLimiter;
  /** the per-IP limits and joiners' TURN sessions (lobby_protocol.ts) */
  store: LobbyStore;
  /** when prune() last swept the store */
  storeSweptAt: number;

  /**
   * iceServers( ip, role ): RTCIceServer[] (or a Promise of one) for a
   * client that has just hosted or joined. randomBytes( n ): n random bytes.
   * iceTtlSeconds: how long those servers' credentials last, which a joiner
   * is told so it can renew them (null: they don't expire).
   * turnstile( token, ip, action ): Turnstile_Check's answer for a
   * LOBBY_HOST's token (apps/lobby/turnstile.ts), or null for no check.
   * iceRefreshMs: once a host's ICE servers are this old, its next
   * heartbeat mints fresh ones and sends them as LOBBY_ICE (null: never,
   * for STUN only or credentials that outlast any room).
   * blockedHosts: the BLOCKED_HOSTS setting (Lobby_ParseBlockedHosts).
   * publicRooms: false makes every room private, so the public list is empty.
   * store: where the per-IP limits on hosting, joining and minting, and the
   * joiners' TURN sessions, are kept: memory unless the caller passes a
   * durable store (the Cloudflare lobby). Each socket's frame limit stays in
   * memory, since storing it would cost a write per frame.
   */
  constructor({
    iceServers = () => RTC_DEFAULT_ICE_SERVERS,
    iceRefreshMs = null,
    iceTtlSeconds = null,
    randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n)),
    limits = RTC_LOBBY_LIMITS,
    turnstile = null,
    blockedHosts = "",
    publicRooms = true,
    store = createMemoryStore(),
  }: RtcLobbyOptions = {}) {
    this.blockedHosts = Lobby_ParseBlockedHosts(blockedHosts);
    this.publicRooms = publicRooms;
    this.iceServers = iceServers;
    this.iceRefreshMs = iceRefreshMs;
    this.iceTtlSeconds = iceTtlSeconds;
    this.turnstile = turnstile;
    this.randomBytes = randomBytes;
    this.limits = limits;
    this.sessions = new Map();
    this.rooms = new Map();
    this.peers = new Map();
    this.expired = [];
    this.store = store;
    this.storeSweptAt = -Infinity;
    this.hostLimiter = createStoredRateLimiter(
      store,
      "host",
      limits.hostsPerIpPerWindow,
      limits.hostWindowMs,
    );
    this.restoreLimiter = createStoredRateLimiter(
      store,
      "restore",
      limits.restoresPerIpPerWindow,
      limits.restoreWindowMs,
    );
    this.joinMissLimiter = createStoredRateLimiter(
      store,
      "miss",
      limits.joinMissesPerIpPerWindow,
      limits.joinMissWindowMs,
    );
    this.joinLimiter = createStoredRateLimiter(
      store,
      "join",
      limits.joinsPerIpPerWindow,
      limits.joinWindowMs,
    );
    this.turnMintLimiter = createStoredRateLimiter(
      store,
      "mint",
      limits.turnMintsPerIpPerWindow,
      limits.turnMintWindowMs,
    );
    this.messageLimiter = createRateLimiter(
      limits.messagesPerSessionPerWindow,
      limits.messageWindowMs,
    );
  }

  /** True if client `ip` may open another lobby socket. */
  canOpen(ip: string): boolean {
    if (this.sessions.size >= this.limits.maxSessions) return false;
    // Idle sockets have their own, smaller cap, so one IP can't hold its
    // whole share of the slots without hosting or joining anything
    const key = Lobby_IpKey(ip);
    const idle = this._count((s) =>
      Lobby_IpKey(s.ip) === key && s.role === null
    );
    if (idle >= this.limits.maxIdleSessionsPerIp) return false;
    return this._count((s) => Lobby_IpKey(s.ip) === key) <
      this.limits.maxSessionsPerIp;
  }

  /** True if client `ip` may not host rooms (BLOCKED_HOSTS). */
  isBlockedHost(ip: string): boolean {
    return this.blockedHosts.has(ip.toLowerCase());
  }

  /** A new lobby socket. */
  open(sid: string, ip: string, now: number): void {
    this.sessions.set(sid, {
      sid,
      ip,
      role: null,
      openedAt: now,
      room: null,
      joined: null,
      peerId: null,
      alias: null,
      expired: false, // true once dropped as stale
    });
  }

  /**
   * Bring back a session from its record(), after the caller lost this
   * object's memory (a Durable Object waking from hibernation). False for a
   * blocked host's room, which stays gone: the caller closes its socket.
   */
  restore(sid: string, stored: unknown): boolean {
    if (stored === null || typeof stored !== "object") return true;
    // A stored record is only trusted as far as these checks go
    const record = stored as Record<string, unknown>;
    if (typeof record.ip !== "string") return true;
    if (record.role === "host" && this.isBlockedHost(record.ip)) return false;
    const session: RtcSession = {
      sid,
      ip: record.ip,
      role: record.role === "host" || record.role === "joiner" ?
        record.role :
        null,
      openedAt: Number.isFinite(record.openedAt) ?
        record.openedAt as number :
        0,
      room: null,
      joined: null,
      peerId: null,
      alias: null,
      expired: false,
    };
    const room = record.room as RtcRoom | null;
    // test() reads a non-string as its String(); the casts keep that
    const joined = record.joined as string;
    const peerId = record.peerId as string;
    if (
      session.role === "host" && room !== null && typeof room === "object" &&
      RTC_ROOM_CODE_PATTERN.test(room.id) &&
      this.rooms.has(room.id) === false
    ) {
      // A room stored as public stays so only while the list is on
      session.room = {
        ...room,
        public: room.public === true && this.publicRooms,
      };
      this.rooms.set(session.room.id, session);
    } else if (
      session.role === "joiner" && RTC_ROOM_CODE_PATTERN.test(joined) &&
      PEER_ID_PATTERN.test(peerId) &&
      this.peers.has(peerId) === false
    ) {
      session.joined = joined;
      session.peerId = peerId;
      session.alias = typeof record.alias === "string" ? record.alias : joined;
      this.peers.set(peerId, session);
    } else {
      session.role = null;
    }
    this.sessions.set(sid, session);
    return true;
  }

  /** What restore() needs for session `sid`: a plain object, or null. */
  record(sid: string): RtcSessionRecord | null {
    const s = this.sessions.get(sid);
    if (s === undefined) return null;
    return {
      ip: s.ip,
      role: s.role,
      openedAt: s.openedAt,
      room: s.room === null ? null : { ...s.room },
      joined: s.joined,
      peerId: s.peerId,
      alias: s.alias,
    };
  }

  /** The socket closed: a host's room ends, a joiner stops signalling. */
  close(sid: string): void {
    const s = this.sessions.get(sid);
    if (s === undefined) return;
    this.sessions.delete(sid);
    if (s.room !== null && this.rooms.get(s.room.id) === s) {
      this.rooms.delete(s.room.id);
    }
    if (s.peerId !== null && this.peers.get(s.peerId) === s) {
      this.peers.delete(s.peerId);
    }
  }

  /** True once session `sid` hosts or has joined a room: keep its socket open. */
  isLongLived(sid: string): boolean {
    const s = this.sessions.get(sid);
    return s !== undefined && s.role !== null;
  }

  /** True if a browser-hosted room has this code. */
  hasRoom(code: string): boolean {
    return this.rooms.has(code);
  }

  /** The largest request payload accepted for this request type. */
  maxRequestBytes(type: number): number {
    return type === LOBBY_SIGNAL ?
      this.limits.maxSignalBytes :
      this.limits.maxRequestBytes;
  }

  /**
   * Drop hosts whose heartbeat is too old, joiners that have had their
   * time, and sockets that never hosted or joined. Returns their session
   * ids, with those requests have dropped since the last call: the caller
   * closes those sockets.
   */
  prune(now: number): string[] {
    this._expire(now, null);
    if (now - this.storeSweptAt >= this.limits.storeSweepMs) {
      this.storeSweptAt = now;
      Lobby_StoreSweep(this.store, "rate:", now);
      Lobby_StoreSweep(this.store, "turn:", now);
      Lobby_StoreSweep(this.store, "host:", now);
    }
    const gone = this.expired;
    this.expired = [];
    return gone;
  }

  /**
   * Public rooms hosted in browsers, as LOBBY_LIST shows them: at most
   * maxListedRooms, so the reply fits in one frame. `sid` is the session
   * asking, if it is one of this lobby's.
   */
  listRooms(now: number, sid: string | null = null): RtcRoomRecord[] {
    this._expire(now, sid);
    const rooms: RtcRoomRecord[] = [];
    for (const host of this.rooms.values()) {
      if (rooms.length >= this.limits.maxListedRooms) break;
      const room = host.room!;
      if (room.public === true) rooms.push(_roomRecord(room));
    }
    return rooms;
  }

  /**
   * One request on session `sid`. Resolves to the frames to send, each
   * { to: session id, type, data }, or null if the request isn't one this
   * lobby handles (LOBBY_LIST, and LOBBY_JOIN for a code that
   * isn't a browser-hosted room's): the caller answers those itself. A
   * host's or joiner's socket that sends too fast gets no reply.
   */
  async handle(
    sid: string,
    type: number,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[] | null> {
    const s = this.sessions.get(sid);
    if (s === undefined) return [];
    if (s.role !== null && this.messageLimiter.tryTake(sid, now) === false) {
      return [];
    }
    if (data.length > this.maxRequestBytes(type)) {
      return [_error(sid, "Request too large")];
    }

    switch (type) {
      case LOBBY_HOST:
        return await this._host(s, data, now);
      case LOBBY_JOIN:
        return await this._join(s, data, now);
      case LOBBY_SIGNAL:
        return this._signal(s, data);
      case LOBBY_HEARTBEAT:
        return this._heartbeat(s, data, now);
      case LOBBY_RENEW:
        return await this._renew(s, data, now);
      default:
        return null;
    }
  }

  /**
   * handle() for a host's or joiner's socket, which stays open: a request
   * handle() leaves to the caller isn't available on it.
   */
  async handleLongLived(
    sid: string,
    type: number,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[]> {
    return await this.handle(sid, type, data, now) ??
      [_error(sid, "Not available on this connection")];
  }

  // Drop stale sessions and queue their ids for prune(). `keep` is the
  // session whose request this is: its reply is still to come.
  _expire(now: number, keep: string | null): void {
    const stale: RtcSession[] = [];
    for (const s of this.sessions.values()) {
      if (s.sid === keep) continue;
      const old = s.role === "host" ?
        now - s.room!.lastHeartbeat > this.limits.heartbeatTimeoutMs :
        s.role === "joiner" ?
        now - s.openedAt > this.limits.joinerLifetimeMs :
        now - s.openedAt > this.limits.requestTimeoutMs;
      if (old) stale.push(s);
    }
    for (const s of stale) this._drop(s);
  }

  // Forget a session whose socket is still open; prune() returns its id
  _drop(s: RtcSession): void {
    s.expired = true;
    this.close(s.sid);
    this.expired.push(s.sid);
  }

  // The live hold on `code`, or null
  _held(code: string, now: number): RtcHold | null {
    const value = this.store.get("host:" + code);
    if (value === null || typeof value !== "object") return null;
    const h = value as Record<string, unknown>;
    if (
      typeof h.ticket !== "string" || typeof h.at !== "number" ||
      typeof h.until !== "number" || h.until <= now
    ) return null;
    return { ticket: h.ticket, at: h.at, until: h.until };
  }

  _hold(code: string, ticket: string, now: number): void {
    const until = now + this.limits.lostRoomMs;
    this.store.put("host:" + code, { ticket, at: now, until });
  }

  // True if `ticket` is the one that holds `code`
  _holds(code: string, ticket: unknown, now: number): boolean {
    if (typeof ticket !== "string" || TICKET_PATTERN.test(ticket) === false) {
      return false;
    }
    const held = this._held(code, now);
    return held !== null && _sameTicket(held.ticket, ticket);
  }

  // Why a LOBBY_HOST can't take `code` back, or null if it may. A wrong ticket
  // counts as a miss, like a wrong room code
  _restoreRefusal(
    ip: string,
    code: unknown,
    ticket: unknown,
    now: number,
  ): string | null {
    if (
      typeof code === "string" && RTC_ROOM_CODE_PATTERN.test(code) &&
      this._holds(code, ticket, now)
    ) return null;
    return this.joinMissLimiter.tryTake(Lobby_IpKey(ip), now) ?
      ROOM_LOST :
      TOO_MANY_ATTEMPTS;
  }

  // The host session of room `code` for client `ip`, or the LOBBY_ERROR
  // text to send instead
  _findRoom(
    code: string,
    ip: string,
    now: number,
    keep: string | null,
  ): RtcSession | string {
    if (this.joinMissLimiter.canTake(Lobby_IpKey(ip), now) === false) {
      return TOO_MANY_ATTEMPTS;
    }
    this._expire(now, keep);
    const host = this.rooms.get(code);
    if (host !== undefined) return host;
    // Not a miss: the room is real, and its host may be back in a moment
    if (this._held(code, now) !== null) return ROOM_AWAY;
    this.joinMissLimiter.tryTake(Lobby_IpKey(ip), now);
    return ROOM_NOT_FOUND;
  }

  _count(predicate: (s: RtcSession) => boolean): number {
    let n = 0;
    for (const s of this.sessions.values()) if (predicate(s)) n++;
    return n;
  }

  _randomCode(length: number): string {
    return Room_RandomCode(length, this.randomBytes(length));
  }

  _newRoomCode(now: number): string | null {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = this._randomCode(RTC_ROOM_CODE_LENGTH);
      if (this.rooms.has(code) === false && this._held(code, now) === null) {
        return code;
      }
    }
    return null;
  }

  _newPeerId(): string | null {
    for (let attempt = 0; attempt < 10; attempt++) {
      const id = "p" + this._randomCode(12);
      if (this.peers.has(id) === false) return id;
    }
    return null;
  }

  // The ICE servers to give session s, filtered; [] if minting failed or
  // the IP has minted its share of TURN credentials
  async _mintIce(
    s: RtcSession,
    role: RtcRole,
    now: number,
  ): Promise<IceServer[]> {
    if (
      this.iceTtlSeconds !== null &&
      this.turnMintLimiter.tryTake(Lobby_IpKey(s.ip), now) === false
    ) return [];
    try {
      return Lobby_FilterIceServers(await this.iceServers(s.ip, role));
    } catch {
      return [];
    }
  }

  async _iceFrame(
    s: RtcSession,
    role: RtcRole,
    now: number,
  ): Promise<LobbyFrame> {
    let servers = await this._mintIce(s, role, now);
    if (servers.length === 0) servers = RTC_DEFAULT_ICE_SERVERS;
    return _frame(s.sid, LOBBY_ICE, servers);
  }

  // The TURN session under `ticket`, if it is a live one for room `code`
  _turnSession(
    ticket: unknown,
    code: string,
    now: number,
  ): RtcTurnSession | null {
    if (typeof ticket !== "string" || TICKET_PATTERN.test(ticket) === false) {
      return null;
    }
    const value = this.store.get("turn:" + ticket);
    if (value === null || typeof value !== "object") return null;
    const t = value as Record<string, unknown>;
    if (
      t.room !== code || typeof t.since !== "number" ||
      typeof t.at !== "number" || typeof t.until !== "number" ||
      t.until <= now || now - t.since >= this.limits.turnSessionMs
    ) return null;
    return { room: t.room, since: t.since, at: t.at, until: t.until };
  }

  // Record that ticket's session minted at `now`
  _putTurnSession(ticket: string, session: RtcTurnSession, now: number) {
    session.at = now;
    session.until = now + this.iceTtlSeconds! * 1000;
    this.store.put("turn:" + ticket, session);
  }

  async _host(
    s: RtcSession,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[]> {
    if (s.role !== null) {
      return [_error(s.sid, "This connection already has a room")];
    }
    // Before Turnstile, so a blocked host costs no Siteverify call
    if (this.isBlockedHost(s.ip)) {
      const back = _parseJson(data)?.room !== undefined;
      return [_error(s.sid, back ? ROOM_BLOCKED : HOST_BLOCKED)];
    }
    this._expire(now, s.sid);
    const config = _parseJson(data);
    if (config === null) return [_error(s.sid, "Invalid room config")];
    // A host taking its lost room back names it and shows its ticket
    let back: string | null = null;
    if (config.room !== undefined) {
      const why = this._restoreRefusal(s.ip, config.room, config.ticket, now);
      if (why !== null) return [_error(s.sid, why)];
      back = config.room as string;
    }

    let map = DEFAULT_MAP;
    if (config.map !== undefined && config.map !== null && config.map !== "") {
      const named = Room_SanitizeMapName(config.map);
      if (named === null) return [_error(s.sid, "Invalid map name")];
      map = named;
    }
    // Only the public list shows a name to strangers
    const hostName = Room_SanitizeHostName(config.hostName);
    const isPublic = config.public === true && this.publicRooms;
    if (isPublic && Lobby_RoomNameAllowed(hostName) === false) {
      return [_error(s.sid, NAME_NOT_ALLOWED)];
    }

    // While Siteverify answers, another request may drop this session, its
    // socket may close, or another LOBBY_HOST on it may win: the caps check
    // for those first
    let gone = false;
    const admission = await Lobby_AdmitCreate({
      ip: s.ip,
      ipKey: Lobby_IpKey(s.ip),
      now,
      ipLimiter: back === null ? this.hostLimiter : this.restoreLimiter,
      turnstile: this.turnstile,
      token: config.turnstile,
      caps: () => {
        if (s.expired === true) return LOBBY_TIMED_OUT;
        if (this.sessions.get(s.sid) !== s) {
          gone = true;
          return "";
        }
        if (s.role !== null) return "This connection already has a room";
        // The room may have ended while Siteverify answered
        if (back !== null && !this._holds(back, config.ticket, now)) {
          return ROOM_LOST;
        }
        // The room coming back may still have its old socket: it goes, so
        // it counts in neither cap
        const old = back === null ? undefined : this.rooms.get(back);
        if (old === undefined && this.rooms.size >= this.limits.maxRooms) {
          return "Room limit reached (" + this.limits.maxRooms +
            " rooms). Try again later.";
        }
        const key = Lobby_IpKey(s.ip);
        if (
          this._count((o) =>
            o !== old && o.role === "host" && Lobby_IpKey(o.ip) === key
          ) >= this.limits.maxHostsPerIp
        ) {
          return "You already host " + this.limits.maxHostsPerIp +
            " rooms. Close one first.";
        }
        return null;
      },
    });
    if (gone) return [];
    if (admission !== null) {
      return [
        "challenge" in admission ?
          _frame(s.sid, LOBBY_VERIFY, admission.challenge) :
          _error(s.sid, admission.error),
      ];
    }
    const code = back ?? this._newRoomCode(now);
    if (code === null) {
      return [
        _error(s.sid, "Unable to create room right now. Please try again."),
      ];
    }

    const room: RtcRoom = {
      id: code,
      map,
      maxPlayers: Room_ClampMaxPlayers(config.maxPlayers),
      players: 1,
      hostName,
      public: isPublic,
      lastHeartbeat: now,
      iceAt: now,
    };
    // A base's name follows a map name's rules
    const base = Room_SanitizeMapName(config.base);
    if (base !== null) room.base = base;
    // The hello sends it as a positive short (src/server/signon.ts)
    const revision = config.revision as number;
    if (Number.isInteger(revision) && revision > 0 && revision <= 0x7fff) {
      room.revision = revision;
    }
    const options = Room_SanitizeGameOptions(config.options);
    if (options !== undefined) room.options = options;

    if (back !== null) {
      _setPlayers(room, config.players);
      // The lobby may not have noticed yet that the old socket dropped
      const old = this.rooms.get(back);
      if (old !== undefined) this._drop(old);
    }

    s.role = "host";
    s.room = room;
    this.rooms.set(code, s);
    const record = _roomRecord(room);
    if (back !== null || config.resume === true) {
      record.ticket = back !== null ?
        config.ticket as string :
        this._randomCode(TICKET_LENGTH);
      this._hold(code, record.ticket, now);
    }
    return [
      _frame(s.sid, LOBBY_ROOMS, record),
      await this._iceFrame(s, "host", now),
    ];
  }

  // Why session s may not join room `code` now, or null if it may. Run
  // before Turnstile and again after it, since Siteverify's await lets
  // other requests change the room and the IP's joins.
  _joinRefusal(s: RtcSession, code: string, host: RtcSession): string | null {
    if (s.role !== null) return "This connection already has a room";
    if (this.rooms.get(code) !== host) return ROOM_NOT_FOUND;
    // Joiners still signalling count too: the host's heartbeat doesn't
    // know them yet
    const pending = this._count((o) => o.joined === code);
    const room = host.room!;
    if (room.players + pending >= room.maxPlayers) {
      return "Room is full (" + room.players + "/" + room.maxPlayers +
        " players)";
    }
    const key = Lobby_IpKey(s.ip);
    const mine = (o: RtcSession) =>
      o.role === "joiner" && Lobby_IpKey(o.ip) === key;
    if (
      this._count(mine) >= this.limits.maxJoinersPerIp ||
      this._count((o) => mine(o) && o.joined === code) >=
        this.limits.maxJoinersPerIpPerRoom
    ) {
      return "Too many joins in progress. Try again shortly.";
    }
    return null;
  }

  async _join(
    s: RtcSession,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[] | null> {
    const request = Lobby_ParseRtcJoin(data);
    const code = request.code;
    if (RTC_ROOM_CODE_PATTERN.test(code) === false) return null;

    const host = this._findRoom(code, s.ip, now, s.sid);
    if (typeof host === "string") return [_error(s.sid, host)];
    const refused = this._joinRefusal(s, code, host);
    if (refused !== null) return [_error(s.sid, refused)];

    // A reconnect presents its ticket: it passed Turnstile when it joined.
    // Like a renewal, a ticket skips the widget at most once per interval,
    // so a shared ticket can't mint faster than LOBBY_RENEW allows; a
    // sooner reconnect shows the widget again
    const ticket = typeof request.renew === "string" ? request.renew : "";
    let resumed = this.iceTtlSeconds !== null ?
      this._turnSession(ticket, code, now) :
      null;
    if (
      resumed !== null &&
      now - resumed.at < this.iceTtlSeconds! * 1000 * TURN_RENEW_MIN_FRACTION
    ) resumed = null;
    let gone = false;
    const admission = await Lobby_AdmitCreate({
      ip: s.ip,
      ipKey: Lobby_IpKey(s.ip),
      now,
      ipLimiter: this.joinLimiter,
      turnstile: resumed === null ? this.turnstile : null,
      token: request.turnstile,
      action: TURNSTILE_ACTION_JOIN_ROOM,
      tooMany: "Too many joins. Wait a minute and try again.",
      caps: () => {
        if (s.expired === true) return LOBBY_TIMED_OUT;
        if (this.sessions.get(s.sid) !== s) {
          gone = true;
          return "";
        }
        return this._joinRefusal(s, code, host);
      },
    });
    if (gone) return [];
    if (admission !== null) {
      return [
        "challenge" in admission ?
          _frame(s.sid, LOBBY_VERIFY, admission.challenge) :
          _error(s.sid, admission.error),
      ];
    }
    const peerId = this._newPeerId();
    if (peerId === null) {
      return [_error(s.sid, "Unable to join right now. Please try again.")];
    }

    s.role = "joiner";
    s.joined = code;
    s.peerId = peerId;
    s.alias = request.text;
    s.openedAt = now; // joinerLifetimeMs counts from the join
    this.peers.set(peerId, s);

    let renew: string | null = null;
    if (this.iceTtlSeconds !== null) {
      renew = resumed !== null ? ticket : this._randomCode(TICKET_LENGTH);
      this._putTurnSession(
        renew,
        resumed ?? { room: code, since: now, at: now, until: now },
        now,
      );
    }
    return [
      this._joinerRoomFrame(s, host.room!, renew),
      await this._iceFrame(s, "joiner", now),
    ];
  }

  // The room as a joiner sees it: iceTtl, when the ICE servers expire,
  // tells it how long its TURN credentials last, and renew is the ticket
  // that renews them
  _joinerRoomFrame(
    s: RtcSession,
    room: RtcRoom,
    renew: string | null,
  ): LobbyFrame {
    const record = _roomRecord(room);
    if (this.iceTtlSeconds !== null) record.iceTtl = this.iceTtlSeconds;
    if (renew !== null) record.renew = renew;
    return _frame(s.sid, LOBBY_ROOMS, record);
  }

  // A connected joiner's fresh ICE servers, on a one-request socket. It
  // isn't a join: the player is already counted, so a full room allows it.
  // It needs the ticket its join gave, at most once per renewal interval,
  // for turnSessionMs. With nothing fresh to give it is an error, so the
  // joiner keeps the credentials it has.
  async _renew(
    s: RtcSession,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[]> {
    if (s.role !== null) {
      return [_error(s.sid, "Not available on this connection")];
    }
    const request = _parseJson(data);
    const code = request !== null && typeof request.room === "string" ?
      request.room.trim().toUpperCase() :
      _decoder.decode(data).trim().toUpperCase();
    if (RTC_ROOM_CODE_PATTERN.test(code) === false) {
      return [_error(s.sid, ROOM_NOT_FOUND)];
    }
    if (this.iceTtlSeconds === null) return [_error(s.sid, NO_NEW_ICE)];

    // A bad ticket counts as a miss, like a wrong room code
    const ipKey = Lobby_IpKey(s.ip);
    if (this.joinMissLimiter.canTake(ipKey, now) === false) {
      return [_error(s.sid, TOO_MANY_ATTEMPTS)];
    }
    const ticket = request?.renew;
    const session = this._turnSession(ticket, code, now);
    if (session === null) {
      this.joinMissLimiter.tryTake(ipKey, now);
      return [_error(s.sid, RENEW_REFUSED)];
    }
    const minGap = this.iceTtlSeconds * 1000 * TURN_RENEW_MIN_FRACTION;
    if (now - session.at < minGap) return [_error(s.sid, NO_NEW_ICE)];

    const host = this._findRoom(code, s.ip, now, s.sid);
    if (typeof host === "string") {
      if (host === ROOM_NOT_FOUND) this.store.delete("turn:" + ticket);
      return [_error(s.sid, host)];
    }
    const room = host.room!;
    // Stored before the await, so the same ticket can't mint twice at once
    const before = { ...session };
    this._putTurnSession(ticket as string, session, now);
    const servers = await this._mintIce(s, "joiner", now);
    if (this.sessions.get(s.sid) !== s) return [];
    if (servers.some((server) => server.username !== undefined) === false) {
      // Nothing minted: the joiner's retry a minute later may try again
      this.store.put("turn:" + ticket, before);
      return [_error(s.sid, NO_NEW_ICE)];
    }
    return [
      this._joinerRoomFrame(s, room, ticket as string),
      _frame(s.sid, LOBBY_ICE, servers),
    ];
  }

  _signal(s: RtcSession, data: Uint8Array): LobbyFrame[] {
    if (s.role === null) return [_error(s.sid, "Host or join a room first")];
    const signal = _parseJson(data);
    if (
      signal === null || typeof signal.to !== "string" ||
      SIGNAL_KINDS.has(signal.kind as string) === false
    ) return [];
    const payload = signal.data === undefined ? null : signal.data;

    if (s.role === "joiner") {
      if (signal.to.toUpperCase() !== s.joined) return [];
      const host = this.rooms.get(s.joined);
      if (host === undefined) {
        return [_error(s.sid, ROOM_NOT_FOUND)];
      }
      // The joiner's driver matches replies against the code it used
      s.alias = signal.to;
      return [
        _frame(host.sid, LOBBY_SIGNAL_RELAY, {
          from: s.peerId,
          kind: signal.kind,
          data: payload,
        }),
      ];
    }

    const joiner = this.peers.get(signal.to);
    if (joiner === undefined || joiner.joined !== s.room!.id) return [];
    return [
      _frame(joiner.sid, LOBBY_SIGNAL_RELAY, {
        from: joiner.alias,
        kind: signal.kind,
        data: payload,
      }),
    ];
  }

  async _heartbeat(
    s: RtcSession,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[]> {
    if (s.role !== "host") return [];
    const beat = _parseJson(data);
    const room = s.room!;
    room.lastHeartbeat = now;
    // The host is closing the room: its link is dead from now, not held
    if (beat?.ended === true) {
      this.store.delete("host:" + room.id);
      return [];
    }
    _setPlayers(room, beat?.players);
    const held = this._held(room.id, now);
    if (held !== null && now - held.at >= this.limits.holdRefreshMs) {
      this._hold(room.id, held.ticket, now);
    }
    return await this._refreshIce(s, now);
  }

  // A host keeps its ICE servers for every joiner's new connection, for as
  // long as the room lasts, so a room open past the TURN credentials' TTL
  // would hand joiners expired ones. Mint fresh ones now and then; they
  // reach connections made after this, and an open one at its next ICE
  // restart (webrtc.ts). A failed
  // mint keeps the old ones (STUN only would replace credentials that still
  // work) and tries again a minute later.
  async _refreshIce(s: RtcSession, now: number): Promise<LobbyFrame[]> {
    if (this.iceRefreshMs === null) return [];
    const room = s.room!;
    const iceAt = Number.isFinite(room.iceAt) ? room.iceAt : 0;
    if (now - iceAt < this.iceRefreshMs) return [];
    // Set before the await, so a heartbeat meanwhile doesn't mint too
    room.iceAt = now;
    const servers = await this._mintIce(s, "host", now);
    if (this.sessions.get(s.sid) !== s || s.room !== room) return [];
    if (servers.length === 0) {
      room.iceAt = now - this.iceRefreshMs + ICE_RETRY_MS;
      return [];
    }
    return [_frame(s.sid, LOBBY_ICE, servers)];
  }
}

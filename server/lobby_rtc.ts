// Lobby for browser-hosted rooms: the state machine shared by the Deno lobby
// (server/lobby_server.ts) and the Cloudflare lobby Worker
// (cloudflare/lobby/). The design is docs/design/browser-hosted-rooms.md,
// "Signalling and the lobby". New module, with no C counterpart.
//
// A browser tab hosts a room by sending LOBBY_HOST on a lobby socket it keeps
// open; the room lasts as long as that socket and its heartbeats. A joiner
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
// Durable Object loses its memory when it
// hibernates, so each session's state is a plain record (record()) that the
// caller can store with its socket and hand back to restore().
//
// Frames are [type u8][len u16le][payload], as in server/lobby_server.ts.
// JSON payloads:
//   LOBBY_HOST       { map, maxPlayers, hostName, options, public, turnstile }
//   LOBBY_HEARTBEAT  { players }                 host only, every 30 s
//   LOBBY_SIGNAL     { to, kind, data }          kind: offer | answer | candidate
//   LOBBY_LIST       { rtc: true }               to list public rooms hosted in
//                                                browsers; an empty LIST doesn't
//   LOBBY_JOIN       the room code as text
//   LOBBY_RENEW      the room code as text: a connected joiner's fresh ICE
//                    servers, answered with LOBBY_ROOMS and LOBBY_ICE
// Replies:
//   LOBBY_ROOMS          the room record, after LOBBY_HOST or LOBBY_JOIN; a
//                        joiner's has iceTtl (seconds) with TURN configured
//   LOBBY_ICE            RTCIceServer[] for this client, after LOBBY_ROOMS;
//                        a host may get fresh ones later, in reply to a
//                        heartbeat, for new connections and ICE restarts
//   LOBBY_SIGNAL_RELAY   { from, kind, data }
//   LOBBY_VERIFY         { sitekey, action }: send the request again with a
//                        Turnstile token in `turnstile` (server/turnstile.ts)
//   LOBBY_ERROR          text
// A joiner sees signals from the room under the code it addressed them to; a
// host sees each joiner under a peer id the lobby made up.

import {
  TURNSTILE_ACTION_CREATE_ROOM,
  type TurnstileOutcome,
} from "./turnstile.ts";
import {
  DEFAULT_MAP,
  Room_ClampMaxPlayers,
  Room_SanitizeGameOptions,
  Room_SanitizeHostName,
  Room_SanitizeMapName,
} from "./room_config.ts";
import type { GameOptions } from "./room_config.ts";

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
  options?: GameOptions;
  /** to a joiner: how long its ICE servers last, in seconds */
  iceTtl?: number;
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

/** createRateLimiter's limiter. */
export interface RateLimiter {
  canTake(key: string, now?: number): boolean;
  tryTake(key: string, now?: number): boolean;
  size(): number;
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
  isCodeTaken?: (code: string) => boolean;
  randomBytes?: (n: number) => Uint8Array;
  limits?: RtcLobbyLimits;
  iceTtlSeconds?: number | null;
  turnstile?: RtcTurnstile | null;
  blockedHosts?: string;
}

export const LOBBY_LIST = 0x01;
export const LOBBY_JOIN = 0x02;
export const LOBBY_CREATE = 0x03;
export const LOBBY_HOST = 0x04;
export const LOBBY_SIGNAL = 0x05;
export const LOBBY_HEARTBEAT = 0x06;
export const LOBBY_RENEW = 0x07;
export const LOBBY_ROOMS = 0x81;
export const LOBBY_ERROR = 0x82;
export const LOBBY_ICE = 0x84;
export const LOBBY_SIGNAL_RELAY = 0x85;
export const LOBBY_VERIFY = 0x86;

export const MAX_FRAME_PAYLOAD = 0xffff;

// Codes of rooms hosted in browsers: 8 characters, without the easily
// confused 0, O, 1 and I. Lobby rooms run by Deno have 6-character codes,
// so the two never collide, and a code from a browser room that has ended
// doesn't make the Deno lobby start a room under it (its JOIN re-creates
// unknown 6-character codes). A private room's code is all that keeps it
// private: 32^8 is about 10^12.
export const RTC_ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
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
  joinMissesPerIpPerWindow: 20, // JOINs for unknown room codes per IP per window
  joinMissWindowMs: 60 * 1000,
  joinsPerIpPerWindow: 10, // JOINs that found a room, per IP per window
  joinWindowMs: 60 * 1000, // (each one may mint TURN credentials)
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

/**
 * LOBBY_ERROR for a LOBBY_HOST or LOBBY_JOIN on a socket the lobby gave up
 * on before it could answer. It must not start with "Room not found", which
 * a client reads as the room having ended.
 */
export const LOBBY_TIMED_OUT = "The lobby timed out. Try again.";

const ROOM_NOT_FOUND = "Room not found. The game may have ended.";

// A public room's name is its host's player name, so the error says so
const NAME_NOT_ALLOWED =
  "That name can't be listed. Change your player name, or host a private room.";
const HOST_BLOCKED = "This lobby doesn't allow rooms from your network.";

// A link in a name: a scheme, "www." or a host name under a common ending
const ROOM_NAME_LINK =
  /:\/\/|\bwww\.|[a-z0-9-]\.(?:com|net|org|gg|io|xyz|ru|ly|tv|me|co|info|link|site|online|top|shop|app|dev)(?![a-z0-9])/;

// Words refused in a public room's name. Only whole words match (and their
// plurals), so a word that merely contains one passes. Short on purpose: it
// stops the obvious, and BLOCKED_HOSTS is for whoever gets around it.
const ROOM_NAME_BLOCKED_WORDS = new Set([
  "asshole",
  "bitch",
  "cunt",
  "faggot",
  "fuck",
  "fucker",
  "fucking",
  "kike",
  "motherfucker",
  "nigga",
  "nigger",
  "porn",
  "retard",
  "shit",
  "slut",
  "whore",
]);

const SIGNAL_KINDS = new Set(["offer", "answer", "candidate"]);
const PEER_ID_PATTERN = /^p[A-HJ-NP-Z2-9]{12}$/;

const _encoder = new TextEncoder();
const _decoder = new TextDecoder();

/**
 * [type u8][len u16le][payload]. Throws a RangeError if the payload does not
 * fit the 16-bit length.
 */
export function Lobby_EncodeFrame(type: number, data: Uint8Array): Uint8Array {
  if (data.length > MAX_FRAME_PAYLOAD) {
    throw new RangeError(
      "Lobby frame payload too large (" + data.length + " > " +
        MAX_FRAME_PAYLOAD + " bytes)",
    );
  }
  const frame = new Uint8Array(3 + data.length);
  frame[0] = type;
  frame[1] = data.length & 0xff;
  frame[2] = (data.length >> 8) & 0xff;
  frame.set(data, 3);
  return frame;
}

/**
 * One whole frame (one WebSocket message) as { type, data }, or null if
 * malformed.
 */
export function Lobby_DecodeFrame(
  bytes: unknown,
): { type: number; data: Uint8Array } | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 3) return null;
  const length = bytes[1] | (bytes[2] << 8);
  if (bytes.length !== 3 + length) return null;
  return { type: bytes[0], data: bytes.subarray(3) };
}

/**
 * What the per-IP limits count `ip` under: an IPv6 address's /64, since one
 * client usually has all of it, and anything else (IPv4, IPv4-mapped IPv6,
 * "unknown") as it is. BLOCKED_HOSTS and Turnstile take the whole address.
 */
export function Lobby_IpKey(ip: string): string {
  if (ip.includes(":") === false || ip.includes(".")) return ip;
  const halves = ip.toLowerCase().split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail = halves.length < 2 || halves[1] === "" ?
    [] :
    halves[1].split(":");
  const zeros = 8 - head.length - tail.length;
  if (halves.length === 1 ? zeros !== 0 : zeros < 1) return ip;
  const groups = [...head, ...new Array(zeros).fill("0"), ...tail]
    .map((g) => Number.parseInt(g, 16));
  if (groups.some((g) => Number.isNaN(g) || g > 0xffff)) return ip;
  // IPv4-mapped written in hex: its /64 would be every IPv4 address
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return ip;
  }
  return groups.slice(0, 4).map((g) => g.toString(16)).join(":") + "::/64";
}

/**
 * Sliding-window rate limiter keyed by string (client IP, or '*' for global).
 * Its hits live in memory only: a Durable Object that leaves memory starts
 * again with none.
 */
export function createRateLimiter(
  limit: number,
  windowMs: number,
): RateLimiter {
  const hits = new Map<string, number[]>();
  let lastSweep = -Infinity;

  // Drop the key's hits older than the window, and the key once it has none
  function expire(key: string, times: number[], now: number) {
    let n = 0;
    while (n < times.length && now - times[n] >= windowMs) n++;
    if (n > 0) times.splice(0, n);
    if (times.length === 0) hits.delete(key);
  }

  // Walk every key at most once per window, so a check doesn't cost O(keys)
  function sweep(now: number) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, times] of hits) expire(key, times, now);
  }

  return {
    // True if `key` may act now (does not record a hit)
    canTake(key: string, now = Date.now()): boolean {
      sweep(now);
      const times = hits.get(key);
      if (times === undefined) return true;
      expire(key, times, now);
      return times.length < limit;
    },
    // True if `key` may act now (and records the hit)
    tryTake(key: string, now = Date.now()): boolean {
      if (this.canTake(key, now) === false) return false;
      let times = hits.get(key);
      if (times === undefined) {
        times = [];
        hits.set(key, times);
      }
      times.push(now);
      return true;
    },
    size() {
      return hits.size;
    },
  };
}

/**
 * True if the public room list may show `name` (a sanitised host name): no
 * link and no blocked word, whatever the case, accents or width.
 */
export function Lobby_RoomNameAllowed(name: string): boolean {
  const plain = name.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase();
  if (ROOM_NAME_LINK.test(plain)) return false;
  return plain.split(/[^a-z]+/).every((word) =>
    ROOM_NAME_BLOCKED_WORDS.has(word) === false &&
    (word.endsWith("s") === false ||
      ROOM_NAME_BLOCKED_WORDS.has(word.slice(0, -1)) === false)
  );
}

/**
 * BLOCKED_HOSTS as a set: comma-separated client IP addresses that may not
 * host rooms, lowercased. Unset or empty blocks nobody.
 */
export function Lobby_ParseBlockedHosts(value: unknown): Set<string> {
  if (typeof value !== "string") return new Set();
  return new Set(
    value.split(",")
      .map((ip) => ip.trim().toLowerCase())
      .filter((ip) => ip.length > 0),
  );
}

/**
 * True if a LOBBY_LIST payload asks for rooms hosted in browsers too. Older
 * clients send an empty LIST and would try to reach a listed room on a port.
 */
export function Lobby_WantsRtcRooms(data: Uint8Array): boolean {
  if (data.length === 0) return false;
  const request = _parseJson(data);
  return request !== null && request.rtc === true;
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
  if (room.options !== undefined) record.options = room.options;
  return record;
}

export class RtcLobby {
  iceServers: (ip: string, role: RtcRole) => unknown;
  iceRefreshMs: number | null;
  iceTtlSeconds: number | null;
  turnstile: RtcTurnstile | null;
  isCodeTaken: (code: string) => boolean;
  randomBytes: (n: number) => Uint8Array;
  limits: RtcLobbyLimits;
  /** client IPs that may not host (BLOCKED_HOSTS) */
  blockedHosts: Set<string>;
  /** session id -> session */
  sessions: Map<string, RtcSession>;
  /** room code -> host session */
  rooms: Map<string, RtcSession>;
  /** peer id -> joiner session */
  peers: Map<string, RtcSession>;
  /** ids of dropped sessions, until prune() returns them */
  expired: string[];
  hostLimiter: RateLimiter;
  joinMissLimiter: RateLimiter;
  joinLimiter: RateLimiter;
  messageLimiter: RateLimiter;

  /**
   * iceServers( ip, role ): RTCIceServer[] (or a Promise of one) for a
   * client that has just hosted or joined. isCodeTaken( code ): true if the
   * caller already uses a room code. randomBytes( n ): n random bytes.
   * iceTtlSeconds: how long those servers' credentials last, which a joiner
   * is told so it can renew them (null: they don't expire).
   * turnstile( token, ip, action ): Turnstile_Check's answer for a
   * LOBBY_HOST's token (server/turnstile.ts), or null for no check.
   * iceRefreshMs: once a host's ICE servers are this old, its next
   * heartbeat mints fresh ones and sends them as LOBBY_ICE (null: never,
   * for STUN only or credentials that outlast any room).
   * blockedHosts: the BLOCKED_HOSTS setting (Lobby_ParseBlockedHosts).
   */
  constructor({
    iceServers = () => RTC_DEFAULT_ICE_SERVERS,
    iceRefreshMs = null,
    iceTtlSeconds = null,
    isCodeTaken = () => false,
    randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n)),
    limits = RTC_LOBBY_LIMITS,
    turnstile = null,
    blockedHosts = "",
  }: RtcLobbyOptions = {}) {
    this.blockedHosts = Lobby_ParseBlockedHosts(blockedHosts);
    this.iceServers = iceServers;
    this.iceRefreshMs = iceRefreshMs;
    this.iceTtlSeconds = iceTtlSeconds;
    this.turnstile = turnstile;
    this.isCodeTaken = isCodeTaken;
    this.randomBytes = randomBytes;
    this.limits = limits;
    this.sessions = new Map();
    this.rooms = new Map();
    this.peers = new Map();
    this.expired = [];
    this.hostLimiter = createRateLimiter(
      limits.hostsPerIpPerWindow,
      limits.hostWindowMs,
    );
    this.joinMissLimiter = createRateLimiter(
      limits.joinMissesPerIpPerWindow,
      limits.joinMissWindowMs,
    );
    this.joinLimiter = createRateLimiter(
      limits.joinsPerIpPerWindow,
      limits.joinWindowMs,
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
      session.room = { ...room };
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
   * lobby handles (LOBBY_LIST, LOBBY_CREATE, and LOBBY_JOIN for a code that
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

  /**
   * The LOBBY_ERROR text for a LOBBY_JOIN of browser-room code `code` over a
   * transport that can't keep a socket open to signal. It says whether the
   * room exists, so it shares the limit on misses.
   */
  refuseJoin(code: string, ip: string, now: number): string {
    const found = this._findRoom(code, ip, now, null);
    return typeof found === "string" ?
      found :
      "This room is hosted in a browser. Join it over WebSocket.";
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
    for (const s of stale) {
      s.expired = true;
      this.close(s.sid);
      this.expired.push(s.sid);
    }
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
      return "Too many attempts. Wait a minute and try again.";
    }
    this._expire(now, keep);
    const host = this.rooms.get(code);
    if (host !== undefined) return host;
    this.joinMissLimiter.tryTake(Lobby_IpKey(ip), now);
    return ROOM_NOT_FOUND;
  }

  _count(predicate: (s: RtcSession) => boolean): number {
    let n = 0;
    for (const s of this.sessions.values()) if (predicate(s)) n++;
    return n;
  }

  _randomCode(length: number, alphabet: string): string {
    const bytes = this.randomBytes(length);
    let code = "";
    // 256 is a multiple of 32, so this has no modulo bias
    for (let i = 0; i < length; i++) {
      code += alphabet[bytes[i] % alphabet.length];
    }
    return code;
  }

  _newRoomCode(): string | null {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = this._randomCode(
        RTC_ROOM_CODE_LENGTH,
        RTC_ROOM_CODE_ALPHABET,
      );
      if (this.rooms.has(code) === false && this.isCodeTaken(code) !== true) {
        return code;
      }
    }
    return null;
  }

  _newPeerId(): string | null {
    for (let attempt = 0; attempt < 10; attempt++) {
      const id = "p" + this._randomCode(12, RTC_ROOM_CODE_ALPHABET);
      if (this.peers.has(id) === false) return id;
    }
    return null;
  }

  // The ICE servers to give session s, filtered; [] if minting failed
  async _mintIce(s: RtcSession, role: RtcRole): Promise<IceServer[]> {
    try {
      return Lobby_FilterIceServers(await this.iceServers(s.ip, role));
    } catch {
      return [];
    }
  }

  async _iceFrame(s: RtcSession, role: RtcRole): Promise<LobbyFrame> {
    let servers = await this._mintIce(s, role);
    if (servers.length === 0) servers = RTC_DEFAULT_ICE_SERVERS;
    return _frame(s.sid, LOBBY_ICE, servers);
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
    if (this.isBlockedHost(s.ip)) return [_error(s.sid, HOST_BLOCKED)];
    this._expire(now, s.sid);
    const config = _parseJson(data);
    if (config === null) return [_error(s.sid, "Invalid room config")];

    let map = DEFAULT_MAP;
    if (config.map !== undefined && config.map !== null && config.map !== "") {
      const named = Room_SanitizeMapName(config.map);
      if (named === null) return [_error(s.sid, "Invalid map name")];
      map = named;
    }
    // Only the public list shows a name to strangers
    const hostName = Room_SanitizeHostName(config.hostName);
    const isPublic = config.public === true;
    if (isPublic && Lobby_RoomNameAllowed(hostName) === false) {
      return [_error(s.sid, NAME_NOT_ALLOWED)];
    }

    // A request with a token spends host budget before Siteverify sees
    // it, so bad tokens can't make the lobby call Siteverify without
    // bound. The checks below run after the await, so nothing changes
    // between them and the room's creation.
    let budgetTaken = false;
    if (this.turnstile !== null) {
      if (typeof config.turnstile === "string" && config.turnstile !== "") {
        if (this.hostLimiter.tryTake(Lobby_IpKey(s.ip), now) === false) {
          return [
            _error(
              s.sid,
              "Too many rooms created. Wait a minute and try again.",
            ),
          ];
        }
        budgetTaken = true;
      }
      const gate = await this.turnstile(
        config.turnstile,
        s.ip,
        TURNSTILE_ACTION_CREATE_ROOM,
      );
      if (gate !== null) {
        return [
          "challenge" in gate ?
            _frame(s.sid, LOBBY_VERIFY, gate.challenge) :
            _error(s.sid, gate.error),
        ];
      }
    }
    // While Siteverify answered, another request may have dropped this
    // session, its socket may have closed, or another LOBBY_HOST on it may
    // have won
    if (s.expired === true) return [_error(s.sid, LOBBY_TIMED_OUT)];
    if (this.sessions.get(s.sid) !== s) return [];
    if (s.role !== null) {
      return [_error(s.sid, "This connection already has a room")];
    }

    if (this.rooms.size >= this.limits.maxRooms) {
      return [
        _error(
          s.sid,
          "Room limit reached (" + this.limits.maxRooms +
            " rooms). Try again later.",
        ),
      ];
    }
    if (
      this._count((o) =>
        Lobby_IpKey(o.ip) === Lobby_IpKey(s.ip) && o.role === "host"
      ) >=
        this.limits.maxHostsPerIp
    ) {
      return [
        _error(
          s.sid,
          "You already host " + this.limits.maxHostsPerIp +
            " rooms. Close one first.",
        ),
      ];
    }
    if (
      budgetTaken === false &&
      this.hostLimiter.tryTake(Lobby_IpKey(s.ip), now) === false
    ) {
      return [
        _error(s.sid, "Too many rooms created. Wait a minute and try again."),
      ];
    }
    const code = this._newRoomCode();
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
    const options = Room_SanitizeGameOptions(config.options);
    if (options !== undefined) room.options = options;

    s.role = "host";
    s.room = room;
    this.rooms.set(code, s);
    return [
      _frame(s.sid, LOBBY_ROOMS, _roomRecord(room)),
      await this._iceFrame(s, "host"),
    ];
  }

  async _join(
    s: RtcSession,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[] | null> {
    const text = _decoder.decode(data).trim();
    const code = text.toUpperCase();
    if (RTC_ROOM_CODE_PATTERN.test(code) === false) return null;

    const host = this._findRoom(code, s.ip, now, s.sid);
    if (typeof host === "string") return [_error(s.sid, host)];
    if (s.role !== null) {
      return [_error(s.sid, "This connection already has a room")];
    }
    // Joiners still signalling count too: the host's heartbeat doesn't
    // know them yet
    const pending = this._count((o) => o.joined === code);
    const room = host.room!;
    if (room.players + pending >= room.maxPlayers) {
      return [
        _error(
          s.sid,
          "Room is full (" + room.players + "/" + room.maxPlayers +
            " players)",
        ),
      ];
    }
    const key = Lobby_IpKey(s.ip);
    const mine = (o: RtcSession) =>
      o.role === "joiner" && Lobby_IpKey(o.ip) === key;
    if (
      this._count(mine) >= this.limits.maxJoinersPerIp ||
      this._count((o) => mine(o) && o.joined === code) >=
        this.limits.maxJoinersPerIpPerRoom
    ) {
      return [_error(s.sid, "Too many joins in progress. Try again shortly.")];
    }
    if (this.joinLimiter.tryTake(Lobby_IpKey(s.ip), now) === false) {
      return [_error(s.sid, "Too many joins. Wait a minute and try again.")];
    }
    const peerId = this._newPeerId();
    if (peerId === null) {
      return [_error(s.sid, "Unable to join right now. Please try again.")];
    }

    s.role = "joiner";
    s.joined = code;
    s.peerId = peerId;
    s.alias = text;
    s.openedAt = now; // joinerLifetimeMs counts from the join
    this.peers.set(peerId, s);
    return [
      this._joinerRoomFrame(s, room),
      await this._iceFrame(s, "joiner"),
    ];
  }

  // The room as a joiner sees it: iceTtl, when the ICE servers expire,
  // tells it how long its TURN credentials last
  _joinerRoomFrame(s: RtcSession, room: RtcRoom): LobbyFrame {
    const record = _roomRecord(room);
    if (this.iceTtlSeconds !== null) record.iceTtl = this.iceTtlSeconds;
    return _frame(s.sid, LOBBY_ROOMS, record);
  }

  // A connected joiner's fresh ICE servers, on a one-request socket. It
  // isn't a join: the player is already counted, so a full room allows it.
  // It spends the join limit, so renewing mints no more than joining could.
  // With nothing fresh to give it is an error, so the joiner keeps the
  // credentials it has.
  async _renew(
    s: RtcSession,
    data: Uint8Array,
    now: number,
  ): Promise<LobbyFrame[]> {
    if (s.role !== null) {
      return [_error(s.sid, "Not available on this connection")];
    }
    const code = _decoder.decode(data).trim().toUpperCase();
    if (RTC_ROOM_CODE_PATTERN.test(code) === false) {
      return [_error(s.sid, ROOM_NOT_FOUND)];
    }
    const host = this._findRoom(code, s.ip, now, s.sid);
    if (typeof host === "string") return [_error(s.sid, host)];
    if (this.joinLimiter.tryTake(Lobby_IpKey(s.ip), now) === false) {
      return [_error(s.sid, "Too many joins. Wait a minute and try again.")];
    }
    const room = host.room!;
    const servers = await this._mintIce(s, "joiner");
    if (this.sessions.get(s.sid) !== s) return [];
    if (servers.some((server) => server.username !== undefined) === false) {
      return [_error(s.sid, "No new ICE servers. Try again later.")];
    }
    return [
      this._joinerRoomFrame(s, room),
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
    if (
      beat !== null && typeof beat.players === "number" &&
      Number.isFinite(beat.players)
    ) {
      room.players = Math.max(
        0,
        Math.min(room.maxPlayers, Math.trunc(beat.players)),
      );
    }
    return await this._refreshIce(s, now);
  }

  // A host keeps its ICE servers for every joiner's new connection, for as
  // long as the room lasts, so a room open past the TURN credentials' TTL
  // would hand joiners expired ones. Mint fresh ones now and then; they
  // reach connections made after this, and an open one at its next ICE
  // restart (net_webrtc.ts). A failed
  // mint keeps the old ones (STUN only would replace credentials that still
  // work) and tries again a minute later.
  async _refreshIce(s: RtcSession, now: number): Promise<LobbyFrame[]> {
    if (this.iceRefreshMs === null) return [];
    const room = s.room!;
    const iceAt = Number.isFinite(room.iceAt) ? room.iceAt : 0;
    if (now - iceAt < this.iceRefreshMs) return [];
    // Set before the await, so a heartbeat meanwhile doesn't mint too
    room.iceAt = now;
    const servers = await this._mintIce(s, "host");
    if (this.sessions.get(s.sid) !== s || s.room !== room) return [];
    if (servers.length === 0) {
      room.iceAt = now - this.iceRefreshMs + ICE_RETRY_MS;
      return [];
    }
    return [_frame(s.sid, LOBBY_ICE, servers)];
  }
}

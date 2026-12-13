// The lobby wire protocol and the policy both lobbies share: frames, their
// type bytes, the per-IP key and rate limiter, and the public room-name
// filter. Used by the Deno lobby (lobby_server.ts), the browser-room state
// machine (lobby_rtc.ts) and the Cloudflare lobby Worker (lobby/worker/).
// New module, with no C counterpart. Nothing here uses Deno, Worker or socket
// APIs.
//
// A frame is [type u8][len u16le][payload]. Client requests have types below
// 0x80, lobby replies 0x80 and up; lobby_rtc.ts lists the JSON payloads.

import {
  TURNSTILE_ACTION_CREATE_ROOM,
  type TurnstileOutcome,
} from "./turnstile.ts";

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

/** createRateLimiter's limiter. */
export interface RateLimiter {
  canTake(key: string, now?: number): boolean;
  tryTake(key: string, now?: number): boolean;
  size(): number;
}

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
 * again with none (createStoredRateLimiter keeps them).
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
 * A synchronous key-value store for the limits and records that must outlive
 * the lobby's memory: the same calls as a SQLite-backed Durable Object's
 * ctx.storage.kv, which the Cloudflare lobby passes (lobby/worker/). Values
 * are plain JSON-able objects; one with a numeric `until` is dropped by
 * Lobby_StoreSweep once `until` has passed.
 */
export interface LobbyStore {
  /** The value, or undefined for a missing key. */
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
  list(options: { prefix: string }): Iterable<[string, unknown]>;
}

/** A LobbyStore in memory: the Deno lobby's, which never loses its memory. */
export function createMemoryStore(): LobbyStore {
  const entries = new Map<string, unknown>();
  return {
    get: (key) => entries.get(key),
    put: (key, value) => {
      entries.set(key, value);
    },
    delete: (key) => entries.delete(key),
    *list({ prefix }) {
      for (const entry of [...entries]) {
        if (entry[0].startsWith(prefix)) yield entry;
      }
    },
  };
}

/**
 * A memory cache in front of a durable store, which never throws: a failed
 * read is a miss and a failed write keeps the value in memory only. A Durable
 * Object's storage refuses writes past the Free plan's daily allowance, and
 * the lobby then keeps working with the limits in memory, as it did before
 * they were stored.
 */
export function createCachedStore(durable: LobbyStore): LobbyStore {
  const cache = createMemoryStore();
  return {
    get(key) {
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      let value: unknown;
      try {
        value = durable.get(key);
      } catch {
        return undefined;
      }
      if (value !== undefined) cache.put(key, value);
      return value;
    },
    put(key, value) {
      cache.put(key, value);
      try {
        durable.put(key, value);
      } catch { /* memory only */ }
    },
    delete(key) {
      const had = cache.delete(key);
      try {
        return durable.delete(key) === true || had === true;
      } catch {
        return had;
      }
    },
    *list({ prefix }) {
      const seen = new Set<string>();
      for (const entry of cache.list({ prefix })) {
        seen.add(entry[0]);
        yield entry;
      }
      let stored: [string, unknown][] = [];
      try {
        stored = [...durable.list({ prefix })];
      } catch { /* memory only */ }
      for (const entry of stored) {
        if (seen.has(entry[0]) === false) yield entry;
      }
    },
  };
}

/** Drop the entries under `prefix` whose `until` has passed. */
export function Lobby_StoreSweep(
  store: LobbyStore,
  prefix: string,
  now: number,
): void {
  const stale: string[] = [];
  for (const [key, value] of store.list({ prefix })) {
    const until = value !== null && typeof value === "object" ?
      (value as Record<string, unknown>).until :
      undefined;
    if (typeof until !== "number" || until <= now) stale.push(key);
  }
  for (const key of stale) store.delete(key);
}

/**
 * createRateLimiter's sliding window, with its hits in `store` under
 * "rate:<name>:<key>", so the limit holds exactly however often the lobby
 * loses its memory. Each hit is one write: use it for requests, not for
 * every frame.
 */
export function createStoredRateLimiter(
  store: LobbyStore,
  name: string,
  limit: number,
  windowMs: number,
): RateLimiter {
  const prefix = "rate:" + name + ":";

  // The key's hits still in the window
  function recent(key: string, now: number): number[] {
    const value = store.get(prefix + key);
    if (value === null || typeof value !== "object") return [];
    const hits = (value as Record<string, unknown>).hits;
    if (Array.isArray(hits) === false) return [];
    return hits.filter((t): t is number =>
      typeof t === "number" && now - t < windowMs
    );
  }

  return {
    canTake(key: string, now = Date.now()): boolean {
      return recent(key, now).length < limit;
    },
    tryTake(key: string, now = Date.now()): boolean {
      const hits = recent(key, now);
      if (hits.length >= limit) return false;
      hits.push(now);
      store.put(prefix + key, { hits, until: now + windowMs });
      return true;
    },
    size() {
      return [...store.list({ prefix })].length;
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

/** The LOBBY_ERROR for a room request over the per-IP creation budget. */
export const LOBBY_TOO_MANY_CREATES =
  "Too many rooms created. Wait a minute and try again.";

/** What Lobby_AdmitCreate needs: the request, the budget and the caps. */
export interface CreateAdmissionRequest {
  /** The request's client IP, as Siteverify sees it. */
  ip: string;
  /** Its key in ipLimiter (Lobby_IpKey, or the IP itself). */
  ipKey: string;
  now: number;
  /** The per-IP creation budget. */
  ipLimiter: RateLimiter;
  /** The lobby's Turnstile check, or null when it has none. */
  turnstile:
    | ((
      token: unknown,
      ip: string,
      action: string,
    ) => TurnstileOutcome | Promise<TurnstileOutcome>)
    | null;
  /** The request's Turnstile token, if any. */
  token: unknown;
  /** The Turnstile action (TURNSTILE_ACTION_CREATE_ROOM if unset). */
  action?: string;
  /** The error past the per-IP budget (LOBBY_TOO_MANY_CREATES if unset). */
  tooMany?: string;
  /**
   * The store's own caps (room count, rooms per owner...), run after
   * Siteverify answers: an error message, or null to allow.
   */
  caps: () => string | null;
}

/**
 * Whether a room may be created (or, with `action` and `tooMany` set, a
 * browser-hosted room joined), in the order both lobbies use: a request
 * with a token spends its per-IP budget before Siteverify sees it, so bad
 * tokens can't make the lobby call Siteverify without bound; a challenge or
 * a refused token fails closed; then the store's caps; then, for a request
 * that sent no token, the per-IP budget. Returns null when allowed (the
 * per-IP budget spent), else the challenge to send or the error.
 * Everything after the Siteverify await is synchronous, so nothing changes
 * between the caps and the caller creating the room.
 */
export async function Lobby_AdmitCreate(
  req: CreateAdmissionRequest,
): Promise<{ challenge: unknown } | { error: string } | null> {
  const tooMany = req.tooMany ?? LOBBY_TOO_MANY_CREATES;
  let budgetTaken = false;
  if (req.turnstile !== null) {
    if (typeof req.token === "string" && req.token !== "") {
      if (req.ipLimiter.tryTake(req.ipKey, req.now) === false) {
        return { error: tooMany };
      }
      budgetTaken = true;
    }
    const gate = await req.turnstile(
      req.token,
      req.ip,
      req.action ?? TURNSTILE_ACTION_CREATE_ROOM,
    );
    if (gate !== null) return gate;
  }
  const denied = req.caps();
  if (denied !== null) return { error: denied };
  if (
    budgetTaken === false && req.ipLimiter.tryTake(req.ipKey, req.now) === false
  ) {
    return { error: tooMany };
  }
  return null;
}

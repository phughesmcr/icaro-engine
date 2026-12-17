// Origin: Icaro
// The secret a client sends in its hello for one room (HELLO_SECRET_BYTES
// random bytes), so a server that held its place while the connection was
// down knows it when it comes back (sv_holdtime). One per room, so a host
// can't tell a player from room to room. Kept in localStorage with an expiry,
// or for the session only where there is none. Never logged, never in a URL.

import { HELLO_SECRET_BYTES } from "./framing.ts";

/**
 * How long a secret stays after the client last used it, a little over the
 * longest hold a server is likely to give (sv_holdtime is 120 s by default).
 */
export const RESUME_SECRET_TTL_MS = 5 * 60 * 1000;

const KEY_PREFIX = "icaro.resume.";

/** The secrets of this session, for where localStorage is unavailable or full */
const _memory = new Map<string, { secret: Uint8Array; expires: number }>();

/**
 * The room a secret belongs to, from a connect address that has passed its
 * driver's validation ("rtc:<code>", or a ws:/wss: address).
 */
export function netResumeRoom(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith("rtc:") ?
    "rtc:" + host.slice(4) :
    lower.slice(0, 200);
}

function _storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // Deno without --location, or storage blocked
  }
}

function _hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
  }
  return out;
}

function _unhex(text: unknown): Uint8Array | null {
  if (typeof text !== "string" || text.length !== HELLO_SECRET_BYTES * 2) {
    return null;
  }
  const out = new Uint8Array(HELLO_SECRET_BYTES);
  for (let i = 0; i < out.length; i++) {
    const byte = parseInt(text.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) return null;
    out[i] = byte;
  }
  return out;
}

/**
 * The secret for room, made the first time and kept across the silent
 * retries and the typed `reconnect`. Each use renews its expiry.
 */
export function netResumeSecret(
  room: string,
  now = Date.now(),
): Uint8Array {
  const key = KEY_PREFIX + room;
  const expires = now + RESUME_SECRET_TTL_MS;
  const store = _storage();
  let secret: Uint8Array | null = null;

  const mem = _memory.get(key);
  if (mem !== undefined && mem.expires > now) secret = mem.secret;

  if (secret === null && store !== null) {
    try {
      const saved = JSON.parse(store.getItem(key) ?? "null");
      if (saved !== null && typeof saved === "object" && saved.e > now) {
        secret = _unhex(saved.s);
      }
    } catch {
      secret = null;
    }
  }

  if (secret === null) {
    secret = crypto.getRandomValues(new Uint8Array(HELLO_SECRET_BYTES));
  }

  _memory.set(key, { secret, expires });
  if (store !== null) {
    try {
      store.setItem(key, JSON.stringify({ s: _hex(secret), e: expires }));
    } catch {
      // full or blocked: the session's copy in _memory stands
    }
  }
  return secret.slice();
}

/** Forgets room's secret: the player left on purpose. */
export function netResumeForget(room: string): void {
  const key = KEY_PREFIX + room;
  _memory.delete(key);
  try {
    _storage()?.removeItem(key);
  } catch {
    // nothing to remove
  }
}

// Origin: Icaro
// The secret a client sends in its hello for one room (HELLO_SECRET_BYTES
// random bytes), so a server that held its place while the connection was
// down knows it when it comes back (sv_holdtime). One per room, so a host
// can't tell a player from room to room, and one per tab: it is kept in
// sessionStorage, which survives a reload and a discarded tab's restore but
// isn't shared with another tab of the browser. Where there is none, or it is
// full, it lasts for the session in memory. Never logged, never in a URL.

import { HELLO_SECRET_BYTES } from "./framing.ts";

const KEY_PREFIX = "icaro.resume.";

/** The secrets of this session, for where sessionStorage is unavailable or full */
const _memory = new Map<string, Uint8Array>();

/**
 * The room a secret belongs to, from a connect address that has passed its
 * driver's validation ("rtc:<code>", or a ws:/wss: address).
 */
export function netResumeRoom(host: string): string {
  // the scheme and host are not case sensitive, a path is
  if (/^rtc:/i.test(host)) return "rtc:" + host.slice(4);
  const m = /^(wss?:\/\/[^/?#]*)(.*)$/i.exec(host);
  return m !== null ?
    (m[1].toLowerCase() + m[2]).slice(0, 200) :
    host.toLowerCase().slice(0, 200);
}

function _storage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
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
  // parseInt takes "0g" as 0 and " 1" as 1: only whole hex is a secret
  if (typeof text !== "string" || !/^[0-9a-f]{32}$/.test(text)) {
    return null;
  }
  const out = new Uint8Array(HELLO_SECRET_BYTES);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * The secret for room, made the first time and kept across the silent
 * retries and the typed `reconnect`.
 */
export function netResumeSecret(room: string): Uint8Array {
  const key = KEY_PREFIX + room;
  const store = _storage();
  let secret: Uint8Array | null = _memory.get(key) ?? null;

  if (secret === null && store !== null) {
    try {
      secret = _unhex(store.getItem(key));
    } catch {
      secret = null;
    }
  }

  if (secret === null) {
    secret = crypto.getRandomValues(new Uint8Array(HELLO_SECRET_BYTES));
    _memory.set(key, secret);
    try {
      store?.setItem(key, _hex(secret));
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

/** Forgets every room's secret: the player quit. */
export function netResumeForgetAll(): void {
  _memory.clear();
  try {
    const store = _storage();
    if (store === null) return;
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key !== null && key.startsWith(KEY_PREFIX)) store.removeItem(key);
    }
  } catch {
    // nothing to remove
  }
}

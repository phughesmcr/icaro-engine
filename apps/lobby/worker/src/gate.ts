// The lobby Worker's checks before a request reaches the Durable Object:
// path, WebSocket upgrade, the page's Origin and a per-IP connection rate.
// Kept out of worker.ts (which imports cloudflare:workers) so Deno tests can
// run it. A request turned away here never wakes the Durable Object, so it
// costs one Worker request and no Durable Object request.

import { Lobby_IpKey } from "../../lobby_protocol.ts";

/** A Workers rate-limit binding */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** What the gate reads of the Worker's bindings and variables */
export interface GateEnv {
  /** Comma-separated origins (Lobby_ParseOrigins) */
  LOBBY_ORIGINS?: string;
  LOBBY_CONNECT_LIMIT?: RateLimit;
}

/**
 * Whether `origin` (a request's Origin header, or null) may open a socket.
 * An empty list accepts every request. A set list accepts only those
 * origins, and turns away a request with no Origin at all.
 */
export function Lobby_OriginAllowed(
  origin: string | null,
  allowed: readonly string[],
): boolean {
  // The list stops other sites' pages from using this lobby (and its TURN
  // relays) through their visitors' browsers, which always send Origin on a
  // WebSocket upgrade. A non-browser client can send any Origin, so this
  // is a filter for browsers, not a check on scripts (curl, a bare WebSocket
  // library): Turnstile on hosting and joining, and the Durable Object's
  // stored per-IP and per-session budgets, are what hold them. Deno clients
  // (the headless host, the agent MCP server) send no Origin, so they are
  // refused too, but they lose nothing: this lobby serves only rooms hosted
  // in browsers, and Deno has no RTCPeerConnection to join one. The local
  // lobby (apps/lobby/local_lobby.ts) doesn't use this gate.
  if (allowed.length === 0) return true;
  if (origin === null) return false;
  return allowed.includes(origin.toLowerCase());
}

/**
 * LOBBY_ORIGINS as a list: comma-separated origins such as
 * "https://quake.example.com", lowercased, with no trailing slash. Unset or
 * empty means any origin, or none.
 */
export function Lobby_ParseOrigins(value: string | undefined): string[] {
  if (typeof value !== "string") return [];
  return value.split(",")
    .map((origin) => origin.trim().toLowerCase().replace(/\/+$/, ""))
    .filter((origin) => origin.length > 0);
}

/**
 * Call a Workers rate-limit binding for `key`. True if the request may go
 * ahead: also when the binding isn't configured, or fails (fail open: the
 * Durable Object's own limits still apply).
 */
export async function Lobby_RateLimitOk(
  limiter: RateLimit | null | undefined,
  key: string,
): Promise<boolean> {
  if (limiter === undefined || limiter === null) return true;
  try {
    const { success } = await limiter.limit({ key });
    return success !== false;
  } catch {
    return true;
  }
}

/**
 * The Response to turn `request` away with, or null to pass it to the
 * Durable Object. env holds LOBBY_ORIGINS and the LOBBY_CONNECT_LIMIT
 * binding (both optional).
 */
export async function Lobby_Gate(
  request: Request,
  env: GateEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (/\/lobby\/?$/.test(url.pathname) === false) {
    return new Response(
      "Icaro Engine lobby: the WebSocket endpoint is /lobby. Rooms here are hosted in browsers.\n",
      { status: 404 },
    );
  }
  if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
    return new Response("WebSocket only\n", {
      status: 426,
      headers: { upgrade: "websocket" },
    });
  }
  const origins = Lobby_ParseOrigins(env.LOBBY_ORIGINS);
  if (Lobby_OriginAllowed(request.headers.get("origin"), origins) === false) {
    return new Response("Origin not allowed\n", { status: 403 });
  }
  // Set by Cloudflare's edge, so a client can't forge it. Absent only under
  // wrangler dev, where every client shares the "unknown" bucket.
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (
    await Lobby_RateLimitOk(env.LOBBY_CONNECT_LIMIT, Lobby_IpKey(ip)) === false
  ) {
    return new Response("Too many requests\n", {
      status: 429,
      headers: { "retry-after": "60" },
    });
  }
  return null;
}

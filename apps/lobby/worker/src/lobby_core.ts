// The lobby Durable Object's logic, without the Workers-only parts
// (worker.ts holds those), so Deno tests can drive it with a fake ctx.
// The room table and the signal relay are apps/lobby/lobby_rtc.ts, and
// ../../local_lobby.ts runs this class on a developer's machine. How it works: docs/wiki/netplay.md, "How a
// browser hosts".
//
// The object hibernates between messages and loses its memory, so each
// socket's session state lives in its attachment ({ sid, record }) and the
// constructor rebuilds the lobby from ctx.getWebSockets(). The per-IP limits
// on hosting, joining and TURN credentials, and joiners' TURN sessions, are
// kept in the object's storage (ctx.storage.kv, through createCachedStore),
// so they hold exactly across hibernation. An alarm, set
// only while sockets are open, closes hosts that stopped sending heartbeats
// and joiners that ran out of time: webSocketClose doesn't always come when
// a connection drops.
//
// Rooms are hosted in browsers, never by the lobby. With TURNSTILE_SITEKEY set, a
// LOBBY_HOST and a LOBBY_JOIN need a Turnstile token (apps/lobby/turnstile.ts).

import {
  LOBBY_TIMED_OUT,
  Lobby_WantsListInfo,
  Lobby_WantsRtcRooms,
  type LobbyFrame,
  RtcLobby,
  type RtcRole,
} from "../../lobby_rtc.ts";
import {
  Lobby_DecodeFrame,
  Lobby_EncodeFrame,
  LOBBY_ERROR,
  LOBBY_HOST,
  LOBBY_JOIN,
  LOBBY_LIST,
  LOBBY_ROOMS,
} from "../../../../src/net/protocol/lobby.ts";
import {
  createCachedStore,
  createMemoryStore,
  Lobby_IpKey,
  type LobbyStore,
} from "../../lobby_protocol.ts";
import { type GateEnv, Lobby_RateLimitOk, type RateLimit } from "./gate.ts";
import {
  type LobbyFetch,
  TurnBudget,
  type TurnBudgetEnv,
} from "./turn_budget.ts";
import { Turnstile_Check, Turnstile_ConfigFrom } from "../../turnstile.ts";

/** The server end of a hibernatable WebSocket, as far as the lobby uses it */
export interface LobbySocket {
  send(data: Uint8Array<ArrayBuffer>): void;
  close(code: number, reason: string): void;
  serializeAttachment(value: unknown): void;
  /** What serializeAttachment took, or null */
  deserializeAttachment(): unknown;
}

/** The part of a DurableObjectState that the lobby uses */
export interface LobbyContext {
  getWebSockets(): LobbySocket[];
  acceptWebSocket(ws: LobbySocket): void;
  readonly storage: {
    /** Missing without SQLite storage, null from local_lobby.ts in memory */
    readonly kv?: LobbyStore | null;
    getAlarm(): Promise<number | null>;
    setAlarm(at: number): Promise<void>;
  };
}

/** The Worker's bindings, variables and secrets, all optional */
export interface LobbyEnv extends GateEnv, TurnBudgetEnv {
  LOBBY_TURN_LIMIT?: RateLimit;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  TURN_TTL_SECONDS?: string;
  TURNSTILE_SITEKEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
  BLOCKED_HOSTS?: string;
  /** "off": every room is private */
  PUBLIC_ROOMS?: string;
}

/** One request, as Lobby_DecodeFrame reads it */
type LobbyRequest = NonNullable<ReturnType<typeof Lobby_DecodeFrame>>;

/** A TURN key's id and API token */
interface TurnKey {
  id: string;
  token: string;
}

export const ALARM_INTERVAL_MS = 30 * 1000;

// How long TURN credentials last, and the most the TURN_TTL_SECONDS var may
// set. A leaked credential relays through the account for up to this long,
// and Cloudflare drops a relay soon after its credentials expire
// (developers.cloudflare.com/realtime/turn/faq/), so a joiner fetches fresh
// ones (LOBBY_RENEW) and restarts ICE halfway through their life
// (src/platform/browser/net/webrtc.ts).
export const TURN_TTL_SECONDS = 60 * 60;
// A host keeps its credentials for every joiner's connection, so it gets
// fresh ones (RtcLobby iceRefreshMs) once this fraction of the TTL has
// passed. It uses its newest at each ICE restart, so with a joiner
// restarting every half TTL, neither side's relay outlives its credentials.
export const TURN_REFRESH_FRACTION = 0.25;
const TURN_TIMEOUT_MS = 5000;

const _encoder = new TextEncoder();

function _errorFrame(to: string, message: string): LobbyFrame {
  return { to, type: LOBBY_ERROR, data: _encoder.encode(message) };
}

export class LobbyCore {
  readonly ctx: LobbyContext;
  readonly env: LobbyEnv;
  readonly fetch: LobbyFetch;
  readonly now: () => number;
  readonly store: LobbyStore;
  readonly turnBudget: TurnBudget;
  readonly turnstileConfig: ReturnType<typeof Turnstile_ConfigFrom>;
  /** How long minted TURN credentials last, in seconds */
  readonly turnTtl: number;
  readonly lobby: RtcLobby;
  /** By session id */
  readonly sockets: Map<string, LobbySocket>;

  /**
   * ctx and env as a Durable Object gets them. fetch is for TURN
   * credentials and Turnstile's Siteverify (tests pass a fake); now is
   * the clock.
   */
  constructor(
    ctx: LobbyContext,
    env: LobbyEnv,
    {
      fetch = (url, init) => globalThis.fetch(url, init),
      now = () => Date.now(),
    }: { fetch?: LobbyFetch; now?: () => number } = {},
  ) {
    this.ctx = ctx;
    this.env = env;
    this.fetch = fetch;
    this.now = now;
    const kv = ctx.storage.kv;
    this.store = kv !== undefined && kv !== null ?
      createCachedStore(kv) :
      createMemoryStore();
    this.turnBudget = new TurnBudget(env, { fetch, now, store: this.store });
    // TURNSTILE_HOSTNAMES is a var; TURNSTILE_SITEKEY and TURNSTILE_SECRET are secrets
    this.turnstileConfig = Turnstile_ConfigFrom((name) =>
      Reflect.get(env, name)
    );
    const turnOn = this._turnKey() !== null;
    const ttl = Number.parseInt(env.TURN_TTL_SECONDS ?? "", 10);
    this.turnTtl = Number.isInteger(ttl) && ttl > 0 ?
      Math.min(ttl, TURN_TTL_SECONDS) :
      TURN_TTL_SECONDS;
    this.lobby = new RtcLobby({
      iceServers: (ip, role) => this.iceServers(ip, role),
      iceRefreshMs: turnOn ?
        Math.round(this.turnTtl * 1000 * TURN_REFRESH_FRACTION) :
        null,
      iceTtlSeconds: turnOn ? this.turnTtl : null,
      turnstile: (token, ip, action) =>
        Turnstile_Check(this.turnstileConfig, token, ip, action, this.fetch),
      blockedHosts: env.BLOCKED_HOSTS,
      publicRooms: env.PUBLIC_ROOMS !== "off",
      store: this.store,
    });
    this.sockets = new Map();

    // Every socket is adopted or closed here: one left open untracked would
    // wait for its next frame (_refuseUnknown), as the alarm can't see it
    for (const ws of ctx.getWebSockets()) {
      const attached = this._attached(ws);
      if (attached === null) {
        this._close(ws, 1011, "Unknown session");
        continue;
      }
      const { sid, record } = attached;
      if (this.lobby.restore(sid, record) === false) {
        this._close(ws, 1008, "Blocked");
      } else if (this.lobby.sessions.has(sid)) {
        this.sockets.set(sid, ws);
      } else {
        // no record, or one restore() can't trust
        this._close(ws, 1011, "Unknown session");
      }
    }
  }

  /** True if client `ip` may open another lobby socket. */
  canAccept(ip: string): boolean {
    return this.lobby.canOpen(ip);
  }

  /** Take the server end of a new lobby socket. */
  async accept(ws: LobbySocket, ip: string): Promise<void> {
    const sid = "s" + crypto.randomUUID();
    this.ctx.acceptWebSocket(ws);
    this.lobby.open(sid, ip, this.now());
    this.sockets.set(sid, ws);
    this._save(ws, sid);
    await this._ensureAlarm();
  }

  async message(
    ws: LobbySocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const sid = this._sid(ws);
    const frame = typeof message === "string" ?
      null :
      Lobby_DecodeFrame(new Uint8Array(message));
    if (sid === null) {
      this._refuseUnknown(ws, frame);
      return;
    }
    if (frame === null) {
      this._end(sid, 1002, "Malformed lobby frame");
      return;
    }

    this._sendFrames(await this._answer(sid, frame, this.now()));

    if (this.lobby.isLongLived(sid)) {
      this._save(ws, sid);
      await this._ensureAlarm();
    } else {
      // One request per socket
      this._end(sid, 1000, "");
    }
  }

  // The frames that answer one request. A host's or joiner's socket sends
  // everything through handleLongLived(), which rate limits it and refuses
  // LIST; any other socket's request goes to handle(), which caps
  // its size and leaves to this object the ones it returns null for.
  async _answer(
    sid: string,
    frame: LobbyRequest,
    now: number,
  ): Promise<LobbyFrame[]> {
    if (this.lobby.isLongLived(sid)) {
      return await this.lobby.handleLongLived(
        sid,
        frame.type,
        frame.data,
        now,
      );
    }
    const frames = await this.lobby.handle(sid, frame.type, frame.data, now);
    if (frames !== null) return frames;
    switch (frame.type) {
      case LOBBY_LIST: {
        const rooms = Lobby_WantsRtcRooms(frame.data) ?
          this.lobby.listRooms(now, sid) :
          [];
        const reply = Lobby_WantsListInfo(frame.data) ?
          { publicRooms: this.lobby.publicRooms, rooms } :
          rooms;
        return [{
          to: sid,
          type: LOBBY_ROOMS,
          data: _encoder.encode(JSON.stringify(reply)),
        }];
      }
      default:
        // LOBBY_JOIN for a code that isn't a browser-hosted room's
        return [_errorFrame(sid, "Room not found. The game may have ended.")];
    }
  }

  /** webSocketClose and webSocketError. */
  closed(ws: LobbySocket, code?: number): void {
    const sid = this._sid(ws);
    if (sid !== null) {
      this.lobby.close(sid);
    }
    this._forget(ws);
    // 1005 and 1006 are not codes a close() may send
    this._close(
      ws,
      code === 1005 || code === 1006 || code === undefined ? 1000 : code,
      "",
    );
  }

  async alarm(): Promise<void> {
    for (const sid of this.lobby.prune(this.now())) {
      const ws = this.sockets.get(sid);
      this.sockets.delete(sid);
      if (ws !== undefined) this._close(ws, 1000, "Timed out");
    }
    if (this.lobby.sessions.size > 0) {
      await this.ctx.storage.setAlarm(this.now() + ALARM_INTERVAL_MS);
    }
  }

  /**
   * ICE servers for a client that has just hosted or joined: Cloudflare
   * TURN credentials when TURN_KEY_ID and TURN_KEY_API_TOKEN are set (as
   * secrets), else STUN only (lobby_rtc.ts falls back to it on any
   * failure). The lobby only asks after a LOBBY_HOST or LOBBY_JOIN passes
   * its limits and Turnstile, for a LOBBY_RENEW with its join's ticket, or
   * for a live host's refresh, and each ask spends the IP's stored hourly
   * budget (lobby_rtc.ts turnMintsPerIpPerWindow), so a client can't mint
   * credentials by connecting alone. The LOBBY_TURN_LIMIT binding is a
   * cheaper, approximate filter in front of that; past either, the client
   * gets STUN only, as it does once the account's relayed bytes reach the
   * cap or can't be read (turn_budget.ts).
   */
  async iceServers(ip: string, _role: RtcRole): Promise<unknown> {
    const turnKey = this._turnKey();
    if (turnKey === null) return [];
    const key = Lobby_IpKey(ip);
    if (await Lobby_RateLimitOk(this.env.LOBBY_TURN_LIMIT, key) === false) {
      return [];
    }
    // The spending cutoff (turn_budget.ts)
    if (await this.turnBudget.allows() === false) return [];

    const response = await this.fetch(
      "https://rtc.live.cloudflare.com/v1/turn/keys/" +
        encodeURIComponent(turnKey.id) + "/credentials/generate-ice-servers",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + turnKey.token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ttl: this.turnTtl }),
        signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
      },
    );
    if (response.ok === false) {
      throw new Error("TURN credentials: HTTP " + response.status);
    }
    const body = await response.json();
    if (body === null || typeof body !== "object") return [];
    // RtcLobby keeps only what Lobby_FilterIceServers accepts of it
    return "iceServers" in body ? body.iceServers : undefined;
  }

  /** Null when TURN isn't configured. */
  _turnKey(): TurnKey | null {
    const id = this.env.TURN_KEY_ID;
    const token = this.env.TURN_KEY_API_TOKEN;
    return typeof id === "string" && id !== "" &&
        typeof token === "string" && token !== "" ?
      { id, token } :
      null;
  }

  _sid(ws: LobbySocket): string | null {
    const sid = this._attached(ws)?.sid ?? null;
    if (sid === null || this.lobby.sessions.has(sid) === false) return null;
    // The handler's ws is the one to send on, whichever object
    // getWebSockets() gave the constructor
    this.sockets.set(sid, ws);
    return sid;
  }

  /** What _save() left on the socket; restore() checks the record. */
  _attached(ws: LobbySocket): { sid: string; record: unknown } | null {
    const attachment = ws.deserializeAttachment();
    if (
      attachment === null || typeof attachment !== "object" ||
      !("sid" in attachment) || typeof attachment.sid !== "string"
    ) return null;
    return {
      sid: attachment.sid,
      record: "record" in attachment ? attachment.record : undefined,
    };
  }

  _forget(ws: LobbySocket): void {
    const attached = this._attached(ws);
    if (attached !== null) this.sockets.delete(attached.sid);
  }

  // A frame on a socket whose session the lobby has dropped (another
  // request's prune, before the alarm closed the socket). A HOST or JOIN
  // gets an answer, so the client doesn't wait for one.
  _refuseUnknown(ws: LobbySocket, frame: LobbyRequest | null): void {
    const timedOut = frame !== null &&
      (frame.type === LOBBY_HOST || frame.type === LOBBY_JOIN);
    if (timedOut) {
      try {
        ws.send(
          Lobby_EncodeFrame(LOBBY_ERROR, _encoder.encode(LOBBY_TIMED_OUT)),
        );
      } catch { /* closing */ }
    }
    this._forget(ws);
    if (timedOut) this._close(ws, 1000, "Timed out");
    else this._close(ws, 1011, "Unknown session");
  }

  _save(ws: LobbySocket, sid: string): void {
    ws.serializeAttachment({ sid, record: this.lobby.record(sid) });
  }

  _send(sid: string, type: number, data: Uint8Array): void {
    const ws = this.sockets.get(sid);
    if (ws === undefined) return;
    try {
      ws.send(Lobby_EncodeFrame(type, data));
    } catch { /* closing */ }
  }

  _sendFrames(frames: LobbyFrame[]): void {
    for (const out of frames) this._send(out.to, out.type, out.data);
  }

  _end(sid: string, code: number, reason: string): void {
    const ws = this.sockets.get(sid);
    this.lobby.close(sid);
    this.sockets.delete(sid);
    if (ws !== undefined) this._close(ws, code, reason);
  }

  _close(ws: LobbySocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch { /* already closed */ }
  }

  async _ensureAlarm(): Promise<void> {
    if (this.lobby.sessions.size === 0) return;
    if (await this.ctx.storage.getAlarm() === null) {
      await this.ctx.storage.setAlarm(this.now() + ALARM_INTERVAL_MS);
    }
  }
}

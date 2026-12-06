// Icaro Engine Lobby Server for Deno
// Lightweight server that only handles room management
// Spawns separate game server processes for each room
//
// Usage: see server/README.md ("Run the Lobby Server") for the scoped
// permission flags, or `deno task lobby` from the repository root.

import { Sys_Printf } from "../src/platform/sys.ts";
import { QUIC_CloseEndpoints, QUIC_OpenEndpoints } from "./quic_listen.ts";
import { WS_ClientAddress } from "./client_address.ts";
import {
  WS_CHANNEL_UNRELIABLE,
  WT_BuildHandshakeReplyFrame,
  WT_HANDSHAKE_REJECT,
} from "../src/core/net.ts";
import {
  createRateLimiter,
  LOBBY_CREATE,
  Lobby_DecodeFrame,
  Lobby_EncodeFrame as encodeFrame,
  LOBBY_ERROR,
  LOBBY_HEARTBEAT,
  LOBBY_HOST,
  LOBBY_JOIN,
  LOBBY_LIST,
  Lobby_ParseBlockedHosts,
  LOBBY_RENEW,
  LOBBY_ROOMS,
  LOBBY_SIGNAL,
  LOBBY_VERIFY,
  Lobby_WantsRtcRooms,
  MAX_FRAME_PAYLOAD,
  RTC_LOBBY_LIMITS,
  RTC_ROOM_CODE_PATTERN,
  RtcLobby,
} from "./lobby_rtc.ts";
import type { LobbyFrame } from "./lobby_rtc.ts";
import {
  TURNSTILE_ACTION_CREATE_ROOM,
  Turnstile_Check,
  Turnstile_ConfigFrom,
  type TurnstileConfig,
  type TurnstileFetch,
} from "./turnstile.ts";
import {
  BASE_PORT,
  DEFAULT_MAP,
  MAX_ROOMS,
  RoomManager_CleanupIdleRooms,
  RoomManager_CleanupUnhealthyRooms,
  RoomManager_CountRoomsByOwner,
  RoomManager_CreateRoom,
  RoomManager_GetRoom,
  RoomManager_GetRoomCount,
  RoomManager_HasRoom,
  RoomManager_ListRooms,
  RoomManager_SanitizeGameOptions,
  RoomManager_SetConfig,
  RoomManager_ShutdownAll,
} from "./room_process_manager.ts";
import { GD_PAK } from "./game_data.ts";
import { COM_GameDirIsValid } from "../src/core/common.ts";
import {
  Room_ClampMaxPlayers,
  Room_SanitizeHostName,
  Room_SanitizeMapName,
} from "./room_config.ts";
import type { GameOptions } from "./room_config.ts";

/** A lobby request or reply: its type and payload. */
export interface LobbyMessage {
  type: number;
  data: Uint8Array;
}

/** A LOBBY_CREATE payload, checked (parseCreateConfig). */
export interface CreateConfig {
  map: string;
  maxPlayers?: number;
  hostName: string;
  gameOptions?: GameOptions;
  /** Turnstile token (server/turnstile.ts); not part of the room's config */
  turnstile?: string;
}

/** A running room, as RoomManager_GetRoom returns it. */
type LobbyRoom = NonNullable<ReturnType<typeof RoomManager_GetRoom>>;

/** The parts of a WebTransport session the lobby uses. */
interface LobbyWebTransport {
  ready: Promise<unknown>;
  incomingBidirectionalStreams: ReadableStream<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
  close(): void;
}

type FrameReader = ReadableStreamDefaultReader<Uint8Array>;

/** Which endpoint a WebSocket request path asks for (routeLobbyRequest). */
export type LobbyRoute =
  | { kind: "lobby" }
  | { kind: "room"; roomId: string }
  | { kind: "other" };

/** The lobby's settings, from the command line (parseArgs). */
interface LobbyConfig {
  port: number;
  certFile: string;
  keyFile: string;
  pakPath: string;
  denoPath: string | null;
  gameFlags: string[];
  gameDir: string | null;
  wsPort: number | null;
  wsHost: string;
  wsTls: boolean;
}

// Server configuration
const CONFIG: LobbyConfig = {
  port: 4433,
  certFile: "cert.pem",
  keyFile: "key.pem",
  pakPath: GD_PAK,
  denoPath: null, // null = Deno.execPath()
  gameFlags: [], // -rogue, -hipnotic and/or -quoth, passed on to every room
  gameDir: null, // -game <dir>, passed on to every room
  wsPort: null, // -wsport <port>: WebSocket lobby and room proxy (TCP)
  wsHost: "127.0.0.1", // -wshost <addr>: WebSocket listen address
  wsTls: false, // -wstls: wss:// with -cert/-key instead of plain ws://
};

// Abuse limits. Room creation (LOBBY_CREATE, and LOBBY_JOIN on an unknown
// but well-formed six-character id, which re-creates the room) is rate limited per client IP and
// globally, and each IP may own a few live rooms at most.
export const LIMITS = {
  maxSessions: 64, // Concurrent lobby sessions, all clients
  maxSessionsPerIp: 8, // Concurrent lobby sessions per client IP
  maxRoomsPerIp: 3, // Live rooms created by one client IP
  createsPerIpPerWindow: 3, // Room creations per IP per window
  createsGlobalPerWindow: 10, // Room creations per window, all clients
  createWindowMs: 60 * 1000,
  maxRequestBytes: 4096, // Largest accepted lobby request payload
  maxProxies: 160, // WebSocket room connections proxied, all clients
  maxProxiesPerIp: 16, // WebSocket room connections proxied per client IP
};

export { encodeFrame, MAX_FRAME_PAYLOAD };

// Parse command line arguments
function parseArgs() {
  const args = Deno.args;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-port" && args[i + 1]) {
      CONFIG.port = parseInt(args[++i], 10);
    } else if (arg === "-cert" && args[i + 1]) {
      CONFIG.certFile = args[++i];
    } else if (arg === "-key" && args[i + 1]) {
      CONFIG.keyFile = args[++i];
    } else if (arg === "-pak" && args[i + 1]) {
      CONFIG.pakPath = args[++i];
    } else if (arg === "-deno" && args[i + 1]) {
      CONFIG.denoPath = args[++i];
    } else if (arg === "-rogue" || arg === "-hipnotic" || arg === "-quoth") {
      CONFIG.gameFlags.push(arg);
    } else if (arg === "-game" && args[i + 1]) {
      const dir = args[++i];
      if (COM_GameDirIsValid(dir)) {
        CONFIG.gameDir = dir;
      } else {
        Sys_Printf("Ignoring -game %s: not a game directory name\n", dir);
      }
    } else if (arg === "-wsport" && args[i + 1]) {
      const port = parseInt(args[++i], 10);
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        CONFIG.wsPort = port;
      }
    } else if (arg === "-wshost" && args[i + 1]) {
      CONFIG.wsHost = args[++i];
    } else if (arg === "-wstls") {
      CONFIG.wsTls = true;
    }
  }
}

// In lobby_rtc.ts, which the Cloudflare lobby shares
export { createRateLimiter };

const perIpCreateLimiter = createRateLimiter(
  LIMITS.createsPerIpPerWindow,
  LIMITS.createWindowMs,
);
const globalCreateLimiter = createRateLimiter(
  LIMITS.createsGlobalPerWindow,
  LIMITS.createWindowMs,
);

const TOO_MANY_CREATES = "Too many rooms created. Wait a minute and try again.";

/**
 * Check every room-creation limit for client `ip`. Returns null if allowed
 * (and consumes rate-limit budget), else an error message for the client.
 * Budget is spent on every allowed attempt, including ones whose room then
 * fails to start: the spawn cost is paid either way. ipBudgetTaken: the
 * request already spent its per-IP budget (before Siteverify).
 */
export function checkCreateAllowed(
  ip: string,
  now = Date.now(),
  ipBudgetTaken = false,
): string | null {
  if (RoomManager_GetRoomCount() >= MAX_ROOMS) {
    return "Server room limit reached (" + MAX_ROOMS +
      " rooms). Try again later.";
  }
  if (RoomManager_CountRoomsByOwner(ip) >= LIMITS.maxRoomsPerIp) {
    return "You already have " + LIMITS.maxRoomsPerIp +
      " rooms open. Close one first.";
  }
  if (
    ipBudgetTaken === false && perIpCreateLimiter.canTake(ip, now) === false
  ) {
    return TOO_MANY_CREATES;
  }
  if (globalCreateLimiter.canTake("*", now) === false) {
    return "Server is busy creating rooms. Try again shortly.";
  }
  if (ipBudgetTaken === false) perIpCreateLimiter.tryTake(ip, now);
  globalCreateLimiter.tryTake("*", now);
  return null;
}

// Turnstile check on room creation (server/turnstile.ts). Off (null) unless
// main() finds TURNSTILE_SITEKEY; tests set it with Lobby_SetTurnstile.
let turnstileConfig: TurnstileConfig | null = null;
let turnstileFetch: TurnstileFetch = (url, init) => globalThis.fetch(url, init);

/** Set the Turnstile settings (null turns the check off) and the fetch it uses. */
export function Lobby_SetTurnstile(
  config: TurnstileConfig | null,
  fetchFn: TurnstileFetch = (url, init) => globalThis.fetch(url, init),
): void {
  turnstileConfig = config;
  turnstileFetch = fetchFn;
}

function Lobby_Turnstile(token: unknown, ip: string, action: string) {
  return Turnstile_Check(turnstileConfig, token, ip, action, turnstileFetch);
}

// The settings from the environment. Needs --allow-env for the three
// TURNSTILE_* names; without it the check stays off.
function Lobby_TurnstileConfigFromEnv(): TurnstileConfig | null {
  try {
    return Turnstile_ConfigFrom((name) => Deno.env.get(name));
  } catch (error) {
    // Without the permission the lobby can't tell whether a sitekey is
    // set, so say plainly that rooms are unprotected
    Sys_Printf(
      "WARNING: Turnstile is OFF, room creation is unprotected: cannot read TURNSTILE_* (%s). Run with --allow-env=TURNSTILE_SITEKEY,TURNSTILE_SECRET,TURNSTILE_HOSTNAMES (deno task lobby does).\n",
      (error as Error).message,
    );
    return null;
  }
}

// BLOCKED_HOSTS: client IPs that may not host a browser room, as the
// Cloudflare lobby's var of that name. Needs --allow-env=BLOCKED_HOSTS.
function Lobby_BlockedHostsFromEnv(): string | undefined {
  try {
    return Deno.env.get("BLOCKED_HOSTS");
  } catch (error) {
    Sys_Printf(
      "WARNING: BLOCKED_HOSTS is ignored: cannot read it (%s). Run with --allow-env=BLOCKED_HOSTS (deno task lobby does).\n",
      (error as Error).message,
    );
    return undefined;
  }
}

/**
 * Validate a LOBBY_CREATE payload. Returns the room config to use, or
 * throws an Error whose message is safe to send to the client.
 */
export function parseCreateConfig(data: Uint8Array): CreateConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new Error("Invalid room config");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid room config");
  }
  const config = raw as Record<string, unknown>;
  let map = DEFAULT_MAP;
  if (config.map != null && config.map !== "") {
    const named = Room_SanitizeMapName(config.map);
    if (named === null) throw new Error("Invalid map name");
    map = named;
  }
  const parsed: CreateConfig = {
    map,
    maxPlayers: config.maxPlayers == null ?
      undefined :
      Room_ClampMaxPlayers(config.maxPlayers),
    hostName: Room_SanitizeHostName(config.hostName),
  };
  // Game Options menu rows: whitelisted and clamped; absent when not sent
  const gameOptions = RoomManager_SanitizeGameOptions(config.options);
  if (gameOptions !== undefined) parsed.gameOptions = gameOptions;
  // Turnstile token (server/turnstile.ts); not part of the room's config
  if (typeof config.turnstile === "string") parsed.turnstile = config.turnstile;
  return parsed;
}

// Lobby message types are in lobby_rtc.ts
const ROOM_ID_PATTERN = /^[A-Z0-9]{6}$/;

// Rooms hosted in browsers (lobby_rtc.ts). Only the WebSocket lobby serves
// them: their hosts and joiners keep a lobby socket open to signal.
export const rtcLobby = new RtcLobby({
  isCodeTaken: (code) => RoomManager_HasRoom(code),
  limits: { ...RTC_LOBBY_LIMITS, maxSessions: 256, maxSessionsPerIp: 8 },
  turnstile: (token, ip, action) => Lobby_Turnstile(token, ip, action),
});
// Session id -> socket, for the long-lived lobby sockets rtcLobby knows
const rtcSockets = new Map<string, WebSocket>();
let rtcNextSession = 1;
let rtcPruneTimer: ReturnType<typeof setInterval> | null = null;

// QUIC endpoints (IPv6 and/or IPv4, see quic_listen.ts)
let quicEndpoints: Deno.QuicEndpoint[] | null = null;

// Per-reader buffer storage for leftover bytes
const _readerBuffers = new WeakMap<
  FrameReader,
  { data: Uint8Array | null; offset: number }
>();

function _getReaderBuffer(reader: FrameReader) {
  let buf = _readerBuffers.get(reader);
  if (buf == null) {
    buf = { data: null, offset: 0 };
    _readerBuffers.set(reader, buf);
  }
  return buf;
}

/**
 * Read exactly n bytes from a reader, with proper buffering
 */
async function readExact(
  reader: FrameReader,
  n: number,
): Promise<Uint8Array | null> {
  const result = new Uint8Array(n);
  let offset = 0;
  const buf = _getReaderBuffer(reader);

  // First, use any leftover bytes from previous read
  if (buf.data !== null && buf.offset < buf.data.length) {
    const available = buf.data.length - buf.offset;
    const bytesToCopy = Math.min(available, n);
    result.set(buf.data.subarray(buf.offset, buf.offset + bytesToCopy), 0);
    offset = bytesToCopy;
    buf.offset += bytesToCopy;

    // Clear buffer if fully consumed
    if (buf.offset >= buf.data.length) {
      buf.data = null;
      buf.offset = 0;
    }
  }

  // Read more if needed
  while (offset < n) {
    const { value, done } = await reader.read();
    if (done) return null;

    const bytesToCopy = Math.min(value.length, n - offset);
    result.set(value.subarray(0, bytesToCopy), offset);
    offset += bytesToCopy;

    // Save leftover bytes for next read
    if (bytesToCopy < value.length) {
      buf.data = value;
      buf.offset = bytesToCopy;
    }
  }

  return result;
}

/**
 * Read a framed message: [type:1][length:2][data:N]
 */
async function readFramedMessage(
  reader: FrameReader,
): Promise<LobbyMessage | null> {
  const header = await readExact(reader, 3);
  if (header === null) return null;

  const type = header[0];
  const length = header[1] | (header[2] << 8);

  if (length === 0) {
    return { type, data: new Uint8Array(0) };
  }

  const data = await readExact(reader, length);
  if (data === null) return null;

  return { type, data };
}

/**
 * Send a framed message
 */
async function sendFramedMessage(
  writer: WritableStreamDefaultWriter<Uint8Array>,
  type: number,
  data: Uint8Array,
) {
  await writer.write(encodeFrame(type, data));
}

/**
 * Await `promise`, rejecting after `ms` with `message`. Clears its timer.
 */
async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function roomInfoFor(room: LobbyRoom) {
  return {
    id: room.id,
    port: room.port,
    map: room.map,
    maxPlayers: room.maxPlayers,
    hostName: room.hostName,
  };
}

function errorReply(message: string): LobbyMessage {
  return { type: LOBBY_ERROR, data: new TextEncoder().encode(message) };
}

function verifyReply(challenge: unknown): LobbyMessage {
  return {
    type: LOBBY_VERIFY,
    data: new TextEncoder().encode(JSON.stringify(challenge)),
  };
}

function roomInfoReply(room: LobbyRoom): LobbyMessage {
  return {
    type: LOBBY_ROOMS,
    data: new TextEncoder().encode(JSON.stringify(roomInfoFor(room))),
  };
}

/**
 * Answer one lobby request ({ type, data }) from client `ip`, whichever
 * transport it came on. Resolves to the reply frame's { type, data }, or
 * null for an unknown request type (no reply).
 */
export async function handleLobbyRequest(
  msg: LobbyMessage,
  ip: string,
  address: string,
): Promise<LobbyMessage | null> {
  if (msg.data.length > LIMITS.maxRequestBytes) {
    Sys_Printf(
      "Oversized lobby request (%d bytes) from %s\n",
      msg.data.length,
      address,
    );
    return errorReply("Request too large");
  }

  switch (msg.type) {
    case LOBBY_LIST: {
      // Send room list
      const rooms: unknown[] = RoomManager_ListRooms();
      if (Lobby_WantsRtcRooms(msg.data)) {
        rooms.push(...rtcLobby.listRooms(Date.now()));
      }
      Sys_Printf("LIST from %s: %d rooms\n", address, rooms.length);
      return {
        type: LOBBY_ROOMS,
        data: new TextEncoder().encode(JSON.stringify(rooms)),
      };
    }

    case LOBBY_CREATE: {
      let parsed: CreateConfig;
      try {
        parsed = parseCreateConfig(msg.data);
      } catch (e) {
        Sys_Printf(
          "CREATE from %s rejected: %s\n",
          address,
          (e as Error).message,
        );
        return errorReply((e as Error).message);
      }
      const { turnstile, ...config } = parsed;

      // A request with a token spends its per-IP budget before
      // Siteverify sees it, so bad tokens can't make the lobby call
      // Siteverify without bound. The global budget is spent only by
      // verified requests, so bots can't starve everyone else.
      let ipBudgetTaken = false;
      if (turnstileConfig !== null) {
        if (typeof turnstile === "string" && turnstile !== "") {
          if (perIpCreateLimiter.tryTake(ip) === false) {
            Sys_Printf(
              "CREATE from %s rejected: %s\n",
              address,
              TOO_MANY_CREATES,
            );
            return errorReply(TOO_MANY_CREATES);
          }
          ipBudgetTaken = true;
        }
        const gate = await Lobby_Turnstile(
          turnstile,
          ip,
          TURNSTILE_ACTION_CREATE_ROOM,
        );
        if (gate !== null) {
          Sys_Printf(
            "CREATE from %s: %s\n",
            address,
            "challenge" in gate ?
              "Turnstile token requested" :
              "Turnstile token refused",
          );
          return "challenge" in gate ?
            verifyReply(gate.challenge) :
            errorReply(gate.error);
        }
      }

      const denied = checkCreateAllowed(ip, Date.now(), ipBudgetTaken);
      if (denied !== null) {
        Sys_Printf("CREATE from %s rejected: %s\n", address, denied);
        return errorReply(denied);
      }

      const result = await RoomManager_CreateRoom({ ...config, owner: ip });
      const room = result === null ? null : RoomManager_GetRoom(result.id);
      if (room === null) {
        Sys_Printf("CREATE from %s failed\n", address);
        return errorReply("Unable to create room right now. Please try again.");
      }
      Sys_Printf(
        "Room %s created on port %d for %s\n",
        room.id,
        room.port,
        address,
      );
      return roomInfoReply(room);
    }

    case LOBBY_JOIN: {
      // Get room info so client knows which port to connect to
      const roomId = new TextDecoder().decode(msg.data).trim().toUpperCase();
      if (RTC_ROOM_CODE_PATTERN.test(roomId)) {
        // serveLobbySocket hands these to rtcLobby; this is the
        // WebTransport lobby, which can't keep the socket open
        Sys_Printf(
          "JOIN %s from %s: browser-hosted room, not over WebTransport\n",
          roomId,
          address,
        );
        return errorReply(rtcLobby.refuseJoin(roomId, ip, Date.now()));
      }
      let room = ROOM_ID_PATTERN.test(roomId) ?
        RoomManager_GetRoom(roomId) :
        null;
      let errorMsg = "Room not found. The game may have ended.";

      // A valid room id link to an expired room re-creates it, under
      // the same limits as LOBBY_CREATE. A JOIN carries no Turnstile
      // token, so with the check on, expired links stay expired.
      if (
        room === null && ROOM_ID_PATTERN.test(roomId) &&
        RoomManager_HasRoom(roomId)
      ) {
        // Another join is re-creating this room right now
        errorMsg = "Room is starting. Try again in a moment.";
      } else if (
        room === null && ROOM_ID_PATTERN.test(roomId) &&
        turnstileConfig !== null
      ) {
        Sys_Printf(
          "JOIN %s from %s: not re-creating an expired room without Turnstile\n",
          roomId,
          address,
        );
      } else if (room === null && ROOM_ID_PATTERN.test(roomId)) {
        const denied = checkCreateAllowed(ip);
        if (denied !== null) {
          errorMsg = denied;
        } else {
          Sys_Printf(
            "Auto-creating room for link ID %s (from %s)\n",
            roomId,
            address,
          );
          const created = await RoomManager_CreateRoom({
            map: DEFAULT_MAP,
            maxPlayers: 4,
            hostName: "Shared",
            owner: ip,
            specificId: roomId,
          });
          // Re-check room either way: create may have raced with
          // another join that created it first.
          room = RoomManager_GetRoom(roomId);
          if (room === null) {
            errorMsg = created === null && RoomManager_HasRoom(roomId) ?
              "Room is starting. Try again in a moment." :
              "Unable to create room right now. Please try again.";
          }
        }
      }

      if (room === null) {
        Sys_Printf(
          "JOIN %s from %s failed: %s\n",
          JSON.stringify(roomId.slice(0, 16)),
          address,
          errorMsg,
        );
        return errorReply(errorMsg);
      }
      if (room.playerCount >= room.maxPlayers) {
        Sys_Printf(
          "JOIN %s from %s rejected: full (%d/%d)\n",
          roomId,
          address,
          room.playerCount,
          room.maxPlayers,
        );
        return errorReply(
          "Room is full (" + room.playerCount + "/" + room.maxPlayers +
            " players)",
        );
      }
      Sys_Printf("JOIN %s from %s: port %d\n", room.id, address, room.port);
      return roomInfoReply(room);
    }

    default:
      Sys_Printf("Unknown lobby message type %d from %s\n", msg.type, address);
      return null;
  }
}

/**
 * Handle a WebTransport session
 */
async function handleSession(
  wt: LobbyWebTransport,
  address: string,
  ip: string,
) {
  try {
    await wt.ready;

    // Accept bidirectional stream with timeout
    const streamReader = wt.incomingBidirectionalStreams.getReader();
    let result;
    try {
      result = await withTimeout(
        streamReader.read(),
        30000,
        "Stream accept timeout",
      );
    } finally {
      streamReader.releaseLock();
    }

    const stream = result.value;
    if (result.done || stream == null) {
      Sys_Printf("No stream received from %s\n", address);
      wt.close();
      return;
    }

    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    // Read lobby message with timeout
    let msg: LobbyMessage | null;
    try {
      msg = await withTimeout(
        readFramedMessage(reader),
        10000,
        "Message read timeout",
      );
    } catch (e) {
      Sys_Printf(
        "Message read error from %s: %s\n",
        address,
        (e as Error).message,
      );
      wt.close();
      return;
    }

    if (msg === null) {
      Sys_Printf("Empty message from %s\n", address);
      wt.close();
      return;
    }

    const reply = await handleLobbyRequest(msg, ip, address);
    if (reply !== null) await sendFramedMessage(writer, reply.type, reply.data);

    // Close connection after handling lobby request
    try {
      await writer.close();
    } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    wt.close();
  } catch (error) {
    Sys_Printf(
      "Session error from %s: %s\n",
      address,
      (error as Error).message,
    );
    try {
      wt.close();
    } catch { /* ignore */ }
  }
}

// Concurrent session tracking (for LIMITS.maxSessions / maxSessionsPerIp),
// over WebTransport and WebSocket together
let activeSessions = 0;
const activeSessionsByIp = new Map<string, number>();

/**
 * Count a lobby session from `ip`. Returns its release function, or null
 * (and logs) when a session limit is reached.
 */
function reserveLobbySession(
  ip: string,
  address: string,
): (() => void) | null {
  const ipSessions = activeSessionsByIp.get(ip) ?? 0;
  if (
    activeSessions >= LIMITS.maxSessions ||
    ipSessions >= LIMITS.maxSessionsPerIp
  ) {
    Sys_Printf(
      "Rejecting lobby connection from %s: too many sessions (%d total, %d from this IP)\n",
      address,
      activeSessions,
      ipSessions,
    );
    return null;
  }
  activeSessions++;
  activeSessionsByIp.set(ip, ipSessions + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSessions--;
    const n = (activeSessionsByIp.get(ip) ?? 1) - 1;
    if (n <= 0) activeSessionsByIp.delete(ip);
    else activeSessionsByIp.set(ip, n);
  };
}

/**
 * Accept connections
 */
async function acceptConnections(
  listener: ReturnType<Deno.QuicEndpoint["listen"]>,
) {
  while (quicEndpoints !== null) {
    try {
      const conn = await listener.accept();
      const remoteAddr = conn.remoteAddr;
      const ip = remoteAddr.hostname;
      const address = ip + ":" + remoteAddr.port;

      const release = reserveLobbySession(ip, address);
      if (release === null) {
        try {
          conn.close();
        } catch { /* ignore */ }
        continue;
      }

      // Handle in background
      (async () => {
        try {
          // @ts-ignore - unstable API
          const wt = await Deno.upgradeWebTransport(conn) as LobbyWebTransport;
          await handleSession(wt, address, ip);
        } catch (error) {
          Sys_Printf(
            "Connection error from %s: %s\n",
            address,
            (error as Error).message,
          );
          try {
            conn.close();
          } catch { /* ignore */ }
        } finally {
          release();
        }
      })();
    } catch (error) {
      if (quicEndpoints !== null) {
        Sys_Printf("Accept error: %s\n", (error as Error).message);
        // Delay before retrying to prevent 100% CPU spin if accept() fails repeatedly
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
}

// WebSocket listener (-wsport)
//
// For browsers without WebTransport and for HTTP-only proxies such as a
// Cloudflare Tunnel, everything goes through this one TCP port:
//   <prefix>/lobby       [type][len][data] frames, one WebSocket message
//                        each: one request per socket, except that a
//                        browser room's host or joiner keeps its socket
//   <prefix>/room/<ID>   a game connection, proxied to the room's own
//                        WebSocket listener on 127.0.0.1:<room port>
// Any prefix works (the tunnel's /mp, or none), since only the path's tail
// is matched: cloudflared forwards the full request path to the origin
// without stripping the part its ingress rule matched
// (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/local-management/configuration-file/).
// Cloudflare closes a WebSocket that carries no data for a while and may
// drop WebSockets when it restarts servers
// (https://developers.cloudflare.com/network/websockets/). A game connection
// carries server updates every frame, and a dropped one ends like any lost
// connection (the client returns to the menu; the room link rejoins). src/net_websocket.ts is the client side.

const WS_OPEN = 1;
const WS_CONNECTING = 0;
const WS_LOBBY_REQUEST_TIMEOUT_MS = 10000;
const WS_PROXY_CONNECT_TIMEOUT_MS = 10000;
const WS_CLOSE_FLUSH_MS = 1000;
// Messages from the client held while the room connection opens (the hello)
const WS_PROXY_MAX_QUEUED = 16;
// Bytes queued towards the client: past the first, unreliable game messages
// are dropped (the room's own gate normally acts first); past the second,
// the client is too far behind and both sides are closed.
const WS_PROXY_UNRELIABLE_BUFFERED = 64 * 1024;
const WS_PROXY_HARD_BUFFERED = 4 * 1024 * 1024;

let wsAbort: AbortController | null = null;

// Proxied room connections (LIMITS.maxProxies / maxProxiesPerIp)
let activeProxies = 0;
const activeProxiesByIp = new Map<string, number>();

/**
 * Which endpoint a request path asks for: { kind: 'lobby' },
 * { kind: 'room', roomId }, or { kind: 'other' }.
 */
export function routeLobbyRequest(pathname: string): LobbyRoute {
  const room = /\/room\/([A-Za-z0-9]{1,16})\/?$/.exec(pathname);
  if (room !== null) return { kind: "room", roomId: room[1].toUpperCase() };
  if (/\/lobby\/?$/.test(pathname)) return { kind: "lobby" };
  return { kind: "other" };
}

/**
 * Close `socket` once its queued messages have gone (or after
 * WS_CLOSE_FLUSH_MS), so a final reply or disconnect reason is not cut off.
 */
function closeWhenDrained(socket: WebSocket, code = 1000, reason = "") {
  const deadline = Date.now() + WS_CLOSE_FLUSH_MS;
  const poll = () => {
    if (socket.readyState !== WS_OPEN) return;
    if (socket.bufferedAmount > 0 && Date.now() < deadline) {
      setTimeout(poll, 20);
      return;
    }
    try {
      socket.close(code, reason);
    } catch { /* ignore */ }
  };
  poll();
}

/**
 * True if a first lobby frame is for rtcLobby: hosting, signalling, or
 * joining a room whose code is a browser-hosted room's.
 */
function isRtcRequest(type: number, data: Uint8Array): boolean {
  if (
    type === LOBBY_HOST || type === LOBBY_SIGNAL ||
    type === LOBBY_HEARTBEAT || type === LOBBY_RENEW
  ) return true;
  return type === LOBBY_JOIN &&
    RTC_ROOM_CODE_PATTERN.test(
      new TextDecoder().decode(data).trim().toUpperCase(),
    );
}

// A text message (not an ArrayBuffer) is malformed too
function decodeLobbyFrame(raw: unknown): LobbyMessage | null {
  return Lobby_DecodeFrame(
    raw instanceof ArrayBuffer ? new Uint8Array(raw) : null,
  );
}

function sendRtcFrames(frames: LobbyFrame[]) {
  for (const frame of frames) {
    const socket = rtcSockets.get(frame.to);
    if (socket === undefined || socket.readyState !== WS_OPEN) continue;
    try {
      socket.send(encodeFrame(frame.type, frame.data));
    } catch { /* closing */ }
  }
}

/**
 * Close the long-lived lobby sockets rtcLobby has given up on (hosts with
 * no heartbeat, joiners that have had their time). Runs on a timer.
 */
export function pruneRtcSessions(now = Date.now()) {
  for (const sid of rtcLobby.prune(now)) {
    const socket = rtcSockets.get(sid);
    rtcSockets.delete(sid);
    if (socket !== undefined) closeWhenDrained(socket);
  }
}

/**
 * One lobby request over WebSocket: read a frame, answer it, close. A host
 * (LOBBY_HOST) or a joiner of a browser-hosted room keeps its socket open
 * instead, and rtcLobby handles everything it sends from then on.
 */
export function serveLobbySocket(
  socket: WebSocket,
  ip: string,
  address: string,
  release: () => void,
): void {
  socket.binaryType = "arraybuffer";
  let done = false;
  let sid: string | null = null;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    release();
  };
  const endRtc = () => {
    if (sid === null) return;
    rtcLobby.close(sid);
    rtcSockets.delete(sid);
    sid = null;
  };
  const timer = setTimeout(() => {
    Sys_Printf("Message read error from %s: Message read timeout\n", address);
    finish();
    try {
      socket.close(1000);
    } catch { /* ignore */ }
  }, WS_LOBBY_REQUEST_TIMEOUT_MS);

  const onClose = () => {
    finish();
    endRtc();
  };
  socket.onclose = onClose;
  socket.onerror = onClose;

  // Every frame after the first on a host's or joiner's socket
  const onRtcMessage = async (event: MessageEvent) => {
    const msg = decodeLobbyFrame(event.data);
    if (msg === null) {
      Sys_Printf(
        "Message read error from %s: malformed lobby frame\n",
        address,
      );
      endRtc();
      try {
        socket.close(1002);
      } catch { /* ignore */ }
      return;
    }
    if (sid === null) return;
    sendRtcFrames(
      await rtcLobby.handleLongLived(sid, msg.type, msg.data, Date.now()),
    );
  };

  socket.onmessage = async (event: MessageEvent) => {
    socket.onmessage = null;
    clearTimeout(timer);
    const msg = decodeLobbyFrame(event.data);
    if (msg === null) {
      Sys_Printf(
        "Message read error from %s: malformed lobby frame\n",
        address,
      );
      finish();
      try {
        socket.close(1002);
      } catch { /* ignore */ }
      return;
    }

    if (isRtcRequest(msg.type, msg.data)) {
      if (rtcLobby.canOpen(ip) === false) {
        Sys_Printf("Rejecting lobby session from %s: too many open\n", address);
        socket.send(
          encodeFrame(
            LOBBY_ERROR,
            new TextEncoder().encode(
              "Too many connections. Try again shortly.",
            ),
          ),
        );
        finish();
        closeWhenDrained(socket);
        return;
      }
      sid = "w" + (rtcNextSession++);
      rtcLobby.open(sid, ip, Date.now());
      rtcSockets.set(sid, socket);
      // A long-lived socket stops counting against the one-request budget
      finish();
      try {
        const frames = await rtcLobby.handle(
          sid,
          msg.type,
          msg.data,
          Date.now(),
        );
        sendRtcFrames(frames ?? []);
      } catch (error) {
        Sys_Printf(
          "Session error from %s: %s\n",
          address,
          (error as Error).message,
        );
      }
      if (sid !== null && rtcLobby.isLongLived(sid)) {
        Sys_Printf(
          "Lobby session %s from %s: %s\n",
          sid,
          address,
          msg.type === LOBBY_HOST ? "hosting" : "joining",
        );
        socket.onmessage = onRtcMessage;
      } else {
        endRtc();
        closeWhenDrained(socket);
      }
      return;
    }

    try {
      const reply = await handleLobbyRequest(msg, ip, address);
      if (reply !== null && socket.readyState === WS_OPEN) {
        socket.send(encodeFrame(reply.type, reply.data));
      }
    } catch (error) {
      Sys_Printf(
        "Session error from %s: %s\n",
        address,
        (error as Error).message,
      );
    }
    finish();
    closeWhenDrained(socket);
  };
}

/**
 * Answer a game connection's hello with a handshake reject, then close.
 * Used when the room asked for is not running.
 */
function rejectGameSocket(
  socket: WebSocket,
  reason: string,
  release: () => void,
) {
  socket.binaryType = "arraybuffer";
  const timer = setTimeout(() => {
    try {
      socket.close(1000);
    } catch { /* ignore */ }
  }, WS_LOBBY_REQUEST_TIMEOUT_MS);
  const onClose = () => {
    clearTimeout(timer);
    release();
  };
  socket.onclose = onClose;
  socket.onerror = onClose;
  socket.onmessage = () => {
    socket.onmessage = null;
    clearTimeout(timer);
    try {
      socket.send(
        WT_BuildHandshakeReplyFrame(WT_HANDSHAKE_REJECT, reason).subarray(2),
      );
    } catch { /* ignore */ }
    closeWhenDrained(socket);
  };
}

function reserveProxy(ip: string, address: string): (() => void) | null {
  const n = activeProxiesByIp.get(ip) ?? 0;
  if (activeProxies >= LIMITS.maxProxies || n >= LIMITS.maxProxiesPerIp) {
    Sys_Printf(
      "Rejecting room connection from %s: too many connections (%d total, %d from this IP)\n",
      address,
      activeProxies,
      n,
    );
    return null;
  }
  activeProxies++;
  activeProxiesByIp.set(ip, n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeProxies--;
    const left = (activeProxiesByIp.get(ip) ?? 1) - 1;
    if (left <= 0) activeProxiesByIp.delete(ip);
    else activeProxiesByIp.set(ip, left);
  };
}

/**
 * Relay one game connection between `client` and the room's WebSocket
 * listener at `upstreamUrl`, message for message. Whichever side closes
 * first closes the other, after its queued messages have gone.
 * `openUpstream` makes the room socket (tests pass a fake).
 */
export function proxyGameSocket(
  client: WebSocket,
  upstreamUrl: string,
  address: string,
  release: () => void,
  openUpstream: (url: string) => WebSocket = (url) => new WebSocket(url),
): void {
  client.binaryType = "arraybuffer";
  const queued: ArrayBuffer[] = [];
  let closed = false;
  let upstream: WebSocket | null = null;

  const closeBoth = () => {
    if (closed) return;
    closed = true;
    clearTimeout(connectTimer);
    queued.length = 0;
    for (const socket of [client, upstream]) {
      if (socket === null) continue;
      socket.onmessage = null;
      socket.onopen = null;
      if (socket.readyState === WS_CONNECTING) {
        try {
          socket.close();
        } catch { /* ignore */ }
      } else {
        closeWhenDrained(socket);
      }
    }
    release();
  };

  const connectTimer = setTimeout(() => {
    Sys_Printf("Room connection for %s timed out\n", address);
    closeBoth();
  }, WS_PROXY_CONNECT_TIMEOUT_MS);

  try {
    upstream = openUpstream(upstreamUrl);
  } catch (error) {
    Sys_Printf(
      "Room connection for %s failed: %s\n",
      address,
      (error as Error).message,
    );
    closeBoth();
    return;
  }
  const room = upstream;
  room.binaryType = "arraybuffer";

  client.onmessage = (event) => {
    if (!(event.data instanceof ArrayBuffer)) {
      closeBoth();
      return;
    }
    if (room.readyState === WS_OPEN) {
      room.send(event.data);
    } else if (
      room.readyState === WS_CONNECTING &&
      queued.length < WS_PROXY_MAX_QUEUED
    ) {
      queued.push(event.data);
    } else {
      closeBoth();
    }
  };

  room.onopen = () => {
    clearTimeout(connectTimer);
    for (const data of queued) room.send(data);
    queued.length = 0;
  };

  room.onmessage = (event) => {
    const data = event.data;
    if (!(data instanceof ArrayBuffer)) {
      closeBoth();
      return;
    }
    const buffered = client.bufferedAmount;
    if (buffered >= WS_PROXY_HARD_BUFFERED) {
      Sys_Printf(
        "Room connection for %s: client not reading, closing\n",
        address,
      );
      closeBoth();
      return;
    }
    // The first byte of a game message is its channel (src/net.ts)
    if (
      buffered >= WS_PROXY_UNRELIABLE_BUFFERED && data.byteLength > 0 &&
      new Uint8Array(data, 0, 1)[0] === WS_CHANNEL_UNRELIABLE
    ) {
      return;
    }
    client.send(data);
  };

  client.onclose = closeBoth;
  client.onerror = closeBoth;
  room.onclose = closeBoth;
  room.onerror = closeBoth;
}

/**
 * HTTP handler for the WebSocket listener.
 */
export function handleLobbyHttpRequest(
  req: Request,
  info: Deno.ServeHandlerInfo,
): Response {
  const url = new URL(req.url);
  const route = routeLobbyRequest(url.pathname);
  const isUpgrade =
    (req.headers.get("upgrade") ?? "").toLowerCase() === "websocket";

  if (route.kind === "other" || isUpgrade === false) {
    if (route.kind === "other") {
      return new Response(
        "Icaro Engine lobby: WebSocket endpoints are /lobby and /room/<id>\n",
        { status: 200 },
      );
    }
    return new Response("WebSocket only\n", {
      status: 426,
      headers: { upgrade: "websocket" },
    });
  }

  const remote = info.remoteAddr as Deno.NetAddr;
  const ip = WS_ClientAddress(url, req.headers, remote.hostname, false);
  const address = ip + ":" + remote.port;

  if (route.kind === "lobby") {
    const release = reserveLobbySession(ip, address);
    if (release === null) {
      return new Response("Too many sessions\n", { status: 503 });
    }
    let upgraded;
    try {
      upgraded = Deno.upgradeWebSocket(req);
    } catch {
      release();
      return new Response("Bad Request\n", { status: 400 });
    }
    serveLobbySocket(upgraded.socket, ip, address, release);
    return upgraded.response;
  }

  const release = reserveProxy(ip, address);
  if (release === null) {
    return new Response("Too many connections\n", { status: 503 });
  }
  let upgraded;
  try {
    upgraded = Deno.upgradeWebSocket(req);
  } catch {
    release();
    return new Response("Bad Request\n", { status: 400 });
  }

  const room = ROOM_ID_PATTERN.test(route.roomId) ?
    RoomManager_GetRoom(route.roomId) :
    null;
  if (room === null) {
    Sys_Printf(
      "Room connection %s from %s: room not found\n",
      JSON.stringify(route.roomId),
      address,
    );
    rejectGameSocket(
      upgraded.socket,
      "Room not found. The game may have ended.",
      release,
    );
  } else {
    Sys_Printf(
      "Room connection %s from %s: port %d\n",
      room.id,
      address,
      room.port,
    );
    // The room trusts ?ip= because only the lobby reaches its listener
    proxyGameSocket(
      upgraded.socket,
      "ws://127.0.0.1:" + room.port + "/?ip=" + encodeURIComponent(ip),
      address,
      release,
    );
  }
  return upgraded.response;
}

async function startWebSocketListener() {
  const options: Deno.ServeTcpOptions & { cert?: string; key?: string } = {
    port: CONFIG.wsPort as number,
    hostname: CONFIG.wsHost,
    onListen: ({ hostname, port }) => {
      Sys_Printf(
        "Lobby WebSocket listening on %s://%s:%d\n",
        CONFIG.wsTls ? "wss" : "ws",
        hostname.includes(":") ? "[" + hostname + "]" : hostname,
        port,
      );
    },
    onError: (error: unknown) => {
      Sys_Printf("WebSocket request error: %s\n", (error as Error).message);
      return new Response("Internal Server Error\n", { status: 500 });
    },
  };
  if (CONFIG.wsTls) {
    options.cert = await Deno.readTextFile(CONFIG.certFile);
    options.key = await Deno.readTextFile(CONFIG.keyFile);
  }
  wsAbort = new AbortController();
  options.signal = wsAbort.signal;
  Deno.serve(options, handleLobbyHttpRequest);
  rtcPruneTimer = setInterval(() => pruneRtcSessions(), 15 * 1000);
}

/**
 * Start the lobby server
 */
async function startServer() {
  Sys_Printf("========================================\n");
  Sys_Printf("Icaro Lobby Server v1.0\n");
  Sys_Printf("========================================\n\n");

  // Configure room manager
  const roomConfig: Parameters<typeof RoomManager_SetConfig>[0] = {
    certFile: CONFIG.certFile,
    keyFile: CONFIG.keyFile,
    pakPath: CONFIG.pakPath,
    gameFlags: CONFIG.gameFlags,
    gameDir: CONFIG.gameDir,
    wsEnabled: CONFIG.wsPort !== null, // rooms listen for the proxy on 127.0.0.1
  };
  if (CONFIG.denoPath !== null) roomConfig.denoPath = CONFIG.denoPath;
  RoomManager_SetConfig(roomConfig);

  // Read TLS certificates
  const cert = await Deno.readTextFile(CONFIG.certFile);
  const key = await Deno.readTextFile(CONFIG.keyFile);

  // Create QUIC endpoints. Browsers may resolve localhost to ::1, so listen
  // on IPv6 as well as IPv4.
  const bound = QUIC_OpenEndpoints(CONFIG.port);
  quicEndpoints = bound.endpoints;

  const listeners = quicEndpoints.map((endpoint) =>
    endpoint.listen({
      cert,
      key,
      alpnProtocols: ["h3"],
    })
  );

  Sys_Printf(
    "Lobby server listening on port %d on %s\n",
    CONFIG.port,
    bound.description,
  );
  Sys_Printf(
    "Rooms will spawn on ports %d-%d (up to %d rooms)\n\n",
    BASE_PORT,
    BASE_PORT + MAX_ROOMS - 1,
    MAX_ROOMS,
  );

  if (CONFIG.wsPort !== null) await startWebSocketListener();

  // Start cleanup timer (every minute; rooms idle for 5 minutes are reaped)
  setInterval(() => {
    const unhealthy = RoomManager_CleanupUnhealthyRooms();
    if (unhealthy > 0) {
      Sys_Printf("Cleaned up %d unhealthy rooms\n", unhealthy);
    }

    const cleaned = RoomManager_CleanupIdleRooms();
    if (cleaned > 0) {
      Sys_Printf("Cleaned up %d idle rooms\n", cleaned);
    }
  }, 60 * 1000);

  // Accept connections
  await Promise.all(listeners.map((listener) => acceptConnections(listener)));
}

function shutdown(reason: string, code: number) {
  Sys_Printf("%s, shutting down...\n", reason);
  RoomManager_ShutdownAll();
  if (quicEndpoints !== null) {
    const endpoints = quicEndpoints;
    quicEndpoints = null;
    QUIC_CloseEndpoints(endpoints);
  }
  if (wsAbort !== null) {
    wsAbort.abort();
    wsAbort = null;
  }
  if (rtcPruneTimer !== null) {
    clearInterval(rtcPruneTimer);
    rtcPruneTimer = null;
  }
  Deno.exit(code);
}

/**
 * Main entry point
 */
async function main() {
  // Global unhandled rejection handler - prevent server crashes from async errors
  globalThis.addEventListener("unhandledrejection", (event) => {
    Sys_Printf("Unhandled promise rejection: %s\n", String(event.reason));
    event.preventDefault(); // Prevent default crash behavior
  });

  parseArgs();

  rtcLobby.blockedHosts = Lobby_ParseBlockedHosts(Lobby_BlockedHostsFromEnv());
  Lobby_SetTurnstile(Lobby_TurnstileConfigFromEnv());
  if (turnstileConfig === null) {
    Sys_Printf(
      "Turnstile: off (no TURNSTILE_SITEKEY); rooms are created without a check\n",
    );
  } else if (
    turnstileConfig.secret === "" || turnstileConfig.hostnames.size === 0
  ) {
    Sys_Printf(
      "Turnstile: TURNSTILE_SECRET or TURNSTILE_HOSTNAMES is missing; the challenge is sent but every token is refused\n",
    );
  } else {
    Sys_Printf(
      "Turnstile: room creation needs a token from %s\n",
      [...turnstileConfig.hostnames].join(", "),
    );
  }

  // Kill room processes on shutdown. Room servers also exit by themselves
  // when the lobby dies (their stdin pipe closes), which covers SIGKILL
  // and crashes.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    try {
      Deno.addSignalListener(signal, () => shutdown("Received " + signal, 0));
    } catch { /* signal not supported on this platform */ }
  }

  try {
    await startServer();
  } catch (error) {
    console.error("Fatal error:", error);
    shutdown("Fatal error", 1);
  }
}

if (import.meta.main) {
  main();
}

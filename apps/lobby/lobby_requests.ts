// The lobby's request handling, shared by its two front ends: the QUIC
// lobby (lobby_server.ts) and the WebSocket lobby and room proxy
// (lobby_websocket.ts). LOBBY_LIST, LOBBY_JOIN and LOBBY_CREATE against the
// rooms room_process_manager.ts runs, the creation limits, Turnstile, the
// browser-room lobby (rtcLobby) and the per-IP session cap. New module, with
// no C counterpart.

import { sysPrintf } from "../../src/platform/sys.ts";
import { joinLog } from "../../src/platform/join_log.ts";
import {
  Lobby_ParseRtcJoin,
  Lobby_WantsRtcRooms,
  RTC_LOBBY_LIMITS,
  RTC_ROOM_CODE_PATTERN,
  RtcLobby,
} from "./lobby_rtc.ts";
import {
  LOBBY_CREATE,
  LOBBY_ERROR,
  LOBBY_JOIN,
  LOBBY_LIST,
  LOBBY_ROOMS,
  LOBBY_VERIFY,
} from "../../src/net/protocol/lobby.ts";
import {
  createRateLimiter,
  Lobby_AdmitCreate,
  LOBBY_TOO_MANY_CREATES,
} from "./lobby_protocol.ts";
import {
  Turnstile_Check,
  type TurnstileConfig,
  type TurnstileFetch,
} from "./turnstile.ts";
import {
  MAX_ROOMS,
  RoomManager_CountRoomsByOwner,
  RoomManager_CreateRoom,
  RoomManager_GetRoom,
  RoomManager_GetRoomCount,
  RoomManager_HasRoom,
  RoomManager_ListRooms,
  RoomManager_SanitizeGameOptions,
} from "./room_process_manager.ts";
import {
  DEFAULT_MAP,
  Room_ClampMaxPlayers,
  Room_SanitizeHostName,
  Room_SanitizeMapName,
} from "../../src/games/shared/room_config.ts";
import type { GameOptions } from "../../src/games/shared/room_config.ts";
import { createSessionSlots } from "../../src/platform/session_slots.ts";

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
  /** Turnstile token (apps/lobby/turnstile.ts); not part of the room's config */
  turnstile?: string;
}

/** A running room, as RoomManager_GetRoom returns it. */
type LobbyRoom = NonNullable<ReturnType<typeof RoomManager_GetRoom>>;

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

const perIpCreateLimiter = createRateLimiter(
  LIMITS.createsPerIpPerWindow,
  LIMITS.createWindowMs,
);
const globalCreateLimiter = createRateLimiter(
  LIMITS.createsGlobalPerWindow,
  LIMITS.createWindowMs,
);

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
  const denied = createCapsDenied(ip, now);
  if (denied !== null) return denied;
  if (
    ipBudgetTaken === false && perIpCreateLimiter.tryTake(ip, now) === false
  ) {
    return LOBBY_TOO_MANY_CREATES;
  }
  globalCreateLimiter.tryTake("*", now);
  return null;
}

/**
 * The room manager's caps for a room `ip` asks for: the room count, rooms
 * per owner, and the global creation budget (checked, not spent). An error
 * for the client, or null.
 */
function createCapsDenied(ip: string, now: number): string | null {
  if (RoomManager_GetRoomCount() >= MAX_ROOMS) {
    return "Server room limit reached (" + MAX_ROOMS +
      " rooms). Try again later.";
  }
  if (RoomManager_CountRoomsByOwner(ip) >= LIMITS.maxRoomsPerIp) {
    return "You already have " + LIMITS.maxRoomsPerIp +
      " rooms open. Close one first.";
  }
  if (globalCreateLimiter.canTake("*", now) === false) {
    return "Server is busy creating rooms. Try again shortly.";
  }
  return null;
}

// Turnstile check on room creation (apps/lobby/turnstile.ts). Off (null) unless
// lobby_server.ts main() finds TURNSTILE_SITEKEY; tests set it with
// Lobby_SetTurnstile.
export let turnstileConfig: TurnstileConfig | null = null;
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
  // Turnstile token (apps/lobby/turnstile.ts); not part of the room's config
  if (typeof config.turnstile === "string") parsed.turnstile = config.turnstile;
  return parsed;
}

// Lobby message types are in lobby_rtc.ts
export const ROOM_ID_PATTERN = /^[A-Z0-9]{6}$/;

// Rooms hosted in browsers (lobby_rtc.ts). Only the WebSocket lobby serves
// them: their hosts and joiners keep a lobby socket open to signal.
export const rtcLobby = new RtcLobby({
  isCodeTaken: (code) => RoomManager_HasRoom(code),
  limits: { ...RTC_LOBBY_LIMITS, maxSessions: 256, maxSessionsPerIp: 8 },
  turnstile: (token, ip, action) => Lobby_Turnstile(token, ip, action),
});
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
    sysPrintf(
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
      sysPrintf("LIST from %s: %d rooms\n", address, rooms.length);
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
        sysPrintf(
          "CREATE from %s rejected: %s\n",
          address,
          (e as Error).message,
        );
        return errorReply((e as Error).message);
      }
      const { turnstile, ...config } = parsed;

      // The global budget is spent only by admitted requests, so bots
      // can't starve everyone else.
      const now = Date.now();
      const admission = await Lobby_AdmitCreate({
        ip,
        ipKey: ip,
        now,
        ipLimiter: perIpCreateLimiter,
        turnstile: turnstileConfig !== null ? Lobby_Turnstile : null,
        token: turnstile,
        caps: () => createCapsDenied(ip, Date.now()),
      });
      if (admission !== null) {
        const challenged = "challenge" in admission;
        sysPrintf(
          "CREATE from %s: %s\n",
          address,
          challenged ? "Turnstile token requested" : admission.error,
        );
        return challenged ?
          verifyReply(admission.challenge) :
          errorReply(admission.error);
      }
      globalCreateLimiter.tryTake("*", Date.now());

      const result = await RoomManager_CreateRoom({ ...config, owner: ip });
      const room = result === null ? null : RoomManager_GetRoom(result.id);
      if (room === null) {
        sysPrintf("CREATE from %s failed\n", address);
        return errorReply("Unable to create room right now. Please try again.");
      }
      sysPrintf(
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
      const rtcCode = Lobby_ParseRtcJoin(msg.data).code;
      if (RTC_ROOM_CODE_PATTERN.test(rtcCode)) {
        // serveLobbySocket hands these to rtcLobby; this is the
        // WebTransport lobby, which can't keep the socket open
        const refusal = rtcLobby.refuseJoin(rtcCode, ip, Date.now());
        joinLog(
          "Join refused",
          address,
          "browser-hosted room, asked for over WebTransport",
          rtcCode + ": " + refusal,
        );
        return errorReply(refusal);
      }
      let room = ROOM_ID_PATTERN.test(roomId) ?
        RoomManager_GetRoom(roomId) :
        null;
      let errorMsg = "Room not found. The game may have ended.";
      let expired = "";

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
        expired = " (expired; not created again with Turnstile on)";
      } else if (room === null && ROOM_ID_PATTERN.test(roomId)) {
        const denied = checkCreateAllowed(ip);
        if (denied !== null) {
          errorMsg = denied;
        } else {
          sysPrintf(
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
        joinLog(
          "Join refused",
          address,
          "no room to join",
          roomId.slice(0, 16) + ": " + errorMsg + expired,
        );
        return errorReply(errorMsg);
      }
      if (room.playerCount >= room.maxPlayers) {
        joinLog(
          "Join refused",
          address,
          "room is full",
          roomId + ": " + room.playerCount + "/" + room.maxPlayers,
        );
        return errorReply(
          "Room is full (" + room.playerCount + "/" + room.maxPlayers +
            " players)",
        );
      }
      sysPrintf("JOIN %s from %s: port %d\n", room.id, address, room.port);
      return roomInfoReply(room);
    }

    default:
      sysPrintf("Unknown lobby message type %d from %s\n", msg.type, address);
      return null;
  }
}

// Concurrent lobby sessions (LIMITS.maxSessions / maxSessionsPerIp), over
// WebTransport and WebSocket together
const lobbySessions = createSessionSlots(
  () => LIMITS.maxSessions,
  () => LIMITS.maxSessionsPerIp,
);

/**
 * Count a lobby session from `ip`. Returns its release function, or null
 * (and logs) when a session limit is reached.
 */
export function reserveLobbySession(
  ip: string,
  address: string,
): (() => void) | null {
  const release = lobbySessions.reserve(ip);
  if (release === null) {
    joinLog(
      "Join refused",
      address,
      "too many lobby connections",
      lobbySessions.total() + " total, " + lobbySessions.countFor(ip) +
        " from this IP",
    );
  }
  return release;
}

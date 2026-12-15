// The lobby's WebSocket front end (web-only, no C counterpart): lobby
// requests over a WebSocket, the long-lived sockets of browser-hosted rooms
// (rtcLobby), and the proxy from a player's WebSocket to a room process's
// listener on 127.0.0.1. lobby_server.ts starts it with -wsport.

import { sysPrintf } from "../../src/platform/sys.ts";
import { joinLog, joinLogConnection } from "../../src/platform/join_log.ts";
import { WS_ClientAddress } from "../../src/platform/deno/client_address.ts";
import {
  WS_CHANNEL_UNRELIABLE,
  WT_HANDSHAKE_REJECT,
  wtBuildHandshakeReplyFrame,
} from "../../src/net/framing.ts";
import { Lobby_ParseRtcJoin, RTC_ROOM_CODE_PATTERN } from "./lobby_rtc.ts";
import {
  Lobby_DecodeFrame,
  Lobby_EncodeFrame as encodeFrame,
  LOBBY_ERROR,
  LOBBY_HEARTBEAT,
  LOBBY_HOST,
  LOBBY_JOIN,
  LOBBY_RENEW,
  LOBBY_SIGNAL,
} from "../../src/net/protocol/lobby.ts";
import type { LobbyFrame } from "./lobby_rtc.ts";
import { RoomManager_GetRoom } from "./room_process_manager.ts";
import { createSessionSlots } from "../../src/platform/session_slots.ts";
import {
  handleLobbyRequest,
  LIMITS,
  type LobbyMessage,
  reserveLobbySession,
  ROOM_ID_PATTERN,
  rtcLobby,
} from "./lobby_requests.ts";

/** Which endpoint a WebSocket request path asks for (routeLobbyRequest). */
export type LobbyRoute =
  | { kind: "lobby" }
  | { kind: "room"; roomId: string }
  | { kind: "other" };

// Session id -> socket, for the long-lived lobby sockets rtcLobby knows
const rtcSockets = new Map<string, WebSocket>();
let rtcNextSession = 1;
let rtcPruneTimer: ReturnType<typeof setInterval> | null = null;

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
const proxySlots = createSessionSlots(
  () => LIMITS.maxProxies,
  () => LIMITS.maxProxiesPerIp,
);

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
    RTC_ROOM_CODE_PATTERN.test(Lobby_ParseRtcJoin(data).code);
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
    joinLog("Lobby request failed", address, "no message before the timeout");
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
      joinLog("Lobby request failed", address, "malformed lobby frame");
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
      joinLog("Lobby request failed", address, "malformed lobby frame");
      finish();
      try {
        socket.close(1002);
      } catch { /* ignore */ }
      return;
    }

    if (isRtcRequest(msg.type, msg.data)) {
      if (rtcLobby.canOpen(ip) === false) {
        joinLog("Join refused", address, "too many browser-room sessions");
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
        for (const frame of frames ?? []) {
          if (
            msg.type === LOBBY_JOIN && frame.to === sid &&
            frame.type === LOBBY_ERROR
          ) {
            joinLog(
              "Join refused",
              "",
              "browser-hosted room",
              new TextDecoder().decode(frame.data),
            );
          }
        }
        sendRtcFrames(frames ?? []);
      } catch (error) {
        joinLog(
          "Lobby request failed",
          address,
          "session error",
          (error as Error).message,
        );
      }
      if (sid !== null && rtcLobby.isLongLived(sid)) {
        sysPrintf(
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
      joinLog(
        "Lobby request failed",
        address,
        "session error",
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
        wtBuildHandshakeReplyFrame(WT_HANDSHAKE_REJECT, reason).subarray(2),
      );
    } catch { /* ignore */ }
    closeWhenDrained(socket);
  };
}

function reserveProxy(ip: string, address: string): (() => void) | null {
  const release = proxySlots.reserve(ip);
  if (release === null) {
    joinLog(
      "Join refused",
      address,
      "too many room connections",
      proxySlots.total() + " total, " + proxySlots.countFor(ip) +
        " from this IP",
    );
  }
  return release;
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
  let opened = false;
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
    joinLog("Join dropped", address, "connecting to the room timed out");
    closeBoth();
  }, WS_PROXY_CONNECT_TIMEOUT_MS);

  try {
    upstream = openUpstream(upstreamUrl);
  } catch (error) {
    joinLog(
      "Join dropped",
      address,
      "connecting to the room failed",
      (error as Error).message,
    );
    closeBoth();
    return;
  }
  const room = upstream;
  room.binaryType = "arraybuffer";

  client.onmessage = (event) => {
    if (!(event.data instanceof ArrayBuffer)) {
      if (opened === false) {
        joinLog("Join dropped", address, "the first message isn't a handshake");
      }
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
      if (opened === false) {
        joinLog(
          "Join dropped",
          address,
          "too many messages before the room answered",
        );
      }
      closeBoth();
    }
  };

  room.onopen = () => {
    opened = true;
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
      sysPrintf(
        "Room connection for %s: client not reading, closing\n",
        address,
      );
      closeBoth();
      return;
    }
    // The first byte of a game message is its channel
    // (src/net/framing.ts)
    if (
      buffered >= WS_PROXY_UNRELIABLE_BUFFERED && data.byteLength > 0 &&
      new Uint8Array(data, 0, 1)[0] === WS_CHANNEL_UNRELIABLE
    ) {
      return;
    }
    client.send(data);
  };

  // Once the room is connected, it logs why a join failed
  const endBeforeOpen = (reason: string) => () => {
    if (opened === false && closed === false) {
      joinLog("Join dropped", address, reason);
    }
    closeBoth();
  };
  const clientEnd = endBeforeOpen("closed before the room answered");
  client.onclose = clientEnd;
  client.onerror = clientEnd;
  // A room turns a connection down by refusing the upgrade
  const roomEnd = endBeforeOpen("the room refused the connection");
  room.onclose = roomEnd;
  room.onerror = roomEnd;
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
    } catch (error) {
      release();
      joinLog(
        "Join refused",
        "",
        "WebSocket upgrade failed",
        (error as Error).message,
      );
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
  } catch (error) {
    release();
    joinLog(
      "Join refused",
      "",
      "WebSocket upgrade failed",
      (error as Error).message,
    );
    return new Response("Bad Request\n", { status: 400 });
  }

  const room = ROOM_ID_PATTERN.test(route.roomId) ?
    RoomManager_GetRoom(route.roomId) :
    null;
  if (room === null) {
    joinLog("Join refused", address, "room not found", route.roomId);
    rejectGameSocket(
      upgraded.socket,
      "Room not found. The game may have ended.",
      release,
    );
  } else {
    joinLogConnection(
      "Room connection from",
      address,
      ": room " + room.id + ", port " + room.port,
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

/** Where LobbyWs_Start listens: lobby_server.ts's -wsport, -wshost, -wstls. */
export interface LobbyWsOptions {
  port: number;
  host: string;
  tls: boolean;
  certFile: string;
  keyFile: string;
}

/** Serve the WebSocket lobby and room proxy, and prune browser-room sessions. */
export async function LobbyWs_Start(opts: LobbyWsOptions): Promise<void> {
  const options: Deno.ServeTcpOptions & { cert?: string; key?: string } = {
    port: opts.port,
    hostname: opts.host,
    onListen: ({ hostname, port }) => {
      sysPrintf(
        "Lobby WebSocket listening on %s://%s:%d\n",
        opts.tls ? "wss" : "ws",
        hostname.includes(":") ? "[" + hostname + "]" : hostname,
        port,
      );
    },
    onError: (error: unknown) => {
      sysPrintf("WebSocket request error: %s\n", (error as Error).message);
      return new Response("Internal Server Error\n", { status: 500 });
    },
  };
  if (opts.tls) {
    options.cert = await Deno.readTextFile(opts.certFile);
    options.key = await Deno.readTextFile(opts.keyFile);
  }
  wsAbort = new AbortController();
  options.signal = wsAbort.signal;
  Deno.serve(options, handleLobbyHttpRequest);
  rtcPruneTimer = setInterval(() => pruneRtcSessions(), 15 * 1000);
}

/** Stop LobbyWs_Start's listener and prune timer. */
export function LobbyWs_Stop(): void {
  if (wsAbort !== null) {
    wsAbort.abort();
    wsAbort = null;
  }
  if (rtcPruneTimer !== null) {
    clearInterval(rtcPruneTimer);
    rtcPruneTimer = null;
  }
}

// Icaro Engine Lobby Server for Deno
// Lightweight server that only handles room management
// Spawns separate game server processes for each room
//
// Usage: see apps/room-server/README.md ("Run the Lobby Server") for the scoped
// permission flags, or `deno task lobby` from the repository root.

import { comGameDirIsValid, sysPrintf } from "../../src/platform/sys.ts";
import { joinLog } from "../../src/platform/join_log.ts";
import {
  QUIC_CloseEndpoints,
  QUIC_OpenEndpoints,
} from "../../src/platform/deno/quic_listen.ts";
import { Lobby_EncodeFrame as encodeFrame } from "../../src/net/protocol/lobby.ts";
import { Lobby_ParseBlockedHosts } from "./lobby_protocol.ts";
import { Turnstile_ConfigFrom, type TurnstileConfig } from "./turnstile.ts";
import {
  BASE_PORT,
  MAX_ROOMS,
  RoomManager_CleanupIdleRooms,
  RoomManager_CleanupUnhealthyRooms,
  RoomManager_SetConfig,
  RoomManager_ShutdownAll,
} from "./room_process_manager.ts";
import { GD_PAK } from "../../src/platform/deno/game_data.ts";
import {
  handleLobbyRequest,
  Lobby_SetTurnstile,
  type LobbyMessage,
  reserveLobbySession,
  rtcLobby,
  turnstileConfig,
} from "./lobby_requests.ts";
import { LobbyWs_Start, LobbyWs_Stop } from "./lobby_websocket.ts";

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
      if (comGameDirIsValid(dir)) {
        CONFIG.gameDir = dir;
      } else {
        sysPrintf("Ignoring -game %s: not a game directory name\n", dir);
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

// The settings from the environment. Needs --allow-env for the three
// TURNSTILE_* names; without it the check stays off.
function Lobby_TurnstileConfigFromEnv(): TurnstileConfig | null {
  try {
    return Turnstile_ConfigFrom((name) => Deno.env.get(name));
  } catch (error) {
    // Without the permission the lobby can't tell whether a sitekey is
    // set, so say plainly that rooms are unprotected
    sysPrintf(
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
    sysPrintf(
      "WARNING: BLOCKED_HOSTS is ignored: cannot read it (%s). Run with --allow-env=BLOCKED_HOSTS (deno task lobby does).\n",
      (error as Error).message,
    );
    return undefined;
  }
}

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
      joinLog("Lobby request failed", address, "no stream");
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
      joinLog(
        "Lobby request failed",
        address,
        "reading the message failed",
        (e as Error).message,
      );
      wt.close();
      return;
    }

    if (msg === null) {
      joinLog("Lobby request failed", address, "empty message");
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
    joinLog(
      "Lobby request failed",
      address,
      "session error",
      (error as Error).message,
    );
    try {
      wt.close();
    } catch { /* ignore */ }
  }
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
          joinLog(
            "Lobby request failed",
            address,
            "connection error",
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
        // Among them a client that turned down the server's certificate
        joinLog(
          "Lobby request failed",
          "",
          "QUIC connection failed",
          (error as Error).message,
        );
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
// connection (the client returns to the menu; the room link rejoins).
// src/platform/browser/net/websocket.ts is the client side.

/**
 * Start the lobby server
 */
async function startServer() {
  sysPrintf("========================================\n");
  sysPrintf("Icaro Lobby Server v1.0\n");
  sysPrintf("========================================\n\n");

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

  sysPrintf(
    "Lobby server listening on port %d on %s\n",
    CONFIG.port,
    bound.description,
  );
  sysPrintf(
    "Rooms will spawn on ports %d-%d (up to %d rooms)\n\n",
    BASE_PORT,
    BASE_PORT + MAX_ROOMS - 1,
    MAX_ROOMS,
  );

  if (CONFIG.wsPort !== null) {
    await LobbyWs_Start({
      port: CONFIG.wsPort,
      host: CONFIG.wsHost,
      tls: CONFIG.wsTls,
      certFile: CONFIG.certFile,
      keyFile: CONFIG.keyFile,
    });
  }

  // Start cleanup timer (every minute; rooms idle for 5 minutes are reaped)
  setInterval(() => {
    const unhealthy = RoomManager_CleanupUnhealthyRooms();
    if (unhealthy > 0) {
      sysPrintf("Cleaned up %d unhealthy rooms\n", unhealthy);
    }

    const cleaned = RoomManager_CleanupIdleRooms();
    if (cleaned > 0) {
      sysPrintf("Cleaned up %d idle rooms\n", cleaned);
    }
  }, 60 * 1000);

  // Accept connections
  await Promise.all(listeners.map((listener) => acceptConnections(listener)));
}

function shutdown(reason: string, code: number) {
  sysPrintf("%s, shutting down...\n", reason);
  RoomManager_ShutdownAll();
  if (quicEndpoints !== null) {
    const endpoints = quicEndpoints;
    quicEndpoints = null;
    QUIC_CloseEndpoints(endpoints);
  }
  LobbyWs_Stop();
  Deno.exit(code);
}

/**
 * Main entry point
 */
async function main() {
  // Global unhandled rejection handler - prevent server crashes from async errors
  globalThis.addEventListener("unhandledrejection", (event) => {
    sysPrintf("Unhandled promise rejection: %s\n", String(event.reason));
    event.preventDefault(); // Prevent default crash behavior
  });

  parseArgs();

  rtcLobby.blockedHosts = Lobby_ParseBlockedHosts(Lobby_BlockedHostsFromEnv());
  Lobby_SetTurnstile(Lobby_TurnstileConfigFromEnv());
  if (turnstileConfig === null) {
    sysPrintf(
      "Turnstile: off (no TURNSTILE_SITEKEY); rooms are created without a check\n",
    );
  } else if (
    turnstileConfig.secret === "" || turnstileConfig.hostnames.size === 0
  ) {
    sysPrintf(
      "Turnstile: TURNSTILE_SECRET or TURNSTILE_HOSTNAMES is missing; the challenge is sent but every token is refused\n",
    );
  } else {
    sysPrintf(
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

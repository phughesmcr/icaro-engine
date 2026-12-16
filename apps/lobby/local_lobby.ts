// The lobby on this machine, for development and the netplay browser check:
// the Cloudflare lobby's own logic (worker/src/lobby_core.js) behind a Deno
// WebSocket listener on 127.0.0.1, with memory for its storage. No TURN, no
// Turnstile and no Origin check, so never expose it.
//
//   deno task lobby

import { LobbyCore } from "./worker/src/lobby_core.js";

const HOST = "127.0.0.1";
const PORT = 4433; // where a page on localhost looks (wsDefaultServer)

type IceServers = () => readonly unknown[];

/** A Durable Object's side of a WebSocket: the session kept on the socket */
class LobbySocket {
  #socket: WebSocket;
  #attachment: unknown = null;

  constructor(socket: WebSocket) {
    this.#socket = socket;
  }

  send(bytes: Uint8Array<ArrayBuffer>): void {
    this.#socket.send(bytes);
  }

  close(code: number, reason: string): void {
    this.#socket.close(code, reason);
  }

  serializeAttachment(value: unknown): void {
    this.#attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.#attachment;
  }
}

/**
 * Serves the lobby at any path that ends in /lobby. iceServers replaces the
 * lobby's default STUN servers.
 */
export function serveLocalLobby(
  port: number = PORT,
  iceServers: IceServers | null = null,
): Deno.HttpServer<Deno.NetAddr> {
  let alarm: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const core = new LobbyCore({
    getWebSockets: () => [],
    acceptWebSocket: () => {},
    storage: {
      getAlarm: () => Promise.resolve(alarm),
      setAlarm: (at: number) => {
        alarm = at;
        clearTimeout(timer);
        timer = setTimeout(() => {
          alarm = null;
          core.alarm();
        }, Math.max(0, at - Date.now()));
        return Promise.resolve();
      },
    },
  }, {});
  if (iceServers !== null) core.lobby.iceServers = iceServers;

  const server = Deno.serve({
    hostname: HOST,
    port,
    onListen: (addr) =>
      console.log("Lobby at ws://%s:%d/lobby", addr.hostname, addr.port),
  }, (request, info) => {
    if (
      new URL(request.url).pathname.endsWith("/lobby") === false ||
      request.headers.get("upgrade")?.toLowerCase() !== "websocket"
    ) {
      return new Response("Not found\n", { status: 404 });
    }
    const ip = info.remoteAddr.hostname;
    if (core.canAccept(ip) === false) {
      return new Response("Too many sessions\n", { status: 503 });
    }

    const { socket, response } = Deno.upgradeWebSocket(request);
    const ws = new LobbySocket(socket);
    socket.binaryType = "arraybuffer";
    // One frame at a time, as a Durable Object's input gate has it
    let queue: Promise<unknown> = Promise.resolve();
    const run = (step: () => unknown) => {
      queue = queue.then(step).catch((e) => console.error("Lobby:", e));
    };
    socket.onopen = () => run(() => core.accept(ws, ip));
    socket.onmessage = (event) => run(() => core.message(ws, event.data));
    socket.onclose = (event) => run(() => core.closed(ws, event.code));
    return response;
  });
  server.finished.then(() => clearTimeout(timer));
  return server;
}

if (import.meta.main) serveLocalLobby();

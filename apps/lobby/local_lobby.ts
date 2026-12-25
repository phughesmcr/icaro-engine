// The Cloudflare lobby's own logic (worker/src/lobby_core.ts) behind a Deno
// WebSocket: for development and the netplay browser check on 127.0.0.1, and
// for a local network through lan.ts. `deno task lobby` keeps its storage on
// disk, as the Worker does, so hosts get their rooms back after a restart;
// other callers keep it in memory. No TURN, no Turnstile and no Origin check,
// so never open it to the internet.
//
//   deno task lobby

import { LobbyCore } from "./worker/src/lobby_core.ts";

const HOST = "127.0.0.1";
const PORT = 4433; // where a page on localhost looks (wsDefaultServer)

type IceServers = () => readonly unknown[];

/**
 * A Durable Object's ctx.storage.kv over localStorage, which Deno keeps on disk
 * for this project
 */
export function localStorageKv(prefix = "icaro-lobby:") {
  const keys = () =>
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
  return {
    get(key: string): unknown {
      const text = localStorage.getItem(prefix + key);
      return text === null ? undefined : JSON.parse(text);
    },
    put(key: string, value: unknown): void {
      localStorage.setItem(prefix + key, JSON.stringify(value));
    },
    delete(key: string): boolean {
      const had = localStorage.getItem(prefix + key) !== null;
      localStorage.removeItem(prefix + key);
      return had;
    },
    *list(options: { prefix: string }): Iterable<[string, unknown]> {
      for (const key of keys()) {
        if (key.startsWith(prefix + options.prefix)) {
          const name = key.slice(prefix.length);
          yield [name, this.get(name)];
        }
      }
    },
  };
}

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
 * A lobby: accept answers a WebSocket upgrade from the address ip, and close
 * stops its timer. iceServers replaces the default STUN servers; kv outlives
 * the lobby (null: memory).
 */
export function createLocalLobby(
  iceServers: IceServers | null = null,
  kv: ReturnType<typeof localStorageKv> | null = null,
) {
  let alarm: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const core = new LobbyCore({
    getWebSockets: () => [],
    acceptWebSocket: () => {},
    storage: {
      kv,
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

  const accept = (request: Request, ip: string): Response => {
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
  };
  return { accept, close: () => clearTimeout(timer) };
}

/** Serves a lobby on this machine only, at any path that ends in /lobby */
export function serveLocalLobby(
  port: number = PORT,
  iceServers: IceServers | null = null,
  kv: ReturnType<typeof localStorageKv> | null = null,
): Deno.HttpServer<Deno.NetAddr> {
  const lobby = createLocalLobby(iceServers, kv);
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
    return lobby.accept(request, info.remoteAddr.hostname);
  });
  server.finished.then(lobby.close);
  return server;
}

if (import.meta.main) serveLocalLobby(PORT, null, localStorageKv());

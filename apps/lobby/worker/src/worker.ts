// Lobby Worker for rooms hosted in browsers: routes <prefix>/lobby to one
// Durable Object, which keeps the room table and relays WebRTC signals.
// Only the Workers-only parts are here (the DurableObject base class,
// WebSocketPair, the 101 response); lobby_core.ts has the logic, so Deno
// tests can run it. See ../README.md to deploy.

// @ts-types="./cloudflare_workers.d.ts"
import { DurableObject } from "cloudflare:workers";
import { Lobby_Gate } from "./gate.ts";
import {
  type LobbyContext,
  LobbyCore,
  type LobbyEnv,
  type LobbySocket,
} from "./lobby_core.ts";

/** The runtime's global: a new socket's two ends, the client's first */
declare const WebSocketPair: new () => { 0: LobbySocket; 1: LobbySocket };

/** The Worker's bindings, variables and secrets (wrangler.jsonc) */
interface Env extends LobbyEnv {
  LOBBY: LobbyNamespace;
}

/** The part of a DurableObjectNamespace that this file uses */
interface LobbyNamespace {
  idFromName(name: string): LobbyId;
  get(id: LobbyId): { fetch(request: Request): Promise<Response> };
}

/** A DurableObjectId, which only the namespace reads */
interface LobbyId {
  toString(): string;
}

export class Lobby extends DurableObject<LobbyContext, Env> {
  readonly core: LobbyCore;

  constructor(ctx: LobbyContext, env: Env) {
    super(ctx, env);
    this.core = new LobbyCore(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    // Set by Cloudflare's edge, so a client can't forge it
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (this.core.canAccept(ip) === false) {
      return new Response("Too many sessions\n", { status: 503 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    await this.core.accept(server, ip);
    // webSocket is the Workers runtime's own addition to ResponseInit
    const upgrade: ResponseInit & { webSocket: LobbySocket } = {
      status: 101,
      webSocket: client,
    };
    return new Response(null, upgrade);
  }

  async webSocketMessage(
    ws: LobbySocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    await this.core.message(ws, message);
  }

  webSocketClose(
    ws: LobbySocket,
    code: number,
    _reason: string,
    _wasClean: boolean,
  ): void {
    this.core.closed(ws, code);
  }

  webSocketError(ws: LobbySocket, _error: unknown): void {
    this.core.closed(ws, 1011);
  }

  async alarm(): Promise<void> {
    await this.core.alarm();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Path, upgrade, Origin and the per-IP connection rate (gate.ts)
    const refused = await Lobby_Gate(request, env);
    if (refused !== null) return refused;
    // One lobby for every client: rooms are listed and joined by code
    return env.LOBBY.get(env.LOBBY.idFromName("lobby")).fetch(request);
  },
};

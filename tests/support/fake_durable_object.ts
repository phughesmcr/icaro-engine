// What the Cloudflare lobby (apps/lobby/worker/src/lobby_core.ts) gets from the
// Workers runtime: a Durable Object's ctx and its hibernatable sockets.

import type {
  LobbyContext,
  LobbyCore,
  LobbySocket,
} from "../../apps/lobby/worker/src/lobby_core.ts";
import type { LobbyStore } from "../../apps/lobby/lobby_protocol.ts";
import type { RtcRole } from "../../apps/lobby/lobby_rtc.ts";
import { Lobby_DecodeFrame } from "../../src/net/protocol/lobby.ts";
import { required } from "./required.ts";

const decoder = new TextDecoder();

/** A frame the lobby sent: a LOBBY_ERROR's text, or any other's JSON */
export interface SentFrame {
  type: number;
  text: string;
}

/** A hibernatable WebSocket's server end */
export class FakeHibernatableSocket implements LobbySocket {
  readonly sent: SentFrame[] = [];
  closed: { code: number; reason: string } | null = null;
  /** As JSON; undefined until one is set */
  attachment: string | undefined;

  send(bytes: Uint8Array): void {
    if (this.closed !== null) throw new Error("closed");
    const frame = required(Lobby_DecodeFrame(new Uint8Array(bytes)), "a frame");
    this.sent.push({ type: frame.type, text: decoder.decode(frame.data) });
  }

  close(code: number, reason: string): void {
    if (this.closed !== null) throw new Error("already closed");
    this.closed = { code, reason };
  }

  serializeAttachment(value: unknown): void {
    this.attachment = JSON.stringify(value);
  }

  deserializeAttachment(): unknown {
    return this.attachment === undefined ? null : JSON.parse(this.attachment);
  }
}

/** ctx.storage.kv: values are structured clones, as the real one stores them */
function fakeKv(): LobbyStore & { readonly entries: Map<string, unknown> } {
  const entries = new Map<string, unknown>();
  return {
    entries,
    get: (key) => structuredClone(entries.get(key)),
    put: (key, value) => {
      entries.set(key, structuredClone(value));
    },
    delete: (key) => entries.delete(key),
    *list({ prefix }) {
      for (const key of [...entries.keys()].sort()) {
        if (key.startsWith(prefix)) {
          yield [key, structuredClone(entries.get(key))];
        }
      }
    },
  };
}

/** A ctx that keeps its sockets, alarm and storage from one object to the next */
export class FakeContext implements LobbyContext {
  readonly sockets: LobbySocket[] = [];
  alarm: number | null = null;
  readonly storage = {
    // A SQLite-backed object's synchronous key-value API
    kv: fakeKv(),
    getAlarm: () => Promise.resolve(this.alarm),
    setAlarm: (at: number) => {
      this.alarm = at;
      return Promise.resolve();
    },
  };

  acceptWebSocket(ws: LobbySocket): void {
    this.sockets.push(ws);
  }

  /** The open ones, as the runtime gives them */
  getWebSockets(): LobbySocket[] {
    return this.sockets.filter((ws) =>
      !(ws instanceof FakeHibernatableSocket) || ws.closed === null
    );
  }
}

/** How many ICE servers the lobby mints for a client: 0 means STUN only */
export async function mintedCount(
  core: LobbyCore,
  ip: string,
  role: RtcRole,
): Promise<number> {
  const servers = await core.iceServers(ip, role);
  if (!Array.isArray(servers)) throw new Error("not a list of ICE servers");
  return servers.length;
}

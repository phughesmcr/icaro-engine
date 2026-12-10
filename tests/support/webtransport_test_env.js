// Shared setup for the WebTransport driver lifecycle tests: the server
// driver wired to net_main's real sockets, plus raw-client helpers.

// net_driver.js comes first: it bootstraps the module graph.
const {
  netFraming,
  netQsocket,
  net_message,
  setupNetServer,
  delay,
  waitFor,
} = await import("./net_driver.js");
export {
  captureOutput,
  message,
  net,
  net_message,
  net_state,
  netFraming,
  netMain,
  netQsocket,
  svCheckForNewClients,
  svs,
} from "./net_driver.js";
export const server = await import("../../server/net_webtransport_server.ts");
const { createFakeWebTransportPair } = await import("./fake_webtransport.js");

// Reads [len:u16le][payload] frames from a raw stream reader.
export class FrameReader {
  constructor(reader) {
    this.reader = reader;
    this.buffer = new Uint8Array(0);
    this.ended = false;
  }

  // Resolves to the next payload, or null once the stream ends.
  async read(timeoutMs = 2000) {
    const deadline = performance.now() + timeoutMs;
    while (true) {
      if (this.buffer.length >= 2) {
        const length = this.buffer[0] | (this.buffer[1] << 8);
        if (this.buffer.length >= 2 + length) {
          const payload = this.buffer.slice(2, 2 + length);
          this.buffer = this.buffer.slice(2 + length);
          return payload;
        }
      }

      if (this.ended) return null;

      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("FrameReader timed out")),
          Math.max(1, deadline - performance.now()),
        );
      });

      let result;
      try {
        result = await Promise.race([this.reader.read(), timeout]);
      } catch (error) {
        if (error.message === "FrameReader timed out") throw error;
        this.ended = true;
        return null;
      } finally {
        clearTimeout(timer);
      }

      if (result.done) {
        this.ended = true;
        continue;
      }

      const merged = new Uint8Array(this.buffer.length + result.value.length);
      merged.set(this.buffer, 0);
      merged.set(result.value, this.buffer.length);
      this.buffer = merged;
    }
  }
}

// A bare client: opens the reliable stream and optionally sends the hello.
export async function rawClient(pair, { hello = true } = {}) {
  const stream = await pair.client.createBidirectionalStream();
  const writer = stream.writable.getWriter();
  const frames = new FrameReader(stream.readable.getReader());
  if (hello) await writer.write(netFraming.WT_BuildHelloFrame());
  return { pair, writer, frames };
}

let nextAddress = 1;

// Start a session on the server driver; returns the pair and the accept promise.
export function openSession(ip = null, options = {}) {
  const pair = createFakeWebTransportPair(options);
  const n = nextAddress++;
  const host = ip ?? "10.0.0." + n;
  const accepted = server.WT_AcceptSessionForTest(
    pair.server,
    host + ":" + (40000 + n),
    host,
  );
  return { pair, accepted };
}

export async function connectRaw(ip = null) {
  const { pair, accepted } = openSession(ip);
  const client = await rawClient(pair);
  await accepted;
  const reply = netFraming.WT_ParseHandshakeReply(await client.frames.read());
  return { ...client, reply };
}

const DEFAULT_CONFIG = {
  maxSessionsPerIp: 8,
  maxHandshakingSessions: 16,
  handshakeTimeoutMs: 10000,
  pendingAcceptTimeoutMs: 30000,
  closeFlushMs: 1000,
};

export function setupServer({ maxclients = 2, sockets = 8, config = {} } = {}) {
  const restore = setupNetServer({
    checkNewConnections: server.WT_CheckNewConnections,
    maxclients,
    sockets,
  });

  server.WT_SetSocketAllocator((pending) =>
    netQsocket.NET_NewQSocket(1, pending)
  );
  server.WT_SetSocketFreer(netQsocket.NET_FreeQSocket);
  server.WT_SetConfig({
    ...DEFAULT_CONFIG,
    handshakeTimeoutMs: 300,
    closeFlushMs: 300,
    ...config,
  });

  return async function teardown() {
    server.WT_Shutdown();
    // Free sockets still queued for acceptance (their connections are dead now).
    while (server.WT_CheckNewConnections() !== null) { /* drain */ }
    await waitFor(
      () => {
        const stats = server.WT_GetSessionStatsForTest();
        return stats.handshaking === 0 && stats.live === 0 &&
          stats.pending === 0;
      },
      3000,
      "server sessions to close",
    );
    await delay(10);

    server.WT_SetConfig(DEFAULT_CONFIG);
    server.WT_SetSocketAllocator(null);
    server.WT_SetSocketFreer(null);
    restore();
  };
}

export function drainMessages(sock) {
  const results = [];
  while (true) {
    const ret = server.WT_QGetMessage(sock);
    if (ret <= 0) {
      results.push(ret);
      return results;
    }

    results.push({
      ret,
      payload: net_message.data.slice(0, net_message.cursize),
    });
  }
}

export function packetAck(packet) {
  return new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
    .getUint32(5, true) | 0;
}

export function packetSequence(packet) {
  return new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
    .getUint32(1, true) | 0;
}

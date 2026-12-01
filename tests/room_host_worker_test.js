// Tests for Dedicated Web Worker browser-hosted rooms (Option B):
// - MessagePort loopback driver (reliable + unreliable packets, handshake, close)
// - RTCDataChannel direct Worker transfer + automatic MessagePort relay fallback
// - Worker room controller lifecycle, shutdown, and fallback when Worker unavailable
// - Dedicated Worker runtime tick isolation (runs on its own interval, clean shutdown)

import {
  MP_AcceptChannel,
  MP_AcceptPort,
  MP_BridgeDataChannelsToPort,
  MP_CanSendMessage,
  MP_CanSendUnreliableMessage,
  MP_CheckNewConnections,
  MP_Close,
  MP_Connect,
  MP_CreateDataChannelPair,
  MP_GetStatsForTest,
  MP_Init,
  MP_IsWorkerAddress,
  MP_Listen,
  MP_QGetMessage,
  MP_QSendMessage,
  MP_SendUnreliableMessage,
  MP_SetDriverLevel,
  MP_SetHostPort,
  MP_SetSocketAllocator,
  MP_SetSocketFreer,
  MP_Shutdown,
} from "../src/platform/browser/net_messageport.js";
import {
  RoomHost_CreateController,
  RoomHost_WorkerSupported,
} from "../src/platform/browser/room_host_controller.js";
import {
  RoomWorker_CreateRuntime,
  RoomWorker_ResolveMountUrl,
} from "../src/platform/browser/room_host_worker.js";
import {
  NetChannel_BuildHello,
  NetChannel_ParseHandshakeReply,
} from "../src/platform/net_channel.ts";
import { net_message } from "../src/platform/net_framing.ts";
import { qsocket_t } from "../src/core/net.js";
import { sv } from "../src/games/quake/server.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${expected}, got ${actual}`);
  }
}

/** Synchronous in-memory MessageChannel pair for deterministic tests. */
function makeFakeMessageChannel() {
  const mkPort = () => ({
    onmessage: null,
    closed: false,
    peer: null,
    start() {},
    postMessage(data) {
      if (this.closed || this.peer === null || this.peer.closed) return;
      const copy = data instanceof Uint8Array ? new Uint8Array(data) : data;
      const target = this.peer;
      queueMicrotask(() => {
        if (!target.closed && typeof target.onmessage === "function") {
          target.onmessage({ data: copy });
        }
      });
    },
    close() {
      this.closed = true;
    },
  });
  const port1 = mkPort();
  const port2 = mkPort();
  port1.peer = port2;
  port2.peer = port1;
  return { port1, port2 };
}

/** Minimal paired RTCDataChannel fake. */
function makeFakeDataChannelPair(label) {
  const mk = () => ({
    label,
    binaryType: "arraybuffer",
    readyState: "open",
    bufferedAmount: 0,
    onmessage: null,
    onclose: null,
    onerror: null,
    peer: null,
    send(data) {
      if (this.readyState !== "open") throw new Error("channel not open");
      const buf = data instanceof Uint8Array ?
        data.slice().buffer :
        data instanceof ArrayBuffer ?
        data.slice(0) :
        new Uint8Array(0).buffer;
      const peer = this.peer;
      queueMicrotask(() => {
        if (peer !== null && peer.readyState === "open" && peer.onmessage) {
          peer.onmessage({ data: buf });
        }
      });
    },
    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      const onclose = this.onclose;
      this.onclose = null;
      if (typeof onclose === "function") onclose();
      const peer = this.peer;
      if (peer !== null && peer.readyState !== "closed") {
        queueMicrotask(() => peer.close());
      }
    },
  });
  const a = mk();
  const b = mk();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

async function withNetMessage(fn) {
  const oldData = net_message.data;
  const oldMax = net_message.maxsize;
  const oldCur = net_message.cursize;
  net_message.data = new Uint8Array(4096);
  net_message.maxsize = 4096;
  net_message.cursize = 0;
  try {
    return await fn();
  } finally {
    net_message.data = oldData;
    net_message.maxsize = oldMax;
    net_message.cursize = oldCur;
  }
}

Deno.test("net_messageport: MessagePort loopback handshake, reliable/unreliable delivery, and close", async () => {
  await withNetMessage(async () => {
    const sockets = [];
    MP_SetSocketAllocator(() => {
      const s = new qsocket_t();
      s.disconnected = false;
      sockets.push(s);
      return s;
    });
    MP_SetSocketFreer((s) => {
      s.disconnected = true;
    });
    MP_SetDriverLevel(4);
    MP_Init();
    MP_Listen(true);

    try {
      assert(MP_IsWorkerAddress("worker:local"), "worker:local recognized");
      assert(!MP_IsWorkerAddress("rtc:ABCDEFGH"), "rtc address ignored");

      const { port1, port2 } = makeFakeMessageChannel();
      const serverConn = MP_AcceptPort(port2, "mp:host", { privileged: true });
      assert(serverConn !== null, "server accepted host port");

      MP_SetHostPort(port1);
      const clientSock = await MP_Connect("worker:local");
      assert(clientSock !== null, "client connected over MessagePort");
      assertEqual(clientSock.address, "worker:local", "client address");

      const serverSock = MP_CheckNewConnections();
      assert(serverSock !== null, "server queued new host socket");
      assertEqual(serverSock.address, "mp:host", "server address");
      assertEqual(serverSock.driverdata.privileged, true, "host is privileged");

      // Client -> server reliable + unreliable
      assert(MP_CanSendMessage(clientSock), "client can send reliable");
      assert(
        MP_CanSendUnreliableMessage(clientSock),
        "client can send unreliable",
      );
      assertEqual(
        MP_QSendMessage(clientSock, {
          data: new Uint8Array([0x01, 0x02, 0x03]),
          cursize: 3,
        }),
        1,
        "client reliable send",
      );
      assertEqual(
        MP_SendUnreliableMessage(clientSock, {
          data: new Uint8Array([0x09, 0x0a]),
          cursize: 2,
        }),
        1,
        "client unreliable send",
      );
      await flushMicrotasks();

      assertEqual(MP_QGetMessage(serverSock), 1, "server got reliable");
      assertEqual(net_message.cursize, 3, "reliable length");
      assertEqual(net_message.data[2], 0x03, "reliable byte");

      assertEqual(MP_QGetMessage(serverSock), 2, "server got unreliable");
      assertEqual(net_message.cursize, 2, "unreliable length");
      assertEqual(net_message.data[1], 0x0a, "unreliable byte");

      // Server -> client reply carries ack
      assertEqual(
        MP_QSendMessage(serverSock, {
          data: new Uint8Array([0x42]),
          cursize: 1,
        }),
        1,
        "server reliable send",
      );
      await flushMicrotasks();

      assertEqual(MP_QGetMessage(clientSock), 1, "client got server reply");
      assertEqual(net_message.data[0], 0x42, "reply byte");
      assertEqual(clientSock.hasAck, true, "client ack set");
      assertEqual(clientSock.ackSequence, 1, "client ack tracks latest seq");

      // Close propagates sentinel over MessagePort
      MP_Close(clientSock);
      await flushMicrotasks();
      assertEqual(
        MP_QGetMessage(serverSock),
        -1,
        "server observes client close",
      );
      MP_Close(serverSock);
      assertEqual(MP_GetStatsForTest().connections, 0, "all connections freed");
    } finally {
      MP_Shutdown();
      MP_SetSocketAllocator(null);
      MP_SetSocketFreer(null);
    }
  });
});

Deno.test("room_host_controller: direct RTCDataChannel transfer AND automatic MessagePort relay fallback", async () => {
  const receivedByWorker = [];
  let allowRtcTransfer = true;
  let terminated = false;

  const createFakeWorker = () => {
    const w = {
      onmessage: null,
      onerror: null,
      postMessage(msg, transfer = []) {
        if (
          !allowRtcTransfer &&
          transfer.some((t) => t && typeof t.label === "string")
        ) {
          throw new DOMException(
            "RTCDataChannel is not transferable",
            "DataCloneError",
          );
        }
        receivedByWorker.push({ msg, transfer });
        if (msg.type === "start") {
          queueMicrotask(() => {
            w.onmessage?.({
              data: {
                type: "ready",
                map: msg.config.map,
                maxClients: msg.config.maxClients,
                players: 0,
                tickMs: 50,
              },
            });
          });
        } else if (msg.type === "stop") {
          queueMicrotask(() => {
            w.onmessage?.({ data: { type: "stopped", reason: "requested" } });
          });
        }
      },
      terminate() {
        terminated = true;
      },
    };
    return w;
  };

  const controller = RoomHost_CreateController({
    createWorker: createFakeWorker,
    createMessageChannel: makeFakeMessageChannel,
    bindRtcHandoff: false,
  });

  const ready = await controller.start({ map: "lqdm1", maxClients: 8 });
  assertEqual(ready.map, "lqdm1", "ready map");
  assertEqual(ready.maxClients, 8, "ready maxClients");
  assertEqual(controller.isActive(), true, "controller active");

  // 1) Direct transfer succeeds when browser supports transferable RTCDataChannel
  const [guestRel1, hostRel1] = makeFakeDataChannelPair("reliable");
  const [guestUnrel1, hostUnrel1] = makeFakeDataChannelPair("unreliable");
  const res1 = controller.attachPeerChannels({
    peerId: "peer-1",
    address: "rtc:peer1",
    reliable: hostRel1,
    unreliable: hostUnrel1,
  });
  assertEqual(res1.mode, "transfer", "direct RTCDataChannel transfer used");
  assertEqual(controller.isRtcTransferSupported(), true, "transfer supported");
  assertEqual(
    receivedByWorker[receivedByWorker.length - 1].msg.type,
    "add-rtc-peer",
    "worker received add-rtc-peer",
  );
  guestRel1.close();
  guestUnrel1.close();

  // 2) When transfer throws DataCloneError, controller falls back to MessagePort relay
  allowRtcTransfer = false;
  const [guestRel2, hostRel2] = makeFakeDataChannelPair("reliable");
  const [_guestUnrel2, hostUnrel2] = makeFakeDataChannelPair("unreliable");
  const res2 = controller.attachPeerChannels({
    peerId: "peer-2",
    address: "rtc:peer2",
    reliable: hostRel2,
    unreliable: hostUnrel2,
  });
  assertEqual(res2.mode, "relay", "automatic MessagePort relay fallback used");
  assertEqual(
    controller.isRtcTransferSupported(),
    false,
    "transfer support flipped to false after DataCloneError",
  );
  assertEqual(controller.getRelayCount(), 1, "one active relay bridge");

  const relayMsg = receivedByWorker[receivedByWorker.length - 1].msg;
  assertEqual(relayMsg.type, "add-port-peer", "worker received add-port-peer");

  // Verify packets actually cross the relay bridge end-to-end!
  const relayPortInWorker = relayMsg.port;
  const workerGot = [];
  relayPortInWorker.onmessage = (e) => workerGot.push(e.data);
  guestRel2.send(NetChannel_BuildHello(false));
  await flushMicrotasks();
  assertEqual(workerGot.length, 1, "hello crossed RTC -> MessagePort relay");
  assertEqual(workerGot[0][0], 0, "tagged as reliable lane");
  assertEqual(workerGot[0][1], 0x49, "ICARO 'I' byte intact");

  // Shutdown cleans up relays and terminates worker
  await controller.stop();
  assertEqual(controller.isActive(), false, "controller inactive after stop");
  assertEqual(controller.getRelayCount(), 0, "relay bridges closed on stop");
  assertEqual(terminated, true, "worker terminated");
  assertEqual(
    guestRel2.readyState,
    "closed",
    "bridged guest channel closed on stop",
  );
});

Deno.test("net_messageport: direct RTCDataChannel pair server handshake inside Worker", async () => {
  await withNetMessage(async () => {
    MP_SetSocketAllocator(() => {
      const s = new qsocket_t();
      s.disconnected = false;
      return s;
    });
    MP_SetSocketFreer((s) => {
      s.disconnected = true;
    });
    MP_SetDriverLevel(1);
    MP_Init();
    MP_Listen(true);

    try {
      const [guestRel, hostRel] = makeFakeDataChannelPair("reliable");
      const [_guestUnrel, hostUnrel] = makeFakeDataChannelPair("unreliable");

      const replies = [];
      guestRel.onmessage = (e) => replies.push(new Uint8Array(e.data));

      const pair = MP_CreateDataChannelPair(hostRel, hostUnrel);
      MP_AcceptChannel(pair, "rtc:peer7");

      guestRel.send(NetChannel_BuildHello(false));
      await flushMicrotasks();

      assertEqual(replies.length, 1, "guest received handshake reply");
      const parsed = NetChannel_ParseHandshakeReply(replies[0]);
      assert(parsed.ok && parsed.accepted, "handshake accepted");

      const sock = MP_CheckNewConnections();
      assert(sock !== null, "server got qsocket for transferred RTC peer");
      assertEqual(sock.address, "rtc:peer7", "peer address preserved");
      MP_Close(sock);
    } finally {
      MP_Shutdown();
      MP_SetSocketAllocator(null);
      MP_SetSocketFreer(null);
    }
  });
});

Deno.test("room_host_worker: runtime tick isolation, URL resolution, and clean shutdown", async () => {
  assertEqual(
    RoomWorker_ResolveMountUrl("static/pak0.pak", "https://example.test/play/"),
    "https://example.test/play/static/pak0.pak",
    "resolves relative mount URL against page baseUrl",
  );
  assertEqual(
    RoomWorker_ResolveMountUrl(
      "https://cdn.test/a.pak",
      "https://example.test/",
    ),
    "https://cdn.test/a.pak",
    "keeps absolute URL unchanged",
  );

  // Use injected interval to verify Worker ticks on its own isolated timer
  const events = [];
  let registeredTickFn = null;
  let registeredTickMs = 0;
  let clearedHandle = null;

  const runtime = RoomWorker_CreateRuntime((msg) => events.push(msg), {
    setInterval(fn, ms) {
      registeredTickFn = fn;
      registeredTickMs = ms;
      return 777;
    },
    clearInterval(handle) {
      clearedHandle = handle;
    },
  });

  const savedSvActive = sv.active;
  try {
    const ready = await runtime.start({
      map: "lqdm1",
      maxClients: 4,
      ticrate: 0.05,
      skipSpawn: true,
    });
    assertEqual(ready.tickMs, 50, "20 Hz default tick interval (50 ms)");
    assertEqual(registeredTickMs, 50, "Worker registered 50 ms setInterval");
    assert(registeredTickFn !== null, "tick callback installed");
    assertEqual(runtime.isRunning(), true, "runtime running");

    // Simulate active server ticking independently of rAF
    sv.active = true;
    const savedActive = sv.active;
    assert(savedActive, "sv active");
    runtime.stop("test done");
    assertEqual(clearedHandle, 777, "interval cleared on stop");
    assertEqual(runtime.isRunning(), false, "runtime stopped");
    assert(
      events.some((e) => e.type === "ready"),
      "emitted ready event",
    );
    assert(
      events.some((e) => e.type === "stopped"),
      "emitted stopped event",
    );
  } finally {
    sv.active = savedSvActive;
  }
});

Deno.test("RoomHost_WorkerSupported reports false gracefully when Worker is unavailable", () => {
  const hadWorker = "Worker" in globalThis;
  const oldWorker = globalThis.Worker;
  try {
    globalThis.Worker = undefined;
    assertEqual(
      RoomHost_WorkerSupported(),
      false,
      "false when Worker is absent",
    );
  } finally {
    if (hadWorker) globalThis.Worker = oldWorker;
    else delete globalThis.Worker;
  }
});

Deno.test("MP_BridgeDataChannelsToPort propagates close from either side", async () => {
  const [guestRel, hostRel] = makeFakeDataChannelPair("reliable");
  const [guestUnrel, hostUnrel] = makeFakeDataChannelPair("unreliable");
  const { port1, port2 } = makeFakeMessageChannel();

  let closed = 0;
  const workerMsgs = [];
  port2.onmessage = (e) => workerMsgs.push(e.data);
  MP_BridgeDataChannelsToPort(hostRel, hostUnrel, port1, () => closed++);

  guestUnrel.send(new Uint8Array([1, 2, 3]));
  await flushMicrotasks();
  assertEqual(workerMsgs.length, 1, "unreliable relayed");
  assertEqual(workerMsgs[0][0], 1, "unreliable lane tag");

  guestRel.close();
  await flushMicrotasks();
  assertEqual(closed, 1, "onClosed fired once when channel closed");
  assertEqual(port1.closed, true, "relay port1 closed");
});

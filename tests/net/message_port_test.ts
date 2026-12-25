// The MessagePort driver (src/net/message_port.ts): the local
// connection between the page and a server Worker, here both ends of one
// MessageChannel in the same thread.

import {
  assert,
  assertEqual,
  assertExists,
  assertJson,
} from "../support/assert.ts";
import {
  NET_MAXMESSAGE,
  netMessage,
  netPort,
  type SizeBufLike,
} from "../../src/net/framing.ts";
import {
  netSendMessage,
  netSendUnreliableMessage,
} from "../../src/net/driver.ts";
import * as net from "../../src/net/socket.ts";
import {
  createMsgPortDriver,
  MSGPORT_UNREAD_MESSAGES,
  MSGPORT_UNRELIABLE_BYTES,
  type MsgPortDriver,
} from "../../src/net/message_port.ts";

// netInit allocates it
netMessage.data = new Uint8Array(NET_MAXMESSAGE);
netMessage.maxsize = NET_MAXMESSAGE;

netPort.newQSocket = (driver) =>
  Object.assign(new net.NetSocket(), { driver, address: "" });

/** A control message the pair's own onControl takes for a flush's marker. */
const FLUSH = "msgport-test-flush";

/**
 * Both ends of one channel. toServer() and toClient() resolve once the other
 * end has handled everything this end posted before the call: a port
 * delivers in order and the driver handles each message as it arrives, so a
 * marker posted last arrives last. A timer can't promise that; under load a
 * channel may take longer than one to deliver.
 */
function pair(onServerControl?: (data: unknown) => void) {
  const channel = new MessageChannel();
  type Side = MsgPortDriver["side"];
  const waiting: Record<Side, (() => void)[]> = { client: [], server: [] };
  const control =
    (side: Side, user?: (data: unknown) => void) => (data: unknown) => {
      if (
        data !== null && typeof data === "object" && "t" in data &&
        data.t === FLUSH
      ) {
        const arrived = waiting[side].shift();
        assertExists(arrived, "a flush nobody waits for");
        arrived();
      } else if (user !== undefined) user(data);
    };
  const client = createMsgPortDriver({
    side: "client",
    port: channel.port1,
    onControl: control("client"),
  });
  const server = createMsgPortDriver({
    side: "server",
    port: channel.port2,
    onControl: control("server", onServerControl),
  });
  client.init(0);
  server.init(0);
  const flush = (from: MsgPortDriver, to: Side) =>
    new Promise<void>((resolve) => {
      waiting[to].push(resolve);
      from.postControl({ t: FLUSH });
    });
  return {
    client,
    server,
    toServer: () => flush(client, "server"),
    toClient: () => flush(server, "client"),
    close() {
      client.shutdown();
      server.shutdown();
      channel.port1.close();
      channel.port2.close();
    },
  };
}

function buf(bytes: ArrayLike<number>): SizeBufLike {
  const data = new Uint8Array(NET_MAXMESSAGE);
  data.set(bytes);
  return {
    allowoverflow: false,
    overflowed: false,
    data,
    maxsize: NET_MAXMESSAGE,
    cursize: bytes.length,
  };
}

function received() {
  return Array.from(netMessage.data.subarray(0, netMessage.cursize));
}

Deno.test("msgport: a client's messages wait for the server to accept", async () => {
  const p = pair();
  try {
    assertEqual(p.client.connect("remote"), null, "only local");
    const c = p.client.connect("local");
    assertExists(c, "connected");
    assertEqual(c.address, "localhost");
    assertEqual(p.client.qSendMessage(c, buf([1, 2, 3])), 1);
    assertEqual(p.server.checkNewConnections(), null, "nothing yet");
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s, "accepted");
    assertEqual(s.address, "LOCAL");
    assertEqual(p.server.checkNewConnections(), null, "accepted once");
    assertEqual(p.server.qGetMessage(s), 1, "reliable");
    assertEqual(received().join(), "1,2,3");
    assertEqual(p.server.qGetMessage(s), 0, "nothing more");
  } finally {
    p.close();
  }
});

Deno.test("msgport: messages arrive in order, reliable and unreliable", async () => {
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    assertEqual(p.server.qSendMessage(s, buf([10])), 1);
    assertEqual(p.server.sendUnreliableMessage(s, buf([11])), 1);
    assertEqual(p.server.sendUnreliableMessage(s, buf([12, 13])), 1);
    await p.toClient();
    assertEqual(p.client.qGetMessage(c), 1);
    assertEqual(received().join(), "10");
    assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(received().join(), "11");
    assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(received().join(), "12,13");
    assertEqual(p.client.qGetMessage(c), 0);
  } finally {
    p.close();
  }
});

Deno.test("msgport: a reliable message waits until the last one is read", async () => {
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    assertEqual(p.server.canSendMessage(s), true);
    p.server.qSendMessage(s, buf([1]));
    assertEqual(p.server.canSendMessage(s), false, "sent, unread");
    p.server.sendUnreliableMessage(s, buf([2]));
    await p.toClient();
    assertEqual(p.server.canSendMessage(s), false, "delivered, unread");
    assertEqual(p.client.qGetMessage(c), 1);
    await p.toServer();
    assertEqual(p.server.canSendMessage(s), true, "read");
  } finally {
    p.close();
  }
});

Deno.test("msgport: unreliable sends wait at loopback's byte limit", async () => {
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    // as loopback queues it, a full message is exactly the limit
    const big = buf(new Uint8Array(NET_MAXMESSAGE).fill(7));
    assertEqual(MSGPORT_UNRELIABLE_BYTES, NET_MAXMESSAGE + 4);
    assertEqual(p.server.sendUnreliableMessage(s, big), 1);
    assertEqual(p.server.sendUnreliableMessage(s, buf([1])), 0, "full");
    assertEqual(p.server.qSendMessage(s, buf([2])), 1, "reliable still goes");
    await p.toClient();
    assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(netMessage.cursize, NET_MAXMESSAGE);
    assertEqual(p.client.qGetMessage(c), 1);
    await p.toServer();
    assertEqual(p.server.sendUnreliableMessage(s, big), 1, "read, so room");
  } finally {
    p.close();
  }
});

Deno.test("msgport: many small unreliable messages wait at the message limit", async () => {
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    let sent = 0;
    for (let i = 0; i < 200; i++) {
      if (p.server.sendUnreliableMessage(s, buf([i])) === 1) sent++;
    }
    assertEqual(sent, MSGPORT_UNREAD_MESSAGES);
    await p.toClient();
    for (let i = 0; i < sent; i++) assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(received().join(), String(sent - 1));
    await p.toServer();
    assertEqual(p.server.spareBuffers, sent, "every buffer came back");
    assertEqual(p.server.sendUnreliableMessage(s, buf([9])), 1);
  } finally {
    p.close();
  }
});

Deno.test("msgport: closing ends the peer's reads after what was queued", async () => {
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    p.server.qSendMessage(s, buf([5]));
    p.server.close(s);
    assertEqual(s.driverdata, null);
    assertEqual(p.server.qGetMessage(s), -1, "closed here");
    assertEqual(p.server.qSendMessage(s, buf([6])), -1);
    await p.toClient();
    assertEqual(p.client.qGetMessage(c), 1, "queued before the close");
    assertEqual(received().join(), "5");
    assertEqual(p.client.qGetMessage(c), 0, "then nothing, as loopback");
    assertEqual(p.client.qSendMessage(c, buf([7])), -1);
    assertEqual(p.client.sendUnreliableMessage(c, buf([7])), -1);
    assertEqual(p.client.canSendMessage(c), false);
  } finally {
    p.close();
  }
});

Deno.test("msgport: a send that fails after the peer closed flags the socket lost", async () => {
  const FAKE_DRIVER = net.MAX_NET_DRIVERS - 1;
  const savedDriver = net.netDrivers[FAKE_DRIVER];
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    c.driver = FAKE_DRIVER;
    net.netDrivers[FAKE_DRIVER] = p.client;
    assertEqual(p.client.isDead(c), false, "open");
    assertEqual(netSendMessage(c, buf([1])), 1, "sent");
    assertEqual(c.lost, false, "not lost");

    p.server.close(s);
    await p.toClient();
    assertEqual(p.client.isDead(c), true, "the peer went");
    assertEqual(netSendMessage(c, buf([2])), -1, "reliable send fails");
    assertEqual(c.lost, true, "reliable: lost");
    c.lost = false;
    assertEqual(netSendUnreliableMessage(c, buf([3])), -1, "unreliable fails");
    assertEqual(c.lost, true, "unreliable: lost");
  } finally {
    net.netDrivers[FAKE_DRIVER] = savedDriver;
    p.close();
  }
});

Deno.test("msgport: a new connection ends the last and drops its messages", async () => {
  const p = pair();
  try {
    const c1 = p.client.connect("local");
    assertExists(c1);
    await p.toServer();
    const s1 = p.server.checkNewConnections();
    assertExists(s1);
    p.client.qSendMessage(c1, buf([1]));
    const c2 = p.client.connect("local");
    assertExists(c2);
    assert(c2 !== c1, "a new socket");
    assertEqual(p.client.isConnection(c1), false);
    assertEqual(p.client.isConnection(c2), true);
    p.client.qSendMessage(c2, buf([2]));
    await p.toServer();
    assertEqual(p.server.qGetMessage(s1), 1, "the old one's queue");
    assertEqual(received().join(), "1");
    assertEqual(p.server.qGetMessage(s1), 0, "then nothing");
    assertEqual(p.server.qSendMessage(s1, buf([3])), -1, "the client went");
    const s2 = p.server.checkNewConnections();
    assertExists(s2, "the new one");
    assertEqual(p.server.qGetMessage(s2), 1);
    assertEqual(received().join(), "2", "only its own");
    p.server.close(s1); // as svDropClient would, after
    assertEqual(p.server.isConnection(s2), true, "closing the old is harmless");
  } finally {
    p.close();
  }
});

Deno.test("msgport: other messages on the port go to onControl, in order", async () => {
  const seen: unknown[] = [];
  const p = pair((data) => seen.push(data));
  try {
    p.client.postControl({ cmd: "map start" });
    p.client.connect("local");
    p.client.postControl({ cmd: "after" });
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    assertJson(seen, [{ cmd: "map start" }, { cmd: "after" }]);
  } finally {
    p.close();
  }
});

Deno.test("msgport: read buffers go back to the sender for reuse", async () => {
  const p = pair();
  try {
    const c = p.client.connect("local");
    assertExists(c);
    await p.toServer();
    const s = p.server.checkNewConnections();
    assertExists(s);
    assertEqual(p.server.spareBuffers, 0);
    p.server.sendUnreliableMessage(s, buf([1]));
    p.server.sendUnreliableMessage(s, buf([2]));
    await p.toClient();
    assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(received().join(), "2");
    await p.toServer();
    assertEqual(p.server.spareBuffers, 2, "both came back");
    p.server.sendUnreliableMessage(s, buf([3]));
    assertEqual(p.server.spareBuffers, 1, "and one went out again");
    await p.toClient();
    assertEqual(p.client.qGetMessage(c), 2);
    assertEqual(received().join(), "3");
  } finally {
    p.close();
  }
});

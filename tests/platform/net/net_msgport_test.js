// The MessagePort driver (src/platform/net/net_msgport.ts): the local
// connection between the page and a server Worker, here both ends of one
// MessageChannel in the same thread.

import { assert, assertEqual } from "../../support/assert.js";
import {
  NET_MAXMESSAGE,
  net_message,
  NET_RegisterPort,
} from "../../../src/platform/net/net_framing.ts";
import {
  createMsgPortDriver,
  MSGPORT_UNREAD_MESSAGES,
  MSGPORT_UNRELIABLE_BYTES,
} from "../../../src/platform/net/net_msgport.ts";

// NET_Init allocates it
net_message.data = new Uint8Array(NET_MAXMESSAGE);
net_message.maxsize = NET_MAXMESSAGE;

NET_RegisterPort({
  newQSocket: (driver) => ({
    connecttime: 0,
    lastMessageTime: 0,
    disconnected: false,
    lost: false,
    canSend: true,
    driver,
    driverdata: null,
    ackSequence: 0,
    hasAck: false,
    sendSequence: 0,
    receiveSequence: 0,
    unreliableReceiveSequence: 0,
    receiveMessageLength: 0,
    receiveMessage: new Uint8Array(0),
    address: "",
    maxdatagram: 0,
  }),
});

/** A control message the pair's own onControl takes for a flush's marker. */
const FLUSH = "msgport-test-flush";

/**
 * Both ends of one channel. toServer() and toClient() resolve once the other
 * end has handled everything this end posted before the call: a port
 * delivers in order and the driver handles each message as it arrives, so a
 * marker posted last arrives last. A timer can't promise that; under load a
 * channel may take longer than one to deliver.
 */
function pair(onServerControl) {
  const channel = new MessageChannel();
  const waiting = { client: [], server: [] };
  const control = (side, user) => (data) => {
    if (data !== null && typeof data === "object" && data.t === FLUSH) {
      waiting[side].shift()();
    } else if (user !== undefined) user(data);
  };
  const client = createMsgPortDriver({
    side: "client",
    port: channel.port1,
    onControl: control("client", undefined),
  });
  const server = createMsgPortDriver({
    side: "server",
    port: channel.port2,
    onControl: control("server", onServerControl),
  });
  client.Init(0);
  server.Init(0);
  const flush = (from, to) =>
    new Promise((resolve) => {
      waiting[to].push(resolve);
      from.postControl({ t: FLUSH });
    });
  return {
    client,
    server,
    toServer: () => flush(client, "server"),
    toClient: () => flush(server, "client"),
    close() {
      client.Shutdown();
      server.Shutdown();
      channel.port1.close();
      channel.port2.close();
    },
  };
}

function buf(bytes) {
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
  return Array.from(net_message.data.subarray(0, net_message.cursize));
}

Deno.test("msgport: a client's messages wait for the server to accept", async () => {
  const p = pair();
  try {
    assertEqual(p.client.Connect("remote"), null, "only local");
    const c = p.client.Connect("local");
    assert(c !== null, "connected");
    assertEqual(c.address, "localhost");
    assertEqual(p.client.QSendMessage(c, buf([1, 2, 3])), 1);
    assertEqual(p.server.CheckNewConnections(), null, "nothing yet");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    assert(s !== null, "accepted");
    assertEqual(s.address, "LOCAL");
    assertEqual(p.server.CheckNewConnections(), null, "accepted once");
    assertEqual(p.server.QGetMessage(s), 1, "reliable");
    assertEqual(received().join(), "1,2,3");
    assertEqual(p.server.QGetMessage(s), 0, "nothing more");
  } finally {
    p.close();
  }
});

Deno.test("msgport: messages arrive in order, reliable and unreliable", async () => {
  const p = pair();
  try {
    const c = p.client.Connect("local");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    assertEqual(p.server.QSendMessage(s, buf([10])), 1);
    assertEqual(p.server.SendUnreliableMessage(s, buf([11])), 1);
    assertEqual(p.server.SendUnreliableMessage(s, buf([12, 13])), 1);
    await p.toClient();
    assertEqual(p.client.QGetMessage(c), 1);
    assertEqual(received().join(), "10");
    assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(received().join(), "11");
    assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(received().join(), "12,13");
    assertEqual(p.client.QGetMessage(c), 0);
  } finally {
    p.close();
  }
});

Deno.test("msgport: a reliable message waits until the last one is read", async () => {
  const p = pair();
  try {
    const c = p.client.Connect("local");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    assertEqual(p.server.CanSendMessage(s), true);
    p.server.QSendMessage(s, buf([1]));
    assertEqual(p.server.CanSendMessage(s), false, "sent, unread");
    p.server.SendUnreliableMessage(s, buf([2]));
    await p.toClient();
    assertEqual(p.server.CanSendMessage(s), false, "delivered, unread");
    assertEqual(p.client.QGetMessage(c), 1);
    await p.toServer();
    assertEqual(p.server.CanSendMessage(s), true, "read");
  } finally {
    p.close();
  }
});

Deno.test("msgport: unreliable sends wait at loopback's byte limit", async () => {
  const p = pair();
  try {
    const c = p.client.Connect("local");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    // as loopback queues it, a full message is exactly the limit
    const big = buf(new Uint8Array(NET_MAXMESSAGE).fill(7));
    assertEqual(MSGPORT_UNRELIABLE_BYTES, NET_MAXMESSAGE + 4);
    assertEqual(p.server.SendUnreliableMessage(s, big), 1);
    assertEqual(p.server.SendUnreliableMessage(s, buf([1])), 0, "full");
    assertEqual(p.server.QSendMessage(s, buf([2])), 1, "reliable still goes");
    await p.toClient();
    assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(net_message.cursize, NET_MAXMESSAGE);
    assertEqual(p.client.QGetMessage(c), 1);
    await p.toServer();
    assertEqual(p.server.SendUnreliableMessage(s, big), 1, "read, so room");
  } finally {
    p.close();
  }
});

Deno.test("msgport: many small unreliable messages wait at the message limit", async () => {
  const p = pair();
  try {
    const c = p.client.Connect("local");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    let sent = 0;
    for (let i = 0; i < 200; i++) {
      if (p.server.SendUnreliableMessage(s, buf([i])) === 1) sent++;
    }
    assertEqual(sent, MSGPORT_UNREAD_MESSAGES);
    await p.toClient();
    for (let i = 0; i < sent; i++) assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(received().join(), String(sent - 1));
    await p.toServer();
    assertEqual(p.server.spareBuffers, sent, "every buffer came back");
    assertEqual(p.server.SendUnreliableMessage(s, buf([9])), 1);
  } finally {
    p.close();
  }
});

Deno.test("msgport: closing ends the peer's reads after what was queued", async () => {
  const p = pair();
  try {
    const c = p.client.Connect("local");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    p.server.QSendMessage(s, buf([5]));
    p.server.Close(s);
    assertEqual(s.driverdata, null);
    assertEqual(p.server.QGetMessage(s), -1, "closed here");
    assertEqual(p.server.QSendMessage(s, buf([6])), -1);
    await p.toClient();
    assertEqual(p.client.QGetMessage(c), 1, "queued before the close");
    assertEqual(received().join(), "5");
    assertEqual(p.client.QGetMessage(c), 0, "then nothing, as loopback");
    assertEqual(p.client.QSendMessage(c, buf([7])), -1);
    assertEqual(p.client.SendUnreliableMessage(c, buf([7])), -1);
    assertEqual(p.client.CanSendMessage(c), false);
  } finally {
    p.close();
  }
});

Deno.test("msgport: a new connection ends the last and drops its messages", async () => {
  const p = pair();
  try {
    const c1 = p.client.Connect("local");
    await p.toServer();
    const s1 = p.server.CheckNewConnections();
    p.client.QSendMessage(c1, buf([1]));
    const c2 = p.client.Connect("local");
    assert(c2 !== c1, "a new socket");
    assertEqual(p.client.isConnection(c1), false);
    assertEqual(p.client.isConnection(c2), true);
    p.client.QSendMessage(c2, buf([2]));
    await p.toServer();
    assertEqual(p.server.QGetMessage(s1), 1, "the old one's queue");
    assertEqual(received().join(), "1");
    assertEqual(p.server.QGetMessage(s1), 0, "then nothing");
    assertEqual(p.server.QSendMessage(s1, buf([3])), -1, "the client went");
    const s2 = p.server.CheckNewConnections();
    assert(s2 !== null, "the new one");
    assertEqual(p.server.QGetMessage(s2), 1);
    assertEqual(received().join(), "2", "only its own");
    p.server.Close(s1); // as SV_DropClient would, after
    assertEqual(p.server.isConnection(s2), true, "closing the old is harmless");
  } finally {
    p.close();
  }
});

Deno.test("msgport: other messages on the port go to onControl, in order", async () => {
  const seen = [];
  const p = pair((data) => seen.push(data.cmd));
  try {
    p.client.postControl({ cmd: "map start" });
    p.client.Connect("local");
    p.client.postControl({ cmd: "after" });
    await p.toServer();
    const s = p.server.CheckNewConnections();
    assert(s !== null);
    assertEqual(seen.join(), "map start,after");
  } finally {
    p.close();
  }
});

Deno.test("msgport: read buffers go back to the sender for reuse", async () => {
  const p = pair();
  try {
    const c = p.client.Connect("local");
    await p.toServer();
    const s = p.server.CheckNewConnections();
    assertEqual(p.server.spareBuffers, 0);
    p.server.SendUnreliableMessage(s, buf([1]));
    p.server.SendUnreliableMessage(s, buf([2]));
    await p.toClient();
    assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(received().join(), "2");
    await p.toServer();
    assertEqual(p.server.spareBuffers, 2, "both came back");
    p.server.SendUnreliableMessage(s, buf([3]));
    assertEqual(p.server.spareBuffers, 1, "and one went out again");
    await p.toClient();
    assertEqual(p.client.QGetMessage(c), 2);
    assertEqual(received().join(), "3");
  } finally {
    p.close();
  }
});

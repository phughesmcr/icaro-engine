// MAX_MSGLEN and NET_MAXMESSAGE at QuakeSpasm's 64000 (id: 8000 and 8192),
// in a server-only realm (support/server_realm.ts) whose player joins over
// the loopback driver: the loopback queue takes a full reliable message
// behind a full queue of datagrams, and a serverinfo over 8000 bytes (an
// Arcane Dimensions map's precache lists) reaches the player, who signs on.
// A demo message of MAX_MSGLEN bytes is the client's: demo_test.ts.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import { serverRealm, step } from "../support/server_realm.ts";
import { loopbackPeer } from "../support/net_driver.ts";
import { sv } from "../../src/server/state.ts";
import { svSendServerinfo } from "../../src/server/signon.ts";
import { MAX_MSGLEN, MAX_SOUNDS } from "../../src/games/quake/constants.ts";
import { NET_MAXMESSAGE, netMessage } from "../../src/net/framing.ts";
import {
  LOOP_QUEUE_BYTES,
  loopGetMessage,
  loopSendMessage,
  loopSendUnreliableMessage,
} from "../../src/net/loopback.ts";
import { svc_print, svc_serverinfo } from "../../src/games/shared/protocol.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";

// The realm boots once per process, so the tests share this server and its
// player, and run in order
await serverRealm({ map: GD_BASE_MAPS.next });
const peer = await loopbackPeer();
peer.signon();
step(5);
peer.read();

function message(n, fill) {
  return { data: new Uint8Array(n).fill(fill), cursize: n };
}

Deno.test("loopback: a MAX_MSGLEN reliable message fits behind a full queue of datagrams", () => {
  assert(MAX_MSGLEN === 64000, "MAX_MSGLEN " + MAX_MSGLEN);
  assert(NET_MAXMESSAGE === 64000, "NET_MAXMESSAGE " + NET_MAXMESSAGE);
  const serverSock = peer.server;
  const clientSock = peer.end;
  assert(clientSock.receiveMessage.length >= LOOP_QUEUE_BYTES, "queue size");
  assert(clientSock.receiveMessageLength === 0, "queue starts empty");

  // Datagrams stop at NET_MAXMESSAGE, as in C
  let datagrams = 0;
  while (loopSendUnreliableMessage(serverSock, message(4096, 2)) === 1) {
    datagrams++;
  }
  assert(datagrams === 15, datagrams + " datagrams queued");

  // C would Sys_Error here (Loop_SendMessage: overflow)
  assert(
    loopSendMessage(serverSock, message(MAX_MSGLEN, 1)) === 1,
    "reliable send",
  );

  for (let i = 0; i < datagrams; i++) {
    assert(loopGetMessage(clientSock) === 2, "datagram " + i);
    assert(netMessage.cursize === 4096, "datagram size");
  }
  assert(loopGetMessage(clientSock) === 1, "then the reliable message");
  assert(netMessage.cursize === MAX_MSGLEN, "reliable size");
  assert(
    netMessage.data[0] === 1 && netMessage.data[MAX_MSGLEN - 1] === 1,
    "reliable payload",
  );
  assert(loopGetMessage(clientSock) === 0, "queue empty");
  assert(serverSock.canSend === true, "server can send again");
});

Deno.test("a serverinfo over 8000 bytes reaches a loopback player, who signs on", () => {
  let first = 1;
  while (sv.soundPrecache[first] !== null) first++;
  // Sound names as long as an Arcane Dimensions one; the files needn't exist
  let bytes = 0;
  let last = first;
  for (; bytes < 9000 && last < MAX_SOUNDS; last++) {
    const name = "maxmsglen/" + "x".repeat(40) + last + ".wav";
    sv.soundPrecache[last] = name;
    bytes += name.length + 1;
  }

  const client = peer.client;
  try {
    // As a changelevel does: the player drops its signon (the server's
    // "reconnect"), then gets the new serverinfo
    client.spawned = false;
    svSendServerinfo(client);
    assert(
      client.message.overflowed === false,
      "client.message overflowed (SZ_GetSpace)",
    );
    const size = client.message.cursize;
    assert(size > 9000, "serverinfo is " + size + " bytes");
    const serverinfo = client.message.data.slice(0, size);

    step(1);
    const reliable = peer.read().filter(([kind]) => kind === 1);
    assert(reliable.length === 1, reliable.length + " reliable messages");
    const [, got] = reliable[0];
    assert(got.length === size, "the player got " + got.length + " bytes");
    assert(
      got[0] === svc_print && got.indexOf(svc_serverinfo) > 0 &&
        got.every((b, i) => b === serverinfo[i]),
      "the serverinfo as sent",
    );

    peer.signon();
    assert(client.active === true && client.spawned === true, "client kept");
    step(10);
    peer.read();
    assert(client.active === true, "client still connected");
  } finally {
    for (let i = first; i < last; i++) sv.soundPrecache[i] = null;
  }
});

// MAX_MSGLEN and NET_MAXMESSAGE at QuakeSpasm's 64000 (id: 8000 and 8192),
// on the headless host over the loopback driver: the loopback queue takes a
// full reliable message behind a full queue of datagrams, a serverinfo over
// 8000 bytes (an Arcane Dimensions map's precache lists) signs the client on,
// and a demo message of MAX_MSGLEN bytes plays.

import { assert } from "./support/assert.js";
import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../src/app/headless_host.ts";
import { contentGame } from "../src/app/client_games.ts";
import { cls } from "../src/core/client/client.ts";
import { SIGNONS } from "../src/core/host/client_host.ts";
import { sv, svs } from "../src/core/server/server.ts";
import { svSendServerinfo } from "../src/core/server/sv_main.ts";
import { cbufAddText, cmdExecuteString } from "../src/core/console/cmd.ts";
import { srcCommand } from "../src/core/console/cmd_state.ts";
import { COM_AddPack } from "../src/core/pak/pak.ts";
import { conSetAgentHook } from "../src/core/console/console.ts";
import { MAX_MSGLEN, MAX_SOUNDS } from "../src/games/quake/quakedef.ts";
import {
  NET_MAXMESSAGE,
  net_message,
} from "../src/platform/net/net_framing.ts";
import {
  Loop_GetMessage,
  LOOP_QUEUE_BYTES,
  Loop_SendMessage,
  Loop_SendUnreliableMessage,
} from "../src/core/net/net_loop.ts";
import {
  svc_disconnect,
  svc_nop,
  svc_print,
} from "../src/games/shared/protocol.ts";
import { GD_BASE_MAPS } from "../gamedata/game_data.ts";
import { TD_WithBasePak } from "./support/test_data.js";

// Host_Init runs once per process, so the tests share this host and run in
// order
await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));
await headless_map(GD_BASE_MAPS.hub);

function message(n, fill) {
  return { data: new Uint8Array(n).fill(fill), cursize: n };
}

Deno.test("loopback: a MAX_MSGLEN reliable message fits behind a full queue of datagrams", () => {
  assert(MAX_MSGLEN === 64000, "MAX_MSGLEN " + MAX_MSGLEN);
  assert(NET_MAXMESSAGE === 64000, "NET_MAXMESSAGE " + NET_MAXMESSAGE);
  const serverSock = svs.clients[0].netconnection;
  const clientSock = cls.netcon;
  assert(clientSock.receiveMessage.length >= LOOP_QUEUE_BYTES, "queue size");
  assert(clientSock.receiveMessageLength === 0, "queue starts empty");

  // Datagrams stop at NET_MAXMESSAGE, as in C
  let datagrams = 0;
  while (Loop_SendUnreliableMessage(serverSock, message(4096, 2)) === 1) {
    datagrams++;
  }
  assert(datagrams === 15, datagrams + " datagrams queued");

  // C would Sys_Error here (Loop_SendMessage: overflow)
  assert(
    Loop_SendMessage(serverSock, message(MAX_MSGLEN, 1)) === 1,
    "reliable send",
  );

  for (let i = 0; i < datagrams; i++) {
    assert(Loop_GetMessage(clientSock) === 2, "datagram " + i);
    assert(net_message.cursize === 4096, "datagram size");
  }
  assert(Loop_GetMessage(clientSock) === 1, "then the reliable message");
  assert(net_message.cursize === MAX_MSGLEN, "reliable size");
  assert(
    net_message.data[0] === 1 && net_message.data[MAX_MSGLEN - 1] === 1,
    "reliable payload",
  );
  assert(Loop_GetMessage(clientSock) === 0, "queue empty");
  assert(serverSock.canSend === true, "server can send again");
});

Deno.test("a serverinfo over 8000 bytes signs a loopback client on", async () => {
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

  const client = svs.clients[0];
  try {
    // As a changelevel does: the client drops its signon (the server's
    // "reconnect"), then gets the new serverinfo
    cmdExecuteString("reconnect", srcCommand);
    svSendServerinfo(client);
    assert(
      client.message.overflowed === false,
      "client.message overflowed (SZ_GetSpace)",
    );
    assert(
      client.message.cursize > 9000,
      "serverinfo is " + client.message.cursize + " bytes",
    );

    await headless_wait_signon();
    assert(cls.signon === SIGNONS, "cls.signon " + cls.signon);
    assert(client.active === true && client.spawned === true, "client kept");
    for (let i = 0; i < 10; i++) headless_frame();
    assert(client.active === true, "client still connected");
  } finally {
    for (let i = first; i < last; i++) sv.soundPrecache[i] = null;
  }
});

// A demo file: the cd track line, then [length][angles][message] records
function demoFile(messages) {
  let size = 3;
  for (const m of messages) size += 16 + m.length;
  const data = new Uint8Array(size);
  data.set([0x2d, 0x31, 0x0a], 0); // "-1\n"
  const view = new DataView(data.buffer);
  let pos = 3;
  for (const m of messages) {
    view.setInt32(pos, m.length, true);
    data.set(m, pos + 16);
    pos += 16 + m.length;
  }
  return data;
}

Deno.test("a demo message of 64000 bytes (QuakeSpasm's MAX_MSGLEN) plays", async () => {
  const size = 64000;
  const marker = "maxmsglen demo marker\n";
  const big = new Uint8Array(size).fill(svc_nop);
  const tail = size - marker.length - 2;
  big[tail] = svc_print;
  for (let i = 0; i < marker.length; i++) {
    big[tail + 1 + i] = marker.charCodeAt(i);
  }
  big[size - 1] = 0;
  const demo = demoFile([big, new Uint8Array([svc_disconnect])]);
  COM_AddPack({
    filename: "maxmsglen.pak",
    files: [{ name: "maxmsglen.dem", filepos: 0, filelen: demo.length }],
    data: demo.buffer,
  });

  const lines = [];
  conSetAgentHook((text) => lines.push(text));
  try {
    cbufAddText("playdemo maxmsglen\n");
    for (let i = 0; i < 20 && lines.join("").includes(marker) === false; i++) {
      headless_frame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const text = lines.join("");
    assert(
      text.includes("Demo message > MAX_MSGLEN") === false,
      "demo refused: " + text,
    );
    assert(text.includes(marker), "demo message not parsed: " + text);
  } finally {
    conSetAgentHook(null);
  }
});

// A room's owner plays over a MessagePort into the room Worker and keeps the
// host's powers (net_messageport.js privileged -> qsocket_t.privileged ->
// client_t.privileged). Anyone who joins through the room's link arrives as an
// add-port-peer (or RTC) connection and stays a guest, whatever their message
// claims, even when they take the owner's old slot and pooled socket.

import { TD_Mount } from "./test_data.js";
import {
  MP_Connect,
  MP_QSendMessage,
  MP_SetHostPort,
} from "../src/platform/browser/net_messageport.js";
import { RoomWorker_CreateRuntime } from "../src/platform/browser/room_host_worker.js";
import { NET_FreeQSocket, NET_NewQSocket } from "../src/core/net_main.js";
import { Cvar_Set, Cvar_VariableValue } from "../src/core/cvar.js";
import { Host_ClientIsGuest } from "../src/games/quake/host_cmd.js";
import { clc_disconnect, clc_stringcmd } from "../src/games/quake/protocol.js";
import { sv, svs } from "../src/games/quake/server.js";
import { FL_GODMODE } from "../src/games/quake/sv_phys.js";

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

/** In-process MessageChannel stand-in (as room_host_worker_test.js's). */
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

const encoder = new TextEncoder();

/** Sends one reliable client message: a clc_stringcmd, or clc_disconnect. */
function sendFromClient(sock, text) {
  let data;
  if (text === null) {
    data = new Uint8Array([clc_disconnect]);
  } else {
    const bytes = encoder.encode(text);
    data = new Uint8Array(bytes.length + 2);
    data[0] = clc_stringcmd;
    data.set(bytes, 1);
  }
  assertEqual(
    MP_QSendMessage(sock, { data, cursize: data.length }),
    1,
    "client send " + JSON.stringify(text),
  );
}

/** Lets the fake ports deliver, then runs one Worker tick. */
async function tick(runtime) {
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEqual(runtime.runOneTick(), true, "tick ran");
}

async function quietly(fn) {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

Deno.test("room owner's MessagePort client is privileged; a link guest in the same slot isn't", async () => {
  await TD_Mount();
  const runtime = RoomWorker_CreateRuntime(() => {}, {
    setInterval: () => 1,
    clearInterval() {},
  });
  const owner = makeFakeMessageChannel();

  await quietly(async () => {
    try {
      await runtime.start(
        { map: "start", maxClients: 4, manualTick: true },
        owner.port2,
      );
      assertEqual(sv.active, true, "room map spawned");
      assertEqual(sv_guestcheatsValue(), 0, "guests barred at start");

      // The owner's tab connects over the port the room was started with
      MP_SetHostPort(owner.port1);
      const ownerSock = await MP_Connect("worker:local");
      assertEqual(ownerSock !== null, true, "owner connected");
      await tick(runtime);

      const slot = svs.clients[0];
      assertEqual(slot.active, true, "owner took slot 0");
      assertEqual(slot.netconnection.address, "mp:host", "owner address");
      assertEqual(slot.netconnection.privileged, true, "owner socket flag");
      assertEqual(slot.privileged, true, "owner client_t is privileged");
      assertEqual(Host_ClientIsGuest(slot), false, "owner isn't a guest");

      // A cheat behind id's deathmatch gate (rooms run deathmatch 1) and a
      // console command outside the client allowlist (sv_user.c's privileged
      // path) both work for the owner
      sendFromClient(ownerSock, "god 1");
      await tick(runtime);
      assertEqual(godmode(slot), true, "owner can use god in deathmatch");
      sendFromClient(ownerSock, "god 0");
      await tick(runtime);
      assertEqual(godmode(slot), false, "owner can turn it off");

      sendFromClient(ownerSock, "sv_guestcheats 1");
      await tick(runtime); // inserted into the Worker's command buffer
      await tick(runtime); // executed by the next tick's Cbuf_Execute
      assertEqual(sv_guestcheatsValue(), 1, "owner ran a console command");
      sendFromClient(ownerSock, "sv_guestcheats 0");
      await tick(runtime);
      await tick(runtime);
      assertEqual(sv_guestcheatsValue(), 0, "owner reset it");

      // The owner leaves; the slot and its socket go back to the pools
      sendFromClient(ownerSock, null);
      await tick(runtime);
      assertEqual(slot.active, false, "owner dropped");
      assertEqual(slot.privileged, false, "flag cleared on drop");

      // A guest from the room link, even one whose message claims privilege
      const guest = makeFakeMessageChannel();
      await runtime.handleMessage({
        type: "add-port-peer",
        address: "rtc:GUEST",
        port: guest.port2,
        privileged: true,
      });
      MP_SetHostPort(guest.port1);
      const guestSock = await MP_Connect("rtc:GUEST");
      assertEqual(guestSock !== null, true, "guest connected");
      await tick(runtime);

      assertEqual(svs.clients[0], slot, "guest reuses the owner's slot");
      assertEqual(slot.active, true, "guest took slot 0");
      assertEqual(slot.netconnection.address, "rtc:GUEST", "guest address");
      assertEqual(slot.netconnection.privileged, false, "guest socket flag");
      assertEqual(slot.privileged, false, "guest client_t isn't privileged");
      assertEqual(Host_ClientIsGuest(slot), true, "guest is a guest");

      sendFromClient(guestSock, "god 1");
      await tick(runtime);
      assertEqual(godmode(slot), false, "guest can't use god");

      sendFromClient(guestSock, "sv_guestcheats 1");
      await tick(runtime);
      await tick(runtime);
      assertEqual(sv_guestcheatsValue(), 0, "guest can't run console commands");

      // A pooled socket a privileged connection used comes back clean
      const pooled = NET_NewQSocket();
      assertEqual(pooled !== null, true, "pool has a socket");
      pooled.privileged = true;
      NET_FreeQSocket(pooled);
      const reused = NET_NewQSocket();
      assertEqual(reused, pooled, "free list hands the same socket back");
      assertEqual(reused.privileged, false, "NET_NewQSocket clears the flag");
      NET_FreeQSocket(reused);
    } finally {
      Cvar_Set("sv_guestcheats", "0");
      runtime.stop("test done");
    }
  });
});

function godmode(client) {
  return ((client.edict.v.flags | 0) & FL_GODMODE) !== 0;
}

function sv_guestcheatsValue() {
  return Cvar_VariableValue("sv_guestcheats");
}

// client_drop.ts: dropping a client.

import { assertEqual } from "../support/assert.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { Client, svs } from "../../src/server/state.ts";
import { netState } from "../../src/net/globals.ts";
import { svDropClient } from "../../src/server/client_drop.ts";
import {
  clc_disconnect,
  clc_nop,
} from "../../src/net/protocol/protocol_defs.ts";
import { MAX_NET_DRIVERS, netDrivers } from "../../src/net/socket.ts";
import { netMessage } from "../../src/net/framing.ts";
import { szClear, szWrite } from "../../src/net/sizebuf.ts";
import { svRunClients } from "../../src/server/player.ts";
import { captureOutput } from "../support/net_driver.ts";
import { fakeNetDriver } from "../support/fake_net_driver.ts";
import { openSocket, useSockets } from "../support/net_sockets.ts";
await import("../support/server_calls.ts");

Deno.test("SV_DropClient logs the removal with Sys_Printf, as WinQuake's host.c does", () => {
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldConnections = netState.netActiveConnections;
  const oldLog = console.log;
  const logged: string[] = [];
  const printed = [];

  try {
    const client = new Client();
    client.active = true;
    client.name = "100%s";
    svs.clients = [client];
    svs.maxclients = 1;
    netState.netActiveConnections = 1;
    conSetPrintFunctions((fmt) => printed.push(String(fmt)), () => {});
    console.log = (line) => logged.push(line);

    svDropClient(client, true);
  } finally {
    console.log = oldLog;
    conSetPrintFunctions(null, null);
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    netState.netActiveConnections = oldConnections;
  }

  assertEqual(logged.join("|"), "Client 100%s removed", "system log");
  assertEqual(printed.length, 0, "nothing in the game console");
});

Deno.test("SV_DropClient keeps the leaver's colours, for the corpses it leaves", () => {
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldConnections = netState.netActiveConnections;
  const oldLog = console.log;
  try {
    const leaver = new Client();
    leaver.active = true;
    leaver.name = "leaver";
    leaver.colors = 0x4c;
    const stayer = new Client();
    stayer.active = true;
    stayer.name = "stayer";
    stayer.message.data = stayer.msgbuf;
    stayer.message.maxsize = stayer.msgbuf.length;
    svs.clients = [leaver, stayer];
    svs.maxclients = 2;
    netState.netActiveConnections = 2;
    console.log = () => {};

    svDropClient(leaver, true);

    assertEqual(leaver.colors, 0x4c, "the server's colours");
    // svc_updatename + slot + "", svc_updatefrags + slot + short: no
    // svc_updatecolors, which would turn the corpses grey
    assertEqual(
      Array.from(stayer.message.data.subarray(0, stayer.message.cursize))
        .join(),
      [13, 0, 0, 14, 0, 0, 0].join(),
      "what the others are told",
    );
  } finally {
    console.log = oldLog;
    svs.clients = oldClients;
    svs.maxclients = oldMaxclients;
    netState.netActiveConnections = oldConnections;
  }
});

Deno.test("a client dropped while joining gets one log line, with the reason", async () => {
  const driver = MAX_NET_DRIVERS - 1;
  const saved = {
    driver: netDrivers[driver],
    clients: svs.clients,
    maxclients: svs.maxclients,
    connections: netState.netActiveConnections,
    data: netMessage.data,
    maxsize: netMessage.maxsize,
    quiet: Reflect.get(globalThis, "__ICARO_QUIET_LOGS"),
  };
  const restoreSockets = useSockets(8);
  netMessage.data = new Uint8Array(256);
  netMessage.maxsize = 256;
  Reflect.set(globalThis, "__ICARO_QUIET_LOGS", true);

  // The log of one server read of a client that sends message (null: its
  // connection is lost), then of drop, for a client the read didn't drop
  const log = async (
    message: Uint8Array | null,
    { name = "unconnected", spawned = false, lostReason = "", drop }: {
      name?: string;
      spawned?: boolean;
      lostReason?: string;
      drop?: (client: Client) => void;
    } = {},
  ) => {
    const queue = message === null ? [] : [message];
    netDrivers[driver] = fakeNetDriver({
      qGetMessage() {
        const bytes = queue.shift();
        if (bytes === undefined) return message === null ? -1 : 0;
        szClear(netMessage);
        szWrite(netMessage, bytes, bytes.length);
        return 1;
      },
      canSendMessage: () => false,
      close: () => {},
    });
    const client = new Client();
    client.active = true;
    client.spawned = spawned;
    client.name = name;
    client.netconnection = openSocket({
      driver,
      address: "10.4.0.1:5",
      lastMessageTime: Infinity,
      lostReason,
    });
    svs.clients = [client];
    svs.maxclients = 1;
    const { output } = await captureOutput(() => {
      svRunClients();
      if (client.active && drop !== undefined) drop(client);
    });
    assertEqual(client.active, false, "dropped");
    return output;
  };
  const PREFIX = "Join dropped: 10.4.0.1:5: ";

  try {
    assertEqual(
      await log(Uint8Array.of(clc_disconnect)),
      PREFIX + "the client disconnected",
      "clc_disconnect",
    );
    assertEqual(
      await log(Uint8Array.of(99)),
      PREFIX + "unknown command in a message",
      "unknown command",
    );
    assertEqual(
      await log(null, { lostReason: "malformed message" }),
      PREFIX + "malformed message",
      "the transport's reason",
    );
    assertEqual(await log(null), PREFIX + "connection lost", "no reason");

    // A name is the client's own: 0x9b starts a terminal escape sequence
    assertEqual(
      await log(Uint8Array.of(clc_nop), {
        name: "ab\x9b2J",
        drop: (client) => svDropClient(client, true, "kicked"),
      }),
      PREFIX + 'kicked (player "ab?2J")',
      "a reason given, and a name",
    );

    // In the game: as before
    assertEqual(
      await log(null, { spawned: true }),
      "SV_ReadClientMessage: NET_GetMessage failed\nClient unconnected removed",
      "in the game",
    );
  } finally {
    restoreSockets();
    netDrivers[driver] = saved.driver;
    svs.clients = saved.clients;
    svs.maxclients = saved.maxclients;
    netState.netActiveConnections = saved.connections;
    netMessage.data = saved.data;
    netMessage.maxsize = saved.maxsize;
    Reflect.set(globalThis, "__ICARO_QUIET_LOGS", saved.quiet);
  }
});

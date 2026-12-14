// client_drop.ts: dropping a client.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { Client, svs } from "../../src/server/state.ts";
import { netState } from "../../src/net/globals.ts";
import { svDropClient } from "../../src/server/client_drop.ts";
import { hostState } from "../../src/host/host_state.ts";
await import("../support/server_calls.ts");

Deno.test("SV_DropClient logs the removal with Sys_Printf, as WinQuake's host.c does", () => {
  const oldHostClient = hostState.hostClient;
  const oldClients = svs.clients;
  const oldMaxclients = svs.maxclients;
  const oldConnections = netState.netActiveConnections;
  const oldLog = console.log;
  const logged = [];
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
    hostState.hostClient = oldHostClient;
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

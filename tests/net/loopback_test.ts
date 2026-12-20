// src/net/loopback.ts: loopConnect when a socket can't be made.

import { assertEquals } from "@std/assert";
import { netState } from "../../src/net/globals.ts";
import {
  loopCheckNewConnections,
  loopClose,
  loopConnect,
} from "../../src/net/loopback.ts";
import { useSockets } from "../support/net_sockets.ts";

Deno.test("loopConnect with no socket left for the server end leaves nothing pending or open", () => {
  const restoreSockets = useSockets(1);
  try {
    assertEquals(loopConnect("local"), null, "the server end is refused");
    assertEquals(netState.netActiveSockets.size, 0, "the client end is freed");
    assertEquals(loopCheckNewConnections(), null, "nothing pending");
  } finally {
    restoreSockets();
  }
});

Deno.test("loopConnect with no socket at all leaves nothing pending", () => {
  const restoreSockets = useSockets(0);
  try {
    assertEquals(loopConnect("local"), null);
    assertEquals(loopCheckNewConnections(), null);
  } finally {
    restoreSockets();
  }
});

Deno.test("loopConnect after a refusal connects once there is room", () => {
  const restoreSockets = useSockets(1);
  try {
    assertEquals(loopConnect("local"), null);
    netState.netNumSockets = 2;
    const client = loopConnect("local");
    const server = loopCheckNewConnections();
    assertEquals(client !== null && server !== null, true, "both ends");
    assertEquals(client!.driverdata, server, "paired");
    assertEquals(netState.netActiveSockets.size, 2);
    loopClose(client!);
    loopClose(server!);
  } finally {
    restoreSockets();
  }
});

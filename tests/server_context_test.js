// server_context (src/core/server_context.ts) carries the calls that go up
// the server's import graph. Its owners fill it when they load; a slot left
// at its default raises "not registered" the first time the server needs it
// (a client dropping, a map change).

import { server_context } from "../src/core/server_context.ts";
import {
  Host_ClearMemory,
  Host_Error,
  Host_Shutdown,
  Host_ShutdownServer,
} from "../src/games/quake/host.js";
import { SV_DropClient } from "../src/games/quake/sv_main.js";
import { sv, svs } from "../src/games/quake/server.js";
import { SV_RunClients } from "../src/games/quake/sv_user.js";
import { SV_TestState } from "./sv_test_state.js";

Deno.test("server_context: every slot is its owner's", () => {
  const expected = {
    sv,
    svs,
    Host_Error,
    Host_ClearMemory,
    Host_Shutdown,
    Host_ShutdownServer,
    SV_DropClient,
  };
  for (const [name, value] of Object.entries(expected)) {
    if (server_context[name] !== value) {
      throw new Error(`server_context.${name} is not its owner's`);
    }
  }
});

Deno.test("SV_RunClients drops a client whose connection fails through server_context", () => {
  // NET_GetMessage returns -1 on a disconnected socket
  const client = {
    active: true,
    netconnection: { disconnected: true },
    edict: {},
  };
  const dropped = [];
  const restore = SV_TestState({
    svs: { maxclients: 1, clients: [client] },
  });
  const oldDrop = server_context.SV_DropClient;
  server_context.SV_DropClient = (crash) => dropped.push(crash);
  try {
    SV_RunClients();
  } finally {
    server_context.SV_DropClient = oldDrop;
    restore();
  }
  if (dropped.length !== 1 || dropped[0] !== false) {
    throw new Error(`expected one SV_DropClient(false), got ${dropped}`);
  }
});

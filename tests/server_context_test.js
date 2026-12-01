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

// wire/server.ts: the server's calls up the import graph.
// @ts-nocheck: converted from JavaScript, not typed yet

import { sv, svs } from "../../src/server/state.ts";
import { svMainDeps } from "../../src/server/server_init.ts";
import { svDropClient } from "../../src/server/client_drop.ts";
import {
  localServerCommand,
  localServerDeps,
} from "../../src/host/local_server.ts";
import { bspExternalDeps } from "../../src/sim/model/bsp_external.ts";
import { hostClearMemory, hostShutdown } from "../../src/host/startup.ts";
import { hostError, hostShutdownServer } from "../../src/host/abort.ts";
import { progsDeps } from "../../src/vm/progs.ts";
import { playerDeps } from "../../src/server/player.ts";
import { edictDeps } from "../../src/vm/edict.ts";
import { localClient } from "../../src/host/local_player.ts";
import { hostCmdDeps } from "../../src/host/commands/deps.ts";
await import("../support/server_calls.ts");
// read now: the tests below write it through serverState
const wiredBspExternalServer = bspExternalDeps.server;

// The calls that go up the server's import graph sit in records the wiring
// fills (src/wire/server.ts); a call left at its default raises "not
// registered" the first time the server needs it (a client dropping, a map
// change). sv and svs sit in their readers' records.
Deno.test("the wiring gives every call up and sv and svs their owner's", () => {
  sv.name = "wired";
  const slots: [string, unknown, unknown][] = [
    ["progsDeps.sv", progsDeps.sv, sv],
    ["progsDeps.svs", progsDeps.svs, svs],
    ["localServerDeps.sv", localServerDeps.sv, sv],
    ["bspExternalDeps.server", wiredBspExternalServer!.name, sv.name],
    ["localServerDeps.svs", localServerDeps.svs, svs],
    ["progsDeps.hostError", progsDeps.hostError, hostError],
    ["svMainDeps.hostClearMemory", svMainDeps.hostClearMemory, hostClearMemory],
    ["hostCmdDeps.hostShutdown", hostCmdDeps.hostShutdown, hostShutdown],
    [
      "hostCmdDeps.hostShutdownServer",
      hostCmdDeps.hostShutdownServer,
      hostShutdownServer,
    ],
    ["playerDeps.svDropClient", playerDeps.svDropClient, svDropClient],
    ["playerDeps.localClient", playerDeps.localClient, localClient],
    [
      "edictDeps.localServerCommand",
      edictDeps.localServerCommand,
      localServerCommand,
    ],
  ];
  for (const [name, value, owner] of slots) {
    if (value !== owner) throw new Error(`${name} is not its owner's`);
  }
});

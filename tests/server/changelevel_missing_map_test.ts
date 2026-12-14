// changelevel to a map that isn't there raises hostError before anything
// else, as QuakeSpasm and Ironwail's Host_Changelevel_f do (host/commands/level.ts).
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
} from "../../apps/headless/host.ts";
import { contentGame } from "../../src/games/client_registry.ts";
import { cls } from "../../src/client/session.ts";
import { ca_disconnected } from "../../src/host/client_port.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { cbufAddText } from "../../src/console/cmd.ts";
import { sv } from "../../src/server/state.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../support/test_data.ts";
import { sprintf } from "../../src/console/sprintf.ts";

Deno.test("changelevel: a missing map ends the game with Host_Error", async () => {
  await TD_WithBasePak((pak) =>
    headlessInit(contentGame, { pak, menuPorts: null })
  );
  await headlessMap(GD_BASE_MAPS.hub);

  let output = "";
  conSetPrintFunctions(
    (fmt, ...args) => output += sprintf(fmt, ...args),
    () => {},
  );
  try {
    cbufAddText("changelevel nosuchmap\n");
    // The browser build looks for the file first, so the error takes frames
    for (let i = 0; i < 500 && sv.active; i++) {
      headlessFrame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (let i = 0; i < 10; i++) headlessFrame();
  } finally {
    conSetPrintFunctions(null, null);
  }

  assert(sv.active === false, "server still running");
  assert(cls.state === ca_disconnected, "client still connected");
  assert(
    output.includes("Host_Error: cannot find map maps/nosuchmap.bsp"),
    "output: " + output,
  );
  assert(output.split("Fetching ").length === 2, "fetched once: " + output);

  // A new game starts normally afterwards
  await headlessMap(GD_BASE_MAPS.hub);
  assert(sv.active === true, "no new game");
});

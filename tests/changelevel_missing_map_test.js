// changelevel to a map that isn't there raises Host_Error before anything
// else, as QuakeSpasm and Ironwail's Host_Changelevel_f do (host_cmd.ts).

import { assert } from "./support/assert.js";
import {
  headless_frame,
  headless_init,
  headless_map,
} from "../src/app/headless_host.ts";
import { contentGame } from "../src/app/client_games.ts";
import { cls } from "../src/core/client/client.ts";
import { ca_disconnected } from "../src/core/host/client_host.ts";
import { conSetPrintFunctions } from "../src/core/common/common.ts";
import { cbufAddText } from "../src/core/console/cmd.ts";
import { sv } from "../src/core/server/server.ts";
import { GD_BASE_MAPS } from "../gamedata/game_data.ts";
import { TD_WithBasePak } from "./support/test_data.js";
import { sprintf } from "../src/core/console/sprintf.ts";

Deno.test("changelevel: a missing map ends the game with Host_Error", async () => {
  await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));
  await headless_map(GD_BASE_MAPS.hub);

  let output = "";
  conSetPrintFunctions(
    (fmt, ...args) => output += sprintf(fmt, ...args),
    () => {},
  );
  try {
    cbufAddText("changelevel nosuchmap\n");
    // The browser build looks for the file first, so the error takes frames
    for (let i = 0; i < 500 && sv.active; i++) {
      headless_frame();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (let i = 0; i < 10; i++) headless_frame();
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
  await headless_map(GD_BASE_MAPS.hub);
  assert(sv.active === true, "no new game");
});

// server/commands/level.ts: the server's half of the level change, in a
// server-only realm (support/server_realm.ts). changelevel to a map that
// isn't there raises hostError before anything else, as QuakeSpasm and
// Ironwail's Host_Changelevel_f do. The page's half (map, the loading
// plaque) is tests/host/commands/level_test.ts.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../../support/assert.ts";
import { frame, serverRealm, spawnMap } from "../../support/server_realm.ts";
import { cbufAddText, cmdAddCommand } from "../../../src/console/cmd.ts";
import { conSetPrintFunctions } from "../../../src/console/print.ts";
import { sprintf } from "../../../src/console/sprintf.ts";
import { sv } from "../../../src/server/state.ts";
import { svChangelevelF } from "../../../src/server/commands/level.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";

await serverRealm({ map: GD_BASE_MAPS.hub });
// the server's registrar leaves changelevel to the page's: here it is the
// server's half alone, as the page's calls it
cmdAddCommand("changelevel", () => svChangelevelF(false, () => false));

Deno.test("changelevel: a missing map ends the game with Host_Error", async () => {
  let output = "";
  conSetPrintFunctions(
    (fmt, ...args) => output += sprintf(fmt, ...args),
    () => {},
  );
  const ended = [];
  try {
    cbufAddText("changelevel nosuchmap\n");
    // The browser build looks for the file first, so the error takes frames
    for (let i = 0; i < 500 && sv.active; i++) {
      if (frame() === false) ended.push(i);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (let i = 0; i < 10; i++) frame();
  } finally {
    conSetPrintFunctions(null, null);
  }

  assert(sv.active === false, "server still running");
  assert(ended.length === 1, "the frames that ended the game: " + ended);
  assert(
    output.includes("Host_Error: cannot find map maps/nosuchmap.bsp"),
    "output: " + output,
  );
  assert(output.split("Fetching ").length === 2, "fetched once: " + output);

  // A new game starts normally afterwards
  spawnMap(GD_BASE_MAPS.hub);
  assert(sv.active === true, "no new game");
});

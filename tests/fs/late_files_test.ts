// late_files.ts: what uses a file fetched during play runs in a frame, which
// catches its errors. Here a model of the server's (svLoadModel).

import { assertEquals } from "@std/assert";
import { frame, serverRealm } from "../support/server_realm.ts";
import { addStoredPak } from "../support/stored_pak.ts";
import { sv } from "../../src/server/state.ts";
import { svLoadModel } from "../../src/server/precache.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";

await serverRealm({ map: GD_BASE_MAPS.hub });

Deno.test("a damaged model fetched during play ends the game in a frame, as one read at once does", async () => {
  const name = "maps/__late_damaged.bsp";
  // over the 32k that keeps small models held
  await addStoredPak([[name, new Uint8Array(40000).fill(9)]]);
  const index = sv.modelPrecache.push(name) - 1;
  svLoadModel(index, name, false);
  // an unhandled rejection here would fail the test
  await new Promise((resolve) => setTimeout(resolve, 5));
  assertEquals(sv.active, true, "nothing happens between frames");
  assertEquals(frame(), false, "the frame that caught Host_Error");
  assertEquals(sv.active, false);
  assertEquals(frame(), true, "and no frame after it");
});

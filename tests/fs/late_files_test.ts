// late_files.ts: what uses a file fetched during play runs in a frame, which
// catches its errors. Here a model of the server's (svLoadModel).

import { assertEquals } from "@std/assert";
import { cbufAddText, cmdAddCommand } from "../../src/console/cmd.ts";
import { comFindFile } from "../../src/fs/game_files.ts";
import { frame, serverRealm, spawnMap } from "../support/server_realm.ts";
import { addStoredPak } from "../support/stored_pak.ts";
import { sv, svs } from "../../src/server/state.ts";
import {
  svClearBoundsPending,
  svLoadModel,
} from "../../src/server/precache.ts";
import { GD_BASE_MAPS } from "../../src/platform/deno/game_data.ts";

await serverRealm({ map: GD_BASE_MAPS.hub });

/** A stored pak of one file, over the 32k that keeps small models held */
const damaged = (name: string) =>
  addStoredPak([[name, new Uint8Array(40000).fill(9)]]);
const arrive = () => new Promise((resolve) => setTimeout(resolve, 5));

Deno.test("a model precached while its map loads is there once the map has started, and not in the next map", async () => {
  const name = "progs/__stored_player.mdl";
  const player = comFindFile("progs/player.mdl")!.data.slice();
  await addStoredPak([[name, player]]);
  const late = () => {
    const index = sv.modelPrecache.push(name) - 1;
    svLoadModel(index, name, false);
    return index;
  };
  const first = late();
  svs.spawncount++; // the end of svSpawnServer
  await arrive();
  frame();
  assertEquals(sv.models[first]?.name, name);

  await addStoredPak([["progs/__stored_other.mdl", player]]);
  const other = sv.modelPrecache.push("progs/__stored_other.mdl") - 1;
  svLoadModel(other, "progs/__stored_other.mdl", false);
  svClearBoundsPending(); // the start of svSpawnServer
  await arrive();
  frame();
  assertEquals(sv.models[other], null);
});

Deno.test("a damaged model that arrives with a map command doesn't delay the map", async () => {
  const name = "maps/__late_with_map.bsp";
  await damaged(name);
  svLoadModel(sv.modelPrecache.push(name) - 1, name, false);
  await arrive();
  cmdAddCommand("late_map", () => spawnMap(GD_BASE_MAPS.next));
  cbufAddText("late_map\n");
  assertEquals(frame(), true);
  assertEquals([sv.active, sv.name], [true, GD_BASE_MAPS.next]);
});

Deno.test("a damaged model fetched during play ends the game in a frame, as one read at once does", async () => {
  const name = "maps/__late_damaged.bsp";
  await damaged(name);
  const index = sv.modelPrecache.push(name) - 1;
  svLoadModel(index, name, false);
  // an unhandled rejection here would fail the test
  await arrive();
  assertEquals(sv.active, true, "nothing happens between frames");
  assertEquals(frame(), false, "the frame that caught Host_Error");
  assertEquals(sv.active, false);
  assertEquals(frame(), true, "and no frame after it");
});

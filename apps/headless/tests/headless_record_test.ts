// record, stop and playdemo in apps/headless/host.ts: clStopF (demo.ts)
// hands the demo to the browser as a download, which the host's fake elements
// accept, and keeps it in memory for playdemo (udKeepDemo). record while
// connected heads the demo with the signon.

import {
  assert,
  assertEqual,
  assertExists,
} from "../../../tests/support/assert.ts";
import {
  headlessFrame,
  headlessInit,
  headlessMap,
  headlessServerWorker,
  headlessWaitSignon,
} from "../host.ts";
import { contentGame } from "../../../src/games/client_registry.ts";
import { cl, clEntities, cls } from "../../../src/client/session.ts";
import { cbufAddText, cbufExecute } from "../../../src/console/cmd.ts";
import { GD_BASE_MAPS } from "../../../src/platform/deno/game_data.ts";
import { TD_WithBasePak } from "../../../tests/support/test_data.ts";
import { localServer } from "../../../src/host/local_server.ts";
import {
  frames,
  framesUntilSpawn,
} from "../../../tests/support/worker_frames.ts";

Deno.test("headless: playdemo plays a demo record and stop made", async () => {
  await TD_WithBasePak((pak) =>
    headlessInit(contentGame, { pak, serverWorker: true, menuPorts: null })
  );
  const serverWorker = headlessServerWorker();
  assertExists(serverWorker, "the server runs in its Worker");
  globalThis.addEventListener("unload", () => serverWorker.stop());
  await headlessMap(GD_BASE_MAPS.hub);

  const spawnCount = localServer().spawnCount;
  cbufAddText("record headless_stop " + GD_BASE_MAPS.hub + "\n");
  await framesUntilSpawn(spawnCount);
  await headlessWaitSignon();
  await frames(36);
  assert(cls.demorecording === true, "not recording");

  cbufAddText("stop\n");
  headlessFrame();
  assert(cls.demorecording === false, "still recording");
  assert(cls.demofile === null, "demo file still open");

  // the host has no storage, so the demo is only in memory
  cbufAddText("disconnect\n");
  headlessFrame();
  cbufAddText("playdemo headless_stop\n");
  headlessFrame();
  assert(cls.demoplayback === true, "the demo was not found");
  await headlessWaitSignon();
  assert(
    cl.worldmodel?.name === "maps/" + GD_BASE_MAPS.hub + ".bsp",
    "the demo did not load its map",
  );
});

// continues the game the test above started the host with
Deno.test("headless: record while connected makes a demo that plays", async () => {
  cbufAddText("disconnect\n");
  headlessFrame();
  await headlessMap(GD_BASE_MAPS.hub);
  await frames(36);
  // the head must survive the server's "reconnect"
  const spawnCount = localServer().spawnCount;
  cbufAddText("changelevel " + GD_BASE_MAPS.hub + "\n");
  await framesUntilSpawn(spawnCount);
  await headlessWaitSignon();
  await frames(36);
  const viewentity = cl.viewentity;
  const models = cl.modelPrecache.length;
  const liveEntities = clEntities.slice(cl.maxclients + 1, cl.numEntities)
    .filter((e) => e.model !== null).length;
  assert(liveEntities > 0, "no entities yet");

  // stats past 31 are sent only when they change
  cl.stats[40] = cl.statsf[40] = 7;
  cl.statsf[41] = 1.5;
  cl.statss[42] = 'a "quoted" name';
  const name = cl.scores[0].name;

  cbufAddText("record headless_midgame\n");
  cbufExecute();
  assert(cls.demorecording === true, "not recording");
  // the next snapshot is the first with entities
  await frames(24);

  cbufAddText("stop\n");
  headlessFrame();
  cbufAddText("disconnect\n");
  headlessFrame();
  cbufAddText("playdemo headless_midgame\n");
  headlessFrame();
  assert(cls.demoplayback === true, "the demo was not found");
  await headlessWaitSignon();
  await frames(12);
  assertEqual(cl.worldmodel?.name, "maps/" + GD_BASE_MAPS.hub + ".bsp");
  assertEqual(cl.viewentity, viewentity);
  assertEqual(cl.modelPrecache.length, models);
  const playedEntities = clEntities.slice(cl.maxclients + 1, cl.numEntities)
    .filter((e) => e.model !== null).length;
  assert(playedEntities > 0, "the entities were not decoded");
  assertEqual(cl.stats[40], 7);
  assertEqual(cl.statsf[41], 1.5);
  assertEqual(cl.statss[42], "a 'quoted' name");
  assertEqual(cl.scores[0].name, name);
});

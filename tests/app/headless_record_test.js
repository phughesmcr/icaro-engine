// record, stop and playdemo in src/app/headless_host.ts: CL_Stop_f (cl_demo.ts)
// hands the demo to the browser as a download, which the host's fake elements
// accept, and keeps it in memory for playdemo (UD_KeepDemo). record while
// connected heads the demo with the signon.

import { assert, assertEqual } from "../support/assert.js";
import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../../src/app/headless_host.ts";
import { contentGame } from "../../src/app/client_games.ts";
import { cl, cls } from "../../src/core/client/client.ts";
import { Cbuf_AddText, Cbuf_Execute } from "../../src/core/console/cmd.ts";
import { GD_BASE_MAPS } from "../../gamedata/game_data.ts";
import { TD_WithBasePak } from "../support/test_data.js";

Deno.test("headless: playdemo plays a demo record and stop made", async () => {
  await TD_WithBasePak((pak) => headless_init(contentGame, { pak }));
  await headless_map(GD_BASE_MAPS.hub);

  Cbuf_AddText("record headless_stop " + GD_BASE_MAPS.hub + "\n");
  headless_frame();
  await headless_wait_signon();
  for (let i = 0; i < 36; i++) headless_frame();
  assert(cls.demorecording === true, "not recording");

  Cbuf_AddText("stop\n");
  headless_frame();
  assert(cls.demorecording === false, "still recording");
  assert(cls.demofile === null, "demo file still open");

  // the host has no storage, so the demo is only in memory
  Cbuf_AddText("disconnect\n");
  headless_frame();
  Cbuf_AddText("playdemo headless_stop\n");
  headless_frame();
  assert(cls.demoplayback === true, "the demo was not found");
  await headless_wait_signon();
  assert(
    cl.worldmodel.name === "maps/" + GD_BASE_MAPS.hub + ".bsp",
    "the demo did not load its map",
  );
});

// continues the game the test above started the host with
Deno.test("headless: record while connected makes a demo that plays", async () => {
  Cbuf_AddText("disconnect\n");
  headless_frame();
  await headless_map(GD_BASE_MAPS.hub);
  for (let i = 0; i < 36; i++) headless_frame();
  // the head must survive the server's "reconnect"
  Cbuf_AddText("changelevel " + GD_BASE_MAPS.hub + "\n");
  for (let i = 0; i < 4; i++) headless_frame();
  await headless_wait_signon();
  for (let i = 0; i < 36; i++) headless_frame();
  const viewentity = cl.viewentity;
  const models = cl.model_precache.length;
  assert(cl.validsequence !== 0, "no packet entities yet");

  // stats past 31 are sent only when they change
  cl.stats[40] = cl.statsf[40] = 7;
  cl.statsf[41] = 1.5;
  cl.statss[42] = 'a "quoted" name';
  const name = cl.scores[0].name;

  Cbuf_AddText("record headless_midgame\n");
  Cbuf_Execute();
  assert(cls.demorecording === true, "not recording");
  assert(cls.demowaiting === true, "not waiting for a full update");
  for (let i = 0; i < 36; i++) headless_frame();
  assert(cls.demowaiting === false, "no full update arrived");

  Cbuf_AddText("stop\n");
  headless_frame();
  Cbuf_AddText("disconnect\n");
  headless_frame();
  Cbuf_AddText("playdemo headless_midgame\n");
  headless_frame();
  assert(cls.demoplayback === true, "the demo was not found");
  await headless_wait_signon();
  for (let i = 0; i < 12; i++) headless_frame();
  assertEqual(cl.worldmodel.name, "maps/" + GD_BASE_MAPS.hub + ".bsp");
  assertEqual(cl.viewentity, viewentity);
  assertEqual(cl.model_precache.length, models);
  assert(cl.validsequence !== 0, "the entities were not decoded");
  assertEqual(cl.stats[40], 7);
  assertEqual(cl.statsf[41], 1.5);
  assertEqual(cl.statss[42], "a 'quoted' name");
  assertEqual(cl.scores[0].name, name);
});

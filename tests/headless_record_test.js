// record, stop and playdemo in server/headless_host.js: CL_Stop_f (cl_demo.ts)
// hands the demo to the browser as a download, which the host's fake elements
// accept, and keeps it in memory for playdemo (UD_KeepDemo).

import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../server/headless_host.js";
import { cl, cls } from "../src/core/client/client.ts";
import { Cbuf_AddText } from "../src/core/cmd.ts";
import { GD_MAPS } from "../server/game_data.js";

function assert(cond, message) {
  if (cond !== true) {
    throw new Error(message);
  }
}

Deno.test("headless: playdemo plays a demo record and stop made", async () => {
  await headless_init();
  await headless_map(GD_MAPS.level);

  Cbuf_AddText("record headless_stop " + GD_MAPS.level + "\n");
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
    cl.worldmodel.name === "maps/" + GD_MAPS.level + ".bsp",
    "the demo did not load its map",
  );
});

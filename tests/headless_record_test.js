// record and stop in server/headless_host.js: CL_Stop_f (cl_demo.js) hands the
// demo to the browser as a download, which the host's fake elements accept.

import {
  headless_frame,
  headless_init,
  headless_map,
  headless_wait_signon,
} from "../server/headless_host.js";
import { cls } from "../src/client.js";
import { Cbuf_AddText } from "../src/cmd.js";
import { GD_MAPS } from "../server/game_data.js";

function assert(cond, message) {
  if (cond !== true) {
    throw new Error(message);
  }
}

Deno.test("headless: stop ends a recorded demo", async () => {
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
});

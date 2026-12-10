// SW_IsServerKey (src/app/server_worker_protocol.ts): the settings a server
// in a Worker writes that the page keeps.

import { assertEqual } from "../support/assert.js";
import { SW_IsServerKey } from "../../src/app/server_worker_protocol.ts";

Deno.test("save slots and QuakeC's data files are the server's to write", () => {
  assertEqual(SW_IsServerKey("quake_save_s0"), true, "a save");
  assertEqual(SW_IsServerKey("icaro_file_data/scores.txt"), true, "a file");
  assertEqual(
    SW_IsServerKey("icaro_file_quoth/data/scores.txt"),
    true,
    "a game directory's file",
  );
  assertEqual(SW_IsServerKey("icaro_file_config.cfg"), false, "the config");
  assertEqual(SW_IsServerKey("quake_autosave_meta"), false, "the page's");
});

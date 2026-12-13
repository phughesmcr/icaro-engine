// swIsServerKey (src/host/server_worker_protocol.ts): the settings a server
// in a Worker writes that the page keeps.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { swIsServerKey } from "../../src/host/server_worker_protocol.ts";

Deno.test("save slots and QuakeC's data files are the server's to write", () => {
  assertEqual(swIsServerKey("quake_save_s0"), true, "a save");
  assertEqual(swIsServerKey("icaro_file_data/scores.txt"), true, "a file");
  assertEqual(
    swIsServerKey("icaro_file_quoth/data/scores.txt"),
    true,
    "a game directory's file",
  );
  assertEqual(swIsServerKey("icaro_file_config.cfg"), false, "the config");
  assertEqual(swIsServerKey("quake_autosave_meta"), false, "the page's");
});

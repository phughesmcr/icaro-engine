// src/platform/deno/console_log.ts: the qconsole.log behind -condebug on the dedicated
// server.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import {
  CONSOLE_LOG_FILE,
  consoleLogOpen,
} from "../../../src/platform/deno/console_log.ts";

Deno.test("consoleLogOpen empties an old qconsole.log and appends in order", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(dir + "/" + CONSOLE_LOG_FILE, "old run\n");
    const sink = consoleLogOpen(dir);
    sink("one\n");
    sink("two\n");
    assertEqual(
      await Deno.readTextFile(dir + "/" + CONSOLE_LOG_FILE),
      "one\ntwo\n",
      "log text",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("consoleLogOpen gives null when the directory is missing", () => {
  assertEqual(
    consoleLogOpen("/nonexistent-icaro-dir/id1"),
    null,
    "no log file",
  );
});

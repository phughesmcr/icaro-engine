// server/sys_server.ts's Sys_Printf, and the quiet-log filter in
// src/platform/sys.ts.

import { assert, assertEqual, assertJson } from "./support/assert.js";
import { Sys_Printf as Sys_Printf_Server } from "../server/sys_server.ts";
import { Sys_Printf as Sys_Printf_Engine } from "../src/platform/sys.ts";

function captureConsoleLog(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    fn();
  } finally {
    console.log = original;
  }
  return lines;
}

Deno.test("server Sys_Printf does not expand $& in arguments", () => {
  const lines = captureConsoleLog(() =>
    Sys_Printf_Server("Room %s for %s", "$&$1$$", "$'")
  );
  assertJson(lines, ["Room $&$1$$ for $'"], "lines");
});

Deno.test("quiet logs keep [Heartbeat] lines", () => {
  const previous = globalThis.__ICARO_QUIET_LOGS;
  globalThis.__ICARO_QUIET_LOGS = true;
  try {
    const lines = captureConsoleLog(() => {
      Sys_Printf_Engine("[Heartbeat] time=30 frames=600 players=2\n");
      Sys_Printf_Engine("[GameLoop] Call #1\n");
    });
    assertEqual(lines.length, 1, "lines.length");
    assert(/^\[Heartbeat\]/.test(lines[0]), "lines[0]");
  } finally {
    globalThis.__ICARO_QUIET_LOGS = previous;
  }
});

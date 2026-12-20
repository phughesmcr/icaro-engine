// src/platform/sys.ts: sysPrintf and its quiet-log filter.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertJson } from "../support/assert.ts";
import { sysPrintf } from "../../src/platform/sys.ts";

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

Deno.test("Sys_Printf does not expand $& in arguments", () => {
  const lines = captureConsoleLog(() =>
    sysPrintf("Room %s for %s", "$&$1$$", "$'")
  );
  assertJson(lines, ["Room $&$1$$ for $'"], "lines");
});

Deno.test("quiet logs keep [Heartbeat] lines", () => {
  const previous = globalThis.__ICARO_QUIET_LOGS;
  globalThis.__ICARO_QUIET_LOGS = true;
  try {
    const lines = captureConsoleLog(() => {
      sysPrintf("[Heartbeat] time=30 frames=600 players=2\n");
      sysPrintf("[GameLoop] Call #1\n");
    });
    assertJson(lines, ["[Heartbeat] time=30 frames=600 players=2"], "lines");
  } finally {
    globalThis.__ICARO_QUIET_LOGS = previous;
  }
});

Deno.test("the page hooks find no page until one is registered, then reach it", async () => {
  const sys = await import("../../src/platform/sys.ts");
  const shown = [];
  const opened = [];
  assertJson(sys.sysPageParam("server"), null);
  assertJson(sys.sysPageURL("AB12"), "?room=AB12");
  sys.sysPageReplaceURL("x");
  sys.sysPageOpenURL("y");
  sys.sysSetPage({
    base: () => "https://example.test/play/",
    search: () => "?server=wss%3A%2F%2Fa.example%2Fmp&junk=1",
    replaceURL: (url) => shown.push(url),
    openURL: (url) => opened.push(url),
  });
  try {
    assertJson(sys.sysPageParam("junk"), "1");
    assertJson(
      sys.sysPageURL("AB12"),
      "https://example.test/play/?room=AB12&server=wss%3A%2F%2Fa.example%2Fmp",
    );
    sys.sysPageReplaceURL("x");
    sys.sysPageOpenURL("y");
    assertJson([shown, opened], [["x"], ["y"]]);
  } finally {
    sys.sysSetPage(null);
  }
  assertJson(sys.sysPageParam("server"), null);
});

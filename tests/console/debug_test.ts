// -condebug (debug.ts): the log starts only with the parameter, the host
// opens the file, and console prints reach it.

import { assertEqual } from "../support/assert.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { conDebugStart } from "../../src/console/debug.ts";
import { conDebugPort } from "../../src/platform/ports/condebug_port.ts";
import { sysConPrintf } from "../../src/platform/sys.ts";

async function withLog(
  argv: string[],
  fn: (lines: string[], opened: () => number) => void,
): Promise<void> {
  const savedArgv = comArgsState.comArgv;
  const savedArgc = comArgsState.comArgc;
  const savedOpen = conDebugPort.open;
  const lines: string[] = [];
  let opened = 0;
  conDebugPort.open = () => {
    opened++;
    return (text) => lines.push(text);
  };
  comArgsState.comArgv = argv;
  comArgsState.comArgc = argv.length;
  try {
    await fn(lines, () => opened);
  } finally {
    comArgsState.comArgv = savedArgv;
    comArgsState.comArgc = savedArgc;
    conDebugPort.open = savedOpen;
    conDebugPort.sink = null;
  }
}

Deno.test("conDebugStart opens nothing without -condebug", async () => {
  await withLog(["quake"], (lines, opened) => {
    conDebugStart();
    assertEqual(opened(), 0, "not opened");
    assertEqual(conDebugPort.sink, null, "no sink");
    assertEqual(lines.length, 0, "nothing written");
  });
});

Deno.test("conDebugStart writes the LOG started line, then prints reach the sink", async () => {
  await withLog(["quake", "-condebug"], (lines) => {
    conDebugStart(new Date(2026, 11, 5, 4, 3, 2));
    assertEqual(lines[0], "LOG started on: 12/05/2026 04:03:02 \n", "header");
    sysConPrintf("hello %d\n", 7);
    assertEqual(lines[1], "hello 7\n", "formatted print logged");
  });
});

Deno.test("conDebugStart goes on without a log when the host has none or cannot open", async () => {
  await withLog(["quake", "-condebug"], () => {
    conDebugPort.open = null;
    conDebugStart();
    assertEqual(conDebugPort.sink, null, "browser: no sink");
    conDebugPort.open = () => null;
    conDebugStart();
    assertEqual(conDebugPort.sink, null, "open failed: no sink");
  });
});

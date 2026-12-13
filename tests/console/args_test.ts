// args.ts: the command line parameters the engine reads.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";

const com_args = await import("../../src/console/args.ts");

Deno.test("-safe adds the switches that WinQuake's safe mode forces", () => {
  com_args.comInitArgv(["icaro", "-safe"]);
  for (const parm of ["-nosound", "-nojoy", "-nomouse"]) {
    assertEqual(com_args.comCheckParm(parm) > 0, true, parm);
  }
  com_args.comInitArgv(["icaro"]);
  assertEqual(com_args.comCheckParm("-nosound"), 0, "no -safe, no switches");
});

// Tests for the client half of Host_Init in cl_host.ts. Nothing is mounted
// here, so the search path has no gfx.wad.

import { assert } from "../../support/assert.js";

const { clHostRegister } = await import(
  "../../../src/core/client/cl_host.ts"
);

Deno.test("loadWad stops at a missing gfx.wad, naming it, as in C", () => {
  const clhost = clHostRegister();
  let message = "";
  try {
    clhost.loadWad();
  } catch (e) {
    message = e.message;
  }

  assert(message.includes("couldn't load gfx.wad"), "error: " + message);
});

// Tests for the client half of hostInit in client_setup.ts. Nothing is mounted
// here, so the search path has no gfx.wad.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";

const { clHostRegister } = await import(
  "../../src/client/client_setup.ts"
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

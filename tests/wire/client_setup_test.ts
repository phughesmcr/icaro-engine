// Tests for the client half of hostInit in client_setup.ts. Nothing is mounted
// here, so the search path has no gfx.wad.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert } from "../support/assert.ts";

const { clHostRegister } = await import(
  "../../src/wire/client_setup.ts"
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

Deno.test("clHostRegister installs the platform's particle sink behind clParticles", async () => {
  const { clParticles } = await import("../../src/client/frame.ts");
  const { clState } = await import("../../src/client/client_state.ts");
  const calls = [];
  const sink = new Proxy({}, {
    get: (_, name) => () => calls.push(name),
  });
  const org = new Float32Array(3);

  try {
    clHostRegister({ particles: sink });
    clParticles.teleportSplash(org);
    assert(calls.join() === "teleportSplash", "sink got: " + calls.join());

    clHostRegister();
    clParticles.teleportSplash(org);
    assert(calls.length === 1, "a host with no sink spawns nothing");
  } finally {
    clState.clParticleSink = null;
  }
});

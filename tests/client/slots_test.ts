// slots.ts: entity numbers.
// @ts-nocheck: converted from JavaScript, not typed yet

import { expectHostError } from "../support/server_messages.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const { clEntityNum } = await import("../../src/client/slots.ts");
const { TC_InitClMain } = await import(
  "../support/client_bind.ts"
);
await TC_InitClMain();
await import("../support/client_calls.ts");
await import("../support/model_bind.ts");

Deno.test("CL_EntityNum rejects a negative entity number", () => {
  expectHostError(
    () => clEntityNum(-1),
    "CL_EntityNum: -1 is an invalid number",
  );
});

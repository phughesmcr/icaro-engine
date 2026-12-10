// gl_flashblend's default and the player's saved value. Its own file: it
// registers the cvar, which can happen only once per module instance.

// gl_rsurf.ts first, as in gl_rmain_test.js
import { assertEqual } from "../support/assert.js";
await import("../../src/render/gl_rsurf.ts");
const { gl_flashblend } = await import("../../src/render/glquake.ts");
const { R_CountRenderedDlights } = await import("../../src/render/gl_rmain.ts");
const { cvarRegisterVariable, cvarReset, cvarWriteVariables } = await import(
  "../../src/core/console/cvar.ts"
);
const { cmdExecuteString } = await import("../../src/core/console/cmd.ts");
const { srcCommand } = await import("../../src/core/console/cmd_state.ts");

Deno.test("gl_flashblend defaults to 0, is archived and keeps a saved 1", () => {
  assertEqual(gl_flashblend.string, "0", "default string");
  assertEqual(gl_flashblend.value, 0, "default value");
  assertEqual(gl_flashblend.archive, true, "archived, as in QuakeSpasm");
  assertEqual(R_CountRenderedDlights(), 0, "no coronas by default");

  const store = new Map([["quake_cvar_gl_flashblend", "1"]]);
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
    },
  });

  try {
    cvarRegisterVariable(gl_flashblend);
    assertEqual(gl_flashblend.value, 1, "saved 1 honoured");
    assertEqual(
      cvarWriteVariables().includes('gl_flashblend "1"\n'),
      true,
      "written to the config",
    );

    // reset goes to the engine's default, not the saved value
    cvarReset("gl_flashblend");
    assertEqual(gl_flashblend.value, 0, "reset");

    // a config line or the console sets and saves it
    cmdExecuteString("gl_flashblend 1", srcCommand);
    assertEqual(gl_flashblend.value, 1, "set by a config line");
    assertEqual(store.get("quake_cvar_gl_flashblend"), "1", "saved");
  } finally {
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});

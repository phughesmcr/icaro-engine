// gl_flashblend's default and the player's saved value. Its own file: it
// registers the cvar, which can happen only once per module instance.

// gl_rsurf.ts first, as in gl_rmain_dlight_pad_test.js
await import("../src/render/gl_rsurf.ts");
const { gl_flashblend } = await import("../src/render/glquake.ts");
const { R_CountRenderedDlights } = await import("../src/render/gl_rmain.ts");
const { Cvar_RegisterVariable, Cvar_Reset, Cvar_WriteVariables } = await import(
  "../src/core/cvar.ts"
);
const { Cmd_ExecuteString, src_command } = await import("../src/core/cmd.ts");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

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
    Cvar_RegisterVariable(gl_flashblend);
    assertEqual(gl_flashblend.value, 1, "saved 1 honoured");
    assertEqual(
      Cvar_WriteVariables().includes('gl_flashblend "1"\n'),
      true,
      "written to the config",
    );

    // reset goes to the engine's default, not the saved value
    Cvar_Reset("gl_flashblend");
    assertEqual(gl_flashblend.value, 0, "reset");

    // a config line or the console sets and saves it
    Cmd_ExecuteString("gl_flashblend 1", src_command);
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

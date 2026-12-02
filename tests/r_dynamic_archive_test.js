// r_dynamic is archived, as in QuakeSpasm. Its own file: it registers the
// cvar, which can happen only once per module instance.

const { r_dynamic } = await import("../src/render/glquake.js");
const { Cvar_RegisterVariable, Cvar_WriteVariables } = await import(
  "../src/core/cvar.ts"
);
const { Cmd_ExecuteString, src_command } = await import("../src/core/cmd.ts");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

Deno.test("r_dynamic defaults to 1 and keeps a saved 0", () => {
  assertEqual(r_dynamic.string, "1", "default string");

  const store = new Map([["quake_cvar_r_dynamic", "0"]]);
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
    Cvar_RegisterVariable(r_dynamic);
    assertEqual(r_dynamic.value, 0, "saved 0 honoured");
    assertEqual(
      Cvar_WriteVariables().includes('r_dynamic "0"\n'),
      true,
      "written to the config",
    );

    // a config line, the console or the menu sets and saves it
    Cmd_ExecuteString("r_dynamic 1", src_command);
    assertEqual(r_dynamic.value, 1, "set by a config line");
    assertEqual(store.get("quake_cvar_r_dynamic"), "1", "saved");
  } finally {
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});

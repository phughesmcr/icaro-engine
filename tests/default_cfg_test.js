// exec default.cfg falls back to the embedded QuakeSpasm default.cfg, as in
// Ironwail, when no pak has one (the 2021 re-release's id1). A default.cfg
// in a pak (shareware or registered id1) still runs as before.

// Bootstrap the client graph in its established safe import order.
await import("../src/render/gl_rsurf.js");

const common = await import("../src/core/common.ts");
const cmd = await import("../src/core/cmd.ts");
const cvar = await import("../src/core/cvar.ts");
const consolejs = await import("../src/core/console.ts");
const keys = await import("../src/core/keys.ts");
const { CL_InitInput, in_mlook } = await import(
  "../src/core/client/cl_input.ts"
);
const { COM_AddPack, COM_FindFile } = await import("../src/core/pak.ts");
const { quakeGame } = await import("../src/games/quake/game.js");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

const printed = [];
common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args),
    ),
  () => {},
);

cmd.Cbuf_Init();
cmd.Cmd_Init(quakeGame.defaultCfg); // as Host_Init does
keys.Key_Init();
CL_InitInput();

// The cvars the config sets, registered by modules this test doesn't load
for (
  const [name, value] of [["gamma", "1"], ["volume", "0.7"], [
    "sensitivity",
    "3",
  ], ["viewsize", "100"]]
) {
  if (cvar.Cvar_FindVar(name) === null) {
    cvar.Cvar_RegisterVariable(new cvar.cvar_t(name, value));
  }
}

function exec(text) {
  printed.length = 0;
  cmd.Cbuf_AddText(text);
  cmd.Cbuf_Execute();
  return printed.join("");
}

// Restores the cvars the configs set, the key bindings and +mlook
function snapshot() {
  const values = ["gamma", "volume", "sensitivity", "viewsize"].map((
    name,
  ) => [name, cvar.Cvar_VariableString(name)]);
  const bindings = keys.keybindings.slice();
  const mlook = { state: in_mlook.state, down: in_mlook.down.slice() };
  return () => {
    for (const [name, value] of values) {
      cvar.Cvar_Set(name, value);
    }
    for (let i = 0; i < bindings.length; i++) {
      keys.keybindings[i] = bindings[i];
    }
    in_mlook.state = mlook.state;
    in_mlook.down.set(mlook.down);
  };
}

// Runs first: the next test adds a pak with a default.cfg, which stays on the
// search path for the rest of this file.
Deno.test("exec default.cfg with no default.cfg runs the embedded one without errors", () => {
  const restore = snapshot();

  try {
    assertEqual(
      COM_FindFile("default.cfg"),
      null,
      "no default.cfg in the search path",
    );

    const out = exec("exec default.cfg\n");

    assertEqual(out, "execing default.cfg\n", "console output");
    assertEqual(cvar.Cvar_VariableString("gamma"), "0.95", "gamma");
    assertEqual(cvar.Cvar_VariableString("viewsize"), "110", "viewsize");
    assertEqual(
      keys.keybindings[keys.Key_StringToKeynum("1")],
      "impulse 1",
      "weapon key",
    );
    assertEqual(
      keys.keybindings[keys.Key_StringToKeynum("F6")],
      "echo Quicksaving...; wait; save quick",
      "quicksave key",
    );
    assertEqual(
      keys.keybindings[keys.Key_StringToKeynum("\\")],
      "+mlook",
      "backslash key",
    );
  } finally {
    restore();
  }
});

Deno.test("exec default.cfg runs a pak's default.cfg, and other names don't fall back", () => {
  const restore = snapshot();

  try {
    assertEqual(
      exec("exec zz_missing.cfg\n"),
      "couldn't exec zz_missing.cfg\n",
      "other names",
    );

    const text = new TextEncoder().encode("gamma 0.5\n");
    COM_AddPack({
      filename: "zz.pak",
      files: [{ name: "default.cfg", filepos: 0, filelen: text.length }],
      data: text.buffer,
    });
    cvar.Cvar_Set("viewsize", "100");

    exec("exec default.cfg\n");

    assertEqual(cvar.Cvar_VariableString("gamma"), "0.5", "gamma from the pak");
    assertEqual(
      cvar.Cvar_VariableString("viewsize"),
      "100",
      "embedded config not run",
    );
  } finally {
    restore();
  }
});

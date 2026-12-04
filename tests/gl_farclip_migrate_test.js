// The one-time move of a saved gl_farclip "4096", the old default, to the new
// one (host.ts): the cvar's own setting and the saved config.

// Bootstrap the client graph in its established safe import order.
await import("../src/render/gl_rsurf.ts");

const common = await import("../src/core/common.ts");
const cmd = await import("../src/core/cmd.ts");
const cvar = await import("../src/core/cvar.ts");
const keys = await import("../src/core/keys.ts");
const { gl_farclip } = await import("../src/render/gl_rmain.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
const { Host_QueueStartupConfigs, Host_WriteConfiguration } = await import(
  "../src/core/host.ts"
);
const { host_state } = await import("../src/core/host_state.ts");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

common.Con_SetPrintFunctions(() => {}, () => {});
cmd.Cbuf_Init();
cmd.Cmd_Init(quakeGame.defaultCfg);
keys.Key_Init();
if (cvar.Cvar_FindVar("gl_farclip") === null) {
  cvar.Cvar_RegisterVariable(gl_farclip);
}

const DONE = "icaro_farclip_migrated";
const CVAR = "quake_cvar_gl_farclip";
const CONFIG = "quake_config";
const AUTOEXEC = "icaro_file_autoexec.cfg";
const KEYS = [DONE, CVAR, CONFIG, AUTOEXEC];

function run(text) {
  cmd.Cbuf_AddText(text);
  while (!cmd.Cbuf_IsEmpty()) cmd.Cbuf_Execute();
}

// A page load: the cvar as registration leaves it (its own setting, else the
// default), then the startup configs
function load() {
  const saved = localStorage.getItem(CVAR);
  gl_farclip.string = saved ?? gl_farclip.default_string;
  gl_farclip.value = Number(gl_farclip.string);
  Host_QueueStartupConfigs();
  run("");
}

// as the page's unload does after Host_Init
function unload() {
  const initialized = host_state.host_initialized;
  host_state.host_initialized = true;
  try {
    assertEqual(Host_WriteConfiguration(), true, "written");
  } finally {
    host_state.host_initialized = initialized;
  }
}

function withStored(stored, check) {
  const oldString = gl_farclip.string;
  const oldBinds = keys.keybindings.slice();
  const clear = () => KEYS.forEach((key) => localStorage.removeItem(key));
  try {
    clear();
    for (const [key, text] of Object.entries(stored)) {
      localStorage.setItem(key, text);
    }
    check();
  } finally {
    cmd.Cmd_SetExecFilter(null);
    cvar.Cvar_Set("gl_farclip", oldString);
    for (let i = 0; i < 256; i++) keys.keybindings[i] = oldBinds[i];
    clear();
  }
}

const old = (value) => `gl_farclip "${value}"\n`;

Deno.test("a saved 4096 gives way to the default, and stays gone", () => {
  for (
    const stored of [
      { [CVAR]: "4096" },
      { [CONFIG]: old(4096) },
      { [CVAR]: "4096", [CONFIG]: old(4096) },
    ]
  ) {
    withStored(stored, () => {
      const what = Object.keys(stored).join(" and ");
      load();
      assertEqual(gl_farclip.string, "65536", what + ", first load");
      load(); // before any config write
      assertEqual(gl_farclip.string, "65536", what + ", second load");
      unload();
      load();
      assertEqual(gl_farclip.string, "65536", what + ", after a write");
    });
  }
});

Deno.test("a 4096 chosen after the migration is kept", () => {
  withStored({ [CVAR]: "4096", [CONFIG]: old(4096) }, () => {
    load();
    cvar.Cvar_Set("gl_farclip", "4096");
    load(); // the old config is still there
    assertEqual(gl_farclip.string, "4096", "without a config write");
    unload();
    load();
    assertEqual(gl_farclip.string, "4096", "from the written config");
    localStorage.removeItem(CVAR);
    load();
    assertEqual(gl_farclip.string, "4096", "from the config alone");
  });
});

Deno.test("another directory's old config can't bring 4096 back", () => {
  withStored({ [DONE]: "1", [CONFIG]: old(4096) }, () => {
    load();
    assertEqual(gl_farclip.string, "65536", "migrated per config");
  });
});

Deno.test("other far clips, and a 4096 from autoexec.cfg, are kept", () => {
  withStored({ [CVAR]: "8192", [CONFIG]: old(8192) }, () => {
    load();
    assertEqual(gl_farclip.string, "8192", "8192");
  });
  withStored({ [AUTOEXEC]: old(4096) }, () => {
    load();
    run("exec autoexec.cfg\n"); // quake.rc does, after config.cfg
    assertEqual(gl_farclip.string, "4096", "autoexec.cfg");
  });
});

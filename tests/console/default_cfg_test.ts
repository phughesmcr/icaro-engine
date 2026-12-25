// exec default.cfg falls back to the embedded QuakeSpasm default.cfg, as in
// Ironwail, when no pak has one (the 2021 re-release's id1). A default.cfg
// in a pak (shareware or registered id1) still runs as before. Then the
// startup order of quake.rc's configs with the web defaults (host.ts).

// Bootstrap the client graph in its established safe import order.
import { keyState } from "../../src/console/keys/key_state.ts";
import { assertEqual, assertExists } from "../support/assert.ts";
import { handPack } from "../support/hand_pack.ts";
await import("../../src/render/world_surfaces.ts");

const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
const cvar_registry = await import(
  "../../src/console/cvar_registry.ts"
);
const sprintf_ns = await import("../../src/console/sprintf.ts");
const keys = await import("../../src/console/keys/keys.ts");
const { keyStringToKeynum } = await import(
  "../../src/console/keys/tables.ts"
);
const { clInitInput, inMlook } = await import(
  "../../src/client/input.ts"
);
const { comAddPack, comFindFile } = await import(
  "../../src/fs/game_files.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
const { hostQueueStartupConfigs } = await import("../../src/host/startup.ts");

const printed: string[] = [];
common.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

cmd.cbufInit();
cmd.cmdInit(quakeGame.manifest.defaultCfg); // as hostInit does
keys.keyInit();
clInitInput();

// The cvars the config sets, registered by modules this test doesn't load
for (
  const [name, value] of [["gamma", "1"], ["volume", "0.7"], [
    "sensitivity",
    "3",
  ], ["viewsize", "100"]]
) {
  if (cvar.cvarFindVar(name) === null) {
    cvar.cvarRegisterVariable(new cvar_registry.Cvar(name, value));
  }
}

function exec(text: string): string {
  printed.length = 0;
  cmd.cbufAddText(text);
  cmd.cbufExecute();
  return printed.join("");
}

// Restores the cvars the configs set, the key bindings and +mlook
function snapshot() {
  const values = ["gamma", "volume", "sensitivity", "viewsize"].map((
    name,
  ) => [name, cvar.cvarVariableString(name)]);
  const bindings = keyState.keybindings.slice();
  const mlook = { state: inMlook.state, down: inMlook.down.slice() };
  return () => {
    for (const [name, value] of values) {
      cvar.cvarSet(name, value);
    }
    for (let i = 0; i < bindings.length; i++) {
      keyState.keybindings[i] = bindings[i];
    }
    inMlook.state = mlook.state;
    inMlook.down.set(mlook.down);
  };
}

// Runs first: the next test adds a pak with a default.cfg, which stays on the
// search path for the rest of this file.
Deno.test("exec default.cfg with no default.cfg runs the embedded one without errors", () => {
  const restore = snapshot();

  try {
    cvar.cvarSet("gamma", "0.5");
    assertEqual(
      comFindFile("default.cfg"),
      null,
      "no default.cfg in the search path",
    );

    const out = exec("exec default.cfg\n");

    assertEqual(out, "execing default.cfg\n", "console output");
    assertEqual(cvar.cvarVariableString("gamma"), "1", "gamma");
    assertEqual(cvar.cvarVariableString("viewsize"), "110", "viewsize");
    assertEqual(
      keyState.keybindings[keyStringToKeynum("1")],
      "impulse 1",
      "weapon key",
    );
    assertEqual(
      keyState.keybindings[keyStringToKeynum("F6")],
      "echo Quicksaving...; wait; save quick",
      "quicksave key",
    );
    assertEqual(
      keyState.keybindings[keyStringToKeynum("\\")],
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
    comAddPack(handPack({
      filename: "zz.pak",
      files: [{ name: "default.cfg", filepos: 0, filelen: text.length }],
      data: text.buffer,
    }));
    cvar.cvarSet("viewsize", "100");

    exec("exec default.cfg\n");

    assertEqual(cvar.cvarVariableString("gamma"), "0.5", "gamma from the pak");
    assertEqual(
      cvar.cvarVariableString("viewsize"),
      "100",
      "embedded config not run",
    );
  } finally {
    restore();
  }
});

// Startup order (host.ts hostQueueStartupConfigs): the web defaults go over
// the base's default.cfg and under a mod's configs and the saved config. Packs
// stay mounted, so each test adds its pak over the ones before.

const STORAGE_KEY = "quake_config";
const MOVE_KEYS = ["w", "s", "a", "d", "SPACE", "MOUSE1"];

for (const name of ["cl_forwardspeed", "cl_backspeed"]) {
  if (cvar.cvarFindVar(name) === null) {
    cvar.cvarRegisterVariable(new cvar_registry.Cvar(name, "200"));
  }
}

function addPak(
  filename: string,
  files: Record<string, string>,
  pathId?: number,
): void {
  const data = new Map<string, Uint8Array>();
  for (const [name, text] of Object.entries(files)) {
    data.set(name, new TextEncoder().encode(text));
  }
  comAddPack(
    handPack({
      filename,
      files: [...data].map(([name, bytes]) => ({
        name,
        filepos: 0,
        filelen: bytes.length,
        data: bytes,
      })),
      data: null,
    }),
    pathId,
  );
}

const QUAKE_RC = "exec default.cfg\nexec config.cfg\nexec autoexec.cfg\n" +
  "stuffcmds\n";

const bind = (key: string) =>
  keyState.keybindings[keyStringToKeynum(key)] || "";

// Runs the startup configs as hostInit does, from the engine's start state
function startup(saved: string | null, check: (out: string) => void): void {
  const restore = snapshot();
  const speeds = ["cl_forwardspeed", "cl_backspeed"].map((
    name,
  ) => [name, cvar.cvarVariableString(name)]);
  const oldSaved = localStorage.getItem(STORAGE_KEY);

  try {
    if (saved === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, saved);
    for (let i = 0; i < 256; i++) keys.keySetBinding(i, "");
    for (const [name] of speeds) cvar.cvarSet(name, "200");

    printed.length = 0;
    hostQueueStartupConfigs();
    while (!cmd.cbufIsEmpty()) cmd.cbufExecute();
    check(printed.join(""));
  } finally {
    cmd.cmdSetExecFilter(null);
    if (oldSaved === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, oldSaved);
    for (const [name, value] of speeds) cvar.cvarSet(name, value);
    restore();
  }
}

function assertBinds(expected: string[], message: string): void {
  assertEqual(
    JSON.stringify(MOVE_KEYS.map(bind)),
    JSON.stringify(expected),
    message,
  );
}

const WEB_BINDS = [
  "+forward",
  "+back",
  "+moveleft",
  "+moveright",
  "+jump",
  "+attack",
];

Deno.test("startup: a first run on the base keeps WASD over id's default.cfg", () => {
  // path_id 1: the base, as the first directory mounted
  addPak("base.pak", {
    "quake.rc": QUAKE_RC,
    "default.cfg": "unbindall\nbind a +lookup\nbind d +moveup\n" +
      "bind SPACE +jump\nbind MOUSE2 +forward\nbind t messagemode",
  }, 1);

  startup(null, () => {
    assertBinds(WEB_BINDS, "web defaults over the base");
    assertEqual(bind("t"), "messagemode", "the base's other binds");
    assertEqual(bind("MOUSE2"), "+forward", "the base's other binds");
    assertEqual(bind("z"), "+zoom", "zoom key");
    // the web defaults set no speed: forward and back stay at id's 200
    assertEqual(cvar.cvarVariableString("cl_forwardspeed"), "200", "forward");
    assertEqual(cvar.cvarVariableString("cl_backspeed"), "200", "back");
  });
});

function source(name: string) {
  const variable = cvar.cvarFindVar(name);
  assertExists(variable);
  return variable.source;
}

Deno.test("startup: a cvar's source names the config that set it last", () => {
  startup(null, () => {
    assertEqual(
      source("cl_forwardspeed") === "default.cfg",
      false,
      "the web defaults set no speed",
    );
  });
  startup('cl_forwardspeed "250"\n', () => {
    assertEqual(source("cl_forwardspeed"), "config.cfg", "saved config");
    assertEqual(
      source("cl_backspeed") === "config.cfg",
      false,
      "not in the save",
    );
  });
});

Deno.test("startup: a game directory with no configs changes nothing", () => {
  const read = () =>
    JSON.stringify([
      keyState.keybindings.slice(),
      cvar.cvarVariableString("cl_forwardspeed"),
      cvar.cvarVariableString("cl_backspeed"),
    ]);
  let base: string | null = null;
  startup(null, () => base = read());

  addPak("mod_plain.pak", { "progs.dat": "x" });
  startup(null, () => assertEqual(read(), base, "same as the base alone"));
});

Deno.test("startup: the saved config wins over the base and the web defaults", () => {
  startup('bind "w" "+jump"\ncl_forwardspeed "250"\n', () => {
    assertEqual(bind("w"), "+jump", "saved bind");
    assertEqual(bind("a"), "+moveleft", "web default the save leaves alone");
    assertEqual(cvar.cvarVariableString("cl_forwardspeed"), "250", "saved");
  });
});

Deno.test("startup: a quake.rc without exec default.cfg or config.cfg still gets both", () => {
  addPak("bare.pak", { "quake.rc": "stuffcmds\n" });

  startup('bind "w" "+jump"\n', () => {
    assertEqual(bind("w"), "+jump", "saved bind");
    assertEqual(bind("a"), "+moveleft", "web default");
  });
  // inserted by host.ts, not read by exec
  startup('cl_forwardspeed "250"\n', () => {
    assertEqual(source("cl_forwardspeed"), "config.cfg", "saved config");
    assertEqual(
      source("cl_backspeed") === "config.cfg",
      false,
      "not in the save",
    );
  });

  addPak("rc.pak", { "quake.rc": QUAKE_RC });
});

Deno.test("startup: a mod's autoexec.cfg wins over the web defaults and, as in id's order, the saved config", () => {
  addPak("mod_autoexec.pak", {
    "autoexec.cfg": 'bind w "impulse 20"\ncl_forwardspeed 300\n',
  });

  for (const saved of [null, 'bind "w" "+jump"\n']) {
    startup(saved, () => {
      assertEqual(bind("w"), "impulse 20", "autoexec bind, saved " + saved);
      assertEqual(bind("a"), "+moveleft", "other web defaults stay");
      assertEqual(cvar.cvarVariableString("cl_forwardspeed"), "300", "cvar");
      assertEqual(source("cl_forwardspeed"), "autoexec.cfg", "cvar source");
    });
  }
  addPak("empty_autoexec.pak", { "autoexec.cfg": "" });
});

Deno.test("startup: a mod's default.cfg wins over the web defaults and loses to the saved config", () => {
  addPak("mod_default.pak", {
    "default.cfg": 'bind w "impulse 21"\ncl_backspeed 150',
  });

  startup(null, () => {
    assertEqual(bind("w"), "impulse 21", "the mod's bind");
    assertEqual(bind("a"), "+moveleft", "web default the mod leaves alone");
    assertEqual(cvar.cvarVariableString("cl_backspeed"), "150", "the cvar");
    assertEqual(cvar.cvarVariableString("cl_forwardspeed"), "200", "the other");
  });

  startup('bind "w" "+jump"\ncl_backspeed "250"\n', () => {
    assertEqual(bind("w"), "+jump", "saved bind");
    assertEqual(cvar.cvarVariableString("cl_backspeed"), "250", "saved cvar");
  });
});

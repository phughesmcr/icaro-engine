// A saved config per game directory (host.ts), as QuakeSpasm's
// <com_gamedir>/config.cfg: which one exec reads and which one is written.
// Directories stay mounted, so the tests run in order, each mounting over the
// ones before, as -hipnotic -game <dir> would.

// Bootstrap the client graph in its established safe import order.
import { keyState } from "../../src/console/keys/key_state.ts";
import { assertJson } from "../support/assert.ts";
await import("../../src/render/world_surfaces.ts");

const args = await import("../../src/console/args.ts");
const print = await import("../../src/console/print.ts");
args.comSetContent(
  (await import("../../src/games/quake/content.ts")).quakeContent,
);
const cmd = await import("../../src/console/cmd.ts");
const cvar = await import("../../src/console/cvar.ts");
const cvar_registry = await import(
  "../../src/console/cvar_registry.ts"
);
const keys = await import("../../src/console/keys/keys.ts");
const keyCodes = await import("../../src/platform/key_codes.ts");
const { keyStringToKeynum } = await import(
  "../../src/console/keys/tables.ts"
);
const { clInitInput } = await import("../../src/client/input.ts");
const { comAddGameDirectory } = await import("../../src/fs/game_files.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");
const {
  hostAddPageListeners,
  hostConfigKey,
  hostQueueStartupConfigs,
  hostShutdown,
  hostWriteConfiguration,
} = await import("../../src/host/startup.ts");
const { hostState } = await import("../../src/host/host_state.ts");
const { saveSetContent } = await import("../../src/platform/save_names.ts");
const menu = await import("../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../src/ui/menu/dispatch.ts"
);
const { TC_BindClient } = await import("../support/client_bind.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
wireServerPorts(noClientPorts);

print.conSetPrintFunctions(() => {}, () => {});
cmd.cbufInit();
cmd.cmdInit(quakeGame.manifest.defaultCfg);
keys.keyInit();
clInitInput();
for (
  const [name, value] of [
    ["gamma", "1"],
    ["volume", "0.7"],
    ["cl_forwardspeed", "200"],
    ["cl_backspeed", "200"],
  ]
) {
  if (cvar.cvarFindVar(name) === null) {
    cvar.cvarRegisterVariable(new cvar_registry.Cvar(name, value, true));
  }
}

// A pack of entries { name: text }: header, bodies, then the directory
// clInit registers it in the engine
cvar.cvarRegisterVariable(keys.cfg_unbindall);

function makePak(entries: Record<string, string>): Uint8Array {
  const bodies = Object.entries(entries).map((
    [name, text],
  ) => [name, new TextEncoder().encode(text)] as const);
  let dirofs = 12;
  for (const [, body] of bodies) dirofs += body.length;
  const bytes = new Uint8Array(dirofs + 64 * bodies.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * bodies.length, true);
  let pos = 12;
  bodies.forEach(([name, body], i) => {
    bytes.set(body, pos);
    const e = dirofs + i * 64;
    bytes.set(new TextEncoder().encode(name), e);
    view.setInt32(e + 56, pos, true);
    view.setInt32(e + 60, body.length, true);
    pos += body.length;
  });
  return bytes;
}

async function mount(
  name: string,
  entries: Record<string, string>,
): Promise<void> {
  const root = await Deno.makeTempDir();
  try {
    await Deno.mkdir(root + "/" + name);
    await Deno.writeFile(root + "/" + name + "/pak0.pak", makePak(entries));
    assertJson(await comAddGameDirectory(root + "/" + name), 1, name);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

// as id's stock default.cfg and the mission packs' copies of it
const STOCK_CFG = "unbindall\nbind a +lookup\nbind d +moveup\n" +
  "bind t messagemode\n";

const bind = (key: string) =>
  keyState.keybindings[keyStringToKeynum(key)] || "";
const moveBinds = () => ["w", "a", "d", "SPACE"].map(bind);
const WEB = ["+forward", "+moveleft", "+moveright", "+jump"];

function clearStorage() {
  const stale: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (
      key !== null &&
      /^(quake_config|quake_cvar_|icaro_file_|[a-z]+_config|[a-z]+_files_|[a-z]+_cvar_)/
        .test(key)
    ) stale.push(key);
  }
  for (const key of stale) localStorage.removeItem(key);
}

function run(text: string): void {
  cmd.cbufAddText(text);
  while (!cmd.cbufIsEmpty()) cmd.cbufExecute();
}

// A page load: the engine's start state, the stored configs, then quake.rc
function startup(stored: Record<string, string>, check: () => void): void {
  const speeds = ["cl_forwardspeed", "cl_backspeed"];
  const oldBinds = keyState.keybindings.slice();
  try {
    clearStorage();
    for (const [key, text] of Object.entries(stored)) {
      localStorage.setItem(key, text);
    }
    for (let i = 0; i < 256; i++) keys.keySetBinding(i, "");
    for (const name of speeds) cvar.cvarSet(name, "200");
    hostQueueStartupConfigs();
    run("");
    check();
  } finally {
    cmd.cmdSetExecFilter(null);
    for (let i = 0; i < 256; i++) keyState.keybindings[i] = oldBinds[i];
    for (const name of speeds) cvar.cvarSet(name, "200");
    clearStorage();
  }
}

// hostWriteConfiguration needs a host that finished hostInit
function written<T>(fn: () => T): T {
  const initialized = hostState.hostInitialized;
  hostState.hostInitialized = true;
  try {
    return fn();
  } finally {
    hostState.hostInitialized = initialized;
  }
}

await mount("id1", {
  "quake.rc": "exec default.cfg\nexec config.cfg\nexec autoexec.cfg\n" +
    "stuffcmds\n",
  "default.cfg": STOCK_CFG,
});

Deno.test("id1 keeps the one saved config there was, and reads no other", () => {
  const stored = {
    quake_config: 'bind "w" "impulse 1"\n',
    quake_config_hipnotic: 'bind "w" "impulse 2"\nbind "a" "+lookup"\n',
  };
  startup(stored, () => {
    assertJson(hostConfigKey(), "quake_config", "key");
    assertJson(bind("w"), "impulse 1", "the existing saved bind");
    assertJson(bind("a"), "+moveleft", "nothing from hipnotic");
    assertJson(written(hostWriteConfiguration), true, "written");
    assertJson(
      localStorage.getItem("quake_config")?.includes('"w" "impulse 1"'),
      true,
      "saved to the same key",
    );
  });
});

Deno.test("each base has its own saved config and writeconfig files, and reads no other's", () => {
  const stored = {
    quake_config: 'bind "w" "impulse 1"\n',
    icaro_config: 'bind "w" "impulse 2"\n',
    "icaro_file_keys.cfg": 'bind "a" "impulse 3"\n',
    "icaro_files_keys.cfg": 'bind "a" "impulse 4"\n',
  };
  try {
    // icaro_files_, as id's data's writeconfig files are icaro_file_
    saveSetContent("static/icaro");
    startup(stored, () => {
      assertJson(hostConfigKey(), "icaro_config", "key");
      assertJson(bind("w"), "impulse 2", "its own config");
      run("exec keys.cfg\n");
      assertJson(bind("a"), "impulse 4", "its own writeconfig file");
    });
    saveSetContent("static/librequake");
    startup(stored, () => {
      assertJson(hostConfigKey(), "librequake_config", "key");
      assertJson(bind("w"), "+forward", "none of id's or Icaro's");
    });
  } finally {
    saveSetContent("static");
  }
  startup(stored, () => assertJson(bind("w"), "impulse 1", "id's data's"));
});

Deno.test("a key the player unbinds stays unbound at the next start, unless cfg_unbindall is 0", () => {
  // t is default.cfg's, w the web defaults'
  const save = () => {
    let saved = "";
    startup({}, () => {
      run("unbind t\nunbind w\n");
      written(hostWriteConfiguration);
      saved = localStorage.getItem(hostConfigKey()) ?? "";
    });
    return saved;
  };
  const next = (saved: string) => {
    let binds: string[] = [];
    startup({ [hostConfigKey()]: saved }, () => {
      binds = [bind("t"), bind("w"), bind("a")];
    });
    return binds;
  };

  const saved = save();
  assertJson(saved.startsWith("unbindall\n"), true, "unbindall first");
  assertJson(next(saved), ["", "", "+moveleft"], "unbound keys stay so");

  try {
    cvar.cvarSet("cfg_unbindall", "0");
    const old = save();
    assertJson(old.split("\n").includes("unbindall"), false, "no unbindall");
    assertJson(next(old), ["messagemode", "+forward", "+moveleft"], "rebound");
  } finally {
    cvar.cvarSet("cfg_unbindall", "1");
  }
});

Deno.test("a first run in hipnotic keeps WASD over its default.cfg", async () => {
  await mount("hipnotic", { "default.cfg": STOCK_CFG });

  startup({}, () => {
    assertJson(moveBinds(), WEB, "web defaults after hipnotic's");
    assertJson(bind("t"), "messagemode", "hipnotic's other binds");
    assertJson(
      cvar.cvarVariableString("cl_forwardspeed"),
      "200",
      "no speed set",
    );
  });
});

Deno.test("a mission pack's binds don't reach id1", () => {
  const id1 = 'bind "w" "impulse 1"\n';
  startup({ quake_config: id1 }, () => {
    assertJson(hostConfigKey(), "quake_config_hipnotic", "key");
    // with no config of its own, id1's, as exec finds it in C
    assertJson(bind("w"), "impulse 1", "id1's config until it has one");

    keys.keySetBinding(keyStringToKeynum("a"), "+lookup");
    assertJson(written(hostWriteConfiguration), true, "written");
    assertJson(localStorage.getItem("quake_config"), id1, "id1's untouched");
    assertJson(
      localStorage.getItem("quake_config_hipnotic")?.includes(
        '"a" "+lookup"',
      ),
      true,
      "hipnotic's own",
    );
  });

  startup({
    quake_config: id1,
    quake_config_hipnotic: 'bind "w" "impulse 2"\n',
  }, () => assertJson(bind("w"), "impulse 2", "its own over id1's"));

  // over another base: its id1's, never id's data's
  try {
    saveSetContent("static/librequake");
    const stored: Record<string, string> = {
      quake_config: id1,
      quake_config_hipnotic: 'bind "w" "impulse 2"\n',
    };
    startup(stored, () => {
      assertJson(
        hostConfigKey(),
        "librequake_config_hipnotic",
        "key over librequake",
      );
      assertJson(bind("w"), "+forward", "no other base's");
    });
    stored.librequake_config = 'bind "w" "impulse 5"\n';
    startup(stored, () => assertJson(bind("w"), "impulse 5", "its base's id1"));
  } finally {
    saveSetContent("static");
  }
});

Deno.test("exec runs the game directory's writeconfig file, else id1's", () => {
  const id1 = { "icaro_file_keys.cfg": 'bind "w" "impulse 3"\n' };
  startup(id1, () => {
    run("exec keys.cfg\n");
    assertJson(bind("w"), "impulse 3", "id1's file");
  });
  startup(
    { ...id1, "icaro_file_hipnotic/keys.cfg": 'bind "w" "impulse 4"\n' },
    () => {
      run("exec keys.cfg\n");
      assertJson(bind("w"), "impulse 4", "hipnotic's file");
    },
  );
});

Deno.test("a first run in rogue keeps WASD over its default.cfg", async () => {
  await mount("rogue", { "default.cfg": STOCK_CFG });

  startup({}, () => assertJson(moveBinds(), WEB, "web defaults after"));
  // the directory below's config, before id1's
  startup({
    quake_config: 'bind "w" "impulse 1"\n',
    quake_config_hipnotic: 'bind "w" "impulse 2"\n',
  }, () => assertJson(bind("w"), "impulse 2", "search order"));
});

Deno.test("a directory over a mission pack with no default.cfg of its own keeps WASD", async () => {
  await mount("plainmod", { "progs.dat": "x" });

  startup({}, () => assertJson(moveBinds(), WEB, "the pack's, then web"));
});

Deno.test("hiding or leaving the page, or quitting, saves the config, but not before the startup configs have run", () => {
  const stored = 'bind "w" "impulse 7"\n';
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  hostAddPageListeners(win, doc);
  const hide = () => {
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  const saved = () => localStorage.getItem(hostConfigKey());
  const leave = () => win.dispatchEvent(new Event("pagehide"));
  const initialized = hostState.hostInitialized;

  startup({}, () => {
    hostState.hostInitialized = true;
    try {
      // queued but not yet run, as between hostInit and the first frame
      localStorage.setItem(hostConfigKey(), stored);
      hostQueueStartupConfigs();
      hide();
      leave();
      hostShutdown(); // quit
      hostState.hostInitialized = true;
      assertJson(saved(), stored, "left alone");
      run("");

      for (
        const [name, fire] of [["hidden", hide], ["pagehide", leave]] as const
      ) {
        keys.keySetBinding("w".charCodeAt(0), "impulse 9");
        localStorage.removeItem(hostConfigKey());
        fire();
        assertJson(saved()?.includes("impulse 9"), true, name);
      }

      localStorage.removeItem(hostConfigKey());
      doc.visibilityState = "visible";
      doc.dispatchEvent(new Event("visibilitychange"));
      assertJson(saved(), null, "becoming visible");
    } finally {
      hostState.hostInitialized = initialized;
    }
  });
});

const MOD_CFG = "unbindall\nbind w impulse10\nbind a +lookup\n";

Deno.test("a mod's default.cfg wins, at first run and on reset to defaults", async () => {
  await mount("quoth", { "default.cfg": MOD_CFG });
  const check = (message: string) => {
    assertJson(moveBinds(), ["impulse10", "+lookup", "", ""], message);
  };

  startup({}, () => check("first run: quoth's is not a stock one"));

  menu.mInit();
  TC_BindClient({ sLocalSound: () => {}, inRequestPointerLock: () => {} });
  // in no default.cfg: one archived, one not
  cvar.cvarRegisterVariable(
    new cvar_registry.Cvar("test_reset_saved", "3", true),
  );
  cvar.cvarRegisterVariable(new cvar_registry.Cvar("test_reset_plain", "3"));
  const changes = [
    ["gamma", "0.5", "1"],
    ["volume", "0.1", "0.7"],
    ["cl_forwardspeed", "300", "200"],
    ["test_reset_saved", "9", "3"],
  ];
  const values = () => changes.map(([name]) => cvar.cvarVariableString(name));

  const reset = (answer: string) => {
    cmd.cmdExecuteString("menu_options");
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_ENTER); // Reset to defaults
    keys.keyEvent(answer.charCodeAt(0), true);
    keys.keyEvent(answer.charCodeAt(0), false);
    run("");
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
  };

  startup(
    { quake_config: 'bind "w" "+jump"\nbind "MOUSE1" "+attack"\n' },
    () => {
      try {
        for (const [name, value] of changes) cvar.cvarSet(name, value);
        cvar.cvarSet("test_reset_plain", "9");

        reset("n");
        assertJson(values(), changes.map((c) => c[1]), "no: cvars kept");
        assertJson(bind("w"), "+jump", "no: binds kept");

        reset("y");
        check("reset: no web binds over the mod's");
        assertJson(values(), changes.map((c) => c[2]), "yes: reset");
        assertJson(
          cvar.cvarVariableString("test_reset_plain"),
          "9",
          "not archived: kept",
        );
      } finally {
        for (const name of ["gamma", "volume", "test_reset_saved"]) {
          cvar.cvarReset(name);
        }
      }
    },
  );
});

Deno.test("a saved cvar belongs to its game directory and the ones above", () => {
  // quoth is searched first, hipnotic below it; elsewhere isn't mounted
  const register = (name: string) => {
    const variable = new cvar_registry.Cvar(name, "1", true);
    cvar.cvarRegisterVariable(variable);
    return variable;
  };
  startup({
    "quake_cvar_elsewhere/test_dir_other": "5",
    quake_cvar_test_dir_id1: "2",
    quake_cvar_test_dir_below: "2",
    "quake_cvar_hipnotic/test_dir_below": "3",
    quake_cvar_test_dir_own: "2",
    "quake_cvar_quoth/test_dir_own": "4",
  }, () => {
    assertJson(register("test_dir_other").string, "1", "not another's");
    assertJson(register("test_dir_id1").string, "2", "id1's");
    assertJson(register("test_dir_below").string, "3", "the one below");
    assertJson(register("test_dir_own").string, "4", "its own");

    cvar.cvarSet("test_dir_id1", "6");
    assertJson(
      localStorage.getItem("quake_cvar_quoth/test_dir_id1"),
      "6",
      "saved to the running directory",
    );
    assertJson(localStorage.getItem("quake_cvar_test_dir_id1"), "2", "id1's");
  });

  // another base: its own keys, never id's data's
  try {
    saveSetContent("static/librequake");
    startup({
      quake_cvar_test_base_id: "2",
      quake_cvar_test_base_own: "2",
      librequake_cvar_test_base_own: "3",
      "librequake_cvar_hipnotic/test_base_dir": "4",
    }, () => {
      assertJson(register("test_base_id").string, "1", "not id's data's");
      assertJson(register("test_base_own").string, "3", "its base's id1");
      assertJson(register("test_base_dir").string, "4", "its directory's");

      cvar.cvarSet("test_base_id", "6");
      assertJson(
        localStorage.getItem("librequake_cvar_quoth/test_base_id"),
        "6",
        "saved under its base",
      );
      assertJson(localStorage.getItem("quake_cvar_test_base_id"), "2", "id's");
    });
  } finally {
    saveSetContent("static");
  }
});

Deno.test("a game directory's own config.cfg beats a saved one below it", async () => {
  await mount("shipped", { "config.cfg": "bind w impulse11\n" });

  const id1 = { quake_config: 'bind "w" "impulse 1"\n' };
  startup(id1, () => assertJson(bind("w"), "impulse11", "the mod's file"));
  startup(
    { ...id1, quake_config_shipped: 'bind "w" "impulse 5"\n' },
    () => assertJson(bind("w"), "impulse 5", "the player's for the mod"),
  );
});

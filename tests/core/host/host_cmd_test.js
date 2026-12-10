// host_cmd.ts: cheat arguments and vibrate.
import { assert, assertEqual, assertThrows } from "../../support/assert.js";
import { TD_MountBase } from "../../support/test_data.js";
import { host_state } from "../../../src/core/host/host_state.ts";
import { qcvm } from "../../../src/core/progs/progs_state.ts";
import { com_args_state } from "../../../src/core/common/com_args_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../../src/render/gl_rsurf.ts");
const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const consolejs = await import("../../../src/core/console/console.ts");
const zone = await import("../../../src/core/common/zone.ts");
const host_cmd = await import("../../../src/core/host/host_cmd.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const pak = await import("../../../src/core/pak/pak.ts");
const cvar = await import("../../../src/core/console/cvar.ts");
const host = await import("../../../src/core/host/host.ts");
const { game_client_state } = await import(
  "../../../src/core/game/game_client.ts"
);
const pr_edict = await import("../../../src/core/progs/pr_edict.ts");
const progs = await import("../../../src/core/progs/progs.ts");
const sv_main = await import("../../../src/core/server/sv_main.ts");
const model_mod = await import("../../../src/core/model/model.ts");
const server = await import("../../../src/core/server/server.ts");
const { SV_RATE_DEFAULT } = await import(
  "../../../src/core/common/protocol_defs.ts"
);
const client = await import("../../../src/core/client/client.ts");
const q = await import("../../../src/games/quake/quakedef.ts");
await import("../../../src/core/server/sv_phys.ts");
const demo = await import("../../../src/core/client/cl_demo.ts");
const { TC_InitClMain } = await import("../../support/client_bind.js");
await TC_InitClMain();
const { TC_BindClientHost } = await import("../../support/client_host_bind.js");
const cl_main = await import("../../../src/core/client/cl_main.ts");
TC_BindClientHost({
  CL_Disconnect: cl_main.CL_Disconnect,
  CL_EstablishConnection: cl_main.CL_EstablishConnection,
  CL_NextDemo: cl_main.CL_NextDemo,
  CL_StopPlayback: demo.CL_StopPlayback,
});
const { svc_setangle } = await import("../../../src/games/shared/protocol.ts");

// The 2021 re-release's `vibrate` command (docs/archive/rerelease-gaps.md 6i). It is
// a no-op: run from the command buffer with its argument, it prints nothing.
const printed = [];

common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
    ),
  () => {},
);

cmd.Cbuf_Init();

cmd.Cmd_Init();

zone.Memory_Init();

host_cmd.Host_InitCommands(quakeGame);

function exec(text) {
  printed.length = 0;
  cmd.Cbuf_AddText(text);
  cmd.Cbuf_Execute();
  return printed.join("");
}

Deno.test("vibrate with or without arguments prints nothing", () => {
  // Control: the capture sees an unregistered command's error
  assertEqual(
    exec("vibrate_not_a_command\n"),
    'Unknown command "vibrate_not_a_command"\n',
    "control",
  );

  // The form the re-release QuakeC uses (commented out in weapons.qc)
  assertEqual(
    exec("vibrate tactile/weapons/guncock.bnvib\n"),
    "",
    "with a .bnvib path",
  );
  assertEqual(exec("vibrate\n"), "", "without arguments");
  assertEqual(exec("vibrate 0.5 0.5 200\n"), "", "with numeric arguments");
});

// Ironwail's (johnfitz's) cheat command changes in host_cmd.c: "god" and
// "notarget" take an optional 0 or 1, "give a <n>" sets armour, and give
// updates currentammo so the status bar shows the new count.
common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
    ),
  () => {},
);

function output(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

zone.Memory_Init();

cmd.Cbuf_Init();

cmd.Cmd_Init();

host_cmd.Host_InitCommands(quakeGame);

Deno.test("god, notarget and give follow Ironwail on the base's start", async () => {
  const oldState = client.cls.state;
  try {
    await TD_MountBase();
    client.cls.state = client.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.client_t()];
    output(() => {
      pr_edict.PR_Init(quakeGame.progs);
      model_mod.Mod_Init();
      sv_main.SV_Init();
      cmd.Cmd_ExecuteString("map start", cmd.src_command);
    });
    assertEqual(server.sv.active, true, "map start ran");

    const c = server.svs.clients[0];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = progs.EDICT_NUM(1);
    // not a guest (Host_ClientIsGuest): guests get no cheats
    c.privileged = true;
    host_state.host_client = c;
    host_state.sv_player = c.edict;
    const v = c.edict.v;
    const run = (text) =>
      output(() => cmd.Cmd_ExecuteString(text, cmd.src_client));
    const has = (flag) => ((v.flags | 0) & flag) !== 0;

    v.flags = 0;
    run("god");
    assertEqual(has(server.FL_GODMODE), true, "god toggles on");
    run("god");
    assertEqual(has(server.FL_GODMODE), false, "god toggles off");
    run("god 1");
    run("god 1");
    assertEqual(has(server.FL_GODMODE), true, "god 1 stays on");
    run("god 0");
    assertEqual(has(server.FL_GODMODE), false, "god 0");
    assertEqual(
      run("god 1 2"),
      "god [value] : toggle god mode. values: 0 = off, 1 = on\n",
      "god usage",
    );

    run("god abc"); // Q_atof gives 0
    assertEqual(has(server.FL_GODMODE), false, "god abc is off");

    // id's deathmatch gate stays: an unprivileged player can't cheat
    const pr_global_struct = qcvm.pr_global_struct;
    const oldDeathmatch = pr_global_struct.deathmatch;
    try {
      pr_global_struct.deathmatch = 1;
      c.privileged = false;
      run("god 1");
      assertEqual(has(server.FL_GODMODE), false, "deathmatch blocks god");
    } finally {
      pr_global_struct.deathmatch = oldDeathmatch;
      c.privileged = true;
    }

    run("notarget 1");
    run("notarget 1");
    assertEqual(has(server.FL_NOTARGET), true, "notarget 1");
    run("notarget");
    assertEqual(has(server.FL_NOTARGET), false, "notarget toggles");
    run("notarget 0");
    assertEqual(has(server.FL_NOTARGET), false, "notarget 0 stays off");

    // give a: armour type follows the amount, replacing the old armour bit
    const armor = q.IT_ARMOR1 | q.IT_ARMOR2 | q.IT_ARMOR3;
    v.items = q.IT_SHOTGUN | q.IT_ARMOR3;
    run("give a 50");
    assertEqual(v.armorvalue, 50, "armour 50");
    assertEqual(Math.fround(v.armortype), Math.fround(0.3), "green");
    assertEqual(v.items & armor, q.IT_ARMOR1, "green bit only");
    assertEqual(v.items & q.IT_SHOTGUN, q.IT_SHOTGUN, "weapons kept");
    run("give a 100");
    assertEqual(v.items & armor, q.IT_ARMOR1, "100 is still green");
    run("give a 150");
    assertEqual(v.items & armor, q.IT_ARMOR2, "yellow");
    assertEqual(Math.fround(v.armortype), Math.fround(0.6), "yellow type");
    run("give a 151");
    assertEqual(v.items & armor, q.IT_ARMOR3, "151 is red");
    run("give a 200");
    assertEqual(v.items & armor, q.IT_ARMOR3, "red");
    assertEqual(Math.fround(v.armortype), Math.fround(0.8), "red type");
    run("give a -1");
    assertEqual(v.armorvalue, 200, "negative is ignored");

    // give updates currentammo for the weapon in hand
    v.weapon = q.IT_SHOTGUN;
    run("give s 42");
    assertEqual(v.currentammo, 42, "shells");
    v.weapon = q.IT_ROCKET_LAUNCHER;
    run("give r 7");
    assertEqual(v.currentammo, 7, "rockets");
    v.weapon = q.IT_LIGHTNING;
    run("give c 9");
    assertEqual(v.currentammo, 9, "cells");
    run("give n 11");
    assertEqual(v.currentammo, 9, "other ammo leaves currentammo");
  } finally {
    host_state.host_client = null;
    host.Host_ShutdownServer(false);
    client.cls.state = oldState;
  }
});

common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs.sprintf(fmt, ...args),
    ),
  () => {},
);

zone.Memory_Init();

cmd.Cbuf_Init();

cmd.Cmd_Init();

host_cmd.Host_InitCommands(quakeGame);

// a command that records its arguments
const ran = [];

cmd.Cmd_AddCommand(
  "zz_record",
  () => ran.push(cmd.Cmd_Args() === null ? "" : cmd.Cmd_Args()),
);

Deno.test("Host_ChatLine keeps MAXCMDLINE and strips the quote only when there is one (Ironwail)", () => {
  assertEqual(
    host_cmd.Host_ChatLine('me: "hello"', true),
    'me: "hello\n',
    "closing quote of a quoted message",
  );
  assertEqual(
    host_cmd.Host_ChatLine("me: hello", true),
    "me: hello\n",
    "no closing quote: last character kept",
  );
  assertEqual(
    host_cmd.Host_ChatLine('me: a"', false),
    'me: a"\n',
    "unquoted message keeps its quote",
  );
  assertEqual(
    host_cmd.Host_ChatLine("me: hi\r\n", false),
    "me: hi\n",
    "CR and LF",
  );
  const long = "me: " + "x".repeat(100);
  assertEqual(
    host_cmd.Host_ChatLine(long, false),
    long + "\n",
    "no 64-byte cut",
  );
  const tooLong = host_cmd.Host_ChatLine("x".repeat(400), false);
  assertEqual(tooLong.length, 255, "MAXCMDLINE - 1");
  assertEqual(tooLong.endsWith("\n"), true, "newline");
});

Deno.test("reconnect does nothing during demo playback (Baker, QuakeSpasm/Ironwail)", () => {
  const old = {
    demoplayback: client.cls.demoplayback,
    signon: client.cls.signon,
  };
  try {
    client.cls.demoplayback = true;
    client.cls.signon = 2;
    cmd.Cmd_ExecuteString("reconnect", cmd.src_command);
    assertEqual(client.cls.signon, 2, "signon kept");
  } finally {
    client.cls.demoplayback = old.demoplayback;
    client.cls.signon = old.signon;
  }
});

Deno.test("map with no argument prints usage instead of starting a server (Ironwail)", () => {
  const oldState = client.cls.state;
  try {
    client.cls.state = client.ca_disconnected;
    assertEqual(
      output(() => cmd.Cmd_ExecuteString("map", cmd.src_command)),
      "map <levelname>: start a new server\n",
      "usage",
    );
  } finally {
    client.cls.state = oldState;
  }
});

Deno.test("savegame: map strips .bsp, the comment has no newlines, a } in a string loads, and spawn sends v_angle", async () => {
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const oldState = client.cls.state;
  const store = new Map();
  const oldNavStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  let persistCalls = 0;
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: {
      persisted() {
        return Promise.resolve(false);
      },
      persist() {
        persistCalls++;
        return Promise.resolve(true);
      },
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        store.set(key, String(value));
      },
    },
  });

  try {
    await TD_MountBase();
    client.cls.state = client.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.client_t()];
    output(() => {
      pr_edict.PR_Init(quakeGame.progs);
      model_mod.Mod_Init();
      sv_main.SV_Init();
      cmd.Cmd_ExecuteString("map start.bsp", cmd.src_command);
    });
    assertEqual(server.sv.active, true, "map start.bsp ran");
    assertEqual(server.sv.name, "start", "sv.name");

    // a level name with a newline, and a } inside an edict's string
    client.cl.levelname = "two\nlines";
    const player = progs.EDICT_NUM(1);
    player.v.netname = pr_edict.ED_NewString("a } b");
    player.v.v_angle[0] = 30;
    player.v.v_angle[1] = 90;
    player.v.angles[0] = -10;
    player.v.angles[1] = 90;
    const before = server.sv.num_edicts;

    assertEqual(persistCalls, 0, "no persist request before a save");
    output(() => cmd.Cmd_ExecuteString("save t1", cmd.src_command));
    await new Promise((r) => setTimeout(r, 0));
    assertEqual(persistCalls, 1, "persist requested after the first save");
    const lines = store.get("quake_save_t1").split("\n");
    assertEqual(lines[1].startsWith("two_lines"), true, "comment: " + lines[1]);
    assertEqual(lines[2].length > 0, true, "spawn parms on the next line");

    client.cl.levelname = "";
    output(() => cmd.Cmd_ExecuteString("save t2", cmd.src_command));
    await new Promise((r) => setTimeout(r, 0));
    assertEqual(persistCalls, 1, "persist requested only once");
    assertEqual(
      store.get("quake_save_t2").split("\n")[1].startsWith("start_"),
      true,
      "map name fallback",
    );

    output(() => cmd.Cmd_ExecuteString("load t1", cmd.src_command));
    assertEqual(server.sv.loadgame, true, "loaded");
    assertEqual(server.sv.num_edicts, before, "every edict loaded");
    assertEqual(
      progs.PR_GetString(progs.EDICT_NUM(1).v.netname),
      "a } b",
      "netname",
    );

    // a broken file is a Host_Error, not a Sys_Error
    store.set(
      "quake_save_bad",
      store.get("quake_save_t1").replace(/\n\{\n/, "\nx\n"),
    );
    output(() =>
      assertThrows(
        () => cmd.Cmd_ExecuteString("load bad", cmd.src_command),
        /^Host_Error: First token isn't a brace/,
        "bad file",
      )
    );

    // spawn after a load sends the view angles, not the model's
    output(() => cmd.Cmd_ExecuteString("load t1", cmd.src_command));
    const c = server.svs.clients[0];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = progs.EDICT_NUM(1);
    c.netconnection = { connecttime: 0 };
    host_state.host_client = c;
    host_state.sv_player = c.edict;
    cmd.Cmd_ExecuteString("spawn", cmd.src_client);
    const bytes = Array.from(c.message.data.subarray(0, c.message.cursize))
      .join(",");
    const want = [svc_setangle, 21, 64, 0].join(","); // 30 and 90 degrees
    assertEqual(bytes.includes(want), true, "svc_setangle from v_angle");
  } finally {
    host_state.host_client = null;
    host.Host_ShutdownServer(false);
    client.cls.state = oldState;
    if (oldNavStorage === undefined) {
      delete navigator.storage;
    } else {
      Object.defineProperty(navigator, "storage", oldNavStorage);
    }
    if (oldStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    }
  }
});

Deno.test("load refuses a save whose missing map has an unsafe name, before any fetch", () => {
  const parms = new Array(16).fill("0").join("\n");
  const save = (map) => ["5", "comment", parms, "1", map, "0", ""].join("\n");
  try {
    localStorage.setItem("quake_save_evil", save("../../evil?x=1"));
    const out = exec("load evil\n");
    assertEqual(
      out.includes("Savegame has a bad map name: ../../evil?x=1\n"),
      true,
      out,
    );
    assertEqual(out.includes("Fetching"), false, "no fetch: " + out);
  } finally {
    localStorage.removeItem("quake_save_evil");
  }
});

Deno.test("a level change asks for the loading plaque while still signed on (sv_main.c SV_SendReconnect)", async () => {
  const old = { state: client.cls.state, signon: client.cls.signon };
  const oldClient = game_client_state.client;
  const plaques = [];
  try {
    await TD_MountBase();
    client.cls.state = client.ca_dedicated;
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.client_t()];
    output(() => {
      pr_edict.PR_Init(quakeGame.progs);
      model_mod.Mod_Init();
      sv_main.SV_Init();
      cmd.Cmd_ExecuteString("map start", cmd.src_command);
    });
    client.cls.state = client.ca_connected;
    client.cls.signon = 4;
    game_client_state.client = {
      beginLoadingPlaque: () => plaques.push(client.cls.signon),
    };
    output(() => sv_main.SV_SpawnServer("start"));
    assertEqual(JSON.stringify(plaques), "[4]", "asked during the spawn");
  } finally {
    game_client_state.client = oldClient;
    client.cls.state = old.state;
    client.cls.signon = old.signon;
    server.sv.active = false;
  }
});

Deno.test("game switches on Icaro's base without the registered version", async () => {
  await TD_MountBase();
  const argv = com_args_state.com_argv;
  const oldRegistered = com_args_state.registered;
  const switches = [];
  const { quakeContent } = await import("../../../src/games/quake/content.ts");
  try {
    common.COM_SetContent(quakeContent); // it has a registered version
    common.COM_InitArgv(["quake", "-game", "mygame"]);
    com_args_state.registered = new cvar.cvar_t("registered", "0");
    com_args_state.registered.value = 0;
    host_cmd.Host_SetGameSwitcher((dir) => switches.push(dir));
    assertEqual(pak.COM_BaseIsOwnData(), true, "not id's data");
    assertEqual(host_cmd.Host_GameSwitchRefusal(), null, "the Mods menu");
    printed.length = 0;
    cmd.Cmd_ExecuteString("game id1", cmd.src_command);
    await host_cmd.Host_GameSettled();
    assertEqual(printed.join(""), '"game" changed to "id1"\n', "printed");
    assertEqual(JSON.stringify(switches), "[null]", "switched");
  } finally {
    host_cmd.Host_SetGameSwitcher(null);
    common.COM_SetContent(null);
    com_args_state.registered = oldRegistered;
    common.COM_InitArgv(argv ?? []);
  }
});

Deno.test("rate sets a client's budget within the clamp (QW SV_Rate_f)", () => {
  const saved = host_state.host_client;
  const client = new server.client_t();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  host_state.host_client = client;
  try {
    assertEqual(client.rate, SV_RATE_DEFAULT, "default");
    for (
      const [text, rate] of [["2500", 2500], ["1", 500], ["9999999", 100000]]
    ) {
      cmd.Cmd_ExecuteString("rate " + text, cmd.src_client);
      assertEqual(client.rate, rate, "rate " + text);
    }
    assertEqual(client.message.cursize, 0, "setting it says nothing");
    cmd.Cmd_ExecuteString("rate", cmd.src_client);
    assert(client.message.cursize > 0, "asking is answered");
  } finally {
    host_state.host_client = saved;
  }
});

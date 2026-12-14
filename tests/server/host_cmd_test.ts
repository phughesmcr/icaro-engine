// host/commands/: cheat arguments and vibrate.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertThrows } from "../support/assert.ts";
import { TD_MountBase } from "../support/test_data.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { FL_GODMODE, FL_NOTARGET } from "../../src/sim/edict_constants.ts";
import { svUser } from "../../src/server/state.ts";

// Load the renderer's module cycle in its safe order.
await import("../../src/render/world_surfaces.ts");
const print = await import("../../src/console/print.ts");
const argsModule = await import("../../src/console/args.ts");
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const sprintf_ns = await import("../../src/console/sprintf.ts");
const zone = await import("../../src/console/memory_init.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { hostChatLine } = await import("../../src/host/commands/chat.ts");
const { hostSetGameSwitcher, hostGameSwitchRefusal, hostGameSettled } =
  await import("../../src/host/commands/game_switch.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");
const pak = await import("../../src/fs/game_files.ts");
const cvar_registry = await import(
  "../../src/console/cvar_registry.ts"
);
const cvar_ns = await import("../../src/console/cvar.ts");
await import("../../src/host/startup.ts");
const { hostShutdownServer } = await import("../../src/host/abort.ts");
const { gameClientState } = await import(
  "../../src/host/game_client.ts"
);
const pr_edict = await import("../../src/vm/edict.ts");
const progs = await import("../../src/vm/progs.ts");
const sv_main = await import("../../src/server/sv_main.ts");
const model_mod = await import("../../src/sim/model/load.ts");
const server = await import("../../src/server/state.ts");
const rules = await import("../../src/sim/rules_cvars.ts");
const { SV_RATE_DEFAULT } = await import(
  "../../src/net/protocol/protocol_defs.ts"
);
const client = await import("../../src/client/session.ts");
const client_host = await import("../../src/host/client_port.ts");
const q = await import("../../src/games/quake/constants.ts");
await import("../../src/server/sv_phys.ts");
const demo = await import("../../src/client/net/demo.ts");
const { TC_InitClMain } = await import("../support/client_bind.ts");
await TC_InitClMain();
const { TC_BindClientHost } = await import("../support/client_host_bind.ts");
const cl_main = await import("../../src/client/cl_main.ts");
TC_BindClientHost({
  clDisconnect: cl_main.clDisconnect,
  clEstablishConnection: cl_main.clEstablishConnection,
  clNextDemo: cl_main.clNextDemo,
  clStopPlayback: demo.clStopPlayback,
});
const { svc_setangle } = await import("../../src/games/shared/protocol.ts");
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

// The 2021 re-release's `vibrate` command (docs/archive/rerelease-gaps.md 6i). It is
// a no-op: run from the command buffer with its argument, it prints nothing.
const printed = [];

print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

cmd.cbufInit();

cmd.cmdInit();

zone.memoryInit();

hostInitCommands(quakeGame);

function exec(text) {
  printed.length = 0;
  cmd.cbufAddText(text);
  cmd.cbufExecute();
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
print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

function output(fn) {
  printed.length = 0;
  fn();
  return printed.join("");
}

zone.memoryInit();

cmd.cbufInit();

cmd.cmdInit();

hostInitCommands(quakeGame);

Deno.test("god, notarget and give follow Ironwail on the base's start", async () => {
  const oldState = client.cls.state;
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      sv_main.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    assertEqual(server.sv.active, true, "map start ran");

    const c = server.svs.clients[0];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = progs.prEdictNum(1);
    // not a guest (hostClientIsGuest): guests get no cheats
    c.privileged = true;
    svUser.svPlayer = c.edict;
    const v = c.edict.v;
    const run = (text) =>
      output(() =>
        cmd.cmdExecuteString(text, cmd_state.srcClient, { client: c })
      );
    const has = (flag) => ((v.flags | 0) & flag) !== 0;

    v.flags = 0;
    run("god");
    assertEqual(has(FL_GODMODE), true, "god toggles on");
    run("god");
    assertEqual(has(FL_GODMODE), false, "god toggles off");
    run("god 1");
    run("god 1");
    assertEqual(has(FL_GODMODE), true, "god 1 stays on");
    run("god 0");
    assertEqual(has(FL_GODMODE), false, "god 0");
    assertEqual(
      run("god 1 2"),
      "god [value] : toggle god mode. values: 0 = off, 1 = on\n",
      "god usage",
    );

    run("god abc"); // qAtof gives 0
    assertEqual(has(FL_GODMODE), false, "god abc is off");

    // id's deathmatch gate stays: an unprivileged player can't cheat
    const prGlobalStruct = qcvm.prGlobalStruct;
    const oldDeathmatch = prGlobalStruct.deathmatch;
    try {
      prGlobalStruct.deathmatch = 1;
      c.privileged = false;
      run("god 1");
      assertEqual(has(FL_GODMODE), false, "deathmatch blocks god");
    } finally {
      prGlobalStruct.deathmatch = oldDeathmatch;
      c.privileged = true;
    }

    run("notarget 1");
    run("notarget 1");
    assertEqual(has(FL_NOTARGET), true, "notarget 1");
    run("notarget");
    assertEqual(has(FL_NOTARGET), false, "notarget toggles");
    run("notarget 0");
    assertEqual(has(FL_NOTARGET), false, "notarget 0 stays off");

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
    hostShutdownServer(false);
    client.cls.state = oldState;
  }
});

print.conSetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : sprintf_ns.sprintf(fmt, ...args),
    ),
  () => {},
);

zone.memoryInit();

cmd.cbufInit();

cmd.cmdInit();

hostInitCommands(quakeGame);

// a command that records its arguments
const ran = [];

cmd.cmdAddCommand(
  "zz_record",
  () => ran.push(cmd.cmdArgs() === null ? "" : cmd.cmdArgs()),
);

Deno.test("Host_ChatLine keeps MAXCMDLINE and strips the quote only when there is one (Ironwail)", () => {
  assertEqual(
    hostChatLine('me: "hello"', true),
    'me: "hello\n',
    "closing quote of a quoted message",
  );
  assertEqual(
    hostChatLine("me: hello", true),
    "me: hello\n",
    "no closing quote: last character kept",
  );
  assertEqual(
    hostChatLine('me: a"', false),
    'me: a"\n',
    "unquoted message keeps its quote",
  );
  assertEqual(
    hostChatLine("me: hi\r\n", false),
    "me: hi\n",
    "CR and LF",
  );
  const long = "me: " + "x".repeat(100);
  assertEqual(
    hostChatLine(long, false),
    long + "\n",
    "no 64-byte cut",
  );
  const tooLong = hostChatLine("x".repeat(400), false);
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
    cmd.cmdExecuteString("reconnect", cmd_state.srcCommand);
    assertEqual(client.cls.signon, 2, "signon kept");
  } finally {
    client.cls.demoplayback = old.demoplayback;
    client.cls.signon = old.signon;
  }
});

Deno.test("map with no argument prints usage instead of starting a server (Ironwail)", () => {
  const oldState = client.cls.state;
  try {
    client.cls.state = client_host.ca_disconnected;
    assertEqual(
      output(() => cmd.cmdExecuteString("map", cmd_state.srcCommand)),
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
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      sv_main.svInit(null);
      cmd.cmdExecuteString("map start.bsp", cmd_state.srcCommand);
    });
    assertEqual(server.sv.active, true, "map start.bsp ran");
    assertEqual(server.sv.name, "start", "sv.name");

    // a level name with a newline, and a } inside an edict's string
    client.cl.levelname = "two\nlines";
    const player = progs.prEdictNum(1);
    player.v.netname = pr_edict.edNewString("a } b");
    player.v.v_angle[0] = 30;
    player.v.v_angle[1] = 90;
    player.v.angles[0] = -10;
    player.v.angles[1] = 90;
    const before = server.sv.numEdicts;

    assertEqual(persistCalls, 0, "no persist request before a save");
    output(() => cmd.cmdExecuteString("save t1", cmd_state.srcCommand));
    await new Promise((r) => setTimeout(r, 0));
    assertEqual(persistCalls, 1, "persist requested after the first save");
    const lines = store.get("quake_save_t1").split("\n");
    assertEqual(lines[1].startsWith("two_lines"), true, "comment: " + lines[1]);
    assertEqual(lines[2].length > 0, true, "spawn parms on the next line");

    client.cl.levelname = "";
    output(() => cmd.cmdExecuteString("save t2", cmd_state.srcCommand));
    await new Promise((r) => setTimeout(r, 0));
    assertEqual(persistCalls, 1, "persist requested only once");
    assertEqual(
      store.get("quake_save_t2").split("\n")[1].startsWith("start_"),
      true,
      "map name fallback",
    );

    output(() => cmd.cmdExecuteString("load t1", cmd_state.srcCommand));
    assertEqual(server.sv.loadgame, true, "loaded");
    assertEqual(server.sv.numEdicts, before, "every edict loaded");
    assertEqual(
      progs.prGetString(progs.prEdictNum(1).v.netname),
      "a } b",
      "netname",
    );

    // a broken file is a hostError, not a sysError
    store.set(
      "quake_save_bad",
      store.get("quake_save_t1").replace(/\n\{\n/, "\nx\n"),
    );
    output(() =>
      assertThrows(
        () => cmd.cmdExecuteString("load bad", cmd_state.srcCommand),
        /^Host_Error: First token isn't a brace/,
        "bad file",
      )
    );

    // spawn after a load sends the view angles, not the model's
    output(() => cmd.cmdExecuteString("load t1", cmd_state.srcCommand));
    const c = server.svs.clients[0];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = progs.prEdictNum(1);
    c.netconnection = { connecttime: 0 };
    svUser.svPlayer = c.edict;
    cmd.cmdExecuteString("spawn", cmd_state.srcClient, { client: c });
    const bytes = Array.from(c.message.data.subarray(0, c.message.cursize))
      .join(",");
    const want = [svc_setangle, 21, 64, 0].join(","); // 30 and 90 degrees
    assertEqual(bytes.includes(want), true, "svc_setangle from v_angle");
  } finally {
    hostShutdownServer(false);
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

// A hand-written 2021 rerelease (version 6) save of start: the game directory
// on the line after the version, a rerelease-only field (fired_weapon), a $
// string and a } inside a quoted value. Named .txt: .gitignore drops *.sav.
const KEX_SAVE = Deno.readTextFileSync(
  new URL("./fixtures/kex_v6_start_sav.txt", import.meta.url),
);

Deno.test("load reads a 2021 rerelease version 6 save, in LF or CRLF", async () => {
  const oldState = client.cls.state;
  const oldSkill = rules.skill.value;
  cvar_ns.cvarRegisterVariable(rules.skill); // hostInit's, so load can set it
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      sv_main.svInit(null);
    });
    for (
      const [label, text] of [
        ["LF", KEX_SAVE],
        ["CRLF", KEX_SAVE.replaceAll("\n", "\r\n")],
      ]
    ) {
      localStorage.setItem("quake_save_kex", text);
      server.sv.loadgame = false;
      const out = exec("load kex kex\n");
      assertEqual(out.includes("Savegame is version"), false, label + out);
      assertEqual(server.sv.active, true, label + ": map spawned");
      assertEqual(server.sv.loadgame, true, label + ": loaded");
      assertEqual(server.sv.name, "start", label + ": map name");
      assertEqual(server.sv.time, 12.5, label + ": time");
      assertEqual(server.sv.numEdicts, 2, label + ": world and player");
      assertEqual(rules.skill.value, 2, label + ": skill");
      assertEqual(
        server.sv.lightstyles[1],
        "mmnmmommommnonmmonqnmmo",
        label + ": light style",
      );
      assertEqual(
        progs.prGetString(progs.prEdictNum(1).v.netname),
        "kex } player",
        label + ": netname",
      );
      assertEqual(progs.prEdictNum(1).v.v_angle[0], 10, label + ": v_angle");
      assertEqual(
        server.svs.clients[0].spawnParms[2],
        4353,
        label + ": spawn parms after the game line",
      );
    }
  } finally {
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
    client.cls.state = oldState;
    cvar_ns.cvarSetValue("skill", oldSkill);
  }
});

Deno.test("load refuses a version 6 save of another game, and a wrong version under kex", () => {
  const kex = (game) => KEX_SAVE.replace(/^6\nid1\n/, "6\n" + game + "\n");
  try {
    localStorage.setItem("quake_save_kex", kex("mg1"));
    assertEqual(
      exec("load kex\n").includes(
        'Savegame is for game "mg1": switch with "game mg1", then load it\n',
      ),
      true,
      "another game",
    );
    localStorage.setItem("quake_save_kex", kex("../x"));
    assertEqual(
      exec("load kex\n").includes('ERROR: mod "../x" is not installed.\n'),
      true,
      "a name that can't be a game directory",
    );
    localStorage.setItem("quake_save_kex", kex("ID1"));
    assertEqual(
      exec("load kex\n").includes("Savegame is for game"),
      false,
      "id1 in any case is the running game",
    );
    // Ironwail: a wrong version is a Host_Error, except while autoloading
    const load = (text) => () =>
      cmd.cmdExecuteString(text, cmd_state.srcCommand);
    localStorage.setItem("quake_save_kex", KEX_SAVE.replace(/^6/, "7"));
    output(() =>
      assertThrows(
        load("load kex"),
        /^Host_Error: Savegame is version 7, not 5$/,
        "version 7",
      )
    );
    localStorage.setItem("quake_save_kex", KEX_SAVE.replace(/^6\nid1/, "5"));
    output(() =>
      assertThrows(
        load("load kex kex"),
        /^Host_Error: Savegame is version 5, not 6$/,
        "version 5 under kex",
      )
    );
  } finally {
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
  }
});

Deno.test("an autoload of a save of the wrong version prints an error and forgets the save", () => {
  try {
    localStorage.setItem("quake_save_kex", KEX_SAVE.replace(/^6/, "7"));
    server.sv.autoloading = true;
    server.sv.lastsave = "kex";
    printed.length = 0;
    cmd.cmdExecuteString("load kex", cmd_state.srcCommand);
    assertEqual(
      printed.join("").includes("ERROR: Savegame is version 7, not 5\n"),
      true,
      printed.join(""),
    );
    assertEqual(server.sv.lastsave, "", "invalidated");
  } finally {
    server.sv.autoloading = false;
    server.sv.lastsave = "";
    localStorage.removeItem("quake_save_kex");
  }
});

Deno.test("load clears the world, and clears and unlinks the map's edicts past the save's last one (Ironwail)", async () => {
  const oldState = client.cls.state;
  const oldSkill = rules.skill.value;
  cvar_ns.cvarRegisterVariable(rules.skill);
  const linked = (e) => e.area.prev !== null && e.area.prev !== e.area;
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated; // no local client connects
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      sv_main.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    // control: the load spawns the same map, which has more edicts than the
    // save's two, some of them linked
    const mapEdicts = server.sv.numEdicts;
    const leftovers = () => server.sv.edicts.slice(2, mapEdicts);
    assert(mapEdicts > 2, "start spawns more than the save's edicts");
    assert(leftovers().some(linked), "some are linked");
    assertEqual(progs.prEdictNum(0).v.solid, 4, "world solid (SOLID_BSP)");

    // a world that saved no solid, which only a cleared world keeps
    localStorage.setItem(
      "quake_save_kex",
      KEX_SAVE.replace('"solid" "4"\n', ""),
    );
    output(() => cmd.cmdExecuteString("load kex kex", cmd_state.srcCommand));
    assertEqual(server.sv.loadgame, true, "loaded");
    assertEqual(server.sv.numEdicts, 2, "world and player");
    assertEqual(progs.prEdictNum(0).v.solid, 0, "world cleared");
    assertEqual(
      progs.prGetString(progs.prEdictNum(0).v.classname),
      "worldspawn",
      "world parsed",
    );
    assertEqual(leftovers().length, mapEdicts - 2, "the same map spawned");
    for (const e of leftovers()) {
      assertEqual(linked(e), false, "edict " + e.index + " unlinked");
      assertEqual(e.v.classname, 0, "edict " + e.index + " cleared");
      assertEqual(e.v.solid, 0, "edict " + e.index + " solid");
    }

    // and one taken from past them again is zeroed whole, as Ironwail's
    // ED_Alloc does: what the map left outside its fields goes too
    const left = server.sv.edicts[2];
    left.baseline.modelindex = 5;
    left.baseline.origin[0] = 64;
    left.alpha = 3;
    left.sendinterval = true;
    const e = pr_edict.edAlloc();
    assertEqual(e, left, "the first leftover");
    assertEqual(e.baseline.modelindex, 0, "baseline model");
    assertEqual(e.baseline.origin[0], 0, "baseline origin");
    assertEqual(e.alpha, 0, "alpha");
    assertEqual(e.sendinterval, false, "sendinterval");
  } finally {
    localStorage.removeItem("quake_save_kex");
    hostShutdownServer(false);
    client.cls.state = oldState;
    cvar_ns.cvarSetValue("skill", oldSkill);
  }
});

Deno.test("load takes a version 6 save of the running game directories, joined by ;", async () => {
  const argv = comArgsState.comArgv;
  const { quakeContent } = await import("../../src/games/quake/content.ts");
  // an unsafe map name stops the load just after the header
  const save = (game) =>
    KEX_SAVE.replace(/^6\nid1\n/, "6\n" + game + "\n")
      .replace("\nstart\n", "\n../evil\n");
  const passes = (game) => {
    localStorage.setItem("quake_save_kex", save(game));
    const out = exec("load kex\n");
    if (out.includes("Savegame has a bad map name: ../evil\n")) return true;
    assertEqual(
      out.includes('Savegame is for game "' + game + '"'),
      true,
      game + ": " + out,
    );
    return false;
  };
  try {
    argsModule.comSetContent(quakeContent); // its mission packs
    argsModule.comInitArgv(["quake", "-game", "mg1"]);
    assertEqual(passes("mg1"), true, "mg1 running");
    assertEqual(passes("id1"), false, "id1 under mg1");
    argsModule.comInitArgv(["quake", "-hipnotic", "-game", "quoth"]);
    assertEqual(passes("hipnotic;quoth"), true, "a mission pack and a mod");
    assertEqual(passes("quoth"), false, "the mod alone");
  } finally {
    localStorage.removeItem("quake_save_kex");
    argsModule.comSetContent(null);
    argsModule.comInitArgv(argv ?? []);
  }
});

Deno.test("a level change asks for the loading plaque while still signed on (sv_main.c SV_SendReconnect)", async () => {
  const old = { state: client.cls.state, signon: client.cls.signon };
  const oldClient = gameClientState.client;
  const plaques = [];
  try {
    await TD_MountBase();
    client.cls.state = client_host.ca_dedicated;
    server.svs.maxclients = 1;
    server.svs.maxclientslimit = 1;
    server.svs.clients = [new server.Client()];
    output(() => {
      pr_edict.prInit(quakeGame.progs);
      model_mod.modInit();
      sv_main.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    client.cls.state = client_host.ca_connected;
    client.cls.signon = 4;
    gameClientState.client = {
      beginLoadingPlaque: () => plaques.push(client.cls.signon),
    };
    output(() => sv_main.svSpawnServer("start"));
    assertEqual(JSON.stringify(plaques), "[4]", "asked during the spawn");
  } finally {
    gameClientState.client = oldClient;
    client.cls.state = old.state;
    client.cls.signon = old.signon;
    server.sv.active = false;
  }
});

Deno.test("game switches on Icaro's base without the registered version", async () => {
  await TD_MountBase();
  const argv = comArgsState.comArgv;
  const oldRegistered = comArgsState.registered;
  const switches = [];
  const { quakeContent } = await import("../../src/games/quake/content.ts");
  try {
    argsModule.comSetContent(quakeContent); // it has a registered version
    argsModule.comInitArgv(["quake", "-game", "mygame"]);
    comArgsState.registered = new cvar_registry.Cvar("registered", "0");
    comArgsState.registered.value = 0;
    hostSetGameSwitcher((dir) => switches.push(dir));
    assertEqual(pak.comBaseIsOwnData(), true, "not id's data");
    assertEqual(hostGameSwitchRefusal(), null, "the Mods menu");
    printed.length = 0;
    cmd.cmdExecuteString("game id1", cmd_state.srcCommand);
    await hostGameSettled();
    assertEqual(printed.join(""), '"game" changed to "id1"\n', "printed");
    assertEqual(JSON.stringify(switches), "[[]]", "switched");
  } finally {
    hostSetGameSwitcher(null);
    argsModule.comSetContent(null);
    comArgsState.registered = oldRegistered;
    argsModule.comInitArgv(argv ?? []);
  }
});

Deno.test("rate sets a client's budget within the clamp (QW SV_Rate_f)", () => {
  const client = new server.Client();
  client.message.data = client.msgbuf;
  client.message.maxsize = client.msgbuf.length;
  assertEqual(client.rate, SV_RATE_DEFAULT, "default");
  for (
    const [text, rate] of [["2500", 2500], ["1", 500], ["9999999", 100000]]
  ) {
    cmd.cmdExecuteString("rate " + text, cmd_state.srcClient, { client });
    assertEqual(client.rate, rate, "rate " + text);
  }
  assertEqual(client.message.cursize, 0, "setting it says nothing");
  cmd.cmdExecuteString("rate", cmd_state.srcClient, { client });
  assert(client.message.cursize > 0, "asking is answered");
});

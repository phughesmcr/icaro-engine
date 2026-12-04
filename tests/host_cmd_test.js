// host_cmd.ts: cheat arguments and vibrate.
import { assertEqual } from "./assert.js";
import { TD_MountBase } from "./test_data.js";
import { host_state } from "../src/core/host_state.ts";
import { qcvm } from "../src/core/progs_state.ts";

// Load the renderer's module cycle in its safe order.
await import("../src/render/gl_rsurf.ts");
const common = await import("../src/core/common.ts");
const cmd = await import("../src/core/cmd.ts");
const consolejs = await import("../src/core/console.ts");
const zone = await import("../src/core/zone.ts");
const host_cmd = await import("../src/core/host_cmd.ts");
const { quakeGame } = await import("../src/games/quake/game.ts");
await import("../src/core/pak.ts");
const host = await import("../src/core/host.ts");
const pr_edict = await import("../src/core/pr_edict.ts");
const progs = await import("../src/core/progs.ts");
const sv_main = await import("../src/core/server/sv_main.ts");
const sv_phys = await import("../src/core/server/sv_phys.ts");
const gl_model = await import("../src/core/gl_model.ts");
const server = await import("../src/core/server/server.ts");
const client = await import("../src/core/client/client.ts");
const q = await import("../src/games/quake/quakedef.ts");

// The 2021 re-release's `vibrate` command (docs/rerelease-gaps.md 6i). It is
// a no-op: run from the command buffer with its argument, it prints nothing.
const printed = [];

common.Con_SetPrintFunctions(
  (fmt, ...args) =>
    printed.push(
      args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args),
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

Deno.test("6i: vibrate is a registered command", () => {
  assertEqual(cmd.Cmd_Exists("vibrate"), true, "Cmd_Exists");
});

Deno.test("6i: vibrate with or without arguments prints nothing", () => {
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
      args.length === 0 ? String(fmt) : consolejs._sprintf(fmt, ...args),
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
      gl_model.Mod_Init();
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
    assertEqual(has(sv_phys.FL_GODMODE), true, "god toggles on");
    run("god");
    assertEqual(has(sv_phys.FL_GODMODE), false, "god toggles off");
    run("god 1");
    run("god 1");
    assertEqual(has(sv_phys.FL_GODMODE), true, "god 1 stays on");
    run("god 0");
    assertEqual(has(sv_phys.FL_GODMODE), false, "god 0");
    assertEqual(
      run("god 1 2"),
      "god [value] : toggle god mode. values: 0 = off, 1 = on\n",
      "god usage",
    );

    run("god abc"); // Q_atof gives 0
    assertEqual(has(sv_phys.FL_GODMODE), false, "god abc is off");

    // id's deathmatch gate stays: an unprivileged player can't cheat
    const pr_global_struct = qcvm.pr_global_struct;
    const oldDeathmatch = pr_global_struct.deathmatch;
    try {
      pr_global_struct.deathmatch = 1;
      c.privileged = false;
      run("god 1");
      assertEqual(has(sv_phys.FL_GODMODE), false, "deathmatch blocks god");
    } finally {
      pr_global_struct.deathmatch = oldDeathmatch;
      c.privileged = true;
    }

    run("notarget 1");
    run("notarget 1");
    assertEqual(has(sv_phys.FL_NOTARGET), true, "notarget 1");
    run("notarget");
    assertEqual(has(sv_phys.FL_NOTARGET), false, "notarget toggles");
    run("notarget 0");
    assertEqual(has(sv_phys.FL_NOTARGET), false, "notarget 0 stays off");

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

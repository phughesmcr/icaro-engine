// host/ and server/commands/cheats.ts: cheat command arguments.

import { assertEqual, assertExists } from "../../support/assert.ts";
import { TD_MountBase } from "../../support/test_data.ts";
import { qcvm } from "../../../src/vm/progs.ts";
import { FL_GODMODE, FL_NOTARGET } from "../../../src/sim/edict_constants.ts";
import { svUser } from "../../../src/server/state.ts";
import "../../support/host_commands_client.ts";
import { output } from "../../support/host_commands.ts";

const cmd = await import("../../../src/console/cmd.ts");
const cmd_state = await import("../../../src/console/cmd_state.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const { hostShutdownServer } = await import("../../../src/host/abort.ts");
const pr_edict = await import("../../../src/vm/progs_init.ts");
const edict_mem = await import("../../../src/vm/edict_mem.ts");
const server_init = await import("../../../src/server/server_init.ts");
const model_mod = await import("../../../src/sim/model/load.ts");
const server = await import("../../../src/server/state.ts");
const client = await import("../../../src/client/session.ts");
const client_host = await import("../../../src/host/client_port.ts");
const q = await import("../../../src/games/quake/constants.ts");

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
      server_init.svInit(null);
      cmd.cmdExecuteString("map start", cmd_state.srcCommand);
    });
    assertEqual(server.sv.active, true, "map start ran");

    const c = server.svs.clients[0];
    c.message.data = c.msgbuf;
    c.message.maxsize = c.msgbuf.length;
    c.message.allowoverflow = true;
    c.edict = edict_mem.prEdictNum(1);
    // not a guest (hostClientIsGuest): guests get no cheats
    c.privileged = true;
    svUser.svPlayer = c.edict;
    const v = c.edict.v;
    const run = (text: string) =>
      output(() =>
        cmd.cmdExecuteString(text, cmd_state.srcClient, { client: c })
      );
    const has = (flag: number) => ((v.flags | 0) & flag) !== 0;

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
    assertExists(prGlobalStruct);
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
    assertEqual(
      run("notarget 1 2"),
      "notarget [value] : toggle notarget mode. values: 0 = off, 1 = on\n",
      "notarget usage",
    );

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

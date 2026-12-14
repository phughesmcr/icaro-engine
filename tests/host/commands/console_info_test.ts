// host/commands/console_info.ts: version, flush, mcache, games, mods, maps,
// mapname, randmap and path, against QuakeSpasm and Ironwail host_cmd.c and
// common.c (F8 and F13 of docs/archive/fidelity-baseline-2026-12.md), over
// synthetic game directories.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../../support/assert.ts";
import { output } from "../../support/host_commands.ts";
import { gamedata, run } from "../../support/game_dirs.ts";

const cmd = await import("../../../src/console/cmd.ts");
const pak = await import("../../../src/fs/game_files.ts");
const server = await import("../../../src/server/state.ts");
const client = await import("../../../src/client/session.ts");
const { TC_BindClientHost } = await import("../../support/client_host_bind.ts");

Deno.test("version, flush and mcache are registered as in C", () => {
  for (
    const name of [
      "version",
      "flush",
      "mcache",
      "viewmodel",
      "viewframe",
      "viewnext",
      "viewprev",
    ]
  ) {
    assertEqual(cmd.cmdExists(name), true, name + " registered");
  }

  assertEqual(
    output(() => cmd.cmdExecuteString("version")),
    "Version 1.09\n",
    "Host_Version_f",
  );
  if (
    output(() => cmd.cmdExecuteString("mcache")).startsWith(
      "Cached models:\n",
    ) !== true
  ) {
    throw new Error("mcache runs Mod_Print");
  }
  cmd.cmdExecuteString("flush"); // flush does nothing, and must not throw
});

Deno.test("maps lists the added paks' and loose maps, not id1's (Host_Maps_f)", () => {
  assertEqual(
    run("maps"),
    "   alpha\n   loose\n   zeta\n3 maps\n",
    "no id1 maps, item models or subdirectories",
  );
  assertEqual(
    run("maps ET"),
    '   zeta\n1 map containing "ET"\n',
    "substring, in any case",
  );
  assertEqual(
    run("maps nosuch"),
    'no maps found containing "nosuch"\n',
    "none",
  );
});

Deno.test("a loose map named like an id1 pak map is listed", async () => {
  const path = gamedata + "/mymod/maps/start.bsp";
  await Deno.writeFile(path, new Uint8Array(8));
  try {
    assertEqual(run("maps start"), '   start\n1 map containing "start"\n', "");
  } finally {
    await Deno.remove(path);
  }
});

// QuakeSpasm host_cmd.c Modlist_Init: any directory, with or without paks
Deno.test("mods and games list the game directories (Host_Mods_f)", () => {
  const expected = "   empty\n   mymod\n   other\n3 mods\n";
  assertEqual(run("mods"), expected, "mods");
  assertEqual(run("games"), expected, "games is an alias");
  assertEqual(run("mods oth"), '   other\n1 mod containing "oth"\n', "substr");
  try {
    // the browser's: a pak0.pak the player added
    pak.comSetUserPaks(
      new Map([[
        gamedata.toLowerCase() + "/imported/pak0.pak",
        new Blob([]),
      ]]),
    );
    assertEqual(
      run("mods impo"),
      '   imported\n1 mod containing "impo"\n',
      "stored pak",
    );
  } finally {
    pak.comSetUserPaks(new Map());
  }
});

Deno.test("mapname prints the server's or the client's map (Host_Mapname_f)", () => {
  const { active, name } = server.sv;
  const { state } = client.cls;
  const { worldmodel } = client.cl;
  try {
    server.sv.active = false;
    assertEqual(run("mapname"), "no map loaded\n", "nothing running");

    server.sv.active = true;
    server.sv.name = "alpha";
    assertEqual(run("mapname"), '"mapname" is "alpha"\n', "server");

    server.sv.active = false;
    client.cls.state = 2; // ca_connected
    client.cl.worldmodel = { name: "maps/zeta.bsp" };
    const unbind = TC_BindClientHost();
    try {
      assertEqual(run("mapname"), '"mapname" is "zeta"\n', "client");
    } finally {
      unbind();
    }
  } finally {
    server.sv.active = active;
    server.sv.name = name;
    client.cls.state = state;
    client.cl.worldmodel = worldmodel;
  }
});

Deno.test("randmap starts one of the listed maps (Host_Randmap_f)", () => {
  const random = Math.random;
  try {
    Math.random = () => 0.99;
    assertEqual(run("randmap"), "Starting map zeta...\n", "the last of three");
    assertEqual(cmd.cbufIsEmpty(), false, "map command queued");
  } finally {
    Math.random = random;
    cmd.cbufInit(); // drop the queued "map zeta"
  }
});

Deno.test("path prints each game directory above its paks, first searched first (COM_Path_f)", () => {
  assertEqual(
    run("path"),
    [
      "Current search path:",
      gamedata + "/mymod/",
      gamedata + "/mymod/pak0.pak (4 files)",
      gamedata + "/id1/",
      gamedata + "/id1/pak0.pak (2 files)",
      "",
    ].join("\n"),
    "path",
  );
});

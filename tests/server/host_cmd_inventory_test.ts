// Port-inventory gaps G5 (crosshair cvar), G8 (sv_* server flag), G9
// (version, flush, mcache and viewthing commands) and G10 (serverprofile)
// against WinQuake's view.c, sv_phys.c, sv_user.c, host_cmd.c, zone.c and
// host.c.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assertEqual } from "../support/assert.ts";
import { serverState } from "../support/server_state.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
const argsModule = await import("../../src/console/args.ts");
const print = await import("../../src/console/print.ts");
const { quakeContent } = await import("../../src/games/quake/content.ts");
argsModule.comSetContent(quakeContent);
const cmd = await import("../../src/console/cmd.ts");
const cmd_state = await import("../../src/console/cmd_state.ts");
const cvar = await import("../../src/console/cvar.ts");
const cvar_registry = await import(
  "../../src/console/cvar_registry.ts"
);
const progs = await import("../../src/vm/progs.ts");
const server = await import("../../src/server/state.ts");
const client = await import("../../src/client/session.ts");
const zone = await import("../../src/console/memory_init.ts");
await import("../../src/client/view/view.ts");
const sv_phys = await import("../../src/server/sv_phys.ts");
const phys_cvars = await import("../../src/sim/phys_cvars.ts");
const types_mod = await import("../../src/sim/model/types.ts");
const shared_mod = await import("../../src/sim/model/known.ts");
await import("../../src/host/startup.ts");
const { host_speeds } = await import("../../src/host/frame_cvars.ts");
const { hostFrame } = await import("../../src/host/frame.ts");
const { serverprofile } = await import("../../src/sim/rules_cvars.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { hostSetGameSwitcher, hostGameSwitchRefusal, hostGameSettled } =
  await import("../../src/host/commands/game_switch.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");

// Collects conPrintf output, formatted the way console.ts does
const printed = [];
const sprintf_ns = await import("../../src/console/sprintf.ts");
const { TC_BindClientHost } = await import("../support/client_host_bind.ts");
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

cmd.cbufInit();
cmd.cmdInit();
zone.memoryInit();
hostInitCommands(quakeGame);

Deno.test("sv_gravity, sv_friction and sv_maxspeed are server cvars and announce changes", () => {
  const announced = [];
  const vars = [
    phys_cvars.sv_gravity,
    sv_phys.sv_friction,
    sv_phys.sv_maxspeed,
  ];
  const old = vars.map((v) => v.string);
  try {
    for (const v of vars) {
      assertEqual(v.server, true, v.name + " server flag");
      if (cvar.cvarFindVar(v.name) === null) cvar.cvarRegisterVariable(v);
    }

    cvar.cvarSetServerBroadcast((msg) => announced.push(msg));
    cvar.cvarSet("sv_gravity", "200");
    cvar.cvarSet("sv_gravity", "200"); // unchanged: no second message
    assertEqual(
      announced.join(""),
      '"sv_gravity" changed to "200"\n',
      "cvar.c Cvar_Set broadcast",
    );
  } finally {
    cvar.cvarSetServerBroadcast(null);
    vars.forEach((v, i) => cvar.cvarSet(v.name, old[i]));
  }
});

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

Deno.test("the view* commands step a viewthing through its model frames", () => {
  const oldProgsSV = serverState.sv;
  const oldStrings = qcvm.prStringsData;
  const oldNumEdicts = server.sv.numEdicts;
  const oldPrecache = client.cl.modelPrecache[3];
  // the commands read cl.modelPrecache through the ClientHost
  const unbind = TC_BindClientHost();
  try {
    // no edicts: C prints a message and does nothing
    server.sv.numEdicts = 0;
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "No viewthing on map\n",
      "no viewthing",
    );

    progs.prSetStringsData(new TextEncoder().encode("\0player\0viewthing\0"));
    const edicts = [{ v: { classname: 1 } }, {
      v: { classname: 8, modelindex: 3, frame: 0 },
    }];
    serverState.sv = { edicts: edicts, maxEdicts: 2 };
    server.sv.numEdicts = 2;
    const frames = ["stand1", "stand2", "run1"].map((name) => ({ name: name }));
    client.cl.modelPrecache[3] = {
      type: types_mod.mod_alias,
      numframes: 3,
      cache: { data: { frames: frames } },
    };
    const thing = edicts[1];

    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "frame 1: stand2\n",
      "viewnext",
    );
    output(() => cmd.cmdExecuteString("viewnext"));
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "frame 2: run1\n",
      "viewnext stops at the last frame",
    );
    cmd.cmdExecuteString("viewframe 0");
    assertEqual(thing.v.frame, 0, "viewframe sets the frame");
    cmd.cmdExecuteString("viewframe 9");
    assertEqual(thing.v.frame, 2, "viewframe clamps to numframes - 1");
    cmd.cmdExecuteString("viewframe 0");
    assertEqual(
      output(() => cmd.cmdExecuteString("viewprev")),
      "frame 0: stand1\n",
      "viewprev stops at frame 0",
    );

    // viewmodel: an unknown model leaves the viewthing alone
    thing.v.frame = 1;
    assertEqual(
      output(() => cmd.cmdExecuteString("viewmodel progs/nosuch.mdl")),
      "Can't load progs/nosuch.mdl\n",
      "viewmodel with a missing model",
    );
    assertEqual(thing.v.frame, 1, "frame unchanged on failure");

    // viewmodel: swaps the viewthing's precache slot and resets its frame
    const mdl = shared_mod.modFindName("progs/viewtest.mdl");
    mdl.needload = false;
    mdl.type = types_mod.mod_alias;
    mdl.numframes = 2;
    mdl.cache.data = { frames: [{ name: "pose1" }, { name: "pose2" }] };
    cmd.cmdExecuteString("viewmodel progs/viewtest.mdl");
    assertEqual(
      client.cl.modelPrecache[3],
      mdl,
      "model_precache[ modelindex ] is the new model",
    );
    assertEqual(thing.v.frame, 0, "frame reset to 0");
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "frame 1: pose2\n",
      "steps the new model",
    );

    // a brush model has no alias frames: the frame moves, no name is printed
    client.cl.modelPrecache[3] = {
      type: 0,
      numframes: 2,
      cache: { data: null },
    };
    assertEqual(
      output(() => cmd.cmdExecuteString("viewnext")),
      "",
      "no frame name for a brush model",
    );
    assertEqual(thing.v.frame, 1, "frame still steps");
  } finally {
    serverState.sv = oldProgsSV;
    progs.prSetStringsData(oldStrings);
    server.sv.numEdicts = oldNumEdicts;
    client.cl.modelPrecache[3] = oldPrecache;
    unbind();
  }
});

Deno.test("host_speeds prints the frame timings each frame (host.c _Host_Frame)", () => {
  if (cvar.cvarFindVar("host_speeds") === null) {
    cvar.cvarRegisterVariable(host_speeds);
  }
  try {
    // 0.1 s frames pass _Host_FilterTime, so each call runs a whole frame
    cvar.cvarSet("host_speeds", "0");
    // the first frame may print "Using renderer/network isolation."
    output(() => hostFrame(0.1));
    assertEqual(output(() => hostFrame(0.1)), "", "off: nothing printed");

    cvar.cvarSet("host_speeds", "1");
    const lines = output(() => {
      hostFrame(0.1);
      hostFrame(0.1);
    }).split("\n");
    assertEqual(lines.length, 3, "one line per frame");
    for (const line of lines.slice(0, 2)) {
      if (
        // %3i is a least width: the first line counts from time 0, so it is
        // as wide as the run is long
        /^[ \d]{2,}\d tot [ \d]{2,}\d server [ \d]{2,}\d gfx [ \d]{2,}\d snd$/
          .test(
            line,
          ) !== true
      ) {
        throw new Error(
          '"%3i tot %3i server %3i gfx %3i snd", got ' + JSON.stringify(line),
        );
      }
    }
  } finally {
    cvar.cvarSet("host_speeds", "0");
  }
});

Deno.test("serverprofile prints the average frame time every 1000 frames", () => {
  if (cvar.cvarFindVar("serverprofile") === null) {
    cvar.cvarRegisterVariable(serverprofile);
  }
  try {
    cvar.cvarSet("serverprofile", "1");
    const out = output(() => {
      for (let i = 0; i < 1000; i++) hostFrame(0);
    });
    if (/^serverprofile: {2}0 clients +\d+ msec\n$/.test(out) !== true) {
      throw new Error("host.c Host_Frame report, got " + JSON.stringify(out));
    }
  } finally {
    cvar.cvarSet("serverprofile", "0");
  }
});

// F8 and F13 (docs/archive/fidelity-baseline-2026-12.md): game, games, mods,
// maps, mapname, randmap and path, against QuakeSpasm and Ironwail host_cmd.c
// and common.c. The game data is synthetic: <dir>/id1, two mod directories and
// one without a pak0.pak.

const pak = await import("../../src/fs/game_files.ts");
const { comArgsState } = await import(
  "../../src/console/args_state.ts"
);
await import("../support/model_bind.ts");
await import("../support/server_calls.ts");

// A pak of [name, length] entries, all zeros
function makePak(entries) {
  const dirofs = 12 + entries.reduce((sum, [, len]) => sum + len, 0);
  const bytes = new Uint8Array(dirofs + 64 * entries.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x50, 0x41, 0x43, 0x4B], 0); // 'PACK'
  view.setInt32(4, dirofs, true);
  view.setInt32(8, 64 * entries.length, true);
  let filepos = 12;
  entries.forEach(([name, len], i) => {
    const entry = dirofs + 64 * i;
    bytes.set(new TextEncoder().encode(name), entry);
    view.setInt32(entry + 56, filepos, true);
    view.setInt32(entry + 60, len, true);
    filepos += len;
  });
  return bytes;
}

const MAP = 40000; // over ExtraMaps_Init's 32k
const modified = comArgsState.comModified;
const gamedata = await Deno.makeTempDir();
for (const dir of ["id1", "mymod/maps", "other", "empty", "music"]) {
  await Deno.mkdir(gamedata + "/" + dir, { recursive: true });
}
await Deno.writeFile(
  gamedata + "/id1/pak0.pak",
  makePak([["maps/start.bsp", MAP], ["maps/e1m1.bsp", MAP]]),
);
await Deno.writeFile(
  gamedata + "/mymod/pak0.pak",
  makePak([
    ["maps/zeta.bsp", MAP],
    ["maps/alpha.bsp", MAP],
    ["maps/b_box.bsp", 100],
    ["maps/test/hidden.bsp", MAP],
  ]),
);
await Deno.writeFile(gamedata + "/other/PAK0.PAK", makePak([["a.txt", 1]]));
await Deno.writeFile(gamedata + "/music/pak0.pak", makePak([["a.txt", 1]]));
await Deno.writeFile(gamedata + "/mymod/maps/loose.bsp", new Uint8Array(8));
await pak.comAddPakSequence(gamedata + "/id1/pak0.pak");
await pak.comAddPakSequence(gamedata + "/mymod/pak0.pak");
pak.comSetLooseFileBasePaths([gamedata + "/mymod/", gamedata + "/id1/"]);
comArgsState.comModified = modified; // test paks are not id's pak0

const run = (text) =>
  output(() => cmd.cmdExecuteString(text, cmd_state.srcCommand));

/** Runs fn with `-game mymod` on the command line and `registered` set */
async function withGame(registered, fn) {
  const argv = comArgsState.comArgv;
  const oldRegistered = comArgsState.registered;
  const switches = [];
  argsModule.comInitArgv(["quake", "-game", "mymod"]);
  comArgsState.registered = new cvar_registry.Cvar("registered", registered);
  comArgsState.registered.value = Number(registered);
  hostSetGameSwitcher((dirs) => switches.push(dirs));
  try {
    await fn(switches);
  } finally {
    hostSetGameSwitcher(null);
    comArgsState.registered = oldRegistered;
    argsModule.comInitArgv(argv ?? []);
  }
}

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

Deno.test("game with no argument prints the current game (COM_Game_f)", async () => {
  await withGame("1", () => {
    assertEqual(run("game"), '"game" is "mymod"\n', "-game");
    argsModule.comInitArgv(["quake"]);
    assertEqual(run("game"), '"game" is "id1"\n', "no game directory");
  });
});

Deno.test("game needs no registered version when the content has none", async () => {
  await withGame("0", () => {
    const shareware = "Mods need the registered version.";
    assertEqual(hostGameSwitchRefusal(), shareware, "Quake's");
    try {
      argsModule.comSetContent({ ...quakeContent, registeredPic: null });
      assertEqual(hostGameSwitchRefusal(), null, "no picture");
    } finally {
      argsModule.comSetContent(quakeContent);
    }
  });
});

Deno.test("game refuses shareware, paths, missing directories and the current game, not a directory without paks", async () => {
  await withGame("0", (switches) => {
    assertEqual(
      run("game other"),
      "You must have the registered version to use modified games\n",
      "shareware",
    );
    assertEqual(switches.length, 0, "no switch");
  });

  await withGame("1", async (switches) => {
    const refused = async (command, message) => {
      printed.length = 0;
      cmd.cmdExecuteString(command, cmd_state.srcCommand);
      await hostGameSettled();
      assertEqual(printed.join(""), message, command);
      assertEqual(switches.length, 0, command + ": no switch");
    };
    const path = "gamedir should be a single directory name, not a path\n";
    await refused("game ../other", path);
    await refused("game a/b", path);
    await refused('game ""', path);
    await refused("game nosuch", 'No such game directory "nosuch"\n');
    await refused("game music", 'No such game directory "music"\n');
    await refused("game a;b", 'No such game directory "a;b"\n');
    await refused("game MyMod", '"game" is already "mymod"\n');
    await refused("game other -nope", 'No such game directory "nope"\n');
    await refused("gamedir mymod", '"game" is already "mymod"\n');

    // Quakespasm-Spiked comAddGameDirectory: a directory needs no pak
    cmd.cmdExecuteString("game empty", cmd_state.srcCommand);
    await hostGameSettled();
    assertEqual(switches.length, 1, "game empty switches");
  });
});

Deno.test("game switches to a directory with a pak0.pak, and back to id1", async () => {
  await withGame("1", async (switches) => {
    for (const dir of ["other", "id1"]) {
      printed.length = 0;
      cmd.cmdExecuteString("game " + dir, cmd_state.srcCommand);
      await hostGameSettled();
      assertEqual(printed.join(""), `"game" changed to "${dir}"\n`, dir);
    }
    assertEqual(
      JSON.stringify(switches),
      '[["other"],[]]',
      "id1 is no game directory",
    );
  });
});

Deno.test("a client or a remote server's stuffcmd can't run game", async () => {
  await withGame("1", async (switches) => {
    cmd.cbufAddServerText("game other\ngame id1;randmap\n");
    cmd.cbufExecute();
    cmd.cmdExecuteString("game other", cmd_state.srcClient);
    await hostGameSettled();
    assertEqual(switches.length, 0, "refused");
    for (
      const name of [
        "game",
        "games",
        "mods",
        "maps",
        "mapname",
        "randmap",
        "path",
      ]
    ) {
      assertEqual(cmd.cmdExists(name), true, name + " registered");
      assertEqual(cmd.cmdServerMayRun(name), false, name + " not SERVER_OK");
    }

    // the same line from the player's own command buffer does run
    cmd.cbufAddText("game other\n");
    cmd.cbufExecute();
    await hostGameSettled();
    assertEqual(JSON.stringify(switches), '[["other"]]', "the player's own");
  });
});

Deno.test("game takes mission packs first, then directories in order (QSS)", async () => {
  await withGame("1", async (switches) => {
    printed.length = 0;
    cmd.cmdExecuteString("game other empty -mymod id1", cmd_state.srcCommand);
    await hostGameSettled();
    assertEqual(printed.join(""), '"game" changed to "mymod;other;empty"\n');
    assertEqual(
      JSON.stringify(switches),
      '[["mymod","other","empty"]]',
      "dirs",
    );
  });
});

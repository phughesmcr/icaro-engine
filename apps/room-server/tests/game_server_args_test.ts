import { assertEqual } from "../../../tests/support/assert.ts";
import { required } from "../../../tests/support/required.ts";
import { ROOM_MAX_PLAYERS } from "../../../src/platform/player_limits.ts";
import { comArgsState } from "../../../src/console/args_state.ts";
import {
  quakeArgsState,
  quakeContent,
} from "../../../src/games/quake/content.ts";
// game_server.ts command line: -rogue / -hipnotic / -quoth / -game parsing
// and the game directories they add (common.c COM_InitFilesystem).

const {
  createConfig,
  gameArgv,
  Room_RegisterRuleCvars,
  parseArgs,
  Room_ApplyGameSettings,
  gameDirectories,
  configError,
} = await import("../game_server.ts");
const common = await import("../../../src/console/args.ts");
common.comSetContent(quakeContent);
const { DEFAULT_MAX_PLAYERS, Room_IsRogue } = await import(
  "../../../src/games/shared/room_config.ts"
);
const { GD_BaseGameDirectory, GD_GameBaseDirectory, GD_ICARO_DIR } =
  await import(
    "../../../src/platform/deno/game_data.ts"
  );

// The directories Host_Init_Server mounts for args, after id1
function dirsFor(pakPath: string, args: readonly string[]): string {
  return gameDirectories(
    pakPath,
    common.comGameDirArgs(gameArgv(parseArgs(args, createConfig()))),
  ).join();
}

Deno.test("-map takes several maps to play in turn, but not in co-op", () => {
  const config = (...args: string[]) => parseArgs(args, createConfig());
  assertEqual(config("-map", "dm1, dm2,dm3").maps.join("|"), "dm1|dm2|dm3");
  assertEqual(configError(config("-map", "dm1,dm2")), null);
  assertEqual(configError(config("-map", "e1m1", "-coop", "1")), null);
  for (
    const bad of [
      config("-map", "dm1,,dm2"),
      config("-map", "dm1,"),
      config("-map", "e1m1,e1m2", "-coop", "1"),
    ]
  ) {
    assertEqual(configError(bad)?.startsWith("-map "), true, bad.maps.join());
  }
});

Deno.test("parseArgs collects -rogue, -hipnotic and -quoth alongside other flags", () => {
  const config = parseArgs([
    "-port",
    "4500",
    "-rogue",
    "-pak",
    "data/pak0.pak",
    "-hipnotic",
    "-quoth",
    "-map",
    "start",
  ], createConfig());
  assertEqual(
    config.gameFlags.join(),
    "-rogue,-hipnotic,-quoth",
    "game flags in order",
  );
  assertEqual(config.port, 4500, "-port still parsed");
  assertEqual(config.pakPath, "data/pak0.pak", "-pak still parsed");
  assertEqual(config.maps.join(), "start", "-map still parsed");

  assertEqual(
    parseArgs(["-port", "4500"], createConfig()).gameFlags.length,
    0,
    "no game flags by default",
  );
  assertEqual(
    parseArgs(["-game", "rogue", "-ROGUE"], createConfig()).gameFlags.length,
    0,
    "only the exact flags count",
  );
});

Deno.test("parsed game arguments reach COM_InitArgv as in Host_Init_Server", () => {
  const flags = (args: readonly string[]) => {
    common.comInitArgv(gameArgv(parseArgs(args, createConfig())));
    return [
      quakeArgsState.rogue,
      quakeArgsState.hipnotic,
      quakeArgsState.standardQuake,
    ].join();
  };
  try {
    assertEqual(
      flags(["-hipnotic", "-port", "4500"]),
      "false,true,false",
      "hipnotic set",
    );
    assertEqual(
      comArgsState.comArgv.join(" "),
      "game_server -hipnotic",
      "-port stays out of com_argv",
    );
    assertEqual(flags(["-quoth"]), "false,true,false", "-quoth is hipnotic");
    assertEqual(
      flags(["-game", "rogue"]),
      "true,false,false",
      "-game rogue sets rogue, as in QuakeSpasm",
    );
    assertEqual(flags(["-game", "mymod"]), "false,false,true", "a mod");
  } finally {
    common.comInitArgv([]);
  }
});

Deno.test("gameDirectories resolves the game directories next to the -pak file", () => {
  assertEqual(
    dirsFor("../static/pak0.pak", ["-rogue"]),
    "../static/rogue",
    "rogue",
  );
  assertEqual(
    dirsFor("/srv/quake/id1/pak0.pak", ["-hipnotic"]),
    "/srv/quake/hipnotic",
    "hipnotic beside id1, as in common.c",
  );
  assertEqual(
    dirsFor("data/pak0.pak", ["-hipnotic", "-rogue"]),
    "data/rogue,data/hipnotic",
    "rogue before hipnotic, as in common.c",
  );
  assertEqual(
    dirsFor("data/pak0.pak", ["-quoth"]),
    "data/quoth",
    "-quoth mounts quoth only, as in QuakeSpasm",
  );
  assertEqual(dirsFor("pak0.pak", ["-rogue"]), "./rogue", "bare file name");
  assertEqual(
    dirsFor("C:\\quake\\id1\\pak0.pak", ["-rogue"]),
    "C:\\quake/rogue",
    "Windows separators",
  );
  assertEqual(dirsFor("data/pak0.pak", []), "", "standard Quake adds nothing");
});

Deno.test("-game adds one game directory after the mission packs; the rerelease layout resolves beside id1", () => {
  assertEqual(
    parseArgs(["-game", "mg1"], createConfig()).gameDir,
    "mg1",
    "-game parsed",
  );
  assertEqual(
    parseArgs(["-game", "alk1.2"], createConfig()).gameDir,
    "alk1.2",
    "a release's folder name with a dot, as QuakeSpasm takes",
  );
  for (const bad of ["../etc", "id1", "librequake", "a..b", "a.", ""]) {
    assertEqual(
      parseArgs(["-game", bad], createConfig()).gameDir,
      null,
      "refused: " + bad,
    );
  }
  assertEqual(
    dirsFor("../static/rerelease/id1/pak0.pak", ["-hipnotic", "-game", "mg1"]),
    "../static/rerelease/hipnotic,../static/rerelease/mg1",
    "rerelease dirs",
  );
  assertEqual(
    dirsFor("static/ID1/PAK0.PAK", ["-game", "dopa"]),
    "static/dopa",
    "id1 matched in any case",
  );
  assertEqual(
    dirsFor("../static/pak0.pak", ["-game", "my-mod_2"]),
    "../static/my-mod_2",
    "any safe mod directory",
  );
  assertEqual(
    dirsFor("data/pak0.pak", ["-rogue", "-game", "rogue"]),
    "data/rogue",
    "a mission pack is mounted once",
  );
});

Deno.test("-game rogue widens teamplay to Rogue's modes", () => {
  const config = parseArgs(
    ["-game", "Rogue", "-teamplay", "5"],
    createConfig(),
  );
  assertEqual(
    Room_IsRogue(config.gameFlags, config.gameDir),
    true,
    "-game Rogue is Rogue",
  );
  assertEqual(config.gameOptions.teamplay, 5, "teamplay 5 kept");
  // the lobby passes the game options before -game
  assertEqual(
    parseArgs(["-teamplay", "5", "-game", "rogue"], createConfig()).gameOptions
      .teamplay,
    5,
    "-game rogue after -teamplay",
  );
  assertEqual(
    parseArgs(["-teamplay", "5", "-rogue"], createConfig()).gameOptions
      .teamplay,
    5,
    "-rogue after -teamplay",
  );
  assertEqual(
    parseArgs(["-teamplay", "5"], createConfig()).gameOptions.teamplay,
    2,
    "standard teamplay clamped",
  );
});

Deno.test("parseArgs reads the listener flags", () => {
  const defaults = createConfig();
  assertEqual(defaults.port, 26000, "Quake's port by default");
  assertEqual(defaults.wsTls, false, "plain ws by default");
  assertEqual(configError(defaults), null, "defaults start");

  const config = parseArgs(
    ["-port", "4500", "-wstls"],
    createConfig(),
  );
  assertEqual(config.port, 4500, "-port");
  assertEqual(config.wsTls, true, "-wstls");

  for (const bad of ["0", "70000", "abc"]) {
    assertEqual(
      parseArgs(["-port", bad], createConfig()).port,
      26000,
      "-port " + bad + " refused",
    );
  }
});

Deno.test("room options are parsed as clamped integers and applied as cvars before the map spawns", async () => {
  const { roomApplyGameOptions: applyGameOptions } = await import(
    "../../../src/games/shared/room_rules.ts"
  );
  const server = await import("../../../src/sim/rules_cvars.ts");
  const cvar = await import("../../../src/console/cvar.ts");
  const names = ["coop", "teamplay", "skill", "fraglimit", "timelimit"];

  const none = parseArgs(["-port", "4500"], createConfig());
  assertEqual(JSON.stringify(none.gameOptions), "{}", "no options by default");

  const config = parseArgs([
    "-coop",
    "1",
    "-teamplay",
    "9",
    "-skill",
    "2",
    "-fraglimit",
    "40",
    "-timelimit",
    "1e9",
    "-map",
    "e1m1",
  ], createConfig());
  assertEqual(
    JSON.stringify(config.gameOptions),
    JSON.stringify({ coop: 1, teamplay: 2, skill: 2, fraglimit: 40 }),
    "clamped; non-integer dropped",
  );
  assertEqual(config.maps.join(), "e1m1", "other args still parsed");
  assertEqual(
    JSON.stringify(
      parseArgs(
        ["-skill", "-3", "-fraglimit", ";quit", "-coop"],
        createConfig(),
      ).gameOptions,
    ),
    "{}",
    "hostile values ignored",
  );
  assertEqual(
    parseArgs(["-rogue", "-teamplay", "9"], createConfig()).gameOptions
      .teamplay,
    6,
    "rogue teamplay modes",
  );

  const saved = names.map((n): [name: string, value: string | null] => [
    n,
    cvar.cvarFindVar(n) === null ? null : cvar.cvarVariableString(n),
  ]);
  try {
    applyGameOptions(config.gameOptions);
    assertEqual(server.coop.value, 1, "coop");
    assertEqual(server.teamplay.value, 2, "teamplay");
    assertEqual(server.skill.value, 2, "skill");
    assertEqual(server.fraglimit.value, 40, "fraglimit");
    assertEqual(server.timelimit.value, 0, "timelimit untouched");
  } finally {
    // registration can't be undone; an unregistered cvar goes back to its default
    for (const [n, v] of saved) {
      const now = cvar.cvarFindVar(n);
      if (now !== null) cvar.cvarSet(n, v ?? required(now.defaultString));
    }
  }
});

Deno.test("a dedicated room's rule cvars are registered, so QuakeC reads a deathmatch game", async () => {
  const cvar = await import("../../../src/console/cvar.ts");
  const names = ["deathmatch", "coop", "teamplay", "skill"];

  try {
    Room_RegisterRuleCvars();
    // pfCvar reads cvarVariableValue, which is 0 for an unregistered cvar
    assertEqual(
      names.map((n) => cvar.cvarVariableValue(n)).join(),
      "1,0,0,1",
      names.join(),
    );
  } finally {
    // registration can't be undone; put the defaults back
    for (const n of names) {
      const found = cvar.cvarFindVar(n);
      if (found !== null) cvar.cvarSet(n, required(found.defaultString));
    }
  }
});

Deno.test("room exit rules reach QuakeC through the cvar list: noexit/samelevel on in deathmatch, off in co-op", async () => {
  const { roomApplyExitRules: applyExitRules } = await import(
    "../../../src/games/shared/room_rules.ts"
  );
  const cvar = await import("../../../src/console/cvar.ts");
  const names = ["noexit", "samelevel"];

  const saved = names.map((n): [name: string, value: string | null] => [
    n,
    cvar.cvarFindVar(n) === null ? null : cvar.cvarVariableString(n),
  ]);
  try {
    // pfCvar reads cvarVariableValue, which is 0 for an unregistered cvar
    applyExitRules({});
    assertEqual(
      cvar.cvarVariableValue("noexit"),
      1,
      "deathmatch room: noexit",
    );
    assertEqual(
      cvar.cvarVariableValue("samelevel"),
      2,
      "deathmatch room: samelevel",
    );

    applyExitRules({ coop: 1 });
    assertEqual(cvar.cvarVariableValue("noexit"), 0, "co-op room: noexit");
    assertEqual(
      cvar.cvarVariableValue("samelevel"),
      0,
      "co-op room: samelevel",
    );

    applyExitRules({ teamplay: 1 });
    assertEqual(
      cvar.cvarVariableValue("noexit"),
      1,
      "deathmatch again: noexit",
    );
    assertEqual(
      cvar.cvarVariableValue("samelevel"),
      2,
      "deathmatch again: samelevel",
    );
  } finally {
    // registration can't be undone; an unregistered cvar goes back to its default
    for (const [n, v] of saved) cvar.cvarSet(n, v === null ? "0" : v);
  }
});

Deno.test("-ip binds the listener to one address", () => {
  assertEqual(createConfig().ip, null, "loopback by default");

  const config = parseArgs(["-ip", "127.0.0.2"], createConfig());
  assertEqual(config.ip, "127.0.0.2", "-ip");
  assertEqual(configError(config), null, "valid");

  assertEqual(
    configError(parseArgs(["-ip", "::1"], createConfig())),
    null,
    "IPv6",
  );
});

Deno.test("-ip without a valid address is fatal", () => {
  assertEqual(
    configError(parseArgs(["-ip"], createConfig())),
    "NET_Init: you must specify an IP address after -ip",
    "no address",
  );
  assertEqual(
    configError(parseArgs(["-ip", "localhost"], createConfig())),
    "localhost is not a valid IP address",
    "a name",
  );
});

Deno.test("-maxperip raises the connections one address may open from 8", () => {
  assertEqual(createConfig().maxPerIp, 8, "default");

  const config = parseArgs(["-maxperip", "16"], createConfig());
  assertEqual(config.maxPerIp, 16, "-maxperip 16");
  assertEqual(configError(config), null, "valid");

  for (const args of [[], ["0"], ["-1"], ["1000"], ["many"]]) {
    assertEqual(
      configError(parseArgs(["-maxperip", ...args], createConfig())),
      "-maxperip needs a number from 1 to 999",
      "-maxperip " + args,
    );
  }
});

Deno.test("-ticrate takes a server frame period from 1 to 100 ms", () => {
  const ticrate = (...args: string[]) =>
    parseArgs(args, createConfig()).ticrate;
  assertEqual(ticrate(), null, "unset");
  assertEqual(ticrate("-ticrate", "0.0139"), 0.0139);
  assertEqual(ticrate("-ticrate", "0.1"), 0.1, "the longest frame");
  assertEqual(ticrate("-ticrate", "0"), null, "zero");
  assertEqual(ticrate("-ticrate", "1"), null, "a second");
  assertEqual(ticrate("-ticrate", "fast"), null, "not a number");
});

Deno.test("the basedir is the pak's directory, or its parent when that is id1 or Icaro's", () => {
  assertEqual(GD_GameBaseDirectory("data/pak0.pak"), "data", "plain");
  assertEqual(GD_GameBaseDirectory("q/ID1/pak0.pak"), "q", "id1, any case");
  assertEqual(GD_GameBaseDirectory("C:\\q\\id1\\pak0.pak"), "C:\\q", "Windows");
  assertEqual(GD_GameBaseDirectory("pak0.pak"), ".", "no directory");
  assertEqual(GD_GameBaseDirectory("id1/pak0.pak"), ".", "bare id1");
  assertEqual(
    GD_GameBaseDirectory("d/icaro/icaro/pak0.pak"),
    "d/icaro",
    "Icaro's",
  );
  assertEqual(
    GD_GameBaseDirectory("d/quake/quake/pak0.pak"),
    "d/quake/quake",
    "a name twice",
  );
  assertEqual(
    GD_GameBaseDirectory("icaro/pak0.pak"),
    "icaro",
    "a folder named icaro",
  );
  // and the base's own game directory in a basedir
  assertEqual(
    GD_BaseGameDirectory(GD_ICARO_DIR),
    GD_ICARO_DIR + "icaro",
    "Icaro's base",
  );
  assertEqual(
    GD_BaseGameDirectory("d/icaro/"),
    "d/icaro/id1",
    "a data folder named icaro",
  );
  assertEqual(
    GD_BaseGameDirectory("d/librequake"),
    "d/librequake/id1",
    "LibreQuake",
  );
});

Deno.test("parseArgs: -condebug reaches the engine's argv only when given", () => {
  const on = parseArgs(["-condebug"], createConfig());
  assertEqual(on.conDebug, true, "-condebug parsed");
  assertEqual(gameArgv(on).includes("-condebug"), true, "in the game argv");
  const off = parseArgs(["-map", "start"], createConfig());
  assertEqual(gameArgv(off).includes("-condebug"), false, "off by default");
});

Deno.test("-maxclients is held to 1 and the most a server takes", () => {
  const max = (n: string) =>
    parseArgs(["-maxclients", n], createConfig()).maxClients;
  assertEqual(max("6"), 6, "a count");
  assertEqual(max("0"), 1, "0");
  assertEqual(max("-3"), 1, "negative");
  assertEqual(max("999"), ROOM_MAX_PLAYERS, "too many");
  assertEqual(max("many"), DEFAULT_MAX_PLAYERS, "not a number");
});

Deno.test("-dedicated [n] sets the player count as Host_Init does", () => {
  const max = (args: readonly string[]) =>
    parseArgs(args, createConfig()).maxClients;
  assertEqual(max(["-dedicated", "6"]), 6, "count");
  assertEqual(max(["-dedicated"]), 8, "no count: 8");
  assertEqual(max(["-dedicated", "0"]), 8, "below 1: 8");
  assertEqual(max(["-dedicated", "-5"]), 8, "negative: 8");
  assertEqual(
    max(["-dedicated", "99"]),
    ROOM_MAX_PLAYERS,
    "capped at the limit",
  );
  assertEqual(max(["-dedicated", "-port", "5000"]), 8, "a flag is no count");
  const config = parseArgs(["-dedicated", "-port", "5000"], createConfig());
  assertEqual(config.port, 5000, "the next flag is still parsed");
});

Deno.test("the game's icaro.json names the map when -map doesn't", () => {
  const applied = (firstMap: string | null, ...args: string[]) => {
    const config = parseArgs(args, createConfig());
    Room_ApplyGameSettings(config, {
      firstMap,
      players: { default: null, max: null },
      rooms: { type: null, hide: [] },
      touch: [],
    });
    return config.maps.join();
  };
  assertEqual(applied("arena"), "arena");
  assertEqual(applied(null), "start");
  assertEqual(applied("arena", "-map", "start"), "start");
});

Deno.test("the game's icaro.json sets the player count and co-op no flag did", () => {
  const applied = (...args: string[]) => {
    const config = parseArgs(args, createConfig());
    Room_ApplyGameSettings(config, {
      firstMap: null,
      players: { default: 6, max: 8 },
      rooms: { type: "coop", hide: [] },
      touch: [],
    });
    return config.maxClients + " " + config.gameOptions.coop;
  };
  assertEqual(applied(), "6 1");
  assertEqual(applied("-dedicated"), "6 1");
  assertEqual(applied("-dedicated", "2"), "2 1");
  assertEqual(applied("-maxclients", "12", "-coop", "0"), "12 0");
  assertEqual(applied("-map", "dm1,dm2"), "6 undefined");
});

Deno.test("a game's players.max caps a server no flag gave a count", () => {
  const applied = (max: number, ...args: string[]) => {
    const config = parseArgs(args, createConfig());
    Room_ApplyGameSettings(config, {
      firstMap: null,
      players: { default: null, max },
      rooms: { type: null, hide: [] },
      touch: [],
    });
    return config.maxClients;
  };
  assertEqual(applied(2), 2);
  assertEqual(applied(2, "-dedicated"), 2, "a bare -dedicated gives no count");
  assertEqual(applied(8), 4, "the server's own count");
  assertEqual(applied(2, "-maxclients", "6"), 6);
});

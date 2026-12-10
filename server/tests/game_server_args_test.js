import { assertEqual } from "../../tests/support/assert.js";
import { com_args_state } from "../../src/core/common/com_args_state.ts";
import {
  quake_args_state,
  quakeContent,
} from "../../src/games/quake/content.ts";
// game_server.ts command line: -rogue / -hipnotic / -quoth / -game parsing
// and the game directories they add (common.c COM_InitFilesystem).

const {
  createConfig,
  gameArgv,
  Room_RegisterRuleCvars,
  parseArgs,
  gameDirectories,
  configError,
  wsTrustConfig,
  Room_ClockStart,
  Room_NextTickIn,
  Room_TickLength,
  Room_TicksDue,
  ROOM_MAX_CATCHUP,
  ROOM_TICK_DEFAULT,
} = await import("../game_server.ts");
const common = await import("../../src/core/common/common.ts");
common.COM_SetContent(quakeContent);
const { Room_IsRogue } = await import("../room_config.ts");
const { GD_GameBaseDirectory } = await import("../../gamedata/game_data.ts");

// The directories Host_Init_Server mounts for args, after id1
function dirsFor(pakPath, args) {
  return gameDirectories(
    pakPath,
    common.COM_GameDirArgs(gameArgv(parseArgs(args, createConfig()))),
  ).join();
}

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
  assertEqual(config.defaultMap, "start", "-map still parsed");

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
  const flags = (args) => {
    common.COM_InitArgv(gameArgv(parseArgs(args, createConfig())));
    return [
      quake_args_state.rogue,
      quake_args_state.hipnotic,
      quake_args_state.standard_quake,
    ].join();
  };
  try {
    assertEqual(
      flags(["-hipnotic", "-port", "4500"]),
      "false,true,false",
      "hipnotic set",
    );
    assertEqual(
      com_args_state.com_argv.join(" "),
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
    common.COM_InitArgv([]);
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
  for (const bad of ["../etc", "id1", "librequake", "a.b", ""]) {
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

Deno.test("parseArgs reads the WebSocket listener flags", () => {
  const defaults = createConfig();
  assertEqual(defaults.wsPort, null, "no WebSocket listener by default");
  assertEqual(defaults.wsHost, "127.0.0.1", "loopback by default");
  assertEqual(defaults.wsTls, false, "plain ws by default");

  const config = parseArgs([
    "-port",
    "4500",
    "-wsport",
    "4501",
    "-wshost",
    "0.0.0.0",
    "-wstls",
  ], createConfig());
  assertEqual(config.wsPort, 4501, "-wsport");
  assertEqual(config.wsHost, "0.0.0.0", "-wshost");
  assertEqual(config.wsTls, true, "-wstls");
  assertEqual(config.port, 4500, "-port still parsed");

  assertEqual(
    parseArgs(["-wsport", "0"], createConfig()).wsPort,
    null,
    "port 0 refused",
  );
  assertEqual(
    parseArgs(["-wsport", "70000"], createConfig()).wsPort,
    null,
    "out of range refused",
  );
  assertEqual(
    parseArgs(["-wsport", "abc"], createConfig()).wsPort,
    null,
    "not a number refused",
  );
});

Deno.test("-nowt starts a WebSocket-only room and needs -wsport", () => {
  const defaults = createConfig();
  assertEqual(
    defaults.noWebTransport,
    false,
    "WebTransport listener on by default",
  );
  assertEqual(configError(defaults), null, "defaults start");
  assertEqual(
    configError(parseArgs(["-wsport", "4501"], createConfig())),
    null,
    "both listeners",
  );

  const config = parseArgs([
    "-nowt",
    "-wsport",
    "8080",
    "-wshost",
    "0.0.0.0",
    "-room",
    "abc",
    "-pak",
    "static/pak0.pak",
  ], createConfig());
  assertEqual(config.noWebTransport, true, "-nowt");
  assertEqual(config.wsPort, 8080, "-wsport");
  assertEqual(config.wsHost, "0.0.0.0", "-wshost");
  assertEqual(configError(config), null, "-nowt with -wsport starts");

  const error = configError(parseArgs(["-nowt"], createConfig()));
  if (error === null || error.includes("-wsport") === false) {
    throw new Error("-nowt alone refused, got " + error);
  }
  assertEqual(
    configError(parseArgs(["-nowt", "-wsport", "0"], createConfig())) !== null,
    true,
    "invalid -wsport is no listener",
  );
});

Deno.test("-trustproxy trusts the forwarded client address from any peer; -room alone keeps loopback-only trust", () => {
  assertEqual(createConfig().trustProxy, false, "off by default");
  assertEqual(
    JSON.stringify(wsTrustConfig(createConfig())),
    JSON.stringify({ trustQueryIp: false, trustAnyPeer: false }),
    "standalone server: header from loopback only",
  );
  assertEqual(
    JSON.stringify(wsTrustConfig(parseArgs(["-room", "abc"], createConfig()))),
    JSON.stringify({ trustQueryIp: true, trustAnyPeer: false }),
    "lobby room: ?ip= from loopback only",
  );
  assertEqual(
    JSON.stringify(wsTrustConfig(parseArgs(["-trustproxy"], createConfig()))),
    JSON.stringify({ trustQueryIp: true, trustAnyPeer: true }),
    "-trustproxy",
  );
  assertEqual(
    JSON.stringify(
      wsTrustConfig(parseArgs(["-room", "abc", "-trustproxy"], createConfig())),
    ),
    JSON.stringify({ trustQueryIp: true, trustAnyPeer: true }),
    "-room -trustproxy",
  );
});

Deno.test("room options are parsed as clamped integers and applied as cvars before the map spawns", async () => {
  const { Room_ApplyGameOptions: applyGameOptions } = await import(
    "../../src/games/shared/room_rules.ts"
  );
  const host = await import("../../src/core/host/host.ts");
  const cvar = await import("../../src/core/console/cvar.ts");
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
  assertEqual(config.defaultMap, "e1m1", "other args still parsed");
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

  const saved = names.map((
    n,
  ) => [n, cvar.Cvar_FindVar(n) === null ? null : cvar.Cvar_VariableString(n)]);
  try {
    applyGameOptions(config.gameOptions);
    assertEqual(host.coop.value, 1, "coop");
    assertEqual(host.teamplay.value, 2, "teamplay");
    assertEqual(host.skill.value, 2, "skill");
    assertEqual(host.fraglimit.value, 40, "fraglimit");
    assertEqual(host.timelimit.value, 0, "timelimit untouched");
  } finally {
    // registration can't be undone; an unregistered cvar goes back to its default
    for (const [n, v] of saved) {
      const now = cvar.Cvar_FindVar(n);
      if (now !== null) cvar.Cvar_Set(n, v === null ? now.default_string : v);
    }
  }
});

Deno.test("a dedicated room's rule cvars are registered, so QuakeC reads a deathmatch game", async () => {
  const cvar = await import("../../src/core/console/cvar.ts");
  const names = ["deathmatch", "coop", "teamplay", "skill"];

  try {
    Room_RegisterRuleCvars();
    // PF_cvar reads Cvar_VariableValue, which is 0 for an unregistered cvar
    assertEqual(
      names.map((n) => cvar.Cvar_VariableValue(n)).join(),
      "1,0,0,1",
      names.join(),
    );
  } finally {
    // registration can't be undone; put the defaults back
    for (const n of names) {
      const found = cvar.Cvar_FindVar(n);
      if (found !== null) cvar.Cvar_Set(n, found.default_string);
    }
  }
});

Deno.test("room exit rules reach QuakeC through the cvar list: noexit/samelevel on in deathmatch, off in co-op", async () => {
  const { Room_ApplyExitRules: applyExitRules } = await import(
    "../../src/games/shared/room_rules.ts"
  );
  const cvar = await import("../../src/core/console/cvar.ts");
  const names = ["noexit", "samelevel"];

  const saved = names.map((
    n,
  ) => [n, cvar.Cvar_FindVar(n) === null ? null : cvar.Cvar_VariableString(n)]);
  try {
    // PF_cvar reads Cvar_VariableValue, which is 0 for an unregistered cvar
    applyExitRules({});
    assertEqual(
      cvar.Cvar_VariableValue("noexit"),
      1,
      "deathmatch room: noexit",
    );
    assertEqual(
      cvar.Cvar_VariableValue("samelevel"),
      2,
      "deathmatch room: samelevel",
    );

    applyExitRules({ coop: 1 });
    assertEqual(cvar.Cvar_VariableValue("noexit"), 0, "co-op room: noexit");
    assertEqual(
      cvar.Cvar_VariableValue("samelevel"),
      0,
      "co-op room: samelevel",
    );

    applyExitRules({ teamplay: 1 });
    assertEqual(
      cvar.Cvar_VariableValue("noexit"),
      1,
      "deathmatch again: noexit",
    );
    assertEqual(
      cvar.Cvar_VariableValue("samelevel"),
      2,
      "deathmatch again: samelevel",
    );
  } finally {
    // registration can't be undone; an unregistered cvar goes back to its default
    for (const [n, v] of saved) cvar.Cvar_Set(n, v === null ? "0" : v);
  }
});

Deno.test("-ip binds the listeners to one address, -wshost still wins", () => {
  assertEqual(createConfig().ip, null, "wildcards by default");

  const config = parseArgs(["-ip", "127.0.0.2"], createConfig());
  assertEqual(config.ip, "127.0.0.2", "-ip");
  assertEqual(config.wsHost, "127.0.0.2", "the WebSocket listener too");
  assertEqual(configError(config), null, "valid");

  for (
    const args of [
      ["-ip", "127.0.0.1", "-wshost", "0.0.0.0"],
      ["-wshost", "0.0.0.0", "-ip", "127.0.0.1"],
    ]
  ) {
    assertEqual(
      parseArgs(args, createConfig()).wsHost,
      "0.0.0.0",
      "-wshost " + args.join(" "),
    );
  }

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

Deno.test("-ticrate takes a server frame period from 1 to 100 ms", () => {
  const ticrate = (...args) => parseArgs(args, createConfig()).ticrate;
  assertEqual(ticrate(), null, "unset");
  assertEqual(ticrate("-ticrate", "0.0139"), 0.0139);
  assertEqual(ticrate("-ticrate", "0.1"), 0.1, "the longest frame");
  assertEqual(ticrate("-ticrate", "0"), null, "zero");
  assertEqual(ticrate("-ticrate", "1"), null, "a second");
  assertEqual(ticrate("-ticrate", "fast"), null, "not a number");
});

Deno.test("the basedir is the pak's directory, or its parent when that is id1", () => {
  assertEqual(GD_GameBaseDirectory("data/pak0.pak"), "data", "plain");
  assertEqual(GD_GameBaseDirectory("q/ID1/pak0.pak"), "q", "id1, any case");
  assertEqual(GD_GameBaseDirectory("C:\\q\\id1\\pak0.pak"), "C:\\q", "Windows");
  assertEqual(GD_GameBaseDirectory("pak0.pak"), ".", "no directory");
  assertEqual(GD_GameBaseDirectory("id1/pak0.pak"), ".", "bare id1");
});

Deno.test("the room ticks a fixed step as wall time accrues", () => {
  const step = 1 / 60;
  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  Room_ClockStart(clock, 100, step);
  assertEqual(Room_TicksDue(clock, 100, step), 1, "the first tick is due");
  assertEqual(Room_TicksDue(clock, 100.01, step), 0, "early");
  assertEqual(
    Math.round(Room_NextTickIn(clock, 100.01) * 1e6),
    Math.round((step - 0.01) * 1e6),
    "the wait for the next",
  );
  assertEqual(Room_TicksDue(clock, 100 + 1.5 * step, step), 1, "one due");
  assertEqual(Room_TicksDue(clock, 100 + 3.2 * step, step), 2, "two due");

  // a second of wakes, each a little late: 60 ticks, and none dropped
  let ticks = 0;
  for (let t = 100 + 4 * step; t < 101 + 4 * step - 1e-9; t += step) {
    ticks += Room_TicksDue(clock, t + 0.001, step);
  }
  assertEqual(ticks, 60, "ticks in a second");
  assertEqual(clock.dropped, 0, "dropped");
});

Deno.test("a room that falls behind runs at most 0.1 s of ticks and drops the rest", () => {
  const step = 1 / 60;
  const most = Math.round(ROOM_MAX_CATCHUP / step);
  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  Room_ClockStart(clock, 0, step);
  Room_TicksDue(clock, 0, step);

  // a one-second stall
  assertEqual(Room_TicksDue(clock, 1, step), most, "capped");
  assertEqual(clock.dropped, 60 - most, "the rest dropped");
  // it doesn't owe them afterwards: the next tick is one step on
  assertEqual(Room_TicksDue(clock, 1 + step / 2, step), 0, "nothing owed");
  assertEqual(Room_TicksDue(clock, 1 + step, step), 1, "back on time");

  // 20 Hz rounds the cap to whole ticks too
  Room_ClockStart(clock, 0, 0.05);
  assertEqual(Room_TicksDue(clock, 1, 0.05), 2, "0.1 s at 20 Hz");
});

Deno.test("sys_ticrate sets the tick, 0.001 to 0.1 s, and a change restarts the clock", () => {
  assertEqual(Room_TickLength(0.05), 0.05);
  assertEqual(Room_TickLength(1 / 60), 1 / 60);
  for (const bad of [0, -1, 0.5, NaN]) {
    assertEqual(Room_TickLength(bad), ROOM_TICK_DEFAULT, String(bad));
  }
  assertEqual(ROOM_TICK_DEFAULT, 1 / 60);

  const clock = { start: 0, step: 0, n: 0, dropped: 0 };
  Room_ClockStart(clock, 0, 1 / 60);
  Room_TicksDue(clock, 0, 1 / 60);
  const dropped = clock.dropped;
  assertEqual(Room_TicksDue(clock, 0.001, 0.05), 1, "a tick at once");
  assertEqual(clock.step, 0.05, "the new step");
  assertEqual(Room_TicksDue(clock, 0.04, 0.05), 0, "then 50 ms apart");
  assertEqual(Room_TicksDue(clock, 0.052, 0.05), 1, "the next");
  assertEqual(clock.dropped, dropped, "nothing dropped");
});

Deno.test("sys_ticrate defaults to exactly 1/60 s", async () => {
  const { sys_ticrate } = await import("../../src/core/host/host.ts");
  assertEqual(sys_ticrate.value, 1 / 60);
});

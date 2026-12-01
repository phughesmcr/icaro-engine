// Phase 4A: the host takes Quake's parts from its GameModule (game.js)
// instead of importing them, and gives each to the engine code that uses it.

const common = await import("../src/core/common.js");
const cmd = await import("../src/core/cmd.js");
const { cmd_state } = await import("../src/core/cmd_state.ts");
const zone = await import("../src/core/zone.ts");
const { pr_profile } = await import("../src/core/progs.js");
const pr_edict = await import("../src/core/pr_edict.js");
const host_cmd = await import("../src/games/quake/host_cmd.js");
const { quakeGame } = await import("../src/games/quake/game.js");
const { PROGHEADER_CRC } = await import("../src/games/quake/progdefs.js");
const { default_cfg } = await import("../src/games/quake/default_cfg.js");
const room_rules = await import("../src/games/quake/room_rules.js");

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message}: expected ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

common.Con_SetPrintFunctions(() => {}, () => {});
cmd.Cbuf_Init();
cmd.Cmd_Init(quakeGame.defaultCfg);
zone.Memory_Init();

Deno.test("quakeGame carries Quake's default.cfg, progs CRC and room rules", () => {
  assertEqual(quakeGame.name, "quake", "name");
  assertEqual(quakeGame.defaultCfg, default_cfg, "defaultCfg");
  assertEqual(quakeGame.progs.headerCrc, PROGHEADER_CRC, "headerCrc");
  const rules = quakeGame.roomRules;
  if (rules === null) throw new Error("roomRules is null");
  assertEqual(
    rules.applyGameOptions,
    room_rules.Room_ApplyGameOptions,
    "applyGameOptions",
  );
  assertEqual(
    rules.exitRuleValues,
    room_rules.Room_ExitRuleValues,
    "exitRuleValues",
  );
  assertEqual(
    rules.applyExitRules,
    room_rules.Room_ApplyExitRules,
    "applyExitRules",
  );
});

Deno.test("Host_InitCommands registers the game's give where host_cmd.c did", () => {
  let calls = 0;
  const game = {
    ...quakeGame,
    initCommands() {
      calls++;
      quakeGame.initCommands();
    },
  };
  host_cmd.Host_InitCommands(game);
  assertEqual(calls, 1, "initCommands calls");

  // cmd_functions is newest first: give sits between version and ping
  const names = [];
  for (let c = cmd_state.cmd_functions; c !== null; c = c.next) {
    names.push(c.name);
  }
  const at = names.indexOf("give");
  assertEqual(names[at + 1], "version", "registered after version");
  assertEqual(names[at - 1], "ping", "registered before ping");
  assertEqual(cmd.Cmd_ClientNames().includes("give"), true, "CLIENT_OK");
});

Deno.test("PR_Init installs the game's progs profile", () => {
  const saved = { ...pr_profile };
  let builtins = 0;
  try {
    pr_edict.PR_Init({
      headerCrc: 1234,
      initBuiltins: () => builtins++,
      initProgsBuiltins: () => {},
      checkextensionCvar: null,
    });
    assertEqual(pr_profile.headerCrc, 1234, "headerCrc");
    assertEqual(builtins, 1, "initBuiltins ran");
    assertEqual(pr_profile.checkextensionCvar, null, "checkextensionCvar");
    // The field layout is the engine's (progdefs.js), not the profile's
    assertEqual(pr_profile.createEntvars !== null, true, "createEntvars");
  } finally {
    Object.assign(pr_profile, saved);
  }
});

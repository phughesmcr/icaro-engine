// Phase 4A: the host takes Quake's parts from its GameModule (game.ts)
// instead of importing them, and gives each to the engine code that uses it.

import { assertEqual } from "../../support/assert.js";
const common = await import("../../../src/core/common/common.ts");
const cmd = await import("../../../src/core/console/cmd.ts");
const { cmd_state } = await import("../../../src/core/console/cmd_state.ts");
const { Cvar_FindVar, cvar_t } = await import(
  "../../../src/core/console/cvar.ts"
);
const zone = await import("../../../src/core/common/zone.ts");
const { pr_profile } = await import("../../../src/core/progs/progs.ts");
const pr_edict = await import("../../../src/core/progs/pr_edict.ts");
const host_cmd = await import("../../../src/core/host/host_cmd.ts");
const { quakeGame } = await import("../../../src/games/quake/game.ts");
const { quakeClientGame } = await import("../../../src/games/quake/cl_game.ts");
const { PROGHEADER_CRC } = await import("../../../src/core/server/progdefs.ts");
const { default_cfg } = await import("../../../src/games/quake/default_cfg.ts");
const room_rules = await import("../../../src/games/shared/room_rules.ts");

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

Deno.test("quakeGame and quakeClientGame name the files id's C names", () => {
  assertEqual(quakeGame.assets.playerModel, "progs/player.mdl", "player");
  assertEqual(quakeGame.assets.landSound, "demon/dland2.wav", "land");
  assertEqual(quakeGame.assets.splashSound, "misc/h2ohit1.wav", "splash");
  const assets = quakeClientGame.assets;
  assertEqual(assets.playerModel, quakeGame.assets.playerModel, "both halves");
  assertEqual(assets.translatedPic, "gfx/menuplyr.lmp", "recoloured picture");
  // QuakeSpasm's r_nolerp_list default
  assertEqual(
    assets.noLerpModels.join(","),
    "progs/flame.mdl,progs/flame2.mdl,progs/braztall.mdl,progs/brazshrt.mdl," +
      "progs/longtrch.mdl,progs/flame_pyre.mdl,progs/v_saw.mdl," +
      "progs/v_xfist.mdl,progs/h2stuff/newfire.mdl",
    "noLerpModels",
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

  // cmd_functions is in registration order: give sits between version and ping
  const names = [...cmd_state.cmd_functions.keys()];
  const at = names.indexOf("give");
  assertEqual(names[at - 1], "version", "registered after version");
  assertEqual(names[at + 1], "ping", "registered before ping");
  assertEqual(cmd.Cmd_ClientNames().includes("give"), true, "CLIENT_OK");
});

Deno.test("PR_Init installs the game's progs profile", () => {
  const saved = { ...pr_profile };
  const extensions = new cvar_t("test_checkextension", "1");
  let builtins = 0;
  try {
    pr_edict.PR_Init({
      headerCrc: 1234,
      initBuiltins: () => builtins++,
      initProgsBuiltins: () => {},
      checkextensionCvar: extensions,
    });
    assertEqual(pr_profile.headerCrc, 1234, "headerCrc");
    assertEqual(builtins, 1, "initBuiltins ran");
    assertEqual(
      Cvar_FindVar("test_checkextension"),
      extensions,
      "checkextensionCvar registered",
    );
  } finally {
    Object.assign(pr_profile, saved);
  }
});

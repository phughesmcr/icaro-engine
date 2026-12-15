// Phase 4A: the host takes Quake's parts from its GameModule (game.ts) and its
// manifest (manifest.ts) instead of importing them, and gives each to the
// engine code that uses it.
// @ts-nocheck: converted from JavaScript, not typed yet

import { assert, assertEqual, assertThrows } from "../support/assert.ts";
import { analyse } from "../../tools/layer_graph.js";
import { reachableFrom } from "../support/import_graph.ts";
const common = await import("../../src/console/print.ts");
const cmd = await import("../../src/console/cmd.ts");
const { cmdState } = await import("../../src/console/cmd_state.ts");
const { cvarFindVar } = await import("../../src/console/cvar.ts");
const { Cvar } = await import("../../src/console/cvar_registry.ts");
const zone = await import("../../src/console/flush_command.ts");
const { prProfile } = await import("../../src/vm/progs.ts");
const pr_edict = await import("../../src/vm/edict.ts");
// hostInitCommands reaches the server's registrar through the wiring
await import("../support/server_calls.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
const { quakeManifest } = await import("../../src/games/quake/manifest.ts");
const { icaroGame } = await import("../../src/games/icaro/game.ts");
const { icaroManifest } = await import("../../src/games/icaro/manifest.ts");
const { srcClient, srcCommand } = await import(
  "../../src/console/cmd_state.ts"
);
const { quakeClientGame } = await import("../../src/games/quake/client.ts");
const { PROGHEADER_CRC } = await import("../../src/vm/progdefs.ts");
const { defaultCfg } = await import("../../src/games/quake/default_cfg.ts");
const room_rules = await import("../../src/games/shared/room_rules.ts");

common.conSetPrintFunctions(() => {}, () => {});
cmd.cbufInit();
cmd.cmdInit(quakeGame.manifest.defaultCfg);
zone.memoryInit();

Deno.test("quakeGame carries Quake's default.cfg, progs CRC and room rules", () => {
  assertEqual(quakeGame.manifest, quakeManifest, "manifest");
  assertEqual(icaroGame.manifest, icaroManifest, "Icaro's manifest");
  assertEqual(quakeManifest.name, "quake", "name");
  assertEqual(quakeManifest.defaultCfg, defaultCfg, "defaultCfg");
  assertEqual(quakeGame.progs.headerCrc, PROGHEADER_CRC, "headerCrc");
  for (const game of [quakeGame, icaroGame]) {
    const { headerCrc, checkextensionCvar } = game.manifest.progs;
    assertEqual(game.progs.headerCrc, headerCrc, "the manifest's CRC");
    assertEqual(
      game.progs.checkextensionCvar,
      checkextensionCvar,
      "the manifest's pr_checkextension",
    );
  }
  const rules = quakeGame.roomRules;
  if (rules === null) throw new Error("roomRules is null");
  assertEqual(
    rules.applyGameOptions,
    room_rules.roomApplyGameOptions,
    "applyGameOptions",
  );
  assertEqual(
    rules.exitRuleValues,
    room_rules.roomExitRuleValues,
    "exitRuleValues",
  );
  assertEqual(
    rules.applyExitRules,
    room_rules.roomApplyExitRules,
    "applyExitRules",
  );
});

Deno.test("quakeGame and quakeClientGame name the files id's C names", () => {
  assertEqual(quakeGame.assets.playerModel, "progs/player.mdl", "player");
  assertEqual(
    quakeGame.manifest.physicsSounds.landSound,
    "demon/dland2.wav",
    "land",
  );
  assertEqual(
    quakeGame.manifest.physicsSounds.splashSound,
    "misc/h2ohit1.wav",
    "splash",
  );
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
  // QuakeSpasm's and Ironwail's r_noshadow_list default
  assertEqual(
    assets.noShadowModels.join(","),
    "progs/flame2.mdl,progs/flame.mdl,progs/bolt1.mdl,progs/bolt2.mdl," +
      "progs/bolt3.mdl,progs/laser.mdl",
    "noShadowModels",
  );
});

Deno.test("Host_InitCommands registers the game's give where host_cmd.c did", () => {
  let calls = 0;
  const game = { ...quakeGame, commands: { give: () => calls++ } };
  hostInitCommands(game);
  const give = cmdState.cmdFunctions.get("give").fn;
  give({ source: srcCommand }); // the console's is forwarded
  assertEqual(calls, 0, "the console's give is forwarded, not run");
  give({ source: srcClient });
  assertEqual(calls, 1, "the server half runs for a client");

  // a command the manifest names needs its server half
  const halfless = {
    ...quakeGame,
    manifest: { ...quakeManifest, commands: ["give", "nohalf"] },
  };
  assertThrows(
    () => hostInitCommands(halfless),
    /quake: no server half for its command nohalf/,
    "a command with no server half",
  );

  // cmdFunctions is in registration order: give sits between version and ping
  const names = [...cmdState.cmdFunctions.keys()];
  const at = names.indexOf("give");
  assertEqual(names[at - 1], "version", "registered after version");
  assertEqual(names[at + 1], "ping", "registered before ping");
  assertEqual(cmd.cmdClientNames().includes("give"), true, "CLIENT_OK");
});

Deno.test("PR_Init installs the game's progs profile", () => {
  const saved = { ...prProfile };
  const extensions = new Cvar("test_checkextension", "1");
  let builtins = 0;
  try {
    pr_edict.prInit({
      headerCrc: 1234,
      initBuiltins: () => builtins++,
      initProgsBuiltins: () => {},
      checkextensionCvar: extensions,
    });
    assertEqual(prProfile.headerCrc, 1234, "headerCrc");
    assertEqual(builtins, 1, "initBuiltins ran");
    assertEqual(
      cvarFindVar("test_checkextension"),
      extensions,
      "checkextensionCvar registered",
    );
  } finally {
    Object.assign(prProfile, saved);
  }
});

/**
 * The server-only files in the graph of a test entry whose source is text:
 * src/server/ and the games' server halves, each with its import chain.
 */
function serverChains(graph, text) {
  const seen = reachableFrom(graph, "tests/game-api/manifest_entry.ts", text);
  return [...seen.keys()].filter((f) =>
    f.startsWith("src/server/") || /^src\/games\/[^/]+\/game\.ts$/.test(f) ||
    f === "src/games/server_games.ts" || f === "src/games/client_registry.ts"
  ).sort().map((file) => {
    const chain = [];
    for (let f = file; f !== null; f = seen.get(f)) chain.unshift(f);
    return chain.join(" -> ");
  });
}

Deno.test("each game's manifest loads nothing of the server (stage 4 PR 12b)", () => {
  const graph = analyse();
  const entry = 'import "../../src/games/quake/manifest.ts";\n' +
    'import "../../src/games/icaro/manifest.ts";\n';
  const seen = reachableFrom(graph, "tests/game-api/manifest_entry.ts", entry);
  for (
    const f of [
      "src/games/quake/default_cfg.ts",
      "src/games/shared/protocol.ts",
    ]
  ) {
    assert(seen.has(f), "the walk misses " + f);
  }
  const bad = serverChains(graph, entry);
  assertEqual(
    bad.length,
    0,
    "server files a manifest reaches:\n" + bad.join("\n"),
  );

  // the control: wire/server.ts connects the server, so a manifest that
  // imported it would load src/server/
  const found = serverChains(
    graph,
    entry + 'import "../../src/wire/server.ts";\n',
  );
  assert(
    found.some((c) => c.includes("src/wire/server.ts -> src/server/")),
    "an injected server import went unnoticed: " + JSON.stringify(found),
  );
});

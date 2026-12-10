// Memory attribution for one room: the JS heap and off-heap (ArrayBuffer)
// memory after a full GC at each stage of game_server.ts's Host_Init_Server,
// without networking. Used for docs/archive/always-on-hosting.md; not part of the
// game or CI.
//
//   deno run -A --v8-flags=--expose-gc tools/room/room_memory_probe.js [map] [pak] [--lazy]
//
// --lazy opens the pak lazily (COM_SetLazyPakSize( 0 )), reading only the
// files the room asks for instead of holding the whole pak in memory.

const lazy = Deno.args.includes("--lazy");
const args = Deno.args.filter((a) => a !== "--lazy");
// the repository's data by default (gamedata/game_data.ts)
const { GD_MAPS, GD_PAK } = await import("../../gamedata/game_data.ts");
const map = args[0] ?? GD_MAPS.hub;
const pak = args[1] ?? GD_PAK;
const rows = [];
const mb = (x) => +(x / 1048576).toFixed(1);

function sample(stage) {
  if (typeof globalThis.gc !== "function") {
    throw new Error("run with --v8-flags=--expose-gc");
  }
  globalThis.gc();
  globalThis.gc();
  const m = Deno.memoryUsage();
  rows.push({
    stage,
    heapUsedMB: mb(m.heapUsed),
    externalMB: mb(m.external),
    isolateMB: mb(m.heapUsed + m.external),
    rssMB: mb(m.rss),
  });
}

sample("empty");

// Everything game_server.ts imports (its main() only runs as the entry point)
await import("../../server/game_server.ts");
const { comInitArgv } = await import("../../src/core/common/common.ts");
const { locInit } = await import("../../src/core/common/loc.ts");
const { COM_AddPakSequence, COM_EnsureFile, COM_SetLazyPakSize } = await import(
  "../../src/core/pak/pak.ts"
);
const { cbufInit, cmdInit } = await import("../../src/core/console/cmd.ts");
const { Host_InitCommands } = await import("../../src/core/host/host_cmd.ts");
const { quakeGame } = await import("../../src/games/quake/game.ts");
const { server_context } = await import(
  "../../src/core/host/server_context.ts"
);
const { campaign, horde, sv_cheats } = await import(
  "../../src/core/host/host.ts"
);
const { deathmatch } = await import("../../src/core/server/server.ts");
const { cvarRegisterVariable } = await import(
  "../../src/core/console/cvar.ts"
);
const { memoryInit } = await import("../../src/core/common/zone.ts");
const { prInit } = await import("../../src/core/progs/pr_edict.ts");
const { svInit, svSpawnServer } = await import(
  "../../src/core/server/sv_main.ts"
);
const { svs, sv, Client } = await import("../../src/core/server/server.ts");
const { Mod_SetLoadClientAssets } = await import(
  "../../src/core/model/mod_shared.ts"
);
const { Mod_Init, R_InitTextures } = await import(
  "../../src/core/model/model.ts"
);
const { NET_Init } = await import("../../src/core/net/net_main.ts");
sample("engine modules imported");

const quiet = console.log;
console.log = () => {};
comInitArgv(["game_server"]);
server_context.game = quakeGame;
memoryInit();
cbufInit();
cmdInit(quakeGame.defaultCfg);
Host_InitCommands(quakeGame);
// as game_server.ts: no client assets (no ClientHost is installed, so the
// host already runs as a dedicated server)
Mod_SetLoadClientAssets(false);
svs.maxclients = 16;
svs.maxclientslimit = 16;
svs.clients = [];
for (let i = 0; i < 16; i++) svs.clients[i] = new Client();
NET_Init();
prInit(quakeGame.progs);
Mod_Init();
R_InitTextures();
svInit();
cvarRegisterVariable(campaign);
cvarRegisterVariable(horde);
cvarRegisterVariable(sv_cheats);
deathmatch.value = 1;
deathmatch.string = "1";
console.log = quiet;
sample("subsystems initialised (16 client slots)");

console.log = () => {};
if (lazy) COM_SetLazyPakSize(0);
if (await COM_AddPakSequence(pak) === 0) throw new Error("no pak");
locInit();
console.log = quiet;
sample("pak loaded");

console.log = () => {};
const t0 = performance.now();
await COM_EnsureFile("maps/" + map + ".bsp");
svSpawnServer(map);
const spawnMs = performance.now() - t0;
console.log = quiet;
if (sv.active !== true) throw new Error("map did not spawn");
sample("map " + map + " spawned");

console.log(JSON.stringify({ map, lazy, spawnMs: +spawnMs.toFixed(1), rows }));

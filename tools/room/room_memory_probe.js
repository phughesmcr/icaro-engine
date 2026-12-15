// Memory attribution for one room: the JS heap and off-heap (ArrayBuffer)
// memory after a full GC at each stage of game_server.ts's Host_Init_Server,
// without networking. Used for docs/archive/always-on-hosting.md; not part of the
// game or CI.
//
//   deno run -A --v8-flags=--expose-gc tools/room/room_memory_probe.js [map] [pak] [--lazy]
//
// --lazy opens the pak lazily (comSetLazyPakSize( 0 )), reading only the
// files the room asks for instead of holding the whole pak in memory.

const lazy = Deno.args.includes("--lazy");
const args = Deno.args.filter((a) => a !== "--lazy");
// the repository's data by default (src/platform/deno/game_data.ts)
const { GD_MAPS, GD_PAK } = await import(
  "../../src/platform/deno/game_data.ts"
);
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
await import("../../apps/room-server/game_server.ts");
const { comInitArgv } = await import("../../src/console/args.ts");
const { locInit } = await import("../../src/console/loc.ts");
const { comAddPakSequence, comEnsureFile, comSetLazyPakSize } = await import(
  "../../src/fs/game_files.ts"
);
const { cbufInit, cmdInit } = await import("../../src/console/cmd.ts");
const { hostInitCommands } = await import(
  "../../src/host/commands/register.ts"
);
const { quakeGame } = await import("../../src/games/quake/game.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
const { campaign, horde, sv_cheats } = await import(
  "../../src/sim/rules_cvars.ts"
);
const { deathmatch } = await import("../../src/sim/rules_cvars.ts");
const { cvarRegisterVariable } = await import(
  "../../src/console/cvar.ts"
);
const { memoryInit } = await import("../../src/console/flush_command.ts");
const { prInit } = await import("../../src/vm/edict.ts");
const { svInit } = await import("../../src/server/server_init.ts");
const { svSpawnServer } = await import("../../src/server/spawn.ts");
const { svs, sv, Client } = await import("../../src/server/state.ts");
const { modSetLoadClientAssets } = await import(
  "../../src/sim/model/known.ts"
);
const { modInit, rInitTextures } = await import(
  "../../src/sim/model/load.ts"
);
const { netInit } = await import("../../src/net/driver.ts");
sample("engine modules imported");

const quiet = console.log;
console.log = () => {};
comInitArgv(["game_server"]);
wireServerPorts(noClientPorts);
memoryInit();
cbufInit();
cmdInit(quakeGame.manifest.defaultCfg);
hostInitCommands(quakeGame);
// as game_server.ts: no client assets (no ClientHost is installed, so the
// host already runs as a dedicated server)
modSetLoadClientAssets(false);
svs.maxclients = 16;
svs.maxclientslimit = 16;
svs.clients = [];
for (let i = 0; i < 16; i++) svs.clients[i] = new Client();
netInit();
prInit(quakeGame.progs);
modInit();
rInitTextures();
svInit(quakeGame);
cvarRegisterVariable(campaign);
cvarRegisterVariable(horde);
cvarRegisterVariable(sv_cheats);
deathmatch.value = 1;
deathmatch.string = "1";
console.log = quiet;
sample("subsystems initialised (16 client slots)");

console.log = () => {};
if (lazy) comSetLazyPakSize(0);
if (await comAddPakSequence(pak) === 0) throw new Error("no pak");
locInit();
console.log = quiet;
sample("pak loaded");

console.log = () => {};
const t0 = performance.now();
await comEnsureFile("maps/" + map + ".bsp");
svSpawnServer(map);
const spawnMs = performance.now() - t0;
console.log = quiet;
if (sv.active !== true) throw new Error("map did not spawn");
sample("map " + map + " spawned");

console.log(JSON.stringify({ map, lazy, spawnMs: +spawnMs.toFixed(1), rows }));

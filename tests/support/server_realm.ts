// A server-only realm: the server booted with no client in the process, as
// hostInit does with no ClientHost, but with the server's registrar
// (svInitCommands and svInitClientCommands, stage 4 PR 9a) in place of the
// page's. The page's own commands (map, changelevel, save, load, restart)
// aren't registered: a test calls their server half (svMapSpawn and the rest).
// Players join as peers (net_driver.ts serverPeer). Each test file boots one.

import type { GameModule } from "../../src/game-api/game_module.ts";

const { TD_MountBase } = await import("./test_data.ts");
const { comInitArgv, comSetContent } = await import(
  "../../src/console/args.ts"
);
const { gameContent } = await import("../../src/games/registry.ts");
const { serverGame } = await import("../../src/games/server_games.ts");
const { noClientPorts, wireServerPorts } = await import(
  "../../src/wire/server.ts"
);
const { modInit, rInitTextures } = await import(
  "../../src/sim/model/load.ts"
);
const { modSetLoadClientAssets } = await import(
  "../../src/sim/model/known.ts"
);
const { hostState } = await import("../../src/host/host_state.ts");
const { clientHostState } = await import("../../src/host/client_port.ts");
const { memoryInit } = await import("../../src/console/flush_command.ts");
const { cbufInit, cmdInit } = await import("../../src/console/cmd.ts");
const { cvarFindVar, cvarRegisterVariable } = await import(
  "../../src/console/cvar.ts"
);
const { comInit } = await import("../../src/host/content_check.ts");
const { svInitClientCommands, svInitCommands } = await import(
  "../../src/server/commands/register.ts"
);
const rules = await import("../../src/sim/rules_cvars.ts");
const frameCvars = await import("../../src/host/frame_cvars.ts");
const { hostFindMaxClients } = await import("../../src/host/startup.ts");
const { hostTiming } = await import("../../src/sim/frame_clock.ts");
const { prInit } = await import("../../src/vm/progs_init.ts");
const { netInit } = await import("../../src/net/driver.ts");
const { svInit } = await import("../../src/server/server_init.ts");
const { svMapSpawn } = await import("../../src/server/commands/level.ts");
const { hostWorkerFrame } = await import("../../src/server/server_frame.ts");
const { sv } = await import("../../src/server/state.ts");
const { svSaveSpawnparms } = await import("../../src/server/client_drop.ts");
const { svSpawnServer } = await import("../../src/server/spawn.ts");
const { stubGlobal } = await import("./stub_global.ts");

/**
 * hostInitLocal's cvars, without its commands (hostInitCommands is the
 * page's registrar)
 * @see WinQuake/host.c Host_InitLocal
 */
const HOST_CVARS = [
  frameCvars.host_framerate,
  frameCvars.host_timescale,
  rules.host_maxfps,
  frameCvars.host_speeds,
  rules.sys_ticrate,
  rules.serverprofile,
  rules.fraglimit,
  rules.timelimit,
  rules.teamplay,
  rules.samelevel,
  rules.noexit,
  frameCvars.developer,
  rules.skill,
  rules.deathmatch,
  rules.coop,
  frameCvars.pausable,
  frameCvars.temp1,
  rules.sv_autosave,
  rules.sv_autosave_interval,
  rules.campaign,
  rules.horde,
  rules.sv_cheats,
];

interface ServerRealm {
  game: GameModule;
  frame: typeof frame;
  step: typeof step;
}

let booted: ServerRealm | null = null;

/**
 * Boots the server once for this file, on the base pak with argv (comArgv
 * after "quake", e.g. ["-listen", "4"]), and spawns map if given. With
 * levelCommands it also has the page's map, changelevel, restart, save and
 * load (addLevelCommands). Returns
 * the game module, frame and step.
 */
export async function serverRealm(
  { argv = [], map = null, levelCommands = false }: {
    argv?: string[];
    map?: string | null;
    levelCommands?: boolean;
  } = {},
): Promise<ServerRealm> {
  if (booted !== null) throw new Error("serverRealm: already booted");
  const args = ["quake", ...argv];
  comSetContent(gameContent);
  comInitArgv(args);
  await TD_MountBase();
  const game = serverGame(null).server;
  if (game === null) throw new Error("serverRealm: the game has no server");

  // as the server Worker (apps/web/src/server_worker.ts start)
  wireServerPorts(noClientPorts);
  modSetLoadClientAssets(false);
  hostState.hostParms = { argv: args, argc: args.length, basedir: "" };
  clientHostState.host = null;
  memoryInit();
  cbufInit();
  cmdInit(game.manifest.defaultCfg);
  comInit();
  svInitCommands();
  svInitClientCommands(game);
  if (levelCommands === true) await addLevelCommands();
  for (const v of HOST_CVARS) {
    if (cvarFindVar(v.name) === null) cvarRegisterVariable(v);
  }
  hostFindMaxClients();
  hostTiming.hostTime = 1.0;
  prInit(game.progs);
  modInit();
  {
    using _window = "window" in globalThis ?
      null :
      stubGlobal("window", { addEventListener() {} });
    netInit();
  }
  svInit(game);
  rInitTextures();
  hostState.hostInitialized = true;

  booted = { game, frame, step };
  if (map !== null) spawnMap(map);
  return booted;
}

/**
 * One server frame of dt seconds, as the server Worker runs it: false when
 * hostError or hostEndGame ended it
 */
export function frame(dt = 0.1): boolean {
  return hostWorkerFrame(dt);
}

/** n frames of dt seconds; throws if one of them ended the game */
export function step(n: number, dt = 0.1): void {
  for (let i = 0; i < n; i++) {
    if (frame(dt) !== true) throw new Error("serverRealm: the game ended");
  }
}

/** Spawns map, as `map` does on a dedicated server. */
export function spawnMap(map: string): void {
  if (svMapSpawn(map) !== true || sv.active !== true) {
    throw new Error("serverRealm: " + map + " didn't spawn");
  }
}

/**
 * Moves the game to map, as `changelevel` does once the map is there (the
 * players' parms kept). Each player signs on again (serverPeer signon).
 * @see WinQuake/host_cmd.c Host_Changelevel_f
 */
export function changeLevel(map: string): void {
  svSaveSpawnparms();
  svSpawnServer(map);
  if (sv.active !== true || sv.name !== map) {
    throw new Error("serverRealm: " + map + " didn't spawn");
  }
}

/**
 * The page's map, changelevel, restart, save and load, in the page
 * registrar's order, as the server Worker has them (hostInitCommands, with no
 * client): for the tests of what they queue and run, such as autosave and
 * autoload. None of them reaches the client.
 */
async function addLevelCommands(): Promise<void> {
  const { cmdAddCommand } = await import("../../src/console/cmd.ts");
  const level = await import("../../src/host/commands/level.ts");
  const save = await import("../../src/host/commands/save.ts");
  cmdAddCommand("map", level.hostMapF);
  cmdAddCommand("changelevel", level.hostChangelevelF);
  cmdAddCommand("restart", level.hostRestartF);
  cmdAddCommand("save", save.hostSavegameF);
  cmdAddCommand("load", save.hostLoadgameF);
}

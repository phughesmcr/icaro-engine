// Icaro Engine Game Server for Deno
// One room on one WebSocket port, with the game modules from src/. The netplay
// tool and the socket tests run it; players' rooms are hosted in their
// browsers (src/platform/browser/net/rtc_lobby.ts).
//
// Local dev:  deno task game   (from the repository root; see apps/room-server/README.md)

import { isIP } from "node:net";
import {
  comGameDirIsValid,
  sysFloatTime,
  sysPrintf,
} from "../../src/platform/sys.ts";
import {
  comAddGameDirectory,
  comAddPakSequence,
  comEnsureFile,
  comGameDirPathExists,
  comModDirs,
  comSetLooseFileBasePaths,
} from "../../src/fs/game_files.ts";
import { comRunFetched } from "../../src/fs/late_files.ts";
import { comGameSettings } from "../../src/fs/game_settings.ts";
import {
  GAME_SETTINGS_FILE,
  type GameSettings,
} from "../../src/platform/game_settings.ts";
import { saveSetGameDir } from "../../src/platform/save_names.ts";
import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../../src/console/args.ts";
import { locInit } from "../../src/console/loc.ts";
import { cbufExecute, cbufInit, cmdInit } from "../../src/console/cmd.ts";
import { hostInitCommands } from "../../src/host/commands/register.ts";
import {
  campaign,
  coop,
  deathmatch,
  horde,
  skill,
  sv_cheats,
  sys_ticrate,
  teamplay,
} from "../../src/sim/rules_cvars.ts";
import { hostShutdownServer } from "../../src/host/abort.ts";
import {
  ROOM_TICK_DEFAULT,
  type RoomClock,
  roomClockStart,
  roomNextTickIn,
  roomTickLength,
  roomTicksDue,
} from "../../src/server/room_clock.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetValue,
} from "../../src/console/cvar.ts";
import type { GameChoice } from "../../src/game-api/game_module.ts";
import { serverContentGame } from "../../src/games/server_games.ts";
import { memoryInit } from "../../src/console/flush_command.ts";
import { prInit } from "../../src/vm/progs_init.ts";
import { svInit } from "../../src/server/server_init.ts";
import { svSpawnServer } from "../../src/server/spawn.ts";
import { serverFrame } from "../../src/server/server_frame.ts";
import { Client, sv, svs } from "../../src/server/state.ts";
import { modInit, rInitTextures } from "../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../src/sim/model/known.ts";
import { netInit, netPoll } from "../../src/net/driver.ts";
import { netDrivers } from "../../src/net/socket.ts";
import { netState } from "../../src/net/globals.ts";

import {
  WS_CanSendMessage,
  WS_CanSendUnreliableMessage,
  WS_CheckNewConnections,
  WS_Close,
  WS_Init as WS_Server_Init,
  WS_IsDead,
  WS_Listen,
  WS_QGetMessage,
  WS_QSendMessage,
  WS_SendUnreliableMessage,
  WS_SetConfig,
  WS_SetSocketAllocator,
  WS_SetSocketFreer,
  WS_Shutdown,
} from "./websocket_server.ts";
import { netFreeQSocket, netNewQSocket } from "../../src/net/socket_pool.ts";
import { conDebugStart } from "../../src/console/debug.ts";
import {
  GD_DATA_DIR,
  GD_GameBaseDirectory,
  GD_MAPS,
  GD_PAK,
  GD_PakDirectory,
} from "../../src/platform/deno/game_data.ts";
import {
  DEFAULT_MAX_PLAYERS,
  GAME_OPTION_RANGES,
  MAX_PLAYERS_LIMIT,
  Room_IsRogue,
} from "../../src/games/shared/room_config.ts";
import type {
  GameOptionName,
  GameOptions,
} from "../../src/games/shared/room_config.ts";
import { hostTiming } from "../../src/sim/frame_clock.ts";
import { comArgsState } from "../../src/console/args_state.ts";
import { composeRoomConsoleLog, composeRoomServer } from "./compose.ts";

/** The game flags that load <basedir>/<name> (comGameDirArgs). */
export type GameFlag = "-rogue" | "-hipnotic" | "-quoth";

/** The server's settings, from the command line (parseArgs). */
export interface GameServerConfig {
  pakPath: string;
  port: number;
  certFile: string;
  keyFile: string;
  maxClients: number;
  maxClientsGiven: boolean;
  maxPerIp: number;
  maps: string[];
  mapGiven: boolean;
  gameFlags: GameFlag[];
  gameDir: string | null;
  conDebug: boolean;
  ip: string | null;
  wsTls: boolean;
  gameOptions: GameOptions;
  ticrate: number | null;
}

// Server configuration
export function createConfig(): GameServerConfig {
  return {
    pakPath: GD_PAK,
    port: 26000, // -port <port>: the WebSocket port (net_main.c's default)
    certFile: "cert.pem",
    keyFile: "key.pem",
    maxClients: 4,
    maxClientsGiven: false, // -maxclients or -dedicated <n>
    maxPerIp: 8, // -maxperip <n>: connections open from one address
    maps: [GD_MAPS.hub], // -map <name>[,<name>...]: several are played in turn
    mapGiven: false, // without -map, the game's icaro.json names the map
    gameFlags: [], // -rogue, -hipnotic, -quoth: load <basedir>/<name> too
    gameDir: null, // -game <dir>: load <basedir>/<dir> too (mg1, a mod...)
    conDebug: false, // -condebug: log the console to <gamedir>/qconsole.log
    ip: null, // -ip <addr>: the address to listen on (net_wins.c), else 127.0.0.1
    wsTls: false, // -wstls: wss:// with -cert/-key instead of plain ws://
    gameOptions: {}, // -coop/-teamplay/-skill/-fraglimit/-timelimit N: cvars set before the map spawns
    ticrate: null, // -ticrate <seconds>: sys_ticrate, the server tick's length
  };
}
const CONFIG = createConfig();

/**
 * Clamp -maxclients to 1..MAX_PLAYERS_LIMIT (MAX_SERVER_CLIENTS), like
 * Host_Maxplayers_f / NET_Init do in the original engine.
 */
function clampMaxClients(value: string): number {
  const n = parseInt(value, 10);
  if (Number.isFinite(n) === false) return DEFAULT_MAX_PLAYERS;
  return Math.max(1, Math.min(MAX_PLAYERS_LIMIT, n));
}

// Parse command line arguments into config (exported for tests)
export function parseArgs(
  args: readonly string[] = Deno.args,
  config: GameServerConfig = CONFIG,
): GameServerConfig {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-port" && args[i + 1]) {
      const port = parseInt(args[++i], 10);
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        config.port = port;
      }
    } else if (arg === "-maxclients" && args[i + 1]) {
      config.maxClients = clampMaxClients(args[++i]);
      config.maxClientsGiven = true;
    } else if (arg === "-dedicated") {
      // The server is always dedicated; the flag only sets the player count,
      // as host.c Host_Init: atoi of the next token, 8 when there is none or
      // it is below 1, capped at MAX_SCOREBOARD. The token is only peeked at
      // (C's COM_CheckParm), so a flag after -dedicated is still parsed.
      const next = args[i + 1];
      const n = next === undefined ? 0 : parseInt(next, 10);
      config.maxClients = n >= 1 ?
        Math.min(MAX_PLAYERS_LIMIT, n) :
        Math.min(MAX_PLAYERS_LIMIT, 8);
      // bare -dedicated only says to serve: the game may set the count
      config.maxClientsGiven ||= n >= 1;
    } else if (arg === "-map" && args[i + 1]) {
      config.maps = args[++i].split(",").map((name) => name.trim());
      config.mapGiven = true;
    } else if (arg === "-pak" && args[i + 1]) {
      config.pakPath = args[++i];
    } else if (arg === "-cert" && args[i + 1]) {
      config.certFile = args[++i];
    } else if (arg === "-key" && args[i + 1]) {
      config.keyFile = args[++i];
    } else if (arg === "-rogue" || arg === "-hipnotic" || arg === "-quoth") {
      config.gameFlags.push(arg);
    } else if (arg === "-condebug") {
      config.conDebug = true;
    } else if (arg === "-game" && args[i + 1]) {
      const dir = args[++i];
      if (isGameDirName(dir)) config.gameDir = dir;
    } else if (arg === "-ip") {
      // A missing address stays "", which configError refuses
      config.ip = args[++i] ?? "";
    } else if (arg === "-maxperip") {
      // Anything but a number from 1 to 999 becomes 0, which configError refuses
      const text = args[++i] ?? "";
      config.maxPerIp = /^[1-9][0-9]{0,2}$/.test(text) ? Number(text) : 0;
    } else if (arg === "-wstls") {
      config.wsTls = true;
    } else if (arg === "-ticrate" && args[i + 1]) {
      // the tick lengths roomTickLength takes
      const t = Number(args[++i]);
      if (t >= 0.001 && t <= 0.1) config.ticrate = t;
    } else if (
      arg.length > 1 && arg[0] === "-" &&
      Object.hasOwn(GAME_OPTION_RANGES, arg.slice(1)) &&
      args[i + 1] !== undefined
    ) {
      const name = arg.slice(1) as GameOptionName;
      const text = args[++i];
      if (/^[0-9]{1,6}$/.test(text)) {
        const [min, max] = GAME_OPTION_RANGES[name];
        // Rogue's teamplay 3..6 is checked after the loop, once -rogue or
        // -game rogue may have been read (they can come after -teamplay)
        const top = name === "teamplay" ? 6 : max;
        config.gameOptions[name] = Math.max(
          min,
          Math.min(top, parseInt(text, 10)),
        );
      }
    }
  }
  const teamplay = config.gameOptions.teamplay;
  if (
    teamplay !== undefined &&
    Room_IsRogue(config.gameFlags, config.gameDir) === false
  ) {
    config.gameOptions.teamplay = Math.min(
      teamplay,
      GAME_OPTION_RANGES.teamplay[1],
    );
  }
  return config;
}

/**
 * Why config can't start, or null.
 *
 * -ip needs an address, as net_wins.c WINS_Init (which calls Sys_Error).
 * Deviation: C's inet_addr takes IPv4 only; IPv6 is accepted too.
 */
export function configError(config: GameServerConfig): string | null {
  if (config.ip === "") {
    return "NET_Init: you must specify an IP address after -ip";
  }
  if (config.ip !== null && isIP(config.ip) === 0) {
    return config.ip + " is not a valid IP address";
  }
  if (config.maxPerIp === 0) {
    return "-maxperip needs a number from 1 to 999";
  }
  if (config.maps.includes("")) {
    return "-map needs a map name, or several separated by commas";
  }
  if (config.maps.length > 1 && config.gameOptions.coop === 1) {
    return "-map takes one map with -coop 1: the exits choose the next";
  }
  return null;
}

/**
 * A -game directory name the browser would take too (sys.ts
 * comGameDirIsValid: one path component, not id1 or a base).
 */
export function isGameDirName(dir: string): boolean {
  return comGameDirIsValid(dir);
}

/**
 * The comInitArgv arguments for config: only the game ones, since the rest
 * are this server's own and netInit would read -port from comArgv.
 */
export function gameArgv(config: GameServerConfig): string[] {
  return [
    "game_server",
    ...config.gameFlags,
    ...(config.conDebug ? ["-condebug"] : []),
    ...(config.gameDir !== null ? ["-game", config.gameDir] : []),
  ];
}

/**
 * common.c COM_InitFilesystem: <basedir>/<name> for each name, after id1, in
 * comGameDirArgs order (rogue, hipnotic, quoth, then -game). When the -pak file is in a directory named
 * id1 (as in C, and the rerelease's rerelease/id1/pak0.pak), or named as its
 * parent is (Icaro's <data>/icaro/icaro/pak0.pak), basedir is its parent
 * (LibreQuake's <data>/librequake/id1/pak0.pak gives <data>/librequake/);
 * otherwise it is the directory holding the -pak file.
 * Either separator is accepted so a Windows-style path works too.
 */
export function gameDirectories(
  pakPath: string,
  names: readonly string[],
): string[] {
  const basedir = GD_GameBaseDirectory(pakPath);
  return names.map((name) => basedir + "/" + name);
}

// Globals for game loop
let hostFrametime = 0;
let realtime = 0;

// Heartbeat tracking
let frameCount = 0;
let lastHeartbeat = 0;
const HEARTBEAT_INTERVAL = 30; // Log every 30 seconds

/**
 * Registers the rule cvars hostInitLocal would (this process never calls it)
 * and starts the room in deathmatch, so respawn() doesn't restart the server.
 * QuakeC's cvar() and Cvar_SetValue find only registered cvars. SV_SpawnServer
 * sets deathmatch back to 0 when coop is set.
 */
export function Room_RegisterRuleCvars(): void {
  for (const rule of [deathmatch, coop, teamplay, skill]) {
    if (cvarFindVar(rule.name) === null) cvarRegisterVariable(rule);
  }
  cvarSetValue("deathmatch", 1);
}

/** What the mounted game's icaro.json decides that no argument did. */
export function Room_ApplyGameSettings(
  config: GameServerConfig,
  settings: GameSettings,
): void {
  if (config.mapGiven === false && settings.firstMap !== null) {
    config.maps = [settings.firstMap];
  }
  const { players } = settings;
  if (config.maxClientsGiven === false) {
    // default is at most max already (gameSettingsParse); max caps the
    // server's own count too
    config.maxClients = players.default ?? config.maxClients;
    if (players.max !== null && config.maxClients > players.max) {
      config.maxClients = players.max;
    }
  }
  // several maps are a deathmatch rotation (configError)
  if (
    settings.rooms.type === "coop" && config.gameOptions.coop === undefined &&
    config.maps.length === 1
  ) {
    config.gameOptions.coop = 1;
  }
}

async function Host_Init_Server(choice: GameChoice) {
  // Only the game arguments go to comInitArgv (see gameArgv)
  comSetContent(choice.content);
  comInitArgv(gameArgv(CONFIG));
  // The paks come first: they may name the game (icaro-module.txt)
  // pak0.pak plus any pak1.pak, pak2.pak... next to it
  if (await comAddPakSequence(CONFIG.pakPath) === 0) {
    throw new Error("Failed to load " + CONFIG.pakPath);
  }

  const gameDirs = gameDirectories(
    CONFIG.pakPath,
    comGameDirArgs(comArgsState.comArgv),
  );
  // -condebug: <the game directory>/qconsole.log (C's com_gamedir, the last
  // one added; the base's own, id1 or Icaro's icaro, when no other is named)
  const logDir = gameDirs.length > 0 ?
    gameDirs[gameDirs.length - 1] :
    (GD_GameBaseDirectory(CONFIG.pakPath) !== GD_PakDirectory(CONFIG.pakPath) ?
      GD_PakDirectory(CONFIG.pakPath) :
      GD_GameBaseDirectory(CONFIG.pakPath) + "/id1");
  composeRoomConsoleLog(logDir);
  conDebugStart();

  // Quakespasm-Spiked comAddGameDirectory: any existing directory, with or
  // without paks
  for (const dir of gameDirs) {
    if (
      await comAddGameDirectory(dir) === 0 &&
      await comGameDirPathExists(dir) === false
    ) {
      throw new Error("The game directory " + dir + " was not found");
    }
  }

  saveSetGameDir(comModDirs()[0]?.name ?? null); // as hostInit does

  await comEnsureFile(GAME_SETTINGS_FILE); // a loose one, as the maps below
  Room_ApplyGameSettings(CONFIG, comGameSettings());

  // The game the paks name, with no client (server_games.ts)
  const chosen = choice.choose();
  sysPrintf("Game module: %s\n", chosen.manifest.name);
  const game = chosen.server;
  if (game === null) throw new Error(chosen.manifest.name + " has no server");
  composeRoomServer();

  // Initialize subsystems in order (from host.ts)
  memoryInit();
  cbufInit();
  cmdInit(game.manifest.defaultCfg);
  hostInitCommands(game); // Register prespawn, spawn, begin commands

  // Dedicated: no ClientHost (client_port.ts) is installed, so hostMapF
  // connects no local client, and no client module loads
  // No renderer and no client: models load without client assets
  modSetLoadClientAssets(false);

  // Set max clients BEFORE netInit so that it allows enough sockets
  svs.maxclients = CONFIG.maxClients;
  svs.maxclientslimit = CONFIG.maxClients;
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new Client();
  }

  // Initialize network
  WS_SetConfig({
    port: CONFIG.port,
    hostname: CONFIG.ip ?? "127.0.0.1",
    tls: CONFIG.wsTls,
    certFile: CONFIG.certFile,
    keyFile: CONFIG.keyFile,
    maxSessionsPerIp: CONFIG.maxPerIp,
  });

  // Initialize base networking (sets up loopback driver 0)
  netInit();

  // Enable listening mode (dedicated server accepts connections)
  netState.listening = true;

  netState.netNumDrivers = 2;
  netDrivers[1] = {
    name: "WebSocket Server",
    initialized: false,
    init: WS_Server_Init,
    listen: WS_Listen,
    connect: () => null, // Server doesn't connect out
    shutdown: WS_Shutdown,
    checkNewConnections: WS_CheckNewConnections,
    qGetMessage: WS_QGetMessage,
    qSendMessage: WS_QSendMessage,
    sendUnreliableMessage: WS_SendUnreliableMessage,
    canSendMessage: WS_CanSendMessage,
    canSendUnreliableMessage: WS_CanSendUnreliableMessage,
    close: WS_Close,
    isDead: WS_IsDead,
  };
  netDrivers[1].initialized = netDrivers[1].init(1);
  // The driver takes its sockets from the shared pool
  WS_SetSocketAllocator((pending, secret) => netNewQSocket(1, pending, secret));
  WS_SetSocketFreer(netFreeQSocket);

  // Initialize server systems
  prInit(game.progs);
  modInit();
  rInitTextures();
  svInit(game);

  // The 2021 re-release QuakeC reads and writes these every frame. Host_InitLocal
  // registers them on the client; this process never calls it.
  cvarRegisterVariable(campaign);
  cvarRegisterVariable(horde);
  cvarRegisterVariable(sv_cheats);

  Room_RegisterRuleCvars();
  if (CONFIG.ticrate !== null) {
    sys_ticrate.value = CONFIG.ticrate;
    sys_ticrate.string = String(CONFIG.ticrate);
  }

  // Ironwail host.c Host_Init: LOC_Init, once the game data is mounted. The
  // server resolves the 2021 rerelease's "$key" strings, so this process
  // needs the strings rather than the client.
  locInit();

  // Base paths for on-demand loose file loading (custom maps not in PAK):
  // the game directories, then the pak's own directory when it is not the
  // basedir, then the data folder's id1/ (a player's loose maps, as static/
  // was)
  comSetLooseFileBasePaths([
    ...gameDirs.reverse().map((dir: string) => dir + "/"),
    ...(GD_GameBaseDirectory(CONFIG.pakPath) !==
        GD_PakDirectory(CONFIG.pakPath) ?
      [GD_PakDirectory(CONFIG.pakPath) + "/"] :
      []),
    GD_DATA_DIR + "id1/",
  ]);

  // Resolves false when it can't bind or load its cert
  if (await netDrivers[1].listen(true) === false) {
    throw new Error(
      "WebSocket listener failed to start on port " + CONFIG.port,
    );
  }

  // Ensure the map files are available, then spawn the first. maxclients comes
  // from -maxclients (set on svs above, before svSpawnServer, so clients
  // receive it in svc_serverinfo).
  const firstMap = CONFIG.maps[0];
  const others = CONFIG.maps.slice(1);
  sysPrintf(
    "Spawning server for map: " + firstMap +
      (others.length > 0 ? ", then " + others.join(", ") : "") + "\n",
  );
  for (const map of CONFIG.maps) {
    if (await comEnsureFile("maps/" + map + ".bsp") !== true) {
      throw new Error("Map not found: maps/" + map + ".bsp");
    }
  }
  if (others.length > 0) svs.mapRotation = CONFIG.maps;
  // a map that won't load later is skipped, with the players told, not the
  // end of the room (commands/level.ts svSurviveBadMap)
  svs.survivesBadMap = true;
  const roomRules = game.roomRules;
  if (roomRules !== null) {
    roomRules.applyGameOptions(CONFIG.gameOptions);
    roomRules.applyExitRules(CONFIG.gameOptions);
  }
  svSpawnServer(firstMap);
  if (sv.active !== true) {
    throw new Error("Could not spawn map " + firstMap);
  }

  sysPrintf("\nServer initialized!\n");
}

/**
 * Count active players
 */
function countActivePlayers() {
  const clients = svs.clients;
  if (clients.length === 0) return 0;
  let count = 0;
  for (let i = 0; i < svs.maxclients; i++) {
    if (clients[i].active) {
      count++;
    }
  }
  return count;
}

/**
 * Run one server tick of `step` seconds: hostFrametime is exactly the tick's
 * length, whenever the loop got to run it (roomTicksDue).
 * @see WinQuake/host.c Host_ServerFrame
 */
function roomFrame(step: number) {
  hostFrametime = step;
  realtime += step;

  // Set frametime for physics modules
  hostTiming.hostFrametime = hostFrametime;
  // host.c Host_FilterTime's realtime: SV_SendClientMessages times its
  // keepalive nops with it
  hostTiming.realtime = realtime;

  // Heartbeat logging — runs before sv.active check so we can detect
  // whether the game loop is alive even when the server is inactive
  frameCount++;
  if (realtime - lastHeartbeat >= HEARTBEAT_INTERVAL) {
    const playerCount = countActivePlayers();
    sysPrintf(
      "[Heartbeat] time=" + Math.floor(realtime) + " frames=" + frameCount +
        " players=" + playerCount + " sv.active=" + sv.active +
        " droppedTicks=" + room_clock.dropped +
        "\n",
    );
    lastHeartbeat = realtime;
  }

  // host.c _Host_Frame: the command buffer and the net, then the server
  cbufExecute();
  comRunFetched();
  netPoll();
  if (!sv.active) return;
  serverFrame();
}

/**
 * Run one server frame and say whether the room must exit.
 *
 * A level change to a map that won't load doesn't get this far: the room
 * tells its players and plays another map (svs.survivesBadMap). What does
 * shut the server down with nothing to restart it, a hostError (a map that
 * loaded but fails while it spawns, or no map that loads at all), makes the
 * room exit rather than linger as a dead room.
 *
 * Any other throw (sysError, a JavaScript error) leaves sv.active set
 * after a half-run frame: QuakeC may have stopped mid-function and edicts
 * may be half-updated. Running more frames on that state is not
 * deterministic, and restarting the map would carry it into the next level
 * through the spawn parms. In C, Sys_Error quits the program, so the room
 * does the same: it shuts the server down (svc_disconnect to every client)
 * and exits. hostShutdownServer( true ) skips each client's own final
 * message; the port's SV_DropClient still runs QuakeC's ClientDisconnect,
 * and if that throws on the broken state the server is marked inactive
 * anyway.
 *
 * frame is injectable for tests.
 */
export function Room_RunFrame(
  frame: (step: number) => void = roomFrame,
  step = ROOM_TICK_DEFAULT,
) {
  const wasActive = sv.active === true;
  try {
    frame(step);
  } catch (error) {
    sysPrintf("Host_ServerFrame error: %s\n", String(error));
    if (sv.active === true) {
      try {
        hostShutdownServer(true);
      } catch (shutdownError) {
        sysPrintf(
          "Host_ServerFrame error: Host_ShutdownServer: %s\n",
          String(shutdownError),
        );
        sv.active = false;
      }
    }
    return true;
  }
  return wasActive && sv.active !== true;
}

/** The dedicated server's clock (roomTicksDue) */
const room_clock: RoomClock = { start: 0, step: 0, n: 0, dropped: 0 };

/**
 * tools/netplay/room_preload.ts, when it is loaded, times each tick through
 * this. Not used by the game.
 */
type room_tick_timer_t = (run: () => boolean) => () => boolean;

/**
 * Main server loop: a fixed tick of sys_ticrate seconds. Deliberate deviation
 * from WinQuake's dedicated Host_FilterTime, which runs a frame of whatever
 * time has passed once sys_ticrate has: here every tick is the same length,
 * and the loop sleeps until the next one is due, running as many as wall time
 * has accrued (ROOM_MAX_CATCHUP at most).
 */
async function runServerLoop() {
  roomClockStart(
    room_clock,
    sysFloatTime(),
    roomTickLength(sys_ticrate.value),
  );

  const tick = () => Room_RunFrame(roomFrame, room_clock.step);
  const timer = (globalThis as { __ICARO_ROOM_TICK?: room_tick_timer_t })
    .__ICARO_ROOM_TICK;
  const run = timer === undefined ? tick : timer(tick);

  const wake = () => {
    const now = sysFloatTime();
    const step = roomTickLength(sys_ticrate.value);
    const before = room_clock.dropped;
    const due = roomTicksDue(room_clock, now, step);
    // dropped time still passes for the heartbeat and keepalives
    realtime += (room_clock.dropped - before) * step;
    for (let i = 0; i < due; i++) {
      if (run()) {
        sysPrintf("Host_Error: server is no longer active, exiting\n");
        Deno.exit(1);
      }
    }

    // Timers take whole milliseconds: round up, so the wake isn't early
    const delay = Math.ceil(
      roomNextTickIn(room_clock, sysFloatTime()) * 1000,
    );
    setTimeout(wake, delay);
  };
  wake();

  // Keep process running
  await new Promise(() => {});
}

/**
 * Runs the server until the process ends, with the settings on the command
 * line. choice: the game to run and its content.
 */
export async function roomServerMain(choice: GameChoice) {
  // Reduce log write volume in production. Keep only allowlisted lines.
  (globalThis as { __ICARO_QUIET_LOGS?: boolean }).__ICARO_QUIET_LOGS = true;

  // Global unhandled rejection handler - prevent server crashes from async errors
  globalThis.addEventListener("unhandledrejection", (event) => {
    sysPrintf("Unhandled promise rejection: %s\n", String(event.reason));
    event.preventDefault(); // Prevent default crash behavior
  });

  parseArgs();
  const configProblem = configError(CONFIG);
  if (configProblem !== null) {
    console.error("Fatal error: " + configProblem);
    Deno.exit(1);
  }

  try {
    await Host_Init_Server(choice);
    await runServerLoop();
  } catch (error) {
    console.error("Fatal error:", error);
    Deno.exit(1);
  }
}

if (import.meta.main) {
  roomServerMain(serverContentGame);
}

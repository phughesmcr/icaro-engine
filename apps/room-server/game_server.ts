// Icaro Engine Game Server for Deno
// Uses the existing JavaScript game modules from src/
//
// Local dev:  deno task game   (from the repository root; see apps/room-server/README.md)
// Rooms are normally spawned by apps/lobby/lobby_server.ts via room_process_manager.ts,
// which passes scoped --allow-net/--allow-read flags.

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
  comSetLooseFileBasePaths,
} from "../../src/fs/game_files.ts";
import {
  comGameDirArgs,
  comInitArgv,
  comSetContent,
} from "../../src/console/args.ts";
import { locInit } from "../../src/console/loc.ts";
import { cbufExecute, cbufInit, cmdInit } from "../../src/console/cmd.ts";
import { hostInitCommands } from "../../src/server/host_cmd.ts";
import {
  campaign,
  horde,
  hostShutdownServer,
  sv_cheats,
  sys_ticrate,
} from "../../src/server/host_frame.ts";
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
import { chooseGame, gameContent, games } from "../../src/games/registry.ts";
import { serverContext } from "../../src/host/services.ts";
import { memoryInit } from "../../src/console/memory_init.ts";
import { prInit } from "../../src/vm/edict.ts";
import {
  svCheckForNewClients,
  svClearDatagram,
  svInit,
  svSendClientMessages,
  svSpawnServer,
} from "../../src/server/sv_main.ts";
import { svPhysics } from "../../src/server/sv_phys.ts";
import { svRunClients } from "../../src/server/player.ts";
import { qcvm } from "../../src/vm/progs_state.ts";
import {
  Client,
  coop,
  deathmatch,
  skill,
  sv,
  svs,
  teamplay,
} from "../../src/host/server_defs.ts";
import { modInit, rInitTextures } from "../../src/sim/model/load.ts";
import { modSetLoadClientAssets } from "../../src/sim/model/known.ts";
import { netInit } from "../../src/net/net_main.ts";
import { netDrivers } from "../../src/net/socket.ts";
import { netState } from "../../src/net/globals.ts";

// Import WebTransport server driver
import {
  WT_CanSendMessage,
  WT_CanSendUnreliableMessage,
  WT_CheckNewConnections,
  WT_Close,
  WT_GetMaxPendingWrites,
  WT_GetPendingConnectionCount,
  WT_Init as WT_Server_Init,
  WT_Listen,
  WT_QGetMessage,
  WT_QSendMessage,
  WT_SearchForHosts,
  WT_SendUnreliableMessage,
  WT_SetConfig,
  WT_SetSocketAllocator,
  WT_SetSocketFreer,
  WT_Shutdown,
} from "./webtransport_server.ts";
// WebSocket server driver (-wsport), for browsers without WebTransport and
// HTTP-only proxies such as a Cloudflare Tunnel
import {
  WS_CanSendMessage,
  WS_CanSendUnreliableMessage,
  WS_CheckNewConnections,
  WS_Close,
  WS_GetPendingConnectionCount,
  WS_Init as WS_Server_Init,
  WS_Listen,
  WS_QGetMessage,
  WS_QSendMessage,
  WS_SearchForHosts,
  WS_SendUnreliableMessage,
  WS_SetConfig,
  WS_SetSocketAllocator,
  WS_SetSocketFreer,
  WS_Shutdown,
} from "./websocket_server.ts";
import { netFreeQSocket, netNewQSocket } from "../../src/net/socket_pool.ts";
import {
  formatRoomStatusLine,
  ROOM_STATUS_INTERVAL_S,
} from "../../src/net/protocol/room_status.ts";
import { conDebugStart } from "../../src/console/debug.ts";
import { conDebugRegisterPort } from "../../src/platform/ports/condebug_port.ts";
import { consoleLogOpen } from "../../src/platform/deno/console_log.ts";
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
import { hostTiming } from "../../src/host/host_state.ts";
import { comArgsState } from "../../src/console/args_state.ts";

/** The game flags that load <basedir>/<name> (comGameDirArgs). */
export type GameFlag = "-rogue" | "-hipnotic" | "-quoth";

/** The server's settings, from the command line (parseArgs). */
export interface GameServerConfig {
  pakPath: string;
  port: number;
  certFile: string;
  keyFile: string;
  maxClients: number;
  defaultMap: string;
  roomId: string | null;
  idleTimeout: number;
  statusNonce: string | null;
  parentWatch: boolean;
  gameFlags: GameFlag[];
  gameDir: string | null;
  conDebug: boolean;
  wsPort: number | null;
  wsHost: string;
  ip: string | null;
  wsTls: boolean;
  noWebTransport: boolean;
  trustProxy: boolean;
  gameOptions: GameOptions;
  ticrate: number | null;
}

// Server configuration
export function createConfig(): GameServerConfig {
  return {
    pakPath: GD_PAK,
    port: 4433,
    certFile: "cert.pem",
    keyFile: "key.pem",
    maxClients: 4,
    defaultMap: GD_MAPS.hub,
    roomId: null, // Room ID if spawned by lobby server
    idleTimeout: 300, // Seconds to wait before exiting when empty (room mode)
    statusNonce: null, // Token for structured status lines to the lobby (room mode)
    parentWatch: false, // Exit when stdin closes (the lobby holds the other end)
    gameFlags: [], // -rogue, -hipnotic, -quoth: load <basedir>/<name> too
    gameDir: null, // -game <dir>: load <basedir>/<dir> too (mg1, a mod...)
    conDebug: false, // -condebug: log the console to <gamedir>/qconsole.log
    wsPort: null, // -wsport <port>: also accept WebSocket clients (TCP)
    wsHost: "127.0.0.1", // -wshost <addr>: WebSocket listen address
    ip: null, // -ip <addr>: the address the listeners bind (net_wins.c)
    wsTls: false, // -wstls: wss:// with -cert/-key instead of plain ws://
    noWebTransport: false, // -nowt: no WebTransport listener (needs -wsport; no cert unless -wstls)
    trustProxy: false, // -trustproxy: trust the forwarded client address from any peer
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
  let wsHostGiven = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-port" && args[i + 1]) {
      config.port = parseInt(args[++i], 10);
    } else if (arg === "-maxclients" && args[i + 1]) {
      config.maxClients = clampMaxClients(args[++i]);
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
    } else if (arg === "-map" && args[i + 1]) {
      config.defaultMap = args[++i];
    } else if (arg === "-pak" && args[i + 1]) {
      config.pakPath = args[++i];
    } else if (arg === "-cert" && args[i + 1]) {
      config.certFile = args[++i];
    } else if (arg === "-key" && args[i + 1]) {
      config.keyFile = args[++i];
    } else if (arg === "-room" && args[i + 1]) {
      config.roomId = args[++i];
    } else if (arg === "-idletimeout" && args[i + 1]) {
      const t = parseInt(args[++i], 10);
      if (Number.isFinite(t)) config.idleTimeout = t;
    } else if (arg === "-statusnonce" && args[i + 1]) {
      config.statusNonce = args[++i];
    } else if (arg === "-parentwatch") {
      config.parentWatch = true;
    } else if (arg === "-rogue" || arg === "-hipnotic" || arg === "-quoth") {
      config.gameFlags.push(arg);
    } else if (arg === "-condebug") {
      config.conDebug = true;
    } else if (arg === "-game" && args[i + 1]) {
      const dir = args[++i];
      if (isGameDirName(dir)) config.gameDir = dir;
    } else if (arg === "-wsport" && args[i + 1]) {
      const port = parseInt(args[++i], 10);
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        config.wsPort = port;
      }
    } else if (arg === "-wshost" && args[i + 1]) {
      config.wsHost = args[++i];
      wsHostGiven = true;
    } else if (arg === "-ip") {
      // A missing address stays "", which configError refuses
      config.ip = args[++i] ?? "";
    } else if (arg === "-wstls") {
      config.wsTls = true;
    } else if (arg === "-nowt") {
      config.noWebTransport = true;
    } else if (arg === "-trustproxy") {
      config.trustProxy = true;
    } else if (arg === "-ticrate" && args[i + 1]) {
      // the tick lengths roomTickLength takes
      const t = Number(args[++i]);
      if (t >= 0.001 && t <= 0.1) config.ticrate = t;
    } else if (
      arg.length > 1 && arg[0] === "-" &&
      Object.hasOwn(GAME_OPTION_RANGES, arg.slice(1)) &&
      args[i + 1] !== undefined
    ) {
      // The lobby has already clamped these; this re-checks them (a
      // room can also be started by hand) and ignores anything else.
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
  // -ip also moves the WebSocket listener, unless -wshost names its own
  if (config.ip !== null && config.ip !== "" && wsHostGiven === false) {
    config.wsHost = config.ip;
  }
  return config;
}

/**
 * Why config can't start, or null. A room needs at least one listener, so
 * -nowt needs -wsport.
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
  if (config.noWebTransport && config.wsPort === null) {
    return "-nowt needs -wsport: the room would have no listener";
  }
  return null;
}

/**
 * The WebSocket driver's trust settings. A lobby-spawned room is reached only
 * through the lobby's proxy, which passes the client's address as ?ip= from
 * loopback. -trustproxy is for a room that only a proxy can reach but whose
 * peer isn't loopback (a Cloudflare Container behind its Durable Object): the
 * forwarded address is then trusted from any peer.
 */
export function wsTrustConfig(config: GameServerConfig) {
  return {
    trustQueryIp: config.roomId !== null || config.trustProxy,
    trustAnyPeer: config.trustProxy,
  };
}

/**
 * A -game directory name the browser would take too (common.ts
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
 * id1 (as in C, and the rerelease's rerelease/id1/pak0.pak), basedir is its
 * parent (LibreQuake's <data>/librequake/id1/pak0.pak gives
 * <data>/librequake/); otherwise it is the directory holding the -pak file.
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

// Idle tracking for room servers
let lastActiveTime = 0;

// Structured status reporting to the lobby (room mode)
let lastStatusPlayers = -1;
let lastStatusActive: boolean | null = null;
let lastStatusTime = 0;

/**
 * Write a status line for the lobby. Bypasses sysPrintf (and so the quiet
 * log filter): the lobby relies on these to know player counts.
 */
function Room_ReportStatus(force?: boolean) {
  if (CONFIG.statusNonce === null) return;
  const players = countActivePlayers();
  const active = sv.active === true;
  if (
    force !== true && players === lastStatusPlayers &&
    active === lastStatusActive &&
    realtime - lastStatusTime < ROOM_STATUS_INTERVAL_S
  ) {
    return;
  }
  lastStatusPlayers = players;
  lastStatusActive = active;
  lastStatusTime = realtime;
  console.log(formatRoomStatusLine(CONFIG.statusNonce, { players, active }));
}

/**
 * Exit when stdin reaches EOF. The lobby spawns rooms with a piped stdin and
 * never writes to it, so EOF means the lobby process has gone away.
 */
async function Room_WatchParent() {
  const buf = new Uint8Array(256);
  try {
    while ((await Deno.stdin.read(buf)) !== null) { /* discard */ }
  } catch { /* treat errors as EOF */ }
  sysPrintf("Room %s exiting: lobby stdin closed\n", CONFIG.roomId ?? "-");
  Deno.exit(0);
}

// Heartbeat tracking
let frameCount = 0;
let lastHeartbeat = 0;
const HEARTBEAT_INTERVAL = 30; // Log every 30 seconds

/**
 * Initialize the game server
 */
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

async function Host_Init_Server() {
  sysPrintf("========================================\n");
  if (CONFIG.roomId !== null) {
    sysPrintf("Icaro Room Server [%s]\n", CONFIG.roomId);
  } else {
    sysPrintf("Icaro Game Server v1.0\n");
  }
  sysPrintf("========================================\n\n");

  // Only the game arguments go to comInitArgv (see gameArgv)
  comSetContent(gameContent);
  comInitArgv(gameArgv(CONFIG));
  // The paks come first: they may name the game (icaro-module.txt)
  sysPrintf("Loading game data...\n");
  // pak0.pak plus any pak1.pak, pak2.pak... next to it
  if (await comAddPakSequence(CONFIG.pakPath) === 0) {
    throw new Error("Failed to load " + CONFIG.pakPath);
  }

  const gameDirs = gameDirectories(
    CONFIG.pakPath,
    comGameDirArgs(comArgsState.comArgv),
  );
  // -condebug: <the game directory>/qconsole.log (C's com_gamedir, the last
  // one added; id1 when no other is named)
  const logDir = gameDirs.length > 0 ?
    gameDirs[gameDirs.length - 1] :
    GD_GameBaseDirectory(CONFIG.pakPath) + "/id1";
  conDebugRegisterPort({ open: () => consoleLogOpen(logDir) });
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

  const gameName = chooseGame();
  sysPrintf("Game module: %s\n", gameName);
  const game = games[gameName];
  serverContext.game = game;

  // Initialize subsystems in order (from host.ts)
  memoryInit();
  cbufInit();
  cmdInit(game.defaultCfg);
  hostInitCommands(game); // Register prespawn, spawn, begin commands

  // Dedicated: no ClientHost (client_host.ts) is installed, so hostMapF
  // connects no local client, and no client module loads
  // No renderer and no client: models load without client assets
  // (docs/design/engine-interfaces.md 2.2; was r_scene.isDedicated)
  modSetLoadClientAssets(false);

  // Set max clients BEFORE netInit so that it allows enough sockets
  svs.maxclients = CONFIG.maxClients;
  svs.maxclientslimit = CONFIG.maxClients;
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new Client();
  }

  // Initialize network
  sysPrintf("Configuring network...\n");
  if (CONFIG.noWebTransport) {
    sysPrintf("WebTransport listener off (-nowt): WebSocket only\n");
  } else {
    WT_SetConfig({
      port: CONFIG.port,
      hostname: CONFIG.ip,
      certFile: CONFIG.certFile,
      keyFile: CONFIG.keyFile,
    });
  }

  // Initialize base networking (sets up loopback driver 0)
  netInit();

  // Enable listening mode (dedicated server accepts connections)
  netState.listening = true;

  // Register server WebTransport driver (driver 1). With -nowt it is never
  // initialized, so the net loops skip it; it still replaces the client
  // driver netInit put in this slot.
  netState.netNumDrivers = 2;
  netDrivers[1] = {
    name: "WebTransport Server",
    initialized: false,
    init: WT_Server_Init,
    listen: WT_Listen,
    searchForHosts: WT_SearchForHosts,
    connect: () => null, // Server doesn't connect out
    shutdown: WT_Shutdown,
    checkNewConnections: WT_CheckNewConnections,
    qGetMessage: WT_QGetMessage,
    qSendMessage: WT_QSendMessage,
    sendUnreliableMessage: WT_SendUnreliableMessage,
    canSendMessage: WT_CanSendMessage,
    canSendUnreliableMessage: WT_CanSendUnreliableMessage,
    close: WT_Close,
  };

  // Initialize the server driver
  netDrivers[1].initialized = CONFIG.noWebTransport === false &&
    netDrivers[1].init(1);

  // Pass the socket allocator and freer to the WebTransport driver so it uses
  // the shared pool. Each driver's allocator also counts the other's sockets
  // still waiting to be accepted (NET-1).
  WT_SetSocketAllocator((pending) =>
    netNewQSocket(1, pending + WS_GetPendingConnectionCount())
  );
  WT_SetSocketFreer(netFreeQSocket);

  // Register the WebSocket server driver (driver 2) when -wsport is given
  if (CONFIG.wsPort !== null) {
    WS_SetConfig({
      port: CONFIG.wsPort,
      hostname: CONFIG.wsHost,
      tls: CONFIG.wsTls,
      certFile: CONFIG.certFile,
      keyFile: CONFIG.keyFile,
      ...wsTrustConfig(CONFIG),
    });
    netState.netNumDrivers = 3;
    netDrivers[2] = {
      name: "WebSocket Server",
      initialized: false,
      init: WS_Server_Init,
      listen: WS_Listen,
      searchForHosts: WS_SearchForHosts,
      connect: () => null, // Server doesn't connect out
      shutdown: WS_Shutdown,
      checkNewConnections: WS_CheckNewConnections,
      qGetMessage: WS_QGetMessage,
      qSendMessage: WS_QSendMessage,
      sendUnreliableMessage: WS_SendUnreliableMessage,
      canSendMessage: WS_CanSendMessage,
      canSendUnreliableMessage: WS_CanSendUnreliableMessage,
      close: WS_Close,
    };
    netDrivers[2].initialized = netDrivers[2].init(2);
    WS_SetSocketAllocator((pending) =>
      netNewQSocket(2, pending + WT_GetPendingConnectionCount())
    );
    WS_SetSocketFreer(netFreeQSocket);
  }

  // Initialize server systems
  prInit(game.progs);
  modInit();
  rInitTextures();
  svInit();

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
  sysPrintf("Deathmatch mode enabled (deathmatch=%d)\n", deathmatch.value);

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

  // Start listening for connections. Each resolves false when it can't bind
  // or load its cert. The lobby counts the room ready at its first status
  // line with active: true, which main() writes only after this function
  // returns, so with every listener up and the map loaded.
  if (CONFIG.wsPort !== null && await netDrivers[2].listen(true) === false) {
    throw new Error(
      "WebSocket listener failed to start on port " + CONFIG.wsPort,
    );
  }
  if (
    CONFIG.noWebTransport === false &&
    await netDrivers[1].listen(true) === false
  ) {
    throw new Error(
      "WebTransport listener failed to start on port " + CONFIG.port,
    );
  }

  // Ensure the default map file is available, then spawn. maxclients comes
  // from -maxclients (set on svs above, before svSpawnServer, so clients
  // receive it in svc_serverinfo).
  sysPrintf("Spawning server for map: " + CONFIG.defaultMap + "\n");
  if (await comEnsureFile("maps/" + CONFIG.defaultMap + ".bsp") !== true) {
    throw new Error("Map not found: maps/" + CONFIG.defaultMap + ".bsp");
  }
  const roomRules = game.roomRules;
  if (roomRules !== null) {
    roomRules.applyGameOptions(CONFIG.gameOptions);
    roomRules.applyExitRules(CONFIG.gameOptions);
  }
  svSpawnServer(CONFIG.defaultMap);
  if (sv.active !== true) {
    throw new Error("Could not spawn map " + CONFIG.defaultMap);
  }

  sysPrintf("\nServer initialized!\n");
  sysPrintf(
    "  Port: " +
      (CONFIG.noWebTransport ?
        "off (WebSocket " + CONFIG.wsPort + ")" :
        CONFIG.port) +
      "\n",
  );
  sysPrintf("  Max clients: " + CONFIG.maxClients + "\n");
  sysPrintf("  Map: " + CONFIG.defaultMap + "\n\n");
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
function hostServerFrame(step: number) {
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
    const maxPW = WT_GetMaxPendingWrites();
    sysPrintf(
      "[Heartbeat] time=" + Math.floor(realtime) + " frames=" + frameCount +
        " players=" + playerCount + " sv.active=" + sv.active +
        " maxPendingWrites=" + maxPW + " droppedTicks=" + room_clock.dropped +
        "\n",
    );
    lastHeartbeat = realtime;
  }

  // Track activity for room servers (idle timeout). Rooms nobody joins
  // exit too: lastActiveTime starts at the first frame.
  if (CONFIG.roomId !== null && CONFIG.idleTimeout > 0) {
    if (countActivePlayers() > 0) {
      lastActiveTime = realtime;
    } else if (realtime - lastActiveTime > CONFIG.idleTimeout) {
      sysPrintf(
        "Room %s idle for %d seconds, shutting down\n",
        CONFIG.roomId,
        Math.floor(realtime - lastActiveTime),
      );
      Deno.exit(0);
    }
  }

  if (!sv.active) return;

  // host.c Host_ServerFrame: run the world state. QuakeC's frametime is the
  // tick's length (svRunCmd sets it to each move's while it runs one).
  if (qcvm.prGlobalStruct !== null) {
    qcvm.prGlobalStruct.frametime = step;
  }

  // Set the time and clear the general datagram
  svClearDatagram();

  // Run command buffer
  cbufExecute();

  // Check for new connections
  svCheckForNewClients();

  // Read client messages and run client commands
  const t0 = performance.now();
  svRunClients();
  const t1 = performance.now();

  // Run physics
  svPhysics();
  const t2 = performance.now();

  // Send messages to all clients
  svSendClientMessages();
  const t3 = performance.now();

  // Debug: log ticks that take longer than the tick
  const total = t3 - t0;
  if (total > step * 1000 || frameCount <= 5) {
    sysPrintf(
      "[FrameTiming] RunClients=" + (t1 - t0).toFixed(1) + "ms Physics=" +
        (t2 - t1).toFixed(1) + "ms Send=" + (t3 - t2).toFixed(1) + "ms total=" +
        total.toFixed(1) + "ms\n",
    );
  }
}

/**
 * Run one server frame and say whether the room must exit.
 *
 * hostError (or a failed level change) shuts the server down and nothing
 * restarts it, so the room exits rather than linger as a dead room.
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
  frame: (step: number) => void = hostServerFrame,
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

  sysPrintf(
    "Starting server loop at " + Math.round(1 / room_clock.step) +
      " Hz (sys_ticrate " + room_clock.step + ")...\n",
  );

  let ticks = 0;
  const tick = () => {
    ticks++;
    // Log the first ticks and then every 20 seconds or so, to detect when the
    // game loop stops
    if (ticks <= 10 || ticks % 1200 === 0) {
      sysPrintf("[GameLoop] Tick #%d\n", ticks);
    }
    return Room_RunFrame(hostServerFrame, room_clock.step);
  };
  const timer = (globalThis as { __ICARO_ROOM_TICK?: room_tick_timer_t })
    .__ICARO_ROOM_TICK;
  const run = timer === undefined ? tick : timer(tick);

  const wake = () => {
    const now = sysFloatTime();
    const step = roomTickLength(sys_ticrate.value);
    const before = room_clock.dropped;
    const due = roomTicksDue(room_clock, now, step);
    // dropped time still passes for the heartbeat, idle timeout and
    // keepalives
    realtime += (room_clock.dropped - before) * step;
    for (let i = 0; i < due; i++) {
      // The lobby frees the port and id when the process exits.
      if (run()) {
        Room_ReportStatus(true);
        sysPrintf("Host_Error: server is no longer active, exiting\n");
        Deno.exit(1);
      }
    }

    Room_ReportStatus(false);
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
 * Entry point
 */
async function main() {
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

  if (CONFIG.parentWatch) {
    Room_WatchParent();
  }

  try {
    await Host_Init_Server();
    Room_ReportStatus(true);
    await runServerLoop();
  } catch (error) {
    console.error("Fatal error:", error);
    Deno.exit(1);
  }
}

if (import.meta.main) {
  main();
}

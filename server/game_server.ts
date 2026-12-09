// Icaro Engine Game Server for Deno
// Uses the existing JavaScript game modules from src/
//
// Local dev:  deno task game   (from the repository root; see server/README.md)
// Rooms are normally spawned by lobby/lobby_server.ts via room_process_manager.ts,
// which passes scoped --allow-net/--allow-read flags.

import { isIP } from "node:net";
import { Sys_FloatTime, Sys_Printf } from "../src/platform/sys.ts";
import {
  COM_AddGameDirectory,
  COM_AddPakSequence,
  COM_EnsureFile,
  COM_SetLooseFileBasePaths,
} from "../src/core/pak.ts";
import {
  COM_GameDirArgs,
  COM_GameDirIsValid,
  COM_InitArgv,
  COM_SetContent,
  LOC_Init,
} from "../src/core/common.ts";
import { Cbuf_Execute, Cbuf_Init, Cmd_Init } from "../src/core/cmd.ts";
import { Host_InitCommands } from "../src/core/host_cmd.ts";
import {
  campaign,
  coop,
  deathmatch,
  horde,
  Host_ShutdownServer,
  skill,
  sv_cheats,
  sys_ticrate,
  teamplay,
} from "../src/core/host.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_SetValue,
} from "../src/core/cvar.ts";
import { chooseGame, gameContent, games } from "../src/app/games.ts";
import { server_context } from "../src/core/server_context.ts";
import { Memory_Init } from "../src/core/zone.ts";
import { ED_FindField, PR_Init } from "../src/core/progs/pr_edict.ts";
import {
  SV_CheckForNewClients,
  SV_ClearDatagram,
  SV_Init,
  SV_SendClientMessages,
  SV_SpawnServer,
} from "../src/core/server/sv_main.ts";
import { fileNavCache } from "./nav_cache.ts";
import { SV_SetNavCache } from "../src/core/server/sv_nav.ts";
import { SV_Physics } from "../src/core/server/sv_phys.ts";
import { SV_RunClients } from "../src/core/server/sv_user.ts";
import { client_t, sv, svs } from "../src/core/server/server.ts";
import {
  Mod_Init,
  Mod_SetLoadClientAssets,
  R_InitTextures,
} from "../src/core/model/model.ts";
import { NET_Init } from "../src/core/net/net_main.ts";
import { net_drivers } from "../src/core/net/net.ts";
import { net_state } from "../src/core/net/net_state.ts";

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
  WT_SetDriverLevel,
  WT_SetSocketAllocator,
  WT_SetSocketFreer,
  WT_Shutdown,
} from "./net_webtransport_server.ts";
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
  WS_SetDriverLevel,
  WS_SetSocketAllocator,
  WS_SetSocketFreer,
  WS_Shutdown,
} from "./net_websocket_server.ts";
import { NET_FreeQSocket, NET_NewQSocket } from "../src/core/net/net_main.ts";
import {
  DEFAULT_MAX_PLAYERS,
  formatRoomStatusLine,
  GAME_OPTION_RANGES,
  MAX_PLAYERS_LIMIT,
  ROOM_STATUS_INTERVAL_S,
} from "./room_process_manager.ts";
import {
  GD_BASE_PAK,
  GD_DATA_DIR,
  GD_GameBaseDirectory,
  GD_MAPS,
  GD_PAK,
  GD_PakDirectory,
} from "../gamedata/game_data.ts";
import { Room_IsRogue } from "./room_config.ts";
import type { GameOptionName, GameOptions } from "./room_config.ts";
import { host_timing } from "../src/core/host_state.ts";
import { com_args_state } from "../src/core/com_args_state.ts";

/** The game flags that load <basedir>/<name> (COM_GameDirArgs). */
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
  /** -npc <base url>: the model the NPC's brain asks (server/npc_brain.ts) */
  npcUrl: string | null;
  /** The -npc value that is not an http(s) URL ("" if none followed), or null */
  npcUrlBad: string | null;
  /** -npcmodel <id>: the model id sent with each request */
  npcModel: string;
  /** -npcthink: let the model reason before it answers (slower) */
  npcThink: boolean;
  /** -npcbudget <tokens>: most tokens it reasons for; 0 for no limit */
  npcBudget: number;
  /** -npcchatter <0|1>: npc_chatter, or null to leave it */
  npcChatter: number | null;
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
    npcUrl: null, // -npc <url>: run games/npc's brain against this OpenAI-compatible model
    npcUrlBad: null, // a bad -npc value, which configError refuses
    npcModel: "default", // -npcmodel <id>
    npcThink: false, // -npcthink
    npcBudget: 0, // -npcbudget <tokens>
    npcChatter: null, // -npcchatter <0|1>
    wsPort: null, // -wsport <port>: also accept WebSocket clients (TCP)
    wsHost: "127.0.0.1", // -wshost <addr>: WebSocket listen address
    ip: null, // -ip <addr>: the address the listeners bind (net_wins.c)
    wsTls: false, // -wstls: wss:// with -cert/-key instead of plain ws://
    noWebTransport: false, // -nowt: no WebTransport listener (needs -wsport; no cert unless -wstls)
    trustProxy: false, // -trustproxy: trust the forwarded client address from any peer
    gameOptions: {}, // -coop/-teamplay/-skill/-fraglimit/-timelimit N: cvars set before the map spawns
    ticrate: null, // -ticrate <seconds>: sys_ticrate, the server frame's period
  };
}
const CONFIG = createConfig();

/**
 * Clamp -maxclients to 1..MAX_PLAYERS_LIMIT (MAX_SCOREBOARD), like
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
    } else if (arg === "-map" && args[i + 1]) {
      config.defaultMap = args[++i];
    } else if (arg === "-pak" && args[i + 1]) {
      config.pakPath = args[++i];
    } else if (arg === "-base" && args[i + 1] === "icaro") {
      // Icaro's own base (<data>/icaro/id1/pak0.pak) instead of LibreQuake
      config.pakPath = GD_BASE_PAK;
      i++;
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
    } else if (arg === "-game" && args[i + 1]) {
      const dir = args[++i];
      if (isGameDirName(dir)) config.gameDir = dir;
    } else if (arg === "-npc") {
      // A missing or bad URL stays in npcUrlBad, which configError refuses
      const url = args[++i] ?? "";
      if (isNpcUrl(url)) config.npcUrl = url;
      else config.npcUrlBad = url;
    } else if (arg === "-npcmodel" && args[i + 1]) {
      config.npcModel = args[++i];
    } else if (arg === "-npcthink") {
      config.npcThink = true;
    } else if (arg === "-npcchatter" && args[i + 1]) {
      const n = Number(args[++i]);
      if (n === 0 || n === 1) config.npcChatter = n;
    } else if (arg === "-npcbudget" && args[i + 1]) {
      const n = parseInt(args[++i], 10);
      if (Number.isInteger(n) && n >= 0 && n <= 8192) config.npcBudget = n;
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
      // Host_ServerFrame clamps its frametime to 0.001..0.1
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
  if (config.npcUrlBad !== null) {
    return "-npc needs an http(s) URL, such as http://127.0.0.1:8080/v1" +
      (config.npcUrlBad === "" ? "" : ', not "' + config.npcUrlBad + '"');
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
 * An http(s) URL for -npc. The npc Deno task's permission set
 * (`permissions.npc` in deno.json) lets it reach only 127.0.0.1 ports 8080,
 * 1234 and 11434 (llama.cpp, LM Studio, Ollama): another host or port needs
 * its own --allow-net, and until then the brain's requests are refused and
 * logged.
 */
export function isNpcUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * A -game directory name the browser would take too (common.ts
 * COM_GameDirIsValid: one path component, not id1 or a base).
 */
export function isGameDirName(dir: string): boolean {
  return COM_GameDirIsValid(dir);
}

/**
 * The COM_InitArgv arguments for config: only the game ones, since the rest
 * are this server's own and NET_Init would read -port from com_argv.
 */
export function gameArgv(config: GameServerConfig): string[] {
  return [
    "game_server",
    ...config.gameFlags,
    ...(config.gameDir !== null ? ["-game", config.gameDir] : []),
  ];
}

/**
 * common.c COM_InitFilesystem: <basedir>/<name> for each name, after id1, in
 * COM_GameDirArgs order (rogue, hipnotic, quoth, then -game). When the -pak file is in a directory named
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
let host_frametime = 0;
let realtime = 0;
let oldrealtime = 0;

/** The NPC's brain, set by -npc (server/npc_brain.ts) */
let npc: { step(): void } | null = null;

// Idle tracking for room servers
let lastActiveTime = 0;

// Structured status reporting to the lobby (room mode)
let lastStatusPlayers = -1;
let lastStatusActive: boolean | null = null;
let lastStatusTime = 0;

/**
 * Write a status line for the lobby. Bypasses Sys_Printf (and so the quiet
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
  Sys_Printf("Room %s exiting: lobby stdin closed\n", CONFIG.roomId ?? "-");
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
 * Registers the rule cvars Host_InitLocal would (this process never calls it)
 * and starts the room in deathmatch, so respawn() doesn't restart the server.
 * QuakeC's cvar() and Cvar_SetValue find only registered cvars. SV_SpawnServer
 * sets deathmatch back to 0 when coop is set.
 */
export function Room_RegisterRuleCvars(): void {
  for (const rule of [deathmatch, coop, teamplay, skill]) {
    if (Cvar_FindVar(rule.name) === null) Cvar_RegisterVariable(rule);
  }
  Cvar_SetValue("deathmatch", 1);
}

async function Host_Init_Server() {
  Sys_Printf("========================================\n");
  if (CONFIG.roomId !== null) {
    Sys_Printf("Icaro Room Server [%s]\n", CONFIG.roomId);
  } else {
    Sys_Printf("Icaro Game Server v1.0\n");
  }
  Sys_Printf("========================================\n\n");

  // Only the game arguments go to COM_InitArgv (see gameArgv)
  COM_SetContent(gameContent);
  COM_InitArgv(gameArgv(CONFIG));
  // The paks come first: they may name the game (icaro-module.txt)
  Sys_Printf("Loading game data...\n");
  // pak0.pak plus any pak1.pak, pak2.pak... next to it
  if (await COM_AddPakSequence(CONFIG.pakPath) === 0) {
    throw new Error("Failed to load " + CONFIG.pakPath);
  }

  const gameDirs = gameDirectories(
    CONFIG.pakPath,
    COM_GameDirArgs(com_args_state.com_argv),
  );
  for (const dir of gameDirs) {
    if (await COM_AddGameDirectory(dir) === 0) {
      throw new Error("The game directory " + dir + " needs its pak0.pak");
    }
  }

  const gameName = chooseGame();
  Sys_Printf("Game module: %s\n", gameName);
  const game = games[gameName];
  server_context.game = game;

  // Initialize subsystems in order (from host.ts)
  Memory_Init();
  Cbuf_Init();
  Cmd_Init(game.defaultCfg);
  Host_InitCommands(game); // Register prespawn, spawn, begin commands

  // Dedicated: no ClientHost (client_host.ts) is installed, so Host_Map_f
  // connects no local client, and no client module loads
  // No renderer and no client: models load without client assets
  // (docs/design/engine-interfaces.md 2.2; was r_scene.isDedicated)
  Mod_SetLoadClientAssets(false);

  // Set max clients BEFORE NET_Init so socket pool is properly sized
  svs.maxclients = CONFIG.maxClients;
  svs.maxclientslimit = CONFIG.maxClients;
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new client_t();
  }

  // Initialize network
  Sys_Printf("Configuring network...\n");
  if (CONFIG.noWebTransport) {
    Sys_Printf("WebTransport listener off (-nowt): WebSocket only\n");
  } else {
    WT_SetConfig({
      port: CONFIG.port,
      hostname: CONFIG.ip,
      certFile: CONFIG.certFile,
      keyFile: CONFIG.keyFile,
    });
  }

  // Initialize base networking (sets up loopback driver 0)
  NET_Init();

  // Enable listening mode (dedicated server accepts connections)
  net_state.listening = true;

  // Register server WebTransport driver (driver 1). With -nowt it is never
  // initialized, so the net loops skip it; it still replaces the client
  // driver NET_Init put in this slot.
  // Nothing reads controlSock; 0 is net_driver_t's default.
  net_state.net_numdrivers = 2;
  net_drivers[1] = {
    name: "WebTransport Server",
    initialized: false,
    controlSock: 0,
    Init: WT_Server_Init,
    Listen: WT_Listen,
    SearchForHosts: WT_SearchForHosts,
    Connect: () => null, // Server doesn't connect out
    Shutdown: WT_Shutdown,
    CheckNewConnections: WT_CheckNewConnections,
    QGetMessage: WT_QGetMessage,
    QSendMessage: WT_QSendMessage,
    SendUnreliableMessage: WT_SendUnreliableMessage,
    CanSendMessage: WT_CanSendMessage,
    CanSendUnreliableMessage: WT_CanSendUnreliableMessage,
    Close: WT_Close,
  };

  // Initialize the server driver
  const controlSocket = CONFIG.noWebTransport ? -1 : net_drivers[1].Init();
  if (controlSocket !== -1) {
    net_drivers[1].initialized = true;
    net_drivers[1].controlSock = controlSocket;
  }

  // Set driver level to 1 (WebTransport) for server operations
  net_state.net_driverlevel = 1;
  WT_SetDriverLevel(1);

  // Pass the socket allocator and freer to the WebTransport driver so it uses
  // the shared pool. Each driver's allocator also counts the other's sockets
  // still waiting to be accepted (NET-1).
  WT_SetSocketAllocator((pending) =>
    NET_NewQSocket(pending + WS_GetPendingConnectionCount())
  );
  WT_SetSocketFreer(NET_FreeQSocket);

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
    net_state.net_numdrivers = 3;
    net_drivers[2] = {
      name: "WebSocket Server",
      initialized: false,
      controlSock: 0,
      Init: WS_Server_Init,
      Listen: WS_Listen,
      SearchForHosts: WS_SearchForHosts,
      Connect: () => null, // Server doesn't connect out
      Shutdown: WS_Shutdown,
      CheckNewConnections: WS_CheckNewConnections,
      QGetMessage: WS_QGetMessage,
      QSendMessage: WS_QSendMessage,
      SendUnreliableMessage: WS_SendUnreliableMessage,
      CanSendMessage: WS_CanSendMessage,
      CanSendUnreliableMessage: WS_CanSendUnreliableMessage,
      Close: WS_Close,
    };
    if (net_drivers[2].Init() !== -1) {
      net_drivers[2].initialized = true;
    }
    WS_SetDriverLevel(2);
    WS_SetSocketAllocator((pending) =>
      NET_NewQSocket(pending + WT_GetPendingConnectionCount())
    );
    WS_SetSocketFreer(NET_FreeQSocket);
  }

  // Initialize server systems
  PR_Init(game.progs);
  Mod_Init();
  R_InitTextures();
  SV_Init();
  SV_SetNavCache(fileNavCache());

  // The 2021 re-release QuakeC reads and writes these every frame. Host_InitLocal
  // registers them on the client; this process never calls it.
  Cvar_RegisterVariable(campaign);
  Cvar_RegisterVariable(horde);
  Cvar_RegisterVariable(sv_cheats);

  Room_RegisterRuleCvars();
  if (CONFIG.ticrate !== null) {
    sys_ticrate.value = CONFIG.ticrate;
    sys_ticrate.string = String(CONFIG.ticrate);
  }
  Sys_Printf("Deathmatch mode enabled (deathmatch=%d)\n", deathmatch.value);

  // Ironwail host.c Host_Init: LOC_Init, once the game data is mounted. The
  // server resolves the 2021 rerelease's "$key" strings, so this process
  // needs the strings rather than the client.
  LOC_Init();

  // Base paths for on-demand loose file loading (custom maps not in PAK):
  // the game directories, then the pak's own directory when it is not the
  // basedir, then the data folder's id1/ (a player's loose maps, as static/
  // was)
  COM_SetLooseFileBasePaths([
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
  if (CONFIG.wsPort !== null && await net_drivers[2].Listen(true) === false) {
    throw new Error(
      "WebSocket listener failed to start on port " + CONFIG.wsPort,
    );
  }
  if (
    CONFIG.noWebTransport === false &&
    await net_drivers[1].Listen(true) === false
  ) {
    throw new Error(
      "WebTransport listener failed to start on port " + CONFIG.port,
    );
  }

  // Ensure the default map file is available, then spawn. maxclients comes
  // from -maxclients (set on svs above, before SV_SpawnServer, so clients
  // receive it in svc_serverinfo).
  Sys_Printf("Spawning server for map: " + CONFIG.defaultMap + "\n");
  if (await COM_EnsureFile("maps/" + CONFIG.defaultMap + ".bsp") !== true) {
    throw new Error("Map not found: maps/" + CONFIG.defaultMap + ".bsp");
  }
  const roomRules = game.roomRules;
  if (roomRules !== null) {
    roomRules.applyGameOptions(CONFIG.gameOptions);
    roomRules.applyExitRules(CONFIG.gameOptions);
  }
  SV_SpawnServer(CONFIG.defaultMap);
  if (sv.active !== true) {
    throw new Error("Could not spawn map " + CONFIG.defaultMap);
  }

  // Only with -npc, or a progs.dat with a companion's barks to say: an
  // ordinary room never loads the NPC code or dials out
  if (CONFIG.npcUrl !== null || ED_FindField("comp_bark_id") !== null) {
    const { startNpc } = await import("./npc_tactics.ts");
    npc = startNpc(
      CONFIG.npcUrl,
      CONFIG.npcModel,
      CONFIG.npcThink ?
        {
          thinking: true,
          thinkingBudget: CONFIG.npcBudget > 0 ? CONFIG.npcBudget : null,
          timeoutMs: 30000,
        } :
        {},
    );
    if (CONFIG.npcChatter !== null) {
      Cvar_SetValue("npc_chatter", CONFIG.npcChatter);
    }
    // console.log: Sys_Printf's quiet filter would hide it
    if (CONFIG.npcUrl !== null) {
      console.log(
        "NPC brain: asking " + CONFIG.npcUrl + " as model " + CONFIG.npcModel +
          (CONFIG.npcThink ?
            ", thinking" +
            (CONFIG.npcBudget > 0 ?
              " up to " + CONFIG.npcBudget + " tokens" :
              "") :
            ""),
      );
    }
  }

  Sys_Printf("\nServer initialized!\n");
  Sys_Printf(
    "  Port: " +
      (CONFIG.noWebTransport ?
        "off (WebSocket " + CONFIG.wsPort + ")" :
        CONFIG.port) +
      "\n",
  );
  Sys_Printf("  Max clients: " + CONFIG.maxClients + "\n");
  Sys_Printf("  Map: " + CONFIG.defaultMap + "\n\n");
}

/**
 * Count active players
 */
function countActivePlayers() {
  const clients = svs.clients;
  if (clients === null) return 0;
  let count = 0;
  for (let i = 0; i < svs.maxclients; i++) {
    if (clients[i].active) {
      count++;
    }
  }
  return count;
}

/**
 * Run a single server frame
 */
function Host_ServerFrame() {
  // Update time
  const newtime = Sys_FloatTime();
  host_frametime = newtime - oldrealtime;
  oldrealtime = newtime;

  // Clamp frametime
  if (host_frametime > 0.1) host_frametime = 0.1;
  if (host_frametime < 0.001) host_frametime = 0.001;

  realtime += host_frametime;

  // Set frametime for physics modules
  host_timing.host_frametime = host_frametime;
  // host.c Host_FilterTime's realtime: SV_SendClientMessages times its
  // keepalive nops with it
  host_timing.realtime = realtime;

  // Heartbeat logging — runs before sv.active check so we can detect
  // whether the game loop is alive even when the server is inactive
  frameCount++;
  if (realtime - lastHeartbeat >= HEARTBEAT_INTERVAL) {
    const playerCount = countActivePlayers();
    const maxPW = WT_GetMaxPendingWrites();
    Sys_Printf(
      "[Heartbeat] time=" + Math.floor(realtime) + " frames=" + frameCount +
        " players=" + playerCount + " sv.active=" + sv.active +
        " maxPendingWrites=" + maxPW + "\n",
    );
    lastHeartbeat = realtime;
  }

  // Track activity for room servers (idle timeout). Rooms nobody joins
  // exit too: lastActiveTime starts at the first frame.
  if (CONFIG.roomId !== null && CONFIG.idleTimeout > 0) {
    if (countActivePlayers() > 0) {
      lastActiveTime = realtime;
    } else if (realtime - lastActiveTime > CONFIG.idleTimeout) {
      Sys_Printf(
        "Room %s idle for %d seconds, shutting down\n",
        CONFIG.roomId,
        Math.floor(realtime - lastActiveTime),
      );
      Deno.exit(0);
    }
  }

  if (!sv.active) return;

  // Set the time and clear the general datagram
  SV_ClearDatagram();

  // Run command buffer
  Cbuf_Execute();

  // Check for new connections
  SV_CheckForNewClients();

  // Read client messages and run client commands
  const t0 = performance.now();
  SV_RunClients();
  const t1 = performance.now();

  // Run physics
  SV_Physics();
  const t2 = performance.now();

  // The NPC's brain looks at the world; its request runs in the background
  if (npc !== null) npc.step();

  // Send messages to all clients
  SV_SendClientMessages();
  const t3 = performance.now();

  // Debug: log slow frames
  const total = t3 - t0;
  if (total > 20 || frameCount <= 5) {
    Sys_Printf(
      "[FrameTiming] RunClients=" + (t1 - t0).toFixed(1) + "ms Physics=" +
        (t2 - t1).toFixed(1) + "ms Send=" + (t3 - t2).toFixed(1) + "ms total=" +
        total.toFixed(1) + "ms\n",
    );
  }
}

/**
 * Run one server frame and say whether the room must exit.
 *
 * Host_Error (or a failed level change) shuts the server down and nothing
 * restarts it, so the room exits rather than linger as a dead room.
 *
 * Any other throw (Sys_Error, a JavaScript error) leaves sv.active set
 * after a half-run frame: QuakeC may have stopped mid-function and edicts
 * may be half-updated. Running more frames on that state is not
 * deterministic, and restarting the map would carry it into the next level
 * through the spawn parms. In C, Sys_Error quits the program, so the room
 * does the same: it shuts the server down (svc_disconnect to every client)
 * and exits. Host_ShutdownServer( true ) skips each client's own final
 * message; the port's SV_DropClient still runs QuakeC's ClientDisconnect,
 * and if that throws on the broken state the server is marked inactive
 * anyway.
 *
 * frame is injectable for tests.
 */
export function Room_RunFrame(frame = Host_ServerFrame) {
  const wasActive = sv.active === true;
  try {
    frame();
  } catch (error) {
    Sys_Printf("Host_ServerFrame error: %s\n", String(error));
    if (sv.active === true) {
      try {
        Host_ShutdownServer(true);
      } catch (shutdownError) {
        Sys_Printf(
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

/**
 * Main server loop
 */
async function runServerLoop() {
  oldrealtime = Sys_FloatTime();

  const ticrate = sys_ticrate.value; // default 0.05 = 20Hz
  const tickInterval = ticrate * 1000;
  Sys_Printf(
    "Starting server loop at " + (1 / ticrate) + " Hz (sys_ticrate " + ticrate +
      ")...\n",
  );

  let gameLoopCallCount = 0;

  setInterval(() => {
    gameLoopCallCount++;

    // Log every call to detect when game loop stops
    if (gameLoopCallCount <= 10 || gameLoopCallCount % 100 === 0) {
      Sys_Printf("[GameLoop] Call #%d\n", gameLoopCallCount);
    }

    // The lobby frees the port and id when the process exits.
    if (Room_RunFrame()) {
      Room_ReportStatus(true);
      Sys_Printf("Host_Error: server is no longer active, exiting\n");
      Deno.exit(1);
    }

    Room_ReportStatus(false);
  }, tickInterval);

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
    Sys_Printf("Unhandled promise rejection: %s\n", String(event.reason));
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

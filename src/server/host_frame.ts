// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// coordinates spawning and killing of local servers

import { URL_SAFE } from "../platform/trust.ts";
import { CONTENTS_LAVA, CONTENTS_SLIME } from "../sim/model/bspfile.ts";
import { sysError, sysFloatTime, sysPrintf } from "../platform/sys.ts";
import { inputRegisterPort } from "../platform/ports/input_port.ts";
import {
  storageGetSetting,
  storageSetSetting,
} from "../platform/ports/storage_port.ts";
import { storageRegisterPort } from "../platform/ports/userdata_port.ts";
import { comInit } from "../host/engine_init.ts";
import { comSetHostError, szClear } from "../net/sizebuf.ts";
import {
  conDPrintf,
  conPrintf,
  conSetPrintFunctions,
} from "../console/print.ts";
import { msgWriteByte } from "../net/msg_io.ts";
import { qAtoi } from "../util/tokenize.ts";
import { locInit, locShutdown } from "../console/loc.ts";
import { svc_disconnect } from "../net/protocol/protocol_defs.ts";
import { MAX_SERVER_CLIENTS } from "../sim/engine_defs.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetServerBroadcast,
  cvarSetValue,
  cvarWriteVariables,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  cbufAddText,
  cbufExecute,
  cbufInit,
  cbufInsertText,
  cbufIsEmpty,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
  cmdExists,
  cmdInit,
  cmdSetExecFilter,
} from "../console/cmd.ts";
import { memoryInit } from "../console/memory_init.ts";
import { HostEndGame, HostError } from "../host/error.ts";
import {
  comFindFile,
  comLoadFile,
  comModDirs,
  comPreloadLooseConfigs,
} from "../fs/game_files.ts";
import { BASE_PATH_ID } from "../fs/pak_format.ts";
import { keyInit, keyWriteBindings } from "../console/keys/keys.ts";
import {
  conDPrintf as RealConDPrintf,
  conInit,
  conPrintf as RealConPrintf,
} from "../console/console.ts";
import { sprintf } from "../console/sprintf.ts";
import { USER_FILE_PREFIX } from "../console/console_host.ts";
import { prInit } from "../vm/edict.ts";
import { modClearAll, modInit, rInitTextures } from "../sim/model/load.ts";
import {
  netCanSendMessage,
  netGetMessage,
  netInit,
  netPoll,
  netSendMessage,
  netSendToAll,
  netShutdown,
} from "../net/net_main.ts";
import {
  svCheckForNewClients,
  svClearDatagram,
  svDropClient,
  svInit,
  svSendClientMessages,
} from "./sv_main.ts";
import { svRunClients } from "./player.ts";
import { svPhysics } from "./sv_phys.ts";
import { prCloseFiles } from "../vm/builtins/files.ts";
import {
  Client,
  coop,
  deathmatch,
  FL_GODMODE,
  FL_NOTARGET,
  fraglimit,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  skill,
  sv,
  svClearServer,
  svs,
  teamplay,
  timelimit,
} from "../host/server_defs.ts";
import { serverContext } from "../host/services.ts";
import { svBroadcastPrintf } from "./messages.ts";
import {
  ca_connected,
  ca_disconnected,
  type ClientHost,
  clientHostState,
} from "../host/client_port.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { gameClientState } from "../host/game_client.ts";
import { hostInitCommands, hostMaybeOfferContinue } from "./host_cmd.ts";
import { hostState, hostTiming, type QuakeParms } from "../host/host_state.ts";
import {
  clQcvm,
  prClearProgs,
  prGlobalStruct,
  prSwitchQCVM,
  qcvm,
  svQcvm,
} from "../vm/progs_state.ts";
import { localClient } from "../host/local_player.ts";
import { localServer, localServerLink } from "../host/local_server.ts";
import { comCheckParm, comMissionPacks } from "../console/args.ts";
import { comArgsState } from "../console/args_state.ts";

// A server can always be started, even if the system started out as a client
// to a remote system.
//
// A client can NOT be started if the system started as a dedicated server.
//
// Memory is cleared / released when a server or client begins, not when they end.

// hostParms, hostInitialized, hostBasepal and hostColormap are hostState's
// fields, and the timing globals hostTiming's (host_state.ts). C's
// host_client is the client of the command context (cmd_state.ts).

let oldrealtime = 0;

const host_framerate = new Cvar("host_framerate", "0"); // set for slow motion
// johnfitz: scales game time (0.5 = half speed); 0 is off
export const host_timescale = new Cvar("host_timescale", "0");
// QuakeSpasm/Ironwail: render frame cap. Values above 72, or 0 (uncapped),
// turn on renderer/network isolation (see _Host_FilterTime): frames draw at
// the display's rate (requestAnimationFrame) while the game ticks at 72 Hz.
// The default is Ironwail's 250 (QuakeSpasm's is 72), so 90/120/165 Hz
// displays don't skip frames; 72 or below keeps WinQuake's single loop, and
// 0 removes the cap for displays above 250 Hz.
export const host_maxfps = new Cvar(
  "host_maxfps",
  "250",
  true,
  false,
  URL_SAFE,
);
export const host_speeds = new Cvar("host_speeds", "0"); // set for running times

// The dedicated server's fixed tick (apps/room-server/game_server.ts). Deliberate
// deviation: WinQuake's default is 0.05 (20 Hz); Icaro's rooms tick at 60 Hz.
// The string is 1/60 to the last digit, so the tick is exactly 1/60 s.
export const sys_ticrate = new Cvar("sys_ticrate", String(1 / 60));
export const serverprofile = new Cvar("serverprofile", "0");

export const samelevel = new Cvar("samelevel", "0");
export const noexit = new Cvar("noexit", "0", false, true);

const developer = new Cvar("developer", "0");

const pausable = new Cvar("pausable", "1");

const temp1 = new Cvar("temp1", "0");

// Ironwail host.c (it registers them in sv_main.c SV_Init)
export const sv_autosave = new Cvar("sv_autosave", "1", true);
export const sv_autosave_interval = new Cvar(
  "sv_autosave_interval",
  "30",
  true,
);

// for the 2021 re-release (Ironwail host.c): its StartFrame writes campaign
// every frame, mg1 reads horde, and every progs reads sv_cheats
export const campaign = new Cvar("campaign", "0");
export const horde = new Cvar("horde", "0");
export const sv_cheats = new Cvar("sv_cheats", "0");

/**
 * Renderer/network isolation (QuakeSpasm/Ironwail host_netinterval, Max_Fps_f).
 * When it is on, render frames run at up to host_maxfps while clSendCmd and
 * the local server frame run at their own 72 Hz tick.
 *
 * host_netinterval: the tick length, or 0 when off (WinQuake's single loop)
 * hostNetframetime: the length of this frame's tick, which clSendMove sends
 * 	as msec. It equals hostFrametime when isolation is off.
 * hostNetaccum: game time not yet ticked. Client prediction runs a partial
 * 	command of this length so the view moves between ticks.
 */
export const HOST_NETINTERVAL = 1.0 / 72.0;
let hostRenderaccum = 0;
/** @see Ironwail Quake/host.c host_rawframetime */
let hostRawframetime = 0;
// render time since the view last turned (clAccumulateCmd)
let hostLookframetime = 0;

/**
 * This clears all the memory used by both the client and server, but does
 * not reinitialize anything.
 * @see WinQuake/host.c Host_ClearMemory
 */
export function hostClearMemory() {
  conDPrintf("Clearing memory\n");
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.clearMemory();
  modClearAll();

  // JS doesn't have hunk memory to free (GC handles it)

  if (clhost !== null) clhost.cls.signon = 0;

  // Clear sv and cl structures - in JS we reset key fields
  // sv is reset in svSpawnServer via Object.assign
  // cl is reset in clClearState
}

/** @see WinQuake/host.c Host_InitLocal */
function hostInitLocal(game: GameModule): void {
  hostInitCommands(game);

  cvarRegisterVariable(host_framerate);
  cvarRegisterVariable(host_timescale); // johnfitz
  cvarRegisterVariable(host_maxfps);
  cvarRegisterVariable(host_speeds);
  cvarRegisterVariable(sys_ticrate);
  cvarRegisterVariable(serverprofile);

  cvarRegisterVariable(fraglimit);
  cvarRegisterVariable(timelimit);
  cvarRegisterVariable(teamplay);

  cvarRegisterVariable(samelevel);
  cvarRegisterVariable(noexit);

  cvarRegisterVariable(developer);

  cvarRegisterVariable(skill);
  cvarRegisterVariable(deathmatch);
  cvarRegisterVariable(coop);

  cvarRegisterVariable(pausable);

  cvarRegisterVariable(temp1);
  cvarRegisterVariable(sv_autosave);
  cvarRegisterVariable(sv_autosave_interval);

  cvarRegisterVariable(campaign);
  cvarRegisterVariable(horde);
  cvarRegisterVariable(sv_cheats);

  // No flags: a remote server's stuffcmd must not write
  cmdAddCommand("writeconfig", hostWriteConfigF);

  hostFindMaxClients();

  hostTiming.hostTime = 1.0; // so a think at time 0 won't get called
}

/**
 * Mirrors WinQuake/host.c Host_FindMaxClients, without -dedicated: the
 * dedicated room is apps/room-server/game_server.ts, which never runs hostInit. In the
 * browser, apps/web/src/main.ts passes -listen from ?listen=N.
 * @see WinQuake/host.c Host_FindMaxClients
 */
export function hostFindMaxClients() {
  svs.maxclients = 1;

  const i = comCheckParm("-listen");
  if (i !== 0) {
    if (i !== comArgsState.comArgc - 1) {
      svs.maxclients = qAtoi(comArgsState.comArgv[i + 1]);
    } else {
      svs.maxclients = 8;
    }
  }

  if (svs.maxclients < 1) {
    svs.maxclients = 8;
  } else if (svs.maxclients > MAX_SERVER_CLIENTS) {
    svs.maxclients = MAX_SERVER_CLIENTS;
  }

  svs.maxclientslimit = svs.maxclients;
  if (svs.maxclientslimit < 4) {
    svs.maxclientslimit = 4;
  }

  // Allocate client slots
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new Client();
  }

  // C sets ca_dedicated here for -dedicated; with no client there's no cls
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.cls.state = ca_disconnected;

  if (svs.maxclients > 1) {
    cvarSetValue("deathmatch", 1.0);
  } else {
    cvarSetValue("deathmatch", 0.0);
  }
}

// Startup configs

/**
 * Web-only: WASD, space, mouse, zoom and always run, over the base's
 * default.cfg. Deviation: z holds Ironwail's +zoom; Ironwail's and id's
 * F11 zoom bind is the browser's fullscreen key.
 */
const WEB_DEFAULTS = "bind w +forward\n" +
  "bind s +back\n" +
  "bind a +moveleft\n" +
  "bind d +moveright\n" +
  "bind SPACE +jump\n" +
  "bind MOUSE1 +attack\n" +
  "bind z +zoom\n" +
  "cl_forwardspeed 400\n" +
  "cl_backspeed 400\n";

let hostWebdefaultsDone = false;
let hostSavedconfigDone = false;

// Saved configs. QuakeSpasm writes config.cfg, and writeconfig's files, into
// com_gamedir, and exec reads the first one on the search path, so each game
// directory has its own, and one without reads that of a directory below it,
// down to id1's. Here they are settings-store keys: id1's carry no directory
// suffix. Every ?base= content is id1.

const CONFIG_STORAGE_KEY = "quake_config";

/** The settings key of a directory's config.cfg; null is id1 */
function hostConfigKeyFor(dir: string | null): string {
  return dir === null || dir === "id1" ?
    CONFIG_STORAGE_KEY :
    CONFIG_STORAGE_KEY + "_" + dir;
}

/** The settings key of a directory's file from writeconfig; null is id1 */
function hostUserFileKeyFor(dir: string | null, name: string): string {
  return dir === null || dir === "id1" ?
    USER_FILE_PREFIX + name :
    USER_FILE_PREFIX + dir + "/" + name;
}

/** The settings key the running game's config is saved under */
function hostConfigKey(): string {
  return hostConfigKeyFor(comModDirs()[0]?.name ?? null);
}

storageRegisterPort({
  configKey: hostConfigKey,
  gameDirs: () => comModDirs().map((dir) => dir.name),
});

/**
 * A saved config without the lines for cvars that don't exist here, which would
 * each print "Unknown command". Not C: every base shares id1's config, and the
 * game modules don't register the same cvars (Quake's hudstyle). The module that
 * has one still finds its value, which cvar.ts keeps under a key of its own.
 */
function hostDropUnknownCvars(config: string): string {
  return config.split("\n").filter((line) => {
    const cvar = /^([^\s"]+) "[^"]*"$/.exec(line); // as cvarWriteVariables
    return cvar === null || cvarFindVar(cvar[1]) !== null ||
      cmdExists(cvar[1]);
  }).join("\n");
}

/**
 * The stored text exec runs for name, or null for the game's own file. The
 * directories are tried first searched first, as in C: in each, the stored
 * text, then, if file is true, the game's file when it is that directory's.
 * Deviation from QuakeSpasm, which searches a directory's paks before its
 * loose files: a stored text beats a pak's file of the same directory, as
 * Ironwail's ironwail.cfg does. A loose file has no directory here (pathId
 * 0), so a stored one beats it.
 */
function hostStoredFile(
  name: string,
  file: boolean,
  keyFor: (dir: string | null) => string,
): string | null {
  const found = file ? comFindFile(name) : null;
  for (const dir of comModDirs()) {
    const stored = storageGetSetting(keyFor(dir.name));
    if (stored !== null) return stored;
    if (found !== null && found.pathId === dir.pathId) return null;
  }
  return storageGetSetting(keyFor(null));
}

/**
 * Web-only: what exec runs for the startup configs (cmdSetExecFilter).
 *
 * default.cfg gets WEB_DEFAULTS after the base's copy (or the embedded one),
 * which unbinds all and binds id's keys, and before a game directory's own, so
 * a mod's binds and cvars win. A mod's default.cfg that starts with unbindall
 * therefore drops them. Deviation: id's mission packs' own default.cfg,
 * id's 1996 binds after an unbindall, gets WEB_DEFAULTS after it too.
 *
 * config.cfg is the saved config in the settings store when there is one
 * (Host_StoredFile), as Ironwail's Cmd_Exec_f runs ironwail.cfg in its place.
 * It so runs where quake.rc has it, in id's order: after default.cfg, before
 * autoexec.cfg and stuffcmds.
 *
 * Any other *.cfg is the one writeconfig left in the settings store, if it
 * did, in place of the game's file (C writes a loose file into the game
 * directory). Not default.cfg, whose copy in a pak beats a loose one in C.
 */
function hostExecFilter(name: string, text: string | null): string | null {
  if (name === "default.cfg" && text !== null) {
    hostWebdefaultsDone = true;
    const file = comFindFile(name);
    if (file === null || file.pathId <= BASE_PATH_ID) {
      return text + "\n" + WEB_DEFAULTS;
    }
    // by the directory the file is in: a -game directory over a mission pack
    // may have no default.cfg of its own
    const dir = comModDirs().find((d) => d.pathId === file.pathId);
    return dir !== undefined &&
        comMissionPacks().some((p) => p.stockConfig && p.dir === dir.name) ?
      text + "\n" + WEB_DEFAULTS :
      WEB_DEFAULTS + text;
  }

  const lower = name.toLowerCase();
  if (lower === "config.cfg") {
    hostSavedconfigDone = true;
    const saved = hostStoredFile(lower, text !== null, hostConfigKeyFor);
    if (saved !== null) {
      conPrintf("Loaded saved config from localStorage\n");
      return hostDropUnknownCvars(saved);
    }
  }

  if (lower.endsWith(".cfg") && lower !== "default.cfg") {
    const written = hostStoredFile(
      lower,
      text !== null,
      (dir) => hostUserFileKeyFor(dir, lower),
    );
    if (written !== null) return written;
  }

  return text;
}

/**
 * Web-only: runs after quake.rc, for one that lacks "exec default.cfg" or
 * "exec config.cfg" (or is missing): the web defaults and the saved config
 * must not be lost, since hostWriteConfiguration overwrites the latter.
 */
function hostStartupConfigsEndF(): void {
  // inserted first, so it runs after whatever is inserted below
  cbufInsertText("__configsloaded\n");

  const web = hostWebdefaultsDone === false;
  if (web === false && hostSavedconfigDone === true) return;

  // inserted in reverse: the web defaults run first
  const saved = hostExecFilter("config.cfg", null);
  if (saved !== null) cbufInsertText(saved, "config.cfg");
  if (web) cbufInsertText(WEB_DEFAULTS, "default.cfg");
}

// Web-only: false until the startup configs have run. Until then the bindings
// and cvars are not the player's, and saving them would lose the saved config.
let hostConfigsLoaded = false;

function hostConfigsLoadedF(): void {
  hostConfigsLoaded = true;
}

/**
 * id's host.c Host_Init queues "exec quake.rc", which runs default.cfg,
 * config.cfg, autoexec.cfg and stuffcmds. Exported for the tests.
 */
export function hostQueueStartupConfigs(): void {
  hostWebdefaultsDone = false;
  hostSavedconfigDone = false;
  hostConfigsLoaded = false;
  cmdSetExecFilter(hostExecFilter);
  if (cmdExists("__startupconfigs") === false) {
    cmdAddCommand("__startupconfigs", hostStartupConfigsEndF);
  }
  if (cmdExists("__configsloaded") === false) {
    cmdAddCommand("__configsloaded", hostConfigsLoadedF);
  }

  cbufInsertText("exec quake.rc\n");
  cbufAddText("__startupconfigs\n");
}

/**
 * Web-only: saves the config when the page is hidden or going away, once the
 * startup configs have run.
 */
function hostSaveConfigOnHide(): void {
  if (hostConfigsLoaded === true) hostWriteConfiguration();
}

/**
 * Web-only: the page events hostInit listens for. Phones can discard a hidden
 * tab with no further event, so the config is saved on hiding as well as on
 * pagehide. Exported for the tests.
 */
export function hostAddPageListeners(
  win: EventTarget,
  doc: EventTarget & { readonly visibilityState: string },
): void {
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") hostSaveConfigOnHide();
  });
  win.addEventListener("pagehide", () => {
    hostSaveConfigOnHide();
    hostPageHide();
  });
}

// hostInit

/**
 * game is the game module (GameModule, game_module.ts) the entry point
 * passes: Icaro's addition to the C signature, where the game was linked in.
 * clhost is the engine client (ClientHost, client_port.ts, which
 * clHostRegister makes), or null for a host with no client.
 * options.startupConfigs false skips quake.rc and the saved config: a server
 * Worker takes the page's cvars instead (docs/design/server-worker.md).
 * @see WinQuake/host.c Host_Init
 */
export async function hostInit(
  parms: QuakeParms,
  game: GameModule,
  clhost: ClientHost | null = null,
  options: { readonly startupConfigs?: boolean } = {},
): Promise<void> {
  hostState.hostParms = parms;
  serverContext.game = game;
  clientHostState.host = clhost;

  memoryInit();
  cbufInit();
  cmdInit(game.defaultCfg);
  if (clhost !== null) clhost.initPreLocal();
  comInit(); // registers "registered" and runs comCheckRegistered
  hostInitLocal(game);

  conPrintf("Icaro Engine Version 1.09\n");
  conPrintf("Exe: icaro-engine (JavaScript/Three.js)\n");

  if (clhost !== null) clhost.loadWad();

  keyInit();
  conInit();

  // Wire up the real console print functions so all modules use the actual console
  conSetPrintFunctions(RealConPrintf, RealConDPrintf);

  // mInit: the game client's menus
  const client = gameClientState.client;
  if (clhost !== null && client !== null) client.initMenus();
  prInit(game.progs);
  modInit();
  netInit();
  svInit();

  // Wire up cvar server broadcast callback
  cvarSetServerBroadcast(function (msg) {
    if (sv.active) {
      svBroadcastPrintf("%s", msg);
    }
  });

  rInitTextures(); // needed even for dedicated servers

  // Load palette and colormap from pak
  const paletteData = comLoadFile("gfx/palette.lmp");
  if (paletteData) {
    hostState.hostBasepal = new Uint8Array(paletteData);
  } else {
    conPrintf("Warning: gfx/palette.lmp not found\n");
  }

  const colormapData = comLoadFile("gfx/colormap.lmp");
  if (colormapData) {
    hostState.hostColormap = new Uint8Array(colormapData);
  } else {
    conPrintf("Warning: gfx/colormap.lmp not found\n");
  }

  if (clhost !== null) {
    await clhost.initClient({
      hostBasepal: hostState.hostBasepal,
      hostColormap: hostState.hostColormap,
      getHostTime: () => hostTiming.hostTime,
      getRealtime: () => hostTiming.realtime,
      getHostFrametime: () => hostTiming.hostFrametime,
      developer,
    });
  }

  // Web-only: exec reads synchronously, and loose files are fetched on
  // demand, so the game directories' loose *.cfg files load first (game_files.ts)
  if (options.startupConfigs !== false) {
    await comPreloadLooseConfigs();
    hostQueueStartupConfigs();
  }

  if (typeof window !== "undefined") {
    hostAddPageListeners(window, document);
  }

  locInit(); // for 2021 rerelease support (Ironwail host.c)

  hostState.hostInitialized = true;

  sysPrintf("Host_Init complete\n");
}

/**
 * Ironwail host.c Host_CheckAutosave: saves to autosave/<map> when the single
 * player has gone long enough without saving and is not in danger. C's
 * sv_player is the one client's edict, and qcvm->time is sv.time.
 * @see Ironwail Quake/host.c Host_CheckAutosave
 */
export function hostCheckAutosave(): void {
  const local = localClient();
  // a dedicated server has no client to save for
  if (local.present === false) return;
  if (
    sv_autosave.value === 0 || sv_autosave_interval.value <= 0 ||
    svs.maxclients !== 1 || local.intermission !== 0
  ) return;
  const client = svs.clients[0];
  if (client.active !== true || client.edict === null) return;
  const v = client.edict.v;
  const health = v.health;
  if (health <= 0) return;

  const state = sv.autosave;
  const frametime = hostTiming.hostFrametime;

  if (local.signedOn) {
    // track new secrets
    const secrets = prGlobalStruct().found_secrets;
    if (secrets !== state.prevSecrets) {
      state.prevSecrets = secrets;
      state.secretBoost = 1;
    } else {
      state.secretBoost = Math.max(0, state.secretBoost - frametime / 1.5);
    }
  }

  // track health changes (0 is "not yet seen": the player is alive here)
  if (state.prevHealth === 0) state.prevHealth = health;
  const healthChange = health - state.prevHealth;
  if (
    healthChange < 0 &&
    (healthChange < -3 || health < 100 || v.watertype === CONTENTS_SLIME ||
      v.watertype === CONTENTS_LAVA)
  ) {
    state.hurtTime = sv.time;
  }
  state.prevHealth = health;

  // track attacking
  if (v.button0 !== 0) state.shootTime = sv.time;

  // time spent with cheats active doesn't count
  if (
    v.movetype === MOVETYPE_NOCLIP ||
    ((v.flags | 0) & (FL_GODMODE | FL_NOTARGET)) !== 0
  ) {
    state.cheat += frametime;
    return;
  }

  // don't save if the player has been hurt or has fired recently
  if (sv.time - state.hurtTime < 3) return;
  if (sv.time - state.shootTime < 3) return;

  // only save when the player slows down a bit
  const velocity = v.velocity;
  const speed = Math.sqrt(
    velocity[0] * velocity[0] + velocity[1] * velocity[1] +
      velocity[2] * velocity[2],
  );
  if (speed > 100) return;

  // Copper's func_void holds the player at the bottom for a bit before
  // inflicting damage, so no longer falling doesn't mean safe
  if (v.movetype === MOVETYPE_NONE) return;

  // don't save too often
  const elapsed = sv.time - state.time - state.cheat;
  if (elapsed < 3) return;

  // the fraction of the interval already passed
  let score = elapsed / sv_autosave_interval.value;
  // save less often with low health and armor
  score *= Math.min(100, health + v.armortype * v.armorvalue) / 100;
  // boost right after picking up health
  score += Math.max(0, healthChange) / 100;
  // favour standing still or slowing down
  score -= (speed / 100) * 0.25;
  // boost after finding a secret
  score += state.secretBoost * 0.25;
  // boost after teleporting
  score += Math.min(
    1,
    Math.max(0, 1 - (sv.time - v.teleport_time) / 1.5),
  ) * 0.5;

  if (score < 1) return;

  state.time = sv.time;
  state.cheat = 0;
  cbufAddText('save "autosave/' + sv.name + '" 0\n');
}

/**
 * Runs server simulation for the current frame
 * @see WinQuake/host.c Host_ServerFrame
 */
export function hostServerFrame() {
  // run the world state
  if (qcvm.prGlobalStruct) {
    qcvm.prGlobalStruct.frametime = hostTiming.hostFrametime;
  }

  // set the time and clear the general datagram
  svClearDatagram();

  // check for new clients
  svCheckForNewClients();

  // read client messages
  svRunClients();

  // move things around and think
  // always pause in single player if in console or menus
  if (!sv.paused && (svs.maxclients > 1 || localClient().inGame)) {
    svPhysics();
  }

  // send all messages to the clients
  svSendClientMessages();

  hostCheckAutosave();
}

// hostFrame
//
// Runs all active servers

// host.c Host_Frame statics for serverprofile
let serverprofileTimetotal = 0;
let serverprofileTimecount = 0;

/** @see WinQuake/host.c Host_Frame */
export function hostFrame(time: number): void {
  if (serverprofile.value === 0) {
    _hostFrame(time);
    return;
  }

  const time1 = sysFloatTime();
  _hostFrame(time);
  const time2 = sysFloatTime();

  serverprofileTimetotal += time2 - time1;
  serverprofileTimecount++;

  if (serverprofileTimecount < 1000) {
    return;
  }

  const m = Math.trunc(
    serverprofileTimetotal * 1000 / serverprofileTimecount,
  );
  serverprofileTimecount = 0;
  serverprofileTimetotal = 0;
  let c = 0;
  const clients = svs.clients;
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i].active) {
      c++;
    }
  }

  conPrintf("serverprofile: %2i clients %2i msec\n", c, m);
}

// host.c _Host_Frame; the try/catch stands in for its setjmp(host_abortserver)
/** @see WinQuake/host.c _Host_Frame */
function _hostFrame(time: number): void {
  try {
    _hostFrameInternal(time);
  } catch (e) {
    // Host_Error and Host_EndGame throw to recover (like C's longjmp).
    // Catch and continue to next frame. A plain Error is not one of them,
    // whatever its message says.
    if (e instanceof HostError) {
      conPrintf("%s\n", e.message);
    } else if (e instanceof HostEndGame) {
      // Normal game end (demo finished, disconnect, etc.) - no need to log
    } else {
      // Unexpected error - re-throw
      throw e;
    }
  }
}

// host.c _Host_Frame statics for host_speeds
let hostSpeedsTime1 = 0;
let hostSpeedsTime2 = 0;
let hostSpeedsTime3 = 0;

let autosaveOfferDone = false;

/** Web-only: this frame's server tick, or -1 when it had none */
let hostWorkerTick = -1;
let hostWorkerTicker: ((frametime: number) => void) | null = null;

/**
 * Web-only: on a page whose server runs in a Worker, ticker is called at the
 * end of every frame that would have run hostServerFrame here, with that
 * tick's frame time, so the Worker runs the ticks this host would have
 * (docs/design/server-worker.md, Timing). null stops it.
 */
export function hostSetWorkerTicker(
  ticker: ((frametime: number) => void) | null,
): void {
  hostWorkerTicker = ticker;
}

/**
 * Web-only: a server Worker's frame, run for each tick its page posts: what
 * _Host_Frame does with no client and the frame time decided by the page.
 * Returns false when hostError or hostEndGame ended it.
 */
export function hostWorkerFrame(frametime: number): boolean {
  try {
    hostTiming.realtime += frametime;
    hostTiming.hostFrametime = frametime;
    hostTiming.hostNetframetime = frametime;
    cbufExecute();
    netPoll();
    if (sv.active) hostServerFrame();
    hostTiming.hostTime += frametime;
    return true;
  } catch (e) {
    if (e instanceof HostError) {
      conPrintf("%s\n", e.message);
      return false;
    }
    if (e instanceof HostEndGame) return false;
    throw e;
  }
}

/** Web-only: run once by the first frame that empties the command buffer */
let hostConfigDone: (() => void) | null = null;

/**
 * Web-only: calls callback once the startup command text (quake.rc with the
 * default binds and the saved config, queued by hostInit) has run, at the
 * end of the first frame that leaves the command buffer empty. A `wait` in a
 * config only delays it.
 */
export function hostSetConfigDoneCallback(
  callback: (() => void) | null,
): void {
  hostConfigDone = callback;
}

function _hostFrameInternal(time: number): void {
  // keep the random time dependent
  // Math.random() is already random in JS

  // decide the simulation time
  if (!_hostFilterTime(time)) {
    return; // don't run too fast, or packets will flood out
  }

  // allow mice, external controllers, and touch controls to update
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.beforeFrame();

  // process console commands
  cbufExecute();

  // Web-only: once quake.rc and the saved config have run (apps/web/src/main.ts: a URL's
  // ?cfg. settings go on top of them)
  if (hostConfigDone !== null && cbufIsEmpty()) {
    const callback = hostConfigDone;
    hostConfigDone = null;
    callback();
  }

  // Web-only: offer to continue the autosave once per page load (autosave.ts)
  if (autosaveOfferDone === false) {
    autosaveOfferDone = hostMaybeOfferContinue();
  }

  netPoll();

  if (hostTiming.hostNetinterval === 0) {
    hostTiming.hostNetframetime = hostTiming.hostFrametime;

    // if running the server locally, make intentions now
    if (sv.active && clhost !== null) {
      clhost.sendCmd();
    }

    // server operations

    if (sv.active) {
      hostServerFrame();
    }

    // client operations

    // if running the server remotely, send intentions now after
    // the incoming messages have been read
    if (!sv.active && clhost !== null) {
      clhost.sendCmd();
    }
    if (!sv.active) hostWorkerTick = hostTiming.hostNetframetime;
  } else {
    _hostNetFrame();
  }

  hostTiming.hostTime += hostTiming.hostFrametime;

  // fetch results from server
  if (clhost !== null && clhost.cls.state === ca_connected) {
    clhost.readFromServer();
  }

  // Web-only: the tick this frame ran for a server Worker, after the reads,
  // so what it says was read goes first (docs/design/server-worker.md)
  if (hostWorkerTick >= 0) {
    const tick = hostWorkerTick;
    hostWorkerTick = -1;
    if (hostWorkerTicker !== null) hostWorkerTicker(tick);
  }

  // update video
  if (host_speeds.value !== 0) {
    hostSpeedsTime1 = sysFloatTime();
  }

  if (clhost !== null) {
    clhost.renderFrame(host_maxfps.value, hostTiming.realtime);
  }

  if (host_speeds.value !== 0) {
    hostSpeedsTime2 = sysFloatTime();
  }

  // update audio
  if (clhost !== null) {
    clhost.updateAudio();
  }

  if (host_speeds.value !== 0) {
    const pass1 = Math.trunc((hostSpeedsTime1 - hostSpeedsTime3) * 1000);
    hostSpeedsTime3 = sysFloatTime();
    const pass2 = Math.trunc((hostSpeedsTime2 - hostSpeedsTime1) * 1000);
    const pass3 = Math.trunc((hostSpeedsTime3 - hostSpeedsTime2) * 1000);
    conPrintf(
      "%3i tot %3i server %3i gfx %3i snd\n",
      pass1 + pass2 + pass3,
      pass1,
      pass2,
      pass3,
    );
  }

  hostTiming.hostFramecount++;
}

// hostNetTickTime
//
// Renderer/network isolation: how much of the untimed game time accum (in
// seconds, this frame's time included) to run as this frame's tick, or 0 for
// no tick. The caller subtracts the result from accum. At most one tick runs
// per frame.
//
// Ironwail (_Host_Frame) runs one tick of all of accum once it reaches the
// interval. On a 90 Hz display that is a 45 Hz tick, and with frame-time
// jitter around 72 Hz it drops a tick and then runs a double one. Deliberate
// deviation: a tick is one interval, so a display at 72 Hz or faster keeps a
// 72 Hz average, with the remainder carried; a tick that comes up to 1 ms
// early still runs, which absorbs timer jitter. When frames are slower than
// the interval the tick takes all but one interval, so a 60 Hz display
// settles at one 1/60 s tick per frame and the carry never grows past one
// interval. The total of all ticks plus accum is always the total frame time.
export const HOST_NETTICK_SLACK = 0.001;

export function hostNetTickTime(accum: number, interval: number): number {
  if (accum < interval - HOST_NETTICK_SLACK) {
    return 0;
  }

  return Math.max(interval, accum - interval);
}

/**
 * QuakeSpasm/Ironwail Max_Fps_f: isolation is on when host_maxfps is above 72
 * or 0. Deviation: it is also on during a WebXR session, where the headset
 * sets the frame rate and every XR frame has to be drawn. A timedemo keeps
 * the single loop, so it runs as fast as WinQuake's.
 */
function _hostIsXRActive() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.isXRActive() === true;
}

/** cls.timedemo, false with no client */
function _hostTimeDemo() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.cls.timedemo === true;
}

function hostUpdateNetInterval() {
  const maxfps = host_maxfps.value;
  let interval = 0;
  if (
    _hostTimeDemo() === false &&
    (maxfps > 72 || maxfps <= 0 || _hostIsXRActive())
  ) {
    interval = HOST_NETINTERVAL;
  }

  if (interval === hostTiming.hostNetinterval) {
    return;
  }

  if (interval !== 0) {
    conPrintf("Using renderer/network isolation.\n");
  } else {
    conPrintf("Disabling renderer/network isolation.\n");
  }

  hostTiming.hostNetinterval = interval;
  hostTiming.hostNetaccum = 0;
  hostRenderaccum = 0;
  hostLookframetime = 0;
}

/**
 * Returns false if the time is too short to run a frame
 * (exported for tests)
 * @see WinQuake/host.c Host_FilterTime
 */
export function _hostFilterTime(time: number): boolean {
  hostTiming.realtime += time;

  hostUpdateNetInterval();

  if (hostTiming.hostNetinterval === 0) {
    // Don't run too fast - cap at 72 FPS (host_maxfps, 72 or below;
    // QuakeSpasm clamps it to 10 or more)
    // This prevents packets from flooding out and keeps physics consistent
    if (
      _hostTimeDemo() === false &&
      hostTiming.realtime - oldrealtime < 1.0 / Math.max(10, host_maxfps.value)
    ) {
      return false; // framerate is too high
    }
  } else {
    // QuakeSpasm/Ironwail Host_GetFrameInterval: cap render frames at
    // host_maxfps (0 = uncapped). A WebXR session draws every XR frame.
    const maxfps = host_maxfps.value;
    if (maxfps > 0 && _hostIsXRActive() !== true) {
      hostRenderaccum += time;
      const step = hostNetTickTime(
        hostRenderaccum,
        1.0 / Math.min(maxfps, 1000),
      );
      if (step === 0) {
        return false; // framerate is too high
      }
      hostRenderaccum -= step;
    }
  }

  hostRawframetime = hostTiming.realtime - oldrealtime;
  hostTiming.hostFrametime = hostRawframetime;
  oldrealtime = hostTiming.realtime;

  // johnfitz -- host_timescale is more intuitive than host_framerate.
  // As in Ironwail, a scaled frame skips the long/short frame clamp.
  if (host_timescale.value > 0) {
    hostTiming.hostFrametime *= host_timescale.value;
  } else if (host_framerate.value > 0) {
    hostTiming.hostFrametime = host_framerate.value;
  } else {
    // don't allow really long or short frames
    if (hostTiming.hostFrametime > 0.1) {
      hostTiming.hostFrametime = 0.1;
    }
    if (hostTiming.hostFrametime < 0.001) {
      hostTiming.hostFrametime = 0.001;
    }
  }

  return true;
}

/**
 * Ironwail _Host_Frame's network block, run instead of WinQuake's CL_SendCmd /
 * hostServerFrame calls while isolation is on. A frame with no tick only
 * turns the view (clAccumulateCmd).
 *
 * During clSendCmd hostFrametime is the render time since the view last
 * turned: this frame's, or every frame's since the last tick when
 * clAccumulateCmd couldn't turn it. So keyboard, stick and XR turning in
 * clBaseMove / inMove cover each frame once. clSendMove sends the tick's
 * length (hostNetframetime). The local server runs with hostFrametime set
 * to the tick's length.
 * (exported for tests)
 */
export function _hostNetFrame() {
  let dt = hostRawframetime;
  if (dt < 0) dt = 0;
  if (dt > 0.2) dt = 0.2; // Ironwail's CLAMP( 0.0, time, 0.2 )
  hostTiming.hostNetaccum += dt;

  const tick = hostNetTickTime(
    hostTiming.hostNetaccum,
    hostTiming.hostNetinterval,
  );
  if (tick === 0) {
    const clhost = clientHostState.host;
    if (clhost !== null && clhost.accumulateCmd()) {
      hostLookframetime = 0;
    } else {
      hostLookframetime += hostTiming.hostFrametime;
    }
    return;
  }

  hostTiming.hostNetaccum -= tick;

  // Ironwail scales the tick, so ticks keep their real-time rate and
  // each one covers more or less game time
  if (host_timescale.value > 0) {
    hostTiming.hostNetframetime = tick * host_timescale.value;
  } else if (host_framerate.value > 0) {
    hostTiming.hostNetframetime = host_framerate.value;
  } else {
    // don't allow really long ticks, as WinQuake's _Host_FilterTime
    // (Ironwail allows up to 0.2)
    hostTiming.hostNetframetime = tick > 0.1 ? 0.1 : tick;
  }

  let lookframetime = hostLookframetime + hostTiming.hostFrametime;
  if (lookframetime > 0.1) {
    lookframetime = 0.1;
  }
  hostLookframetime = 0;

  // if running the server locally, make intentions now
  if (sv.active) {
    _hostSendCmd(lookframetime);
  }

  if (sv.active) {
    const renderframetime = hostTiming.hostFrametime;
    hostTiming.hostFrametime = hostTiming.hostNetframetime;
    try {
      hostServerFrame();
    } finally {
      hostTiming.hostFrametime = renderframetime;
    }
  }

  // if running the server remotely, send intentions now after
  // the incoming messages have been read
  if (!sv.active) {
    _hostSendCmd(lookframetime);
    hostWorkerTick = hostTiming.hostNetframetime;
  }
}

// clSendCmd with hostFrametime set to lookframetime
function _hostSendCmd(lookframetime: number): void {
  const clhost = clientHostState.host;
  if (clhost === null) return;
  const renderframetime = hostTiming.hostFrametime;
  hostTiming.hostFrametime = lookframetime;
  try {
    clhost.sendCmd();
  } finally {
    hostTiming.hostFrametime = renderframetime;
  }
}

// The vsprintf of Host_Error and Host_EndGame. Deviation from C: a message
// with no arguments is left as it is, because callers join map, model and
// player names into it, and a % in one isn't a conversion.
function _hostFormatMessage(format: string, args: unknown[]): string {
  return args.length === 0 ? String(format) : sprintf(format, ...args);
}

// hostError
//
// This shuts down both the client and server
let hostErrorReentrancy = false;

/** @see WinQuake/host.c Host_Error */
export function hostError(error: string, ...args: unknown[]): never {
  const message = _hostFormatMessage(error, args);

  if (hostErrorReentrancy) {
    sysError("Host_Error: recursively entered - " + message);
  }

  hostErrorReentrancy = true;

  // Web deviation: finally, because a JavaScript exception in the shutdown
  // doesn't end the program (host_guard.ts carries on), and a flag left set
  // would make the next hostError fatal
  try {
    // Ironwail: the error may come from a client program (CSQC); the shutdown
    // below runs the server's. The client program is dropped without running
    // more of it (CSQC_Shutdown's error here would be a recursive hostError);
    // clDisconnect tidies up after it.
    prSwitchQCVM(null);
    svQcvm.prDepth = 0;
    if (clQcvm.progs !== null) prClearProgs(clQcvm);

    const clhost = clientHostState.host;
    if (clhost !== null) {
      clhost.endLoadingPlaque(); // reenable screen updates
    }

    conPrintf("Host_Error: " + message + "\n");

    if (localServer().active) {
      hostShutdownServer(false);
    }

    if (clhost !== null) {
      clhost.clDisconnect();
      clhost.cls.demonum = -1;
      clhost.cl.intermission = 0; // johnfitz (QuakeSpasm/Ironwail) -- for errors during intermissions (changelevel with no map found, etc.)
    }
  } finally {
    hostErrorReentrancy = false;
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new HostError("Host_Error: " + message);
}

// sizebuf.ts can't import this module, so szGetSpace reaches hostError
// through this hook. Installed at load so the room server, which doesn't run
// hostInit, has it too.
comSetHostError(hostError);

// The host services the server modules call up into (server/server_context.ts)
serverContext.hostError = hostError;
serverContext.hostClearMemory = hostClearMemory;
serverContext.hostShutdown = hostShutdown;
serverContext.hostShutdownServer = hostShutdownServer;

/**
 * End the current game
 * @see WinQuake/host.c Host_EndGame
 */
export function hostEndGame(format: string, ...args: unknown[]): never {
  const message = _hostFormatMessage(format, args);

  conDPrintf("Host_EndGame: %s\n", message);

  if (localServer().active) {
    hostShutdownServer(false);
  }

  const clhost = clientHostState.host;
  if (clhost !== null) {
    if (clhost.cls.demonum !== -1) {
      clhost.clNextDemo();
    } else {
      clhost.clDisconnect();
    }
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new HostEndGame("Host_EndGame: " + message);
}

// hostShutdownServer
//
// This only happens at the end of a game, not between levels

// Cached buffer for hostShutdownServer disconnect message (avoid per-call allocations)
const _shutdownBuf = new Uint8Array(4);
const _shutdownMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _shutdownBuf,
  maxsize: 4,
  cursize: 0,
};

// Web addition: set by hostPageHide. A closing tab can't wait up to 3 s for
// a backed-up connection to drain and 5 s more in netSendToAll, so it tries
// each send once. A server Worker always does: what the page has read only
// arrives between its frames, so it can't wait inside one.
let hostShutdownSkipWait = false;
let hostShutdownAlwaysSkipWait = false;

/**
 * Web-only: a server Worker's host never waits in hostShutdownServer
 * (docs/design/server-worker.md).
 */
export function hostSetShutdownNoWait(nowait: boolean): void {
  hostShutdownAlwaysSkipWait = nowait;
}

function hostShutdownNoWait(): boolean {
  return hostShutdownSkipWait === true || hostShutdownAlwaysSkipWait === true;
}

/** @see WinQuake/host.c Host_ShutdownServer */
export function hostShutdownServer(crash: boolean): void {
  if (sv.active === false) {
    // Web-only: a page whose server runs in a Worker ends it there
    const link = localServerLink();
    if (link !== null && localServer().active === true) link.shutdown(crash);
    return;
  }

  sv.active = false;

  prCloseFiles(svQcvm); // the server progs' open files, saved

  // stop all client sounds immediately
  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.state === ca_connected) {
    clhost.clDisconnect();
  }

  // flush any pending messages - like the score!!!
  const start = sysFloatTime();
  const clients = svs.clients;
  let count;
  do {
    count = 0;
    for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
      const client = clients[i];
      if (client.active && client.message.cursize > 0) {
        if (netCanSendMessage(client.netconnection)) {
          netSendMessage(client.netconnection, client.message);
          szClear(client.message);
        } else {
          netGetMessage(client.netconnection);
          count++;
        }
      }
    }

    if ((sysFloatTime() - start) > (hostShutdownNoWait() ? 0 : 3.0)) {
      break;
    }
  } while (count > 0);

  // make sure all the clients know we're disconnecting
  _shutdownMsg.cursize = 0;
  msgWriteByte(_shutdownMsg, svc_disconnect);
  count = netSendToAll(_shutdownMsg, hostShutdownNoWait() ? 0 : 5);
  if (count > 0) {
    conPrintf(
      "Host_ShutdownServer: NET_SendToAll failed for " + count + " clients\n",
    );
  }

  // drop all active clients
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i] != null && clients[i].active) {
      svDropClient(clients[i], crash);
    }
  }

  // clear structures
  svClearServer();

  // Web addition: a room hosted in this browser ends with its server
  if (clhost !== null) {
    clhost.onServerShutdown();
  }
}

/**
 * Web addition. A listen server's tab going away ends its game as quitting
 * does (hostQuitF -> clDisconnect -> hostShutdownServer), so the other
 * players get svc_disconnect instead of waiting out net_messagetimeout. A
 * page that is going away may not flush what it sends; joiners then see
 * their connection close. Single player has no one to tell. Each send is
 * tried once, with no waiting, so closing the tab doesn't hang. pagehide also
 * fires when the page enters the back-forward cache; ending the game then is
 * deliberate, since a frozen page can't serve its players. A server in a
 * Worker is asked to end the game there and the page's lobby room closes,
 * but its svc_disconnect has to come back through this page, which won't
 * wait for it: joiners see their connection close as the page unloads.
 */
export function hostPageHide() {
  const link = localServerLink();
  if (link !== null) {
    const server = localServer();
    if (server.active === true && server.maxClients > 1) link.shutdown(false);
    return;
  }
  if (sv.active === true && svs.maxclients > 1) {
    hostShutdownSkipWait = true;
    try {
      hostShutdownServer(false);
    } finally {
      hostShutdownSkipWait = false;
    }
  }
}

// hostWriteConfiguration
//
// Writes key bindings and archived cvars to localStorage, under the running
// game directory's key (QuakeSpasm writes <com_gamedir>/config.cfg)

/** @see WinQuake/host.c Host_WriteConfiguration */
export function hostWriteConfiguration(): boolean {
  if (hostState.hostInitialized !== true) {
    return false;
  }

  const config = keyWriteBindings() + cvarWriteVariables();

  if (storageSetSetting(hostConfigKey(), config) === false) {
    conPrintf("Couldn't save config.\n");
    return false;
  }
  return true;
}

/**
 * Ironwail host.c Host_WriteConfig_f and Host_WriteConfigurationToFile:
 * "writeconfig [name]". config.cfg is the saved config; another name is a user
 * file (console.ts USER_FILE_PREFIX) of the running game directory that exec
 * runs. default.cfg is refused,
 * as exec never reads a written one. Ironwail's trailing
 * vid_restart and +mlook lines are left out: there is no vid_restart here, and
 * mouse look is the archived freelook cvar.
 * @see Ironwail Quake/host.c Host_WriteConfig_f
 */
function hostWriteConfigF(): void {
  // a dedicated server has no config
  if (
    hostState.hostInitialized !== true || clientHostState.host === null
  ) {
    return;
  }

  let name = cmdArgc() >= 2 ? cmdArgv(1) : "config.cfg";
  if (name.endsWith(".cfg") === false) name += ".cfg";

  const lower = name.toLowerCase();
  const written = lower === "config.cfg" ?
    hostWriteConfiguration() :
    lower !== "default.cfg" &&
    storageSetSetting(
      hostUserFileKeyFor(comModDirs()[0]?.name ?? null, lower),
      keyWriteBindings() + cvarWriteVariables(),
    );
  conPrintf(written ? "Wrote %s.\n" : "Couldn't write %s.\n", name);
}

/**
 * Cleanly shut down everything
 * @see WinQuake/host.c Host_Shutdown
 */
export function hostShutdown() {
  if (!hostState.hostInitialized) {
    return;
  }

  hostWriteConfiguration();

  hostState.hostInitialized = false;

  // Shutdown subsystems in reverse order
  const clhost = clientHostState.host;
  if (clhost !== null) {
    clhost.shutdownClient();
  }
  netShutdown();
  locShutdown(); // Ironwail host.c

  conPrintf("Host_Shutdown complete\n");
}

inputRegisterPort({ getHostFrametime: () => hostTiming.hostFrametime });

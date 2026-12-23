// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// The host's start and end: init, the startup and saved configs, and shutdown.
//
// A server can always be started, even if the system started out as a client
// to a remote system.
//
// A client can NOT be started if the system started as a dedicated server.
//
// Memory is cleared / released when a server or client begins, not when they end.

// hostParms, hostInitialized, hostBasepal and hostColormap are hostState's
// fields, and the timing globals hostTiming's (sim/frame_clock.ts). C's
// host_client is the client of the command context (cmd_state.ts).

import { saveBase, saveSetGameDir } from "../platform/save_names.ts";
import { sysPrintf } from "../platform/sys.ts";
import {
  storageGetSetting,
  storageSetSetting,
} from "../platform/ports/storage_port.ts";
import { comInit } from "./content_check.ts";
import {
  conDPrintf,
  conPrintf,
  conSetPrintFunctions,
} from "../console/print.ts";
import { qAtoi } from "../util/tokenize.ts";
import { locInit, locShutdown } from "../console/loc.ts";
import { MAX_BROWSER_HOST_CLIENTS } from "../sim/limits.ts";
import { max_edicts } from "../vm/edict.ts";
import { localServer } from "./local_server.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetCallback,
  cvarSetValue,
  cvarWriteVariables,
} from "../console/cvar.ts";
import {
  cbufAddText,
  cbufInit,
  cbufInsertText,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
  cmdExists,
  cmdInit,
  cmdSetExecFilter,
} from "../console/cmd.ts";
import { memoryInit } from "../console/flush_command.ts";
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
import { USER_FILE_PREFIX } from "../console/console_state.ts";
import { prInit } from "../vm/progs_init.ts";
import { modClearAll, modInit, rInitTextures } from "../sim/model/load.ts";
import { netInit, netShutdown } from "../net/driver.ts";
import {
  campaign,
  coop,
  deathmatch,
  fraglimit,
  horde,
  host_maxfps,
  noexit,
  samelevel,
  serverprofile,
  skill,
  sv_autosave,
  sv_autosave_interval,
  sv_cheats,
  sys_ticrate,
  teamplay,
  timelimit,
} from "../sim/rules_cvars.ts";
import {
  ca_disconnected,
  type ClientHost,
  clientHostState,
} from "./client_port.ts";
import type { HostGame } from "../game-api/game_module.ts";
import { gameClientState } from "./game_client.ts";
import { hostInitCommands } from "./commands/register.ts";
import { hostState, type QuakeParms } from "./host_state.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { comCheckParm, comMissionPacks } from "../console/args.ts";
import { comArgsState } from "../console/args_state.ts";
import { hostPageHide } from "./abort.ts";
import { hostServerState } from "./server_port.ts";
import {
  developer,
  host_framerate,
  host_speeds,
  host_timescale,
  pausable,
  temp1,
} from "./frame_cvars.ts";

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

/** @see Ironwail Quake/host.c Max_Edicts_f */
export function hostMaxEdictsChanged(): void {
  if (localServer().active === true) {
    conPrintf(
      "Changes to max_edicts will not take effect until the next time a map is loaded.\n",
    );
  }
}

/** @see WinQuake/host.c Host_InitLocal */
function hostInitLocal(game: HostGame): void {
  hostInitCommands(game);

  // The page registers max_edicts in prInit without a server, so the
  // callback is set here (src/vm doesn't know the server's state)
  cvarSetCallback(max_edicts, hostMaxEdictsChanged);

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
  let maxClients = 1;

  const i = comCheckParm("-listen");
  if (i !== 0) {
    if (i !== comArgsState.comArgc - 1) {
      maxClients = qAtoi(comArgsState.comArgv[i + 1]);
    } else {
      maxClients = 8;
    }
  }

  if (maxClients < 1) {
    maxClients = 8;
  } else if (maxClients > MAX_BROWSER_HOST_CLIENTS) {
    maxClients = MAX_BROWSER_HOST_CLIENTS;
  }

  const server = hostServerState.server;
  if (server !== null) {
    server.allocClients(maxClients);
  }

  // C sets ca_dedicated here for -dedicated; with no client there's no cls
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.cls.state = ca_disconnected;

  if (maxClients > 1) {
    cvarSetValue("deathmatch", 1.0);
  } else {
    cvarSetValue("deathmatch", 0.0);
  }
}

// Startup configs

/**
 * Web-only: WASD, space, mouse and zoom, over the base's
 * default.cfg. Deviation: z holds Ironwail's +zoom; Ironwail's and id's
 * F11 zoom bind is the browser's fullscreen key.
 */
const WEB_DEFAULTS = "bind w +forward\n" +
  "bind s +back\n" +
  "bind a +moveleft\n" +
  "bind d +moveright\n" +
  "bind SPACE +jump\n" +
  "bind MOUSE1 +attack\n" +
  "bind z +zoom\n";

let hostWebdefaultsDone = false;
let hostSavedconfigDone = false;

// Saved configs. QuakeSpasm writes config.cfg, and writeconfig's files, into
// com_gamedir, and exec reads the first one on the search path, so each game
// directory has its own, and one without reads that of a directory below it,
// down to the base's own (id1, or Icaro's icaro, whose keys have no
// directory: comModDirs leaves it out). Here they are settings-store keys, named by the ?base=
// content as well (saveBase), since each base is a game of its own: one base
// never reads another's. id's data's are quake_config and quake_config_<dir>,
// another base's <base>_config and <base>_config_<dir> (icaro_config).
// writeconfig's files: id's data's icaro_file_<name> and
// icaro_file_<dir>/<name>, another base's <base>_files_<name> and
// <base>_files_<dir>/<name>; "files", as <base>_file_ is id's prefix for Icaro.
// No key of one base is another's: no base is named quake, and no base's name
// has an underscore, so each prefix ends where the base's name does.

/** The key prefix of the running base's configs, or of its files */
function hostStorePrefix(kind: "config" | "file"): string {
  const base = saveBase();
  if (base === "") return kind === "config" ? "quake_config" : USER_FILE_PREFIX;
  return base + (kind === "config" ? "_config" : "_files_");
}

/** The settings key of a directory's config.cfg; null is the base's own (id1 or icaro) */
function hostConfigKeyFor(dir: string | null): string {
  const prefix = hostStorePrefix("config");
  return dir === null || dir === "id1" ? prefix : prefix + "_" + dir;
}

/** The settings key of a directory's file from writeconfig; null is the base's own (id1 or icaro) */
function hostUserFileKeyFor(dir: string | null, name: string): string {
  const prefix = hostStorePrefix("file");
  return dir === null || dir === "id1" ?
    prefix + name :
    prefix + dir + "/" + name;
}

/** The settings key the running game's config is saved under */
export function hostConfigKey(): string {
  return hostConfigKeyFor(comModDirs()[0]?.name ?? null);
}

/** storagePort.gameDirs: the game directories' names, first searched first. */
export function hostGameDirs(): string[] {
  return comModDirs().map((dir) => dir.name);
}

/**
 * A saved config without the lines for cvars that don't exist here, which would
 * each print "Unknown command". Not C: a game directory with no config of its
 * own reads the one below's, whose game module may not register the same cvars
 * (Quake's hudstyle). The module that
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
 * Worker takes the page's cvars instead.
 * @see WinQuake/host.c Host_Init
 */
export async function hostInit(
  parms: QuakeParms,
  game: HostGame,
  clhost: ClientHost | null = null,
  options: { readonly startupConfigs?: boolean } = {},
): Promise<void> {
  hostState.hostParms = parms;

  clientHostState.host = clhost;

  memoryInit();
  cbufInit();
  cmdInit(game.manifest.defaultCfg);
  if (clhost !== null) clhost.initPreLocal();
  comInit(); // registers "registered" and runs comCheckRegistered
  // the directories are mounted: saves are this one's
  saveSetGameDir(comModDirs()[0]?.name ?? null);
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
  const server = hostServerState.server;
  if (server !== null) server.init(game);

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

  // Web-only: not before the startup configs have run, as on hiding the page.
  // The bindings aren't the player's yet, and with cfg_unbindall the saved
  // config would leave every key unbound. C instead skips a dedicated server.
  if (hostConfigsLoaded === true) hostWriteConfiguration();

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

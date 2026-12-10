// Origin: WinQuake/host.c; QuakeSpasm Quake/host.c; Ironwail Quake/host.c
// coordinates spawning and killing of local servers

import { URL_SAFE } from "../../platform/trust.ts";
import { CONTENTS_LAVA, CONTENTS_SLIME } from "../model/bspfile.ts";
import { Sys_Error, Sys_FloatTime, Sys_Printf } from "../../platform/sys.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import {
  Storage_GetSetting,
  Storage_SetSetting,
} from "../../platform/ports/storage_port.ts";
import { STORAGE_RegisterPort } from "../../platform/ports/userdata_port.ts";
import {
  COM_CheckParm,
  COM_Init,
  COM_SetHostError,
  Con_DPrintf,
  Con_Printf,
  Con_SetPrintFunctions,
  MSG_WriteByte,
  Q_atoi,
  SZ_Clear,
} from "../common/common.ts";
import { LOC_Init, LOC_Shutdown } from "../common/loc.ts";
import { svc_disconnect } from "../common/protocol_defs.ts";
import { MAX_SCOREBOARD } from "../common/engine_defs.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_SetServerBroadcast,
  Cvar_SetValue,
  cvar_t,
  Cvar_WriteVariables,
} from "../console/cvar.ts";
import {
  Cbuf_AddText,
  Cbuf_Execute,
  Cbuf_Init,
  Cbuf_InsertText,
  Cbuf_IsEmpty,
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Argv,
  Cmd_Exists,
  Cmd_Init,
  Cmd_SetExecFilter,
} from "../console/cmd.ts";
import { Memory_Init } from "../common/zone.ts";
import { HostEndGame, HostError } from "./host_error.ts";
import {
  COM_FindFile,
  COM_LoadFile,
  COM_ModDirs,
  COM_PreloadLooseConfigs,
} from "../pak/pak.ts";
import { BASE_PATH_ID } from "../pak/pak_format.ts";
import { keyInit, keyWriteBindings } from "../keys/keys.ts";
import {
  Con_DPrintf as RealConDPrintf,
  Con_Init,
  Con_Printf as RealConPrintf,
  sprintf,
} from "../console/console.ts";
import { USER_FILE_PREFIX } from "../console/console_host.ts";
import { PR_Init } from "../progs/pr_edict.ts";
import { Mod_ClearAll, Mod_Init, R_InitTextures } from "../model/model.ts";
import {
  NET_CanSendMessage,
  NET_GetMessage,
  NET_Init,
  NET_Poll,
  NET_SendMessage,
  NET_SendToAll,
  NET_Shutdown,
} from "../net/net_main.ts";
import {
  SV_CheckForNewClients,
  SV_ClearDatagram,
  SV_DropClient,
  SV_Init,
  SV_SendClientMessages,
} from "../server/sv_main.ts";
import { SV_RunClients } from "../server/sv_user.ts";
import { SV_Physics } from "../server/sv_phys.ts";
import { PR_CloseFiles } from "../server/pr_files.ts";
import {
  client_t,
  coop,
  deathmatch,
  FL_GODMODE,
  FL_NOTARGET,
  fraglimit,
  MOVETYPE_NOCLIP,
  MOVETYPE_NONE,
  server_t,
  skill,
  sv,
  svs,
  teamplay,
  timelimit,
} from "../server/server.ts";
import { server_context } from "./server_context.ts";
import { SV_BroadcastPrintf } from "../server/sv_send.ts";
import {
  ca_connected,
  ca_disconnected,
  client_host_state,
  type ClientHost,
} from "./client_host.ts";
import type { GameModule } from "../game/game_module.ts";
import { game_client_state } from "../game/game_client.ts";
import { Host_InitCommands, Host_MaybeOfferContinue } from "./host_cmd.ts";
import { host_state, host_timing, type quakeparms_t } from "./host_state.ts";
import {
  cl_qcvm,
  PR_ClearProgs,
  PR_GlobalStruct,
  PR_SwitchQCVM,
  qcvm,
  sv_qcvm,
} from "../progs/progs_state.ts";
import { localClient } from "./local_client.ts";
import { localServer, localServerLink } from "./local_server.ts";
import { COM_MissionPacks } from "../common/com_args.ts";
import { com_args_state } from "../common/com_args_state.ts";

// A server can always be started, even if the system started out as a client
// to a remote system.
//
// A client can NOT be started if the system started as a dedicated server.
//
// Memory is cleared / released when a server or client begins, not when they end.

// host_parms, host_initialized, host_basepal, host_colormap and host_client
// are host_state's fields, and the timing globals host_timing's
// (host_state.ts).

let oldrealtime = 0;

const host_framerate = new cvar_t("host_framerate", "0"); // set for slow motion
// johnfitz: scales game time (0.5 = half speed); 0 is off
export const host_timescale = new cvar_t("host_timescale", "0");
// QuakeSpasm/Ironwail: render frame cap. Values above 72, or 0 (uncapped),
// turn on renderer/network isolation (see _Host_FilterTime): frames draw at
// the display's rate (requestAnimationFrame) while the game ticks at 72 Hz.
// The default is Ironwail's 250 (QuakeSpasm's is 72), so 90/120/165 Hz
// displays don't skip frames; 72 or below keeps WinQuake's single loop, and
// 0 removes the cap for displays above 250 Hz.
export const host_maxfps = new cvar_t(
  "host_maxfps",
  "250",
  true,
  false,
  URL_SAFE,
);
export const host_speeds = new cvar_t("host_speeds", "0"); // set for running times

// The dedicated server's fixed tick (server/game_server.ts). Deliberate
// deviation: WinQuake's default is 0.05 (20 Hz); Icaro's rooms tick at 60 Hz.
// The string is 1/60 to the last digit, so the tick is exactly 1/60 s.
export const sys_ticrate = new cvar_t("sys_ticrate", String(1 / 60));
export const serverprofile = new cvar_t("serverprofile", "0");

export const samelevel = new cvar_t("samelevel", "0");
export const noexit = new cvar_t("noexit", "0", false, true);

const developer = new cvar_t("developer", "0");

const pausable = new cvar_t("pausable", "1");

const temp1 = new cvar_t("temp1", "0");

// Ironwail host.c (it registers them in sv_main.c SV_Init)
export const sv_autosave = new cvar_t("sv_autosave", "1", true);
export const sv_autosave_interval = new cvar_t(
  "sv_autosave_interval",
  "30",
  true,
);

// for the 2021 re-release (Ironwail host.c): its StartFrame writes campaign
// every frame, mg1 reads horde, and every progs reads sv_cheats
export const campaign = new cvar_t("campaign", "0");
export const horde = new cvar_t("horde", "0");
export const sv_cheats = new cvar_t("sv_cheats", "0");

/**
 * Renderer/network isolation (QuakeSpasm/Ironwail host_netinterval, Max_Fps_f).
 * When it is on, render frames run at up to host_maxfps while CL_SendCmd and
 * the local server frame run at their own 72 Hz tick.
 *
 * host_netinterval: the tick length, or 0 when off (WinQuake's single loop)
 * host_netframetime: the length of this frame's tick, which CL_SendMove sends
 * 	as msec. It equals host_frametime when isolation is off.
 * host_netaccum: game time not yet ticked. Client prediction runs a partial
 * 	command of this length so the view moves between ticks.
 */
export const HOST_NETINTERVAL = 1.0 / 72.0;
let host_renderaccum = 0;
let host_rawframetime = 0;
// render time since the view last turned (CL_AccumulateCmd)
let host_lookframetime = 0;

// Re-exported from server.ts under the names the client modules import from
// here: sv (client-side prediction) and the game cvars.
export {
  coop,
  deathmatch,
  fraglimit,
  skill,
  sv,
  teamplay,
  timelimit,
} from "../server/server.ts";
// Host.c's, moved to sv_send.ts so the server needn't import this module
export { SV_BroadcastPrintf, SV_ClientPrintf } from "../server/sv_send.ts";

/**
 * This clears all the memory used by both the client and server, but does
 * not reinitialize anything.
 */
export function Host_ClearMemory() {
  Con_DPrintf("Clearing memory\n");
  const clhost = client_host_state.host;
  if (clhost !== null) clhost.clearMemory();
  Mod_ClearAll();

  // JS doesn't have hunk memory to free (GC handles it)

  if (clhost !== null) clhost.cls.signon = 0;

  // Clear sv and cl structures - in JS we reset key fields
  // sv is reset in SV_SpawnServer via Object.assign
  // cl is reset in CL_ClearState
}

function Host_InitLocal(game: GameModule): void {
  Host_InitCommands(game);

  Cvar_RegisterVariable(host_framerate);
  Cvar_RegisterVariable(host_timescale); // johnfitz
  Cvar_RegisterVariable(host_maxfps);
  Cvar_RegisterVariable(host_speeds);
  Cvar_RegisterVariable(sys_ticrate);
  Cvar_RegisterVariable(serverprofile);

  Cvar_RegisterVariable(fraglimit);
  Cvar_RegisterVariable(timelimit);
  Cvar_RegisterVariable(teamplay);

  Cvar_RegisterVariable(samelevel);
  Cvar_RegisterVariable(noexit);

  Cvar_RegisterVariable(developer);

  Cvar_RegisterVariable(skill);
  Cvar_RegisterVariable(deathmatch);
  Cvar_RegisterVariable(coop);

  Cvar_RegisterVariable(pausable);

  Cvar_RegisterVariable(temp1);
  Cvar_RegisterVariable(sv_autosave);
  Cvar_RegisterVariable(sv_autosave_interval);

  Cvar_RegisterVariable(campaign);
  Cvar_RegisterVariable(horde);
  Cvar_RegisterVariable(sv_cheats);

  // No flags: a remote server's stuffcmd must not write
  Cmd_AddCommand("writeconfig", Host_WriteConfig_f);

  Host_FindMaxClients();

  host_timing.host_time = 1.0; // so a think at time 0 won't get called
}

/**
 * Mirrors WinQuake/host.c Host_FindMaxClients, without -dedicated: the
 * dedicated room is server/game_server.ts, which never runs Host_Init. In the
 * browser, src/app/main.ts passes -listen from ?listen=N.
 */
export function Host_FindMaxClients() {
  svs.maxclients = 1;

  const i = COM_CheckParm("-listen");
  if (i !== 0) {
    if (i !== com_args_state.com_argc - 1) {
      svs.maxclients = Q_atoi(com_args_state.com_argv[i + 1]);
    } else {
      svs.maxclients = 8;
    }
  }

  if (svs.maxclients < 1) {
    svs.maxclients = 8;
  } else if (svs.maxclients > MAX_SCOREBOARD) {
    svs.maxclients = MAX_SCOREBOARD;
  }

  svs.maxclientslimit = svs.maxclients;
  if (svs.maxclientslimit < 4) {
    svs.maxclientslimit = 4;
  }

  // Allocate client slots
  svs.clients = [];
  for (let i = 0; i < svs.maxclientslimit; i++) {
    svs.clients[i] = new client_t();
  }

  // C sets ca_dedicated here for -dedicated; with no client there's no cls
  const clhost = client_host_state.host;
  if (clhost !== null) clhost.cls.state = ca_disconnected;

  if (svs.maxclients > 1) {
    Cvar_SetValue("deathmatch", 1.0);
  } else {
    Cvar_SetValue("deathmatch", 0.0);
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

let host_webdefaults_done = false;
let host_savedconfig_done = false;

// Saved configs. QuakeSpasm writes config.cfg, and writeconfig's files, into
// com_gamedir, and exec reads the first one on the search path, so each game
// directory has its own, and one without reads that of a directory below it,
// down to id1's. Here they are settings-store keys: id1's are the keys from
// before there was one per directory, so an existing player's config is
// id1's. Every ?base= content is id1.

const CONFIG_STORAGE_KEY = "quake_config";

/** The settings key of a directory's config.cfg; null is id1 */
function Host_ConfigKeyFor(dir: string | null): string {
  return dir === null || dir === "id1" ?
    CONFIG_STORAGE_KEY :
    CONFIG_STORAGE_KEY + "_" + dir;
}

/** The settings key of a directory's file from writeconfig; null is id1 */
function Host_UserFileKeyFor(dir: string | null, name: string): string {
  return dir === null || dir === "id1" ?
    USER_FILE_PREFIX + name :
    USER_FILE_PREFIX + dir + "/" + name;
}

/** The settings key the running game's config is saved under */
export function Host_ConfigKey(): string {
  return Host_ConfigKeyFor(COM_ModDirs()[0]?.name ?? null);
}

STORAGE_RegisterPort({
  configKey: Host_ConfigKey,
  gameDirs: () => COM_ModDirs().map((dir) => dir.name),
});

/**
 * A saved config without the lines for cvars that don't exist here, which would
 * each print "Unknown command". Not C: every base shares id1's config, and the
 * game modules don't register the same cvars (Quake's hudstyle). The module that
 * has one still finds its value, which cvar.ts keeps under a key of its own.
 */
function Host_DropUnknownCvars(config: string): string {
  return config.split("\n").filter((line) => {
    const cvar = /^([^\s"]+) "[^"]*"$/.exec(line); // as Cvar_WriteVariables
    return cvar === null || Cvar_FindVar(cvar[1]) !== null ||
      Cmd_Exists(cvar[1]);
  }).join("\n");
}

/**
 * The stored text exec runs for name, or null for the game's own file. The
 * directories are tried first searched first, as in C: in each, the stored
 * text, then, if file is true, the game's file when it is that directory's.
 * Deviation from QuakeSpasm, which searches a directory's paks before its
 * loose files: a stored text beats a pak's file of the same directory, as
 * Ironwail's ironwail.cfg does. A loose file has no directory here (path_id
 * 0), so a stored one beats it.
 */
function Host_StoredFile(
  name: string,
  file: boolean,
  keyFor: (dir: string | null) => string,
): string | null {
  const found = file ? COM_FindFile(name) : null;
  for (const dir of COM_ModDirs()) {
    const stored = Storage_GetSetting(keyFor(dir.name));
    if (stored !== null) return stored;
    if (found !== null && found.path_id === dir.path_id) return null;
  }
  return Storage_GetSetting(keyFor(null));
}

/**
 * Web-only: what exec runs for the startup configs (Cmd_SetExecFilter).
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
function Host_ExecFilter(name: string, text: string | null): string | null {
  if (name === "default.cfg" && text !== null) {
    host_webdefaults_done = true;
    const file = COM_FindFile(name);
    if (file === null || file.path_id <= BASE_PATH_ID) {
      return text + "\n" + WEB_DEFAULTS;
    }
    // by the directory the file is in: a -game directory over a mission pack
    // may have no default.cfg of its own
    const dir = COM_ModDirs().find((d) => d.path_id === file.path_id);
    return dir !== undefined &&
        COM_MissionPacks().some((p) => p.stockConfig && p.dir === dir.name) ?
      text + "\n" + WEB_DEFAULTS :
      WEB_DEFAULTS + text;
  }

  const lower = name.toLowerCase();
  if (lower === "config.cfg") {
    host_savedconfig_done = true;
    const saved = Host_StoredFile(lower, text !== null, Host_ConfigKeyFor);
    if (saved !== null) {
      Con_Printf("Loaded saved config from localStorage\n");
      return Host_DropUnknownCvars(saved);
    }
  }

  if (lower.endsWith(".cfg") && lower !== "default.cfg") {
    const written = Host_StoredFile(
      lower,
      text !== null,
      (dir) => Host_UserFileKeyFor(dir, lower),
    );
    if (written !== null) return written;
  }

  return text;
}

/**
 * Web-only: runs after quake.rc, for one that lacks "exec default.cfg" or
 * "exec config.cfg" (or is missing): the web defaults and the saved config
 * must not be lost, since Host_WriteConfiguration overwrites the latter.
 */
function Host_StartupConfigsEnd_f(): void {
  // inserted first, so it runs after whatever is inserted below
  Cbuf_InsertText("__configsloaded\n");

  const web = host_webdefaults_done === false;
  if (web === false && host_savedconfig_done === true) return;

  // inserted in reverse: the web defaults run first
  const saved = Host_ExecFilter("config.cfg", null);
  if (saved !== null) Cbuf_InsertText(saved, "config.cfg");
  if (web) Cbuf_InsertText(WEB_DEFAULTS, "default.cfg");
}

// Web-only: false until the startup configs have run. Until then the bindings
// and cvars are not the player's, and saving them would lose the saved config.
let host_configs_loaded = false;

function Host_ConfigsLoaded_f(): void {
  host_configs_loaded = true;
}

/**
 * id's host.c Host_Init queues "exec quake.rc", which runs default.cfg,
 * config.cfg, autoexec.cfg and stuffcmds. Exported for the tests.
 */
export function Host_QueueStartupConfigs(): void {
  host_webdefaults_done = false;
  host_savedconfig_done = false;
  host_configs_loaded = false;
  Cmd_SetExecFilter(Host_ExecFilter);
  if (Cmd_Exists("__startupconfigs") === false) {
    Cmd_AddCommand("__startupconfigs", Host_StartupConfigsEnd_f);
  }
  if (Cmd_Exists("__configsloaded") === false) {
    Cmd_AddCommand("__configsloaded", Host_ConfigsLoaded_f);
  }

  Cbuf_InsertText("exec quake.rc\n");
  Cbuf_AddText("__startupconfigs\n");
}

/**
 * Web-only: saves the config when the page is hidden or going away, once the
 * startup configs have run.
 */
function Host_SaveConfigOnHide(): void {
  if (host_configs_loaded === true) Host_WriteConfiguration();
}

/**
 * Web-only: the page events Host_Init listens for. Phones can discard a hidden
 * tab with no further event, so the config is saved on hiding as well as on
 * pagehide. Exported for the tests.
 */
export function Host_AddPageListeners(
  win: EventTarget,
  doc: EventTarget & { readonly visibilityState: string },
): void {
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") Host_SaveConfigOnHide();
  });
  win.addEventListener("pagehide", () => {
    Host_SaveConfigOnHide();
    Host_PageHide();
  });
}

// Host_Init

/**
 * game is the game module (GameModule, game_module.ts) the entry point
 * passes: Icaro's addition to the C signature, where the game was linked in.
 * clhost is the engine client (ClientHost, client_host.ts, which
 * CL_Host_Register makes), or null for a host with no client.
 * options.startupConfigs false skips quake.rc and the saved config: a server
 * Worker takes the page's cvars instead (docs/design/server-worker.md).
 */
export async function Host_Init(
  parms: quakeparms_t,
  game: GameModule,
  clhost: ClientHost | null = null,
  options: { readonly startupConfigs?: boolean } = {},
): Promise<void> {
  host_state.host_parms = parms;
  server_context.game = game;
  client_host_state.host = clhost;

  Memory_Init();
  Cbuf_Init();
  Cmd_Init(game.defaultCfg);
  if (clhost !== null) clhost.initPreLocal();
  COM_Init(); // registers "registered" and runs COM_CheckRegistered
  Host_InitLocal(game);

  Con_Printf("Icaro Engine Version 1.09\n");
  Con_Printf("Exe: icaro-engine (JavaScript/Three.js)\n");

  if (clhost !== null) clhost.loadWad();

  keyInit();
  Con_Init();

  // Wire up the real console print functions so all modules use the actual console
  Con_SetPrintFunctions(RealConPrintf, RealConDPrintf);

  // M_Init: the game client's menus
  const client = game_client_state.client;
  if (clhost !== null && client !== null) client.initMenus();
  PR_Init(game.progs);
  Mod_Init();
  NET_Init();
  SV_Init();

  // Wire up cvar server broadcast callback
  Cvar_SetServerBroadcast(function (msg) {
    if (sv.active) {
      SV_BroadcastPrintf("%s", msg);
    }
  });

  R_InitTextures(); // needed even for dedicated servers

  // Load palette and colormap from pak
  const paletteData = COM_LoadFile("gfx/palette.lmp");
  if (paletteData) {
    host_state.host_basepal = new Uint8Array(paletteData);
  } else {
    Con_Printf("Warning: gfx/palette.lmp not found\n");
  }

  const colormapData = COM_LoadFile("gfx/colormap.lmp");
  if (colormapData) {
    host_state.host_colormap = new Uint8Array(colormapData);
  } else {
    Con_Printf("Warning: gfx/colormap.lmp not found\n");
  }

  if (clhost !== null) {
    await clhost.initClient({
      host_basepal: host_state.host_basepal,
      host_colormap: host_state.host_colormap,
      getHostTime: () => host_timing.host_time,
      getRealtime: () => host_timing.realtime,
      getHostFrametime: () => host_timing.host_frametime,
      developer,
    });
  }

  // Web-only: exec reads synchronously, and loose files are fetched on
  // demand, so the game directories' loose *.cfg files load first (pak.ts)
  if (options.startupConfigs !== false) {
    await COM_PreloadLooseConfigs();
    Host_QueueStartupConfigs();
  }

  if (typeof window !== "undefined") {
    Host_AddPageListeners(window, document);
  }

  LOC_Init(); // for 2021 rerelease support (Ironwail host.c)

  host_state.host_initialized = true;

  Sys_Printf("Host_Init complete\n");
}

/**
 * Ironwail host.c Host_CheckAutosave: saves to autosave/<map> when the single
 * player has gone long enough without saving and is not in danger. C's
 * sv_player is the one client's edict, and qcvm->time is sv.time.
 */
export function Host_CheckAutosave(): void {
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
  const frametime = host_timing.host_frametime;

  if (local.signedOn) {
    // track new secrets
    const secrets = PR_GlobalStruct().found_secrets;
    if (secrets !== state.prev_secrets) {
      state.prev_secrets = secrets;
      state.secret_boost = 1;
    } else {
      state.secret_boost = Math.max(0, state.secret_boost - frametime / 1.5);
    }
  }

  // track health changes (0 is "not yet seen": the player is alive here)
  if (state.prev_health === 0) state.prev_health = health;
  const health_change = health - state.prev_health;
  if (
    health_change < 0 &&
    (health_change < -3 || health < 100 || v.watertype === CONTENTS_SLIME ||
      v.watertype === CONTENTS_LAVA)
  ) {
    state.hurt_time = sv.time;
  }
  state.prev_health = health;

  // track attacking
  if (v.button0 !== 0) state.shoot_time = sv.time;

  // time spent with cheats active doesn't count
  if (
    v.movetype === MOVETYPE_NOCLIP ||
    ((v.flags | 0) & (FL_GODMODE | FL_NOTARGET)) !== 0
  ) {
    state.cheat += frametime;
    return;
  }

  // don't save if the player has been hurt or has fired recently
  if (sv.time - state.hurt_time < 3) return;
  if (sv.time - state.shoot_time < 3) return;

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
  score += Math.max(0, health_change) / 100;
  // favour standing still or slowing down
  score -= (speed / 100) * 0.25;
  // boost after finding a secret
  score += state.secret_boost * 0.25;
  // boost after teleporting
  score += Math.min(
    1,
    Math.max(0, 1 - (sv.time - v.teleport_time) / 1.5),
  ) * 0.5;

  if (score < 1) return;

  state.time = sv.time;
  state.cheat = 0;
  Cbuf_AddText('save "autosave/' + sv.name + '" 0\n');
}

/** Runs server simulation for the current frame */
export function Host_ServerFrame() {
  // run the world state
  if (qcvm.pr_global_struct) {
    qcvm.pr_global_struct.frametime = host_timing.host_frametime;
  }

  // set the time and clear the general datagram
  SV_ClearDatagram();

  // check for new clients
  SV_CheckForNewClients();

  // read client messages
  SV_RunClients();

  // move things around and think
  // always pause in single player if in console or menus
  if (!sv.paused && (svs.maxclients > 1 || localClient().inGame)) {
    SV_Physics();
  }

  // send all messages to the clients
  SV_SendClientMessages();

  Host_CheckAutosave();
}

// Host_Frame
//
// Runs all active servers

// host.c Host_Frame statics for serverprofile
let serverprofile_timetotal = 0;
let serverprofile_timecount = 0;

export function Host_Frame(time: number): void {
  if (serverprofile.value === 0) {
    _Host_Frame(time);
    return;
  }

  const time1 = Sys_FloatTime();
  _Host_Frame(time);
  const time2 = Sys_FloatTime();

  serverprofile_timetotal += time2 - time1;
  serverprofile_timecount++;

  if (serverprofile_timecount < 1000) {
    return;
  }

  const m = Math.trunc(
    serverprofile_timetotal * 1000 / serverprofile_timecount,
  );
  serverprofile_timecount = 0;
  serverprofile_timetotal = 0;
  let c = 0;
  const clients = svs.clients;
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i].active) {
      c++;
    }
  }

  Con_Printf("serverprofile: %2i clients %2i msec\n", c, m);
}

// host.c _Host_Frame; the try/catch stands in for its setjmp(host_abortserver)
function _Host_Frame(time: number): void {
  try {
    _Host_Frame_Internal(time);
  } catch (e) {
    // Host_Error and Host_EndGame throw to recover (like C's longjmp).
    // Catch and continue to next frame. A plain Error is not one of them,
    // whatever its message says.
    if (e instanceof HostError) {
      Con_Printf("%s\n", e.message);
    } else if (e instanceof HostEndGame) {
      // Normal game end (demo finished, disconnect, etc.) - no need to log
    } else {
      // Unexpected error - re-throw
      throw e;
    }
  }
}

// host.c _Host_Frame statics for host_speeds
let host_speeds_time1 = 0;
let host_speeds_time2 = 0;
let host_speeds_time3 = 0;

let autosave_offer_done = false;

/** Web-only: this frame's server tick, or -1 when it had none */
let host_workertick = -1;
let host_workerticker: ((frametime: number) => void) | null = null;

/**
 * Web-only: on a page whose server runs in a Worker, ticker is called at the
 * end of every frame that would have run Host_ServerFrame here, with that
 * tick's frame time, so the Worker runs the ticks this host would have
 * (docs/design/server-worker.md, Timing). null stops it.
 */
export function Host_SetWorkerTicker(
  ticker: ((frametime: number) => void) | null,
): void {
  host_workerticker = ticker;
}

/**
 * Web-only: a server Worker's frame, run for each tick its page posts: what
 * _Host_Frame does with no client and the frame time decided by the page.
 * Returns false when Host_Error or Host_EndGame ended it.
 */
export function Host_WorkerFrame(frametime: number): boolean {
  try {
    host_timing.realtime += frametime;
    host_timing.host_frametime = frametime;
    host_timing.host_netframetime = frametime;
    Cbuf_Execute();
    NET_Poll();
    if (sv.active) Host_ServerFrame();
    host_timing.host_time += frametime;
    return true;
  } catch (e) {
    if (e instanceof HostError) {
      Con_Printf("%s\n", e.message);
      return false;
    }
    if (e instanceof HostEndGame) return false;
    throw e;
  }
}

/** Web-only: run once by the first frame that empties the command buffer */
let host_configdone: (() => void) | null = null;

/**
 * Web-only: calls callback once the startup command text (quake.rc with the
 * default binds and the saved config, queued by Host_Init) has run, at the
 * end of the first frame that leaves the command buffer empty. A `wait` in a
 * config only delays it.
 */
export function Host_SetConfigDoneCallback(
  callback: (() => void) | null,
): void {
  host_configdone = callback;
}

function _Host_Frame_Internal(time: number): void {
  // keep the random time dependent
  // Math.random() is already random in JS

  // decide the simulation time
  if (!_Host_FilterTime(time)) {
    return; // don't run too fast, or packets will flood out
  }

  // allow mice, external controllers, and touch controls to update
  const clhost = client_host_state.host;
  if (clhost !== null) clhost.beforeFrame();

  // process console commands
  Cbuf_Execute();

  // Web-only: once quake.rc and the saved config have run (src/app/main.ts: a URL's
  // ?cfg. settings go on top of them)
  if (host_configdone !== null && Cbuf_IsEmpty()) {
    const callback = host_configdone;
    host_configdone = null;
    callback();
  }

  // Web-only: offer to continue the autosave once per page load (autosave.ts)
  if (autosave_offer_done === false) {
    autosave_offer_done = Host_MaybeOfferContinue();
  }

  NET_Poll();

  if (host_timing.host_netinterval === 0) {
    host_timing.host_netframetime = host_timing.host_frametime;

    // if running the server locally, make intentions now
    if (sv.active && clhost !== null) {
      clhost.sendCmd();
    }

    // server operations

    if (sv.active) {
      Host_ServerFrame();
    }

    // client operations

    // if running the server remotely, send intentions now after
    // the incoming messages have been read
    if (!sv.active && clhost !== null) {
      clhost.sendCmd();
    }
    if (!sv.active) host_workertick = host_timing.host_netframetime;
  } else {
    _Host_NetFrame();
  }

  host_timing.host_time += host_timing.host_frametime;

  // fetch results from server
  if (clhost !== null && clhost.cls.state === ca_connected) {
    clhost.readFromServer();
  }

  // Web-only: the tick this frame ran for a server Worker, after the reads,
  // so what it says was read goes first (docs/design/server-worker.md)
  if (host_workertick >= 0) {
    const tick = host_workertick;
    host_workertick = -1;
    if (host_workerticker !== null) host_workerticker(tick);
  }

  // update video
  if (host_speeds.value !== 0) {
    host_speeds_time1 = Sys_FloatTime();
  }

  if (clhost !== null) {
    clhost.renderFrame(host_maxfps.value, host_timing.realtime);
  }

  if (host_speeds.value !== 0) {
    host_speeds_time2 = Sys_FloatTime();
  }

  // update audio
  if (clhost !== null) {
    clhost.updateAudio();
  }

  if (host_speeds.value !== 0) {
    const pass1 = Math.trunc((host_speeds_time1 - host_speeds_time3) * 1000);
    host_speeds_time3 = Sys_FloatTime();
    const pass2 = Math.trunc((host_speeds_time2 - host_speeds_time1) * 1000);
    const pass3 = Math.trunc((host_speeds_time3 - host_speeds_time2) * 1000);
    Con_Printf(
      "%3i tot %3i server %3i gfx %3i snd\n",
      pass1 + pass2 + pass3,
      pass1,
      pass2,
      pass3,
    );
  }

  host_timing.host_framecount++;
}

// Host_NetTickTime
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

export function Host_NetTickTime(accum: number, interval: number): number {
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
function _Host_IsXRActive() {
  const clhost = client_host_state.host;
  return clhost !== null && clhost.isXRActive() === true;
}

/** cls.timedemo, false with no client */
function _Host_TimeDemo() {
  const clhost = client_host_state.host;
  return clhost !== null && clhost.cls.timedemo === true;
}

function Host_UpdateNetInterval() {
  const maxfps = host_maxfps.value;
  let interval = 0;
  if (
    _Host_TimeDemo() === false &&
    (maxfps > 72 || maxfps <= 0 || _Host_IsXRActive())
  ) {
    interval = HOST_NETINTERVAL;
  }

  if (interval === host_timing.host_netinterval) {
    return;
  }

  if (interval !== 0) {
    Con_Printf("Using renderer/network isolation.\n");
  } else {
    Con_Printf("Disabling renderer/network isolation.\n");
  }

  host_timing.host_netinterval = interval;
  host_timing.host_netaccum = 0;
  host_renderaccum = 0;
  host_lookframetime = 0;
}

/**
 * Returns false if the time is too short to run a frame
 * (exported for tests)
 */
export function _Host_FilterTime(time: number): boolean {
  host_timing.realtime += time;

  Host_UpdateNetInterval();

  if (host_timing.host_netinterval === 0) {
    // Don't run too fast - cap at 72 FPS (host_maxfps, 72 or below;
    // QuakeSpasm clamps it to 10 or more)
    // This prevents packets from flooding out and keeps physics consistent
    if (
      _Host_TimeDemo() === false &&
      host_timing.realtime - oldrealtime < 1.0 / Math.max(10, host_maxfps.value)
    ) {
      return false; // framerate is too high
    }
  } else {
    // QuakeSpasm/Ironwail Host_GetFrameInterval: cap render frames at
    // host_maxfps (0 = uncapped). A WebXR session draws every XR frame.
    const maxfps = host_maxfps.value;
    if (maxfps > 0 && _Host_IsXRActive() !== true) {
      host_renderaccum += time;
      const step = Host_NetTickTime(
        host_renderaccum,
        1.0 / Math.min(maxfps, 1000),
      );
      if (step === 0) {
        return false; // framerate is too high
      }
      host_renderaccum -= step;
    }
  }

  host_rawframetime = host_timing.realtime - oldrealtime;
  host_timing.host_frametime = host_rawframetime;
  oldrealtime = host_timing.realtime;

  // johnfitz -- host_timescale is more intuitive than host_framerate.
  // As in Ironwail, a scaled frame skips the long/short frame clamp.
  if (host_timescale.value > 0) {
    host_timing.host_frametime *= host_timescale.value;
  } else if (host_framerate.value > 0) {
    host_timing.host_frametime = host_framerate.value;
  } else {
    // don't allow really long or short frames
    if (host_timing.host_frametime > 0.1) {
      host_timing.host_frametime = 0.1;
    }
    if (host_timing.host_frametime < 0.001) {
      host_timing.host_frametime = 0.001;
    }
  }

  return true;
}

/**
 * Ironwail _Host_Frame's network block, run instead of WinQuake's CL_SendCmd /
 * Host_ServerFrame calls while isolation is on. A frame with no tick only
 * turns the view (CL_AccumulateCmd).
 *
 * During CL_SendCmd host_frametime is the render time since the view last
 * turned: this frame's, or every frame's since the last tick when
 * CL_AccumulateCmd couldn't turn it. So keyboard, stick and XR turning in
 * CL_BaseMove / IN_Move cover each frame once. CL_SendMove sends the tick's
 * length (host_netframetime). The local server runs with host_frametime set
 * to the tick's length.
 * (exported for tests)
 */
export function _Host_NetFrame() {
  let dt = host_rawframetime;
  if (dt < 0) dt = 0;
  if (dt > 0.2) dt = 0.2; // Ironwail's CLAMP( 0.0, time, 0.2 )
  host_timing.host_netaccum += dt;

  const tick = Host_NetTickTime(
    host_timing.host_netaccum,
    host_timing.host_netinterval,
  );
  if (tick === 0) {
    const clhost = client_host_state.host;
    if (clhost !== null && clhost.accumulateCmd()) {
      host_lookframetime = 0;
    } else {
      host_lookframetime += host_timing.host_frametime;
    }
    return;
  }

  host_timing.host_netaccum -= tick;

  // Ironwail scales the tick, so ticks keep their real-time rate and
  // each one covers more or less game time
  if (host_timescale.value > 0) {
    host_timing.host_netframetime = tick * host_timescale.value;
  } else if (host_framerate.value > 0) {
    host_timing.host_netframetime = host_framerate.value;
  } else {
    // don't allow really long ticks, as WinQuake's _Host_FilterTime
    // (Ironwail allows up to 0.2)
    host_timing.host_netframetime = tick > 0.1 ? 0.1 : tick;
  }

  let lookframetime = host_lookframetime + host_timing.host_frametime;
  if (lookframetime > 0.1) {
    lookframetime = 0.1;
  }
  host_lookframetime = 0;

  // if running the server locally, make intentions now
  if (sv.active) {
    _Host_SendCmd(lookframetime);
  }

  if (sv.active) {
    const renderframetime = host_timing.host_frametime;
    host_timing.host_frametime = host_timing.host_netframetime;
    try {
      Host_ServerFrame();
    } finally {
      host_timing.host_frametime = renderframetime;
    }
  }

  // if running the server remotely, send intentions now after
  // the incoming messages have been read
  if (!sv.active) {
    _Host_SendCmd(lookframetime);
    host_workertick = host_timing.host_netframetime;
  }
}

// CL_SendCmd with host_frametime set to lookframetime
function _Host_SendCmd(lookframetime: number): void {
  const clhost = client_host_state.host;
  if (clhost === null) return;
  const renderframetime = host_timing.host_frametime;
  host_timing.host_frametime = lookframetime;
  try {
    clhost.sendCmd();
  } finally {
    host_timing.host_frametime = renderframetime;
  }
}

// The vsprintf of Host_Error and Host_EndGame. Deviation from C: a message
// with no arguments is left as it is, because callers join map, model and
// player names into it, and a % in one isn't a conversion.
function _Host_FormatMessage(format: string, args: unknown[]): string {
  return args.length === 0 ? String(format) : sprintf(format, ...args);
}

// Host_Error
//
// This shuts down both the client and server
let host_error_reentrancy = false;

export function Host_Error(error: string, ...args: unknown[]): never {
  const message = _Host_FormatMessage(error, args);

  if (host_error_reentrancy) {
    Sys_Error("Host_Error: recursively entered - " + message);
  }

  host_error_reentrancy = true;

  // Web deviation: finally, because a JavaScript exception in the shutdown
  // doesn't end the program (host_guard.ts carries on), and a flag left set
  // would make the next Host_Error fatal
  try {
    // Ironwail: the error may come from a client program (CSQC); the shutdown
    // below runs the server's. The client program is dropped without running
    // more of it (CSQC_Shutdown's error here would be a recursive Host_Error);
    // CL_Disconnect tidies up after it.
    PR_SwitchQCVM(null);
    sv_qcvm.pr_depth = 0;
    if (cl_qcvm.progs !== null) PR_ClearProgs(cl_qcvm);

    const clhost = client_host_state.host;
    if (clhost !== null) {
      clhost.endLoadingPlaque(); // reenable screen updates
    }

    Con_Printf("Host_Error: " + message + "\n");

    if (localServer().active) {
      Host_ShutdownServer(false);
    }

    if (clhost !== null) {
      clhost.CL_Disconnect();
      clhost.cls.demonum = -1;
      clhost.cl.intermission = 0; // johnfitz (QuakeSpasm/Ironwail) -- for errors during intermissions (changelevel with no map found, etc.)
    }
  } finally {
    host_error_reentrancy = false;
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new HostError("Host_Error: " + message);
}

// common.ts can't import this module, so SZ_GetSpace reaches Host_Error
// through this hook. Installed at load so the room server, which doesn't run
// Host_Init, has it too.
COM_SetHostError(Host_Error);

// The host services the server modules call up into (core/server_context.ts)
server_context.Host_Error = Host_Error;
server_context.Host_ClearMemory = Host_ClearMemory;
server_context.Host_Shutdown = Host_Shutdown;
server_context.Host_ShutdownServer = Host_ShutdownServer;

/** End the current game */
export function Host_EndGame(format: string, ...args: unknown[]): never {
  const message = _Host_FormatMessage(format, args);

  Con_DPrintf("Host_EndGame: %s\n", message);

  if (localServer().active) {
    Host_ShutdownServer(false);
  }

  const clhost = client_host_state.host;
  if (clhost !== null) {
    if (clhost.cls.demonum !== -1) {
      clhost.CL_NextDemo();
    } else {
      clhost.CL_Disconnect();
    }
  }

  // Throw to unwind the call stack back to Host_Frame (like C's longjmp)
  throw new HostEndGame("Host_EndGame: " + message);
}

// Host_ShutdownServer
//
// This only happens at the end of a game, not between levels

// Cached buffer for Host_ShutdownServer disconnect message (avoid per-call allocations)
const _shutdownBuf = new Uint8Array(4);
const _shutdownMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _shutdownBuf,
  maxsize: 4,
  cursize: 0,
};

// Web addition: set by Host_PageHide. A closing tab can't wait up to 3 s for
// a backed-up connection to drain and 5 s more in NET_SendToAll, so it tries
// each send once. A server Worker always does: what the page has read only
// arrives between its frames, so it can't wait inside one.
let host_shutdown_nowait = false;
let host_shutdown_alwaysnowait = false;

/**
 * Web-only: a server Worker's host never waits in Host_ShutdownServer
 * (docs/design/server-worker.md).
 */
export function Host_SetShutdownNoWait(nowait: boolean): void {
  host_shutdown_alwaysnowait = nowait;
}

function Host_ShutdownNoWait(): boolean {
  return host_shutdown_nowait === true || host_shutdown_alwaysnowait === true;
}

export function Host_ShutdownServer(crash: boolean): void {
  if (sv.active === false) {
    // Web-only: a page whose server runs in a Worker ends it there
    const link = localServerLink();
    if (link !== null && localServer().active === true) link.shutdown(crash);
    return;
  }

  sv.active = false;

  PR_CloseFiles(); // QuakeC's open files, saved

  // stop all client sounds immediately
  const clhost = client_host_state.host;
  if (clhost !== null && clhost.cls.state === ca_connected) {
    clhost.CL_Disconnect();
  }

  // flush any pending messages - like the score!!!
  const start = Sys_FloatTime();
  const clients = svs.clients;
  let count;
  do {
    count = 0;
    for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
      const client = clients[i];
      if (client.active && client.message.cursize > 0) {
        if (NET_CanSendMessage(client.netconnection)) {
          NET_SendMessage(client.netconnection, client.message);
          SZ_Clear(client.message);
        } else {
          NET_GetMessage(client.netconnection);
          count++;
        }
      }
    }

    if ((Sys_FloatTime() - start) > (Host_ShutdownNoWait() ? 0 : 3.0)) {
      break;
    }
  } while (count > 0);

  // make sure all the clients know we're disconnecting
  _shutdownMsg.cursize = 0;
  MSG_WriteByte(_shutdownMsg, svc_disconnect);
  count = NET_SendToAll(_shutdownMsg, Host_ShutdownNoWait() ? 0 : 5);
  if (count > 0) {
    Con_Printf(
      "Host_ShutdownServer: NET_SendToAll failed for " + count + " clients\n",
    );
  }

  // drop all active clients
  for (let i = 0; i < clients.length && i < svs.maxclients; i++) {
    if (clients[i] != null && clients[i].active) {
      SV_DropClient(clients[i], crash);
    }
  }

  // clear structures
  Object.assign(sv, new server_t());

  // Web addition: a room hosted in this browser ends with its server
  if (clhost !== null) {
    clhost.onServerShutdown();
  }
}

/**
 * Web addition. A listen server's tab going away ends its game as quitting
 * does (Host_Quit_f -> CL_Disconnect -> Host_ShutdownServer), so the other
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
export function Host_PageHide() {
  const link = localServerLink();
  if (link !== null) {
    const server = localServer();
    if (server.active === true && server.maxClients > 1) link.shutdown(false);
    return;
  }
  if (sv.active === true && svs.maxclients > 1) {
    host_shutdown_nowait = true;
    try {
      Host_ShutdownServer(false);
    } finally {
      host_shutdown_nowait = false;
    }
  }
}

// Host_WriteConfiguration
//
// Writes key bindings and archived cvars to localStorage, under the running
// game directory's key (QuakeSpasm writes <com_gamedir>/config.cfg)

export function Host_WriteConfiguration(): boolean {
  if (host_state.host_initialized !== true) {
    return false;
  }

  const config = keyWriteBindings() + Cvar_WriteVariables();

  if (Storage_SetSetting(Host_ConfigKey(), config) === false) {
    Con_Printf("Couldn't save config.\n");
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
 */
function Host_WriteConfig_f(): void {
  // a dedicated server has no config
  if (
    host_state.host_initialized !== true || client_host_state.host === null
  ) {
    return;
  }

  let name = Cmd_Argc() >= 2 ? Cmd_Argv(1) : "config.cfg";
  if (name.endsWith(".cfg") === false) name += ".cfg";

  const lower = name.toLowerCase();
  const written = lower === "config.cfg" ?
    Host_WriteConfiguration() :
    lower !== "default.cfg" &&
    Storage_SetSetting(
      Host_UserFileKeyFor(COM_ModDirs()[0]?.name ?? null, lower),
      keyWriteBindings() + Cvar_WriteVariables(),
    );
  Con_Printf(written ? "Wrote %s.\n" : "Couldn't write %s.\n", name);
}

/** Cleanly shut down everything */
export function Host_Shutdown() {
  if (!host_state.host_initialized) {
    return;
  }

  Host_WriteConfiguration();

  host_state.host_initialized = false;

  // Shutdown subsystems in reverse order
  const clhost = client_host_state.host;
  if (clhost !== null) {
    clhost.shutdownClient();
  }
  NET_Shutdown();
  LOC_Shutdown(); // Ironwail host.c

  Con_Printf("Host_Shutdown complete\n");
}

INPUT_RegisterPort({ getHostFrametime: () => host_timing.host_frametime });

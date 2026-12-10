/// <reference lib="dom" />
// Origin: WinQuake/host_cmd.c; QW/server/sv_ccmds.c; QW/server/sv_main.c; QW/server/sv_user.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c

import {
  SV_LoadParticlePrecaches,
  SV_SaveParticlePrecaches,
} from "../server/pr_particles.ts";
import { CLIENT_OK, SERVER_OK } from "../../platform/trust.ts";
import {
  COM_GameDirIsValid,
  Sys_FloatTime,
  Sys_Printf,
  URLCfg_MapPathIsSafe,
} from "../../platform/sys.ts";
import { INPUT_RegisterPort } from "../../platform/ports/input_port.ts";
import {
  Storage_GetSetting,
  Storage_ListSettingKeys,
  Storage_RemoveSetting,
  Storage_RequestPersistence,
  Storage_SetSetting,
} from "../../platform/ports/storage_port.ts";
import {
  ComParser,
  Con_DPrintf,
  Con_Printf,
  Con_Warning,
  MSG_WriteAngle,
  MSG_WriteByte,
  MSG_WriteFloat,
  MSG_WriteLong,
  MSG_WriteShort,
  MSG_WriteString,
  SZ_Clear,
} from "../common/common.ts";
import { COM_StripExtension } from "../common/path.ts";
import {
  SV_RATE_DEFAULT,
  SV_RATE_MAX,
  SV_RATE_MIN,
  svc_lightstyle,
  svc_setangle,
  svc_setpause,
  svc_signonnum,
  svc_time,
  svc_updatecolors,
  svc_updatefrags,
  svc_updatename,
  svc_updatestat,
} from "../common/protocol_defs.ts";
import { Q_atof, Q_atoi } from "../common/common.ts";
import {
  MAX_LIGHTSTYLES,
  SAVEGAME_COMMENT_LENGTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  VERSION,
} from "../common/engine_defs.ts";
import {
  EDICT_NUM,
  type edict_t,
  EDICT_TO_PROG,
  NUM_FOR_EDICT,
  PR_GetString,
} from "../progs/progs.ts";
import { PR_ExecuteProgram } from "../progs/pr_exec.ts";
import { PR_ParmKey } from "../server/progdefs.ts";
import {
  ED_NewString,
  ED_ParseEdictFromParser,
  ED_ParseGlobalsFromParser,
  ED_Write,
  ED_WriteGlobals,
  nomonsters,
} from "../progs/pr_edict.ts";
import {
  Cvar_FindVar,
  Cvar_RegisterVariable,
  Cvar_Set,
  Cvar_SetValue,
  cvar_t,
  Cvar_VariableString,
  Cvar_VariableValue,
} from "../console/cvar.ts";
import { net_state } from "../net/net_state.ts";
import {
  Cbuf_AddText,
  Cbuf_Execute,
  Cmd_AddCommand,
  Cmd_Argc,
  Cmd_Args,
  Cmd_Argv,
  Cmd_ExecuteString,
  Cmd_ForwardToServer,
  src_client,
  src_command,
} from "../console/cmd.ts";
import {
  SV_DropClient,
  SV_SaveSpawnparms,
  SV_SpawnServer,
  SV_WriteClientdataToMessage,
} from "../server/sv_main.ts";
import {
  type client_t,
  FL_GODMODE,
  FL_NOTARGET,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
  NUM_PING_TIMES,
  NUM_SPAWN_PARMS,
  PRESPAWN_FLUSH,
  PRESPAWN_SIGNONBUFS,
  sv,
  svs,
} from "../server/server.ts";
import {
  ca_connected,
  ca_dedicated,
  client_host_state,
  type ClientState,
  MAX_DEMOS,
  SIGNONS,
} from "./client_host.ts";
import { key_game, keyModalActive } from "../keys/keys.ts";
import { MAXCMDLINE } from "../keys/key_tables.ts";
import { hostname, NET_IsLocalServerSocket } from "../net/net_main.ts";
import { NET_DiagChoke, NET_DiagLoss } from "../net/net_diag.ts";
import { SV_LinkEdict } from "../server/world.ts";
import { SV_BroadcastPrintf, SV_ClientPrintf } from "../server/sv_send.ts";
import { server_context } from "./server_context.ts";
import {
  COM_BaseIsOwnData,
  COM_EnsureFile,
  COM_FindFile,
  COM_GameDirExists,
  COM_ListGameDirs,
  COM_ListMaps,
  COM_SearchPathLines,
} from "../pak/pak.ts";
import { COM_GameDirArgs, COM_IsMissionPack } from "../common/com_args.ts";
import { com_args_state } from "../common/com_args_state.ts";
import { mod_alias, type model_t } from "../model/mod_types.ts";
import { Mod_Extradata, Mod_ForName, Mod_Print } from "../model/model.ts";
import { Host_CommandClient, host_state } from "./host_state.ts";
import { localClient } from "./local_client.ts";
import {
  localServerCommandText,
  localServerForward,
  type LocalServerLink,
  localServerLink,
} from "./local_server.ts";
import { PR_GlobalStruct, qcvm } from "../progs/progs_state.ts";
import { cmd_state } from "../console/cmd_state.ts";
import { sprintf } from "../console/sprintf.ts";
import { keyState } from "../keys/key_state.ts";
import { game_client_state } from "../game/game_client.ts";
import type { GameModule } from "../game/game_module.ts";

// The engine client is client_host_state.host (client_host.ts), null on a
// dedicated server. The screen (the loading plaque, modal prompts) is the
// game client's (game_client_state.client, null on a dedicated server).

// _cl_name and _cl_color with no client, and the slot autosave.ts saves to
const no_cl_name = { string: "player" };
const no_cl_color = { value: 0 };
const no_cl_rate = { value: SV_RATE_DEFAULT };
const AUTOSAVE_SLOT = "autosave";

/** cls.state == ca_dedicated: no client, or one set dedicated (tools, tests) */
function Host_Dedicated() {
  const clhost = client_host_state.host;
  return clhost === null || clhost.cls.state === ca_dedicated;
}

/** cls.state == ca_connected */
function Host_ClientConnected() {
  const clhost = client_host_state.host;
  return clhost !== null && clhost.cls.state === ca_connected;
}

/** cls.demoplayback */
function Host_DemoPlayback() {
  const clhost = client_host_state.host;
  return clhost !== null && clhost.cls.demoplayback === true;
}

/** cl_name, the client's _cl_name cvar */
function Host_ClName() {
  const clhost = client_host_state.host;
  return clhost !== null ? clhost.cl_name : no_cl_name;
}

/** cl_color, the client's _cl_color cvar */
function Host_ClColor() {
  const clhost = client_host_state.host;
  return clhost !== null ? clhost.cl_color : no_cl_color;
}

/** cl_rate, the client's _cl_rate cvar */
function Host_ClRate() {
  const clhost = client_host_state.host;
  return clhost !== null ? clhost.cl_rate : no_cl_rate;
}

/** The page's autosave (autosave.ts), or null */
function Host_Autosave() {
  const clhost = client_host_state.host;
  return clhost !== null ? clhost.autosave : null;
}

/** gl_screen.c SCR_BeginLoadingPlaque, through the game client if there is one */
function SCR_BeginLoadingPlaque() {
  const client = game_client_state.client;
  if (client !== null) client.beginLoadingPlaque();
}

/** gl_screen.c SCR_EndLoadingPlaque, through the game client if there is one */
function SCR_EndLoadingPlaque() {
  const client = game_client_state.client;
  if (client !== null) client.endLoadingPlaque();
}

/**
 * Web-only: on a page whose server runs in a Worker, the server half of map
 * and load runs there; once it has spawned, the client connects as it does
 * after SV_SpawnServer here. A server that didn't spawn takes the plaque
 * down, as a failed connect does (docs/design/server-worker.md, Failure).
 */
function Host_SpawnInWorker(
  link: LocalServerLink,
  mapfile: string,
  save: { readonly key: string; readonly value: string } | null,
): void {
  link.spawn(localServerCommandText(), mapfile, save, (spawned) => {
    if (spawned === true) {
      Cbuf_AddText("connect local\n");
    } else {
      SCR_EndLoadingPlaque();
    }
  });
}

// Host_InitCommands

// Web-only cvar (no Quake equivalent): save the game when the page is hidden
// (Host_AutoSave). 0 turns it off.
const web_autosave = new cvar_t("web_autosave", "1", true);

// Deliberate deviation from host_cmd.c, which trusts every client: it gates
// god, notarget, fly, noclip, give and kick on deathmatch alone, and pause not
// at all, because NetQuake assumed a LAN of friends. Anyone with an Icaro
// room's link can join it, so a guest (Host_ClientIsGuest) can't kick or
// pause, and gets the cheats only when the server sets sv_guestcheats 1. The
// player at this machine (single-player, a room's host, the agent's headless
// host) keeps id's powers. Not saved: every server starts with guests barred.
const sv_guestcheats = new cvar_t("sv_guestcheats", "0");

// Ironwail host_cmd.c (registered in sv_main.c there): whether restarting a
// level loads the last save. 0 never, 1 asks, 2 when the player is dead,
// 3 or more always.
export const sv_autoload = new cvar_t("sv_autoload", "2", true);

/**
 * Whether client joined over a network driver and isn't privileged: anyone
 * but the player on this machine's loopback connection (net_loop.ts).
 */
export function Host_ClientIsGuest(client: client_t): boolean {
  return client.privileged === false &&
    NET_IsLocalServerSocket(client.netconnection) === false;
}

/**
 * The cheat commands' check: host_cmd.c's, then Icaro's guest rule. Exported
 * for the game's cheat commands (game.ts give).
 */
export function Host_CheatAllowed(): boolean {
  const host_client = Host_CommandClient();
  if (
    PR_GlobalStruct().deathmatch !== 0 &&
    host_client.privileged === false
  ) {
    return false; // id's C refuses silently
  }

  if (
    sv_guestcheats.value === 0 && Host_ClientIsGuest(host_client)
  ) {
    SV_ClientPrintf(host_client, "Cheats are for the host only.\n");
    return false;
  }

  return true;
}

// QuakeWorld's chat flood protection (QW/server/sv_ccmds.c): more than
// fp_messages lines in fp_persecond seconds silences the client for
// fp_secondsdead seconds. NetQuake has none. Icaro applies it to guests only.
// QW times it with realtime; net_time is the same clock, and NET_GetMessage
// refreshes it just before the client's command runs.
let fp_messages = 4;
let fp_persecond = 4;
let fp_secondsdead = 10;
let fp_msg = "";

/** sv.paused starts false and pause toggles it to a number (sv.paused ^ 1). */
function Host_ServerPaused(): boolean {
  return sv.paused !== false && sv.paused !== 0;
}

/** QW/server/sv_ccmds.c SV_Floodprot_f. */
function Host_Floodprot_f() {
  if (Cmd_Argc() === 1) {
    if (fp_messages !== 0) {
      Con_Printf(
        "Current floodprot settings: \nAfter %d msgs per %d seconds, silence for %d seconds\n",
        fp_messages,
        fp_persecond,
        fp_secondsdead,
      );
      return;
    }
    Con_Printf("No floodprots enabled.\n");
  }

  if (Cmd_Argc() !== 4) {
    Con_Printf(
      "Usage: floodprot <# of messages> <per # of seconds> <seconds to silence>\n",
    );
    Con_Printf(
      "Use floodprotmsg to set a custom message to say to the flooder.\n",
    );
    return;
  }

  const arg1 = parseInt(Cmd_Argv(1)) || 0; // atoi
  const arg2 = parseInt(Cmd_Argv(2)) || 0;
  const arg3 = parseInt(Cmd_Argv(3)) || 0;

  if (arg1 <= 0 || arg2 <= 0 || arg3 <= 0) {
    Con_Printf("All values must be positive numbers\n");
    return;
  }

  if (arg1 > 10) {
    Con_Printf("Can only track up to 10 messages.\n");
    return;
  }

  fp_messages = arg1;
  fp_persecond = arg2;
  fp_secondsdead = arg3;
}

/** QW/server/sv_ccmds.c SV_Floodprotmsg_f. */
function Host_Floodprotmsg_f() {
  if (Cmd_Argc() === 1) {
    Con_Printf("Current msg: %s\n", fp_msg);
    return;
  } else if (Cmd_Argc() !== 2) {
    Con_Printf('Usage: floodprotmsg "<message>"\n');
    return;
  }
  fp_msg = Cmd_Argv(1);
}

/**
 * QW/server/sv_user.c SV_Say's flood check: true (and the client is told) when
 * client may not send this chat line. Records the line otherwise.
 */
export function Host_ChatFlooded(client: client_t): boolean {
  if (fp_messages === 0 || Host_ClientIsGuest(client) === false) {
    return false;
  }

  const host_client = Host_CommandClient();
  if (Host_ServerPaused() === false && net_state.net_time < client.lockedtill) {
    // host.ts SV_ClientPrintf formats only %s
    const left = (client.lockedtill - net_state.net_time) | 0;
    SV_ClientPrintf(
      host_client,
      "You can't talk for %s more seconds\n",
      String(left),
    );
    return true;
  }

  let tmp = client.whensaidhead - fp_messages + 1;
  if (tmp < 0) tmp = 10 + tmp;
  if (
    Host_ServerPaused() === false && client.whensaid[tmp] !== 0 &&
    net_state.net_time - client.whensaid[tmp] < fp_persecond
  ) {
    client.lockedtill = net_state.net_time + fp_secondsdead;
    if (fp_msg !== "") {
      SV_ClientPrintf(host_client, "FloodProt: %s\n", fp_msg);
    } else {
      SV_ClientPrintf(
        host_client,
        "FloodProt: You can't talk for %s seconds.\n",
        String(fp_secondsdead),
      );
    }
    return true;
  }

  client.whensaidhead++;
  if (client.whensaidhead > 9) client.whensaidhead = 0;
  client.whensaid[client.whensaidhead] = net_state.net_time;
  return false;
}

/**
 * QW/server/sv_main.c SV_ExtractFromUserinfo's name spam check: true when
 * client may not change its name now. Deviation: QW kicks the client for a
 * seventh change within five seconds of the first; Icaro refuses the change.
 * Guests only, as with chat.
 */
export function Host_NameFlooded(client: client_t): boolean {
  if (Host_ServerPaused() || Host_ClientIsGuest(client) === false) return false;

  if (
    client.lastnametime === 0 || net_state.net_time - client.lastnametime > 5
  ) {
    client.lastnamecount = 0;
    client.lastnametime = net_state.net_time;
  } else if (client.lastnamecount++ > 4) {
    SV_ClientPrintf(
      Host_CommandClient(),
      "You can't change your name that often.\n",
    );
    return true;
  }

  return false;
}

/**
 * Host_NameFlooded's limit for color commands, which QW doesn't limit. Counted
 * apart from names: a client sends both at every signon.
 */
export function Host_ColorFlooded(client: client_t): boolean {
  if (Host_ServerPaused() || Host_ClientIsGuest(client) === false) return false;

  if (
    client.lastcolortime === 0 || net_state.net_time - client.lastcolortime > 5
  ) {
    client.lastcolorcount = 0;
    client.lastcolortime = net_state.net_time;
  } else if (client.lastcolorcount++ > 4) {
    SV_ClientPrintf(
      Host_CommandClient(),
      "You can't change your color that often.\n",
    );
    return true;
  }

  return false;
}

/**
 * Registers the host's commands, and the game's (GameModule.initCommands)
 * where host_cmd.c registered give.
 */
export function Host_InitCommands(game: GameModule): void {
  if (Cvar_FindVar(web_autosave.name) === null) {
    Cvar_RegisterVariable(web_autosave);
  }
  if (Cvar_FindVar(sv_guestcheats.name) === null) {
    Cvar_RegisterVariable(sv_guestcheats);
    Cvar_RegisterVariable(sv_autoload);
  }
  // CLIENT_OK below: id's list of what a client may send (sv_user.c
  // SV_ReadClientMessage; its ban is in SV_ClientCommandAllowed)
  Cmd_AddCommand("floodprot", Host_Floodprot_f);
  Cmd_AddCommand("floodprotmsg", Host_Floodprotmsg_f);

  Cmd_AddCommand("status", Host_Status_f, CLIENT_OK);
  Cmd_AddCommand("quit", Host_Quit_f);
  Cmd_AddCommand("map", Host_Map_f);
  Cmd_AddCommand("changelevel", Host_Changelevel_f);
  Cmd_AddCommand("restart", Host_Restart_f);
  // SERVER_OK: sv_main.c SV_SendReconnect, every level change
  Cmd_AddCommand("reconnect", Host_Reconnect_f, SERVER_OK);
  Cmd_AddCommand("connect", Host_Connect_f);
  Cmd_AddCommand("name", Host_Name_f, CLIENT_OK);
  Cmd_AddCommand("pause", Host_Pause_f, CLIENT_OK);
  Cmd_AddCommand("say", Host_Say_f, CLIENT_OK);
  Cmd_AddCommand("say_team", Host_Say_Team_f, CLIENT_OK);
  Cmd_AddCommand("tell", Host_Tell_f, CLIENT_OK);
  // SERVER_OK: quakec_rogue and quakec_ctf teamplay.qc: team colours
  Cmd_AddCommand("color", Host_Color_f, CLIENT_OK | SERVER_OK);
  Cmd_AddCommand("rate", Host_Rate_f, CLIENT_OK);
  Cmd_AddCommand("kill", Host_Kill_f, CLIENT_OK);
  Cmd_AddCommand("god", Host_God_f, CLIENT_OK);
  Cmd_AddCommand("notarget", Host_Notarget_f, CLIENT_OK);
  Cmd_AddCommand("fly", Host_Fly_f, CLIENT_OK);
  Cmd_AddCommand("noclip", Host_Noclip_f, CLIENT_OK);
  // CLIENT_OK: forwarded to the server, so on QuakeSpasm's list (sv_user.c)
  Cmd_AddCommand("setpos", Host_SetPos_f, CLIENT_OK);
  // No flags: neither a client nor a remote server's stuffcmd may run these
  // (platform/trust.ts)
  Cmd_AddCommand("game", Host_Game_f);
  Cmd_AddCommand("gamedir", Host_Game_f); // Quakespasm-Spiked, FTEQW
  Cmd_AddCommand("games", Host_Mods_f); // QuakeSpasm: an alias of "mods"
  Cmd_AddCommand("mods", Host_Mods_f);
  Cmd_AddCommand("maps", Host_Maps_f);
  Cmd_AddCommand("mapname", Host_Mapname_f);
  Cmd_AddCommand("randmap", Host_Randmap_f);
  Cmd_AddCommand("path", COM_Path_f);
  Cmd_AddCommand("version", Host_Version_f);
  game.initCommands(); // the game's commands: Quake's give
  Cmd_AddCommand("ping", Host_Ping_f, CLIENT_OK);
  Cmd_AddCommand("kick", Host_Kick_f, CLIENT_OK);
  Cmd_AddCommand("save", Host_Savegame_f);
  Cmd_AddCommand("load", Host_Loadgame_f);
  Cmd_AddCommand("savegame", Host_Savegame_f);
  Cmd_AddCommand("loadgame", Host_Loadgame_f);
  Cmd_AddCommand("startdemos", Host_Startdemos_f);
  Cmd_AddCommand("demos", Host_Demos_f);
  Cmd_AddCommand("stopdemo", Host_Stopdemo_f);

  Cmd_AddCommand("viewmodel", Host_Viewmodel_f);
  Cmd_AddCommand("viewframe", Host_Viewframe_f);
  Cmd_AddCommand("viewnext", Host_Viewnext_f);
  Cmd_AddCommand("viewprev", Host_Viewprev_f);

  Cmd_AddCommand("mcache", Mod_Print);
  Cmd_AddCommand("spawn", Host_Spawn_f, CLIENT_OK);
  Cmd_AddCommand("begin", Host_Begin_f, CLIENT_OK);
  Cmd_AddCommand("prespawn", Host_PreSpawn_f, CLIENT_OK);

  Cmd_AddCommand("vibrate", Host_Vibrate_f); // 2021 re-release
}

function Host_Status_f() {
  let print;

  if (cmd_state.cmd_source === src_command) {
    if (!sv.active) {
      Cmd_ForwardToServer();
      return;
    }

    print = Host_Status_ConPrint;
  } else {
    print = Host_Status_ClientPrint;
  }

  // Deliberate deviation from host_cmd.c, which shows every client everyone's
  // address: a guest (see sv_guestcheats above) sees only its own, which says
  // nothing about anyone else. The console's status doesn't consult
  // host_client, which is null there.
  const hideOthers = cmd_state.cmd_source !== src_command &&
    Host_ClientIsGuest(Host_CommandClient());

  print("host:    " + Cvar_VariableString("hostname") + "\n");
  print("version: " + VERSION.toFixed(2) + "\n");
  // C prints the tcp/ip and ipx addresses here; this port has neither
  print("map:     " + sv.name + "\n");
  print(
    "players: " + net_state.net_activeconnections + " active (" +
      svs.maxclients +
      " max)\n\n",
  );

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client.active) {
      continue;
    }

    let seconds = (net_state.net_time - client.netconnection!.connecttime) | 0;
    let minutes = (seconds / 60) | 0;
    let hours;
    if (minutes) {
      seconds -= minutes * 60;
      hours = (minutes / 60) | 0;
      if (hours) {
        minutes -= hours * 60;
      }
    } else {
      hours = 0;
    }

    // "#%-2u %-16.16s  %3i  %2i:%02i:%02i\n"
    print(
      "#" + String(j + 1).padEnd(2, " ") +
        " " + client.name.substring(0, 16).padEnd(16, " ") +
        "  " + String(client.edict!.v.frags | 0).padStart(3, " ") +
        "  " + String(hours).padStart(2, " ") +
        ":" + String(minutes).padStart(2, "0") +
        ":" + String(seconds).padStart(2, "0") + "\n",
    );
    // the line stays, so each player is still two lines
    const address = hideOthers && client !== host_state.host_client ?
      "hidden" :
      client.netconnection!.address;
    print("   " + address + "\n");
  }
}

function Host_Status_ConPrint(s: string): void {
  Con_Printf("%s", s);
}

function Host_Status_ClientPrint(s: string): void {
  SV_ClientPrintf(Host_CommandClient(), "%s", s);
}

function Host_Quit_f() {
  server_context.Host_Shutdown();
}

/**
 * Ironwail's cl.mapname (the world model's name without "maps/" and ".bsp"),
 * which this port's client_state_t doesn't keep
 */
export function Host_ClientMapName(cl: ClientState): string {
  if (cl.worldmodel === null || cl.worldmodel === undefined) {
    return "";
  }

  let name = cl.worldmodel.name;
  if (name.startsWith("maps/")) {
    name = name.substring(5);
  }
  return COM_StripExtension(name);
}

// Ironwail host_cmd.c FileList_Print. Not ported: the map descriptions and the
// highlighting of the substring.
function Host_PrintList(
  names: string[],
  types: [string, string],
  substr: string,
): void {
  const search = substr.toLowerCase();
  let count = 0;
  for (const name of names) {
    if (search !== "" && !name.toLowerCase().includes(search)) continue;
    Con_Printf("   %s\n", name);
    count++;
  }

  const type = types[count !== 1 ? 1 : 0];
  if (search === "") {
    if (count > 0) Con_Printf("%i %s\n", count, type);
    else Con_Printf("no %s found\n", types[1]);
  } else if (count > 0) {
    Con_Printf('%i %s containing "%s"\n', count, type, substr);
  } else {
    Con_Printf('no %s found containing "%s"\n', types[1], substr);
  }
}

// The maps listed: as QuakeSpasm and Ironwail, without id1's own, which are
// not add-on levels
function Host_ExtraMaps(): string[] {
  return COM_ListMaps().filter((map) => !map.base).map((map) => map.name);
}

/**
 * Ironwail host_cmd.c Host_Maps_f: maps [substring]. (QuakeSpasm's argument
 * is a game directory instead.)
 */
function Host_Maps_f(): void {
  Host_PrintList(
    Host_ExtraMaps(),
    ["map", "maps"],
    Cmd_Argc() >= 2 ? Cmd_Argv(1) : "",
  );
}

/** Ironwail host_cmd.c Host_Mods_f: mods [substring] */
function Host_Mods_f(): void {
  Host_PrintList(
    COM_ListGameDirs(),
    ["mod", "mods"],
    Cmd_Argc() >= 2 ? Cmd_Argv(1) : "",
  );
}

/** QuakeSpasm/Ironwail host_cmd.c Host_Mapname_f */
function Host_Mapname_f(): void {
  if (sv.active) {
    Con_Printf('"mapname" is "%s"\n', sv.name);
    return;
  }

  const clhost = client_host_state.host;
  if (clhost !== null && clhost.cls.state === ca_connected) {
    Con_Printf('"mapname" is "%s"\n', Host_ClientMapName(clhost.cl));
    return;
  }

  Con_Printf("no map loaded\n");
}

/**
 * QuakeSpasm host_cmd.c Host_Randmap_f: one of the maps `maps` lists.
 * (Ironwail also picks id1's.)
 */
function Host_Randmap_f(): void {
  if (cmd_state.cmd_source !== src_command) return;

  const maps = Host_ExtraMaps();
  if (maps.length === 0) {
    Con_Printf("no maps\n");
    return;
  }

  const name = maps[Math.floor(Math.random() * maps.length)];
  Con_Printf("Starting map %s...\n", name);
  Cbuf_AddText("map " + name + "\n");
}

/** QuakeSpasm/Ironwail common.c COM_Path_f */
function COM_Path_f(): void {
  Con_Printf("Current search path:\n");
  for (const line of COM_SearchPathLines()) Con_Printf("%s\n", line);
}

/**
 * Web-only: restarts the game with the game directory dir, or with id1 alone
 * when null. The browser's reloads the page with ?game= (app/engine_start.ts).
 */
export type host_gameswitch_t = (dirs: readonly string[]) => void;

let host_gameswitch: host_gameswitch_t | null = null;

export function Host_SetGameSwitcher(fn: host_gameswitch_t | null): void {
  host_gameswitch = fn;
}

// COM_GameDirExists is asynchronous in the browser: the check in flight
let host_gamecheck: Promise<void> = Promise.resolve();

/** Resolves once the last `game` command has switched or refused (tests) */
export function Host_GameSettled(): Promise<void> {
  return host_gamecheck;
}

/** The game directory loaded after id1, or "id1" */
export function Host_GameName(): string {
  const dirs = COM_GameDirArgs(com_args_state.com_argv);
  return dirs.length > 0 ? dirs[dirs.length - 1] : "id1";
}

/**
 * COM_Game_f's shareware check: whether `game` needs the registered version
 * here. Deliberate deviation from QuakeSpasm: not over a base that isn't id's
 * data (Icaro's, or a game's own), where COM_CheckRegistered lets a game directory run (common.ts), nor for content
 * with no registered version
 */
function Host_GameNeedsRegistered(): boolean {
  const { content, registered } = com_args_state;
  if (content === null || content.registeredPic === null) return false;
  return (registered === null || registered.value === 0) &&
    COM_BaseIsOwnData() === false;
}

/** Why `game` can't switch here at all, for the Mods menu, or null */
export function Host_GameSwitchRefusal(): string | null {
  if (Host_GameNeedsRegistered()) return "Mods need the registered version.";
  if (host_gameswitch === null) return "To switch, restart with -game <dir>.";
  return null;
}

/**
 * game [directory ...] [-pack ...], also `gamedir`: "-" arguments (mission
 * packs) are mounted first, then the directories in the order given.
 *
 * Deliberate deviation: C switches the file system in place. The browser
 * reloads the page with one ?game= per directory instead
 * (Host_SetGameSwitcher). With no switcher (a dedicated server, the desktop
 * app) it only says what to do. Over a base that isn't id's data it switches
 * without the registered version (Host_GameNeedsRegistered).
 * @see Quakespasm-Spiked Quake/common.c COM_Game_f
 */
function Host_Game_f(): void {
  // not C: a client's or a remote server's command never reloads the page
  if (cmd_state.cmd_source !== src_command) return;

  if (Cmd_Argc() < 2) {
    Con_Printf('"game" is "%s"\n', Host_GameName());
    return;
  }

  // disable shareware quake (COM_CheckRegistered would stop the new page),
  // except over a base that isn't id's data (Host_GameNeedsRegistered)
  if (Host_GameNeedsRegistered()) {
    Con_Printf("You must have the registered version to use modified games\n");
    return;
  }

  const packs: string[] = [];
  const named: string[] = [];
  for (let i = 1; i < Cmd_Argc(); i++) {
    let p = Cmd_Argv(i);
    const pack = p.startsWith("-");
    if (pack) p = p.slice(1);
    if (p === "" || p === "." || /\.\.|[/\\:]/.test(p)) {
      Con_Printf("gamedir should be a single directory name, not a path\n");
      return;
    }
    const lower = p.toLowerCase();
    if (lower === "id1") continue; // always there
    if (COM_IsMissionPack(lower)) p = lower;
    if (COM_GameDirIsValid(p) === false) {
      Con_Printf('No such game directory "%s"\n', p);
      return;
    }
    (pack ? packs : named).push(p);
  }

  const seen = new Set<string>();
  const dirs = [...packs, ...named].filter((dir) => {
    const lower = dir.toLowerCase();
    if (seen.has(lower)) return false;
    seen.add(lower);
    return true;
  });
  const current = COM_GameDirArgs(com_args_state.com_argv);
  if (dirs.join(";").toLowerCase() === current.join(";").toLowerCase()) {
    Con_Printf('"game" is already "%s"\n', Host_GameName());
    return;
  }

  const gameswitch = host_gameswitch;
  if (gameswitch === null) {
    Con_Printf(
      '"game" can\'t be changed while running: restart with -game <dir>\n',
    );
    return;
  }

  host_gamecheck = Promise.all(dirs.map(COM_GameDirExists)).then((found) => {
    const missing = found.indexOf(false);
    if (missing !== -1) {
      Con_Printf('No such game directory "%s"\n', dirs[missing]);
      return;
    }

    // Kill the server. The page's unload writes the config (host.ts).
    const clhost = client_host_state.host;
    if (clhost !== null) clhost.CL_Disconnect();
    server_context.Host_ShutdownServer(true);

    Con_Printf('"game" changed to "%s"\n', dirs.join(";") || "id1");
    gameswitch(dirs);
  });
}

function Host_Map_f() {
  // Ironwail: with no map name, say what is running instead of starting a
  // server for an empty name
  const clhost = client_host_state.host;
  if (Cmd_Argc() < 2) {
    if (Host_Dedicated()) {
      if (sv.active) {
        Con_Printf("Current map: %s\n", sv.name);
      } else {
        Con_Printf("Server not active\n");
      }
    } else if (clhost!.cls.state === ca_connected) {
      Con_Printf(
        "Current map: %s ( %s )\n",
        clhost!.cl.levelname,
        Host_ClientMapName(clhost!.cl),
      );
    } else {
      Con_Printf("map <levelname>: start a new server\n");
    }

    return;
  }

  if (cmd_state.cmd_source !== src_command) {
    return;
  }

  let name = Cmd_Argv(1);
  // remove (any) trailing ".bsp" from mapname -- S.A. (QuakeSpasm/Ironwail)
  const bsp = name.indexOf(".bsp");
  if (bsp !== -1 && bsp + 4 === name.length) {
    name = name.substring(0, bsp);
  }

  const filename = "maps/" + name + ".bsp";

  // If the map file isn't loaded yet, fetch it on demand
  if (COM_FindFile(filename) === null) {
    Con_Printf("Fetching %s...\n", filename);
    COM_EnsureFile(filename).then((success) => {
      if (success) {
        // Re-issue the map command now that the file is cached
        Cbuf_AddText("map " + name + "\n");
      } else {
        Con_Printf("Couldn't find map: %s\n", name);
      }
    });
    return;
  }

  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  const autosave = Host_Autosave();
  if (autosave !== null) autosave.Autosave_Consume(); // web-only: a new game replaces the autosave's game (autosave.ts)

  if (clhost !== null) clhost.CL_Disconnect();
  server_context.Host_ShutdownServer(false);

  keyState.keyDest = key_game; // remove console or menu
  SCR_BeginLoadingPlaque();

  if (clhost !== null) {
    const cls = clhost.cls;
    cls.mapstring = "";
    for (let i = 0; i < Cmd_Argc(); i++) {
      cls.mapstring += Cmd_Argv(i) + " ";
    }

    cls.mapstring += "\n";
  }

  const link = localServerLink();
  if (link !== null && clhost !== null) {
    const cls = clhost.cls;
    cls.spawnparms = "";
    for (let i = 2; i < Cmd_Argc(); i++) {
      cls.spawnparms += Cmd_Argv(i) + " ";
    }
    Host_SpawnInWorker(link, filename, null);
    return;
  }

  svs.serverflags = 0; // haven't completed an episode yet

  SV_SpawnServer(name);

  if (!sv.active) {
    return;
  }

  if (Host_Dedicated() === false) {
    const cls = clhost!.cls;
    cls.spawnparms = "";

    for (let i = 2; i < Cmd_Argc(); i++) {
      cls.spawnparms += Cmd_Argv(i) + " ";
    }

    Cmd_ExecuteString("connect local", src_command);
  }
}

// Web-only: the level whose map the last changelevel failed to fetch, for the
// command it queues to raise the error
let changelevel_missing: string | null = null;

// Web-only: how a changelevel fetches a map this thread lacks
let changelevel_fetch: (filename: string) => Promise<boolean> = COM_EnsureFile;

/**
 * Web-only: replaces how changelevel fetches a missing map (null: this
 * thread's COM_EnsureFile). A server in a Worker also has the page fetch it,
 * whose client loads the map from its own files when it reconnects.
 */
export function Host_SetChangelevelFetch(
  fetch: ((filename: string) => Promise<boolean>) | null,
): void {
  changelevel_fetch = fetch !== null ? fetch : COM_EnsureFile;
}

/**
 * Loads sv.lastsave. False if the load failed: its SV_SpawnServer is what
 * clears sv.autoloading.
 */
function Host_LoadLastSave(): boolean {
  sv.autoloading = true;
  Con_Printf("Autoloading...\n");
  Cbuf_AddText('load "' + sv.lastsave + '"\n');
  Cbuf_Execute();

  if (sv.autoloading === true) {
    sv.autoloading = false;
    Con_Printf("Autoload failed!\n");
    return false;
  }

  return true;
}

/**
 * Ironwail host_cmd.c Host_AutoLoad. True if the caller (restart, or
 * changelevel to the same map) has nothing left to do. command is the
 * caller's command line: deviation, SCR_ModalMessage can't block here, so
 * with sv_autoload 1 the game runs on behind the prompt, and "no" clears
 * lastsave and queues the command again.
 */
function Host_AutoLoad(command: string): boolean {
  if (
    sv_autoload.value === 0 || sv.lastsave === "" || svs.maxclients !== 1 ||
    localClient().intermission !== 0
  ) return false;

  if (sv_autoload.value < 2) {
    const client = game_client_state.client;
    // with no screen to ask on, yes, as C's dedicated SCR_ModalMessage
    if (client !== null) {
      // the dead player's progs can queue restart again while we ask
      if (keyModalActive()) return true;
      const spawncount = svs.spawncount;
      client.modalMessage("Load last save? (y/n)", function (yes) {
        // a game that has moved on meanwhile is left alone
        if (sv.active === false || svs.spawncount !== spawncount) return;
        if (yes === true && Host_LoadLastSave()) return;
        sv.lastsave = "";
        Cbuf_AddText(command + "\n");
      });
      return true;
    }
  } else if (sv_autoload.value < 3) {
    const player = svs.clients[0].edict;
    if (player !== null && player.v.health > 0) return false;
  }

  return Host_LoadLastSave();
}

function Host_Changelevel_f() {
  if (localServerForward()) return; // web-only: a server in a Worker
  if (Cmd_Argc() !== 2) {
    Con_Printf("changelevel <levelname> : continue game on a new level\n");
    return;
  }

  if (!sv.active || Host_DemoPlayback()) {
    Con_Printf("Only the server may changelevel\n");
    return;
  }

  const level = Cmd_Argv(1);
  const filename = "maps/" + level + ".bsp";
  const missing = changelevel_missing === level;
  changelevel_missing = null;

  // If the map file isn't loaded yet, fetch it on demand
  if (COM_FindFile(filename) === null) {
    // QuakeSpasm/Ironwail (host_cmd.c Host_Changelevel_f): a map that isn't
    // there is a Host_Error, raised before anything else; WinQuake has no
    // check. Deviation: only a failed fetch shows it's missing, so the server
    // runs on until then, and the fetch queues the command again. Host_Error
    // must come from a command, where the frame catches what it throws.
    if (missing === true) {
      server_context.Host_Error("cannot find map %s", filename);
    }

    const from = sv.name;
    Con_Printf("Fetching %s...\n", filename);
    const done = (success: boolean) => {
      if (success === false) {
        // A game that has ended or moved on meanwhile is left alone
        if (sv.active === false || sv.name !== from) {
          Con_Printf("Couldn't find map: %s\n", level);
          return;
        }

        changelevel_missing = level;
      }

      Cbuf_AddText("changelevel " + level + "\n");
    };
    changelevel_fetch(filename).then(done, () => done(false));
    return;
  }

  // Ironwail: a change to the current map is a restart
  if (sv.name === level && Host_AutoLoad("changelevel " + level)) return;

  SV_SaveSpawnparms();
  SV_SpawnServer(level);
  // Note: SV_SpawnServer handles client reconnection internally via SV_SendReconnect
  // which runs Host_Reconnect_f at once. We do NOT call CL_EstablishConnection
  // here because the client is already connected - it just needs new signon messages.
}

/** Restarts the current server for a dead player */
function Host_Restart_f() {
  if (Host_DemoPlayback() === false && localServerForward()) return; // web-only
  if (Host_DemoPlayback() || !sv.active) {
    return;
  }

  if (cmd_state.cmd_source !== src_command) {
    return;
  }

  if (Host_AutoLoad("restart")) return;

  // must copy out, because it gets cleared in SV_SpawnServer.
  // SV_SpawnServer keeps the clients connected, so each client's
  // spawn_parms (the inventory it entered the level with) survive.
  const mapname = sv.name;
  SV_SpawnServer(mapname);
}

function Host_Reconnect_f() {
  if (Host_DemoPlayback()) { // cross-map demo playback fix from Baker (QuakeSpasm/Ironwail)
    return;
  }

  SCR_BeginLoadingPlaque();
  const clhost = client_host_state.host;
  if (clhost !== null) clhost.CL_ClearSignons(); // need new connection messages
}

function Host_Connect_f() {
  const clhost = client_host_state.host;
  if (clhost !== null) {
    clhost.cls.demonum = -1; // stop demo loop in case this fails
    if (clhost.cls.demoplayback) {
      clhost.CL_StopPlayback();
      clhost.CL_Disconnect();
    }
  }

  // Use Cmd_Argv(1) to get the server address
  // When quoted (e.g., connect "wts://host:port"), Cmd_Argv(1) properly returns the unquoted URL
  // Cmd_Args() would include the quotes which breaks URL parsing
  const name = Cmd_Argv(1);
  if (!name || name.length === 0) {
    Con_Printf("usage: connect <server>\n");
    return;
  }

  if (clhost === null) {
    Con_Printf("connect: client not initialized\n");
    return;
  }

  // CL_EstablishConnection is async (WebTransport handshake), so the loading
  // plaque of C's Host_Reconnect_f goes up when it settles, and only if it
  // connected: in C a failed connect is a Host_Error, which never returns here.
  // Its other half, clearing the signons, is not repeated: the connection has
  // done it, and by now the first signon message may have been read, which a
  // mid-game record needs.
  clhost.CL_EstablishConnection(name).then((connected) => {
    if (connected === true && !Host_DemoPlayback()) SCR_BeginLoadingPlaque();
  }).catch((e) => {
    Con_Printf("connect: %s\n", e.message);
  });
}

function Host_Name_f() {
  let newName;

  if (Cmd_Argc() === 1) {
    Con_Printf('"name" is "%s"\n', Host_ClName().string);
    return;
  }

  if (Cmd_Argc() === 2) {
    newName = Cmd_Argv(1);
  } else {
    newName = Cmd_Args()!; // three or more tokens
  }

  // Max 15 chars. Bytes 128 to 255 are Quake's gold and red glyphs, which C
  // keeps; control characters and anything wider than a byte are removed.
  newName = newName.replace(/[^\x20-\x7E\x80-\xFF]/g, "");
  if (newName.length > 15) {
    newName = newName.substring(0, 15);
  }
  if (newName.length === 0) {
    newName = "player"; // Fallback for empty names
  }

  if (cmd_state.cmd_source === src_command) {
    // Client-side: update cvar and forward to server
    if (Host_ClName().string === newName) {
      return;
    }

    Cvar_Set("_cl_name", newName);

    if (Host_ClientConnected()) {
      Cmd_ForwardToServer();
    }

    return;
  }

  // Server-side: update the client's name (only if changed)
  const host_client = Host_CommandClient();
  if (host_client.name === newName) {
    return; // No change, skip update
  }

  if (Host_NameFlooded(host_client)) return;

  if (
    host_client.name !== "" &&
    host_client.name !== "unconnected"
  ) {
    Con_Printf("%s renamed to %s\n", host_client.name, newName);
  }

  host_client.name = newName;

  // Set the netname on the edict
  if (host_client.edict != null) {
    host_client.edict.v.netname = ED_NewString(newName);
  }

  // Send notification to all clients
  MSG_WriteByte(sv.reliable_datagram, svc_updatename);
  MSG_WriteByte(
    sv.reliable_datagram,
    svs.clients.indexOf(host_client),
  );
  MSG_WriteString(sv.reliable_datagram, host_client.name);
}

function Host_Pause_f() {
  // ericw -- demo pause support (QuakeSpasm, inspired by MarkV)
  const clhost = client_host_state.host;
  if (clhost !== null && clhost.cls.demoplayback) {
    const cls = clhost.cls;
    cls.demopaused = cls.demopaused !== true;
    clhost.cl.paused = cls.demopaused === true ? 1 : 0;
    return;
  }

  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  // Icaro: a guest can't pause (see sv_guestcheats above); id's C lets anyone
  const host_client = Host_CommandClient();
  if (Host_ClientIsGuest(host_client)) {
    SV_ClientPrintf(host_client, "Only the host can pause.\n");
    return;
  }

  if (Cvar_VariableValue("pausable") === 0) {
    SV_ClientPrintf(host_client, "Pause not allowed.\n");
  } else {
    sv.paused = sv.paused ? 0 : 1; // C: sv.paused ^= 1

    if (sv.paused) {
      SV_BroadcastPrintf(
        "%s paused the game\n",
        PR_GetString(host_state.sv_player!.v.netname),
      );
    } else {
      SV_BroadcastPrintf(
        "%s unpaused the game\n",
        PR_GetString(host_state.sv_player!.v.netname),
      );
    }

    // send notification to all clients
    MSG_WriteByte(sv.reliable_datagram, svc_setpause);
    MSG_WriteByte(sv.reliable_datagram, sv.paused);
  }
}

/**
 * The check-length-and-truncate step of Ironwail's Host_Say and Host_Tell_f.
 * id's C cuts the line to fit a 64-byte buffer (about 46 characters of
 * message); Ironwail's buffer is MAXCMDLINE. Without truncation it drops
 * trailing CRs and LFs, and the closing quote only if the message began with
 * one (id's C drops the last character whether or not it is a quote).
 */
export function Host_ChatLine(text: string, quoted: boolean): string {
  if (text.length >= MAXCMDLINE - 1) {
    return text.substring(0, MAXCMDLINE - 2) + "\n";
  }

  let j = text.length;
  while (j > 0) {
    const c = text.charAt(j - 1);
    if (c !== "\r" && c !== "\n" && (c !== '"' || quoted === false)) {
      break;
    }
    if (c === '"') {
      quoted = false;
    }
    j--;
  }

  return text.substring(0, j) + "\n";
}

function Host_Say(teamonly: boolean): void {
  let fromServer = false;

  if (cmd_state.cmd_source === src_command) {
    if (Host_Dedicated()) {
      fromServer = true;
      teamonly = false;
    } else {
      Cmd_ForwardToServer();
      return;
    }
  }

  if (Cmd_Argc() < 2) return;

  // C's save is host_client, past svs.clients from the console, where it
  // is never read
  const save = fromServer ? null : Host_CommandClient();
  if (save !== null && Host_ChatFlooded(save)) return;

  let p = Cmd_Args()!; // Cmd_Argc() checked above

  // remove quotes if present
  let quoted = false;
  if (p.charAt(0) === '"') {
    p = p.substring(1);
    quoted = true;
  }

  // turn on color set 1
  let text;
  if (save !== null) {
    text = "\x01" + save.name + ": " + p;
  } else {
    text = "\x01<" + hostname.string + "> " + p;
  }

  text = Host_ChatLine(text, quoted);

  const teamplayValue = Cvar_VariableValue("teamplay");

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (client == null || client.active === false || client.spawned === false) {
      continue;
    }
    if (
      teamplayValue !== 0 && teamonly && save !== null &&
      client.edict!.v.team !== save.edict!.v.team
    ) continue;
    SV_ClientPrintf(client, "%s", text);
  }

  Sys_Printf("%s", text.substring(1));
}

function Host_Say_f() {
  Host_Say(false);
}

function Host_Say_Team_f() {
  Host_Say(true);
}

function Host_Tell_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Cmd_Argc() < 3) return;

  // Icaro: tell shares say's flood protection (QW has no tell)
  if (Host_ChatFlooded(Host_CommandClient())) return;

  let p = Cmd_Args()!; // Cmd_Argc() checked above

  // remove quotes if present
  let quoted = false;
  if (p.charAt(0) === '"') {
    p = p.substring(1);
    quoted = true;
  }

  const text = Host_ChatLine(Host_CommandClient().name + ": " + p, quoted);

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (client == null || client.active === false || client.spawned === false) {
      continue;
    }
    if (client.name.toLowerCase() !== Cmd_Argv(1).toLowerCase()) continue;
    SV_ClientPrintf(client, "%s", text);
    break;
  }
}

/**
 * QW's `rate` (QW/server/sv_user.c SV_Rate_f): the bytes a second the server
 * may send this player. NetQuake has no userinfo, so as with `name` and
 * `color` the client keeps it in _cl_rate, forwards it, and sends it again at
 * signon (cl_main.ts CL_SignonReply). Deviations: the clamp (server.ts), and
 * setting it prints nothing, as every signon would.
 */
function Host_Rate_f() {
  const client_side = cmd_state.cmd_source === src_command;
  if (Cmd_Argc() !== 2) {
    if (client_side) {
      Con_Printf('"rate" is "%i"\n', Host_ClRate().value);
    } else {
      const host_client = Host_CommandClient();
      SV_ClientPrintf(
        host_client,
        "Current rate is " + host_client.rate + "\n",
      );
    }
    return;
  }

  const rate = Math.min(
    SV_RATE_MAX,
    Math.max(SV_RATE_MIN, Q_atoi(Cmd_Argv(1))),
  );
  if (client_side) {
    Cvar_SetValue("_cl_rate", rate);
    if (Host_ClientConnected()) {
      Cmd_ForwardToServer();
    }
    return;
  }

  Host_CommandClient().rate = rate;
}

function Host_Color_f() {
  if (Cmd_Argc() === 1) {
    Con_Printf(
      '"color" is "' + ((Host_ClColor().value | 0) >> 4) + " " +
        ((Host_ClColor().value | 0) & 0x0f) + '"\n',
    );
    Con_Printf("color <0-13> [0-13]\n");
    return;
  }

  let top, bottom;

  if (Cmd_Argc() === 2) {
    top = bottom = parseInt(Cmd_Argv(1)) || 0;
  } else {
    top = parseInt(Cmd_Argv(1)) || 0;
    bottom = parseInt(Cmd_Argv(2)) || 0;
  }

  top &= 15;
  if (top > 13) top = 13;
  bottom &= 15;
  if (bottom > 13) bottom = 13;

  const playercolor = top * 16 + bottom;

  if (cmd_state.cmd_source === src_command) {
    Cvar_SetValue("_cl_color", playercolor);
    if (Host_ClientConnected()) {
      Cmd_ForwardToServer();
    }

    return;
  }

  // Icaro: a guest's color commands are rate limited like its name changes.
  // Repeats count too, as each is broadcast. They can't be skipped: an empty
  // slot keeps its last player's colors, which Host_Spawn_f sends, so even a
  // new client's color 0 may be news to others.
  const host_client = Host_CommandClient();
  if (Host_ColorFlooded(host_client)) return;

  host_client.colors = playercolor;
  host_client.edict!.v.team = bottom + 1;

  // send notification to all clients
  MSG_WriteByte(sv.reliable_datagram, svc_updatecolors);
  MSG_WriteByte(
    sv.reliable_datagram,
    svs.clients.indexOf(host_client),
  );
  MSG_WriteByte(sv.reliable_datagram, host_client.colors);
}

function Host_Kill_f() {
  if (cmd_state.cmd_source === src_command) {
    // always forward, even to a local server, so the server runs it with
    // host_client / sv_player set to the client that typed it
    Cmd_ForwardToServer();
    return;
  }

  if (host_state.sv_player!.v.health <= 0) {
    SV_ClientPrintf(
      Host_CommandClient(),
      "Can't suicide -- allready dead!\n",
    );
    return;
  }

  PR_GlobalStruct().time = sv.time;
  PR_GlobalStruct().self = EDICT_TO_PROG(host_state.sv_player!);
  PR_ExecuteProgram(PR_GlobalStruct().ClientKill);
}

function Host_God_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false) {
    return;
  }

  // johnfitz: "god 0" and "god 1" set it explicitly
  const host_client = Host_CommandClient();
  switch (Cmd_Argc()) {
    case 1:
      host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) ^
        FL_GODMODE;
      if (!((host_state.sv_player!.v.flags | 0) & FL_GODMODE)) {
        SV_ClientPrintf(host_client, "godmode OFF\n");
      } else {
        SV_ClientPrintf(host_client, "godmode ON\n");
      }
      break;
    case 2:
      if (Q_atof(Cmd_Argv(1)) !== 0) {
        host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) |
          FL_GODMODE;
        SV_ClientPrintf(host_client, "godmode ON\n");
      } else {
        host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) &
          ~FL_GODMODE;
        SV_ClientPrintf(host_client, "godmode OFF\n");
      }

      break;
    default:
      Con_Printf("god [value] : toggle god mode. values: 0 = off, 1 = on\n");
      break;
  }
}

function Host_Notarget_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false) {
    return;
  }

  // johnfitz: "notarget 0" and "notarget 1" set it explicitly
  const host_client = Host_CommandClient();
  switch (Cmd_Argc()) {
    case 1:
      host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) ^
        FL_NOTARGET;
      if (!((host_state.sv_player!.v.flags | 0) & FL_NOTARGET)) {
        SV_ClientPrintf(host_client, "notarget OFF\n");
      } else {
        SV_ClientPrintf(host_client, "notarget ON\n");
      }
      break;
    case 2:
      if (Q_atof(Cmd_Argv(1)) !== 0) {
        host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) |
          FL_NOTARGET;
        SV_ClientPrintf(host_client, "notarget ON\n");
      } else {
        host_state.sv_player!.v.flags = (host_state.sv_player!.v.flags | 0) &
          ~FL_NOTARGET;
        SV_ClientPrintf(host_client, "notarget OFF\n");
      }

      break;
    default:
      Con_Printf(
        "notarget [value] : toggle notarget mode. values: 0 = off, 1 = on\n",
      );
      break;
  }
}

function Host_Fly_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false) {
    return;
  }

  const player = host_state.sv_player!;
  const on = Host_CheatArgument(
    player.v.movetype !== MOVETYPE_FLY,
    "fly [value] : toggle fly mode. values: 0 = off, 1 = on\n",
  );
  if (on === null) return;
  player.v.movetype = on ? MOVETYPE_FLY : MOVETYPE_WALK;
  SV_ClientPrintf(
    Host_CommandClient(),
    on ? "flymode ON\n" : "flymode OFF\n",
  );
}

function Host_Noclip_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false) {
    return;
  }

  const player = host_state.sv_player!;
  const on = Host_CheatArgument(
    player.v.movetype !== MOVETYPE_NOCLIP,
    "noclip [value] : toggle noclip mode. values: 0 = off, 1 = on\n",
  );
  if (on === null) return;
  host_state.noclip_anglehack = on;
  player.v.movetype = on ? MOVETYPE_NOCLIP : MOVETYPE_WALK;
  SV_ClientPrintf(Host_CommandClient(), on ? "noclip ON\n" : "noclip OFF\n");
}

/**
 * What `fly` or `noclip` sets: `toggled` with no argument, else the argument
 * (0 off); null, after printing `usage`, with more.
 * @see QuakeSpasm Quake/host_cmd.c Host_Noclip_f
 */
function Host_CheatArgument(toggled: boolean, usage: string): boolean | null {
  switch (Cmd_Argc()) {
    case 1:
      return toggled;
    case 2:
      return Q_atof(Cmd_Argv(1)) !== 0;
    default:
      Con_Printf(usage);
      return null;
  }
}

/**
 * QuakeSpasm host_cmd.c Host_SetPos_f (from FTEQW, by Alex Shadowalker). C
 * only refuses in deathmatch; this takes noclip's check, so a guest can't
 * teleport either.
 */
function Host_SetPos_f() {
  if (cmd_state.cmd_source === src_command) {
    Cmd_ForwardToServer();
    return;
  }

  if (Host_CheatAllowed() === false) {
    return;
  }

  const v = host_state.sv_player!.v;
  const argc = Cmd_Argc();
  const host_client = Host_CommandClient();
  if (argc !== 7 && argc !== 4) {
    SV_ClientPrintf(host_client, "usage:\n");
    SV_ClientPrintf(host_client, "   setpos <x> <y> <z>\n");
    SV_ClientPrintf(
      host_client,
      "   setpos <x> <y> <z> <pitch> <yaw> <roll>\n",
    );
    SV_ClientPrintf(host_client, "current values:\n");
    // one string: SV_ClientPrintf formats only %s
    SV_ClientPrintf(
      host_client,
      `   ${v.origin[0] | 0} ${v.origin[1] | 0} ${v.origin[2] | 0} ` +
        `${v.v_angle[0] | 0} ${v.v_angle[1] | 0} ${v.v_angle[2] | 0}\n`,
    );
    return;
  }

  if (v.movetype !== MOVETYPE_NOCLIP) {
    host_state.noclip_anglehack = true;
    v.movetype = MOVETYPE_NOCLIP;
    SV_ClientPrintf(host_client, "noclip ON\n");
  }

  // make sure they're not going to whizz away from it
  for (let i = 0; i < 3; i++) {
    v.velocity[i] = 0;
    v.origin[i] = Q_atof(Cmd_Argv(1 + i));
  }

  if (argc === 7) {
    for (let i = 0; i < 3; i++) {
      v.angles[i] = Q_atof(Cmd_Argv(4 + i));
    }
    v.fixangle = 1;
  }

  SV_LinkEdict(host_state.sv_player!, false);
}

function Host_Ping_f() {
  if (cmd_state.cmd_source === src_command) {
    // web-only: our own loss, which the server can't know without a protocol
    // change (QW sends it in clc_move). Nothing on loopback or in a demo.
    if (Host_ClientConnected() && !Host_DemoPlayback()) {
      const loss = NET_DiagLoss(client_host_state.host!.cls.netcon);
      if (loss >= 0) Con_Printf("packet loss from server: %i%%\n", loss);
      const choke = NET_DiagChoke(client_host_state.host!.cls.netcon);
      if (choke > 0) Con_Printf("choked by server: %i%%\n", choke);
    }
    Cmd_ForwardToServer();
    return;
  }

  SV_ClientPrintf(Host_CommandClient(), "Client ping times:\n");

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client == null || client.active === false) continue;

    let total = 0;
    for (let j = 0; j < NUM_PING_TIMES; j++) {
      total += client.ping_times[j];
    }

    total /= NUM_PING_TIMES;
    SV_ClientPrintf(
      Host_CommandClient(),
      sprintf("%4i %s\n", (total * 1000) | 0, client.name),
    );
  }
}

function Host_Kick_f() {
  if (cmd_state.cmd_source === src_command) {
    if (sv.active === false) {
      Cmd_ForwardToServer();
      return;
    }
  } else if (
    PR_GlobalStruct().deathmatch !== 0 &&
    Host_CommandClient().privileged === false
  ) {
    return;
  } else if (Host_ClientIsGuest(Host_CommandClient())) {
    // Icaro: a guest can't kick (see sv_guestcheats above)
    SV_ClientPrintf(Host_CommandClient(), "Only the host can kick.\n");
    return;
  }

  // C sets host_client to the client it kicks; save is the one that asked,
  // null from the console
  const save = host_state.host_client;

  let i;
  let byNumber = false;
  let target: client_t | null = null;

  if (Cmd_Argc() > 2 && Cmd_Argv(1) === "#") {
    i = (parseFloat(Cmd_Argv(2)) | 0) - 1;
    if (i < 0 || i >= svs.maxclients) return;
    if (svs.clients[i] == null || svs.clients[i].active === false) return;
    target = svs.clients[i];
    byNumber = true;
  } else {
    for (i = 0; i < svs.maxclients; i++) {
      target = svs.clients[i];
      if (target == null || target.active === false) continue;
      if (target.name.toLowerCase() === Cmd_Argv(1).toLowerCase()) break;
    }
  }

  if (i < svs.maxclients) {
    let who;
    if (cmd_state.cmd_source === src_command) {
      if (Host_Dedicated()) {
        who = "Console";
      } else {
        who = Host_ClName().string;
      }
    } else {
      who = save!.name; // a client sent it
    }

    // can't kick yourself! From the console save is null, as C's is past
    // svs.clients
    if (cmd_state.cmd_source === src_client && target === save) {
      return;
    }

    let message = null;
    if (Cmd_Argc() > 2) {
      // message = COM_Parse( Cmd_Args() ): skip the first token (the
      // player name, or the '#')
      const parser = new ComParser(Cmd_Args() ?? "");
      let args = parser.next() ? parser.text.substring(parser.pos) : "";
      if (byNumber) {
        args = args.substring(1); // skip the #
        while (args.charAt(0) === " ") { // skip white space
          args = args.substring(1);
        }
        args = args.substring(Cmd_Argv(2).length); // skip the number
      }

      while (args.charAt(0) === " ") {
        args = args.substring(1);
      }
      message = args;
    }

    if (message != null) {
      SV_ClientPrintf(
        target!,
        "%s",
        "Kicked by " + who + ": " + message + "\n",
      );
    } else {
      SV_ClientPrintf(target!, "%s", "Kicked by " + who + "\n");
    }

    SV_DropClient(target!, false);
  }
}

const SAVEGAME_VERSION = 5;
/** The localStorage key prefix of a save slot (a server Worker's too) */
export const SAVE_STORAGE_PREFIX = "quake_save_";
/** Ironwail host.c Host_CheckAutosave's save folder */
const AUTOSAVE_DIR = "autosave/";

// Web-only (the C writes files): saves live in localStorage, which Safari may
// evict for sites that aren't installed. Ask for persistent storage once, after
// the first user-initiated save, never at boot (some browsers prompt).
function Host_RequestPersistentStorage() {
  Storage_RequestPersistence((granted) =>
    Con_DPrintf(
      "Persistent storage %s.\n",
      granted === true ? "granted" : "denied",
    )
  );
}

/**
 * Writes a SAVEGAME_COMMENT_LENGTH character comment describing the current game
 */
function Host_SavegameComment() {
  // Build comment: levelname padded to 22 chars, then kills:xxx/xxx.
  // QuakeSpasm/Ironwail: fall back to the map name when the level has no
  // message (cl.mapname there; saving needs a local server, so sv.name is
  // the same map), and turn CRs and LFs into spaces: a level name with a
  // newline (autumn_sp) would otherwise break the line-based save file.
  // With no client, cl's zeroed fields. localClient(): the client may run
  // on another thread than this server (docs/design/server-worker.md).
  const local = localClient();
  let text = local.levelName !== "" ? local.levelName : sv.name;
  text = text.substring(0, 22).replace(/[\r\n]/g, " ");
  while (text.length < 22) text += " ";

  const monsters = local.killedMonsters;
  const totalmonsters = local.totalMonsters;
  const kills = "kills:" + String(monsters).padStart(3, " ") +
    "/" + String(totalmonsters).padStart(3, " ");
  text += kills;

  // Pad to SAVEGAME_COMMENT_LENGTH
  while (text.length < SAVEGAME_COMMENT_LENGTH) text += " ";
  text = text.substring(0, SAVEGAME_COMMENT_LENGTH);

  // convert spaces to _ (original C format)
  return text.replace(/ /g, "_");
}

function Host_Savegame_f() {
  if (cmd_state.cmd_source !== src_command) return;
  if (localServerForward()) return; // web-only: a server in a Worker

  const refusal = Host_SaveRefusal();
  if (refusal !== null) {
    Con_Printf(refusal);
    return;
  }

  if (Cmd_Argc() < 2) {
    Con_Printf("save <savename> : save a game\n");
    return;
  }

  if (Cmd_Argv(1).indexOf("..") !== -1) {
    Con_Printf("Relative pathnames are not allowed.\n");
    return;
  }

  const dead = Host_SaveDeadRefusal();
  if (dead !== null) {
    Con_Printf(dead);
    return;
  }

  // Ironwail: a second argument of 0 (the autosave's) keeps the messages out
  // of the notify lines. Deviation: the console has no [skipnotify], so they
  // are developer messages instead.
  const name = Cmd_Argv(1);
  const notify = Cmd_Argc() < 3 || Q_atof(Cmd_Argv(2)) !== 0;
  const print = notify ? Con_Printf : Con_DPrintf;
  const autosave = name.startsWith(AUTOSAVE_DIR);

  print("Saving game to %s...\n", name);

  if (Host_StoreSave(name) === false) {
    Con_Printf("ERROR: couldn't save (localStorage full?).\n");
    return;
  }

  if (autosave) Host_PruneAutosaves(name);
  sv.lastsave = name;
  print("done.\n");
  // an automatic save is not the user's: some browsers prompt
  if (notify) Host_RequestPersistentStorage();
}

/**
 * Host_WriteSave, making room if storage is full: an autosave/ save (but
 * name's own) gives way to any other save
 */
function Host_StoreSave(name: string): boolean {
  if (Host_WriteSave(name)) return true;
  Host_PruneAutosaves(name);
  return Host_WriteSave(name);
}

// Deviation: browser storage holds a few MB and a save is 100-400 KB, so only
// one autosave/ save is kept, where Ironwail keeps one per map
/** Removes every autosave/ save but keep's (not the "autosave" slot) */
function Host_PruneAutosaves(keep: string): void {
  const prefix = SAVE_STORAGE_PREFIX + AUTOSAVE_DIR;
  for (const key of Storage_ListSettingKeys()) {
    if (key.startsWith(prefix) && key !== SAVE_STORAGE_PREFIX + keep) {
      Storage_RemoveSetting(key);
    }
  }
}

// The refusals Host_Savegame_f makes before it looks at its arguments: the
// message to print, or null if the game can be saved. Host_AutoSave shares them.
function Host_SaveRefusal() {
  if (sv.active === false) return "Not playing a local game.\n";

  // Ironwail: a save made with the monsters removed would carry that into
  // the loaded game
  if (sv.nomonsters) return 'Can\'t save when using "nomonsters".\n';

  if (localClient().intermission !== 0) {
    return "Can't save in intermission.\n";
  }

  if (svs.maxclients !== 1) return "Can't save multiplayer games.\n";

  return null;
}

function Host_SaveDeadRefusal() {
  for (let i = 0; i < svs.maxclients; i++) {
    if (
      svs.clients[i] != null && svs.clients[i].active &&
      svs.clients[i].edict!.v.health <= 0
    ) {
      return "Can't savegame with a dead player\n";
    }
  }

  return null;
}

// Serializes the game into the slot name. Returns true if it was stored.
function Host_WriteSave(name: string): boolean {
  const lines: string[] = [];

  lines.push(String(SAVEGAME_VERSION));
  lines.push(Host_SavegameComment());

  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    lines.push(String(svs.clients[0].spawn_parms[i]));
  }

  lines.push(String(server_context.current_skill));
  lines.push(sv.name);
  lines.push(String(sv.time));

  // write the light styles
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    if (sv.lightstyles[i] != null) {
      lines.push(sv.lightstyles[i]!); // checked above
    } else {
      lines.push("m");
    }
  }

  // write globals
  ED_WriteGlobals(lines);

  // write all edicts
  for (let i = 0; i < sv.num_edicts; i++) {
    ED_Write(lines, EDICT_NUM(i));
  }

  SV_SaveParticlePrecaches(lines);

  // Store in persistent settings
  const saveData = lines.join("\n") + "\n";

  return Storage_SetSetting(SAVE_STORAGE_PREFIX + name, saveData);
}

// Host_AutoSave
//
// Web-only deviation (mobile roadmap Tier 2 item 14, rules in autosave.ts): iOS
// discards background tabs, so in_web.ts calls this when the page is hidden
// (visibilitychange, pagehide). A local single-player game in progress is saved
// into the reserved slot "autosave", which the s0-s19 menu slots never touch.
// It uses the refusals of Host_Savegame_f but prints nothing, and it is
// synchronous (localStorage), so it finishes inside the event. Returns true if
// a save was written. A server in a Worker saves after the event (false
// here), and its answer writes the record.
// the map of the autosave this page wrote, "" for none
let autosave_last_name = "";
// the server's record of the moment it saved, for the server half
let autosave_saved_name = "";
let autosave_saved_time = -1;

export function Host_AutoSave() {
  if (web_autosave.value === 0) return false;

  // a local game in progress: one client, past signon and spawned, not a demo
  const clhost = client_host_state.host;
  if (clhost === null) return false;
  const cls = clhost.cls;
  if (
    cls.state !== ca_connected || cls.signon !== SIGNONS || cls.demoplayback
  ) return false;

  // Web-only: a server in a Worker saves, and says so once it has. A page
  // that is going away may not hear back (docs/design/server-worker.md).
  const link = localServerLink();
  if (link !== null) {
    link.autosave((map) => {
      if (map !== null) Host_AutoSaveWritten(map);
    });
    return false;
  }

  if (Host_AutoSaveServer() !== "written") return false;
  Host_AutoSaveWritten(sv.name);
  return true;
}

/**
 * Host_AutoSave's server half, also run by a server in a Worker: "written"
 * when it saved the game into the autosave slot, "same" when the slot
 * already holds this moment (visibilitychange and pagehide both fire), null
 * when the game can't be saved.
 */
export function Host_AutoSaveServer(): "written" | "same" | null {
  if (sv.active !== true || svs.clients.length === 0) {
    return null;
  }
  if (svs.clients[0].active !== true || svs.clients[0].spawned !== true) {
    return null;
  }

  if (Host_SaveRefusal() !== null) return null;
  if (Host_SaveDeadRefusal() !== null) return null;

  // visibilitychange and pagehide both fire: don't write the same moment twice
  if (sv.name === autosave_saved_name && sv.time === autosave_saved_time) {
    return "same";
  }

  if (Host_StoreSave(AUTOSAVE_SLOT) !== true) return null;
  Host_RequestPersistentStorage();
  // if that took the room of the save death would load, load this newer one
  if (
    sv.lastsave.startsWith(AUTOSAVE_DIR) &&
    Storage_GetSetting(SAVE_STORAGE_PREFIX + sv.lastsave) === null
  ) sv.lastsave = AUTOSAVE_SLOT;

  autosave_saved_name = sv.name;
  autosave_saved_time = sv.time;
  return "written";
}

/** The autosave slot now holds a game on map: the page's record of it */
function Host_AutoSaveWritten(map: string): void {
  autosave_last_name = map;
  const autosave = Host_Autosave();
  if (autosave !== null) autosave.Autosave_WriteMeta(Date.now(), map);
}

/**
 * The page is visible again, so the game in memory is the live one: nothing to
 * recover if it is discarded later than this (autosave.ts rules).
 */
export function Host_AutosaveVisible() {
  // Only the autosave this page wrote: one left by an earlier page waits
  // for the Continue offer, even if the player switches tabs first
  const autosave = Host_Autosave();
  if (autosave_last_name !== "" && autosave !== null) {
    autosave.Autosave_Consume();
  }
  autosave_last_name = "";
  autosave_saved_name = "";
  autosave_saved_time = -1;
}

// Host_MaybeOfferContinue
//
// Web-only. Called once per frame by Host_Frame until it returns true. On the
// first page load after an autosave it asks, with the engine's YES/NO prompt
// (SCR_ModalMessage, which takes touch taps), whether to continue. Yes loads
// the autosave; either answer consumes it. Rules: autosave.ts.
let offer_frames = 0;

export function Host_MaybeOfferContinue() {
  offer_frames++;

  if (web_autosave.value === 0) return true; // autosave is off: offer nothing
  const autosave = Host_Autosave();
  if (autosave === null) {
    return true;
  }

  const saveExists =
    Storage_GetSetting(SAVE_STORAGE_PREFIX + autosave.AUTOSAVE_SLOT) !== null;

  const decision = autosave.Autosave_OfferDecision({
    search: typeof location !== "undefined" && location !== null ?
      location.search :
      "",
    now: Date.now(),
    metaText: autosave.Autosave_ReadMeta(),
    saveExists: saveExists,
    connected: sv.active === true ||
      (Host_ClientConnected() && Host_DemoPlayback() === false), // a title demo is not a game
    dedicated: Host_Dedicated(),
    modalActive: keyModalActive(),
    ready: offer_frames > 3, // the config and the title demo have started
  });

  if (decision === "wait") return false;
  if (decision === "skip") return true;

  const client = game_client_state.client;
  if (client === null) return true;
  client.modalMessage("Continue your last game?\n", function (yes) {
    autosave.Autosave_Consume();
    if (yes !== true) return;

    keyState.keyDest = key_game;
    SCR_BeginLoadingPlaque();
    Cbuf_AddText("load " + autosave.AUTOSAVE_SLOT + "\n");
  });
  return true;
}

/** Ironwail host_cmd.c Host_InvalidateSave */
function Host_InvalidateSave(name: string): void {
  if (sv.lastsave === name) sv.lastsave = "";
}

function Host_Loadgame_f() {
  if (cmd_state.cmd_source !== src_command) return;

  if (Cmd_Argc() !== 2) {
    Con_Printf("load <savename> : load a game\n");
    return;
  }

  // Ironwail host_cmd.c Host_Loadgame_f: the loaded game should keep its
  // monsters.
  if (nomonsters.value !== 0) {
    Con_Warning('"%s" disabled automatically.\n', nomonsters.name);
    Cvar_SetValue(nomonsters.name, 0);
  }

  const clhost = client_host_state.host;
  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  const name = Cmd_Argv(1);

  // web-only: a server in a Worker loads it, and says so
  const link = localServerLink();
  if (link === null) Con_Printf("Loading game from %s...\n", name);

  const saveData = Storage_GetSetting(SAVE_STORAGE_PREFIX + name);

  if (saveData == null) {
    Con_Printf("ERROR: couldn't open.\n");
    Host_InvalidateSave(name);
    return;
  }

  // Parse the save file line by line
  const allLines = saveData.split("\n");
  let lineIdx = 0;

  function nextLine() {
    if (lineIdx < allLines.length) return allLines[lineIdx++];
    return "";
  }

  const version = parseInt(nextLine());
  if (version !== SAVEGAME_VERSION) {
    Con_Printf("Savegame is version %i, not %i\n", version, SAVEGAME_VERSION);
    Host_InvalidateSave(name);
    return;
  }

  nextLine(); // skip comment

  const spawn_parms = new Float32Array(NUM_SPAWN_PARMS);
  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    spawn_parms[i] = parseFloat(nextLine()) || 0;
  }

  // this silliness is so we can load 1.06 save files, which have float skill values
  const tfloat = parseFloat(nextLine()) || 0;
  const loadSkill = (tfloat + 0.1) | 0;
  Cvar_SetValue("skill", loadSkill);

  const mapname = nextLine();
  const time = parseFloat(nextLine()) || 0;

  // If the map file isn't loaded yet, fetch it on demand
  const mapfilename = "maps/" + mapname + ".bsp";
  if (COM_FindFile(mapfilename) === null) {
    // Not in C (no fetch there): a save can be imported, so its map name is
    // untrusted and checked as a server's would be before it reaches a URL
    if (!URLCfg_MapPathIsSafe(mapfilename)) {
      Con_Printf("Savegame has a bad map name: %s\n", mapname);
      Host_InvalidateSave(name);
      return;
    }
    Con_Printf("Fetching %s...\n", mapfilename);
    COM_EnsureFile(mapfilename).then((success) => {
      if (success) {
        // Re-issue the load command (will re-parse save data from localStorage)
        Cbuf_AddText("load " + name + "\n");
      } else {
        Con_Printf("Couldn't find map: %s\n", mapname);
      }
    });
    return;
  }

  if (clhost !== null) clhost.CL_Disconnect();

  if (link !== null) {
    Host_SpawnInWorker(link, mapfilename, {
      key: SAVE_STORAGE_PREFIX + name,
      value: saveData,
    });
    return;
  }

  SV_SpawnServer(mapname);

  if (sv.active === false) {
    Con_Printf("Couldn't load map\n");
    return;
  }

  sv.paused = true; // pause until all clients connect
  sv.loadgame = true;

  // load the light styles
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    sv.lightstyles[i] = nextLine();
  }

  // load the edicts out of the savegame file. The rest of the file is
  // parsed as one token stream, as in C, so a } inside a quoted value
  // doesn't end its block.
  const parser = new ComParser(allLines.slice(lineIdx).join("\n"));
  let entnum = -1; // -1 is the globals

  while (parser.next()) {
    if (parser.token.length === 0) break; // end of file
    if (parser.token !== "{") {
      server_context.Host_Error("First token isn't a brace"); // id: Sys_Error; Ironwail's Host_Error
    }

    if (entnum === -1) {
      // parse the global vars
      ED_ParseGlobalsFromParser(parser);
    } else {
      // parse an edict
      const ent = EDICT_NUM(entnum);
      ent.free = false;
      ED_ParseEdictFromParser(parser, ent);

      // link it into the bsp tree
      if (ent.free === false) {
        SV_LinkEdict(ent, false);
      }
    }

    entnum++;
  }

  SV_LoadParticlePrecaches(allLines);

  sv.num_edicts = entnum;
  sv.time = time;
  sv.autosave.time = time;
  sv.lastsave = name;

  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    svs.clients[0].spawn_parms[i] = spawn_parms[i];
  }

  if (Host_Dedicated() === false) {
    clhost!.CL_EstablishConnection("local");
    Host_Reconnect_f();
  }
}

function Host_Startdemos_f() {
  if (Host_Dedicated()) {
    if (!sv.active) {
      Cbuf_AddText("map start\n");
    }
    return;
  }

  let c = Cmd_Argc() - 1;
  if (c > MAX_DEMOS) {
    Con_Printf("Max %i demos in demoloop\n", MAX_DEMOS);
    c = MAX_DEMOS;
  }

  Con_Printf("%i demo(s) in loop\n", c);

  const clhost = client_host_state.host;
  const cls = clhost!.cls;

  for (let i = 1; i < c + 1; i++) {
    cls.demos[i - 1] = Cmd_Argv(i);
  }

  if (!sv.active && cls.demonum !== -1 && !cls.demoplayback) {
    cls.demonum = 0;
    clhost!.CL_NextDemo();
  } else {
    cls.demonum = -1;
  }
}

function Host_Demos_f() {
  if (Host_Dedicated()) {
    return;
  }
  const clhost = client_host_state.host;
  if (clhost!.cls.demonum === -1) {
    clhost!.cls.demonum = 1;
  }
  clhost!.CL_Disconnect();
  clhost!.CL_NextDemo();
}

function Host_Stopdemo_f() {
  if (Host_Dedicated()) {
    return;
  }
  const clhost = client_host_state.host;
  if (!clhost!.cls.demoplayback) {
    return;
  }
  clhost!.CL_StopPlayback();
  clhost!.CL_Disconnect();
}

/**
 * C also prints the build time ("Exe: " __TIME__ " " __DATE__). The port has
 * no build step that could stamp one, so that line is left out.
 */
export function Host_Version_f() {
  Con_Printf("Version " + VERSION.toFixed(2) + "\n");
}

/**
 * The view* commands step a "viewthing" entity through a model's frames, for
 * modders inspecting a model. They read both the local server's edicts and the
 * client's model_precache, so like C they only work in a local game.
 */
export function FindViewthing() {
  for (let i = 0; i < sv.num_edicts; i++) {
    const e = EDICT_NUM(i);
    if (PR_GetString(e.v.classname) === "viewthing") {
      return e;
    }
  }

  Con_Printf("No viewthing on map\n");
  return null;
}

export function Host_Viewmodel_f() {
  const e = FindViewthing();
  if (e === null) {
    return;
  }

  const m = Mod_ForName(Cmd_Argv(1), false);
  if (m === null) {
    Con_Printf("Can't load %s\n", Cmd_Argv(1));
    return;
  }

  e.v.frame = 0;
  const clhost = client_host_state.host;
  if (clhost !== null) clhost.cl.model_precache[Math.trunc(e.v.modelindex)] = m;
}

export function Host_Viewframe_f() {
  const e = FindViewthing();
  if (e === null) {
    return;
  }
  const m = Host_ViewthingModel(e)!; // as C reads the empty slot

  let f = parseInt(Cmd_Argv(1), 10) || 0; // atoi
  if (f >= m.numframes) {
    f = m.numframes - 1;
  }

  e.v.frame = f;
}

// cl.model_precache[e.v.modelindex]; null with no client, which the
// commands below dereference as C dereferences the empty slot
function Host_ViewthingModel(e: edict_t): model_t | null {
  const clhost = client_host_state.host;
  return clhost !== null ?
    clhost.cl.model_precache[Math.trunc(e.v.modelindex)] :
    null;
}

function PrintFrameName(m: model_t, frame: number): void {
  // C casts any model's extra data to aliashdr_t and reads garbage for a
  // brush or sprite model; the port's Mod_Extradata would Sys_Error on a
  // brush model instead, so only alias models print a name.
  if (m.type !== mod_alias) {
    return;
  }

  // C's "if (!hdr) return;" is left out: Mod_Extradata returns the data or
  // calls Sys_Error.
  const hdr = Mod_Extradata(m);
  const pframedesc = hdr.frames[frame];
  // always true: m.type is mod_alias, so hdr is an aliashdr_t (this narrows
  // the type; a missing frame still throws here, as it did before)
  if (!("name" in pframedesc)) return;

  Con_Printf("frame %i: %s\n", frame, pframedesc.name);
}

export function Host_Viewnext_f() {
  const e = FindViewthing();
  if (e === null) {
    return;
  }
  const m = Host_ViewthingModel(e)!; // as C reads the empty slot

  e.v.frame = e.v.frame + 1;
  if (e.v.frame >= m.numframes) {
    e.v.frame = m.numframes - 1;
  }

  PrintFrameName(m, e.v.frame);
}

export function Host_Viewprev_f() {
  const e = FindViewthing();
  if (e === null) {
    return;
  }

  const m = Host_ViewthingModel(e)!; // as C reads the empty slot

  e.v.frame = e.v.frame - 1;
  if (e.v.frame < 0) {
    e.v.frame = 0;
  }

  PrintFrameName(m, e.v.frame);
}

/**
 * Deliberate addition; not in id's Quake or Ironwail. The 2021 re-release's
 * published QuakeC has `stuffcmd (self, "vibrate tactile/....bnvib")` at ten
 * sites in weapons.qc, all commented out, and no shipped progs.dat contains
 * "vibrate". The KEX executable has the command and the paks ship the .bnvib
 * files under tactile/. Registered so a mod that re-enables those lines gets
 * silence instead of "Unknown command"; it ignores its arguments.
 */
function Host_Vibrate_f() {
}

function Host_PreSpawn_f() {
  if (cmd_state.cmd_source === src_command) {
    Con_Printf("prespawn is not valid from the console\n");
    return;
  }

  const host_client = Host_CommandClient();
  if (host_client.spawned) {
    Con_Printf("prespawn not valid -- allready spawned\n");
    return;
  }

  // johnfitz/Ironwail: SV_SendClientMessages sends the signon buffers,
  // one per message, then svc_signonnum 2
  host_client.sendsignon = PRESPAWN_SIGNONBUFS;
  host_client.signonidx = 0;
  host_client.particleidx = 1;
}

function Host_Spawn_f() {
  if (cmd_state.cmd_source === src_command) {
    Con_Printf("spawn is not valid from the console\n");
    return;
  }

  const host_client = Host_CommandClient();
  if (host_client.spawned) {
    Con_Printf("Spawn not valid -- allready spawned\n");
    return;
  }

  // run the entrance script
  host_client.knowntoqc = true; // QSS Host_Spawn_f
  if (sv.loadgame) {
    // loaded games are fully inited allready
    // if this is the last client to be connected, unpause
    sv.paused = false;
  } else {
    // set up the edict
    const ent = host_client.edict!;

    // clear entity fields (C does: memset(&ent->v, 0, progs->entityfields * 4))
    ent.clearFields();

    // set key fields after clearing
    const colormap = NUM_FOR_EDICT(ent);
    const team = (host_client.colors & 15) + 1;
    ent.v.colormap = colormap;
    ent.v.team = team;
    ent.v.netname = ED_NewString(host_client.name);

    // copy spawn parms out of the client_t
    if (qcvm.pr_global_struct) {
      for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
        qcvm.pr_global_struct[PR_ParmKey(i)] = host_client.spawn_parms[i];
      }

      // call the spawn function
      qcvm.pr_global_struct.time = sv.time;
      qcvm.pr_global_struct.self = EDICT_TO_PROG(host_state.sv_player!);
      PR_ExecuteProgram(qcvm.pr_global_struct.ClientConnect);

      if (
        (Sys_FloatTime() -
          host_client.netconnection!.connecttime) <=
          sv.time
      ) {
        Sys_Printf("%s entered the game\n", host_client.name);
      }

      PR_ExecuteProgram(qcvm.pr_global_struct.PutClientInServer);
    }
  }

  // send all current names, colors, and frag counts
  SZ_Clear(host_client.message);

  // send time of update
  MSG_WriteByte(host_client.message, svc_time);
  MSG_WriteFloat(host_client.message, sv.time);

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    MSG_WriteByte(host_client.message, svc_updatename);
    MSG_WriteByte(host_client.message, i);
    MSG_WriteString(host_client.message, client.name);
    MSG_WriteByte(host_client.message, svc_updatefrags);
    MSG_WriteByte(host_client.message, i);
    MSG_WriteShort(host_client.message, client.old_frags);
    MSG_WriteByte(host_client.message, svc_updatecolors);
    MSG_WriteByte(host_client.message, i);
    MSG_WriteByte(host_client.message, client.colors);
  }

  // send all current light styles
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    MSG_WriteByte(host_client.message, svc_lightstyle);
    MSG_WriteByte(host_client.message, i);
    MSG_WriteString(host_client.message, sv.lightstyles[i] || "");
  }

  // send some stats
  MSG_WriteByte(host_client.message, svc_updatestat);
  MSG_WriteByte(host_client.message, STAT_TOTALSECRETS);
  MSG_WriteLong(
    host_client.message,
    qcvm.pr_global_struct ? qcvm.pr_global_struct.total_secrets : 0,
  );

  MSG_WriteByte(host_client.message, svc_updatestat);
  MSG_WriteByte(host_client.message, STAT_TOTALMONSTERS);
  MSG_WriteLong(
    host_client.message,
    qcvm.pr_global_struct ? qcvm.pr_global_struct.total_monsters : 0,
  );

  MSG_WriteByte(host_client.message, svc_updatestat);
  MSG_WriteByte(host_client.message, STAT_SECRETS);
  MSG_WriteLong(
    host_client.message,
    qcvm.pr_global_struct ? qcvm.pr_global_struct.found_secrets : 0,
  );

  MSG_WriteByte(host_client.message, svc_updatestat);
  MSG_WriteByte(host_client.message, STAT_MONSTERS);
  MSG_WriteLong(
    host_client.message,
    qcvm.pr_global_struct ? qcvm.pr_global_struct.killed_monsters : 0,
  );

  // send a fixangle
  // Never send a roll angle, because savegames can catch the server
  // in a state where it is expecting the client to correct the angle
  // and it won't happen if the game was just loaded, so you wind up
  // with a permanent head tilt
  // Ironwail: a loaded game sends the view angles. The model's angles have
  // the pitch negated and divided by 3 (SV_ClientThink), so id's C left the
  // view pitched the wrong way after a load.
  const ent = EDICT_NUM(1 + svs.clients.indexOf(host_client));
  MSG_WriteByte(host_client.message, svc_setangle);
  for (let i = 0; i < 2; i++) {
    MSG_WriteAngle(
      host_client.message,
      sv.loadgame ? ent.v.v_angle[i] : ent.v.angles[i],
    );
  }
  MSG_WriteAngle(host_client.message, 0);

  SV_WriteClientdataToMessage(
    host_state.sv_player!,
    host_client.message,
  );

  MSG_WriteByte(host_client.message, svc_signonnum);
  MSG_WriteByte(host_client.message, 3);
  host_client.sendsignon = PRESPAWN_FLUSH;
}

function Host_Begin_f() {
  if (cmd_state.cmd_source === src_command) {
    Con_Printf("begin is not valid from the console\n");
    return;
  }

  Host_CommandClient().spawned = true;
}

INPUT_RegisterPort({
  hostAutoSave: Host_AutoSave,
  hostAutosaveVisible: Host_AutosaveVisible,
});

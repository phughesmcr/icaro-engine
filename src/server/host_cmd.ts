/// <reference lib="dom" />
// Origin: WinQuake/host_cmd.c; WinQuake/common.c; QuakeSpasm Quake/common.c; QW/server/sv_ccmds.c; QW/server/sv_main.c; QW/server/sv_user.c; QuakeSpasm Quake/host_cmd.c; Ironwail Quake/host_cmd.c

import {
  svLoadParticlePrecaches,
  svSaveParticlePrecaches,
} from "./builtins/particles.ts";
import { CLIENT_OK, SERVER_OK } from "../platform/trust.ts";
import {
  comGameDirIsValid,
  sysFloatTime,
  sysPrintf,
  urlCfgMapPathIsSafe,
} from "../platform/sys.ts";
import { key_game } from "../platform/key_codes.ts";
import {
  storageGetSetting,
  storageListSettingKeys,
  storageRemoveSetting,
  storageRequestPersistence,
  storageSetSetting,
} from "../platform/ports/storage_port.ts";
import { ComParser, qAtof, qAtoi } from "../util/tokenize.ts";
import { conDPrintf, conPrintf, conWarning } from "../console/print.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_io.ts";
import { szClear } from "../net/sizebuf.ts";
import { comStripExtension } from "../fs/path.ts";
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
} from "../net/protocol/protocol_defs.ts";
import {
  MAX_LIGHTSTYLES,
  SAVEGAME_COMMENT_LENGTH,
  STAT_MONSTERS,
  STAT_SECRETS,
  STAT_TOTALMONSTERS,
  STAT_TOTALSECRETS,
  VERSION,
} from "../sim/engine_defs.ts";
import {
  type Edict,
  prEdictNum,
  prEdictToProg,
  prGetString,
  prNumForEdict,
} from "../vm/progs.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prParmKey } from "../vm/progdefs.ts";
import {
  edClearEdict,
  edNewString,
  edParseEdictFromParser,
  edParseGlobalsFromParser,
  edWrite,
  edWriteGlobals,
  nomonsters,
} from "../vm/edict.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSet,
  cvarSetValue,
  cvarVariableString,
  cvarVariableValue,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { netState } from "../net/globals.ts";
import {
  cbufAddText,
  cbufExecute,
  cmdAddCommand,
  cmdArgc,
  cmdArgs,
  cmdArgv,
  cmdExecuteString,
  cmdForwardToServer,
} from "../console/cmd.ts";
import {
  svDropClient,
  svSaveSpawnparms,
  svSpawnServer,
  svWriteClientdataToMessage,
} from "./sv_main.ts";
import {
  type Client,
  NUM_PING_TIMES,
  NUM_SPAWN_PARMS,
  PRESPAWN_FLUSH,
  PRESPAWN_SIGNONBUFS,
  sv,
  svs,
} from "../host/server_defs.ts";
import {
  FL_GODMODE,
  FL_NOTARGET,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
} from "../sim/edict_constants.ts";
import {
  ca_connected,
  ca_dedicated,
  clientHostState,
  type ClientState,
  MAX_DEMOS,
  SIGNONS,
} from "../host/client_port.ts";
import { keyModalActive } from "../console/keys/keys.ts";
import { MAXCMDLINE } from "../console/keys/tables.ts";
import { netIsLocalServerSocket } from "../net/net_main.ts";
import { hostname } from "../net/socket.ts";
import { netDiagChoke, netDiagLoss } from "../net/diagnostics.ts";
import { svLinkEdict } from "./world.ts";
import { svCsqcEnable } from "./csqc.ts";
import { svBroadcastPrintf, svClientPrintf } from "./messages.ts";
import {
  comBaseIsOwnData,
  comEnsureFile,
  comFindFile,
  comGameDirExists,
  comListGameDirs,
  comListMaps,
  comSearchPathLines,
} from "../fs/game_files.ts";
import { comGameDirArgs, comIsMissionPack } from "../console/args.ts";
import { comArgsState } from "../console/args_state.ts";
import { mod_alias, type Model } from "../sim/model/types.ts";
import { modExtradata, modForName, modPrint } from "../sim/model/load.ts";
import { hostState } from "../host/host_state.ts";
import { localClient } from "../host/local_player.ts";
import {
  localServerCommandText,
  localServerForward,
  type LocalServerLink,
  localServerLink,
} from "../host/local_server.ts";
import { prGlobalStruct, qcvm } from "../vm/progs_state.ts";
import {
  type CmdExecutionContext,
  srcClient,
  srcCommand,
} from "../console/cmd_state.ts";
import { sprintf } from "../console/sprintf.ts";
import { keyState } from "../console/keys/key_state.ts";
import { gameClientState } from "../host/game_client.ts";
import type { GameModule } from "../game-api/game_module.ts";
import {
  AUTOSAVE_SLOT,
  SAVE_STORAGE_PREFIX,
  SAVEGAME_VERSION,
  SAVEGAME_VERSION_KEX,
} from "../platform/save_names.ts";
import { sysError } from "../platform/sys.ts";
import { progsDeps } from "../vm/progs.ts";
import { serverSkill } from "../vm/progs_state.ts";

/** What the host commands call in host_frame.ts, which imports this module. */
export interface HostCmdDeps {
  /**
   * host.c: the quit command's shutdown
   * @see WinQuake/host.c Host_Shutdown
   */
  hostShutdown(): void;
  /**
   * host.c: ends the local server, telling its clients
   * @see WinQuake/host.c Host_ShutdownServer
   */
  hostShutdownServer(crash: boolean): void;
}

export const hostCmdDeps: HostCmdDeps = {
  hostShutdown: () => sysError("Host_Shutdown: not registered"),
  hostShutdownServer: () => sysError("Host_ShutdownServer: not registered"),
};

/** Fills hostCmdDeps; the wiring calls it (src/wire/server.ts). */
export function hostCmdInstall(deps: HostCmdDeps): void {
  Object.assign(hostCmdDeps, deps);
}

// The engine client is clientHostState.host (client_port.ts), null on a
// dedicated server. The screen (the loading plaque, modal prompts) is the
// game client's (gameClientState.client, null on a dedicated server).

// _cl_name and _cl_color with no client
const noClName = { string: "player" };
const noClColor = { value: 0 };
const noClRate = { value: SV_RATE_DEFAULT };

/** cls.state == ca_dedicated: no client, or one set dedicated (tools, tests) */
function hostDedicated() {
  const clhost = clientHostState.host;
  return clhost === null || clhost.cls.state === ca_dedicated;
}

/** cls.state == ca_connected */
function hostClientConnected() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.cls.state === ca_connected;
}

/** cls.demoplayback */
function hostDemoPlayback() {
  const clhost = clientHostState.host;
  return clhost !== null && clhost.cls.demoplayback === true;
}

/** cl_name, the client's _cl_name cvar */
function hostClName() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_name : noClName;
}

/** cl_color, the client's _cl_color cvar */
function hostClColor() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_color : noClColor;
}

/** cl_rate, the client's _cl_rate cvar */
function hostClRate() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.cl_rate : noClRate;
}

/** The page's autosave (autosave.ts), or null */
function hostPageAutosave() {
  const clhost = clientHostState.host;
  return clhost !== null ? clhost.autosave : null;
}

/** gl_screen.c SCR_BeginLoadingPlaque, through the game client if there is one */
function scrBeginLoadingPlaque() {
  const client = gameClientState.client;
  if (client !== null) client.beginLoadingPlaque();
}

/** gl_screen.c SCR_EndLoadingPlaque, through the game client if there is one */
function scrEndLoadingPlaque() {
  const client = gameClientState.client;
  if (client !== null) client.endLoadingPlaque();
}

/**
 * Web-only: on a page whose server runs in a Worker, the server half of map
 * and load runs there; once it has spawned, the client connects as it does
 * after svSpawnServer here. A server that didn't spawn takes the plaque
 * down, as a failed connect does (docs/design/server-worker.md, Failure).
 */
function hostSpawnInWorker(
  link: LocalServerLink,
  mapfile: string,
  save: { readonly key: string; readonly value: string } | null,
): void {
  link.spawn(localServerCommandText(), mapfile, save, (spawned) => {
    if (spawned === true) {
      cbufAddText("connect local\n");
    } else {
      scrEndLoadingPlaque();
    }
  });
}

// hostInitCommands

// Web-only cvar (no Quake equivalent): save the game when the page is hidden
// (hostAutoSave). 0 turns it off.
const web_autosave = new Cvar("web_autosave", "1", true);

// Deliberate deviation from host_cmd.c, which trusts every client: it gates
// god, notarget, fly, noclip, give and kick on deathmatch alone, and pause not
// at all, because NetQuake assumed a LAN of friends. Anyone with an Icaro
// room's link can join it, so a guest (hostClientIsGuest) can't kick or
// pause, and gets the cheats only when the server sets sv_guestcheats 1. The
// player at this machine (single-player, a room's host, the agent's headless
// host) keeps id's powers. Not saved: every server starts with guests barred.
const sv_guestcheats = new Cvar("sv_guestcheats", "0");

// Ironwail host_cmd.c (registered in sv_main.c there): whether restarting a
// level loads the last save. 0 never, 1 asks, 2 when the player is dead,
// 3 or more always.
export const sv_autoload = new Cvar("sv_autoload", "2", true);

/**
 * The client whose command is running. A command that came from a client
 * (`srcClient`) always has one: `svExecuteUserCommand` runs it.
 * @see WinQuake/host.c host_client
 */
function hostCtxClient(ctx: CmdExecutionContext): Client {
  const client = ctx.client;
  if (client === null) {
    throw new Error("Command from a client ran without that client");
  }
  return client;
}

/**
 * Whether client joined over a network driver and isn't privileged: anyone
 * but the player on this machine's loopback connection (loopback.ts).
 */
export function hostClientIsGuest(client: Client): boolean {
  return client.privileged === false &&
    netIsLocalServerSocket(client.netconnection) === false;
}

/**
 * The cheat commands' check: host_cmd.c's, then Icaro's guest rule. Exported
 * for the game's cheat commands (game.ts give).
 */
export function hostCheatAllowed(ctx: CmdExecutionContext): boolean {
  const hostClient = hostCtxClient(ctx);
  if (
    prGlobalStruct().deathmatch !== 0 &&
    hostClient.privileged === false
  ) {
    return false; // id's C refuses silently
  }

  if (
    sv_guestcheats.value === 0 && hostClientIsGuest(hostClient)
  ) {
    svClientPrintf(hostClient, "Cheats are for the host only.\n");
    return false;
  }

  return true;
}

// QuakeWorld's chat flood protection (QW/server/sv_ccmds.c): more than
// fpMessages lines in fpPersecond seconds silences the client for
// fpSecondsdead seconds. NetQuake has none. Icaro applies it to guests only.
// QW times it with realtime; netTime is the same clock, and netGetMessage
// refreshes it just before the client's command runs.
/** @see QW/server/sv_ccmds.c fp_messages */
let fpMessages = 4;
/** @see QW/server/sv_ccmds.c fp_persecond */
let fpPersecond = 4;
/** @see QW/server/sv_ccmds.c fp_secondsdead */
let fpSecondsdead = 10;
/** @see QW/server/sv_ccmds.c fp_msg */
let fpMsg = "";

/** sv.paused starts false and pause toggles it to a number (sv.paused ^ 1). */
function hostServerPaused(): boolean {
  return sv.paused !== false && sv.paused !== 0;
}

/**
 * QW/server/sv_ccmds.c SV_Floodprot_f.
 * @see QW/server/sv_ccmds.c SV_Floodprot_f
 */
function hostFloodprotF() {
  if (cmdArgc() === 1) {
    if (fpMessages !== 0) {
      conPrintf(
        "Current floodprot settings: \nAfter %d msgs per %d seconds, silence for %d seconds\n",
        fpMessages,
        fpPersecond,
        fpSecondsdead,
      );
      return;
    }
    conPrintf("No floodprots enabled.\n");
  }

  if (cmdArgc() !== 4) {
    conPrintf(
      "Usage: floodprot <# of messages> <per # of seconds> <seconds to silence>\n",
    );
    conPrintf(
      "Use floodprotmsg to set a custom message to say to the flooder.\n",
    );
    return;
  }

  const arg1 = parseInt(cmdArgv(1)) || 0; // atoi
  const arg2 = parseInt(cmdArgv(2)) || 0;
  const arg3 = parseInt(cmdArgv(3)) || 0;

  if (arg1 <= 0 || arg2 <= 0 || arg3 <= 0) {
    conPrintf("All values must be positive numbers\n");
    return;
  }

  if (arg1 > 10) {
    conPrintf("Can only track up to 10 messages.\n");
    return;
  }

  fpMessages = arg1;
  fpPersecond = arg2;
  fpSecondsdead = arg3;
}

/**
 * QW/server/sv_ccmds.c SV_Floodprotmsg_f.
 * @see QW/server/sv_ccmds.c SV_Floodprotmsg_f
 */
function hostFloodprotmsgF() {
  if (cmdArgc() === 1) {
    conPrintf("Current msg: %s\n", fpMsg);
    return;
  } else if (cmdArgc() !== 2) {
    conPrintf('Usage: floodprotmsg "<message>"\n');
    return;
  }
  fpMsg = cmdArgv(1);
}

/**
 * QW/server/sv_user.c SV_Say's flood check: true (and the client is told) when
 * client may not send this chat line. Records the line otherwise.
 * @see QW/server/sv_user.c SV_Say
 */
export function hostChatFlooded(client: Client): boolean {
  if (fpMessages === 0 || hostClientIsGuest(client) === false) {
    return false;
  }

  if (hostServerPaused() === false && netState.netTime < client.lockedtill) {
    // host.ts svClientPrintf formats only %s
    const left = (client.lockedtill - netState.netTime) | 0;
    svClientPrintf(
      client,
      "You can't talk for %s more seconds\n",
      String(left),
    );
    return true;
  }

  let tmp = client.whensaidhead - fpMessages + 1;
  if (tmp < 0) tmp = 10 + tmp;
  if (
    hostServerPaused() === false && client.whensaid[tmp] !== 0 &&
    netState.netTime - client.whensaid[tmp] < fpPersecond
  ) {
    client.lockedtill = netState.netTime + fpSecondsdead;
    if (fpMsg !== "") {
      svClientPrintf(client, "FloodProt: %s\n", fpMsg);
    } else {
      svClientPrintf(
        client,
        "FloodProt: You can't talk for %s seconds.\n",
        String(fpSecondsdead),
      );
    }
    return true;
  }

  client.whensaidhead++;
  if (client.whensaidhead > 9) client.whensaidhead = 0;
  client.whensaid[client.whensaidhead] = netState.netTime;
  return false;
}

/**
 * QW/server/sv_main.c SV_ExtractFromUserinfo's name spam check: true when
 * client may not change its name now. Deviation: QW kicks the client for a
 * seventh change within five seconds of the first; Icaro refuses the change.
 * Guests only, as with chat.
 * @see QW/server/sv_main.c SV_ExtractFromUserinfo
 */
export function hostNameFlooded(client: Client): boolean {
  if (hostServerPaused() || hostClientIsGuest(client) === false) return false;

  if (
    client.lastnametime === 0 || netState.netTime - client.lastnametime > 5
  ) {
    client.lastnamecount = 0;
    client.lastnametime = netState.netTime;
  } else if (client.lastnamecount++ > 4) {
    svClientPrintf(
      client,
      "You can't change your name that often.\n",
    );
    return true;
  }

  return false;
}

/**
 * hostNameFlooded's limit for color commands, which QW doesn't limit. Counted
 * apart from names: a client sends both at every signon.
 */
export function hostColorFlooded(client: Client): boolean {
  if (hostServerPaused() || hostClientIsGuest(client) === false) return false;

  if (
    client.lastcolortime === 0 || netState.netTime - client.lastcolortime > 5
  ) {
    client.lastcolorcount = 0;
    client.lastcolortime = netState.netTime;
  } else if (client.lastcolorcount++ > 4) {
    svClientPrintf(
      client,
      "You can't change your color that often.\n",
    );
    return true;
  }

  return false;
}

/**
 * Registers the host's commands, and the game's (GameModule.initCommands)
 * where host_cmd.c registered give.
 * @see WinQuake/host_cmd.c Host_InitCommands
 */
export function hostInitCommands(game: GameModule): void {
  if (cvarFindVar(web_autosave.name) === null) {
    cvarRegisterVariable(web_autosave);
  }
  if (cvarFindVar(sv_guestcheats.name) === null) {
    cvarRegisterVariable(sv_guestcheats);
    cvarRegisterVariable(sv_autoload);
  }
  // CLIENT_OK below: id's list of what a client may send (sv_user.c
  // svReadClientMessage; its ban is in svClientCommandAllowed)
  cmdAddCommand("floodprot", hostFloodprotF);
  cmdAddCommand("floodprotmsg", hostFloodprotmsgF);

  cmdAddCommand("status", hostStatusF, CLIENT_OK);
  cmdAddCommand("quit", hostQuitF);
  cmdAddCommand("map", hostMapF);
  cmdAddCommand("changelevel", hostChangelevelF);
  cmdAddCommand("restart", hostRestartF);
  // SERVER_OK: sv_main.c SV_SendReconnect, every level change
  cmdAddCommand("reconnect", hostReconnectF, SERVER_OK);
  cmdAddCommand("connect", hostConnectF);
  cmdAddCommand("name", hostNameF, CLIENT_OK);
  cmdAddCommand("pause", hostPauseF, CLIENT_OK);
  cmdAddCommand("say", hostSayF, CLIENT_OK);
  cmdAddCommand("say_team", hostSayTeamF, CLIENT_OK);
  cmdAddCommand("tell", hostTellF, CLIENT_OK);
  // SERVER_OK: quakec_rogue and quakec_ctf teamplay.qc: team colours
  cmdAddCommand("color", hostColorF, CLIENT_OK | SERVER_OK);
  cmdAddCommand("rate", hostRateF, CLIENT_OK);
  cmdAddCommand("kill", hostKillF, CLIENT_OK);
  // CLIENT_OK: Quakespasm-Spiked's, sent by a client whose program takes
  // CSQC entities (csqc.ts)
  cmdAddCommand("enablecsqc", hostEnableCsqcF, CLIENT_OK);
  cmdAddCommand("disablecsqc", hostDisableCsqcF, CLIENT_OK);
  cmdAddCommand("god", hostGodF, CLIENT_OK);
  cmdAddCommand("notarget", hostNotargetF, CLIENT_OK);
  cmdAddCommand("fly", hostFlyF, CLIENT_OK);
  cmdAddCommand("noclip", hostNoclipF, CLIENT_OK);
  // CLIENT_OK: forwarded to the server, so on QuakeSpasm's list (sv_user.c)
  cmdAddCommand("setpos", hostSetPosF, CLIENT_OK);
  // No flags: neither a client nor a remote server's stuffcmd may run these
  // (platform/trust.ts)
  cmdAddCommand("game", hostGameF);
  cmdAddCommand("gamedir", hostGameF); // Quakespasm-Spiked, FTEQW
  cmdAddCommand("games", hostModsF); // QuakeSpasm: an alias of "mods"
  cmdAddCommand("mods", hostModsF);
  cmdAddCommand("maps", hostMapsF);
  cmdAddCommand("mapname", hostMapnameF);
  cmdAddCommand("randmap", hostRandmapF);
  cmdAddCommand("path", comPathF);
  cmdAddCommand("version", hostVersionF);
  game.initCommands(); // the game's commands: Quake's give
  cmdAddCommand("ping", hostPingF, CLIENT_OK);
  cmdAddCommand("kick", hostKickF, CLIENT_OK);
  cmdAddCommand("save", hostSavegameF);
  cmdAddCommand("load", hostLoadgameF);
  cmdAddCommand("savegame", hostSavegameF);
  cmdAddCommand("loadgame", hostLoadgameF);
  cmdAddCommand("startdemos", hostStartdemosF);
  cmdAddCommand("demos", hostDemosF);
  cmdAddCommand("stopdemo", hostStopdemoF);

  cmdAddCommand("viewmodel", hostViewmodelF);
  cmdAddCommand("viewframe", hostViewframeF);
  cmdAddCommand("viewnext", hostViewnextF);
  cmdAddCommand("viewprev", hostViewprevF);

  cmdAddCommand("mcache", modPrint);
  cmdAddCommand("spawn", hostSpawnF, CLIENT_OK);
  cmdAddCommand("begin", hostBeginF, CLIENT_OK);
  cmdAddCommand("prespawn", hostPreSpawnF, CLIENT_OK);

  cmdAddCommand("vibrate", hostVibrateF); // 2021 re-release
}

/** @see WinQuake/host_cmd.c Host_Status_f */
function hostStatusF(ctx: CmdExecutionContext) {
  // the client that asked, null from the console
  let asker: Client | null = null;

  if (ctx.source === srcCommand) {
    if (!sv.active) {
      cmdForwardToServer();
      return;
    }
  } else {
    asker = hostCtxClient(ctx);
  }

  // Deliberate deviation from host_cmd.c, which shows every client everyone's
  // address: a guest (see sv_guestcheats above) sees only its own, which says
  // nothing about anyone else. The console has no asker.
  const hideOthers = asker !== null && hostClientIsGuest(asker);

  hostStatusPrint("host:    " + cvarVariableString("hostname") + "\n", asker);
  hostStatusPrint("version: " + VERSION.toFixed(2) + "\n", asker);
  // C prints the tcp/ip and ipx addresses here; this port has neither
  hostStatusPrint("map:     " + sv.name + "\n", asker);
  hostStatusPrint(
    "players: " + netState.netActiveConnections + " active (" +
      svs.maxclients +
      " max)\n\n",
    asker,
  );

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client.active) {
      continue;
    }

    let seconds = (netState.netTime - client.netconnection!.connecttime) | 0;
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
    hostStatusPrint(
      "#" + String(j + 1).padEnd(2, " ") +
        " " + client.name.substring(0, 16).padEnd(16, " ") +
        "  " + String(client.edict!.v.frags | 0).padStart(3, " ") +
        "  " + String(hours).padStart(2, " ") +
        ":" + String(minutes).padStart(2, "0") +
        ":" + String(seconds).padStart(2, "0") + "\n",
      asker,
    );
    // the line stays, so each player is still two lines
    const address = hideOthers && client !== asker ?
      "hidden" :
      client.netconnection!.address;
    hostStatusPrint("   " + address + "\n", asker);
  }
}

/** Prints s to the client that asked for status, or to the console if null. */
function hostStatusPrint(s: string, asker: Client | null): void {
  if (asker === null) conPrintf("%s", s);
  else svClientPrintf(asker, "%s", s);
}

/** @see WinQuake/host_cmd.c Host_Quit_f */
function hostQuitF() {
  hostCmdDeps.hostShutdown();
}

/**
 * Ironwail's cl.mapname (the world model's name without "maps/" and ".bsp"),
 * which this port's ClientState doesn't keep
 */
export function hostClientMapName(cl: ClientState): string {
  if (cl.worldmodel === null || cl.worldmodel === undefined) {
    return "";
  }

  let name = cl.worldmodel.name;
  if (name.startsWith("maps/")) {
    name = name.substring(5);
  }
  return comStripExtension(name);
}

// Ironwail host_cmd.c FileList_Print. Not ported: the map descriptions and the
// highlighting of the substring.
/** @see Ironwail Quake/host_cmd.c FileList_Print */
function hostPrintList(
  names: string[],
  types: [string, string],
  substr: string,
): void {
  const search = substr.toLowerCase();
  let count = 0;
  for (const name of names) {
    if (search !== "" && !name.toLowerCase().includes(search)) continue;
    conPrintf("   %s\n", name);
    count++;
  }

  const type = types[count !== 1 ? 1 : 0];
  if (search === "") {
    if (count > 0) conPrintf("%i %s\n", count, type);
    else conPrintf("no %s found\n", types[1]);
  } else if (count > 0) {
    conPrintf('%i %s containing "%s"\n', count, type, substr);
  } else {
    conPrintf('no %s found containing "%s"\n', types[1], substr);
  }
}

// The maps listed: as QuakeSpasm and Ironwail, without id1's own, which are
// not add-on levels
function hostExtraMaps(): string[] {
  return comListMaps().filter((map) => !map.base).map((map) => map.name);
}

/**
 * Ironwail host_cmd.c Host_Maps_f: maps [substring]. (QuakeSpasm's argument
 * is a game directory instead.)
 * @see QuakeSpasm Quake/host_cmd.c Host_Maps_f
 */
function hostMapsF(): void {
  hostPrintList(
    hostExtraMaps(),
    ["map", "maps"],
    cmdArgc() >= 2 ? cmdArgv(1) : "",
  );
}

/**
 * Ironwail host_cmd.c Host_Mods_f: mods [substring]
 * @see QuakeSpasm Quake/host_cmd.c Host_Mods_f
 */
function hostModsF(): void {
  hostPrintList(
    comListGameDirs(),
    ["mod", "mods"],
    cmdArgc() >= 2 ? cmdArgv(1) : "",
  );
}

/**
 * QuakeSpasm/Ironwail host_cmd.c Host_Mapname_f
 * @see QuakeSpasm Quake/host_cmd.c Host_Mapname_f
 */
function hostMapnameF(): void {
  if (sv.active) {
    conPrintf('"mapname" is "%s"\n', sv.name);
    return;
  }

  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.state === ca_connected) {
    conPrintf('"mapname" is "%s"\n', hostClientMapName(clhost.cl));
    return;
  }

  conPrintf("no map loaded\n");
}

/**
 * QuakeSpasm host_cmd.c Host_Randmap_f: one of the maps `maps` lists.
 * (Ironwail also picks id1's.)
 * @see QuakeSpasm Quake/host_cmd.c Host_Randmap_f
 */
function hostRandmapF(ctx: CmdExecutionContext): void {
  if (ctx.source !== srcCommand) return;

  const maps = hostExtraMaps();
  if (maps.length === 0) {
    conPrintf("no maps\n");
    return;
  }

  const name = maps[Math.floor(Math.random() * maps.length)];
  conPrintf("Starting map %s...\n", name);
  cbufAddText("map " + name + "\n");
}

/**
 * QuakeSpasm/Ironwail common.c COM_Path_f
 * @see WinQuake/common.c COM_Path_f
 */
function comPathF(): void {
  conPrintf("Current search path:\n");
  for (const line of comSearchPathLines()) conPrintf("%s\n", line);
}

/**
 * Web-only: restarts the game with the game directory dir, or with id1 alone
 * when null. The browser's reloads the page with ?game= (apps/web/src/engine_start.ts).
 */
type HostGameSwitch = (dirs: readonly string[]) => void;

let hostGameSwitch: HostGameSwitch | null = null;

export function hostSetGameSwitcher(fn: HostGameSwitch | null): void {
  hostGameSwitch = fn;
}

// comGameDirExists is asynchronous in the browser: the check in flight
let hostGameCheck: Promise<void> = Promise.resolve();

/** Resolves once the last `game` command has switched or refused (tests) */
export function hostGameSettled(): Promise<void> {
  return hostGameCheck;
}

/** The game directory loaded after id1, or "id1" */
export function hostGameName(): string {
  const dirs = comGameDirArgs(comArgsState.comArgv);
  return dirs.length > 0 ? dirs[dirs.length - 1] : "id1";
}

/**
 * COM_Game_f's shareware check: whether `game` needs the registered version
 * here. Deliberate deviation from QuakeSpasm: not over a base that isn't id's
 * data (Icaro's, or a game's own), where comCheckRegistered lets a game directory run (engine_init.ts), nor for content
 * with no registered version
 */
function hostGameNeedsRegistered(): boolean {
  const { content, registered } = comArgsState;
  if (content === null || content.registeredPic === null) return false;
  return (registered === null || registered.value === 0) &&
    comBaseIsOwnData() === false;
}

/** Why `game` can't switch here at all, for the Mods menu, or null */
export function hostGameSwitchRefusal(): string | null {
  if (hostGameNeedsRegistered()) return "Mods need the registered version.";
  if (hostGameSwitch === null) return "To switch, restart with -game <dir>.";
  return null;
}

/**
 * game [directory ...] [-pack ...], also `gamedir`: "-" arguments (mission
 * packs) are mounted first, then the directories in the order given.
 *
 * Deliberate deviation: C switches the file system in place. The browser
 * reloads the page with one ?game= per directory instead
 * (hostSetGameSwitcher). With no switcher (a dedicated server) it only says
 * what to do. Over a base that isn't id's data it switches without the
 * registered version (hostGameNeedsRegistered).
 * @see Quakespasm-Spiked Quake/common.c COM_Game_f
 * @see QuakeSpasm Quake/common.c COM_Game_f
 */
function hostGameF(ctx: CmdExecutionContext): void {
  // not C: a client's or a remote server's command never reloads the page
  if (ctx.source !== srcCommand) return;

  if (cmdArgc() < 2) {
    conPrintf('"game" is "%s"\n', hostGameName());
    return;
  }

  // disable shareware quake (comCheckRegistered would stop the new page),
  // except over a base that isn't id's data (hostGameNeedsRegistered)
  if (hostGameNeedsRegistered()) {
    conPrintf("You must have the registered version to use modified games\n");
    return;
  }

  const packs: string[] = [];
  const named: string[] = [];
  for (let i = 1; i < cmdArgc(); i++) {
    let p = cmdArgv(i);
    const pack = p.startsWith("-");
    if (pack) p = p.slice(1);
    if (p === "" || p === "." || /\.\.|[/\\:]/.test(p)) {
      conPrintf("gamedir should be a single directory name, not a path\n");
      return;
    }
    const lower = p.toLowerCase();
    if (lower === "id1") continue; // always there
    if (comIsMissionPack(lower)) p = lower;
    if (comGameDirIsValid(p) === false) {
      conPrintf('No such game directory "%s"\n', p);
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
  const current = comGameDirArgs(comArgsState.comArgv);
  if (dirs.join(";").toLowerCase() === current.join(";").toLowerCase()) {
    conPrintf('"game" is already "%s"\n', hostGameName());
    return;
  }

  const gameswitch = hostGameSwitch;
  if (gameswitch === null) {
    conPrintf(
      '"game" can\'t be changed while running: restart with -game <dir>\n',
    );
    return;
  }

  hostGameCheck = Promise.all(dirs.map(comGameDirExists)).then((found) => {
    const missing = found.indexOf(false);
    if (missing !== -1) {
      conPrintf('No such game directory "%s"\n', dirs[missing]);
      return;
    }

    // Kill the server. The page's unload writes the config (host.ts).
    const clhost = clientHostState.host;
    if (clhost !== null) clhost.clDisconnect();
    hostCmdDeps.hostShutdownServer(true);

    conPrintf('"game" changed to "%s"\n', dirs.join(";") || "id1");
    gameswitch(dirs);
  });
}

/** @see WinQuake/host_cmd.c Host_Map_f */
function hostMapF(ctx: CmdExecutionContext) {
  // Ironwail: with no map name, say what is running instead of starting a
  // server for an empty name
  const clhost = clientHostState.host;
  if (cmdArgc() < 2) {
    if (hostDedicated()) {
      if (sv.active) {
        conPrintf("Current map: %s\n", sv.name);
      } else {
        conPrintf("Server not active\n");
      }
    } else if (clhost!.cls.state === ca_connected) {
      conPrintf(
        "Current map: %s ( %s )\n",
        clhost!.cl.levelname,
        hostClientMapName(clhost!.cl),
      );
    } else {
      conPrintf("map <levelname>: start a new server\n");
    }

    return;
  }

  if (ctx.source !== srcCommand) {
    return;
  }

  let name = cmdArgv(1);
  // remove (any) trailing ".bsp" from mapname -- S.A. (QuakeSpasm/Ironwail)
  const bsp = name.indexOf(".bsp");
  if (bsp !== -1 && bsp + 4 === name.length) {
    name = name.substring(0, bsp);
  }

  const filename = "maps/" + name + ".bsp";

  // If the map file isn't loaded yet, fetch it on demand
  if (comFindFile(filename) === null) {
    conPrintf("Fetching %s...\n", filename);
    comEnsureFile(filename).then((success) => {
      if (success) {
        // Re-issue the map command now that the file is cached
        cbufAddText("map " + name + "\n");
      } else {
        conPrintf("Couldn't find map: %s\n", name);
      }
    });
    return;
  }

  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  const autosave = hostPageAutosave();
  if (autosave !== null) autosave.autosaveConsume(); // web-only: a new game replaces the autosave's game (autosave.ts)

  if (clhost !== null) clhost.clDisconnect();
  hostCmdDeps.hostShutdownServer(false);

  keyState.keyDest = key_game; // remove console or menu
  scrBeginLoadingPlaque();

  if (clhost !== null) {
    const cls = clhost.cls;
    cls.mapstring = "";
    for (let i = 0; i < cmdArgc(); i++) {
      cls.mapstring += cmdArgv(i) + " ";
    }

    cls.mapstring += "\n";
  }

  const link = localServerLink();
  if (link !== null && clhost !== null) {
    const cls = clhost.cls;
    cls.spawnparms = "";
    for (let i = 2; i < cmdArgc(); i++) {
      cls.spawnparms += cmdArgv(i) + " ";
    }
    hostSpawnInWorker(link, filename, null);
    return;
  }

  svs.serverflags = 0; // haven't completed an episode yet

  svSpawnServer(name);

  if (!sv.active) {
    return;
  }

  if (hostDedicated() === false) {
    const cls = clhost!.cls;
    cls.spawnparms = "";

    for (let i = 2; i < cmdArgc(); i++) {
      cls.spawnparms += cmdArgv(i) + " ";
    }

    cmdExecuteString("connect local", srcCommand);
  }
}

// Web-only: the level whose map the last changelevel failed to fetch, for the
// command it queues to raise the error
let changelevelMissing: string | null = null;

// Web-only: how a changelevel fetches a map this thread lacks
let changelevelFetch: (filename: string) => Promise<boolean> = comEnsureFile;

/**
 * Web-only: replaces how changelevel fetches a missing map (null: this
 * thread's comEnsureFile). A server in a Worker also has the page fetch it,
 * whose client loads the map from its own files when it reconnects.
 */
export function hostSetChangelevelFetch(
  fetch: ((filename: string) => Promise<boolean>) | null,
): void {
  changelevelFetch = fetch !== null ? fetch : comEnsureFile;
}

/**
 * Loads sv.lastsave. False if the load failed: its svSpawnServer is what
 * clears sv.autoloading.
 */
function hostLoadLastSave(): boolean {
  sv.autoloading = true;
  conPrintf("Autoloading...\n");
  cbufAddText('load "' + sv.lastsave + '"\n');
  cbufExecute();

  if (sv.autoloading === true) {
    sv.autoloading = false;
    conPrintf("Autoload failed!\n");
    return false;
  }

  return true;
}

/**
 * Ironwail host_cmd.c Host_AutoLoad. True if the caller (restart, or
 * changelevel to the same map) has nothing left to do. command is the
 * caller's command line: deviation, scrModalMessage can't block here, so
 * with sv_autoload 1 the game runs on behind the prompt, and "no" clears
 * lastsave and queues the command again.
 * @see Ironwail Quake/host_cmd.c Host_AutoLoad
 */
function hostAutoLoad(command: string): boolean {
  if (
    sv_autoload.value === 0 || sv.lastsave === "" || svs.maxclients !== 1 ||
    localClient().intermission !== 0
  ) return false;

  if (sv_autoload.value < 2) {
    const client = gameClientState.client;
    // with no screen to ask on, yes, as C's dedicated SCR_ModalMessage
    if (client !== null) {
      // the dead player's progs can queue restart again while we ask
      if (keyModalActive()) return true;
      const spawncount = svs.spawncount;
      client.modalMessage("Load last save? (y/n)", function (yes) {
        // a game that has moved on meanwhile is left alone
        if (sv.active === false || svs.spawncount !== spawncount) return;
        if (yes === true && hostLoadLastSave()) return;
        sv.lastsave = "";
        cbufAddText(command + "\n");
      });
      return true;
    }
  } else if (sv_autoload.value < 3) {
    const player = svs.clients[0].edict;
    if (player !== null && player.v.health > 0) return false;
  }

  return hostLoadLastSave();
}

/** @see WinQuake/host_cmd.c Host_Changelevel_f */
function hostChangelevelF() {
  if (localServerForward()) return; // web-only: a server in a Worker
  if (cmdArgc() !== 2) {
    conPrintf("changelevel <levelname> : continue game on a new level\n");
    return;
  }

  if (!sv.active || hostDemoPlayback()) {
    conPrintf("Only the server may changelevel\n");
    return;
  }

  const level = cmdArgv(1);
  const filename = "maps/" + level + ".bsp";
  const missing = changelevelMissing === level;
  changelevelMissing = null;

  // If the map file isn't loaded yet, fetch it on demand
  if (comFindFile(filename) === null) {
    // QuakeSpasm/Ironwail (host_cmd.c Host_Changelevel_f): a map that isn't
    // there is a Host_Error, raised before anything else; WinQuake has no
    // check. Deviation: only a failed fetch shows it's missing, so the server
    // runs on until then, and the fetch queues the command again. hostError
    // must come from a command, where the frame catches what it throws.
    if (missing === true) {
      progsDeps.hostError("cannot find map %s", filename);
    }

    const from = sv.name;
    conPrintf("Fetching %s...\n", filename);
    const done = (success: boolean) => {
      if (success === false) {
        // A game that has ended or moved on meanwhile is left alone
        if (sv.active === false || sv.name !== from) {
          conPrintf("Couldn't find map: %s\n", level);
          return;
        }

        changelevelMissing = level;
      }

      cbufAddText("changelevel " + level + "\n");
    };
    changelevelFetch(filename).then(done, () => done(false));
    return;
  }

  // Ironwail: a change to the current map is a restart
  if (sv.name === level && hostAutoLoad("changelevel " + level)) return;

  svSaveSpawnparms();
  svSpawnServer(level);
  // Note: svSpawnServer handles client reconnection internally via svSendReconnect
  // which runs hostReconnectF at once. We do NOT call clEstablishConnection
  // here because the client is already connected - it just needs new signon messages.
}

/**
 * Restarts the current server for a dead player
 * @see WinQuake/host_cmd.c Host_Restart_f
 */
function hostRestartF(ctx: CmdExecutionContext) {
  if (hostDemoPlayback() === false && localServerForward()) return; // web-only
  if (hostDemoPlayback() || !sv.active) {
    return;
  }

  if (ctx.source !== srcCommand) {
    return;
  }

  if (hostAutoLoad("restart")) return;

  // must copy out, because it gets cleared in svSpawnServer.
  // svSpawnServer keeps the clients connected, so each client's
  // spawnParms (the inventory it entered the level with) survive.
  const mapname = sv.name;
  svSpawnServer(mapname);
}

/** @see WinQuake/host_cmd.c Host_Reconnect_f */
function hostReconnectF() {
  if (hostDemoPlayback()) { // cross-map demo playback fix from Baker (QuakeSpasm/Ironwail)
    return;
  }

  scrBeginLoadingPlaque();
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.clClearSignons(); // need new connection messages
}

/** @see WinQuake/host_cmd.c Host_Connect_f */
function hostConnectF() {
  const clhost = clientHostState.host;
  if (clhost !== null) {
    clhost.cls.demonum = -1; // stop demo loop in case this fails
    if (clhost.cls.demoplayback) {
      clhost.clStopPlayback();
      clhost.clDisconnect();
    }
  }

  // Use cmdArgv(1) to get the server address
  // When quoted (e.g., connect "wts://host:port"), cmdArgv(1) properly returns the unquoted URL
  // cmdArgs() would include the quotes which breaks URL parsing
  const name = cmdArgv(1);
  if (!name || name.length === 0) {
    conPrintf("usage: connect <server>\n");
    return;
  }

  if (clhost === null) {
    conPrintf("connect: client not initialized\n");
    return;
  }

  // clEstablishConnection is async (WebTransport handshake), so the loading
  // plaque of C's Host_Reconnect_f goes up when it settles, and only if it
  // connected: in C a failed connect is a Host_Error, which never returns here.
  // Its other half, clearing the signons, is not repeated: the connection has
  // done it, and by now the first signon message may have been read, which a
  // mid-game record needs.
  clhost.clEstablishConnection(name).then((connected) => {
    if (connected === true && !hostDemoPlayback()) scrBeginLoadingPlaque();
  }).catch((e) => {
    conPrintf("connect: %s\n", e.message);
  });
}

/** @see WinQuake/host_cmd.c Host_Name_f */
function hostNameF(ctx: CmdExecutionContext) {
  let newName;

  if (cmdArgc() === 1) {
    conPrintf('"name" is "%s"\n', hostClName().string);
    return;
  }

  if (cmdArgc() === 2) {
    newName = cmdArgv(1);
  } else {
    newName = cmdArgs()!; // three or more tokens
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

  if (ctx.source === srcCommand) {
    // Client-side: update cvar and forward to server
    if (hostClName().string === newName) {
      return;
    }

    cvarSet("_cl_name", newName);

    if (hostClientConnected()) {
      cmdForwardToServer();
    }

    return;
  }

  // Server-side: update the client's name (only if changed)
  const hostClient = hostCtxClient(ctx);
  if (hostClient.name === newName) {
    return; // No change, skip update
  }

  if (hostNameFlooded(hostClient)) return;

  if (
    hostClient.name !== "" &&
    hostClient.name !== "unconnected"
  ) {
    conPrintf("%s renamed to %s\n", hostClient.name, newName);
  }

  hostClient.name = newName;

  // Set the netname on the edict
  if (hostClient.edict != null) {
    hostClient.edict.v.netname = edNewString(newName);
  }

  // Send notification to all clients
  msgWriteByte(sv.reliableDatagram, svc_updatename);
  msgWriteByte(
    sv.reliableDatagram,
    svs.clients.indexOf(hostClient),
  );
  msgWriteString(sv.reliableDatagram, hostClient.name);
}

/** @see WinQuake/host_cmd.c Host_Pause_f */
function hostPauseF(ctx: CmdExecutionContext) {
  // ericw -- demo pause support (QuakeSpasm, inspired by MarkV)
  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.demoplayback) {
    const cls = clhost.cls;
    cls.demopaused = cls.demopaused !== true;
    clhost.cl.paused = cls.demopaused === true ? 1 : 0;
    return;
  }

  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  // Icaro: a guest can't pause (see sv_guestcheats above); id's C lets anyone
  const hostClient = hostCtxClient(ctx);
  if (hostClientIsGuest(hostClient)) {
    svClientPrintf(hostClient, "Only the host can pause.\n");
    return;
  }

  if (cvarVariableValue("pausable") === 0) {
    svClientPrintf(hostClient, "Pause not allowed.\n");
  } else {
    sv.paused = sv.paused ? 0 : 1; // C: sv.paused ^= 1

    if (sv.paused) {
      svBroadcastPrintf(
        "%s paused the game\n",
        prGetString(hostState.svPlayer!.v.netname),
      );
    } else {
      svBroadcastPrintf(
        "%s unpaused the game\n",
        prGetString(hostState.svPlayer!.v.netname),
      );
    }

    // send notification to all clients
    msgWriteByte(sv.reliableDatagram, svc_setpause);
    msgWriteByte(sv.reliableDatagram, sv.paused);
  }
}

/**
 * The check-length-and-truncate step of Ironwail's Host_Say and Host_Tell_f.
 * id's C cuts the line to fit a 64-byte buffer (about 46 characters of
 * message); Ironwail's buffer is MAXCMDLINE. Without truncation it drops
 * trailing CRs and LFs, and the closing quote only if the message began with
 * one (id's C drops the last character whether or not it is a quote).
 */
export function hostChatLine(text: string, quoted: boolean): string {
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

/** @see WinQuake/host_cmd.c Host_Say */
function hostSay(teamonly: boolean, ctx: CmdExecutionContext): void {
  let fromServer = false;

  if (ctx.source === srcCommand) {
    if (hostDedicated()) {
      fromServer = true;
      teamonly = false;
    } else {
      cmdForwardToServer();
      return;
    }
  }

  if (cmdArgc() < 2) return;

  // C's save is host_client, past svs.clients from the console, where it
  // is never read
  const save = fromServer ? null : hostCtxClient(ctx);
  if (save !== null && hostChatFlooded(save)) return;

  let p = cmdArgs()!; // cmdArgc() checked above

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

  text = hostChatLine(text, quoted);

  const teamplayValue = cvarVariableValue("teamplay");

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (client == null || client.active === false || client.spawned === false) {
      continue;
    }
    if (
      teamplayValue !== 0 && teamonly && save !== null &&
      client.edict!.v.team !== save.edict!.v.team
    ) continue;
    svClientPrintf(client, "%s", text);
  }

  sysPrintf("%s", text.substring(1));
}

/** @see WinQuake/host_cmd.c Host_Say_f */
function hostSayF(ctx: CmdExecutionContext) {
  hostSay(false, ctx);
}

/** @see WinQuake/host_cmd.c Host_Say_Team_f */
function hostSayTeamF(ctx: CmdExecutionContext) {
  hostSay(true, ctx);
}

/** @see WinQuake/host_cmd.c Host_Tell_f */
function hostTellF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (cmdArgc() < 3) return;

  // Icaro: tell shares say's flood protection (QW has no tell)
  if (hostChatFlooded(hostCtxClient(ctx))) return;

  let p = cmdArgs()!; // cmdArgc() checked above

  // remove quotes if present
  let quoted = false;
  if (p.charAt(0) === '"') {
    p = p.substring(1);
    quoted = true;
  }

  const text = hostChatLine(hostCtxClient(ctx).name + ": " + p, quoted);

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (client == null || client.active === false || client.spawned === false) {
      continue;
    }
    if (client.name.toLowerCase() !== cmdArgv(1).toLowerCase()) continue;
    svClientPrintf(client, "%s", text);
    break;
  }
}

/**
 * QW's `rate` (QW/server/sv_user.c SV_Rate_f): the bytes a second the server
 * may send this player. NetQuake has no userinfo, so as with `name` and
 * `color` the client keeps it in _cl_rate, forwards it, and sends it again at
 * signon (cl_main.ts clSignonReply). Deviations: the clamp (server_defs.ts), and
 * setting it prints nothing, as every signon would.
 * @see QW/server/sv_user.c SV_Rate_f
 */
function hostRateF(ctx: CmdExecutionContext) {
  const clientSide = ctx.source === srcCommand;
  if (cmdArgc() !== 2) {
    if (clientSide) {
      conPrintf('"rate" is "%i"\n', hostClRate().value);
    } else {
      const hostClient = hostCtxClient(ctx);
      svClientPrintf(
        hostClient,
        "Current rate is " + hostClient.rate + "\n",
      );
    }
    return;
  }

  const rate = Math.min(
    SV_RATE_MAX,
    Math.max(SV_RATE_MIN, qAtoi(cmdArgv(1))),
  );
  if (clientSide) {
    cvarSetValue("_cl_rate", rate);
    if (hostClientConnected()) {
      cmdForwardToServer();
    }
    return;
  }

  hostCtxClient(ctx).rate = rate;
}

/** @see WinQuake/host_cmd.c Host_Color_f */
function hostColorF(ctx: CmdExecutionContext) {
  if (cmdArgc() === 1) {
    conPrintf(
      '"color" is "' + ((hostClColor().value | 0) >> 4) + " " +
        ((hostClColor().value | 0) & 0x0f) + '"\n',
    );
    conPrintf("color <0-13> [0-13]\n");
    return;
  }

  let top, bottom;

  if (cmdArgc() === 2) {
    top = bottom = parseInt(cmdArgv(1)) || 0;
  } else {
    top = parseInt(cmdArgv(1)) || 0;
    bottom = parseInt(cmdArgv(2)) || 0;
  }

  top &= 15;
  if (top > 13) top = 13;
  bottom &= 15;
  if (bottom > 13) bottom = 13;

  const playercolor = top * 16 + bottom;

  if (ctx.source === srcCommand) {
    cvarSetValue("_cl_color", playercolor);
    if (hostClientConnected()) {
      cmdForwardToServer();
    }

    return;
  }

  // Icaro: a guest's color commands are rate limited like its name changes.
  // Repeats count too, as each is broadcast. They can't be skipped: an empty
  // slot keeps its last player's colors, which hostSpawnF sends, so even a
  // new client's color 0 may be news to others.
  const hostClient = hostCtxClient(ctx);
  if (hostColorFlooded(hostClient)) return;

  hostClient.colors = playercolor;
  hostClient.edict!.v.team = bottom + 1;

  // send notification to all clients
  msgWriteByte(sv.reliableDatagram, svc_updatecolors);
  msgWriteByte(
    sv.reliableDatagram,
    svs.clients.indexOf(hostClient),
  );
  msgWriteByte(sv.reliableDatagram, hostClient.colors);
}

/**
 * The client's program takes CSQC entities (it is full: csprogs.dat matches
 * the server's). Only from a client; typed at the console it does nothing.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_EnableCSQC_f
 */
function hostEnableCsqcF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcClient) return;
  svCsqcEnable(hostCtxClient(ctx), true);
}

/** @see Quakespasm-Spiked Quake/host_cmd.c Host_DisableCSQC_f */
function hostDisableCsqcF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcClient) return;
  svCsqcEnable(hostCtxClient(ctx), false);
}

/** @see WinQuake/host_cmd.c Host_Kill_f */
function hostKillF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    // always forward, even to a local server, so the server runs it with
    // hostClient / svPlayer set to the client that typed it
    cmdForwardToServer();
    return;
  }

  if (hostState.svPlayer!.v.health <= 0) {
    // id's text says "allready"; QuakeSpasm and Ironwail spell it "already"
    svClientPrintf(
      hostCtxClient(ctx),
      "Can't suicide -- already dead!\n",
    );
    return;
  }

  prGlobalStruct().time = sv.time;
  prGlobalStruct().self = prEdictToProg(hostState.svPlayer!);
  prExecuteProgram(prGlobalStruct().ClientKill);
}

/** @see WinQuake/host_cmd.c Host_God_f */
function hostGodF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  // johnfitz: "god 0" and "god 1" set it explicitly
  const hostClient = hostCtxClient(ctx);
  switch (cmdArgc()) {
    case 1:
      hostState.svPlayer!.v.flags = (hostState.svPlayer!.v.flags | 0) ^
        FL_GODMODE;
      if (!((hostState.svPlayer!.v.flags | 0) & FL_GODMODE)) {
        svClientPrintf(hostClient, "godmode OFF\n");
      } else {
        svClientPrintf(hostClient, "godmode ON\n");
      }
      break;
    case 2:
      if (qAtof(cmdArgv(1)) !== 0) {
        hostState.svPlayer!.v.flags = (hostState.svPlayer!.v.flags | 0) |
          FL_GODMODE;
        svClientPrintf(hostClient, "godmode ON\n");
      } else {
        hostState.svPlayer!.v.flags = (hostState.svPlayer!.v.flags | 0) &
          ~FL_GODMODE;
        svClientPrintf(hostClient, "godmode OFF\n");
      }

      break;
    default:
      conPrintf("god [value] : toggle god mode. values: 0 = off, 1 = on\n");
      break;
  }
}

/** @see WinQuake/host_cmd.c Host_Notarget_f */
function hostNotargetF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  // johnfitz: "notarget 0" and "notarget 1" set it explicitly
  const hostClient = hostCtxClient(ctx);
  switch (cmdArgc()) {
    case 1:
      hostState.svPlayer!.v.flags = (hostState.svPlayer!.v.flags | 0) ^
        FL_NOTARGET;
      if (!((hostState.svPlayer!.v.flags | 0) & FL_NOTARGET)) {
        svClientPrintf(hostClient, "notarget OFF\n");
      } else {
        svClientPrintf(hostClient, "notarget ON\n");
      }
      break;
    case 2:
      if (qAtof(cmdArgv(1)) !== 0) {
        hostState.svPlayer!.v.flags = (hostState.svPlayer!.v.flags | 0) |
          FL_NOTARGET;
        svClientPrintf(hostClient, "notarget ON\n");
      } else {
        hostState.svPlayer!.v.flags = (hostState.svPlayer!.v.flags | 0) &
          ~FL_NOTARGET;
        svClientPrintf(hostClient, "notarget OFF\n");
      }

      break;
    default:
      conPrintf(
        "notarget [value] : toggle notarget mode. values: 0 = off, 1 = on\n",
      );
      break;
  }
}

/** @see WinQuake/host_cmd.c Host_Fly_f */
function hostFlyF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  const player = hostState.svPlayer!;
  const on = hostCheatArgument(
    player.v.movetype !== MOVETYPE_FLY,
    "fly [value] : toggle fly mode. values: 0 = off, 1 = on\n",
  );
  if (on === null) return;
  player.v.movetype = on ? MOVETYPE_FLY : MOVETYPE_WALK;
  svClientPrintf(
    hostCtxClient(ctx),
    on ? "flymode ON\n" : "flymode OFF\n",
  );
}

/** @see WinQuake/host_cmd.c Host_Noclip_f */
function hostNoclipF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  const player = hostState.svPlayer!;
  const on = hostCheatArgument(
    player.v.movetype !== MOVETYPE_NOCLIP,
    "noclip [value] : toggle noclip mode. values: 0 = off, 1 = on\n",
  );
  if (on === null) return;
  hostState.noclipAnglehack = on;
  player.v.movetype = on ? MOVETYPE_NOCLIP : MOVETYPE_WALK;
  svClientPrintf(hostCtxClient(ctx), on ? "noclip ON\n" : "noclip OFF\n");
}

/**
 * What `fly` or `noclip` sets: `toggled` with no argument, else the argument
 * (0 off); null, after printing `usage`, with more.
 * @see QuakeSpasm Quake/host_cmd.c Host_Noclip_f
 */
function hostCheatArgument(toggled: boolean, usage: string): boolean | null {
  switch (cmdArgc()) {
    case 1:
      return toggled;
    case 2:
      return qAtof(cmdArgv(1)) !== 0;
    default:
      conPrintf(usage);
      return null;
  }
}

/**
 * QuakeSpasm host_cmd.c Host_SetPos_f (from FTEQW, by Alex Shadowalker). C
 * only refuses in deathmatch; this takes noclip's check, so a guest can't
 * teleport either.
 * @see QuakeSpasm Quake/host_cmd.c Host_SetPos_f
 */
function hostSetPosF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }

  if (hostCheatAllowed(ctx) === false) {
    return;
  }

  const v = hostState.svPlayer!.v;
  const argc = cmdArgc();
  const hostClient = hostCtxClient(ctx);
  if (argc !== 7 && argc !== 4) {
    svClientPrintf(hostClient, "usage:\n");
    svClientPrintf(hostClient, "   setpos <x> <y> <z>\n");
    svClientPrintf(
      hostClient,
      "   setpos <x> <y> <z> <pitch> <yaw> <roll>\n",
    );
    svClientPrintf(hostClient, "current values:\n");
    // one string: svClientPrintf formats only %s
    svClientPrintf(
      hostClient,
      `   ${v.origin[0] | 0} ${v.origin[1] | 0} ${v.origin[2] | 0} ` +
        `${v.v_angle[0] | 0} ${v.v_angle[1] | 0} ${v.v_angle[2] | 0}\n`,
    );
    return;
  }

  if (v.movetype !== MOVETYPE_NOCLIP) {
    hostState.noclipAnglehack = true;
    v.movetype = MOVETYPE_NOCLIP;
    svClientPrintf(hostClient, "noclip ON\n");
  }

  // make sure they're not going to whizz away from it
  for (let i = 0; i < 3; i++) {
    v.velocity[i] = 0;
    v.origin[i] = qAtof(cmdArgv(1 + i));
  }

  if (argc === 7) {
    for (let i = 0; i < 3; i++) {
      v.angles[i] = qAtof(cmdArgv(4 + i));
    }
    v.fixangle = 1;
  }

  svLinkEdict(sv.world, hostState.svPlayer!, false);
}

/** @see WinQuake/host_cmd.c Host_Ping_f */
function hostPingF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    // web-only: our own loss, which the server can't know without a protocol
    // change (QW sends it in clc_move). Nothing on loopback or in a demo.
    if (hostClientConnected() && !hostDemoPlayback()) {
      const loss = netDiagLoss(clientHostState.host!.cls.netcon);
      if (loss >= 0) conPrintf("packet loss from server: %i%%\n", loss);
      const choke = netDiagChoke(clientHostState.host!.cls.netcon);
      if (choke > 0) conPrintf("choked by server: %i%%\n", choke);
    }
    cmdForwardToServer();
    return;
  }

  svClientPrintf(hostCtxClient(ctx), "Client ping times:\n");

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client == null || client.active === false) continue;

    let total = 0;
    for (let j = 0; j < NUM_PING_TIMES; j++) {
      total += client.pingTimes[j];
    }

    total /= NUM_PING_TIMES;
    svClientPrintf(
      hostCtxClient(ctx),
      sprintf("%4i %s\n", (total * 1000) | 0, client.name),
    );
  }
}

/** @see WinQuake/host_cmd.c Host_Kick_f */
function hostKickF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    if (sv.active === false) {
      cmdForwardToServer();
      return;
    }
  } else if (
    prGlobalStruct().deathmatch !== 0 &&
    hostCtxClient(ctx).privileged === false
  ) {
    return;
  } else if (hostClientIsGuest(hostCtxClient(ctx))) {
    // Icaro: a guest can't kick (see sv_guestcheats above)
    svClientPrintf(hostCtxClient(ctx), "Only the host can kick.\n");
    return;
  }

  // C sets host_client to the client it kicks; save is the one that asked,
  // null from the console
  const save = ctx.client;

  let i;
  let byNumber = false;
  let target: Client | null = null;

  if (cmdArgc() > 2 && cmdArgv(1) === "#") {
    i = (parseFloat(cmdArgv(2)) | 0) - 1;
    if (i < 0 || i >= svs.maxclients) return;
    if (svs.clients[i] == null || svs.clients[i].active === false) return;
    target = svs.clients[i];
    byNumber = true;
  } else {
    for (i = 0; i < svs.maxclients; i++) {
      target = svs.clients[i];
      if (target == null || target.active === false) continue;
      if (target.name.toLowerCase() === cmdArgv(1).toLowerCase()) break;
    }
  }

  if (i < svs.maxclients) {
    let who;
    if (ctx.source === srcCommand) {
      if (hostDedicated()) {
        who = "Console";
      } else {
        who = hostClName().string;
      }
    } else {
      who = save!.name; // a client sent it
    }

    // can't kick yourself! From the console save is null, as C's is past
    // svs.clients
    if (ctx.source === srcClient && target === save) {
      return;
    }

    // Deviation from id, QuakeSpasm and Ironwail, whose console `kick` can
    // name the host's own client on a listen server and drop the host from
    // their own game: refused here.
    if (
      ctx.source === srcCommand && target !== null &&
      netIsLocalServerSocket(target.netconnection)
    ) {
      conPrintf("Can't kick yourself.\n");
      return;
    }

    let message = null;
    if (cmdArgc() > 2) {
      // message = COM_Parse( Cmd_Args() ): skip the first token (the
      // player name, or the '#')
      const parser = new ComParser(cmdArgs() ?? "");
      let args = parser.next() ? parser.text.substring(parser.pos) : "";
      if (byNumber) {
        args = args.substring(1); // skip the #
        while (args.charAt(0) === " ") { // skip white space
          args = args.substring(1);
        }
        args = args.substring(cmdArgv(2).length); // skip the number
      }

      while (args.charAt(0) === " ") {
        args = args.substring(1);
      }
      message = args;
    }

    if (message != null) {
      svClientPrintf(
        target!,
        "%s",
        "Kicked by " + who + ": " + message + "\n",
      );
    } else {
      svClientPrintf(target!, "%s", "Kicked by " + who + "\n");
    }

    svDropClient(target!, false);
  }
}

/** Ironwail host.c Host_CheckAutosave's save folder */
const AUTOSAVE_DIR = "autosave/";

// Web-only (the C writes files): saves live in localStorage, which Safari may
// evict for sites that aren't installed. Ask for persistent storage once, after
// the first user-initiated save, never at boot (some browsers prompt).
function hostRequestPersistentStorage() {
  storageRequestPersistence((granted) =>
    conDPrintf(
      "Persistent storage %s.\n",
      granted === true ? "granted" : "denied",
    )
  );
}

/**
 * Writes a SAVEGAME_COMMENT_LENGTH character comment describing the current game
 * @see WinQuake/host_cmd.c Host_SavegameComment
 */
function hostSavegameComment() {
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

/** @see WinQuake/host_cmd.c Host_Savegame_f */
function hostSavegameF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) return;
  if (localServerForward()) return; // web-only: a server in a Worker

  const refusal = hostSaveRefusal();
  if (refusal !== null) {
    conPrintf(refusal);
    return;
  }

  if (cmdArgc() < 2) {
    conPrintf("save <savename> : save a game\n");
    return;
  }

  if (cmdArgv(1).indexOf("..") !== -1) {
    conPrintf("Relative pathnames are not allowed.\n");
    return;
  }

  const dead = hostSaveDeadRefusal();
  if (dead !== null) {
    conPrintf(dead);
    return;
  }

  // Ironwail: a second argument of 0 (the autosave's) keeps the messages out
  // of the notify lines. Deviation: the console has no [skipnotify], so they
  // are developer messages instead.
  const name = cmdArgv(1);
  const notify = cmdArgc() < 3 || qAtof(cmdArgv(2)) !== 0;
  const print = notify ? conPrintf : conDPrintf;
  const autosave = name.startsWith(AUTOSAVE_DIR);

  print("Saving game to %s...\n", name);

  if (hostStoreSave(name) === false) {
    conPrintf("ERROR: couldn't save (localStorage full?).\n");
    return;
  }

  if (autosave) hostPruneAutosaves(name);
  sv.lastsave = name;
  print("done.\n");
  // an automatic save is not the user's: some browsers prompt
  if (notify) hostRequestPersistentStorage();
}

/**
 * hostWriteSave, making room if storage is full: an autosave/ save (but
 * name's own) gives way to any other save
 */
function hostStoreSave(name: string): boolean {
  if (hostWriteSave(name)) return true;
  hostPruneAutosaves(name);
  return hostWriteSave(name);
}

// Deviation: browser storage holds a few MB and a save is 100-400 KB, so only
// one autosave/ save is kept, where Ironwail keeps one per map
/** Removes every autosave/ save but keep's (not the "autosave" slot) */
function hostPruneAutosaves(keep: string): void {
  const prefix = SAVE_STORAGE_PREFIX + AUTOSAVE_DIR;
  for (const key of storageListSettingKeys()) {
    if (key.startsWith(prefix) && key !== SAVE_STORAGE_PREFIX + keep) {
      storageRemoveSetting(key);
    }
  }
}

// The refusals hostSavegameF makes before it looks at its arguments: the
// message to print, or null if the game can be saved. hostAutoSave shares them.
function hostSaveRefusal() {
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

function hostSaveDeadRefusal() {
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
function hostWriteSave(name: string): boolean {
  const lines: string[] = [];

  lines.push(String(SAVEGAME_VERSION));
  lines.push(hostSavegameComment());

  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    lines.push(String(svs.clients[0].spawnParms[i]));
  }

  lines.push(String(serverSkill.current));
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
  edWriteGlobals(lines);

  // write all edicts
  for (let i = 0; i < sv.numEdicts; i++) {
    edWrite(lines, prEdictNum(i));
  }

  svSaveParticlePrecaches(lines);

  // Store in persistent settings
  const saveData = lines.join("\n") + "\n";

  return storageSetSetting(SAVE_STORAGE_PREFIX + name, saveData);
}

// hostAutoSave
//
// Web-only deviation (mobile roadmap Tier 2 item 14, rules in autosave.ts): iOS
// discards background tabs, so in_web.ts calls this when the page is hidden
// (visibilitychange, pagehide). A local single-player game in progress is saved
// into the reserved slot "autosave", which the s0-s19 menu slots never touch.
// It uses the refusals of hostSavegameF but prints nothing, and it is
// synchronous (localStorage), so it finishes inside the event. Returns true if
// a save was written. A server in a Worker saves after the event (false
// here), and its answer writes the record.
// the map of the autosave this page wrote, "" for none
let autosaveLastName = "";
// the server's record of the moment it saved, for the server half
let autosaveSavedName = "";
let autosaveSavedTime = -1;

export function hostAutoSave() {
  if (web_autosave.value === 0) return false;

  // a local game in progress: one client, past signon and spawned, not a demo
  const clhost = clientHostState.host;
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
      if (map !== null) hostAutoSaveWritten(map);
    });
    return false;
  }

  if (hostAutoSaveServer() !== "written") return false;
  hostAutoSaveWritten(sv.name);
  return true;
}

/**
 * hostAutoSave's server half, also run by a server in a Worker: "written"
 * when it saved the game into the autosave slot, "same" when the slot
 * already holds this moment (visibilitychange and pagehide both fire), null
 * when the game can't be saved.
 */
export function hostAutoSaveServer(): "written" | "same" | null {
  if (sv.active !== true || svs.clients.length === 0) {
    return null;
  }
  if (svs.clients[0].active !== true || svs.clients[0].spawned !== true) {
    return null;
  }

  if (hostSaveRefusal() !== null) return null;
  if (hostSaveDeadRefusal() !== null) return null;

  // visibilitychange and pagehide both fire: don't write the same moment twice
  if (sv.name === autosaveSavedName && sv.time === autosaveSavedTime) {
    return "same";
  }

  if (hostStoreSave(AUTOSAVE_SLOT) !== true) return null;
  hostRequestPersistentStorage();
  // if that took the room of the save death would load, load this newer one
  if (
    sv.lastsave.startsWith(AUTOSAVE_DIR) &&
    storageGetSetting(SAVE_STORAGE_PREFIX + sv.lastsave) === null
  ) sv.lastsave = AUTOSAVE_SLOT;

  autosaveSavedName = sv.name;
  autosaveSavedTime = sv.time;
  return "written";
}

/** The autosave slot now holds a game on map: the page's record of it */
function hostAutoSaveWritten(map: string): void {
  autosaveLastName = map;
  const autosave = hostPageAutosave();
  if (autosave !== null) autosave.autosaveWriteMeta(Date.now(), map);
}

/**
 * The page is visible again, so the game in memory is the live one: nothing to
 * recover if it is discarded later than this (autosave.ts rules).
 */
export function hostAutosaveVisible() {
  // Only the autosave this page wrote: one left by an earlier page waits
  // for the Continue offer, even if the player switches tabs first
  const autosave = hostPageAutosave();
  if (autosaveLastName !== "" && autosave !== null) {
    autosave.autosaveConsume();
  }
  autosaveLastName = "";
  autosaveSavedName = "";
  autosaveSavedTime = -1;
}

// hostMaybeOfferContinue
//
// Web-only. Called once per frame by hostFrame until it returns true. On the
// first page load after an autosave it asks, with the engine's YES/NO prompt
// (scrModalMessage, which takes touch taps), whether to continue. Yes loads
// the autosave; either answer consumes it. Rules: autosave.ts.
let offerFrames = 0;

export function hostMaybeOfferContinue() {
  offerFrames++;

  if (web_autosave.value === 0) return true; // autosave is off: offer nothing
  const autosave = hostPageAutosave();
  if (autosave === null) {
    return true;
  }

  const saveExists =
    storageGetSetting(SAVE_STORAGE_PREFIX + autosave.AUTOSAVE_SLOT) !== null;

  const decision = autosave.autosaveOfferDecision({
    search: typeof location !== "undefined" && location !== null ?
      location.search :
      "",
    now: Date.now(),
    metaText: autosave.autosaveReadMeta(),
    saveExists: saveExists,
    connected: sv.active === true ||
      (hostClientConnected() && hostDemoPlayback() === false), // a title demo is not a game
    dedicated: hostDedicated(),
    modalActive: keyModalActive(),
    ready: offerFrames > 3, // the config and the title demo have started
  });

  if (decision === "wait") return false;
  if (decision === "skip") return true;

  const client = gameClientState.client;
  if (client === null) return true;
  client.modalMessage("Continue your last game?\n", function (yes) {
    autosave.autosaveConsume();
    if (yes !== true) return;

    keyState.keyDest = key_game;
    scrBeginLoadingPlaque();
    cbufAddText("load " + autosave.AUTOSAVE_SLOT + "\n");
  });
  return true;
}

/**
 * Ironwail host_cmd.c Host_InvalidateSave
 * @see Ironwail Quake/host_cmd.c Host_InvalidateSave
 */
function hostInvalidateSave(name: string): void {
  if (sv.lastsave === name) sv.lastsave = "";
}

/**
 * Whether a 2021 rerelease save's game directory line names the games
 * running here: Ironwail compares it with com_gamenames, the directories
 * after id1 joined by ";", or "id1" when there are none. Directory names are
 * matched without regard to case, as Icaro's game directories are.
 * @see Ironwail Quake/host_cmd.c Host_Loadgame_f
 */
function hostSaveGameIsRunning(game: string): boolean {
  const running = comGameDirArgs(comArgsState.comArgv).join(";") || "id1";
  return game.toLowerCase() === running.toLowerCase();
}

/**
 * Also loads the 2021 rerelease's version 6 saves, as Ironwail does.
 * @see WinQuake/host_cmd.c Host_Loadgame_f
 * @see Ironwail Quake/host_cmd.c Host_Loadgame_f
 */
function hostLoadgameF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) return;

  if (cmdArgc() < 2) {
    conPrintf("load <savename> : load a game\n");
    return;
  }

  // Ironwail: `load <savename> kex` accepts only a rerelease save. Ironwail
  // also looks for one in the base directories; Icaro keeps every save in
  // its own storage, so only the argument is ported.
  const kexonly = cmdArgc() >= 3 && cmdArgv(2).toLowerCase() === "kex";

  // Ironwail host_cmd.c Host_Loadgame_f: the loaded game should keep its
  // monsters.
  if (nomonsters.value !== 0) {
    conWarning('"%s" disabled automatically.\n', nomonsters.name);
    cvarSetValue(nomonsters.name, 0);
  }

  // id's #ifdef QUAKE2 block reset these too; QuakeSpasm and Ironwail dropped
  // it, so a save loaded after a coop or deathmatch game kept the game mode.
  // Saves are single-player (Host_Savegame_f needs maxclients 1), so Icaro
  // resets all three.
  for (const name of ["deathmatch", "coop", "teamplay"]) {
    if (cvarVariableValue(name) !== 0) cvarSetValue(name, 0);
  }

  const clhost = clientHostState.host;
  if (clhost !== null) clhost.cls.demonum = -1; // stop demo loop in case this fails

  const name = cmdArgv(1);

  // web-only: a server in a Worker loads it, and says so
  const link = localServerLink();
  if (link === null) conPrintf("Loading game from %s...\n", name);

  const stored = storageGetSetting(SAVE_STORAGE_PREFIX + name);

  if (stored == null) {
    conPrintf("ERROR: couldn't open.\n");
    hostInvalidateSave(name);
    return;
  }

  // Ironwail COM_LoadMallocFile_TextMode_OSPath: a save is read in text
  // mode, so CRLF (the rerelease on Windows writes it) becomes LF
  const saveData = stored.replaceAll("\r\n", "\n");

  // Parse the save file line by line
  const allLines = saveData.split("\n");
  let lineIdx = 0;

  function nextLine() {
    if (lineIdx < allLines.length) return allLines[lineIdx++];
    return "";
  }

  const version = parseInt(nextLine());
  if (version === SAVEGAME_VERSION_KEX) {
    // Ironwail COM_ParseStringNewline: the game is the line's first word
    const game = nextLine().trim().split(/\s/, 1)[0];
    if (hostSaveGameIsRunning(game) === false) {
      // Deliberate deviation from Ironwail, which switches to an installed
      // game (COM_SwitchGame) and goes on loading: Icaro switches games by
      // reloading the page (hostGameF), which would drop this load, so it
      // says how to switch instead. The name comes from a file and is
      // checked before it is printed as a command.
      if (comGameDirIsValid(game) === false && game !== "id1") {
        conPrintf('ERROR: mod "%s" is not installed.\n', game);
      } else {
        conPrintf(
          'Savegame is for game "%s": switch with "game %s", then load it\n',
          game,
          game,
        );
      }
      return;
    }
  } else if (version !== SAVEGAME_VERSION || kexonly) {
    // Ironwail: a Host_Error, except while autoloading (id: Con_Printf), so
    // only an autoload's save is invalidated
    const expected = kexonly ? SAVEGAME_VERSION_KEX : SAVEGAME_VERSION;
    if (sv.autoloading) {
      conPrintf("ERROR: Savegame is version %i, not %i\n", version, expected);
    } else {
      progsDeps.hostError(
        "Savegame is version %i, not %i",
        version,
        expected,
      );
    }
    hostInvalidateSave(name);
    return;
  }

  nextLine(); // skip comment

  const spawnParms = new Float32Array(NUM_SPAWN_PARMS);
  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    spawnParms[i] = parseFloat(nextLine()) || 0;
  }

  // this silliness is so we can load 1.06 save files, which have float skill values
  const tfloat = parseFloat(nextLine()) || 0;
  const loadSkill = (tfloat + 0.1) | 0;
  cvarSetValue("skill", loadSkill);

  const mapname = nextLine();
  const time = parseFloat(nextLine()) || 0;

  // If the map file isn't loaded yet, fetch it on demand
  const mapfilename = "maps/" + mapname + ".bsp";
  if (comFindFile(mapfilename) === null) {
    // Not in C (no fetch there): a save can be imported, so its map name is
    // untrusted and checked as a server's would be before it reaches a URL
    if (!urlCfgMapPathIsSafe(mapfilename)) {
      conPrintf("Savegame has a bad map name: %s\n", mapname);
      hostInvalidateSave(name);
      return;
    }
    conPrintf("Fetching %s...\n", mapfilename);
    comEnsureFile(mapfilename).then((success) => {
      if (success) {
        // Re-issue the load command (will re-parse save data from localStorage)
        cbufAddText("load " + name + "\n");
      } else {
        conPrintf("Couldn't find map: %s\n", mapname);
      }
    });
    return;
  }

  if (clhost !== null) clhost.clDisconnect();

  if (link !== null) {
    hostSpawnInWorker(link, mapfilename, {
      key: SAVE_STORAGE_PREFIX + name,
      value: saveData,
    });
    return;
  }

  svSpawnServer(mapname);

  if (sv.active === false) {
    conPrintf("Couldn't load map\n");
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
      progsDeps.hostError("First token isn't a brace"); // id: Sys_Error; Ironwail's Host_Error
    }

    if (entnum === -1) {
      // parse the global vars
      edParseGlobalsFromParser(parser);
    } else {
      // parse an edict. Ironwail clears one the map spawned, the world
      // too, and unlinks it; id cleared only its fields. One past them is
      // zeroed whole.
      const ent = prEdictNum(entnum);
      if (entnum < sv.numEdicts) {
        edClearEdict(ent);
      } else {
        ent.reset();
      }
      edParseEdictFromParser(parser, ent);

      // link it into the bsp tree
      if (ent.free === false) {
        svLinkEdict(sv.world, ent, false);
      }
    }

    entnum++;
  }

  svLoadParticlePrecaches(allLines);

  // Ironwail: clear and unlink the edicts the map spawned past the save's
  // last one, so none is left in the world (id leaves them linked)
  for (let i = entnum; i < sv.numEdicts; i++) {
    edClearEdict(prEdictNum(i));
  }

  sv.numEdicts = entnum;
  sv.time = time;
  sv.autosave.time = time;
  sv.lastsave = name;

  for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
    svs.clients[0].spawnParms[i] = spawnParms[i];
  }

  if (hostDedicated() === false) {
    clhost!.clEstablishConnection("local");
    hostReconnectF();
  }
}

/** @see WinQuake/host_cmd.c Host_Startdemos_f */
function hostStartdemosF() {
  if (hostDedicated()) {
    if (!sv.active) {
      cbufAddText("map start\n");
    }
    return;
  }

  let c = cmdArgc() - 1;
  if (c > MAX_DEMOS) {
    conPrintf("Max %i demos in demoloop\n", MAX_DEMOS);
    c = MAX_DEMOS;
  }

  conPrintf("%i demo(s) in loop\n", c);

  const clhost = clientHostState.host;
  const cls = clhost!.cls;

  for (let i = 1; i < c + 1; i++) {
    cls.demos[i - 1] = cmdArgv(i);
  }

  if (!sv.active && cls.demonum !== -1 && !cls.demoplayback) {
    cls.demonum = 0;
    clhost!.clNextDemo();
  } else {
    cls.demonum = -1;
  }
}

/** @see WinQuake/host_cmd.c Host_Demos_f */
function hostDemosF() {
  if (hostDedicated()) {
    return;
  }
  const clhost = clientHostState.host;
  if (clhost!.cls.demonum === -1) {
    clhost!.cls.demonum = 1;
  }
  clhost!.clDisconnect();
  clhost!.clNextDemo();
}

/** @see WinQuake/host_cmd.c Host_Stopdemo_f */
function hostStopdemoF() {
  if (hostDedicated()) {
    return;
  }
  const clhost = clientHostState.host;
  if (!clhost!.cls.demoplayback) {
    return;
  }
  clhost!.clStopPlayback();
  clhost!.clDisconnect();
}

/**
 * C also prints the build time ("Exe: " __TIME__ " " __DATE__). The port has
 * no build step that could stamp one, so that line is left out.
 * @see WinQuake/host_cmd.c Host_Version_f
 */
function hostVersionF() {
  conPrintf("Version " + VERSION.toFixed(2) + "\n");
}

/**
 * The view* commands step a "viewthing" entity through a model's frames, for
 * modders inspecting a model. They read both the local server's edicts and the
 * client's model_precache, so like C they only work in a local game.
 * @see WinQuake/host_cmd.c FindViewthing
 */
function findViewthing() {
  for (let i = 0; i < sv.numEdicts; i++) {
    const e = prEdictNum(i);
    if (prGetString(e.v.classname) === "viewthing") {
      return e;
    }
  }

  conPrintf("No viewthing on map\n");
  return null;
}

/** @see WinQuake/host_cmd.c Host_Viewmodel_f */
function hostViewmodelF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }

  const m = modForName(cmdArgv(1), false);
  if (m === null) {
    conPrintf("Can't load %s\n", cmdArgv(1));
    return;
  }

  e.v.frame = 0;
  const clhost = clientHostState.host;
  if (clhost !== null) clhost.cl.modelPrecache[Math.trunc(e.v.modelindex)] = m;
}

/** @see WinQuake/host_cmd.c Host_Viewframe_f */
function hostViewframeF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }
  const m = hostViewthingModel(e)!; // as C reads the empty slot

  let f = parseInt(cmdArgv(1), 10) || 0; // atoi
  if (f >= m.numframes) {
    f = m.numframes - 1;
  }

  e.v.frame = f;
}

// cl.modelPrecache[e.v.modelindex]; null with no client, which the
// commands below dereference as C dereferences the empty slot
function hostViewthingModel(e: Edict): Model | null {
  const clhost = clientHostState.host;
  return clhost !== null ?
    clhost.cl.modelPrecache[Math.trunc(e.v.modelindex)] :
    null;
}

/** @see WinQuake/host_cmd.c PrintFrameName */
function printFrameName(m: Model, frame: number): void {
  // C casts any model's extra data to aliashdr_t and reads garbage for a
  // brush or sprite model; the port's modExtradata would sysError on a
  // brush model instead, so only alias models print a name.
  if (m.type !== mod_alias) {
    return;
  }

  // C's "if (!hdr) return;" is left out: Mod_Extradata returns the data or
  // calls sysError.
  const hdr = modExtradata(m);
  const pframedesc = hdr.frames[frame];
  // always true: m.type is mod_alias, so hdr is an AliasHdr (this narrows
  // the type; a missing frame still throws here, as it did before)
  if (!("name" in pframedesc)) return;

  conPrintf("frame %i: %s\n", frame, pframedesc.name);
}

/** @see WinQuake/host_cmd.c Host_Viewnext_f */
function hostViewnextF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }
  const m = hostViewthingModel(e)!; // as C reads the empty slot

  e.v.frame = e.v.frame + 1;
  if (e.v.frame >= m.numframes) {
    e.v.frame = m.numframes - 1;
  }

  printFrameName(m, e.v.frame);
}

/** @see WinQuake/host_cmd.c Host_Viewprev_f */
function hostViewprevF() {
  const e = findViewthing();
  if (e === null) {
    return;
  }

  const m = hostViewthingModel(e)!; // as C reads the empty slot

  e.v.frame = e.v.frame - 1;
  if (e.v.frame < 0) {
    e.v.frame = 0;
  }

  printFrameName(m, e.v.frame);
}

/**
 * Deliberate addition; not in id's Quake or Ironwail. The 2021 re-release's
 * published QuakeC has `stuffcmd (self, "vibrate tactile/....bnvib")` at ten
 * sites in weapons.qc, all commented out, and no shipped progs.dat contains
 * "vibrate". The KEX executable has the command and the paks ship the .bnvib
 * files under tactile/. Registered so a mod that re-enables those lines gets
 * silence instead of "Unknown command"; it ignores its arguments.
 */
function hostVibrateF() {
}

/** @see WinQuake/host_cmd.c Host_PreSpawn_f */
function hostPreSpawnF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    conPrintf("prespawn is not valid from the console\n");
    return;
  }

  const hostClient = hostCtxClient(ctx);
  if (hostClient.spawned) {
    // id's text says "allready"; QuakeSpasm and Ironwail spell it "already"
    conPrintf("prespawn not valid -- already spawned\n");
    return;
  }

  // johnfitz/Ironwail: SV_SendClientMessages sends the signon buffers,
  // one per message, then svc_signonnum 2
  hostClient.sendsignon = PRESPAWN_SIGNONBUFS;
  hostClient.signonidx = 0;
  hostClient.particleidx = 1;
}

/** @see WinQuake/host_cmd.c Host_Spawn_f */
function hostSpawnF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    conPrintf("spawn is not valid from the console\n");
    return;
  }

  const hostClient = hostCtxClient(ctx);
  if (hostClient.spawned) {
    // id's text says "allready"; QuakeSpasm and Ironwail spell it "already"
    conPrintf("Spawn not valid -- already spawned\n");
    return;
  }

  // run the entrance script
  hostClient.knowntoqc = true; // QSS Host_Spawn_f
  if (sv.loadgame) {
    // loaded games are fully inited allready
    // if this is the last client to be connected, unpause
    sv.paused = false;
  } else {
    // set up the edict
    const ent = hostClient.edict!;

    // clear entity fields (C does: memset(&ent->v, 0, progs->entityfields * 4))
    ent.clearFields();

    // set key fields after clearing
    const colormap = prNumForEdict(ent);
    const team = (hostClient.colors & 15) + 1;
    ent.v.colormap = colormap;
    ent.v.team = team;
    ent.v.netname = edNewString(hostClient.name);

    // copy spawn parms out of the Client
    if (qcvm.prGlobalStruct) {
      for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
        qcvm.prGlobalStruct[prParmKey(i)] = hostClient.spawnParms[i];
      }

      // call the spawn function
      qcvm.prGlobalStruct.time = sv.time;
      qcvm.prGlobalStruct.self = prEdictToProg(hostState.svPlayer!);
      prExecuteProgram(qcvm.prGlobalStruct.ClientConnect);

      if (
        (sysFloatTime() -
          hostClient.netconnection!.connecttime) <=
          sv.time
      ) {
        sysPrintf("%s entered the game\n", hostClient.name);
      }

      prExecuteProgram(qcvm.prGlobalStruct.PutClientInServer);
    }
  }

  // send all current names, colors, and frag counts
  szClear(hostClient.message);

  // send time of update
  msgWriteByte(hostClient.message, svc_time);
  msgWriteFloat(hostClient.message, sv.time);

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    msgWriteByte(hostClient.message, svc_updatename);
    msgWriteByte(hostClient.message, i);
    msgWriteString(hostClient.message, client.name);
    msgWriteByte(hostClient.message, svc_updatefrags);
    msgWriteByte(hostClient.message, i);
    msgWriteShort(hostClient.message, client.oldFrags);
    msgWriteByte(hostClient.message, svc_updatecolors);
    msgWriteByte(hostClient.message, i);
    msgWriteByte(hostClient.message, client.colors);
  }

  // send all current light styles
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    msgWriteByte(hostClient.message, svc_lightstyle);
    msgWriteByte(hostClient.message, i);
    msgWriteString(hostClient.message, sv.lightstyles[i] || "");
  }

  // send some stats
  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_TOTALSECRETS);
  msgWriteLong(
    hostClient.message,
    qcvm.prGlobalStruct ? qcvm.prGlobalStruct.total_secrets : 0,
  );

  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_TOTALMONSTERS);
  msgWriteLong(
    hostClient.message,
    qcvm.prGlobalStruct ? qcvm.prGlobalStruct.total_monsters : 0,
  );

  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_SECRETS);
  msgWriteLong(
    hostClient.message,
    qcvm.prGlobalStruct ? qcvm.prGlobalStruct.found_secrets : 0,
  );

  msgWriteByte(hostClient.message, svc_updatestat);
  msgWriteByte(hostClient.message, STAT_MONSTERS);
  msgWriteLong(
    hostClient.message,
    qcvm.prGlobalStruct ? qcvm.prGlobalStruct.killed_monsters : 0,
  );

  // send a fixangle
  // Never send a roll angle, because savegames can catch the server
  // in a state where it is expecting the client to correct the angle
  // and it won't happen if the game was just loaded, so you wind up
  // with a permanent head tilt
  // Ironwail: a loaded game sends the view angles. The model's angles have
  // the pitch negated and divided by 3 (SV_ClientThink), so id's C left the
  // view pitched the wrong way after a load.
  const ent = prEdictNum(1 + svs.clients.indexOf(hostClient));
  msgWriteByte(hostClient.message, svc_setangle);
  for (let i = 0; i < 2; i++) {
    msgWriteAngle(
      hostClient.message,
      sv.loadgame ? ent.v.v_angle[i] : ent.v.angles[i],
    );
  }
  msgWriteAngle(hostClient.message, 0);

  svWriteClientdataToMessage(
    hostState.svPlayer!,
    hostClient.message,
  );

  msgWriteByte(hostClient.message, svc_signonnum);
  msgWriteByte(hostClient.message, 3);
  hostClient.sendsignon = PRESPAWN_FLUSH;
}

/** @see WinQuake/host_cmd.c Host_Begin_f */
function hostBeginF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    conPrintf("begin is not valid from the console\n");
    return;
  }

  const client = hostCtxClient(ctx);
  client.spawned = true;
  // Not in C: moves of the level before may still arrive after serverinfo,
  // and their sequences would hold back this level's, which start again at 0
  client.moveSequence = -1;
}

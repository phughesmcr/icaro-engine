// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Both realms. The page registrar: the commands with a page part. It runs the
// server's registrar (server/commands/register.ts) too, through server_port.ts.

import { CLIENT_OK, SERVER_OK } from "../../platform/trust.ts";
import { cvarFindVar, cvarRegisterVariable } from "../../console/cvar.ts";
import { cmdAddCommand } from "../../console/cmd.ts";
import { modPrint } from "../../sim/model/load.ts";
import type { HostGame } from "../../game-api/game_module.ts";
import { hostServerState } from "../server_port.ts";
import { hostSayF, hostSayTeamF, hostTellF } from "./chat.ts";
import {
  hostColorF,
  hostKickF,
  hostNameF,
  hostPauseF,
  hostPingF,
  hostRateF,
  hostServerinfoF,
  hostSetpauseF,
  hostStatusF,
} from "./client.ts";
import {
  comPathF,
  hostMapnameF,
  hostMapsF,
  hostModsF,
  hostQuitF,
  hostRandmapF,
  hostVersionF,
} from "./console_info.ts";
import { hostGameF } from "./game_switch.ts";
import { hostChangelevelF, hostMapF, hostRestartF } from "./level.ts";
import { hostConnectF, hostReconnectF } from "./connect_commands.ts";
import {
  hostFlyF,
  hostGodF,
  hostKillF,
  hostNoclipF,
  hostNotargetF,
  hostSetPosF,
} from "./cheats.ts";
import { hostLoadgameF, hostSavegameF } from "./save.ts";
import { web_autosave } from "./save_page.ts";
import { hostDemosF, hostStartdemosF, hostStopdemoF } from "./demo_loop.ts";
import {
  hostVibrateF,
  hostViewframeF,
  hostViewmodelF,
  hostViewnextF,
  hostViewprevF,
} from "./model_viewer.ts";

/**
 * Registers the host's commands, the server's (svInitCommands) and the game's
 * (svAddGameCommands) where host_cmd.c registered give.
 * @see WinQuake/host_cmd.c Host_InitCommands
 */
export function hostInitCommands(game: HostGame): void {
  if (cvarFindVar(web_autosave.name) === null) {
    cvarRegisterVariable(web_autosave);
  }
  const server = hostServerState.server;
  if (server !== null) server.initCommands();
  // CLIENT_OK below: id's list of what a client may send (sv_user.c
  // svReadClientMessage; its ban is in svClientCommandAllowed)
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
  cmdAddCommand("setpause", hostSetpauseF, CLIENT_OK);
  cmdAddCommand("say", hostSayF, CLIENT_OK);
  cmdAddCommand("say_team", hostSayTeamF, CLIENT_OK);
  cmdAddCommand("tell", hostTellF, CLIENT_OK);
  // SERVER_OK: quakec_rogue and quakec_ctf teamplay.qc: team colours
  cmdAddCommand("color", hostColorF, CLIENT_OK | SERVER_OK);
  cmdAddCommand("rate", hostRateF, CLIENT_OK);
  cmdAddCommand("serverinfo", hostServerinfoF, CLIENT_OK); // Quakespasm-Spiked
  cmdAddCommand("kill", hostKillF, CLIENT_OK);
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
  if (server !== null) server.addGameCommands(game); // Quake's give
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

  cmdAddCommand("vibrate", hostVibrateF); // 2021 re-release
}

// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Both realms. Registers the host commands.

import { CLIENT_OK, SERVER_OK } from "../../platform/trust.ts";
import { cvarFindVar, cvarRegisterVariable } from "../../console/cvar.ts";
import { cmdAddCommand } from "../../console/cmd.ts";
import { modPrint } from "../../sim/model/load.ts";
import type { GameModule } from "../../game-api/game_module.ts";
import { sv_guestcheats } from "./permissions.ts";
import {
  hostFloodprotF,
  hostFloodprotmsgF,
  hostSayF,
  hostSayTeamF,
  hostTellF,
} from "./chat.ts";
import {
  hostColorF,
  hostKickF,
  hostNameF,
  hostPauseF,
  hostPingF,
  hostRateF,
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
import {
  hostChangelevelF,
  hostMapF,
  hostRestartF,
  sv_autoload,
} from "./level.ts";
import { hostConnectF, hostReconnectF } from "./connect_commands.ts";
import {
  hostDisableCsqcF,
  hostEnableCsqcF,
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
import { hostBeginF, hostPreSpawnF, hostSpawnF } from "./signon.ts";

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

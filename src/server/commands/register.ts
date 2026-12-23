// Origin: WinQuake/host_cmd.c; QuakeSpasm Quake/host_cmd.c
// Server. Registers the commands whose whole handler is the server's, and, for
// a realm without the page registrar (host/commands/register.ts), the server's
// own handlers of the names that have a page half.

import { registerServerCommandCvars } from "../../sim/server_cvars.ts";
import { CLIENT_OK, SERVER_OK } from "../../platform/trust.ts";

import {
  cmdAddCommand,
  cmdArgc,
  cmdForwardToServer,
} from "../../console/cmd.ts";
import {
  type CmdExecutionContext,
  srcCommand,
  type XCommand,
} from "../../console/cmd_state.ts";
import type { GameModule } from "../../game-api/game_module.ts";

import { hostFloodprotF, hostFloodprotmsgF, svSay, svTellF } from "./chat.ts";
import {
  hostDisableCsqcF,
  hostEnableCsqcF,
  svFlyF,
  svGodF,
  svKillF,
  svNoclipF,
  svNotargetF,
  svSetPosF,
} from "./cheats.ts";
import {
  svActive,
  svColorF,
  svKickF,
  svNameF,
  svPauseF,
  svPingF,
  svRateF,
  svSetpauseF,
  svStatusF,
} from "./client.ts";

import { hostBeginF, hostPreSpawnF, hostSpawnF } from "./signon.ts";
import { svServerinfoF } from "../serverinfo.ts";

/** @see WinQuake/host_cmd.c Host_InitCommands */
export function svInitCommands(): void {
  registerServerCommandCvars();
  cmdAddCommand("floodprot", hostFloodprotF);
  cmdAddCommand("floodprotmsg", hostFloodprotmsgF);
  // CLIENT_OK: Quakespasm-Spiked's, sent by a client whose program takes
  // CSQC entities (csqc.ts)
  cmdAddCommand("enablecsqc", hostEnableCsqcF, CLIENT_OK);
  cmdAddCommand("disablecsqc", hostDisableCsqcF, CLIENT_OK);
  cmdAddCommand("spawn", hostSpawnF, CLIENT_OK);
  cmdAddCommand("begin", hostBeginF, CLIENT_OK);
  cmdAddCommand("prespawn", hostPreSpawnF, CLIENT_OK);
}

/**
 * The server's handlers of the names that have a page half, and the game's
 * commands (Quake's give), for a realm that runs svInitCommands without
 * hostInitCommands: a server with no client in it. Each makes its page half's
 * source and argument checks, then runs the server half. A realm with the page
 * registrar doesn't call this, so each name is registered once. The names,
 * flags and order are the page registrar's.
 *
 * The page half forwards its console's command to the server it is connected
 * to. Here there is no client to forward it, and cmdForwardToServer says so,
 * as a dedicated server's console does in C (Cmd_ForwardToServer on
 * ca_dedicated). Deliberate deviations: the page's own settings (_cl_name,
 * topcolor, bottomcolor and _cl_rate, which `name`, `color` and `rate` print or
 * set from the console) and the demo pause aren't in this realm, so `name` and `color` with
 * no argument print nothing, and `name`, `color` and `rate` from the console
 * are forwarded like the rest.
 * @see WinQuake/host_cmd.c Host_InitCommands
 */
export function svInitClientCommands(game: GameModule): void {
  cmdAddCommand("status", svStatusCmdF, CLIENT_OK);
  cmdAddCommand("name", withArgument(fromClient(svNameF)), CLIENT_OK);
  cmdAddCommand("pause", fromClient(svPauseF), CLIENT_OK);
  cmdAddCommand("setpause", fromClient(svSetpauseF), CLIENT_OK);
  cmdAddCommand("say", svSayCmdF, CLIENT_OK);
  cmdAddCommand("say_team", svSayTeamCmdF, CLIENT_OK);
  cmdAddCommand("tell", fromClient(svTellF), CLIENT_OK);
  // SERVER_OK as the page registrar's: its server may set a client's colours
  cmdAddCommand(
    "color",
    withArgument(fromClient(svColorF)),
    CLIENT_OK | SERVER_OK,
  );
  cmdAddCommand("rate", fromClient(svRateF), CLIENT_OK);
  cmdAddCommand("serverinfo", svServerinfoF, CLIENT_OK); // Quakespasm-Spiked
  cmdAddCommand("kill", fromClient(svKillF), CLIENT_OK);
  cmdAddCommand("god", fromClient(svGodF), CLIENT_OK);
  cmdAddCommand("notarget", fromClient(svNotargetF), CLIENT_OK);
  cmdAddCommand("fly", fromClient(svFlyF), CLIENT_OK);
  cmdAddCommand("noclip", fromClient(svNoclipF), CLIENT_OK);
  cmdAddCommand("setpos", fromClient(svSetPosF), CLIENT_OK);
  svAddGameCommands(game); // the game's commands: Quake's give
  cmdAddCommand("ping", fromClient(svPingF), CLIENT_OK);
  cmdAddCommand("kick", svKickCmdF, CLIENT_OK);
}

/**
 * Registers the game's commands (GameManifest.commands, Quake's give) with
 * their server halves (GameModule.commands), where Host_InitCommands
 * registered give: from the console they are forwarded, from a client they
 * run. Both registrars call it: the page's (hostInitCommands) while it runs a
 * server, and this realm's (svInitClientCommands).
 */
export function svAddGameCommands(game: GameModule): void {
  for (const name of game.manifest.commands) {
    if (!Object.hasOwn(game.commands, name)) {
      throw new Error(
        game.manifest.name + ": no server half for its command " + name,
      );
    }
    cmdAddCommand(name, fromClient(game.commands[name]), CLIENT_OK);
  }
}

/**
 * A server half that runs only for a client: the console's command is
 * forwarded, as its page half does.
 */
function fromClient(half: XCommand): XCommand {
  return (ctx) => {
    if (ctx.source === srcCommand) {
      cmdForwardToServer();
      return;
    }
    half(ctx);
  };
}

/**
 * A command that, with no argument, only prints the page's setting: `name`
 * and `color`, from a client too, before their server half runs.
 */
function withArgument(cmd: XCommand): XCommand {
  return (ctx) => {
    if (cmdArgc() === 1) return;
    cmd(ctx);
  };
}

/**
 * The console's status is the running server's; with none it is forwarded.
 * @see WinQuake/host_cmd.c Host_Status_f
 */
function svStatusCmdF(ctx: CmdExecutionContext): void {
  if (ctx.source === srcCommand && svActive() === false) {
    cmdForwardToServer();
    return;
  }
  svStatusF(ctx);
}

/**
 * The console's say is a dedicated server's: this realm has no client to
 * forward it.
 * @see WinQuake/host_cmd.c Host_Say_f
 */
function svSayCmdF(ctx: CmdExecutionContext): void {
  svSay(false, ctx);
}

/** @see WinQuake/host_cmd.c Host_Say_Team_f */
function svSayTeamCmdF(ctx: CmdExecutionContext): void {
  svSay(true, ctx);
}

/**
 * The console kicks from the running server, under the host player's name
 * (the client on this server's local connection) or, on a dedicated server,
 * as "Console" (svKickF); with no server running it is forwarded.
 * @see WinQuake/host_cmd.c Host_Kick_f
 */
function svKickCmdF(ctx: CmdExecutionContext): void {
  if (ctx.source === srcCommand && svActive() === false) {
    cmdForwardToServer();
    return;
  }
  svKickF(ctx, null);
}

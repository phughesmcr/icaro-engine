// Origin: WinQuake/host_cmd.c; QW/server/sv_user.c; QuakeSpasm Quake/host_cmd.c
// Page. A client's name, colours, rate and ping, and status, pause, kick and
// serverinfo (the server's parts are server/commands/client.ts and
// server/serverinfo.ts).

import { conPrintf } from "../../console/print.ts";
import { cvarFindVar, cvarSet, cvarSetValue } from "../../console/cvar.ts";
import {
  cmdArgc,
  cmdArgs,
  cmdArgv,
  cmdForwardToServer,
} from "../../console/cmd.ts";
import { infoPrint } from "../../console/info_string.ts";
import { SERVERINFO_CVARS } from "../../sim/serverinfo.ts";
import { clientHostState } from "../client_port.ts";
import { netDiagChoke, netDiagLoss } from "../../net/diagnostics.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import {
  hostClBottomColor,
  hostClientConnected,
  hostClName,
  hostClRate,
  hostClTopColor,
  hostDedicated,
  hostDemoPlayback,
} from "./local_view.ts";
import { hostServerCmds } from "./deps.ts";
import { localServer, localServerLink } from "../local_server.ts";
import { colorCvarValue, nameArg, rateArg } from "../../console/player_args.ts";

/** @see WinQuake/host_cmd.c Host_Status_f */
export function hostStatusF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand && !hostServerCmds.active()) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.status(ctx);
}

/** @see WinQuake/host_cmd.c Host_Name_f */
export function hostNameF(ctx: CmdExecutionContext) {
  if (cmdArgc() === 1) {
    conPrintf('"name" is "%s"\n', hostClName().string);
    return;
  }

  if (ctx.source !== srcCommand) {
    hostServerCmds.name(ctx);
    return;
  }

  // Client-side: update cvar and forward to server
  const newName = nameArg();
  if (hostClName().string === newName) {
    return;
  }

  cvarSet("_cl_name", newName);

  if (hostClientConnected()) {
    cmdForwardToServer();
  }
}

/** @see WinQuake/host_cmd.c Host_Pause_f */
export function hostPauseF(ctx: CmdExecutionContext) {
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
  hostServerCmds.pause(ctx);
}

/**
 * `setpause 0|1`: a client program's `setpause` (csqc/program.ts), which
 * sets the pause, where `pause` toggles it. A demo has none of it: its
 * pause is the player's.
 */
export function hostSetpauseF(ctx: CmdExecutionContext) {
  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.demoplayback) return;
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.setpause(ctx);
}

/** @see QW/server/sv_user.c SV_Rate_f */
export function hostRateF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) {
    hostServerCmds.rate(ctx);
    return;
  }

  if (cmdArgc() !== 2) {
    conPrintf('"rate" is "%i"\n', hostClRate().value);
    return;
  }

  cvarSetValue("_cl_rate", rateArg());
  if (hostClientConnected()) {
    cmdForwardToServer();
  }
}

/**
 * Quakespasm-Spiked's: the console's `color` sets the saved `topcolor` and
 * `bottomcolor` cvars as typed; the server clamps them. While connected the
 * client sends them, once (client/player_colors.ts), where QSS forwards the
 * command and its cvar hook sends each cvar's change as well.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Color_f
 */
export function hostColorF(ctx: CmdExecutionContext) {
  if (cmdArgc() === 1) {
    conPrintf(
      '"color" is "' + colorCvarValue(hostClTopColor().string) + " " +
        colorCvarValue(hostClBottomColor().string) + '"\n',
    );
    conPrintf("color <0-13> [0-13]\n");
    return;
  }

  if (ctx.source !== srcCommand) {
    hostServerCmds.color(ctx);
    return;
  }

  const top = cmdArgv(1);
  const bottom = cmdArgc() === 2 ? top : cmdArgv(2);
  cvarSet("topcolor", top);
  cvarSet("bottomcolor", bottom);
  if (hostClientConnected()) clientHostState.host!.sendColors();
}

/**
 * serverinfo. While connected, with no key and value, it prints the copy the
 * server sent this client (client.ts's cl.serverinfo); otherwise the server's
 * half runs, where the server is (server/serverinfo.ts svServerinfoF). A
 * serverinfo cvar is set here, as the server's half would, so that the page's
 * value, which its server mirrors, is the one set.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Serverinfo_f
 */
export function hostServerinfoF(ctx: CmdExecutionContext) {
  if (ctx.source !== srcCommand) {
    hostServerCmds.serverinfo(ctx);
    return;
  }
  if (cmdArgc() !== 3) {
    const clhost = clientHostState.host;
    if (clhost !== null && hostClientConnected()) {
      conPrintf("Serverinfo:\n");
      infoPrint(clhost.cl.serverinfo);
      return;
    }
  } else {
    const key = cmdArgv(1);
    if (key.startsWith("*")) {
      conPrintf('Refusing to set key "%s"\n', key);
      return;
    }
    if (SERVERINFO_CVARS.includes(key) && cvarFindVar(key) !== null) {
      cvarSet(key, cmdArgv(2));
      return;
    }
  }
  hostServerCmds.serverinfo(ctx);
}

/** @see WinQuake/host_cmd.c Host_Ping_f */
export function hostPingF(ctx: CmdExecutionContext) {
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
  hostServerCmds.ping(ctx);
}

/** @see WinQuake/host_cmd.c Host_Kick_f */
export function hostKickF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand && !hostServerCmds.active()) {
    // A server in a Worker takes its host's console kick over the link and
    // runs it as its console's. As a client command it would lose the host's
    // privilege, and deathmatch ignores a client's kick. The text goes as
    // typed: the kick message is cut from it.
    const link = localServer().active ? localServerLink() : null;
    if (link === null) cmdForwardToServer();
    else link.command("kick " + (cmdArgs() ?? ""));
    return;
  }
  hostServerCmds.kick(
    ctx,
    hostDedicated() ? null : hostClName().string,
  );
}

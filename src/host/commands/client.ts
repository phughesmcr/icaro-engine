// Origin: WinQuake/host_cmd.c; QW/server/sv_user.c; QuakeSpasm Quake/host_cmd.c
// Both realms. A client's name, colours, rate and ping, and status, pause and
// kick: the page halves (host*) and the server's (sv*).

import { ComParser, qAtoi } from "../../util/tokenize.ts";
import { conPrintf } from "../../console/print.ts";
import { msgWriteByte, msgWriteString } from "../../net/msg_write.ts";
import {
  SV_RATE_MAX,
  SV_RATE_MIN,
  svc_setpause,
  svc_updatecolors,
  svc_updatename,
} from "../../net/protocol/protocol_defs.ts";
import { VERSION } from "../../sim/limits.ts";
import { prGetString } from "../../vm/progs.ts";
import { edNewString } from "../../vm/edict.ts";
import {
  cvarSet,
  cvarSetValue,
  cvarVariableString,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { netState } from "../../net/globals.ts";
import {
  cmdArgc,
  cmdArgs,
  cmdArgv,
  cmdForwardToServer,
} from "../../console/cmd.ts";
import { svDropClient } from "../../server/client_drop.ts";
import {
  type Client,
  NUM_PING_TIMES,
  sv,
  svs,
  svUser,
} from "../../server/state.ts";
import { clientHostState } from "../client_port.ts";
import { netIsLocalServerSocket } from "../../net/transports.ts";
import { netDiagChoke, netDiagLoss } from "../../net/diagnostics.ts";
import { svBroadcastPrintf, svClientPrintf } from "../../server/messages.ts";
import { prGlobalStruct } from "../../vm/progs_state.ts";
import {
  type CmdExecutionContext,
  srcClient,
  srcCommand,
} from "../../console/cmd_state.ts";
import { sprintf } from "../../console/sprintf.ts";
import {
  hostClColor,
  hostClientConnected,
  hostClName,
  hostClRate,
  hostDedicated,
  hostDemoPlayback,
} from "./local_view.ts";
import { hostServerCmds } from "./deps.ts";
import { hostClientIsGuest, hostCtxClient } from "./permissions.ts";
import { hostColorFlooded, hostNameFlooded } from "./chat.ts";

/** Whether the server in this thread is running. */
export function svActive(): boolean {
  return sv.active;
}

/** @see WinQuake/host_cmd.c Host_Status_f */
export function svStatusF(ctx: CmdExecutionContext) {
  // the client that asked, null from the console
  const asker: Client | null = ctx.source === srcCommand ?
    null :
    hostCtxClient(ctx);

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

/** The name `name` asks for, as it is kept. */
function nameArg(): string {
  let newName;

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
  return newName;
}

/** @see WinQuake/host_cmd.c Host_Name_f */
export function svNameF(ctx: CmdExecutionContext) {
  const newName = nameArg();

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
export function svPauseF(ctx: CmdExecutionContext) {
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
        prGetString(svUser.svPlayer!.v.netname),
      );
    } else {
      svBroadcastPrintf(
        "%s unpaused the game\n",
        prGetString(svUser.svPlayer!.v.netname),
      );
    }

    // send notification to all clients
    msgWriteByte(sv.reliableDatagram, svc_setpause);
    msgWriteByte(sv.reliableDatagram, sv.paused);
  }
}

/** The rate `rate` asks for, clamped. */
function rateArg(): number {
  return Math.min(SV_RATE_MAX, Math.max(SV_RATE_MIN, qAtoi(cmdArgv(1))));
}

/**
 * QW's `rate` (QW/server/sv_user.c SV_Rate_f): the bytes a second the server
 * may send this player. NetQuake has no userinfo, so as with `name` and
 * `color` the client keeps it in _cl_rate, forwards it, and sends it again at
 * signon (connection.ts clSignonReply). Deviations: the clamp (server/state.ts), and
 * setting it prints nothing, as every signon would.
 * @see QW/server/sv_user.c SV_Rate_f
 */
export function svRateF(ctx: CmdExecutionContext) {
  const hostClient = hostCtxClient(ctx);
  if (cmdArgc() !== 2) {
    svClientPrintf(
      hostClient,
      "Current rate is " + hostClient.rate + "\n",
    );
    return;
  }

  hostClient.rate = rateArg();
}

/** The colours `color` asks for, as top * 16 + bottom. */
function colorArg(): number {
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

  return top * 16 + bottom;
}

/** @see WinQuake/host_cmd.c Host_Color_f */
export function svColorF(ctx: CmdExecutionContext) {
  const playercolor = colorArg();
  const bottom = playercolor & 15;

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

/** @see WinQuake/host_cmd.c Host_Ping_f */
export function svPingF(ctx: CmdExecutionContext) {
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
export function svKickF(ctx: CmdExecutionContext, consoleName: string) {
  if (ctx.source !== srcCommand) {
    if (
      prGlobalStruct().deathmatch !== 0 &&
      hostCtxClient(ctx).privileged === false
    ) {
      return;
    }
    if (hostClientIsGuest(hostCtxClient(ctx))) {
      // Icaro: a guest can't kick (see sv_guestcheats above)
      svClientPrintf(hostCtxClient(ctx), "Only the host can kick.\n");
      return;
    }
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
      who = consoleName;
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

// The page halves (docs/design/stage-4-separate-realms.md, PR 4b). The server
// half of each runs where this thread has the server.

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

/** @see WinQuake/host_cmd.c Host_Color_f */
export function hostColorF(ctx: CmdExecutionContext) {
  if (cmdArgc() === 1) {
    conPrintf(
      '"color" is "' + ((hostClColor().value | 0) >> 4) + " " +
        ((hostClColor().value | 0) & 0x0f) + '"\n',
    );
    conPrintf("color <0-13> [0-13]\n");
    return;
  }

  if (ctx.source !== srcCommand) {
    hostServerCmds.color(ctx);
    return;
  }

  cvarSetValue("_cl_color", colorArg());
  if (hostClientConnected()) {
    cmdForwardToServer();
  }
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
    cmdForwardToServer();
    return;
  }
  hostServerCmds.kick(
    ctx,
    hostDedicated() ? "Console" : hostClName().string,
  );
}

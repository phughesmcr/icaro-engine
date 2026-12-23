// Origin: WinQuake/host_cmd.c; QW/server/sv_user.c; QuakeSpasm Quake/host_cmd.c
// Server. A client's name, colours, rate and ping, and status, pause and
// kick.

import { ComParser } from "../../util/tokenize.ts";
import { conPrintf } from "../../console/print.ts";
import { msgWriteByte, msgWriteString } from "../../net/msg_write.ts";
import {
  svc_setpause,
  svc_updatecolors,
  svc_updatename,
} from "../../net/protocol/protocol_defs.ts";
import { VERSION } from "../../sim/limits.ts";
import { prGetString } from "../../vm/progs_strings.ts";
import { prGlobalStruct } from "../../vm/progs.ts";
import { edNewString } from "../../vm/edict_text.ts";
import { cvarVariableString, cvarVariableValue } from "../../console/cvar.ts";
import { netState } from "../../net/globals.ts";
import { cmdArgc, cmdArgs, cmdArgv } from "../../console/cmd.ts";
import { svDropClient } from "../client_drop.ts";
import { type Client, NUM_PING_TIMES, sv, svs, svUser } from "../state.ts";
import { netIsLocalServerSocket } from "../../net/transports.ts";
import { netRefuse, netRefuseSecret } from "../../net/driver.ts";
import { svBroadcastPrintf, svClientPrintf } from "../messages.ts";
import {
  type CmdExecutionContext,
  srcClient,
  srcCommand,
} from "../../console/cmd_state.ts";
import { sprintf } from "../../console/sprintf.ts";
import { colorArg, nameArg, rateArg } from "../../console/player_args.ts";
import { hostClientIsGuest, hostCtxClient } from "./permissions.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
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
    if (!client.active && !client.hold.held) {
      continue;
    }
    if (client.hold.held) {
      // not in C: a held player has no connection; its place is kept for
      // the seconds left (sv_holdtime)
      const left = Math.max(
        0,
        Math.ceil(client.hold.until - hostTiming.realtime),
      );
      hostStatusPrint(
        "#" + String(j + 1).padEnd(2, " ") +
          " " + client.name.substring(0, 16).padEnd(16, " ") +
          "  " + String(client.edict!.v.frags | 0).padStart(3, " ") +
          "  held, " + left + " s left\n",
        asker,
      );
      hostStatusPrint("   held\n", asker);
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

/**
 * Pauses or unpauses for `pause` (`want` null: toggles, as id's) and
 * `setpause` (sets it, and does nothing when it is so already).
 * @see WinQuake/host_cmd.c Host_Pause_f
 */
function svSetPaused(ctx: CmdExecutionContext, want: boolean | null) {
  // Icaro: a guest can't pause (see sv_guestcheats above); id's C lets anyone
  const hostClient = hostCtxClient(ctx);
  if (hostClientIsGuest(hostClient)) {
    svClientPrintf(hostClient, "Only the host can pause.\n");
    return;
  }
  if (want === sv.paused) return;

  if (cvarVariableValue("pausable") === 0) {
    svClientPrintf(hostClient, "Pause not allowed.\n");
  } else {
    sv.paused = want ?? !sv.paused; // C: sv.paused ^= 1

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
    msgWriteByte(sv.reliableDatagram, sv.paused ? 1 : 0);
  }
}

/** @see WinQuake/host_cmd.c Host_Pause_f */
export function svPauseF(ctx: CmdExecutionContext) {
  svSetPaused(ctx, null);
}

/**
 * `setpause 0|1`: Icaro's, for a client program's `setpause` (#531, which
 * DarkPlaces' and FTEQW's server programs have too), because `pause` only
 * toggles and one command lost or sent twice swaps the two states.
 * @see DarkPlaces svvm_cmds.c VM_SV_setpause
 */
export function svSetpauseF(ctx: CmdExecutionContext) {
  const arg = cmdArgv(1);
  if (cmdArgc() !== 2 || (arg !== "0" && arg !== "1")) {
    svClientPrintf(hostCtxClient(ctx), "usage: setpause <0|1>\n");
    return;
  }
  svSetPaused(ctx, arg === "1");
}

/**
 * QW's `rate` (QW/server/sv_user.c SV_Rate_f): the bytes a second the server
 * may send this player. NetQuake has no userinfo, so as with `name` and
 * `color` the client keeps it in _cl_rate, forwards it, and sends it again at
 * signon (connection.ts clSignonReply). Deviations: the clamp (rateArg in console/player_args.ts, with its limits in
 * protocol_defs.ts), and
 * setting it prints nothing, as every signon would.
 * @see QW/server/sv_user.c SV_Rate_f
 */
export function svRateF(ctx: CmdExecutionContext) {
  const hostClient = hostCtxClient(ctx);
  if (cmdArgc() !== 2) {
    svClientPrintf(
      hostClient,
      "Current rate is " + hostClient.rate.bytesPerSec + "\n",
    );
    return;
  }

  hostClient.rate.bytesPerSec = rateArg();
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

/** A client `kick` reaches: connected, or held (not in C) */
function svKickable(client: Client | null | undefined): boolean {
  return client != null && (client.active || client.hold.held);
}

/** @see WinQuake/host_cmd.c Host_Kick_f */
export function svKickF(
  ctx: CmdExecutionContext,
  consoleName: string | null,
) {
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
    if (!svKickable(svs.clients[i])) return;
    target = svs.clients[i];
    byNumber = true;
  } else {
    for (i = 0; i < svs.maxclients; i++) {
      target = svs.clients[i];
      if (!svKickable(target)) continue;
      if (target!.name.toLowerCase() === cmdArgv(1).toLowerCase()) break;
    }
  }

  if (i < svs.maxclients) {
    let who;
    if (ctx.source === srcCommand) {
      // With no client on the server's thread, a server in a Worker names its
      // console by the host player's slot; a dedicated server has none
      who = consoleName ??
        svs.clients.find((c) =>
          c?.active === true && netIsLocalServerSocket(c.netconnection)
        )?.name ??
        "Console";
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

    if (target!.hold.held) {
      // nothing to tell: its connection is gone
    } else if (message != null) {
      svClientPrintf(
        target!,
        "%s",
        "Kicked by " + who + ": " + message + "\n",
      );
    } else {
      svClientPrintf(target!, "%s", "Kicked by " + who + "\n");
    }

    // Web addition: C's kick only drops
    netRefuse(target!.netconnection); // null for a held player: no one to tell
    // a held player has no connection to refuse: keep out its secret
    if (target!.hold.held) netRefuseSecret(target!.hold.secret);
    svDropClient(target!, false, "kicked");
  }
}

// The page halves. The server
// half of each runs where this thread has the server.

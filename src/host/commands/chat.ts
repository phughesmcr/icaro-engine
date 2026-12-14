// Origin: WinQuake/host_cmd.c; QW/server/sv_user.c; QW/server/sv_ccmds.c; QW/server/sv_main.c; Ironwail Quake/host_cmd.c
// Both realms. say, say_team, tell and flood control: the page halves (host*)
// and the server's (sv*).

import { sysPrintf } from "../../platform/sys.ts";
import { conPrintf } from "../../console/print.ts";
import { cvarVariableValue } from "../../console/cvar.ts";
import { netState } from "../../net/globals.ts";
import {
  cmdArgc,
  cmdArgs,
  cmdArgv,
  cmdForwardToServer,
} from "../../console/cmd.ts";
import { type Client, sv, svs } from "../../server/state.ts";
import { MAXCMDLINE } from "../../console/keys/tables.ts";
import { hostname } from "../../net/socket.ts";
import { svClientPrintf } from "../../server/messages.ts";
import {
  type CmdExecutionContext,
  srcCommand,
} from "../../console/cmd_state.ts";
import { hostDedicated } from "./local_view.ts";
import { hostServerCmds } from "./deps.ts";
import { hostClientIsGuest, hostCtxClient } from "./permissions.ts";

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
export function hostFloodprotF() {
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
export function hostFloodprotmsgF() {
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
export function svSay(teamonly: boolean, ctx: CmdExecutionContext): void {
  // only a dedicated console's say reaches the server half as srcCommand
  const fromServer = ctx.source === srcCommand;
  if (fromServer) teamonly = false;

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
export function hostSayF(ctx: CmdExecutionContext) {
  hostSay(false, ctx);
}

/** @see WinQuake/host_cmd.c Host_Say_Team_f */
export function hostSayTeamF(ctx: CmdExecutionContext) {
  hostSay(true, ctx);
}

/** @see WinQuake/host_cmd.c Host_Tell_f */
export function svTellF(ctx: CmdExecutionContext) {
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

// The page halves (docs/design/stage-4-separate-realms.md, PR 4b)

/** @see WinQuake/host_cmd.c Host_Say */
function hostSay(teamonly: boolean, ctx: CmdExecutionContext): void {
  if (ctx.source === srcCommand && !hostDedicated()) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.say(teamonly, ctx);
}

/** @see WinQuake/host_cmd.c Host_Tell_f */
export function hostTellF(ctx: CmdExecutionContext) {
  if (ctx.source === srcCommand) {
    cmdForwardToServer();
    return;
  }
  hostServerCmds.tell(ctx);
}

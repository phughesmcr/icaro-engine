// Origin: Icaro; WinQuake/net_main.c; WinQuake/net_dgrm.c
// The net console commands, the server list search and the net clock.

import { sysFloatTime } from "../platform/sys.ts";
import { conPrintf } from "../console/print.ts";
import { qAtoi } from "../util/tokenize.ts";
import { netPort } from "./framing.ts";
import { cbufAddText, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { cvarSet } from "../console/cvar.ts";
import { hostcache, netCounts, netDrivers } from "./socket.ts";
import { netState } from "./globals.ts";
import {
  localServer,
  localServerForward,
  localServerLink,
} from "../host/local_server.ts";

let slistStartTime = 0;

let slistLastShown = 0;

// When netPoll next runs slistSend and slistPoll (C: PollProcedures, which
// its UDP, IPX and modem code schedules too)
export let slistSendTime = Infinity;

export let slistPollTime = Infinity;

/** @see WinQuake/net_main.c SetNetTime */
export function setNetTime(): number {
  netState.netTime = sysFloatTime();
  return netState.netTime;
}

// net_main.c's static `listening` is netState.listening (globals.ts).

/** @see WinQuake/net_main.c NET_Listen_f */
export function netListenF() {
  if (cmdArgc() !== 2) {
    conPrintf('"listen" is "' + (netState.listening ? 1 : 0) + '"\n');
    return;
  }

  netState.listening = qAtoi(cmdArgv(1)) ? true : false;

  // Web-only: a server in a Worker listens there too. Here, the page's
  // WebRTC driver answers a room's joiners and relays them to it.
  if (localServerLink() !== null) localServerForward();

  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (netDrivers[i].initialized === false) {
      continue;
    }
    netDrivers[i].listen(netState.listening);
  }
}

/** @see WinQuake/net_main.c MaxPlayers_f */
export function maxPlayersF() {
  // Web-only: a server in a Worker takes it, and listens there by the rule
  // below. The page listens by it too, for its WebRTC driver to answer the
  // room's joiners; the Worker's server, which checks the number, decides.
  if (localServerLink() !== null) {
    localServerForward();
    if (cmdArgc() !== 2 || localServer().active === true) return;
    const n = qAtoi(cmdArgv(1));
    if (n <= 1 && netState.listening) cbufAddText("listen 0\n");
    if (n > 1 && !netState.listening) cbufAddText("listen 1\n");
    return;
  }

  const { sv, svs } = netPort;
  if (sv === null || svs === null) return;
  if (cmdArgc() !== 2) {
    conPrintf('"maxplayers" is "' + svs.maxclients + '"\n');
    return;
  }

  if (sv.active) {
    conPrintf("maxplayers can not be changed while a server is running.\n");
    return;
  }

  let n = qAtoi(cmdArgv(1));
  if (n < 1) {
    n = 1;
  }
  if (n > svs.maxclientslimit) {
    n = svs.maxclientslimit;
    conPrintf('"maxplayers" set to "' + n + '"\n');
  }

  if ((n === 1) && netState.listening) {
    cbufAddText("listen 0\n");
  }

  if ((n > 1) && (!netState.listening)) {
    cbufAddText("listen 1\n");
  }

  svs.maxclients = n;
  if (n === 1) {
    cvarSet("deathmatch", "0");
  } else {
    cvarSet("deathmatch", "1");
  }
}

/** @see WinQuake/net_main.c NET_Port_f */
export function netPortF() {
  if (cmdArgc() !== 2) {
    conPrintf('"port" is "' + netState.netHostPort + '"\n');
    return;
  }

  const n = qAtoi(cmdArgv(1));
  if (n < 1 || n > 65534) {
    conPrintf("Bad value, must be between 1 and 65534\n");
    return;
  }

  netState.defaultNetHostPort = n;
  netState.netHostPort = n;

  if (netState.listening) {
    // force a change to the new port
    cbufAddText("listen 0\n");
    cbufAddText("listen 1\n");
  }
}

/** @see WinQuake/net_main.c PrintSlistHeader */
function printSlistHeader() {
  conPrintf("Server          Map             Users\n");
  conPrintf("--------------- --------------- -----\n");
  slistLastShown = 0;
}

/** @see WinQuake/net_main.c PrintSlist */
function printSlist() {
  const count = netState.hostCacheCount;
  for (let n = slistLastShown; n < count; n++) {
    if (hostcache[n].maxusers) {
      conPrintf(
        "%-15.15s %-15.15s %2u/%2u\n",
        hostcache[n].name,
        hostcache[n].map,
        hostcache[n].users,
        hostcache[n].maxusers,
      );
    } else {
      conPrintf(
        "%-15.15s %-15.15s\n",
        hostcache[n].name,
        hostcache[n].map,
      );
    }
  }

  slistLastShown = netState.hostCacheCount;
}

/** @see WinQuake/net_main.c PrintSlistTrailer */
function printSlistTrailer() {
  if (netState.hostCacheCount) {
    conPrintf("== end list ==\n\n");
  } else {
    conPrintf("No Quake servers found.\n\n");
  }
}

/** @see WinQuake/net_main.c NET_Slist_f */
export function netSlistF(): void {
  if (netState.slistInProgress) {
    return;
  }

  if (!netState.slistSilent) {
    conPrintf("Looking for Quake servers...\n");
    printSlistHeader();
  }

  netState.slistInProgress = true;
  slistStartTime = sysFloatTime();

  slistSendTime = slistStartTime;
  slistPollTime = slistStartTime + 0.1;

  netState.hostCacheCount = 0;
}

/** @see WinQuake/net_main.c Slist_Send */
export function slistSend() {
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (!netState.slistLocal && i === 0) {
      continue;
    }
    if (netDrivers[i].initialized === false) {
      continue;
    }
    netDrivers[i].searchForHosts(true);
  }

  const time = sysFloatTime();
  slistSendTime = time - slistStartTime < 0.5 ? time + 0.75 : Infinity;
}

/** @see WinQuake/net_main.c Slist_Poll */
export function slistPoll() {
  const numdrivers = netState.netNumDrivers;
  for (let i = 0; i < numdrivers; i++) {
    if (!netState.slistLocal && i === 0) {
      continue;
    }
    if (netDrivers[i].initialized === false) {
      continue;
    }
    netDrivers[i].searchForHosts(false);
  }

  if (!netState.slistSilent) {
    printSlist();
  }

  const time = sysFloatTime();
  if (time - slistStartTime < 1.5) {
    slistPollTime = time + 0.1;
    return;
  }
  slistPollTime = Infinity;

  if (!netState.slistSilent) {
    printSlistTrailer();
  }
  netState.slistInProgress = false;
  netState.slistSilent = false;
  netState.slistLocal = true;
}

/**
 * net_dgrm.c's NET_Stats_f, for the counters this port has: it has no
 * datagram driver, so no packet counts and no per-socket report.
 * @see WinQuake/net_dgrm.c NET_Stats_f
 */
export function netStatsF(): void {
  const c = netCounts;
  conPrintf("unreliable messages sent   = %i\n", c.unreliableMessagesSent);
  conPrintf("unreliable messages recv   = %i\n", c.unreliableMessagesReceived);
  conPrintf("reliable messages sent     = %i\n", c.messagesSent);
  conPrintf("reliable messages received = %i\n", c.messagesReceived);
  conPrintf("fake loss dropped sent     = %i\n", c.fakeDroppedSent);
  conPrintf("fake loss dropped recv     = %i\n", c.fakeDroppedReceived);
}

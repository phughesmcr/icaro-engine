// Origin: Icaro; WinQuake/net_main.c; WinQuake/net_dgrm.c
// The net console commands, the lobby room list (slist) and the net clock.

import { sysFloatTime } from "../platform/sys.ts";
import { netLobbyServer, netQueryRooms, netUnconfirmedLobby } from "./rooms.ts";
import { netPrintable, type NetRoom, netValidRooms } from "./room_list.ts";
import { conPrintf } from "../console/print.ts";
import { qAtoi } from "../util/tokenize.ts";
import { cbufAddText, cmdArgc, cmdArgv } from "../console/cmd.ts";
import { cvarSet } from "../console/cvar.ts";
import { netCounts, netDrivers } from "./socket.ts";
import { netState } from "./globals.ts";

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
  netState.forwardToLocalServer();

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
  if (netState.forwardToLocalServer()) {
    if (cmdArgc() !== 2 || netState.localServerActive() === true) return;
    const n = qAtoi(cmdArgv(1));
    if (n <= 1 && netState.listening) cbufAddText("listen 0\n");
    if (n > 1 && !netState.listening) cbufAddText("listen 1\n");
    return;
  }

  const { sv, svs } = netState;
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

// `slist` lists the rooms the lobby lists, the ones the Join Game menu shows.
// Names, maps and codes come from other players: netPrintable keeps them to
// printable ASCII before they reach the console.
const SLIST_NAME = 15;
const SLIST_MAP = 15;
const SLIST_CODE = 8;
const SLIST_ERROR = 60;

/** Whether a lobby query is out, so a second `slist` waits for it */
let slistAsking = false;

function printSlistHeader(): void {
  conPrintf("Room            Map             Users Code\n");
  conPrintf("--------------- --------------- ----- --------\n");
}

function printSlist(rooms: readonly NetRoom[]): void {
  for (const room of rooms) {
    conPrintf(
      "%-15.15s %-15.15s %2d/%2d %s\n",
      netPrintable(room.name, SLIST_NAME),
      netPrintable(room.map, SLIST_MAP),
      Math.trunc(room.playerCount),
      Math.trunc(room.maxPlayers),
      netPrintable(room.id, SLIST_CODE),
    );
  }
}

/**
 * Deviation: C's NET_Slist_f broadcast to every driver and polled for answers.
 * No driver here can find a server that way, so `slist` asks the lobby
 * for its rooms (as the Join Game menu does) and prints them. With no lobby (a
 * headless or dedicated build, a page without one, or a ?server= lobby not yet
 * accepted) it says so. A room's name, map and code are untrusted text.
 * @see WinQuake/net_main.c NET_Slist_f
 */
export function netSlistF(): void {
  if (slistAsking) return;

  const lobby = netLobbyServer();
  if (lobby === null) {
    conPrintf(
      netUnconfirmedLobby() !== null ?
        "The page's lobby has not been accepted yet: no rooms to list.\n" :
        "No lobby configured: no rooms to list.\n",
    );
    return;
  }

  conPrintf("Asking the lobby for rooms...\n");
  slistAsking = true;
  netQueryRooms(lobby).then((reply) => {
    if (reply.publicRooms === false) {
      conPrintf("This lobby doesn't list rooms.\n");
      return;
    }
    const rooms = netValidRooms(reply.rooms);
    printSlistHeader();
    printSlist(rooms);
    conPrintf(
      rooms.length !== 0 ? "== end list ==\n\n" : "No rooms found.\n\n",
    );
  }, (error) => {
    conPrintf(
      "Room fetch error: %s\n",
      netPrintable(error instanceof Error ? error.message : "", SLIST_ERROR),
    );
  }).finally(() => {
    slistAsking = false;
  });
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

// Origin: WinQuake/host.c; WinQuake/sv_main.c
// Dropping a client, and what is kept for a level change.

import { sysPrintf } from "../platform/sys.ts";
import { joinLog } from "../platform/join_log.ts";
import {
  msgWriteByte,
  msgWriteChar,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_write.ts";
import {
  svc_disconnect,
  svc_stufftext,
  svc_updatefrags,
  svc_updatename,
} from "../net/protocol/protocol_defs.ts";
import { Client, NUM_SPAWN_PARMS, svs } from "./state.ts";
import {
  netCanSendMessage,
  netClose,
  netSendMessage,
  netSendToAll,
  netSendUnreliableMessage,
} from "../net/driver.ts";
import { netState } from "../net/globals.ts";
import { szClear } from "../net/sizebuf.ts";
import { prEdictToProg } from "../vm/progs.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prParmKey } from "../vm/progdefs.ts";
import { prGlobalStruct } from "../vm/progs_state.ts";
import { svSetEcValid } from "./candidates.ts";
import { svMainDeps } from "./server_init.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { sv_holdtime, sv_holdtime_closed } from "../sim/server_cvars.ts";
import { NET_LOST_TIMEOUT } from "../net/framing.ts";

// Cached buffers for svSendReconnect (avoid per-call allocations)
const _sendReconnectBuf = new Uint8Array(128);

const _sendReconnectMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _sendReconnectBuf,
  maxsize: 128,
  cursize: 0,
};

/** joinLog's detail for client: the name it has sent, or "" before that. */
export function svPlayerDetail(client: Client): string {
  return client.name === "" || client.name === "unconnected" ?
    "" :
    'player "' + client.name + '"';
}

/**
 * Called when the player is getting totally kicked off the host
 * if (crash = true), don't bother sending signoffs
 *
 * reason (not in C) is fixed text for the log, which says why a client that
 * isn't in the game yet was dropped. Left out, it is why its connection was
 * lost.
 * @see WinQuake/host.c SV_DropClient
 */
export function svDropClient(
  client: Client,
  crash: boolean,
  reason = "",
  hold: boolean | "silent" = false,
): void {
  // A lost connection holds the place instead (svHoldClient)
  if (hold !== false && svHoldClient(client, false, hold === "silent")) return;

  // Get the client index for notifications
  const clientnum = svs.clients.indexOf(client);

  if (!crash && client.netconnection !== null) {
    // send any final messages (only if connection didn't crash)
    if (netCanSendMessage(client.netconnection)) {
      msgWriteByte(client.message, svc_disconnect);
      netSendMessage(client.netconnection, client.message);
    }
  }

  // Always call ClientDisconnect to clean up the entity
  // (original Quake skipped this on crash, but that leaves bodies solid/killable)
  // One lost between spawn and begin has a body in the level too: knowntoqc
  // is DarkPlaces' clientconnectcalled. A rejoining one's body never left it.
  // Neither is true of one the new level hasn't spawned, or whose
  // ClientConnect never ran.
  // @see darkplaces sv_main.c SV_DropClient
  if (
    client.edict != null &&
    (client.spawned || client.knowntoqc || client.rejoining)
  ) {
    // call the prog function for removing a client
    // this will set the body to a dead frame, among other things
    const saveSelf = prGlobalStruct().self;
    prGlobalStruct().self = prEdictToProg(client.edict);
    prExecuteProgram(prGlobalStruct().ClientDisconnect);
    prGlobalStruct().self = saveSelf;
    svSetEcValid(false); // QuakeC may have changed any entity; rebuilt per client until the frame ends
  }

  // WinQuake host.c SV_DropClient: Sys_Printf, not the game console. C has it
  // in the !crash block with ClientDisconnect, which the port also runs for a
  // crash, so a server's log has every dropped client. Deviation: one that
  // isn't in the game yet gets a line with its address and the reason instead
  const sock = client.netconnection;
  if (client.spawned || sock === null) {
    sysPrintf(
      client.held ?
        "Client %s removed (its hold ran out)\n" :
        "Client %s removed\n",
      client.name,
    );
  } else {
    joinLog(
      "Join dropped",
      sock.address,
      reason !== "" ?
        reason :
        sock.lostReason !== "" ?
        sock.lostReason :
        "connection lost",
      svPlayerDetail(client),
    );
  }

  // break the net connection
  if (client.netconnection != null) {
    netClose(client.netconnection);
    client.netconnection = null;
  }

  // free the client (the body stays around)
  client.active = false;
  client.name = "";
  client.oldFrags = -999999;
  client.spawned = false;
  client.knowntoqc = false;
  client.rejoining = false;
  // the secret goes with the slot: a kicked player can't come back with it
  if (client.held === false) netState.netActiveConnections--;
  client.resumeSecret = null;
  client.held = false;
  client.heldUntil = 0;
  client.heldSince = 0;
  client.heldInLevel = false;

  // send notification to all clients
  for (let i = 0; i < svs.maxclients; i++) {
    const other = svs.clients[i];
    if (!other.active) {
      continue;
    }

    msgWriteByte(other.message, svc_updatename);
    msgWriteByte(other.message, clientnum);
    msgWriteString(other.message, "");

    msgWriteByte(other.message, svc_updatefrags);
    msgWriteByte(other.message, clientnum);
    msgWriteShort(other.message, 0);

    // Deviation (Quake Info Pool bug #17): id's SV_DropClient and QuakeSpasm
    // send svc_updatecolors 0 here, and QW's broadcasts an emptied userinfo.
    // Either turns the leaver's corpses grey, since a corpse wears the
    // colours of the slot its colormap names (mesh.ts). They stay in
    // client.colors, which the signon of a later client reads. The next
    // player in the slot brings their own colours, and the corpses follow:
    // a colormap names a slot, not a player.
  }
}

/**
 * Not in id's. Holds the place of a spawned player whose connection is lost
 * (a timeout, a closed transport), for sv_holdtime seconds: the socket is
 * closed and the slot stops being active, but the edict stays in the level as
 * the progs left it, solid and shootable, and ClientDisconnect runs only when
 * svDropClient frees it. Frozen where it stood, as any silent client is here
 * (a player moves only by the moves it sends). True if held; false when it
 * can't be (no hold time, never spawned, no secret, the local client), and
 * the caller drops it.
 * @see FTEQW engine/server/sv_main.c SV_DropClient cs_zombie
 */
export function svHoldClient(
  client: Client,
  force = false,
  silent = false,
): boolean {
  const sock = client.netconnection;
  if (
    client.active === false ||
    (client.spawned === false && client.rejoining === false &&
      client.knowntoqc === false && client.enteredGame === false) ||
    client.resumeSecret === null || client.edict === null || sock === null ||
    sock.address === "LOCAL"
  ) {
    return false;
  }
  // a transport that closed is held for sv_holdtime_closed, one that went
  // silent (a timeout, a send that failed) for sv_holdtime
  // (a send that fails on a transport that closed already says so)
  const quiet = sock.lostReason !== "" ?
    sock.lostReason === NET_LOST_TIMEOUT :
    silent;
  const time = quiet ? sv_holdtime.value : sv_holdtime_closed.value;
  if (force === false && time <= 0) return false;
  sysPrintf("Client %s lost; holding its place\n", client.name);
  if (force) {
    // taken over while its connection is still open (a duplicated tab, a
    // retry): tell it to leave, so that it doesn't retry for the place. With
    // a reliable message still in flight, an unreliable one gets it out.
    if (netCanSendMessage(sock)) {
      msgWriteByte(client.message, svc_disconnect);
      netSendMessage(sock, client.message);
    } else {
      szClear(client.datagram);
      msgWriteByte(client.datagram, svc_disconnect);
      netSendUnreliableMessage(sock, client.datagram);
    }
  }
  netClose(sock);
  client.netconnection = null;
  netState.netActiveConnections--;
  client.active = false;
  client.held = true;
  // signing on to a level its player was spawned in the one before: it's
  // not in this one, and joins it with its parms
  client.heldInLevel = client.spawned || client.rejoining || client.knowntoqc;
  client.heldSince = hostTiming.realtime;
  client.heldUntil = hostTiming.realtime + Math.max(time, 0);
  client.dropasap = false;
  // it sends no moves now: what it was doing stops, as a client's does when
  // svRunClients finds it unspawned
  if (client.cmd !== null && client.cmd !== undefined) {
    client.cmd.forwardmove = 0;
    client.cmd.sidemove = 0;
    client.cmd.upmove = 0;
  }
  if (client.lastcmd !== null && client.lastcmd !== undefined) {
    client.lastcmd.forwardmove = 0;
    client.lastcmd.sidemove = 0;
    client.lastcmd.upmove = 0;
  }
  client.edict.v.button0 = 0;
  client.edict.v.button2 = 0;
  client.edict.v.impulse = 0;
  szClear(client.message);
  szClear(client.datagram);
  return true;
}

/** Frees every held client whose time has run out; the normal drop. */
export function svExpireHeldClients(): void {
  for (let i = 0; i < svs.clients.length; i++) {
    const client = svs.clients[i];
    if (client.held && hostTiming.realtime >= client.heldUntil) {
      svDropClient(client, true);
    }
  }
}

/** True if a and b are the same bytes, in time that doesn't depend on them. */
export function svSecretsEqual(
  a: Uint8Array | null,
  b: Uint8Array | null,
): boolean {
  if (a === null || b === null || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * Tell all the clients that the server is changing levels
 * @see WinQuake/sv_main.c SV_SendReconnect
 */
export function svSendReconnect() {
  // Use cached buffer instead of allocating per-call
  _sendReconnectMsg.cursize = 0;

  msgWriteChar(_sendReconnectMsg, svc_stufftext);
  msgWriteString(_sendReconnectMsg, "reconnect\n");
  netSendToAll(_sendReconnectMsg);

  // sv_main.c: run now, not queued, so the local client draws the loading
  // plaque while still signed on, before hostClearMemory resets signon. C runs
  // the "reconnect" command, which here may also ask for the level (svReconnect)
  if (svMainDeps.dedicated() === false) svMainDeps.hostExpectSignon();
}

/**
 * Grabs the current state of each client for saving across the
 * transition to another level
 * @see WinQuake/sv_main.c SV_SaveSpawnparms
 */
export function svSaveSpawnparms() {
  svs.serverflags = prGlobalStruct().serverflags;

  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    // a held player keeps its parms for the new level too
    if (!client.active && !(client.held && client.heldInLevel)) {
      continue;
    }

    // call the progs to get default spawn parms for the new client
    prGlobalStruct().self = prEdictToProg(client.edict!);
    prExecuteProgram(prGlobalStruct().SetChangeParms);
    for (let j = 0; j < NUM_SPAWN_PARMS; j++) {
      client.spawnParms[j] = prGlobalStruct()[prParmKey(j)];
    }
  }
}

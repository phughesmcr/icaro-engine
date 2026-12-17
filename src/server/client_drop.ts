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
} from "../net/driver.ts";
import { netState } from "../net/globals.ts";
import { prEdictToProg } from "../vm/progs.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prParmKey } from "../vm/progdefs.ts";
import { prGlobalStruct } from "../vm/progs_state.ts";
import { svSetEcValid } from "./candidates.ts";
import { svMainDeps } from "./server_init.ts";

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
): void {
  // Get the client index for notifications
  const clientnum = svs.clients.indexOf(client);

  if (!crash) {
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
    sysPrintf("Client %s removed\n", client.name);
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

  netState.netActiveConnections--;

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
 * Tell all the clients that the server is changing levels
 * @see WinQuake/sv_main.c SV_SendReconnect
 */
export function svSendReconnect() {
  // Use cached buffer instead of allocating per-call
  _sendReconnectMsg.cursize = 0;

  msgWriteChar(_sendReconnectMsg, svc_stufftext);
  msgWriteString(_sendReconnectMsg, "reconnect\n");
  netSendToAll(_sendReconnectMsg, 5);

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
    if (!client.active) {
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

// Origin: WinQuake/sv_main.c; Ironwail Quake/sv_main.c; QW/server/sv_user.c
// A connecting client: serverinfo, movevars and new connections.

import {
  svDropClient,
  svExpireHeldClients,
  svHoldClient,
} from "./client_drop.ts";
import { svTeleportReset } from "./teleport.ts";
import { netSecretsEqual, type SizeBufLike } from "../net/framing.ts";
import { createMovevars, type Movevars } from "../sim/pmove/pmove_state.ts";
import { svPlayerGravity } from "./pmove_driver.ts";
import { conDPrintf } from "../console/print.ts";
import {
  msgWriteByte,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_write.ts";
import { szClear } from "../net/sizebuf.ts";
import {
  MAX_DATAGRAM,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_SOUNDS,
} from "../sim/limits.ts";
import {
  GAME_COOP,
  GAME_DEATHMATCH,
  ICARO_HELLO_MARKER,
  ICARO_REVISION,
  PROTOCOL_ICARO,
  svc_cdtrack,
  svc_print,
  svc_serverinfo,
  svc_setview,
  svc_signonnum,
  svc_stufftext,
} from "../net/protocol/protocol_defs.ts";
import {
  Client,
  CSDOWNLOAD_NONE,
  NUM_SPAWN_PARMS,
  PRESPAWN_DONE,
  PRESPAWN_FLUSH,
  sv,
  svs,
} from "./state.ts";
import { coop, deathmatch } from "../sim/rules_cvars.ts";
import { netCheckNewConnections, netClose } from "../net/driver.ts";
import { joinLog } from "../platform/join_log.ts";
import { netState } from "../net/globals.ts";
import { prEdictNum } from "../vm/edict_mem.ts";
import { prExtfuncs } from "../vm/progs_init.ts";
import { prGetString } from "../vm/progs_strings.ts";
import { prGlobalStruct, qcvm } from "../vm/progs.ts";
import { svCsqcReset } from "./csqc.ts";
import { svWriteFullServerinfo } from "./serverinfo.ts";
import {
  svFillMovevars,
  svMovefixMask,
  svPredictedWaterdrag,
} from "./movevars.ts";
import { sv_gravity, sv_maxvelocity } from "../sim/phys_cvars.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prParmKey } from "../vm/progdefs.ts";

import { svGame } from "./server_init.ts";
import {
  pm_bunnyspeedcap,
  sv_accelerate,
  sv_altnoclip,
  sv_edgefriction,
  sv_friction,
  sv_maxspeed,
  sv_stopspeed,
  sv_waterfriction,
} from "../sim/server_cvars.ts";

// CLIENT SPAWNING

/**
 * Sends the first message from the server to a connected client.
 * This will be sent on the initial connection and upon each server load.
 * @see WinQuake/sv_main.c SV_SendServerinfo
 */
export function svSendServerinfo(client: Client): void {
  msgWriteByte(client.message, svc_print);
  const message = "\x02\nVERSION 1.09 SERVER (" + qcvm.prCrc + " CRC)";
  msgWriteString(client.message, message);

  // the client restarts its move sequences with the level
  client.move.sequence = -1;
  // and no snapshot of the old level is a base: it refuses a delta from one
  client.deltaSequence = -1;
  // and a clc_delta that was sent before this, for a snapshot sent before it,
  // is for the old level's (svReadClientMessage)
  client.levelSequence = client.outgoingSequence;
  // and its turns of the view
  svTeleportReset(client);
  // and its snapshots: sv.time starts again
  client.antilag.ackTime = -1;
  // and its player runs with the frame until its first move of the level
  client.move.runs = false;
  // and its budget: the last level's bytes are long gone
  client.rate.cleartime = 0;
  client.rate.chokecount = 0;
  // and a program it was being sent is for the old level's identity
  client.csqc.downloadPos = CSDOWNLOAD_NONE;

  msgWriteByte(client.message, svc_serverinfo);
  msgWriteLong(client.message, PROTOCOL_ICARO); // C: PROTOCOL_VERSION (see protocol.ts)
  // Not in C: the versioned hello (protocol.ts). A client from before it
  // reads the marker as maxclients and stops with "Bad maxclients (0)".
  msgWriteByte(client.message, ICARO_HELLO_MARKER);
  msgWriteShort(client.message, ICARO_REVISION);
  // The game module's profile id. With no module installed (only unit tests;
  // hostInit and game_server.ts install one) the id is deliberately "": the
  // engine names no game, and a client expects "" only when it has none too.
  const game = svGame.module;
  msgWriteString(client.message, game !== null ? game.manifest.protocolId : "");
  // the csprogs.dat this level was spawned with: hash, then size
  msgWriteLong(client.message, sv.csprogsHash);
  msgWriteLong(client.message, sv.csprogsSize);
  msgWriteByte(client.message, svs.maxclients);

  if (!coop.value && deathmatch.value) {
    msgWriteByte(client.message, GAME_DEATHMATCH);
  } else {
    msgWriteByte(client.message, GAME_COOP);
  }

  // world message
  const worldEdict = sv.edicts![0];
  msgWriteString(
    client.message,
    worldEdict && worldEdict.v ? prGetString(worldEdict.v.message) : "",
  );

  // model precache list
  for (let i = 1; i < MAX_MODELS && sv.modelPrecache[i]; i++) {
    msgWriteString(client.message, sv.modelPrecache[i]);
  }
  msgWriteByte(client.message, 0);

  // sound precache list
  for (let i = 1; i < MAX_SOUNDS && sv.soundPrecache[i]; i++) {
    msgWriteString(client.message, sv.soundPrecache[i]);
  }
  msgWriteByte(client.message, 0);

  svWriteFullServerinfo(client.message); // Quakespasm-Spiked

  // send music
  msgWriteByte(client.message, svc_cdtrack);
  msgWriteByte(client.message, sv.edicts![0].v.sounds);
  msgWriteByte(client.message, sv.edicts![0].v.sounds);

  // set view
  msgWriteByte(client.message, svc_setview);
  const clientnum = svs.clients.indexOf(client);
  msgWriteShort(client.message, clientnum + 1);

  // send movevars for client-side prediction (matches QW sv_user.c:98-108)
  svWriteMovevars(client.message);
  client.pmove.entgravitySent = 1;

  msgWriteByte(client.message, svc_signonnum);
  msgWriteByte(client.message, 1);

  client.pmove.onladder = false;
  client.sendsignon = PRESPAWN_FLUSH;
  client.signon.owed = true;
  client.signon.stage = 0;
  client.signon.serverinfoHeld = false;
  client.spawned = false; // need prespawn, spawn, etc
  client.knowntoqc = false;
  // its program starts again with the level, and says so (enablecsqc)
  svCsqcReset(client);

  // The client clears its stats on serverinfo, so send them all again.
  // Deviation: Ironwail clears these only with the client_t, on connect.
  client.oldstatsI.fill(0);
  client.oldstatsF.fill(0);
  client.oldstatsS.fill("");
}

/**
 * Writes the _movevars stufftext that feeds client-side prediction. Not in
 * NetQuake: it carries the values QuakeWorld sends in svc_serverdata, then
 * edgefriction, sv_maxvelocity and sv_altnoclip for pmove.ts's
 * NetQuake-physics mode.
 */
export function svWriteMovevars(msg: SizeBufLike, entgravity = 1): void {
  const v = svFillMovevars(_movevarsWrite);
  v.entgravity = entgravity;
  v.altnoclip = sv_altnoclip.value;
  v.waterdrag = svPredictedWaterdrag();
  v.programmove = prExtfuncs.SV_RunClientCommand !== 0 ? 1 : 0;
  msgWriteByte(msg, svc_stufftext);
  msgWriteString(
    msg,
    "_movevars" +
      " " + v.gravity +
      " " + v.stopspeed +
      " " + v.maxspeed +
      " " + v.spectatormaxspeed +
      " " + v.accelerate +
      " " + v.airaccelerate +
      " " + v.wateraccelerate +
      " " + v.friction +
      " " + v.waterfriction +
      " " + v.entgravity +
      " " + v.edgefriction +
      " " + v.maxvelocity +
      " " + v.altnoclip +
      // the sv_gameplayfix_* mask, pm_bunnyspeedcap and the water drag the
      // client predicts: only when one is on, so the command is as it always
      // was with all of them at their defaults
      (v.gameplayfix !== 0 || v.bunnyspeedcap !== 0 || v.waterdrag !== 0 ||
          v.programmove !== 0 ?
        " " + v.gameplayfix + " " + v.bunnyspeedcap :
        "") +
      (v.waterdrag !== 0 || v.programmove !== 0 ? " " + v.waterdrag : "") +
      (v.programmove !== 0 ? " 1" : "") +
      "\n",
  );
}

const _movevarsWrite: Movevars = createMovevars();

// Movevar cvar values last sent to all clients
const _movevarsSent = new Float64Array(12);

export function svSnapshotMovevars() {
  _movevarsSent[0] = sv_gravity.value;
  _movevarsSent[1] = sv_stopspeed.value;
  _movevarsSent[2] = sv_maxspeed.value;
  _movevarsSent[3] = sv_accelerate.value;
  _movevarsSent[4] = sv_friction.value;
  _movevarsSent[5] = sv_edgefriction.value;
  _movevarsSent[6] = sv_maxvelocity.value;
  _movevarsSent[7] = sv_altnoclip.value;
  _movevarsSent[8] = svMovefixMask();
  _movevarsSent[9] = pm_bunnyspeedcap.value;
  _movevarsSent[10] = sv_waterfriction.value;
  _movevarsSent[11] = svPredictedWaterdrag();
}

/**
 * Re-sends _movevars on the reliable stream when one of the cvars it carries
 * changes mid-game, so prediction keeps using the server's values. Returns
 * whether it did: that _movevars carries entgravity 1 (svCheckEntGravity).
 */
export function svCheckMovevars(): boolean {
  if (
    _movevarsSent[0] === sv_gravity.value &&
    _movevarsSent[1] === sv_stopspeed.value &&
    _movevarsSent[2] === sv_maxspeed.value &&
    _movevarsSent[3] === sv_accelerate.value &&
    _movevarsSent[4] === sv_friction.value &&
    _movevarsSent[5] === sv_edgefriction.value &&
    _movevarsSent[6] === sv_maxvelocity.value &&
    _movevarsSent[7] === sv_altnoclip.value &&
    _movevarsSent[8] === svMovefixMask() &&
    _movevarsSent[9] === pm_bunnyspeedcap.value &&
    _movevarsSent[10] === sv_waterfriction.value &&
    _movevarsSent[11] === svPredictedWaterdrag()
  ) {
    return false;
  }

  svSnapshotMovevars();
  svWriteMovevars(sv.reliableDatagram);
  return true;
}

/**
 * Sends client _movevars with its player's own .gravity as entgravity when
 * that is not what it has, so its prediction falls as the server's pmove
 * step does (svPmoveFill). Runs after the broadcast is appended: `resent`
 * says that it carried entgravity 1.
 */
export function svCheckEntGravity(client: Client, resent: boolean): void {
  if (resent) client.pmove.entgravitySent = 1;
  const gravity = svPlayerGravity(client.edict!);
  if (gravity === client.pmove.entgravitySent) return;
  client.pmove.entgravitySent = gravity;
  svWriteMovevars(client.message, gravity);
}

/**
 * Signs a connected client on to a new level, as SV_SpawnServer's
 * SV_SendServerinfo does.
 *
 * Deviation: prespawn, spawn and begin don't say which level they are for, so
 * in C (and QuakeSpasm and Ironwail) the answer of a client still signing on
 * to the last level counts for this one. A late begin marks it spawned, and
 * its next prespawn is refused; a late spawn clears the serverinfo out of its
 * message; a late prespawn sends it the signon twice. QW puts svs.spawncount
 * in the three commands, and starts the client over when it is an old one.
 * Here the serverinfo waits for the answer, which the client always sends:
 * one svc_signonnum at a time is unanswered, so each answer's level is known
 * and the protocol stays as it is.
 *
 * rejoining: the level is the one it plays, and its player stays in it.
 * @see QW/server/sv_user.c SV_Spawn_f
 */
export function svStartSignon(client: Client, rejoining = false): void {
  client.hold.rejoining = rejoining;
  if (rejoining === false) client.hold.rejoinIntermission = 0;
  if (client.signon.owed === true && client.sendsignon === PRESPAWN_DONE) {
    client.signon.serverinfoHeld = true;
    client.spawned = false;
    client.knowntoqc = false;
    return;
  }
  // one still in its message isn't sent: it would follow the "reconnect", and
  // the client refuses a 1 after it
  if (client.signon.owed === true) szClear(client.message);
  svSendServerinfo(client);
}

/**
 * Takes a client's answer (prespawn, spawn or begin) to its last
 * svc_signonnum. False when it was for a level before this one: the command
 * does nothing, and the client gets the serverinfo that waited for it.
 * @see QW/server/sv_user.c SV_Spawn_f
 */
export function svTakeSignonAnswer(client: Client): boolean {
  client.signon.owed = false;
  if (client.signon.serverinfoHeld === false) return true;

  // what has gathered since the level changed, as hostSpawnF clears it
  szClear(client.message);
  svSendServerinfo(client);
  return false;
}

/**
 * Initializes a Client for a new net connection. This will only be called
 * once for a player each game, not once for each level change.
 * @see WinQuake/sv_main.c SV_ConnectClient
 */
export function svConnectClient(
  clientnum: number,
  place: HeldPlace | null = null,
): void {
  const client = svs.clients[clientnum];

  conDPrintf("Client " + client.netconnection!.address + " connected\n");

  const edictnum = clientnum + 1;

  // set up the Client
  const netconnection = client.netconnection;

  // save spawn parms if loading a game
  const savedSpawnParms = new Float32Array(NUM_SPAWN_PARMS);
  if (sv.loadgame) {
    for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
      savedSpawnParms[i] = client.spawnParms[i];
    }
  }

  // clear the client
  Object.assign(client, new Client());
  client.netconnection = netconnection;

  client.name = place !== null ? place.name : "unconnected";
  client.colors = place !== null ? place.colors : client.colors;
  // the hello's secret stays with the client, which holds its place by it
  client.hold.secret = netconnection !== null ?
    netconnection.resumeSecret :
    null;
  client.active = true;
  client.hold.enteredGame = place !== null && place.entered;
  client.spawned = false;
  client.knowntoqc = false;
  client.edict = prEdictNum(edictnum);
  client.message.data = client.msgbuf;
  client.message.maxsize = MAX_MSGLEN;
  client.message.allowoverflow = true; // we can catch it
  client.datagram.data = client.datagramBuf;
  client.datagram.maxsize = MAX_DATAGRAM;
  client.datagram.allowoverflow = true; // simply ignored on overflow

  client.privileged = false;

  if (place !== null) {
    // the parms it left with (svSaveSpawnparms kept them across a level)
    client.spawnParms.set(place.spawnParms);
  } else if (sv.loadgame) {
    for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
      client.spawnParms[i] = savedSpawnParms[i];
    }
  } else {
    // call the progs to get default spawn parms for the new client
    prExecuteProgram(prGlobalStruct().SetNewParms);
    for (let i = 0; i < NUM_SPAWN_PARMS; i++) {
      client.spawnParms[i] = prGlobalStruct()[prParmKey(i)];
    }
  }

  // its player is still in this level: signing on again, not joining
  if (place !== null && place.inLevel) svStartSignon(client, true);
  else svSendServerinfo(client);
}

/** What a held slot keeps for the client that comes back to it. */
interface HeldPlace {
  name: string;
  colors: number;
  spawnParms: Float32Array;
  inLevel: boolean;
  entered: boolean;
}

/**
 * Index of the client whose place secret is, held or still connected, or -1.
 * Compares every client with no early exit. The one matching rule: svFindPlace
 * and svHoldsPlace both use it.
 */
function svPlaceIndex(secret: Uint8Array | null): number {
  let found = -1;
  for (let i = 0; i < svs.maxclients; i++) {
    if (netSecretsEqual(svs.clients[i].hold.secret, secret)) found = i;
  }
  return found;
}

/**
 * Web-only: whether secret names a place the server holds or still has
 * connected. The net layer asks (netState.holdsPlace) so a full room lets its
 * guest in to take that place back.
 */
export function svHoldsPlace(secret: Uint8Array | null): boolean {
  return svPlaceIndex(secret) !== -1;
}

/**
 * The client whose place secret is: held, or still connected but silent, in
 * which case its old connection is closed and handed over at once (a reload
 * or a network change leaves it up until net_messagetimeout). Null when it is
 * nobody's.
 */
function svFindPlace(secret: Uint8Array | null): number {
  const found = svPlaceIndex(secret);
  if (found === -1) return -1;

  const old = svs.clients[found];
  if (old.hold.held) return found;
  // still connected: mid-signon it never was in the game, so it only goes
  if (svHoldClient(old, true)) return found;
  svDropClient(old, true, "replaced by its new connection");
  return -1;
}

/** @see WinQuake/sv_main.c SV_CheckForNewClients */
export function svCheckForNewClients() {
  svExpireHeldClients();
  while (true) {
    const ret = netCheckNewConnections();
    if (ret == null) {
      break;
    }

    // a guest coming back to its held place takes it, as if it never left
    let place: HeldPlace | null = null;
    let i = svFindPlace(ret.resumeSecret);
    if (i !== -1) {
      const held = svs.clients[i];
      place = {
        name: held.name,
        colors: held.colors,
        spawnParms: held.spawnParms.slice(),
        inLevel: held.hold.inLevel,
        entered: held.hold.enteredGame,
      };
    } else {
      // init a new client structure: a free slot, else the held place that
      // has waited longest, whose hold ends with the normal drop
      for (i = 0; i < svs.maxclients; i++) {
        if (!svs.clients[i].active && !svs.clients[i].hold.held) break;
      }
      if (i === svs.maxclients) {
        let oldest = -1;
        for (let j = 0; j < svs.maxclients; j++) {
          const c = svs.clients[j];
          if (
            c.hold.held &&
            (oldest === -1 || c.hold.since < svs.clients[oldest].hold.since)
          ) {
            oldest = j;
          }
        }
        if (oldest !== -1) {
          svDropClient(svs.clients[oldest], true, "its place was needed");
          i = oldest;
        }
      }
    }

    if (i === svs.maxclients) {
      // the room filled between the hello and now
      joinLog("Join refused", ret.address, "server is full");
      netClose(ret);
      continue;
    }

    svs.clients[i].netconnection = ret;
    svConnectClient(i, place);

    netState.netActiveConnections++;
  }
}

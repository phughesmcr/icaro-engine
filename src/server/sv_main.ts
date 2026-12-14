// Origin: WinQuake/sv_main.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/pr_cmds.c; Quakespasm-Spiked Quake/sv_main.c
// server main program

import { sysError, sysPrintf } from "../platform/sys.ts";
import { svTeleportReset } from "./teleport.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import {
  msgWriteAngle,
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_io.ts";
import {
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
  cmdExecuteString,
} from "../console/cmd.ts";
import { srcCommand } from "../console/cmd_state.ts";
import {
  cvarRegisterVariable,
  cvarSet,
  cvarSetValue,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import {
  ENTALPHA_DEFAULT,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_EDICTS,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_SOUNDS,
  MIN_EDICTS,
  SOLID_BSP,
} from "../sim/engine_defs.ts";
import "../vm/progdefs.ts";
import {
  CSPROGS_MAX_BYTES,
  GAME_COOP,
  GAME_DEATHMATCH,
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_ENTSCALE,
  ICAP_OPT_LERPFINISH,
  ICARO_BASELINE_BITS,
  ICARO_HELLO_MARKER,
  ICARO_REVISION,
  PROTOCOL_FITZQUAKE,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
  svc_cdtrack,
  svc_disconnect,
  svc_print,
  svc_serverinfo,
  svc_setview,
  svc_signonnum,
  svc_spawnbaseline2,
  svc_stufftext,
  svc_updatefrags,
  svc_updatename,
} from "../net/protocol/protocol_defs.ts";
import {
  Client,
  CSDOWNLOAD_NONE,
  NUM_SPAWN_PARMS,
  PRESPAWN_FLUSH,
  sv,
  svClearServer,
  svs,
  svUser,
} from "./state.ts";
import { coop, deathmatch, skill } from "../sim/rules_cvars.ts";
import {
  MOVETYPE_PUSH,
  ss_active,
  ss_loading,
} from "../sim/edict_constants.ts";
import { hostname } from "../net/socket.ts";
import {
  netCanSendMessage,
  netCheckNewConnections,
  netClose,
  netSendMessage,
  netSendToAll,
} from "../net/driver.ts";
import { netState } from "../net/globals.ts";
import { svClearDatagramMarks } from "./messages.ts";
import { comLoadFile } from "../fs/game_files.ts";
import { comBlockChecksum } from "../util/mdfour.ts";
import { vectorCopy } from "../sim/mathlib.ts";
import { modForName } from "../sim/model/load.ts";
import {
  edClearEdict,
  edLoadFromFile,
  edNewString,
  nomonsters,
  prAllocEdicts,
  prLoadProgs,
  prSetDeathmatch,
} from "../vm/edict.ts";
import {
  prEdictNum,
  prEdictToProg,
  prGetString,
  progsDeps,
} from "../vm/progs.ts";
import { svClearWorld } from "./world.ts";
import { svCsqcReset } from "./csqc.ts";
import {
  pm_bunnyspeedcap,
  setPhysicsSoundDefaults,
  sv_accelerate,
  sv_edgefriction,
  sv_freezenonclients,
  sv_friction,
  sv_gameplayfix_bouncedownslopes,
  sv_gameplayfix_creasevelocity,
  sv_gameplayfix_elevators,
  sv_gameplayfix_entityground,
  sv_gameplayfix_maxvelocitylength,
  sv_gameplayfix_spawnbeforethinks,
  sv_gameplayfix_tosssplash,
  sv_idealpitchscale,
  sv_maxspeed,
  sv_maxvelocity,
  sv_nostep,
  sv_sound_land,
  sv_sound_watersplash,
  sv_stopspeed,
  svMovefixMask,
  svPhysics,
} from "./sv_phys.ts";
import { sv_gravity } from "../sim/phys_cvars.ts";
import { prExecuteProgram } from "../vm/exec.ts";
import { prParmKey } from "../vm/progdefs.ts";
import { sv_altnoclip } from "./player.ts";
import { svAntilagClear, svAntilagInit } from "./antilag.ts";
import { svLoadNav } from "./nav_graph.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { perfMark, perfMeasure } from "../platform/perf_marks.ts";
import { prGlobalStruct, qcvm, serverSkill } from "../vm/progs_state.ts";
import type {
  DebugEdict,
  DebugServerView,
} from "../platform/ports/render_port.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { svAddSignonBuffer, svReserveSignonSpace } from "./signon_buffer.ts";
import { svModelIndex } from "./precache.ts";
import { svAllocFatPVS, svFatPVS, svParseSkyRoom } from "./pvs.ts";
import { svSetEcValid } from "./candidates.ts";
import { svEntScaleInUse, svResetPlayerModel } from "./entity_send.ts";
import { svGame, svPlayerModel } from "./server_init.ts";

/** What spawning a server calls in host/, which imports this module. */
export interface SvMainDeps {
  /** host.c: frees the map's memory before a new one loads */
  hostClearMemory(): void;
  /** client.h cls.state == ca_dedicated: no local client can ever connect */
  dedicated(): boolean;
}

export const svMainDeps: SvMainDeps = {
  hostClearMemory: () => sysError("Host_ClearMemory: not registered"),
  dedicated: () => true,
};

/** Fills svMainDeps; the wiring calls it (src/wire/server.ts). */
export function svMainInstall(deps: SvMainDeps): void {
  Object.assign(svMainDeps, deps);
}

// Module-level state

// The edicts svSpawnServer allocates up front; more are added on demand
// (progs.ts edGrowEdicts). Not in C, which allocates sv.max_edicts.
const SV_INITIAL_EDICTS = 1024;

const localmodels = new Array(MAX_MODELS);
for (let i = 0; i < MAX_MODELS; i++) {
  localmodels[i] = "*" + i;
}

/**
 * pfAim's cone: the cosine of its half-angle. Deviation from id ("0.93",
 * autoaim on): "1" as QuakeSpasm and Quakespasm-Spiked ("ericw -- turn
 * autoaim off by default. was 0.93"), so shots go where the player looks.
 * @see Quakespasm-Spiked Quake/pr_cmds.c sv_aim
 */
export const sv_aim = new Cvar("sv_aim", "1");

// Ironwail host.c: read by SV_SpawnServer, so a change applies from the next
// map. Deviation: registered in svInit, not hostInitLocal, and without
// Ironwail's Max_Edicts_f callback ("Changes to max_edicts will not take
// effect until the next time a map is loaded."), as cvar.ts has no callbacks.
export const max_edicts = new Cvar("max_edicts", "16384"); //johnfitz //ericw -- changed from 2048 to 8192, removed CVAR_ARCHIVE

/**
 * The sv_protocol command. Deviation: QuakeSpasm picks the protocol the
 * server sends from the next map on; Icaro's server always sends
 * PROTOCOL_ICARO, which carries more than 15, 666 and 999 do and which
 * prediction and netplay need, so a valid value changes nothing and says so.
 * Mod readmes and configs that set it no longer meet "Unknown command".
 * QuakeSpasm's -protocol command-line option is not read.
 * @see QuakeSpasm Quake/sv_main.c SV_Protocol_f
 */
export function svProtocolF(): void {
  switch (cmdArgc()) {
    case 1:
      conPrintf('"sv_protocol" is "' + PROTOCOL_ICARO + '"\n');
      break;
    case 2: {
      const i = Number.parseInt(cmdArgv(1), 10);
      if (
        i !== PROTOCOL_VERSION && i !== PROTOCOL_FITZQUAKE && i !== PROTOCOL_RMQ
      ) {
        conPrintf(
          "sv_protocol must be " + PROTOCOL_VERSION + " or " +
            PROTOCOL_FITZQUAKE + " or " + PROTOCOL_RMQ + "\n",
        );
      } else {
        conPrintf(
          "Icaro's server always sends protocol " + PROTOCOL_ICARO +
            "; sv_protocol changes nothing\n",
        );
      }
      break;
    }
    default:
      conPrintf("usage: sv_protocol <protocol>\n");
      break;
  }
}

/** @see WinQuake/sv_main.c SV_Init */
export function svInit(game: GameModule | null) {
  svGame.module = game;
  cvarRegisterVariable(sv_maxvelocity);
  cvarRegisterVariable(sv_gravity);
  cvarRegisterVariable(sv_friction);
  cvarRegisterVariable(sv_edgefriction);
  cvarRegisterVariable(sv_stopspeed);
  cvarRegisterVariable(sv_maxspeed);
  cvarRegisterVariable(sv_accelerate);
  cvarRegisterVariable(sv_idealpitchscale);
  cvarRegisterVariable(sv_aim);
  svAntilagInit();
  cvarRegisterVariable(sv_nostep);
  cvarRegisterVariable(sv_altnoclip); // johnfitz
  cvarRegisterVariable(sv_freezenonclients);
  cvarRegisterVariable(sv_gameplayfix_spawnbeforethinks);
  cvarRegisterVariable(sv_gameplayfix_bouncedownslopes);
  cvarRegisterVariable(sv_gameplayfix_maxvelocitylength);
  cvarRegisterVariable(sv_gameplayfix_elevators);
  cvarRegisterVariable(sv_gameplayfix_entityground);
  cvarRegisterVariable(sv_gameplayfix_creasevelocity);
  cvarRegisterVariable(pm_bunnyspeedcap);
  cvarRegisterVariable(sv_gameplayfix_tosssplash);
  setPhysicsSoundDefaults(svGame.module);
  cvarRegisterVariable(sv_sound_watersplash);
  cvarRegisterVariable(sv_sound_land);
  cvarRegisterVariable(max_edicts); //johnfitz
  cmdAddCommand("sv_protocol", svProtocolF); //johnfitz (QuakeSpasm SV_Init)
  prSetDeathmatch(deathmatch);

  for (let i = 0; i < MAX_MODELS; i++) {
    localmodels[i] = "*" + i;
  }
}

/**
 * The local server for r_showbboxes (debug_view.ts) as a DebugServerView
 * (docs/design/engine-interfaces.md 2.2): the renderer sees the server only
 * through it. The page's compose.ts passes it in. Edicts are the server's own
 * objects, not wrappers, so the view allocates nothing.
 */
export const svDebugServerView: DebugServerView = {
  active: () => sv.active === true && sv.edicts !== null,
  numEdicts: () => sv.numEdicts,
  edict: (n: number) => (sv.edicts as DebugEdict[])[n],
  player: () => svUser.svPlayer,
  model: (index: number) => {
    const models = sv.models;
    const m = index >= 0 && index < models.length ? models[index] : null;
    return m !== null && m !== undefined ? m : null;
  },
  fatPVS: (org: Float32Array) => svFatPVS(org),
};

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
  client.moveSequence = -1;
  // and its turns of the view
  svTeleportReset(client);
  // and its snapshots: sv.time starts again
  client.antilagAckTime = -1;
  // and its player runs with the frame until its first move of the level
  client.runsMoves = false;
  // and its budget: the last level's bytes are long gone
  client.cleartime = 0;
  client.chokecount = 0;
  // and a program it was being sent is for the old level's identity
  client.csdownloadPos = CSDOWNLOAD_NONE;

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
  msgWriteString(client.message, game !== null ? game.protocolId : "");
  msgWriteByte(client.message, 0); // required capability words: none in use
  // optional capability words: ICAP_OPT_LERPFINISH always, and
  // ICAP_OPT_ENTSCALE when the progs has "scale"
  msgWriteByte(client.message, 1);
  msgWriteLong(
    client.message,
    ICAP_OPT_LERPFINISH | ICAP_OPT_ENTEFFECTS |
      (svEntScaleInUse() ? ICAP_OPT_ENTSCALE : 0),
  );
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

  msgWriteByte(client.message, svc_signonnum);
  msgWriteByte(client.message, 1);

  client.onladder = false;
  client.sendsignon = PRESPAWN_FLUSH;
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
export function svWriteMovevars(msg: SizeBufLike): void {
  const movefix = svMovefixMask();
  const bunnycap = pm_bunnyspeedcap.value;
  msgWriteByte(msg, svc_stufftext);
  msgWriteString(
    msg,
    "_movevars" +
      " " + sv_gravity.value +
      " " + sv_stopspeed.value +
      " " + sv_maxspeed.value +
      " " + 500 + // spectatormaxspeed (no cvar in NQ)
      " " + sv_accelerate.value +
      " " + 0.7 + // airaccelerate (no cvar in NQ)
      " " + 10 + // wateraccelerate (no cvar in NQ)
      " " + sv_friction.value +
      " " + 1 + // waterfriction (no cvar in NQ)
      " " + 1.0 + // entgravity
      " " + sv_edgefriction.value +
      " " + sv_maxvelocity.value +
      " " + sv_altnoclip.value +
      // the sv_gameplayfix_* mask and pm_bunnyspeedcap: only when one is on,
      // so the command is as it always was with all of them at their defaults
      (movefix !== 0 || bunnycap !== 0 ? " " + movefix + " " + bunnycap : "") +
      "\n",
  );
}

// Movevar cvar values last sent to all clients
const _movevarsSent = new Float64Array(10);

function svSnapshotMovevars() {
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
}

/**
 * Re-sends _movevars on the reliable stream when one of the cvars it carries
 * changes mid-game, so prediction keeps using the server's values.
 */
export function svCheckMovevars() {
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
    _movevarsSent[9] === pm_bunnyspeedcap.value
  ) {
    return;
  }

  svSnapshotMovevars();
  svWriteMovevars(sv.reliableDatagram);
}

/**
 * Initializes a Client for a new net connection. This will only be called
 * once for a player each game, not once for each level change.
 * @see WinQuake/sv_main.c SV_ConnectClient
 */
export function svConnectClient(clientnum: number): void {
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

  client.name = "unconnected";
  client.active = true;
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

  if (sv.loadgame) {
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

  svSendServerinfo(client);
}

/** @see WinQuake/sv_main.c SV_CheckForNewClients */
export function svCheckForNewClients() {
  while (true) {
    const ret = netCheckNewConnections();
    if (ret == null) {
      break;
    }

    // init a new client structure
    let i;
    for (i = 0; i < svs.maxclients; i++) {
      if (!svs.clients[i].active) {
        break;
      }
    }

    if (i === svs.maxclients) {
      sysError("Host_CheckForNewClients: no free clients");
    }

    svs.clients[i].netconnection = ret;
    svConnectClient(i);

    netState.netActiveConnections++;
  }
}

// Cached buffers for svSendReconnect (avoid per-call allocations)
const _sendReconnectBuf = new Uint8Array(128);

const _sendReconnectMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _sendReconnectBuf,
  maxsize: 128,
  cursize: 0,
};

/**
 * Called when the player is getting totally kicked off the host
 * if (crash = true), don't bother sending signoffs
 * @see WinQuake/host.c SV_DropClient
 */
export function svDropClient(client: Client, crash: boolean): void {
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
  if (client.edict != null && client.spawned) {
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
  // crash, so a server's log names every dropped client
  sysPrintf("Client %s removed\n", client.name);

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
function svSendReconnect() {
  // Use cached buffer instead of allocating per-call
  _sendReconnectMsg.cursize = 0;

  msgWriteChar(_sendReconnectMsg, svc_stufftext);
  msgWriteString(_sendReconnectMsg, "reconnect\n");
  netSendToAll(_sendReconnectMsg, 5);

  // sv_main.c: run now, not queued, so the local client draws the loading
  // plaque while still signed on, before hostClearMemory resets signon. It
  // re-tokenizes, so a caller reads no cmdArgv after svSpawnServer
  if (svMainDeps.dedicated() === false) {
    cmdExecuteString("reconnect", srcCommand);
  }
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

// SERVER SPAWNING

/** @see WinQuake/sv_main.c SV_CreateBaseline */
function svCreateBaseline() {
  for (let entnum = 0; entnum < sv.numEdicts; entnum++) {
    const svent = prEdictNum(entnum);
    if (!svent || svent.free) {
      continue;
    }
    if (entnum > svs.maxclients && (!svent.v || !svent.v.modelindex)) {
      continue;
    }

    // create entity baseline
    if (svent.v) {
      vectorCopy(svent.v.origin, svent.baseline.origin);
      vectorCopy(svent.v.angles, svent.baseline.angles);
      svent.baseline.frame = svent.v.frame;
      svent.baseline.skin = svent.v.skin;

      if (entnum > 0 && entnum <= svs.maxclients) {
        svent.baseline.colormap = entnum;
        svent.baseline.modelindex = svModelIndex(svPlayerModel() ?? "");

        svent.baseline.alpha = ENTALPHA_DEFAULT; //johnfitz -- alpha support
      } else {
        svent.baseline.colormap = 0;
        svent.baseline.modelindex = svModelIndex(prGetString(svent.v.model));
        svent.baseline.alpha = svent.alpha; //johnfitz -- alpha support
      }
    }

    // add to the message
    //
    // svc_spawnbaseline2 with a short model index, a short frame (Ironwail
    // B_LARGEFRAME) and an alpha byte, and PROTOCOL_ICARO's 4-byte coords.
    // svc + entnum + bits + model + frame + colormap, skin + 3 coords and
    // angles + alpha.
    svReserveSignonSpace(1 + 2 + 1 + 2 + 2 + 2 + 3 * (4 + 1) + 1);
    msgWriteByte(sv.signon!, svc_spawnbaseline2);
    msgWriteShort(sv.signon!, entnum);
    msgWriteByte(sv.signon!, ICARO_BASELINE_BITS);

    msgWriteShort(sv.signon!, svent.baseline.modelindex);
    msgWriteShort(sv.signon!, svent.baseline.frame);
    msgWriteByte(sv.signon!, svent.baseline.colormap);
    msgWriteByte(sv.signon!, svent.baseline.skin);
    for (let i = 0; i < 3; i++) {
      msgWriteCoord(sv.signon!, svent.baseline.origin[i]);
      msgWriteAngle(sv.signon!, svent.baseline.angles[i]);
    }
    msgWriteByte(sv.signon!, svent.baseline.alpha);
  }
}

let svSpawnNotice: (() => void) | null = null;

/** Web-only: called before a map loads (server_worker.ts). null stops it. */
export function svSetSpawnNotice(notice: (() => void) | null): void {
  svSpawnNotice = notice;
}

/**
 * This is called at the start of each level
 * @see WinQuake/sv_main.c SV_SpawnServer
 */
export function svSpawnServer(server: string): void {
  if (svSpawnNotice !== null) svSpawnNotice();
  perfMark("sv-spawn-start");
  // let's not have any servers with no name
  if (hostname.string.length === 0) {
    cvarSet("hostname", "UNNAMED");
  }

  conDPrintf("SpawnServer: " + server + "\n");
  svs.changelevelIssued = false; // now safe to issue another

  // Reset cached player model index so it's re-looked-up for the new map
  svResetPlayerModel();
  svAntilagClear(); // not in C: the last level's players

  // tell all connected clients that we are going to a new level
  if (sv.active) {
    svSendReconnect();
  }

  // make cvars consistant
  if (coop.value) {
    cvarSetValue("deathmatch", 0);
  }
  serverSkill.current = (skill.value + 0.5) | 0;
  if (serverSkill.current < 0) {
    serverSkill.current = 0;
  }
  if (serverSkill.current > 3) {
    serverSkill.current = 3;
  }

  cvarSetValue("skill", serverSkill.current);

  // set up the new server
  svMainDeps.hostClearMemory();

  // clear the server struct
  svClearServer();

  sv.name = server;
  sv.modelname = "maps/" + server + ".bsp";

  // load progs to get entity field count
  const progsData = comLoadFile("progs.dat");
  prLoadProgs(progsData);
  perfMeasure("sv-progs", "sv-spawn-start");

  // Not in C: the client program's identity, for the hello. QSS reads the
  // file at the same point and keeps its hash in the serverinfo (*csprogs).
  const csprogs = comLoadFile("csprogs.dat");
  if (csprogs !== null) {
    const bytes = new Uint8Array(csprogs);
    sv.csprogsHash = comBlockChecksum(bytes);
    sv.csprogsSize = csprogs.byteLength;
    // kept for ICARO_EXT_CSDOWNLOAD, unless it is more than a client takes
    sv.csprogsData = bytes.length <= CSPROGS_MAX_BYTES ? bytes : null;
  }

  // allocate server memory
  sv.maxEdicts = Math.min(
    Math.max(MIN_EDICTS, max_edicts.value | 0),
    MAX_EDICTS,
  ); //johnfitz -- max_edicts cvar

  // Allocate edicts array using entityfields from loaded progs. Unlike C,
  // only the first SV_INITIAL_EDICTS: prEdictNum and edAlloc grow the
  // array up to sv.maxEdicts (progs.ts edGrowEdicts).
  const entityfields = qcvm.progs ? qcvm.progs.entityfields : 105; // 105 is default for standard Quake
  sv.edicts = prAllocEdicts(
    Math.min(SV_INITIAL_EDICTS, sv.maxEdicts),
    entityfields,
  );

  // set up sizebuf data pointers
  sv.datagram.maxsize = MAX_DATAGRAM;
  sv.datagram.cursize = 0;
  svClearDatagramMarks(); // PROTO-1
  sv.datagram.data = sv.datagramBuf;
  sv.datagram.allowoverflow = true; // unreliable messages can be dropped

  sv.reliableDatagram.maxsize = MAX_DATAGRAM_ID; // id's size, see constants.ts
  sv.reliableDatagram.cursize = 0;
  sv.reliableDatagram.data = sv.reliableDatagramBuf;
  sv.reliableDatagram.allowoverflow = true; // will be copied to client reliables

  svAddSignonBuffer();

  // leave slots at start for clients only
  sv.numEdicts = svs.maxclients + 1;
  for (let i = 0; i < svs.maxclients; i++) {
    const ent = prEdictNum(i + 1);
    svs.clients[i].edict = ent;
  }

  sv.state = ss_loading;
  sv.paused = false;
  sv.nomonsters = nomonsters.value !== 0; // Ironwail: latched for the whole map
  sv.time = 1.0;

  sv.name = server;
  sv.modelname = "maps/" + server + ".bsp";

  perfMark("sv-bsp-start");
  sv.worldmodel = modForName(sv.modelname, false);
  perfMeasure("sv-bsp", "sv-bsp-start");
  if (!sv.worldmodel) {
    conPrintf("Couldn't spawn server " + sv.modelname + "\n");
    sv.active = false;
    return;
  }

  sv.models[1] = sv.worldmodel;
  svAllocFatPVS(sv.worldmodel);

  // clear world interaction links
  svClearWorld(sv.world);

  sv.soundPrecache[0] = "";
  sv.modelPrecache[0] = "";
  sv.modelPrecache[1] = sv.modelname;

  // Neither id's C nor Ironwail checks this, and both run past
  // modelPrecache and localmodels on a map with MAX_MODELS or more
  // submodels. A hostError instead (deliberate deviation).
  if (sv.worldmodel.numsubmodels > MAX_MODELS - 1) {
    progsDeps.hostError(
      "SV_SpawnServer: too many submodels (%d, max = %d)",
      sv.worldmodel.numsubmodels,
      MAX_MODELS - 1,
    );
  }

  for (let i = 1; i < sv.worldmodel.numsubmodels; i++) {
    sv.modelPrecache[1 + i] = localmodels[i];
    sv.models[i + 1] = modForName(localmodels[i], false);
  }

  // load the rest of the entities
  const ent = prEdictNum(0);
  edClearEdict(ent);
  ent.free = false;

  if (ent.v) {
    ent.v.model = edNewString(sv.worldmodel.name);
    ent.v.modelindex = 1; // world model
    ent.v.solid = SOLID_BSP;
    ent.v.movetype = MOVETYPE_PUSH;

    if (coop.value) {
      prGlobalStruct().coop = coop.value;
    } else {
      prGlobalStruct().deathmatch = deathmatch.value;
    }

    prGlobalStruct().mapname = edNewString(sv.name);
  }

  // serverflags are for cross level information (sigils)
  if (qcvm.prGlobalStruct) {
    qcvm.prGlobalStruct.serverflags = svs.serverflags;
  }

  sv.skyroomPos = svParseSkyRoom(sv.worldmodel?.entities);

  if (sv.worldmodel && sv.worldmodel.entities) {
    edLoadFromFile(sv.worldmodel.entities);
  }
  svLoadNav(); // not in C: the 2021 rerelease's graph, against the spawned entities
  perfMeasure("sv-entities", "sv-spawn-start");

  sv.active = true;
  svs.spawncount++; // QW/server/sv_init.c SV_SpawnServer

  // all setup is completed, any further precache statements are errors
  sv.state = ss_active;

  // clients get the current movevars in serverinfo
  svSnapshotMovevars();

  // run two frames to allow everything to settle
  hostTiming.hostFrametime = 0.1;
  svPhysics();
  svPhysics();

  // create a baseline for more efficient communications
  svCreateBaseline();
  perfMeasure("sv-spawn", "sv-spawn-start");

  // johnfitz -- warn if signon buffer larger than standard server can handle
  // (Ironwail's Con_DWarning; the port has no Con_DWarning, so Con_DPrintf
  // with the same text). This server splits the signon, so these are
  // warnings about other engines (e.g. a demo of the map played elsewhere),
  // as in Ironwail, not limits here.
  let signonsize = 0;
  for (let i = 0; i < sv.numSignonBuffers; i++) {
    signonsize += sv.signonBuffers[i].cursize;
  }
  if (signonsize > 64000 - 2) {
    conDPrintf(
      "\x02Warning: %i byte signon buffer exceeds QS limit of 63998.\n",
      signonsize,
    );
  } else if (signonsize > 8000 - 2) { // max size that will fit into 8000-sized client->message buffer with 2 extra bytes on the end
    conDPrintf(
      "\x02Warning: %i byte signon buffer exceeds standard limit of 7998.\n",
      signonsize,
    );
  }
  // johnfitz

  // send serverinfo to all connected clients
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client.active) {
      svSendServerinfo(client);
    }
  }

  conDPrintf("Server spawned.\n");
}

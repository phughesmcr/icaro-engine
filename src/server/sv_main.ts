// Origin: WinQuake/sv_main.c; QW/server/sv_ents.c; QW/server/sv_send.c; QW/client/net_chan.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/pr_cmds.c; Quakespasm-Spiked Quake/sv_main.c
// server main program

import {
  svEmitEffect,
  svSendParticlePrecaches,
  svTrailEffect,
} from "./builtins/particles.ts";
import { sysError, sysPrintf } from "../platform/sys.ts";
import {
  svTeleportNote,
  svTeleportReset,
  svTeleportWrite,
} from "./teleport.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { EF_BLUE, EF_MUZZLEFLASH, EF_RED } from "../sim/model/types.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import {
  msgWriteAngle,
  msgWriteAngle16,
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteFloat,
  msgWriteLong,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_io.ts";
import { qAtof } from "../util/tokenize.ts";
import { SizeBuf, szClear, szWrite } from "../net/sizebuf.ts";
import { parseWorldspawn } from "../sim/worldspawn.ts";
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
  DATAGRAM_MTU,
  ENTALPHA_DEFAULT,
  ENTALPHA_ZERO,
  entAlphaEncode,
  ENTSCALE_DEFAULT,
  entScaleEncode,
  MAX_CL_BASE_STATS,
  MAX_CL_STATS,
  MAX_DATAGRAM,
  MAX_DATAGRAM_ID,
  MAX_EDICTS,
  MAX_MODELS,
  MAX_MSGLEN,
  MAX_PARTICLETYPES,
  MAX_SOUNDS,
  MIN_EDICTS,
  SOLID_BBOX,
  SOLID_BSP,
  SOLID_SLIDEBOX,
  STAT_NONCLIENT,
  STAT_PING,
} from "../sim/engine_defs.ts";
import {
  ev_entity,
  ev_ext_integer,
  ev_float,
  ev_string,
  ev_vector,
  OFS_RETURN,
} from "../vm/opcodes.ts";
import { qFloatToInt, qFormatFloat } from "../vm/qc_sprintf.ts";
import "../vm/progdefs.ts";
import {
  CM_ANGLE1,
  CM_ANGLE2,
  CM_ANGLE3,
  CM_BUTTONS,
  CM_FORWARD,
  CM_IMPULSE,
  CM_SIDE,
  CM_UP,
  CSPROGS_CHUNK_BYTES,
  CSPROGS_MAX_BYTES,
  CSPROGS_REFUSED,
  DEFAULT_VIEWHEIGHT,
  GAME_COOP,
  GAME_DEATHMATCH,
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_ENTSCALE,
  ICAP_OPT_LERPFINISH,
  ICARO_BASELINE_BITS,
  ICARO_EXT_CSPROGS,
  ICARO_EXT_ENTEFFECTS,
  ICARO_EXT_ENTSCALE,
  ICARO_EXT_HEADER_BYTES,
  ICARO_EXT_LERPFINISH,
  ICARO_EXT_STATICEFFECTS,
  ICARO_EXT_STATICSCALE,
  ICARO_HELLO_MARKER,
  ICARO_REVISION,
  MAX_PACKET_ENTITIES,
  PE_ALPHA,
  PE_ANGLE1,
  PE_ANGLE2,
  PE_ANGLE3,
  PE_COLORMAP,
  PE_EFFECTS,
  PE_ENT_MASK,
  PE_FRAME,
  PE_FRAME2,
  PE_MODEL,
  PE_MOREBITS,
  PE_ORIGIN1,
  PE_ORIGIN2,
  PE_ORIGIN3,
  PE_REMOVE,
  PE_SKIN,
  PE_SOLID,
  PE_UPDATE_BACKUP,
  PE_UPDATE_MASK,
  PF_ALPHA,
  PF_COMMAND,
  PF_DEAD,
  PF_EFFECTS,
  PF_FLY,
  PF_GIB,
  PF_MODEL,
  PF_MSEC,
  PF_NOCLIP,
  PF_SKINNUM,
  PF_TELEPORT,
  PF_VELOCITY1,
  PF_WEAPONFRAME,
  PROTOCOL_FITZQUAKE,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
  PS_BOX,
  PS_BSP,
  PS_NOLERP,
  SU_ARMOR,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_ITEMS,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_VELOCITY1,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPONALPHA,
  SU_WEAPONFRAME,
  SU_WEAPONFRAME2,
  svc_cdtrack,
  svc_chokecount,
  svc_clientdata,
  svc_damage,
  svc_deltapacketentities,
  svc_disconnect,
  svc_icaro_ext,
  svc_moveack,
  svc_nop,
  svc_packetentities,
  svc_playerinfo,
  svc_print,
  svc_serverinfo,
  svc_serversequence,
  svc_setangle,
  svc_setview,
  svc_signonnum,
  svc_spawnbaseline2,
  svc_stufftext,
  svc_time,
  svc_updatefrags,
  svc_updatename,
  svc_updatestat,
} from "../net/protocol/protocol_defs.ts";
import {
  Client,
  coop,
  CSDOWNLOAD_NONE,
  CSDOWNLOAD_REFUSE,
  deathmatch,
  EF_QEX_PENTALIGHT,
  EF_QEX_QUADLIGHT,
  FL_JUMPRELEASED,
  FL_ONGROUND,
  MAX_SIGNON_BUFFERS,
  MOVETYPE_FLY,
  MOVETYPE_NOCLIP,
  MOVETYPE_PUSH,
  MOVETYPE_STEP,
  NUM_PING_TIMES,
  NUM_SPAWN_PARMS,
  PRESPAWN_DONE,
  PRESPAWN_FLUSH,
  PRESPAWN_SIGNONBUFS,
  PRESPAWN_SIGNONMSG,
  skill,
  ss_active,
  ss_loading,
  sv,
  svClearServer,
  svCustomstats,
  svMulticastClear,
  svs,
} from "../host/server_defs.ts";
import { hostname } from "../net/socket.ts";
import {
  netCanSendMessage,
  netCanSendUnreliableMessage,
  netCheckNewConnections,
  netClose,
  netSendMessage,
  netSendToAll,
  netSendUnreliableMessage,
} from "../net/net_main.ts";
import { netState } from "../net/globals.ts";
import { ca_dedicated, clientHostState } from "../host/client_port.ts";
import {
  svClearDatagramMarks,
  svCopyClientDatagram,
  svCopyServerDatagram,
} from "./messages.ts";
import { comLoadFile } from "../fs/game_files.ts";
import { comBlockChecksum } from "../util/mdfour.ts";
import { dotProduct, vectorAdd, vectorCopy } from "../sim/mathlib.ts";
import { modForName } from "../sim/model/load.ts";
import { modLeafPVS } from "../sim/model/known.ts";
import {
  edClearEdict,
  edLoadFromFile,
  edNewString,
  nomonsters,
  prAllocEdicts,
  prExtfields,
  prLoadProgs,
  prSetDeathmatch,
} from "../vm/edict.ts";
import {
  MAX_ENT_LEAFS,
  prEdictNum,
  prEdictToProg,
  prGetString,
  prHostError,
  prNextEdict,
  prNumForEdict,
  prProgToEdict,
} from "../vm/progs.ts";
import { svClearWorld } from "./world.ts";
import {
  svCsqcActive,
  svCsqcCarryFlags,
  svCsqcIsEntity,
  svCsqcReset,
  svCsqcSnapshot,
  svCsqcWriteEntities,
} from "./csqc.ts";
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
import { sv_altnoclip, svPlayerTickOrigin, svSetIdealPitch } from "./player.ts";
import {
  svAntilagClear,
  svAntilagInit,
  svAntilagRecordPlayer,
  svAntilagRecordTick,
} from "./antilag.ts";
import { svLoadNav } from "./nav_graph.ts";
import { hostState, hostTiming } from "../host/host_state.ts";
import { perfMark, perfMeasure } from "../platform/perf_marks.ts";
import { prGlobalStruct, qcvm } from "../vm/progs_state.ts";
import { comArgsState } from "../console/args_state.ts";
import type { Edict } from "../vm/progs.ts";
import type { EntityState } from "../sim/engine_defs.ts";
import type {
  DebugEdict,
  DebugServerView,
} from "../platform/ports/render_port.ts";
import type { PacketEntities } from "../net/protocol/protocol_defs.ts";
import type { MLeaf, MNode, Model } from "../sim/model/types.ts";
import type { NetSocket } from "../net/socket.ts";
import type { Vec3Read } from "../sim/mathlib.ts";
import { CONTENTS_SOLID } from "../sim/model/bspfile.ts";
import { progsDeps } from "../vm/progs.ts";
import type { GameModule } from "../game-api/game_module.ts";
import { serverSkill } from "../vm/progs_state.ts";

/** What spawning a server calls in host_frame.ts, which imports this module. */
export interface SvMainDeps {
  /** host.c: frees the map's memory before a new one loads */
  hostClearMemory(): void;
}

export const svMainDeps: SvMainDeps = {
  hostClearMemory: () => sysError("Host_ClearMemory: not registered"),
};

/** Fills svMainDeps; the wiring calls it (src/wire/server.ts). */
export function svMainInstall(deps: SvMainDeps): void {
  Object.assign(svMainDeps, deps);
}

/**
 * The game module the server runs, or null: svInit's argument. Tests that
 * don't call svInit assign it.
 */
export const svGame: { module: GameModule | null } = { module: null };

// Module-level state

// The edicts svSpawnServer allocates up front; more are added on demand
// (progs.ts edGrowEdicts). Not in C, which allocates sv.max_edicts.
const SV_INITIAL_EDICTS = 1024;

const localmodels = new Array(MAX_MODELS);
for (let i = 0; i < MAX_MODELS; i++) {
  localmodels[i] = "*" + i;
}

// PVS culling state (from WinQuake/sv_main.c)
// The PVS must include a small area around the client to allow head bobbing
// or other small motion on the client side.
// C sizes fatpvs from a fixed MAX_MAP_LEAFS. Like Ironwail, the port sizes it
// from the world model's leaf count instead (svAllocFatPVS at map load), so
// a map with more leafs than any fixed limit still gets a full PVS.
let fatbytes = 0;
let fatpvs = new Uint8Array(0);

/**
 * Not in C. Grows fatpvs to hold the PVS of the given world model; it never
 * shrinks, so it allocates only when a map has more leafs than any before it.
 */
function svAllocFatPVS(worldmodel: Model): void {
  const bytes = (worldmodel.numleafs + 31) >> 3;
  if (bytes > fatpvs.length) {
    fatpvs = new Uint8Array(bytes);
  }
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
  player: () => hostState.svPlayer,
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

// FRAME UPDATES

/** @see WinQuake/sv_main.c SV_ClearDatagram */
export function svClearDatagram() {
  szClear(sv.datagram);
  sv.datagram.overflowed = false;
  svMulticastClear();
  svClearDatagramMarks(); // PROTO-1
}

/**
 * Not in C: records where other clients are sent each player this tick, for
 * antilag.ts to rewind hitscan to (svWritePlayersToClient's origin)
 */
function svRecordPlayers(): void {
  svAntilagRecordTick(sv.time);
  for (let j = 0; j < svs.maxclients; j++) {
    const cl = svs.clients[j];
    if (cl.active === false || cl.spawned === false) continue;
    const ent = cl.edict;
    if (ent == null || ent.v == null) continue;
    svAntilagRecordPlayer(j, svPlayerTickOrigin(cl));
  }
}

/** @see WinQuake/sv_main.c SV_SendClientMessages */
export function svSendClientMessages() {
  // update frags, names, etc
  svUpdateToReliableMessages();

  svBuildEntityCandidates();
  svEcValid = true;
  svRecordPlayers();

  // build individual updates
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];

    if (!client.active) {
      continue;
    }

    if (client.spawned) {
      // effect names numbered since this client signed on
      if (client.particleidx < MAX_PARTICLETYPES) {
        svSendParticlePrecaches(client);
      }
      svSendCsprogs(client);
      if (!svSendClientDatagram(client)) {
        continue;
      }
    } else {
      // the player isn't totally in the game yet
      // send small keepalive messages if too much time has passed
      // send a full message when the next signon stage has been requested
      // some other message data (name changes, etc) may accumulate
      // between signon stages
      if (!client.sendsignon) {
        if (hostTiming.realtime - client.lastMessage > 5) {
          svSendNop(client);
        }
        continue; // don't send out non-signon messages
      }

      // johnfitz/Ironwail: the signon goes out one buffer per message.
      // Ironwail sends several at once to a local client; here a buffer
      // is about half of client.message, so two rarely fit anyway.
      if (client.sendsignon === PRESPAWN_SIGNONBUFS) {
        if (client.signonidx < sv.numSignonBuffers) {
          const signon = sv.signonBuffers[client.signonidx];
          if (
            client.message.cursize + signon.cursize <= client.message.maxsize
          ) {
            szWrite(client.message, signon.data, signon.cursize);
            client.signonidx++;
          }
        }

        if (client.signonidx === sv.numSignonBuffers) {
          client.sendsignon = PRESPAWN_SIGNONMSG;
        }
      }

      // QSS's particle precaches, over as many messages as they take
      if (
        client.sendsignon === PRESPAWN_SIGNONMSG &&
        svSendParticlePrecaches(client)
      ) {
        if (client.message.cursize + 2 < client.message.maxsize) {
          msgWriteByte(client.message, svc_signonnum);
          msgWriteByte(client.message, 2);
          client.sendsignon = PRESPAWN_FLUSH;
        }
      }
    }

    // check for an overflowed message
    if (client.message.overflowed) {
      svDropClient(client, true);
      client.message.overflowed = false;
      continue;
    }

    if (client.message.cursize || client.dropasap) {
      if (!netCanSendMessage(client.netconnection)) {
        continue;
      }

      if (client.dropasap) {
        svDropClient(client, false); // went to another level
      } else {
        // Reliable bytes count against the budget but are never held back
        // (QW chokes them with the packet). The signon isn't counted, or a
        // low rate would stall the first snapshots behind it.
        const length = client.message.cursize;
        if (netSendMessage(client.netconnection, client.message) === -1) {
          svDropClient(client, true);
        } else if (client.spawned) {
          svRateCharge(client, length);
        }
        szClear(client.message);
        client.lastMessage = hostTiming.realtime;
        if (client.sendsignon === PRESPAWN_FLUSH) {
          client.sendsignon = PRESPAWN_DONE;
        }
      }
    }
  }

  svEcValid = false;

  // clear muzzle flashes
  svCleanupEnts();
}

/** Chunks of the program a loopback client is sent per frame: memory has no budget */
const CSPROGS_LOOPBACK_CHUNKS = 8;

/**
 * Not in C: sends a client the next chunks of the csprogs.dat it asked for
 * (ICARO_EXT_CSDOWNLOAD), or the refusal. They go in the reliable message
 * when it is empty, a chunk a frame to a network client whose budget has no
 * debt, so the snapshots keep theirs.
 */
function svSendCsprogs(client: Client): void {
  const pos = client.csdownloadPos;
  if (pos === CSDOWNLOAD_NONE) return;
  const msg = client.message;
  if (msg.cursize !== 0 || netCanSendMessage(client.netconnection) === false) {
    return;
  }
  if (pos === CSDOWNLOAD_REFUSE) {
    msgWriteByte(msg, svc_icaro_ext);
    msgWriteShort(msg, ICARO_EXT_CSPROGS);
    msgWriteShort(msg, 4);
    msgWriteLong(msg, CSPROGS_REFUSED);
    client.csdownloadPos = CSDOWNLOAD_NONE;
    return;
  }
  const data = sv.csprogsData;
  if (data === null) {
    client.csdownloadPos = CSDOWNLOAD_NONE;
    return;
  }
  const loopback = client.netconnection!.driver === 0;
  if (loopback === false && client.cleartime > netState.netTime) return;
  let offset = pos;
  const chunks = loopback ? CSPROGS_LOOPBACK_CHUNKS : 1;
  for (let i = 0; i < chunks && offset < data.length; i++) {
    const n = Math.min(CSPROGS_CHUNK_BYTES, data.length - offset);
    msgWriteByte(msg, svc_icaro_ext);
    msgWriteShort(msg, ICARO_EXT_CSPROGS);
    msgWriteShort(msg, 4 + n);
    msgWriteLong(msg, offset);
    szWrite(msg, data.subarray(offset, offset + n), n);
    offset += n;
  }
  client.csdownloadPos = offset < data.length ? offset : CSDOWNLOAD_NONE;
}

/**
 * The longest //sts string sent, so its line fits the client's 1023
 * character stuffcmd buffer: a longer one would lose its newline there.
 */
const MAX_STAT_STRING = 1000;

// SV_CalcStats' results (Ironwail's stack arrays)
const svStatsi = new Int32Array(MAX_CL_STATS);
const svStatsf = new Float32Array(MAX_CL_STATS);
const svStatss = new Array<string>(MAX_CL_STATS).fill("");

/**
 * Ironwail sv_main.c SV_CalcStats, the custom stats only: the built-in ones
 * go in svc_clientdata, and svWriteStats sends nothing below STAT_NONCLIENT.
 * A field outside the edict, which reads stray memory in C, is skipped.
 * @see Ironwail Quake/sv_main.c SV_CalcStats
 */
function svCalcStats(client: Client): void {
  const ent = client.edict!;
  svStatsi.fill(0);
  svStatsf.fill(0);
  svStatss.fill("");

  for (let i = 0; i < svCustomstats.length; i++) {
    const stat = svCustomstats[i];
    const idx = stat.idx;
    // globalstat reads a global, the same for every client
    const global = stat.glob !== undefined;
    const floats = global ? qcvm.prGlobalsFloat : ent._floatView;
    const ints = global ? qcvm.prGlobalsInt : ent._intView;
    const fld = global ? stat.glob! : stat.fld;
    if (fld < 0 || fld + (stat.type === ev_vector ? 3 : 1) > ints.length) {
      continue;
    }
    switch (stat.type) {
      case ev_ext_integer:
        svStatsi[idx] = ints[fld];
        break;
      case ev_entity: {
        // C's NUM_FOR_EDICT range check: a number past the edicts would
        // otherwise be a TypeError here
        const e = prProgToEdict(ints[fld]);
        if (e === undefined) {
          prHostError("prNumForEdict: bad pointer");
        }
        svStatsi[idx] = prNumForEdict(e);
        break;
      }
      case ev_float:
        svStatsf[idx] = floats[fld];
        break;
      case ev_vector:
        // past the last stat C writes beyond the arrays; these drop it
        svStatsf[idx] = floats[fld];
        svStatsf[idx + 1] = floats[fld + 1];
        svStatsf[idx + 2] = floats[fld + 2];
        break;
      case ev_string: // clientstat refuses it, as in Ironwail
        svStatss[idx] = prGetString(ints[fld]);
        break;
    }
  }
}

/**
 * Ironwail sv_main.c SV_WriteStats: the custom stats that changed, as
 * svc_updatestat below MAX_CL_BASE_STATS and otherwise as the stuffed text
 * "//st" and "//sts", which clients parse and other engines skip as comments.
 * @see Ironwail Quake/sv_main.c SV_WriteStats
 */
function svWriteStats(client: Client): void {
  svCalcStats(client);

  for (let i = STAT_NONCLIENT; i < MAX_CL_STATS; i++) {
    // small cleanup
    if (svStatsi[i] === 0) {
      svStatsi[i] = qFloatToInt(svStatsf[i]);
    } else {
      svStatsf[i] = 0;
    }
    const statsi = svStatsi[i];
    const statsf = svStatsf[i];

    if (statsi !== client.oldstatsI[i] || statsf !== client.oldstatsF[i]) {
      client.oldstatsI[i] = statsi;
      client.oldstatsF[i] = statsf;

      if (statsi !== statsf && statsf !== 0) {
        // didn't round nicely, so send as a float
        msgWriteByte(client.message, svc_stufftext);
        msgWriteString(
          client.message,
          "//st " + i + " " + qFormatFloat("g", 0, -1, -1, statsf) + "\n",
        );
      } else if (i < MAX_CL_BASE_STATS) {
        msgWriteByte(client.message, svc_updatestat);
        msgWriteByte(client.message, i);
        msgWriteLong(client.message, statsi);
      } else {
        msgWriteByte(client.message, svc_stufftext);
        msgWriteString(client.message, "//st " + i + " " + statsi + "\n");
      }
    }

    if (svStatss[i] !== client.oldstatsS[i]) {
      client.oldstatsS[i] = svStatss[i];
      // Deviation: Ironwail sends the string as it is. A quote would end it
      // early and a long one would not fit the client's buffer.
      const value = svStatss[i].replaceAll('"', "'")
        .substring(0, MAX_STAT_STRING);
      msgWriteByte(client.message, svc_stufftext);
      msgWriteString(client.message, "//sts " + i + ' "' + value + '"\n');
    }
  }
}

/**
 * Ironwail sv_main.c SV_WriteUnderwaterOverride: tells the client when the
 * forced underwater state (sv_phys.ts svPhysicsClient) changes.
 * @see Ironwail Quake/sv_main.c SV_WriteUnderwaterOverride
 */
function svWriteUnderwaterOverride(client: Client): void {
  const ent = client.edict;
  if (ent === null || ent.sendforcewater === false) {
    return;
  }

  ent.sendforcewater = false;
  msgWriteByte(client.message, svc_stufftext);
  msgWriteString(client.message, `//v_water ${ent.forcewater ? 1 : 0}\n`);
}

/** @see WinQuake/sv_main.c SV_UpdateToReliableMessages */
export function svUpdateToReliableMessages() {
  svCheckMovevars();

  // check for changes to be sent over the reliable streams
  for (let i = 0; i < svs.maxclients; i++) {
    const hclient = svs.clients[i];

    if (hclient.edict && hclient.oldFrags !== hclient.edict.v.frags) {
      for (let j = 0; j < svs.maxclients; j++) {
        const client = svs.clients[j];
        if (!client.active) {
          continue;
        }
        msgWriteByte(client.message, svc_updatefrags);
        msgWriteByte(client.message, i);
        msgWriteShort(client.message, hclient.edict.v.frags);
      }

      hclient.oldFrags = hclient.edict.v.frags;
    }
  }

  for (let j = 0; j < svs.maxclients; j++) {
    const client = svs.clients[j];
    if (!client.active) {
      continue;
    }
    // Deviation: Ironwail writes stats from serverinfo on, where
    // hostSpawnF's szClear can drop one it has recorded as sent. Here
    // they wait for "begin". Nothing is written when nothing is registered.
    if (client.spawned && svCustomstats.length > 0) {
      svWriteStats(client);
    }
    // The same deviation as the stats: Ironwail writes this before "begin"
    // too, where it could be lost to that szClear.
    if (client.spawned) {
      svWriteUnderwaterOverride(client);
    }
    szWrite(
      client.message,
      sv.reliableDatagram.data,
      sv.reliableDatagram.cursize,
    );
  }

  szClear(sv.reliableDatagram);
  sv.reliableDatagram.overflowed = false;
}

// The PVS must include a small area around the client to allow head bobbing
// or other small motion on the client side. Otherwise, a bob might cause an
// entity that should be visible to not show up, especially when the bob
// crosses a waterline.

/**
 * Recursively accumulates PVS bits from leafs within 8 units of the point.
 * @see WinQuake/sv_main.c SV_AddToFatPVS
 */
function svAddToFatPVS(org: Vec3Read, node: MNode | MLeaf): void {
  while (true) {
    // if this is a leaf, accumulate the pvs bits
    if (node.contents < 0) {
      if (node.contents !== CONTENTS_SOLID) {
        const pvs = modLeafPVS(node as MLeaf, sv.worldmodel!);
        for (let i = 0; i < fatbytes; i++) {
          fatpvs[i] |= pvs[i];
        }
      }

      return;
    }

    const plane = (node as MNode).plane!;
    const d = dotProduct(org, plane.normal) - plane.dist;

    if (d > 8) {
      node = (node as MNode).children[0]!;
    } else if (d < -8) {
      node = (node as MNode).children[1]!;
    } else {
      // go down both sides
      svAddToFatPVS(org, (node as MNode).children[0]!);
      node = (node as MNode).children[1]!;
    }
  }
}

/**
 * The map's skyroom for the server: worldspawn "skyroom" or "_skyroom",
 * "x y z paralax" (the rest is the renderer's), or null.
 *
 * @see Quakespasm-Spiked Quake/sv_main.c SV_SetupSkyRoom
 */
export function svParseSkyRoom(
  entities: string | null | undefined,
): Float32Array | null {
  let room: Float32Array | null = null;
  parseWorldspawn(entities, (key, value) => {
    if (key !== "skyroom") return;
    const args = value.trim().split(/\s+/);
    room = new Float32Array(4);
    for (let i = 0; i < 4 && i < args.length; i++) room[i] = qAtof(args[i]);
  });
  return room;
}

const _skyroomOrg = new Float32Array(3);

/**
 * Adds what the skyroom's camera sees to the PVS svFatPVS(org) returned, so
 * the entities in it are sent.
 *
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
export function svAddSkyRoomToPVS(org: Vec3Read): void {
  const room = sv.skyroomPos;
  if (room === null) return;
  for (let i = 0; i < 3; i++) _skyroomOrg[i] = room[i] + room[3] * org[i];
  svAddToFatPVS(_skyroomOrg, sv.worldmodel!.nodes![0]);
}

/**
 * Calculates a PVS that is the inclusive or of all leafs within 8 pixels of the
 * given point.
 * @see WinQuake/sv_main.c SV_FatPVS
 */
export function svFatPVS(org: Vec3Read): Uint8Array {
  svAllocFatPVS(sv.worldmodel!); // no-op unless the map is new and bigger
  fatbytes = (sv.worldmodel!.numleafs + 31) >> 3;
  fatpvs.fill(0, 0, fatbytes);
  svAddToFatPVS(org, sv.worldmodel!.nodes![0]);
  return fatpvs;
}

/**
 * Writes part of a packetentities message.
 * Can delta from either a baseline or a previous packet_entity.
 * Ported from: QW/server/sv_ents.c
 * @see QW/server/sv_ents.c SV_WriteDelta
 */
function svWriteDelta(
  from: EntityState,
  to: EntityState,
  msg: SizeBufLike,
  force: boolean,
): void {
  // send an update
  let bits = 0;

  for (let i = 0; i < 3; i++) {
    const miss = to.origin[i] - from.origin[i];
    if (miss < -0.1 || miss > 0.1) {
      bits |= PE_ORIGIN1 << i;
    }
  }

  if (to.angles[0] !== from.angles[0]) {
    bits |= PE_ANGLE1;
  }

  if (to.angles[1] !== from.angles[1]) {
    bits |= PE_ANGLE2;
  }

  if (to.angles[2] !== from.angles[2]) {
    bits |= PE_ANGLE3;
  }

  if (to.colormap !== from.colormap) {
    bits |= PE_COLORMAP;
  }

  if (to.skin !== from.skin) {
    bits |= PE_SKIN;
  }

  if (to.frame !== from.frame) {
    bits |= PE_FRAME;
  }

  if (to.effects !== from.effects) {
    bits |= PE_EFFECTS;
  }

  if (to.modelindex !== from.modelindex) {
    bits |= PE_MODEL;
  }

  if (
    to.solid !== from.solid || ((to.solid & PS_BOX) && !svSameBox(from, to))
  ) {
    bits |= PE_SOLID;
  }

  if (to.alpha !== from.alpha) {
    bits |= PE_ALPHA;
  }

  // Ironwail sv_main.c SV_WriteEntitiesToClient: U_FRAME2
  if ((bits & PE_FRAME) && ((to.frame | 0) & 0xFF00)) {
    bits |= PE_FRAME2;
  }

  // Check if the second byte of bits is needed
  if (bits & 0xFF00) {
    bits |= PE_MOREBITS;
  }

  // write the message
  if (to.number === 0) {
    sysError("SV_WriteDelta: unset entity number");
  }
  if (to.number > PE_ENT_MASK) {
    sysError("SV_WriteDelta: entity number > " + PE_ENT_MASK);
  }

  if (bits === 0 && !force) {
    return; // nothing to send!
  }

  // the entity number, then the bits (see PE_* in protocol.ts)
  msgWriteShort(msg, to.number);
  msgWriteByte(msg, bits & 0xFF);
  if (bits & PE_MOREBITS) {
    msgWriteByte(msg, bits >> 8);
  }

  if (bits & PE_MODEL) {
    msgWriteShort(msg, to.modelindex);
  }
  if (bits & PE_FRAME) {
    msgWriteByte(msg, to.frame);
  }
  if (bits & PE_COLORMAP) {
    msgWriteByte(msg, to.colormap);
  }
  if (bits & PE_SKIN) {
    msgWriteByte(msg, to.skin);
  }
  if (bits & PE_EFFECTS) {
    msgWriteByte(msg, to.effects);
  }
  if (bits & PE_ORIGIN1) {
    msgWriteCoord(msg, to.origin[0]);
  }
  if (bits & PE_ANGLE1) {
    msgWriteAngle(msg, to.angles[0]);
  }
  if (bits & PE_ORIGIN2) {
    msgWriteCoord(msg, to.origin[1]);
  }
  if (bits & PE_ANGLE2) {
    msgWriteAngle(msg, to.angles[1]);
  }
  if (bits & PE_ORIGIN3) {
    msgWriteCoord(msg, to.origin[2]);
  }
  if (bits & PE_ANGLE3) {
    msgWriteAngle(msg, to.angles[2]);
  }
  if (bits & PE_SOLID) {
    msgWriteByte(msg, to.solid);
    if (to.solid & PS_BOX) {
      for (let i = 0; i < 3; i++) {
        msgWriteCoord(msg, to.mins[i]);
      }
      for (let i = 0; i < 3; i++) {
        msgWriteCoord(msg, to.maxs[i]);
      }
    }
  }
  if (bits & PE_ALPHA) {
    msgWriteByte(msg, to.alpha);
  }
  if (bits & PE_FRAME2) {
    msgWriteByte(msg, (to.frame | 0) >> 8);
  }
}

function svSameBox(a: EntityState, b: EntityState): boolean {
  return a.mins[0] === b.mins[0] && a.mins[1] === b.mins[1] &&
    a.mins[2] === b.mins[2] &&
    a.maxs[0] === b.maxs[0] && a.maxs[1] === b.maxs[1] &&
    a.maxs[2] === b.maxs[2];
}

/**
 * Fills in the PS_* byte and box that client-side prediction collides with.
 * Not in QuakeWorld, whose CL_SetSolidEntities guesses from the model (QW
 * never sets U_SOLID). Uses v.solid, never the model: corpses keep their
 * model but are SOLID_NOT. Mirrors the filters svClipToLinks applies when
 * clent moves, so the player doesn't collide with their own missiles or
 * with point-sized entities (nails, rockets) in prediction either.
 *
 * SOLID_BBOX and SOLID_SLIDEBOX entities get their v.mins/v.maxs as the box,
 * sent with the PS_* byte only when it changes: the client has no other way
 * to learn a monster's size, and setsize boxes don't follow from the model
 * (misc_explobox is 0..32 x 0..64, Chthon is 256 wide and 280 tall).
 */
export function svSetStateSolid(
  state: EntityState,
  ent: Edict,
  clent: Edict,
): void {
  let solid = 0;
  const s = ent.v.solid;
  const clprog = prEdictToProg(clent);

  if (
    (s === SOLID_BSP || s === SOLID_BBOX || s === SOLID_SLIDEBOX) &&
    ent.v.size[0] !== 0 && // points never interact
    ent.v.owner !== clprog && // don't clip against own missiles
    !(clent.v.owner !== 0 && clent.v.owner === prEdictToProg(ent))
  ) { // or owner
    solid = s === SOLID_BSP ? PS_BSP : PS_BOX;
  }

  if (solid === PS_BOX) {
    for (let i = 0; i < 3; i++) {
      state.mins[i] = ent.v.mins[i];
      state.maxs[i] = ent.v.maxs[i];
    }
  } else {
    // not .fill( 0 ): a call per entity per client costs more than six stores
    state.mins[0] = 0;
    state.mins[1] = 0;
    state.mins[2] = 0;
    state.maxs[0] = 0;
    state.maxs[1] = 0;
    state.maxs[2] = 0;
  }

  // sv_main.c SV_WriteEntitiesToClient: U_NOLERP, "don't mess up the
  // step animation"
  if (ent.v.movetype === MOVETYPE_STEP) {
    solid |= PS_NOLERP;
  }

  state.solid = solid;
}

// Largest single entry svWriteDelta can write: entity number short + 2
// bytes of bits + model short + frame, colormap, skin, effects + 3 coords
// (4 bytes each, msgWriteCoord) + 3 angles + PE_SOLID byte and box
// (6 coords) + alpha + frame high byte (PE_FRAME2)
const MAX_PACKETENTITY_BYTES = 2 + 2 + 2 + 4 + 3 * 4 + 3 + 1 + 6 * 4 + 1 + 1;

// Largest svc_playerinfo svWritePlayersToClient can write: svc + num + flags
// + origin + frame short + msec + usercmd (bits, 3 angle16, 3 moves, buttons,
// impulse) + velocity + model short + weaponframe short + skin, effects,
// teleport time, alpha
const MAX_PLAYERINFO_BYTES = 1 + 1 + 2 + 3 * 4 + 2 + 1 +
  (1 + 3 * 2 + 3 * 2 + 1 + 1) + 3 * 2 + 2 + 2 + 4;

// An empty packetentities: svc_deltapacketentities + sequence + terminator
const MIN_PACKETENTITIES_BYTES = 2 + 2;

// Past the last entity number, for the merges in svEmitPacketEntities
// (QW uses 9999, below MAX_EDICTS here)
const PE_NUM_END = MAX_EDICTS;

/**
 * Writes a delta update of a PacketEntities to the message.
 * Ported from: QW/server/sv_ents.c
 * @see QW/server/sv_ents.c SV_EmitPacketEntities
 */
export function svEmitPacketEntities(
  client: Client,
  to: PacketEntities,
  msg: SizeBufLike,
): void {
  let from: PacketEntities | null;
  let oldmax;

  // QW SV_EmitPacketEntities: the frame to delta from must still be in the
  // client's backup. clc_delta carries the sequence as one byte, so compare
  // modulo 256 (as clParsePacketEntities does); too old means a full update.
  let useDelta = client.deltaSequence !== -1;
  if (useDelta) {
    const age =
      ((client.outgoingSequence & 255) - (client.deltaSequence & 255)) & 255;
    if (age === 0 || age >= PE_UPDATE_BACKUP - 1) { // 0: the frame being built
      useDelta = false;
    }
  }

  // this is the frame that we are going to delta update from
  if (useDelta) {
    const fromframe = client.frames[client.deltaSequence & PE_UPDATE_MASK];
    from = fromframe.entities;
    oldmax = from.numEntities;

    msgWriteByte(msg, svc_deltapacketentities);
    msgWriteByte(msg, client.deltaSequence);
  } else {
    oldmax = 0; // no delta update
    from = null;

    msgWriteByte(msg, svc_packetentities);
  }

  // Entities numbered below `cursor` are deferred this frame: the client keeps
  // its copy of them and new ones are left out. A frame that overflows sets
  // the cursor to the first entity it could not send, so the next frame
  // starts there instead of re-sending the low numbers first. A sweep needs
  // ceil(entities / capacity) frames at worst, then the cursor returns to 0.
  const cursor = useDelta ? client.peCursor | 0 : 0; // a full update has nothing to defer to
  const newcount = to.numEntities;

  let newindex = 0; // read position in `to`
  let outindex = 0; // write position in `to`: deferred new entities leave gaps
  let oldindex = 0;

  // The last point at which the packet could end: the client would rebuild
  // at most MAX_PACKET_ENTITIES entities from it (see the overflow case below)
  let safesize = msg.cursize;
  let safeout = 0;
  let safeold = 0;
  let safenum = cursor; // an overflow before the first entry keeps the sweep where it was
  let overflow = false;

  while (newindex < newcount || oldindex < oldmax) {
    // sv_main.c SV_WriteEntitiesToClient stops with "packet overflow" when
    // the next entity might not fit. Keep 2 bytes for the terminator.
    if (msg.maxsize - msg.cursize < MAX_PACKETENTITY_BYTES + 2) {
      overflow = true;
      break;
    }

    const newnum = newindex >= newcount ?
      PE_NUM_END :
      to.entities[newindex].number;
    const oldnum = oldindex >= oldmax ?
      PE_NUM_END :
      from!.entities[oldindex].number;

    if (newnum === oldnum) {
      if (newnum < cursor) {
        // deferred: the client keeps what it has
        to.state(outindex++).copyFrom(from!.entities[oldindex]);
      } else {
        // delta update from old position
        svWriteDelta(
          from!.entities[oldindex],
          to.entities[newindex],
          msg,
          false,
        );
        if (outindex !== newindex) {
          to.state(outindex).copyFrom(to.entities[newindex]);
        }
        outindex++;
      }

      oldindex++;
      newindex++;
    } else if (newnum < oldnum) {
      // this is a new entity, send it from the baseline
      if (newnum >= cursor) {
        const ent = prEdictNum(newnum);
        svWriteDelta(ent.baseline, to.entities[newindex], msg, true);
        if (outindex !== newindex) {
          to.state(outindex).copyFrom(to.entities[newindex]);
        }
        outindex++;
      }

      newindex++;
    } else {
      // the old entity isn't present in the new message
      msgWriteShort(msg, oldnum | PE_REMOVE);
      oldindex++;
    }

    if (outindex + oldmax - oldindex <= MAX_PACKET_ENTITIES) {
      safesize = msg.cursize;
      safeout = outindex;
      safeold = oldindex;
      safenum = Math.min(
        newindex >= newcount ? PE_NUM_END : to.entities[newindex].number,
        oldindex >= oldmax ? PE_NUM_END : from!.entities[oldindex].number,
      );
    }
  }

  if (overflow) {
    conPrintf("packet overflow\n");

    // On the terminator the client keeps what it has read and copies the
    // rest of the old frame unchanged. Rewind to the last point where that
    // stays within MAX_PACKET_ENTITIES, and make this frame's snapshot match
    // what the client will hold, so later deltas from it stay in step. The
    // entities left out are sent on a later frame, starting at safenum.
    msg.cursize = safesize;
    let n = safeout;
    for (let j = safeold; j < oldmax; j++, n++) {
      to.state(n).copyFrom(from!.entities[j]);
    }
    to.numEntities = n;
    client.peCursor = safenum < PE_NUM_END ? safenum : 0;
  } else {
    to.numEntities = outindex;
    client.peCursor = 0;
  }

  msgWriteShort(msg, 0); // end of packetentities
}

/**
 * Not in C. PR_GetString( ofs ) === '' without building the string: the
 * offset is outside the strings in use, or the first byte is the terminator.
 */
function svStringIsEmpty(ofs: number): boolean {
  return ofs < 0 || ofs >= qcvm.prStringsSize ||
    qcvm.prStringsData[ofs] === 0;
}

// svBuildEntityCandidates
//
// Not in C. The entities SV_WriteEntitiesToClient can send, in order: not a
// player, with a model, or with a .customizeentityforclient that may give it
// one. That doesn't depend on the client, so
// svSendClientMessages builds the list once for all of them. Nothing it reads
// changes while the messages are built, except when svDropClient or a
// .customizeentityforclient runs QuakeC; they then clear svEcValid so the
// list is rebuilt for the clients after it.
const svEcEnts: Edict[] = [];
const svEcNums: number[] = [];
let svEcCount = 0;
let svEcValid = false;

function svBuildEntityCandidates() {
  let n = 0;

  // skip player entities (handled by svc_playerinfo), start after maxclients
  for (let e = svs.maxclients + 1; e < sv.numEdicts; e++) {
    const ent = prEdictNum(e);

    // ignore ents without visible models
    if (svHasNoModel(ent) && svCustomizer(ent) === 0) {
      continue;
    }

    svEcEnts[n] = ent;
    svEcNums[n] = e;
    n++;
  }

  svEcCount = n;
}

function svHasNoModel(ent: Edict): boolean {
  return ent.v.modelindex === 0 || svStringIsEmpty(ent.v.model);
}

// the entity's .customizeentityforclient function, or 0
export function svCustomizer(ent: Edict): number {
  const ofs = prExtfields.customizeentityforclient;
  return ofs < 0 || ent.free ? 0 : ent._fieldAccessor.getInt32(ofs);
}

/**
 * Runs an entity's .customizeentityforclient, with self the entity and other
 * the viewing player, to let QuakeC change how it looks to them. False when
 * it returns 0: they don't get the entity.
 * Quakespasm-Spiked sv_main.c SV_WriteEntitiesToClient
 */
export function svCustomizeEntity(func: number, ent: Edict, clent: Edict) {
  const globals = prGlobalStruct();
  const saveSelf = globals.self;
  const saveOther = globals.other;
  globals.self = prEdictToProg(ent);
  globals.other = prEdictToProg(clent);
  prExecuteProgram(func);
  const shown = qcvm.prGlobalsFloat![OFS_RETURN] !== 0;
  globals.self = saveSelf;
  globals.other = saveOther;
  svEcValid = false; // it may have changed any entity
  return shown && ent.free === false;
}

/**
 * Whether the fields that name a client keep an entity from this one.
 * Entity flags for a view model or the viewer's own body aren't in the
 * protocol, so, as Quakespasm-Spiked for a client without them, an entity
 * with a .viewmodelforclient goes to nobody, and one with an
 * .exteriormodeltoclient not to that client.
 * Quakespasm-Spiked sv_main.c SV_WriteEntitiesToClient
 */
function svHiddenFromClient(ent: Edict, viewer: number): boolean {
  const fields = prExtfields;
  const accessor = ent._fieldAccessor;
  if (
    fields.nodrawtoclient >= 0 &&
    accessor.getInt32(fields.nodrawtoclient) === viewer
  ) return true;
  if (fields.drawonlytoclient >= 0) {
    const only = accessor.getInt32(fields.drawonlytoclient);
    if (only !== 0 && only !== viewer) return true;
  }
  if (
    fields.viewmodelforclient >= 0 &&
    accessor.getInt32(fields.viewmodelforclient) !== 0
  ) return true;
  return fields.exteriormodeltoclient >= 0 &&
    accessor.getInt32(fields.exteriormodeltoclient) === viewer;
}

/**
 * The effect bits an entity is sent with. For the 2021 rerelease's progs, quad
 * and pent become blue and red and the other bits from 16 to 128 go, as in
 * Quakespasm-Spiked; otherwise Ironwail's effects mask applies.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_WriteEntitiesToClient
 */
function svWireEffects(value: number): number {
  let effects = value | 0;
  if (qcvm.brokenEffects === false) {
    return effects & qcvm.prEffectsMask;
  }
  if ((effects & 0xf0) !== 0) {
    effects &= ~0xf0;
    if (((value | 0) & EF_QEX_QUADLIGHT) !== 0) effects |= EF_BLUE;
    if (((value | 0) & EF_QEX_PENTALIGHT) !== 0) effects |= EF_RED;
  }
  return effects;
}

/**
 * Encodes the current state of the world as a svc_packetentities message.
 * Ported from: QW/server/sv_ents.c
 * @see WinQuake/sv_main.c SV_WriteEntitiesToClient
 */
export function svWriteEntitiesToClient(
  client: Client,
  clent: Edict,
  pvs: Uint8Array,
  msg: SizeBufLike,
): void {
  // this is the frame we are creating
  const frame = client.frames[client.outgoingSequence & PE_UPDATE_MASK];

  // put visible entities into the packetEntities snapshot
  const pack = frame.entities;
  pack.numEntities = 0;

  // the entities with visible models, which don't depend on the client
  if (svEcValid === false) {
    svBuildEntityCandidates();
  }

  const viewer = prEdictToProg(clent);
  // a client that takes CSQC entities gets those as updates (csqc.ts)
  const csqc = svCsqcActive(client);
  for (let c = 0; c < svEcCount; c++) {
    const e = svEcNums[c];
    const ent = svEcEnts[c];
    if (ent.free) continue; // by a customizer, since the list was built
    if (csqc && svCsqcIsEntity(ent)) continue;

    const custom = svCustomizer(ent);
    if (custom !== 0) {
      if (!svCustomizeEntity(custom, ent, clent)) continue;
      if (svHasNoModel(ent)) continue;
    }

    // PVS check - ignore if not touching a PV leaf
    let visible = false;
    for (let i = 0; i < ent.numLeafs; i++) {
      const leafnum = ent.leafnums[i];
      if (pvs[leafnum >> 3] & (1 << (leafnum & 7))) {
        visible = true;
        break;
      }
    }

    // C skips the entity here even when it touches MAX_ENT_LEAFS leafs,
    // where svFindTouchedLeafs stopped counting and the visible leaf may
    // be one it never recorded. Like Ironwail (ericw), always send those.
    if (!visible && ent.numLeafs < MAX_ENT_LEAFS) {
      continue;
    }
    if (svHiddenFromClient(ent, viewer)) continue;

    //johnfitz -- alpha (Ironwail sv_main.c SV_WriteEntitiesToClient)
    svUpdateEntAlpha(ent);

    const effects = svWireEffects(ent.v.effects);

    //don't send invisible entities unless they have effects
    if (ent.alpha === ENTALPHA_ZERO && effects === 0) {
      continue;
    }
    //johnfitz

    // add to the packetentities
    if (pack.numEntities >= MAX_PACKET_ENTITIES) {
      continue; // all full
    }

    const state = pack.state(pack.numEntities);
    pack.numEntities++;

    state.number = e;
    state.flags = 0;
    svSetStateSolid(state, ent, clent);
    state.origin[0] = ent.v.origin[0];
    state.origin[1] = ent.v.origin[1];
    state.origin[2] = ent.v.origin[2];
    state.angles[0] = ent.v.angles[0];
    state.angles[1] = ent.v.angles[1];
    state.angles[2] = ent.v.angles[2];
    state.modelindex = ent.v.modelindex;
    state.frame = ent.v.frame;
    state.colormap = ent.v.colormap;
    state.skin = ent.v.skin;
    state.effects = effects;
    state.alpha = ent.alpha;

    // QuakeSpasm sv_main.c: ent->scale from the "scale" field
    if (prExtfields.scale >= 0) {
      const scale = svEntScale(ent);
      if (scale !== ENTSCALE_DEFAULT) {
        svScaleNums[svScaleCount] = e;
        svScaleVals[svScaleCount] = scale;
        svScaleCount++;
      }
    }

    svAddLerpFinish(ent, e);
    svAddEntEffects(ent, e);
  }

  // Entity scale (ICARO_EXT_ENTSCALE), before the packet entities so that
  // their overflow handling leaves room for it
  if (svScaleCount > 0) {
    svWriteEntScale(msg);
  }
  // and the think intervals (ICARO_EXT_LERPFINISH), for the same reason
  if (svLerpCount > 0) {
    svWriteLerpFinish(msg);
  }
  if (svEffectCount > 0) {
    svWriteEntEffects(msg);
  }

  // encode the packet entities as a delta from the
  // last packetentities acknowledged by the client
  svEmitPacketEntities(client, pack, msg);
}

// The entities and players with a scale other than ENTSCALE_DEFAULT that
// this datagram sends (svWritePlayersToClient, svWriteEntitiesToClient)
const svScaleNums = new Uint16Array(MAX_EDICTS);
const svScaleVals = new Uint8Array(MAX_EDICTS);
let svScaleCount = 0;

// The entities and players this datagram sends whose think interval the
// client should know, with U_LERPFINISH's byte (svWriteLerpFinish)
const svLerpNums = new Uint16Array(MAX_EDICTS);
const svLerpVals = new Uint8Array(MAX_EDICTS);
let svLerpCount = 0;

// The entities and players this datagram sends that have a particle effect,
// each its number, trail and emit effect (svWriteEntEffects)
const svEffects = new Uint16Array(MAX_EDICTS * 3);
let svEffectCount = 0;

function svAddEntEffects(ent: Edict, num: number): void {
  const trail = svTrailEffect(ent);
  const emit = svEmitEffect(ent);
  if (trail === 0 && emit === 0) return;
  const i = 3 * svEffectCount++;
  svEffects[i] = num;
  svEffects[i + 1] = trail;
  svEffects[i + 2] = emit;
}

/** Writes ICARO_EXT_ENTEFFECTS (protocol.ts), as svWriteLerpFinish does */
function svWriteEntEffects(msg: SizeBufLike): void {
  const room = msg.maxsize - msg.cursize - ICARO_EXT_HEADER_BYTES -
    MIN_PACKETENTITIES_BYTES;
  let count = svEffectCount;
  if (count * 6 > room) {
    count = room > 0 ? (room / 6) | 0 : 0;
  }
  svEffectCount = 0;
  if (count === 0) {
    return;
  }
  msgWriteByte(msg, svc_icaro_ext);
  msgWriteShort(msg, ICARO_EXT_ENTEFFECTS);
  msgWriteShort(msg, count * 6);
  for (let i = 0; i < 3 * count; i++) {
    msgWriteShort(msg, svEffects[i]);
  }
}

/** A static entity's emit effect, right after its svc_spawnstatic2 */
export function svWriteStaticEffects(ent: Edict): void {
  const emit = svEmitEffect(ent);
  if (emit === 0) {
    return;
  }
  svReserveSignonSpace(ICARO_EXT_HEADER_BYTES + 2);
  msgWriteByte(sv.signon!, svc_icaro_ext);
  msgWriteShort(sv.signon!, ICARO_EXT_STATICEFFECTS);
  msgWriteShort(sv.signon!, 2);
  msgWriteShort(sv.signon!, emit);
}

/**
 * QuakeSpasm sv_main.c SV_WriteEntitiesToClient: U_LERPFINISH's byte for an
 * entity svPhysics marked, (byte)Q_rint((nextthink - sv.time) * 255).
 * Deliberate deviation: a 0 is sent as 1. It would make lerpfinish equal the
 * message time, and the client's blend 0/0 on a pose change at that time.
 */
function svAddLerpFinish(ent: Edict, num: number): void {
  if (ent.sendinterval === false) {
    return;
  }
  const x = Math.fround((ent.v.nextthink - sv.time) * 255);
  const time = ((x > 0 ? x + 0.5 : x - 0.5) | 0) & 0xff;
  svLerpNums[svLerpCount] = num;
  svLerpVals[svLerpCount] = time === 0 ? 1 : time;
  svLerpCount++;
}

/**
 * Writes ICARO_EXT_LERPFINISH (protocol.ts) with the entries collected for
 * this datagram, then empties the list. Entries that don't fit are left out
 * (the client assumes 0.1 s for those); room is kept for an empty
 * svc_packetentities after it.
 */
function svWriteLerpFinish(msg: SizeBufLike): void {
  const room = msg.maxsize - msg.cursize - ICARO_EXT_HEADER_BYTES -
    MIN_PACKETENTITIES_BYTES;
  let count = svLerpCount;
  if (count * 3 > room) {
    count = room > 0 ? (room / 3) | 0 : 0;
  }
  svLerpCount = 0;
  if (count === 0) {
    return;
  }
  msgWriteByte(msg, svc_icaro_ext);
  msgWriteShort(msg, ICARO_EXT_LERPFINISH);
  msgWriteShort(msg, count * 3);
  for (let i = 0; i < count; i++) {
    msgWriteShort(msg, svLerpNums[i]);
    msgWriteByte(msg, svLerpVals[i]);
  }
}

/**
 * Not in C: whether this server's stream carries entity scale, which is
 * QuakeSpasm's U_SCALE and B_SCALE (sent for any progs under protocol 666
 * or 999). Icaro sends it in svc_icaro_ext messages, under the optional
 * capability ICAP_OPT_ENTSCALE (protocol.ts), and only for a progs that
 * declares the "scale" field, so other streams don't change.
 */
function svEntScaleInUse() {
  return prExtfields.scale >= 0;
}

/**
 * QuakeSpasm sv_main.c SV_WriteEntitiesToClient: ENTSCALE_ENCODE of the
 * "scale" field, or ENTSCALE_DEFAULT when the progs lacks it. QuakeSpasm
 * stores it in ent->scale; nothing else here reads it, so it isn't kept.
 */
export function svEntScale(ent: Edict): number {
  if (prExtfields.scale < 0) {
    return ENTSCALE_DEFAULT;
  }
  return entScaleEncode(ent._fieldAccessor.getFloat(prExtfields.scale));
}

/**
 * Writes ICARO_EXT_ENTSCALE (protocol.ts) with the scales collected for this
 * datagram, then empties the list. Entries that don't fit are left out (the
 * client draws those at the default scale for this frame); room is kept for
 * an empty svc_packetentities after it.
 */
function svWriteEntScale(msg: SizeBufLike): void {
  const room = msg.maxsize - msg.cursize - ICARO_EXT_HEADER_BYTES -
    MIN_PACKETENTITIES_BYTES;
  let count = svScaleCount;
  if (count * 3 > room) {
    count = room > 0 ? (room / 3) | 0 : 0;
  }
  svScaleCount = 0;
  if (count === 0) {
    return;
  }
  msgWriteByte(msg, svc_icaro_ext);
  msgWriteShort(msg, ICARO_EXT_ENTSCALE);
  msgWriteShort(msg, count * 3);
  for (let i = 0; i < count; i++) {
    msgWriteShort(msg, svScaleNums[i]);
    msgWriteByte(msg, svScaleVals[i]);
  }
}

/**
 * QuakeSpasm pr_cmds.c PF_makestatic: B_SCALE. Icaro writes the scale as
 * ICARO_EXT_STATICSCALE right after the svc_spawnstatic2, when it isn't the
 * default; a client without ICAP_OPT_ENTSCALE skips it.
 */
export function svWriteStaticScale(ent: Edict): void {
  const scale = svEntScale(ent);
  if (scale === ENTSCALE_DEFAULT) {
    return;
  }
  svReserveSignonSpace(ICARO_EXT_HEADER_BYTES + 1);
  msgWriteByte(sv.signon!, svc_icaro_ext);
  msgWriteShort(sv.signon!, ICARO_EXT_STATICSCALE);
  msgWriteShort(sv.signon!, 1);
  msgWriteByte(sv.signon!, scale);
}

/**
 * Ironwail sv_main.c SV_WriteEntitiesToClient, which refreshes ent->alpha
 * from the progs field while it builds the entity list. Players are sent
 * with svc_playerinfo here, not in that list, so svWritePlayersToClient
 * and SV_WriteClientdataToMessage call this too. Ironwail's clientdata reads
 * the alpha from the previous frame's svWriteEntitiesToClient.
 */
function svUpdateEntAlpha(ent: Edict): void {
  if (prExtfields.alpha >= 0) {
    ent.alpha = entAlphaEncode(
      ent._fieldAccessor.getFloat(prExtfields.alpha),
    );
  }
}

/** @see WinQuake/sv_main.c SV_WriteClientdataToMessage */
export function svWriteClientdataToMessage(
  ent: Edict,
  msg: SizeBufLike,
): void {
  // send a damage message
  if (ent.v.dmg_take || ent.v.dmg_save) {
    const other = prProgToEdict(ent.v.dmg_inflictor);
    // Not in C, which reads stray memory: a Host_Error, not a TypeError
    if (other === undefined) {
      prHostError("bad dmg_inflictor edict number " + ent.v.dmg_inflictor);
    }
    msgWriteByte(msg, svc_damage);
    msgWriteByte(msg, ent.v.dmg_save);
    msgWriteByte(msg, ent.v.dmg_take);
    for (let i = 0; i < 3; i++) {
      msgWriteCoord(
        msg,
        other.v.origin[i] + 0.5 * (other.v.mins[i] + other.v.maxs[i]),
      );
    }

    ent.v.dmg_take = 0;
    ent.v.dmg_save = 0;
  }

  // send the current viewpos offset from the view entity
  // C: sv_player, the last client SV_RunClients ran, not ent
  svSetIdealPitch(hostState.svPlayer!);

  // a fixangle might get lost in a dropped packet. Oh well.
  // Not in C: revision 9 numbers the turn and repeats it in svc_icaro_teleport
  // until the client's moves have seen it (teleport.ts)
  const client = ent.index >= 1 && ent.index <= svs.maxclients ?
    svs.clients[ent.index - 1] :
    undefined;
  if (ent.v.fixangle !== 0) {
    msgWriteByte(msg, svc_setangle);
    for (let i = 0; i < 3; i++) {
      msgWriteAngle(msg, ent.v.angles[i]);
    }
    ent.v.fixangle = 0;
    if (client !== undefined) svTeleportNote(client, ent);
  }
  if (client !== undefined) svTeleportWrite(client, msg);

  let bits = 0;

  if (ent.v.view_ofs[2] !== DEFAULT_VIEWHEIGHT) {
    bits |= SU_VIEWHEIGHT;
  }

  if (ent.v.idealpitch !== 0) {
    bits |= SU_IDEALPITCH;
  }

  // stuff the sigil bits into the high bits of items for sbar, or else
  // mix in the optional mission-pack items2 field
  let items;
  if (prExtfields.items2 >= 0) {
    const value = ent._fieldAccessor.getFloat(prExtfields.items2) | 0;
    items = (ent.v.items | 0) | (value << 23);
  } else {
    const serverflags =
      (qcvm.prGlobalStruct !== null ? qcvm.prGlobalStruct.serverflags : 0) |
      0;
    items = (ent.v.items | 0) | (serverflags << 28);
  }

  bits |= SU_ITEMS;

  if ((ent.v.flags | 0) & FL_ONGROUND) {
    bits |= SU_ONGROUND;
  }

  if (ent.v.waterlevel >= 2) {
    bits |= SU_INWATER;
  }

  for (let i = 0; i < 3; i++) {
    if (ent.v.punchangle[i]) {
      bits |= SU_PUNCH1 << i;
    }
    if (ent.v.velocity[i]) {
      bits |= SU_VELOCITY1 << i;
    }
  }

  if (ent.v.weaponframe) {
    bits |= SU_WEAPONFRAME;
  }

  if (ent.v.armorvalue) {
    bits |= SU_ARMOR;
  }

  // always send weapon
  bits |= SU_WEAPON;

  //johnfitz -- PROTOCOL_FITZQUAKE (Ironwail; Icaro sends only these, see
  // SU_EXTEND1 in protocol.ts)
  svUpdateEntAlpha(ent);
  if ((bits & SU_WEAPONFRAME) && ((ent.v.weaponframe | 0) & 0xFF00)) {
    bits |= SU_WEAPONFRAME2;
  }
  if ((bits & SU_WEAPON) && ent.alpha !== ENTALPHA_DEFAULT) {
    bits |= SU_WEAPONALPHA; //for now, weaponalpha = client entity alpha
  }
  if (bits >= 65536) {
    bits |= SU_EXTEND1;
  }
  if (bits >= 16777216) {
    bits |= SU_EXTEND2;
  }
  //johnfitz

  // send the data
  msgWriteByte(msg, svc_clientdata);
  msgWriteShort(msg, bits & 0xFFFF);

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & SU_EXTEND1) {
    msgWriteByte(msg, (bits >> 16) & 0xFF);
  }
  if (bits & SU_EXTEND2) {
    msgWriteByte(msg, (bits >> 24) & 0xFF);
  }
  //johnfitz

  if (bits & SU_VIEWHEIGHT) {
    msgWriteChar(msg, ent.v.view_ofs[2]);
  }

  if (bits & SU_IDEALPITCH) {
    msgWriteChar(msg, ent.v.idealpitch);
  }

  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) {
      msgWriteChar(msg, ent.v.punchangle[i]);
    }
    if (bits & (SU_VELOCITY1 << i)) {
      msgWriteChar(msg, ent.v.velocity[i] / 16);
    }
  }

  // [always sent] if (bits & SU_ITEMS)
  msgWriteLong(msg, items);

  if (bits & SU_WEAPONFRAME) {
    msgWriteByte(msg, ent.v.weaponframe);
  }
  if (bits & SU_ARMOR) {
    msgWriteByte(msg, ent.v.armorvalue);
  }
  // C writes a byte; PROTOCOL_ICARO a short (MAX_MODELS 4096). Ironwail
  // sends the high byte with SU_WEAPON2 instead.
  if (bits & SU_WEAPON) {
    msgWriteShort(msg, svModelIndex(prGetString(ent.v.weaponmodel)));
  }

  msgWriteShort(msg, ent.v.health);
  msgWriteByte(msg, ent.v.currentammo);
  msgWriteByte(msg, ent.v.ammo_shells);
  msgWriteByte(msg, ent.v.ammo_nails);
  msgWriteByte(msg, ent.v.ammo_rockets);
  msgWriteByte(msg, ent.v.ammo_cells);

  if (comArgsState.missionPack === false) {
    msgWriteByte(msg, ent.v.weapon);
  } else {
    // Mission pack: send weapon as bit index
    for (let i = 0; i < 32; i++) {
      if ((ent.v.weapon | 0) & (1 << i)) {
        msgWriteByte(msg, i);
        break;
      }
    }
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & SU_WEAPONFRAME2) {
    msgWriteByte(msg, (ent.v.weaponframe | 0) >> 8);
  }
  if (bits & SU_WEAPONALPHA) {
    msgWriteByte(msg, ent.alpha); //for now, weaponalpha = client entity alpha
  }
  //johnfitz
}

/** The Usercmd fields msgWriteDeltaUsercmd reads (client.ts owns the class) */
interface UsercmdLike {
  msec: number;
  angles: ArrayLike<number>;
  forwardmove: number;
  sidemove: number;
  upmove: number;
  buttons: number;
  impulse: number;
}

/**
 * Client plus lastcmd, which player.ts svReadClientMove adds the first
 * time it reads a move (Client does not declare it)
 */
type ClientLastCmd = Client & {
  lastcmd?: {
    forwardmove: number;
    sidemove: number;
    upmove: number;
    angles: ArrayLike<number>;
  } | null;
};

/**
 * QuakeWorld-style delta compression for usercmd_t
 * @see QW/client/common.c MSG_WriteDeltaUsercmd
 */
function msgWriteDeltaUsercmd(
  buf: SizeBufLike,
  from: UsercmdLike,
  cmd: UsercmdLike,
): void {
  let bits = 0;

  if (cmd.angles[0] !== from.angles[0]) {
    bits |= CM_ANGLE1;
  }
  if (cmd.angles[1] !== from.angles[1]) {
    bits |= CM_ANGLE2;
  }
  if (cmd.angles[2] !== from.angles[2]) {
    bits |= CM_ANGLE3;
  }
  if (cmd.forwardmove !== from.forwardmove) {
    bits |= CM_FORWARD;
  }
  if (cmd.sidemove !== from.sidemove) {
    bits |= CM_SIDE;
  }
  if (cmd.upmove !== from.upmove) {
    bits |= CM_UP;
  }
  if (cmd.buttons !== from.buttons) {
    bits |= CM_BUTTONS;
  }
  if (cmd.impulse !== from.impulse) {
    bits |= CM_IMPULSE;
  }

  msgWriteByte(buf, bits);

  if (bits & CM_ANGLE1) {
    msgWriteAngle16(buf, cmd.angles[0]);
  }
  if (bits & CM_ANGLE2) {
    msgWriteAngle16(buf, cmd.angles[1]);
  }
  if (bits & CM_ANGLE3) {
    msgWriteAngle16(buf, cmd.angles[2]);
  }
  if (bits & CM_FORWARD) {
    msgWriteShort(buf, cmd.forwardmove);
  }
  if (bits & CM_SIDE) {
    msgWriteShort(buf, cmd.sidemove);
  }
  if (bits & CM_UP) {
    msgWriteShort(buf, cmd.upmove);
  }
  if (bits & CM_BUTTONS) {
    msgWriteByte(buf, cmd.buttons);
  }
  if (bits & CM_IMPULSE) {
    msgWriteByte(buf, cmd.impulse);
  }
}

// null command for delta compression baseline
const nullcmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

// Cached player command for svWritePlayersToClient (avoid per-frame allocations)
const _playerCmd = {
  msec: 0,
  angles: new Float32Array(3),
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

/**
 * Player model index for checking if model changed
 * @see QW/server/sv_send.c sv_playermodel
 */
let svPlayermodel = 0;

/**
 * QuakeWorld-style player info for client-side prediction
 * @see QW/server/sv_ents.c SV_WritePlayersToClient
 */
export function svWritePlayersToClient(
  _client: Client,
  clent: Edict,
  pvs: Uint8Array,
  msg: SizeBufLike,
): void {
  // Find player model index if not cached
  if (svPlayermodel === 0) {
    // -1, no model's number, without a player model: each player's is sent
    const playerModel = svPlayerModel();
    svPlayermodel = playerModel !== null ? svModelIndex(playerModel) : -1;
  }

  svScaleCount = 0; // the scale list starts here (svWriteEntScale)
  svLerpCount = 0; // and the think interval list (svWriteLerpFinish)
  svEffectCount = 0;

  for (let j = 0; j < svs.maxclients; j++) {
    const cl = svs.clients[j] as ClientLastCmd;
    const ent = cl.edict;
    if (ent == null || ent.v == null) {
      continue;
    }

    // A client that left, or has not spawned yet, keeps the body the progs
    // left in its edict, as in QuakeSpasm, which sends every edict with a
    // model: otherwise it vanishes at once. It goes out as a dead player, so
    // the client neither moves it nor collides with it, from the edict's own
    // state, not the leaver's last move.
    const gone = cl.active === false || cl.spawned === false;
    if (gone && (ent.free || svHasNoModel(ent))) {
      continue;
    }

    // Visibility check (skip for self and spectators)
    if (ent !== clent) {
      // a player always gets their own state, which prediction needs
      const custom = svCustomizer(ent);
      if (custom !== 0 && !svCustomizeEntity(custom, ent, clent)) continue;
      if (svHiddenFromClient(ent, prEdictToProg(clent))) continue;

      // Check PVS - skip if not visible
      let i;
      for (i = 0; i < ent.numLeafs; i++) {
        const leafnum = ent.leafnums[i];
        if (pvs[leafnum >> 3] & (1 << (leafnum & 7))) {
          break;
        }
      }

      // Ironwail's MAX_ENT_LEAFS exception, as in SV_WriteEntitiesToClient
      if (i === ent.numLeafs && ent.numLeafs < MAX_ENT_LEAFS) {
        continue; // not visible
      }
    }

    // leave room for this player and an empty packetentities after it;
    // C has no playerinfo, so this mirrors its per-entity overflow check
    if (
      msg.maxsize - msg.cursize <
        MAX_PLAYERINFO_BYTES + MIN_PACKETENTITIES_BYTES
    ) {
      conPrintf("packet overflow\n");
      return;
    }

    // QuakeSpasm sends players with the other entities, U_SCALE included;
    // svWriteEntitiesToClient writes the list
    if (prExtfields.scale >= 0) {
      const scale = svEntScale(ent);
      if (scale !== ENTSCALE_DEFAULT) {
        svScaleNums[svScaleCount] = j + 1;
        svScaleVals[svScaleCount] = scale;
        svScaleCount++;
      }
    }
    svAddLerpFinish(ent, j + 1);
    svAddEntEffects(ent, j + 1);

    let pflags = PF_MSEC | PF_COMMAND;

    if (ent.v.modelindex !== svPlayermodel) {
      pflags |= PF_MODEL;
    }
    for (let i = 0; i < 3; i++) {
      if (ent.v.velocity[i] !== 0) {
        pflags |= PF_VELOCITY1 << i;
      }
    }

    const effects = svWireEffects(ent.v.effects);
    if (effects !== 0) {
      pflags |= PF_EFFECTS;
    }
    if (ent.v.skin !== 0) {
      pflags |= PF_SKINNUM;
    }
    if (ent.v.health <= 0 || gone) {
      pflags |= PF_DEAD;
    }
    if (ent.v.mins[2] !== -24) {
      pflags |= PF_GIB;
    }
    svUpdateEntAlpha(ent);
    if (ent.alpha !== ENTALPHA_DEFAULT) {
      pflags |= PF_ALPHA;
    }

    // For self, don't send msec/command (already known), but send weaponframe
    if (ent === clent) {
      pflags &= ~(PF_MSEC | PF_COMMAND);
      if (ent.v.weaponframe !== 0) {
        pflags |= PF_WEAPONFRAME;
      }
      // for prediction (pmove.ts pmNQPlayerMove)
      if (ent.v.movetype === MOVETYPE_NOCLIP) {
        pflags |= PF_NOCLIP;
      } else if (ent.v.movetype === MOVETYPE_FLY) {
        pflags |= PF_FLY;
      }
      // svAirMove's back-move lock after a teleporter, and waterjump
      if (ent.v.teleport_time > sv.time) {
        pflags |= PF_TELEPORT;
      }
    }

    msgWriteByte(msg, svc_playerinfo);
    msgWriteByte(msg, j);
    msgWriteShort(msg, pflags);

    // Not in QW: other players at this tick's time, however many of their
    // moves it holds (player.ts svPlayerTickOrigin)
    const origin = ent === clent || gone ?
      ent.v.origin :
      svPlayerTickOrigin(cl);
    for (let i = 0; i < 3; i++) {
      msgWriteCoord(msg, origin[i]);
    }

    msgWriteShort(msg, ent.v.frame); // QW: a byte (Ironwail's U_FRAME2)

    if (pflags & PF_MSEC) {
      // how old the state sent is: none once moved to the tick
      let msec = cl.moveAge !== 0 || gone ?
        0 :
        (1000 * (sv.time - (cl.localtime || 0))) | 0;
      if (msec > 255) {
        msec = 255;
      }
      if (msec < 0) {
        msec = 0;
      }
      msgWriteByte(msg, msec);
    }

    if (pflags & PF_COMMAND) {
      // Get the client's last command (reuse cached object)
      _playerCmd.msec = 0;
      // a gone client's last command is a stale one
      const lastcmd = gone ? null : cl.lastcmd;
      _playerCmd.forwardmove = lastcmd != null ? lastcmd.forwardmove : 0;
      _playerCmd.sidemove = lastcmd != null ? lastcmd.sidemove : 0;
      _playerCmd.upmove = lastcmd != null ? lastcmd.upmove : 0;
      // Deviation: QW's server never sends buttons. The jump bit (2) is
      // set while a held jump button can still act: not yet used (QC
      // clears FL_JUMPRELEASED when it jumps), or swimming. So the
      // client's extrapolation, which starts with the button released,
      // doesn't jump again for a held button.
      const jumps = !gone && ent.v.button2 !== 0 && ent.v.health > 0 &&
        ((ent.v.flags & FL_JUMPRELEASED) !== 0 || ent.v.waterlevel >= 2);
      _playerCmd.buttons = jumps ? 2 : 0;
      _playerCmd.impulse = 0;
      const cmd = _playerCmd;

      // Copy angles from edict if dead (don't show corpse looking around)
      if (ent.v.health <= 0 || gone) {
        cmd.angles[0] = 0;
        cmd.angles[1] = ent.v.angles[1];
        cmd.angles[2] = 0;
      } else if (cl.lastcmd) {
        cmd.angles[0] = cl.lastcmd.angles ? cl.lastcmd.angles[0] : 0;
        cmd.angles[1] = cl.lastcmd.angles ? cl.lastcmd.angles[1] : 0;
        cmd.angles[2] = cl.lastcmd.angles ? cl.lastcmd.angles[2] : 0;
      }

      msgWriteDeltaUsercmd(msg, nullcmd, cmd);
    }

    for (let i = 0; i < 3; i++) {
      if (pflags & (PF_VELOCITY1 << i)) {
        msgWriteShort(msg, ent.v.velocity[i]);
      }
    }

    if (pflags & PF_MODEL) {
      msgWriteShort(msg, ent.v.modelindex); // QW: a byte (MAX_MODELS 4096 here)
    }

    if (pflags & PF_SKINNUM) {
      msgWriteByte(msg, ent.v.skin);
    }

    if (pflags & PF_EFFECTS) {
      msgWriteByte(msg, effects);
    }

    if (pflags & PF_WEAPONFRAME) {
      msgWriteShort(msg, ent.v.weaponframe); // QW: a byte
    }

    if (pflags & PF_TELEPORT) {
      msgWriteByte(
        msg,
        Math.min(255, Math.ceil((ent.v.teleport_time - sv.time) * 100)),
      );
    }

    if (pflags & PF_ALPHA) {
      msgWriteByte(msg, ent.alpha);
    }
  }
}

// svSendClientDatagram

// Cached buffers for svSendClientDatagram (avoid per-frame allocations)
const _scdBuf = new Uint8Array(MAX_DATAGRAM);
const _scdMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _scdBuf,
  maxsize: MAX_DATAGRAM,
  cursize: 0,
};
const _scdOrg = new Float32Array(3);

// Cached buffers for svSendNop (avoid per-call allocations)
const _sendNopBuf = new Uint8Array(4);
const _sendNopMsg = {
  allowoverflow: false,
  overflowed: false,
  data: _sendNopBuf,
  maxsize: 4,
  cursize: 0,
};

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
 * The most a client's per-frame datagram may hold. FitzQuake/QuakeSpasm give
 * the local client MAX_DATAGRAM and every other client DATAGRAM_MTU, so a
 * network datagram isn't fragmented. Deliberate deviation: a network client's
 * driver knows the path's limit (WebTransport's maxDatagramSize, less the
 * transport header) and puts it in sock.maxdatagram, re-read every frame
 * because QUIC raises it as path MTU discovery probes. That is clamped to
 * [MAX_DATAGRAM_ID, DATAGRAM_MTU]; unknown is id's MAX_DATAGRAM. The floor keeps
 * room for the clientdata and an empty packetentities, which are written
 * unconditionally; a larger message than the path takes still goes out, on
 * the driver's reliable fallback.
 */
export function svClientDatagramSize(sock: NetSocket): number {
  // johnfitz -- if client is nonlocal, use smaller max size so packets aren't fragmented
  if (sock.address === "LOCAL") {
    return MAX_DATAGRAM;
  }

  const size = sock.maxdatagram;
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return MAX_DATAGRAM_ID;
  }

  return Math.min(DATAGRAM_MTU, Math.max(MAX_DATAGRAM_ID, Math.floor(size)));
}

/** QW/client/net_chan.c MAX_BACKUP: the bytes that may be owed */
const RATE_MAX_BACKUP = 200;
/**
 * Bytes a message costs beyond its payload: the channel byte and
 * [magic][sequence][ack] header (framing.ts), as QW counts its netchan
 * header and not UDP's
 */
const RATE_PACKET_OVERHEAD = 10;

/**
 * QW/client/net_chan.c Netchan_CanPacket: whether the client's budget allows
 * another packet at `now`
 */
export function svRateCanPacket(client: Client, now: number): boolean {
  return client.cleartime < now + RATE_MAX_BACKUP / client.rate;
}

/**
 * QW/client/net_chan.c Netchan_Transmit's cleartime: charges a message of
 * `length` bytes to a network client's budget. A paused server owes nothing,
 * as in C; loopback is memory and has no budget.
 */
export function svRateCharge(
  client: Client,
  length: number,
  now: number = netState.netTime,
): void {
  const sock = client.netconnection;
  if (sock === null || sock.driver === 0) return;
  if (sv.paused) {
    client.cleartime = now;
    return;
  }
  const time = (length + RATE_PACKET_OVERHEAD) / client.rate;
  client.cleartime = Math.max(client.cleartime, now) + time;
}

/**
 * Whether this frame's snapshot is held back, counting it if so
 * (QW/server/sv_send.c SV_SendClientMessages): the transport is backed up, or
 * the client's budget is spent. Loopback has no budget and counts nothing.
 */
function svChokeClient(client: Client): boolean {
  const sock = client.netconnection!;
  // refreshes netTime, the budget's clock
  const ready = netCanSendUnreliableMessage(sock);
  if (sock.driver === 0) return ready === false;
  if (
    ready === true &&
    (sv.paused || svRateCanPacket(client, netState.netTime))
  ) {
    return false;
  }
  client.chokecount++;
  return true;
}

/** @see WinQuake/sv_main.c SV_SendClientDatagram */
function svSendClientDatagram(client: Client): boolean {
  // QW-style send gating: skip building expensive per-frame datagrams and try
  // again next frame. What the frame's sv.datagram held is lost to a choked
  // client, as with a dropped packet (QW keeps a datagram per client).
  if (svChokeClient(client)) {
    // the SendFlags of this frame are cleared before the next one
    if (svCsqcActive(client)) svCsqcCarryFlags(client);
    return true;
  }

  _scdMsg.allowoverflow = false;
  _scdMsg.overflowed = false;
  _scdMsg.cursize = 0;
  // johnfitz/QuakeSpasm: a nonlocal client gets a smaller limit. The
  // playerinfo and packet entity writers stop at msg.maxsize and defer the
  // rest; sv.datagram is appended below, whole if it fits, else as many of
  // its first messages as fit (svCopyServerDatagram, PROTO-1).
  _scdMsg.maxsize = svClientDatagramSize(client.netconnection!);

  msgWriteByte(_scdMsg, svc_time);
  msgWriteFloat(_scdMsg, sv.time);

  // Write server sequence number for delta compression
  msgWriteByte(_scdMsg, svc_serversequence);
  msgWriteLong(_scdMsg, client.outgoingSequence);

  // before svc_clientdata, whose reader takes the acknowledgement
  if (client.moveSequence >= 0) {
    msgWriteByte(_scdMsg, svc_moveack);
    msgWriteShort(_scdMsg, client.moveSequence);
  }

  // Not in a loopback stream: nothing there counts it
  if (client.chokecount > 0) {
    msgWriteByte(_scdMsg, svc_chokecount);
    msgWriteByte(_scdMsg, Math.min(client.chokecount, 255));
    client.chokecount = 0;
  }

  svWriteClientdataToMessage(client.edict!, _scdMsg);

  // Send ping stat (average of recent ping samples, in milliseconds)
  if (client.numPings > 0) {
    let totalPing = 0;
    const count = Math.min(client.numPings, NUM_PING_TIMES);
    for (let i = 0; i < count; i++) {
      totalPing += client.pingTimes[i];
    }

    const pingMs = Math.round((totalPing / count) * 1000);
    if (pingMs !== client.oldPing) {
      msgWriteByte(_scdMsg, svc_updatestat);
      msgWriteByte(_scdMsg, STAT_PING);
      msgWriteLong(_scdMsg, pingMs);
      client.oldPing = pingMs;
    }
  }

  // Send player info for other players (QuakeWorld-style prediction)
  vectorAdd(client.edict!.v.origin, client.edict!.v.view_ofs, _scdOrg);
  const pvs = svFatPVS(_scdOrg);
  svAddSkyRoomToPVS(_scdOrg);
  svWritePlayersToClient(client, client.edict!, pvs, _scdMsg);

  // the program's own entities (SendEntity), before the packet entities
  // that take what the datagram has left
  if (svCsqcActive(client)) {
    svCsqcSnapshot(client, client.edict!, pvs);
    svCsqcWriteEntities(client, _scdMsg);
  }

  // QW-style delta-compressed entity updates
  svWriteEntitiesToClient(client, client.edict!, pvs, _scdMsg);

  // copy the private datagram if there is space
  svCopyClientDatagram(client.datagram, _scdMsg);

  // copy the server datagram if there is space
  svCopyServerDatagram(_scdMsg);

  // Record frame senttime and increment sequence
  client.frames[client.outgoingSequence & PE_UPDATE_MASK].senttime = sv.time;
  client.outgoingSequence++;

  // send the datagram
  const sendResult = netSendUnreliableMessage(client.netconnection, _scdMsg);
  if (sendResult === -1) {
    conPrintf(
      "SV_SendClientDatagram: NET_SendUnreliableMessage returned -1, dropping client %s\n",
      client.name,
    );
    svDropClient(client, true);
    return false;
  }
  svRateCharge(client, _scdMsg.cursize);

  return true;
}

/**
 * Send a nop message without trashing or sending the accumulated client
 * message buffer
 * @see WinQuake/sv_main.c SV_SendNop
 */
function svSendNop(client: Client): void {
  // Use cached buffer instead of allocating per-call
  _sendNopMsg.cursize = 0;

  msgWriteChar(_sendNopMsg, svc_nop);

  if (netSendUnreliableMessage(client.netconnection, _sendNopMsg) === -1) {
    svDropClient(client, true);
  }
  client.lastMessage = hostTiming.realtime;
}

/** @see WinQuake/sv_main.c SV_CleanupEnts */
function svCleanupEnts() {
  if (!sv.edicts || !sv.edicts[0]) {
    return;
  }

  // clear muzzle flashes from all edicts
  let ent = prNextEdict(sv.edicts[0]);
  for (let e = 1; e < sv.numEdicts; e++, ent = prNextEdict(ent)) {
    ent.v.effects = (ent.v.effects | 0) & ~EF_MUZZLEFLASH;
  }

  // and the SendFlags every client has taken (Quakespasm-Spiked)
  const flags = prExtfields.SendFlags;
  if (flags >= 0) {
    ent = prNextEdict(sv.edicts[0]);
    for (let e = 1; e < sv.numEdicts; e++, ent = prNextEdict(ent)) {
      ent._fieldAccessor.setFloat(flags, 0);
    }
  }
}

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
    svEcValid = false; // QuakeC may have changed any entity; rebuilt per client until the frame ends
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

/** @see WinQuake/sv_main.c SV_ModelIndex */
export function svModelIndex(name: string): number {
  if (!name || name.length === 0) {
    return 0;
  }

  for (let i = 0; i < MAX_MODELS && sv.modelPrecache[i] != null; i++) {
    if (sv.modelPrecache[i] === name) {
      return i;
    }
  }

  sysError("SV_ModelIndex: model " + name + " not precached");
  return 0;
}

/** The game's player model (C: "progs/player.mdl"), or null without one */
function svPlayerModel(): string | null {
  const game = svGame.module;
  return game !== null ? game.assets.playerModel : null;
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
  const clhost = clientHostState.host;
  if (clhost !== null && clhost.cls.state !== ca_dedicated) {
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

/**
 * Ironwail's size, about half the MAX_MSGLEN client message, so a buffer,
 * pending reliable data and the closing svc_signonnum fit in one message
 * (Ironwail: "QS has a MAX_DATAGRAM of 32000, try to play nice").
 */
export const SIGNON_SIZE = 31500;

// SV_AddSignonBuffer -- Ironwail
/** @see QuakeSpasm Quake/sv_main.c SV_AddSignonBuffer */
function svAddSignonBuffer() {
  if (sv.numSignonBuffers >= MAX_SIGNON_BUFFERS) {
    progsDeps.hostError("SV_AddSignonBuffer overflow\n");
  }

  const sb = new SizeBuf();
  sb.data = new Uint8Array(SIGNON_SIZE);
  sb.maxsize = SIGNON_SIZE;
  sv.signonBuffers[sv.numSignonBuffers++] = sb;
  sv.signon = sb;
}

// SV_ReserveSignonSpace -- Ironwail
//
// Starts a new signon buffer when the current one can't take numbytes more,
// so that no message is split across two buffers.
/** @see QuakeSpasm Quake/sv_main.c SV_ReserveSignonSpace */
export function svReserveSignonSpace(numbytes: number): void {
  if (sv.signon!.cursize + numbytes > sv.signon!.maxsize) {
    svAddSignonBuffer();
  }
}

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
  svPlayermodel = 0;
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

  // Ensure progs.ts has references to the canonical server objects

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

// Origin: WinQuake/cl_parse.c; QW/client/cl_ents.c; QW/client/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c
// parse a message received from the server

import {
  clAddEntityEffects,
  clEntityNum,
  clResetEntEffects,
  clTranslatePlayerSkin,
} from "../slots.ts";
import {
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  MAX_PARTICLETYPES,
} from "../../sim/engine_defs.ts";
import { clLerpAddSnapshot } from "../lerp.ts";
import {
  ENTALPHA_DEFAULT,
  entAlphaEncode,
  Entity,
  EntityState,
  ENTSCALE_DEFAULT,
  MAX_CL_STATS,
  MAX_EDICTS,
  MAX_MODELS,
  MAX_SCOREBOARD,
  MAX_SCOREBOARDNAME,
  MAX_SOUNDS,
  MAX_STYLESTRING,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_HEALTH,
  STAT_IDEALPITCH,
  STAT_ITEMS,
  STAT_MONSTERS,
  STAT_NAILS,
  STAT_PING,
  STAT_ROCKETS,
  STAT_SECRETS,
  STAT_SHELLS,
  STAT_VIEWHEIGHT,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
} from "../../sim/engine_defs.ts";
import { conDPrintf, conPrintf, conWarning } from "../../console/print.ts";
import {
  msgBeginReading,
  msgReadAngle,
  msgReadAngle16,
  msgReadByte,
  msgReadChar,
  msgReadCoord,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
} from "../../net/msg.ts";
import { msgWriteByte } from "../../net/msg_io.ts";
import { szClear } from "../../net/sizebuf.ts";
import {
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  type MsgAngleMode,
  type MsgCoordMode,
} from "../../net/msg_state.ts";
import { sysFloatTime } from "../../platform/sys.ts";
import { comEnsureFile, comFindFile } from "../../fs/game_files.ts";
import { urlCfgMapPathIsSafe } from "../../platform/sys.ts";
import { cbufAddServerText, cbufAddText } from "../../console/cmd.ts";
import {
  cmdAliasExists,
  cmdExecuteString,
  cmdFindCommand,
} from "../../console/cmd.ts";
import { cvarFindVar } from "../../console/cvar.ts";
import { srcCommand } from "../../console/cmd_state.ts";
import {
  B_ALPHA,
  B_LARGEFRAME,
  B_LARGEMODEL,
  B_SCALE,
  clc_nop,
  CM_ANGLE1,
  CM_ANGLE2,
  CM_ANGLE3,
  CM_BUTTONS,
  CM_FORWARD,
  CM_IMPULSE,
  CM_SIDE,
  CM_UP,
  CSQC_ENT_LONG,
  CSQC_ENT_REMOVE,
  DEFAULT_SOUND_PACKET_ATTENUATION,
  DEFAULT_SOUND_PACKET_VOLUME,
  DEFAULT_VIEWHEIGHT,
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_ENTSCALE,
  ICAP_OPT_LERPFINISH,
  ICAP_REQUIRED_KNOWN,
  ICARO_EXT_CSPROGS,
  ICARO_EXT_ENTEFFECTS,
  ICARO_EXT_ENTSCALE,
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
  PEXT1_CSQC,
  PEXT1_HLBSP,
  PEXT1_Q2BSP,
  PEXT1_Q3BSP,
  PEXT2_INFOBLOBS,
  PEXT2_MAXPLAYERS,
  PEXT2_NEWSIZEENCODING,
  PEXT2_PREDINFO,
  PEXT2_PRYDONCURSOR,
  PEXT2_REPLACEMENTDELTAS,
  PEXT2_SETANGLEDELTA,
  PEXT2_VOICECHAT,
  PF_ALPHA,
  PF_COMMAND,
  PF_EFFECTS,
  PF_MODEL,
  PF_MSEC,
  PF_SKINNUM,
  PF_TELEPORT,
  PF_VELOCITY1,
  PF_VELOCITY2,
  PF_VELOCITY3,
  PF_WEAPONFRAME,
  PRFL_24BITCOORD,
  PRFL_EDICTSCALE,
  PRFL_FLOATANGLE,
  PRFL_FLOATCOORD,
  PRFL_INT32COORD,
  PRFL_SHORTANGLE,
  PROTOCOL_FITZQUAKE,
  PROTOCOL_FTE_PEXT1,
  PROTOCOL_FTE_PEXT2,
  PROTOCOL_ICARO,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
  PS_BOX,
  SND_ATTENUATION,
  SND_FTE_MOREFLAGS,
  SND_LARGEENTITY,
  SND_LARGESOUND,
  SND_VOLUME,
  SU_AMMO2,
  SU_ARMOR,
  SU_ARMOR2,
  SU_CELLS2,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_NAILS2,
  SU_ONGROUND,
  SU_PUNCH1,
  SU_ROCKETS2,
  SU_SHELLS2,
  SU_VELOCITY1,
  SU_VIEWHEIGHT,
  SU_WEAPON,
  SU_WEAPON2,
  SU_WEAPONALPHA,
  SU_WEAPONFRAME,
  SU_WEAPONFRAME2,
  svc_achievement,
  svc_bf,
  svc_cdtrack,
  svc_centerprint,
  svc_chokecount,
  svc_clientdata,
  svc_cutscene,
  svc_damage,
  svc_deltapacketentities,
  svc_disconnect,
  svc_finale,
  svc_fog,
  svc_foundsecret,
  svc_icaro_ext,
  svc_icaro_teleport,
  svc_intermission,
  svc_killedmonster,
  svc_lightstyle,
  svc_localsound,
  svc_moveack,
  svc_nop,
  svc_packetentities,
  svc_particle,
  svc_playerinfo,
  svc_print,
  svc_sellscreen,
  svc_serverinfo,
  svc_serversequence,
  svc_setangle,
  svc_setpause,
  svc_setview,
  svc_signonnum,
  svc_skybox,
  svc_sound,
  svc_spawnbaseline,
  svc_spawnbaseline2,
  svc_spawnstatic,
  svc_spawnstatic2,
  svc_spawnstaticsound,
  svc_spawnstaticsound2,
  svc_stopsound,
  svc_stufftext,
  svc_temp_entity,
  svc_time,
  svc_updatecolors,
  svc_updatefrags,
  svc_updatename,
  svc_updatestat,
  svc_version,
  svcdp_csqcentities,
  svcdp_hidepic,
  svcdp_pointparticles,
  svcdp_pointparticles1,
  svcdp_precache,
  svcdp_showpic,
  svcdp_trailparticles,
  svcdp_updatestatbyte,
  svcfte_cgamepacket,
  svcfte_setangledelta,
  svcfte_spawnbaseline2,
  svcfte_spawnstatic2,
  svcfte_updateentities,
  svcfte_updatestatfloat,
  svcfte_updatestatstring,
  svcfte_voicechat,
  U_ALPHA,
  U_ANGLE1,
  U_ANGLE2,
  U_ANGLE3,
  U_COLORMAP,
  U_EFFECTS,
  U_EXTEND1,
  U_EXTEND2,
  U_FRAME,
  U_FRAME2,
  U_LERPFINISH,
  U_LONGENTITY,
  U_MODEL,
  U_MODEL2,
  U_MOREBITS,
  U_NOLERP,
  U_ORIGIN1,
  U_ORIGIN2,
  U_ORIGIN3,
  U_SCALE,
  U_SKIN,
  U_TRANS,
} from "../../net/protocol/protocol_defs.ts";
import {
  cl,
  clEnsureEntities,
  clEntities,
  clLightstyle,
  cls,
  clStaticEntities,
  Scoreboard,
} from "../session.ts";
import { SIGNONS } from "../../host/client_port.ts";
import { vectorCopy } from "../../sim/mathlib.ts";
import {
  vParseDamage,
  vStopPitchDrift,
  vUpdatePunchAngles,
} from "../view/view.ts";
import { modForName } from "../../sim/model/load.ts";
import {
  clAcknowledgeMove,
  clGetEntityFrame,
  clGetFrame,
  clGetIncomingSequence,
  clGetServerSequence,
  clSetPlayerInfo,
  clSetServerSequence,
  clSetServerState,
  clSetValidSequence,
  clTeleportNote,
} from "../predict/cl_pred.ts";
import { clientHostCalls } from "../host_calls.ts";
import { clientEffects } from "../effect_calls.ts";
import { clientScreen } from "../screen_calls.ts";

// QuakeWorld model precache indices (set during clParseServerInfo)
import { vid } from "../../platform/vid_state.ts";
import { clFrame, clParticles, clWorld } from "../frame.ts";
import { csqcNet } from "../csqc/net.ts";
import { csdlChunk } from "./csprogs_download.ts";
import { clState } from "../client_state.ts";
import {
  clFte,
  fteParseEntitiesUpdate,
  fteParseSpawnBaseline,
  fteReadAngle16,
  fteReadBaseline,
  fteReadUInt64,
  fteReset,
  fteSetStat,
  fteSkipSoundExtras,
  fteSyncItems,
} from "./fte.ts";
import {
  rAddEfrags,
  rClearLeafEfrags,
  rRemoveEfrags,
} from "../../render/frontend/efrags.ts";
import { localServer } from "../../host/local_server.ts";
import { qFloatToInt } from "../../vm/qc_sprintf.ts";
import { netIsLocalClientSocket } from "../../net/transports.ts";
import { netSendMessage } from "../../net/net_main.ts";
import {
  netDiagChoked,
  netDiagClearWindow,
  netDiagSetInvalid,
  netDiagSetLatency,
} from "../../net/diagnostics.ts";
import { clDemoFetchFile, clGetMessage } from "./demo.ts";
import { cl_shownet } from "../cvars.ts";
import { gameClientState } from "../../host/game_client.ts";
import {
  fogFillFrame,
  fogNewMap,
  fogParseServerMessage,
} from "../../render/frontend/fog.ts";
import {
  sLocalSound,
  sPrecacheSound,
  sStartSound,
  sStaticSound,
  sStopSound,
} from "../../audio/output.ts";
import {
  cdAudioPause,
  cdAudioPlay,
  cdAudioResume,
} from "../../platform/ports/audio_port.ts";
import { hostState } from "../../host/host_state.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { comArgsState } from "../../console/args_state.ts";
import { msgState } from "../../net/msg_state.ts";
import { perfMark, perfMeasure } from "../../platform/perf_marks.ts";

/** @see WinQuake/cl_parse.c svc_strings */
export const svcStrings = [
  "svc_bad",
  "svc_nop",
  "svc_disconnect",
  "svc_updatestat",
  "svc_version", // [long] server version
  "svc_setview", // [short] entity number
  "svc_sound", // <see code>
  "svc_time", // [float] server time
  "svc_print", // [string] null terminated string
  "svc_stufftext", // [string] stuffed into client\'s console buffer
  "svc_setangle", // [vec3] set the view angle to this absolute value

  "svc_serverinfo", // [long] version ...
  "svc_lightstyle", // [byte] [string]
  "svc_updatename", // [byte] [string]
  "svc_updatefrags", // [byte] [short]
  "svc_clientdata", // <shortbits + data>
  "svc_stopsound", // <see code>
  "svc_updatecolors", // [byte] [byte]
  "svc_particle", // [vec3] <variable>
  "svc_damage", // [byte] impact [byte] blood [vec3] from

  "svc_spawnstatic",
  "OBSOLETE svc_spawnbinary",
  "svc_spawnbaseline",

  "svc_temp_entity", // <variable>
  "svc_setpause",
  "svc_signonnum",
  "svc_centerprint",
  "svc_killedmonster",
  "svc_foundsecret",
  "svc_spawnstaticsound",
  "svc_intermission",
  "svc_finale", // [string] music [string] text
  "svc_cdtrack", // [byte] track [byte] looptrack
  "svc_sellscreen",
  "svc_cutscene",
];

/** @see WinQuake/cl_parse.c CL_ParseStartSoundPacket */
export function clParseStartSoundPacket(): void {
  const pos = _soundPos;

  const fieldMask = msgReadByte();
  // Quakespasm-Spiked reads these under any protocol; here only a stream with
  // FTE extensions sets the bits
  const more = clFte.pext2 !== 0 && (fieldMask & SND_FTE_MOREFLAGS) !== 0 ?
    fteReadUInt64() :
    0;

  let volume;
  if (fieldMask & SND_VOLUME) {
    volume = msgReadByte();
  } else {
    volume = DEFAULT_SOUND_PACKET_VOLUME;
  }

  let attenuation;
  if (fieldMask & SND_ATTENUATION) {
    attenuation = msgReadByte() / 64.0;
  } else {
    attenuation = DEFAULT_SOUND_PACKET_ATTENUATION;
  }
  if ((clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0) {
    fteSkipSoundExtras(fieldMask, more);
  }

  // Ironwail cl_parse.c: large entity / large sound flags
  let ent, ch;
  if (fieldMask & SND_LARGEENTITY) {
    ent = msgReadShort() & 0xFFFF;
    ch = msgReadByte();
  } else {
    const channel = msgReadShort() & 0xFFFF;
    ent = channel >> 3;
    ch = channel & 7;
  }

  let soundNum;
  if (fieldMask & SND_LARGESOUND) {
    soundNum = msgReadShort() & 0xFFFF;
  } else {
    soundNum = msgReadByte();
  }

  if (ent >= MAX_EDICTS) {
    clientHostCalls.hostError("CL_ParseStartSoundPacket: ent = %i", ent);
  }

  for (let i = 0; i < 3; i++) {
    pos[i] = msgReadCoord();
  }

  // null without audio output (sPrecacheSound): sStartSound skips it, as C does
  const sfx = cl.soundPrecache[soundNum] ?? null;

  // Debug: log parsed sound packet
  if (sfx !== null && cl_shownet.value >= 2) {
    conPrintf(
      "svc_sound: %s (num=%d ent=%d ch=%d)\n",
      sfx.name,
      soundNum,
      ent,
      ch,
    );
  }

  // CSQC_Event_Sound; its flags are the mask without its low byte
  const hook = clState.csqcEventSound;
  if (
    sfx !== null && hook !== null &&
    hook(ent, ch, sfx.name, volume, attenuation, pos, fieldMask >> 8)
  ) return;

  sStartSound(ent, ch, sfx, pos, volume / 255.0, attenuation);
}

// clParseLocalSound - for 2021 rerelease
//
// Ported from Ironwail's cl_parse.c.
/** @see QuakeSpasm Quake/cl_parse.c CL_ParseLocalSound */
function clParseLocalSound(): void {
  const fieldMask = msgReadByte();
  const soundNum = (fieldMask & SND_LARGESOUND) ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();

  // null without audio output (sPrecacheSound), or never in the sound list,
  // where C dereferences it
  const sfx = cl.soundPrecache[soundNum] ?? null;
  if (sfx !== null) sLocalSound(sfx.name);
}

// clKeepaliveMessage
//
// When the client is taking a long time to load stuff, send keepalive messages
// so the server doesn't disconnect.
let _keepaliveLastmsg = 0;
// netMessage is saved here while the queued messages are read (C's olddata)
let _keepaliveOlddata: Uint8Array | null = null;

/** @see WinQuake/cl_parse.c CL_KeepaliveMessage */
export function clKeepaliveMessage(): void {
  if (localServer().active) {
    return; // no need if server is local
  }
  if (cls.demoplayback) {
    return;
  }

  // read messages from server, should just be nops
  const oldsize = msgState.netMessage.cursize;
  if (
    _keepaliveOlddata === null ||
    _keepaliveOlddata.length < msgState.netMessage.data.length
  ) {
    _keepaliveOlddata = new Uint8Array(msgState.netMessage.data.length);
  }
  _keepaliveOlddata.set(msgState.netMessage.data.subarray(0, oldsize));

  let ret;
  do {
    ret = clGetMessage();
    switch (ret) {
      case 0:
        break; // nothing waiting
      case 1:
        clientHostCalls.hostError("CL_KeepaliveMessage: received a message");
        break;
      case 2:
        // C reads the byte with MSG_ReadByte, which would move the
        // read cursor of the message being parsed; peek at it instead.
        // clGetMessage has already dropped the nops, so this is a
        // real datagram. C errors here. Here WebTransport doesn't
        // order datagrams with the reliable stream, so an entity
        // update sent before a level change can still arrive after
        // svc_serverinfo: drop it instead (deviation for our transport).
        if (msgState.netMessage.data[0] !== svc_nop) {
          conDPrintf("CL_KeepaliveMessage: dropped a stale datagram\n");
        }
        break;
      default:
        clientHostCalls.hostError("CL_KeepaliveMessage: CL_GetMessage failed");
    }
  } while (ret > 0);

  msgState.netMessage.data.set(_keepaliveOlddata.subarray(0, oldsize));
  msgState.netMessage.cursize = oldsize;

  // check time
  const time = sysFloatTime();
  if (time - _keepaliveLastmsg < 5) {
    return;
  }
  _keepaliveLastmsg = time;

  // write out a nop
  // Precaching runs synchronously, so the transport only puts this on the
  // wire once control returns to the event loop.
  conPrintf("--> client to server keepalive\n");

  msgWriteByte(cls.message, clc_nop);
  netSendMessage(cls.netcon, cls.message);
  szClear(cls.message);
}

/**
 * Reads the rest of PROTOCOL_ICARO's versioned hello after the marker
 * (protocol.ts) into clIcaro. A revision, game
 * profile or required capability bit this client can't read is a hostError
 * that names it. Unknown optional bits are kept but don't matter: they only
 * gate svc_icaro_ext ids, which the client skips.
 */
function clParseIcaroHello() {
  const revision = msgReadShort();
  if (revision !== ICARO_REVISION) {
    clientHostCalls.hostError(
      "Server uses Icaro revision " + revision + ", not " + ICARO_REVISION +
        ". Update the client.",
    );
  }

  const game = msgReadString();
  if (game !== gameClientState.protocolId) {
    clientHostCalls.hostError("This client can't play " + game);
  }
  clIcaro.game = game;

  let missing = "";
  const nreq = msgReadByte();
  for (let w = 0; w < nreq; w++) {
    const word = msgReadLong() >>> 0;
    clIcaro.required.push(word);
    const known = w < ICAP_REQUIRED_KNOWN.length ? ICAP_REQUIRED_KNOWN[w] : 0;
    const unknown = (word & ~known) >>> 0;
    if (unknown !== 0) {
      missing += (missing.length > 0 ? ", " : "") + w + ":0x" +
        unknown.toString(16).padStart(8, "0");
    }
  }
  const nopt = msgReadByte();
  for (let w = 0; w < nopt; w++) {
    clIcaro.optional.push(msgReadLong() >>> 0);
  }
  clIcaro.csprogsHash = msgReadLong() >>> 0;
  clIcaro.csprogsSize = msgReadLong() >>> 0;
  if (missing.length > 0) {
    clientHostCalls.hostError(
      "Server uses Icaro features this client lacks (required " + missing +
        "). Update the client.",
    );
  }
}

/**
 * Web-only: a server's signon waiting for its map (clParseServerInfo). The
 * server waits for this client's prespawn, as for a slow load in C.
 */
interface MapWait {
  readonly name: string;
  /** null while the fetch runs, then whether the map is here */
  arrived: boolean | null;
  load: () => void;
  /** what the serverinfo message held after its precache lists */
  readonly rest: Uint8Array;
  /** realtime of the last keepalive */
  nopTime: number;
}
let clPendingMap: MapWait | null = null;

/** True while a signon waits for its map */
export function clMapPending(): boolean {
  return clPendingMap !== null;
}

/** Forgets a signon waiting for its map (clDisconnect) */
export function clCancelMapWait(): void {
  clPendingMap = null;
}

/**
 * Goes on with a signon that waits for its map, called each frame after the
 * server is read. Once the map is here it loads the level and parses the rest
 * of the serverinfo message; a map that can't be fetched ends the connection.
 * True while there is no level to show: still waiting, or disconnected.
 */
export function clMapWait(): boolean {
  const wait = clPendingMap;
  if (wait === null) return false;

  if (wait.arrived === null) {
    // keep the connection alive (the server's net_messagetimeout)
    if (
      hostTiming.realtime - wait.nopTime >= 5 && cls.message.cursize === 0
    ) {
      msgWriteByte(cls.message, clc_nop);
      wait.nopTime = hostTiming.realtime;
    }
    return true;
  }

  clPendingMap = null;
  if (wait.arrived === false) {
    conPrintf("Couldn't fetch %s\n", wait.name);
    clState.clDisconnect();
    return true;
  }

  wait.load();
  szClear(msgState.netMessage);
  msgState.netMessage.data.set(wait.rest);
  msgState.netMessage.cursize = wait.rest.length;
  cl.lastReceivedMessage = hostTiming.realtime;
  clParseServerMessage();
  return false;
}

/** @see WinQuake/cl_parse.c CL_ParseServerInfo */
export function clParseServerInfo(): void {
  conDPrintf("Serverinfo packet received.\n");

  // a newer level replaces a signon still waiting for its map
  clCancelMapWait();

  // wipe the client_state_t struct
  clState.clClearState();
  clNehahra.warn = true;

  // parse protocol version number
  // Deviation (QuakeSpasm/Ironwail): id's C prints and returns at each of
  // the failure checks below, leaving the client half-connected with no
  // world. hostError drops back to the console instead.
  // Fitz/Ironwail accept several protocols; Icaro accepts NetQuake 15 (the
  // shareware attract demos) and its own PROTOCOL_ICARO (protocol.ts)
  let i = msgReadLong();
  // from Quakespasm-Spiked: an FTE server, and a demo of one, names its
  // protocol extensions first (fte.ts). Masks with bits it doesn't read
  // either are refused, since each changes the stream.
  fteReset();
  while (i === PROTOCOL_FTE_PEXT1 || i === PROTOCOL_FTE_PEXT2) {
    const first = i === PROTOCOL_FTE_PEXT1;
    const mask = msgReadLong();
    if ((mask & ~(first ? PEXT1_ACCEPTED : PEXT2_ACCEPTED)) !== 0) {
      clientHostCalls.hostError(
        "Server returned FTE" + (first ? 1 : 2) +
          " protocol extensions that are not supported (0x" +
          (mask >>> 0).toString(16) + ")",
      );
    }
    if (first) clFte.pext1 = mask;
    else clFte.pext2 = mask;
    i = msgReadLong();
  }
  const pext2 = clFte.pext2;
  const reader = clFindReader(i);
  if (reader === null || (pext2 !== 0 && reader.fteHandlers === undefined)) {
    clientHostCalls.hostError(
      "Server returned version " + i + ", not " + CL_SUPPORTED_PROTOCOLS,
    );
  }

  let protocolflags = 0;
  clIcaro.game = gameClientState.protocolId;
  clIcaro.required.length = 0;
  clIcaro.optional.length = 0;
  clIcaro.csprogsHash = 0;
  clIcaro.csprogsSize = 0;
  clResetEntScale();
  clEntscaleFresh = false;
  clStaticScalable = null;
  clResetLerpFinish();
  clLerpfinishFresh = false;
  clResetEntEffects();
  clEffectsFresh = false;
  clStaticEmitter = null;
  if (i === PROTOCOL_RMQ) {
    // mh - read protocol flags from server so that we know what protocol
    // features to expect
    protocolflags = msgReadLong();
    if ((protocolflags & ~PRFL_SUPPORTED) !== 0) {
      conPrintf(
        "\x02Warning: PROTOCOL_RMQ protocolflags %i contains unsupported flags\n",
        protocolflags,
      );
    }
  } else if (i === PROTOCOL_ICARO) {
    // Not in C: the versioned hello (protocol.ts)
    if (msgReadByte() !== ICARO_HELLO_MARKER) {
      clientHostCalls.hostError(
        "Server sent no Icaro hello. Update the client.",
      );
    }
    clParseIcaroHello();
  }
  clSetProtocol(i, protocolflags, pext2);
  clFte.requestResend = (pext2 & PEXT2_REPLACEMENTDELTAS) !== 0;
  // the server's game directory, which QSS only warns about
  if ((pext2 & PEXT2_PREDINFO) !== 0) msgReadString();

  // parse maxclients
  cl.maxclients = msgReadByte();
  if (cl.maxclients < 1 || cl.maxclients > MAX_SCOREBOARD) {
    clientHostCalls.hostError(
      "Bad maxclients (" + cl.maxclients + ") from server",
    );
  }

  cl.scores = [];
  for (let j = 0; j < cl.maxclients; j++) {
    cl.scores.push(new Scoreboard());
  }

  // parse gametype
  cl.gametype = msgReadByte();

  // parse signon message
  const str = msgReadString();
  // QuakeSpasm and Ironwail client.h levelname[128] (id: 40)
  cl.levelname = str.substring(0, 127);

  // seperate the printfs so the server message can have a color
  conPrintf(
    "\n\n\x1d\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1f\n\n",
  );
  conPrintf("\x02%s\n", str);

  // precache models
  cl.modelPrecache.fill(null);
  const modelPrecache: string[] = [];
  modelPrecache[0] = "";
  clState.clPlayerindex = -1;
  let nummodels;
  for (nummodels = 1;; nummodels++) {
    const s = msgReadString();
    if (s.length === 0) {
      break;
    }
    if (nummodels === MAX_MODELS) {
      clientHostCalls.hostError("Server sent too many model precaches"); // QS: was Con_Printf + return
    }

    modelPrecache[nummodels] = s;

    if (s === gameClientState.assets.playerModel) {
      clState.clPlayerindex = nummodels;
    }
  }

  // precache sounds
  cl.soundPrecache.fill(null);
  const soundPrecache: string[] = [];
  soundPrecache[0] = "";
  let numsounds;
  for (numsounds = 1;; numsounds++) {
    const s = msgReadString();
    if (s.length === 0) {
      break;
    }
    if (numsounds === MAX_SOUNDS) {
      clientHostCalls.hostError("Server sent too many sound precaches"); // QS: was Con_Printf + return
    }

    soundPrecache[numsounds] = s;
  }

  // now we try to load everything else until a cache allocation fails

  // Lazy-load (web-only): if the world BSP isn't cached yet, fetch it on
  // demand and go on when it is here (clMapWait)
  if (nummodels > 1 && comFindFile(modelPrecache[1]) === null) {
    // The server names the file: fetch only a plain maps/*.bsp path
    if (!urlCfgMapPathIsSafe(modelPrecache[1])) {
      clientHostCalls.hostError("Bad map name");
    }
    conPrintf("Fetching %s...\n", modelPrecache[1]);

    // A demo waits at this message for the map, then reads it again. The
    // rest of the message (svc_signonnum, sounds) is discarded: parsed now,
    // it would run against a client with no world.
    if (cls.demoplayback === true) {
      clDemoFetchFile(modelPrecache[1]);
      msgState.netMessage.cursize = 0;
      return;
    }

    // A server's message isn't read again: its rest (signon 1) waits here,
    // and the connection stays up
    const wait: MapWait = {
      name: modelPrecache[1],
      arrived: null,
      load: () => clLoadPrecache(modelPrecache, soundPrecache),
      rest: msgState.netMessage.data.slice(
        msgState.msgReadCount,
        msgState.netMessage.cursize,
      ),
      nopTime: hostTiming.realtime,
    };
    clPendingMap = wait;
    msgState.netMessage.cursize = 0;
    comEnsureFile(wait.name).catch(() => false).then((success) => {
      wait.arrived = success === true;
    });
    return;
  }

  clLoadPrecache(modelPrecache, soundPrecache);
}

/**
 * The rest of clParseServerInfo, once the world's BSP is here: loads the
 * precached models and sounds and sets up the level.
 * @see WinQuake/cl_parse.c CL_ParseServerInfo
 */
function clLoadPrecache(modelPrecache: string[], soundPrecache: string[]) {
  let i;
  perfMark("map-models-start");
  for (i = 1; i < modelPrecache.length; i++) {
    cl.modelPrecache[i] = modForName(modelPrecache[i], false);
    if (cl.modelPrecache[i] === null) {
      clientHostCalls.hostError("Model " + modelPrecache[i] + " not found"); // QS: was Con_Printf + return
    }

    // the world is model 1: its BSP load apart from the other models'
    if (i === 1) perfMeasure("map-bsp", "map-models-start");
    clKeepaliveMessage();
  }
  perfMeasure("map-models", "map-models-start");

  perfMark("map-sounds-start");
  conDPrintf("Sound precache list:\n");
  for (i = 1; i < soundPrecache.length; i++) {
    cl.soundPrecache[i] = sPrecacheSound(soundPrecache[i]);
    conDPrintf("  %d: %s\n", i, soundPrecache[i]);
    clKeepaliveMessage();
  }
  perfMeasure("map-sounds", "map-sounds-start");

  // local state
  clEntities[0].model = cl.worldmodel = cl.modelPrecache[1];

  // johnfitz -- global fog in worldspawn (Ironwail gl_rmisc.c R_NewMap).
  // Client state since the Renderer port: filled before the warm-up so its
  // frame carries the map's fog (#346).
  fogNewMap(cl.worldmodel);
  if (clState.clRenderer !== null) {
    perfMark("map-newmap-start");
    clState.clRenderer.session.newMap(clWorld);
    perfMeasure("map-newmap", "map-newmap-start");
    // web-only: compile the level's shaders behind the plaque
    fogFillFrame();
    clState.clRenderer.session.warmup(clFrame);
  } else {
    // rNewMap's efrag clear, which a client with no renderer still needs
    rClearLeafEfrags(cl.worldmodel);
  }

  hostState.noclipAnglehack = false;

  clientScreen.conClearLastCenterString(); //johnfitz
}

/**
 * Parse a QW-style delta-compressed entity state.
 * Can delta from either a baseline or a previous packet_entity.
 * Ported from: QW/client/cl_ents.c
 *
 * Deviation: QW packs the entity number and the high bits into one short.
 * Icaro's word is the entity number (and PE_REMOVE) alone, and the bits
 * follow in one or two bytes (see PE_* in protocol.ts). The model index is a
 * short, PE_ALPHA adds an alpha byte at the end and PE_FRAME2 the frame's
 * high byte after it (Ironwail U_ALPHA and U_FRAME2).
 * @see QW/client/cl_ents.c CL_ParseDelta
 */
function clParseDelta(
  from: EntityState,
  to: EntityState,
  word: number,
) {
  // set everything to the state we are delta'ing from
  to.copyFrom(from);

  to.number = word & PE_ENT_MASK;

  let bits = msgReadByte();
  if (bits & PE_MOREBITS) {
    // read in the high order bits
    const i = msgReadByte();
    bits |= i << 8;
  }

  to.flags = bits;

  if (bits & PE_MODEL) {
    to.modelindex = msgReadShort() & 0xFFFF;
  }

  if (bits & PE_FRAME) {
    to.frame = msgReadByte();
  }

  if (bits & PE_COLORMAP) {
    to.colormap = msgReadByte();
  }

  if (bits & PE_SKIN) {
    to.skin = msgReadByte();
  }

  if (bits & PE_EFFECTS) {
    to.effects = msgReadByte();
  }

  if (bits & PE_ORIGIN1) {
    to.origin[0] = msgReadCoord();
  }

  if (bits & PE_ANGLE1) {
    to.angles[0] = msgReadAngle();
  }

  if (bits & PE_ORIGIN2) {
    to.origin[1] = msgReadCoord();
  }

  if (bits & PE_ANGLE2) {
    to.angles[1] = msgReadAngle();
  }

  if (bits & PE_ORIGIN3) {
    to.origin[2] = msgReadCoord();
  }

  if (bits & PE_ANGLE3) {
    to.angles[2] = msgReadAngle();
  }

  // prediction info, delta'd (see PE_SOLID in protocol.ts)
  if (bits & PE_SOLID) {
    to.solid = msgReadByte();
    if (to.solid & PS_BOX) {
      for (let i = 0; i < 3; i++) {
        to.mins[i] = msgReadCoord();
      }
      for (let i = 0; i < 3; i++) {
        to.maxs[i] = msgReadCoord();
      }
    }
  }

  if (bits & PE_ALPHA) {
    to.alpha = msgReadByte();
  }

  // Ironwail cl_parse.c CL_ParseUpdate: U_FRAME2. PE_FRAME set the low
  // byte and cleared the high one.
  if (bits & PE_FRAME2) {
    to.frame = (to.frame & 0x00FF) | (msgReadByte() << 8);
  }
}

// flushEntityPacket
//
// Read and discard all entity data in the packet (on parse error).
// Ported from: QW/client/cl_ents.c
const _flushOlde = new EntityState();
const _flushNewe = new EntityState();

/** @see QW/client/cl_ents.c FlushEntityPacket */
function flushEntityPacket() {
  conDPrintf("FlushEntityPacket\n");

  clSetValidSequence(0); // can't render a frame

  const seq = clGetServerSequence();
  clGetEntityFrame(seq).invalid = true;
  netDiagSetInvalid(cls.netcon); // QW's netgraph shows it blue

  // read it all, but ignore it
  while (true) {
    const word = msgReadShort() & 0xFFFF;
    if (msgState.msgBadRead) {
      clientHostCalls.hostEndGame("msg_badread in packetentities");
      return;
    }

    if (word === 0) {
      break; // done
    }

    if (word & PE_REMOVE) {
      continue; // a removal carries no bits
    }

    clParseDelta(_flushOlde, _flushNewe, word);
  }
}

/**
 * An svc_packetentities has just been parsed, deal with the
 * rest of the data stream.
 * Ported from: QW/client/cl_ents.c
 * @see QW/client/cl_ents.c CL_ParsePacketEntities
 */
function clParsePacketEntities(delta: boolean) {
  // Only PROTOCOL_ICARO's handler table has packet entities
  // First entity update completes the signon process
  // (same as clParseUpdate does for NQ-style updates)
  if (cls.signon === SIGNONS - 1) {
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }

  // ICARO_EXT_ENTSCALE comes before the packet entities it goes with; a
  // datagram without it means every entity has the default scale
  if (clEntscaleFresh === false) {
    clResetEntScale();
  }
  clEntscaleFresh = false;
  // and ICARO_EXT_LERPFINISH likewise: without it, every interval is 0.1 s
  if (clLerpfinishFresh === false) {
    clResetLerpFinish();
  }
  clLerpfinishFresh = false;
  // and ICARO_EXT_ENTEFFECTS: without it, no entity has an effect
  if (clEffectsFresh === false) {
    clResetEntEffects();
  }
  clEffectsFresh = false;

  const seq = clGetServerSequence();
  const eframe = clGetEntityFrame(seq);
  const newp = eframe.packetEntities;

  let oldpacket;
  if (delta) {
    const from = msgReadByte();
    oldpacket = from;
  } else {
    oldpacket = -1;
  }

  let full = false;
  let oldp;
  if (oldpacket !== -1) {
    let frameDiff = (seq & 255) - oldpacket;
    if (frameDiff < 0) frameDiff += 256;
    // Deviation: QW checks only the age. As FTEQW does (cl_ents.c
    // CL_ParsePacketEntities, inframes[].invalid and frameid), refuse a base
    // that was flushed, or that never arrived and so holds another sequence's
    // entities (or this one's, at age 0). flushEntityPacket clears
    // validsequence, so the next clc_move asks for a full update.
    const oldframe = clGetEntityFrame(oldpacket);
    if (
      frameDiff === 0 || frameDiff >= PE_UPDATE_BACKUP - 1 ||
      oldframe.invalid || oldframe.serverSequence === -1 ||
      (oldframe.serverSequence & 255) !== oldpacket
    ) {
      // we can't use this: too old, or not what the server deltas from
      flushEntityPacket();
      return;
    }

    clSetValidSequence(seq);
    oldp = oldframe.packetEntities;
  } else {
    // this is a full update that we can start delta compressing from now
    oldp = _emptyPacket;
    clSetValidSequence(seq);
    cls.demowaiting = false;
    full = true;
  }
  eframe.invalid = false;
  eframe.serverSequence = seq;

  let oldindex = 0;
  let newindex = 0;
  newp.numEntities = 0;

  while (true) {
    const word = msgReadShort() & 0xFFFF;
    if (msgState.msgBadRead) {
      clientHostCalls.hostEndGame("msg_badread in packetentities");
      return;
    }

    if (word === 0) {
      // copy all the rest of the entities from the old packet
      while (oldindex < oldp.numEntities) {
        if (newindex >= MAX_PACKET_ENTITIES) {
          clientHostCalls.hostEndGame(
            "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
          );
          return;
        }

        newp.state(newindex).copyFrom(oldp.entities[oldindex]);
        newindex++;
        oldindex++;
      }

      break;
    }

    const newnum = word & PE_ENT_MASK;
    let oldnum = oldindex >= oldp.numEntities ?
      PE_NUM_END :
      oldp.entities[oldindex].number;

    // copy unchanged old entities that sort before this new entry
    while (newnum > oldnum) {
      if (full) {
        conPrintf("WARNING: oldcopy on full update");
        flushEntityPacket();
        return;
      }

      // copy one of the old entities over to the new packet unchanged
      if (newindex >= MAX_PACKET_ENTITIES) {
        clientHostCalls.hostEndGame(
          "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
        );
        return;
      }

      newp.state(newindex).copyFrom(oldp.entities[oldindex]);
      newindex++;
      oldindex++;
      oldnum = oldindex >= oldp.numEntities ?
        PE_NUM_END :
        oldp.entities[oldindex].number;
    }

    if (newnum < oldnum) {
      // new from baseline
      if (word & PE_REMOVE) {
        if (full) {
          clSetValidSequence(0);
          conPrintf("WARNING: U_REMOVE on full update\n");
          flushEntityPacket();
          return;
        }

        continue;
      }

      if (newindex >= MAX_PACKET_ENTITIES) {
        clientHostCalls.hostEndGame(
          "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
        );
        return;
      }

      clParseDelta(clEntityBaseline(newnum), newp.state(newindex), word);
      newindex++;
      continue;
    }

    if (newnum === oldnum) {
      // delta from previous
      if (full) {
        clSetValidSequence(0);
        conPrintf("WARNING: delta on full update");
      }

      if (word & PE_REMOVE) {
        oldindex++;
        continue;
      }

      if (newindex >= MAX_PACKET_ENTITIES) {
        clientHostCalls.hostEndGame(
          "CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES",
        );
        return;
      }

      clParseDelta(oldp.entities[oldindex], newp.state(newindex), word);
      newindex++;
      oldindex++;
    }
  }

  newp.numEntities = newindex;
  // sorted by number, as the delta above needs: clLinkPacketEntities looks
  // them up in the snapshots each side of the render time
  clLerpAddSnapshot(seq, cl.mtime[0]);
}

// QW's 9999 sentinel: past every entity number (PE_ENT_MASK is 32767)
const PE_NUM_END = PE_ENT_MASK + 1;

/**
 * The baseline to delta a new entity from. QW indexes cl_baselines directly;
 * clEntities grows on demand here (client.ts clEnsureEntities), so make sure
 * the slot exists. Numbers past MAX_EDICTS are a bad message.
 */
function clEntityBaseline(num: number) {
  if (num >= MAX_EDICTS) {
    clientHostCalls.hostError(
      "CL_ParsePacketEntities: entity " + num + " >= MAX_EDICTS",
    );
  }
  clEnsureEntities(num + 1);
  return clEntities[num].baseline;
}

// Empty packet for full updates (no old data)
const _emptyPacket = { numEntities: 0, entities: [] };

// clParseUpdate
//
// Parse an entity update message from the server
// If an entities model or origin changes from frame to frame, it must be
// relinked. Other attributes can change without relinking.
const bitcounts = new Int32Array(16);

// Reusable vectors for per-frame parsing (avoid per-call allocations)
const _soundPos = new Float32Array(3);
const _staticSoundOrg = new Float32Array(3);

// Cached buffers for clParsePlayerInfo (Golden Rule #4)
const _playerinfoOrigin = new Float32Array(3);
const _playerinfoVelocity = new Float32Array(3);
const _playerinfoCmdAngles = new Float32Array(3);
const _playerinfoCmd = {
  msec: 0,
  angles: _playerinfoCmdAngles,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

/** Reset by svc_serverinfo (C: warn_about_nehahra_protocol) */
const clNehahra = { warn: true };

/** @see WinQuake/cl_parse.c CL_ParseUpdate */
export function clParseUpdate(bits: number): void {
  if (cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }

  if (bits & U_MOREBITS) {
    const i = msgReadByte();
    bits |= i << 8;
  }

  let num;
  if (bits & U_LONGENTITY) {
    num = msgReadShort();
  } else {
    num = msgReadByte();
  }

  const ent = clEntityNum(num);

  for (let i = 0; i < 16; i++) {
    if (bits & (1 << i)) {
      bitcounts[i]++;
    }
  }

  let forcelink;
  if (ent.msgtime !== cl.mtime[1]) {
    forcelink = true; // no previous frame to lerp from
  } else {
    forcelink = false;
  }

  //johnfitz -- lerping
  if (ent.msgtime + 0.2 < cl.mtime[0]) { //more than 0.2 seconds since the last message (most entities think every 0.1 sec)
    ent.lerpflags |= LERP_RESETANIM; //if we missed a think, we'd be lerping from the wrong frame
  }
  //johnfitz

  ent.msgtime = cl.mtime[0];

  let modnum;
  if (bits & U_MODEL) {
    modnum = msgReadByte();
    if (modnum >= MAX_MODELS) {
      clientHostCalls.hostError("CL_ParseModel: bad modnum");
    }
  } else {
    modnum = ent.baseline.modelindex;
  }

  const model = cl.modelPrecache[modnum];
  if (model !== ent.model) {
    ent.model = model;
    // automatic animation (torches, etc) can be either all together
    // or randomized
    if (model != null) {
      if (model.synctype === 1) { // ST_RAND
        ent.syncbase = (Math.random() * 0x7fff | 0) / 0x7fff;
      } else {
        ent.syncbase = 0.0;
      }
    } else {
      forcelink = true; // hack to make null model players work
    }

    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }

    ent.lerpflags |= LERP_RESETANIM; //johnfitz -- don't lerp animation across model changes
  }

  if (bits & U_FRAME) {
    ent.frame = msgReadByte();
  } else {
    ent.frame = ent.baseline.frame;
  }

  let i;
  if (bits & U_COLORMAP) {
    i = msgReadByte();
  } else {
    i = ent.baseline.colormap;
  }
  if (i === 0) {
    ent.colormap = 0; // vid.colormap
  } else {
    // Deviation: id's C (and Ironwail) Sys_Error here, which in the browser
    // replaces the page. Bad server data drops to the console instead,
    // including the -1 of a read past the end, which C lets through.
    if (i < 0 || i > cl.maxclients) {
      clientHostCalls.hostError(
        "CL_ParseUpdate: colormap " + i + " >= cl.maxclients (entity " + num +
          ")",
      );
    }

    ent.colormap = i;
  }

  let skin;
  if (bits & U_SKIN) {
    skin = msgReadByte();
  } else {
    skin = ent.baseline.skin;
  }
  if (skin !== ent.skinnum) {
    ent.skinnum = skin;
    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }
  }

  if (bits & U_EFFECTS) {
    ent.effects = msgReadByte();
  } else {
    ent.effects = ent.baseline.effects;
  }

  // NetQuake 15 has no U_ALPHA (Fitz/Ironwail): keep the baseline's
  ent.alpha = ent.baseline.alpha;
  ent.scale = ent.baseline.scale; // nor U_SCALE (QuakeSpasm cl_parse.c)

  // shift the known values for interpolation
  vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
  vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);

  if (bits & U_ORIGIN1) {
    ent.msgOrigins[0][0] = msgReadCoord();
  } else {
    ent.msgOrigins[0][0] = ent.baseline.origin[0];
  }
  if (bits & U_ANGLE1) {
    ent.msgAngles[0][0] = msgReadAngle();
  } else {
    ent.msgAngles[0][0] = ent.baseline.angles[0];
  }

  if (bits & U_ORIGIN2) {
    ent.msgOrigins[0][1] = msgReadCoord();
  } else {
    ent.msgOrigins[0][1] = ent.baseline.origin[1];
  }
  if (bits & U_ANGLE2) {
    ent.msgAngles[0][1] = msgReadAngle();
  } else {
    ent.msgAngles[0][1] = ent.baseline.angles[1];
  }

  if (bits & U_ORIGIN3) {
    ent.msgOrigins[0][2] = msgReadCoord();
  } else {
    ent.msgOrigins[0][2] = ent.baseline.origin[2];
  }
  if (bits & U_ANGLE3) {
    ent.msgAngles[0][2] = msgReadAngle();
  } else {
    ent.msgAngles[0][2] = ent.baseline.angles[2];
  }

  // U_NOLERP is QS's U_STEP: the server sends it for MOVETYPE_STEP
  if (bits & U_NOLERP) {
    ent.lerpflags |= LERP_MOVESTEP; //johnfitz -- lerping for movetype_step entities
    ent.forcelink = true;
  } else {
    ent.lerpflags &= ~LERP_MOVESTEP;
  }

  // A protocol 15 stream that sets bit 15 is Nehahra's: floats for the
  // transparency follow (QuakeSpasm and Ironwail CL_ParseUpdate)
  if (cl.protocol === PROTOCOL_VERSION && (bits & U_TRANS) !== 0) {
    if (clNehahra.warn) {
      conWarning("nonstandard update bit, assuming Nehahra protocol\n");
      clNehahra.warn = false;
    }
    const a = msgReadFloat();
    const b = msgReadFloat(); // alpha
    if (a === 2) msgReadFloat(); // fullbright, which QuakeSpasm drops too
    ent.alpha = entAlphaEncode(b);
  }

  if (forcelink) {
    // didn't have an update last message
    vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
    vectorCopy(ent.msgOrigins[0], ent.origin);
    vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);
    vectorCopy(ent.msgAngles[0], ent.angles);
    ent.forcelink = true;
  }
}

/**
 * Ironwail's CL_ParseUpdate under PROTOCOL_FITZQUAKE and PROTOCOL_RMQ: the
 * U_EXTEND1 and U_EXTEND2 bytes, and alpha, scale, a second frame and model
 * byte and the lerp finish time after the angles. The model is looked up
 * after U_MODEL2, as in Ironwail. Not ported: ST_FRAMETIME (types.ts has
 * no such synctype).
 */
function clParseUpdateFitz(bits: number) {
  if (cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    clState.clSignonReply();
  }

  if (bits & U_MOREBITS) {
    bits |= msgReadByte() << 8;
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & U_EXTEND1) {
    bits |= msgReadByte() << 16;
  }
  if (bits & U_EXTEND2) {
    bits |= msgReadByte() << 24;
  }
  //johnfitz

  let num;
  if (bits & U_LONGENTITY) {
    num = msgReadShort();
  } else {
    num = msgReadByte();
  }

  const ent = clEntityNum(num);

  for (let i = 0; i < 16; i++) {
    if (bits & (1 << i)) {
      bitcounts[i]++;
    }
  }

  let forcelink;
  if (ent.msgtime !== cl.mtime[1]) {
    forcelink = true; // no previous frame to lerp from
  } else {
    forcelink = false;
  }

  //johnfitz -- lerping
  if (ent.msgtime + 0.2 < cl.mtime[0]) { //more than 0.2 seconds since the last message (most entities think every 0.1 sec)
    ent.lerpflags |= LERP_RESETANIM; //if we missed a think, we'd be lerping from the wrong frame
  }
  //johnfitz

  ent.msgtime = cl.mtime[0];

  let modnum;
  if (bits & U_MODEL) {
    modnum = msgReadByte();
  } else {
    modnum = ent.baseline.modelindex;
  }

  if (bits & U_FRAME) {
    ent.frame = msgReadByte();
  } else {
    ent.frame = ent.baseline.frame;
  }

  let i;
  if (bits & U_COLORMAP) {
    i = msgReadByte();
  } else {
    i = ent.baseline.colormap;
  }
  if (i === 0) {
    ent.colormap = 0; // vid.colormap
  } else {
    // Deviation: Sys_Error in C (see CL_ParseUpdate)
    if (i < 0 || i > cl.maxclients) {
      clientHostCalls.hostError(
        "CL_ParseUpdate: colormap " + i + " >= cl.maxclients (entity " + num +
          ")",
      );
    }

    ent.colormap = i;
  }

  let skin;
  if (bits & U_SKIN) {
    skin = msgReadByte();
  } else {
    skin = ent.baseline.skin;
  }
  if (skin !== ent.skinnum) {
    ent.skinnum = skin;
    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }
  }

  if (bits & U_EFFECTS) {
    ent.effects = msgReadByte();
  } else {
    ent.effects = ent.baseline.effects;
  }

  // shift the known values for interpolation
  vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
  vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);

  if (bits & U_ORIGIN1) {
    ent.msgOrigins[0][0] = msgReadCoord();
  } else {
    ent.msgOrigins[0][0] = ent.baseline.origin[0];
  }
  if (bits & U_ANGLE1) {
    ent.msgAngles[0][0] = msgReadAngle();
  } else {
    ent.msgAngles[0][0] = ent.baseline.angles[0];
  }

  if (bits & U_ORIGIN2) {
    ent.msgOrigins[0][1] = msgReadCoord();
  } else {
    ent.msgOrigins[0][1] = ent.baseline.origin[1];
  }
  if (bits & U_ANGLE2) {
    ent.msgAngles[0][1] = msgReadAngle();
  } else {
    ent.msgAngles[0][1] = ent.baseline.angles[1];
  }

  if (bits & U_ORIGIN3) {
    ent.msgOrigins[0][2] = msgReadCoord();
  } else {
    ent.msgOrigins[0][2] = ent.baseline.origin[2];
  }
  if (bits & U_ANGLE3) {
    ent.msgAngles[0][2] = msgReadAngle();
  } else {
    ent.msgAngles[0][2] = ent.baseline.angles[2];
  }

  //johnfitz -- lerping for movetype_step entities
  if (bits & U_NOLERP) {
    ent.lerpflags |= LERP_MOVESTEP;
    ent.forcelink = true;
  } else {
    ent.lerpflags &= ~LERP_MOVESTEP;
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (bits & U_ALPHA) {
    ent.alpha = msgReadByte();
  } else {
    ent.alpha = ent.baseline.alpha;
  }
  if (bits & U_SCALE) {
    ent.scale = msgReadByte();
  } else {
    ent.scale = ent.baseline.scale;
  }
  if (bits & U_FRAME2) {
    ent.frame = (ent.frame & 0x00FF) | (msgReadByte() << 8);
  }
  if (bits & U_MODEL2) {
    modnum = (modnum & 0x00FF) | (msgReadByte() << 8);
  }
  if (bits & U_LERPFINISH) {
    ent.lerpfinish = ent.msgtime + msgReadByte() / 255;
    ent.lerpflags |= LERP_FINISH;
  } else {
    ent.lerpflags &= ~LERP_FINISH;
  }
  //johnfitz

  // Deviation: Ironwail checks only the U_MODEL byte; the check moves here
  // so it covers U_MODEL2 too
  if (modnum >= MAX_MODELS) {
    clientHostCalls.hostError("CL_ParseModel: bad modnum");
  }

  //johnfitz -- moved here from above
  const model = cl.modelPrecache[modnum];
  if (model !== ent.model) {
    ent.model = model;
    // automatic animation (torches, etc) can be either all together
    // or randomized
    if (model != null) {
      if (model.synctype === 1) { // ST_RAND
        ent.syncbase = (Math.random() * 0x7fff | 0) / 0x7fff;
      } else {
        ent.syncbase = 0.0;
      }
    } else {
      forcelink = true; // hack to make null model players work
    }
    if (num > 0 && num <= cl.maxclients) {
      clTranslatePlayerSkin(num - 1);
    }

    ent.lerpflags |= LERP_RESETANIM; //johnfitz -- don't lerp animation across model changes
  }
  //johnfitz

  if (forcelink) {
    // didn't have an update last message
    vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
    vectorCopy(ent.msgOrigins[0], ent.origin);
    vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);
    vectorCopy(ent.msgAngles[0], ent.angles);
    ent.forcelink = true;
  }
}

// The message layouts: Ironwail's version argument (1 for id's messages, 2
// for FitzQuake's svc_spawnbaseline2 and friends), and Icaro's own.
/** id's layouts (NetQuake 15) */
const VERSION_NETQUAKE = 1;
/** FitzQuake's svc_spawnbaseline2, svc_spawnstatic2, svc_spawnstaticsound2 */
const VERSION_FITZ = 2;
/** PROTOCOL_ICARO's clientdata layout (protocol.ts). Not in C. */
const VERSION_ICARO = 3;
/** FTE's baselines, which are entity deltas (Quakespasm-Spiked's version 6) */
const VERSION_FTE = 6;

/**
 * Ironwail added the version argument. Version 2 (FitzQuake) starts with a
 * byte of B_* bits; id's layout has none. B_SCALE
 * (QuakeSpasm) is valid only in 999 streams with PRFL_EDICTSCALE, but like
 * QuakeSpasm and QSS the byte is read whenever the bit is set.
 * @see WinQuake/cl_parse.c CL_ParseBaseline
 */
function clParseBaseline(ent: Entity, version: number): void {
  if (version === VERSION_FTE) {
    const state = fteReadBaseline();
    ent.baseline.copyFrom(state);
    ent.emiteffectnum = state.emitEffect;
    return;
  }
  let bits = 0;
  if (version === VERSION_FITZ) {
    bits = msgReadByte();
  }
  ent.baseline.modelindex = (bits & B_LARGEMODEL) !== 0 ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();
  ent.baseline.frame = (bits & B_LARGEFRAME) !== 0 ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();
  ent.baseline.colormap = msgReadByte();
  ent.baseline.skin = msgReadByte();
  for (let i = 0; i < 3; i++) {
    ent.baseline.origin[i] = msgReadCoord();
    ent.baseline.angles[i] = msgReadAngle();
  }

  ent.baseline.alpha = (bits & B_ALPHA) !== 0 ?
    msgReadByte() :
    ENTALPHA_DEFAULT;
  ent.baseline.scale = (bits & B_SCALE) !== 0 ?
    msgReadByte() :
    ENTSCALE_DEFAULT;
}

/**
 * Server information pertaining to this client only. `version` picks the
 * weapon model's size: a byte in id's layout, a short in Icaro's.
 * @see WinQuake/cl_parse.c CL_ParseClientdata
 */
export function clParseClientdata(
  bits: number,
  version = VERSION_NETQUAKE,
): void {
  //johnfitz -- PROTOCOL_FITZQUAKE (Ironwail reads the bits here: unsigned short)
  bits &= 0xFFFF;
  if (bits & SU_EXTEND1) {
    bits |= msgReadByte() << 16;
  }
  if (bits & SU_EXTEND2) {
    bits |= msgReadByte() << 24;
  }
  //johnfitz

  // Quakespasm-Spiked's CL_SetStati: the stats follow too, for a client
  // program's getstatf(STAT_VIEWHEIGHT) and getstatf(STAT_IDEALPITCH)
  cl.viewheight = (bits & SU_VIEWHEIGHT) ? msgReadChar() : DEFAULT_VIEWHEIGHT;
  cl.statsf[STAT_VIEWHEIGHT] = cl.stats[STAT_VIEWHEIGHT] = cl.viewheight;

  cl.idealpitch = (bits & SU_IDEALPITCH) ? msgReadChar() : 0;
  cl.statsf[STAT_IDEALPITCH] = cl.stats[STAT_IDEALPITCH] = cl.idealpitch;

  // Deliberate deviation, from QuakeSpasm/Ironwail (cl_parse.c
  // CL_ParseClientdata): preserve initial angles (mostly for savegames)
  if (cls.signon < SIGNONS) {
    vStopPitchDrift();
  }

  vectorCopy(cl.mvelocity[0], cl.mvelocity[1]);
  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) {
      cl.punchangle[i] = msgReadChar();
    } else {
      cl.punchangle[i] = 0;
    }
    if (bits & (SU_VELOCITY1 << i)) {
      cl.mvelocity[0][i] = msgReadChar() * 16;
    } else {
      cl.mvelocity[0][i] = 0;
    }
  }

  //johnfitz -- update v_punchangles (Ironwail, for v_gunkick 2)
  vUpdatePunchAngles();

  // [always sent]  if (bits & SU_ITEMS)
  let i = msgReadLong();

  if (cl.items !== i) {
    // set flash times
    for (let j = 0; j < 32; j++) {
      if ((i & (1 << j)) && !(cl.items & (1 << j))) {
        cl.itemGettime[j] = cl.time;
      }
    }
    cl.items = i;
    cl.stats[STAT_ITEMS] = i; // Ironwail: not in statsf
  }

  cl.onground = (bits & SU_ONGROUND) !== 0;
  cl.inwater = (bits & SU_INWATER) !== 0;

  if (bits & SU_WEAPONFRAME) {
    cl.stats[STAT_WEAPONFRAME] = msgReadByte();
  } else {
    cl.stats[STAT_WEAPONFRAME] = 0;
  }

  if (bits & SU_ARMOR) {
    i = msgReadByte();
  } else {
    i = 0;
  }
  if (cl.stats[STAT_ARMOR] !== i) {
    cl.stats[STAT_ARMOR] = i;
  }

  if (bits & SU_WEAPON) { // a short under PROTOCOL_ICARO (MAX_MODELS 4096)
    i = version === VERSION_ICARO ? (msgReadShort() & 0xFFFF) : msgReadByte();
  } else {
    i = 0;
  }
  if (cl.stats[STAT_WEAPON] !== i) {
    cl.stats[STAT_WEAPON] = i;
  }

  i = msgReadShort();
  if (cl.stats[STAT_HEALTH] !== i) {
    cl.stats[STAT_HEALTH] = i;
  }

  i = msgReadByte();
  if (cl.stats[STAT_AMMO] !== i) {
    cl.stats[STAT_AMMO] = i;
  }

  for (i = 0; i < 4; i++) {
    const j = msgReadByte();
    if (cl.stats[STAT_SHELLS + i] !== j) {
      cl.stats[STAT_SHELLS + i] = j;
    }
  }

  i = msgReadByte();

  if (comArgsState.missionPack === false) {
    if (cl.stats[STAT_ACTIVEWEAPON] !== i) {
      cl.stats[STAT_ACTIVEWEAPON] = i;
    }
  } else {
    if (cl.stats[STAT_ACTIVEWEAPON] !== (1 << i)) {
      cl.stats[STAT_ACTIVEWEAPON] = 1 << i;
    }
  }

  //johnfitz -- PROTOCOL_FITZQUAKE (Icaro sends only the last two; see
  // SU_EXTEND1 in protocol.ts)
  if (bits & SU_WEAPON2) {
    cl.stats[STAT_WEAPON] |= msgReadByte() << 8;
  }
  if (bits & SU_ARMOR2) {
    cl.stats[STAT_ARMOR] |= msgReadByte() << 8;
  }
  if (bits & SU_AMMO2) {
    cl.stats[STAT_AMMO] |= msgReadByte() << 8;
  }
  if (bits & SU_SHELLS2) {
    cl.stats[STAT_SHELLS] |= msgReadByte() << 8;
  }
  if (bits & SU_NAILS2) {
    cl.stats[STAT_NAILS] |= msgReadByte() << 8;
  }
  if (bits & SU_ROCKETS2) {
    cl.stats[STAT_ROCKETS] |= msgReadByte() << 8;
  }
  if (bits & SU_CELLS2) {
    cl.stats[STAT_CELLS] |= msgReadByte() << 8;
  }
  if (bits & SU_WEAPONFRAME2) {
    cl.stats[STAT_WEAPONFRAME] |= msgReadByte() << 8;
  }
  if (bits & SU_WEAPONALPHA) {
    cl.viewent.alpha = msgReadByte();
  } else {
    cl.viewent.alpha = ENTALPHA_DEFAULT;
  }
  //johnfitz

  // Ironwail CL_SetHudStat
  cl.statsf[STAT_WEAPONFRAME] = cl.stats[STAT_WEAPONFRAME];
  cl.statsf[STAT_ARMOR] = cl.stats[STAT_ARMOR];
  cl.statsf[STAT_WEAPON] = cl.stats[STAT_WEAPON];
  cl.statsf[STAT_ACTIVEWEAPON] = cl.stats[STAT_ACTIVEWEAPON];
  cl.statsf[STAT_HEALTH] = cl.stats[STAT_HEALTH];
  cl.statsf[STAT_AMMO] = cl.stats[STAT_AMMO];
  for (let j = STAT_SHELLS; j < STAT_SHELLS + 4; j++) {
    cl.statsf[j] = cl.stats[j];
  }

  //johnfitz -- lerping
  if (cl.viewent.model !== cl.modelPrecache[cl.stats[STAT_WEAPON]]) {
    cl.viewent.lerpflags |= LERP_RESETANIM; //don't lerp animation across model changes
  }
  //johnfitz

  // Update client-side prediction with authoritative server state
  // This provides the base position/velocity for prediction to build on
  if (cl.playerentity >= 1 && cl.playerentity < clEntities.length) {
    // QuakeWorld-style reconciliation baseline: the newest move the server
    // says it read
    if (cls.netcon != null && clMoveack >= 0) {
      clAcknowledgeMove(clMoveack);
    }

    // r_netgraph's column height: the newest acknowledged move's round trip
    const acked = clGetFrame(clGetIncomingSequence());
    if (acked.receivedtime !== -1) {
      netDiagSetLatency(cls.netcon, acked.receivedtime - acked.senttime);
    }

    // Then set the server state on the newly acknowledged frame
    // This provides the base position/velocity for prediction replay
    const ent = clEntities[cl.playerentity];
    clSetServerState(ent.msgOrigins[0], cl.mvelocity[0], cl.onground);
  }
}

/**
 * QuakeWorld-style player info for client-side prediction.
 * Parses svc_playerinfo message containing player state for other players.
 */
function clParsePlayerInfo() {
  const playernum = msgReadByte();
  const flags = msgReadShort();

  // Always read origin and frame
  const origin = _playerinfoOrigin;
  origin[0] = msgReadCoord();
  origin[1] = msgReadCoord();
  origin[2] = msgReadCoord();

  const frame = msgReadShort() & 0xFFFF; // QW: a byte (protocol.ts)

  // Read optional msec
  let msec = 0;
  if (flags & PF_MSEC) {
    msec = msgReadByte();
  }

  // Read optional Usercmd (delta compressed)
  let cmd = null;
  if (flags & PF_COMMAND) {
    const cmdbits = msgReadByte();
    cmd = _playerinfoCmd;
    cmd.msec = 0;
    _playerinfoCmdAngles.fill(0);
    cmd.forwardmove = 0;
    cmd.sidemove = 0;
    cmd.upmove = 0;
    cmd.buttons = 0;
    cmd.impulse = 0;

    if (cmdbits & CM_ANGLE1) {
      cmd.angles[0] = msgReadAngle16();
    }
    if (cmdbits & CM_ANGLE2) {
      cmd.angles[1] = msgReadAngle16();
    }
    if (cmdbits & CM_ANGLE3) {
      cmd.angles[2] = msgReadAngle16();
    }
    if (cmdbits & CM_FORWARD) {
      cmd.forwardmove = msgReadShort();
    }
    if (cmdbits & CM_SIDE) {
      cmd.sidemove = msgReadShort();
    }
    if (cmdbits & CM_UP) {
      cmd.upmove = msgReadShort();
    }
    if (cmdbits & CM_BUTTONS) {
      cmd.buttons = msgReadByte();
    }
    if (cmdbits & CM_IMPULSE) {
      cmd.impulse = msgReadByte();
    }
  }

  // Read optional velocity
  const velocity = _playerinfoVelocity;
  velocity[0] = 0;
  velocity[1] = 0;
  velocity[2] = 0;
  if (flags & PF_VELOCITY1) {
    velocity[0] = msgReadShort();
  }
  if (flags & PF_VELOCITY2) {
    velocity[1] = msgReadShort();
  }
  if (flags & PF_VELOCITY3) {
    velocity[2] = msgReadShort();
  }

  // Read optional model (default to player model if not specified)
  let modelindex = clState.clPlayerindex;
  if (flags & PF_MODEL) { // a short (MAX_MODELS 4096); only Icaro servers send playerinfo
    modelindex = msgReadShort() & 0xFFFF;
  }

  // Read optional skin
  let skin = 0;
  if (flags & PF_SKINNUM) {
    skin = msgReadByte();
  }

  // Read optional effects
  let effects = 0;
  if (flags & PF_EFFECTS) {
    effects = msgReadByte();
  }

  // Read optional weaponframe
  let weaponframe = 0;
  if (flags & PF_WEAPONFRAME) {
    weaponframe = msgReadShort() & 0xFFFF; // QW: a byte
  }

  // Read optional teleport_time left (view player), 10 ms units
  let teleport = 0;
  if (flags & PF_TELEPORT) {
    teleport = msgReadByte();
  }

  // Read optional alpha (Ironwail sends players with U_ALPHA)
  let alpha = ENTALPHA_DEFAULT;
  if (flags & PF_ALPHA) {
    alpha = msgReadByte();
  }

  // Store the player info for prediction and rendering
  clSetPlayerInfo(
    playernum,
    origin,
    velocity,
    frame,
    flags,
    skin,
    effects,
    weaponframe,
    msec,
    cmd,
    modelindex,
    teleport,
    alpha,
  );
}

// r_part.c R_ParseParticleEffect, client-side since the Renderer port: the
// client reads the message and hands the effect to the renderer. Every read
// runs with no renderer too, so the message stays in step. Module scratch
// replaces the two Float32Arrays refresh.ts allocated per call (Golden Rule #4).
const _ppeOrg = new Float32Array(3);
const _ppeDir = new Float32Array(3);

function clParseParticleEffect() {
  for (let i = 0; i < 3; i++) {
    _ppeOrg[i] = msgReadCoord();
  }
  for (let i = 0; i < 3; i++) {
    _ppeDir[i] = msgReadChar() * (1.0 / 16);
  }

  const msgcount = msgReadByte();
  const color = msgReadByte();

  // QSS r_part.c R_ParseParticleEffect: a loaded effect takes id's place
  const world = cl.worldmodel;
  if (msgcount === 255) {
    if (
      clientEffects.pscriptRunEffect(
        world,
        "te_explosion",
        _ppeOrg,
        _ppeDir,
        1,
        cl.time,
      )
    ) return;
  } else if (
    clientEffects.pscriptRunParticle(
      world,
      _ppeOrg,
      _ppeDir,
      color,
      msgcount,
      cl.time,
    )
  ) return;
  const count = msgcount === 255 ? 1024 : msgcount;
  clParticles.runParticleEffect(_ppeOrg, _ppeDir, color, count);
}

/** @see WinQuake/cl_parse.c CL_NewTranslation */
function clNewTranslation(slot: number): void {
  // Deviation: Sys_Error in id's C and Ironwail; Host_Error keeps the page
  if (slot > cl.maxclients) {
    clientHostCalls.hostError("CL_NewTranslation: slot > cl.maxclients");
  }

  clTranslatePlayerSkin(slot);
}

/** @see WinQuake/cl_parse.c CL_ParseStatic */
export function clParseStatic(version: number): void { // Ironwail added the argument
  // No cap: QuakeSpasm-Spiked and FTEQW grow the list (cl_parse.c
  // CL_ParseStatic), where id's and Ironwail's stop at MAX_STATIC_ENTITIES
  const i = cl.numStatics;
  if (i === clStaticEntities.length) clStaticEntities.push(new Entity());
  const ent = clStaticEntities[i];
  cl.numStatics++;
  ent.emiteffectnum = 0; // an FTE baseline sets it
  clParseBaseline(ent, version);

  // copy it to the current state
  ent.model = cl.modelPrecache[ent.baseline.modelindex];
  ent.lerpflags |= LERP_RESETANIM; //johnfitz -- lerping
  ent.frame = ent.baseline.frame;
  ent.colormap = 0; // vid.colormap
  ent.skinnum = ent.baseline.skin;
  ent.effects = ent.baseline.effects;
  ent.alpha = ent.baseline.alpha; //johnfitz -- alpha (Ironwail cl_parse.c)
  ent.scale = ent.baseline.scale; // QuakeSpasm cl_parse.c
  clStaticScalable = ent; // ICARO_EXT_STATICSCALE may follow
  clStaticEmitter = ent; // and ICARO_EXT_STATICEFFECTS

  vectorCopy(ent.baseline.origin, ent.origin);
  vectorCopy(ent.baseline.angles, ent.angles);
  rAddEfrags(ent);
}

/** @see WinQuake/cl_parse.c CL_ParseStaticSound */
export function clParseStaticSound(version: number): void { // Ironwail added the argument
  const org = _staticSoundOrg;
  for (let i = 0; i < 3; i++) {
    org[i] = msgReadCoord();
  }
  // a short under svc_spawnstaticsound2 (MAX_SOUNDS 2048)
  const soundNum = version === VERSION_NETQUAKE ?
    msgReadByte() :
    (msgReadShort() & 0xFFFF);
  const vol = msgReadByte();
  const atten = msgReadByte();

  // As FTEQW: the short can name a slot past MAX_SOUNDS, which Ironwail reads
  // out of bounds and Icaro read as undefined, so sLoadSound threw
  if (soundNum >= MAX_SOUNDS) {
    conDPrintf("CL_ParseStaticSound: sound_num %d out of range\n", soundNum);
    return;
  }

  sStaticSound(cl.soundPrecache[soundNum], org, vol, atten);
}

// clParseStuffText
//
// QuakeSpasm/Ironwail: svc_stufftext text is held until a whole line has
// arrived, then each complete line goes to the command buffer. In id's C the
// text went straight to Cbuf_AddText, and Cbuf_Execute ran whatever was there,
// so a command split across two messages ran half-way. Ironwail's "//" and
// ProQuake handling is not ported: lines go to Cbuf_AddText as in id.
// The exceptions are Ironwail's "//st", "//sts" and "//v_water"
// (clTakeServerLines), which only set client state and never reach the command
// buffer, from any server. Other "//" lines still do, where they are comments.
//
// Deviation (web-only): only the player's own local server is trusted. Lines
// from a remote host or a demo go to cbufAddServerText, which runs only the
// commands cmd.ts allows and keeps the cvars they change out of the saved
// config.
let clStuffcmdbuf = "";
let clStuffcmdbufLocal = false; // whose text clStuffcmdbuf holds

/**
 * Web-only: whether stuffed text comes from this browser's own server, a
 * single-player game or a room it hosts, both reached over the loopback
 */
export function clStuffTextIsLocal(): boolean {
  return cls.demoplayback === false && localServer().active === true &&
    netIsLocalClientSocket(cls.netcon) === true;
}

/** @see Ironwail Quake/cl_parse.c CL_ParseStuffText */
export function clParseStuffText(msg: string): void {
  // a fragment never completes a line from another source
  const local = clStuffTextIsLocal();
  if (local !== clStuffcmdbufLocal) {
    clStuffcmdbuf = "";
    clStuffcmdbufLocal = local;
  }

  // q_strlcat into the 1024-byte cl.stuffcmdbuf truncates the same way
  clStuffcmdbuf = (clStuffcmdbuf + msg).substring(0, 1023);
  const end = clStuffcmdbuf.lastIndexOf("\n");
  if (end === -1) {
    return;
  }

  let text = clStuffcmdbuf.substring(0, end + 1);
  clStuffcmdbuf = clStuffcmdbuf.substring(end + 1);
  if (text.includes("//")) {
    text = clTakeServerLines(text);
    if (text.length === 0) {
      return;
    }
  }

  const csqc = clState.csqcParseStuffCmd;
  if (csqc === null) {
    clAddStuffedText(text, local);
    return;
  }

  // QSS runs each line as it is read and gives CSQC the ones nothing answers
  // to, so a line is queued before the next goes to the program, in order
  let queued = "";
  let pos = 0;
  while (pos < text.length) {
    const end = text.indexOf("\n", pos) + 1;
    const line = text.substring(pos, end);
    pos = end;
    if (clStuffLineIsKnown(line) === true) {
      queued += line;
      continue;
    }
    if (queued !== "") {
      clAddStuffedText(queued, local);
      queued = "";
    }
    if (csqc(line) === false) queued = line;
  }
  if (queued !== "") clAddStuffedText(queued, local);
}

function clAddStuffedText(text: string, local: boolean): void {
  if (local === true) {
    cbufAddText(text);
  } else {
    cbufAddServerText(text);
  }
}

/**
 * Whether a stuffed line starts with a command, cvar or alias, as QSS's
 * Cmd_ExecuteString finds one ("//" lines are tried without the slashes).
 * Not in C: the line isn't run here, the command buffer does.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseStuffText
 */
function clStuffLineIsKnown(line: string): boolean {
  let start = 0;
  while (start < line.length && line.charCodeAt(start) <= 32) start++;
  if (line.startsWith("//", start)) start += 2;
  let end = start;
  while (end < line.length && line.charCodeAt(end) > 32 && line[end] !== ";") {
    end++;
  }
  const name = line.substring(start, end);
  if (name === "") return true; // nothing to run: not the program's either
  return cmdFindCommand(name) !== null || cmdAliasExists(name) ||
    cvarFindVar(name) !== null;
}

// clReadStatToken's token, and where it stopped
let clStatToken = "";
let clStatPos = 0;

/**
 * Reads the next token of a "//st" line from clStatPos into clStatToken,
 * and returns false at the end of the line. A quoted token may hold newlines,
 * as Ironwail's COM_Parse reads it. Deviation: Ironwail goes on to treat the
 * lines inside it as further stuffed lines; here they are only the string's.
 */
function clReadStatToken(text: string): boolean {
  let pos = clStatPos;
  while (
    pos < text.length && text[pos] !== "\n" && text.charCodeAt(pos) <= 32
  ) {
    pos++;
  }
  if (
    pos >= text.length || text[pos] === "\n" || text.startsWith("//", pos)
  ) {
    clStatPos = pos;
    return false;
  }

  if (text[pos] === '"') {
    let close = text.indexOf('"', pos + 1);
    let after = close + 1;
    if (close === -1) { // unterminated: the string ends with its line
      close = text.indexOf("\n", pos + 1);
      if (close === -1) close = text.length;
      after = close;
    }
    clStatToken = text.substring(pos + 1, close);
    clStatPos = after;
    return true;
  }

  const start = pos;
  while (pos < text.length && text.charCodeAt(pos) > 32) {
    pos++;
  }
  clStatToken = text.substring(start, pos);
  clStatPos = pos;
  return true;
}

/** C's atof, for what "%i" and "%g" write: exponents, inf and nan included */
function clStatValue(token: string): number {
  const value = parseFloat(token);
  if (!Number.isNaN(value)) return value;
  const lower = token.toLowerCase();
  if (lower.includes("nan")) return NaN;
  if (lower.startsWith("inf") || lower.startsWith("+inf")) return Infinity;
  if (lower.startsWith("-inf")) return -Infinity;
  return 0;
}

/**
 * Ironwail cl_main.c CL_SetStat_f ("st") and CL_SetStatString_f ("sts"):
 * pairs of a stat number and its value, the rest of the line.
 */
function clSetStatLine(text: string, isString: boolean): void {
  while (clReadStatToken(text)) {
    const num = clStatToken;
    if (!clReadStatToken(text)) return; // a number without a value
    const stnum = parseInt(num, 10) || 0; // atoi
    // Ironwail Host_Errors here too
    if (stnum < 0 || stnum >= MAX_CL_STATS) {
      clientHostCalls.hostError(
        (isString ? "CL_SetStatString_f" : "CL_SetStat_f") + ": stnum(" +
          stnum + ") >= MAX_CL_STATS",
      );
    }
    if (isString) {
      cl.statss[stnum] = clStatToken;
    } else {
      const value = clStatValue(clStatToken);
      cl.statsf[stnum] = value;
      cl.stats[stnum] = qFloatToInt(value);
    }
  }
}

/**
 * Ironwail cl_main.c V_Water_f, the argument of "//v_water": forces the
 * underwater sound filter on (nonzero) or off. Without one, nothing changes.
 */
function clSetWaterLine(text: string): void {
  if (clReadStatToken(text)) {
    cl.forceunderwater = (parseInt(clStatToken, 10) || 0) !== 0; // atoi
  }
}

/**
 * Applies the "//st", "//sts" and "//v_water" lines of whole lines of stuffed
 * text and returns the rest, in order. Ironwail runs them as server commands
 * (Cmd_ExecuteString with src_server), so a ";" doesn't end one.
 */
function clTakeServerLines(text: string): string {
  let rest = "";
  let pos = 0;
  while (pos < text.length) {
    let end = text.indexOf("\n", pos);
    if (end === -1) end = text.length;

    if (text.startsWith("//", pos)) {
      clStatPos = pos + 2;
      if (clReadStatToken(text)) {
        const name = clStatToken.toLowerCase();
        if (name === "st" || name === "sts") {
          clSetStatLine(text, name === "sts");
          // a quoted string may have run past this line's end
          end = text.indexOf("\n", clStatPos);
          pos = end === -1 ? text.length : end + 1;
          continue;
        }
        if (name === "v_water") {
          clSetWaterLine(text);
          pos = end + 1;
          continue;
        }
      }
    }

    rest += text.substring(pos, end + 1);
    pos = end + 1;
  }
  return rest;
}

// Ironwail clears cl.stuffcmdbuf with the rest of client_state_t
export function clClearStuffText(): void {
  clStuffcmdbuf = "";
}

// The svc handlers. clParseServerMessage looks each command byte up in the
// reader's table (see clSetProtocol) instead of id's switch; the bodies are
// the switch's cases. Each takes the command byte.

function clParseIllegible(_cmd: number) {
  clientHostCalls.hostError(
    "CL_ParseServerMessage: Illegible server message\n",
  );
}

/** A command byte with the high bit set is a fast update (protocol 15) */
function clParseFastUpdate(cmd: number) {
  clParseUpdate(cmd & 127);
}

/** A fast update under PROTOCOL_FITZQUAKE and PROTOCOL_RMQ */
function clParseFastUpdateFitz(cmd: number) {
  clParseUpdateFitz(cmd & 127);
}

function clParseSvcNop(_cmd: number) {
  // svc_nop does nothing
}

function clParseSvcTime(_cmd: number) {
  cl.mtime[1] = cl.mtime[0];
  cl.mtime[0] = msgReadFloat();
  _setAnglesHandled = false;
}

function clParseSvcClientdata(_cmd: number) {
  clParseClientdata(msgReadShort(), VERSION_NETQUAKE);
}

function clParseSvcClientdataIcaro(_cmd: number) {
  clParseClientdata(msgReadShort(), VERSION_ICARO);
}

function clParseSvcVersion(_cmd: number) {
  const i = msgReadLong();
  // Ironwail: accept any supported protocol and switch to it
  if (clSetProtocol(i, clProtocolflags, clFte.pext2) === false) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: Server is protocol " + i + " instead of " +
        CL_SUPPORTED_PROTOCOLS,
    );
  }
}

/**
 * svc_version under PROTOCOL_ICARO
 * (docs/design/protocol-design.md, "Versioning rules", rule 10): it must name 1015,
 * and doesn't change the game profile.
 */
function clParseSvcVersionIcaro(_cmd: number) {
  const i = msgReadLong();
  if (i !== PROTOCOL_ICARO) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: Server is protocol " + i + " instead of " +
        PROTOCOL_ICARO,
    );
  }
}

function clParseSvcDisconnect(_cmd: number) {
  clientHostCalls.hostEndGame("Server disconnected\n");
}

// Web-only: the accessibility mirror reads what the server prints (pickups,
// deaths, chat), without the rest of the console
let clPrintHook: ((str: string) => void) | null = null;
export function clSetPrintHook(fn: ((str: string) => void) | null): void {
  clPrintHook = fn;
}

function clParseSvcPrint(_cmd: number) {
  const str = msgReadString();
  if (clPrintHook !== null) clPrintHook(str);
  // Quakespasm-Spiked CL_ParsePrint: the client program may take the text
  const csqc = clState.csqcParsePrint;
  if (csqc !== null && csqc(str) === true) return;
  conPrintf("%s", str);
}

function clParseSvcCenterprint(_cmd: number) {
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  // Quakespasm-Spiked CL_ParseCenterPrint: the program takes it, and calls
  // cprint if it wants the engine's
  const csqc = clState.csqcParseCenterPrint;
  if (csqc !== null && csqc(str) === true) return;
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

function clParseSvcStufftext(_cmd: number) {
  clParseStuffText(msgReadString());
}

function clParseSvcDamage(_cmd: number) {
  vParseDamage();
}

function clParseSvcServerinfo(_cmd: number) {
  clParseServerInfo();
  vid.recalcRefdef = true; // leave intermission full screen
}

// The view's new angles, for CSQC_Parse_SetAngles, and whether the program
// set the view for a svc_setangle in this message (the revision 9 turn that
// repeats it then leaves the view as the program made it)
const _setAngles = new Float32Array(3);
let _setAnglesHandled = false;

function clParseSvcSetangle(_cmd: number) {
  for (let i = 0; i < 3; i++) {
    _setAngles[i] = msgReadAngle();
  }
  const hook = clState.csqcParseSetAngles;
  if (hook !== null && hook(_setAngles, false)) {
    _setAnglesHandled = true;
    return;
  }
  vectorCopy(_setAngles, cl.viewangles);
  vectorCopy(cl.viewangles, cl.setangles); // for vCalcIntermissionRefdef
}

function clParseSvcSetview(_cmd: number) {
  const num = msgReadShort();
  // Deviation: QuakeSpasm and Ironwail (cl_parse.c CL_ParseServerMessage,
  // svc_setview) store any short and then read clEntities[cl.viewentity]
  // unchecked. clEntities grows on demand here, so refuse a number no edict
  // can have and allocate the rest: the view may precede its first update.
  if (num < 0 || num >= MAX_EDICTS) {
    clientHostCalls.hostError(
      "svc_setview: " + num + " is an invalid entity number",
    );
  }
  clEnsureEntities(num + 1);
  cl.viewentity = num;
  // The server sends the client's own edict first (SV_SendServerinfo);
  // later ones are cameras (Icaro: prediction keeps following the player).
  if (cl.playerentity === 0) {
    cl.playerentity = num;
  }
}

function clParseSvcLightstyle(_cmd: number) {
  const i = msgReadByte();
  // id and Ironwail stop past 63; QuakeSpasm-Spiked takes every byte.
  // A read past the end is -1, which C indexes with (see svc_updatename).
  if (i < 0) {
    clientHostCalls.hostError("svc_lightstyle: cut message");
  }
  // QuakeSpasm (cl_parse.c) q_strlcpy's into map[MAX_STYLESTRING]: at most
  // 63 characters are kept
  clLightstyle[i].map = msgReadString().slice(0, MAX_STYLESTRING - 1);
  clLightstyle[i].length = clLightstyle[i].map.length;
}

/**
 * Netcode metrics (Icaro, no reference): sounds and temp entities parsed, read
 * by tools/netplay to compare with what the room sent.
 */
export const clEventCounts = { sounds: 0, tempents: 0 };

function clParseSvcSound(_cmd: number) {
  clEventCounts.sounds++;
  clParseStartSoundPacket();
}

function clParseSvcStopsound(_cmd: number) {
  const i = msgReadShort();
  sStopSound(i >> 3, i & 7);
}

function clParseSvcUpdatename(_cmd: number) {
  const i = msgReadByte();
  // Deviation: a read past the end is -1, which QuakeSpasm and Ironwail
  // (cl_parse.c) index with before their msg_badread Host_Error
  if (i < 0 || i >= cl.maxclients) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: svc_updatename > MAX_SCOREBOARD",
    );
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked. QuakeSpasm
  // q_strlcpy's into name[MAX_SCOREBOARDNAME]: at most 31 characters are kept
  cl.scores[i].name = msgReadString().slice(0, MAX_SCOREBOARDNAME - 1);
  if (clState.csqcPlayerInfoChanged !== null) clState.csqcPlayerInfoChanged(i);
}

function clParseSvcUpdatefrags(_cmd: number) {
  const i = msgReadByte();
  if (i < 0 || i >= cl.maxclients) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: svc_updatefrags > MAX_SCOREBOARD",
    );
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked
  cl.scores[i].frags = msgReadShort();
}

function clParseSvcUpdatecolors(_cmd: number) {
  const i = msgReadByte();
  if (i < 0 || i >= cl.maxclients) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: svc_updatecolors > MAX_SCOREBOARD",
    );
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked
  cl.scores[i].colors = msgReadByte();
  clNewTranslation(i);
  if (clState.csqcPlayerInfoChanged !== null) clState.csqcPlayerInfoChanged(i);
}

function clParseSvcParticle(_cmd: number) {
  clParseParticleEffect();
}

function clParseSvcSpawnbaseline(_cmd: number) {
  const i = msgReadShort();
  // must use clEntityNum() to force cl.numEntities up
  clParseBaseline(clEntityNum(i), VERSION_NETQUAKE);
}

function clParseSvcSpawnstatic(_cmd: number) {
  clParseStatic(VERSION_NETQUAKE);
}

function clParseSvcTempEntity(_cmd: number) {
  // cl_tent.c CL_ParseTEnt: the game's temp entities (protocol.tempEntities)
  const te = gameClientState.tempEntities;
  if (te === null) clientHostCalls.hostError("CL_ParseTEnt: no temp entities");
  clEventCounts.tempents++;
  // the program may take the message (its own temp entities); if it returns
  // false the engine reads it from the type byte, which the program may have
  // read already
  const hook = clState.csqcParseTempEntity;
  if (hook !== null) {
    const start = msgState.msgReadCount;
    if (hook()) return;
    msgState.msgReadCount = start;
  }
  te.parse();
}

function clParseSvcSetpause(_cmd: number) {
  cl.paused = msgReadByte();
  if (cl.paused !== 0) {
    cdAudioPause();
  } else {
    cdAudioResume();
  }
}

function clParseSvcSignonnum(_cmd: number) {
  const i = msgReadByte();
  if (i <= cls.signon) {
    clientHostCalls.hostError("Received signon %i when at %i", i, cls.signon);
  }
  cls.signon = i;
  // a level load's stall isn't packet loss
  netDiagClearWindow(cls.netcon);
  clState.clSignonReply();
}

function clParseSvcKilledmonster(_cmd: number) {
  cl.stats[STAT_MONSTERS]++;
  cl.statsf[STAT_MONSTERS] = cl.stats[STAT_MONSTERS];
}

function clParseSvcFoundsecret(_cmd: number) {
  cl.stats[STAT_SECRETS]++;
  cl.statsf[STAT_SECRETS] = cl.stats[STAT_SECRETS];
}

// Deviation: Sys_Error in id's C and Ironwail; Host_Error keeps the page
function clCheckStat(i: number): number {
  if (i < 0 || i >= MAX_CL_STATS) {
    clientHostCalls.hostError("svc_updatestat: " + i + " is invalid");
  }
  return i;
}

function clParseSvcUpdatestat(_cmd: number) {
  const i = clCheckStat(msgReadByte());
  clSetStat(i, msgReadLong());
}

/** @see QW/client/cl_parse.c CL_SetStat */
function clSetStat(i: number, value: number) {
  cl.stats[i] = value;
  cl.statsf[i] = value;
}

// Icaro's server sends its ping under STAT_ITEMS's number, which other
// servers and QuakeSpasm's mid-map demos mean as the items
function clParseSvcUpdatestatIcaro(_cmd: number) {
  const i = msgReadByte();
  if (i !== STAT_PING) {
    clSetStat(clCheckStat(i), msgReadLong());
    return;
  }
  cl.serverPing = msgReadLong();
}

function clParseSvcSpawnstaticsound(_cmd: number) {
  clParseStaticSound(VERSION_NETQUAKE);
}

function clParseSvcSkybox(_cmd: number) {
  const name = msgReadString();
  if (clState.clRenderer !== null) {
    clState.clRenderer.session.loadSkyBox(name);
  }
}

function clParseSvcBf(_cmd: number) {
  cmdExecuteString("bf", srcCommand);
}

function clParseSvcFog(_cmd: number) {
  fogParseServerMessage();
}

function clParseSvcSpawnbaseline2(_cmd: number) {
  const i = msgReadShort();
  // must use clEntityNum() to force cl.numEntities up
  clParseBaseline(clEntityNum(i), VERSION_FITZ);
}

function clParseSvcSpawnstatic2(_cmd: number) {
  clParseStatic(VERSION_FITZ);
}

function clParseSvcSpawnstaticsound2(_cmd: number) {
  clParseStaticSound(VERSION_FITZ);
}

function clParseSvcCdtrack(_cmd: number) {
  cl.cdtrack = msgReadByte();
  cl.looptrack = msgReadByte();
  if ((cls.demoplayback || cls.demorecording) && (cls.forcetrack !== -1)) {
    cdAudioPlay(cls.forcetrack, true);
  } else {
    cdAudioPlay(cl.cdtrack, true);
  }
}

function clParseSvcIntermission(_cmd: number) {
  cl.intermission = 1;
  cl.completedTime = cl.time;
  vid.recalcRefdef = true; // go to full screen
}

function clParseSvcFinale(_cmd: number) {
  cl.intermission = 2;
  cl.completedTime = cl.time;
  vid.recalcRefdef = true; // go to full screen
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

function clParseSvcCutscene(_cmd: number) {
  cl.intermission = 3;
  cl.completedTime = cl.time;
  vid.recalcRefdef = true; // go to full screen
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

function clParseSvcSellscreen(_cmd: number) {
  cmdExecuteString("help", srcCommand);
}

function clParseSvcPlayerinfo(_cmd: number) {
  clParsePlayerInfo();
}

function clParseSvcServersequence(_cmd: number) {
  clSetServerSequence(msgReadLong());
}

// This message's svc_moveack, or -1: svc_clientdata takes it
let clMoveack = -1;

function clParseSvcMoveack(_cmd: number) {
  clMoveack = msgReadShort() & 0xffff;
}

/**
 * QW/client/cl_parse.c svc_chokecount: snapshots the server held back before
 * this one, for r_netgraph, showdrop and ping
 */
function clParseSvcChokecount(_cmd: number) {
  const count = msgReadByte();
  if (cls.demoplayback === false) netDiagChoked(cls.netcon, count);
}

// Not in C (revision 9): a turn of the view, repeated until the moves say it
// was seen (teleport.ts). The first time, the view takes its angles, as
// svc_setangle sets them (and with its precision), in case that was lost, and
// the moves made before it
// are turned for prediction.
const _teleportCum = new Float32Array(3);
const _teleportAngles = new Float32Array(3);
function clParseSvcIcaroTeleport(_cmd: number) {
  const count = msgReadByte();
  for (let i = 0; i < 3; i++) _teleportCum[i] = msgReadFloat();
  for (let i = 0; i < 3; i++) _teleportAngles[i] = msgReadAngle();
  if (cls.demoplayback) return;
  // The moves are turned whatever the program makes of the turn
  // (CSQC_Parse_SetAngles); the view is only set here if it did not set it
  if (clTeleportNote(count, _teleportCum) && _setAnglesHandled === false) {
    // the turn this stands in for (svc_setangle) was lost, so the program is
    // told of it now
    const hook = clState.csqcParseSetAngles;
    if (hook !== null && hook(_teleportAngles, false)) return;
    vectorCopy(_teleportAngles, cl.viewangles);
    vectorCopy(cl.viewangles, cl.setangles); // as svc_setangle does
  }
}

function clParseSvcPacketentities(_cmd: number) {
  clParsePacketEntities(false);
}

function clParseSvcDeltapacketentities(_cmd: number) {
  clParsePacketEntities(true);
}

/**
 * svc_icaro_ext (protocol.ts): an optional extension. A known id whose
 * capability the server set runs its handler, and what that leaves of the
 * length is skipped after it; any other id is skipped by its length. A length
 * past the end of the message is a hostError.
 */
function clParseSvcIcaroExt(_cmd: number) {
  const id = msgReadShort() & 0xffff;
  const length = msgReadShort() & 0xffff;
  if (
    msgState.msgBadRead === true ||
    msgState.msgReadCount + length > msgState.netMessage.cursize
  ) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: svc_icaro_ext " + id + " overruns the message",
    );
  }
  const end = msgState.msgReadCount + length;
  if (
    (id === ICARO_EXT_ENTSCALE || id === ICARO_EXT_STATICSCALE) &&
    clIcaro.optional.length > 0 &&
    (clIcaro.optional[0] & ICAP_OPT_ENTSCALE) !== 0
  ) {
    if (id === ICARO_EXT_ENTSCALE) {
      clParseEntScale(length);
    } else if (length >= 1 && clStaticScalable !== null) {
      clParseStaticScale();
    }
  } else if (
    id === ICARO_EXT_LERPFINISH && clIcaro.optional.length > 0 &&
    (clIcaro.optional[0] & ICAP_OPT_LERPFINISH) !== 0
  ) {
    clParseLerpFinish(length);
  } else if (id === ICARO_EXT_CSPROGS) {
    csdlChunk(length); // revision 12: part of the server's csprogs.dat
  } else if (
    (id === ICARO_EXT_ENTEFFECTS || id === ICARO_EXT_STATICEFFECTS) &&
    clIcaro.optional.length > 0 &&
    (clIcaro.optional[0] & ICAP_OPT_ENTEFFECTS) !== 0
  ) {
    if (id === ICARO_EXT_ENTEFFECTS) {
      clParseEntEffects(length);
    } else if (length >= 2 && clStaticEmitter !== null) {
      clStaticEmitter.emiteffectnum = msgReadShort() & 0x3fff;
    }
  }
  while (msgState.msgReadCount < end) {
    msgReadByte();
  }
}

// Entity scale under PROTOCOL_ICARO (ICARO_EXT_ENTSCALE in protocol.ts): the
// ENTSCALE_* byte of each entity number for the latest datagram. Entities
// not in clEntscaleNums have ENTSCALE_DEFAULT; the list lets a reset touch
// only the entries a datagram set. clRelinkEntities copies them to
// clEntities (cl_main.ts).
const clEntscale = new Uint8Array(MAX_EDICTS).fill(ENTSCALE_DEFAULT);
const clEntscaleNums = new Uint16Array(MAX_EDICTS);
let clEntscaleCount = 0;
let clEntscaleFresh = false; // set by ICARO_EXT_ENTSCALE until the packet entities
// The static entity ICARO_EXT_STATICSCALE applies to: the last one parsed
let clStaticScalable: Entity | null = null;

/** The ENTSCALE_* byte for an entity number under PROTOCOL_ICARO */
export function clEntityScale(num: number): number {
  return num < MAX_EDICTS ? clEntscale[num] : ENTSCALE_DEFAULT;
}

function clResetEntScale() {
  for (let i = 0; i < clEntscaleCount; i++) {
    clEntscale[clEntscaleNums[i]] = ENTSCALE_DEFAULT;
  }
  clEntscaleCount = 0;
}

/** ICARO_EXT_ENTSCALE: [short entnum] [byte scale] pairs, the whole state */
function clParseEntScale(length: number) {
  clResetEntScale();
  const count = (length / 3) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const scale = msgReadByte();
    if (num >= MAX_EDICTS) {
      continue;
    }
    if (clEntscale[num] === ENTSCALE_DEFAULT) {
      clEntscaleNums[clEntscaleCount++] = num;
    }
    clEntscale[num] = scale;
  }
  clEntscaleFresh = true;
}

// Think intervals under PROTOCOL_ICARO (ICARO_EXT_LERPFINISH in
// protocol.ts): U_LERPFINISH's byte per entity number for the latest datagram,
// 0 for none, and that datagram's time. clRelinkEntities sets lerpfinish and
// LERP_FINISH from them (cl_main.ts).
const clLerpfinish = new Uint8Array(MAX_EDICTS);
const clLerpfinishNums = new Uint16Array(MAX_EDICTS);
let clLerpfinishCount = 0;
let clLerpfinishMsgtime = 0;
let clLerpfinishFresh = false; // set by the message until the packet entities

/**
 * The lerpfinish time of an entity number under PROTOCOL_ICARO, as QuakeSpasm
 * cl_parse.c CL_ParseUpdate computes it from U_LERPFINISH, or 0 for none
 */
export function clEntityLerpFinish(num: number): number {
  if (num >= MAX_EDICTS || clLerpfinish[num] === 0) {
    return 0;
  }
  return clLerpfinishMsgtime + clLerpfinish[num] / 255;
}

function clResetLerpFinish() {
  for (let i = 0; i < clLerpfinishCount; i++) {
    clLerpfinish[clLerpfinishNums[i]] = 0;
  }
  clLerpfinishCount = 0;
}

/** ICARO_EXT_LERPFINISH: [short entnum] [byte time] pairs, the whole state */
function clParseLerpFinish(length: number) {
  clResetLerpFinish();
  clLerpfinishMsgtime = cl.mtime[0]; // svc_time comes first
  const count = (length / 3) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const time = msgReadByte();
    if (num >= MAX_EDICTS) {
      continue;
    }
    if (clLerpfinish[num] === 0) {
      clLerpfinishNums[clLerpfinishCount++] = num;
    }
    clLerpfinish[num] = time;
  }
  clLerpfinishFresh = true;
}

// Particle effects under PROTOCOL_ICARO (ICARO_EXT_ENTEFFECTS): each entity
// number's trail and emit effect for the latest datagram, kept as entity scale
// is. clLinkPacketEntities draws them (cl_main.ts).
let clEffectsFresh = false; // set by the message until the packet entities
let clStaticEmitter: Entity | null = null;

/** ICARO_EXT_ENTEFFECTS: [short entnum] [short trail] [short emit], all */
function clParseEntEffects(length: number) {
  clResetEntEffects();
  const count = (length / 6) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const trail = msgReadShort() & 0x3fff;
    const emit = msgReadShort() & 0x3fff;
    if (num >= MAX_EDICTS) {
      continue;
    }
    clAddEntityEffects(num, trail, emit);
  }
  clEffectsFresh = true;
}

/**
 * ICARO_EXT_STATICSCALE: the scale of the static entity just parsed
 * (QuakeSpasm's B_SCALE in svc_spawnstatic2). CL_ParseStatic linked it into
 * the world at the default scale, so it is linked again at its own size.
 */
function clParseStaticScale() {
  const ent = clStaticScalable!; // clParseSvcIcaroExt checked it
  clStaticScalable = null;
  ent.baseline.scale = msgReadByte();
  ent.scale = ent.baseline.scale;
  rRemoveEfrags(ent);
  rAddEfrags(ent);
}

// used by the 2021 re-release (Ironwail cl_parse.c). Ironwail hands the id
// to Steam; there are no achievements here.
function clParseSvcAchievement(_cmd: number) {
  conDPrintf("Ignoring svc_achievement (%s)\n", msgReadString());
}

function clParseSvcLocalsound(_cmd: number) {
  clParseLocalSound();
}

// Nehahra's two picture messages: nothing is drawn (Quakespasm-Spiked parses
// them only so as not to stop)
function clParseSvcdpShowpic(_cmd: number) {
  msgReadString(); // slot
  msgReadString(); // picture
  msgReadByte(); // x
  msgReadByte(); // y
  conDPrintf("Ignoring svcdp_showpic\n");
}

function clParseSvcdpHidepic(_cmd: number) {
  msgReadString(); // slot
  conDPrintf("Ignoring svcdp_hidepic\n");
}

// A precache sent during a level, as QuakeSpasm-Spiked's server and its
// mid-map demos do (cl_parse.c CL_ParsePrecache). Deviation: QSS refuses it
// without its protocol extensions, which no Icaro stream negotiates.
function clParseSvcdpPrecache(_cmd: number) {
  const code = msgReadShort() & 0xffff;
  const index = code & 0x3fff;
  const name = msgReadString();
  const kind = code >> 14;
  if (index === 0) return;
  if (kind === 0 && index < MAX_MODELS) {
    cl.modelPrecache[index] = modForName(name, false);
  } else if (kind === 1 && index < MAX_PARTICLETYPES) {
    cl.particlePrecache[index] = name.toLowerCase();
    clientEffects.pscriptPrecacheEffect(name);
  } else if (kind === 2 && index < MAX_SOUNDS) {
    cl.soundPrecache[index] = sPrecacheSound(name);
  }
}

const _effectOrg = new Float32Array(3);
const _effectVel = new Float32Array(3);

// A scripted particle effect at a point (QuakeSpasm-Spiked cl_parse.c
// CL_ParseParticles)
function clParseSvcdpPointparticles(cmd: number) {
  const effect = msgReadShort();
  for (let i = 0; i < 3; i++) _effectOrg[i] = msgReadCoord();
  let count = 1;
  if (cmd === svcdp_pointparticles1) {
    _effectVel.fill(0);
  } else {
    for (let i = 0; i < 3; i++) _effectVel[i] = msgReadCoord();
    count = msgReadShort();
  }
  const name = cl.particlePrecache[effect];
  if (name === undefined || name === "") return;
  clientEffects.pscriptRunEffect(
    cl.worldmodel,
    name,
    _effectOrg,
    _effectVel,
    count,
    cl.time,
  );
}

/**
 * QuakeC's trailparticles: an effect drawn from one point to another, as the
 * trail of an entity
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseParticles
 */
function clParseSvcdpTrailparticles(_cmd: number) {
  const entity = msgReadShort();
  const effect = msgReadShort();
  for (let i = 0; i < 3; i++) _effectOrg[i] = msgReadCoord();
  for (let i = 0; i < 3; i++) _effectVel[i] = msgReadCoord(); // the end
  const name = cl.particlePrecache[effect];
  if (name === undefined || name === "") return;
  clientEffects.pscriptTrail(
    cl.worldmodel,
    name,
    entity,
    _effectOrg,
    _effectVel,
    1,
    cl.time,
    0,
  );
}

/** An svc handler; it takes the command byte */
type SvcHandler = (cmd: number) => void;

/**
 * A reader's handler table: 256 entries, one per command byte. `entries` is
 * a list of [svc, handler] pairs; other numbers below 128 are illegible, and
 * 128 to 255 go to `fastupdate`.
 */
function clBuildHandlers(
  entries: [number, SvcHandler][],
  fastupdate: SvcHandler,
): SvcHandler[] {
  const handlers: SvcHandler[] = new Array(256).fill(clParseIllegible);
  for (let i = 128; i < 256; i++) {
    handlers[i] = fastupdate;
  }
  for (let i = 0; i < entries.length; i++) {
    handlers[entries[i][0]] = entries[i][1];
  }
  return handlers;
}

/**
 * The handlers whose payload is the same under every protocol the client
 * reads: id's svcs (whose coordinates and angles follow the reader's modes)
 * and the two 2021 rerelease ones Ironwail reads under every protocol.
 */
function clSharedHandlers(): [number, SvcHandler][] {
  return [
    [svc_nop, clParseSvcNop],
    [svc_disconnect, clParseSvcDisconnect],
    [svc_updatestat, clParseSvcUpdatestat],
    [svc_version, clParseSvcVersion],
    [svc_setview, clParseSvcSetview],
    [svc_sound, clParseSvcSound],
    [svc_time, clParseSvcTime],
    [svc_print, clParseSvcPrint],
    [svc_stufftext, clParseSvcStufftext],
    [svc_setangle, clParseSvcSetangle],
    [svc_serverinfo, clParseSvcServerinfo],
    [svc_lightstyle, clParseSvcLightstyle],
    [svc_updatename, clParseSvcUpdatename],
    [svc_updatefrags, clParseSvcUpdatefrags],
    [svc_stopsound, clParseSvcStopsound],
    [svc_updatecolors, clParseSvcUpdatecolors],
    [svc_particle, clParseSvcParticle],
    [svc_damage, clParseSvcDamage],
    [svc_temp_entity, clParseSvcTempEntity],
    [svc_setpause, clParseSvcSetpause],
    [svc_signonnum, clParseSvcSignonnum],
    [svc_centerprint, clParseSvcCenterprint],
    [svc_killedmonster, clParseSvcKilledmonster],
    [svc_foundsecret, clParseSvcFoundsecret],
    [svc_intermission, clParseSvcIntermission],
    [svc_finale, clParseSvcFinale],
    [svc_cdtrack, clParseSvcCdtrack],
    [svc_sellscreen, clParseSvcSellscreen],
    [svc_cutscene, clParseSvcCutscene],
    [svc_achievement, clParseSvcAchievement],
    [svc_localsound, clParseSvcLocalsound],
  ];
}

/**
 * Ironwail's coordinate and angle modes from the protocol flags (common.c
 * MSG_ReadCoord and MSG_ReadAngle), in its order of precedence. With no
 * flags (protocols 15 and 666): short coordinates and byte angles.
 */
function clSetCoordModesFromFlags(flags: number) {
  let coordmode: MsgCoordMode = MSG_COORD_16;
  if ((flags & PRFL_FLOATCOORD) !== 0) {
    coordmode = MSG_COORD_FLOAT;
  } else if ((flags & PRFL_INT32COORD) !== 0) {
    coordmode = MSG_COORD_INT32_16;
  } else if ((flags & PRFL_24BITCOORD) !== 0) {
    coordmode = MSG_COORD_24;
  }
  let anglemode: MsgAngleMode = MSG_ANGLE_8;
  if ((flags & PRFL_FLOATANGLE) !== 0) {
    anglemode = MSG_ANGLE_FLOAT;
  } else if ((flags & PRFL_SHORTANGLE) !== 0) {
    anglemode = MSG_ANGLE_16;
  }
  msgState.msgCoordMode = coordmode;
  msgState.msgAngleMode = anglemode;
}

/** PROTOCOL_ICARO: int32 eighths and byte angles (protocol.ts) */
function clSetCoordModesIcaro(_flags: number) {
  msgState.msgCoordMode = MSG_COORD_INT32_8;
  msgState.msgAngleMode = MSG_ANGLE_8;
}

// The messages of a stream with FTE extensions (Quakespasm-Spiked cl_parse.c
// CL_ParseServerMessage). The 15, 666 and 999 messages stay, so these add to
// them; PROTOCOL_ICARO takes no extensions.

function clCheckFte(bit: number, name: string): void {
  if ((clFte.pext2 & bit) === 0) {
    clientHostCalls.hostError("Received " + name + " but extension not active");
  }
}

function clParseSvcTimeFte(cmd: number) {
  clParseSvcTime(cmd);
  // the server's ack of our move sequence
  if ((clFte.pext2 & PEXT2_PREDINFO) !== 0) msgReadShort();
}

function clParseSvcUpdatestatFte(_cmd: number) {
  const i = msgReadByte();
  const value = msgReadLong();
  fteSetStat(i, value, value);
}

function clParseSvcdpUpdatestatbyte(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcdp_updatestatbyte");
  const i = msgReadByte();
  const value = msgReadByte();
  fteSetStat(i, value, value);
}

function clParseSvcfteUpdatestatfloat(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updatestatfloat");
  const i = msgReadByte();
  const value = msgReadFloat();
  fteSetStat(i, Math.trunc(value) | 0, value);
}

// CSQC's string stats: nothing here reads them
function clParseSvcfteUpdatestatstring(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updatestatstring");
  msgReadByte();
  msgReadString();
}

function clParseSvcfteSpawnstatic2(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_spawnstatic2");
  clParseStatic(VERSION_FTE);
}

function clParseSvcfteSpawnbaseline2(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_spawnbaseline2");
  fteParseSpawnBaseline();
}

function clParseSvcfteUpdateentities(_cmd: number) {
  clCheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updateentities");
  fteParseEntitiesUpdate();
}

function clParseSvcfteSetangledelta(_cmd: number) {
  for (let i = 0; i < 3; i++) {
    _setAngles[i] = fteReadAngle16();
  }
  const hook = clState.csqcParseSetAngles;
  if (hook !== null && hook(_setAngles, true)) return;
  for (let i = 0; i < 3; i++) cl.viewangles[i] += _setAngles[i];
  vectorCopy(cl.viewangles, cl.setangles);
}

// Voice chat is not played: [byte] sender, gen, seq, [short] length, data
function clParseSvcfteVoicechat(_cmd: number) {
  clCheckFte(PEXT2_VOICECHAT, "svcfte_voicechat");
  for (let i = 0; i < 3; i++) msgReadByte();
  for (let i = msgReadShort() & 0xffff; i > 0; i--) msgReadByte();
}

/**
 * svcdp_csqcentities in QSS's form (a 999 demo with FTE's extensions): no
 * length, so each update is read by CSQC_Ent_Update alone, and a client with
 * no program (or the HUD set) cannot go on.
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseCSQCEntitiesUpdate
 */
function clParseSvcdpCsqcentities(_cmd: number) {
  const update = clState.csqcEntUpdate;
  const remove = clState.csqcEntRemove;
  if (update === null || remove === null) {
    clientHostCalls.hostError("Received svc_csqcentities but unable to parse");
  }
  csqcNet.wideEntities = (clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0;
  for (;;) {
    let entnum = msgReadShort() & 0xffff;
    const removeFlag = (entnum & CSQC_ENT_REMOVE) !== 0;
    if (csqcNet.wideEntities === true && (entnum & CSQC_ENT_LONG) !== 0) {
      entnum = (entnum & 0x3fff) | (msgReadByte() << 14);
    } else {
      entnum &= ~CSQC_ENT_REMOVE;
    }
    if (
      (entnum === 0 && removeFlag === false) || msgState.msgBadRead === true
    ) {
      return; // the end of the list
    }
    if (removeFlag === true) {
      if (entnum !== 0) remove(entnum);
    } else {
      update(entnum);
    }
  }
}

/**
 * svcdp_csqcentities in PROTOCOL_ICARO (revision 11): the list of entries
 * csqc.ts writes (CSQC_ENT_* in protocol_defs.ts), each update with its
 * length. A client with no program skips them by it, and one with a program
 * runs CSQC_Ent_Update on each and goes on from the end of the update
 * whatever the program read (FTEQW's "sized" form).
 * @see Quakespasm-Spiked Quake/cl_parse.c CLFTE_ParseCSQCEntitiesUpdate
 * @see FTEQW engine/client/pr_csqc.c CSQC_ParseEntities
 */
function clParseSvcdpCsqcentitiesSized(_cmd: number) {
  const update = clState.csqcEntUpdate;
  const remove = clState.csqcEntRemove;
  csqcNet.wideEntities = false;
  for (;;) {
    const word = msgReadShort() & 0xffff;
    if (msgState.msgBadRead === true) {
      clientHostCalls.hostError(
        "CL_ParseServerMessage: svc_csqcentities overruns the message",
      );
    }
    if (word === 0) return; // the end of the list
    let entnum = word & 0x3fff;
    // a number past 14 bits
    if ((word & CSQC_ENT_LONG) !== 0) entnum |= msgReadByte() << 14;
    if ((word & CSQC_ENT_REMOVE) !== 0) {
      if (remove !== null && entnum !== 0) remove(entnum);
      continue;
    }
    const length = msgReadShort() & 0xffff;
    if (
      (msgState.msgBadRead as boolean) === true ||
      msgState.msgReadCount + length > msgState.netMessage.cursize
    ) {
      clientHostCalls.hostError(
        "CL_ParseServerMessage: svc_csqcentities overruns the message",
      );
    }
    const end = msgState.msgReadCount + length;
    if (update !== null && entnum !== 0) update(entnum);
    if (msgState.msgReadCount !== end && update !== null) {
      conDPrintf(
        "CSQC entity %d: the program read %d of %d bytes\n",
        entnum,
        msgState.msgReadCount - (end - length),
        length,
      );
    }
    if ((msgState.msgBadRead as boolean) === true) {
      clientHostCalls.hostError(
        "CL_ParseServerMessage: svc_csqcentities overruns the message",
      );
    }
    msgState.msgReadCount = end; // an update that was read short or long
  }
}

/**
 * svcfte_cgamepacket: the rest is CSQC_Parse_Event's to read. Without the
 * program's handler the message cannot be skipped, as in QSS.
 * @see Quakespasm-Spiked Quake/cl_parse.c CL_ParseServerMessage
 */
function clParseSvcfteCgamepacket(_cmd: number) {
  const event = clState.csqcParseEvent;
  if (event === null) {
    clientHostCalls.hostError("CSQC_Parse_Event: Missing or incompatible CSQC");
  }
  csqcNet.wideEntities = (clFte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0;
  event();
}

function clFteHandlers(): [number, SvcHandler][] {
  return [
    ...clNetQuakeHandlers(),
    [svc_time, clParseSvcTimeFte],
    [svc_updatestat, clParseSvcUpdatestatFte],
    [svcdp_updatestatbyte, clParseSvcdpUpdatestatbyte],
    [svcfte_updatestatfloat, clParseSvcfteUpdatestatfloat],
    [svcfte_updatestatstring, clParseSvcfteUpdatestatstring],
    [svcfte_spawnstatic2, clParseSvcfteSpawnstatic2],
    [svcfte_spawnbaseline2, clParseSvcfteSpawnbaseline2],
    [svcfte_updateentities, clParseSvcfteUpdateentities],
    [svcfte_setangledelta, clParseSvcfteSetangledelta],
    [svcfte_voicechat, clParseSvcfteVoicechat],
    [svcdp_csqcentities, clParseSvcdpCsqcentities],
    [svcfte_cgamepacket, clParseSvcfteCgamepacket],
  ];
}

// A protocol reader (docs/design/protocol-design.md, "Client dispatch"): the
// protocol number, the function that sets the coordinate and angle modes
// from the protocol flags, and the handler table. Not in C, where one switch
// in clParseServerMessage tests cl.protocol inside the shared parsers.

/** A protocol reader */
type ClReader = {
  protocol: number;
  setmodes: (flags: number) => void;
  handlers: SvcHandler[];
  /** The table for a stream with FTE2 extensions; absent: none are read */
  fteHandlers?: SvcHandler[];
};

// FitzQuake 666 and RMQ 999 (Ironwail's demos and servers), read only: id's
// layouts plus FitzQuake's svcs 37 and 40 to 44 and its wider fast updates.
// QuakeSpasm and Ironwail read those svcs under protocol 15 too, so the two
// readers share them, with Nehahra's 35 and 36. Ironwail has no case for 38
// (svc_botchat) or 45 to 51 and 53 to 55 (the rerelease's), so they stay
// illegible.

/** What protocols 15, 666 and 999 read alike */
function clNetQuakeHandlers(): [number, SvcHandler][] {
  return [
    ...clSharedHandlers(),
    [svc_clientdata, clParseSvcClientdata],
    [svc_spawnbaseline, clParseSvcSpawnbaseline],
    [svc_spawnstatic, clParseSvcSpawnstatic],
    [svc_spawnstaticsound, clParseSvcSpawnstaticsound],
    [svcdp_showpic, clParseSvcdpShowpic],
    [svcdp_hidepic, clParseSvcdpHidepic],
    [svcdp_precache, clParseSvcdpPrecache],
    [svcdp_pointparticles, clParseSvcdpPointparticles],
    [svcdp_pointparticles1, clParseSvcdpPointparticles],
    [svcdp_trailparticles, clParseSvcdpTrailparticles],
    [svc_skybox, clParseSvcSkybox],
    [svc_bf, clParseSvcBf],
    [svc_fog, clParseSvcFog],
    [svc_spawnbaseline2, clParseSvcSpawnbaseline2],
    [svc_spawnstatic2, clParseSvcSpawnstatic2],
    [svc_spawnstaticsound2, clParseSvcSpawnstaticsound2],
  ];
}

/**
 * NetQuake 15 (id's demos): id's layouts, short coordinates, and the svcs of
 * the later engines above. It has none of Icaro's own svcs, which a protocol
 * 15 stream never holds.
 */
const clReaderNetquake: ClReader = {
  protocol: PROTOCOL_VERSION,
  setmodes: clSetCoordModesFromFlags,
  handlers: clBuildHandlers(clNetQuakeHandlers(), clParseFastUpdate),
  fteHandlers: clBuildHandlers(clFteHandlers(), clParseFastUpdate),
};

const clHandlersFitz = clBuildHandlers(
  clNetQuakeHandlers(),
  clParseFastUpdateFitz,
);
const clHandlersFitzFte = clBuildHandlers(
  clFteHandlers(),
  clParseFastUpdateFitz,
);

/** PROTOCOL_FITZQUAKE (666): short coordinates and byte angles, no flags */
const clReaderFitzquake: ClReader = {
  protocol: PROTOCOL_FITZQUAKE,
  setmodes: clSetCoordModesFromFlags,
  handlers: clHandlersFitz,
  fteHandlers: clHandlersFitzFte,
};

/** PROTOCOL_RMQ (999): FitzQuake's messages with svc_serverinfo's PRFL_* */
const clReaderRmq: ClReader = {
  protocol: PROTOCOL_RMQ,
  setmodes: clSetCoordModesFromFlags,
  handlers: clHandlersFitz,
  fteHandlers: clHandlersFitzFte,
};

/**
 * PROTOCOL_ICARO (protocol.ts): id's svcs and layouts, for QuakeC that writes
 * them, FitzQuake's *2 messages for the wide fields, Icaro's own svcs in the
 * engine layer (96 to 127, with the svc_icaro_ext escape) and the particle
 * effect messages. The server never sends fast updates, so 128 to 255 are
 * illegible (docs/design/protocol-design.md, "Two layers").
 */
const clReaderIcaro: ClReader = {
  protocol: PROTOCOL_ICARO,
  setmodes: clSetCoordModesIcaro,
  handlers: clBuildHandlers([
    ...clSharedHandlers(),
    [svc_updatestat, clParseSvcUpdatestatIcaro],
    [svc_clientdata, clParseSvcClientdataIcaro],
    [svc_spawnbaseline, clParseSvcSpawnbaseline],
    [svc_spawnstatic, clParseSvcSpawnstatic],
    [svc_spawnstaticsound, clParseSvcSpawnstaticsound],
    [svc_spawnbaseline2, clParseSvcSpawnbaseline2],
    [svc_spawnstatic2, clParseSvcSpawnstatic2],
    [svc_spawnstaticsound2, clParseSvcSpawnstaticsound2],
    [svc_version, clParseSvcVersionIcaro],
    [svc_playerinfo, clParseSvcPlayerinfo],
    [svc_packetentities, clParseSvcPacketentities],
    [svc_deltapacketentities, clParseSvcDeltapacketentities],
    [svc_serversequence, clParseSvcServersequence],
    [svc_moveack, clParseSvcMoveack],
    [svc_chokecount, clParseSvcChokecount],
    [svc_icaro_teleport, clParseSvcIcaroTeleport],
    [svc_icaro_ext, clParseSvcIcaroExt],
    [svcdp_csqcentities, clParseSvcdpCsqcentitiesSized],
    [svcfte_cgamepacket, clParseSvcfteCgamepacket],
    [svcdp_precache, clParseSvcdpPrecache],
    [svcdp_pointparticles, clParseSvcdpPointparticles],
    [svcdp_pointparticles1, clParseSvcdpPointparticles],
    [svcdp_trailparticles, clParseSvcdpTrailparticles],
  ], clParseIllegible),
};

/** The protocols clFindReader knows, for error messages */
const CL_SUPPORTED_PROTOCOLS = PROTOCOL_VERSION + ", " + PROTOCOL_FITZQUAKE +
  ", " + PROTOCOL_RMQ + " or " + PROTOCOL_ICARO;

// The FTE bits a stream may have (Quakespasm-Spiked protocol.h
// PEXT1_ACCEPTED_CLIENT and PEXT2_ACCEPTED_CLIENT)
const PEXT1_ACCEPTED = PEXT1_CSQC | PEXT1_HLBSP | PEXT1_Q2BSP | PEXT1_Q3BSP;
const PEXT2_ACCEPTED = PEXT2_PRYDONCURSOR | PEXT2_VOICECHAT |
  PEXT2_SETANGLEDELTA | PEXT2_REPLACEMENTDELTAS | PEXT2_MAXPLAYERS |
  PEXT2_PREDINFO | PEXT2_NEWSIZEENCODING | PEXT2_INFOBLOBS;

/** The PRFL_* flags CL_SetCoordModesFromFlags reads (Ironwail's list) */
const PRFL_SUPPORTED = PRFL_SHORTANGLE | PRFL_FLOATANGLE | PRFL_24BITCOORD |
  PRFL_FLOATCOORD | PRFL_EDICTSCALE | PRFL_INT32COORD;

/** The reader for a protocol number, or null if the client can't read it */
function clFindReader(protocol: number): ClReader | null {
  switch (protocol) {
    case PROTOCOL_VERSION:
      return clReaderNetquake;
    case PROTOCOL_FITZQUAKE:
      return clReaderFitzquake;
    case PROTOCOL_RMQ:
      return clReaderRmq;
    case PROTOCOL_ICARO:
      return clReaderIcaro;
    default:
      return null;
  }
}

// The reader in use. Icaro's until a server says otherwise, as the server
// writes it. Like the coordinate modes in msg_state.ts, it outlives
// clClearState (which zeroes cl.protocol) until the next svc_serverinfo or
// svc_version.
let clHandlers: SvcHandler[] = clReaderIcaro.handlers;
// Ironwail's cl.protocolflags (client.ts has no field for it)
let clProtocolflags = 0;

/**
 * What the last PROTOCOL_ICARO hello declared (protocol.ts): the game profile
 * and the required and optional capability words (unsigned, word 0 first).
 * Meaningful while cl.protocol is PROTOCOL_ICARO.
 */
export const clIcaro: {
  game: string;
  required: number[];
  optional: number[];
  /** the server's csprogs.dat: `comBlockChecksum` and size, 0 and 0 for none */
  csprogsHash: number;
  csprogsSize: number;
} = {
  game: "", // the installed game's (gameClientState.protocolId) once read
  required: [],
  optional: [],
  csprogsHash: 0,
  csprogsSize: 0,
};

/**
 * Selects the reader for `protocol` with the protocol flags `flags`, and sets
 * cl.protocol and the coordinate and angle modes. `pext2` is the stream's FTE2
 * extensions. Returns false, and changes nothing, if the client can't read the
 * protocol. svc_serverinfo and svc_version call it; tests and tools call it to
 * read a message without either.
 */
export function clSetProtocol(
  protocol: number,
  flags: number,
  pext2 = 0,
): boolean {
  const reader = clFindReader(protocol);
  if (reader === null || (pext2 !== 0 && reader.fteHandlers === undefined)) {
    return false;
  }
  clHandlers = pext2 !== 0 ? reader.fteHandlers! : reader.handlers;
  cl.protocol = protocol;
  clProtocolflags = flags;
  reader.setmodes(flags);
  return true;
}

/** @see WinQuake/cl_parse.c CL_ParseServerMessage */
export function clParseServerMessage(): void {
  // if recording demos, copy the message out
  if (cl_shownet.value === 1) {
    conPrintf("%i ", msgState.netMessage.cursize);
  } else if (cl_shownet.value === 2) {
    conPrintf("------------------\n");
  }

  // cl.onground stays as the last svc_clientdata left it. id cleared it here;
  // QuakeSpasm and Ironwail (CL_ParseServerMessage) don't.
  clMoveack = -1;

  // parse the message
  msgBeginReading();

  while (true) {
    if (msgState.msgBadRead) {
      clientHostCalls.hostError("CL_ParseServerMessage: Bad server message");
    }

    const cmd = msgReadByte();

    if (cmd === -1) {
      if (cl_shownet.value === 2) {
        conPrintf("%3i:%s\n", msgState.msgReadCount - 1, "END OF MESSAGE");
      }

      // QS/Ironwail: some mods never send the \n, so flush a pending
      // partial line at the end of a short message. The size check avoids
      // flushing a line that a full (overflowing) message split in two.
      if (clStuffcmdbuf.length > 0 && msgState.netMessage.cursize < 512) {
        clParseStuffText("\n");
      }

      if (clFte.pext2 !== 0) fteSyncItems();

      return; // end of message
    }

    if (cl_shownet.value === 2) {
      // if the high bit of the command byte is set, it is a fast update
      conPrintf(
        "%3i:%s\n",
        msgState.msgReadCount - 1,
        (cmd & 128) !== 0 ? "fast update" : (svcStrings[cmd] ?? "unknown"),
      );
    }

    // svc_serverinfo and svc_version can change the reader mid-message
    clHandlers[cmd](cmd);
  }
}

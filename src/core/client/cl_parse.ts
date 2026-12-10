// Origin: WinQuake/cl_parse.c; QW/client/cl_ents.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c
// parse a message received from the server

import {
  PScript_PrecacheEffect,
  PScript_RunEffect,
  PScript_RunParticle,
  PScript_Trail,
} from "./part_script.ts";
import { MAX_PARTICLETYPES } from "../common/engine_defs.ts";
import { CL_LerpAddSnapshot } from "./cl_lerp.ts";
import {
  ENTALPHA_DEFAULT,
  ENTALPHA_ENCODE,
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
  STAT_ITEMS,
  STAT_MONSTERS,
  STAT_NAILS,
  STAT_PING,
  STAT_ROCKETS,
  STAT_SECRETS,
  STAT_SHELLS,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
} from "../common/engine_defs.ts";
import {
  conDPrintf,
  conPrintf,
  conWarning,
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
  msgWriteByte,
  szClear,
} from "../common/common.ts";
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
} from "../common/msg_state.ts";
import { Sys_FloatTime } from "../../platform/sys.ts";
import { COM_EnsureFile, COM_FindFile } from "../pak/pak.ts";
import { URLCfg_MapPathIsSafe } from "../../platform/sys.ts";
import { cbufAddServerText, cbufAddText } from "../console/cmd.ts";
import { cmdExecuteString } from "../console/cmd.ts";
import { srcCommand } from "../console/cmd.ts";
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
  DEFAULT_SOUND_PACKET_ATTENUATION,
  DEFAULT_SOUND_PACKET_VOLUME,
  DEFAULT_VIEWHEIGHT,
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_ENTSCALE,
  ICAP_OPT_LERPFINISH,
  ICAP_REQUIRED_KNOWN,
  ICARO_BASELINE_BITS,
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
  svc_deltapacketentities_rev0,
  svc_disconnect,
  svc_finale,
  svc_fog,
  svc_foundsecret,
  svc_icaro_ext,
  svc_intermission,
  svc_killedmonster,
  svc_lightstyle,
  svc_localsound,
  svc_moveack,
  svc_nop,
  svc_packetentities,
  svc_packetentities_rev0,
  svc_particle,
  svc_playerinfo,
  svc_playerinfo_rev0,
  svc_print,
  svc_sellscreen,
  svc_serverinfo,
  svc_serversequence,
  svc_serversequence_rev0,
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
} from "../common/protocol_defs.ts";
import {
  cl,
  CL_EnsureEntities,
  cl_entities,
  cl_lightstyle,
  cl_static_entities,
  cls,
  scoreboard_t,
  SIGNONS,
} from "./client.ts";
import { vectorCopy } from "../common/mathlib.ts";
import {
  V_ParseDamage,
  V_StopPitchDrift,
  V_UpdatePunchAngles,
} from "./view.ts";
import { Mod_ForName } from "../model/model.ts";
import {
  CL_AcknowledgeCommand,
  CL_AcknowledgeMove,
  CL_AcknowledgeTransportSequence,
  CL_FindAcknowledgedSequence,
  CL_GetEntityFrame,
  CL_GetFrame,
  CL_GetIncomingSequence,
  CL_GetServerSequence,
  cl_moveacks,
  CL_SetChokeCount,
  CL_SetMoveAcks,
  CL_SetMoveMsec,
  CL_SetMoveViewTime,
  CL_SetPlayerInfo,
  CL_SetServerSequence,
  CL_SetServerState,
  CL_SetValidSequence,
} from "./cl_pred.ts";

// QuakeWorld model precache indices (set during CL_ParseServerInfo)
import { vid } from "../../platform/vid_state.ts";
import { cl_frame, cl_particles, cl_world } from "./cl_frame.ts";
import { cl_state } from "./cl_state.ts";
import {
  cl_fte,
  fteParseEntitiesUpdate,
  fteParseSpawnBaseline,
  fteReadAngle16,
  fteReadBaseline,
  fteReadUInt64,
  fteReset,
  fteSetStat,
  fteSkipSoundExtras,
  fteSyncItems,
} from "./cl_fte.ts";
import {
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETMOVE,
  R_AddEfrags,
  R_RemoveEfrags,
} from "../draw/render.ts";
import { R_ClearLeafEfrags } from "../draw/gl_refrag.ts";
import { Host_EndGame, Host_Error } from "../host/host.ts";
import { localServer } from "../host/local_server.ts";
import { Q_FloatToInt } from "../progs/pr_sprintf.ts";
import { NET_IsLocalClientSocket, NET_SendMessage } from "../net/net_main.ts";
import {
  NET_DiagChoked,
  NET_DiagClearWindow,
  NET_DiagSetInvalid,
  NET_DiagSetLatency,
} from "../net/net_diag.ts";
import { CL_DemoFetchFile, CL_GetMessage } from "./cl_demo.ts";
import { cl_shownet } from "./cl_shared.ts";
import { CLR_PrepareRejoin } from "./cl_reconnect.ts";
import { game_client_state } from "../game/game_client.ts";
import {
  Fog_FillFrame,
  Fog_NewMap,
  Fog_ParseServerMessage,
} from "../draw/gl_fog.ts";
import {
  sLocalSound,
  sPrecacheSound,
  sStartSound,
  sStaticSound,
  sStopSound,
} from "../sound/snd_dma.ts";
import {
  CDAudio_Pause,
  CDAudio_Play,
  CDAudio_Resume,
} from "../../platform/ports/audio_port.ts";
import {
  Con_ClearLastCenterString,
  Con_LogCenterPrint,
  SCR_CenterPrint,
} from "../draw/gl_screen.ts";
import { host_state, host_timing } from "../host/host_state.ts";
import { comArgsState } from "../common/com_args_state.ts";
import { msgState } from "../common/msg_state.ts";
import { Perf_Mark, Perf_Measure } from "../../platform/perf_marks.ts";

export const svc_strings = [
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

/** This error checks and tracks the total number of entities */
export function CL_EntityNum(num: number): Entity {
  //johnfitz -- check minimum number too (Ironwail cl_parse.c)
  if (num < 0) {
    Host_Error("CL_EntityNum: " + num + " is an invalid number");
  }

  if (num >= cl.num_entities) {
    if (num >= MAX_EDICTS) {
      Host_Error("CL_EntityNum: " + num + " is an invalid number");
    }
    CL_EnsureEntities(num + 1); // cl_entities grows on demand (client.ts)
    while (cl.num_entities <= num) {
      cl_entities[cl.num_entities].colormap = null; // vid.colormap
      cl_entities[cl.num_entities].lerpflags |= LERP_RESETMOVE | LERP_RESETANIM; //johnfitz
      cl.num_entities++;
    }
  }

  return cl_entities[num];
}

export function CL_ParseStartSoundPacket(): void {
  const pos = _soundPos;

  const field_mask = msgReadByte();
  // Quakespasm-Spiked reads these under any protocol; here only a stream with
  // FTE extensions sets the bits
  const more = cl_fte.pext2 !== 0 && (field_mask & SND_FTE_MOREFLAGS) !== 0 ?
    fteReadUInt64() :
    0;

  let volume;
  if (field_mask & SND_VOLUME) {
    volume = msgReadByte();
  } else {
    volume = DEFAULT_SOUND_PACKET_VOLUME;
  }

  let attenuation;
  if (field_mask & SND_ATTENUATION) {
    attenuation = msgReadByte() / 64.0;
  } else {
    attenuation = DEFAULT_SOUND_PACKET_ATTENUATION;
  }
  if ((cl_fte.pext2 & PEXT2_REPLACEMENTDELTAS) !== 0) {
    fteSkipSoundExtras(field_mask, more);
  }

  // Ironwail cl_parse.c: large entity / large sound flags
  let ent, ch;
  if (field_mask & SND_LARGEENTITY) {
    ent = msgReadShort() & 0xFFFF;
    ch = msgReadByte();
  } else {
    const channel = msgReadShort() & 0xFFFF;
    ent = channel >> 3;
    ch = channel & 7;
  }

  let sound_num;
  if (field_mask & SND_LARGESOUND) {
    sound_num = msgReadShort() & 0xFFFF;
  } else {
    sound_num = msgReadByte();
  }

  if (ent >= MAX_EDICTS) {
    Host_Error("CL_ParseStartSoundPacket: ent = %i", ent);
  }

  for (let i = 0; i < 3; i++) {
    pos[i] = msgReadCoord();
  }

  const sfx = cl.sound_precache[sound_num];
  if (sfx === undefined || sfx === null) {
    conPrintf(
      "CL_ParseStartSoundPacket: sound_num %d not precached\n",
      sound_num,
    );
    return;
  }

  // Debug: log parsed sound packet
  if (cl_shownet.value >= 2) {
    conPrintf(
      "svc_sound: %s (num=%d ent=%d ch=%d)\n",
      sfx.name,
      sound_num,
      ent,
      ch,
    );
  }

  sStartSound(ent, ch, sfx, pos, volume / 255.0, attenuation);
}

// CL_ParseLocalSound - for 2021 rerelease
//
// Ported from Ironwail's cl_parse.c.
export function CL_ParseLocalSound(): void {
  const field_mask = msgReadByte();
  const sound_num = (field_mask & SND_LARGESOUND) ?
    (msgReadShort() & 0xFFFF) :
    msgReadByte();

  const sfx = cl.sound_precache[sound_num];
  if (sfx == null) {
    // C dereferences the missing entry
    conPrintf("CL_ParseLocalSound: sound_num %d not precached\n", sound_num);
    return;
  }

  sLocalSound(sfx.name);
}

// CL_KeepaliveMessage
//
// When the client is taking a long time to load stuff, send keepalive messages
// so the server doesn't disconnect.
let _keepalive_lastmsg = 0;
// net_message is saved here while the queued messages are read (C's olddata)
let _keepalive_olddata: Uint8Array | null = null;

export function CL_KeepaliveMessage(): void {
  if (localServer().active) {
    return; // no need if server is local
  }
  if (cls.demoplayback) {
    return;
  }

  // read messages from server, should just be nops
  const oldsize = msgState.net_message.cursize;
  if (
    _keepalive_olddata === null ||
    _keepalive_olddata.length < msgState.net_message.data.length
  ) {
    _keepalive_olddata = new Uint8Array(msgState.net_message.data.length);
  }
  _keepalive_olddata.set(msgState.net_message.data.subarray(0, oldsize));

  let ret;
  do {
    ret = CL_GetMessage();
    switch (ret) {
      case 0:
        break; // nothing waiting
      case 1:
        Host_Error("CL_KeepaliveMessage: received a message");
        break;
      case 2:
        // C reads the byte with MSG_ReadByte, which would move the
        // read cursor of the message being parsed; peek at it instead.
        // CL_GetMessage has already dropped the nops, so this is a
        // real datagram. C errors here. Here WebTransport doesn't
        // order datagrams with the reliable stream, so an entity
        // update sent before a level change can still arrive after
        // svc_serverinfo: drop it instead (deviation for our transport).
        if (msgState.net_message.data[0] !== svc_nop) {
          conDPrintf("CL_KeepaliveMessage: dropped a stale datagram\n");
        }
        break;
      default:
        Host_Error("CL_KeepaliveMessage: CL_GetMessage failed");
    }
  } while (ret > 0);

  msgState.net_message.data.set(_keepalive_olddata.subarray(0, oldsize));
  msgState.net_message.cursize = oldsize;

  // check time
  const time = Sys_FloatTime();
  if (time - _keepalive_lastmsg < 5) {
    return;
  }
  _keepalive_lastmsg = time;

  // write out a nop
  // Precaching runs synchronously, so the transport only puts this on the
  // wire once control returns to the event loop.
  conPrintf("--> client to server keepalive\n");

  msgWriteByte(cls.message, clc_nop);
  NET_SendMessage(cls.netcon, cls.message);
  szClear(cls.message);
}

/**
 * Reads the rest of PROTOCOL_ICARO's versioned hello after the marker
 * (protocol.ts) into cl_icaro, and returns its revision. A revision, game
 * profile or required capability bit this client can't read is a Host_Error
 * that names it. Unknown optional bits are kept but don't matter: they only
 * gate svc_icaro_ext ids, which the client skips.
 */
function CL_ParseIcaroHello() {
  const revision = msgReadShort();
  if (revision < 1 || CL_FindReader(PROTOCOL_ICARO, revision) === null) {
    Host_Error(
      "Server uses Icaro revision " + revision + ", not " + ICARO_REVISION +
        ". Update the client.",
    );
  }

  const game = msgReadString();
  if (game !== game_client_state.protocolId) {
    Host_Error("This client can't play " + game);
  }
  cl_icaro.game = game;

  let missing = "";
  const nreq = msgReadByte();
  for (let w = 0; w < nreq; w++) {
    const word = msgReadLong() >>> 0;
    cl_icaro.required.push(word);
    const known = w < ICAP_REQUIRED_KNOWN.length ? ICAP_REQUIRED_KNOWN[w] : 0;
    const unknown = (word & ~known) >>> 0;
    if (unknown !== 0) {
      missing += (missing.length > 0 ? ", " : "") + w + ":0x" +
        unknown.toString(16).padStart(8, "0");
    }
  }
  const nopt = msgReadByte();
  for (let w = 0; w < nopt; w++) {
    cl_icaro.optional.push(msgReadLong() >>> 0);
  }
  if (missing.length > 0) {
    Host_Error(
      "Server uses Icaro features this client lacks (required " + missing +
        "). Update the client.",
    );
  }
  return revision;
}

export function CL_ParseServerInfo(): void {
  conDPrintf("Serverinfo packet received.\n");

  // wipe the client_state_t struct
  cl_state.CL_ClearState();
  cl_nehahra.warn = true;

  // parse protocol version number
  // Deviation (QuakeSpasm/Ironwail): id's C prints and returns at each of
  // the failure checks below, leaving the client half-connected with no
  // world. Host_Error drops back to the console instead.
  // Fitz/Ironwail accept several protocols; Icaro accepts NetQuake 15 (the
  // shareware attract demos) and its own PROTOCOL_ICARO (protocol.ts)
  let i = msgReadLong();
  // from Quakespasm-Spiked: an FTE server, and a demo of one, names its
  // protocol extensions first (cl_fte.ts). Masks with bits it doesn't read
  // either are refused, since each changes the stream.
  fteReset();
  while (i === PROTOCOL_FTE_PEXT1 || i === PROTOCOL_FTE_PEXT2) {
    const first = i === PROTOCOL_FTE_PEXT1;
    const mask = msgReadLong();
    if ((mask & ~(first ? PEXT1_ACCEPTED : PEXT2_ACCEPTED)) !== 0) {
      Host_Error(
        "Server returned FTE" + (first ? 1 : 2) +
          " protocol extensions that are not supported (0x" +
          (mask >>> 0).toString(16) + ")",
      );
    }
    if (first) cl_fte.pext1 = mask;
    else cl_fte.pext2 = mask;
    i = msgReadLong();
  }
  const pext2 = cl_fte.pext2;
  const reader = CL_FindReader(i, ICARO_REVISION);
  if (reader === null || (pext2 !== 0 && reader.fteHandlers === undefined)) {
    Host_Error(
      "Server returned version " + i + ", not " + CL_SUPPORTED_PROTOCOLS,
    );
  }

  let protocolflags = 0;
  let revision = ICARO_REVISION;
  let legacyMaxclients = null;
  cl_icaro.game = game_client_state.protocolId;
  cl_icaro.required.length = 0;
  cl_icaro.optional.length = 0;
  CL_ResetEntScale();
  cl_entscale_fresh = false;
  cl_static_scalable = null;
  CL_ResetLerpFinish();
  cl_lerpfinish_fresh = false;
  CL_ResetEntEffects();
  cl_effects_fresh = false;
  cl_static_emitter = null;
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
    // Not in C: the versioned hello (protocol.ts). A byte of 1 or more where
    // the 0 marker goes is maxclients from a revision 0 stream: an Icaro demo
    // recorded before the hello.
    const marker = msgReadByte();
    if (marker === ICARO_HELLO_MARKER) {
      revision = CL_ParseIcaroHello();
    } else {
      revision = 0;
      legacyMaxclients = marker;
    }
  }
  CL_SetProtocol(i, protocolflags, revision, pext2);
  cl_fte.requestResend = (pext2 & PEXT2_REPLACEMENTDELTAS) !== 0;
  // the server's game directory, which QSS only warns about
  if ((pext2 & PEXT2_PREDINFO) !== 0) msgReadString();

  // parse maxclients
  cl.maxclients = legacyMaxclients !== null ? legacyMaxclients : msgReadByte();
  if (cl.maxclients < 1 || cl.maxclients > MAX_SCOREBOARD) {
    Host_Error("Bad maxclients (" + cl.maxclients + ") from server");
  }

  cl.scores = [];
  for (let j = 0; j < cl.maxclients; j++) {
    cl.scores.push(new scoreboard_t());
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
  cl.model_precache.fill(null);
  const model_precache: string[] = [];
  model_precache[0] = "";
  cl_state.cl_playerindex = -1;
  let nummodels;
  for (nummodels = 1;; nummodels++) {
    const s = msgReadString();
    if (s.length === 0) {
      break;
    }
    if (nummodels === MAX_MODELS) {
      Host_Error("Server sent too many model precaches"); // QS: was Con_Printf + return
    }

    model_precache[nummodels] = s;

    if (s === game_client_state.assets.playerModel) {
      cl_state.cl_playerindex = nummodels;
    }
  }

  // precache sounds
  cl.sound_precache.fill(null);
  const sound_precache: string[] = [];
  sound_precache[0] = "";
  let numsounds;
  for (numsounds = 1;; numsounds++) {
    const s = msgReadString();
    if (s.length === 0) {
      break;
    }
    if (numsounds === MAX_SOUNDS) {
      Host_Error("Server sent too many sound precaches"); // QS: was Con_Printf + return
    }

    sound_precache[numsounds] = s;
  }

  // now we try to load everything else until a cache allocation fails

  // Lazy-load (web-only): if the world BSP isn't cached yet, leave the
  // server, fetch it on demand and rejoin
  if (nummodels > 1 && COM_FindFile(model_precache[1]) === null) {
    // The server names the file: fetch only a plain maps/*.bsp path
    if (!URLCfg_MapPathIsSafe(model_precache[1])) Host_Error("Bad map name");
    conPrintf("Fetching %s...\n", model_precache[1]);

    // A demo waits at this message for the map, then reads it again. The
    // rest of the message (svc_signonnum, sounds) is discarded: parsed now,
    // it would run against a client with no world.
    if (cls.demoplayback === true) {
      CL_DemoFetchFile(model_precache[1]);
      msgState.net_message.cursize = 0;
      return;
    }

    const addr = cls.netcon != null ? cls.netcon.address : null;

    // Disconnect for the download. Staying connected let the rest of this
    // message (svc_signonnum) sign on a player with no map, holding a server
    // slot until the reconnect. CL_Disconnect sends clc_disconnect; it comes
    // first because disconnecting cancels a rejoin prepared before it.
    cl_state.CL_Disconnect();

    // Retried (cl_reconnect.ts): one failed connect must not leave us out
    const rejoin = addr !== null ? CLR_PrepareRejoin(addr) : null;
    COM_EnsureFile(model_precache[1]).then((success) => {
      if (success !== true) {
        conPrintf("Couldn't fetch %s\n", model_precache[1]);
      } else if (rejoin !== null) {
        rejoin();
      } else if (addr !== null) {
        cbufAddText('connect "' + addr + '"\n');
      }
    });

    // Discards the rest of the message, as C's longjmp does
    Host_EndGame("fetching " + model_precache[1] + "\n");
  }

  Perf_Mark("map-models-start");
  for (i = 1; i < nummodels; i++) {
    cl.model_precache[i] = Mod_ForName(model_precache[i], false);
    if (cl.model_precache[i] === null) {
      Host_Error("Model " + model_precache[i] + " not found"); // QS: was Con_Printf + return
    }

    // the world is model 1: its BSP load apart from the other models'
    if (i === 1) Perf_Measure("map-bsp", "map-models-start");
    CL_KeepaliveMessage();
  }
  Perf_Measure("map-models", "map-models-start");

  Perf_Mark("map-sounds-start");
  conDPrintf("Sound precache list:\n");
  for (i = 1; i < numsounds; i++) {
    cl.sound_precache[i] = sPrecacheSound(sound_precache[i]);
    conDPrintf("  %d: %s\n", i, sound_precache[i]);
    CL_KeepaliveMessage();
  }
  Perf_Measure("map-sounds", "map-sounds-start");

  // local state
  cl_entities[0].model = cl.worldmodel = cl.model_precache[1];

  // johnfitz -- global fog in worldspawn (Ironwail gl_rmisc.c R_NewMap).
  // Client state since the Renderer port: filled before the warm-up so its
  // frame carries the map's fog (#346).
  Fog_NewMap(cl.worldmodel);
  if (cl_state.cl_renderer !== null) {
    Perf_Mark("map-newmap-start");
    cl_state.cl_renderer.session.newMap(cl_world);
    Perf_Measure("map-newmap", "map-newmap-start");
    // web-only: compile the level's shaders behind the plaque
    Fog_FillFrame();
    cl_state.cl_renderer.session.warmup(cl_frame);
  } else {
    // R_NewMap's efrag clear, which a client with no renderer still needs
    R_ClearLeafEfrags(cl.worldmodel);
  }

  // Hunk_Check();

  host_state.noclip_anglehack = false;

  Con_ClearLastCenterString(); //johnfitz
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
 */
function CL_ParseDelta(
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

// FlushEntityPacket
//
// Read and discard all entity data in the packet (on parse error).
// Ported from: QW/client/cl_ents.c
const _flushOlde = new EntityState();
const _flushNewe = new EntityState();

function FlushEntityPacket() {
  conDPrintf("FlushEntityPacket\n");

  CL_SetValidSequence(0); // can't render a frame

  const seq = CL_GetServerSequence();
  CL_GetEntityFrame(seq).invalid = true;
  NET_DiagSetInvalid(cls.netcon); // QW's netgraph shows it blue

  // read it all, but ignore it
  while (true) {
    const word = msgReadShort() & 0xFFFF;
    if (msgState.msgBadRead) {
      Host_EndGame("msg_badread in packetentities");
      return;
    }

    if (word === 0) {
      break; // done
    }

    if (word & PE_REMOVE) {
      continue; // a removal carries no bits
    }

    CL_ParseDelta(_flushOlde, _flushNewe, word);
  }
}

/**
 * An svc_packetentities has just been parsed, deal with the
 * rest of the data stream.
 * Ported from: QW/client/cl_ents.c
 */
function CL_ParsePacketEntities(delta: boolean) {
  // Only PROTOCOL_ICARO's handler table has packet entities
  // First entity update completes the signon process
  // (same as CL_ParseUpdate does for NQ-style updates)
  if (cls.signon === SIGNONS - 1) {
    cls.signon = SIGNONS;
    cl_state.CL_SignonReply();
  }

  // ICARO_EXT_ENTSCALE comes before the packet entities it goes with; a
  // datagram without it means every entity has the default scale
  if (cl_entscale_fresh === false) {
    CL_ResetEntScale();
  }
  cl_entscale_fresh = false;
  // and ICARO_EXT_LERPFINISH likewise: without it, every interval is 0.1 s
  if (cl_lerpfinish_fresh === false) {
    CL_ResetLerpFinish();
  }
  cl_lerpfinish_fresh = false;
  // and ICARO_EXT_ENTEFFECTS: without it, no entity has an effect
  if (cl_effects_fresh === false) {
    CL_ResetEntEffects();
  }
  cl_effects_fresh = false;

  const seq = CL_GetServerSequence();
  const eframe = CL_GetEntityFrame(seq);
  const newp = eframe.packet_entities;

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
    // entities (or this one's, at age 0). FlushEntityPacket clears
    // validsequence, so the next clc_move asks for a full update.
    const oldframe = CL_GetEntityFrame(oldpacket);
    if (
      frameDiff === 0 || frameDiff >= PE_UPDATE_BACKUP - 1 ||
      oldframe.invalid || oldframe.server_sequence === -1 ||
      (oldframe.server_sequence & 255) !== oldpacket
    ) {
      // we can't use this: too old, or not what the server deltas from
      FlushEntityPacket();
      return;
    }

    CL_SetValidSequence(seq);
    oldp = oldframe.packet_entities;
  } else {
    // this is a full update that we can start delta compressing from now
    oldp = _emptyPacket;
    CL_SetValidSequence(seq);
    cls.demowaiting = false;
    full = true;
  }
  eframe.invalid = false;
  eframe.server_sequence = seq;

  let oldindex = 0;
  let newindex = 0;
  newp.num_entities = 0;

  while (true) {
    const word = msgReadShort() & 0xFFFF;
    if (msgState.msgBadRead) {
      Host_EndGame("msg_badread in packetentities");
      return;
    }

    if (word === 0) {
      // copy all the rest of the entities from the old packet
      while (oldindex < oldp.num_entities) {
        if (newindex >= MAX_PACKET_ENTITIES) {
          Host_EndGame(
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
    let oldnum = oldindex >= oldp.num_entities ?
      PE_NUM_END :
      oldp.entities[oldindex].number;

    // copy unchanged old entities that sort before this new entry
    while (newnum > oldnum) {
      if (full) {
        conPrintf("WARNING: oldcopy on full update");
        FlushEntityPacket();
        return;
      }

      // copy one of the old entities over to the new packet unchanged
      if (newindex >= MAX_PACKET_ENTITIES) {
        Host_EndGame("CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES");
        return;
      }

      newp.state(newindex).copyFrom(oldp.entities[oldindex]);
      newindex++;
      oldindex++;
      oldnum = oldindex >= oldp.num_entities ?
        PE_NUM_END :
        oldp.entities[oldindex].number;
    }

    if (newnum < oldnum) {
      // new from baseline
      if (word & PE_REMOVE) {
        if (full) {
          CL_SetValidSequence(0);
          conPrintf("WARNING: U_REMOVE on full update\n");
          FlushEntityPacket();
          return;
        }

        continue;
      }

      if (newindex >= MAX_PACKET_ENTITIES) {
        Host_EndGame("CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES");
        return;
      }

      CL_ParseDelta(CL_EntityBaseline(newnum), newp.state(newindex), word);
      newindex++;
      continue;
    }

    if (newnum === oldnum) {
      // delta from previous
      if (full) {
        CL_SetValidSequence(0);
        conPrintf("WARNING: delta on full update");
      }

      if (word & PE_REMOVE) {
        oldindex++;
        continue;
      }

      if (newindex >= MAX_PACKET_ENTITIES) {
        Host_EndGame("CL_ParsePacketEntities: newindex == MAX_PACKET_ENTITIES");
        return;
      }

      CL_ParseDelta(oldp.entities[oldindex], newp.state(newindex), word);
      newindex++;
      oldindex++;
    }
  }

  newp.num_entities = newindex;
  // sorted by number, as the delta above needs: CL_LinkPacketEntities looks
  // them up in the snapshots each side of the render time
  CL_LerpAddSnapshot(seq, cl.mtime[0]);
}

// QW's 9999 sentinel: past every entity number (PE_ENT_MASK is 32767)
const PE_NUM_END = PE_ENT_MASK + 1;

/**
 * The baseline to delta a new entity from. QW indexes cl_baselines directly;
 * cl_entities grows on demand here (client.ts CL_EnsureEntities), so make sure
 * the slot exists. Numbers past MAX_EDICTS are a bad message.
 */
function CL_EntityBaseline(num: number) {
  if (num >= MAX_EDICTS) {
    Host_Error("CL_ParsePacketEntities: entity " + num + " >= MAX_EDICTS");
  }
  CL_EnsureEntities(num + 1);
  return cl_entities[num].baseline;
}

// Empty packet for full updates (no old data)
const _emptyPacket = { num_entities: 0, entities: [] };

// CL_ParseUpdate
//
// Parse an entity update message from the server
// If an entities model or origin changes from frame to frame, it must be
// relinked. Other attributes can change without relinking.
const bitcounts = new Int32Array(16);

// Reusable vectors for per-frame parsing (avoid per-call allocations)
const _soundPos = new Float32Array(3);
const _staticSoundOrg = new Float32Array(3);

// Cached buffers for CL_ParsePlayerInfo (Golden Rule #4)
const _playerinfo_origin = new Float32Array(3);
const _playerinfo_velocity = new Float32Array(3);
const _playerinfo_cmd_angles = new Float32Array(3);
const _playerinfo_cmd = {
  msec: 0,
  angles: _playerinfo_cmd_angles,
  forwardmove: 0,
  sidemove: 0,
  upmove: 0,
  buttons: 0,
  impulse: 0,
};

/** Reset by svc_serverinfo (C: warn_about_nehahra_protocol) */
const cl_nehahra = { warn: true };

export function CL_ParseUpdate(bits: number): void {
  if (cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    cl_state.CL_SignonReply();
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

  const ent = CL_EntityNum(num);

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
      Host_Error("CL_ParseModel: bad modnum");
    }
  } else {
    modnum = ent.baseline.modelindex;
  }

  const model = cl.model_precache[modnum];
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
      CL_TranslatePlayerSkin(num - 1);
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
    ent.colormap = null; // vid.colormap
  } else {
    // Deviation: id's C (and Ironwail) Sys_Error here, which in the browser
    // replaces the page. Bad server data drops to the console instead,
    // including the -1 of a read past the end, which C lets through.
    if (i < 0 || i > cl.maxclients) {
      Host_Error(
        "CL_ParseUpdate: colormap " + i + " >= cl.maxclients (entity " + num +
          ")",
      );
    }

    // svc_serverinfo allocates cl.scores; C reads it unchecked
    ent.colormap = cl.scores[i - 1].translations;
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
      CL_TranslatePlayerSkin(num - 1);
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
    if (cl_nehahra.warn) {
      conWarning("nonstandard update bit, assuming Nehahra protocol\n");
      cl_nehahra.warn = false;
    }
    const a = msgReadFloat();
    const b = msgReadFloat(); // alpha
    if (a === 2) msgReadFloat(); // fullbright, which QuakeSpasm drops too
    ent.alpha = ENTALPHA_ENCODE(b);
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
 * after U_MODEL2, as in Ironwail. Not ported: ST_FRAMETIME (mod_types.ts has
 * no such synctype).
 */
function CL_ParseUpdateFitz(bits: number) {
  if (cls.signon === SIGNONS - 1) {
    // first update is the final signon stage
    cls.signon = SIGNONS;
    cl_state.CL_SignonReply();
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

  const ent = CL_EntityNum(num);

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
    ent.colormap = null; // vid.colormap
  } else {
    // Deviation: Sys_Error in C (see CL_ParseUpdate)
    if (i < 0 || i > cl.maxclients) {
      Host_Error(
        "CL_ParseUpdate: colormap " + i + " >= cl.maxclients (entity " + num +
          ")",
      );
    }

    // svc_serverinfo allocates cl.scores; C reads it unchecked
    ent.colormap = cl.scores[i - 1].translations;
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
      CL_TranslatePlayerSkin(num - 1);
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
    Host_Error("CL_ParseModel: bad modnum");
  }

  //johnfitz -- moved here from above
  const model = cl.model_precache[modnum];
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
      CL_TranslatePlayerSkin(num - 1);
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
/** PROTOCOL_ICARO's wide layouts (protocol.ts). Not in C. */
const VERSION_ICARO = 3;
/** FTE's baselines, which are entity deltas (Quakespasm-Spiked's version 6) */
const VERSION_FTE = 6;

/**
 * Ironwail added the version argument. Version 2 (FitzQuake) starts with a
 * byte of B_* bits; PROTOCOL_ICARO always has a short model index and frame
 * and an alpha byte (protocol.ts); id's layout has none of them. B_SCALE
 * (QuakeSpasm) is valid only in 999 streams with PRFL_EDICTSCALE, but like
 * QuakeSpasm and QSS the byte is read whenever the bit is set.
 */
export function CL_ParseBaseline(ent: Entity, version: number): void {
  if (version === VERSION_FTE) {
    const state = fteReadBaseline();
    ent.baseline.copyFrom(state);
    ent.emiteffectnum = state.emitEffect;
    return;
  }
  let bits = 0;
  if (version === VERSION_FITZ) {
    bits = msgReadByte();
  } else if (version === VERSION_ICARO) {
    bits = ICARO_BASELINE_BITS; // revisions 0 to 6 send no byte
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
 */
export function CL_ParseClientdata(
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

  if (bits & SU_VIEWHEIGHT) {
    cl.viewheight = msgReadChar();
  } else {
    cl.viewheight = DEFAULT_VIEWHEIGHT;
  }

  if (bits & SU_IDEALPITCH) {
    cl.idealpitch = msgReadChar();
  } else {
    cl.idealpitch = 0;
  }

  // Deliberate deviation, from QuakeSpasm/Ironwail (cl_parse.c
  // CL_ParseClientdata): preserve initial angles (mostly for savegames)
  if (cls.signon < SIGNONS) {
    V_StopPitchDrift();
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
  V_UpdatePunchAngles();

  // [always sent]  if (bits & SU_ITEMS)
  let i = msgReadLong();

  if (cl.items !== i) {
    // set flash times
    // Sbar_Changed();
    for (let j = 0; j < 32; j++) {
      if ((i & (1 << j)) && !(cl.items & (1 << j))) {
        cl.item_gettime[j] = cl.time;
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
    // Sbar_Changed();
  }

  if (bits & SU_WEAPON) { // a short under PROTOCOL_ICARO (MAX_MODELS 4096)
    i = version === VERSION_ICARO ? (msgReadShort() & 0xFFFF) : msgReadByte();
  } else {
    i = 0;
  }
  if (cl.stats[STAT_WEAPON] !== i) {
    cl.stats[STAT_WEAPON] = i;
    // Sbar_Changed();
  }

  i = msgReadShort();
  if (cl.stats[STAT_HEALTH] !== i) {
    cl.stats[STAT_HEALTH] = i;
    // Sbar_Changed();
  }

  i = msgReadByte();
  if (cl.stats[STAT_AMMO] !== i) {
    cl.stats[STAT_AMMO] = i;
    // Sbar_Changed();
  }

  for (i = 0; i < 4; i++) {
    const j = msgReadByte();
    if (cl.stats[STAT_SHELLS + i] !== j) {
      cl.stats[STAT_SHELLS + i] = j;
      // Sbar_Changed();
    }
  }

  i = msgReadByte();

  if (comArgsState.missionPack === false) {
    if (cl.stats[STAT_ACTIVEWEAPON] !== i) {
      cl.stats[STAT_ACTIVEWEAPON] = i;
      // Sbar_Changed();
    }
  } else {
    if (cl.stats[STAT_ACTIVEWEAPON] !== (1 << i)) {
      cl.stats[STAT_ACTIVEWEAPON] = 1 << i;
      // Sbar_Changed();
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
  if (cl.viewent.model !== cl.model_precache[cl.stats[STAT_WEAPON]]) {
    cl.viewent.lerpflags |= LERP_RESETANIM; //don't lerp animation across model changes
  }
  //johnfitz

  // Update client-side prediction with authoritative server state
  // This provides the base position/velocity for prediction to build on
  if (cl.viewentity >= 1 && cl.viewentity < cl_entities.length) {
    // QuakeWorld-style reconciliation baseline:
    // use the latest transport-level ack from server.
    if (cls.netcon != null) {
      // A stream that numbers moves acknowledges them itself; revisions 1
      // and 2 fall back to the transport's ack
      if (cl_moveacks === true) {
        if (cl_moveack >= 0) {
          CL_AcknowledgeMove(cl_moveack);
        }
      } else if (cls.netcon.hasAck === true) {
        // hasAck, not a sign test: ackSequence is an int32 that wraps
        CL_AcknowledgeTransportSequence(cls.netcon.ackSequence | 0);
      } else {
        const fallbackAckSeq = CL_FindAcknowledgedSequence(
          host_timing.realtime,
        );
        if (fallbackAckSeq >= 0) {
          CL_AcknowledgeCommand(fallbackAckSeq);
        }
      }
    }

    // r_netgraph's column height: the newest acknowledged move's round trip
    const acked = CL_GetFrame(CL_GetIncomingSequence());
    if (acked.receivedtime !== -1) {
      NET_DiagSetLatency(cls.netcon, acked.receivedtime - acked.senttime);
    }

    // Then set the server state on the newly acknowledged frame
    // This provides the base position/velocity for prediction replay
    const ent = cl_entities[cl.viewentity];
    CL_SetServerState(ent.msgOrigins[0], cl.mvelocity[0], cl.onground);
  }
}

/**
 * QuakeWorld-style player info for client-side prediction.
 * Parses svc_playerinfo message containing player state for other players.
 */
function CL_ParsePlayerInfo() {
  const playernum = msgReadByte();
  const flags = msgReadShort();

  // Always read origin and frame
  const origin = _playerinfo_origin;
  origin[0] = msgReadCoord();
  origin[1] = msgReadCoord();
  origin[2] = msgReadCoord();

  const frame = msgReadShort() & 0xFFFF; // QW: a byte (protocol.ts)

  // Read optional msec
  let msec = 0;
  if (flags & PF_MSEC) {
    msec = msgReadByte();
  }

  // Read optional usercmd_t (delta compressed)
  let cmd = null;
  if (flags & PF_COMMAND) {
    const cmdbits = msgReadByte();
    cmd = _playerinfo_cmd;
    cmd.msec = 0;
    _playerinfo_cmd_angles.fill(0);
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
  const velocity = _playerinfo_velocity;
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
  let modelindex = cl_state.cl_playerindex;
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
  CL_SetPlayerInfo(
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

/**
 * R_TranslatePlayerSkin through the port (RenderSession.translatePlayerSkin):
 * the client hands over the slot's colours, which the renderer used to read
 * from cl.scores itself.
 */
export function CL_TranslatePlayerSkin(slot: number): void {
  if (cl_state.cl_renderer !== null) {
    cl_state.cl_renderer.session.translatePlayerSkin(
      slot,
      // svc_serverinfo allocates cl.scores; C reads it unchecked
      cl.scores[slot].colors,
    );
  }
}

// r_part.c R_ParseParticleEffect, client-side since the Renderer port: the
// client reads the message and hands the effect to the renderer. Every read
// runs with no renderer too, so the message stays in step. Module scratch
// replaces the two Float32Arrays render.ts allocated per call (Golden Rule #4).
const _ppeOrg = new Float32Array(3);
const _ppeDir = new Float32Array(3);

function CL_ParseParticleEffect() {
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
      PScript_RunEffect(world, "te_explosion", _ppeOrg, _ppeDir, 1, cl.time)
    ) return;
  } else if (
    PScript_RunParticle(world, _ppeOrg, _ppeDir, color, msgcount, cl.time)
  ) return;
  const count = msgcount === 255 ? 1024 : msgcount;
  cl_particles.runParticleEffect(_ppeOrg, _ppeDir, color, count);
}

export function CL_NewTranslation(slot: number): void {
  // Deviation: Sys_Error in id's C and Ironwail; Host_Error keeps the page
  if (slot > cl.maxclients) {
    Host_Error("CL_NewTranslation: slot > cl.maxclients");
  }

  CL_TranslatePlayerSkin(slot);
}

export function CL_ParseStatic(version: number): void { // Ironwail added the argument
  // No cap: QuakeSpasm-Spiked and FTEQW grow the list (cl_parse.c
  // CL_ParseStatic), where id's and Ironwail's stop at MAX_STATIC_ENTITIES
  const i = cl.num_statics;
  if (i === cl_static_entities.length) cl_static_entities.push(new Entity());
  const ent = cl_static_entities[i];
  cl.num_statics++;
  ent.emiteffectnum = 0; // an FTE baseline sets it
  CL_ParseBaseline(ent, version);

  // copy it to the current state
  ent.model = cl.model_precache[ent.baseline.modelindex];
  ent.lerpflags |= LERP_RESETANIM; //johnfitz -- lerping
  ent.frame = ent.baseline.frame;
  ent.colormap = null; // vid.colormap
  ent.skinnum = ent.baseline.skin;
  ent.effects = ent.baseline.effects;
  ent.alpha = ent.baseline.alpha; //johnfitz -- alpha (Ironwail cl_parse.c)
  ent.scale = ent.baseline.scale; // QuakeSpasm cl_parse.c
  cl_static_scalable = ent; // ICARO_EXT_STATICSCALE may follow
  cl_static_emitter = ent; // and ICARO_EXT_STATICEFFECTS

  vectorCopy(ent.baseline.origin, ent.origin);
  vectorCopy(ent.baseline.angles, ent.angles);
  R_AddEfrags(ent);
}

export function CL_ParseStaticSound(version: number): void { // Ironwail added the argument
  const org = _staticSoundOrg;
  for (let i = 0; i < 3; i++) {
    org[i] = msgReadCoord();
  }
  // a short under svc_spawnstaticsound2 and PROTOCOL_ICARO (MAX_SOUNDS 2048)
  const sound_num = version === VERSION_NETQUAKE ?
    msgReadByte() :
    (msgReadShort() & 0xFFFF);
  const vol = msgReadByte();
  const atten = msgReadByte();

  // As FTEQW: the short can name a slot past MAX_SOUNDS, which Ironwail reads
  // out of bounds and Icaro read as undefined, so S_LoadSound threw
  if (sound_num >= MAX_SOUNDS) {
    conDPrintf("CL_ParseStaticSound: sound_num %d out of range\n", sound_num);
    return;
  }

  sStaticSound(cl.sound_precache[sound_num], org, vol, atten);
}

// CL_ParseStuffText
//
// QuakeSpasm/Ironwail: svc_stufftext text is held until a whole line has
// arrived, then each complete line goes to the command buffer. In id's C the
// text went straight to Cbuf_AddText, and Cbuf_Execute ran whatever was there,
// so a command split across two messages ran half-way. Ironwail's "//" and
// ProQuake handling is not ported: lines go to Cbuf_AddText as in id.
// The exceptions are Ironwail's "//st", "//sts" and "//v_water"
// (CL_TakeServerLines), which only set client state and never reach the command
// buffer, from any server. Other "//" lines still do, where they are comments.
//
// Deviation (web-only): only the player's own local server is trusted. Lines
// from a remote host or a demo go to Cbuf_AddServerText, which runs only the
// commands cmd.ts allows and keeps the cvars they change out of the saved
// config.
let cl_stuffcmdbuf = "";
let cl_stuffcmdbuf_local = false; // whose text cl_stuffcmdbuf holds

/**
 * Web-only: whether stuffed text comes from this browser's own server, a
 * single-player game or a room it hosts, both reached over the loopback
 */
export function CL_StuffTextIsLocal(): boolean {
  return cls.demoplayback === false && localServer().active === true &&
    NET_IsLocalClientSocket(cls.netcon) === true;
}

export function CL_ParseStuffText(msg: string): void {
  // a fragment never completes a line from another source
  const local = CL_StuffTextIsLocal();
  if (local !== cl_stuffcmdbuf_local) {
    cl_stuffcmdbuf = "";
    cl_stuffcmdbuf_local = local;
  }

  // q_strlcat into the 1024-byte cl.stuffcmdbuf truncates the same way
  cl_stuffcmdbuf = (cl_stuffcmdbuf + msg).substring(0, 1023);
  const end = cl_stuffcmdbuf.lastIndexOf("\n");
  if (end === -1) {
    return;
  }

  let text = cl_stuffcmdbuf.substring(0, end + 1);
  cl_stuffcmdbuf = cl_stuffcmdbuf.substring(end + 1);
  if (text.includes("//")) {
    text = CL_TakeServerLines(text);
    if (text.length === 0) {
      return;
    }
  }

  if (local === true) {
    cbufAddText(text);
  } else {
    cbufAddServerText(text);
  }
}

// CL_ReadStatToken's token, and where it stopped
let cl_stat_token = "";
let cl_stat_pos = 0;

/**
 * Reads the next token of a "//st" line from cl_stat_pos into cl_stat_token,
 * and returns false at the end of the line. A quoted token may hold newlines,
 * as Ironwail's COM_Parse reads it. Deviation: Ironwail goes on to treat the
 * lines inside it as further stuffed lines; here they are only the string's.
 */
function CL_ReadStatToken(text: string): boolean {
  let pos = cl_stat_pos;
  while (
    pos < text.length && text[pos] !== "\n" && text.charCodeAt(pos) <= 32
  ) {
    pos++;
  }
  if (
    pos >= text.length || text[pos] === "\n" || text.startsWith("//", pos)
  ) {
    cl_stat_pos = pos;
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
    cl_stat_token = text.substring(pos + 1, close);
    cl_stat_pos = after;
    return true;
  }

  const start = pos;
  while (pos < text.length && text.charCodeAt(pos) > 32) {
    pos++;
  }
  cl_stat_token = text.substring(start, pos);
  cl_stat_pos = pos;
  return true;
}

/** C's atof, for what "%i" and "%g" write: exponents, inf and nan included */
function CL_StatValue(token: string): number {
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
function CL_SetStatLine(text: string, isString: boolean): void {
  while (CL_ReadStatToken(text)) {
    const num = cl_stat_token;
    if (!CL_ReadStatToken(text)) return; // a number without a value
    const stnum = parseInt(num, 10) || 0; // atoi
    // Ironwail Host_Errors here too
    if (stnum < 0 || stnum >= MAX_CL_STATS) {
      Host_Error(
        (isString ? "CL_SetStatString_f" : "CL_SetStat_f") + ": stnum(" +
          stnum + ") >= MAX_CL_STATS",
      );
    }
    if (isString) {
      cl.statss[stnum] = cl_stat_token;
    } else {
      const value = CL_StatValue(cl_stat_token);
      cl.statsf[stnum] = value;
      cl.stats[stnum] = Q_FloatToInt(value);
    }
  }
}

/**
 * Ironwail cl_main.c V_Water_f, the argument of "//v_water": forces the
 * underwater sound filter on (nonzero) or off. Without one, nothing changes.
 */
function CL_SetWaterLine(text: string): void {
  if (CL_ReadStatToken(text)) {
    cl.forceunderwater = (parseInt(cl_stat_token, 10) || 0) !== 0; // atoi
  }
}

/**
 * Applies the "//st", "//sts" and "//v_water" lines of whole lines of stuffed
 * text and returns the rest, in order. Ironwail runs them as server commands
 * (Cmd_ExecuteString with src_server), so a ";" doesn't end one.
 */
function CL_TakeServerLines(text: string): string {
  let rest = "";
  let pos = 0;
  while (pos < text.length) {
    let end = text.indexOf("\n", pos);
    if (end === -1) end = text.length;

    if (text.startsWith("//", pos)) {
      cl_stat_pos = pos + 2;
      if (CL_ReadStatToken(text)) {
        const name = cl_stat_token.toLowerCase();
        if (name === "st" || name === "sts") {
          CL_SetStatLine(text, name === "sts");
          // a quoted string may have run past this line's end
          end = text.indexOf("\n", cl_stat_pos);
          pos = end === -1 ? text.length : end + 1;
          continue;
        }
        if (name === "v_water") {
          CL_SetWaterLine(text);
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
export function CL_ClearStuffText(): void {
  cl_stuffcmdbuf = "";
}

// The svc handlers. CL_ParseServerMessage looks each command byte up in the
// reader's table (see CL_SetProtocol) instead of id's switch; the bodies are
// the switch's cases. Each takes the command byte.

function CL_ParseIllegible(_cmd: number) {
  Host_Error("CL_ParseServerMessage: Illegible server message\n");
}

/** A command byte with the high bit set is a fast update (protocol 15) */
function CL_ParseFastUpdate(cmd: number) {
  CL_ParseUpdate(cmd & 127);
}

/** A fast update under PROTOCOL_FITZQUAKE and PROTOCOL_RMQ */
function CL_ParseFastUpdateFitz(cmd: number) {
  CL_ParseUpdateFitz(cmd & 127);
}

function CL_Parse_svc_nop(_cmd: number) {
  // Con_Printf( 'svc_nop\n' );
}

function CL_Parse_svc_time(_cmd: number) {
  cl.mtime[1] = cl.mtime[0];
  cl.mtime[0] = msgReadFloat();
}

function CL_Parse_svc_clientdata(_cmd: number) {
  CL_ParseClientdata(msgReadShort(), VERSION_NETQUAKE);
}

function CL_Parse_svc_clientdata_icaro(_cmd: number) {
  CL_ParseClientdata(msgReadShort(), VERSION_ICARO);
}

function CL_Parse_svc_version(_cmd: number) {
  const i = msgReadLong();
  // Ironwail: accept any supported protocol and switch to it. Not in C: a
  // 1015 stream keeps its revision (there is no hello to change it), and a
  // switch to 1015 from another protocol gets the current one.
  const revision = i === PROTOCOL_ICARO && cl.protocol === PROTOCOL_ICARO ?
    cl_icaro.revision :
    ICARO_REVISION;
  if (
    CL_SetProtocol(i, cl_protocolflags, revision, cl_fte.pext2) === false
  ) {
    Host_Error(
      "CL_ParseServerMessage: Server is protocol " + i + " instead of " +
        CL_SUPPORTED_PROTOCOLS,
    );
  }
}

/**
 * svc_version under PROTOCOL_ICARO revision 1 and up
 * (docs/design/protocol-design.md, "Versioning rules", rule 10): it must name 1015,
 * and changes neither the revision nor the game profile.
 */
function CL_Parse_svc_version_icaro(_cmd: number) {
  const i = msgReadLong();
  if (i !== PROTOCOL_ICARO) {
    Host_Error(
      "CL_ParseServerMessage: Server is protocol " + i + " instead of " +
        PROTOCOL_ICARO,
    );
  }
}

function CL_Parse_svc_disconnect(_cmd: number) {
  Host_EndGame("Server disconnected\n");
}

// Web-only: the accessibility mirror reads what the server prints (pickups,
// deaths, chat), without the rest of the console
let cl_print_hook: ((str: string) => void) | null = null;
export function CL_SetPrintHook(fn: ((str: string) => void) | null): void {
  cl_print_hook = fn;
}

function CL_Parse_svc_print(_cmd: number) {
  const str = msgReadString();
  if (cl_print_hook !== null) cl_print_hook(str);
  conPrintf("%s", str);
}

function CL_Parse_svc_centerprint(_cmd: number) {
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  SCR_CenterPrint(str);
  Con_LogCenterPrint(str);
}

function CL_Parse_svc_stufftext(_cmd: number) {
  CL_ParseStuffText(msgReadString());
}

function CL_Parse_svc_damage(_cmd: number) {
  V_ParseDamage();
}

function CL_Parse_svc_serverinfo(_cmd: number) {
  CL_ParseServerInfo();
  vid.recalc_refdef = true; // leave intermission full screen
}

function CL_Parse_svc_setangle(_cmd: number) {
  for (let i = 0; i < 3; i++) {
    cl.viewangles[i] = msgReadAngle();
  }
  vectorCopy(cl.viewangles, cl.setangles); // for V_CalcIntermissionRefdef
}

function CL_Parse_svc_setview(_cmd: number) {
  const num = msgReadShort();
  // Deviation: QuakeSpasm and Ironwail (cl_parse.c CL_ParseServerMessage,
  // svc_setview) store any short and then read cl_entities[cl.viewentity]
  // unchecked. cl_entities grows on demand here, so refuse a number no edict
  // can have and allocate the rest: the view may precede its first update.
  if (num < 0 || num >= MAX_EDICTS) {
    Host_Error("svc_setview: " + num + " is an invalid entity number");
  }
  CL_EnsureEntities(num + 1);
  cl.viewentity = num;
}

function CL_Parse_svc_lightstyle(_cmd: number) {
  const i = msgReadByte();
  // id and Ironwail stop past 63; QuakeSpasm-Spiked takes every byte.
  // A read past the end is -1, which C indexes with (see svc_updatename).
  if (i < 0) {
    Host_Error("svc_lightstyle: cut message");
  }
  // QuakeSpasm (cl_parse.c) q_strlcpy's into map[MAX_STYLESTRING]: at most
  // 63 characters are kept
  cl_lightstyle[i].map = msgReadString().slice(0, MAX_STYLESTRING - 1);
  cl_lightstyle[i].length = cl_lightstyle[i].map.length;
}

/**
 * Netcode metrics (Icaro, no reference): sounds and temp entities parsed, read
 * by tools/netplay to compare with what the room sent.
 */
export const cl_event_counts = { sounds: 0, tempents: 0 };

function CL_Parse_svc_sound(_cmd: number) {
  cl_event_counts.sounds++;
  CL_ParseStartSoundPacket();
}

function CL_Parse_svc_stopsound(_cmd: number) {
  const i = msgReadShort();
  sStopSound(i >> 3, i & 7);
}

function CL_Parse_svc_updatename(_cmd: number) {
  // Sbar_Changed();
  const i = msgReadByte();
  // Deviation: a read past the end is -1, which QuakeSpasm and Ironwail
  // (cl_parse.c) index with before their msg_badread Host_Error
  if (i < 0 || i >= cl.maxclients) {
    Host_Error("CL_ParseServerMessage: svc_updatename > MAX_SCOREBOARD");
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked. QuakeSpasm
  // q_strlcpy's into name[MAX_SCOREBOARDNAME]: at most 31 characters are kept
  cl.scores[i].name = msgReadString().slice(0, MAX_SCOREBOARDNAME - 1);
}

function CL_Parse_svc_updatefrags(_cmd: number) {
  // Sbar_Changed();
  const i = msgReadByte();
  if (i < 0 || i >= cl.maxclients) {
    Host_Error("CL_ParseServerMessage: svc_updatefrags > MAX_SCOREBOARD");
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked
  cl.scores[i].frags = msgReadShort();
}

function CL_Parse_svc_updatecolors(_cmd: number) {
  // Sbar_Changed();
  const i = msgReadByte();
  if (i < 0 || i >= cl.maxclients) {
    Host_Error("CL_ParseServerMessage: svc_updatecolors > MAX_SCOREBOARD");
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked
  cl.scores[i].colors = msgReadByte();
  CL_NewTranslation(i);
}

function CL_Parse_svc_particle(_cmd: number) {
  CL_ParseParticleEffect();
}

function CL_Parse_svc_spawnbaseline(_cmd: number) {
  const i = msgReadShort();
  // must use CL_EntityNum() to force cl.num_entities up
  CL_ParseBaseline(CL_EntityNum(i), VERSION_NETQUAKE);
}

function CL_Parse_svc_spawnbaseline_icaro(_cmd: number) {
  const i = msgReadShort();
  CL_ParseBaseline(CL_EntityNum(i), VERSION_ICARO);
}

function CL_Parse_svc_spawnstatic(_cmd: number) {
  CL_ParseStatic(VERSION_NETQUAKE);
}

function CL_Parse_svc_spawnstatic_icaro(_cmd: number) {
  CL_ParseStatic(VERSION_ICARO);
}

function CL_Parse_svc_temp_entity(_cmd: number) {
  // cl_tent.c CL_ParseTEnt: the game's temp entities (protocol.tempEntities)
  const te = game_client_state.tempEntities;
  if (te === null) Host_Error("CL_ParseTEnt: no temp entities");
  cl_event_counts.tempents++;
  te.parse();
}

function CL_Parse_svc_setpause(_cmd: number) {
  cl.paused = msgReadByte();
  if (cl.paused !== 0) {
    CDAudio_Pause();
  } else {
    CDAudio_Resume();
  }
}

function CL_Parse_svc_signonnum(_cmd: number) {
  const i = msgReadByte();
  if (i <= cls.signon) {
    Host_Error("Received signon %i when at %i", i, cls.signon);
  }
  cls.signon = i;
  // a level load's stall isn't packet loss
  NET_DiagClearWindow(cls.netcon);
  cl_state.CL_SignonReply();
}

function CL_Parse_svc_killedmonster(_cmd: number) {
  cl.stats[STAT_MONSTERS]++;
  cl.statsf[STAT_MONSTERS] = cl.stats[STAT_MONSTERS];
}

function CL_Parse_svc_foundsecret(_cmd: number) {
  cl.stats[STAT_SECRETS]++;
  cl.statsf[STAT_SECRETS] = cl.stats[STAT_SECRETS];
}

// Deviation: Sys_Error in id's C and Ironwail; Host_Error keeps the page
function CL_CheckStat(i: number): number {
  if (i < 0 || i >= MAX_CL_STATS) {
    Host_Error("svc_updatestat: " + i + " is invalid");
  }
  return i;
}

function CL_Parse_svc_updatestat(_cmd: number) {
  const i = CL_CheckStat(msgReadByte());
  CL_SetStat(i, msgReadLong());
}

function CL_SetStat(i: number, value: number) {
  cl.stats[i] = value;
  cl.statsf[i] = value;
}

// Icaro's server sends its ping under STAT_ITEMS's number, which other
// servers and QuakeSpasm's mid-map demos mean as the items
function CL_Parse_svc_updatestat_icaro(_cmd: number) {
  const i = msgReadByte();
  if (i !== STAT_PING) {
    CL_SetStat(CL_CheckStat(i), msgReadLong());
    return;
  }
  cl.server_ping = msgReadLong();
}

function CL_Parse_svc_spawnstaticsound(_cmd: number) {
  CL_ParseStaticSound(VERSION_NETQUAKE);
}

function CL_Parse_svc_spawnstaticsound_icaro(_cmd: number) {
  CL_ParseStaticSound(VERSION_ICARO);
}

function CL_Parse_svc_skybox(_cmd: number) {
  const name = msgReadString();
  if (cl_state.cl_renderer !== null) {
    cl_state.cl_renderer.session.loadSkyBox(name);
  }
}

function CL_Parse_svc_bf(_cmd: number) {
  cmdExecuteString("bf", srcCommand);
}

function CL_Parse_svc_fog(_cmd: number) {
  Fog_ParseServerMessage();
}

function CL_Parse_svc_spawnbaseline2(_cmd: number) {
  const i = msgReadShort();
  // must use CL_EntityNum() to force cl.num_entities up
  CL_ParseBaseline(CL_EntityNum(i), VERSION_FITZ);
}

function CL_Parse_svc_spawnstatic2(_cmd: number) {
  CL_ParseStatic(VERSION_FITZ);
}

function CL_Parse_svc_spawnstaticsound2(_cmd: number) {
  CL_ParseStaticSound(VERSION_FITZ);
}

function CL_Parse_svc_cdtrack(_cmd: number) {
  cl.cdtrack = msgReadByte();
  cl.looptrack = msgReadByte();
  if ((cls.demoplayback || cls.demorecording) && (cls.forcetrack !== -1)) {
    CDAudio_Play(cls.forcetrack, true);
  } else {
    CDAudio_Play(cl.cdtrack, true);
  }
}

function CL_Parse_svc_intermission(_cmd: number) {
  cl.intermission = 1;
  cl.completed_time = cl.time;
  vid.recalc_refdef = true; // go to full screen
}

function CL_Parse_svc_finale(_cmd: number) {
  cl.intermission = 2;
  cl.completed_time = cl.time;
  vid.recalc_refdef = true; // go to full screen
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  SCR_CenterPrint(str);
  Con_LogCenterPrint(str);
}

function CL_Parse_svc_cutscene(_cmd: number) {
  cl.intermission = 3;
  cl.completed_time = cl.time;
  vid.recalc_refdef = true; // go to full screen
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  SCR_CenterPrint(str);
  Con_LogCenterPrint(str);
}

function CL_Parse_svc_sellscreen(_cmd: number) {
  cmdExecuteString("help", srcCommand);
}

function CL_Parse_svc_playerinfo(_cmd: number) {
  CL_ParsePlayerInfo();
}

function CL_Parse_svc_serversequence(_cmd: number) {
  CL_SetServerSequence(msgReadLong());
}

// This message's svc_moveack, or -1: svc_clientdata takes it
let cl_moveack = -1;

function CL_Parse_svc_moveack(_cmd: number) {
  cl_moveack = msgReadShort() & 0xffff;
}

/**
 * QW/client/cl_parse.c svc_chokecount: snapshots the server held back before
 * this one, for r_netgraph, showdrop, ping and prediction's server frame
 */
function CL_Parse_svc_chokecount(_cmd: number) {
  const count = msgReadByte();
  CL_SetChokeCount(count);
  if (cls.demoplayback === false) NET_DiagChoked(cls.netcon, count);
}

function CL_Parse_svc_packetentities(_cmd: number) {
  CL_ParsePacketEntities(false);
}

function CL_Parse_svc_deltapacketentities(_cmd: number) {
  CL_ParsePacketEntities(true);
}

/**
 * svc_icaro_ext (protocol.ts): an optional extension. A known id whose
 * capability the server set runs its handler, and what that leaves of the
 * length is skipped after it; any other id is skipped by its length. A length
 * past the end of the message is a Host_Error.
 */
function CL_Parse_svc_icaro_ext(_cmd: number) {
  const id = msgReadShort() & 0xffff;
  const length = msgReadShort() & 0xffff;
  if (
    msgState.msgBadRead === true ||
    msgState.msgReadCount + length > msgState.net_message.cursize
  ) {
    Host_Error(
      "CL_ParseServerMessage: svc_icaro_ext " + id + " overruns the message",
    );
  }
  const end = msgState.msgReadCount + length;
  if (
    (id === ICARO_EXT_ENTSCALE || id === ICARO_EXT_STATICSCALE) &&
    cl_icaro.optional.length > 0 &&
    (cl_icaro.optional[0] & ICAP_OPT_ENTSCALE) !== 0
  ) {
    if (id === ICARO_EXT_ENTSCALE) {
      CL_ParseEntScale(length);
    } else if (length >= 1 && cl_static_scalable !== null) {
      CL_ParseStaticScale();
    }
  } else if (
    id === ICARO_EXT_LERPFINISH && cl_icaro.optional.length > 0 &&
    (cl_icaro.optional[0] & ICAP_OPT_LERPFINISH) !== 0
  ) {
    CL_ParseLerpFinish(length);
  } else if (
    (id === ICARO_EXT_ENTEFFECTS || id === ICARO_EXT_STATICEFFECTS) &&
    cl_icaro.optional.length > 0 &&
    (cl_icaro.optional[0] & ICAP_OPT_ENTEFFECTS) !== 0
  ) {
    if (id === ICARO_EXT_ENTEFFECTS) {
      CL_ParseEntEffects(length);
    } else if (length >= 2 && cl_static_emitter !== null) {
      cl_static_emitter.emiteffectnum = msgReadShort() & 0x3fff;
    }
  }
  while (msgState.msgReadCount < end) {
    msgReadByte();
  }
}

// Entity scale under PROTOCOL_ICARO (ICARO_EXT_ENTSCALE in protocol.ts): the
// ENTSCALE_* byte of each entity number for the latest datagram. Entities
// not in cl_entscale_nums have ENTSCALE_DEFAULT; the list lets a reset touch
// only the entries a datagram set. CL_RelinkEntities copies them to
// cl_entities (cl_main.ts).
const cl_entscale = new Uint8Array(MAX_EDICTS).fill(ENTSCALE_DEFAULT);
const cl_entscale_nums = new Uint16Array(MAX_EDICTS);
let cl_entscale_count = 0;
let cl_entscale_fresh = false; // set by ICARO_EXT_ENTSCALE until the packet entities
// The static entity ICARO_EXT_STATICSCALE applies to: the last one parsed
let cl_static_scalable: Entity | null = null;

/** The ENTSCALE_* byte for an entity number under PROTOCOL_ICARO */
export function CL_EntityScale(num: number): number {
  return num < MAX_EDICTS ? cl_entscale[num] : ENTSCALE_DEFAULT;
}

function CL_ResetEntScale() {
  for (let i = 0; i < cl_entscale_count; i++) {
    cl_entscale[cl_entscale_nums[i]] = ENTSCALE_DEFAULT;
  }
  cl_entscale_count = 0;
}

/** ICARO_EXT_ENTSCALE: [short entnum] [byte scale] pairs, the whole state */
function CL_ParseEntScale(length: number) {
  CL_ResetEntScale();
  const count = (length / 3) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const scale = msgReadByte();
    if (num >= MAX_EDICTS) {
      continue;
    }
    if (cl_entscale[num] === ENTSCALE_DEFAULT) {
      cl_entscale_nums[cl_entscale_count++] = num;
    }
    cl_entscale[num] = scale;
  }
  cl_entscale_fresh = true;
}

// Think intervals under PROTOCOL_ICARO (ICARO_EXT_LERPFINISH in
// protocol.ts): U_LERPFINISH's byte per entity number for the latest datagram,
// 0 for none, and that datagram's time. CL_RelinkEntities sets lerpfinish and
// LERP_FINISH from them (cl_main.ts).
const cl_lerpfinish = new Uint8Array(MAX_EDICTS);
const cl_lerpfinish_nums = new Uint16Array(MAX_EDICTS);
let cl_lerpfinish_count = 0;
let cl_lerpfinish_msgtime = 0;
let cl_lerpfinish_fresh = false; // set by the message until the packet entities

/**
 * The lerpfinish time of an entity number under PROTOCOL_ICARO, as QuakeSpasm
 * cl_parse.c CL_ParseUpdate computes it from U_LERPFINISH, or 0 for none
 */
export function CL_EntityLerpFinish(num: number): number {
  if (num >= MAX_EDICTS || cl_lerpfinish[num] === 0) {
    return 0;
  }
  return cl_lerpfinish_msgtime + cl_lerpfinish[num] / 255;
}

function CL_ResetLerpFinish() {
  for (let i = 0; i < cl_lerpfinish_count; i++) {
    cl_lerpfinish[cl_lerpfinish_nums[i]] = 0;
  }
  cl_lerpfinish_count = 0;
}

/** ICARO_EXT_LERPFINISH: [short entnum] [byte time] pairs, the whole state */
function CL_ParseLerpFinish(length: number) {
  CL_ResetLerpFinish();
  cl_lerpfinish_msgtime = cl.mtime[0]; // svc_time comes first
  const count = (length / 3) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const time = msgReadByte();
    if (num >= MAX_EDICTS) {
      continue;
    }
    if (cl_lerpfinish[num] === 0) {
      cl_lerpfinish_nums[cl_lerpfinish_count++] = num;
    }
    cl_lerpfinish[num] = time;
  }
  cl_lerpfinish_fresh = true;
}

// Particle effects under PROTOCOL_ICARO (ICARO_EXT_ENTEFFECTS): each entity
// number's trail and emit effect for the latest datagram, kept as entity scale
// is. CL_LinkPacketEntities draws them (cl_main.ts).
const cl_trailnum = new Uint16Array(MAX_EDICTS);
const cl_emitnum = new Uint16Array(MAX_EDICTS);
const cl_effects_nums = new Uint16Array(MAX_EDICTS);
let cl_effects_count = 0;
let cl_effects_fresh = false; // set by the message until the packet entities
let cl_static_emitter: Entity | null = null;

/** @see Quakespasm-Spiked Quake/quakedef.h entity_state_t.traileffectnum */
export function CL_EntityTrailEffect(num: number): number {
  return num < MAX_EDICTS ? cl_trailnum[num] : 0;
}

/** @see Quakespasm-Spiked Quake/quakedef.h entity_state_t.emiteffectnum */
export function CL_EntityEmitEffect(num: number): number {
  return num < MAX_EDICTS ? cl_emitnum[num] : 0;
}

function CL_ResetEntEffects() {
  for (let i = 0; i < cl_effects_count; i++) {
    cl_trailnum[cl_effects_nums[i]] = 0;
    cl_emitnum[cl_effects_nums[i]] = 0;
  }
  cl_effects_count = 0;
}

/** ICARO_EXT_ENTEFFECTS: [short entnum] [short trail] [short emit], all */
function CL_ParseEntEffects(length: number) {
  CL_ResetEntEffects();
  const count = (length / 6) | 0;
  for (let i = 0; i < count; i++) {
    const num = msgReadShort() & PE_ENT_MASK;
    const trail = msgReadShort() & 0x3fff;
    const emit = msgReadShort() & 0x3fff;
    if (num >= MAX_EDICTS) {
      continue;
    }
    cl_effects_nums[cl_effects_count++] = num;
    cl_trailnum[num] = trail;
    cl_emitnum[num] = emit;
  }
  cl_effects_fresh = true;
}

/**
 * One entity's particle effects from an FTE delta (cl_fte.ts), which keeps
 * them in netstate. CL_ResetEntEffects forgets them at the next serverinfo.
 */
export function CL_SetEntityEffects(
  num: number,
  trail: number,
  emit: number,
): void {
  if (num >= MAX_EDICTS) return;
  if (cl_trailnum[num] === 0 && cl_emitnum[num] === 0) {
    if (trail === 0 && emit === 0) return;
    cl_effects_nums[cl_effects_count++] = num;
  }
  cl_trailnum[num] = trail;
  cl_emitnum[num] = emit;
}

/**
 * ICARO_EXT_STATICSCALE: the scale of the static entity just parsed
 * (QuakeSpasm's B_SCALE in svc_spawnstatic2). CL_ParseStatic linked it into
 * the world at the default scale, so it is linked again at its own size.
 */
function CL_ParseStaticScale() {
  const ent = cl_static_scalable!; // CL_Parse_svc_icaro_ext checked it
  cl_static_scalable = null;
  ent.baseline.scale = msgReadByte();
  ent.scale = ent.baseline.scale;
  R_RemoveEfrags(ent);
  R_AddEfrags(ent);
}

// used by the 2021 re-release (Ironwail cl_parse.c). Ironwail hands the id
// to Steam; there are no achievements here.
function CL_Parse_svc_achievement(_cmd: number) {
  conDPrintf("Ignoring svc_achievement (%s)\n", msgReadString());
}

function CL_Parse_svc_localsound(_cmd: number) {
  CL_ParseLocalSound();
}

// Nehahra's two picture messages: nothing is drawn (Quakespasm-Spiked parses
// them only so as not to stop)
function CL_Parse_svcdp_showpic(_cmd: number) {
  msgReadString(); // slot
  msgReadString(); // picture
  msgReadByte(); // x
  msgReadByte(); // y
  conDPrintf("Ignoring svcdp_showpic\n");
}

function CL_Parse_svcdp_hidepic(_cmd: number) {
  msgReadString(); // slot
  conDPrintf("Ignoring svcdp_hidepic\n");
}

// A precache sent during a level, as QuakeSpasm-Spiked's server and its
// mid-map demos do (cl_parse.c CL_ParsePrecache). Deviation: QSS refuses it
// without its protocol extensions, which no Icaro stream negotiates.
function CL_Parse_svcdp_precache(_cmd: number) {
  const code = msgReadShort() & 0xffff;
  const index = code & 0x3fff;
  const name = msgReadString();
  const kind = code >> 14;
  if (index === 0) return;
  if (kind === 0 && index < MAX_MODELS) {
    cl.model_precache[index] = Mod_ForName(name, false);
  } else if (kind === 1 && index < MAX_PARTICLETYPES) {
    cl.particle_precache[index] = name.toLowerCase();
    PScript_PrecacheEffect(name);
  } else if (kind === 2 && index < MAX_SOUNDS) {
    cl.sound_precache[index] = sPrecacheSound(name);
  }
}

const _effectOrg = new Float32Array(3);
const _effectVel = new Float32Array(3);

// A scripted particle effect at a point (QuakeSpasm-Spiked cl_parse.c
// CL_ParseParticles)
function CL_Parse_svcdp_pointparticles(cmd: number) {
  const effect = msgReadShort();
  for (let i = 0; i < 3; i++) _effectOrg[i] = msgReadCoord();
  let count = 1;
  if (cmd === svcdp_pointparticles1) {
    _effectVel.fill(0);
  } else {
    for (let i = 0; i < 3; i++) _effectVel[i] = msgReadCoord();
    count = msgReadShort();
  }
  const name = cl.particle_precache[effect];
  if (name === undefined || name === "") return;
  PScript_RunEffect(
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
function CL_Parse_svcdp_trailparticles(_cmd: number) {
  const entity = msgReadShort();
  const effect = msgReadShort();
  for (let i = 0; i < 3; i++) _effectOrg[i] = msgReadCoord();
  for (let i = 0; i < 3; i++) _effectVel[i] = msgReadCoord(); // the end
  const name = cl.particle_precache[effect];
  if (name === undefined || name === "") return;
  PScript_Trail(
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
type svc_handler_t = (cmd: number) => void;

/**
 * A reader's handler table: 256 entries, one per command byte. `entries` is
 * a list of [svc, handler] pairs; other numbers below 128 are illegible, and
 * 128 to 255 go to `fastupdate`.
 */
function CL_BuildHandlers(
  entries: [number, svc_handler_t][],
  fastupdate: svc_handler_t,
): svc_handler_t[] {
  const handlers: svc_handler_t[] = new Array(256).fill(CL_ParseIllegible);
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
function CL_SharedHandlers(): [number, svc_handler_t][] {
  return [
    [svc_nop, CL_Parse_svc_nop],
    [svc_disconnect, CL_Parse_svc_disconnect],
    [svc_updatestat, CL_Parse_svc_updatestat],
    [svc_version, CL_Parse_svc_version],
    [svc_setview, CL_Parse_svc_setview],
    [svc_sound, CL_Parse_svc_sound],
    [svc_time, CL_Parse_svc_time],
    [svc_print, CL_Parse_svc_print],
    [svc_stufftext, CL_Parse_svc_stufftext],
    [svc_setangle, CL_Parse_svc_setangle],
    [svc_serverinfo, CL_Parse_svc_serverinfo],
    [svc_lightstyle, CL_Parse_svc_lightstyle],
    [svc_updatename, CL_Parse_svc_updatename],
    [svc_updatefrags, CL_Parse_svc_updatefrags],
    [svc_stopsound, CL_Parse_svc_stopsound],
    [svc_updatecolors, CL_Parse_svc_updatecolors],
    [svc_particle, CL_Parse_svc_particle],
    [svc_damage, CL_Parse_svc_damage],
    [svc_temp_entity, CL_Parse_svc_temp_entity],
    [svc_setpause, CL_Parse_svc_setpause],
    [svc_signonnum, CL_Parse_svc_signonnum],
    [svc_centerprint, CL_Parse_svc_centerprint],
    [svc_killedmonster, CL_Parse_svc_killedmonster],
    [svc_foundsecret, CL_Parse_svc_foundsecret],
    [svc_intermission, CL_Parse_svc_intermission],
    [svc_finale, CL_Parse_svc_finale],
    [svc_cdtrack, CL_Parse_svc_cdtrack],
    [svc_sellscreen, CL_Parse_svc_sellscreen],
    [svc_cutscene, CL_Parse_svc_cutscene],
    [svc_achievement, CL_Parse_svc_achievement],
    [svc_localsound, CL_Parse_svc_localsound],
  ];
}

/**
 * Ironwail's coordinate and angle modes from the protocol flags (common.c
 * MSG_ReadCoord and MSG_ReadAngle), in its order of precedence. With no
 * flags (protocols 15 and 666): short coordinates and byte angles.
 */
function CL_SetCoordModesFromFlags(flags: number) {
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
function CL_SetCoordModesIcaro(_flags: number) {
  msgState.msgCoordMode = MSG_COORD_INT32_8;
  msgState.msgAngleMode = MSG_ANGLE_8;
}

// The messages of a stream with FTE extensions (Quakespasm-Spiked cl_parse.c
// CL_ParseServerMessage). The 15, 666 and 999 messages stay, so these add to
// them; PROTOCOL_ICARO takes no extensions.

function CL_CheckFte(bit: number, name: string): void {
  if ((cl_fte.pext2 & bit) === 0) {
    Host_Error("Received " + name + " but extension not active");
  }
}

function CL_Parse_svc_time_fte(cmd: number) {
  CL_Parse_svc_time(cmd);
  // the server's ack of our move sequence
  if ((cl_fte.pext2 & PEXT2_PREDINFO) !== 0) msgReadShort();
}

function CL_Parse_svc_updatestat_fte(_cmd: number) {
  const i = msgReadByte();
  const value = msgReadLong();
  fteSetStat(i, value, value);
}

function CL_Parse_svcdp_updatestatbyte(_cmd: number) {
  CL_CheckFte(PEXT2_REPLACEMENTDELTAS, "svcdp_updatestatbyte");
  const i = msgReadByte();
  const value = msgReadByte();
  fteSetStat(i, value, value);
}

function CL_Parse_svcfte_updatestatfloat(_cmd: number) {
  CL_CheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updatestatfloat");
  const i = msgReadByte();
  const value = msgReadFloat();
  fteSetStat(i, Math.trunc(value) | 0, value);
}

// CSQC's string stats: nothing here reads them
function CL_Parse_svcfte_updatestatstring(_cmd: number) {
  CL_CheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updatestatstring");
  msgReadByte();
  msgReadString();
}

function CL_Parse_svcfte_spawnstatic2(_cmd: number) {
  CL_CheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_spawnstatic2");
  CL_ParseStatic(VERSION_FTE);
}

function CL_Parse_svcfte_spawnbaseline2(_cmd: number) {
  CL_CheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_spawnbaseline2");
  fteParseSpawnBaseline();
}

function CL_Parse_svcfte_updateentities(_cmd: number) {
  CL_CheckFte(PEXT2_REPLACEMENTDELTAS, "svcfte_updateentities");
  fteParseEntitiesUpdate();
}

function CL_Parse_svcfte_setangledelta(_cmd: number) {
  for (let i = 0; i < 3; i++) {
    cl.viewangles[i] += fteReadAngle16();
  }
  vectorCopy(cl.viewangles, cl.setangles);
}

// Voice chat is not played: [byte] sender, gen, seq, [short] length, data
function CL_Parse_svcfte_voicechat(_cmd: number) {
  CL_CheckFte(PEXT2_VOICECHAT, "svcfte_voicechat");
  for (let i = 0; i < 3; i++) msgReadByte();
  for (let i = msgReadShort() & 0xffff; i > 0; i--) msgReadByte();
}

// A mod's CSQC entities and events need its client program, which Icaro does
// not run for these
function CL_Parse_svcdp_csqcentities(_cmd: number) {
  Host_Error("Received svc_csqcentities but unable to parse");
}

function CL_Parse_svcfte_cgamepacket(_cmd: number) {
  Host_Error("CSQC_Parse_Event: Missing or incompatible CSQC");
}

function CL_FteHandlers(): [number, svc_handler_t][] {
  return [
    ...CL_NetQuakeHandlers(),
    [svc_time, CL_Parse_svc_time_fte],
    [svc_updatestat, CL_Parse_svc_updatestat_fte],
    [svcdp_updatestatbyte, CL_Parse_svcdp_updatestatbyte],
    [svcfte_updatestatfloat, CL_Parse_svcfte_updatestatfloat],
    [svcfte_updatestatstring, CL_Parse_svcfte_updatestatstring],
    [svcfte_spawnstatic2, CL_Parse_svcfte_spawnstatic2],
    [svcfte_spawnbaseline2, CL_Parse_svcfte_spawnbaseline2],
    [svcfte_updateentities, CL_Parse_svcfte_updateentities],
    [svcfte_setangledelta, CL_Parse_svcfte_setangledelta],
    [svcfte_voicechat, CL_Parse_svcfte_voicechat],
    [svcdp_csqcentities, CL_Parse_svcdp_csqcentities],
    [svcfte_cgamepacket, CL_Parse_svcfte_cgamepacket],
  ];
}

// A protocol reader (docs/design/protocol-design.md, "Client dispatch"): the
// protocol number, the function that sets the coordinate and angle modes
// from the protocol flags, and the handler table. Not in C, where one switch
// in CL_ParseServerMessage tests cl.protocol inside the shared parsers.

/** A protocol reader; `revision` is set only on PROTOCOL_ICARO's readers */
type cl_reader_t = {
  protocol: number;
  revision?: number;
  setmodes: (flags: number) => void;
  handlers: svc_handler_t[];
  /** The table for a stream with FTE2 extensions; absent: none are read */
  fteHandlers?: svc_handler_t[];
};

// FitzQuake 666 and RMQ 999 (Ironwail's demos and servers), read only: id's
// layouts plus FitzQuake's svcs 37 and 40 to 44 and its wider fast updates.
// QuakeSpasm and Ironwail read those svcs under protocol 15 too, so the two
// readers share them, with Nehahra's 35 and 36. Ironwail has no case for 38
// (svc_botchat) or 45 to 51 and 53 to 55 (the rerelease's), so they stay
// illegible.

/** What protocols 15, 666 and 999 read alike */
function CL_NetQuakeHandlers(): [number, svc_handler_t][] {
  return [
    ...CL_SharedHandlers(),
    [svc_clientdata, CL_Parse_svc_clientdata],
    [svc_spawnbaseline, CL_Parse_svc_spawnbaseline],
    [svc_spawnstatic, CL_Parse_svc_spawnstatic],
    [svc_spawnstaticsound, CL_Parse_svc_spawnstaticsound],
    [svcdp_showpic, CL_Parse_svcdp_showpic],
    [svcdp_hidepic, CL_Parse_svcdp_hidepic],
    [svcdp_precache, CL_Parse_svcdp_precache],
    [svcdp_pointparticles, CL_Parse_svcdp_pointparticles],
    [svcdp_pointparticles1, CL_Parse_svcdp_pointparticles],
    [svcdp_trailparticles, CL_Parse_svcdp_trailparticles],
    [svc_skybox, CL_Parse_svc_skybox],
    [svc_bf, CL_Parse_svc_bf],
    [svc_fog, CL_Parse_svc_fog],
    [svc_spawnbaseline2, CL_Parse_svc_spawnbaseline2],
    [svc_spawnstatic2, CL_Parse_svc_spawnstatic2],
    [svc_spawnstaticsound2, CL_Parse_svc_spawnstaticsound2],
  ];
}

/**
 * NetQuake 15 (id's demos): id's layouts, short coordinates, and the svcs of
 * the later engines above. It has none of Icaro's own svcs, which a protocol
 * 15 stream never holds.
 */
const cl_reader_netquake: cl_reader_t = {
  protocol: PROTOCOL_VERSION,
  setmodes: CL_SetCoordModesFromFlags,
  handlers: CL_BuildHandlers(CL_NetQuakeHandlers(), CL_ParseFastUpdate),
  fteHandlers: CL_BuildHandlers(CL_FteHandlers(), CL_ParseFastUpdate),
};

const cl_handlers_fitz = CL_BuildHandlers(
  CL_NetQuakeHandlers(),
  CL_ParseFastUpdateFitz,
);
const cl_handlers_fitz_fte = CL_BuildHandlers(
  CL_FteHandlers(),
  CL_ParseFastUpdateFitz,
);

/** PROTOCOL_FITZQUAKE (666): short coordinates and byte angles, no flags */
const cl_reader_fitzquake: cl_reader_t = {
  protocol: PROTOCOL_FITZQUAKE,
  setmodes: CL_SetCoordModesFromFlags,
  handlers: cl_handlers_fitz,
  fteHandlers: cl_handlers_fitz_fte,
};

/** PROTOCOL_RMQ (999): FitzQuake's messages with svc_serverinfo's PRFL_* */
const cl_reader_rmq: cl_reader_t = {
  protocol: PROTOCOL_RMQ,
  setmodes: CL_SetCoordModesFromFlags,
  handlers: cl_handlers_fitz,
  fteHandlers: cl_handlers_fitz_fte,
};

/** What every PROTOCOL_ICARO revision reads (protocol.ts) */
function CL_IcaroHandlers(): [number, svc_handler_t][] {
  return [
    ...CL_SharedHandlers(),
    [svc_updatestat, CL_Parse_svc_updatestat_icaro],
    [svc_clientdata, CL_Parse_svc_clientdata_icaro],
  ];
}

/** Revisions 0 to 6: three of id's signon messages, widened in place */
function CL_IcaroWideHandlers(): [number, svc_handler_t][] {
  return [
    ...CL_IcaroHandlers(),
    [svc_spawnbaseline, CL_Parse_svc_spawnbaseline_icaro],
    [svc_spawnstatic, CL_Parse_svc_spawnstatic_icaro],
    [svc_spawnstaticsound, CL_Parse_svc_spawnstaticsound_icaro],
  ];
}

/**
 * PROTOCOL_ICARO revision 0, for Icaro demos recorded before the versioned
 * hello: svc_playerinfo and the packet entities at their old numbers (42 and
 * 47 to 49), Ironwail's svc_version and id's fast updates, as that client
 * read them.
 */
const cl_reader_icaro_rev0: cl_reader_t = {
  protocol: PROTOCOL_ICARO,
  revision: 0,
  setmodes: CL_SetCoordModesIcaro,
  handlers: CL_BuildHandlers([
    ...CL_IcaroWideHandlers(),
    [svc_playerinfo_rev0, CL_Parse_svc_playerinfo],
    [svc_packetentities_rev0, CL_Parse_svc_packetentities],
    [svc_deltapacketentities_rev0, CL_Parse_svc_deltapacketentities],
    [svc_serversequence_rev0, CL_Parse_svc_serversequence],
  ], CL_ParseFastUpdate),
};

/**
 * Icaro's svcs in the engine layer (96 to 127, protocol.ts), with the
 * svc_icaro_ext escape, from revision 1 on
 */
function CL_IcaroEngineHandlers(): [number, svc_handler_t][] {
  return [
    [svc_version, CL_Parse_svc_version_icaro],
    [svc_playerinfo, CL_Parse_svc_playerinfo],
    [svc_packetentities, CL_Parse_svc_packetentities],
    [svc_deltapacketentities, CL_Parse_svc_deltapacketentities],
    [svc_serversequence, CL_Parse_svc_serversequence],
    [svc_moveack, CL_Parse_svc_moveack],
    [svc_chokecount, CL_Parse_svc_chokecount],
    [svc_icaro_ext, CL_Parse_svc_icaro_ext],
  ];
}

/**
 * PROTOCOL_ICARO revisions 1 to 6, for demos. The server never sends fast
 * updates, so 128 to 255 are illegible (docs/design/protocol-design.md, "Two
 * layers").
 */
const cl_reader_icaro_wide: cl_reader_t = {
  protocol: PROTOCOL_ICARO,
  revision: 6,
  setmodes: CL_SetCoordModesIcaro,
  handlers: CL_BuildHandlers([
    ...CL_IcaroWideHandlers(),
    ...CL_IcaroEngineHandlers(),
  ], CL_ParseIllegible),
};

/**
 * Revision 7 on: id's layouts under their own numbers, for QuakeC that writes
 * them, and FitzQuake's *2 messages for the wide fields
 */
function CL_IcaroIdHandlers(): [number, svc_handler_t][] {
  return [
    ...CL_IcaroHandlers(),
    [svc_spawnbaseline, CL_Parse_svc_spawnbaseline],
    [svc_spawnstatic, CL_Parse_svc_spawnstatic],
    [svc_spawnstaticsound, CL_Parse_svc_spawnstaticsound],
    [svc_spawnbaseline2, CL_Parse_svc_spawnbaseline2],
    [svc_spawnstatic2, CL_Parse_svc_spawnstatic2],
    [svc_spawnstaticsound2, CL_Parse_svc_spawnstaticsound2],
    ...CL_IcaroEngineHandlers(),
  ];
}

/** PROTOCOL_ICARO revision 7, for demos */
const cl_reader_icaro_v7: cl_reader_t = {
  protocol: PROTOCOL_ICARO,
  revision: 7,
  setmodes: CL_SetCoordModesIcaro,
  handlers: CL_BuildHandlers(CL_IcaroIdHandlers(), CL_ParseIllegible),
};

/** Revision 8, the one the server sends: 7 with the particle effect messages */
const cl_reader_icaro: cl_reader_t = {
  protocol: PROTOCOL_ICARO,
  revision: 8,
  setmodes: CL_SetCoordModesIcaro,
  handlers: CL_BuildHandlers([
    ...CL_IcaroIdHandlers(),
    [svcdp_precache, CL_Parse_svcdp_precache],
    [svcdp_pointparticles, CL_Parse_svcdp_pointparticles],
    [svcdp_pointparticles1, CL_Parse_svcdp_pointparticles],
    [svcdp_trailparticles, CL_Parse_svcdp_trailparticles],
  ], CL_ParseIllegible),
};

/** The protocols CL_FindReader knows, for error messages */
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

/**
 * The reader for a protocol number and, under PROTOCOL_ICARO, a revision, or
 * null if the client can't read it
 */
function CL_FindReader(
  protocol: number,
  revision: number,
): cl_reader_t | null {
  switch (protocol) {
    case PROTOCOL_VERSION:
      return cl_reader_netquake;
    case PROTOCOL_FITZQUAKE:
      return cl_reader_fitzquake;
    case PROTOCOL_RMQ:
      return cl_reader_rmq;
    case PROTOCOL_ICARO:
      if (revision === 0) {
        return cl_reader_icaro_rev0;
      }
      // demos use revisions 1 to 6: 4 only adds to 1 to 3, and 5 and 6
      // change only clc_move
      if (revision === ICARO_REVISION) {
        return cl_reader_icaro;
      }
      if (revision === 7) {
        return cl_reader_icaro_v7;
      }
      return revision >= 1 && revision <= 6 ? cl_reader_icaro_wide : null;
    default:
      return null;
  }
}

// The reader in use. Icaro's until a server says otherwise, as the server
// writes it. Like the coordinate modes in common.ts, it outlives
// CL_ClearState (which zeroes cl.protocol) until the next svc_serverinfo or
// svc_version.
let cl_handlers: svc_handler_t[] = cl_reader_icaro.handlers;
// Ironwail's cl.protocolflags (client.ts has no field for it)
let cl_protocolflags = 0;

/**
 * What the last PROTOCOL_ICARO hello declared (protocol.ts): the revision,
 * the game profile id, and the required and optional capability words
 * (unsigned, word 0 first). Meaningful while cl.protocol is PROTOCOL_ICARO;
 * revision 0 streams have no words.
 */
export const cl_icaro: {
  revision: number;
  game: string;
  required: number[];
  optional: number[];
} = {
  revision: ICARO_REVISION,
  game: "", // the installed game's (game_client_state.protocolId) once read
  required: [],
  optional: [],
};

/**
 * Selects the reader for `protocol` with the protocol flags `flags` (and,
 * under PROTOCOL_ICARO, `revision`, by default the one the server sends),
 * and sets cl.protocol and the coordinate and angle modes. `pext2` is the
 * stream's FTE2 extensions. Returns false, and changes nothing, if the client
 * can't read the protocol.
 * svc_serverinfo and svc_version call it; tests and tools call it to read a
 * message without either.
 */
export function CL_SetProtocol(
  protocol: number,
  flags: number,
  revision = ICARO_REVISION,
  pext2 = 0,
): boolean {
  const reader = CL_FindReader(protocol, revision);
  if (reader === null || (pext2 !== 0 && reader.fteHandlers === undefined)) {
    return false;
  }
  cl_handlers = pext2 !== 0 ? reader.fteHandlers! : reader.handlers;
  cl.protocol = protocol;
  cl_protocolflags = flags;
  if (protocol === PROTOCOL_ICARO) {
    cl_icaro.revision = revision;
  }
  CL_SetMoveAcks(protocol === PROTOCOL_ICARO && revision >= 3);
  CL_SetMoveMsec(protocol === PROTOCOL_ICARO && revision >= 5);
  CL_SetMoveViewTime(protocol === PROTOCOL_ICARO && revision >= 6);
  reader.setmodes(flags);
  return true;
}

export function CL_ParseServerMessage(): void {
  // if recording demos, copy the message out
  if (cl_shownet.value === 1) {
    conPrintf("%i ", msgState.net_message.cursize);
  } else if (cl_shownet.value === 2) {
    conPrintf("------------------\n");
  }

  // cl.onground stays as the last svc_clientdata left it. id cleared it here;
  // QuakeSpasm and Ironwail (CL_ParseServerMessage) don't.
  cl_moveack = -1;

  // parse the message
  msgBeginReading();

  while (true) {
    if (msgState.msgBadRead) {
      Host_Error("CL_ParseServerMessage: Bad server message");
    }

    const cmd = msgReadByte();

    if (cmd === -1) {
      if (cl_shownet.value === 2) {
        conPrintf("%3i:%s\n", msgState.msgReadCount - 1, "END OF MESSAGE");
      }

      // QS/Ironwail: some mods never send the \n, so flush a pending
      // partial line at the end of a short message. The size check avoids
      // flushing a line that a full (overflowing) message split in two.
      if (cl_stuffcmdbuf.length > 0 && msgState.net_message.cursize < 512) {
        CL_ParseStuffText("\n");
      }

      if (cl_fte.pext2 !== 0) fteSyncItems();

      return; // end of message
    }

    if (cl_shownet.value === 2) {
      // if the high bit of the command byte is set, it is a fast update
      conPrintf(
        "%3i:%s\n",
        msgState.msgReadCount - 1,
        (cmd & 128) !== 0 ? "fast update" : (svc_strings[cmd] ?? "unknown"),
      );
    }

    // svc_serverinfo and svc_version can change the reader mid-message
    cl_handlers[cmd](cmd);
  }
}

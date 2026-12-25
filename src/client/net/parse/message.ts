// Origin: WinQuake/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Ironwail Quake/gl_rmisc.c; Quakespasm-Spiked Quake/cl_parse.c
// The message loop, Icaro's reader, svc_serverinfo and its precaches.

import { MAX_MODELS, MAX_SCOREBOARD, MAX_SOUNDS } from "../../../sim/limits.ts";
import { conDPrintf, conPrintf } from "../../../console/print.ts";
import {
  MSG_ANGLE_16,
  MSG_COORD_FLOAT,
  msgBeginReading,
  msgReadByte,
  msgReadLong,
  msgReadString,
  msgState,
} from "../../../net/msg_read.ts";
import { msgWriteByte } from "../../../net/msg_write.ts";
import { szClear } from "../../../net/sizebuf.ts";
import {
  comEnsureFile,
  comFileExists,
  comFileUnfetched,
  comFindFile,
  comReleaseDecoded,
  comReleaseOtherMaps,
} from "../../../fs/game_files.ts";
import { keyDestMenu } from "../../../console/keys/keys.ts";
import { clrLastHost } from "../reconnect.ts";
import {
  recBeginCmd,
  recBeginMessage,
  recEndCmd,
  recEndMessage,
  recServerInfo,
} from "../record.ts";
import { urlCfgMapPathIsSafe } from "../../../platform/sys.ts";
import {
  clc_nop,
  ICARO_HELLO_MARKER,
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
  svc_achievement,
  svc_bf,
  svc_cdtrack,
  svc_centerprint,
  svc_chokecount,
  svc_cutscene,
  svc_damage,
  svc_deltapacketentities,
  svc_disconnect,
  svc_finale,
  svc_fog,
  svc_foundsecret,
  svc_icaro_baseline,
  svc_icaro_ext,
  svc_icaro_static,
  svc_icaro_stopsound,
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
  svcfte_cgamepacket,
  U_QC_CAMERA,
} from "../../../net/protocol/protocol_defs.ts";
import { cl, clEntities, cls, Scoreboard } from "../../session.ts";
import { modForName } from "../../../sim/model/load.ts";
import { modFindName } from "../../../sim/model/known.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { clientScreen } from "../../screen_calls.ts";
import { vid } from "../../../platform/vid_state.ts";
import { clFrame, clWorld } from "../../frame.ts";
import { clState } from "../../client_state.ts";
import { clFte, fteReset, fteSyncItems } from "../fte.ts";
import { rClearLeafEfrags } from "../../../render/frontend/efrags.ts";
import { clDemoFetchFile } from "../demo.ts";
import { cl_shownet } from "../../cvars.ts";
import { gameClientState } from "../../../host/game_client.ts";
import { fogFillFrame, fogNewMap } from "../../../render/frontend/fog.ts";
import { sPrecacheSound, sSoundCached } from "../../../audio/output.ts";
import { hostState } from "../../../host/host_state.ts";
import { hostTiming } from "../../../sim/frame_clock.ts";
import { perfMark, perfMeasure } from "../../../platform/perf_marks.ts";
import { clIcaro } from "./state.ts";
import { clResetEntityExt } from "./entity_ext.ts";
import { clParseStuffText, clStuffcmdbuf } from "./stufftext.ts";
import { clKeepaliveMessage, clParseIcaroHello } from "./signon.ts";
import { clNehahra, clParseQcCamera } from "./entities.ts";
import { clParseSvcMoveack, clSetMoveack } from "./clientdata.ts";
import {
  clParseIllegible,
  clParseSvcAchievement,
  clParseSvcBf,
  clParseSvcCdtrack,
  clParseSvcCenterprint,
  clParseSvcChokecount,
  clParseSvcCutscene,
  clParseSvcDamage,
  clParseSvcDeltapacketentities,
  clParseSvcDisconnect,
  clParseSvcdpHidepic,
  clParseSvcdpPointparticles,
  clParseSvcdpPrecache,
  clParseSvcdpShowpic,
  clParseSvcdpTrailparticles,
  clParseSvcFinale,
  clParseSvcFog,
  clParseSvcFoundsecret,
  clParseSvcIcaroBaseline,
  clParseSvcIcaroExt,
  clParseSvcIcaroStatic,
  clParseSvcIcaroStopsound,
  clParseSvcIcaroTeleport,
  clParseSvcIntermission,
  clParseSvcKilledmonster,
  clParseSvcLightstyle,
  clParseSvcLocalsound,
  clParseSvcNop,
  clParseSvcPacketentities,
  clParseSvcParticle,
  clParseSvcPlayerinfo,
  clParseSvcPrint,
  clParseSvcSellscreen,
  clParseSvcSetangle,
  clParseSvcSetpause,
  clParseSvcSetview,
  clParseSvcSignonnum,
  clParseSvcSkybox,
  clParseSvcSound,
  clParseSvcSpawnbaseline,
  clParseSvcSpawnbaseline2,
  clParseSvcSpawnstatic,
  clParseSvcSpawnstatic2,
  clParseSvcSpawnstaticsound,
  clParseSvcSpawnstaticsound2,
  clParseSvcStopsound,
  clParseSvcStufftext,
  clParseSvcTempEntity,
  clParseSvcTime,
  clParseSvcUpdatecolors,
  clParseSvcUpdatefrags,
  clParseSvcUpdatename,
  clParseSvcUpdatestat,
  clParseSvcUpdatestatIcaro,
  clParseSvcVersionIcaro,
} from "./svc.ts";
import { clParseSvcServersequence, clSnapshotReset } from "./snapshot.ts";
import {
  clParseSvcdpCsqcentitiesSized,
  clParseSvcfteCgamepacket,
} from "./fte_dp.ts";
import { clDemoReaders } from "../../demo/readers.ts";
import { clBuildHandlers, type ClReader, type SvcHandler } from "./reader.ts";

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

/**
 * Web-only: a server's signon waiting for its map (clParseServerInfo). The
 * server waits for this client's prespawn, as for a slow load in C.
 */
interface MapWait {
  name: string;
  /** null while the fetch runs, then whether the map is here */
  arrived: boolean | null;
  load: () => void;
  /** what the serverinfo message held after its precache lists */
  readonly rest: Uint8Array;
  /** realtime of the last keepalive */
  nopTime: number;
}
let clPendingMap: MapWait | null = null;
// The rest of the signon that clMapWait is loading, while it loads (a load
// that waits again hands it on, clWaitForSizes)
let clLoadRest: Uint8Array | null = null;

/** True while a signon waits for its map */
export function clMapPending(): boolean {
  return clPendingMap !== null;
}

/** Forgets a signon waiting for its map (clDisconnect) */
export function clCancelMapWait(): void {
  // the replacement images' sizes it may be waiting for
  if (clPendingMap !== null) clState.clRenderer?.session.cancelExternalSizes();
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

  clLoadRest = wait.rest;
  try {
    wait.load();
  } finally {
    clLoadRest = null;
  }
  // the load waits again, with the rest of the signon
  if (clPendingMap !== null) return true;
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
  // Fitz/Ironwail accept several protocols. Icaro reads its own
  // PROTOCOL_ICARO (protocol.ts) from a server, and 15, 666 and 999 only
  // in a demo (clStreamReader)
  let i = msgReadLong();
  // from Quakespasm-Spiked: an FTE server, and a demo of one, names its
  // protocol extensions first (fte.ts). Masks with bits it doesn't read
  // either are refused, since each changes the stream.
  fteReset();
  while (i === PROTOCOL_FTE_PEXT1 || i === PROTOCOL_FTE_PEXT2) {
    // Not in QSS: a server's stream is PROTOCOL_ICARO alone, so only a demo
    // of an FTE server names extensions (clStreamReader)
    if (cls.demoplayback !== true) {
      clientHostCalls.hostError(
        "Server returned FTE protocol extensions, which only a demo may have",
      );
    }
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
  const reader = clStreamReader(i);
  if (reader === null || (pext2 !== 0 && reader.fteHandlers === undefined)) {
    clientHostCalls.hostError(
      i === PROTOCOL_ICARO && cls.demoplayback === true ?
        CL_OLD_RECORDING :
        "Server returned version " + i + ", not " + clStreamProtocols(),
    );
  }

  let protocolflags = 0;
  clIcaro.game = gameClientState.protocolId;
  clIcaro.csprogsHash = 0;
  clIcaro.csprogsSize = 0;
  clResetEntityExt();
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

  recServerInfo(cl.maxclients, cl.gametype, str, modelPrecache, soundPrecache);

  // now we try to load everything else until a cache allocation fails

  // Lazy-load (web-only): fetch what the lists name and the page doesn't
  // hold, and go on when it is here (clMapWait)
  const fetch = clUnfetched(modelPrecache, soundPrecache);
  if (nummodels > 1 && comFindFile(modelPrecache[1]) === null) {
    // The server names the file: fetch only a plain maps/*.bsp path, unless
    // a pak already lists it
    if (
      !comFileUnfetched(modelPrecache[1]) &&
      !urlCfgMapPathIsSafe(modelPrecache[1])
    ) {
      clientHostCalls.hostError("Bad map name");
    }
    conPrintf("Fetching %s...\n", modelPrecache[1]);
    fetch.unshift(modelPrecache[1]);
  }

  if (fetch.length > 0) {
    // A demo waits at this message for the files, then reads it again. The
    // rest of the message (svc_signonnum, sounds) is discarded: parsed now,
    // it would run against a client with no world.
    if (cls.demoplayback === true) {
      clDemoFetchFile(fetch);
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
    Promise.all(
      fetch.map((name) => comEnsureFile(name).catch(() => false)),
    ).then((found) => {
      const failed = found.indexOf(false);
      if (failed !== -1) wait.name = fetch[failed];
      wait.arrived = failed === -1;
    });
    return;
  }

  clLoadPrecache(modelPrecache, soundPrecache);
}

// Not in C: the precached files a pak has yet to be read for, but for those
// already decoded
function clUnfetched(models: string[], sounds: string[]): string[] {
  const names: string[] = [];
  // the world (model 1) is the caller's
  for (let i = 2; i < models.length; i++) {
    const name = models[i];
    if (name.startsWith("*") || !comFileUnfetched(name)) continue;
    if (modFindName(name).needload === false) continue;
    names.push(name);
  }
  for (let i = 1; i < sounds.length; i++) {
    if (sSoundCached(sounds[i])) continue;
    const path = "sound/" + sounds[i];
    const name = comFileExists(path) !== -1 ? path : sounds[i];
    if (comFileUnfetched(name)) names.push(name);
  }
  return names;
}

// Not in C: ends a join whose game data doesn't fit the server's, showing the
// join's failure screen over the console that hostError leaves
function clDataFailed(why: string): void {
  const host = clrLastHost();
  // none after a local game's connect (clrRemember)
  if (host !== null && cls.demoplayback !== true) {
    keyDestMenu();
    gameClientState.client?.connectionError(why, {
      host,
      kind: "failed",
      step: "data",
    });
  }
  clientHostCalls.hostError(why);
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
      // QS: was Con_Printf + return. Not in C: what to make of it, as a room's
      // host may run a mod the joiner lacks
      clDataFailed(
        "Model " + modelPrecache[i] +
          " not found. The server may run a mod you don't have.",
      );
    }

    // the world is model 1: its BSP load apart from the other models'
    if (i === 1) {
      perfMeasure("map-bsp", "map-models-start");
      // Not in C: the server lists each submodel of its map after it
      // (svSpawnServer), so one it leaves out means another map of this name
      const last = cl.modelPrecache[1]!.numsubmodels - 1;
      if (
        cls.demoplayback !== true && last > 0 &&
        modelPrecache[1 + last] !== "*" + last
      ) {
        clDataFailed(
          "The server has another " + modelPrecache[1] +
            ". It may run a mod you don't have.",
        );
      }
    }
    clKeepaliveMessage();
  }
  perfMeasure("map-models", "map-models-start");
  // after the models, a map among which (a mod's) would be dropped before
  // it loaded
  if (modelPrecache.length > 1) comReleaseOtherMaps(modelPrecache[1]);

  // Not in C: newMap sizes the world's texture arrays by the headers of the
  // replacement images the models just asked for; wait for them if any are
  // still being read (none, with no replacements: no await, no request). A
  // demo doesn't wait: its world keeps those textures in batches of their own.
  const sizes = cls.demoplayback === true ?
    null :
    clState.clRenderer?.session.externalSizesReady() ?? null;
  if (sizes !== null) {
    clWaitForSizes(
      modelPrecache[1],
      sizes,
      () => clFinishPrecache(soundPrecache),
    );
    return;
  }
  clFinishPrecache(soundPrecache);
}

// Not in C: holds the signon, as for a map being fetched (MapWait), until the
// replacement images' sizes are read, then calls load
function clWaitForSizes(
  name: string,
  sizes: Promise<void>,
  load: () => void,
): void {
  const wait: MapWait = {
    name,
    arrived: null,
    load,
    rest: clLoadRest ?? msgState.netMessage.data.slice(
      msgState.msgReadCount,
      msgState.netMessage.cursize,
    ),
    nopTime: hostTiming.realtime,
  };
  clPendingMap = wait;
  msgState.netMessage.cursize = 0;
  // a size that can't be read only costs that texture its array
  sizes.then(() => {}, () => {}).then(() => {
    wait.arrived = true;
  });
}

/** The sounds and the level, once the models are loaded (clLoadPrecache). */
function clFinishPrecache(soundPrecache: string[]) {
  let i;
  perfMark("map-sounds-start");
  conDPrintf("Sound precache list:\n");
  for (i = 1; i < soundPrecache.length; i++) {
    cl.soundPrecache[i] = sPrecacheSound(soundPrecache[i]);
    conDPrintf("  %d: %s\n", i, soundPrecache[i]);
    clKeepaliveMessage();
  }
  perfMeasure("map-sounds", "map-sounds-start");
  comReleaseDecoded();

  // local state
  clEntities[0].model = cl.worldmodel = cl.modelPrecache[1];

  // johnfitz -- global fog in worldspawn (Ironwail gl_rmisc.c R_NewMap). Fog is
  // client state: filled before the warm-up so its frame carries the map's fog;
  // without it the first real frame would rebuild the pipelines.
  fogNewMap(cl.worldmodel);
  if (clState.clRenderer !== null) {
    perfMark("map-newmap-start");
    clState.clRenderer.session.newMap(clWorld);
    perfMeasure("map-newmap", "map-newmap-start");
    // web-only: compile the level's shaders behind the plaque
    fogFillFrame();
    clState.clRenderer.session.warmup(clFrame);
  } else {
    // newMap's efrag clear, which a client with no renderer still needs
    rClearLeafEfrags(cl.worldmodel);
  }

  hostState.noclipAnglehack = false;

  clientScreen.conClearLastCenterString(); //johnfitz
}

function clParseSvcVersion(_cmd: number) {
  const i = msgReadLong();
  if (i === PROTOCOL_ICARO && cls.demoplayback === true) {
    clientHostCalls.hostError(CL_OLD_RECORDING);
  }
  // Ironwail: accept any supported protocol and switch to it. Only a demo
  // gets here: a server's stream is on Icaro's reader, whose svc_version
  // names 1015 alone (clParseSvcVersionIcaro, clStreamReader)
  if (clSetProtocol(i, clProtocolflags, clFte.pext2) === false) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: Server is protocol " + i + " instead of " +
        CL_SUPPORTED_PROTOCOLS,
    );
  }
}

function clParseSvcServerinfo(_cmd: number) {
  clParseServerInfo();
  vid.recalcRefdef = true; // leave intermission full screen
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
    // Mods write these by hand (Nehahra's 35 to 37, 41), so Icaro's reader has
    // them too; 35 and 36 are parsed and not drawn, as in Quakespasm-Spiked
    [svcdp_showpic, clParseSvcdpShowpic],
    [svcdp_hidepic, clParseSvcdpHidepic],
    [svc_skybox, clParseSvcSkybox],
    [svc_bf, clParseSvcBf],
    [svc_fog, clParseSvcFog],
  ];
}

/** PROTOCOL_ICARO: float coordinates and 16-bit angles (protocol_defs.ts) */
function clSetCoordModesIcaro(_flags: number) {
  msgState.msgCoordMode = MSG_COORD_FLOAT;
  msgState.msgAngleMode = MSG_ANGLE_16;
}

// FitzQuake 666 and RMQ 999 (Ironwail's demos and servers), read only: id's
// layouts plus FitzQuake's svcs 37 and 40 to 44 and its wider fast updates.
// QuakeSpasm and Ironwail read 37, 40 and 41 under protocol 15 too, and Icaro's
// reader has them as well (clSharedHandlers, with Nehahra's 35 and 36), for
// mods that write them by hand. Ironwail has no case for 38 (svc_botchat) or
// 45 to 51 and 53 to 55 (the rerelease's), so they stay illegible.

// The readers for the protocols only a demo carries (demo/readers.ts)
const [clReaderNetquake, clReaderFitzquake, clReaderRmq] = clDemoReaders(
  clSharedHandlers(),
);

/**
 * PROTOCOL_ICARO (protocol.ts): id's svcs and layouts, for QuakeC that writes
 * them, FitzQuake's *2 messages for the wide fields, Icaro's own svcs in the
 * engine layer (96 to 127, with the svc_icaro_ext escape) and the particle
 * effect messages. The engine never sends fast updates, so 128 to 255 are
 * illegible but for the one QuakeC writes (docs/wiki/net.md, "Two layers").
 * What a game lays out its own way, such as svc_clientdata, is its profile's
 * (clIcaroHandlers).
 */
const clReaderIcaro: ClReader = {
  protocol: PROTOCOL_ICARO,
  setmodes: clSetCoordModesIcaro,
  handlers: clBuildHandlers([
    ...clSharedHandlers(),
    [svc_updatestat, clParseSvcUpdatestatIcaro],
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
    [svc_icaro_baseline, clParseSvcIcaroBaseline],
    [svc_icaro_static, clParseSvcIcaroStatic],
    [svc_icaro_stopsound, clParseSvcIcaroStopsound],
    [svcdp_csqcentities, clParseSvcdpCsqcentitiesSized],
    [svcfte_cgamepacket, clParseSvcfteCgamepacket],
    [svcdp_precache, clParseSvcdpPrecache],
    [svcdp_pointparticles, clParseSvcdpPointparticles],
    [svcdp_pointparticles1, clParseSvcdpPointparticles],
    [svcdp_trailparticles, clParseSvcdpTrailparticles],
    [U_QC_CAMERA & 255, clParseQcCamera],
  ], clParseIllegible),
};

/**
 * Icaro's table with the installed game profile's handlers over it. Built at
 * each svc_serverinfo, not per message.
 */
function clIcaroHandlers(): SvcHandler[] {
  const handlers = clReaderIcaro.handlers.slice();
  for (const [svc, handler] of gameClientState.svcs) handlers[svc] = handler;
  return handlers;
}

/**
 * What `playdemo` says of a recording of protocol 1015. Icaro recorded the
 * messages it received until demos were written in 999 (record.ts), and plays
 * only 15, 666 and 999 since.
 */
const CL_OLD_RECORDING =
  "This is an old Icaro recording (protocol 1015), which can't be played any " +
  "more. Record the game again.";

/** The protocols clFindReader knows, for a demo's error messages */
const CL_SUPPORTED_PROTOCOLS = PROTOCOL_VERSION + ", " + PROTOCOL_FITZQUAKE +
  " or " + PROTOCOL_RMQ;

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

/**
 * The reader for the protocol a stream's svc_serverinfo names, or null. A
 * server's stream carries only PROTOCOL_ICARO. A demo carries NetQuake's 15 or
 * FitzQuake's 666 or 999, which is what Icaro records (record.ts), and never
 * 1015: the recordings of older builds hold the messages of the connection and
 * are refused.
 * Deviation: QuakeSpasm and Ironwail take their protocols from a server too.
 */
function clStreamReader(protocol: number): ClReader | null {
  if ((protocol === PROTOCOL_ICARO) === (cls.demoplayback === true)) {
    return null;
  }
  return clFindReader(protocol);
}

/** The protocols clStreamReader takes on this stream, for error messages */
function clStreamProtocols(): string {
  return cls.demoplayback === true ?
    CL_SUPPORTED_PROTOCOLS :
    String(PROTOCOL_ICARO);
}

// The reader in use. Icaro's until a server says otherwise, as the server
// writes it. Like the coordinate modes in msg_read.ts, it outlives
// clClearState (which zeroes cl.protocol) until the next svc_serverinfo or
// svc_version.
let clHandlers: SvcHandler[] = clReaderIcaro.handlers;
// Ironwail's cl.protocolflags (client.ts has no field for it)
let clProtocolflags = 0;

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
  if (reader === clReaderIcaro) clHandlers = clIcaroHandlers();
  else clHandlers = pext2 !== 0 ? reader.fteHandlers! : reader.handlers;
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
  clSetMoveack(-1);
  clSnapshotReset();

  // parse the message
  msgBeginReading();
  const recording = recBeginMessage();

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

      if (recording) recEndMessage();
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
    if (recording) {
      const start = msgState.msgReadCount - 1;
      recBeginCmd(cmd);
      clHandlers[cmd](cmd);
      recEndCmd(cmd, start, msgState.msgReadCount);
    } else {
      const start = msgState.msgReadCount - 1;
      clHandlers[cmd](cmd);
      // the last fog and sky, for a recording that starts later
      if (cmd === svc_fog || cmd === svc_skybox) {
        recEndCmd(cmd, start, msgState.msgReadCount);
      }
    }
  }
}

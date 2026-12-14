// Origin: WinQuake/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Ironwail Quake/common.c; Quakespasm-Spiked Quake/cl_parse.c
/**
 * The readers for NetQuake's 15, FitzQuake's 666 and RMQ's 999, the
 * protocols only a demo carries: a server's stream is PROTOCOL_ICARO alone
 * (net/parse/message.ts clStreamReader,
 * docs/design/stage-5-pmove-protocol.md, Old demos, playback only).
 * @module
 */

import {
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  type MsgAngleMode,
  type MsgCoordMode,
  msgState,
} from "../../net/msg_state.ts";
import {
  PRFL_24BITCOORD,
  PRFL_FLOATANGLE,
  PRFL_FLOATCOORD,
  PRFL_INT32COORD,
  PRFL_SHORTANGLE,
  PROTOCOL_FITZQUAKE,
  PROTOCOL_RMQ,
  PROTOCOL_VERSION,
  svc_bf,
  svc_clientdata,
  svc_fog,
  svc_skybox,
  svc_spawnbaseline,
  svc_spawnbaseline2,
  svc_spawnstatic,
  svc_spawnstatic2,
  svc_spawnstaticsound,
  svc_spawnstaticsound2,
  svc_time,
  svc_updatestat,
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
} from "../../net/protocol/protocol_defs.ts";
import {
  clParseFastUpdate,
  clParseFastUpdateFitz,
  clParseSvcBf,
  clParseSvcClientdata,
  clParseSvcdpHidepic,
  clParseSvcdpPointparticles,
  clParseSvcdpPrecache,
  clParseSvcdpShowpic,
  clParseSvcdpTrailparticles,
  clParseSvcFog,
  clParseSvcSkybox,
  clParseSvcSpawnbaseline,
  clParseSvcSpawnbaseline2,
  clParseSvcSpawnstatic,
  clParseSvcSpawnstatic2,
  clParseSvcSpawnstaticsound,
  clParseSvcSpawnstaticsound2,
} from "../net/parse/svc.ts";
import {
  clParseSvcdpCsqcentities,
  clParseSvcdpUpdatestatbyte,
  clParseSvcfteCgamepacket,
  clParseSvcfteSetangledelta,
  clParseSvcfteSpawnbaseline2,
  clParseSvcfteSpawnstatic2,
  clParseSvcfteUpdateentities,
  clParseSvcfteUpdatestatfloat,
  clParseSvcfteUpdatestatstring,
  clParseSvcfteVoicechat,
  clParseSvcTimeFte,
  clParseSvcUpdatestatFte,
} from "../net/parse/fte_dp.ts";
import {
  clBuildHandlers,
  type ClReader,
  type SvcHandler,
} from "../net/parse/reader.ts";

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

/**
 * The three demo readers, built on `shared`, the handlers every reader has
 * (message.ts clSharedHandlers). message.ts passes them in, so that this
 * module needn't import it back.
 */
export function clDemoReaders(
  shared: [number, SvcHandler][],
): [ClReader, ClReader, ClReader] {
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

  function clNetQuakeHandlers(): [number, SvcHandler][] {
    return [
      ...shared,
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

  return [clReaderNetquake, clReaderFitzquake, clReaderRmq];
}

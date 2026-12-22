// Origin: WinQuake/cl_main.c; QW/client/cl_ents.c; QuakeSpasm Quake/cl_main.c; Ironwail Quake/cl_main.c; Quakespasm-Spiked Quake/cl_main.c
// client main loop

import { netResumeForget, netResumeRoom } from "../net/resume_secret.ts";
import {
  clLerpFrac,
  clLerpFromSequence,
  clLerpInit,
  clLerpReset,
  clLerpToSequence,
  clLerpUpdate,
} from "./lerp.ts";
import { SERVER_OK, URL_SAFE } from "../platform/trust.ts";
import { conDPrintf, conPrintf } from "../console/print.ts";
import { msgWriteByte, msgWriteString } from "../net/msg_write.ts";
import { szAlloc, szClear } from "../net/sizebuf.ts";
import {
  netAbortConnect,
  netConnect,
  netSetQuietConnect,
} from "../net/dial.ts";
import {
  netCanSendMessage,
  netClose,
  netSendMessage,
  netSendUnreliableMessage,
} from "../net/driver.ts";
import type { NetSocket } from "../net/socket.ts";
import { comErrorMessage } from "../fs/pak_format.ts";
import {
  clrCancel,
  clrCanReconnect,
  clrConnected,
  clrConnectionLost,
  clrInit,
  clrLastHost,
  clrPhase,
  clrReconnect,
  clrRemember,
} from "./net/reconnect.ts";
import {
  cvarRegisterVariable,
  cvarRestoreServerChanges,
  cvarVariableValue,
} from "../console/cvar.ts";
import { Cvar } from "../console/cvar_registry.ts";
import { cmdAddCommand } from "../console/cmd.ts";
import { cbufInsertText } from "../console/cmd.ts";
import {
  clc_disconnect,
  clc_stringcmd,
  PROTOCOL_ICARO,
  PS_NOLERP,
  SV_RATE_DEFAULT,
} from "../net/protocol/protocol_defs.ts";
import type { PacketEntities } from "../net/protocol/packet_entities.ts";
import {
  clClearSignons,
  clGetMessage,
  clPlayDemoF,
  clRecordF,
  clStopF,
  clStopPlayback,
  clStopRecording,
  clTimeDemoF,
} from "./net/demo.ts";
import {
  clCancelMapWait,
  clMapPending,
  clMapWait,
  clParseServerMessage,
  clSetProtocol,
} from "./net/parse/message.ts";
import {
  clEntityLerpFinish,
  clEntityScale,
  clPlayerColormodOf,
} from "./net/parse/entity_ext.ts";
import { clClearStuffText } from "./net/parse/stufftext.ts";
import { colorValue } from "../console/player_args.ts";
import {
  cl_bottomcolor,
  cl_topcolor,
  clClearPlayerColors,
  clInitPlayerColors,
  clSendPlayerColors,
} from "./player_colors.ts";
import {
  Beam,
  cl,
  CL_INITIAL_ENTITIES,
  clBeams,
  clDlights,
  clEfrags,
  clEnsureEntities,
  clEntities,
  clLightstyle,
  cls,
  clStaticEntities,
  clTempEntities,
  clVisedicts,
  LightStyle,
  MAX_BEAMS,
  MAX_CL_LIGHTSTYLES,
  MAX_EFRAGS,
  MAX_TEMP_ENTITIES,
  NUM_CSHIFTS,
  Usercmd,
} from "./session.ts";
import {
  ca_connected,
  ca_dedicated,
  ca_disconnected,
  MAX_DEMOS,
  SIGNONS,
} from "../host/client_port.ts";
import {
  EF_ADDITIVE,
  EF_BLUE,
  EF_GREEN,
  EF_NOMODELFLAGS,
  EF_RED,
  mod_alias,
} from "../sim/model/types.ts";
import {
  LERP_FINISH,
  LERP_MOVESTEP,
  LERP_RESETANIM,
  LERP_RESETANIM2,
  LERP_RESETMOVE,
  MAX_DLIGHTS,
  MAX_EDICTS,
  MAX_SCOREBOARD,
  MAX_VISEDICTS,
} from "../sim/limits.ts";
import {
  DLight,
  Entity,
  EntityState,
  entRestartSyncOnFrame,
  entSyncBaseForModel,
} from "../sim/entity_types.ts";
import { vCalcRoll } from "../sim/view_roll.ts";
import {
  anglemod,
  angleVectors,
  type Vec3Read,
  vectorAdd,
  vectorCopy,
  vectorMA,
} from "../sim/mathlib.ts";
import {
  r_lerpmodels,
  r_lerpmove,
  rRefdef,
  vpn,
} from "../render/frontend/refdef.ts";
import { rRemoveEfrags } from "../render/frontend/efrags.ts";
import { traceLine } from "./view/chase.ts";
import { clParticles } from "./frame.ts";
import { clState, DELTA_NOTRAILS, DELTA_TAKEN } from "./client_state.ts";
import { clAttachEntities } from "./attach.ts";
import {
  clAllocDlight,
  clEntityEmitEffect,
  clEntityTrailEffect,
} from "./slots.ts";
import { cl_download_csprogs } from "./net/csprogs_download.ts";
import { csqcUriAllowF, pr_enable_uriget } from "./csqc/uri.ts";
import {
  cl_nocsqc,
  clCsprogsDownloadFrame,
  clCSQCSignonBegun,
  clCsqcUriFrame,
  clLoadCSProgs,
  clShutdownCSProgs,
} from "./csqc/program.ts";
import { gameClientState } from "../host/game_client.ts";
import {
  cl_forwardspeed,
  cl_shownet,
  freelook,
  lookspring,
  lookstrafe,
} from "./cvars.ts";
import { localServer, localServerDropSpawn } from "../host/local_server.ts";
import { sStopAllSounds } from "../audio/output.ts";
import { cdAudioStop } from "../platform/ports/audio_port.ts";
import {
  vResetEffects,
  vResetPunchAngles,
  vUsePrediction,
} from "./view/view.ts";
import {
  sysFloatTime,
  sysLeaveGameURL,
  sysPageReplaceURL,
  sysPageURL,
} from "../platform/sys.ts";
import {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
  clGetValidSequence,
  clInitPrediction,
  clPredictMove,
  clResetPrediction,
  clServerInStep,
  clSetUpPlayerPrediction,
  clSimorg,
  clSimsmooth,
  clSimvel,
} from "./predict/prediction.ts";
import { clientHostCalls } from "./host_calls.ts";
import { clientEffects } from "./effect_calls.ts";
import { clientScreen } from "./screen_calls.ts";
import {
  cl_alwaysrun,
  cl_anglespeedkey,
  cl_backspeed,
  cl_movespeedkey,
  cl_pitchspeed,
  cl_sidespeed,
  cl_upspeed,
  cl_yawspeed,
  clBaseMove,
  clInitInput,
  clSendMove,
} from "./input.ts";
import { inMove } from "../platform/ports/input_port.ts";
import { key_menu } from "../platform/key_codes.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { keyState } from "../console/keys/key_state.ts";
import { cfg_unbindall } from "../console/keys/keys.ts";

// we need to declare some mouse variables here, because the menu system
// references them even when on a unix system.

// not intended to be set directly; the colours are player_colors.ts's
export const cl_name = new Cvar("_cl_name", "player", true);
// QW's rate, as NetQuake keeps name and color (host/commands/client.ts hostRateF)
export const cl_rate = new Cvar("_cl_rate", String(SV_RATE_DEFAULT), true);

export const cl_nolerp = new Cvar("cl_nolerp", "0");

export const sensitivity = new Cvar(
  "sensitivity",
  "3",
  true,
  false,
  URL_SAFE,
);

export const m_pitch = new Cvar("m_pitch", "0.022", true, false, URL_SAFE);
export const m_yaw = new Cvar("m_yaw", "0.022", true, false, URL_SAFE);
export const m_forward = new Cvar("m_forward", "1", true, false, URL_SAFE);
export const m_side = new Cvar("m_side", "0.8", true, false, URL_SAFE);

/** @see WinQuake/cl_main.c CL_ClearState */
export function clClearState(): void {
  // CSQC_Shutdown and unloading (cl_main.c); Host_ClearMemory does it too
  clShutdownCSProgs();

  clientHostCalls.hostClearMemory();

  // Reset client-side prediction state
  clResetPrediction();
  _peCurSeq = 0;
  _pePrevSeq = 0;
  clLerpReset();

  // wipe the entire cl structure
  // In JS we reset the fields instead of memset
  cl.movemessages = 0;
  clClearStuffText(); // cl.stuffcmdbuf (QuakeSpasm/Ironwail)
  cl.cmd = new Usercmd();
  cl.stats.fill(0);
  cl.statsf.fill(0);
  cl.statss.fill("");
  cl.serverPing = 0;
  cl.serverinfo = "";
  cl.items = 0;
  cl.itemGettime.fill(0);
  cl.faceanimtime = 0;

  for (let i = 0; i < NUM_CSHIFTS; i++) {
    cl.cshifts[i].destcolor[0] = 0;
    cl.cshifts[i].destcolor[1] = 0;
    cl.cshifts[i].destcolor[2] = 0;
    cl.cshifts[i].percent = 0;
    cl.prevCshifts[i].destcolor[0] = 0;
    cl.prevCshifts[i].destcolor[1] = 0;
    cl.prevCshifts[i].destcolor[2] = 0;
    cl.prevCshifts[i].percent = 0;
  }

  cl.mviewangles[0].fill(0);
  cl.mviewangles[1].fill(0);
  cl.viewangles.fill(0);
  cl.setangles.fill(0);
  cl.mvelocity[0].fill(0);
  cl.mvelocity[1].fill(0);
  cl.velocity.fill(0);
  cl.punchangle.fill(0);
  vResetPunchAngles(); //johnfitz -- vPunchangles
  cl.idealpitch = 0;
  cl.pitchvel = 0;
  cl.nodrift = false;
  cl.driftmove = 0;
  cl.laststop = 0;
  cl.viewheight = 0;
  cl.crouch = 0;
  cl.paused = 0;
  cl.onground = false;
  cl.inwater = false;
  cl.intermission = 0;
  cl.completedTime = 0;
  cl.mtime[0] = 0;
  cl.mtime[1] = 0;
  cl.time = 0;
  cl.oldtime = 0;
  cl.zoom = 0;
  cl.zoomdir = 0;
  cl.forceunderwater = false;
  cl.lastReceivedMessage = 0;
  cl.modelPrecache.fill(null);
  cl.soundPrecache.fill(null);
  cl.particlePrecache.length = 0;
  cl.levelname = "";
  cl.viewentity = 0;
  cl.playerentity = 0;
  cl.maxclients = 0;
  cl.gametype = 0;
  cl.protocol = 0;
  cl.worldmodel = null;
  cl.freeEfrags = null;
  cl.numEntities = 0;
  cl.numStatics = 0;
  cl.viewent = new Entity();
  cl.cdtrack = 0;
  cl.looptrack = 0;
  cl.scores = [];

  szClear(cls.message);

  // clear other arrays
  for (let i = 0; i < MAX_EFRAGS; i++) {
    clEfrags[i].leaf = -1;
    clEfrags[i].leafnext = null;
    clEfrags[i].entity = null;
    clEfrags[i].entnext = null;
  }

  // C clears all MAX_EDICTS; here the array drops back to its initial size
  // and grows again on demand (client.ts clEnsureEntities)
  clEntities.length = 0;
  clEnsureEntities(CL_INITIAL_ENTITIES);
  // not in C: an old entity's model would keep the last map in memory
  clStaticEntities.length = 0;
  clVisedicts.fill(null);
  clState.clNumvisedicts = 0;

  for (let i = 0; i < MAX_DLIGHTS; i++) {
    clDlights[i] = new DLight();
  }

  for (let i = 0; i < MAX_CL_LIGHTSTYLES; i++) {
    clLightstyle[i] = new LightStyle();
  }

  for (let i = 0; i < MAX_TEMP_ENTITIES; i++) {
    clTempEntities[i] = new Entity();
  }

  for (let i = 0; i < MAX_BEAMS; i++) {
    clBeams[i] = new Beam();
  }

  // allocate the efrags and chain together into a free list
  cl.freeEfrags = clEfrags[0];
  for (let i = 0; i < MAX_EFRAGS - 1; i++) {
    clEfrags[i].entnext = clEfrags[i + 1];
  }
  clEfrags[MAX_EFRAGS - 1].entnext = null;
}

// Web-only: generation of the latest clEstablishConnection or disconnect. A
// connect from an older one is dropped when it settles.
let clConnectId = 0;

// Web-only: the latest clEstablishConnection hasn't settled
let clConnecting = false;

/**
 * Sends a disconnect message to the server
 * This is also called on hostError, so it shouldn't cause any errors
 * retry (web-only) is a reconnect's own disconnect before it connects again.
 * @see WinQuake/cl_main.c CL_Disconnect
 */
export function clDisconnect(retry = false): void {
  // Web-only: a connect still in flight is no longer wanted
  clConnectId++;
  clConnecting = false;
  clCancelMapWait();
  netSetQuietConnect(false);
  netAbortConnect();

  // web-only: no held plaque callback outlives the connection
  if (clState.clRenderer !== null) {
    clState.clRenderer.session.cancelWarmup();
  }
  // Deviation (Ironwail unloads CSQC in CL_ClearState only): here too, while
  // the connection is still known and before its cvar changes are undone
  clShutdownCSProgs();
  cvarRestoreServerChanges(); // web-only: a remote server's cvars don't stay

  // Deviation (web-only, no C equivalent; see reconnect.ts): tell a lost
  // connection (the transport died, netGetMessage/netSend* flagged the
  // socket) from a deliberate disconnect. A lost one is retried; anything
  // else (the disconnect command, a kick, a new connect, hostError on a live
  // connection) forgets the session so nothing reconnects behind the player.
  const lost = cls.state === ca_connected && cls.demoplayback === false &&
    cls.netcon != null && cls.netcon.lost === true;
  const wasConnected = cls.state === ca_connected;

  // stop sounds (especially looping!)
  sStopAllSounds();
  cdAudioStop(); // QuakeSpasm: the music too

  // if running a local server, shut it down
  if (cls.demoplayback) {
    clStopPlayback();
  } else if (cls.state === ca_connected) {
    if (cls.demorecording) {
      clStopRecording();
    }

    conDPrintf("Sending clc_disconnect\n");
    szClear(cls.message);
    msgWriteByte(cls.message, clc_disconnect);
    netSendUnreliableMessage(cls.netcon, cls.message);
    szClear(cls.message);

    if (cls.netcon != null) {
      netClose(cls.netcon);
      cls.netcon = null;
    }

    cls.state = ca_disconnected;
    if (localServer().active) {
      clientHostCalls.hostShutdownServer(false);
    }
  }

  if (lost === true) {
    // hostError, which a lost connection used to reach, did this: a drop
    // during a map change would otherwise hide the retries behind the
    // loading plaque
    clientScreen.scrEndLoadingPlaque();
    clrConnectionLost();
  } else if (
    wasConnected === true ||
    (retry === false && clrPhase() === "connecting")
  ) {
    // The second case: playdemo, map and the like disconnect while a retry
    // connects
    clrCancel();
  }

  cls.demoplayback = cls.timedemo = false;
  clClearSignons();
  // Deliberate deviation, from QuakeSpasm/Ironwail (cl_main.c
  // CL_Disconnect): drop the intermission and the colour shifts, so the
  // console and menu aren't drawn under a stale intermission or tint.
  cl.intermission = 0;
  vResetEffects();
}

/** @see WinQuake/cl_main.c CL_Disconnect_f */
export function clDisconnectF(): void {
  // web-only: leaving on purpose gives up the place the server held, so the
  // next join of this room is a new player
  const room = clrLastHost();
  if (room !== null) netResumeForget(netResumeRoom(room));
  clDisconnect();
  clrCancel(); // web-only: also covers a retry waiting after a lost connection
  if (localServer().active) {
    clientHostCalls.hostShutdownServer(false);
  }
  localServerDropSpawn();

  sysLeaveGameURL();
}

// clEstablishConnection
//
// Host should be either "local" or a net address to be passed on
// For remote connections, this waits for an async connect.
/** @see WinQuake/cl_main.c CL_EstablishConnection */
export async function clEstablishConnection(
  host: string,
  quiet = false,
): Promise<boolean> {
  if (cls.state === ca_dedicated) {
    return false;
  }

  if (cls.demoplayback) {
    return false;
  }

  clDisconnect(quiet);

  // Web-only: a connect the player asked for replaces any reconnect in
  // progress. quiet is the reconnect's own retry (reconnect.ts): the
  // drivers and this function then skip the menu pages shown on failure.
  if (quiet === false) {
    clrCancel();
    clrRemember(host);
  }
  const connectId = ++clConnectId;
  clConnecting = true;
  netSetQuietConnect(quiet);

  let connectedSock: NetSocket | null = null;

  // Web-only: WinQuake prints nothing here. Every connect passes through, so
  // this is the one place that prints it.
  conPrintf("Connecting to %s...\n", host);

  try {
    // netConnect may return a Promise for async connections
    const result = netConnect(host);
    if (result instanceof Promise) {
      // Async connection with timeout
      // 60-second timeout for connection attempts: longer than the drivers' own
      const CONNECTION_TIMEOUT_MS = 60000;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let timedOut = false;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error("Connection timed out after 60 seconds"));
        }, CONNECTION_TIMEOUT_MS);
      });

      // Web-only: a driver connect that finishes after the timeout gave up
      // on it would leave an open socket nobody reads; close it
      result.then((sock) => {
        if (timedOut === true && sock != null) netClose(sock);
      }, () => {});

      try {
        connectedSock = await Promise.race([result, timeoutPromise]);
      } finally {
        // the Promise executor above runs synchronously, so timer is set
        clearTimeout(timer!);
      }
    } else {
      // Sync connection (loopback)
      connectedSock = result;
    }
  } catch (error) {
    // Web-only: a newer connect or a disconnect gave this one up
    if (connectId !== clConnectId) return false;

    clConnecting = false;
    netSetQuietConnect(false);

    // Connection failed with error
    const message = comErrorMessage(error);
    conPrintf("CL_Connect: %s\n", message || "connection failed");

    if (quiet === true) {
      return false;
    }

    // Return to menu if we should
    if (mShouldReturnOnError()) {
      mConnectionError(
        typeof message === "string" && message !== "" ?
          message :
          "Connection failed",
      );
      keyState.keyDest = key_menu;
    }

    return false;
  }

  // Web-only: a newer connect or a disconnect came while this one waited;
  // drop this one
  if (connectId !== clConnectId) {
    if (connectedSock != null) netClose(connectedSock);
    return false;
  }

  cls.netcon = connectedSock;

  clConnecting = false;
  netSetQuietConnect(false);

  if (cls.netcon === null) {
    conPrintf("CL_Connect: connect failed\n");

    if (quiet === true) {
      return false;
    }

    // Return to menu if we should
    if (mShouldReturnOnError()) {
      mConnectionError("Connection refused");
      keyState.keyDest = key_menu;
    }

    return false;
  }

  conDPrintf("CL_EstablishConnection: connected to %s\n", host);

  // Update browser URL with room ID for sharing
  if (host.includes("?room=")) {
    try {
      const url = new URL(host);
      const roomId = url.searchParams.get("room");
      if (roomId !== null && roomId !== "") {
        sysPageReplaceURL(sysPageURL(roomId));
      }
    } catch {
      // Ignore URL parsing errors
    }
  }

  cls.demonum = -1; // not in the demo loop now
  cls.state = ca_connected;
  clClearSignons(); // need all the signon messages before playing
  // Deviation: a demo's signon leaves its replies here, and C clears them only
  // in the next CL_SendCmd. A map started before that sent them to its server,
  // which took the client for spawned and never sent it the level.
  szClear(cls.message);
  // Not in C: a server writes only PROTOCOL_ICARO, so its stream starts on
  // Icaro's reader whatever a demo left (parse/message.ts clStreamReader)
  clSetProtocol(PROTOCOL_ICARO, 0);

  // Web-only: remember the address for reconnect.ts (remote servers only)
  clrConnected(host);
  return true;
}

/**
 * The typed `reconnect` outside a local game: leave the server, if there is
 * one, and join the last one again, retried as a lost connection is
 * (reconnect.ts). A connect in flight is left to finish: a second one could
 * take a slot of its own on the server.
 * @see Quakespasm-Spiked Quake/host_cmd.c Host_Reconnect_Con_f
 */
export function clReconnect(): void {
  const host = clrLastHost();
  if (host === null) {
    conPrintf("reconnect: no server to join again\n");
    return;
  }
  if (clConnecting === true) {
    conPrintf("reconnect: already connecting to %s\n", host);
    return;
  }

  cls.demonum = -1; // stop demo loop in case this fails
  clrCancel(); // first, so that a connection found dead here isn't retried too
  clDisconnect();
  // The server's own reconnect may have put it up for a level that never came:
  // it would hide the retries, the menu and the error when they give up
  clientScreen.scrEndLoadingPlaque();
  clrReconnect();
}

/**
 * Web-only: a local game is starting, so a lost connection is no longer
 * retried, neither a retry that waits nor one in flight. The local server isn't
 * active until its Worker has loaded the map, and a retry in that time would
 * take the client from it. A connection that is up is left alone: it goes only
 * once the map is here (clDisconnect).
 */
export function clCancelReconnect(): void {
  if (clrPhase() === "idle") return;
  if (clrPhase() === "connecting") clDisconnect();
  clrCancel();
}

/**
 * An svc_signonnum has been received, perform a client side setup
 * @see WinQuake/cl_main.c CL_SignonReply
 */
export function clSignonReply(): void {
  conDPrintf("CL_SignonReply: %i\n", cls.signon);

  switch (cls.signon) {
    case 1:
      clLoadCSProgs(); // host.c, before prespawn is sent
      msgWriteByte(cls.message, clc_stringcmd);
      msgWriteString(cls.message, "prespawn");
      break;

    case 2:
      msgWriteByte(cls.message, clc_stringcmd);
      msgWriteString(cls.message, 'name "' + cl_name.string + '"\n');

      msgWriteByte(cls.message, clc_stringcmd);
      // Quakespasm-Spiked sends (int) of topcolor's and bottomcolor's values.
      // Deviation: they are read in decimal, as `color`, the menu and the
      // server read them, where QSS's atof reads `0x5` as 5 here only.
      clClearPlayerColors();
      msgWriteString(
        cls.message,
        "color " + colorValue(cl_topcolor.string) + " " +
          colorValue(cl_bottomcolor.string) + "\n",
      );

      // Not in C: QW sends rate in the userinfo. Only an Icaro server has the
      // command.
      if (cl.protocol === PROTOCOL_ICARO) {
        msgWriteByte(cls.message, clc_stringcmd);
        msgWriteString(cls.message, "rate " + (cl_rate.value | 0) + "\n");
      }

      msgWriteByte(cls.message, clc_stringcmd);
      msgWriteString(cls.message, "spawn " + cls.spawnparms);
      break;

    case 3:
      msgWriteByte(cls.message, clc_stringcmd);
      msgWriteString(cls.message, "begin");
      clCSQCSignonBegun(); // the program's held cmd lines go after it
      // Cache_Report();  // print remaining memory
      break;

    case 4:
      // web-only: wait (briefly) for the level's shaders to compile; with
      // no renderer there is nothing to compile
      if (clState.clRenderer !== null) {
        clState.clRenderer.session.whenWarm(clientScreen.scrEndLoadingPlaque); // allow normal screen updates
      } else {
        clientScreen.scrEndLoadingPlaque();
      }
      break;
  }
}

/**
 * Called to play the next demo in the demo loop
 * @see WinQuake/cl_main.c CL_NextDemo
 */
export function clNextDemo(): void {
  if (cls.demonum === -1) {
    return; // don't play demos
  }

  clientScreen.scrBeginLoadingPlaque();

  if (!cls.demos[cls.demonum] || cls.demonum === MAX_DEMOS) {
    cls.demonum = 0;
    if (!cls.demos[cls.demonum]) {
      conPrintf("No demos listed with startdemos\n");
      cls.demonum = -1;
      return;
    }
  }

  cbufInsertText("playdemo " + cls.demos[cls.demonum] + "\n");
  cls.demonum++;
}

/** @see WinQuake/cl_main.c CL_PrintEntities_f */
function clPrintEntitiesF() {
  for (let i = 0; i < cl.numEntities; i++) {
    const ent = clEntities[i];
    conPrintf("%3i:", i);
    // undefined too: a model index past cl.modelPrecache, as a bad message sends
    if (ent.model === null || ent.model === undefined) {
      conPrintf("EMPTY\n");
      continue;
    }

    conPrintf(
      "%s:%2i  (%5.1f,%5.1f,%5.1f) [%5.1f %5.1f %5.1f]\n",
      ent.model.name,
      ent.frame,
      ent.origin[0],
      ent.origin[1],
      ent.origin[2],
      ent.angles[0],
      ent.angles[1],
      ent.angles[2],
    );
  }
}

/**
 * The coloured glows, shared by the three places this port links entities.
 * `EF_BLUE` (64) and `EF_RED` (128) are one dim light in that colour, from
 * Quakespasm-Spiked: Icaro's server sends the 2021 rerelease's quad and pent
 * so. Bits 16 and 32 are the rerelease's own, from Ironwail, for other
 * engines' demos; their bit 64 (candle, no light in Ironwail) reads as blue.
 * Each takes the entity's light slot, so it replaces a dim light.
 * @see Quakespasm-Spiked Quake/cl_main.c CL_RelinkEntities
 * @see Ironwail Quake/cl_main.c CL_RelinkEntities
 */
export function clColorEffectLights(
  effects: number,
  key: number,
  origin: Float32Array,
): void {
  if ((effects & (EF_BLUE | EF_RED | EF_GREEN)) !== 0) {
    const dl = clAllocDlight(key);
    vectorCopy(origin, dl.origin);
    dl.radius = 200 + (Math.random() * 32 | 0);
    dl.die = cl.time + 0.001;
    dl.color[0] = (effects & EF_RED) !== 0 ? 1 : 0;
    dl.color[1] = (effects & EF_GREEN) !== 0 ? 1 : 0;
    dl.color[2] = (effects & EF_BLUE) !== 0 ? 1 : 0;
  }

  // Icaro's own server sends the rerelease's lights as blue and red, and bit
  // 32 is EF_ADDITIVE (entity_types.ts additive); these are other engines'
  if (cl.protocol === PROTOCOL_ICARO) return;

  if (effects & 0x0010) { // EF_QEX_QUADLIGHT
    const dl = clAllocDlight(key);
    vectorCopy(origin, dl.origin);
    dl.radius = 200 + (Math.random() * 32 | 0);
    dl.die = cl.time + 0.001;
    dl.color[0] = 0.25;
    dl.color[1] = 0.25;
    dl.color[2] = 1.0;
  }

  if (effects & 0x0020) { // EF_QEX_PENTALIGHT
    const dl = clAllocDlight(key);
    vectorCopy(origin, dl.origin);
    dl.radius = 200 + (Math.random() * 32 | 0);
    dl.die = cl.time + 0.001;
    dl.color[0] = 1.0;
    dl.color[1] = 0.25;
    dl.color[2] = 0.25;
  }
}

const _elFv = new Float32Array(3);
const _elRv = new Float32Array(3);
const _elUv = new Float32Array(3);

/**
 * An entity's effect lights, in NetQuake's order: the muzzle flash, the
 * bright light, the dim light, then the coloured glows. Each takes the
 * entity's light slot, so the last one set wins: a dim light over a bright
 * one, and either over the muzzle flash (whose no-lerp still applies).
 *
 * The packet and player loops use it too. Their entities come from a
 * NetQuake server running NetQuake progs, which set `EF_MUZZLEFLASH`; QW's
 * CL_LinkPacketEntities and CL_LinkPlayers have no such bit (QW sends
 * svc_muzzleflash, QW/client/cl_parse.c CL_MuzzleFlash) and light only one
 * of bright and dim, for 0.1s, so they give no order to keep.
 * @see WinQuake/cl_main.c CL_RelinkEntities
 * @see Ironwail Quake/cl_main.c CL_RelinkEntities
 */
function clEffectLights(
  effects: number,
  key: number,
  origin: Float32Array,
  angles: Float32Array,
): void {
  if ((effects & 0x0002) !== 0) { // EF_MUZZLEFLASH
    const dl = clAllocDlight(key);
    vectorCopy(origin, dl.origin);
    dl.origin[2] += 16;
    angleVectors(angles, _elFv, _elRv, _elUv);
    vectorMA(dl.origin, 18, _elFv, dl.origin);
    dl.radius = 200 + (Math.random() * 32 | 0);
    dl.minlight = 32;
    dl.die = cl.time + 0.1;

    //johnfitz -- assume muzzle flash accompanied by muzzle flare, which looks bad when lerped
    if (r_lerpmodels.value !== 2) {
      clNoLerpMuzzleFlash(key);
    }
  }

  if ((effects & 0x0004) !== 0) { // EF_BRIGHTLIGHT
    const dl = clAllocDlight(key);
    vectorCopy(origin, dl.origin);
    dl.origin[2] += 16;
    dl.radius = 400 + (Math.random() * 32 | 0);
    dl.die = cl.time + 0.001;
  }

  if ((effects & 0x0008) !== 0) { // EF_DIMLIGHT
    const dl = clAllocDlight(key);
    vectorCopy(origin, dl.origin);
    dl.radius = 200 + (Math.random() * 32 | 0);
    dl.die = cl.time + 0.001;
  }

  clColorEffectLights(effects, key, origin);
}

/** @see WinQuake/cl_main.c CL_DecayLights */
export function clDecayLights(): void {
  const time = cl.time - cl.oldtime;

  for (let i = 0; i < MAX_DLIGHTS; i++) {
    const dl = clDlights[i];
    if (dl.die < cl.time || dl.radius <= 0) {
      continue;
    }

    dl.radius -= time * dl.decay;
    if (dl.radius < 0) {
      dl.radius = 0;
    }
  }
}

/**
 * Determines the fraction between the last two messages that the objects
 * should be put at.
 * @see WinQuake/cl_main.c CL_LerpPoint
 */
export function clLerpPoint(): number {
  let f = cl.mtime[0] - cl.mtime[1];

  // Deliberate deviation from QuakeSpasm/Ironwail: the local server is in a
  // Worker and doesn't tick inside this frame, so its entities lerp as a
  // remote one's do.
  if (f === 0 || cls.timedemo) {
    cl.time = cl.mtime[0];
    return 1;
  }

  if (f > 0.1) {
    // dropped packet, or start of demo
    cl.mtime[1] = cl.mtime[0] - 0.1;
    f = 0.1;
  }

  let frac = (cl.time - cl.mtime[1]) / f;

  if (frac < 0) {
    if (frac < -0.01) {
      cl.time = cl.mtime[1];
    }

    frac = 0;
  } else if (frac > 1) {
    if (frac > 1.01) {
      cl.time = cl.mtime[0];
    }

    frac = 1;
  }

  // Ironwail, QuakeSpasm (johnfitz -- better nolerp behavior): cl_nolerp
  // only turns off the interpolation. WinQuake returned before the clock
  // was kept near mtime[0], so a demo then read one message a frame.
  if (cl_nolerp.value !== 0) {
    return 1;
  }

  return frac;
}

/**
 * QS cl_main.c CL_RelinkEntities (EF_MUZZLEFLASH): no lerping for two
 * frames, on the gun when it is the view entity's flash. Shared by the NQ
 * relink and the QW player and packet-entity paths.
 */
export function clNoLerpMuzzleFlash(num: number): void {
  if (num === cl.viewentity) {
    cl.viewent.lerpflags |= LERP_RESETANIM | LERP_RESETANIM2; //no lerping for two frames
  } else {
    clEntities[num].lerpflags |= LERP_RESETANIM | LERP_RESETANIM2; //no lerping for two frames
  }
}

// clLinkPacketEntities
//
// Links non-player entities from QW-style packetEntities into the
// visible entity list. Handles effects, dynamic lights, and particle trails.
// Ported from: QW/client/cl_ents.c

// Cached vectors for clLinkPacketEntities (avoid per-frame allocations)
/** A model's trail: the loaded effect of this name, else id's particles */
function trail(
  name: string,
  type: number,
  key: number,
  start: Float32Array,
  end: Float32Array,
): void {
  const drawn = clientEffects.pscriptTrail(
    cl.worldmodel,
    name,
    key,
    start,
    end,
    cl.time - cl.oldtime,
    cl.time,
  );
  if (!drawn) clParticles.rocketTrail(start, end, type);
}

/**
 * The trail `r_trail` gives the entity's model; false draws id's
 * @see Quakespasm-Spiked Quake/cl_main.c CL_RelinkEntities
 */
function modelTrail(
  model: string,
  key: number,
  start: Float32Array,
  end: Float32Array,
): boolean {
  const name = clientEffects.pscriptModelEffects(model)?.trail;
  if (name === undefined || name === null) return false;
  const frametime = cl.time - cl.oldtime;
  return clientEffects.pscriptTrail(
    cl.worldmodel,
    name,
    key,
    start,
    end,
    frametime,
    cl.time,
  );
}

const _emitAngles = new Float32Array(3);
const _emitDir = new Float32Array(3);
const _emitRight = new Float32Array(3);
const _emitUp = new Float32Array(3);

/**
 * An entity's own trail effect, drawn in place of its model's trail and light
 * @see Quakespasm-Spiked Quake/cl_main.c CL_RelinkEntities
 */
function ownTrail(
  effect: number,
  key: number,
  start: Float32Array,
  end: Float32Array,
): void {
  const name = cl.particlePrecache[effect];
  if (name === undefined) return;
  const frametime = cl.time - cl.oldtime;
  clientEffects.pscriptTrail(
    cl.worldmodel,
    name,
    key,
    start,
    end,
    frametime,
    cl.time,
  );
}

/**
 * Emits the effect of this name along the way the entity faces, else down
 * from it. As in QSS, an entity without a model emits nothing (FTEQW's would).
 * @see Quakespasm-Spiked Quake/cl_main.c CL_RelinkEntities
 */
function emitAlong(
  name: string,
  key: number,
  ent: Entity,
  forwards: boolean,
): boolean {
  _emitAngles.set(ent.angles);
  angleVectors(_emitAngles, _emitDir, _emitRight, _emitUp);
  if (!forwards) {
    for (let i = 0; i < 3; i++) _emitDir[i] = -_emitUp[i];
  } else if (ent.model!.type === mod_alias) {
    _emitDir[2] *= -1; // C: "vanilla bug"
  }
  return clientEffects.pscriptEmit(
    cl.worldmodel,
    name,
    key,
    ent.origin,
    _emitDir,
    Math.min(Math.max(cl.time - cl.oldtime, 0), 0.1),
    cl.time,
  );
}

/** An entity's own emit effect */
function emit(effect: number, key: number, ent: Entity): void {
  const name = cl.particlePrecache[effect];
  if (name !== undefined) emitAlong(name, key, ent, true);
}

/**
 * The emit effect `r_effect` gives the entity's model. True when it stands in
 * for the model.
 */
function modelEmit(key: number, ent: Entity): boolean {
  const effects = clientEffects.pscriptModelEffects(ent.model!.name);
  if (effects === undefined || effects.emit === null) return false;
  return emitAlong(effects.emit, key, ent, effects.forwards) &&
    effects.replace;
}

/**
 * Static entities emit while the last frame showed them.
 * @see Quakespasm-Spiked Quake/gl_refrag.c R_StoreEfrags
 */
function clEmitStatics(): void {
  const renderer = clState.clRenderer;
  if (renderer === null) return;
  const frame = renderer.feedback.rFrameCount;
  for (let i = 0; i < cl.numStatics; i++) {
    const ent = clStaticEntities[i];
    if (ent.model === null || ent.visframe !== frame) continue;
    ent.replacedByEffect = false;
    if (ent.emiteffectnum !== 0) emit(ent.emiteffectnum, MAX_EDICTS + i, ent);
    else ent.replacedByEffect = modelEmit(MAX_EDICTS + i, ent);
  }
}

const _peOldorg = new Float32Array(3);
const _peDelta = new Float32Array(3);

/**
 * QuakeSpasm cl_parse.c CL_ParseUpdate's U_LERPFINISH branch, for the
 * entities PROTOCOL_ICARO links from packet entities and playerinfo
 * (PE_LERPFINISH, entity_ext.ts). The 15, 666 and 999 paths set the
 * flag as they parse, so only these two callers may clear it.
 */
function clSetLerpFinish(ent: Entity, num: number): void {
  const finish = clEntityLerpFinish(num);
  if (finish !== 0) {
    ent.lerpfinish = finish;
    ent.lerpflags |= LERP_FINISH;
  } else {
    ent.lerpflags &= ~LERP_FINISH;
  }
}

// Server sequence of the packet linked last, and of the one before it
let _peCurSeq = 0;
let _pePrevSeq = 0;

// The entity being linked, and its states either side of the render time
const _peState = new EntityState();
const _peTo = new EntityState();
const _peFrom = new EntityState();

/**
 * The entity numbered num in a packet (sorted by number), loaded into out, or
 * null
 */
function clFindPacketEntity(
  pack: PacketEntities,
  num: number,
  out: EntityState,
): EntityState | null {
  let lo = 0;
  let hi = pack.numEntities - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const n = pack.number[mid];
    if (n === num) return pack.load(mid, out);
    if (n < num) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/** A snapshot's packet entities, if they are still the ones parsed for it */
function clLerpPacket(seq: number): PacketEntities | null {
  if (seq < 0) return null;
  const eframe = clGetEntityFrame(seq);
  if (eframe.invalid || eframe.serverSequence !== seq) return null;
  return eframe.packetEntities;
}

/** The highest slot holding a model after the last sweep, and in this link */
let _peHigh = 0;
let _peLinkHigh = 0;

/**
 * The QW path's half of CL_RelinkEntities' loop over the slots above the
 * players: empty the slots whose entity was not in the newest packet, which
 * clLinkPacketEntities has just linked the others from.
 * @see WinQuake/cl_main.c CL_RelinkEntities
 */
function clEmptyGoneEntities(): void {
  // Packet parsing doesn't raise cl.numEntities for missiles and gibs, so go
  // as far as the highest slot that holds, or has just been given, a model
  let last = Math.max(cl.numEntities - 1, _peHigh, _peLinkHigh);
  if (last >= clEntities.length) last = clEntities.length - 1;
  _peHigh = 0;
  for (let i = cl.maxclients + 1; i <= last; i++) {
    const ent = clEntities[i];
    if (ent.model == null) {
      if (ent.forcelink) rRemoveEfrags(ent); // just became empty
    } else if (ent.msgtime !== cl.mtime[0]) {
      // a slot that comes back resets its lerp in clLinkPacketEntities
      ent.model = null;
    } else {
      _peHigh = i;
    }
  }
}

/** @see QW/client/cl_ents.c CL_LinkPacketEntities */
function clLinkPacketEntities(frac: number): boolean {
  const seq = clGetServerSequence();
  if (clGetValidSequence() === 0) {
    return false;
  }

  const eframe = clGetEntityFrame(seq);
  if (eframe.invalid) {
    return false;
  }

  const pack = eframe.packetEntities;
  _peLinkHigh = 0;
  const autorotate = anglemod(100 * cl.time);

  // remember which packet came before this one (for clLinkPacketEntities'
  // "was it in the last packet" check)
  if (seq !== _peCurSeq) {
    _pePrevSeq = _peCurSeq;
    _peCurSeq = seq;
  }

  // at lerp.ts's render time, between the snapshots each side of it
  const toPack = clLerpPacket(clLerpToSequence());
  const fromPack = toPack === null ? null : clLerpPacket(clLerpFromSequence());
  const lerpFrac = clLerpFrac();

  for (let pnum = 0; pnum < pack.numEntities; pnum++) {
    // if set to invisible, skip
    if (pack.modelindex[pnum] === 0) {
      continue;
    }
    const s1 = pack.load(pnum, _peState);

    // not yet there at the render time
    let lerpTo: EntityState | null = null;
    let lerpFrom: EntityState | null = null;
    if (toPack !== null) {
      lerpTo = clFindPacketEntity(toPack, s1.number, _peTo);
      if (lerpTo === null) {
        continue;
      }
      lerpFrom = fromPack === null || fromPack === toPack ?
        null :
        clFindPacketEntity(fromPack, s1.number, _peFrom);
    }

    // create a new entity
    if (clState.clNumvisedicts >= MAX_VISEDICTS) {
      break; // object list is full
    }

    // Use the clEntities entry directly for rendering (it has the Three.js mesh cache)
    const ent = clEntities[s1.number];

    if (s1.number > _peLinkHigh) _peLinkHigh = s1.number;

    // Update entity fields from packet entity state
    const model = cl.modelPrecache[s1.modelindex] ?? null;

    if (model !== ent.model) {
      // QS sets LERP_RESETANIM at a model change. A slot that was empty
      // or absent from the last packet resets below.
      if (ent.model !== null) ent.lerpflags |= LERP_RESETANIM;
      ent.model = model;
      if (model != null) ent.syncbase = entSyncBaseForModel(model, cl.time);
    }

    if (ent.frame !== s1.frame) {
      ent.frame = s1.frame;
      entRestartSyncOnFrame(ent, cl.time);
    }
    ent.skinnum = s1.skin;
    ent.effects = s1.effects;
    ent.additive = cl.protocol === PROTOCOL_ICARO &&
      (s1.effects & EF_ADDITIVE) !== 0;
    ent.alpha = s1.alpha; //johnfitz -- alpha
    ent.scale = clEntityScale(s1.number); // PE_SCALE (entity_ext.ts)
    ent.colormod = s1.colormod; // PE_COLORMOD
    // PE_TAGINFO, from the snapshot the origin below comes from: a world
    // position and an offset are not to be mixed up
    const tagSrc: EntityState = lerpTo !== null ? lerpTo : s1;
    const tagChanged = ent.tagEntity !== tagSrc.tagEntity ||
      ent.tagIndex !== tagSrc.tagIndex;
    ent.tagEntity = tagSrc.tagEntity;
    ent.tagIndex = tagSrc.tagIndex;
    // attached, detached or moved to another parent: no slide (r_lerpmove)
    // from the old place to the new, whose origins the tag change makes equal
    if (tagChanged) ent.lerpflags |= LERP_RESETMOVE;
    if (tagSrc.tagEntity === 0) ent.eflags = 0; // clAttachEntities sets it
    clSetLerpFinish(ent, s1.number);

    // set colormap
    ent.colormap = s1.colormap > 0 && s1.colormap <= cl.maxclients ?
      s1.colormap :
      0;

    // Save previous origin for trails
    vectorCopy(ent.origin, _peOldorg);

    // Interpolation: track per-entity server positions using msg_origins
    // similar to the NQ-style entity interpolation in clRelinkEntities.
    // Update msg_origins only when new server data arrives (sequence changed).
    //
    // An entity that was not in the previous packet has nothing to lerp
    // from (cl_parse.c CL_ParseUpdate: ent->msgtime != cl.mtime[1] means
    // forcelink), so snap it: this covers slots re-entering the PVS and
    // slots reused by a new entity.
    let snapped = false;
    if (
      ent._lastPESeq !== seq &&
      (ent._lastPESeq === 0 || ent._lastPESeq !== _pePrevSeq)
    ) {
      // First appearance or absent from the previous packet — snap to current
      vectorCopy(s1.origin, ent.msgOrigins[0]);
      vectorCopy(s1.origin, ent.msgOrigins[1]);
      vectorCopy(s1.angles, ent.msgAngles[0]);
      vectorCopy(s1.angles, ent.msgAngles[1]);
      ent._lastPESeq = seq;

      // no trail from the stale position either: from where it is first
      // drawn, once the origin is lerped below
      snapped = true;

      // nor a lerp (QS cl_main.c CL_RelinkEntities: an entity that
      // leaves the packet gets LERP_RESETMOVE|LERP_RESETANIM)
      ent.lerpflags |= LERP_RESETMOVE | LERP_RESETANIM;
    } else if (ent._lastPESeq !== seq) {
      // QS cl_parse.c CL_ParseUpdate: more than 0.2 seconds since the
      // last update (most entities think every 0.1 sec), so a lerp
      // would start from the wrong frame. ent.msgtime is the time of
      // the last packet this entity was linked from.
      if (ent.msgtime + 0.2 < cl.mtime[0]) {
        ent.lerpflags |= LERP_RESETANIM;
      }

      // New server data — shift old position and store new
      vectorCopy(ent.msgOrigins[0], ent.msgOrigins[1]);
      vectorCopy(s1.origin, ent.msgOrigins[0]);
      vectorCopy(ent.msgAngles[0], ent.msgAngles[1]);
      vectorCopy(s1.angles, ent.msgAngles[0]);
      if (tagChanged) {
        // attached or detached: nothing to lerp between an offset and a place
        vectorCopy(s1.origin, ent.msgOrigins[1]);
        vectorCopy(s1.angles, ent.msgAngles[1]);
      }
      ent._lastPESeq = seq;
    }

    // MOVETYPE_STEP monsters snap to each update, as NQ's U_NOLERP
    // (cl_parse.c sets forcelink) does: "don't mess up the step animation".
    // r_lerpmove then slides them there (QS's U_STEP sets LERP_MOVESTEP).
    let lerp = frac;
    if ((s1.solid & PS_NOLERP) !== 0) {
      lerp = 1;
      ent.lerpflags |= LERP_MOVESTEP;
    } else {
      ent.lerpflags &= ~LERP_MOVESTEP;
    }

    // the two states lerped between: the render time's snapshots, or
    // msg_origins (the last two linked) for clLerpPoint's frac
    let fromOrigin: Vec3Read = ent.msgOrigins[1];
    let toOrigin: Vec3Read = ent.msgOrigins[0];
    let fromAngles: Vec3Read = ent.msgAngles[1];
    let toAngles: Vec3Read = ent.msgAngles[0];
    if (lerpTo !== null) {
      toOrigin = lerpTo.origin;
      toAngles = lerpTo.angles;
      if (
        lerpFrom === null || lerpFrom.tagEntity !== lerpTo.tagEntity ||
        lerpFrom.tagIndex !== lerpTo.tagIndex
      ) {
        fromOrigin = toOrigin;
        fromAngles = toAngles;
      } else {
        fromOrigin = lerpFrom.origin;
        fromAngles = lerpFrom.angles;
      }
      if ((s1.solid & PS_NOLERP) === 0) lerp = lerpFrac;
    }

    // EF_NOMODELFLAGS: the model's own flags (spin, trails) are ignored
    const mflags = model != null && (s1.effects & EF_NOMODELFLAGS) === 0 ?
      model.flags :
      0;
    // rotate binary objects locally
    if (model != null && (mflags & 0x0008)) { // EF_ROTATE
      ent.angles[0] = 0;
      ent.angles[1] = autorotate;
      ent.angles[2] = 0;
    } else {
      // Interpolate angles with short-path wrapping
      const f = lerp;
      for (let i = 0; i < 3; i++) {
        let d = toAngles[i] - fromAngles[i];
        if (d > 180) {
          d -= 360;
        } else if (d < -180) {
          d += 360;
        }
        ent.angles[i] = fromAngles[i] + f * d;
      }
    }

    // Interpolate origin with teleport detection
    {
      let f = lerp;
      for (let i = 0; i < 3; i++) {
        _peDelta[i] = toOrigin[i] - fromOrigin[i];
        if (_peDelta[i] > 100 || _peDelta[i] < -100) {
          f = 1; // assume a teleportation, not a motion
          ent.lerpflags |= LERP_RESETMOVE; //johnfitz -- don't lerp teleports
        }
      }

      for (let i = 0; i < 3; i++) {
        ent.origin[i] = fromOrigin[i] + f * _peDelta[i];
      }
    }

    if (snapped) vectorCopy(ent.origin, _peOldorg);

    // Mark as updated this frame
    ent.msgtime = cl.mtime[0];

    // spawn light flashes at the origin the model is drawn at (lerped to the
    // render time, not the newest snapshot's), whether or not it has a model
    if ((s1.effects & 0x0001) !== 0 && tagSrc.tagEntity === 0) { // EF_BRIGHTFIELD
      clParticles.entityParticles(ent);
    }

    // the program's deltalisten listener draws it instead (delta.ts): before
    // the lights, which it gets none of, and it keeps the model's trail
    const delta = clState.csqcDeltaUpdate !== null ?
      clState.csqcDeltaUpdate(ent, s1.number) :
      0;
    const taken = (delta & DELTA_TAKEN) !== 0;
    // an attached entity's light and trail are at the place clAttachEntities
    // gives it, not at its offset
    if (!taken && tagSrc.tagEntity === 0) {
      clEffectLights(s1.effects, s1.number, ent.origin, s1.angles);
    }

    // particle trails
    const trailEffect = clEntityTrailEffect(s1.number);
    if (
      model != null && tagSrc.tagEntity === 0 &&
      (delta & DELTA_NOTRAILS) === 0 &&
      (mflags !== 0 || trailEffect !== 0 ||
        clientEffects.pscriptModelEffects(model.name) !== undefined)
    ) {
      // Check for large position delta (teleport)
      let skipTrail = false;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(_peOldorg[i] - ent.origin[i]) > 128) {
          vectorCopy(ent.origin, _peOldorg);
          skipTrail = true;
          break;
        }
      }

      if (!skipTrail) {
        if (trailEffect !== 0) {
          ownTrail(trailEffect, s1.number, _peOldorg, ent.origin);
        } else if (
          modelTrail(model.name, s1.number, _peOldorg, ent.origin)
        ) {
          // drawn in place of id's
        } else if (mflags & 0x01) { // EF_ROCKET
          trail("tr_rocket", 0, s1.number, _peOldorg, ent.origin);
          if (!taken) {
            const dl = clAllocDlight(s1.number);
            vectorCopy(ent.origin, dl.origin);
            dl.radius = 200;
            dl.die = cl.time + 0.01;
          }
        } else if (mflags & 0x02) { // EF_GRENADE
          trail("tr_grenade", 1, s1.number, _peOldorg, ent.origin);
        } else if (mflags & 0x04) { // EF_GIB
          trail("tr_blood", 2, s1.number, _peOldorg, ent.origin);
        } else if (mflags & 0x10) { // EF_TRACER
          trail("tr_wizspike", 3, s1.number, _peOldorg, ent.origin);
        } else if (mflags & 0x20) { // EF_ZOMGIB
          trail("tr_slightblood", 4, s1.number, _peOldorg, ent.origin);
        } else if (mflags & 0x40) { // EF_TRACER2
          trail("tr_knightspike", 5, s1.number, _peOldorg, ent.origin);
        } else if (mflags & 0x80) { // EF_TRACER3
          trail("tr_vorespike", 6, s1.number, _peOldorg, ent.origin);
        }
      }
    }

    ent.forcelink = false;
    if (taken) continue;

    // an attached entity's emit effects are at its place (clAttachedEffects)
    const emitEffect = clEntityEmitEffect(s1.number);
    if (model != null && tagSrc.tagEntity === 0) {
      if (emitEffect !== 0) emit(emitEffect, s1.number, ent);
      else if (modelEmit(s1.number, ent)) continue;
    }

    // the camera's own entity, which svc_setview may point at a packet entity
    // (cl_main.c CL_RelinkEntities: i == cl.viewentity && !chase_active)
    if (
      s1.number === cl.viewentity && cvarVariableValue("chase_active") === 0
    ) {
      continue;
    }

    clVisedicts[clState.clNumvisedicts] = ent;
    clState.clNumvisedicts++;
  }
  return true;
}

// clLinkPlayers
//
// Create visible entities in the correct position
// for all current players. Ported from QW cl_ents.c.

// Cached vectors for clLinkPlayers (avoid per-frame allocations)
const _lpAngles = new Float32Array(3);
/** Where each player was last frame, for its trail effect */
const _lpTrailOrg = Array.from(
  { length: MAX_SCOREBOARD },
  () => new Float32Array(3),
);

/** A player's own trail and emit effects, as clLinkPacketEntities draws */
function clPlayerEffects(num: number, ent: Entity, noTrail: boolean): void {
  const old = _lpTrailOrg[num - 1];
  const trailEffect = clEntityTrailEffect(num);
  if (
    noTrail === false && trailEffect !== 0 &&
    Math.abs(old[0] - ent.origin[0]) <= 128 &&
    Math.abs(old[1] - ent.origin[1]) <= 128 &&
    Math.abs(old[2] - ent.origin[2]) <= 128
  ) {
    ownTrail(trailEffect, num, old, ent.origin);
  }
  old.set(ent.origin);
  const emitEffect = clEntityEmitEffect(num);
  if (emitEffect !== 0) emit(emitEffect, num, ent);
}

/**
 * WinQuake/Ironwail CL_RelinkEntities lerp the view entity like any other
 * (this port's local server and demos send players in svc_playerinfo, so it
 * is done here): with a local server under renderer/network isolation, or in
 * a demo, frames drawn between two messages move the camera between their
 * origins. A local server's frac is 1 in WinQuake's single loop, which leaves
 * the newest server origin. A move over 100 units on an axis is a teleport,
 * as in clRelinkEntities.
 */
function clLerpViewOrigin(ent: Entity, frac: number): void {
  let f = frac;
  for (let j = 0; j < 3; j++) {
    const d = ent.msgOrigins[0][j] - ent.msgOrigins[1][j];
    if (d > 100 || d < -100) f = 1;
  }
  for (let j = 0; j < 3; j++) {
    ent.origin[j] = ent.msgOrigins[1][j] +
      f * (ent.msgOrigins[0][j] - ent.msgOrigins[1][j]);
  }
}

/**
 * The roll of a view entity that has no player state to take it from: from the
 * server's velocity as the view itself takes it (view.ts vCalcRefdef) when it
 * is the local player (`follow`), else none.
 * @see QW/client/cl_ents.c CL_LinkPlayers
 */
function clViewEntityRoll(ent: Entity, follow: boolean): void {
  // a camera on another player who has nothing to lean with: level, not the
  // last lean, which vCalcViewRoll reads with the local player's velocity
  if (follow === false) {
    ent.angles[2] = 0;
    return;
  }
  _lpAngles[0] = -cl.viewangles[0] / 3;
  _lpAngles[1] = cl.viewangles[1];
  _lpAngles[2] = 0;
  ent.angles[2] = vCalcRoll(_lpAngles, cl.velocity) * 4;
}

/** @see QW/client/cl_ents.c CL_LinkPlayers */
function clLinkPlayers(frac: number): void {
  const usePrediction = vUsePrediction();
  const chase = cvarVariableValue("chase_active") !== 0;

  for (let j = 0; j < cl.maxclients; j++) {
    const isView = j + 1 === cl.viewentity;
    // the local player, whom a camera (svc_setview) may not be
    const isLocal = j + 1 === cl.playerentity;

    // Use the clEntities entry for this player slot so Three.js mesh caching works
    const ent = clEntities[j + 1];

    const pplayer = clGetPredictedPlayer(j);
    if (pplayer == null) {
      // nothing for rMirror to draw, nor for an attached entity to follow
      ent.model = null;
      if (isView) {
        // a player QuakeC has given no model (an observer) still leans
        clViewEntityRoll(ent, isLocal && usePrediction === false);
      }
      ent.lerpflags |= LERP_RESETMOVE | LERP_RESETANIM; //johnfitz -- reset the lerp when it comes back
      continue;
    }

    // clSetUpPlayerPrediction gives the local player clSimorg, which is
    // only valid while clPredictMove runs. Otherwise (clServerInStep, demo
    // playback, a camera elsewhere) clSetPlayerInfo has already put the
    // server origin on the local player's entity, which is what vCalcRefdef
    // uses when it is the view too.
    if (isLocal && usePrediction === false) {
      clLerpViewOrigin(ent, frac);
    }
    const origin = (isLocal && usePrediction === false) ?
      ent.origin :
      pplayer.origin;

    // entity angles, as the NQ server works them out for players
    // (svClientThink: pitch is 1/3 of the view pitch).
    // The local player's command is never sent back, so use the view angles.
    if (isLocal) {
      _lpAngles[0] = -cl.viewangles[0] / 3;
      _lpAngles[1] = cl.viewangles[1];
      _lpAngles[2] = 0;
    } else {
      _lpAngles[0] = -pplayer.angles[0] / 3;
      _lpAngles[1] = pplayer.angles[1];
      _lpAngles[2] = 0;
    }
    // lean into a strafe (the NQ server's roll isn't in svc_playerinfo). As
    // QW's CL_LinkPlayers does, also for a dead player: WinQuake's server
    // leaves the roll at 0 at health <= 0, QW's client doesn't.
    _lpAngles[2] = vCalcRoll(_lpAngles, pplayer.velocity) * 4;

    // spawn light flashes, even ones coming from invisible objects
    // (WinQuake cl_main.c CL_RelinkEntities, which does this for every
    // entity including cl.viewentity). A player with a model has them after
    // the program's deltalisten listener has been offered it, below.
    if (pplayer.modelindex <= 0) {
      clEffectLights(pplayer.effects, j + 1, origin, _lpAngles);
      ent.model = null;
      if (isView) {
        clViewEntityRoll(ent, isLocal && usePrediction === false);
      }
      ent.lerpflags |= LERP_RESETMOVE | LERP_RESETANIM; //johnfitz
      continue;
    }

    const model = cl.modelPrecache[pplayer.modelindex] ?? null;
    if (model !== ent.model) {
      ent.lerpflags |= LERP_RESETANIM; //johnfitz -- don't lerp animation across model changes
    }
    ent.model = model;
    if (ent.model == null) {
      clEffectLights(pplayer.effects, j + 1, origin, _lpAngles);
      continue;
    }

    ent.skinnum = pplayer.skin;
    ent.frame = pplayer.frame;
    ent.effects = pplayer.effects;
    ent.additive = cl.protocol === PROTOCOL_ICARO &&
      (pplayer.effects & EF_ADDITIVE) !== 0;
    ent.alpha = pplayer.alpha; //johnfitz -- alpha (svc_playerinfo PF_ALPHA)
    ent.scale = clEntityScale(j + 1); // PE_SCALE (entity_ext.ts)
    ent.colormod = clPlayerColormodOf(j + 1); // PF_COLORMOD (entity_ext.ts)
    ent.tagEntity = 0; // a player isn't attached to another entity
    ent.tagIndex = 0;
    clSetLerpFinish(ent, j + 1);

    // QW cl_ents.c: ent->colormap = info->translations
    // (the number here, not the table: Entity.colormap)
    ent.colormap = j + 1;

    // Set origin from predicted/server position. The local player as the
    // view entity keeps the server origin that clSetPlayerInfo gave it
    // (unless it is drawn here, with the chase camera): vCalcIntermissionRefdef
    // and the beams in temp_entities.ts read it. clSetPlayerInfo writes only the
    // local player's entity, so any other player, a camera on one included,
    // gets its origin here.
    if (origin !== ent.origin && (isView === false || chase || !isLocal)) {
      vectorCopy(origin, ent.origin);
    }

    // Set angles from movement command (like QW CL_LinkPlayers), as
    // clSetUpPlayerPrediction drew them.
    // The view entity's angles are set by V_CalcRefdef, as in WinQuake.
    if (isView === false) {
      vectorCopy(_lpAngles, ent.angles);
    } else {
      ent.angles[2] = _lpAngles[2]; // the rest is vCalcRefdef's
    }

    // Mark as updated
    ent.msgtime = cl.mtime[0];

    // the program's deltalisten listener draws it instead (delta.ts): before
    // the lights, which it gets none of, and the trail it keeps unless
    // RSES_NOTRAILS. The camera's own player is offered only when drawn.
    const delta = clState.csqcDeltaUpdate !== null &&
        (isView === false || chase) ?
      clState.csqcDeltaUpdate(ent, j + 1) :
      0;
    if ((delta & DELTA_TAKEN) === 0) {
      clEffectLights(pplayer.effects, j + 1, origin, _lpAngles);
    }
    clPlayerEffects(j + 1, ent, (delta & DELTA_NOTRAILS) !== 0); // the view entity's too (QSS)

    // the player object never gets added (the local player is the camera),
    // unless the chase camera is on (cl_main.c: i == cl.viewentity && !chase_active.value).
    // As in cl_main.c CL_RelinkEntities, the view entity is filled in
    // first: R_Mirror (gl_rmain.c) draws it in the reflection.
    if (isView && chase === false) {
      continue;
    }

    if ((delta & DELTA_TAKEN) !== 0) continue;

    // object list is full. QW breaks here; continue so a view entity in
    // a later slot is still filled in for rMirror.
    if (clState.clNumvisedicts >= MAX_VISEDICTS) {
      continue;
    }

    clVisedicts[clState.clNumvisedicts] = ent;
    clState.clNumvisedicts++;
  }
}

// Cached vectors for clRelinkEntities (avoid per-frame allocations)
const _relinkOldorg = new Float32Array(3);
const _relinkDelta = new Float32Array(3);

/** @see WinQuake/cl_main.c CL_RelinkEntities */
export function clRelinkEntities(): void {
  // determine partial update time
  const frac = clLerpPoint();

  clState.clNumvisedicts = 0;
  if (clState.csqcDeltaStart !== null) clState.csqcDeltaStart();

  // interpolate player info
  for (let i = 0; i < 3; i++) {
    cl.velocity[i] = cl.mvelocity[1][i] +
      frac * (cl.mvelocity[0][i] - cl.mvelocity[1][i]);
  }

  clientScreen.scrUpdateZoom(); // Ironwail

  if (cls.demoplayback) {
    // interpolate the angles
    for (let j = 0; j < 3; j++) {
      let d = cl.mviewangles[0][j] - cl.mviewangles[1][j];
      if (d > 180) {
        d -= 360;
      } else if (d < -180) {
        d += 360;
      }
      cl.viewangles[j] = cl.mviewangles[1][j] + frac * d;
    }
  }

  const bobjrotate = anglemod(100 * cl.time);

  // When using QW-style delta compression, players are handled by
  // clLinkPlayers and non-players by clLinkPacketEntities.
  // When no valid packet entity data exists (original NetQuake demos and
  // servers), relink ALL entities using the NQ-style path. Demos recorded
  // by this port contain svc_packetentities/svc_playerinfo, so they use the
  // QW path during playback too (validsequence is reset by clClearState).
  const usePacketEntities = clGetValidSequence() !== 0;

  // Not in Ironwail: a remote PROTOCOL_ICARO server's players and packet
  // entities are drawn at lerp.ts's render time. clLerpPoint's frac
  // still does for demos (the demo sets the pace), a server in step with us
  // (clServerInStep) and cl_nolerp.
  clLerpUpdate(
    usePacketEntities && !cls.demoplayback && !cls.timedemo &&
      !clServerInStep() &&
      cl_nolerp.value === 0,
  );

  if (usePacketEntities) {
    // QW path: predict player positions and add them to visedicts.
    // Don't extrapolate other players during demo playback: the demo
    // already holds every frame the server sent.
    clSetUpPlayerPrediction(cls.demoplayback === false, frac);
    clLinkPlayers(frac);
  }

  // The NQ path links every entity. On the QW path clLinkPlayers and
  // clLinkPacketEntities do, so the loop would link a packet entity a
  // second time on a frame without a new snapshot; clEmptyGoneEntities
  // empties the slots there instead.
  const lastRelinkEntity = usePacketEntities ? 1 : cl.numEntities;
  for (let i = 1; i < lastRelinkEntity; i++) {
    const ent = clEntities[i];
    if (ent.model == null) {
      // empty slot
      if (ent.forcelink) {
        rRemoveEfrags(ent); // just became empty
      }

      continue;
    }

    // if the object wasn't included in the last packet, remove it
    if (ent.msgtime !== cl.mtime[0]) {
      ent.model = null;
      // johnfitz -- next time this entity slot is reused, the lerp
      // will need to be reset
      ent.lerpflags |= LERP_RESETMOVE | LERP_RESETANIM;
      continue;
    }

    vectorCopy(ent.origin, _relinkOldorg);
    let teleported = false;

    if (ent.forcelink) {
      // the entity was not updated in the last message
      // so move to the final spot
      vectorCopy(ent.msgOrigins[0], ent.origin);
      vectorCopy(ent.msgAngles[0], ent.angles);
    } else {
      // if the delta is large, assume a teleport and don't lerp
      let f = frac;
      for (let j = 0; j < 3; j++) {
        _relinkDelta[j] = ent.msgOrigins[0][j] - ent.msgOrigins[1][j];
        if (_relinkDelta[j] > 100 || _relinkDelta[j] < -100) {
          f = 1; // assume a teleportation, not a motion
          teleported = true;
          ent.lerpflags |= LERP_RESETMOVE; //johnfitz -- don't lerp teleports
        }
      }

      //johnfitz -- don't cl_lerp entities that will be r_lerped
      if (r_lerpmove.value !== 0 && (ent.lerpflags & LERP_MOVESTEP) !== 0) {
        f = 1;
      }
      //johnfitz

      // interpolate the origin and angles
      for (let j = 0; j < 3; j++) {
        ent.origin[j] = ent.msgOrigins[1][j] + f * _relinkDelta[j];

        let d = ent.msgAngles[0][j] - ent.msgAngles[1][j];
        if (d > 180) {
          d -= 360;
        } else if (d < -180) {
          d += 360;
        }
        ent.angles[j] = ent.msgAngles[1][j] + f * d;
      }
    }

    // rotate binary objects locally
    // EF_NOMODELFLAGS: the model's own flags (spin, trails) are ignored
    const mflags = ent.model != null && (ent.effects & EF_NOMODELFLAGS) === 0 ?
      ent.model.flags :
      0;
    if (ent.model != null && (mflags & 0x0008)) { // EF_ROTATE
      ent.angles[1] = bobjrotate;
    }

    if ((ent.effects & 0x0001) !== 0 && ent.tagEntity === 0) { // EF_BRIGHTFIELD
      clParticles.entityParticles(ent);
    }

    // the program's deltalisten listener draws it instead (delta.ts), before
    // the lights and keeping the trail, as in clLinkPacketEntities
    const delta = clState.csqcDeltaUpdate !== null && i !== cl.viewentity ?
      clState.csqcDeltaUpdate(ent, i) :
      0;
    const taken = (delta & DELTA_TAKEN) !== 0;
    if (!taken && ent.tagEntity === 0) {
      clEffectLights(ent.effects, i, ent.origin, ent.angles);
    }

    // Deliberate deviation, from QuakeSpasm/Ironwail (cl_main.c
    // CL_RelinkEntities, LERP_RESETMOVE resets the trail): no trail from
    // the old spot after a teleport or a forcelink, which id drew as a
    // streak across the map.
    if (ent.forcelink || teleported) {
      vectorCopy(ent.origin, _relinkOldorg);
    }

    // Particle trails: the entity's own (an FTE delta's traileffect, as in
    // QSS), else its model's. Ported from WinQuake/cl_main.c:587-606
    const trailEffect = clEntityTrailEffect(i);
    if (
      ent.model != null && ent.tagEntity === 0 && (delta & DELTA_NOTRAILS) === 0
    ) {
      if (trailEffect !== 0) {
        ownTrail(trailEffect, i, _relinkOldorg, ent.origin);
      } else if (modelTrail(ent.model.name, i, _relinkOldorg, ent.origin)) {
        // r_trail's, drawn in place of id's
      } else if (mflags & 0x04) { // EF_GIB
        trail("tr_blood", 2, i, _relinkOldorg, ent.origin);
      } else if (mflags & 0x20) { // EF_ZOMGIB
        trail("tr_slightblood", 4, i, _relinkOldorg, ent.origin);
      } else if (mflags & 0x10) { // EF_TRACER
        trail("tr_wizspike", 3, i, _relinkOldorg, ent.origin);
      } else if (mflags & 0x40) { // EF_TRACER2
        trail("tr_knightspike", 5, i, _relinkOldorg, ent.origin);
      } else if (mflags & 0x01) { // EF_ROCKET
        trail("tr_rocket", 0, i, _relinkOldorg, ent.origin);
        if (!taken) {
          const dl = clAllocDlight(i);
          vectorCopy(ent.origin, dl.origin);
          dl.radius = 200;
          dl.die = cl.time + 0.01;
        }
      } else if (mflags & 0x02) { // EF_GRENADE
        trail("tr_grenade", 1, i, _relinkOldorg, ent.origin);
      } else if (mflags & 0x80) { // EF_TRACER3
        trail("tr_vorespike", 6, i, _relinkOldorg, ent.origin);
      }
    }

    ent.forcelink = false;
    if (taken) continue;

    const emitEffect = clEntityEmitEffect(i);
    if (ent.model != null && ent.tagEntity === 0) {
      if (emitEffect !== 0) emit(emitEffect, i, ent);
      else if (modelEmit(i, ent)) continue;
    }

    if (i === cl.viewentity && cvarVariableValue("chase_active") === 0) {
      continue;
    }

    if (clState.clNumvisedicts < MAX_VISEDICTS) {
      clVisedicts[clState.clNumvisedicts] = ent;
      clState.clNumvisedicts++;
    }
  }

  // Link non-player entities from QW-style packetEntities
  if (usePacketEntities) {
    if (clLinkPacketEntities(frac)) clEmptyGoneEntities();
  }
  if (clState.csqcDeltaEnd !== null) clState.csqcDeltaEnd();
  clEmitStatics();
}

const _localOrg = new Float32Array(3);
const _localAngles = new Float32Array(3);

/**
 * Where the view is this frame while it uses prediction (view.ts
 * vCalcRefdef: clSimorg and the smoothing of a correction); null otherwise.
 */
function clLocalPredictedOrigin(): Vec3Read | null {
  if (vUsePrediction() === false) return null;
  vectorAdd(clSimorg, clSimsmooth, _localOrg);
  return _localOrg;
}

// the light, particles and emit effects of an attached entity, at the place clAttachEntities
// put it: its own origin before that is an offset
function clAttachedEffects(ent: Entity, num: number): boolean {
  clEffectLights(ent.effects, num, ent.origin, ent.angles);
  if ((ent.effects & 0x0001) !== 0) clParticles.entityParticles(ent); // EF_BRIGHTFIELD
  if (ent.model === null) return true;
  const emitEffect = clEntityEmitEffect(num);
  if (emitEffect !== 0) {
    emit(emitEffect, num, ent);
    return true;
  }
  return !modelEmit(num, ent);
}

/**
 * clPredictMove runs after clLinkPlayers, which had last frame's prediction
 * for the local player. In the chase camera, where the model is drawn, put it
 * where the view is now, leaning with the velocity of this frame.
 * @see QW/client/cl_ents.c CL_LinkPlayers
 */
function clPlaceLocalPlayer(): void {
  const org = clLocalPredictedOrigin();
  if (org === null || cvarVariableValue("chase_active") === 0) return;
  const ent = clEntities[cl.playerentity];
  if (ent.model == null) return;
  vectorCopy(org, ent.origin);
  _localAngles[0] = -cl.viewangles[0] / 3;
  _localAngles[1] = cl.viewangles[1];
  _localAngles[2] = 0;
  ent.angles[2] = vCalcRoll(_localAngles, clSimvel) * 4;
}

/**
 * Read all incoming data from the server
 * @see WinQuake/cl_main.c CL_ReadFromServer
 */
export function clReadFromServer(): number {
  cl.oldtime = cl.time;
  cl.time += hostTiming.hostFrametime;

  let ret;
  do {
    ret = clGetMessage();

    if (ret === -1) {
      // Deviation (web-only, see reconnect.ts): a connection lost to a
      // remote server (iOS froze the page, Wi-Fi to cellular) is retried
      // instead of ending in hostError. clDisconnect starts the retries.
      if (
        cls.netcon != null && cls.netcon.lost === true &&
        !localServer().active &&
        !cls.demoplayback && clrCanReconnect() === true
      ) {
        clDisconnect();
        return 0;
      }

      clientHostCalls.hostError("CL_ReadFromServer: lost server connection");
    }

    if (ret === 0) {
      break;
    }

    cl.lastReceivedMessage = hostTiming.realtime;
    // web-only: while a signon waits for its map the server sends an
    // unspawned client only nops; a late datagram has no world to go to
    if (ret === 2 && clMapPending() === true) continue;

    clParseServerMessage();
  } while (ret !== 0 && cls.state === ca_connected);
  // web-only: after the read, so a newer serverinfo replaces the wait first
  if (cls.state === ca_connected && clMapWait() === true) return 0;
  clCsprogsDownloadFrame(); // the server's program, once it has come
  clCsqcUriFrame(); // the replies to its uri_get

  if (cl_shownet.value !== 0) {
    conPrintf("\n");
  }

  clRelinkEntities();

  // Client-side prediction (QuakeWorld style)
  // Predicts local player position for responsive movement with low server tick rates
  // Skip during demo playback: the commands clSendMove stores then are
  // the viewer's own input, never sent or acknowledged, and the demo's
  // playerinfo already places the recorded player every frame.
  if (!clServerInStep() && !cls.demoplayback) {
    clPredictMove();
  } else {
    // When prediction is not running, copy NQ velocity to clSimvel
    // so vCalcBob and vCalcRoll still work for weapon view bobbing
    vectorCopy(cl.velocity, clSimvel);
    clState.clSimonground = cl.onground ? 0 : -1;
  }

  // Not before clPredictMove, as QW's cl_main.c does (it predicts, then
  // links): the prediction reads the entities clRelinkEntities has just
  // linked, so it has to follow them. What it works out for this frame is
  // put on the local player afterwards instead.
  clPlaceLocalPlayer();
  // after the player is, so that what is attached to it goes with it
  clAttachEntities(cvarVariableValue("chase_active") !== 0, clAttachedEffects);
  clUpdateTEnts(clLocalPredictedOrigin());

  return 0;
}

// CL_SendCmd's usercmd_t, a local in C: clBaseMove clears every field, and
// clSendMove keeps it as cl.cmd until the next send
const _sendCmd = new Usercmd();

/** @see WinQuake/cl_main.c CL_SendCmd */
export function clSendCmd(): void {
  if (cls.state !== ca_connected) {
    return;
  }

  clSendPlayerColors();

  if (cls.signon === SIGNONS) {
    // get basic movement from keyboard
    const cmd = _sendCmd;
    clBaseMove(cmd);

    // allow mice or other external controllers to add to the move
    inMove(cmd);

    // send the unreliable message
    clSendMove(cmd);
  }

  if (cls.demoplayback) {
    szClear(cls.message);
    return;
  }

  // send the reliable message
  if (cls.message.cursize === 0) {
    return; // no message at all
  }

  if (!netCanSendMessage(cls.netcon)) {
    conDPrintf("CL_WriteToServer: can't send\n");
    return;
  }

  if (netSendMessage(cls.netcon, cls.message) === -1) {
    clientHostCalls.hostError("CL_WriteToServer: lost server connection");
  }

  szClear(cls.message);
}

const _traceposEnd = new Float32Array(3);
const _traceposHit = new Float32Array(3);

/**
 * QuakeSpasm cl_main.c CL_Tracepos_f: where a trace along the view hits
 * @see QuakeSpasm Quake/cl_main.c CL_Tracepos_f
 */
function clTraceposF(): void {
  if (cls.state !== ca_connected) return;

  vectorMA(rRefdef.vieworg, 8192, vpn, _traceposEnd);

  // C prints "didn't hit" for the zeroed endpos of a trace that hit nothing
  if (!traceLine(rRefdef.vieworg, _traceposEnd, _traceposHit)) {
    conPrintf("Tracepos: trace didn't hit anything\n");
  } else {
    conPrintf(
      "Tracepos: (%i %i %i)\n",
      _traceposHit[0] | 0,
      _traceposHit[1] | 0,
      _traceposHit[2] | 0,
    );
  }
}

/**
 * QuakeSpasm cl_main.c CL_Viewpos_f: the player's position and view angles
 * @see QuakeSpasm Quake/cl_main.c CL_Viewpos_f
 */
function clViewposF(): void {
  if (cls.state !== ca_connected) return;

  // no entity before the first update: C prints its zeroed one
  const ent = clEntities[cl.viewentity];
  const o = ent === undefined ? null : ent.origin;
  const a = cl.viewangles;
  conPrintf(
    "Viewpos: (%i %i %i) %i %i %i\n",
    o === null ? 0 : o[0] | 0,
    o === null ? 0 : o[1] | 0,
    o === null ? 0 : o[2] | 0,
    a[0] | 0,
    a[1] | 0,
    a[2] | 0,
  );
}

/** @see WinQuake/cl_main.c CL_Init */
export function clInit(): void {
  szAlloc(cls.message, 1024);

  // for input.ts, demo.ts and parse/, which don't import this one
  clState.clDisconnect = clDisconnect;
  clState.clClearState = clClearState;
  clState.clSignonReply = clSignonReply;

  // Web-only: reconnect after a lost connection (reconnect.ts)
  clrInit({
    connect: async (host: string) => {
      const ok = await clEstablishConnection(host, true);
      if (ok === true) {
        clientScreen.scrBeginLoadingPlaque(); // as hostReconnectF does after a connect
      }
      return ok;
    },
    canReconnect: () =>
      !localServer().active && !cls.demoplayback &&
      cls.state !== ca_dedicated,
    isHidden: () =>
      typeof document !== "undefined" && document.visibilityState === "hidden",
    print: (str: string) => conPrintf("%s", str),
    notify: (str: string) => clientScreen.scrCenterPrint(str),
    messageAge: () =>
      cls.signon === SIGNONS && cls.netcon != null ?
        sysFloatTime() - cls.netcon.lastMessageTime :
        -1,
    giveUp: (reason: string) => {
      conPrintf("%s\n", reason);
      mConnectionError(reason);
      keyState.keyDest = key_menu;
    },
    now: () => Date.now(),
    setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimer: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  });

  clInitInput();
  clInitTEnts();
  clInitPrediction();

  // register our commands
  cvarRegisterVariable(cl_name);
  clInitPlayerColors(); // topcolor, bottomcolor, _cl_color
  cvarRegisterVariable(cl_rate);
  cvarRegisterVariable(cl_nocsqc); // host.c's
  cvarRegisterVariable(cl_download_csprogs); // FTEQW's
  cvarRegisterVariable(cfg_unbindall);
  cvarRegisterVariable(pr_enable_uriget); // FTEQW's
  cmdAddCommand("csqc_uri_allow", csqcUriAllowF);
  // Deviation: QS registers these in gl_rmisc.c R_Init. CL_RelinkEntities
  // reads them, and the headless host has no renderer to register them.
  cvarRegisterVariable(r_lerpmodels);
  cvarRegisterVariable(r_lerpmove);
  cvarRegisterVariable(cl_upspeed);
  cvarRegisterVariable(cl_forwardspeed);
  cvarRegisterVariable(cl_backspeed);
  cvarRegisterVariable(cl_sidespeed);
  cvarRegisterVariable(cl_movespeedkey);
  cvarRegisterVariable(cl_yawspeed);
  cvarRegisterVariable(cl_pitchspeed);
  cvarRegisterVariable(cl_anglespeedkey);
  cvarRegisterVariable(cl_alwaysrun); // QuakeSpasm
  cvarRegisterVariable(cl_shownet);
  cvarRegisterVariable(cl_nolerp);
  clLerpInit();
  cvarRegisterVariable(freelook); // Ironwail
  cvarRegisterVariable(lookspring);
  cvarRegisterVariable(lookstrafe);
  cvarRegisterVariable(sensitivity);

  cvarRegisterVariable(m_pitch);
  cvarRegisterVariable(m_yaw);
  cvarRegisterVariable(m_forward);
  cvarRegisterVariable(m_side);

  clientEffects.pscriptInit();
  cmdAddCommand("entities", clPrintEntitiesF);
  cmdAddCommand("viewpos", clViewposF);
  cmdAddCommand("tracepos", clTraceposF);
  // SERVER_OK: quakec_rogue and quakec_ctf teamplay.qc: team-change kick
  cmdAddCommand("disconnect", clDisconnectF, SERVER_OK);
  cmdAddCommand("record", clRecordF);
  cmdAddCommand("stop", clStopF);
  cmdAddCommand("playdemo", clPlayDemoF);
  cmdAddCommand("timedemo", clTimeDemoF);
}

// The game's temp entities (protocol.tempEntities; Quake: temp_entities.ts) and
// menus (its GameClient; Quake: menu.ts). None before clHostRegister.

/**
 * cl_tent.c CL_InitTEnts
 * @see WinQuake/cl_tent.c CL_InitTEnts
 */
function clInitTEnts() {
  const te = gameClientState.tempEntities;
  if (te !== null) te.init();
}

/**
 * cl_tent.c CL_UpdateTEnts
 * @see WinQuake/cl_tent.c CL_UpdateTEnts
 */
function clUpdateTEnts(localOrigin: Vec3Read | null) {
  const te = gameClientState.tempEntities;
  if (te !== null) te.update(localOrigin);
}

/** Web-only join.ts mShouldReturnOnError */
function mShouldReturnOnError() {
  const client = gameClientState.client;
  return client !== null && client.shouldReturnOnError();
}

/** Web-only join.ts mConnectionError */
function mConnectionError(reason: string): void {
  const client = gameClientState.client;
  if (client !== null) client.connectionError(reason);
}

// clStopPlayback and clStopF: imported from demo.ts

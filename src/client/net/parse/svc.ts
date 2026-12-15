// Origin: WinQuake/cl_parse.c; WinQuake/cl_tent.c; QW/client/cl_parse.c; QuakeSpasm Quake/cl_parse.c; Ironwail Quake/cl_parse.c; Quakespasm-Spiked Quake/cl_parse.c
// The svc handlers of the NetQuake, FitzQuake, RMQ and Icaro protocols.

import { clEntityNum, clTranslatePlayerSkin } from "../../slots.ts";
import {
  MAX_CL_STATS,
  MAX_EDICTS,
  MAX_MODELS,
  MAX_PARTICLETYPES,
  MAX_SCOREBOARDNAME,
  MAX_SOUNDS,
  MAX_STYLESTRING,
  STAT_MONSTERS,
  STAT_PING,
  STAT_SECRETS,
} from "../../../sim/limits.ts";
import { conDPrintf, conPrintf } from "../../../console/print.ts";
import {
  msgReadAngle,
  msgReadByte,
  msgReadCoord,
  msgReadFloat,
  msgReadLong,
  msgReadShort,
  msgReadString,
} from "../../../net/msg_read.ts";
import { cmdExecuteString } from "../../../console/cmd.ts";
import { srcCommand } from "../../../console/cmd_state.ts";
import {
  ICAP_OPT_ENTEFFECTS,
  ICAP_OPT_ENTSCALE,
  ICAP_OPT_LERPFINISH,
  ICAP_OPT_PUSHSTOP,
  ICARO_EXT_CSPROGS,
  ICARO_EXT_ENTEFFECTS,
  ICARO_EXT_ENTSCALE,
  ICARO_EXT_LERPFINISH,
  ICARO_EXT_PUSHSTOP,
  ICARO_EXT_STATICEFFECTS,
  ICARO_EXT_STATICSCALE,
  PROTOCOL_ICARO,
  svcdp_pointparticles1,
} from "../../../net/protocol/protocol_defs.ts";
import { cl, clEnsureEntities, clLightstyle, cls } from "../../session.ts";
import { vectorCopy } from "../../../sim/mathlib.ts";
import { vParseDamage } from "../../view/view.ts";
import { modForName } from "../../../sim/model/load.ts";
import {
  clSetServerSequence,
  clTeleportNote,
} from "../../predict/prediction.ts";
import { clientHostCalls } from "../../host_calls.ts";
import { clientEffects } from "../../effect_calls.ts";
import { clientScreen } from "../../screen_calls.ts";
import { vid } from "../../../platform/vid_state.ts";
import { csdlChunk } from "../csprogs_download.ts";
import { clState } from "../../client_state.ts";
import { netDiagChoked, netDiagClearWindow } from "../../../net/diagnostics.ts";
import { gameClientState } from "../../../host/game_client.ts";
import { GAME_MESSAGE_FIRST } from "../../../game-api/entity_game.ts";
import { fogParseServerMessage } from "../../../render/frontend/fog.ts";
import { sPrecacheSound, sStopSound } from "../../../audio/output.ts";
import {
  cdAudioPause,
  cdAudioPlay,
  cdAudioResume,
} from "../../../platform/ports/audio_port.ts";
import { msgState } from "../../../net/msg_state.ts";
import { clIcaro } from "./state.ts";
import {
  clParseEntEffects,
  clParseEntScale,
  clParseLerpFinish,
  clParsePushStop,
  clParseStaticScale,
  clStaticEmitter,
  clStaticScalable,
} from "./entity_ext.ts";
import { clParseStuffText } from "./stufftext.ts";
import {
  clParseBaseline,
  clParsePacketEntities,
  clParseUpdate,
  clParseUpdateFitz,
  VERSION_FITZ,
  VERSION_ICARO,
  VERSION_NETQUAKE,
} from "./entities.ts";
import { clParseClientdata, clParsePlayerInfo } from "./clientdata.ts";
import {
  clParseLocalSound,
  clParseParticleEffect,
  clParseStartSoundPacket,
  clParseStatic,
  clParseStaticSound,
} from "./effects.ts";

/** @see WinQuake/cl_parse.c CL_NewTranslation */
function clNewTranslation(slot: number): void {
  // Deviation: Sys_Error in id's C and Ironwail; Host_Error keeps the page
  if (slot > cl.maxclients) {
    clientHostCalls.hostError("CL_NewTranslation: slot > cl.maxclients");
  }

  clTranslatePlayerSkin(slot);
}

// The svc handlers. clParseServerMessage looks each command byte up in the
// reader's table (see clSetProtocol) instead of id's switch; the bodies are
// the switch's cases. Each takes the command byte.

export function clParseIllegible(_cmd: number) {
  clientHostCalls.hostError(
    "CL_ParseServerMessage: Illegible server message\n",
  );
}

/** A command byte with the high bit set is a fast update (protocol 15) */
export function clParseFastUpdate(cmd: number) {
  clParseUpdate(cmd & 127);
}

/** A fast update under PROTOCOL_FITZQUAKE and PROTOCOL_RMQ */
export function clParseFastUpdateFitz(cmd: number) {
  clParseUpdateFitz(cmd & 127);
}

export function clParseSvcNop(_cmd: number) {
  // svc_nop does nothing
}

export function clParseSvcTime(_cmd: number) {
  cl.mtime[1] = cl.mtime[0];
  cl.mtime[0] = msgReadFloat();
  _setAnglesHandled = false;
}

export function clParseSvcClientdata(_cmd: number) {
  clParseClientdata(msgReadShort(), VERSION_NETQUAKE);
}

export function clParseSvcClientdataIcaro(_cmd: number) {
  clParseClientdata(msgReadShort(), VERSION_ICARO);
}

/**
 * svc_version under PROTOCOL_ICARO
 * (docs/design/protocol-design.md, "Versioning rules", rule 10): it must name 1015,
 * and doesn't change the game profile.
 */
export function clParseSvcVersionIcaro(_cmd: number) {
  const i = msgReadLong();
  if (i !== PROTOCOL_ICARO) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: Server is protocol " + i + " instead of " +
        PROTOCOL_ICARO,
    );
  }
}

export function clParseSvcDisconnect(_cmd: number) {
  // Web-only: the server ended this on purpose (a kick, the end of the game).
  // A send that failed because it has closed the connection since marked the
  // socket lost, which clDisconnect would answer by reconnecting.
  if (cls.netcon !== null) cls.netcon.lost = false;
  clientHostCalls.hostEndGame("Server disconnected\n");
}

// Web-only: the accessibility mirror reads what the server prints (pickups,
// deaths, chat), without the rest of the console
let clPrintHook: ((str: string) => void) | null = null;
export function clSetPrintHook(fn: ((str: string) => void) | null): void {
  clPrintHook = fn;
}

export function clParseSvcPrint(_cmd: number) {
  const str = msgReadString();
  if (clPrintHook !== null) clPrintHook(str);
  // Quakespasm-Spiked CL_ParsePrint: the client program may take the text
  const csqc = clState.csqcParsePrint;
  if (csqc !== null && csqc(str) === true) return;
  conPrintf("%s", str);
}

export function clParseSvcCenterprint(_cmd: number) {
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  // Quakespasm-Spiked CL_ParseCenterPrint: the program takes it, and calls
  // cprint if it wants the engine's
  const csqc = clState.csqcParseCenterPrint;
  if (csqc !== null && csqc(str) === true) return;
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

export function clParseSvcStufftext(_cmd: number) {
  clParseStuffText(msgReadString());
}

export function clParseSvcDamage(_cmd: number) {
  vParseDamage();
}

// The view's new angles, for CSQC_Parse_SetAngles, and whether the program
// set the view for a svc_setangle in this message (the revision 9 turn that
// repeats it then leaves the view as the program made it)
export const _setAngles = new Float32Array(3);
let _setAnglesHandled = false;

export function clParseSvcSetangle(_cmd: number) {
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

export function clParseSvcSetview(_cmd: number) {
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

export function clParseSvcLightstyle(_cmd: number) {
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

export function clParseSvcSound(_cmd: number) {
  clEventCounts.sounds++;
  clParseStartSoundPacket();
}

export function clParseSvcStopsound(_cmd: number) {
  const i = msgReadShort();
  sStopSound(i >> 3, i & 7);
}

export function clParseSvcUpdatename(_cmd: number) {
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

export function clParseSvcUpdatefrags(_cmd: number) {
  const i = msgReadByte();
  if (i < 0 || i >= cl.maxclients) {
    clientHostCalls.hostError(
      "CL_ParseServerMessage: svc_updatefrags > MAX_SCOREBOARD",
    );
  }
  // svc_serverinfo allocates cl.scores; C reads it unchecked
  cl.scores[i].frags = msgReadShort();
}

export function clParseSvcUpdatecolors(_cmd: number) {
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

export function clParseSvcParticle(_cmd: number) {
  clParseParticleEffect();
}

export function clParseSvcSpawnbaseline(_cmd: number) {
  const i = msgReadShort();
  // must use clEntityNum() to force cl.numEntities up
  clParseBaseline(clEntityNum(i), VERSION_NETQUAKE);
}

export function clParseSvcSpawnstatic(_cmd: number) {
  clParseStatic(VERSION_NETQUAKE);
}

export function clParseSvcTempEntity(_cmd: number) {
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

export function clParseSvcSetpause(_cmd: number) {
  cl.paused = msgReadByte();
  if (cl.paused !== 0) {
    cdAudioPause();
  } else {
    cdAudioResume();
  }
}

export function clParseSvcSignonnum(_cmd: number) {
  const i = msgReadByte();
  if (i <= cls.signon) {
    clientHostCalls.hostError("Received signon %i when at %i", i, cls.signon);
  }
  cls.signon = i;
  // a level load's stall isn't packet loss
  netDiagClearWindow(cls.netcon);
  clState.clSignonReply();
}

export function clParseSvcKilledmonster(_cmd: number) {
  cl.stats[STAT_MONSTERS]++;
  cl.statsf[STAT_MONSTERS] = cl.stats[STAT_MONSTERS];
}

export function clParseSvcFoundsecret(_cmd: number) {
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

export function clParseSvcUpdatestat(_cmd: number) {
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
export function clParseSvcUpdatestatIcaro(_cmd: number) {
  const i = msgReadByte();
  if (i !== STAT_PING) {
    clSetStat(clCheckStat(i), msgReadLong());
    return;
  }
  cl.serverPing = msgReadLong();
}

export function clParseSvcSpawnstaticsound(_cmd: number) {
  clParseStaticSound(VERSION_NETQUAKE);
}

export function clParseSvcSkybox(_cmd: number) {
  const name = msgReadString();
  if (clState.clRenderer !== null) {
    clState.clRenderer.session.loadSkyBox(name);
  }
}

export function clParseSvcBf(_cmd: number) {
  cmdExecuteString("bf", srcCommand);
}

export function clParseSvcFog(_cmd: number) {
  fogParseServerMessage();
}

export function clParseSvcSpawnbaseline2(_cmd: number) {
  const i = msgReadShort();
  // must use clEntityNum() to force cl.numEntities up
  clParseBaseline(clEntityNum(i), VERSION_FITZ);
}

export function clParseSvcSpawnstatic2(_cmd: number) {
  clParseStatic(VERSION_FITZ);
}

export function clParseSvcSpawnstaticsound2(_cmd: number) {
  clParseStaticSound(VERSION_FITZ);
}

export function clParseSvcCdtrack(_cmd: number) {
  cl.cdtrack = msgReadByte();
  cl.looptrack = msgReadByte();
  if ((cls.demoplayback || cls.demorecording) && (cls.forcetrack !== -1)) {
    cdAudioPlay(cls.forcetrack, true);
  } else {
    cdAudioPlay(cl.cdtrack, true);
  }
}

export function clParseSvcIntermission(_cmd: number) {
  cl.intermission = 1;
  cl.completedTime = cl.time;
  vid.recalcRefdef = true; // go to full screen
}

export function clParseSvcFinale(_cmd: number) {
  cl.intermission = 2;
  cl.completedTime = cl.time;
  vid.recalcRefdef = true; // go to full screen
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

export function clParseSvcCutscene(_cmd: number) {
  cl.intermission = 3;
  cl.completedTime = cl.time;
  vid.recalcRefdef = true; // go to full screen
  //johnfitz -- log centerprints to console
  const str = msgReadString();
  clientScreen.scrCenterPrint(str);
  clientScreen.conLogCenterPrint(str);
}

export function clParseSvcSellscreen(_cmd: number) {
  cmdExecuteString("help", srcCommand);
}

export function clParseSvcPlayerinfo(_cmd: number) {
  clParsePlayerInfo();
}

export function clParseSvcServersequence(_cmd: number) {
  clSetServerSequence(msgReadLong());
}

/**
 * QW/client/cl_parse.c svc_chokecount: snapshots the server held back before
 * this one, for r_netgraph, showdrop and ping
 */
export function clParseSvcChokecount(_cmd: number) {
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
export function clParseSvcIcaroTeleport(_cmd: number) {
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

export function clParseSvcPacketentities(_cmd: number) {
  clParsePacketEntities(false);
}

export function clParseSvcDeltapacketentities(_cmd: number) {
  clParsePacketEntities(true);
}

/**
 * svc_icaro_ext (protocol.ts): an optional extension. A known id whose
 * capability the server set runs its handler, and what that leaves of the
 * length is skipped after it; any other id is skipped by its length. A length
 * past the end of the message is a hostError.
 */
export function clParseSvcIcaroExt(_cmd: number) {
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
  } else if (
    id === ICARO_EXT_PUSHSTOP && clIcaro.optional.length > 0 &&
    (clIcaro.optional[0] & ICAP_OPT_PUSHSTOP) !== 0
  ) {
    clParsePushStop(length);
  } else if (id === ICARO_EXT_CSPROGS) {
    csdlChunk(length); // revision 12: part of the server's csprogs.dat
  } else if (id >= GAME_MESSAGE_FIRST) {
    // not in C: the game's own message, for its client (GameClient.message)
    const game = gameClientState.client;
    if (game !== null && game.message !== undefined) {
      game.message(id, length);
      // a read past the packet's end sets msgBadRead and goes no further
      // (the hook may set it: TypeScript has narrowed it to false)
      if (
        (msgState.msgBadRead as boolean) === true ||
        msgState.msgReadCount > end
      ) {
        clientHostCalls.hostError(
          "CL_ParseServerMessage: game message " + id + " read past its length",
        );
      }
    }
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

// used by the 2021 re-release (Ironwail cl_parse.c). Ironwail hands the id
// to Steam; there are no achievements here.
export function clParseSvcAchievement(_cmd: number) {
  conDPrintf("Ignoring svc_achievement (%s)\n", msgReadString());
}

export function clParseSvcLocalsound(_cmd: number) {
  clParseLocalSound();
}

// Nehahra's two picture messages: nothing is drawn (Quakespasm-Spiked parses
// them only so as not to stop)
export function clParseSvcdpShowpic(_cmd: number) {
  msgReadString(); // slot
  msgReadString(); // picture
  msgReadByte(); // x
  msgReadByte(); // y
  conDPrintf("Ignoring svcdp_showpic\n");
}

export function clParseSvcdpHidepic(_cmd: number) {
  msgReadString(); // slot
  conDPrintf("Ignoring svcdp_hidepic\n");
}

// A precache sent during a level, as QuakeSpasm-Spiked's server and its
// mid-map demos do (cl_parse.c CL_ParsePrecache). Deviation: QSS refuses it
// without its protocol extensions, which no Icaro stream negotiates.
export function clParseSvcdpPrecache(_cmd: number) {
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
export function clParseSvcdpPointparticles(cmd: number) {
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
export function clParseSvcdpTrailparticles(_cmd: number) {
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

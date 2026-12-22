// Origin: WinQuake/pr_cmds.c; QuakeSpasm Quake/pr_cmds.c
// Sound builtins: sound, ambientsound and localsound.

import { MAX_SOUNDS } from "../../sim/limits.ts";
import {
  OFS_PARM0,
  OFS_PARM1,
  OFS_PARM2,
  OFS_PARM3,
  OFS_PARM4,
} from "../../vm/opcodes.ts";
import { conDPrintf, conPrintf } from "../../console/print.ts";
import {
  msgWriteByte,
  msgWriteCoord,
  msgWriteShort,
} from "../../net/msg_write.ts";
import { prGlobalEdict, prGlobalEdictNum } from "../../vm/edict_mem.ts";
import { prGlobalFloat, prGlobalVector, prHostError } from "../../vm/progs.ts";
import { prGlobalString } from "../../vm/progs_strings.ts";
import { svLocalSound, svStartSound } from "../messages.ts";
import { svReserveSignonSpace } from "../signon_buffer.ts";
import {
  svc_icaro_stopsound,
  svc_spawnstaticsound2,
} from "../../net/protocol/protocol_defs.ts";
import { svs, svServer } from "../state.ts";
import { pfSignon } from "./write.ts";

/** @see WinQuake/pr_cmds.c PF_ambientsound */
export function pfAmbientsound(): void {
  const pos = prGlobalVector(OFS_PARM0);
  const samp = prGlobalString(OFS_PARM1);
  const vol = prGlobalFloat(OFS_PARM2);
  const attenuation = prGlobalFloat(OFS_PARM3);

  // find the sound in the precache list
  let soundnum;
  for (soundnum = 0; soundnum < MAX_SOUNDS; soundnum++) {
    if (svServer().soundPrecache[soundnum] == null) break;
    if (samp === svServer().soundPrecache[soundnum]) break;
  }

  if (
    soundnum >= MAX_SOUNDS || svServer().soundPrecache[soundnum] == null
  ) {
    conPrintf("no precache: %s\n", samp);
    return;
  }

  // PROTOCOL_ICARO (protocol.ts): 4-byte coords and, in
  // svc_spawnstaticsound2, a short sound index
  svReserveSignonSpace(1 + 3 * 4 + 2 + 1 + 1);

  // write it to the signon buffer
  const signon = pfSignon();
  msgWriteByte(signon, svc_spawnstaticsound2);
  for (let i = 0; i < 3; i++) {
    msgWriteCoord(signon, pos[i]);
  }

  msgWriteShort(signon, soundnum); // C: a byte
  msgWriteByte(signon, (vol * 255) | 0);
  msgWriteByte(signon, (attenuation * 64) | 0);
}

/**
 * Each entity can have eight independent sound sources, like voice,
 * weapon, feet, etc.
 * @see WinQuake/pr_cmds.c PF_sound
 */
export function pfSound(): void {
  const entity = prGlobalEdict(OFS_PARM0);
  const channel = prGlobalFloat(OFS_PARM1) | 0;
  const sample = prGlobalString(OFS_PARM2);
  const volume = (prGlobalFloat(OFS_PARM3) * 255) | 0;
  const attenuation = prGlobalFloat(OFS_PARM4);

  // id has Sys_Error; Host_Error is Ironwail's (deliberate deviation), so a
  // bad QuakeC sound() call ends the map instead of killing the engine. As
  // Quakespasm-Spiked, SV_StartSound clamps a volume over 1 and takes
  // channels up to 255.
  if (volume < 0) {
    prHostError("SV_StartSound: volume = " + volume);
  }

  if (attenuation < 0 || attenuation > 4) {
    prHostError("SV_StartSound: attenuation = " + attenuation.toFixed(6));
  }

  if (channel < 0 || channel > 255) {
    prHostError("SV_StartSound: channel = " + channel);
  }

  svStartSound(entity, channel, sample, volume, attenuation);
}

/**
 * Ported from Ironwail's pr_cmds.c (2021 re-release builtin): plays a sound
 * that only the given client hears.
 *
 * localsound(clientent, sample)
 * @see QuakeSpasm Quake/pr_cmds.c PF_localsound
 */
export function pfLocalsound(): void {
  const entnum = prGlobalEdictNum(OFS_PARM0);
  const sample = prGlobalString(OFS_PARM1);

  if (entnum < 1 || entnum > svs.maxclients) {
    conPrintf("tried to localsound to a non-client\n");
    return;
  }

  svLocalSound(svs.clients[entnum - 1], sample);
}

/**
 * void(entity e, float channel) stopsound: tells every client to stop what
 * the entity plays on the channel.
 * Deviation: NetQuake's svc_stopsound packs the entity and the channel into
 * a short (4095 entities, channels 0 to 7), so a sound() on a higher channel
 * or entity couldn't be stopped. This sends svc_icaro_stopsound, the entity as
 * a short and the channel as a byte, as sound() can start them (FTEQW's
 * PF_StopSound has no such limit either). svc_stopsound itself keeps NetQuake's
 * layout for the progs that write it with WriteShort.
 * @see FTEQW engine/server/pr_cmds.c PF_StopSound
 */
export function pfStopsound(): void {
  const num = prGlobalEdictNum(OFS_PARM0);
  const channel = Math.trunc(prGlobalFloat(OFS_PARM1));
  if (channel < 0 || channel > 255) {
    conDPrintf(
      "stopsound: can't send entity " + num + " channel " + channel + "\n",
    );
    return;
  }
  const msg = svServer().reliableDatagram;
  msgWriteByte(msg, svc_icaro_stopsound);
  msgWriteShort(msg, num);
  msgWriteByte(msg, channel);
}

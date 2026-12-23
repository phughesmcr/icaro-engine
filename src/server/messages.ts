// Origin: Icaro; WinQuake/sv_main.c; WinQuake/host.c; Ironwail Quake/sv_main.c
// Event messages (svStartParticle, svStartSound), svLocalSound,
// svClientPrintf and svBroadcastPrintf. QuakeWorld keeps these in
// QW/server/sv_send.c; they are here, apart from the rest of the server and host.ts, so
// physics.ts, the builtins and the commands can import them without an import
// cycle.

import { conDPrintf, conPrintf } from "../console/print.ts";
import {
  msgWriteByte,
  msgWriteChar,
  msgWriteCoord,
  msgWriteShort,
  msgWriteString,
} from "../net/msg_write.ts";
import { szWrite } from "../net/sizebuf.ts";
import { prNumForEdict } from "../vm/edict_mem.ts";
import { progsDeps } from "../vm/progs.ts";
import type { Edict } from "../vm/edict_mem.ts";
import type { SizeBufLike } from "../net/framing.ts";
import { MAX_DATAGRAM, MAX_SOUNDS } from "../sim/limits.ts";
import {
  DEFAULT_SOUND_PACKET_ATTENUATION,
  DEFAULT_SOUND_PACKET_VOLUME,
  SND_ATTENUATION,
  SND_LARGEENTITY,
  SND_LARGESOUND,
  SND_VOLUME,
  svc_localsound,
  svc_particle,
  svc_print,
  svc_sound,
} from "../net/protocol/protocol_defs.ts";
import { sv, svs } from "./state.ts";
import type { Client } from "./state.ts";

// EVENT MESSAGES

// svMarkDatagram
//
// Not in C (PROTO-1, a deliberate deviation). id copies sv.datagram into a
// client's datagram whole or not at all (sv_main.c:738-739). Here sv.datagram
// holds up to MAX_DATAGRAM bytes, more than a network client's datagram
// (svClientDatagramSize), so on a busy frame a remote player would lose every
// sound and particle of that frame. svStartParticle and svStartSound mark
// where each of their messages starts and ends, and svCopyServerDatagram
// copies whole chunks between marks while they fit. QuakeC's MSG_BROADCAST
// writes (pfWriteByte and the rest) have no boundaries the engine can see, so
// the bytes between two marks are one chunk, copied whole or not at all.
const SV_MAX_DATAGRAM_MARKS = 512; // two per message; the smallest is 17 bytes
const svDatagramMarks = new Uint16Array(SV_MAX_DATAGRAM_MARKS);
let svDatagramNummarks = 0;

/** Forgets the marks, as sv.datagram is cleared (svClearDatagram). */
export function svClearDatagramMarks() {
  svDatagramNummarks = 0;
}

function svMarkDatagram() {
  const pos = sv.datagram.cursize;

  if (svDatagramNummarks > 0) {
    const last = svDatagramMarks[svDatagramNummarks - 1];
    if (pos === last) {
      return;
    }
    // sv.datagram was cleared since the last mark (an overflow in
    // szGetSpace): those marks are stale
    if (pos < last) {
      svDatagramNummarks = 0;
    }
  }

  // when the table is full the rest of the frame is one chunk
  if (pos > 0 && svDatagramNummarks < SV_MAX_DATAGRAM_MARKS) {
    svDatagramMarks[svDatagramNummarks++] = pos;
  }
}

/**
 * Appends the client's private datagram (multicast's unreliable forms) to msg
 * if it fits and did not overflow, and empties it either way.
 * @see Quakespasm-Spiked Quake/sv_main.c SV_SendClientDatagram
 */
export function svCopyClientDatagram(
  priv: SizeBufLike & { overflowed: boolean },
  msg: SizeBufLike,
): void {
  if (priv.overflowed === false && msg.cursize + priv.cursize < msg.maxsize) {
    szWrite(msg, priv.data, priv.cursize);
  }
  priv.overflowed = false;
  priv.cursize = 0;
}

/**
 * Not in C: sv_main.c:738-739 inline, plus the PROTO-1 partial copy (see
 * svMarkDatagram). If sv.datagram fits in msg it is copied whole, as in id.
 * Otherwise the longest run of whole chunks from its start that fits is
 * copied, so the frame's first sounds and particles still reach the client.
 */
export function svCopyServerDatagram(msg: SizeBufLike) {
  const datagram = sv.datagram;

  // copy the server datagram if there is space
  if (msg.cursize + datagram.cursize < msg.maxsize) {
    szWrite(msg, datagram.data, datagram.cursize);
    return;
  }

  // An overflow cleared sv.datagram, or cursize was reset without
  // svClearDatagram: the marks can't be trusted, so id's all-or-nothing
  if (
    datagram.overflowed || svDatagramNummarks === 0 ||
    svDatagramMarks[svDatagramNummarks - 1] > datagram.cursize
  ) {
    return;
  }

  let end = 0;
  for (let i = 0; i < svDatagramNummarks; i++) {
    const mark = svDatagramMarks[i];
    if (msg.cursize + mark >= msg.maxsize) { // id's strict < above
      break;
    }
    end = mark;
  }

  if (end > 0) {
    szWrite(msg, datagram.data, end);
  }
}

/**
 * Make sure the event gets sent to all clients
 * @see WinQuake/sv_main.c SV_StartParticle
 */
export function svStartParticle(
  org: ArrayLike<number>,
  dir: ArrayLike<number>,
  color: number,
  count: number,
) {
  // C checks MAX_DATAGRAM-16, the size of the message with 2-byte coords.
  // PROTOCOL_ICARO's coords are 4 bytes, so the message is 18.
  if (sv.datagram.cursize > MAX_DATAGRAM - 18) {
    return;
  }
  svMarkDatagram(); // PROTO-1: message boundary, not in C
  msgWriteByte(sv.datagram, svc_particle);
  msgWriteCoord(sv.datagram, org[0]);
  msgWriteCoord(sv.datagram, org[1]);
  msgWriteCoord(sv.datagram, org[2]);
  for (let i = 0; i < 3; i++) {
    let v = (dir[i] * 16) | 0;
    if (v > 127) {
      v = 127;
    } else if (v < -128) {
      v = -128;
    }
    msgWriteChar(sv.datagram, v);
  }

  msgWriteByte(sv.datagram, count);
  msgWriteByte(sv.datagram, color);
  svMarkDatagram(); // PROTO-1
}

/**
 * Each entity can have eight independant sound sources, like voice,
 * weapon, feet, etc.
 *
 * Channel 0 is an auto-allocate channel, the others override anything
 * allready running on that entity/channel pair.
 *
 * An attenuation of 0 will play full volume everywhere in the level.
 * Larger attenuations will drop off. (max 4 attenuation)
 * @see WinQuake/sv_main.c SV_StartSound
 */
export function svStartSound(
  entity: Edict,
  channel: number,
  sample: string,
  volume: number,
  attenuation: number,
) {
  // C calls Sys_Error for these. Like Ironwail, Host_Error: a bad QuakeC
  // sound() call ends the map, not the program. Quakespasm-Spiked
  // SV_StartSound2 clamps a loud one and takes channels 8 to 255.

  if (volume < 0) {
    progsDeps.hostError("SV_StartSound: volume = " + volume);
  } else if (volume > 255) {
    conPrintf("SV_StartSound: volume = " + volume + "\n");
    volume = 255;
  }

  if (attenuation < 0 || attenuation > 4) {
    progsDeps.hostError("SV_StartSound: attenuation = " + attenuation);
  }

  if (channel < 0 || channel > 255) {
    progsDeps.hostError("SV_StartSound: channel = " + channel);
  } else if (channel > 7) {
    conDPrintf("SV_StartSound: channel = " + channel + "\n");
  }

  // Ironwail's MAX_DATAGRAM-21, the largest svc_sound (C: -16)
  if (sv.datagram.cursize > MAX_DATAGRAM - 21) {
    return;
  }

  // find precache number for sound
  let soundNum;
  for (
    soundNum = 1;
    soundNum < MAX_SOUNDS && sv.soundPrecache[soundNum];
    soundNum++
  ) {
    if (sample === sv.soundPrecache[soundNum]) {
      break;
    }
  }

  if (soundNum === MAX_SOUNDS || sv.soundPrecache[soundNum] == null) {
    // "precached", not WinQuake's misspelt "precacheed"
    conPrintf("SV_StartSound: " + sample + " not precached\n");
    return;
  }

  // NUM_FOR_EDICT -- entity index in edicts array
  const ent = prNumForEdict(entity);

  let fieldMask = 0;
  if (volume !== DEFAULT_SOUND_PACKET_VOLUME) {
    fieldMask |= SND_VOLUME;
  }
  if (attenuation !== DEFAULT_SOUND_PACKET_ATTENUATION) {
    fieldMask |= SND_ATTENUATION;
  }

  //johnfitz -- PROTOCOL_FITZQUAKE (Quakespasm-Spiked sv_main.c; Ironwail
  // sets SND_LARGESOUND for a channel past 7, which loses it): entity numbers
  // past 8191, channels past 7 and sound numbers past 255 don't fit
  // NetQuake's fields
  if (ent >= 8192 || channel >= 8) {
    fieldMask |= SND_LARGEENTITY;
  }
  if (soundNum >= 256) {
    fieldMask |= SND_LARGESOUND;
  }
  //johnfitz

  // directed messages go only to the entity they are targeted on
  svMarkDatagram(); // PROTO-1: message boundary, not in C
  msgWriteByte(sv.datagram, svc_sound);
  msgWriteByte(sv.datagram, fieldMask);
  if (fieldMask & SND_VOLUME) {
    msgWriteByte(sv.datagram, volume);
  }
  if (fieldMask & SND_ATTENUATION) {
    msgWriteByte(sv.datagram, (attenuation * 64) | 0);
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (fieldMask & SND_LARGEENTITY) {
    msgWriteShort(sv.datagram, ent);
    msgWriteByte(sv.datagram, channel);
  } else {
    msgWriteShort(sv.datagram, (ent << 3) | channel);
  }
  if (fieldMask & SND_LARGESOUND) {
    msgWriteShort(sv.datagram, soundNum);
  } else {
    msgWriteByte(sv.datagram, soundNum);
  }
  //johnfitz
  for (let i = 0; i < 3; i++) {
    msgWriteCoord(
      sv.datagram,
      entity.v.origin[i] + 0.5 * (entity.v.mins[i] + entity.v.maxs[i]),
    );
  }
  svMarkDatagram(); // PROTO-1
}

// svLocalSound - for 2021 rerelease
//
// Ported from Ironwail's sv_main.c.
/** @see QuakeSpasm Quake/sv_main.c SV_LocalSound */
export function svLocalSound(client: Client, sample: string) {
  let soundNum;
  for (
    soundNum = 1;
    soundNum < MAX_SOUNDS && sv.soundPrecache[soundNum];
    soundNum++
  ) {
    if (sample === sv.soundPrecache[soundNum]) {
      break;
    }
  }

  if (soundNum === MAX_SOUNDS || sv.soundPrecache[soundNum] == null) {
    conPrintf("SV_LocalSound: %s not precached\n", sample);
    return;
  }

  let fieldMask = 0;
  if (soundNum >= 256) {
    fieldMask = SND_LARGESOUND;
  }

  if (client.message.cursize > client.message.maxsize - 4) {
    return;
  }

  msgWriteByte(client.message, svc_localsound);
  msgWriteByte(client.message, fieldMask);
  if (fieldMask & SND_LARGESOUND) {
    msgWriteShort(client.message, soundNum);
  } else {
    msgWriteByte(client.message, soundNum);
  }
}

// PRINTS (host.c)

/**
 * Sends text across to be displayed
 * @see WinQuake/host.c SV_ClientPrintf
 */
export function svClientPrintf(
  client: Client,
  fmt: string,
  ...args: unknown[]
): void {
  // Format the string
  let msg = fmt;
  if (args.length > 0) {
    // String() is the ToString replace() applies to the callback's result.
    msg = fmt.replace(/%s/g, () => String(args.shift() || ""));
  }

  msgWriteByte(client.message, svc_print);
  msgWriteString(client.message, msg);
}

/**
 * Sends text to all active clients
 * @see WinQuake/host.c SV_BroadcastPrintf
 */
export function svBroadcastPrintf(fmt: string, ...args: unknown[]): void {
  // Format the string
  let msg = fmt;
  if (args.length > 0) {
    // String() is the ToString replace() applies to the callback's result.
    msg = fmt.replace(/%s/g, () => String(args.shift() || ""));
  }

  // C writes only to spawned clients; a listen server's own player gets the
  // line through its client connection, so there is no local echo here.
  // Write to all active clients
  for (let i = 0; i < svs.maxclients; i++) {
    const client = svs.clients[i];
    if (client == null || !client.active || !client.spawned) continue;
    msgWriteByte(client.message, svc_print);
    msgWriteString(client.message, msg);
  }
}

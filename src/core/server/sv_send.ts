// Origin: Icaro; WinQuake/sv_main.c; WinQuake/host.c; Ironwail Quake/sv_main.c
// Event messages (SV_StartParticle, SV_StartSound), SV_LocalSound,
// SV_ClientPrintf and SV_BroadcastPrintf. QuakeWorld keeps these in
// QW/server/sv_send.c; they are here, apart from sv_main.ts and host.ts, so
// sv_phys.ts, pr_cmds.ts and host_cmd.ts can import them without an import
// cycle. sv_main.ts and host.ts re-export them under their old homes.

import {
  Con_DPrintf,
  Con_Printf,
  MSG_WriteByte,
  MSG_WriteChar,
  MSG_WriteCoord,
  MSG_WriteShort,
  MSG_WriteString,
  SZ_Write,
} from "../common/common.ts";
import { NUM_FOR_EDICT } from "../progs/progs.ts";
import type { edict_t } from "../progs/progs.ts";
import type { SizeBufLike } from "../../platform/net/net_framing.ts";
import { server_context } from "../host/server_context.ts";
import { MAX_DATAGRAM, MAX_SOUNDS } from "../common/engine_defs.ts";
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
} from "../common/protocol_defs.ts";
import { sv, svs } from "./server.ts";
import type { client_t } from "./server.ts";

// EVENT MESSAGES

// SV_MarkDatagram
//
// Not in C (PROTO-1, a deliberate deviation). id copies sv.datagram into a
// client's datagram whole or not at all (sv_main.c:738-739). Here sv.datagram
// holds up to MAX_DATAGRAM bytes, more than a network client's datagram
// (SV_ClientDatagramSize), so on a busy frame a remote player would lose every
// sound and particle of that frame. SV_StartParticle and SV_StartSound mark
// where each of their messages starts and ends, and SV_CopyServerDatagram
// copies whole chunks between marks while they fit. QuakeC's MSG_BROADCAST
// writes (PF_WriteByte and the rest) have no boundaries the engine can see, so
// the bytes between two marks are one chunk, copied whole or not at all.
const SV_MAX_DATAGRAM_MARKS = 512; // two per message; the smallest is 17 bytes
const sv_datagram_marks = new Uint16Array(SV_MAX_DATAGRAM_MARKS);
let sv_datagram_nummarks = 0;

/** Forgets the marks, as sv.datagram is cleared (SV_ClearDatagram). */
export function SV_ClearDatagramMarks() {
  sv_datagram_nummarks = 0;
}

function SV_MarkDatagram() {
  const pos = sv.datagram.cursize;

  if (sv_datagram_nummarks > 0) {
    const last = sv_datagram_marks[sv_datagram_nummarks - 1];
    if (pos === last) {
      return;
    }
    // sv.datagram was cleared since the last mark (an overflow in
    // SZ_GetSpace): those marks are stale
    if (pos < last) {
      sv_datagram_nummarks = 0;
    }
  }

  // when the table is full the rest of the frame is one chunk
  if (pos > 0 && sv_datagram_nummarks < SV_MAX_DATAGRAM_MARKS) {
    sv_datagram_marks[sv_datagram_nummarks++] = pos;
  }
}

/**
 * Not in C: sv_main.c:738-739 inline, plus the PROTO-1 partial copy (see
 * SV_MarkDatagram). If sv.datagram fits in msg it is copied whole, as in id.
 * Otherwise the longest run of whole chunks from its start that fits is
 * copied, so the frame's first sounds and particles still reach the client.
 */
export function SV_CopyServerDatagram(msg: SizeBufLike) {
  const datagram = sv.datagram;

  // copy the server datagram if there is space
  if (msg.cursize + datagram.cursize < msg.maxsize) {
    SZ_Write(msg, datagram.data, datagram.cursize);
    return;
  }

  // An overflow cleared sv.datagram, or cursize was reset without
  // SV_ClearDatagram: the marks can't be trusted, so id's all-or-nothing
  if (
    datagram.overflowed || sv_datagram_nummarks === 0 ||
    sv_datagram_marks[sv_datagram_nummarks - 1] > datagram.cursize
  ) {
    return;
  }

  let end = 0;
  for (let i = 0; i < sv_datagram_nummarks; i++) {
    const mark = sv_datagram_marks[i];
    if (msg.cursize + mark >= msg.maxsize) { // id's strict < above
      break;
    }
    end = mark;
  }

  if (end > 0) {
    SZ_Write(msg, datagram.data, end);
  }
}

/** Make sure the event gets sent to all clients */
export function SV_StartParticle(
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
  SV_MarkDatagram(); // PROTO-1: message boundary, not in C
  MSG_WriteByte(sv.datagram, svc_particle);
  MSG_WriteCoord(sv.datagram, org[0]);
  MSG_WriteCoord(sv.datagram, org[1]);
  MSG_WriteCoord(sv.datagram, org[2]);
  for (let i = 0; i < 3; i++) {
    let v = (dir[i] * 16) | 0;
    if (v > 127) {
      v = 127;
    } else if (v < -128) {
      v = -128;
    }
    MSG_WriteChar(sv.datagram, v);
  }

  MSG_WriteByte(sv.datagram, count);
  MSG_WriteByte(sv.datagram, color);
  SV_MarkDatagram(); // PROTO-1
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
 */
export function SV_StartSound(
  entity: edict_t,
  channel: number,
  sample: string,
  volume: number,
  attenuation: number,
) {
  // C calls Sys_Error for these. Like Ironwail, Host_Error: a bad QuakeC
  // sound() call ends the map, not the program. Quakespasm-Spiked
  // SV_StartSound2 clamps a loud one and takes channels 8 to 255.

  if (volume < 0) {
    server_context.Host_Error("SV_StartSound: volume = " + volume);
  } else if (volume > 255) {
    Con_Printf("SV_StartSound: volume = " + volume + "\n");
    volume = 255;
  }

  if (attenuation < 0 || attenuation > 4) {
    server_context.Host_Error("SV_StartSound: attenuation = " + attenuation);
  }

  if (channel < 0 || channel > 255) {
    server_context.Host_Error("SV_StartSound: channel = " + channel);
  } else if (channel > 7) {
    Con_DPrintf("SV_StartSound: channel = " + channel + "\n");
  }

  // Ironwail's MAX_DATAGRAM-21, the largest svc_sound (C: -16)
  if (sv.datagram.cursize > MAX_DATAGRAM - 21) {
    return;
  }

  // find precache number for sound
  let sound_num;
  for (
    sound_num = 1;
    sound_num < MAX_SOUNDS && sv.sound_precache[sound_num];
    sound_num++
  ) {
    if (sample === sv.sound_precache[sound_num]) {
      break;
    }
  }

  if (sound_num === MAX_SOUNDS || sv.sound_precache[sound_num] == null) {
    Con_Printf("SV_StartSound: " + sample + " not precacheed\n");
    return;
  }

  // NUM_FOR_EDICT -- entity index in edicts array
  const ent = NUM_FOR_EDICT(entity);

  let field_mask = 0;
  if (volume !== DEFAULT_SOUND_PACKET_VOLUME) {
    field_mask |= SND_VOLUME;
  }
  if (attenuation !== DEFAULT_SOUND_PACKET_ATTENUATION) {
    field_mask |= SND_ATTENUATION;
  }

  //johnfitz -- PROTOCOL_FITZQUAKE (Quakespasm-Spiked sv_main.c; Ironwail
  // sets SND_LARGESOUND for a channel past 7, which loses it): entity numbers
  // past 8191, channels past 7 and sound numbers past 255 don't fit
  // NetQuake's fields
  if (ent >= 8192 || channel >= 8) {
    field_mask |= SND_LARGEENTITY;
  }
  if (sound_num >= 256) {
    field_mask |= SND_LARGESOUND;
  }
  //johnfitz

  // directed messages go only to the entity they are targeted on
  SV_MarkDatagram(); // PROTO-1: message boundary, not in C
  MSG_WriteByte(sv.datagram, svc_sound);
  MSG_WriteByte(sv.datagram, field_mask);
  if (field_mask & SND_VOLUME) {
    MSG_WriteByte(sv.datagram, volume);
  }
  if (field_mask & SND_ATTENUATION) {
    MSG_WriteByte(sv.datagram, (attenuation * 64) | 0);
  }

  //johnfitz -- PROTOCOL_FITZQUAKE
  if (field_mask & SND_LARGEENTITY) {
    MSG_WriteShort(sv.datagram, ent);
    MSG_WriteByte(sv.datagram, channel);
  } else {
    MSG_WriteShort(sv.datagram, (ent << 3) | channel);
  }
  if (field_mask & SND_LARGESOUND) {
    MSG_WriteShort(sv.datagram, sound_num);
  } else {
    MSG_WriteByte(sv.datagram, sound_num);
  }
  //johnfitz
  for (let i = 0; i < 3; i++) {
    MSG_WriteCoord(
      sv.datagram,
      entity.v.origin[i] + 0.5 * (entity.v.mins[i] + entity.v.maxs[i]),
    );
  }
  SV_MarkDatagram(); // PROTO-1
}

// SV_LocalSound - for 2021 rerelease
//
// Ported from Ironwail's sv_main.c.
export function SV_LocalSound(client: client_t, sample: string) {
  let sound_num;
  for (
    sound_num = 1;
    sound_num < MAX_SOUNDS && sv.sound_precache[sound_num];
    sound_num++
  ) {
    if (sample === sv.sound_precache[sound_num]) {
      break;
    }
  }

  if (sound_num === MAX_SOUNDS || sv.sound_precache[sound_num] == null) {
    Con_Printf("SV_LocalSound: %s not precached\n", sample);
    return;
  }

  let field_mask = 0;
  if (sound_num >= 256) {
    field_mask = SND_LARGESOUND;
  }

  if (client.message.cursize > client.message.maxsize - 4) {
    return;
  }

  MSG_WriteByte(client.message, svc_localsound);
  MSG_WriteByte(client.message, field_mask);
  if (field_mask & SND_LARGESOUND) {
    MSG_WriteShort(client.message, sound_num);
  } else {
    MSG_WriteByte(client.message, sound_num);
  }
}

// PRINTS (host.c)

/** Sends text across to be displayed */
export function SV_ClientPrintf(
  client: client_t,
  fmt: string,
  ...args: unknown[]
): void {
  // Format the string
  let msg = fmt;
  if (args.length > 0) {
    // String() is the ToString replace() applies to the callback's result.
    msg = fmt.replace(/%s/g, () => String(args.shift() || ""));
  }

  MSG_WriteByte(client.message, svc_print);
  MSG_WriteString(client.message, msg);
}

/** Sends text to all active clients */
export function SV_BroadcastPrintf(fmt: string, ...args: unknown[]): void {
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
    MSG_WriteByte(client.message, svc_print);
    MSG_WriteString(client.message, msg);
  }
}

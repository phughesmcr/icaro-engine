// Origin: Icaro; QuakeSpasm Quake/cl_demo.c; QuakeSpasm Quake/sv_main.c; Ironwail Quake/sv_main.c; Quakespasm-Spiked Quake/cl_demo.c
// The demo writer: turns what the client has parsed from an Icaro server into
// the messages of protocol 999 (docs/design/demo-recording.md), which
// QuakeSpasm and Ironwail play. Nothing here reads a message; clParseServerMessage
// calls recBeginMessage, recBeginCmd and recEndCmd around each command and
// recEndMessage after the last, and the recorder works from the parsed state.
// Deviation: protocol 999 has no entity tint, so an entity's `.colormod`
// (PE_COLORMOD) is not recorded and a recorded demo plays untinted. Nor has it
// an attachment (PE_TAGINFO), whose origin is an offset from the parent, so an
// attached entity is left out of the recording.

import {
  ENTALPHA_DEFAULT,
  ENTSCALE_DEFAULT,
  MAX_CL_BASE_STATS,
  MAX_CL_STATS,
  MAX_LIGHTSTYLES,
  MAX_MSGLEN,
  STAT_ACTIVEWEAPON,
  STAT_AMMO,
  STAT_ARMOR,
  STAT_CELLS,
  STAT_HEALTH,
  STAT_IDEALPITCH,
  STAT_ITEMS,
  STAT_NAILS,
  STAT_PING,
  STAT_ROCKETS,
  STAT_SHELLS,
  STAT_VIEWHEIGHT,
  STAT_WEAPON,
  STAT_WEAPONFRAME,
} from "../../sim/limits.ts";
import {
  B_ALPHA,
  B_LARGEFRAME,
  B_LARGEMODEL,
  B_SCALE,
  DEFAULT_VIEWHEIGHT,
  PRFL_INT32COORD,
  PRFL_SHORTANGLE,
  PROTOCOL_RMQ,
  PS_NOLERP,
  SU_AMMO2,
  SU_ARMOR,
  SU_ARMOR2,
  SU_CELLS2,
  SU_EXTEND1,
  SU_EXTEND2,
  SU_IDEALPITCH,
  SU_INWATER,
  SU_ITEMS,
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
  svc_clientdata,
  svc_deltapacketentities,
  svc_disconnect,
  svc_fog,
  svc_icaro_baseline,
  svc_icaro_static,
  svc_icaro_stopsound,
  svc_packetentities,
  svc_playerinfo,
  svc_serverinfo,
  svc_setview,
  svc_signonnum,
  svc_skybox,
  svc_spawnbaseline,
  svc_spawnbaseline2,
  svc_spawnstatic,
  svc_spawnstatic2,
  svc_stufftext,
  svc_time,
  svc_updatecolors,
  svc_updatefrags,
  svc_updatename,
  svc_updatestat,
  U_ALPHA,
  U_ANGLE1,
  U_ANGLE2,
  U_ANGLE3,
  U_COLORMAP,
  U_EFFECTS,
  U_EXTEND1,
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
  U_SIGNAL,
  U_SKIN,
} from "../../net/protocol/protocol_defs.ts";
import type { PacketEntities } from "../../net/protocol/packet_entities.ts";
import { msgState } from "../../net/msg_read.ts";
import { conPrintf } from "../../console/print.ts";
import { qFormatFloat } from "../../vm/qc_sprintf.ts";
import { comArgsState } from "../../console/args_state.ts";
import {
  cl,
  clEntities,
  clLightstyle,
  cls,
  clStaticEntities,
} from "../session.ts";
import {
  clGetEntityFrame,
  clGetPredictedPlayer,
  clGetServerSequence,
} from "../predict/prediction.ts";
import { clEntityLerpFinishByte, clEntityScale } from "./parse/entity_ext.ts";
import type { EntityState } from "../../sim/entity_types.ts";
import { EF_ADDITIVE } from "../../sim/model/types.ts";

// What the file holds, in 999: coordinates are int32 in 1/16 (Icaro's are
// floats, each rounded to the nearest) and angles are shorts, as Icaro's are.
// QuakeSpasm and Ironwail both read 999 with these two flags, and neither
// needs more.
const DEMO_FLAGS = PRFL_INT32COORD | PRFL_SHORTANGLE;

/**
 * The most players QuakeSpasm and Ironwail take (MAX_SCOREBOARD): a demo is
 * for other engines too, so it stays 16 while a dedicated room holds more
 * (ROOM_MAX_PLAYERS); a game with more players can't be recorded.
 */
export const REC_MAX_CLIENTS = 16;
/**
 * Entities from this number up are left out: it is both engines' default
 * max_edicts, past which their client stops with an error.
 */
export const REC_MAX_ENTITIES = 8192;
/** QuakeSpasm's MAX_SOUNDS and MAX_STATIC_ENTITIES (client.h) */
const REC_MAX_SOUNDS = 2048;
const REC_MAX_STATICS = 4096;
/** The messages a snapshot's entity list leaves room after, as id's server does */
const ENTITY_ROOM = 40;

// What svc commands are copied, by command number: the ones whose bytes are the
// same in Icaro's stream and in 999 except for the coordinates (which the
// reader notes, see msgNotePos), and that QuakeSpasm and
// Ironwail both read. Everything else is left out, or written from the
// parsed state (the entries marked 2), because both engines stop with an error
// at a number they don't know. test: tests/client/net/record_test.ts lists what
// both engines read, by number.
const RAW = 1;
const rawCmd = new Uint8Array(256);
for (
  const cmd of [
    5, // svc_setview
    6, // svc_sound
    8, // svc_print
    10, // svc_setangle
    12, // svc_lightstyle
    13, // svc_updatename
    14, // svc_updatefrags
    16, // svc_stopsound
    17, // svc_updatecolors
    18, // svc_particle
    19, // svc_damage
    23, // svc_temp_entity
    24, // svc_setpause
    25, // svc_signonnum
    26, // svc_centerprint
    27, // svc_killedmonster
    28, // svc_foundsecret
    29, // svc_spawnstaticsound
    30, // svc_intermission
    31, // svc_finale
    32, // svc_cdtrack
    33, // svc_sellscreen
    34, // svc_cutscene
    37, // svc_skybox
    40, // svc_bf
    41, // svc_fog
    44, // svc_spawnstaticsound2
    52, // svc_achievement
    56, // svc_localsound
  ]
) rawCmd[cmd] = RAW;

/** The commands the writer may put in a recording, by number (for tests) */
export const REC_WRITES: readonly number[] = [
  ...Array.from(rawCmd.keys()).filter((i) => rawCmd[i] === RAW),
  3, // svc_updatestat
  7, // svc_time
  9, // svc_stufftext
  11, // svc_serverinfo
  15, // svc_clientdata
  42, // svc_spawnbaseline2
  43, // svc_spawnstatic2
  2, // svc_disconnect, to end the file
];

// A growing byte buffer: the recording, and the head a recording started in the
// middle of a game begins with
class Bytes {
  data: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  len = 0;

  constructor(size: number) {
    this.data = new Uint8Array(size);
  }

  /** Makes room for `n` more bytes */
  reserve(n: number): void {
    if (this.len + n <= this.data.length) return;
    let size = Math.max(this.data.length, 1024);
    while (size < this.len + n) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(this.data.subarray(0, this.len));
    this.data = grown;
  }

  append(src: Uint8Array, from: number, to: number): void {
    this.reserve(to - from);
    this.data.set(src.subarray(from, to), this.len);
    this.len += to - from;
  }
}

const head = new Bytes(0);
const recording = new Bytes(0);
let recName = "";
let recOn = false;
/** The head is being filled: a connection before its second signon stage */
let headOn = false;
/** What record said is wrong with this game (more than 16 players) */
let recRefused = false;
/** Ends the recording; set by demo.ts (a game this can't record) */
let recFinisher: (() => void) | null = null;

export function recSetFinisher(fn: () => void): void {
  recFinisher = fn;
}

/** True while a recording is open */
export function recRecording(): boolean {
  return recOn;
}

// The message being made
const out = new Uint8Array(MAX_MSGLEN);
let pos = 0;
const hdr = new DataView(new ArrayBuffer(16));
const hdrBytes = new Uint8Array(hdr.buffer);

// where the command being copied began, and what the message has held
let capture = false;
let sawTime = false;
let sawClientdata = false;
let sawPacket = false;
let timeValue = 0;
let lastTime = -1;
// the sounds the serverinfo named, with the empty one: a local sound's bound
let soundCount = 0;
const playersSeen = new Uint8Array(REC_MAX_CLIENTS);

function wb(v: number): void {
  out[pos++] = v & 255;
}
function ws(v: number): void {
  out[pos++] = v & 255;
  out[pos++] = (v >> 8) & 255;
}
function wl(v: number): void {
  out[pos++] = v & 255;
  out[pos++] = (v >> 8) & 255;
  out[pos++] = (v >> 16) & 255;
  out[pos++] = (v >>> 24) & 255;
}
function wstr(s: string): void {
  for (let i = 0; i < s.length; i++) out[pos++] = s.charCodeAt(i) & 255;
  out[pos++] = 0;
}

/** Makes room for `n` more bytes, writing the message so far out if need be */
function room(n: number): void {
  if (pos + n > MAX_MSGLEN) commit();
}

/** Writes the message made so far to the recording and the head */
function commit(): void {
  if (pos === 0) return;
  hdr.setInt32(0, pos, true);
  for (let i = 0; i < 3; i++) hdr.setFloat32(4 + 4 * i, cl.viewangles[i], true);
  if (headOn) {
    head.append(hdrBytes, 0, 16);
    head.append(out, 0, pos);
  }
  if (recOn) {
    recording.append(hdrBytes, 0, 16);
    recording.append(out, 0, pos);
  }
  pos = 0;
}

// What a client in 999 holds for each entity's baseline, as the baselines
// written say. An entity with no baseline has zeros, except its scale, which
// CL_EntityNum sets to ENTSCALE_DEFAULT (cl_parse.c). Entity updates are
// written against it. Effects are not in a baseline: 0.
let bModel: Uint16Array | null = null;
let bFrame: Uint16Array;
let bColormap: Uint8Array;
let bSkin: Uint8Array;
let bAlpha: Uint8Array;
let bScale: Uint8Array;
let bOrigin: Int32Array;
let bAngles: Uint16Array;
let bHigh = 0;

function mirrorClear(): void {
  if (bModel === null) {
    bModel = new Uint16Array(REC_MAX_ENTITIES);
    bFrame = new Uint16Array(REC_MAX_ENTITIES);
    bColormap = new Uint8Array(REC_MAX_ENTITIES);
    bSkin = new Uint8Array(REC_MAX_ENTITIES);
    bAlpha = new Uint8Array(REC_MAX_ENTITIES);
    bScale = new Uint8Array(REC_MAX_ENTITIES).fill(ENTSCALE_DEFAULT);
    bOrigin = new Int32Array(3 * REC_MAX_ENTITIES);
    bAngles = new Uint16Array(3 * REC_MAX_ENTITIES);
  }
  const n = bHigh + 1;
  bModel.fill(0, 0, n);
  bFrame.fill(0, 0, n);
  bColormap.fill(0, 0, n);
  bSkin.fill(0, 0, n);
  bAlpha.fill(0, 0, n);
  bScale.fill(ENTSCALE_DEFAULT, 0, n);
  bOrigin.fill(0, 0, 3 * n);
  bAngles.fill(0, 0, 3 * n);
  bHigh = 0;
}

// The last fog and skybox, which a recording started in the middle of a game
// begins with
const lastFog = new Uint8Array(7);
let lastFogOn = false;
const lastSky = new Uint8Array(257);
let lastSkyLen = 0;

/** An angle in degrees as a 999 short (PRFL_SHORTANGLE) */
function angle16(a: number): number {
  return Math.round(a * (65536 / 360)) & 65535;
}

const _coordBytes = new Uint8Array(4);
const _coordView = new DataView(_coordBytes.buffer);

/** A coordinate as 999's int32 in 1/16 */
function coord16(v: number): number {
  return Math.round(v * 16) | 0;
}

/**
 * Called at the start of each message of a server's stream. True if the message
 * is being written down.
 */
export function recBeginMessage(): boolean {
  headOn = cls.demoplayback === false && cls.signon < 2;
  capture = recOn || headOn;
  pos = 0;
  msgState.msgNoteOn = false;
  sawTime = false;
  sawClientdata = false;
  sawPacket = false;
  playersSeen.fill(0);
  return capture;
}

/** Called before a command is handled, with its number */
export function recBeginCmd(cmd: number): void {
  if (rawCmd[cmd] === RAW) {
    msgState.msgNoteOn = true;
    msgState.msgNoteCount = 0;
  }
}

/**
 * Called after a command was handled: `start` is where it began in the message
 * (its number's byte) and `end` where it ended. Also called for fog and
 * skybox while nothing is written, which a later recording starts with.
 */
export function recEndCmd(cmd: number, start: number, end: number): void {
  const noted = msgState.msgNoteOn;
  msgState.msgNoteOn = false;
  const src = msgState.netMessage.data;

  if (capture === false) {
    if (cmd === svc_fog && end - start === 7) {
      lastFog.set(src.subarray(start, end));
      lastFogOn = true;
    } else if (cmd === svc_skybox) {
      keepSky(src, start, end);
    }
    return;
  }

  if (noted) {
    copyCmd(cmd, src, start, end);
    return;
  }

  switch (cmd) {
    case svc_updatestat:
      writeStat(src[start + 1], src, start + 2);
      break;
    case svc_time:
      sawTime = true;
      timeValue = cl.mtime[0];
      break;
    case svc_stufftext:
      writeStuff(src, start + 1, end);
      break;
    case svc_clientdata:
      sawClientdata = true;
      break;
    case svc_packetentities:
    case svc_deltapacketentities:
      sawPacket = true;
      break;
    case svc_playerinfo:
      if (src[start + 1] < REC_MAX_CLIENTS) playersSeen[src[start + 1]] = 1;
      break;
    case svc_icaro_baseline: // recorded as FitzQuake's wide kind
    case svc_spawnbaseline:
    case svc_spawnbaseline2: {
      const num = src[start + 1] | (src[start + 2] << 8);
      if (num < REC_MAX_ENTITIES) {
        writeBaseline(svc_spawnbaseline2, num, clEntities[num].baseline);
      }
      break;
    }
    case svc_icaro_stopsound: { // 999's entity and channel share a short
      const entity = src[start + 1] | (src[start + 2] << 8);
      const channel = src[start + 3];
      if (entity >= 4096 || channel >= 8) break;
      room(3);
      wb(16);
      ws((entity << 3) | channel);
      break;
    }
    case svc_icaro_static:
    case svc_spawnstatic:
    case svc_spawnstatic2:
      // both engines stop at more than MAX_STATIC_ENTITIES
      if (cl.numStatics > REC_MAX_STATICS) break;
      writeBaseline(
        svc_spawnstatic2,
        -1,
        clStaticEntities[cl.numStatics - 1].baseline,
      );
      break;
  }
}

/** Copies one command with its coordinates rewritten */
function copyCmd(
  cmd: number,
  src: Uint8Array,
  start: number,
  end: number,
): void {
  const n = msgState.msgNoteCount;
  if (cmd === svc_fog && end - start === 7) {
    lastFog.set(src.subarray(start, end));
    lastFogOn = true;
  } else if (cmd === svc_skybox) {
    keepSky(src, start, end);
  }
  // what a command may carry that the other engines don't read
  switch (cmd) {
    case 6: { // svc_sound: Icaro's SND_LOOPING and the FTE flags are not in 999
      const mask = src[start + 1];
      if ((mask & ~0x1b) !== 0) return;
      // past the volume and attenuation: the entity (a Host_Error above
      // max_edicts, as the sound number is above MAX_SOUNDS)
      let at = start + 2 + (mask & 1) + ((mask >> 1) & 1);
      let entity;
      if ((mask & 8) !== 0) {
        entity = src[at] | (src[at + 1] << 8);
        at += 3;
      } else {
        entity = (src[at] | (src[at + 1] << 8)) >> 3;
        at += 2;
      }
      const sound = (mask & 16) !== 0 ? src[at] | (src[at + 1] << 8) : src[at];
      if (entity >= REC_MAX_ENTITIES || sound >= REC_MAX_SOUNDS) return;
      break;
    }
    case 56: { // svc_localsound: both engines read the precache entry unchecked
      const sound = (src[start + 1] & 16) !== 0 ?
        src[start + 2] | (src[start + 3] << 8) :
        src[start + 2];
      if (sound === 0 || sound >= soundCount) return;
      break;
    }
    case 12: // svc_lightstyle: both engines stop at a style past 63
      if (src[start + 1] >= MAX_LIGHTSTYLES) return;
      break;
    case 13:
    case 14:
    case 17: // names, frags and colours of players past 15 are not read
      if (src[start + 1] >= REC_MAX_CLIENTS) return;
      break;
    case 23: // svc_temp_entity: id's 0 to 13 and nothing else, by their lengths
      if (tempEntityLength(src[start + 1]) !== end - start) return;
      break;
  }
  room(end - start + n + 8);
  let from = start;
  for (let i = 0; i < n; i++) {
    const where = msgState.msgNotePos[i]; // an offset in the message, as `start` is
    while (from < where) out[pos++] = src[from++];
    // a coordinate (the angles are shorts in both layouts): Icaro's float
    // becomes 999's int32 in 1/16
    _coordBytes[0] = src[from];
    _coordBytes[1] = src[from + 1];
    _coordBytes[2] = src[from + 2];
    _coordBytes[3] = src[from + 3];
    from += 4;
    wl(coord16(_coordView.getFloat32(0, true)));
  }
  while (from < end) out[pos++] = src[from++];
}

/** The length of a temporary entity message that both engines read, or -1 */
function tempEntityLength(type: number): number {
  switch (type) {
    case 5: // TE_LIGHTNING1
    case 6: // TE_LIGHTNING2
    case 9: // TE_LIGHTNING3
    case 13: // TE_BEAM
      return 2 + 2 + 24;
    case 12: // TE_EXPLOSION2: and a colour start and length
      return 2 + 12 + 2;
    case 0: // TE_SPIKE
    case 1: // TE_SUPERSPIKE
    case 2: // TE_GUNSHOT
    case 3: // TE_EXPLOSION
    case 4: // TE_TAREXPLOSION
    case 7: // TE_WIZSPIKE
    case 8: // TE_KNIGHTSPIKE
    case 10: // TE_LAVASPLASH
    case 11: // TE_TELEPORT
      return 2 + 12;
    default:
      return -1;
  }
}

function keepSky(src: Uint8Array, start: number, end: number): void {
  lastSkyLen = Math.min(end - start, lastSky.length);
  lastSky.set(src.subarray(start, start + lastSkyLen));
  lastSky[lastSkyLen - 1] = 0;
}

// the stuffed text of a message that has no end of line yet
let stuffTail = "";
// The commands a recording keeps from stuffed text. Any other, from a server
// that need not be trusted, would run in the player's engine when the recording
// plays. These are the commands and cvars that Icaro lets a server run
// (SERVER_OK, see cmdServerMayRun) and that QuakeSpasm and Ironwail both have:
// the view (bf, v_cshift), fog, the sky (sky, r_skyfog), the screen size and
// the buttons a server lets go (-forward, -strafe, -attack). Icaro's own
// (skyroom, _movevars, menu_invite) and the ones that would end or change the
// player's game (disconnect, reconnect, color, teamplay) are not here.
const STUFF_ALLOWED = new Set([
  "bf",
  "v_cshift",
  "fog",
  "sky",
  "r_skyfog",
  "sizeup",
  "sizedown",
  "-forward",
  "-strafe",
  "-attack",
]);
// the comments Icaro's reader takes lines from (stufftext.ts); 999's
// Cmd_TokenizeString skips a line from "//", so they run nothing there
const STUFF_COMMENTS = new Set([
  "//st",
  "//sts",
  "//v_water",
  "//fullserverinfo",
  "//svi",
]);

/**
 * Whether a line of stuffed text only runs allowed commands. The engines'
 * Cbuf_Execute ends a statement at a `;` outside quotes (so even in a
 * comment), and the line's first word names its command.
 * @see QuakeSpasm Quake/cmd.c Cbuf_Execute
 */
function stuffLineAllowed(line: string): boolean {
  let quotes = 0;
  let from = 0;
  for (let i = 0; i <= line.length; i++) {
    const c = i < line.length ? line.charCodeAt(i) : 59;
    if (c === 34) quotes++;
    // the line's end ends its last statement even inside an open quote
    if (i < line.length && (c !== 59 || (quotes & 1) !== 0)) continue;
    // the first word: the engines read characters up to a space as one
    let a = from;
    while (a < i && line.charCodeAt(a) <= 32) a++;
    let b = a;
    while (b < i && line.charCodeAt(b) > 32) b++;
    from = i + 1;
    if (a === b) continue; // an empty statement
    const name = line.substring(a, b).toLowerCase();
    if (!STUFF_ALLOWED.has(name) && !STUFF_COMMENTS.has(name)) return false;
  }
  return true;
}

function writeStuff(src: Uint8Array, from: number, end: number): void {
  let text = stuffTail;
  for (let i = from; i < end && src[i] !== 0; i++) {
    text += String.fromCharCode(src[i]);
  }
  const last = text.lastIndexOf("\n");
  if (last === -1) {
    stuffTail = text.substring(0, 1023);
    return;
  }
  stuffTail = text.substring(last + 1);
  let keep = "";
  for (const line of text.substring(0, last + 1).split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "" && stuffLineAllowed(trimmed)) keep += trimmed + "\n";
  }
  if (keep !== "") writeStuffLines(keep);
}

function writeStuffLines(text: string): void {
  // a message's string is at most 1000 bytes here (both engines read up to
  // 2047), and a stuffed line runs up to 1023, the Cbuf_Execute line buffer;
  // the lines are whole, so each message is cut at a line, and a line too
  // long for one is left out
  while (text !== "") {
    let n = text.length;
    if (n >= 1000) n = text.lastIndexOf("\n", 999) + 1;
    if (n === 0) {
      const at = text.indexOf("\n");
      text = at === -1 ? "" : text.substring(at + 1);
      continue;
    }
    room(n + 2);
    wb(svc_stufftext);
    wstr(text.substring(0, n));
    text = text.substring(n);
  }
}

/** A stat: the 32 that both engines have go as they are, the rest as //st lines */
function writeStat(i: number, src: Uint8Array, at: number): void {
  if (i === STAT_PING) return; // Icaro's own, under STAT_ITEMS's number
  const value = src[at] | (src[at + 1] << 8) | (src[at + 2] << 16) |
    (src[at + 3] << 24);
  writeStatValue(i, value);
}

function writeStatValue(i: number, value: number): void {
  if (i < MAX_CL_BASE_STATS) {
    room(6);
    wb(svc_updatestat);
    wb(i);
    wl(value);
  } else if (i < MAX_CL_STATS) {
    writeStuffLines("//st " + i + " " + value + "\n");
  }
}

/** svc_spawnbaseline2 or svc_spawnstatic2, and the baseline a client then holds */
function writeBaseline(cmd: number, num: number, s: EntityState): void {
  const model = s.modelindex & 0xffff;
  const frame = s.frame & 0xffff;
  let bits = 0;
  if (model > 255) bits |= B_LARGEMODEL;
  if (frame > 255) bits |= B_LARGEFRAME;
  if (s.alpha !== ENTALPHA_DEFAULT) bits |= B_ALPHA;
  if (s.scale !== ENTSCALE_DEFAULT) bits |= B_SCALE;
  // both engines stop at a colormap past the player count, whichever message
  // it comes in
  const colormap = s.colormap > cl.maxclients ? 0 : s.colormap & 255;
  room(40);
  wb(cmd);
  if (num >= 0) ws(num);
  wb(bits);
  if (bits & B_LARGEMODEL) ws(model);
  else wb(model);
  if (bits & B_LARGEFRAME) ws(frame);
  else wb(frame);
  wb(colormap);
  wb(s.skin);
  for (let i = 0; i < 3; i++) {
    wl(coord16(s.origin[i]));
    ws(angle16(s.angles[i]));
  }
  if (bits & B_ALPHA) wb(s.alpha);
  if (bits & B_SCALE) wb(s.scale);

  if (num >= 0 && num < REC_MAX_ENTITIES) {
    if (bModel === null) mirrorClear();
    if (num > bHigh) bHigh = num;
    bModel![num] = model;
    bFrame[num] = frame;
    bColormap[num] = colormap;
    bSkin[num] = s.skin & 255;
    bAlpha[num] = s.alpha & 255;
    bScale[num] = s.scale & 255;
    for (let i = 0; i < 3; i++) {
      bOrigin[3 * num + i] = coord16(s.origin[i]);
      bAngles[3 * num + i] = angle16(s.angles[i]);
    }
  }
}

/**
 * Called from clParseServerInfo with what it parsed: a new level starts the
 * signon again, in the recording as in a head.
 */
export function recServerInfo(
  maxclients: number,
  gametype: number,
  levelname: string,
  models: readonly string[],
  sounds: readonly string[],
): void {
  if (cls.demoplayback === true) return;
  soundCount = sounds.length;
  head.len = 0;
  headOn = cls.signon < 2;
  capture = recOn || headOn;
  lastTime = -1;
  lastFogOn = false;
  lastSkyLen = 0;
  stuffTail = "";
  if (bModel !== null) mirrorClear();
  recRefused = false;
  if (maxclients > REC_MAX_CLIENTS) {
    // both engines stop at more than 16 players
    recRefused = true;
    if (recOn) {
      conPrintf(
        "Can't record more than %i players (this game has %i): other engines can't play it\n",
        REC_MAX_CLIENTS,
        maxclients,
      );
      recFinisher?.();
    }
    return;
  }
  if (capture === false) return;
  let size = 20 + levelname.length;
  for (let i = 1; i < models.length; i++) size += models[i].length + 1;
  for (let i = 1; i < sounds.length; i++) size += sounds[i].length + 1;
  if (size + pos > MAX_MSGLEN) return;
  commit();
  wb(svc_serverinfo);
  wl(PROTOCOL_RMQ);
  wl(DEMO_FLAGS);
  wb(maxclients);
  wb(gametype);
  wstr(levelname);
  for (let i = 1; i < models.length; i++) wstr(models[i]);
  wb(0);
  for (let i = 1; i < sounds.length; i++) wstr(sounds[i]);
  wb(0);
}

/** Forgets the head, as clClearSignons forgets the signon */
export function recClearSignons(): void {
  head.len = 0;
}

/** Called at the end of each message: the snapshot, then the message out */
export function recEndMessage(): void {
  if (capture === false) return;
  capture = false;
  if (sawPacket === true && recRefused === false) writeSnapshot();
  else if (sawClientdata === true) writeClientdata();
  commit();
}

function writeSnapshot(): void {
  const frame = clGetEntityFrame(clGetServerSequence());
  // a time is never repeated, and a snapshot with no entity list is not made
  if (frame.invalid === true || sawTime === false || timeValue <= lastTime) {
    return;
  }
  // svc_time comes first
  room(5 + 80);
  out.copyWithin(5, 0, pos);
  pos += 5;
  const end = pos;
  pos = 0;
  wb(svc_time);
  hdr.setFloat32(0, timeValue, true);
  out[pos++] = hdrBytes[0];
  out[pos++] = hdrBytes[1];
  out[pos++] = hdrBytes[2];
  out[pos++] = hdrBytes[3];
  pos = end;
  lastTime = timeValue;

  if (sawClientdata === true) writeClientdata();

  // players first, as the entities 1 to maxclients
  for (let j = 0; j < cl.maxclients && j < REC_MAX_CLIENTS; j++) {
    if (playersSeen[j] === 0) continue;
    if (pos + 2 * ENTITY_ROOM > MAX_MSGLEN) return; // writePlayer's two
    writePlayer(j);
  }
  writeEntities(frame.packetEntities);
}

const _angles = new Float32Array(3);

function writePlayer(j: number): void {
  const p = clGetPredictedPlayer(j);
  if (p === null) return;
  const num = j + 1;
  const isView = num === cl.viewentity;
  // the view's own player is sent without a model too, as id's
  // SV_WriteEntitiesToClient does: an intermission takes its model away and
  // looks from its origin
  const hidden = p.modelindex <= 0;
  if (hidden && !isView) return;
  if (isView && (hidden || cl.intermission !== 0)) {
    // the camera's angles (vCalcIntermissionRefdef)
    _angles.set(cl.setangles);
  } else {
    // the local player's own state is the server's, not the predicted one, and
    // its command is never sent back: the view angles stand for it
    const a = num === cl.playerentity ? cl.viewangles : p.cmd.angles;
    _angles[0] = -a[0] / 3;
    _angles[1] = a[1];
    _angles[2] = 0;
  }
  // Id's client draws no entity without a model, so it leaves the origin where
  // the first such update put it. A second update in one message is always
  // placed (CL_ParseUpdate's forcelink), which moves the view to each camera of
  // a cutscene.
  for (let copies = hidden ? 2 : 1; copies > 0; copies--) {
    writeEntity(
      num,
      p.modelindex,
      p.frame,
      num,
      p.skin,
      p.effects,
      coord16(p.stateOrigin[0]),
      coord16(p.stateOrigin[1]),
      coord16(p.stateOrigin[2]),
      angle16(_angles[0]),
      angle16(_angles[1]),
      angle16(_angles[2]),
      p.alpha,
      clEntityScale(num),
      clEntityLerpFinishByte(num),
      false,
    );
  }
}

function writeEntities(pe: PacketEntities): void {
  const n = pe.numEntities;
  for (let i = 0; i < n; i++) {
    const num = pe.number[i];
    if (num === 0 || num >= REC_MAX_ENTITIES) continue;
    if (num <= cl.maxclients && num <= REC_MAX_CLIENTS) continue;
    if (pe.modelindex[i] === 0) continue; // nothing to show
    if (pe.tagEntity[i] > 0) continue; // attached: its origin is an offset
    if (pos + ENTITY_ROOM > MAX_MSGLEN) return; // left out, as id's server does
    const at = 3 * i;
    writeEntity(
      num,
      pe.modelindex[i],
      pe.frame[i],
      pe.colormap[i],
      pe.skin[i],
      pe.effects[i],
      coord16(pe.origin[at]),
      coord16(pe.origin[at + 1]),
      coord16(pe.origin[at + 2]),
      angle16(pe.angles[at]),
      angle16(pe.angles[at + 1]),
      angle16(pe.angles[at + 2]),
      pe.alpha[i],
      clEntityScale(num),
      clEntityLerpFinishByte(num),
      (pe.solid[i] & PS_NOLERP) !== 0,
    );
  }
}

/**
 * One entity as a fast update, against the baseline a client holds.
 * Effects are one byte in 999 (U_EFFECTS): bits above the eighth are cut, which
 * loses Icaro's own, and a client's baseline has none.
 * @see Ironwail Quake/sv_main.c SV_WriteEntitiesToClient
 */
function writeEntity(
  num: number,
  modelindex: number,
  frameIn: number,
  colormapIn: number,
  skinIn: number,
  effectsIn: number,
  ox: number,
  oy: number,
  oz: number,
  ax: number,
  ay: number,
  az: number,
  alpha: number,
  scale: number,
  lerp: number,
  step: boolean,
): void {
  const model = modelindex & 0xffff;
  if (bModel === null) mirrorClear();
  const frame = frameIn & 0xffff;
  const colormap = colormapIn > cl.maxclients ? 0 : colormapIn & 255;
  const skin = skinIn & 255;
  // one byte, and not EF_ADDITIVE: bit 32 is the rerelease's pent light in 999
  const effects = effectsIn & 255 & ~EF_ADDITIVE;
  const o = 3 * num;

  let bits = 0;
  if (ox !== bOrigin[o]) bits |= U_ORIGIN1;
  if (oy !== bOrigin[o + 1]) bits |= U_ORIGIN2;
  if (oz !== bOrigin[o + 2]) bits |= U_ORIGIN3;
  if (ax !== bAngles[o]) bits |= U_ANGLE1;
  if (ay !== bAngles[o + 1]) bits |= U_ANGLE2;
  if (az !== bAngles[o + 2]) bits |= U_ANGLE3;
  if (step) bits |= U_NOLERP; // QuakeSpasm's U_STEP: MOVETYPE_STEP, bit 5
  if (colormap !== bColormap[num]) bits |= U_COLORMAP;
  if (skin !== bSkin[num]) bits |= U_SKIN;
  if (frame !== bFrame[num]) {
    bits |= U_FRAME;
    if ((frame & 0xff00) !== 0) bits |= U_FRAME2;
  }
  if (effects !== 0) bits |= U_EFFECTS;
  if (model !== bModel![num]) {
    bits |= U_MODEL;
    if ((model & 0xff00) !== 0) bits |= U_MODEL2;
  }
  if (alpha !== bAlpha[num]) bits |= U_ALPHA;
  if (scale !== bScale[num]) bits |= U_SCALE;
  if (lerp !== 0) bits |= U_LERPFINISH;
  if (bits >= 65536) bits |= U_EXTEND1;
  if (num >= 256) bits |= U_LONGENTITY;
  if (bits >= 256) bits |= U_MOREBITS;

  wb(bits | U_SIGNAL);
  if (bits & U_MOREBITS) wb(bits >> 8);
  if (bits & U_EXTEND1) wb(bits >> 16);
  if (bits & U_LONGENTITY) ws(num);
  else wb(num);
  if (bits & U_MODEL) wb(model);
  if (bits & U_FRAME) wb(frame);
  if (bits & U_COLORMAP) wb(colormap);
  if (bits & U_SKIN) wb(skin);
  if (bits & U_EFFECTS) wb(effects);
  if (bits & U_ORIGIN1) wl(ox);
  if (bits & U_ANGLE1) ws(ax);
  if (bits & U_ORIGIN2) wl(oy);
  if (bits & U_ANGLE2) ws(ay);
  if (bits & U_ORIGIN3) wl(oz);
  if (bits & U_ANGLE3) ws(az);
  if (bits & U_ALPHA) wb(alpha);
  if (bits & U_SCALE) wb(scale);
  if (bits & U_FRAME2) wb(frame >> 8);
  if (bits & U_MODEL2) wb(model >> 8);
  if (bits & U_LERPFINISH) wb(lerp);
}

// 999's stats are two bytes (SU_*2): a bigger count stops at 65535, not wraps
function recStat(i: number): number {
  return Math.max(0, Math.min(0xFFFF, cl.stats[i]));
}

/**
 * svc_clientdata in FitzQuake's layout, from the values the client parsed.
 * @see Ironwail Quake/sv_main.c SV_WriteClientdataToMessage
 */
function writeClientdata(): void {
  room(64);
  const stats = cl.stats;
  let bits = SU_ITEMS;
  if (cl.viewheight !== DEFAULT_VIEWHEIGHT) bits |= SU_VIEWHEIGHT;
  if (cl.idealpitch !== 0) bits |= SU_IDEALPITCH;
  if (cl.onground) bits |= SU_ONGROUND;
  if (cl.inwater) bits |= SU_INWATER;
  for (let i = 0; i < 3; i++) {
    if (cl.punchangle[i] !== 0) bits |= SU_PUNCH1 << i;
    if (cl.mvelocity[0][i] !== 0) bits |= SU_VELOCITY1 << i;
  }
  const weaponframe = stats[STAT_WEAPONFRAME];
  if (weaponframe !== 0) bits |= SU_WEAPONFRAME;
  if (recStat(STAT_ARMOR) !== 0) bits |= SU_ARMOR;
  bits |= SU_WEAPON; // always, as the server does
  if ((recStat(STAT_WEAPON) & 0xff00) !== 0) bits |= SU_WEAPON2;
  if ((recStat(STAT_ARMOR) & 0xff00) !== 0) bits |= SU_ARMOR2;
  if ((recStat(STAT_AMMO) & 0xff00) !== 0) bits |= SU_AMMO2;
  if ((recStat(STAT_SHELLS) & 0xff00) !== 0) bits |= SU_SHELLS2;
  if ((recStat(STAT_NAILS) & 0xff00) !== 0) bits |= SU_NAILS2;
  if ((recStat(STAT_ROCKETS) & 0xff00) !== 0) bits |= SU_ROCKETS2;
  if ((recStat(STAT_CELLS) & 0xff00) !== 0) bits |= SU_CELLS2;
  if ((weaponframe & 0xff00) !== 0) bits |= SU_WEAPONFRAME2;
  if (cl.viewent.alpha !== ENTALPHA_DEFAULT) bits |= SU_WEAPONALPHA;
  // the bytes above the first two follow only when named, as the server does
  if (bits >= 1 << 24) bits |= SU_EXTEND2;
  if (bits >= 65536) bits |= SU_EXTEND1;

  wb(svc_clientdata);
  ws(bits);
  if (bits & SU_EXTEND1) wb(bits >> 16);
  if (bits & SU_EXTEND2) wb(bits >> 24);
  if (bits & SU_VIEWHEIGHT) wb(cl.viewheight);
  if (bits & SU_IDEALPITCH) wb(cl.idealpitch);
  for (let i = 0; i < 3; i++) {
    if (bits & (SU_PUNCH1 << i)) wb(cl.punchangle[i]);
    if (bits & (SU_VELOCITY1 << i)) {
      // a signed byte of 1/16 units, clamped as the server does
      wb(Math.max(-128, Math.min(127, Math.trunc(cl.mvelocity[0][i] / 16))));
    }
  }
  wl(cl.items);
  if (bits & SU_WEAPONFRAME) wb(weaponframe);
  if (bits & SU_ARMOR) wb(recStat(STAT_ARMOR));
  wb(recStat(STAT_WEAPON));
  ws(stats[STAT_HEALTH]);
  wb(recStat(STAT_AMMO));
  wb(recStat(STAT_SHELLS));
  wb(recStat(STAT_NAILS));
  wb(recStat(STAT_ROCKETS));
  wb(recStat(STAT_CELLS));
  const active = stats[STAT_ACTIVEWEAPON];
  // a mission pack's stat is a bit, and the message carries its number
  wb(
    comArgsState.missionPack === false || active <= 0 ?
      active :
      31 - Math.clz32(active),
  );
  if (bits & SU_WEAPON2) wb(recStat(STAT_WEAPON) >> 8);
  if (bits & SU_ARMOR2) wb(recStat(STAT_ARMOR) >> 8);
  if (bits & SU_AMMO2) wb(recStat(STAT_AMMO) >> 8);
  if (bits & SU_SHELLS2) wb(recStat(STAT_SHELLS) >> 8);
  if (bits & SU_NAILS2) wb(recStat(STAT_NAILS) >> 8);
  if (bits & SU_ROCKETS2) wb(recStat(STAT_ROCKETS) >> 8);
  if (bits & SU_CELLS2) wb(recStat(STAT_CELLS) >> 8);
  if (bits & SU_WEAPONFRAME2) wb(weaponframe >> 8);
  if (bits & SU_WEAPONALPHA) wb(cl.viewent.alpha);
  // Ironwail's resend (Alkaline 1.1 keeps the weapon in bits, which a byte
  // cuts): the stat whole, as a 32-bit svc_updatestat
  if (comArgsState.missionPack === false && (active & 0xff) !== active) {
    writeStatValue(STAT_ACTIVEWEAPON, active);
  }
}

// ---- starting and ending a recording

/**
 * Opens a recording. `connected`: the game is already running, so the
 * recording begins with the signon as it was kept and then the state the
 * game is in now.
 * @see QuakeSpasm Quake/cl_demo.c CL_Record_f
 */
export function recBegin(
  name: string,
  track: number,
  connected: boolean,
): void {
  recording.len = 0;
  recName = name;
  const line = String(track) + "\n";
  recording.reserve(65536);
  for (let i = 0; i < line.length; i++) {
    recording.data[recording.len++] = line.charCodeAt(i);
  }
  recOn = true;
  lastTime = -1;
  if (connected) {
    recording.append(head.data, 0, head.len);
    writeConnectedState();
  }
}

/** Whether the connected game can be recorded; says why not */
export function recCanRecord(): boolean {
  if (cl.maxclients > REC_MAX_CLIENTS) {
    conPrintf(
      "Can't record a game of more than %i players (this one has %i): other engines can't play it\n",
      REC_MAX_CLIENTS,
      cl.maxclients,
    );
    return false;
  }
  return true;
}

/**
 * What a recording started in the middle of a game holds after the signon:
 * names, frags, colours, light styles, stats, fog, the sky and the view.
 */
function writeConnectedState(): void {
  headOn = false;
  pos = 0;
  for (let i = 0; i < cl.maxclients; i++) {
    room(80);
    wb(svc_updatename);
    wb(i);
    wstr(cl.scores[i].name);
    wb(svc_updatefrags);
    wb(i);
    ws(cl.scores[i].frags);
    wb(svc_updatecolors);
    wb(i);
    wb(cl.scores[i].colors);
    if (pos > MAX_MSGLEN - 200) commit();
  }
  for (let i = 0; i < MAX_LIGHTSTYLES && i < clLightstyle.length; i++) {
    const map = clLightstyle[i].map;
    if (map === "") continue;
    room(map.length + 4);
    wb(12); // svc_lightstyle
    wb(i);
    wstr(map);
  }
  // the stats a snapshot's svc_clientdata doesn't carry
  const carried = new Set([
    STAT_HEALTH,
    STAT_WEAPON,
    STAT_AMMO,
    STAT_ARMOR,
    STAT_WEAPONFRAME,
    STAT_SHELLS,
    STAT_NAILS,
    STAT_ROCKETS,
    STAT_CELLS,
    STAT_ACTIVEWEAPON,
    STAT_ITEMS,
    STAT_VIEWHEIGHT,
    STAT_IDEALPITCH,
    STAT_PING,
  ]);
  for (let i = 0; i < MAX_CL_STATS; i++) {
    if (carried.has(i)) continue;
    const value = cl.statsf[i];
    if (value !== 0) {
      if (value === Math.trunc(value)) {
        writeStatValue(i, cl.stats[i]);
      } else {
        writeStuffLines(
          "//st " + i + " " + qFormatFloat("g", 0, -1, -1, value) + "\n",
        );
      }
    }
    if (cl.statss[i] !== "") {
      // no quote or newline may end the line early
      const s = cl.statss[i].replace(/["\r\n]/g, "'");
      writeStuffLines("//sts " + i + ' "' + s + '"\n');
    }
  }
  if (lastFogOn) {
    room(8);
    for (let i = 0; i < 5; i++) wb(lastFog[i]);
    wb(0); // no fade: it is there from the first frame
    wb(0);
  }
  if (lastSkyLen > 0) {
    room(lastSkyLen + 1);
    for (let i = 0; i < lastSkyLen; i++) out[pos++] = lastSky[i];
  }
  room(16);
  // the player first, as the server sends it, then a camera
  if (cl.playerentity !== 0 && cl.playerentity !== cl.viewentity) {
    wb(svc_setview);
    ws(cl.playerentity);
  }
  wb(svc_setview);
  ws(cl.viewentity);
  wb(svc_signonnum);
  wb(3);
  commit();
  lastTime = -1;
}

/** Ends the recording: the file's bytes, or null if there is none */
export function recEnd():
  | { name: string; data: Uint8Array<ArrayBuffer> }
  | null {
  if (recOn === false) return null;
  // a disconnect, as id's CL_Stop_f writes
  pos = 0;
  wb(svc_disconnect);
  commit();
  recOn = false;
  const data = recording.data.slice(0, recording.len);
  const name = recName;
  recording.len = 0;
  return { name, data };
}

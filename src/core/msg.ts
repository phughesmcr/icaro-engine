/**
 * Wire-format message serialization and deserialization (`MSG_Write*`,
 * `MSG_Read*`) over `SizeBufLike` buffers, supporting NetQuake, FitzQuake 666,
 * RMQ 999, and `PROTOCOL_ICARO` coordinate and angle encodings.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { SZ_GetSpace } from "./sz.ts";
import { HOSTHIDDEN_RegisterPort } from "../platform/host_hidden_port.ts";
import type { SizeBufLike } from "../platform/net_framing.ts";
import {
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  type msg_anglemode_t,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  type msg_coordmode_t,
  msg_state,
} from "./msg_state.ts";

export {
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  type msg_anglemode_t,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  type msg_coordmode_t,
  type SizeBufLike,
};

// Cached scratch buffers to avoid per-call allocations (Golden Rule #4)
const floatWriteBuf = new ArrayBuffer(4);
const floatWriteView = new DataView(floatWriteBuf);
const floatWriteBytes = new Uint8Array(floatWriteBuf);
const floatReadBuf = new ArrayBuffer(4);
const floatReadView = new DataView(floatReadBuf);
const floatReadBytes = new Uint8Array(floatReadBuf);

const MSG_STRING_MAX = 2047;
const MSG_STRING_CHUNK = 512;
const readStringCodes = new Uint16Array(MSG_STRING_MAX);

function decodeStringCodes(len: number): string {
  if (len <= MSG_STRING_CHUNK) {
    return String.fromCharCode.apply(
      null,
      readStringCodes.subarray(0, len) as unknown as number[],
    );
  }
  let out = "";
  for (let offset = 0; offset < len; offset += MSG_STRING_CHUNK) {
    const end = offset + MSG_STRING_CHUNK < len ?
      offset + MSG_STRING_CHUNK :
      len;
    out += String.fromCharCode.apply(
      null,
      readStringCodes.subarray(offset, end) as unknown as number[],
    );
  }
  return out;
}

// writing functions

/** Writes a signed 8-bit integer to `sb`. */
export function MSG_WriteChar(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 1);
  sb.data[offset] = c & 0xff;
}

/** Writes an unsigned 8-bit integer to `sb`. */
export function MSG_WriteByte(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 1);
  sb.data[offset] = c & 0xff;
}

/** Writes a little-endian 16-bit integer to `sb`. */
export function MSG_WriteShort(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 2);
  sb.data[offset] = c & 0xff;
  sb.data[offset + 1] = (c >> 8) & 0xff;
}

/** Writes a little-endian 32-bit integer to `sb`. */
export function MSG_WriteLong(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 4);
  sb.data[offset] = c & 0xff;
  sb.data[offset + 1] = (c >> 8) & 0xff;
  sb.data[offset + 2] = (c >> 16) & 0xff;
  sb.data[offset + 3] = (c >> 24) & 0xff;
}

/** Writes a little-endian IEEE 754 32-bit float to `sb`. */
export function MSG_WriteFloat(sb: SizeBufLike, f: number): void {
  floatWriteView.setFloat32(0, f, true); // little-endian
  const offset = SZ_GetSpace(sb, 4);
  const data = sb.data;
  data[offset] = floatWriteBytes[0];
  data[offset + 1] = floatWriteBytes[1];
  data[offset + 2] = floatWriteBytes[2];
  data[offset + 3] = floatWriteBytes[3];
}

/** Writes a NUL-terminated byte string to `sb` (`null`/`undefined` writes `"\0"`). */
export function MSG_WriteString(
  sb: SizeBufLike,
  s: string | null | undefined,
): void {
  if (s === null || s === undefined || s.length === 0) {
    const offset = SZ_GetSpace(sb, 1);
    sb.data[offset] = 0;
    return;
  }

  const len = s.length;
  const offset = SZ_GetSpace(sb, len + 1);
  const data = sb.data;
  for (let i = 0; i < len; i++) {
    data[offset + i] = s.charCodeAt(i);
  }
  data[offset + len] = 0;
}

/** Writes an Icaro 32-bit fixed-point coordinate in 1/8 units (`Q_rint` rounded). */
export function MSG_WriteCoord(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  MSG_WriteLong(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

/** Writes a NetQuake 16-bit 13.3 fixed-point coordinate (`Q_rint` rounded). */
export function MSG_WriteCoord16(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  MSG_WriteShort(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

/** Writes an 8-bit angle (256 steps per 360 degrees, `Q_rint` rounded). */
export function MSG_WriteAngle(sb: SizeBufLike, f: number): void {
  const x = f * 256 / 360;
  MSG_WriteByte(sb, ((x > 0 ? x + 0.5 : x - 0.5) | 0) & 255);
}

/** Writes a 16-bit angle (65536 steps per 360 degrees). */
export function MSG_WriteAngle16(sb: SizeBufLike, f: number): void {
  MSG_WriteShort(sb, ((f * 65536 / 360) | 0) & 65535);
}

// reading functions

// msg_readcount, msg_badread and the net_message these read are msg_state's
// fields (msg_state.ts); NET_Init points net_message at its buffer. Each
// MSG_Read* takes the buffer and the count into locals, as nothing it calls
// can write them, and stores the count back before returning.

/** Resets `msg_readcount` and clears `msg_badread` before reading a message. */
export function MSG_BeginReading(): void {
  msg_state.msg_readcount = 0;
  msg_state.msg_badread = false;
}

/** Reads a signed 8-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadChar(): number {
  const msg = msg_state.net_message;
  const rc = msg_state.msg_readcount;
  if (rc + 1 > msg.cursize) {
    msg_state.msg_badread = true;
    return -1;
  }

  let c = msg.data[rc];
  if (c > 127) c -= 256;
  msg_state.msg_readcount = rc + 1;

  return c;
}

/** Reads an unsigned 8-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadByte(): number {
  const msg = msg_state.net_message;
  const rc = msg_state.msg_readcount;
  if (rc + 1 > msg.cursize) {
    msg_state.msg_badread = true;
    return -1;
  }

  const c = msg.data[rc];
  msg_state.msg_readcount = rc + 1;

  return c;
}

/** Reads a signed little-endian 16-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadShort(): number {
  const msg = msg_state.net_message;
  const rc = msg_state.msg_readcount;
  if (rc + 2 > msg.cursize) {
    msg_state.msg_badread = true;
    return -1;
  }

  const data = msg.data;
  let c = data[rc] + (data[rc + 1] << 8);

  if (c > 32767) c -= 65536;

  msg_state.msg_readcount = rc + 2;

  return c;
}

/** Reads a signed little-endian 32-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadLong(): number {
  const msg = msg_state.net_message;
  const rc = msg_state.msg_readcount;
  if (rc + 4 > msg.cursize) {
    msg_state.msg_badread = true;
    return -1;
  }

  const data = msg.data;
  const c = data[rc] +
    (data[rc + 1] << 8) +
    (data[rc + 2] << 16) +
    (data[rc + 3] << 24);

  msg_state.msg_readcount = rc + 4;

  return c;
}

/** Reads a little-endian IEEE 754 32-bit float from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadFloat(): number {
  const msg = msg_state.net_message;
  const rc = msg_state.msg_readcount;
  if (rc + 4 > msg.cursize) {
    msg_state.msg_badread = true;
    return -1;
  }

  const data = msg.data;
  floatReadBytes[0] = data[rc];
  floatReadBytes[1] = data[rc + 1];
  floatReadBytes[2] = data[rc + 2];
  floatReadBytes[3] = data[rc + 3];
  msg_state.msg_readcount = rc + 4;

  return floatReadView.getFloat32(0, true);
}

/**
 * Reads a NUL-terminated string of up to 2047 bytes from
 * `msg_state.net_message`, stopping on `0x00`, `0xFF`, or EOF while preserving
 * WinQuake signed-char semantics (`0x80..0xFE` map to `0xFF80..0xFFFE`).
 */
export function MSG_ReadString(): string {
  const msg = msg_state.net_message;
  const data = msg.data;
  const cursize = msg.cursize;
  let rc = msg_state.msg_readcount;
  let len = 0;

  while (len < MSG_STRING_MAX) {
    if (rc + 1 > cursize) {
      msg_state.msg_badread = true;
      break;
    }
    const b = data[rc++];
    if (b === 0 || b === 0xff) {
      break;
    }
    // WinQuake signed-char semantics: bytes 0x80..0xFE sign-extend to -128..-2,
    // whose ToUint16 values in String.fromCharCode are 0xFF80..0xFFFE.
    readStringCodes[len++] = b > 127 ? b + 0xff00 : b;
  }

  msg_state.msg_readcount = rc;
  if (len === 0) return "";
  return decodeStringCodes(len);
}

// The coord and angle modes are msg_state's msg_coordmode and msg_anglemode
// (msg_state.ts); CL_SetProtocol (cl_parse.ts) sets them for the protocol.

/** Reads a coordinate using `msg_state.msg_coordmode`. */
export function MSG_ReadCoord(): number {
  const mode = msg_state.msg_coordmode;
  switch (mode) {
    case MSG_COORD_16:
      return MSG_ReadShort() * (1.0 / 8);
    case MSG_COORD_INT32_8:
      return MSG_ReadLong() * (1.0 / 8);
    case MSG_COORD_24:
      return MSG_ReadShort() + MSG_ReadByte() * (1.0 / 255);
    case MSG_COORD_FLOAT:
      return MSG_ReadFloat();
    case MSG_COORD_INT32_16:
      return MSG_ReadLong() * (1.0 / 16.0);
    default: {
      const _exhaustive: never = mode;
      void _exhaustive;
      return MSG_ReadShort() * (1.0 / 8);
    }
  }
}

/** Reads an angle using `msg_state.msg_anglemode`. */
export function MSG_ReadAngle(): number {
  const mode = msg_state.msg_anglemode;
  switch (mode) {
    case MSG_ANGLE_8:
      return MSG_ReadChar() * (360.0 / 256);
    case MSG_ANGLE_16:
      return MSG_ReadShort() * (360.0 / 65536);
    case MSG_ANGLE_FLOAT:
      return MSG_ReadFloat();
    default: {
      const _exhaustive: never = mode;
      void _exhaustive;
      return MSG_ReadChar() * (360.0 / 256);
    }
  }
}

/** Reads a 16-bit angle (65536 steps per 360 degrees). */
export function MSG_ReadAngle16(): number {
  return MSG_ReadShort() * (360.0 / 65536);
}

HOSTHIDDEN_RegisterPort({
  msgWriteByte: MSG_WriteByte,
  msgWriteString: MSG_WriteString,
});

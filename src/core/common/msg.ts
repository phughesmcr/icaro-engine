/**
 * Wire-format message reading (`MSG_Read*`) from `msg_state`, and the host-hidden
 * platform port's write hooks. Writing is in `msg_io.ts`.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { HOSTHIDDEN_RegisterPort } from "../../platform/ports/host_hidden_port.ts";
import {
  MSG_ANGLE_16,
  MSG_ANGLE_8,
  MSG_ANGLE_FLOAT,
  MSG_COORD_16,
  MSG_COORD_24,
  MSG_COORD_FLOAT,
  MSG_COORD_INT32_16,
  MSG_COORD_INT32_8,
  msg_state,
} from "./msg_state.ts";
import { MSG_WriteByte, MSG_WriteString } from "./msg_io.ts";

const floatReadBuf = new ArrayBuffer(4);
const floatReadView = new DataView(floatReadBuf);
const floatReadBytes = new Uint8Array(floatReadBuf);

const MSG_STRING_MAX = 2047;
const MSG_STRING_CHUNK = 512;
const readStringCodes = new Uint16Array(MSG_STRING_CHUNK);

function flushStringChunk(chunkLen: number): string {
  return Reflect.apply(
    String.fromCharCode,
    null,
    readStringCodes.subarray(0, chunkLen),
  );
}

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
 * `msg_state.net_message`, stopping on `0x00` or EOF. High-bit bytes keep
 * WinQuake's signed-char code units (`0x80..0xFF` map to `0xFF80..0xFFFF`).
 *
 * Byte `0xFF` is a character, as in QuakeSpasm and Ironwail (MSG_ReadByte).
 * Deviation from id's MSG_ReadChar loop, which read it as -1 and stopped.
 *
 * @see QuakeSpasm Quake/common.c MSG_ReadString
 */
export function MSG_ReadString(): string {
  const msg = msg_state.net_message;
  const data = msg.data;
  const cursize = msg.cursize;
  let rc = msg_state.msg_readcount;
  let total = 0;
  let chunkLen = 0;
  let out = "";

  while (total < MSG_STRING_MAX) {
    if (rc + 1 > cursize) {
      msg_state.msg_badread = true;
      break;
    }
    const b = data[rc++];
    if (b === 0) {
      break;
    }
    // WinQuake signed-char semantics: bytes 0x80..0xFF sign-extend to -128..-1,
    // whose ToUint16 values in String.fromCharCode are 0xFF80..0xFFFF.
    readStringCodes[chunkLen++] = b > 127 ? b + 0xff00 : b;
    total++;
    if (chunkLen === MSG_STRING_CHUNK) {
      out += flushStringChunk(chunkLen);
      chunkLen = 0;
    }
  }

  msg_state.msg_readcount = rc;
  if (chunkLen === 0) return out;
  const tail = flushStringChunk(chunkLen);
  return out.length === 0 ? tail : out + tail;
}

/** Reads a coordinate using `msg_state.msg_coordmode`. */
export function MSG_ReadCoord(): number {
  const mode = msg_state.msg_coordmode;
  switch (mode) {
    case MSG_COORD_INT32_8:
      return MSG_ReadLong() * (1.0 / 8);
    case MSG_COORD_16:
      return MSG_ReadShort() * (1.0 / 8);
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

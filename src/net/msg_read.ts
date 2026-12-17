/**
 * Wire-format message reading (`msgRead*`) from `msgState`. Writing is in
 * `msg_write.ts`.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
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
  MSG_COORD_INT32_8,
  MSG_NOTE_ANGLE8,
  MSG_NOTE_COORD,
  MSG_NOTE_MAX,
  msgState,
} from "./msg_state.ts";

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

/**
 * Resets `msgReadCount` and clears `msgBadRead` before reading a message.
 * @see WinQuake/common.c MSG_BeginReading
 */
export function msgBeginReading(): void {
  msgState.msgReadCount = 0;
  msgState.msgBadRead = false;
}

/**
 * Reads a signed 8-bit integer from `msgState.netMessage`, or `-1` on EOF.
 * @see WinQuake/common.c MSG_ReadChar
 */
export function msgReadChar(): number {
  const msg = msgState.netMessage;
  const rc = msgState.msgReadCount;
  if (rc + 1 > msg.cursize) {
    msgState.msgBadRead = true;
    return -1;
  }

  let c = msg.data[rc];
  if (c > 127) c -= 256;
  msgState.msgReadCount = rc + 1;

  return c;
}

/**
 * Reads an unsigned 8-bit integer from `msgState.netMessage`, or `-1` on EOF.
 * @see WinQuake/common.c MSG_ReadByte
 */
export function msgReadByte(): number {
  const msg = msgState.netMessage;
  const rc = msgState.msgReadCount;
  if (rc + 1 > msg.cursize) {
    msgState.msgBadRead = true;
    return -1;
  }

  const c = msg.data[rc];
  msgState.msgReadCount = rc + 1;

  return c;
}

/**
 * Reads a signed little-endian 16-bit integer from `msgState.netMessage`, or `-1` on EOF.
 * @see WinQuake/common.c MSG_ReadShort
 */
export function msgReadShort(): number {
  const msg = msgState.netMessage;
  const rc = msgState.msgReadCount;
  if (rc + 2 > msg.cursize) {
    msgState.msgBadRead = true;
    return -1;
  }

  const data = msg.data;
  let c = data[rc] + (data[rc + 1] << 8);
  if (c > 32767) c -= 65536;

  msgState.msgReadCount = rc + 2;

  return c;
}

/**
 * Reads a signed little-endian 32-bit integer from `msgState.netMessage`, or `-1` on EOF.
 * @see WinQuake/common.c MSG_ReadLong
 */
export function msgReadLong(): number {
  const msg = msgState.netMessage;
  const rc = msgState.msgReadCount;
  if (rc + 4 > msg.cursize) {
    msgState.msgBadRead = true;
    return -1;
  }

  const data = msg.data;
  const c = data[rc] +
    (data[rc + 1] << 8) +
    (data[rc + 2] << 16) +
    (data[rc + 3] << 24);

  msgState.msgReadCount = rc + 4;

  return c;
}

/**
 * Reads a little-endian IEEE 754 32-bit float from `msgState.netMessage`, or `-1` on EOF.
 * @see WinQuake/common.c MSG_ReadFloat
 */
export function msgReadFloat(): number {
  const msg = msgState.netMessage;
  const rc = msgState.msgReadCount;
  if (rc + 4 > msg.cursize) {
    msgState.msgBadRead = true;
    return -1;
  }

  const data = msg.data;
  floatReadBytes[0] = data[rc];
  floatReadBytes[1] = data[rc + 1];
  floatReadBytes[2] = data[rc + 2];
  floatReadBytes[3] = data[rc + 3];
  msgState.msgReadCount = rc + 4;

  return floatReadView.getFloat32(0, true);
}

/**
 * Reads a NUL-terminated string of up to 2047 bytes from
 * `msgState.netMessage`, stopping on `0x00` or EOF. High-bit bytes keep
 * WinQuake's signed-char code units (`0x80..0xFF` map to `0xFF80..0xFFFF`).
 *
 * Byte `0xFF` is a character, as in QuakeSpasm and Ironwail (MSG_ReadByte).
 * Deviation from id's MSG_ReadChar loop, which read it as -1 and stopped.
 *
 * @see QuakeSpasm Quake/common.c MSG_ReadString
 * @see WinQuake/common.c MSG_ReadString
 */
export function msgReadString(): string {
  const msg = msgState.netMessage;
  const data = msg.data;
  const cursize = msg.cursize;
  let rc = msgState.msgReadCount;
  let total = 0;
  let chunkLen = 0;
  let out = "";

  while (total < MSG_STRING_MAX) {
    if (rc + 1 > cursize) {
      msgState.msgBadRead = true;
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

  msgState.msgReadCount = rc;
  if (chunkLen === 0) return out;
  const tail = flushStringChunk(chunkLen);
  return out.length === 0 ? tail : out + tail;
}

/**
 * Notes where a value begins, for the demo recorder. A read again from an
 * earlier place (a handler that rewinds) is not noted twice.
 */
function msgNote(kind: typeof MSG_NOTE_COORD | typeof MSG_NOTE_ANGLE8): void {
  const n = msgState.msgNoteCount;
  const at = msgState.msgReadCount;
  if (n > 0 && at <= msgState.msgNotePos[n - 1]) return;
  if (n === MSG_NOTE_MAX) return;
  msgState.msgNotePos[n] = at;
  msgState.msgNoteKind[n] = kind;
  msgState.msgNoteCount = n + 1;
}

/**
 * Reads a coordinate using `msgState.msgCoordMode`.
 * @see WinQuake/common.c MSG_ReadCoord
 */
export function msgReadCoord(): number {
  if (msgState.msgNoteOn) msgNote(MSG_NOTE_COORD);
  const mode = msgState.msgCoordMode;
  switch (mode) {
    case MSG_COORD_INT32_8:
      return msgReadLong() * (1.0 / 8);
    case MSG_COORD_16:
      return msgReadShort() * (1.0 / 8);
    case MSG_COORD_24:
      return msgReadShort() + msgReadByte() * (1.0 / 255);
    case MSG_COORD_FLOAT:
      return msgReadFloat();
    case MSG_COORD_INT32_16:
      return msgReadLong() * (1.0 / 16.0);
    default: {
      const _exhaustive: never = mode;
      void _exhaustive;
      return msgReadShort() * (1.0 / 8);
    }
  }
}

/**
 * Reads an angle using `msgState.msgAngleMode`.
 * @see WinQuake/common.c MSG_ReadAngle
 */
export function msgReadAngle(): number {
  const mode = msgState.msgAngleMode;
  if (msgState.msgNoteOn && mode === MSG_ANGLE_8) msgNote(MSG_NOTE_ANGLE8);
  switch (mode) {
    case MSG_ANGLE_8:
      return msgReadChar() * (360.0 / 256);
    case MSG_ANGLE_16:
      return msgReadShort() * (360.0 / 65536);
    case MSG_ANGLE_FLOAT:
      return msgReadFloat();
    default: {
      const _exhaustive: never = mode;
      void _exhaustive;
      return msgReadChar() * (360.0 / 256);
    }
  }
}

/**
 * Reads a 16-bit angle (65536 steps per 360 degrees).
 * @see QW/client/common.c MSG_ReadAngle16
 */
export function msgReadAngle16(): number {
  return msgReadShort() * (360.0 / 65536);
}

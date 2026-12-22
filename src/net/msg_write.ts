/**
 * Wire-format message writing (`msgWrite*`), without allocations. Reading is in
 * `msg_read.ts`.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { szGetSpace } from "./sizebuf.ts";
import type { SizeBufLike } from "./framing.ts";

// Module-level scratch buffers: writing must not allocate per call
const floatWriteBuf = new ArrayBuffer(4);
const floatWriteView = new DataView(floatWriteBuf);
const floatWriteBytes = new Uint8Array(floatWriteBuf);

/**
 * Writes a signed 8-bit integer to `sb`.
 * @see WinQuake/common.c MSG_WriteChar
 */
export function msgWriteChar(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 1;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    return;
  }
  sb.data[szGetSpace(sb, 1)] = c & 0xff;
}

/**
 * Writes an unsigned 8-bit integer to `sb`.
 * @see WinQuake/common.c MSG_WriteByte
 */
export function msgWriteByte(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 1;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    return;
  }
  sb.data[szGetSpace(sb, 1)] = c & 0xff;
}

/**
 * Writes a little-endian 16-bit integer to `sb`.
 * @see WinQuake/common.c MSG_WriteShort
 */
export function msgWriteShort(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 2;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    data[offset + 1] = (c >> 8) & 0xff;
    return;
  }
  const slowOffset = szGetSpace(sb, 2);
  const slowData = sb.data;
  slowData[slowOffset] = c & 0xff;
  slowData[slowOffset + 1] = (c >> 8) & 0xff;
}

/**
 * Writes a little-endian 32-bit integer to `sb`.
 * @see WinQuake/common.c MSG_WriteLong
 */
export function msgWriteLong(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 4;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    data[offset + 1] = (c >> 8) & 0xff;
    data[offset + 2] = (c >> 16) & 0xff;
    data[offset + 3] = (c >> 24) & 0xff;
    return;
  }
  const slowOffset = szGetSpace(sb, 4);
  const slowData = sb.data;
  slowData[slowOffset] = c & 0xff;
  slowData[slowOffset + 1] = (c >> 8) & 0xff;
  slowData[slowOffset + 2] = (c >> 16) & 0xff;
  slowData[slowOffset + 3] = (c >> 24) & 0xff;
}

/**
 * Writes a little-endian IEEE 754 32-bit float to `sb`.
 * @see WinQuake/common.c MSG_WriteFloat
 */
export function msgWriteFloat(sb: SizeBufLike, f: number): void {
  floatWriteView.setFloat32(0, f, true); // little-endian
  const offset = szGetSpace(sb, 4);
  const data = sb.data;
  data[offset] = floatWriteBytes[0];
  data[offset + 1] = floatWriteBytes[1];
  data[offset + 2] = floatWriteBytes[2];
  data[offset + 3] = floatWriteBytes[3];
}

/**
 * Writes a NUL-terminated byte string to `sb` (`null`/`undefined` writes `"\0"`).
 * Deviation: C copies the string's bytes (`SZ_Write` of `Q_strlen + 1`); a JS
 * string holds UTF-16 code units, and a unit above 0xFF written as a byte would
 * wrap (U+0100 to 0x00) and end the string early on the reader's side. Such
 * units are written as `?`.
 * @see WinQuake/common.c MSG_WriteString
 */
export function msgWriteString(
  sb: SizeBufLike,
  s: string | null | undefined,
): void {
  if (s === null || s === undefined || s.length === 0) {
    const offset = szGetSpace(sb, 1);
    sb.data[offset] = 0;
    return;
  }

  const len = s.length;
  const offset = szGetSpace(sb, len + 1);
  const data = sb.data;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    data[offset + i] = c > 255 ? 63 : c;
  }
  data[offset + len] = 0;
}

/**
 * Writes an Icaro 32-bit fixed-point coordinate in 1/8 units (`Q_rint` rounded).
 * @see WinQuake/common.c MSG_WriteCoord
 */
export function msgWriteCoord(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  msgWriteLong(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

/**
 * Writes a NetQuake 16-bit 13.3 fixed-point coordinate (`Q_rint` rounded).
 * @see QuakeSpasm Quake/common.c MSG_WriteCoord16
 */
export function msgWriteCoord16(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  msgWriteShort(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

/**
 * Writes an 8-bit angle (256 steps per 360 degrees, `Q_rint` rounded).
 * Deviation: WinQuake truncates to whole degrees first
 * (`((int)f*256/360) & 255`); this follows QuakeSpasm, which rounds with
 * `Q_rint`.
 * @see WinQuake/common.c MSG_WriteAngle
 * @see QuakeSpasm Quake/common.c MSG_WriteAngle
 */
export function msgWriteAngle(sb: SizeBufLike, f: number): void {
  const x = f * 256 / 360;
  msgWriteByte(sb, ((x > 0 ? x + 0.5 : x - 0.5) | 0) & 255);
}

/**
 * Writes a 16-bit angle (65536 steps per 360 degrees).
 * @see QW/client/common.c MSG_WriteAngle16
 */
export function msgWriteAngle16(sb: SizeBufLike, f: number): void {
  msgWriteShort(sb, ((f * 65536 / 360) | 0) & 65535);
}

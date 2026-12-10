/**
 * Wire-format message writing (`MSG_Write*`), without allocations. Reading is in
 * `msg.ts`.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { SZ_GetSpace } from "./sizebuf.ts";
import type { SizeBufLike } from "../../platform/net/net_framing.ts";

// Cached scratch buffers to avoid per-call allocations (Golden Rule #4)
const floatWriteBuf = new ArrayBuffer(4);
const floatWriteView = new DataView(floatWriteBuf);
const floatWriteBytes = new Uint8Array(floatWriteBuf);

/** Writes a signed 8-bit integer to `sb`. */
export function MSG_WriteChar(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 1;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    return;
  }
  sb.data[SZ_GetSpace(sb, 1)] = c & 0xff;
}

/** Writes an unsigned 8-bit integer to `sb`. */
export function MSG_WriteByte(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 1;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    return;
  }
  sb.data[SZ_GetSpace(sb, 1)] = c & 0xff;
}

/** Writes a little-endian 16-bit integer to `sb`. */
export function MSG_WriteShort(sb: SizeBufLike, c: number): void {
  const offset = sb.cursize;
  const next = offset + 2;
  const data = sb.data;
  if (next <= sb.maxsize && next <= data.byteLength) {
    sb.cursize = next;
    data[offset] = c & 0xff;
    data[offset + 1] = (c >> 8) & 0xff;
    return;
  }
  const slowOffset = SZ_GetSpace(sb, 2);
  const slowData = sb.data;
  slowData[slowOffset] = c & 0xff;
  slowData[slowOffset + 1] = (c >> 8) & 0xff;
}

/** Writes a little-endian 32-bit integer to `sb`. */
export function MSG_WriteLong(sb: SizeBufLike, c: number): void {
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
  const slowOffset = SZ_GetSpace(sb, 4);
  const slowData = sb.data;
  slowData[slowOffset] = c & 0xff;
  slowData[slowOffset + 1] = (c >> 8) & 0xff;
  slowData[slowOffset + 2] = (c >> 16) & 0xff;
  slowData[slowOffset + 3] = (c >> 24) & 0xff;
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

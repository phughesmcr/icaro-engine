// Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
// MESSAGE IO FUNCTIONS
// Split out of common.ts (docs/archive/architecture-plan-2026-11.md step 12).

import { SZ_GetSpace, SZ_Write } from "./sz.ts";
import { HOSTHIDDEN_RegisterPort } from "../platform/host_hidden_port.ts";
import type { SizeBufLike } from "../platform/net_framing.ts";
import { msg_state } from "./msg_state.ts";

// Cached buffers for float conversion to avoid per-call allocations (Golden Rule #4)
const _floatWriteBuf = new ArrayBuffer(4);
const _floatWriteView = new DataView(_floatWriteBuf);
const _floatReadBuf = new ArrayBuffer(4);
const _floatReadView = new DataView(_floatReadBuf);

// writing functions

export function MSG_WriteChar(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 1);
  sb.data[offset] = c & 0xff;
}

export function MSG_WriteByte(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 1);
  sb.data[offset] = c & 0xff;
}

export function MSG_WriteShort(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 2);
  sb.data[offset] = c & 0xff;
  sb.data[offset + 1] = (c >> 8) & 0xff;
}

export function MSG_WriteLong(sb: SizeBufLike, c: number): void {
  const offset = SZ_GetSpace(sb, 4);
  sb.data[offset] = c & 0xff;
  sb.data[offset + 1] = (c >> 8) & 0xff;
  sb.data[offset + 2] = (c >> 16) & 0xff;
  sb.data[offset + 3] = (c >> 24) & 0xff;
}

export function MSG_WriteFloat(sb: SizeBufLike, f: number): void {
  _floatWriteView.setFloat32(0, f, true); // little-endian
  const offset = SZ_GetSpace(sb, 4);
  sb.data[offset] = _floatWriteView.getUint8(0);
  sb.data[offset + 1] = _floatWriteView.getUint8(1);
  sb.data[offset + 2] = _floatWriteView.getUint8(2);
  sb.data[offset + 3] = _floatWriteView.getUint8(3);
}

export function MSG_WriteString(
  sb: SizeBufLike,
  s: string | null | undefined,
): void {
  if (s === null || s === undefined || s.length === 0) {
    SZ_Write(sb, "\0", 1);
  } else {
    SZ_Write(sb, s + "\0", s.length + 1);
  }
}

export function MSG_WriteCoord(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  MSG_WriteLong(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

export function MSG_WriteCoord16(sb: SizeBufLike, f: number): void {
  const x = f * 8;
  MSG_WriteShort(sb, (x > 0 ? x + 0.5 : x - 0.5) | 0);
}

export function MSG_WriteAngle(sb: SizeBufLike, f: number): void {
  const x = f * 256 / 360;
  MSG_WriteByte(sb, ((x > 0 ? x + 0.5 : x - 0.5) | 0) & 255);
}

export function MSG_WriteAngle16(sb: SizeBufLike, f: number): void {
  MSG_WriteShort(sb, ((f * 65536 / 360) | 0) & 65535);
}

// reading functions

// msg_readcount, msg_badread and the net_message these read are msg_state's
// fields (msg_state.ts); NET_Init points net_message at its buffer. Each
// MSG_Read* takes the buffer and the count into locals, as nothing it calls
// can write them, and stores the count back before returning.

export function MSG_BeginReading(): void {
  msg_state.msg_readcount = 0;
  msg_state.msg_badread = false;
}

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

export function MSG_ReadFloat(): number {
  const msg = msg_state.net_message;
  const rc = msg_state.msg_readcount;
  if (rc + 4 > msg.cursize) {
    msg_state.msg_badread = true;
    return -1;
  }

  const data = msg.data;
  _floatReadView.setUint8(0, data[rc]);
  _floatReadView.setUint8(1, data[rc + 1]);
  _floatReadView.setUint8(2, data[rc + 2]);
  _floatReadView.setUint8(3, data[rc + 3]);
  msg_state.msg_readcount = rc + 4;

  return _floatReadView.getFloat32(0, true);
}

export function MSG_ReadString(): string {
  const chars: string[] = [];

  while (chars.length < 2047) {
    const c = MSG_ReadChar();
    if (c === -1 || c === 0) {
      break;
    }
    chars.push(String.fromCharCode(c));
  }

  return chars.join("");
}

/** NetQuake's 13.3 fixed-point short (Ironwail MSG_ReadCoord16) */
export const MSG_COORD_16 = 0 as const;
/** Icaro's int32 in 1/8 units (PROTOCOL_ICARO, MSG_WriteCoord) */
export const MSG_COORD_INT32_8 = 1 as const;
/** RMQ's PRFL_24BITCOORD: 16.8 fixed point (Ironwail MSG_ReadCoord24) */
export const MSG_COORD_24 = 2 as const;
/** RMQ's PRFL_FLOATCOORD: a float (Ironwail MSG_ReadCoord32f) */
export const MSG_COORD_FLOAT = 3 as const;
/** RMQ's PRFL_INT32COORD: an int32 in 1/16 units (not Icaro's 1/8) */
export const MSG_COORD_INT32_16 = 4 as const;
export type msg_coordmode_t =
  | typeof MSG_COORD_16
  | typeof MSG_COORD_INT32_8
  | typeof MSG_COORD_24
  | typeof MSG_COORD_FLOAT
  | typeof MSG_COORD_INT32_16;

/** NetQuake's signed byte, 256 steps a turn */
export const MSG_ANGLE_8 = 0 as const;
/** RMQ's PRFL_SHORTANGLE: a short, 65536 steps a turn */
export const MSG_ANGLE_16 = 1 as const;
/** RMQ's PRFL_FLOATANGLE: a float in degrees */
export const MSG_ANGLE_FLOAT = 2 as const;
export type msg_anglemode_t =
  | typeof MSG_ANGLE_8
  | typeof MSG_ANGLE_16
  | typeof MSG_ANGLE_FLOAT;

// The coord and angle modes are msg_state's msg_coordmode and msg_anglemode
// (msg_state.ts); CL_SetProtocol (cl_parse.ts) sets them for the protocol.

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

export function MSG_ReadAngle16(): number {
  return MSG_ReadShort() * (360.0 / 65536);
}

HOSTHIDDEN_RegisterPort({
  msgWriteByte: MSG_WriteByte,
  msgWriteString: MSG_WriteString,
});

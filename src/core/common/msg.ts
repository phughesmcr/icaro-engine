/**
 * Thin C-API facade for wire-format message serialization and deserialization
 * (`MSG_Write*`, `MSG_Read*`), owning `defaultMsgReader` over `msg_state`
 * (`src/core/common/msg_io.ts`) and registering write hooks on the host-hidden
 * platform port.
 *
 * Origin: WinQuake/common.c; QuakeSpasm Quake/common.c; Ironwail Quake/common.c
 *
 * @module
 */

import { HOSTHIDDEN_RegisterPort } from "../../platform/host_hidden_port.ts";
import type { SizeBufLike } from "../../platform/net_framing.ts";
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
import {
  MSG_WriteAngle,
  MSG_WriteAngle16,
  MSG_WriteByte,
  MSG_WriteChar,
  MSG_WriteCoord,
  MSG_WriteCoord16,
  MSG_WriteFloat,
  MSG_WriteLong,
  MSG_WriteShort,
  MSG_WriteString,
  MsgReader,
  type MsgReaderOptions,
  MsgWriter,
  type MsgWriterOptions,
} from "./msg_io.ts";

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
  MSG_WriteAngle,
  MSG_WriteAngle16,
  MSG_WriteByte,
  MSG_WriteChar,
  MSG_WriteCoord,
  MSG_WriteCoord16,
  MSG_WriteFloat,
  MSG_WriteLong,
  MSG_WriteShort,
  MSG_WriteString,
  MsgReader,
  type MsgReaderOptions,
  MsgWriter,
  type MsgWriterOptions,
  type SizeBufLike,
};

/**
 * Single default `MsgReader` instance bound directly to `msg_state`.
 * The C-named `MSG_Read*` facades operate directly on `msg_state` to keep
 * packet-parsing hot paths free of wrapper and `this.state` indirection while
 * preserving `FZ_BoundReads(msg_state)` property traps.
 */
export const defaultMsgReader: MsgReader = new MsgReader(msg_state);

const floatReadBuf = new ArrayBuffer(4);
const floatReadView = new DataView(floatReadBuf);
const floatReadBytes = new Uint8Array(floatReadBuf);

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
  return defaultMsgReader.readString();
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

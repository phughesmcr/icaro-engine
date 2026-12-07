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
} from "./common/msg_io.ts";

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
 * Single default `MsgReader` instance backing the C-named `MSG_BeginReading`
 * and `MSG_Read*` facades, bound directly to `msg_state`.
 */
export const defaultMsgReader: MsgReader = new MsgReader(msg_state);

/** Resets `msg_readcount` and clears `msg_badread` before reading a message. */
export function MSG_BeginReading(): void {
  defaultMsgReader.beginReading();
}

/** Reads a signed 8-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadChar(): number {
  return defaultMsgReader.readChar();
}

/** Reads an unsigned 8-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadByte(): number {
  return defaultMsgReader.readByte();
}

/** Reads a signed little-endian 16-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadShort(): number {
  return defaultMsgReader.readShort();
}

/** Reads a signed little-endian 32-bit integer from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadLong(): number {
  return defaultMsgReader.readLong();
}

/** Reads a little-endian IEEE 754 32-bit float from `msg_state.net_message`, or `-1` on EOF. */
export function MSG_ReadFloat(): number {
  return defaultMsgReader.readFloat();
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
  return defaultMsgReader.readCoord();
}

/** Reads an angle using `msg_state.msg_anglemode`. */
export function MSG_ReadAngle(): number {
  return defaultMsgReader.readAngle();
}

/** Reads a 16-bit angle (65536 steps per 360 degrees). */
export function MSG_ReadAngle16(): number {
  return defaultMsgReader.readAngle16();
}

HOSTHIDDEN_RegisterPort({
  msgWriteByte: MSG_WriteByte,
  msgWriteString: MSG_WriteString,
});

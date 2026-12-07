/**
 * Shared message-reading state (`msg_readcount`, `msg_badread`, `net_message`)
 * and protocol coordinate/angle encoding mode constants (`MSG_COORD_*`,
 * `MSG_ANGLE_*`).
 *
 * Its only runtime import is `net_framing.ts` for the initial `net_message`
 * buffer, keeping this module outside every core import cycle.
 *
 * Origin: WinQuake/common.c; WinQuake/net_main.c; Ironwail Quake/common.c
 *
 * @module
 */

import { net_message, type SizeBufLike } from "../../platform/net_framing.ts";

export type { SizeBufLike };

/** NetQuake's 13.3 fixed-point short (Ironwail `MSG_ReadCoord16`). */
export const MSG_COORD_16 = 0 as const;
/** Icaro's int32 in 1/8 units (`PROTOCOL_ICARO`, `MSG_WriteCoord`). */
export const MSG_COORD_INT32_8 = 1 as const;
/** RMQ's `PRFL_24BITCOORD`: 16.8 fixed point (Ironwail `MSG_ReadCoord24`). */
export const MSG_COORD_24 = 2 as const;
/** RMQ's `PRFL_FLOATCOORD`: a 32-bit float (Ironwail `MSG_ReadCoord32f`). */
export const MSG_COORD_FLOAT = 3 as const;
/** RMQ's `PRFL_INT32COORD`: an int32 in 1/16 units (not Icaro's 1/8). */
export const MSG_COORD_INT32_16 = 4 as const;

/** Coordinate encoding mode used by `MSG_ReadCoord`. */
export type msg_coordmode_t =
  | typeof MSG_COORD_16
  | typeof MSG_COORD_INT32_8
  | typeof MSG_COORD_24
  | typeof MSG_COORD_FLOAT
  | typeof MSG_COORD_INT32_16;

/** NetQuake's signed byte, 256 steps per turn. */
export const MSG_ANGLE_8 = 0 as const;
/** RMQ's `PRFL_SHORTANGLE`: a 16-bit short, 65536 steps per turn. */
export const MSG_ANGLE_16 = 1 as const;
/** RMQ's `PRFL_FLOATANGLE`: a 32-bit float in degrees. */
export const MSG_ANGLE_FLOAT = 2 as const;

/** Angle encoding mode used by `MSG_ReadAngle`. */
export type msg_anglemode_t =
  | typeof MSG_ANGLE_8
  | typeof MSG_ANGLE_16
  | typeof MSG_ANGLE_FLOAT;

/** Message-reading state container (WinQuake `common.c` / `net_main.c`). */
export interface msg_state_t {
  /** Bytes of `net_message` read since `MSG_BeginReading`. */
  msg_readcount: number;
  /** Set when a read ran past `net_message.cursize`. */
  msg_badread: boolean;
  /** The buffer `MSG_Read*` reads from. */
  net_message: SizeBufLike;
  /** Active coordinate encoding mode (`MSG_COORD_*`). */
  msg_coordmode: msg_coordmode_t;
  /** Active angle encoding mode (`MSG_ANGLE_*`). */
  msg_anglemode: msg_anglemode_t;
}

/**
 * Creates a fresh `msg_state_t` initialised for reading from `netMessage`
 * (defaults to a fresh empty `SizeBufLike`).
 */
export function createMsgState(
  netMessage: SizeBufLike = {
    allowoverflow: false,
    overflowed: false,
    data: new Uint8Array(0),
    maxsize: 0,
    cursize: 0,
  },
): msg_state_t {
  return {
    msg_readcount: 0,
    msg_badread: false,
    net_message: netMessage,
    msg_coordmode: MSG_COORD_INT32_8,
    msg_anglemode: MSG_ANGLE_8,
  };
}

/** The message-reading state (WinQuake `common.c` globals). */
export const msg_state: msg_state_t = createMsgState(net_message);

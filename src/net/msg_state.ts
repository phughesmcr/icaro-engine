/**
 * Shared message-reading state (`msgReadCount`, `msgBadRead`, `netMessage`)
 * and protocol coordinate/angle encoding mode constants (`MSG_COORD_*`,
 * `MSG_ANGLE_*`).
 *
 * Its only runtime import is `framing.ts` for the initial `netMessage`
 * buffer, keeping this module outside every core import cycle.
 *
 * Origin: WinQuake/common.c; WinQuake/net_main.c; Ironwail Quake/common.c
 *
 * @module
 */

import { netMessage, type SizeBufLike } from "./framing.ts";

/** NetQuake's 13.3 fixed-point short (Ironwail `MSG_ReadCoord16`). */
export const MSG_COORD_16 = 0 as const;
/** Icaro's int32 in 1/8 units (`PROTOCOL_ICARO`, `msgWriteCoord`). */
export const MSG_COORD_INT32_8 = 1 as const;
/** RMQ's `PRFL_24BITCOORD`: 16.8 fixed point (Ironwail `MSG_ReadCoord24`). */
export const MSG_COORD_24 = 2 as const;
/** RMQ's `PRFL_FLOATCOORD`: a 32-bit float (Ironwail `MSG_ReadCoord32f`). */
export const MSG_COORD_FLOAT = 3 as const;
/** RMQ's `PRFL_INT32COORD`: an int32 in 1/16 units (not Icaro's 1/8). */
export const MSG_COORD_INT32_16 = 4 as const;

/** Coordinate encoding mode used by `msgReadCoord`. */
export type MsgCoordMode =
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

/** Angle encoding mode used by `msgReadAngle`. */
export type MsgAngleMode =
  | typeof MSG_ANGLE_8
  | typeof MSG_ANGLE_16
  | typeof MSG_ANGLE_FLOAT;

/** Message-reading state container (WinQuake `common.c` / `net_main.c`). */
interface MsgState {
  /**
   * Bytes of `netMessage` read since `msgBeginReading`.
   * @see WinQuake/common.c msg_readcount
   */
  msgReadCount: number;
  /**
   * Set when a read ran past `netMessage.cursize`.
   * @see WinQuake/common.c msg_badread
   */
  msgBadRead: boolean;
  /** The buffer `msgRead*` reads from. */
  netMessage: SizeBufLike;
  /** Active coordinate encoding mode (`MSG_COORD_*`). */
  msgCoordMode: MsgCoordMode;
  /** Active angle encoding mode (`MSG_ANGLE_*`). */
  msgAngleMode: MsgAngleMode;
  /**
   * Not in C: while true, `msgReadCoord` and `msgReadAngle` note where each
   * value began (`msgNotePos`, with `MSG_NOTE_*` in `msgNoteKind`), for the demo
   * recorder to rewrite them (client/net/record.ts).
   */
  msgNoteOn: boolean;
  msgNoteCount: number;
  msgNotePos: Int32Array;
  msgNoteKind: Uint8Array;
}

/** `msgNoteKind`: a coordinate, and an angle of one byte */
export const MSG_NOTE_COORD = 0 as const;
export const MSG_NOTE_ANGLE8 = 1 as const;
/** The most values one message's `msgNotePos` holds */
export const MSG_NOTE_MAX = 64;

/**
 * Creates a fresh `MsgState` initialised for reading from `netMessage`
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
): MsgState {
  return {
    msgReadCount: 0,
    msgBadRead: false,
    netMessage,
    msgCoordMode: MSG_COORD_INT32_8,
    msgAngleMode: MSG_ANGLE_8,
    msgNoteOn: false,
    msgNoteCount: 0,
    msgNotePos: new Int32Array(MSG_NOTE_MAX),
    msgNoteKind: new Uint8Array(MSG_NOTE_MAX),
  };
}

/** The message-reading state (WinQuake `common.c` globals). */
export const msgState: MsgState = createMsgState(netMessage);

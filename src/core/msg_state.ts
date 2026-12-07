// Origin: WinQuake/common.c; WinQuake/net_main.c; Ironwail Quake/common.c
// The message-reading globals: common.c's msg_readcount and msg_badread, the
// net_message pointer MSG_Read* read from (net_main.c's net_message in C), and
// the coordinate and angle encodings Ironwail takes from cl.protocolflags. In
// C each is a plain global; here they are the fields of one object msg.ts
// owns, under the C names, so the code still reads against the reference.
// NET_Init points net_message at its buffer; CL_SetProtocol (cl_parse.ts)
// sets the coord and angle modes.
//
// Its one run-time import is net_framing.ts, for the buffer net_message
// starts out pointing at, so that reads before NET_Init see the same object
// as before. net_framing.ts imports only sys.ts, which imports nothing, so
// this module still sits outside every import cycle, and msg.ts already loads
// both. The object is plain data, every field initialised here in a fixed
// order and none behind an accessor: every MSG_Read* call reads and writes
// msg_readcount.

import { net_message, type SizeBufLike } from "../platform/net_framing.ts";
import type { msg_anglemode_t, msg_coordmode_t } from "./msg.ts";

export interface msg_state_t {
  /** bytes of net_message read since MSG_BeginReading */
  msg_readcount: number;
  /** set when a read ran past net_message.cursize */
  msg_badread: boolean;
  /** the buffer MSG_Read* read from */
  net_message: SizeBufLike;
  /** MSG_COORD_* (msg.ts) */
  msg_coordmode: msg_coordmode_t;
  /** MSG_ANGLE_* (msg.ts) */
  msg_anglemode: msg_anglemode_t;
}

/** The message-reading state (WinQuake common.c globals). */
export const msg_state: msg_state_t = {
  msg_readcount: 0,
  msg_badread: false,
  net_message,
  msg_coordmode: 1, // MSG_COORD_INT32_8
  msg_anglemode: 0, // MSG_ANGLE_8
};

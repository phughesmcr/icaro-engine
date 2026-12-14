// Origin: QuakeSpasm Quake/sv_main.c; Ironwail Quake/sv_main.c
// The signon buffers a client is sent when it joins.

import { SizeBuf } from "../net/sizebuf.ts";
import { MAX_SIGNON_BUFFERS, sv } from "./state.ts";
import { progsDeps } from "../vm/progs.ts";

/**
 * Ironwail's size, about half the MAX_MSGLEN client message, so a buffer,
 * pending reliable data and the closing svc_signonnum fit in one message
 * (Ironwail: "QS has a MAX_DATAGRAM of 32000, try to play nice").
 */
export const SIGNON_SIZE = 31500;

// SV_AddSignonBuffer -- Ironwail
/** @see QuakeSpasm Quake/sv_main.c SV_AddSignonBuffer */
export function svAddSignonBuffer() {
  if (sv.numSignonBuffers >= MAX_SIGNON_BUFFERS) {
    progsDeps.hostError("SV_AddSignonBuffer overflow\n");
  }

  const sb = new SizeBuf();
  sb.data = new Uint8Array(SIGNON_SIZE);
  sb.maxsize = SIGNON_SIZE;
  sv.signonBuffers[sv.numSignonBuffers++] = sb;
  sv.signon = sb;
}

// SV_ReserveSignonSpace -- Ironwail
//
// Starts a new signon buffer when the current one can't take numbytes more,
// so that no message is split across two buffers.
/** @see QuakeSpasm Quake/sv_main.c SV_ReserveSignonSpace */
export function svReserveSignonSpace(numbytes: number): void {
  if (sv.signon!.cursize + numbytes > sv.signon!.maxsize) {
    svAddSignonBuffer();
  }
}

// What a net driver's receive call has waiting on a socket.

import type { NetReceived, QSocket } from "../../src/net/framing.ts";
import { netMessage } from "../../src/net/framing.ts";

/** A result of a driver's QGetMessage, and the message when there is one */
export interface Received {
  ret: NetReceived;
  payload: Uint8Array;
}

/** The messages waiting on `sock`, then the result that ended them */
export function drain(
  sock: QSocket,
  getMessage: (sock: QSocket) => NetReceived,
): Received[] {
  const results: Received[] = [];
  while (true) {
    const ret = getMessage(sock);
    if (ret <= 0) {
      results.push({ ret, payload: new Uint8Array(0) });
      return results;
    }

    results.push({
      ret,
      payload: netMessage.data.slice(0, netMessage.cursize),
    });
  }
}

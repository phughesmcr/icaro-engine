// The sockets of a net test: how many may be open, and ones opened without a
// driver.

import { qsocket_t } from "../../src/core/net/net.ts";
import { net_state } from "../../src/core/net/net_state.ts";

/**
 * Allows `count` sockets, none of them open yet. Returns the function that
 * puts the previous sockets back.
 */
export function useSockets(count) {
  const { net_activeSockets, net_numsockets } = net_state;
  net_state.net_activeSockets = new Set();
  net_state.net_numsockets = count;

  return function restore() {
    net_state.net_activeSockets = net_activeSockets;
    net_state.net_numsockets = net_numsockets;
  };
}

/** An open socket with these fields, which NET_Close can free */
export function openSocket(fields) {
  const sock = Object.assign(new qsocket_t(), fields);
  net_state.net_activeSockets.add(sock);
  return sock;
}

export function openSockets() {
  return [...net_state.net_activeSockets];
}

/** How many more sockets can be opened */
export function freeSocketCount() {
  return net_state.net_numsockets - net_state.net_activeSockets.size;
}

// The sockets of a net test: how many may be open, and ones opened without a
// driver.
// @ts-nocheck: converted from JavaScript, not typed yet

import { NetSocket } from "../../src/net/socket.ts";
import { netState } from "../../src/net/globals.ts";

/**
 * Allows `count` sockets, none of them open yet. Returns the function that
 * puts the previous sockets back.
 */
export function useSockets(count) {
  const { netActiveSockets, netNumSockets } = netState;
  netState.netActiveSockets = new Set();
  netState.netNumSockets = count;

  return function restore() {
    netState.netActiveSockets = netActiveSockets;
    netState.netNumSockets = netNumSockets;
  };
}

/** An open socket with these fields, which netClose can free */
export function openSocket(fields) {
  const sock = Object.assign(new NetSocket(), fields);
  netState.netActiveSockets.add(sock);
  return sock;
}

export function openSockets() {
  return [...netState.netActiveSockets];
}

/** How many more sockets can be opened */
export function freeSocketCount() {
  return netState.netNumSockets - netState.netActiveSockets.size;
}

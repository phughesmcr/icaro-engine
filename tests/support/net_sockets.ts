// The sockets of a net test: how many may be open, and ones opened without a
// driver.

import type { NetDriver } from "../../src/net/framing.ts";
import { NetSocket } from "../../src/net/socket.ts";
import { netState } from "../../src/net/globals.ts";
import { unexpected } from "./host_fakes.ts";

/**
 * Allows `count` sockets, none of them open yet. Returns the function that
 * puts the previous sockets back.
 */
export function useSockets(count: number): () => void {
  const { netActiveSockets, netNumSockets } = netState;
  const open = [...netActiveSockets];
  netActiveSockets.clear();
  netState.netNumSockets = count;

  return function restore() {
    netActiveSockets.clear();
    for (const sock of open) netActiveSockets.add(sock);
    netState.netNumSockets = netNumSockets;
  };
}

/** An open socket with these fields, which netClose can free */
export function openSocket(fields: Partial<NetSocket>): NetSocket {
  const sock = Object.assign(new NetSocket(), fields);
  netState.netActiveSockets.add(sock);
  return sock;
}

export function openSockets(): NetSocket[] {
  return [...netState.netActiveSockets];
}

/** How many more sockets can be opened */
export function freeSocketCount(): number {
  return netState.netNumSockets - netState.netActiveSockets.size;
}

/** A driver with these functions; a call to any other throws */
export function fakeNetDriver(overrides: Partial<NetDriver> = {}): NetDriver {
  return {
    name: "Fake",
    initialized: true,
    init: unexpected,
    listen: unexpected,
    connect: unexpected,
    checkNewConnections: unexpected,
    qGetMessage: unexpected,
    qSendMessage: unexpected,
    sendUnreliableMessage: unexpected,
    canSendMessage: unexpected,
    canSendUnreliableMessage: unexpected,
    close: unexpected,
    shutdown: unexpected,
    ...overrides,
  };
}

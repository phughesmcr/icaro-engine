// A net driver with only the functions a test gives it. This module loads
// nothing, so it changes no test's module order.

import type { NetDriver } from "../../src/net/framing.ts";

function unexpected(): never {
  throw new Error("a driver call the test doesn't expect");
}

/** An initialized driver with `overrides`; a call to any other function throws */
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

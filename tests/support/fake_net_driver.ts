// A net driver and the browser's transports with only the functions a test gives
// them. This module loads nothing, so it changes no test's module order.

import type { NetDriver } from "../../src/net/framing.ts";
import type { NetBrowserTransports } from "../../src/net/transports.ts";

function unexpected(): never {
  throw new Error("a driver or transport call the test doesn't expect");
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

/** WebSocket's transport, available, with `overrides` */
export function fakeWsTransport(
  overrides: Partial<NonNullable<NetBrowserTransports["ws"]>> = {},
): NonNullable<NetBrowserTransports["ws"]> {
  return {
    available: () => true,
    driver: fakeNetDriver(),
    queryRooms: unexpected,
    toWebSocketURL: (url) => url,
    defaultServer: unexpected,
    lobbyURL: unexpected,
    ...overrides,
  };
}

/** WebRTC's transport, available, with `overrides` */
export function fakeRtcTransport(
  overrides: Partial<NonNullable<NetBrowserTransports["rtc"]>> = {},
): NonNullable<NetBrowserTransports["rtc"]> {
  return {
    available: () => true,
    driver: fakeNetDriver(),
    isRoomAddress: unexpected,
    initLobby: () => {},
    canHost: unexpected,
    hostRoom: unexpected,
    roomCodePattern: /^$/,
    ...overrides,
  };
}

// Origin: Icaro
// The server Worker's wiring. A file of its own: compose.ts would put render/ and the menus in the
// Worker's graph.

import { noClientPorts } from "../../../src/wire/host.ts";
import { wireServerPorts } from "../../../src/wire/server.ts";
import { netSetBrowserTransports } from "../../../src/net/transports.ts";
import {
  rtcCanSendMessage,
  rtcCanSendUnreliableMessage,
  rtcCheckNewConnections,
  rtcClose,
  rtcForgetRefused,
  rtcInit,
  rtcListen,
  rtcQGetMessage,
  rtcQSendMessage,
  rtcRefuse,
  rtcRefuseSecret,
  rtcSendUnreliableMessage,
  rtcShutdown,
} from "../../../src/platform/browser/net/webrtc.ts";

/** Matches no room code: this server never connects out. */
const NO_ROOM_CODE = /(?!)/;

/**
 * The WebRTC driver for a room's joiners, with no peer connections of its
 * own (rtcInit's `peers` false): the page holds those and relays their
 * channels (rtc_relay.ts), and rtcRelayWorker adopts each here. No
 * lobby: the page registers the room.
 */
export function composeWorker(): void {
  wireServerPorts(noClientPorts);
  netSetBrowserTransports({
    rtc: {
      available: () => true,
      driver: {
        name: "WebRTC",
        initialized: false,
        init: (level: number) => rtcInit(level, false),
        listen: rtcListen,
        searchForHosts: () => {},
        connect: () => null,
        checkNewConnections: rtcCheckNewConnections,
        qGetMessage: rtcQGetMessage,
        qSendMessage: rtcQSendMessage,
        sendUnreliableMessage: rtcSendUnreliableMessage,
        canSendMessage: rtcCanSendMessage,
        canSendUnreliableMessage: rtcCanSendUnreliableMessage,
        close: rtcClose,
        refuse: rtcRefuse,
        refuseSecret: rtcRefuseSecret,
        forgetRefused: rtcForgetRefused,
        shutdown: rtcShutdown,
      },
      isRoomAddress: () => false,
      initLobby: () => {},
      canHost: () => false,
      hostRoom: () => Promise.reject(new Error("no lobby in a server Worker")),
      roomCodePattern: NO_ROOM_CODE,
    },
  });
}

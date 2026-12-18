// Origin: Icaro
// Browser remote transport registration for net/transports.ts
// (analogous to WinQuake/net_win.c selecting the platform's driver table).
// Imported by compose.ts and browser-transport tests; dedicated servers and
// headless hosts do not import this module.

import { netSetBrowserTransports } from "../../../src/net/transports.ts";
import { urlCfgLobbyServer } from "../../../src/platform/browser/url_config.ts";
import { wsTransport } from "../../../src/platform/browser/net/websocket.ts";
import {
  RTCLOBBY_ROOM_CODE,
  rtcLobbyCanHost,
  rtcLobbyHostRoom,
  rtcLobbyInit,
} from "../../../src/platform/browser/net/rtc_lobby.ts";
import {
  rtcAbortConnect,
  rtcCanSendMessage,
  rtcCanSendUnreliableMessage,
  rtcCheckNewConnections,
  rtcClose,
  rtcConnect,
  rtcForgetRefused,
  rtcInit,
  rtcIsRoomAddress,
  rtcListen,
  rtcQGetMessage,
  rtcQSendMessage,
  rtcRefuse,
  rtcRefuseSecret,
  rtcSearchForHosts,
  rtcSendUnreliableMessage,
  rtcShutdown,
} from "../../../src/platform/browser/net/webrtc.ts";

/**
 * Registers the browser's remote transport drivers (WebSocket, WebRTC) and
 * the lobby address check with net/transports.ts. Call before netInit().
 */
export function netRegisterBrowserTransports(): void {
  netSetBrowserTransports({
    ws: wsTransport(),
    rtc: {
      available: () => typeof RTCPeerConnection !== "undefined",
      driver: {
        name: "WebRTC",
        initialized: false,
        init: rtcInit,
        listen: rtcListen,
        searchForHosts: rtcSearchForHosts,
        connect: rtcConnect,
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
      isRoomAddress: rtcIsRoomAddress,
      abortConnect: rtcAbortConnect,
      initLobby: rtcLobbyInit,
      canHost: rtcLobbyCanHost,
      hostRoom: rtcLobbyHostRoom,
      roomCodePattern: RTCLOBBY_ROOM_CODE,
    },
    lobbyServerCheck: urlCfgLobbyServer,
  });
}

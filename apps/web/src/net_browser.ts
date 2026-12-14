// Origin: Icaro
// Browser remote transport registration for net/transports.ts
// (analogous to WinQuake/net_win.c selecting the platform's driver table).
// Imported by main.ts and browser-transport tests; dedicated servers and
// headless hosts do not import this module.

import { netSetBrowserTransports } from "../../../src/net/transports.ts";
import { urlCfgLobbyServer } from "../../../src/platform/browser/url_config.ts";
import { turnstileGetToken } from "../../../src/platform/browser/turnstile.ts";
import {
  wtCanSendMessage,
  wtCanSendUnreliableMessage,
  wtCheckNewConnections,
  wtClose,
  wtConnect,
  wtCreateRoom,
  wtInit,
  wtListen,
  wtQGetMessage,
  wtQSendMessage,
  wtQueryRooms,
  wtSearchForHosts,
  wtSendUnreliableMessage,
  wtShutdown,
} from "../../../src/platform/browser/net/webtransport.ts";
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
  rtcInit,
  rtcIsRoomAddress,
  rtcListen,
  rtcQGetMessage,
  rtcQSendMessage,
  rtcSearchForHosts,
  rtcSendUnreliableMessage,
  rtcShutdown,
} from "../../../src/platform/browser/net/webrtc.ts";

/**
 * Registers the browser's remote transport drivers (WebTransport, WebSocket,
 * WebRTC) and lobby/Turnstile hooks with net/transports.ts. Call before netInit().
 */
export function netRegisterBrowserTransports(): void {
  netSetBrowserTransports({
    wt: {
      available: () => typeof WebTransport !== "undefined",
      driver: {
        name: "WebTransport",
        initialized: false,
        init: wtInit,
        listen: wtListen,
        searchForHosts: wtSearchForHosts,
        connect: wtConnect,
        checkNewConnections: wtCheckNewConnections,
        qGetMessage: wtQGetMessage,
        qSendMessage: wtQSendMessage,
        sendUnreliableMessage: wtSendUnreliableMessage,
        canSendMessage: wtCanSendMessage,
        canSendUnreliableMessage: wtCanSendUnreliableMessage,
        close: wtClose,
        shutdown: wtShutdown,
      },
      queryRooms: wtQueryRooms,
      createRoom: wtCreateRoom,
    },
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
    getTurnstileToken: turnstileGetToken,
  });
}

// Origin: Icaro
// Browser remote transport registration for net_main.ts
// (analogous to WinQuake/net_win.c selecting the platform's driver table).
// Imported by main.ts and browser-transport tests; dedicated servers and
// headless hosts do not import this module.

import { netSetBrowserTransports } from "../core/net/net_main.ts";
import { urlCfgLobbyServer } from "../platform/browser/url_config.ts";
import { turnstileGetToken } from "../platform/browser/turnstile.ts";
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
} from "../platform/browser/net/net_webtransport.ts";
import {
  wsCanSendMessage,
  wsCanSendUnreliableMessage,
  wsCheckNewConnections,
  wsClose,
  wsConnect,
  wsCreateRoom,
  wsDefaultServer,
  wsInit,
  wsIsWebSocketURL,
  wsListen,
  wsLobbyURL,
  wsPageIsLocal,
  wsQGetMessage,
  wsQSendMessage,
  wsQueryRooms,
  wsRoomURL,
  wsSearchForHosts,
  wsSendUnreliableMessage,
  wsServerBase,
  wsShutdown,
  wsToWebSocketURL,
} from "../platform/browser/net/net_websocket.ts";
import {
  RTCLOBBY_ROOM_CODE,
  rtcLobbyCanHost,
  rtcLobbyHostRoom,
  rtcLobbyInit,
} from "../platform/browser/net/net_rtclobby.ts";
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
} from "../platform/browser/net/net_webrtc.ts";

/**
 * Registers the browser's remote transport drivers (WebTransport, WebSocket,
 * WebRTC) and lobby/Turnstile hooks with net_main. Call before netInit().
 */
export function NET_RegisterBrowserTransports(): void {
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
    ws: {
      available: () => typeof WebSocket !== "undefined",
      driver: {
        name: "WebSocket",
        initialized: false,
        init: wsInit,
        listen: wsListen,
        searchForHosts: wsSearchForHosts,
        connect: wsConnect,
        checkNewConnections: wsCheckNewConnections,
        qGetMessage: wsQGetMessage,
        qSendMessage: wsQSendMessage,
        sendUnreliableMessage: wsSendUnreliableMessage,
        canSendMessage: wsCanSendMessage,
        canSendUnreliableMessage: wsCanSendUnreliableMessage,
        close: wsClose,
        shutdown: wsShutdown,
      },
      queryRooms: wsQueryRooms,
      createRoom: wsCreateRoom,
      isWebSocketURL: wsIsWebSocketURL,
      toWebSocketURL: wsToWebSocketURL,
      defaultServer: wsDefaultServer,
      pageIsLocal: wsPageIsLocal,
      serverBase: wsServerBase,
      lobbyURL: wsLobbyURL,
      roomURL: wsRoomURL,
    },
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

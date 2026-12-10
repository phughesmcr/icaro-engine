// Origin: Icaro
// Browser remote transport registration for net_main.ts
// (analogous to WinQuake/net_win.c selecting the platform's driver table).
// Imported by main.ts and browser-transport tests; dedicated servers and
// headless hosts do not import this module.

import { netSetBrowserTransports } from "../core/net/net_main.ts";
import { URLCfg_LobbyServer } from "../platform/browser/url_config.ts";
import { Turnstile_GetToken } from "../platform/browser/turnstile.ts";
import {
  WT_CanSendMessage,
  WT_CanSendUnreliableMessage,
  WT_CheckNewConnections,
  WT_Close,
  WT_Connect,
  WT_CreateRoom,
  WT_Init,
  WT_Listen,
  WT_QGetMessage,
  WT_QSendMessage,
  WT_QueryRooms,
  WT_SearchForHosts,
  WT_SendUnreliableMessage,
  WT_Shutdown,
} from "../platform/browser/net/net_webtransport.ts";
import {
  WS_CanSendMessage,
  WS_CanSendUnreliableMessage,
  WS_CheckNewConnections,
  WS_Close,
  WS_Connect,
  WS_CreateRoom,
  WS_DefaultServer,
  WS_Init,
  WS_IsWebSocketURL,
  WS_Listen,
  WS_LobbyURL,
  WS_PageIsLocal,
  WS_QGetMessage,
  WS_QSendMessage,
  WS_QueryRooms,
  WS_RoomURL,
  WS_SearchForHosts,
  WS_SendUnreliableMessage,
  WS_ServerBase,
  WS_Shutdown,
  WS_ToWebSocketURL,
} from "../platform/browser/net/net_websocket.ts";
import {
  RTCLobby_CanHost,
  RTCLobby_HostRoom,
  RTCLobby_Init,
  RTCLOBBY_ROOM_CODE,
} from "../platform/browser/net/net_rtclobby.ts";
import {
  RTC_AbortConnect,
  RTC_CanSendMessage,
  RTC_CanSendUnreliableMessage,
  RTC_CheckNewConnections,
  RTC_Close,
  RTC_Connect,
  RTC_Init,
  RTC_IsRoomAddress,
  RTC_Listen,
  RTC_QGetMessage,
  RTC_QSendMessage,
  RTC_SearchForHosts,
  RTC_SendUnreliableMessage,
  RTC_Shutdown,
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
        init: WT_Init,
        listen: WT_Listen,
        searchForHosts: WT_SearchForHosts,
        connect: WT_Connect,
        checkNewConnections: WT_CheckNewConnections,
        qGetMessage: WT_QGetMessage,
        qSendMessage: WT_QSendMessage,
        sendUnreliableMessage: WT_SendUnreliableMessage,
        canSendMessage: WT_CanSendMessage,
        canSendUnreliableMessage: WT_CanSendUnreliableMessage,
        close: WT_Close,
        shutdown: WT_Shutdown,
      },
      queryRooms: WT_QueryRooms,
      createRoom: WT_CreateRoom,
    },
    ws: {
      available: () => typeof WebSocket !== "undefined",
      driver: {
        name: "WebSocket",
        initialized: false,
        init: WS_Init,
        listen: WS_Listen,
        searchForHosts: WS_SearchForHosts,
        connect: WS_Connect,
        checkNewConnections: WS_CheckNewConnections,
        qGetMessage: WS_QGetMessage,
        qSendMessage: WS_QSendMessage,
        sendUnreliableMessage: WS_SendUnreliableMessage,
        canSendMessage: WS_CanSendMessage,
        canSendUnreliableMessage: WS_CanSendUnreliableMessage,
        close: WS_Close,
        shutdown: WS_Shutdown,
      },
      queryRooms: WS_QueryRooms,
      createRoom: WS_CreateRoom,
      isWebSocketURL: WS_IsWebSocketURL,
      toWebSocketURL: WS_ToWebSocketURL,
      defaultServer: WS_DefaultServer,
      pageIsLocal: WS_PageIsLocal,
      serverBase: WS_ServerBase,
      lobbyURL: WS_LobbyURL,
      roomURL: WS_RoomURL,
    },
    rtc: {
      available: () => typeof RTCPeerConnection !== "undefined",
      driver: {
        name: "WebRTC",
        initialized: false,
        init: RTC_Init,
        listen: RTC_Listen,
        searchForHosts: RTC_SearchForHosts,
        connect: RTC_Connect,
        checkNewConnections: RTC_CheckNewConnections,
        qGetMessage: RTC_QGetMessage,
        qSendMessage: RTC_QSendMessage,
        sendUnreliableMessage: RTC_SendUnreliableMessage,
        canSendMessage: RTC_CanSendMessage,
        canSendUnreliableMessage: RTC_CanSendUnreliableMessage,
        close: RTC_Close,
        shutdown: RTC_Shutdown,
      },
      isRoomAddress: RTC_IsRoomAddress,
      abortConnect: RTC_AbortConnect,
      initLobby: RTCLobby_Init,
      canHost: RTCLobby_CanHost,
      hostRoom: RTCLobby_HostRoom,
      roomCodePattern: RTCLOBBY_ROOM_CODE,
    },
    lobbyServerCheck: URLCfg_LobbyServer,
    getTurnstileToken: Turnstile_GetToken,
  });
}

// @ts-nocheck: typed in phase 5 step 5T (docs/architecture-plan.md)
// Browser remote transport registration for net_main.ts (no C counterpart;
// analogous to WinQuake/net_win.c selecting the platform's driver table).
// Imported by main.js and browser-transport tests; dedicated servers and
// headless hosts do not import this module.

import { NET_SetBrowserTransports } from "../core/net_main.ts";
import { URLCfg_LobbyServer } from "../platform/browser/url_config.js";
import { Turnstile_GetToken } from "../platform/browser/turnstile.js";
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
} from "../platform/browser/net_webtransport.js";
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
} from "../platform/browser/net_websocket.js";
import {
  RTCLobby_CanHost,
  RTCLobby_HostRoom,
  RTCLobby_Init,
  RTCLOBBY_ROOM_CODE,
} from "../platform/browser/net_rtclobby.js";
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
  RTC_SetDriverLevel,
  RTC_Shutdown,
} from "../platform/browser/net_webrtc.js";

/**
 * Registers the browser's remote transport drivers (WebTransport, WebSocket,
 * WebRTC) and lobby/Turnstile hooks with net_main. Call before NET_Init().
 */
export function NET_RegisterBrowserTransports() {
  NET_SetBrowserTransports({
    wt: {
      available: () => typeof WebTransport !== "undefined",
      driver: {
        name: "WebTransport",
        Init: WT_Init,
        Listen: WT_Listen,
        SearchForHosts: WT_SearchForHosts,
        Connect: WT_Connect,
        CheckNewConnections: WT_CheckNewConnections,
        QGetMessage: WT_QGetMessage,
        QSendMessage: WT_QSendMessage,
        SendUnreliableMessage: WT_SendUnreliableMessage,
        CanSendMessage: WT_CanSendMessage,
        CanSendUnreliableMessage: WT_CanSendUnreliableMessage,
        Close: WT_Close,
        Shutdown: WT_Shutdown,
      },
      queryRooms: WT_QueryRooms,
      createRoom: WT_CreateRoom,
    },
    ws: {
      available: () => typeof WebSocket !== "undefined",
      driver: {
        name: "WebSocket",
        Init: WS_Init,
        Listen: WS_Listen,
        SearchForHosts: WS_SearchForHosts,
        Connect: WS_Connect,
        CheckNewConnections: WS_CheckNewConnections,
        QGetMessage: WS_QGetMessage,
        QSendMessage: WS_QSendMessage,
        SendUnreliableMessage: WS_SendUnreliableMessage,
        CanSendMessage: WS_CanSendMessage,
        CanSendUnreliableMessage: WS_CanSendUnreliableMessage,
        Close: WS_Close,
        Shutdown: WS_Shutdown,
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
        Init: RTC_Init,
        Listen: RTC_Listen,
        SearchForHosts: RTC_SearchForHosts,
        Connect: RTC_Connect,
        CheckNewConnections: RTC_CheckNewConnections,
        QGetMessage: RTC_QGetMessage,
        QSendMessage: RTC_QSendMessage,
        SendUnreliableMessage: RTC_SendUnreliableMessage,
        CanSendMessage: RTC_CanSendMessage,
        CanSendUnreliableMessage: RTC_CanSendUnreliableMessage,
        Close: RTC_Close,
        Shutdown: RTC_Shutdown,
      },
      setDriverLevel: RTC_SetDriverLevel,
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

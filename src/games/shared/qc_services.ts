// Origin: Icaro
// The services the engine gave the game's client half (ClientGame.createClient;
// Quake's is in games/quake/cl_game.ts): the 2D draw functions, the menu sounds,
// pointer lock and the lobby that the menus and status bars call. In C, menu.c
// and sbar.c call draw.h and sound.h directly.
//
// This module imports only a type, so menu.ts, sbar.ts and tests can import
// it without changing which modules load, or in which order. Until a client
// is created every draw and sound member is a no-op, as a host with no screen
// needs, and the lobby is null (menu_join.ts then says multiplayer is unavailable).

import type { ClientServices } from "../../core/game/game_module.ts";

function noop(): void {}
function nopic(): null {
  return null;
}
/** The client services; the game's createClient copies the engine's in. */
export const qc_services: ClientServices = {
  renderer: null,
  Draw_CachePic: nopic,
  Draw_PicFromWad: nopic,
  Draw_Pic: noop,
  Draw_TransPic: noop,
  Draw_TransPicTranslate: noop,
  Draw_SubPic: noop,
  Draw_Character: noop,
  Draw_String: noop,
  Draw_Fill: noop,
  Draw_FadeScreen: noop,
  Draw_ConsoleBackground: noop,
  S_LocalSound: noop,
  IN_RequestPointerLock: noop,
  NET_MultiplayerAvailable: null,
  NET_LobbyServer: null,
  NET_QueryRooms: null,
  NET_CreateRoom: null,
  NET_LobbyJoinURL: null,
  NET_RoomURL: null,
  NET_CanHostInBrowser: null,
  NET_DefaultHostInBrowser: null,
  NET_HostRoom: null,
};

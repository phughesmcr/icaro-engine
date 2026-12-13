// Origin: Icaro
// The services the engine gave the game's client half (ClientGame.createClient;
// Quake's is in src/games/quake/client.ts): the 2D draw functions, the menu sounds,
// pointer lock and the lobby that the menus and status bars call. In C, menu.c
// and sbar.c call draw.h and sound.h directly.
//
// This module imports only a type, so menu.ts, status_bar.ts and tests can import
// it without changing which modules load, or in which order. Until a client
// is created every draw and sound member is a no-op, as a host with no screen
// needs, and the lobby is null (join.ts then says multiplayer is unavailable).

import type { ClientServices } from "../../game-api/game_module.ts";

function noop(): void {}
function nopic(): null {
  return null;
}
/** The client services; the game's createClient copies the engine's in. */
export const qcServices: ClientServices = {
  renderer: null,
  drawCachePic: nopic,
  drawPicFromWad: nopic,
  drawPic: noop,
  drawTransPic: noop,
  drawTransPicTranslate: noop,
  drawSubPic: noop,
  drawCharacter: noop,
  drawString: noop,
  drawFill: noop,
  drawFadeScreen: noop,
  drawConsoleBackground: noop,
  sLocalSound: noop,
  inRequestPointerLock: noop,
  netMultiplayerAvailable: null,
  netLobbyServer: null,
  netQueryRooms: null,
  netCreateRoom: null,
  netLobbyJoinURL: null,
  netRoomURL: null,
  netCanHostInBrowser: null,
  netDefaultHostInBrowser: null,
  netHostRoom: null,
};

// Origin: Icaro
// Icaro's own game, the client half (ClientGame, src/core/game/game_module.ts): its
// menus (menu.ts) and HUD (hud.ts). It is its row in src/app/client_games.ts.
// Other games' client halves are loaded beside it, so nothing here acts at
// import: it all starts with the init members.

import {
  SCR_BeginLoadingPlaque,
  SCR_EndLoadingPlaque,
  SCR_ModalMessage,
  SCR_UpdateScreen,
} from "../../core/draw/gl_screen.ts";
import type {
  ClientCshift,
  ClientGame,
  ClientServices,
  GameClient,
} from "../../core/game/game_module.ts";
import { quakeTempEntities } from "../shared/cl_tent.ts";
import {
  M_AgentState,
  M_Draw,
  M_Keydown,
  M_KeyRepeats,
  M_ToggleMenu_f,
} from "../shared/menu/menu_dispatch.ts";
import {
  M_ConnectionError,
  M_ShouldReturnOnError,
} from "../shared/menu/menu_join.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import { qc_services } from "../shared/qc_services.ts";
import { icaroAgent } from "./agent_game.ts";
import { icaroClientAssets } from "./assets.ts";
import {
  HUD_Draw,
  HUD_DrawFinale,
  HUD_DrawIntermission,
  HUD_Init,
  HUD_InitScreen,
  HUD_Lines,
} from "./hud.ts";
import { M_Init, M_Menu_Main_f } from "./menu.ts";

/** Every member is bound here once, so the frame loop's calls allocate nothing. */
const icaroClient: GameClient = {
  initMenus: M_Init,
  initScreen: HUD_InitScreen,
  initHud: HUD_Init,
  keydown: M_Keydown,
  keyRepeats: M_KeyRepeats,
  toggleMenu: M_ToggleMenu_f,
  menuMain: M_Menu_Main_f,
  menuState: M_AgentState,
  // the menus have no PNG pictures
  loadPics: () => Promise.resolve(),
  shouldReturnOnError: M_ShouldReturnOnError,
  connectionError: M_ConnectionError,
  hudLines: HUD_Lines,
  // the HUD takes no lines from the view, whatever its settings
  hudLayoutChanged: () => false,
  // it is drawn afresh each frame
  hudChanged() {},
  drawHud: HUD_Draw,
  drawIntermission: HUD_DrawIntermission,
  drawFinale: HUD_DrawFinale,
  drawMenu: M_Draw,
  // no powerups
  powerupCshift(_items: number, cshift: ClientCshift) {
    cshift.percent = 0;
  },
  hidesViewModel: () => false,
  updateScreen: SCR_UpdateScreen,
  beginLoadingPlaque: SCR_BeginLoadingPlaque,
  endLoadingPlaque: SCR_EndLoadingPlaque,
  modalMessage: SCR_ModalMessage,
};

/** ClientGame.createClient: takes the engine's services for the menus and HUD. */
function createIcaroClient(services: ClientServices): GameClient {
  Object.assign(qc_services, services);
  return icaroClient;
}

/** The client half. icaroGame (game.ts) is the one the dedicated server loads. */
export const icaroClientGame: ClientGame = {
  createClient: createIcaroClient,
  assets: icaroClientAssets,
  agent: icaroAgent,
  protocol: { id: ICARO_GAME_QUAKE, tempEntities: quakeTempEntities },
};

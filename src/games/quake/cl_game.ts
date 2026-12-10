// Origin: Icaro
// Quake's client half: the GameClient (docs/design/engine-interfaces.md 2.7) that
// the engine client calls for the menus, the HUD, intermission and the
// powerup colour shifts. In C, the client calls menu.c, sbar.c and
// view.c's item checks directly.

import {
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_QUAD,
  IT_SUIT,
} from "./quakedef.ts";
import { M_Init, M_LoadPics, M_Menu_Main_f } from "./menu.ts";
import {
  M_AgentState,
  M_Draw,
  M_Keydown,
  M_KeyRepeats,
  M_ToggleMenu_f,
} from "../shared/menu/menu_dispatch.ts";
import {
  mConnectionError,
  mShouldReturnOnError,
} from "../shared/menu/menu_join.ts";
import {
  Sbar_Changed,
  Sbar_FinaleOverlay,
  Sbar_Init,
  Sbar_IntermissionOverlay,
} from "./sbar.ts";
import {
  SCR_DrawSbar,
  SCR_HudLayoutChanged,
  SCR_HudLines,
  SCR_InitHud,
} from "./gl_screen_hud.ts";
import {
  SCR_BeginLoadingPlaque,
  SCR_EndLoadingPlaque,
  SCR_ModalMessage,
  SCR_UpdateScreen,
} from "../../core/draw/gl_screen.ts";
import { qc_services } from "../shared/qc_services.ts";
import { quakeTempEntities } from "../shared/cl_tent.ts";
import { ICARO_GAME_QUAKE } from "../shared/protocol.ts";
import { quakeAgent } from "./agent_game.ts";
import { quakeClientAssets } from "./assets.ts";
import type {
  ClientCshift,
  ClientGame,
  ClientServices,
  GameClient,
} from "../../core/game/game_module.ts";

/**
 * view.c V_CalcPowerupCshift's item checks: the powerup colour shift for the
 * item bits, written into cl.cshifts[CSHIFT_POWERUP]
 * @see WinQuake/view.c V_CalcPowerupCshift
 */
function vCalcPowerupCshift(items: number, cshift: ClientCshift) {
  if (items & IT_QUAD) {
    cshift.destcolor[0] = 0;
    cshift.destcolor[1] = 0;
    cshift.destcolor[2] = 255;
    cshift.percent = 30;
  } else if (items & IT_SUIT) {
    cshift.destcolor[0] = 0;
    cshift.destcolor[1] = 255;
    cshift.destcolor[2] = 0;
    cshift.percent = 20;
  } else if (items & IT_INVISIBILITY) {
    cshift.destcolor[0] = 100;
    cshift.destcolor[1] = 100;
    cshift.destcolor[2] = 100;
    cshift.percent = 100;
  } else if (items & IT_INVULNERABILITY) {
    cshift.destcolor[0] = 255;
    cshift.destcolor[1] = 255;
    cshift.destcolor[2] = 0;
    cshift.percent = 30;
  } else {
    cshift.percent = 0;
  }
}

/**
 * gl_rmain.c R_DrawViewModel's item check (GameClient.hidesViewModel): the
 * view model isn't drawn while invisible
 */
function V_HidesViewModel(items: number) {
  return (items & IT_INVISIBILITY) !== 0;
}

/**
 * Quake's GameClient. Every member is a module function bound here once, so
 * the frame loop's calls allocate nothing.
 */
const quakeClient: GameClient = {
  initMenus: M_Init,
  initScreen: SCR_InitHud,
  initHud: Sbar_Init,
  keydown: M_Keydown,
  keyRepeats: M_KeyRepeats,
  toggleMenu: M_ToggleMenu_f,
  menuMain: M_Menu_Main_f,
  menuState: M_AgentState,
  loadPics: M_LoadPics,
  shouldReturnOnError: mShouldReturnOnError,
  connectionError: mConnectionError,
  hudLines: SCR_HudLines,
  hudLayoutChanged: SCR_HudLayoutChanged,
  hudChanged: Sbar_Changed,
  drawHud: SCR_DrawSbar,
  drawIntermission: Sbar_IntermissionOverlay,
  drawFinale: Sbar_FinaleOverlay,
  drawMenu: M_Draw,
  powerupCshift: vCalcPowerupCshift,
  hidesViewModel: V_HidesViewModel,
  updateScreen: SCR_UpdateScreen,
  beginLoadingPlaque: SCR_BeginLoadingPlaque,
  endLoadingPlaque: SCR_EndLoadingPlaque,
  modalMessage: SCR_ModalMessage,
};

/**
 * Quake's client half (ClientGame.createClient): takes the engine's services
 * for the menus and the HUD and returns the GameClient. Quake has one client
 * per engine, so this returns the same object each time; a later call (the
 * tests make them) replaces only the services it names.
 */
export function createQuakeClient(
  services: Partial<ClientServices>,
): GameClient {
  Object.assign(qc_services, services);
  return quakeClient;
}

/**
 * Quake's client half, its row in src/app/client_games.ts. quakeGame (game.ts)
 * is the half the dedicated server also loads.
 */
export const quakeClientGame: ClientGame = {
  createClient: createQuakeClient,
  assets: quakeClientAssets,
  agent: quakeAgent,
  protocol: { id: ICARO_GAME_QUAKE, tempEntities: quakeTempEntities },
};

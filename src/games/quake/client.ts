// Origin: Icaro
// Quake's client half: the GameClient that
// the engine client calls for the menus, the HUD, intermission and the
// powerup colour shifts. In C, the client calls menu.c, sbar.c and
// view.c's item checks directly.

import { comGameDirName } from "../../fs/game_files.ts";
import {
  IT_INVISIBILITY,
  IT_INVULNERABILITY,
  IT_QUAD,
  IT_SUIT,
} from "./constants.ts";
import { mInit, mLoadPics, mMenuMainF } from "./menu.ts";
import {
  mAgentState,
  mDraw,
  mKeydown,
  mKeyRepeats,
  mToggleMenuF,
} from "../../ui/menu/dispatch.ts";
import { mConnectionError, mShouldReturnOnError } from "../../ui/menu/join.ts";
import {
  sbarChanged,
  sbarFinaleOverlay,
  sbarInit,
  sbarIntermissionOverlay,
} from "./status_bar.ts";
import {
  scrDrawSbar,
  scrHudLayoutChanged,
  scrHudLines,
  scrInitHud,
} from "./status_hud.ts";
import { scrModalMessage } from "../../ui/screen/modal.ts";
import {
  scrBeginLoadingPlaque,
  scrEndLoadingPlaque,
  scrUpdateScreen,
} from "../../ui/screen/screen.ts";
import { qcServices } from "../shared/qc_services.ts";
import { quakeTempEntities } from "../shared/temp_entities.ts";
import { ICARO_GAME_QUAKE, svc_clientdata } from "../shared/protocol.ts";
import { clParseSvcClientdataIcaro } from "../../client/net/parse/svc.ts";
import { quakeClientAssets } from "./assets.ts";
import { quakeWeaponImpulseUsable } from "./weapon_impulse.ts";
import { quakeAutoFire } from "./auto_fire_rules.ts";
import type {
  ClientCshift,
  ClientGame,
  ClientServices,
  GameClient,
} from "../../game-api/game_module.ts";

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
function vHidesViewModel(items: number) {
  return (items & IT_INVISIBILITY) !== 0;
}

/**
 * Quake's GameClient. Every member is a module function bound here once, so
 * the frame loop's calls allocate nothing.
 */
// The mission packs move as Quake does; any other mod may read +movedown
const DIVE_GAMES = ["id1", "hipnotic", "rogue"];
function quakeDownOnlyDives(): boolean {
  return DIVE_GAMES.includes(comGameDirName().toLowerCase());
}

const quakeClient: GameClient = {
  initMenus: mInit,
  initScreen: scrInitHud,
  initHud: sbarInit,
  keydown: mKeydown,
  keyRepeats: mKeyRepeats,
  toggleMenu: mToggleMenuF,
  menuMain: mMenuMainF,
  menuState: mAgentState,
  loadPics: mLoadPics,
  shouldReturnOnError: mShouldReturnOnError,
  connectionError: mConnectionError,
  hudLines: scrHudLines,
  hudLayoutChanged: scrHudLayoutChanged,
  hudChanged: sbarChanged,
  drawHud: scrDrawSbar,
  drawIntermission: sbarIntermissionOverlay,
  drawFinale: sbarFinaleOverlay,
  drawMenu: mDraw,
  powerupCshift: vCalcPowerupCshift,
  hidesViewModel: vHidesViewModel,
  // a Quake player always has weapons; mods may not say so in items or stats
  hasWeapons: () => true,
  weaponImpulseUsable: quakeWeaponImpulseUsable,
  autoFireRules: quakeAutoFire,
  downOnlyDives: quakeDownOnlyDives,
  // not the mission packs': theirs add weapons the wheel lacks
  wheelCoversWeapons: () => comGameDirName().toLowerCase() === "id1",
  updateScreen: scrUpdateScreen,
  beginLoadingPlaque: scrBeginLoadingPlaque,
  endLoadingPlaque: scrEndLoadingPlaque,
  modalMessage: scrModalMessage,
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
  Object.assign(qcServices, services);
  return quakeClient;
}

/**
 * Quake's client half, its row in src/games/client_registry.ts. quakeGame (game.ts)
 * is the half the dedicated server also loads.
 */
export const quakeClientGame: ClientGame = {
  createClient: createQuakeClient,
  assets: quakeClientAssets,
  protocol: {
    id: ICARO_GAME_QUAKE,
    tempEntities: quakeTempEntities,
    svcs: [[svc_clientdata, clParseSvcClientdataIcaro]],
  },
};

// Origin: Icaro
// Icaro's own game, the client half (ClientGame, src/game-api/game_module.ts): its
// menus (menu.ts) and HUD (hud.ts). It is its row in src/games/client_registry.ts.
// Other games' client halves are loaded beside it, so nothing here acts at
// import: it all starts with the init members.

import { comModDirs } from "../../fs/game_files.ts";
import { scrModalMessage } from "../../ui/screen/modal.ts";
import {
  scrBeginLoadingPlaque,
  scrEndLoadingPlaque,
  scrUpdateScreen,
} from "../../ui/screen/screen.ts";
import type {
  ClientCshift,
  ClientGame,
  ClientServices,
  GameClient,
} from "../../game-api/game_module.ts";
import { quakeTempEntities } from "../shared/temp_entities.ts";
import {
  mAgentState,
  mDraw,
  mKeydown,
  mKeyRepeats,
  mToggleMenuF,
} from "../../ui/menu/dispatch.ts";
import { mConnectionError, mShouldReturnOnError } from "../../ui/menu/join.ts";
import { STAT_ACTIVEWEAPON, STAT_WEAPON } from "../../sim/limits.ts";
import { ICARO_GAME_QUAKE, svc_clientdata } from "../shared/protocol.ts";
import { clParseSvcClientdataIcaro } from "../../client/net/parse/svc.ts";
import { qcServices } from "../shared/qc_services.ts";
import { icaroClientAssets } from "./assets.ts";
import {
  hudDraw,
  hudDrawIntermission,
  hudInit,
  hudInitScreen,
  hudLines,
} from "./hud.ts";
import { mInit, mMenuMainF } from "./menu.ts";

// quakedef.h's weapon item bits: IT_SHOTGUN to IT_SUPER_LIGHTNING, and IT_AXE.
// Not the sigils the server puts in the top bits.
const WEAPON_ITEMS = 0xff | 4096;

/**
 * The base gives no weapons, so this is false there. A game over the base has
 * them once its QuakeC gives the player a weapon bit in .items, a .weapon or a
 * .weaponmodel.
 */
function hasWeapons(items: number, stats: ArrayLike<number>): boolean {
  return (items & WEAPON_ITEMS) !== 0 || stats[STAT_WEAPON] !== 0 ||
    stats[STAT_ACTIVEWEAPON] !== 0;
}

/** Every member is bound here once, so the frame loop's calls allocate nothing. */
const icaroClient: GameClient = {
  initMenus: mInit,
  initScreen: hudInitScreen,
  initHud: hudInit,
  keydown: mKeydown,
  keyRepeats: mKeyRepeats,
  toggleMenu: mToggleMenuF,
  menuMain: mMenuMainF,
  menuState: mAgentState,
  // the menus have no PNG pictures
  loadPics: () => Promise.resolve(),
  shouldReturnOnError: mShouldReturnOnError,
  connectionError: mConnectionError,
  hudLines,
  // the HUD takes no lines from the view, whatever its settings
  hudLayoutChanged: () => false,
  // it is drawn afresh each frame
  hudChanged() {},
  drawHud: hudDraw,
  drawIntermission: hudDrawIntermission,
  drawFinale: hudDrawIntermission,
  drawMenu: mDraw,
  // no powerups
  powerupCshift(_items: number, cshift: ClientCshift) {
    cshift.percent = 0;
  },
  hidesViewModel: () => false,
  hasWeapons,
  // the base has no weapons, and a game over it names none
  weaponImpulseUsable: () => false,
  autoFireRules: () => null,
  // the base's QuakeC doesn't read it; a game over the base might
  downOnlyDives: () => comModDirs().length === 0,
  wheelCoversWeapons: () => false, // the base has no weapons: a mod's own
  updateScreen: scrUpdateScreen,
  beginLoadingPlaque: scrBeginLoadingPlaque,
  endLoadingPlaque: scrEndLoadingPlaque,
  modalMessage: scrModalMessage,
};

/** ClientGame.createClient: takes the engine's services for the menus and HUD. */
function createIcaroClient(services: ClientServices): GameClient {
  Object.assign(qcServices, services);
  return icaroClient;
}

/** The client half. icaroGame (game.ts) is the one the dedicated server loads. */
export const icaroClientGame: ClientGame = {
  createClient: createIcaroClient,
  assets: icaroClientAssets,
  protocol: {
    id: ICARO_GAME_QUAKE,
    tempEntities: quakeTempEntities,
    svcs: [[svc_clientdata, clParseSvcClientdataIcaro]],
  },
};

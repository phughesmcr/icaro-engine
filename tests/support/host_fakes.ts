// The host's two larger interfaces with only the parts a test gives them: any
// other call throws, so a test sees one it doesn't expect. This module loads
// nothing, so it changes no test's module order.

import type { GameClient } from "../../src/game-api/game_module.ts";
import type { LocalServerLink } from "../../src/host/local_server.ts";

/** Stands in for a call the test must not reach */
export function unexpected(): never {
  throw new Error("a call the test doesn't expect");
}

/** The page's link to a server in a Worker, with `overrides` */
export function fakeLocalServerLink(
  overrides: Partial<LocalServerLink> = {},
): LocalServerLink {
  return {
    command: unexpected,
    ran: unexpected,
    spawn: unexpected,
    spawning: false,
    shutdown: unexpected,
    autosave: unexpected,
    invalidateSave: unexpected,
    lastSave: null,
    viewthing: unexpected,
    ...overrides,
  };
}

/** A game's client half (its menus, HUD and screen), with `overrides` */
export function fakeGameClient(
  overrides: Partial<GameClient> = {},
): GameClient {
  return {
    initMenus: unexpected,
    initScreen: unexpected,
    initHud: unexpected,
    keydown: unexpected,
    keyRepeats: unexpected,
    toggleMenu: unexpected,
    menuMain: unexpected,
    menuState: unexpected,
    loadPics: unexpected,
    shouldReturnOnError: unexpected,
    connectionError: unexpected,
    hudLines: unexpected,
    hudLayoutChanged: unexpected,
    hudChanged: unexpected,
    drawHud: unexpected,
    drawIntermission: unexpected,
    drawFinale: unexpected,
    drawMenu: unexpected,
    powerupCshift: unexpected,
    hidesViewModel: unexpected,
    hasWeapons: unexpected,
    weaponImpulseUsable: unexpected,
    autoFireRules: unexpected,
    downOnlyDives: unexpected,
    wheelCoversWeapons: unexpected,
    updateScreen: unexpected,
    beginLoadingPlaque: unexpected,
    endLoadingPlaque: unexpected,
    modalMessage: unexpected,
    ...overrides,
  };
}

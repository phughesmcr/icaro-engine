// Origin: Icaro
// what the shared menus take from the game
//
// The options, keys, setup, save and room screens here are the same for every
// Quake-format game. Their pictures, the menus they go back to, and the key, level
// and teamplay names are the game's, in one MenuGame that its mInit sets once.
// maps.ts has its own (MapsMenuGame).
//
// The menus call each other in both directions (Options opens Touch, which goes
// back to Options). A screen imports the ones it opens and goes back through
// menuGame, so the files don't import each other in a circle.

import type { MenuScreen, MState } from "./menu_state.ts";

/** A level of the game options menu (menu.c level_t) */
export interface MenuLevel {
  name: string;
  description: string;
}

/** An episode of the game options menu (menu.c episode_t) */
export interface MenuEpisode {
  description: string;
  firstLevel: number;
  levels: number;
}

/** What the game options menu (Start Game) offers. */
export interface RoomMenuGame {
  /** The menu is opening: the mounted data may have changed */
  recheck(): void;
  episodes(): readonly MenuEpisode[];
  /** How many of episodes() can be chosen (menu.c: two when not registered) */
  numEpisodes(): number;
  /** The level at an index that episodes() counts in */
  level(index: number): MenuLevel;
  /** What each teamplay value is called, from 0 */
  teamplayNames(): readonly string[];
}

/** The pictures' paths. */
interface MenuPics {
  /** the banner at the left of most menus */
  plaque: string;
  /** the titles */
  options: string;
  keys: string;
  load: string;
  save: string;
  multiplayer: string;
  /** the multiplayer menu's three rows: join, new game, setup */
  multiplayerRows: string;
  /** the player in the setup menu, recoloured (ClientAssets.translatedPic) */
  player: string;
}

/**
 * A row of the keys menu: the command it binds, its label, and the id it has in
 * the agent text interface (made from the command without). A command of ""
 * is a gap, and one of "*" is where the rows of a mod's bindlist.lst go.
 */
export type MenuBind = readonly [command: string, label: string, id?: string];

export interface MenuGame {
  /** The game's screens, its own and the shared ones. A state without does nothing */
  screens: Readonly<Partial<Record<MState, MenuScreen>>>;
  /** Options, Multiplayer, Mods and Quit go back to it */
  mMenuMainF(): void;
  /** Load, Save and Levels go back to it */
  mMenuSinglePlayerF(): void;
  /** Join Game, Start Game and Setup go back to it */
  mMenuMultiPlayerF(): void;
  /** Keys, Video, Touch and Advanced go back to it */
  mMenuOptionsF(): void;
  /** Options' Credits row opens it */
  mMenuCreditsF(): void;
  pics: Readonly<MenuPics>;
  /** menu.c bindnames: the rows the keys menu starts from (keysBindnames) */
  bindnames: readonly MenuBind[];
  rooms: RoomMenuGame;
}

function mNoGame(): never {
  throw new Error("menu_game: the game hasn't set its menus (M_InitMenus)");
}

/**
 * The running game's menus. Until a game sets them there are no screens, so
 * drawing, the mouse and the agent API find nothing to do.
 */
export let menuGame: MenuGame = {
  screens: {},
  mMenuMainF: mNoGame,
  mMenuSinglePlayerF: mNoGame,
  mMenuMultiPlayerF: mNoGame,
  mMenuOptionsF: mNoGame,
  mMenuCreditsF: mNoGame,
  pics: {
    plaque: "",
    options: "",
    keys: "",
    load: "",
    save: "",
    multiplayer: "",
    multiplayerRows: "",
    player: "",
  },
  bindnames: [],
  rooms: {
    recheck: mNoGame,
    episodes: mNoGame,
    numEpisodes: mNoGame,
    level: mNoGame,
    teamplayNames: mNoGame,
  },
};

/** mInitMenus (dispatch.ts) calls it. */
export function setMenuGame(game: MenuGame): void {
  menuGame = game;
}

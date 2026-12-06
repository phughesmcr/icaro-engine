// Origin: Icaro
// what the shared menus take from the game
//
// The options, keys, setup, save and room screens here are the same for every
// Quake-format game. Their pictures, the menus they go back to, and the key, level
// and teamplay names are the game's, in one MenuGame that its M_Init sets once.
// menu_maps.ts has its own (MapsMenuGame).
//
// The menus call each other in both directions (Options opens Touch, which goes
// back to Options). A screen imports the ones it opens and goes back through
// menu_game, so the files don't import each other in a circle.

import type { m_state_t, MenuScreen } from "./menu_state.ts";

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
export interface MenuPics {
  /** the banner at the left of most menus */
  plaque: string;
  /** the titles */
  options: string;
  keys: string;
  load: string;
  save: string;
  multiplayer: string;
  /** the multiplayer menu's three rows: join, new game, setup */
  multiplayer_rows: string;
  /** the player in the setup menu, recoloured (ClientAssets.translatedPic) */
  player: string;
}

/** A row of the keys menu: the command it binds, and its label */
export type MenuBind = readonly [command: string, label: string];

export interface MenuGame {
  /** The game's screens, its own and the shared ones. A state without does nothing */
  screens: Readonly<Partial<Record<m_state_t, MenuScreen>>>;
  /** Options, Multiplayer, Mods and Quit go back to it */
  M_Menu_Main_f(): void;
  /** Load, Save and Levels go back to it */
  M_Menu_SinglePlayer_f(): void;
  /** Join Game, Start Game and Setup go back to it */
  M_Menu_MultiPlayer_f(): void;
  /** Keys, Video, Touch and Advanced go back to it */
  M_Menu_Options_f(): void;
  /** Options' Credits row opens it */
  M_Menu_Credits_f(): void;
  pics: Readonly<MenuPics>;
  /** menu.c bindnames */
  bindnames: readonly MenuBind[];
  rooms: RoomMenuGame;
}

function M_NoGame(): never {
  throw new Error("menu_game: the game hasn't set its menus (M_InitMenus)");
}

/**
 * The running game's menus. Until a game sets them there are no screens, so
 * drawing, the mouse and the agent API find nothing to do.
 */
export let menu_game: MenuGame = {
  screens: {},
  M_Menu_Main_f: M_NoGame,
  M_Menu_SinglePlayer_f: M_NoGame,
  M_Menu_MultiPlayer_f: M_NoGame,
  M_Menu_Options_f: M_NoGame,
  M_Menu_Credits_f: M_NoGame,
  pics: {
    plaque: "",
    options: "",
    keys: "",
    load: "",
    save: "",
    multiplayer: "",
    multiplayer_rows: "",
    player: "",
  },
  bindnames: [],
  rooms: {
    recheck: M_NoGame,
    episodes: M_NoGame,
    numEpisodes: M_NoGame,
    level: M_NoGame,
    teamplayNames: M_NoGame,
  },
};

/** M_InitMenus (menu_dispatch.ts) calls it. */
export function set_menu_game(game: MenuGame): void {
  menu_game = game;
}

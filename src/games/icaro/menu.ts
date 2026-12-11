// Origin: Icaro; WinQuake/menu.c
// Icaro's menus: one main menu that starts, loads and saves a game itself, the
// credits, and what the shared screens (src/games/shared/menu_*.ts) take from
// the game (icaroMenus). The pictures are Icaro's base's (base/gen/menus.js).

import { cmdAddCommand, cmdExists } from "../../core/console/cmd.ts";
import type { ClientPic } from "../../core/game/game_module.ts";
import { hostTiming } from "../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../platform/ports/input_port.ts";
import { comFindFile, comListMaps } from "../../core/pak/pak.ts";
import { localServer } from "../../core/host/local_server.ts";
import { advancedScreen, advPageScreen } from "../shared/menu/menu_advanced.ts";
import {
  mInGame,
  mInitMenus,
  mToggleMenuF,
} from "../shared/menu/menu_dispatch.ts";
import {
  mDrawPic,
  mDrawSubPic,
  mDrawTextBox,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "../shared/menu/menu_draw.ts";
import type {
  MenuEpisode,
  MenuGame,
  MenuLevel,
  RoomMenuGame,
} from "../shared/menu/menu_game.ts";
import {
  gameOptionsScreen,
  mMenuGameOptionsF,
} from "../shared/menu/menu_gameoptions.ts";
import {
  lanConfigScreen,
  mMenuLanConfigF,
  slistScreen,
} from "../shared/menu/menu_join.ts";
import {
  keysScreen,
  mMenuKeysF,
  moveBindnames,
} from "../shared/menu/menu_keys.ts";
import {
  mMainClose,
  mMainContinue,
  mMainLauncher,
  mMainOpen,
  mMainQuit,
  mNewGame,
} from "../shared/menu/menu_main.ts";
import {
  mMenuMultiPlayerF,
  multiplayerScreen,
} from "../shared/menu/menu_multiplayer.ts";
import {
  mMenuOptionsF,
  mMenuVideoF,
  optionsScreen,
  videoScreen,
} from "../shared/menu/menu_options.ts";
import {
  LAUNCHER_COMMAND,
  mMenuQuitF,
  quitScreen,
} from "../shared/menu/menu_quit.ts";
import {
  loadScreen,
  mMenuLoadF,
  mMenuSaveF,
  saveScreen,
} from "../shared/menu/menu_save.ts";
import { mMenuSetupF, setupScreen } from "../shared/menu/menu_setup.ts";
import {
  m_advanced,
  m_advpage,
  m_credits,
  m_gameoptions,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_multiplayer,
  m_options,
  m_quit,
  m_save,
  m_setup,
  m_slist,
  m_touch,
  m_video,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "../shared/menu/menu_state.ts";
import { touchScreen } from "../shared/menu/menu_touch.ts";
import { qcServices } from "../shared/qc_services.ts";
import { PLAYER_PIC } from "./assets.ts";

// MAIN MENU

const PLAQUE_PIC = "gfx/qplaque.lmp";
const TITLE_PIC = "gfx/ttl_main.lmp";
/** mainRows' labels as one picture, a row every ROW_HEIGHT pixels */
const ROWS_PIC = "gfx/icaro_main.lmp";
const ROWS_TOP = 32;
const ROW_HEIGHT = 20;

interface MainRow {
  id: string;
  label: string;
  shown(): boolean;
  run(): void;
}

const always = () => true;

/** In the order of ROWS_PIC. */
const mainRows: readonly MainRow[] = [
  {
    id: "main.continue",
    label: "Continue",
    shown: mInGame,
    run: mMainContinue,
  },
  { id: "main.new_game", label: "New Game", shown: always, run: mNewGame },
  { id: "main.load", label: "Load", shown: always, run: mMenuLoadF },
  {
    id: "main.save",
    label: "Save",
    // mMenuSaveF opens nothing without a single player game
    shown: () => localServer().active && localServer().maxClients === 1,
    run: mMenuSaveF,
  },
  {
    id: "main.rooms",
    label: "Rooms",
    shown: always,
    run: mMenuMultiPlayerF,
  },
  {
    id: "main.options",
    label: "Options",
    shown: always,
    run: mMenuOptionsF,
  },
  { id: "main.quit", label: "Quit", shown: always, run: mMainQuit },
  {
    id: "main.launcher",
    label: "Launcher",
    shown: () => cmdExists(LAUNCHER_COMMAND),
    run: mMainLauncher,
  },
];

// the mainRows that show, from the top (mMainCount)
const shown = new Uint8Array(mainRows.length);
/** @see WinQuake/menu.c m_main_cursor */
let mMainCursor = 0;
// null for a game without it: the rows are text then
let mMainRowsPic: ClientPic = null;

/** Fills `shown`, keeps the cursor on a row, and returns how many show. */
function mMainCount(): number {
  let count = 0;
  for (let i = 0; i < mainRows.length; i++) {
    if (mainRows[i].shown()) shown[count++] = i;
  }
  if (mMainCursor >= count) mMainCursor = count - 1;
  return count;
}

/** @see WinQuake/menu.c M_Menu_Main_f */
export function mMenuMainF(): void {
  mMainOpen();
  // drawCachePic prints each time it misses, so look before drawing
  mMainRowsPic = comFindFile(ROWS_PIC) !== null ?
    qcServices.drawCachePic(ROWS_PIC) :
    null;
}

/** @see WinQuake/menu.c M_Main_Draw */
function mMainDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(PLAQUE_PIC));
  const title = qcServices.drawCachePic(TITLE_PIC);
  if (title !== null) mDrawPic((320 - title.width) / 2, 4, title);

  const count = mMainCount();
  for (let i = 0; i < count; i++) {
    const y = ROWS_TOP + i * ROW_HEIGHT;
    if (mMainRowsPic !== null) {
      mDrawSubPic(72, y, mMainRowsPic, shown[i] * ROW_HEIGHT, ROW_HEIGHT);
    } else {
      mPrint(74, y + 6, mainRows[shown[i]].label);
    }
  }

  const f = Math.floor(hostTiming.hostTime * 10) % 6;
  mDrawTransPic(
    54,
    ROWS_TOP + mMainCursor * ROW_HEIGHT,
    qcServices.drawCachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

/** @see WinQuake/menu.c M_Main_Key */
function mMainKey(key: number) {
  const count = mMainCount();

  switch (key) {
    case K_ESCAPE:
      mMainClose();
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mMainCursor = (mMainCursor + 1) % count;
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mMainCursor = (mMainCursor + count - 1) % count;
      break;

    case K_ENTER:
      menuState.mEntersound = true;
      mainRows[shown[mMainCursor]].run();
      break;
  }
}

const mainScreen = mScreen({
  draw: mMainDraw,
  key: mMainKey,
  rowAt: (vy, slack) => mRowAt(vy, ROWS_TOP, ROW_HEIGHT, mMainCount(), slack),
  hover: (row) => {
    mMainCursor = row;
  },
  click: (row) => {
    mMainCursor = row;
    mMainKey(K_ENTER);
  },
  cursor: () => mMainCursor,
  rows: () =>
    mainRows.filter((row) => row.shown()).map((row) => mRow(row.id, row.label)),
});

// CREDITS

const SOURCE_URL = "https://github.com/phughesmcr/icaro-engine";
const SOURCE_TOP = 148;

function mOpenSource() {
  if (typeof window !== "undefined") window.open(SOURCE_URL, "_blank");
}

function mMenuCreditsF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_credits;
  menuState.mEntersound = true;
}

function mCreditsDraw() {
  mDrawTextBox(0, 16, 38, 18);
  mPrintWhite(16, 32, "Icaro Engine");
  mPrint(16, 48, "Based on three-quake by mrdoob");
  mPrintWhite(16, 68, "With code from");
  mPrint(16, 80, "Quake, by id Software");
  mPrint(16, 90, "QuakeSpasm and Ironwail");
  mPrintWhite(16, 110, "Colours");
  mPrint(16, 122, "Quake's palette (public domain)");
  mPrintWhite(16, SOURCE_TOP, "Source code");
  mPrint(16, SOURCE_TOP + 10, "github.com/phughesmcr/icaro-engine");
}

function mCreditsKey(key: number) {
  if (key === K_ESCAPE) mMenuOptionsF(); // its Credits row opened this
  else if (key === K_ENTER) mOpenSource();
}

const creditsScreen = mScreen({
  draw: mCreditsDraw,
  key: mCreditsKey,
  clickPage: (_vx, vy) => mCreditsKey(vy >= SOURCE_TOP ? K_ENTER : K_ESCAPE),
});

// ROOMS

// The levels a room can start on: every map in the mounted paks, so a game
// needs no list of its own. One episode holds them all.
let levels: MenuLevel[] = [];
const episode: MenuEpisode = {
  description: "All levels",
  firstLevel: 0,
  levels: 0,
};
const episodes: readonly MenuEpisode[] = [episode];
const teamplayNames = ["Off", "No Friendly Fire", "Friendly Fire"];

/** A new game's map is first, then the rest by name. */
function mRoomsListLevels() {
  // 0: the base's maps are smaller than Quake's item models, which the default
  // size leaves out, so those go by their names here
  const names = comListMaps(0).map((map) => map.name)
    .filter((name) => name !== "start" && /^(?!b_)[\w-]+$/i.test(name));
  levels = ["start", ...names].map((name) => ({ name, description: "" }));
  episode.levels = levels.length;
}

const icaroRooms: RoomMenuGame = {
  recheck: mRoomsListLevels,
  episodes: () => episodes,
  numEpisodes: () => episodes.length,
  level: (index) => levels[index],
  teamplayNames: () => teamplayNames,
};

// WHAT THE SHARED SCREENS TAKE

const icaroMenus: MenuGame = {
  screens: {
    [m_main]: mainScreen,
    [m_load]: loadScreen,
    [m_save]: saveScreen,
    [m_multiplayer]: multiplayerScreen,
    [m_setup]: setupScreen,
    [m_options]: optionsScreen,
    [m_video]: videoScreen,
    [m_keys]: keysScreen,
    [m_quit]: quitScreen,
    [m_lanconfig]: lanConfigScreen,
    [m_gameoptions]: gameOptionsScreen,
    [m_slist]: slistScreen,
    [m_credits]: creditsScreen,
    [m_touch]: touchScreen,
    [m_advanced]: advancedScreen,
    [m_advpage]: advPageScreen,
  },
  mMenuMainF,
  // Load and Save are the main menu's own rows
  mMenuSinglePlayerF: mMenuMainF,
  mMenuMultiPlayerF,
  mMenuOptionsF,
  mMenuCreditsF,
  pics: {
    plaque: PLAQUE_PIC,
    options: "gfx/p_option.lmp",
    keys: "gfx/ttl_cstm.lmp",
    load: "gfx/p_load.lmp",
    save: "gfx/p_save.lmp",
    multiplayer: "gfx/ttl_rooms.lmp",
    multiplayerRows: "gfx/mp_menu.lmp",
    player: PLAYER_PIC,
  },
  bindnames: [["+attack", "attack"], ...moveBindnames],
  rooms: icaroRooms,
};

/**
 * GameClient.initMenus
 * @see WinQuake/menu.c M_Init
 */
export function mInit(): void {
  mInitMenus(icaroMenus);
  mRoomsListLevels();

  cmdAddCommand("togglemenu", mToggleMenuF);
  cmdAddCommand("menu_main", mMenuMainF);
  cmdAddCommand("menu_load", mMenuLoadF);
  cmdAddCommand("menu_save", mMenuSaveF);
  cmdAddCommand("menu_multiplayer", mMenuMultiPlayerF);
  cmdAddCommand("menu_setup", mMenuSetupF);
  cmdAddCommand("menu_options", mMenuOptionsF);
  cmdAddCommand("menu_keys", mMenuKeysF);
  cmdAddCommand("menu_video", mMenuVideoF);
  cmdAddCommand("menu_credits", mMenuCreditsF);
  cmdAddCommand("menu_quit", mMenuQuitF);
  cmdAddCommand("menu_lanconfig", mMenuLanConfigF);
  cmdAddCommand("menu_gameoptions", mMenuGameOptionsF);
}

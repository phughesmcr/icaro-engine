// Origin: Icaro; WinQuake/menu.c
// Icaro's menus: one main menu that starts, loads and saves a game itself, the
// credits, and what the shared screens (src/games/shared/menu_*.ts) take from
// the game (icaroMenus). The pictures are Icaro's base's (content/base/gen/menus.ts).

import { cmdAddCommand, cmdExists } from "../../console/cmd.ts";
import type { ClientPic } from "../../game-api/game_module.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { SERVER_OK } from "../../platform/trust.ts";
import { ICARO_SOURCE_URL } from "../../platform/source_url.ts";
import { comFindFile, comListMaps } from "../../fs/game_files.ts";
import { comFirstMap } from "../../fs/game_settings.ts";
import { localServer } from "../../host/local_server.ts";
import { advancedScreen, advPageScreen } from "../../ui/menu/advanced.ts";
import { mInGame, mInitMenus, mToggleMenuF } from "../../ui/menu/dispatch.ts";
import {
  mDrawDot,
  mDrawPic,
  mDrawPicRow,
  mDrawTextBox,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "../../ui/menu/draw.ts";
import { mTapConfirm } from "../../ui/menu/big_rows.ts";
import type {
  MenuEpisode,
  MenuGame,
  MenuLevel,
  RoomMenuGame,
} from "../../ui/menu/game.ts";
import {
  gameOptionsScreen,
  mMenuGameOptionsF,
} from "../../ui/menu/gameoptions.ts";
import { inviteScreen, mMenuInviteCommandF } from "../../ui/menu/invite.ts";
import { joinFailedScreen } from "../../ui/menu/join_failed.ts";
import { playersScreen } from "../../ui/menu/players.ts";
import {
  lanConfigScreen,
  mMenuLanConfigF,
  slistScreen,
} from "../../ui/menu/join.ts";
import { keysBindnames, keysScreen, mMenuKeysF } from "../../ui/menu/keys.ts";
import {
  mMainClose,
  mMainContinue,
  mMainLauncher,
  mMainOpen,
  mMainQuit,
  mNewGame,
  mNewGameQuestion,
} from "../../ui/menu/main.ts";
import {
  mMenuMultiPlayerF,
  multiplayerScreen,
} from "../../ui/menu/multiplayer.ts";
import {
  mMenuOptionsF,
  mMenuVideoF,
  optionsScreen,
  videoScreen,
} from "../../ui/menu/options.ts";
import {
  LAUNCHER_COMMAND,
  mMenuQuitF,
  quitScreen,
} from "../../ui/menu/quit.ts";
import {
  loadScreen,
  mMenuLoadF,
  mMenuSaveF,
  saveScreen,
} from "../../ui/menu/save.ts";
import { mMenuSetupF, setupScreen } from "../../ui/menu/setup.ts";
import {
  m_advanced,
  m_advpage,
  m_credits,
  m_gameoptions,
  m_invite,
  m_joinfailed,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_multiplayer,
  m_options,
  m_players,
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
} from "../../ui/menu/menu_state.ts";
import { touchScreen } from "../../ui/menu/touch.ts";
import { qcServices } from "../shared/qc_services.ts";
import { PLAYER_PIC } from "./assets.ts";
import { pageHasRooms } from "../../platform/page_settings.ts";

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
// pageHasRooms, read as the menu opens
let mHasRooms = true;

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
    shown: () => mHasRooms,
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
  mHasRooms = pageHasRooms();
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
    mMainDrawRow(i, ROWS_TOP + i * ROW_HEIGHT + 6);
  }

  mDrawDot(ROWS_TOP + mMainCursor * ROW_HEIGHT + 6);
}

function mMainDrawRow(i: number, y: number) {
  mDrawPicRow(y, mMainRowsPic, shown[i], mainRows[shown[i]].label);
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
  big: {
    plaque: true,
    pic: () => TITLE_PIC,
    count: mMainCount,
    drawRow: mMainDrawRow,
  },
  draw: mMainDraw,
  key: mMainKey,
  rowAt: (vy) => mRowAt(vy, ROWS_TOP, ROW_HEIGHT, mMainCount()),
  hover: (row) => {
    mMainCursor = row;
  },
  click: (row) => {
    mMainCursor = row;
    mTapConfirm(
      mainRows[shown[row]].run === mNewGame ? mNewGameQuestion() : null,
      () => mMainKey(K_ENTER),
    );
  },
  cursor: () => mMainCursor,
  rows: () =>
    mainRows.filter((row) => row.shown()).map((row) => mRow(row.id, row.label)),
});

// CREDITS

const SOURCE_TOP = 148;

function mOpenSource() {
  if (typeof window !== "undefined") window.open(ICARO_SOURCE_URL, "_blank");
}

function mMenuCreditsF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_credits;
  menuState.mEntersound = true;
}

// The credits as drawn: menu y, whether in white, the text
const ICARO_CREDITS_LINES: readonly (readonly [number, boolean, string])[] = [
  [32, true, "Icaro Engine"],
  [48, false, "Based on three-quake by mrdoob"],
  [68, true, "With code from"],
  [80, false, "Quake, by id Software"],
  [90, false, "QuakeSpasm and Ironwail"],
  [110, true, "Colours"],
  [122, false, "Quake's palette (public domain)"],
  [SOURCE_TOP, true, "Source code"],
  [SOURCE_TOP + 10, false, ICARO_SOURCE_URL.replace("https://", "")],
];

function mCreditsDraw() {
  mDrawTextBox(0, 16, 38, 18);
  for (let i = 0; i < ICARO_CREDITS_LINES.length; i++) {
    const line = ICARO_CREDITS_LINES[i];
    if (line[1]) mPrintWhite(16, line[0], line[2]);
    else mPrint(16, line[0], line[2]);
  }
}

// Each line a row of text that does nothing; Enter opens the source code
function mCreditsRows() {
  return ICARO_CREDITS_LINES.map(([y, , text]) => mRow("credits.y" + y, text));
}

function mCreditsKey(key: number) {
  if (key === K_ESCAPE) mMenuOptionsF(); // its Credits row opened this
  else if (key === K_ENTER) mOpenSource();
}

const creditsScreen = mScreen({
  draw: mCreditsDraw,
  key: mCreditsKey,
  clickPage: (_vx, vy) => mCreditsKey(vy >= SOURCE_TOP ? K_ENTER : K_ESCAPE),
  rows: mCreditsRows,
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

/** A new game's map (icaro.json's firstMap) is first, then the rest by name. */
function mRoomsListLevels() {
  // 0: the base's maps are smaller than Quake's item models, which the default
  // size leaves out, so those go by their names here
  const first = comFirstMap();
  const names = comListMaps(0).map((map) => map.name)
    .filter((name) => name !== first && /^(?!b_)[\w-]+$/i.test(name));
  levels = [first, ...names].map((name) => ({ name, description: "" }));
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
    [m_invite]: inviteScreen,
    [m_players]: playersScreen,
    [m_joinfailed]: joinFailedScreen,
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
  bindnames: keysBindnames([["+attack", "attack"]]),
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
  // SERVER_OK: content/base/qc/run.qc trigger_invite
  cmdAddCommand("menu_invite", mMenuInviteCommandF, SERVER_OK);
  cmdAddCommand("menu_setup", mMenuSetupF);
  cmdAddCommand("menu_options", mMenuOptionsF);
  cmdAddCommand("menu_keys", mMenuKeysF);
  cmdAddCommand("menu_video", mMenuVideoF);
  // SERVER_OK: the rerelease's endings (quakec oldone.qc finale_6)
  cmdAddCommand("menu_credits", mMenuCreditsF, SERVER_OK);
  cmdAddCommand("menu_quit", mMenuQuitF);
  cmdAddCommand("menu_lanconfig", mMenuLanConfigF);
  cmdAddCommand("menu_gameoptions", mMenuGameOptionsF);
}

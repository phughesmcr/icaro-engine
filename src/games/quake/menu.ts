// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c; Ironwail Quake/menu.c
// Quake's menus
// The main, single player, help and credits screens, and what the shared screens
// (src/games/shared/menu_*.ts) take from Quake (quakeMenus). Its levels are in
// menu_levels.ts.

import { cmdAddCommand, cmdExists } from "../../core/console/cmd.ts";
import { type ClientPic } from "../../core/game/game_module.ts";
import { hostTiming } from "../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/ports/input_port.ts";
import { comFindFile } from "../../core/pak/pak.ts";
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
import { type MenuBind, type MenuGame } from "../shared/menu/menu_game.ts";
import {
  gameOptionsScreen,
  mGameOptionsResetLevel,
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
  mapsScreen,
  mMapsSetGame,
  mMenuMapsCmd,
  mMenuMapsF,
  mMenuModsF,
  modsScreen,
} from "../shared/menu/menu_maps.ts";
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
  m_help,
  m_keys,
  m_lanconfig,
  m_load,
  m_main,
  m_maps,
  m_modemconfig,
  m_mods,
  m_multiplayer,
  m_net,
  m_none,
  m_options,
  m_quit,
  m_save,
  m_search,
  m_serialconfig,
  m_setup,
  m_singleplayer,
  m_slist,
  m_touch,
  m_video,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  type MState,
  setKeyDest,
} from "../shared/menu/menu_state.ts";
import { touchScreen } from "../shared/menu/menu_touch.ts";
import { qcServices } from "../shared/qc_services.ts";
import { MENUPLYR_PIC } from "./assets.ts";
import { quake_args_state } from "./content.ts";
import { quakeMapsMenu, quakeRoomMenu } from "./menu_levels.ts";

// MAIN MENU

let m_main_cursor = 0;
// Ironwail's order, with Mods between Options and Help
const MAIN_ITEMS = 6;
// mainmenu.lmp's rows above the Mods row, in pixels
const MAIN_SPLIT = 60;

// The main menu's rows below Continue
function M_Main_Count() {
  return cmdExists(LAUNCHER_COMMAND) ? MAIN_ITEMS + 1 : MAIN_ITEMS;
}
// Whether the content has the two rows Ironwail adds (M_CheckMods)
let m_main_modsgfx = false;

/** The Continue row's picture, in Icaro's engine pak */
export const M_CONTINUE_PIC = "icaro/menu/continue.png";
// decoded by the app (M_LoadPics); null without the engine pak
let m_continue_pic: ClientPic = null;

/** Not in C: sets the picture of the main menu's Continue row. */
export function M_SetContinuePic(pic: ClientPic): void {
  m_continue_pic = pic;
}

/**
 * Not in C: GameClient.loadPics. Without the Continue picture the main menu
 * draws the row as text.
 */
export async function M_LoadPics(
  load: (path: string) => Promise<ClientPic>,
): Promise<void> {
  M_SetContinuePic(await load(M_CONTINUE_PIC));
}

let m_singleplayer_mapsgfx = false;

/**
 * Ironwail M_CheckCustomGfx, without its hashes of id's pictures: whether
 * path comes from the pak of the picture it extends, or a later one.
 *
 * Deviation: Ironwail hides the Mods or Maps row when it doesn't (ironwail.pak
 * supplies them); here the row stays, as text.
 */
function M_CheckCustomGfx(path: string, basepath: string) {
  const custom = comFindFile(path);
  if (custom === null) return false;
  const base = comFindFile(basepath);
  return base === null || custom.pathId >= base.pathId;
}

/** @see WinQuake/menu.c M_Menu_Main_f */
export function mMenuMainF(): void {
  mMainOpen();
  m_main_modsgfx = M_CheckCustomGfx("gfx/menumods.lmp", "gfx/mainmenu.lmp");
}

// mainmenu.lmp with the Mods row in the middle (Ironwail M_Main_Draw)
function M_Main_DrawRows(y: number, mainPic: ClientPic) {
  if (mainPic !== null) mDrawSubPic(72, y, mainPic, 0, MAIN_SPLIT);
  if (m_main_modsgfx) {
    mDrawTransPic(
      72,
      y + MAIN_SPLIT,
      qcServices.drawCachePic("gfx/menumods.lmp"),
    );
  } else {
    mPrint(74, y + MAIN_SPLIT + 6, "MODS");
  }
  // a short strip (no PAK pictures) has no rows below the split
  if (mainPic !== null && mainPic.height > MAIN_SPLIT) {
    mDrawSubPic(
      72,
      y + MAIN_SPLIT + 20,
      mainPic,
      MAIN_SPLIT,
      mainPic.height - MAIN_SPLIT,
    );
  }
}

function M_Main_Draw() {
  const inGame = mInGame();

  mDrawTransPic(16, 4, qcServices.drawCachePic("gfx/qplaque.lmp"));
  const p = qcServices.drawCachePic("gfx/ttl_main.lmp");
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  // menu.c M_Main_Draw draws gfx/mainmenu.lmp. The port adds a Continue row
  // above it while in a game. Only that row comes from Icaro's engine pak
  // (M_CONTINUE_PIC, 21 px of Icaro's own plain lettering, since neither id1
  // nor LibreQuake has a Continue graphic), as text without it; the five C
  // rows always come from the game's data, whose fourth row reads HELP,
  // because it opens M_Menu_Help_f. Ironwail's Mods row splits them after the
  // third.
  const mainPic = qcServices.drawCachePic("gfx/mainmenu.lmp");

  if (inGame) {
    if (m_continue_pic !== null) {
      mDrawSubPic(72, 32, m_continue_pic, 0, 21);
    } else {
      mPrint(74, 32 + 6, "CONTINUE");
    }
    M_Main_DrawRows(52, mainPic);
  } else {
    M_Main_DrawRows(32, mainPic);
  }

  if (cmdExists(LAUNCHER_COMMAND)) {
    mPrint(74, (inGame ? 52 : 32) + MAIN_ITEMS * 20 + 6, "LAUNCHER");
  }

  const f = Math.floor(hostTiming.hostTime * 10) % 6;
  mDrawTransPic(
    54,
    32 + m_main_cursor * 20,
    qcServices.drawCachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

function M_Main_Key(key: number) {
  const inGame = mInGame();
  const itemCount = M_Main_Count() + (inGame ? 1 : 0);

  switch (key) {
    case K_ESCAPE:
      mMainClose();
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (++m_main_cursor >= itemCount) {
        m_main_cursor = 0;
      }
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (--m_main_cursor < 0) {
        m_main_cursor = itemCount - 1;
      }
      break;

    case K_ENTER: {
      menuState.mEntersound = true;

      // Adjust cursor for menu action - if in-game, cursor 0 is Continue
      const actionCursor = inGame ? m_main_cursor - 1 : m_main_cursor;

      if (inGame && m_main_cursor === 0) {
        mMainContinue();
        break;
      }

      switch (actionCursor) {
        case 0:
          mMenuSinglePlayerF();
          break;
        case 1:
          mMenuMultiPlayerF();
          break;
        case 2:
          mMenuOptionsF();
          break;
        case 3:
          mMenuModsF();
          break;
        case 4:
          M_Menu_Help_f();
          break;
        case 5:
          mMainQuit();
          break;
        case 6:
          mMainLauncher();
          break;
      }

      break;
    }
  }
}

// SINGLE PLAYER MENU

let m_singleplayer_cursor = 0;
const SINGLEPLAYER_ITEMS = 4; // Ironwail: the fourth is Maps

/** @see WinQuake/menu.c M_Menu_SinglePlayer_f */
function mMenuSinglePlayerF() {
  setKeyDest(key_menu);
  menuState.mState = m_singleplayer;
  menuState.mEntersound = true;
  m_singleplayer_mapsgfx = M_CheckCustomGfx(
    "gfx/sp_maps.lmp",
    "gfx/sp_menu.lmp",
  );
}

function M_SinglePlayer_Draw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic("gfx/qplaque.lmp"));
  const p = qcServices.drawCachePic("gfx/ttl_sgl.lmp");
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);
  mDrawTransPic(72, 32, qcServices.drawCachePic("gfx/sp_menu.lmp"));
  if (m_singleplayer_mapsgfx) {
    mDrawTransPic(72, 92, qcServices.drawCachePic("gfx/sp_maps.lmp"));
  } else {
    mPrint(74, 98, "MAPS");
  }

  const f = Math.floor(hostTiming.hostTime * 10) % 6;
  mDrawTransPic(
    54,
    32 + m_singleplayer_cursor * 20,
    qcServices.drawCachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );
}

function M_SinglePlayer_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuMainF();
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (++m_singleplayer_cursor >= SINGLEPLAYER_ITEMS) {
        m_singleplayer_cursor = 0;
      }
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (--m_singleplayer_cursor < 0) {
        m_singleplayer_cursor = SINGLEPLAYER_ITEMS - 1;
      }
      break;

    case K_ENTER:
      menuState.mEntersound = true;

      switch (m_singleplayer_cursor) {
        case 0:
          mNewGame();
          break;
        case 1:
          mMenuLoadF();
          break;
        case 2:
          mMenuSaveF();
          break;
        case 3:
          mMenuMapsF();
          break;
      }

      break;
  }
}

function M_MainRows() {
  const rows = mInGame() ? [mRow("main.continue", "Continue")] : [];
  rows.push(
    mRow("main.single_player", "Single Player"),
    mRow("main.multiplayer", "Multiplayer"),
    mRow("main.options", "Options"),
    mRow("main.mods", "Mods"),
    mRow("main.help", "Help"),
    mRow("main.quit", "Quit"),
  );
  if (cmdExists(LAUNCHER_COMMAND)) {
    rows.push(mRow("main.launcher", "Launcher"));
  }
  return rows;
}

// HELP MENU

// menu.c M_Menu_Help_f / M_Help_Draw / M_Help_Key: pages through
// gfx/help0.lmp-help5.lmp. The port's credits screen stays reachable with
// the menu_credits command.
let help_page = 0;
const NUM_HELP_PAGES = 6;

function M_Menu_Help_f() {
  setKeyDest(key_menu);
  menuState.mState = m_help;
  menuState.mEntersound = true;
  help_page = 0;
}

function M_Help_Draw() {
  mDrawPic(0, 0, qcServices.drawCachePic("gfx/help" + help_page + ".lmp"));
}

function M_Help_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuMainF();
      break;

    case K_UPARROW:
    case K_RIGHTARROW:
      menuState.mEntersound = true;
      if (++help_page >= NUM_HELP_PAGES) {
        help_page = 0;
      }
      break;

    case K_DOWNARROW:
    case K_LEFTARROW:
      menuState.mEntersound = true;
      if (--help_page < 0) {
        help_page = NUM_HELP_PAGES - 1;
      }
      break;
  }
}

// CREDITS MENU

const CREDITS_SOURCE_URL = "https://github.com/phughesmcr/icaro-engine";

function M_OpenCreditsSource() {
  if (typeof window !== "undefined") {
    window.open(CREDITS_SOURCE_URL, "_blank");
  }
}

/** @see Ironwail Quake/menu.c M_Menu_Credits_f */
function mMenuCreditsF() {
  setKeyDest(key_menu);
  menuState.mState = m_credits;
  menuState.mEntersound = true;
}

function M_Credits_Draw() {
  mDrawTextBox(0, 0, 38, 23);
  mPrintWhite(16, 12, "  Quake version 1.09 by id Software\n");
  mPrintWhite(16, 28, "Programming        Art \n");
  mPrint(16, 36, " John Carmack       Adrian Carmack\n");
  mPrint(16, 44, " Michael Abrash     Kevin Cloud\n");
  mPrint(16, 52, " John Cash          Paul Steed\n");
  mPrint(16, 60, " Dave 'Zoid' Kirsch\n");
  mPrintWhite(16, 76, "Design             Biz\n");
  mPrint(16, 84, " John Romero        Jay Wilbur\n");
  mPrint(16, 92, " Sandy Petersen     Mike Wilson\n");
  mPrint(16, 100, " American McGee     Donna Jackson\n");
  mPrint(16, 108, " Tim Willits        Todd Hollenshead\n");
  mPrintWhite(16, 124, "Support            Id Mom\n");
  mPrint(16, 132, " Barrett Alexander  Shawn Green\n");
  mPrintWhite(16, 148, "Icaro Engine\n");
  mPrint(16, 156, " Based on three-quake by mrdoob\n");
  mPrintWhite(16, 172, "Source code\n");
  mPrint(16, 180, " github.com/phughesmcr/icaro-engine\n");
}

function M_Credits_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuOptionsF(); // reached from the Options menu
      break;
    case K_ENTER:
      M_OpenCreditsSource();
      break;
  }
}

function M_Credits_Touch(_vx: number, vy: number) {
  if (vy >= 172) {
    M_OpenCreditsSource();
    return;
  }

  M_Credits_Key(K_ESCAPE);
}

// PUBLIC API

export function M_Init(): void {
  mMapsSetGame(quakeMapsMenu);
  mInitMenus(quakeMenus);

  // menu.c starts at the first episode. A host that ran M_Init before (the
  // tests do) may have left the selection past a mission pack's lists
  if (quake_args_state.standard_quake === false) mGameOptionsResetLevel();

  cmdAddCommand("togglemenu", mToggleMenuF);
  cmdAddCommand("menu_main", mMenuMainF);
  cmdAddCommand("menu_singleplayer", mMenuSinglePlayerF);
  cmdAddCommand("menu_maps", mMenuMapsCmd);
  cmdAddCommand("menu_mods", mMenuModsF);
  cmdAddCommand("menu_load", mMenuLoadF);
  cmdAddCommand("menu_save", mMenuSaveF);
  cmdAddCommand("menu_multiplayer", mMenuMultiPlayerF);
  cmdAddCommand("menu_setup", mMenuSetupF);
  cmdAddCommand("menu_options", mMenuOptionsF);
  cmdAddCommand("menu_keys", mMenuKeysF);
  cmdAddCommand("menu_video", mMenuVideoF);
  cmdAddCommand("help", M_Menu_Help_f);
  cmdAddCommand("menu_credits", mMenuCreditsF);
  cmdAddCommand("menu_quit", mMenuQuitF);
  cmdAddCommand("menu_lanconfig", mMenuLanConfigF);
  cmdAddCommand("menu_gameoptions", mMenuGameOptionsF);
}

// MENU SCREENS

const menuScreens: Record<MState, MenuScreen> = {
  [m_none]: mScreen(),
  [m_main]: mScreen({
    draw: M_Main_Draw,
    key: M_Main_Key,
    rowAt: (vy, slack) =>
      mRowAt(vy, 32, 20, M_Main_Count() + (mInGame() ? 1 : 0), slack),
    hover: (row) => {
      m_main_cursor = row;
    },
    click: (row) => {
      m_main_cursor = row;
      M_Main_Key(K_ENTER);
    },
    cursor: () => m_main_cursor,
    rows: M_MainRows,
  }),
  [m_singleplayer]: mScreen({
    draw: M_SinglePlayer_Draw,
    key: M_SinglePlayer_Key,
    rowAt: (vy, slack) => mRowAt(vy, 32, 20, SINGLEPLAYER_ITEMS, slack),
    hover: (row) => {
      m_singleplayer_cursor = row;
    },
    click: (row) => {
      m_singleplayer_cursor = row;
      M_SinglePlayer_Key(K_ENTER);
    },
    cursor: () => m_singleplayer_cursor,
    rows: () => [
      mRow("singleplayer.new_game", "New Game"),
      mRow("singleplayer.load", "Load"),
      mRow("singleplayer.save", "Save"),
      mRow("singleplayer.maps", "Maps"),
    ],
  }),
  [m_load]: loadScreen,
  [m_save]: saveScreen,
  [m_multiplayer]: multiplayerScreen,
  [m_setup]: setupScreen,
  [m_net]: mScreen(),
  [m_options]: optionsScreen,
  [m_video]: videoScreen,
  [m_keys]: keysScreen,
  [m_help]: mScreen({
    draw: M_Help_Draw,
    key: M_Help_Key,
    // Touch has no arrow keys: a tap on the page turns it
    clickPage: () => M_Help_Key(K_RIGHTARROW),
  }),
  [m_quit]: quitScreen,
  [m_serialconfig]: mScreen(),
  [m_modemconfig]: mScreen(),
  [m_lanconfig]: lanConfigScreen,
  [m_gameoptions]: gameOptionsScreen,
  [m_search]: mScreen(),
  [m_slist]: slistScreen,
  [m_credits]: mScreen({
    draw: M_Credits_Draw,
    key: M_Credits_Key,
    clickPage: M_Credits_Touch,
  }),
  [m_touch]: touchScreen,
  [m_advanced]: advancedScreen,
  [m_advpage]: advPageScreen,
  [m_maps]: mapsScreen,
  [m_mods]: modsScreen,
};

// QS/Ironwail add the previous-weapon row (impulse 12) and Ironwail the
// weapon rows (impulse 1-8) to id's list. Labels stop before the cursor at
// x 130, so the launchers are shortened.
const bindnames: readonly MenuBind[] = [
  ["+attack", "attack"],
  ["impulse 10", "next weapon"],
  ["impulse 12", "prev weapon"],
  ["impulse 1", "axe"],
  ["impulse 2", "shotgun"],
  ["impulse 3", "super shotgun"],
  ["impulse 4", "nailgun"],
  ["impulse 5", "super nailgun"],
  ["impulse 6", "grenades"],
  ["impulse 7", "rockets"],
  ["impulse 8", "thunderbolt"],
  ...moveBindnames,
];

/** Quake's menus, for the shared screens. M_Init sets it. */
const quakeMenus: MenuGame = {
  screens: menuScreens,
  mMenuMainF,
  mMenuSinglePlayerF,
  mMenuMultiPlayerF,
  mMenuOptionsF,
  mMenuCreditsF,
  pics: {
    plaque: "gfx/qplaque.lmp",
    options: "gfx/p_option.lmp",
    keys: "gfx/ttl_cstm.lmp",
    load: "gfx/p_load.lmp",
    save: "gfx/p_save.lmp",
    multiplayer: "gfx/p_multi.lmp",
    multiplayerRows: "gfx/mp_menu.lmp",
    player: MENUPLYR_PIC,
  },
  bindnames,
  rooms: quakeRoomMenu,
};

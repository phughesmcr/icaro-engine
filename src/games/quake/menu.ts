// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c; Ironwail Quake/menu.c
// Quake's menus
// The main, single player, help and credits screens, and what the shared screens
// (src/games/shared/menu_*.ts) take from Quake (quakeMenus). Its levels are in
// menu_levels.ts.

import { ICARO_SOURCE_URL } from "../../platform/source_url.ts";
import { cmdAddCommand, cmdExists } from "../../console/cmd.ts";
import { type ClientPic } from "../../game-api/game_module.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { SERVER_OK } from "../../platform/trust.ts";
import { comFindFile } from "../../fs/game_files.ts";
import { crcInit, crcProcessByte, crcValue } from "../../util/crc.ts";
import { advancedScreen, advPageScreen } from "../../ui/menu/advanced.ts";
import { mInGame, mInitMenus, mToggleMenuF } from "../../ui/menu/dispatch.ts";
import {
  mDrawDot,
  mDrawPic,
  mDrawPicRow,
  mDrawSubPic,
  mDrawTextBox,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "../../ui/menu/draw.ts";
import { mTapConfirm } from "../../ui/menu/big_rows.ts";
import { type MenuBind, type MenuGame } from "../../ui/menu/game.ts";
import {
  gameOptionsScreen,
  mGameOptionsResetLevel,
  mMenuGameOptionsF,
} from "../../ui/menu/gameoptions.ts";
import { inviteScreen, mMenuInviteCommandF } from "../../ui/menu/invite.ts";
import { joinFailedScreen } from "../../ui/menu/join_failed.ts";
import { skillScreen } from "../../ui/menu/skill.ts";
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
  mapsScreen,
  mMapsSetGame,
  mMenuMapsCmd,
  mMenuMapsF,
  mMenuModsF,
  modsScreen,
} from "../../ui/menu/maps.ts";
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
  m_help,
  m_invite,
  m_joinfailed,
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
  m_players,
  m_quit,
  m_save,
  m_search,
  m_serialconfig,
  m_setup,
  m_singleplayer,
  m_skill,
  m_slist,
  m_touch,
  m_video,
  type MenuScreen,
  menuState,
  mPicRow,
  mRow,
  mScreen,
  type MState,
  setKeyDest,
} from "../../ui/menu/menu_state.ts";
import { touchScreen } from "../../ui/menu/touch.ts";
import { qcServices } from "../shared/qc_services.ts";
import { MENUPLYR_PIC } from "./assets.ts";
import { quakeArgsState } from "./content.ts";
import { quakeMapsMenu, quakeRoomMenu } from "./menu_levels.ts";

// MAIN MENU

/** @see WinQuake/menu.c m_main_cursor */
let mMainCursor = 0;
// Ironwail's order, with Mods between Options and Help
const MAIN_ITEMS = 6;
// for content without mainmenu.lmp
const MAIN_NAMES = [
  "SINGLE PLAYER",
  "MULTIPLAYER",
  "OPTIONS",
  "MODS",
  "HELP",
  "QUIT",
];
// mainmenu.lmp's rows above the Mods row, in pixels
const MAIN_SPLIT = 60;

// The main menu's rows below Continue
function mMainCount() {
  return cmdExists(LAUNCHER_COMMAND) ? MAIN_ITEMS + 1 : MAIN_ITEMS;
}
function mMainRowCount() {
  return mMainCount() + (mInGame() ? 1 : 0);
}
// Whether the content has the two rows Ironwail adds (M_CheckMods)
let mMainModsgfx = false;

// Pictures a mod can give for the two rows the port adds, as gfx/menumods.lmp
// is Ironwail's for Mods. Whether the content has them: mMenuMainF
const CONTINUE_GFX = "gfx/menucontinue.lmp";
const LAUNCHER_GFX = "gfx/menulauncher.lmp";
let mMainContinuegfx = false;
let mMainLaunchergfx = false;

// CONTINUE in the letters of id's gfx/mainmenu.lmp, which has no such row:
// source x, y, width and height, then where that goes in the row. There is no
// C, so it is the left of OPTIONS' O with the ends of SINGLE's S and E.
// deno-fmt-ignore
const CONTINUE_LETTERS = new Uint8Array([
  0,  41, 11, 16,  0,   1,
  13, 0,  7,  6,   12,  1,
  98, 10, 6,  5,   12,  12,
  67, 43, 21, 13,  19,  3, // O
  88, 43, 18, 14,  40,  3, // N
  52, 83, 18, 16,  59,  3, // T
  43, 83, 8,  13,  78,  3, // I
  88, 43, 18, 14,  88,  3, // N
  23, 83, 19, 13,  107, 3, // U
  87, 2,  17, 13,  127, 3, // E
]);
const MAINMENU_WIDTH = 240;
const MAINMENU_HEIGHT = 112;

/**
 * mMainLetters of id's gfx/mainmenu.lmp. The rerelease's, Copper's and Arcane
 * Dimensions' have the same letters there.
 */
export const LETTERS_QUAKE = 0x5f3d;
/** mMainLetters of LibreQuake's, whose letters M_CONTINUE_PIC is drawn like. */
export const LETTERS_LIBREQUAKE = 0x8cb7;
// of the content's gfx/mainmenu.lmp (mMenuMainF)
let mMainLettering = -1;

/**
 * Not in C: a CRC of the shapes, whatever their colours, that CONTINUE_LETTERS
 * takes from a gfx/mainmenu.lmp; -1 for one of another size.
 */
export function mMainLetters(lmp: Uint8Array | null): number {
  if (lmp === null || lmp.length < 8 + MAINMENU_WIDTH * MAINMENU_HEIGHT) {
    return -1;
  }
  const view = new DataView(lmp.buffer, lmp.byteOffset, 8);
  if (
    view.getInt32(0, true) !== MAINMENU_WIDTH ||
    view.getInt32(4, true) !== MAINMENU_HEIGHT
  ) {
    return -1;
  }
  let crc = crcInit();
  for (let i = 0; i < CONTINUE_LETTERS.length; i += 6) {
    const x = CONTINUE_LETTERS[i];
    const y = CONTINUE_LETTERS[i + 1];
    for (let row = y; row < y + CONTINUE_LETTERS[i + 3]; row++) {
      const start = 8 + row * MAINMENU_WIDTH + x;
      for (let p = start; p < start + CONTINUE_LETTERS[i + 2]; p++) {
        crc = crcProcessByte(crc, lmp[p] === 255 ? 0 : 1); // 255: transparent
      }
    }
  }
  return crcValue(crc);
}

/** The Continue row's picture under LibreQuake, in Icaro's engine pak */
export const M_CONTINUE_PIC = "icaro/menu/continue.png";
// decoded by the app (mLoadPics); null without the engine pak
let mContinuePic: ClientPic = null;

/** Not in C: sets the picture of the main menu's Continue row. */
export function mSetContinuePic(pic: ClientPic): void {
  mContinuePic = pic;
}

/**
 * Not in C: GameClient.loadPics. Without the Continue picture LibreQuake's main
 * menu draws the row as text.
 */
export async function mLoadPics(
  load: (path: string) => Promise<ClientPic>,
): Promise<void> {
  mSetContinuePic(await load(M_CONTINUE_PIC));
}

let mSingleplayerMapsgfx = false;

/**
 * Ironwail M_CheckCustomGfx, without its hashes of id's pictures: whether
 * path comes from the pak of the picture it extends, or a later one.
 *
 * Deviation: Ironwail hides the Mods or Maps row when it doesn't (ironwail.pak
 * supplies them); here the row stays, as text.
 * @see Ironwail Quake/menu.c M_CheckCustomGfx
 */
function mCheckCustomGfx(path: string, basepath: string) {
  const custom = comFindFile(path);
  if (custom === null) return false;
  const base = comFindFile(basepath);
  return base === null || custom.pathId >= base.pathId;
}

/** @see WinQuake/menu.c M_Menu_Main_f */
export function mMenuMainF(): void {
  mMainOpen();
  mMainModsgfx = mCheckCustomGfx("gfx/menumods.lmp", "gfx/mainmenu.lmp");
  mMainContinuegfx = mCheckCustomGfx(CONTINUE_GFX, "gfx/mainmenu.lmp");
  mMainLaunchergfx = mCheckCustomGfx(LAUNCHER_GFX, "gfx/mainmenu.lmp");
  const main = comFindFile("gfx/mainmenu.lmp");
  mMainLettering = mMainLetters(main !== null ? main.data : null);
}

/**
 * Not in C: the Continue row, with its middle line of text at y. The mod's own
 * picture, or else CONTINUE in the letters of the menu it stands in; text where
 * those aren't known.
 */
function mDrawContinue(y: number) {
  if (mMainContinuegfx) {
    mDrawPicRow(y, qcServices.drawCachePic(CONTINUE_GFX), 0, "CONTINUE");
  } else if (mMainLettering === LETTERS_QUAKE) {
    const p = qcServices.drawCachePic("gfx/mainmenu.lmp");
    for (let i = 0; i < CONTINUE_LETTERS.length; i += 6) {
      mDrawSubPic(
        72 + CONTINUE_LETTERS[i + 4],
        y - 6 + CONTINUE_LETTERS[i + 5],
        p,
        CONTINUE_LETTERS[i + 1],
        CONTINUE_LETTERS[i + 3],
        CONTINUE_LETTERS[i],
        CONTINUE_LETTERS[i + 2],
      );
    }
  } else {
    const librequake = mMainLettering === LETTERS_LIBREQUAKE;
    mDrawPicRow(y, librequake ? mContinuePic : null, 0, "CONTINUE");
  }
}

/** Not in C: the Launcher row, with its middle line of text at y. */
function mDrawLauncher(y: number) {
  const p = mMainLaunchergfx ? qcServices.drawCachePic(LAUNCHER_GFX) : null;
  mDrawPicRow(y, p, 0, "LAUNCHER");
}

// mainmenu.lmp with the Mods row in the middle (Ironwail M_Main_Draw)
function mMainDrawRows(y: number, mainPic: ClientPic) {
  if (mainPic !== null) mDrawSubPic(72, y, mainPic, 0, MAIN_SPLIT);
  if (mMainModsgfx) {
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

/** @see WinQuake/menu.c M_Main_Draw */
function mMainDraw() {
  const inGame = mInGame();

  mDrawTransPic(16, 4, qcServices.drawCachePic("gfx/qplaque.lmp"));
  const p = qcServices.drawCachePic("gfx/ttl_main.lmp");
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  // menu.c M_Main_Draw draws gfx/mainmenu.lmp. The port adds a Continue row
  // above it while in a game (mDrawContinue). The five C rows always come from
  // the game's data, whose fourth row reads HELP, because it opens
  // M_Menu_Help_f. Ironwail's Mods row splits them after the third.
  const mainPic = qcServices.drawCachePic("gfx/mainmenu.lmp");

  if (inGame) {
    mDrawContinue(32 + 6);
    mMainDrawRows(52, mainPic);
  } else {
    mMainDrawRows(32, mainPic);
  }

  if (cmdExists(LAUNCHER_COMMAND)) {
    mDrawLauncher((inGame ? 52 : 32) + MAIN_ITEMS * 20 + 6);
  }

  mDrawDot(38 + mMainCursor * 20);
}

// One of mMainRows, for a finger
function mMainDrawRow(i: number, y: number) {
  const row = mInGame() ? i - 1 : i; // -1: Continue
  if (row === 3) {
    const mods = mMainModsgfx ?
      qcServices.drawCachePic("gfx/menumods.lmp") :
      null;
    mDrawPicRow(y, mods, 0, "MODS");
  } else if (row < 0) {
    mDrawContinue(y);
  } else if (row < MAIN_ITEMS) {
    const p = qcServices.drawCachePic("gfx/mainmenu.lmp");
    mDrawPicRow(y, p, row < 3 ? row : row - 1, MAIN_NAMES[row]);
  } else {
    mDrawLauncher(y);
  }
}

/** @see WinQuake/menu.c M_Main_Key */
function mMainKey(key: number) {
  const inGame = mInGame();
  const itemCount = mMainCount() + (inGame ? 1 : 0);

  switch (key) {
    case K_ESCAPE:
      mMainClose();
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (++mMainCursor >= itemCount) {
        mMainCursor = 0;
      }
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (--mMainCursor < 0) {
        mMainCursor = itemCount - 1;
      }
      break;

    case K_ENTER: {
      menuState.mEntersound = true;

      // Adjust cursor for menu action - if in-game, cursor 0 is Continue
      const actionCursor = inGame ? mMainCursor - 1 : mMainCursor;

      if (inGame && mMainCursor === 0) {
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
          mMenuHelpF();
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

/** @see WinQuake/menu.c m_singleplayer_cursor */
let mSingleplayerCursor = 0;
const SINGLEPLAYER_ITEMS = 4; // Ironwail: the fourth is Maps
const SINGLEPLAYER_NAMES = ["NEW GAME", "LOAD", "SAVE"];

/** @see WinQuake/menu.c M_Menu_SinglePlayer_f */
function mMenuSinglePlayerF() {
  setKeyDest(key_menu);
  menuState.mState = m_singleplayer;
  menuState.mEntersound = true;
  mSingleplayerMapsgfx = mCheckCustomGfx(
    "gfx/sp_maps.lmp",
    "gfx/sp_menu.lmp",
  );
}

/** @see WinQuake/menu.c M_SinglePlayer_Draw */
function mSinglePlayerDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic("gfx/qplaque.lmp"));
  const p = qcServices.drawCachePic("gfx/ttl_sgl.lmp");
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);
  mDrawTransPic(72, 32, qcServices.drawCachePic("gfx/sp_menu.lmp"));
  if (mSingleplayerMapsgfx) {
    mDrawTransPic(72, 92, qcServices.drawCachePic("gfx/sp_maps.lmp"));
  } else {
    mPrint(74, 98, "MAPS");
  }

  mDrawDot(38 + mSingleplayerCursor * 20);
}

// One of the rows, for a finger
function mSinglePlayerDrawRow(i: number, y: number) {
  if (i < 3) {
    const p = qcServices.drawCachePic("gfx/sp_menu.lmp");
    mDrawPicRow(y, p, i, SINGLEPLAYER_NAMES[i]);
    return;
  }
  const maps = mSingleplayerMapsgfx ?
    qcServices.drawCachePic("gfx/sp_maps.lmp") :
    null;
  mDrawPicRow(y, maps, 0, "MAPS");
}

/** @see WinQuake/menu.c M_SinglePlayer_Key */
function mSinglePlayerKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuMainF();
      break;

    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (++mSingleplayerCursor >= SINGLEPLAYER_ITEMS) {
        mSingleplayerCursor = 0;
      }
      break;

    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (--mSingleplayerCursor < 0) {
        mSingleplayerCursor = SINGLEPLAYER_ITEMS - 1;
      }
      break;

    case K_ENTER:
      menuState.mEntersound = true;

      switch (mSingleplayerCursor) {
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

function mMainRows() {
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
/** @see WinQuake/menu.c help_page */
let helpPage = 0;
const NUM_HELP_PAGES = 6;

/** @see WinQuake/menu.c M_Menu_Help_f */
function mMenuHelpF() {
  setKeyDest(key_menu);
  menuState.mState = m_help;
  menuState.mEntersound = true;
  helpPage = 0;
}

// The page showing, as a picture row
function mHelpRows() {
  return [
    mPicRow(
      "help.page",
      "Help page " + (helpPage + 1) + " of " + NUM_HELP_PAGES,
      "gfx/help" + helpPage + ".lmp",
    ),
  ];
}

/** @see WinQuake/menu.c M_Help_Draw */
function mHelpDraw() {
  mDrawPic(0, 0, qcServices.drawCachePic("gfx/help" + helpPage + ".lmp"));
}

/** @see WinQuake/menu.c M_Help_Key */
function mHelpKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuMainF();
      break;

    case K_UPARROW:
    case K_RIGHTARROW:
      menuState.mEntersound = true;
      if (++helpPage >= NUM_HELP_PAGES) {
        helpPage = 0;
      }
      break;

    case K_DOWNARROW:
    case K_LEFTARROW:
      menuState.mEntersound = true;
      if (--helpPage < 0) {
        helpPage = NUM_HELP_PAGES - 1;
      }
      break;
  }
}

// CREDITS MENU

function mOpenCreditsSource() {
  if (typeof window !== "undefined") {
    window.open(ICARO_SOURCE_URL, "_blank");
  }
}

/** @see Ironwail Quake/menu.c M_Menu_Credits_f */
function mMenuCreditsF() {
  setKeyDest(key_menu);
  menuState.mState = m_credits;
  menuState.mEntersound = true;
}

// The credits as drawn: menu y, whether in white, the text
const QUAKE_CREDITS_LINES: readonly (readonly [number, boolean, string])[] = [
  [12, true, "  Quake version 1.09 by id Software\n"],
  [28, true, "Programming        Art \n"],
  [36, false, " John Carmack       Adrian Carmack\n"],
  [44, false, " Michael Abrash     Kevin Cloud\n"],
  [52, false, " John Cash          Paul Steed\n"],
  [60, false, " Dave 'Zoid' Kirsch\n"],
  [76, true, "Design             Biz\n"],
  [84, false, " John Romero        Jay Wilbur\n"],
  [92, false, " Sandy Petersen     Mike Wilson\n"],
  [100, false, " American McGee     Donna Jackson\n"],
  [108, false, " Tim Willits        Todd Hollenshead\n"],
  [124, true, "Support            Id Mom\n"],
  [132, false, " Barrett Alexander  Shawn Green\n"],
  [148, true, "Icaro Engine\n"],
  [156, false, " Based on three-quake by mrdoob\n"],
  [172, true, "Source code\n"],
  [180, false, " " + ICARO_SOURCE_URL.replace("https://", "") + "\n"],
];

function mCreditsDraw() {
  mDrawTextBox(0, 0, 38, 23);
  for (let i = 0; i < QUAKE_CREDITS_LINES.length; i++) {
    const line = QUAKE_CREDITS_LINES[i];
    if (line[1]) mPrintWhite(16, line[0], line[2]);
    else mPrint(16, line[0], line[2]);
  }
}

// Each line a row of text that does nothing; Enter opens the source code
function mCreditsRows() {
  return QUAKE_CREDITS_LINES.map(([y, , text]) =>
    mRow("credits.y" + y, text.replace(/\s+/g, " "))
  );
}

function mCreditsKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuOptionsF(); // reached from the Options menu
      break;
    case K_ENTER:
      mOpenCreditsSource();
      break;
  }
}

function mCreditsTouch(_vx: number, vy: number) {
  if (vy >= 172) {
    mOpenCreditsSource();
    return;
  }

  mCreditsKey(K_ESCAPE);
}

// PUBLIC API

/** @see WinQuake/menu.c M_Init */
export function mInit(): void {
  mMapsSetGame(quakeMapsMenu);
  mInitMenus(quakeMenus);

  // menu.c starts at the first episode. A host that ran mInit before (the
  // tests do) may have left the selection past a mission pack's lists
  if (quakeArgsState.standardQuake === false) mGameOptionsResetLevel();

  cmdAddCommand("togglemenu", mToggleMenuF);
  cmdAddCommand("menu_main", mMenuMainF);
  cmdAddCommand("menu_singleplayer", mMenuSinglePlayerF);
  cmdAddCommand("menu_maps", mMenuMapsCmd);
  cmdAddCommand("menu_mods", mMenuModsF);
  cmdAddCommand("menu_load", mMenuLoadF);
  cmdAddCommand("menu_save", mMenuSaveF);
  cmdAddCommand("menu_multiplayer", mMenuMultiPlayerF);
  // SERVER_OK: content/base/qc/run.qc trigger_invite
  cmdAddCommand("menu_invite", mMenuInviteCommandF, SERVER_OK);
  cmdAddCommand("menu_setup", mMenuSetupF);
  cmdAddCommand("menu_options", mMenuOptionsF);
  cmdAddCommand("menu_keys", mMenuKeysF);
  cmdAddCommand("menu_video", mMenuVideoF);
  cmdAddCommand("help", mMenuHelpF);
  // SERVER_OK: the rerelease's endings (quakec oldone.qc finale_6)
  cmdAddCommand("menu_credits", mMenuCreditsF, SERVER_OK);
  cmdAddCommand("menu_quit", mMenuQuitF);
  cmdAddCommand("menu_lanconfig", mMenuLanConfigF);
  cmdAddCommand("menu_gameoptions", mMenuGameOptionsF);
}

// MENU SCREENS

const menuScreens: Record<MState, MenuScreen> = {
  [m_none]: mScreen(),
  [m_main]: mScreen({
    draw: mMainDraw,
    key: mMainKey,
    big: {
      plaque: true,
      pic: () => "gfx/ttl_main.lmp",
      count: mMainRowCount,
      drawRow: mMainDrawRow,
    },
    rowAt: (vy) => mRowAt(vy, 32, 20, mMainRowCount()),
    hover: (row) => {
      mMainCursor = row;
    },
    click: (row) => {
      mMainCursor = row;
      mMainKey(K_ENTER);
    },
    cursor: () => mMainCursor,
    rows: mMainRows,
  }),
  [m_singleplayer]: mScreen({
    draw: mSinglePlayerDraw,
    key: mSinglePlayerKey,
    big: {
      plaque: true,
      pic: () => "gfx/ttl_sgl.lmp",
      count: () => SINGLEPLAYER_ITEMS,
      drawRow: mSinglePlayerDrawRow,
    },
    rowAt: (vy) => mRowAt(vy, 32, 20, SINGLEPLAYER_ITEMS),
    hover: (row) => {
      mSingleplayerCursor = row;
    },
    click: (row) => {
      mSingleplayerCursor = row;
      mTapConfirm(
        row === 0 ? mNewGameQuestion() : null,
        () => mSinglePlayerKey(K_ENTER),
      );
    },
    cursor: () => mSingleplayerCursor,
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
    draw: mHelpDraw,
    key: mHelpKey,
    // Touch has no arrow keys: a tap on the page turns it
    clickPage: () => mHelpKey(K_RIGHTARROW),
    // Its one row: the page, whose turning the mirror reads
    cursor: () => 0,
    rows: mHelpRows,
  }),
  [m_quit]: quitScreen,
  [m_serialconfig]: mScreen(),
  [m_modemconfig]: mScreen(),
  [m_lanconfig]: lanConfigScreen,
  [m_gameoptions]: gameOptionsScreen,
  [m_invite]: inviteScreen,
  [m_players]: playersScreen,
  [m_joinfailed]: joinFailedScreen,
  [m_skill]: skillScreen,
  [m_search]: mScreen(),
  [m_slist]: slistScreen,
  [m_credits]: mScreen({
    draw: mCreditsDraw,
    key: mCreditsKey,
    clickPage: mCreditsTouch,
    rows: mCreditsRows,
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
const weaponBindnames: readonly MenuBind[] = [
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
];
const laserCannonBind: MenuBind = ["impulse 225", "laser cannon"];
const bindnames = keysBindnames(weaponBindnames);
// Ironwail lists the Laser Cannon for hipnotic and mg3, and Mjolnir for
// hipnotic only (Dawn of the Machine's Mjolnir takes the extra weapon slot)
const hipnoticBindnames = keysBindnames([
  ...weaponBindnames,
  laserCannonBind,
  ["impulse 226", "mjolnir"],
]);
const mg3Bindnames = keysBindnames([...weaponBindnames, laserCannonBind]);

/**
 * The Keys menu's rows for the game directories mounted now
 * @see Ironwail Quake/menu.c M_Keys_Populate
 */
function quakeBindnames(): readonly MenuBind[] {
  if (quakeArgsState.hipnotic === true) return hipnoticBindnames;
  if (quakeArgsState.mg3 === true) return mg3Bindnames;
  return bindnames;
}

/** Quake's menus, for the shared screens. mInit sets it. */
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
  get bindnames() {
    return quakeBindnames();
  },
  rooms: quakeRoomMenu,
};

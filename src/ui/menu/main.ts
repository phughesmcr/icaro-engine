// Origin: WinQuake/menu.c
// What the games' main menus have in common: opening and closing the menu,
// starting a new game, and leaving. The screen itself, with its rows and
// pictures, is the game's.

import { clNextDemo } from "../../client/connection.ts";
import { cls } from "../../client/session.ts";
import { scrModalMessage } from "../screen/modal.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { comFirstMap } from "../../fs/game_settings.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { localServer } from "../../host/local_server.ts";
import { touchExitFullscreen } from "../../platform/ports/input_port.ts";
import { key_game, key_menu } from "../../platform/key_codes.ts";
import { mEndLocalGame, mInGame } from "./dispatch.ts";
import { LAUNCHER_COMMAND, mMenuQuitF, mMenuQuitToLauncherF } from "./quit.ts";
import {
  getKeyDest,
  m_main,
  m_none,
  menuState,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";

/** @see WinQuake/menu.c m_save_demonum */
let mSaveDemonum = 0;

/** mMenuMainF: opens the main menu, and holds the demo loop while it is up. */
export function mMainOpen(): void {
  if (getKeyDest() !== key_menu) {
    mSaveDemonum = cls.demonum;
    cls.demonum = -1;
  }

  setKeyDest(key_menu);
  menuState.mState = m_main;
  menuState.mEntersound = true;
}

/** mMainKey's escape: closes the menu and lets the demo loop go on. */
export function mMainClose(): void {
  setKeyDest(key_game);
  menuState.mState = m_none;
  cls.demonum = mSaveDemonum;
  if (cls.demonum !== -1 && !cls.demoplayback && cls.state !== 2) { // ca_connected
    clNextDemo();
  }
}

/** Not in C: the Continue row, back to the game. */
export function mMainContinue(): void {
  setKeyDest(key_game);
  menuState.mState = m_none;
}

function mStartNewGame() {
  setKeyDest(key_game);
  qcServices.inRequestPointerLock();
  mEndLocalGame();
  cbufAddText("maxplayers 1\n");
  // QuakeSpasm Quake/menu.c M_SinglePlayer_Key and Ironwail: a New Game after
  // a coop or deathmatch game is single-player again
  cbufAddText("deathmatch 0\n");
  cbufAddText("coop 0\n");
  // Deviation: M_SinglePlayer_Key runs "map start"; a game's icaro.json may
  // name another first map
  cbufAddText("map " + comFirstMap() + "\n");
}

/** What a tap on New Game asks (mTapConfirm) where mNewGame itself doesn't */
export function mNewGameQuestion(): string | null {
  return mInGame() && !localServer().active ?
    "Leave this game\nto start a new one?\n" :
    null;
}

/** mSinglePlayerKey's New Game: asks first if a game is running. */
export function mNewGame(): void {
  if (localServer().active) {
    menuState.mModalTime = hostTiming.realtime;
    scrModalMessage(
      "Are you sure you want to\nstart a new game?\n",
      function (yes) {
        if (yes) {
          mStartNewGame();
        }
      },
    );
    return;
  }

  mStartNewGame();
}

/** The Quit row. */
export function mMainQuit(): void {
  // Exit fullscreen when entering quit menu
  touchExitFullscreen();
  mMenuQuitF();
}

/** Not in C: the Launcher row (LAUNCHER_COMMAND). */
export function mMainLauncher(): void {
  // a game in progress is asked about first, as Quit does
  if (mInGame()) {
    mMenuQuitToLauncherF();
  } else {
    cbufAddText(LAUNCHER_COMMAND + "\n");
  }
}

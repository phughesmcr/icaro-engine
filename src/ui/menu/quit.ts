// Origin: WinQuake/menu.c
// the quit prompt

import { cls } from "../../client/session.ts";
import { scrDrawYesNo, scrYesNoHit } from "../screen/modal.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { localServer, localServerDropSpawn } from "../../host/local_server.ts";
import { _vid, mDrawTextBox, mPrint } from "./draw.ts";
import { menuGame } from "./game.ts";
import {
  m_quit,
  type MenuScreen,
  menuState,
  MODAL_TOUCH_DELAY,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";

// Not in C: a Launcher row below Quit, where the app registers menu_launcher
// (apps/web/src/game_data_panel.ts: the browser, not the headless host or a
// dedicated server), so the rows above keep their places
export const LAUNCHER_COMMAND = "menu_launcher";

// QUIT MENU

// Deliberate deviation (web-only input): the quit prompt offers a YES / NO
// choice like scrModalMessage's (see keys.ts keyBeginModal), so a gamepad
// or touch can answer it. It starts on NO.
let mQuitYesSelected = false;
const QUIT_YESNO_X = 160; // centre and top of the choice, in menu space
const QUIT_YESNO_Y = 108; // the text box's last line

// Not in C: the quit box was opened by the Launcher row, and asks about that
let mQuitLauncher = false;

/** @see WinQuake/menu.c M_Menu_Quit_f */
export function mMenuQuitF(): void {
  mQuitLauncher = false;
  setKeyDest(key_menu);
  menuState.mState = m_quit;
  menuState.mEntersound = true;
  mQuitYesSelected = false;
  menuState.mModalTime = hostTiming.realtime;
}

/** Not in C: the quit box, asking about leaving for the launcher. */
export function mMenuQuitToLauncherF(): void {
  mMenuQuitF();
  mQuitLauncher = true;
}

/** @see WinQuake/menu.c M_Quit_Draw */
function mQuitDraw() {
  mDrawTextBox(56, 76, 24, 4);
  if (mQuitLauncher) {
    mPrint(64, 84, "  Leave this game for");
    mPrint(64, 92, "  the launcher? (Y/N)");
  } else {
    mPrint(64, 84, "  Are you sure you want");
    mPrint(64, 92, "  to quit? (Y/N)");
  }
  scrDrawYesNo(
    QUIT_YESNO_X + ((_vid.width - 320) >> 1),
    QUIT_YESNO_Y + ((_vid.height - 200) >> 1),
    mQuitYesSelected,
  );
}

/**
 * C's M_Quit_Key runs Host_Quit_f, which shuts the engine down. A page can't
 * quit, so this is a deliberate deviation: leave the game (disconnect, which
 * also shuts down a local server, or drop one still starting) and go back to
 * the main menu. The title screen's demo loop is not a game, so it keeps
 * playing.
 */
function mQuitYes() {
  if (mQuitLauncher) {
    // the page loads again, which ends the game
    cbufAddText(LAUNCHER_COMMAND + "\n");
    menuGame.mMenuMainF();
    return;
  }
  localServerDropSpawn();
  if (localServer().active || (cls.state === 2 && cls.demoplayback === false)) { // ca_connected
    cbufAddText("disconnect\n");
  }
  menuGame.mMenuMainF();
}

/** @see WinQuake/menu.c M_Quit_Key */
function mQuitKey(key: number) {
  switch (key) {
    case K_ESCAPE:
    case 110: // 'n'
    case 78: // 'N'
      menuGame.mMenuMainF();
      break;

    case 121: // 'y'
    case 89: // 'Y'
      mQuitYes();
      break;

    // the YES / NO choice
    case K_LEFTARROW:
    case K_RIGHTARROW:
    case K_UPARROW:
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mQuitYesSelected = !mQuitYesSelected;
      break;

    case K_ENTER:
      if (mQuitYesSelected) {
        mQuitYes();
      } else {
        menuGame.mMenuMainF();
      }
      break;
  }
}

// The choice under the mouse takes the selection
function mQuitHoverAt(vx: number, vy: number) {
  const choice = scrYesNoHit(vx, vy, QUIT_YESNO_X, QUIT_YESNO_Y);
  if (choice >= 0) mQuitYesSelected = choice === 1;
}

// Quit menu touch: a tap on YES or NO answers. Taps right after the menu
// opens are ignored, so a double tap on "Quit" can't confirm it.
function mQuitTouch(vx: number, vy: number) {
  if (hostTiming.realtime - menuState.mModalTime < MODAL_TOUCH_DELAY) {
    return;
  }

  const choice = scrYesNoHit(vx, vy, QUIT_YESNO_X, QUIT_YESNO_Y);
  if (choice === 1) {
    mQuitKey(121); // 'y'
  } else if (choice === 0) {
    mQuitKey(110); // 'n'
  }
}

export const quitScreen: MenuScreen = mScreen({
  draw: mQuitDraw,
  key: mQuitKey,
  clickPage: mQuitTouch,
  hoverAt: mQuitHoverAt,
  wheel: "off", // don't scroll onto YES
  // no cursor: answered with the y and n keys
  rows: () => [mRow("quit.yes", "y = quit"), mRow("quit.no", "n = stay")],
});

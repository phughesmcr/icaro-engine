// Origin: WinQuake/menu.c
// the quit prompt

import { cls } from "../../../core/client/client.ts";
import { SCR_DrawYesNo, SCR_YesNoHit } from "../../../core/draw/gl_screen.ts";
import { cbufAddText } from "../../../core/console/cmd.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../../platform/ports/input_port.ts";
import { localServer } from "../../../core/host/local_server.ts";
import { _vid, M_DrawTextBox, M_Print } from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import {
  m_quit,
  M_Row,
  M_Screen,
  menu_state,
  type MenuScreen,
  MODAL_TOUCH_DELAY,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

// Not in C: a Launcher row below Quit, where the app registers menu_launcher
// (platform/browser/userdata.ts: the browser and desktop app, not the headless
// host or a dedicated server), so the rows above keep their places
export const LAUNCHER_COMMAND = "menu_launcher";

// QUIT MENU

// Deliberate deviation (web-only input): the quit prompt offers a YES / NO
// choice like SCR_ModalMessage's (see keys.ts keyBeginModal), so a gamepad
// or touch can answer it. It starts on NO.
let m_quit_yes = false;
const QUIT_YESNO_X = 160; // centre and top of the choice, in menu space
const QUIT_YESNO_Y = 108; // the text box's last line

// Not in C: the quit box was opened by the Launcher row, and asks about that
let m_quit_launcher = false;

export function M_Menu_Quit_f(): void {
  m_quit_launcher = false;
  setKeyDest(key_menu);
  menu_state.m_state = m_quit;
  menu_state.m_entersound = true;
  m_quit_yes = false;
  menu_state.m_modal_time = host_timing.realtime;
}

/** Not in C: the quit box, asking about leaving for the launcher. */
export function M_Menu_QuitToLauncher_f(): void {
  M_Menu_Quit_f();
  m_quit_launcher = true;
}

function M_Quit_Draw() {
  M_DrawTextBox(56, 76, 24, 4);
  if (m_quit_launcher) {
    M_Print(64, 84, "  Leave this game for");
    M_Print(64, 92, "  the launcher? (Y/N)");
  } else {
    M_Print(64, 84, "  Are you sure you want");
    M_Print(64, 92, "  to quit? (Y/N)");
  }
  SCR_DrawYesNo(
    QUIT_YESNO_X + ((_vid.width - 320) >> 1),
    QUIT_YESNO_Y + ((_vid.height - 200) >> 1),
    m_quit_yes,
  );
}

/**
 * C's M_Quit_Key runs Host_Quit_f, which shuts the engine down. A page can't
 * quit, so this is a deliberate deviation: leave the game (disconnect, which
 * also shuts down a local server) and go back to the main menu. The title
 * screen's demo loop is not a game, so it keeps playing.
 */
function M_Quit_Yes() {
  if (m_quit_launcher) {
    // the page loads again, which ends the game
    cbufAddText(LAUNCHER_COMMAND + "\n");
    menu_game.M_Menu_Main_f();
    return;
  }
  if (localServer().active || (cls.state === 2 && cls.demoplayback === false)) { // ca_connected
    cbufAddText("disconnect\n");
  }
  menu_game.M_Menu_Main_f();
}

function M_Quit_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
    case 110: // 'n'
    case 78: // 'N'
      menu_game.M_Menu_Main_f();
      break;

    case 121: // 'y'
    case 89: // 'Y'
      M_Quit_Yes();
      break;

    // the YES / NO choice
    case K_LEFTARROW:
    case K_RIGHTARROW:
    case K_UPARROW:
    case K_DOWNARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      m_quit_yes = !m_quit_yes;
      break;

    case K_ENTER:
      if (m_quit_yes) {
        M_Quit_Yes();
      } else {
        menu_game.M_Menu_Main_f();
      }
      break;
  }
}

// The choice under the mouse takes the selection
function M_Quit_HoverAt(vx: number, vy: number) {
  const choice = SCR_YesNoHit(vx, vy, QUIT_YESNO_X, QUIT_YESNO_Y);
  if (choice >= 0) m_quit_yes = choice === 1;
}

// Quit menu touch: a tap on YES or NO answers. Taps right after the menu
// opens are ignored, so a double tap on "Quit" can't confirm it.
function M_Quit_Touch(vx: number, vy: number) {
  if (host_timing.realtime - menu_state.m_modal_time < MODAL_TOUCH_DELAY) {
    return;
  }

  const choice = SCR_YesNoHit(vx, vy, QUIT_YESNO_X, QUIT_YESNO_Y);
  if (choice === 1) {
    M_Quit_Key(121); // 'y'
  } else if (choice === 0) {
    M_Quit_Key(110); // 'n'
  }
}

export const quitScreen: MenuScreen = M_Screen({
  draw: M_Quit_Draw,
  key: M_Quit_Key,
  clickPage: M_Quit_Touch,
  hoverAt: M_Quit_HoverAt,
  wheel: "off", // don't scroll onto YES
  // no cursor: answered with the y and n keys
  rows: () => [M_Row("quit.yes", "y = quit"), M_Row("quit.no", "n = stay")],
});

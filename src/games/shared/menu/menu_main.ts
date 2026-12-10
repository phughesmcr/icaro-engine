// Origin: WinQuake/menu.c
// What the games' main menus have in common: opening and closing the menu,
// starting a new game, and leaving. The screen itself, with its rows and
// pictures, is the game's.

import { CL_NextDemo } from "../../../core/client/cl_main.ts";
import { cls } from "../../../core/client/client.ts";
import { SCR_ModalMessage } from "../../../core/draw/gl_screen.ts";
import { Cbuf_AddText } from "../../../core/console/cmd.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import { key_game, key_menu } from "../../../core/keys/keys.ts";
import { localServer } from "../../../core/host/local_server.ts";
import { Touch_ExitFullscreen } from "../../../platform/ports/input_port.ts";
import { M_InGame } from "./menu_dispatch.ts";
import {
  LAUNCHER_COMMAND,
  M_Menu_Quit_f,
  M_Menu_QuitToLauncher_f,
} from "./menu_quit.ts";
import {
  getKeyDest,
  m_main,
  m_none,
  menu_state,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

let m_save_demonum = 0;

/** M_Menu_Main_f: opens the main menu, and holds the demo loop while it is up. */
export function M_Main_Open(): void {
  if (getKeyDest() !== key_menu) {
    m_save_demonum = cls.demonum;
    cls.demonum = -1;
  }

  setKeyDest(key_menu);
  menu_state.m_state = m_main;
  menu_state.m_entersound = true;
}

/** M_Main_Key's escape: closes the menu and lets the demo loop go on. */
export function M_Main_Close(): void {
  setKeyDest(key_game);
  menu_state.m_state = m_none;
  cls.demonum = m_save_demonum;
  if (cls.demonum !== -1 && !cls.demoplayback && cls.state !== 2) { // ca_connected
    CL_NextDemo();
  }
}

/** Not in C: the Continue row, back to the game. */
export function M_Main_Continue(): void {
  setKeyDest(key_game);
  menu_state.m_state = m_none;
}

function M_StartNewGame() {
  setKeyDest(key_game);
  qc_services.IN_RequestPointerLock();
  if (localServer().active) {
    Cbuf_AddText("disconnect\n");
  }
  Cbuf_AddText("maxplayers 1\n");
  Cbuf_AddText("map start\n");
}

/** M_SinglePlayer_Key's New Game: asks first if a game is running. */
export function M_NewGame(): void {
  if (localServer().active) {
    menu_state.m_modal_time = host_timing.realtime;
    SCR_ModalMessage(
      "Are you sure you want to\nstart a new game?\n",
      function (yes) {
        if (yes) {
          M_StartNewGame();
        }
      },
    );
    return;
  }

  M_StartNewGame();
}

/** The Quit row. */
export function M_Main_Quit(): void {
  // Exit fullscreen when entering quit menu
  Touch_ExitFullscreen();
  M_Menu_Quit_f();
}

/** Not in C: the Launcher row (LAUNCHER_COMMAND). */
export function M_Main_Launcher(): void {
  // a game in progress is asked about first, as Quit does
  if (M_InGame()) {
    M_Menu_QuitToLauncher_f();
  } else {
    Cbuf_AddText(LAUNCHER_COMMAND + "\n");
  }
}

// Origin: WinQuake/menu.c
// the Multiplayer menu: join a room, start one, or set up the player

import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../../platform/ports/input_port.ts";
import {
  M_DrawPic,
  M_DrawTransPic,
  M_PrintWhite,
  M_RowAt,
} from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import { M_Menu_GameOptions_f } from "./menu_gameoptions.ts";
import { M_Menu_LanConfig_f } from "./menu_join.ts";
import { M_Menu_Setup_f } from "./menu_setup.ts";
import {
  m_multiplayer,
  M_Row,
  M_Screen,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

// MULTIPLAYER MENU

let m_multiplayer_cursor = 0;
const MULTIPLAYER_ITEMS = 3;

export function M_Menu_MultiPlayer_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_multiplayer;
  menu_state.m_entersound = true;
  menu_state.m_return_reason = "";
}

function M_MultiPlayer_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  const p = qc_services.Draw_CachePic(menu_game.pics.multiplayer);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);
  M_DrawTransPic(
    72,
    32,
    qc_services.Draw_CachePic(menu_game.pics.multiplayer_rows),
  );

  const f = Math.floor(host_timing.host_time * 10) % 6;
  M_DrawTransPic(
    54,
    32 + m_multiplayer_cursor * 20,
    qc_services.Draw_CachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );

  // Error message from connection attempt
  if (menu_state.m_return_reason.length !== 0) {
    M_PrintWhite(72, 97, menu_state.m_return_reason);
  }
}

function M_MultiPlayer_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      menu_game.M_Menu_Main_f();
      break;
    case K_DOWNARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      if (++m_multiplayer_cursor >= MULTIPLAYER_ITEMS) {
        m_multiplayer_cursor = 0;
      }
      break;
    case K_UPARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      if (--m_multiplayer_cursor < 0) {
        m_multiplayer_cursor = MULTIPLAYER_ITEMS - 1;
      }
      break;
    case K_ENTER:
      menu_state.m_entersound = true;
      switch (m_multiplayer_cursor) {
        case 0:
          // Join Game -> LAN Config (room list)
          M_Menu_LanConfig_f();
          break;
        case 1:
          // New Game -> Game Options
          M_Menu_GameOptions_f();
          break;
        case 2:
          M_Menu_Setup_f();
          break;
      }

      break;
  }
}

export const multiplayerScreen: MenuScreen = M_Screen({
  draw: M_MultiPlayer_Draw,
  key: M_MultiPlayer_Key,
  rowAt: (vy, slack) => M_RowAt(vy, 32, 20, MULTIPLAYER_ITEMS, slack),
  hover: (row) => {
    m_multiplayer_cursor = row;
  },
  click: (row) => {
    m_multiplayer_cursor = row;
    M_MultiPlayer_Key(K_ENTER);
  },
  cursor: () => m_multiplayer_cursor,
  rows: () => [
    M_Row("multiplayer.join", "Join a Game"),
    M_Row("multiplayer.new_game", "New Game"),
    M_Row("multiplayer.setup", "Setup"),
  ],
});

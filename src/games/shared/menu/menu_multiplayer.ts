// Origin: WinQuake/menu.c
// the Multiplayer menu: join a room, start one, or set up the player

import { hostTiming } from "../../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../../platform/ports/input_port.ts";
import { mDrawPic, mDrawTransPic, mPrintWhite, mRowAt } from "./menu_draw.ts";
import { menuGame } from "./menu_game.ts";
import { mMenuGameOptionsF } from "./menu_gameoptions.ts";
import { mMenuLanConfigF } from "./menu_join.ts";
import { mMenuSetupF } from "./menu_setup.ts";
import {
  m_multiplayer,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../qc_services.ts";

// MULTIPLAYER MENU

/** @see WinQuake/menu.c m_multiplayer_cursor */
let mMultiplayerCursor = 0;
const MULTIPLAYER_ITEMS = 3;

/** @see WinQuake/menu.c M_Menu_MultiPlayer_f */
export function mMenuMultiPlayerF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_multiplayer;
  menuState.mEntersound = true;
  menuState.mReturnReason = "";
}

/** @see WinQuake/menu.c M_MultiPlayer_Draw */
function mMultiPlayerDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const p = qcServices.drawCachePic(menuGame.pics.multiplayer);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);
  mDrawTransPic(
    72,
    32,
    qcServices.drawCachePic(menuGame.pics.multiplayerRows),
  );

  const f = Math.floor(hostTiming.hostTime * 10) % 6;
  mDrawTransPic(
    54,
    32 + mMultiplayerCursor * 20,
    qcServices.drawCachePic("gfx/menudot" + (f + 1) + ".lmp"),
  );

  // Error message from connection attempt
  if (menuState.mReturnReason.length !== 0) {
    mPrintWhite(72, 97, menuState.mReturnReason);
  }
}

/** @see WinQuake/menu.c M_MultiPlayer_Key */
function mMultiPlayerKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuMainF();
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (++mMultiplayerCursor >= MULTIPLAYER_ITEMS) {
        mMultiplayerCursor = 0;
      }
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (--mMultiplayerCursor < 0) {
        mMultiplayerCursor = MULTIPLAYER_ITEMS - 1;
      }
      break;
    case K_ENTER:
      menuState.mEntersound = true;
      switch (mMultiplayerCursor) {
        case 0:
          // Join Game -> LAN Config (room list)
          mMenuLanConfigF();
          break;
        case 1:
          // New Game -> Game Options
          mMenuGameOptionsF();
          break;
        case 2:
          mMenuSetupF();
          break;
      }

      break;
  }
}

export const multiplayerScreen: MenuScreen = mScreen({
  draw: mMultiPlayerDraw,
  key: mMultiPlayerKey,
  rowAt: (vy, slack) => mRowAt(vy, 32, 20, MULTIPLAYER_ITEMS, slack),
  hover: (row) => {
    mMultiplayerCursor = row;
  },
  click: (row) => {
    mMultiplayerCursor = row;
    mMultiPlayerKey(K_ENTER);
  },
  cursor: () => mMultiplayerCursor,
  rows: () => [
    mRow("multiplayer.join", "Join a Game"),
    mRow("multiplayer.new_game", "New Game"),
    mRow("multiplayer.setup", "Setup"),
  ],
});

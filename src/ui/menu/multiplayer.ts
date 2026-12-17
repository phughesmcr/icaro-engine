// Origin: WinQuake/menu.c
// the Multiplayer menu: join a room, start one, or set up the player

import { hostTiming } from "../../sim/frame_clock.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { mInGame } from "./dispatch.ts";
import {
  mDrawPic,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import { menuGame } from "./game.ts";
import { mMenuGameOptionsF } from "./gameoptions.ts";
import { mInviteCode, mMenuInviteF } from "./invite.ts";
import { mMenuLanConfigF } from "./join.ts";
import { mMenuPlayersF, mPlayersHost } from "./players.ts";
import { mMenuSetupF } from "./setup.ts";
import {
  m_multiplayer,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";

// MULTIPLAYER MENU

/** @see WinQuake/menu.c m_multiplayer_cursor */
let mMultiplayerCursor = 0;
// Web addition: a fourth row, Invite friends, while the page is in a room, and
// a fifth, Remove a player, while this page hosts it
let mInRoom = false;

function mMultiplayerItems() {
  if (mInRoom === false || mInGame() === false) return 3;
  return mPlayersHost() ? 5 : 4;
}

/** @see WinQuake/menu.c M_Menu_MultiPlayer_f */
export function mMenuMultiPlayerF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_multiplayer;
  menuState.mEntersound = true;
  menuState.mReturnReason = "";
  mInRoom = mInviteCode() !== null;
  if (mMultiplayerCursor >= mMultiplayerItems()) mMultiplayerCursor = 0;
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

  // text, as the rows' picture has no such rows
  const items = mMultiplayerItems();
  if (items > 3) mPrint(74, 98, "Invite friends");
  if (items > 4) mPrint(74, 118, "Remove a player");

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
      if (++mMultiplayerCursor >= mMultiplayerItems()) {
        mMultiplayerCursor = 0;
      }
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      if (--mMultiplayerCursor < 0) {
        mMultiplayerCursor = mMultiplayerItems() - 1;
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
        case 3:
          mMenuInviteF(mMenuMultiPlayerF);
          break;
        case 4:
          mMenuPlayersF(mMenuMultiPlayerF);
          break;
      }

      break;
  }
}

export const multiplayerScreen: MenuScreen = mScreen({
  draw: mMultiPlayerDraw,
  key: mMultiPlayerKey,
  rowAt: (vy, slack) => mRowAt(vy, 32, 20, mMultiplayerItems(), slack),
  hover: (row) => {
    mMultiplayerCursor = row;
  },
  click: (row) => {
    mMultiplayerCursor = row;
    mMultiPlayerKey(K_ENTER);
  },
  cursor: () => mMultiplayerCursor,
  rows: () =>
    [
      mRow("multiplayer.join", "Join a Game"),
      mRow("multiplayer.new_game", "New Game"),
      mRow("multiplayer.setup", "Setup"),
      mRow("multiplayer.invite", "Invite friends"),
      mRow("multiplayer.players", "Remove a player"),
    ].slice(0, mMultiplayerItems()),
});

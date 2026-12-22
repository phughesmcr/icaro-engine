// Origin: WinQuake/menu.c
// the Multiplayer menu: join a room, start one, or set up the player

import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { mInGame } from "./dispatch.ts";
import {
  mDrawDot,
  mDrawPic,
  mDrawPicRow,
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
import { pageHasRooms } from "../../platform/page_settings.ts";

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
  // F5 and menu_multiplayer too, where the main menu has no row for it
  if (pageHasRooms() === false) return;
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

  mDrawDot(38 + mMultiplayerCursor * 20);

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

const rowNames = [
  "Join a Game",
  "New Game",
  "Setup",
  "Invite friends",
  "Remove a player",
];

function mMultiPlayerDrawRow(i: number, y: number) {
  const pic = qcServices.drawCachePic(menuGame.pics.multiplayerRows);
  if (i < 3) mDrawPicRow(y, pic, i, rowNames[i]);
  else mPrint(74, y, rowNames[i]);
}

export const multiplayerScreen: MenuScreen = mScreen({
  big: {
    plaque: true,
    pic: () => menuGame.pics.multiplayer,
    count: mMultiplayerItems,
    drawRow: mMultiPlayerDrawRow,
    footerHeight: 10,
    drawFooter: (y) => mPrintWhite(56, y, menuState.mReturnReason),
  },
  draw: mMultiPlayerDraw,
  key: mMultiPlayerKey,
  rowAt: (vy) => mRowAt(vy, 32, 20, mMultiplayerItems()),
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
      mRow("multiplayer.join", rowNames[0]),
      mRow("multiplayer.new_game", rowNames[1]),
      mRow("multiplayer.setup", rowNames[2]),
      mRow("multiplayer.invite", rowNames[3]),
      mRow("multiplayer.players", rowNames[4]),
    ].slice(0, mMultiplayerItems()),
});

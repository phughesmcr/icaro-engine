// Origin: WinQuake/menu.c
// the player Setup menu: name and colours

import { cl_name } from "../../client/connection.ts";
import { cl_bottomcolor, cl_topcolor } from "../../client/player_colors.ts";
import { colorCvarValue } from "../../console/player_args.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import {
  mBuildTranslationTable,
  mDrawCharacter,
  mDrawCursor,
  mDrawPic,
  mDrawTextBox,
  mDrawTransPic,
  mDrawTransPicTranslate,
  mFill,
  mPrint,
  mTableRowAt,
} from "./draw.ts";
import { menuGame } from "./game.ts";
import {
  m_setup,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  mTextRow,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { touchShowKeyboard } from "../../platform/ports/input_port.ts";

// SETUP MENU

/** @see WinQuake/menu.c setup_cursor */
let setupCursor = 3;
/** @see WinQuake/menu.c setup_cursor_table */
const setupCursorTable = [40, 64, 88, 124];
/** @see WinQuake/menu.c setup_myname */
let setupMyname = "player";
/** @see WinQuake/menu.c setup_oldtop */
let setupOldtop = 0;
/** @see WinQuake/menu.c setup_oldbottom */
let setupOldbottom = 0;
/** @see WinQuake/menu.c setup_top */
let setupTop = 0;
/** @see WinQuake/menu.c setup_bottom */
let setupBottom = 0;
// Deliberate deviation (MENU-4): C's setup menu has a Hostname row first
// (NUM_SETUP_CMDS 5, menu.c M_Setup_Draw). A room's host is a player's
// browser (rooms.ts), but not through this row: Start Game's room request
// sends cl_name as the host name, and the hostname cvar never leaves this
// browser. So the row is left out, and the
// cursor table, Accept and the mouse hit-test use 4 rows.
const NUM_SETUP_CMDS = 4;
const SETUP_LABELS = [
  "Your name",
  "Shirt color",
  "Pants color",
  "Accept Changes",
];

/** @see WinQuake/menu.c M_Menu_Setup_f */
export function mMenuSetupF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_setup;
  menuState.mEntersound = true;

  // Initialize from current values
  setupMyname = cl_name.string;
  // Quakespasm-Spiked menu.c M_Menu_Setup_f
  setupTop = setupOldtop = colorCvarValue(cl_topcolor.string);
  setupBottom = setupOldbottom = colorCvarValue(cl_bottomcolor.string);
}

/** @see WinQuake/menu.c M_Setup_Draw */
function mSetupDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const p = qcServices.drawCachePic(menuGame.pics.multiplayer);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  mPrint(64, 40, "Your name");
  mDrawTextBox(160, 32, 16, 1);
  mPrint(168, 40, setupMyname);

  mPrint(64, 64, "Shirt color");
  mPrint(64, 88, "Pants color");

  mDrawTextBox(64, 116, 14, 1);
  mPrint(72, 124, "Accept Changes");

  mSetupDrawPlayer(160, 48);
  mDrawCursor(56, setupCursorTable[setupCursor]);
  mSetupDrawCaret(setupCursorTable[0]);
}

// The player color preview (bigbox + menuplyr with color translation)
function mSetupDrawPlayer(x: number, y: number) {
  const bigbox = qcServices.drawCachePic("gfx/bigbox.lmp");
  mDrawTransPic(x, y, bigbox);
  const menuplyr = qcServices.drawCachePic(menuGame.pics.player);
  mBuildTranslationTable(setupTop * 16, setupBottom * 16);
  mDrawTransPicTranslate(x + 12, y + 8, menuplyr);
}

// The blinking cursor on the name
function mSetupDrawCaret(y: number) {
  if (setupCursor !== 0) return;
  mDrawCharacter(
    168 + 8 * setupMyname.length,
    y,
    10 + ((Math.floor(hostTiming.realtime * 4)) & 1),
  );
}

// For a finger: the colors are swatches, and the player goes under the rows
function mSetupDrawRow(i: number, y: number) {
  mPrint(64, y, SETUP_LABELS[i]);
  if (i === 0) {
    mPrint(168, y, setupMyname);
    mSetupDrawCaret(y);
  } else if (i < 3) {
    const color = i === 1 ? setupTop : setupBottom;
    mFill(168, y - 4, 48, 16, color * 16 + 8);
  }
}

/** @see WinQuake/menu.c M_Setup_Key */
function mSetupKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuMultiPlayerF();
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      setupCursor--;
      if (setupCursor < 0) {
        setupCursor = NUM_SETUP_CMDS - 1;
      }
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      setupCursor++;
      if (setupCursor >= NUM_SETUP_CMDS) {
        setupCursor = 0;
      }
      break;
    case K_LEFTARROW:
      if (setupCursor < 1) {
        return;
      }
      qcServices.sLocalSound("misc/menu3.wav");
      if (setupCursor === 1) {
        setupTop = setupTop - 1;
      }
      if (setupCursor === 2) {
        setupBottom = setupBottom - 1;
      }
      break;
    case K_RIGHTARROW:
      if (setupCursor < 1) {
        return;
      }
      qcServices.sLocalSound("misc/menu3.wav");
      if (setupCursor === 1) {
        setupTop = setupTop + 1;
      }
      if (setupCursor === 2) {
        setupBottom = setupBottom + 1;
      }
      break;
    case K_ENTER:
      if (setupCursor === 0) {
        return;
      }

      if (setupCursor === 1 || setupCursor === 2) {
        // ENTER on color items acts as RIGHT arrow (goto forward in C)
        qcServices.sLocalSound("misc/menu3.wav");
        if (setupCursor === 1) {
          setupTop = setupTop + 1;
        }
        if (setupCursor === 2) {
          setupBottom = setupBottom + 1;
        }
        break;
      }

      // setupCursor == 3 (Accept). As in C, send name only when it
      // changed (menu.c M_Setup_Key).
      if (cl_name.string !== setupMyname) {
        cbufAddText('name "' + setupMyname + '"\n');
      }
      if (setupTop !== setupOldtop || setupBottom !== setupOldbottom) {
        cbufAddText("color " + setupTop + " " + setupBottom + "\n");
      }
      menuState.mEntersound = true;
      menuGame.mMenuMultiPlayerF();

      break;

    case K_BACKSPACE:
      if (setupCursor === 0) {
        if (setupMyname.length > 0) {
          setupMyname = setupMyname.substring(0, setupMyname.length - 1);
        }
      }

      break;

    default:
      // Character input for text fields
      if (key < 32 || key > 127) {
        break;
      }

      if (setupCursor === 0) {
        if (setupMyname.length < 15) {
          setupMyname = setupMyname + String.fromCharCode(key);
        }
      }

      break;
  }

  if (setupTop > 13) {
    setupTop = 0;
  }
  if (setupTop < 0) {
    setupTop = 13;
  }
  if (setupBottom > 13) {
    setupBottom = 0;
  }
  if (setupBottom < 0) {
    setupBottom = 13;
  }
}

export const setupScreen: MenuScreen = mScreen({
  draw: mSetupDraw,
  key: mSetupKey,
  big: {
    plaque: true,
    pic: () => menuGame.pics.multiplayer,
    count: () => NUM_SETUP_CMDS,
    drawRow: mSetupDrawRow,
    cursorX: 56,
    footerHeight: 72,
    drawFooter: (y) => mSetupDrawPlayer(146, y),
  },
  rowAt: (vy) => mTableRowAt(vy, setupCursorTable, NUM_SETUP_CMDS),
  hover: (row) => {
    setupCursor = row;
  },
  // The name row takes the cursor, and by touch opens the on-screen keyboard
  click: (row) => {
    setupCursor = row;
    if (row === 0) touchShowKeyboard();
    mSetupKey(K_ENTER);
  },
  cursor: () => setupCursor,
  rows: () => [
    // The name takes typing while the cursor is on it (mSetupKey)
    mTextRow(
      "setup.name",
      "Your name",
      setupMyname,
      setupCursor === 0 ? setupMyname.length : null,
    ),
    mRow("setup.shirt", "Shirt color", "choice", String(setupTop)),
    mRow("setup.pants", "Pants color", "choice", String(setupBottom)),
    mRow("setup.accept", "Accept Changes"),
  ],
});

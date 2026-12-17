// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c
// the Load and Save menus

import { cl } from "../../client/session.ts";
import { scrBeginLoadingPlaque } from "../screen/screen.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { SAVEGAME_COMMENT_LENGTH } from "../../sim/limits.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { localServer } from "../../host/local_server.ts";
import { storageGetSetting } from "../../platform/ports/storage_port.ts";
import { mDrawCursor, mDrawPic, mPrint, mRowAt } from "./draw.ts";
import { menuGame } from "./game.ts";
import {
  m_load,
  m_none,
  m_save,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import {
  SAVE_STORAGE_PREFIX,
  SAVEGAME_VERSION_KEX,
} from "../../platform/save_names.ts";
import { mTapConfirm } from "./big_rows.ts";
import { mInGame } from "./dispatch.ts";

// LOAD/SAVE MENU

/** @see WinQuake/menu.c load_cursor */
let loadCursor = 0;
const MAX_SAVEGAMES = 20; // QuakeSpasm and Ironwail menu.c (id: 12)

/** @see WinQuake/menu.c m_filenames */
const mFilenames: string[] = [];
const loadable: boolean[] = [];
for (let i = 0; i < MAX_SAVEGAMES; i++) {
  mFilenames[i] = "--- UNUSED SLOT ---";
  loadable[i] = false;
}

/** @see WinQuake/menu.c M_ScanSaves */
function mScanSaves() {
  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    mFilenames[i] = "--- UNUSED SLOT ---";
    loadable[i] = false;
  }

  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    const saveData = storageGetSetting(SAVE_STORAGE_PREFIX + "s" + i);
    if (saveData === null) continue;

    const lines = saveData.split("\n", 3);
    if (lines.length < 2) continue;

    // Deliberate deviation from Ironwail's M_ScanSaves, which reads a
    // rerelease save's game directory as its comment: Icaro imports those
    // saves into the slots, so it shows the comment on the line after
    const kex = parseInt(lines[0]) === SAVEGAME_VERSION_KEX;
    if (kex && lines.length < 3) continue;
    const comment = lines[kex ? 2 : 1].trim();
    mFilenames[i] = comment.substring(0, SAVEGAME_COMMENT_LENGTH).replace(
      /_/g,
      " ",
    );
    loadable[i] = true;
  }
}

/** @see WinQuake/menu.c M_Menu_Load_f */
export function mMenuLoadF(): void {
  menuState.mEntersound = true;
  menuState.mState = m_load;
  setKeyDest(key_menu);
  mScanSaves();
}

/** @see WinQuake/menu.c M_Menu_Save_f */
export function mMenuSaveF(): void {
  if (!localServer().active) {
    return;
  }
  if (cl.intermission !== 0) {
    return;
  }
  if (localServer().maxClients !== 1) {
    return;
  }

  menuState.mEntersound = true;
  menuState.mState = m_save;
  setKeyDest(key_menu);
  mScanSaves();
}

function mDrawSlot(i: number, y: number) {
  mPrint(16, y, mFilenames[i]);
}

function mDrawSlots() {
  for (let i = 0; i < MAX_SAVEGAMES; i++) mDrawSlot(i, 32 + 8 * i);
  mDrawCursor(8, 32 + loadCursor * 8);
}

/** @see WinQuake/menu.c M_Load_Draw */
function mLoadDraw() {
  const p = qcServices.drawCachePic(menuGame.pics.load);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  mDrawSlots();
}

/** @see WinQuake/menu.c M_Save_Draw */
function mSaveDraw() {
  const p = qcServices.drawCachePic(menuGame.pics.save);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  mDrawSlots();
}

/** @see WinQuake/menu.c M_Load_Key */
function mLoadKey(k: number) {
  switch (k) {
    case K_ESCAPE:
      menuGame.mMenuSinglePlayerF();
      break;
    case K_ENTER:
      qcServices.sLocalSound("misc/menu2.wav");
      if (!loadable[loadCursor]) {
        return;
      }
      menuState.mState = m_none;
      setKeyDest(key_game);
      qcServices.inRequestPointerLock();
      scrBeginLoadingPlaque();
      cbufAddText("load s" + loadCursor + "\n");
      return;
    case K_UPARROW:
    case K_LEFTARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      loadCursor--;
      if (loadCursor < 0) {
        loadCursor = MAX_SAVEGAMES - 1;
      }
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      loadCursor++;
      if (loadCursor >= MAX_SAVEGAMES) {
        loadCursor = 0;
      }
      break;
  }
}

/** @see WinQuake/menu.c M_Save_Key */
function mSaveKey(k: number) {
  switch (k) {
    case K_ESCAPE:
      menuGame.mMenuSinglePlayerF();
      break;
    case K_ENTER:
      menuState.mState = m_none;
      setKeyDest(key_game);
      cbufAddText("save s" + loadCursor + "\n");
      return;
    case K_UPARROW:
    case K_LEFTARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      loadCursor--;
      if (loadCursor < 0) {
        loadCursor = MAX_SAVEGAMES - 1;
      }
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      loadCursor++;
      if (loadCursor >= MAX_SAVEGAMES) {
        loadCursor = 0;
      }
      break;
  }
}

// The slots as rows: "Slot 1" and its comment (or the unused-slot line)
function mSaveRows(prefix: string) {
  const rows = [];
  for (let i = 0; i < MAX_SAVEGAMES; i++) {
    rows.push(
      mRow(prefix + ".s" + i, "Slot " + (i + 1), "button", mFilenames[i]),
    );
  }
  return rows;
}

const slotRows = {
  count: () => MAX_SAVEGAMES,
  drawRow: mDrawSlot,
  cursorX: 8,
};

// Load and Save share a cursor and a layout
const savegameMembers: Partial<MenuScreen> = {
  rowAt: (vy) => mRowAt(vy, 32, 8, MAX_SAVEGAMES),
  hover: (row) => {
    loadCursor = row;
  },
  cursor: () => loadCursor,
};

export const loadScreen: MenuScreen = mScreen({
  ...savegameMembers,
  big: { pic: () => menuGame.pics.load, ...slotRows },
  draw: mLoadDraw,
  key: mLoadKey,
  click: (row) => {
    loadCursor = row;
    mTapConfirm(
      loadable[row] && mInGame() ?
        "Leave this game and\nload the saved one?\n" :
        null,
      () => mLoadKey(K_ENTER),
    );
  },
  rows: () => mSaveRows("load"),
});

export const saveScreen: MenuScreen = mScreen({
  ...savegameMembers,
  big: { pic: () => menuGame.pics.save, ...slotRows },
  draw: mSaveDraw,
  key: mSaveKey,
  click: (row) => {
    loadCursor = row;
    mTapConfirm(
      loadable[row] ? "Save over this game?\n" + mFilenames[row] + "\n" : null,
      () => mSaveKey(K_ENTER),
    );
  },
  rows: () => mSaveRows("save"),
});

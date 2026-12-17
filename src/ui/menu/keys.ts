// Origin: WinQuake/menu.c; Ironwail Quake/menu.c
// the Customize controls menu

import { cbufAddText } from "../../console/cmd.ts";
import { keyIsDown, keySetBinding } from "../../console/keys/keys.ts";
import { keybindings, keyKeynumToString } from "../../console/keys/tables.ts";
import {
  gamepadAltKey,
  K_BACKSPACE,
  K_DEL,
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { mUpdateHover } from "./dispatch.ts";
import {
  mDrawCharacter,
  mDrawCursor,
  mDrawEllipsisBar,
  mDrawPic,
  mPrint,
  mRowAt,
} from "./draw.ts";
import { type MenuBind, menuGame } from "./game.ts";
import {
  m_keys,
  type MenuScreen,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";

// KEYS MENU (key binding)

let mKeysCursor = 0;
let mKeysScrollTop = 0; // first row shown
let mGrabUnbinds = false; // the key being waited for replaces the bound ones

/** The rows of bindnames that any game with Quake's controls has */
export const moveBindnames: readonly MenuBind[] = [
  ["+jump", "jump / swim up"],
  ["+forward", "walk forward"],
  ["+back", "backpedal"],
  ["+left", "turn left"],
  ["+right", "turn right"],
  ["+speed", "run"],
  ["+moveleft", "step left"],
  ["+moveright", "step right"],
  ["+strafe", "sidestep"],
  ["+lookup", "look up"],
  ["+lookdown", "look down"],
  ["centerview", "center view"],
  // Ironwail's zoom rows. Deviation: its "toggle zoom" row binds zoom_in, an
  // alias only its embedded default.cfg defines (to togglezoom); LibreQuake's
  // default.cfg has none and id's makes it an F11-only fov script, so the row
  // binds the command itself.
  ["togglezoom", "toggle zoom"],
  ["+zoom", "quick zoom"],
  ["+altmodifier", "alt modifier"], // pad buttons only, see mKeysGrab
  ["+mlook", "mouse look"],
  ["+klook", "keyboard look"],
  ["+moveup", "swim up"],
  ["+movedown", "swim down"],
];

// Rows from y 48 to 192 fit the 320x200 menu, with room for the "more"
// rows above (y 40) and below (y 192) the list. Ironwail sizes its list to
// the screen; the port keeps the menu inside 320x200 like the other menus.
const KEYS_TOP = 48;
const KEYS_VIEWSIZE = 18;

/**
 * Finds up to two keys bound to a command. id compares the first strlen
 * (command) characters, so "impulse 1" would also find "impulse 10" and
 * "impulse 12"; Ironwail (Key_GetKeysForCommand) compares the whole binding.
 * @see WinQuake/menu.c M_FindKeysForCommand
 */
function mFindKeysForCommand(command: string) {
  const twokeys = [-1, -1];
  let count = 0;

  for (let j = 0; j < 256; j++) {
    const b = keybindings[j];
    if (b == null) {
      continue;
    }
    if (b === command) {
      twokeys[count] = j;
      count++;
      if (count === 2) {
        break;
      }
    }
  }

  return twokeys;
}

/**
 * Unbinds all keys for a command (whole-binding match, as in Ironwail)
 * @see WinQuake/menu.c M_UnbindCommand
 */
function mUnbindCommand(command: string) {
  for (let j = 0; j < 256; j++) {
    const b = keybindings[j];
    if (b == null) {
      continue;
    }
    if (b === command) {
      keySetBinding(j, "");
    }
  }
}

/** @see WinQuake/menu.c M_Menu_Keys_f */
export function mMenuKeysF(): void {
  // a game's rows can change with its game directories, as Ironwail's
  // M_Keys_Populate refills them on entry: keep the cursor on one
  if (mKeysCursor >= menuGame.bindnames.length) {
    mKeysCursor = menuGame.bindnames.length - 1;
    mKeysAutoScroll();
  }
  setKeyDest(key_menu);
  menuState.mState = m_keys;
  menuState.mEntersound = true;
}

// Ironwail M_List_AutoScroll: keep the cursor row on screen
function mKeysAutoScroll() {
  if (mKeysCursor < mKeysScrollTop) {
    mKeysScrollTop = mKeysCursor;
  } else if (mKeysCursor >= mKeysScrollTop + KEYS_VIEWSIZE) {
    mKeysScrollTop = mKeysCursor - KEYS_VIEWSIZE + 1;
  }
}

// Ironwail M_List_Key wheel scrolling (3 rows) and M_List_UpdateMouseSelection:
// the row under the mouse takes the cursor, else the cursor stays on screen
function mKeysScroll(rows: number) {
  mKeysScrollTop = Math.min(
    Math.max(mKeysScrollTop + rows, 0),
    Math.max(menuGame.bindnames.length - KEYS_VIEWSIZE, 0),
  );
  mUpdateHover();
  if (mKeysCursor < mKeysScrollTop) {
    mKeysCursor = mKeysScrollTop;
  } else if (mKeysCursor >= mKeysScrollTop + KEYS_VIEWSIZE) {
    mKeysCursor = mKeysScrollTop + KEYS_VIEWSIZE - 1;
  }
}

// The "more" rows above and below the list scroll it a page (touch has no
// wheel)
function mKeysClickScroll(_vx: number, vy: number) {
  if (vy >= KEYS_TOP - 8 && vy < KEYS_TOP && mKeysScrollTop > 0) {
    mKeysScroll(-KEYS_VIEWSIZE);
    return true;
  }

  const bottom = KEYS_TOP + KEYS_VIEWSIZE * 8;
  if (
    vy >= bottom && vy < bottom + 8 &&
    mKeysScrollTop + KEYS_VIEWSIZE < menuGame.bindnames.length
  ) {
    mKeysScroll(KEYS_VIEWSIZE);
    return true;
  }

  return false;
}

/** @see WinQuake/menu.c M_Keys_Draw */
function mKeysDraw() {
  const p = qcServices.drawCachePic(menuGame.pics.keys);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  if (menuState.bindGrab) {
    // Ironwail lists the modifier on its gamepad page only
    mPrint(
      12,
      32,
      menuGame.bindnames[mKeysCursor][0] === "+altmodifier" ?
        "Press a pad button, or Escape" :
        "Press a key or button for this action",
    );
  } else {
    mPrint(18, 32, "Enter to change, backspace to clear");
  }

  // Ironwail M_DrawEllipsisBar: more rows above or below
  if (mKeysScrollTop > 0) {
    mDrawEllipsisBar(0, KEYS_TOP - 8, 40);
  }
  if (mKeysScrollTop + KEYS_VIEWSIZE < menuGame.bindnames.length) {
    mDrawEllipsisBar(0, KEYS_TOP + KEYS_VIEWSIZE * 8, 40);
  }

  for (
    let row = 0;
    row < KEYS_VIEWSIZE && mKeysScrollTop + row < menuGame.bindnames.length;
    row++
  ) {
    mKeysDrawRow(mKeysScrollTop + row, KEYS_TOP + 8 * row);
  }

  // cursor
  const cursorY = KEYS_TOP + (mKeysCursor - mKeysScrollTop) * 8;
  if (menuState.bindGrab) {
    mDrawCharacter(130, cursorY, 61); // '='
  } else {
    mDrawCursor(130, cursorY);
  }
}

function mKeysDrawRow(i: number, y: number) {
  mPrint(16, y, menuGame.bindnames[i][1]);

  // Find keys bound to this command
  const keys = mFindKeysForCommand(menuGame.bindnames[i][0]);

  if (keys[0] === -1) {
    mPrint(140, y, "???");
  } else {
    const name = keyKeynumToString(keys[0]);
    mPrint(140, y, name);
    const x = name.length * 8;
    if (keys[1] !== -1) {
      mPrint(140 + x + 8, y, "or");
      mPrint(140 + x + 32, y, keyKeynumToString(keys[1]));
    }
  }
}

// A key is held that is bound to +altmodifier
function mAltModifierHeld(): boolean {
  for (let key = 0; key < 256; key++) {
    if (keybindings[key] === "+altmodifier" && keyIsDown(key)) return true;
  }
  return false;
}

/**
 * The key to bind to `command` when `key` is pressed for it, or 0 to keep
 * waiting: the modifier row takes pad buttons only, the modifier's own button
 * isn't bound to anything else, and a pad button pressed while it is held
 * binds as its _ALT key.
 * @see Ironwail Quake/menu.c M_Keys_Key
 */
function mKeysGrab(command: string, key: number): number {
  const altKey = gamepadAltKey(key);
  if (command === "+altmodifier") return altKey !== 0 ? key : 0;
  if (keybindings[key] === "+altmodifier") return 0;
  return altKey !== 0 && mAltModifierHeld() ? altKey : key;
}

/** @see WinQuake/menu.c M_Keys_Key */
function mKeysKey(key: number) {
  if (menuState.bindGrab) {
    // Grabbed a key
    const unbind = mGrabUnbinds;
    mGrabUnbinds = false;
    menuState.bindGrabKey = key;
    qcServices.sLocalSound("misc/menu1.wav");
    if (key !== K_ESCAPE && key !== 96) { // '`'
      const command = menuGame.bindnames[mKeysCursor][0];
      const bound = mKeysGrab(command, key);
      if (bound === 0) {
        mGrabUnbinds = unbind;
        return;
      }
      if (unbind) mUnbindCommand(command);
      // Set the binding via Cbuf
      cbufAddText(
        'bind "' + keyKeynumToString(bound) + '" "' + command + '"\n',
      );
    }

    menuState.bindGrab = false;
    return;
  }

  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuOptionsF();
      break;
    case K_LEFTARROW:
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mKeysCursor--;
      if (mKeysCursor < 0) {
        mKeysCursor = menuGame.bindnames.length - 1;
      }
      mKeysAutoScroll();
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mKeysCursor++;
      if (mKeysCursor >= menuGame.bindnames.length) {
        mKeysCursor = 0;
      }
      mKeysAutoScroll();
      break;
    case K_MWHEELUP:
      mKeysScroll(-3);
      break;
    case K_MWHEELDOWN:
      mKeysScroll(3);
      break;
    case K_ENTER: {
      const keys = mFindKeysForCommand(menuGame.bindnames[mKeysCursor][0]);
      qcServices.sLocalSound("misc/menu2.wav");
      if (keys[1] !== -1) {
        // a tap may be a slip, so there the keys go when a new one comes
        if (touchMenuShown()) mGrabUnbinds = true;
        else mUnbindCommand(menuGame.bindnames[mKeysCursor][0]);
      }
      menuState.bindGrab = true;
      break;
    }
    case K_BACKSPACE:
    case K_DEL:
      qcServices.sLocalSound("misc/menu2.wav");
      mUnbindCommand(menuGame.bindnames[mKeysCursor][0]);
      break;
  }
}

function mKeysRow([command, label]: MenuBind) {
  const keys = mFindKeysForCommand(command);
  let value = "???";
  if (keys[0] !== -1) {
    value = keyKeynumToString(keys[0]);
    if (keys[1] !== -1) value += " or " + keyKeynumToString(keys[1]);
  }
  // "+attack" is keys.attack, "impulse 10" keys.impulse_10
  const id = "keys." + command.replace(/^\+/, "").replaceAll(" ", "_");
  return mRow(id, label, "binding", value);
}

export const keysScreen: MenuScreen = mScreen({
  draw: mKeysDraw,
  key: mKeysKey,
  clickScroll: mKeysClickScroll,
  wheel: "keys",
  big: {
    title: () =>
      menuState.bindGrab ? "Press a key, or tap to cancel" : "Customize",
    count: () => menuGame.bindnames.length,
    drawRow: mKeysDrawRow,
    cursorX: 130,
  },
  rowAt: (vy) => {
    const row = mRowAt(
      vy,
      KEYS_TOP,
      8,
      Math.min(KEYS_VIEWSIZE, menuGame.bindnames.length - mKeysScrollTop),
    );
    return row < 0 ? -1 : mKeysScrollTop + row;
  },
  hover: (row) => {
    mKeysCursor = row;
  },
  click: (row) => {
    if (menuState.bindGrab && touchMenuShown()) {
      mKeysKey(K_ESCAPE);
      return;
    }
    mKeysCursor = row;
    mKeysKey(K_ENTER);
  },
  cursor: () => mKeysCursor,
  rows: () => menuGame.bindnames.map(mKeysRow),
});

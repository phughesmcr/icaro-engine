// Origin: WinQuake/menu.c; Ironwail Quake/menu.c
// the Customize controls menu

import { cbufAddText } from "../../../core/console/cmd.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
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
  keyIsDown,
  keySetBinding,
} from "../../../core/keys/keys.ts";
import {
  keybindings,
  keyKeynumToString,
} from "../../../core/keys/key_tables.ts";
import { gamepadAltKey } from "../../../platform/ports/input_port.ts";
import { M_UpdateHover } from "./menu_dispatch.ts";
import {
  M_DrawCharacter,
  M_DrawEllipsisBar,
  M_DrawPic,
  M_Print,
  M_RowAt,
} from "./menu_draw.ts";
import { menu_game, type MenuBind } from "./menu_game.ts";
import {
  m_keys,
  M_Row,
  M_Screen,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

// KEYS MENU (key binding)

let m_keys_cursor = 0;
let m_keys_scroll = 0; // first row shown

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
  ["+altmodifier", "alt modifier"], // pad buttons only, see M_Keys_Grab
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
 */
function M_FindKeysForCommand(command: string) {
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

/** Unbinds all keys for a command (whole-binding match, as in Ironwail) */
function M_UnbindCommand(command: string) {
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

export function M_Menu_Keys_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_keys;
  menu_state.m_entersound = true;
}

// Ironwail M_List_AutoScroll: keep the cursor row on screen
function M_Keys_AutoScroll() {
  if (m_keys_cursor < m_keys_scroll) {
    m_keys_scroll = m_keys_cursor;
  } else if (m_keys_cursor >= m_keys_scroll + KEYS_VIEWSIZE) {
    m_keys_scroll = m_keys_cursor - KEYS_VIEWSIZE + 1;
  }
}

// Ironwail M_List_Key wheel scrolling (3 rows) and M_List_UpdateMouseSelection:
// the row under the mouse takes the cursor, else the cursor stays on screen
function M_Keys_Scroll(rows: number) {
  m_keys_scroll = Math.min(
    Math.max(m_keys_scroll + rows, 0),
    Math.max(menu_game.bindnames.length - KEYS_VIEWSIZE, 0),
  );
  M_UpdateHover();
  if (m_keys_cursor < m_keys_scroll) {
    m_keys_cursor = m_keys_scroll;
  } else if (m_keys_cursor >= m_keys_scroll + KEYS_VIEWSIZE) {
    m_keys_cursor = m_keys_scroll + KEYS_VIEWSIZE - 1;
  }
}

// The "more" rows above and below the list scroll it a page (touch has no
// wheel)
function M_Keys_ClickScroll(_vx: number, vy: number) {
  if (vy >= KEYS_TOP - 8 && vy < KEYS_TOP && m_keys_scroll > 0) {
    M_Keys_Scroll(-KEYS_VIEWSIZE);
    return true;
  }

  const bottom = KEYS_TOP + KEYS_VIEWSIZE * 8;
  if (
    vy >= bottom && vy < bottom + 8 &&
    m_keys_scroll + KEYS_VIEWSIZE < menu_game.bindnames.length
  ) {
    M_Keys_Scroll(KEYS_VIEWSIZE);
    return true;
  }

  return false;
}

function M_Keys_Draw() {
  const p = qc_services.Draw_CachePic(menu_game.pics.keys);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  if (menu_state.bind_grab) {
    // Ironwail lists the modifier on its gamepad page only
    M_Print(
      12,
      32,
      menu_game.bindnames[m_keys_cursor][0] === "+altmodifier" ?
        "Press a pad button, or Escape" :
        "Press a key or button for this action",
    );
  } else {
    M_Print(18, 32, "Enter to change, backspace to clear");
  }

  // Ironwail M_DrawEllipsisBar: more rows above or below
  if (m_keys_scroll > 0) {
    M_DrawEllipsisBar(0, KEYS_TOP - 8, 40);
  }
  if (m_keys_scroll + KEYS_VIEWSIZE < menu_game.bindnames.length) {
    M_DrawEllipsisBar(0, KEYS_TOP + KEYS_VIEWSIZE * 8, 40);
  }

  for (
    let row = 0;
    row < KEYS_VIEWSIZE && m_keys_scroll + row < menu_game.bindnames.length;
    row++
  ) {
    const i = m_keys_scroll + row;
    const y = KEYS_TOP + 8 * row;
    M_Print(16, y, menu_game.bindnames[i][1]);

    // Find keys bound to this command
    const keys = M_FindKeysForCommand(menu_game.bindnames[i][0]);

    if (keys[0] === -1) {
      M_Print(140, y, "???");
    } else {
      const name = keyKeynumToString(keys[0]);
      M_Print(140, y, name);
      const x = name.length * 8;
      if (keys[1] !== -1) {
        M_Print(140 + x + 8, y, "or");
        M_Print(140 + x + 32, y, keyKeynumToString(keys[1]));
      }
    }
  }

  // cursor
  const cursorY = KEYS_TOP + (m_keys_cursor - m_keys_scroll) * 8;
  if (menu_state.bind_grab) {
    M_DrawCharacter(130, cursorY, 61); // '='
  } else {
    M_DrawCharacter(
      130,
      cursorY,
      12 + ((Math.floor(host_timing.realtime * 4)) & 1),
    );
  }
}

// A key is held that is bound to +altmodifier
function M_AltModifierHeld(): boolean {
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
function M_Keys_Grab(command: string, key: number): number {
  const altKey = gamepadAltKey(key);
  if (command === "+altmodifier") return altKey !== 0 ? key : 0;
  if (keybindings[key] === "+altmodifier") return 0;
  return altKey !== 0 && M_AltModifierHeld() ? altKey : key;
}

function M_Keys_Key(key: number) {
  if (menu_state.bind_grab) {
    // Grabbed a key
    menu_state.bind_grab_key = key;
    qc_services.sLocalSound("misc/menu1.wav");
    if (key !== K_ESCAPE && key !== 96) { // '`'
      const command = menu_game.bindnames[m_keys_cursor][0];
      const bound = M_Keys_Grab(command, key);
      if (bound === 0) return;
      // Set the binding via Cbuf
      cbufAddText(
        'bind "' + keyKeynumToString(bound) + '" "' + command + '"\n',
      );
    }

    menu_state.bind_grab = false;
    return;
  }

  switch (key) {
    case K_ESCAPE:
      menu_game.M_Menu_Options_f();
      break;
    case K_LEFTARROW:
    case K_UPARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      m_keys_cursor--;
      if (m_keys_cursor < 0) {
        m_keys_cursor = menu_game.bindnames.length - 1;
      }
      M_Keys_AutoScroll();
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      m_keys_cursor++;
      if (m_keys_cursor >= menu_game.bindnames.length) {
        m_keys_cursor = 0;
      }
      M_Keys_AutoScroll();
      break;
    case K_MWHEELUP:
      M_Keys_Scroll(-3);
      break;
    case K_MWHEELDOWN:
      M_Keys_Scroll(3);
      break;
    case K_ENTER: {
      const keys = M_FindKeysForCommand(menu_game.bindnames[m_keys_cursor][0]);
      qc_services.sLocalSound("misc/menu2.wav");
      if (keys[1] !== -1) {
        M_UnbindCommand(menu_game.bindnames[m_keys_cursor][0]);
      }
      menu_state.bind_grab = true;
      break;
    }
    case K_BACKSPACE:
    case K_DEL:
      qc_services.sLocalSound("misc/menu2.wav");
      M_UnbindCommand(menu_game.bindnames[m_keys_cursor][0]);
      break;
  }
}

function M_KeysRow([command, label]: MenuBind) {
  const keys = M_FindKeysForCommand(command);
  let value = "???";
  if (keys[0] !== -1) {
    value = keyKeynumToString(keys[0]);
    if (keys[1] !== -1) value += " or " + keyKeynumToString(keys[1]);
  }
  // "+attack" is keys.attack, "impulse 10" keys.impulse_10
  const id = "keys." + command.replace(/^\+/, "").replaceAll(" ", "_");
  return M_Row(id, label, "binding", value);
}

export const keysScreen: MenuScreen = M_Screen({
  draw: M_Keys_Draw,
  key: M_Keys_Key,
  clickScroll: M_Keys_ClickScroll,
  wheel: "keys",
  rowAt: (vy, slack) => {
    const row = M_RowAt(
      vy,
      KEYS_TOP,
      8,
      Math.min(KEYS_VIEWSIZE, menu_game.bindnames.length - m_keys_scroll),
      slack,
    );
    return row < 0 ? -1 : m_keys_scroll + row;
  },
  hover: (row) => {
    m_keys_cursor = row;
  },
  click: (row) => {
    m_keys_cursor = row;
    M_Keys_Key(K_ENTER);
  },
  cursor: () => m_keys_cursor,
  dense: true,
  rows: () => menu_game.bindnames.map(M_KeysRow),
});

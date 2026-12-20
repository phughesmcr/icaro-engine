// Origin: WinQuake/menu.c; Ironwail Quake/menu.c
// the Customize controls menu

import { cmdAliasExists, cmdExists } from "../../console/cmd.ts";
import { CommandLine } from "../../console/cmd_args.ts";
import { conDPrintf, conWarning } from "../../console/print.ts";
import { comLoadFileAsString } from "../../fs/game_files.ts";
import { keyIsDown, keySetBinding } from "../../console/keys/keys.ts";
import { keyState } from "../../console/keys/key_state.ts";
import { KEY_COUNT, keyKeynumToString } from "../../console/keys/tables.ts";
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

/** The quick save command, as default.cfg binds it: the menu compares whole bindings */
export const QUICKSAVE = "echo Quicksaving...; wait; save quick";
/** The quick load command, as default.cfg binds it */
export const QUICKLOAD = "echo Quickloading...; wait; load quick";

/**
 * Ironwail's last section of default_keybinds. Rows whose command the game
 * doesn't have (menu_maps in the base, say) are left out when the menu opens.
 */
const miscBindnames: readonly MenuBind[] = [
  [QUICKSAVE, "quick save", "quicksave"],
  [QUICKLOAD, "quick load", "quickload"],
  ["menu_load", "load menu"],
  ["menu_save", "save menu"],
  ["menu_maps", "maps menu"],
  ["menu_options", "options menu"],
  ["screenshot", "screenshot"],
  ["+showscores", "show scores"],
  ["messagemode", "text chat"],
];

const MISC_COMMANDS: ReadonlySet<string> = new Set(
  miscBindnames.map(([command]) => command),
);

/**
 * The rows the keys menu starts from, for a game whose weapon rows are
 * `weapons`: a "*" is where a mod's bindlist.lst rows go (the first one) and
 * where the rows its list may not repeat end and begin (Ironwail's default
 * rows are movement, weapons, then the rest; Icaro keeps its order of weapons
 * first).
 * @see Ironwail Quake/menu.c default_keybinds
 */
export function keysBindnames(
  weapons: readonly MenuBind[],
): readonly MenuBind[] {
  return [
    ["*", ""],
    ["", ""], // a mod's rows end here; dropped when it has none
    ...weapons,
    ["", ""],
    ["*", ""],
    ...moveBindnames,
    ["", ""],
    ...miscBindnames,
  ];
}

/**
 * The commands a bindlist.lst must list, or it is ignored: Ironwail's required
 * rows. Deviation: Ironwail asks for the ones of the active device only
 * (keyboard and mouse, or gamepad); Icaro has one list for both, and
 * none of these is for the gamepad only. "+voip" is Icaro's no command, but
 * lists made for Quakespasm-Spiked and FTE have it, and one without it was
 * written for another engine.
 * @see Ironwail Quake/menu.c default_keybinds MBF_REQUIRED
 */
const REQUIRED_BINDS: readonly string[] = [
  "+forward",
  "+back",
  "+moveleft",
  "+moveright",
  "+jump",
  "+moveup",
  "+movedown",
  "+speed",
  "+strafe",
  "+left",
  "+right",
  "+lookup",
  "+lookdown",
  "centerview",
  "messagemode",
  "+voip",
];

// bindlist.lst comes from a mod: bounded in size, rows and text
const BINDLIST_FILE = "bindlist.lst";
const BINDLIST_MAX_BYTES = 65536;
const BINDLIST_MAX_LINES = 2048;
const BINDLIST_MAX_ROWS = 128;
const BINDLIST_MAX_COMMAND = 96;
const BINDLIST_MAX_LABEL = 48;
const BINDLIST_ID_MAX = 40;
// what is shown of a label: the rows are 320 wide and the keys start at 130
const KEYS_LABEL_MAX = 14;

// The rows shown, from menuGame.bindnames and the mod's list; set when the menu opens
let mKeysList: readonly MenuBind[] = [];
const mKeysLine = new CommandLine();

/** A gap between groups of rows, which takes no cursor */
function mKeysIsGap(i: number): boolean {
  return mKeysRows()[i]?.[0] === "";
}

/** Whether a row's command is one the game has (Cmd_Exists, Cmd_AliasExists of its first word) */
function mKeysCommandExists(command: string): boolean {
  const word = command.trimStart().split(/\s/, 1)[0];
  return cmdExists(word) || cmdAliasExists(word);
}

// a control character, or a quote if `quotes`: neither goes into a binding
function mKeysUnsafe(text: string, quotes: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || c === 127 || (quotes && c === 34)) return true;
  }
  return false;
}

/**
 * Adds one row of bindlist.lst to `custom`: "-" is a gap, +klook and +mlook
 * are skipped as deprecated, and a command the movement or the last rows
 * already list is skipped. Deviation: a command with a quote or a control
 * character in it is skipped, and the list holds at most BINDLIST_MAX_ROWS.
 * @see Ironwail Quake/menu.c M_Keys_AddCustomEntry
 */
function mKeysAddCustomEntry(custom: MenuBind[], cmd: string, desc: string) {
  if (cmd === "-") cmd = "";
  if (cmd !== "") {
    if (
      cmd.length > BINDLIST_MAX_COMMAND || mKeysUnsafe(cmd, true)
    ) {
      conDPrintf('Skipping unusable key binding: "%s"\n', cmd);
      return;
    }
    if (cmd === "+klook" || cmd === "+mlook") {
      conDPrintf('Skipping deprecated key binding: "%s"\n', cmd);
      return;
    }
    // the rows between the "*"s are the weapons, which a list may replace
    let filter = true;
    for (const [command] of menuGame.bindnames) {
      if (command === "") continue;
      if (command === "*") {
        filter = !filter;
        continue;
      }
      if (filter && command === cmd) return;
    }
  }
  if (custom.length >= BINDLIST_MAX_ROWS) return;
  desc = Array.from(desc).filter((ch) => !mKeysUnsafe(ch, false)).join("")
    .slice(0, BINDLIST_MAX_LABEL);
  custom.push([cmd, desc !== "" ? desc : cmd]);
}

/**
 * The rows of the mod's bindlist.lst, or none when it has none or is
 * incomplete.
 * @see Ironwail Quake/menu.c M_Keys_LoadBindList
 */
function mKeysLoadBindList(): MenuBind[] {
  const custom: MenuBind[] = [];
  const text = comLoadFileAsString(BINDLIST_FILE);
  if (text === null) return custom;
  if (text.length > BINDLIST_MAX_BYTES) {
    conWarning("ignoring %s: it is too long\n", BINDLIST_FILE);
    return custom;
  }

  const missing = new Set(REQUIRED_BINDS);
  const lines = text.split("\n", BINDLIST_MAX_LINES);
  for (const line of lines) {
    mKeysLine.tokenize(line);
    const cmd = mKeysLine.argv(0);
    // blank and comment-only lines are skipped; a gap is "-"
    if (cmd === "") continue;
    if (cmd[0] !== "-") missing.delete(cmd);
    mKeysAddCustomEntry(custom, cmd, mKeysLine.argv(1));
  }

  if (missing.size !== 0) {
    custom.length = 0;
    conWarning(
      "ignoring incomplete %s\n(use developer 1 for more details)\n",
      BINDLIST_FILE,
    );
    conDPrintf(
      "%s is missing %d required %s:\n",
      BINDLIST_FILE,
      missing.size,
      missing.size === 1 ? "entry" : "entries",
    );
    for (const command of missing) conDPrintf('"%s"\n', command);
  }
  return custom;
}

/**
 * Fills the list shown: the game's rows with the mod's where the first "*" is,
 * those whose command doesn't exist or that an earlier row has left out, and
 * no more than one gap in a row, or one at either end (Ironwail leaves those).
 * @see Ironwail Quake/menu.c M_Keys_Populate
 */
function mKeysPopulate(custom: readonly MenuBind[]): void {
  const list: MenuBind[] = [];
  const commands = new Set<string>();
  const ids = new Set<string>();
  const add = (item: MenuBind, mod = false) => {
    const command = item[0];
    if (command === "") {
      // no gap first, or after a gap
      if (list.length === 0 || list[list.length - 1][0] === "") return;
      list.push(item);
      return;
    }
    // The movement and weapon rows are the engine's and the game's own, and
    // listed as they are. Deviation: Ironwail checks every row.
    if (
      (mod || MISC_COMMANDS.has(command)) && !mKeysCommandExists(command)
    ) return;
    if (commands.has(command)) return;
    commands.add(command);
    // "+attack" is keys.attack, "impulse 10" keys.impulse_10
    let id = item[2] ??
      command.toLowerCase().replace(/^\+/, "").replace(/[^a-z0-9]+/g, "_")
        .slice(0, BINDLIST_ID_MAX);
    while (ids.has(id)) id += "_";
    ids.add(id);
    list.push([command, item[1], id]);
  };

  let addedCustom = false;
  for (const item of menuGame.bindnames) {
    if (item[0] === "*") {
      if (!addedCustom) {
        addedCustom = true;
        for (const item of custom) add(item, true);
      }
      continue;
    }
    add(item);
  }
  if (list.length !== 0 && list[list.length - 1][0] === "") list.pop();
  mKeysList = list;
}

/** The rows shown now */
function mKeysRows(): readonly MenuBind[] {
  if (mKeysList.length === 0) mKeysPopulate([]);
  return mKeysList;
}

// the row at or after `from` that takes the cursor (before it, if none after)
function mKeysSelectable(from: number, step: 1 | -1): number {
  const n = mKeysRows().length;
  for (const dir of [step, -step]) {
    for (let i = from; i >= 0 && i < n; i += dir) {
      if (!mKeysIsGap(i)) return i;
    }
  }
  return 0;
}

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

  for (let j = 0; j < KEY_COUNT; j++) {
    const b = keyState.keybindings[j];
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
  for (let j = 0; j < KEY_COUNT; j++) {
    const b = keyState.keybindings[j];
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
  // a game's rows can change with its game directories and its bindlist.lst,
  // so they are made again on entry, as Ironwail's M_Menu_Keys_f does
  mKeysPopulate(mKeysLoadBindList());
  mKeysCursor = mKeysSelectable(0, 1);
  mKeysScrollTop = 0;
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
    Math.max(mKeysRows().length - KEYS_VIEWSIZE, 0),
  );
  mUpdateHover();
  if (mKeysCursor < mKeysScrollTop) {
    mKeysCursor = mKeysSelectable(mKeysScrollTop, 1);
  } else if (mKeysCursor >= mKeysScrollTop + KEYS_VIEWSIZE) {
    mKeysCursor = mKeysSelectable(mKeysScrollTop + KEYS_VIEWSIZE - 1, -1);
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
    mKeysScrollTop + KEYS_VIEWSIZE < mKeysRows().length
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
      mKeysRows()[mKeysCursor][0] === "+altmodifier" ?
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
  if (mKeysScrollTop + KEYS_VIEWSIZE < mKeysRows().length) {
    mDrawEllipsisBar(0, KEYS_TOP + KEYS_VIEWSIZE * 8, 40);
  }

  for (
    let row = 0;
    row < KEYS_VIEWSIZE && mKeysScrollTop + row < mKeysRows().length;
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
  if (mKeysIsGap(i)) return;
  mPrint(16, y, mKeysRows()[i][1].slice(0, KEYS_LABEL_MAX));

  // Find keys bound to this command
  const keys = mFindKeysForCommand(mKeysRows()[i][0]);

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
  for (let key = 0; key < KEY_COUNT; key++) {
    if (keyState.keybindings[key] === "+altmodifier" && keyIsDown(key)) {
      return true;
    }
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
  if (keyState.keybindings[key] === "+altmodifier") return 0;
  return altKey !== 0 && mAltModifierHeld() ? altKey : key;
}

// The cursor to the next row that takes it, around the list
function mKeysMove(step: 1 | -1) {
  const n = mKeysRows().length;
  for (let i = 0; i < n; i++) {
    mKeysCursor = (mKeysCursor + step + n) % n;
    if (!mKeysIsGap(mKeysCursor)) break;
  }
  mKeysAutoScroll();
}

/** @see WinQuake/menu.c M_Keys_Key */
function mKeysKey(key: number) {
  // a game with no row to bind, or none that exists
  if (mKeysRows().length === 0 && key !== K_ESCAPE) return;
  if (menuState.bindGrab) {
    // Grabbed a key
    const unbind = mGrabUnbinds;
    mGrabUnbinds = false;
    menuState.bindGrabKey = key;
    qcServices.sLocalSound("misc/menu1.wav");
    if (key !== K_ESCAPE && key !== 96) { // '`'
      const command = mKeysRows()[mKeysCursor][0];
      const bound = mKeysGrab(command, key);
      if (bound === 0) {
        mGrabUnbinds = unbind;
        return;
      }
      if (unbind) mUnbindCommand(command);
      // Deviation: Ironwail binds through the command buffer, as a quoted
      // `bind`, where a command from a mod's bindlist.lst could end its quote.
      // Setting it directly keeps a ";" in it (quick save) in one binding.
      keySetBinding(bound, command);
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
      mKeysMove(-1);
      break;
    case K_DOWNARROW:
    case K_RIGHTARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mKeysMove(1);
      break;
    case K_MWHEELUP:
      mKeysScroll(-3);
      break;
    case K_MWHEELDOWN:
      mKeysScroll(3);
      break;
    case K_ENTER: {
      const keys = mFindKeysForCommand(mKeysRows()[mKeysCursor][0]);
      qcServices.sLocalSound("misc/menu2.wav");
      if (keys[1] !== -1) {
        // a tap may be a slip, so there the keys go when a new one comes
        if (touchMenuShown()) mGrabUnbinds = true;
        else mUnbindCommand(mKeysRows()[mKeysCursor][0]);
      }
      menuState.bindGrab = true;
      break;
    }
    case K_BACKSPACE:
    case K_DEL:
      qcServices.sLocalSound("misc/menu2.wav");
      mUnbindCommand(mKeysRows()[mKeysCursor][0]);
      break;
  }
}

function mKeysRow([command, label, id]: MenuBind) {
  const keys = mFindKeysForCommand(command);
  let value = "???";
  if (keys[0] !== -1) {
    value = keyKeynumToString(keys[0]);
    if (keys[1] !== -1) value += " or " + keyKeynumToString(keys[1]);
  }
  return mRow("keys." + id, label, "binding", value);
}

export const keysScreen: MenuScreen = mScreen({
  draw: mKeysDraw,
  key: mKeysKey,
  clickScroll: mKeysClickScroll,
  wheel: "keys",
  big: {
    title: () =>
      menuState.bindGrab ? "Press a key, or tap to cancel" : "Customize",
    count: () => mKeysRows().length,
    drawRow: mKeysDrawRow,
    selectable: (row) => !mKeysIsGap(row),
    cursorX: 130,
  },
  rowAt: (vy) => {
    const row = mRowAt(
      vy,
      KEYS_TOP,
      8,
      Math.min(KEYS_VIEWSIZE, mKeysRows().length - mKeysScrollTop),
    );
    return row < 0 || mKeysIsGap(mKeysScrollTop + row) ?
      -1 :
      mKeysScrollTop + row;
  },
  // (a big row can be off the small list's page)
  hover: (row) => {
    mKeysCursor = mKeysSelectable(row, 1);
    mKeysAutoScroll();
  },
  click: (row) => {
    if (mKeysIsGap(row)) return;
    mKeysCursor = row;
    mKeysAutoScroll();
    mKeysKey(K_ENTER);
  },
  cursor: () => mKeysCursor,
  // the gaps are no rows to the agent text interface
  rows: () => mKeysRows().filter(([command]) => command !== "").map(mKeysRow),
  rowCursor: () => {
    let at = 0;
    for (let i = 0; i < mKeysCursor; i++) if (!mKeysIsGap(i)) at++;
    return at;
  },
});

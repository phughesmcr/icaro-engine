/// <reference lib="dom" />
// Origin: WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
// keyboard input handling

import { Cbuf_AddText } from "./console/cmd.ts";
import { Cmd_AddCommand, Cmd_Argc, Cmd_Argv } from "./console/cmd.ts";
import {
  Con_Printf,
  Con_ResetTabComplete,
  Con_Scroll,
  Con_TabComplete,
} from "./console/console.ts";
import { Sys_Error } from "../platform/sys.ts";
import { NET_RegisterPort } from "../platform/net_framing.ts";
import {
  Storage_GetSetting,
  Storage_HasCustomSettings,
  Storage_SetSetting,
} from "../platform/storage_port.ts";
import { STORAGE_RegisterPort } from "../platform/userdata_port.ts";
import {
  INPUT_RegisterPort,
  K_ABUTTON,
  K_ALT,
  K_AUX1,
  K_AUX10,
  K_AUX11,
  K_AUX12,
  K_AUX13,
  K_AUX14,
  K_AUX15,
  K_AUX16,
  K_AUX17,
  K_AUX18,
  K_AUX19,
  K_AUX2,
  K_AUX20,
  K_AUX21,
  K_AUX22,
  K_AUX23,
  K_AUX24,
  K_AUX25,
  K_AUX26,
  K_AUX27,
  K_AUX28,
  K_AUX29,
  K_AUX3,
  K_AUX30,
  K_AUX31,
  K_AUX32,
  K_AUX4,
  K_AUX5,
  K_AUX6,
  K_AUX7,
  K_AUX8,
  K_AUX9,
  K_BACKSPACE,
  K_BBUTTON,
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_F1,
  K_F10,
  K_F11,
  K_F12,
  K_F2,
  K_F3,
  K_F4,
  K_F5,
  K_F6,
  K_F7,
  K_F8,
  K_F9,
  K_HOME,
  K_INS,
  K_JOY1,
  K_JOY2,
  K_JOY3,
  K_JOY4,
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  key_console,
  key_game,
  key_menu,
  key_message,
} from "../platform/input_port.ts";
import { key_state } from "./key_state.ts";
import {
  CMDLINES,
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  Key_StringToKeynum,
  keybindings,
  MAXCMDLINE,
} from "./key_tables.ts";

export {
  Key_KeynumToString,
  key_lines,
  Key_LineString,
  Key_StringToKeynum,
  keybindings,
  MAXCMDLINE,
};
import { game_client_state } from "./game_client.ts";
import { con_state } from "./console/con_state.ts";

export {
  K_ABUTTON,
  K_ALT,
  K_AUX1,
  K_AUX10,
  K_AUX11,
  K_AUX12,
  K_AUX13,
  K_AUX14,
  K_AUX15,
  K_AUX16,
  K_AUX17,
  K_AUX18,
  K_AUX19,
  K_AUX2,
  K_AUX20,
  K_AUX21,
  K_AUX22,
  K_AUX23,
  K_AUX24,
  K_AUX25,
  K_AUX26,
  K_AUX27,
  K_AUX28,
  K_AUX29,
  K_AUX3,
  K_AUX30,
  K_AUX31,
  K_AUX32,
  K_AUX4,
  K_AUX5,
  K_AUX6,
  K_AUX7,
  K_AUX8,
  K_AUX9,
  K_BACKSPACE,
  K_BBUTTON,
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_F1,
  K_F10,
  K_F11,
  K_F12,
  K_F2,
  K_F3,
  K_F4,
  K_F5,
  K_F6,
  K_F7,
  K_F8,
  K_F9,
  K_HOME,
  K_INS,
  K_JOY1,
  K_JOY2,
  K_JOY3,
  K_JOY4,
  K_LEFTARROW,
  K_LSHOULDER,
  K_LTHUMB,
  K_LTRIGGER,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_RSHOULDER,
  K_RTHUMB,
  K_RTRIGGER,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  K_XBUTTON,
  K_YBUTTON,
  key_console,
  key_game,
  key_menu,
  key_message,
};

// KEY STATE

// key_linepos, shift_down, key_lastpress, key_insert, edit_line,
// history_line, key_dest and key_count are key_state's (key_state.ts)

// SCR_ModalMessage spins on Sys_SendKeyEvents with key_count = -1 until
// key_lastpress is 'y', 'n' or escape. A browser can't block, so the dialog
// registers a callback here and Key_Event finishes the loop for it.
let key_modal_callback: ((yes: boolean) => void) | null = null;

// Deliberate deviation (web-only input): the dialog also offers a YES / NO
// choice, so a gamepad (A sends Enter, the d-pad sends arrows), an XR
// controller and touch can answer it, not only the 'y' and 'n' keys. The
// arrows move the choice and Enter takes it. It starts on NO, so the Enter
// that opened the dialog can't confirm it.
let key_modal_yes = false;

export function Key_BeginModal(callback: (yes: boolean) => void): void {
  key_modal_callback = callback;
  key_modal_yes = false;
  key_state.key_count = -1; // wait for a key down and up
}

export function Key_ModalActive(): boolean {
  return key_modal_callback !== null;
}

export function Key_ModalYes(): boolean {
  return key_modal_yes;
}

export function Key_SetModalYes(yes: boolean): void {
  key_modal_yes = yes;
}

function Key_EndModal(yes: boolean): void {
  const callback = key_modal_callback;
  key_modal_callback = null;
  callback!(yes); // Key_Event calls this only while a callback waits
}

const consolekeys: boolean[] = new Array(256).fill(false);
const menubound: boolean[] = new Array(256).fill(false);
const keyshift: number[] = new Array(256).fill(0);
export const key_repeats: number[] = new Array(256).fill(0);
const keydown: boolean[] = new Array(256).fill(false);

// LINE TYPING INTO THE CONSOLE

// The game's menus (Quake: menu.ts), through its GameClient: none before the
// client registers, as on a dedicated server
function M_Keydown(key: number): void {
  const client = game_client_state.client;
  if (client !== null) client.keydown(key);
}
function M_KeyRepeats(key: number): boolean {
  const client = game_client_state.client;
  return client !== null && client.keyRepeats(key);
}
function M_ToggleMenu_f(): void {
  const client = game_client_state.client;
  if (client !== null) client.toggleMenu();
}

// External references we need
// These are set by other modules to avoid circular imports
/** The parts of the client's cls the key handler reads */
export interface KeyClientStatic {
  state: number;
  demoplayback: boolean;
  signon: number;
}

/** What Key_SetExternals takes; each field it is given replaces the default */
export interface KeyExternals {
  cls?: KeyClientStatic;
  vid?: { width: number; height: number };
  Draw_GetVirtualWidth?: () => number;
  Draw_GetVirtualHeight?: () => number;
  Draw_SetCanvasScale?: (scale: number) => void;
  scr_conscale?: { value: number };
}

let _cls: KeyClientStatic = { state: 0, demoplayback: false, signon: 0 };
let _realVid = { height: 480, width: 640 };
let _Draw_GetVirtualWidth = () => _realVid.width;
let _Draw_GetVirtualHeight = () => _realVid.height;
let _Draw_SetCanvasScale: ((scale: number) => void) | null = null;
let _scr_conscale = { value: 0 };
const _vid = {
  get width() {
    return _Draw_GetVirtualWidth();
  },
  get height() {
    return _Draw_GetVirtualHeight();
  },
};

export function Key_SetExternals(externals: KeyExternals): void {
  if (externals.cls) _cls = externals.cls;
  if (externals.vid) _realVid = externals.vid;
  if (externals.Draw_GetVirtualWidth) {
    _Draw_GetVirtualWidth = externals.Draw_GetVirtualWidth;
  }
  if (externals.Draw_GetVirtualHeight) {
    _Draw_GetVirtualHeight = externals.Draw_GetVirtualHeight;
  }
  if (externals.Draw_SetCanvasScale) {
    _Draw_SetCanvasScale = externals.Draw_SetCanvasScale;
  }
  if (externals.scr_conscale) _scr_conscale = externals.scr_conscale;
}

// The chat buffer (chat_buffer, team_message) is key_state's (key_state.ts)

// CONSOLE LINE EDITING
//
// QuakeSpasm/Ironwail additions, not in id's keys.c: a cursor within the line,
// insert mode, word jumps, history that survives a reload, and clipboard paste.

// strlen() of a key_lines entry
function Key_LineLength(line: ArrayLike<number>): number {
  let len = 0;
  while (len < MAXCMDLINE && line[len] !== 0) {
    len++;
  }
  return len;
}

// strcpy() between key_lines entries; returns the length copied
function Key_CopyLine(dst: number[], src: ArrayLike<number>): number {
  const len = Key_LineLength(src);
  for (let i = 0; i < len; i++) {
    dst[i] = src[i];
  }
  if (len < MAXCMDLINE) {
    dst[len] = 0;
  }
  return len;
}

function Key_LinesEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < MAXCMDLINE; i++) {
    if (a[i] !== b[i]) return false;
    if (a[i] === 0) return true;
  }

  return true;
}

// QuakeSpasm's static "current" in Key_Console: the line being typed before
// Up recalled history, restored by Down
const key_current: number[] = new Array(MAXCMDLINE).fill(0);

// Key_IsWordSeparator, Key_FindWordBoundary
//
// QuakeSpasm: Ctrl+Left/Right and Ctrl+Backspace/Delete jump over words
function Key_IsWordSeparator(c: number): boolean {
  return c === 32 || c === 95 || c === 9 || c === 59; // ' ', '_', '\t', ';'
}

function Key_FindWordBoundary(dir: number): number {
  const workline = key_lines[key_state.edit_line];
  const len = Key_LineLength(workline);
  let pos = key_state.key_linepos;

  if (dir < 0) {
    while (pos > 1 && Key_IsWordSeparator(workline[pos - 1])) {
      pos--;
    }
    while (pos > 1 && !Key_IsWordSeparator(workline[pos - 1])) {
      pos--;
    }
  } else {
    while (pos < len && !Key_IsWordSeparator(workline[pos])) {
      pos++;
    }
    while (pos < len && Key_IsWordSeparator(workline[pos])) {
      pos++;
    }
  }

  return pos;
}

// History_Init, History_Save
//
// QuakeSpasm keeps the command history in history.txt; the browser keeps it in
// localStorage. QS writes the file at shutdown, which a page never gets
// reliably, so it is saved after every command instead.
const HISTORY_STORAGE_KEY = "quake_history";

/** A store for the command history: localStorage, or a test's fake */
export interface KeyHistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// undefined means the default store
let key_history_storage: KeyHistoryStorage | null | undefined = undefined;

// Tests pass a fake store; null turns persistence off, undefined restores the default
export function Key_SetHistoryStorage(
  storage: KeyHistoryStorage | null | undefined,
): void {
  key_history_storage = storage;
}

function Key_ReadHistoryText(): string | null {
  if (key_history_storage !== undefined) {
    if (key_history_storage === null) return null;
    try {
      return key_history_storage.getItem(HISTORY_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  // Deno has a built-in localStorage: servers and tests must not persist
  // history on disk unless a custom SettingsStore is registered.
  if (Storage_HasCustomSettings() === false && typeof Deno !== "undefined") {
    return null;
  }

  return Storage_GetSetting(HISTORY_STORAGE_KEY);
}

function Key_WriteHistoryText(text: string): void {
  if (key_history_storage !== undefined) {
    if (key_history_storage === null) return;
    try {
      key_history_storage.setItem(HISTORY_STORAGE_KEY, text);
    } catch {
      // storage full or blocked: the history just isn't kept
    }
    return;
  }

  if (Storage_HasCustomSettings() === false && typeof Deno !== "undefined") {
    return;
  }

  Storage_SetSetting(HISTORY_STORAGE_KEY, text);
}

export function History_Init(): void {
  for (let i = 0; i < CMDLINES; i++) {
    key_lines[i][0] = 93; // ']'
    key_lines[i][1] = 0;
  }

  key_state.key_linepos = 1;
  key_state.edit_line = 0;
  key_state.history_line = 0;
  key_current[0] = 93;
  key_current[1] = 0;

  const text = Key_ReadHistoryText();
  if (typeof text !== "string") {
    return;
  }

  // one command per line; the last slot is left for the edit line
  const lines = text.split(/[\r\n]+/);
  for (let l = 0; l < lines.length && key_state.edit_line < CMDLINES - 1; l++) {
    const src = lines[l];
    const line = key_lines[key_state.edit_line];
    let i = 1;
    for (let j = 0; j < src.length && i < MAXCMDLINE - 1; j++) {
      const c = src.charCodeAt(j);
      if (c >= 32 && c <= 126) {
        line[i++] = c;
      }
    }

    line[i] = 0;
    if (i > 1) {
      key_state.edit_line++;
    }
  }

  key_state.history_line = key_state.edit_line;
  key_lines[key_state.edit_line][0] = 93; // ']'
  key_lines[key_state.edit_line][1] = 0;
}

// QuakeSpasm History_Shutdown. QS stops at the first empty line, which drops
// every command typed after an empty Enter; this skips empty lines instead.
function History_Save(): void {
  let text = "";
  for (
    let i = (key_state.edit_line + 1) & (CMDLINES - 1);
    i !== key_state.edit_line;
    i = (i + 1) & (CMDLINES - 1)
  ) {
    if (key_lines[i][1] !== 0) {
      text += Key_LineString(key_lines[i], 1) + "\n";
    }
  }

  Key_WriteHistoryText(text);
}

/**
 * QuakeSpasm: inserts text at the cursor, up to the first line break and cut to
 * the line length. Tabs become spaces, and characters the Quake charset has no
 * glyph for (other control characters, non-ASCII) are dropped, where QS copies
 * the clipboard bytes as they are.
 */
export function PasteToConsole(text: string): void {
  if (key_state.key_linepos === MAXCMDLINE - 1) {
    return;
  }

  if (typeof text !== "string") {
    return;
  }

  let cbd = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13 || c === 8) { // '\n', '\r', '\b'
      break;
    }
    if (c === 9) {
      cbd += " ";
    } else if (c >= 32 && c <= 126) {
      cbd += text.charAt(i);
    }
  }

  let inslen = cbd.length;
  if (inslen + key_state.key_linepos > MAXCMDLINE - 1) {
    inslen = MAXCMDLINE - 1 - key_state.key_linepos;
  }
  if (inslen <= 0) {
    return;
  }

  const workline = key_lines[key_state.edit_line];
  let mvlen = Key_LineLength(workline) - key_state.key_linepos;
  if (mvlen + inslen + key_state.key_linepos > MAXCMDLINE - 1) {
    mvlen = MAXCMDLINE - 1 - key_state.key_linepos - inslen;
    if (mvlen < 0) mvlen = 0;
  }

  // insert the string
  if (mvlen !== 0) {
    workline.copyWithin(
      key_state.key_linepos + inslen,
      key_state.key_linepos,
      key_state.key_linepos + mvlen,
    );
  }
  for (let i = 0; i < inslen; i++) {
    workline[key_state.key_linepos + i] = cbd.charCodeAt(i);
  }
  workline[key_state.key_linepos + inslen + mvlen] = 0;
  key_state.key_linepos += inslen;

  Con_ResetTabComplete();
}

/**
 * Clipboard paste in the browser.
 *
 * Ctrl+V and Shift+Ins reach Key_Console, but Cmd+V never does: in_web.ts leaves
 * Cmd shortcuts to the browser. Both make the browser fire a paste event (the
 * console doesn't prevent the default action), and that event carries the text
 * without asking for permission, so it is the main route. It is listened for
 * from Key_Init, never at import time.
 *
 * navigator.clipboard.readText() is the fallback for a Ctrl+V or Shift+Ins that
 * brings no paste event. It runs after the key event has finished, when the
 * paste event would already have arrived, and only if none did, because Firefox
 * and Safari show a "Paste" prompt for every readText(). A refused permission
 * or an empty clipboard is ignored.
 */
let key_paste_events = 0;

/** The parts of a browser paste event Key_PasteEvent reads */
interface KeyPasteEvent {
  /** an element, when the paste lands in one */
  target:
    | (EventTarget & { isContentEditable?: boolean; tagName?: string })
    | null;
  clipboardData: { getData(format: string): string } | null;
  preventDefault(): void;
}

let key_paste_document: Document | null = null;

function Key_ConsoleActive(): boolean {
  return key_state.key_dest === key_console ||
    (key_state.key_dest === key_game && con_state.con_forcedup);
}

function Key_PasteEvent(event: KeyPasteEvent): void {
  if (!Key_ConsoleActive()) {
    return;
  }

  // text fields (the touch keyboard's input) take their own pastes
  const target = event.target;
  if (
    target !== null && target !== undefined &&
    (target.isContentEditable === true || target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA")
  ) {
    return;
  }

  const data = event.clipboardData;
  if (data === null || data === undefined) {
    return;
  }

  key_paste_events++;
  event.preventDefault();
  PasteToConsole(data.getData("text/plain"));
}

function Key_InitPaste(): void {
  if (
    typeof document === "undefined" || document === null ||
    typeof document.addEventListener !== "function"
  ) {
    return;
  }
  if (key_paste_document === document) {
    return;
  }

  key_paste_document = document;
  document.addEventListener("paste", Key_PasteEvent);
}

function Key_PasteFromClipboard(): void {
  const events = key_paste_events;

  setTimeout(() => {
    if (key_paste_events !== events) {
      return; // the paste event brought it
    }

    if (typeof navigator === "undefined" || navigator === null) {
      return;
    }
    const clipboard = navigator.clipboard;
    if (
      clipboard === null || clipboard === undefined ||
      typeof clipboard.readText !== "function"
    ) {
      return;
    }

    let request: Promise<string> | null = null;
    try {
      request = clipboard.readText();
    } catch {
      return;
    }

    Promise.resolve(request).then((text) => {
      if (key_paste_events !== events || !Key_ConsoleActive()) {
        return;
      }
      PasteToConsole(text);
    }, () => {}); // permission denied: paste nothing
  }, 0);
}

/**
 * Ctrl+Home (top) or Con_Scroll( lines ). Both limit the backscroll by the
 * console's height, which id takes from vid.height: the console's own
 * canvas here (scr_conscale), as SCR_UpdateScreen lays the console out, not
 * the automatic UI scale's virtual screen.
 */
function Key_ScrollConsole(lines: number, top: boolean): void {
  if (_Draw_SetCanvasScale !== null) _Draw_SetCanvasScale(_scr_conscale.value);
  try {
    if (top) {
      con_state.con_backscroll = Math.max(
        0,
        con_state.con_totallines - (_vid.height >> 3) - 1,
      );
    } else {
      Con_Scroll(lines);
    }
  } finally {
    if (_Draw_SetCanvasScale !== null) _Draw_SetCanvasScale(0);
  }
}

// Key_Console -- johnfitz -- heavy revision
//
// Interactive line editing and console scrollback. Follows QuakeSpasm, which
// moved Home/End to the cursor: Ctrl+Home/End now scroll the console to the
// top and bottom, where vanilla used plain Home/End.
function Key_Console(key: number): void {
  const workline = key_lines[key_state.edit_line];
  const ctrl = keydown[K_CTRL];

  switch (key) {
    case K_ENTER: {
      Con_ResetTabComplete();
      Cbuf_AddText(Key_LineString(workline, 1)); // skip the prompt
      Cbuf_AddText("\n");
      Con_Printf(Key_LineString(workline, 0) + "\n");

      // If the last two lines are identical, skip storing this line in history
      // by not incrementing edit_line
      if (
        !Key_LinesEqual(
          workline,
          key_lines[(key_state.edit_line - 1) & (CMDLINES - 1)],
        )
      ) {
        key_state.edit_line = (key_state.edit_line + 1) & (CMDLINES - 1);
      }

      key_state.history_line = key_state.edit_line;
      key_lines[key_state.edit_line][0] = 93; // ']'
      key_lines[key_state.edit_line][1] = 0; // johnfitz -- otherwise old history items show up in the new edit line
      key_state.key_linepos = 1;
      History_Save();

      // force an update, because the command may take some time
      const client = game_client_state.client;
      if (_cls.state === 0 && client !== null) { // ca_disconnected
        client.updateScreen();
      }
      return;
    }

    case K_TAB:
      Con_TabComplete();
      return;

    case K_BACKSPACE:
      Con_ResetTabComplete();
      if (key_state.key_linepos > 1) {
        const numchars = ctrl ?
          key_state.key_linepos - Key_FindWordBoundary(-1) :
          1;
        const len = Key_LineLength(workline);
        workline.copyWithin(
          key_state.key_linepos - numchars,
          key_state.key_linepos,
          len + 1,
        );
        key_state.key_linepos -= numchars;
      }

      return;

    case K_DEL:
      Con_ResetTabComplete();
      if (workline[key_state.key_linepos] !== 0) {
        const numchars = ctrl ?
          Key_FindWordBoundary(1) - key_state.key_linepos :
          1;
        const len = Key_LineLength(workline);
        workline.copyWithin(
          key_state.key_linepos,
          key_state.key_linepos + numchars,
          len + 1,
        );
      }

      return;

    case K_HOME:
      if (ctrl) {
        Key_ScrollConsole(0, true);
      } else {
        key_state.key_linepos = 1;
      }
      Con_ResetTabComplete();
      return;

    case K_END:
      if (ctrl) {
        con_state.con_backscroll = 0;
      } else {
        key_state.key_linepos = Key_LineLength(workline);
      }
      Con_ResetTabComplete();
      return;

    case K_PGUP:
    case K_MWHEELUP:
      Key_ScrollConsole(ctrl ? (con_state.con_vislines >> 3) - 4 : 2, false);
      return;

    case K_PGDN:
    case K_MWHEELDOWN:
      Key_ScrollConsole(
        ctrl ? -((con_state.con_vislines >> 3) - 4) : -2,
        false,
      );
      return;

    case K_LEFTARROW:
      if (key_state.key_linepos > 1) {
        if (ctrl) {
          key_state.key_linepos = Key_FindWordBoundary(-1);
        } else {
          key_state.key_linepos--;
        }
        Con_ResetTabComplete();
      }

      return;

    case K_RIGHTARROW: {
      const len = Key_LineLength(workline);
      if (len === key_state.key_linepos) {
        // at the end, take the next character of the previous command
        const prev =
          key_lines[(key_state.edit_line + (CMDLINES - 1)) & (CMDLINES - 1)];
        if (Key_LineLength(prev) <= key_state.key_linepos) {
          return; // no character to get
        }
        workline[key_state.key_linepos] = prev[key_state.key_linepos];
        workline[key_state.key_linepos + 1] = 0;
        key_state.key_linepos++;
      } else {
        if (ctrl) {
          key_state.key_linepos = Key_FindWordBoundary(1);
        } else {
          key_state.key_linepos++;
        }
      }

      Con_ResetTabComplete();
      return;
    }

    case K_UPARROW: {
      if (key_state.history_line === key_state.edit_line) {
        Key_CopyLine(key_current, workline);
      }

      const history_line_last = key_state.history_line;
      do {
        key_state.history_line = (key_state.history_line - 1) & (CMDLINES - 1);
      } while (
        key_state.history_line !== key_state.edit_line &&
        key_lines[key_state.history_line][1] === 0
      );

      if (key_state.history_line === key_state.edit_line) {
        key_state.history_line = history_line_last;
        return;
      }

      Con_ResetTabComplete();
      key_state.key_linepos = Key_CopyLine(
        workline,
        key_lines[key_state.history_line],
      );
      return;
    }

    case K_DOWNARROW:
      if (key_state.history_line === key_state.edit_line) {
        return;
      }

      Con_ResetTabComplete();

      do {
        key_state.history_line = (key_state.history_line + 1) & (CMDLINES - 1);
      } while (
        key_state.history_line !== key_state.edit_line &&
        key_lines[key_state.history_line][1] === 0
      );

      // vanilla only reset the prompt here and left the recalled
      // command in the buffer; QS brings back what was being typed
      if (key_state.history_line === key_state.edit_line) {
        key_state.key_linepos = Key_CopyLine(workline, key_current);
      } else {
        key_state.key_linepos = Key_CopyLine(
          workline,
          key_lines[key_state.history_line],
        );
      }
      return;

    case K_INS:
      if (keydown[K_SHIFT]) { // Shift+Ins paste
        Key_PasteFromClipboard();
      } else if (!ctrl) { // Ctrl+Ins copies a mouse selection in Ironwail; there is none here
        key_state.key_insert ^= 1;
      }
      Con_ResetTabComplete();
      return;

    case 118: // 'v'
    case 86: // 'V'
      if (ctrl) { // Ctrl+V paste
        Key_PasteFromClipboard();
        return;
      }

      break;

    case 99: // 'c'
    case 67: // 'C'
      if (ctrl) { // Ctrl+C: abort the line -- S.A
        Con_Printf(Key_LineString(workline, 0) + "\n");
        workline[0] = 93; // ']'
        workline[1] = 0;
        key_state.key_linepos = 1;
        key_state.history_line = key_state.edit_line;
        Con_ResetTabComplete();
        return;
      }

      break;
  }

  // QuakeSpasm types from text input events, which Ctrl chords don't send
  if (ctrl) {
    return;
  }

  if (key < 32 || key > 126) {
    return; // non printable
  }

  Char_Console(key);
}

/**
 * QuakeSpasm: types a character at the cursor, pushing the rest of the line
 * right in insert mode or replacing the character under the cursor otherwise
 */
function Char_Console(key: number): void {
  if (key_state.key_linepos >= MAXCMDLINE - 1) {
    return;
  }

  const workline = key_lines[key_state.edit_line];
  const endpos = workline[key_state.key_linepos] === 0;

  Con_ResetTabComplete(); // johnfitz

  if (key_state.key_insert && !endpos) {
    // if inserting, move the text to the right
    workline[MAXCMDLINE - 2] = 0;
    const len = Key_LineLength(workline);
    workline.copyWithin(
      key_state.key_linepos + 1,
      key_state.key_linepos,
      len + 1,
    );
    workline[key_state.key_linepos] = key;
  } else {
    workline[key_state.key_linepos] = key;
    // null terminate if at the end
    if (endpos) {
      workline[key_state.key_linepos + 1] = 0;
    }
  }

  key_state.key_linepos++;
}

function Key_Message(key: number): void {
  if (key === K_ENTER) {
    if (key_state.team_message) {
      Cbuf_AddText('say_team "');
    } else {
      Cbuf_AddText('say "');
    }

    Cbuf_AddText(key_state.chat_buffer);
    Cbuf_AddText('"\n');

    key_state.key_dest = key_game;
    key_state.chat_buffer = "";
    return;
  }

  if (key === K_ESCAPE) {
    key_state.key_dest = key_game;
    key_state.chat_buffer = "";
    return;
  }

  if (key < 32 || key > 127) {
    return; // non printable
  }

  if (key === K_BACKSPACE) {
    if (key_state.chat_buffer.length) {
      key_state.chat_buffer = key_state.chat_buffer.substring(
        0,
        key_state.chat_buffer.length - 1,
      );
    }

    return;
  }

  if (key_state.chat_buffer.length === 31) {
    return; // all full
  }

  key_state.chat_buffer += String.fromCharCode(key);
}

export function Key_SetBinding(keynum: number, binding: string): void {
  if (keynum === -1) {
    return;
  }

  keybindings[keynum] = binding;
}

function Key_Unbind_f(): void {
  if (Cmd_Argc() !== 2) {
    Con_Printf("unbind <key> : remove commands from a key\n");
    return;
  }

  const b = Key_StringToKeynum(Cmd_Argv(1));
  if (b === -1) {
    Con_Printf('"' + Cmd_Argv(1) + "\" isn't a valid key\n");
    return;
  }

  Key_SetBinding(b, "");
}

function Key_Unbindall_f(): void {
  for (let i = 0; i < 256; i++) {
    if (keybindings[i]) {
      Key_SetBinding(i, "");
    }
  }
}

/** QuakeSpasm keys.c Key_Bindlist_f (johnfitz) */
function Key_Bindlist_f(): void {
  let count = 0;
  for (let i = 0; i < 256; i++) {
    const binding = keybindings[i];
    if (binding !== null && binding !== undefined && binding.length > 0) {
      Con_Printf('   %s "%s"\n', Key_KeynumToString(i), binding);
      count++;
    }
  }
  Con_Printf("%i bindings\n", count);
}

function Key_Bind_f(): void {
  const c = Cmd_Argc();

  if (c !== 2 && c !== 3) {
    Con_Printf("bind <key> [command] : attach a command to a key\n");
    return;
  }

  const b = Key_StringToKeynum(Cmd_Argv(1));
  if (b === -1) {
    Con_Printf('"' + Cmd_Argv(1) + "\" isn't a valid key\n");
    return;
  }

  if (c === 2) {
    if (keybindings[b]) {
      Con_Printf('"' + Cmd_Argv(1) + '" = "' + keybindings[b] + '"\n');
    } else {
      Con_Printf('"' + Cmd_Argv(1) + '" is not bound\n');
    }
    return;
  }

  // copy the rest of the command line
  let cmd = "";
  for (let i = 2; i < c; i++) {
    if (i > 2) {
      cmd += " ";
    }
    cmd += Cmd_Argv(i);
  }

  Key_SetBinding(b, cmd);
}

/** Writes lines containing "bind key value" */
export function Key_WriteBindings(): string {
  let result = "";
  for (let i = 0; i < 256; i++) {
    if (keybindings[i] && keybindings[i]!.length > 0) {
      result += 'bind "' + Key_KeynumToString(i) + '" "' + keybindings[i] +
        '"\n';
    }
  }

  return result;
}

export function Key_Init(): void {
  History_Init();
  Key_InitPaste();

  // init ascii characters in console mode
  for (let i = 32; i < 128; i++) {
    consolekeys[i] = true;
  }

  consolekeys[K_ENTER] = true;
  consolekeys[K_TAB] = true;
  consolekeys[K_LEFTARROW] = true;
  consolekeys[K_RIGHTARROW] = true;
  consolekeys[K_UPARROW] = true;
  consolekeys[K_DOWNARROW] = true;
  consolekeys[K_BACKSPACE] = true;
  consolekeys[K_CTRL] = true; // QuakeSpasm: Ctrl, Ins, Del, Home and End edit the line
  consolekeys[K_INS] = true;
  consolekeys[K_DEL] = true;
  consolekeys[K_HOME] = true;
  consolekeys[K_END] = true;
  consolekeys[K_PGUP] = true;
  consolekeys[K_PGDN] = true;
  consolekeys[K_SHIFT] = true;
  consolekeys[K_MWHEELUP] = true;
  consolekeys[K_MWHEELDOWN] = true;
  consolekeys[96] = false; // '`'
  consolekeys[126] = false; // '~'

  for (let i = 0; i < 256; i++) {
    keyshift[i] = i;
  }

  for (let i = 97; i <= 122; i++) { // 'a' to 'z'
    keyshift[i] = i - 32; // to uppercase
  }

  keyshift[49] = 33; // '1' -> '!'
  keyshift[50] = 64; // '2' -> '@'
  keyshift[51] = 35; // '3' -> '#'
  keyshift[52] = 36; // '4' -> '$'
  keyshift[53] = 37; // '5' -> '%'
  keyshift[54] = 94; // '6' -> '^'
  keyshift[55] = 38; // '7' -> '&'
  keyshift[56] = 42; // '8' -> '*'
  keyshift[57] = 40; // '9' -> '('
  keyshift[48] = 41; // '0' -> ')'
  keyshift[45] = 95; // '-' -> '_'
  keyshift[61] = 43; // '=' -> '+'
  keyshift[44] = 60; // ',' -> '<'
  keyshift[46] = 62; // '.' -> '>'
  keyshift[47] = 63; // '/' -> '?'
  keyshift[59] = 58; // ';' -> ':'
  keyshift[39] = 34; // '\'' -> '"'
  keyshift[91] = 123; // '[' -> '{'
  keyshift[93] = 125; // ']' -> '}'
  keyshift[96] = 126; // '`' -> '~'
  keyshift[92] = 124; // '\\' -> '|'

  menubound[K_ESCAPE] = true;
  for (let i = 0; i < 12; i++) {
    menubound[K_F1 + i] = true;
  }

  // register our functions
  Cmd_AddCommand("bind", Key_Bind_f);
  Cmd_AddCommand("unbind", Key_Unbind_f);
  Cmd_AddCommand("unbindall", Key_Unbindall_f);
  Cmd_AddCommand("bindlist", Key_Bindlist_f);
}

/**
 * Called by the system between frames for both key up and key down events
 * Should NOT be called during an interrupt!
 */
export function Key_Event(key: number, down: boolean): void {
  // Ironwail Key_EventWithKeycode: ignore stray key up events. Browsers
  // send key-ups for keys pressed before the page had focus (alt-tab back,
  // a click into the page), and IN_ClearAllStates sends one for every key.
  // Dropping them here keeps them from counting as the SCR_ModalMessage
  // keypress or sending "-command" for a button that was never pressed.
  if (!down && !keydown[key]) {
    return;
  }

  const wasdown = keydown[key];
  keydown[key] = down;

  if (!down) {
    key_repeats[key] = 0;
  }

  key_state.key_lastpress = key;
  key_state.key_count++;

  if (key_state.key_count <= 0) {
    // SCR_ModalMessage's wait loop
    if (key_modal_callback !== null) {
      // Only a fresh press moves or takes the choice: not a key-up,
      // not an autorepeat
      const press = down && wasdown === false;

      if (
        key_state.key_lastpress === 121 || key_state.key_lastpress === 110 ||
        key_state.key_lastpress === K_ESCAPE
      ) { // 'y', 'n'
        Key_EndModal(key_state.key_lastpress === 121);
      } else if (press && key === K_ENTER) {
        Key_EndModal(key_modal_yes);
      } else if (
        press && (key === K_LEFTARROW || key === K_RIGHTARROW ||
          key === K_UPARROW || key === K_DOWNARROW)
      ) {
        key_modal_yes = !key_modal_yes;
        key_state.key_count = -1;
      } else {
        key_state.key_count = -1;
      }
    }

    return; // just catching keys for Con_NotifyBox
  }

  // update auto-repeat status
  if (down) {
    key_repeats[key]++;
    if (key !== K_BACKSPACE && key !== K_PAUSE && key_repeats[key] > 1) {
      // QuakeSpasm lets keys repeat outside the game; here only the
      // console's own keys do, so held arrows and Delete repeat.
      // Menus let the arrow keys repeat, for scrolling through lists
      // (Ironwail M_Keydown; id ignored all repeats in menus)
      if (
        !(consolekeys[key] && Key_ConsoleActive()) &&
        !(key_state.key_dest === key_menu && M_KeyRepeats(key))
      ) {
        return; // ignore most autorepeats
      }
    }

    if (key >= 200 && !keybindings[key]) {
      Con_Printf(Key_KeynumToString(key) + " is unbound, hit F4 to set.\n");
    }
  }

  if (key === K_SHIFT) {
    key_state.shift_down = down;
  }

  // handle escape specially, so the user can never unbind it
  if (key === K_ESCAPE) {
    if (!down) {
      return;
    }

    switch (key_state.key_dest) {
      case key_message:
        Key_Message(key);
        break;
      case key_menu:
        M_Keydown(key);
        break;
      case key_game:
      case key_console:
        M_ToggleMenu_f();
        break;
      default:
        Sys_Error("Bad key_dest");
    }

    return;
  }

  // key up events only generate commands if the game key binding is
  // a button command (leading + sign). These will occur even in console mode,
  // to keep the character from continuing an action started before a console
  // switch. Button commands include the keynum as a parameter, so multiple
  // downs can be matched with ups
  if (!down) {
    const kb = keybindings[key];
    if (kb && kb.charAt(0) === "+") {
      Cbuf_AddText("-" + kb.substring(1) + " " + key + "\n");
    }

    if (keyshift[key] !== key) {
      const kb2 = keybindings[keyshift[key]];
      if (kb2 && kb2.charAt(0) === "+") {
        Cbuf_AddText("-" + kb2.substring(1) + " " + key + "\n");
      }
    }

    return;
  }

  // during demo playback, most keys bring up the main menu
  if (
    _cls.demoplayback && down && consolekeys[key] &&
    key_state.key_dest === key_game
  ) {
    M_ToggleMenu_f();
    return;
  }

  // if not a consolekey, send to the interpreter no matter what mode is
  if (
    (key_state.key_dest === key_menu && menubound[key]) ||
    (key_state.key_dest === key_console && !consolekeys[key]) ||
    (key_state.key_dest === key_game &&
      (!con_state.con_forcedup || !consolekeys[key]))
  ) {
    const kb = keybindings[key];
    if (kb) {
      if (kb.charAt(0) === "+") {
        // button commands add keynum as a parm
        Cbuf_AddText(kb + " " + key + "\n");
      } else {
        Cbuf_AddText(kb);
        Cbuf_AddText("\n");
      }
    }

    return;
  }

  if (!down) {
    return; // other systems only care about key down events
  }

  if (key_state.shift_down) {
    key = keyshift[key];
  }

  switch (key_state.key_dest) {
    case key_message:
      Key_Message(key);
      break;
    case key_menu:
      M_Keydown(key);
      break;
    case key_game:
    case key_console:
      Key_Console(key);
      break;
    default:
      Sys_Error("Bad key_dest");
  }
}

export function Key_ClearStates(): void {
  for (let i = 0; i < 256; i++) {
    keydown[i] = false;
    key_repeats[i] = 0;
  }
}

NET_RegisterPort({
  setKeyDestMenu: () => {
    key_state.key_dest = key_menu;
  },
});

INPUT_RegisterPort({
  keyEvent: Key_Event,
  keyClearStates: Key_ClearStates,
  keyModalActive: Key_ModalActive,
  getKeyDest: () => key_state.key_dest,
  getKeybindings: () => keybindings,
});

STORAGE_RegisterPort({
  getKeyDest: () => key_state.key_dest,
  keyWriteBindings: Key_WriteBindings,
});

/**
 * Interactive console line editor, command history ring with pluggable storage,
 * clipboard paste sanitization, and chat message prompt (`keyConsoleKey`,
 * `keyMessageKey`, `historyInit`, `pasteToConsole`). Edits `keyState`.
 *
 * Origin: WinQuake/keys.c; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import {
  K_BACKSPACE,
  K_DEL,
  K_DOWNARROW,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_HOME,
  K_INS,
  K_LEFTARROW,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PGDN,
  K_PGUP,
  K_RIGHTARROW,
  K_TAB,
  K_UPARROW,
  key_console,
  key_game,
} from "../../platform/key_codes.ts";
import { gameClientState } from "../../host/game_client.ts";
import {
  storageGetSetting,
  storageHasCustomSettings,
  storageSetSetting,
} from "../../platform/ports/storage_port.ts";
import { cbufAddText } from "../cmd.ts";
import {
  conPrintf,
  conResetTabComplete,
  conScroll,
  conScrollTop,
  conTabComplete,
} from "../console.ts";
import { conState } from "../console_state.ts";
import { keyState } from "./key_state.ts";
import { CMDLINES, keyLineString, MAXCMDLINE } from "./tables.ts";

/** Storage key used when persisting console command history in browser storage. */
export const HISTORY_STORAGE_KEY = "quake_history";

/**
 * Maximum character length of the in-game chat prompt. Deviation:
 * `WinQuake/keys.c` `Key_Message` stops at 31; this is `MAXCMDLINE - 1`, the
 * length the server's say keeps of a line, name included.
 */
const CHAT_BUFFER_MAX = 255;

/** Prompt character (`']'`) placed in column 0 of every console edit line. */
const CONSOLE_PROMPT_CHAR = 93;

/** Persistence adapter for command history (`localStorage`-shaped; a test fake or the default store). */
export interface KeyHistoryStorage {
  /** Reads the serialized history string for `key`, or `null` when absent. */
  getItem(key: string): string | null;
  /** Persists the serialized history string under `key`. */
  setItem(key: string, value: string): void;
}

/** Returns the NUL-terminated length of a `keyLines` row (`strlen` equivalent). */
function keyLineLength(line: ArrayLike<number>): number {
  let len = 0;
  while (len < MAXCMDLINE && line[len] !== 0) {
    len++;
  }
  return len;
}

/** Copies a NUL-terminated `keyLines` row into `dst` and returns the copied length. */
function keyCopyLine(dst: Uint8Array, src: ArrayLike<number>): number {
  const len = keyLineLength(src);
  for (let i = 0; i < len; i++) {
    dst[i] = src[i];
  }
  if (len < MAXCMDLINE) {
    dst[len] = 0;
  }
  return len;
}

/** Returns true when two NUL-terminated `keyLines` rows contain identical bytes. */
function keyLinesEqual(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): boolean {
  for (let i = 0; i < MAXCMDLINE; i++) {
    if (a[i] !== b[i]) return false;
    if (a[i] === 0) return true;
  }

  return true;
}

/** Returns true when ASCII code `c` separates words for `Ctrl+Arrow` navigation (QuakeSpasm). */
function keyIsWordSeparator(c: number): boolean {
  return c === 32 || c === 95 || c === 9 || c === 59; // ' ', '_', '\t', ';'
}

/**
 * The default history storage: the settings store, which is off under Deno
 * unless a custom `SettingsStore` is registered.
 */
export const defaultHistoryStorage: KeyHistoryStorage = {
  getItem(key: string): string | null {
    // Deno has a built-in localStorage: servers and tests must not persist
    // history on disk unless a custom SettingsStore is registered.
    if (storageHasCustomSettings() === false && typeof Deno !== "undefined") {
      return null;
    }
    return storageGetSetting(key);
  },
  setItem(key: string, value: string): void {
    if (storageHasCustomSettings() === false && typeof Deno !== "undefined") {
      return;
    }
    storageSetSetting(key, value);
  },
};

// QuakeSpasm's static "current" in Key_Console: the line being typed before
// Up recalled history, restored by Down.
const currentLine: Uint8Array = new Uint8Array(MAXCMDLINE);
// Pre-allocated scratch buffer for pasteToConsole.
const pasteScratch: Uint8Array = new Uint8Array(MAXCMDLINE);
// null disables persistence.
let historyStorage: KeyHistoryStorage | null = defaultHistoryStorage;

/**
 * Replaces the command history storage backend. Pass a fake store in tests,
 * or `null` to disable persistence.
 */
export function keySetHistoryStorage(storage: KeyHistoryStorage | null): void {
  historyStorage = storage;
}

/** Returns true when console key editing is currently active. */
export function keyIsConsoleActive(): boolean {
  return keyState.keyDest === key_console ||
    (keyState.keyDest === key_game && conState.conForcedUp);
}

/** Forces an update when disconnected, because the command may take time. */
function onSubmit(): void {
  if (keyState.cls.state === 0) {
    const client = gameClientState.client;
    if (client !== null) client.updateScreen();
  }
}

/**
 * Scrolls console backscroll (`top === true` for `Ctrl+Home`, else relative
 * `conScroll(lines)`) under the console's own canvas scale (`scr_conscale`).
 */
function scrollConsole(lines: number, top: boolean): void {
  const setScale = keyState.setCanvasScale;
  if (setScale !== null) setScale(keyState.scrConscale.value);
  try {
    if (top) {
      conScrollTop();
    } else {
      conScroll(lines);
    }
  } finally {
    if (setScale !== null) setScale(0);
  }
}

/** Structural subset of a paste event's target. */
interface KeyPasteEvent {
  readonly target?: {
    readonly isContentEditable?: boolean;
    readonly tagName?: string;
  } | null;
  readonly clipboardData?: { getData(format: string): string } | null;
  preventDefault(): void;
}

/** Structural document surface for registering the paste listener. */
interface KeyPasteDocument {
  addEventListener(
    type: "paste",
    listener: (event: KeyPasteEvent) => void,
  ): void;
}

/** Structural `globalThis` view for DOM-lib-free paste and clipboard lookup. */
interface GlobalClipboardHost {
  document?: unknown;
  navigator?: unknown;
}

function getPasteDocument(): KeyPasteDocument | null {
  const doc = (globalThis as GlobalClipboardHost).document;
  if (typeof doc !== "object" || doc === null) return null;
  const candidate = doc as { addEventListener?: unknown };
  if (typeof candidate.addEventListener !== "function") return null;
  return doc as KeyPasteDocument;
}

function getClipboard(): { readText(): Promise<string> } | null {
  const nav = (globalThis as GlobalClipboardHost).navigator;
  if (typeof nav !== "object" || nav === null) return null;
  const clipboard = (nav as { clipboard?: unknown }).clipboard;
  if (typeof clipboard !== "object" || clipboard === null) return null;
  const candidate = clipboard as { readText?: unknown };
  if (typeof candidate.readText !== "function") return null;
  return clipboard as { readText(): Promise<string> };
}

/**
 * Handles a paste event from the document when the console is active and focus
 * is not inside an editable text field.
 */
function handlePasteEvent(event: KeyPasteEvent): void {
  if (!keyIsConsoleActive()) return;

  // Text fields (e.g. the touch keyboard's input) take their own pastes.
  const target = event.target;
  if (
    target !== null && target !== undefined &&
    (target.isContentEditable === true || target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA")
  ) {
    return;
  }

  const data = event.clipboardData;
  if (data === null || data === undefined) return;

  keyState.pasteEvents++;
  event.preventDefault();
  pasteToConsole(data.getData("text/plain"));
}

/** Registers the paste listener on the active document once per document instance. */
export function keyInitPaste(): void {
  const doc = getPasteDocument();
  if (doc === null || keyState.pasteDocument === doc) return;

  keyState.pasteDocument = doc;
  doc.addEventListener("paste", handlePasteEvent);
}

/**
 * Schedules a fallback asynchronous clipboard read after `Ctrl+V` or
 * `Shift+Ins`, skipped if a browser paste event already delivered the text.
 */
function pasteFromClipboard(): void {
  const events = keyState.pasteEvents;
  setTimeout(() => {
    if (keyState.pasteEvents !== events) return; // the paste event brought it

    const clipboard = getClipboard();
    if (clipboard === null) return;

    let request: Promise<string>;
    try {
      request = clipboard.readText();
    } catch {
      return;
    }

    Promise.resolve(request).then((text) => {
      if (keyState.pasteEvents !== events || !keyIsConsoleActive()) return;
      pasteToConsole(text);
    }, () => {}); // permission denied: paste nothing
  }, 0);
}

function readHistoryText(): string | null {
  if (historyStorage === null) return null;
  try {
    return historyStorage.getItem(HISTORY_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeHistoryText(text: string): void {
  if (historyStorage === null) return;
  try {
    historyStorage.setItem(HISTORY_STORAGE_KEY, text);
  } catch {
    // storage full or blocked: the history just isn't kept
  }
}

function findWordBoundary(dir: number): number {
  const workline = keyState.keyLines[keyState.editLine];
  const len = keyLineLength(workline);
  let pos = keyState.keyLinePos;

  if (dir < 0) {
    while (pos > 1 && keyIsWordSeparator(workline[pos - 1])) {
      pos--;
    }
    while (pos > 1 && !keyIsWordSeparator(workline[pos - 1])) {
      pos--;
    }
  } else {
    while (pos < len && !keyIsWordSeparator(workline[pos])) {
      pos++;
    }
    while (pos < len && keyIsWordSeparator(workline[pos])) {
      pos++;
    }
  }

  return pos;
}

/**
 * Resets all console line slots and reloads saved command history from
 * storage (`QuakeSpasm Quake/keys.c` `History_Init`).
 */
export function historyInit(): void {
  for (let i = 0; i < CMDLINES; i++) {
    keyState.keyLines[i][0] = CONSOLE_PROMPT_CHAR;
    keyState.keyLines[i][1] = 0;
  }

  keyState.keyLinePos = 1;
  keyState.editLine = 0;
  keyState.historyLine = 0;
  currentLine[0] = CONSOLE_PROMPT_CHAR;
  currentLine[1] = 0;

  const text = readHistoryText();
  if (typeof text !== "string") {
    return;
  }

  // One command per line; the last slot is left for the edit line.
  const lines = text.split(/[\r\n]+/);
  for (
    let l = 0;
    l < lines.length && keyState.editLine < CMDLINES - 1;
    l++
  ) {
    const src = lines[l];
    const line = keyState.keyLines[keyState.editLine];
    let i = 1;
    for (let j = 0; j < src.length && i < MAXCMDLINE - 1; j++) {
      const c = src.charCodeAt(j);
      if (c >= 32 && c <= 126) {
        line[i++] = c;
      }
    }

    line[i] = 0;
    if (i > 1) {
      keyState.editLine++;
    }
  }

  keyState.historyLine = keyState.editLine;
  keyState.keyLines[keyState.editLine][0] = CONSOLE_PROMPT_CHAR;
  keyState.keyLines[keyState.editLine][1] = 0;
}

/**
 * Serializes non-empty history lines in chronological order to storage
 * (`QuakeSpasm Quake/keys.c` `History_Shutdown`). Deliberately skips empty
 * rows instead of stopping at the first empty line so commands entered after
 * a blank Enter are retained.
 */
function historyShutdown(): void {
  let text = "";
  for (
    let i = (keyState.editLine + 1) & (CMDLINES - 1);
    i !== keyState.editLine;
    i = (i + 1) & (CMDLINES - 1)
  ) {
    if (keyState.keyLines[i][1] !== 0) {
      text += keyLineString(keyState.keyLines[i], 1) + "\n";
    }
  }

  writeHistoryText(text);
}

/**
 * Inserts `text` at the console cursor up to the first line break (`\n`,
 * `\r`, `\b`), capped to `MAXCMDLINE - 1`. Tabs become spaces and non-ASCII
 * or control characters outside `32..126` are dropped (QuakeSpasm deviation).
 */
export function pasteToConsole(text: string): void {
  if (keyState.keyLinePos === MAXCMDLINE - 1) {
    return;
  }

  if (typeof text !== "string") {
    return;
  }

  const maxInsert = MAXCMDLINE - 1 - keyState.keyLinePos;
  let inslen = 0;
  for (let i = 0; i < text.length && inslen < maxInsert; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13 || c === 8) { // '\n', '\r', '\b'
      break;
    }
    if (c === 9) {
      pasteScratch[inslen++] = 32; // ' '
    } else if (c >= 32 && c <= 126) {
      pasteScratch[inslen++] = c;
    }
  }

  if (inslen <= 0) {
    return;
  }

  const workline = keyState.keyLines[keyState.editLine];
  let mvlen = keyLineLength(workline) - keyState.keyLinePos;
  if (mvlen + inslen + keyState.keyLinePos > MAXCMDLINE - 1) {
    mvlen = MAXCMDLINE - 1 - keyState.keyLinePos - inslen;
    if (mvlen < 0) mvlen = 0;
  }

  if (mvlen !== 0) {
    workline.copyWithin(
      keyState.keyLinePos + inslen,
      keyState.keyLinePos,
      keyState.keyLinePos + mvlen,
    );
  }
  for (let i = 0; i < inslen; i++) {
    workline[keyState.keyLinePos + i] = pasteScratch[i];
  }
  workline[keyState.keyLinePos + inslen + mvlen] = 0;
  keyState.keyLinePos += inslen;

  conResetTabComplete();
}

/**
 * Handles interactive console editing, history navigation, and scrollback
 * keys (`QuakeSpasm Quake/keys.c` `Key_Console` — johnfitz revision).
 */
export function keyConsoleKey(
  key: number,
  ctrl: boolean,
  shift: boolean,
): void {
  const workline = keyState.keyLines[keyState.editLine];

  switch (key) {
    case K_ENTER: {
      conResetTabComplete();
      cbufAddText(keyLineString(workline, 1)); // skip the prompt
      cbufAddText("\n");
      conPrintf(keyLineString(workline, 0) + "\n");

      // Skip storing consecutive identical lines in history.
      if (
        !keyLinesEqual(
          workline,
          keyState.keyLines[(keyState.editLine - 1) & (CMDLINES - 1)],
        )
      ) {
        keyState.editLine = (keyState.editLine + 1) & (CMDLINES - 1);
      }

      keyState.historyLine = keyState.editLine;
      keyState.keyLines[keyState.editLine][0] = CONSOLE_PROMPT_CHAR;
      keyState.keyLines[keyState.editLine][1] = 0; // johnfitz -- clear recycled slot
      keyState.keyLinePos = 1;
      historyShutdown();

      onSubmit();
      return;
    }

    case K_TAB:
      conTabComplete();
      return;

    case K_BACKSPACE:
      conResetTabComplete();
      if (keyState.keyLinePos > 1) {
        const numchars = ctrl ? keyState.keyLinePos - findWordBoundary(-1) : 1;
        const len = keyLineLength(workline);
        workline.copyWithin(
          keyState.keyLinePos - numchars,
          keyState.keyLinePos,
          len + 1,
        );
        keyState.keyLinePos -= numchars;
      }
      return;

    case K_DEL:
      conResetTabComplete();
      if (workline[keyState.keyLinePos] !== 0) {
        const numchars = ctrl ? findWordBoundary(1) - keyState.keyLinePos : 1;
        const len = keyLineLength(workline);
        workline.copyWithin(
          keyState.keyLinePos,
          keyState.keyLinePos + numchars,
          len + 1,
        );
      }
      return;

    case K_HOME:
      if (ctrl) {
        scrollConsole(0, true);
      } else {
        keyState.keyLinePos = 1;
      }
      conResetTabComplete();
      return;

    case K_END:
      if (ctrl) {
        conState.conBackscroll = 0;
      } else {
        keyState.keyLinePos = keyLineLength(workline);
      }
      conResetTabComplete();
      return;

    case K_PGUP:
    case K_MWHEELUP:
      scrollConsole(
        ctrl ? (conState.conVisLines >> 3) - 4 : 2,
        false,
      );
      return;

    case K_PGDN:
    case K_MWHEELDOWN:
      scrollConsole(
        ctrl ? -((conState.conVisLines >> 3) - 4) : -2,
        false,
      );
      return;

    case K_LEFTARROW:
      if (keyState.keyLinePos > 1) {
        if (ctrl) {
          keyState.keyLinePos = findWordBoundary(-1);
        } else {
          keyState.keyLinePos--;
        }
        conResetTabComplete();
      }
      return;

    case K_RIGHTARROW: {
      const len = keyLineLength(workline);
      if (len === keyState.keyLinePos) {
        // At end of line, copy next character from the previous command.
        const prev = keyState.keyLines[
          (keyState.editLine + (CMDLINES - 1)) & (CMDLINES - 1)
        ];
        if (keyLineLength(prev) <= keyState.keyLinePos) {
          return;
        }
        workline[keyState.keyLinePos] = prev[keyState.keyLinePos];
        workline[keyState.keyLinePos + 1] = 0;
        keyState.keyLinePos++;
      } else {
        if (ctrl) {
          keyState.keyLinePos = findWordBoundary(1);
        } else {
          keyState.keyLinePos++;
        }
      }
      conResetTabComplete();
      return;
    }

    case K_UPARROW: {
      if (keyState.historyLine === keyState.editLine) {
        keyCopyLine(currentLine, workline);
      }

      const historyLineLast = keyState.historyLine;
      do {
        keyState.historyLine = (keyState.historyLine - 1) &
          (CMDLINES - 1);
      } while (
        keyState.historyLine !== keyState.editLine &&
        keyState.keyLines[keyState.historyLine][1] === 0
      );

      if (keyState.historyLine === keyState.editLine) {
        keyState.historyLine = historyLineLast;
        return;
      }

      conResetTabComplete();
      keyState.keyLinePos = keyCopyLine(
        workline,
        keyState.keyLines[keyState.historyLine],
      );
      return;
    }

    case K_DOWNARROW:
      if (keyState.historyLine === keyState.editLine) {
        return;
      }

      conResetTabComplete();

      do {
        keyState.historyLine = (keyState.historyLine + 1) &
          (CMDLINES - 1);
      } while (
        keyState.historyLine !== keyState.editLine &&
        keyState.keyLines[keyState.historyLine][1] === 0
      );

      // Vanilla only reset the prompt here; QuakeSpasm restores what was being typed.
      if (keyState.historyLine === keyState.editLine) {
        keyState.keyLinePos = keyCopyLine(workline, currentLine);
      } else {
        keyState.keyLinePos = keyCopyLine(
          workline,
          keyState.keyLines[keyState.historyLine],
        );
      }
      return;

    case K_INS:
      if (shift) { // Shift+Ins paste
        pasteFromClipboard();
      } else if (!ctrl) {
        keyState.keyInsert ^= 1;
      }
      conResetTabComplete();
      return;

    case 118: // 'v'
    case 86: // 'V'
      if (ctrl) { // Ctrl+V paste
        pasteFromClipboard();
        return;
      }
      break;

    case 99: // 'c'
    case 67: // 'C'
      if (ctrl) { // Ctrl+C: abort the line -- S.A
        conPrintf(keyLineString(workline, 0) + "\n");
        workline[0] = CONSOLE_PROMPT_CHAR;
        workline[1] = 0;
        keyState.keyLinePos = 1;
        keyState.historyLine = keyState.editLine;
        conResetTabComplete();
        return;
      }
      break;
  }

  // QuakeSpasm types from text input events, which Ctrl chords do not send.
  if (ctrl) {
    return;
  }

  if (key < 32 || key > 126) {
    return; // non-printable
  }

  keyConsoleChar(key);
}

/**
 * Inserts or overwrites a single printable ASCII character at the console
 * cursor (`QuakeSpasm Quake/keys.c` `Char_Console`).
 */
function keyConsoleChar(key: number): void {
  if (keyState.keyLinePos >= MAXCMDLINE - 1) {
    return;
  }

  const workline = keyState.keyLines[keyState.editLine];
  const atEnd = workline[keyState.keyLinePos] === 0;

  conResetTabComplete(); // johnfitz

  if (keyState.keyInsert !== 0 && !atEnd) {
    // Shift text right to make room for the inserted byte.
    workline[MAXCMDLINE - 2] = 0;
    const len = keyLineLength(workline);
    workline.copyWithin(
      keyState.keyLinePos + 1,
      keyState.keyLinePos,
      len + 1,
    );
    workline[keyState.keyLinePos] = key;
  } else {
    workline[keyState.keyLinePos] = key;
    if (atEnd) {
      workline[keyState.keyLinePos + 1] = 0;
    }
  }

  keyState.keyLinePos++;
}

/**
 * Handles key input while composing a chat message (`WinQuake/keys.c`
 * `Key_Message`). Accepts `32..127` inclusive so `127` (`K_BACKSPACE`) edits
 * the message buffer.
 */
export function keyMessageKey(key: number): void {
  if (key === K_ENTER) {
    if (keyState.teamMessage) {
      cbufAddText('say_team "');
    } else {
      cbufAddText('say "');
    }

    cbufAddText(keyState.chatBuffer);
    cbufAddText('"\n');

    keyState.keyDest = key_game;
    keyState.chatBuffer = "";
    return;
  }

  if (key === K_ESCAPE) {
    keyState.keyDest = key_game;
    keyState.chatBuffer = "";
    return;
  }

  if (key < 32 || key > 127) {
    return; // non-printable (127 = K_BACKSPACE is allowed)
  }

  if (key === K_BACKSPACE) {
    if (keyState.chatBuffer.length > 0) {
      keyState.chatBuffer = keyState.chatBuffer.substring(
        0,
        keyState.chatBuffer.length - 1,
      );
    }
    return;
  }

  keyMessageChar(key);
}

/** Appends a single printable ASCII character to `chatBuffer` up to `CHAT_BUFFER_MAX` chars. */
function keyMessageChar(key: number): void {
  if (key < 32 || key > 126) {
    return;
  }

  if (keyState.chatBuffer.length === CHAT_BUFFER_MAX) {
    return; // all full
  }

  keyState.chatBuffer += String.fromCharCode(key);
}

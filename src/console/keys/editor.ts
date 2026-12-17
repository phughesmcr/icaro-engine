/**
 * Interactive console line editor, command history ring with pluggable storage,
 * clipboard paste sanitization, and chat message prompt (`handleConsoleKey`,
 * `handleConsoleChar`, `handleMessageKey`, `historyInit`, `historyShutdown`,
 * `pasteToConsole`). Operates strictly on injected state and callbacks with
 * zero ambient singleton imports.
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
  key_game,
} from "../../platform/key_codes.ts";
import type { KeyState } from "./key_state.ts";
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

/** Persistence store for command history (`localStorage` or a test fake). */
export interface KeyHistoryStorage {
  /** Reads the serialized history string for `key`, or `null` when absent. */
  getItem(key: string): string | null;
  /** Persists the serialized history string under `key`. */
  setItem(key: string, value: string): void;
}

/** Default persistence adapter used when no override `KeyHistoryStorage` is set. */
export interface KeyHistoryDefaultStore {
  /** Reads persisted command history text, or `null` when unavailable. */
  read(): string | null;
  /** Writes persisted command history text. */
  write(text: string): void;
}

/** Construction options for `KeyEditor`. */
interface KeyEditorOptions {
  /** Shared key and line-edit state mutated by the editor. */
  state: KeyState;
  /** `CMDLINES × MAXCMDLINE` console line ring buffer. */
  lines: Uint8Array[];
  /** Appends submitted commands or chat lines to the command buffer. */
  cbufAddText?: (text: string) => void;
  /** Echoes submitted console lines to the scrollback buffer. */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Triggers console tab completion on `K_TAB`. */
  tabComplete?: () => void;
  /** Resets any active tab-completion cycle after edits or cursor movement. */
  resetTabComplete?: () => void;
  /** Scrolls the console buffer (`top === true` jumps to the top on `Ctrl+Home`). */
  scrollConsole?: (lines: number, top: boolean) => void;
  /** Resets console backscroll to `0` (`Ctrl+End`). */
  resetBackscroll?: () => void;
  /** Returns `conVisLines` in 2D pixels for `Ctrl+PgUp` / `Ctrl+PgDn` page jumps. */
  getConsoleVislines?: () => number;
  /** Invoked on `K_ENTER` so the host can flush the screen when disconnected. */
  onSubmit?: () => void;
  /** Requests an asynchronous clipboard read on `Ctrl+V` / `Shift+Ins`. */
  requestClipboardPaste?: () => void;
  /** Default history store used when `setHistoryStorage(undefined)` is active. */
  defaultHistoryStore?: KeyHistoryDefaultStore;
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
 * Interactive console line editor, command history ring, paste sanitizer, and
 * chat prompt handler (`WinQuake/keys.c`, `QuakeSpasm Quake/keys.c`).
 */
export class KeyEditor {
  readonly #state: KeyState;
  readonly #lines: Uint8Array[];
  readonly #cbufAddText: (text: string) => void;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #tabComplete: () => void;
  readonly #resetTabComplete: () => void;
  readonly #scrollConsole: (lines: number, top: boolean) => void;
  readonly #resetBackscroll: () => void;
  readonly #getConsoleVislines: () => number;
  readonly #onSubmit: () => void;
  readonly #requestClipboardPaste: () => void;
  readonly #defaultHistoryStore: KeyHistoryDefaultStore | null;

  // QuakeSpasm's static "current" in Key_Console: the line being typed before
  // Up recalled history, restored by Down.
  readonly #currentLine: Uint8Array = new Uint8Array(MAXCMDLINE);
  // Pre-allocated scratch buffer for pasteToConsole (Golden Rule #4).
  readonly #pasteScratch: Uint8Array = new Uint8Array(MAXCMDLINE);
  // undefined selects the default store; null disables persistence.
  #historyStorage: KeyHistoryStorage | null | undefined = undefined;

  /** Creates a `KeyEditor` wired to the provided state, line ring, and hooks. */
  constructor(options: KeyEditorOptions) {
    this.#state = options.state;
    this.#lines = options.lines;
    this.#cbufAddText = options.cbufAddText ?? (() => {});
    this.#printf = options.printf ?? (() => {});
    this.#tabComplete = options.tabComplete ?? (() => {});
    this.#resetTabComplete = options.resetTabComplete ?? (() => {});
    this.#scrollConsole = options.scrollConsole ?? (() => {});
    this.#resetBackscroll = options.resetBackscroll ?? (() => {});
    this.#getConsoleVislines = options.getConsoleVislines ?? (() => 0);
    this.#onSubmit = options.onSubmit ?? (() => {});
    this.#requestClipboardPaste = options.requestClipboardPaste ?? (() => {});
    this.#defaultHistoryStore = options.defaultHistoryStore ?? null;
  }

  /**
   * Overrides the command history storage backend. Pass a fake store in tests,
   * `null` to disable persistence, or `undefined` to restore the default store.
   */
  setHistoryStorage(storage: KeyHistoryStorage | null | undefined): void {
    this.#historyStorage = storage;
  }

  #readHistoryText(): string | null {
    if (this.#historyStorage !== undefined) {
      if (this.#historyStorage === null) return null;
      try {
        return this.#historyStorage.getItem(HISTORY_STORAGE_KEY);
      } catch {
        return null;
      }
    }

    if (this.#defaultHistoryStore === null) return null;
    return this.#defaultHistoryStore.read();
  }

  #writeHistoryText(text: string): void {
    if (this.#historyStorage !== undefined) {
      if (this.#historyStorage === null) return;
      try {
        this.#historyStorage.setItem(HISTORY_STORAGE_KEY, text);
      } catch {
        // storage full or blocked: the history just isn't kept
      }
      return;
    }

    if (this.#defaultHistoryStore === null) return;
    this.#defaultHistoryStore.write(text);
  }

  #findWordBoundary(dir: number): number {
    const workline = this.#lines[this.#state.editLine];
    const len = keyLineLength(workline);
    let pos = this.#state.keyLinePos;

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
  historyInit(): void {
    for (let i = 0; i < CMDLINES; i++) {
      this.#lines[i][0] = CONSOLE_PROMPT_CHAR;
      this.#lines[i][1] = 0;
    }

    this.#state.keyLinePos = 1;
    this.#state.editLine = 0;
    this.#state.historyLine = 0;
    this.#currentLine[0] = CONSOLE_PROMPT_CHAR;
    this.#currentLine[1] = 0;

    const text = this.#readHistoryText();
    if (typeof text !== "string") {
      return;
    }

    // One command per line; the last slot is left for the edit line.
    const lines = text.split(/[\r\n]+/);
    for (
      let l = 0;
      l < lines.length && this.#state.editLine < CMDLINES - 1;
      l++
    ) {
      const src = lines[l];
      const line = this.#lines[this.#state.editLine];
      let i = 1;
      for (let j = 0; j < src.length && i < MAXCMDLINE - 1; j++) {
        const c = src.charCodeAt(j);
        if (c >= 32 && c <= 126) {
          line[i++] = c;
        }
      }

      line[i] = 0;
      if (i > 1) {
        this.#state.editLine++;
      }
    }

    this.#state.historyLine = this.#state.editLine;
    this.#lines[this.#state.editLine][0] = CONSOLE_PROMPT_CHAR;
    this.#lines[this.#state.editLine][1] = 0;
  }

  /**
   * Serializes non-empty history lines in chronological order to storage
   * (`QuakeSpasm Quake/keys.c` `History_Shutdown`). Deliberately skips empty
   * rows instead of stopping at the first empty line so commands entered after
   * a blank Enter are retained.
   */
  historyShutdown(): void {
    let text = "";
    for (
      let i = (this.#state.editLine + 1) & (CMDLINES - 1);
      i !== this.#state.editLine;
      i = (i + 1) & (CMDLINES - 1)
    ) {
      if (this.#lines[i][1] !== 0) {
        text += keyLineString(this.#lines[i], 1) + "\n";
      }
    }

    this.#writeHistoryText(text);
  }

  /**
   * Inserts `text` at the console cursor up to the first line break (`\n`,
   * `\r`, `\b`), capped to `MAXCMDLINE - 1`. Tabs become spaces and non-ASCII
   * or control characters outside `32..126` are dropped (QuakeSpasm deviation).
   */
  pasteToConsole(text: string): void {
    if (this.#state.keyLinePos === MAXCMDLINE - 1) {
      return;
    }

    if (typeof text !== "string") {
      return;
    }

    const maxInsert = MAXCMDLINE - 1 - this.#state.keyLinePos;
    let inslen = 0;
    for (let i = 0; i < text.length && inslen < maxInsert; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || c === 13 || c === 8) { // '\n', '\r', '\b'
        break;
      }
      if (c === 9) {
        this.#pasteScratch[inslen++] = 32; // ' '
      } else if (c >= 32 && c <= 126) {
        this.#pasteScratch[inslen++] = c;
      }
    }

    if (inslen <= 0) {
      return;
    }

    const workline = this.#lines[this.#state.editLine];
    let mvlen = keyLineLength(workline) - this.#state.keyLinePos;
    if (mvlen + inslen + this.#state.keyLinePos > MAXCMDLINE - 1) {
      mvlen = MAXCMDLINE - 1 - this.#state.keyLinePos - inslen;
      if (mvlen < 0) mvlen = 0;
    }

    if (mvlen !== 0) {
      workline.copyWithin(
        this.#state.keyLinePos + inslen,
        this.#state.keyLinePos,
        this.#state.keyLinePos + mvlen,
      );
    }
    for (let i = 0; i < inslen; i++) {
      workline[this.#state.keyLinePos + i] = this.#pasteScratch[i];
    }
    workline[this.#state.keyLinePos + inslen + mvlen] = 0;
    this.#state.keyLinePos += inslen;

    this.#resetTabComplete();
  }

  /**
   * Handles interactive console editing, history navigation, and scrollback
   * keys (`QuakeSpasm Quake/keys.c` `Key_Console` — johnfitz revision).
   */
  handleConsoleKey(key: number, ctrl: boolean, shift: boolean): void {
    const workline = this.#lines[this.#state.editLine];

    switch (key) {
      case K_ENTER: {
        this.#resetTabComplete();
        this.#cbufAddText(keyLineString(workline, 1)); // skip the prompt
        this.#cbufAddText("\n");
        this.#printf(keyLineString(workline, 0) + "\n");

        // Skip storing consecutive identical lines in history.
        if (
          !keyLinesEqual(
            workline,
            this.#lines[(this.#state.editLine - 1) & (CMDLINES - 1)],
          )
        ) {
          this.#state.editLine = (this.#state.editLine + 1) & (CMDLINES - 1);
        }

        this.#state.historyLine = this.#state.editLine;
        this.#lines[this.#state.editLine][0] = CONSOLE_PROMPT_CHAR;
        this.#lines[this.#state.editLine][1] = 0; // johnfitz -- clear recycled slot
        this.#state.keyLinePos = 1;
        this.historyShutdown();

        this.#onSubmit();
        return;
      }

      case K_TAB:
        this.#tabComplete();
        return;

      case K_BACKSPACE:
        this.#resetTabComplete();
        if (this.#state.keyLinePos > 1) {
          const numchars = ctrl ?
            this.#state.keyLinePos - this.#findWordBoundary(-1) :
            1;
          const len = keyLineLength(workline);
          workline.copyWithin(
            this.#state.keyLinePos - numchars,
            this.#state.keyLinePos,
            len + 1,
          );
          this.#state.keyLinePos -= numchars;
        }
        return;

      case K_DEL:
        this.#resetTabComplete();
        if (workline[this.#state.keyLinePos] !== 0) {
          const numchars = ctrl ?
            this.#findWordBoundary(1) - this.#state.keyLinePos :
            1;
          const len = keyLineLength(workline);
          workline.copyWithin(
            this.#state.keyLinePos,
            this.#state.keyLinePos + numchars,
            len + 1,
          );
        }
        return;

      case K_HOME:
        if (ctrl) {
          this.#scrollConsole(0, true);
        } else {
          this.#state.keyLinePos = 1;
        }
        this.#resetTabComplete();
        return;

      case K_END:
        if (ctrl) {
          this.#resetBackscroll();
        } else {
          this.#state.keyLinePos = keyLineLength(workline);
        }
        this.#resetTabComplete();
        return;

      case K_PGUP:
      case K_MWHEELUP:
        this.#scrollConsole(
          ctrl ? (this.#getConsoleVislines() >> 3) - 4 : 2,
          false,
        );
        return;

      case K_PGDN:
      case K_MWHEELDOWN:
        this.#scrollConsole(
          ctrl ? -((this.#getConsoleVislines() >> 3) - 4) : -2,
          false,
        );
        return;

      case K_LEFTARROW:
        if (this.#state.keyLinePos > 1) {
          if (ctrl) {
            this.#state.keyLinePos = this.#findWordBoundary(-1);
          } else {
            this.#state.keyLinePos--;
          }
          this.#resetTabComplete();
        }
        return;

      case K_RIGHTARROW: {
        const len = keyLineLength(workline);
        if (len === this.#state.keyLinePos) {
          // At end of line, copy next character from the previous command.
          const prev = this.#lines[
            (this.#state.editLine + (CMDLINES - 1)) & (CMDLINES - 1)
          ];
          if (keyLineLength(prev) <= this.#state.keyLinePos) {
            return;
          }
          workline[this.#state.keyLinePos] = prev[this.#state.keyLinePos];
          workline[this.#state.keyLinePos + 1] = 0;
          this.#state.keyLinePos++;
        } else {
          if (ctrl) {
            this.#state.keyLinePos = this.#findWordBoundary(1);
          } else {
            this.#state.keyLinePos++;
          }
        }
        this.#resetTabComplete();
        return;
      }

      case K_UPARROW: {
        if (this.#state.historyLine === this.#state.editLine) {
          keyCopyLine(this.#currentLine, workline);
        }

        const historyLineLast = this.#state.historyLine;
        do {
          this.#state.historyLine = (this.#state.historyLine - 1) &
            (CMDLINES - 1);
        } while (
          this.#state.historyLine !== this.#state.editLine &&
          this.#lines[this.#state.historyLine][1] === 0
        );

        if (this.#state.historyLine === this.#state.editLine) {
          this.#state.historyLine = historyLineLast;
          return;
        }

        this.#resetTabComplete();
        this.#state.keyLinePos = keyCopyLine(
          workline,
          this.#lines[this.#state.historyLine],
        );
        return;
      }

      case K_DOWNARROW:
        if (this.#state.historyLine === this.#state.editLine) {
          return;
        }

        this.#resetTabComplete();

        do {
          this.#state.historyLine = (this.#state.historyLine + 1) &
            (CMDLINES - 1);
        } while (
          this.#state.historyLine !== this.#state.editLine &&
          this.#lines[this.#state.historyLine][1] === 0
        );

        // Vanilla only reset the prompt here; QuakeSpasm restores what was being typed.
        if (this.#state.historyLine === this.#state.editLine) {
          this.#state.keyLinePos = keyCopyLine(workline, this.#currentLine);
        } else {
          this.#state.keyLinePos = keyCopyLine(
            workline,
            this.#lines[this.#state.historyLine],
          );
        }
        return;

      case K_INS:
        if (shift) { // Shift+Ins paste
          this.#requestClipboardPaste();
        } else if (!ctrl) {
          this.#state.keyInsert ^= 1;
        }
        this.#resetTabComplete();
        return;

      case 118: // 'v'
      case 86: // 'V'
        if (ctrl) { // Ctrl+V paste
          this.#requestClipboardPaste();
          return;
        }
        break;

      case 99: // 'c'
      case 67: // 'C'
        if (ctrl) { // Ctrl+C: abort the line -- S.A
          this.#printf(keyLineString(workline, 0) + "\n");
          workline[0] = CONSOLE_PROMPT_CHAR;
          workline[1] = 0;
          this.#state.keyLinePos = 1;
          this.#state.historyLine = this.#state.editLine;
          this.#resetTabComplete();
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

    this.handleConsoleChar(key);
  }

  /**
   * Inserts or overwrites a single printable ASCII character at the console
   * cursor (`QuakeSpasm Quake/keys.c` `Char_Console`).
   */
  handleConsoleChar(key: number): void {
    if (this.#state.keyLinePos >= MAXCMDLINE - 1) {
      return;
    }

    const workline = this.#lines[this.#state.editLine];
    const atEnd = workline[this.#state.keyLinePos] === 0;

    this.#resetTabComplete(); // johnfitz

    if (this.#state.keyInsert !== 0 && !atEnd) {
      // Shift text right to make room for the inserted byte.
      workline[MAXCMDLINE - 2] = 0;
      const len = keyLineLength(workline);
      workline.copyWithin(
        this.#state.keyLinePos + 1,
        this.#state.keyLinePos,
        len + 1,
      );
      workline[this.#state.keyLinePos] = key;
    } else {
      workline[this.#state.keyLinePos] = key;
      if (atEnd) {
        workline[this.#state.keyLinePos + 1] = 0;
      }
    }

    this.#state.keyLinePos++;
  }

  /**
   * Handles key input while composing a chat message (`WinQuake/keys.c`
   * `Key_Message`). Accepts `32..127` inclusive so `127` (`K_BACKSPACE`) edits
   * the message buffer.
   */
  handleMessageKey(key: number): void {
    if (key === K_ENTER) {
      if (this.#state.teamMessage) {
        this.#cbufAddText('say_team "');
      } else {
        this.#cbufAddText('say "');
      }

      this.#cbufAddText(this.#state.chatBuffer);
      this.#cbufAddText('"\n');

      this.#state.keyDest = key_game;
      this.#state.chatBuffer = "";
      return;
    }

    if (key === K_ESCAPE) {
      this.#state.keyDest = key_game;
      this.#state.chatBuffer = "";
      return;
    }

    if (key < 32 || key > 127) {
      return; // non-printable (127 = K_BACKSPACE is allowed)
    }

    if (key === K_BACKSPACE) {
      if (this.#state.chatBuffer.length > 0) {
        this.#state.chatBuffer = this.#state.chatBuffer.substring(
          0,
          this.#state.chatBuffer.length - 1,
        );
      }
      return;
    }

    this.handleMessageChar(key);
  }

  /** Appends a single printable ASCII character to `chatBuffer` up to `CHAT_BUFFER_MAX` chars. */
  handleMessageChar(key: number): void {
    if (key < 32 || key > 126) {
      return;
    }

    if (this.#state.chatBuffer.length === CHAT_BUFFER_MAX) {
      return; // all full
    }

    this.#state.chatBuffer += String.fromCharCode(key);
  }
}

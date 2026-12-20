/**
 * Composable keyboard input subsystem (`KeySystem`) wiring key state,
 * `KeyBindings`, `KeyEditor`, modal prompt handling, console scrollback
 * scaling, and DOM-free structural paste/clipboard hooks. Contains zero ambient
 * singleton imports so isolated instances can be constructed in tests or tools.
 *
 * Origin: Icaro; WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c; Quakespasm-Spiked Quake/keys.c
 *
 * @module
 */

import {
  K_BACKSPACE,
  K_COMMAND,
  K_CTRL,
  K_DEL,
  K_DOWNARROW,
  K_DPAD_DOWN,
  K_DPAD_LEFT,
  K_DPAD_RIGHT,
  K_DPAD_UP,
  K_END,
  K_ENTER,
  K_ESCAPE,
  K_F1,
  K_HOME,
  K_INS,
  K_KP_DEL,
  K_KP_SLASH,
  K_LEFTARROW,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_RIGHTARROW,
  K_SHIFT,
  K_TAB,
  K_UPARROW,
  key_console,
  key_game,
  key_menu,
  key_message,
  keypadPlainKey,
} from "../../platform/key_codes.ts";
import { createKeyState, type KeyState } from "./key_state.ts";
import {
  createKeyTables,
  KEY_COUNT,
  keyKeynumToString,
  type KeyTables,
} from "./tables.ts";
import { type KeyBindingCommandArgs, KeyBindings } from "./bindings.ts";
import { KeyEditor, type KeyHistoryDefaultStore } from "./editor.ts";

/** Subset of `ClientStatic` read by keyboard dispatch. */
interface KeyClientStatic {
  /** Connection state (`0` = `ca_disconnected`). */
  state: number;
  /** True while playing back a recorded demo. */
  demoplayback: boolean;
  /** Signon stage (`0..4`). */
  signon: number;
}

/** Optional client/screen hooks supplied to `KeySystem.setExternals` (`keySetExternals`). */
export interface KeyExternals {
  /** Client connection and demo-playback state. */
  cls?: KeyClientStatic;
  /** Temporarily overrides the 2D canvas scale (`0` restores automatic scaling). */
  drawSetCanvasScale?: (scale: number) => void;
  /** Console scale cvar reference (`scr_conscale`). */
  scr_conscale?: { value: number };
}

/** Subset of `ConState` read and written by keyboard dispatch and scrollback. */
interface KeyConsoleState {
  /** True while the console is forced open (e.g. disconnected). */
  conForcedUp: boolean;
  /** Total lines available in the console scrollback buffer. */
  conTotalLines: number;
  /** Current scrollback offset in lines (`0` = bottom). */
  conBackscroll: number;
  /** Visible console height in 2D pixels. */
  conVisLines: number;
}

/** Menu and screen callbacks invoked by keyboard dispatch (`GameClient` bridge). */
export interface KeyMenuHooks {
  /** Dispatches a key press to the active menu (`mKeydown`). */
  keydown(key: number): void;
  /** Returns true when the active menu permits autorepeat for `key`. */
  keyRepeats(key: number): boolean;
  /** Toggles the main menu (`mToggleMenuF`). */
  toggleMenu(): void;
  /** Forces an immediate screen update after submitting a disconnected console line. */
  updateScreen(): void;
}

/** Element-like target on a browser paste event. */
interface KeyPasteTarget {
  /** True when the target is an editable content host. */
  readonly isContentEditable?: boolean;
  /** Uppercase element tag name (e.g. `"INPUT"`, `"TEXTAREA"`, `"CANVAS"`). */
  readonly tagName?: string;
}

/** Minimal structural subset of a browser `ClipboardEvent` read on paste. */
interface KeyPasteEvent {
  /** Element receiving the paste event, if any. */
  readonly target?: KeyPasteTarget | null;
  /** Clipboard payload carrier (`text/plain`). */
  readonly clipboardData?: {
    /** Returns clipboard contents for the requested MIME format. */
    getData(format: string): string;
  } | null;
  /** Suppresses the host's default paste action. */
  preventDefault(): void;
}

/** Structural document surface for registering the paste listener. */
export interface KeyPasteDocument {
  /** Registers a listener for `"paste"` events. */
  addEventListener(
    type: "paste",
    listener: (event: KeyPasteEvent) => void,
  ): void;
}

/** Structural subset of `navigator.clipboard` used as paste fallback. */
export interface KeyClipboard {
  /** Asynchronously reads plain text from the system clipboard. */
  readText(): Promise<string>;
}

/** Structural host supplying document and clipboard access without DOM globals. */
export interface KeyClipboardHost {
  /** Returns the active paste-listening document, or `null` when headless. */
  getDocument?: () => KeyPasteDocument | null;
  /** Returns the active clipboard API, or `null` when unavailable. */
  getClipboard?: () => KeyClipboard | null;
  /** Schedules the fallback clipboard read (defaults to `setTimeout(fn, 0)`). */
  scheduleFallback?: (fn: () => void) => void;
}

/** Construction options for `KeySystem`. */
interface KeySystemOptions {
  /** Backing key and line-edit state (defaults to a fresh `createKeyState()`). */
  state?: KeyState;
  /** Backing edit lines and binding array (defaults to a fresh `createKeyTables()`). */
  tables?: KeyTables;
  /** Backing console layout/scrollback state (defaults to fresh zeroed state). */
  conState?: KeyConsoleState;
  /** Appends commands to the command buffer (`cbufAddText`). */
  cbufAddText?: (text: string) => void;
  /** Registers console commands during `init()` (`cmdAddCommand`). */
  addCommand?: (name: string, fn: () => void) => void;
  /** Command argument source for `bind` / `unbind` console commands. */
  cmdArgs?: KeyBindingCommandArgs;
  /** Console diagnostic output sink (`conPrintf`). */
  printf?: (fmt: string, ...args: unknown[]) => void;
  /** Relative console scroll handler (`conScroll`). */
  conScroll?: (lines: number) => void;
  /** Scrolls the console back to its oldest text (`conScrollTop`). */
  conScrollTop?: () => void;
  /** Opens or closes the console (`toggleconsole`), for Shift+Escape. */
  toggleConsole?: () => void;
  /** Tab completion handler (`conTabComplete`). */
  tabComplete?: () => void;
  /** Resets active tab-completion cycle (`conResetTabComplete`). */
  resetTabComplete?: () => void;
  /** Menu and screen callbacks (`GameClient` hooks). */
  menuHooks?: KeyMenuHooks;
  /** Fatal error handler (`sysError`; defaults to throwing `Error`). */
  fatalError?: (message: string) => never;
  /** Default history persistence adapter used when no custom store is set. */
  defaultHistoryStore?: KeyHistoryDefaultStore;
  /** Structural document/clipboard host for paste events and fallback reads. */
  clipboardHost?: KeyClipboardHost;
}

const noopMenuHooks: KeyMenuHooks = {
  keydown: () => {},
  keyRepeats: () => false,
  toggleMenu: () => {},
  updateScreen: () => {},
};

const defaultFatalError = (message: string): never => {
  throw new Error(message);
};

/**
 * Self-contained keyboard input subsystem composing `KeyBindings`, `KeyEditor`,
 * modal prompt handling, and key dispatch (`WinQuake/keys.c`,
 * `QuakeSpasm Quake/keys.c`, `Ironwail Quake/keys.c`).
 */
export class KeySystem {
  /** Shared key destination, cursor, and chat state. */
  readonly state: KeyState;
  /** Shared console edit lines (`keyLines`) and binding table (`keybindings`). */
  readonly tables: KeyTables;
  /** Keybinding table manager (`bind`, `unbind`, `unbindall`, `bindlist`). */
  readonly bindings: KeyBindings;
  /** Interactive console editor, history ring, paste sanitizer, and chat prompt. */
  readonly editor: KeyEditor;
  /** Auto-repeat counters per key slot (`0..255`), incremented on held presses. */
  readonly keyRepeats: Int32Array = new Int32Array(KEY_COUNT);

  readonly #consoleKeys: Uint8Array = new Uint8Array(KEY_COUNT);
  readonly #menuBound: Uint8Array = new Uint8Array(KEY_COUNT);
  readonly #keyShift: Uint16Array = new Uint16Array(KEY_COUNT);
  readonly #keyDown: Uint8Array = new Uint8Array(KEY_COUNT);

  readonly #conState: KeyConsoleState;
  readonly #cbufAddText: (text: string) => void;
  readonly #addCommand: (name: string, fn: () => void) => void;
  readonly #printf: (fmt: string, ...args: unknown[]) => void;
  readonly #conScroll: (lines: number) => void;
  readonly #conScrollTop: () => void;
  readonly #toggleConsole: () => void;
  readonly #menuHooks: KeyMenuHooks;
  readonly #fatalError: (message: string) => never;
  readonly #clipboardHost: KeyClipboardHost;
  readonly #boundPasteHandler: (event: KeyPasteEvent) => void;

  // scrModalMessage spins on Sys_SendKeyEvents with key_count = -1 until
  // key_lastpress is 'y', 'n' or escape. A browser cannot block, so the dialog
  // registers a callback here and keyEvent finishes it asynchronously.
  #modalCallback: ((yes: boolean) => void) | null = null;

  // Deliberate deviation (web-only input): the dialog also offers a YES / NO
  // choice so gamepads, XR controllers, and touch can answer it. Starts on NO
  // so the Enter that opened the dialog cannot confirm it.
  #modalYes = false;

  #pasteEvents = 0;
  #pasteDocument: KeyPasteDocument | null = null;

  #cls: KeyClientStatic = { state: 0, demoplayback: false, signon: 0 };
  #setCanvasScale: ((scale: number) => void) | null = null;
  #scrConscale: { value: number } = { value: 0 };

  /** Creates a `KeySystem` backed by fresh or injected state tables and hooks. */
  constructor(options: KeySystemOptions = {}) {
    this.state = options.state ?? createKeyState();
    this.tables = options.tables ?? createKeyTables();
    this.#conState = options.conState ?? {
      conForcedUp: false,
      conTotalLines: 0,
      conBackscroll: 0,
      conVisLines: 0,
    };
    this.#cbufAddText = options.cbufAddText ?? (() => {});
    this.#addCommand = options.addCommand ?? (() => {});
    this.#printf = options.printf ?? (() => {});
    this.#conScroll = options.conScroll ?? (() => {});
    this.#conScrollTop = options.conScrollTop ?? (() => {});
    this.#toggleConsole = options.toggleConsole ?? (() => {});
    this.#menuHooks = options.menuHooks ?? noopMenuHooks;
    this.#fatalError = options.fatalError ?? defaultFatalError;
    this.#clipboardHost = options.clipboardHost ?? {};

    this.bindings = new KeyBindings({
      bindings: this.tables.keybindings,
      layers: this.tables.layers,
      layerMaps: this.tables.layerMaps,
      printf: this.#printf,
      cmdArgs: options.cmdArgs,
    });

    this.editor = new KeyEditor({
      state: this.state,
      lines: this.tables.keyLines,
      cbufAddText: this.#cbufAddText,
      printf: this.#printf,
      tabComplete: options.tabComplete,
      resetTabComplete: options.resetTabComplete,
      scrollConsole: (lines, top) => this.scrollConsole(lines, top),
      resetBackscroll: () => {
        this.#conState.conBackscroll = 0;
      },
      getConsoleVislines: () => this.#conState.conVisLines,
      onSubmit: () => {
        // Force an update when disconnected, because the command may take time.
        if (this.#cls.state === 0) {
          this.#menuHooks.updateScreen();
        }
      },
      requestClipboardPaste: () => this.pasteFromClipboard(),
      defaultHistoryStore: options.defaultHistoryStore,
    });

    this.#boundPasteHandler = (event: KeyPasteEvent): void => {
      this.handlePasteEvent(event);
    };
  }

  /** Replaces any supplied client/screen external hooks. */
  setExternals(externals: KeyExternals): void {
    if (externals.cls !== undefined) {
      this.#cls = externals.cls;
    }
    if (externals.drawSetCanvasScale !== undefined) {
      this.#setCanvasScale = externals.drawSetCanvasScale;
    }
    if (externals.scr_conscale !== undefined) {
      this.#scrConscale = externals.scr_conscale;
    }
  }

  /** Enters modal message capture mode until answered by key or UI choice. */
  beginModal(callback: (yes: boolean) => void): void {
    this.#modalCallback = callback;
    this.#modalYes = false;
    this.state.keyCount = -1; // wait for a key down and up
  }

  /** Returns true while a modal message callback is awaiting an answer. */
  modalActive(): boolean {
    return this.#modalCallback !== null;
  }

  /** True while `key` is held. */
  isDown(key: number): boolean {
    return this.#keyDown[key] === 1;
  }

  /** Returns the currently highlighted modal choice (`true` = YES, `false` = NO). */
  modalYes(): boolean {
    return this.#modalYes;
  }

  /** Sets the highlighted modal choice. */
  setModalYes(yes: boolean): void {
    this.#modalYes = yes;
  }

  #endModal(yes: boolean): void {
    const callback = this.#modalCallback;
    this.#modalCallback = null;
    if (callback !== null) {
      callback(yes);
    }
  }

  /**
   * Answers the modal message from a key event (`scrModalMessage`'s wait loop):
   * y/n/Escape answer, Enter takes the highlighted choice, arrows move it.
   */
  #modalKeyEvent(
    key: number,
    down: boolean,
    wasDown: boolean,
    text: number | undefined,
  ): void {
    // Only a fresh press moves or takes the choice: not key-up, not autorepeat.
    const press = down && !wasDown;
    // A keypad key bound in game is still its arrow or Enter here
    const plain = keypadPlainKey(key);
    const placeKey = plain !== 0 ? plain : key;

    // The character typed answers; with none (a layout without Latin
    // letters, the on-screen keyboard) the key's place does.
    let answer = this.state.keyLastPress;
    if (text !== undefined && text !== 0) answer = text | 32;

    // Only a press answers: the release has no character, and would
    // answer by place after a press typed something else.
    if (down && (answer === 121 || answer === 110 || answer === K_ESCAPE)) { // 'y', 'n'
      this.#endModal(answer === 121);
    } else if (press && placeKey === K_ENTER) {
      this.#endModal(this.#modalYes);
    } else if (
      press && (placeKey === K_LEFTARROW || placeKey === K_RIGHTARROW ||
        placeKey === K_UPARROW || placeKey === K_DOWNARROW)
    ) {
      this.#modalYes = !this.#modalYes;
      this.state.keyCount = -1;
    } else {
      this.state.keyCount = -1;
    }
  }

  /** Returns true when console key editing is currently active. */
  isConsoleActive(): boolean {
    return this.state.keyDest === key_console ||
      (this.state.keyDest === key_game && this.#conState.conForcedUp);
  }

  /**
   * Handles a structural paste event from the host document when the console is
   * active and focus is not inside an editable text field.
   */
  handlePasteEvent(event: KeyPasteEvent): void {
    if (!this.isConsoleActive()) {
      return;
    }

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
    if (data === null || data === undefined) {
      return;
    }

    this.#pasteEvents++;
    event.preventDefault();
    this.editor.pasteToConsole(data.getData("text/plain"));
  }

  /** Registers the paste listener on the host's active document once per document instance. */
  initPaste(): void {
    const doc = this.#clipboardHost.getDocument !== undefined ?
      this.#clipboardHost.getDocument() :
      null;
    if (doc === null || this.#pasteDocument === doc) {
      return;
    }

    this.#pasteDocument = doc;
    doc.addEventListener("paste", this.#boundPasteHandler);
  }

  /**
   * Schedules a fallback asynchronous clipboard read after `Ctrl+V` or
   * `Shift+Ins`, skipped if a browser paste event already delivered the text.
   */
  pasteFromClipboard(): void {
    const events = this.#pasteEvents;
    const runFallback = (): void => {
      if (this.#pasteEvents !== events) {
        return; // the paste event brought it
      }

      const clipboard = this.#clipboardHost.getClipboard !== undefined ?
        this.#clipboardHost.getClipboard() :
        null;
      if (clipboard === null) {
        return;
      }

      let request: Promise<string>;
      try {
        request = clipboard.readText();
      } catch {
        return;
      }

      Promise.resolve(request).then((text) => {
        if (this.#pasteEvents !== events || !this.isConsoleActive()) {
          return;
        }
        this.editor.pasteToConsole(text);
      }, () => {}); // permission denied: paste nothing
    };

    if (this.#clipboardHost.scheduleFallback !== undefined) {
      this.#clipboardHost.scheduleFallback(runFallback);
    } else {
      setTimeout(runFallback, 0);
    }
  }

  /**
   * Scrolls console backscroll (`top === true` for `Ctrl+Home`, else relative
   * `conScroll(lines)`) under the console's own canvas scale (`scr_conscale`).
   */
  scrollConsole(lines: number, top: boolean): void {
    if (this.#setCanvasScale !== null) {
      this.#setCanvasScale(this.#scrConscale.value);
    }
    try {
      if (top) {
        this.#conScrollTop();
      } else {
        this.#conScroll(lines);
      }
    } finally {
      if (this.#setCanvasScale !== null) {
        this.#setCanvasScale(0);
      }
    }
  }

  /**
   * Initializes history, paste listener, console/shift/menu key tables, and
   * registers `bind`, `unbind`, `unbindall`, and `bindlist` (`WinQuake/keys.c` `Key_Init`).
   */
  init(): void {
    this.editor.historyInit();
    this.initPaste();

    this.#consoleKeys.fill(0);
    for (let i = 32; i < 128; i++) {
      this.#consoleKeys[i] = 1;
    }

    this.#consoleKeys[K_ENTER] = 1;
    this.#consoleKeys[K_TAB] = 1;
    this.#consoleKeys[K_LEFTARROW] = 1;
    this.#consoleKeys[K_RIGHTARROW] = 1;
    this.#consoleKeys[K_UPARROW] = 1;
    this.#consoleKeys[K_DOWNARROW] = 1;
    this.#consoleKeys[K_DPAD_UP] = 1;
    this.#consoleKeys[K_DPAD_DOWN] = 1;
    this.#consoleKeys[K_DPAD_LEFT] = 1;
    this.#consoleKeys[K_DPAD_RIGHT] = 1;
    this.#consoleKeys[K_BACKSPACE] = 1;
    this.#consoleKeys[K_COMMAND] = 1; // Ironwail
    this.#consoleKeys[K_CTRL] = 1; // QuakeSpasm: Ctrl, Ins, Del, Home and End edit the line
    this.#consoleKeys[K_INS] = 1;
    this.#consoleKeys[K_DEL] = 1;
    this.#consoleKeys[K_HOME] = 1;
    this.#consoleKeys[K_END] = 1;
    this.#consoleKeys[K_PGUP] = 1;
    this.#consoleKeys[K_PGDN] = 1;
    this.#consoleKeys[K_SHIFT] = 1;
    this.#consoleKeys[K_MWHEELUP] = 1;
    this.#consoleKeys[K_MWHEELDOWN] = 1;
    // QuakeSpasm: the keypad's keys are the console's too
    for (let i = K_KP_SLASH; i <= K_KP_DEL; i++) {
      this.#consoleKeys[i] = 1;
    }
    this.#consoleKeys[96] = 0; // '`'
    this.#consoleKeys[126] = 0; // '~'

    for (let i = 0; i < KEY_COUNT; i++) {
      this.#keyShift[i] = i;
    }

    for (let i = 97; i <= 122; i++) { // 'a' to 'z'
      this.#keyShift[i] = i - 32; // to uppercase
    }

    this.#keyShift[49] = 33; // '1' -> '!'
    this.#keyShift[50] = 64; // '2' -> '@'
    this.#keyShift[51] = 35; // '3' -> '#'
    this.#keyShift[52] = 36; // '4' -> '$'
    this.#keyShift[53] = 37; // '5' -> '%'
    this.#keyShift[54] = 94; // '6' -> '^'
    this.#keyShift[55] = 38; // '7' -> '&'
    this.#keyShift[56] = 42; // '8' -> '*'
    this.#keyShift[57] = 40; // '9' -> '('
    this.#keyShift[48] = 41; // '0' -> ')'
    this.#keyShift[45] = 95; // '-' -> '_'
    this.#keyShift[61] = 43; // '=' -> '+'
    this.#keyShift[44] = 60; // ',' -> '<'
    this.#keyShift[46] = 62; // '.' -> '>'
    this.#keyShift[47] = 63; // '/' -> '?'
    this.#keyShift[59] = 58; // ';' -> ':'
    this.#keyShift[39] = 34; // '\'' -> '"'
    this.#keyShift[91] = 123; // '[' -> '{'
    this.#keyShift[93] = 125; // ']' -> '}'
    this.#keyShift[96] = 126; // '`' -> '~'
    this.#keyShift[92] = 124; // '\\' -> '|'

    this.#menuBound.fill(0);
    this.#menuBound[K_ESCAPE] = 1;
    for (let i = 0; i < 12; i++) {
      this.#menuBound[K_F1 + i] = 1;
    }

    this.#addCommand("bind", () => this.bindings.bindCommand());
    this.#addCommand("unbind", () => this.bindings.unbindCommand());
    this.#addCommand("unbindall", () => this.bindings.unbindAllCommand());
    this.#addCommand("bindlist", () => this.bindings.bindListCommand());
  }

  /**
   * Processes a key-down or key-up event between frames (`WinQuake/keys.c`
   * `Key_Event`, `Ironwail Quake/keys.c` `Key_EventWithKeycode`).
   *
   * `key` is the key's place (what binds use). `text` is the character a press
   * types into the console, chat and menu text fields, as QuakeSpasm's
   * `Char_Event` takes it from SDL text input: a printable ASCII code, or 0
   * when the press types nothing. Left out, the character is made from `key` and
   * Shift with a US table (the on-screen keyboard, scripts).
   */
  keyEvent(key: number, down: boolean, text?: number): void {
    // Ironwail Key_EventWithKeycode: ignore stray key-up events.
    if (!down && this.#keyDown[key] !== 1) {
      return;
    }

    const wasDown = this.#keyDown[key] === 1;
    this.#keyDown[key] = down ? 1 : 0;

    if (!down) {
      this.keyRepeats[key] = 0;
    }

    this.state.keyLastPress = key;
    this.state.keyCount++;

    if (this.state.keyCount <= 0) {
      // scrModalMessage's wait loop
      if (this.#modalCallback !== null) {
        this.#modalKeyEvent(key, down, wasDown, text);
      }

      return; // just catching keys for conNotifyBox
    }

    // Update auto-repeat status.
    if (down) {
      this.keyRepeats[key]++;
      if (key !== K_BACKSPACE && key !== K_PAUSE && this.keyRepeats[key] > 1) {
        // QuakeSpasm lets console editing keys repeat; Ironwail lets menu arrows repeat.
        if (
          !(this.#consoleKeys[key] === 1 && this.isConsoleActive()) &&
          !(this.state.keyDest === key_menu && this.#menuHooks.keyRepeats(key))
        ) {
          return; // ignore most autorepeats
        }
      }

      if (key >= 200 && key < K_KP_SLASH) { // mouse, joystick and pad
        const binding = this.bindings.getBinding(key);
        if (binding === null || binding.length === 0) {
          this.#printf(
            keyKeynumToString(key) + " is unbound, hit F4 to set.\n",
          );
        }
      }
    }

    if (key === K_SHIFT) {
      this.state.shiftDown = down;
    }

    // Handle escape specially so the user can never unbind it.
    if (key === K_ESCAPE) {
      if (!down) {
        return;
      }

      // QuakeSpasm: Shift+Escape opens or closes the console from anywhere
      if (this.#keyDown[K_SHIFT] === 1) {
        this.#toggleConsole();
        return;
      }

      const dest = this.state.keyDest;
      switch (dest) {
        case key_message:
          this.editor.handleMessageKey(key);
          break;
        case key_menu:
          this.#menuHooks.keydown(key);
          break;
        case key_game:
        case key_console:
          this.#menuHooks.toggleMenu();
          break;
        default: {
          const _exhaustive: never = dest;
          this.#fatalError("Bad key_dest");
        }
      }

      return;
    }

    // Quakespasm-Spiked CSQC_HandleKeyEvent: the client program may swallow a
    // key in the game, or any release. Deviation: Escape (above) and the
    // console's key are never offered, so a program cannot trap the player.
    // FTEQW also gives a press the character it types (CSQC_InputEvent's
    // second parameter, which Quakespasm-Spiked leaves 0).
    const csqcHook = this.state.csqcKeyHook;
    if (
      csqcHook !== null && (this.state.keyDest === key_game || !down) &&
      !this.#isConsoleToggleKey(key) &&
      csqcHook(
          down,
          key,
          down && key >= 32 && key < 127 ? this.#typedChar(key, text) : 0,
        ) === true
    ) {
      return;
    }

    // Key-up events only release button commands (leading '+'), even in console mode.
    if (!down) {
      const kb = this.bindings.getBinding(key);
      if (kb !== null && kb.length > 0 && kb.charAt(0) === "+") {
        this.#cbufAddText("-" + kb.substring(1) + " " + key + "\n");
      }

      const shifted = this.#keyShift[key];
      if (shifted !== key) {
        const kb2 = this.bindings.getBinding(shifted);
        if (kb2 !== null && kb2.length > 0 && kb2.charAt(0) === "+") {
          this.#cbufAddText("-" + kb2.substring(1) + " " + key + "\n");
        }
      }

      return;
    }

    // During demo playback, most keys bring up the main menu. Tab does not,
    // so the scores can be shown (QuakeSpasm, Ironwail; WinQuake has no
    // exemption).
    if (
      this.#cls.demoplayback && this.#consoleKeys[key] === 1 &&
      this.state.keyDest === key_game && key !== K_TAB
    ) {
      this.#menuHooks.toggleMenu();
      return;
    }

    // If not a console key, send the binding to the command buffer regardless of mode.
    if (
      (this.state.keyDest === key_menu && this.#menuBound[key] === 1) ||
      (this.state.keyDest === key_console && this.#consoleKeys[key] !== 1) ||
      (this.state.keyDest === key_game &&
        (!this.#conState.conForcedUp || this.#consoleKeys[key] !== 1))
    ) {
      const kb = this.bindings.getBinding(key);
      if (kb !== null && kb.length > 0) {
        if (kb.charAt(0) === "+") {
          // Button commands add keynum as a parameter.
          this.#cbufAddText(kb + " " + key + "\n");
        } else {
          this.#cbufAddText(kb);
          this.#cbufAddText("\n");
        }
      }

      return;
    }

    // QuakeSpasm Key_Console and Key_Message: KP_ENTER is Enter. Here every
    // keypad key that reaches the console or chat is its plain key. The menus
    // get the keypad key, so the Keys menu can bind it; the browser driver
    // sends menus the plain key otherwise (web_input.ts inKeypadKey).
    const plain = this.state.keyDest === key_menu ? 0 : keypadPlainKey(key);
    const translatedKey = plain !== 0 ? plain : this.#typedChar(key, text);
    const dest = this.state.keyDest;
    switch (dest) {
      case key_message:
        this.editor.handleMessageKey(translatedKey);
        break;
      case key_menu:
        this.#menuHooks.keydown(translatedKey);
        break;
      case key_game:
      case key_console:
        this.editor.handleConsoleKey(
          translatedKey,
          this.#keyDown[K_CTRL] === 1,
          this.#keyDown[K_SHIFT] === 1,
        );
        break;
      default: {
        const _exhaustive: never = dest;
        this.#fatalError("Bad key_dest");
      }
    }
  }

  /** The key code a press types: the browser's character, else the US table. */
  #typedChar(key: number, text: number | undefined): number {
    if (text !== undefined && key >= 32 && key < 127) return text;
    return this.state.shiftDown ? this.#keyShift[key] : key;
  }

  /** Whether key is bound to toggleconsole, in any case */
  #isConsoleToggleKey(key: number): boolean {
    const kb = this.bindings.getBinding(key);
    return kb !== null && kb.trimStart().toLowerCase().startsWith(
      "toggleconsole",
    );
  }

  /** Clears all held key flags and repeat counts (`WinQuake/keys.c` `Key_ClearStates`). */
  clearStates(): void {
    this.#keyDown.fill(0);
    this.keyRepeats.fill(0);
  }
}

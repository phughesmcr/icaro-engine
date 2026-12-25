/// <reference lib="dom" />
// Origin: WinQuake/vid_win.c; QuakeSpasm Quake/in_sdl.c; Ironwail Quake/in_sdl.c
// The keyboard: which Quake key each key sends, which shortcuts the browser
// keeps, the keyboard lock, and letting go of every key

import {
  K_ALT,
  K_BACKSPACE,
  K_CAPSLOCK,
  K_COMMAND,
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
  K_KP_5,
  K_KP_DEL,
  K_KP_DOWNARROW,
  K_KP_END,
  K_KP_ENTER,
  K_KP_HOME,
  K_KP_INS,
  K_KP_LEFTARROW,
  K_KP_MINUS,
  K_KP_PGDN,
  K_KP_PGUP,
  K_KP_PLUS,
  K_KP_RIGHTARROW,
  K_KP_SLASH,
  K_KP_STAR,
  K_KP_UPARROW,
  K_LEFTARROW,
  K_NUMLOCK,
  K_PAUSE,
  K_PGDN,
  K_PGUP,
  K_PRINTSCREEN,
  K_RIGHTARROW,
  K_SCROLLLOCK,
  K_SHIFT,
  K_SPACE,
  K_TAB,
  K_UPARROW,
  KEY_COUNT,
  key_game,
  keypadPlainKey,
} from "../../key_codes.ts";
import { inWebPort } from "../../ports/in_web_port.ts";
import { touchEnable, touchReleaseButtons } from "../touch/touch.ts";
import { gpClearStates } from "./gamepad.ts";
import {
  _keyDest,
  inNow,
  inputState,
  inResumeFromHide,
  keyEvent,
  sUnlockAudio,
} from "./input_state.ts";
import { inClearStates, requestPointerLock } from "./mouse.ts";
import { inXRReleaseAll } from "./xr_controls.ts";

const keyClearStates = () => inWebPort.keyClearStates();

// BROWSER KEY MAPPING
//
// Maps DOM event.code / event.key values to Quake K_* constants.

const codeToQuakeKey: Record<string, number> = {
  Tab: K_TAB,
  Enter: K_ENTER,
  Escape: K_ESCAPE,
  Space: K_SPACE,
  Backspace: K_BACKSPACE,
  ArrowUp: K_UPARROW,
  ArrowDown: K_DOWNARROW,
  ArrowLeft: K_LEFTARROW,
  ArrowRight: K_RIGHTARROW,
  AltLeft: K_ALT,
  AltRight: K_ALT,
  ControlLeft: K_CTRL,
  ControlRight: K_CTRL,
  ShiftLeft: K_SHIFT,
  ShiftRight: K_SHIFT,
  F1: K_F1,
  F2: K_F2,
  F3: K_F3,
  F4: K_F4,
  F5: K_F5,
  F6: K_F6,
  F7: K_F7,
  F8: K_F8,
  F9: K_F9,
  F10: K_F10,
  F11: K_F11,
  F12: K_F12,
  Insert: K_INS,
  Delete: K_DEL,
  PageDown: K_PGDN,
  PageUp: K_PGUP,
  Home: K_HOME,
  End: K_END,
  Pause: K_PAUSE,
  // Ironwail's lock keys. macOS browsers send CapsLock down when the lock
  // turns on and up when it turns off.
  CapsLock: K_CAPSLOCK,
  NumLock: K_NUMLOCK,
  ScrollLock: K_SCROLLLOCK,
  // Ironwail's PRINTSCREEN. Browsers often send no keydown for it (Windows
  // sends only the keyup), so a bind may never fire.
  PrintScreen: K_PRINTSCREEN,
  // The keypad's own keys, by place as QuakeSpasm and Ironwail's
  // IN_SDL2_ScancodeToQuakeKey map SDL's keypad scancodes. NumLock changes
  // nothing, as there. inKeypadKey picks what each press sends.
  Numpad7: K_KP_HOME,
  Numpad8: K_KP_UPARROW,
  Numpad9: K_KP_PGUP,
  NumpadSubtract: K_KP_MINUS,
  Numpad4: K_KP_LEFTARROW,
  Numpad5: K_KP_5,
  Numpad6: K_KP_RIGHTARROW,
  NumpadAdd: K_KP_PLUS,
  Numpad1: K_KP_END,
  Numpad2: K_KP_DOWNARROW,
  Numpad3: K_KP_PGDN,
  Numpad0: K_KP_INS,
  NumpadDecimal: K_KP_DEL,
  NumpadEnter: K_KP_ENTER,
  NumpadDivide: K_KP_SLASH,
  NumpadMultiply: K_KP_STAR,
};

// US-layout characters for the physical punctuation keys. Used when the
// layout produces a character outside printable ASCII (e.g. 'ö', '²' or a
// dead key) so the key still maps to a bindable Quake key.
const codeToUSChar: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

// Quake key sent down for each physical key (event.code), so keyup releases
// the same Quake key even if Shift or the layout changed event.key meanwhile.
const keyForCode = new Map<string, number>();

// Keyboard Lock API and prefixed fullscreen, not in lib.dom
interface NavigatorKeyboard extends Navigator {
  keyboard?: {
    lock(keyCodes?: string[]): Promise<void>;
    unlock(): void;
  } | null;
}

interface DocumentWebkit extends Document {
  webkitFullscreenElement?: Element | null;
}

/**
 * Called when the page loses focus, is hidden, or loses pointer lock.
 * vid_win.c ClearAllStates: send an up event for each key, to make sure
 * the server clears them all, then clear key and mouse state.
 */
export function inClearAllStates(): void {
  for (let i = 0; i < KEY_COUNT; i++) {
    keyEvent(i, false);
  }

  keyClearStates();
  inClearStates();

  keyForCode.clear();

  // Touch buttons and XR commands bypass keyEvent, release them too.
  // The loop above already sent the XR keys up.
  touchReleaseButtons();
  inXRReleaseAll(false);

  gpClearStates();
}

// BROWSER EVENT HANDLERS

function mapBrowserKeyToQuake(event: KeyboardEvent): number {
  // First check code-based mapping (physical key location)
  if (codeToQuakeKey[event.code] !== undefined) {
    return codeToQuakeKey[event.code];
  }

  // For letter keys, map by code (e.g. 'KeyA' -> 97 'a')
  if (
    typeof event.code === "string" && event.code.startsWith("Key") &&
    event.code.length === 4
  ) {
    return event.code.charCodeAt(3) + 32; // 'A'(65) + 32 = 'a'(97)
  }

  // For digit keys
  if (
    typeof event.code === "string" && event.code.startsWith("Digit") &&
    event.code.length === 6
  ) {
    return event.code.charCodeAt(5); // '0'-'9' ascii
  }

  // Punctuation goes by its place on the keyboard too, as QuakeSpasm's
  // IN_SDL2_ScancodeToQuakeKey does by scancode: Shift+, is still ','.
  const usChar = codeToUSChar[event.code];
  if (usChar !== undefined) {
    return usChar.charCodeAt(0);
  }

  // A code we have no place for (empty, or one outside the tables): the
  // character the key made, but only printable ASCII: 128-255 are Quake's
  // special keys (arrows, F-keys, K_PAUSE...)
  if (typeof event.key === "string" && event.key.length === 1) {
    const code = event.key.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      // Lowercase letters for quake
      if (code >= 65 && code <= 90) {
        return code + 32;
      }
      return code;
    }
  }

  return 0;
}

// No platform API of its own is reliable: navigator.platform is deprecated but
// still set everywhere, so it goes first.
function inIsMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as { platform?: string; userAgent?: string };
  return /^Mac/i.test(nav.platform ?? "") ||
    (nav.platform === undefined && /Macintosh/.test(nav.userAgent ?? ""));
}

/**
 * The character a key press types into a text field, apart from the key's
 * place: the layout's own character (event.key), as QuakeSpasm's Char_Event
 * takes it from SDL text input. A printable ASCII code; 0 when the press types
 * nothing (a character outside ASCII, a dead key); undefined when the browser
 * says nothing useful (a named key, or a Ctrl, Alt or Cmd chord), which leaves
 * `keyEvent` to build it from the key and Shift. AltGr (Ctrl+Alt on Windows)
 * types, and so does Option on a Mac. While the Keys menu waits for a key, the place is bound, so the
 * character is the place.
 */
function typedChar(event: KeyboardEvent, qkey: number): number | undefined {
  if (qkey < 32 || qkey > 126) return undefined;
  if (inWebPort.menuBindGrab()) return qkey;
  if (event.metaKey) return undefined;
  const altGr = typeof event.getModifierState === "function" &&
    event.getModifierState("AltGraph");
  // On a Mac Option makes characters (@ [ ] { } | \\ ~ on a German keyboard)
  const option = event.altKey && !event.ctrlKey && inIsMac();
  if ((event.ctrlKey || event.altKey) && !altGr && !option) return undefined;
  const k = event.key;
  if (typeof k !== "string") return undefined;
  if (k.length === 1) {
    const c = k.charCodeAt(0);
    return c >= 32 && c <= 126 ? c : 0;
  }
  return k === "Dead" ? 0 : undefined;
}

function isEditableTarget(
  target:
    | (EventTarget & { isContentEditable?: boolean; tagName?: string })
    | null,
): boolean {
  if (target == null) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Web-only: Tab, Enter and Space on a focused page button or link (an overlay's
 * Cancel, ENTER VR) are the browser's, so it can be reached and pressed from the
 * keyboard. While the game owns the keyboard they stay game keys.
 */
function isControlKey(event: KeyboardEvent): boolean {
  const tag = (event.target as { tagName?: string } | null)?.tagName;
  if (tag !== "BUTTON" && tag !== "A") return false;
  const c = event.code;
  if (
    c !== "Tab" && c !== "Enter" && c !== "NumpadEnter" && c !== "Space"
  ) return false;
  return !gameOwnsKeyboard();
}

function isMetaKey(event: KeyboardEvent): boolean {
  return event.code === "MetaLeft" || event.code === "MetaRight" ||
    event.code === "OSLeft" || event.code === "OSRight" || event.key === "Meta";
}

// Ctrl+Shift+I/J/C and Cmd+Opt+I/J/C open the developer tools: keep them working
function isDevToolsShortcut(event: KeyboardEvent): boolean {
  const c = event.code;
  if (c !== "KeyI" && c !== "KeyJ" && c !== "KeyC") return false;
  return (event.ctrlKey && event.shiftKey) || (event.metaKey && event.altKey);
}

/**
 * Which keys keep their browser behaviour.
 *
 * Always the browser's:
 * - Escape (leaves pointer lock and fullscreen), F12 and the developer tools
 *   shortcuts (Ctrl+Shift+I/J/C, Cmd+Opt+I/J/C).
 * - Cmd/Meta shortcuts, except while pointer lock is held in game. With
 *   COMMAND bound, other keys pressed with it then reach the game.
 * - Ctrl/Alt chords on keys that map to nothing in Quake.
 *
 * Ctrl is +attack and Alt is +strafe by default, so a chord such as Ctrl+W, Ctrl+R
 * or Alt+D is also a game key. Every chord is sent to the game. The browser's own
 * action is suppressed only while the game owns the keyboard (keyDest is
 * key_game and we hold pointer lock or fullscreen), so Ctrl+R or Ctrl+S cannot
 * reload the page or open a dialog in the middle of a fight. In the menu, the
 * console and with the mouse released the browser keeps its shortcuts (Ctrl+R,
 * Ctrl+-, Ctrl+F...). Alt+Left and every other browser Back are not shortcuts
 * we can cancel: once armed, the back button guard turns them into Escape (see
 * inArmBackGuard). Plain mapped keys (F1-F11, Tab, Space, Backspace,
 * arrows, '/' and '\'' for Firefox quick find) are the game's, except as
 * isControlKey says.
 *
 * Cannot be overridden by any page: Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab, Ctrl+Shift+W/T/N
 * and Cmd+Q/W/T/N (reserved by Chrome, Firefox and Safari, and no keydown is
 * delivered or preventDefault is ignored), Cmd+Tab, Alt+Tab, Alt+F4 and the OS
 * shortcuts. Only the Keyboard Lock API can capture the first group, and Chrome
 * and Edge allow it only while the page is fullscreen (Firefox and Safari have no
 * keyboard lock). We request it for the keys we map, except Escape, when we hold
 * pointer lock or fullscreen. Elsewhere a reserved shortcut takes focus away
 * and the blur and visibility handlers release every key.
 */
function gameOwnsKeyboard(): boolean {
  if (_keyDest() !== key_game) return false;
  if (inputState.pointerLocked) return true;
  if (typeof document === "undefined") return false;
  const doc: DocumentWebkit = document;
  return doc.fullscreenElement != null || doc.webkitFullscreenElement != null;
}

/**
 * COMMAND is bound and the game has the locked pointer, so keys pressed with
 * it are game keys, not browser shortcuts.
 */
function inCommandPlays(): boolean {
  const binding = inWebPort.getKeybindings()[K_COMMAND];
  return binding !== null && binding.length > 0 && inputState.pointerLocked &&
    _keyDest() === key_game;
}

function shouldPreventDefault(event: KeyboardEvent, qkey: number): boolean {
  if (event.code === "Escape" || event.code === "F12") return false;
  if (isDevToolsShortcut(event)) return false;
  if (event.metaKey) return inputState.pointerLocked;
  if (event.ctrlKey || event.altKey) return qkey !== 0 && gameOwnsKeyboard();
  return qkey !== 0;
}

// Every physical key the game maps, except Escape (the way out of a lock) and
// F11/F12 (fullscreen toggle, developer tools)
function lockableCodes(): string[] {
  const codes = new Set(Object.keys(codeToQuakeKey));
  for (let c = 65; c <= 90; c++) codes.add("Key" + String.fromCharCode(c));
  for (let c = 0; c <= 9; c++) codes.add("Digit" + c);
  for (const code in codeToUSChar) codes.add(code);
  codes.delete("Escape");
  codes.delete("F11");
  codes.delete("F12");
  return [...codes];
}

// Best effort: Chrome and Edge only honour this in fullscreen
let keyboardLocked = false;

export function updateKeyboardLock(): void {
  if (typeof navigator === "undefined") return;
  const nav: NavigatorKeyboard = navigator;
  if (nav.keyboard == null) return;

  const want = inputState.initialized && !inputState.isQuest &&
    _keyDest() === key_game &&
    gameOwnsKeyboard();
  if (want === keyboardLocked) return;
  keyboardLocked = want;

  try {
    let result: Promise<void> | null = null;
    if (want) {
      result = nav.keyboard.lock(lockableCodes());
    } else {
      nav.keyboard.unlock();
    }

    // A refused lock (Chrome outside fullscreen) must be retried on the next change
    if (want && result != null && typeof result.catch === "function") {
      result.catch(() => {
        if (keyboardLocked) keyboardLocked = false;
      });
    }
  } catch {
    // Unsupported or refused: shortcuts keep their browser behaviour
    keyboardLocked = false;
  }
}

/**
 * The key a keypad press sends: its KP_* key while the Keys menu waits for a
 * key, and in game while that key is bound; else the key it was in WinQuake
 * (keypadPlainKey), so the menus, the console and chat take the keypad's
 * arrows, Enter and editing keys as those keys, as Ironwail's menus and
 * QuakeSpasm's console take KP_ENTER. Deviation: an unbound keypad key in
 * game sends that key too, as an unbound pad button sends its keyboard key
 * (gpGameKey), so id1's default.cfg and saved configs, which bind no KP_*
 * key, keep the keypad's arrows moving and 5 picking the weapon. A key's
 * release sends what its press did (keyForCode).
 * @see QuakeSpasm Quake/in_sdl.c IN_SDL2_ScancodeToQuakeKey
 * @see Ironwail Quake/menu.c M_List_Key
 */
function inKeypadKey(qkey: number): number {
  const plain = keypadPlainKey(qkey);
  if (plain === 0) return qkey;
  if (inWebPort.menuBindGrab()) return qkey;
  if (_keyDest() !== key_game) return plain;
  const binding = inWebPort.getKeybindings()[qkey];
  return binding !== null && binding.length > 0 ? qkey : plain;
}

export function handleKeyDown(event: KeyboardEvent): void {
  if (!inputState.initialized) return;
  if (isEditableTarget(event.target)) return;
  if (isControlKey(event)) return;

  // Unlock audio on first user gesture
  sUnlockAudio();
  inputState.gamepadLastActive = false;
  inResumeFromHide();

  // Cmd/Windows is COMMAND (Ironwail). macOS does not send keyup for keys
  // released while Cmd is held, so anything down when Cmd goes down could
  // stick: release it, unless the player plays with COMMAND.
  if (isMetaKey(event)) {
    const code = event.code || "Meta";
    if (keyForCode.has(code)) return;
    if (!inCommandPlays()) inClearAllStates();
    keyForCode.set(code, K_COMMAND);
    keyEvent(K_COMMAND, true);
    return;
  }

  // Cmd+key is a browser/OS shortcut: don't press the key in the game
  if (event.metaKey && !inCommandPlays()) {
    if (shouldPreventDefault(event, 0)) event.preventDefault();
    return;
  }

  const prevKeyDest = _keyDest();

  // Autorepeat keeps sending the key that went down; a fresh press of a key
  // we think is still down (lost keyup) releases the old mapping first
  let qkey = 0;
  const held = keyForCode.get(event.code);
  if (held !== undefined && event.repeat) {
    qkey = held;
  } else {
    qkey = inKeypadKey(mapBrowserKeyToQuake(event));
    if (held !== undefined && held !== qkey) keyEvent(held, false);
    if (typeof event.code === "string" && event.code !== "") {
      if (qkey !== 0) keyForCode.set(event.code, qkey);
      else keyForCode.delete(event.code);
    }
  }

  if (qkey !== 0) {
    if (qkey === K_ESCAPE && !event.repeat) inputState.lastEscapeTime = inNow();
    inWebPort.keyEvent(qkey, true, typedChar(event, qkey));
  }

  // Request pointer lock when transitioning into game (e.g. selecting "New Game")
  // This works because we're inside a user gesture (keydown event)
  // Only do this when actually playing, not during demo playback
  const cls = inWebPort.cls;
  if (
    _keyDest() === key_game && prevKeyDest !== key_game &&
    (cls === null || !cls.demoplayback)
  ) {
    if (inputState.touchMode) {
      touchEnable();
      inputState.mouseactive = true;
    } else {
      requestPointerLock();
    }
  }

  if (shouldPreventDefault(event, qkey)) {
    event.preventDefault();
  }

  // The menu may have opened or closed
  updateKeyboardLock();
}

export function handleKeyUp(event: KeyboardEvent): void {
  if (!inputState.initialized) return;
  if (isEditableTarget(event.target)) return;
  // A key the game saw go down is still released, wherever focus went
  if (isControlKey(event) && !keyForCode.has(event.code)) return;
  inputState.gamepadLastActive = false;
  // Any key still down may have been released unheard while Cmd was held
  if (isMetaKey(event)) {
    for (const key of keyForCode.values()) keyEvent(key, false);
    keyForCode.clear();
    return;
  }

  let qkey = keyForCode.get(event.code);
  if (qkey !== undefined) {
    keyForCode.delete(event.code);
  } else {
    // Pressed with Cmd held, or before we were listening
    if (event.metaKey) return;
    qkey = mapBrowserKeyToQuake(event);
  }

  if (qkey !== 0) {
    keyEvent(qkey, false);
  }

  // Alt keyup shows the menu bar in Firefox on Windows
  if (shouldPreventDefault(event, qkey)) {
    event.preventDefault();
  }
}

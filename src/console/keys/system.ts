/**
 * Keyboard dispatch: `keyEvent`, the key tables, auto-repeat, the modal y/n
 * prompt, and the `bind` family's registration (`keyInit`). Edits `keyState`.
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
  K_MOUSE1,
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
import { gameClientState } from "../../host/game_client.ts";
import { sysError } from "../../platform/sys.ts";
import { cbufAddText, cmdAddCommand } from "../cmd.ts";
import { conPrintf, conToggleConsoleF } from "../console.ts";
import { conState } from "../console_state.ts";
import { type KeyState, keyState } from "./key_state.ts";
import { KEY_COUNT, keyKeynumToString } from "./tables.ts";
import {
  keyBindCommand,
  keyBindListCommand,
  keyGetBinding,
  keyUnbindAllCommand,
  keyUnbindCommand,
} from "./bindings.ts";
import {
  historyInit,
  keyConsoleKey,
  keyInitPaste,
  keyIsConsoleActive,
  keyMessageKey,
} from "./editor.ts";

// The client program took the last Escape press (no other key pressed since),
// and has yet to hear its release
let escapeSwallowed = false;
let escapeHeldByProgram = false;

const consoleKeys: Uint8Array = new Uint8Array(KEY_COUNT);
const menuBound: Uint8Array = new Uint8Array(KEY_COUNT);
const keyShift: Uint16Array = new Uint16Array(KEY_COUNT);

// The tables are constants: which keys the console takes, what Shift makes of
// each, and which keys the menu binds.
consoleKeys.fill(0);
for (let i = 32; i < 128; i++) {
  consoleKeys[i] = 1;
}

consoleKeys[K_ENTER] = 1;
consoleKeys[K_TAB] = 1;
consoleKeys[K_LEFTARROW] = 1;
consoleKeys[K_RIGHTARROW] = 1;
consoleKeys[K_UPARROW] = 1;
consoleKeys[K_DOWNARROW] = 1;
consoleKeys[K_DPAD_UP] = 1;
consoleKeys[K_DPAD_DOWN] = 1;
consoleKeys[K_DPAD_LEFT] = 1;
consoleKeys[K_DPAD_RIGHT] = 1;
consoleKeys[K_BACKSPACE] = 1;
consoleKeys[K_COMMAND] = 1; // Ironwail
consoleKeys[K_CTRL] = 1; // QuakeSpasm: Ctrl, Ins, Del, Home and End edit the line
consoleKeys[K_INS] = 1;
consoleKeys[K_DEL] = 1;
consoleKeys[K_HOME] = 1;
consoleKeys[K_END] = 1;
consoleKeys[K_PGUP] = 1;
consoleKeys[K_PGDN] = 1;
consoleKeys[K_SHIFT] = 1;
consoleKeys[K_MWHEELUP] = 1;
consoleKeys[K_MWHEELDOWN] = 1;
// QuakeSpasm: the keypad's keys are the console's too
for (let i = K_KP_SLASH; i <= K_KP_DEL; i++) {
  consoleKeys[i] = 1;
}
consoleKeys[96] = 0; // '`'
consoleKeys[126] = 0; // '~'

for (let i = 0; i < KEY_COUNT; i++) {
  keyShift[i] = i;
}

for (let i = 97; i <= 122; i++) { // 'a' to 'z'
  keyShift[i] = i - 32; // to uppercase
}

keyShift[49] = 33; // '1' -> '!'
keyShift[50] = 64; // '2' -> '@'
keyShift[51] = 35; // '3' -> '#'
keyShift[52] = 36; // '4' -> '$'
keyShift[53] = 37; // '5' -> '%'
keyShift[54] = 94; // '6' -> '^'
keyShift[55] = 38; // '7' -> '&'
keyShift[56] = 42; // '8' -> '*'
keyShift[57] = 40; // '9' -> '('
keyShift[48] = 41; // '0' -> ')'
keyShift[45] = 95; // '-' -> '_'
keyShift[61] = 43; // '=' -> '+'
keyShift[44] = 60; // ',' -> '<'
keyShift[46] = 62; // '.' -> '>'
keyShift[47] = 63; // '/' -> '?'
keyShift[59] = 58; // ';' -> ':'
keyShift[39] = 34; // '\'' -> '"'
keyShift[91] = 123; // '[' -> '{'
keyShift[93] = 125; // ']' -> '}'
keyShift[96] = 126; // '`' -> '~'
keyShift[92] = 124; // '\\' -> '|'

menuBound.fill(0);
menuBound[K_ESCAPE] = 1;
for (let i = 0; i < 12; i++) {
  menuBound[K_F1 + i] = 1;
}

// The game client's menu, as the key dispatch reaches it.
function menuKeydown(key: number): void {
  const client = gameClientState.client;
  if (client !== null) client.keydown(key);
}

function menuKeyRepeats(key: number): boolean {
  const client = gameClientState.client;
  return client !== null && client.keyRepeats(key);
}

function menuToggle(): void {
  const client = gameClientState.client;
  if (client !== null) client.toggleMenu();
}

/** Optional client/screen hooks supplied to `keySetExternals`. */
export interface KeyExternals {
  /** Client connection and demo-playback state. */
  cls?: KeyState["cls"];
  /** Temporarily overrides the 2D canvas scale (`0` restores automatic scaling). */
  drawSetCanvasScale?: (scale: number) => void;
  /** Console scale cvar reference (`scr_conscale`). */
  scr_conscale?: { value: number };
}

/** Replaces any supplied client/screen external hooks. */
export function keySetExternals(externals: KeyExternals): void {
  if (externals.cls !== undefined) keyState.cls = externals.cls;
  if (externals.drawSetCanvasScale !== undefined) {
    keyState.setCanvasScale = externals.drawSetCanvasScale;
  }
  if (externals.scr_conscale !== undefined) {
    keyState.scrConscale = externals.scr_conscale;
  }
}

/** Enters modal message capture mode until answered by key or UI choice. */
export function keyBeginModal(callback: (yes: boolean) => void): void {
  keyState.modalCallback = callback;
  keyState.modalYes = false;
  keyState.keyCount = -1; // wait for a key down and up
}

/** Returns true while a modal message callback is awaiting an answer. */
export function keyModalActive(): boolean {
  return keyState.modalCallback !== null;
}

/** True while `key` is held. */
export function keyIsDown(key: number): boolean {
  return keyState.keyDown[key] === 1;
}

/** Returns the currently highlighted modal choice (`true` = YES, `false` = NO). */
export function keyModalYes(): boolean {
  return keyState.modalYes;
}

/** Sets the highlighted modal choice. */
export function keySetModalYes(yes: boolean): void {
  keyState.modalYes = yes;
}

function endModal(yes: boolean): void {
  const callback = keyState.modalCallback;
  keyState.modalCallback = null;
  if (callback !== null) {
    callback(yes);
  }
}

/**
 * Answers the modal message from a key event (`scrModalMessage`'s wait loop):
 * y/n/Escape answer, Enter takes the highlighted choice, arrows move it.
 */
function modalKeyEvent(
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
  let answer = keyState.keyLastPress;
  if (text !== undefined && text !== 0) answer = text | 32;

  // Only a press answers: the release has no character, and would
  // answer by place after a press typed something else.
  if (down && (answer === 121 || answer === 110 || answer === K_ESCAPE)) { // 'y', 'n'
    endModal(answer === 121);
  } else if (press && placeKey === K_ENTER) {
    endModal(keyState.modalYes);
  } else if (
    press && (placeKey === K_LEFTARROW || placeKey === K_RIGHTARROW ||
      placeKey === K_UPARROW || placeKey === K_DOWNARROW)
  ) {
    keyState.modalYes = !keyState.modalYes;
    keyState.keyCount = -1;
  } else {
    keyState.keyCount = -1;
  }
}

/**
 * Initializes history and the paste listener, and registers `bind`, `unbind`,
 * `unbindall`, and `bindlist` (`WinQuake/keys.c` `Key_Init`).
 */
export function keyInit(): void {
  historyInit();
  keyInitPaste();

  cmdAddCommand("bind", () => keyBindCommand());
  cmdAddCommand("unbind", () => keyUnbindCommand());
  cmdAddCommand("unbindall", () => keyUnbindAllCommand());
  cmdAddCommand("bindlist", () => keyBindListCommand());
}

/**
 * Offers the client program a finger as K_MOUSE1, from the device of that
 * number: true when it swallowed it. No binding runs either way; the touch
 * controls have what a program leaves. As any key does, a press between two
 * Escapes lets the program have the second.
 */
export function keyOfferTouch(down: boolean, device: number): boolean {
  if (down) {
    if (keyState.keyDest !== key_game) return false;
    escapeSwallowed = false;
  }
  const hook = keyState.csqcKeyHook;
  return hook !== null && hook(down, K_MOUSE1, 0, device);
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
export function keyEvent(key: number, down: boolean, text?: number): void {
  // Ironwail Key_EventWithKeycode: ignore stray key-up events.
  if (!down && keyState.keyDown[key] !== 1) {
    return;
  }

  const wasDown = keyState.keyDown[key] === 1;
  keyState.keyDown[key] = down ? 1 : 0;

  if (!down) {
    keyState.keyRepeats[key] = 0;
  }

  keyState.keyLastPress = key;
  keyState.keyCount++;

  if (keyState.keyCount <= 0) {
    // scrModalMessage's wait loop
    if (keyState.modalCallback !== null) {
      modalKeyEvent(key, down, wasDown, text);
    }

    return; // just catching keys
  }

  // Update auto-repeat status.
  if (down) {
    keyState.keyRepeats[key]++;
    if (
      key !== K_BACKSPACE && key !== K_PAUSE && keyState.keyRepeats[key] > 1
    ) {
      // QuakeSpasm lets console editing keys repeat; Ironwail lets menu arrows repeat.
      if (
        !(consoleKeys[key] === 1 && keyIsConsoleActive()) &&
        !(keyState.keyDest === key_menu && menuKeyRepeats(key))
      ) {
        return; // ignore most autorepeats
      }
    }

    if (key >= 200 && key < K_KP_SLASH) { // mouse, joystick and pad
      const binding = keyGetBinding(key);
      if (binding === null || binding.length === 0) {
        conPrintf(
          keyKeynumToString(key) + " is unbound, hit F4 to set.\n",
        );
      }
    }
  }

  if (key === K_SHIFT) {
    keyState.shiftDown = down;
  }

  if (down && key !== K_ESCAPE) escapeSwallowed = false;

  // Handle escape specially so the user can never unbind it.
  if (key === K_ESCAPE) {
    if (!down) {
      // the program that took the press hears its release
      if (escapeHeldByProgram) {
        escapeHeldByProgram = false;
        const hook = keyState.csqcKeyHook;
        if (hook !== null) hook(false, key, 0);
      }
      return;
    }

    // QuakeSpasm: Shift+Escape opens or closes the console from anywhere
    if (keyState.keyDown[K_SHIFT] === 1) {
      conToggleConsoleF();
      return;
    }

    // FTEQW Key_Event: in the game the client program may take Escape (to
    // close a screen of its own) before the menu opens; Shift+Escape, above,
    // it never sees. Deviation: a second Escape in a row, with no other key
    // pressed between, always reaches the menu, so a program can't trap a
    // player who has no Shift (touch, a gamepad, the browser's Back). Except
    // for the page's own game's program (csqcKeyOwn, set from where its file
    // came from, never by a program, server or link): a menu of its own that
    // opens and closes on Escape needs both presses, and that game's maker
    // has no one to trap.
    const hook = keyState.csqcKeyHook;
    if (
      keyState.keyDest === key_game && hook !== null &&
      (!escapeSwallowed || keyState.csqcKeyOwn) &&
      hook(true, key, 0) === true
    ) {
      escapeSwallowed = true;
      escapeHeldByProgram = true;
      return;
    }
    escapeSwallowed = false;

    const dest = keyState.keyDest;
    switch (dest) {
      case key_message:
        keyMessageKey(key);
        break;
      case key_menu:
        menuKeydown(key);
        break;
      case key_game:
      case key_console:
        menuToggle();
        break;
      default: {
        const _exhaustive: never = dest;
        sysError("Bad key_dest");
      }
    }

    return;
  }

  // Quakespasm-Spiked CSQC_HandleKeyEvent: the client program may swallow a
  // key in the game, or any release. Deviation: the console's key is never
  // offered, so a program cannot trap the player (Escape: above).
  // FTEQW also gives a press the character it types (CSQC_InputEvent's
  // second parameter, which Quakespasm-Spiked leaves 0).
  const csqcHook = keyState.csqcKeyHook;
  if (
    csqcHook !== null && (keyState.keyDest === key_game || !down) &&
    !isConsoleToggleKey(key) &&
    csqcHook(
        down,
        key,
        down && key >= 32 && key < 127 ? typedChar(key, text) : 0,
      ) === true
  ) {
    return;
  }

  // Key-up events only release button commands (leading '+'), even in console mode.
  if (!down) {
    const kb = keyGetBinding(key);
    if (kb !== null && kb.length > 0 && kb.charAt(0) === "+") {
      cbufAddText("-" + kb.substring(1) + " " + key + "\n");
    }

    const shifted = keyShift[key];
    if (shifted !== key) {
      const kb2 = keyGetBinding(shifted);
      if (kb2 !== null && kb2.length > 0 && kb2.charAt(0) === "+") {
        cbufAddText("-" + kb2.substring(1) + " " + key + "\n");
      }
    }

    return;
  }

  // During demo playback, most keys bring up the main menu. Tab does not,
  // so the scores can be shown (QuakeSpasm, Ironwail; WinQuake has no
  // exemption).
  if (
    keyState.cls.demoplayback && consoleKeys[key] === 1 &&
    keyState.keyDest === key_game && key !== K_TAB
  ) {
    menuToggle();
    return;
  }

  // If not a console key, send the binding to the command buffer regardless of mode.
  if (
    (keyState.keyDest === key_menu && menuBound[key] === 1) ||
    (keyState.keyDest === key_console && consoleKeys[key] !== 1) ||
    (keyState.keyDest === key_game &&
      (!conState.conForcedUp || consoleKeys[key] !== 1))
  ) {
    const kb = keyGetBinding(key);
    if (kb !== null && kb.length > 0) {
      if (kb.charAt(0) === "+") {
        // Button commands add keynum as a parameter.
        cbufAddText(kb + " " + key + "\n");
      } else {
        cbufAddText(kb);
        cbufAddText("\n");
      }
    }

    return;
  }

  // QuakeSpasm Key_Console and Key_Message: KP_ENTER is Enter. Here every
  // keypad key that reaches the console or chat is its plain key. The menus
  // get the keypad key, so the Keys menu can bind it; the browser driver
  // sends menus the plain key otherwise (web_input.ts inKeypadKey).
  const plain = keyState.keyDest === key_menu ? 0 : keypadPlainKey(key);
  const translatedKey = plain !== 0 ? plain : typedChar(key, text);
  const dest = keyState.keyDest;
  switch (dest) {
    case key_message:
      keyMessageKey(translatedKey);
      break;
    case key_menu:
      menuKeydown(translatedKey);
      break;
    case key_game:
    case key_console:
      keyConsoleKey(
        translatedKey,
        keyState.keyDown[K_CTRL] === 1,
        keyState.keyDown[K_SHIFT] === 1,
      );
      break;
    default: {
      const _exhaustive: never = dest;
      sysError("Bad key_dest");
    }
  }
}

/** The key code a press types: the browser's character, else the US table. */
function typedChar(key: number, text: number | undefined): number {
  if (text !== undefined && key >= 32 && key < 127) return text;
  return keyState.shiftDown ? keyShift[key] : key;
}

/** Whether key is bound to toggleconsole, in any case */
function isConsoleToggleKey(key: number): boolean {
  const kb = keyGetBinding(key);
  return kb !== null && kb.trimStart().toLowerCase().startsWith(
    "toggleconsole",
  );
}

/** Clears all held key flags and repeat counts (`WinQuake/keys.c` `Key_ClearStates`). */
export function keyClearStates(): void {
  keyState.keyDown.fill(0);
  keyState.keyRepeats.fill(0);
}

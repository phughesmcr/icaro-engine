/**
 * Key and console line-edit state (`WinQuake/keys.c`, `WinQuake/keys.h`), plus
 * the QuakeSpasm/Ironwail line-edit cursor and insert toggle. Keeps zero
 * runtime imports so console, keys, and game modules can share it without
 * perturbing load order.
 *
 * Origin: WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c; Quakespasm-Spiked Quake/keys.c
 *
 * @module
 */

import type { KeyDest } from "../../platform/ports/input_port.ts";

/** Key and line-edit state owned by `keys.ts` (`WinQuake/keys.h` globals). */
export interface KeyState {
  /**
   * Cursor index in `keyLines[editLine]` (`1`: right after the `"]"` prompt).
   * @see WinQuake/keys.c key_linepos
   */
  keyLinePos: number;
  /**
   * True while `K_SHIFT` is held down.
   * @see WinQuake/keys.c shift_down
   */
  shiftDown: boolean;
  /**
   * Most recent key code passed to `keyEvent` (`scrModalMessage` waits on it).
   * @see WinQuake/keys.c key_lastpress
   */
  keyLastPress: number;
  /**
   * Insert/overwrite editing toggle (`1` = insert, `0` = overwrite; QuakeSpasm).
   * @see QuakeSpasm Quake/keys.c key_insert
   */
  keyInsert: number;
  /**
   * Index of the active edit row in `keyLines`.
   * @see WinQuake/keys.c edit_line
   */
  editLine: number;
  /**
   * Index of the `keyLines` row reached via Up/Down history recall.
   * @see WinQuake/keys.c history_line
   */
  historyLine: number;
  /**
   * Active keyboard destination: `key_game`, `key_console`, `key_message`, or `key_menu`.
   * @see WinQuake/keys.c key_dest
   */
  keyDest: KeyDest;
  /**
   * Incremented on every key event; `-1` while a modal prompt waits.
   * @see WinQuake/keys.c key_count
   */
  keyCount: number;
  /**
   * Chat line currently being composed (`messagemode` / `messagemode2`).
   * @see WinQuake/keys.c chat_buffer
   */
  chatBuffer: string;
  /**
   * True when `chatBuffer` targets team chat (`messagemode2`).
   * @see WinQuake/keys.c team_message
   */
  teamMessage: boolean;
  /**
   * Not in C: the client program's CSQC_InputEvent for a key (down or up, the
   * key's native number and, for a press of a printable key, the character it
   * types), set while a program with one is loaded. A true return swallows the
   * key.
   * @see Quakespasm-Spiked Quake/keys.c CSQC_HandleKeyEvent
   */
  csqcKeyHook:
    | ((down: boolean, key: number, unicode: number) => boolean)
    | null;
}

/** Creates a fresh, isolated `KeyState` with fixed V8 field order. */
export function createKeyState(): KeyState {
  return {
    keyLinePos: 1,
    shiftDown: false,
    keyLastPress: 0,
    keyInsert: 1,
    editLine: 0,
    historyLine: 0,
    keyDest: 0, // key_game (input_port.ts); literal keeps zero runtime imports
    keyCount: 0,
    chatBuffer: "",
    teamMessage: false,
    csqcKeyHook: null,
  };
}

/** Default key and line-edit state backing the C-named `Key_*` facade. */
export const keyState: KeyState = createKeyState();

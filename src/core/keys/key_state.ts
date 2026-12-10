/**
 * Key and console line-edit state (`WinQuake/keys.c`, `WinQuake/keys.h`), plus
 * the QuakeSpasm/Ironwail line-edit cursor and insert toggle. Keeps zero
 * runtime imports so console, keys, and game modules can share it without
 * perturbing load order.
 *
 * Origin: WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c
 *
 * @module
 */

import type { keydest_t } from "../../platform/ports/input_port.ts";

export type { keydest_t };

/** Key and line-edit state owned by `keys.ts` (`WinQuake/keys.h` globals). */
export interface key_state_t {
  /** Cursor index in `key_lines[edit_line]` (`1`: right after the `"]"` prompt). */
  key_linepos: number;
  /** True while `K_SHIFT` is held down. */
  shift_down: boolean;
  /** Most recent key code passed to `Key_Event` (`SCR_ModalMessage` waits on it). */
  key_lastpress: number;
  /** Insert/overwrite editing toggle (`1` = insert, `0` = overwrite; QuakeSpasm). */
  key_insert: number;
  /** Index of the active edit row in `key_lines`. */
  edit_line: number;
  /** Index of the `key_lines` row reached via Up/Down history recall. */
  history_line: number;
  /** Active keyboard destination: `key_game`, `key_console`, `key_message`, or `key_menu`. */
  key_dest: keydest_t;
  /** Incremented on every key event; `-1` while a modal prompt waits. */
  key_count: number;
  /** Chat line currently being composed (`messagemode` / `messagemode2`). */
  chat_buffer: string;
  /** True when `chat_buffer` targets team chat (`messagemode2`). */
  team_message: boolean;
}

/** Creates a fresh, isolated `key_state_t` with fixed V8 field order. */
export function createKeyState(): key_state_t {
  return {
    key_linepos: 1,
    shift_down: false,
    key_lastpress: 0,
    key_insert: 1,
    edit_line: 0,
    history_line: 0,
    key_dest: 0, // key_game (input_port.ts); literal keeps zero runtime imports
    key_count: 0,
    chat_buffer: "",
    team_message: false,
  };
}

/** Default key and line-edit state backing the C-named `Key_*` facade. */
export const key_state: key_state_t = createKeyState();

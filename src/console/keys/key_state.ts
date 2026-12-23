/**
 * Key and console line-edit state (`WinQuake/keys.c`, `WinQuake/keys.h`), plus
 * the QuakeSpasm/Ironwail line-edit cursor and insert toggle, the console's
 * edit lines, the key binding tables, held keys, the modal prompt and paste
 * bookkeeping. Imports only the table sizes (`tables.ts`, which imports only
 * key codes) so console, keys, and game modules can share it without
 * perturbing load order.
 *
 * Origin: WinQuake/keys.c; WinQuake/keys.h; QuakeSpasm Quake/keys.c; Ironwail Quake/keys.c; Quakespasm-Spiked Quake/keys.c
 *
 * @module
 */

import type { KeyDest } from "../../platform/key_codes.ts";
import { CMDLINES, KEY_BINDMAPS, KEY_COUNT, MAXCMDLINE } from "./tables.ts";

/** Key and line-edit state owned by `keys.ts` (`WinQuake/keys.h` globals). */
export interface KeyState {
  /**
   * `CMDLINES` console edit/history rows, each a NUL-terminated `Uint8Array(MAXCMDLINE)`.
   * @see WinQuake/keys.c key_lines
   */
  readonly keyLines: Uint8Array[];
  /**
   * `KEY_COUNT` keybinding command strings (`null` or `""` when unbound).
   * @see WinQuake/keys.c keybindings
   */
  readonly keybindings: (string | null)[];
  /**
   * The client program's own binds, `KEY_BINDMAPS` tables of `KEY_COUNT`
   * slots, looked up before `keybindings`; never saved and dropped when the
   * program unloads.
   */
  readonly keyLayers: (string | null)[][];
  /**
   * The two bind maps of `keyLayers` looked up, in order.
   * @see Quakespasm-Spiked Quake/keys.c key_bindmap
   */
  readonly keyLayerMaps: [number, number];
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
   * key's native number, for a press of a printable key the character it
   * types, and the device: 0, or a finger's number from 1), set while a program
   * with one is loaded. A true return swallows the key.
   * @see Quakespasm-Spiked Quake/keys.c CSQC_HandleKeyEvent
   */
  csqcKeyHook:
    | ((
      down: boolean,
      key: number,
      unicode: number,
      device?: number,
    ) => boolean)
    | null;
  /**
   * Not in C: the program behind `csqcKeyHook` is the page's own game's (it was
   * built for that game, and the program is that game's, not a server's or an
   * added pak's), so it is offered every Escape, not every other. Set by the
   * loader alone, from where the program's file came from.
   */
  csqcKeyOwn: boolean;
  /** True while a key is held (`WinQuake/keys.c` `keydown`), per key slot. */
  readonly keyDown: Uint8Array;
  /** Auto-repeat counters per key slot, incremented on held presses (`key_repeats`). */
  readonly keyRepeats: Int32Array;
  /**
   * scrModalMessage spins on Sys_SendKeyEvents until key_lastpress is 'y', 'n'
   * or escape. A browser cannot block, so the dialog registers a callback here
   * and `keyEvent` finishes it asynchronously.
   */
  modalCallback: ((yes: boolean) => void) | null;
  /**
   * Deliberate deviation (web-only input): the dialog also offers a YES / NO
   * choice so gamepads, XR controllers, and touch can answer it. Starts on NO
   * so the Enter that opened the dialog cannot confirm it.
   */
  modalYes: boolean;
  /** Paste events delivered so far; the clipboard fallback read skips when one arrived. */
  pasteEvents: number;
  /** The document the paste listener is registered on, so it is added once. */
  pasteDocument: object | null;
  /** Client connection and demo-playback state (`keySetExternals`). */
  cls: { state: number; demoplayback: boolean; signon: number };
  /** Overrides the 2D canvas scale (`0` restores automatic scaling). */
  setCanvasScale: ((scale: number) => void) | null;
  /** Console scale cvar (`scr_conscale`). */
  scrConscale: { value: number };
}

/** Creates a fresh, isolated `KeyState` with fixed V8 field order. */
export function createKeyState(): KeyState {
  const keyLines: Uint8Array[] = [];
  for (let i = 0; i < CMDLINES; i++) keyLines.push(new Uint8Array(MAXCMDLINE));
  return {
    keyLines,
    keybindings: new Array<string | null>(KEY_COUNT).fill(null),
    keyLayers: Array.from(
      { length: KEY_BINDMAPS },
      () => new Array<string | null>(KEY_COUNT).fill(null),
    ),
    keyLayerMaps: [0, 1],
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
    csqcKeyOwn: false,
    keyDown: new Uint8Array(KEY_COUNT),
    keyRepeats: new Int32Array(KEY_COUNT),
    modalCallback: null,
    modalYes: false,
    pasteEvents: 0,
    pasteDocument: null,
    cls: { state: 0, demoplayback: false, signon: 0 },
    setCanvasScale: null,
    scrConscale: { value: 0 },
  };
}

/** The key and line-edit state backing the C-named `Key_*` facade. */
export const keyState: KeyState = createKeyState();

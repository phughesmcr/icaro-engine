/**
 * Shared console layout and initialization state (`con_state`), collecting the
 * globals `console.c` / `console.h` expose onto one plain object under their C
 * names. Imports nothing so `keys.ts`, `console.ts`, and game modules can share
 * it without joining an import cycle; every field is initialized in fixed order
 * without accessors because `Con_DrawConsole` and `Con_DrawNotify` read it each
 * frame.
 *
 * Origin: WinQuake/console.c; WinQuake/console.h
 *
 * @module
 */

/** Console layout and initialization state (WinQuake `console.h` / `console.c`). */
export interface con_state_t {
  /** Characters across the screen. */
  con_linewidth: number;
  /** True when the console is forced full-screen because no entities are active. */
  con_forcedup: boolean;
  /** Total lines in the console scrollback ring. */
  con_totallines: number;
  /** Lines scrolled up from the bottom of the buffer. */
  con_backscroll: number;
  /** Pixel height of the visible console overlay. */
  con_vislines: number;
  /** True once `Con_Init` has finished initializing the console. */
  con_initialized: boolean;
  /** Scan lines cleared for transparent notify lines at the top of the screen. */
  con_notifylines: number;
}

/** Creates a fresh `con_state_t` instance for isolated console systems. */
export function createConState(): con_state_t {
  return {
    con_linewidth: 0,
    con_forcedup: false,
    con_totallines: 0,
    con_backscroll: 0,
    con_vislines: 0,
    con_initialized: false,
    con_notifylines: 0,
  };
}

/** The console state (WinQuake console.h / console.c globals). */
export const con_state: con_state_t = createConState();

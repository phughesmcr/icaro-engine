// Origin: WinQuake/console.c; WinQuake/console.h
// The console globals console.c defines and console.h extern's. In C each is
// a plain global; here they are the fields of one object console.ts owns,
// under the C names, so the code still reads against the reference.
//
// This module imports nothing, so keys.ts and console.ts (which import each
// other) and the game modules can all import it without joining that cycle
// or changing which modules load, or in which order. The object is plain
// data, every field initialised here in a fixed order and none behind an
// accessor: Con_DrawConsole and Con_DrawNotify read these fields every frame.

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

/** The console state (WinQuake console.h / console.c globals). */
export const con_state: con_state_t = {
  con_linewidth: 0,
  con_forcedup: false,
  con_totallines: 0,
  con_backscroll: 0,
  con_vislines: 0,
  con_initialized: false,
  con_notifylines: 0,
};

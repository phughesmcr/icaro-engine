/**
 * Shared console layout and initialization state (`conState`), collecting the
 * globals `console.c` / `console.h` expose onto one plain object. Imports
 * nothing so `keys.ts`, `console.ts`, and game modules can share it without
 * joining an import cycle; every field is initialized in fixed order
 * without accessors because `conDrawConsole` and `conDrawNotify` read it each
 * frame.
 *
 * Origin: WinQuake/console.c; WinQuake/console.h
 *
 * @module
 */

/** Console layout and initialization state (WinQuake `console.h` / `console.c`). */
export interface ConState {
  /**
   * Characters across the screen.
   * @see WinQuake/console.c con_linewidth
   */
  conLineWidth: number;
  /**
   * True when the console is forced full-screen because no entities are active.
   * @see WinQuake/console.c con_forcedup
   */
  conForcedUp: boolean;
  /**
   * Total lines in the console scrollback ring.
   * @see WinQuake/console.c con_totallines
   */
  conTotalLines: number;
  /**
   * Lines scrolled up from the bottom of the buffer.
   * @see WinQuake/console.c con_backscroll
   */
  conBackscroll: number;
  /**
   * Pixel height of the visible console overlay.
   * @see WinQuake/console.c con_vislines
   */
  conVisLines: number;
  /**
   * True once `conInit` has finished initializing the console.
   * @see WinQuake/console.c con_initialized
   */
  conInitialized: boolean;
  /**
   * Scan lines cleared for transparent notify lines at the top of the screen.
   * @see WinQuake/console.c con_notifylines
   */
  conNotifyLines: number;
  /**
   * Not in C: CSS pixels from the top of the screen that the client program's
   * HUD keeps for itself (`csqc/screen_area.ts`); the notify lines and the
   * centre print start below.
   */
  conHudTop: number;
  /**
   * True while `conSafePrintf` prints: the screen isn't redrawn per line
   * (`Con_SafePrintf`'s `inupdate` guard).
   */
  conSafePrint: boolean;
}

/** Creates a fresh `ConState` instance for isolated console systems. */
export function createConState(): ConState {
  return {
    conLineWidth: 0,
    conForcedUp: false,
    conTotalLines: 0,
    conBackscroll: 0,
    conVisLines: 0,
    conInitialized: false,
    conNotifyLines: 0,
    conHudTop: 0,
    conSafePrint: false,
  };
}

/** The console state (WinQuake console.h / console.c globals). */
export const conState: ConState = createConState();

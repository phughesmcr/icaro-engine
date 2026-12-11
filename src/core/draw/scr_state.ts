// Origin: WinQuake/gl_screen.c; WinQuake/screen.h
// The screen globals gl_screen.c defines (screen.h extern's scr_con_current
// and scr_disabled_for_loading). In C each is a plain global; here they are
// the fields of one object gl_screen.ts owns, under the C names, so the code
// still reads against the reference.
//
// It also holds scr_viewsize (screen.h extern), which view.ts, sbar.ts and
// the menus read as well as gl_screen.ts.
//
// This module imports only trust.ts, which imports nothing, so gl_screen.ts, menu.ts and the other client
// modules (which import each other) can all import it without joining that
// cycle or changing which modules load, or in which order. The object is plain
// data, every field initialised here in a fixed order and none behind an
// accessor. scrBeginLoadingPlaque, scrEndLoadingPlaque and the console slide
// change these mid-frame, so code reads them afresh rather than caching them.

import { URL_SAFE } from "../../platform/trust.ts";

export interface ScrState {
  /**
   * pixel lines of the console on screen; slides towards scrConlines
   * @see WinQuake/gl_screen.c scr_con_current
   */
  scrConCurrent: number;
  /**
   * ready to draw
   * @see WinQuake/gl_screen.c scr_initialized
   */
  scrInitialized: boolean;
  /**
   * screen updates are off while a map loads (scrBeginLoadingPlaque)
   * @see WinQuake/gl_screen.c scr_disabled_for_loading
   */
  scrDisabledForLoading: boolean;
  /**
   * draw the loading plaque on the next update
   * @see WinQuake/gl_screen.c scr_drawloading
   */
  scrDrawloading: boolean;
  /** web-only: an agent step that draws nothing (Agent_Step's render false) */
  scrSkipdraw: boolean;
}

/** The screen state (GLQuake screen.h / gl_screen.c globals). */
export const scrState: ScrState = {
  scrConCurrent: 0,
  scrInitialized: false,
  scrDisabledForLoading: false,
  scrDrawloading: false,
  scrSkipdraw: false,
};

/** gl_screen.c scr_viewsize, the "viewsize" cvar (SCR_Init registers it) */
export const scr_viewsize = {
  name: "viewsize",
  string: "100",
  value: 100,
  archive: true,
  flags: URL_SAFE,
};

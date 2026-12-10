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
// accessor. SCR_BeginLoadingPlaque, SCR_EndLoadingPlaque and the console slide
// change these mid-frame, so code reads them afresh rather than caching them.

import { URL_SAFE } from "../../platform/trust.ts";

export interface scr_state_t {
  /** pixel lines of the console on screen; slides towards scr_conlines */
  scr_con_current: number;
  /** ready to draw */
  scr_initialized: boolean;
  /** screen updates are off while a map loads (SCR_BeginLoadingPlaque) */
  scr_disabled_for_loading: boolean;
  /** draw the loading plaque on the next update */
  scr_drawloading: boolean;
  /** web-only: an agent step that draws nothing (Agent_Step's render false) */
  scr_skipdraw: boolean;
}

/** The screen state (GLQuake screen.h / gl_screen.c globals). */
export const scr_state: scr_state_t = {
  scr_con_current: 0,
  scr_initialized: false,
  scr_disabled_for_loading: false,
  scr_drawloading: false,
  scr_skipdraw: false,
};

/** gl_screen.c scr_viewsize, the "viewsize" cvar (SCR_Init registers it) */
export const scr_viewsize = {
  name: "viewsize",
  string: "100",
  value: 100,
  archive: true,
  flags: URL_SAFE,
};

// The status bar global sbar.c defines and screen.h extern's. In C it is a
// plain global; here it is a field of an object sbar.js owns, under the C
// name, so the code still reads against the reference.
//
// This module imports nothing, so sbar.js, gl_screen.ts (which writes it in
// SCR_CalcRefdef) and the tests can all import it without joining the client
// import cycle. The object is plain data with no accessor.

export interface sbar_state_t {
  /**
   * Scan lines to draw: 0, 24 or 48 at the 320-wide status-bar scale.
   * gl_screen.ts keeps its own copy, scaled and zeroed for translucent and
   * modern HUDs, to size the view; this one chooses what Sbar_Draw draws.
   */
  sb_lines: number;
}

/** The status bar state (WinQuake sbar.c globals). */
export const sbar_state: sbar_state_t = {
  sb_lines: 0,
};

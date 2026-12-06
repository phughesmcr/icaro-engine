// Origin: WinQuake/sbar.c
// The status bar globals sbar.c defines that more than one module uses. In C
// they are plain globals; here they are fields of one object, under the C
// names, so the code still reads against the reference.
//
// This module imports nothing, so the status bar modules, gl_screen_hud.ts
// (which writes sb_lines in SCR_CalcRefdef) and the tests can all import it
// without joining the client import cycle. The object is plain data with no
// accessor.

export interface sbar_state_t {
  /**
   * Scan lines to draw: 0, 24 or 48 at the 320-wide status-bar scale.
   * gl_screen.ts keeps its own copy, scaled and zeroed for translucent and
   * modern HUDs, to size the view; this one chooses what Sbar_Draw draws.
   */
  sb_lines: number;
  /**
   * Write-only, kept so the sbar.c reset sites still map 1:1. Its reader, the
   * `sb_updates >= vid.numpages` early-out in Sbar_Draw, is left out: the
   * canvas overlay is cleared every frame, so the HUD must redraw every frame.
   */
  sb_updates: number;
  /** Whether +showscores is held */
  sb_showscores: boolean;
}

/** The status bar state (WinQuake sbar.c globals). */
export const sbar_state: sbar_state_t = {
  sb_lines: 0,
  sb_updates: 0,
  sb_showscores: false,
};

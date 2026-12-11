// Origin: WinQuake/sbar.c
// The status bar globals sbar.c defines that more than one module uses. In C
// they are plain globals; here they are fields of one object, under the C
// names, so the code still reads against the reference.
//
// This module imports nothing, so the status bar modules, gl_screen_hud.ts
// (which writes sbLines in scrCalcRefdef) and the tests can all import it
// without joining the client import cycle. The object is plain data with no
// accessor.

export interface SbarState {
  /**
   * Scan lines to draw: 0, 24 or 48 at the 320-wide status-bar scale.
   * gl_screen.ts keeps its own copy, scaled and zeroed for translucent and
   * modern HUDs, to size the view; this one chooses what sbarDraw draws.
   */
  sbLines: number;
  /**
   * Write-only, kept so the sbar.c reset sites still map 1:1. Its reader, the
   * `sbUpdates >= vid.numpages` early-out in sbarDraw, is left out: the
   * canvas overlay is cleared every frame, so the HUD must redraw every frame.
   * @see WinQuake/sbar.c sb_updates
   */
  sbUpdates: number;
  /**
   * Whether +showscores is held
   * @see WinQuake/sbar.c sb_showscores
   */
  sbShowscores: boolean;
}

/** The status bar state (WinQuake sbar.c globals). */
export const sbarState: SbarState = {
  sbLines: 0,
  sbUpdates: 0,
  sbShowscores: false,
};

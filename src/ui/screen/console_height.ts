// Origin: WinQuake/gl_screen.c
// The console height: how far the console is down, its slide, and drawing
// it or the notify lines

import {
  conCheckResize,
  conDrawConsole,
  conDrawNotify,
} from "../../console/console.ts";
import { host_timescale } from "../../host/frame_cvars.ts";
import { cl, cls } from "../../client/session.ts";
import { gameClientState } from "../../host/game_client.ts";
import { scrState } from "../screen_state.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { conState } from "../../console/console_state.ts";
import { keyState } from "../../console/keys/key_state.ts";
import {
  key_console,
  key_game,
  key_message,
} from "../../platform/key_codes.ts";
import { SIGNONS } from "../../host/client_port.ts";
import { scr_conspeed } from "./cvars.ts";
import { _vid } from "./view_size.ts";

/** @see WinQuake/gl_screen.c scr_conlines */
let scrConlines = 0; // lines of console to display

let clearconsole = 0;
let clearnotify = 0;

/**
 * (exported for tests)
 * @see WinQuake/gl_screen.c SCR_SetUpToDrawConsole
 */
export function scrSetUpToDrawConsole(): void {
  conCheckResize();

  if (scrState.scrDrawloading) {
    return; // never a console with loading plaque
  }

  // decide on the height of the console
  const forcedup = !cl.worldmodel || cls.signon !== SIGNONS;
  conState.conForcedUp = forcedup;

  if (forcedup) {
    scrConlines = _vid.height; // full screen
    scrState.scrConCurrent = scrConlines;
  } else if (keyState.keyDest === key_console) {
    scrConlines = _vid.height / 2; // half screen
  } else {
    scrConlines = 0; // none visible
  }

  // johnfitz -- hostFrametime is scaled by host_timescale; undo that so the
  // console slides at the same speed at any timescale
  const timescale = host_timescale.value > 0 ? host_timescale.value : 1;

  if (scrConlines < scrState.scrConCurrent) {
    scrState.scrConCurrent -= scr_conspeed.value *
      hostTiming.hostFrametime /
      timescale; //johnfitz -- timescale
    if (scrConlines > scrState.scrConCurrent) {
      scrState.scrConCurrent = scrConlines;
    }
  } else if (scrConlines > scrState.scrConCurrent) {
    scrState.scrConCurrent += scr_conspeed.value *
      hostTiming.hostFrametime /
      timescale; //johnfitz -- timescale
    if (scrConlines < scrState.scrConCurrent) {
      scrState.scrConCurrent = scrConlines;
    }
  }

  if (clearconsole++ < _vid.numpages) {
    const client = gameClientState.client;
    if (client !== null) client.hudChanged();
  } else if (clearnotify++ < _vid.numpages) {
    // nothing
  } else {
    // con_notifylines = 0; -- handled via console module
  }
}

/** @see WinQuake/gl_screen.c SCR_DrawConsole */
export function scrDrawConsole() {
  if (scrState.scrConCurrent !== 0) {
    conDrawConsole(scrState.scrConCurrent, true);
    clearconsole = 0;
  } else {
    if (keyState.keyDest === key_game || keyState.keyDest === key_message) {
      conDrawNotify(); // only draw notify in game
    }
  }
}

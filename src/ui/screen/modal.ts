// Origin: WinQuake/gl_screen.c
// Modal prompts: the notify string and the yes/no dialog over the view

import { drawCharacter } from "../text.ts";
import { keyBeginModal, keyModalYes } from "../../console/keys/keys.ts";
import { cls } from "../../client/session.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { scrA11yHook } from "./center_print.ts";
import { _vid } from "./view_size.ts";

// Modal dialog
/** @see WinQuake/gl_screen.c scr_notifystring */
let scrNotifystring = "";
/** @see WinQuake/gl_screen.c scr_drawdialog */
export let scrDrawdialog = false;

/**
 * Displays a text string in the center of the screen and waits for a Y or N
 * keypress. C blocks and returns the answer; here the answer goes to callback
 * once keyEvent sees 'y', 'n' or escape.
 * @see WinQuake/gl_screen.c SCR_ModalMessage
 */
export function scrModalMessage(
  text: string,
  callback: (yes: boolean) => void,
): void {
  if (cls.state === 0) { // ca_dedicated
    callback(true);
    return;
  }

  if (scrA11yHook !== null) scrA11yHook(text, true);
  scrNotifystring = text;

  // draw a fresh screen
  scrDrawdialog = true;

  keyBeginModal(function (yes) {
    if (scrA11yHook !== null) scrA11yHook("", true); // answered
    scrDrawdialog = false;
    callback(yes);
  });
}

/** @see WinQuake/gl_screen.c SCR_DrawNotifyString */
export function scrDrawNotifyString() {
  let start = 0;
  let y = Math.floor(_vid.height * 0.35);

  while (start < scrNotifystring.length) {
    let l;
    for (l = 0; l < 40; l++) {
      if (
        start + l >= scrNotifystring.length ||
        scrNotifystring[start + l] === "\n"
      ) {
        break;
      }
    }

    const x = Math.floor((_vid.width - l * 8) / 2);
    for (let j = 0; j < l; j++) {
      drawCharacter(x + j * 8, y, scrNotifystring.charCodeAt(start + j));
    }

    y += 8;

    while (
      start < scrNotifystring.length && scrNotifystring[start] !== "\n"
    ) {
      start++;
    }

    if (start >= scrNotifystring.length) {
      break;
    }

    start++; // skip the \n
  }

  scrDrawYesNo(_vid.width >> 1, scrModalYesNoTop(), keyModalYes());
}

// Top of scrDrawNotifyString's YES / NO row: a blank line under the text
function scrModalYesNoTop() {
  const text = scrNotifystring;
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++; // '\n'
  }
  if (text.length > 0 && text.charCodeAt(text.length - 1) !== 10) {
    lines++;
  }

  return Math.floor(_vid.height * 0.35) + lines * 8 + 8;
}

/**
 * Which choice of scrModalMessage's YES / NO row is at a point in _vid
 * pixels: 1 for YES, 0 for NO, -1 for neither
 */
export function scrModalYesNoAt(x: number, y: number): 1 | 0 | -1 {
  return scrYesNoHit(x, y, _vid.width >> 1, scrModalYesNoTop());
}

const YESNO_HIT_WIDTH = 64; // each choice's tap box, either side of x

function scrDrawYesNoLabel(
  x: number,
  y: number,
  label: string,
  selected: boolean,
) {
  if (selected) {
    drawCharacter(x - 12, y, 12 + (Math.floor(hostTiming.realtime * 4) & 1));
  }

  for (let i = 0; i < label.length; i++) {
    drawCharacter(x + i * 8, y, label.charCodeAt(i) + (selected ? 0 : 128));
  }
}

/**
 * Deliberate deviation (web-only input): draws the YES / NO choice under a
 * yes/no prompt (scrModalMessage, the quit menu), with the blinking menu
 * cursor and white text on the selected one. x is the centre of the row and
 * y its top, in _vid pixels.
 */
export function scrDrawYesNo(x: number, y: number, yes: boolean): void {
  scrDrawYesNoLabel(x - 44, y, "YES", yes);
  scrDrawYesNoLabel(x + 24, y, "NO", !yes);
}

/**
 * Which choice of a YES / NO row drawn by scrDrawYesNo( rowx, rowy ) is at
 * the point x, y (same units): 1 for YES, 0 for NO, -1 for neither. Each
 * choice's tap box is a little larger than its text.
 */
export function scrYesNoHit(
  x: number,
  y: number,
  rowx: number,
  rowy: number,
): 1 | 0 | -1 {
  const above = touchMenuShown() ? 20 : 8; // a finger needs more
  if (y < rowy - above || y >= rowy + 8 + above) {
    return -1;
  }
  if (x >= rowx - YESNO_HIT_WIDTH && x < rowx) {
    return 1;
  }
  if (x >= rowx && x < rowx + YESNO_HIT_WIDTH) {
    return 0;
  }
  return -1;
}

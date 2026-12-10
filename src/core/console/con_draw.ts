/**
 * Console rendering helpers: command input line, top-of-screen notify overlay,
 * full console drop-down, scrollback clamping, and modal notify box.
 *
 * Origin: WinQuake/console.c; QuakeSpasm Quake/console.c
 *
 * @module
 */

import { key_console, key_message } from "../../platform/ports/input_port.ts";
import { MAXCMDLINE } from "../keys/key_tables.ts";
import type { key_state_t } from "../keys/key_state.ts";
import { type ConsoleBuffer, NUM_CON_TIMES } from "./con_buffer.ts";
import type { con_state_t } from "./con_state.ts";

const con_cursorspeed = 4;

interface GlobalWindowLike {
  window?: { innerHeight?: number } | null;
}

/** Reads viewport CSS height from `globalThis.window` without requiring DOM lib types. */
export function defaultViewportHeightCss(): number {
  const win = (globalThis as unknown as GlobalWindowLike).window;
  if (
    typeof win === "object" && win !== null &&
    typeof win.innerHeight === "number"
  ) {
    return win.innerHeight;
  }
  return 0;
}

/** Drawing callbacks read by `con_draw.ts` on each frame. */
export interface ConDrawExternals {
  /** Returns the virtual 2D canvas height in Quake pixels. */
  Draw_GetVirtualHeight: () => number;
  /** Returns the browser viewport height in CSS pixels (0 when headless). */
  getViewportHeightCss: () => number;
  /** Returns current engine realtime in seconds for cursor blink and notify aging. */
  getRealtime: () => number;
  /** Draws a single 8x8 console font glyph, or null when headless. */
  Draw_Character: ((x: number, y: number, num: number) => void) | null;
  /** Draws a string at `(x, y)` in 2D coordinates, or null when headless. */
  Draw_String: ((x: number, y: number, str: string) => void) | null;
  /** Draws the console background pic down to `lines` pixels, or null when headless. */
  Draw_ConsoleBackground: ((lines: number) => void) | null;
}

/**
 * The input line scrolls horizontally if typing goes beyond the right edge.
 * QuakeSpasm draws the text and then the cursor over it, so the cursor can sit
 * inside the line; id's version wrote the cursor into key_lines. At the end of
 * the line in insert mode the cursor blinks as in id's; elsewhere it is drawn
 * over the character on alternate frames, a block in insert mode and an
 * underscore in overwrite mode (QS has pictures for these).
 */
export function conDrawInput(
  state: con_state_t,
  ext: ConDrawExternals,
  keyState: key_state_t,
  keyLines: readonly Uint8Array[],
): void {
  if (keyState.key_dest !== key_console && state.con_forcedup === false) {
    return; // don't draw anything
  }

  const drawChar = ext.Draw_Character;
  if (drawChar === null) return;

  const text = keyLines[keyState.edit_line];
  const y = state.con_vislines - 16;

  // prestep if horizontally scrolling
  let scrollOffset = 0;
  if (keyState.key_linepos >= state.con_linewidth) {
    scrollOffset = 1 + keyState.key_linepos - state.con_linewidth;
  }

  // draw input string
  for (
    let i = 0;
    i < state.con_linewidth && scrollOffset + i < MAXCMDLINE &&
    text[scrollOffset + i] !== 0;
    i++
  ) {
    drawChar((i + 1) << 3, y, text[scrollOffset + i]);
  }

  // draw the cursor
  const blink = Math.floor(ext.getRealtime() * con_cursorspeed) & 1;
  const x = (keyState.key_linepos - scrollOffset + 1) << 3;
  if (keyState.key_insert !== 0 && text[keyState.key_linepos] === 0) {
    drawChar(x, y, 10 + blink);
  } else if (blink !== 0) {
    drawChar(x, y, keyState.key_insert !== 0 ? 11 : 95); // '_'
  }
}

/** QuakeSpasm: scrolls the console back (lines > 0) or forward */
export function conScroll(
  state: con_state_t,
  virtualHeight: number,
  lines: number,
): void {
  let backscroll = state.con_backscroll + lines;
  const maxscroll = state.con_totallines - (virtualHeight >> 3) - 1;
  if (backscroll > maxscroll) {
    backscroll = maxscroll;
  }
  if (backscroll < 0) {
    backscroll = 0;
  }
  state.con_backscroll = backscroll;
}

/** Draws the last few lines of output transparently over the game top */
export function conDrawNotify(
  buf: ConsoleBuffer,
  state: con_state_t,
  ext: ConDrawExternals,
  topCss: number,
  notifyTime: number,
  keyState: key_state_t,
): void {
  const drawChar = ext.Draw_Character;
  if (drawChar === null) return;

  // Deviation from the C: the touch controls' top buttons would hide the
  // notify lines (pickup messages), so start below them
  let notifyY = 0;
  if (topCss > 0) {
    const viewportHeight = ext.getViewportHeightCss();
    if (viewportHeight > 0) {
      notifyY = Math.ceil(
        topCss * ext.Draw_GetVirtualHeight() / viewportHeight,
      );
    }
  }
  const realtime = ext.getRealtime();
  const linewidth = state.con_linewidth;
  const totallines = state.con_totallines;
  const text = buf.text;

  for (
    let i = buf.current - NUM_CON_TIMES + 1;
    i <= buf.current;
    i++
  ) {
    if (i < 0) {
      continue;
    }

    const time = buf.times[i % NUM_CON_TIMES];
    if (time === 0) {
      continue;
    }

    const age = realtime - time;
    if (age > notifyTime) {
      continue;
    }

    const textStart = (i % totallines) * linewidth;

    for (let x = 0; x < linewidth; x++) {
      drawChar((x + 1) << 3, notifyY, text[textStart + x]);
    }

    notifyY += 8;
  }

  if (keyState.key_dest === key_message) {
    if (ext.Draw_String !== null) ext.Draw_String(8, notifyY, "say:");

    let x = 0;
    for (; x < keyState.chat_buffer.length; x++) {
      drawChar((x + 5) << 3, notifyY, keyState.chat_buffer.charCodeAt(x));
    }

    drawChar(
      (x + 5) << 3,
      notifyY,
      10 + (Math.floor(realtime * con_cursorspeed) & 1),
    );

    notifyY += 8;
  }

  if (notifyY > state.con_notifylines) {
    state.con_notifylines = notifyY;
  }
}

/**
 * Draws the console with the solid background.
 * The typing input line at the bottom should only be drawn if typing is allowed.
 */
export function conDrawConsole(
  buf: ConsoleBuffer,
  state: con_state_t,
  ext: ConDrawExternals,
  lines: number,
  drawinput: boolean,
  keyState: key_state_t,
  keyLines: readonly Uint8Array[],
): void {
  if (lines <= 0) {
    return;
  }

  // draw the background
  if (ext.Draw_ConsoleBackground !== null) ext.Draw_ConsoleBackground(lines);

  // draw the text
  state.con_vislines = lines;

  const rows = (lines - 16) >> 3; // rows of text to draw
  let y = lines - 16 - (rows << 3); // may start slightly negative
  const linewidth = state.con_linewidth;
  const totallines = state.con_totallines;
  const backscroll = state.con_backscroll;
  const drawChar = ext.Draw_Character;
  const text = buf.text;

  if (drawChar !== null) {
    for (
      let i = buf.current - rows + 1;
      i <= buf.current;
      i++, y += 8
    ) {
      let j = i - backscroll;
      if (j < 0) {
        j = 0;
      }

      const textStart = (j % totallines) * linewidth;

      for (let x = 0; x < linewidth; x++) {
        drawChar((x + 1) << 3, y, text[textStart + x]);
      }
    }
  }

  // draw the input prompt, user text, and cursor if desired
  if (drawinput === true) {
    conDrawInput(state, ext, keyState, keyLines);
  }
}

/**
 * Prints a framed startup warning box to the console (WinQuake `console.c` `Con_NotifyBox`).
 * Web deviation: does not block waiting for a keypress.
 */
export function conNotifyBox(
  printf: (fmt: string, ...args: unknown[]) => void,
  text: string,
): void {
  // during startup for sound / cd warnings
  printf(
    "\n\n\x1d\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1f\n",
  );
  printf(text);
  printf("Press a key.\n");
  printf(
    "\x1d\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1e\x1f\n",
  );

  // In browser, we can't block. This would need to be async.
  // For now, just print the notification.
}

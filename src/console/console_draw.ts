/**
 * Console rendering helpers: command input line, top-of-screen notify overlay,
 * full console drop-down, scrollback clamping, and modal notify box.
 *
 * Origin: WinQuake/console.c; QuakeSpasm Quake/console.c
 *
 * @module
 */

import { key_console, key_message } from "../platform/key_codes.ts";
import { MAXCMDLINE } from "./keys/tables.ts";
import type { KeyState } from "./keys/key_state.ts";
import { type ConsoleBuffer, NUM_CON_TIMES } from "./buffer.ts";
import type { ConState } from "./console_state.ts";

/** @see WinQuake/console.c con_cursorspeed */
const conCursorSpeed = 4;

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

/** Drawing callbacks read by `console_draw.ts` on each frame. */
export interface ConDrawExternals {
  /** Returns the virtual 2D canvas height in Quake pixels. */
  drawGetVirtualHeight: () => number;
  /** Returns the browser viewport height in CSS pixels (0 when headless). */
  getViewportHeightCss: () => number;
  /** Returns current engine realtime in seconds for cursor blink and notify aging. */
  getRealtime: () => number;
  /** Draws a single 8x8 console font glyph, or null when headless. */
  drawCharacter: ((x: number, y: number, num: number) => void) | null;
  /** Draws a string at `(x, y)` in 2D coordinates, or null when headless. */
  drawString: ((x: number, y: number, str: string) => void) | null;
  /** Draws the console background pic down to `lines` pixels, or null when headless. */
  drawConsoleBackground: ((lines: number) => void) | null;
  /** Sets the alpha of the 2D drawing that follows, or null when headless. */
  drawSetAlpha: ((alpha: number) => void) | null;
}

/**
 * The input line scrolls horizontally if typing goes beyond the right edge.
 * QuakeSpasm draws the text and then the cursor over it, so the cursor can sit
 * inside the line; id's version wrote the cursor into key_lines. At the end of
 * the line in insert mode the cursor blinks as in id's; elsewhere it is drawn
 * over the character on alternate frames, a block in insert mode and an
 * underscore in overwrite mode (QS has pictures for these).
 */
function conDrawInput(
  state: ConState,
  ext: ConDrawExternals,
  keyState: KeyState,
  keyLines: readonly Uint8Array[],
): void {
  if (keyState.keyDest !== key_console && state.conForcedUp === false) {
    return; // don't draw anything
  }

  const drawChar = ext.drawCharacter;
  if (drawChar === null) return;

  const text = keyLines[keyState.editLine];
  const y = state.conVisLines - 16;

  // prestep if horizontally scrolling
  let scrollOffset = 0;
  if (keyState.keyLinePos >= state.conLineWidth) {
    scrollOffset = 1 + keyState.keyLinePos - state.conLineWidth;
  }

  // draw input string
  for (
    let i = 0;
    i < state.conLineWidth && scrollOffset + i < MAXCMDLINE &&
    text[scrollOffset + i] !== 0;
    i++
  ) {
    drawChar((i + 1) << 3, y, text[scrollOffset + i]);
  }

  // draw the cursor
  const blink = Math.floor(ext.getRealtime() * conCursorSpeed) & 1;
  const x = (keyState.keyLinePos - scrollOffset + 1) << 3;
  if (keyState.keyInsert !== 0 && text[keyState.keyLinePos] === 0) {
    drawChar(x, y, 10 + blink);
  } else if (blink !== 0) {
    drawChar(x, y, keyState.keyInsert !== 0 ? 11 : 95); // '_'
  }
}

/** QuakeSpasm: scrolls the console back (lines > 0) or forward */
export function conScroll(
  state: ConState,
  virtualHeight: number,
  lines: number,
): void {
  let backscroll = state.conBackscroll + lines;
  const maxscroll = state.conTotalLines - (virtualHeight >> 3) - 1;
  if (backscroll > maxscroll) {
    backscroll = maxscroll;
  }
  if (backscroll < 0) {
    backscroll = 0;
  }
  state.conBackscroll = backscroll;
}

/**
 * Scrolls back to the oldest text (`Ctrl+Home`): the first line that isn't
 * blank shows at the bottom. Deviation: C subtracts that line's ring index
 * (`i % con_totallines`), which overshoots once the buffer has wrapped; this
 * subtracts the line number, so the clamp to the top does the same work.
 * @see Ironwail Quake/keys.c Key_Console
 */
export function conScrollTop(
  buf: ConsoleBuffer,
  state: ConState,
  virtualHeight: number,
): void {
  const total = state.conTotalLines;
  const width = state.conLineWidth;
  if (total <= 0 || width <= 0) return;

  // skip initial empty lines
  const text = buf.text;
  let i = Math.max(0, buf.current - total + 1);
  for (; i <= buf.current; i++) {
    const start = (i % total) * width;
    let x = 0;
    while (x < width && text[start + x] === 32) x++;
    if (x !== width) break;
  }
  state.conBackscroll = Math.max(
    0,
    Math.min(buf.current - i - 2, total - (virtualHeight >> 3) - 1),
  );
}

/** Draws the last few lines of output transparently over the game top */
export function conDrawNotify(
  buf: ConsoleBuffer,
  state: ConState,
  ext: ConDrawExternals,
  topCss: number,
  notifyTime: number,
  keyState: KeyState,
  fadeTime = 0,
  center = false,
): void {
  const drawChar = ext.drawCharacter;
  if (drawChar === null) return;

  // Deviation from the C: the touch controls' top buttons would hide the
  // notify lines (pickup messages), and so would a HUD along the top, so start
  // below them
  let notifyY = 0;
  if (state.conHudTop > topCss) topCss = state.conHudTop;
  if (topCss > 0) {
    const viewportHeight = ext.getViewportHeightCss();
    if (viewportHeight > 0) {
      notifyY = Math.ceil(
        topCss * ext.drawGetVirtualHeight() / viewportHeight,
      );
    }
  }
  const realtime = ext.getRealtime();
  const linewidth = state.conLineWidth;
  const totallines = state.conTotalLines;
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

    // Ironwail console.c Con_NotifyAlpha: past notifyTime a line fades out
    // over fadeTime
    const left = time + notifyTime + fadeTime - realtime;
    if (left < 0 || (fadeTime > 0 && left === 0)) {
      continue;
    }

    const textStart = (i % totallines) * linewidth;

    if (fadeTime > 0 && left < fadeTime) {
      ext.drawSetAlpha?.(left / fadeTime);
    }
    if (center) {
      let len = linewidth;
      while (len > 0 && text[textStart + len - 1] === 32) len--;
      // 16 lower than the left-aligned lines, as in Ironwail
      for (let x = 0; x < len; x++) {
        drawChar(
          (linewidth - len) * 4 + x * 8,
          notifyY + 16,
          text[textStart + x],
        );
      }
    } else {
      for (let x = 0; x < linewidth; x++) {
        drawChar((x + 1) << 3, notifyY, text[textStart + x]);
      }
    }
    ext.drawSetAlpha?.(1);

    notifyY += 8;
  }

  if (keyState.keyDest === key_message) {
    if (ext.drawString !== null) ext.drawString(8, notifyY, "say:");

    // Ironwail Con_DrawNotify: a line longer than the screen shows its end,
    // leaving a column for the cursor (the screen is conLineWidth + 2 wide)
    const chat = keyState.chatBuffer;
    const shown = Math.max(1, linewidth + 2 - 6);
    const first = Math.max(0, chat.length - shown);
    let x = 0;
    for (; x < chat.length - first; x++) {
      drawChar((x + 5) << 3, notifyY, chat.charCodeAt(first + x));
    }

    drawChar(
      (x + 5) << 3,
      notifyY,
      10 + (Math.floor(realtime * conCursorSpeed) & 1),
    );

    notifyY += 8;
  }

  if (notifyY > state.conNotifyLines) {
    state.conNotifyLines = notifyY;
  }
}

/**
 * Draws the console with the solid background.
 * The typing input line at the bottom should only be drawn if typing is allowed.
 */
export function conDrawConsole(
  buf: ConsoleBuffer,
  state: ConState,
  ext: ConDrawExternals,
  lines: number,
  drawinput: boolean,
  keyState: KeyState,
  keyLines: readonly Uint8Array[],
): void {
  if (lines <= 0) {
    return;
  }

  // draw the background
  if (ext.drawConsoleBackground !== null) ext.drawConsoleBackground(lines);

  // draw the text
  state.conVisLines = lines;

  const rows = (lines - 16) >> 3; // rows of text to draw
  let y = lines - 16 - (rows << 3); // may start slightly negative
  const linewidth = state.conLineWidth;
  const totallines = state.conTotalLines;
  const backscroll = state.conBackscroll;
  const drawChar = ext.drawCharacter;
  const text = buf.text;

  if (drawChar !== null) {
    // QuakeSpasm: scrolled back, the last two rows are a blank and a row of
    // arrows, so the reader knows newer text is below
    const sb = backscroll !== 0 ? 2 : 0;
    for (
      let i = buf.current - rows + 1;
      i <= buf.current - sb;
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

    // draw scrollback arrows
    if (sb !== 0) {
      y += 8; // blank line
      for (let x = 0; x < linewidth; x += 4) {
        drawChar((x + 1) << 3, y, 94); // '^'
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

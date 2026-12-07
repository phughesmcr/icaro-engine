// Origin: WinQuake/console.c; QuakeSpasm Quake/console.c
// Console rendering: input line, notify overlay, full console, scroll, and notify box.

import { key_console, key_message } from "../../platform/input_port.ts";
import { key_lines, MAXCMDLINE } from "../key_tables.ts";
import { key_state } from "../key_state.ts";
import { type ConsoleBuffer, NUM_CON_TIMES } from "./con_buffer.ts";
import type { con_state_t } from "./con_state.ts";

const con_cursorspeed = 4;

interface GlobalWindowLike {
  window?: { innerHeight?: number };
}

/** Reads viewport CSS height from `globalThis.window` without requiring DOM lib types. */
export function defaultViewportHeightCss(): number {
  const win = (globalThis as unknown as GlobalWindowLike).window;
  if (win !== undefined && typeof win.innerHeight === "number") {
    return win.innerHeight;
  }
  return 0;
}

/** Drawing callbacks read by `con_draw.ts` on each frame. */
export interface ConDrawExternals {
  Draw_GetVirtualHeight: () => number;
  getViewportHeightCss: () => number;
  getRealtime: () => number;
  Draw_Character: ((x: number, y: number, num: number) => void) | null;
  Draw_String: ((x: number, y: number, str: string) => void) | null;
  Draw_ConsoleBackground: ((lines: number) => void) | null;
}

/** Default console objects wired by `console.ts` at module load. */
export interface ConDrawContext {
  buf: ConsoleBuffer;
  state: con_state_t;
  ext: ConDrawExternals;
  notifyTime: { value: number };
  printf: (fmt: string, ...args: unknown[]) => void;
}

let drawCtx: ConDrawContext | null = null;
// CSS pixels at the window top covered by the touch controls; set by touch.ts
let notifyTopCss = 0;

/** Registers the console's buffer, state, and draw callbacks for C-named exports. */
export function Con_SetDrawContext(ctx: ConDrawContext): void {
  drawCtx = ctx;
}

/**
 * The input line scrolls horizontally if typing goes beyond the right edge.
 * QuakeSpasm draws the text and then the cursor over it, so the cursor can sit
 * inside the line; id's version wrote the cursor into key_lines. At the end of
 * the line in insert mode the cursor blinks as in id's; elsewhere it is drawn
 * over the character on alternate frames, a block in insert mode and an
 * underscore in overwrite mode (QS has pictures for these).
 */
export function Con_DrawInput(
  state: con_state_t,
  ext: ConDrawExternals,
): void {
  if (key_state.key_dest !== key_console && state.con_forcedup === false) {
    return; // don't draw anything
  }

  const drawChar = ext.Draw_Character;
  if (drawChar === null) return;

  const text = key_lines[key_state.edit_line];
  const y = state.con_vislines - 16;

  // prestep if horizontally scrolling
  let ofs = 0;
  if (key_state.key_linepos >= state.con_linewidth) {
    ofs = 1 + key_state.key_linepos - state.con_linewidth;
  }

  // draw input string
  for (
    let i = 0;
    i < state.con_linewidth && ofs + i < MAXCMDLINE && text[ofs + i] !== 0;
    i++
  ) {
    drawChar((i + 1) << 3, y, text[ofs + i]);
  }

  // draw the cursor
  const blink = Math.floor(ext.getRealtime() * con_cursorspeed) & 1;
  const x = (key_state.key_linepos - ofs + 1) << 3;
  if (key_state.key_insert !== 0 && text[key_state.key_linepos] === 0) {
    drawChar(x, y, 10 + blink);
  } else if (blink !== 0) {
    drawChar(x, y, key_state.key_insert !== 0 ? 11 : 95); // '_'
  }
}

/** QuakeSpasm: scrolls the console back (lines > 0) or forward */
export function conScroll(
  state: con_state_t,
  virtualHeight: number,
  lines: number,
): void {
  let bs = state.con_backscroll + lines;
  const maxscroll = state.con_totallines - (virtualHeight >> 3) - 1;
  if (bs > maxscroll) {
    bs = maxscroll;
  }
  if (bs < 0) {
    bs = 0;
  }
  state.con_backscroll = bs;
}

export function Con_Scroll(lines: number): void {
  if (drawCtx === null) return;
  conScroll(drawCtx.state, drawCtx.ext.Draw_GetVirtualHeight(), lines);
}

/** Keep the notify lines below `css_px` CSS pixels from the window top */
export function Con_SetNotifyTop(css_px: number): void {
  notifyTopCss = css_px;
}

/** Draws the last few lines of output transparently over the game top */
export function conDrawNotify(
  buf: ConsoleBuffer,
  state: con_state_t,
  ext: ConDrawExternals,
  topCss: number,
  notifyTime: number,
): void {
  const drawChar = ext.Draw_Character;
  if (drawChar === null) return;

  // Deviation from the C: the touch controls' top buttons would hide the
  // notify lines (pickup messages), so start below them
  let v = 0;
  if (topCss > 0) {
    const viewportHeight = ext.getViewportHeightCss();
    if (viewportHeight > 0) {
      v = Math.ceil(topCss * ext.Draw_GetVirtualHeight() / viewportHeight);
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
      drawChar((x + 1) << 3, v, text[textStart + x]);
    }

    v += 8;
  }

  if (key_state.key_dest === key_message) {
    if (ext.Draw_String !== null) ext.Draw_String(8, v, "say:");

    let x = 0;
    for (; x < key_state.chat_buffer.length; x++) {
      drawChar((x + 5) << 3, v, key_state.chat_buffer.charCodeAt(x));
    }

    drawChar(
      (x + 5) << 3,
      v,
      10 + (Math.floor(realtime * con_cursorspeed) & 1),
    );

    v += 8;
  }

  if (v > state.con_notifylines) {
    state.con_notifylines = v;
  }
}

export function Con_DrawNotify(): void {
  if (drawCtx === null) return;
  conDrawNotify(
    drawCtx.buf,
    drawCtx.state,
    drawCtx.ext,
    notifyTopCss,
    drawCtx.notifyTime.value,
  );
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
    Con_DrawInput(state, ext);
  }
}

export function Con_DrawConsole(lines: number, drawinput: boolean): void {
  if (drawCtx === null) return;
  conDrawConsole(drawCtx.buf, drawCtx.state, drawCtx.ext, lines, drawinput);
}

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

export function Con_NotifyBox(text: string): void {
  if (drawCtx === null) return;
  conNotifyBox(drawCtx.printf, text);
}

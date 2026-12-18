/**
 * Console scrollback ring buffer (`ConsoleBuffer`), word wrapping, notify
 * timestamps, resize reflow, and plain-text dump.
 *
 * Origin: WinQuake/console.c; QuakeSpasm Quake/console.c
 *
 * @module
 */

import type { ConState } from "./console_state.ts";

/**
 * Size of the console character scrollback buffer in bytes.
 * @see Ironwail Quake/console.c CON_TEXTSIZE
 */
export const CON_TEXTSIZE = 1024 * 1024;

/** Number of recent lines tracked for the transparent top-of-screen notify overlay. */
export const NUM_CON_TIMES = 4;

/**
 * Scrollback ring buffer, cursor, and notify timestamps for the console.
 * Instantiable for isolated testing; `ConsoleHost` owns the live instance.
 */
export class ConsoleBuffer {
  /** Ring buffer of Quake glyph bytes (`0x20` = space, bit 7 set = colored text). */
  readonly text: Uint8Array = new Uint8Array(CON_TEXTSIZE).fill(32);
  /** Realtime timestamps for the most recent `NUM_CON_TIMES` lines shown in the notify overlay. */
  readonly times: Float32Array = new Float32Array(NUM_CON_TIMES);
  /** Monotonic line index where the next message is printed. */
  current = 0;
  /** Column offset in the current line for the next character. */
  x = 0;
  /** True when a `\r` is pending so the next character overwrites the current line. */
  cr = false;
  // Not in C: lines fed since the scrollback was last emptied (at most
  // conTotalLines), so `resize` copies the text there is, not the whole buffer
  #filled = 0;

  /** Fills the scrollback buffer with spaces (`conClearF`). */
  clear(): void {
    this.text.fill(32); // ' '
    this.#filled = 0;
  }

  /** Clears all notify overlay timestamps (`conClearNotify`). */
  clearNotify(): void {
    this.times.fill(0);
  }

  /**
   * Advances to the next line in the ring buffer and clears it. A reader
   * scrolled back stays on the same text, up to the top of the buffer.
   * @see QuakeSpasm Quake/console.c Con_Linefeed
   */
  linefeed(state: ConState, virtualHeight: number): void {
    // johnfitz -- improved scrolling
    if (state.conBackscroll !== 0) {
      const maxscroll = state.conTotalLines - (virtualHeight >> 3) - 1;
      state.conBackscroll = Math.max(
        0,
        Math.min(state.conBackscroll + 1, maxscroll),
      );
    }

    if (this.#filled < state.conTotalLines) this.#filled++;
    this.x = 0;
    this.current++;

    const linewidth = state.conLineWidth;
    const start = (this.current % state.conTotalLines) * linewidth;
    this.text.fill(32, start, start + linewidth); // ' '
  }

  /** Reformats the scrollback buffer when the virtual screen width changes (`conCheckResize`). */
  resize(state: ConState, vidWidth: number): void {
    let width = (vidWidth >> 3) - 2;

    if (width === state.conLineWidth) {
      return;
    }

    if (width < 1) {
      // video hasn't been initialized yet
      width = 38;
      state.conLineWidth = width;
      state.conTotalLines = Math.floor(
        CON_TEXTSIZE / state.conLineWidth,
      );
      this.clear();
    } else {
      const oldwidth = state.conLineWidth;
      state.conLineWidth = width;
      const oldtotallines = state.conTotalLines;
      state.conTotalLines = Math.floor(
        CON_TEXTSIZE / state.conLineWidth,
      );
      // Not in C: only the lines fed since the last clear, and the current
      // one, can hold text
      let numlines = Math.min(oldtotallines, this.#filled + 1);

      if (state.conTotalLines < numlines) {
        numlines = state.conTotalLines;
      }

      let numchars = oldwidth;

      if (state.conLineWidth < numchars) {
        numchars = state.conLineWidth;
      }

      if (numlines > 0 && numchars > 0) {
        // Not a per-frame path: it runs when the console's width changes
        const oldText = new Uint8Array(numlines * numchars);
        for (let i = 0; i < numlines; i++) {
          const row = ((this.current - i) % oldtotallines + oldtotallines) %
            oldtotallines;
          const src = row * oldwidth;
          oldText.set(this.text.subarray(src, src + numchars), i * numchars);
        }
        this.text.fill(32); // ' '
        for (let i = 0; i < numlines; i++) {
          const dst = (state.conTotalLines - 1 - i) * state.conLineWidth;
          this.text.set(
            oldText.subarray(i * numchars, (i + 1) * numchars),
            dst,
          );
        }
        this.#filled = numlines - 1;
      } else {
        this.clear();
      }

      this.clearNotify();
    }

    state.conBackscroll = 0;
    this.current = state.conTotalLines - 1;
  }

  /**
   * Appends text into the scrollback buffer with WinQuake word wrapping,
   * color prefix bytes (`\x01`/`\x02`), carriage returns, and notify timestamps.
   * `virtualHeight` is the screen's height in 2D pixels, which bounds how far
   * back a reader's place can move.
   */
  print(
    state: ConState,
    txt: string,
    getRealtime: () => number,
    playSound: ((name: string) => void) | null,
    virtualHeight = 0,
  ): void {
    // johnfitz -- better console scrolling: a print keeps the reader's place

    // Nothing this loop calls (linefeed, getRealtime) resizes the console
    const linewidth = state.conLineWidth;
    const totallines = state.conTotalLines;
    if (linewidth <= 0 || totallines <= 0) return;

    const len = txt.length;
    let pos = 0;
    let mask = 0;

    if (len > 0) {
      const first = txt.charCodeAt(0);
      if (first === 1) {
        mask = 128; // go to colored text
        // play talk wav
        if (playSound !== null) playSound("misc/talk.wav");
        pos++;
      } else if (first === 2) {
        mask = 128; // go to colored text
        pos++;
      }
    }

    // Track the end of the current non-whitespace word so word-wrap length is
    // computed in O(N) total time while remaining identical to WinQuake's
    // per-character lookahead (including words longer than linewidth).
    let wordEnd = 0;

    while (pos < len) {
      const ch = txt.charCodeAt(pos);

      if (ch > 32) {
        if (pos >= wordEnd) {
          wordEnd = pos + 1;
          while (wordEnd < len && txt.charCodeAt(wordEnd) > 32) {
            wordEnd++;
          }
        }
        const remaining = wordEnd - pos;
        const wordLen = remaining < linewidth ? remaining : linewidth;
        // word wrap
        if (wordLen !== linewidth && this.x + wordLen > linewidth) {
          this.x = 0;
        }
      }

      pos++;

      if (this.cr === true) {
        this.current--;
        this.cr = false;
      }

      if (this.x === 0) {
        this.linefeed(state, virtualHeight);
        // mark time for transparent overlay
        if (this.current >= 0) {
          const rt = getRealtime();
          this.times[this.current % NUM_CON_TIMES] = rt;
        }
      }

      if (ch === 10) { // '\n'
        // Also set timestamp when newline is processed (ensures notify works even with unusual message flow)
        if (this.current >= 0) {
          const rt = getRealtime();
          if (rt > 0) {
            this.times[this.current % NUM_CON_TIMES] = rt;
          }
        }
        this.x = 0;
      } else if (ch === 13) { // '\r'
        this.x = 0;
        this.cr = true;
      } else {
        // display character and advance
        const row = this.current % totallines;
        this.text[row * linewidth + this.x] = ch | mask;
        this.x++;
        if (this.x >= linewidth) {
          this.x = 0;
        }
      }
    }
  }

  /** Formats the scrollback buffer as plain ASCII text with trailing spaces trimmed (`Con_Dump_f`). */
  dumpText(state: ConState): string {
    const width = state.conLineWidth;
    const total = state.conTotalLines;
    if (width <= 0 || total <= 0) return "";

    const rows: string[] = [];
    const rowBuf = new Uint8Array(width);
    let started = false; // skip initial empty lines
    for (
      let l = Math.max(0, this.current - total + 1);
      l <= this.current;
      l++
    ) {
      const start = (l % total) * width;
      let end = width;
      while (end > 0 && this.text[start + end - 1] === 32) end--;
      if (end === 0 && started === false) continue;
      started = true;
      if (end === 0) {
        rows.push("");
      } else {
        for (let x = 0; x < end; x++) {
          rowBuf[x] = this.text[start + x] & 0x7f;
        }
        rows.push(
          Reflect.apply(String.fromCharCode, null, rowBuf.subarray(0, end)),
        );
      }
    }
    return rows.length === 0 ? "" : `${rows.join("\n")}\n`;
  }
}

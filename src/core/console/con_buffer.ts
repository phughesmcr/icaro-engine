// Origin: WinQuake/console.c; QuakeSpasm Quake/console.c
// Console scrollback ring buffer, word wrapping, resize, and text dump.

import type { con_state_t } from "./con_state.ts";

export const CON_TEXTSIZE = 16384;
export const NUM_CON_TIMES = 4;

/**
 * Scrollback ring buffer, cursor, and notify timestamps for the console.
 * Instantiable for isolated testing; `console.ts` owns the default instance.
 */
export class ConsoleBuffer {
  readonly text = new Uint8Array(CON_TEXTSIZE).fill(32); // ' '
  readonly times = new Float32Array(NUM_CON_TIMES); // realtime time the line was generated
  current = 0; // where next message will be printed
  x = 0; // offset in current line for next print
  cr = false; // pending carriage return from '\r'

  clear(): void {
    this.text.fill(32); // ' '
  }

  clearNotify(): void {
    this.times.fill(0);
  }

  linefeed(state: con_state_t): void {
    this.x = 0;
    this.current++;

    const linewidth = state.con_linewidth;
    const start = (this.current % state.con_totallines) * linewidth;
    this.text.fill(32, start, start + linewidth); // ' '
  }

  resize(state: con_state_t, vidWidth: number): void {
    let width = (vidWidth >> 3) - 2;

    if (width === state.con_linewidth) {
      return;
    }

    if (width < 1) {
      // video hasn't been initialized yet
      width = 38;
      state.con_linewidth = width;
      state.con_totallines = Math.floor(
        CON_TEXTSIZE / state.con_linewidth,
      );
      this.text.fill(32); // ' '
    } else {
      const oldwidth = state.con_linewidth;
      state.con_linewidth = width;
      const oldtotallines = state.con_totallines;
      state.con_totallines = Math.floor(
        CON_TEXTSIZE / state.con_linewidth,
      );
      let numlines = oldtotallines;

      if (state.con_totallines < numlines) {
        numlines = state.con_totallines;
      }

      let numchars = oldwidth;

      if (state.con_linewidth < numchars) {
        numchars = state.con_linewidth;
      }

      if (numlines > 0 && numchars > 0) {
        const tbuf = this.text.slice();
        this.text.fill(32); // ' '

        for (let i = 0; i < numlines; i++) {
          const row = ((this.current - i) % oldtotallines + oldtotallines) %
            oldtotallines;
          const src = row * oldwidth;
          const dst = (state.con_totallines - 1 - i) * state.con_linewidth;
          this.text.set(tbuf.subarray(src, src + numchars), dst);
        }
      } else {
        this.text.fill(32); // ' '
      }

      this.clearNotify();
    }

    state.con_backscroll = 0;
    this.current = state.con_totallines - 1;
  }

  print(
    state: con_state_t,
    txt: string,
    getRealtime: () => number,
    playSound: ((name: string) => void) | null,
  ): void {
    state.con_backscroll = 0;

    // Nothing this loop calls (linefeed, getRealtime) resizes the console
    const linewidth = state.con_linewidth;
    const totallines = state.con_totallines;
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
      const c = txt.charCodeAt(pos);

      if (c > 32) {
        if (pos >= wordEnd) {
          wordEnd = pos + 1;
          while (wordEnd < len && txt.charCodeAt(wordEnd) > 32) {
            wordEnd++;
          }
        }
        const remaining = wordEnd - pos;
        const l = remaining < linewidth ? remaining : linewidth;
        // word wrap
        if (l !== linewidth && this.x + l > linewidth) {
          this.x = 0;
        }
      }

      pos++;

      if (this.cr === true) {
        this.current--;
        this.cr = false;
      }

      if (this.x === 0) {
        this.linefeed(state);
        // mark time for transparent overlay
        if (this.current >= 0) {
          const rt = getRealtime();
          this.times[this.current % NUM_CON_TIMES] = rt;
        }
      }

      if (c === 10) { // '\n'
        // Also set timestamp when newline is processed (ensures notify works even with unusual message flow)
        if (this.current >= 0) {
          const rt = getRealtime();
          if (rt > 0) {
            this.times[this.current % NUM_CON_TIMES] = rt;
          }
        }
        this.x = 0;
      } else if (c === 13) { // '\r'
        this.x = 0;
        this.cr = true;
      } else {
        // display character and advance
        const y = this.current % totallines;
        this.text[y * linewidth + this.x] = c | mask;
        this.x++;
        if (this.x >= linewidth) {
          this.x = 0;
        }
      }
    }
  }

  dumpText(state: con_state_t): string {
    const width = state.con_linewidth;
    const total = state.con_totallines;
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
          String.fromCharCode.apply(
            null,
            rowBuf.subarray(0, end) as unknown as number[],
          ),
        );
      }
    }
    return rows.length === 0 ? "" : `${rows.join("\n")}\n`;
  }
}

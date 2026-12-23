// Origin: Icaro
// The text a savegame keeps a program's strings in (string_buffer.ts,
// thread.ts). The lines sit inside the extended block's /* */ comment
// (server/precache.ts), which Quakespasm-Spiked and Ironwail skip, so a string
// is written in quotes, with its quote, backslash, control characters and a
// "/" after a "*" escaped: it holds no newline, no "*/" and no quote, and no
// line it makes is the block's header or its end.
//
// FTEQW's lines (engine/common/pr_bgcmd.c PR_buf_savegame, PR_hash_savegame)
// quote a string with COM_QuotedString and write a float with %f, which loses
// bits; here a word that is not a string is its 8 hex digits.

/** A string as a quoted token with no newline and no "*" + "/" in it */
export function saveQuote(s: string): string {
  let out = '"';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let esc: string | null = null;
    if (c === 0x22) esc = '\\"';
    else if (c === 0x5c) esc = "\\\\";
    else if (c < 0x20 || c === 0x7f) {
      esc = "\\x" + (c < 16 ? "0" : "") + c.toString(16);
    } else if (c > 0xff) {
      esc = "\\u" + c.toString(16).padStart(4, "0");
    } else if (c === 0x2f && i > 0 && s.charCodeAt(i - 1) === 0x2a) {
      esc = "\\x2f";
    }
    if (esc === null) continue;
    out += s.slice(from, i) + esc;
    from = i + 1;
  }
  return out + s.slice(from) + '"';
}

/** A word as 8 hex digits */
export function saveWord(w: number): string {
  return (w >>> 0).toString(16).padStart(8, "0");
}

/** A word from its 8 hex digits, or null if it is not that */
export function saveParseWord(t: string): number | null {
  return /^[0-9a-f]{8}$/.test(t) ? parseInt(t, 16) | 0 : null;
}

/** A count or index in decimal, at most max, or -1 if t is not one */
export function saveParseCount(t: string, max: number): number {
  if (!/^\d{1,10}$/.test(t)) return -1;
  const n = Number(t);
  return n <= max ? n : -1;
}

/** Whether a token from saveTokens is a quoted string */
export function saveIsString(t: string): boolean {
  return t.charCodeAt(0) === 0x22;
}

/** A quoted token's text */
export function saveString(t: string): string {
  return t.slice(1);
}

const HEX = /^[0-9a-fA-F]+$/;

/**
 * The tokens of a line: words with no space in them, and quoted strings,
 * each of which comes back as a quote and its text (saveIsString). Null if a
 * string is not closed or has an escape it should not have.
 */
export function saveTokens(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line.charCodeAt(i);
    if (c === 0x20) {
      i++;
    } else if (c === 0x22) {
      i++;
      let text = '"';
      let from = i;
      for (;;) {
        if (i >= n) return null;
        const d = line.charCodeAt(i);
        if (d === 0x22) break;
        if (d !== 0x5c) {
          i++;
          continue;
        }
        text += line.slice(from, i);
        const e = line[i + 1];
        if (e === '"' || e === "\\") {
          text += e;
          i += 2;
        } else if (e === "x" || e === "u") {
          const len = e === "x" ? 2 : 4;
          const digits = line.slice(i + 2, i + 2 + len);
          if (digits.length !== len || !HEX.test(digits)) return null;
          text += String.fromCharCode(parseInt(digits, 16));
          i += 2 + len;
        } else {
          return null;
        }
        from = i;
      }
      text += line.slice(from, i);
      i++;
      if (i < n && line.charCodeAt(i) !== 0x20) return null;
      out.push(text);
    } else {
      const end = line.indexOf(" ", i);
      const stop = end < 0 ? n : end;
      const word = line.slice(i, stop);
      if (word.includes('"')) return null;
      out.push(word);
      i = stop;
    }
  }
  return out;
}

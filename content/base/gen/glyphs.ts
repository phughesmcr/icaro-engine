// Icaro's glyph source format (docs/wiki/base-content.md;
// web-only tooling): 8x8 bitmaps as text, one '#'/'.' grid per glyph, so
// a glyph is drawn, reviewed and diffed as text. Plain TypeScript with no Deno
// or Node API.
//
//   ; a comment line (only at the start of a line: '#' is a pixel)
//   glyph 0x41 A
//   .###....
//   #...#...
//   ... eight rows of exactly eight characters
//
// "glyph" is followed by the character code (decimal or 0x hex, 0 to 255) and
// an optional label that is ignored. Blank lines and CR line ends are fine.

/** A glyph is 8x8 */
export const GLYPH_SIZE = 8;

/** Each character code's 64 bytes of 0 (off) and 1 (on), row by row */
export type Glyphs = ReadonlyMap<number, Uint8Array>;

/** A character's 64 bytes; throws when the font doesn't have it */
export function Glyphs_Get(glyphs: Glyphs, code: number): Uint8Array {
  const bits = glyphs.get(code);
  if (bits === undefined) {
    throw new Error("Glyphs_Get: no glyph for character code " + code);
  }
  return bits;
}

/**
 * Parses glyph source text. Throws an Error naming the line for a bad header, a
 * bad or short grid, a duplicate code or a stray line.
 */
export function Glyphs_Parse(text: string): Glyphs {
  const glyphs = new Map<number, Uint8Array>();
  const lines = text.split("\n");
  let code = -1;
  let rows = 0;
  let bits: Uint8Array | null = null;
  let headerLine = 0;

  const fail: (n: number, message: string) => never = (n, message) => {
    throw new Error("Glyphs_Parse: line " + n + ": " + message);
  };
  const finish = () => {
    if (bits !== null && rows !== GLYPH_SIZE) {
      fail(headerLine, "glyph " + code + " has " + rows + " rows, not 8");
    }
    bits = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const line = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i];
    if (line.trim() === "" || line.startsWith(";")) continue;

    if (/^glyph(?: |$)/.test(line)) {
      finish();
      const m = /^glyph +(0x[0-9a-fA-F]+|[0-9]+)(?: .*)?$/.exec(line);
      if (m === null) fail(n, "bad glyph header: " + JSON.stringify(line));
      code = Number(m[1]);
      if (code > 255) fail(n, "character code " + code + " is over 255");
      if (glyphs.has(code)) fail(n, "duplicate glyph " + code);
      bits = new Uint8Array(GLYPH_SIZE * GLYPH_SIZE);
      glyphs.set(code, bits);
      rows = 0;
      headerLine = n;
      continue;
    }

    if (bits === null) fail(n, "a grid row outside a glyph");
    if (rows === GLYPH_SIZE) fail(n, "glyph " + code + " has more than 8 rows");
    if (!/^[#.]{8}$/.test(line)) {
      fail(
        n,
        "a row is exactly 8 '#' or '.' characters, got " +
          JSON.stringify(line),
      );
    }
    for (let x = 0; x < GLYPH_SIZE; x++) {
      bits[rows * GLYPH_SIZE + x] = line[x] === "#" ? 1 : 0;
    }
    rows++;
  }
  finish();

  return glyphs;
}

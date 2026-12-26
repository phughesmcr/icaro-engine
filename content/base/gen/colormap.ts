// Generates gfx/colormap.lmp from a palette (web-only tooling): 64 light
// levels of 256 colours, 16384 bytes. Row 0 is the brightest, row 63 black,
// and the colours 224-255 (Quake's fullbrights) are never shaded, as in id's.
//
// Row l scales each palette colour by (63 - l) / 32, so row 32 is almost the
// palette itself, rows above it brighten (clamped to 255) and the last row is
// black, then maps the result to the nearest palette colour (squared RGB
// distance, the lowest index winning a tie). Fitted to LibreQuake's colormap,
// whose 16384 bytes it reproduces exactly when given Quake's palette (the same
// bytes as LibreQuake's).
// Integer arithmetic only, so every engine and platform gives the same bytes.

export const COLORMAP_SHADES = 64;
export const COLORMAP_BYTES = COLORMAP_SHADES * 256;
const FULLBRIGHT_FIRST = 224;

/** palette: 768 bytes of RGB. Returns the 16384-byte colormap. */
export function Colormap_Build(palette: Uint8Array): Uint8Array {
  if (palette.byteLength !== 768) {
    throw new Error("Colormap_Build: a palette is 768 bytes");
  }

  const out = new Uint8Array(COLORMAP_BYTES);
  for (let level = 0; level < COLORMAP_SHADES; level++) {
    const num = 63 - level;
    for (let c = 0; c < 256; c++) {
      if (c >= FULLBRIGHT_FIRST) {
        out[level * 256 + c] = c;
        continue;
      }

      // round(value * num / 32), clamped
      const r = Math.min(255, (palette[c * 3] * num + 16) >> 5);
      const g = Math.min(255, (palette[c * 3 + 1] * num + 16) >> 5);
      const b = Math.min(255, (palette[c * 3 + 2] * num + 16) >> 5);

      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < 256; i++) {
        const dr = palette[i * 3] - r;
        const dg = palette[i * 3 + 1] - g;
        const db = palette[i * 3 + 2] - b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
      out[level * 256 + c] = best;
    }
  }

  return out;
}

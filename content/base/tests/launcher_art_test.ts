// content/base/gen/launcher_art.ts: the launcher's backdrops, the icons, the iOS
// launch images and the pages' font (webfont.ts).

import {
  BACKDROPS,
  ICONS,
  LauncherArt_Build,
  LauncherArt_Paths,
  LauncherArt_Splashes,
  WEB_FONT,
} from "../gen/launcher_art.ts";
import { Base_ReadSources } from "../gen/sources.ts";
import { assert, assertThrows } from "../../../tests/support/assert.ts";

const sources = Base_ReadSources(
  new URL("../", import.meta.url).pathname,
);

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

type Rgb = readonly [r: number, g: number, b: number];

/** The colours of a PNG's PLTE chunk */
function paletteOf(png: Uint8Array): Rgb[] {
  const view = new DataView(png.buffer, png.byteOffset);
  for (let pos = 8; pos < png.length; pos += 12 + view.getUint32(pos)) {
    if (view.getUint32(pos + 4) !== 0x504c5445) continue; // "PLTE"
    const data = png.subarray(pos + 8, pos + 8 + view.getUint32(pos));
    return Array.from(
      { length: data.length / 3 },
      (_, i): Rgb => [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]],
    );
  }
  throw new Error("no PLTE");
}

// WCAG 2's relative luminance
function luminance([r, g, b]: Rgb): number {
  const [x, y, z] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}

// The same bytes everywhere: change these only when the art does, or for the
// backdrops what they show of the start map
const HASHES = {
  "static/backdrop-wide.png":
    "0e8a2d57fa3a70465b7e227965ecbd5033405a0193963a055de7c8258bf65c2d",
  "static/backdrop-tall.png":
    "b436ce80f830604d5167ae0f0ce04e7afa7b31bd0e1c2b9ded8b19fe2dc2212a",
  "static/icaro.woff":
    "75ff078003ef21ac0a226bda9897a545c4259f23161353a0616c759829ac0080",
  "static/icon.png":
    "61783a9b05874a79aa2ad21c249b718801d4abbc7c18cabf34dd34c9a306de7a",
  "static/splash/750x1334.png":
    "95f366afb38fcc2f8abac4efc6a2d6ea3ae8b04654709c733f86621a32d087e9",
};

Deno.test("the launcher's art is the same bytes everywhere", async () => {
  for (const [path, want] of Object.entries(HASHES)) {
    const got = await sha256(LauncherArt_Build(path, sources));
    assert(got === want, `${path} is ${got}`);
  }
});

Deno.test("each backdrop is small and leaves the launcher's text readable", () => {
  // the dimmest text drawn straight on it (page_ui.ts, .ui a)
  const text = luminance([0xc9, 0xc8, 0xe6]);
  for (const path of Object.keys(BACKDROPS)) {
    const png = LauncherArt_Build(path, sources);
    assert(png.length < 12 * 1024, `${path} is ${png.length} bytes`);
    for (const colour of paletteOf(png)) {
      const ratio = (text + 0.05) / (luminance(colour) + 0.05);
      assert(ratio >= 4.5, `${path}: ${colour} gives ${ratio.toFixed(2)}:1`);
    }
  }
});

/** A WOFF file's tables, by tag, each unpacked and checked for its size */
async function tablesOf(
  woff: Uint8Array,
): Promise<Record<string, Uint8Array>> {
  const view = new DataView(woff.buffer, woff.byteOffset);
  const tables: Record<string, Uint8Array> = {};
  for (let i = 0; i < view.getUint16(12); i++) {
    const at = 44 + i * 20;
    const tag = String.fromCharCode(...woff.subarray(at, at + 4));
    const [from, packed, size] = [4, 8, 12].map((n) => view.getUint32(at + n));
    const bytes = woff.subarray(from, from + packed);
    const table = packed === size ? bytes : new Uint8Array(
      await new Response(
        new Blob([new Uint8Array(bytes)]).stream().pipeThrough(
          new DecompressionStream("deflate"),
        ),
      ).arrayBuffer(),
    );
    assert(table.length === size, tag + " is " + table.length + " bytes");
    tables[tag] = table;
  }
  return tables;
}

Deno.test("the font has the game's lettering, for ASCII and an ellipsis", async () => {
  const woff = LauncherArt_Build(WEB_FONT, sources);
  assert(woff.length < 4 * 1024, woff.length + " bytes");
  const view = new DataView(woff.buffer, woff.byteOffset);
  assert(view.getUint32(0) === 0x774f4646, "not a WOFF"); // "wOFF"
  assert(view.getUint32(8) === woff.length, "its own length");
  const tables = await tablesOf(woff);
  const maxp = new DataView(tables["maxp"].buffer, tables["maxp"].byteOffset);
  // the missing glyph, 0x20 to 0x7e, and the ellipsis
  assert(maxp.getUint16(4) === 1 + 95 + 1, maxp.getUint16(4) + " glyphs");
  for (const tag of ["cmap", "glyf", "head", "hhea", "hmtx", "loca", "name"]) {
    assert(tag in tables, "no " + tag);
  }
});

Deno.test("the art's paths are the backdrops, icons, launch images and font", () => {
  const paths = LauncherArt_Paths();
  assert(new Set(paths).size === paths.length, "a path twice");
  assert(
    paths.length === Object.keys(BACKDROPS).length +
        Object.keys(ICONS).length + LauncherArt_Splashes().length + 1,
    `${paths.length} paths`,
  );
  assertThrows(
    () => LauncherArt_Build("static/other.png", sources),
    /static\/other\.png/,
    "an unknown path was drawn",
  );
});

Deno.test("a backdrop without the palette fails by its name", () => {
  const without = new Map(sources);
  without.delete("gfx/palette.lmp");
  for (const path of Object.keys(BACKDROPS)) {
    assertThrows(
      () => LauncherArt_Build(path, without),
      /missing gfx\/palette\.lmp/,
      path + " without a palette",
    );
  }
});

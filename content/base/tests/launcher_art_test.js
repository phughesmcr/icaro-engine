// content/base/gen/launcher_art.js: the launcher's backdrops, the icons and the iOS
// launch images.

import {
  BACKDROPS,
  ICONS,
  LauncherArt_Build,
  LauncherArt_Paths,
  LauncherArt_Splashes,
} from "../gen/launcher_art.js";
import { Base_ReadSources } from "../gen/sources.js";
import { assert, assertThrows } from "../../../tests/support/assert.ts";

const sources = Base_ReadSources(
  new URL("../", import.meta.url).pathname,
);

async function sha256(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** The colours of a PNG's PLTE chunk, as [ r, g, b ] */
function paletteOf(png) {
  const view = new DataView(png.buffer, png.byteOffset);
  for (let pos = 8; pos < png.length; pos += 12 + view.getUint32(pos)) {
    if (view.getUint32(pos + 4) !== 0x504c5445) continue; // "PLTE"
    const data = png.subarray(pos + 8, pos + 8 + view.getUint32(pos));
    return Array.from(
      { length: data.length / 3 },
      (_, i) => [...data.subarray(i * 3, i * 3 + 3)],
    );
  }
  throw new Error("no PLTE");
}

// WCAG 2's relative luminance
function luminance([r, g, b]) {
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
    "b31a202843427e1d5f435dec46d89a164d313c33919901732a0a10b47cefbb19",
  "static/backdrop-tall.png":
    "0124afd0fb763b0b37acbd30767e2225d30bcd103d98dd1c0a179ad1747f34af",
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
  // the dimmest text drawn straight on it (intro.ts, .intro-small)
  const text = luminance([0xaa, 0xaa, 0xaa]);
  for (const path of Object.keys(BACKDROPS)) {
    const png = LauncherArt_Build(path, sources);
    assert(png.length < 28 * 1024, `${path} is ${png.length} bytes`);
    for (const colour of paletteOf(png)) {
      const ratio = (text + 0.05) / (luminance(colour) + 0.05);
      assert(ratio >= 4.5, `${path}: ${colour} gives ${ratio.toFixed(2)}:1`);
    }
  }
});

Deno.test("the art's paths are the backdrops, icons and launch images", () => {
  const paths = LauncherArt_Paths();
  assert(new Set(paths).size === paths.length, "a path twice");
  assert(
    paths.length === Object.keys(BACKDROPS).length +
        Object.keys(ICONS).length + LauncherArt_Splashes().length,
    `${paths.length} paths`,
  );
  assertThrows(
    () => LauncherArt_Build("static/other.png", sources),
    /static\/other\.png/,
    "an unknown path was drawn",
  );
});

// tools/base/launcher_art.js: the launcher's backdrops, the icons and the iOS
// launch images.

import {
  BACKDROPS,
  ICONS,
  LauncherArt_Build,
  LauncherArt_Paths,
  LauncherArt_Splashes,
} from "../tools/base/launcher_art.js";
import { Base_ReadSources } from "../tools/base/sources.js";
import { assert } from "./support/assert.js";

const sources = Base_ReadSources(
  new URL("../base", import.meta.url).pathname,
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

// The same bytes everywhere: change these only when the art does
const HASHES = {
  "static/backdrop-wide.png":
    "8be5f8368e94fea30598fd5e889c832be0a4b666950f5c2c9945b795b4913dbb",
  "static/backdrop-tall.png":
    "792a120c353921ad4d2707df4560351e6784082f227ee8788b6c4b185b02b6f7",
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
    assert(png.length < 12 * 1024, `${path} is ${png.length} bytes`);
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
  let threw = false;
  try {
    LauncherArt_Build("static/other.png", sources);
  } catch {
    threw = true;
  }
  assert(threw, "an unknown path was drawn");
});

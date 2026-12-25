// The launcher's art: the backdrop, a still of the base's start map; the menu's
// letters as a web font; the Icaro mark as the page and app icons; and the iOS
// launch images. Plain files beside the page, not in a pak (the intro has no pak reader), built here and never
// committed: vite.config.ts serves them in development and
// tools/client-build/build.js writes them into dist/. Plain JavaScript with no
// Deno or Node API, and only + - * / and comparisons on the way to a pixel, so
// the bytes are the same on every platform.

import { Bsp_Parse, Bsp_View } from "./bsp_view.js";
import { Colormap_Build } from "./colormap.js";
import { MARK_SUN, MARK_WING, MARK_WING_R } from "./gfx2d.js";
import { Png_EncodeIndexed } from "../../../tools/formats/png.ts";
import { inCircle, inPolygon } from "./raster.js";
import { WebFont_Build } from "./webfont.js";

/** The font of the launcher and the Game data page (apps/web/src/page_ui.ts) */
export const WEB_FONT = "static/icaro.woff";

/**
 * Where the backdrop is seen from: where Play starts, looking as the player does
 * (along +x), but level with the middle of the door ahead and a little higher.
 */
const CAMERA = {
  eye: [352, 321, 60],
  forward: [1, 0, 0],
  right: [0, -1, 0],
  up: [0, 0, 1],
};

/**
 * The two backdrops, one for each orientation, so that cover crops little:
 * focal is the view's focal length in pixels.
 */
export const BACKDROPS = {
  "static/backdrop-wide.png": { width: 320, height: 200, focal: 160 },
  "static/backdrop-tall.png": { width: 195, height: 422, focal: 190 },
};

/**
 * The backdrop is dimmed to this much of the map's colours, and no colour is
 * brighter than BACKDROP_BRIGHTEST, so the launcher's text on it keeps a contrast
 * of at least 4.5:1.
 */
const BACKDROP_DIM = 0.36;
const BACKDROP_BRIGHTEST = 58;

/**
 * The icons: the pixel size, and the mark's scale about the middle (the
 * maskable one fits the safe zone).
 */
export const ICONS = {
  "static/icon.png": { size: 512, scale: 1 },
  "static/icon-192.png": { size: 192, scale: 1 },
  "static/icon-maskable-512.png": { size: 512, scale: 0.85 },
  "static/apple-touch-icon.png": { size: 180, scale: 1 },
};

/**
 * The screens that get an iOS launch image, portrait, as [ CSS width, CSS
 * height, device pixel ratio ]. iOS shows one only if it has exactly the
 * screen's size, so index.html links each size and orientation.
 */
export const SPLASH_SCREENS = [
  // iPhone
  [375, 667, 2],
  [414, 736, 3],
  [375, 812, 3],
  [414, 896, 2],
  [414, 896, 3],
  [390, 844, 3],
  [428, 926, 3],
  [393, 852, 3],
  [430, 932, 3],
  [402, 874, 3],
  [420, 912, 3],
  [440, 956, 3],
  // iPad
  [744, 1133, 2],
  [768, 1024, 2],
  [810, 1080, 2],
  [820, 1180, 2],
  [834, 1112, 2],
  [834, 1194, 2],
  [834, 1210, 2],
  [1024, 1366, 2],
  [1032, 1376, 2],
];

/** The mark's size on a launch image, of the screen's short side */
const SPLASH_FRACTION = 0.4;
const SPLASH_MARK_MAX = 512;

const SUN_RGB = [0xf2, 0xa5, 0x31];
const WING_RGB = [0xf3, 0xec, 0xe0];
/** Samples along each side of a pixel, to smooth the mark's edges */
const SAMPLES = 4;

/** Each launch image's path, size and index.html media query */
export function LauncherArt_Splashes() {
  const out = [];
  for (const [cssWidth, cssHeight, ratio] of SPLASH_SCREENS) {
    const short = cssWidth * ratio;
    const long = cssHeight * ratio;
    for (
      const [orientation, width, height] of [
        ["portrait", short, long],
        ["landscape", long, short],
      ]
    ) {
      out.push({
        path: "static/splash/" + width + "x" + height + ".png",
        width: width,
        height: height,
        media: "(device-width: " + cssWidth + "px) and (device-height: " +
          cssHeight + "px) and (-webkit-device-pixel-ratio: " + ratio +
          ") and (orientation: " + orientation + ")",
      });
    }
  }
  return out;
}

/** Every file LauncherArt_Build makes, by its path from the page */
export function LauncherArt_Paths() {
  return [
    ...Object.keys(BACKDROPS),
    WEB_FONT,
    ...Object.keys(ICONS),
    ...LauncherArt_Splashes().map((s) => s.path),
  ];
}

/** The backdrop's pixels as palette indices: the start map through the colormap */
function backdropPixels(sources, view) {
  return Bsp_View(
    Bsp_Parse(sources.get("maps/start.bsp")),
    Colormap_Build(sources.get("gfx/palette.lmp")),
    { ...view, ...CAMERA },
  );
}

/**
 * Pixels as palette indices with their own small palette: colorOf(index) gives
 * [ r, g, b ] for each value that pixels holds.
 */
function encode(width, height, pixels, colorOf) {
  const index = new Map();
  const out = new Uint8Array(pixels.length);
  const rgb = [];
  for (let i = 0; i < pixels.length; i++) {
    let n = index.get(pixels[i]);
    if (n === undefined) {
      n = index.size;
      index.set(pixels[i], n);
      rgb.push(...colorOf(pixels[i]));
    }
    out[i] = n;
  }
  return Png_EncodeIndexed(width, height, out, new Uint8Array(rgb));
}

function backdrop(sources, view) {
  const palette = sources.get("gfx/palette.lmp");
  return encode(view.width, view.height, backdropPixels(sources, view), (c) => {
    const rgb = [0, 1, 2].map((k) => palette[c * 3 + k] * BACKDROP_DIM);
    const brightness = (2 * rgb[0] + 5 * rgb[1] + rgb[2]) / 8;
    const dim = Math.min(1, BACKDROP_BRIGHTEST / Math.max(1, brightness));
    return rgb.map((v) => Math.floor(v * dim));
  });
}

// A pixel of the mark: how many of its samples the sun covers, and how many
// the wings, as sun * 32 + wing (0 is the black behind them)
function markPixels(size, scale) {
  const out = new Uint16Array(size * size);
  const steps = size * SAMPLES;
  for (let y = 0; y < steps; y++) {
    const my = 256 + ((y + 0.5) * 512 / steps - 256) / scale;
    for (let x = 0; x < steps; x++) {
      const mx = 256 + ((x + 0.5) * 512 / steps - 256) / scale;
      let add = 0;
      if (inPolygon(mx, my, MARK_WING) || inPolygon(mx, my, MARK_WING_R)) {
        add = 1;
      } else if (inCircle(mx, my, ...MARK_SUN)) {
        add = 32;
      }
      if (add !== 0) {
        out[((y / SAMPLES) | 0) * size + ((x / SAMPLES) | 0)] += add;
      }
    }
  }
  return out;
}

function markColor(value) {
  const sun = value >> 5;
  const wing = value & 31;
  return [0, 1, 2].map((k) =>
    Math.floor(
      (sun * SUN_RGB[k] + wing * WING_RGB[k]) / (SAMPLES * SAMPLES) + 0.5,
    )
  );
}

// mark: markPixels' result, centred on black
function centred(width, height, mark, size) {
  const pixels = new Uint16Array(width * height);
  const left = (width - size) >> 1;
  const top = (height - size) >> 1;
  for (let y = 0; y < size; y++) {
    pixels.set(
      mark.subarray(y * size, (y + 1) * size),
      (top + y) * width + left,
    );
  }
  return encode(width, height, pixels, markColor);
}

// the launch images share a few mark sizes
const splashMarks = new Map();

/**
 * The file at path, one of LauncherArt_Paths: a PNG, or the font. sources:
 * content/base/ as Base_ReadSources reads it (the backdrop's palette and map, and
 * the font's letters).
 */
export function LauncherArt_Build(path, sources) {
  if (Object.hasOwn(BACKDROPS, path)) {
    return backdrop(sources, BACKDROPS[path]);
  }
  if (path === WEB_FONT) {
    return WebFont_Build(
      new TextDecoder().decode(sources.get("fonts/small.glyphs")),
    );
  }
  if (Object.hasOwn(ICONS, path)) {
    const { size, scale } = ICONS[path];
    return encode(size, size, markPixels(size, scale), markColor);
  }
  const splash = LauncherArt_Splashes().find((s) => s.path === path);
  if (splash === undefined) {
    throw new Error("LauncherArt_Build: no art called " + path);
  }
  const short = Math.min(splash.width, splash.height);
  const size = Math.min(
    SPLASH_MARK_MAX,
    Math.floor(short * SPLASH_FRACTION + 0.5),
  );
  let mark = splashMarks.get(size);
  if (mark === undefined) {
    mark = markPixels(size, 1);
    splashMarks.set(size, mark);
  }
  return centred(splash.width, splash.height, mark, size);
}

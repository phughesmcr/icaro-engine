// The launcher's art (docs/design/intro-design-2026-12.md, "Backdrop"; web-only
// tooling): the backdrop, a still of the base's start room; the Icaro mark as
// the page and app icons; and the iOS launch images. Plain files beside the
// page, not in a pak (the intro has no pak reader), built here and never
// committed: vite.config.ts serves them in development and
// tools/client-build/build.js writes them into dist/. Plain JavaScript with no
// Deno or Node API, and only + - * / and comparisons on the way to a pixel, so
// the bytes are the same on every platform.

import { Colormap_Build } from "./colormap.js";
import { MARK_SUN, MARK_WING, MARK_WING_R } from "./gfx2d.js";
import { Maptex_Floor, Maptex_Wall } from "./maptex.js";
import { Png_EncodeIndexed } from "../../../tools/formats/png.js";
import { inCircle, inPolygon } from "./raster.js";
import { Room_Light, Room_Parse, Room_TexCoord } from "./room.js";

/** The room the backdrop shows: the base's first, from content/base/maps/ */
const ROOM = "maps/start.json";

/** The eye: the room's player start, raised by Quake's view height */
const VIEW_HEIGHT = 22;

/**
 * The two backdrops, one for each orientation, so that cover crops little:
 * focal is the view's focal length in pixels.
 */
export const BACKDROPS = {
  "static/backdrop-wide.png": { width: 320, height: 180, focal: 134 },
  "static/backdrop-tall.png": { width: 180, height: 320, focal: 134 },
};

/**
 * The backdrop is dimmed to this much of the room's colours, so the
 * launcher's text on it keeps a contrast of at least 4.5:1.
 */
const BACKDROP_DIM = 0.45;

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
    ...Object.keys(ICONS),
    ...LauncherArt_Splashes().map((s) => s.path),
  ];
}

/**
 * The backdrop's pixels as palette indices: the start room seen from its
 * player start, looking along +x, with the maps' textures and light through
 * the colormap, as the game's software renderers would shade it.
 */
function backdropPixels(sources, { width, height, focal }) {
  const desc = Room_Parse(
    "start",
    JSON.parse(new TextDecoder().decode(sources.get(ROOM))),
  );
  const colormap = Colormap_Build(sources.get("gfx/palette.lmp"));
  const floor = Maptex_Floor();
  const wall = Maptex_Wall();
  const [ex, ey] = desc.start.origin;
  const ez = desc.start.origin[2] + VIEW_HEIGHT;
  const size = desc.size;
  const out = new Uint8Array(width * height);

  for (let py = 0; py < height; py++) {
    const dz = (height / 2 - py - 0.5) / focal;
    for (let px = 0; px < width; px++) {
      // screen right is -y when facing +x
      const dy = (width / 2 - px - 0.5) / focal;
      // the nearest wall along (1, dy, dz)
      let t = size[0] - ex;
      let axis = 0;
      const ty = dy > 0 ? (size[1] - ey) / dy : dy < 0 ? -ey / dy : Infinity;
      if (ty < t) {
        t = ty;
        axis = 1;
      }
      const tz = dz > 0 ? (size[2] - ez) / dz : dz < 0 ? -ez / dz : Infinity;
      if (tz < t) {
        t = tz;
        axis = 2;
      }
      const x = ex + t;
      const y = ey + dy * t;
      const z = ez + dz * t;

      const texture = axis === 2 ? floor : wall;
      const s = Math.floor(Room_TexCoord(axis, "s", x, y, z)) & 63;
      const v = Math.floor(Room_TexCoord(axis, "t", x, y, z)) & 63;
      // a smaller mip as a pixel covers more units
      const units = t / focal;
      const level = units > 4 ? 3 : units > 2 ? 2 : units > 1 ? 1 : 0;
      const mip = texture.mips[level];
      const c = mip.data[(v >> level) * mip.width + (s >> level)];

      // a light of 128 is the texture's own brightness, colormap row 31
      const light = Room_Light(desc, x, y, z);
      const row = Math.max(0, 63 - (light >> 2));
      out[py * width + px] = colormap[row * 256 + c];
    }
  }
  return out;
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
  return encode(
    view.width,
    view.height,
    backdropPixels(sources, view),
    (c) => [0, 1, 2].map((k) => Math.floor(palette[c * 3 + k] * BACKDROP_DIM)),
  );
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
 * The PNG at path, one of LauncherArt_Paths. sources: content/base/ as
 * Base_ReadSources reads it (the backdrop's palette and room).
 */
export function LauncherArt_Build(path, sources) {
  if (Object.hasOwn(BACKDROPS, path)) {
    return backdrop(sources, BACKDROPS[path]);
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

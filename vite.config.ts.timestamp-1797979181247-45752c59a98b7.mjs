import "node:module";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import process from "node:process";
import { defineConfig } from "file:///Users/peter/Code/github/phughesmcr/icaro-engine/.claude/worktrees/wf_a50483b0-caf-4/node_modules/.deno/vite@8.4.2/node_modules/vite/dist/node/index.js";
import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
/** A Quake folder serves only these extensions, whatever folder it is. */
const GAME_FILE = /* @__PURE__ */ new RegExp(
  "\\.(pak|bsp|lit|vis|ent|mdl|spr|wav|ogg|opus|mp3|flac|dat|cfg|rc|lmp|wad|tga|png|jpg|loc|way|nav|txt|json|dem|mod|s3m|xm|it|umx)$|(^|/)pak\\.lst$",
  "i",
);
/**
 * The game directory, relative to static/ and ending in "/" ("" for id1's
 * static/), whose listing a request path (a Serve_SafePath result) asks for,
 * or null when it doesn't name SERVE_LOOSE_LISTING.
 */
function Serve_ListingDir(path) {
  if (path === "static/icaro-files.json") return "";
  if (
    path.startsWith("static/") === false ||
    path.endsWith("/icaro-files.json") === false
  ) return null;
  return path.slice(7, -16);
}
/** Whether a relative path under static/ has an allowed Quake game extension. */
function Serve_IsAllowedGameFile(relPath) {
  return GAME_FILE.test(relPath);
}
/**
 * A request path as a relative file path, or null when it could leave the
 * folder it is joined to: no empty, dot or dot-dot segment, backslash, colon
 * or NUL, before or after percent-decoding.
 */
function Serve_SafePath(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (path === "/") return "index.html";
  if (path.startsWith("/") === false) return null;
  const parts = path.slice(1).split("/");
  for (const part of parts) {
    if (part === "" || part.startsWith(".") || /[\\:\0]/.test(part)) {
      return null;
    }
  }
  return parts.join("/");
}
/**
 * One byte range of a file of size bytes: { start, end } (inclusive), null to
 * send the whole file (no header, or one this doesn't read), or false when the
 * range starts past the end.
 */
function Serve_ParseRange(header, size) {
  if (header === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (m === null || m[1] === "" && m[2] === "") return null;
  let start;
  let end = size - 1;
  if (m[1] === "") start = Math.max(0, size - Number(m[2]));
  else {
    start = Number(m[1]);
    if (m[2] !== "") end = Math.min(end, Number(m[2]));
  }
  return start >= size || start > end ? false : {
    start,
    end,
  };
}
const joinPath = (dir, rel) => dir.replace(/[\\/]+$/, "") + "/" + rel;
const LISTING_MAX_FILES = 2e4;
const LISTING_MAX_DEPTH = 8;
/**
 * The body of dir's SERVE_LOOSE_LISTING, {"allPaks": boolean, "files":
 * [[name, size], ...]} with names relative to dir: each file under it a Quake folder may serve
 * (Serve_IsAllowedGameFile), leaving out paks under a folder (never mounted),
 * dot files and symlinks, at most LISTING_MAX_FILES files and
 * LISTING_MAX_DEPTH folders deep. null when dir isn't a directory. The engine
 * reads what it lists (src/fs/virtual_fs.ts), so a game directory's loose
 * files come before its paks without a request per file. "allPaks" says every
 * pak at the top is named, so the engine asks for no other: not when a link to
 * one is left out, or the listing is full.
 */
async function Serve_ListLooseFiles(dir) {
  try {
    if ((await stat(dir)).isDirectory() === false) return null;
  } catch {
    return null;
  }
  const files = [];
  let linkedPak = false;
  const walk = async (rel, depth) => {
    let entries;
    try {
      entries = await readdir(joinPath(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= LISTING_MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const name = rel === "" ? entry.name : rel + "/" + entry.name;
      if (rel === "" && entry.isSymbolicLink() && /\.pak$/i.test(name)) {
        linkedPak = true;
      }
      if (entry.isDirectory()) {
        if (depth < LISTING_MAX_DEPTH) await walk(name, depth + 1);
      } else if (
        entry.isFile() && Serve_IsAllowedGameFile(name) &&
        (rel === "" || /\.pak$/i.test(name) === false) &&
        name !== "icaro-files.json"
      ) {
        try {
          files.push([name, (await stat(joinPath(dir, name))).size]);
        } catch {}
      }
    }
  };
  await walk("", 0);
  const allPaks = !linkedPak && files.length < LISTING_MAX_FILES;
  return JSON.stringify({
    allPaks,
    files,
  });
}
/** The environment variable that names the data folder. */
const DATA_ENV = "ICARO_DATA";
/** The data folder's name under the user's home directory. */
const DATA_HOME_NAME = ".quake";
/**
 * The data folder from an environment lookup: ICARO_DATA (made absolute
 * against cwd), else <HOME or USERPROFILE>/.quake. Returns a path with forward
 * slashes and a trailing slash, or null when none of them is set.
 */
function DataDir_Resolve(get, cwd) {
  const named = get(DATA_ENV);
  let dir = null;
  if (named !== void 0 && named !== "") {
    dir = isAbsolute(named) ? named : resolve(cwd, named);
  } else {
    const home = nonEmpty(get("HOME")) ?? nonEmpty(get("USERPROFILE"));
    if (home !== null) dir = resolve(home, DATA_HOME_NAME);
  }
  if (dir === null) return null;
  dir = dir.replaceAll("\\", "/");
  return dir.endsWith("/") ? dir : dir + "/";
}
function nonEmpty(value) {
  return value !== void 0 && value !== "" ? value : null;
}
/**
 * The data folder of this process, as DataDir_Resolve. Under Deno it needs
 * --allow-env for ICARO_DATA, HOME and USERPROFILE; throws when no folder can
 * be named.
 */
function DataDir_Get() {
  const deno = globalThis.Deno;
  const dir = DataDir_Resolve(
    deno !== void 0 ?
      (name) => deno.env.get(name) :
      (name) => globalThis.process.env[name],
    deno !== void 0 ? deno.cwd() : globalThis.process.cwd(),
  );
  if (dir === null) {
    throw new Error(
      "No game data folder: set ICARO_DATA or HOME (default ~/.quake)",
    );
  }
  return dir;
}
({
  ...Object.freeze({
    open: null,
    sink: null,
  }),
});
/**
 * Names a game directory may not have, in any case: id1 is the base game,
 * and the others are the folders beside the game directories in static/.
 */
const COM_RESERVED_GAMEDIRS = Object.freeze([
  "id1",
  "rerelease",
  "librequake",
  "icaro",
  "maps",
  "music",
  "screenshots",
  "splash",
]);
/** A game directory's name, without the reserved names (comGameDirIsValid). */
const COM_GAMEDIR_NAME =
  /^[A-Za-z0-9_](?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){0,31}$/;
/**
 * Web-only rule for a game directory's name (-game, the servers' -game and
 * the browser's ?game=): 1 to 32 ASCII letters, digits, _, - and ., not
 * starting with - or ., with each . followed by a character other than . (so
 * no .., and no trailing . that Windows would drop), and not a name in
 * COM_RESERVED_GAMEDIRS. QuakeSpasm's COM_InitFilesystem refuses only a path
 * (.., /, \ or :), so releases name their folders `alk1.2`; this allowlist is
 * narrower on purpose, since the name reaches URLs and storage keys.
 * @see QuakeSpasm Quake/common.c COM_InitFilesystem
 */
function comGameDirIsValid(name) {
  return typeof name === "string" && COM_GAMEDIR_NAME.test(name) &&
    COM_RESERVED_GAMEDIRS.includes(name.toLowerCase()) === false;
}
/** The folders of <data> that are not game directories by COM_GameDirIsValid. */
const DATA_BASES = [
  "id1",
  "rerelease",
  "librequake",
  "icaro",
];
/** Whether a name may start a path in the data folder as a game directory. */
function DataDir_IsGameDir(name) {
  return comGameDirIsValid(name) ||
    DATA_BASES.includes(String(name).toLowerCase());
}
/**
 * Where the data folder holds a file the browser asks for as /static/<rest>
 * (rest has been through Serve_SafePath: no dot, empty or dot-dot part).
 * The browser's layouts:
 * - id1's paks (static/pak0.pak, ...) are <data>/id1/pak<N>.pak;
 * - a game directory or base (rerelease/..., librequake/..., icaro/...,
 *   hipnotic/...) is the same path in <data>;
 * - anything else is a loose file of id1 (static/maps/e1m1.bsp,
 *   static/music/track02.ogg): <data>/id1/<rest>.
 * Returns the candidate paths, first match wins; none for a name outside the
 * data folder's layout. Paks match in any case (PAK0.PAK), see DataDir_Find.
 */
function DataDir_Candidates(rest, data) {
  if (/^pak\d+\.pak$/i.test(rest)) return [data + "id1/" + rest];
  const slash = rest.indexOf("/");
  const out = [];
  if (slash > 0 && DataDir_IsGameDir(rest.slice(0, slash))) {
    out.push(data + rest);
  }
  const first = slash > 0 ? rest.slice(0, slash).toLowerCase() : "";
  if (DATA_BASES.includes(first) === false) out.push(data + "id1/" + rest);
  return out;
}
const COLORMAP_BYTES = 16384;
const FULLBRIGHT_FIRST = 224;
/** palette: 768 bytes of RGB. Returns the 16384-byte colormap. */
function Colormap_Build(palette) {
  if (palette.byteLength !== 768) {
    throw new Error("Colormap_Build: a palette is 768 bytes");
  }
  const out = new Uint8Array(COLORMAP_BYTES);
  for (let level = 0; level < 64; level++) {
    const num = 63 - level;
    for (let c = 0; c < 256; c++) {
      if (c >= FULLBRIGHT_FIRST) {
        out[level * 256 + c] = c;
        continue;
      }
      const r = Math.min(255, palette[c * 3] * num + 16 >> 5);
      const g = Math.min(255, palette[c * 3 + 1] * num + 16 >> 5);
      const b = Math.min(255, palette[c * 3 + 2] * num + 16 >> 5);
      let best = 0;
      let bestDist = 1e400;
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
const CELL = 8;
const SIDE$1 = 128;
/** Throws unless the source holds exactly the printable ASCII glyphs */
function checkGlyphs(glyphs) {
  for (const code of glyphs.keys()) {
    if (code < 32 || code > 126) {
      throw new Error(
        "Conchars_Build: glyph " + code +
          " is not printable ASCII (the other codes are drawn by conchars.js)",
      );
    }
  }
  for (let code = 32; code <= 126; code++) {
    if (glyphs.has(code) === false) {
      throw new Error("Conchars_Build: missing glyph " + code);
    }
  }
}
/** A cell: 64 values, 0 transparent, 1 ink, 2 shadow */
function inked(bits) {
  const cell = /* @__PURE__ */ new Uint8Array(64);
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      if (bits[y * CELL + x] === 0) continue;
      cell[y * CELL + x] = 1;
    }
  }
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      if (cell[y * CELL + x] === 1 && cell[(y + 1) * CELL + x + 1] === 0) {
        cell[(y + 1) * CELL + x + 1] = 2;
      }
    }
  }
  return cell;
}
/** Builds a cell from rows of text ('#' ink) */
function drawn(rows) {
  const bits = /* @__PURE__ */ new Uint8Array(64);
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      bits[y * CELL + x] = rows[y][x] === "#" ? 1 : 0;
    }
  }
  return bits;
}
/** The glyphs Quake's code draws by number, as bit grids (no shadow) */
function specials() {
  const out = /* @__PURE__ */ new Map();
  out.set(
    11,
    drawn([
      "########",
      "########",
      "########",
      "########",
      "########",
      "########",
      "########",
      "########",
    ]),
  );
  out.set(
    12,
    drawn([
      "........",
      ".#......",
      ".###....",
      ".#####..",
      ".#####..",
      ".###....",
      ".#......",
      "........",
    ]),
  );
  out.set(
    13,
    drawn([
      "........",
      "..#.....",
      "..###...",
      "..#####.",
      "..#####.",
      "..###...",
      "..#.....",
      "........",
    ]),
  );
  out.set(
    29,
    drawn([
      "........",
      "....#...",
      "....#...",
      "....####",
      "....####",
      "....#...",
      "....#...",
      "........",
    ]),
  );
  out.set(
    30,
    drawn([
      "........",
      "........",
      "........",
      "########",
      "########",
      "........",
      "........",
      "........",
    ]),
  );
  out.set(
    31,
    drawn([
      "........",
      "...#....",
      "...#....",
      "####....",
      "####....",
      "...#....",
      "...#....",
      "........",
    ]),
  );
  return out;
}
/** The menu slider's four pieces, 128-131 */
function slider() {
  const out = /* @__PURE__ */ new Map();
  out.set(
    128,
    drawn([
      "........",
      ".....#..",
      ".....#..",
      ".....###",
      ".....###",
      ".....#..",
      ".....#..",
      "........",
    ]),
  );
  out.set(
    129,
    drawn([
      "........",
      "........",
      "........",
      "########",
      "########",
      "........",
      "........",
      "........",
    ]),
  );
  out.set(
    130,
    drawn([
      "........",
      "..#.....",
      "..#.....",
      "###.....",
      "###.....",
      "..#.....",
      "..#.....",
      "........",
    ]),
  );
  out.set(
    131,
    drawn([
      "........",
      "..####..",
      ".######.",
      ".######.",
      ".######.",
      ".######.",
      "..####..",
      "........",
    ]),
  );
  return out;
}
/**
 * Builds the 16384-byte conchars lump from parsed glyph source
 * (Glyphs_Parse): exactly the printable ASCII codes 0x20-0x7e. Throws on a
 * missing or extra code.
 */
function Conchars_Build(glyphs) {
  checkGlyphs(glyphs);
  const first = new Map(glyphs);
  const drawnSpecials = specials();
  for (const [code, bits] of drawnSpecials) first.set(code, bits);
  first.set(10, /* @__PURE__ */ new Uint8Array(64));
  first.set(16, glyphs.get(91));
  first.set(17, glyphs.get(93));
  for (let d = 0; d < 10; d++) first.set(18 + d, glyphs.get(48 + d));
  const out = /* @__PURE__ */ new Uint8Array(16384);
  const put = (code, cell, ink, shadow) => {
    const ox = (code & 15) * CELL;
    const oy = (code >> 4) * CELL;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const v = cell[y * CELL + x];
        if (v === 0) continue;
        out[(oy + y) * SIDE$1 + ox + x] = v === 1 ? ink : shadow;
      }
    }
  };
  for (const [code, bits] of first) {
    const cell = code === 11 || code >= 29 && code <= 31 ? bits : inked(bits);
    if (code >= 18 && code <= 27) put(code, cell, 111, 101);
    else put(code, cell, 15, 5);
    if (code >= 4) {
      if (code >= 18 && code <= 27) put(code + 128, cell, 111, 101);
      else put(code + 128, cell, 95, 21);
    }
  }
  for (const [code, bits] of slider()) put(code, bits, 95, 21);
  return out;
}
/** A width x height image of palette indices, filled with one index */
var Image = class {
  constructor(width, height, fill) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height).fill(fill);
  }
  /** Sets a pixel; coordinates outside the image are ignored */
  set(x, y, c) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.data[y * this.width + x] = c;
  }
  get(x, y) {
    return this.data[y * this.width + x];
  }
  /** Fills x0 <= x < x1, y0 <= y < y1 */
  rect(x0, y0, x1, y1, c) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) this.set(x, y, c);
    }
  }
  /** Fills the w x h rectangle whose top left pixel is (x, y) */
  fill(x, y, w, h, c) {
    this.rect(x, y, x + w, y + h, c);
  }
  /**
   * Calls pick(x, y) for every pixel whose centre is inside the shape that
   * inside(px, py) describes (px, py are the pixel centre); pick returns an
   * index, or -1 to leave the pixel alone.
   */
  shape(inside, pick) {
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (inside(x + .5, y + .5) === false) continue;
        const c = pick(x, y);
        if (c >= 0) this.data[y * this.width + x] = c;
      }
    }
  }
};
/**
 * Draws a mask (one byte per pixel of image, 0 empty): outlines it in 8
 * directions with outline, then colours its pixels shade(x, y).
 */
function paintMask(image, mask, outline, shade) {
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (mask[y * image.width + x] === 0) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (
            nx < 0 || ny < 0 || nx >= image.width || ny >= image.height
          ) continue;
          if (mask[ny * image.width + nx] === 0) image.set(nx, ny, outline);
        }
      }
    }
  }
  for (let y = 0; y < image.height; y++) {
    for (
      let x = 0;
      x < image.width;
      x++
    ) if (mask[y * image.width + x] !== 0) image.set(x, y, shade(x, y));
  }
}
/** True when (x, y) is inside the circle at (cx, cy) of radius r */
function inCircle(x, y, cx, cy, r) {
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}
/**
 * Even-odd point in polygon; pts is [x0, y0, x1, y1, ...]. Uses only
 * comparisons, subtraction, multiplication and division.
 */
function inPolygon(x, y, pts) {
  let inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], yi = pts[i * 2 + 1];
    const xj = pts[j * 2], yj = pts[j * 2 + 1];
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
/** An integer hash of a position and a seed, 0 to 2^32 - 1 */
function Hash2(x, y, seed) {
  let h = Math.imul(x | 0, 668265261) ^ Math.imul(y | 0, 374761393) ^
    Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ h >>> 15, 0x85ebca6b);
  h = Math.imul(h ^ h >>> 13, 0xc2b2ae35);
  return (h ^ h >>> 16) >>> 0;
}
/** 4x4 ordered-dither thresholds, 0 to 15 */
const BAYER4 = [
  0,
  8,
  2,
  10,
  12,
  4,
  14,
  6,
  3,
  11,
  1,
  9,
  15,
  7,
  13,
  5,
];
/**
 * Picks between two palette indices lo and hi for a fraction t16 (0 to 16) of
 * hi, with ordered dithering at (x, y).
 */
function Dither(x, y, lo, hi, t16) {
  return BAYER4[(y & 3) * 4 + (x & 3)] < t16 ? hi : lo;
}
/** A qpic lump: int32 width, int32 height (little-endian), then the indices */
function Qpic_Make(image) {
  const out = new Uint8Array(8 + image.data.length);
  const view = new DataView(out.buffer);
  view.setInt32(0, image.width, true);
  view.setInt32(4, image.height, true);
  out.set(image.data, 8);
  return out;
}
/**
 * Draws text with the conchars lump's plain ink, scaled by an integer, in one
 * colour. Only the ink pixels are drawn (no shadow).
 */
function drawText(image, conchars, text, x, y, scale, colour) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const ox = (code & 15) * 8;
    const oy = (code >> 4) * 8;
    for (let cy = 0; cy < 8; cy++) {
      for (let cx = 0; cx < 8; cx++) {
        if (conchars[(oy + cy) * 128 + ox + cx] !== 15) continue;
        image.rect(
          x + (i * 8 + cx) * scale,
          y + cy * scale,
          x + (i * 8 + cx + 1) * scale,
          y + (cy + 1) * scale,
          colour,
        );
      }
    }
  }
}
/**
 * The mark on the 32-unit grid of the status bar's sigils and the menus'
 * plaque, a sun above two raised wings: whether a point is in its sun, or in a
 * wing. Their shading is their own.
 */
const SIGIL_WING = [
  14.5,
  15,
  1.5,
  7,
  4,
  5.5,
  5,
  9,
  9,
  7,
  10,
  11,
  13,
  13,
];
const SIGIL_WING_R = SIGIL_WING.map((v, i) => i % 2 === 0 ? 32 - v : v);
const inSigilSun = (x, y) => inCircle(x, y, 16, 6, 5.2);
const inSigilWings = (x, y) =>
  inPolygon(x, y, SIGIL_WING) || inPolygon(x, y, SIGIL_WING_R);
/**
 * The Icaro mark's shapes, as apps/web/static/icon.svg draws them (512x512, its group
 * moved down 36): the sun's [ x, y, radius ] and each wing's polygon.
 */
const MARK_SUN = [
  256,
  176,
  72,
];
const MARK_WING = [...[
  236,
  304,
  60,
  212,
  84,
  286,
  112,
  280,
], ...[
  132,
  336,
  162,
  330,
  186,
  382,
  236,
  408,
]];
const MARK_WING_R = MARK_WING.map((v, i) => i % 2 === 0 ? 512 - v : v);
/**
 * The console background: a dark blue-grey vertical gradient (dithered
 * between neighbouring palette indices), the Icaro mark of apps/web/static/icon.svg (a
 * sun above two raised wings) dimmed so the console's text stays readable, and
 * the name under it. Returns the lump (a qpic). conchars is the built conchars
 * lump, for the name.
 */
function Conback_Build(conchars) {
  const image = new Image(320, 200, 32);
  for (let y = 0; y < 200; y++) {
    const v = Math.floor(y * 64 / 200);
    const base = 32 + (v >> 4);
    for (let x = 0; x < 320; x++) {
      image.set(x, y, Dither(x, y, base, base + 1, v & 15));
    }
  }
  const s = .36;
  const ox = 160 - 256 * s;
  const oy = 92 - 256 * s;
  const [sun, wing, wingR] = [
    MARK_SUN,
    MARK_WING,
    MARK_WING_R,
  ];
  const to = (px, py) => [(px - ox) / s, (py - oy) / s];
  image.shape(
    (px, py) => {
      const [sx, sy] = to(px, py);
      return inCircle(sx, sy, sun[0], sun[1], sun[2]);
    },
    (x, y) =>
      Dither(
        x,
        y,
        20,
        21,
        Math.min(15, Math.max(0, Math.floor((y - 37) * 16 / 55))),
      ),
  );
  image.shape(
    (px, py) => {
      const [sx, sy] = to(px, py);
      return inPolygon(sx, sy, wing) || inPolygon(sx, sy, wingR);
    },
    (x, y) =>
      Dither(
        x,
        y,
        38,
        39,
        Math.min(15, Math.max(0, Math.floor((y - 60) * 16 / 90))),
      ),
  );
  drawText(image, conchars, "ICARO", 120, 150, 2, 40);
  return Qpic_Make(image);
}
/**
 * backtile: 64x64 and seamless (the drawing wraps at its own size): a dark
 * lattice of diagonals every 16 pixels over faint noise.
 */
function Backtile_Build() {
  const image = new Image(64, 64, 33);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      let c = 33 + (Hash2(x, y, 1) % 4 === 0 ? 1 : 0);
      if ((x + y & 15) === 0 || (x - y & 15) === 0) c = 36;
      image.set(x, y, c);
    }
  }
  return Qpic_Make(image);
}
/** disc: 24x24, a disc with a hole and a label, drawn at the top right */
function Disc_Build() {
  const image = new Image(24, 24, 255);
  const c = 12;
  image.shape((x, y) => inCircle(x, y, c, c, 11.5), (x, y) => {
    const dx = x + .5 - c, dy = y + .5 - c;
    const d2 = dx * dx + dy * dy;
    if (d2 <= 6) return 255;
    if (d2 <= 20) return 95;
    if (d2 > 100) return 5;
    return dx + dy < 0 ? 13 : 8;
  });
  return Qpic_Make(image);
}
/** net: 32x32, two unplugged ends with a lightning bolt between them */
function Net_Build() {
  const image = new Image(32, 32, 255);
  const plug = (mirror) => {
    const mx = (x0, x1) => mirror ? [31 - x1 + 1, 31 - x0 + 1] : [x0, x1];
    const box = (x0, y0, x1, y1, col) => {
      const [a, b] = mx(x0, x1);
      image.rect(a, y0, b, y1, col);
    };
    box(0, 15, 4, 17, 6);
    box(3, 10, 13, 22, 4);
    box(3, 10, 12, 21, 10);
    box(3, 10, 12, 11, 15);
    box(13, 12, 15, 14, 15);
    box(13, 18, 15, 20, 15);
  };
  plug(false);
  plug(true);
  const bolt = [
    17,
    5,
    11,
    16,
    15,
    16,
    13,
    27,
    21,
    14,
    17,
    14,
    20,
    5,
  ];
  image.shape((x, y) => inPolygon(x, y, bolt), () => 111);
  return Qpic_Make(image);
}
/** turtle: 32x32, the slow-frame indicator: a turtle in profile */
function Turtle_Build() {
  const image = new Image(32, 32, 255);
  const body = 63, shell = 58, plate = 60;
  image.rect(5, 23, 26, 26, body);
  image.rect(7, 26, 12, 30, body);
  image.rect(19, 26, 24, 30, body);
  image.shape((x, y) =>
    inPolygon(x, y, [
      5,
      24,
      0,
      22,
      1,
      27,
      5,
      26,
    ]), () => body);
  image.shape((x, y) => inCircle(x, y, 28, 20, 3.6), () => body);
  image.set(29, 19, 0);
  image.shape((x, y) => {
    const dx = (x - 15) / 11, dy = (y - 23) / 11;
    return y <= 23 && dx * dx + dy * dy <= 1;
  }, (x, y) => ((x >> 2) + (y >> 2) & 1) === 0 ? shell : plate);
  return Qpic_Make(image);
}
/**
 * Parses glyph source text. Returns a Map from character code to a
 * Uint8Array(64) of 0 (off) and 1 (on), row by row. Throws an Error naming the
 * line for a bad header, a bad or short grid, a duplicate code or a stray line.
 */
function Glyphs_Parse(text) {
  const glyphs = /* @__PURE__ */ new Map();
  const lines = text.split("\n");
  let code = -1;
  let rows = 0;
  let bits = null;
  let headerLine = 0;
  const fail = (n, message) => {
    throw new Error("Glyphs_Parse: line " + n + ": " + message);
  };
  const finish = () => {
    if (bits !== null && rows !== 8) {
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
      bits = /* @__PURE__ */ new Uint8Array(64);
      glyphs.set(code, bits);
      rows = 0;
      headerLine = n;
      continue;
    }
    if (bits === null) fail(n, "a grid row outside a glyph");
    if (rows === 8) fail(n, "glyph " + code + " has more than 8 rows");
    if (!/^[#.]{8}$/.test(line)) {
      fail(
        n,
        "a row is exactly 8 '#' or '.' characters, got " + JSON.stringify(line),
      );
    }
    for (let x = 0; x < 8; x++) bits[rows * 8 + x] = line[x] === "#" ? 1 : 0;
    rows++;
  }
  finish();
  return glyphs;
}
/** The space's width, in glyph columns, and the gap between glyphs */
const SPACE_COLUMNS = 3;
const GAP_COLUMNS = 1;
const boundsCache = /* @__PURE__ */ new WeakMap();
/** [first, last] columns that hold ink, or null for a blank glyph */
function glyphBounds(glyphs, code) {
  let cache = boundsCache.get(glyphs);
  if (cache === void 0) {
    cache = /* @__PURE__ */ new Map();
    boundsCache.set(glyphs, cache);
  }
  let bounds = cache.get(code);
  if (bounds !== void 0) return bounds;
  const bits = glyphs.get(code);
  if (bits === void 0) {
    throw new Error("bigfont: no glyph for character code " + code);
  }
  let first = 8;
  let last = -1;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (bits[y * 8 + x] === 0) continue;
      if (x < first) first = x;
      if (x > last) last = x;
    }
  }
  bounds = last < 0 ? null : [first, last];
  cache.set(code, bounds);
  return bounds;
}
/** The width in pixels of text at a scale, without the outline */
function Text_Width(glyphs, text, scale) {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const b = glyphBounds(glyphs, text.charCodeAt(i));
    const columns = b === null ? SPACE_COLUMNS : b[1] - b[0] + 1;
    w += (columns + GAP_COLUMNS) * scale;
  }
  return w === 0 ? 0 : w - GAP_COLUMNS * scale;
}
/**
 * Draws text with its top left ink corner at (x, y): scale pixels per glyph
 * pixel, a ramp of palette indices from the top of the glyph cell (8 rows) to
 * its bottom, and an outline colour one pixel around the ink. bold widens the
 * ink by one pixel to the right. Returns the width drawn.
 */
function Text_Draw(image, glyphs, text, x, y, scale, ramp, outline, bold) {
  const mask = new Uint8Array(image.width * image.height);
  const mark = (px, py) => {
    if (px < 0 || py < 0 || px >= image.width || py >= image.height) return;
    mask[py * image.width + px] = 1;
  };
  let cx = x;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const b = glyphBounds(glyphs, code);
    if (b === null) {
      cx += 4 * scale;
      continue;
    }
    const bits = glyphs.get(code);
    for (let gy = 0; gy < 8; gy++) {
      for (let gx = b[0]; gx <= b[1]; gx++) {
        if (bits[gy * 8 + gx] === 0) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = cx + (gx - b[0]) * scale + sx;
            const py = y + gy * scale + sy;
            mark(px, py);
            if (bold === true) mark(px + 1, py);
          }
        }
      }
    }
    cx += (b[1] - b[0] + 1 + GAP_COLUMNS) * scale;
  }
  paintMask(image, mask, outline, (_px, py) => {
    let row = Math.floor((py - y) * ramp.length / (8 * scale));
    if (row < 0) row = 0;
    if (row >= ramp.length) row = ramp.length - 1;
    return ramp[row];
  });
  return Text_Width(glyphs, text, scale);
}
/**
 * A transparent width x height picture of lines of text, one per pitch pixels
 * down from the top (the first line's ink starts y0 down). o: { scale, ramp,
 * outline, center (true to centre each line, else x0 from the left), x0, y0,
 * bold }.
 */
function Text_Pic(glyphs, lines, width, height, pitch, o) {
  const image = new Image(width, height, 255);
  for (let i = 0; i < lines.length; i++) {
    const w = Text_Width(glyphs, lines[i], o.scale);
    const x = o.center === true ? Math.floor((width - w) / 2) : o.x0;
    Text_Draw(
      image,
      glyphs,
      lines[i],
      x,
      o.y0 + i * pitch,
      o.scale,
      o.ramp,
      o.outline,
      o.bold,
    );
  }
  return image;
}
const TITLE_RAMP$1 = [
  192,
  193,
  194,
  195,
  196,
  197,
  198,
  199,
];
/** [title, lines]: a line may be "key|what it does" */
const PAGES = [
  ["Icaro", [
    "A web-native game engine based on",
    "modern Quake engines.",
    "",
    "This is Icaro's own base content:",
    "the engine starts and runs on it",
    "with no Quake data installed.",
    "",
    "Up/Down or Left/Right turn the",
    "pages of this help. Esc leaves it.",
  ]],
  ["Moving", [
    "W, Up|walk forward",
    "S, Down|walk back",
    "A, D|strafe left/right",
    "Left, Right|turn",
    "Space|jump",
    "E, C|swim up, swim down",
    "Shift|hold to run",
    "Mouse|look around",
    "Mouse 2|jump",
  ]],
  ["Fighting", [
    "Mouse 1, Ctrl|fire",
    "1 to 8|choose a weapon",
    "/|next weapon",
    "Wheel down|next weapon",
    "Wheel up|previous weapon",
    "Tab|hold for the scores",
  ]],
  ["Keys", [
    "Esc|menu",
    "~ or `|console",
    "F1|this help",
    "F2, F3|save, load",
    "F4|options",
    "F5|multiplayer",
    "F6, F9|quick save/load",
    "F10|quit",
    "F12|screenshot",
    "Pause|pause the game",
  ]],
  ["Multiplayer", [
    "F5 opens the multiplayer menu:",
    "",
    "Join Game|find a room",
    "New Game|host a game",
    "Setup|name and colours",
    "",
    "T|talk to everyone",
    "Tab|hold for the scores",
  ]],
  ["Console", [
    "Open it with ~ or `. Some commands:",
    "",
    "map name|start a map",
    "bind key cmd|bind a key",
    "exec file|run a config file",
    "echo text|print a line",
    "cmdlist|list the commands",
    "cvarlist|list the settings",
    "quit|leave",
  ]],
];
/** Draws text with the conchars lump's own pixels (ink and shadow) */
function drawChars(image, conchars, text, x, y, colourHalf) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i) + (colourHalf ? 128 : 0);
    const ox = (code & 15) * 8;
    const oy = (code >> 4) * 8;
    for (let cy = 0; cy < 8; cy++) {
      for (let cx = 0; cx < 8; cx++) {
        const c = conchars[(oy + cy) * 128 + ox + cx];
        if (c !== 0) image.set(x + i * 8 + cx, y + cy, c);
      }
    }
  }
}
/** The page's slate background and its frame */
function background(image) {
  const w = image.width;
  const h = image.height;
  for (let y = 0; y < h; y++) {
    const v = Math.floor((h - 1 - y) * 32 / (h - 1));
    const base = 33 + (v >> 4);
    for (let x = 0; x < w; x++) {
      let c = Dither(x, y, base, base + 1, v & 15);
      if (Hash2(x, y, 11) % 13 === 0) c = base;
      image.set(x, y, c);
    }
  }
  image.fill(6, 6, w - 12, 1, 195);
  image.fill(6, h - 7, w - 12, 1, 195);
  image.fill(6, 6, 1, h - 12, 195);
  image.fill(w - 7, 6, 1, h - 12, 195);
  image.fill(8, 8, w - 16, 1, 38);
  image.fill(8, h - 9, w - 16, 1, 33);
  image.fill(8, 8, 1, h - 16, 38);
  image.fill(w - 9, 8, 1, h - 16, 33);
}
/** The six pages: an array of { name, data } ("gfx/help0.lmp"...) */
function Help_Build(glyphs, conchars) {
  const out = [];
  for (let n = 0; n < PAGES.length; n++) {
    const [heading, lines] = PAGES[n];
    const image = new Image(320, 200, 34);
    background(image);
    const head = Text_Pic(glyphs, [heading], 320, 28, 28, {
      scale: 3,
      ramp: TITLE_RAMP$1,
      outline: 206,
      center: true,
      y0: 2,
    });
    for (let y = 0; y < 28; y++) {
      for (let x = 0; x < 320; x++) {
        const c = head.get(x, y);
        if (c !== 255) image.set(x, 18 + y, c);
      }
    }
    const rule = Text_Width(glyphs, heading, 3) + 24;
    image.fill(160 - (rule >> 1), 50, rule, 1, 195);
    let y = 64;
    for (const line of lines) {
      const bar = line.indexOf("|");
      if (bar < 0) drawChars(image, conchars, line, 24, y, false);
      else {
        drawChars(image, conchars, line.substring(0, bar), 24, y, true);
        drawChars(image, conchars, line.substring(bar + 1), 136, y, false);
      }
      y += 12;
    }
    out.push({
      name: "gfx/help" + n + ".lmp",
      data: Qpic_Make(image),
    });
  }
  return out;
}
/** A width x height drawing of tones, all transparent */
const Tones = (width, height) => new Image(width, height, 0);
function circle(t, cx, cy, r, tone) {
  t.shape((x, y) => inCircle(x, y, cx, cy, r), () => tone);
}
function polygon(t, pts, tone) {
  t.shape((x, y) => inPolygon(x, y, pts), () => tone);
}
/** A horizontal cylinder: light on top, mid, dark under */
function cyl(t, x, y, w, h) {
  for (let j = 0; j < h; j++) {
    let tone = 3;
    if (h === 1) tone = 3;
    else if (j === 0) tone = 4;
    else if (j === h - 1) tone = 2;
    t.fill(x, y + j, w, 1, tone);
  }
}
/** A vertical cylinder: light on the left, mid, dark on the right */
function vcyl(t, x, y, w, h) {
  for (let i = 0; i < w; i++) {
    let tone = 3;
    if (w === 1) tone = 3;
    else if (i === 0) tone = 4;
    else if (i === w - 1) tone = 2;
    t.fill(x + i, y, 1, h, tone);
  }
}
/** Outlines the drawing: every empty pixel next to a drawn one */
function outline$1(t) {
  const drawn = (x, y) =>
    x >= 0 && y >= 0 && x < t.width && y < t.height && t.get(x, y) !== 0;
  const marks = [];
  for (let y = 0; y < t.height; y++) {
    for (let x = 0; x < t.width; x++) {
      if (drawn(x, y)) continue;
      if (
        drawn(x - 1, y) || drawn(x + 1, y) || drawn(x, y - 1) || drawn(x, y + 1)
      ) marks.push(x, y);
    }
  }
  for (let i = 0; i < marks.length; i += 2) t.set(marks[i], marks[i + 1], 1);
  return t;
}
/**
 * Colour keys: the palette index of each tone (outline, dark, mid, light,
 * white, accent), for Quake's palette.
 */
const KEYS = {
  grey: [
    1,
    4,
    8,
    12,
    15,
    95,
  ],
  gold: [
    205,
    199,
    195,
    193,
    192,
    111,
  ],
  silver: [
    2,
    6,
    10,
    13,
    15,
    134,
  ],
  red: [
    225,
    229,
    231,
    233,
    238,
    109,
  ],
  green: [
    189,
    183,
    179,
    177,
    176,
    109,
  ],
  blue: [
    221,
    214,
    211,
    209,
    245,
    109,
  ],
  steel: [
    221,
    36,
    41,
    45,
    245,
    94,
  ],
};
/** A drawing as a qpic through a key (tone 0 stays transparent) */
function Icon_Pic(tones, key) {
  const image = new Image(tones.width, tones.height, 255);
  for (let i = 0; i < tones.data.length; i++) {
    const t = tones.data[i];
    if (t !== 0) image.data[i] = key[t - 1];
  }
  return Qpic_Make(image);
}
/**
 * The weapons, in the engine's order: shotgun, sshotgun, nailgun, snailgun,
 * rlaunch (grenades), srlaunch (rockets), lightng. 24x16, the lightning gun
 * 48x16, all pointing right with a pixel of room for the outline.
 */
const WEAPON_NAMES = [
  "shotgun",
  "sshotgun",
  "nailgun",
  "snailgun",
  "rlaunch",
  "srlaunch",
  "lightng",
];
function Weapon_Draw(name) {
  const t = Tones(name === "lightng" ? 48 : 24, 16);
  switch (name) {
    case "shotgun":
      t.fill(1, 8, 7, 4, 6);
      t.fill(1, 8, 7, 1, 4);
      cyl(t, 7, 6, 6, 4);
      cyl(t, 12, 5, 10, 3);
      cyl(t, 12, 8, 8, 2);
      t.fill(14, 10, 5, 2, 6);
      t.fill(9, 10, 1, 3, 2);
      t.fill(21, 5, 1, 1, 5);
      break;
    case "sshotgun":
      t.fill(0, 8, 7, 4, 6);
      t.fill(0, 8, 7, 1, 4);
      cyl(t, 6, 5, 5, 5);
      cyl(t, 10, 4, 12, 3);
      cyl(t, 10, 7, 12, 3);
      t.fill(13, 10, 6, 2, 6);
      t.fill(8, 10, 1, 3, 2);
      t.fill(21, 4, 1, 1, 5);
      break;
    case "nailgun":
      cyl(t, 4, 6, 13, 5);
      cyl(t, 17, 7, 5, 2);
      t.fill(7, 3, 6, 3, 3);
      t.fill(8, 4, 1, 1, 5);
      t.fill(10, 4, 1, 1, 5);
      t.fill(8, 11, 3, 4, 6);
      t.fill(21, 7, 1, 1, 5);
      break;
    case "snailgun":
      cyl(t, 2, 5, 15, 6);
      cyl(t, 17, 5, 5, 2);
      cyl(t, 17, 8, 5, 2);
      cyl(t, 5, 2, 9, 3);
      t.fill(7, 3, 1, 1, 5);
      t.fill(10, 3, 1, 1, 5);
      t.fill(6, 11, 3, 4, 6);
      t.fill(12, 11, 3, 3, 2);
      t.fill(21, 5, 1, 1, 5);
      break;
    case "rlaunch":
      t.fill(1, 8, 5, 3, 6);
      circle(t, 10, 8, 4.4, 3);
      circle(t, 9, 7, 2.4, 4);
      t.fill(10, 7, 1, 1, 6);
      t.fill(8, 9, 1, 1, 6);
      cyl(t, 14, 6, 8, 3);
      t.fill(9, 12, 3, 3, 6);
      t.fill(21, 6, 1, 1, 5);
      break;
    case "srlaunch":
      cyl(t, 3, 4, 18, 5);
      t.fill(20, 3, 2, 7, 2);
      t.fill(20, 3, 2, 1, 4);
      t.fill(1, 5, 2, 3, 2);
      t.fill(8, 2, 3, 2, 2);
      t.fill(9, 9, 3, 5, 6);
      t.fill(14, 9, 2, 3, 2);
      t.fill(5, 5, 1, 1, 5);
      t.fill(17, 5, 2, 3, 6);
      break;
    case "lightng":
      t.fill(0, 7, 5, 3, 6);
      cyl(t, 4, 6, 16, 5);
      t.fill(8, 11, 3, 4, 6);
      cyl(t, 19, 7, 24, 3);
      for (let x = 22; x <= 38; x += 4) {
        t.fill(x, 5, 2, 7, 6);
        t.fill(x, 5, 2, 1, 4);
      }
      t.fill(42, 4, 2, 2, 5);
      t.fill(42, 11, 2, 2, 5);
      t.fill(44, 3, 2, 2, 4);
      t.fill(44, 12, 2, 2, 4);
      t.fill(45, 7, 2, 2, 5);
      break;
    default:
      throw new Error("Weapon_Draw: no weapon " + name);
  }
  return outline$1(t);
}
/** A silver or gold key, 16x16: a ring, a shaft and two teeth */
function Key_Draw() {
  const t = Tones(16, 16);
  circle(t, 8, 4.5, 3.6, 3);
  circle(t, 8, 4.5, 1.6, 0);
  t.fill(5, 2, 2, 1, 4);
  t.fill(7, 8, 2, 7, 3);
  t.fill(7, 8, 1, 7, 4);
  t.fill(9, 11, 3, 2, 3);
  t.fill(9, 14, 2, 1, 3);
  return outline$1(t);
}
/** The invisibility pick-up, 16x16: an eye */
function Invis_Draw() {
  const t = Tones(16, 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = (x + .5 - 8) / 7;
      const dy = (y + .5 - 8) / 4.2;
      if (dx * dx + dy * dy <= 1) t.set(x, y, 4);
    }
  }
  circle(t, 8, 8, 3.2, 3);
  circle(t, 8, 8, 1.6, 2);
  t.set(7, 7, 5);
  return outline$1(t);
}
/** The invulnerability pick-up, 16x16: a shield with a star */
function Invuln_Draw() {
  const t = Tones(16, 16);
  polygon(t, [
    2,
    1,
    14,
    1,
    14,
    8,
    8,
    15,
    2,
    8,
  ], 3);
  polygon(t, [
    3,
    2,
    8,
    2,
    8,
    13,
    3,
    8,
  ], 4);
  polygon(t, [
    8,
    4,
    9,
    7,
    12,
    7,
    9.6,
    9,
    10.5,
    12,
    8,
    10,
    5.5,
    12,
    6.4,
    9,
    4,
    7,
    7,
    7,
  ], 6);
  return outline$1(t);
}
/** The biosuit pick-up, 16x16: a helmet and shoulders */
function Suit_Draw() {
  const t = Tones(16, 16);
  t.fill(2, 11, 12, 4, 2);
  t.fill(2, 11, 12, 1, 3);
  circle(t, 8, 6.5, 5.2, 3);
  circle(t, 7, 5.5, 2.5, 4);
  t.fill(4, 5, 8, 4, 6);
  t.fill(5, 5, 2, 1, 5);
  return outline$1(t);
}
/** The quad damage pick-up, 16x16: four squares in a frame */
function Quad_Draw() {
  const t = Tones(16, 16);
  t.fill(1, 1, 14, 14, 2);
  t.fill(2, 2, 5, 5, 6);
  t.fill(9, 2, 5, 5, 6);
  t.fill(2, 9, 5, 5, 6);
  t.fill(9, 9, 5, 5, 6);
  t.fill(2, 2, 5, 1, 5);
  t.fill(9, 2, 5, 1, 5);
  t.fill(2, 9, 5, 1, 5);
  t.fill(9, 9, 5, 1, 5);
  return outline$1(t);
}
/** Two shotgun shells standing up, 24x24 */
function Shells_Draw() {
  const t = Tones(24, 24);
  for (const x of [4, 13]) {
    vcyl(t, x, 5, 7, 11);
    t.fill(x, 16, 7, 4, 6);
    t.fill(x, 16, 7, 1, 5);
    t.fill(x + 1, 3, 5, 2, 2);
  }
  return outline$1(t);
}
/** A bundle of nails, 24x24 */
function Nails_Draw() {
  const t = Tones(24, 24);
  for (let i = 0; i < 4; i++) {
    const x = 3 + i * 5;
    t.fill(x, 4, 4, 2, 4);
    t.fill(x + 1, 6, 2, 14, 3);
    t.fill(x + 1, 6, 1, 14, 4);
    t.fill(x + 1, 20, 1, 1, 2);
  }
  t.fill(2, 12, 20, 3, 6);
  t.fill(2, 12, 20, 1, 5);
  return outline$1(t);
}
/** A rocket pointing up, 24x24 */
function Rocket_Draw() {
  const t = Tones(24, 24);
  polygon(t, [
    12,
    1,
    16,
    8,
    8,
    8,
  ], 6);
  vcyl(t, 8, 8, 8, 10);
  polygon(t, [
    8,
    14,
    3,
    22,
    8,
    20,
  ], 2);
  polygon(t, [
    16,
    14,
    21,
    22,
    16,
    20,
  ], 2);
  t.fill(8, 18, 8, 3, 2);
  t.fill(10, 21, 4, 2, 6);
  t.fill(9, 11, 6, 2, 6);
  return outline$1(t);
}
/** A power cell, 24x24: a battery with a terminal and a bolt */
function Cells_Draw() {
  const t = Tones(24, 24);
  t.fill(9, 2, 6, 3, 4);
  vcyl(t, 5, 5, 14, 17);
  t.fill(5, 5, 14, 2, 2);
  polygon(t, [
    13,
    8,
    8,
    15,
    11.5,
    15,
    10.5,
    21,
    16,
    13,
    12.5,
    13,
    14,
    8,
  ], 6);
  return outline$1(t);
}
/**
 * The armour, 24x24: a breastplate (the key makes it green, yellow or red).
 */
function Armor_Draw() {
  const t = Tones(24, 24);
  polygon(t, [
    2,
    3,
    8,
    1,
    16,
    1,
    22,
    3,
    21,
    12,
    17,
    20,
    12,
    23,
    7,
    20,
    3,
    12,
  ], 3);
  polygon(t, [
    3,
    4,
    8,
    2,
    12,
    2,
    12,
    22,
    7,
    19,
    4,
    12,
  ], 4);
  polygon(t, [
    12,
    2,
    16,
    2,
    21,
    4,
    20,
    12,
    16,
    19,
    12,
    22,
  ], 2);
  t.fill(11, 3, 2, 19, 6);
  t.fill(6, 8, 12, 2, 6);
  t.fill(7, 8, 2, 1, 5);
  return outline$1(t);
}
const HEADER_BYTES$1 = 12;
const ENTRY_BYTES$1 = 32;
/**
 * lumps: an array of { name, type, data } (data a Uint8Array; name 1-15
 * characters of a-z, 0-9, _, and the * and + that start the names of Quake's
 * liquids and animated textures, lowercase because wCleanupName lowercases
 * what it looks up; type 0-255). Returns the WAD's bytes. Throws on a bad or
 * duplicate name or a bad type.
 */
function Wad_Write(lumps) {
  const sorted = lumps.slice().sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  let pos = HEADER_BYTES$1;
  const positions = [];
  for (let i = 0; i < sorted.length; i++) {
    const { name, type, data } = sorted[i];
    if (
      typeof name !== "string" || !/^[*+]?[a-z0-9_]+$/.test(name) ||
      name.length > 15
    ) throw new Error("Wad_Write: bad lump name " + JSON.stringify(name));
    if (i > 0 && sorted[i - 1].name === name) {
      throw new Error("Wad_Write: duplicate lump " + name);
    }
    if (!Number.isInteger(type) || type < 0 || type > 255) {
      throw new Error("Wad_Write: bad type " + type + " for " + name);
    }
    positions.push(pos);
    pos += data.byteLength + 3 & -4;
  }
  const out = new Uint8Array(pos + sorted.length * ENTRY_BYTES$1);
  const view = new DataView(out.buffer);
  out.set([
    87,
    65,
    68,
    50,
  ]);
  view.setInt32(4, sorted.length, true);
  view.setInt32(8, pos, true);
  for (let i = 0; i < sorted.length; i++) {
    const { name, type, data } = sorted[i];
    out.set(data, positions[i]);
    const entry = pos + i * ENTRY_BYTES$1;
    view.setInt32(entry, positions[i], true);
    view.setInt32(entry + 4, data.byteLength, true);
    view.setInt32(entry + 8, data.byteLength, true);
    out[entry + 12] = type;
    out[entry + 13] = 0;
    for (let j = 0; j < name.length; j++) {
      out[entry + 16 + j] = name.charCodeAt(j);
    }
  }
  return out;
}
/**
 * Writes a miptex into bytes at at: its header, then pixels, its four mips one
 * after another.
 */
function Miptex_Write(bytes, at, name, width, height, pixels) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at);
  bytes.set(new TextEncoder().encode(name), at);
  view.setUint32(16, width, true);
  view.setUint32(20, height, true);
  let ofs = 40;
  for (let level = 0; level < 4; level++) {
    view.setUint32(24 + level * 4, ofs, true);
    ofs += (width >> level) * (height >> level);
  }
  bytes.set(pixels, at + 40);
}
const DIGIT_RAMP = [
  192,
  193,
  194,
  195,
  196,
  197,
  198,
  199,
];
const DIGIT_OUTLINE = 206;
const ALERT_RAMP = [
  251,
  251,
  250,
  250,
  249,
  249,
  248,
  248,
];
const ALERT_OUTLINE = 65;
/**
 * Fills the shape (inside(x, y) at pixel centres) with a ramp from y0 to y1
 * and outlines it in 8 directions.
 */
function shapeFill(image, inside, ramp, y0, y1, outline) {
  const mask = new Uint8Array(image.width * image.height);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (inside(x + .5, y + .5)) mask[y * image.width + x] = 1;
    }
  }
  paintMask(image, mask, outline, (_x, y) => {
    let r = Math.floor((y - y0) * ramp.length / (y1 - y0));
    if (r < 0) r = 0;
    if (r >= ramp.length) r = ramp.length - 1;
    return ramp[r];
  });
}
/**
 * The 16 numbers and signs of one set: num_0-9, minus, colon, slash. The
 * digits are the console font's, three times as big and a pixel bolder,
 * centred in 24x24; the colon and slash sit at the left of theirs, because
 * the engine draws them 2 and 12 pixels from the digits beside them
 * (Sbar_IntermissionPicture's layout).
 */
function numberLumps(glyphs, prefix, ramp, outline) {
  const out = [];
  for (let d = 0; d < 10; d++) {
    const image = new Image(24, 24, 255);
    Text_Draw(image, glyphs, String(d), 4, 2, 3, ramp, outline, true);
    out.push({
      name: prefix + d,
      data: Qpic_Make(image),
    });
  }
  const minus = new Image(24, 24, 255);
  shapeFill(
    minus,
    (x, y) => x >= 5 && x <= 19 && y >= 10 && y <= 14,
    ramp,
    10,
    14,
    outline,
  );
  out.push({
    name: prefix + "minus",
    data: Qpic_Make(minus),
  });
  const colon = new Image(24, 24, 255);
  shapeFill(
    colon,
    (x, y) => inCircle(x, y, 5.5, 8.5, 2.6) || inCircle(x, y, 5.5, 16.5, 2.6),
    ramp,
    5,
    19,
    outline,
  );
  out.push({
    name: prefix + "colon",
    data: Qpic_Make(colon),
  });
  const slash = new Image(24, 24, 255);
  shapeFill(
    slash,
    (x, y) =>
      inPolygon(x, y, [
        6.5,
        2,
        10.5,
        2,
        4.5,
        22,
        .5,
        22,
      ]),
    ramp,
    2,
    22,
    outline,
  );
  out.push({
    name: prefix + "slash",
    data: Qpic_Make(slash),
  });
  return out;
}
/** The bar's own background: a slate gradient lit from above */
function barBackground(image) {
  for (let y = 0; y < image.height; y++) {
    const v = Math.floor((image.height - 1 - y) * 48 / (image.height - 1));
    const base = 33 + (v >> 4);
    for (let x = 0; x < image.width; x++) {
      let c = Dither(x, y, base, base + 1, v & 15);
      if (Hash2(x, y, 7) % 11 === 0) c = base;
      image.set(x, y, c);
    }
  }
  image.fill(0, 0, image.width, 1, 45);
  image.fill(0, 1, image.width, 1, 41);
  image.fill(0, image.height - 1, image.width, 1, 32);
}
/** A sunk panel: dark inside, dark top and left edges, a lit bottom and right */
function sunk(image, x, y, w, h) {
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      image.set(x + i, y + j, Dither(i + x, j + y, 32, 33, 6));
    }
  }
  image.fill(x, y, w, 1, 32);
  image.fill(x, y, 1, h, 32);
  image.fill(x, y + h - 1, w, 1, 39);
  image.fill(x + w - 1, y, 1, h, 39);
}
/** A small gold diamond */
function diamond(image, cx, cy) {
  image.shape((x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy) <= 3;
  }, (x, y) => (x + y) % 2 === 0 ? 195 : 193);
}
/** sbar: armour, face, health and ammo, in sunk panels (320x24) */
function sbarLump() {
  const image = new Image(320, 24, 34);
  barBackground(image);
  sunk(image, 0, 1, 98, 23);
  sunk(image, 137, 1, 73, 23);
  sunk(image, 223, 1, 97, 23);
  image.fill(110, 2, 1, 22, 32);
  image.fill(111, 2, 1, 22, 39);
  image.fill(136, 2, 1, 22, 32);
  diamond(image, 104, 12);
  diamond(image, 216, 12);
  return Qpic_Make(image);
}
/** ammo cell i of the inventory bar: a small picture beside the count */
function miniAmmo(image, i, x) {
  switch (i) {
    case 0:
      image.fill(x, 2, 3, 4, 231);
      image.fill(x, 5, 3, 2, 109);
      image.fill(x + 4, 2, 3, 4, 231);
      image.fill(x + 4, 5, 3, 2, 109);
      break;
    case 1:
      for (let k = 0; k < 3; k++) {
        image.fill(x + k * 3, 2, 1, 5, 12);
        image.fill(x + k * 3 - 1, 2, 3, 1, 15);
      }
      break;
    case 2:
      image.fill(x + 2, 3, 3, 4, 9);
      image.fill(x + 3, 1, 1, 2, 233);
      image.fill(x + 1, 6, 5, 1, 233);
      break;
    default:
      image.fill(x + 1, 2, 5, 5, 211);
      image.fill(x + 2, 1, 3, 1, 193);
      image.fill(x + 3, 3, 1, 3, 111);
  }
}
/**
 * ibar: the inventory bar (320x24). The top eight rows hold the four ammo
 * counts (cell i is 48 wide, its digits at 48i+6), the lower sixteen the seven
 * weapon slots (24 wide, the lightning gun's two slots one 48-wide slot), the
 * six items (16 wide from 192) and the four sigil pieces (8 wide from 288).
 */
function ibarLump() {
  const image = new Image(320, 24, 34);
  barBackground(image);
  for (let i = 0; i < 4; i++) {
    sunk(image, i * 48 + 2, 1, 44, 8);
    miniAmmo(image, i, i * 48 + 33);
  }
  sunk(image, 194, 1, 124, 8);
  for (let i = 0; i < 6; i++) sunk(image, i * 24 + 1, 8, 22, 15);
  sunk(image, 145, 8, 46, 15);
  for (let i = 0; i < 6; i++) sunk(image, 192 + i * 16, 8, 16, 15);
  sunk(image, 288, 8, 32, 15);
  return Qpic_Make(image);
}
/** scorebar: the deathmatch and co-op scores bar (320x24), text goes on it */
function scorebarLump() {
  const image = new Image(320, 24, 34);
  barBackground(image);
  sunk(image, 3, 3, 314, 19);
  diamond(image, 8, 12);
  diamond(image, 311, 12);
  return Qpic_Make(image);
}
/** Brightness 0-15 of every palette entry */
function brightness(palette) {
  const out = /* @__PURE__ */ new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const lum =
      (palette[i * 3] * 3 + palette[i * 3 + 1] * 6 + palette[i * 3 + 2]) / 10;
    out[i] = Math.floor(lum / 16);
  }
  return out;
}
const SKIN = [
  [
    126,
    125,
    124,
    123,
    122,
    121,
    120,
  ],
  [
    160,
    161,
    162,
    163,
    164,
    165,
    166,
  ],
  [
    176,
    177,
    178,
    179,
    180,
    181,
    182,
  ],
];
/**
 * Draws one face into a 24x24 image. level 0-4 (0 healthy, 4 nearly dead),
 * pain turns the head and flashes the lenses.
 */
function faceImage(level, pain) {
  const image = new Image(24, 24, 34);
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      image.set(x, y, Dither(x, y, 33, 34, 5 + (y >> 2)));
    }
  }
  const dx = pain ? -2 : 0;
  const skin = SKIN[level < 2 ? 0 : level < 4 ? 1 : 2];
  const cx = 12 + dx;
  const inHead = (px, py) => {
    const ex = (px - cx) / 7.6;
    const ey = (py - 13) / 8.6;
    return ex * ex + ey * ey <= 1;
  };
  const wing = (mirror) => {
    const mx = (v) => mirror ? 24 - v + dx : v + dx;
    const pts = [
      4.6,
      8.5,
      .3,
      4.2,
      1.2,
      8,
      0,
      10.2,
      1.6,
      12,
      4.6,
      12.6,
    ];
    const out = [];
    for (let i = 0; i < pts.length; i += 2) out.push(mx(pts[i]), pts[i + 1]);
    image.shape(
      (x, y) => inPolygon(x, y, out),
      (_x, y) => y < 8 ? 15 : y < 10 ? 13 : y < 12 ? 11 : 8,
    );
    image.shape((x, y) => inPolygon(x, y, out) && (x + y & 3) === 0, () => 6);
  };
  wing(false);
  wing(true);
  image.shape((x, y) => inHead(x, y), (x, y) => {
    let s = Math.floor((x - (cx - 7)) * skin.length / 14);
    if (s < 0) s = 0;
    if (s >= skin.length) s = skin.length - 1;
    if (y >= 9) return skin[s];
    return 29 - s * 2 > 17 ? 29 - s * 2 : 18;
  });
  image.shape(
    (x, y) =>
      !inHead(x, y) &&
      (inHead(x - 1, y) || inHead(x + 1, y) || inHead(x, y - 1) ||
        inHead(x, y + 1)) &&
      y > 4,
    () => 17,
  );
  image.fill(cx - 7, 9, 15, 1, 19);
  image.fill(cx - 7, 10, 15, 1, 20);
  image.set(cx - 1, 6, 111);
  image.set(cx, 6, 111);
  image.set(cx - 1, 7, 109);
  image.set(cx, 7, 109);
  const lens = (lx) => {
    image.shape((x, y) => inCircle(x, y, lx + dx, 12.6, 3.3), () => 4);
    image.shape(
      (x, y) => inCircle(x, y, lx + dx, 12.6, 2.5),
      (_x, y) => pain ? 254 : y < 12 ? 211 : 214,
    );
    if (pain === false) image.set(Math.floor(lx - 1.5) + dx, 11, 245);
  };
  lens(8.6);
  lens(15.4);
  image.set(cx, 13, 4);
  image.set(cx - 1, 13, 4);
  image.set(cx, 16, skin[5]);
  image.set(cx, 17, skin[6]);
  const mouth = 66;
  if (pain) {
    const m = level === 0 ? 2 : 1;
    image.fill(cx - m, 18, 2 * m + 1, 3, 1);
    image.fill(cx - m + 1, 20, 2 * m - 1, 1, 249);
  } else if (level === 0) {
    image.set(cx - 3, 18, mouth);
    image.fill(cx - 2, 19, 5, 1, mouth);
    image.set(cx + 3, 18, mouth);
  } else if (level === 1) image.fill(cx - 3, 19, 7, 1, mouth);
  else if (level === 2) {
    image.fill(cx - 2, 19, 5, 1, mouth);
    image.set(cx - 3, 20, mouth);
    image.set(cx + 3, 20, mouth);
  } else if (level === 3) {
    image.fill(cx - 3, 19, 7, 2, 1);
    image.fill(cx - 2, 19, 5, 1, 12);
  } else {
    image.fill(cx - 3, 18, 7, 3, 1);
    image.fill(cx - 2, 18, 1, 1, 12);
    image.fill(cx, 18, 1, 1, 12);
    image.fill(cx + 2, 18, 1, 1, 12);
  }
  if (level >= 2) {
    for (let k = 0; k < 4; k++) image.set(cx + 4 + k, 15 + k, 250);
  }
  if (level >= 3) {
    image.shape((x, y) => inCircle(x, y, cx - 4.5, 17, 2.2), () => 137);
    for (let k = 0; k < 4; k++) image.set(cx + 1, 8 + k, 249);
  }
  if (level >= 4) {
    for (let k = 0; k < 5; k++) {
      image.set(cx + 5 - k, 10 + k, 254);
      image.set(cx - 7 + k, 14 - k, 254);
    }
    image.fill(cx + 2, 19, 1, 3, 249);
    image.fill(cx + 5, 17, 2, 2, 248);
  }
  return image;
}
/** The face, as a hologram: scanlines of the figure with bright edges */
function ghost(image) {
  const out = new Image(24, 24, 0);
  const inFace = (x, y) => {
    if (x < 0 || y < 0 || x >= 24 || y >= 24) return false;
    return image.get(x, y) !== Dither(x, y, 33, 34, 5 + (y >> 2));
  };
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      let c = Dither(x, y, 33, 34, 5 + (y >> 2));
      if (inFace(x, y)) {
        c = !inFace(x - 1, y) || !inFace(x + 1, y) || !inFace(x, y - 1) ||
            !inFace(x, y + 1) ?
          15 :
          (y & 1) === 0 ?
          11 :
          5;
      }
      out.set(x, y, c);
    }
  }
  return out;
}
/** Recolours an image by brightness through a 16-entry ramp (dark first) */
function tint(image, bright, ramp) {
  for (let i = 0; i < image.data.length; i++) {
    image.data[i] = ramp[bright[image.data[i]]];
  }
  return image;
}
function faceLumps(palette) {
  const bright = brightness(palette);
  const gold = [];
  const violet = [];
  for (let l = 0; l < 16; l++) {
    gold.push(207 - l);
    violet.push(223 - l);
  }
  const out = [];
  for (let n = 1; n <= 5; n++) {
    out.push({
      name: "face" + n,
      data: Qpic_Make(faceImage(n - 1, false)),
    });
    out.push({
      name: "face_p" + n,
      data: Qpic_Make(faceImage(n - 1, true)),
    });
  }
  const healthy = faceImage(0, false);
  out.push({
    name: "face_invis",
    data: Qpic_Make(ghost(healthy)),
  });
  out.push({
    name: "face_invul2",
    data: Qpic_Make(tint(faceImage(0, false), bright, gold)),
  });
  out.push({
    name: "face_inv2",
    data: Qpic_Make(tint(ghost(healthy), bright, gold)),
  });
  out.push({
    name: "face_quad",
    data: Qpic_Make(tint(faceImage(0, true), bright, violet)),
  });
  return out;
}
/**
 * Tone-to-index keys of the weapon sets: inv (plain), inv2 (selected, gold)
 * and inva1-5 (the pick-up flash: bright, then back to plain).
 */
const WEAPON_KEYS = {
  inv: [
    3,
    5,
    8,
    11,
    13,
    94,
  ],
  inv2: KEYS.gold,
  inva1: [
    8,
    12,
    14,
    254,
    254,
    254,
  ],
  inva2: [
    112,
    237,
    238,
    252,
    254,
    253,
  ],
  inva3: [
    205,
    196,
    193,
    252,
    253,
    111,
  ],
  inva4: [
    225,
    232,
    235,
    239,
    252,
    237,
  ],
  inva5: [
    4,
    9,
    12,
    14,
    15,
    109,
  ],
};
function weaponLumps() {
  const out = [];
  for (const weapon of WEAPON_NAMES) {
    const tones = Weapon_Draw(weapon);
    for (const [prefix, key] of Object.entries(WEAPON_KEYS)) {
      out.push({
        name: prefix + "_" + weapon,
        data: Icon_Pic(tones, key),
      });
    }
  }
  return out;
}
function itemLumps() {
  const out = [];
  const add = (name, tones, key) =>
    out.push({
      name,
      data: Icon_Pic(tones, key),
    });
  add("sb_key1", Key_Draw(), KEYS.silver);
  add("sb_key2", Key_Draw(), KEYS.gold);
  add("sb_invis", Invis_Draw(), KEYS.grey);
  add("sb_invuln", Invuln_Draw(), KEYS.gold);
  add("sb_suit", Suit_Draw(), KEYS.green);
  add("sb_quad", Quad_Draw(), KEYS.blue);
  add("sb_shells", Shells_Draw(), KEYS.red);
  add("sb_nails", Nails_Draw(), KEYS.steel);
  add("sb_rocket", Rocket_Draw(), KEYS.grey);
  add("sb_cells", Cells_Draw(), KEYS.blue);
  const armor = Armor_Draw();
  add("sb_armor1", armor, KEYS.green);
  add("sb_armor2", armor, KEYS.gold);
  add("sb_armor3", armor, KEYS.red);
  return out;
}
/**
 * The four sigil pieces, 8x16: slices of one 32x16 emblem, the Icaro mark
 * (a sun above two raised wings), so the four collected runes make the picture.
 */
function sigilLumps() {
  const emblem = new Image(32, 16, 255);
  shapeFill(
    emblem,
    inSigilSun,
    [
      193,
      195,
      197,
      199,
    ],
    1,
    11,
    206,
  );
  const wings = new Image(32, 16, 255);
  shapeFill(
    wings,
    inSigilWings,
    [
      15,
      13,
      11,
      9,
      7,
    ],
    5,
    15,
    4,
  );
  for (let i = 0; i < emblem.data.length; i++) {
    if (wings.data[i] !== 255) emblem.data[i] = wings.data[i];
  }
  const out = [];
  for (let n = 0; n < 4; n++) {
    const slice = new Image(8, 16, 255);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 8; x++) slice.set(x, y, emblem.get(n * 8 + x, y));
    }
    out.push({
      name: "sb_sigil" + (n + 1),
      data: Qpic_Make(slice),
    });
  }
  return out;
}
/**
 * Every HUD lump, as { name, type, data } for the WAD writer. glyphs: the
 * parsed console font; palette: the 768-byte palette (for the powerup faces'
 * tints).
 */
function Hud_Build(glyphs, palette) {
  const lumps = [
    ...numberLumps(glyphs, "num_", DIGIT_RAMP, DIGIT_OUTLINE),
    ...numberLumps(glyphs, "anum_", ALERT_RAMP, ALERT_OUTLINE),
    {
      name: "sbar",
      data: sbarLump(),
    },
    {
      name: "ibar",
      data: ibarLump(),
    },
    {
      name: "scorebar",
      data: scorebarLump(),
    },
    ...faceLumps(palette),
    ...weaponLumps(),
    ...itemLumps(),
    ...sigilLumps(),
  ];
  for (const lump of lumps) lump.type = 66;
  return lumps;
}
const TITLE_RAMP = [
  192,
  193,
  194,
  195,
  196,
  197,
  198,
  199,
];
const ROW_RAMP = [
  253,
  252,
  239,
  238,
  237,
  236,
  235,
  234,
];
const OUTLINE$1 = 206;
/** A title: 28 high, scale 3 text centred, in a picture as wide as it needs */
function title(glyphs, text, width) {
  const w = width === void 0 ? Text_Width(glyphs, text, 3) + 4 : width;
  return Qpic_Make(Text_Pic(glyphs, [text], w, 28, 28, {
    scale: 3,
    ramp: TITLE_RAMP,
    outline: OUTLINE$1,
    center: true,
    y0: 2,
  }));
}
/** Menu rows: scale 2 text, 20 pixels apart, in one picture */
function rows(glyphs, lines) {
  let widest = 0;
  for (const line of lines) {
    const w = Text_Width(glyphs, line, 2);
    if (w > widest) widest = w;
  }
  return Qpic_Make(Text_Pic(glyphs, lines, widest + 4, lines.length * 20, 20, {
    scale: 2,
    ramp: ROW_RAMP,
    outline: OUTLINE$1,
    center: false,
    x0: 2,
    y0: 2,
  }));
}
/** The menu cursor: a gold coin turning, six frames, 16x20 */
function menudot(frame) {
  const image = new Image(16, 20, 255);
  const half = [
    6.5,
    5.5,
    3.5,
    1.5,
    3.5,
    5.5,
  ][frame];
  const inside = (x, y) => {
    const ex = (x - 8) / half;
    const ey = (y - 10) / 6.6;
    return ex * ex + ey * ey <= 1;
  };
  image.shape(inside, (x, y) => {
    if (
      !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) ||
      !inside(x, y + 1)
    ) return OUTLINE$1;
    const t = Math.floor((y - 4) * 8 / 13);
    return 192 + (t < 0 ? 0 : t > 7 ? 7 : t) + (x < 8 ? 0 : 1);
  });
  if (frame === 3) image.fill(7, 5, 2, 10, 197);
  return Qpic_Make(image);
}
/** Outlines everything drawn, in one colour, around it */
function outlined(image, colour) {
  const marks = [];
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.get(x, y) !== 255) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (
            nx < 0 || ny < 0 || nx >= image.width || ny >= image.height
          ) continue;
          if (image.get(nx, ny) !== 255) {
            marks.push(x, y);
            dx = 2;
            dy = 2;
          }
        }
      }
    }
  }
  for (let i = 0; i < marks.length; i += 2) {
    image.set(marks[i], marks[i + 1], colour);
  }
}
/** The Icaro mark (a sun above two raised wings) into an image, at x, y */
function mark(image, x, y, s) {
  image.shape((px, py) => {
    const sx = (px - x) / s;
    const sy = (py - y) / s;
    return inSigilSun(sx, sy);
  }, (_px, py) => {
    const t = Math.floor((py - y) / s - 1);
    return 193 + (t < 0 ? 0 : t > 9 ? 3 : t >> 2) * 2;
  });
  image.shape((px, py) => {
    const sx = (px - x) / s;
    const sy = (py - y) / s;
    return inSigilWings(sx, sy);
  }, (_px, py) => {
    const t = Math.floor((py - y) / s - 5);
    return 15 - Math.floor((t < 0 ? 0 : t > 9 ? 9 : t) * 7 / 9);
  });
}
/** qplaque: the banner at the menus' left, 32x144 */
function qplaque(glyphs) {
  const image = new Image(32, 144, 255);
  const inside = (x, y) => {
    const cx = x < 3 ? 3 : x > 29 ? 29 : x;
    const cy = y < 3 ? 3 : y > 141 ? 141 : y;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= 9;
  };
  image.shape(inside, (x, y) => {
    if (
      !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) ||
      !inside(x, y + 1)
    ) return 195;
    if (
      !inside(x - 2, y) || !inside(x + 2, y) || !inside(x, y - 2) ||
      !inside(x, y + 2)
    ) return 33;
    return Dither(x, y, 34, 35, 3 + (y >> 4));
  });
  mark(image, 0, 8, 1);
  image.fill(5, 28, 22, 1, 195);
  image.fill(5, 30, 22, 1, 38);
  image.fill(5, 124, 22, 1, 38);
  image.fill(5, 126, 22, 1, 195);
  const text = Text_Pic(glyphs, "ICARO".split(""), 32, 80, 16, {
    scale: 2,
    ramp: TITLE_RAMP,
    outline: OUTLINE$1,
    center: true,
    y0: 1,
  });
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 32; x++) {
      const c = text.get(x, y);
      if (c !== 255) image.set(x, 38 + y, c);
    }
  }
  return Qpic_Make(image);
}
/** A framed dark box as one picture (the text box and bigbox are tiles of it) */
function boxCanvas(w, h, variant) {
  const image = new Image(w, h, 255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.min(x, w - 1 - x, y, h - 1 - y);
      let c;
      if (d === 0) c = 195;
      else if (d === 1) c = 38;
      else if (d === 2) c = 34;
      else c = Dither(x, y, 33, 34, variant === 0 ? 6 : 8);
      if ((x === 0 || x === w - 1) && (y === 0 || y === h - 1)) c = 255;
      else if (
        d === 1 && (x === 1 || x === w - 2) && (y === 1 || y === h - 2)
      ) c = 42;
      if (variant === 1 && d > 2 && Hash2(x, y, 3) % 9 === 0) c = 35;
      image.set(x, y, c);
    }
  }
  return image;
}
function slice(image, x, y, w, h) {
  const out = new Image(w, h, 255);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) out.set(i, j, image.get(x + i, y + j));
  }
  return Qpic_Make(out);
}
/** The ten tiles of M_DrawTextBox, from a 32x24 box */
function boxTiles() {
  const a = boxCanvas(32, 24, 0);
  const b = boxCanvas(32, 24, 1);
  return [
    {
      name: "gfx/box_tl.lmp",
      data: slice(a, 0, 0, 8, 8),
    },
    {
      name: "gfx/box_tm.lmp",
      data: slice(a, 8, 0, 16, 8),
    },
    {
      name: "gfx/box_tr.lmp",
      data: slice(a, 24, 0, 8, 8),
    },
    {
      name: "gfx/box_ml.lmp",
      data: slice(a, 0, 8, 8, 8),
    },
    {
      name: "gfx/box_mm.lmp",
      data: slice(a, 8, 8, 16, 8),
    },
    {
      name: "gfx/box_mm2.lmp",
      data: slice(b, 8, 8, 16, 8),
    },
    {
      name: "gfx/box_mr.lmp",
      data: slice(a, 24, 8, 8, 8),
    },
    {
      name: "gfx/box_bl.lmp",
      data: slice(a, 0, 16, 8, 8),
    },
    {
      name: "gfx/box_bm.lmp",
      data: slice(a, 8, 16, 16, 8),
    },
    {
      name: "gfx/box_br.lmp",
      data: slice(a, 24, 16, 8, 8),
    },
  ];
}
/**
 * menuplyr, 48x56: the pilot from the front, to be recoloured by the player's
 * shirt and pants colours. M_DrawTransPicTranslate (menu.ts) maps index range
 * 16-31 to the shirt colour and 96-111 to the pants colour, so those two ramps
 * are used for the shirt and the pants and nowhere else in this picture.
 */
function menuplyr() {
  const image = new Image(48, 56, 255);
  const wingL = [
    14,
    17,
    2,
    7,
    3.5,
    13,
    1,
    17,
    4,
    21,
    14,
    24,
  ];
  const wingR = [];
  for (let i = 0; i < wingL.length; i += 2) {
    wingR.push(48 - wingL[i], wingL[i + 1]);
  }
  image.shape(
    (x, y) => inPolygon(x, y, wingL) || inPolygon(x, y, wingR),
    (_x, y) => 14 - Math.floor((y - 7) * 7 / 17),
  );
  const pants = (x, y) => {
    const s = Math.floor((x < 24 ? 24 - x : x - 24) * 6 / 10);
    return 111 - (s > 9 ? 9 : s) - (y > 46 ? 2 : 0);
  };
  image.shape((x, y) => y >= 38 && y < 52 && x >= 14 && x < 23, pants);
  image.shape((x, y) => y >= 38 && y < 52 && x >= 25 && x < 34, pants);
  image.fill(12, 51, 11, 4, 4);
  image.fill(25, 51, 11, 4, 4);
  image.fill(12, 51, 11, 1, 9);
  image.fill(25, 51, 11, 1, 9);
  const shirt = (x, y) => {
    const s = Math.floor((x - 9) * 11 / 30);
    return 30 - (s < 0 ? 0 : s > 11 ? 11 : s) - (y > 30 ? 1 : 0);
  };
  image.shape((x, y) =>
    inPolygon(x, y, [
      15,
      17,
      33,
      17,
      35,
      37,
      13,
      37,
    ]), shirt);
  image.shape((x, y) =>
    inPolygon(x, y, [
      8,
      19,
      15,
      17,
      14,
      33,
      9,
      34,
    ]), shirt);
  image.shape((x, y) =>
    inPolygon(x, y, [
      33,
      17,
      40,
      19,
      39,
      34,
      34,
      33,
    ]), shirt);
  image.fill(13, 36, 22, 3, 3);
  image.fill(22, 36, 4, 3, 111);
  image.shape((x, y) => inCircle(x, y, 9.5, 36, 2.6), () => 121);
  image.shape((x, y) => inCircle(x, y, 38.5, 36, 2.6), () => 121);
  image.shape((x, y) => inCircle(x, y, 24, 10, 7.4), (x, y) => {
    if (y < 8) return 88 - (x < 24 ? 0 : 1) - (y < 5 ? 0 : 1);
    return 125 - Math.floor((x - 17) * 5 / 14);
  });
  image.fill(17, 8, 15, 1, 84);
  for (const lx of [20.6, 27.4]) {
    image.shape((x, y) => inCircle(x, y, lx, 11, 3), () => 4);
    image.shape(
      (x, y) => inCircle(x, y, lx, 11, 2.2),
      (_x, y) => y < 11 ? 211 : 214,
    );
  }
  image.set(19, 10, 245);
  image.set(26, 10, 245);
  image.fill(21, 15, 6, 1, 66);
  image.set(20, 14, 66);
  image.set(27, 14, 66);
  outlined(image, 1);
  return Qpic_Make(image);
}
/** The Time, Secrets and Monsters labels of the intermission, 160x144 */
function inter(glyphs) {
  const image = new Image(160, 144, 255);
  const labels = [
    "Time",
    "Secrets",
    "Monsters",
  ];
  for (let i = 0; i < 3; i++) {
    const text = Text_Pic(glyphs, [labels[i]], 160, 28, 28, {
      scale: 3,
      ramp: TITLE_RAMP,
      outline: OUTLINE$1,
      center: false,
      x0: 4,
      y0: 1,
    });
    for (let y = 0; y < 28; y++) {
      for (let x = 0; x < 160; x++) {
        const c = text.get(x, y);
        if (c !== 255) image.set(x, 8 + i * 40 + y - 2, c);
      }
    }
  }
  return Qpic_Make(image);
}
/**
 * Every loose menu, screen and intermission lump: an array of
 * { name, data } named by path in the pak ("gfx/ttl_main.lmp").
 */
function Menus_Build(glyphs) {
  const out = [];
  const add = (name, data) =>
    out.push({
      name: "gfx/" + name + ".lmp",
      data,
    });
  add("qplaque", qplaque(glyphs));
  add("ttl_main", title(glyphs, "Main Menu"));
  add("ttl_sgl", title(glyphs, "Single Player"));
  add("p_load", title(glyphs, "Load Game"));
  add("p_save", title(glyphs, "Save Game"));
  add("p_multi", title(glyphs, "Multiplayer"));
  add("ttl_rooms", title(glyphs, "Rooms"));
  add("p_option", title(glyphs, "Options"));
  add("ttl_cstm", title(glyphs, "Customize"));
  add(
    "mainmenu",
    rows(glyphs, [
      "Single Player",
      "Multiplayer",
      "Options",
      "Help",
      "Quit",
    ]),
  );
  add(
    "sp_menu",
    rows(glyphs, [
      "New Game",
      "Load",
      "Save",
    ]),
  );
  add(
    "mp_menu",
    rows(glyphs, [
      "Join Game",
      "New Game",
      "Setup",
    ]),
  );
  add(
    "icaro_main",
    rows(glyphs, [
      "Continue",
      "New Game",
      "Load",
      "Save",
      "Rooms",
      "Options",
      "Quit",
      "Launcher",
    ]),
  );
  for (let f = 0; f < 6; f++) add("menudot" + (f + 1), menudot(f));
  add("bigbox", Qpic_Make(boxCanvas(72, 72, 0)));
  add("menuplyr", menuplyr());
  for (const tile of boxTiles()) out.push(tile);
  add("pause", title(glyphs, "Paused"));
  add("loading", title(glyphs, "Loading"));
  add("complete", title(glyphs, "Complete", 192));
  add("inter", inter(glyphs));
  add("ranking", title(glyphs, "Ranking"));
  add("finale", title(glyphs, "Congratulations!"));
  return out;
}
/**
 * glyphText: the contents of content/base/fonts/small.glyphs; palette: the 768-byte
 * palette. Returns { conchars, wad, lmps }: the conchars lump (128x128
 * indices), gfx.wad's bytes, and an array of { name, data } for the loose
 * files, each named by its path in the pak ("gfx/conback.lmp").
 */
function Gfx_Build(glyphText, palette) {
  const glyphs = Glyphs_Parse(glyphText);
  const conchars = Conchars_Build(glyphs);
  const wadLumps = [
    {
      name: "conchars",
      type: 68,
      data: conchars,
    },
    {
      name: "backtile",
      type: 66,
      data: Backtile_Build(),
    },
    {
      name: "disc",
      type: 66,
      data: Disc_Build(),
    },
    {
      name: "net",
      type: 66,
      data: Net_Build(),
    },
    {
      name: "turtle",
      type: 66,
      data: Turtle_Build(),
    },
    ...Hud_Build(glyphs, palette),
  ];
  return {
    conchars,
    wad: Wad_Write(wadLumps),
    wadLumps,
    lmps: [
      {
        name: "gfx/conback.lmp",
        data: Conback_Build(conchars),
      },
      ...Menus_Build(glyphs),
      ...Help_Build(glyphs, conchars),
    ],
  };
}
/** BSP2 magic version (`('B' << 0) | ('S' << 8) | ('P' << 16) | ('2' << 24)`). */
const BSP2VERSION_BSP2 = 844124994;
/** RMQ `2PSB` magic version (`('B' << 24) | ('S' << 16) | ('P' << 8) | '2'`). */
const BSP2VERSION_2PSB = 0x42535032;
/** The floor's name in the maps; the ceiling uses it too */
const MAPTEX_FLOOR = "icaro_floor";
/** The wall grid's name in the maps */
const MAPTEX_WALL = "icaro_wall";
/** A light speckle: 1 for one pixel in six, else 0, from a hash of (x, y) */
function speckle(x, y, seed) {
  return Hash2(x, y, seed) % 6 === 0 ? 1 : 0;
}
/** The floor at one size: 2x2 slabs in two shades, dark seams, a lit top edge */
function floorImage(size) {
  const image = new Image(size, size, 36);
  const half = size / 2;
  const seam = size >= 32 ? 2 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let c = (x >= half ? 1 : 0) + (y >= half ? 1 : 0) === 1 ? 37 : 35;
      c += speckle(x, y, 11);
      const lx = x % half;
      const ly = y % half;
      if (lx < seam || ly < seam) c = 33;
      else if (lx < seam * 2 || ly < seam * 2) c = 40;
      image.set(x, y, c);
    }
  }
  return image;
}
/** The wall at one size: dark blue-grey panels, an orange-brown grid on them */
function wallImage(size) {
  const image = new Image(size, size, 34);
  const half = size / 2;
  const line = size >= 32 ? 2 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const lx = x % half;
      const ly = y % half;
      const onX = lx < line;
      const onY = ly < line;
      let c;
      if (onX && onY) c = 95;
      else if (onX || onY) c = 87;
      else {
        c = 34 + speckle(x, y, 23);
        if (size >= 32 && (lx === line || ly === line)) c = 38;
      }
      image.set(x, y, c);
    }
  }
  return image;
}
/** The pixels of one texture: its four mip levels, one after the other */
function build(name, draw, height = 64) {
  const mips = [];
  for (let level = 0; level < 4; level++) mips.push(draw(height >> level));
  const pixels = new Uint8Array(
    mips.reduce((n, image) => n + image.data.length, 0),
  );
  let ofs = 0;
  for (const image of mips) {
    pixels.set(image.data, ofs);
    ofs += image.data.length;
  }
  return {
    name,
    width: mips[0].width,
    height: mips[0].height,
    flags: 0,
    pixels,
    mips,
  };
}
/** The floor texture: { name, width, height, flags, pixels, mips: [ Image ] } */
function Maptex_Floor() {
  return build(MAPTEX_FLOOR, floorImage);
}
/** The wall grid texture, in the same shape */
function Maptex_Wall() {
  return build(MAPTEX_WALL, wallImage);
}
function buildBsp(version, lumps, bspx = []) {
  const header = 124;
  let size = header;
  for (let i = 0; i < 15; i++) {
    size += lumps[i] !== void 0 ? lumps[i].length + 3 & -4 : 0;
  }
  const bspxofs = size;
  if (bspx.length > 0) {
    size += 8 + 32 * bspx.length;
    for (const [, data] of bspx) size += data.length + 3 & -4;
  }
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, version, true);
  let ofs = header;
  for (let i = 0; i < 15; i++) {
    const lump = lumps[i];
    const len = lump !== void 0 ? lump.length : 0;
    view.setInt32(4 + i * 8, len > 0 ? ofs : 0, true);
    view.setInt32(4 + i * 8 + 4, len, true);
    if (len > 0) {
      bytes.set(lump, ofs);
      ofs += len + 3 & -4;
    }
  }
  if (bspx.length > 0) {
    bytes.set(new TextEncoder().encode("BSPX"), bspxofs);
    view.setInt32(bspxofs + 4, bspx.length, true);
    ofs = bspxofs + 8 + 32 * bspx.length;
    bspx.forEach(([name, data], i) => {
      const e = bspxofs + 8 + i * 32;
      bytes.set(new TextEncoder().encode(name), e);
      view.setInt32(e + 24, ofs, true);
      view.setInt32(e + 28, data.length, true);
      bytes.set(data, ofs);
      ofs += data.length + 3 & -4;
    });
  }
  return bytes;
}
function lump(count, size, fill) {
  const out = new Uint8Array(count * size);
  const view = new DataView(out.buffer);
  for (let i = 0; i < count; i++) fill(view, i * size, i);
  return out;
}
function writeMap(bsp2, map) {
  const wide = bsp2 !== false;
  const shortBounds = bsp2 === "2psb";
  const L = [];
  const planeList = Array.isArray(map.planes) ? map.planes : null;
  L[1] = lump(
    planeList !== null ? planeList.length : map.planes,
    20,
    (v, o, i) => {
      if (planeList !== null) {
        const p = planeList[i];
        for (let j = 0; j < 3; j++) v.setFloat32(o + j * 4, p.normal[j], true);
        v.setFloat32(o + 12, p.dist, true);
        v.setInt32(o + 16, p.type, true);
        return;
      }
      v.setFloat32(o + i % 3 * 4, 1, true);
      v.setFloat32(o + 12, i * 8, true);
      v.setInt32(o + 16, i % 3, true);
    },
  );
  L[3] = lump(map.vertexes.length, 12, (v, o, i) => {
    for (let j = 0; j < 3; j++) {
      v.setFloat32(o + j * 4, map.vertexes[i][j], true);
    }
  });
  L[12] = lump(map.edges.length, wide ? 8 : 4, (v, o, i) => {
    if (wide) {
      v.setUint32(o, map.edges[i][0], true);
      v.setUint32(o + 4, map.edges[i][1], true);
    } else {
      v.setUint16(o, map.edges[i][0], true);
      v.setUint16(o + 2, map.edges[i][1], true);
    }
  });
  L[13] = lump(
    map.surfedges.length,
    4,
    (v, o, i) => v.setInt32(o, map.surfedges[i], true),
  );
  const texinfoList = map.texinfos !== void 0 ? map.texinfos : null;
  L[6] = lump(
    texinfoList !== null ? texinfoList.length : map.texinfo,
    40,
    (v, o, i) => {
      if (texinfoList !== null) {
        const t = texinfoList[i];
        for (let j = 0; j < 4; j++) {
          v.setFloat32(o + j * 4, t.vecs[0][j], true);
          v.setFloat32(o + 16 + j * 4, t.vecs[1][j], true);
        }
        v.setInt32(o + 32, t.miptex, true);
        v.setInt32(o + 36, t.flags, true);
        return;
      }
      v.setFloat32(o, 1, true);
      v.setFloat32(o + 16 + 4, 1, true);
      if (map.textures !== void 0) {
        const t = map.textures[i];
        if (t.offset !== void 0) {
          v.setFloat32(o + 12, t.offset[0], true);
          v.setFloat32(o + 28, t.offset[1], true);
        }
        v.setInt32(o + 32, i, true);
        v.setInt32(o + 36, t.flags, true);
      }
    },
  );
  if (map.textures !== void 0) {
    const n = map.textures.length;
    let size = 4 + n * 4;
    for (const t of map.textures) {
      size += 40 + (t.pixels !== void 0 ? t.pixels.length : 0);
    }
    const textures = new Uint8Array(size);
    const v = new DataView(textures.buffer);
    v.setInt32(0, n, true);
    let o = 4 + n * 4;
    map.textures.forEach((t, i) => {
      v.setInt32(4 + i * 4, o, true);
      if (t.pixels === void 0) {
        textures.set(new TextEncoder().encode(t.name), o);
        v.setUint32(o + 16, 16, true);
        v.setUint32(o + 20, 16, true);
        o += 40;
        return;
      }
      Miptex_Write(textures, o, t.name, t.width, t.height, t.pixels);
      o += 40 + t.pixels.length;
    });
    L[2] = textures;
  }
  L[7] = lump(map.faces.length, wide ? 28 : 20, (v, o, i) => {
    const f = map.faces[i];
    if (wide) {
      v.setInt32(o, f.planenum, true);
      v.setInt32(o + 4, f.side, true);
      v.setInt32(o + 8, f.firstedge, true);
      v.setInt32(o + 12, f.numedges, true);
      v.setInt32(o + 16, f.texinfo, true);
      for (let j = 0; j < 4; j++) v.setUint8(o + 20 + j, f.styles[j]);
      v.setInt32(o + 24, f.lightofs, true);
    } else {
      v.setInt16(o, f.planenum, true);
      v.setInt16(o + 2, f.side, true);
      v.setInt32(o + 4, f.firstedge, true);
      v.setInt16(o + 8, f.numedges, true);
      v.setInt16(o + 10, f.texinfo, true);
      for (let j = 0; j < 4; j++) v.setUint8(o + 12 + j, f.styles[j]);
      v.setInt32(o + 16, f.lightofs, true);
    }
  });
  L[11] = lump(map.marksurfaces.length, wide ? 4 : 2, (v, o, i) => {
    if (wide) v.setUint32(o, map.marksurfaces[i], true);
    else v.setUint16(o, map.marksurfaces[i], true);
  });
  const leafsize = shortBounds ? 32 : wide ? 44 : 28;
  L[10] = lump(map.leafs.length, leafsize, (v, o, i) => {
    const l = map.leafs[i];
    v.setInt32(o, l.contents, true);
    v.setInt32(o + 4, -1, true);
    if (shortBounds) {
      for (let j = 0; j < 3; j++) {
        v.setInt16(o + 8 + j * 2, l.mins[j], true);
        v.setInt16(o + 14 + j * 2, l.maxs[j], true);
      }
      v.setUint32(o + 20, l.firstmark, true);
      v.setUint32(o + 24, l.nummark, true);
      for (let j = 0; j < 4; j++) v.setUint8(o + 28 + j, l.ambient[j]);
      return;
    }
    for (let j = 0; j < 3; j++) {
      if (wide) {
        v.setFloat32(o + 8 + j * 4, l.mins[j], true);
        v.setFloat32(o + 20 + j * 4, l.maxs[j], true);
      } else {
        v.setInt16(o + 8 + j * 2, l.mins[j], true);
        v.setInt16(o + 14 + j * 2, l.maxs[j], true);
      }
    }
    if (wide) {
      v.setUint32(o + 32, l.firstmark, true);
      v.setUint32(o + 36, l.nummark, true);
    } else {
      v.setUint16(o + 20, l.firstmark, true);
      v.setUint16(o + 22, l.nummark, true);
    }
    for (let j = 0; j < 4; j++) {
      v.setUint8(o + (wide ? 40 : 24) + j, l.ambient[j]);
    }
  });
  const nodesize = shortBounds ? 32 : wide ? 44 : 24;
  L[5] = lump(map.nodes.length, nodesize, (v, o, i) => {
    const n = map.nodes[i];
    v.setInt32(o, n.planenum, true);
    if (shortBounds) {
      for (let j = 0; j < 2; j++) {
        v.setInt32(o + 4 + j * 4, n.children[j], true);
      }
      for (let j = 0; j < 3; j++) {
        v.setInt16(o + 12 + j * 2, n.mins[j], true);
        v.setInt16(o + 18 + j * 2, n.maxs[j], true);
      }
      v.setUint32(o + 24, n.firstface, true);
      v.setUint32(o + 28, n.numfaces, true);
      return;
    }
    for (let j = 0; j < 2; j++) {
      if (wide) v.setInt32(o + 4 + j * 4, n.children[j], true);
      else v.setInt16(o + 4 + j * 2, n.children[j], true);
    }
    for (let j = 0; j < 3; j++) {
      if (wide) {
        v.setFloat32(o + 12 + j * 4, n.mins[j], true);
        v.setFloat32(o + 24 + j * 4, n.maxs[j], true);
      } else {
        v.setInt16(o + 8 + j * 2, n.mins[j], true);
        v.setInt16(o + 14 + j * 2, n.maxs[j], true);
      }
    }
    if (wide) {
      v.setUint32(o + 36, n.firstface, true);
      v.setUint32(o + 40, n.numfaces, true);
    } else {
      v.setUint16(o + 20, n.firstface, true);
      v.setUint16(o + 22, n.numfaces, true);
    }
  });
  L[9] = lump(map.clipnodes.length, wide ? 12 : 8, (v, o, i) => {
    const c = map.clipnodes[i];
    v.setInt32(o, c[0], true);
    for (let j = 0; j < 2; j++) {
      if (wide) v.setInt32(o + 4 + j * 4, c[1 + j], true);
      else v.setInt16(o + 4 + j * 2, c[1 + j], true);
    }
  });
  if (map.lighting !== void 0) L[8] = map.lighting;
  if (map.entities !== void 0) {
    const text = new TextEncoder().encode(map.entities);
    L[0] = new Uint8Array(text.length + 1);
    L[0].set(text);
  }
  const modelList = map.models !== void 0 ? map.models : null;
  L[14] = lump(modelList !== null ? modelList.length : 1, 64, (v, o, i) => {
    if (modelList !== null) {
      const m = modelList[i];
      for (let j = 0; j < 3; j++) {
        v.setFloat32(o + j * 4, m.mins[j], true);
        v.setFloat32(o + 12 + j * 4, m.maxs[j], true);
        v.setFloat32(o + 24 + j * 4, m.origin[j], true);
      }
      for (let j = 0; j < 4; j++) {
        v.setInt32(o + 36 + j * 4, m.headnode[j], true);
      }
      v.setInt32(o + 52, m.visleafs, true);
      v.setInt32(o + 56, m.firstface, true);
      v.setInt32(o + 60, m.numfaces, true);
      return;
    }
    for (let j = 0; j < 3; j++) {
      v.setFloat32(o + j * 4, -64, true);
      v.setFloat32(o + 12 + j * 4, 64, true);
    }
    v.setInt32(o + 52, map.visleafs, true);
    v.setInt32(o + 60, map.faces.length, true);
  });
  return buildBsp(
    shortBounds ? BSP2VERSION_2PSB : wide ? BSP2VERSION_BSP2 : 29,
    L,
    map.bspx !== void 0 ? map.bspx : [],
  );
}
/** Bounds of the player (hull 1) and the shambler (hull 2), from Mod_LoadClipnodes */
const ROOM_HULLS = [
  null,
  {
    mins: [
      -16,
      -16,
      -24,
    ],
    maxs: [
      16,
      16,
      32,
    ],
  },
  {
    mins: [
      -32,
      -32,
      -24,
    ],
    maxs: [
      32,
      32,
      64,
    ],
  },
];
/** A texinfo per wall plane's axis: the texture, then s and t as unit vectors */
const TEXINFOS = [
  {
    miptex: 1,
    s: [1, 1],
    t: [2, -1],
  },
  {
    miptex: 1,
    s: [0, 1],
    t: [2, -1],
  },
  {
    miptex: 0,
    s: [0, 1],
    t: [1, 1],
  },
];
function fail$1(name, message) {
  throw new Error("Room_Parse: " + name + ": " + message);
}
function isInt(n) {
  return typeof n === "number" && Number.isInteger(n);
}
function checkVec(name, what, v, multiple) {
  if (
    Array.isArray(v) === false || v.length !== 3 ||
    v.every((n) => isInt(n) && n % multiple === 0) === false
  ) fail$1(name, what + " must be three integers, multiples of " + multiple);
}
/**
 * Checks a room description (the parsed contents of content/base/maps/<name>.json) and
 * returns it. Throws a message that names the map and the field.
 *
 *   title:  text for worldspawn's message (no quotes)
 *   size:   [ x, y, z ] in units, multiples of 16, each 128 to 2048
 *   light:  [ lowest, highest ] lightmap value, 0 to 255 (128 is the
 *           texture's own brightness)
 *   start:  { origin: [ x, y, z ], angle } for info_player_start, where the
 *           player's hull fits and its feet are on or above the floor
 *   spawns: optional list of further places for players, as start.origin and
 *           facing start.angle, each ROOM_SPAWN_GAP or more along x or y from
 *           the start and from each other, none touching the exit box. Each
 *           gets an info_player_coop; each, and the start, an
 *           info_player_deathmatch
 *   exit:   optional { map, mins, maxs }: a trigger_changelevel to <map>, a
 *           box inside the room
 */
function Room_Parse(name, desc) {
  if (typeof desc !== "object" || desc === null) fail$1(name, "not an object");
  if (
    typeof desc.title !== "string" ||
    /^[\x20-\x7e]*$/.test(desc.title) === false || desc.title.includes('"')
  ) fail$1(name, "title must be printable ASCII without a quote");
  checkVec(name, "size", desc.size, 16);
  for (const n of desc.size) {
    if (n < 128 || n > 2048) fail$1(name, "size must be 128 to 2048 each");
  }
  if (
    Array.isArray(desc.light) === false || desc.light.length !== 2 ||
    desc.light.every((n) => isInt(n) && n >= 0 && n <= 255) === false ||
    desc.light[0] > desc.light[1]
  ) fail$1(name, "light must be [ lowest, highest ], integers 0 to 255");
  const start = desc.start;
  if (typeof start !== "object" || start === null) fail$1(name, "no start");
  checkVec(name, "start.origin", start.origin, 1);
  if (isInt(start.angle) === false) {
    fail$1(name, "start.angle must be an integer");
  }
  const hull = ROOM_HULLS[1];
  const checkFits = (what, origin) => {
    for (let a = 0; a < 3; a++) {
      const lo = -hull.mins[a];
      const hi = desc.size[a] - hull.maxs[a];
      if (origin[a] < lo || origin[a] > hi) {
        fail$1(name, what + "[" + a + "] must be " + lo + " to " + hi);
      }
    }
  };
  checkFits("start.origin", start.origin);
  if (desc.exit !== void 0) {
    const exit = desc.exit;
    if (
      typeof exit.map !== "string" || /^[a-z0-9_]+$/.test(exit.map) === false
    ) fail$1(name, "exit.map must be a map name");
    checkVec(name, "exit.mins", exit.mins, 16);
    checkVec(name, "exit.maxs", exit.maxs, 16);
    for (let a = 0; a < 3; a++) {
      if (
        exit.mins[a] < 0 || exit.maxs[a] > desc.size[a] ||
        exit.mins[a] >= exit.maxs[a]
      ) fail$1(name, "exit must be a box inside the room");
    }
  }
  if (desc.spawns !== void 0) {
    if (Array.isArray(desc.spawns) === false) {
      fail$1(name, "spawns must be a list");
    }
    const taken = [start.origin];
    for (let i = 0; i < desc.spawns.length; i++) {
      const what = "spawns[" + i + "]";
      const origin = desc.spawns[i];
      checkVec(name, what, origin, 1);
      checkFits(what, origin);
      for (const other of taken) {
        if (
          Math.abs(origin[0] - other[0]) < 96 &&
          Math.abs(origin[1] - other[1]) < 96
        ) fail$1(name, what + " is too near another spawn point");
      }
      taken.push(origin);
      const exit = desc.exit;
      if (
        exit !== void 0 && [
          0,
          1,
          2,
        ].every((a) =>
          origin[a] + hull.maxs[a] + 2 > exit.mins[a] &&
          origin[a] + hull.mins[a] - 2 < exit.maxs[a]
        )
      ) fail$1(name, what + " touches the exit");
    }
  }
  return desc;
}
/** Collects unique planes (axial, normal +axis); returns their index */
var Planes = class {
  constructor() {
    this.list = [];
    this.index = /* @__PURE__ */ new Map();
  }
  get(axis, dist) {
    const key = axis + ":" + dist;
    let i = this.index.get(key);
    if (i === void 0) {
      i = this.list.length;
      this.index.set(key, i);
      const normal = [
        0,
        0,
        0,
      ];
      normal[axis] = 1;
      this.list.push({
        normal,
        dist,
        type: axis,
      });
    }
    return i;
  }
};
/**
 * The six planes of a box, in tree order (x low, x high, y low, ...) as
 * [ axis, dist ], for hull (null for hull 0, exact). The box is a room (the
 * region is empty, the outside solid) or a brush (the other way round): the
 * hull moves a room's planes in by the hull's bounds, a brush's out.
 */
function boxPlanes(lo, hi, room, hull) {
  const out = [];
  for (let a = 0; a < 3; a++) {
    let dlo = lo[a];
    let dhi = hi[a];
    if (hull !== null) {
      dlo -= room ? hull.mins[a] : hull.maxs[a];
      dhi -= room ? hull.maxs[a] : hull.mins[a];
    }
    out.push([a, dlo], [a, dhi]);
  }
  return out;
}
/**
 * The chain of six tests over boxPlanes, as [ planenum, front, back ] each. The
 * box is in front of a low plane and behind a high one, so the other side is
 * outside. outside and inside are the children the caller encodes (a leaf or
 * contents); next(n) is the child that continues the chain at test n.
 */
function chain(planes, box, outside, inside, next) {
  const out = [];
  for (let n = 0; n < 6; n++) {
    const p = planes.get(box[n][0], box[n][1]);
    const follow = n === 5 ? inside : next(n + 1);
    out.push(
      (n & 1) === 0 ?
        [
          p,
          follow,
          outside,
        ] :
        [
          p,
          outside,
          follow,
        ],
    );
  }
  return out;
}
/** Vertices and edges, shared between faces, for a face's surfedges */
var Geometry = class {
  constructor() {
    this.vertexes = [];
    this.vertexIndex = /* @__PURE__ */ new Map();
    this.edges = [[0, 0]];
    this.edgeIndex = /* @__PURE__ */ new Map();
    this.surfedges = [];
  }
  vertex(p) {
    const key = p.join(",");
    let i = this.vertexIndex.get(key);
    if (i === void 0) {
      i = this.vertexes.length;
      this.vertexIndex.set(key, i);
      this.vertexes.push(p);
    }
    return i;
  }
  /** Adds a face's loop of points; returns its firstedge */
  loop(points) {
    const first = this.surfedges.length;
    const ids = points.map((p) => this.vertex(p));
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i];
      const b = ids[(i + 1) % ids.length];
      const key = Math.min(a, b) + ":" + Math.max(a, b);
      let e = this.edgeIndex.get(key);
      if (e === void 0) {
        e = this.edges.length;
        this.edgeIndex.set(key, e);
        this.edges.push([a, b]);
      }
      this.surfedges.push(this.edges[e][0] === a ? e : -e);
    }
    return first;
  }
};
/**
 * The light at a point of the room, 0 to 255, from a light above the room's
 * middle that falls off with the square of the distance:
 * lowest + (highest - lowest) * K / (K + d^2).
 */
function Room_Light(desc, x, y, z) {
  const [lowest, highest] = desc.light;
  const size = desc.size;
  const lx = size[0] / 2;
  const ly = size[1] / 2;
  const lz = size[2] * 3 / 4;
  const k = (size[0] * size[0] + size[1] * size[1] + size[2] * size[2]) / 4;
  const d2 = (x - lx) * (x - lx) + (y - ly) * (y - ly) + (z - lz) * (z - lz);
  const v = Math.floor(lowest + (highest - lowest) * k / (k + d2));
  return Math.max(0, Math.min(255, v));
}
/**
 * The lightmap of one face: (extent_s / 16 + 1) x (extent_t / 16 + 1) bytes
 * (CalcSurfaceExtents), one per 16 units.
 */
function lightmap(desc, face, info) {
  const out = new Uint8Array(face.samples[0] * face.samples[1]);
  for (let j = 0; j < face.samples[1]; j++) {
    for (let i = 0; i < face.samples[0]; i++) {
      const p = [
        0,
        0,
        0,
      ];
      p[face.axis] = face.dist;
      p[info.s[0]] = info.s[1] * (face.texturemins[0] + i * 16);
      p[info.t[0]] = info.t[1] * (face.texturemins[1] + j * 16);
      out[j * face.samples[0] + i] = Room_Light(desc, p[0], p[1], p[2]);
    }
  }
  return out;
}
/** The entities lump's text; those with a box are the brush models, in turn */
function entityText(desc, entities) {
  const kv = (pairs) =>
    "{\n" + pairs.map(([k, v]) => '"' + k + '" "' + v + '"\n').join("") + "}\n";
  let text = kv([["classname", "worldspawn"], ["message", desc.title]]);
  text += kv([
    ["classname", "info_player_start"],
    ["origin", desc.start.origin.join(" ")],
    ["angle", String(desc.start.angle)],
  ]);
  if (desc.spawns !== void 0) {
    const point = (classname, origin) =>
      kv([
        ["classname", classname],
        ["origin", origin.join(" ")],
        ["angle", String(desc.start.angle)],
      ]);
    for (const origin of desc.spawns) text += point("info_player_coop", origin);
    for (const origin of [desc.start.origin, ...desc.spawns]) {
      text += point("info_player_deathmatch", origin);
    }
  }
  let model = 0;
  for (const e of entities) {
    const pairs = Object.entries(e.keys);
    if (e.mins !== void 0) pairs.push(["model", "*" + ++model]);
    text += kv(pairs);
  }
  return text;
}
/**
 * desc: a checked description (Room_Parse). extra: more entities, for tests,
 * each { keys, mins, maxs }, with mins and maxs for a brush model of that box.
 * Returns the BSP29 file's bytes.
 */
function Room_Build(desc, extra = []) {
  const entities = desc.exit === void 0 ? extra : [{
    keys: {
      classname: "trigger_changelevel",
      map: desc.exit.map,
    },
    mins: desc.exit.mins,
    maxs: desc.exit.maxs,
  }, ...extra];
  const size = desc.size;
  const zero = [
    0,
    0,
    0,
  ];
  const planes = new Planes();
  const geometry = new Geometry();
  const faces = [];
  const nodeFaces = [];
  const textures = [Maptex_Floor(), Maptex_Wall()];
  const texinfoOf = (axis) => axis === 2 ? 2 : axis;
  for (let n = 0; n < 6; n++) {
    const axis = n >> 1;
    const high = (n & 1) === 1;
    const dist = high ? size[axis] : 0;
    const planenum = planes.get(axis, dist);
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const info = TEXINFOS[texinfoOf(axis)];
    const firstface = faces.length;
    for (let v0 = 0; v0 < size[v]; v0 += 128) {
      for (let u0 = 0; u0 < size[u]; u0 += 128) {
        const u1 = Math.min(u0 + 128, size[u]);
        const v1 = Math.min(v0 + 128, size[v]);
        const at = (pu, pv) => {
          const p = [
            0,
            0,
            0,
          ];
          p[axis] = dist;
          p[u] = pu;
          p[v] = pv;
          return p;
        };
        const ccw = [
          at(u0, v0),
          at(u1, v0),
          at(u1, v1),
          at(u0, v1),
        ];
        const points = high ? ccw : [
          ccw[0],
          ccw[3],
          ccw[2],
          ccw[1],
        ];
        const texturemins = [0, 0];
        const samples = [0, 0];
        for (let c = 0; c < 2; c++) {
          const axisOf = c === 0 ? info.s : info.t;
          let lo = 1e400;
          let hi = -1e400;
          for (const p of points) {
            const val = axisOf[1] * p[axisOf[0]];
            lo = Math.min(lo, val);
            hi = Math.max(hi, val);
          }
          const bmins = Math.floor(lo / 16);
          const bmaxs = Math.ceil(hi / 16);
          texturemins[c] = bmins * 16;
          samples[c] = bmaxs - bmins + 1;
        }
        faces.push({
          planenum,
          side: high ? 1 : 0,
          firstedge: geometry.loop(points),
          numedges: 4,
          texinfo: texinfoOf(axis),
          styles: [
            0,
            255,
            255,
            255,
          ],
          lightofs: 0,
          axis,
          dist,
          texturemins,
          samples,
        });
      }
    }
    nodeFaces.push([firstface, faces.length - firstface]);
  }
  const maps = [];
  let lightBytes = 0;
  for (const f of faces) {
    const m = lightmap(desc, f, TEXINFOS[f.texinfo]);
    f.lightofs = lightBytes;
    lightBytes += m.length;
    maps.push(m);
  }
  const lighting = new Uint8Array(lightBytes);
  let ofs = 0;
  for (const m of maps) {
    lighting.set(m, ofs);
    ofs += m.length;
  }
  const nodes = chain(
    planes,
    boxPlanes(zero, size, true, null),
    -1,
    -2,
    (n) => n,
  ).map(([planenum, front, back], n) => ({
    planenum,
    children: [front, back],
    mins: zero,
    maxs: size,
    firstface: nodeFaces[n][0],
    numfaces: nodeFaces[n][1],
  }));
  const clipnodes = [];
  const addHull = (box, room, hull) => {
    const first = clipnodes.length;
    const contents = room ? [-2, -1] : [-1, -2];
    for (
      const c of chain(
        planes,
        boxPlanes(box[0], box[1], room, hull),
        contents[0],
        contents[1],
        (n) => first + n,
      )
    ) clipnodes.push(c);
    return first;
  };
  const world = [zero, size];
  const models = [{
    mins: zero,
    maxs: size,
    origin: zero,
    headnode: [
      0,
      addHull(world, true, ROOM_HULLS[1]),
      0,
      0,
    ],
    visleafs: 1,
    firstface: 0,
    numfaces: faces.length,
  }];
  models[0].headnode[2] = addHull(world, true, ROOM_HULLS[2]);
  for (const { mins, maxs } of entities) {
    if (mins === void 0) continue;
    const box = [mins, maxs];
    const firstnode = nodes.length;
    for (
      const [planenum, front, back] of chain(
        planes,
        boxPlanes(box[0], box[1], false, null),
        -2,
        -1,
        (n) => firstnode + n,
      )
    ) {
      nodes.push({
        planenum,
        children: [front, back],
        mins,
        maxs,
        firstface: 0,
        numfaces: 0,
      });
    }
    models.push({
      mins,
      maxs,
      origin: zero,
      headnode: [
        firstnode,
        addHull(box, false, ROOM_HULLS[1]),
        addHull(box, false, ROOM_HULLS[2]),
        0,
      ],
      visleafs: 0,
      firstface: 0,
      numfaces: 0,
    });
  }
  return writeMap(false, {
    planes: planes.list,
    vertexes: geometry.vertexes,
    edges: geometry.edges,
    surfedges: geometry.surfedges,
    texinfos: TEXINFOS.map((t) => {
      const vecs = [[
        0,
        0,
        0,
        0,
      ], [
        0,
        0,
        0,
        0,
      ]];
      vecs[0][t.s[0]] = t.s[1];
      vecs[1][t.t[0]] = t.t[1];
      return {
        vecs,
        miptex: t.miptex,
        flags: 0,
      };
    }),
    textures,
    faces,
    marksurfaces: faces.map((_, i) => i),
    leafs: [{
      contents: -2,
      mins: zero,
      maxs: zero,
      firstmark: 0,
      nummark: 0,
      ambient: [
        0,
        0,
        0,
        0,
      ],
    }, {
      contents: -1,
      mins: zero,
      maxs: size,
      firstmark: 0,
      nummark: faces.length,
      ambient: [
        0,
        0,
        0,
        0,
      ],
    }],
    nodes,
    clipnodes,
    visleafs: 1,
    lighting,
    entities: entityText(desc, entities),
    models,
  });
}
/** The maps of BASE_MAP_NAMES that are built from a room description */
const BASE_ROOM_NAMES = ["maps/next.bsp"];
/** The compiled start map, packed as it is */
const BASE_COMPILED_MAP = ["maps/start.bsp", "maps/start.lit"];
/**
 * What the start map was compiled from, not packed: the .map, and the SHA-256
 * of it and of BASE_COMPILED_MAP, so that an edit without a compile fails a test.
 */
const BASE_MAP_EDITING = ["maps/start.map", "maps/start.sha256"];
/** The map sources a name in the pak is built from, by path under content/base/ */
function Map_SourceName(bspName) {
  return bspName.replace(/\.bsp$/, ".json");
}
/** True for a path under content/base/ that is a map description */
function Map_IsSource(name) {
  return /^maps\/[a-z0-9_]+\.json$/.test(name);
}
/** The parsed and checked description of a map: sources, name in the pak */
function Map_Describe(sources, bspName) {
  const src = Map_SourceName(bspName);
  const bytes = sources.get(src);
  if (bytes === void 0) throw new Error("Map_Build: missing " + src);
  let desc;
  try {
    desc = JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) {
    throw new Error("Map_Build: " + src + ": " + e.message);
  }
  return Room_Parse(src, desc);
}
/**
 * sources: the Map Base_Build takes. Returns an array of { name, data }, the
 * BSP files of BASE_ROOM_NAMES, in that order. Throws on a missing or
 * malformed description.
 */
function Map_Build(sources) {
  return BASE_ROOM_NAMES.map((name) => ({
    name,
    data: Room_Build(Map_Describe(sources, name)),
  }));
}
const HEADER_BYTES = 12;
const ENTRY_BYTES = 64;
/**
 * Builds a pak from entries, an array of { name, data } (data a Uint8Array;
 * name an ASCII path with forward slashes). Throws on an empty, over-long,
 * non-ASCII or duplicate name.
 */
function Pak_Write(entries) {
  const sorted = entries.slice().sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  let total = HEADER_BYTES;
  for (let i = 0; i < sorted.length; i++) {
    const name = sorted[i].name;
    if (!/^[\x21-\x7e]+$/.test(name) || name.length >= 56) {
      throw new Error("Pak_Write: bad entry name " + JSON.stringify(name));
    }
    if (i > 0 && sorted[i - 1].name === name) {
      throw new Error("Pak_Write: duplicate entry " + name);
    }
    total += sorted[i].data.byteLength;
  }
  const dirofs = total;
  const dirlen = sorted.length * ENTRY_BYTES;
  const out = new Uint8Array(dirofs + dirlen);
  const view = new DataView(out.buffer);
  out.set([
    80,
    65,
    67,
    75,
  ]);
  view.setInt32(4, dirofs, true);
  view.setInt32(8, dirlen, true);
  let pos = HEADER_BYTES;
  for (let i = 0; i < sorted.length; i++) {
    const { name, data } = sorted[i];
    out.set(data, pos);
    const entry = dirofs + i * ENTRY_BYTES;
    for (let j = 0; j < name.length; j++) out[entry + j] = name.charCodeAt(j);
    view.setInt32(entry + 56, pos, true);
    view.setInt32(entry + 60, data.byteLength, true);
    pos += data.byteLength;
  }
  return out;
}
const WINDOW = 32768;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
/** How many earlier places with the same hash are tried */
const MAX_CHAIN = 128;
const HASH_SIZE = 32768;
const LENGTH_BASE = [...[
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  13,
  15,
  17,
  19,
  23,
  27,
  31,
], ...[
  35,
  43,
  51,
  59,
  67,
  83,
  99,
  115,
  131,
  163,
  195,
  227,
  258,
]];
const LENGTH_EXTRA = [...[
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
], ...[
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
]];
const DIST_BASE = [
  ...[
    1,
    2,
    3,
    4,
    5,
    7,
    9,
    13,
    17,
    25,
    33,
    49,
    65,
    97,
    129,
    193,
  ],
  ...[
    257,
    385,
    513,
    769,
    1025,
    1537,
    2049,
    3073,
    4097,
    6145,
  ],
  ...[
    8193,
    12289,
    16385,
    24577,
  ],
];
const DIST_EXTRA = [...[
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
], ...[
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
]];
/** The index of the last base that is not above value */
function code(bases, value) {
  let i = bases.length - 1;
  while (bases[i] > value) i--;
  return i;
}
/** Bytes written a few bits at a time, the first bit lowest */
var Bits = class {
  constructor(capacity) {
    this.out = new Uint8Array(capacity);
    this.length = 0;
    this.hold = 0;
    this.held = 0;
  }
  byte(value) {
    this.out[this.length++] = value;
  }
  /** count (at most 16) low bits of value, its lowest first */
  put(value, count) {
    this.hold |= value << this.held;
    this.held += count;
    while (this.held >= 8) {
      this.byte(this.hold & 255);
      this.hold >>>= 8;
      this.held -= 8;
    }
  }
  /** A Huffman code, which goes highest bit first */
  huffman(value, count) {
    let reversed = 0;
    for (let i = 0; i < count; i++) reversed = reversed << 1 | value >> i & 1;
    this.put(reversed, count);
  }
  /** A literal, a length code or the end of block, with the fixed codes */
  symbol(s) {
    if (s < 144) this.huffman(48 + s, 8);
    else if (s < 256) this.huffman(400 + s - 144, 9);
    else if (s < 280) this.huffman(s - 256, 7);
    else this.huffman(192 + s - 280, 8);
  }
};
/** bytes as a zlib stream */
function Deflate_Zlib(bytes) {
  const n = bytes.length;
  const bits = new Bits(n + (n >> 3) + 16);
  bits.byte(120);
  bits.byte(1);
  bits.put(1, 1);
  bits.put(1, 2);
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(WINDOW);
  const insert = (i) => {
    if (i + MIN_MATCH > n) return -1;
    const h = (bytes[i] << 10 ^ bytes[i + 1] << 5 ^ bytes[i + 2]) & 32767;
    const last = head[h];
    prev[i & 32767] = last;
    head[h] = i;
    return last;
  };
  for (let i = 0; i < n;) {
    let at = insert(i);
    let length = 0;
    let distance = 0;
    const limit = Math.min(MAX_MATCH, n - i);
    for (
      let tries = 0;
      at >= 0 && i - at <= WINDOW && tries < MAX_CHAIN && length < limit;
      tries++
    ) {
      let m = 0;
      while (m < limit && bytes[at + m] === bytes[i + m]) m++;
      if (m > length) {
        length = m;
        distance = i - at;
      }
      const next = prev[at & 32767];
      if (next >= at) break;
      at = next;
    }
    if (length < MIN_MATCH) {
      bits.symbol(bytes[i]);
      i++;
      continue;
    }
    const l = code(LENGTH_BASE, length);
    bits.symbol(257 + l);
    bits.put(length - LENGTH_BASE[l], LENGTH_EXTRA[l]);
    const d = code(DIST_BASE, distance);
    bits.huffman(d, 5);
    bits.put(distance - DIST_BASE[d], DIST_EXTRA[d]);
    for (let k = 1; k < length; k++) insert(i + k);
    i += length;
  }
  bits.symbol(256);
  if (bits.held > 0) bits.put(0, 8 - bits.held);
  let a = 1;
  let b = 0;
  for (let i = 0; i < n; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  bits.byte(b >> 8);
  bits.byte(b & 255);
  bits.byte(a >> 8);
  bits.byte(a & 255);
  return bits.out.slice(0, bits.length);
}
const CRC_TABLE = /* @__PURE__ */ new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ c >>> 8;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
/** A zlib stream of bytes in stored (uncompressed) deflate blocks */
function store(bytes) {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(2 + blocks * 5 + bytes.length + 4);
  const view = new DataView(out.buffer);
  out[0] = 120;
  out[1] = 1;
  let pos = 2;
  for (let i = 0; i < blocks; i++) {
    const part = bytes.subarray(i * 65535, (i + 1) * 65535);
    out[pos] = i === blocks - 1 ? 1 : 0;
    view.setUint16(pos + 1, part.length, true);
    view.setUint16(pos + 3, ~part.length & 65535, true);
    out.set(part, pos + 5);
    pos += 5 + part.length;
  }
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  view.setUint32(pos, (b << 16 | a) >>> 0);
  return out;
}
/** The pixel rows, each after a filter byte: none */
function scanlines(height, rowBytes, pixels) {
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    raw.set(
      pixels.subarray(y * rowBytes, (y + 1) * rowBytes),
      y * (rowBytes + 1) + 1,
    );
  }
  return raw;
}
/**
 * An 8-bit PNG of colour type, its image data the zlib stream idat; plte is
 * colour type 3's palette.
 */
function png(width, height, colourType, idat, plte = null) {
  const ihdr = /* @__PURE__ */ new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  const parts = [
    new Uint8Array([
      137,
      80,
      78,
      71,
      13,
      10,
      26,
      10,
    ]),
    chunk("IHDR", ihdr),
    ...plte === null ? [] : [chunk("PLTE", plte)],
    chunk("IDAT", idat),
    chunk("IEND", /* @__PURE__ */ new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}
/**
 * Encodes width x height 8-bit RGBA pixels (4 bytes each) as an uncompressed
 * PNG, deterministically.
 */
function Png_EncodeStored(width, height, rgba) {
  return png(width, height, 6, store(scanlines(height, width * 4, rgba)));
}
/**
 * Encodes width x height palette indices (a byte each) as a compressed PNG,
 * deterministically. palette is 3 bytes of RGB for each index used.
 */
function Png_EncodeIndexed(width, height, indices, palette) {
  return png(
    width,
    height,
    3,
    Deflate_Zlib(scanlines(height, width, indices)),
    palette,
  );
}
/**
 * Each source and the name it has in the pak. Every name is under icaro/: any
 * pak outranks every loose file (COM_FindFile), so a name like gfx/... would
 * hide a mod's or LibreQuake's own loose file.
 */
const ENGINE_PICTURES = [{
  source: "engine/menu/continue.txt",
  name: "icaro/menu/continue.png",
}];
/**
 * Parses a picture source: ";" comment lines, "size <width> <height>",
 * "colour <char> <rrggbbaa>" lines and one "row <pixels>" line per pixel row,
 * "." transparent and a short row transparent to its end. Returns
 * { width, height, rgba }. Throws on anything else.
 */
function Picture_Parse(text) {
  let width = 0;
  let height = 0;
  let rgba = null;
  let y = 0;
  const colours = /* @__PURE__ */ new Map([[".", [
    0,
    0,
    0,
    0,
  ]]]);
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i];
    if (line === "" || line.startsWith(";")) continue;
    const fail = (message) => {
      throw new Error("Picture_Parse: line " + (i + 1) + ": " + message);
    };
    let m = /^size (\d+) (\d+)$/.exec(line);
    if (m !== null) {
      if (rgba !== null) fail("a second size");
      width = Number(m[1]);
      height = Number(m[2]);
      if (width === 0 || height === 0) fail("an empty picture");
      rgba = new Uint8Array(width * height * 4);
      continue;
    }
    m = /^colour (\S) ([0-9a-f]{8})$/.exec(line);
    if (m !== null) {
      if (colours.has(m[1])) fail("colour " + m[1] + " twice");
      colours.set(
        m[1],
        [
          0,
          2,
          4,
          6,
        ].map((o) => parseInt(m[2].slice(o, o + 2), 16)),
      );
      continue;
    }
    m = /^row (\S+)$/.exec(line);
    if (m === null) fail("not understood: " + JSON.stringify(line));
    if (rgba === null) fail("a row before the size");
    if (y >= height) fail("more than " + height + " rows");
    if (m[1].length > width) fail("a row wider than " + width);
    for (let x = 0; x < m[1].length; x++) {
      const colour = colours.get(m[1][x]);
      if (colour === void 0) fail("no colour " + m[1][x]);
      rgba.set(colour, (y * width + x) * 4);
    }
    y++;
  }
  if (rgba === null || y !== height) {
    throw new Error("Picture_Parse: " + y + " rows, not " + height);
  }
  return {
    width,
    height,
    rgba,
  };
}
/**
 * sources: content/base/ as Base_ReadSources returns it; only ENGINE_SOURCE_PREFIX is
 * read. Returns the pak's bytes. Throws when a source is missing or
 * unexpected, or the pak is over ENGINE_PAK_BUDGET. It carries no
 * BASE_MODULE_FILE: it is mounted under every base, so the file would choose a
 * module for Quake too. COM_AddEnginePak keeps com_modified as it was.
 */
function EnginePak_Build(sources) {
  for (const name of sources.keys()) {
    if (
      name.startsWith("engine/") &&
      ENGINE_PICTURES.some((p) => p.source === name) === false
    ) throw new Error("EnginePak_Build: unexpected source " + name);
  }
  const pak = Pak_Write(ENGINE_PICTURES.map(({ source, name }) => {
    const data = sources.get(source);
    if (data === void 0) throw new Error("EnginePak_Build: missing " + source);
    const { width, height, rgba } = Picture_Parse(
      new TextDecoder().decode(data),
    );
    return {
      name,
      data: Png_EncodeStored(width, height, rgba),
    };
  }));
  if (pak.byteLength > 262144) {
    throw new Error(
      "EnginePak_Build: " + pak.byteLength +
        " bytes is over the 262144-byte budget",
    );
  }
  return pak;
}
/** modelgen.h: IDPO, version 6 */
const MDL_IDENT = 0x4f504449;
const MDL_VERSION = 6;
/**
 * Lighting normals: for each direction (x, y, z in -1..1) the index of the
 * engine's table of 162 normals (rAvertexNormals, normal_dots.ts) that comes
 * closest to it, found once by comparing the table with each direction.
 */
const NORMALS = [
  [
    -1,
    -1,
    -1,
    159,
  ],
  [
    -1,
    -1,
    0,
    117,
  ],
  [
    -1,
    -1,
    1,
    125,
  ],
  [
    -1,
    0,
    -1,
    153,
  ],
  [
    -1,
    0,
    0,
    143,
  ],
  [
    -1,
    0,
    1,
    15,
  ],
  [
    -1,
    1,
    -1,
    156,
  ],
  [
    -1,
    1,
    0,
    20,
  ],
  [
    -1,
    1,
    1,
    17,
  ],
  [
    0,
    -1,
    -1,
    91,
  ],
  [
    0,
    -1,
    0,
    104,
  ],
  [
    0,
    -1,
    1,
    130,
  ],
  [
    0,
    0,
    -1,
    84,
  ],
  [
    0,
    0,
    1,
    5,
  ],
  [
    0,
    1,
    -1,
    71,
  ],
  [
    0,
    1,
    0,
    32,
  ],
  [
    0,
    1,
    1,
    7,
  ],
  [
    1,
    -1,
    -1,
    99,
  ],
  [
    1,
    -1,
    0,
    100,
  ],
  [
    1,
    -1,
    1,
    138,
  ],
  [
    1,
    0,
    -1,
    65,
  ],
  [
    1,
    0,
    0,
    52,
  ],
  [
    1,
    0,
    1,
    49,
  ],
  [
    1,
    1,
    -1,
    73,
  ],
  [
    1,
    1,
    0,
    42,
  ],
  [
    1,
    1,
    1,
    45,
  ],
];
/** 1 over the length of a direction of NORMALS, by its number of non-zero axes */
const INV_LENGTH = [
  0,
  1,
  .7071067811865476,
  .5773502691896258,
];
/**
 * The index of the table normal closest to the direction (nx, ny, nz), which
 * need not be a unit vector.
 */
function Mdl_NormalIndex(nx, ny, nz) {
  let best = 0;
  let bestDot = -1e30;
  for (const [x, y, z, index] of NORMALS) {
    const axes = Math.abs(x) + Math.abs(y) + Math.abs(z);
    const dot = (nx * x + ny * y + nz * z) * INV_LENGTH[axes];
    if (dot > bestDot) {
      bestDot = dot;
      best = index;
    }
  }
  return best;
}
/** One byte of a vertex position on an axis */
function Quantise(value, origin, scale) {
  const b = Math.round((value - origin) / scale);
  if (b < 0 || b > 255) throw new Error("Mdl: a vertex is out of range");
  return b;
}
/**
 * An .mdl file's bytes (modelgen.h's aliashdr: version 6, one skin, no frame
 * groups). skin: an Image. verts: { s, t, normal }, where on the skin and which
 * lighting normal. tris: three vertex numbers each, clockwise seen from outside.
 * frames: a name, and a position [x, y, z] for each vertex. scale: model units to
 * a vertex byte; origin: the corner of byte (0, 0, 0). flags: the engine's EF_ for
 * every entity with the model.
 */
function Mdl_Write(
  { skin, verts, tris, frames, scale, origin, radius, eye, flags = 0 },
) {
  const numverts = verts.length;
  const numtris = tris.length;
  const numframes = frames.length;
  const skinBytes = skin.width * skin.height;
  const frameBytes = 28 + numverts * 4;
  const size = 88 + skinBytes + numverts * 12 + numtris * 16 +
    numframes * frameBytes;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  v.setInt32(0, MDL_IDENT, true);
  v.setInt32(4, MDL_VERSION, true);
  for (let i = 0; i < 3; i++) {
    v.setFloat32(8 + i * 4, scale, true);
    v.setFloat32(20 + i * 4, origin[i], true);
    v.setFloat32(36 + i * 4, eye[i], true);
  }
  v.setFloat32(32, radius, true);
  v.setInt32(48, 1, true);
  v.setInt32(52, skin.width, true);
  v.setInt32(56, skin.height, true);
  v.setInt32(60, numverts, true);
  v.setInt32(64, numtris, true);
  v.setInt32(68, numframes, true);
  v.setInt32(72, 0, true);
  v.setInt32(76, flags, true);
  v.setFloat32(80, 0, true);
  let o = 84;
  v.setInt32(o, 0, true);
  out.set(skin.data, o + 4);
  o += 4 + skinBytes;
  for (const vert of verts) {
    v.setInt32(o, 0, true);
    v.setInt32(o + 4, vert.s, true);
    v.setInt32(o + 8, vert.t, true);
    o += 12;
  }
  for (const [a, b, c] of tris) {
    v.setInt32(o, 1, true);
    v.setInt32(o + 4, a, true);
    v.setInt32(o + 8, b, true);
    v.setInt32(o + 12, c, true);
    o += 16;
  }
  for (const { name, positions } of frames) {
    v.setInt32(o, 0, true);
    o += 4;
    const bytes = positions.map((p, i) => [
      Quantise(p[0], origin[0], scale),
      Quantise(p[1], origin[1], scale),
      Quantise(p[2], origin[2], scale),
      verts[i].normal,
    ]);
    const min = [
      255,
      255,
      255,
    ];
    const max = [
      0,
      0,
      0,
    ];
    for (const b of bytes) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], b[k]);
        max[k] = Math.max(max[k], b[k]);
      }
    }
    for (let k = 0; k < 3; k++) {
      out[o + k] = min[k];
      out[o + 4 + k] = max[k];
    }
    o += 8;
    for (let i = 0; i < name.length; i++) out[o + i] = name.charCodeAt(i);
    o += 16;
    for (const b of bytes) {
      out.set(b, o);
      o += 4;
    }
  }
  if (o !== size) throw new Error("Mdl: size " + o + " != " + size);
  return out;
}
/** Where the model goes in the pak */
const PICKUP_MDL_NAME = "progs/pickup.mdl";
/** The engine turns an entity whose model has this flag */
const EF_ROTATE = 8;
const RADIUS = 10;
const HALF_THICKNESS = 1.5;
/** The corners of a twelve-sided coin: cosine and sine, 30 degrees apart */
const C30 = .8660254037844386;
const RIM = [
  [1, 0],
  [C30, .5],
  [.5, C30],
  [0, 1],
  [-.5, C30],
  [-.8660254037844386, .5],
  [-1, 0],
  [-.8660254037844386, -.5],
  [-.5, -.8660254037844386],
  [0, -1],
  [.5, -.8660254037844386],
  [C30, -.5],
];
const GOLD$1 = 192;
/** A side of the coin is SIDE pixels across; right of it is the edge's gold */
const SIDE = 32;
const MIDDLE = 15.5;
function Skin() {
  const skin = new Image(40, SIDE, 197);
  const rays = RAYS.map(([y, z]) => [
    MIDDLE + y * 13,
    MIDDLE - z * 13,
    MIDDLE + y * 6 - z * 3,
    MIDDLE - z * 6 - y * 3,
    MIDDLE + y * 6 + z * 3,
    MIDDLE - z * 6 + y * 3,
  ]);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      let c = 199;
      if (inCircle(x, y, MIDDLE, MIDDLE, 16.5)) c = 193;
      if (inCircle(x, y, MIDDLE, MIDDLE, 13.5)) c = 197;
      if (rays.some((ray) => inPolygon(x, y, ray))) c = GOLD$1;
      if (inCircle(x, y, MIDDLE, MIDDLE, 6.5)) c = 197;
      if (inCircle(x, y, MIDDLE, MIDDLE, 5.5)) c = GOLD$1;
      skin.set(x, y, c);
    }
    for (let x = SIDE; x < 40; x++) {
      skin.set(x, y, GOLD$1 + (x % 4 === 0 ? 5 : 3));
    }
  }
  return skin;
}
const D45 = .7071067811865476;
const RAYS = [
  [1, 0],
  [D45, D45],
  [0, 1],
  [-.7071067811865476, D45],
  [-1, 0],
  [-.7071067811865476, -.7071067811865476],
  [0, -1],
  [D45, -.7071067811865476],
];
/** Builds progs/pickup.mdl: one frame, flat sides facing along x */
function PickupMdl_Build() {
  const verts = [];
  const positions = [];
  const tris = [];
  const add = (s, t, normal, position) => {
    verts.push({
      s: Math.round(s),
      t: Math.round(t),
      normal: Mdl_NormalIndex(...normal),
    });
    positions.push(position);
    return verts.length - 1;
  };
  for (const side of [1, -1]) {
    const first = verts.length;
    for (const [y, z] of RIM) {
      add(MIDDLE + y * MIDDLE, MIDDLE - z * MIDDLE, [
        side,
        0,
        0,
      ], [
        side * HALF_THICKNESS,
        y * RADIUS,
        z * RADIUS,
      ]);
    }
    for (let i = 1; i + 1 < RIM.length; i++) {
      tris.push(
        side === 1 ?
          [
            first,
            first + i + 1,
            first + i,
          ] :
          [
            first,
            first + i,
            first + i + 1,
          ],
      );
    }
  }
  const first = verts.length;
  for (const [i, [y, z]] of RIM.entries()) {
    for (const side of [1, -1]) {
      add(SIDE + (side === 1 ? 0 : 7), i * 2, [
        0,
        y,
        z,
      ], [
        side * HALF_THICKNESS,
        y * RADIUS,
        z * RADIUS,
      ]);
    }
  }
  for (let i = 0; i < RIM.length; i++) {
    const a = first + i * 2;
    const b = first + (i + 1) % RIM.length * 2;
    tris.push([
      a,
      b,
      b + 1,
    ], [
      a,
      b + 1,
      a + 1,
    ]);
  }
  return Mdl_Write({
    skin: Skin(),
    verts,
    tris,
    frames: [{
      name: "coin",
      positions,
    }],
    scale: .125,
    origin: [
      -16,
      -16,
      -16,
    ],
    radius: 11,
    eye: [
      0,
      0,
      0,
    ],
    flags: EF_ROTATE,
  });
}
/** Where the model goes in the pak */
const PLAYER_MDL_NAME = "progs/player.mdl";
/** The frames, by number: what the QuakeC sets self.frame to */
const PLAYER_MDL_FRAMES = ["stand", "air"];
/** Model units per vertex byte, and the model-space corner of byte (0, 0, 0) */
const SCALE = .25;
const SCALE_ORIGIN = [
  -32,
  -32,
  -24,
];
/** The tallest the model is drawn, past the hull's -24 and 32 */
const BOUNDING_RADIUS = 40;
const SKIN_TONE = [
  120,
  121,
  122,
  123,
  124,
  125,
  126,
];
const LEATHER = 80;
const SHIRT = 16;
const PANTS = 96;
const GOLD = 192;
const OUTLINE = 1;
/**
 * The boxes. Each is a hexahedron: corner (a, b, c) of a, b, c in 0 and 1 is
 * o + a*A + b*B + c*C. A, B, C are right-handed (A x B . C > 0), which
 * the faces' winding below relies on, so the wings, which are mirrored, swap
 * two of their edges. `stand` and `air` give o, A, B, C in each frame.
 */
const BOX_LEG_L = {
  part: "leg",
  stand: [
    [
      -4,
      1,
      -24,
    ],
    [
      8,
      0,
      0,
    ],
    [
      0,
      8,
      0,
    ],
    [
      0,
      0,
      20,
    ],
  ],
};
const BOX_LEG_R = {
  part: "leg",
  stand: [
    [
      -4,
      -9,
      -24,
    ],
    [
      8,
      0,
      0,
    ],
    [
      0,
      8,
      0,
    ],
    [
      0,
      0,
      20,
    ],
  ],
};
const BOX_TORSO = {
  part: "torso",
  stand: [
    [
      -5,
      -10,
      -4,
    ],
    [
      10,
      0,
      0,
    ],
    [
      0,
      20,
      0,
    ],
    [
      0,
      0,
      18,
    ],
  ],
};
const BOX_ARM_L = {
  part: "arm",
  stand: [
    [
      -3,
      10,
      1,
    ],
    [
      6,
      0,
      0,
    ],
    [
      0,
      5,
      0,
    ],
    [
      0,
      0,
      13,
    ],
  ],
};
const BOX_ARM_R = {
  part: "arm",
  stand: [
    [
      -3,
      -15,
      1,
    ],
    [
      6,
      0,
      0,
    ],
    [
      0,
      5,
      0,
    ],
    [
      0,
      0,
      13,
    ],
  ],
};
const BOX_HEAD = {
  part: "head",
  stand: [
    [
      -7,
      -7,
      14,
    ],
    [
      14,
      0,
      0,
    ],
    [
      0,
      14,
      0,
    ],
    [
      0,
      0,
      14,
    ],
  ],
};
const BOX_GOGGLES = {
  part: "goggles",
  stand: [
    [
      7,
      -6,
      19,
    ],
    [
      2,
      0,
      0,
    ],
    [
      0,
      12,
      0,
    ],
    [
      0,
      0,
      5,
    ],
  ],
};
const WING_L_STAND = {
  o: [
    -5,
    1,
    2,
  ],
  d: [
    -3,
    3,
    16,
  ],
  w: [
    0,
    6,
    0,
  ],
};
const WING_L_AIR = {
  o: [
    -5,
    4,
    10,
  ],
  d: [
    -3,
    20,
    6,
  ],
  w: [
    -8,
    0,
    0,
  ],
};
const WING_STAND_T = [
  -2,
  0,
  0,
];
const WING_AIR_T = [
  0,
  0,
  2,
];
function mirrorY(v) {
  return [
    v[0],
    -v[1],
    v[2],
  ];
}
const BOXES = [
  BOX_LEG_L,
  BOX_LEG_R,
  BOX_TORSO,
  BOX_ARM_L,
  BOX_ARM_R,
  BOX_HEAD,
  BOX_GOGGLES,
  {
    part: "wing",
    stand: [
      WING_L_STAND.o,
      WING_L_STAND.d,
      WING_L_STAND.w,
      WING_STAND_T,
    ],
    air: [
      WING_L_AIR.o,
      WING_L_AIR.d,
      WING_L_AIR.w,
      WING_AIR_T,
    ],
  },
  {
    part: "wing",
    stand: [
      mirrorY(WING_L_STAND.o),
      mirrorY(WING_L_STAND.w),
      mirrorY(WING_L_STAND.d),
      WING_STAND_T,
    ],
    air: [
      mirrorY(WING_L_AIR.o),
      mirrorY(WING_L_AIR.w),
      mirrorY(WING_L_AIR.d),
      WING_AIR_T,
    ],
  },
];
/**
 * The six faces of a box as corner indices (a * 4 + b * 2 + c), counter-
 * clockwise seen from outside when A, B, C are right-handed.
 */
const FACES = [
  [
    4,
    6,
    7,
    5,
  ],
  [
    0,
    1,
    3,
    2,
  ],
  [
    2,
    3,
    7,
    6,
  ],
  [
    0,
    4,
    5,
    1,
  ],
  [
    1,
    5,
    7,
    3,
  ],
  [
    0,
    2,
    6,
    4,
  ],
];
/** The corners of a box in a frame: 8 [x, y, z] */
function Corners(box, frame) {
  const [o, a, b, c] = frame === 1 && box.air !== void 0 ? box.air : box.stand;
  const out = [];
  for (let i = 0; i < 8; i++) {
    const fa = i >> 2 & 1;
    const fb = i >> 1 & 1;
    const fc = i & 1;
    out.push([
      o[0] + fa * a[0] + fb * b[0] + fc * c[0],
      o[1] + fa * a[1] + fb * b[1] + fc * c[1],
      o[2] + fa * a[2] + fb * b[2] + fc * c[2],
    ]);
  }
  return out;
}
function Cross(u, v) {
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}
function Sub(u, v) {
  return [
    u[0] - v[0],
    u[1] - v[1],
    u[2] - v[2],
  ];
}
/** The face's outward normal (not a unit vector) and its centre sum */
function FaceNormal(corners, face) {
  const p = face.map((i) => corners[i]);
  let n = Cross(Sub(p[1], p[0]), Sub(p[2], p[1]));
  const centre = [
    0,
    0,
    0,
  ];
  for (const c of corners) for (let k = 0; k < 3; k++) centre[k] += c[k] / 8;
  const out = [
    0,
    0,
    0,
  ];
  for (const q of p) for (let k = 0; k < 3; k++) out[k] += q[k] / 4;
  for (let k = 0; k < 3; k++) out[k] -= centre[k];
  if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) {
    n = [
      -n[0],
      -n[1],
      -n[2],
    ];
  }
  return n;
}
/**
 * Which way a face is projected onto the skin: its dominant axis, as "+x",
 * "-x", "+y", "-y", "+z" or "-z" (the model's axes, x forward, y left, z up).
 */
function FaceAxis(n) {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  if (ax >= ay && ax >= az) return n[0] >= 0 ? "+x" : "-x";
  if (ay >= az) return n[1] >= 0 ? "+y" : "-y";
  return n[2] >= 0 ? "+z" : "-z";
}
/**
 * The picture coordinates of a point on a face of this axis, seen from
 * outside with the front (+x) at the top for the top and bottom, and +z up
 * for the sides: [u to the right, v down].
 */
function Project(axis, p) {
  switch (axis) {
    case "+x":
      return [p[1], -p[2]];
    case "-x":
      return [-p[1], -p[2]];
    case "+y":
      return [-p[0], -p[2]];
    case "-y":
      return [p[0], -p[2]];
    case "+z":
      return [-p[1], -p[0]];
    default:
      return [p[1], -p[0]];
  }
}
/** The shade of a ramp: base + the offset, dithered by position, 0 to 15 */
function Ramp(x, y, base, t16x16) {
  const whole = t16x16 >> 4;
  return Dither(x, y, base + whole, base + whole + 1, t16x16 & 15);
}
function PaintLeg(tile, axis) {
  const { width: w, height: h } = tile;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (axis === "-z") {
        tile.set(x, y, 82 + (x + y & 1));
        continue;
      }
      const shade = 192 - Math.floor(y * 6 * 16 / h) -
        (axis === "+x" || axis === "-x" ? 0 : 16);
      if (axis !== "+z" && y >= h - 5) {
        tile.set(x, y, y === h - 5 ? 83 : 88 - (y - h + 5));
      } else tile.set(x, y, Ramp(x, y, PANTS, shade));
    }
  }
}
function PaintTorso(tile, axis) {
  const { width: w, height: h } = tile;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const shade = (axis === "+y" || axis === "-y" ? 9 : 12) * 16 -
        Math.floor(y * 4 * 16 / h);
      tile.set(x, y, Ramp(x, y, SHIRT, shade));
    }
  }
  if (axis === "+z" || axis === "-z") {
    tile.rect(0, 0, w, h, axis === "+z" ? 26 : 86);
    return;
  }
  tile.fill(0, h - 4, w, 2, 88);
  tile.fill(0, h - 2, w, 2, 83);
  if (axis === "+x") {
    tile.fill((w >> 1) - 1, h - 5, 3, 4, 194);
    tile.fill(w >> 1, h - 4, 1, 2, 83);
    const cx = w >> 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (inCircle(x + .5, y + .5, cx + .5, 4.5, 2.2)) {
          tile.set(x, y, GOLD + (y < 4 ? 0 : 3));
        }
      }
    }
    for (
      const [dx, dy] of [
        [0, -3],
        [-3, 0],
        [3, 0],
        [-2, -2],
        [2, -2],
      ]
    ) tile.set(cx + dx, 4 + dy, 198);
  } else if (axis === "-x") {
    for (let i = 0; i < h - 4; i++) {
      tile.set((w >> 1) - 5 + (i >> 1) | 0, i, 86);
      tile.set((w >> 1) + 5 - (i >> 1) | 0, i, 86);
    }
  }
}
function PaintArm(tile, axis) {
  const { width: w, height: h } = tile;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (axis === "-z") tile.set(x, y, SKIN_TONE[3 + (x + y & 1)]);
      else if (axis !== "+z" && y >= h - 3) {
        tile.set(x, y, y === h - 3 ? SKIN_TONE[4] : SKIN_TONE[3]);
      } else if (axis !== "+z" && y === h - 4) {
        tile.set(x, y, 88);
      } else {
        const shade = 176 - Math.floor(y * 4 * 16 / h);
        tile.set(x, y, Ramp(x, y, SHIRT, shade));
      }
    }
  }
}
function PaintHead(tile, axis) {
  const { width: w, height: h } = tile;
  if (axis === "-z") {
    tile.rect(0, 0, w, h, SKIN_TONE[1]);
    return;
  }
  if (axis === "+z") {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        tile.set(x, y, Ramp(x, y, LEATHER, 144 + (x < w / 2 ? 8 : 0)));
      }
    }
    const cx = w / 2;
    const cy = h / 2;
    tile.shape(
      (x, y) => inCircle(x, y, cx, cy, 4.2),
      (x, y) => inCircle(x + .5, y + .5, cx, cy, 2.6) ? GOLD : 196,
    );
    for (let i = -6; i <= 6; i += 3) {
      tile.set(Math.floor(cx + i), Math.floor(cy) - 5, 197);
      tile.set(Math.floor(cx + i), Math.floor(cy) + 5, 197);
      tile.set(Math.floor(cx) - 5, Math.floor(cy + i), 197);
      tile.set(Math.floor(cx) + 5, Math.floor(cy + i), 197);
    }
    return;
  }
  const capRows = axis === "-x" ? 8 : 5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < capRows) tile.set(x, y, Ramp(x, y, LEATHER, 160 - y * 8));
      else if (y === capRows) tile.set(x, y, 82);
      else tile.set(x, y, Ramp(x, y, SKIN_TONE[2], 24 + (x * 5 >> 1)));
    }
  }
  if (axis === "+x") {
    tile.set(w >> 1, h - 6, SKIN_TONE[1]);
    tile.set((w >> 1) - 1, h - 6, SKIN_TONE[1]);
    tile.fill((w >> 1) - 2, h - 3, 5, 1, SKIN_TONE[0]);
    tile.set((w >> 1) - 3, h - 4, SKIN_TONE[0]);
    tile.set((w >> 1) + 3, h - 4, SKIN_TONE[0]);
  } else if (axis === "+y" || axis === "-y") {
    tile.fill(0, capRows + 1, w, 1, 83);
    tile.fill((w >> 1) - 1, capRows + 3, 3, 3, SKIN_TONE[1]);
  }
}
function PaintGoggles(tile, axis) {
  const { width: w, height: h } = tile;
  tile.rect(0, 0, w, h, 84);
  if (axis !== "+x") return;
  for (const cx of [w * .28, w * .72]) {
    tile.shape(
      (x, y) => inCircle(x, y, cx, h / 2, h / 2 - .4),
      (_x, y) => y < h / 2 - 1 ? 209 : 212,
    );
    tile.set(Math.floor(cx) - 1, 1, 15);
    tile.set(Math.floor(cx), 1, 12);
  }
}
function PaintWing(tile) {
  const { width: w, height: h } = tile;
  tile.rect(0, 0, w, h, 10);
  if (w < 6 || h < 6) return;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = 15 - (x >> 1 & 3) * 2;
      if (y > h - 5) c -= (y - h + 5) * 2;
      if ((x & 1) === 1 && y > h >> 1) c -= 1;
      tile.set(x, y, c);
    }
  }
  tile.fill(0, 0, w, 1, 9);
}
const PAINTERS = {
  leg: PaintLeg,
  torso: PaintTorso,
  arm: PaintArm,
  head: PaintHead,
  goggles: PaintGoggles,
  wing: PaintWing,
};
/**
 * The model's mesh and skin, built once: tiles laid out by planar projection
 * from the stand pose, each vertex's skin coordinates and light normal, the
 * triangles. Returns { skin, verts: [{ s, t, normal, box, corner }],
 * tris: [[a, b, c]] } and the frames' positions are Frame_Positions.
 */
function BuildMesh() {
  const skin = new Image(128, 96, OUTLINE);
  const verts = [];
  const tris = [];
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  for (const [boxIndex, box] of BOXES.entries()) {
    const corners = Corners(box, 0);
    const [, a, b, c] = box.stand;
    if (
      a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) +
          a[2] * (b[0] * c[1] - b[1] * c[0]) <= 0
    ) throw new Error("PlayerMdl: box " + boxIndex + " is mirrored");
    if (box.air !== void 0) {
      const [, a1, b1, c1] = box.air;
      if (
        a1[0] * (b1[1] * c1[2] - b1[2] * c1[1]) +
            a1[1] * (b1[2] * c1[0] - b1[0] * c1[2]) +
            a1[2] * (b1[0] * c1[1] - b1[1] * c1[0]) <= 0
      ) throw new Error("PlayerMdl: box " + boxIndex + " turns inside out");
    }
    for (const face of FACES) {
      const n = FaceNormal(corners, face);
      const axis = FaceAxis(n);
      const uv = face.map((i) => Project(axis, corners[i]));
      let umin = 1e9;
      let vmin = 1e9;
      let umax = -1e9;
      let vmax = -1e9;
      for (const [u, v] of uv) {
        umin = Math.min(umin, u);
        vmin = Math.min(vmin, v);
        umax = Math.max(umax, u);
        vmax = Math.max(vmax, v);
      }
      const w = Math.max(2, Math.ceil(umax - umin));
      const h = Math.max(2, Math.ceil(vmax - vmin));
      if (cursorX + w > 128) {
        cursorX = 0;
        cursorY += rowHeight + 1;
        rowHeight = 0;
      }
      if (cursorY + h > 96) {
        throw new Error("PlayerMdl: the tiles don't fit the skin");
      }
      const tile = new Image(w, h, OUTLINE);
      PAINTERS[box.part](tile, axis);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          skin.set(cursorX + x, cursorY + y, tile.get(x, y));
        }
      }
      const normal = Mdl_NormalIndex(n[0], n[1], n[2]);
      const first = verts.length;
      for (const [k, i] of face.entries()) {
        const [u, v] = uv[k];
        const s = cursorX +
          Math.round((u - umin) / (umax - umin || 1) * (w - 1));
        const t = cursorY +
          Math.round((v - vmin) / (vmax - vmin || 1) * (h - 1));
        verts.push({
          s,
          t,
          normal,
          box: boxIndex,
          corner: i,
        });
      }
      tris.push([
        first,
        first + 3,
        first + 2,
      ], [
        first,
        first + 2,
        first + 1,
      ]);
      cursorX += w + 1;
      if (h > rowHeight) rowHeight = h;
    }
  }
  return {
    skin,
    verts,
    tris,
  };
}
/** The positions of every vertex in a frame: [x, y, z] in model units */
function FramePositions(mesh, frame) {
  const cache = BOXES.map((box) => Corners(box, frame));
  return mesh.verts.map((v) => cache[v.box][v.corner]);
}
/** Builds progs/player.mdl, with the frames of PLAYER_MDL_FRAMES */
function PlayerMdl_Build() {
  const mesh = BuildMesh();
  return Mdl_Write({
    skin: mesh.skin,
    verts: mesh.verts,
    tris: mesh.tris,
    frames: PLAYER_MDL_FRAMES.map((name, frame) => ({
      name,
      positions: FramePositions(mesh, frame),
    })),
    scale: SCALE,
    origin: SCALE_ORIGIN,
    radius: BOUNDING_RADIUS,
    eye: [
      0,
      0,
      22,
    ],
  });
}
/** Clip rate of every sound in the base */
const WAV_RATE = 11025;
/**
 * samples: Uint8Array of unsigned 8-bit mono samples; loopstart: the sample
 * the sound loops back to, or -1 for a sound that plays once. Returns the
 * file's bytes.
 */
function Wav_Write(samples, loopstart = -1, rate = WAV_RATE) {
  if (Number.isInteger(loopstart) === false || loopstart < -1) {
    throw new Error("Wav_Write: bad loop start " + loopstart);
  }
  if (loopstart >= samples.length) {
    throw new Error("Wav_Write: loop start is past the end");
  }
  const cue = loopstart >= 0;
  const total = 36 + (cue ? 36 : 0) + 8 + samples.length + (samples.length & 1);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let p = 0;
  const tag = (s) => {
    for (let i = 0; i < 4; i++) out[p++] = s.charCodeAt(i);
  };
  const u32 = (v) => {
    view.setUint32(p, v, true);
    p += 4;
  };
  const u16 = (v) => {
    view.setUint16(p, v, true);
    p += 2;
  };
  tag("RIFF");
  u32(total - 8);
  tag("WAVE");
  tag("fmt ");
  u32(16);
  u16(1);
  u16(1);
  u32(rate);
  u32(rate);
  u16(1);
  u16(8);
  if (cue) {
    tag("cue ");
    u32(28);
    u32(1);
    u32(1);
    u32(loopstart);
    tag("data");
    u32(0);
    u32(0);
    u32(loopstart);
  }
  tag("data");
  u32(samples.length);
  out.set(samples, p);
  return out;
}
const TWO_PI = 6.283185307179586;
/**
 * The sine of a phase measured in cycles (1 is a full turn), for any real
 * phase: a parabola, corrected so that it is within 0.1% of the sine.
 */
function Synth_Sine(cycles) {
  const t = cycles - Math.floor(cycles);
  let y;
  if (t < .5) y = 16 * t * (.5 - t);
  else {
    const u = t - .5;
    y = -16 * u * (.5 - u);
  }
  const a = y < 0 ? -y : y;
  return .775 * y + .225 * y * a;
}
/** One sample of a waveform at phase ph (cycles, 0 to 1 within a turn) */
function wave(kind, ph, duty) {
  switch (kind) {
    case "sine":
      return Synth_Sine(ph);
    case "triangle":
      return ph < .5 ? 4 * ph - 1 : 3 - 4 * ph;
    case "square":
      return ph < duty ? 1 : -1;
    default:
      return 2 * ph - 1;
  }
}
const WAVES = [
  "sine",
  "triangle",
  "square",
  "saw",
  "noise",
];
function fail(name, message) {
  throw new Error("Synth: " + name + ": " + message);
}
function number(name, what, v, fallback) {
  if (v === void 0) return fallback;
  if (typeof v !== "number" || Number.isFinite(v) === false) {
    fail(name, what + " must be a number");
  }
  return v;
}
/** A number, or a [from, to] pair, as { from, to } (to is from for a number) */
function range(name, what, v, loop) {
  if (typeof v === "number") {
    return {
      from: v,
      to: v,
    };
  }
  if (
    Array.isArray(v) && v.length === 2 && typeof v[0] === "number" &&
    typeof v[1] === "number"
  ) {
    if (loop) fail(name, what + " can't sweep in a loop");
    return {
      from: v[0],
      to: v[1],
    };
  }
  return fail(name, what + " must be a number or [from, to]");
}
/** Whole cycles per clip nearest to rate Hz (at least one), as Hz */
function snap(rate, duration) {
  return Math.max(1, Math.round(rate * duration)) / duration;
}
/** The level of an envelope's points at u (0 to 1) */
function envelope(points, u) {
  const last = points.length - 1;
  if (u <= points[0][0]) return points[0][1];
  if (u >= points[last][0]) return points[last][1];
  for (let i = 1; i <= last; i++) {
    const t1 = points[i][0];
    if (u <= t1) {
      const t0 = points[i - 1][0];
      const f = t1 > t0 ? (u - t0) / (t1 - t0) : 1;
      return points[i - 1][1] + (points[i][1] - points[i - 1][1]) * f;
    }
  }
  return points[last][1];
}
/** Renders one layer into mix (Float64Array), adding to it */
function Layer_Render(name, layer, mix, clip) {
  const rate = WAV_RATE;
  const loop = clip.loop === true;
  const duration = clip.duration;
  const kind = layer.wave;
  if (WAVES.includes(kind) === false) fail(name, "unknown wave " + kind);
  const start = number(name, "start", layer.start, 0);
  const length = number(name, "length", layer.length, duration - start);
  if (loop && (start !== 0 || length !== duration)) {
    fail(name, "a layer of a loop spans the whole clip");
  }
  if (start < 0 || length <= 0 || start + length > duration + 1e-9) {
    fail(name, "a layer must lie within the clip");
  }
  const first = Math.round(start * rate);
  const count = Math.min(Math.round(length * rate), mix.length - first);
  const gain = number(name, "gain", layer.gain, 1);
  const duty = number(name, "duty", layer.duty, .5);
  const seed = number(name, "seed", layer.seed, 0);
  let freq = {
    from: 0,
    to: 0,
  };
  if (kind !== "noise") {
    freq = range(name, "freq", layer.freq, loop);
    if (loop) {
      const f = snap(freq.from, duration);
      freq = {
        from: f,
        to: f,
      };
    }
  }
  const fast = layer.sweep === "fast";
  const points = layer.env === void 0 ? [[0, 1], [1, 1]] : layer.env;
  if (
    Array.isArray(points) === false || points.length < 2 ||
    points.some((p) =>
      Array.isArray(p) === false || p.length !== 2 ||
      typeof p[0] !== "number" || typeof p[1] !== "number"
    )
  ) fail(name, "env must be a list of [t, level] pairs");
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] < points[i - 1][0]) fail(name, "env times must rise");
  }
  const curve = number(name, "curve", layer.curve, 1);
  if (curve !== 1 && curve !== 2 && curve !== 3) {
    fail(name, "curve must be 1, 2 or 3");
  }
  const lp = layer.lowpass === void 0 ?
    null :
    range(name, "lowpass", layer.lowpass, loop);
  const hp = layer.highpass === void 0 ?
    null :
    range(name, "highpass", layer.highpass, loop);
  let tremRate = 0, tremDepth = 0, tremPhase = 0;
  if (layer.tremolo !== void 0) {
    tremRate = number(name, "tremolo.rate", layer.tremolo.rate, 0);
    tremDepth = number(name, "tremolo.depth", layer.tremolo.depth, 0);
    tremPhase = number(name, "tremolo.phase", layer.tremolo.phase, 0);
    if (loop) tremRate = snap(tremRate, duration);
  }
  let vibRate = 0, vibDepth = 0;
  if (layer.vibrato !== void 0) {
    vibRate = number(name, "vibrato.rate", layer.vibrato.rate, 0);
    vibDepth = number(name, "vibrato.depth", layer.vibrato.depth, 0);
    if (loop) vibRate = snap(vibRate, duration);
  }
  const passes = loop ? 2 : 1;
  let phase = 0;
  let lpState = 0;
  let hpState = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const u = count > 1 ? i / (count - 1) : 0;
      const t = i / rate;
      let v;
      if (kind === "noise") {
        v = Hash2(i, 0, seed + 977 * (clip.layerIndex + 1)) / 0x80000000 - 1;
      } else {
        const s = fast ? 1 - (1 - u) * (1 - u) : u;
        let f = freq.from + (freq.to - freq.from) * s;
        if (vibDepth !== 0) f += vibDepth * Synth_Sine(vibRate * t);
        phase += f / rate;
        phase -= Math.floor(phase);
        v = wave(kind, phase, duty);
      }
      if (lp !== null) {
        const k = TWO_PI * (lp.from + (lp.to - lp.from) * u) / rate;
        lpState += k / (1 + k) * (v - lpState);
        v = lpState;
      }
      if (hp !== null) {
        const k = TWO_PI * (hp.from + (hp.to - hp.from) * u) / rate;
        hpState += k / (1 + k) * (v - hpState);
        v -= hpState;
      }
      if (pass < passes - 1) continue;
      let level = envelope(points, u);
      if (curve === 2) level *= level;
      else if (curve === 3) level *= level * level;
      if (tremDepth !== 0) {
        level *= 1 -
          tremDepth * (.5 - .5 * Synth_Sine(tremRate * t + tremPhase));
      }
      mix[first + i] += gain * level * v;
    }
  }
}
/**
 * clip: a description as above. Returns { samples, loopstart }: a Uint8Array
 * of unsigned 8-bit samples at WAV_RATE and the sample the sound loops back to
 * (0 for a loop, -1 for a sound that plays once).
 */
function Synth_Render(name, clip) {
  const duration = number(name, "duration", clip.duration, void 0);
  if (duration === void 0 || duration <= 0 || duration > 10) {
    fail(name, "duration must be 0 to 10 seconds");
  }
  if (Array.isArray(clip.layers) === false || clip.layers.length === 0) {
    fail(name, "a clip needs layers");
  }
  const loop = clip.loop === true;
  const n = Math.round(duration * WAV_RATE);
  const mix = new Float64Array(n);
  for (let i = 0; i < clip.layers.length; i++) {
    Layer_Render(name, clip.layers[i], mix, {
      loop,
      duration,
      layerIndex: i,
    });
  }
  if (clip.echo !== void 0) {
    if (loop) fail(name, "a loop has no echo");
    const delay = Math.round(
      number(name, "echo.delay", clip.echo.delay, .05) * WAV_RATE,
    );
    const gain = number(name, "echo.gain", clip.echo.gain, .4);
    const times = number(name, "echo.count", clip.echo.count, 2);
    if (delay < 1) fail(name, "echo.delay is too short");
    const dry = Float64Array.from(mix);
    for (let r = 1; r <= times; r++) {
      let g = 1;
      for (let k = 0; k < r; k++) g *= gain;
      for (let i = r * delay; i < n; i++) mix[i] += g * dry[i - r * delay];
    }
  }
  if (loop === false) {
    const fade = Math.min(n, Math.round(.004 * WAV_RATE));
    for (let i = 0; i < fade; i++) mix[n - 1 - i] *= i / fade;
  }
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = mix[i] < 0 ? -mix[i] : mix[i];
    if (a > max) max = a;
  }
  const peak = number(name, "peak", clip.peak, .9);
  if (peak <= 0 || peak > 1) fail(name, "peak must be above 0 and at most 1");
  const scale = max > 0 ? peak / max : 0;
  const samples = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    samples[i] = Math.max(
      0,
      Math.min(255, Math.round(128 + 127 * mix[i] * scale)),
    );
  }
  return {
    samples,
    loopstart: loop ? 0 : -1,
  };
}
/**
 * The sounds of the pak. The engine and the Quake game module name these
 * outside the game's own progs (docs/wiki/base-content.md): the
 * console's chat sound (`console.ts`), the two ambient loops (`sInit`), the
 * menu sounds (`menu.ts`) and the temporary entities' (`clInitTEnts`).
 * The base's own progs (content/base/qc/) play those in items/ and movers/.
 */
const BASE_SOUND_NAMES = [
  "sound/ambience/rain1.wav",
  "sound/ambience/thunder1.wav",
  "sound/ambience/water1.wav",
  "sound/ambience/wind2.wav",
  "sound/hknight/hit.wav",
  "sound/misc/menu1.wav",
  "sound/misc/menu2.wav",
  "sound/misc/menu3.wav",
  "sound/misc/talk.wav",
  "sound/items/pickup.wav",
  "sound/movers/button.wav",
  "sound/movers/move.wav",
  "sound/movers/stop.wav",
  "sound/weapons/r_exp3.wav",
  "sound/weapons/ric1.wav",
  "sound/weapons/ric2.wav",
  "sound/weapons/ric3.wav",
  "sound/weapons/tink1.wav",
  "sound/wizard/hit.wav",
];
/** The sound sources a name in the pak is built from, by path under content/base/ */
function Sound_SourceName(wavName) {
  return wavName.replace(/\.wav$/, ".json");
}
/** True for a path under content/base/ that is a sound description */
function Sound_IsSource(name) {
  return /^sound\/[a-z0-9_]+(\/[a-z0-9_]+)*\.json$/.test(name);
}
/**
 * sources: the Map Base_Build takes. Returns an array of { name, data }, the
 * WAV files of BASE_SOUND_NAMES, in that order. Throws on a missing or
 * malformed description.
 */
function Sound_Build(sources) {
  const out = [];
  for (const name of BASE_SOUND_NAMES) {
    const src = Sound_SourceName(name);
    const bytes = sources.get(src);
    if (bytes === void 0) throw new Error("Sound_Build: missing " + src);
    let clip;
    try {
      clip = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      throw new Error("Sound_Build: " + src + ": " + e.message);
    }
    const rendered = Synth_Render(src, clip);
    out.push({
      name,
      data: Wav_Write(rendered.samples, rendered.loopstart),
    });
  }
  return out;
}
/**
 * The files copied from content/base/ unchanged, by name in the pak (the same path
 * under content/base/). Anything else in content/base/ is a mistake the build refuses, so a
 * stray file can't slip into the pak.
 */
const BASE_COPIED_FILES = [
  "gfx/palette.lmp",
  "particles/weather.cfg",
  "quake.rc",
  ...BASE_COMPILED_MAP,
];
/** The committed, compiled QuakeC, under content/base/ */
const BASE_PROGS_SOURCE = "qc/progs.dat";
/** The committed, compiled client QuakeC, under content/base/ */
const BASE_CSPROGS_SOURCE = "csqc/csprogs.dat";
/**
 * sources: the Map Base_ReadSources returns. Returns the committed progs.dat's
 * bytes; throws when it is missing.
 */
function Base_Progs(sources) {
  const progs = sources.get(BASE_PROGS_SOURCE);
  if (progs === void 0) {
    throw new Error("Base_Progs: missing qc/progs.dat (deno task base-qc)");
  }
  return progs;
}
/**
 * The file that names the game module the base plays with, Icaro's own
 * (src/games/icaro/), and says the base is not id's data (GAME_MODULE_FILE in
 * src/fs/game_files.ts, which content/base/tests/build_test.js checks against this). A game
 * directory on the base gets the same module unless its own pak has the file.
 */
const BASE_MODULE_FILE = "icaro-module.txt";
/**
 * The sources a generator reads, which are not in the pak themselves: the
 * console font's glyphs (content/base/gen/glyphs.js), from which conchars and the
 * text on conback are built. Like BASE_COPIED_FILES, each must exist and
 * nothing else may.
 */
const BASE_GENERATOR_SOURCES = ["fonts/small.glyphs"];
/**
 * sources: a Map from path under content/base/ (forward slashes) to Uint8Array.
 * Returns the pak's bytes: BASE_COPIED_FILES as they are, gfx/colormap.lmp
 * generated from the palette, the models (PlayerMdl_Build, PickupMdl_Build), the 2D art
 * (Gfx_Build): gfx.wad and the loose gfx/*.lmp files, the sounds
 * (Sound_Build): one sound/<name>.wav for each content/base/sound/<name>.json, the
 * maps: start as it was compiled, and (Map_Build) one maps/<name>.bsp for each
 * content/base/maps/<name>.json,
 * csprogs.dat and BASE_MODULE_FILE. progs: the compiled QuakeC (Base_Progs) as a Uint8Array,
 * packed as progs.dat; null leaves it out, which the art, sound and map tests
 * do. Throws when a source is missing or unexpected, or the pak is
 * over BASE_PAK_BUDGET.
 */
function Base_Build(sources, progs = null) {
  for (const name of sources.keys()) {
    if (
      BASE_COPIED_FILES.includes(name) === false &&
      BASE_GENERATOR_SOURCES.includes(name) === false &&
      BASE_MAP_EDITING.includes(name) === false &&
      name.startsWith("qc/") === false && name.startsWith("csqc/") === false &&
      name.startsWith("engine/") === false &&
      (Sound_IsSource(name) === false ||
        BASE_SOUND_NAMES.some((w) => Sound_SourceName(w) === name) === false) &&
      (Map_IsSource(name) === false ||
        BASE_ROOM_NAMES.some((m) => Map_SourceName(m) === name) === false)
    ) throw new Error("Base_Build: unexpected source " + name);
  }
  for (const name of [...BASE_GENERATOR_SOURCES, BASE_CSPROGS_SOURCE]) {
    if (sources.has(name) === false) {
      throw new Error("Base_Build: missing " + name);
    }
  }
  const entries = [];
  for (const name of BASE_COPIED_FILES) {
    const data = sources.get(name);
    if (data === void 0) throw new Error("Base_Build: missing " + name);
    entries.push({
      name,
      data,
    });
  }
  const palette = sources.get("gfx/palette.lmp");
  if (palette.byteLength !== 768) {
    throw new Error("Base_Build: gfx/palette.lmp must be 768 bytes");
  }
  entries.push({
    name: "gfx/colormap.lmp",
    data: Colormap_Build(palette),
  });
  const gfx = Gfx_Build(
    new TextDecoder().decode(sources.get("fonts/small.glyphs")),
    palette,
  );
  entries.push({
    name: "gfx.wad",
    data: gfx.wad,
  });
  for (const lmp of gfx.lmps) entries.push(lmp);
  entries.push({
    name: PLAYER_MDL_NAME,
    data: PlayerMdl_Build(),
  });
  entries.push({
    name: PICKUP_MDL_NAME,
    data: PickupMdl_Build(),
  });
  if (progs !== null) {
    entries.push({
      name: "progs.dat",
      data: progs,
    });
  }
  entries.push({
    name: "csprogs.dat",
    data: sources.get(BASE_CSPROGS_SOURCE),
  });
  entries.push({
    name: BASE_MODULE_FILE,
    data: new TextEncoder().encode("icaro\n"),
  });
  for (const wav of Sound_Build(sources)) entries.push(wav);
  for (const bsp of Map_Build(sources)) entries.push(bsp);
  const pak = Pak_Write(entries);
  if (pak.byteLength > 2097152) {
    throw new Error(
      "Base_Build: " + pak.byteLength +
        " bytes is over the 2097152-byte budget",
    );
  }
  return pak;
}
/** The folders of content/base/ that hold its code, not content. */
const BASE_CODE_DIRS = ["gen", "tests"];
/**
 * path: a file or folder under content/base/ (forward slashes). False for the
 * generators, their tests, and dot files (.DS_Store and the like).
 */
function Base_IsSource(path) {
  const parts = path.split("/");
  return BASE_CODE_DIRS.includes(parts[0]) === false &&
    parts.some((part) => part.startsWith(".")) === false;
}
/**
 * dir: the content/base/ folder. Returns a Map from each source's path under it
 * (forward slashes) to its bytes: the files Base_IsSource accepts.
 */
function Base_ReadSources(dir) {
  const sources = /* @__PURE__ */ new Map();
  const walk = (rel) => {
    const entries = readdirSync(join(dir, rel), { withFileTypes: true });
    for (const entry of entries) {
      const path = rel === "" ? entry.name : rel + "/" + entry.name;
      if (Base_IsSource(path) === false) continue;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        sources.set(path, new Uint8Array(readFileSync(join(dir, path))));
      }
    }
  };
  walk("");
  return sources;
}
/** The base pak from content/base/'s sources, with the committed progs.dat */
function buildBase(sources) {
  return Base_Build(sources, Base_Progs(sources));
}
/**
 * baseDir: the content/base/ folder; make: builds the pak's bytes from its sources
 * (default: the base pak). Returns { get, invalidate }: get() resolves to the
 * pak's bytes, building once for any number of
 * callers; invalidate() makes the next get() build again. A failed build is not
 * kept.
 */
function Base_DevPak(baseDir, make = buildBase) {
  let pending = null;
  const build = () =>
    new Promise((resolve) => {
      resolve(make(Base_ReadSources(baseDir)));
    });
  return {
    get() {
      if (pending === null) {
        const made = build();
        made.catch(() => {
          if (pending === made) pending = null;
        });
        pending = made;
      }
      return pending;
    },
    invalidate() {
      pending = null;
    },
  };
}
const LUMP_ENTITIES = 0;
const LUMP_PLANES = 1;
const LUMP_TEXTURES = 2;
const LUMP_VERTEXES = 3;
const LUMP_NODES = 5;
const LUMP_TEXINFO = 6;
const LUMP_FACES = 7;
const LUMP_LIGHTING = 8;
const LUMP_EDGES = 12;
const LUMP_SURFEDGES = 13;
const LUMP_MODELS = 14;
const FAR = 8192;
/**
 * How bright each light style is drawn, the others being dark: the lamps, and
 * the sun at its height (content/base/qc/sky.qc, STYLE_NOON)
 */
const STYLES = /* @__PURE__ */ new Map([[0, 1], [20, 2]]);
const NO_STYLE = 255;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** bytes: a .bsp. Returns what Bsp_View reads of it. */
function Bsp_Parse(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getInt32(0, true) !== 29) throw new Error("Bsp_Parse: not a BSP29");
  const lump = (
    n,
  ) => [view.getInt32(4 + n * 8, true), view.getInt32(8 + n * 8, true)];
  const rows = (n, size, read) => {
    const [start, length] = lump(n);
    return Array.from({ length: length / size }, (_, i) => {
      return read(start + i * size);
    });
  };
  const i16 = (p) => view.getInt16(p, true);
  const u16 = (p) => view.getUint16(p, true);
  const i32 = (p) => view.getInt32(p, true);
  const floats = (p, n) =>
    Array.from({ length: n }, (_, i) => view.getFloat32(p + i * 4, true));
  const planes = rows(LUMP_PLANES, 20, (p) => ({
    normal: floats(p, 3),
    dist: view.getFloat32(p + 12, true),
  }));
  const vertexes = rows(LUMP_VERTEXES, 12, (p) => floats(p, 3));
  const edges = rows(LUMP_EDGES, 4, (p) => [u16(p), u16(p + 2)]);
  const points = rows(LUMP_SURFEDGES, 4, (p) => {
    const e = i32(p);
    return vertexes[e < 0 ? edges[-e][1] : edges[e][0]];
  });
  const [textureLump] = lump(LUMP_TEXTURES);
  const textures = Array.from({ length: i32(textureLump) }, (_, i) => {
    const p = textureLump + i32(textureLump + 4 + i * 4);
    const name =
      new TextDecoder().decode(bytes.subarray(p, p + 16)).split("\0")[0];
    const width = i32(p + 16);
    const height = i32(p + 20);
    return {
      name,
      width,
      height,
      mips: [
        0,
        1,
        2,
        3,
      ].map((level) => {
        const start = p + i32(p + 24 + level * 4);
        return bytes.subarray(start, start + (width * height >> level * 2));
      }),
    };
  });
  const texinfo = rows(LUMP_TEXINFO, 40, (p) => ({
    s: floats(p, 4),
    t: floats(p + 16, 4),
    texture: textures[i32(p + 32)],
  }));
  const [lighting, lightingLength] = lump(LUMP_LIGHTING);
  const faces = rows(LUMP_FACES, 20, (p) => {
    const plane = planes[i16(p)];
    const back = i16(p + 2) !== 0;
    const first = i32(p + 4);
    const face = {
      normal: back ? plane.normal.map((v) => -v) : plane.normal,
      points: points.slice(first, first + i16(p + 8)),
      info: texinfo[i16(p + 10)],
      light: null,
    };
    const offset = i32(p + 16);
    if (offset >= 0 && offset < lightingLength) {
      const size = [face.info.s, face.info.t].map((vec) => {
        const at = face.points.map((v) => Math.fround(dot(v, vec) + vec[3]));
        const min = Math.floor(Math.min(...at) / 16);
        return {
          min,
          samples: Math.ceil(Math.max(...at) / 16) - min + 1,
        };
      });
      const samples = size[0].samples * size[1].samples;
      const data = new Float64Array(samples);
      for (let i = 0; i < 4 && bytes[p + 12 + i] !== NO_STYLE; i++) {
        const bright = STYLES.get(bytes[p + 12 + i]) ?? 0;
        const start = lighting + offset + i * samples;
        for (let j = 0; j < samples; j++) {
          data[j] = Math.min(255, data[j] + bytes[start + j] * bright);
        }
      }
      face.light = {
        size,
        data,
      };
    }
    return face;
  });
  const nodes = rows(LUMP_NODES, 24, (p) => ({
    plane: planes[i32(p)],
    children: [i16(p + 4), i16(p + 6)],
    faces: faces.slice(u16(p + 20), u16(p + 20) + u16(p + 22)),
  }));
  const heads = rows(LUMP_MODELS, 64, (p) => i32(p + 36));
  const [entities, entitiesLength] = lump(LUMP_ENTITIES);
  const drawn = [heads[0]];
  const text = new TextDecoder().decode(
    bytes.subarray(entities, entities + entitiesLength),
  );
  for (const entity of text.split("}")) {
    const model = entity.match(/"model" "\*(\d+)"/);
    if (model !== null && entity.includes('"func_')) {
      drawn.push(heads[Number(model[1])]);
    }
  }
  return {
    nodes,
    drawn,
  };
}
function faceHolds(face, at) {
  if (face.points.length < 3) return false;
  const [nx, ny, nz] = face.normal;
  let a = face.points[face.points.length - 1];
  for (const b of face.points) {
    const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
    const px = at[0] - a[0], py = at[1] - a[1], pz = at[2] - a[2];
    if (
      (ey * pz - ez * py) * nx + (ez * px - ex * pz) * ny +
          (ex * py - ey * px) * nz > .01
    ) return false;
    a = b;
  }
  return true;
}
function trace(nodes, n, eye, dir, t0, t1) {
  if (n < 0) return null;
  const { plane, children, faces } = nodes[n];
  const d = dot(eye, plane.normal) - plane.dist;
  const slope = dot(dir, plane.normal);
  const near = d + slope * t0 < 0 ? 1 : 0;
  const t = slope === 0 ? -1 : -d / slope;
  if (t <= t0 || t >= t1) return trace(nodes, children[near], eye, dir, t0, t1);
  const hit = trace(nodes, children[near], eye, dir, t0, t);
  if (hit !== null) return hit;
  const at = [
    0,
    1,
    2,
  ].map((k) => eye[k] + dir[k] * t);
  for (const face of faces) {
    if (dot(face.normal, dir) < 0 && faceHolds(face, at)) {
      return {
        t,
        face,
        at,
      };
    }
  }
  return trace(nodes, children[1 - near], eye, dir, t, t1);
}
function lightAt(light, s, t) {
  const [across, down] = light.size;
  const clamp = (v, size) => Math.max(0, Math.min(size.samples - 1, v));
  const x = clamp(s / 16 - across.min, across);
  const y = clamp(t / 16 - down.min, down);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = clamp(x0 + 1, across), y1 = clamp(y0 + 1, down);
  const sample = (sx, sy) => light.data[sy * across.samples + sx];
  const top = sample(x0, y0) * (x0 + 1 - x) + sample(x1, y0) * (x - x0);
  const low = sample(x0, y1) * (x0 + 1 - x) + sample(x1, y1) * (x - x0);
  return Math.floor(top * (y0 + 1 - y) + low * (y - y0));
}
const wrap = (v, size) => (Math.floor(v) % size + size) % size;
function skyAt(texture, dir) {
  const high = Math.max(dir[2], .05);
  const s = wrap(dir[0] / high * 48, 128);
  const t = wrap(dir[1] / high * 48, 128);
  const near = texture.mips[0][t * 256 + s];
  return near !== 0 ? near : texture.mips[0][t * 256 + s + 128];
}
/**
 * The view as palette indices. map: Bsp_Parse's. eye: the origin; forward,
 * right and up: unit vectors at right angles. focal: the focal length in pixels.
 */
function Bsp_View(
  map,
  colormap,
  { width, height, focal, eye, forward, right, up },
) {
  const out = new Uint8Array(width * height);
  for (let py = 0; py < height; py++) {
    const b = (height / 2 - py - .5) / focal;
    for (let px = 0; px < width; px++) {
      const a = (px + .5 - width / 2) / focal;
      const dir = [
        0,
        1,
        2,
      ].map((k) => forward[k] + right[k] * a + up[k] * b);
      let hit = null;
      for (const head of map.drawn) {
        const end = hit === null ? FAR : hit.t;
        hit = trace(map.nodes, head, eye, dir, 0, end) ?? hit;
      }
      if (hit === null) continue;
      const { face: { info, light }, at, t: depth } = hit;
      const { name, width: w, height: h, mips } = info.texture;
      if (name.startsWith("sky")) {
        out[py * width + px] = skyAt(info.texture, dir);
        continue;
      }
      const s = dot(at, info.s) + info.s[3];
      const t = dot(at, info.t) + info.t[3];
      const units = depth / focal;
      const level = units > 4 ? 3 : units > 2 ? 2 : units > 1 ? 1 : 0;
      const c = mips[level][
        (wrap(t, h) >> level) * (w >> level) + (wrap(s, w) >> level)
      ];
      const lit = light === null ? 0 : lightAt(light, s, t) * 3 >> 3;
      const row = name.startsWith("*") ? 31 : Math.max(0, 63 - lit);
      out[py * width + px] = colormap[row * 256 + c];
    }
  }
  return out;
}
/** Font units to a glyph pixel: a text size of 8 px draws each as one pixel */
const UNIT = 8;
const EM = 64;
const ASCENT = 56;
const DESCENT = UNIT;
/** An empty glyph's width in pixels, as the menu spaces its words */
const SPACE = 4;
const FIRST = 32;
const LAST = 126;
const ELLIPSIS = 8230;
/** Big-endian bytes, as the font's tables hold numbers */
var Table = class {
  constructor() {
    this.bytes = [];
  }
  u8(...values) {
    for (const v of values) this.bytes.push(v & 255);
    return this;
  }
  u16(...values) {
    for (const v of values) this.u8(v >> 8, v);
    return this;
  }
  u32(...values) {
    for (const v of values) this.u16(v >>> 16, v);
    return this;
  }
  text(s) {
    for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i));
    return this;
  }
  /** Zeros up to a multiple of n bytes */
  pad(n) {
    while (this.bytes.length % n !== 0) this.u8(0);
    return this;
  }
};
/**
 * A glyph's rectangles, [ left, top, right, bottom ] in pixels from the left of
 * its ink: each run of pixels in a row, as far down as the rows below repeat it.
 */
function rectangles(bits, left) {
  const open = /* @__PURE__ */ new Map();
  const out = [];
  for (let y = 0; y < 8; y++) {
    const runs = /* @__PURE__ */ new Set();
    for (let x = 0; x < 8; x++) {
      if (bits[y * 8 + x] !== 1) continue;
      const from = x;
      while (x < 8 && bits[y * 8 + x] === 1) x++;
      const key = from * 16 + x;
      runs.add(key);
      const above = open.get(key);
      if (above !== void 0) {
        above[3] = y + 1;
        continue;
      }
      const rect = [
        from - left,
        y,
        x - left,
        y + 1,
      ];
      open.set(key, rect);
      out.push(rect);
    }
    for (const key of [...open.keys()]) {
      if (runs.has(key) === false) open.delete(key);
    }
  }
  return out;
}
/** The glyph's ink, [ first column, columns ], or null for none */
function ink(bits) {
  let left = 8;
  let right = -1;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== 1) continue;
    left = Math.min(left, i % 8);
    right = Math.max(right, i % 8);
  }
  return right === -1 ? null : [left, right - left + 1];
}
function outline(rects) {
  const table = new Table();
  if (rects.length === 0) return table;
  const up = (y) => ASCENT - y * UNIT;
  table.u16(
    rects.length,
    0,
    up(Math.max(...rects.map((r) => r[3]))),
    Math.max(...rects.map((r) => r[2])) * UNIT,
    up(Math.min(...rects.map((r) => r[1]))),
  );
  rects.forEach((_, i) => table.u16(i * 4 + 3));
  table.u16(0);
  const xs = [];
  const ys = [];
  const flags = [];
  let px = 0;
  let py = 0;
  for (const [l, t, r, b] of rects) {
    for (
      const [x, y] of [
        [l, b],
        [l, t],
        [r, t],
        [r, b],
      ]
    ) {
      const dx = x * UNIT - px;
      const dy = up(y) - py;
      px += dx;
      py += dy;
      let flag = 1;
      if (dx === 0) flag |= 16;
      else {
        flag |= 2 | (dx > 0 ? 16 : 0);
        xs.push(Math.abs(dx));
      }
      if (dy === 0) flag |= 32;
      else {
        flag |= 4 | (dy > 0 ? 32 : 0);
        ys.push(Math.abs(dy));
      }
      flags.push(flag);
    }
  }
  return table.u8(...flags, ...xs, ...ys).pad(4);
}
function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum = sum +
        ((bytes[i] << 24 | (bytes[i + 1] ?? 0) << 16 |
          (bytes[i + 2] ?? 0) << 8 | (bytes[i + 3] ?? 0)) >>> 0) >>> 0;
  }
  return sum;
}
function cmapTable(count) {
  const segments = [
    [
      FIRST,
      LAST,
      -31,
    ],
    [
      ELLIPSIS,
      ELLIPSIS,
      count - 1 - ELLIPSIS,
    ],
    [
      65535,
      65535,
      1,
    ],
  ];
  const n = segments.length;
  return new Table().u16(0, 1, 3, 1).u32(12).u16(
    4,
    16 + n * 8,
    0,
    n * 2,
    4,
    1,
    n * 2 - 4,
  ).u16(...segments.map((s) => s[1]), 0).u16(...segments.map((s) => s[0])).u16(
    ...segments.map((s) => s[2]),
  ).u16(...segments.map(() => 0));
}
function nameTable() {
  const names = [
    [1, "Icaro"],
    [2, "Regular"],
    [4, "Icaro"],
    [6, "Icaro"],
  ];
  const table = new Table().u16(0, names.length, 6 + names.length * 12);
  let at = 0;
  for (const [id, text] of names) {
    table.u16(3, 1, 1033, id, text.length * 2, at);
    at += text.length * 2;
  }
  for (const [, text] of names) {
    for (const c of text) table.u16(c.charCodeAt(0));
  }
  return table;
}
/** The font's tables, in the order of their names */
function tables(glyphText) {
  const source = Glyphs_Parse(glyphText);
  const dot = source.get(46);
  const dots = /* @__PURE__ */ new Uint8Array(64);
  const [dotLeft, dotWidth] = ink(dot);
  for (let i = 0; i < dot.length; i++) {
    if (dot[i] !== 1) continue;
    for (let n = 0; n < 3; n++) dots[i - dotLeft + n * (dotWidth + 1)] = 1;
  }
  const bitmaps = [/* @__PURE__ */ new Uint8Array(64)];
  for (let code = FIRST; code <= LAST; code++) bitmaps.push(source.get(code));
  bitmaps.push(dots);
  const glyf = new Table();
  const loca = new Table().u16(0);
  const hmtx = new Table();
  let points = 0;
  let contours = 0;
  let widest = 0;
  for (const bits of bitmaps) {
    const found = ink(bits);
    const rects = found === null ? [] : rectangles(bits, found[0]);
    contours = Math.max(contours, rects.length);
    points = Math.max(points, rects.length * 4);
    const width = (found === null ? SPACE : found[1] + 1) * UNIT;
    widest = Math.max(widest, width);
    hmtx.u16(width, 0);
    glyf.bytes.push(...outline(rects).bytes);
    loca.u16(glyf.bytes.length / 2);
  }
  const count = bitmaps.length;
  return [
    [
      "OS/2",
      new Table().u16(4, widest, 400, 5, 0).u16(
        EM / 2,
        EM / 2,
        0,
        UNIT,
        EM / 2,
        EM / 2,
        0,
        EM / 2,
      ).u16(UNIT, EM / 2, 0).u8(0, 0, 0, 0, 0, 0, 0, 0, 0, 0).u32(1, 0, 0, 0)
        .text("ICAR").u16(192, FIRST, ELLIPSIS).u16(
          ASCENT,
          -8,
          0,
          ASCENT,
          DESCENT,
        ).u32(1, 0).u16(40, 56, 0, FIRST, 1),
    ],
    ["cmap", cmapTable(count)],
    ["glyf", glyf],
    [
      "head",
      new Table().u32(65536, 65536, 0, 0x5f0f3cf5).u16(11, EM).u32(0, 0, 0, 0)
        .u16(0, -8, widest, ASCENT, 0, 8, 2, 0, 0),
    ],
    [
      "hhea",
      new Table().u32(65536).u16(ASCENT, -8, 0, widest, 0, 0, widest, 1, 0, 0)
        .u16(0, 0, 0, 0, 0, count),
    ],
    ["hmtx", hmtx],
    ["loca", loca],
    [
      "maxp",
      new Table().u32(65536).u16(
        count,
        points,
        contours,
        0,
        0,
        2,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
      ),
    ],
    ["name", nameTable()],
    ["post", new Table().u32(196608, 0).u16(-8, UNIT).u32(0, 0, 0, 0, 0)],
  ].map(([tag, table]) => ({
    tag,
    length: table.bytes.length,
    bytes: new Uint8Array(table.pad(4).bytes),
  }));
}
/**
 * The font as a WOFF file. glyphText: small.glyphs' text, which needs every
 * printable ASCII character.
 */
function WebFont_Build(glyphText) {
  const list = tables(glyphText);
  const n = list.length;
  let entry = 16;
  while (entry * 2 <= n * 16) entry *= 2;
  const directory = new Table().u32(65536).u16(
    n,
    entry,
    Math.clz32(16) - Math.clz32(entry),
    n * 16 - entry,
  );
  let at = 12 + n * 16;
  for (const t of list) {
    t.sum = checksum(t.bytes);
    directory.text(t.tag).u32(t.sum, at, t.length);
    at += t.bytes.length;
  }
  const openTypeSize = at;
  const whole = list.reduce((sum, t) => sum + t.sum, checksum(directory.bytes));
  const head = list.find((t) => t.tag === "head").bytes;
  new DataView(head.buffer).setUint32(8, 0xb1b0afba - whole >>> 0);
  const packed = list.map((t) => {
    const raw = t.bytes.subarray(0, t.length);
    const small = Deflate_Zlib(raw);
    return small.length < raw.length ? small : raw;
  });
  const out = new Table();
  const body = new Table();
  const start = 44 + n * 20;
  list.forEach((t, i) => {
    out.text(t.tag).u32(
      start + body.bytes.length,
      packed[i].length,
      t.length,
      t.sum,
    );
    for (const b of packed[i]) body.bytes.push(b);
    body.pad(4);
  });
  return new Uint8Array(
    new Table().text("wOFF").u32(65536, start + body.bytes.length).u16(n, 0)
      .u32(openTypeSize).u16(1, 0).u32(0, 0, 0, 0, 0).bytes.concat(
        out.bytes,
        body.bytes,
      ),
  );
}
/** The font of the launcher and the Game data page (apps/web/src/page_ui.ts) */
const WEB_FONT = "static/icaro.woff";
/**
 * Where the backdrop is seen from: where Play starts, looking as the player does
 * (along +x), but level with the middle of the door ahead and a little higher.
 */
const CAMERA = {
  eye: [
    352,
    321,
    60,
  ],
  forward: [
    1,
    0,
    0,
  ],
  right: [
    0,
    -1,
    0,
  ],
  up: [
    0,
    0,
    1,
  ],
};
/**
 * The two backdrops, one for each orientation, so that cover crops little:
 * focal is the view's focal length in pixels.
 */
const BACKDROPS = {
  "static/backdrop-wide.png": {
    width: 320,
    height: 200,
    focal: 160,
  },
  "static/backdrop-tall.png": {
    width: 195,
    height: 422,
    focal: 190,
  },
};
/**
 * The backdrop is dimmed to this much of the map's colours, and no colour is
 * brighter than BACKDROP_BRIGHTEST, so the launcher's text on it keeps a contrast
 * of at least 4.5:1.
 */
const BACKDROP_DIM = .36;
const BACKDROP_BRIGHTEST = 58;
/**
 * The icons: the pixel size, and the mark's scale about the middle (the
 * maskable one fits the safe zone).
 */
const ICONS = {
  "static/icon.png": {
    size: 512,
    scale: 1,
  },
  "static/icon-192.png": {
    size: 192,
    scale: 1,
  },
  "static/icon-maskable-512.png": {
    size: 512,
    scale: .85,
  },
  "static/apple-touch-icon.png": {
    size: 180,
    scale: 1,
  },
};
/**
 * The screens that get an iOS launch image, portrait, as [ CSS width, CSS
 * height, device pixel ratio ]. iOS shows one only if it has exactly the
 * screen's size, so index.html links each size and orientation.
 */
const SPLASH_SCREENS = [
  [
    375,
    667,
    2,
  ],
  [
    414,
    736,
    3,
  ],
  [
    375,
    812,
    3,
  ],
  [
    414,
    896,
    2,
  ],
  [
    414,
    896,
    3,
  ],
  [
    390,
    844,
    3,
  ],
  [
    428,
    926,
    3,
  ],
  [
    393,
    852,
    3,
  ],
  [
    430,
    932,
    3,
  ],
  [
    402,
    874,
    3,
  ],
  [
    420,
    912,
    3,
  ],
  [
    440,
    956,
    3,
  ],
  [
    744,
    1133,
    2,
  ],
  [
    768,
    1024,
    2,
  ],
  [
    810,
    1080,
    2,
  ],
  [
    820,
    1180,
    2,
  ],
  [
    834,
    1112,
    2,
  ],
  [
    834,
    1194,
    2,
  ],
  [
    834,
    1210,
    2,
  ],
  [
    1024,
    1366,
    2,
  ],
  [
    1032,
    1376,
    2,
  ],
];
/** The mark's size on a launch image, of the screen's short side */
const SPLASH_FRACTION = .4;
const SPLASH_MARK_MAX = 512;
const SUN_RGB = [
  242,
  165,
  49,
];
const WING_RGB = [
  243,
  236,
  224,
];
/** Samples along each side of a pixel, to smooth the mark's edges */
const SAMPLES = 4;
/** Each launch image's path, size and index.html media query */
function LauncherArt_Splashes() {
  const out = [];
  for (const [cssWidth, cssHeight, ratio] of SPLASH_SCREENS) {
    const short = cssWidth * ratio;
    const long = cssHeight * ratio;
    for (
      const [orientation, width, height] of [[
        "portrait",
        short,
        long,
      ], [
        "landscape",
        long,
        short,
      ]]
    ) {
      out.push({
        path: "static/splash/" + width + "x" + height + ".png",
        width,
        height,
        media: "(device-width: " + cssWidth + "px) and (device-height: " +
          cssHeight + "px) and (-webkit-device-pixel-ratio: " + ratio +
          ") and (orientation: " + orientation + ")",
      });
    }
  }
  return out;
}
/** Every file LauncherArt_Build makes, by its path from the page */
function LauncherArt_Paths() {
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
    {
      ...view,
      ...CAMERA,
    },
  );
}
/**
 * Pixels as palette indices with their own small palette: colorOf(index) gives
 * [ r, g, b ] for each value that pixels holds.
 */
function encode(width, height, pixels, colorOf) {
  const index = /* @__PURE__ */ new Map();
  const out = new Uint8Array(pixels.length);
  const rgb = [];
  for (let i = 0; i < pixels.length; i++) {
    let n = index.get(pixels[i]);
    if (n === void 0) {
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
    const rgb = [
      0,
      1,
      2,
    ].map((k) => palette[c * 3 + k] * BACKDROP_DIM);
    const brightness = (2 * rgb[0] + 5 * rgb[1] + rgb[2]) / 8;
    const dim = Math.min(1, BACKDROP_BRIGHTEST / Math.max(1, brightness));
    return rgb.map((v) => Math.floor(v * dim));
  });
}
function markPixels(size, scale) {
  const out = new Uint16Array(size * size);
  const steps = size * SAMPLES;
  for (let y = 0; y < steps; y++) {
    const my = 256 + ((y + .5) * 512 / steps - 256) / scale;
    for (let x = 0; x < steps; x++) {
      const mx = 256 + ((x + .5) * 512 / steps - 256) / scale;
      let add = 0;
      if (inPolygon(mx, my, MARK_WING) || inPolygon(mx, my, MARK_WING_R)) {
        add = 1;
      } else if (inCircle(mx, my, ...MARK_SUN)) add = 32;
      if (add !== 0) out[(y / SAMPLES | 0) * size + (x / SAMPLES | 0)] += add;
    }
  }
  return out;
}
function markColor(value) {
  const sun = value >> 5;
  const wing = value & 31;
  return [
    0,
    1,
    2,
  ].map((k) => Math.floor((sun * SUN_RGB[k] + wing * WING_RGB[k]) / 16 + .5));
}
function centred(width, height, mark, size) {
  const pixels = new Uint16Array(width * height);
  const left = width - size >> 1;
  const top = height - size >> 1;
  for (let y = 0; y < size; y++) {
    pixels.set(
      mark.subarray(y * size, (y + 1) * size),
      (top + y) * width + left,
    );
  }
  return encode(width, height, pixels, markColor);
}
const splashMarks = /* @__PURE__ */ new Map();
/**
 * The file at path, one of LauncherArt_Paths: a PNG, or the font. sources:
 * content/base/ as Base_ReadSources reads it (the backdrop's palette and map, and
 * the font's letters).
 */
function LauncherArt_Build(path, sources) {
  if (Object.hasOwn(BACKDROPS, path)) return backdrop(sources, BACKDROPS[path]);
  if (path === "static/icaro.woff") {
    return WebFont_Build(
      new TextDecoder().decode(sources.get("fonts/small.glyphs")),
    );
  }
  if (Object.hasOwn(ICONS, path)) {
    const { size, scale } = ICONS[path];
    return encode(size, size, markPixels(size, scale), markColor);
  }
  const splash = LauncherArt_Splashes().find((s) => s.path === path);
  if (splash === void 0) {
    throw new Error("LauncherArt_Build: no art called " + path);
  }
  const short = Math.min(splash.width, splash.height);
  const size = Math.min(
    SPLASH_MARK_MAX,
    Math.floor(short * SPLASH_FRACTION + .5),
  );
  let mark = splashMarks.get(size);
  if (mark === void 0) {
    mark = markPixels(size, 1);
    splashMarks.set(size, mark);
  }
  return centred(splash.width, splash.height, mark, size);
}
/**
 * Where the engine's source code is, which the GPL asks whoever serves the
 * game to say. A fork with a changed engine names its own repository.
 */
const ICARO_SOURCE_URL = "https://github.com/phughesmcr/icaro-engine";
Object.freeze(["source"]);
Object.freeze([
  "static/icon.svg",
  "static/icon-192.png",
  "static/icon-maskable-512.png",
  "static/apple-touch-icon.png",
]);
Object.freeze({
  missionPacks: Object.freeze([
    "rogue",
    "hipnotic",
    "quoth",
  ]),
  baseDirs: Object.freeze({
    rerelease: "static/rerelease",
    librequake: "static/librequake",
  }),
  pakRules: Object.freeze([
    Object.freeze({
      has: Object.freeze(["mapdb.json"]),
      bots: "any",
      dir: "rerelease/id1",
      label: "Quake (2021 rerelease)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/hip1m1.bsp"]),
      bots: "required",
      dir: "rerelease/hipnotic",
      label: "Scourge of Armagon (rerelease)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/hip1m1.bsp"]),
      bots: "forbidden",
      dir: "hipnotic",
      label: "Scourge of Armagon",
    }),
    Object.freeze({
      has: Object.freeze(["maps/r1m1.bsp"]),
      bots: "required",
      dir: "rerelease/rogue",
      label: "Dissolution of Eternity (rerelease)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/r1m1.bsp"]),
      bots: "forbidden",
      dir: "rogue",
      label: "Dissolution of Eternity",
    }),
    Object.freeze({
      has: Object.freeze(["maps/e2m1.bsp"]),
      lacks: Object.freeze(["progs.dat"]),
      bots: "forbidden",
      dir: "id1",
      label: "Quake (registered)",
    }),
    Object.freeze({
      has: Object.freeze(["progs.dat", "maps/e1m1.bsp"]),
      bots: "forbidden",
      dir: "id1/pak0",
      label: "Quake (pak0.pak)",
    }),
    Object.freeze({
      has: Object.freeze(["maps/e5m1.bsp"]),
      bots: "required",
      dir: "rerelease/dopa",
      label: "Dimension of the Past",
    }),
    Object.freeze({
      has: Object.freeze(["mg-dawn.nfo"]),
      bots: "required",
      dir: "rerelease/mg3",
      label: "Dawn of the Machine",
    }),
    Object.freeze({
      has: Object.freeze(["maps/horde1.bsp"]),
      bots: "required",
      dir: "rerelease/mg1",
      label: "Dimension of the Machine",
    }),
    Object.freeze({
      has: Object.freeze(["maps/ctf1.bsp"]),
      bots: "required",
      dir: "rerelease/ctf",
      label: "Capture the Flag (rerelease)",
    }),
  ]),
  play: Object.freeze({
    libreQuake: Object.freeze({
      label: "LibreQuake",
      query: "?base=librequake",
    }),
    baseRegistered: Object.freeze({
      label: "Quake (registered)",
      query: "?base=id1",
    }),
    baseShareware: Object.freeze({
      label: "Quake (shareware)",
      query: "?base=id1",
    }),
    missionPacks: Object.freeze([
      Object.freeze({
        dir: "hipnotic",
        label: "Scourge of Armagon",
        query: "?game=hipnotic",
      }),
      Object.freeze({
        dir: "rogue",
        label: "Dissolution of Eternity",
        query: "?game=rogue",
      }),
    ]),
    namedMods: Object.freeze({ quoth: "Quoth" }),
    rerelease: Object.freeze({
      dir: "rerelease/id1",
      label: "Quake (2021 rerelease)",
      query: "?base=rerelease",
    }),
    rereleaseAddons: Object.freeze([
      Object.freeze({
        dir: "rerelease/hipnotic",
        label: "Scourge of Armagon (rerelease)",
        query: "?base=rerelease&game=hipnotic",
      }),
      Object.freeze({
        dir: "rerelease/rogue",
        label: "Dissolution of Eternity (rerelease)",
        query: "?base=rerelease&game=rogue",
      }),
      Object.freeze({
        dir: "rerelease/mg1",
        label: "Dimension of the Machine",
        query: "?base=rerelease&game=mg1",
      }),
      Object.freeze({
        dir: "rerelease/mg3",
        label: "Dawn of the Machine",
        query: "?base=rerelease&game=mg3",
      }),
      Object.freeze({
        dir: "rerelease/dopa",
        label: "Dimension of the Past",
        query: "?base=rerelease&game=dopa",
      }),
      Object.freeze({
        dir: "rerelease/ctf",
        label: "Capture the Flag (rerelease)",
        query: "?base=rerelease&game=ctf",
      }),
    ]),
  }),
  intro: Object.freeze({
    gameLabels: Object.freeze({
      hipnotic: "Scourge of Armagon",
      rogue: "Dissolution of Eternity",
      quoth: "Quoth",
      mg1: "Dimension of the Machine",
      mg3: "Dawn of the Machine",
      dopa: "Dimension of the Past",
      ctf: "Capture the Flag",
    }),
    titles: Object.freeze({
      rerelease: "Quake (2021 rerelease)",
      libreQuake: "LibreQuake",
      defaultGame: "Quake",
    }),
    libreQuake: Object.freeze({
      about: "A full free game made for Quake's engine.",
      licence:
        "Its art is under the BSD 3-clause licence and its QuakeC under the GPL-2.",
      url: "https://github.com/lavenderdotpet/LibreQuake",
    }),
    filesHelp: Object.freeze([
      "Quake: pak0.pak and pak1.pak from its id1 folder. Mission packs and mods need those too. The 2021 rerelease has paks of its own.",
    ]),
    needs: Object.freeze({
      base: "pak0.pak from your copy of Quake",
      registered: "pak0.pak and pak1.pak from your copy of Quake",
      rerelease: "the paks of the 2021 rerelease",
    }),
  }),
});
new Uint16Array([
  0,
  4129,
  8258,
  12387,
  16516,
  20645,
  24774,
  28903,
  33032,
  37161,
  41290,
  45419,
  49548,
  53677,
  57806,
  61935,
  4657,
  528,
  12915,
  8786,
  21173,
  17044,
  29431,
  25302,
  37689,
  33560,
  45947,
  41818,
  54205,
  50076,
  62463,
  58334,
  9314,
  13379,
  1056,
  5121,
  25830,
  29895,
  17572,
  21637,
  42346,
  46411,
  34088,
  38153,
  58862,
  62927,
  50604,
  54669,
  13907,
  9842,
  5649,
  1584,
  30423,
  26358,
  22165,
  18100,
  46939,
  42874,
  38681,
  34616,
  63455,
  59390,
  55197,
  51132,
  18628,
  22757,
  26758,
  30887,
  2112,
  6241,
  10242,
  14371,
  51660,
  55789,
  59790,
  63919,
  35144,
  39273,
  43274,
  47403,
  23285,
  19156,
  31415,
  27286,
  6769,
  2640,
  14899,
  10770,
  56317,
  52188,
  64447,
  60318,
  39801,
  35672,
  47931,
  43802,
  27814,
  31879,
  19684,
  23749,
  11298,
  15363,
  3168,
  7233,
  60846,
  64911,
  52716,
  56781,
  44330,
  48395,
  36200,
  40265,
  32407,
  28342,
  24277,
  20212,
  15891,
  11826,
  7761,
  3696,
  65439,
  61374,
  57309,
  53244,
  48923,
  44858,
  40793,
  36728,
  37256,
  33193,
  45514,
  41451,
  53516,
  49453,
  61774,
  57711,
  4224,
  161,
  12482,
  8419,
  20484,
  16421,
  28742,
  24679,
  33721,
  37784,
  41979,
  46042,
  49981,
  54044,
  58239,
  62302,
  689,
  4752,
  8947,
  13010,
  16949,
  21012,
  25207,
  29270,
  46570,
  42443,
  38312,
  34185,
  62830,
  58703,
  54572,
  50445,
  13538,
  9411,
  5280,
  1153,
  29798,
  25671,
  21540,
  17413,
  42971,
  47098,
  34713,
  38840,
  59231,
  63358,
  50973,
  55100,
  9939,
  14066,
  1681,
  5808,
  26199,
  30326,
  17941,
  22068,
  55628,
  51565,
  63758,
  59695,
  39368,
  35305,
  47498,
  43435,
  22596,
  18533,
  30726,
  26663,
  6336,
  2273,
  14466,
  10403,
  52093,
  56156,
  60223,
  64286,
  35833,
  39896,
  43963,
  48026,
  19061,
  23124,
  27191,
  31254,
  2801,
  6864,
  10931,
  14994,
  64814,
  60687,
  56684,
  52557,
  48554,
  44427,
  40424,
  36297,
  31782,
  27655,
  23652,
  19525,
  15522,
  11395,
  7392,
  3265,
  61215,
  65342,
  53085,
  57212,
  44955,
  49082,
  36825,
  40952,
  28183,
  32310,
  20053,
  24180,
  11923,
  16050,
  3793,
  7920,
]);
const CLIENT_DATA_DIRS = Object.freeze([
  {
    name: "id1",
    commercial: true,
  },
  {
    name: "hipnotic",
    commercial: true,
  },
  {
    name: "rogue",
    commercial: true,
  },
  {
    name: "rerelease",
    commercial: true,
  },
  {
    name: "mg1",
    commercial: true,
  },
  {
    name: "mg3",
    commercial: true,
  },
  {
    name: "dopa",
    commercial: true,
  },
  {
    name: "ctf",
    commercial: true,
  },
  {
    name: "librequake",
    commercial: false,
  },
  {
    name: "music",
    commercial: false,
  },
]);
new Set(CLIENT_DATA_DIRS.map((row) => row.name));
Object.freeze(
  CLIENT_DATA_DIRS.filter((row) => row.commercial).map((row) => row.name),
);
/** The npm packages the page bundles (deno.json, THIRD_PARTY.md) */
const BUNDLED_PACKAGES = [
  "three",
  "lean-qr",
  "fflate",
];
Object.freeze([
  "host_tick_worker",
  "bgm_tracker_worklet",
  "waterfx_worklet",
  "stream_worklet",
  "server_worker",
]);
const RULE = "=".repeat(72);
/**
 * The licence texts as a list of { title, text }: one for each LICENSE file in
 * a library's folder under vendor/ (paths, repository paths that may hold
 * others), and one for each npm package the page bundles. Client_SourceMap
 * lets the bundle hold nothing else. read(path) resolves to a repository
 * file's text. Throws if a library has no licence.
 */
async function Client_LibraryLicences(paths, read) {
  const vendored = /* @__PURE__ */ new Map();
  for (const path of [...paths].sort()) {
    const parts = path.split("/");
    if (parts[0] !== "vendor" || parts.length < 3) continue;
    const texts = vendored.get(parts[1]) ?? [];
    vendored.set(parts[1], texts);
    if (parts.length === 3 && parts[2].startsWith("LICENSE")) texts.push(path);
  }
  const licences = [];
  for (const name of BUNDLED_PACKAGES) {
    const dir = "node_modules/" + name + "/";
    const { version } = JSON.parse(await read(dir + "package.json"));
    licences.push({
      title: name + " " + version,
      text: await read(dir + "LICENSE"),
    });
  }
  for (const [library, texts] of vendored) {
    if (texts.length === 0) {
      throw new Error("vendor/" + library + "/ has no LICENSE file");
    }
    for (const path of texts) {
      licences.push({
        title: path.slice(7),
        text: await read(path),
      });
    }
  }
  return licences;
}
/**
 * The whole file. gpl is LICENSE's text, licences Client_LibraryLicences's
 * list, and commit the one the build was made from, whose source the file
 * links, or null when the build isn't exactly what a commit holds.
 */
function Client_LicencesText(gpl, licences, commit) {
  const source = commit === null ?
    ICARO_SOURCE_URL + "\n(this build has changes that no commit there holds)" :
    ICARO_SOURCE_URL + "/tree/" + commit;
  const section = (title, text) =>
    RULE + "\n" + title + "\n" + RULE + "\n\n" +
    text.replaceAll("\r\n", "\n").trim() + "\n";
  return "﻿" + [
    "Icaro Engine is free software under the GNU General Public License,\nversion 2. It comes with no warranty. A game made with Icaro may hold\nfiles under other terms, which this page doesn't cover.\n\nSource code:\n" +
    source +
    "\n\nTHIRD_PARTY.md there lists the projects Icaro is ported from. The\nlicence, and those of the libraries built into Icaro, follow:\n\n" +
    ["GNU General Public License, version 2", ...licences.map((l) => l.title)]
      .map((title) => "- " + title + "\n").join(""),
    section("GNU General Public License, version 2", gpl),
    ...licences.map(({ title, text }) => section(title, text)),
  ].join("\n");
}
const __vite_injected_original_import_meta_url$1 =
  "file:///Users/peter/Code/github/phughesmcr/icaro-engine/.claude/worktrees/wf_a50483b0-caf-4/tools/vite/plugins.ts";
const rootDir = fileURLToPath(
  new URL("../../", __vite_injected_original_import_meta_url$1),
);
const distAssetsDir = resolve(rootDir, "apps/web/dist/assets");
const fromRoot = (rel) =>
  fileURLToPath(
    new URL(rel, new URL("../../", __vite_injected_original_import_meta_url$1)),
  );
/**
 * Adapts `apps/web/index.html` for Vite:
 * - Strips the dev-only `<script type="importmap">` (and its comment) so Vite
 *   resolves bare specifiers directly and the production page has zero inline
 *   `<script>` tags. Source `apps/web/index.html` keeps it as the list of vendored
 *   libraries and their integrity hashes.
 * - During builds, preserves `static/*` and `manifest.webmanifest` `<link>`
 *   hrefs at their canonical paths; `tools/client-build/build.js` copies those
 *   git-tracked allowlisted files directly into `dist/`.
 */
function icaroHtmlPlugin() {
  let isBuild = false;
  return {
    name: "icaro-html",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        let out = html.replace(
          /\s*<!--(?:(?!-->)[\s\S])*?vendor\/README\.md(?:(?!-->)[\s\S])*?-->\s*<script type="importmap">[\s\S]*?<\/script>/i,
          "",
        ).replace(/\s*<script type="importmap">[\s\S]*?<\/script>/i, "");
        if (isBuild) {
          out = out.replace(
            /\bhref="(static\/[^"]+|manifest\.webmanifest)"/g,
            'data-icaro-static-href="$1"',
          );
        }
        return out;
      },
    },
  };
}
function icaroHtmlRestorePlugin() {
  let isBuild = false;
  return {
    name: "icaro-html-restore",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        if (!isBuild) return html;
        return html.replace(/\bdata-icaro-static-href="([^"]+)"/g, 'href="$1"');
      },
    },
  };
}
/**
 * apps/web/src/main.ts loads the engine (apps/web/src/engine_start.ts and everything it pulls in,
 * three.js included) and the games (client_registry.ts) with a dynamic import()
 * so the intro page doesn't wait for them. Vite adds modulepreload links only
 * for static imports, so this adds links for every chunk the entry imports
 * dynamically, all of which every start awaits, and their static imports to the
 * built index.html:
 * - the browser fetches them while it fetches the entry chunk, not after
 *   running it;
 * - tools/client-build/bundle.js reads modulepreload links to fill sw.js's SHELL,
 *   so the install step precaches them all and offline play still works, also on
 *   the first visit after a deploy.
 */
function icaroEnginePreloadPlugin() {
  return {
    name: "icaro-engine-preload",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (bundle === void 0) return html;
        const engine = Object.values(bundle).find((item) =>
          item.type === "chunk" && item.isDynamicEntry &&
          item.facadeModuleId !== null &&
          item.facadeModuleId.replaceAll("\\", "/").endsWith(
            "apps/web/src/engine_start.ts",
          )
        );
        if (engine === void 0 || engine.type !== "chunk") {
          throw new Error("icaro-engine-preload: no engine_start chunk");
        }
        const files = [];
        const visit = (name) => {
          if (files.includes(name)) return;
          const chunk = bundle[name];
          if (chunk === void 0 || chunk.type !== "chunk") return;
          files.push(name);
          for (const dep of chunk.imports) visit(dep);
        };
        for (const item of Object.values(bundle)) {
          if (item.type !== "chunk" || item.isEntry === false) continue;
          for (const name of item.dynamicImports) visit(name);
        }
        if (files.includes(engine.fileName) === false) {
          throw new Error(
            "icaro-engine-preload: the entry has no engine_start",
          );
        }
        const links = files.filter((file) =>
          html.includes(`href="./${file}"`) === false &&
          html.includes(`src="./${file}"`) === false
        ).map((file) =>
          `<link rel="modulepreload" crossorigin href="./${file}">`
        );
        if (links.length === 0) return html;
        return html.replace("</head>", `  ${links.join("\n  ")}\n</head>`);
      },
    },
  };
}
/** The path of a file, or of the file of the same name in another case. */
async function findFile(path) {
  try {
    if ((await stat(path)).isFile()) return path;
  } catch {}
  try {
    const dir = dirname(path);
    const want = path.slice(dir.length + 1).toLowerCase();
    const name = (await readdir(dir)).find((n) => n.toLowerCase() === want);
    if (name === void 0) return null;
    const found = resolve(dir, name);
    return (await stat(found)).isFile() ? found : null;
  } catch {
    return null;
  }
}
const GAME_CONTENT_TYPES = {
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};
/**
 * Answers a GET or HEAD for a file of size bytes, with HTTP Range as the
 * engine's pak reads need. send writes bytes start to end (inclusive) and ends
 * the response.
 */
function sendRanged(req, res, size, contentType, send) {
  const range = Serve_ParseRange(
    req.headers.range === void 0 ? null : String(req.headers.range),
    size,
  );
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("cache-control", "no-cache");
  res.setHeader("content-type", contentType);
  if (range === false) {
    res.statusCode = 416;
    res.setHeader("content-range", "bytes */" + size);
    res.end();
    return;
  }
  const start = range === null ? 0 : range.start;
  const end = range === null ? size - 1 : range.end;
  if (range !== null) {
    res.statusCode = 206;
    res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
  }
  res.setHeader("content-length", String(end - start + 1));
  if (req.method === "HEAD" || size === 0) {
    res.end();
    return;
  }
  send(start, end);
}
/**
 * The licence texts in the dev server, which the launcher links;
 * tools/client-build/build.js writes them into dist/.
 */
function icaroLicencesPlugin() {
  return {
    name: "icaro-licences",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/static/licences.txt", async (_req, res) => {
        try {
          const vendored = await readdir(fromRoot("./vendor"), {
            recursive: true,
          });
          const read = (path) => readFile(fromRoot("./" + path), "utf8");
          const text = Client_LicencesText(
            await read("LICENSE"),
            await Client_LibraryLicences(
              vendored.map((path) => "vendor/" + path.replaceAll("\\", "/")),
              read,
            ),
            null,
          );
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end(text);
        } catch (e) {
          server.config.logger.error("icaro-licences: " + e.message);
          res.statusCode = 500;
          res.end();
        }
      });
    },
  };
}
/**
 * Icaro's own two paks in the dev server: answers /static/icaro/icaro/pak0.pak
 * (?base=icaro) and /static/icaro/engine.pak with builds of content/base/ held in
 * memory (content/base/gen/dev_pak.js), each made on the first request and again
 * after content/base/ changes, so no task has to run first. progs.dat is the committed
 * content/base/qc/progs.dat: after a QuakeC change, run `deno task base-qc`. A change
 * to the generators in content/base/gen/ restarts the server, as they are imported
 * here. The preview server and the built client don't use this: client-build
 * writes the paks into dist/.
 */
function icaroBasePakPlugin() {
  const baseDir = fromRoot("./content/base");
  return {
    name: "icaro-base-pak",
    apply: "serve",
    configureServer(server) {
      const log = server.config.logger;
      const paks = /* @__PURE__ */ new Map([[
        "/static/icaro/icaro/pak0.pak",
        Base_DevPak(baseDir),
      ], ["/static/icaro/engine.pak", Base_DevPak(baseDir, EnginePak_Build)]]);
      server.watcher.add(baseDir);
      server.watcher.on("all", (_event, file) => {
        if (resolve(file).startsWith(resolve(baseDir) + sep)) {
          for (const pak of paks.values()) {
            pak.invalidate();
          }
        }
      });
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        const pak = paks.get((req.url ?? "").split("?")[0]);
        if (pak === void 0) return next();
        try {
          const bytes = await pak.get();
          sendRanged(
            req,
            res,
            bytes.byteLength,
            "application/octet-stream",
            (start, end) => res.end(bytes.subarray(start, end + 1)),
          );
        } catch (e) {
          log.error("icaro-base-pak: " + e.message);
          res.statusCode = 500;
          res.end();
        }
      });
    },
  };
}
/**
 * Serves the launcher's art (content/base/gen/launcher_art.js: backdrops, icons and
 * launch images) in the dev and preview servers, each file drawn from content/base/
 * when first asked for. client-build writes the same files into dist/.
 */
function icaroArtPlugin() {
  const paths = new Set(LauncherArt_Paths().map((path) => "/" + path));
  const built = /* @__PURE__ */ new Map();
  const handler = (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const url = (req.url ?? "").split("?")[0];
    if (paths.has(url) === false) return next();
    try {
      let bytes = built.get(url);
      if (bytes === void 0) {
        const sources = Base_ReadSources(fromRoot("./content/base"));
        bytes = LauncherArt_Build(url.slice(1), sources);
        built.set(url, bytes);
      }
      const found = bytes;
      sendRanged(
        req,
        res,
        found.byteLength,
        url.endsWith(".woff") ? "font/woff" : "image/png",
        (start, end) => res.end(found.subarray(start, end + 1)),
      );
    } catch (e) {
      console.error("icaro-art: " + e.message);
      res.statusCode = 500;
      res.end();
    }
  };
  return {
    name: "icaro-art",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
/**
 * Serves the browser's /static/<game>/... URLs from the game data folder
 * outside the repository (src/platform/deno/data_dir.ts: $ICARO_DATA, else ~/.quake) in
 * the dev and preview servers, so the page, src/fs/game_files.ts and sw.js keep
 * their URLs. DataDir_Candidates maps them (id1's paks and loose files to
 * <data>/id1/, game directories and ?base= folders to <data>/<name>/). Only
 * game file extensions (and .zip) are served, GET and HEAD only, with HTTP
 * Range as the engine's pak reads need. What the data folder lacks falls
 * through to Vite, which serves the repository's own static/ files (the SVG
 * icon, screenshots, vendor). A game directory's icaro-files.json is the
 * listing (src/platform/deno/serve_files.ts Serve_ListLooseFiles) of what both
 * folders hold for it, so the engine asks for no file or pak that isn't there;
 * Icaro's base, which the dev server builds in memory, has an empty one when
 * neither has such a directory.
 */
function icaroGameDataPlugin() {
  let data = null;
  try {
    data = DataDir_Get();
  } catch (e) {
    console.warn("icaro-game-data: " + e.message);
  }
  const handler = async (req, res, next) => {
    try {
      if (data === null || req.method !== "GET" && req.method !== "HEAD") {
        return next();
      }
      const pathname = (req.url ?? "").split("?")[0];
      if (pathname.startsWith("/static/") === false) return next();
      const path = Serve_SafePath(pathname);
      if (path === null) return next();
      const rest = path.slice(7);
      const listingDir = Serve_ListingDir(path);
      if (listingDir !== null) {
        const files = /* @__PURE__ */ new Map();
        let found = false;
        let allPaks = true;
        const candidates = DataDir_Candidates(rest, data).filter((path) =>
          listingDir === "" || path === data + rest
        );
        candidates.push(fromRoot("./apps/web/static/") + rest);
        for (const candidate of candidates) {
          const body = await Serve_ListLooseFiles(candidate.slice(0, -16));
          if (body === null) continue;
          found = true;
          const listing = JSON.parse(body);
          allPaks &&= listing.allPaks;
          for (const file of listing.files) {
            const key = file[0].toLowerCase();
            if (!files.has(key)) files.set(key, file);
          }
        }
        if (!found && listingDir !== dirname("icaro/icaro/pak0.pak") + "/") {
          return next();
        }
        const body = JSON.stringify({
          allPaks,
          files: [...files.values()],
        });
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-cache");
        res.end(req.method === "HEAD" ? void 0 : body);
        return;
      }
      if (
        Serve_IsAllowedGameFile(rest) === false &&
        /\.zip$/i.test(rest) === false
      ) return next();
      let file = null;
      for (const candidate of DataDir_Candidates(rest, data)) {
        file = await findFile(candidate);
        if (file !== null) break;
      }
      if (file === null) return next();
      const found = file;
      sendRanged(
        req,
        res,
        (await stat(found)).size,
        GAME_CONTENT_TYPES[extname(found).toLowerCase()] ??
          "application/octet-stream",
        (start, end) => {
          createReadStream(found, {
            start,
            end,
          }).on("error", () => res.destroy()).pipe(res);
        },
      );
    } catch {
      next();
    }
  };
  return {
    name: "icaro-game-data",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
/** Each AudioWorklet module and the file that loads it by URL */
const AUDIO_WORKLETS = [
  {
    worklet: "src/platform/browser/audio/bgm_tracker_worklet.ts",
    loader: "src/platform/browser/audio/bgm_tracker.ts",
  },
  {
    worklet: "src/platform/browser/audio/waterfx_worklet.ts",
    loader: "src/platform/browser/audio/web_audio_device.ts",
  },
  {
    worklet: "src/platform/browser/audio/stream_worklet.ts",
    loader: "src/platform/browser/audio/web_audio_stream.ts",
  },
];
/**
 * Bundles each of `AUDIO_WORKLETS` as a standalone content-hashed AudioWorklet
 * chunk with sourcemaps and rewrites the URL in its loader during production
 * builds, while keeping unbundled ESM working under the dev server and Deno
 * tests. The loader names the worklet as `new URL("<path from the loader>",
 * import.meta.url)`; a loader without it fails the build, so a moved file
 * can't drop its worklet from the bundle unnoticed.
 */
function icaroAudioWorkletPlugin() {
  let isBuild = false;
  const refIds = /* @__PURE__ */ new Map();
  return {
    name: "icaro-audio-worklet",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    buildStart() {
      if (!isBuild) return;
      for (const { worklet, loader } of AUDIO_WORKLETS) {
        refIds.set(
          loader,
          this.emitFile({
            type: "chunk",
            id: fromRoot(`./${worklet}`),
            name: worklet.slice(worklet.lastIndexOf("/") + 1, -3),
          }),
        );
      }
    },
    transform(code, id) {
      if (!isBuild) return null;
      const path = id.replaceAll("\\", "/");
      const entry = AUDIO_WORKLETS.find((w) => path.endsWith(w.loader));
      if (entry === void 0) return null;
      let rel = posix.relative(posix.dirname(entry.loader), entry.worklet);
      if (!rel.startsWith(".")) rel = "./" + rel;
      const needle = `new URL("${rel}", import.meta.url)`;
      if (!code.includes(needle)) {
        this.error(
          `${entry.loader} does not load ${entry.worklet} as ${needle}`,
        );
      }
      return {
        code: code.replace(
          needle,
          `new URL(import.meta.ROLLUP_FILE_URL_${refIds.get(entry.loader)})`,
        ),
        map: null,
      };
    },
  };
}
if (process.env.ICARO_VITE_EXIT_WITH_STDIN === "1") {
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}
var vite_config_default = defineConfig({
  root: fromRoot("./apps/web"),
  cacheDir: fromRoot("./node_modules/.vite"),
  base: "./",
  appType: "mpa",
  publicDir: false,
  plugins: [
    icaroHtmlPlugin(),
    icaroHtmlRestorePlugin(),
    icaroEnginePreloadPlugin(),
    icaroAudioWorkletPlugin(),
    icaroLicencesPlugin(),
    icaroBasePakPlugin(),
    icaroArtPlugin(),
    icaroGameDataPlugin(),
  ],
  resolve: {
    alias: [
      {
        find: /^three$/,
        replacement: fromRoot("./node_modules/three/build/three.webgpu.js"),
      },
      {
        find: "@zip.js/zip.js",
        replacement: fromRoot(
          "./vendor/zip.js-2.25.1/zip-core-external.min.js",
        ),
      },
      {
        find: "libopenmpt",
        replacement: fromRoot(
          "./vendor/chiptune3-0.8.10/libopenmpt.worklet.js",
        ),
      },
    ],
  },
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        sourcemapPathTransform(rel) {
          const abs = resolve(rootDir, rel.replace(/^(\.\.\/)+/, ""));
          return relative(distAssetsDir, abs).replaceAll("\\", "/");
        },
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    assetsInlineLimit: 0,
    target: "es2026",
    cssTarget: "esnext",
    modulePreload: { polyfill: false },
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2e3,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{
            name: "three",
            test: /node_modules\/three\//,
          }],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    fs: { allow: [rootDir] },
    warmup: { clientFiles: ["./src/main.ts"] },
  },
});
export { vite_config_default as default };

//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidml0ZS5jb25maWcuanMiLCJuYW1lcyI6WyJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJTSURFIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiVElUTEVfUkFNUCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIm91dGxpbmUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJIRUFERVJfQllURVMiLCJFTlRSWV9CWVRFUyIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIk9VVExJTkUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZGlybmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9pbXBvcnRfbWV0YV91cmwiLCJMVU1QX0VOVElUSUVTIiwiTFVNUF9QTEFORVMiLCJMVU1QX1RFWFRVUkVTIiwiTFVNUF9WRVJURVhFUyIsIkxVTVBfTk9ERVMiLCJMVU1QX1RFWElORk8iLCJMVU1QX0ZBQ0VTIiwiTFVNUF9MSUdIVElORyIsIkxVTVBfRURHRVMiLCJMVU1QX1NVUkZFREdFUyIsIkxVTVBfTU9ERUxTIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiYnNwZmlsZS5CU1AyVkVSU0lPTl8yUFNCIiwiYnNwZmlsZS5CU1AyVkVSU0lPTl9CU1AyIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiZmFpbCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIlBBS19OQU1FX0JZVEVTIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2Rpcm5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfZmlsZW5hbWUiLCJfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsIiwiR09MRCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCIsIl9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ZpbGVuYW1lIiwiX192aXRlX2luamVjdGVkX29yaWdpbmFsX2ltcG9ydF9tZXRhX3VybCJdLCJzb3VyY2VzIjpbIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9zcmMvcGxhdGZvcm0vZGVuby9zZXJ2ZV9maWxlcy50cyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9zcmMvcGxhdGZvcm0vZGVuby9kYXRhX2Rpci50cyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9zcmMvcGxhdGZvcm0vcG9ydHMvY29uZGVidWdfcG9ydC50cyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9zcmMvcGxhdGZvcm0vc3lzLnRzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3NyYy9wbGF0Zm9ybS9kZW5vL2RhdGFfZmlsZXMudHMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9jb2xvcm1hcC5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL2NvbmNoYXJzLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vcmFzdGVyLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vZ2Z4MmQuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9nbHlwaHMuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9iaWdmb250LmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vaGVscC5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL2ljb25zLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3Rvb2xzL2Zvcm1hdHMvd2FkLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vaHVkLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vbWVudXMuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9nZnguanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvc3JjL3NpbS9tb2RlbC9ic3BmaWxlLnRzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vbWFwdGV4LmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3Rvb2xzL2Zvcm1hdHMvc3ludGhldGljX2JzcC5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL3Jvb20uanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9tYXAuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvdG9vbHMvZm9ybWF0cy9wYWsuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvdG9vbHMvZm9ybWF0cy9kZWZsYXRlLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3Rvb2xzL2Zvcm1hdHMvcG5nLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vZW5naW5lX3Bhay5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL21kbC5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL3BpY2t1cF9tZGwuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9wbGF5ZXJfbWRsLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3Rvb2xzL2Zvcm1hdHMvd2F2LmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vc3ludGguanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9zb3VuZC5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL2J1aWxkLmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L2NvbnRlbnQvYmFzZS9nZW4vc291cmNlcy5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL2Rldl9wYWsuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9ic3Bfdmlldy5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9jb250ZW50L2Jhc2UvZ2VuL3dlYmZvbnQuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvY29udGVudC9iYXNlL2dlbi9sYXVuY2hlcl9hcnQuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvc3JjL3BsYXRmb3JtL3NvdXJjZV91cmwudHMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvc3JjL3BsYXRmb3JtL2dhbWVfc2V0dGluZ3MudHMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvc3JjL3BsYXRmb3JtL3BhZ2Vfc2V0dGluZ3MudHMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvdG9vbHMvY2xpZW50LWJ1aWxkL2dhbWVfc2V0dGluZ3MuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvc3JjL2dhbWVzL3F1YWtlL3Byb2R1Y3RzLnRzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3NyYy91dGlsL2NyYy50cyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC9zcmMvZnMvcGFrX2Zvcm1hdC50cyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC90b29scy9jbGllbnQtYnVpbGQvcG9saWN5LmpzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3Rvb2xzL2NsaWVudC1idWlsZC9nYW1lX3NoaXAuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvdG9vbHMvY2xpZW50LWJ1aWxkL2J1bmRsZS5qcyIsIi9Vc2Vycy9wZXRlci9Db2RlL2dpdGh1Yi9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZS8uY2xhdWRlL3dvcmt0cmVlcy93Zl9hNTA0ODNiMC1jYWYtNC90b29scy9jbGllbnQtYnVpbGQvbGljZW5jZXMuanMiLCIvVXNlcnMvcGV0ZXIvQ29kZS9naXRodWIvcGh1Z2hlc21jci9pY2Fyby1lbmdpbmUvLmNsYXVkZS93b3JrdHJlZXMvd2ZfYTUwNDgzYjAtY2FmLTQvdG9vbHMvdml0ZS9wbHVnaW5zLnRzIiwiL1VzZXJzL3BldGVyL0NvZGUvZ2l0aHViL3BodWdoZXNtY3IvaWNhcm8tZW5naW5lLy5jbGF1ZGUvd29ya3RyZWVzL3dmX2E1MDQ4M2IwLWNhZi00L3ZpdGUuY29uZmlnLnRzIl0sInNvdXJjZXNDb250ZW50IjpbIi8vIE9yaWdpbjogSWNhcm9cbi8vXG4vLyBSZXF1ZXN0IHBhdGhzIGFuZCBsb29zZS1maWxlIGxpc3RpbmdzIGZvciB0aGUgVml0ZSBkZXYgYW5kIHByZXZpZXcgc2VydmVyc1xuLy8gKHZpdGUuY29uZmlnLnRzKS4gVGhlIEVsZWN0cm9uIGhvc3QgdXNlZCB0byBzaGFyZSB0aGlzIHBvbGljeTsgaXQgaXMgYXJjaGl2ZWRcbi8vIG9uIGFyY2hpdmUvZGVza3RvcC1lbGVjdHJvbi4gTm8gbmV0d29yayBhY2Nlc3MuXG5cbmltcG9ydCB7IHJlYWRkaXIsIHN0YXQgfSBmcm9tIFwibm9kZTpmcy9wcm9taXNlc1wiO1xuXG4vKiogQSBRdWFrZSBmb2xkZXIgc2VydmVzIG9ubHkgdGhlc2UgZXh0ZW5zaW9ucywgd2hhdGV2ZXIgZm9sZGVyIGl0IGlzLiAqL1xuY29uc3QgR0FNRV9GSUxFID0gbmV3IFJlZ0V4cChcbiAgXCJcXFxcLihwYWt8YnNwfGxpdHx2aXN8ZW50fG1kbHxzcHJ8d2F2fG9nZ3xvcHVzfG1wM3xmbGFjfGRhdHxjZmd8cmN8bG1wfHdhZHxcIiArXG4gICAgXCJ0Z2F8cG5nfGpwZ3xsb2N8d2F5fG5hdnx0eHR8anNvbnxkZW18bW9kfHMzbXx4bXxpdHx1bXgpJHwoXnwvKXBha1xcXFwubHN0JFwiLFxuICBcImlcIixcbik7XG5cbi8qKlxuICogVGhlIGZpbGUgYSBnYW1lIGRpcmVjdG9yeSdzIFVSTCBhbnN3ZXJzIHdpdGggdGhlIGxpc3Rpbmcgb2YgaXRzIGxvb3NlIGZpbGVzXG4gKiAoc3JjL2ZzL3Bha19mb3JtYXQudHMgTE9PU0VfTElTVElOR19GSUxFLCB3aGljaCB0aGUgc2VydmUtZmlsZXMgdGVzdFxuICogY2hlY2tzIHRoaXMgbWF0Y2hlcykuXG4gKi9cbmV4cG9ydCBjb25zdCBTRVJWRV9MT09TRV9MSVNUSU5HID0gXCJpY2Fyby1maWxlcy5qc29uXCI7XG5cbi8qKlxuICogVGhlIGdhbWUgZGlyZWN0b3J5LCByZWxhdGl2ZSB0byBzdGF0aWMvIGFuZCBlbmRpbmcgaW4gXCIvXCIgKFwiXCIgZm9yIGlkMSdzXG4gKiBzdGF0aWMvKSwgd2hvc2UgbGlzdGluZyBhIHJlcXVlc3QgcGF0aCAoYSBTZXJ2ZV9TYWZlUGF0aCByZXN1bHQpIGFza3MgZm9yLFxuICogb3IgbnVsbCB3aGVuIGl0IGRvZXNuJ3QgbmFtZSBTRVJWRV9MT09TRV9MSVNUSU5HLlxuICovXG5leHBvcnQgZnVuY3Rpb24gU2VydmVfTGlzdGluZ0RpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcbiAgaWYgKHBhdGggPT09IFwic3RhdGljL1wiICsgU0VSVkVfTE9PU0VfTElTVElORykgcmV0dXJuIFwiXCI7XG4gIGlmIChcbiAgICBwYXRoLnN0YXJ0c1dpdGgoXCJzdGF0aWMvXCIpID09PSBmYWxzZSB8fFxuICAgIHBhdGguZW5kc1dpdGgoXCIvXCIgKyBTRVJWRV9MT09TRV9MSVNUSU5HKSA9PT0gZmFsc2VcbiAgKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgcmV0dXJuIHBhdGguc2xpY2UoXCJzdGF0aWMvXCIubGVuZ3RoLCAtU0VSVkVfTE9PU0VfTElTVElORy5sZW5ndGgpO1xufVxuXG4vKiogV2hldGhlciBhIHJlbGF0aXZlIHBhdGggdW5kZXIgc3RhdGljLyBoYXMgYW4gYWxsb3dlZCBRdWFrZSBnYW1lIGV4dGVuc2lvbi4gKi9cbmV4cG9ydCBmdW5jdGlvbiBTZXJ2ZV9Jc0FsbG93ZWRHYW1lRmlsZShyZWxQYXRoOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIEdBTUVfRklMRS50ZXN0KHJlbFBhdGgpO1xufVxuXG4vKipcbiAqIEEgcmVxdWVzdCBwYXRoIGFzIGEgcmVsYXRpdmUgZmlsZSBwYXRoLCBvciBudWxsIHdoZW4gaXQgY291bGQgbGVhdmUgdGhlXG4gKiBmb2xkZXIgaXQgaXMgam9pbmVkIHRvOiBubyBlbXB0eSwgZG90IG9yIGRvdC1kb3Qgc2VnbWVudCwgYmFja3NsYXNoLCBjb2xvblxuICogb3IgTlVMLCBiZWZvcmUgb3IgYWZ0ZXIgcGVyY2VudC1kZWNvZGluZy5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIFNlcnZlX1NhZmVQYXRoKHBhdGhuYW1lOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcbiAgbGV0IHBhdGg6IHN0cmluZztcbiAgdHJ5IHtcbiAgICBwYXRoID0gZGVjb2RlVVJJQ29tcG9uZW50KHBhdGhuYW1lKTtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgaWYgKHBhdGggPT09IFwiL1wiKSByZXR1cm4gXCJpbmRleC5odG1sXCI7XG4gIGlmIChwYXRoLnN0YXJ0c1dpdGgoXCIvXCIpID09PSBmYWxzZSkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHBhcnRzID0gcGF0aC5zbGljZSgxKS5zcGxpdChcIi9cIik7XG4gIGZvciAoY29uc3QgcGFydCBvZiBwYXJ0cykge1xuICAgIGlmIChwYXJ0ID09PSBcIlwiIHx8IHBhcnQuc3RhcnRzV2l0aChcIi5cIikgfHwgL1tcXFxcOlxcMF0vLnRlc3QocGFydCkpIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cbiAgfVxuICByZXR1cm4gcGFydHMuam9pbihcIi9cIik7XG59XG5cbi8qKlxuICogT25lIGJ5dGUgcmFuZ2Ugb2YgYSBmaWxlIG9mIHNpemUgYnl0ZXM6IHsgc3RhcnQsIGVuZCB9IChpbmNsdXNpdmUpLCBudWxsIHRvXG4gKiBzZW5kIHRoZSB3aG9sZSBmaWxlIChubyBoZWFkZXIsIG9yIG9uZSB0aGlzIGRvZXNuJ3QgcmVhZCksIG9yIGZhbHNlIHdoZW4gdGhlXG4gKiByYW5nZSBzdGFydHMgcGFzdCB0aGUgZW5kLlxuICovXG5leHBvcnQgZnVuY3Rpb24gU2VydmVfUGFyc2VSYW5nZShcbiAgaGVhZGVyOiBzdHJpbmcgfCBudWxsLFxuICBzaXplOiBudW1iZXIsXG4pOiB7IHN0YXJ0OiBudW1iZXI7IGVuZDogbnVtYmVyIH0gfCBmYWxzZSB8IG51bGwge1xuICBpZiAoaGVhZGVyID09PSBudWxsKSByZXR1cm4gbnVsbDtcbiAgY29uc3QgbSA9IC9eYnl0ZXM9KFxcZCopLShcXGQqKSQvLmV4ZWMoaGVhZGVyKTtcbiAgaWYgKG0gPT09IG51bGwgfHwgKG1bMV0gPT09IFwiXCIgJiYgbVsyXSA9PT0gXCJcIikpIHJldHVybiBudWxsO1xuICBsZXQgc3RhcnQ6IG51bWJlcjtcbiAgbGV0IGVuZCA9IHNpemUgLSAxO1xuICBpZiAobVsxXSA9PT0gXCJcIikge1xuICAgIHN0YXJ0ID0gTWF0aC5tYXgoMCwgc2l6ZSAtIE51bWJlcihtWzJdKSk7XG4gIH0gZWxzZSB7XG4gICAgc3RhcnQgPSBOdW1iZXIobVsxXSk7XG4gICAgaWYgKG1bMl0gIT09IFwiXCIpIGVuZCA9IE1hdGgubWluKGVuZCwgTnVtYmVyKG1bMl0pKTtcbiAgfVxuICByZXR1cm4gc3RhcnQgPj0gc2l6ZSB8fCBzdGFydCA+IGVuZCA/IGZhbHNlIDogeyBzdGFydCwgZW5kIH07XG59XG5cbmNvbnN0IGpvaW5QYXRoID0gKGRpcjogc3RyaW5nLCByZWw6IHN0cmluZyk6IHN0cmluZyA9PlxuICBkaXIucmVwbGFjZSgvW1xcXFwvXSskLywgXCJcIikgKyBcIi9cIiArIHJlbDtcblxuLy8gVGhlIG1vc3QgZmlsZXMsIGFuZCBmb2xkZXJzIGRlZXAsIGEgbGlzdGluZyBnb2VzXG5jb25zdCBMSVNUSU5HX01BWF9GSUxFUyA9IDIwMDAwO1xuY29uc3QgTElTVElOR19NQVhfREVQVEggPSA4O1xuXG4vKipcbiAqIFRoZSBib2R5IG9mIGRpcidzIFNFUlZFX0xPT1NFX0xJU1RJTkcsIHtcImFsbFBha3NcIjogYm9vbGVhbiwgXCJmaWxlc1wiOlxuICogW1tuYW1lLCBzaXplXSwgLi4uXX0gd2l0aCBuYW1lcyByZWxhdGl2ZSB0byBkaXI6IGVhY2ggZmlsZSB1bmRlciBpdCBhIFF1YWtlIGZvbGRlciBtYXkgc2VydmVcbiAqIChTZXJ2ZV9Jc0FsbG93ZWRHYW1lRmlsZSksIGxlYXZpbmcgb3V0IHBha3MgdW5kZXIgYSBmb2xkZXIgKG5ldmVyIG1vdW50ZWQpLFxuICogZG90IGZpbGVzIGFuZCBzeW1saW5rcywgYXQgbW9zdCBMSVNUSU5HX01BWF9GSUxFUyBmaWxlcyBhbmRcbiAqIExJU1RJTkdfTUFYX0RFUFRIIGZvbGRlcnMgZGVlcC4gbnVsbCB3aGVuIGRpciBpc24ndCBhIGRpcmVjdG9yeS4gVGhlIGVuZ2luZVxuICogcmVhZHMgd2hhdCBpdCBsaXN0cyAoc3JjL2ZzL3ZpcnR1YWxfZnMudHMpLCBzbyBhIGdhbWUgZGlyZWN0b3J5J3MgbG9vc2VcbiAqIGZpbGVzIGNvbWUgYmVmb3JlIGl0cyBwYWtzIHdpdGhvdXQgYSByZXF1ZXN0IHBlciBmaWxlLiBcImFsbFBha3NcIiBzYXlzIGV2ZXJ5XG4gKiBwYWsgYXQgdGhlIHRvcCBpcyBuYW1lZCwgc28gdGhlIGVuZ2luZSBhc2tzIGZvciBubyBvdGhlcjogbm90IHdoZW4gYSBsaW5rIHRvXG4gKiBvbmUgaXMgbGVmdCBvdXQsIG9yIHRoZSBsaXN0aW5nIGlzIGZ1bGwuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBTZXJ2ZV9MaXN0TG9vc2VGaWxlcyhcbiAgZGlyOiBzdHJpbmcsXG4pOiBQcm9taXNlPHN0cmluZyB8IG51bGw+IHtcbiAgdHJ5IHtcbiAgICBpZiAoKGF3YWl0IHN0YXQoZGlyKSkuaXNEaXJlY3RvcnkoKSA9PT0gZmFsc2UpIHJldHVybiBudWxsO1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuICBjb25zdCBmaWxlczogW3N0cmluZywgbnVtYmVyXVtdID0gW107XG4gIGxldCBsaW5rZWRQYWsgPSBmYWxzZTtcbiAgY29uc3Qgd2FsayA9IGFzeW5jIChyZWw6IHN0cmluZywgZGVwdGg6IG51bWJlcik6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgIGxldCBlbnRyaWVzO1xuICAgIHRyeSB7XG4gICAgICBlbnRyaWVzID0gYXdhaXQgcmVhZGRpcihqb2luUGF0aChkaXIsIHJlbCksIHsgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgZm9yIChjb25zdCBlbnRyeSBvZiBlbnRyaWVzKSB7XG4gICAgICBpZiAoZmlsZXMubGVuZ3RoID49IExJU1RJTkdfTUFYX0ZJTEVTKSByZXR1cm47XG4gICAgICBpZiAoZW50cnkubmFtZS5zdGFydHNXaXRoKFwiLlwiKSkgY29udGludWU7XG4gICAgICBjb25zdCBuYW1lID0gcmVsID09PSBcIlwiID8gZW50cnkubmFtZSA6IHJlbCArIFwiL1wiICsgZW50cnkubmFtZTtcbiAgICAgIGlmIChyZWwgPT09IFwiXCIgJiYgZW50cnkuaXNTeW1ib2xpY0xpbmsoKSAmJiAvXFwucGFrJC9pLnRlc3QobmFtZSkpIHtcbiAgICAgICAgbGlua2VkUGFrID0gdHJ1ZTtcbiAgICAgIH1cbiAgICAgIGlmIChlbnRyeS5pc0RpcmVjdG9yeSgpKSB7XG4gICAgICAgIGlmIChkZXB0aCA8IExJU1RJTkdfTUFYX0RFUFRIKSBhd2FpdCB3YWxrKG5hbWUsIGRlcHRoICsgMSk7XG4gICAgICB9IGVsc2UgaWYgKFxuICAgICAgICBlbnRyeS5pc0ZpbGUoKSAmJiBTZXJ2ZV9Jc0FsbG93ZWRHYW1lRmlsZShuYW1lKSAmJlxuICAgICAgICAocmVsID09PSBcIlwiIHx8IC9cXC5wYWskL2kudGVzdChuYW1lKSA9PT0gZmFsc2UpICYmXG4gICAgICAgIG5hbWUgIT09IFNFUlZFX0xPT1NFX0xJU1RJTkdcbiAgICAgICkge1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGZpbGVzLnB1c2goW25hbWUsIChhd2FpdCBzdGF0KGpvaW5QYXRoKGRpciwgbmFtZSkpKS5zaXplXSk7XG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIC8vIGdvbmUgc2luY2UgdGhlIGZvbGRlciB3YXMgcmVhZFxuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICB9O1xuICBhd2FpdCB3YWxrKFwiXCIsIDApO1xuICBjb25zdCBhbGxQYWtzID0gIWxpbmtlZFBhayAmJiBmaWxlcy5sZW5ndGggPCBMSVNUSU5HX01BWF9GSUxFUztcbiAgcmV0dXJuIEpTT04uc3RyaW5naWZ5KHsgYWxsUGFrcywgZmlsZXMgfSk7XG59XG4iLCIvLyBPcmlnaW46IEljYXJvXG4vL1xuLy8gV2hlcmUgdGhlIGdhbWUgZGF0YSBvbiB0aGlzIG1hY2hpbmUgbGl2ZXMgKHdlYi1vbmx5LCBubyBDIGNvdW50ZXJwYXJ0KTogb25lXG4vLyBmb2xkZXIgb3V0c2lkZSB0aGUgcmVwb3NpdG9yeSwgc2hhcmVkIGJ5IGV2ZXJ5IGNoZWNrb3V0IGFuZCB3b3JrdHJlZSwgbGFpZFxuLy8gb3V0IGFzIGEgUXVha2UgaW5zdGFsbDpcbi8vXG4vLyAgIDxkYXRhPi9saWJyZXF1YWtlL2lkMS9wYWswLnBhayAgIExpYnJlUXVha2UgKGBkZW5vIHRhc2sgZmV0Y2gtZGF0YWApXG4vLyAgIDxkYXRhPi9pZDEvUEFLMC5QQUsgICAgICAgICAgICAgIGlkJ3MgZGF0YSwgaWYgeW91IG93biBpdFxuLy8gICA8ZGF0YT4vaGlwbm90aWMvLCByb2d1ZS8sIHF1b3RoLywgYWQvLCAuLi4gICBtaXNzaW9uIHBhY2tzIGFuZCBtb2RzXG4vLyAgIDxkYXRhPi9yZXJlbGVhc2Uve2lkMSxtZzEsLi4ufSAgIHRoZSAyMDIxIHJlcmVsZWFzZVxuLy9cbi8vIFRoZSBmb2xkZXIgaXMgJElDQVJPX0RBVEEsIGVsc2Ugfi8ucXVha2UgKCVVU0VSUFJPRklMRSVcXC5xdWFrZSBvbiBXaW5kb3dzKS5cbi8vIFVuZGVyIFdTTCwgfiBpcyB0aGUgTGludXggaG9tZTsgdG8gc2hhcmUgV2luZG93cycgY29weSwgc2V0IElDQVJPX0RBVEEgdG9cbi8vIGl0cyAvbW50L2MvVXNlcnMvPHlvdT4vLnF1YWtlLiBDSSBzZXRzIElDQVJPX0RBVEEuXG4vLyBUaGVyZSBpcyBubyBmYWxsYmFjayB0byB0aGUgcmVwb3NpdG9yeSdzIHN0YXRpYy86IGEgY29weSB0aGVyZSB3b3VsZCBoaWRlXG4vLyBkYXRhIHRoYXQgaXMgbWlzc2luZyBmcm9tIHRoZSBmb2xkZXIgdGhlIGNoZWNrcyBhcmUgbWVhbnQgdG8gcmVhZC5cbi8vXG4vLyBUaGUgYnJvd3NlcidzIFVSTHMgYXJlIHVuY2hhbmdlZCAoL3N0YXRpYy88Z2FtZT4vLi4uKS4gVGhlIFZpdGUgZGV2IGFuZFxuLy8gcHJldmlldyBzZXJ2ZXJzIGFuc3dlciB0aGVtIGZyb20gdGhpcyBmb2xkZXIgKGRhdGFfZmlsZXMudHMpLCBzb1xuLy8gc3JjL2ZzL2dhbWVfZmlsZXMudHMsIHN3LmpzIGFuZCB0aGUgQ2xvdWRmbGFyZSBXb3JrZXJzIGRvbid0IGtub3cgaXQgZXhpc3RzLlxuLy9cbi8vIFRoaXMgZmlsZSBydW5zIHVuZGVyIERlbm8gKHNlcnZlcnMsIHRvb2xzLCB0ZXN0cykgYW5kIE5vZGUgKHZpdGUuY29uZmlnLnRzLFxuLy8gdG9vbHMvYnJvd3Nlci8pLCBpbXBvcnRzIG5vdGhpbmcgb2YgdGhlIGVuZ2luZSBhbmQgbm8gdGhyZWUuXG5cbmltcG9ydCB7IGlzQWJzb2x1dGUsIHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5cbi8qKiBUaGUgZW52aXJvbm1lbnQgdmFyaWFibGUgdGhhdCBuYW1lcyB0aGUgZGF0YSBmb2xkZXIuICovXG5leHBvcnQgY29uc3QgREFUQV9FTlYgPSBcIklDQVJPX0RBVEFcIjtcblxuLyoqIFRoZSBkYXRhIGZvbGRlcidzIG5hbWUgdW5kZXIgdGhlIHVzZXIncyBob21lIGRpcmVjdG9yeS4gKi9cbmV4cG9ydCBjb25zdCBEQVRBX0hPTUVfTkFNRSA9IFwiLnF1YWtlXCI7XG5cbi8qKlxuICogVGhlIGRhdGEgZm9sZGVyIGZyb20gYW4gZW52aXJvbm1lbnQgbG9va3VwOiBJQ0FST19EQVRBIChtYWRlIGFic29sdXRlXG4gKiBhZ2FpbnN0IGN3ZCksIGVsc2UgPEhPTUUgb3IgVVNFUlBST0ZJTEU+Ly5xdWFrZS4gUmV0dXJucyBhIHBhdGggd2l0aCBmb3J3YXJkXG4gKiBzbGFzaGVzIGFuZCBhIHRyYWlsaW5nIHNsYXNoLCBvciBudWxsIHdoZW4gbm9uZSBvZiB0aGVtIGlzIHNldC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIERhdGFEaXJfUmVzb2x2ZShcbiAgZ2V0OiAobmFtZTogc3RyaW5nKSA9PiBzdHJpbmcgfCB1bmRlZmluZWQsXG4gIGN3ZDogc3RyaW5nLFxuKTogc3RyaW5nIHwgbnVsbCB7XG4gIGNvbnN0IG5hbWVkID0gZ2V0KERBVEFfRU5WKTtcbiAgbGV0IGRpcjogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gIGlmIChuYW1lZCAhPT0gdW5kZWZpbmVkICYmIG5hbWVkICE9PSBcIlwiKSB7XG4gICAgZGlyID0gaXNBYnNvbHV0ZShuYW1lZCkgPyBuYW1lZCA6IHJlc29sdmUoY3dkLCBuYW1lZCk7XG4gIH0gZWxzZSB7XG4gICAgY29uc3QgaG9tZSA9IG5vbkVtcHR5KGdldChcIkhPTUVcIikpID8/IG5vbkVtcHR5KGdldChcIlVTRVJQUk9GSUxFXCIpKTtcbiAgICBpZiAoaG9tZSAhPT0gbnVsbCkgZGlyID0gcmVzb2x2ZShob21lLCBEQVRBX0hPTUVfTkFNRSk7XG4gIH1cbiAgaWYgKGRpciA9PT0gbnVsbCkgcmV0dXJuIG51bGw7XG4gIGRpciA9IGRpci5yZXBsYWNlQWxsKFwiXFxcXFwiLCBcIi9cIik7XG4gIHJldHVybiBkaXIuZW5kc1dpdGgoXCIvXCIpID8gZGlyIDogZGlyICsgXCIvXCI7XG59XG5cbmZ1bmN0aW9uIG5vbkVtcHR5KHZhbHVlOiBzdHJpbmcgfCB1bmRlZmluZWQpOiBzdHJpbmcgfCBudWxsIHtcbiAgcmV0dXJuIHZhbHVlICE9PSB1bmRlZmluZWQgJiYgdmFsdWUgIT09IFwiXCIgPyB2YWx1ZSA6IG51bGw7XG59XG5cbi8qKlxuICogVGhlIGRhdGEgZm9sZGVyIG9mIHRoaXMgcHJvY2VzcywgYXMgRGF0YURpcl9SZXNvbHZlLiBVbmRlciBEZW5vIGl0IG5lZWRzXG4gKiAtLWFsbG93LWVudiBmb3IgSUNBUk9fREFUQSwgSE9NRSBhbmQgVVNFUlBST0ZJTEU7IHRocm93cyB3aGVuIG5vIGZvbGRlciBjYW5cbiAqIGJlIG5hbWVkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gRGF0YURpcl9HZXQoKSB7XG4gIGNvbnN0IGRlbm8gPSBnbG9iYWxUaGlzLkRlbm87XG4gIGNvbnN0IGdldCA9IGRlbm8gIT09IHVuZGVmaW5lZCA/XG4gICAgKG5hbWU6IHN0cmluZykgPT4gZGVuby5lbnYuZ2V0KG5hbWUpIDpcbiAgICAobmFtZTogc3RyaW5nKSA9PiBnbG9iYWxUaGlzLnByb2Nlc3MuZW52W25hbWVdO1xuICBjb25zdCBjd2QgPSBkZW5vICE9PSB1bmRlZmluZWQgPyBkZW5vLmN3ZCgpIDogZ2xvYmFsVGhpcy5wcm9jZXNzLmN3ZCgpO1xuICBjb25zdCBkaXIgPSBEYXRhRGlyX1Jlc29sdmUoZ2V0LCBjd2QpO1xuICBpZiAoZGlyID09PSBudWxsKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgXCJObyBnYW1lIGRhdGEgZm9sZGVyOiBzZXQgXCIgKyBEQVRBX0VOViArIFwiIG9yIEhPTUUgKGRlZmF1bHQgfi8ucXVha2UpXCIsXG4gICAgKTtcbiAgfVxuICByZXR1cm4gZGlyO1xufVxuIiwiLy8gT3JpZ2luOiBJY2Fyb1xuLyoqXG4gKiBUaGUgYC1jb25kZWJ1Z2AgY29uc29sZSBsb2cgcG9ydDogYSBob3N0IHRoYXQgY2FuIHdyaXRlIGZpbGVzIGhhbmRzIGBvcGVuYFxuICogYSBmdW5jdGlvbiB0aGF0IHN0YXJ0cyB0aGUgbG9nICh0cnVuY2F0aW5nIGl0KSBhbmQgcmV0dXJucyB0aGUgd3JpdGVyLCB3aGljaFxuICogaXRzIHdpcmluZyBpbnN0YWxsczsgdGhlXG4gKiBjb3JlIChgc3JjL2NvbnNvbGUvZGVidWcudHNgKSBjYWxscyBpdCB3aGVuIGAtY29uZGVidWdgIGlzIGdpdmVuXG4gKiBhbmQgaW5zdGFsbHMgdGhlIHdyaXRlciBhcyBgc2lua2AsIHdoaWNoIGV2ZXJ5IGNvbnNvbGUgcHJpbnQgdGhlbiBmZWVkcy5cbiAqIFRoZSBicm93c2VyIGluc3RhbGxzIG5vdGhpbmcuXG4gKiBAbW9kdWxlXG4gKi9cblxuLyoqIEFwcGVuZHMgdGV4dCB0byB0aGUgbG9nOyB0aHJvd3Mgbm90aGluZyAqL1xuZXhwb3J0IHR5cGUgQ29uRGVidWdTaW5rID0gKHRleHQ6IHN0cmluZykgPT4gdm9pZDtcblxuZXhwb3J0IGludGVyZmFjZSBDb25EZWJ1Z1BvcnQge1xuICAvKiogSG9zdCBob29rOiBjcmVhdGVzIG9yIHRydW5jYXRlcyB0aGUgbG9nLCB0aGVuIHJldHVybnMgaXRzIHdyaXRlciwgb3IgbnVsbCB3aGVuIGl0IGNhbm5vdCAqL1xuICBvcGVuOiAoKCkgPT4gQ29uRGVidWdTaW5rIHwgbnVsbCkgfCBudWxsO1xuICAvKiogVGhlIGFjdGl2ZSB3cml0ZXIsIHNldCBieSBgY29uRGVidWdTdGFydGA7IG51bGwgd2hpbGUgbm8gbG9nIGlzIGtlcHQgKi9cbiAgc2luazogQ29uRGVidWdTaW5rIHwgbnVsbDtcbn1cblxuZXhwb3J0IGNvbnN0IGNvbkRlYnVnRGVmYXVsdHM6IFJlYWRvbmx5PENvbkRlYnVnUG9ydD4gPSBPYmplY3QuZnJlZXplKHtcbiAgb3BlbjogbnVsbCxcbiAgc2luazogbnVsbCxcbn0pO1xuXG5leHBvcnQgY29uc3QgY29uRGVidWdQb3J0OiBDb25EZWJ1Z1BvcnQgPSB7IC4uLmNvbkRlYnVnRGVmYXVsdHMgfTtcblxuLyoqIEluc3RhbGxzIHRoZSBob3N0J3MgaG9vazsgYHNpbmtgIGlzIGNvbkRlYnVnU3RhcnQncyB0byBzZXQuICovXG5leHBvcnQgZnVuY3Rpb24gY29uRGVidWdJbnN0YWxsKG9wZW46IENvbkRlYnVnUG9ydFtcIm9wZW5cIl0pOiB2b2lkIHtcbiAgY29uRGVidWdQb3J0Lm9wZW4gPSBvcGVuO1xufVxuIiwiLy8gT3JpZ2luOiBJY2FybzsgV2luUXVha2Uvc3lzLmg7IFdpblF1YWtlL3N5c193aW4uYzsgUVcvY2xpZW50L3N5c193aW4uY1xuLy8gc3lzdGVtIGludGVyZmFjZSAoYnJvd3NlcilcblxuaW1wb3J0IHsgY29uRGVidWdQb3J0IH0gZnJvbSBcIi4vcG9ydHMvY29uZGVidWdfcG9ydC50c1wiO1xuXG4vKipcbiAqIEZhdGFsIGVuZ2luZSBlcnJvciB0aHJvd24gYnkgYHN5c0Vycm9yYCBpbiB0aGUgYnJvd3NlciAodGhlIHNlcnZlciBleGl0c1xuICogaW5zdGVhZCkuIE1hcmtlZCB3aXRoIGBzeXNFcnJvciA9IHRydWVgIHNvIGBob3N0X2d1YXJkLnRzYCBjYW4gbGV0IGl0IHVud2luZC5cbiAqIGBuYW1lYCBzdGF5cyBgXCJFcnJvclwiYCBmb3IgZXhhY3QgYFN0cmluZyhlKWAgY29tcGF0aWJpbGl0eS5cbiAqL1xuZXhwb3J0IGNsYXNzIFN5c0Vycm9yIGV4dGVuZHMgRXJyb3Ige1xuICAvKiogRGlzY3JpbWluYXRvciB0YWcgcmVjb2duaXplZCBieSBgc3lzSXNGYXRhbEVycm9yYC4gKi9cbiAgcmVhZG9ubHkgc3lzRXJyb3IgPSB0cnVlIGFzIGNvbnN0O1xufVxuXG4vKiogQ29uc29sZSBwcmludCBjYWxsYmFjayBzaWduYXR1cmUgKGBjb25QcmludGZgIC8gYGNvbkRQcmludGZgKS4gKi9cbmV4cG9ydCB0eXBlIFByaW50Rm4gPSAoZm10OiBzdHJpbmcsIC4uLmFyZ3M6IHVua25vd25bXSkgPT4gdm9pZDtcbnR5cGUgRXJyb3JEaXNwbGF5Rm4gPSAobWVzc2FnZTogc3RyaW5nKSA9PiB2b2lkO1xudHlwZSBDbG9ja0ZuID0gKCkgPT4gbnVtYmVyO1xuXG4vLyBTWVNURU0gSU9cblxuLyoqIEBzZWUgV2luUXVha2Uvc3lzX3dpbi5jIFN5c19Jbml0ICovXG5leHBvcnQgZnVuY3Rpb24gc3lzSW5pdCgpOiB2b2lkIHtcbiAgY29uc29sZS5sb2coXCJJY2FybyBFbmdpbmUgaW5pdGlhbGl6aW5nLi4uXCIpO1xufVxuXG5sZXQgX2Vycm9yRGlzcGxheTogRXJyb3JEaXNwbGF5Rm4gfCBudWxsID0gbnVsbDtcblxuLyoqIFJlZ2lzdGVycyBhIHBsYXRmb3JtLXNwZWNpZmljIGZhdGFsIGVycm9yIGRpc3BsYXkgaG9vayAoZXJyb3JfZGlzcGxheS50cykuICovXG5leHBvcnQgZnVuY3Rpb24gc3lzU2V0RXJyb3JEaXNwbGF5KGZuOiBFcnJvckRpc3BsYXlGbiB8IG51bGwpOiB2b2lkIHtcbiAgX2Vycm9yRGlzcGxheSA9IGZuO1xufVxuXG4vKiogVGhlIGZhdGFsIGVycm9yIGhvb2sgaW5zdGFsbGVkLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c0Vycm9yRGlzcGxheUhvb2soKTogRXJyb3JEaXNwbGF5Rm4gfCBudWxsIHtcbiAgcmV0dXJuIF9lcnJvckRpc3BsYXk7XG59XG5cbi8qKiBAc2VlIFdpblF1YWtlL3N5c193aW4uYyBTeXNfRXJyb3IgKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNFcnJvcihmb3JtYXQ6IHN0cmluZywgLi4uYXJnczogdW5rbm93bltdKTogbmV2ZXIge1xuICAvLyBBcyBDJ3MgdnNwcmludGYsIGV4Y2VwdCB0aGF0IGEgbG9uZSBtZXNzYWdlIGlzIGxlZnQgYXMgaXQgaXNcbiAgY29uc3QgZXJyb3IgPSBfZm9ybWF0UHJpbnRmKGZvcm1hdCwgYXJncyk7XG4gIGNvbnNvbGUuZXJyb3IoXCJTeXNfRXJyb3I6IFwiICsgZXJyb3IpO1xuXG4gIGlmIChfZXJyb3JEaXNwbGF5ICE9PSBudWxsKSB7XG4gICAgX2Vycm9yRGlzcGxheShlcnJvcik7XG4gIH1cblxuICAvLyBXZWIgYWRkaXRpb246IG1hcmtlZCwgc28gYSBjYXRjaCB0aGF0IGtlZXBzIHRoZSBlbmdpbmUgZ29pbmdcbiAgLy8gKGhvc3RfZ3VhcmQudHMpIGNhbiBsZXQgdGhpcyBvbmUgdGhyb3VnaFxuICB0aHJvdyBuZXcgU3lzRXJyb3IoZXJyb3IpO1xufVxuXG4vLyBDT05TT0xFIFBSSU5UIEhPT0tTIChzdGVwIDEyOiBicmVha3MgdGhlIGNtZC9jb21tb24vY3Zhci9wYWsgY3ljbGUpXG5sZXQgX2NvblByaW50ZjogUHJpbnRGbiB8IG51bGwgPSBudWxsO1xubGV0IF9jb25EUHJpbnRmOiBQcmludEZuIHwgbnVsbCA9IG51bGw7XG5cbi8qKiBSZWdpc3RlcnMgcmVhbCBjb25QcmludGYgLyBjb25EUHJpbnRmIGltcGxlbWVudGF0aW9ucyAoY29uc29sZS50cykuICovXG5leHBvcnQgZnVuY3Rpb24gc3lzU2V0Q29uUHJpbnRGdW5jdGlvbnMoXG4gIHByaW50ZjogUHJpbnRGbiB8IG51bGwsXG4gIGRwcmludGY6IFByaW50Rm4gfCBudWxsLFxuKTogdm9pZCB7XG4gIF9jb25QcmludGYgPSBwcmludGY7XG4gIF9jb25EUHJpbnRmID0gZHByaW50Zjtcbn1cblxuLyoqIFByaW50cyB2aWEgdGhlIHJlZ2lzdGVyZWQgY29uc29sZSBwcmludGVyLCBmYWxsaW5nIGJhY2sgdG8gc3lzUHJpbnRmLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c0NvblByaW50ZihmbXQ6IHN0cmluZywgLi4uYXJnczogdW5rbm93bltdKTogdm9pZCB7XG4gIGlmIChfY29uUHJpbnRmICE9PSBudWxsKSB7XG4gICAgX2NvblByaW50ZihmbXQsIC4uLmFyZ3MpO1xuICB9IGVsc2Uge1xuICAgIGNvbnN0IGxvZ1NpbmsgPSBjb25EZWJ1Z1BvcnQuc2luaztcbiAgICBpZiAobG9nU2luayAhPT0gbnVsbCkgbG9nU2luayhfZm9ybWF0UHJpbnRmKGZtdCwgYXJncykpO1xuICAgIHN5c1ByaW50ZihmbXQsIC4uLmFyZ3MpO1xuICB9XG59XG5cbi8qKiBEZWJ1Zy1wcmludHMgdmlhIHRoZSByZWdpc3RlcmVkIGNvbnNvbGUgcHJpbnRlciB3aGVuIGF2YWlsYWJsZS4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNDb25EUHJpbnRmKGZtdDogc3RyaW5nLCAuLi5hcmdzOiB1bmtub3duW10pOiB2b2lkIHtcbiAgaWYgKF9jb25EUHJpbnRmICE9PSBudWxsKSB7XG4gICAgX2NvbkRQcmludGYoZm10LCAuLi5hcmdzKTtcbiAgfVxufVxuXG4vLyBQUkVGRVJSRUQgTEFOR1VBR0VTIEhPT0sgKGF2b2lkcyByYXcgbmF2aWdhdG9yIGFjY2VzcyBpbiBhIGxvYyBtb2R1bGUpXG5sZXQgX3ByZWZlcnJlZExhbmd1YWdlc1Byb3ZpZGVyOiAoKCkgPT4gcmVhZG9ubHkgc3RyaW5nW10pIHwgbnVsbCA9IG51bGw7XG5cbmV4cG9ydCBmdW5jdGlvbiBzeXNTZXRQcmVmZXJyZWRMYW5ndWFnZXNQcm92aWRlcihcbiAgZm46ICgoKSA9PiByZWFkb25seSBzdHJpbmdbXSkgfCBudWxsLFxuKTogdm9pZCB7XG4gIF9wcmVmZXJyZWRMYW5ndWFnZXNQcm92aWRlciA9IGZuO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc3lzR2V0UHJlZmVycmVkTGFuZ3VhZ2VzKCk6IHJlYWRvbmx5IHN0cmluZ1tdIHtcbiAgaWYgKF9wcmVmZXJyZWRMYW5ndWFnZXNQcm92aWRlciAhPT0gbnVsbCkge1xuICAgIHJldHVybiBfcHJlZmVycmVkTGFuZ3VhZ2VzUHJvdmlkZXIoKTtcbiAgfVxuICBpZiAoXG4gICAgdHlwZW9mIGdsb2JhbFRoaXMubmF2aWdhdG9yICE9PSBcInVuZGVmaW5lZFwiICYmXG4gICAgQXJyYXkuaXNBcnJheShnbG9iYWxUaGlzLm5hdmlnYXRvci5sYW5ndWFnZXMpXG4gICkge1xuICAgIHJldHVybiBnbG9iYWxUaGlzLm5hdmlnYXRvci5sYW5ndWFnZXM7XG4gIH1cbiAgcmV0dXJuIFtdO1xufVxuXG4vLyBQQVRIIFZBTElEQVRPUlMgKHNoYXJlZCBieSBhcmdzLnRzLCB1cmxfY29uZmlnLnRzLCBwYXJzZS9tZXNzYWdlLnRzKVxuXG5jb25zdCBNQVhfUVBBVEhfTElNSVQgPSA2NDtcblxuLyoqXG4gKiBOYW1lcyBhIGdhbWUgZGlyZWN0b3J5IG1heSBub3QgaGF2ZSwgaW4gYW55IGNhc2U6IGlkMSBpcyB0aGUgYmFzZSBnYW1lLFxuICogYW5kIHRoZSBvdGhlcnMgYXJlIHRoZSBmb2xkZXJzIGJlc2lkZSB0aGUgZ2FtZSBkaXJlY3RvcmllcyBpbiBzdGF0aWMvLlxuICovXG5leHBvcnQgY29uc3QgQ09NX1JFU0VSVkVEX0dBTUVESVJTOiByZWFkb25seSBzdHJpbmdbXSA9IE9iamVjdC5mcmVlemUoW1xuICBcImlkMVwiLFxuICBcInJlcmVsZWFzZVwiLFxuICBcImxpYnJlcXVha2VcIixcbiAgXCJpY2Fyb1wiLFxuICBcIm1hcHNcIixcbiAgXCJtdXNpY1wiLFxuICBcInNjcmVlbnNob3RzXCIsXG4gIFwic3BsYXNoXCIsXG5dKTtcblxuLyoqIEEgZ2FtZSBkaXJlY3RvcnkncyBuYW1lLCB3aXRob3V0IHRoZSByZXNlcnZlZCBuYW1lcyAoY29tR2FtZURpcklzVmFsaWQpLiAqL1xuZXhwb3J0IGNvbnN0IENPTV9HQU1FRElSX05BTUUgPVxuICAvXltBLVphLXowLTlfXSg/OltBLVphLXowLTlfLV18XFwuKD89W0EtWmEtejAtOV8tXSkpezAsMzF9JC87XG5cbi8qKlxuICogV2ViLW9ubHkgcnVsZSBmb3IgYSBnYW1lIGRpcmVjdG9yeSdzIG5hbWUgKC1nYW1lLCB0aGUgc2VydmVycycgLWdhbWUgYW5kXG4gKiB0aGUgYnJvd3NlcidzID9nYW1lPSk6IDEgdG8gMzIgQVNDSUkgbGV0dGVycywgZGlnaXRzLCBfLCAtIGFuZCAuLCBub3RcbiAqIHN0YXJ0aW5nIHdpdGggLSBvciAuLCB3aXRoIGVhY2ggLiBmb2xsb3dlZCBieSBhIGNoYXJhY3RlciBvdGhlciB0aGFuIC4gKHNvXG4gKiBubyAuLiwgYW5kIG5vIHRyYWlsaW5nIC4gdGhhdCBXaW5kb3dzIHdvdWxkIGRyb3ApLCBhbmQgbm90IGEgbmFtZSBpblxuICogQ09NX1JFU0VSVkVEX0dBTUVESVJTLiBRdWFrZVNwYXNtJ3MgQ09NX0luaXRGaWxlc3lzdGVtIHJlZnVzZXMgb25seSBhIHBhdGhcbiAqICguLiwgLywgXFwgb3IgOiksIHNvIHJlbGVhc2VzIG5hbWUgdGhlaXIgZm9sZGVycyBgYWxrMS4yYDsgdGhpcyBhbGxvd2xpc3QgaXNcbiAqIG5hcnJvd2VyIG9uIHB1cnBvc2UsIHNpbmNlIHRoZSBuYW1lIHJlYWNoZXMgVVJMcyBhbmQgc3RvcmFnZSBrZXlzLlxuICogQHNlZSBRdWFrZVNwYXNtIFF1YWtlL2NvbW1vbi5jIENPTV9Jbml0RmlsZXN5c3RlbVxuICovXG5leHBvcnQgZnVuY3Rpb24gY29tR2FtZURpcklzVmFsaWQobmFtZTogdW5rbm93bik6IG5hbWUgaXMgc3RyaW5nIHtcbiAgcmV0dXJuIHR5cGVvZiBuYW1lID09PSBcInN0cmluZ1wiICYmXG4gICAgQ09NX0dBTUVESVJfTkFNRS50ZXN0KG5hbWUpICYmXG4gICAgQ09NX1JFU0VSVkVEX0dBTUVESVJTLmluY2x1ZGVzKG5hbWUudG9Mb3dlckNhc2UoKSkgPT09IGZhbHNlO1xufVxuXG5jb25zdCBNQVBfUEFUSCA9XG4gIC9ebWFwc1xcLyg/OltBLVphLXowLTlfLV0rXFwvKSpbQS1aYS16MC05Xy1dKyg/OlxcLltBLVphLXowLTlfLV0rKSpcXC5ic3AkL2k7XG5cbi8qKlxuICogV2hldGhlciBhIHdvcmxkIG1vZGVsIG5hbWUgYSBzZXJ2ZXIgc2VudCAoc2VydmVyaW5mbydzIGZpcnN0IG1vZGVsXG4gKiBwcmVjYWNoZSwgXCJtYXBzLzxuYW1lPi5ic3BcIikgaXMgc2FmZSB0byBmZXRjaCBvciByZWFkIHdoZW4gdGhpcyBjbGllbnRcbiAqIGRvZXNuJ3QgaGF2ZSBpdCB5ZXQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiB1cmxDZmdNYXBQYXRoSXNTYWZlKG5hbWU6IHVua25vd24pOiBuYW1lIGlzIHN0cmluZyB7XG4gIHJldHVybiB0eXBlb2YgbmFtZSA9PT0gXCJzdHJpbmdcIiAmJiBuYW1lLmxlbmd0aCA8IE1BWF9RUEFUSF9MSU1JVCAmJlxuICAgIE1BUF9QQVRILnRlc3QobmFtZSk7XG59XG5cbi8vIEEgYmFja3NsYXNoIGlzIGEgc2xhc2ggdG8gdGhlIFVSTCBwYXJzZXIsICclJyBjYW4gc3BlbGwgXCIuLlwiLCAnOicgc3RhcnRzIGFcbi8vIHNjaGVtZSwgJz8nIGFuZCAnIycgZW5kIHRoZSBwYXRoLCBhbmQgdGhlIHBhcnNlciBkcm9wcyBjb250cm9sIGNoYXJhY3RlcnNcbmNvbnN0IEFTU0VUX1BBVEhfRk9SQklEREVOID0gL1tcXFxcOiU/I1xccHtDY31dL3U7XG5cbi8qKlxuICogV2hldGhlciBhIG5hbWUgdGhhdCBhIG1hcCBvciBhIHNlcnZlciBnYXZlIChhIHNreWJveCwgYSBtb2RlbCkgaXMgc2FmZSB0b1xuICogcHV0IGluIHRoZSBwYXRoIG9mIGEgZmlsZSB0aGlzIGNsaWVudCBmZXRjaGVzIG9yIHJlYWRzOiBhIHJlbGF0aXZlIHBhdGhcbiAqIHdpdGggbm8gXCIuXCIgb3IgXCIuLlwiIHNlZ21lbnQsIG5vIHNjaGVtZSBhbmQgbm8gb3RoZXIgb3JpZ2luLiBXaWRlciB0aGFuXG4gKiB1cmxDZmdNYXBQYXRoSXNTYWZlLCBzaW5jZSBtb2RzIG5hbWUgdGhlc2UgZmlsZXMgZnJlZWx5LlxuICovXG5leHBvcnQgZnVuY3Rpb24gdXJsQ2ZnQXNzZXRQYXRoSXNTYWZlKG5hbWU6IHN0cmluZyk6IGJvb2xlYW4ge1xuICBpZiAoQVNTRVRfUEFUSF9GT1JCSURERU4udGVzdChuYW1lKSkgcmV0dXJuIGZhbHNlO1xuICByZXR1cm4gbmFtZS5zcGxpdChcIi9cIikuZXZlcnkoKHNlZ21lbnQpID0+XG4gICAgc2VnbWVudCAhPT0gXCJcIiAmJiBzZWdtZW50ICE9PSBcIi5cIiAmJiBzZWdtZW50ICE9PSBcIi4uXCJcbiAgKTtcbn1cblxuLyoqIFRydWUgZm9yIHdoYXQgc3lzRXJyb3IgdGhyb3dzICh0aGUgYnJvd3NlcidzOyB0aGUgc2VydmVyJ3MgZXhpdHMpLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c0lzRmF0YWxFcnJvcihlcnJvcjogdW5rbm93bik6IGVycm9yIGlzIFN5c0Vycm9yIHtcbiAgcmV0dXJuIGVycm9yIGluc3RhbmNlb2YgU3lzRXJyb3I7XG59XG5cbi8vIExPQkJZIEFERFJFU1MgKHdlYiBvbmx5LCBubyBDIGNvdW50ZXJwYXJ0KVxuLy9cbi8vIFRoZSBwYWdlJ3MgP3NlcnZlcj0gcGFyYW1ldGVyIG5hbWVzIHRoZSBtdWx0aXBsYXllciBsb2JieS4gSXQgY29tZXMgZnJvbSBhXG4vLyBsaW5rIGFueW9uZSBjYW4gY3JhZnQsIGFuZCB0aGUgbWVudXMgYW5kIHRoZSBhdXRvLWpvaW4gdHVybiBpdCBpbnRvIGFcbi8vIGBjb25uZWN0IFwiLi4uXCJgIGxpbmUgZm9yIHRoZSBjb21tYW5kIGJ1ZmZlciwgc28gaXQgaXMgY2hlY2tlZCBoZXJlOiBhIGBcImBcbi8vIHdvdWxkIGVuZCB0aGUgcXVvdGVkIGFyZ3VtZW50LCBhbmQgYSBgO2Agb3IgbmV3bGluZSB3b3VsZCBzdGFydCBhIG5ld1xuLy8gY29tbWFuZC5cblxuLy8gQSBob3N0bmFtZSBhZnRlciBVUkwgcGFyc2luZyAobG93ZXJjYXNlLCBJRE4gYXMgcHVueWNvZGUpLCBvciBhbiBJUHY2IGxpdGVyYWwuXG5jb25zdCBfbG9iYnlIb3N0UGF0dGVybiA9IC9eKD86W2EtejAtOV8tXStcXC4pKlthLXowLTlfLV0rJHxeXFxbWzAtOWEtZjouXStcXF0kLztcbi8vIEFueXRoaW5nIHRoYXQgY291bGQgZW5kIGEgcXVvdGVkIGFyZ3VtZW50IG9yIGEgY29tbWFuZCBsaW5lLlxuY29uc3QgX3Vuc2FmZUNvbW1hbmRDaGFycyA9IC9bXCInO1xcXFxcXHNcXHB7Q2N9XS91O1xuLy8gQSBsb2JieSdzIHBhdGggKGUuZy4gL21wKTogcGxhaW4gc2VnbWVudHMgb25seS5cbmNvbnN0IF9sb2JieVBhdGhQYXR0ZXJuID0gL14oPzpcXC9bQS1aYS16MC05Ll9+LV0rKSpcXC8/JC87XG5cbi8qKlxuICogUmV0dXJucyByYXcgYXMgJ3dzczovL2hvc3RbOnBvcnRdL3BhdGgnIChvciB3czovLyksIHdpdGhvdXQgYSB0cmFpbGluZyBzbGFzaCxcbiAqIGlmIGl0IG5hbWVzIGEgbG9iYnk6IGEgd3M6Ly8gb3Igd3NzOi8vIFVSTCB3aXRoIGEgcGF0aCBvZiBwbGFpbiBzZWdtZW50cyBhbmRcbiAqIG5vIHVzZXIgaW5mbywgcXVlcnkgb3IgZnJhZ21lbnQuIFJldHVybnMgbnVsbCBmb3IgYW55dGhpbmcgZWxzZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c1BhcnNlTG9iYnlVUkwocmF3OiB1bmtub3duKTogc3RyaW5nIHwgbnVsbCB7XG4gIGlmIChcbiAgICB0eXBlb2YgcmF3ICE9PSBcInN0cmluZ1wiIHx8IHJhdy5sZW5ndGggPT09IDAgfHwgX3Vuc2FmZUNvbW1hbmRDaGFycy50ZXN0KHJhdylcbiAgKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cblxuICBsZXQgdTogVVJMO1xuICB0cnkge1xuICAgIHUgPSBuZXcgVVJMKHJhdyk7XG4gIH0gY2F0Y2gge1xuICAgIHJldHVybiBudWxsO1xuICB9XG5cbiAgaWYgKFxuICAgICh1LnByb3RvY29sICE9PSBcIndzczpcIiAmJiB1LnByb3RvY29sICE9PSBcIndzOlwiKSB8fCB1LnVzZXJuYW1lICE9PSBcIlwiIHx8XG4gICAgdS5wYXNzd29yZCAhPT0gXCJcIlxuICApIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuICBpZiAoXG4gICAgdS5zZWFyY2ggIT09IFwiXCIgfHwgdS5oYXNoICE9PSBcIlwiIHx8XG4gICAgX2xvYmJ5UGF0aFBhdHRlcm4udGVzdCh1LnBhdGhuYW1lKSA9PT0gZmFsc2VcbiAgKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgaWYgKF9sb2JieUhvc3RQYXR0ZXJuLnRlc3QodS5ob3N0bmFtZSkgPT09IGZhbHNlKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cblxuICByZXR1cm4gdS5wcm90b2NvbCArIFwiLy9cIiArIHUuaG9zdCArIHUucGF0aG5hbWUucmVwbGFjZSgvXFwvKyQvLCBcIlwiKTtcbn1cblxubGV0IHBhZ2VCYXNlOiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbmxldCBwYWdlR2FtZXM6IHJlYWRvbmx5IHN0cmluZ1tdID0gW107XG5cbi8qKlxuICogVGhlIGNvbnRlbnQgdGhlIHBhZ2UgcnVucywgd2hpY2ggaXRzIHJvb21zIGFuZCB0aGVpciBsaW5rcyBuZWVkOiBpdHMgP2Jhc2U9XG4gKiBuYW1lIGFuZCB0aGUgP2dhbWU9IGRpcmVjdG9yaWVzIG1vdW50ZWQgb3ZlciBpdFxuICovXG5leHBvcnQgZnVuY3Rpb24gc3lzU2V0UGFnZUNvbnRlbnQoXG4gIGJhc2U6IHN0cmluZyB8IG51bGwsXG4gIGdhbWVzOiByZWFkb25seSBzdHJpbmdbXSA9IFtdLFxuKTogdm9pZCB7XG4gIHBhZ2VCYXNlID0gYmFzZTtcbiAgcGFnZUdhbWVzID0gZ2FtZXM7XG59XG5cbi8qKlxuICogV2hhdCBhIHBhZ2UgZ2l2ZXMgdGhlIGVuZ2luZSB0byByZWFkIGFuZCBjaGFuZ2UgaXRzIGFkZHJlc3MgKHdlYiBvbmx5OyBhXG4gKiBzZXJ2ZXIgYW5kIGEgaGVhZGxlc3MgcnVuIGhhdmUgbm9uZSkuIHNyYy9wbGF0Zm9ybS9icm93c2VyL3BhZ2UudHMgZmlsbHMgaXQuXG4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgU3lzUGFnZSB7XG4gIC8qKiBUaGUgcGFnZSdzIG9yaWdpbiBhbmQgcGF0aCwgd2l0aG91dCBhIHF1ZXJ5OiBcImh0dHBzOi8vaG9zdC9wbGF5L1wiICovXG4gIGJhc2UoKTogc3RyaW5nO1xuICAvKiogVGhlIHBhZ2UncyBxdWVyeSwgd2l0aCBpdHMgXCI/XCIsIG9yIFwiXCIgd2l0aG91dCBvbmUgKi9cbiAgc2VhcmNoKCk6IHN0cmluZztcbiAgLyoqIFB1dHMgdXJsIGluIHRoZSBhZGRyZXNzIGJhciwgd2l0aG91dCBhIG5hdmlnYXRpb24gKi9cbiAgcmVwbGFjZVVSTCh1cmw6IHN0cmluZyk6IHZvaWQ7XG4gIC8qKiBHb2VzIHRvIHVybCwgbGVhdmluZyB0aGUgcGFnZSAqL1xuICBvcGVuVVJMKHVybDogc3RyaW5nKTogdm9pZDtcbn1cblxuY29uc3Qgbm9QYWdlOiBTeXNQYWdlID0ge1xuICBiYXNlOiAoKSA9PiBcIlwiLFxuICBzZWFyY2g6ICgpID0+IFwiXCIsXG4gIHJlcGxhY2VVUkw6ICgpID0+IHt9LFxuICBvcGVuVVJMOiAoKSA9PiB7fSxcbn07XG5cbmxldCBwYWdlOiBTeXNQYWdlID0gbm9QYWdlO1xuXG4vKiogUmVnaXN0ZXJzIHRoZSBwYWdlJ3MgaG9va3MsIG9yIHdpdGggbnVsbCBnb2VzIGJhY2sgdG8gaGF2aW5nIG5vbmUgKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNTZXRQYWdlKGhvb2tzOiBTeXNQYWdlIHwgbnVsbCk6IHZvaWQge1xuICBwYWdlID0gaG9va3MgPz8gbm9QYWdlO1xufVxuXG4vKiogT25lIHBhcmFtZXRlciBvZiB0aGUgcGFnZSdzIHF1ZXJ5LCBvciBudWxsIHdpdGhvdXQgaXQgKG9yIGEgcGFnZSkgKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNQYWdlUGFyYW0obmFtZTogc3RyaW5nKTogc3RyaW5nIHwgbnVsbCB7XG4gIHJldHVybiBuZXcgVVJMU2VhcmNoUGFyYW1zKHBhZ2Uuc2VhcmNoKCkpLmdldChuYW1lKTtcbn1cblxuLyoqIFB1dHMgdXJsIGluIHRoZSBhZGRyZXNzIGJhciwgdG8gc2hhcmUuIERvZXMgbm90aGluZyBvdXRzaWRlIGEgcGFnZSAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c1BhZ2VSZXBsYWNlVVJMKHVybDogc3RyaW5nKTogdm9pZCB7XG4gIHBhZ2UucmVwbGFjZVVSTCh1cmwpO1xufVxuXG4vKiogR29lcyB0byB1cmwuIERvZXMgbm90aGluZyBvdXRzaWRlIGEgcGFnZSAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c1BhZ2VPcGVuVVJMKHVybDogc3RyaW5nKTogdm9pZCB7XG4gIHBhZ2Uub3BlblVSTCh1cmwpO1xufVxuXG4vKipcbiAqIFRoZSBwYWdlJ3MgYWRkcmVzcyB3aXRoIHF1ZXJ5IGFzIGl0cyBxdWVyeSAobm8gXCI/XCIgaW4gaXQpLCBvciB3aGF0IHF1ZXJ5XG4gKiBhbG9uZSBtYWtlcyBvdXRzaWRlIGEgcGFnZVxuICovXG5leHBvcnQgZnVuY3Rpb24gc3lzUGFnZUxpbmsocXVlcnk6IHN0cmluZyk6IHN0cmluZyB7XG4gIHJldHVybiBwYWdlLmJhc2UoKSArIChxdWVyeS5sZW5ndGggPiAwID8gXCI/XCIgKyBxdWVyeSA6IFwiXCIpO1xufVxuXG4vKipcbiAqIFRoZSBwYWdlIFVSTCB0byBwdXQgaW4gdGhlIGFkZHJlc3MgYmFyOiByb29tPSB3aGVuIHJvb21JZCBpcyBnaXZlbiwgZ2FtZT1cbiAqIGZvciB3aGF0IHRoZSBwYWdlIG1vdW50ZWQgKGEgbGF1bmNoIGNhbiBsZWF2ZSBvdXQgdGhlIGN1cnJlbnQgVVJMJ3MpLCBiYXNlPVxuICogKGEgbGF1bmNoZXIgY2hvaWNlIGlzbid0IGluIHRoZSBjdXJyZW50IFVSTCkgd2l0aCBlaXRoZXIsIHNpbmNlIGdhbWU9IGFsb25lXG4gKiBtZWFucyBpZCdzIGRhdGEsIGFuZCB0aGUgY3VycmVudCBVUkwncyBzZXJ2ZXI9OiB3aG9ldmVyIG9wZW5zIGEgc2hhcmVkIGxpbmtcbiAqIG5lZWRzIHRoZSBzYW1lIGdhbWUgYW5kIGxvYmJ5LiBzZXJ2ZXI9IGlzIGtlcHQgb25seSB3aGVuIGl0IGlzIGEgdmFsaWQgbG9iYnlcbiAqIGFkZHJlc3MuIE90aGVyIHBhcmFtZXRlcnMgYXJlIGRyb3BwZWQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNQYWdlVVJMKHJvb21JZD86IHN0cmluZyB8IG51bGwpOiBzdHJpbmcge1xuICBjb25zdCBwYXJhbXMgPSBuZXcgVVJMU2VhcmNoUGFyYW1zKCk7XG4gIGNvbnN0IGluUm9vbSA9IHJvb21JZCAhPT0gbnVsbCAmJiByb29tSWQgIT09IHVuZGVmaW5lZCAmJiByb29tSWQgIT09IFwiXCI7XG4gIGlmIChpblJvb20pIHBhcmFtcy5zZXQoXCJyb29tXCIsIHJvb21JZCk7XG4gIGlmIChwYWdlQmFzZSAhPT0gbnVsbCAmJiAoaW5Sb29tIHx8IHBhZ2VHYW1lcy5sZW5ndGggPiAwKSkge1xuICAgIHBhcmFtcy5zZXQoXCJiYXNlXCIsIHBhZ2VCYXNlKTtcbiAgfVxuICBmb3IgKGNvbnN0IGdhbWUgb2YgcGFnZUdhbWVzKSBwYXJhbXMuYXBwZW5kKFwiZ2FtZVwiLCBnYW1lKTtcbiAgY29uc3Qgc2VydmVyID0gc3lzUGFnZVBhcmFtKFwic2VydmVyXCIpO1xuICBpZiAoc2VydmVyICE9PSBudWxsICYmIHN5c1BhcnNlTG9iYnlVUkwoc2VydmVyKSAhPT0gbnVsbCkge1xuICAgIHBhcmFtcy5zZXQoXCJzZXJ2ZXJcIiwgc2VydmVyKTtcbiAgfVxuICByZXR1cm4gc3lzUGFnZUxpbmsocGFyYW1zLnRvU3RyaW5nKCkpO1xufVxuXG5sZXQga2VlcEdhbWVVUkwgPSBmYWxzZTtcblxuLyoqXG4gKiBXZWItb25seTogdHJ1ZSB3aGVuIHRoZSBuZXh0IGdhbWUgdG8gc3RhcnQgaXMgYSBob3N0J3Mgb3duIG1hcCBicmluZ2luZyBpdHNcbiAqIHJvb20gYmFjayAoYXBwcy93ZWIvc3JjL2xvc3NfcmVzdW1lLnRzKSwgc28gdGhhdCBhIHJlbG9hZCBhc2tzIGZvciB0aGUgcm9vbVxuICogYWdhaW4uIFRoZSBuZXh0IHN5c0xlYXZlR2FtZVVSTCBzcGVuZHMgaXQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNLZWVwR2FtZVVSTChrZWVwOiBib29sZWFuKTogdm9pZCB7XG4gIGtlZXBHYW1lVVJMID0ga2VlcDtcbn1cblxuLyoqXG4gKiBUYWtlID9yb29tPSBhbmQgP2Nvbm5lY3Q9IG91dCBvZiB0aGUgYWRkcmVzcyBiYXIsIHNvIHRoYXQgYSByZWxvYWQgZG9lc24ndFxuICogZ28gYmFjayB0byBhIGdhbWUgdGhlIHBsYXllciBoYXMgbGVmdC4gRG9lcyBub3RoaW5nIHdpdGhvdXQgZWl0aGVyLCBvclxuICogb25jZSBhZnRlciBzeXNLZWVwR2FtZVVSTC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c0xlYXZlR2FtZVVSTCgpOiB2b2lkIHtcbiAgY29uc3Qga2VlcCA9IGtlZXBHYW1lVVJMO1xuICBrZWVwR2FtZVVSTCA9IGZhbHNlO1xuICBpZiAoa2VlcCA9PT0gZmFsc2UgJiYgL1s/Jl0oPzpyb29tfGNvbm5lY3QpPS8udGVzdChwYWdlLnNlYXJjaCgpKSkge1xuICAgIHBhZ2UucmVwbGFjZVVSTChzeXNQYWdlVVJMKG51bGwpKTtcbiAgfVxufVxuXG4vKiogVGhlIGJhc2Ugc3lzU2V0UGFnZUNvbnRlbnQgd2FzIGdpdmVuLCBvciBudWxsIG91dHNpZGUgYSBicm93c2VyJ3MgcGFnZSAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c1BhZ2VCYXNlKCk6IHN0cmluZyB8IG51bGwge1xuICByZXR1cm4gcGFnZUJhc2U7XG59XG5cbi8qKiBXaGV0aGVyIHRoZSBwYWdlIHJ1bnMgdGhpcyBiYXNlIHdpdGggdGhlc2UgZ2FtZSBkaXJlY3RvcmllcyBvdmVyIGl0ICovXG5leHBvcnQgZnVuY3Rpb24gc3lzUGFnZUhhc0NvbnRlbnQoXG4gIGJhc2U6IHN0cmluZyxcbiAgZ2FtZXM6IHJlYWRvbmx5IHN0cmluZ1tdLFxuKTogYm9vbGVhbiB7XG4gIHJldHVybiBwYWdlQmFzZSA9PT0gYmFzZSAmJiBwYWdlR2FtZXMubGVuZ3RoID09PSBnYW1lcy5sZW5ndGggJiZcbiAgICBnYW1lcy5ldmVyeSgoZ2FtZSwgaSkgPT4gZ2FtZSA9PT0gcGFnZUdhbWVzW2ldKTtcbn1cblxuLy8gQ29ubmVjdGlvbnMgYW5kIHJlZnVzZWQgam9pbnMgZG9uJ3QgY29tZSB0aGlzIHdheTogam9pbl9sb2cudHNcbmNvbnN0IF9xdWlldExvZ0FsbG93UGF0dGVybnM6IHJlYWRvbmx5IFJlZ0V4cFtdID0gW1xuICAvXkdhbWUgbW9kdWxlOiAvLFxuICAvXldhcm5pbmc6IG5vIGdhbWUgbW9kdWxlIC8sXG4gIC9eQ2xpZW50IC4qKGNvbm5lY3RlZHxyZW1vdmVkKVxcYi8sXG4gIC9eU3Bhd25pbmcgc2VydmVyIGZvciBtYXA6LyxcbiAgL15TcGF3blNlcnZlcjovLFxuICAvXlNlcnZlciBpbml0aWFsaXplZCEvLFxuICAvXkhvc3RfU2VydmVyRnJhbWUgZXJyb3I6LyxcbiAgL15TVl9SZWFkQ2xpZW50TWVzc2FnZTovLFxuICAvXlVuaGFuZGxlZCBwcm9taXNlIHJlamVjdGlvbjovLFxuICAvXldlYlNvY2tldCBzZXJ2ZXIgbGlzdGVuaW5nIC8sXG4gIC9eTkVUX0luaXQgY29tcGxldGUvLFxuICAvXlxcW0hlYXJ0YmVhdFxcXS8sXG4gIC9eSG9zdF9FcnJvci8sXG4gIC9eRmFpbGVkIHRvIHN0YXJ0IFdlYlNvY2tldCBsaXN0ZW5lci8sXG4gIC8gaXMgZmxvb2RpbmcgbW92ZXM7IGlnbm9yaW5nIHRoZSBleGNlc3MkLyxcbl07XG5cbmZ1bmN0aW9uIF9pc0Rlbm9SdW50aW1lKCk6IGJvb2xlYW4ge1xuICByZXR1cm4gdHlwZW9mIERlbm8gIT09IFwidW5kZWZpbmVkXCIgJiYgRGVuby52ZXJzaW9uICE9IG51bGw7XG59XG5cbmZ1bmN0aW9uIF9mb3JtYXRQcmludGYoZm10OiB1bmtub3duLCBhcmdzOiByZWFkb25seSB1bmtub3duW10pOiBzdHJpbmcge1xuICBpZiAoYXJncy5sZW5ndGggPT09IDApIHJldHVybiBTdHJpbmcoZm10KTtcblxuICBsZXQgcmVzdWx0ID0gU3RyaW5nKGZtdCk7XG4gIGxldCBpbmRleCA9IDA7XG4gIHJlc3VsdCA9IHJlc3VsdC5yZXBsYWNlKC8lW3NkaWZdL2csICgpID0+IHtcbiAgICBpZiAoaW5kZXggPj0gYXJncy5sZW5ndGgpIHJldHVybiBcIlwiO1xuICAgIHJldHVybiBTdHJpbmcoYXJnc1tpbmRleCsrXSk7XG4gIH0pO1xuXG4gIGlmIChpbmRleCA8IGFyZ3MubGVuZ3RoKSB7XG4gICAgcmVzdWx0ICs9IFwiIFwiICsgYXJncy5zbGljZShpbmRleCkubWFwKFN0cmluZykuam9pbihcIiBcIik7XG4gIH1cblxuICByZXR1cm4gcmVzdWx0O1xufVxuXG5mdW5jdGlvbiBfc2hvdWxkUHJpbnRMaW5lKGxpbmU6IHN0cmluZyk6IGJvb2xlYW4ge1xuICBpZiAoX2lzRGVub1J1bnRpbWUoKSAhPT0gdHJ1ZSkgcmV0dXJuIHRydWU7XG5cbiAgY29uc3QgcXVpZXRMb2dzID0gKGdsb2JhbFRoaXMgYXMgeyBfX0lDQVJPX1FVSUVUX0xPR1M/OiB1bmtub3duIH0pXG4gICAgLl9fSUNBUk9fUVVJRVRfTE9HUyA9PT0gdHJ1ZTtcbiAgaWYgKHF1aWV0TG9ncyAhPT0gdHJ1ZSkgcmV0dXJuIHRydWU7XG5cbiAgY29uc3QgdHJpbW1lZCA9IGxpbmUudHJpbSgpO1xuICBpZiAodHJpbW1lZC5sZW5ndGggPT09IDApIHJldHVybiBmYWxzZTtcblxuICBmb3IgKGNvbnN0IHBhdHRlcm4gb2YgX3F1aWV0TG9nQWxsb3dQYXR0ZXJucykge1xuICAgIGlmIChwYXR0ZXJuLnRlc3QodHJpbW1lZCkpIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG4vKiogQHNlZSBXaW5RdWFrZS9zeXNfd2luLmMgU3lzX1ByaW50ZiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c1ByaW50ZihmbXQ6IHN0cmluZywgLi4uYXJnczogdW5rbm93bltdKTogdm9pZCB7XG4gIGNvbnN0IGxpbmUgPSBfZm9ybWF0UHJpbnRmKGZtdCwgYXJncyk7XG4gIGlmIChfc2hvdWxkUHJpbnRMaW5lKGxpbmUpICE9PSB0cnVlKSByZXR1cm47XG4gIC8vIGNvbnNvbGUubG9nIGFkZHMgaXRzIG93biBuZXdsaW5lLCBzbyBkcm9wIHRoZSBvbmUgdGhlIGNhbGxlciBlbmRlZCB3aXRoXG4gIGNvbnNvbGUubG9nKGxpbmUuZW5kc1dpdGgoXCJcXG5cIikgPyBsaW5lLnNsaWNlKDAsIC0xKSA6IGxpbmUpO1xufVxuXG4vLyBERVRFUk1JTklTTSBIT09LU1xuLy9cbi8vIE5vdCBpbiBpZCdzIEMuIEEgbG9ja3N0ZXAgZHJpdmVyIChhbiBhZ2VudCwgYSBidWctcmVwb3J0XG4vLyByZXBsYXkpIG5lZWRzIGEgcnVuIHRvIGJlIHJlcHJvZHVjaWJsZSBmcm9tIGEgc2VlZCBhbmQgYW4gYWN0aW9uIGxvZywgc28gdGhlXG4vLyBjbG9jayBhbmQgdGhlIHNlcnZlcidzIGdhbWVwbGF5IHJhbmRvbW5lc3MgY2FuIGJlIHB1dCB1bmRlciBpdHMgY29udHJvbC5cbi8vIEJvdGggYXJlIG9wdC1pbjogd2l0aCBuZWl0aGVyIHNldCwgYmVoYXZpb3VyIGlzIHVuY2hhbmdlZC5cblxubGV0IF9jbG9ja092ZXJyaWRlOiBDbG9ja0ZuIHwgbnVsbCA9IG51bGw7XG5cbi8qKlxuICogTWFrZXMgc3lzRmxvYXRUaW1lIGFuZCBzeXNEb3VibGVUaW1lIHJldHVybiBmbigpIChzZWNvbmRzKSBpbnN0ZWFkIG9mIHRoZVxuICogd2FsbCBjbG9jazsgbnVsbCByZXN0b3JlcyB0aGUgd2FsbCBjbG9jay4gQSBsb2Nrc3RlcCBkcml2ZXIga2VlcHMgaXRzIG93blxuICogdGltZSBhbmQgcGFzc2VzIHRoZSBtYXRjaGluZyBmcmFtZSB0aW1lIHRvIGhvc3RGcmFtZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c1NldENsb2NrT3ZlcnJpZGUoZm46IENsb2NrRm4gfCBudWxsKTogdm9pZCB7XG4gIGlmIChmbiAhPT0gbnVsbCAmJiB0eXBlb2YgZm4gIT09IFwiZnVuY3Rpb25cIikge1xuICAgIHRocm93IG5ldyBUeXBlRXJyb3IoXCJTeXNfU2V0Q2xvY2tPdmVycmlkZTogZXhwZWN0ZWQgYSBmdW5jdGlvbiBvciBudWxsXCIpO1xuICB9XG4gIF9jbG9ja092ZXJyaWRlID0gZm47XG59XG5cbi8qKiBAc2VlIFdpblF1YWtlL3N5c193aW4uYyBTeXNfRmxvYXRUaW1lICovXG5leHBvcnQgZnVuY3Rpb24gc3lzRmxvYXRUaW1lKCk6IG51bWJlciB7XG4gIGlmIChfY2xvY2tPdmVycmlkZSAhPT0gbnVsbCkge1xuICAgIHJldHVybiBfY2xvY2tPdmVycmlkZSgpO1xuICB9XG4gIHJldHVybiBwZXJmb3JtYW5jZS5ub3coKSAvIDEwMDAuMDtcbn1cblxuLyoqIEBzZWUgUVcvY2xpZW50L3N5c193aW4uYyBTeXNfRG91YmxlVGltZSAqL1xuZXhwb3J0IGZ1bmN0aW9uIHN5c0RvdWJsZVRpbWUoKTogbnVtYmVyIHtcbiAgaWYgKF9jbG9ja092ZXJyaWRlICE9PSBudWxsKSB7XG4gICAgcmV0dXJuIF9jbG9ja092ZXJyaWRlKCk7XG4gIH1cbiAgcmV0dXJuIHBlcmZvcm1hbmNlLm5vdygpIC8gMTAwMC4wO1xufVxuXG4vLyBzZmMzMiBzdGF0ZSAoZm91ciAzMi1iaXQgd29yZHMpOyBfcmFuZG9tU2VlZGVkIGZhbHNlIG1lYW5zIE1hdGgucmFuZG9tXG5sZXQgX3JhbmRvbVNlZWRlZCA9IGZhbHNlO1xubGV0IF9yYW5kQSA9IDAsIF9yYW5kQiA9IDAsIF9yYW5kQyA9IDAsIF9yYW5kRCA9IDA7XG5cbi8qKlxuICogU2VydmVyLXNpZGUgZ2FtZXBsYXkgcmFuZG9tbmVzcywgMCA8PSBudW0gPCAxOiBRdWFrZUMgcmFuZG9tKCkgKHBmUmFuZG9tKVxuICogYW5kIG1vbnN0ZXIgY2hhc2UgbW92ZXMgKHN2TmV3Q2hhc2VEaXIsIHN2TW92ZVRvR29hbCkuXG4gKlxuICogRGVsaWJlcmF0ZSBkZXZpYXRpb246IFF1YWtlIGRyZXcgdGhlc2UgZnJvbSB0aGUgQyBsaWJyYXJ5J3MgcmFuZCgpLCB3aGljaFxuICogbm90aGluZyBvdXRzaWRlIHRoZSBlbmdpbmUgY291bGQgc2VlZC4gVGhlIHBvcnQgdXNlZCBNYXRoLnJhbmRvbTsgaXQgc3RpbGxcbiAqIGRvZXMgdW5sZXNzIHN5c1NldFJhbmRvbVNlZWQgaGFzIGJlZW4gY2FsbGVkLiBNYXRoLnJhbmRvbSBpcyBsb29rZWQgdXAgb25cbiAqIGVhY2ggY2FsbCwgc28gY29kZSB0aGF0IHN3YXBzIGl0ICh0b29scy9iZW5jaCkgc3RpbGwgY29udHJvbHMgdGhlIGRlZmF1bHQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNSYW5kb20oKTogbnVtYmVyIHtcbiAgaWYgKF9yYW5kb21TZWVkZWQgIT09IHRydWUpIHtcbiAgICByZXR1cm4gTWF0aC5yYW5kb20oKTtcbiAgfVxuXG4gIC8vIHNmYzMyIChDaHJpcyBEb3R5LUh1bXBocmV5J3MgU21hbGwgRmFzdCBDb3VudGluZyBnZW5lcmF0b3IpXG4gIGNvbnN0IHQgPSAoX3JhbmRBICsgX3JhbmRCIHwgMCkgKyBfcmFuZEQgfCAwO1xuICBfcmFuZEQgPSBfcmFuZEQgKyAxIHwgMDtcbiAgX3JhbmRBID0gX3JhbmRCIF4gX3JhbmRCID4+PiA5O1xuICBfcmFuZEIgPSBfcmFuZEMgKyAoX3JhbmRDIDw8IDMpIHwgMDtcbiAgX3JhbmRDID0gX3JhbmRDIDw8IDIxIHwgX3JhbmRDID4+PiAxMTtcbiAgX3JhbmRDID0gX3JhbmRDICsgdCB8IDA7XG4gIHJldHVybiAodCA+Pj4gMCkgLyA0Mjk0OTY3Mjk2O1xufVxuXG4vKipcbiAqIFNlZWRzIHN5c1JhbmRvbSB3aXRoIGEgMzItYml0IGludGVnZXIgKG90aGVyIG51bWJlcnMgYXJlIHRydW5jYXRlZCB0byBvbmUpO1xuICogbnVsbCBnb2VzIGJhY2sgdG8gTWF0aC5yYW5kb20uIFRoZSBzYW1lIHNlZWQgZ2l2ZXMgdGhlIHNhbWUgc2VxdWVuY2UuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzeXNTZXRSYW5kb21TZWVkKHNlZWQ6IG51bWJlciB8IG51bGwpOiB2b2lkIHtcbiAgaWYgKHNlZWQgPT09IG51bGwpIHtcbiAgICBfcmFuZG9tU2VlZGVkID0gZmFsc2U7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgaWYgKHR5cGVvZiBzZWVkICE9PSBcIm51bWJlclwiIHx8IE51bWJlci5pc0Zpbml0ZShzZWVkKSAhPT0gdHJ1ZSkge1xuICAgIHRocm93IG5ldyBUeXBlRXJyb3IoXCJTeXNfU2V0UmFuZG9tU2VlZDogZXhwZWN0ZWQgYSBmaW5pdGUgbnVtYmVyIG9yIG51bGxcIik7XG4gIH1cblxuICAvLyBzcGxpdG1peDMyIHNwcmVhZHMgdGhlIHNlZWQgb3ZlciB0aGUgc3RhdGUsIHNvIG5lYXJieSBzZWVkcyBkaXZlcmdlXG4gIGxldCBzID0gc2VlZCB8IDA7XG4gIGNvbnN0IG5leHQgPSAoKTogbnVtYmVyID0+IHtcbiAgICBzID0gcyArIDB4OWUzNzc5YjkgfCAwO1xuICAgIGxldCB6ID0gcztcbiAgICB6ID0gTWF0aC5pbXVsKHogXiB6ID4+PiAxNiwgMHgyMWYwYWFhZCk7XG4gICAgeiA9IE1hdGguaW11bCh6IF4geiA+Pj4gMTUsIDB4NzM1YTJkOTcpO1xuICAgIHJldHVybiB6IF4geiA+Pj4gMTU7XG4gIH07XG5cbiAgX3JhbmRBID0gbmV4dCgpO1xuICBfcmFuZEIgPSBuZXh0KCk7XG4gIF9yYW5kQyA9IG5leHQoKTtcbiAgX3JhbmREID0gMTtcbiAgX3JhbmRvbVNlZWRlZCA9IHRydWU7XG5cbiAgLy8gZGlzY2FyZCB0aGUgZmlyc3Qgb3V0cHV0cywgYXMgc2ZjMzIncyByZWZlcmVuY2Ugc2VlZGluZyBkb2VzXG4gIGZvciAobGV0IGkgPSAwOyBpIDwgMTI7IGkrKykge1xuICAgIHN5c1JhbmRvbSgpO1xuICB9XG59XG4iLCIvLyBPcmlnaW46IEljYXJvXG4vL1xuLy8gV2hpY2ggZmlsZSBvZiB0aGUgZ2FtZSBkYXRhIGZvbGRlciAoZGF0YV9kaXIudHMpIGFuc3dlcnMgYSBVUkwgdGhlIGJyb3dzZXJcbi8vIGFza3MgZm9yIHVuZGVyIC9zdGF0aWMvICh3ZWItb25seSwgbm8gQyBjb3VudGVycGFydCkuIFRoZSBWaXRlIGRldiBhbmRcbi8vIHByZXZpZXcgc2VydmVycyB1c2UgaXQgKHZpdGUuY29uZmlnLnRzKS5cblxuaW1wb3J0IHsgY29tR2FtZURpcklzVmFsaWQgfSBmcm9tIFwiLi4vc3lzLnRzXCI7XG5cbi8qKiBUaGUgZm9sZGVycyBvZiA8ZGF0YT4gdGhhdCBhcmUgbm90IGdhbWUgZGlyZWN0b3JpZXMgYnkgQ09NX0dhbWVEaXJJc1ZhbGlkLiAqL1xuY29uc3QgREFUQV9CQVNFUyA9IFtcImlkMVwiLCBcInJlcmVsZWFzZVwiLCBcImxpYnJlcXVha2VcIiwgXCJpY2Fyb1wiXTtcblxuLyoqIFdoZXRoZXIgYSBuYW1lIG1heSBzdGFydCBhIHBhdGggaW4gdGhlIGRhdGEgZm9sZGVyIGFzIGEgZ2FtZSBkaXJlY3RvcnkuICovXG5leHBvcnQgZnVuY3Rpb24gRGF0YURpcl9Jc0dhbWVEaXIobmFtZTogc3RyaW5nKTogYm9vbGVhbiB7XG4gIHJldHVybiBjb21HYW1lRGlySXNWYWxpZChuYW1lKSB8fFxuICAgIERBVEFfQkFTRVMuaW5jbHVkZXMoU3RyaW5nKG5hbWUpLnRvTG93ZXJDYXNlKCkpO1xufVxuXG4vKipcbiAqIFdoZXJlIHRoZSBkYXRhIGZvbGRlciBob2xkcyBhIGZpbGUgdGhlIGJyb3dzZXIgYXNrcyBmb3IgYXMgL3N0YXRpYy88cmVzdD5cbiAqIChyZXN0IGhhcyBiZWVuIHRocm91Z2ggU2VydmVfU2FmZVBhdGg6IG5vIGRvdCwgZW1wdHkgb3IgZG90LWRvdCBwYXJ0KS5cbiAqIFRoZSBicm93c2VyJ3MgbGF5b3V0czpcbiAqIC0gaWQxJ3MgcGFrcyAoc3RhdGljL3BhazAucGFrLCAuLi4pIGFyZSA8ZGF0YT4vaWQxL3BhazxOPi5wYWs7XG4gKiAtIGEgZ2FtZSBkaXJlY3Rvcnkgb3IgYmFzZSAocmVyZWxlYXNlLy4uLiwgbGlicmVxdWFrZS8uLi4sIGljYXJvLy4uLixcbiAqICAgaGlwbm90aWMvLi4uKSBpcyB0aGUgc2FtZSBwYXRoIGluIDxkYXRhPjtcbiAqIC0gYW55dGhpbmcgZWxzZSBpcyBhIGxvb3NlIGZpbGUgb2YgaWQxIChzdGF0aWMvbWFwcy9lMW0xLmJzcCxcbiAqICAgc3RhdGljL211c2ljL3RyYWNrMDIub2dnKTogPGRhdGE+L2lkMS88cmVzdD4uXG4gKiBSZXR1cm5zIHRoZSBjYW5kaWRhdGUgcGF0aHMsIGZpcnN0IG1hdGNoIHdpbnM7IG5vbmUgZm9yIGEgbmFtZSBvdXRzaWRlIHRoZVxuICogZGF0YSBmb2xkZXIncyBsYXlvdXQuIFBha3MgbWF0Y2ggaW4gYW55IGNhc2UgKFBBSzAuUEFLKSwgc2VlIERhdGFEaXJfRmluZC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIERhdGFEaXJfQ2FuZGlkYXRlcyhyZXN0OiBzdHJpbmcsIGRhdGE6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgaWYgKC9ecGFrXFxkK1xcLnBhayQvaS50ZXN0KHJlc3QpKSByZXR1cm4gW2RhdGEgKyBcImlkMS9cIiArIHJlc3RdO1xuICBjb25zdCBzbGFzaCA9IHJlc3QuaW5kZXhPZihcIi9cIik7XG4gIGNvbnN0IG91dDogc3RyaW5nW10gPSBbXTtcbiAgaWYgKHNsYXNoID4gMCAmJiBEYXRhRGlyX0lzR2FtZURpcihyZXN0LnNsaWNlKDAsIHNsYXNoKSkpIHtcbiAgICBvdXQucHVzaChkYXRhICsgcmVzdCk7XG4gIH1cbiAgY29uc3QgZmlyc3QgPSBzbGFzaCA+IDAgPyByZXN0LnNsaWNlKDAsIHNsYXNoKS50b0xvd2VyQ2FzZSgpIDogXCJcIjtcbiAgaWYgKERBVEFfQkFTRVMuaW5jbHVkZXMoZmlyc3QpID09PSBmYWxzZSkgb3V0LnB1c2goZGF0YSArIFwiaWQxL1wiICsgcmVzdCk7XG4gIHJldHVybiBvdXQ7XG59XG4iLCIvLyBHZW5lcmF0ZXMgZ2Z4L2NvbG9ybWFwLmxtcCBmcm9tIGEgcGFsZXR0ZSAod2ViLW9ubHkgdG9vbGluZyk6IDY0IGxpZ2h0XG4vLyBsZXZlbHMgb2YgMjU2IGNvbG91cnMsIDE2Mzg0IGJ5dGVzLiBSb3cgMCBpcyB0aGUgYnJpZ2h0ZXN0LCByb3cgNjMgYmxhY2ssXG4vLyBhbmQgdGhlIGNvbG91cnMgMjI0LTI1NSAoUXVha2UncyBmdWxsYnJpZ2h0cykgYXJlIG5ldmVyIHNoYWRlZCwgYXMgaW4gaWQncy5cbi8vXG4vLyBSb3cgbCBzY2FsZXMgZWFjaCBwYWxldHRlIGNvbG91ciBieSAoNjMgLSBsKSAvIDMyLCBzbyByb3cgMzIgaXMgYWxtb3N0IHRoZVxuLy8gcGFsZXR0ZSBpdHNlbGYsIHJvd3MgYWJvdmUgaXQgYnJpZ2h0ZW4gKGNsYW1wZWQgdG8gMjU1KSBhbmQgdGhlIGxhc3Qgcm93IGlzXG4vLyBibGFjaywgdGhlbiBtYXBzIHRoZSByZXN1bHQgdG8gdGhlIG5lYXJlc3QgcGFsZXR0ZSBjb2xvdXIgKHNxdWFyZWQgUkdCXG4vLyBkaXN0YW5jZSwgdGhlIGxvd2VzdCBpbmRleCB3aW5uaW5nIGEgdGllKS4gRml0dGVkIHRvIExpYnJlUXVha2UncyBjb2xvcm1hcCxcbi8vIHdob3NlIDE2Mzg0IGJ5dGVzIGl0IHJlcHJvZHVjZXMgZXhhY3RseSB3aGVuIGdpdmVuIFF1YWtlJ3MgcGFsZXR0ZSAodGhlIHNhbWVcbi8vIGJ5dGVzIGFzIExpYnJlUXVha2UncykuXG4vLyBJbnRlZ2VyIGFyaXRobWV0aWMgb25seSwgc28gZXZlcnkgZW5naW5lIGFuZCBwbGF0Zm9ybSBnaXZlcyB0aGUgc2FtZSBieXRlcy5cblxuZXhwb3J0IGNvbnN0IENPTE9STUFQX1NIQURFUyA9IDY0O1xuZXhwb3J0IGNvbnN0IENPTE9STUFQX0JZVEVTID0gQ09MT1JNQVBfU0hBREVTICogMjU2O1xuY29uc3QgRlVMTEJSSUdIVF9GSVJTVCA9IDIyNDtcblxuLyoqIHBhbGV0dGU6IDc2OCBieXRlcyBvZiBSR0IuIFJldHVybnMgdGhlIDE2Mzg0LWJ5dGUgY29sb3JtYXAuICovXG5leHBvcnQgZnVuY3Rpb24gQ29sb3JtYXBfQnVpbGQocGFsZXR0ZSkge1xuICBpZiAocGFsZXR0ZS5ieXRlTGVuZ3RoICE9PSA3NjgpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDb2xvcm1hcF9CdWlsZDogYSBwYWxldHRlIGlzIDc2OCBieXRlc1wiKTtcbiAgfVxuXG4gIGNvbnN0IG91dCA9IG5ldyBVaW50OEFycmF5KENPTE9STUFQX0JZVEVTKTtcbiAgZm9yIChsZXQgbGV2ZWwgPSAwOyBsZXZlbCA8IENPTE9STUFQX1NIQURFUzsgbGV2ZWwrKykge1xuICAgIGNvbnN0IG51bSA9IDYzIC0gbGV2ZWw7XG4gICAgZm9yIChsZXQgYyA9IDA7IGMgPCAyNTY7IGMrKykge1xuICAgICAgaWYgKGMgPj0gRlVMTEJSSUdIVF9GSVJTVCkge1xuICAgICAgICBvdXRbbGV2ZWwgKiAyNTYgKyBjXSA9IGM7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuXG4gICAgICAvLyByb3VuZCh2YWx1ZSAqIG51bSAvIDMyKSwgY2xhbXBlZFxuICAgICAgY29uc3QgciA9IE1hdGgubWluKDI1NSwgKHBhbGV0dGVbYyAqIDNdICogbnVtICsgMTYpID4+IDUpO1xuICAgICAgY29uc3QgZyA9IE1hdGgubWluKDI1NSwgKHBhbGV0dGVbYyAqIDMgKyAxXSAqIG51bSArIDE2KSA+PiA1KTtcbiAgICAgIGNvbnN0IGIgPSBNYXRoLm1pbigyNTUsIChwYWxldHRlW2MgKiAzICsgMl0gKiBudW0gKyAxNikgPj4gNSk7XG5cbiAgICAgIGxldCBiZXN0ID0gMDtcbiAgICAgIGxldCBiZXN0RGlzdCA9IEluZmluaXR5O1xuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyNTY7IGkrKykge1xuICAgICAgICBjb25zdCBkciA9IHBhbGV0dGVbaSAqIDNdIC0gcjtcbiAgICAgICAgY29uc3QgZGcgPSBwYWxldHRlW2kgKiAzICsgMV0gLSBnO1xuICAgICAgICBjb25zdCBkYiA9IHBhbGV0dGVbaSAqIDMgKyAyXSAtIGI7XG4gICAgICAgIGNvbnN0IGRpc3QgPSBkciAqIGRyICsgZGcgKiBkZyArIGRiICogZGI7XG4gICAgICAgIGlmIChkaXN0IDwgYmVzdERpc3QpIHtcbiAgICAgICAgICBiZXN0RGlzdCA9IGRpc3Q7XG4gICAgICAgICAgYmVzdCA9IGk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIG91dFtsZXZlbCAqIDI1NiArIGNdID0gYmVzdDtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gb3V0O1xufVxuIiwiLy8gVGhlIGJhc2UncyBgY29uY2hhcnNgIGx1bXAgKHdlYi1vbmx5IHRvb2xpbmcpOiB0aGUgY29uc29sZSdzIDEyOHgxMjggZm9udCwgMTZcbi8vIGJ5IDE2IGNlbGxzIG9mIDh4OCwgY2hhcmFjdGVyIGMgYXQgY29sdW1uIGMgJiAxNSwgcm93IGMgPj4gNCwgcmF3IHBhbGV0dGVcbi8vIGluZGljZXMgd2l0aCBubyBoZWFkZXIgKHRleHQudHMgX2xvYWRDaGFyc2V0IHJlYWRzIGl0IHNvKS4gSW5kZXggMCBpc1xuLy8gdHJhbnNwYXJlbnQuXG4vL1xuLy8gVGhlIGZpcnN0IGhhbGYgKDAtMTI3KSBpcyBJY2FybydzIG93biBwcmludGFibGUgQVNDSUksIGRyYXduIGFzIHRleHQgYml0bWFwc1xuLy8gKGNvbnRlbnQvYmFzZS9mb250cy9zbWFsbC5nbHlwaHMsIHBhcnNlZCBieSBnbHlwaHMuanMpLCBwbHVzIHRoZSBnbHlwaHMgUXVha2Unc1xuLy8gY29kZSBkcmF3cyBieSBudW1iZXIsIHdoaWNoIGFyZSBkcmF3biBoZXJlOlxuLy8gICAxMCwgMTEgICB0aGUgdGV4dCBjdXJzb3IncyB0d28gYmxpbmsgc3RhdGVzIChibGFuaywgYmxvY2spXG4vLyAgIDEyLCAxMyAgIHRoZSBtZW51IGN1cnNvcidzIHR3byBhbmltYXRpb24gc3RhdGVzIChhcnJvd3MpXG4vLyAgIDE2LCAxNyAgIGJyYWNrZXRzXG4vLyAgIDE4LTI3ICAgIGdvbGQgZGlnaXRzICh0aGUgc2NvcmVib2FyZClcbi8vICAgMjktMzEgICAgdGhlIGNvbnNvbGUncyBzZXBhcmF0b3IgYmFyIChsZWZ0IGNhcCwgbWlkZGxlLCByaWdodCBjYXApXG4vLyBUaGUgc2Vjb25kIGhhbGYgKDEyOC0yNTUpIGlzIHRoZSBmaXJzdCBoYWxmIHJlY29sb3VyZWQgKG1lbnUgdGV4dCwgdGhlXG4vLyBjb25zb2xlJ3MgaGlnaGxpZ2h0ZWQgdGV4dCksIGV4Y2VwdCAxMjgtMTMxLCB0aGUgbWVudSBzbGlkZXIncyBsZWZ0IGNhcCxcbi8vIGJhciwgcmlnaHQgY2FwIGFuZCBoYW5kbGUgKG1lbnUudHMgTV9EcmF3U2xpZGVyKS5cbi8vXG4vLyBJbmsgaW5kaWNlczogRHJhd19Db25iYWNrVmVyc2lvbiBzdGFtcHMgdGhlIHZlcnNpb24gdGV4dCBpbnRvIHRoZSBjb25zb2xlXG4vLyBiYWNrZ3JvdW5kIGFzIDB4NjAgKyBpbmRleCwgc28gdGhlIHBsYWluIGluayBtdXN0IHN0YXkgd2l0aGluIDEtMTUgKGdyZXlcbi8vIHJhbXApLiBUaGUgcGFsZXR0ZSBpcyBRdWFrZSdzLCBwaW5uZWQgYnkgdGhlIGJhc2UgYnVpbGQncyB0ZXN0cy5cblxuLyoqIFBsYWluIHRleHQ6IHdoaXRlIGluayBhbmQgYSBncmV5IHNoYWRvdyAocGFsZXR0ZSBpbmRpY2VzLCBncmV5IHJhbXApICovXG5leHBvcnQgY29uc3QgSU5LID0gMTU7XG5leHBvcnQgY29uc3QgU0hBRE9XID0gNTtcblxuLyoqIFJlY29sb3VyZWQgdGV4dCAob3JhbmdlIHJhbXApICovXG5leHBvcnQgY29uc3QgQ09MT1VSX0lOSyA9IDk1O1xuZXhwb3J0IGNvbnN0IENPTE9VUl9TSEFET1cgPSAyMTtcblxuLyoqIEdvbGQgZGlnaXRzICh5ZWxsb3cpICovXG5leHBvcnQgY29uc3QgR09MRF9JTksgPSAxMTE7XG5leHBvcnQgY29uc3QgR09MRF9TSEFET1cgPSAxMDE7XG5cbi8qKiBUaGUgY29kZXMgdGhlIHNvdXJjZSBtdXN0IGRlZmluZTogcHJpbnRhYmxlIEFTQ0lJICovXG5leHBvcnQgY29uc3QgR0xZUEhfRklSU1QgPSAweDIwO1xuZXhwb3J0IGNvbnN0IEdMWVBIX0xBU1QgPSAweDdlO1xuXG5jb25zdCBDRUxMID0gODtcbmNvbnN0IFNJREUgPSAxMjg7XG5cbi8qKiBUaHJvd3MgdW5sZXNzIHRoZSBzb3VyY2UgaG9sZHMgZXhhY3RseSB0aGUgcHJpbnRhYmxlIEFTQ0lJIGdseXBocyAqL1xuZnVuY3Rpb24gY2hlY2tHbHlwaHMoZ2x5cGhzKSB7XG4gIGZvciAoY29uc3QgY29kZSBvZiBnbHlwaHMua2V5cygpKSB7XG4gICAgaWYgKGNvZGUgPCBHTFlQSF9GSVJTVCB8fCBjb2RlID4gR0xZUEhfTEFTVCkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICBcIkNvbmNoYXJzX0J1aWxkOiBnbHlwaCBcIiArIGNvZGUgK1xuICAgICAgICAgIFwiIGlzIG5vdCBwcmludGFibGUgQVNDSUkgKHRoZSBvdGhlciBjb2RlcyBhcmUgZHJhd24gYnkgY29uY2hhcnMuanMpXCIsXG4gICAgICApO1xuICAgIH1cbiAgfVxuICBmb3IgKGxldCBjb2RlID0gR0xZUEhfRklSU1Q7IGNvZGUgPD0gR0xZUEhfTEFTVDsgY29kZSsrKSB7XG4gICAgaWYgKGdseXBocy5oYXMoY29kZSkgPT09IGZhbHNlKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJDb25jaGFyc19CdWlsZDogbWlzc2luZyBnbHlwaCBcIiArIGNvZGUpO1xuICAgIH1cbiAgfVxufVxuXG4vKiogQSBjZWxsOiA2NCB2YWx1ZXMsIDAgdHJhbnNwYXJlbnQsIDEgaW5rLCAyIHNoYWRvdyAqL1xuZnVuY3Rpb24gaW5rZWQoYml0cykge1xuICBjb25zdCBjZWxsID0gbmV3IFVpbnQ4QXJyYXkoQ0VMTCAqIENFTEwpO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IENFTEw7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgQ0VMTDsgeCsrKSB7XG4gICAgICBpZiAoYml0c1t5ICogQ0VMTCArIHhdID09PSAwKSBjb250aW51ZTtcbiAgICAgIGNlbGxbeSAqIENFTEwgKyB4XSA9IDE7XG4gICAgfVxuICB9XG4gIC8vIHRoZSBzaGFkb3cgZmFsbHMgb25lIHBpeGVsIGRvd24gYW5kIHJpZ2h0IG9mIHRoZSBpbmssIHdoZXJlIHRoZXJlIGlzIHJvb21cbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBDRUxMIC0gMTsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBDRUxMIC0gMTsgeCsrKSB7XG4gICAgICBpZiAoXG4gICAgICAgIGNlbGxbeSAqIENFTEwgKyB4XSA9PT0gMSAmJiBjZWxsWyh5ICsgMSkgKiBDRUxMICsgeCArIDFdID09PSAwXG4gICAgICApIHtcbiAgICAgICAgY2VsbFsoeSArIDEpICogQ0VMTCArIHggKyAxXSA9IDI7XG4gICAgICB9XG4gICAgfVxuICB9XG4gIHJldHVybiBjZWxsO1xufVxuXG4vKiogQnVpbGRzIGEgY2VsbCBmcm9tIHJvd3Mgb2YgdGV4dCAoJyMnIGluaykgKi9cbmZ1bmN0aW9uIGRyYXduKHJvd3MpIHtcbiAgY29uc3QgYml0cyA9IG5ldyBVaW50OEFycmF5KENFTEwgKiBDRUxMKTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBDRUxMOyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IENFTEw7IHgrKykge1xuICAgICAgYml0c1t5ICogQ0VMTCArIHhdID0gcm93c1t5XVt4XSA9PT0gXCIjXCIgPyAxIDogMDtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGJpdHM7XG59XG5cbi8qKiBUaGUgZ2x5cGhzIFF1YWtlJ3MgY29kZSBkcmF3cyBieSBudW1iZXIsIGFzIGJpdCBncmlkcyAobm8gc2hhZG93KSAqL1xuZnVuY3Rpb24gc3BlY2lhbHMoKSB7XG4gIGNvbnN0IG91dCA9IG5ldyBNYXAoKTtcbiAgb3V0LnNldChcbiAgICAxMSxcbiAgICBkcmF3bihbXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgXSksXG4gICk7XG4gIG91dC5zZXQoXG4gICAgMTIsXG4gICAgZHJhd24oW1xuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuIy4uLi4uLlwiLFxuICAgICAgXCIuIyMjLi4uLlwiLFxuICAgICAgXCIuIyMjIyMuLlwiLFxuICAgICAgXCIuIyMjIyMuLlwiLFxuICAgICAgXCIuIyMjLi4uLlwiLFxuICAgICAgXCIuIy4uLi4uLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgIF0pLFxuICApO1xuICBvdXQuc2V0KFxuICAgIDEzLFxuICAgIGRyYXduKFtcbiAgICAgIFwiLi4uLi4uLi5cIixcbiAgICAgIFwiLi4jLi4uLi5cIixcbiAgICAgIFwiLi4jIyMuLi5cIixcbiAgICAgIFwiLi4jIyMjIy5cIixcbiAgICAgIFwiLi4jIyMjIy5cIixcbiAgICAgIFwiLi4jIyMuLi5cIixcbiAgICAgIFwiLi4jLi4uLi5cIixcbiAgICAgIFwiLi4uLi4uLi5cIixcbiAgICBdKSxcbiAgKTtcbiAgb3V0LnNldChcbiAgICAyOSxcbiAgICBkcmF3bihbXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgICBcIi4uLi4jLi4uXCIsXG4gICAgICBcIi4uLi4jLi4uXCIsXG4gICAgICBcIi4uLi4jIyMjXCIsXG4gICAgICBcIi4uLi4jIyMjXCIsXG4gICAgICBcIi4uLi4jLi4uXCIsXG4gICAgICBcIi4uLi4jLi4uXCIsXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgXSksXG4gICk7XG4gIG91dC5zZXQoXG4gICAgMzAsXG4gICAgZHJhd24oW1xuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIjIyMjIyMjI1wiLFxuICAgICAgXCIjIyMjIyMjI1wiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgIF0pLFxuICApO1xuICBvdXQuc2V0KFxuICAgIDMxLFxuICAgIGRyYXduKFtcbiAgICAgIFwiLi4uLi4uLi5cIixcbiAgICAgIFwiLi4uIy4uLi5cIixcbiAgICAgIFwiLi4uIy4uLi5cIixcbiAgICAgIFwiIyMjIy4uLi5cIixcbiAgICAgIFwiIyMjIy4uLi5cIixcbiAgICAgIFwiLi4uIy4uLi5cIixcbiAgICAgIFwiLi4uIy4uLi5cIixcbiAgICAgIFwiLi4uLi4uLi5cIixcbiAgICBdKSxcbiAgKTtcbiAgcmV0dXJuIG91dDtcbn1cblxuLyoqIFRoZSBtZW51IHNsaWRlcidzIGZvdXIgcGllY2VzLCAxMjgtMTMxICovXG5mdW5jdGlvbiBzbGlkZXIoKSB7XG4gIGNvbnN0IG91dCA9IG5ldyBNYXAoKTtcbiAgb3V0LnNldChcbiAgICAxMjgsXG4gICAgZHJhd24oW1xuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuLi4uLiMuLlwiLFxuICAgICAgXCIuLi4uLiMuLlwiLFxuICAgICAgXCIuLi4uLiMjI1wiLFxuICAgICAgXCIuLi4uLiMjI1wiLFxuICAgICAgXCIuLi4uLiMuLlwiLFxuICAgICAgXCIuLi4uLiMuLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgIF0pLFxuICApO1xuICBvdXQuc2V0KFxuICAgIDEyOSxcbiAgICBkcmF3bihbXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIiMjIyMjIyMjXCIsXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgICBcIi4uLi4uLi4uXCIsXG4gICAgXSksXG4gICk7XG4gIG91dC5zZXQoXG4gICAgMTMwLFxuICAgIGRyYXduKFtcbiAgICAgIFwiLi4uLi4uLi5cIixcbiAgICAgIFwiLi4jLi4uLi5cIixcbiAgICAgIFwiLi4jLi4uLi5cIixcbiAgICAgIFwiIyMjLi4uLi5cIixcbiAgICAgIFwiIyMjLi4uLi5cIixcbiAgICAgIFwiLi4jLi4uLi5cIixcbiAgICAgIFwiLi4jLi4uLi5cIixcbiAgICAgIFwiLi4uLi4uLi5cIixcbiAgICBdKSxcbiAgKTtcbiAgb3V0LnNldChcbiAgICAxMzEsXG4gICAgZHJhd24oW1xuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgICAgXCIuLiMjIyMuLlwiLFxuICAgICAgXCIuIyMjIyMjLlwiLFxuICAgICAgXCIuIyMjIyMjLlwiLFxuICAgICAgXCIuIyMjIyMjLlwiLFxuICAgICAgXCIuIyMjIyMjLlwiLFxuICAgICAgXCIuLiMjIyMuLlwiLFxuICAgICAgXCIuLi4uLi4uLlwiLFxuICAgIF0pLFxuICApO1xuICByZXR1cm4gb3V0O1xufVxuXG4vKipcbiAqIEJ1aWxkcyB0aGUgMTYzODQtYnl0ZSBjb25jaGFycyBsdW1wIGZyb20gcGFyc2VkIGdseXBoIHNvdXJjZVxuICogKEdseXBoc19QYXJzZSk6IGV4YWN0bHkgdGhlIHByaW50YWJsZSBBU0NJSSBjb2RlcyAweDIwLTB4N2UuIFRocm93cyBvbiBhXG4gKiBtaXNzaW5nIG9yIGV4dHJhIGNvZGUuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDb25jaGFyc19CdWlsZChnbHlwaHMpIHtcbiAgY2hlY2tHbHlwaHMoZ2x5cGhzKTtcblxuICAvLyBiaXQgZ3JpZHMgb2YgdGhlIGZpcnN0IGhhbGZcbiAgY29uc3QgZmlyc3QgPSBuZXcgTWFwKGdseXBocyk7XG4gIGNvbnN0IGRyYXduU3BlY2lhbHMgPSBzcGVjaWFscygpO1xuICBmb3IgKGNvbnN0IFtjb2RlLCBiaXRzXSBvZiBkcmF3blNwZWNpYWxzKSBmaXJzdC5zZXQoY29kZSwgYml0cyk7XG4gIGZpcnN0LnNldCgxMCwgbmV3IFVpbnQ4QXJyYXkoQ0VMTCAqIENFTEwpKTsgLy8gdGhlIGN1cnNvcidzIG9mZiBzdGF0ZVxuICBmaXJzdC5zZXQoMTYsIGdseXBocy5nZXQoMHg1YikpOyAvLyBicmFja2V0c1xuICBmaXJzdC5zZXQoMTcsIGdseXBocy5nZXQoMHg1ZCkpO1xuICBmb3IgKGxldCBkID0gMDsgZCA8IDEwOyBkKyspIGZpcnN0LnNldCgxOCArIGQsIGdseXBocy5nZXQoMHgzMCArIGQpKTtcblxuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheShTSURFICogU0lERSk7XG4gIGNvbnN0IHB1dCA9IChjb2RlLCBjZWxsLCBpbmssIHNoYWRvdykgPT4ge1xuICAgIGNvbnN0IG94ID0gKGNvZGUgJiAxNSkgKiBDRUxMO1xuICAgIGNvbnN0IG95ID0gKGNvZGUgPj4gNCkgKiBDRUxMO1xuICAgIGZvciAobGV0IHkgPSAwOyB5IDwgQ0VMTDsgeSsrKSB7XG4gICAgICBmb3IgKGxldCB4ID0gMDsgeCA8IENFTEw7IHgrKykge1xuICAgICAgICBjb25zdCB2ID0gY2VsbFt5ICogQ0VMTCArIHhdO1xuICAgICAgICBpZiAodiA9PT0gMCkgY29udGludWU7XG4gICAgICAgIG91dFsob3kgKyB5KSAqIFNJREUgKyBveCArIHhdID0gdiA9PT0gMSA/IGluayA6IHNoYWRvdztcbiAgICAgIH1cbiAgICB9XG4gIH07XG5cbiAgZm9yIChjb25zdCBbY29kZSwgYml0c10gb2YgZmlyc3QpIHtcbiAgICAvLyB0aGUgYmxvY2sgYW5kIHRoZSBzZXBhcmF0b3IgYmFyIHN0YW5kIG9uIHRoZWlyIG93biwgd2l0aCBubyBzaGFkb3dcbiAgICBjb25zdCBmbGF0ID0gY29kZSA9PT0gMTEgfHwgKGNvZGUgPj0gMjkgJiYgY29kZSA8PSAzMSk7XG4gICAgY29uc3QgY2VsbCA9IGZsYXQgPyBiaXRzIDogaW5rZWQoYml0cyk7XG4gICAgaWYgKGNvZGUgPj0gMTggJiYgY29kZSA8PSAyNykgcHV0KGNvZGUsIGNlbGwsIEdPTERfSU5LLCBHT0xEX1NIQURPVyk7XG4gICAgZWxzZSBwdXQoY29kZSwgY2VsbCwgSU5LLCBTSEFET1cpO1xuICAgIC8vIHRoZSBjb2xvdXJlZCBoYWxmOiB0aGUgc2FtZSBnbHlwaCwgMTI4IHVwICh0aGUgZ29sZCBkaWdpdHMgdG9vKVxuICAgIGlmIChjb2RlID49IDQpIHtcbiAgICAgIGlmIChjb2RlID49IDE4ICYmIGNvZGUgPD0gMjcpIHtcbiAgICAgICAgcHV0KGNvZGUgKyAxMjgsIGNlbGwsIEdPTERfSU5LLCBHT0xEX1NIQURPVyk7XG4gICAgICB9IGVsc2UgcHV0KGNvZGUgKyAxMjgsIGNlbGwsIENPTE9VUl9JTkssIENPTE9VUl9TSEFET1cpO1xuICAgIH1cbiAgfVxuXG4gIGZvciAoY29uc3QgW2NvZGUsIGJpdHNdIG9mIHNsaWRlcigpKSB7XG4gICAgcHV0KGNvZGUsIGJpdHMsIENPTE9VUl9JTkssIENPTE9VUl9TSEFET1cpO1xuICB9XG5cbiAgcmV0dXJuIG91dDtcbn1cbiIsIi8vIFNtYWxsIGRldGVybWluaXN0aWMgZHJhd2luZyBoZWxwZXJzIGZvciB0aGUgYmFzZSdzIGdlbmVyYXRlZCBhcnQgKHdlYi1vbmx5XG4vLyB0b29saW5nKS4gRXZlcnl0aGluZyBpcyBpbnRlZ2VyIG9yIHBsYWluIElFRUUgYXJpdGhtZXRpYyAoKywgLSwgKiwgLyk6IG5vXG4vLyBzaW4sIGNvcywgcG93LCBleHAgb3Igc3FydCwgd2hvc2UgcmVzdWx0cyBtYXkgZGlmZmVyXG4vLyBiZXR3ZWVuIHBsYXRmb3JtcyBhbmQgVjggdmVyc2lvbnMsIHNvIHRoZSBwYWsncyBTSEEtMjU2IGhvbGRzXG4vLyBldmVyeXdoZXJlLiBJbWFnZXMgYXJlIDgtYml0IHBhbGV0dGUgaW5kaWNlcy5cblxuLyoqIFRoZSBpbmRleCBxcGljcyB0cmVhdCBhcyB0cmFuc3BhcmVudCAoUXVha2UncyAyNTUpICovXG5leHBvcnQgY29uc3QgVFJBTlNQQVJFTlQgPSAyNTU7XG5cbi8qKiBBIHdpZHRoIHggaGVpZ2h0IGltYWdlIG9mIHBhbGV0dGUgaW5kaWNlcywgZmlsbGVkIHdpdGggb25lIGluZGV4ICovXG5leHBvcnQgY2xhc3MgSW1hZ2Uge1xuICBjb25zdHJ1Y3Rvcih3aWR0aCwgaGVpZ2h0LCBmaWxsKSB7XG4gICAgdGhpcy53aWR0aCA9IHdpZHRoO1xuICAgIHRoaXMuaGVpZ2h0ID0gaGVpZ2h0O1xuICAgIHRoaXMuZGF0YSA9IG5ldyBVaW50OEFycmF5KHdpZHRoICogaGVpZ2h0KS5maWxsKGZpbGwpO1xuICB9XG5cbiAgLyoqIFNldHMgYSBwaXhlbDsgY29vcmRpbmF0ZXMgb3V0c2lkZSB0aGUgaW1hZ2UgYXJlIGlnbm9yZWQgKi9cbiAgc2V0KHgsIHksIGMpIHtcbiAgICBpZiAoeCA8IDAgfHwgeSA8IDAgfHwgeCA+PSB0aGlzLndpZHRoIHx8IHkgPj0gdGhpcy5oZWlnaHQpIHJldHVybjtcbiAgICB0aGlzLmRhdGFbeSAqIHRoaXMud2lkdGggKyB4XSA9IGM7XG4gIH1cblxuICBnZXQoeCwgeSkge1xuICAgIHJldHVybiB0aGlzLmRhdGFbeSAqIHRoaXMud2lkdGggKyB4XTtcbiAgfVxuXG4gIC8qKiBGaWxscyB4MCA8PSB4IDwgeDEsIHkwIDw9IHkgPCB5MSAqL1xuICByZWN0KHgwLCB5MCwgeDEsIHkxLCBjKSB7XG4gICAgZm9yIChsZXQgeSA9IHkwOyB5IDwgeTE7IHkrKykge1xuICAgICAgZm9yIChsZXQgeCA9IHgwOyB4IDwgeDE7IHgrKykgdGhpcy5zZXQoeCwgeSwgYyk7XG4gICAgfVxuICB9XG5cbiAgLyoqIEZpbGxzIHRoZSB3IHggaCByZWN0YW5nbGUgd2hvc2UgdG9wIGxlZnQgcGl4ZWwgaXMgKHgsIHkpICovXG4gIGZpbGwoeCwgeSwgdywgaCwgYykge1xuICAgIHRoaXMucmVjdCh4LCB5LCB4ICsgdywgeSArIGgsIGMpO1xuICB9XG5cbiAgLyoqXG4gICAqIENhbGxzIHBpY2soeCwgeSkgZm9yIGV2ZXJ5IHBpeGVsIHdob3NlIGNlbnRyZSBpcyBpbnNpZGUgdGhlIHNoYXBlIHRoYXRcbiAgICogaW5zaWRlKHB4LCBweSkgZGVzY3JpYmVzIChweCwgcHkgYXJlIHRoZSBwaXhlbCBjZW50cmUpOyBwaWNrIHJldHVybnMgYW5cbiAgICogaW5kZXgsIG9yIC0xIHRvIGxlYXZlIHRoZSBwaXhlbCBhbG9uZS5cbiAgICovXG4gIHNoYXBlKGluc2lkZSwgcGljaykge1xuICAgIGZvciAobGV0IHkgPSAwOyB5IDwgdGhpcy5oZWlnaHQ7IHkrKykge1xuICAgICAgZm9yIChsZXQgeCA9IDA7IHggPCB0aGlzLndpZHRoOyB4KyspIHtcbiAgICAgICAgaWYgKGluc2lkZSh4ICsgMC41LCB5ICsgMC41KSA9PT0gZmFsc2UpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBjID0gcGljayh4LCB5KTtcbiAgICAgICAgaWYgKGMgPj0gMCkgdGhpcy5kYXRhW3kgKiB0aGlzLndpZHRoICsgeF0gPSBjO1xuICAgICAgfVxuICAgIH1cbiAgfVxufVxuXG4vKipcbiAqIERyYXdzIGEgbWFzayAob25lIGJ5dGUgcGVyIHBpeGVsIG9mIGltYWdlLCAwIGVtcHR5KTogb3V0bGluZXMgaXQgaW4gOFxuICogZGlyZWN0aW9ucyB3aXRoIG91dGxpbmUsIHRoZW4gY29sb3VycyBpdHMgcGl4ZWxzIHNoYWRlKHgsIHkpLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcGFpbnRNYXNrKGltYWdlLCBtYXNrLCBvdXRsaW5lLCBzaGFkZSkge1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IGltYWdlLmhlaWdodDsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBpbWFnZS53aWR0aDsgeCsrKSB7XG4gICAgICBpZiAobWFza1t5ICogaW1hZ2Uud2lkdGggKyB4XSA9PT0gMCkgY29udGludWU7XG4gICAgICBmb3IgKGxldCBkeSA9IC0xOyBkeSA8PSAxOyBkeSsrKSB7XG4gICAgICAgIGZvciAobGV0IGR4ID0gLTE7IGR4IDw9IDE7IGR4KyspIHtcbiAgICAgICAgICBjb25zdCBueCA9IHggKyBkeDtcbiAgICAgICAgICBjb25zdCBueSA9IHkgKyBkeTtcbiAgICAgICAgICBpZiAobnggPCAwIHx8IG55IDwgMCB8fCBueCA+PSBpbWFnZS53aWR0aCB8fCBueSA+PSBpbWFnZS5oZWlnaHQpIHtcbiAgICAgICAgICAgIGNvbnRpbnVlO1xuICAgICAgICAgIH1cbiAgICAgICAgICBpZiAobWFza1tueSAqIGltYWdlLndpZHRoICsgbnhdID09PSAwKSBpbWFnZS5zZXQobngsIG55LCBvdXRsaW5lKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuICBmb3IgKGxldCB5ID0gMDsgeSA8IGltYWdlLmhlaWdodDsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBpbWFnZS53aWR0aDsgeCsrKSB7XG4gICAgICBpZiAobWFza1t5ICogaW1hZ2Uud2lkdGggKyB4XSAhPT0gMCkgaW1hZ2Uuc2V0KHgsIHksIHNoYWRlKHgsIHkpKTtcbiAgICB9XG4gIH1cbn1cblxuLyoqIFRydWUgd2hlbiAoeCwgeSkgaXMgaW5zaWRlIHRoZSBjaXJjbGUgYXQgKGN4LCBjeSkgb2YgcmFkaXVzIHIgKi9cbmV4cG9ydCBmdW5jdGlvbiBpbkNpcmNsZSh4LCB5LCBjeCwgY3ksIHIpIHtcbiAgY29uc3QgZHggPSB4IC0gY3g7XG4gIGNvbnN0IGR5ID0geSAtIGN5O1xuICByZXR1cm4gZHggKiBkeCArIGR5ICogZHkgPD0gciAqIHI7XG59XG5cbi8qKlxuICogRXZlbi1vZGQgcG9pbnQgaW4gcG9seWdvbjsgcHRzIGlzIFt4MCwgeTAsIHgxLCB5MSwgLi4uXS4gVXNlcyBvbmx5XG4gKiBjb21wYXJpc29ucywgc3VidHJhY3Rpb24sIG11bHRpcGxpY2F0aW9uIGFuZCBkaXZpc2lvbi5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGluUG9seWdvbih4LCB5LCBwdHMpIHtcbiAgbGV0IGluc2lkZSA9IGZhbHNlO1xuICBjb25zdCBuID0gcHRzLmxlbmd0aCAvIDI7XG4gIGZvciAobGV0IGkgPSAwLCBqID0gbiAtIDE7IGkgPCBuOyBqID0gaSsrKSB7XG4gICAgY29uc3QgeGkgPSBwdHNbaSAqIDJdLCB5aSA9IHB0c1tpICogMiArIDFdO1xuICAgIGNvbnN0IHhqID0gcHRzW2ogKiAyXSwgeWogPSBwdHNbaiAqIDIgKyAxXTtcbiAgICBpZiAoKHlpID4geSkgIT09ICh5aiA+IHkpICYmIHggPCAoeGogLSB4aSkgKiAoeSAtIHlpKSAvICh5aiAtIHlpKSArIHhpKSB7XG4gICAgICBpbnNpZGUgPSAhaW5zaWRlO1xuICAgIH1cbiAgfVxuICByZXR1cm4gaW5zaWRlO1xufVxuXG4vKiogQW4gaW50ZWdlciBoYXNoIG9mIGEgcG9zaXRpb24gYW5kIGEgc2VlZCwgMCB0byAyXjMyIC0gMSAqL1xuZXhwb3J0IGZ1bmN0aW9uIEhhc2gyKHgsIHksIHNlZWQpIHtcbiAgbGV0IGggPSBNYXRoLmltdWwoeCB8IDAsIDB4MjdkNGViMmQpIF4gTWF0aC5pbXVsKHkgfCAwLCAweDE2NTY2N2IxKSBeXG4gICAgTWF0aC5pbXVsKHNlZWQgfCAwLCAweDllMzc3OWIxKTtcbiAgaCA9IE1hdGguaW11bChoIF4gKGggPj4+IDE1KSwgMHg4NWViY2E2Yik7XG4gIGggPSBNYXRoLmltdWwoaCBeIChoID4+PiAxMyksIDB4YzJiMmFlMzUpO1xuICByZXR1cm4gKGggXiAoaCA+Pj4gMTYpKSA+Pj4gMDtcbn1cblxuLyoqIDR4NCBvcmRlcmVkLWRpdGhlciB0aHJlc2hvbGRzLCAwIHRvIDE1ICovXG5jb25zdCBCQVlFUjQgPSBbMCwgOCwgMiwgMTAsIDEyLCA0LCAxNCwgNiwgMywgMTEsIDEsIDksIDE1LCA3LCAxMywgNV07XG5cbi8qKlxuICogUGlja3MgYmV0d2VlbiB0d28gcGFsZXR0ZSBpbmRpY2VzIGxvIGFuZCBoaSBmb3IgYSBmcmFjdGlvbiB0MTYgKDAgdG8gMTYpIG9mXG4gKiBoaSwgd2l0aCBvcmRlcmVkIGRpdGhlcmluZyBhdCAoeCwgeSkuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBEaXRoZXIoeCwgeSwgbG8sIGhpLCB0MTYpIHtcbiAgcmV0dXJuIEJBWUVSNFsoeSAmIDMpICogNCArICh4ICYgMyldIDwgdDE2ID8gaGkgOiBsbztcbn1cblxuLyoqIEEgcXBpYyBsdW1wOiBpbnQzMiB3aWR0aCwgaW50MzIgaGVpZ2h0IChsaXR0bGUtZW5kaWFuKSwgdGhlbiB0aGUgaW5kaWNlcyAqL1xuZXhwb3J0IGZ1bmN0aW9uIFFwaWNfTWFrZShpbWFnZSkge1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheSg4ICsgaW1hZ2UuZGF0YS5sZW5ndGgpO1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KG91dC5idWZmZXIpO1xuICB2aWV3LnNldEludDMyKDAsIGltYWdlLndpZHRoLCB0cnVlKTtcbiAgdmlldy5zZXRJbnQzMig0LCBpbWFnZS5oZWlnaHQsIHRydWUpO1xuICBvdXQuc2V0KGltYWdlLmRhdGEsIDgpO1xuICByZXR1cm4gb3V0O1xufVxuIiwiLy8gVGhlIGJhc2UncyBnZW5lcmF0ZWQgMkQgYXJ0IGZvciB0aGUgY29uc29sZSBhbmQgc2NyZWVuICh3ZWItb25seSB0b29saW5nKTpcbi8vIGdmeC9jb25iYWNrLmxtcCwgYW5kIHRoZSBnZngud2FkIGx1bXBzIGJhY2t0aWxlLCBkaXNjLCBuZXQgYW5kIHR1cnRsZS4gQWxsXG4vLyBvZiBpdCBpcyBkcmF3biBieSBjb2RlIChyYXN0ZXIuanMpIGluIHBhbGV0dGUgaW5kaWNlcyBvZiBRdWFrZSdzXG4vLyBwYWxldHRlLCB0aGUgb25lIHRoZSBiYXNlIHNoaXBzOiB0aGUgYmx1ZS1ncmV5IHJhbXAgaXMgMzItNDcsIHRoZSBicm93blxuLy8gcmFtcCAxNi0zMSwgdGhlIGdyZXkgcmFtcCAwLTE1LCB0aGUgb3JhbmdlIHJhbXAgODAtMTExLlxuLy9cbi8vIFNpemVzIGZvbGxvdyB3aGF0IHRoZSBlbmdpbmUgZHJhd3M6IGNvbmJhY2sgaXMgMzIweDIwMCAoRHJhd19Db25iYWNrVmVyc2lvblxuLy8gc3RhbXBzIHRoZSB2ZXJzaW9uIGludG8gdGhhdCBzaXplIG9ubHkpLCBiYWNrdGlsZSBpcyA2NHg2NCAoaXQgaXMgdGlsZWQpLFxuLy8gZGlzYyBpcyAyNHgyNCAocHJpbWl0aXZlcy50cyBkcmF3cyBpdCBhdCB0aGUgdG9wIHJpZ2h0IGNvcm5lciksIG5ldCBhbmQgdHVydGxlXG4vLyBhcmUgMzJ4MzIgKHNjcmVlbi9zY3JlZW4udHMpLiBUcmFuc3BhcmVudCBwaXhlbHMgb2YgYSBxcGljIGFyZSBpbmRleCAyNTUuXG5cbmltcG9ydCB7IElOSyB9IGZyb20gXCIuL2NvbmNoYXJzLmpzXCI7XG5pbXBvcnQge1xuICBEaXRoZXIsXG4gIEhhc2gyLFxuICBJbWFnZSxcbiAgaW5DaXJjbGUsXG4gIGluUG9seWdvbixcbiAgUXBpY19NYWtlLFxuICBUUkFOU1BBUkVOVCxcbn0gZnJvbSBcIi4vcmFzdGVyLmpzXCI7XG5cbmV4cG9ydCBjb25zdCBDT05CQUNLX1dJRFRIID0gMzIwO1xuZXhwb3J0IGNvbnN0IENPTkJBQ0tfSEVJR0hUID0gMjAwO1xuXG4vKipcbiAqIERyYXdzIHRleHQgd2l0aCB0aGUgY29uY2hhcnMgbHVtcCdzIHBsYWluIGluaywgc2NhbGVkIGJ5IGFuIGludGVnZXIsIGluIG9uZVxuICogY29sb3VyLiBPbmx5IHRoZSBpbmsgcGl4ZWxzIGFyZSBkcmF3biAobm8gc2hhZG93KS5cbiAqL1xuZnVuY3Rpb24gZHJhd1RleHQoaW1hZ2UsIGNvbmNoYXJzLCB0ZXh0LCB4LCB5LCBzY2FsZSwgY29sb3VyKSB7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgdGV4dC5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IGNvZGUgPSB0ZXh0LmNoYXJDb2RlQXQoaSk7XG4gICAgY29uc3Qgb3ggPSAoY29kZSAmIDE1KSAqIDg7XG4gICAgY29uc3Qgb3kgPSAoY29kZSA+PiA0KSAqIDg7XG4gICAgZm9yIChsZXQgY3kgPSAwOyBjeSA8IDg7IGN5KyspIHtcbiAgICAgIGZvciAobGV0IGN4ID0gMDsgY3ggPCA4OyBjeCsrKSB7XG4gICAgICAgIGlmIChjb25jaGFyc1sob3kgKyBjeSkgKiAxMjggKyBveCArIGN4XSAhPT0gSU5LKSBjb250aW51ZTtcbiAgICAgICAgaW1hZ2UucmVjdChcbiAgICAgICAgICB4ICsgKGkgKiA4ICsgY3gpICogc2NhbGUsXG4gICAgICAgICAgeSArIGN5ICogc2NhbGUsXG4gICAgICAgICAgeCArIChpICogOCArIGN4ICsgMSkgKiBzY2FsZSxcbiAgICAgICAgICB5ICsgKGN5ICsgMSkgKiBzY2FsZSxcbiAgICAgICAgICBjb2xvdXIsXG4gICAgICAgICk7XG4gICAgICB9XG4gICAgfVxuICB9XG59XG5cbi8qKlxuICogVGhlIG1hcmsgb24gdGhlIDMyLXVuaXQgZ3JpZCBvZiB0aGUgc3RhdHVzIGJhcidzIHNpZ2lscyBhbmQgdGhlIG1lbnVzJ1xuICogcGxhcXVlLCBhIHN1biBhYm92ZSB0d28gcmFpc2VkIHdpbmdzOiB3aGV0aGVyIGEgcG9pbnQgaXMgaW4gaXRzIHN1biwgb3IgaW4gYVxuICogd2luZy4gVGhlaXIgc2hhZGluZyBpcyB0aGVpciBvd24uXG4gKi9cbmNvbnN0IFNJR0lMX1dJTkcgPSBbMTQuNSwgMTUsIDEuNSwgNywgNCwgNS41LCA1LCA5LCA5LCA3LCAxMCwgMTEsIDEzLCAxM107XG5jb25zdCBTSUdJTF9XSU5HX1IgPSBTSUdJTF9XSU5HLm1hcCgodiwgaSkgPT4gaSAlIDIgPT09IDAgPyAzMiAtIHYgOiB2KTtcbmV4cG9ydCBjb25zdCBpblNpZ2lsU3VuID0gKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIDE2LCA2LCA1LjIpO1xuZXhwb3J0IGNvbnN0IGluU2lnaWxXaW5ncyA9ICh4LCB5KSA9PlxuICBpblBvbHlnb24oeCwgeSwgU0lHSUxfV0lORykgfHwgaW5Qb2x5Z29uKHgsIHksIFNJR0lMX1dJTkdfUik7XG5cbi8qKlxuICogVGhlIEljYXJvIG1hcmsncyBzaGFwZXMsIGFzIGFwcHMvd2ViL3N0YXRpYy9pY29uLnN2ZyBkcmF3cyB0aGVtICg1MTJ4NTEyLCBpdHMgZ3JvdXBcbiAqIG1vdmVkIGRvd24gMzYpOiB0aGUgc3VuJ3MgWyB4LCB5LCByYWRpdXMgXSBhbmQgZWFjaCB3aW5nJ3MgcG9seWdvbi5cbiAqL1xuZXhwb3J0IGNvbnN0IE1BUktfU1VOID0gWzI1NiwgMTc2LCA3Ml07XG5leHBvcnQgY29uc3QgTUFSS19XSU5HID0gW1xuICAuLi5bMjM2LCAzMDQsIDYwLCAyMTIsIDg0LCAyODYsIDExMiwgMjgwXSxcbiAgLi4uWzEzMiwgMzM2LCAxNjIsIDMzMCwgMTg2LCAzODIsIDIzNiwgNDA4XSxcbl07XG5leHBvcnQgY29uc3QgTUFSS19XSU5HX1IgPSBNQVJLX1dJTkcubWFwKCh2LCBpKSA9PiBpICUgMiA9PT0gMCA/IDUxMiAtIHYgOiB2KTtcblxuLyoqXG4gKiBUaGUgY29uc29sZSBiYWNrZ3JvdW5kOiBhIGRhcmsgYmx1ZS1ncmV5IHZlcnRpY2FsIGdyYWRpZW50IChkaXRoZXJlZFxuICogYmV0d2VlbiBuZWlnaGJvdXJpbmcgcGFsZXR0ZSBpbmRpY2VzKSwgdGhlIEljYXJvIG1hcmsgb2YgYXBwcy93ZWIvc3RhdGljL2ljb24uc3ZnIChhXG4gKiBzdW4gYWJvdmUgdHdvIHJhaXNlZCB3aW5ncykgZGltbWVkIHNvIHRoZSBjb25zb2xlJ3MgdGV4dCBzdGF5cyByZWFkYWJsZSwgYW5kXG4gKiB0aGUgbmFtZSB1bmRlciBpdC4gUmV0dXJucyB0aGUgbHVtcCAoYSBxcGljKS4gY29uY2hhcnMgaXMgdGhlIGJ1aWx0IGNvbmNoYXJzXG4gKiBsdW1wLCBmb3IgdGhlIG5hbWUuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDb25iYWNrX0J1aWxkKGNvbmNoYXJzKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKENPTkJBQ0tfV0lEVEgsIENPTkJBQ0tfSEVJR0hULCAzMik7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgQ09OQkFDS19IRUlHSFQ7IHkrKykge1xuICAgIGNvbnN0IHYgPSBNYXRoLmZsb29yKHkgKiA2NCAvIENPTkJBQ0tfSEVJR0hUKTtcbiAgICBjb25zdCBiYXNlID0gMzIgKyAodiA+PiA0KTtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IENPTkJBQ0tfV0lEVEg7IHgrKykge1xuICAgICAgaW1hZ2Uuc2V0KHgsIHksIERpdGhlcih4LCB5LCBiYXNlLCBiYXNlICsgMSwgdiAmIDE1KSk7XG4gICAgfVxuICB9XG5cbiAgLy8gdGhlIGljb24ncyBzaGFwZXMsIHNjYWxlZCBieSAwLjM2IGFuZCBjZW50cmVkIG9uICgxNjAsIDkyKVxuICBjb25zdCBzID0gMC4zNjtcbiAgY29uc3Qgb3ggPSAxNjAgLSAyNTYgKiBzO1xuICBjb25zdCBveSA9IDkyIC0gMjU2ICogcztcbiAgY29uc3QgW3N1biwgd2luZywgd2luZ1JdID0gW01BUktfU1VOLCBNQVJLX1dJTkcsIE1BUktfV0lOR19SXTtcblxuICBjb25zdCB0byA9IChweCwgcHkpID0+IFsocHggLSBveCkgLyBzLCAocHkgLSBveSkgLyBzXTtcbiAgaW1hZ2Uuc2hhcGUoXG4gICAgKHB4LCBweSkgPT4ge1xuICAgICAgY29uc3QgW3N4LCBzeV0gPSB0byhweCwgcHkpO1xuICAgICAgcmV0dXJuIGluQ2lyY2xlKHN4LCBzeSwgc3VuWzBdLCBzdW5bMV0sIHN1blsyXSk7XG4gICAgfSxcbiAgICAoeCwgeSkgPT5cbiAgICAgIERpdGhlcihcbiAgICAgICAgeCxcbiAgICAgICAgeSxcbiAgICAgICAgMjAsXG4gICAgICAgIDIxLFxuICAgICAgICBNYXRoLm1pbigxNSwgTWF0aC5tYXgoMCwgTWF0aC5mbG9vcigoeSAtIDM3KSAqIDE2IC8gNTUpKSksXG4gICAgICApLFxuICApO1xuICBpbWFnZS5zaGFwZShcbiAgICAocHgsIHB5KSA9PiB7XG4gICAgICBjb25zdCBbc3gsIHN5XSA9IHRvKHB4LCBweSk7XG4gICAgICByZXR1cm4gaW5Qb2x5Z29uKHN4LCBzeSwgd2luZykgfHwgaW5Qb2x5Z29uKHN4LCBzeSwgd2luZ1IpO1xuICAgIH0sXG4gICAgKHgsIHkpID0+XG4gICAgICBEaXRoZXIoXG4gICAgICAgIHgsXG4gICAgICAgIHksXG4gICAgICAgIDM4LFxuICAgICAgICAzOSxcbiAgICAgICAgTWF0aC5taW4oMTUsIE1hdGgubWF4KDAsIE1hdGguZmxvb3IoKHkgLSA2MCkgKiAxNiAvIDkwKSkpLFxuICAgICAgKSxcbiAgKTtcblxuICBjb25zdCBuYW1lID0gXCJJQ0FST1wiO1xuICBkcmF3VGV4dChpbWFnZSwgY29uY2hhcnMsIG5hbWUsIDE2MCAtIG5hbWUubGVuZ3RoICogOCwgMTUwLCAyLCA0MCk7XG5cbiAgcmV0dXJuIFFwaWNfTWFrZShpbWFnZSk7XG59XG5cbi8qKlxuICogYmFja3RpbGU6IDY0eDY0IGFuZCBzZWFtbGVzcyAodGhlIGRyYXdpbmcgd3JhcHMgYXQgaXRzIG93biBzaXplKTogYSBkYXJrXG4gKiBsYXR0aWNlIG9mIGRpYWdvbmFscyBldmVyeSAxNiBwaXhlbHMgb3ZlciBmYWludCBub2lzZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIEJhY2t0aWxlX0J1aWxkKCkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSg2NCwgNjQsIDMzKTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCA2NDsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCA2NDsgeCsrKSB7XG4gICAgICBsZXQgYyA9IDMzICsgKEhhc2gyKHgsIHksIDEpICUgNCA9PT0gMCA/IDEgOiAwKTtcbiAgICAgIGlmICgoKHggKyB5KSAmIDE1KSA9PT0gMCB8fCAoKHggLSB5KSAmIDE1KSA9PT0gMCkgYyA9IDM2O1xuICAgICAgaW1hZ2Uuc2V0KHgsIHksIGMpO1xuICAgIH1cbiAgfVxuICByZXR1cm4gUXBpY19NYWtlKGltYWdlKTtcbn1cblxuLyoqIGRpc2M6IDI0eDI0LCBhIGRpc2Mgd2l0aCBhIGhvbGUgYW5kIGEgbGFiZWwsIGRyYXduIGF0IHRoZSB0b3AgcmlnaHQgKi9cbmV4cG9ydCBmdW5jdGlvbiBEaXNjX0J1aWxkKCkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSgyNCwgMjQsIFRSQU5TUEFSRU5UKTtcbiAgY29uc3QgYyA9IDEyO1xuICBpbWFnZS5zaGFwZShcbiAgICAoeCwgeSkgPT4gaW5DaXJjbGUoeCwgeSwgYywgYywgMTEuNSksXG4gICAgKHgsIHkpID0+IHtcbiAgICAgIGNvbnN0IGR4ID0geCArIDAuNSAtIGMsIGR5ID0geSArIDAuNSAtIGM7XG4gICAgICBjb25zdCBkMiA9IGR4ICogZHggKyBkeSAqIGR5O1xuICAgICAgaWYgKGQyIDw9IDYpIHJldHVybiBUUkFOU1BBUkVOVDtcbiAgICAgIGlmIChkMiA8PSAyMCkgcmV0dXJuIDk1O1xuICAgICAgaWYgKGQyID4gMTAwKSByZXR1cm4gNTtcbiAgICAgIHJldHVybiBkeCArIGR5IDwgMCA/IDEzIDogODtcbiAgICB9LFxuICApO1xuICByZXR1cm4gUXBpY19NYWtlKGltYWdlKTtcbn1cblxuLyoqIG5ldDogMzJ4MzIsIHR3byB1bnBsdWdnZWQgZW5kcyB3aXRoIGEgbGlnaHRuaW5nIGJvbHQgYmV0d2VlbiB0aGVtICovXG5leHBvcnQgZnVuY3Rpb24gTmV0X0J1aWxkKCkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSgzMiwgMzIsIFRSQU5TUEFSRU5UKTtcbiAgY29uc3QgcGx1ZyA9IChtaXJyb3IpID0+IHtcbiAgICBjb25zdCBteCA9ICh4MCwgeDEpID0+IG1pcnJvciA/IFszMSAtIHgxICsgMSwgMzEgLSB4MCArIDFdIDogW3gwLCB4MV07XG4gICAgY29uc3QgYm94ID0gKHgwLCB5MCwgeDEsIHkxLCBjb2wpID0+IHtcbiAgICAgIGNvbnN0IFthLCBiXSA9IG14KHgwLCB4MSk7XG4gICAgICBpbWFnZS5yZWN0KGEsIHkwLCBiLCB5MSwgY29sKTtcbiAgICB9O1xuICAgIGJveCgwLCAxNSwgNCwgMTcsIDYpOyAvLyBjYWJsZVxuICAgIGJveCgzLCAxMCwgMTMsIDIyLCA0KTsgLy8gYm9keSBzaGFkb3dcbiAgICBib3goMywgMTAsIDEyLCAyMSwgMTApOyAvLyBib2R5XG4gICAgYm94KDMsIDEwLCAxMiwgMTEsIDE1KTsgLy8gaGlnaGxpZ2h0XG4gICAgYm94KDEzLCAxMiwgMTUsIDE0LCAxNSk7IC8vIHByb25nc1xuICAgIGJveCgxMywgMTgsIDE1LCAyMCwgMTUpO1xuICB9O1xuICBwbHVnKGZhbHNlKTtcbiAgcGx1Zyh0cnVlKTtcbiAgY29uc3QgYm9sdCA9IFsxNywgNSwgMTEsIDE2LCAxNSwgMTYsIDEzLCAyNywgMjEsIDE0LCAxNywgMTQsIDIwLCA1XTtcbiAgaW1hZ2Uuc2hhcGUoKHgsIHkpID0+IGluUG9seWdvbih4LCB5LCBib2x0KSwgKCkgPT4gMTExKTtcbiAgcmV0dXJuIFFwaWNfTWFrZShpbWFnZSk7XG59XG5cbi8qKiB0dXJ0bGU6IDMyeDMyLCB0aGUgc2xvdy1mcmFtZSBpbmRpY2F0b3I6IGEgdHVydGxlIGluIHByb2ZpbGUgKi9cbmV4cG9ydCBmdW5jdGlvbiBUdXJ0bGVfQnVpbGQoKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKDMyLCAzMiwgVFJBTlNQQVJFTlQpO1xuICBjb25zdCBib2R5ID0gNjMsIHNoZWxsID0gNTgsIHBsYXRlID0gNjA7XG4gIGltYWdlLnJlY3QoNSwgMjMsIDI2LCAyNiwgYm9keSk7IC8vIGJlbGx5XG4gIGltYWdlLnJlY3QoNywgMjYsIDEyLCAzMCwgYm9keSk7IC8vIGxlZ3NcbiAgaW1hZ2UucmVjdCgxOSwgMjYsIDI0LCAzMCwgYm9keSk7XG4gIGltYWdlLnNoYXBlKFxuICAgICh4LCB5KSA9PiBpblBvbHlnb24oeCwgeSwgWzUsIDI0LCAwLCAyMiwgMSwgMjcsIDUsIDI2XSksXG4gICAgKCkgPT4gYm9keSxcbiAgKTsgLy8gdGFpbFxuICBpbWFnZS5zaGFwZSgoeCwgeSkgPT4gaW5DaXJjbGUoeCwgeSwgMjgsIDIwLCAzLjYpLCAoKSA9PiBib2R5KTsgLy8gaGVhZFxuICBpbWFnZS5zZXQoMjksIDE5LCAwKTsgLy8gZXllXG4gIGltYWdlLnNoYXBlKFxuICAgICh4LCB5KSA9PiB7XG4gICAgICBjb25zdCBkeCA9ICh4IC0gMTUpIC8gMTEsIGR5ID0gKHkgLSAyMykgLyAxMTtcbiAgICAgIHJldHVybiB5IDw9IDIzICYmIGR4ICogZHggKyBkeSAqIGR5IDw9IDE7XG4gICAgfSxcbiAgICAoeCwgeSkgPT4gKCgoeCA+PiAyKSArICh5ID4+IDIpKSAmIDEpID09PSAwID8gc2hlbGwgOiBwbGF0ZSxcbiAgKTtcbiAgcmV0dXJuIFFwaWNfTWFrZShpbWFnZSk7XG59XG4iLCIvLyBJY2FybydzIGdseXBoIHNvdXJjZSBmb3JtYXQgKGRvY3Mvd2lraS9iYXNlLWNvbnRlbnQubWQ7XG4vLyB3ZWItb25seSB0b29saW5nKTogOHg4IGJpdG1hcHMgYXMgdGV4dCwgb25lICcjJy8nLicgZ3JpZCBwZXIgZ2x5cGgsIHNvXG4vLyBhIGdseXBoIGlzIGRyYXduLCByZXZpZXdlZCBhbmQgZGlmZmVkIGFzIHRleHQuIFBsYWluIEphdmFTY3JpcHQgd2l0aCBubyBEZW5vXG4vLyBvciBOb2RlIEFQSS5cbi8vXG4vLyAgIDsgYSBjb21tZW50IGxpbmUgKG9ubHkgYXQgdGhlIHN0YXJ0IG9mIGEgbGluZTogJyMnIGlzIGEgcGl4ZWwpXG4vLyAgIGdseXBoIDB4NDEgQVxuLy8gICAuIyMjLi4uLlxuLy8gICAjLi4uIy4uLlxuLy8gICAuLi4gZWlnaHQgcm93cyBvZiBleGFjdGx5IGVpZ2h0IGNoYXJhY3RlcnNcbi8vXG4vLyBcImdseXBoXCIgaXMgZm9sbG93ZWQgYnkgdGhlIGNoYXJhY3RlciBjb2RlIChkZWNpbWFsIG9yIDB4IGhleCwgMCB0byAyNTUpIGFuZFxuLy8gYW4gb3B0aW9uYWwgbGFiZWwgdGhhdCBpcyBpZ25vcmVkLiBCbGFuayBsaW5lcyBhbmQgQ1IgbGluZSBlbmRzIGFyZSBmaW5lLlxuXG4vKiogQSBnbHlwaCBpcyA4eDggKi9cbmV4cG9ydCBjb25zdCBHTFlQSF9TSVpFID0gODtcblxuLyoqXG4gKiBQYXJzZXMgZ2x5cGggc291cmNlIHRleHQuIFJldHVybnMgYSBNYXAgZnJvbSBjaGFyYWN0ZXIgY29kZSB0byBhXG4gKiBVaW50OEFycmF5KDY0KSBvZiAwIChvZmYpIGFuZCAxIChvbiksIHJvdyBieSByb3cuIFRocm93cyBhbiBFcnJvciBuYW1pbmcgdGhlXG4gKiBsaW5lIGZvciBhIGJhZCBoZWFkZXIsIGEgYmFkIG9yIHNob3J0IGdyaWQsIGEgZHVwbGljYXRlIGNvZGUgb3IgYSBzdHJheSBsaW5lLlxuICovXG5leHBvcnQgZnVuY3Rpb24gR2x5cGhzX1BhcnNlKHRleHQpIHtcbiAgY29uc3QgZ2x5cGhzID0gbmV3IE1hcCgpO1xuICBjb25zdCBsaW5lcyA9IHRleHQuc3BsaXQoXCJcXG5cIik7XG4gIGxldCBjb2RlID0gLTE7XG4gIGxldCByb3dzID0gMDtcbiAgbGV0IGJpdHMgPSBudWxsO1xuICBsZXQgaGVhZGVyTGluZSA9IDA7XG5cbiAgY29uc3QgZmFpbCA9IChuLCBtZXNzYWdlKSA9PiB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwiR2x5cGhzX1BhcnNlOiBsaW5lIFwiICsgbiArIFwiOiBcIiArIG1lc3NhZ2UpO1xuICB9O1xuICBjb25zdCBmaW5pc2ggPSAoKSA9PiB7XG4gICAgaWYgKGJpdHMgIT09IG51bGwgJiYgcm93cyAhPT0gR0xZUEhfU0laRSkge1xuICAgICAgZmFpbChoZWFkZXJMaW5lLCBcImdseXBoIFwiICsgY29kZSArIFwiIGhhcyBcIiArIHJvd3MgKyBcIiByb3dzLCBub3QgOFwiKTtcbiAgICB9XG4gICAgYml0cyA9IG51bGw7XG4gIH07XG5cbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IG4gPSBpICsgMTtcbiAgICBjb25zdCBsaW5lID0gbGluZXNbaV0uZW5kc1dpdGgoXCJcXHJcIikgPyBsaW5lc1tpXS5zbGljZSgwLCAtMSkgOiBsaW5lc1tpXTtcbiAgICBpZiAobGluZS50cmltKCkgPT09IFwiXCIgfHwgbGluZS5zdGFydHNXaXRoKFwiO1wiKSkgY29udGludWU7XG5cbiAgICBpZiAoL15nbHlwaCg/OiB8JCkvLnRlc3QobGluZSkpIHtcbiAgICAgIGZpbmlzaCgpO1xuICAgICAgY29uc3QgbSA9IC9eZ2x5cGggKygweFswLTlhLWZBLUZdK3xbMC05XSspKD86IC4qKT8kLy5leGVjKGxpbmUpO1xuICAgICAgaWYgKG0gPT09IG51bGwpIGZhaWwobiwgXCJiYWQgZ2x5cGggaGVhZGVyOiBcIiArIEpTT04uc3RyaW5naWZ5KGxpbmUpKTtcbiAgICAgIGNvZGUgPSBOdW1iZXIobVsxXSk7XG4gICAgICBpZiAoY29kZSA+IDI1NSkgZmFpbChuLCBcImNoYXJhY3RlciBjb2RlIFwiICsgY29kZSArIFwiIGlzIG92ZXIgMjU1XCIpO1xuICAgICAgaWYgKGdseXBocy5oYXMoY29kZSkpIGZhaWwobiwgXCJkdXBsaWNhdGUgZ2x5cGggXCIgKyBjb2RlKTtcbiAgICAgIGJpdHMgPSBuZXcgVWludDhBcnJheShHTFlQSF9TSVpFICogR0xZUEhfU0laRSk7XG4gICAgICBnbHlwaHMuc2V0KGNvZGUsIGJpdHMpO1xuICAgICAgcm93cyA9IDA7XG4gICAgICBoZWFkZXJMaW5lID0gbjtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cblxuICAgIGlmIChiaXRzID09PSBudWxsKSBmYWlsKG4sIFwiYSBncmlkIHJvdyBvdXRzaWRlIGEgZ2x5cGhcIik7XG4gICAgaWYgKHJvd3MgPT09IEdMWVBIX1NJWkUpIGZhaWwobiwgXCJnbHlwaCBcIiArIGNvZGUgKyBcIiBoYXMgbW9yZSB0aGFuIDggcm93c1wiKTtcbiAgICBpZiAoIS9eWyMuXXs4fSQvLnRlc3QobGluZSkpIHtcbiAgICAgIGZhaWwoXG4gICAgICAgIG4sXG4gICAgICAgIFwiYSByb3cgaXMgZXhhY3RseSA4ICcjJyBvciAnLicgY2hhcmFjdGVycywgZ290IFwiICtcbiAgICAgICAgICBKU09OLnN0cmluZ2lmeShsaW5lKSxcbiAgICAgICk7XG4gICAgfVxuICAgIGZvciAobGV0IHggPSAwOyB4IDwgR0xZUEhfU0laRTsgeCsrKSB7XG4gICAgICBiaXRzW3Jvd3MgKiBHTFlQSF9TSVpFICsgeF0gPSBsaW5lW3hdID09PSBcIiNcIiA/IDEgOiAwO1xuICAgIH1cbiAgICByb3dzKys7XG4gIH1cbiAgZmluaXNoKCk7XG5cbiAgcmV0dXJuIGdseXBocztcbn1cbiIsIi8vIFRoZSBiYXNlJ3MgbGFyZ2UgZm9udCAod2ViLW9ubHkgdG9vbGluZyk6IHRoZSBtZW51IHRpdGxlcywgbWVudSByb3dzLFxuLy8gc2NyZWVuIHBpY3MsIGludGVybWlzc2lvbiBwaWNzIGFuZCBIVUQgZGlnaXRzIGFyZSB0ZXh0IHNldCBmcm9tIHRoZSBjb25zb2xlXG4vLyBmb250J3Mgb3duIGdseXBocyAoY29udGVudC9iYXNlL2ZvbnRzL3NtYWxsLmdseXBocykgc2NhbGVkIGJ5IGFuIGludGVnZXIsIHdpdGggYVxuLy8gcHJvcG9ydGlvbmFsIGFkdmFuY2UsIGEgb25lLXBpeGVsIG91dGxpbmUgYW5kIGEgdG9wLXRvLWJvdHRvbSBjb2xvdXIgcmFtcC5cbi8vIFRoZXJlIGlzIG5vIGxhcmdlLWZvbnQgbHVtcDogdGhlIGVuZ2luZSBkcmF3cyB0aGVzZSBhcyBwaWNzLCBzbyB0aGUgdGV4dCBpc1xuLy8gYmFrZWQgaW50byB0aGVtIGhlcmUuIFBsYWluIEphdmFTY3JpcHQgd2l0aCBubyBEZW5vIG9yIE5vZGUgQVBJOyBpbnRlZ2VyXG4vLyBhcml0aG1ldGljIG9ubHksIHNvIHRoZSBwYWsncyBTSEEtMjU2IGhvbGRzIG9uIGV2ZXJ5IHBsYXRmb3JtLlxuXG5pbXBvcnQgeyBJbWFnZSwgcGFpbnRNYXNrLCBUUkFOU1BBUkVOVCB9IGZyb20gXCIuL3Jhc3Rlci5qc1wiO1xuXG4vKiogVGhlIHNwYWNlJ3Mgd2lkdGgsIGluIGdseXBoIGNvbHVtbnMsIGFuZCB0aGUgZ2FwIGJldHdlZW4gZ2x5cGhzICovXG5jb25zdCBTUEFDRV9DT0xVTU5TID0gMztcbmNvbnN0IEdBUF9DT0xVTU5TID0gMTtcblxuY29uc3QgYm91bmRzQ2FjaGUgPSBuZXcgV2Vha01hcCgpO1xuXG4vKiogW2ZpcnN0LCBsYXN0XSBjb2x1bW5zIHRoYXQgaG9sZCBpbmssIG9yIG51bGwgZm9yIGEgYmxhbmsgZ2x5cGggKi9cbmZ1bmN0aW9uIGdseXBoQm91bmRzKGdseXBocywgY29kZSkge1xuICBsZXQgY2FjaGUgPSBib3VuZHNDYWNoZS5nZXQoZ2x5cGhzKTtcbiAgaWYgKGNhY2hlID09PSB1bmRlZmluZWQpIHtcbiAgICBjYWNoZSA9IG5ldyBNYXAoKTtcbiAgICBib3VuZHNDYWNoZS5zZXQoZ2x5cGhzLCBjYWNoZSk7XG4gIH1cbiAgbGV0IGJvdW5kcyA9IGNhY2hlLmdldChjb2RlKTtcbiAgaWYgKGJvdW5kcyAhPT0gdW5kZWZpbmVkKSByZXR1cm4gYm91bmRzO1xuICBjb25zdCBiaXRzID0gZ2x5cGhzLmdldChjb2RlKTtcbiAgaWYgKGJpdHMgPT09IHVuZGVmaW5lZCkge1xuICAgIHRocm93IG5ldyBFcnJvcihcImJpZ2ZvbnQ6IG5vIGdseXBoIGZvciBjaGFyYWN0ZXIgY29kZSBcIiArIGNvZGUpO1xuICB9XG4gIGxldCBmaXJzdCA9IDg7XG4gIGxldCBsYXN0ID0gLTE7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgODsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCA4OyB4KyspIHtcbiAgICAgIGlmIChiaXRzW3kgKiA4ICsgeF0gPT09IDApIGNvbnRpbnVlO1xuICAgICAgaWYgKHggPCBmaXJzdCkgZmlyc3QgPSB4O1xuICAgICAgaWYgKHggPiBsYXN0KSBsYXN0ID0geDtcbiAgICB9XG4gIH1cbiAgYm91bmRzID0gbGFzdCA8IDAgPyBudWxsIDogW2ZpcnN0LCBsYXN0XTtcbiAgY2FjaGUuc2V0KGNvZGUsIGJvdW5kcyk7XG4gIHJldHVybiBib3VuZHM7XG59XG5cbi8qKiBUaGUgd2lkdGggaW4gcGl4ZWxzIG9mIHRleHQgYXQgYSBzY2FsZSwgd2l0aG91dCB0aGUgb3V0bGluZSAqL1xuZXhwb3J0IGZ1bmN0aW9uIFRleHRfV2lkdGgoZ2x5cGhzLCB0ZXh0LCBzY2FsZSkge1xuICBsZXQgdyA9IDA7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgdGV4dC5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IGIgPSBnbHlwaEJvdW5kcyhnbHlwaHMsIHRleHQuY2hhckNvZGVBdChpKSk7XG4gICAgY29uc3QgY29sdW1ucyA9IGIgPT09IG51bGwgPyBTUEFDRV9DT0xVTU5TIDogYlsxXSAtIGJbMF0gKyAxO1xuICAgIHcgKz0gKGNvbHVtbnMgKyBHQVBfQ09MVU1OUykgKiBzY2FsZTtcbiAgfVxuICByZXR1cm4gdyA9PT0gMCA/IDAgOiB3IC0gR0FQX0NPTFVNTlMgKiBzY2FsZTtcbn1cblxuLyoqXG4gKiBEcmF3cyB0ZXh0IHdpdGggaXRzIHRvcCBsZWZ0IGluayBjb3JuZXIgYXQgKHgsIHkpOiBzY2FsZSBwaXhlbHMgcGVyIGdseXBoXG4gKiBwaXhlbCwgYSByYW1wIG9mIHBhbGV0dGUgaW5kaWNlcyBmcm9tIHRoZSB0b3Agb2YgdGhlIGdseXBoIGNlbGwgKDggcm93cykgdG9cbiAqIGl0cyBib3R0b20sIGFuZCBhbiBvdXRsaW5lIGNvbG91ciBvbmUgcGl4ZWwgYXJvdW5kIHRoZSBpbmsuIGJvbGQgd2lkZW5zIHRoZVxuICogaW5rIGJ5IG9uZSBwaXhlbCB0byB0aGUgcmlnaHQuIFJldHVybnMgdGhlIHdpZHRoIGRyYXduLlxuICovXG5leHBvcnQgZnVuY3Rpb24gVGV4dF9EcmF3KFxuICBpbWFnZSxcbiAgZ2x5cGhzLFxuICB0ZXh0LFxuICB4LFxuICB5LFxuICBzY2FsZSxcbiAgcmFtcCxcbiAgb3V0bGluZSxcbiAgYm9sZCxcbikge1xuICBjb25zdCBtYXNrID0gbmV3IFVpbnQ4QXJyYXkoaW1hZ2Uud2lkdGggKiBpbWFnZS5oZWlnaHQpO1xuICBjb25zdCBtYXJrID0gKHB4LCBweSkgPT4ge1xuICAgIGlmIChweCA8IDAgfHwgcHkgPCAwIHx8IHB4ID49IGltYWdlLndpZHRoIHx8IHB5ID49IGltYWdlLmhlaWdodCkgcmV0dXJuO1xuICAgIG1hc2tbcHkgKiBpbWFnZS53aWR0aCArIHB4XSA9IDE7XG4gIH07XG4gIGxldCBjeCA9IHg7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgdGV4dC5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IGNvZGUgPSB0ZXh0LmNoYXJDb2RlQXQoaSk7XG4gICAgY29uc3QgYiA9IGdseXBoQm91bmRzKGdseXBocywgY29kZSk7XG4gICAgaWYgKGIgPT09IG51bGwpIHtcbiAgICAgIGN4ICs9IChTUEFDRV9DT0xVTU5TICsgR0FQX0NPTFVNTlMpICogc2NhbGU7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgY29uc3QgYml0cyA9IGdseXBocy5nZXQoY29kZSk7XG4gICAgZm9yIChsZXQgZ3kgPSAwOyBneSA8IDg7IGd5KyspIHtcbiAgICAgIGZvciAobGV0IGd4ID0gYlswXTsgZ3ggPD0gYlsxXTsgZ3grKykge1xuICAgICAgICBpZiAoYml0c1tneSAqIDggKyBneF0gPT09IDApIGNvbnRpbnVlO1xuICAgICAgICBmb3IgKGxldCBzeSA9IDA7IHN5IDwgc2NhbGU7IHN5KyspIHtcbiAgICAgICAgICBmb3IgKGxldCBzeCA9IDA7IHN4IDwgc2NhbGU7IHN4KyspIHtcbiAgICAgICAgICAgIGNvbnN0IHB4ID0gY3ggKyAoZ3ggLSBiWzBdKSAqIHNjYWxlICsgc3g7XG4gICAgICAgICAgICBjb25zdCBweSA9IHkgKyBneSAqIHNjYWxlICsgc3k7XG4gICAgICAgICAgICBtYXJrKHB4LCBweSk7XG4gICAgICAgICAgICBpZiAoYm9sZCA9PT0gdHJ1ZSkgbWFyayhweCArIDEsIHB5KTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgY3ggKz0gKGJbMV0gLSBiWzBdICsgMSArIEdBUF9DT0xVTU5TKSAqIHNjYWxlO1xuICB9XG5cbiAgcGFpbnRNYXNrKGltYWdlLCBtYXNrLCBvdXRsaW5lLCAoX3B4LCBweSkgPT4ge1xuICAgIGxldCByb3cgPSBNYXRoLmZsb29yKChweSAtIHkpICogcmFtcC5sZW5ndGggLyAoOCAqIHNjYWxlKSk7XG4gICAgaWYgKHJvdyA8IDApIHJvdyA9IDA7XG4gICAgaWYgKHJvdyA+PSByYW1wLmxlbmd0aCkgcm93ID0gcmFtcC5sZW5ndGggLSAxO1xuICAgIHJldHVybiByYW1wW3Jvd107XG4gIH0pO1xuICByZXR1cm4gVGV4dF9XaWR0aChnbHlwaHMsIHRleHQsIHNjYWxlKTtcbn1cblxuLyoqXG4gKiBBIHRyYW5zcGFyZW50IHdpZHRoIHggaGVpZ2h0IHBpY3R1cmUgb2YgbGluZXMgb2YgdGV4dCwgb25lIHBlciBwaXRjaCBwaXhlbHNcbiAqIGRvd24gZnJvbSB0aGUgdG9wICh0aGUgZmlyc3QgbGluZSdzIGluayBzdGFydHMgeTAgZG93bikuIG86IHsgc2NhbGUsIHJhbXAsXG4gKiBvdXRsaW5lLCBjZW50ZXIgKHRydWUgdG8gY2VudHJlIGVhY2ggbGluZSwgZWxzZSB4MCBmcm9tIHRoZSBsZWZ0KSwgeDAsIHkwLFxuICogYm9sZCB9LlxuICovXG5leHBvcnQgZnVuY3Rpb24gVGV4dF9QaWMoZ2x5cGhzLCBsaW5lcywgd2lkdGgsIGhlaWdodCwgcGl0Y2gsIG8pIHtcbiAgY29uc3QgaW1hZ2UgPSBuZXcgSW1hZ2Uod2lkdGgsIGhlaWdodCwgVFJBTlNQQVJFTlQpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSsrKSB7XG4gICAgY29uc3QgdyA9IFRleHRfV2lkdGgoZ2x5cGhzLCBsaW5lc1tpXSwgby5zY2FsZSk7XG4gICAgY29uc3QgeCA9IG8uY2VudGVyID09PSB0cnVlID8gTWF0aC5mbG9vcigod2lkdGggLSB3KSAvIDIpIDogby54MDtcbiAgICBUZXh0X0RyYXcoXG4gICAgICBpbWFnZSxcbiAgICAgIGdseXBocyxcbiAgICAgIGxpbmVzW2ldLFxuICAgICAgeCxcbiAgICAgIG8ueTAgKyBpICogcGl0Y2gsXG4gICAgICBvLnNjYWxlLFxuICAgICAgby5yYW1wLFxuICAgICAgby5vdXRsaW5lLFxuICAgICAgby5ib2xkLFxuICAgICk7XG4gIH1cbiAgcmV0dXJuIGltYWdlO1xufVxuIiwiLy8gVGhlIGJhc2UncyBzaXggaGVscCBwYWdlcywgZ2Z4L2hlbHAwLmxtcC1oZWxwNS5sbXAgKHdlYi1vbmx5IHRvb2xpbmcpOiB3aGF0XG4vLyBGMSBzaG93cyB3aXRoIFF1YWtlJ3MgZ2FtZSBtb2R1bGUgKHNyYy9nYW1lcy9xdWFrZS9tZW51LnRzIG1IZWxwRHJhdyBkcmF3c1xuLy8gdGhlbSBhdCAoMCwgMCksIGZ1bGwgc2NyZWVuKTsgSWNhcm8ncyBoYXMgbm8gaGVscCBzY3JlZW4uIEVhY2ggaXNcbi8vIDMyMHgyMDAsIG9wYXF1ZTogYSBzbGF0ZSBwYW5lbCwgYSB0aXRsZSBzZXQgbGFyZ2UgKGJpZ2ZvbnQuanMpIGFuZCBsaW5lcyBvZlxuLy8gdGhlIGNvbnNvbGUgZm9udCAodGhlIGNvbmNoYXJzIGx1bXAsIDh4OCBjZWxscywgMzYgY29sdW1ucyBhdCBtb3N0KS4gVGhlXG4vLyB0ZXh0IHN0YXRlcyB0aGUgZGVmYXVsdCBrZXkgYmluZGluZ3Mgb2Ygc3JjL2dhbWVzL3F1YWtlL2RlZmF1bHRfY2ZnLnRzLlxuXG5pbXBvcnQgeyBUZXh0X1BpYywgVGV4dF9XaWR0aCB9IGZyb20gXCIuL2JpZ2ZvbnQuanNcIjtcbmltcG9ydCB7IERpdGhlciwgSGFzaDIsIEltYWdlLCBRcGljX01ha2UsIFRSQU5TUEFSRU5UIH0gZnJvbSBcIi4vcmFzdGVyLmpzXCI7XG5cbmNvbnN0IFRJVExFX1JBTVAgPSBbMTkyLCAxOTMsIDE5NCwgMTk1LCAxOTYsIDE5NywgMTk4LCAxOTldO1xuXG4vKiogW3RpdGxlLCBsaW5lc106IGEgbGluZSBtYXkgYmUgXCJrZXl8d2hhdCBpdCBkb2VzXCIgKi9cbmNvbnN0IFBBR0VTID0gW1xuICBbXG4gICAgXCJJY2Fyb1wiLFxuICAgIFtcbiAgICAgIFwiQSB3ZWItbmF0aXZlIGdhbWUgZW5naW5lIGJhc2VkIG9uXCIsXG4gICAgICBcIm1vZGVybiBRdWFrZSBlbmdpbmVzLlwiLFxuICAgICAgXCJcIixcbiAgICAgIFwiVGhpcyBpcyBJY2FybydzIG93biBiYXNlIGNvbnRlbnQ6XCIsXG4gICAgICBcInRoZSBlbmdpbmUgc3RhcnRzIGFuZCBydW5zIG9uIGl0XCIsXG4gICAgICBcIndpdGggbm8gUXVha2UgZGF0YSBpbnN0YWxsZWQuXCIsXG4gICAgICBcIlwiLFxuICAgICAgXCJVcC9Eb3duIG9yIExlZnQvUmlnaHQgdHVybiB0aGVcIixcbiAgICAgIFwicGFnZXMgb2YgdGhpcyBoZWxwLiBFc2MgbGVhdmVzIGl0LlwiLFxuICAgIF0sXG4gIF0sXG4gIFtcbiAgICBcIk1vdmluZ1wiLFxuICAgIFtcbiAgICAgIFwiVywgVXB8d2FsayBmb3J3YXJkXCIsXG4gICAgICBcIlMsIERvd258d2FsayBiYWNrXCIsXG4gICAgICBcIkEsIER8c3RyYWZlIGxlZnQvcmlnaHRcIixcbiAgICAgIFwiTGVmdCwgUmlnaHR8dHVyblwiLFxuICAgICAgXCJTcGFjZXxqdW1wXCIsXG4gICAgICBcIkUsIEN8c3dpbSB1cCwgc3dpbSBkb3duXCIsXG4gICAgICBcIlNoaWZ0fGhvbGQgdG8gcnVuXCIsXG4gICAgICBcIk1vdXNlfGxvb2sgYXJvdW5kXCIsXG4gICAgICBcIk1vdXNlIDJ8anVtcFwiLFxuICAgIF0sXG4gIF0sXG4gIFtcbiAgICBcIkZpZ2h0aW5nXCIsXG4gICAgW1xuICAgICAgXCJNb3VzZSAxLCBDdHJsfGZpcmVcIixcbiAgICAgIFwiMSB0byA4fGNob29zZSBhIHdlYXBvblwiLFxuICAgICAgXCIvfG5leHQgd2VhcG9uXCIsXG4gICAgICBcIldoZWVsIGRvd258bmV4dCB3ZWFwb25cIixcbiAgICAgIFwiV2hlZWwgdXB8cHJldmlvdXMgd2VhcG9uXCIsXG4gICAgICBcIlRhYnxob2xkIGZvciB0aGUgc2NvcmVzXCIsXG4gICAgXSxcbiAgXSxcbiAgW1xuICAgIFwiS2V5c1wiLFxuICAgIFtcbiAgICAgIFwiRXNjfG1lbnVcIixcbiAgICAgIFwifiBvciBgfGNvbnNvbGVcIixcbiAgICAgIFwiRjF8dGhpcyBoZWxwXCIsXG4gICAgICBcIkYyLCBGM3xzYXZlLCBsb2FkXCIsXG4gICAgICBcIkY0fG9wdGlvbnNcIixcbiAgICAgIFwiRjV8bXVsdGlwbGF5ZXJcIixcbiAgICAgIFwiRjYsIEY5fHF1aWNrIHNhdmUvbG9hZFwiLFxuICAgICAgXCJGMTB8cXVpdFwiLFxuICAgICAgXCJGMTJ8c2NyZWVuc2hvdFwiLFxuICAgICAgXCJQYXVzZXxwYXVzZSB0aGUgZ2FtZVwiLFxuICAgIF0sXG4gIF0sXG4gIFtcbiAgICBcIk11bHRpcGxheWVyXCIsXG4gICAgW1xuICAgICAgXCJGNSBvcGVucyB0aGUgbXVsdGlwbGF5ZXIgbWVudTpcIixcbiAgICAgIFwiXCIsXG4gICAgICBcIkpvaW4gR2FtZXxmaW5kIGEgcm9vbVwiLFxuICAgICAgXCJOZXcgR2FtZXxob3N0IGEgZ2FtZVwiLFxuICAgICAgXCJTZXR1cHxuYW1lIGFuZCBjb2xvdXJzXCIsXG4gICAgICBcIlwiLFxuICAgICAgXCJUfHRhbGsgdG8gZXZlcnlvbmVcIixcbiAgICAgIFwiVGFifGhvbGQgZm9yIHRoZSBzY29yZXNcIixcbiAgICBdLFxuICBdLFxuICBbXG4gICAgXCJDb25zb2xlXCIsXG4gICAgW1xuICAgICAgXCJPcGVuIGl0IHdpdGggfiBvciBgLiBTb21lIGNvbW1hbmRzOlwiLFxuICAgICAgXCJcIixcbiAgICAgIFwibWFwIG5hbWV8c3RhcnQgYSBtYXBcIixcbiAgICAgIFwiYmluZCBrZXkgY21kfGJpbmQgYSBrZXlcIixcbiAgICAgIFwiZXhlYyBmaWxlfHJ1biBhIGNvbmZpZyBmaWxlXCIsXG4gICAgICBcImVjaG8gdGV4dHxwcmludCBhIGxpbmVcIixcbiAgICAgIFwiY21kbGlzdHxsaXN0IHRoZSBjb21tYW5kc1wiLFxuICAgICAgXCJjdmFybGlzdHxsaXN0IHRoZSBzZXR0aW5nc1wiLFxuICAgICAgXCJxdWl0fGxlYXZlXCIsXG4gICAgXSxcbiAgXSxcbl07XG5cbi8qKiBEcmF3cyB0ZXh0IHdpdGggdGhlIGNvbmNoYXJzIGx1bXAncyBvd24gcGl4ZWxzIChpbmsgYW5kIHNoYWRvdykgKi9cbmZ1bmN0aW9uIGRyYXdDaGFycyhpbWFnZSwgY29uY2hhcnMsIHRleHQsIHgsIHksIGNvbG91ckhhbGYpIHtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCB0ZXh0Lmxlbmd0aDsgaSsrKSB7XG4gICAgY29uc3QgY29kZSA9IHRleHQuY2hhckNvZGVBdChpKSArIChjb2xvdXJIYWxmID8gMTI4IDogMCk7XG4gICAgY29uc3Qgb3ggPSAoY29kZSAmIDE1KSAqIDg7XG4gICAgY29uc3Qgb3kgPSAoY29kZSA+PiA0KSAqIDg7XG4gICAgZm9yIChsZXQgY3kgPSAwOyBjeSA8IDg7IGN5KyspIHtcbiAgICAgIGZvciAobGV0IGN4ID0gMDsgY3ggPCA4OyBjeCsrKSB7XG4gICAgICAgIGNvbnN0IGMgPSBjb25jaGFyc1sob3kgKyBjeSkgKiAxMjggKyBveCArIGN4XTtcbiAgICAgICAgaWYgKGMgIT09IDApIGltYWdlLnNldCh4ICsgaSAqIDggKyBjeCwgeSArIGN5LCBjKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbn1cblxuLyoqIFRoZSBwYWdlJ3Mgc2xhdGUgYmFja2dyb3VuZCBhbmQgaXRzIGZyYW1lICovXG5mdW5jdGlvbiBiYWNrZ3JvdW5kKGltYWdlKSB7XG4gIGNvbnN0IHcgPSBpbWFnZS53aWR0aDtcbiAgY29uc3QgaCA9IGltYWdlLmhlaWdodDtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBoOyB5KyspIHtcbiAgICBjb25zdCB2ID0gTWF0aC5mbG9vcigoaCAtIDEgLSB5KSAqIDMyIC8gKGggLSAxKSk7XG4gICAgY29uc3QgYmFzZSA9IDMzICsgKHYgPj4gNCk7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCB3OyB4KyspIHtcbiAgICAgIGxldCBjID0gRGl0aGVyKHgsIHksIGJhc2UsIGJhc2UgKyAxLCB2ICYgMTUpO1xuICAgICAgaWYgKEhhc2gyKHgsIHksIDExKSAlIDEzID09PSAwKSBjID0gYmFzZTtcbiAgICAgIGltYWdlLnNldCh4LCB5LCBjKTtcbiAgICB9XG4gIH1cbiAgaW1hZ2UuZmlsbCg2LCA2LCB3IC0gMTIsIDEsIDE5NSk7XG4gIGltYWdlLmZpbGwoNiwgaCAtIDcsIHcgLSAxMiwgMSwgMTk1KTtcbiAgaW1hZ2UuZmlsbCg2LCA2LCAxLCBoIC0gMTIsIDE5NSk7XG4gIGltYWdlLmZpbGwodyAtIDcsIDYsIDEsIGggLSAxMiwgMTk1KTtcbiAgaW1hZ2UuZmlsbCg4LCA4LCB3IC0gMTYsIDEsIDM4KTtcbiAgaW1hZ2UuZmlsbCg4LCBoIC0gOSwgdyAtIDE2LCAxLCAzMyk7XG4gIGltYWdlLmZpbGwoOCwgOCwgMSwgaCAtIDE2LCAzOCk7XG4gIGltYWdlLmZpbGwodyAtIDksIDgsIDEsIGggLSAxNiwgMzMpO1xufVxuXG4vKiogVGhlIHNpeCBwYWdlczogYW4gYXJyYXkgb2YgeyBuYW1lLCBkYXRhIH0gKFwiZ2Z4L2hlbHAwLmxtcFwiLi4uKSAqL1xuZXhwb3J0IGZ1bmN0aW9uIEhlbHBfQnVpbGQoZ2x5cGhzLCBjb25jaGFycykge1xuICBjb25zdCBvdXQgPSBbXTtcbiAgZm9yIChsZXQgbiA9IDA7IG4gPCBQQUdFUy5sZW5ndGg7IG4rKykge1xuICAgIGNvbnN0IFtoZWFkaW5nLCBsaW5lc10gPSBQQUdFU1tuXTtcbiAgICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSgzMjAsIDIwMCwgMzQpO1xuICAgIGJhY2tncm91bmQoaW1hZ2UpO1xuXG4gICAgY29uc3QgaGVhZCA9IFRleHRfUGljKFxuICAgICAgZ2x5cGhzLFxuICAgICAgW2hlYWRpbmddLFxuICAgICAgMzIwLFxuICAgICAgMjgsXG4gICAgICAyOCxcbiAgICAgIHtcbiAgICAgICAgc2NhbGU6IDMsXG4gICAgICAgIHJhbXA6IFRJVExFX1JBTVAsXG4gICAgICAgIG91dGxpbmU6IDIwNixcbiAgICAgICAgY2VudGVyOiB0cnVlLFxuICAgICAgICB5MDogMixcbiAgICAgIH0sXG4gICAgKTtcbiAgICBmb3IgKGxldCB5ID0gMDsgeSA8IDI4OyB5KyspIHtcbiAgICAgIGZvciAobGV0IHggPSAwOyB4IDwgMzIwOyB4KyspIHtcbiAgICAgICAgY29uc3QgYyA9IGhlYWQuZ2V0KHgsIHkpO1xuICAgICAgICBpZiAoYyAhPT0gVFJBTlNQQVJFTlQpIGltYWdlLnNldCh4LCAxOCArIHksIGMpO1xuICAgICAgfVxuICAgIH1cbiAgICBjb25zdCBydWxlID0gVGV4dF9XaWR0aChnbHlwaHMsIGhlYWRpbmcsIDMpICsgMjQ7XG4gICAgaW1hZ2UuZmlsbCgxNjAgLSAocnVsZSA+PiAxKSwgNTAsIHJ1bGUsIDEsIDE5NSk7XG5cbiAgICBsZXQgeSA9IDY0O1xuICAgIGZvciAoY29uc3QgbGluZSBvZiBsaW5lcykge1xuICAgICAgY29uc3QgYmFyID0gbGluZS5pbmRleE9mKFwifFwiKTtcbiAgICAgIGlmIChiYXIgPCAwKSB7XG4gICAgICAgIGRyYXdDaGFycyhpbWFnZSwgY29uY2hhcnMsIGxpbmUsIDI0LCB5LCBmYWxzZSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBkcmF3Q2hhcnMoaW1hZ2UsIGNvbmNoYXJzLCBsaW5lLnN1YnN0cmluZygwLCBiYXIpLCAyNCwgeSwgdHJ1ZSk7XG4gICAgICAgIGRyYXdDaGFycyhpbWFnZSwgY29uY2hhcnMsIGxpbmUuc3Vic3RyaW5nKGJhciArIDEpLCAxMzYsIHksIGZhbHNlKTtcbiAgICAgIH1cbiAgICAgIHkgKz0gMTI7XG4gICAgfVxuXG4gICAgb3V0LnB1c2goeyBuYW1lOiBcImdmeC9oZWxwXCIgKyBuICsgXCIubG1wXCIsIGRhdGE6IFFwaWNfTWFrZShpbWFnZSkgfSk7XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cblxuLyoqXG4gKiBUaGUgcGFnZXMnIHRleHQsIFt0aXRsZSwgbGluZXNdLCBmb3IgdGhlIHRlc3QgdGhhdCBob2xkcyB0aGVtIHRvIHdoYXRcbiAqIGZpdHM6IHBsYWluIGxpbmVzIHRvIDM2IGNoYXJhY3RlcnMsIGEga2V5IHRvIDEzLCBpdHMgZGVzY3JpcHRpb24gdG8gMjEuXG4gKi9cbmV4cG9ydCBjb25zdCBIRUxQX1BBR0VTID0gUEFHRVM7XG4iLCIvLyBUaGUgYmFzZSdzIEhVRCBpY29ucyAod2ViLW9ubHkgdG9vbGluZyk6IHRoZSB3ZWFwb25zLCBrZXlzLCBwb3dlcnVwcywgYW1tb1xuLy8gYW5kIGFybW91ciBwaWN0dXJlcyBvZiB0aGUgc3RhdHVzIGJhci4gRWFjaCBpcyBkcmF3biBieSBjb2RlLCBmcm9tXG4vLyByZWN0YW5nbGVzLCBjaXJjbGVzIGFuZCBwb2x5Z29ucywgaW4gKnRvbmVzKiAob3V0bGluZSwgZGFyaywgbWlkLCBsaWdodCxcbi8vIHdoaXRlLCBhY2NlbnQpIHJhdGhlciB0aGFuIHBhbGV0dGUgaW5kaWNlczsgdGhlIGNhbGxlciBwaWNrcyBhIGNvbG91ciBrZXlcbi8vIHRoYXQgbWFwcyB0aGUgdG9uZXMgdG8gdGhlIHBhbGV0dGUsIHNvIG9uZSBkcmF3aW5nIGdpdmVzIHRoZSBwbGFpbiwgc2VsZWN0ZWRcbi8vIGFuZCBmbGFzaGluZyB3ZWFwb24gaWNvbnMsIG9yIHRoZSB0aHJlZSBhcm1vdXIgY29sb3Vycy4gT3V0bGluZXMgYXJlIGFkZGVkXG4vLyBhdXRvbWF0aWNhbGx5IGFyb3VuZCB3aGF0IGlzIGRyYXduLiBJbnRlZ2VyIGFuZCBJRUVFICsgLSAqIC8gb25seSAoc2VlXG4vLyByYXN0ZXIuanMpLCBzbyB0aGUgcGFrJ3MgU0hBLTI1NiBob2xkcyBvbiBldmVyeSBwbGF0Zm9ybS5cblxuaW1wb3J0IHtcbiAgSW1hZ2UsXG4gIGluQ2lyY2xlLFxuICBpblBvbHlnb24sXG4gIFFwaWNfTWFrZSxcbiAgVFJBTlNQQVJFTlQsXG59IGZyb20gXCIuL3Jhc3Rlci5qc1wiO1xuXG4vKiogVG9uZXM6IDAgaXMgdHJhbnNwYXJlbnQgKi9cbmV4cG9ydCBjb25zdCBUX05PTkUgPSAwO1xuZXhwb3J0IGNvbnN0IFRfT1VUTElORSA9IDE7XG5leHBvcnQgY29uc3QgVF9EQVJLID0gMjtcbmV4cG9ydCBjb25zdCBUX01JRCA9IDM7XG5leHBvcnQgY29uc3QgVF9MSUdIVCA9IDQ7XG5leHBvcnQgY29uc3QgVF9XSElURSA9IDU7XG5leHBvcnQgY29uc3QgVF9BQ0NFTlQgPSA2O1xuXG4vKiogQSB3aWR0aCB4IGhlaWdodCBkcmF3aW5nIG9mIHRvbmVzLCBhbGwgdHJhbnNwYXJlbnQgKi9cbmNvbnN0IFRvbmVzID0gKHdpZHRoLCBoZWlnaHQpID0+IG5ldyBJbWFnZSh3aWR0aCwgaGVpZ2h0LCBUX05PTkUpO1xuXG5mdW5jdGlvbiBjaXJjbGUodCwgY3gsIGN5LCByLCB0b25lKSB7XG4gIHQuc2hhcGUoKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIGN4LCBjeSwgciksICgpID0+IHRvbmUpO1xufVxuXG5mdW5jdGlvbiBwb2x5Z29uKHQsIHB0cywgdG9uZSkge1xuICB0LnNoYXBlKCh4LCB5KSA9PiBpblBvbHlnb24oeCwgeSwgcHRzKSwgKCkgPT4gdG9uZSk7XG59XG5cbi8qKiBBIGhvcml6b250YWwgY3lsaW5kZXI6IGxpZ2h0IG9uIHRvcCwgbWlkLCBkYXJrIHVuZGVyICovXG5mdW5jdGlvbiBjeWwodCwgeCwgeSwgdywgaCkge1xuICBmb3IgKGxldCBqID0gMDsgaiA8IGg7IGorKykge1xuICAgIGxldCB0b25lID0gVF9NSUQ7XG4gICAgaWYgKGggPT09IDEpIHRvbmUgPSBUX01JRDtcbiAgICBlbHNlIGlmIChqID09PSAwKSB0b25lID0gVF9MSUdIVDtcbiAgICBlbHNlIGlmIChqID09PSBoIC0gMSkgdG9uZSA9IFRfREFSSztcbiAgICB0LmZpbGwoeCwgeSArIGosIHcsIDEsIHRvbmUpO1xuICB9XG59XG5cbi8qKiBBIHZlcnRpY2FsIGN5bGluZGVyOiBsaWdodCBvbiB0aGUgbGVmdCwgbWlkLCBkYXJrIG9uIHRoZSByaWdodCAqL1xuZnVuY3Rpb24gdmN5bCh0LCB4LCB5LCB3LCBoKSB7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgdzsgaSsrKSB7XG4gICAgbGV0IHRvbmUgPSBUX01JRDtcbiAgICBpZiAodyA9PT0gMSkgdG9uZSA9IFRfTUlEO1xuICAgIGVsc2UgaWYgKGkgPT09IDApIHRvbmUgPSBUX0xJR0hUO1xuICAgIGVsc2UgaWYgKGkgPT09IHcgLSAxKSB0b25lID0gVF9EQVJLO1xuICAgIHQuZmlsbCh4ICsgaSwgeSwgMSwgaCwgdG9uZSk7XG4gIH1cbn1cblxuLyoqIE91dGxpbmVzIHRoZSBkcmF3aW5nOiBldmVyeSBlbXB0eSBwaXhlbCBuZXh0IHRvIGEgZHJhd24gb25lICovXG5mdW5jdGlvbiBvdXRsaW5lKHQpIHtcbiAgY29uc3QgZHJhd24gPSAoeCwgeSkgPT5cbiAgICB4ID49IDAgJiYgeSA+PSAwICYmIHggPCB0LndpZHRoICYmIHkgPCB0LmhlaWdodCAmJiB0LmdldCh4LCB5KSAhPT0gVF9OT05FO1xuICBjb25zdCBtYXJrcyA9IFtdO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IHQuaGVpZ2h0OyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHQud2lkdGg7IHgrKykge1xuICAgICAgaWYgKGRyYXduKHgsIHkpKSBjb250aW51ZTtcbiAgICAgIGlmIChcbiAgICAgICAgZHJhd24oeCAtIDEsIHkpIHx8IGRyYXduKHggKyAxLCB5KSB8fCBkcmF3bih4LCB5IC0gMSkgfHxcbiAgICAgICAgZHJhd24oeCwgeSArIDEpXG4gICAgICApIG1hcmtzLnB1c2goeCwgeSk7XG4gICAgfVxuICB9XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgbWFya3MubGVuZ3RoOyBpICs9IDIpIHtcbiAgICB0LnNldChtYXJrc1tpXSwgbWFya3NbaSArIDFdLCBUX09VVExJTkUpO1xuICB9XG4gIHJldHVybiB0O1xufVxuXG4vKipcbiAqIENvbG91ciBrZXlzOiB0aGUgcGFsZXR0ZSBpbmRleCBvZiBlYWNoIHRvbmUgKG91dGxpbmUsIGRhcmssIG1pZCwgbGlnaHQsXG4gKiB3aGl0ZSwgYWNjZW50KSwgZm9yIFF1YWtlJ3MgcGFsZXR0ZS5cbiAqL1xuZXhwb3J0IGNvbnN0IEtFWVMgPSB7XG4gIGdyZXk6IFsxLCA0LCA4LCAxMiwgMTUsIDk1XSxcbiAgZ29sZDogWzIwNSwgMTk5LCAxOTUsIDE5MywgMTkyLCAxMTFdLFxuICBzaWx2ZXI6IFsyLCA2LCAxMCwgMTMsIDE1LCAxMzRdLFxuICByZWQ6IFsyMjUsIDIyOSwgMjMxLCAyMzMsIDIzOCwgMTA5XSxcbiAgZ3JlZW46IFsxODksIDE4MywgMTc5LCAxNzcsIDE3NiwgMTA5XSxcbiAgYmx1ZTogWzIyMSwgMjE0LCAyMTEsIDIwOSwgMjQ1LCAxMDldLFxuICBzdGVlbDogWzIyMSwgMzYsIDQxLCA0NSwgMjQ1LCA5NF0sXG59O1xuXG4vKiogQSBkcmF3aW5nIGFzIGEgcXBpYyB0aHJvdWdoIGEga2V5ICh0b25lIDAgc3RheXMgdHJhbnNwYXJlbnQpICovXG5leHBvcnQgZnVuY3Rpb24gSWNvbl9QaWModG9uZXMsIGtleSkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSh0b25lcy53aWR0aCwgdG9uZXMuaGVpZ2h0LCBUUkFOU1BBUkVOVCk7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgdG9uZXMuZGF0YS5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IHQgPSB0b25lcy5kYXRhW2ldO1xuICAgIGlmICh0ICE9PSBUX05PTkUpIGltYWdlLmRhdGFbaV0gPSBrZXlbdCAtIDFdO1xuICB9XG4gIHJldHVybiBRcGljX01ha2UoaW1hZ2UpO1xufVxuXG4vKipcbiAqIFRoZSB3ZWFwb25zLCBpbiB0aGUgZW5naW5lJ3Mgb3JkZXI6IHNob3RndW4sIHNzaG90Z3VuLCBuYWlsZ3VuLCBzbmFpbGd1bixcbiAqIHJsYXVuY2ggKGdyZW5hZGVzKSwgc3JsYXVuY2ggKHJvY2tldHMpLCBsaWdodG5nLiAyNHgxNiwgdGhlIGxpZ2h0bmluZyBndW5cbiAqIDQ4eDE2LCBhbGwgcG9pbnRpbmcgcmlnaHQgd2l0aCBhIHBpeGVsIG9mIHJvb20gZm9yIHRoZSBvdXRsaW5lLlxuICovXG5leHBvcnQgY29uc3QgV0VBUE9OX05BTUVTID0gW1xuICBcInNob3RndW5cIixcbiAgXCJzc2hvdGd1blwiLFxuICBcIm5haWxndW5cIixcbiAgXCJzbmFpbGd1blwiLFxuICBcInJsYXVuY2hcIixcbiAgXCJzcmxhdW5jaFwiLFxuICBcImxpZ2h0bmdcIixcbl07XG5cbmV4cG9ydCBmdW5jdGlvbiBXZWFwb25fRHJhdyhuYW1lKSB7XG4gIGNvbnN0IHdpZGUgPSBuYW1lID09PSBcImxpZ2h0bmdcIjtcbiAgY29uc3QgdCA9IFRvbmVzKHdpZGUgPyA0OCA6IDI0LCAxNik7XG4gIHN3aXRjaCAobmFtZSkge1xuICAgIGNhc2UgXCJzaG90Z3VuXCI6XG4gICAgICB0LmZpbGwoMSwgOCwgNywgNCwgVF9BQ0NFTlQpOyAvLyBzdG9ja1xuICAgICAgdC5maWxsKDEsIDgsIDcsIDEsIFRfTElHSFQpO1xuICAgICAgY3lsKHQsIDcsIDYsIDYsIDQpOyAvLyByZWNlaXZlclxuICAgICAgY3lsKHQsIDEyLCA1LCAxMCwgMyk7IC8vIGJhcnJlbFxuICAgICAgY3lsKHQsIDEyLCA4LCA4LCAyKTsgLy8gbWFnYXppbmUgdHViZVxuICAgICAgdC5maWxsKDE0LCAxMCwgNSwgMiwgVF9BQ0NFTlQpOyAvLyBwdW1wXG4gICAgICB0LmZpbGwoOSwgMTAsIDEsIDMsIFRfREFSSyk7IC8vIHRyaWdnZXJcbiAgICAgIHQuZmlsbCgyMSwgNSwgMSwgMSwgVF9XSElURSk7XG4gICAgICBicmVhaztcbiAgICBjYXNlIFwic3Nob3RndW5cIjpcbiAgICAgIHQuZmlsbCgwLCA4LCA3LCA0LCBUX0FDQ0VOVCk7XG4gICAgICB0LmZpbGwoMCwgOCwgNywgMSwgVF9MSUdIVCk7XG4gICAgICBjeWwodCwgNiwgNSwgNSwgNSk7XG4gICAgICBjeWwodCwgMTAsIDQsIDEyLCAzKTsgLy8gdXBwZXIgYmFycmVsXG4gICAgICBjeWwodCwgMTAsIDcsIDEyLCAzKTsgLy8gbG93ZXIgYmFycmVsXG4gICAgICB0LmZpbGwoMTMsIDEwLCA2LCAyLCBUX0FDQ0VOVCk7XG4gICAgICB0LmZpbGwoOCwgMTAsIDEsIDMsIFRfREFSSyk7XG4gICAgICB0LmZpbGwoMjEsIDQsIDEsIDEsIFRfV0hJVEUpO1xuICAgICAgYnJlYWs7XG4gICAgY2FzZSBcIm5haWxndW5cIjpcbiAgICAgIGN5bCh0LCA0LCA2LCAxMywgNSk7IC8vIGJvZHlcbiAgICAgIGN5bCh0LCAxNywgNywgNSwgMik7IC8vIGJhcnJlbFxuICAgICAgdC5maWxsKDcsIDMsIDYsIDMsIFRfTUlEKTsgLy8gbWFnYXppbmVcbiAgICAgIHQuZmlsbCg4LCA0LCAxLCAxLCBUX1dISVRFKTtcbiAgICAgIHQuZmlsbCgxMCwgNCwgMSwgMSwgVF9XSElURSk7XG4gICAgICB0LmZpbGwoOCwgMTEsIDMsIDQsIFRfQUNDRU5UKTsgLy8gZ3JpcFxuICAgICAgdC5maWxsKDIxLCA3LCAxLCAxLCBUX1dISVRFKTtcbiAgICAgIGJyZWFrO1xuICAgIGNhc2UgXCJzbmFpbGd1blwiOlxuICAgICAgY3lsKHQsIDIsIDUsIDE1LCA2KTtcbiAgICAgIGN5bCh0LCAxNywgNSwgNSwgMik7XG4gICAgICBjeWwodCwgMTcsIDgsIDUsIDIpO1xuICAgICAgY3lsKHQsIDUsIDIsIDksIDMpOyAvLyBkcnVtXG4gICAgICB0LmZpbGwoNywgMywgMSwgMSwgVF9XSElURSk7XG4gICAgICB0LmZpbGwoMTAsIDMsIDEsIDEsIFRfV0hJVEUpO1xuICAgICAgdC5maWxsKDYsIDExLCAzLCA0LCBUX0FDQ0VOVCk7XG4gICAgICB0LmZpbGwoMTIsIDExLCAzLCAzLCBUX0RBUkspO1xuICAgICAgdC5maWxsKDIxLCA1LCAxLCAxLCBUX1dISVRFKTtcbiAgICAgIGJyZWFrO1xuICAgIGNhc2UgXCJybGF1bmNoXCI6XG4gICAgICB0LmZpbGwoMSwgOCwgNSwgMywgVF9BQ0NFTlQpO1xuICAgICAgY2lyY2xlKHQsIDEwLCA4LCA0LjQsIFRfTUlEKTsgLy8gZHJ1bVxuICAgICAgY2lyY2xlKHQsIDksIDcsIDIuNCwgVF9MSUdIVCk7XG4gICAgICB0LmZpbGwoMTAsIDcsIDEsIDEsIFRfQUNDRU5UKTtcbiAgICAgIHQuZmlsbCg4LCA5LCAxLCAxLCBUX0FDQ0VOVCk7XG4gICAgICBjeWwodCwgMTQsIDYsIDgsIDMpO1xuICAgICAgdC5maWxsKDksIDEyLCAzLCAzLCBUX0FDQ0VOVCk7XG4gICAgICB0LmZpbGwoMjEsIDYsIDEsIDEsIFRfV0hJVEUpO1xuICAgICAgYnJlYWs7XG4gICAgY2FzZSBcInNybGF1bmNoXCI6XG4gICAgICBjeWwodCwgMywgNCwgMTgsIDUpOyAvLyB0dWJlXG4gICAgICB0LmZpbGwoMjAsIDMsIDIsIDcsIFRfREFSSyk7IC8vIGZsYXJlZCBtdXp6bGVcbiAgICAgIHQuZmlsbCgyMCwgMywgMiwgMSwgVF9MSUdIVCk7XG4gICAgICB0LmZpbGwoMSwgNSwgMiwgMywgVF9EQVJLKTtcbiAgICAgIHQuZmlsbCg4LCAyLCAzLCAyLCBUX0RBUkspOyAvLyBzaWdodFxuICAgICAgdC5maWxsKDksIDksIDMsIDUsIFRfQUNDRU5UKTtcbiAgICAgIHQuZmlsbCgxNCwgOSwgMiwgMywgVF9EQVJLKTtcbiAgICAgIHQuZmlsbCg1LCA1LCAxLCAxLCBUX1dISVRFKTtcbiAgICAgIHQuZmlsbCgxNywgNSwgMiwgMywgVF9BQ0NFTlQpOyAvLyB0aGUgcm9ja2V0J3MgZmlucyBhdCB0aGUgbXV6emxlXG4gICAgICBicmVhaztcbiAgICBjYXNlIFwibGlnaHRuZ1wiOlxuICAgICAgdC5maWxsKDAsIDcsIDUsIDMsIFRfQUNDRU5UKTtcbiAgICAgIGN5bCh0LCA0LCA2LCAxNiwgNSk7XG4gICAgICB0LmZpbGwoOCwgMTEsIDMsIDQsIFRfQUNDRU5UKTtcbiAgICAgIGN5bCh0LCAxOSwgNywgMjQsIDMpOyAvLyBiYXJyZWxcbiAgICAgIGZvciAobGV0IHggPSAyMjsgeCA8PSAzODsgeCArPSA0KSB7XG4gICAgICAgIHQuZmlsbCh4LCA1LCAyLCA3LCBUX0FDQ0VOVCk7IC8vIGNvaWxzXG4gICAgICAgIHQuZmlsbCh4LCA1LCAyLCAxLCBUX0xJR0hUKTtcbiAgICAgIH1cbiAgICAgIHQuZmlsbCg0MiwgNCwgMiwgMiwgVF9XSElURSk7IC8vIHRoZSBwcm9uZ3NcbiAgICAgIHQuZmlsbCg0MiwgMTEsIDIsIDIsIFRfV0hJVEUpO1xuICAgICAgdC5maWxsKDQ0LCAzLCAyLCAyLCBUX0xJR0hUKTtcbiAgICAgIHQuZmlsbCg0NCwgMTIsIDIsIDIsIFRfTElHSFQpO1xuICAgICAgdC5maWxsKDQ1LCA3LCAyLCAyLCBUX1dISVRFKTsgLy8gdGhlIGFyY1xuICAgICAgYnJlYWs7XG4gICAgZGVmYXVsdDpcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIldlYXBvbl9EcmF3OiBubyB3ZWFwb24gXCIgKyBuYW1lKTtcbiAgfVxuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cblxuLyoqIEEgc2lsdmVyIG9yIGdvbGQga2V5LCAxNngxNjogYSByaW5nLCBhIHNoYWZ0IGFuZCB0d28gdGVldGggKi9cbmV4cG9ydCBmdW5jdGlvbiBLZXlfRHJhdygpIHtcbiAgY29uc3QgdCA9IFRvbmVzKDE2LCAxNik7XG4gIGNpcmNsZSh0LCA4LCA0LjUsIDMuNiwgVF9NSUQpO1xuICBjaXJjbGUodCwgOCwgNC41LCAxLjYsIFRfTk9ORSk7XG4gIHQuZmlsbCg1LCAyLCAyLCAxLCBUX0xJR0hUKTtcbiAgdC5maWxsKDcsIDgsIDIsIDcsIFRfTUlEKTtcbiAgdC5maWxsKDcsIDgsIDEsIDcsIFRfTElHSFQpO1xuICB0LmZpbGwoOSwgMTEsIDMsIDIsIFRfTUlEKTtcbiAgdC5maWxsKDksIDE0LCAyLCAxLCBUX01JRCk7XG4gIHJldHVybiBvdXRsaW5lKHQpO1xufVxuXG4vKiogVGhlIGludmlzaWJpbGl0eSBwaWNrLXVwLCAxNngxNjogYW4gZXllICovXG5leHBvcnQgZnVuY3Rpb24gSW52aXNfRHJhdygpIHtcbiAgY29uc3QgdCA9IFRvbmVzKDE2LCAxNik7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgMTY7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgMTY7IHgrKykge1xuICAgICAgY29uc3QgZHggPSAoeCArIDAuNSAtIDgpIC8gNztcbiAgICAgIGNvbnN0IGR5ID0gKHkgKyAwLjUgLSA4KSAvIDQuMjtcbiAgICAgIGlmIChkeCAqIGR4ICsgZHkgKiBkeSA8PSAxKSB0LnNldCh4LCB5LCBUX0xJR0hUKTtcbiAgICB9XG4gIH1cbiAgY2lyY2xlKHQsIDgsIDgsIDMuMiwgVF9NSUQpO1xuICBjaXJjbGUodCwgOCwgOCwgMS42LCBUX0RBUkspO1xuICB0LnNldCg3LCA3LCBUX1dISVRFKTtcbiAgcmV0dXJuIG91dGxpbmUodCk7XG59XG5cbi8qKiBUaGUgaW52dWxuZXJhYmlsaXR5IHBpY2stdXAsIDE2eDE2OiBhIHNoaWVsZCB3aXRoIGEgc3RhciAqL1xuZXhwb3J0IGZ1bmN0aW9uIEludnVsbl9EcmF3KCkge1xuICBjb25zdCB0ID0gVG9uZXMoMTYsIDE2KTtcbiAgcG9seWdvbih0LCBbMiwgMSwgMTQsIDEsIDE0LCA4LCA4LCAxNSwgMiwgOF0sIFRfTUlEKTtcbiAgcG9seWdvbih0LCBbMywgMiwgOCwgMiwgOCwgMTMsIDMsIDhdLCBUX0xJR0hUKTtcbiAgcG9seWdvbih0LCBbXG4gICAgOCxcbiAgICA0LFxuICAgIDksXG4gICAgNyxcbiAgICAxMixcbiAgICA3LFxuICAgIDkuNixcbiAgICA5LFxuICAgIDEwLjUsXG4gICAgMTIsXG4gICAgOCxcbiAgICAxMCxcbiAgICA1LjUsXG4gICAgMTIsXG4gICAgNi40LFxuICAgIDksXG4gICAgNCxcbiAgICA3LFxuICAgIDcsXG4gICAgNyxcbiAgXSwgVF9BQ0NFTlQpO1xuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cblxuLyoqIFRoZSBiaW9zdWl0IHBpY2stdXAsIDE2eDE2OiBhIGhlbG1ldCBhbmQgc2hvdWxkZXJzICovXG5leHBvcnQgZnVuY3Rpb24gU3VpdF9EcmF3KCkge1xuICBjb25zdCB0ID0gVG9uZXMoMTYsIDE2KTtcbiAgdC5maWxsKDIsIDExLCAxMiwgNCwgVF9EQVJLKTtcbiAgdC5maWxsKDIsIDExLCAxMiwgMSwgVF9NSUQpO1xuICBjaXJjbGUodCwgOCwgNi41LCA1LjIsIFRfTUlEKTtcbiAgY2lyY2xlKHQsIDcsIDUuNSwgMi41LCBUX0xJR0hUKTtcbiAgdC5maWxsKDQsIDUsIDgsIDQsIFRfQUNDRU5UKTsgLy8gdGhlIHZpc29yXG4gIHQuZmlsbCg1LCA1LCAyLCAxLCBUX1dISVRFKTtcbiAgcmV0dXJuIG91dGxpbmUodCk7XG59XG5cbi8qKiBUaGUgcXVhZCBkYW1hZ2UgcGljay11cCwgMTZ4MTY6IGZvdXIgc3F1YXJlcyBpbiBhIGZyYW1lICovXG5leHBvcnQgZnVuY3Rpb24gUXVhZF9EcmF3KCkge1xuICBjb25zdCB0ID0gVG9uZXMoMTYsIDE2KTtcbiAgdC5maWxsKDEsIDEsIDE0LCAxNCwgVF9EQVJLKTtcbiAgdC5maWxsKDIsIDIsIDUsIDUsIFRfQUNDRU5UKTtcbiAgdC5maWxsKDksIDIsIDUsIDUsIFRfQUNDRU5UKTtcbiAgdC5maWxsKDIsIDksIDUsIDUsIFRfQUNDRU5UKTtcbiAgdC5maWxsKDksIDksIDUsIDUsIFRfQUNDRU5UKTtcbiAgdC5maWxsKDIsIDIsIDUsIDEsIFRfV0hJVEUpO1xuICB0LmZpbGwoOSwgMiwgNSwgMSwgVF9XSElURSk7XG4gIHQuZmlsbCgyLCA5LCA1LCAxLCBUX1dISVRFKTtcbiAgdC5maWxsKDksIDksIDUsIDEsIFRfV0hJVEUpO1xuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cblxuLyoqIFR3byBzaG90Z3VuIHNoZWxscyBzdGFuZGluZyB1cCwgMjR4MjQgKi9cbmV4cG9ydCBmdW5jdGlvbiBTaGVsbHNfRHJhdygpIHtcbiAgY29uc3QgdCA9IFRvbmVzKDI0LCAyNCk7XG4gIGZvciAoY29uc3QgeCBvZiBbNCwgMTNdKSB7XG4gICAgdmN5bCh0LCB4LCA1LCA3LCAxMSk7IC8vIHRoZSBwbGFzdGljXG4gICAgdC5maWxsKHgsIDE2LCA3LCA0LCBUX0FDQ0VOVCk7IC8vIHRoZSBicmFzc1xuICAgIHQuZmlsbCh4LCAxNiwgNywgMSwgVF9XSElURSk7XG4gICAgdC5maWxsKHggKyAxLCAzLCA1LCAyLCBUX0RBUkspOyAvLyB0aGUgY3JpbXBcbiAgfVxuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cblxuLyoqIEEgYnVuZGxlIG9mIG5haWxzLCAyNHgyNCAqL1xuZXhwb3J0IGZ1bmN0aW9uIE5haWxzX0RyYXcoKSB7XG4gIGNvbnN0IHQgPSBUb25lcygyNCwgMjQpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IDQ7IGkrKykge1xuICAgIGNvbnN0IHggPSAzICsgaSAqIDU7XG4gICAgdC5maWxsKHgsIDQsIDQsIDIsIFRfTElHSFQpOyAvLyB0aGUgaGVhZHNcbiAgICB0LmZpbGwoeCArIDEsIDYsIDIsIDE0LCBUX01JRCk7IC8vIHRoZSBzaGFmdHNcbiAgICB0LmZpbGwoeCArIDEsIDYsIDEsIDE0LCBUX0xJR0hUKTtcbiAgICB0LmZpbGwoeCArIDEsIDIwLCAxLCAxLCBUX0RBUkspOyAvLyB0aGUgcG9pbnRzXG4gIH1cbiAgdC5maWxsKDIsIDEyLCAyMCwgMywgVF9BQ0NFTlQpOyAvLyB0aGUgYmFuZFxuICB0LmZpbGwoMiwgMTIsIDIwLCAxLCBUX1dISVRFKTtcbiAgcmV0dXJuIG91dGxpbmUodCk7XG59XG5cbi8qKiBBIHJvY2tldCBwb2ludGluZyB1cCwgMjR4MjQgKi9cbmV4cG9ydCBmdW5jdGlvbiBSb2NrZXRfRHJhdygpIHtcbiAgY29uc3QgdCA9IFRvbmVzKDI0LCAyNCk7XG4gIHBvbHlnb24odCwgWzEyLCAxLCAxNiwgOCwgOCwgOF0sIFRfQUNDRU5UKTsgLy8gdGhlIGhlYWRcbiAgdmN5bCh0LCA4LCA4LCA4LCAxMCk7XG4gIHBvbHlnb24odCwgWzgsIDE0LCAzLCAyMiwgOCwgMjBdLCBUX0RBUkspOyAvLyBmaW5zXG4gIHBvbHlnb24odCwgWzE2LCAxNCwgMjEsIDIyLCAxNiwgMjBdLCBUX0RBUkspO1xuICB0LmZpbGwoOCwgMTgsIDgsIDMsIFRfREFSSyk7XG4gIHQuZmlsbCgxMCwgMjEsIDQsIDIsIFRfQUNDRU5UKTsgLy8gdGhlIGZsYW1lXG4gIHQuZmlsbCg5LCAxMSwgNiwgMiwgVF9BQ0NFTlQpOyAvLyB0aGUgYmFuZFxuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cblxuLyoqIEEgcG93ZXIgY2VsbCwgMjR4MjQ6IGEgYmF0dGVyeSB3aXRoIGEgdGVybWluYWwgYW5kIGEgYm9sdCAqL1xuZXhwb3J0IGZ1bmN0aW9uIENlbGxzX0RyYXcoKSB7XG4gIGNvbnN0IHQgPSBUb25lcygyNCwgMjQpO1xuICB0LmZpbGwoOSwgMiwgNiwgMywgVF9MSUdIVCk7IC8vIHRoZSB0ZXJtaW5hbFxuICB2Y3lsKHQsIDUsIDUsIDE0LCAxNyk7XG4gIHQuZmlsbCg1LCA1LCAxNCwgMiwgVF9EQVJLKTtcbiAgcG9seWdvbihcbiAgICB0LFxuICAgIFsxMywgOCwgOCwgMTUsIDExLjUsIDE1LCAxMC41LCAyMSwgMTYsIDEzLCAxMi41LCAxMywgMTQsIDhdLFxuICAgIFRfQUNDRU5ULFxuICApO1xuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cblxuLyoqXG4gKiBUaGUgYXJtb3VyLCAyNHgyNDogYSBicmVhc3RwbGF0ZSAodGhlIGtleSBtYWtlcyBpdCBncmVlbiwgeWVsbG93IG9yIHJlZCkuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBBcm1vcl9EcmF3KCkge1xuICBjb25zdCB0ID0gVG9uZXMoMjQsIDI0KTtcbiAgcG9seWdvbihcbiAgICB0LFxuICAgIFsyLCAzLCA4LCAxLCAxNiwgMSwgMjIsIDMsIDIxLCAxMiwgMTcsIDIwLCAxMiwgMjMsIDcsIDIwLCAzLCAxMl0sXG4gICAgVF9NSUQsXG4gICk7XG4gIHBvbHlnb24odCwgWzMsIDQsIDgsIDIsIDEyLCAyLCAxMiwgMjIsIDcsIDE5LCA0LCAxMl0sIFRfTElHSFQpO1xuICBwb2x5Z29uKHQsIFsxMiwgMiwgMTYsIDIsIDIxLCA0LCAyMCwgMTIsIDE2LCAxOSwgMTIsIDIyXSwgVF9EQVJLKTtcbiAgdC5maWxsKDExLCAzLCAyLCAxOSwgVF9BQ0NFTlQpOyAvLyB0aGUgcmlkZ2VcbiAgdC5maWxsKDYsIDgsIDEyLCAyLCBUX0FDQ0VOVCk7IC8vIHRoZSBiYXJcbiAgdC5maWxsKDcsIDgsIDIsIDEsIFRfV0hJVEUpO1xuICByZXR1cm4gb3V0bGluZSh0KTtcbn1cbiIsIi8vIFdyaXRlcyBhIFF1YWtlIFdBRDIgZmlsZSAod2ViLW9ubHkgdG9vbGluZzsgdGhlIGZvcm1hdCBpcyBpZCdzIHdhZC5oLCByZWFkXG4vLyBieSBzcmMvZnMvd2FkLnRzKTogXCJXQUQyXCIsIHRoZSBsdW1wIGNvdW50IGFuZCB0aGUgZGlyZWN0b3J5J3Mgb2Zmc2V0LCB0aGVcbi8vIGx1bXBzJyBieXRlcywgdGhlbiAzMi1ieXRlIGRpcmVjdG9yeSBlbnRyaWVzIChmaWxlIHBvc2l0aW9uLCBzaXplIG9uIGRpc2ssXG4vLyBzaXplLCB0eXBlLCBjb21wcmVzc2lvbiwgMiBwYWQgYnl0ZXMsIDE2LWJ5dGUgbmFtZSkuXG4vL1xuLy8gRGV0ZXJtaW5pc3RpYywgbGlrZSBQYWtfV3JpdGU6IGx1bXBzIGFyZSBzb3J0ZWQgYnkgbmFtZSAoVVRGLTE2IGNvZGUgdW5pdFxuLy8gb3JkZXIpLCBlYWNoIHN0YXJ0cyBvbiBhIDQtYnl0ZSBib3VuZGFyeSAoc28gYSB2aWV3IG9mIGFuIGludDMyIGNhbiBiZSBtYWRlXG4vLyBhbnl3aGVyZSkgd2l0aCB6ZXJvIHBhZGRpbmcsIG5vdGhpbmcgY2FycmllcyBhIHRpbWVzdGFtcC4gTHVtcHMgYXJlIG5ldmVyXG4vLyBjb21wcmVzc2VkLiBQbGFpbiBKYXZhU2NyaXB0IHdpdGggbm8gRGVubyBvciBOb2RlIEFQSS5cblxuLyoqIEx1bXAgdHlwZXMgKHdhZC5oOyB3YWQudHMgaGFzIHRoZSBzYW1lIG51bWJlcnMpICovXG5leHBvcnQgY29uc3QgV0FEX1RZUF9RUElDID0gNjY7XG5leHBvcnQgY29uc3QgV0FEX1RZUF9NSVBURVggPSA2ODtcblxuLyoqIFRoZSBsb25nZXN0IGx1bXAgbmFtZSwgd2l0aG91dCBpdHMgbnVsbCAodGhlIGVudHJ5IGhvbGRzIDE2IGJ5dGVzKSAqL1xuZXhwb3J0IGNvbnN0IFdBRF9OQU1FX0NIQVJTID0gMTU7XG5cbmNvbnN0IEhFQURFUl9CWVRFUyA9IDEyO1xuY29uc3QgRU5UUllfQllURVMgPSAzMjtcblxuLyoqXG4gKiBsdW1wczogYW4gYXJyYXkgb2YgeyBuYW1lLCB0eXBlLCBkYXRhIH0gKGRhdGEgYSBVaW50OEFycmF5OyBuYW1lIDEtMTVcbiAqIGNoYXJhY3RlcnMgb2YgYS16LCAwLTksIF8sIGFuZCB0aGUgKiBhbmQgKyB0aGF0IHN0YXJ0IHRoZSBuYW1lcyBvZiBRdWFrZSdzXG4gKiBsaXF1aWRzIGFuZCBhbmltYXRlZCB0ZXh0dXJlcywgbG93ZXJjYXNlIGJlY2F1c2Ugd0NsZWFudXBOYW1lIGxvd2VyY2FzZXNcbiAqIHdoYXQgaXQgbG9va3MgdXA7IHR5cGUgMC0yNTUpLiBSZXR1cm5zIHRoZSBXQUQncyBieXRlcy4gVGhyb3dzIG9uIGEgYmFkIG9yXG4gKiBkdXBsaWNhdGUgbmFtZSBvciBhIGJhZCB0eXBlLlxuICovXG5leHBvcnQgZnVuY3Rpb24gV2FkX1dyaXRlKGx1bXBzKSB7XG4gIGNvbnN0IHNvcnRlZCA9IGx1bXBzLnNsaWNlKCkuc29ydCgoYSwgYikgPT5cbiAgICBhLm5hbWUgPCBiLm5hbWUgPyAtMSA6IGEubmFtZSA+IGIubmFtZSA/IDEgOiAwXG4gICk7XG5cbiAgbGV0IHBvcyA9IEhFQURFUl9CWVRFUztcbiAgY29uc3QgcG9zaXRpb25zID0gW107XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgc29ydGVkLmxlbmd0aDsgaSsrKSB7XG4gICAgY29uc3QgeyBuYW1lLCB0eXBlLCBkYXRhIH0gPSBzb3J0ZWRbaV07XG4gICAgaWYgKFxuICAgICAgdHlwZW9mIG5hbWUgIT09IFwic3RyaW5nXCIgfHwgIS9eWyorXT9bYS16MC05X10rJC8udGVzdChuYW1lKSB8fFxuICAgICAgbmFtZS5sZW5ndGggPiBXQURfTkFNRV9DSEFSU1xuICAgICkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiV2FkX1dyaXRlOiBiYWQgbHVtcCBuYW1lIFwiICsgSlNPTi5zdHJpbmdpZnkobmFtZSkpO1xuICAgIH1cbiAgICBpZiAoaSA+IDAgJiYgc29ydGVkW2kgLSAxXS5uYW1lID09PSBuYW1lKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJXYWRfV3JpdGU6IGR1cGxpY2F0ZSBsdW1wIFwiICsgbmFtZSk7XG4gICAgfVxuICAgIGlmICghTnVtYmVyLmlzSW50ZWdlcih0eXBlKSB8fCB0eXBlIDwgMCB8fCB0eXBlID4gMjU1KSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJXYWRfV3JpdGU6IGJhZCB0eXBlIFwiICsgdHlwZSArIFwiIGZvciBcIiArIG5hbWUpO1xuICAgIH1cbiAgICBwb3NpdGlvbnMucHVzaChwb3MpO1xuICAgIHBvcyArPSAoZGF0YS5ieXRlTGVuZ3RoICsgMykgJiB+MztcbiAgfVxuXG4gIGNvbnN0IG91dCA9IG5ldyBVaW50OEFycmF5KHBvcyArIHNvcnRlZC5sZW5ndGggKiBFTlRSWV9CWVRFUyk7XG4gIGNvbnN0IHZpZXcgPSBuZXcgRGF0YVZpZXcob3V0LmJ1ZmZlcik7XG4gIG91dC5zZXQoWzB4NTcsIDB4NDEsIDB4NDQsIDB4MzJdKTsgLy8gXCJXQUQyXCJcbiAgdmlldy5zZXRJbnQzMig0LCBzb3J0ZWQubGVuZ3RoLCB0cnVlKTtcbiAgdmlldy5zZXRJbnQzMig4LCBwb3MsIHRydWUpO1xuXG4gIGZvciAobGV0IGkgPSAwOyBpIDwgc29ydGVkLmxlbmd0aDsgaSsrKSB7XG4gICAgY29uc3QgeyBuYW1lLCB0eXBlLCBkYXRhIH0gPSBzb3J0ZWRbaV07XG4gICAgb3V0LnNldChkYXRhLCBwb3NpdGlvbnNbaV0pO1xuICAgIGNvbnN0IGVudHJ5ID0gcG9zICsgaSAqIEVOVFJZX0JZVEVTO1xuICAgIHZpZXcuc2V0SW50MzIoZW50cnksIHBvc2l0aW9uc1tpXSwgdHJ1ZSk7XG4gICAgdmlldy5zZXRJbnQzMihlbnRyeSArIDQsIGRhdGEuYnl0ZUxlbmd0aCwgdHJ1ZSk7IC8vIGRpc2tzaXplXG4gICAgdmlldy5zZXRJbnQzMihlbnRyeSArIDgsIGRhdGEuYnl0ZUxlbmd0aCwgdHJ1ZSk7IC8vIHNpemVcbiAgICBvdXRbZW50cnkgKyAxMl0gPSB0eXBlO1xuICAgIG91dFtlbnRyeSArIDEzXSA9IDA7IC8vIENNUF9OT05FXG4gICAgZm9yIChsZXQgaiA9IDA7IGogPCBuYW1lLmxlbmd0aDsgaisrKSB7XG4gICAgICBvdXRbZW50cnkgKyAxNiArIGpdID0gbmFtZS5jaGFyQ29kZUF0KGopO1xuICAgIH1cbiAgfVxuXG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKiBBIG1pcHRleCdzIGhlYWRlcjogbmFtZSwgd2lkdGgsIGhlaWdodCBhbmQgZm91ciBtaXAgb2Zmc2V0cyAqL1xuZXhwb3J0IGNvbnN0IE1JUFRFWF9CT0RZX0JZVEVTID0gNDA7XG5cbi8qKlxuICogV3JpdGVzIGEgbWlwdGV4IGludG8gYnl0ZXMgYXQgYXQ6IGl0cyBoZWFkZXIsIHRoZW4gcGl4ZWxzLCBpdHMgZm91ciBtaXBzIG9uZVxuICogYWZ0ZXIgYW5vdGhlci5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIE1pcHRleF9Xcml0ZShieXRlcywgYXQsIG5hbWUsIHdpZHRoLCBoZWlnaHQsIHBpeGVscykge1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KGJ5dGVzLmJ1ZmZlciwgYnl0ZXMuYnl0ZU9mZnNldCArIGF0KTtcbiAgYnl0ZXMuc2V0KG5ldyBUZXh0RW5jb2RlcigpLmVuY29kZShuYW1lKSwgYXQpO1xuICB2aWV3LnNldFVpbnQzMigxNiwgd2lkdGgsIHRydWUpO1xuICB2aWV3LnNldFVpbnQzMigyMCwgaGVpZ2h0LCB0cnVlKTtcbiAgbGV0IG9mcyA9IE1JUFRFWF9CT0RZX0JZVEVTO1xuICBmb3IgKGxldCBsZXZlbCA9IDA7IGxldmVsIDwgNDsgbGV2ZWwrKykge1xuICAgIHZpZXcuc2V0VWludDMyKDI0ICsgbGV2ZWwgKiA0LCBvZnMsIHRydWUpO1xuICAgIG9mcyArPSAod2lkdGggPj4gbGV2ZWwpICogKGhlaWdodCA+PiBsZXZlbCk7XG4gIH1cbiAgYnl0ZXMuc2V0KHBpeGVscywgYXQgKyBNSVBURVhfQk9EWV9CWVRFUyk7XG59XG4iLCIvLyBUaGUgYmFzZSdzIHN0YXR1cyBiYXIgYXJ0ICh3ZWItb25seSB0b29saW5nKTogZXZlcnkgZ2Z4LndhZCBsdW1wIHRoYXRcbi8vIHNiYXJJbml0IChzcmMvZ2FtZXMvcXVha2Uvc3RhdHVzX2Jhci50cykgbG9hZHMgZm9yIHN0YW5kYXJkIFF1YWtlLiBBbGwgb2YgaXQgaXNcbi8vIGRyYXduIGJ5IGNvZGUgaW4gcGFsZXR0ZSBpbmRpY2VzIG9mIFF1YWtlJ3MgcGFsZXR0ZSAoc2VlIHJhc3Rlci5qcykuXG4vL1xuLy8gU2l6ZXMgZm9sbG93IHN0YXR1c19iYXIudHM6IHRoZSB0aHJlZSBiYXJzIGFyZSAzMjB4MjQ7IHRoZSBkaWdpdHMsIGZhY2VzLCBhbW1vIGFuZFxuLy8gYXJtb3VyIHBpY3R1cmVzIDI0eDI0ICh0aGUgZGlnaXRzIGFyZSBkcmF3biAyNCBhcGFydCwgcmlnaHQgdG8gbGVmdCk7IHRoZVxuLy8gd2VhcG9ucyAyNHgxNiwgdGhlIGxpZ2h0bmluZyBndW4gNDh4MTYgKHRoZSBpbnZlbnRvcnkgYmFyIGRyYXdzIHRoZW0gMjRcbi8vIGFwYXJ0LCB0aGUgbGlnaHRuaW5nIGd1biBvdmVyIHRoZSBsYXN0IHR3byBzbG90cyk7IHRoZSBrZXlzIGFuZCBwb3dlcnVwc1xuLy8gMTZ4MTY7IHRoZSBzaWdpbCBwaWVjZXMgOHgxNi5cbi8vXG4vLyBUaGUgc3RhdHVzLWJhciBmYWNlcyBhcmUgSWNhcm8ncyBvd246IGEgcm91bmQtZmFjZWQgcGlsb3QgaW4gYSBsZWF0aGVyIGNhcFxuLy8gd2l0aCBzbWFsbCB3aGl0ZSB3aW5ncyBhbmQgZ29nZ2xlcy4gVGhlcmUgYXJlIGZpdmUgaGVhbHRoIGxldmVscyAoZmFjZTEgaXNcbi8vIHRoZSBoZWFsdGhpZXN0KSwgZWFjaCB3aXRoIGEgcGFpbiB2YXJpYW50IChmYWNlX3AqLCB0aGUgaGVhZCB0dXJuZWQgdG8gdGhlXG4vLyBzaWRlIHdpdGggdGhlIGxlbnNlcyBmbGFzaGluZykgYW5kIGZvdXIgcG93ZXJ1cCBmYWNlcy5cblxuaW1wb3J0IHsgVGV4dF9EcmF3IH0gZnJvbSBcIi4vYmlnZm9udC5qc1wiO1xuaW1wb3J0IHtcbiAgQXJtb3JfRHJhdyxcbiAgQ2VsbHNfRHJhdyxcbiAgSWNvbl9QaWMsXG4gIEludmlzX0RyYXcsXG4gIEludnVsbl9EcmF3LFxuICBLZXlfRHJhdyxcbiAgS0VZUyxcbiAgTmFpbHNfRHJhdyxcbiAgUXVhZF9EcmF3LFxuICBSb2NrZXRfRHJhdyxcbiAgU2hlbGxzX0RyYXcsXG4gIFN1aXRfRHJhdyxcbiAgV2VhcG9uX0RyYXcsXG4gIFdFQVBPTl9OQU1FUyxcbn0gZnJvbSBcIi4vaWNvbnMuanNcIjtcbmltcG9ydCB7IGluU2lnaWxTdW4sIGluU2lnaWxXaW5ncyB9IGZyb20gXCIuL2dmeDJkLmpzXCI7XG5pbXBvcnQge1xuICBEaXRoZXIsXG4gIEhhc2gyLFxuICBJbWFnZSxcbiAgaW5DaXJjbGUsXG4gIGluUG9seWdvbixcbiAgcGFpbnRNYXNrLFxuICBRcGljX01ha2UsXG4gIFRSQU5TUEFSRU5ULFxufSBmcm9tIFwiLi9yYXN0ZXIuanNcIjtcbmltcG9ydCB7IFdBRF9UWVBfUVBJQyB9IGZyb20gXCIuLi8uLi8uLi90b29scy9mb3JtYXRzL3dhZC5qc1wiO1xuXG5jb25zdCBESUdJVF9SQU1QID0gWzE5MiwgMTkzLCAxOTQsIDE5NSwgMTk2LCAxOTcsIDE5OCwgMTk5XTtcbmNvbnN0IERJR0lUX09VVExJTkUgPSAyMDY7XG5jb25zdCBBTEVSVF9SQU1QID0gWzI1MSwgMjUxLCAyNTAsIDI1MCwgMjQ5LCAyNDksIDI0OCwgMjQ4XTtcbmNvbnN0IEFMRVJUX09VVExJTkUgPSA2NTtcblxuLyoqXG4gKiBGaWxscyB0aGUgc2hhcGUgKGluc2lkZSh4LCB5KSBhdCBwaXhlbCBjZW50cmVzKSB3aXRoIGEgcmFtcCBmcm9tIHkwIHRvIHkxXG4gKiBhbmQgb3V0bGluZXMgaXQgaW4gOCBkaXJlY3Rpb25zLlxuICovXG5mdW5jdGlvbiBzaGFwZUZpbGwoaW1hZ2UsIGluc2lkZSwgcmFtcCwgeTAsIHkxLCBvdXRsaW5lKSB7XG4gIGNvbnN0IG1hc2sgPSBuZXcgVWludDhBcnJheShpbWFnZS53aWR0aCAqIGltYWdlLmhlaWdodCk7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgaW1hZ2UuaGVpZ2h0OyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IGltYWdlLndpZHRoOyB4KyspIHtcbiAgICAgIGlmIChpbnNpZGUoeCArIDAuNSwgeSArIDAuNSkpIG1hc2tbeSAqIGltYWdlLndpZHRoICsgeF0gPSAxO1xuICAgIH1cbiAgfVxuICBwYWludE1hc2soaW1hZ2UsIG1hc2ssIG91dGxpbmUsIChfeCwgeSkgPT4ge1xuICAgIGxldCByID0gTWF0aC5mbG9vcigoeSAtIHkwKSAqIHJhbXAubGVuZ3RoIC8gKHkxIC0geTApKTtcbiAgICBpZiAociA8IDApIHIgPSAwO1xuICAgIGlmIChyID49IHJhbXAubGVuZ3RoKSByID0gcmFtcC5sZW5ndGggLSAxO1xuICAgIHJldHVybiByYW1wW3JdO1xuICB9KTtcbn1cblxuLyoqXG4gKiBUaGUgMTYgbnVtYmVycyBhbmQgc2lnbnMgb2Ygb25lIHNldDogbnVtXzAtOSwgbWludXMsIGNvbG9uLCBzbGFzaC4gVGhlXG4gKiBkaWdpdHMgYXJlIHRoZSBjb25zb2xlIGZvbnQncywgdGhyZWUgdGltZXMgYXMgYmlnIGFuZCBhIHBpeGVsIGJvbGRlcixcbiAqIGNlbnRyZWQgaW4gMjR4MjQ7IHRoZSBjb2xvbiBhbmQgc2xhc2ggc2l0IGF0IHRoZSBsZWZ0IG9mIHRoZWlycywgYmVjYXVzZVxuICogdGhlIGVuZ2luZSBkcmF3cyB0aGVtIDIgYW5kIDEyIHBpeGVscyBmcm9tIHRoZSBkaWdpdHMgYmVzaWRlIHRoZW1cbiAqIChTYmFyX0ludGVybWlzc2lvblBpY3R1cmUncyBsYXlvdXQpLlxuICovXG5mdW5jdGlvbiBudW1iZXJMdW1wcyhnbHlwaHMsIHByZWZpeCwgcmFtcCwgb3V0bGluZSkge1xuICBjb25zdCBvdXQgPSBbXTtcbiAgZm9yIChsZXQgZCA9IDA7IGQgPCAxMDsgZCsrKSB7XG4gICAgY29uc3QgaW1hZ2UgPSBuZXcgSW1hZ2UoMjQsIDI0LCBUUkFOU1BBUkVOVCk7XG4gICAgVGV4dF9EcmF3KGltYWdlLCBnbHlwaHMsIFN0cmluZyhkKSwgNCwgMiwgMywgcmFtcCwgb3V0bGluZSwgdHJ1ZSk7XG4gICAgb3V0LnB1c2goeyBuYW1lOiBwcmVmaXggKyBkLCBkYXRhOiBRcGljX01ha2UoaW1hZ2UpIH0pO1xuICB9XG4gIGNvbnN0IG1pbnVzID0gbmV3IEltYWdlKDI0LCAyNCwgVFJBTlNQQVJFTlQpO1xuICBzaGFwZUZpbGwoXG4gICAgbWludXMsXG4gICAgKHgsIHkpID0+IHggPj0gNSAmJiB4IDw9IDE5ICYmIHkgPj0gMTAgJiYgeSA8PSAxNCxcbiAgICByYW1wLFxuICAgIDEwLFxuICAgIDE0LFxuICAgIG91dGxpbmUsXG4gICk7XG4gIG91dC5wdXNoKHsgbmFtZTogcHJlZml4ICsgXCJtaW51c1wiLCBkYXRhOiBRcGljX01ha2UobWludXMpIH0pO1xuXG4gIGNvbnN0IGNvbG9uID0gbmV3IEltYWdlKDI0LCAyNCwgVFJBTlNQQVJFTlQpO1xuICBzaGFwZUZpbGwoXG4gICAgY29sb24sXG4gICAgKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIDUuNSwgOC41LCAyLjYpIHx8IGluQ2lyY2xlKHgsIHksIDUuNSwgMTYuNSwgMi42KSxcbiAgICByYW1wLFxuICAgIDUsXG4gICAgMTksXG4gICAgb3V0bGluZSxcbiAgKTtcbiAgb3V0LnB1c2goeyBuYW1lOiBwcmVmaXggKyBcImNvbG9uXCIsIGRhdGE6IFFwaWNfTWFrZShjb2xvbikgfSk7XG5cbiAgY29uc3Qgc2xhc2ggPSBuZXcgSW1hZ2UoMjQsIDI0LCBUUkFOU1BBUkVOVCk7XG4gIHNoYXBlRmlsbChcbiAgICBzbGFzaCxcbiAgICAoeCwgeSkgPT4gaW5Qb2x5Z29uKHgsIHksIFs2LjUsIDIsIDEwLjUsIDIsIDQuNSwgMjIsIDAuNSwgMjJdKSxcbiAgICByYW1wLFxuICAgIDIsXG4gICAgMjIsXG4gICAgb3V0bGluZSxcbiAgKTtcbiAgb3V0LnB1c2goeyBuYW1lOiBwcmVmaXggKyBcInNsYXNoXCIsIGRhdGE6IFFwaWNfTWFrZShzbGFzaCkgfSk7XG4gIHJldHVybiBvdXQ7XG59XG5cbi8vIHRoZSBiYXJzXG5cbi8qKiBUaGUgYmFyJ3Mgb3duIGJhY2tncm91bmQ6IGEgc2xhdGUgZ3JhZGllbnQgbGl0IGZyb20gYWJvdmUgKi9cbmZ1bmN0aW9uIGJhckJhY2tncm91bmQoaW1hZ2UpIHtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBpbWFnZS5oZWlnaHQ7IHkrKykge1xuICAgIGNvbnN0IHYgPSBNYXRoLmZsb29yKChpbWFnZS5oZWlnaHQgLSAxIC0geSkgKiA0OCAvIChpbWFnZS5oZWlnaHQgLSAxKSk7XG4gICAgY29uc3QgYmFzZSA9IDMzICsgKHYgPj4gNCk7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBpbWFnZS53aWR0aDsgeCsrKSB7XG4gICAgICBsZXQgYyA9IERpdGhlcih4LCB5LCBiYXNlLCBiYXNlICsgMSwgdiAmIDE1KTtcbiAgICAgIGlmIChIYXNoMih4LCB5LCA3KSAlIDExID09PSAwKSBjID0gYmFzZTtcbiAgICAgIGltYWdlLnNldCh4LCB5LCBjKTtcbiAgICB9XG4gIH1cbiAgaW1hZ2UuZmlsbCgwLCAwLCBpbWFnZS53aWR0aCwgMSwgNDUpOyAvLyB0aGUgbGl0IHRvcCBlZGdlXG4gIGltYWdlLmZpbGwoMCwgMSwgaW1hZ2Uud2lkdGgsIDEsIDQxKTtcbiAgaW1hZ2UuZmlsbCgwLCBpbWFnZS5oZWlnaHQgLSAxLCBpbWFnZS53aWR0aCwgMSwgMzIpO1xufVxuXG4vKiogQSBzdW5rIHBhbmVsOiBkYXJrIGluc2lkZSwgZGFyayB0b3AgYW5kIGxlZnQgZWRnZXMsIGEgbGl0IGJvdHRvbSBhbmQgcmlnaHQgKi9cbmZ1bmN0aW9uIHN1bmsoaW1hZ2UsIHgsIHksIHcsIGgpIHtcbiAgZm9yIChsZXQgaiA9IDA7IGogPCBoOyBqKyspIHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHc7IGkrKykge1xuICAgICAgaW1hZ2Uuc2V0KHggKyBpLCB5ICsgaiwgRGl0aGVyKGkgKyB4LCBqICsgeSwgMzIsIDMzLCA2KSk7XG4gICAgfVxuICB9XG4gIGltYWdlLmZpbGwoeCwgeSwgdywgMSwgMzIpO1xuICBpbWFnZS5maWxsKHgsIHksIDEsIGgsIDMyKTtcbiAgaW1hZ2UuZmlsbCh4LCB5ICsgaCAtIDEsIHcsIDEsIDM5KTtcbiAgaW1hZ2UuZmlsbCh4ICsgdyAtIDEsIHksIDEsIGgsIDM5KTtcbn1cblxuLyoqIEEgc21hbGwgZ29sZCBkaWFtb25kICovXG5mdW5jdGlvbiBkaWFtb25kKGltYWdlLCBjeCwgY3kpIHtcbiAgaW1hZ2Uuc2hhcGUoXG4gICAgKHgsIHkpID0+IHtcbiAgICAgIGNvbnN0IGR4ID0geCAtIGN4O1xuICAgICAgY29uc3QgZHkgPSB5IC0gY3k7XG4gICAgICByZXR1cm4gKGR4IDwgMCA/IC1keCA6IGR4KSArIChkeSA8IDAgPyAtZHkgOiBkeSkgPD0gMztcbiAgICB9LFxuICAgICh4LCB5KSA9PiAoeCArIHkpICUgMiA9PT0gMCA/IDE5NSA6IDE5MyxcbiAgKTtcbn1cblxuLyoqIHNiYXI6IGFybW91ciwgZmFjZSwgaGVhbHRoIGFuZCBhbW1vLCBpbiBzdW5rIHBhbmVscyAoMzIweDI0KSAqL1xuZnVuY3Rpb24gc2Jhckx1bXAoKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKDMyMCwgMjQsIDM0KTtcbiAgYmFyQmFja2dyb3VuZChpbWFnZSk7XG4gIHN1bmsoaW1hZ2UsIDAsIDEsIDk4LCAyMyk7IC8vIGFybW91cjogaWNvbiBhdCAwLCBudW1iZXIgYXQgMjRcbiAgc3VuayhpbWFnZSwgMTM3LCAxLCA3MywgMjMpOyAvLyBoZWFsdGg6IG51bWJlciBhdCAxMzZcbiAgc3VuayhpbWFnZSwgMjIzLCAxLCA5NywgMjMpOyAvLyBhbW1vOiBpY29uIGF0IDIyNCwgbnVtYmVyIGF0IDI0OFxuICAvLyB0aGUgZmFjZSdzIGZyYW1lICh0aGUgZmFjZSBpcyBkcmF3biBvdmVyIDExMi0xMzYpXG4gIGltYWdlLmZpbGwoMTEwLCAyLCAxLCAyMiwgMzIpO1xuICBpbWFnZS5maWxsKDExMSwgMiwgMSwgMjIsIDM5KTtcbiAgaW1hZ2UuZmlsbCgxMzYsIDIsIDEsIDIyLCAzMik7XG4gIGRpYW1vbmQoaW1hZ2UsIDEwNCwgMTIpO1xuICBkaWFtb25kKGltYWdlLCAyMTYsIDEyKTtcbiAgcmV0dXJuIFFwaWNfTWFrZShpbWFnZSk7XG59XG5cbi8qKiBhbW1vIGNlbGwgaSBvZiB0aGUgaW52ZW50b3J5IGJhcjogYSBzbWFsbCBwaWN0dXJlIGJlc2lkZSB0aGUgY291bnQgKi9cbmZ1bmN0aW9uIG1pbmlBbW1vKGltYWdlLCBpLCB4KSB7XG4gIHN3aXRjaCAoaSkge1xuICAgIGNhc2UgMDogLy8gc2hlbGxzXG4gICAgICBpbWFnZS5maWxsKHgsIDIsIDMsIDQsIDIzMSk7XG4gICAgICBpbWFnZS5maWxsKHgsIDUsIDMsIDIsIDEwOSk7XG4gICAgICBpbWFnZS5maWxsKHggKyA0LCAyLCAzLCA0LCAyMzEpO1xuICAgICAgaW1hZ2UuZmlsbCh4ICsgNCwgNSwgMywgMiwgMTA5KTtcbiAgICAgIGJyZWFrO1xuICAgIGNhc2UgMTogLy8gbmFpbHNcbiAgICAgIGZvciAobGV0IGsgPSAwOyBrIDwgMzsgaysrKSB7XG4gICAgICAgIGltYWdlLmZpbGwoeCArIGsgKiAzLCAyLCAxLCA1LCAxMik7XG4gICAgICAgIGltYWdlLmZpbGwoeCArIGsgKiAzIC0gMSwgMiwgMywgMSwgMTUpO1xuICAgICAgfVxuICAgICAgYnJlYWs7XG4gICAgY2FzZSAyOiAvLyByb2NrZXRzXG4gICAgICBpbWFnZS5maWxsKHggKyAyLCAzLCAzLCA0LCA5KTtcbiAgICAgIGltYWdlLmZpbGwoeCArIDMsIDEsIDEsIDIsIDIzMyk7XG4gICAgICBpbWFnZS5maWxsKHggKyAxLCA2LCA1LCAxLCAyMzMpO1xuICAgICAgYnJlYWs7XG4gICAgZGVmYXVsdDogLy8gY2VsbHNcbiAgICAgIGltYWdlLmZpbGwoeCArIDEsIDIsIDUsIDUsIDIxMSk7XG4gICAgICBpbWFnZS5maWxsKHggKyAyLCAxLCAzLCAxLCAxOTMpO1xuICAgICAgaW1hZ2UuZmlsbCh4ICsgMywgMywgMSwgMywgMTExKTtcbiAgfVxufVxuXG4vKipcbiAqIGliYXI6IHRoZSBpbnZlbnRvcnkgYmFyICgzMjB4MjQpLiBUaGUgdG9wIGVpZ2h0IHJvd3MgaG9sZCB0aGUgZm91ciBhbW1vXG4gKiBjb3VudHMgKGNlbGwgaSBpcyA0OCB3aWRlLCBpdHMgZGlnaXRzIGF0IDQ4aSs2KSwgdGhlIGxvd2VyIHNpeHRlZW4gdGhlIHNldmVuXG4gKiB3ZWFwb24gc2xvdHMgKDI0IHdpZGUsIHRoZSBsaWdodG5pbmcgZ3VuJ3MgdHdvIHNsb3RzIG9uZSA0OC13aWRlIHNsb3QpLCB0aGVcbiAqIHNpeCBpdGVtcyAoMTYgd2lkZSBmcm9tIDE5MikgYW5kIHRoZSBmb3VyIHNpZ2lsIHBpZWNlcyAoOCB3aWRlIGZyb20gMjg4KS5cbiAqL1xuZnVuY3Rpb24gaWJhckx1bXAoKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKDMyMCwgMjQsIDM0KTtcbiAgYmFyQmFja2dyb3VuZChpbWFnZSk7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgNDsgaSsrKSB7XG4gICAgc3VuayhpbWFnZSwgaSAqIDQ4ICsgMiwgMSwgNDQsIDgpO1xuICAgIG1pbmlBbW1vKGltYWdlLCBpLCBpICogNDggKyAzMyk7XG4gIH1cbiAgc3VuayhpbWFnZSwgMTk0LCAxLCAxMjQsIDgpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IDY7IGkrKykgc3VuayhpbWFnZSwgaSAqIDI0ICsgMSwgOCwgMjIsIDE1KTtcbiAgc3VuayhpbWFnZSwgMTQ1LCA4LCA0NiwgMTUpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IDY7IGkrKykgc3VuayhpbWFnZSwgMTkyICsgaSAqIDE2LCA4LCAxNiwgMTUpO1xuICBzdW5rKGltYWdlLCAyODgsIDgsIDMyLCAxNSk7XG4gIHJldHVybiBRcGljX01ha2UoaW1hZ2UpO1xufVxuXG4vKiogc2NvcmViYXI6IHRoZSBkZWF0aG1hdGNoIGFuZCBjby1vcCBzY29yZXMgYmFyICgzMjB4MjQpLCB0ZXh0IGdvZXMgb24gaXQgKi9cbmZ1bmN0aW9uIHNjb3JlYmFyTHVtcCgpIHtcbiAgY29uc3QgaW1hZ2UgPSBuZXcgSW1hZ2UoMzIwLCAyNCwgMzQpO1xuICBiYXJCYWNrZ3JvdW5kKGltYWdlKTtcbiAgc3VuayhpbWFnZSwgMywgMywgMzE0LCAxOSk7XG4gIGRpYW1vbmQoaW1hZ2UsIDgsIDEyKTtcbiAgZGlhbW9uZChpbWFnZSwgMzExLCAxMik7XG4gIHJldHVybiBRcGljX01ha2UoaW1hZ2UpO1xufVxuXG4vLyB0aGUgZmFjZXNcblxuLyoqIEJyaWdodG5lc3MgMC0xNSBvZiBldmVyeSBwYWxldHRlIGVudHJ5ICovXG5mdW5jdGlvbiBicmlnaHRuZXNzKHBhbGV0dGUpIHtcbiAgY29uc3Qgb3V0ID0gbmV3IFVpbnQ4QXJyYXkoMjU2KTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCAyNTY7IGkrKykge1xuICAgIGNvbnN0IGx1bSA9IChwYWxldHRlW2kgKiAzXSAqIDMgKyBwYWxldHRlW2kgKiAzICsgMV0gKiA2ICtcbiAgICAgIHBhbGV0dGVbaSAqIDMgKyAyXSkgLyAxMDtcbiAgICBvdXRbaV0gPSBNYXRoLmZsb29yKGx1bSAvIDE2KTtcbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG5jb25zdCBTS0lOID0gW1xuICBbMTI2LCAxMjUsIDEyNCwgMTIzLCAxMjIsIDEyMSwgMTIwXSxcbiAgWzE2MCwgMTYxLCAxNjIsIDE2MywgMTY0LCAxNjUsIDE2Nl0sXG4gIFsxNzYsIDE3NywgMTc4LCAxNzksIDE4MCwgMTgxLCAxODJdLFxuXTtcblxuLyoqXG4gKiBEcmF3cyBvbmUgZmFjZSBpbnRvIGEgMjR4MjQgaW1hZ2UuIGxldmVsIDAtNCAoMCBoZWFsdGh5LCA0IG5lYXJseSBkZWFkKSxcbiAqIHBhaW4gdHVybnMgdGhlIGhlYWQgYW5kIGZsYXNoZXMgdGhlIGxlbnNlcy5cbiAqL1xuZnVuY3Rpb24gZmFjZUltYWdlKGxldmVsLCBwYWluKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKDI0LCAyNCwgMzQpO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IDI0OyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IDI0OyB4KyspIHtcbiAgICAgIGltYWdlLnNldCh4LCB5LCBEaXRoZXIoeCwgeSwgMzMsIDM0LCA1ICsgKHkgPj4gMikpKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgZHggPSBwYWluID8gLTIgOiAwO1xuICBjb25zdCBza2luID0gU0tJTltsZXZlbCA8IDIgPyAwIDogbGV2ZWwgPCA0ID8gMSA6IDJdO1xuICBjb25zdCBjeCA9IDEyICsgZHg7XG4gIGNvbnN0IGluSGVhZCA9IChweCwgcHkpID0+IHtcbiAgICBjb25zdCBleCA9IChweCAtIGN4KSAvIDcuNjtcbiAgICBjb25zdCBleSA9IChweSAtIDEzKSAvIDguNjtcbiAgICByZXR1cm4gZXggKiBleCArIGV5ICogZXkgPD0gMTtcbiAgfTtcblxuICAvLyB0aGUgd2luZ3M6IHR3byBmYW5zIG9mIGZlYXRoZXJzIGF0IHRoZSBjYXAncyBzaWRlc1xuICBjb25zdCB3aW5nID0gKG1pcnJvcikgPT4ge1xuICAgIGNvbnN0IG14ID0gKHYpID0+IG1pcnJvciA/IDI0IC0gdiArIGR4IDogdiArIGR4O1xuICAgIGNvbnN0IHB0cyA9IFs0LjYsIDguNSwgMC4zLCA0LjIsIDEuMiwgOCwgMCwgMTAuMiwgMS42LCAxMiwgNC42LCAxMi42XTtcbiAgICBjb25zdCBvdXQgPSBbXTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHB0cy5sZW5ndGg7IGkgKz0gMikgb3V0LnB1c2gobXgocHRzW2ldKSwgcHRzW2kgKyAxXSk7XG4gICAgaW1hZ2Uuc2hhcGUoXG4gICAgICAoeCwgeSkgPT4gaW5Qb2x5Z29uKHgsIHksIG91dCksXG4gICAgICAoX3gsIHkpID0+IHkgPCA4ID8gMTUgOiB5IDwgMTAgPyAxMyA6IHkgPCAxMiA/IDExIDogOCxcbiAgICApO1xuICAgIGltYWdlLnNoYXBlKFxuICAgICAgKHgsIHkpID0+IGluUG9seWdvbih4LCB5LCBvdXQpICYmICgoeCArIHkpICYgMykgPT09IDAsXG4gICAgICAoKSA9PiA2LFxuICAgICk7XG4gIH07XG4gIHdpbmcoZmFsc2UpO1xuICB3aW5nKHRydWUpO1xuXG4gIC8vIHRoZSBoZWFkLCBsaXQgZnJvbSB0aGUgbGVmdCwgd2l0aCBhbiBvdXRsaW5lXG4gIGltYWdlLnNoYXBlKFxuICAgICh4LCB5KSA9PiBpbkhlYWQoeCwgeSksXG4gICAgKHgsIHkpID0+IHtcbiAgICAgIGxldCBzID0gTWF0aC5mbG9vcigoeCAtIChjeCAtIDcpKSAqIHNraW4ubGVuZ3RoIC8gMTQpO1xuICAgICAgaWYgKHMgPCAwKSBzID0gMDtcbiAgICAgIGlmIChzID49IHNraW4ubGVuZ3RoKSBzID0gc2tpbi5sZW5ndGggLSAxO1xuICAgICAgaWYgKHkgPj0gOSkgcmV0dXJuIHNraW5bc107XG4gICAgICAvLyB0aGUgbGVhdGhlciBjYXBcbiAgICAgIHJldHVybiAyOSAtIHMgKiAyID4gMTcgPyAyOSAtIHMgKiAyIDogMTg7XG4gICAgfSxcbiAgKTtcbiAgaW1hZ2Uuc2hhcGUoXG4gICAgKHgsIHkpID0+XG4gICAgICAhaW5IZWFkKHgsIHkpICYmIChpbkhlYWQoeCAtIDEsIHkpIHx8IGluSGVhZCh4ICsgMSwgeSkgfHxcbiAgICAgICAgaW5IZWFkKHgsIHkgLSAxKSB8fCBpbkhlYWQoeCwgeSArIDEpKSAmJlxuICAgICAgeSA+IDQsXG4gICAgKCkgPT4gMTcsXG4gICk7XG4gIGltYWdlLmZpbGwoY3ggLSA3LCA5LCAxNSwgMSwgMTkpOyAvLyB0aGUgY2FwJ3MgYmFuZFxuICBpbWFnZS5maWxsKGN4IC0gNywgMTAsIDE1LCAxLCAyMCk7XG4gIGltYWdlLnNldChjeCAtIDEsIDYsIDExMSk7IC8vIEljYXJvJ3Mgc3VuIG9uIHRoZSBjYXBcbiAgaW1hZ2Uuc2V0KGN4LCA2LCAxMTEpO1xuICBpbWFnZS5zZXQoY3ggLSAxLCA3LCAxMDkpO1xuICBpbWFnZS5zZXQoY3gsIDcsIDEwOSk7XG5cbiAgLy8gdGhlIGdvZ2dsZXM6IHR3byBsZW5zZXMgd2l0aCBkYXJrIHJpbXNcbiAgY29uc3QgbGVucyA9IChseCkgPT4ge1xuICAgIGltYWdlLnNoYXBlKFxuICAgICAgKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIGx4ICsgZHgsIDEyLjYsIDMuMyksXG4gICAgICAoKSA9PiA0LFxuICAgICk7XG4gICAgaW1hZ2Uuc2hhcGUoXG4gICAgICAoeCwgeSkgPT4gaW5DaXJjbGUoeCwgeSwgbHggKyBkeCwgMTIuNiwgMi41KSxcbiAgICAgIChfeCwgeSkgPT4gcGFpbiA/IDI1NCA6IHkgPCAxMiA/IDIxMSA6IDIxNCxcbiAgICApO1xuICAgIGlmIChwYWluID09PSBmYWxzZSkgaW1hZ2Uuc2V0KE1hdGguZmxvb3IobHggLSAxLjUpICsgZHgsIDExLCAyNDUpO1xuICB9O1xuICBsZW5zKDguNik7XG4gIGxlbnMoMTUuNCk7XG4gIGltYWdlLnNldChjeCwgMTMsIDQpOyAvLyB0aGUgc3RyYXAgYmV0d2VlbiB0aGUgbGVuc2VzXG4gIGltYWdlLnNldChjeCAtIDEsIDEzLCA0KTtcbiAgaW1hZ2Uuc2V0KGN4LCAxNiwgc2tpbls1XSk7IC8vIHRoZSBub3NlXG4gIGltYWdlLnNldChjeCwgMTcsIHNraW5bNl0pO1xuXG4gIC8vIHRoZSBtb3V0aCwgYnkgaGVhbHRoIGxldmVsIChhbmQgb3BlbiB3aGVuIGh1cnQpXG4gIGNvbnN0IG1vdXRoID0gNjY7XG4gIGlmIChwYWluKSB7XG4gICAgY29uc3QgbSA9IGxldmVsID09PSAwID8gMiA6IDE7XG4gICAgaW1hZ2UuZmlsbChjeCAtIG0sIDE4LCAyICogbSArIDEsIDMsIDEpO1xuICAgIGltYWdlLmZpbGwoY3ggLSBtICsgMSwgMjAsIDIgKiBtIC0gMSwgMSwgMjQ5KTtcbiAgfSBlbHNlIGlmIChsZXZlbCA9PT0gMCkge1xuICAgIGltYWdlLnNldChjeCAtIDMsIDE4LCBtb3V0aCk7XG4gICAgaW1hZ2UuZmlsbChjeCAtIDIsIDE5LCA1LCAxLCBtb3V0aCk7XG4gICAgaW1hZ2Uuc2V0KGN4ICsgMywgMTgsIG1vdXRoKTtcbiAgfSBlbHNlIGlmIChsZXZlbCA9PT0gMSkge1xuICAgIGltYWdlLmZpbGwoY3ggLSAzLCAxOSwgNywgMSwgbW91dGgpO1xuICB9IGVsc2UgaWYgKGxldmVsID09PSAyKSB7XG4gICAgaW1hZ2UuZmlsbChjeCAtIDIsIDE5LCA1LCAxLCBtb3V0aCk7XG4gICAgaW1hZ2Uuc2V0KGN4IC0gMywgMjAsIG1vdXRoKTtcbiAgICBpbWFnZS5zZXQoY3ggKyAzLCAyMCwgbW91dGgpO1xuICB9IGVsc2UgaWYgKGxldmVsID09PSAzKSB7XG4gICAgaW1hZ2UuZmlsbChjeCAtIDMsIDE5LCA3LCAyLCAxKTtcbiAgICBpbWFnZS5maWxsKGN4IC0gMiwgMTksIDUsIDEsIDEyKTtcbiAgfSBlbHNlIHtcbiAgICBpbWFnZS5maWxsKGN4IC0gMywgMTgsIDcsIDMsIDEpO1xuICAgIGltYWdlLmZpbGwoY3ggLSAyLCAxOCwgMSwgMSwgMTIpO1xuICAgIGltYWdlLmZpbGwoY3gsIDE4LCAxLCAxLCAxMik7XG4gICAgaW1hZ2UuZmlsbChjeCArIDIsIDE4LCAxLCAxLCAxMik7XG4gIH1cblxuICAvLyBkYW1hZ2U6IGEgc2NyYXRjaCwgYSBicnVpc2UsIGJsb29kLCBjcmFja2VkIGxlbnNlc1xuICBpZiAobGV2ZWwgPj0gMikge1xuICAgIGZvciAobGV0IGsgPSAwOyBrIDwgNDsgaysrKSBpbWFnZS5zZXQoY3ggKyA0ICsgaywgMTUgKyBrLCAyNTApO1xuICB9XG4gIGlmIChsZXZlbCA+PSAzKSB7XG4gICAgaW1hZ2Uuc2hhcGUoKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIGN4IC0gNC41LCAxNywgMi4yKSwgKCkgPT4gMTM3KTtcbiAgICBmb3IgKGxldCBrID0gMDsgayA8IDQ7IGsrKykgaW1hZ2Uuc2V0KGN4ICsgMSwgOCArIGssIDI0OSk7XG4gIH1cbiAgaWYgKGxldmVsID49IDQpIHtcbiAgICBmb3IgKGxldCBrID0gMDsgayA8IDU7IGsrKykge1xuICAgICAgaW1hZ2Uuc2V0KGN4ICsgNSAtIGssIDEwICsgaywgMjU0KTsgLy8gYSBjcmFja2VkIHJpZ2h0IGxlbnNcbiAgICAgIGltYWdlLnNldChjeCAtIDcgKyBrLCAxNCAtIGssIDI1NCk7IC8vIGFuZCB0aGUgbGVmdFxuICAgIH1cbiAgICBpbWFnZS5maWxsKGN4ICsgMiwgMTksIDEsIDMsIDI0OSk7XG4gICAgaW1hZ2UuZmlsbChjeCArIDUsIDE3LCAyLCAyLCAyNDgpO1xuICB9XG4gIHJldHVybiBpbWFnZTtcbn1cblxuLyoqIFRoZSBmYWNlLCBhcyBhIGhvbG9ncmFtOiBzY2FubGluZXMgb2YgdGhlIGZpZ3VyZSB3aXRoIGJyaWdodCBlZGdlcyAqL1xuZnVuY3Rpb24gZ2hvc3QoaW1hZ2UpIHtcbiAgY29uc3Qgb3V0ID0gbmV3IEltYWdlKDI0LCAyNCwgMCk7XG4gIGNvbnN0IGluRmFjZSA9ICh4LCB5KSA9PiB7XG4gICAgaWYgKHggPCAwIHx8IHkgPCAwIHx8IHggPj0gMjQgfHwgeSA+PSAyNCkgcmV0dXJuIGZhbHNlO1xuICAgIHJldHVybiBpbWFnZS5nZXQoeCwgeSkgIT09IERpdGhlcih4LCB5LCAzMywgMzQsIDUgKyAoeSA+PiAyKSk7XG4gIH07XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgMjQ7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgMjQ7IHgrKykge1xuICAgICAgbGV0IGMgPSBEaXRoZXIoeCwgeSwgMzMsIDM0LCA1ICsgKHkgPj4gMikpO1xuICAgICAgaWYgKGluRmFjZSh4LCB5KSkge1xuICAgICAgICBjb25zdCBlZGdlID0gIWluRmFjZSh4IC0gMSwgeSkgfHwgIWluRmFjZSh4ICsgMSwgeSkgfHxcbiAgICAgICAgICAhaW5GYWNlKHgsIHkgLSAxKSB8fCAhaW5GYWNlKHgsIHkgKyAxKTtcbiAgICAgICAgYyA9IGVkZ2UgPyAxNSA6ICh5ICYgMSkgPT09IDAgPyAxMSA6IDU7XG4gICAgICB9XG4gICAgICBvdXQuc2V0KHgsIHksIGMpO1xuICAgIH1cbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG4vKiogUmVjb2xvdXJzIGFuIGltYWdlIGJ5IGJyaWdodG5lc3MgdGhyb3VnaCBhIDE2LWVudHJ5IHJhbXAgKGRhcmsgZmlyc3QpICovXG5mdW5jdGlvbiB0aW50KGltYWdlLCBicmlnaHQsIHJhbXApIHtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBpbWFnZS5kYXRhLmxlbmd0aDsgaSsrKSB7XG4gICAgaW1hZ2UuZGF0YVtpXSA9IHJhbXBbYnJpZ2h0W2ltYWdlLmRhdGFbaV1dXTtcbiAgfVxuICByZXR1cm4gaW1hZ2U7XG59XG5cbmZ1bmN0aW9uIGZhY2VMdW1wcyhwYWxldHRlKSB7XG4gIGNvbnN0IGJyaWdodCA9IGJyaWdodG5lc3MocGFsZXR0ZSk7XG4gIGNvbnN0IGdvbGQgPSBbXTtcbiAgY29uc3QgdmlvbGV0ID0gW107XG4gIGZvciAobGV0IGwgPSAwOyBsIDwgMTY7IGwrKykge1xuICAgIGdvbGQucHVzaCgyMDcgLSBsKTtcbiAgICB2aW9sZXQucHVzaCgyMjMgLSBsKTtcbiAgfVxuICBjb25zdCBvdXQgPSBbXTtcbiAgZm9yIChsZXQgbiA9IDE7IG4gPD0gNTsgbisrKSB7XG4gICAgb3V0LnB1c2goeyBuYW1lOiBcImZhY2VcIiArIG4sIGRhdGE6IFFwaWNfTWFrZShmYWNlSW1hZ2UobiAtIDEsIGZhbHNlKSkgfSk7XG4gICAgb3V0LnB1c2goeyBuYW1lOiBcImZhY2VfcFwiICsgbiwgZGF0YTogUXBpY19NYWtlKGZhY2VJbWFnZShuIC0gMSwgdHJ1ZSkpIH0pO1xuICB9XG4gIGNvbnN0IGhlYWx0aHkgPSBmYWNlSW1hZ2UoMCwgZmFsc2UpO1xuICBvdXQucHVzaCh7IG5hbWU6IFwiZmFjZV9pbnZpc1wiLCBkYXRhOiBRcGljX01ha2UoZ2hvc3QoaGVhbHRoeSkpIH0pO1xuICBvdXQucHVzaCh7XG4gICAgbmFtZTogXCJmYWNlX2ludnVsMlwiLFxuICAgIGRhdGE6IFFwaWNfTWFrZSh0aW50KGZhY2VJbWFnZSgwLCBmYWxzZSksIGJyaWdodCwgZ29sZCkpLFxuICB9KTtcbiAgb3V0LnB1c2goe1xuICAgIG5hbWU6IFwiZmFjZV9pbnYyXCIsXG4gICAgZGF0YTogUXBpY19NYWtlKHRpbnQoZ2hvc3QoaGVhbHRoeSksIGJyaWdodCwgZ29sZCkpLFxuICB9KTtcbiAgb3V0LnB1c2goe1xuICAgIG5hbWU6IFwiZmFjZV9xdWFkXCIsXG4gICAgZGF0YTogUXBpY19NYWtlKHRpbnQoZmFjZUltYWdlKDAsIHRydWUpLCBicmlnaHQsIHZpb2xldCkpLFxuICB9KTtcbiAgcmV0dXJuIG91dDtcbn1cblxuLy8gdGhlIHdlYXBvbnMsIGl0ZW1zLCBhbW1vIGFuZCBhcm1vdXJcblxuLyoqXG4gKiBUb25lLXRvLWluZGV4IGtleXMgb2YgdGhlIHdlYXBvbiBzZXRzOiBpbnYgKHBsYWluKSwgaW52MiAoc2VsZWN0ZWQsIGdvbGQpXG4gKiBhbmQgaW52YTEtNSAodGhlIHBpY2stdXAgZmxhc2g6IGJyaWdodCwgdGhlbiBiYWNrIHRvIHBsYWluKS5cbiAqL1xuY29uc3QgV0VBUE9OX0tFWVMgPSB7XG4gIGludjogWzMsIDUsIDgsIDExLCAxMywgOTRdLFxuICBpbnYyOiBLRVlTLmdvbGQsXG4gIGludmExOiBbOCwgMTIsIDE0LCAyNTQsIDI1NCwgMjU0XSxcbiAgaW52YTI6IFsxMTIsIDIzNywgMjM4LCAyNTIsIDI1NCwgMjUzXSxcbiAgaW52YTM6IFsyMDUsIDE5NiwgMTkzLCAyNTIsIDI1MywgMTExXSxcbiAgaW52YTQ6IFsyMjUsIDIzMiwgMjM1LCAyMzksIDI1MiwgMjM3XSxcbiAgaW52YTU6IFs0LCA5LCAxMiwgMTQsIDE1LCAxMDldLFxufTtcblxuZnVuY3Rpb24gd2VhcG9uTHVtcHMoKSB7XG4gIGNvbnN0IG91dCA9IFtdO1xuICBmb3IgKGNvbnN0IHdlYXBvbiBvZiBXRUFQT05fTkFNRVMpIHtcbiAgICBjb25zdCB0b25lcyA9IFdlYXBvbl9EcmF3KHdlYXBvbik7XG4gICAgZm9yIChjb25zdCBbcHJlZml4LCBrZXldIG9mIE9iamVjdC5lbnRyaWVzKFdFQVBPTl9LRVlTKSkge1xuICAgICAgb3V0LnB1c2goeyBuYW1lOiBwcmVmaXggKyBcIl9cIiArIHdlYXBvbiwgZGF0YTogSWNvbl9QaWModG9uZXMsIGtleSkgfSk7XG4gICAgfVxuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbmZ1bmN0aW9uIGl0ZW1MdW1wcygpIHtcbiAgY29uc3Qgb3V0ID0gW107XG4gIGNvbnN0IGFkZCA9IChuYW1lLCB0b25lcywga2V5KSA9PlxuICAgIG91dC5wdXNoKHsgbmFtZTogbmFtZSwgZGF0YTogSWNvbl9QaWModG9uZXMsIGtleSkgfSk7XG4gIGFkZChcInNiX2tleTFcIiwgS2V5X0RyYXcoKSwgS0VZUy5zaWx2ZXIpO1xuICBhZGQoXCJzYl9rZXkyXCIsIEtleV9EcmF3KCksIEtFWVMuZ29sZCk7XG4gIGFkZChcInNiX2ludmlzXCIsIEludmlzX0RyYXcoKSwgS0VZUy5ncmV5KTtcbiAgYWRkKFwic2JfaW52dWxuXCIsIEludnVsbl9EcmF3KCksIEtFWVMuZ29sZCk7XG4gIGFkZChcInNiX3N1aXRcIiwgU3VpdF9EcmF3KCksIEtFWVMuZ3JlZW4pO1xuICBhZGQoXCJzYl9xdWFkXCIsIFF1YWRfRHJhdygpLCBLRVlTLmJsdWUpO1xuICBhZGQoXCJzYl9zaGVsbHNcIiwgU2hlbGxzX0RyYXcoKSwgS0VZUy5yZWQpO1xuICBhZGQoXCJzYl9uYWlsc1wiLCBOYWlsc19EcmF3KCksIEtFWVMuc3RlZWwpO1xuICBhZGQoXCJzYl9yb2NrZXRcIiwgUm9ja2V0X0RyYXcoKSwgS0VZUy5ncmV5KTtcbiAgYWRkKFwic2JfY2VsbHNcIiwgQ2VsbHNfRHJhdygpLCBLRVlTLmJsdWUpO1xuICBjb25zdCBhcm1vciA9IEFybW9yX0RyYXcoKTtcbiAgYWRkKFwic2JfYXJtb3IxXCIsIGFybW9yLCBLRVlTLmdyZWVuKTtcbiAgYWRkKFwic2JfYXJtb3IyXCIsIGFybW9yLCBLRVlTLmdvbGQpO1xuICBhZGQoXCJzYl9hcm1vcjNcIiwgYXJtb3IsIEtFWVMucmVkKTtcbiAgcmV0dXJuIG91dDtcbn1cblxuLyoqXG4gKiBUaGUgZm91ciBzaWdpbCBwaWVjZXMsIDh4MTY6IHNsaWNlcyBvZiBvbmUgMzJ4MTYgZW1ibGVtLCB0aGUgSWNhcm8gbWFya1xuICogKGEgc3VuIGFib3ZlIHR3byByYWlzZWQgd2luZ3MpLCBzbyB0aGUgZm91ciBjb2xsZWN0ZWQgcnVuZXMgbWFrZSB0aGUgcGljdHVyZS5cbiAqL1xuZnVuY3Rpb24gc2lnaWxMdW1wcygpIHtcbiAgY29uc3QgZW1ibGVtID0gbmV3IEltYWdlKDMyLCAxNiwgVFJBTlNQQVJFTlQpO1xuICBzaGFwZUZpbGwoXG4gICAgZW1ibGVtLFxuICAgIGluU2lnaWxTdW4sXG4gICAgWzE5MywgMTk1LCAxOTcsIDE5OV0sXG4gICAgMSxcbiAgICAxMSxcbiAgICAyMDYsXG4gICk7XG4gIGNvbnN0IHdpbmdzID0gbmV3IEltYWdlKDMyLCAxNiwgVFJBTlNQQVJFTlQpO1xuICBzaGFwZUZpbGwoXG4gICAgd2luZ3MsXG4gICAgaW5TaWdpbFdpbmdzLFxuICAgIFsxNSwgMTMsIDExLCA5LCA3XSxcbiAgICA1LFxuICAgIDE1LFxuICAgIDQsXG4gICk7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgZW1ibGVtLmRhdGEubGVuZ3RoOyBpKyspIHtcbiAgICBpZiAod2luZ3MuZGF0YVtpXSAhPT0gVFJBTlNQQVJFTlQpIGVtYmxlbS5kYXRhW2ldID0gd2luZ3MuZGF0YVtpXTtcbiAgfVxuICBjb25zdCBvdXQgPSBbXTtcbiAgZm9yIChsZXQgbiA9IDA7IG4gPCA0OyBuKyspIHtcbiAgICBjb25zdCBzbGljZSA9IG5ldyBJbWFnZSg4LCAxNiwgVFJBTlNQQVJFTlQpO1xuICAgIGZvciAobGV0IHkgPSAwOyB5IDwgMTY7IHkrKykge1xuICAgICAgZm9yIChsZXQgeCA9IDA7IHggPCA4OyB4KyspIHNsaWNlLnNldCh4LCB5LCBlbWJsZW0uZ2V0KG4gKiA4ICsgeCwgeSkpO1xuICAgIH1cbiAgICBvdXQucHVzaCh7IG5hbWU6IFwic2Jfc2lnaWxcIiArIChuICsgMSksIGRhdGE6IFFwaWNfTWFrZShzbGljZSkgfSk7XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cblxuLyoqXG4gKiBFdmVyeSBIVUQgbHVtcCwgYXMgeyBuYW1lLCB0eXBlLCBkYXRhIH0gZm9yIHRoZSBXQUQgd3JpdGVyLiBnbHlwaHM6IHRoZVxuICogcGFyc2VkIGNvbnNvbGUgZm9udDsgcGFsZXR0ZTogdGhlIDc2OC1ieXRlIHBhbGV0dGUgKGZvciB0aGUgcG93ZXJ1cCBmYWNlcydcbiAqIHRpbnRzKS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIEh1ZF9CdWlsZChnbHlwaHMsIHBhbGV0dGUpIHtcbiAgY29uc3QgbHVtcHMgPSBbXG4gICAgLi4ubnVtYmVyTHVtcHMoZ2x5cGhzLCBcIm51bV9cIiwgRElHSVRfUkFNUCwgRElHSVRfT1VUTElORSksXG4gICAgLi4ubnVtYmVyTHVtcHMoZ2x5cGhzLCBcImFudW1fXCIsIEFMRVJUX1JBTVAsIEFMRVJUX09VVExJTkUpLFxuICAgIHsgbmFtZTogXCJzYmFyXCIsIGRhdGE6IHNiYXJMdW1wKCkgfSxcbiAgICB7IG5hbWU6IFwiaWJhclwiLCBkYXRhOiBpYmFyTHVtcCgpIH0sXG4gICAgeyBuYW1lOiBcInNjb3JlYmFyXCIsIGRhdGE6IHNjb3JlYmFyTHVtcCgpIH0sXG4gICAgLi4uZmFjZUx1bXBzKHBhbGV0dGUpLFxuICAgIC4uLndlYXBvbkx1bXBzKCksXG4gICAgLi4uaXRlbUx1bXBzKCksXG4gICAgLi4uc2lnaWxMdW1wcygpLFxuICBdO1xuICBmb3IgKGNvbnN0IGx1bXAgb2YgbHVtcHMpIGx1bXAudHlwZSA9IFdBRF9UWVBfUVBJQztcbiAgcmV0dXJuIGx1bXBzO1xufVxuIiwiLy8gVGhlIGJhc2UncyBtZW51LCBzY3JlZW4gYW5kIGludGVybWlzc2lvbiBwaWN0dXJlcyAod2ViLW9ubHkgdG9vbGluZyk6IHRoZVxuLy8gbG9vc2UgZ2Z4LyoubG1wIGZpbGVzIG1lbnUudHMsIHNjcmVlbi8gYW5kIHN0YXR1c19iYXIudHMgZHJhdywgb3RoZXIgdGhhbiB0aGVcbi8vIGhlbHAgcGFnZXMgKGhlbHAuanMpLiBBbGwgZHJhd24gYnkgY29kZSBpbiBwYWxldHRlIGluZGljZXMgb2YgUXVha2Unc1xuLy8gcGFsZXR0ZSAoc2VlIHJhc3Rlci5qcyk7IHRoZSB0ZXh0IGluIHRoZW0gaXMgdGhlIGNvbnNvbGUgZm9udCBzZXQgbGFyZ2Vcbi8vIChiaWdmb250LmpzKS4gVHJhbnNwYXJlbnQgcGl4ZWxzIGFyZSBpbmRleCAyNTUsIHNvIHRoZSBwaWN0dXJlcyBkcmF3IHdpdGhcbi8vIERyYXdfVHJhbnNQaWMgYXMgd2VsbCBhcyBEcmF3X1BpYy5cbi8vXG4vLyBTaXplcyBmb2xsb3cgdGhlIGVuZ2luZSdzIGxheW91dCAobWVudS50cyBhc3N1bWVzIGEgMzIweDIwMCBzY3JlZW4pOlxuLy8gICB0aXRsZXMgICAgICAgMjggaGlnaCwgZHJhd24gY2VudHJlZCBhdCB5ID0gNCAobWVudSByb3dzIHN0YXJ0IGF0IHkgPSAzMilcbi8vICAgbWFpbm1lbnUgICAgIGZpdmUgcm93cyBvZiAyMCBhdCAoNzIsIDMyKTsgc3BfbWVudSBhbmQgbXBfbWVudSB0aHJlZSByb3dzO1xuLy8gICAgICAgICAgICAgICAgdGhlIGN1cnNvciBtZW51ZG90MS02ICgxNngyMCkgaXMgZHJhd24gYXQgeCA9IDU0XG4vLyAgIGljYXJvX21haW4gICBnYW1lcy9pY2Fyby9tZW51LnRzJ3Mgcm93cywgMjAgZWFjaCwgZHJhd24gb25lIGF0IGEgdGltZVxuLy8gICBxcGxhcXVlICAgICAgMzJ4MTQ0IGF0ICgxNiwgNClcbi8vICAgYmlnYm94ICAgICAgIDcyeDcyIGF0ICgxNjAsIDQ4KTsgbWVudXBseXIgNDh4NTYgaW5zaWRlIGl0IGF0ICgxNzIsIDU2KVxuLy8gICBib3hfKiAgICAgICAgdGhlIHRleHQgYm94J3MgOHg4IGNvcm5lcnMgYW5kIGVkZ2VzLCAxNng4IG1pZGRsZXNcbi8vICAgY29tcGxldGUgICAgIDE5MiB3aWRlLCBkcmF3biBhdCB4ID0gNjQ7IGludGVyIDE2MHgxNDQgYXQgKDAsIDU2KTogdGhlXG4vLyAgICAgICAgICAgICAgICBUaW1lLCBTZWNyZXRzIGFuZCBNb25zdGVycyBsYWJlbHMgc2l0IGJlc2lkZSB0aGUgZGlnaXQgcm93c1xuLy8gICAgICAgICAgICAgICAgYXQgeSA9IDY0LCAxMDQgYW5kIDE0NFxuLy8gICBwYXVzZSwgbG9hZGluZywgcmFua2luZywgZmluYWxlOiB3aGF0ZXZlciB0aGUgdGV4dCBuZWVkc1xuXG5pbXBvcnQgeyBUZXh0X1BpYywgVGV4dF9XaWR0aCB9IGZyb20gXCIuL2JpZ2ZvbnQuanNcIjtcbmltcG9ydCB7IGluU2lnaWxTdW4sIGluU2lnaWxXaW5ncyB9IGZyb20gXCIuL2dmeDJkLmpzXCI7XG5pbXBvcnQge1xuICBEaXRoZXIsXG4gIEhhc2gyLFxuICBJbWFnZSxcbiAgaW5DaXJjbGUsXG4gIGluUG9seWdvbixcbiAgUXBpY19NYWtlLFxuICBUUkFOU1BBUkVOVCxcbn0gZnJvbSBcIi4vcmFzdGVyLmpzXCI7XG5cbmNvbnN0IFRJVExFX1JBTVAgPSBbMTkyLCAxOTMsIDE5NCwgMTk1LCAxOTYsIDE5NywgMTk4LCAxOTldO1xuY29uc3QgUk9XX1JBTVAgPSBbMjUzLCAyNTIsIDIzOSwgMjM4LCAyMzcsIDIzNiwgMjM1LCAyMzRdO1xuY29uc3QgT1VUTElORSA9IDIwNjtcblxuLyoqIEEgdGl0bGU6IDI4IGhpZ2gsIHNjYWxlIDMgdGV4dCBjZW50cmVkLCBpbiBhIHBpY3R1cmUgYXMgd2lkZSBhcyBpdCBuZWVkcyAqL1xuZnVuY3Rpb24gdGl0bGUoZ2x5cGhzLCB0ZXh0LCB3aWR0aCkge1xuICBjb25zdCB3ID0gd2lkdGggPT09IHVuZGVmaW5lZCA/IFRleHRfV2lkdGgoZ2x5cGhzLCB0ZXh0LCAzKSArIDQgOiB3aWR0aDtcbiAgcmV0dXJuIFFwaWNfTWFrZShcbiAgICBUZXh0X1BpYyhnbHlwaHMsIFt0ZXh0XSwgdywgMjgsIDI4LCB7XG4gICAgICBzY2FsZTogMyxcbiAgICAgIHJhbXA6IFRJVExFX1JBTVAsXG4gICAgICBvdXRsaW5lOiBPVVRMSU5FLFxuICAgICAgY2VudGVyOiB0cnVlLFxuICAgICAgeTA6IDIsXG4gICAgfSksXG4gICk7XG59XG5cbi8qKiBNZW51IHJvd3M6IHNjYWxlIDIgdGV4dCwgMjAgcGl4ZWxzIGFwYXJ0LCBpbiBvbmUgcGljdHVyZSAqL1xuZnVuY3Rpb24gcm93cyhnbHlwaHMsIGxpbmVzKSB7XG4gIGxldCB3aWRlc3QgPSAwO1xuICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcbiAgICBjb25zdCB3ID0gVGV4dF9XaWR0aChnbHlwaHMsIGxpbmUsIDIpO1xuICAgIGlmICh3ID4gd2lkZXN0KSB3aWRlc3QgPSB3O1xuICB9XG4gIHJldHVybiBRcGljX01ha2UoXG4gICAgVGV4dF9QaWMoZ2x5cGhzLCBsaW5lcywgd2lkZXN0ICsgNCwgbGluZXMubGVuZ3RoICogMjAsIDIwLCB7XG4gICAgICBzY2FsZTogMixcbiAgICAgIHJhbXA6IFJPV19SQU1QLFxuICAgICAgb3V0bGluZTogT1VUTElORSxcbiAgICAgIGNlbnRlcjogZmFsc2UsXG4gICAgICB4MDogMixcbiAgICAgIHkwOiAyLFxuICAgIH0pLFxuICApO1xufVxuXG4vKiogVGhlIG1lbnUgY3Vyc29yOiBhIGdvbGQgY29pbiB0dXJuaW5nLCBzaXggZnJhbWVzLCAxNngyMCAqL1xuZnVuY3Rpb24gbWVudWRvdChmcmFtZSkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSgxNiwgMjAsIFRSQU5TUEFSRU5UKTtcbiAgY29uc3QgaGFsZiA9IFs2LjUsIDUuNSwgMy41LCAxLjUsIDMuNSwgNS41XVtmcmFtZV07XG4gIGNvbnN0IGluc2lkZSA9ICh4LCB5KSA9PiB7XG4gICAgY29uc3QgZXggPSAoeCAtIDgpIC8gaGFsZjtcbiAgICBjb25zdCBleSA9ICh5IC0gMTApIC8gNi42O1xuICAgIHJldHVybiBleCAqIGV4ICsgZXkgKiBleSA8PSAxO1xuICB9O1xuICBpbWFnZS5zaGFwZShpbnNpZGUsICh4LCB5KSA9PiB7XG4gICAgY29uc3QgcmluZyA9ICFpbnNpZGUoeCAtIDEsIHkpIHx8ICFpbnNpZGUoeCArIDEsIHkpIHx8XG4gICAgICAhaW5zaWRlKHgsIHkgLSAxKSB8fCAhaW5zaWRlKHgsIHkgKyAxKTtcbiAgICBpZiAocmluZykgcmV0dXJuIE9VVExJTkU7XG4gICAgY29uc3QgdCA9IE1hdGguZmxvb3IoKHkgLSA0KSAqIDggLyAxMyk7XG4gICAgcmV0dXJuIDE5MiArICh0IDwgMCA/IDAgOiB0ID4gNyA/IDcgOiB0KSArICh4IDwgOCA/IDAgOiAxKTtcbiAgfSk7XG4gIC8vIHRoZSBjb2luJ3MgZWRnZSBzaG93cyBhcyBhIGRhcmtlciBjb3JlIHdoaWxlIGl0IGlzIHRoaW5cbiAgaWYgKGZyYW1lID09PSAzKSBpbWFnZS5maWxsKDcsIDUsIDIsIDEwLCAxOTcpO1xuICByZXR1cm4gUXBpY19NYWtlKGltYWdlKTtcbn1cblxuLyoqIE91dGxpbmVzIGV2ZXJ5dGhpbmcgZHJhd24sIGluIG9uZSBjb2xvdXIsIGFyb3VuZCBpdCAqL1xuZnVuY3Rpb24gb3V0bGluZWQoaW1hZ2UsIGNvbG91cikge1xuICBjb25zdCBtYXJrcyA9IFtdO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IGltYWdlLmhlaWdodDsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBpbWFnZS53aWR0aDsgeCsrKSB7XG4gICAgICBpZiAoaW1hZ2UuZ2V0KHgsIHkpICE9PSBUUkFOU1BBUkVOVCkgY29udGludWU7XG4gICAgICBmb3IgKGxldCBkeSA9IC0xOyBkeSA8PSAxOyBkeSsrKSB7XG4gICAgICAgIGZvciAobGV0IGR4ID0gLTE7IGR4IDw9IDE7IGR4KyspIHtcbiAgICAgICAgICBjb25zdCBueCA9IHggKyBkeDtcbiAgICAgICAgICBjb25zdCBueSA9IHkgKyBkeTtcbiAgICAgICAgICBpZiAobnggPCAwIHx8IG55IDwgMCB8fCBueCA+PSBpbWFnZS53aWR0aCB8fCBueSA+PSBpbWFnZS5oZWlnaHQpIHtcbiAgICAgICAgICAgIGNvbnRpbnVlO1xuICAgICAgICAgIH1cbiAgICAgICAgICBpZiAoaW1hZ2UuZ2V0KG54LCBueSkgIT09IFRSQU5TUEFSRU5UKSB7XG4gICAgICAgICAgICBtYXJrcy5wdXNoKHgsIHkpO1xuICAgICAgICAgICAgZHggPSAyO1xuICAgICAgICAgICAgZHkgPSAyO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfVxuICBmb3IgKGxldCBpID0gMDsgaSA8IG1hcmtzLmxlbmd0aDsgaSArPSAyKSB7XG4gICAgaW1hZ2Uuc2V0KG1hcmtzW2ldLCBtYXJrc1tpICsgMV0sIGNvbG91cik7XG4gIH1cbn1cblxuLyoqIFRoZSBJY2FybyBtYXJrIChhIHN1biBhYm92ZSB0d28gcmFpc2VkIHdpbmdzKSBpbnRvIGFuIGltYWdlLCBhdCB4LCB5ICovXG5mdW5jdGlvbiBtYXJrKGltYWdlLCB4LCB5LCBzKSB7XG4gIGltYWdlLnNoYXBlKFxuICAgIChweCwgcHkpID0+IHtcbiAgICAgIGNvbnN0IHN4ID0gKHB4IC0geCkgLyBzO1xuICAgICAgY29uc3Qgc3kgPSAocHkgLSB5KSAvIHM7XG4gICAgICByZXR1cm4gaW5TaWdpbFN1bihzeCwgc3kpO1xuICAgIH0sXG4gICAgKF9weCwgcHkpID0+IHtcbiAgICAgIGNvbnN0IHQgPSBNYXRoLmZsb29yKChweSAtIHkpIC8gcyAtIDEpO1xuICAgICAgcmV0dXJuIDE5MyArICh0IDwgMCA/IDAgOiB0ID4gOSA/IDMgOiB0ID4+IDIpICogMjtcbiAgICB9LFxuICApO1xuICBpbWFnZS5zaGFwZShcbiAgICAocHgsIHB5KSA9PiB7XG4gICAgICBjb25zdCBzeCA9IChweCAtIHgpIC8gcztcbiAgICAgIGNvbnN0IHN5ID0gKHB5IC0geSkgLyBzO1xuICAgICAgcmV0dXJuIGluU2lnaWxXaW5ncyhzeCwgc3kpO1xuICAgIH0sXG4gICAgKF9weCwgcHkpID0+IHtcbiAgICAgIGNvbnN0IHQgPSBNYXRoLmZsb29yKChweSAtIHkpIC8gcyAtIDUpO1xuICAgICAgcmV0dXJuIDE1IC0gTWF0aC5mbG9vcigodCA8IDAgPyAwIDogdCA+IDkgPyA5IDogdCkgKiA3IC8gOSk7XG4gICAgfSxcbiAgKTtcbn1cblxuLyoqIHFwbGFxdWU6IHRoZSBiYW5uZXIgYXQgdGhlIG1lbnVzJyBsZWZ0LCAzMngxNDQgKi9cbmZ1bmN0aW9uIHFwbGFxdWUoZ2x5cGhzKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKDMyLCAxNDQsIFRSQU5TUEFSRU5UKTtcbiAgY29uc3QgaW5zaWRlID0gKHgsIHkpID0+IHtcbiAgICAvLyBhIHJvdW5kZWQgcmVjdGFuZ2xlXG4gICAgY29uc3QgY3ggPSB4IDwgMyA/IDMgOiB4ID4gMjkgPyAyOSA6IHg7XG4gICAgY29uc3QgY3kgPSB5IDwgMyA/IDMgOiB5ID4gMTQxID8gMTQxIDogeTtcbiAgICBjb25zdCBkeCA9IHggLSBjeDtcbiAgICBjb25zdCBkeSA9IHkgLSBjeTtcbiAgICByZXR1cm4gZHggKiBkeCArIGR5ICogZHkgPD0gOTtcbiAgfTtcbiAgaW1hZ2Uuc2hhcGUoaW5zaWRlLCAoeCwgeSkgPT4ge1xuICAgIGNvbnN0IGVkZ2UgPSAhaW5zaWRlKHggLSAxLCB5KSB8fCAhaW5zaWRlKHggKyAxLCB5KSB8fFxuICAgICAgIWluc2lkZSh4LCB5IC0gMSkgfHwgIWluc2lkZSh4LCB5ICsgMSk7XG4gICAgaWYgKGVkZ2UpIHJldHVybiAxOTU7XG4gICAgY29uc3QgZTIgPSAhaW5zaWRlKHggLSAyLCB5KSB8fCAhaW5zaWRlKHggKyAyLCB5KSB8fFxuICAgICAgIWluc2lkZSh4LCB5IC0gMikgfHwgIWluc2lkZSh4LCB5ICsgMik7XG4gICAgaWYgKGUyKSByZXR1cm4gMzM7XG4gICAgcmV0dXJuIERpdGhlcih4LCB5LCAzNCwgMzUsIDMgKyAoeSA+PiA0KSk7XG4gIH0pO1xuICBtYXJrKGltYWdlLCAwLCA4LCAxKTtcbiAgaW1hZ2UuZmlsbCg1LCAyOCwgMjIsIDEsIDE5NSk7XG4gIGltYWdlLmZpbGwoNSwgMzAsIDIyLCAxLCAzOCk7XG4gIGltYWdlLmZpbGwoNSwgMTI0LCAyMiwgMSwgMzgpO1xuICBpbWFnZS5maWxsKDUsIDEyNiwgMjIsIDEsIDE5NSk7XG4gIC8vIEkgQyBBIFIgTywgb25lIGxldHRlciBhIHJvdyBvZiAxNlxuICBjb25zdCBsZXR0ZXJzID0gXCJJQ0FST1wiO1xuICBjb25zdCB0ZXh0ID0gVGV4dF9QaWMoZ2x5cGhzLCBsZXR0ZXJzLnNwbGl0KFwiXCIpLCAzMiwgODAsIDE2LCB7XG4gICAgc2NhbGU6IDIsXG4gICAgcmFtcDogVElUTEVfUkFNUCxcbiAgICBvdXRsaW5lOiBPVVRMSU5FLFxuICAgIGNlbnRlcjogdHJ1ZSxcbiAgICB5MDogMSxcbiAgfSk7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgODA7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgMzI7IHgrKykge1xuICAgICAgY29uc3QgYyA9IHRleHQuZ2V0KHgsIHkpO1xuICAgICAgaWYgKGMgIT09IFRSQU5TUEFSRU5UKSBpbWFnZS5zZXQoeCwgMzggKyB5LCBjKTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIFFwaWNfTWFrZShpbWFnZSk7XG59XG5cbi8qKiBBIGZyYW1lZCBkYXJrIGJveCBhcyBvbmUgcGljdHVyZSAodGhlIHRleHQgYm94IGFuZCBiaWdib3ggYXJlIHRpbGVzIG9mIGl0KSAqL1xuZnVuY3Rpb24gYm94Q2FudmFzKHcsIGgsIHZhcmlhbnQpIHtcbiAgY29uc3QgaW1hZ2UgPSBuZXcgSW1hZ2UodywgaCwgVFJBTlNQQVJFTlQpO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IGg7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgdzsgeCsrKSB7XG4gICAgICBjb25zdCBkID0gTWF0aC5taW4oeCwgdyAtIDEgLSB4LCB5LCBoIC0gMSAtIHkpO1xuICAgICAgbGV0IGM7XG4gICAgICBpZiAoZCA9PT0gMCkgYyA9IDE5NTtcbiAgICAgIGVsc2UgaWYgKGQgPT09IDEpIGMgPSAzODtcbiAgICAgIGVsc2UgaWYgKGQgPT09IDIpIGMgPSAzNDtcbiAgICAgIGVsc2UgYyA9IERpdGhlcih4LCB5LCAzMywgMzQsIHZhcmlhbnQgPT09IDAgPyA2IDogOCk7XG4gICAgICBpZiAoXG4gICAgICAgICh4ID09PSAwIHx8IHggPT09IHcgLSAxKSAmJiAoeSA9PT0gMCB8fCB5ID09PSBoIC0gMSlcbiAgICAgICkgYyA9IFRSQU5TUEFSRU5UO1xuICAgICAgZWxzZSBpZiAoXG4gICAgICAgIGQgPT09IDEgJiYgKHggPT09IDEgfHwgeCA9PT0gdyAtIDIpICYmICh5ID09PSAxIHx8IHkgPT09IGggLSAyKVxuICAgICAgKSBjID0gNDI7XG4gICAgICBpZiAodmFyaWFudCA9PT0gMSAmJiBkID4gMiAmJiBIYXNoMih4LCB5LCAzKSAlIDkgPT09IDApIGMgPSAzNTtcbiAgICAgIGltYWdlLnNldCh4LCB5LCBjKTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGltYWdlO1xufVxuXG5mdW5jdGlvbiBzbGljZShpbWFnZSwgeCwgeSwgdywgaCkge1xuICBjb25zdCBvdXQgPSBuZXcgSW1hZ2UodywgaCwgVFJBTlNQQVJFTlQpO1xuICBmb3IgKGxldCBqID0gMDsgaiA8IGg7IGorKykge1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgdzsgaSsrKSBvdXQuc2V0KGksIGosIGltYWdlLmdldCh4ICsgaSwgeSArIGopKTtcbiAgfVxuICByZXR1cm4gUXBpY19NYWtlKG91dCk7XG59XG5cbi8qKiBUaGUgdGVuIHRpbGVzIG9mIE1fRHJhd1RleHRCb3gsIGZyb20gYSAzMngyNCBib3ggKi9cbmZ1bmN0aW9uIGJveFRpbGVzKCkge1xuICBjb25zdCBhID0gYm94Q2FudmFzKDMyLCAyNCwgMCk7XG4gIGNvbnN0IGIgPSBib3hDYW52YXMoMzIsIDI0LCAxKTtcbiAgcmV0dXJuIFtcbiAgICB7IG5hbWU6IFwiZ2Z4L2JveF90bC5sbXBcIiwgZGF0YTogc2xpY2UoYSwgMCwgMCwgOCwgOCkgfSxcbiAgICB7IG5hbWU6IFwiZ2Z4L2JveF90bS5sbXBcIiwgZGF0YTogc2xpY2UoYSwgOCwgMCwgMTYsIDgpIH0sXG4gICAgeyBuYW1lOiBcImdmeC9ib3hfdHIubG1wXCIsIGRhdGE6IHNsaWNlKGEsIDI0LCAwLCA4LCA4KSB9LFxuICAgIHsgbmFtZTogXCJnZngvYm94X21sLmxtcFwiLCBkYXRhOiBzbGljZShhLCAwLCA4LCA4LCA4KSB9LFxuICAgIHsgbmFtZTogXCJnZngvYm94X21tLmxtcFwiLCBkYXRhOiBzbGljZShhLCA4LCA4LCAxNiwgOCkgfSxcbiAgICB7IG5hbWU6IFwiZ2Z4L2JveF9tbTIubG1wXCIsIGRhdGE6IHNsaWNlKGIsIDgsIDgsIDE2LCA4KSB9LFxuICAgIHsgbmFtZTogXCJnZngvYm94X21yLmxtcFwiLCBkYXRhOiBzbGljZShhLCAyNCwgOCwgOCwgOCkgfSxcbiAgICB7IG5hbWU6IFwiZ2Z4L2JveF9ibC5sbXBcIiwgZGF0YTogc2xpY2UoYSwgMCwgMTYsIDgsIDgpIH0sXG4gICAgeyBuYW1lOiBcImdmeC9ib3hfYm0ubG1wXCIsIGRhdGE6IHNsaWNlKGEsIDgsIDE2LCAxNiwgOCkgfSxcbiAgICB7IG5hbWU6IFwiZ2Z4L2JveF9ici5sbXBcIiwgZGF0YTogc2xpY2UoYSwgMjQsIDE2LCA4LCA4KSB9LFxuICBdO1xufVxuXG4vKipcbiAqIG1lbnVwbHlyLCA0OHg1NjogdGhlIHBpbG90IGZyb20gdGhlIGZyb250LCB0byBiZSByZWNvbG91cmVkIGJ5IHRoZSBwbGF5ZXInc1xuICogc2hpcnQgYW5kIHBhbnRzIGNvbG91cnMuIE1fRHJhd1RyYW5zUGljVHJhbnNsYXRlIChtZW51LnRzKSBtYXBzIGluZGV4IHJhbmdlXG4gKiAxNi0zMSB0byB0aGUgc2hpcnQgY29sb3VyIGFuZCA5Ni0xMTEgdG8gdGhlIHBhbnRzIGNvbG91ciwgc28gdGhvc2UgdHdvIHJhbXBzXG4gKiBhcmUgdXNlZCBmb3IgdGhlIHNoaXJ0IGFuZCB0aGUgcGFudHMgYW5kIG5vd2hlcmUgZWxzZSBpbiB0aGlzIHBpY3R1cmUuXG4gKi9cbmZ1bmN0aW9uIG1lbnVwbHlyKCkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSg0OCwgNTYsIFRSQU5TUEFSRU5UKTtcbiAgLy8gd2luZ3MgYmVoaW5kIHRoZSBzaG91bGRlcnNcbiAgY29uc3Qgd2luZ0wgPSBbMTQsIDE3LCAyLCA3LCAzLjUsIDEzLCAxLCAxNywgNCwgMjEsIDE0LCAyNF07XG4gIGNvbnN0IHdpbmdSID0gW107XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgd2luZ0wubGVuZ3RoOyBpICs9IDIpIHtcbiAgICB3aW5nUi5wdXNoKDQ4IC0gd2luZ0xbaV0sIHdpbmdMW2kgKyAxXSk7XG4gIH1cbiAgaW1hZ2Uuc2hhcGUoXG4gICAgKHgsIHkpID0+IGluUG9seWdvbih4LCB5LCB3aW5nTCkgfHwgaW5Qb2x5Z29uKHgsIHksIHdpbmdSKSxcbiAgICAoX3gsIHkpID0+IDE0IC0gTWF0aC5mbG9vcigoeSAtIDcpICogNyAvIDE3KSxcbiAgKTtcbiAgLy8gbGVncyAodGhlIHBhbnRzIHJhbmdlLCA5Ni0xMTEsIGRhcmsgdG8gbGlnaHQpLCB0aGVuIGJvb3RzXG4gIGNvbnN0IHBhbnRzID0gKHgsIHkpID0+IHtcbiAgICBjb25zdCBzID0gTWF0aC5mbG9vcigoeCA8IDI0ID8gMjQgLSB4IDogeCAtIDI0KSAqIDYgLyAxMCk7XG4gICAgcmV0dXJuIDExMSAtIChzID4gOSA/IDkgOiBzKSAtICh5ID4gNDYgPyAyIDogMCk7XG4gIH07XG4gIGltYWdlLnNoYXBlKCh4LCB5KSA9PiB5ID49IDM4ICYmIHkgPCA1MiAmJiB4ID49IDE0ICYmIHggPCAyMywgcGFudHMpO1xuICBpbWFnZS5zaGFwZSgoeCwgeSkgPT4geSA+PSAzOCAmJiB5IDwgNTIgJiYgeCA+PSAyNSAmJiB4IDwgMzQsIHBhbnRzKTtcbiAgaW1hZ2UuZmlsbCgxMiwgNTEsIDExLCA0LCA0KTsgLy8gYm9vdHNcbiAgaW1hZ2UuZmlsbCgyNSwgNTEsIDExLCA0LCA0KTtcbiAgaW1hZ2UuZmlsbCgxMiwgNTEsIDExLCAxLCA5KTtcbiAgaW1hZ2UuZmlsbCgyNSwgNTEsIDExLCAxLCA5KTtcbiAgLy8gdGhlIHRvcnNvIGFuZCBhcm1zICh0aGUgc2hpcnQgcmFuZ2UsIDE2LTMxKVxuICBjb25zdCBzaGlydCA9ICh4LCB5KSA9PiB7XG4gICAgY29uc3QgcyA9IE1hdGguZmxvb3IoKHggLSA5KSAqIDExIC8gMzApO1xuICAgIHJldHVybiAzMCAtIChzIDwgMCA/IDAgOiBzID4gMTEgPyAxMSA6IHMpIC0gKHkgPiAzMCA/IDEgOiAwKTtcbiAgfTtcbiAgaW1hZ2Uuc2hhcGUoXG4gICAgKHgsIHkpID0+IGluUG9seWdvbih4LCB5LCBbMTUsIDE3LCAzMywgMTcsIDM1LCAzNywgMTMsIDM3XSksXG4gICAgc2hpcnQsXG4gICk7XG4gIGltYWdlLnNoYXBlKCh4LCB5KSA9PiBpblBvbHlnb24oeCwgeSwgWzgsIDE5LCAxNSwgMTcsIDE0LCAzMywgOSwgMzRdKSwgc2hpcnQpO1xuICBpbWFnZS5zaGFwZShcbiAgICAoeCwgeSkgPT4gaW5Qb2x5Z29uKHgsIHksIFszMywgMTcsIDQwLCAxOSwgMzksIDM0LCAzNCwgMzNdKSxcbiAgICBzaGlydCxcbiAgKTtcbiAgaW1hZ2UuZmlsbCgxMywgMzYsIDIyLCAzLCAzKTsgLy8gYmVsdFxuICBpbWFnZS5maWxsKDIyLCAzNiwgNCwgMywgMTExKTtcbiAgLy8gaGFuZHNcbiAgaW1hZ2Uuc2hhcGUoKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIDkuNSwgMzYsIDIuNiksICgpID0+IDEyMSk7XG4gIGltYWdlLnNoYXBlKCh4LCB5KSA9PiBpbkNpcmNsZSh4LCB5LCAzOC41LCAzNiwgMi42KSwgKCkgPT4gMTIxKTtcbiAgLy8gaGVhZDogY2FwLCB0aGVuIHNraW4sIGdvZ2dsZXMgYW5kIGEgc21pbGVcbiAgaW1hZ2Uuc2hhcGUoXG4gICAgKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIDI0LCAxMCwgNy40KSxcbiAgICAoeCwgeSkgPT4ge1xuICAgICAgaWYgKHkgPCA4KSByZXR1cm4gODggLSAoeCA8IDI0ID8gMCA6IDEpIC0gKHkgPCA1ID8gMCA6IDEpO1xuICAgICAgcmV0dXJuIDEyNSAtIE1hdGguZmxvb3IoKHggLSAxNykgKiA1IC8gMTQpO1xuICAgIH0sXG4gICk7XG4gIGltYWdlLmZpbGwoMTcsIDgsIDE1LCAxLCA4NCk7XG4gIGZvciAoY29uc3QgbHggb2YgWzIwLjYsIDI3LjRdKSB7XG4gICAgaW1hZ2Uuc2hhcGUoKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIGx4LCAxMSwgMyksICgpID0+IDQpO1xuICAgIGltYWdlLnNoYXBlKFxuICAgICAgKHgsIHkpID0+IGluQ2lyY2xlKHgsIHksIGx4LCAxMSwgMi4yKSxcbiAgICAgIChfeCwgeSkgPT4geSA8IDExID8gMjExIDogMjE0LFxuICAgICk7XG4gIH1cbiAgaW1hZ2Uuc2V0KDE5LCAxMCwgMjQ1KTtcbiAgaW1hZ2Uuc2V0KDI2LCAxMCwgMjQ1KTtcbiAgaW1hZ2UuZmlsbCgyMSwgMTUsIDYsIDEsIDY2KTtcbiAgaW1hZ2Uuc2V0KDIwLCAxNCwgNjYpO1xuICBpbWFnZS5zZXQoMjcsIDE0LCA2Nik7XG4gIG91dGxpbmVkKGltYWdlLCAxKTtcbiAgcmV0dXJuIFFwaWNfTWFrZShpbWFnZSk7XG59XG5cbi8qKiBUaGUgVGltZSwgU2VjcmV0cyBhbmQgTW9uc3RlcnMgbGFiZWxzIG9mIHRoZSBpbnRlcm1pc3Npb24sIDE2MHgxNDQgKi9cbmZ1bmN0aW9uIGludGVyKGdseXBocykge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZSgxNjAsIDE0NCwgVFJBTlNQQVJFTlQpO1xuICBjb25zdCBsYWJlbHMgPSBbXCJUaW1lXCIsIFwiU2VjcmV0c1wiLCBcIk1vbnN0ZXJzXCJdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IDM7IGkrKykge1xuICAgIGNvbnN0IHRleHQgPSBUZXh0X1BpYyhnbHlwaHMsIFtsYWJlbHNbaV1dLCAxNjAsIDI4LCAyOCwge1xuICAgICAgc2NhbGU6IDMsXG4gICAgICByYW1wOiBUSVRMRV9SQU1QLFxuICAgICAgb3V0bGluZTogT1VUTElORSxcbiAgICAgIGNlbnRlcjogZmFsc2UsXG4gICAgICB4MDogNCxcbiAgICAgIHkwOiAxLFxuICAgIH0pO1xuICAgIGZvciAobGV0IHkgPSAwOyB5IDwgMjg7IHkrKykge1xuICAgICAgZm9yIChsZXQgeCA9IDA7IHggPCAxNjA7IHgrKykge1xuICAgICAgICBjb25zdCBjID0gdGV4dC5nZXQoeCwgeSk7XG4gICAgICAgIGlmIChjICE9PSBUUkFOU1BBUkVOVCkgaW1hZ2Uuc2V0KHgsIDggKyBpICogNDAgKyB5IC0gMiwgYyk7XG4gICAgICB9XG4gICAgfVxuICB9XG4gIHJldHVybiBRcGljX01ha2UoaW1hZ2UpO1xufVxuXG4vKipcbiAqIEV2ZXJ5IGxvb3NlIG1lbnUsIHNjcmVlbiBhbmQgaW50ZXJtaXNzaW9uIGx1bXA6IGFuIGFycmF5IG9mXG4gKiB7IG5hbWUsIGRhdGEgfSBuYW1lZCBieSBwYXRoIGluIHRoZSBwYWsgKFwiZ2Z4L3R0bF9tYWluLmxtcFwiKS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIE1lbnVzX0J1aWxkKGdseXBocykge1xuICBjb25zdCBvdXQgPSBbXTtcbiAgY29uc3QgYWRkID0gKG5hbWUsIGRhdGEpID0+IG91dC5wdXNoKHsgbmFtZTogXCJnZngvXCIgKyBuYW1lICsgXCIubG1wXCIsIGRhdGEgfSk7XG5cbiAgYWRkKFwicXBsYXF1ZVwiLCBxcGxhcXVlKGdseXBocykpO1xuICBhZGQoXCJ0dGxfbWFpblwiLCB0aXRsZShnbHlwaHMsIFwiTWFpbiBNZW51XCIpKTtcbiAgYWRkKFwidHRsX3NnbFwiLCB0aXRsZShnbHlwaHMsIFwiU2luZ2xlIFBsYXllclwiKSk7XG4gIGFkZChcInBfbG9hZFwiLCB0aXRsZShnbHlwaHMsIFwiTG9hZCBHYW1lXCIpKTtcbiAgYWRkKFwicF9zYXZlXCIsIHRpdGxlKGdseXBocywgXCJTYXZlIEdhbWVcIikpO1xuICBhZGQoXCJwX211bHRpXCIsIHRpdGxlKGdseXBocywgXCJNdWx0aXBsYXllclwiKSk7XG4gIGFkZChcInR0bF9yb29tc1wiLCB0aXRsZShnbHlwaHMsIFwiUm9vbXNcIikpO1xuICBhZGQoXCJwX29wdGlvblwiLCB0aXRsZShnbHlwaHMsIFwiT3B0aW9uc1wiKSk7XG4gIGFkZChcInR0bF9jc3RtXCIsIHRpdGxlKGdseXBocywgXCJDdXN0b21pemVcIikpO1xuXG4gIGFkZChcbiAgICBcIm1haW5tZW51XCIsXG4gICAgcm93cyhnbHlwaHMsIFtcIlNpbmdsZSBQbGF5ZXJcIiwgXCJNdWx0aXBsYXllclwiLCBcIk9wdGlvbnNcIiwgXCJIZWxwXCIsIFwiUXVpdFwiXSksXG4gICk7XG4gIGFkZChcInNwX21lbnVcIiwgcm93cyhnbHlwaHMsIFtcIk5ldyBHYW1lXCIsIFwiTG9hZFwiLCBcIlNhdmVcIl0pKTtcbiAgYWRkKFwibXBfbWVudVwiLCByb3dzKGdseXBocywgW1wiSm9pbiBHYW1lXCIsIFwiTmV3IEdhbWVcIiwgXCJTZXR1cFwiXSkpO1xuICAvLyBnYW1lcy9pY2FybydzIG1haW4gbWVudTogb25lIHJvdyBmb3IgZWFjaCBvZiBtZW51LnRzJ3MgbWFpblJvd3NcbiAgYWRkKFxuICAgIFwiaWNhcm9fbWFpblwiLFxuICAgIHJvd3MoZ2x5cGhzLCBbXG4gICAgICBcIkNvbnRpbnVlXCIsXG4gICAgICBcIk5ldyBHYW1lXCIsXG4gICAgICBcIkxvYWRcIixcbiAgICAgIFwiU2F2ZVwiLFxuICAgICAgXCJSb29tc1wiLFxuICAgICAgXCJPcHRpb25zXCIsXG4gICAgICBcIlF1aXRcIixcbiAgICAgIFwiTGF1bmNoZXJcIixcbiAgICBdKSxcbiAgKTtcbiAgZm9yIChsZXQgZiA9IDA7IGYgPCA2OyBmKyspIGFkZChcIm1lbnVkb3RcIiArIChmICsgMSksIG1lbnVkb3QoZikpO1xuXG4gIGFkZChcImJpZ2JveFwiLCBRcGljX01ha2UoYm94Q2FudmFzKDcyLCA3MiwgMCkpKTtcbiAgYWRkKFwibWVudXBseXJcIiwgbWVudXBseXIoKSk7XG4gIGZvciAoY29uc3QgdGlsZSBvZiBib3hUaWxlcygpKSBvdXQucHVzaCh0aWxlKTtcblxuICBhZGQoXCJwYXVzZVwiLCB0aXRsZShnbHlwaHMsIFwiUGF1c2VkXCIpKTtcbiAgYWRkKFwibG9hZGluZ1wiLCB0aXRsZShnbHlwaHMsIFwiTG9hZGluZ1wiKSk7XG4gIGFkZChcImNvbXBsZXRlXCIsIHRpdGxlKGdseXBocywgXCJDb21wbGV0ZVwiLCAxOTIpKTtcbiAgYWRkKFwiaW50ZXJcIiwgaW50ZXIoZ2x5cGhzKSk7XG4gIGFkZChcInJhbmtpbmdcIiwgdGl0bGUoZ2x5cGhzLCBcIlJhbmtpbmdcIikpO1xuICBhZGQoXCJmaW5hbGVcIiwgdGl0bGUoZ2x5cGhzLCBcIkNvbmdyYXR1bGF0aW9ucyFcIikpO1xuICByZXR1cm4gb3V0O1xufVxuIiwiLy8gVGhlIGJhc2UncyAyRCBhcnQgYXMgb25lIGZ1bmN0aW9uICh3ZWItb25seSB0b29saW5nKTogdGhlIGdseXBoIHNvdXJjZSBhbmRcbi8vIHRoZSBwYWxldHRlIGluLCB0aGUgZmlsZXMgb2YgdGhlIHBhayB0aGF0IGhvbGQgaXQgb3V0OiBnZngud2FkIChjb25jaGFycyxcbi8vIGJhY2t0aWxlLCBkaXNjLCBuZXQsIHR1cnRsZSBhbmQgdGhlIHN0YXR1cyBiYXIncyBsdW1wcykgYW5kIHRoZSBsb29zZVxuLy8gZ2Z4LyoubG1wIGZpbGVzIChjb25iYWNrLCB0aGUgbWVudSwgc2NyZWVuIGFuZCBpbnRlcm1pc3Npb24gcGljdHVyZXMsIHRoZVxuLy8gaGVscCBwYWdlcykuIFBsYWluIEphdmFTY3JpcHQgd2l0aCBubyBEZW5vIG9yIE5vZGUgQVBJLlxuXG5pbXBvcnQgeyBDb25jaGFyc19CdWlsZCB9IGZyb20gXCIuL2NvbmNoYXJzLmpzXCI7XG5pbXBvcnQge1xuICBCYWNrdGlsZV9CdWlsZCxcbiAgQ29uYmFja19CdWlsZCxcbiAgRGlzY19CdWlsZCxcbiAgTmV0X0J1aWxkLFxuICBUdXJ0bGVfQnVpbGQsXG59IGZyb20gXCIuL2dmeDJkLmpzXCI7XG5pbXBvcnQgeyBHbHlwaHNfUGFyc2UgfSBmcm9tIFwiLi9nbHlwaHMuanNcIjtcbmltcG9ydCB7IEhlbHBfQnVpbGQgfSBmcm9tIFwiLi9oZWxwLmpzXCI7XG5pbXBvcnQgeyBIdWRfQnVpbGQgfSBmcm9tIFwiLi9odWQuanNcIjtcbmltcG9ydCB7IE1lbnVzX0J1aWxkIH0gZnJvbSBcIi4vbWVudXMuanNcIjtcbmltcG9ydCB7XG4gIFdBRF9UWVBfTUlQVEVYLFxuICBXQURfVFlQX1FQSUMsXG4gIFdhZF9Xcml0ZSxcbn0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xzL2Zvcm1hdHMvd2FkLmpzXCI7XG5cbi8qKlxuICogZ2x5cGhUZXh0OiB0aGUgY29udGVudHMgb2YgY29udGVudC9iYXNlL2ZvbnRzL3NtYWxsLmdseXBoczsgcGFsZXR0ZTogdGhlIDc2OC1ieXRlXG4gKiBwYWxldHRlLiBSZXR1cm5zIHsgY29uY2hhcnMsIHdhZCwgbG1wcyB9OiB0aGUgY29uY2hhcnMgbHVtcCAoMTI4eDEyOFxuICogaW5kaWNlcyksIGdmeC53YWQncyBieXRlcywgYW5kIGFuIGFycmF5IG9mIHsgbmFtZSwgZGF0YSB9IGZvciB0aGUgbG9vc2VcbiAqIGZpbGVzLCBlYWNoIG5hbWVkIGJ5IGl0cyBwYXRoIGluIHRoZSBwYWsgKFwiZ2Z4L2NvbmJhY2subG1wXCIpLlxuICovXG5leHBvcnQgZnVuY3Rpb24gR2Z4X0J1aWxkKGdseXBoVGV4dCwgcGFsZXR0ZSkge1xuICBjb25zdCBnbHlwaHMgPSBHbHlwaHNfUGFyc2UoZ2x5cGhUZXh0KTtcbiAgY29uc3QgY29uY2hhcnMgPSBDb25jaGFyc19CdWlsZChnbHlwaHMpO1xuXG4gIC8vIGlkJ3Mgd2FkIHR5cGVzOiBjb25jaGFycyBpcyBhIHJhdyAxMjh4MTI4IGltYWdlLCB3aGljaCBxbHVtcHkgZmlsZWQgYXNcbiAgLy8gdHlwZSA2ODsgdGhlIHBpY3MgYXJlIHFwaWNzICg2NikuIFRoZSBlbmdpbmUgbG9va3MgYXQgbmVpdGhlci5cbiAgY29uc3Qgd2FkTHVtcHMgPSBbXG4gICAgeyBuYW1lOiBcImNvbmNoYXJzXCIsIHR5cGU6IFdBRF9UWVBfTUlQVEVYLCBkYXRhOiBjb25jaGFycyB9LFxuICAgIHsgbmFtZTogXCJiYWNrdGlsZVwiLCB0eXBlOiBXQURfVFlQX1FQSUMsIGRhdGE6IEJhY2t0aWxlX0J1aWxkKCkgfSxcbiAgICB7IG5hbWU6IFwiZGlzY1wiLCB0eXBlOiBXQURfVFlQX1FQSUMsIGRhdGE6IERpc2NfQnVpbGQoKSB9LFxuICAgIHsgbmFtZTogXCJuZXRcIiwgdHlwZTogV0FEX1RZUF9RUElDLCBkYXRhOiBOZXRfQnVpbGQoKSB9LFxuICAgIHsgbmFtZTogXCJ0dXJ0bGVcIiwgdHlwZTogV0FEX1RZUF9RUElDLCBkYXRhOiBUdXJ0bGVfQnVpbGQoKSB9LFxuICAgIC4uLkh1ZF9CdWlsZChnbHlwaHMsIHBhbGV0dGUpLFxuICBdO1xuICBjb25zdCB3YWQgPSBXYWRfV3JpdGUod2FkTHVtcHMpO1xuXG4gIGNvbnN0IGxtcHMgPSBbXG4gICAgeyBuYW1lOiBcImdmeC9jb25iYWNrLmxtcFwiLCBkYXRhOiBDb25iYWNrX0J1aWxkKGNvbmNoYXJzKSB9LFxuICAgIC4uLk1lbnVzX0J1aWxkKGdseXBocyksXG4gICAgLi4uSGVscF9CdWlsZChnbHlwaHMsIGNvbmNoYXJzKSxcbiAgXTtcblxuICByZXR1cm4geyBjb25jaGFycywgd2FkLCB3YWRMdW1wcywgbG1wcyB9O1xufVxuIiwiLyoqXG4gKiBCU1AgZmlsZSBmb3JtYXQgY29uc3RhbnRzIGFuZCBkZXNpZ24gbGltaXRzIGZvciBCU1AyOSwgQlNQMiAoYEJTUDJgKSwgYW5kXG4gKiBSTVEgQlNQMiAoYDJQU0JgKSwgaW5jbHVkaW5nIGx1bXAgaW5kaWNlcywgcGxhbmUgdHlwZXMsIGxlYWYgY29udGVudHMsXG4gKiBzdXJmYWNlIGZsYWdzLCBhbmQgYW1iaWVudCBzb3VuZCBjaGFubmVscy5cbiAqXG4gKiBPcmlnaW46IFdpblF1YWtlL2JzcGZpbGUuaDsgSXJvbndhaWwgUXVha2UvYnNwZmlsZS5oXG4gKlxuICogQG1vZHVsZVxuICovXG5cbi8vIHVwcGVyIGRlc2lnbiBib3VuZHNcblxuLyoqIE51bWJlciBvZiBjb2xsaXNpb24gaHVsbHMgc3RvcmVkIHBlciBicnVzaCBtb2RlbCAoYDBgID0gcG9pbnQsIGAxYCA9IHBsYXllciwgYDJgID0gc2hhbWJsZXIsIGAzYCA9IHVudXNlZCkuICovXG5leHBvcnQgY29uc3QgTUFYX01BUF9IVUxMUzogbnVtYmVyID0gNDtcblxuLyoqIE1heGltdW0gbnVtYmVyIG9mIHN1Ym1vZGVscyBpbiBhIEJTUCBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfTU9ERUxTOiBudW1iZXIgPSAyNTY7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiBicnVzaGVzIGluIGEgQlNQIGZpbGUuICovXG5leHBvcnQgY29uc3QgTUFYX01BUF9CUlVTSEVTOiBudW1iZXIgPSA0MDk2O1xuXG4vKiogTWF4aW11bSBudW1iZXIgb2YgZW50aXRpZXMgaW4gYSBCU1AgZmlsZS4gKi9cbmV4cG9ydCBjb25zdCBNQVhfTUFQX0VOVElUSUVTOiBudW1iZXIgPSAxMDI0O1xuXG4vKiogTWF4aW11bSBieXRlIGxlbmd0aCBvZiB0aGUgQlNQIGVudGl0eSBzdHJpbmcgbHVtcC4gKi9cbmV4cG9ydCBjb25zdCBNQVhfTUFQX0VOVFNUUklORzogbnVtYmVyID0gNjU1MzY7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiBwbGFuZXMgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfUExBTkVTOiBudW1iZXIgPSAzMjc2NztcblxuLyoqIE1heGltdW0gbnVtYmVyIG9mIEJTUCBub2RlcyBpbiBhIEJTUDI5IGZpbGUgKG5lZ2F0aXZlIHNob3J0cyBlbmNvZGUgbGVhZiBjb250ZW50cykuICovXG5leHBvcnQgY29uc3QgTUFYX01BUF9OT0RFUzogbnVtYmVyID0gMzI3Njc7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiBjbGlwbm9kZXMgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfQ0xJUE5PREVTOiBudW1iZXIgPSAzMjc2NztcblxuLy8gRGVsaWJlcmF0ZSBkZXZpYXRpb246IFF1YWtlU3Bhc20ncyBCU1AyOSBsZWFmIGxpbWl0IChNb2RfUHJvY2Vzc0xlYWZzX1MpLFxuLy8gd2FzIDgxOTIuIExlYWZzIHBhc3QgODE5MiBhcmUgcmVhY2hhYmxlIGJlY2F1c2Ugbm9kZSBjaGlsZHJlbiBhcmUgcmVhZFxuLy8gdW5zaWduZWQgKGxvYWROb2Rlcyk7IFBWUyBidWZmZXJzIGFyZSBzaXplZCBmcm9tIHRoZSBsb2FkZWQgbW9kZWwuXG4vKiogTWF4aW11bSBudW1iZXIgb2YgQlNQMjkgbGVhZnMgKHJhaXNlZCBmcm9tIDgxOTIgcGVyIFF1YWtlU3Bhc20gYE1vZF9Qcm9jZXNzTGVhZnNfU2ApLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfTEVBRlM6IG51bWJlciA9IDMyNzY3O1xuXG4vKiogTWF4aW11bSBudW1iZXIgb2YgdmVydGljZXMgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfVkVSVFM6IG51bWJlciA9IDY1NTM1O1xuXG4vKiogTWF4aW11bSBudW1iZXIgb2YgZmFjZXMgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfRkFDRVM6IG51bWJlciA9IDY1NTM1O1xuXG4vKiogTWF4aW11bSBudW1iZXIgb2YgbWFya3N1cmZhY2VzIGluIGEgQlNQMjkgZmlsZS4gKi9cbmV4cG9ydCBjb25zdCBNQVhfTUFQX01BUktTVVJGQUNFUzogbnVtYmVyID0gNjU1MzU7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiB0ZXhpbmZvIGVudHJpZXMgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfVEVYSU5GTzogbnVtYmVyID0gNDA5NjtcblxuLyoqIE1heGltdW0gbnVtYmVyIG9mIGVkZ2VzIGluIGEgQlNQMjkgZmlsZS4gKi9cbmV4cG9ydCBjb25zdCBNQVhfTUFQX0VER0VTOiBudW1iZXIgPSAyNTYwMDA7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiBzdXJmZWRnZXMgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfU1VSRkVER0VTOiBudW1iZXIgPSA1MTIwMDA7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiB0ZXh0dXJlcyBpbiBhIEJTUCBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfVEVYVFVSRVM6IG51bWJlciA9IDUxMjtcblxuLyoqIE1heGltdW0gYnl0ZSBzaXplIG9mIHRoZSBtaXB0ZXggbHVtcCBpbiBhIEJTUDI5IGZpbGUuICovXG5leHBvcnQgY29uc3QgTUFYX01BUF9NSVBURVg6IG51bWJlciA9IDB4MjAwMDAwO1xuXG4vKiogTWF4aW11bSBieXRlIHNpemUgb2YgdGhlIGxpZ2h0aW5nIGx1bXAgaW4gYSBCU1AyOSBmaWxlLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9NQVBfTElHSFRJTkc6IG51bWJlciA9IDB4MTAwMDAwO1xuXG4vKiogTWF4aW11bSBieXRlIHNpemUgb2YgdGhlIHZpc2liaWxpdHkgbHVtcCBpbiBhIEJTUDI5IGZpbGUuICovXG5leHBvcnQgY29uc3QgTUFYX01BUF9WSVNJQklMSVRZOiBudW1iZXIgPSAweDEwMDAwMDtcblxuLyoqIE1heGltdW0gbnVtYmVyIG9mIHBvcnRhbHMgdXNlZCBieSBCU1AgdG9vbGluZy4gKi9cbmV4cG9ydCBjb25zdCBNQVhfTUFQX1BPUlRBTFM6IG51bWJlciA9IDY1NTM2O1xuXG4vLyBrZXkgLyB2YWx1ZSBwYWlyIHNpemVzXG5cbi8qKiBNYXhpbXVtIGtleSBzdHJpbmcgbGVuZ3RoIGluIGFuIGVudGl0eSBrZXkvdmFsdWUgcGFpci4gKi9cbmV4cG9ydCBjb25zdCBNQVhfS0VZOiBudW1iZXIgPSAzMjtcblxuLyoqIE1heGltdW0gdmFsdWUgc3RyaW5nIGxlbmd0aCBpbiBhbiBlbnRpdHkga2V5L3ZhbHVlIHBhaXIuICovXG5leHBvcnQgY29uc3QgTUFYX1ZBTFVFOiBudW1iZXIgPSAxMDI0O1xuXG4vLyBCU1AgdmVyc2lvbnNcblxuLyoqIFN0YW5kYXJkIFF1YWtlIEJTUDI5IHZlcnNpb24gaWRlbnRpZmllci4gKi9cbmV4cG9ydCBjb25zdCBCU1BWRVJTSU9OID0gMjkgYXMgY29uc3Q7XG5cbi8vIERlbGliZXJhdGUgYWRkaXRpb24gKElyb253YWlsIGJzcGZpbGUuaCBCU1AyVkVSU0lPTl9CU1AyKTogdGhlIEJTUDIgZm9ybWF0LFxuLy8gd2l0aCAzMi1iaXQgZmllbGRzIHdoZXJlIEJTUDI5IGhhcyBzaG9ydHMgYW5kIGZsb2F0IGJvdW5kaW5nIGJveGVzLiBUaGUgMjAyMVxuLy8gcmVyZWxlYXNlJ3MgZG9wYSwgbWcxIGFuZCBtZzMgbWFwcyBhbmQgdHdvIGlkMSB2YXVsdCBtYXBzIHVzZSBpdC5cbi8qKiBCU1AyIG1hZ2ljIHZlcnNpb24gKGAoJ0InIDw8IDApIHwgKCdTJyA8PCA4KSB8ICgnUCcgPDwgMTYpIHwgKCcyJyA8PCAyNClgKS4gKi9cbmV4cG9ydCBjb25zdCBCU1AyVkVSU0lPTl9CU1AyID0gMHgzMjUwNTM0MiBhcyBjb25zdDtcblxuLyoqIFwiUTY0IFwiLCB0aGUgUXVha2UgNjQgbWFwczogQlNQMjkgbHVtcHMgd2l0aCB0aGVpciBvd24gbWlwdGV4IGhlYWRlciBhbmRcbiAqIDE2LWJpdCBSR0IgbGlnaHRtYXBzIChAc2VlIFF1YWtlU3Bhc20gUXVha2UvYnNwZmlsZS5oIEJTUFZFUlNJT05fUVVBS0U2NCkuICovXG5leHBvcnQgY29uc3QgQlNQVkVSU0lPTl9RVUFLRTY0ID0gMHg1MTM2MzQyMCBhcyBjb25zdDtcblxuLy8gRGVsaWJlcmF0ZSBhZGRpdGlvbiAoSXJvbndhaWwgYnNwZmlsZS5oIEJTUDJWRVJTSU9OXzJQU0IpOiBSTVEncyBmaXJzdFxuLy8gdmVyc2lvbiBvZiBCU1AyLCB3aXRoIDMyLWJpdCBmaWVsZHMgbGlrZSBCU1AyIGJ1dCBzaG9ydCBub2RlIGFuZCBsZWFmXG4vLyBib3VuZGluZyBib3hlcyAoZGwxbm9kZV90LCBkbDFsZWFmX3QpLiBPbGQgUk1RLWVyYSBtYXBzIHVzZSBpdC5cbi8qKiBSTVEgYDJQU0JgIG1hZ2ljIHZlcnNpb24gKGAoJ0InIDw8IDI0KSB8ICgnUycgPDwgMTYpIHwgKCdQJyA8PCA4KSB8ICcyJ2ApLiAqL1xuZXhwb3J0IGNvbnN0IEJTUDJWRVJTSU9OXzJQU0IgPSAweDQyNTM1MDMyIGFzIGNvbnN0O1xuXG4vKiogU3VwcG9ydGVkIEJTUCBmb3JtYXQgdmVyc2lvbiBtYWdpYyBudW1iZXJzLiAqL1xuZXhwb3J0IHR5cGUgQnNwVmVyc2lvbiA9XG4gIHwgdHlwZW9mIEJTUFZFUlNJT05cbiAgfCB0eXBlb2YgQlNQMlZFUlNJT05fQlNQMlxuICB8IHR5cGVvZiBCU1BWRVJTSU9OX1FVQUtFNjRcbiAgfCB0eXBlb2YgQlNQMlZFUlNJT05fMlBTQjtcblxuLyoqIFZlcnNpb24gaWRlbnRpZmllciBmb3IgUXVha2UgQlNQIG1hcCBjb21waWxlciB0b29scy4gKi9cbmV4cG9ydCBjb25zdCBUT09MVkVSU0lPTjogbnVtYmVyID0gMjtcblxuLy8gTHVtcCB0eXBlc1xuXG4vKiogRW50aXR5IHRleHQgZGVmaW5pdGlvbnMgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX0VOVElUSUVTID0gMCBhcyBjb25zdDtcblxuLyoqIFBsYW5lcyBsdW1wIGluZGV4LiAqL1xuZXhwb3J0IGNvbnN0IExVTVBfUExBTkVTID0gMSBhcyBjb25zdDtcblxuLyoqIE1pcHRleCB0ZXh0dXJlIGRpcmVjdG9yeSBhbmQgcGl4ZWwgZGF0YSBsdW1wIGluZGV4LiAqL1xuZXhwb3J0IGNvbnN0IExVTVBfVEVYVFVSRVMgPSAyIGFzIGNvbnN0O1xuXG4vKiogVmVydGV4IHBvc2l0aW9ucyBsdW1wIGluZGV4LiAqL1xuZXhwb3J0IGNvbnN0IExVTVBfVkVSVEVYRVMgPSAzIGFzIGNvbnN0O1xuXG4vKiogQ29tcHJlc3NlZCBQVlMgdmlzaWJpbGl0eSBkYXRhIGx1bXAgaW5kZXguICovXG5leHBvcnQgY29uc3QgTFVNUF9WSVNJQklMSVRZID0gNCBhcyBjb25zdDtcblxuLyoqIEJTUCB0cmVlIG5vZGVzIGx1bXAgaW5kZXguICovXG5leHBvcnQgY29uc3QgTFVNUF9OT0RFUyA9IDUgYXMgY29uc3Q7XG5cbi8qKiBUZXh0dXJlIHByb2plY3Rpb24gKGB0ZXhpbmZvYCkgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX1RFWElORk8gPSA2IGFzIGNvbnN0O1xuXG4vKiogRmFjZXMgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX0ZBQ0VTID0gNyBhcyBjb25zdDtcblxuLyoqIExpZ2h0bWFwIHNhbXBsZXMgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX0xJR0hUSU5HID0gOCBhcyBjb25zdDtcblxuLyoqIENvbGxpc2lvbiBjbGlwbm9kZXMgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX0NMSVBOT0RFUyA9IDkgYXMgY29uc3Q7XG5cbi8qKiBCU1AgdHJlZSBsZWFmcyBsdW1wIGluZGV4LiAqL1xuZXhwb3J0IGNvbnN0IExVTVBfTEVBRlMgPSAxMCBhcyBjb25zdDtcblxuLyoqIExlYWYtdG8tc3VyZmFjZSBpbmRleCBsaXN0IChgbWFya3N1cmZhY2VzYCkgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX01BUktTVVJGQUNFUyA9IDExIGFzIGNvbnN0O1xuXG4vKiogRGlyZWN0ZWQgdmVydGV4LXBhaXIgZWRnZXMgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX0VER0VTID0gMTIgYXMgY29uc3Q7XG5cbi8qKiBTaWduZWQgZWRnZSBpbmRleCBsaXN0IChgc3VyZmVkZ2VzYCkgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX1NVUkZFREdFUyA9IDEzIGFzIGNvbnN0O1xuXG4vKiogQnJ1c2ggc3VibW9kZWxzIChgRE1vZGVsYCkgbHVtcCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBMVU1QX01PREVMUyA9IDE0IGFzIGNvbnN0O1xuXG4vKiogVG90YWwgbnVtYmVyIG9mIGx1bXBzIGluIGEgQlNQIGhlYWRlciBkaXJlY3RvcnkuICovXG5leHBvcnQgY29uc3QgSEVBREVSX0xVTVBTOiBudW1iZXIgPSAxNTtcblxuLyoqIFZhbGlkIEJTUCBoZWFkZXIgbHVtcCBpbmRpY2VzIChgMC4uMTRgKS4gKi9cbmV4cG9ydCB0eXBlIEJzcEx1bXAgPVxuICB8IHR5cGVvZiBMVU1QX0VOVElUSUVTXG4gIHwgdHlwZW9mIExVTVBfUExBTkVTXG4gIHwgdHlwZW9mIExVTVBfVEVYVFVSRVNcbiAgfCB0eXBlb2YgTFVNUF9WRVJURVhFU1xuICB8IHR5cGVvZiBMVU1QX1ZJU0lCSUxJVFlcbiAgfCB0eXBlb2YgTFVNUF9OT0RFU1xuICB8IHR5cGVvZiBMVU1QX1RFWElORk9cbiAgfCB0eXBlb2YgTFVNUF9GQUNFU1xuICB8IHR5cGVvZiBMVU1QX0xJR0hUSU5HXG4gIHwgdHlwZW9mIExVTVBfQ0xJUE5PREVTXG4gIHwgdHlwZW9mIExVTVBfTEVBRlNcbiAgfCB0eXBlb2YgTFVNUF9NQVJLU1VSRkFDRVNcbiAgfCB0eXBlb2YgTFVNUF9FREdFU1xuICB8IHR5cGVvZiBMVU1QX1NVUkZFREdFU1xuICB8IHR5cGVvZiBMVU1QX01PREVMUztcblxuLy8gUGxhbmUgdHlwZXNcbi8vIDAtMiBhcmUgYXhpYWwgcGxhbmVzXG5cbi8qKiBBeGlhbCBwbGFuZSBwZXJwZW5kaWN1bGFyIHRvIHRoZSBYIGF4aXMuICovXG5leHBvcnQgY29uc3QgUExBTkVfWCA9IDAgYXMgY29uc3Q7XG5cbi8qKiBBeGlhbCBwbGFuZSBwZXJwZW5kaWN1bGFyIHRvIHRoZSBZIGF4aXMuICovXG5leHBvcnQgY29uc3QgUExBTkVfWSA9IDEgYXMgY29uc3Q7XG5cbi8qKiBBeGlhbCBwbGFuZSBwZXJwZW5kaWN1bGFyIHRvIHRoZSBaIGF4aXMuICovXG5leHBvcnQgY29uc3QgUExBTkVfWiA9IDIgYXMgY29uc3Q7XG5cbi8vIDMtNSBhcmUgbm9uLWF4aWFsIHBsYW5lcyBzbmFwcGVkIHRvIHRoZSBuZWFyZXN0XG5cbi8qKiBOb24tYXhpYWwgcGxhbmUgd2hvc2Ugbm9ybWFsIGlzIGNsb3Nlc3QgdG8gdGhlIFggYXhpcy4gKi9cbmV4cG9ydCBjb25zdCBQTEFORV9BTllYID0gMyBhcyBjb25zdDtcblxuLyoqIE5vbi1heGlhbCBwbGFuZSB3aG9zZSBub3JtYWwgaXMgY2xvc2VzdCB0byB0aGUgWSBheGlzLiAqL1xuZXhwb3J0IGNvbnN0IFBMQU5FX0FOWVkgPSA0IGFzIGNvbnN0O1xuXG4vKiogTm9uLWF4aWFsIHBsYW5lIHdob3NlIG5vcm1hbCBpcyBjbG9zZXN0IHRvIHRoZSBaIGF4aXMuICovXG5leHBvcnQgY29uc3QgUExBTkVfQU5ZWiA9IDUgYXMgY29uc3Q7XG5cbi8qKiBCU1AgcGxhbmUgYXhpYWwgY2xhc3NpZmljYXRpb24gKGAwLi41YCkuICovXG5leHBvcnQgdHlwZSBQbGFuZVR5cGUgPVxuICB8IHR5cGVvZiBQTEFORV9YXG4gIHwgdHlwZW9mIFBMQU5FX1lcbiAgfCB0eXBlb2YgUExBTkVfWlxuICB8IHR5cGVvZiBQTEFORV9BTllYXG4gIHwgdHlwZW9mIFBMQU5FX0FOWVlcbiAgfCB0eXBlb2YgUExBTkVfQU5ZWjtcblxuLy8gQ29udGVudHNcblxuLyoqIE9wZW4gYWlyIC8gZW1wdHkgbGVhZiBjb250ZW50cy4gKi9cbmV4cG9ydCBjb25zdCBDT05URU5UU19FTVBUWTogbnVtYmVyID0gLTE7XG5cbi8qKiBTb2xpZCBvcGFxdWUgbGVhZiBjb250ZW50cy4gKi9cbmV4cG9ydCBjb25zdCBDT05URU5UU19TT0xJRDogbnVtYmVyID0gLTI7XG5cbi8qKiBXYXRlciBsaXF1aWQgbGVhZiBjb250ZW50cy4gKi9cbmV4cG9ydCBjb25zdCBDT05URU5UU19XQVRFUjogbnVtYmVyID0gLTM7XG5cbi8qKiBTbGltZSBsaXF1aWQgbGVhZiBjb250ZW50cy4gKi9cbmV4cG9ydCBjb25zdCBDT05URU5UU19TTElNRTogbnVtYmVyID0gLTQ7XG5cbi8qKiBMYXZhIGxpcXVpZCBsZWFmIGNvbnRlbnRzLiAqL1xuZXhwb3J0IGNvbnN0IENPTlRFTlRTX0xBVkE6IG51bWJlciA9IC01O1xuXG4vKiogU2t5IGJydXNoIGxlYWYgY29udGVudHMuICovXG5leHBvcnQgY29uc3QgQ09OVEVOVFNfU0tZOiBudW1iZXIgPSAtNjtcblxuLyoqIE9yaWdpbiBicnVzaCBjb250ZW50cyAocmVtb3ZlZCBhdCBDU0cgY29tcGlsZSB0aW1lKS4gKi9cbmV4cG9ydCBjb25zdCBDT05URU5UU19PUklHSU46IG51bWJlciA9IC03O1xuXG4vKiogQ2xpcCBicnVzaCBjb250ZW50cyAoY29udmVydGVkIHRvIGBDT05URU5UU19TT0xJRGAgZHVyaW5nIGNvbXBpbGUpLiAqL1xuZXhwb3J0IGNvbnN0IENPTlRFTlRTX0NMSVA6IG51bWJlciA9IC04O1xuLyoqIEBzZWUgUXVha2VzcGFzbS1TcGlrZWQgUXVha2UvYnNwZmlsZS5oIENPTlRFTlRTX0xBRERFUiAqL1xuZXhwb3J0IGNvbnN0IENPTlRFTlRTX0xBRERFUjogbnVtYmVyID0gLTE2O1xuXG4vKiogV2F0ZXIgY3VycmVudCBmbG93aW5nIGFsb25nIDAgZGVncmVlcy4gKi9cbmV4cG9ydCBjb25zdCBDT05URU5UU19DVVJSRU5UXzA6IG51bWJlciA9IC05O1xuXG4vKiogV2F0ZXIgY3VycmVudCBmbG93aW5nIGFsb25nIDkwIGRlZ3JlZXMuICovXG5leHBvcnQgY29uc3QgQ09OVEVOVFNfQ1VSUkVOVF85MDogbnVtYmVyID0gLTEwO1xuXG4vKiogV2F0ZXIgY3VycmVudCBmbG93aW5nIGFsb25nIDE4MCBkZWdyZWVzLiAqL1xuZXhwb3J0IGNvbnN0IENPTlRFTlRTX0NVUlJFTlRfMTgwOiBudW1iZXIgPSAtMTE7XG5cbi8qKiBXYXRlciBjdXJyZW50IGZsb3dpbmcgYWxvbmcgMjcwIGRlZ3JlZXMuICovXG5leHBvcnQgY29uc3QgQ09OVEVOVFNfQ1VSUkVOVF8yNzA6IG51bWJlciA9IC0xMjtcblxuLyoqIFdhdGVyIGN1cnJlbnQgZmxvd2luZyB1cHdhcmQuICovXG5leHBvcnQgY29uc3QgQ09OVEVOVFNfQ1VSUkVOVF9VUDogbnVtYmVyID0gLTEzO1xuXG4vKiogV2F0ZXIgY3VycmVudCBmbG93aW5nIGRvd253YXJkLiAqL1xuZXhwb3J0IGNvbnN0IENPTlRFTlRTX0NVUlJFTlRfRE9XTjogbnVtYmVyID0gLTE0O1xuXG4vKiogQlNQIGxlYWYgLyBwb2ludCBjb250ZW50cyBjbGFzc2lmaWNhdGlvbiAoYC0xLi4tMTRgKS4gKi9cbmV4cG9ydCB0eXBlIENvbnRlbnRzID1cbiAgfCAtMVxuICB8IC0yXG4gIHwgLTNcbiAgfCAtNFxuICB8IC01XG4gIHwgLTZcbiAgfCAtN1xuICB8IC04XG4gIHwgLTlcbiAgfCAtMTBcbiAgfCAtMTFcbiAgfCAtMTJcbiAgfCAtMTNcbiAgfCAtMTQ7XG5cbi8vIFRleHR1cmUgZmxhZ3NcblxuLyoqIFNwZWNpYWwgc3VyZmFjZSBmbGFnOiBza3kgb3IgbGlxdWlkLCBubyBsaWdodG1hcCBvciAyNTYtdW5pdCBzdWJkaXZpc2lvbi4gKi9cbmV4cG9ydCBjb25zdCBURVhfU1BFQ0lBTDogbnVtYmVyID0gMTtcblxuLyoqIE51bWJlciBvZiBtaXBtYXAgbGV2ZWxzIHN0b3JlZCBwZXIgQlNQIG1pcHRleCB0ZXh0dXJlLiAqL1xuZXhwb3J0IGNvbnN0IE1JUExFVkVMUzogbnVtYmVyID0gNDtcblxuLyoqIE1heGltdW0gbnVtYmVyIG9mIGxpZ2h0c3R5bGUgbGF5ZXJzIHBlciBCU1Agc3VyZmFjZS4gKi9cbmV4cG9ydCBjb25zdCBNQVhMSUdIVE1BUFM6IG51bWJlciA9IDQ7XG5cbi8vIEFtYmllbnQgc291bmRzXG5cbi8qKiBXYXRlciBhbWJpZW50IHNvdW5kIGNoYW5uZWwgaW5kZXguICovXG5leHBvcnQgY29uc3QgQU1CSUVOVF9XQVRFUiA9IDAgYXMgY29uc3Q7XG5cbi8qKiBTa3kgYW1iaWVudCBzb3VuZCBjaGFubmVsIGluZGV4LiAqL1xuZXhwb3J0IGNvbnN0IEFNQklFTlRfU0tZID0gMSBhcyBjb25zdDtcblxuLyoqIFNsaW1lIGFtYmllbnQgc291bmQgY2hhbm5lbCBpbmRleC4gKi9cbmV4cG9ydCBjb25zdCBBTUJJRU5UX1NMSU1FID0gMiBhcyBjb25zdDtcblxuLyoqIExhdmEgYW1iaWVudCBzb3VuZCBjaGFubmVsIGluZGV4LiAqL1xuZXhwb3J0IGNvbnN0IEFNQklFTlRfTEFWQSA9IDMgYXMgY29uc3Q7XG5cbi8qKiBUb3RhbCBudW1iZXIgb2YgQlNQIGxlYWYgYW1iaWVudCBzb3VuZCBjaGFubmVscy4gKi9cbmV4cG9ydCBjb25zdCBOVU1fQU1CSUVOVFM6IG51bWJlciA9IDQ7XG5cbi8qKiBCU1AgbGVhZiBhbWJpZW50IHNvdW5kIGNoYW5uZWwgaW5kaWNlcyAoYDAuLjNgKS4gKi9cbmV4cG9ydCB0eXBlIEFtYmllbnRTb3VuZCA9XG4gIHwgdHlwZW9mIEFNQklFTlRfV0FURVJcbiAgfCB0eXBlb2YgQU1CSUVOVF9TS1lcbiAgfCB0eXBlb2YgQU1CSUVOVF9TTElNRVxuICB8IHR5cGVvZiBBTUJJRU5UX0xBVkE7XG5cbi8qKiBTcGVjaWFsIGVudGl0eSBhbmdsZSBjb25zdGFudCBtZWFuaW5nIHN0cmFpZ2h0IHVwIChgLTFgKS4gKi9cbmV4cG9ydCBjb25zdCBBTkdMRV9VUDogbnVtYmVyID0gLTE7XG5cbi8qKiBTcGVjaWFsIGVudGl0eSBhbmdsZSBjb25zdGFudCBtZWFuaW5nIHN0cmFpZ2h0IGRvd24gKGAtMmApLiAqL1xuZXhwb3J0IGNvbnN0IEFOR0xFX0RPV046IG51bWJlciA9IC0yO1xuXG4vKipcbiAqIEJ5dGVzIG9mIGEgdmVyc2lvbiAyOSBkbGVhZl90IG9uIGRpc2suXG4gKiBAc2VlIFdpblF1YWtlL2JzcGZpbGUuaCBkbGVhZl90XG4gKi9cbmV4cG9ydCBjb25zdCBTSVpFT0ZfRExFQUYgPSAyODtcbiIsIi8vIEljYXJvJ3MgbWFwIHRleHR1cmVzICh3ZWItb25seSB0b29saW5nKTogdGhlIGJhc2UgbWFwcycgZmxvb3IgYW5kIHdhbGwgZ3JpZCxcbi8vIGFuZCB0aGUgcmVzdCBvZiB0aGUgc2V0IHRoYXQgb25seSBpY2Fyby53YWQgY2FycmllcyAodGV4dHVyZV93YWQuanMpLCBmb3Jcbi8vIG1hcHMgbWFkZSBpbiBhbiBlZGl0b3I6IG1vcmUgc3VyZmFjZXMsIGxpcXVpZHMsIGEgc2t5IGFuZCB0aGUgdG9vbCB0ZXh0dXJlcy5cbi8vIEVhY2ggaGFzIFF1YWtlJ3MgZm91ciBtaXAgbGV2ZWxzLCBkcmF3biBpbiBwYWxldHRlIGluZGljZXMgb2YgUXVha2UncyBwYWxldHRlXG4vLyBpbiB0aGUgY29uc29sZSdzIGxvb2sgKGRvY3Mvd2lraS9iYXNlLWNvbnRlbnQubWQpOiB0aGUgYmx1ZS1ncmV5IHJhbXAgMzItNDcgYW5kXG4vLyB0aGUgYnJvd24tb3JhbmdlIHJhbXAgODAtOTUgZmlyc3QsIG90aGVyIHJhbXBzIHdoZXJlIGEgc3VyZmFjZSBoYXMgdG8gcmVhZFxuLy8gZGlmZmVyZW50bHkuIEV2ZXJ5IG1pcCBsZXZlbCBpcyBkcmF3biBhdCBpdHMgb3duIHNpemUsIG5vdCBhdmVyYWdlZCBkb3duIGZyb21cbi8vIHRoZSBmaXJzdCwgc28gdGhlIGdyaWQncyBsaW5lcyBzdGF5IG9uZSBwaXhlbCB3aWRlIGF0IDh4OC4gUGxhaW4gSmF2YVNjcmlwdFxuLy8gd2l0aCBubyBEZW5vIG9yIE5vZGUgQVBJOyBvbmx5ICsgLSAqIC8gYW5kIGludGVnZXIgaGFzaGluZyAocmFzdGVyLmpzKSwgc29cbi8vIHRoZSBwYWsncyBTSEEtMjU2IGhvbGRzIGV2ZXJ5d2hlcmUuXG4vL1xuLy8gTmFtZXMgdGhhdCBzdGFydCB3aXRoIGAqYCwgYHNreWAgb3IgYCtgIGFyZSB0aGUgb25lcyB0aGUgZW5naW5lIGFuZCBxYnNwXG4vLyB0cmVhdCBzcGVjaWFsbHksIGFuZCBpbmRpY2VzIGZyb20gMjI0IHVwIGFyZSBmdWxsYnJpZ2h0OiBvbmx5IHRoZSBsYXZhLCB0aGVcbi8vIHRlbGVwb3J0ZXIsIHRoZSBsaWdodCBwYW5lbCBhbmQgdGhlIHByZXNzZWQgYnV0dG9uIHVzZSB0aG9zZS5cblxuaW1wb3J0IHsgRGl0aGVyLCBIYXNoMiwgSW1hZ2UgfSBmcm9tIFwiLi9yYXN0ZXIuanNcIjtcblxuZXhwb3J0IGNvbnN0IE1BUFRFWF9TSVpFID0gNjQ7XG5leHBvcnQgY29uc3QgTUFQVEVYX01JUExFVkVMUyA9IDQ7XG5cbi8qKiBUaGUgZmxvb3IncyBuYW1lIGluIHRoZSBtYXBzOyB0aGUgY2VpbGluZyB1c2VzIGl0IHRvbyAqL1xuZXhwb3J0IGNvbnN0IE1BUFRFWF9GTE9PUiA9IFwiaWNhcm9fZmxvb3JcIjtcblxuLyoqIFRoZSB3YWxsIGdyaWQncyBuYW1lIGluIHRoZSBtYXBzICovXG5leHBvcnQgY29uc3QgTUFQVEVYX1dBTEwgPSBcImljYXJvX3dhbGxcIjtcblxuLyoqIEEgbGlnaHQgc3BlY2tsZTogMSBmb3Igb25lIHBpeGVsIGluIHNpeCwgZWxzZSAwLCBmcm9tIGEgaGFzaCBvZiAoeCwgeSkgKi9cbmZ1bmN0aW9uIHNwZWNrbGUoeCwgeSwgc2VlZCkge1xuICByZXR1cm4gSGFzaDIoeCwgeSwgc2VlZCkgJSA2ID09PSAwID8gMSA6IDA7XG59XG5cbi8qKiBUaGUgZmxvb3IgYXQgb25lIHNpemU6IDJ4MiBzbGFicyBpbiB0d28gc2hhZGVzLCBkYXJrIHNlYW1zLCBhIGxpdCB0b3AgZWRnZSAqL1xuZnVuY3Rpb24gZmxvb3JJbWFnZShzaXplKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKHNpemUsIHNpemUsIDM2KTtcbiAgY29uc3QgaGFsZiA9IHNpemUgLyAyO1xuICBjb25zdCBzZWFtID0gc2l6ZSA+PSAzMiA/IDIgOiAxO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IHNpemU7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgc2l6ZTsgeCsrKSB7XG4gICAgICBjb25zdCBzbGFiID0gKHggPj0gaGFsZiA/IDEgOiAwKSArICh5ID49IGhhbGYgPyAxIDogMCk7XG4gICAgICBsZXQgYyA9IHNsYWIgPT09IDEgPyAzNyA6IDM1O1xuICAgICAgYyArPSBzcGVja2xlKHgsIHksIDExKTtcbiAgICAgIGNvbnN0IGx4ID0geCAlIGhhbGY7XG4gICAgICBjb25zdCBseSA9IHkgJSBoYWxmO1xuICAgICAgaWYgKGx4IDwgc2VhbSB8fCBseSA8IHNlYW0pIGMgPSAzMzsgLy8gdGhlIHNlYW0sIG9uIGVhY2ggc2xhYidzIHRvcCBsZWZ0XG4gICAgICBlbHNlIGlmIChseCA8IHNlYW0gKiAyIHx8IGx5IDwgc2VhbSAqIDIpIGMgPSA0MDsgLy8gdGhlIGxpdCBlZGdlIGluc2lkZSBpdFxuICAgICAgaW1hZ2Uuc2V0KHgsIHksIGMpO1xuICAgIH1cbiAgfVxuICByZXR1cm4gaW1hZ2U7XG59XG5cbi8qKiBUaGUgd2FsbCBhdCBvbmUgc2l6ZTogZGFyayBibHVlLWdyZXkgcGFuZWxzLCBhbiBvcmFuZ2UtYnJvd24gZ3JpZCBvbiB0aGVtICovXG5mdW5jdGlvbiB3YWxsSW1hZ2Uoc2l6ZSkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZShzaXplLCBzaXplLCAzNCk7XG4gIGNvbnN0IGhhbGYgPSBzaXplIC8gMjtcbiAgY29uc3QgbGluZSA9IHNpemUgPj0gMzIgPyAyIDogMTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBzaXplOyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHNpemU7IHgrKykge1xuICAgICAgY29uc3QgbHggPSB4ICUgaGFsZjtcbiAgICAgIGNvbnN0IGx5ID0geSAlIGhhbGY7XG4gICAgICBjb25zdCBvblggPSBseCA8IGxpbmU7XG4gICAgICBjb25zdCBvblkgPSBseSA8IGxpbmU7XG4gICAgICBsZXQgYztcbiAgICAgIGlmIChvblggJiYgb25ZKSBjID0gOTU7IC8vIHRoZSBjcm9zc2luZ3NcbiAgICAgIGVsc2UgaWYgKG9uWCB8fCBvblkpIGMgPSA4NzsgLy8gdGhlIGdyaWRcbiAgICAgIGVsc2Uge1xuICAgICAgICBjID0gMzQgKyBzcGVja2xlKHgsIHksIDIzKTtcbiAgICAgICAgLy8gYSBmYWludCBpbm5lciBiZXZlbCwgb25lIHBpeGVsIHVuZGVyIHRoZSBncmlkLCBvbiB0aGUgbGFyZ2VyIHNpemVzXG4gICAgICAgIGlmIChzaXplID49IDMyICYmIChseCA9PT0gbGluZSB8fCBseSA9PT0gbGluZSkpIGMgPSAzODtcbiAgICAgIH1cbiAgICAgIGltYWdlLnNldCh4LCB5LCBjKTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGltYWdlO1xufVxuXG4vKipcbiAqIEEgdG9vbCB0ZXh0dXJlIGF0IG9uZSBzaXplOiBkaWFnb25hbCBzdHJpcGVzIG9mIGNvbG91ciBvbiBkYXJrIGJsdWUtZ3JleSwgc29cbiAqIGEgdG9vbCBicnVzaCBzdGFuZHMgb3V0IGluIGFuIGVkaXRvciAodGhlIGdhbWUgbmV2ZXIgZHJhd3Mgb25lKVxuICovXG5mdW5jdGlvbiBzdHJpcGVzSW1hZ2Uoc2l6ZSwgY29sb3VyKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKHNpemUsIHNpemUsIDM0KTtcbiAgY29uc3QgcGVyaW9kID0gc2l6ZSAvIDQ7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgc2l6ZTsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBzaXplOyB4KyspIHtcbiAgICAgIGNvbnN0IGQgPSAoeCArIHkpICUgcGVyaW9kO1xuICAgICAgbGV0IGMgPSAzNDtcbiAgICAgIGlmIChkIDwgcGVyaW9kIC8gMikgYyA9IGNvbG91cjsgLy8gdGhlIHN0cmlwZVxuICAgICAgZWxzZSBpZiAoZCA9PT0gcGVyaW9kIC8gMikgYyA9IDMzOyAvLyBpdHMgZGFyayBlZGdlXG4gICAgICBpbWFnZS5zZXQoeCwgeSwgYyk7XG4gICAgfVxuICB9XG4gIHJldHVybiBpbWFnZTtcbn1cblxuLyoqIEEgbGV2ZWwgZnJvbSAwIHRvIDEgYXMgYW4gaW5kZXggYmV0d2VlbiBmcm9tIGFuZCB0byAoZWl0aGVyIHdheSksIGRpdGhlcmVkICovXG5mdW5jdGlvbiBzaGFkZSh4LCB5LCBsZXZlbCwgZnJvbSwgdG8pIHtcbiAgY29uc3Qgc3RlcHMgPSBNYXRoLmFicyh0byAtIGZyb20pO1xuICBjb25zdCBhdCA9IE1hdGgubWluKE1hdGgubWF4KGxldmVsLCAwKSwgMSkgKiBzdGVwcztcbiAgY29uc3Qgd2hvbGUgPSBNYXRoLm1pbihNYXRoLmZsb29yKGF0KSwgc3RlcHMgLSAxKTtcbiAgY29uc3QgZGlyID0gdG8gPiBmcm9tID8gMSA6IC0xO1xuICBjb25zdCBsbyA9IGZyb20gKyB3aG9sZSAqIGRpcjtcbiAgcmV0dXJuIERpdGhlcih4LCB5LCBsbywgbG8gKyBkaXIsIE1hdGguZmxvb3IoKGF0IC0gd2hvbGUpICogMTYpKTtcbn1cblxuLyoqXG4gKiBTbW9vdGggbm9pc2UsIDAgdG8gMSwgYXQgcGl4ZWwgKHgsIHkpIG9mIGEgc3F1YXJlIG9mIHNpemUgcGl4ZWxzLCBmcm9tIGFcbiAqIGdyaWQgb2YgY2VsbHMgeCBjZWxscyBoYXNoZWQgdmFsdWVzIHRoYXQgd3JhcHMsIHNvIHRoZSBzcXVhcmUgdGlsZXNcbiAqL1xuZnVuY3Rpb24gbm9pc2UoeCwgeSwgc2l6ZSwgY2VsbHMsIHNlZWQpIHtcbiAgY29uc3QgZ3ggPSB4ICogY2VsbHMgLyBzaXplO1xuICBjb25zdCBneSA9IHkgKiBjZWxscyAvIHNpemU7XG4gIGNvbnN0IGl4ID0gTWF0aC5mbG9vcihneCk7XG4gIGNvbnN0IGl5ID0gTWF0aC5mbG9vcihneSk7XG4gIGNvbnN0IGZ4ID0gZ3ggLSBpeDtcbiAgY29uc3QgZnkgPSBneSAtIGl5O1xuICBjb25zdCBzeCA9IGZ4ICogZnggKiAoMyAtIDIgKiBmeCk7XG4gIGNvbnN0IHN5ID0gZnkgKiBmeSAqICgzIC0gMiAqIGZ5KTtcbiAgY29uc3QgYXQgPSAoY3gsIGN5KSA9PiBIYXNoMihjeCAlIGNlbGxzLCBjeSAlIGNlbGxzLCBzZWVkKSAlIDEwMjQgLyAxMDIzO1xuICBjb25zdCB0b3AgPSBhdChpeCwgaXkpICogKDEgLSBzeCkgKyBhdChpeCArIDEsIGl5KSAqIHN4O1xuICBjb25zdCBsb3cgPSBhdChpeCwgaXkgKyAxKSAqICgxIC0gc3gpICsgYXQoaXggKyAxLCBpeSArIDEpICogc3g7XG4gIHJldHVybiB0b3AgKiAoMSAtIHN5KSArIGxvdyAqIHN5O1xufVxuXG4vKiogVHdvIG9jdGF2ZXMgb2Ygbm9pc2UsIDAgdG8gMSAqL1xuZnVuY3Rpb24gY2xvdWRzKHgsIHksIHNpemUsIGNlbGxzLCBzZWVkKSB7XG4gIHJldHVybiBub2lzZSh4LCB5LCBzaXplLCBjZWxscywgc2VlZCkgKiAwLjY1ICtcbiAgICBub2lzZSh4LCB5LCBzaXplLCBjZWxscyAqIDIsIHNlZWQgKyAxKSAqIDAuMzU7XG59XG5cbi8qKiBCcmlnaHQsIHRoaW4sIHdhbmRlcmluZyBsaW5lcyB3aGVyZSBjbG91ZHMgY3Jvc3NlcyBpdHMgbWlkZGxlLCAwIHRvIDEgKi9cbmZ1bmN0aW9uIHZlaW5zKHgsIHksIHNpemUsIGNlbGxzLCBzZWVkKSB7XG4gIHJldHVybiAxIC0gTWF0aC5taW4oTWF0aC5hYnMoY2xvdWRzKHgsIHksIHNpemUsIGNlbGxzLCBzZWVkKSAtIDAuNSkgKiA1LCAxKTtcbn1cblxuLyoqIEEgc3F1YXJlIGltYWdlIHdob3NlIHBpeGVscyBwaWNrKHgsIHkpIGdpdmVzICovXG5mdW5jdGlvbiBwYWludChzaXplLCBwaWNrKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKHNpemUsIHNpemUsIDApO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IHNpemU7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgc2l6ZTsgeCsrKSBpbWFnZS5zZXQoeCwgeSwgcGljayh4LCB5KSk7XG4gIH1cbiAgcmV0dXJuIGltYWdlO1xufVxuXG4vKiogV2F0ZXI6IGRhcmsgYmx1ZSB1bmRlciBhIG5ldCBvZiBsaWdodGVyIGxpbmVzICovXG5mdW5jdGlvbiB3YXRlckltYWdlKHNpemUpIHtcbiAgcmV0dXJuIHBhaW50KHNpemUsICh4LCB5KSA9PiB7XG4gICAgY29uc3QgdiA9IHZlaW5zKHgsIHksIHNpemUsIDQsIDMxKTtcbiAgICByZXR1cm4gdiA+IDAuODUgPyA0MSA6IHNoYWRlKHgsIHksIHYsIDIyMSwgMjE2KTtcbiAgfSk7XG59XG5cbi8qKiBTbGltZTogb2xpdmUsIGluIHNvZnQgYmxvYnMgd2l0aCBhIHBhbGVyIHNjdW0gb24gc29tZSAqL1xuZnVuY3Rpb24gc2xpbWVJbWFnZShzaXplKSB7XG4gIHJldHVybiBwYWludChzaXplLCAoeCwgeSkgPT4ge1xuICAgIGNvbnN0IHYgPSBjbG91ZHMoeCwgeSwgc2l6ZSwgNSwgNDEpO1xuICAgIHJldHVybiB2ID4gMC43NCA/IDE3OCA6IHNoYWRlKHgsIHksICh2IC0gMC4yKSAqIDEuOCwgNTEsIDYyKTtcbiAgfSk7XG59XG5cbi8qKiBMYXZhOiBkYXJrIGNydXN0IHdpdGggZ2xvd2luZyBjcmFja3MsIGFsbCBmdWxsYnJpZ2h0ICovXG5mdW5jdGlvbiBsYXZhSW1hZ2Uoc2l6ZSkge1xuICByZXR1cm4gcGFpbnQoc2l6ZSwgKHgsIHkpID0+IHtcbiAgICBjb25zdCB2ID0gdmVpbnMoeCwgeSwgc2l6ZSwgNCwgNTMpO1xuICAgIHJldHVybiBzaGFkZSh4LCB5LCB2ICogdiAqIDAuOCArIG5vaXNlKHgsIHksIHNpemUsIDgsIDU0KSAqIDAuMiwgMjI1LCAyMzcpO1xuICB9KTtcbn1cblxuLyoqIFRlbGVwb3J0ZXI6IGEgcHVycGxlIGhhemUgd2l0aCBwYWxlIGJsdWUgc3BhcmtzICovXG5mdW5jdGlvbiB0ZWxlSW1hZ2Uoc2l6ZSkge1xuICByZXR1cm4gcGFpbnQoc2l6ZSwgKHgsIHkpID0+IHtcbiAgICBpZiAoSGFzaDIoeCwgeSwgNjEpICUgOTAgPT09IDApIHJldHVybiAyNDU7XG4gICAgcmV0dXJuIHNoYWRlKHgsIHksIHZlaW5zKHgsIHksIHNpemUsIDMsIDYyKSwgMTU3LCAxNDcpO1xuICB9KTtcbn1cblxuLyoqXG4gKiBUaGUgc2t5OiB0d28gc3F1YXJlcyBzaWRlIGJ5IHNpZGUsIGFzIHRoZSBlbmdpbmUgc2Nyb2xscyB0aGVtLiBPbiB0aGUgbGVmdFxuICogdGhlIG5lYXIgY2xvdWRzLCB3aGVyZSBpbmRleCAwIGlzIGNsZWFyOyBvbiB0aGUgcmlnaHQgdGhlIGZhciBza3ksIGEgZGFya1xuICogYmx1ZS1ncmV5IHdpdGggYSBmZXcgc3RhcnMuXG4gKi9cbmZ1bmN0aW9uIHNreUltYWdlKHNpemUpIHtcbiAgY29uc3QgaW1hZ2UgPSBuZXcgSW1hZ2Uoc2l6ZSAqIDIsIHNpemUsIDApO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IHNpemU7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgc2l6ZTsgeCsrKSB7XG4gICAgICBjb25zdCBuZWFyID0gY2xvdWRzKHgsIHksIHNpemUsIDQsIDcxKSAtIDAuNTtcbiAgICAgIGlmIChuZWFyID4gMCkgaW1hZ2Uuc2V0KHgsIHksIHNoYWRlKHgsIHksIG5lYXIgKiAzLCAzNSwgNDEpKTtcbiAgICAgIGNvbnN0IHN0YXIgPSBIYXNoMih4LCB5LCA3MikgJSAzMDAgPT09IDA7XG4gICAgICBjb25zdCBmYXIgPSBzaGFkZSh4LCB5LCBjbG91ZHMoeCwgeSwgc2l6ZSwgMywgNzMpLCAzMiwgMzYpO1xuICAgICAgaW1hZ2Uuc2V0KHNpemUgKyB4LCB5LCBzdGFyID8gNDQgOiBmYXIpO1xuICAgIH1cbiAgfVxuICByZXR1cm4gaW1hZ2U7XG59XG5cbi8qKlxuICogQSBib3ggd2l0aCBhIG9uZSBwaXhlbCBiZXZlbCwgaW4gNjR0aHMgb2YgdGhlIGltYWdlOiBsaWdodCBvbiBpdHMgdG9wIGFuZFxuICogbGVmdCwgZGFyayBvbiBpdHMgYm90dG9tIGFuZCByaWdodC4gU3dhcCB0aGUgdHdvIGZvciBhIHN1bmtlbiBvbmUuXG4gKi9cbmZ1bmN0aW9uIGJveChpbWFnZSwgbGVmdCwgdG9wLCByaWdodCwgYm90dG9tLCBmYWNlLCBsaWdodCwgZGFyaykge1xuICBjb25zdCBbeDAsIHkwLCB4MSwgeTFdID0gW2xlZnQsIHRvcCwgcmlnaHQsIGJvdHRvbV0ubWFwKChuKSA9PlxuICAgIE1hdGguZmxvb3IobiAqIGltYWdlLndpZHRoIC8gNjQpXG4gICk7XG4gIGlmICh4MSAtIHgwIDwgMykgeyAvLyBubyByb29tIGZvciBhIGJldmVsLCBpbiB0aGUgc21hbGxlc3QgbWlwc1xuICAgIGltYWdlLnJlY3QoeDAsIHkwLCB4MSwgeTEsIGZhY2UpO1xuICAgIHJldHVybjtcbiAgfVxuICBpbWFnZS5yZWN0KHgwLCB5MCwgeDEsIHkxLCBkYXJrKTtcbiAgaW1hZ2UucmVjdCh4MCwgeTAsIHgxIC0gMSwgeTEgLSAxLCBsaWdodCk7XG4gIGltYWdlLnJlY3QoeDAgKyAxLCB5MCArIDEsIHgxIC0gMSwgeTEgLSAxLCBmYWNlKTtcbn1cblxuLyoqIFRoZSBzZWNvbmQgd2FsbDogYnJvd24gYnJpY2tzLCBlYWNoIGNvdXJzZSBzZXQgaGFsZiBhIGJyaWNrIGFsb25nICovXG5mdW5jdGlvbiB3YWxsMkltYWdlKHNpemUpIHtcbiAgY29uc3QgY291cnNlID0gc2l6ZSAvIDQ7XG4gIGNvbnN0IGJyaWNrID0gc2l6ZSAvIDI7XG4gIHJldHVybiBwYWludChzaXplLCAoeCwgeSkgPT4ge1xuICAgIGNvbnN0IHJvdyA9IE1hdGguZmxvb3IoeSAvIGNvdXJzZSk7XG4gICAgY29uc3QgYWxvbmcgPSAoeCArIChyb3cgJSAyKSAqIChicmljayAvIDIpKSAlIHNpemU7XG4gICAgY29uc3QgbHggPSBhbG9uZyAlIGJyaWNrO1xuICAgIGNvbnN0IGx5ID0geSAlIGNvdXJzZTtcbiAgICBpZiAobHggPT09IDAgfHwgbHkgPT09IDApIHJldHVybiAxMTM7IC8vIHRoZSBtb3J0YXJcbiAgICBpZiAoc2l6ZSA+PSAzMiAmJiAobHggPT09IDEgfHwgbHkgPT09IDEpKSByZXR1cm4gMTE4OyAvLyB0aGUgbGl0IGVkZ2VcbiAgICBjb25zdCB0b25lID0gSGFzaDIoTWF0aC5mbG9vcihhbG9uZyAvIGJyaWNrKSwgcm93LCA4MSkgJSAyO1xuICAgIHJldHVybiAxMTUgKyB0b25lICsgc3BlY2tsZSh4LCB5LCA4Mik7XG4gIH0pO1xufVxuXG4vKiogVGhlIHNlY29uZCBmbG9vcjogc21hbGwgYnJvd24gdGlsZXMgaW4gdHdvIHNoYWRlcywgbGlrZSBhIGNoZXNzYm9hcmQgKi9cbmZ1bmN0aW9uIGZsb29yMkltYWdlKHNpemUpIHtcbiAgY29uc3QgdGlsZSA9IHNpemUgLyA0O1xuICByZXR1cm4gcGFpbnQoc2l6ZSwgKHgsIHkpID0+IHtcbiAgICBpZiAoeCAlIHRpbGUgPT09IDAgfHwgeSAlIHRpbGUgPT09IDApIHJldHVybiAxMTM7XG4gICAgY29uc3Qgb2RkID0gKE1hdGguZmxvb3IoeCAvIHRpbGUpICsgTWF0aC5mbG9vcih5IC8gdGlsZSkpICUgMjtcbiAgICByZXR1cm4gKG9kZCA9PT0gMSA/IDExOCA6IDExNSkgKyBzcGVja2xlKHgsIHksIDgzKTtcbiAgfSk7XG59XG5cbi8qKiBHcmV5IG1ldGFsIGZvciBsaWZ0cyBhbmQgdHJpbXM6IGEgc3RyZWFrZWQgcGxhdGUgd2l0aCBhIHJpdmV0IHBlciBjb3JuZXIgKi9cbmZ1bmN0aW9uIG1ldGFsSW1hZ2Uoc2l6ZSkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZShzaXplLCBzaXplLCA1KTtcbiAgYm94KGltYWdlLCAwLCAwLCA2NCwgNjQsIDUsIDgsIDIpO1xuICBmb3IgKGxldCB5ID0gMTsgeSA8IHNpemUgLSAxOyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMTsgeCA8IHNpemUgLSAxOyB4KyspIHtcbiAgICAgIGltYWdlLnNldCh4LCB5LCA1ICsgSGFzaDIoeCA+PiAzLCB5LCA5MSkgJSAyKTtcbiAgICB9XG4gIH1cbiAgaWYgKHNpemUgPj0gMzIpIHtcbiAgICBmb3IgKGNvbnN0IHggb2YgWzYsIDU0XSkge1xuICAgICAgZm9yIChjb25zdCB5IG9mIFs2LCA1NF0pIGJveChpbWFnZSwgeCwgeSwgeCArIDQsIHkgKyA0LCA5LCAxMSwgMik7XG4gICAgfVxuICB9XG4gIHJldHVybiBpbWFnZTtcbn1cblxuLyoqIEEgZG9vcjogYSBsaWdodCBibHVlLWdyZXkgc2xhYiwgdHdvIHN1bmtlbiBwYW5lbHMsIGFuIG9yYW5nZSBiYW5kIGJldHdlZW4gKi9cbmZ1bmN0aW9uIGRvb3JJbWFnZShzaXplKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKHNpemUsIHNpemUsIDM5KTtcbiAgYm94KGltYWdlLCAwLCAwLCA2NCwgNjQsIDM5LCA0MywgMzMpO1xuICBib3goaW1hZ2UsIDgsIDYsIDU2LCAyNCwgMzYsIDMzLCA0Mik7XG4gIGJveChpbWFnZSwgOCwgNDAsIDU2LCA1OCwgMzYsIDMzLCA0Mik7XG4gIGNvbnN0IGJhbmQgPSBNYXRoLmZsb29yKHNpemUgKiAyOCAvIDY0KTtcbiAgZm9yIChsZXQgeSA9IGJhbmQ7IHkgPCBiYW5kICsgc2l6ZSAvIDg7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAxOyB4IDwgc2l6ZSAtIDE7IHgrKykge1xuICAgICAgaW1hZ2Uuc2V0KHgsIHksICh4ICsgeSkgJSAoc2l6ZSAvIDQpIDwgc2l6ZSAvIDggPyA5MyA6IDMzKTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIGltYWdlO1xufVxuXG4vKiogQSBidXR0b246IGFuIG9yYW5nZSBzcXVhcmUgcmFpc2VkIGZyb20gYSBtZXRhbCBwbGF0ZSAqL1xuZnVuY3Rpb24gYnV0dG9uSW1hZ2Uoc2l6ZSkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZShzaXplLCBzaXplLCA1KTtcbiAgYm94KGltYWdlLCAwLCAwLCA2NCwgNjQsIDUsIDgsIDIpO1xuICBib3goaW1hZ2UsIDE0LCAxNCwgNTAsIDUwLCA5MywgOTUsIDg1KTtcbiAgcmV0dXJuIGltYWdlO1xufVxuXG4vKiogVGhlIHNhbWUgYnV0dG9uIHByZXNzZWQ6IHN1bmtlbiwgYW5kIGxpdCBwYWxlIGJsdWUgKi9cbmZ1bmN0aW9uIGJ1dHRvblByZXNzZWRJbWFnZShzaXplKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKHNpemUsIHNpemUsIDUpO1xuICBib3goaW1hZ2UsIDAsIDAsIDY0LCA2NCwgNSwgOCwgMik7XG4gIGJveChpbWFnZSwgMTQsIDE0LCA1MCwgNTAsIDI0NCwgMiwgOCk7XG4gIHJldHVybiBpbWFnZTtcbn1cblxuLyoqIEEgbGlnaHQgcGFuZWw6IHR3byBwYWxlIHR1YmVzIHRoYXQgZ2xvdyBpbiB0aGUgZGFyaywgaW4gYSBibHVlLWdyZXkgZnJhbWUgKi9cbmZ1bmN0aW9uIGxpZ2h0SW1hZ2Uoc2l6ZSkge1xuICBjb25zdCBpbWFnZSA9IG5ldyBJbWFnZShzaXplLCBzaXplLCAzNyk7XG4gIGJveChpbWFnZSwgMCwgMCwgNjQsIDY0LCAzNywgNDEsIDMzKTtcbiAgZm9yIChjb25zdCB0b3Agb2YgWzgsIDM2XSkge1xuICAgIGJveChpbWFnZSwgOCwgdG9wLCA1NiwgdG9wICsgMjAsIDI0NSwgMjQ0LCAyNDQpO1xuICAgIGlmIChzaXplID49IDMyKSBib3goaW1hZ2UsIDEyLCB0b3AgKyA2LCA1MiwgdG9wICsgMTQsIDI1NCwgMjQ2LCAyNDYpO1xuICB9XG4gIHJldHVybiBpbWFnZTtcbn1cblxuLyoqIFRoZSBzaWduIGZvciBhIHRyaWdnZXJfaW52aXRlOiBhIHBlcnNvbiwgYW5kIGFuIG9yYW5nZSBwbHVzICovXG5mdW5jdGlvbiBpbnZpdGVJbWFnZShzaXplKSB7XG4gIGNvbnN0IGltYWdlID0gbmV3IEltYWdlKHNpemUsIHNpemUsIDM2KTtcbiAgYm94KGltYWdlLCAwLCAwLCA2NCwgNjQsIDM2LCA0MywgMzMpO1xuICBib3goaW1hZ2UsIDE0LCAxMiwgMjYsIDI0LCA0MywgNDYsIDM5KTsgLy8gdGhlIGhlYWRcbiAgYm94KGltYWdlLCA4LCAyOCwgMzIsIDU0LCA0MywgNDYsIDM5KTsgLy8gYW5kIHNob3VsZGVyc1xuICBpbWFnZS5yZWN0KC4uLlszNiwgMzAsIDU4LCAzNl0ubWFwKChuKSA9PiBNYXRoLmZsb29yKG4gKiBzaXplIC8gNjQpKSwgOTMpO1xuICBpbWFnZS5yZWN0KC4uLls0NCwgMjIsIDUwLCA0NF0ubWFwKChuKSA9PiBNYXRoLmZsb29yKG4gKiBzaXplIC8gNjQpKSwgOTMpO1xuICByZXR1cm4gaW1hZ2U7XG59XG5cbi8qKiBUaGUgcGl4ZWxzIG9mIG9uZSB0ZXh0dXJlOiBpdHMgZm91ciBtaXAgbGV2ZWxzLCBvbmUgYWZ0ZXIgdGhlIG90aGVyICovXG5mdW5jdGlvbiBidWlsZChuYW1lLCBkcmF3LCBoZWlnaHQgPSBNQVBURVhfU0laRSkge1xuICBjb25zdCBtaXBzID0gW107XG4gIGZvciAobGV0IGxldmVsID0gMDsgbGV2ZWwgPCBNQVBURVhfTUlQTEVWRUxTOyBsZXZlbCsrKSB7XG4gICAgbWlwcy5wdXNoKGRyYXcoaGVpZ2h0ID4+IGxldmVsKSk7XG4gIH1cbiAgY29uc3QgcGl4ZWxzID0gbmV3IFVpbnQ4QXJyYXkoXG4gICAgbWlwcy5yZWR1Y2UoKG4sIGltYWdlKSA9PiBuICsgaW1hZ2UuZGF0YS5sZW5ndGgsIDApLFxuICApO1xuICBsZXQgb2ZzID0gMDtcbiAgZm9yIChjb25zdCBpbWFnZSBvZiBtaXBzKSB7XG4gICAgcGl4ZWxzLnNldChpbWFnZS5kYXRhLCBvZnMpO1xuICAgIG9mcyArPSBpbWFnZS5kYXRhLmxlbmd0aDtcbiAgfVxuICByZXR1cm4ge1xuICAgIG5hbWU6IG5hbWUsXG4gICAgd2lkdGg6IG1pcHNbMF0ud2lkdGgsXG4gICAgaGVpZ2h0OiBtaXBzWzBdLmhlaWdodCxcbiAgICBmbGFnczogMCxcbiAgICBwaXhlbHM6IHBpeGVscyxcbiAgICBtaXBzOiBtaXBzLFxuICB9O1xufVxuXG4vKiogVGhlIGZsb29yIHRleHR1cmU6IHsgbmFtZSwgd2lkdGgsIGhlaWdodCwgZmxhZ3MsIHBpeGVscywgbWlwczogWyBJbWFnZSBdIH0gKi9cbmV4cG9ydCBmdW5jdGlvbiBNYXB0ZXhfRmxvb3IoKSB7XG4gIHJldHVybiBidWlsZChNQVBURVhfRkxPT1IsIGZsb29ySW1hZ2UpO1xufVxuXG4vKiogVGhlIHdhbGwgZ3JpZCB0ZXh0dXJlLCBpbiB0aGUgc2FtZSBzaGFwZSAqL1xuZXhwb3J0IGZ1bmN0aW9uIE1hcHRleF9XYWxsKCkge1xuICByZXR1cm4gYnVpbGQoTUFQVEVYX1dBTEwsIHdhbGxJbWFnZSk7XG59XG5cbi8qKlxuICogRXZlcnkgdGV4dHVyZSwgaW4gdGhlIHNhbWUgc2hhcGUuIFRoZSBsaXF1aWRzIGFyZSA2NHg2NCBiZWNhdXNlIHRoZSBlbmdpbmVcbiAqIHJlcGVhdHMgdGhlbSBldmVyeSA2NCB1bml0cyB3aGF0ZXZlciB0aGVpciBzaXplLiBUaGUgdG9vbCB0ZXh0dXJlcyBoYXZlIGlkJ3NcbiAqIG5hbWVzLCBzbyBtYXBzIG1hZGUgZm9yIFF1YWtlJ3MgdG9vbHMgZmluZCB0aGVtOiBxYnNwIGRyb3BzIHRoZSBmYWNlcyB0aGF0XG4gKiBoYXZlIHNraXAgb3IgY2xpcCwgYW5kIHRoZSBnYW1lIGhpZGVzIGEgdHJpZ2dlci5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIE1hcHRleF9BbGwoKSB7XG4gIHJldHVybiBbXG4gICAgTWFwdGV4X0Zsb29yKCksXG4gICAgYnVpbGQoXCJpY2Fyb19mbG9vcjJcIiwgZmxvb3IySW1hZ2UpLFxuICAgIE1hcHRleF9XYWxsKCksXG4gICAgYnVpbGQoXCJpY2Fyb193YWxsMlwiLCB3YWxsMkltYWdlKSxcbiAgICBidWlsZChcImljYXJvX21ldGFsXCIsIG1ldGFsSW1hZ2UpLFxuICAgIGJ1aWxkKFwiaWNhcm9fZG9vclwiLCBkb29ySW1hZ2UpLFxuICAgIGJ1aWxkKFwiaWNhcm9fbGlnaHRcIiwgbGlnaHRJbWFnZSksXG4gICAgYnVpbGQoXCJpY2Fyb19pbnZpdGVcIiwgaW52aXRlSW1hZ2UpLFxuICAgIC8vIGEgYnV0dG9uJ3MgdHdvIGxvb2tzOiB0aGUgZW5naW5lIHNob3dzICthIHdoaWxlIGl0cyBmcmFtZSBpcyAxXG4gICAgYnVpbGQoXCIrMGljYXJvX2J1dHRvblwiLCBidXR0b25JbWFnZSwgMzIpLFxuICAgIGJ1aWxkKFwiK2FpY2Fyb19idXR0b25cIiwgYnV0dG9uUHJlc3NlZEltYWdlLCAzMiksXG4gICAgYnVpbGQoXCIqd2F0ZXJcIiwgd2F0ZXJJbWFnZSksXG4gICAgYnVpbGQoXCIqc2xpbWVcIiwgc2xpbWVJbWFnZSksXG4gICAgYnVpbGQoXCIqbGF2YVwiLCBsYXZhSW1hZ2UpLFxuICAgIGJ1aWxkKFwiKnRlbGVcIiwgdGVsZUltYWdlKSxcbiAgICBidWlsZChcInNreV9pY2Fyb1wiLCBza3lJbWFnZSwgMTI4KSxcbiAgICBidWlsZChcInRyaWdnZXJcIiwgKHNpemUpID0+IHN0cmlwZXNJbWFnZShzaXplLCA4NykpLCAvLyBvcmFuZ2UtYnJvd25cbiAgICBidWlsZChcInNraXBcIiwgKHNpemUpID0+IHN0cmlwZXNJbWFnZShzaXplLCA0MikpLCAvLyBsaWdodCBibHVlLWdyZXlcbiAgICBidWlsZChcImNsaXBcIiwgKHNpemUpID0+IHN0cmlwZXNJbWFnZShzaXplLCA3NCkpLCAvLyByZWRcbiAgXTtcbn1cbiIsIi8vIFN5bnRoZXRpYyBCU1AyOSwgQlNQMiBhbmQgMlBTQiBtYXBzIGZvciB0ZXN0cy4gQ29tbWVyY2lhbCBtYXAgZGF0YSBtdXN0IG5ldmVyIGJlXG4vLyBjb21taXR0ZWQsIHNvIHRlc3RzIGJ1aWxkIHdoYXQgdGhleSBuZWVkIGZyb20gYSBkZXNjcmlwdGlvbi5cblxuaW1wb3J0ICogYXMgYnNwZmlsZSBmcm9tIFwiLi4vLi4vc3JjL3NpbS9tb2RlbC9ic3BmaWxlLnRzXCI7XG5pbXBvcnQgeyBNSVBURVhfQk9EWV9CWVRFUywgTWlwdGV4X1dyaXRlIH0gZnJvbSBcIi4vd2FkLmpzXCI7XG5cbi8vIFN5bnRoZXRpYyBCU1AgYnVpbGRlcjogb25lIGRlc2NyaXB0aW9uLCB3cml0dGVuIGFzIEJTUDI5LCBCU1AyIG9yIDJQU0IuXG4vLyBic3B4LCBpZiBnaXZlbiwgaXMgWyBbIG5hbWUsIFVpbnQ4QXJyYXkgXSBdOiBhIEJTUFggbHVtcCB0YWJsZSBhbmQgaXRzXG4vLyBsdW1wcywgYXBwZW5kZWQgYWZ0ZXIgdGhlIHN0YW5kYXJkIGx1bXBzIGFzIGVyaWN3LXRvb2xzIHdyaXRlcyB0aGVtLlxuXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRCc3AodmVyc2lvbiwgbHVtcHMsIGJzcHggPSBbXSkge1xuICBjb25zdCBoZWFkZXIgPSA0ICsgYnNwZmlsZS5IRUFERVJfTFVNUFMgKiA4O1xuICBsZXQgc2l6ZSA9IGhlYWRlcjtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBic3BmaWxlLkhFQURFUl9MVU1QUzsgaSsrKSB7XG4gICAgc2l6ZSArPSAobHVtcHNbaV0gIT09IHVuZGVmaW5lZCkgPyAobHVtcHNbaV0ubGVuZ3RoICsgMykgJiB+MyA6IDA7XG4gIH1cbiAgY29uc3QgYnNweG9mcyA9IHNpemU7XG4gIGlmIChic3B4Lmxlbmd0aCA+IDApIHtcbiAgICBzaXplICs9IDggKyAzMiAqIGJzcHgubGVuZ3RoO1xuICAgIGZvciAoY29uc3QgWywgZGF0YV0gb2YgYnNweCkgc2l6ZSArPSAoZGF0YS5sZW5ndGggKyAzKSAmIH4zO1xuICB9XG5cbiAgY29uc3QgYnl0ZXMgPSBuZXcgVWludDhBcnJheShzaXplKTtcbiAgY29uc3QgdmlldyA9IG5ldyBEYXRhVmlldyhieXRlcy5idWZmZXIpO1xuICB2aWV3LnNldEludDMyKDAsIHZlcnNpb24sIHRydWUpO1xuXG4gIGxldCBvZnMgPSBoZWFkZXI7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgYnNwZmlsZS5IRUFERVJfTFVNUFM7IGkrKykge1xuICAgIGNvbnN0IGx1bXAgPSBsdW1wc1tpXTtcbiAgICBjb25zdCBsZW4gPSBsdW1wICE9PSB1bmRlZmluZWQgPyBsdW1wLmxlbmd0aCA6IDA7XG4gICAgdmlldy5zZXRJbnQzMig0ICsgaSAqIDgsIGxlbiA+IDAgPyBvZnMgOiAwLCB0cnVlKTtcbiAgICB2aWV3LnNldEludDMyKDQgKyBpICogOCArIDQsIGxlbiwgdHJ1ZSk7XG4gICAgaWYgKGxlbiA+IDApIHtcbiAgICAgIGJ5dGVzLnNldChsdW1wLCBvZnMpO1xuICAgICAgb2ZzICs9IChsZW4gKyAzKSAmIH4zO1xuICAgIH1cbiAgfVxuXG4gIGlmIChic3B4Lmxlbmd0aCA+IDApIHtcbiAgICBieXRlcy5zZXQobmV3IFRleHRFbmNvZGVyKCkuZW5jb2RlKFwiQlNQWFwiKSwgYnNweG9mcyk7XG4gICAgdmlldy5zZXRJbnQzMihic3B4b2ZzICsgNCwgYnNweC5sZW5ndGgsIHRydWUpO1xuICAgIG9mcyA9IGJzcHhvZnMgKyA4ICsgMzIgKiBic3B4Lmxlbmd0aDtcbiAgICBic3B4LmZvckVhY2goKFtuYW1lLCBkYXRhXSwgaSkgPT4ge1xuICAgICAgY29uc3QgZSA9IGJzcHhvZnMgKyA4ICsgaSAqIDMyO1xuICAgICAgYnl0ZXMuc2V0KG5ldyBUZXh0RW5jb2RlcigpLmVuY29kZShuYW1lKSwgZSk7XG4gICAgICB2aWV3LnNldEludDMyKGUgKyAyNCwgb2ZzLCB0cnVlKTtcbiAgICAgIHZpZXcuc2V0SW50MzIoZSArIDI4LCBkYXRhLmxlbmd0aCwgdHJ1ZSk7XG4gICAgICBieXRlcy5zZXQoZGF0YSwgb2ZzKTtcbiAgICAgIG9mcyArPSAoZGF0YS5sZW5ndGggKyAzKSAmIH4zO1xuICAgIH0pO1xuICB9XG5cbiAgcmV0dXJuIGJ5dGVzO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbHVtcChjb3VudCwgc2l6ZSwgZmlsbCkge1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheShjb3VudCAqIHNpemUpO1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KG91dC5idWZmZXIpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGNvdW50OyBpKyspIHtcbiAgICBmaWxsKHZpZXcsIGkgKiBzaXplLCBpKTtcbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG4vLyBMZWFmIGFuZCBub2RlIGNoaWxkcmVuIGFyZSBnaXZlbiBhcyBzaWduZWQgdmFsdWVzOiA+PSAwIGlzIGEgbm9kZSxcbi8vIC0xIC0gbiBpcyBsZWFmIG4uIENsaXBub2RlIGNoaWxkcmVuOiA+PSAwIGlzIGEgY2xpcG5vZGUsIDwgMCBjb250ZW50cy5cbi8vIG1hcC50ZXh0dXJlcywgaWYgZ2l2ZW4sIGlzIFsgeyBuYW1lLCBmbGFncywgb2Zmc2V0IH0gXTogdGV4aW5mbyBpIHVzZXNcbi8vIG1pcHRleCBpLCB3aXRoIGZsYWdzIGFuZCB0aGUgWyBzLCB0IF0gb2Zmc2V0IGlmIGdpdmVuOyB0aGUgbWlwdGV4ZXMgYXJlXG4vLyAxNngxNiBoZWFkZXJzIHdpdGhvdXQgcGl4ZWxzLlxuLy9cbi8vIG1hcDoge1xuLy8gICBwbGFuZXM6IGNvdW50LCB2ZXJ0ZXhlczogWyBbIHgsIHksIHogXSBdLCBlZGdlczogWyBbIHYwLCB2MSBdIF0sXG4vLyAgIHN1cmZlZGdlczogWyBpbnQgXSwgdGV4aW5mbzogY291bnQsXG4vLyAgIGZhY2VzOiBbIHsgcGxhbmVudW0sIHNpZGUsIGZpcnN0ZWRnZSwgbnVtZWRnZXMsIHRleGluZm8sIHN0eWxlcywgbGlnaHRvZnMgfSBdLFxuLy8gICBtYXJrc3VyZmFjZXM6IFsgaW50IF0sXG4vLyAgIGxlYWZzOiBbIHsgY29udGVudHMsIG1pbnMsIG1heHMsIGZpcnN0bWFyaywgbnVtbWFyaywgYW1iaWVudCB9IF0sXG4vLyAgIG5vZGVzOiBbIHsgcGxhbmVudW0sIGNoaWxkcmVuLCBtaW5zLCBtYXhzLCBmaXJzdGZhY2UsIG51bWZhY2VzIH0gXSxcbi8vICAgY2xpcG5vZGVzOiBbIFsgcGxhbmVudW0sIGNoaWxkMCwgY2hpbGQxIF0gXSwgdmlzbGVhZnMsXG4vLyAgIGxpZ2h0aW5nOiBVaW50OEFycmF5IChvcHRpb25hbCksXG4vLyAgIGJzcHg6IFsgWyBuYW1lLCBVaW50OEFycmF5IF0gXSAob3B0aW9uYWwpXG4vLyB9XG4vLyBPcHRpb25hbCBmaWVsZHMgZm9yIGEgbWFwIHRoYXQgaXMgbW9yZSB0aGFuIGEgdGVzdCBmaXh0dXJlIChyb29tLmpzKTpcbi8vICAgcGxhbmVzOiBbIHsgbm9ybWFsOiBbIHgsIHksIHogXSwgZGlzdCwgdHlwZSB9IF0gaW5zdGVhZCBvZiBhIGNvdW50ICh0aGVcbi8vICAgICBjb3VudCdzIHBsYW5lcyBhcmUgYXhpYWwgd2l0aCBkaXN0IGkgKiA4KSxcbi8vICAgdGV4aW5mb3M6IFsgeyB2ZWNzOiBbIFsgc3gsIHN5LCBzeiwgc28gXSwgWyB0eCwgdHksIHR6LCB0byBdIF0sIG1pcHRleCxcbi8vICAgICBmbGFncyB9IF0gaW5zdGVhZCBvZiB0aGUgdGV4aW5mbyBjb3VudCAod2hvc2UgdmVjcyBhcmUgcyA9IHgsIHQgPSB5KSxcbi8vICAgdGV4dHVyZXNbaV0ud2lkdGgsIGhlaWdodCBhbmQgcGl4ZWxzOiB0aGUgbWlwdGV4J3MgZm91ciBtaXAgbGV2ZWxzLCBvbmVcbi8vICAgICBhZnRlciB0aGUgb3RoZXIgKHdpZHRoICogaGVpZ2h0ICogODUgLyA2NCBieXRlcyksIGluc3RlYWQgb2YgYSBoZWFkZXJcbi8vICAgICBvbmx5LFxuLy8gICBlbnRpdGllczogdGhlIGVudGl0aWVzIGx1bXAncyB0ZXh0LFxuLy8gICBtb2RlbHM6IFsgeyBtaW5zLCBtYXhzLCBvcmlnaW4sIGhlYWRub2RlOiBbIDQgXSwgdmlzbGVhZnMsIGZpcnN0ZmFjZSxcbi8vICAgICBudW1mYWNlcyB9IF0gaW5zdGVhZCBvZiB0aGUgb25lIDEyOCB1bml0IG1vZGVsLlxuLy8gYnNwMjogZmFsc2UgZm9yIEJTUDI5LCB0cnVlIGZvciBCU1AyLCBcIjJwc2JcIiBmb3IgUk1RJ3MgMlBTQiAoQlNQMiB3aXRoXG4vLyBzaG9ydCBub2RlIGFuZCBsZWFmIGJvdW5kcylcbmV4cG9ydCBmdW5jdGlvbiB3cml0ZU1hcChic3AyLCBtYXApIHtcbiAgY29uc3Qgd2lkZSA9IGJzcDIgIT09IGZhbHNlOyAvLyBCU1AyIGluZGV4IHdpZHRoc1xuICBjb25zdCBzaG9ydEJvdW5kcyA9IGJzcDIgPT09IFwiMnBzYlwiOyAvLyAyUFNCJ3Mgbm9kZSBhbmQgbGVhZiBib3VuZHNcbiAgY29uc3QgTCA9IFtdO1xuICBjb25zdCBwbGFuZUxpc3QgPSBBcnJheS5pc0FycmF5KG1hcC5wbGFuZXMpID8gbWFwLnBsYW5lcyA6IG51bGw7XG4gIExbYnNwZmlsZS5MVU1QX1BMQU5FU10gPSBsdW1wKFxuICAgIHBsYW5lTGlzdCAhPT0gbnVsbCA/IHBsYW5lTGlzdC5sZW5ndGggOiBtYXAucGxhbmVzLFxuICAgIDIwLFxuICAgICh2LCBvLCBpKSA9PiB7XG4gICAgICBpZiAocGxhbmVMaXN0ICE9PSBudWxsKSB7XG4gICAgICAgIGNvbnN0IHAgPSBwbGFuZUxpc3RbaV07XG4gICAgICAgIGZvciAobGV0IGogPSAwOyBqIDwgMzsgaisrKSB2LnNldEZsb2F0MzIobyArIGogKiA0LCBwLm5vcm1hbFtqXSwgdHJ1ZSk7XG4gICAgICAgIHYuc2V0RmxvYXQzMihvICsgMTIsIHAuZGlzdCwgdHJ1ZSk7XG4gICAgICAgIHYuc2V0SW50MzIobyArIDE2LCBwLnR5cGUsIHRydWUpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICB2LnNldEZsb2F0MzIobyArIChpICUgMykgKiA0LCAxLCB0cnVlKTsgLy8gYXhpYWwgbm9ybWFsXG4gICAgICB2LnNldEZsb2F0MzIobyArIDEyLCBpICogOCwgdHJ1ZSk7IC8vIGRpc3RcbiAgICAgIHYuc2V0SW50MzIobyArIDE2LCBpICUgMywgdHJ1ZSk7IC8vIFBMQU5FX1gvWS9aXG4gICAgfSxcbiAgKTtcbiAgTFtic3BmaWxlLkxVTVBfVkVSVEVYRVNdID0gbHVtcChtYXAudmVydGV4ZXMubGVuZ3RoLCAxMiwgKHYsIG8sIGkpID0+IHtcbiAgICBmb3IgKGxldCBqID0gMDsgaiA8IDM7IGorKykge1xuICAgICAgdi5zZXRGbG9hdDMyKG8gKyBqICogNCwgbWFwLnZlcnRleGVzW2ldW2pdLCB0cnVlKTtcbiAgICB9XG4gIH0pO1xuICBMW2JzcGZpbGUuTFVNUF9FREdFU10gPSBsdW1wKG1hcC5lZGdlcy5sZW5ndGgsIHdpZGUgPyA4IDogNCwgKHYsIG8sIGkpID0+IHtcbiAgICBpZiAod2lkZSkge1xuICAgICAgdi5zZXRVaW50MzIobywgbWFwLmVkZ2VzW2ldWzBdLCB0cnVlKTtcbiAgICAgIHYuc2V0VWludDMyKG8gKyA0LCBtYXAuZWRnZXNbaV1bMV0sIHRydWUpO1xuICAgIH0gZWxzZSB7XG4gICAgICB2LnNldFVpbnQxNihvLCBtYXAuZWRnZXNbaV1bMF0sIHRydWUpO1xuICAgICAgdi5zZXRVaW50MTYobyArIDIsIG1hcC5lZGdlc1tpXVsxXSwgdHJ1ZSk7XG4gICAgfVxuICB9KTtcbiAgTFtic3BmaWxlLkxVTVBfU1VSRkVER0VTXSA9IGx1bXAoXG4gICAgbWFwLnN1cmZlZGdlcy5sZW5ndGgsXG4gICAgNCxcbiAgICAodiwgbywgaSkgPT4gdi5zZXRJbnQzMihvLCBtYXAuc3VyZmVkZ2VzW2ldLCB0cnVlKSxcbiAgKTtcbiAgY29uc3QgdGV4aW5mb0xpc3QgPSBtYXAudGV4aW5mb3MgIT09IHVuZGVmaW5lZCA/IG1hcC50ZXhpbmZvcyA6IG51bGw7XG4gIExbYnNwZmlsZS5MVU1QX1RFWElORk9dID0gbHVtcChcbiAgICB0ZXhpbmZvTGlzdCAhPT0gbnVsbCA/IHRleGluZm9MaXN0Lmxlbmd0aCA6IG1hcC50ZXhpbmZvLFxuICAgIDQwLFxuICAgICh2LCBvLCBpKSA9PiB7XG4gICAgICBpZiAodGV4aW5mb0xpc3QgIT09IG51bGwpIHtcbiAgICAgICAgY29uc3QgdCA9IHRleGluZm9MaXN0W2ldO1xuICAgICAgICBmb3IgKGxldCBqID0gMDsgaiA8IDQ7IGorKykge1xuICAgICAgICAgIHYuc2V0RmxvYXQzMihvICsgaiAqIDQsIHQudmVjc1swXVtqXSwgdHJ1ZSk7XG4gICAgICAgICAgdi5zZXRGbG9hdDMyKG8gKyAxNiArIGogKiA0LCB0LnZlY3NbMV1bal0sIHRydWUpO1xuICAgICAgICB9XG4gICAgICAgIHYuc2V0SW50MzIobyArIDMyLCB0Lm1pcHRleCwgdHJ1ZSk7XG4gICAgICAgIHYuc2V0SW50MzIobyArIDM2LCB0LmZsYWdzLCB0cnVlKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgdi5zZXRGbG9hdDMyKG8sIDEsIHRydWUpOyAvLyBzID0geFxuICAgICAgdi5zZXRGbG9hdDMyKG8gKyAxNiArIDQsIDEsIHRydWUpOyAvLyB0ID0geVxuICAgICAgaWYgKG1hcC50ZXh0dXJlcyAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIGNvbnN0IHQgPSBtYXAudGV4dHVyZXNbaV07XG4gICAgICAgIGlmICh0Lm9mZnNldCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgICAgdi5zZXRGbG9hdDMyKG8gKyAxMiwgdC5vZmZzZXRbMF0sIHRydWUpO1xuICAgICAgICAgIHYuc2V0RmxvYXQzMihvICsgMjgsIHQub2Zmc2V0WzFdLCB0cnVlKTtcbiAgICAgICAgfVxuICAgICAgICB2LnNldEludDMyKG8gKyAzMiwgaSwgdHJ1ZSk7IC8vIG1pcHRleFxuICAgICAgICB2LnNldEludDMyKG8gKyAzNiwgdC5mbGFncywgdHJ1ZSk7XG4gICAgICB9XG4gICAgfSxcbiAgKTtcbiAgaWYgKG1hcC50ZXh0dXJlcyAhPT0gdW5kZWZpbmVkKSB7XG4gICAgY29uc3QgbiA9IG1hcC50ZXh0dXJlcy5sZW5ndGg7XG4gICAgbGV0IHNpemUgPSA0ICsgbiAqIDQ7XG4gICAgZm9yIChjb25zdCB0IG9mIG1hcC50ZXh0dXJlcykge1xuICAgICAgc2l6ZSArPSA0MCArICh0LnBpeGVscyAhPT0gdW5kZWZpbmVkID8gdC5waXhlbHMubGVuZ3RoIDogMCk7XG4gICAgfVxuICAgIGNvbnN0IHRleHR1cmVzID0gbmV3IFVpbnQ4QXJyYXkoc2l6ZSk7XG4gICAgY29uc3QgdiA9IG5ldyBEYXRhVmlldyh0ZXh0dXJlcy5idWZmZXIpO1xuICAgIHYuc2V0SW50MzIoMCwgbiwgdHJ1ZSk7XG4gICAgbGV0IG8gPSA0ICsgbiAqIDQ7XG4gICAgbWFwLnRleHR1cmVzLmZvckVhY2goKHQsIGkpID0+IHtcbiAgICAgIHYuc2V0SW50MzIoNCArIGkgKiA0LCBvLCB0cnVlKTtcbiAgICAgIGlmICh0LnBpeGVscyA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIHRleHR1cmVzLnNldChuZXcgVGV4dEVuY29kZXIoKS5lbmNvZGUodC5uYW1lKSwgbyk7XG4gICAgICAgIHYuc2V0VWludDMyKG8gKyAxNiwgMTYsIHRydWUpO1xuICAgICAgICB2LnNldFVpbnQzMihvICsgMjAsIDE2LCB0cnVlKTtcbiAgICAgICAgbyArPSBNSVBURVhfQk9EWV9CWVRFUztcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgTWlwdGV4X1dyaXRlKHRleHR1cmVzLCBvLCB0Lm5hbWUsIHQud2lkdGgsIHQuaGVpZ2h0LCB0LnBpeGVscyk7XG4gICAgICBvICs9IE1JUFRFWF9CT0RZX0JZVEVTICsgdC5waXhlbHMubGVuZ3RoO1xuICAgIH0pO1xuICAgIExbYnNwZmlsZS5MVU1QX1RFWFRVUkVTXSA9IHRleHR1cmVzO1xuICB9XG4gIExbYnNwZmlsZS5MVU1QX0ZBQ0VTXSA9IGx1bXAobWFwLmZhY2VzLmxlbmd0aCwgd2lkZSA/IDI4IDogMjAsICh2LCBvLCBpKSA9PiB7XG4gICAgY29uc3QgZiA9IG1hcC5mYWNlc1tpXTtcbiAgICBpZiAod2lkZSkge1xuICAgICAgdi5zZXRJbnQzMihvLCBmLnBsYW5lbnVtLCB0cnVlKTtcbiAgICAgIHYuc2V0SW50MzIobyArIDQsIGYuc2lkZSwgdHJ1ZSk7XG4gICAgICB2LnNldEludDMyKG8gKyA4LCBmLmZpcnN0ZWRnZSwgdHJ1ZSk7XG4gICAgICB2LnNldEludDMyKG8gKyAxMiwgZi5udW1lZGdlcywgdHJ1ZSk7XG4gICAgICB2LnNldEludDMyKG8gKyAxNiwgZi50ZXhpbmZvLCB0cnVlKTtcbiAgICAgIGZvciAobGV0IGogPSAwOyBqIDwgNDsgaisrKSB2LnNldFVpbnQ4KG8gKyAyMCArIGosIGYuc3R5bGVzW2pdKTtcbiAgICAgIHYuc2V0SW50MzIobyArIDI0LCBmLmxpZ2h0b2ZzLCB0cnVlKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdi5zZXRJbnQxNihvLCBmLnBsYW5lbnVtLCB0cnVlKTtcbiAgICAgIHYuc2V0SW50MTYobyArIDIsIGYuc2lkZSwgdHJ1ZSk7XG4gICAgICB2LnNldEludDMyKG8gKyA0LCBmLmZpcnN0ZWRnZSwgdHJ1ZSk7XG4gICAgICB2LnNldEludDE2KG8gKyA4LCBmLm51bWVkZ2VzLCB0cnVlKTtcbiAgICAgIHYuc2V0SW50MTYobyArIDEwLCBmLnRleGluZm8sIHRydWUpO1xuICAgICAgZm9yIChsZXQgaiA9IDA7IGogPCA0OyBqKyspIHYuc2V0VWludDgobyArIDEyICsgaiwgZi5zdHlsZXNbal0pO1xuICAgICAgdi5zZXRJbnQzMihvICsgMTYsIGYubGlnaHRvZnMsIHRydWUpO1xuICAgIH1cbiAgfSk7XG4gIExbYnNwZmlsZS5MVU1QX01BUktTVVJGQUNFU10gPSBsdW1wKFxuICAgIG1hcC5tYXJrc3VyZmFjZXMubGVuZ3RoLFxuICAgIHdpZGUgPyA0IDogMixcbiAgICAodiwgbywgaSkgPT4ge1xuICAgICAgaWYgKHdpZGUpIHYuc2V0VWludDMyKG8sIG1hcC5tYXJrc3VyZmFjZXNbaV0sIHRydWUpO1xuICAgICAgZWxzZSB2LnNldFVpbnQxNihvLCBtYXAubWFya3N1cmZhY2VzW2ldLCB0cnVlKTtcbiAgICB9LFxuICApO1xuICBjb25zdCBsZWFmc2l6ZSA9IHNob3J0Qm91bmRzID8gMzIgOiAod2lkZSA/IDQ0IDogMjgpO1xuICBMW2JzcGZpbGUuTFVNUF9MRUFGU10gPSBsdW1wKG1hcC5sZWFmcy5sZW5ndGgsIGxlYWZzaXplLCAodiwgbywgaSkgPT4ge1xuICAgIGNvbnN0IGwgPSBtYXAubGVhZnNbaV07XG4gICAgdi5zZXRJbnQzMihvLCBsLmNvbnRlbnRzLCB0cnVlKTtcbiAgICB2LnNldEludDMyKG8gKyA0LCAtMSwgdHJ1ZSk7IC8vIG5vIHZpc1xuICAgIGlmIChzaG9ydEJvdW5kcykge1xuICAgICAgZm9yIChsZXQgaiA9IDA7IGogPCAzOyBqKyspIHtcbiAgICAgICAgdi5zZXRJbnQxNihvICsgOCArIGogKiAyLCBsLm1pbnNbal0sIHRydWUpO1xuICAgICAgICB2LnNldEludDE2KG8gKyAxNCArIGogKiAyLCBsLm1heHNbal0sIHRydWUpO1xuICAgICAgfVxuICAgICAgdi5zZXRVaW50MzIobyArIDIwLCBsLmZpcnN0bWFyaywgdHJ1ZSk7XG4gICAgICB2LnNldFVpbnQzMihvICsgMjQsIGwubnVtbWFyaywgdHJ1ZSk7XG4gICAgICBmb3IgKGxldCBqID0gMDsgaiA8IDQ7IGorKykgdi5zZXRVaW50OChvICsgMjggKyBqLCBsLmFtYmllbnRbal0pO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBmb3IgKGxldCBqID0gMDsgaiA8IDM7IGorKykge1xuICAgICAgaWYgKHdpZGUpIHtcbiAgICAgICAgdi5zZXRGbG9hdDMyKG8gKyA4ICsgaiAqIDQsIGwubWluc1tqXSwgdHJ1ZSk7XG4gICAgICAgIHYuc2V0RmxvYXQzMihvICsgMjAgKyBqICogNCwgbC5tYXhzW2pdLCB0cnVlKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHYuc2V0SW50MTYobyArIDggKyBqICogMiwgbC5taW5zW2pdLCB0cnVlKTtcbiAgICAgICAgdi5zZXRJbnQxNihvICsgMTQgKyBqICogMiwgbC5tYXhzW2pdLCB0cnVlKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAod2lkZSkge1xuICAgICAgdi5zZXRVaW50MzIobyArIDMyLCBsLmZpcnN0bWFyaywgdHJ1ZSk7XG4gICAgICB2LnNldFVpbnQzMihvICsgMzYsIGwubnVtbWFyaywgdHJ1ZSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHYuc2V0VWludDE2KG8gKyAyMCwgbC5maXJzdG1hcmssIHRydWUpO1xuICAgICAgdi5zZXRVaW50MTYobyArIDIyLCBsLm51bW1hcmssIHRydWUpO1xuICAgIH1cblxuICAgIGZvciAobGV0IGogPSAwOyBqIDwgNDsgaisrKSB7XG4gICAgICB2LnNldFVpbnQ4KG8gKyAod2lkZSA/IDQwIDogMjQpICsgaiwgbC5hbWJpZW50W2pdKTtcbiAgICB9XG4gIH0pO1xuICBjb25zdCBub2Rlc2l6ZSA9IHNob3J0Qm91bmRzID8gMzIgOiAod2lkZSA/IDQ0IDogMjQpO1xuICBMW2JzcGZpbGUuTFVNUF9OT0RFU10gPSBsdW1wKG1hcC5ub2Rlcy5sZW5ndGgsIG5vZGVzaXplLCAodiwgbywgaSkgPT4ge1xuICAgIGNvbnN0IG4gPSBtYXAubm9kZXNbaV07XG4gICAgdi5zZXRJbnQzMihvLCBuLnBsYW5lbnVtLCB0cnVlKTtcbiAgICBpZiAoc2hvcnRCb3VuZHMpIHtcbiAgICAgIGZvciAobGV0IGogPSAwOyBqIDwgMjsgaisrKSB7XG4gICAgICAgIHYuc2V0SW50MzIobyArIDQgKyBqICogNCwgbi5jaGlsZHJlbltqXSwgdHJ1ZSk7XG4gICAgICB9XG4gICAgICBmb3IgKGxldCBqID0gMDsgaiA8IDM7IGorKykge1xuICAgICAgICB2LnNldEludDE2KG8gKyAxMiArIGogKiAyLCBuLm1pbnNbal0sIHRydWUpO1xuICAgICAgICB2LnNldEludDE2KG8gKyAxOCArIGogKiAyLCBuLm1heHNbal0sIHRydWUpO1xuICAgICAgfVxuICAgICAgdi5zZXRVaW50MzIobyArIDI0LCBuLmZpcnN0ZmFjZSwgdHJ1ZSk7XG4gICAgICB2LnNldFVpbnQzMihvICsgMjgsIG4ubnVtZmFjZXMsIHRydWUpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBmb3IgKGxldCBqID0gMDsgaiA8IDI7IGorKykge1xuICAgICAgaWYgKHdpZGUpIHYuc2V0SW50MzIobyArIDQgKyBqICogNCwgbi5jaGlsZHJlbltqXSwgdHJ1ZSk7XG4gICAgICBlbHNlIHYuc2V0SW50MTYobyArIDQgKyBqICogMiwgbi5jaGlsZHJlbltqXSwgdHJ1ZSk7XG4gICAgfVxuXG4gICAgZm9yIChsZXQgaiA9IDA7IGogPCAzOyBqKyspIHtcbiAgICAgIGlmICh3aWRlKSB7XG4gICAgICAgIHYuc2V0RmxvYXQzMihvICsgMTIgKyBqICogNCwgbi5taW5zW2pdLCB0cnVlKTtcbiAgICAgICAgdi5zZXRGbG9hdDMyKG8gKyAyNCArIGogKiA0LCBuLm1heHNbal0sIHRydWUpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdi5zZXRJbnQxNihvICsgOCArIGogKiAyLCBuLm1pbnNbal0sIHRydWUpO1xuICAgICAgICB2LnNldEludDE2KG8gKyAxNCArIGogKiAyLCBuLm1heHNbal0sIHRydWUpO1xuICAgICAgfVxuICAgIH1cblxuICAgIGlmICh3aWRlKSB7XG4gICAgICB2LnNldFVpbnQzMihvICsgMzYsIG4uZmlyc3RmYWNlLCB0cnVlKTtcbiAgICAgIHYuc2V0VWludDMyKG8gKyA0MCwgbi5udW1mYWNlcywgdHJ1ZSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHYuc2V0VWludDE2KG8gKyAyMCwgbi5maXJzdGZhY2UsIHRydWUpO1xuICAgICAgdi5zZXRVaW50MTYobyArIDIyLCBuLm51bWZhY2VzLCB0cnVlKTtcbiAgICB9XG4gIH0pO1xuICBMW2JzcGZpbGUuTFVNUF9DTElQTk9ERVNdID0gbHVtcChcbiAgICBtYXAuY2xpcG5vZGVzLmxlbmd0aCxcbiAgICB3aWRlID8gMTIgOiA4LFxuICAgICh2LCBvLCBpKSA9PiB7XG4gICAgICBjb25zdCBjID0gbWFwLmNsaXBub2Rlc1tpXTtcbiAgICAgIHYuc2V0SW50MzIobywgY1swXSwgdHJ1ZSk7XG4gICAgICBmb3IgKGxldCBqID0gMDsgaiA8IDI7IGorKykge1xuICAgICAgICBpZiAod2lkZSkgdi5zZXRJbnQzMihvICsgNCArIGogKiA0LCBjWzEgKyBqXSwgdHJ1ZSk7XG4gICAgICAgIGVsc2Ugdi5zZXRJbnQxNihvICsgNCArIGogKiAyLCBjWzEgKyBqXSwgdHJ1ZSk7XG4gICAgICB9XG4gICAgfSxcbiAgKTtcbiAgaWYgKG1hcC5saWdodGluZyAhPT0gdW5kZWZpbmVkKSB7XG4gICAgTFtic3BmaWxlLkxVTVBfTElHSFRJTkddID0gbWFwLmxpZ2h0aW5nO1xuICB9XG4gIGlmIChtYXAuZW50aXRpZXMgIT09IHVuZGVmaW5lZCkge1xuICAgIGNvbnN0IHRleHQgPSBuZXcgVGV4dEVuY29kZXIoKS5lbmNvZGUobWFwLmVudGl0aWVzKTtcbiAgICBMW2JzcGZpbGUuTFVNUF9FTlRJVElFU10gPSBuZXcgVWludDhBcnJheSh0ZXh0Lmxlbmd0aCArIDEpOyAvLyBOVUwgZW5kcyBpdFxuICAgIExbYnNwZmlsZS5MVU1QX0VOVElUSUVTXS5zZXQodGV4dCk7XG4gIH1cbiAgY29uc3QgbW9kZWxMaXN0ID0gbWFwLm1vZGVscyAhPT0gdW5kZWZpbmVkID8gbWFwLm1vZGVscyA6IG51bGw7XG4gIExbYnNwZmlsZS5MVU1QX01PREVMU10gPSBsdW1wKFxuICAgIG1vZGVsTGlzdCAhPT0gbnVsbCA/IG1vZGVsTGlzdC5sZW5ndGggOiAxLFxuICAgIDY0LFxuICAgICh2LCBvLCBpKSA9PiB7XG4gICAgICBpZiAobW9kZWxMaXN0ICE9PSBudWxsKSB7XG4gICAgICAgIGNvbnN0IG0gPSBtb2RlbExpc3RbaV07XG4gICAgICAgIGZvciAobGV0IGogPSAwOyBqIDwgMzsgaisrKSB7XG4gICAgICAgICAgdi5zZXRGbG9hdDMyKG8gKyBqICogNCwgbS5taW5zW2pdLCB0cnVlKTtcbiAgICAgICAgICB2LnNldEZsb2F0MzIobyArIDEyICsgaiAqIDQsIG0ubWF4c1tqXSwgdHJ1ZSk7XG4gICAgICAgICAgdi5zZXRGbG9hdDMyKG8gKyAyNCArIGogKiA0LCBtLm9yaWdpbltqXSwgdHJ1ZSk7XG4gICAgICAgIH1cbiAgICAgICAgZm9yIChsZXQgaiA9IDA7IGogPCA0OyBqKyspIHtcbiAgICAgICAgICB2LnNldEludDMyKFxuICAgICAgICAgICAgbyArIDM2ICsgaiAqIDQsXG4gICAgICAgICAgICBtLmhlYWRub2RlW2pdLFxuICAgICAgICAgICAgdHJ1ZSxcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICAgIHYuc2V0SW50MzIobyArIDUyLCBtLnZpc2xlYWZzLCB0cnVlKTtcbiAgICAgICAgdi5zZXRJbnQzMihvICsgNTYsIG0uZmlyc3RmYWNlLCB0cnVlKTtcbiAgICAgICAgdi5zZXRJbnQzMihvICsgNjAsIG0ubnVtZmFjZXMsIHRydWUpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBmb3IgKGxldCBqID0gMDsgaiA8IDM7IGorKykge1xuICAgICAgICB2LnNldEZsb2F0MzIobyArIGogKiA0LCAtNjQsIHRydWUpO1xuICAgICAgICB2LnNldEZsb2F0MzIobyArIDEyICsgaiAqIDQsIDY0LCB0cnVlKTtcbiAgICAgIH1cblxuICAgICAgdi5zZXRJbnQzMihvICsgNTIsIG1hcC52aXNsZWFmcywgdHJ1ZSk7XG4gICAgICB2LnNldEludDMyKG8gKyA2MCwgbWFwLmZhY2VzLmxlbmd0aCwgdHJ1ZSk7XG4gICAgfSxcbiAgKTtcbiAgY29uc3QgdmVyc2lvbiA9IHNob3J0Qm91bmRzID9cbiAgICBic3BmaWxlLkJTUDJWRVJTSU9OXzJQU0IgOlxuICAgICh3aWRlID8gYnNwZmlsZS5CU1AyVkVSU0lPTl9CU1AyIDogYnNwZmlsZS5CU1BWRVJTSU9OKTtcbiAgcmV0dXJuIGJ1aWxkQnNwKHZlcnNpb24sIEwsIG1hcC5ic3B4ICE9PSB1bmRlZmluZWQgPyBtYXAuYnNweCA6IFtdKTtcbn1cblxuLy8gQSBzbWFsbCBtYXAgdGhhdCBmaXRzIGJvdGggZm9ybWF0czogYSBzcXVhcmUgZmFjZSBhbmQgYSB0cmlhbmdsZSwgdHdvXG4vLyBub2RlcyBvdmVyIHRocmVlIGxlYWZzIChvbmUgb2YgdGhlbSB3YXRlciksIGFuZCBhIHR3by1ub2RlIGNsaXAgaHVsbC5cbmV4cG9ydCBmdW5jdGlvbiBzbWFsbE1hcCgpIHtcbiAgcmV0dXJuIHtcbiAgICBwbGFuZXM6IDMsXG4gICAgdmVydGV4ZXM6IFtbMCwgMCwgMF0sIFs2NCwgMCwgMF0sIFs2NCwgNjQsIDBdLCBbMCwgNjQsIDBdLCBbMzIsIDk2LCAxNl1dLFxuICAgIGVkZ2VzOiBbWzAsIDBdLCBbMCwgMV0sIFsxLCAyXSwgWzIsIDNdLCBbMywgMF0sIFsyLCA0XSwgWzQsIDNdXSxcbiAgICBzdXJmZWRnZXM6IFsxLCAyLCAzLCA0LCAtMywgNSwgNl0sXG4gICAgdGV4aW5mbzogMSxcbiAgICBmYWNlczogW1xuICAgICAge1xuICAgICAgICBwbGFuZW51bTogMixcbiAgICAgICAgc2lkZTogMCxcbiAgICAgICAgZmlyc3RlZGdlOiAwLFxuICAgICAgICBudW1lZGdlczogNCxcbiAgICAgICAgdGV4aW5mbzogMCxcbiAgICAgICAgc3R5bGVzOiBbMCwgMSwgMjU1LCAyNTVdLFxuICAgICAgICBsaWdodG9mczogLTEsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBwbGFuZW51bTogMSxcbiAgICAgICAgc2lkZTogMSxcbiAgICAgICAgZmlyc3RlZGdlOiA0LFxuICAgICAgICBudW1lZGdlczogMyxcbiAgICAgICAgdGV4aW5mbzogMCxcbiAgICAgICAgc3R5bGVzOiBbNSwgMjU1LCAyNTUsIDI1NV0sXG4gICAgICAgIGxpZ2h0b2ZzOiA2NCxcbiAgICAgIH0sXG4gICAgXSxcbiAgICBtYXJrc3VyZmFjZXM6IFswLCAxLCAxXSxcbiAgICBsZWFmczogW1xuICAgICAge1xuICAgICAgICBjb250ZW50czogYnNwZmlsZS5DT05URU5UU19TT0xJRCxcbiAgICAgICAgbWluczogWzAsIDAsIDBdLFxuICAgICAgICBtYXhzOiBbMCwgMCwgMF0sXG4gICAgICAgIGZpcnN0bWFyazogMCxcbiAgICAgICAgbnVtbWFyazogMCxcbiAgICAgICAgYW1iaWVudDogWzAsIDAsIDAsIDBdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgY29udGVudHM6IGJzcGZpbGUuQ09OVEVOVFNfRU1QVFksXG4gICAgICAgIG1pbnM6IFstNjQsIC02NCwgLTMyXSxcbiAgICAgICAgbWF4czogWzAsIDY0LCAzMl0sXG4gICAgICAgIGZpcnN0bWFyazogMCxcbiAgICAgICAgbnVtbWFyazogMixcbiAgICAgICAgYW1iaWVudDogWzEsIDIsIDMsIDRdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgY29udGVudHM6IGJzcGZpbGUuQ09OVEVOVFNfV0FURVIsXG4gICAgICAgIG1pbnM6IFswLCAtNjQsIC0zMl0sXG4gICAgICAgIG1heHM6IFs2NCwgNjQsIDMyXSxcbiAgICAgICAgZmlyc3RtYXJrOiAyLFxuICAgICAgICBudW1tYXJrOiAxLFxuICAgICAgICBhbWJpZW50OiBbOSwgMCwgMCwgN10sXG4gICAgICB9LFxuICAgIF0sXG4gICAgbm9kZXM6IFtcbiAgICAgIHtcbiAgICAgICAgcGxhbmVudW06IDAsXG4gICAgICAgIGNoaWxkcmVuOiBbMSwgLTEgLSAxXSxcbiAgICAgICAgbWluczogWy02NCwgLTY0LCAtMzJdLFxuICAgICAgICBtYXhzOiBbNjQsIDY0LCAzMl0sXG4gICAgICAgIGZpcnN0ZmFjZTogMCxcbiAgICAgICAgbnVtZmFjZXM6IDEsXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBwbGFuZW51bTogMSxcbiAgICAgICAgY2hpbGRyZW46IFstMSAtIDIsIC0xIC0gMF0sXG4gICAgICAgIG1pbnM6IFswLCAtNjQsIC0zMl0sXG4gICAgICAgIG1heHM6IFs2NCwgNjQsIDMyXSxcbiAgICAgICAgZmlyc3RmYWNlOiAxLFxuICAgICAgICBudW1mYWNlczogMSxcbiAgICAgIH0sXG4gICAgXSxcbiAgICBjbGlwbm9kZXM6IFtbMCwgMSwgYnNwZmlsZS5DT05URU5UU19FTVBUWV0sIFtcbiAgICAgIDEsXG4gICAgICBic3BmaWxlLkNPTlRFTlRTX1dBVEVSLFxuICAgICAgYnNwZmlsZS5DT05URU5UU19TT0xJRCxcbiAgICBdXSxcbiAgICB2aXNsZWFmczogMixcbiAgfTtcbn1cbiIsIi8vIFRoZSBiYXNlJ3Mgcm9vbSBnZW5lcmF0b3IgKGRvY3Mvd2lraS9iYXNlLWNvbnRlbnQubWQ7IHdlYi1vbmx5IHRvb2xpbmcpOlxuLy8gYSBkZXNjcmlwdGlvbiBvZiBhIGNsb3NlZCwgYXhpcy1hbGlnbmVkIGJveCByb29tIGluLCBhIEJTUDI5IGZpbGUgb3V0LiBJdCBpc1xuLy8gZ3Jvd24gZnJvbSBzeW50aGV0aWNfYnNwLmpzLCB3aGljaCB3cml0ZXMgdGhlIGx1bXBzLiBQbGFpbiBKYXZhU2NyaXB0IHdpdGggbm9cbi8vIERlbm8gb3IgTm9kZSBBUEksIGFuZCBvbmx5ICsgLSAqIC8gYW5kIGNvbXBhcmlzb25zIG9uIHRoZSB3YXkgdG8gYSBsdW1wIGJ5dGVcbi8vIChubyBzaW4sIHBvdyBvciBzcXJ0OyByYXN0ZXIuanMpLCBzbyB0aGUgcGFrJ3MgU0hBLTI1NiBob2xkc1xuLy8gZXZlcnl3aGVyZS5cbi8vXG4vLyBUaGUgcm9vbSBzcGFucyAoMCwgMCwgMCkgdG8gc2l6ZSwgYW5kIGl0cyB3YWxscyBhcmUgc29saWQgb24gdGhlIG91dHNpZGUuXG4vLyBUaGUgdHJlZSBpcyBhIGNoYWluIG9mIHNpeCBub2Rlcywgb25lIHBlciB3YWxsLCB3aG9zZSBiYWNrIG9yIGZyb250IGlzIHRoZVxuLy8gc29saWQgbGVhZjsgdGhlIG9uZSBlbXB0eSBsZWFmIGlzIHRoZSByb29tLiBFdmVyeSB3YWxsIGlzIGN1dCBpbnRvIHRpbGVzIG9mXG4vLyBST09NX1RJTEUgdW5pdHMsIHNvIG5vIGZhY2UgaGFzIG1vcmUgdGhhbiA5IHggOSBsaWdodG1hcCBzYW1wbGVzICh0aGUgbG9hZGVyXG4vLyByZWZ1c2VzIGV4dGVudHMgb3ZlciAyMDAwLCBhbmQgaWQncyBjb21waWxlcnMgc3BsaXQgYXQgMjQwKS4gVGhlcmUgaXMgbm8gdmlzXG4vLyAoZXZlcnkgbGVhZiBzZWVzIGV2ZXJ5IGxlYWYpLlxuLy9cbi8vIFRoZSBjbGlwIGh1bGxzIGFyZSB0aGUgc2FtZSBzaXggcGxhbmVzLCBtb3ZlZCBieSBRdWFrZSdzIGh1bGwgc2l6ZXNcbi8vIChNb2RfTG9hZENsaXBub2Rlcyk6IGluIGh1bGwgMSB0aGUgZmxvb3IgaXMgMjQgdW5pdHMgdXAsIHRoZSBjZWlsaW5nIDMyIGRvd25cbi8vIGFuZCB0aGUgd2FsbHMgMTYgaW47IGluIGh1bGwgMiB0aGUgY2VpbGluZyBpcyA2NCBkb3duIGFuZCB0aGUgd2FsbHMgMzIgaW4uXG4vLyBBbiBvcHRpb25hbCBleGl0IGlzIGEgYnJ1c2ggbW9kZWwgKCoxKSB0aGUgc2l6ZSBvZiBpdHMgYm94LCBmb3IgYVxuLy8gdHJpZ2dlcl9jaGFuZ2VsZXZlbDogaXQgaGFzIG5vIGZhY2VzIChhIHRyaWdnZXIgaXNuJ3QgZHJhd24pIGJ1dCBoYXMgYWxsXG4vLyB0aHJlZSBodWxscywgZ3Jvd24gdGhlIG90aGVyIHdheS4gQSB0ZXN0IGNhbiBhZGQgb3RoZXIgZW50aXRpZXMsIHdpdGggb3Jcbi8vIHdpdGhvdXQgc3VjaCBhIGJveC5cblxuaW1wb3J0ICogYXMgYnNwZmlsZSBmcm9tIFwiLi4vLi4vLi4vc3JjL3NpbS9tb2RlbC9ic3BmaWxlLnRzXCI7XG5pbXBvcnQgeyBNYXB0ZXhfRmxvb3IsIE1hcHRleF9XYWxsIH0gZnJvbSBcIi4vbWFwdGV4LmpzXCI7XG5pbXBvcnQgeyBJbWFnZSB9IGZyb20gXCIuL3Jhc3Rlci5qc1wiO1xuaW1wb3J0IHsgd3JpdGVNYXAgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbHMvZm9ybWF0cy9zeW50aGV0aWNfYnNwLmpzXCI7XG5cbi8qKiBVbml0cyBwZXIgZmFjZSB0aWxlOiBpdHMgbGlnaHRtYXAgaXMgOSB4IDkgc2FtcGxlcyBhdCBtb3N0ICovXG5leHBvcnQgY29uc3QgUk9PTV9USUxFID0gMTI4O1xuXG4vKipcbiAqIFRoZSBsZWFzdCBkaXN0YW5jZSBhbG9uZyB4IG9yIHkgYmV0d2VlbiB0d28gc3Bhd24gcG9pbnRzOiBtb3JlIHRoYW4gdGhlIDg0XG4gKiB1bml0cyB3aXRoaW4gd2hpY2ggdGhlIGJhc2UncyBRdWFrZUMgY2FsbHMgYSBzcG90IHRha2VuXG4gKi9cbmV4cG9ydCBjb25zdCBST09NX1NQQVdOX0dBUCA9IDk2O1xuXG4vKiogQm91bmRzIG9mIHRoZSBwbGF5ZXIgKGh1bGwgMSkgYW5kIHRoZSBzaGFtYmxlciAoaHVsbCAyKSwgZnJvbSBNb2RfTG9hZENsaXBub2RlcyAqL1xuZXhwb3J0IGNvbnN0IFJPT01fSFVMTFMgPSBbXG4gIG51bGwsXG4gIHsgbWluczogWy0xNiwgLTE2LCAtMjRdLCBtYXhzOiBbMTYsIDE2LCAzMl0gfSxcbiAgeyBtaW5zOiBbLTMyLCAtMzIsIC0yNF0sIG1heHM6IFszMiwgMzIsIDY0XSB9LFxuXTtcblxuY29uc3QgTEVBRl9TT0xJRCA9IDA7XG5jb25zdCBMRUFGX0VNUFRZID0gMTtcblxuLyoqIEEgdGV4aW5mbyBwZXIgd2FsbCBwbGFuZSdzIGF4aXM6IHRoZSB0ZXh0dXJlLCB0aGVuIHMgYW5kIHQgYXMgdW5pdCB2ZWN0b3JzICovXG5jb25zdCBURVhJTkZPUyA9IFtcbiAgLy8geCB3YWxsczogcyA9IHksIHQgPSAtelxuICB7IG1pcHRleDogMSwgczogWzEsIDFdLCB0OiBbMiwgLTFdIH0sXG4gIC8vIHkgd2FsbHM6IHMgPSB4LCB0ID0gLXpcbiAgeyBtaXB0ZXg6IDEsIHM6IFswLCAxXSwgdDogWzIsIC0xXSB9LFxuICAvLyBmbG9vciBhbmQgY2VpbGluZzogcyA9IHgsIHQgPSB5XG4gIHsgbWlwdGV4OiAwLCBzOiBbMCwgMV0sIHQ6IFsxLCAxXSB9LFxuXTtcblxuLyoqXG4gKiBUaGUgcyAoc3QgXCJzXCIpIG9yIHQgdGV4dHVyZSBjb29yZGluYXRlIG9mIGEgcG9pbnQgb24gYSB3YWxsIHdob3NlIHBsYW5lIGlzXG4gKiBub3JtYWwgdG8gYXhpcywgYXMgdGhlIHJvb20ncyB0ZXhpbmZvcyBtYXAgaXRcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIFJvb21fVGV4Q29vcmQoYXhpcywgc3QsIHgsIHksIHopIHtcbiAgY29uc3QgW2ksIHNpZ25dID0gVEVYSU5GT1NbYXhpc11bc3RdO1xuICByZXR1cm4gc2lnbiAqIChpID09PSAwID8geCA6IGkgPT09IDEgPyB5IDogeik7XG59XG5cbmZ1bmN0aW9uIGZhaWwobmFtZSwgbWVzc2FnZSkge1xuICB0aHJvdyBuZXcgRXJyb3IoXCJSb29tX1BhcnNlOiBcIiArIG5hbWUgKyBcIjogXCIgKyBtZXNzYWdlKTtcbn1cblxuZnVuY3Rpb24gaXNJbnQobikge1xuICByZXR1cm4gdHlwZW9mIG4gPT09IFwibnVtYmVyXCIgJiYgTnVtYmVyLmlzSW50ZWdlcihuKTtcbn1cblxuZnVuY3Rpb24gY2hlY2tWZWMobmFtZSwgd2hhdCwgdiwgbXVsdGlwbGUpIHtcbiAgaWYgKFxuICAgIEFycmF5LmlzQXJyYXkodikgPT09IGZhbHNlIHx8IHYubGVuZ3RoICE9PSAzIHx8XG4gICAgdi5ldmVyeSgobikgPT4gaXNJbnQobikgJiYgbiAlIG11bHRpcGxlID09PSAwKSA9PT0gZmFsc2VcbiAgKSB7XG4gICAgZmFpbChuYW1lLCB3aGF0ICsgXCIgbXVzdCBiZSB0aHJlZSBpbnRlZ2VycywgbXVsdGlwbGVzIG9mIFwiICsgbXVsdGlwbGUpO1xuICB9XG59XG5cbi8qKlxuICogQ2hlY2tzIGEgcm9vbSBkZXNjcmlwdGlvbiAodGhlIHBhcnNlZCBjb250ZW50cyBvZiBjb250ZW50L2Jhc2UvbWFwcy88bmFtZT4uanNvbikgYW5kXG4gKiByZXR1cm5zIGl0LiBUaHJvd3MgYSBtZXNzYWdlIHRoYXQgbmFtZXMgdGhlIG1hcCBhbmQgdGhlIGZpZWxkLlxuICpcbiAqICAgdGl0bGU6ICB0ZXh0IGZvciB3b3JsZHNwYXduJ3MgbWVzc2FnZSAobm8gcXVvdGVzKVxuICogICBzaXplOiAgIFsgeCwgeSwgeiBdIGluIHVuaXRzLCBtdWx0aXBsZXMgb2YgMTYsIGVhY2ggMTI4IHRvIDIwNDhcbiAqICAgbGlnaHQ6ICBbIGxvd2VzdCwgaGlnaGVzdCBdIGxpZ2h0bWFwIHZhbHVlLCAwIHRvIDI1NSAoMTI4IGlzIHRoZVxuICogICAgICAgICAgIHRleHR1cmUncyBvd24gYnJpZ2h0bmVzcylcbiAqICAgc3RhcnQ6ICB7IG9yaWdpbjogWyB4LCB5LCB6IF0sIGFuZ2xlIH0gZm9yIGluZm9fcGxheWVyX3N0YXJ0LCB3aGVyZSB0aGVcbiAqICAgICAgICAgICBwbGF5ZXIncyBodWxsIGZpdHMgYW5kIGl0cyBmZWV0IGFyZSBvbiBvciBhYm92ZSB0aGUgZmxvb3JcbiAqICAgc3Bhd25zOiBvcHRpb25hbCBsaXN0IG9mIGZ1cnRoZXIgcGxhY2VzIGZvciBwbGF5ZXJzLCBhcyBzdGFydC5vcmlnaW4gYW5kXG4gKiAgICAgICAgICAgZmFjaW5nIHN0YXJ0LmFuZ2xlLCBlYWNoIFJPT01fU1BBV05fR0FQIG9yIG1vcmUgYWxvbmcgeCBvciB5IGZyb21cbiAqICAgICAgICAgICB0aGUgc3RhcnQgYW5kIGZyb20gZWFjaCBvdGhlciwgbm9uZSB0b3VjaGluZyB0aGUgZXhpdCBib3guIEVhY2hcbiAqICAgICAgICAgICBnZXRzIGFuIGluZm9fcGxheWVyX2Nvb3A7IGVhY2gsIGFuZCB0aGUgc3RhcnQsIGFuXG4gKiAgICAgICAgICAgaW5mb19wbGF5ZXJfZGVhdGhtYXRjaFxuICogICBleGl0OiAgIG9wdGlvbmFsIHsgbWFwLCBtaW5zLCBtYXhzIH06IGEgdHJpZ2dlcl9jaGFuZ2VsZXZlbCB0byA8bWFwPiwgYVxuICogICAgICAgICAgIGJveCBpbnNpZGUgdGhlIHJvb21cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIFJvb21fUGFyc2UobmFtZSwgZGVzYykge1xuICBpZiAodHlwZW9mIGRlc2MgIT09IFwib2JqZWN0XCIgfHwgZGVzYyA9PT0gbnVsbCkgZmFpbChuYW1lLCBcIm5vdCBhbiBvYmplY3RcIik7XG4gIGlmIChcbiAgICB0eXBlb2YgZGVzYy50aXRsZSAhPT0gXCJzdHJpbmdcIiB8fFxuICAgIC9eW1xceDIwLVxceDdlXSokLy50ZXN0KGRlc2MudGl0bGUpID09PSBmYWxzZSB8fCBkZXNjLnRpdGxlLmluY2x1ZGVzKCdcIicpXG4gICkge1xuICAgIGZhaWwobmFtZSwgXCJ0aXRsZSBtdXN0IGJlIHByaW50YWJsZSBBU0NJSSB3aXRob3V0IGEgcXVvdGVcIik7XG4gIH1cbiAgY2hlY2tWZWMobmFtZSwgXCJzaXplXCIsIGRlc2Muc2l6ZSwgMTYpO1xuICBmb3IgKGNvbnN0IG4gb2YgZGVzYy5zaXplKSB7XG4gICAgaWYgKG4gPCAxMjggfHwgbiA+IDIwNDgpIGZhaWwobmFtZSwgXCJzaXplIG11c3QgYmUgMTI4IHRvIDIwNDggZWFjaFwiKTtcbiAgfVxuICBpZiAoXG4gICAgQXJyYXkuaXNBcnJheShkZXNjLmxpZ2h0KSA9PT0gZmFsc2UgfHwgZGVzYy5saWdodC5sZW5ndGggIT09IDIgfHxcbiAgICBkZXNjLmxpZ2h0LmV2ZXJ5KChuKSA9PiBpc0ludChuKSAmJiBuID49IDAgJiYgbiA8PSAyNTUpID09PSBmYWxzZSB8fFxuICAgIGRlc2MubGlnaHRbMF0gPiBkZXNjLmxpZ2h0WzFdXG4gICkge1xuICAgIGZhaWwobmFtZSwgXCJsaWdodCBtdXN0IGJlIFsgbG93ZXN0LCBoaWdoZXN0IF0sIGludGVnZXJzIDAgdG8gMjU1XCIpO1xuICB9XG4gIGNvbnN0IHN0YXJ0ID0gZGVzYy5zdGFydDtcbiAgaWYgKHR5cGVvZiBzdGFydCAhPT0gXCJvYmplY3RcIiB8fCBzdGFydCA9PT0gbnVsbCkgZmFpbChuYW1lLCBcIm5vIHN0YXJ0XCIpO1xuICBjaGVja1ZlYyhuYW1lLCBcInN0YXJ0Lm9yaWdpblwiLCBzdGFydC5vcmlnaW4sIDEpO1xuICBpZiAoaXNJbnQoc3RhcnQuYW5nbGUpID09PSBmYWxzZSkge1xuICAgIGZhaWwobmFtZSwgXCJzdGFydC5hbmdsZSBtdXN0IGJlIGFuIGludGVnZXJcIik7XG4gIH1cbiAgY29uc3QgaHVsbCA9IFJPT01fSFVMTFNbMV07XG4gIGNvbnN0IGNoZWNrRml0cyA9ICh3aGF0LCBvcmlnaW4pID0+IHtcbiAgICBmb3IgKGxldCBhID0gMDsgYSA8IDM7IGErKykge1xuICAgICAgY29uc3QgbG8gPSAtaHVsbC5taW5zW2FdO1xuICAgICAgY29uc3QgaGkgPSBkZXNjLnNpemVbYV0gLSBodWxsLm1heHNbYV07XG4gICAgICBpZiAob3JpZ2luW2FdIDwgbG8gfHwgb3JpZ2luW2FdID4gaGkpIHtcbiAgICAgICAgZmFpbChuYW1lLCB3aGF0ICsgXCJbXCIgKyBhICsgXCJdIG11c3QgYmUgXCIgKyBsbyArIFwiIHRvIFwiICsgaGkpO1xuICAgICAgfVxuICAgIH1cbiAgfTtcbiAgY2hlY2tGaXRzKFwic3RhcnQub3JpZ2luXCIsIHN0YXJ0Lm9yaWdpbik7XG4gIGlmIChkZXNjLmV4aXQgIT09IHVuZGVmaW5lZCkge1xuICAgIGNvbnN0IGV4aXQgPSBkZXNjLmV4aXQ7XG4gICAgaWYgKFxuICAgICAgdHlwZW9mIGV4aXQubWFwICE9PSBcInN0cmluZ1wiIHx8IC9eW2EtejAtOV9dKyQvLnRlc3QoZXhpdC5tYXApID09PSBmYWxzZVxuICAgICkge1xuICAgICAgZmFpbChuYW1lLCBcImV4aXQubWFwIG11c3QgYmUgYSBtYXAgbmFtZVwiKTtcbiAgICB9XG4gICAgY2hlY2tWZWMobmFtZSwgXCJleGl0Lm1pbnNcIiwgZXhpdC5taW5zLCAxNik7XG4gICAgY2hlY2tWZWMobmFtZSwgXCJleGl0Lm1heHNcIiwgZXhpdC5tYXhzLCAxNik7XG4gICAgZm9yIChsZXQgYSA9IDA7IGEgPCAzOyBhKyspIHtcbiAgICAgIGlmIChcbiAgICAgICAgZXhpdC5taW5zW2FdIDwgMCB8fCBleGl0Lm1heHNbYV0gPiBkZXNjLnNpemVbYV0gfHxcbiAgICAgICAgZXhpdC5taW5zW2FdID49IGV4aXQubWF4c1thXVxuICAgICAgKSB7XG4gICAgICAgIGZhaWwobmFtZSwgXCJleGl0IG11c3QgYmUgYSBib3ggaW5zaWRlIHRoZSByb29tXCIpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuICBpZiAoZGVzYy5zcGF3bnMgIT09IHVuZGVmaW5lZCkge1xuICAgIGlmIChBcnJheS5pc0FycmF5KGRlc2Muc3Bhd25zKSA9PT0gZmFsc2UpIHtcbiAgICAgIGZhaWwobmFtZSwgXCJzcGF3bnMgbXVzdCBiZSBhIGxpc3RcIik7XG4gICAgfVxuICAgIGNvbnN0IHRha2VuID0gW3N0YXJ0Lm9yaWdpbl07XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBkZXNjLnNwYXducy5sZW5ndGg7IGkrKykge1xuICAgICAgY29uc3Qgd2hhdCA9IFwic3Bhd25zW1wiICsgaSArIFwiXVwiO1xuICAgICAgY29uc3Qgb3JpZ2luID0gZGVzYy5zcGF3bnNbaV07XG4gICAgICBjaGVja1ZlYyhuYW1lLCB3aGF0LCBvcmlnaW4sIDEpO1xuICAgICAgY2hlY2tGaXRzKHdoYXQsIG9yaWdpbik7XG4gICAgICBmb3IgKGNvbnN0IG90aGVyIG9mIHRha2VuKSB7XG4gICAgICAgIGlmIChcbiAgICAgICAgICBNYXRoLmFicyhvcmlnaW5bMF0gLSBvdGhlclswXSkgPCBST09NX1NQQVdOX0dBUCAmJlxuICAgICAgICAgIE1hdGguYWJzKG9yaWdpblsxXSAtIG90aGVyWzFdKSA8IFJPT01fU1BBV05fR0FQXG4gICAgICAgICkge1xuICAgICAgICAgIGZhaWwobmFtZSwgd2hhdCArIFwiIGlzIHRvbyBuZWFyIGFub3RoZXIgc3Bhd24gcG9pbnRcIik7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHRha2VuLnB1c2gob3JpZ2luKTtcbiAgICAgIGNvbnN0IGV4aXQgPSBkZXNjLmV4aXQ7XG4gICAgICAvLyBhIHBsYXllciB0aGVyZSB3b3VsZCBsZWF2ZSB0aGUgbGV2ZWwgb24gYXJyaXZpbmc7IHRoZSAyIGlzIHRoZVxuICAgICAgLy8gdW5pdCB0aGUgZW5naW5lIGdyb3dzIGJvdGggYm94ZXMgYnlcbiAgICAgIGlmIChcbiAgICAgICAgZXhpdCAhPT0gdW5kZWZpbmVkICYmXG4gICAgICAgIFswLCAxLCAyXS5ldmVyeSgoYSkgPT5cbiAgICAgICAgICBvcmlnaW5bYV0gKyBodWxsLm1heHNbYV0gKyAyID4gZXhpdC5taW5zW2FdICYmXG4gICAgICAgICAgb3JpZ2luW2FdICsgaHVsbC5taW5zW2FdIC0gMiA8IGV4aXQubWF4c1thXVxuICAgICAgICApXG4gICAgICApIHtcbiAgICAgICAgZmFpbChuYW1lLCB3aGF0ICsgXCIgdG91Y2hlcyB0aGUgZXhpdFwiKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIGRlc2M7XG59XG5cbi8qKiBDb2xsZWN0cyB1bmlxdWUgcGxhbmVzIChheGlhbCwgbm9ybWFsICtheGlzKTsgcmV0dXJucyB0aGVpciBpbmRleCAqL1xuY2xhc3MgUGxhbmVzIHtcbiAgY29uc3RydWN0b3IoKSB7XG4gICAgdGhpcy5saXN0ID0gW107XG4gICAgdGhpcy5pbmRleCA9IG5ldyBNYXAoKTtcbiAgfVxuXG4gIGdldChheGlzLCBkaXN0KSB7XG4gICAgY29uc3Qga2V5ID0gYXhpcyArIFwiOlwiICsgZGlzdDtcbiAgICBsZXQgaSA9IHRoaXMuaW5kZXguZ2V0KGtleSk7XG4gICAgaWYgKGkgPT09IHVuZGVmaW5lZCkge1xuICAgICAgaSA9IHRoaXMubGlzdC5sZW5ndGg7XG4gICAgICB0aGlzLmluZGV4LnNldChrZXksIGkpO1xuICAgICAgY29uc3Qgbm9ybWFsID0gWzAsIDAsIDBdO1xuICAgICAgbm9ybWFsW2F4aXNdID0gMTtcbiAgICAgIHRoaXMubGlzdC5wdXNoKHsgbm9ybWFsOiBub3JtYWwsIGRpc3Q6IGRpc3QsIHR5cGU6IGF4aXMgfSk7XG4gICAgfVxuICAgIHJldHVybiBpO1xuICB9XG59XG5cbi8qKlxuICogVGhlIHNpeCBwbGFuZXMgb2YgYSBib3gsIGluIHRyZWUgb3JkZXIgKHggbG93LCB4IGhpZ2gsIHkgbG93LCAuLi4pIGFzXG4gKiBbIGF4aXMsIGRpc3QgXSwgZm9yIGh1bGwgKG51bGwgZm9yIGh1bGwgMCwgZXhhY3QpLiBUaGUgYm94IGlzIGEgcm9vbSAodGhlXG4gKiByZWdpb24gaXMgZW1wdHksIHRoZSBvdXRzaWRlIHNvbGlkKSBvciBhIGJydXNoICh0aGUgb3RoZXIgd2F5IHJvdW5kKTogdGhlXG4gKiBodWxsIG1vdmVzIGEgcm9vbSdzIHBsYW5lcyBpbiBieSB0aGUgaHVsbCdzIGJvdW5kcywgYSBicnVzaCdzIG91dC5cbiAqL1xuZnVuY3Rpb24gYm94UGxhbmVzKGxvLCBoaSwgcm9vbSwgaHVsbCkge1xuICBjb25zdCBvdXQgPSBbXTtcbiAgZm9yIChsZXQgYSA9IDA7IGEgPCAzOyBhKyspIHtcbiAgICBsZXQgZGxvID0gbG9bYV07XG4gICAgbGV0IGRoaSA9IGhpW2FdO1xuICAgIGlmIChodWxsICE9PSBudWxsKSB7XG4gICAgICBkbG8gLT0gcm9vbSA/IGh1bGwubWluc1thXSA6IGh1bGwubWF4c1thXTtcbiAgICAgIGRoaSAtPSByb29tID8gaHVsbC5tYXhzW2FdIDogaHVsbC5taW5zW2FdO1xuICAgIH1cbiAgICBvdXQucHVzaChbYSwgZGxvXSwgW2EsIGRoaV0pO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKlxuICogVGhlIGNoYWluIG9mIHNpeCB0ZXN0cyBvdmVyIGJveFBsYW5lcywgYXMgWyBwbGFuZW51bSwgZnJvbnQsIGJhY2sgXSBlYWNoLiBUaGVcbiAqIGJveCBpcyBpbiBmcm9udCBvZiBhIGxvdyBwbGFuZSBhbmQgYmVoaW5kIGEgaGlnaCBvbmUsIHNvIHRoZSBvdGhlciBzaWRlIGlzXG4gKiBvdXRzaWRlLiBvdXRzaWRlIGFuZCBpbnNpZGUgYXJlIHRoZSBjaGlsZHJlbiB0aGUgY2FsbGVyIGVuY29kZXMgKGEgbGVhZiBvclxuICogY29udGVudHMpOyBuZXh0KG4pIGlzIHRoZSBjaGlsZCB0aGF0IGNvbnRpbnVlcyB0aGUgY2hhaW4gYXQgdGVzdCBuLlxuICovXG5mdW5jdGlvbiBjaGFpbihwbGFuZXMsIGJveCwgb3V0c2lkZSwgaW5zaWRlLCBuZXh0KSB7XG4gIGNvbnN0IG91dCA9IFtdO1xuICBmb3IgKGxldCBuID0gMDsgbiA8IDY7IG4rKykge1xuICAgIGNvbnN0IHAgPSBwbGFuZXMuZ2V0KGJveFtuXVswXSwgYm94W25dWzFdKTtcbiAgICBjb25zdCBmb2xsb3cgPSBuID09PSA1ID8gaW5zaWRlIDogbmV4dChuICsgMSk7XG4gICAgb3V0LnB1c2goKG4gJiAxKSA9PT0gMCA/IFtwLCBmb2xsb3csIG91dHNpZGVdIDogW3AsIG91dHNpZGUsIGZvbGxvd10pO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKiBWZXJ0aWNlcyBhbmQgZWRnZXMsIHNoYXJlZCBiZXR3ZWVuIGZhY2VzLCBmb3IgYSBmYWNlJ3Mgc3VyZmVkZ2VzICovXG5jbGFzcyBHZW9tZXRyeSB7XG4gIGNvbnN0cnVjdG9yKCkge1xuICAgIHRoaXMudmVydGV4ZXMgPSBbXTtcbiAgICB0aGlzLnZlcnRleEluZGV4ID0gbmV3IE1hcCgpO1xuICAgIHRoaXMuZWRnZXMgPSBbWzAsIDBdXTsgLy8gZWRnZSAwIGlzIG5ldmVyIHVzZWQgKGEgc3VyZmVkZ2UncyBzaWduIG5lZWRzIGl0KVxuICAgIHRoaXMuZWRnZUluZGV4ID0gbmV3IE1hcCgpO1xuICAgIHRoaXMuc3VyZmVkZ2VzID0gW107XG4gIH1cblxuICB2ZXJ0ZXgocCkge1xuICAgIGNvbnN0IGtleSA9IHAuam9pbihcIixcIik7XG4gICAgbGV0IGkgPSB0aGlzLnZlcnRleEluZGV4LmdldChrZXkpO1xuICAgIGlmIChpID09PSB1bmRlZmluZWQpIHtcbiAgICAgIGkgPSB0aGlzLnZlcnRleGVzLmxlbmd0aDtcbiAgICAgIHRoaXMudmVydGV4SW5kZXguc2V0KGtleSwgaSk7XG4gICAgICB0aGlzLnZlcnRleGVzLnB1c2gocCk7XG4gICAgfVxuICAgIHJldHVybiBpO1xuICB9XG5cbiAgLyoqIEFkZHMgYSBmYWNlJ3MgbG9vcCBvZiBwb2ludHM7IHJldHVybnMgaXRzIGZpcnN0ZWRnZSAqL1xuICBsb29wKHBvaW50cykge1xuICAgIGNvbnN0IGZpcnN0ID0gdGhpcy5zdXJmZWRnZXMubGVuZ3RoO1xuICAgIGNvbnN0IGlkcyA9IHBvaW50cy5tYXAoKHApID0+IHRoaXMudmVydGV4KHApKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGlkcy5sZW5ndGg7IGkrKykge1xuICAgICAgY29uc3QgYSA9IGlkc1tpXTtcbiAgICAgIGNvbnN0IGIgPSBpZHNbKGkgKyAxKSAlIGlkcy5sZW5ndGhdO1xuICAgICAgY29uc3Qga2V5ID0gTWF0aC5taW4oYSwgYikgKyBcIjpcIiArIE1hdGgubWF4KGEsIGIpO1xuICAgICAgbGV0IGUgPSB0aGlzLmVkZ2VJbmRleC5nZXQoa2V5KTtcbiAgICAgIGlmIChlID09PSB1bmRlZmluZWQpIHtcbiAgICAgICAgZSA9IHRoaXMuZWRnZXMubGVuZ3RoO1xuICAgICAgICB0aGlzLmVkZ2VJbmRleC5zZXQoa2V5LCBlKTtcbiAgICAgICAgdGhpcy5lZGdlcy5wdXNoKFthLCBiXSk7XG4gICAgICB9XG4gICAgICAvLyBBIHN1cmZlZGdlIHdhbGtzIGl0cyBlZGdlIGZvcndhcmRzIChwb3NpdGl2ZSkgb3IgYmFja3dhcmRzXG4gICAgICB0aGlzLnN1cmZlZGdlcy5wdXNoKHRoaXMuZWRnZXNbZV1bMF0gPT09IGEgPyBlIDogLWUpO1xuICAgIH1cbiAgICByZXR1cm4gZmlyc3Q7XG4gIH1cbn1cblxuLyoqXG4gKiBUaGUgbGlnaHQgYXQgYSBwb2ludCBvZiB0aGUgcm9vbSwgMCB0byAyNTUsIGZyb20gYSBsaWdodCBhYm92ZSB0aGUgcm9vbSdzXG4gKiBtaWRkbGUgdGhhdCBmYWxscyBvZmYgd2l0aCB0aGUgc3F1YXJlIG9mIHRoZSBkaXN0YW5jZTpcbiAqIGxvd2VzdCArIChoaWdoZXN0IC0gbG93ZXN0KSAqIEsgLyAoSyArIGReMikuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBSb29tX0xpZ2h0KGRlc2MsIHgsIHksIHopIHtcbiAgY29uc3QgW2xvd2VzdCwgaGlnaGVzdF0gPSBkZXNjLmxpZ2h0O1xuICBjb25zdCBzaXplID0gZGVzYy5zaXplO1xuICBjb25zdCBseCA9IHNpemVbMF0gLyAyO1xuICBjb25zdCBseSA9IHNpemVbMV0gLyAyO1xuICBjb25zdCBseiA9IHNpemVbMl0gKiAzIC8gNDtcbiAgY29uc3QgayA9IChzaXplWzBdICogc2l6ZVswXSArIHNpemVbMV0gKiBzaXplWzFdICsgc2l6ZVsyXSAqIHNpemVbMl0pIC8gNDtcbiAgY29uc3QgZDIgPSAoeCAtIGx4KSAqICh4IC0gbHgpICsgKHkgLSBseSkgKiAoeSAtIGx5KSArICh6IC0gbHopICogKHogLSBseik7XG4gIGNvbnN0IHYgPSBNYXRoLmZsb29yKGxvd2VzdCArIChoaWdoZXN0IC0gbG93ZXN0KSAqIGsgLyAoayArIGQyKSk7XG4gIHJldHVybiBNYXRoLm1heCgwLCBNYXRoLm1pbigyNTUsIHYpKTtcbn1cblxuLyoqXG4gKiBUaGUgbGlnaHRtYXAgb2Ygb25lIGZhY2U6IChleHRlbnRfcyAvIDE2ICsgMSkgeCAoZXh0ZW50X3QgLyAxNiArIDEpIGJ5dGVzXG4gKiAoQ2FsY1N1cmZhY2VFeHRlbnRzKSwgb25lIHBlciAxNiB1bml0cy5cbiAqL1xuZnVuY3Rpb24gbGlnaHRtYXAoZGVzYywgZmFjZSwgaW5mbykge1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheShmYWNlLnNhbXBsZXNbMF0gKiBmYWNlLnNhbXBsZXNbMV0pO1xuICBmb3IgKGxldCBqID0gMDsgaiA8IGZhY2Uuc2FtcGxlc1sxXTsgaisrKSB7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBmYWNlLnNhbXBsZXNbMF07IGkrKykge1xuICAgICAgY29uc3QgcCA9IFswLCAwLCAwXTtcbiAgICAgIHBbZmFjZS5heGlzXSA9IGZhY2UuZGlzdDtcbiAgICAgIHBbaW5mby5zWzBdXSA9IGluZm8uc1sxXSAqIChmYWNlLnRleHR1cmVtaW5zWzBdICsgaSAqIDE2KTtcbiAgICAgIHBbaW5mby50WzBdXSA9IGluZm8udFsxXSAqIChmYWNlLnRleHR1cmVtaW5zWzFdICsgaiAqIDE2KTtcbiAgICAgIG91dFtqICogZmFjZS5zYW1wbGVzWzBdICsgaV0gPSBSb29tX0xpZ2h0KGRlc2MsIHBbMF0sIHBbMV0sIHBbMl0pO1xuICAgIH1cbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG4vKiogVGhlIGVudGl0aWVzIGx1bXAncyB0ZXh0OyB0aG9zZSB3aXRoIGEgYm94IGFyZSB0aGUgYnJ1c2ggbW9kZWxzLCBpbiB0dXJuICovXG5mdW5jdGlvbiBlbnRpdHlUZXh0KGRlc2MsIGVudGl0aWVzKSB7XG4gIGNvbnN0IGt2ID0gKHBhaXJzKSA9PlxuICAgIFwie1xcblwiICsgcGFpcnMubWFwKChbaywgdl0pID0+ICdcIicgKyBrICsgJ1wiIFwiJyArIHYgKyAnXCJcXG4nKS5qb2luKFwiXCIpICsgXCJ9XFxuXCI7XG4gIGxldCB0ZXh0ID0ga3YoW1tcImNsYXNzbmFtZVwiLCBcIndvcmxkc3Bhd25cIl0sIFtcIm1lc3NhZ2VcIiwgZGVzYy50aXRsZV1dKTtcbiAgdGV4dCArPSBrdihbXG4gICAgW1wiY2xhc3NuYW1lXCIsIFwiaW5mb19wbGF5ZXJfc3RhcnRcIl0sXG4gICAgW1wib3JpZ2luXCIsIGRlc2Muc3RhcnQub3JpZ2luLmpvaW4oXCIgXCIpXSxcbiAgICBbXCJhbmdsZVwiLCBTdHJpbmcoZGVzYy5zdGFydC5hbmdsZSldLFxuICBdKTtcbiAgaWYgKGRlc2Muc3Bhd25zICE9PSB1bmRlZmluZWQpIHtcbiAgICBjb25zdCBwb2ludCA9IChjbGFzc25hbWUsIG9yaWdpbikgPT5cbiAgICAgIGt2KFtcbiAgICAgICAgW1wiY2xhc3NuYW1lXCIsIGNsYXNzbmFtZV0sXG4gICAgICAgIFtcIm9yaWdpblwiLCBvcmlnaW4uam9pbihcIiBcIildLFxuICAgICAgICBbXCJhbmdsZVwiLCBTdHJpbmcoZGVzYy5zdGFydC5hbmdsZSldLFxuICAgICAgXSk7XG4gICAgZm9yIChjb25zdCBvcmlnaW4gb2YgZGVzYy5zcGF3bnMpIHtcbiAgICAgIHRleHQgKz0gcG9pbnQoXCJpbmZvX3BsYXllcl9jb29wXCIsIG9yaWdpbik7XG4gICAgfVxuICAgIGZvciAoY29uc3Qgb3JpZ2luIG9mIFtkZXNjLnN0YXJ0Lm9yaWdpbiwgLi4uZGVzYy5zcGF3bnNdKSB7XG4gICAgICB0ZXh0ICs9IHBvaW50KFwiaW5mb19wbGF5ZXJfZGVhdGhtYXRjaFwiLCBvcmlnaW4pO1xuICAgIH1cbiAgfVxuICBsZXQgbW9kZWwgPSAwO1xuICBmb3IgKGNvbnN0IGUgb2YgZW50aXRpZXMpIHtcbiAgICBjb25zdCBwYWlycyA9IE9iamVjdC5lbnRyaWVzKGUua2V5cyk7XG4gICAgaWYgKGUubWlucyAhPT0gdW5kZWZpbmVkKSBwYWlycy5wdXNoKFtcIm1vZGVsXCIsIFwiKlwiICsgKyttb2RlbF0pO1xuICAgIHRleHQgKz0ga3YocGFpcnMpO1xuICB9XG4gIHJldHVybiB0ZXh0O1xufVxuXG4vKipcbiAqIGRlc2M6IGEgY2hlY2tlZCBkZXNjcmlwdGlvbiAoUm9vbV9QYXJzZSkuIGV4dHJhOiBtb3JlIGVudGl0aWVzLCBmb3IgdGVzdHMsXG4gKiBlYWNoIHsga2V5cywgbWlucywgbWF4cyB9LCB3aXRoIG1pbnMgYW5kIG1heHMgZm9yIGEgYnJ1c2ggbW9kZWwgb2YgdGhhdCBib3guXG4gKiBSZXR1cm5zIHRoZSBCU1AyOSBmaWxlJ3MgYnl0ZXMuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBSb29tX0J1aWxkKGRlc2MsIGV4dHJhID0gW10pIHtcbiAgY29uc3QgZW50aXRpZXMgPSBkZXNjLmV4aXQgPT09IHVuZGVmaW5lZCA/IGV4dHJhIDogW3tcbiAgICBrZXlzOiB7IGNsYXNzbmFtZTogXCJ0cmlnZ2VyX2NoYW5nZWxldmVsXCIsIG1hcDogZGVzYy5leGl0Lm1hcCB9LFxuICAgIG1pbnM6IGRlc2MuZXhpdC5taW5zLFxuICAgIG1heHM6IGRlc2MuZXhpdC5tYXhzLFxuICB9LCAuLi5leHRyYV07XG4gIGNvbnN0IHNpemUgPSBkZXNjLnNpemU7XG4gIGNvbnN0IHplcm8gPSBbMCwgMCwgMF07XG4gIGNvbnN0IHBsYW5lcyA9IG5ldyBQbGFuZXMoKTtcbiAgY29uc3QgZ2VvbWV0cnkgPSBuZXcgR2VvbWV0cnkoKTtcblxuICAvLyBUaGUgZmFjZXMsIHNpeCB3YWxscyBpbiB0cmVlIG9yZGVyLCB0aWxlIGJ5IHRpbGVcbiAgY29uc3QgZmFjZXMgPSBbXTtcbiAgY29uc3Qgbm9kZUZhY2VzID0gW107IC8vIFsgZmlyc3RmYWNlLCBudW1mYWNlcyBdIHBlciBub2RlXG4gIGNvbnN0IHRleHR1cmVzID0gW01hcHRleF9GbG9vcigpLCBNYXB0ZXhfV2FsbCgpXTtcbiAgY29uc3QgdGV4aW5mb09mID0gKGF4aXMpID0+IGF4aXMgPT09IDIgPyAyIDogYXhpcztcbiAgZm9yIChsZXQgbiA9IDA7IG4gPCA2OyBuKyspIHtcbiAgICBjb25zdCBheGlzID0gbiA+PiAxO1xuICAgIGNvbnN0IGhpZ2ggPSAobiAmIDEpID09PSAxO1xuICAgIGNvbnN0IGRpc3QgPSBoaWdoID8gc2l6ZVtheGlzXSA6IDA7XG4gICAgY29uc3QgcGxhbmVudW0gPSBwbGFuZXMuZ2V0KGF4aXMsIGRpc3QpO1xuICAgIGNvbnN0IHUgPSAoYXhpcyArIDEpICUgMztcbiAgICBjb25zdCB2ID0gKGF4aXMgKyAyKSAlIDM7XG4gICAgY29uc3QgaW5mbyA9IFRFWElORk9TW3RleGluZm9PZihheGlzKV07XG4gICAgY29uc3QgZmlyc3RmYWNlID0gZmFjZXMubGVuZ3RoO1xuICAgIGZvciAobGV0IHYwID0gMDsgdjAgPCBzaXplW3ZdOyB2MCArPSBST09NX1RJTEUpIHtcbiAgICAgIGZvciAobGV0IHUwID0gMDsgdTAgPCBzaXplW3VdOyB1MCArPSBST09NX1RJTEUpIHtcbiAgICAgICAgY29uc3QgdTEgPSBNYXRoLm1pbih1MCArIFJPT01fVElMRSwgc2l6ZVt1XSk7XG4gICAgICAgIGNvbnN0IHYxID0gTWF0aC5taW4odjAgKyBST09NX1RJTEUsIHNpemVbdl0pO1xuICAgICAgICBjb25zdCBhdCA9IChwdSwgcHYpID0+IHtcbiAgICAgICAgICBjb25zdCBwID0gWzAsIDAsIDBdO1xuICAgICAgICAgIHBbYXhpc10gPSBkaXN0O1xuICAgICAgICAgIHBbdV0gPSBwdTtcbiAgICAgICAgICBwW3ZdID0gcHY7XG4gICAgICAgICAgcmV0dXJuIHA7XG4gICAgICAgIH07XG4gICAgICAgIC8vIHUgeCB2IGlzICtheGlzLCBzbyBwMDAgcDEwIHAxMSBwMDEgcnVucyBjb3VudGVyLWNsb2Nrd2lzZSBzZWVuIGZyb21cbiAgICAgICAgLy8gK2F4aXMuIFF1YWtlJ3MgZmFjZXMgcnVuIGNsb2Nrd2lzZSBzZWVuIGZyb20gdGhlIGZyb250OiB0aGUgZnJvbnRcbiAgICAgICAgLy8gb2YgYSBsb3cgd2FsbCBmYWNlcyArYXhpcywgYSBoaWdoIHdhbGwncyBmYWNlcyAtYXhpcyAoc2lkZSAxKS5cbiAgICAgICAgY29uc3QgY2N3ID0gW2F0KHUwLCB2MCksIGF0KHUxLCB2MCksIGF0KHUxLCB2MSksIGF0KHUwLCB2MSldO1xuICAgICAgICBjb25zdCBwb2ludHMgPSBoaWdoID8gY2N3IDogW2Njd1swXSwgY2N3WzNdLCBjY3dbMl0sIGNjd1sxXV07XG5cbiAgICAgICAgLy8gVGhlIGV4dGVudHMgQ2FsY1N1cmZhY2VFeHRlbnRzIHdpbGwgY29tcHV0ZSwgZnJvbSB0aGUgc2FtZSBwb2ludHNcbiAgICAgICAgY29uc3QgdGV4dHVyZW1pbnMgPSBbMCwgMF07XG4gICAgICAgIGNvbnN0IHNhbXBsZXMgPSBbMCwgMF07XG4gICAgICAgIGZvciAobGV0IGMgPSAwOyBjIDwgMjsgYysrKSB7XG4gICAgICAgICAgY29uc3QgYXhpc09mID0gYyA9PT0gMCA/IGluZm8ucyA6IGluZm8udDtcbiAgICAgICAgICBsZXQgbG8gPSBJbmZpbml0eTtcbiAgICAgICAgICBsZXQgaGkgPSAtSW5maW5pdHk7XG4gICAgICAgICAgZm9yIChjb25zdCBwIG9mIHBvaW50cykge1xuICAgICAgICAgICAgY29uc3QgdmFsID0gYXhpc09mWzFdICogcFtheGlzT2ZbMF1dO1xuICAgICAgICAgICAgbG8gPSBNYXRoLm1pbihsbywgdmFsKTtcbiAgICAgICAgICAgIGhpID0gTWF0aC5tYXgoaGksIHZhbCk7XG4gICAgICAgICAgfVxuICAgICAgICAgIGNvbnN0IGJtaW5zID0gTWF0aC5mbG9vcihsbyAvIDE2KTtcbiAgICAgICAgICBjb25zdCBibWF4cyA9IE1hdGguY2VpbChoaSAvIDE2KTtcbiAgICAgICAgICB0ZXh0dXJlbWluc1tjXSA9IGJtaW5zICogMTY7XG4gICAgICAgICAgc2FtcGxlc1tjXSA9IGJtYXhzIC0gYm1pbnMgKyAxO1xuICAgICAgICB9XG4gICAgICAgIGZhY2VzLnB1c2goe1xuICAgICAgICAgIHBsYW5lbnVtOiBwbGFuZW51bSxcbiAgICAgICAgICBzaWRlOiBoaWdoID8gMSA6IDAsXG4gICAgICAgICAgZmlyc3RlZGdlOiBnZW9tZXRyeS5sb29wKHBvaW50cyksXG4gICAgICAgICAgbnVtZWRnZXM6IDQsXG4gICAgICAgICAgdGV4aW5mbzogdGV4aW5mb09mKGF4aXMpLFxuICAgICAgICAgIHN0eWxlczogWzAsIDI1NSwgMjU1LCAyNTVdLFxuICAgICAgICAgIGxpZ2h0b2ZzOiAwLFxuICAgICAgICAgIGF4aXM6IGF4aXMsXG4gICAgICAgICAgZGlzdDogZGlzdCxcbiAgICAgICAgICB0ZXh0dXJlbWluczogdGV4dHVyZW1pbnMsXG4gICAgICAgICAgc2FtcGxlczogc2FtcGxlcyxcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgfVxuICAgIG5vZGVGYWNlcy5wdXNoKFtmaXJzdGZhY2UsIGZhY2VzLmxlbmd0aCAtIGZpcnN0ZmFjZV0pO1xuICB9XG5cbiAgY29uc3QgbWFwcyA9IFtdO1xuICBsZXQgbGlnaHRCeXRlcyA9IDA7XG4gIGZvciAoY29uc3QgZiBvZiBmYWNlcykge1xuICAgIGNvbnN0IG0gPSBsaWdodG1hcChkZXNjLCBmLCBURVhJTkZPU1tmLnRleGluZm9dKTtcbiAgICBmLmxpZ2h0b2ZzID0gbGlnaHRCeXRlcztcbiAgICBsaWdodEJ5dGVzICs9IG0ubGVuZ3RoO1xuICAgIG1hcHMucHVzaChtKTtcbiAgfVxuICBjb25zdCBsaWdodGluZyA9IG5ldyBVaW50OEFycmF5KGxpZ2h0Qnl0ZXMpO1xuICBsZXQgb2ZzID0gMDtcbiAgZm9yIChjb25zdCBtIG9mIG1hcHMpIHtcbiAgICBsaWdodGluZy5zZXQobSwgb2ZzKTtcbiAgICBvZnMgKz0gbS5sZW5ndGg7XG4gIH1cblxuICAvLyBIdWxsIDA6IHRoZSBub2Rlcy4gVGhlIHdvcmxkJ3MgY2hhaW4gZmlyc3QsIHRoZW4gdGhlIGJveGVzJy5cbiAgY29uc3Qgcm9vbSA9IGJveFBsYW5lcyh6ZXJvLCBzaXplLCB0cnVlLCBudWxsKTtcbiAgY29uc3Qgbm9kZXMgPSBjaGFpbihcbiAgICBwbGFuZXMsXG4gICAgcm9vbSxcbiAgICAtMSAtIExFQUZfU09MSUQsXG4gICAgLTEgLSBMRUFGX0VNUFRZLFxuICAgIChuKSA9PiBuLFxuICApLm1hcCgoW3BsYW5lbnVtLCBmcm9udCwgYmFja10sIG4pID0+ICh7XG4gICAgcGxhbmVudW06IHBsYW5lbnVtLFxuICAgIGNoaWxkcmVuOiBbZnJvbnQsIGJhY2tdLFxuICAgIG1pbnM6IHplcm8sXG4gICAgbWF4czogc2l6ZSxcbiAgICBmaXJzdGZhY2U6IG5vZGVGYWNlc1tuXVswXSxcbiAgICBudW1mYWNlczogbm9kZUZhY2VzW25dWzFdLFxuICB9KSk7XG5cbiAgLy8gSHVsbHMgMSBhbmQgMjogYSBjaGFpbiBvZiBzaXggY2xpcG5vZGVzIGVhY2gsIHRoZSB3b3JsZCdzLCB0aGVuIHRoZSBib3hlcydcbiAgY29uc3QgY2xpcG5vZGVzID0gW107XG4gIGNvbnN0IGFkZEh1bGwgPSAoYm94LCByb29tLCBodWxsKSA9PiB7XG4gICAgY29uc3QgZmlyc3QgPSBjbGlwbm9kZXMubGVuZ3RoO1xuICAgIGNvbnN0IGNvbnRlbnRzID0gcm9vbSA/XG4gICAgICBbYnNwZmlsZS5DT05URU5UU19TT0xJRCwgYnNwZmlsZS5DT05URU5UU19FTVBUWV0gOlxuICAgICAgW2JzcGZpbGUuQ09OVEVOVFNfRU1QVFksIGJzcGZpbGUuQ09OVEVOVFNfU09MSURdO1xuICAgIGZvciAoXG4gICAgICBjb25zdCBjIG9mIGNoYWluKFxuICAgICAgICBwbGFuZXMsXG4gICAgICAgIGJveFBsYW5lcyhib3hbMF0sIGJveFsxXSwgcm9vbSwgaHVsbCksXG4gICAgICAgIGNvbnRlbnRzWzBdLFxuICAgICAgICBjb250ZW50c1sxXSxcbiAgICAgICAgKG4pID0+IGZpcnN0ICsgbixcbiAgICAgIClcbiAgICApIHtcbiAgICAgIGNsaXBub2Rlcy5wdXNoKGMpO1xuICAgIH1cbiAgICByZXR1cm4gZmlyc3Q7XG4gIH07XG4gIGNvbnN0IHdvcmxkID0gW3plcm8sIHNpemVdO1xuICBjb25zdCBtb2RlbHMgPSBbe1xuICAgIG1pbnM6IHplcm8sXG4gICAgbWF4czogc2l6ZSxcbiAgICBvcmlnaW46IHplcm8sXG4gICAgaGVhZG5vZGU6IFswLCBhZGRIdWxsKHdvcmxkLCB0cnVlLCBST09NX0hVTExTWzFdKSwgMCwgMF0sXG4gICAgdmlzbGVhZnM6IDEsXG4gICAgZmlyc3RmYWNlOiAwLFxuICAgIG51bWZhY2VzOiBmYWNlcy5sZW5ndGgsXG4gIH1dO1xuICBtb2RlbHNbMF0uaGVhZG5vZGVbMl0gPSBhZGRIdWxsKHdvcmxkLCB0cnVlLCBST09NX0hVTExTWzJdKTtcblxuICBmb3IgKGNvbnN0IHsgbWlucywgbWF4cyB9IG9mIGVudGl0aWVzKSB7XG4gICAgaWYgKG1pbnMgPT09IHVuZGVmaW5lZCkgY29udGludWU7XG4gICAgY29uc3QgYm94ID0gW21pbnMsIG1heHNdO1xuICAgIGNvbnN0IGZpcnN0bm9kZSA9IG5vZGVzLmxlbmd0aDtcbiAgICBmb3IgKFxuICAgICAgY29uc3QgW3BsYW5lbnVtLCBmcm9udCwgYmFja10gb2YgY2hhaW4oXG4gICAgICAgIHBsYW5lcyxcbiAgICAgICAgYm94UGxhbmVzKGJveFswXSwgYm94WzFdLCBmYWxzZSwgbnVsbCksXG4gICAgICAgIC0xIC0gTEVBRl9FTVBUWSxcbiAgICAgICAgLTEgLSBMRUFGX1NPTElELFxuICAgICAgICAobikgPT4gZmlyc3Rub2RlICsgbixcbiAgICAgIClcbiAgICApIHtcbiAgICAgIG5vZGVzLnB1c2goe1xuICAgICAgICBwbGFuZW51bTogcGxhbmVudW0sXG4gICAgICAgIGNoaWxkcmVuOiBbZnJvbnQsIGJhY2tdLFxuICAgICAgICBtaW5zOiBtaW5zLFxuICAgICAgICBtYXhzOiBtYXhzLFxuICAgICAgICBmaXJzdGZhY2U6IDAsXG4gICAgICAgIG51bWZhY2VzOiAwLFxuICAgICAgfSk7XG4gICAgfVxuICAgIG1vZGVscy5wdXNoKHtcbiAgICAgIG1pbnM6IG1pbnMsXG4gICAgICBtYXhzOiBtYXhzLFxuICAgICAgb3JpZ2luOiB6ZXJvLFxuICAgICAgaGVhZG5vZGU6IFtcbiAgICAgICAgZmlyc3Rub2RlLFxuICAgICAgICBhZGRIdWxsKGJveCwgZmFsc2UsIFJPT01fSFVMTFNbMV0pLFxuICAgICAgICBhZGRIdWxsKGJveCwgZmFsc2UsIFJPT01fSFVMTFNbMl0pLFxuICAgICAgICAwLFxuICAgICAgXSxcbiAgICAgIHZpc2xlYWZzOiAwLFxuICAgICAgZmlyc3RmYWNlOiAwLFxuICAgICAgbnVtZmFjZXM6IDAsXG4gICAgfSk7XG4gIH1cblxuICByZXR1cm4gd3JpdGVNYXAoZmFsc2UsIHtcbiAgICBwbGFuZXM6IHBsYW5lcy5saXN0LFxuICAgIHZlcnRleGVzOiBnZW9tZXRyeS52ZXJ0ZXhlcyxcbiAgICBlZGdlczogZ2VvbWV0cnkuZWRnZXMsXG4gICAgc3VyZmVkZ2VzOiBnZW9tZXRyeS5zdXJmZWRnZXMsXG4gICAgdGV4aW5mb3M6IFRFWElORk9TLm1hcCgodCkgPT4ge1xuICAgICAgY29uc3QgdmVjcyA9IFtbMCwgMCwgMCwgMF0sIFswLCAwLCAwLCAwXV07XG4gICAgICB2ZWNzWzBdW3Quc1swXV0gPSB0LnNbMV07XG4gICAgICB2ZWNzWzFdW3QudFswXV0gPSB0LnRbMV07XG4gICAgICByZXR1cm4geyB2ZWNzOiB2ZWNzLCBtaXB0ZXg6IHQubWlwdGV4LCBmbGFnczogMCB9O1xuICAgIH0pLFxuICAgIHRleHR1cmVzOiB0ZXh0dXJlcyxcbiAgICBmYWNlczogZmFjZXMsXG4gICAgbWFya3N1cmZhY2VzOiBmYWNlcy5tYXAoKF8sIGkpID0+IGkpLFxuICAgIGxlYWZzOiBbXG4gICAgICB7XG4gICAgICAgIGNvbnRlbnRzOiBic3BmaWxlLkNPTlRFTlRTX1NPTElELFxuICAgICAgICBtaW5zOiB6ZXJvLFxuICAgICAgICBtYXhzOiB6ZXJvLFxuICAgICAgICBmaXJzdG1hcms6IDAsXG4gICAgICAgIG51bW1hcms6IDAsXG4gICAgICAgIGFtYmllbnQ6IFswLCAwLCAwLCAwXSxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIGNvbnRlbnRzOiBic3BmaWxlLkNPTlRFTlRTX0VNUFRZLFxuICAgICAgICBtaW5zOiB6ZXJvLFxuICAgICAgICBtYXhzOiBzaXplLFxuICAgICAgICBmaXJzdG1hcms6IDAsXG4gICAgICAgIG51bW1hcms6IGZhY2VzLmxlbmd0aCxcbiAgICAgICAgYW1iaWVudDogWzAsIDAsIDAsIDBdLFxuICAgICAgfSxcbiAgICBdLFxuICAgIG5vZGVzOiBub2RlcyxcbiAgICBjbGlwbm9kZXM6IGNsaXBub2RlcyxcbiAgICB2aXNsZWFmczogMSxcbiAgICBsaWdodGluZzogbGlnaHRpbmcsXG4gICAgZW50aXRpZXM6IGVudGl0eVRleHQoZGVzYywgZW50aXRpZXMpLFxuICAgIG1vZGVsczogbW9kZWxzLFxuICB9KTtcbn1cblxuLyoqXG4gKiBBIHRvcC1kb3duIHNrZXRjaCBvZiBhIHJvb20sIG9uZSBwaXhlbCBwZXIgMiB1bml0cywgK3kgdXAsIGluIHBhbGV0dGVcbiAqIGluZGljZXMgb2YgdGhlIGJsdWUtZ3JleSByYW1wOiB0aGUgZmxvb3Igd2l0aCBpdHMgdGlsZSBzZWFtcywgdGhlIHdhbGxzLCB0aGVcbiAqIGV4aXQgYm94IGFuZCB0aGUgcGxheWVyIHN0YXJ0IHdpdGggaXRzIGZhY2luZyAoZm9yIGJhc2UtcmVuZGVyOyBub3QgcGFydCBvZlxuICogdGhlIHBhaykuIFJldHVybnMgYW4gSW1hZ2UuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBSb29tX1NrZXRjaChkZXNjKSB7XG4gIGNvbnN0IG1hcmdpbiA9IDg7XG4gIGNvbnN0IHcgPSBkZXNjLnNpemVbMF0gLyAyO1xuICBjb25zdCBoID0gZGVzYy5zaXplWzFdIC8gMjtcbiAgY29uc3QgaW1hZ2UgPSBuZXcgSW1hZ2UodyArIG1hcmdpbiAqIDIsIGggKyBtYXJnaW4gKiAyLCAzMyk7XG4gIC8vIG1hcCAoeCwgeSkgdG8gYSBwaXhlbDogeSBydW5zIHVwXG4gIGNvbnN0IHB4ID0gKHgpID0+IG1hcmdpbiArIE1hdGguZmxvb3IoeCAvIDIpO1xuICBjb25zdCBweSA9ICh5KSA9PiBtYXJnaW4gKyBoIC0gTWF0aC5mbG9vcih5IC8gMik7XG4gIGltYWdlLnJlY3QobWFyZ2luLCBtYXJnaW4sIG1hcmdpbiArIHcsIG1hcmdpbiArIGgsIDM3KTtcbiAgZm9yIChsZXQgeCA9IDA7IHggPD0gZGVzYy5zaXplWzBdOyB4ICs9IFJPT01fVElMRSkge1xuICAgIGltYWdlLnJlY3QocHgoeCksIG1hcmdpbiwgcHgoeCkgKyAxLCBtYXJnaW4gKyBoLCAzNSk7XG4gIH1cbiAgZm9yIChsZXQgeSA9IDA7IHkgPD0gZGVzYy5zaXplWzFdOyB5ICs9IFJPT01fVElMRSkge1xuICAgIGltYWdlLnJlY3QobWFyZ2luLCBweSh5KSwgbWFyZ2luICsgdywgcHkoeSkgKyAxLCAzNSk7XG4gIH1cbiAgaWYgKGRlc2MuZXhpdCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgaW1hZ2UucmVjdChcbiAgICAgIHB4KGRlc2MuZXhpdC5taW5zWzBdKSxcbiAgICAgIHB5KGRlc2MuZXhpdC5tYXhzWzFdKSxcbiAgICAgIHB4KGRlc2MuZXhpdC5tYXhzWzBdKSxcbiAgICAgIHB5KGRlc2MuZXhpdC5taW5zWzFdKSxcbiAgICAgIDEwMyxcbiAgICApO1xuICB9XG4gIC8vIHRoZSB3YWxscywgb3ZlciB0aGUgZWRnZVxuICBpbWFnZS5yZWN0KG1hcmdpbiAtIDMsIG1hcmdpbiAtIDMsIG1hcmdpbiArIHcgKyAzLCBtYXJnaW4sIDQ0KTtcbiAgaW1hZ2UucmVjdChtYXJnaW4gLSAzLCBtYXJnaW4gKyBoLCBtYXJnaW4gKyB3ICsgMywgbWFyZ2luICsgaCArIDMsIDQ0KTtcbiAgaW1hZ2UucmVjdChtYXJnaW4gLSAzLCBtYXJnaW4sIG1hcmdpbiwgbWFyZ2luICsgaCwgNDQpO1xuICBpbWFnZS5yZWN0KG1hcmdpbiArIHcsIG1hcmdpbiwgbWFyZ2luICsgdyArIDMsIG1hcmdpbiArIGgsIDQ0KTtcbiAgLy8gdGhlIHN0YXJ0OiBhIHNxdWFyZSwgYW5kIGEgbGluZSBvZiBpdHMgYW5nbGUgKDAgZWFzdCwgOTAgbm9ydGgpXG4gIGNvbnN0IFtzeCwgc3ldID0gZGVzYy5zdGFydC5vcmlnaW47XG4gIGltYWdlLnJlY3QocHgoc3gpIC0gMywgcHkoc3kpIC0gMywgcHgoc3gpICsgNCwgcHkoc3kpICsgNCwgMTUpO1xuICBjb25zdCBkaXJzID0geyAwOiBbMSwgMF0sIDkwOiBbMCwgMV0sIDE4MDogWy0xLCAwXSwgMjcwOiBbMCwgLTFdIH07XG4gIGNvbnN0IGRpciA9IGRpcnNbKChkZXNjLnN0YXJ0LmFuZ2xlICUgMzYwKSArIDM2MCkgJSAzNjBdO1xuICBpZiAoZGlyICE9PSB1bmRlZmluZWQpIHtcbiAgICBmb3IgKGxldCBpID0gNDsgaSA8IDEyOyBpKyspIHtcbiAgICAgIGltYWdlLnNldChweChzeCkgKyBkaXJbMF0gKiBpLCBweShzeSkgLSBkaXJbMV0gKiBpLCAxNSk7XG4gICAgfVxuICB9XG4gIHJldHVybiBpbWFnZTtcbn1cbiIsIi8vIFRoZSBiYXNlJ3MgbWFwcyAod2ViLW9ubHkgdG9vbGluZykuIFRoZSBzdGFydCBtYXAgaXMgYSBjb3Vyc2UgbWFkZSBpblxuLy8gVHJlbmNoQnJvb206IGl0cyAubWFwLCBhbmQgdGhlIC5ic3AgYW5kIC5saXQgY29tcGlsZWQgZnJvbSBpdCwgYXJlIGNvbW1pdHRlZC5cbi8vIEVhY2ggY29udGVudC9iYXNlL21hcHMvPG5hbWU+Lmpzb24gaXMgYSByb29tIGRlc2NyaXB0aW9uIGZvciByb29tLmpzLCBidWlsdFxuLy8gaW50byBtYXBzLzxuYW1lPi5ic3AgaW4gdGhlIHBhay4gUGxhaW4gSmF2YVNjcmlwdCB3aXRoIG5vIERlbm8gb3IgTm9kZSBBUEkuXG5cbmltcG9ydCB7IFJvb21fQnVpbGQsIFJvb21fUGFyc2UgfSBmcm9tIFwiLi9yb29tLmpzXCI7XG5cbi8qKlxuICogVGhlIG1hcHMgb2YgdGhlIHBhaywgYXMgdGhleSBhcmUgaW4gaXQuIGBzdGFydGAgaXMgdGhlIHNlcnZlcnMnIGRlZmF1bHRcbiAqIChHRF9NQVBTLmh1YiksIGFuZCBpdHMgZmluaXNoIHN0YXJ0cyBpdCBhZ2FpbjsgYG5leHRgIGlzIGEgcm9vbSB3aG9zZVxuICogdHJpZ2dlcl9jaGFuZ2VsZXZlbCBsZWFkcyB0byBgc3RhcnRgLCBmb3IgdGhlIGNoYW5nZWxldmVsIHRlc3RzLlxuICovXG5leHBvcnQgY29uc3QgQkFTRV9NQVBfTkFNRVMgPSBbXG4gIFwibWFwcy9zdGFydC5ic3BcIixcbiAgXCJtYXBzL25leHQuYnNwXCIsXG5dO1xuXG4vKiogVGhlIG1hcHMgb2YgQkFTRV9NQVBfTkFNRVMgdGhhdCBhcmUgYnVpbHQgZnJvbSBhIHJvb20gZGVzY3JpcHRpb24gKi9cbmV4cG9ydCBjb25zdCBCQVNFX1JPT01fTkFNRVMgPSBbXCJtYXBzL25leHQuYnNwXCJdO1xuXG4vKiogVGhlIGNvbXBpbGVkIHN0YXJ0IG1hcCwgcGFja2VkIGFzIGl0IGlzICovXG5leHBvcnQgY29uc3QgQkFTRV9DT01QSUxFRF9NQVAgPSBbXCJtYXBzL3N0YXJ0LmJzcFwiLCBcIm1hcHMvc3RhcnQubGl0XCJdO1xuXG4vKipcbiAqIFdoYXQgdGhlIHN0YXJ0IG1hcCB3YXMgY29tcGlsZWQgZnJvbSwgbm90IHBhY2tlZDogdGhlIC5tYXAsIGFuZCB0aGUgU0hBLTI1NlxuICogb2YgaXQgYW5kIG9mIEJBU0VfQ09NUElMRURfTUFQLCBzbyB0aGF0IGFuIGVkaXQgd2l0aG91dCBhIGNvbXBpbGUgZmFpbHMgYSB0ZXN0LlxuICovXG5leHBvcnQgY29uc3QgQkFTRV9NQVBfRURJVElORyA9IFtcIm1hcHMvc3RhcnQubWFwXCIsIFwibWFwcy9zdGFydC5zaGEyNTZcIl07XG5cbi8qKiBUaGUgbWFwIHNvdXJjZXMgYSBuYW1lIGluIHRoZSBwYWsgaXMgYnVpbHQgZnJvbSwgYnkgcGF0aCB1bmRlciBjb250ZW50L2Jhc2UvICovXG5leHBvcnQgZnVuY3Rpb24gTWFwX1NvdXJjZU5hbWUoYnNwTmFtZSkge1xuICByZXR1cm4gYnNwTmFtZS5yZXBsYWNlKC9cXC5ic3AkLywgXCIuanNvblwiKTtcbn1cblxuLyoqIFRydWUgZm9yIGEgcGF0aCB1bmRlciBjb250ZW50L2Jhc2UvIHRoYXQgaXMgYSBtYXAgZGVzY3JpcHRpb24gKi9cbmV4cG9ydCBmdW5jdGlvbiBNYXBfSXNTb3VyY2UobmFtZSkge1xuICByZXR1cm4gL15tYXBzXFwvW2EtejAtOV9dK1xcLmpzb24kLy50ZXN0KG5hbWUpO1xufVxuXG4vKiogVGhlIHBhcnNlZCBhbmQgY2hlY2tlZCBkZXNjcmlwdGlvbiBvZiBhIG1hcDogc291cmNlcywgbmFtZSBpbiB0aGUgcGFrICovXG5leHBvcnQgZnVuY3Rpb24gTWFwX0Rlc2NyaWJlKHNvdXJjZXMsIGJzcE5hbWUpIHtcbiAgY29uc3Qgc3JjID0gTWFwX1NvdXJjZU5hbWUoYnNwTmFtZSk7XG4gIGNvbnN0IGJ5dGVzID0gc291cmNlcy5nZXQoc3JjKTtcbiAgaWYgKGJ5dGVzID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihcIk1hcF9CdWlsZDogbWlzc2luZyBcIiArIHNyYyk7XG4gIGxldCBkZXNjO1xuICB0cnkge1xuICAgIGRlc2MgPSBKU09OLnBhcnNlKG5ldyBUZXh0RGVjb2RlcigpLmRlY29kZShieXRlcykpO1xuICB9IGNhdGNoIChlKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwiTWFwX0J1aWxkOiBcIiArIHNyYyArIFwiOiBcIiArIGUubWVzc2FnZSk7XG4gIH1cbiAgcmV0dXJuIFJvb21fUGFyc2Uoc3JjLCBkZXNjKTtcbn1cblxuLyoqXG4gKiBzb3VyY2VzOiB0aGUgTWFwIEJhc2VfQnVpbGQgdGFrZXMuIFJldHVybnMgYW4gYXJyYXkgb2YgeyBuYW1lLCBkYXRhIH0sIHRoZVxuICogQlNQIGZpbGVzIG9mIEJBU0VfUk9PTV9OQU1FUywgaW4gdGhhdCBvcmRlci4gVGhyb3dzIG9uIGEgbWlzc2luZyBvclxuICogbWFsZm9ybWVkIGRlc2NyaXB0aW9uLlxuICovXG5leHBvcnQgZnVuY3Rpb24gTWFwX0J1aWxkKHNvdXJjZXMpIHtcbiAgcmV0dXJuIEJBU0VfUk9PTV9OQU1FUy5tYXAoKG5hbWUpID0+ICh7XG4gICAgbmFtZTogbmFtZSxcbiAgICBkYXRhOiBSb29tX0J1aWxkKE1hcF9EZXNjcmliZShzb3VyY2VzLCBuYW1lKSksXG4gIH0pKTtcbn1cblxuLyoqIHNvdXJjZXMnIHN0YXJ0Lm1hcDogdGhlIG9yaWdpbnMgb2YgaXRzIGVudGl0aWVzIG9mIGEgY2xhc3MsIGluIGl0cyBvcmRlciAqL1xuZXhwb3J0IGZ1bmN0aW9uIE1hcF9TdGFydE9yaWdpbnMoc291cmNlcywgY2xhc3NuYW1lKSB7XG4gIGNvbnN0IG1hcCA9IG5ldyBUZXh0RGVjb2RlcigpLmRlY29kZShzb3VyY2VzLmdldChcIm1hcHMvc3RhcnQubWFwXCIpKTtcbiAgY29uc3Qgb3V0ID0gW107XG4gIGZvciAoY29uc3QgZW50aXR5IG9mIG1hcC5zcGxpdCgnXCJjbGFzc25hbWVcIiBcIicpLnNsaWNlKDEpKSB7XG4gICAgY29uc3Qgb3JpZ2luID0gZW50aXR5Lm1hdGNoKC9cIm9yaWdpblwiIFwiKFteXCJdKilcIi8pO1xuICAgIGlmIChlbnRpdHkuc3RhcnRzV2l0aChjbGFzc25hbWUgKyAnXCInKSA9PT0gZmFsc2UpIGNvbnRpbnVlO1xuICAgIGlmIChvcmlnaW4gIT09IG51bGwpIG91dC5wdXNoKG9yaWdpblsxXS5zcGxpdChcIiBcIikubWFwKE51bWJlcikpO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG4iLCIvLyBXcml0ZXMgYSBRdWFrZSBQQUsgZmlsZSAod2ViLW9ubHkgdG9vbGluZzsgdGhlIGZvcm1hdCBpcyBpZCdzIHBhayBmaWxlcyxcbi8vIHJlYWQgYnkgc3JjL2ZzL2dhbWVfZmlsZXMudHMpOiBcIlBBQ0tcIiwgdGhlIGRpcmVjdG9yeSdzIG9mZnNldCBhbmQgbGVuZ3RoLCB0aGVcbi8vIGZpbGVzJyBieXRlcyBiYWNrIHRvIGJhY2ssIHRoZW4gNjQtYnl0ZSBkaXJlY3RvcnkgZW50cmllcyAoNTYtYnl0ZSBuYW1lLFxuLy8gb2Zmc2V0LCBsZW5ndGgpLlxuLy9cbi8vIERldGVybWluaXN0aWM6IGVudHJpZXMgYXJlIHNvcnRlZCBieSBuYW1lIChVVEYtMTYgY29kZSB1bml0IG9yZGVyLCBuZXZlciBhXG4vLyBsb2NhbGUncyksIHRoZSBmaWxlcyBmb2xsb3cgaW4gdGhhdCBvcmRlciB3aXRoIG5vIHBhZGRpbmcsIGFuZCBub3RoaW5nXG4vLyBjYXJyaWVzIGEgdGltZXN0YW1wLCBzbyB0aGUgc2FtZSBlbnRyaWVzIGFsd2F5cyBnaXZlIHRoZSBzYW1lIGJ5dGVzLlxuLy9cbi8vIFBsYWluIEphdmFTY3JpcHQgd2l0aCBubyBEZW5vIG9yIE5vZGUgQVBJLCBzbyB0ZXN0cyAoRGVubykgYW5kIHRvb2xzIChOb2RlKVxuLy8gY2FuIGJvdGggaW1wb3J0IGl0LlxuXG4vKiogVGhlIGxvbmdlc3QgbmFtZSBhIHBhayBkaXJlY3RvcnkgZW50cnkgaG9sZHMsIHdpdGggaXRzIG51bGwgKi9cbmV4cG9ydCBjb25zdCBQQUtfTkFNRV9CWVRFUyA9IDU2O1xuXG5jb25zdCBIRUFERVJfQllURVMgPSAxMjtcbmNvbnN0IEVOVFJZX0JZVEVTID0gNjQ7XG5cbi8qKlxuICogQnVpbGRzIGEgcGFrIGZyb20gZW50cmllcywgYW4gYXJyYXkgb2YgeyBuYW1lLCBkYXRhIH0gKGRhdGEgYSBVaW50OEFycmF5O1xuICogbmFtZSBhbiBBU0NJSSBwYXRoIHdpdGggZm9yd2FyZCBzbGFzaGVzKS4gVGhyb3dzIG9uIGFuIGVtcHR5LCBvdmVyLWxvbmcsXG4gKiBub24tQVNDSUkgb3IgZHVwbGljYXRlIG5hbWUuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBQYWtfV3JpdGUoZW50cmllcykge1xuICBjb25zdCBzb3J0ZWQgPSBlbnRyaWVzLnNsaWNlKCkuc29ydCgoYSwgYikgPT5cbiAgICBhLm5hbWUgPCBiLm5hbWUgPyAtMSA6IGEubmFtZSA+IGIubmFtZSA/IDEgOiAwXG4gICk7XG5cbiAgbGV0IHRvdGFsID0gSEVBREVSX0JZVEVTO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IHNvcnRlZC5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IG5hbWUgPSBzb3J0ZWRbaV0ubmFtZTtcbiAgICBpZiAoIS9eW1xceDIxLVxceDdlXSskLy50ZXN0KG5hbWUpIHx8IG5hbWUubGVuZ3RoID49IFBBS19OQU1FX0JZVEVTKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJQYWtfV3JpdGU6IGJhZCBlbnRyeSBuYW1lIFwiICsgSlNPTi5zdHJpbmdpZnkobmFtZSkpO1xuICAgIH1cbiAgICBpZiAoaSA+IDAgJiYgc29ydGVkW2kgLSAxXS5uYW1lID09PSBuYW1lKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJQYWtfV3JpdGU6IGR1cGxpY2F0ZSBlbnRyeSBcIiArIG5hbWUpO1xuICAgIH1cbiAgICB0b3RhbCArPSBzb3J0ZWRbaV0uZGF0YS5ieXRlTGVuZ3RoO1xuICB9XG5cbiAgY29uc3QgZGlyb2ZzID0gdG90YWw7XG4gIGNvbnN0IGRpcmxlbiA9IHNvcnRlZC5sZW5ndGggKiBFTlRSWV9CWVRFUztcbiAgY29uc3Qgb3V0ID0gbmV3IFVpbnQ4QXJyYXkoZGlyb2ZzICsgZGlybGVuKTtcbiAgY29uc3QgdmlldyA9IG5ldyBEYXRhVmlldyhvdXQuYnVmZmVyKTtcbiAgb3V0LnNldChbMHg1MCwgMHg0MSwgMHg0MywgMHg0Yl0pOyAvLyBcIlBBQ0tcIlxuICB2aWV3LnNldEludDMyKDQsIGRpcm9mcywgdHJ1ZSk7XG4gIHZpZXcuc2V0SW50MzIoOCwgZGlybGVuLCB0cnVlKTtcblxuICBsZXQgcG9zID0gSEVBREVSX0JZVEVTO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IHNvcnRlZC5sZW5ndGg7IGkrKykge1xuICAgIGNvbnN0IHsgbmFtZSwgZGF0YSB9ID0gc29ydGVkW2ldO1xuICAgIG91dC5zZXQoZGF0YSwgcG9zKTtcbiAgICBjb25zdCBlbnRyeSA9IGRpcm9mcyArIGkgKiBFTlRSWV9CWVRFUztcbiAgICBmb3IgKGxldCBqID0gMDsgaiA8IG5hbWUubGVuZ3RoOyBqKyspIG91dFtlbnRyeSArIGpdID0gbmFtZS5jaGFyQ29kZUF0KGopO1xuICAgIHZpZXcuc2V0SW50MzIoZW50cnkgKyA1NiwgcG9zLCB0cnVlKTtcbiAgICB2aWV3LnNldEludDMyKGVudHJ5ICsgNjAsIGRhdGEuYnl0ZUxlbmd0aCwgdHJ1ZSk7XG4gICAgcG9zICs9IGRhdGEuYnl0ZUxlbmd0aDtcbiAgfVxuXG4gIHJldHVybiBvdXQ7XG59XG4iLCIvLyBBIGRlZmxhdGUgY29tcHJlc3NvciAoUkZDIDE5NTEsIG9uZSBibG9jayBvZiBmaXhlZCBIdWZmbWFuIGNvZGVzLCBncmVlZHlcbi8vIExaNzcpIGluIGEgemxpYiBzdHJlYW0gKFJGQyAxOTUwKSwgZm9yIHRoZSBQTkdzIGNvbnRlbnQvYmFzZS9nZW4vIHNoaXBzXG4vLyAod2ViLW9ubHkgdG9vbGluZykuIENvbXByZXNzaW9uU3RyZWFtJ3MgYnl0ZXMgZGlmZmVyIGJldHdlZW4gcnVudGltZXMgYW5kXG4vLyB6bGliIHZlcnNpb25zOyB0aGVzZSBhcmUgaW50ZWdlciBhcml0aG1ldGljIG9ubHksIHNvIHRoZSBzYW1lIGV2ZXJ5d2hlcmUuXG5cbmNvbnN0IFdJTkRPVyA9IDMyNzY4O1xuY29uc3QgTUlOX01BVENIID0gMztcbmNvbnN0IE1BWF9NQVRDSCA9IDI1ODtcbi8qKiBIb3cgbWFueSBlYXJsaWVyIHBsYWNlcyB3aXRoIHRoZSBzYW1lIGhhc2ggYXJlIHRyaWVkICovXG5jb25zdCBNQVhfQ0hBSU4gPSAxMjg7XG5jb25zdCBIQVNIX1NJWkUgPSAzMjc2ODtcblxuLy8gdGhlIGxlbmd0aCBhbmQgZGlzdGFuY2UgY29kZXM6IGVhY2ggY29kZSdzIGZpcnN0IHZhbHVlIGFuZCBleHRyYSBiaXRzXG5jb25zdCBMRU5HVEhfQkFTRSA9IFtcbiAgLi4uWzMsIDQsIDUsIDYsIDcsIDgsIDksIDEwLCAxMSwgMTMsIDE1LCAxNywgMTksIDIzLCAyNywgMzFdLFxuICAuLi5bMzUsIDQzLCA1MSwgNTksIDY3LCA4MywgOTksIDExNSwgMTMxLCAxNjMsIDE5NSwgMjI3LCAyNThdLFxuXTtcbmNvbnN0IExFTkdUSF9FWFRSQSA9IFtcbiAgLi4uWzAsIDAsIDAsIDAsIDAsIDAsIDAsIDAsIDEsIDEsIDEsIDEsIDIsIDIsIDIsIDJdLFxuICAuLi5bMywgMywgMywgMywgNCwgNCwgNCwgNCwgNSwgNSwgNSwgNSwgMF0sXG5dO1xuY29uc3QgRElTVF9CQVNFID0gW1xuICAuLi5bMSwgMiwgMywgNCwgNSwgNywgOSwgMTMsIDE3LCAyNSwgMzMsIDQ5LCA2NSwgOTcsIDEyOSwgMTkzXSxcbiAgLi4uWzI1NywgMzg1LCA1MTMsIDc2OSwgMTAyNSwgMTUzNywgMjA0OSwgMzA3MywgNDA5NywgNjE0NV0sXG4gIC4uLls4MTkzLCAxMjI4OSwgMTYzODUsIDI0NTc3XSxcbl07XG5jb25zdCBESVNUX0VYVFJBID0gW1xuICAuLi5bMCwgMCwgMCwgMCwgMSwgMSwgMiwgMiwgMywgMywgNCwgNCwgNSwgNSwgNiwgNl0sXG4gIC4uLls3LCA3LCA4LCA4LCA5LCA5LCAxMCwgMTAsIDExLCAxMSwgMTIsIDEyLCAxMywgMTNdLFxuXTtcblxuLyoqIFRoZSBpbmRleCBvZiB0aGUgbGFzdCBiYXNlIHRoYXQgaXMgbm90IGFib3ZlIHZhbHVlICovXG5mdW5jdGlvbiBjb2RlKGJhc2VzLCB2YWx1ZSkge1xuICBsZXQgaSA9IGJhc2VzLmxlbmd0aCAtIDE7XG4gIHdoaWxlIChiYXNlc1tpXSA+IHZhbHVlKSBpLS07XG4gIHJldHVybiBpO1xufVxuXG4vKiogQnl0ZXMgd3JpdHRlbiBhIGZldyBiaXRzIGF0IGEgdGltZSwgdGhlIGZpcnN0IGJpdCBsb3dlc3QgKi9cbmNsYXNzIEJpdHMge1xuICBjb25zdHJ1Y3RvcihjYXBhY2l0eSkge1xuICAgIHRoaXMub3V0ID0gbmV3IFVpbnQ4QXJyYXkoY2FwYWNpdHkpO1xuICAgIHRoaXMubGVuZ3RoID0gMDtcbiAgICB0aGlzLmhvbGQgPSAwO1xuICAgIHRoaXMuaGVsZCA9IDA7XG4gIH1cblxuICBieXRlKHZhbHVlKSB7XG4gICAgdGhpcy5vdXRbdGhpcy5sZW5ndGgrK10gPSB2YWx1ZTtcbiAgfVxuXG4gIC8qKiBjb3VudCAoYXQgbW9zdCAxNikgbG93IGJpdHMgb2YgdmFsdWUsIGl0cyBsb3dlc3QgZmlyc3QgKi9cbiAgcHV0KHZhbHVlLCBjb3VudCkge1xuICAgIHRoaXMuaG9sZCB8PSB2YWx1ZSA8PCB0aGlzLmhlbGQ7XG4gICAgdGhpcy5oZWxkICs9IGNvdW50O1xuICAgIHdoaWxlICh0aGlzLmhlbGQgPj0gOCkge1xuICAgICAgdGhpcy5ieXRlKHRoaXMuaG9sZCAmIDI1NSk7XG4gICAgICB0aGlzLmhvbGQgPj4+PSA4O1xuICAgICAgdGhpcy5oZWxkIC09IDg7XG4gICAgfVxuICB9XG5cbiAgLyoqIEEgSHVmZm1hbiBjb2RlLCB3aGljaCBnb2VzIGhpZ2hlc3QgYml0IGZpcnN0ICovXG4gIGh1ZmZtYW4odmFsdWUsIGNvdW50KSB7XG4gICAgbGV0IHJldmVyc2VkID0gMDtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGNvdW50OyBpKyspIHtcbiAgICAgIHJldmVyc2VkID0gKHJldmVyc2VkIDw8IDEpIHwgKCh2YWx1ZSA+PiBpKSAmIDEpO1xuICAgIH1cbiAgICB0aGlzLnB1dChyZXZlcnNlZCwgY291bnQpO1xuICB9XG5cbiAgLyoqIEEgbGl0ZXJhbCwgYSBsZW5ndGggY29kZSBvciB0aGUgZW5kIG9mIGJsb2NrLCB3aXRoIHRoZSBmaXhlZCBjb2RlcyAqL1xuICBzeW1ib2wocykge1xuICAgIGlmIChzIDwgMTQ0KSB0aGlzLmh1ZmZtYW4oMHgzMCArIHMsIDgpO1xuICAgIGVsc2UgaWYgKHMgPCAyNTYpIHRoaXMuaHVmZm1hbigweDE5MCArIHMgLSAxNDQsIDkpO1xuICAgIGVsc2UgaWYgKHMgPCAyODApIHRoaXMuaHVmZm1hbihzIC0gMjU2LCA3KTtcbiAgICBlbHNlIHRoaXMuaHVmZm1hbigweGMwICsgcyAtIDI4MCwgOCk7XG4gIH1cbn1cblxuLyoqIGJ5dGVzIGFzIGEgemxpYiBzdHJlYW0gKi9cbmV4cG9ydCBmdW5jdGlvbiBEZWZsYXRlX1psaWIoYnl0ZXMpIHtcbiAgY29uc3QgbiA9IGJ5dGVzLmxlbmd0aDtcbiAgLy8gYSBsaXRlcmFsIHRha2VzIDkgYml0cyBhdCBtb3N0XG4gIGNvbnN0IGJpdHMgPSBuZXcgQml0cyhuICsgKG4gPj4gMykgKyAxNik7XG4gIGJpdHMuYnl0ZSgweDc4KTtcbiAgYml0cy5ieXRlKDB4MDEpO1xuICBiaXRzLnB1dCgxLCAxKTsgLy8gdGhlIGxhc3QgYmxvY2tcbiAgYml0cy5wdXQoMSwgMik7IC8vIGZpeGVkIGNvZGVzXG5cbiAgY29uc3QgaGVhZCA9IG5ldyBJbnQzMkFycmF5KEhBU0hfU0laRSkuZmlsbCgtMSk7XG4gIGNvbnN0IHByZXYgPSBuZXcgSW50MzJBcnJheShXSU5ET1cpO1xuICBjb25zdCBpbnNlcnQgPSAoaSkgPT4ge1xuICAgIGlmIChpICsgTUlOX01BVENIID4gbikgcmV0dXJuIC0xO1xuICAgIGNvbnN0IGggPSAoKGJ5dGVzW2ldIDw8IDEwKSBeIChieXRlc1tpICsgMV0gPDwgNSkgXiBieXRlc1tpICsgMl0pICZcbiAgICAgIChIQVNIX1NJWkUgLSAxKTtcbiAgICBjb25zdCBsYXN0ID0gaGVhZFtoXTtcbiAgICBwcmV2W2kgJiAoV0lORE9XIC0gMSldID0gbGFzdDtcbiAgICBoZWFkW2hdID0gaTtcbiAgICByZXR1cm4gbGFzdDtcbiAgfTtcblxuICBmb3IgKGxldCBpID0gMDsgaSA8IG47KSB7XG4gICAgbGV0IGF0ID0gaW5zZXJ0KGkpO1xuICAgIGxldCBsZW5ndGggPSAwO1xuICAgIGxldCBkaXN0YW5jZSA9IDA7XG4gICAgY29uc3QgbGltaXQgPSBNYXRoLm1pbihNQVhfTUFUQ0gsIG4gLSBpKTtcbiAgICBmb3IgKFxuICAgICAgbGV0IHRyaWVzID0gMDtcbiAgICAgIGF0ID49IDAgJiYgaSAtIGF0IDw9IFdJTkRPVyAmJiB0cmllcyA8IE1BWF9DSEFJTiAmJiBsZW5ndGggPCBsaW1pdDtcbiAgICAgIHRyaWVzKytcbiAgICApIHtcbiAgICAgIGxldCBtID0gMDtcbiAgICAgIHdoaWxlIChtIDwgbGltaXQgJiYgYnl0ZXNbYXQgKyBtXSA9PT0gYnl0ZXNbaSArIG1dKSBtKys7XG4gICAgICBpZiAobSA+IGxlbmd0aCkge1xuICAgICAgICBsZW5ndGggPSBtO1xuICAgICAgICBkaXN0YW5jZSA9IGkgLSBhdDtcbiAgICAgIH1cbiAgICAgIGNvbnN0IG5leHQgPSBwcmV2W2F0ICYgKFdJTkRPVyAtIDEpXTtcbiAgICAgIGlmIChuZXh0ID49IGF0KSBicmVhazsgLy8gdGhlIHNsb3Qgd2FzIHJldXNlZFxuICAgICAgYXQgPSBuZXh0O1xuICAgIH1cblxuICAgIGlmIChsZW5ndGggPCBNSU5fTUFUQ0gpIHtcbiAgICAgIGJpdHMuc3ltYm9sKGJ5dGVzW2ldKTtcbiAgICAgIGkrKztcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBjb25zdCBsID0gY29kZShMRU5HVEhfQkFTRSwgbGVuZ3RoKTtcbiAgICBiaXRzLnN5bWJvbCgyNTcgKyBsKTtcbiAgICBiaXRzLnB1dChsZW5ndGggLSBMRU5HVEhfQkFTRVtsXSwgTEVOR1RIX0VYVFJBW2xdKTtcbiAgICBjb25zdCBkID0gY29kZShESVNUX0JBU0UsIGRpc3RhbmNlKTtcbiAgICBiaXRzLmh1ZmZtYW4oZCwgNSk7XG4gICAgYml0cy5wdXQoZGlzdGFuY2UgLSBESVNUX0JBU0VbZF0sIERJU1RfRVhUUkFbZF0pO1xuICAgIGZvciAobGV0IGsgPSAxOyBrIDwgbGVuZ3RoOyBrKyspIGluc2VydChpICsgayk7XG4gICAgaSArPSBsZW5ndGg7XG4gIH1cbiAgYml0cy5zeW1ib2woMjU2KTtcbiAgaWYgKGJpdHMuaGVsZCA+IDApIGJpdHMucHV0KDAsIDggLSBiaXRzLmhlbGQpO1xuXG4gIGxldCBhID0gMTtcbiAgbGV0IGIgPSAwO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IG47IGkrKykge1xuICAgIGEgPSAoYSArIGJ5dGVzW2ldKSAlIDY1NTIxO1xuICAgIGIgPSAoYiArIGEpICUgNjU1MjE7XG4gIH1cbiAgYml0cy5ieXRlKGIgPj4gOCk7XG4gIGJpdHMuYnl0ZShiICYgMjU1KTtcbiAgYml0cy5ieXRlKGEgPj4gOCk7XG4gIGJpdHMuYnl0ZShhICYgMjU1KTtcbiAgcmV0dXJuIGJpdHMub3V0LnNsaWNlKDAsIGJpdHMubGVuZ3RoKTtcbn1cbiIsIi8vIEEgbWluaW1hbCBQTkcgd3JpdGVyICh3ZWItb25seSB0b29saW5nKS4gUGxhaW4gSmF2YVNjcmlwdC4gUG5nX0VuY29kZSwgZm9yXG4vLyBsb29raW5nIGF0IHRoZSBiYXNlJ3MgYXJ0IChub3QgcGFydCBvZiBhIHBhayksIHRha2VzIGl0cyB6bGliIHN0cmVhbSBmcm9tXG4vLyBDb21wcmVzc2lvblN0cmVhbShcImRlZmxhdGVcIiksIHdoaWNoIERlbm8sIE5vZGUgYW5kIGJyb3dzZXJzIGhhdmUuXG4vLyBQbmdfRW5jb2RlU3RvcmVkLCBmb3IgdGhlIGVuZ2luZSBwYWsncyBwaWN0dXJlcywgd3JpdGVzIGl0IGl0c2VsZiwgc3RvcmVkLFxuLy8gc28gdGhlIGJ5dGVzIGFyZSB0aGUgc2FtZSBvbiBldmVyeSBwbGF0Zm9ybTsgUG5nX0VuY29kZUluZGV4ZWQsIGZvciB0aGVcbi8vIGxhdW5jaGVyJ3MgYXJ0LCBjb21wcmVzc2VzIHdpdGggZGVmbGF0ZS5qcywgd2hpY2ggaXMgdG9vLlxuXG5pbXBvcnQgeyBEZWZsYXRlX1psaWIgfSBmcm9tIFwiLi9kZWZsYXRlLmpzXCI7XG5cbmNvbnN0IENSQ19UQUJMRSA9IG5ldyBVaW50MzJBcnJheSgyNTYpO1xuZm9yIChsZXQgbiA9IDA7IG4gPCAyNTY7IG4rKykge1xuICBsZXQgYyA9IG47XG4gIGZvciAobGV0IGsgPSAwOyBrIDwgODsgaysrKSBjID0gYyAmIDEgPyAweGVkYjg4MzIwIF4gKGMgPj4+IDEpIDogYyA+Pj4gMTtcbiAgQ1JDX1RBQkxFW25dID0gYyA+Pj4gMDtcbn1cblxuZnVuY3Rpb24gY3JjMzIoYnl0ZXMpIHtcbiAgbGV0IGMgPSAweGZmZmZmZmZmO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGJ5dGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgYyA9IENSQ19UQUJMRVsoYyBeIGJ5dGVzW2ldKSAmIDI1NV0gXiAoYyA+Pj4gOCk7XG4gIH1cbiAgcmV0dXJuIChjIF4gMHhmZmZmZmZmZikgPj4+IDA7XG59XG5cbmZ1bmN0aW9uIGNodW5rKHR5cGUsIGRhdGEpIHtcbiAgY29uc3Qgb3V0ID0gbmV3IFVpbnQ4QXJyYXkoMTIgKyBkYXRhLmxlbmd0aCk7XG4gIGNvbnN0IHZpZXcgPSBuZXcgRGF0YVZpZXcob3V0LmJ1ZmZlcik7XG4gIHZpZXcuc2V0VWludDMyKDAsIGRhdGEubGVuZ3RoKTtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCA0OyBpKyspIG91dFs0ICsgaV0gPSB0eXBlLmNoYXJDb2RlQXQoaSk7XG4gIG91dC5zZXQoZGF0YSwgOCk7XG4gIHZpZXcuc2V0VWludDMyKDggKyBkYXRhLmxlbmd0aCwgY3JjMzIob3V0LnN1YmFycmF5KDQsIDggKyBkYXRhLmxlbmd0aCkpKTtcbiAgcmV0dXJuIG91dDtcbn1cblxuYXN5bmMgZnVuY3Rpb24gZGVmbGF0ZShieXRlcykge1xuICBjb25zdCBzdHJlYW0gPSBuZXcgQmxvYihbYnl0ZXNdKS5zdHJlYW0oKS5waXBlVGhyb3VnaChcbiAgICBuZXcgQ29tcHJlc3Npb25TdHJlYW0oXCJkZWZsYXRlXCIpLFxuICApO1xuICByZXR1cm4gbmV3IFVpbnQ4QXJyYXkoYXdhaXQgbmV3IFJlc3BvbnNlKHN0cmVhbSkuYXJyYXlCdWZmZXIoKSk7XG59XG5cbi8qKiBBIHpsaWIgc3RyZWFtIG9mIGJ5dGVzIGluIHN0b3JlZCAodW5jb21wcmVzc2VkKSBkZWZsYXRlIGJsb2NrcyAqL1xuZnVuY3Rpb24gc3RvcmUoYnl0ZXMpIHtcbiAgY29uc3QgYmxvY2tzID0gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKGJ5dGVzLmxlbmd0aCAvIDB4ZmZmZikpO1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheSgyICsgYmxvY2tzICogNSArIGJ5dGVzLmxlbmd0aCArIDQpO1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KG91dC5idWZmZXIpO1xuICBvdXRbMF0gPSAweDc4O1xuICBvdXRbMV0gPSAweDAxO1xuICBsZXQgcG9zID0gMjtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBibG9ja3M7IGkrKykge1xuICAgIGNvbnN0IHBhcnQgPSBieXRlcy5zdWJhcnJheShpICogMHhmZmZmLCAoaSArIDEpICogMHhmZmZmKTtcbiAgICBvdXRbcG9zXSA9IGkgPT09IGJsb2NrcyAtIDEgPyAxIDogMDsgLy8gQkZJTkFMLCBCVFlQRSAwXG4gICAgdmlldy5zZXRVaW50MTYocG9zICsgMSwgcGFydC5sZW5ndGgsIHRydWUpO1xuICAgIHZpZXcuc2V0VWludDE2KHBvcyArIDMsIH5wYXJ0Lmxlbmd0aCAmIDB4ZmZmZiwgdHJ1ZSk7XG4gICAgb3V0LnNldChwYXJ0LCBwb3MgKyA1KTtcbiAgICBwb3MgKz0gNSArIHBhcnQubGVuZ3RoO1xuICB9XG4gIGxldCBhID0gMTtcbiAgbGV0IGIgPSAwO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGJ5dGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgYSA9IChhICsgYnl0ZXNbaV0pICUgNjU1MjE7XG4gICAgYiA9IChiICsgYSkgJSA2NTUyMTtcbiAgfVxuICB2aWV3LnNldFVpbnQzMihwb3MsICgoYiA8PCAxNikgfCBhKSA+Pj4gMCk7IC8vIEFkbGVyLTMyXG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKiBUaGUgcGl4ZWwgcm93cywgZWFjaCBhZnRlciBhIGZpbHRlciBieXRlOiBub25lICovXG5mdW5jdGlvbiBzY2FubGluZXMoaGVpZ2h0LCByb3dCeXRlcywgcGl4ZWxzKSB7XG4gIGNvbnN0IHJhdyA9IG5ldyBVaW50OEFycmF5KChyb3dCeXRlcyArIDEpICogaGVpZ2h0KTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBoZWlnaHQ7IHkrKykge1xuICAgIHJhdy5zZXQoXG4gICAgICBwaXhlbHMuc3ViYXJyYXkoeSAqIHJvd0J5dGVzLCAoeSArIDEpICogcm93Qnl0ZXMpLFxuICAgICAgeSAqIChyb3dCeXRlcyArIDEpICsgMSxcbiAgICApO1xuICB9XG4gIHJldHVybiByYXc7XG59XG5cbi8qKlxuICogQW4gOC1iaXQgUE5HIG9mIGNvbG91ciB0eXBlLCBpdHMgaW1hZ2UgZGF0YSB0aGUgemxpYiBzdHJlYW0gaWRhdDsgcGx0ZSBpc1xuICogY29sb3VyIHR5cGUgMydzIHBhbGV0dGUuXG4gKi9cbmZ1bmN0aW9uIHBuZyh3aWR0aCwgaGVpZ2h0LCBjb2xvdXJUeXBlLCBpZGF0LCBwbHRlID0gbnVsbCkge1xuICBjb25zdCBpaGRyID0gbmV3IFVpbnQ4QXJyYXkoMTMpO1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KGloZHIuYnVmZmVyKTtcbiAgdmlldy5zZXRVaW50MzIoMCwgd2lkdGgpO1xuICB2aWV3LnNldFVpbnQzMig0LCBoZWlnaHQpO1xuICBpaGRyWzhdID0gODsgLy8gYml0IGRlcHRoXG4gIGloZHJbOV0gPSBjb2xvdXJUeXBlO1xuICBjb25zdCBwYXJ0cyA9IFtcbiAgICBuZXcgVWludDhBcnJheShbMTM3LCA4MCwgNzgsIDcxLCAxMywgMTAsIDI2LCAxMF0pLFxuICAgIGNodW5rKFwiSUhEUlwiLCBpaGRyKSxcbiAgICAuLi4ocGx0ZSA9PT0gbnVsbCA/IFtdIDogW2NodW5rKFwiUExURVwiLCBwbHRlKV0pLFxuICAgIGNodW5rKFwiSURBVFwiLCBpZGF0KSxcbiAgICBjaHVuayhcIklFTkRcIiwgbmV3IFVpbnQ4QXJyYXkoMCkpLFxuICBdO1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheShwYXJ0cy5yZWR1Y2UoKG4sIHApID0+IG4gKyBwLmxlbmd0aCwgMCkpO1xuICBsZXQgcG9zID0gMDtcbiAgZm9yIChjb25zdCBwIG9mIHBhcnRzKSB7XG4gICAgb3V0LnNldChwLCBwb3MpO1xuICAgIHBvcyArPSBwLmxlbmd0aDtcbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG4vKipcbiAqIEVuY29kZXMgd2lkdGggeCBoZWlnaHQgOC1iaXQgUkdCQSBwaXhlbHMgKDQgYnl0ZXMgZWFjaCkgYXMgYW4gdW5jb21wcmVzc2VkXG4gKiBQTkcsIGRldGVybWluaXN0aWNhbGx5LlxuICovXG5leHBvcnQgZnVuY3Rpb24gUG5nX0VuY29kZVN0b3JlZCh3aWR0aCwgaGVpZ2h0LCByZ2JhKSB7XG4gIHJldHVybiBwbmcod2lkdGgsIGhlaWdodCwgNiwgc3RvcmUoc2NhbmxpbmVzKGhlaWdodCwgd2lkdGggKiA0LCByZ2JhKSkpO1xufVxuXG4vKipcbiAqIEVuY29kZXMgd2lkdGggeCBoZWlnaHQgcGFsZXR0ZSBpbmRpY2VzIChhIGJ5dGUgZWFjaCkgYXMgYSBjb21wcmVzc2VkIFBORyxcbiAqIGRldGVybWluaXN0aWNhbGx5LiBwYWxldHRlIGlzIDMgYnl0ZXMgb2YgUkdCIGZvciBlYWNoIGluZGV4IHVzZWQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBQbmdfRW5jb2RlSW5kZXhlZCh3aWR0aCwgaGVpZ2h0LCBpbmRpY2VzLCBwYWxldHRlKSB7XG4gIGNvbnN0IGlkYXQgPSBEZWZsYXRlX1psaWIoc2NhbmxpbmVzKGhlaWdodCwgd2lkdGgsIGluZGljZXMpKTtcbiAgcmV0dXJuIHBuZyh3aWR0aCwgaGVpZ2h0LCAzLCBpZGF0LCBwYWxldHRlKTtcbn1cblxuLyoqIEVuY29kZXMgd2lkdGggeCBoZWlnaHQgOC1iaXQgUkdCIHBpeGVscyAoMyBieXRlcyBlYWNoKSBhcyBhIFBORyAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIFBuZ19FbmNvZGUod2lkdGgsIGhlaWdodCwgcmdiKSB7XG4gIGNvbnN0IGlkYXQgPSBhd2FpdCBkZWZsYXRlKHNjYW5saW5lcyhoZWlnaHQsIHdpZHRoICogMywgcmdiKSk7XG4gIHJldHVybiBwbmcod2lkdGgsIGhlaWdodCwgMiwgaWRhdCk7IC8vIGNvbG91ciB0eXBlOiBSR0Jcbn1cblxuLyoqXG4gKiBUdXJucyBwYWxldHRlIGluZGljZXMgaW50byBSR0IsIGVhY2ggcGl4ZWwgcmVwZWF0ZWQgc2NhbGUgeCBzY2FsZSB0aW1lcy5cbiAqIHBhbGV0dGUgaXMgdGhlIDc2OC1ieXRlIGx1bXAuIFBpeGVscyBlcXVhbCB0byB0cmFuc3BhcmVudCAoYW4gaW5kZXgsIG9yIC0xXG4gKiBmb3Igbm9uZSkgc2hvdyBhcyB0aGUgYmFja2dyb3VuZCBjb2xvdXIgYmcgKFtyLCBnLCBiXSkuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBQbmdfRXhwYW5kKFxuICB3aWR0aCxcbiAgaGVpZ2h0LFxuICBpbmRpY2VzLFxuICBwYWxldHRlLFxuICBzY2FsZSxcbiAgdHJhbnNwYXJlbnQsXG4gIGJnLFxuKSB7XG4gIGNvbnN0IHcgPSB3aWR0aCAqIHNjYWxlO1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheSh3ICogaGVpZ2h0ICogc2NhbGUgKiAzKTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBoZWlnaHQgKiBzY2FsZTsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCB3OyB4KyspIHtcbiAgICAgIGNvbnN0IGkgPSBpbmRpY2VzW01hdGguZmxvb3IoeSAvIHNjYWxlKSAqIHdpZHRoICsgTWF0aC5mbG9vcih4IC8gc2NhbGUpXTtcbiAgICAgIGNvbnN0IG8gPSAoeSAqIHcgKyB4KSAqIDM7XG4gICAgICBpZiAoaSA9PT0gdHJhbnNwYXJlbnQpIHtcbiAgICAgICAgb3V0W29dID0gYmdbMF07XG4gICAgICAgIG91dFtvICsgMV0gPSBiZ1sxXTtcbiAgICAgICAgb3V0W28gKyAyXSA9IGJnWzJdO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgb3V0W29dID0gcGFsZXR0ZVtpICogM107XG4gICAgICAgIG91dFtvICsgMV0gPSBwYWxldHRlW2kgKiAzICsgMV07XG4gICAgICAgIG91dFtvICsgMl0gPSBwYWxldHRlW2kgKiAzICsgMl07XG4gICAgICB9XG4gICAgfVxuICB9XG4gIHJldHVybiBvdXQ7XG59XG4iLCIvLyBCdWlsZHMgSWNhcm8ncyBlbmdpbmUgcGFrOiB0aGUgYXNzZXRzIGV2ZXJ5IGdhbWUgdXNlcyBhbmQgb25seSBJY2FybyBoYXMsXG4vLyBtb3VudGVkIGJlbG93IGV2ZXJ5IGdhbWUncyBwYWtzIChzcmMvZnMvZ2FtZV9maWxlcy50cyBDT01fQWRkRW5naW5lUGFrKS4gVG9kYXlcbi8vIHRoYXQgaXMgdGhlIG1haW4gbWVudSdzIENvbnRpbnVlIHJvdy4gT25lIHB1cmUgZnVuY3Rpb24sIGxpa2UgYnVpbGQuanM6IHRoZVxuLy8gc291cmNlcyB1bmRlciBjb250ZW50L2Jhc2UvZW5naW5lLyBpbiwgdGhlIHBhaydzIGJ5dGVzIG91dC4gVGhlIHNhbWUgYnl0ZXMgb24gZXZlcnlcbi8vIHBsYXRmb3JtLCBzbyBubyBDb21wcmVzc2lvblN0cmVhbSAoaXRzIG91dHB1dCBpcyB0aGUgcGxhdGZvcm0ncyB6bGliJ3MpLlxuXG5pbXBvcnQgeyBQYWtfV3JpdGUgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbHMvZm9ybWF0cy9wYWsuanNcIjtcbmltcG9ydCB7IFBuZ19FbmNvZGVTdG9yZWQgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbHMvZm9ybWF0cy9wbmcuanNcIjtcblxuLyoqXG4gKiBXaGVyZSB0aGUgcGFrIGdvZXMsIHVuZGVyIHRoZSBkYXRhIGZvbGRlciBhbmQgc3RhdGljLzogb3V0c2lkZSBhbnkgaWQxLywgc29cbiAqIG5vIGdhbWUgZGlyZWN0b3J5IGhvbGRzIGl0LiBzcmMvZnMvZ2FtZV9maWxlcy50cyAoQ09NX0VOR0lORV9QQUtfVVJMKSBhbmQgc3cuanNcbiAqIHJlcGVhdCBpdCwgYmVjYXVzZSBuZWl0aGVyIGNhbiBpbXBvcnQgdG9vbHMvOyB0ZXN0cy9wbGF0Zm9ybS9wYWtfcHJlZmV0Y2hfdGVzdC50cyBhbmRcbiAqIGFwcHMvd2ViL3Rlc3RzL3N3X3Rlc3QuanMgY2hlY2sgdGhhdCB0aGV5IGFncmVlLlxuICovXG5leHBvcnQgY29uc3QgRU5HSU5FX1BBS19QQVRIID0gXCJpY2Fyby9lbmdpbmUucGFrXCI7XG5cbmV4cG9ydCBjb25zdCBFTkdJTkVfUEFLX0JVREdFVCA9IDI1NiAqIDEwMjQ7XG5cbi8qKiBUaGUgZW5naW5lIHBhaydzIHNvdXJjZXMsIHVuZGVyIGJhc2UvOyB0aGUgYmFzZSBwYWsgbGVhdmVzIHRoZW0gb3V0ICovXG5leHBvcnQgY29uc3QgRU5HSU5FX1NPVVJDRV9QUkVGSVggPSBcImVuZ2luZS9cIjtcblxuLyoqXG4gKiBFYWNoIHNvdXJjZSBhbmQgdGhlIG5hbWUgaXQgaGFzIGluIHRoZSBwYWsuIEV2ZXJ5IG5hbWUgaXMgdW5kZXIgaWNhcm8vOiBhbnlcbiAqIHBhayBvdXRyYW5rcyBldmVyeSBsb29zZSBmaWxlIChDT01fRmluZEZpbGUpLCBzbyBhIG5hbWUgbGlrZSBnZngvLi4uIHdvdWxkXG4gKiBoaWRlIGEgbW9kJ3Mgb3IgTGlicmVRdWFrZSdzIG93biBsb29zZSBmaWxlLlxuICovXG5leHBvcnQgY29uc3QgRU5HSU5FX1BJQ1RVUkVTID0gW1xuICB7IHNvdXJjZTogXCJlbmdpbmUvbWVudS9jb250aW51ZS50eHRcIiwgbmFtZTogXCJpY2Fyby9tZW51L2NvbnRpbnVlLnBuZ1wiIH0sXG5dO1xuXG4vKipcbiAqIFBhcnNlcyBhIHBpY3R1cmUgc291cmNlOiBcIjtcIiBjb21tZW50IGxpbmVzLCBcInNpemUgPHdpZHRoPiA8aGVpZ2h0PlwiLFxuICogXCJjb2xvdXIgPGNoYXI+IDxycmdnYmJhYT5cIiBsaW5lcyBhbmQgb25lIFwicm93IDxwaXhlbHM+XCIgbGluZSBwZXIgcGl4ZWwgcm93LFxuICogXCIuXCIgdHJhbnNwYXJlbnQgYW5kIGEgc2hvcnQgcm93IHRyYW5zcGFyZW50IHRvIGl0cyBlbmQuIFJldHVybnNcbiAqIHsgd2lkdGgsIGhlaWdodCwgcmdiYSB9LiBUaHJvd3Mgb24gYW55dGhpbmcgZWxzZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIFBpY3R1cmVfUGFyc2UodGV4dCkge1xuICBsZXQgd2lkdGggPSAwO1xuICBsZXQgaGVpZ2h0ID0gMDtcbiAgbGV0IHJnYmEgPSBudWxsO1xuICBsZXQgeSA9IDA7XG4gIGNvbnN0IGNvbG91cnMgPSBuZXcgTWFwKFtbXCIuXCIsIFswLCAwLCAwLCAwXV1dKTtcbiAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KFwiXFxuXCIpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSsrKSB7XG4gICAgY29uc3QgbGluZSA9IGxpbmVzW2ldLmVuZHNXaXRoKFwiXFxyXCIpID8gbGluZXNbaV0uc2xpY2UoMCwgLTEpIDogbGluZXNbaV07XG4gICAgaWYgKGxpbmUgPT09IFwiXCIgfHwgbGluZS5zdGFydHNXaXRoKFwiO1wiKSkgY29udGludWU7XG4gICAgY29uc3QgZmFpbCA9IChtZXNzYWdlKSA9PiB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJQaWN0dXJlX1BhcnNlOiBsaW5lIFwiICsgKGkgKyAxKSArIFwiOiBcIiArIG1lc3NhZ2UpO1xuICAgIH07XG5cbiAgICBsZXQgbSA9IC9ec2l6ZSAoXFxkKykgKFxcZCspJC8uZXhlYyhsaW5lKTtcbiAgICBpZiAobSAhPT0gbnVsbCkge1xuICAgICAgaWYgKHJnYmEgIT09IG51bGwpIGZhaWwoXCJhIHNlY29uZCBzaXplXCIpO1xuICAgICAgd2lkdGggPSBOdW1iZXIobVsxXSk7XG4gICAgICBoZWlnaHQgPSBOdW1iZXIobVsyXSk7XG4gICAgICBpZiAod2lkdGggPT09IDAgfHwgaGVpZ2h0ID09PSAwKSBmYWlsKFwiYW4gZW1wdHkgcGljdHVyZVwiKTtcbiAgICAgIHJnYmEgPSBuZXcgVWludDhBcnJheSh3aWR0aCAqIGhlaWdodCAqIDQpO1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgbSA9IC9eY29sb3VyIChcXFMpIChbMC05YS1mXXs4fSkkLy5leGVjKGxpbmUpO1xuICAgIGlmIChtICE9PSBudWxsKSB7XG4gICAgICBpZiAoY29sb3Vycy5oYXMobVsxXSkpIGZhaWwoXCJjb2xvdXIgXCIgKyBtWzFdICsgXCIgdHdpY2VcIik7XG4gICAgICBjb2xvdXJzLnNldChcbiAgICAgICAgbVsxXSxcbiAgICAgICAgWzAsIDIsIDQsIDZdLm1hcCgobykgPT4gcGFyc2VJbnQobVsyXS5zbGljZShvLCBvICsgMiksIDE2KSksXG4gICAgICApO1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgbSA9IC9ecm93IChcXFMrKSQvLmV4ZWMobGluZSk7XG4gICAgaWYgKG0gPT09IG51bGwpIGZhaWwoXCJub3QgdW5kZXJzdG9vZDogXCIgKyBKU09OLnN0cmluZ2lmeShsaW5lKSk7XG4gICAgaWYgKHJnYmEgPT09IG51bGwpIGZhaWwoXCJhIHJvdyBiZWZvcmUgdGhlIHNpemVcIik7XG4gICAgaWYgKHkgPj0gaGVpZ2h0KSBmYWlsKFwibW9yZSB0aGFuIFwiICsgaGVpZ2h0ICsgXCIgcm93c1wiKTtcbiAgICBpZiAobVsxXS5sZW5ndGggPiB3aWR0aCkgZmFpbChcImEgcm93IHdpZGVyIHRoYW4gXCIgKyB3aWR0aCk7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBtWzFdLmxlbmd0aDsgeCsrKSB7XG4gICAgICBjb25zdCBjb2xvdXIgPSBjb2xvdXJzLmdldChtWzFdW3hdKTtcbiAgICAgIGlmIChjb2xvdXIgPT09IHVuZGVmaW5lZCkgZmFpbChcIm5vIGNvbG91ciBcIiArIG1bMV1beF0pO1xuICAgICAgcmdiYS5zZXQoY29sb3VyLCAoeSAqIHdpZHRoICsgeCkgKiA0KTtcbiAgICB9XG4gICAgeSsrO1xuICB9XG4gIGlmIChyZ2JhID09PSBudWxsIHx8IHkgIT09IGhlaWdodCkge1xuICAgIHRocm93IG5ldyBFcnJvcihcIlBpY3R1cmVfUGFyc2U6IFwiICsgeSArIFwiIHJvd3MsIG5vdCBcIiArIGhlaWdodCk7XG4gIH1cbiAgcmV0dXJuIHsgd2lkdGgsIGhlaWdodCwgcmdiYSB9O1xufVxuXG4vKipcbiAqIHNvdXJjZXM6IGNvbnRlbnQvYmFzZS8gYXMgQmFzZV9SZWFkU291cmNlcyByZXR1cm5zIGl0OyBvbmx5IEVOR0lORV9TT1VSQ0VfUFJFRklYIGlzXG4gKiByZWFkLiBSZXR1cm5zIHRoZSBwYWsncyBieXRlcy4gVGhyb3dzIHdoZW4gYSBzb3VyY2UgaXMgbWlzc2luZyBvclxuICogdW5leHBlY3RlZCwgb3IgdGhlIHBhayBpcyBvdmVyIEVOR0lORV9QQUtfQlVER0VULiBJdCBjYXJyaWVzIG5vXG4gKiBCQVNFX01PRFVMRV9GSUxFOiBpdCBpcyBtb3VudGVkIHVuZGVyIGV2ZXJ5IGJhc2UsIHNvIHRoZSBmaWxlIHdvdWxkIGNob29zZSBhXG4gKiBtb2R1bGUgZm9yIFF1YWtlIHRvby4gQ09NX0FkZEVuZ2luZVBhayBrZWVwcyBjb21fbW9kaWZpZWQgYXMgaXQgd2FzLlxuICovXG5leHBvcnQgZnVuY3Rpb24gRW5naW5lUGFrX0J1aWxkKHNvdXJjZXMpIHtcbiAgZm9yIChjb25zdCBuYW1lIG9mIHNvdXJjZXMua2V5cygpKSB7XG4gICAgaWYgKFxuICAgICAgbmFtZS5zdGFydHNXaXRoKEVOR0lORV9TT1VSQ0VfUFJFRklYKSAmJlxuICAgICAgRU5HSU5FX1BJQ1RVUkVTLnNvbWUoKHApID0+IHAuc291cmNlID09PSBuYW1lKSA9PT0gZmFsc2VcbiAgICApIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIkVuZ2luZVBha19CdWlsZDogdW5leHBlY3RlZCBzb3VyY2UgXCIgKyBuYW1lKTtcbiAgICB9XG4gIH1cblxuICBjb25zdCBlbnRyaWVzID0gRU5HSU5FX1BJQ1RVUkVTLm1hcCgoeyBzb3VyY2UsIG5hbWUgfSkgPT4ge1xuICAgIGNvbnN0IGRhdGEgPSBzb3VyY2VzLmdldChzb3VyY2UpO1xuICAgIGlmIChkYXRhID09PSB1bmRlZmluZWQpIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIkVuZ2luZVBha19CdWlsZDogbWlzc2luZyBcIiArIHNvdXJjZSk7XG4gICAgfVxuICAgIGNvbnN0IHsgd2lkdGgsIGhlaWdodCwgcmdiYSB9ID0gUGljdHVyZV9QYXJzZShcbiAgICAgIG5ldyBUZXh0RGVjb2RlcigpLmRlY29kZShkYXRhKSxcbiAgICApO1xuICAgIHJldHVybiB7IG5hbWUsIGRhdGE6IFBuZ19FbmNvZGVTdG9yZWQod2lkdGgsIGhlaWdodCwgcmdiYSkgfTtcbiAgfSk7XG5cbiAgY29uc3QgcGFrID0gUGFrX1dyaXRlKGVudHJpZXMpO1xuICBpZiAocGFrLmJ5dGVMZW5ndGggPiBFTkdJTkVfUEFLX0JVREdFVCkge1xuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIFwiRW5naW5lUGFrX0J1aWxkOiBcIiArIHBhay5ieXRlTGVuZ3RoICsgXCIgYnl0ZXMgaXMgb3ZlciB0aGUgXCIgK1xuICAgICAgICBFTkdJTkVfUEFLX0JVREdFVCArIFwiLWJ5dGUgYnVkZ2V0XCIsXG4gICAgKTtcbiAgfVxuICByZXR1cm4gcGFrO1xufVxuIiwiLy8gV3JpdGVzIFF1YWtlJ3MgbW9kZWwgZmlsZXMgKC5tZGwpIGZvciB0aGUgYmFzZSdzIGdlbmVyYXRlZCBtb2RlbHNcbi8vIChwbGF5ZXJfbWRsLmpzLCBwaWNrdXBfbWRsLmpzOyB3ZWItb25seSB0b29saW5nKS4gUGxhaW4gSmF2YVNjcmlwdCB3aXRoIG5vXG4vLyBEZW5vIG9yIE5vZGUgQVBJOyBvbmx5ICsgLSAqIC8sIGNvbXBhcmlzb25zIGFuZCByb3VuZGluZyAoc2VlIHJhc3Rlci5qcyksIHNvXG4vLyB0aGUgcGFrJ3MgU0hBLTI1NiBob2xkcyBvbiBldmVyeSBwbGF0Zm9ybS5cblxuLyoqIG1vZGVsZ2VuLmg6IElEUE8sIHZlcnNpb24gNiAqL1xuY29uc3QgTURMX0lERU5UID0gMHg0ZjUwNDQ0OTtcbmNvbnN0IE1ETF9WRVJTSU9OID0gNjtcblxuLyoqXG4gKiBMaWdodGluZyBub3JtYWxzOiBmb3IgZWFjaCBkaXJlY3Rpb24gKHgsIHksIHogaW4gLTEuLjEpIHRoZSBpbmRleCBvZiB0aGVcbiAqIGVuZ2luZSdzIHRhYmxlIG9mIDE2MiBub3JtYWxzIChyQXZlcnRleE5vcm1hbHMsIG5vcm1hbF9kb3RzLnRzKSB0aGF0IGNvbWVzXG4gKiBjbG9zZXN0IHRvIGl0LCBmb3VuZCBvbmNlIGJ5IGNvbXBhcmluZyB0aGUgdGFibGUgd2l0aCBlYWNoIGRpcmVjdGlvbi5cbiAqL1xuY29uc3QgTk9STUFMUyA9IFtcbiAgWy0xLCAtMSwgLTEsIDE1OV0sXG4gIFstMSwgLTEsIDAsIDExN10sXG4gIFstMSwgLTEsIDEsIDEyNV0sXG4gIFstMSwgMCwgLTEsIDE1M10sXG4gIFstMSwgMCwgMCwgMTQzXSxcbiAgWy0xLCAwLCAxLCAxNV0sXG4gIFstMSwgMSwgLTEsIDE1Nl0sXG4gIFstMSwgMSwgMCwgMjBdLFxuICBbLTEsIDEsIDEsIDE3XSxcbiAgWzAsIC0xLCAtMSwgOTFdLFxuICBbMCwgLTEsIDAsIDEwNF0sXG4gIFswLCAtMSwgMSwgMTMwXSxcbiAgWzAsIDAsIC0xLCA4NF0sXG4gIFswLCAwLCAxLCA1XSxcbiAgWzAsIDEsIC0xLCA3MV0sXG4gIFswLCAxLCAwLCAzMl0sXG4gIFswLCAxLCAxLCA3XSxcbiAgWzEsIC0xLCAtMSwgOTldLFxuICBbMSwgLTEsIDAsIDEwMF0sXG4gIFsxLCAtMSwgMSwgMTM4XSxcbiAgWzEsIDAsIC0xLCA2NV0sXG4gIFsxLCAwLCAwLCA1Ml0sXG4gIFsxLCAwLCAxLCA0OV0sXG4gIFsxLCAxLCAtMSwgNzNdLFxuICBbMSwgMSwgMCwgNDJdLFxuICBbMSwgMSwgMSwgNDVdLFxuXTtcblxuLyoqIDEgb3ZlciB0aGUgbGVuZ3RoIG9mIGEgZGlyZWN0aW9uIG9mIE5PUk1BTFMsIGJ5IGl0cyBudW1iZXIgb2Ygbm9uLXplcm8gYXhlcyAqL1xuY29uc3QgSU5WX0xFTkdUSCA9IFswLCAxLCAwLjcwNzEwNjc4MTE4NjU0NzYsIDAuNTc3MzUwMjY5MTg5NjI1OF07XG5cbi8qKlxuICogVGhlIGluZGV4IG9mIHRoZSB0YWJsZSBub3JtYWwgY2xvc2VzdCB0byB0aGUgZGlyZWN0aW9uIChueCwgbnksIG56KSwgd2hpY2hcbiAqIG5lZWQgbm90IGJlIGEgdW5pdCB2ZWN0b3IuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBNZGxfTm9ybWFsSW5kZXgobngsIG55LCBueikge1xuICBsZXQgYmVzdCA9IDA7XG4gIGxldCBiZXN0RG90ID0gLTFlMzA7XG4gIGZvciAoY29uc3QgW3gsIHksIHosIGluZGV4XSBvZiBOT1JNQUxTKSB7XG4gICAgY29uc3QgYXhlcyA9IE1hdGguYWJzKHgpICsgTWF0aC5hYnMoeSkgKyBNYXRoLmFicyh6KTtcbiAgICBjb25zdCBkb3QgPSAobnggKiB4ICsgbnkgKiB5ICsgbnogKiB6KSAqIElOVl9MRU5HVEhbYXhlc107XG4gICAgaWYgKGRvdCA+IGJlc3REb3QpIHtcbiAgICAgIGJlc3REb3QgPSBkb3Q7XG4gICAgICBiZXN0ID0gaW5kZXg7XG4gICAgfVxuICB9XG4gIHJldHVybiBiZXN0O1xufVxuXG4vKiogT25lIGJ5dGUgb2YgYSB2ZXJ0ZXggcG9zaXRpb24gb24gYW4gYXhpcyAqL1xuZnVuY3Rpb24gUXVhbnRpc2UodmFsdWUsIG9yaWdpbiwgc2NhbGUpIHtcbiAgY29uc3QgYiA9IE1hdGgucm91bmQoKHZhbHVlIC0gb3JpZ2luKSAvIHNjYWxlKTtcbiAgaWYgKGIgPCAwIHx8IGIgPiAyNTUpIHRocm93IG5ldyBFcnJvcihcIk1kbDogYSB2ZXJ0ZXggaXMgb3V0IG9mIHJhbmdlXCIpO1xuICByZXR1cm4gYjtcbn1cblxuLyoqXG4gKiBBbiAubWRsIGZpbGUncyBieXRlcyAobW9kZWxnZW4uaCdzIGFsaWFzaGRyOiB2ZXJzaW9uIDYsIG9uZSBza2luLCBubyBmcmFtZVxuICogZ3JvdXBzKS4gc2tpbjogYW4gSW1hZ2UuIHZlcnRzOiB7IHMsIHQsIG5vcm1hbCB9LCB3aGVyZSBvbiB0aGUgc2tpbiBhbmQgd2hpY2hcbiAqIGxpZ2h0aW5nIG5vcm1hbC4gdHJpczogdGhyZWUgdmVydGV4IG51bWJlcnMgZWFjaCwgY2xvY2t3aXNlIHNlZW4gZnJvbSBvdXRzaWRlLlxuICogZnJhbWVzOiBhIG5hbWUsIGFuZCBhIHBvc2l0aW9uIFt4LCB5LCB6XSBmb3IgZWFjaCB2ZXJ0ZXguIHNjYWxlOiBtb2RlbCB1bml0cyB0b1xuICogYSB2ZXJ0ZXggYnl0ZTsgb3JpZ2luOiB0aGUgY29ybmVyIG9mIGJ5dGUgKDAsIDAsIDApLiBmbGFnczogdGhlIGVuZ2luZSdzIEVGXyBmb3JcbiAqIGV2ZXJ5IGVudGl0eSB3aXRoIHRoZSBtb2RlbC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIE1kbF9Xcml0ZShcbiAgeyBza2luLCB2ZXJ0cywgdHJpcywgZnJhbWVzLCBzY2FsZSwgb3JpZ2luLCByYWRpdXMsIGV5ZSwgZmxhZ3MgPSAwIH0sXG4pIHtcbiAgY29uc3QgbnVtdmVydHMgPSB2ZXJ0cy5sZW5ndGg7XG4gIGNvbnN0IG51bXRyaXMgPSB0cmlzLmxlbmd0aDtcbiAgY29uc3QgbnVtZnJhbWVzID0gZnJhbWVzLmxlbmd0aDtcbiAgY29uc3Qgc2tpbkJ5dGVzID0gc2tpbi53aWR0aCAqIHNraW4uaGVpZ2h0O1xuICBjb25zdCBmcmFtZUJ5dGVzID0gNCArIDQgKyA0ICsgMTYgKyBudW12ZXJ0cyAqIDQ7XG4gIGNvbnN0IHNpemUgPSA4NCArIDQgKyBza2luQnl0ZXMgKyBudW12ZXJ0cyAqIDEyICsgbnVtdHJpcyAqIDE2ICtcbiAgICBudW1mcmFtZXMgKiBmcmFtZUJ5dGVzO1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheShzaXplKTtcbiAgY29uc3QgdiA9IG5ldyBEYXRhVmlldyhvdXQuYnVmZmVyKTtcblxuICB2LnNldEludDMyKDAsIE1ETF9JREVOVCwgdHJ1ZSk7XG4gIHYuc2V0SW50MzIoNCwgTURMX1ZFUlNJT04sIHRydWUpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IDM7IGkrKykge1xuICAgIHYuc2V0RmxvYXQzMig4ICsgaSAqIDQsIHNjYWxlLCB0cnVlKTtcbiAgICB2LnNldEZsb2F0MzIoMjAgKyBpICogNCwgb3JpZ2luW2ldLCB0cnVlKTtcbiAgICB2LnNldEZsb2F0MzIoMzYgKyBpICogNCwgZXllW2ldLCB0cnVlKTtcbiAgfVxuICB2LnNldEZsb2F0MzIoMzIsIHJhZGl1cywgdHJ1ZSk7XG4gIHYuc2V0SW50MzIoNDgsIDEsIHRydWUpOyAvLyBudW1za2luc1xuICB2LnNldEludDMyKDUyLCBza2luLndpZHRoLCB0cnVlKTtcbiAgdi5zZXRJbnQzMig1Niwgc2tpbi5oZWlnaHQsIHRydWUpO1xuICB2LnNldEludDMyKDYwLCBudW12ZXJ0cywgdHJ1ZSk7XG4gIHYuc2V0SW50MzIoNjQsIG51bXRyaXMsIHRydWUpO1xuICB2LnNldEludDMyKDY4LCBudW1mcmFtZXMsIHRydWUpO1xuICB2LnNldEludDMyKDcyLCAwLCB0cnVlKTsgLy8gc3luY3R5cGU6IFNUX1NZTkNcbiAgdi5zZXRJbnQzMig3NiwgZmxhZ3MsIHRydWUpO1xuICB2LnNldEZsb2F0MzIoODAsIDAsIHRydWUpOyAvLyBzaXplXG5cbiAgbGV0IG8gPSA4NDtcbiAgdi5zZXRJbnQzMihvLCAwLCB0cnVlKTsgLy8gYSBzaW5nbGUgc2tpbiwgbm90IGEgZ3JvdXBcbiAgb3V0LnNldChza2luLmRhdGEsIG8gKyA0KTtcbiAgbyArPSA0ICsgc2tpbkJ5dGVzO1xuXG4gIGZvciAoY29uc3QgdmVydCBvZiB2ZXJ0cykge1xuICAgIHYuc2V0SW50MzIobywgMCwgdHJ1ZSk7IC8vIG9uc2VhbVxuICAgIHYuc2V0SW50MzIobyArIDQsIHZlcnQucywgdHJ1ZSk7XG4gICAgdi5zZXRJbnQzMihvICsgOCwgdmVydC50LCB0cnVlKTtcbiAgICBvICs9IDEyO1xuICB9XG4gIGZvciAoY29uc3QgW2EsIGIsIGNdIG9mIHRyaXMpIHtcbiAgICB2LnNldEludDMyKG8sIDEsIHRydWUpOyAvLyBmYWNlc2Zyb250XG4gICAgdi5zZXRJbnQzMihvICsgNCwgYSwgdHJ1ZSk7XG4gICAgdi5zZXRJbnQzMihvICsgOCwgYiwgdHJ1ZSk7XG4gICAgdi5zZXRJbnQzMihvICsgMTIsIGMsIHRydWUpO1xuICAgIG8gKz0gMTY7XG4gIH1cblxuICBmb3IgKGNvbnN0IHsgbmFtZSwgcG9zaXRpb25zIH0gb2YgZnJhbWVzKSB7XG4gICAgdi5zZXRJbnQzMihvLCAwLCB0cnVlKTsgLy8gYSBzaW5nbGUgZnJhbWUsIG5vdCBhIGdyb3VwXG4gICAgbyArPSA0O1xuICAgIGNvbnN0IGJ5dGVzID0gcG9zaXRpb25zLm1hcCgocCwgaSkgPT4gW1xuICAgICAgUXVhbnRpc2UocFswXSwgb3JpZ2luWzBdLCBzY2FsZSksXG4gICAgICBRdWFudGlzZShwWzFdLCBvcmlnaW5bMV0sIHNjYWxlKSxcbiAgICAgIFF1YW50aXNlKHBbMl0sIG9yaWdpblsyXSwgc2NhbGUpLFxuICAgICAgdmVydHNbaV0ubm9ybWFsLFxuICAgIF0pO1xuICAgIGNvbnN0IG1pbiA9IFsyNTUsIDI1NSwgMjU1XTtcbiAgICBjb25zdCBtYXggPSBbMCwgMCwgMF07XG4gICAgZm9yIChjb25zdCBiIG9mIGJ5dGVzKSB7XG4gICAgICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgICAgICBtaW5ba10gPSBNYXRoLm1pbihtaW5ba10sIGJba10pO1xuICAgICAgICBtYXhba10gPSBNYXRoLm1heChtYXhba10sIGJba10pO1xuICAgICAgfVxuICAgIH1cbiAgICBmb3IgKGxldCBrID0gMDsgayA8IDM7IGsrKykge1xuICAgICAgb3V0W28gKyBrXSA9IG1pbltrXTtcbiAgICAgIG91dFtvICsgNCArIGtdID0gbWF4W2tdO1xuICAgIH1cbiAgICBvICs9IDg7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBuYW1lLmxlbmd0aDsgaSsrKSBvdXRbbyArIGldID0gbmFtZS5jaGFyQ29kZUF0KGkpO1xuICAgIG8gKz0gMTY7XG4gICAgZm9yIChjb25zdCBiIG9mIGJ5dGVzKSB7XG4gICAgICBvdXQuc2V0KGIsIG8pO1xuICAgICAgbyArPSA0O1xuICAgIH1cbiAgfVxuICBpZiAobyAhPT0gc2l6ZSkgdGhyb3cgbmV3IEVycm9yKFwiTWRsOiBzaXplIFwiICsgbyArIFwiICE9IFwiICsgc2l6ZSk7XG4gIHJldHVybiBvdXQ7XG59XG4iLCIvLyBUaGUgYmFzZSdzIGNvbGxlY3RpYmxlLCBwcm9ncy9waWNrdXAubWRsIChpdGVtX3BpY2t1cCBpblxuLy8gY29udGVudC9iYXNlL3FjL3J1bi5xYzsgd2ViLW9ubHkgdG9vbGluZyk6IGEgZ29sZCBjb2luIHdpdGggSWNhcm8ncyBzdW4gb24gYm90aFxuLy8gc2lkZXMsIHdoaWNoIHRoZSBlbmdpbmUgdHVybnMuIFBsYWluIEphdmFTY3JpcHQsIGFzIG1kbC5qcy5cblxuaW1wb3J0IHsgTWRsX05vcm1hbEluZGV4LCBNZGxfV3JpdGUgfSBmcm9tIFwiLi9tZGwuanNcIjtcbmltcG9ydCB7IEltYWdlLCBpbkNpcmNsZSwgaW5Qb2x5Z29uIH0gZnJvbSBcIi4vcmFzdGVyLmpzXCI7XG5cbi8qKiBXaGVyZSB0aGUgbW9kZWwgZ29lcyBpbiB0aGUgcGFrICovXG5leHBvcnQgY29uc3QgUElDS1VQX01ETF9OQU1FID0gXCJwcm9ncy9waWNrdXAubWRsXCI7XG5cbi8qKiBUaGUgZW5naW5lIHR1cm5zIGFuIGVudGl0eSB3aG9zZSBtb2RlbCBoYXMgdGhpcyBmbGFnICovXG5jb25zdCBFRl9ST1RBVEUgPSA4O1xuXG5jb25zdCBSQURJVVMgPSAxMDtcbmNvbnN0IEhBTEZfVEhJQ0tORVNTID0gMS41O1xuXG4vKiogVGhlIGNvcm5lcnMgb2YgYSB0d2VsdmUtc2lkZWQgY29pbjogY29zaW5lIGFuZCBzaW5lLCAzMCBkZWdyZWVzIGFwYXJ0ICovXG5jb25zdCBDMzAgPSAwLjg2NjAyNTQwMzc4NDQzODY7XG5jb25zdCBSSU0gPSBbXG4gIFsxLCAwXSxcbiAgW0MzMCwgMC41XSxcbiAgWzAuNSwgQzMwXSxcbiAgWzAsIDFdLFxuICBbLTAuNSwgQzMwXSxcbiAgWy1DMzAsIDAuNV0sXG4gIFstMSwgMF0sXG4gIFstQzMwLCAtMC41XSxcbiAgWy0wLjUsIC1DMzBdLFxuICBbMCwgLTFdLFxuICBbMC41LCAtQzMwXSxcbiAgW0MzMCwgLTAuNV0sXG5dO1xuXG5jb25zdCBHT0xEID0gMTkyOyAvLyAxOTItMTk5LCBicmlnaHQgdG8gZGFya1xuXG4vKiogQSBzaWRlIG9mIHRoZSBjb2luIGlzIFNJREUgcGl4ZWxzIGFjcm9zczsgcmlnaHQgb2YgaXQgaXMgdGhlIGVkZ2UncyBnb2xkICovXG5jb25zdCBTSURFID0gMzI7XG5jb25zdCBFREdFID0gODtcbmNvbnN0IE1JRERMRSA9IChTSURFIC0gMSkgLyAyO1xuXG5mdW5jdGlvbiBTa2luKCkge1xuICBjb25zdCBza2luID0gbmV3IEltYWdlKFNJREUgKyBFREdFLCBTSURFLCBHT0xEICsgNSk7XG4gIC8vIGVpZ2h0IHJheXM6IGZyb20gdGhlIHN1bidzIGVkZ2UgdG8gYSBwb2ludFxuICBjb25zdCByYXlzID0gUkFZUy5tYXAoKFt5LCB6XSkgPT4gW1xuICAgIE1JRERMRSArIHkgKiAxMyxcbiAgICBNSURETEUgLSB6ICogMTMsXG4gICAgTUlERExFICsgeSAqIDYgLSB6ICogMyxcbiAgICBNSURETEUgLSB6ICogNiAtIHkgKiAzLFxuICAgIE1JRERMRSArIHkgKiA2ICsgeiAqIDMsXG4gICAgTUlERExFIC0geiAqIDYgKyB5ICogMyxcbiAgXSk7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgU0lERTsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBTSURFOyB4KyspIHtcbiAgICAgIC8vIHRoZSBlbmdpbmUgYmxlbmRzIHdoYXQgaGFzIHRoZSBjb3JuZXIncyBjb2xvdXIgaW50byB3aGF0IGlzIGJlc2lkZSBpdFxuICAgICAgLy8gKG1vZEZsb29kRmlsbFNraW4pLCBzbyBubyBwYXJ0IG9mIHRoZSBjb2luIGhhcyBpdFxuICAgICAgbGV0IGMgPSBHT0xEICsgNztcbiAgICAgIGlmIChpbkNpcmNsZSh4LCB5LCBNSURETEUsIE1JRERMRSwgMTYuNSkpIGMgPSBHT0xEICsgMTsgLy8gdGhlIHJhaXNlZCByaW1cbiAgICAgIGlmIChpbkNpcmNsZSh4LCB5LCBNSURETEUsIE1JRERMRSwgMTMuNSkpIGMgPSBHT0xEICsgNTtcbiAgICAgIGlmIChyYXlzLnNvbWUoKHJheSkgPT4gaW5Qb2x5Z29uKHgsIHksIHJheSkpKSBjID0gR09MRDtcbiAgICAgIGlmIChpbkNpcmNsZSh4LCB5LCBNSURETEUsIE1JRERMRSwgNi41KSkgYyA9IEdPTEQgKyA1O1xuICAgICAgaWYgKGluQ2lyY2xlKHgsIHksIE1JRERMRSwgTUlERExFLCA1LjUpKSBjID0gR09MRDtcbiAgICAgIHNraW4uc2V0KHgsIHksIGMpO1xuICAgIH1cbiAgICBmb3IgKGxldCB4ID0gU0lERTsgeCA8IFNJREUgKyBFREdFOyB4KyspIHtcbiAgICAgIHNraW4uc2V0KHgsIHksIEdPTEQgKyAoeCAlIDQgPT09IDAgPyA1IDogMykpO1xuICAgIH1cbiAgfVxuICByZXR1cm4gc2tpbjtcbn1cblxuY29uc3QgRDQ1ID0gMC43MDcxMDY3ODExODY1NDc2O1xuY29uc3QgUkFZUyA9IFtcbiAgWzEsIDBdLFxuICBbRDQ1LCBENDVdLFxuICBbMCwgMV0sXG4gIFstRDQ1LCBENDVdLFxuICBbLTEsIDBdLFxuICBbLUQ0NSwgLUQ0NV0sXG4gIFswLCAtMV0sXG4gIFtENDUsIC1ENDVdLFxuXTtcblxuLyoqIEJ1aWxkcyBwcm9ncy9waWNrdXAubWRsOiBvbmUgZnJhbWUsIGZsYXQgc2lkZXMgZmFjaW5nIGFsb25nIHggKi9cbmV4cG9ydCBmdW5jdGlvbiBQaWNrdXBNZGxfQnVpbGQoKSB7XG4gIGNvbnN0IHZlcnRzID0gW107XG4gIGNvbnN0IHBvc2l0aW9ucyA9IFtdO1xuICBjb25zdCB0cmlzID0gW107XG4gIGNvbnN0IGFkZCA9IChzLCB0LCBub3JtYWwsIHBvc2l0aW9uKSA9PiB7XG4gICAgdmVydHMucHVzaCh7XG4gICAgICBzOiBNYXRoLnJvdW5kKHMpLFxuICAgICAgdDogTWF0aC5yb3VuZCh0KSxcbiAgICAgIG5vcm1hbDogTWRsX05vcm1hbEluZGV4KC4uLm5vcm1hbCksXG4gICAgfSk7XG4gICAgcG9zaXRpb25zLnB1c2gocG9zaXRpb24pO1xuICAgIHJldHVybiB2ZXJ0cy5sZW5ndGggLSAxO1xuICB9O1xuXG4gIGZvciAoY29uc3Qgc2lkZSBvZiBbMSwgLTFdKSB7XG4gICAgY29uc3QgZmlyc3QgPSB2ZXJ0cy5sZW5ndGg7XG4gICAgZm9yIChjb25zdCBbeSwgel0gb2YgUklNKSB7XG4gICAgICBhZGQoTUlERExFICsgeSAqIE1JRERMRSwgTUlERExFIC0geiAqIE1JRERMRSwgW3NpZGUsIDAsIDBdLCBbXG4gICAgICAgIHNpZGUgKiBIQUxGX1RISUNLTkVTUyxcbiAgICAgICAgeSAqIFJBRElVUyxcbiAgICAgICAgeiAqIFJBRElVUyxcbiAgICAgIF0pO1xuICAgIH1cbiAgICBmb3IgKGxldCBpID0gMTsgaSArIDEgPCBSSU0ubGVuZ3RoOyBpKyspIHtcbiAgICAgIHRyaXMucHVzaChcbiAgICAgICAgc2lkZSA9PT0gMSA/XG4gICAgICAgICAgW2ZpcnN0LCBmaXJzdCArIGkgKyAxLCBmaXJzdCArIGldIDpcbiAgICAgICAgICBbZmlyc3QsIGZpcnN0ICsgaSwgZmlyc3QgKyBpICsgMV0sXG4gICAgICApO1xuICAgIH1cbiAgfVxuXG4gIC8vIHRoZSBlZGdlOiBpdHMgb3duIGNvcm5lcnMsIGxpdCBmcm9tIG91dHNpZGVcbiAgY29uc3QgZmlyc3QgPSB2ZXJ0cy5sZW5ndGg7XG4gIGZvciAoY29uc3QgW2ksIFt5LCB6XV0gb2YgUklNLmVudHJpZXMoKSkge1xuICAgIGZvciAoY29uc3Qgc2lkZSBvZiBbMSwgLTFdKSB7XG4gICAgICBhZGQoXG4gICAgICAgIFNJREUgKyAoc2lkZSA9PT0gMSA/IDAgOiBFREdFIC0gMSksXG4gICAgICAgIGkgKiAyLFxuICAgICAgICBbMCwgeSwgel0sXG4gICAgICAgIFtzaWRlICogSEFMRl9USElDS05FU1MsIHkgKiBSQURJVVMsIHogKiBSQURJVVNdLFxuICAgICAgKTtcbiAgICB9XG4gIH1cbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBSSU0ubGVuZ3RoOyBpKyspIHtcbiAgICBjb25zdCBhID0gZmlyc3QgKyBpICogMjtcbiAgICBjb25zdCBiID0gZmlyc3QgKyAoaSArIDEpICUgUklNLmxlbmd0aCAqIDI7XG4gICAgdHJpcy5wdXNoKFthLCBiLCBiICsgMV0sIFthLCBiICsgMSwgYSArIDFdKTtcbiAgfVxuXG4gIHJldHVybiBNZGxfV3JpdGUoe1xuICAgIHNraW46IFNraW4oKSxcbiAgICB2ZXJ0cyxcbiAgICB0cmlzLFxuICAgIGZyYW1lczogW3sgbmFtZTogXCJjb2luXCIsIHBvc2l0aW9ucyB9XSxcbiAgICBzY2FsZTogMC4xMjUsXG4gICAgb3JpZ2luOiBbLTE2LCAtMTYsIC0xNl0sXG4gICAgcmFkaXVzOiBSQURJVVMgKyAxLFxuICAgIGV5ZTogWzAsIDAsIDBdLFxuICAgIGZsYWdzOiBFRl9ST1RBVEUsXG4gIH0pO1xufVxuIiwiLy8gVGhlIGJhc2UncyBwbGF5ZXIgbW9kZWwsIHByb2dzL3BsYXllci5tZGwgKGRvY3Mvd2lraS9iYXNlLWNvbnRlbnQubWQ7XG4vLyB3ZWItb25seSB0b29saW5nKS4gQSBzbWFsbCBsb3ctcG9seSB3aW5nZWQgcGlsb3QgaW4gdGhlIGxvb2sgb2YgdGhlIHN0YXR1c1xuLy8gYmFyJ3MgZmFjZSAoaHVkLmpzKTogYSBsZWF0aGVyIGNhcCB3aXRoIEljYXJvJ3Mgc3VuLCBnb2dnbGVzLCBhbmQgYSBwYWlyIG9mXG4vLyB3aGl0ZSB3aW5ncywgYnVpbHQgZnJvbSBuaW5lIGJveGVzLiBQbGFpbiBKYXZhU2NyaXB0IHdpdGggbm8gRGVubyBvciBOb2RlXG4vLyBBUEk7IGl0IHVzZXMgb25seSArIC0gKiAvLCBjb21wYXJpc29ucyBhbmQgcm91bmRpbmcgKHNlZSByYXN0ZXIuanMpLCBzbyB0aGVcbi8vIHBhaydzIFNIQS0yNTYgaG9sZHMgb24gZXZlcnkgcGxhdGZvcm0uXG4vL1xuLy8gVHdvIGZyYW1lcywgdGhlIG9uZXMgdGhlIFF1YWtlQyB1c2VzIChjb250ZW50L2Jhc2UvcWMvZGVmcy5xYyBGUkFNRV9TVEFORCBhbmRcbi8vIEZSQU1FX0FJUik6IFwic3RhbmRcIiwgd2luZ3MgZm9sZGVkIGJlaGluZCB0aGUgYmFjaywgYW5kIFwiYWlyXCIsIHdpbmdzIHNwcmVhZC5cbi8vIEJvdGggYXJlIHRoZSBzYW1lIGJveGVzIHdpdGggdGhlIHNhbWUgdHJpYW5nbGVzLCBtb3ZlZC4gVGhlIHNraW4gaXMgb25lXG4vLyAxMjh4OTYgcGljdHVyZTsgZWFjaCBmYWNlIG9mIGVhY2ggYm94IGhhcyBhIHRpbGUgb2YgaXQsIGxhaWQgb3V0IGJ5IHBsYW5hclxuLy8gcHJvamVjdGlvbiwgYW5kIHRoZSBzaGlydCAoaW5kaWNlcyAxNi0zMSkgYW5kIHRoZSB0cm91c2VycyAoOTYtMTExKSBhcmVcbi8vIGRyYXduIGluIHRoZSByYW5nZXMgdGhlIGVuZ2luZSB0cmFuc2xhdGVzIGZvciB0aGUgcGxheWVyJ3MgY29sb3Vyc1xuLy8gKHJUcmFuc2xhdGVQbGF5ZXJTa2luLCBhbmQgdGhlIG1lbnUncyBwbGF5ZXIgcHJldmlldykuXG5cbmltcG9ydCB7IE1kbF9Ob3JtYWxJbmRleCwgTWRsX1dyaXRlIH0gZnJvbSBcIi4vbWRsLmpzXCI7XG5pbXBvcnQgeyBEaXRoZXIsIEltYWdlLCBpbkNpcmNsZSB9IGZyb20gXCIuL3Jhc3Rlci5qc1wiO1xuXG4vKiogV2hlcmUgdGhlIG1vZGVsIGdvZXMgaW4gdGhlIHBhayAqL1xuZXhwb3J0IGNvbnN0IFBMQVlFUl9NRExfTkFNRSA9IFwicHJvZ3MvcGxheWVyLm1kbFwiO1xuXG4vKiogVGhlIGZyYW1lcywgYnkgbnVtYmVyOiB3aGF0IHRoZSBRdWFrZUMgc2V0cyBzZWxmLmZyYW1lIHRvICovXG5leHBvcnQgY29uc3QgUExBWUVSX01ETF9GUkFNRVMgPSBbXCJzdGFuZFwiLCBcImFpclwiXTtcblxuZXhwb3J0IGNvbnN0IFBMQVlFUl9TS0lOX1dJRFRIID0gMTI4O1xuZXhwb3J0IGNvbnN0IFBMQVlFUl9TS0lOX0hFSUdIVCA9IDk2O1xuXG4vKiogTW9kZWwgdW5pdHMgcGVyIHZlcnRleCBieXRlLCBhbmQgdGhlIG1vZGVsLXNwYWNlIGNvcm5lciBvZiBieXRlICgwLCAwLCAwKSAqL1xuY29uc3QgU0NBTEUgPSAwLjI1O1xuY29uc3QgU0NBTEVfT1JJR0lOID0gWy0zMiwgLTMyLCAtMjRdO1xuXG4vKiogVGhlIHRhbGxlc3QgdGhlIG1vZGVsIGlzIGRyYXduLCBwYXN0IHRoZSBodWxsJ3MgLTI0IGFuZCAzMiAqL1xuY29uc3QgQk9VTkRJTkdfUkFESVVTID0gNDA7XG5cbi8vIFRoZSBwYWxldHRlIHJhbmdlcyB0aGUgc2tpbiB1c2VzIChnZngvcGFsZXR0ZS5sbXAncyByb3dzKVxuY29uc3QgU0tJTl9UT05FID0gWzEyMCwgMTIxLCAxMjIsIDEyMywgMTI0LCAxMjUsIDEyNl07IC8vIGZsZXNoLCBkYXJrIHRvIGxpZ2h0XG5jb25zdCBMRUFUSEVSID0gODA7IC8vIDgwLTk1LCBkYXJrIHRvIGxpZ2h0XG5jb25zdCBTSElSVCA9IDE2OyAvLyAxNi0zMTogdHJhbnNsYXRlZCBieSB0aGUgdG9wIGNvbG91clxuY29uc3QgUEFOVFMgPSA5NjsgLy8gOTYtMTExOiB0cmFuc2xhdGVkIGJ5IHRoZSBib3R0b20gY29sb3VyXG5jb25zdCBHT0xEID0gMTkyOyAvLyAxOTItMTk5LCBicmlnaHQgdG8gZGFya1xuY29uc3QgQkxVRSA9IDIwODsgLy8gMjA4LTIxNSwgYnJpZ2h0IHRvIGRhcmtcbmNvbnN0IEdSQVkgPSAwOyAvLyAwLTE1LCBibGFjayB0byB3aGl0ZVxuY29uc3QgT1VUTElORSA9IDE7XG5cbi8qKlxuICogVGhlIGJveGVzLiBFYWNoIGlzIGEgaGV4YWhlZHJvbjogY29ybmVyIChhLCBiLCBjKSBvZiBhLCBiLCBjIGluIDAgYW5kIDEgaXNcbiAqIG8gKyBhKkEgKyBiKkIgKyBjKkMuIEEsIEIsIEMgYXJlIHJpZ2h0LWhhbmRlZCAoQSB4IEIgLiBDID4gMCksIHdoaWNoXG4gKiB0aGUgZmFjZXMnIHdpbmRpbmcgYmVsb3cgcmVsaWVzIG9uLCBzbyB0aGUgd2luZ3MsIHdoaWNoIGFyZSBtaXJyb3JlZCwgc3dhcFxuICogdHdvIG9mIHRoZWlyIGVkZ2VzLiBgc3RhbmRgIGFuZCBgYWlyYCBnaXZlIG8sIEEsIEIsIEMgaW4gZWFjaCBmcmFtZS5cbiAqL1xuY29uc3QgQk9YX0xFR19MID0ge1xuICBwYXJ0OiBcImxlZ1wiLFxuICBzdGFuZDogW1stNCwgMSwgLTI0XSwgWzgsIDAsIDBdLCBbMCwgOCwgMF0sIFswLCAwLCAyMF1dLFxufTtcbmNvbnN0IEJPWF9MRUdfUiA9IHtcbiAgcGFydDogXCJsZWdcIixcbiAgc3RhbmQ6IFtbLTQsIC05LCAtMjRdLCBbOCwgMCwgMF0sIFswLCA4LCAwXSwgWzAsIDAsIDIwXV0sXG59O1xuY29uc3QgQk9YX1RPUlNPID0ge1xuICBwYXJ0OiBcInRvcnNvXCIsXG4gIHN0YW5kOiBbWy01LCAtMTAsIC00XSwgWzEwLCAwLCAwXSwgWzAsIDIwLCAwXSwgWzAsIDAsIDE4XV0sXG59O1xuY29uc3QgQk9YX0FSTV9MID0ge1xuICBwYXJ0OiBcImFybVwiLFxuICBzdGFuZDogW1stMywgMTAsIDFdLCBbNiwgMCwgMF0sIFswLCA1LCAwXSwgWzAsIDAsIDEzXV0sXG59O1xuY29uc3QgQk9YX0FSTV9SID0ge1xuICBwYXJ0OiBcImFybVwiLFxuICBzdGFuZDogW1stMywgLTE1LCAxXSwgWzYsIDAsIDBdLCBbMCwgNSwgMF0sIFswLCAwLCAxM11dLFxufTtcbmNvbnN0IEJPWF9IRUFEID0ge1xuICBwYXJ0OiBcImhlYWRcIixcbiAgc3RhbmQ6IFtbLTcsIC03LCAxNF0sIFsxNCwgMCwgMF0sIFswLCAxNCwgMF0sIFswLCAwLCAxNF1dLFxufTtcbmNvbnN0IEJPWF9HT0dHTEVTID0ge1xuICBwYXJ0OiBcImdvZ2dsZXNcIixcbiAgc3RhbmQ6IFtbNywgLTYsIDE5XSwgWzIsIDAsIDBdLCBbMCwgMTIsIDBdLCBbMCwgMCwgNV1dLFxufTtcbi8vIExlZnQgd2luZzogYWxvbmcgRCAodGhlIHdpbmcncyBsZW5ndGgpLCBhY3Jvc3MgVywgdGhpY2sgYWxvbmcgVC4gRm9sZGVkIGl0XG4vLyBzdGFuZHMgYmVoaW5kIHRoZSBiYWNrLCBzcHJlYWQgaXQgbGllcyBmbGF0IG91dCB0byB0aGUgc2lkZS5cbmNvbnN0IFdJTkdfTF9TVEFORCA9IHsgbzogWy01LCAxLCAyXSwgZDogWy0zLCAzLCAxNl0sIHc6IFswLCA2LCAwXSB9O1xuY29uc3QgV0lOR19MX0FJUiA9IHsgbzogWy01LCA0LCAxMF0sIGQ6IFstMywgMjAsIDZdLCB3OiBbLTgsIDAsIDBdIH07XG5jb25zdCBXSU5HX1NUQU5EX1QgPSBbLTIsIDAsIDBdO1xuY29uc3QgV0lOR19BSVJfVCA9IFswLCAwLCAyXTtcbi8vIFRoZSByaWdodCB3aW5nIGlzIHRoZSBsZWZ0J3MgbWlycm9yIGltYWdlIGluIHk7IG1pcnJvcmluZyBmbGlwcyB0aGVcbi8vIGhhbmRlZG5lc3MsIHNvIGl0cyBlZGdlcyBhcmUgKFcsIEQsIFQpIHdoZXJlIHRoZSBsZWZ0J3MgYXJlIChELCBXLCBUKS5cbmZ1bmN0aW9uIG1pcnJvclkodikge1xuICByZXR1cm4gW3ZbMF0sIC12WzFdLCB2WzJdXTtcbn1cbmNvbnN0IEJPWF9XSU5HX0wgPSB7XG4gIHBhcnQ6IFwid2luZ1wiLFxuICBzdGFuZDogW1dJTkdfTF9TVEFORC5vLCBXSU5HX0xfU1RBTkQuZCwgV0lOR19MX1NUQU5ELncsIFdJTkdfU1RBTkRfVF0sXG4gIGFpcjogW1dJTkdfTF9BSVIubywgV0lOR19MX0FJUi5kLCBXSU5HX0xfQUlSLncsIFdJTkdfQUlSX1RdLFxufTtcbmNvbnN0IEJPWF9XSU5HX1IgPSB7XG4gIHBhcnQ6IFwid2luZ1wiLFxuICBzdGFuZDogW1xuICAgIG1pcnJvclkoV0lOR19MX1NUQU5ELm8pLFxuICAgIG1pcnJvclkoV0lOR19MX1NUQU5ELncpLFxuICAgIG1pcnJvclkoV0lOR19MX1NUQU5ELmQpLFxuICAgIFdJTkdfU1RBTkRfVCxcbiAgXSxcbiAgYWlyOiBbXG4gICAgbWlycm9yWShXSU5HX0xfQUlSLm8pLFxuICAgIG1pcnJvclkoV0lOR19MX0FJUi53KSxcbiAgICBtaXJyb3JZKFdJTkdfTF9BSVIuZCksXG4gICAgV0lOR19BSVJfVCxcbiAgXSxcbn07XG5cbmNvbnN0IEJPWEVTID0gW1xuICBCT1hfTEVHX0wsXG4gIEJPWF9MRUdfUixcbiAgQk9YX1RPUlNPLFxuICBCT1hfQVJNX0wsXG4gIEJPWF9BUk1fUixcbiAgQk9YX0hFQUQsXG4gIEJPWF9HT0dHTEVTLFxuICBCT1hfV0lOR19MLFxuICBCT1hfV0lOR19SLFxuXTtcblxuLyoqXG4gKiBUaGUgc2l4IGZhY2VzIG9mIGEgYm94IGFzIGNvcm5lciBpbmRpY2VzIChhICogNCArIGIgKiAyICsgYyksIGNvdW50ZXItXG4gKiBjbG9ja3dpc2Ugc2VlbiBmcm9tIG91dHNpZGUgd2hlbiBBLCBCLCBDIGFyZSByaWdodC1oYW5kZWQuXG4gKi9cbmNvbnN0IEZBQ0VTID0gW1xuICBbNCwgNiwgNywgNV0sIC8vIGEgPSAxXG4gIFswLCAxLCAzLCAyXSwgLy8gYSA9IDBcbiAgWzIsIDMsIDcsIDZdLCAvLyBiID0gMVxuICBbMCwgNCwgNSwgMV0sIC8vIGIgPSAwXG4gIFsxLCA1LCA3LCAzXSwgLy8gYyA9IDFcbiAgWzAsIDIsIDYsIDRdLCAvLyBjID0gMFxuXTtcblxuLyoqIFRoZSBjb3JuZXJzIG9mIGEgYm94IGluIGEgZnJhbWU6IDggW3gsIHksIHpdICovXG5mdW5jdGlvbiBDb3JuZXJzKGJveCwgZnJhbWUpIHtcbiAgY29uc3QgW28sIGEsIGIsIGNdID0gZnJhbWUgPT09IDEgJiYgYm94LmFpciAhPT0gdW5kZWZpbmVkID9cbiAgICBib3guYWlyIDpcbiAgICBib3guc3RhbmQ7XG4gIGNvbnN0IG91dCA9IFtdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IDg7IGkrKykge1xuICAgIGNvbnN0IGZhID0gKGkgPj4gMikgJiAxO1xuICAgIGNvbnN0IGZiID0gKGkgPj4gMSkgJiAxO1xuICAgIGNvbnN0IGZjID0gaSAmIDE7XG4gICAgb3V0LnB1c2goW1xuICAgICAgb1swXSArIGZhICogYVswXSArIGZiICogYlswXSArIGZjICogY1swXSxcbiAgICAgIG9bMV0gKyBmYSAqIGFbMV0gKyBmYiAqIGJbMV0gKyBmYyAqIGNbMV0sXG4gICAgICBvWzJdICsgZmEgKiBhWzJdICsgZmIgKiBiWzJdICsgZmMgKiBjWzJdLFxuICAgIF0pO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbmZ1bmN0aW9uIENyb3NzKHUsIHYpIHtcbiAgcmV0dXJuIFtcbiAgICB1WzFdICogdlsyXSAtIHVbMl0gKiB2WzFdLFxuICAgIHVbMl0gKiB2WzBdIC0gdVswXSAqIHZbMl0sXG4gICAgdVswXSAqIHZbMV0gLSB1WzFdICogdlswXSxcbiAgXTtcbn1cblxuZnVuY3Rpb24gU3ViKHUsIHYpIHtcbiAgcmV0dXJuIFt1WzBdIC0gdlswXSwgdVsxXSAtIHZbMV0sIHVbMl0gLSB2WzJdXTtcbn1cblxuLyoqIFRoZSBmYWNlJ3Mgb3V0d2FyZCBub3JtYWwgKG5vdCBhIHVuaXQgdmVjdG9yKSBhbmQgaXRzIGNlbnRyZSBzdW0gKi9cbmZ1bmN0aW9uIEZhY2VOb3JtYWwoY29ybmVycywgZmFjZSkge1xuICBjb25zdCBwID0gZmFjZS5tYXAoKGkpID0+IGNvcm5lcnNbaV0pO1xuICBsZXQgbiA9IENyb3NzKFN1YihwWzFdLCBwWzBdKSwgU3ViKHBbMl0sIHBbMV0pKTtcbiAgY29uc3QgY2VudHJlID0gWzAsIDAsIDBdO1xuICBmb3IgKGNvbnN0IGMgb2YgY29ybmVycykge1xuICAgIGZvciAobGV0IGsgPSAwOyBrIDwgMzsgaysrKSBjZW50cmVba10gKz0gY1trXSAvIDg7XG4gIH1cbiAgY29uc3Qgb3V0ID0gWzAsIDAsIDBdO1xuICBmb3IgKGNvbnN0IHEgb2YgcCkge1xuICAgIGZvciAobGV0IGsgPSAwOyBrIDwgMzsgaysrKSBvdXRba10gKz0gcVtrXSAvIDQ7XG4gIH1cbiAgZm9yIChsZXQgayA9IDA7IGsgPCAzOyBrKyspIG91dFtrXSAtPSBjZW50cmVba107XG4gIGlmIChuWzBdICogb3V0WzBdICsgblsxXSAqIG91dFsxXSArIG5bMl0gKiBvdXRbMl0gPCAwKSB7XG4gICAgbiA9IFstblswXSwgLW5bMV0sIC1uWzJdXTtcbiAgfVxuICByZXR1cm4gbjtcbn1cblxuLyoqXG4gKiBXaGljaCB3YXkgYSBmYWNlIGlzIHByb2plY3RlZCBvbnRvIHRoZSBza2luOiBpdHMgZG9taW5hbnQgYXhpcywgYXMgXCIreFwiLFxuICogXCIteFwiLCBcIit5XCIsIFwiLXlcIiwgXCIrelwiIG9yIFwiLXpcIiAodGhlIG1vZGVsJ3MgYXhlcywgeCBmb3J3YXJkLCB5IGxlZnQsIHogdXApLlxuICovXG5mdW5jdGlvbiBGYWNlQXhpcyhuKSB7XG4gIGNvbnN0IGF4ID0gTWF0aC5hYnMoblswXSk7XG4gIGNvbnN0IGF5ID0gTWF0aC5hYnMoblsxXSk7XG4gIGNvbnN0IGF6ID0gTWF0aC5hYnMoblsyXSk7XG4gIGlmIChheCA+PSBheSAmJiBheCA+PSBheikgcmV0dXJuIG5bMF0gPj0gMCA/IFwiK3hcIiA6IFwiLXhcIjtcbiAgaWYgKGF5ID49IGF6KSByZXR1cm4gblsxXSA+PSAwID8gXCIreVwiIDogXCIteVwiO1xuICByZXR1cm4gblsyXSA+PSAwID8gXCIrelwiIDogXCItelwiO1xufVxuXG4vKipcbiAqIFRoZSBwaWN0dXJlIGNvb3JkaW5hdGVzIG9mIGEgcG9pbnQgb24gYSBmYWNlIG9mIHRoaXMgYXhpcywgc2VlbiBmcm9tXG4gKiBvdXRzaWRlIHdpdGggdGhlIGZyb250ICgreCkgYXQgdGhlIHRvcCBmb3IgdGhlIHRvcCBhbmQgYm90dG9tLCBhbmQgK3ogdXBcbiAqIGZvciB0aGUgc2lkZXM6IFt1IHRvIHRoZSByaWdodCwgdiBkb3duXS5cbiAqL1xuZnVuY3Rpb24gUHJvamVjdChheGlzLCBwKSB7XG4gIHN3aXRjaCAoYXhpcykge1xuICAgIGNhc2UgXCIreFwiOlxuICAgICAgcmV0dXJuIFtwWzFdLCAtcFsyXV07XG4gICAgY2FzZSBcIi14XCI6XG4gICAgICByZXR1cm4gWy1wWzFdLCAtcFsyXV07XG4gICAgY2FzZSBcIit5XCI6XG4gICAgICByZXR1cm4gWy1wWzBdLCAtcFsyXV07XG4gICAgY2FzZSBcIi15XCI6XG4gICAgICByZXR1cm4gW3BbMF0sIC1wWzJdXTtcbiAgICBjYXNlIFwiK3pcIjpcbiAgICAgIHJldHVybiBbLXBbMV0sIC1wWzBdXTtcbiAgICBkZWZhdWx0OlxuICAgICAgcmV0dXJuIFtwWzFdLCAtcFswXV07XG4gIH1cbn1cblxuLyoqIFRoZSBzaGFkZSBvZiBhIHJhbXA6IGJhc2UgKyB0aGUgb2Zmc2V0LCBkaXRoZXJlZCBieSBwb3NpdGlvbiwgMCB0byAxNSAqL1xuZnVuY3Rpb24gUmFtcCh4LCB5LCBiYXNlLCB0MTZ4MTYpIHtcbiAgY29uc3Qgd2hvbGUgPSB0MTZ4MTYgPj4gNDtcbiAgcmV0dXJuIERpdGhlcih4LCB5LCBiYXNlICsgd2hvbGUsIGJhc2UgKyB3aG9sZSArIDEsIHQxNngxNiAmIDE1KTtcbn1cblxuLy8gUGFpbnRlcnM6IGRyYXcgYSBmYWNlJ3MgdGlsZSAoYW4gSW1hZ2UpIGJ5IHBhcnQgYW5kIGF4aXNcblxuZnVuY3Rpb24gUGFpbnRMZWcodGlsZSwgYXhpcykge1xuICBjb25zdCB7IHdpZHRoOiB3LCBoZWlnaHQ6IGggfSA9IHRpbGU7XG4gIGZvciAobGV0IHkgPSAwOyB5IDwgaDsgeSsrKSB7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCB3OyB4KyspIHtcbiAgICAgIGlmIChheGlzID09PSBcIi16XCIpIHtcbiAgICAgICAgdGlsZS5zZXQoeCwgeSwgTEVBVEhFUiArIDIgKyAoKHggKyB5KSAmIDEpKTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICAvLyB0cm91c2VycywgbGlnaHRlciBhdCB0aGUgdG9wOyBib290cyB0aGUgYm90dG9tIDUgcm93c1xuICAgICAgY29uc3Qgc2hhZGUgPSAxMiAqIDE2IC0gTWF0aC5mbG9vcih5ICogNiAqIDE2IC8gaCkgLVxuICAgICAgICAoYXhpcyA9PT0gXCIreFwiIHx8IGF4aXMgPT09IFwiLXhcIiA/IDAgOiAxNik7XG4gICAgICBpZiAoYXhpcyAhPT0gXCIrelwiICYmIHkgPj0gaCAtIDUpIHtcbiAgICAgICAgdGlsZS5zZXQoeCwgeSwgeSA9PT0gaCAtIDUgPyBMRUFUSEVSICsgMyA6IExFQVRIRVIgKyA4IC0gKHkgLSBoICsgNSkpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGlsZS5zZXQoeCwgeSwgUmFtcCh4LCB5LCBQQU5UUywgc2hhZGUpKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbn1cblxuZnVuY3Rpb24gUGFpbnRUb3Jzbyh0aWxlLCBheGlzKSB7XG4gIGNvbnN0IHsgd2lkdGg6IHcsIGhlaWdodDogaCB9ID0gdGlsZTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBoOyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHc7IHgrKykge1xuICAgICAgY29uc3Qgc2lkZSA9IGF4aXMgPT09IFwiK3lcIiB8fCBheGlzID09PSBcIi15XCI7XG4gICAgICBjb25zdCBzaGFkZSA9IChzaWRlID8gOSA6IDEyKSAqIDE2IC0gTWF0aC5mbG9vcih5ICogNCAqIDE2IC8gaCk7XG4gICAgICB0aWxlLnNldCh4LCB5LCBSYW1wKHgsIHksIFNISVJULCBzaGFkZSkpO1xuICAgIH1cbiAgfVxuICBpZiAoYXhpcyA9PT0gXCIrelwiIHx8IGF4aXMgPT09IFwiLXpcIikge1xuICAgIHRpbGUucmVjdCgwLCAwLCB3LCBoLCBheGlzID09PSBcIit6XCIgPyBTSElSVCArIDEwIDogTEVBVEhFUiArIDYpO1xuICAgIHJldHVybjtcbiAgfVxuICAvLyB0aGUgYmVsdCwgb3ZlciB0aGUgYm90dG9tIG9mIHRoZSB0b3Jzbywgd2l0aCBhIGdvbGQgYnVja2xlIGluIGZyb250XG4gIHRpbGUuZmlsbCgwLCBoIC0gNCwgdywgMiwgTEVBVEhFUiArIDgpO1xuICB0aWxlLmZpbGwoMCwgaCAtIDIsIHcsIDIsIExFQVRIRVIgKyAzKTtcbiAgaWYgKGF4aXMgPT09IFwiK3hcIikge1xuICAgIHRpbGUuZmlsbCgodyA+PiAxKSAtIDEsIGggLSA1LCAzLCA0LCBHT0xEICsgMik7XG4gICAgdGlsZS5maWxsKHcgPj4gMSwgaCAtIDQsIDEsIDIsIExFQVRIRVIgKyAzKTtcbiAgICAvLyBJY2FybydzIHN1biBvbiB0aGUgY2hlc3RcbiAgICBjb25zdCBjeCA9IHcgPj4gMTtcbiAgICBmb3IgKGxldCB5ID0gMDsgeSA8IGg7IHkrKykge1xuICAgICAgZm9yIChsZXQgeCA9IDA7IHggPCB3OyB4KyspIHtcbiAgICAgICAgaWYgKGluQ2lyY2xlKHggKyAwLjUsIHkgKyAwLjUsIGN4ICsgMC41LCA0LjUsIDIuMikpIHtcbiAgICAgICAgICB0aWxlLnNldCh4LCB5LCBHT0xEICsgKHkgPCA0ID8gMCA6IDMpKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICBmb3IgKGNvbnN0IFtkeCwgZHldIG9mIFtbMCwgLTNdLCBbLTMsIDBdLCBbMywgMF0sIFstMiwgLTJdLCBbMiwgLTJdXSkge1xuICAgICAgdGlsZS5zZXQoY3ggKyBkeCwgNCArIGR5LCBHT0xEICsgNik7XG4gICAgfVxuICB9IGVsc2UgaWYgKGF4aXMgPT09IFwiLXhcIikge1xuICAgIC8vIHRoZSB3aW5ncycgaGFybmVzczogdHdvIHN0cmFwcyBjcm9zc2luZyB0aGUgYmFja1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgaCAtIDQ7IGkrKykge1xuICAgICAgdGlsZS5zZXQoKCh3ID4+IDEpIC0gNSArIChpID4+IDEpKSB8IDAsIGksIExFQVRIRVIgKyA2KTtcbiAgICAgIHRpbGUuc2V0KCgodyA+PiAxKSArIDUgLSAoaSA+PiAxKSkgfCAwLCBpLCBMRUFUSEVSICsgNik7XG4gICAgfVxuICB9XG59XG5cbmZ1bmN0aW9uIFBhaW50QXJtKHRpbGUsIGF4aXMpIHtcbiAgY29uc3QgeyB3aWR0aDogdywgaGVpZ2h0OiBoIH0gPSB0aWxlO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IGg7IHkrKykge1xuICAgIGZvciAobGV0IHggPSAwOyB4IDwgdzsgeCsrKSB7XG4gICAgICBpZiAoYXhpcyA9PT0gXCItelwiKSB7XG4gICAgICAgIHRpbGUuc2V0KHgsIHksIFNLSU5fVE9ORVszICsgKCh4ICsgeSkgJiAxKV0pO1xuICAgICAgfSBlbHNlIGlmIChheGlzICE9PSBcIit6XCIgJiYgeSA+PSBoIC0gMykge1xuICAgICAgICB0aWxlLnNldCh4LCB5LCB5ID09PSBoIC0gMyA/IFNLSU5fVE9ORVs0XSA6IFNLSU5fVE9ORVszXSk7IC8vIHRoZSBoYW5kXG4gICAgICB9IGVsc2UgaWYgKGF4aXMgIT09IFwiK3pcIiAmJiB5ID09PSBoIC0gNCkge1xuICAgICAgICB0aWxlLnNldCh4LCB5LCBMRUFUSEVSICsgOCk7IC8vIHRoZSBjdWZmXG4gICAgICB9IGVsc2Uge1xuICAgICAgICBjb25zdCBzaGFkZSA9IDExICogMTYgLSBNYXRoLmZsb29yKHkgKiA0ICogMTYgLyBoKTtcbiAgICAgICAgdGlsZS5zZXQoeCwgeSwgUmFtcCh4LCB5LCBTSElSVCwgc2hhZGUpKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbn1cblxuZnVuY3Rpb24gUGFpbnRIZWFkKHRpbGUsIGF4aXMpIHtcbiAgY29uc3QgeyB3aWR0aDogdywgaGVpZ2h0OiBoIH0gPSB0aWxlO1xuICBpZiAoYXhpcyA9PT0gXCItelwiKSB7XG4gICAgdGlsZS5yZWN0KDAsIDAsIHcsIGgsIFNLSU5fVE9ORVsxXSk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGlmIChheGlzID09PSBcIit6XCIpIHtcbiAgICAvLyB0aGUgY2FwIGZyb20gYWJvdmUsIHdpdGggdGhlIHN1biBvbiBpdFxuICAgIGZvciAobGV0IHkgPSAwOyB5IDwgaDsgeSsrKSB7XG4gICAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHc7IHgrKykge1xuICAgICAgICB0aWxlLnNldCh4LCB5LCBSYW1wKHgsIHksIExFQVRIRVIsIDkgKiAxNiArICh4IDwgdyAvIDIgPyA4IDogMCkpKTtcbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3QgY3ggPSB3IC8gMjtcbiAgICBjb25zdCBjeSA9IGggLyAyO1xuICAgIHRpbGUuc2hhcGUoXG4gICAgICAoeCwgeSkgPT4gaW5DaXJjbGUoeCwgeSwgY3gsIGN5LCA0LjIpLFxuICAgICAgKHgsIHkpID0+IChpbkNpcmNsZSh4ICsgMC41LCB5ICsgMC41LCBjeCwgY3ksIDIuNikgPyBHT0xEIDogR09MRCArIDQpLFxuICAgICk7XG4gICAgZm9yIChsZXQgaSA9IC02OyBpIDw9IDY7IGkgKz0gMykge1xuICAgICAgdGlsZS5zZXQoTWF0aC5mbG9vcihjeCArIGkpLCBNYXRoLmZsb29yKGN5KSAtIDUsIEdPTEQgKyA1KTtcbiAgICAgIHRpbGUuc2V0KE1hdGguZmxvb3IoY3ggKyBpKSwgTWF0aC5mbG9vcihjeSkgKyA1LCBHT0xEICsgNSk7XG4gICAgICB0aWxlLnNldChNYXRoLmZsb29yKGN4KSAtIDUsIE1hdGguZmxvb3IoY3kgKyBpKSwgR09MRCArIDUpO1xuICAgICAgdGlsZS5zZXQoTWF0aC5mbG9vcihjeCkgKyA1LCBNYXRoLmZsb29yKGN5ICsgaSksIEdPTEQgKyA1KTtcbiAgICB9XG4gICAgcmV0dXJuO1xuICB9XG4gIGNvbnN0IGNhcFJvd3MgPSBheGlzID09PSBcIi14XCIgPyA4IDogNTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBoOyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHc7IHgrKykge1xuICAgICAgaWYgKHkgPCBjYXBSb3dzKSB7XG4gICAgICAgIHRpbGUuc2V0KHgsIHksIFJhbXAoeCwgeSwgTEVBVEhFUiwgMTAgKiAxNiAtIHkgKiA4KSk7XG4gICAgICB9IGVsc2UgaWYgKHkgPT09IGNhcFJvd3MpIHtcbiAgICAgICAgdGlsZS5zZXQoeCwgeSwgTEVBVEhFUiArIDIpOyAvLyB0aGUgY2FwJ3MgZWRnZVxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGlsZS5zZXQoeCwgeSwgUmFtcCh4LCB5LCBTS0lOX1RPTkVbMl0sIDI0ICsgKCh4ICogNSkgPj4gMSkpKTtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgaWYgKGF4aXMgPT09IFwiK3hcIikge1xuICAgIC8vIHRoZSBub3NlIGFuZCB0aGUgbW91dGgsIHVuZGVyIHRoZSBnb2dnbGVzXG4gICAgdGlsZS5zZXQodyA+PiAxLCBoIC0gNiwgU0tJTl9UT05FWzFdKTtcbiAgICB0aWxlLnNldCgodyA+PiAxKSAtIDEsIGggLSA2LCBTS0lOX1RPTkVbMV0pO1xuICAgIHRpbGUuZmlsbCgodyA+PiAxKSAtIDIsIGggLSAzLCA1LCAxLCBTS0lOX1RPTkVbMF0pO1xuICAgIHRpbGUuc2V0KCh3ID4+IDEpIC0gMywgaCAtIDQsIFNLSU5fVE9ORVswXSk7XG4gICAgdGlsZS5zZXQoKHcgPj4gMSkgKyAzLCBoIC0gNCwgU0tJTl9UT05FWzBdKTtcbiAgfSBlbHNlIGlmIChheGlzID09PSBcIit5XCIgfHwgYXhpcyA9PT0gXCIteVwiKSB7XG4gICAgLy8gYSBzdHJhcCBhY3Jvc3MgdGhlIGNhcCdzIGJhbmQgYW5kIGFuIGVhclxuICAgIHRpbGUuZmlsbCgwLCBjYXBSb3dzICsgMSwgdywgMSwgTEVBVEhFUiArIDMpO1xuICAgIHRpbGUuZmlsbCgodyA+PiAxKSAtIDEsIGNhcFJvd3MgKyAzLCAzLCAzLCBTS0lOX1RPTkVbMV0pO1xuICB9XG59XG5cbmZ1bmN0aW9uIFBhaW50R29nZ2xlcyh0aWxlLCBheGlzKSB7XG4gIGNvbnN0IHsgd2lkdGg6IHcsIGhlaWdodDogaCB9ID0gdGlsZTtcbiAgdGlsZS5yZWN0KDAsIDAsIHcsIGgsIExFQVRIRVIgKyA0KTtcbiAgaWYgKGF4aXMgIT09IFwiK3hcIikgcmV0dXJuO1xuICAvLyB0d28gcm91bmQgbGVuc2VzIGluIGEgbGVhdGhlciBmcmFtZVxuICBmb3IgKGNvbnN0IGN4IG9mIFt3ICogMC4yOCwgdyAqIDAuNzJdKSB7XG4gICAgdGlsZS5zaGFwZShcbiAgICAgICh4LCB5KSA9PiBpbkNpcmNsZSh4LCB5LCBjeCwgaCAvIDIsIGggLyAyIC0gMC40KSxcbiAgICAgIChfeCwgeSkgPT4gKHkgPCBoIC8gMiAtIDEgPyBCTFVFICsgMSA6IEJMVUUgKyA0KSxcbiAgICApO1xuICAgIHRpbGUuc2V0KE1hdGguZmxvb3IoY3gpIC0gMSwgMSwgR1JBWSArIDE1KTsgLy8gdGhlIGdsaW50XG4gICAgdGlsZS5zZXQoTWF0aC5mbG9vcihjeCksIDEsIEdSQVkgKyAxMik7XG4gIH1cbn1cblxuZnVuY3Rpb24gUGFpbnRXaW5nKHRpbGUpIHtcbiAgY29uc3QgeyB3aWR0aDogdywgaGVpZ2h0OiBoIH0gPSB0aWxlO1xuICB0aWxlLnJlY3QoMCwgMCwgdywgaCwgR1JBWSArIDEwKTtcbiAgaWYgKHcgPCA2IHx8IGggPCA2KSByZXR1cm47XG4gIC8vIGZlYXRoZXJzOiBjb2x1bW5zIG9mIHdoaXRlIGFuZCBncmV5LCBkYXJrZXIgYXQgdGhlIHRpcCAodGhlIGJvdHRvbSlcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBoOyB5KyspIHtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHc7IHgrKykge1xuICAgICAgY29uc3QgZmVhdGhlciA9ICh4ID4+IDEpICYgMztcbiAgICAgIGxldCBjID0gR1JBWSArIDE1IC0gZmVhdGhlciAqIDI7XG4gICAgICBpZiAoeSA+IGggLSA1KSBjIC09ICh5IC0gaCArIDUpICogMjtcbiAgICAgIGlmICgoeCAmIDEpID09PSAxICYmIHkgPiBoID4+IDEpIGMgLT0gMTtcbiAgICAgIHRpbGUuc2V0KHgsIHksIGMpO1xuICAgIH1cbiAgfVxuICB0aWxlLmZpbGwoMCwgMCwgdywgMSwgR1JBWSArIDkpOyAvLyB0aGUgbGVhZGluZyBlZGdlXG59XG5cbmNvbnN0IFBBSU5URVJTID0ge1xuICBsZWc6IFBhaW50TGVnLFxuICB0b3JzbzogUGFpbnRUb3JzbyxcbiAgYXJtOiBQYWludEFybSxcbiAgaGVhZDogUGFpbnRIZWFkLFxuICBnb2dnbGVzOiBQYWludEdvZ2dsZXMsXG4gIHdpbmc6IFBhaW50V2luZyxcbn07XG5cbi8qKlxuICogVGhlIG1vZGVsJ3MgbWVzaCBhbmQgc2tpbiwgYnVpbHQgb25jZTogdGlsZXMgbGFpZCBvdXQgYnkgcGxhbmFyIHByb2plY3Rpb25cbiAqIGZyb20gdGhlIHN0YW5kIHBvc2UsIGVhY2ggdmVydGV4J3Mgc2tpbiBjb29yZGluYXRlcyBhbmQgbGlnaHQgbm9ybWFsLCB0aGVcbiAqIHRyaWFuZ2xlcy4gUmV0dXJucyB7IHNraW4sIHZlcnRzOiBbeyBzLCB0LCBub3JtYWwsIGJveCwgY29ybmVyIH1dLFxuICogdHJpczogW1thLCBiLCBjXV0gfSBhbmQgdGhlIGZyYW1lcycgcG9zaXRpb25zIGFyZSBGcmFtZV9Qb3NpdGlvbnMuXG4gKi9cbmZ1bmN0aW9uIEJ1aWxkTWVzaCgpIHtcbiAgY29uc3Qgc2tpbiA9IG5ldyBJbWFnZShQTEFZRVJfU0tJTl9XSURUSCwgUExBWUVSX1NLSU5fSEVJR0hULCBPVVRMSU5FKTtcbiAgY29uc3QgdmVydHMgPSBbXTtcbiAgY29uc3QgdHJpcyA9IFtdO1xuICAvLyBzaGVsZiBwYWNraW5nLCBvbmUgcGl4ZWwgYXBhcnRcbiAgbGV0IGN1cnNvclggPSAwO1xuICBsZXQgY3Vyc29yWSA9IDA7XG4gIGxldCByb3dIZWlnaHQgPSAwO1xuXG4gIGZvciAoY29uc3QgW2JveEluZGV4LCBib3hdIG9mIEJPWEVTLmVudHJpZXMoKSkge1xuICAgIGNvbnN0IGNvcm5lcnMgPSBDb3JuZXJzKGJveCwgMCk7XG4gICAgY29uc3QgWywgYSwgYiwgY10gPSBib3guc3RhbmQ7XG4gICAgY29uc3QgZGV0ID0gYVswXSAqIChiWzFdICogY1syXSAtIGJbMl0gKiBjWzFdKSArXG4gICAgICBhWzFdICogKGJbMl0gKiBjWzBdIC0gYlswXSAqIGNbMl0pICsgYVsyXSAqIChiWzBdICogY1sxXSAtIGJbMV0gKiBjWzBdKTtcbiAgICBpZiAoZGV0IDw9IDApIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIlBsYXllck1kbDogYm94IFwiICsgYm94SW5kZXggKyBcIiBpcyBtaXJyb3JlZFwiKTtcbiAgICB9XG4gICAgaWYgKGJveC5haXIgIT09IHVuZGVmaW5lZCkge1xuICAgICAgY29uc3QgWywgYTEsIGIxLCBjMV0gPSBib3guYWlyO1xuICAgICAgY29uc3QgZGV0MSA9IGExWzBdICogKGIxWzFdICogYzFbMl0gLSBiMVsyXSAqIGMxWzFdKSArXG4gICAgICAgIGExWzFdICogKGIxWzJdICogYzFbMF0gLSBiMVswXSAqIGMxWzJdKSArXG4gICAgICAgIGExWzJdICogKGIxWzBdICogYzFbMV0gLSBiMVsxXSAqIGMxWzBdKTtcbiAgICAgIGlmIChkZXQxIDw9IDApIHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiUGxheWVyTWRsOiBib3ggXCIgKyBib3hJbmRleCArIFwiIHR1cm5zIGluc2lkZSBvdXRcIik7XG4gICAgICB9XG4gICAgfVxuXG4gICAgZm9yIChjb25zdCBmYWNlIG9mIEZBQ0VTKSB7XG4gICAgICBjb25zdCBuID0gRmFjZU5vcm1hbChjb3JuZXJzLCBmYWNlKTtcbiAgICAgIGNvbnN0IGF4aXMgPSBGYWNlQXhpcyhuKTtcbiAgICAgIGNvbnN0IHV2ID0gZmFjZS5tYXAoKGkpID0+IFByb2plY3QoYXhpcywgY29ybmVyc1tpXSkpO1xuICAgICAgbGV0IHVtaW4gPSAxZTk7XG4gICAgICBsZXQgdm1pbiA9IDFlOTtcbiAgICAgIGxldCB1bWF4ID0gLTFlOTtcbiAgICAgIGxldCB2bWF4ID0gLTFlOTtcbiAgICAgIGZvciAoY29uc3QgW3UsIHZdIG9mIHV2KSB7XG4gICAgICAgIHVtaW4gPSBNYXRoLm1pbih1bWluLCB1KTtcbiAgICAgICAgdm1pbiA9IE1hdGgubWluKHZtaW4sIHYpO1xuICAgICAgICB1bWF4ID0gTWF0aC5tYXgodW1heCwgdSk7XG4gICAgICAgIHZtYXggPSBNYXRoLm1heCh2bWF4LCB2KTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHcgPSBNYXRoLm1heCgyLCBNYXRoLmNlaWwodW1heCAtIHVtaW4pKTtcbiAgICAgIGNvbnN0IGggPSBNYXRoLm1heCgyLCBNYXRoLmNlaWwodm1heCAtIHZtaW4pKTtcbiAgICAgIGlmIChjdXJzb3JYICsgdyA+IFBMQVlFUl9TS0lOX1dJRFRIKSB7XG4gICAgICAgIGN1cnNvclggPSAwO1xuICAgICAgICBjdXJzb3JZICs9IHJvd0hlaWdodCArIDE7XG4gICAgICAgIHJvd0hlaWdodCA9IDA7XG4gICAgICB9XG4gICAgICBpZiAoY3Vyc29yWSArIGggPiBQTEFZRVJfU0tJTl9IRUlHSFQpIHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiUGxheWVyTWRsOiB0aGUgdGlsZXMgZG9uJ3QgZml0IHRoZSBza2luXCIpO1xuICAgICAgfVxuICAgICAgY29uc3QgdGlsZSA9IG5ldyBJbWFnZSh3LCBoLCBPVVRMSU5FKTtcbiAgICAgIFBBSU5URVJTW2JveC5wYXJ0XSh0aWxlLCBheGlzKTtcbiAgICAgIGZvciAobGV0IHkgPSAwOyB5IDwgaDsgeSsrKSB7XG4gICAgICAgIGZvciAobGV0IHggPSAwOyB4IDwgdzsgeCsrKSB7XG4gICAgICAgICAgc2tpbi5zZXQoY3Vyc29yWCArIHgsIGN1cnNvclkgKyB5LCB0aWxlLmdldCh4LCB5KSk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgY29uc3Qgbm9ybWFsID0gTWRsX05vcm1hbEluZGV4KG5bMF0sIG5bMV0sIG5bMl0pO1xuICAgICAgY29uc3QgZmlyc3QgPSB2ZXJ0cy5sZW5ndGg7XG4gICAgICBmb3IgKGNvbnN0IFtrLCBpXSBvZiBmYWNlLmVudHJpZXMoKSkge1xuICAgICAgICBjb25zdCBbdSwgdl0gPSB1dltrXTtcbiAgICAgICAgLy8gdGV4ZWwgY2VudHJlczogdGhlIHF1YWQgc3BhbnMgdGhlIHRpbGUncyBmaXJzdCB0byBsYXN0IHRleGVsXG4gICAgICAgIGNvbnN0IHMgPSBjdXJzb3JYICtcbiAgICAgICAgICBNYXRoLnJvdW5kKCh1IC0gdW1pbikgLyAodW1heCAtIHVtaW4gfHwgMSkgKiAodyAtIDEpKTtcbiAgICAgICAgY29uc3QgdCA9IGN1cnNvclkgK1xuICAgICAgICAgIE1hdGgucm91bmQoKHYgLSB2bWluKSAvICh2bWF4IC0gdm1pbiB8fCAxKSAqIChoIC0gMSkpO1xuICAgICAgICB2ZXJ0cy5wdXNoKHsgczogcywgdDogdCwgbm9ybWFsOiBub3JtYWwsIGJveDogYm94SW5kZXgsIGNvcm5lcjogaSB9KTtcbiAgICAgIH1cbiAgICAgIC8vIGNsb2Nrd2lzZSBzZWVuIGZyb20gb3V0c2lkZSwgYXMgUXVha2UncyB0cmlhbmdsZXMgYXJlXG4gICAgICB0cmlzLnB1c2goW2ZpcnN0LCBmaXJzdCArIDMsIGZpcnN0ICsgMl0sIFtmaXJzdCwgZmlyc3QgKyAyLCBmaXJzdCArIDFdKTtcblxuICAgICAgY3Vyc29yWCArPSB3ICsgMTtcbiAgICAgIGlmIChoID4gcm93SGVpZ2h0KSByb3dIZWlnaHQgPSBoO1xuICAgIH1cbiAgfVxuICByZXR1cm4geyBza2luOiBza2luLCB2ZXJ0czogdmVydHMsIHRyaXM6IHRyaXMgfTtcbn1cblxuLyoqIFRoZSBwb3NpdGlvbnMgb2YgZXZlcnkgdmVydGV4IGluIGEgZnJhbWU6IFt4LCB5LCB6XSBpbiBtb2RlbCB1bml0cyAqL1xuZnVuY3Rpb24gRnJhbWVQb3NpdGlvbnMobWVzaCwgZnJhbWUpIHtcbiAgY29uc3QgY2FjaGUgPSBCT1hFUy5tYXAoKGJveCkgPT4gQ29ybmVycyhib3gsIGZyYW1lKSk7XG4gIHJldHVybiBtZXNoLnZlcnRzLm1hcCgodikgPT4gY2FjaGVbdi5ib3hdW3YuY29ybmVyXSk7XG59XG5cbi8qKiBCdWlsZHMgcHJvZ3MvcGxheWVyLm1kbCwgd2l0aCB0aGUgZnJhbWVzIG9mIFBMQVlFUl9NRExfRlJBTUVTICovXG5leHBvcnQgZnVuY3Rpb24gUGxheWVyTWRsX0J1aWxkKCkge1xuICBjb25zdCBtZXNoID0gQnVpbGRNZXNoKCk7XG4gIHJldHVybiBNZGxfV3JpdGUoe1xuICAgIHNraW46IG1lc2guc2tpbixcbiAgICB2ZXJ0czogbWVzaC52ZXJ0cyxcbiAgICB0cmlzOiBtZXNoLnRyaXMsXG4gICAgZnJhbWVzOiBQTEFZRVJfTURMX0ZSQU1FUy5tYXAoKG5hbWUsIGZyYW1lKSA9PiAoe1xuICAgICAgbmFtZSxcbiAgICAgIHBvc2l0aW9uczogRnJhbWVQb3NpdGlvbnMobWVzaCwgZnJhbWUpLFxuICAgIH0pKSxcbiAgICBzY2FsZTogU0NBTEUsXG4gICAgb3JpZ2luOiBTQ0FMRV9PUklHSU4sXG4gICAgcmFkaXVzOiBCT1VORElOR19SQURJVVMsXG4gICAgZXllOiBbMCwgMCwgMjJdLCAvLyB0aGUgUXVha2VDIHNldHMgdmlld19vZnNcbiAgfSk7XG59XG4iLCIvLyBXcml0ZXMgYSBXQVYgZmlsZSB0aGUgd2F5IHRoZSBlbmdpbmUgcmVhZHMgb25lICh3ZWItb25seSB0b29saW5nKTogOC1iaXRcbi8vIHVuc2lnbmVkIG1vbm8gUENNLCBhIFwiZm10IFwiIGNodW5rLCBhbiBvcHRpb25hbCBcImN1ZVwiIGNodW5rIHdpdGggb25lIGN1ZSBwb2ludFxuLy8gZm9yIGEgbG9vcGluZyBzb3VuZCwgdGhlbiB0aGUgXCJkYXRhXCIgY2h1bmsuIHNyYy9hdWRpby9zYW1wbGVfY2FjaGUudHMgZ2V0V2F2SW5mb1xuLy8gKGlkJ3Mgc25kX21lbS5jLCBRdWFrZVNwYXNtJ3MgYW5kIElyb253YWlsJ3MgY2hhbmdlcykgcmVhZHMgdGhlIGxvb3Agc3RhcnRcbi8vIGZyb20gdGhlIGN1ZSBwb2ludCdzIHNhbXBsZSBvZmZzZXQsIDMyIGJ5dGVzIGludG8gdGhlIGN1ZSBjaHVuaywgYW5kIHRoZVxuLy8gc2FtcGxlcyBmcm9tIHRoZSBkYXRhIGNodW5rOyBhIHNvdW5kIHdpdGggbm8gY3VlIGNodW5rIHBsYXlzIG9uY2UuXG5cbi8qKiBDbGlwIHJhdGUgb2YgZXZlcnkgc291bmQgaW4gdGhlIGJhc2UgKi9cbmV4cG9ydCBjb25zdCBXQVZfUkFURSA9IDExMDI1O1xuXG4vKipcbiAqIHNhbXBsZXM6IFVpbnQ4QXJyYXkgb2YgdW5zaWduZWQgOC1iaXQgbW9ubyBzYW1wbGVzOyBsb29wc3RhcnQ6IHRoZSBzYW1wbGVcbiAqIHRoZSBzb3VuZCBsb29wcyBiYWNrIHRvLCBvciAtMSBmb3IgYSBzb3VuZCB0aGF0IHBsYXlzIG9uY2UuIFJldHVybnMgdGhlXG4gKiBmaWxlJ3MgYnl0ZXMuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBXYXZfV3JpdGUoc2FtcGxlcywgbG9vcHN0YXJ0ID0gLTEsIHJhdGUgPSBXQVZfUkFURSkge1xuICBpZiAoTnVtYmVyLmlzSW50ZWdlcihsb29wc3RhcnQpID09PSBmYWxzZSB8fCBsb29wc3RhcnQgPCAtMSkge1xuICAgIHRocm93IG5ldyBFcnJvcihcIldhdl9Xcml0ZTogYmFkIGxvb3Agc3RhcnQgXCIgKyBsb29wc3RhcnQpO1xuICB9XG4gIGlmIChsb29wc3RhcnQgPj0gc2FtcGxlcy5sZW5ndGgpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJXYXZfV3JpdGU6IGxvb3Agc3RhcnQgaXMgcGFzdCB0aGUgZW5kXCIpO1xuICB9XG4gIGNvbnN0IGN1ZSA9IGxvb3BzdGFydCA+PSAwO1xuICBjb25zdCBjdWVTaXplID0gY3VlID8gOCArIDQgKyAyNCA6IDA7XG4gIGNvbnN0IHRvdGFsID0gMTIgKyAoOCArIDE2KSArIGN1ZVNpemUgKyA4ICsgc2FtcGxlcy5sZW5ndGggK1xuICAgIChzYW1wbGVzLmxlbmd0aCAmIDEpO1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheSh0b3RhbCk7XG4gIGNvbnN0IHZpZXcgPSBuZXcgRGF0YVZpZXcob3V0LmJ1ZmZlcik7XG4gIGxldCBwID0gMDtcbiAgY29uc3QgdGFnID0gKHMpID0+IHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDQ7IGkrKykgb3V0W3ArK10gPSBzLmNoYXJDb2RlQXQoaSk7XG4gIH07XG4gIGNvbnN0IHUzMiA9ICh2KSA9PiB7XG4gICAgdmlldy5zZXRVaW50MzIocCwgdiwgdHJ1ZSk7XG4gICAgcCArPSA0O1xuICB9O1xuICBjb25zdCB1MTYgPSAodikgPT4ge1xuICAgIHZpZXcuc2V0VWludDE2KHAsIHYsIHRydWUpO1xuICAgIHAgKz0gMjtcbiAgfTtcblxuICB0YWcoXCJSSUZGXCIpO1xuICB1MzIodG90YWwgLSA4KTtcbiAgdGFnKFwiV0FWRVwiKTtcblxuICB0YWcoXCJmbXQgXCIpO1xuICB1MzIoMTYpO1xuICB1MTYoMSk7IC8vIFBDTVxuICB1MTYoMSk7IC8vIG1vbm9cbiAgdTMyKHJhdGUpO1xuICB1MzIocmF0ZSk7IC8vIGJ5dGVzIHBlciBzZWNvbmQ6IG9uZSBieXRlIGEgc2FtcGxlXG4gIHUxNigxKTsgLy8gYmxvY2sgYWxpZ25cbiAgdTE2KDgpOyAvLyBiaXRzXG5cbiAgaWYgKGN1ZSkge1xuICAgIHRhZyhcImN1ZSBcIik7XG4gICAgdTMyKDQgKyAyNCk7XG4gICAgdTMyKDEpOyAvLyBvbmUgY3VlIHBvaW50XG4gICAgdTMyKDEpOyAvLyBpZFxuICAgIHUzMihsb29wc3RhcnQpOyAvLyBwb3NpdGlvblxuICAgIHRhZyhcImRhdGFcIik7IC8vIHRoZSBjaHVuayB0aGUgcG9pbnQgaXMgaW5cbiAgICB1MzIoMCk7IC8vIGNodW5rIHN0YXJ0XG4gICAgdTMyKDApOyAvLyBibG9jayBzdGFydFxuICAgIHUzMihsb29wc3RhcnQpOyAvLyBzYW1wbGUgb2Zmc2V0OiB0aGUgb25lIHRoZSBlbmdpbmUgcmVhZHNcbiAgfVxuXG4gIHRhZyhcImRhdGFcIik7XG4gIHUzMihzYW1wbGVzLmxlbmd0aCk7XG4gIG91dC5zZXQoc2FtcGxlcywgcCk7XG4gIC8vIFJJRkYgY2h1bmtzIGFyZSBwYWRkZWQgdG8gYW4gZXZlbiBsZW5ndGg7IHRoZSBwYWQgYnl0ZSBpcyBhbHJlYWR5IHplcm9cbiAgcmV0dXJuIG91dDtcbn1cbiIsIi8vIEEgc21hbGwgc3ludGhlc2lzZXIgZm9yIHRoZSBiYXNlJ3Mgc291bmRzICh3ZWItb25seSB0b29saW5nKTogdG9uZXMsIG5vaXNlLFxuLy8gZW52ZWxvcGVzIGFuZCBvbmUtcG9sZSBmaWx0ZXJzLCBzdW1tZWQgaW50byAxMSwwMjUgSHogbW9ubyA4LWJpdCBjbGlwcy4gQVxuLy8gY2xpcCBpcyBhIHBsYWluIG9iamVjdCAoY29udGVudC9iYXNlL3NvdW5kLyouanNvbiksIHNvIHRoZSBzb3VuZHMgYXJlIHNtYWxsIHRleHRcbi8vIGRlc2NyaXB0aW9ucyBhbmQgZXZlcnkgbnVtYmVyIGluIHRoZW0gaXMgcmVhZGFibGUuXG4vL1xuLy8gTGlrZSByYXN0ZXIuanMgaXQgdXNlcyBvbmx5ICsgLSAqIC8gYW5kIGNvbXBhcmlzb25zIChhbmQgZmxvb3IsIHJvdW5kLCBhYnMsXG4vLyBtaW4sIG1heCwgd2hpY2ggYXJlIGV4YWN0KTogbm8gc2luLCBjb3MsIHBvdywgZXhwIG9yIHNxcnQsIHdob3NlIHJlc3VsdHMgbWF5XG4vLyBkaWZmZXIgYmV0d2VlbiBwbGF0Zm9ybXMgYW5kIFY4IHZlcnNpb25zLCBzbyB0aGUgcGFrJ3MgU0hBLTI1NiBob2xkc1xuLy8gZXZlcnl3aGVyZS4gVGhlIHNpbmUgaXMgYSBwb2x5bm9taWFsIGFuZCB0aGUgbm9pc2UgaXMgYW4gaW50ZWdlciBoYXNoLlxuLy9cbi8vIEEgY2xpcDpcbi8vICAgZHVyYXRpb24gIHNlY29uZHNcbi8vICAgbG9vcCAgICAgIHRydWUgZm9yIGEgbG9vcGluZyBzb3VuZDogZXZlcnkgbGF5ZXIgdGhlbiBzcGFucyB0aGUgY2xpcCwgYVxuLy8gICAgICAgICAgICAgbGF5ZXIncyBmcmVxdWVuY2llcywgdHJlbW9sbyBhbmQgdmlicmF0byBhcmUgc25hcHBlZCB0byB3aG9sZVxuLy8gICAgICAgICAgICAgY3ljbGVzIHBlciBjbGlwLCBub2lzZSBhbmQgZmlsdGVycyBydW4gcm91bmQgdHdpY2UsIHNvIHRoZVxuLy8gICAgICAgICAgICAgZW5kIGpvaW5zIHRoZSBzdGFydCB3aXRoIG5vIGNsaWNrIChsb29wc3RhcnQgaXMgMClcbi8vICAgcGVhayAgICAgIHRoZSBsb3VkZXN0IHNhbXBsZSwgMCB0byAxIChkZWZhdWx0IDAuOSlcbi8vICAgZWNobyAgICAgIHsgZGVsYXksIGdhaW4sIGNvdW50IH06IHJlcGVhdHMgb2YgdGhlIG1peCwgZWFjaCBnYWluIHRpbWVzXG4vLyAgICAgICAgICAgICBxdWlldGVyIHRoYW4gdGhlIGxhc3QgKG5vdCB3aXRoIGxvb3ApXG4vLyAgIGxheWVycyAgICBhbiBhcnJheSBvZlxuLy8gICAgIHdhdmUgICAgICBcInNpbmVcIiB8IFwidHJpYW5nbGVcIiB8IFwic3F1YXJlXCIgfCBcInNhd1wiIHwgXCJub2lzZVwiXG4vLyAgICAgZnJlcSAgICAgIEh6LCBvciBbZnJvbSwgdG9dIGZvciBhIHN3ZWVwIChub3Qgd2l0aCBsb29wKTsgaWdub3JlZCBieSBub2lzZVxuLy8gICAgIHN3ZWVwICAgICBcImZhc3RcIjogYSBzd2VlcCB0aGF0IG1vdmVzIG1vc3QgYXQgdGhlIHN0YXJ0XG4vLyAgICAgZHV0eSAgICAgIHRoZSBoaWdoIHBhcnQgb2YgYSBzcXVhcmUsIDAgdG8gMSAoZGVmYXVsdCAwLjUpXG4vLyAgICAgc3RhcnQsIGxlbmd0aCAgIHNlY29uZHMgaW50byB0aGUgY2xpcCAoZGVmYXVsdCAwIGFuZCB0aGUgcmVzdClcbi8vICAgICBnYWluICAgICAgZGVmYXVsdCAxXG4vLyAgICAgZW52ICAgICAgIFtbdCwgdl0sIC4uLl06IGxldmVscyAwIHRvIDEgYXQgdCwgMCB0byAxIG92ZXIgdGhlIGxheWVyXG4vLyAgICAgICAgICAgICAgIChkZWZhdWx0IGZsYXQgMSk7IGN1cnZlIDIgb3IgMyBzcXVhcmVzIG9yIGN1YmVzIHRoZSBsZXZlbFxuLy8gICAgIGxvd3Bhc3MsIGhpZ2hwYXNzICAgY3V0b2ZmIEh6LCBvciBbZnJvbSwgdG9dIChub3Qgd2l0aCBsb29wKVxuLy8gICAgIHRyZW1vbG8gICB7IHJhdGUsIGRlcHRoLCBwaGFzZSB9OiB0aGUgbGV2ZWwgc3dpbmdzIGJ5IGRlcHRoLCAwIHRvIDFcbi8vICAgICB2aWJyYXRvICAgeyByYXRlLCBkZXB0aCB9OiB0aGUgZnJlcXVlbmN5IHN3aW5ncyBieSBkZXB0aCBIelxuLy8gICAgIHNlZWQgICAgICB0aGUgbm9pc2UncyBzZWVkIChkZWZhdWx0OiB0aGUgbGF5ZXIncyBudW1iZXIpXG5cbmltcG9ydCB7IEhhc2gyIH0gZnJvbSBcIi4vcmFzdGVyLmpzXCI7XG5pbXBvcnQgeyBXQVZfUkFURSB9IGZyb20gXCIuLi8uLi8uLi90b29scy9mb3JtYXRzL3dhdi5qc1wiO1xuXG5jb25zdCBUV09fUEkgPSA2LjI4MzE4NTMwNzE3OTU4NjtcblxuLyoqXG4gKiBUaGUgc2luZSBvZiBhIHBoYXNlIG1lYXN1cmVkIGluIGN5Y2xlcyAoMSBpcyBhIGZ1bGwgdHVybiksIGZvciBhbnkgcmVhbFxuICogcGhhc2U6IGEgcGFyYWJvbGEsIGNvcnJlY3RlZCBzbyB0aGF0IGl0IGlzIHdpdGhpbiAwLjElIG9mIHRoZSBzaW5lLlxuICovXG5leHBvcnQgZnVuY3Rpb24gU3ludGhfU2luZShjeWNsZXMpIHtcbiAgY29uc3QgdCA9IGN5Y2xlcyAtIE1hdGguZmxvb3IoY3ljbGVzKTtcbiAgbGV0IHk7XG4gIGlmICh0IDwgMC41KSB7XG4gICAgeSA9IDE2ICogdCAqICgwLjUgLSB0KTtcbiAgfSBlbHNlIHtcbiAgICBjb25zdCB1ID0gdCAtIDAuNTtcbiAgICB5ID0gLTE2ICogdSAqICgwLjUgLSB1KTtcbiAgfVxuICBjb25zdCBhID0geSA8IDAgPyAteSA6IHk7XG4gIHJldHVybiAwLjc3NSAqIHkgKyAwLjIyNSAqIHkgKiBhO1xufVxuXG4vKiogT25lIHNhbXBsZSBvZiBhIHdhdmVmb3JtIGF0IHBoYXNlIHBoIChjeWNsZXMsIDAgdG8gMSB3aXRoaW4gYSB0dXJuKSAqL1xuZnVuY3Rpb24gd2F2ZShraW5kLCBwaCwgZHV0eSkge1xuICBzd2l0Y2ggKGtpbmQpIHtcbiAgICBjYXNlIFwic2luZVwiOlxuICAgICAgcmV0dXJuIFN5bnRoX1NpbmUocGgpO1xuICAgIGNhc2UgXCJ0cmlhbmdsZVwiOlxuICAgICAgcmV0dXJuIHBoIDwgMC41ID8gNCAqIHBoIC0gMSA6IDMgLSA0ICogcGg7XG4gICAgY2FzZSBcInNxdWFyZVwiOlxuICAgICAgcmV0dXJuIHBoIDwgZHV0eSA/IDEgOiAtMTtcbiAgICBkZWZhdWx0OiAvLyBcInNhd1wiXG4gICAgICByZXR1cm4gMiAqIHBoIC0gMTtcbiAgfVxufVxuXG5jb25zdCBXQVZFUyA9IFtcInNpbmVcIiwgXCJ0cmlhbmdsZVwiLCBcInNxdWFyZVwiLCBcInNhd1wiLCBcIm5vaXNlXCJdO1xuXG5mdW5jdGlvbiBmYWlsKG5hbWUsIG1lc3NhZ2UpIHtcbiAgdGhyb3cgbmV3IEVycm9yKFwiU3ludGg6IFwiICsgbmFtZSArIFwiOiBcIiArIG1lc3NhZ2UpO1xufVxuXG5mdW5jdGlvbiBudW1iZXIobmFtZSwgd2hhdCwgdiwgZmFsbGJhY2spIHtcbiAgaWYgKHYgPT09IHVuZGVmaW5lZCkgcmV0dXJuIGZhbGxiYWNrO1xuICBpZiAodHlwZW9mIHYgIT09IFwibnVtYmVyXCIgfHwgTnVtYmVyLmlzRmluaXRlKHYpID09PSBmYWxzZSkge1xuICAgIGZhaWwobmFtZSwgd2hhdCArIFwiIG11c3QgYmUgYSBudW1iZXJcIik7XG4gIH1cbiAgcmV0dXJuIHY7XG59XG5cbi8qKiBBIG51bWJlciwgb3IgYSBbZnJvbSwgdG9dIHBhaXIsIGFzIHsgZnJvbSwgdG8gfSAodG8gaXMgZnJvbSBmb3IgYSBudW1iZXIpICovXG5mdW5jdGlvbiByYW5nZShuYW1lLCB3aGF0LCB2LCBsb29wKSB7XG4gIGlmICh0eXBlb2YgdiA9PT0gXCJudW1iZXJcIikgcmV0dXJuIHsgZnJvbTogdiwgdG86IHYgfTtcbiAgaWYgKFxuICAgIEFycmF5LmlzQXJyYXkodikgJiYgdi5sZW5ndGggPT09IDIgJiYgdHlwZW9mIHZbMF0gPT09IFwibnVtYmVyXCIgJiZcbiAgICB0eXBlb2YgdlsxXSA9PT0gXCJudW1iZXJcIlxuICApIHtcbiAgICBpZiAobG9vcCkgZmFpbChuYW1lLCB3aGF0ICsgXCIgY2FuJ3Qgc3dlZXAgaW4gYSBsb29wXCIpO1xuICAgIHJldHVybiB7IGZyb206IHZbMF0sIHRvOiB2WzFdIH07XG4gIH1cbiAgcmV0dXJuIGZhaWwobmFtZSwgd2hhdCArIFwiIG11c3QgYmUgYSBudW1iZXIgb3IgW2Zyb20sIHRvXVwiKTtcbn1cblxuLyoqIFdob2xlIGN5Y2xlcyBwZXIgY2xpcCBuZWFyZXN0IHRvIHJhdGUgSHogKGF0IGxlYXN0IG9uZSksIGFzIEh6ICovXG5mdW5jdGlvbiBzbmFwKHJhdGUsIGR1cmF0aW9uKSB7XG4gIGNvbnN0IGN5Y2xlcyA9IE1hdGgubWF4KDEsIE1hdGgucm91bmQocmF0ZSAqIGR1cmF0aW9uKSk7XG4gIHJldHVybiBjeWNsZXMgLyBkdXJhdGlvbjtcbn1cblxuLyoqIFRoZSBsZXZlbCBvZiBhbiBlbnZlbG9wZSdzIHBvaW50cyBhdCB1ICgwIHRvIDEpICovXG5mdW5jdGlvbiBlbnZlbG9wZShwb2ludHMsIHUpIHtcbiAgY29uc3QgbGFzdCA9IHBvaW50cy5sZW5ndGggLSAxO1xuICBpZiAodSA8PSBwb2ludHNbMF1bMF0pIHJldHVybiBwb2ludHNbMF1bMV07XG4gIGlmICh1ID49IHBvaW50c1tsYXN0XVswXSkgcmV0dXJuIHBvaW50c1tsYXN0XVsxXTtcbiAgZm9yIChsZXQgaSA9IDE7IGkgPD0gbGFzdDsgaSsrKSB7XG4gICAgY29uc3QgdDEgPSBwb2ludHNbaV1bMF07XG4gICAgaWYgKHUgPD0gdDEpIHtcbiAgICAgIGNvbnN0IHQwID0gcG9pbnRzW2kgLSAxXVswXTtcbiAgICAgIGNvbnN0IGYgPSB0MSA+IHQwID8gKHUgLSB0MCkgLyAodDEgLSB0MCkgOiAxO1xuICAgICAgcmV0dXJuIHBvaW50c1tpIC0gMV1bMV0gKyAocG9pbnRzW2ldWzFdIC0gcG9pbnRzW2kgLSAxXVsxXSkgKiBmO1xuICAgIH1cbiAgfVxuICByZXR1cm4gcG9pbnRzW2xhc3RdWzFdO1xufVxuXG4vKiogUmVuZGVycyBvbmUgbGF5ZXIgaW50byBtaXggKEZsb2F0NjRBcnJheSksIGFkZGluZyB0byBpdCAqL1xuZnVuY3Rpb24gTGF5ZXJfUmVuZGVyKG5hbWUsIGxheWVyLCBtaXgsIGNsaXApIHtcbiAgY29uc3QgcmF0ZSA9IFdBVl9SQVRFO1xuICBjb25zdCBsb29wID0gY2xpcC5sb29wID09PSB0cnVlO1xuICBjb25zdCBkdXJhdGlvbiA9IGNsaXAuZHVyYXRpb247XG5cbiAgY29uc3Qga2luZCA9IGxheWVyLndhdmU7XG4gIGlmIChXQVZFUy5pbmNsdWRlcyhraW5kKSA9PT0gZmFsc2UpIGZhaWwobmFtZSwgXCJ1bmtub3duIHdhdmUgXCIgKyBraW5kKTtcbiAgY29uc3Qgc3RhcnQgPSBudW1iZXIobmFtZSwgXCJzdGFydFwiLCBsYXllci5zdGFydCwgMCk7XG4gIGNvbnN0IGxlbmd0aCA9IG51bWJlcihuYW1lLCBcImxlbmd0aFwiLCBsYXllci5sZW5ndGgsIGR1cmF0aW9uIC0gc3RhcnQpO1xuICBpZiAobG9vcCAmJiAoc3RhcnQgIT09IDAgfHwgbGVuZ3RoICE9PSBkdXJhdGlvbikpIHtcbiAgICBmYWlsKG5hbWUsIFwiYSBsYXllciBvZiBhIGxvb3Agc3BhbnMgdGhlIHdob2xlIGNsaXBcIik7XG4gIH1cbiAgaWYgKHN0YXJ0IDwgMCB8fCBsZW5ndGggPD0gMCB8fCBzdGFydCArIGxlbmd0aCA+IGR1cmF0aW9uICsgMWUtOSkge1xuICAgIGZhaWwobmFtZSwgXCJhIGxheWVyIG11c3QgbGllIHdpdGhpbiB0aGUgY2xpcFwiKTtcbiAgfVxuICBjb25zdCBmaXJzdCA9IE1hdGgucm91bmQoc3RhcnQgKiByYXRlKTtcbiAgY29uc3QgY291bnQgPSBNYXRoLm1pbihNYXRoLnJvdW5kKGxlbmd0aCAqIHJhdGUpLCBtaXgubGVuZ3RoIC0gZmlyc3QpO1xuICBjb25zdCBnYWluID0gbnVtYmVyKG5hbWUsIFwiZ2FpblwiLCBsYXllci5nYWluLCAxKTtcbiAgY29uc3QgZHV0eSA9IG51bWJlcihuYW1lLCBcImR1dHlcIiwgbGF5ZXIuZHV0eSwgMC41KTtcbiAgY29uc3Qgc2VlZCA9IG51bWJlcihuYW1lLCBcInNlZWRcIiwgbGF5ZXIuc2VlZCwgMCk7XG5cbiAgbGV0IGZyZXEgPSB7IGZyb206IDAsIHRvOiAwIH07XG4gIGlmIChraW5kICE9PSBcIm5vaXNlXCIpIHtcbiAgICBmcmVxID0gcmFuZ2UobmFtZSwgXCJmcmVxXCIsIGxheWVyLmZyZXEsIGxvb3ApO1xuICAgIGlmIChsb29wKSB7XG4gICAgICBjb25zdCBmID0gc25hcChmcmVxLmZyb20sIGR1cmF0aW9uKTtcbiAgICAgIGZyZXEgPSB7IGZyb206IGYsIHRvOiBmIH07XG4gICAgfVxuICB9XG4gIGNvbnN0IGZhc3QgPSBsYXllci5zd2VlcCA9PT0gXCJmYXN0XCI7XG5cbiAgY29uc3QgcG9pbnRzID0gbGF5ZXIuZW52ID09PSB1bmRlZmluZWQgPyBbWzAsIDFdLCBbMSwgMV1dIDogbGF5ZXIuZW52O1xuICBpZiAoXG4gICAgQXJyYXkuaXNBcnJheShwb2ludHMpID09PSBmYWxzZSB8fCBwb2ludHMubGVuZ3RoIDwgMiB8fFxuICAgIHBvaW50cy5zb21lKChwKSA9PlxuICAgICAgQXJyYXkuaXNBcnJheShwKSA9PT0gZmFsc2UgfHwgcC5sZW5ndGggIT09IDIgfHxcbiAgICAgIHR5cGVvZiBwWzBdICE9PSBcIm51bWJlclwiIHx8IHR5cGVvZiBwWzFdICE9PSBcIm51bWJlclwiXG4gICAgKVxuICApIHtcbiAgICBmYWlsKG5hbWUsIFwiZW52IG11c3QgYmUgYSBsaXN0IG9mIFt0LCBsZXZlbF0gcGFpcnNcIik7XG4gIH1cbiAgZm9yIChsZXQgaSA9IDE7IGkgPCBwb2ludHMubGVuZ3RoOyBpKyspIHtcbiAgICBpZiAocG9pbnRzW2ldWzBdIDwgcG9pbnRzW2kgLSAxXVswXSkgZmFpbChuYW1lLCBcImVudiB0aW1lcyBtdXN0IHJpc2VcIik7XG4gIH1cbiAgY29uc3QgY3VydmUgPSBudW1iZXIobmFtZSwgXCJjdXJ2ZVwiLCBsYXllci5jdXJ2ZSwgMSk7XG4gIGlmIChjdXJ2ZSAhPT0gMSAmJiBjdXJ2ZSAhPT0gMiAmJiBjdXJ2ZSAhPT0gMykge1xuICAgIGZhaWwobmFtZSwgXCJjdXJ2ZSBtdXN0IGJlIDEsIDIgb3IgM1wiKTtcbiAgfVxuXG4gIGNvbnN0IGxwID0gbGF5ZXIubG93cGFzcyA9PT0gdW5kZWZpbmVkID9cbiAgICBudWxsIDpcbiAgICByYW5nZShuYW1lLCBcImxvd3Bhc3NcIiwgbGF5ZXIubG93cGFzcywgbG9vcCk7XG4gIGNvbnN0IGhwID0gbGF5ZXIuaGlnaHBhc3MgPT09IHVuZGVmaW5lZCA/XG4gICAgbnVsbCA6XG4gICAgcmFuZ2UobmFtZSwgXCJoaWdocGFzc1wiLCBsYXllci5oaWdocGFzcywgbG9vcCk7XG5cbiAgbGV0IHRyZW1SYXRlID0gMCwgdHJlbURlcHRoID0gMCwgdHJlbVBoYXNlID0gMDtcbiAgaWYgKGxheWVyLnRyZW1vbG8gIT09IHVuZGVmaW5lZCkge1xuICAgIHRyZW1SYXRlID0gbnVtYmVyKG5hbWUsIFwidHJlbW9sby5yYXRlXCIsIGxheWVyLnRyZW1vbG8ucmF0ZSwgMCk7XG4gICAgdHJlbURlcHRoID0gbnVtYmVyKG5hbWUsIFwidHJlbW9sby5kZXB0aFwiLCBsYXllci50cmVtb2xvLmRlcHRoLCAwKTtcbiAgICB0cmVtUGhhc2UgPSBudW1iZXIobmFtZSwgXCJ0cmVtb2xvLnBoYXNlXCIsIGxheWVyLnRyZW1vbG8ucGhhc2UsIDApO1xuICAgIGlmIChsb29wKSB0cmVtUmF0ZSA9IHNuYXAodHJlbVJhdGUsIGR1cmF0aW9uKTtcbiAgfVxuICBsZXQgdmliUmF0ZSA9IDAsIHZpYkRlcHRoID0gMDtcbiAgaWYgKGxheWVyLnZpYnJhdG8gIT09IHVuZGVmaW5lZCkge1xuICAgIHZpYlJhdGUgPSBudW1iZXIobmFtZSwgXCJ2aWJyYXRvLnJhdGVcIiwgbGF5ZXIudmlicmF0by5yYXRlLCAwKTtcbiAgICB2aWJEZXB0aCA9IG51bWJlcihuYW1lLCBcInZpYnJhdG8uZGVwdGhcIiwgbGF5ZXIudmlicmF0by5kZXB0aCwgMCk7XG4gICAgaWYgKGxvb3ApIHZpYlJhdGUgPSBzbmFwKHZpYlJhdGUsIGR1cmF0aW9uKTtcbiAgfVxuXG4gIC8vIEEgbG9vcCBpcyBydW4gcm91bmQgdHdpY2UgYW5kIHRoZSBzZWNvbmQgcGFzcyBrZXB0LCBzbyB0aGUgZmlsdGVycyBhbmRcbiAgLy8gdGhlIHBoYXNlIGFycml2ZSBhdCB0aGUgc3RhcnQgd2l0aCB0aGUgc3RhdGUgdGhlIGVuZCBsZWF2ZXMgdGhlbSBpblxuICBjb25zdCBwYXNzZXMgPSBsb29wID8gMiA6IDE7XG4gIGxldCBwaGFzZSA9IDA7XG4gIGxldCBscFN0YXRlID0gMDtcbiAgbGV0IGhwU3RhdGUgPSAwO1xuICBmb3IgKGxldCBwYXNzID0gMDsgcGFzcyA8IHBhc3NlczsgcGFzcysrKSB7XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBjb3VudDsgaSsrKSB7XG4gICAgICBjb25zdCB1ID0gY291bnQgPiAxID8gaSAvIChjb3VudCAtIDEpIDogMDtcbiAgICAgIGNvbnN0IHQgPSBpIC8gcmF0ZTtcblxuICAgICAgbGV0IHY7XG4gICAgICBpZiAoa2luZCA9PT0gXCJub2lzZVwiKSB7XG4gICAgICAgIHYgPSBIYXNoMihpLCAwLCBzZWVkICsgOTc3ICogKGNsaXAubGF5ZXJJbmRleCArIDEpKSAvIDIxNDc0ODM2NDggLSAxO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgY29uc3QgcyA9IGZhc3QgPyAxIC0gKDEgLSB1KSAqICgxIC0gdSkgOiB1O1xuICAgICAgICBsZXQgZiA9IGZyZXEuZnJvbSArIChmcmVxLnRvIC0gZnJlcS5mcm9tKSAqIHM7XG4gICAgICAgIGlmICh2aWJEZXB0aCAhPT0gMCkgZiArPSB2aWJEZXB0aCAqIFN5bnRoX1NpbmUodmliUmF0ZSAqIHQpO1xuICAgICAgICBwaGFzZSArPSBmIC8gcmF0ZTtcbiAgICAgICAgcGhhc2UgLT0gTWF0aC5mbG9vcihwaGFzZSk7XG4gICAgICAgIHYgPSB3YXZlKGtpbmQsIHBoYXNlLCBkdXR5KTtcbiAgICAgIH1cblxuICAgICAgaWYgKGxwICE9PSBudWxsKSB7XG4gICAgICAgIGNvbnN0IGsgPSBUV09fUEkgKiAobHAuZnJvbSArIChscC50byAtIGxwLmZyb20pICogdSkgLyByYXRlO1xuICAgICAgICBscFN0YXRlICs9IChrIC8gKDEgKyBrKSkgKiAodiAtIGxwU3RhdGUpO1xuICAgICAgICB2ID0gbHBTdGF0ZTtcbiAgICAgIH1cbiAgICAgIGlmIChocCAhPT0gbnVsbCkge1xuICAgICAgICBjb25zdCBrID0gVFdPX1BJICogKGhwLmZyb20gKyAoaHAudG8gLSBocC5mcm9tKSAqIHUpIC8gcmF0ZTtcbiAgICAgICAgaHBTdGF0ZSArPSAoayAvICgxICsgaykpICogKHYgLSBocFN0YXRlKTtcbiAgICAgICAgdiAtPSBocFN0YXRlO1xuICAgICAgfVxuXG4gICAgICBpZiAocGFzcyA8IHBhc3NlcyAtIDEpIGNvbnRpbnVlO1xuXG4gICAgICBsZXQgbGV2ZWwgPSBlbnZlbG9wZShwb2ludHMsIHUpO1xuICAgICAgaWYgKGN1cnZlID09PSAyKSBsZXZlbCAqPSBsZXZlbDtcbiAgICAgIGVsc2UgaWYgKGN1cnZlID09PSAzKSBsZXZlbCAqPSBsZXZlbCAqIGxldmVsO1xuICAgICAgaWYgKHRyZW1EZXB0aCAhPT0gMCkge1xuICAgICAgICBsZXZlbCAqPSAxIC1cbiAgICAgICAgICB0cmVtRGVwdGggKiAoMC41IC0gMC41ICogU3ludGhfU2luZSh0cmVtUmF0ZSAqIHQgKyB0cmVtUGhhc2UpKTtcbiAgICAgIH1cbiAgICAgIG1peFtmaXJzdCArIGldICs9IGdhaW4gKiBsZXZlbCAqIHY7XG4gICAgfVxuICB9XG59XG5cbi8qKlxuICogY2xpcDogYSBkZXNjcmlwdGlvbiBhcyBhYm92ZS4gUmV0dXJucyB7IHNhbXBsZXMsIGxvb3BzdGFydCB9OiBhIFVpbnQ4QXJyYXlcbiAqIG9mIHVuc2lnbmVkIDgtYml0IHNhbXBsZXMgYXQgV0FWX1JBVEUgYW5kIHRoZSBzYW1wbGUgdGhlIHNvdW5kIGxvb3BzIGJhY2sgdG9cbiAqICgwIGZvciBhIGxvb3AsIC0xIGZvciBhIHNvdW5kIHRoYXQgcGxheXMgb25jZSkuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBTeW50aF9SZW5kZXIobmFtZSwgY2xpcCkge1xuICBjb25zdCBkdXJhdGlvbiA9IG51bWJlcihuYW1lLCBcImR1cmF0aW9uXCIsIGNsaXAuZHVyYXRpb24sIHVuZGVmaW5lZCk7XG4gIGlmIChkdXJhdGlvbiA9PT0gdW5kZWZpbmVkIHx8IGR1cmF0aW9uIDw9IDAgfHwgZHVyYXRpb24gPiAxMCkge1xuICAgIGZhaWwobmFtZSwgXCJkdXJhdGlvbiBtdXN0IGJlIDAgdG8gMTAgc2Vjb25kc1wiKTtcbiAgfVxuICBpZiAoQXJyYXkuaXNBcnJheShjbGlwLmxheWVycykgPT09IGZhbHNlIHx8IGNsaXAubGF5ZXJzLmxlbmd0aCA9PT0gMCkge1xuICAgIGZhaWwobmFtZSwgXCJhIGNsaXAgbmVlZHMgbGF5ZXJzXCIpO1xuICB9XG4gIGNvbnN0IGxvb3AgPSBjbGlwLmxvb3AgPT09IHRydWU7XG4gIGNvbnN0IG4gPSBNYXRoLnJvdW5kKGR1cmF0aW9uICogV0FWX1JBVEUpO1xuICBjb25zdCBtaXggPSBuZXcgRmxvYXQ2NEFycmF5KG4pO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGNsaXAubGF5ZXJzLmxlbmd0aDsgaSsrKSB7XG4gICAgTGF5ZXJfUmVuZGVyKFxuICAgICAgbmFtZSxcbiAgICAgIGNsaXAubGF5ZXJzW2ldLFxuICAgICAgbWl4LFxuICAgICAgeyBsb29wOiBsb29wLCBkdXJhdGlvbjogZHVyYXRpb24sIGxheWVySW5kZXg6IGkgfSxcbiAgICApO1xuICB9XG5cbiAgaWYgKGNsaXAuZWNobyAhPT0gdW5kZWZpbmVkKSB7XG4gICAgaWYgKGxvb3ApIGZhaWwobmFtZSwgXCJhIGxvb3AgaGFzIG5vIGVjaG9cIik7XG4gICAgY29uc3QgZGVsYXkgPSBNYXRoLnJvdW5kKFxuICAgICAgbnVtYmVyKG5hbWUsIFwiZWNoby5kZWxheVwiLCBjbGlwLmVjaG8uZGVsYXksIDAuMDUpICpcbiAgICAgICAgV0FWX1JBVEUsXG4gICAgKTtcbiAgICBjb25zdCBnYWluID0gbnVtYmVyKG5hbWUsIFwiZWNoby5nYWluXCIsIGNsaXAuZWNoby5nYWluLCAwLjQpO1xuICAgIGNvbnN0IHRpbWVzID0gbnVtYmVyKG5hbWUsIFwiZWNoby5jb3VudFwiLCBjbGlwLmVjaG8uY291bnQsIDIpO1xuICAgIGlmIChkZWxheSA8IDEpIGZhaWwobmFtZSwgXCJlY2hvLmRlbGF5IGlzIHRvbyBzaG9ydFwiKTtcbiAgICAvLyBFYWNoIHJlcGVhdCBpcyBhIGNvcHkgb2YgdGhlIGRyeSBtaXgsIGdhaW4gdGltZXMgcXVpZXRlciB0aGFuIHRoZSBsYXN0XG4gICAgY29uc3QgZHJ5ID0gRmxvYXQ2NEFycmF5LmZyb20obWl4KTtcbiAgICBmb3IgKGxldCByID0gMTsgciA8PSB0aW1lczsgcisrKSB7XG4gICAgICBsZXQgZyA9IDE7XG4gICAgICBmb3IgKGxldCBrID0gMDsgayA8IHI7IGsrKykgZyAqPSBnYWluO1xuICAgICAgZm9yIChsZXQgaSA9IHIgKiBkZWxheTsgaSA8IG47IGkrKykgbWl4W2ldICs9IGcgKiBkcnlbaSAtIHIgKiBkZWxheV07XG4gICAgfVxuICB9XG5cbiAgLy8gQSBzb3VuZCB0aGF0IHBsYXlzIG9uY2UgZW5kcyBpbiBhIGZldyBtcyBvZiBmYWRlLCBzbyB0aGF0IGl0IGNhbid0IGNsaWNrXG4gIGlmIChsb29wID09PSBmYWxzZSkge1xuICAgIGNvbnN0IGZhZGUgPSBNYXRoLm1pbihuLCBNYXRoLnJvdW5kKDAuMDA0ICogV0FWX1JBVEUpKTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGZhZGU7IGkrKykgbWl4W24gLSAxIC0gaV0gKj0gaSAvIGZhZGU7XG4gIH1cblxuICBsZXQgbWF4ID0gMDtcbiAgZm9yIChsZXQgaSA9IDA7IGkgPCBuOyBpKyspIHtcbiAgICBjb25zdCBhID0gbWl4W2ldIDwgMCA/IC1taXhbaV0gOiBtaXhbaV07XG4gICAgaWYgKGEgPiBtYXgpIG1heCA9IGE7XG4gIH1cbiAgY29uc3QgcGVhayA9IG51bWJlcihuYW1lLCBcInBlYWtcIiwgY2xpcC5wZWFrLCAwLjkpO1xuICBpZiAocGVhayA8PSAwIHx8IHBlYWsgPiAxKSBmYWlsKG5hbWUsIFwicGVhayBtdXN0IGJlIGFib3ZlIDAgYW5kIGF0IG1vc3QgMVwiKTtcbiAgY29uc3Qgc2NhbGUgPSBtYXggPiAwID8gcGVhayAvIG1heCA6IDA7XG5cbiAgY29uc3Qgc2FtcGxlcyA9IG5ldyBVaW50OEFycmF5KG4pO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IG47IGkrKykge1xuICAgIHNhbXBsZXNbaV0gPSBNYXRoLm1heChcbiAgICAgIDAsXG4gICAgICBNYXRoLm1pbigyNTUsIE1hdGgucm91bmQoMTI4ICsgMTI3ICogbWl4W2ldICogc2NhbGUpKSxcbiAgICApO1xuICB9XG4gIHJldHVybiB7IHNhbXBsZXM6IHNhbXBsZXMsIGxvb3BzdGFydDogbG9vcCA/IDAgOiAtMSB9O1xufVxuIiwiLy8gVGhlIGJhc2UncyBzb3VuZHMgKHdlYi1vbmx5IHRvb2xpbmcpOiBlYWNoIGNvbnRlbnQvYmFzZS9zb3VuZC88bmFtZT4uanNvbiBpcyBhXG4vLyBkZXNjcmlwdGlvbiBmb3Igc3ludGguanMsIGJ1aWx0IGludG8gc291bmQvPG5hbWU+LndhdiBpbiB0aGUgcGFrLiBQbGFpblxuLy8gSmF2YVNjcmlwdCB3aXRoIG5vIERlbm8gb3IgTm9kZSBBUEkuXG5cbmltcG9ydCB7IFN5bnRoX1JlbmRlciB9IGZyb20gXCIuL3N5bnRoLmpzXCI7XG5pbXBvcnQgeyBXYXZfV3JpdGUgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbHMvZm9ybWF0cy93YXYuanNcIjtcblxuLyoqXG4gKiBUaGUgc291bmRzIG9mIHRoZSBwYWsuIFRoZSBlbmdpbmUgYW5kIHRoZSBRdWFrZSBnYW1lIG1vZHVsZSBuYW1lIHRoZXNlXG4gKiBvdXRzaWRlIHRoZSBnYW1lJ3Mgb3duIHByb2dzIChkb2NzL3dpa2kvYmFzZS1jb250ZW50Lm1kKTogdGhlXG4gKiBjb25zb2xlJ3MgY2hhdCBzb3VuZCAoYGNvbnNvbGUudHNgKSwgdGhlIHR3byBhbWJpZW50IGxvb3BzIChgc0luaXRgKSwgdGhlXG4gKiBtZW51IHNvdW5kcyAoYG1lbnUudHNgKSBhbmQgdGhlIHRlbXBvcmFyeSBlbnRpdGllcycgKGBjbEluaXRURW50c2ApLlxuICogVGhlIGJhc2UncyBvd24gcHJvZ3MgKGNvbnRlbnQvYmFzZS9xYy8pIHBsYXkgdGhvc2UgaW4gaXRlbXMvIGFuZCBtb3ZlcnMvLlxuICovXG5leHBvcnQgY29uc3QgQkFTRV9TT1VORF9OQU1FUyA9IFtcbiAgXCJzb3VuZC9hbWJpZW5jZS9yYWluMS53YXZcIixcbiAgXCJzb3VuZC9hbWJpZW5jZS90aHVuZGVyMS53YXZcIixcbiAgXCJzb3VuZC9hbWJpZW5jZS93YXRlcjEud2F2XCIsXG4gIFwic291bmQvYW1iaWVuY2Uvd2luZDIud2F2XCIsXG4gIFwic291bmQvaGtuaWdodC9oaXQud2F2XCIsXG4gIFwic291bmQvbWlzYy9tZW51MS53YXZcIixcbiAgXCJzb3VuZC9taXNjL21lbnUyLndhdlwiLFxuICBcInNvdW5kL21pc2MvbWVudTMud2F2XCIsXG4gIFwic291bmQvbWlzYy90YWxrLndhdlwiLFxuICBcInNvdW5kL2l0ZW1zL3BpY2t1cC53YXZcIixcbiAgXCJzb3VuZC9tb3ZlcnMvYnV0dG9uLndhdlwiLFxuICBcInNvdW5kL21vdmVycy9tb3ZlLndhdlwiLFxuICBcInNvdW5kL21vdmVycy9zdG9wLndhdlwiLFxuICBcInNvdW5kL3dlYXBvbnMvcl9leHAzLndhdlwiLFxuICBcInNvdW5kL3dlYXBvbnMvcmljMS53YXZcIixcbiAgXCJzb3VuZC93ZWFwb25zL3JpYzIud2F2XCIsXG4gIFwic291bmQvd2VhcG9ucy9yaWMzLndhdlwiLFxuICBcInNvdW5kL3dlYXBvbnMvdGluazEud2F2XCIsXG4gIFwic291bmQvd2l6YXJkL2hpdC53YXZcIixcbl07XG5cbi8qKiBUaGUgc291bmQgc291cmNlcyBhIG5hbWUgaW4gdGhlIHBhayBpcyBidWlsdCBmcm9tLCBieSBwYXRoIHVuZGVyIGNvbnRlbnQvYmFzZS8gKi9cbmV4cG9ydCBmdW5jdGlvbiBTb3VuZF9Tb3VyY2VOYW1lKHdhdk5hbWUpIHtcbiAgcmV0dXJuIHdhdk5hbWUucmVwbGFjZSgvXFwud2F2JC8sIFwiLmpzb25cIik7XG59XG5cbi8qKiBUcnVlIGZvciBhIHBhdGggdW5kZXIgY29udGVudC9iYXNlLyB0aGF0IGlzIGEgc291bmQgZGVzY3JpcHRpb24gKi9cbmV4cG9ydCBmdW5jdGlvbiBTb3VuZF9Jc1NvdXJjZShuYW1lKSB7XG4gIHJldHVybiAvXnNvdW5kXFwvW2EtejAtOV9dKyhcXC9bYS16MC05X10rKSpcXC5qc29uJC8udGVzdChuYW1lKTtcbn1cblxuLyoqXG4gKiBzb3VyY2VzOiB0aGUgTWFwIEJhc2VfQnVpbGQgdGFrZXMuIFJldHVybnMgYW4gYXJyYXkgb2YgeyBuYW1lLCBkYXRhIH0sIHRoZVxuICogV0FWIGZpbGVzIG9mIEJBU0VfU09VTkRfTkFNRVMsIGluIHRoYXQgb3JkZXIuIFRocm93cyBvbiBhIG1pc3Npbmcgb3JcbiAqIG1hbGZvcm1lZCBkZXNjcmlwdGlvbi5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIFNvdW5kX0J1aWxkKHNvdXJjZXMpIHtcbiAgY29uc3Qgb3V0ID0gW107XG4gIGZvciAoY29uc3QgbmFtZSBvZiBCQVNFX1NPVU5EX05BTUVTKSB7XG4gICAgY29uc3Qgc3JjID0gU291bmRfU291cmNlTmFtZShuYW1lKTtcbiAgICBjb25zdCBieXRlcyA9IHNvdXJjZXMuZ2V0KHNyYyk7XG4gICAgaWYgKGJ5dGVzID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihcIlNvdW5kX0J1aWxkOiBtaXNzaW5nIFwiICsgc3JjKTtcbiAgICBsZXQgY2xpcDtcbiAgICB0cnkge1xuICAgICAgY2xpcCA9IEpTT04ucGFyc2UobmV3IFRleHREZWNvZGVyKCkuZGVjb2RlKGJ5dGVzKSk7XG4gICAgfSBjYXRjaCAoZSkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiU291bmRfQnVpbGQ6IFwiICsgc3JjICsgXCI6IFwiICsgZS5tZXNzYWdlKTtcbiAgICB9XG4gICAgY29uc3QgcmVuZGVyZWQgPSBTeW50aF9SZW5kZXIoc3JjLCBjbGlwKTtcbiAgICBvdXQucHVzaCh7XG4gICAgICBuYW1lOiBuYW1lLFxuICAgICAgZGF0YTogV2F2X1dyaXRlKHJlbmRlcmVkLnNhbXBsZXMsIHJlbmRlcmVkLmxvb3BzdGFydCksXG4gICAgfSk7XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cbiIsIi8vIEJ1aWxkcyBJY2FybydzIG93biBiYXNlIHBhayAoZG9jcy93aWtpL2Jhc2UtY29udGVudC5tZDsgd2ViLW9ubHkgdG9vbGluZykuIE9uZVxuLy8gcHVyZSBmdW5jdGlvbjogdGhlIGNvbW1pdHRlZCBzb3VyY2VzIG9mIGNvbnRlbnQvYmFzZS8gaW4sIHRoZSBwYWsncyBieXRlcyBvdXQuXG4vLyBQbGFpbiBKYXZhU2NyaXB0IHdpdGggbm8gRGVubyBvciBOb2RlIEFQSSAoc291cmNlcy5qcyBhbmQgbWFpbi5qcyBkbyB0aGVcbi8vIEkvTyksIHNvIHRlc3RzLCB0b29scyBhbmQgdGhlIFZpdGUgcGx1Z2luIGNhbiBhbGwgaW1wb3J0IGl0LlxuXG5pbXBvcnQgeyBDb2xvcm1hcF9CdWlsZCB9IGZyb20gXCIuL2NvbG9ybWFwLmpzXCI7XG5pbXBvcnQgeyBHZnhfQnVpbGQgfSBmcm9tIFwiLi9nZnguanNcIjtcbmltcG9ydCB7XG4gIEJBU0VfQ09NUElMRURfTUFQLFxuICBCQVNFX01BUF9FRElUSU5HLFxuICBCQVNFX1JPT01fTkFNRVMsXG4gIE1hcF9CdWlsZCxcbiAgTWFwX0lzU291cmNlLFxuICBNYXBfU291cmNlTmFtZSxcbn0gZnJvbSBcIi4vbWFwLmpzXCI7XG5pbXBvcnQgeyBFTkdJTkVfU09VUkNFX1BSRUZJWCB9IGZyb20gXCIuL2VuZ2luZV9wYWsuanNcIjtcbmltcG9ydCB7IFBha19Xcml0ZSB9IGZyb20gXCIuLi8uLi8uLi90b29scy9mb3JtYXRzL3Bhay5qc1wiO1xuaW1wb3J0IHsgUElDS1VQX01ETF9OQU1FLCBQaWNrdXBNZGxfQnVpbGQgfSBmcm9tIFwiLi9waWNrdXBfbWRsLmpzXCI7XG5pbXBvcnQgeyBQTEFZRVJfTURMX05BTUUsIFBsYXllck1kbF9CdWlsZCB9IGZyb20gXCIuL3BsYXllcl9tZGwuanNcIjtcbmltcG9ydCB7XG4gIEJBU0VfU09VTkRfTkFNRVMsXG4gIFNvdW5kX0J1aWxkLFxuICBTb3VuZF9Jc1NvdXJjZSxcbiAgU291bmRfU291cmNlTmFtZSxcbn0gZnJvbSBcIi4vc291bmQuanNcIjtcblxuLyoqXG4gKiBXaGVyZSB0aGUgcGFrIGdvZXMsIHVuZGVyIHRoZSBkYXRhIGZvbGRlci4gVGhlIGJhc2UgaXMgYSBiYXNlZGlyIGxpa2VcbiAqIGxpYnJlcXVha2UvIGFuZCByZXJlbGVhc2UvLCB3aG9zZSBvd24gZ2FtZSBkaXJlY3RvcnkgaXMgaWNhcm8vIGluc3RlYWQgb2ZcbiAqIFF1YWtlJ3MgaWQxLCBzbyAtZ2FtZSA8bW9kPiBzdGFja3MgaWNhcm8vPG1vZD4gb24gaWNhcm8vaWNhcm8vIChkZWNpZGVkXG4gKiAyMDI2LTEyLTE4OyBkb2NzL3dpa2kvYmFzZS1jb250ZW50Lm1kLCBEZWNpc2lvbnMpLiBzcmMvcGxhdGZvcm0vZGVuby9nYW1lX2RhdGEudHNcbiAqIChHRF9CQVNFX1BBSykgYW5kIHVybF9jb25maWcudHMgKD9iYXNlPWljYXJvKSByZXBlYXQgdGhlbSwgYmVjYXVzZSBuZWl0aGVyIGNhblxuICogaW1wb3J0IHRvb2xzLzsgY29udGVudC9iYXNlL3Rlc3RzL3dpcmluZ190ZXN0LmpzIGNoZWNrcyB0aGF0IHRoZXkgYWdyZWUuXG4gKi9cbmV4cG9ydCBjb25zdCBCQVNFX1BBS19QQVRIID0gXCJpY2Fyby9pY2Fyby9wYWswLnBha1wiO1xuXG4vKiogVGhlIHBhaydzIGJ1ZGdldDogMiBNaUIgdW5jb21wcmVzc2VkIChkb2NzL3dpa2kvYmFzZS1jb250ZW50Lm1kLCBEZWNpc2lvbnMpICovXG5leHBvcnQgY29uc3QgQkFTRV9QQUtfQlVER0VUID0gMiAqIDEwMjQgKiAxMDI0O1xuXG4vKipcbiAqIFRoZSBmaWxlcyBjb3BpZWQgZnJvbSBjb250ZW50L2Jhc2UvIHVuY2hhbmdlZCwgYnkgbmFtZSBpbiB0aGUgcGFrICh0aGUgc2FtZSBwYXRoXG4gKiB1bmRlciBjb250ZW50L2Jhc2UvKS4gQW55dGhpbmcgZWxzZSBpbiBjb250ZW50L2Jhc2UvIGlzIGEgbWlzdGFrZSB0aGUgYnVpbGQgcmVmdXNlcywgc28gYVxuICogc3RyYXkgZmlsZSBjYW4ndCBzbGlwIGludG8gdGhlIHBhay5cbiAqL1xuZXhwb3J0IGNvbnN0IEJBU0VfQ09QSUVEX0ZJTEVTID0gW1xuICBcImdmeC9wYWxldHRlLmxtcFwiLFxuICBcInBhcnRpY2xlcy93ZWF0aGVyLmNmZ1wiLFxuICBcInF1YWtlLnJjXCIsXG4gIC4uLkJBU0VfQ09NUElMRURfTUFQLFxuXTtcblxuLyoqXG4gKiBjb250ZW50L2Jhc2UvcWMvIGhvbGRzIHRoZSBRdWFrZUMsIGl0cyBSRUFETUUsIHRoZSBjb21taXR0ZWQgcHJvZ3MuZGF0IGNvbXBpbGVkIGZyb21cbiAqIGl0IChkZW5vIHRhc2sgYmFzZS1xYykgYW5kIHRoZSBzb3VyY2VzJyBoYXNoIChjb250ZW50L2Jhc2UvZ2VuL3FjLmpzKS4gT25seVxuICogcHJvZ3MuZGF0IGdvZXMgaW4gdGhlIHBhaywgYXMgQmFzZV9CdWlsZCdzIHNlY29uZCBhcmd1bWVudCAoQmFzZV9Qcm9ncyk7IHRoZVxuICogcmVwb3NpdG9yeSBob2xkcyB0aGUgcmVzdC5cbiAqL1xuZXhwb3J0IGNvbnN0IEJBU0VfUUNfUFJFRklYID0gXCJxYy9cIjtcblxuLyoqIFRoZSBjb21taXR0ZWQsIGNvbXBpbGVkIFF1YWtlQywgdW5kZXIgY29udGVudC9iYXNlLyAqL1xuZXhwb3J0IGNvbnN0IEJBU0VfUFJPR1NfU09VUkNFID0gQkFTRV9RQ19QUkVGSVggKyBcInByb2dzLmRhdFwiO1xuXG4vKipcbiAqIGNvbnRlbnQvYmFzZS9jc3FjLyBob2xkcyB0aGUgY2xpZW50IFF1YWtlQywgdGhlIEhVRCwgaW4gdGhlIHNhbWUgd2F5LiBJdHNcbiAqIGNzcHJvZ3MuZGF0IGdvZXMgaW4gdGhlIHBhay5cbiAqL1xuZXhwb3J0IGNvbnN0IEJBU0VfQ1NRQ19QUkVGSVggPSBcImNzcWMvXCI7XG5cbi8qKiBUaGUgY29tbWl0dGVkLCBjb21waWxlZCBjbGllbnQgUXVha2VDLCB1bmRlciBjb250ZW50L2Jhc2UvICovXG5leHBvcnQgY29uc3QgQkFTRV9DU1BST0dTX1NPVVJDRSA9IEJBU0VfQ1NRQ19QUkVGSVggKyBcImNzcHJvZ3MuZGF0XCI7XG5cbi8qKlxuICogc291cmNlczogdGhlIE1hcCBCYXNlX1JlYWRTb3VyY2VzIHJldHVybnMuIFJldHVybnMgdGhlIGNvbW1pdHRlZCBwcm9ncy5kYXQnc1xuICogYnl0ZXM7IHRocm93cyB3aGVuIGl0IGlzIG1pc3NpbmcuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBCYXNlX1Byb2dzKHNvdXJjZXMpIHtcbiAgY29uc3QgcHJvZ3MgPSBzb3VyY2VzLmdldChCQVNFX1BST0dTX1NPVVJDRSk7XG4gIGlmIChwcm9ncyA9PT0gdW5kZWZpbmVkKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgXCJCYXNlX1Byb2dzOiBtaXNzaW5nIFwiICsgQkFTRV9QUk9HU19TT1VSQ0UgKyBcIiAoZGVubyB0YXNrIGJhc2UtcWMpXCIsXG4gICAgKTtcbiAgfVxuICByZXR1cm4gcHJvZ3M7XG59XG5cbi8qKlxuICogVGhlIGZpbGUgdGhhdCBuYW1lcyB0aGUgZ2FtZSBtb2R1bGUgdGhlIGJhc2UgcGxheXMgd2l0aCwgSWNhcm8ncyBvd25cbiAqIChzcmMvZ2FtZXMvaWNhcm8vKSwgYW5kIHNheXMgdGhlIGJhc2UgaXMgbm90IGlkJ3MgZGF0YSAoR0FNRV9NT0RVTEVfRklMRSBpblxuICogc3JjL2ZzL2dhbWVfZmlsZXMudHMsIHdoaWNoIGNvbnRlbnQvYmFzZS90ZXN0cy9idWlsZF90ZXN0LmpzIGNoZWNrcyBhZ2FpbnN0IHRoaXMpLiBBIGdhbWVcbiAqIGRpcmVjdG9yeSBvbiB0aGUgYmFzZSBnZXRzIHRoZSBzYW1lIG1vZHVsZSB1bmxlc3MgaXRzIG93biBwYWsgaGFzIHRoZSBmaWxlLlxuICovXG5leHBvcnQgY29uc3QgQkFTRV9NT0RVTEVfRklMRSA9IFwiaWNhcm8tbW9kdWxlLnR4dFwiO1xuZXhwb3J0IGNvbnN0IEJBU0VfTU9EVUxFID0gXCJpY2Fyb1wiO1xuXG4vKipcbiAqIFRoZSBzb3VyY2VzIGEgZ2VuZXJhdG9yIHJlYWRzLCB3aGljaCBhcmUgbm90IGluIHRoZSBwYWsgdGhlbXNlbHZlczogdGhlXG4gKiBjb25zb2xlIGZvbnQncyBnbHlwaHMgKGNvbnRlbnQvYmFzZS9nZW4vZ2x5cGhzLmpzKSwgZnJvbSB3aGljaCBjb25jaGFycyBhbmQgdGhlXG4gKiB0ZXh0IG9uIGNvbmJhY2sgYXJlIGJ1aWx0LiBMaWtlIEJBU0VfQ09QSUVEX0ZJTEVTLCBlYWNoIG11c3QgZXhpc3QgYW5kXG4gKiBub3RoaW5nIGVsc2UgbWF5LlxuICovXG5leHBvcnQgY29uc3QgQkFTRV9HRU5FUkFUT1JfU09VUkNFUyA9IFtcbiAgXCJmb250cy9zbWFsbC5nbHlwaHNcIixcbl07XG5cbi8qKlxuICogc291cmNlczogYSBNYXAgZnJvbSBwYXRoIHVuZGVyIGNvbnRlbnQvYmFzZS8gKGZvcndhcmQgc2xhc2hlcykgdG8gVWludDhBcnJheS5cbiAqIFJldHVybnMgdGhlIHBhaydzIGJ5dGVzOiBCQVNFX0NPUElFRF9GSUxFUyBhcyB0aGV5IGFyZSwgZ2Z4L2NvbG9ybWFwLmxtcFxuICogZ2VuZXJhdGVkIGZyb20gdGhlIHBhbGV0dGUsIHRoZSBtb2RlbHMgKFBsYXllck1kbF9CdWlsZCwgUGlja3VwTWRsX0J1aWxkKSwgdGhlIDJEIGFydFxuICogKEdmeF9CdWlsZCk6IGdmeC53YWQgYW5kIHRoZSBsb29zZSBnZngvKi5sbXAgZmlsZXMsIHRoZSBzb3VuZHNcbiAqIChTb3VuZF9CdWlsZCk6IG9uZSBzb3VuZC88bmFtZT4ud2F2IGZvciBlYWNoIGNvbnRlbnQvYmFzZS9zb3VuZC88bmFtZT4uanNvbiwgdGhlXG4gKiBtYXBzOiBzdGFydCBhcyBpdCB3YXMgY29tcGlsZWQsIGFuZCAoTWFwX0J1aWxkKSBvbmUgbWFwcy88bmFtZT4uYnNwIGZvciBlYWNoXG4gKiBjb250ZW50L2Jhc2UvbWFwcy88bmFtZT4uanNvbixcbiAqIGNzcHJvZ3MuZGF0IGFuZCBCQVNFX01PRFVMRV9GSUxFLiBwcm9nczogdGhlIGNvbXBpbGVkIFF1YWtlQyAoQmFzZV9Qcm9ncykgYXMgYSBVaW50OEFycmF5LFxuICogcGFja2VkIGFzIHByb2dzLmRhdDsgbnVsbCBsZWF2ZXMgaXQgb3V0LCB3aGljaCB0aGUgYXJ0LCBzb3VuZCBhbmQgbWFwIHRlc3RzXG4gKiBkby4gVGhyb3dzIHdoZW4gYSBzb3VyY2UgaXMgbWlzc2luZyBvciB1bmV4cGVjdGVkLCBvciB0aGUgcGFrIGlzXG4gKiBvdmVyIEJBU0VfUEFLX0JVREdFVC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIEJhc2VfQnVpbGQoc291cmNlcywgcHJvZ3MgPSBudWxsKSB7XG4gIGZvciAoY29uc3QgbmFtZSBvZiBzb3VyY2VzLmtleXMoKSkge1xuICAgIGlmIChcbiAgICAgIEJBU0VfQ09QSUVEX0ZJTEVTLmluY2x1ZGVzKG5hbWUpID09PSBmYWxzZSAmJlxuICAgICAgQkFTRV9HRU5FUkFUT1JfU09VUkNFUy5pbmNsdWRlcyhuYW1lKSA9PT0gZmFsc2UgJiZcbiAgICAgIEJBU0VfTUFQX0VESVRJTkcuaW5jbHVkZXMobmFtZSkgPT09IGZhbHNlICYmXG4gICAgICBuYW1lLnN0YXJ0c1dpdGgoQkFTRV9RQ19QUkVGSVgpID09PSBmYWxzZSAmJlxuICAgICAgbmFtZS5zdGFydHNXaXRoKEJBU0VfQ1NRQ19QUkVGSVgpID09PSBmYWxzZSAmJlxuICAgICAgLy8gdGhlIGVuZ2luZSBwYWsncyBzb3VyY2VzIChlbmdpbmVfcGFrLmpzKSwgd2hpY2ggcmVmdXNlcyBpdHMgb3duIHN0cmF5c1xuICAgICAgbmFtZS5zdGFydHNXaXRoKEVOR0lORV9TT1VSQ0VfUFJFRklYKSA9PT0gZmFsc2UgJiZcbiAgICAgIChTb3VuZF9Jc1NvdXJjZShuYW1lKSA9PT0gZmFsc2UgfHxcbiAgICAgICAgQkFTRV9TT1VORF9OQU1FUy5zb21lKCh3KSA9PiBTb3VuZF9Tb3VyY2VOYW1lKHcpID09PSBuYW1lKSA9PT0gZmFsc2UpICYmXG4gICAgICAoTWFwX0lzU291cmNlKG5hbWUpID09PSBmYWxzZSB8fFxuICAgICAgICBCQVNFX1JPT01fTkFNRVMuc29tZSgobSkgPT4gTWFwX1NvdXJjZU5hbWUobSkgPT09IG5hbWUpID09PSBmYWxzZSlcbiAgICApIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIkJhc2VfQnVpbGQ6IHVuZXhwZWN0ZWQgc291cmNlIFwiICsgbmFtZSk7XG4gICAgfVxuICB9XG4gIGZvciAoY29uc3QgbmFtZSBvZiBbLi4uQkFTRV9HRU5FUkFUT1JfU09VUkNFUywgQkFTRV9DU1BST0dTX1NPVVJDRV0pIHtcbiAgICBpZiAoc291cmNlcy5oYXMobmFtZSkgPT09IGZhbHNlKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJCYXNlX0J1aWxkOiBtaXNzaW5nIFwiICsgbmFtZSk7XG4gICAgfVxuICB9XG5cbiAgY29uc3QgZW50cmllcyA9IFtdO1xuICBmb3IgKGNvbnN0IG5hbWUgb2YgQkFTRV9DT1BJRURfRklMRVMpIHtcbiAgICBjb25zdCBkYXRhID0gc291cmNlcy5nZXQobmFtZSk7XG4gICAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCkgdGhyb3cgbmV3IEVycm9yKFwiQmFzZV9CdWlsZDogbWlzc2luZyBcIiArIG5hbWUpO1xuICAgIGVudHJpZXMucHVzaCh7IG5hbWU6IG5hbWUsIGRhdGE6IGRhdGEgfSk7XG4gIH1cblxuICBjb25zdCBwYWxldHRlID0gc291cmNlcy5nZXQoXCJnZngvcGFsZXR0ZS5sbXBcIik7XG4gIGlmIChwYWxldHRlLmJ5dGVMZW5ndGggIT09IDc2OCkge1xuICAgIHRocm93IG5ldyBFcnJvcihcIkJhc2VfQnVpbGQ6IGdmeC9wYWxldHRlLmxtcCBtdXN0IGJlIDc2OCBieXRlc1wiKTtcbiAgfVxuICBlbnRyaWVzLnB1c2goeyBuYW1lOiBcImdmeC9jb2xvcm1hcC5sbXBcIiwgZGF0YTogQ29sb3JtYXBfQnVpbGQocGFsZXR0ZSkgfSk7XG5cbiAgY29uc3QgZ2Z4ID0gR2Z4X0J1aWxkKFxuICAgIG5ldyBUZXh0RGVjb2RlcigpLmRlY29kZShzb3VyY2VzLmdldChcImZvbnRzL3NtYWxsLmdseXBoc1wiKSksXG4gICAgcGFsZXR0ZSxcbiAgKTtcbiAgZW50cmllcy5wdXNoKHsgbmFtZTogXCJnZngud2FkXCIsIGRhdGE6IGdmeC53YWQgfSk7XG4gIGZvciAoY29uc3QgbG1wIG9mIGdmeC5sbXBzKSBlbnRyaWVzLnB1c2gobG1wKTtcblxuICBlbnRyaWVzLnB1c2goeyBuYW1lOiBQTEFZRVJfTURMX05BTUUsIGRhdGE6IFBsYXllck1kbF9CdWlsZCgpIH0pO1xuICBlbnRyaWVzLnB1c2goeyBuYW1lOiBQSUNLVVBfTURMX05BTUUsIGRhdGE6IFBpY2t1cE1kbF9CdWlsZCgpIH0pO1xuICBpZiAocHJvZ3MgIT09IG51bGwpIGVudHJpZXMucHVzaCh7IG5hbWU6IFwicHJvZ3MuZGF0XCIsIGRhdGE6IHByb2dzIH0pO1xuICBlbnRyaWVzLnB1c2goe1xuICAgIG5hbWU6IFwiY3Nwcm9ncy5kYXRcIixcbiAgICBkYXRhOiBzb3VyY2VzLmdldChCQVNFX0NTUFJPR1NfU09VUkNFKSxcbiAgfSk7XG4gIGVudHJpZXMucHVzaCh7XG4gICAgbmFtZTogQkFTRV9NT0RVTEVfRklMRSxcbiAgICBkYXRhOiBuZXcgVGV4dEVuY29kZXIoKS5lbmNvZGUoQkFTRV9NT0RVTEUgKyBcIlxcblwiKSxcbiAgfSk7XG5cbiAgZm9yIChjb25zdCB3YXYgb2YgU291bmRfQnVpbGQoc291cmNlcykpIGVudHJpZXMucHVzaCh3YXYpO1xuICBmb3IgKGNvbnN0IGJzcCBvZiBNYXBfQnVpbGQoc291cmNlcykpIGVudHJpZXMucHVzaChic3ApO1xuXG4gIGNvbnN0IHBhayA9IFBha19Xcml0ZShlbnRyaWVzKTtcbiAgaWYgKHBhay5ieXRlTGVuZ3RoID4gQkFTRV9QQUtfQlVER0VUKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgXCJCYXNlX0J1aWxkOiBcIiArIHBhay5ieXRlTGVuZ3RoICsgXCIgYnl0ZXMgaXMgb3ZlciB0aGUgXCIgK1xuICAgICAgICBCQVNFX1BBS19CVURHRVQgKyBcIi1ieXRlIGJ1ZGdldFwiLFxuICAgICk7XG4gIH1cblxuICByZXR1cm4gcGFrO1xufVxuIiwiLy8gUmVhZHMgY29udGVudC9iYXNlLyBpbnRvIHRoZSBNYXAgdGhhdCBCYXNlX0J1aWxkIHRha2VzICh3ZWItb25seSB0b29saW5nKS4gVGhlIG9ubHlcbi8vIGZpbGUgc3lzdGVtIGNvZGUgb2YgdGhlIGJ1aWxkZXI7IGl0IHVzZXMgbm9kZTpmcywgd2hpY2ggRGVubyBhbmQgTm9kZSBib3RoXG4vLyBoYXZlLCBhbmQgcmVhZHMgZXZlcnkgZmlsZSBhcyBieXRlcywgc28gbm8gbGluZS1lbmRpbmcgY29udmVyc2lvbiBjYW4gY2hhbmdlXG4vLyB0aGUgcGFrLlxuXG5pbXBvcnQgeyByZWFkZGlyU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5cbi8qKiBUaGUgZm9sZGVycyBvZiBjb250ZW50L2Jhc2UvIHRoYXQgaG9sZCBpdHMgY29kZSwgbm90IGNvbnRlbnQuICovXG5jb25zdCBCQVNFX0NPREVfRElSUyA9IFtcImdlblwiLCBcInRlc3RzXCJdO1xuXG4vKipcbiAqIHBhdGg6IGEgZmlsZSBvciBmb2xkZXIgdW5kZXIgY29udGVudC9iYXNlLyAoZm9yd2FyZCBzbGFzaGVzKS4gRmFsc2UgZm9yIHRoZVxuICogZ2VuZXJhdG9ycywgdGhlaXIgdGVzdHMsIGFuZCBkb3QgZmlsZXMgKC5EU19TdG9yZSBhbmQgdGhlIGxpa2UpLlxuICovXG5leHBvcnQgZnVuY3Rpb24gQmFzZV9Jc1NvdXJjZShwYXRoKSB7XG4gIGNvbnN0IHBhcnRzID0gcGF0aC5zcGxpdChcIi9cIik7XG4gIHJldHVybiBCQVNFX0NPREVfRElSUy5pbmNsdWRlcyhwYXJ0c1swXSkgPT09IGZhbHNlICYmXG4gICAgcGFydHMuc29tZSgocGFydCkgPT4gcGFydC5zdGFydHNXaXRoKFwiLlwiKSkgPT09IGZhbHNlO1xufVxuXG4vKipcbiAqIGRpcjogdGhlIGNvbnRlbnQvYmFzZS8gZm9sZGVyLiBSZXR1cm5zIGEgTWFwIGZyb20gZWFjaCBzb3VyY2UncyBwYXRoIHVuZGVyIGl0XG4gKiAoZm9yd2FyZCBzbGFzaGVzKSB0byBpdHMgYnl0ZXM6IHRoZSBmaWxlcyBCYXNlX0lzU291cmNlIGFjY2VwdHMuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBCYXNlX1JlYWRTb3VyY2VzKGRpcikge1xuICBjb25zdCBzb3VyY2VzID0gbmV3IE1hcCgpO1xuICBjb25zdCB3YWxrID0gKHJlbCkgPT4ge1xuICAgIGNvbnN0IGVudHJpZXMgPSByZWFkZGlyU3luYyhqb2luKGRpciwgcmVsKSwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pO1xuICAgIGZvciAoY29uc3QgZW50cnkgb2YgZW50cmllcykge1xuICAgICAgY29uc3QgcGF0aCA9IHJlbCA9PT0gXCJcIiA/IGVudHJ5Lm5hbWUgOiByZWwgKyBcIi9cIiArIGVudHJ5Lm5hbWU7XG4gICAgICBpZiAoQmFzZV9Jc1NvdXJjZShwYXRoKSA9PT0gZmFsc2UpIGNvbnRpbnVlO1xuICAgICAgaWYgKGVudHJ5LmlzRGlyZWN0b3J5KCkpIHdhbGsocGF0aCk7XG4gICAgICBlbHNlIGlmIChlbnRyeS5pc0ZpbGUoKSkge1xuICAgICAgICBzb3VyY2VzLnNldChwYXRoLCBuZXcgVWludDhBcnJheShyZWFkRmlsZVN5bmMoam9pbihkaXIsIHBhdGgpKSkpO1xuICAgICAgfVxuICAgIH1cbiAgfTtcbiAgd2FsayhcIlwiKTtcbiAgcmV0dXJuIHNvdXJjZXM7XG59XG4iLCIvLyBBIHBhayB0aGUgVml0ZSBkZXYgc2VydmVyIHNlcnZlcyBmcm9tIGNvbnRlbnQvYmFzZS86IHRoZSBiYXNlIHBha1xuLy8gKGRvY3Mvd2lraS9iYXNlLWNvbnRlbnQubWQpIG9yIHRoZSBlbmdpbmUgcGFrOyB3ZWItb25seSB0b29saW5nLiBCdWlsdCBmcm9tIGNvbnRlbnQvYmFzZS8gaW4gbWVtb3J5IHdoZW4gZmlyc3QgYXNrZWQgZm9yLCBrZXB0XG4vLyB1bnRpbCBjb250ZW50L2Jhc2UvIGNoYW5nZXMuIHZpdGUuY29uZmlnLnRzIGRvZXMgdGhlIEhUVFAgYW5kIHRoZSB3YXRjaGluZy5cblxuaW1wb3J0IHsgQmFzZV9CdWlsZCwgQmFzZV9Qcm9ncyB9IGZyb20gXCIuL2J1aWxkLmpzXCI7XG5pbXBvcnQgeyBCYXNlX1JlYWRTb3VyY2VzIH0gZnJvbSBcIi4vc291cmNlcy5qc1wiO1xuXG4vKiogVGhlIGJhc2UgcGFrIGZyb20gY29udGVudC9iYXNlLydzIHNvdXJjZXMsIHdpdGggdGhlIGNvbW1pdHRlZCBwcm9ncy5kYXQgKi9cbmZ1bmN0aW9uIGJ1aWxkQmFzZShzb3VyY2VzKSB7XG4gIHJldHVybiBCYXNlX0J1aWxkKHNvdXJjZXMsIEJhc2VfUHJvZ3Moc291cmNlcykpO1xufVxuXG4vKipcbiAqIGJhc2VEaXI6IHRoZSBjb250ZW50L2Jhc2UvIGZvbGRlcjsgbWFrZTogYnVpbGRzIHRoZSBwYWsncyBieXRlcyBmcm9tIGl0cyBzb3VyY2VzXG4gKiAoZGVmYXVsdDogdGhlIGJhc2UgcGFrKS4gUmV0dXJucyB7IGdldCwgaW52YWxpZGF0ZSB9OiBnZXQoKSByZXNvbHZlcyB0byB0aGVcbiAqIHBhaydzIGJ5dGVzLCBidWlsZGluZyBvbmNlIGZvciBhbnkgbnVtYmVyIG9mXG4gKiBjYWxsZXJzOyBpbnZhbGlkYXRlKCkgbWFrZXMgdGhlIG5leHQgZ2V0KCkgYnVpbGQgYWdhaW4uIEEgZmFpbGVkIGJ1aWxkIGlzIG5vdFxuICoga2VwdC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIEJhc2VfRGV2UGFrKGJhc2VEaXIsIG1ha2UgPSBidWlsZEJhc2UpIHtcbiAgbGV0IHBlbmRpbmcgPSBudWxsO1xuICAvLyBhIHRocm93IGluIHRoZSBleGVjdXRvciByZWplY3RzLCBzbyBhIGZhaWxlZCBidWlsZCByZWFjaGVzIGdldCgpJ3MgY2FsbGVyXG4gIGNvbnN0IGJ1aWxkID0gKCkgPT5cbiAgICBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4ge1xuICAgICAgcmVzb2x2ZShtYWtlKEJhc2VfUmVhZFNvdXJjZXMoYmFzZURpcikpKTtcbiAgICB9KTtcbiAgcmV0dXJuIHtcbiAgICBnZXQoKSB7XG4gICAgICBpZiAocGVuZGluZyA9PT0gbnVsbCkge1xuICAgICAgICBjb25zdCBtYWRlID0gYnVpbGQoKTtcbiAgICAgICAgbWFkZS5jYXRjaCgoKSA9PiB7XG4gICAgICAgICAgaWYgKHBlbmRpbmcgPT09IG1hZGUpIHBlbmRpbmcgPSBudWxsO1xuICAgICAgICB9KTtcbiAgICAgICAgcGVuZGluZyA9IG1hZGU7XG4gICAgICB9XG4gICAgICByZXR1cm4gcGVuZGluZztcbiAgICB9LFxuICAgIGludmFsaWRhdGUoKSB7XG4gICAgICBwZW5kaW5nID0gbnVsbDtcbiAgICB9LFxuICB9O1xufVxuIiwiLy8gQSBzdGlsbCBvZiBhIGNvbXBpbGVkIG1hcCAoQlNQMjkpLCBkcmF3biByYXkgYnkgcmF5IGFzIHBhbGV0dGUgaW5kaWNlcywgZm9yXG4vLyB0aGUgbGF1bmNoZXIncyBiYWNrZHJvcHMuIFBsYWluIEphdmFTY3JpcHQgd2l0aCBubyBEZW5vIG9yIE5vZGUgQVBJLCBhbmQgb25seVxuLy8gKyAtICogLywgZmxvb3IgYW5kIGNvbXBhcmlzb25zLCBzbyB0aGUgYnl0ZXMgYXJlIHRoZSBzYW1lIG9uIGV2ZXJ5IHBsYXRmb3JtLlxuLy8gTW92aW5nIGJydXNoZXMgYXJlIGRyYXduIHdoZXJlIHRoZXkgd2VyZSBidWlsdDsgbW9kZWxzIGFyZW4ndCBkcmF3bi5cblxuY29uc3QgTFVNUF9FTlRJVElFUyA9IDA7XG5jb25zdCBMVU1QX1BMQU5FUyA9IDE7XG5jb25zdCBMVU1QX1RFWFRVUkVTID0gMjtcbmNvbnN0IExVTVBfVkVSVEVYRVMgPSAzO1xuY29uc3QgTFVNUF9OT0RFUyA9IDU7XG5jb25zdCBMVU1QX1RFWElORk8gPSA2O1xuY29uc3QgTFVNUF9GQUNFUyA9IDc7XG5jb25zdCBMVU1QX0xJR0hUSU5HID0gODtcbmNvbnN0IExVTVBfRURHRVMgPSAxMjtcbmNvbnN0IExVTVBfU1VSRkVER0VTID0gMTM7XG5jb25zdCBMVU1QX01PREVMUyA9IDE0O1xuXG5jb25zdCBGQVIgPSA4MTkyO1xuXG4vKipcbiAqIEhvdyBicmlnaHQgZWFjaCBsaWdodCBzdHlsZSBpcyBkcmF3biwgdGhlIG90aGVycyBiZWluZyBkYXJrOiB0aGUgbGFtcHMsIGFuZFxuICogdGhlIHN1biBhdCBpdHMgaGVpZ2h0IChjb250ZW50L2Jhc2UvcWMvc2t5LnFjLCBTVFlMRV9OT09OKVxuICovXG5jb25zdCBTVFlMRVMgPSBuZXcgTWFwKFtbMCwgMV0sIFsyMCwgMl1dKTtcbmNvbnN0IE5PX1NUWUxFID0gMjU1O1xuXG5jb25zdCBkb3QgPSAoYSwgYikgPT4gYVswXSAqIGJbMF0gKyBhWzFdICogYlsxXSArIGFbMl0gKiBiWzJdO1xuXG4vKiogYnl0ZXM6IGEgLmJzcC4gUmV0dXJucyB3aGF0IEJzcF9WaWV3IHJlYWRzIG9mIGl0LiAqL1xuZXhwb3J0IGZ1bmN0aW9uIEJzcF9QYXJzZShieXRlcykge1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KGJ5dGVzLmJ1ZmZlciwgYnl0ZXMuYnl0ZU9mZnNldCwgYnl0ZXMubGVuZ3RoKTtcbiAgaWYgKHZpZXcuZ2V0SW50MzIoMCwgdHJ1ZSkgIT09IDI5KSB0aHJvdyBuZXcgRXJyb3IoXCJCc3BfUGFyc2U6IG5vdCBhIEJTUDI5XCIpO1xuICBjb25zdCBsdW1wID0gKG4pID0+IFtcbiAgICB2aWV3LmdldEludDMyKDQgKyBuICogOCwgdHJ1ZSksXG4gICAgdmlldy5nZXRJbnQzMig4ICsgbiAqIDgsIHRydWUpLFxuICBdO1xuICBjb25zdCByb3dzID0gKG4sIHNpemUsIHJlYWQpID0+IHtcbiAgICBjb25zdCBbc3RhcnQsIGxlbmd0aF0gPSBsdW1wKG4pO1xuICAgIHJldHVybiBBcnJheS5mcm9tKHsgbGVuZ3RoOiBsZW5ndGggLyBzaXplIH0sIChfLCBpKSA9PiB7XG4gICAgICByZXR1cm4gcmVhZChzdGFydCArIGkgKiBzaXplKTtcbiAgICB9KTtcbiAgfTtcbiAgY29uc3QgaTE2ID0gKHApID0+IHZpZXcuZ2V0SW50MTYocCwgdHJ1ZSk7XG4gIGNvbnN0IHUxNiA9IChwKSA9PiB2aWV3LmdldFVpbnQxNihwLCB0cnVlKTtcbiAgY29uc3QgaTMyID0gKHApID0+IHZpZXcuZ2V0SW50MzIocCwgdHJ1ZSk7XG4gIGNvbnN0IGZsb2F0cyA9IChwLCBuKSA9PlxuICAgIEFycmF5LmZyb20oeyBsZW5ndGg6IG4gfSwgKF8sIGkpID0+IHZpZXcuZ2V0RmxvYXQzMihwICsgaSAqIDQsIHRydWUpKTtcblxuICBjb25zdCBwbGFuZXMgPSByb3dzKExVTVBfUExBTkVTLCAyMCwgKHApID0+ICh7XG4gICAgbm9ybWFsOiBmbG9hdHMocCwgMyksXG4gICAgZGlzdDogdmlldy5nZXRGbG9hdDMyKHAgKyAxMiwgdHJ1ZSksXG4gIH0pKTtcbiAgY29uc3QgdmVydGV4ZXMgPSByb3dzKExVTVBfVkVSVEVYRVMsIDEyLCAocCkgPT4gZmxvYXRzKHAsIDMpKTtcbiAgY29uc3QgZWRnZXMgPSByb3dzKExVTVBfRURHRVMsIDQsIChwKSA9PiBbdTE2KHApLCB1MTYocCArIDIpXSk7XG4gIGNvbnN0IHBvaW50cyA9IHJvd3MoTFVNUF9TVVJGRURHRVMsIDQsIChwKSA9PiB7XG4gICAgY29uc3QgZSA9IGkzMihwKTtcbiAgICByZXR1cm4gdmVydGV4ZXNbZSA8IDAgPyBlZGdlc1stZV1bMV0gOiBlZGdlc1tlXVswXV07XG4gIH0pO1xuXG4gIGNvbnN0IFt0ZXh0dXJlTHVtcF0gPSBsdW1wKExVTVBfVEVYVFVSRVMpO1xuICBjb25zdCB0ZXh0dXJlcyA9IEFycmF5LmZyb20oeyBsZW5ndGg6IGkzMih0ZXh0dXJlTHVtcCkgfSwgKF8sIGkpID0+IHtcbiAgICBjb25zdCBwID0gdGV4dHVyZUx1bXAgKyBpMzIodGV4dHVyZUx1bXAgKyA0ICsgaSAqIDQpO1xuICAgIGNvbnN0IG5hbWUgPSBuZXcgVGV4dERlY29kZXIoKS5kZWNvZGUoYnl0ZXMuc3ViYXJyYXkocCwgcCArIDE2KSlcbiAgICAgIC5zcGxpdChcIlxcMFwiKVswXTtcbiAgICBjb25zdCB3aWR0aCA9IGkzMihwICsgMTYpO1xuICAgIGNvbnN0IGhlaWdodCA9IGkzMihwICsgMjApO1xuICAgIGNvbnN0IG1pcHMgPSBbMCwgMSwgMiwgM10ubWFwKChsZXZlbCkgPT4ge1xuICAgICAgY29uc3Qgc3RhcnQgPSBwICsgaTMyKHAgKyAyNCArIGxldmVsICogNCk7XG4gICAgICByZXR1cm4gYnl0ZXMuc3ViYXJyYXkoc3RhcnQsIHN0YXJ0ICsgKCh3aWR0aCAqIGhlaWdodCkgPj4gKGxldmVsICogMikpKTtcbiAgICB9KTtcbiAgICByZXR1cm4geyBuYW1lLCB3aWR0aCwgaGVpZ2h0LCBtaXBzIH07XG4gIH0pO1xuICBjb25zdCB0ZXhpbmZvID0gcm93cyhMVU1QX1RFWElORk8sIDQwLCAocCkgPT4gKHtcbiAgICBzOiBmbG9hdHMocCwgNCksXG4gICAgdDogZmxvYXRzKHAgKyAxNiwgNCksXG4gICAgdGV4dHVyZTogdGV4dHVyZXNbaTMyKHAgKyAzMildLFxuICB9KSk7XG5cbiAgY29uc3QgW2xpZ2h0aW5nLCBsaWdodGluZ0xlbmd0aF0gPSBsdW1wKExVTVBfTElHSFRJTkcpO1xuICBjb25zdCBmYWNlcyA9IHJvd3MoTFVNUF9GQUNFUywgMjAsIChwKSA9PiB7XG4gICAgY29uc3QgcGxhbmUgPSBwbGFuZXNbaTE2KHApXTtcbiAgICBjb25zdCBiYWNrID0gaTE2KHAgKyAyKSAhPT0gMDtcbiAgICBjb25zdCBmaXJzdCA9IGkzMihwICsgNCk7XG4gICAgY29uc3QgZmFjZSA9IHtcbiAgICAgIG5vcm1hbDogYmFjayA/IHBsYW5lLm5vcm1hbC5tYXAoKHYpID0+IC12KSA6IHBsYW5lLm5vcm1hbCxcbiAgICAgIHBvaW50czogcG9pbnRzLnNsaWNlKGZpcnN0LCBmaXJzdCArIGkxNihwICsgOCkpLFxuICAgICAgaW5mbzogdGV4aW5mb1tpMTYocCArIDEwKV0sXG4gICAgICBsaWdodDogbnVsbCxcbiAgICB9O1xuICAgIGNvbnN0IG9mZnNldCA9IGkzMihwICsgMTYpO1xuICAgIGlmIChvZmZzZXQgPj0gMCAmJiBvZmZzZXQgPCBsaWdodGluZ0xlbmd0aCkge1xuICAgICAgLy8gY2FsY1N1cmZhY2VFeHRlbnRzIChzcmMvc2ltL21vZGVsL2JzcF9nZW9tZXRyeS50cylcbiAgICAgIGNvbnN0IHNpemUgPSBbZmFjZS5pbmZvLnMsIGZhY2UuaW5mby50XS5tYXAoKHZlYykgPT4ge1xuICAgICAgICBjb25zdCBhdCA9IGZhY2UucG9pbnRzLm1hcCgodikgPT4gTWF0aC5mcm91bmQoZG90KHYsIHZlYykgKyB2ZWNbM10pKTtcbiAgICAgICAgY29uc3QgbWluID0gTWF0aC5mbG9vcihNYXRoLm1pbiguLi5hdCkgLyAxNik7XG4gICAgICAgIHJldHVybiB7IG1pbiwgc2FtcGxlczogTWF0aC5jZWlsKE1hdGgubWF4KC4uLmF0KSAvIDE2KSAtIG1pbiArIDEgfTtcbiAgICAgIH0pO1xuICAgICAgY29uc3Qgc2FtcGxlcyA9IHNpemVbMF0uc2FtcGxlcyAqIHNpemVbMV0uc2FtcGxlcztcbiAgICAgIGNvbnN0IGRhdGEgPSBuZXcgRmxvYXQ2NEFycmF5KHNhbXBsZXMpO1xuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCA0ICYmIGJ5dGVzW3AgKyAxMiArIGldICE9PSBOT19TVFlMRTsgaSsrKSB7XG4gICAgICAgIGNvbnN0IGJyaWdodCA9IFNUWUxFUy5nZXQoYnl0ZXNbcCArIDEyICsgaV0pID8/IDA7XG4gICAgICAgIGNvbnN0IHN0YXJ0ID0gbGlnaHRpbmcgKyBvZmZzZXQgKyBpICogc2FtcGxlcztcbiAgICAgICAgZm9yIChsZXQgaiA9IDA7IGogPCBzYW1wbGVzOyBqKyspIHtcbiAgICAgICAgICBkYXRhW2pdID0gTWF0aC5taW4oMjU1LCBkYXRhW2pdICsgYnl0ZXNbc3RhcnQgKyBqXSAqIGJyaWdodCk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGZhY2UubGlnaHQgPSB7IHNpemUsIGRhdGEgfTtcbiAgICB9XG4gICAgcmV0dXJuIGZhY2U7XG4gIH0pO1xuXG4gIGNvbnN0IG5vZGVzID0gcm93cyhMVU1QX05PREVTLCAyNCwgKHApID0+ICh7XG4gICAgcGxhbmU6IHBsYW5lc1tpMzIocCldLFxuICAgIGNoaWxkcmVuOiBbaTE2KHAgKyA0KSwgaTE2KHAgKyA2KV0sXG4gICAgZmFjZXM6IGZhY2VzLnNsaWNlKHUxNihwICsgMjApLCB1MTYocCArIDIwKSArIHUxNihwICsgMjIpKSxcbiAgfSkpO1xuICBjb25zdCBoZWFkcyA9IHJvd3MoTFVNUF9NT0RFTFMsIDY0LCAocCkgPT4gaTMyKHAgKyAzNikpO1xuXG4gIC8vIHRoZSB3b3JsZCwgYW5kIHRoZSBicnVzaGVzIHRoYXQgYXJlIHNlZW5cbiAgY29uc3QgW2VudGl0aWVzLCBlbnRpdGllc0xlbmd0aF0gPSBsdW1wKExVTVBfRU5USVRJRVMpO1xuICBjb25zdCBkcmF3biA9IFtoZWFkc1swXV07XG4gIGNvbnN0IHRleHQgPSBuZXcgVGV4dERlY29kZXIoKS5kZWNvZGUoXG4gICAgYnl0ZXMuc3ViYXJyYXkoZW50aXRpZXMsIGVudGl0aWVzICsgZW50aXRpZXNMZW5ndGgpLFxuICApO1xuICBmb3IgKGNvbnN0IGVudGl0eSBvZiB0ZXh0LnNwbGl0KFwifVwiKSkge1xuICAgIGNvbnN0IG1vZGVsID0gZW50aXR5Lm1hdGNoKC9cIm1vZGVsXCIgXCJcXCooXFxkKylcIi8pO1xuICAgIGlmIChtb2RlbCAhPT0gbnVsbCAmJiBlbnRpdHkuaW5jbHVkZXMoJ1wiZnVuY18nKSkge1xuICAgICAgZHJhd24ucHVzaChoZWFkc1tOdW1iZXIobW9kZWxbMV0pXSk7XG4gICAgfVxuICB9XG4gIHJldHVybiB7IG5vZGVzLCBkcmF3biB9O1xufVxuXG5mdW5jdGlvbiBmYWNlSG9sZHMoZmFjZSwgYXQpIHtcbiAgaWYgKGZhY2UucG9pbnRzLmxlbmd0aCA8IDMpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgW254LCBueSwgbnpdID0gZmFjZS5ub3JtYWw7XG4gIGxldCBhID0gZmFjZS5wb2ludHNbZmFjZS5wb2ludHMubGVuZ3RoIC0gMV07XG4gIGZvciAoY29uc3QgYiBvZiBmYWNlLnBvaW50cykge1xuICAgIGNvbnN0IGV4ID0gYlswXSAtIGFbMF0sIGV5ID0gYlsxXSAtIGFbMV0sIGV6ID0gYlsyXSAtIGFbMl07XG4gICAgY29uc3QgcHggPSBhdFswXSAtIGFbMF0sIHB5ID0gYXRbMV0gLSBhWzFdLCBweiA9IGF0WzJdIC0gYVsyXTtcbiAgICBjb25zdCBzaWRlID0gKGV5ICogcHogLSBleiAqIHB5KSAqIG54ICsgKGV6ICogcHggLSBleCAqIHB6KSAqIG55ICtcbiAgICAgIChleCAqIHB5IC0gZXkgKiBweCkgKiBuejtcbiAgICBpZiAoc2lkZSA+IDAuMDEpIHJldHVybiBmYWxzZTsgLy8gdGhlIHBvaW50cyBnbyBjbG9ja3dpc2VcbiAgICBhID0gYjtcbiAgfVxuICByZXR1cm4gdHJ1ZTtcbn1cblxuLy8gdGhlIGZpcnN0IGZhY2UgdGhhdCB0aGUgcmF5IG1lZXRzIGJldHdlZW4gdDAgYW5kIHQxLCBhcyB7IHQsIGZhY2UsIGF0IH1cbmZ1bmN0aW9uIHRyYWNlKG5vZGVzLCBuLCBleWUsIGRpciwgdDAsIHQxKSB7XG4gIGlmIChuIDwgMCkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHsgcGxhbmUsIGNoaWxkcmVuLCBmYWNlcyB9ID0gbm9kZXNbbl07XG4gIGNvbnN0IGQgPSBkb3QoZXllLCBwbGFuZS5ub3JtYWwpIC0gcGxhbmUuZGlzdDtcbiAgY29uc3Qgc2xvcGUgPSBkb3QoZGlyLCBwbGFuZS5ub3JtYWwpO1xuICBjb25zdCBuZWFyID0gZCArIHNsb3BlICogdDAgPCAwID8gMSA6IDA7XG4gIGNvbnN0IHQgPSBzbG9wZSA9PT0gMCA/IC0xIDogLWQgLyBzbG9wZTtcbiAgaWYgKHQgPD0gdDAgfHwgdCA+PSB0MSkge1xuICAgIHJldHVybiB0cmFjZShub2RlcywgY2hpbGRyZW5bbmVhcl0sIGV5ZSwgZGlyLCB0MCwgdDEpO1xuICB9XG4gIGNvbnN0IGhpdCA9IHRyYWNlKG5vZGVzLCBjaGlsZHJlbltuZWFyXSwgZXllLCBkaXIsIHQwLCB0KTtcbiAgaWYgKGhpdCAhPT0gbnVsbCkgcmV0dXJuIGhpdDtcbiAgY29uc3QgYXQgPSBbMCwgMSwgMl0ubWFwKChrKSA9PiBleWVba10gKyBkaXJba10gKiB0KTtcbiAgZm9yIChjb25zdCBmYWNlIG9mIGZhY2VzKSB7XG4gICAgaWYgKGRvdChmYWNlLm5vcm1hbCwgZGlyKSA8IDAgJiYgZmFjZUhvbGRzKGZhY2UsIGF0KSkge1xuICAgICAgcmV0dXJuIHsgdCwgZmFjZSwgYXQgfTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIHRyYWNlKG5vZGVzLCBjaGlsZHJlblsxIC0gbmVhcl0sIGV5ZSwgZGlyLCB0LCB0MSk7XG59XG5cbi8vIDAgdG8gMjU1LCBiZXR3ZWVuIHRoZSBmb3VyIG5lYXJlc3Qgc2FtcGxlcyBvZiB0aGUgZmFjZSdzIGxpZ2h0XG5mdW5jdGlvbiBsaWdodEF0KGxpZ2h0LCBzLCB0KSB7XG4gIGNvbnN0IFthY3Jvc3MsIGRvd25dID0gbGlnaHQuc2l6ZTtcbiAgY29uc3QgY2xhbXAgPSAodiwgc2l6ZSkgPT4gTWF0aC5tYXgoMCwgTWF0aC5taW4oc2l6ZS5zYW1wbGVzIC0gMSwgdikpO1xuICBjb25zdCB4ID0gY2xhbXAocyAvIDE2IC0gYWNyb3NzLm1pbiwgYWNyb3NzKTtcbiAgY29uc3QgeSA9IGNsYW1wKHQgLyAxNiAtIGRvd24ubWluLCBkb3duKTtcbiAgY29uc3QgeDAgPSBNYXRoLmZsb29yKHgpLCB5MCA9IE1hdGguZmxvb3IoeSk7XG4gIGNvbnN0IHgxID0gY2xhbXAoeDAgKyAxLCBhY3Jvc3MpLCB5MSA9IGNsYW1wKHkwICsgMSwgZG93bik7XG4gIGNvbnN0IHNhbXBsZSA9IChzeCwgc3kpID0+IGxpZ2h0LmRhdGFbc3kgKiBhY3Jvc3Muc2FtcGxlcyArIHN4XTtcbiAgY29uc3QgdG9wID0gc2FtcGxlKHgwLCB5MCkgKiAoeDAgKyAxIC0geCkgKyBzYW1wbGUoeDEsIHkwKSAqICh4IC0geDApO1xuICBjb25zdCBsb3cgPSBzYW1wbGUoeDAsIHkxKSAqICh4MCArIDEgLSB4KSArIHNhbXBsZSh4MSwgeTEpICogKHggLSB4MCk7XG4gIHJldHVybiBNYXRoLmZsb29yKHRvcCAqICh5MCArIDEgLSB5KSArIGxvdyAqICh5IC0geTApKTtcbn1cblxuY29uc3Qgd3JhcCA9ICh2LCBzaXplKSA9PiAoKE1hdGguZmxvb3IodikgJSBzaXplKSArIHNpemUpICUgc2l6ZTtcblxuLy8gdGhlIHNreSdzIHR3byBsYXllcnMgKDI1NngxMjgsIHRoZSBuZWFyIG9uZSBvbiB0aGUgbGVmdCwgd2hlcmUgMCBpcyBjbGVhciksXG4vLyBmbGF0IGFib3ZlIHRoZSBleWVcbmZ1bmN0aW9uIHNreUF0KHRleHR1cmUsIGRpcikge1xuICBjb25zdCBoaWdoID0gTWF0aC5tYXgoZGlyWzJdLCAwLjA1KTtcbiAgY29uc3QgcyA9IHdyYXAoZGlyWzBdIC8gaGlnaCAqIDQ4LCAxMjgpO1xuICBjb25zdCB0ID0gd3JhcChkaXJbMV0gLyBoaWdoICogNDgsIDEyOCk7XG4gIGNvbnN0IG5lYXIgPSB0ZXh0dXJlLm1pcHNbMF1bdCAqIDI1NiArIHNdO1xuICByZXR1cm4gbmVhciAhPT0gMCA/IG5lYXIgOiB0ZXh0dXJlLm1pcHNbMF1bdCAqIDI1NiArIHMgKyAxMjhdO1xufVxuXG4vKipcbiAqIFRoZSB2aWV3IGFzIHBhbGV0dGUgaW5kaWNlcy4gbWFwOiBCc3BfUGFyc2Uncy4gZXllOiB0aGUgb3JpZ2luOyBmb3J3YXJkLFxuICogcmlnaHQgYW5kIHVwOiB1bml0IHZlY3RvcnMgYXQgcmlnaHQgYW5nbGVzLiBmb2NhbDogdGhlIGZvY2FsIGxlbmd0aCBpbiBwaXhlbHMuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBCc3BfVmlldyhcbiAgbWFwLFxuICBjb2xvcm1hcCxcbiAgeyB3aWR0aCwgaGVpZ2h0LCBmb2NhbCwgZXllLCBmb3J3YXJkLCByaWdodCwgdXAgfSxcbikge1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheSh3aWR0aCAqIGhlaWdodCk7XG4gIGZvciAobGV0IHB5ID0gMDsgcHkgPCBoZWlnaHQ7IHB5KyspIHtcbiAgICBjb25zdCBiID0gKGhlaWdodCAvIDIgLSBweSAtIDAuNSkgLyBmb2NhbDtcbiAgICBmb3IgKGxldCBweCA9IDA7IHB4IDwgd2lkdGg7IHB4KyspIHtcbiAgICAgIGNvbnN0IGEgPSAocHggKyAwLjUgLSB3aWR0aCAvIDIpIC8gZm9jYWw7XG4gICAgICBjb25zdCBkaXIgPSBbMCwgMSwgMl0ubWFwKChrKSA9PiBmb3J3YXJkW2tdICsgcmlnaHRba10gKiBhICsgdXBba10gKiBiKTtcbiAgICAgIGxldCBoaXQgPSBudWxsO1xuICAgICAgZm9yIChjb25zdCBoZWFkIG9mIG1hcC5kcmF3bikge1xuICAgICAgICBjb25zdCBlbmQgPSBoaXQgPT09IG51bGwgPyBGQVIgOiBoaXQudDtcbiAgICAgICAgaGl0ID0gdHJhY2UobWFwLm5vZGVzLCBoZWFkLCBleWUsIGRpciwgMCwgZW5kKSA/PyBoaXQ7XG4gICAgICB9XG4gICAgICBpZiAoaGl0ID09PSBudWxsKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHsgZmFjZTogeyBpbmZvLCBsaWdodCB9LCBhdCwgdDogZGVwdGggfSA9IGhpdDtcbiAgICAgIGNvbnN0IHsgbmFtZSwgd2lkdGg6IHcsIGhlaWdodDogaCwgbWlwcyB9ID0gaW5mby50ZXh0dXJlO1xuICAgICAgaWYgKG5hbWUuc3RhcnRzV2l0aChcInNreVwiKSkge1xuICAgICAgICBvdXRbcHkgKiB3aWR0aCArIHB4XSA9IHNreUF0KGluZm8udGV4dHVyZSwgZGlyKTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBjb25zdCBzID0gZG90KGF0LCBpbmZvLnMpICsgaW5mby5zWzNdO1xuICAgICAgY29uc3QgdCA9IGRvdChhdCwgaW5mby50KSArIGluZm8udFszXTtcbiAgICAgIC8vIGEgc21hbGxlciBtaXAgYXMgYSBwaXhlbCBjb3ZlcnMgbW9yZSB1bml0c1xuICAgICAgY29uc3QgdW5pdHMgPSBkZXB0aCAvIGZvY2FsO1xuICAgICAgY29uc3QgbGV2ZWwgPSB1bml0cyA+IDQgPyAzIDogdW5pdHMgPiAyID8gMiA6IHVuaXRzID4gMSA/IDEgOiAwO1xuICAgICAgY29uc3QgYyA9IG1pcHNbbGV2ZWxdW1xuICAgICAgICAod3JhcCh0LCBoKSA+PiBsZXZlbCkgKiAodyA+PiBsZXZlbCkgKyAod3JhcChzLCB3KSA+PiBsZXZlbClcbiAgICAgIF07XG4gICAgICAvLyBsaXF1aWRzIGFyZSBhcyBicmlnaHQgYXMgdGhlaXIgdGV4dHVyZSwgY29sb3JtYXAgcm93IDMxOyB0aGUgcmVzdCBoYXNcbiAgICAgIC8vIGhhbGYgaXRzIGxpZ2h0IGFnYWluLCBhcyB0aGUgZ2FtZSdzIHNjcmVlbiBpcyBicmlnaHRlciB0aGFuIGEgY29sb3JtYXBcbiAgICAgIGNvbnN0IGxpdCA9IGxpZ2h0ID09PSBudWxsID8gMCA6IGxpZ2h0QXQobGlnaHQsIHMsIHQpICogMyA+PiAzO1xuICAgICAgY29uc3Qgcm93ID0gbmFtZS5zdGFydHNXaXRoKFwiKlwiKSA/IDMxIDogTWF0aC5tYXgoMCwgNjMgLSBsaXQpO1xuICAgICAgb3V0W3B5ICogd2lkdGggKyBweF0gPSBjb2xvcm1hcFtyb3cgKiAyNTYgKyBjXTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cbiIsIi8vIFRoZSBwYWdlcycgZm9udDogdGhlIG1lbnUncyBzbWFsbCBsZXR0ZXJzIChjb250ZW50L2Jhc2UvZm9udHMvc21hbGwuZ2x5cGhzKSBhc1xuLy8gYSBXT0ZGIGZpbGUgZm9yIHRoZSBsYXVuY2hlciBhbmQgdGhlIEdhbWUgZGF0YSBwYWdlIChhcHBzL3dlYi9zcmMvcGFnZV91aS50cykuXG4vLyBMaWtlIHRoZSByZXN0IG9mIHRoZSBsYXVuY2hlcidzIGFydCBpdCBpcyBidWlsdCwgbmV2ZXIgY29tbWl0dGVkLiBQbGFpblxuLy8gSmF2YVNjcmlwdCB3aXRoIG5vIERlbm8gb3IgTm9kZSBBUEkgYW5kIGludGVnZXIgYXJpdGhtZXRpYyBvbmx5LCBzbyB0aGUgYnl0ZXNcbi8vIGFyZSB0aGUgc2FtZSBvbiBldmVyeSBwbGF0Zm9ybS5cblxuaW1wb3J0IHsgRGVmbGF0ZV9abGliIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xzL2Zvcm1hdHMvZGVmbGF0ZS5qc1wiO1xuaW1wb3J0IHsgR0xZUEhfU0laRSwgR2x5cGhzX1BhcnNlIH0gZnJvbSBcIi4vZ2x5cGhzLmpzXCI7XG5cbi8qKiBGb250IHVuaXRzIHRvIGEgZ2x5cGggcGl4ZWw6IGEgdGV4dCBzaXplIG9mIDggcHggZHJhd3MgZWFjaCBhcyBvbmUgcGl4ZWwgKi9cbmNvbnN0IFVOSVQgPSA4O1xuY29uc3QgRU0gPSBHTFlQSF9TSVpFICogVU5JVDtcbmNvbnN0IEFTQ0VOVCA9IDcgKiBVTklUO1xuY29uc3QgREVTQ0VOVCA9IFVOSVQ7XG4vKiogQW4gZW1wdHkgZ2x5cGgncyB3aWR0aCBpbiBwaXhlbHMsIGFzIHRoZSBtZW51IHNwYWNlcyBpdHMgd29yZHMgKi9cbmNvbnN0IFNQQUNFID0gNDtcblxuY29uc3QgRklSU1QgPSAweDIwO1xuY29uc3QgTEFTVCA9IDB4N2U7XG5jb25zdCBFTExJUFNJUyA9IDB4MjAyNjtcblxuLyoqIEJpZy1lbmRpYW4gYnl0ZXMsIGFzIHRoZSBmb250J3MgdGFibGVzIGhvbGQgbnVtYmVycyAqL1xuY2xhc3MgVGFibGUge1xuICBjb25zdHJ1Y3RvcigpIHtcbiAgICB0aGlzLmJ5dGVzID0gW107XG4gIH1cbiAgdTgoLi4udmFsdWVzKSB7XG4gICAgZm9yIChjb25zdCB2IG9mIHZhbHVlcykgdGhpcy5ieXRlcy5wdXNoKHYgJiAyNTUpO1xuICAgIHJldHVybiB0aGlzO1xuICB9XG4gIHUxNiguLi52YWx1ZXMpIHtcbiAgICBmb3IgKGNvbnN0IHYgb2YgdmFsdWVzKSB0aGlzLnU4KHYgPj4gOCwgdik7XG4gICAgcmV0dXJuIHRoaXM7XG4gIH1cbiAgdTMyKC4uLnZhbHVlcykge1xuICAgIGZvciAoY29uc3QgdiBvZiB2YWx1ZXMpIHRoaXMudTE2KHYgPj4+IDE2LCB2KTtcbiAgICByZXR1cm4gdGhpcztcbiAgfVxuICB0ZXh0KHMpIHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHMubGVuZ3RoOyBpKyspIHRoaXMudTgocy5jaGFyQ29kZUF0KGkpKTtcbiAgICByZXR1cm4gdGhpcztcbiAgfVxuICAvKiogWmVyb3MgdXAgdG8gYSBtdWx0aXBsZSBvZiBuIGJ5dGVzICovXG4gIHBhZChuKSB7XG4gICAgd2hpbGUgKHRoaXMuYnl0ZXMubGVuZ3RoICUgbiAhPT0gMCkgdGhpcy51OCgwKTtcbiAgICByZXR1cm4gdGhpcztcbiAgfVxufVxuXG4vKipcbiAqIEEgZ2x5cGgncyByZWN0YW5nbGVzLCBbIGxlZnQsIHRvcCwgcmlnaHQsIGJvdHRvbSBdIGluIHBpeGVscyBmcm9tIHRoZSBsZWZ0IG9mXG4gKiBpdHMgaW5rOiBlYWNoIHJ1biBvZiBwaXhlbHMgaW4gYSByb3csIGFzIGZhciBkb3duIGFzIHRoZSByb3dzIGJlbG93IHJlcGVhdCBpdC5cbiAqL1xuZnVuY3Rpb24gcmVjdGFuZ2xlcyhiaXRzLCBsZWZ0KSB7XG4gIGNvbnN0IG9wZW4gPSBuZXcgTWFwKCk7XG4gIGNvbnN0IG91dCA9IFtdO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IEdMWVBIX1NJWkU7IHkrKykge1xuICAgIGNvbnN0IHJ1bnMgPSBuZXcgU2V0KCk7XG4gICAgZm9yIChsZXQgeCA9IDA7IHggPCBHTFlQSF9TSVpFOyB4KyspIHtcbiAgICAgIGlmIChiaXRzW3kgKiBHTFlQSF9TSVpFICsgeF0gIT09IDEpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgZnJvbSA9IHg7XG4gICAgICB3aGlsZSAoeCA8IEdMWVBIX1NJWkUgJiYgYml0c1t5ICogR0xZUEhfU0laRSArIHhdID09PSAxKSB4Kys7XG4gICAgICBjb25zdCBrZXkgPSBmcm9tICogMTYgKyB4O1xuICAgICAgcnVucy5hZGQoa2V5KTtcbiAgICAgIGNvbnN0IGFib3ZlID0gb3Blbi5nZXQoa2V5KTtcbiAgICAgIGlmIChhYm92ZSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIGFib3ZlWzNdID0geSArIDE7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuICAgICAgY29uc3QgcmVjdCA9IFtmcm9tIC0gbGVmdCwgeSwgeCAtIGxlZnQsIHkgKyAxXTtcbiAgICAgIG9wZW4uc2V0KGtleSwgcmVjdCk7XG4gICAgICBvdXQucHVzaChyZWN0KTtcbiAgICB9XG4gICAgZm9yIChjb25zdCBrZXkgb2YgWy4uLm9wZW4ua2V5cygpXSkge1xuICAgICAgaWYgKHJ1bnMuaGFzKGtleSkgPT09IGZhbHNlKSBvcGVuLmRlbGV0ZShrZXkpO1xuICAgIH1cbiAgfVxuICByZXR1cm4gb3V0O1xufVxuXG4vKiogVGhlIGdseXBoJ3MgaW5rLCBbIGZpcnN0IGNvbHVtbiwgY29sdW1ucyBdLCBvciBudWxsIGZvciBub25lICovXG5mdW5jdGlvbiBpbmsoYml0cykge1xuICBsZXQgbGVmdCA9IEdMWVBIX1NJWkU7XG4gIGxldCByaWdodCA9IC0xO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGJpdHMubGVuZ3RoOyBpKyspIHtcbiAgICBpZiAoYml0c1tpXSAhPT0gMSkgY29udGludWU7XG4gICAgbGVmdCA9IE1hdGgubWluKGxlZnQsIGkgJSBHTFlQSF9TSVpFKTtcbiAgICByaWdodCA9IE1hdGgubWF4KHJpZ2h0LCBpICUgR0xZUEhfU0laRSk7XG4gIH1cbiAgcmV0dXJuIHJpZ2h0ID09PSAtMSA/IG51bGwgOiBbbGVmdCwgcmlnaHQgLSBsZWZ0ICsgMV07XG59XG5cbi8vIEEgZ2x5ZiB0YWJsZSBlbnRyeSBvZiByZWN0cywgZWFjaCBhIGNvbnRvdXIgb2YgZm91ciBwb2ludHMgb24gdGhlIGN1cnZlXG5mdW5jdGlvbiBvdXRsaW5lKHJlY3RzKSB7XG4gIGNvbnN0IHRhYmxlID0gbmV3IFRhYmxlKCk7XG4gIGlmIChyZWN0cy5sZW5ndGggPT09IDApIHJldHVybiB0YWJsZTtcbiAgY29uc3QgdXAgPSAoeSkgPT4gQVNDRU5UIC0geSAqIFVOSVQ7XG4gIHRhYmxlLnUxNihcbiAgICByZWN0cy5sZW5ndGgsXG4gICAgMCxcbiAgICB1cChNYXRoLm1heCguLi5yZWN0cy5tYXAoKHIpID0+IHJbM10pKSksXG4gICAgTWF0aC5tYXgoLi4ucmVjdHMubWFwKChyKSA9PiByWzJdKSkgKiBVTklULFxuICAgIHVwKE1hdGgubWluKC4uLnJlY3RzLm1hcCgocikgPT4gclsxXSkpKSxcbiAgKTtcbiAgcmVjdHMuZm9yRWFjaCgoXywgaSkgPT4gdGFibGUudTE2KGkgKiA0ICsgMykpO1xuICB0YWJsZS51MTYoMCk7IC8vIG5vIGluc3RydWN0aW9uc1xuICBjb25zdCB4cyA9IFtdO1xuICBjb25zdCB5cyA9IFtdO1xuICBjb25zdCBmbGFncyA9IFtdO1xuICBsZXQgcHggPSAwO1xuICBsZXQgcHkgPSAwO1xuICBmb3IgKGNvbnN0IFtsLCB0LCByLCBiXSBvZiByZWN0cykge1xuICAgIGZvciAoY29uc3QgW3gsIHldIG9mIFtbbCwgYl0sIFtsLCB0XSwgW3IsIHRdLCBbciwgYl1dKSB7XG4gICAgICBjb25zdCBkeCA9IHggKiBVTklUIC0gcHg7XG4gICAgICBjb25zdCBkeSA9IHVwKHkpIC0gcHk7XG4gICAgICBweCArPSBkeDtcbiAgICAgIHB5ICs9IGR5O1xuICAgICAgLy8gZWFjaCBzdGVwIGZpdHMgYSBieXRlOyB0aGUgZmxhZ3MnIGJpdHMgNCBhbmQgNSBhcmUgaXRzIHNpZ24sIGFuZCB3aXRoXG4gICAgICAvLyBubyBieXRlIChiaXRzIDEgYW5kIDIgb2ZmKSBzYXkgdGhhdCBpdCBpcyB0aGUgc2FtZSBhcyB0aGUgbGFzdFxuICAgICAgbGV0IGZsYWcgPSAxO1xuICAgICAgaWYgKGR4ID09PSAwKSBmbGFnIHw9IDE2O1xuICAgICAgZWxzZSB7XG4gICAgICAgIGZsYWcgfD0gMiB8IChkeCA+IDAgPyAxNiA6IDApO1xuICAgICAgICB4cy5wdXNoKE1hdGguYWJzKGR4KSk7XG4gICAgICB9XG4gICAgICBpZiAoZHkgPT09IDApIGZsYWcgfD0gMzI7XG4gICAgICBlbHNlIHtcbiAgICAgICAgZmxhZyB8PSA0IHwgKGR5ID4gMCA/IDMyIDogMCk7XG4gICAgICAgIHlzLnB1c2goTWF0aC5hYnMoZHkpKTtcbiAgICAgIH1cbiAgICAgIGZsYWdzLnB1c2goZmxhZyk7XG4gICAgfVxuICB9XG4gIHJldHVybiB0YWJsZS51OCguLi5mbGFncywgLi4ueHMsIC4uLnlzKS5wYWQoNCk7XG59XG5cbmZ1bmN0aW9uIGNoZWNrc3VtKGJ5dGVzKSB7XG4gIGxldCBzdW0gPSAwO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGJ5dGVzLmxlbmd0aDsgaSArPSA0KSB7XG4gICAgc3VtID0gKHN1bSArICgoKGJ5dGVzW2ldIDw8IDI0KSB8ICgoYnl0ZXNbaSArIDFdID8/IDApIDw8IDE2KSB8XG4gICAgICAoKGJ5dGVzW2kgKyAyXSA/PyAwKSA8PCA4KSB8IChieXRlc1tpICsgM10gPz8gMCkpID4+PiAwKSkgPj4+IDA7XG4gIH1cbiAgcmV0dXJuIHN1bTtcbn1cblxuZnVuY3Rpb24gY21hcFRhYmxlKGNvdW50KSB7XG4gIC8vIGZvcm1hdCA0OiBBU0NJSSBhcyBvbmUgcnVuLCB0aGUgZWxsaXBzaXMsIGFuZCB0aGUgZW5kIGV2ZXJ5IHRhYmxlIGhhc1xuICBjb25zdCBzZWdtZW50cyA9IFtcbiAgICBbRklSU1QsIExBU1QsIDEgLSBGSVJTVF0sXG4gICAgW0VMTElQU0lTLCBFTExJUFNJUywgY291bnQgLSAxIC0gRUxMSVBTSVNdLFxuICAgIFsweGZmZmYsIDB4ZmZmZiwgMV0sXG4gIF07XG4gIGNvbnN0IG4gPSBzZWdtZW50cy5sZW5ndGg7XG4gIHJldHVybiBuZXcgVGFibGUoKVxuICAgIC51MTYoMCwgMSwgMywgMSkudTMyKDEyKVxuICAgIC51MTYoNCwgMTYgKyBuICogOCwgMCwgbiAqIDIsIDQsIDEsIG4gKiAyIC0gNClcbiAgICAudTE2KC4uLnNlZ21lbnRzLm1hcCgocykgPT4gc1sxXSksIDApXG4gICAgLnUxNiguLi5zZWdtZW50cy5tYXAoKHMpID0+IHNbMF0pKVxuICAgIC51MTYoLi4uc2VnbWVudHMubWFwKChzKSA9PiBzWzJdKSlcbiAgICAudTE2KC4uLnNlZ21lbnRzLm1hcCgoKSA9PiAwKSk7XG59XG5cbmZ1bmN0aW9uIG5hbWVUYWJsZSgpIHtcbiAgY29uc3QgbmFtZXMgPSBbWzEsIFwiSWNhcm9cIl0sIFsyLCBcIlJlZ3VsYXJcIl0sIFs0LCBcIkljYXJvXCJdLCBbNiwgXCJJY2Fyb1wiXV07XG4gIGNvbnN0IHRhYmxlID0gbmV3IFRhYmxlKCkudTE2KDAsIG5hbWVzLmxlbmd0aCwgNiArIG5hbWVzLmxlbmd0aCAqIDEyKTtcbiAgbGV0IGF0ID0gMDtcbiAgZm9yIChjb25zdCBbaWQsIHRleHRdIG9mIG5hbWVzKSB7XG4gICAgdGFibGUudTE2KDMsIDEsIDB4NDA5LCBpZCwgdGV4dC5sZW5ndGggKiAyLCBhdCk7XG4gICAgYXQgKz0gdGV4dC5sZW5ndGggKiAyO1xuICB9XG4gIGZvciAoY29uc3QgWywgdGV4dF0gb2YgbmFtZXMpIHtcbiAgICBmb3IgKGNvbnN0IGMgb2YgdGV4dCkgdGFibGUudTE2KGMuY2hhckNvZGVBdCgwKSk7XG4gIH1cbiAgcmV0dXJuIHRhYmxlO1xufVxuXG4vKiogVGhlIGZvbnQncyB0YWJsZXMsIGluIHRoZSBvcmRlciBvZiB0aGVpciBuYW1lcyAqL1xuZnVuY3Rpb24gdGFibGVzKGdseXBoVGV4dCkge1xuICBjb25zdCBzb3VyY2UgPSBHbHlwaHNfUGFyc2UoZ2x5cGhUZXh0KTtcbiAgY29uc3QgZG90ID0gc291cmNlLmdldCgweDJlKTtcbiAgY29uc3QgZG90cyA9IG5ldyBVaW50OEFycmF5KEdMWVBIX1NJWkUgKiBHTFlQSF9TSVpFKTtcbiAgY29uc3QgW2RvdExlZnQsIGRvdFdpZHRoXSA9IGluayhkb3QpO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IGRvdC5sZW5ndGg7IGkrKykge1xuICAgIGlmIChkb3RbaV0gIT09IDEpIGNvbnRpbnVlO1xuICAgIGZvciAobGV0IG4gPSAwOyBuIDwgMzsgbisrKSBkb3RzW2kgLSBkb3RMZWZ0ICsgbiAqIChkb3RXaWR0aCArIDEpXSA9IDE7XG4gIH1cbiAgY29uc3QgYml0bWFwcyA9IFtuZXcgVWludDhBcnJheShHTFlQSF9TSVpFICogR0xZUEhfU0laRSldOyAvLyAubm90ZGVmXG4gIGZvciAobGV0IGNvZGUgPSBGSVJTVDsgY29kZSA8PSBMQVNUOyBjb2RlKyspIGJpdG1hcHMucHVzaChzb3VyY2UuZ2V0KGNvZGUpKTtcbiAgYml0bWFwcy5wdXNoKGRvdHMpO1xuXG4gIGNvbnN0IGdseWYgPSBuZXcgVGFibGUoKTtcbiAgY29uc3QgbG9jYSA9IG5ldyBUYWJsZSgpLnUxNigwKTtcbiAgY29uc3QgaG10eCA9IG5ldyBUYWJsZSgpO1xuICBsZXQgcG9pbnRzID0gMDtcbiAgbGV0IGNvbnRvdXJzID0gMDtcbiAgbGV0IHdpZGVzdCA9IDA7XG4gIGZvciAoY29uc3QgYml0cyBvZiBiaXRtYXBzKSB7XG4gICAgY29uc3QgZm91bmQgPSBpbmsoYml0cyk7XG4gICAgY29uc3QgcmVjdHMgPSBmb3VuZCA9PT0gbnVsbCA/IFtdIDogcmVjdGFuZ2xlcyhiaXRzLCBmb3VuZFswXSk7XG4gICAgY29udG91cnMgPSBNYXRoLm1heChjb250b3VycywgcmVjdHMubGVuZ3RoKTtcbiAgICBwb2ludHMgPSBNYXRoLm1heChwb2ludHMsIHJlY3RzLmxlbmd0aCAqIDQpO1xuICAgIGNvbnN0IHdpZHRoID0gKGZvdW5kID09PSBudWxsID8gU1BBQ0UgOiBmb3VuZFsxXSArIDEpICogVU5JVDtcbiAgICB3aWRlc3QgPSBNYXRoLm1heCh3aWRlc3QsIHdpZHRoKTtcbiAgICBobXR4LnUxNih3aWR0aCwgMCk7XG4gICAgZ2x5Zi5ieXRlcy5wdXNoKC4uLm91dGxpbmUocmVjdHMpLmJ5dGVzKTtcbiAgICBsb2NhLnUxNihnbHlmLmJ5dGVzLmxlbmd0aCAvIDIpO1xuICB9XG5cbiAgY29uc3QgY291bnQgPSBiaXRtYXBzLmxlbmd0aDtcbiAgcmV0dXJuIFtcbiAgICBbXG4gICAgICBcIk9TLzJcIixcbiAgICAgIG5ldyBUYWJsZSgpXG4gICAgICAgIC51MTYoNCwgd2lkZXN0LCA0MDAsIDUsIDApXG4gICAgICAgIC51MTYoRU0gLyAyLCBFTSAvIDIsIDAsIFVOSVQsIEVNIC8gMiwgRU0gLyAyLCAwLCBFTSAvIDIpXG4gICAgICAgIC51MTYoVU5JVCwgRU0gLyAyLCAwKVxuICAgICAgICAudTgoMCwgMCwgMCwgMCwgMCwgMCwgMCwgMCwgMCwgMClcbiAgICAgICAgLnUzMigxLCAwLCAwLCAwKVxuICAgICAgICAudGV4dChcIklDQVJcIilcbiAgICAgICAgLnUxNigweDQwIHwgMHg4MCwgRklSU1QsIEVMTElQU0lTKVxuICAgICAgICAudTE2KEFTQ0VOVCwgLURFU0NFTlQsIDAsIEFTQ0VOVCwgREVTQ0VOVClcbiAgICAgICAgLnUzMigxLCAwKVxuICAgICAgICAudTE2KDUgKiBVTklULCA3ICogVU5JVCwgMCwgRklSU1QsIDEpLFxuICAgIF0sXG4gICAgW1wiY21hcFwiLCBjbWFwVGFibGUoY291bnQpXSxcbiAgICBbXCJnbHlmXCIsIGdseWZdLFxuICAgIFtcbiAgICAgIFwiaGVhZFwiLFxuICAgICAgbmV3IFRhYmxlKClcbiAgICAgICAgLnUzMigweDEwMDAwLCAweDEwMDAwLCAwLCAweDVmMGYzY2Y1KVxuICAgICAgICAudTE2KDB4YiwgRU0pLnUzMigwLCAwLCAwLCAwKVxuICAgICAgICAudTE2KDAsIC1ERVNDRU5ULCB3aWRlc3QsIEFTQ0VOVCwgMCwgR0xZUEhfU0laRSwgMiwgMCwgMCksXG4gICAgXSxcbiAgICBbXG4gICAgICBcImhoZWFcIixcbiAgICAgIG5ldyBUYWJsZSgpLnUzMigweDEwMDAwKVxuICAgICAgICAudTE2KEFTQ0VOVCwgLURFU0NFTlQsIDAsIHdpZGVzdCwgMCwgMCwgd2lkZXN0LCAxLCAwLCAwKVxuICAgICAgICAudTE2KDAsIDAsIDAsIDAsIDAsIGNvdW50KSxcbiAgICBdLFxuICAgIFtcImhtdHhcIiwgaG10eF0sXG4gICAgW1wibG9jYVwiLCBsb2NhXSxcbiAgICBbXG4gICAgICBcIm1heHBcIixcbiAgICAgIG5ldyBUYWJsZSgpLnUzMigweDEwMDAwKVxuICAgICAgICAudTE2KGNvdW50LCBwb2ludHMsIGNvbnRvdXJzLCAwLCAwLCAyLCAwLCAwLCAwLCAwLCAwLCAwLCAwLCAwKSxcbiAgICBdLFxuICAgIFtcIm5hbWVcIiwgbmFtZVRhYmxlKCldLFxuICAgIFtcInBvc3RcIiwgbmV3IFRhYmxlKCkudTMyKDB4MzAwMDAsIDApLnUxNigtVU5JVCwgVU5JVCkudTMyKDAsIDAsIDAsIDAsIDApXSxcbiAgXS5tYXAoKFt0YWcsIHRhYmxlXSkgPT4gKHtcbiAgICB0YWcsXG4gICAgbGVuZ3RoOiB0YWJsZS5ieXRlcy5sZW5ndGgsXG4gICAgYnl0ZXM6IG5ldyBVaW50OEFycmF5KHRhYmxlLnBhZCg0KS5ieXRlcyksXG4gIH0pKTtcbn1cblxuLyoqXG4gKiBUaGUgZm9udCBhcyBhIFdPRkYgZmlsZS4gZ2x5cGhUZXh0OiBzbWFsbC5nbHlwaHMnIHRleHQsIHdoaWNoIG5lZWRzIGV2ZXJ5XG4gKiBwcmludGFibGUgQVNDSUkgY2hhcmFjdGVyLlxuICovXG5leHBvcnQgZnVuY3Rpb24gV2ViRm9udF9CdWlsZChnbHlwaFRleHQpIHtcbiAgY29uc3QgbGlzdCA9IHRhYmxlcyhnbHlwaFRleHQpO1xuICBjb25zdCBuID0gbGlzdC5sZW5ndGg7XG5cbiAgLy8gdGhlIGNoZWNrc3VtIHRoYXQgaGVhZCBrZWVwcyBpcyBvZiB0aGUgd2hvbGUgZm9udCBhcyBhbiBPcGVuVHlwZSBmaWxlXG4gIGxldCBlbnRyeSA9IDE2O1xuICB3aGlsZSAoZW50cnkgKiAyIDw9IG4gKiAxNikgZW50cnkgKj0gMjtcbiAgY29uc3QgZGlyZWN0b3J5ID0gbmV3IFRhYmxlKCkudTMyKDB4MTAwMDApXG4gICAgLnUxNihuLCBlbnRyeSwgTWF0aC5jbHozMigxNikgLSBNYXRoLmNsejMyKGVudHJ5KSwgbiAqIDE2IC0gZW50cnkpO1xuICBsZXQgYXQgPSAxMiArIG4gKiAxNjtcbiAgZm9yIChjb25zdCB0IG9mIGxpc3QpIHtcbiAgICB0LnN1bSA9IGNoZWNrc3VtKHQuYnl0ZXMpO1xuICAgIGRpcmVjdG9yeS50ZXh0KHQudGFnKS51MzIodC5zdW0sIGF0LCB0Lmxlbmd0aCk7XG4gICAgYXQgKz0gdC5ieXRlcy5sZW5ndGg7XG4gIH1cbiAgY29uc3Qgb3BlblR5cGVTaXplID0gYXQ7XG4gIGNvbnN0IHdob2xlID0gbGlzdC5yZWR1Y2UoKHN1bSwgdCkgPT4gc3VtICsgdC5zdW0sIGNoZWNrc3VtKGRpcmVjdG9yeS5ieXRlcykpO1xuICBjb25zdCBoZWFkID0gbGlzdC5maW5kKCh0KSA9PiB0LnRhZyA9PT0gXCJoZWFkXCIpLmJ5dGVzO1xuICBuZXcgRGF0YVZpZXcoaGVhZC5idWZmZXIpLnNldFVpbnQzMig4LCAoMHhiMWIwYWZiYSAtIHdob2xlKSA+Pj4gMCk7XG5cbiAgY29uc3QgcGFja2VkID0gbGlzdC5tYXAoKHQpID0+IHtcbiAgICBjb25zdCByYXcgPSB0LmJ5dGVzLnN1YmFycmF5KDAsIHQubGVuZ3RoKTtcbiAgICBjb25zdCBzbWFsbCA9IERlZmxhdGVfWmxpYihyYXcpO1xuICAgIHJldHVybiBzbWFsbC5sZW5ndGggPCByYXcubGVuZ3RoID8gc21hbGwgOiByYXc7XG4gIH0pO1xuICBjb25zdCBvdXQgPSBuZXcgVGFibGUoKTtcbiAgY29uc3QgYm9keSA9IG5ldyBUYWJsZSgpO1xuICBjb25zdCBzdGFydCA9IDQ0ICsgbiAqIDIwO1xuICBsaXN0LmZvckVhY2goKHQsIGkpID0+IHtcbiAgICBvdXQudGV4dCh0LnRhZylcbiAgICAgIC51MzIoc3RhcnQgKyBib2R5LmJ5dGVzLmxlbmd0aCwgcGFja2VkW2ldLmxlbmd0aCwgdC5sZW5ndGgsIHQuc3VtKTtcbiAgICBmb3IgKGNvbnN0IGIgb2YgcGFja2VkW2ldKSBib2R5LmJ5dGVzLnB1c2goYik7XG4gICAgYm9keS5wYWQoNCk7XG4gIH0pO1xuICByZXR1cm4gbmV3IFVpbnQ4QXJyYXkoXG4gICAgbmV3IFRhYmxlKCkudGV4dChcIndPRkZcIikudTMyKDB4MTAwMDAsIHN0YXJ0ICsgYm9keS5ieXRlcy5sZW5ndGgpXG4gICAgICAudTE2KG4sIDApLnUzMihvcGVuVHlwZVNpemUpLnUxNigxLCAwKS51MzIoMCwgMCwgMCwgMCwgMCkuYnl0ZXNcbiAgICAgIC5jb25jYXQob3V0LmJ5dGVzLCBib2R5LmJ5dGVzKSxcbiAgKTtcbn1cbiIsIi8vIFRoZSBsYXVuY2hlcidzIGFydDogdGhlIGJhY2tkcm9wLCBhIHN0aWxsIG9mIHRoZSBiYXNlJ3Mgc3RhcnQgbWFwOyB0aGUgbWVudSdzXG4vLyBsZXR0ZXJzIGFzIGEgd2ViIGZvbnQ7IHRoZSBJY2FybyBtYXJrIGFzIHRoZSBwYWdlIGFuZCBhcHAgaWNvbnM7IGFuZCB0aGUgaU9TXG4vLyBsYXVuY2ggaW1hZ2VzLiBQbGFpbiBmaWxlcyBiZXNpZGUgdGhlIHBhZ2UsIG5vdCBpbiBhIHBhayAodGhlIGludHJvIGhhcyBubyBwYWsgcmVhZGVyKSwgYnVpbHQgaGVyZSBhbmQgbmV2ZXJcbi8vIGNvbW1pdHRlZDogdml0ZS5jb25maWcudHMgc2VydmVzIHRoZW0gaW4gZGV2ZWxvcG1lbnQgYW5kXG4vLyB0b29scy9jbGllbnQtYnVpbGQvYnVpbGQuanMgd3JpdGVzIHRoZW0gaW50byBkaXN0Ly4gUGxhaW4gSmF2YVNjcmlwdCB3aXRoIG5vXG4vLyBEZW5vIG9yIE5vZGUgQVBJLCBhbmQgb25seSArIC0gKiAvIGFuZCBjb21wYXJpc29ucyBvbiB0aGUgd2F5IHRvIGEgcGl4ZWwsIHNvXG4vLyB0aGUgYnl0ZXMgYXJlIHRoZSBzYW1lIG9uIGV2ZXJ5IHBsYXRmb3JtLlxuXG5pbXBvcnQgeyBCc3BfUGFyc2UsIEJzcF9WaWV3IH0gZnJvbSBcIi4vYnNwX3ZpZXcuanNcIjtcbmltcG9ydCB7IENvbG9ybWFwX0J1aWxkIH0gZnJvbSBcIi4vY29sb3JtYXAuanNcIjtcbmltcG9ydCB7IE1BUktfU1VOLCBNQVJLX1dJTkcsIE1BUktfV0lOR19SIH0gZnJvbSBcIi4vZ2Z4MmQuanNcIjtcbmltcG9ydCB7IFBuZ19FbmNvZGVJbmRleGVkIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xzL2Zvcm1hdHMvcG5nLmpzXCI7XG5pbXBvcnQgeyBpbkNpcmNsZSwgaW5Qb2x5Z29uIH0gZnJvbSBcIi4vcmFzdGVyLmpzXCI7XG5pbXBvcnQgeyBXZWJGb250X0J1aWxkIH0gZnJvbSBcIi4vd2ViZm9udC5qc1wiO1xuXG4vKiogVGhlIGZvbnQgb2YgdGhlIGxhdW5jaGVyIGFuZCB0aGUgR2FtZSBkYXRhIHBhZ2UgKGFwcHMvd2ViL3NyYy9wYWdlX3VpLnRzKSAqL1xuZXhwb3J0IGNvbnN0IFdFQl9GT05UID0gXCJzdGF0aWMvaWNhcm8ud29mZlwiO1xuXG4vKipcbiAqIFdoZXJlIHRoZSBiYWNrZHJvcCBpcyBzZWVuIGZyb206IHdoZXJlIFBsYXkgc3RhcnRzLCBsb29raW5nIGFzIHRoZSBwbGF5ZXIgZG9lc1xuICogKGFsb25nICt4KSwgYnV0IGxldmVsIHdpdGggdGhlIG1pZGRsZSBvZiB0aGUgZG9vciBhaGVhZCBhbmQgYSBsaXR0bGUgaGlnaGVyLlxuICovXG5jb25zdCBDQU1FUkEgPSB7XG4gIGV5ZTogWzM1MiwgMzIxLCA2MF0sXG4gIGZvcndhcmQ6IFsxLCAwLCAwXSxcbiAgcmlnaHQ6IFswLCAtMSwgMF0sXG4gIHVwOiBbMCwgMCwgMV0sXG59O1xuXG4vKipcbiAqIFRoZSB0d28gYmFja2Ryb3BzLCBvbmUgZm9yIGVhY2ggb3JpZW50YXRpb24sIHNvIHRoYXQgY292ZXIgY3JvcHMgbGl0dGxlOlxuICogZm9jYWwgaXMgdGhlIHZpZXcncyBmb2NhbCBsZW5ndGggaW4gcGl4ZWxzLlxuICovXG5leHBvcnQgY29uc3QgQkFDS0RST1BTID0ge1xuICBcInN0YXRpYy9iYWNrZHJvcC13aWRlLnBuZ1wiOiB7IHdpZHRoOiAzMjAsIGhlaWdodDogMjAwLCBmb2NhbDogMTYwIH0sXG4gIFwic3RhdGljL2JhY2tkcm9wLXRhbGwucG5nXCI6IHsgd2lkdGg6IDE5NSwgaGVpZ2h0OiA0MjIsIGZvY2FsOiAxOTAgfSxcbn07XG5cbi8qKlxuICogVGhlIGJhY2tkcm9wIGlzIGRpbW1lZCB0byB0aGlzIG11Y2ggb2YgdGhlIG1hcCdzIGNvbG91cnMsIGFuZCBubyBjb2xvdXIgaXNcbiAqIGJyaWdodGVyIHRoYW4gQkFDS0RST1BfQlJJR0hURVNULCBzbyB0aGUgbGF1bmNoZXIncyB0ZXh0IG9uIGl0IGtlZXBzIGEgY29udHJhc3RcbiAqIG9mIGF0IGxlYXN0IDQuNToxLlxuICovXG5jb25zdCBCQUNLRFJPUF9ESU0gPSAwLjM2O1xuY29uc3QgQkFDS0RST1BfQlJJR0hURVNUID0gNTg7XG5cbi8qKlxuICogVGhlIGljb25zOiB0aGUgcGl4ZWwgc2l6ZSwgYW5kIHRoZSBtYXJrJ3Mgc2NhbGUgYWJvdXQgdGhlIG1pZGRsZSAodGhlXG4gKiBtYXNrYWJsZSBvbmUgZml0cyB0aGUgc2FmZSB6b25lKS5cbiAqL1xuZXhwb3J0IGNvbnN0IElDT05TID0ge1xuICBcInN0YXRpYy9pY29uLnBuZ1wiOiB7IHNpemU6IDUxMiwgc2NhbGU6IDEgfSxcbiAgXCJzdGF0aWMvaWNvbi0xOTIucG5nXCI6IHsgc2l6ZTogMTkyLCBzY2FsZTogMSB9LFxuICBcInN0YXRpYy9pY29uLW1hc2thYmxlLTUxMi5wbmdcIjogeyBzaXplOiA1MTIsIHNjYWxlOiAwLjg1IH0sXG4gIFwic3RhdGljL2FwcGxlLXRvdWNoLWljb24ucG5nXCI6IHsgc2l6ZTogMTgwLCBzY2FsZTogMSB9LFxufTtcblxuLyoqXG4gKiBUaGUgc2NyZWVucyB0aGF0IGdldCBhbiBpT1MgbGF1bmNoIGltYWdlLCBwb3J0cmFpdCwgYXMgWyBDU1Mgd2lkdGgsIENTU1xuICogaGVpZ2h0LCBkZXZpY2UgcGl4ZWwgcmF0aW8gXS4gaU9TIHNob3dzIG9uZSBvbmx5IGlmIGl0IGhhcyBleGFjdGx5IHRoZVxuICogc2NyZWVuJ3Mgc2l6ZSwgc28gaW5kZXguaHRtbCBsaW5rcyBlYWNoIHNpemUgYW5kIG9yaWVudGF0aW9uLlxuICovXG5leHBvcnQgY29uc3QgU1BMQVNIX1NDUkVFTlMgPSBbXG4gIC8vIGlQaG9uZVxuICBbMzc1LCA2NjcsIDJdLFxuICBbNDE0LCA3MzYsIDNdLFxuICBbMzc1LCA4MTIsIDNdLFxuICBbNDE0LCA4OTYsIDJdLFxuICBbNDE0LCA4OTYsIDNdLFxuICBbMzkwLCA4NDQsIDNdLFxuICBbNDI4LCA5MjYsIDNdLFxuICBbMzkzLCA4NTIsIDNdLFxuICBbNDMwLCA5MzIsIDNdLFxuICBbNDAyLCA4NzQsIDNdLFxuICBbNDIwLCA5MTIsIDNdLFxuICBbNDQwLCA5NTYsIDNdLFxuICAvLyBpUGFkXG4gIFs3NDQsIDExMzMsIDJdLFxuICBbNzY4LCAxMDI0LCAyXSxcbiAgWzgxMCwgMTA4MCwgMl0sXG4gIFs4MjAsIDExODAsIDJdLFxuICBbODM0LCAxMTEyLCAyXSxcbiAgWzgzNCwgMTE5NCwgMl0sXG4gIFs4MzQsIDEyMTAsIDJdLFxuICBbMTAyNCwgMTM2NiwgMl0sXG4gIFsxMDMyLCAxMzc2LCAyXSxcbl07XG5cbi8qKiBUaGUgbWFyaydzIHNpemUgb24gYSBsYXVuY2ggaW1hZ2UsIG9mIHRoZSBzY3JlZW4ncyBzaG9ydCBzaWRlICovXG5jb25zdCBTUExBU0hfRlJBQ1RJT04gPSAwLjQ7XG5jb25zdCBTUExBU0hfTUFSS19NQVggPSA1MTI7XG5cbmNvbnN0IFNVTl9SR0IgPSBbMHhmMiwgMHhhNSwgMHgzMV07XG5jb25zdCBXSU5HX1JHQiA9IFsweGYzLCAweGVjLCAweGUwXTtcbi8qKiBTYW1wbGVzIGFsb25nIGVhY2ggc2lkZSBvZiBhIHBpeGVsLCB0byBzbW9vdGggdGhlIG1hcmsncyBlZGdlcyAqL1xuY29uc3QgU0FNUExFUyA9IDQ7XG5cbi8qKiBFYWNoIGxhdW5jaCBpbWFnZSdzIHBhdGgsIHNpemUgYW5kIGluZGV4Lmh0bWwgbWVkaWEgcXVlcnkgKi9cbmV4cG9ydCBmdW5jdGlvbiBMYXVuY2hlckFydF9TcGxhc2hlcygpIHtcbiAgY29uc3Qgb3V0ID0gW107XG4gIGZvciAoY29uc3QgW2Nzc1dpZHRoLCBjc3NIZWlnaHQsIHJhdGlvXSBvZiBTUExBU0hfU0NSRUVOUykge1xuICAgIGNvbnN0IHNob3J0ID0gY3NzV2lkdGggKiByYXRpbztcbiAgICBjb25zdCBsb25nID0gY3NzSGVpZ2h0ICogcmF0aW87XG4gICAgZm9yIChcbiAgICAgIGNvbnN0IFtvcmllbnRhdGlvbiwgd2lkdGgsIGhlaWdodF0gb2YgW1xuICAgICAgICBbXCJwb3J0cmFpdFwiLCBzaG9ydCwgbG9uZ10sXG4gICAgICAgIFtcImxhbmRzY2FwZVwiLCBsb25nLCBzaG9ydF0sXG4gICAgICBdXG4gICAgKSB7XG4gICAgICBvdXQucHVzaCh7XG4gICAgICAgIHBhdGg6IFwic3RhdGljL3NwbGFzaC9cIiArIHdpZHRoICsgXCJ4XCIgKyBoZWlnaHQgKyBcIi5wbmdcIixcbiAgICAgICAgd2lkdGg6IHdpZHRoLFxuICAgICAgICBoZWlnaHQ6IGhlaWdodCxcbiAgICAgICAgbWVkaWE6IFwiKGRldmljZS13aWR0aDogXCIgKyBjc3NXaWR0aCArIFwicHgpIGFuZCAoZGV2aWNlLWhlaWdodDogXCIgK1xuICAgICAgICAgIGNzc0hlaWdodCArIFwicHgpIGFuZCAoLXdlYmtpdC1kZXZpY2UtcGl4ZWwtcmF0aW86IFwiICsgcmF0aW8gK1xuICAgICAgICAgIFwiKSBhbmQgKG9yaWVudGF0aW9uOiBcIiArIG9yaWVudGF0aW9uICsgXCIpXCIsXG4gICAgICB9KTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cblxuLyoqIEV2ZXJ5IGZpbGUgTGF1bmNoZXJBcnRfQnVpbGQgbWFrZXMsIGJ5IGl0cyBwYXRoIGZyb20gdGhlIHBhZ2UgKi9cbmV4cG9ydCBmdW5jdGlvbiBMYXVuY2hlckFydF9QYXRocygpIHtcbiAgcmV0dXJuIFtcbiAgICAuLi5PYmplY3Qua2V5cyhCQUNLRFJPUFMpLFxuICAgIFdFQl9GT05ULFxuICAgIC4uLk9iamVjdC5rZXlzKElDT05TKSxcbiAgICAuLi5MYXVuY2hlckFydF9TcGxhc2hlcygpLm1hcCgocykgPT4gcy5wYXRoKSxcbiAgXTtcbn1cblxuLyoqIFRoZSBiYWNrZHJvcCdzIHBpeGVscyBhcyBwYWxldHRlIGluZGljZXM6IHRoZSBzdGFydCBtYXAgdGhyb3VnaCB0aGUgY29sb3JtYXAgKi9cbmZ1bmN0aW9uIGJhY2tkcm9wUGl4ZWxzKHNvdXJjZXMsIHZpZXcpIHtcbiAgcmV0dXJuIEJzcF9WaWV3KFxuICAgIEJzcF9QYXJzZShzb3VyY2VzLmdldChcIm1hcHMvc3RhcnQuYnNwXCIpKSxcbiAgICBDb2xvcm1hcF9CdWlsZChzb3VyY2VzLmdldChcImdmeC9wYWxldHRlLmxtcFwiKSksXG4gICAgeyAuLi52aWV3LCAuLi5DQU1FUkEgfSxcbiAgKTtcbn1cblxuLyoqXG4gKiBQaXhlbHMgYXMgcGFsZXR0ZSBpbmRpY2VzIHdpdGggdGhlaXIgb3duIHNtYWxsIHBhbGV0dGU6IGNvbG9yT2YoaW5kZXgpIGdpdmVzXG4gKiBbIHIsIGcsIGIgXSBmb3IgZWFjaCB2YWx1ZSB0aGF0IHBpeGVscyBob2xkcy5cbiAqL1xuZnVuY3Rpb24gZW5jb2RlKHdpZHRoLCBoZWlnaHQsIHBpeGVscywgY29sb3JPZikge1xuICBjb25zdCBpbmRleCA9IG5ldyBNYXAoKTtcbiAgY29uc3Qgb3V0ID0gbmV3IFVpbnQ4QXJyYXkocGl4ZWxzLmxlbmd0aCk7XG4gIGNvbnN0IHJnYiA9IFtdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IHBpeGVscy5sZW5ndGg7IGkrKykge1xuICAgIGxldCBuID0gaW5kZXguZ2V0KHBpeGVsc1tpXSk7XG4gICAgaWYgKG4gPT09IHVuZGVmaW5lZCkge1xuICAgICAgbiA9IGluZGV4LnNpemU7XG4gICAgICBpbmRleC5zZXQocGl4ZWxzW2ldLCBuKTtcbiAgICAgIHJnYi5wdXNoKC4uLmNvbG9yT2YocGl4ZWxzW2ldKSk7XG4gICAgfVxuICAgIG91dFtpXSA9IG47XG4gIH1cbiAgcmV0dXJuIFBuZ19FbmNvZGVJbmRleGVkKHdpZHRoLCBoZWlnaHQsIG91dCwgbmV3IFVpbnQ4QXJyYXkocmdiKSk7XG59XG5cbmZ1bmN0aW9uIGJhY2tkcm9wKHNvdXJjZXMsIHZpZXcpIHtcbiAgY29uc3QgcGFsZXR0ZSA9IHNvdXJjZXMuZ2V0KFwiZ2Z4L3BhbGV0dGUubG1wXCIpO1xuICByZXR1cm4gZW5jb2RlKHZpZXcud2lkdGgsIHZpZXcuaGVpZ2h0LCBiYWNrZHJvcFBpeGVscyhzb3VyY2VzLCB2aWV3KSwgKGMpID0+IHtcbiAgICBjb25zdCByZ2IgPSBbMCwgMSwgMl0ubWFwKChrKSA9PiBwYWxldHRlW2MgKiAzICsga10gKiBCQUNLRFJPUF9ESU0pO1xuICAgIGNvbnN0IGJyaWdodG5lc3MgPSAoMiAqIHJnYlswXSArIDUgKiByZ2JbMV0gKyByZ2JbMl0pIC8gODtcbiAgICBjb25zdCBkaW0gPSBNYXRoLm1pbigxLCBCQUNLRFJPUF9CUklHSFRFU1QgLyBNYXRoLm1heCgxLCBicmlnaHRuZXNzKSk7XG4gICAgcmV0dXJuIHJnYi5tYXAoKHYpID0+IE1hdGguZmxvb3IodiAqIGRpbSkpO1xuICB9KTtcbn1cblxuLy8gQSBwaXhlbCBvZiB0aGUgbWFyazogaG93IG1hbnkgb2YgaXRzIHNhbXBsZXMgdGhlIHN1biBjb3ZlcnMsIGFuZCBob3cgbWFueVxuLy8gdGhlIHdpbmdzLCBhcyBzdW4gKiAzMiArIHdpbmcgKDAgaXMgdGhlIGJsYWNrIGJlaGluZCB0aGVtKVxuZnVuY3Rpb24gbWFya1BpeGVscyhzaXplLCBzY2FsZSkge1xuICBjb25zdCBvdXQgPSBuZXcgVWludDE2QXJyYXkoc2l6ZSAqIHNpemUpO1xuICBjb25zdCBzdGVwcyA9IHNpemUgKiBTQU1QTEVTO1xuICBmb3IgKGxldCB5ID0gMDsgeSA8IHN0ZXBzOyB5KyspIHtcbiAgICBjb25zdCBteSA9IDI1NiArICgoeSArIDAuNSkgKiA1MTIgLyBzdGVwcyAtIDI1NikgLyBzY2FsZTtcbiAgICBmb3IgKGxldCB4ID0gMDsgeCA8IHN0ZXBzOyB4KyspIHtcbiAgICAgIGNvbnN0IG14ID0gMjU2ICsgKCh4ICsgMC41KSAqIDUxMiAvIHN0ZXBzIC0gMjU2KSAvIHNjYWxlO1xuICAgICAgbGV0IGFkZCA9IDA7XG4gICAgICBpZiAoaW5Qb2x5Z29uKG14LCBteSwgTUFSS19XSU5HKSB8fCBpblBvbHlnb24obXgsIG15LCBNQVJLX1dJTkdfUikpIHtcbiAgICAgICAgYWRkID0gMTtcbiAgICAgIH0gZWxzZSBpZiAoaW5DaXJjbGUobXgsIG15LCAuLi5NQVJLX1NVTikpIHtcbiAgICAgICAgYWRkID0gMzI7XG4gICAgICB9XG4gICAgICBpZiAoYWRkICE9PSAwKSB7XG4gICAgICAgIG91dFsoKHkgLyBTQU1QTEVTKSB8IDApICogc2l6ZSArICgoeCAvIFNBTVBMRVMpIHwgMCldICs9IGFkZDtcbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cblxuZnVuY3Rpb24gbWFya0NvbG9yKHZhbHVlKSB7XG4gIGNvbnN0IHN1biA9IHZhbHVlID4+IDU7XG4gIGNvbnN0IHdpbmcgPSB2YWx1ZSAmIDMxO1xuICByZXR1cm4gWzAsIDEsIDJdLm1hcCgoaykgPT5cbiAgICBNYXRoLmZsb29yKFxuICAgICAgKHN1biAqIFNVTl9SR0Jba10gKyB3aW5nICogV0lOR19SR0Jba10pIC8gKFNBTVBMRVMgKiBTQU1QTEVTKSArIDAuNSxcbiAgICApXG4gICk7XG59XG5cbi8vIG1hcms6IG1hcmtQaXhlbHMnIHJlc3VsdCwgY2VudHJlZCBvbiBibGFja1xuZnVuY3Rpb24gY2VudHJlZCh3aWR0aCwgaGVpZ2h0LCBtYXJrLCBzaXplKSB7XG4gIGNvbnN0IHBpeGVscyA9IG5ldyBVaW50MTZBcnJheSh3aWR0aCAqIGhlaWdodCk7XG4gIGNvbnN0IGxlZnQgPSAod2lkdGggLSBzaXplKSA+PiAxO1xuICBjb25zdCB0b3AgPSAoaGVpZ2h0IC0gc2l6ZSkgPj4gMTtcbiAgZm9yIChsZXQgeSA9IDA7IHkgPCBzaXplOyB5KyspIHtcbiAgICBwaXhlbHMuc2V0KFxuICAgICAgbWFyay5zdWJhcnJheSh5ICogc2l6ZSwgKHkgKyAxKSAqIHNpemUpLFxuICAgICAgKHRvcCArIHkpICogd2lkdGggKyBsZWZ0LFxuICAgICk7XG4gIH1cbiAgcmV0dXJuIGVuY29kZSh3aWR0aCwgaGVpZ2h0LCBwaXhlbHMsIG1hcmtDb2xvcik7XG59XG5cbi8vIHRoZSBsYXVuY2ggaW1hZ2VzIHNoYXJlIGEgZmV3IG1hcmsgc2l6ZXNcbmNvbnN0IHNwbGFzaE1hcmtzID0gbmV3IE1hcCgpO1xuXG4vKipcbiAqIFRoZSBmaWxlIGF0IHBhdGgsIG9uZSBvZiBMYXVuY2hlckFydF9QYXRoczogYSBQTkcsIG9yIHRoZSBmb250LiBzb3VyY2VzOlxuICogY29udGVudC9iYXNlLyBhcyBCYXNlX1JlYWRTb3VyY2VzIHJlYWRzIGl0ICh0aGUgYmFja2Ryb3AncyBwYWxldHRlIGFuZCBtYXAsIGFuZFxuICogdGhlIGZvbnQncyBsZXR0ZXJzKS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIExhdW5jaGVyQXJ0X0J1aWxkKHBhdGgsIHNvdXJjZXMpIHtcbiAgaWYgKE9iamVjdC5oYXNPd24oQkFDS0RST1BTLCBwYXRoKSkge1xuICAgIHJldHVybiBiYWNrZHJvcChzb3VyY2VzLCBCQUNLRFJPUFNbcGF0aF0pO1xuICB9XG4gIGlmIChwYXRoID09PSBXRUJfRk9OVCkge1xuICAgIHJldHVybiBXZWJGb250X0J1aWxkKFxuICAgICAgbmV3IFRleHREZWNvZGVyKCkuZGVjb2RlKHNvdXJjZXMuZ2V0KFwiZm9udHMvc21hbGwuZ2x5cGhzXCIpKSxcbiAgICApO1xuICB9XG4gIGlmIChPYmplY3QuaGFzT3duKElDT05TLCBwYXRoKSkge1xuICAgIGNvbnN0IHsgc2l6ZSwgc2NhbGUgfSA9IElDT05TW3BhdGhdO1xuICAgIHJldHVybiBlbmNvZGUoc2l6ZSwgc2l6ZSwgbWFya1BpeGVscyhzaXplLCBzY2FsZSksIG1hcmtDb2xvcik7XG4gIH1cbiAgY29uc3Qgc3BsYXNoID0gTGF1bmNoZXJBcnRfU3BsYXNoZXMoKS5maW5kKChzKSA9PiBzLnBhdGggPT09IHBhdGgpO1xuICBpZiAoc3BsYXNoID09PSB1bmRlZmluZWQpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJMYXVuY2hlckFydF9CdWlsZDogbm8gYXJ0IGNhbGxlZCBcIiArIHBhdGgpO1xuICB9XG4gIGNvbnN0IHNob3J0ID0gTWF0aC5taW4oc3BsYXNoLndpZHRoLCBzcGxhc2guaGVpZ2h0KTtcbiAgY29uc3Qgc2l6ZSA9IE1hdGgubWluKFxuICAgIFNQTEFTSF9NQVJLX01BWCxcbiAgICBNYXRoLmZsb29yKHNob3J0ICogU1BMQVNIX0ZSQUNUSU9OICsgMC41KSxcbiAgKTtcbiAgbGV0IG1hcmsgPSBzcGxhc2hNYXJrcy5nZXQoc2l6ZSk7XG4gIGlmIChtYXJrID09PSB1bmRlZmluZWQpIHtcbiAgICBtYXJrID0gbWFya1BpeGVscyhzaXplLCAxKTtcbiAgICBzcGxhc2hNYXJrcy5zZXQoc2l6ZSwgbWFyayk7XG4gIH1cbiAgcmV0dXJuIGNlbnRyZWQoc3BsYXNoLndpZHRoLCBzcGxhc2guaGVpZ2h0LCBtYXJrLCBzaXplKTtcbn1cbiIsIi8vIE9yaWdpbjogSWNhcm9cblxuLyoqXG4gKiBXaGVyZSB0aGUgZW5naW5lJ3Mgc291cmNlIGNvZGUgaXMsIHdoaWNoIHRoZSBHUEwgYXNrcyB3aG9ldmVyIHNlcnZlcyB0aGVcbiAqIGdhbWUgdG8gc2F5LiBBIGZvcmsgd2l0aCBhIGNoYW5nZWQgZW5naW5lIG5hbWVzIGl0cyBvd24gcmVwb3NpdG9yeS5cbiAqL1xuZXhwb3J0IGNvbnN0IElDQVJPX1NPVVJDRV9VUkwgPSBcImh0dHBzOi8vZ2l0aHViLmNvbS9waHVnaGVzbWNyL2ljYXJvLWVuZ2luZVwiO1xuIiwiLy8gT3JpZ2luOiBJY2Fyb1xuLy8gVGhlIGVuZ2luZSdzIGhhbGYgb2YgYSBnYW1lJ3MgaWNhcm8uanNvbiAoZG9jcy9kZXNpZ24vc2hpcHBpbmctYS1nYW1lLm1kKTpcbi8vIHdoYXQgdGhlIGVuZ2luZSB0YWtlcyBmcm9tIHRoZSBmaWxlIHRoZSBidWlsZCBwdXRzIGluIHRoZSBnYW1lJ3MgbGFzdCBwYWsuXG4vLyBUaGUgdmFsdWVzIGFyZSB1bnRydXN0ZWQ6IGVhY2ggaXMgY2hlY2tlZCBoZXJlLCBhbmQgYSBiYWQgb25lIGlzIGxlZnQgb3V0LFxuLy8gd2hhdGV2ZXIgZWxzZSB0aGUgZmlsZSBob2xkcy4gVGhlIGJ1aWxkIGNoZWNrcyB0aGUgd2hvbGUgZmlsZVxuLy8gKHRvb2xzL2NsaWVudC1idWlsZC9nYW1lX3NldHRpbmdzLmpzKS4gVGhlIHBhZ2UncyBoYWxmLCBpdHMgbmFtZSBhbmQgbG9iYnksXG4vLyBuZXZlciBjb21lcyBmcm9tIGEgcGFrIChwYWdlX3NldHRpbmdzLnRzKS4gUHVyZTsgcmVhZCB0aHJvdWdoXG4vLyBzcmMvZnMvZ2FtZV9zZXR0aW5ncy50cy5cblxuLyoqIFRoZSBzZXR0aW5ncyBmaWxlJ3MgbmFtZS4gKi9cbmV4cG9ydCBjb25zdCBHQU1FX1NFVFRJTkdTX0ZJTEUgPSBcImljYXJvLmpzb25cIjtcblxuLyoqXG4gKiBXaGV0aGVyIHZhbHVlIGNhbiBiZSBhIGZpcnN0IG1hcDogd2hhdCBgbWFwYCB0YWtlcyBhbmQgYSBsb2JieSBhY2NlcHRzIGZvciBhXG4gKiByb29tIChnYW1lcy9zaGFyZWQvcm9vbV9jb25maWcudHMgUm9vbV9TYW5pdGl6ZU1hcE5hbWUpLlxuICovXG5leHBvcnQgZnVuY3Rpb24gZ2FtZVNldHRpbmdzSXNNYXBOYW1lKHZhbHVlOiB1bmtub3duKTogdmFsdWUgaXMgc3RyaW5nIHtcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gXCJzdHJpbmdcIiAmJiAvXltBLVphLXowLTlfXXsxLDMyfSQvLnRlc3QodmFsdWUpO1xufVxuXG4vKiogVGhlIGVuZ2luZSdzIHBsYXllciBsaW1pdCAoTUFYX1NFUlZFUl9DTElFTlRTKS4gKi9cbmV4cG9ydCBjb25zdCBHQU1FX1NFVFRJTkdTX01BWF9QTEFZRVJTID0gMTY7XG5leHBvcnQgY29uc3QgR0FNRV9TRVRUSU5HU19ST09NX1RZUEVTID0gW1wiY29vcFwiLCBcImRlYXRobWF0Y2hcIl0gYXMgY29uc3Q7XG4vKiogVGhlIHJvb20gbWVudSdzIHJvd3MgYSBnYW1lIGNhbiBsZWF2ZSBvdXQsIGJ5IHRoZWlyIGN2YXJzJyBuYW1lcy4gKi9cbmV4cG9ydCBjb25zdCBHQU1FX1NFVFRJTkdTX1JPT01fUk9XUyA9IFtcbiAgXCJ0ZWFtcGxheVwiLFxuICBcImZyYWdsaW1pdFwiLFxuICBcInRpbWVsaW1pdFwiLFxuXSBhcyBjb25zdDtcblxuLyoqIFRoZSBtb3N0IHRvdWNoIGJ1dHRvbnMgYSBnYW1lIGFkZHM6IGFzIG1hbnkgYXMgYSBwbGF5ZXIncyBvd24gbGF5b3V0IG1heS4gKi9cbmV4cG9ydCBjb25zdCBHQU1FX1NFVFRJTkdTX1RPVUNIX0JVVFRPTlMgPSA4O1xuLyoqIFRoZSBsb25nZXN0IHRvdWNoIGJ1dHRvbiBsYWJlbDogYSBjdXN0b20gYnV0dG9uJ3MgKHRvdWNoX2xheW91dC50cykuICovXG5leHBvcnQgY29uc3QgR0FNRV9TRVRUSU5HU19UT1VDSF9MQUJFTCA9IDY7XG4vKiogVGhlIGhpZ2hlc3QgaW1wdWxzZSBhIGJ1dHRvbiBzZW5kczogdGhlIGltcHVsc2UgYnl0ZSBvZiBhIG1vdmUuICovXG5leHBvcnQgY29uc3QgR0FNRV9TRVRUSU5HU19JTVBVTFNFX01BWCA9IDI1NTtcbi8qKiBUaGUgaGlnaGVzdCBjbGllbnQgc3RhdCBhIGJ1dHRvbiBjYW4gZm9sbG93IChNQVhfQ0xfU1RBVFMgLSAxKS4gKi9cbmV4cG9ydCBjb25zdCBHQU1FX1NFVFRJTkdTX1NUQVRfTUFYID0gMjU1O1xuXG4vKiogQSB0b3VjaCBidXR0b24gb2YgdGhlIGdhbWUnczogaXRzIGxhYmVsLCBhbmQgdGhlIGltcHVsc2UgYSB0YXAgc2VuZHMuICovXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVUb3VjaEJ1dHRvbiB7XG4gIGxhYmVsOiBzdHJpbmc7XG4gIGltcHVsc2U6IG51bWJlcjtcbiAgLyoqIHNob3duIG9ubHkgd2hpbGUgdGhpcyBjbGllbnQgc3RhdCBpcyBub256ZXJvOyBudWxsOiBhbHdheXMgKi9cbiAgc3RhdDogbnVtYmVyIHwgbnVsbDtcbn1cblxuZXhwb3J0IHR5cGUgR2FtZVJvb21UeXBlID0gKHR5cGVvZiBHQU1FX1NFVFRJTkdTX1JPT01fVFlQRVMpW251bWJlcl07XG5leHBvcnQgdHlwZSBHYW1lUm9vbVJvdyA9ICh0eXBlb2YgR0FNRV9TRVRUSU5HU19ST09NX1JPV1MpW251bWJlcl07XG5cbi8qKiBXaGF0IHRoZSBlbmdpbmUgdGFrZXMgZnJvbSBpY2Fyby5qc29uOyBudWxsIHdoZXJlIHRoZSBmaWxlIGdpdmVzIG5vdGhpbmcuICovXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVTZXR0aW5ncyB7XG4gIGZpcnN0TWFwOiBzdHJpbmcgfCBudWxsO1xuICAvKiogYSByb29tJ3MgbW9zdCBwbGF5ZXJzOiB0aGUgbWVudSdzIGZpcnN0IGNob2ljZSwgYW5kIGl0cyBsaW1pdCAqL1xuICBwbGF5ZXJzOiB7IGRlZmF1bHQ6IG51bWJlciB8IG51bGw7IG1heDogbnVtYmVyIHwgbnVsbCB9O1xuICAvKiogYSByb29tJ3MgZmlyc3QgZ2FtZSB0eXBlLCBhbmQgdGhlIG1lbnUgcm93cyBpdCBsZWF2ZXMgb3V0ICovXG4gIHJvb21zOiB7IHR5cGU6IEdhbWVSb29tVHlwZSB8IG51bGw7IGhpZGU6IHJlYWRvbmx5IEdhbWVSb29tUm93W10gfTtcbiAgLyoqIHRoZSBnYW1lJ3MgdG91Y2ggYnV0dG9ucywgaW4gb3JkZXI7IHRoZSBiYWQgb25lcyBsZWZ0IG91dCAqL1xuICB0b3VjaDogcmVhZG9ubHkgR2FtZVRvdWNoQnV0dG9uW107XG59XG5cbmNvbnN0IHJlY29yZCA9ICh2YWx1ZTogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+XG4gIHZhbHVlICE9PSBudWxsICYmIHR5cGVvZiB2YWx1ZSA9PT0gXCJvYmplY3RcIiA/XG4gICAgdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gOlxuICAgIHt9O1xuXG5jb25zdCBwbGF5ZXJDb3VudCA9ICh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwgPT5cbiAgdHlwZW9mIHZhbHVlID09PSBcIm51bWJlclwiICYmIE51bWJlci5pc0ludGVnZXIodmFsdWUpICYmIHZhbHVlID49IDEgJiZcbiAgICB2YWx1ZSA8PSBHQU1FX1NFVFRJTkdTX01BWF9QTEFZRVJTID9cbiAgICB2YWx1ZSA6XG4gICAgbnVsbDtcblxuY29uc3Qgd2hvbGUgPSAodmFsdWU6IHVua25vd24sIGxvOiBudW1iZXIsIGhpOiBudW1iZXIpOiBudW1iZXIgfCBudWxsID0+XG4gIHR5cGVvZiB2YWx1ZSA9PT0gXCJudW1iZXJcIiAmJiBOdW1iZXIuaXNJbnRlZ2VyKHZhbHVlKSAmJiB2YWx1ZSA+PSBsbyAmJlxuICAgIHZhbHVlIDw9IGhpID9cbiAgICB2YWx1ZSA6XG4gICAgbnVsbDtcblxuLyoqXG4gKiBXaGV0aGVyIHZhbHVlIGlzIGEgdG91Y2ggYnV0dG9uJ3MgbGFiZWw6IG9uZSBsaW5lIG9mIHRleHQsIG5vdCBibGFuaywgYXRcbiAqIG1vc3QgR0FNRV9TRVRUSU5HU19UT1VDSF9MQUJFTCBjaGFyYWN0ZXJzICh0aGUgYnVpbGQncyBjaGVjayB0b28pLlxuICovXG5leHBvcnQgZnVuY3Rpb24gZ2FtZVNldHRpbmdzSXNUb3VjaExhYmVsKHZhbHVlOiB1bmtub3duKTogdmFsdWUgaXMgc3RyaW5nIHtcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gXCJzdHJpbmdcIiAmJiB2YWx1ZS50cmltKCkgIT09IFwiXCIgJiZcbiAgICBbLi4udmFsdWVdLmxlbmd0aCA8PSBHQU1FX1NFVFRJTkdTX1RPVUNIX0xBQkVMICYmXG4gICAgLy8gZGVuby1saW50LWlnbm9yZSBuby1jb250cm9sLXJlZ2V4XG4gICAgL1tcXHgwMC1cXHgxZlxceDdmXS8udGVzdCh2YWx1ZSkgPT09IGZhbHNlO1xufVxuXG4vKiogQSB0b3VjaCBidXR0b24gb2YgdGhlIGZpbGUncywgb3IgbnVsbCBpZiBhbnkgb2YgaXQgaXMgYmFkLiAqL1xuZnVuY3Rpb24gdG91Y2hCdXR0b24odmFsdWU6IHVua25vd24pOiBHYW1lVG91Y2hCdXR0b24gfCBudWxsIHtcbiAgY29uc3QgYnV0dG9uID0gcmVjb3JkKHZhbHVlKTtcbiAgY29uc3QgaW1wdWxzZSA9IHdob2xlKGJ1dHRvbi5pbXB1bHNlLCAxLCBHQU1FX1NFVFRJTkdTX0lNUFVMU0VfTUFYKTtcbiAgY29uc3Qgc3RhdCA9IGJ1dHRvbi5zdGF0ID09PSB1bmRlZmluZWQgP1xuICAgIG51bGwgOlxuICAgIHdob2xlKGJ1dHRvbi5zdGF0LCAwLCBHQU1FX1NFVFRJTkdTX1NUQVRfTUFYKTtcbiAgaWYgKFxuICAgIGdhbWVTZXR0aW5nc0lzVG91Y2hMYWJlbChidXR0b24ubGFiZWwpID09PSBmYWxzZSB8fCBpbXB1bHNlID09PSBudWxsIHx8XG4gICAgKGJ1dHRvbi5zdGF0ICE9PSB1bmRlZmluZWQgJiYgc3RhdCA9PT0gbnVsbClcbiAgKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbiAgcmV0dXJuIHsgbGFiZWw6IGJ1dHRvbi5sYWJlbCwgaW1wdWxzZSwgc3RhdCB9O1xufVxuXG4vKiogVGhlIHNldHRpbmdzIGluIHRleHQsIGFuIGljYXJvLmpzb24ncyBjb250ZW50cyAobnVsbDogdGhlcmUgaXMgbm9uZSkuICovXG5leHBvcnQgZnVuY3Rpb24gZ2FtZVNldHRpbmdzUGFyc2UodGV4dDogc3RyaW5nIHwgbnVsbCk6IEdhbWVTZXR0aW5ncyB7XG4gIGxldCBwYXJzZWQ6IHVua25vd24gPSBudWxsO1xuICBpZiAodGV4dCAhPT0gbnVsbCkge1xuICAgIHRyeSB7XG4gICAgICBwYXJzZWQgPSBKU09OLnBhcnNlKHRleHQpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gYXMgbm8gZmlsZVxuICAgIH1cbiAgfVxuICBjb25zdCBmaWxlID0gcmVjb3JkKHBhcnNlZCk7XG4gIGNvbnN0IHBsYXllcnMgPSByZWNvcmQoZmlsZS5wbGF5ZXJzKTtcbiAgY29uc3QgbWF4ID0gcGxheWVyQ291bnQocGxheWVycy5tYXgpO1xuICBjb25zdCBmaXJzdCA9IHBsYXllckNvdW50KHBsYXllcnMuZGVmYXVsdCk7XG4gIGNvbnN0IHJvb21zID0gcmVjb3JkKGZpbGUucm9vbXMpO1xuICBjb25zdCBoaWRlID0gQXJyYXkuaXNBcnJheShyb29tcy5oaWRlKSA/IHJvb21zLmhpZGUgOiBbXTtcbiAgcmV0dXJuIHtcbiAgICBmaXJzdE1hcDogZ2FtZVNldHRpbmdzSXNNYXBOYW1lKGZpbGUuZmlyc3RNYXApID8gZmlsZS5maXJzdE1hcCA6IG51bGwsXG4gICAgcGxheWVyczoge1xuICAgICAgZGVmYXVsdDogZmlyc3QgIT09IG51bGwgJiYgbWF4ICE9PSBudWxsID8gTWF0aC5taW4oZmlyc3QsIG1heCkgOiBmaXJzdCxcbiAgICAgIG1heCxcbiAgICB9LFxuICAgIHJvb21zOiB7XG4gICAgICB0eXBlOiBHQU1FX1NFVFRJTkdTX1JPT01fVFlQRVMuZmluZCgodHlwZSkgPT4gdHlwZSA9PT0gcm9vbXMudHlwZSkgPz9cbiAgICAgICAgbnVsbCxcbiAgICAgIGhpZGU6IEdBTUVfU0VUVElOR1NfUk9PTV9ST1dTLmZpbHRlcigocm93KSA9PiBoaWRlLmluY2x1ZGVzKHJvdykpLFxuICAgIH0sXG4gICAgdG91Y2g6IChBcnJheS5pc0FycmF5KGZpbGUudG91Y2gpID8gZmlsZS50b3VjaCA6IFtdKVxuICAgICAgLnNsaWNlKDAsIEdBTUVfU0VUVElOR1NfVE9VQ0hfQlVUVE9OUylcbiAgICAgIC5tYXAodG91Y2hCdXR0b24pXG4gICAgICAuZmlsdGVyKChidXR0b24pID0+IGJ1dHRvbiAhPT0gbnVsbCksXG4gIH07XG59XG4iLCIvLyBPcmlnaW46IEljYXJvXG4vLyBXaGF0IGEgcGFnZSBidWlsdCBmb3IgYSBnYW1lIHNheXMgb2YgaXRzZWxmIGluIGl0cyA8bWV0YT4gdGFncywgd2hpY2hcbi8vIHRvb2xzL2NsaWVudC1idWlsZC8gd3JpdGVzIChqb2luLmpzLCBhbmQgZ2FtZV9zZXR0aW5ncy5qcyBmcm9tIHRoZSBnYW1lJ3Ncbi8vIGljYXJvLmpzb24pLiBUaGVzZSBjb21lIGZyb20gdGhlIHBhZ2UgYWxvbmUsIG5ldmVyIGEgcGFrOiBhIHBhayBhIHBsYXllciBvciBhIGxpbmsgYWRkcyBtdXN0XG4vLyBub3QgbmFtZSB0aGUgc2l0ZSwgbm9yIGNob29zZSBhIGxvYmJ5IHRoYXQgaXMgdXNlZCB3aXRob3V0IGFza2luZy5cblxuLyoqIFRoZSA8bWV0YSBuYW1lPiBvZiB0aGUgZ2FtZSBkaXJlY3RvcnkgdGhlIHBhZ2Ugc3RhcnRzIChqb2luLmpzKS4gKi9cbmV4cG9ydCBjb25zdCBQQUdFX0dBTUVfTUVUQSA9IFwiaWNhcm8tZ2FtZVwiO1xuXG4vKiogVGhlIDxtZXRhIG5hbWU+IG9mIHRoZSBnYW1lJ3MgbmFtZS4gKi9cbmV4cG9ydCBjb25zdCBQQUdFX05BTUVfTUVUQSA9IFwiaWNhcm8tbmFtZVwiO1xuXG4vKiogVGhlIDxtZXRhIG5hbWU+IG9mIHRoZSBnYW1lJ3Mgb3duIGxvYmJ5LCBhIHdzczogYWRkcmVzcy4gKi9cbmV4cG9ydCBjb25zdCBQQUdFX0xPQkJZX01FVEEgPSBcImljYXJvLWxvYmJ5XCI7XG5cbi8qKlxuICogVGhlIDxtZXRhIG5hbWU+IG9mIGEgcGFnZSBwYWNrYWdlZCBmb3IgaXRjaC5pbyAodG9vbHMvY2xpZW50LWJ1aWxkL2l0Y2guanMpLFxuICogaG9sZGluZyB0aGUgYWRkcmVzcyBvZiB0aGUgZ2FtZSdzIGl0Y2ggcGFnZSwgaWNhcm8uanNvbidzIHVybC4gSXQgaGFzIG5vXG4gKiBzZXJ2aWNlIHdvcmtlciwgYW5kIGl0Y2gncyBnYW1lcyBzaGFyZSBvbmUgb3JpZ2luLlxuICovXG5leHBvcnQgY29uc3QgUEFHRV9JVENIX01FVEEgPSBcImljYXJvLWl0Y2hcIjtcblxuLyoqIFRoZSBjb250ZW50IG9mIHRoZSBwYWdlJ3MgPG1ldGEgbmFtZT1cIm5hbWVcIj4sIG9yIG51bGwgd2l0aG91dCBvbmUuICovXG5leHBvcnQgZnVuY3Rpb24gcGFnZVNldHRpbmcoXG4gIG5hbWU6IHN0cmluZyxcbiAgZG9jOiBEb2N1bWVudCB8IHVuZGVmaW5lZCA9IGdsb2JhbFRoaXMuZG9jdW1lbnQsXG4pOiBzdHJpbmcgfCBudWxsIHtcbiAgLy8gYSB0ZXN0J3Mgc3RhbmQtaW4gZG9jdW1lbnQgbWF5IGhhdmUgbm8gcXVlcnlTZWxlY3RvclxuICBjb25zdCBtZXRhID0gZG9jPy5xdWVyeVNlbGVjdG9yPy4oJ21ldGFbbmFtZT1cIicgKyBuYW1lICsgJ1wiXScpO1xuICBjb25zdCBjb250ZW50ID0gbWV0YT8uZ2V0QXR0cmlidXRlKFwiY29udGVudFwiKSA/PyBcIlwiO1xuICByZXR1cm4gY29udGVudCA9PT0gXCJcIiA/IG51bGwgOiBjb250ZW50O1xufVxuXG4vKipcbiAqIFRoZSBnYW1lJ3MgcGFnZSBvbiBpdGNoLmlvLCB3aG9zZSBmcmFtZSBzaG93cyB0aGlzIG9uZSwgb3IgbnVsbCBvbiBhIHBhZ2Ugbm90XG4gKiBwYWNrYWdlZCBmb3IgaXRjaC5pb1xuICovXG5leHBvcnQgZnVuY3Rpb24gcGFnZUl0Y2hVUkwoXG4gIGRvYzogRG9jdW1lbnQgfCB1bmRlZmluZWQgPSBnbG9iYWxUaGlzLmRvY3VtZW50LFxuKTogc3RyaW5nIHwgbnVsbCB7XG4gIHJldHVybiBwYWdlU2V0dGluZyhQQUdFX0lUQ0hfTUVUQSwgZG9jKTtcbn1cblxuLyoqIFdoZXRoZXIgdGhlIHBhZ2UgaXMgcGFja2FnZWQgZm9yIGl0Y2guaW8sIHdoZXJlIG5vIHBsYXllcidzIGRhdGEgaXMga2VwdCAqL1xuZXhwb3J0IGZ1bmN0aW9uIHBhZ2VPbkl0Y2goXG4gIGRvYzogRG9jdW1lbnQgfCB1bmRlZmluZWQgPSBnbG9iYWxUaGlzLmRvY3VtZW50LFxuKTogYm9vbGVhbiB7XG4gIHJldHVybiBwYWdlSXRjaFVSTChkb2MpICE9PSBudWxsO1xufVxuXG4vKipcbiAqIFdoZXRoZXIgcm9vbXMgY2FuIGJlIG9mZmVyZWQ6IG5vdCBvbiBhbiBpdGNoLmlvIHBhZ2Ugd2l0aCBubyBsb2JieSBvZiBpdHNcbiAqIG93biwgd2hvc2UgZGVmYXVsdCwgL21wIG9uIHRoZSBwYWdlJ3MgaG9zdCwgaXMgaXRjaCdzIENETi5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHBhZ2VIYXNSb29tcyhcbiAgZG9jOiBEb2N1bWVudCB8IHVuZGVmaW5lZCA9IGdsb2JhbFRoaXMuZG9jdW1lbnQsXG4pOiBib29sZWFuIHtcbiAgcmV0dXJuIHBhZ2VPbkl0Y2goZG9jKSA9PT0gZmFsc2UgfHxcbiAgICBwYWdlU2V0dGluZyhQQUdFX0xPQkJZX01FVEEsIGRvYykgIT09IG51bGw7XG59XG4iLCIvLyBBIGdhbWUncyBzZXR0aW5ncywgaWNhcm8uanNvbiAoZG9jcy9kZXNpZ24vc2hpcHBpbmctYS1nYW1lLm1kKTogY2hlY2tlZFxuLy8gd2hvbGUsIGFuZCB0aGUgcGFnZSdzIGhhbGYgYXBwbGllZCB0byB0aGUgZmlsZXMgb2YgYSBidWlsdCBjbGllbnQsIHdoaWNoXG4vLyBqb2luLmpzIHdyaXRlcy4gVGhlIHBhZ2UgYWxzbyBjYXJyaWVzIG5hbWUgYW5kIGxvYmJ5IGZvciB0aGUgZW5naW5lXG4vLyAoc3JjL3BsYXRmb3JtL3BhZ2Vfc2V0dGluZ3MudHMpLCBhbmQgdGhlIGZpbGUgZ29lcyBpbnRvIHRoZSBnYW1lJ3MgbGFzdCBwYWtcbi8vIGZvciB0aGUgcmVzdCAoc3JjL3BsYXRmb3JtL2dhbWVfc2V0dGluZ3MudHMpLiBTb21lIHNldHRpbmdzIGFyZSBjaGVja2VkIHNvIHRoYXQgYSB0eXBpbmdcbi8vIG1pc3Rha2Ugc2hvd3MsIGJ1dCBub3RoaW5nIHJlYWRzIHRoZW0geWV0IChDTElFTlRfU0VUVElOR1NfVU5VU0VEKS4gRXZlcnkgdmFsdWUgaXNcbi8vIHVudHJ1c3RlZDogb25seSB0aGUgZnVuY3Rpb25zIGhlcmUgcHV0IG9uZSBpbnRvIGEgcGFnZS4gQWxsIGFyZSBwdXJlLlxuXG5pbXBvcnQgeyBDbGllbnRfUmVwbGFjZU9uY2UgfSBmcm9tIFwiLi9idW5kbGUuanNcIjtcbmltcG9ydCB7XG4gIEdBTUVfU0VUVElOR1NfSU1QVUxTRV9NQVgsXG4gIEdBTUVfU0VUVElOR1NfTUFYX1BMQVlFUlMsXG4gIEdBTUVfU0VUVElOR1NfUk9PTV9ST1dTLFxuICBHQU1FX1NFVFRJTkdTX1JPT01fVFlQRVMsXG4gIEdBTUVfU0VUVElOR1NfU1RBVF9NQVgsXG4gIEdBTUVfU0VUVElOR1NfVE9VQ0hfQlVUVE9OUyxcbiAgR0FNRV9TRVRUSU5HU19UT1VDSF9MQUJFTCxcbiAgZ2FtZVNldHRpbmdzSXNNYXBOYW1lLFxuICBnYW1lU2V0dGluZ3NJc1RvdWNoTGFiZWwsXG59IGZyb20gXCIuLi8uLi9zcmMvcGxhdGZvcm0vZ2FtZV9zZXR0aW5ncy50c1wiO1xuaW1wb3J0IHtcbiAgUEFHRV9MT0JCWV9NRVRBLFxuICBQQUdFX05BTUVfTUVUQSxcbn0gZnJvbSBcIi4uLy4uL3NyYy9wbGF0Zm9ybS9wYWdlX3NldHRpbmdzLnRzXCI7XG5pbXBvcnQgeyBzeXNQYXJzZUxvYmJ5VVJMIH0gZnJvbSBcIi4uLy4uL3NyYy9wbGF0Zm9ybS9zeXMudHNcIjtcblxuLyoqIFRoZSBzZXR0aW5ncyBmaWxlJ3MgbmFtZSwgaW4gdGhlIGdhbWUncyBmb2xkZXIuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX1NFVFRJTkdTX0ZJTEUgPSBcImljYXJvLmpzb25cIjtcblxuLyoqIFNldHRpbmdzIHRoYXQgYXJlIGNoZWNrZWQgYnV0IHRoYXQgbm90aGluZyByZWFkcyB5ZXQuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX1NFVFRJTkdTX1VOVVNFRCA9IE9iamVjdC5mcmVlemUoW1xuICBcInNvdXJjZVwiLFxuXSk7XG5cbi8qKiBXaGVyZSB0aGUgZ2FtZSdzIGljb24gYW5kIHNoYXJlIHBpY3R1cmUgZ28gaW4gYSBidWlsdCBjbGllbnQuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0dBTUVfSUNPTiA9IFwic3RhdGljL2ljb24ucG5nXCI7XG5leHBvcnQgY29uc3QgQ0xJRU5UX0dBTUVfU0hBUkUgPSBcInN0YXRpYy9zaGFyZS5wbmdcIjtcblxuLyoqIEljYXJvJ3MgaWNvbnMgdGhhdCBhIGdhbWUgd2l0aCBpdHMgb3duIGljb24gbGVhdmVzIG91dC4gKi9cbmV4cG9ydCBjb25zdCBDTElFTlRfSUNBUk9fSUNPTlMgPSBPYmplY3QuZnJlZXplKFtcbiAgXCJzdGF0aWMvaWNvbi5zdmdcIixcbiAgXCJzdGF0aWMvaWNvbi0xOTIucG5nXCIsXG4gIFwic3RhdGljL2ljb24tbWFza2FibGUtNTEyLnBuZ1wiLFxuICBcInN0YXRpYy9hcHBsZS10b3VjaC1pY29uLnBuZ1wiLFxuXSk7XG5cbmNvbnN0IElDT05fU0laRSA9IDUxMjtcblxuY29uc3QgaXNPYmplY3QgPSAodikgPT5cbiAgdiAhPT0gbnVsbCAmJiB0eXBlb2YgdiA9PT0gXCJvYmplY3RcIiAmJiBBcnJheS5pc0FycmF5KHYpID09PSBmYWxzZTtcblxuLy8gRWFjaCBjaGVjayByZXR1cm5zIHRoZSB2YWx1ZSB0byBrZWVwLCBvciB0aHJvd3Mgd2hhdCBpcyB3cm9uZyB3aXRoIGl0XG5cbmZ1bmN0aW9uIHRleHQodikge1xuICAvLyBkZW5vLWxpbnQtaWdub3JlIG5vLWNvbnRyb2wtcmVnZXhcbiAgaWYgKHR5cGVvZiB2ICE9PSBcInN0cmluZ1wiIHx8IHYudHJpbSgpID09PSBcIlwiIHx8IC9bXFx4MDAtXFx4MWZcXHg3Zl0vLnRlc3QodikpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJtdXN0IGJlIGEgbGluZSBvZiB0ZXh0XCIpO1xuICB9XG4gIHJldHVybiB2O1xufVxuXG5mdW5jdGlvbiBhZGRyZXNzKHYsIHByb3RvY29scykge1xuICBsZXQgdXJsID0gbnVsbDtcbiAgdHJ5IHtcbiAgICB1cmwgPSBuZXcgVVJMKHRleHQodikpO1xuICB9IGNhdGNoIHtcbiAgICAvLyByZXBvcnRlZCBiZWxvd1xuICB9XG4gIGlmICh1cmwgPT09IG51bGwgfHwgcHJvdG9jb2xzLmluY2x1ZGVzKHVybC5wcm90b2NvbCkgPT09IGZhbHNlKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwibXVzdCBiZSBhIGZ1bGwgXCIgKyBwcm90b2NvbHMuam9pbihcIiBvciBcIikgKyBcIiBhZGRyZXNzXCIpO1xuICB9XG4gIHJldHVybiB1cmw7XG59XG5cbi8vIHRoZSBmb2xkZXIgdGhlIHBhZ2UgaXMgc2VydmVkIGZyb20sIGVuZGluZyBpbiBcIi9cIjogdGhlIHNoYXJlIHBpY3R1cmUnc1xuLy8gYWRkcmVzcyBpcyBtYWRlIGZyb20gaXRcbmZ1bmN0aW9uIHBhZ2VBZGRyZXNzKHYpIHtcbiAgY29uc3QgdXJsID0gYWRkcmVzcyh2LCBbXCJodHRwczpcIl0pO1xuICBpZiAodXJsLnVzZXJuYW1lICE9PSBcIlwiIHx8IHVybC5wYXNzd29yZCAhPT0gXCJcIiB8fCAvWz8jXS8udGVzdCh1cmwuaHJlZikpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJtdXN0IGhhdmUgbm8gdXNlciBuYW1lLCA/IG9yICNcIik7XG4gIH1cbiAgaWYgKHVybC5wYXRobmFtZS5lbmRzV2l0aChcIi9cIikgPT09IGZhbHNlKSB7XG4gICAgLy8gL2luZGV4Lmh0bWwgd291bGQgYmVjb21lIHRoZSBmb2xkZXIgL2luZGV4Lmh0bWwvXG4gICAgaWYgKC9cXC5bXi9dKiQvLnRlc3QodXJsLnBhdGhuYW1lKSkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFwibXVzdCBiZSB0aGUgZm9sZGVyJ3MgYWRkcmVzcywgbm90IGEgZmlsZSdzXCIpO1xuICAgIH1cbiAgICB1cmwucGF0aG5hbWUgKz0gXCIvXCI7XG4gIH1cbiAgcmV0dXJuIHVybC5ocmVmO1xufVxuXG4vLyBUaGUgbG9iYnkncyBzb2NrZXQgYWRkcmVzcy4gVGhlIGVuZ2luZSBuYW1lcyBhIGxvYmJ5IHdpdGhvdXQgdGhlIGZpbmFsXG4vLyAvbG9iYnksIGFzID9zZXJ2ZXI9IGRvZXMsIGFuZCBhZGRzIGl0IHRvIGNvbm5lY3QgKHdlYnNvY2tldC50cyB3c0xvYmJ5VVJMKSxcbi8vIHNvIGFuIGFkZHJlc3Mgd2l0aG91dCBpdCBjb3VsZG4ndCBiZSByZWFjaGVkLlxuZnVuY3Rpb24gbG9iYnkodikge1xuICBjb25zdCBocmVmID0gc3lzUGFyc2VMb2JieVVSTChhZGRyZXNzKHYsIFtcIndzczpcIl0pLmhyZWYpO1xuICBpZiAoaHJlZiA9PT0gbnVsbCB8fCBocmVmLmVuZHNXaXRoKFwiL2xvYmJ5XCIpID09PSBmYWxzZSkge1xuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIFwibXVzdCBiZSBhIGxvYmJ5J3MgYWRkcmVzcyBlbmRpbmcgaW4gL2xvYmJ5LCB3aXRoIG5vIHVzZXIgbmFtZSwgPyBvciAjXCIsXG4gICAgKTtcbiAgfVxuICByZXR1cm4gaHJlZjtcbn1cblxuZnVuY3Rpb24gY29udGFjdCh2KSB7XG4gIGNvbnN0IHVybCA9IGFkZHJlc3ModiwgW1wiaHR0cHM6XCIsIFwibWFpbHRvOlwiXSk7XG4gIGlmICh1cmwucHJvdG9jb2wgPT09IFwibWFpbHRvOlwiICYmIHVybC5wYXRobmFtZSA9PT0gXCJcIikge1xuICAgIHRocm93IG5ldyBFcnJvcihcIm1haWx0bzogbmVlZHMgYW4gYWRkcmVzc1wiKTtcbiAgfVxuICByZXR1cm4gdXJsLmhyZWY7XG59XG5cbmZ1bmN0aW9uIGZpbGVOYW1lKHYpIHtcbiAgLy8gZGVuby1saW50LWlnbm9yZSBuby1jb250cm9sLXJlZ2V4XG4gIGlmICh0eXBlb2YgdiAhPT0gXCJzdHJpbmdcIiB8fCAvXlteL1xcXFxcXHgwMF0rXFwucG5nJC9pLnRlc3QodikgPT09IGZhbHNlKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwibXVzdCBuYW1lIGEgLnBuZyBmaWxlIGJlc2lkZSBcIiArIENMSUVOVF9TRVRUSU5HU19GSUxFKTtcbiAgfVxuICByZXR1cm4gdjtcbn1cblxuZnVuY3Rpb24gY291bnQodiwgbWF4KSB7XG4gIGlmIChOdW1iZXIuaXNJbnRlZ2VyKHYpID09PSBmYWxzZSB8fCB2IDwgMSB8fCB2ID4gbWF4KSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwibXVzdCBiZSBhIHdob2xlIG51bWJlciBmcm9tIDEgdG8gXCIgKyBtYXgpO1xuICB9XG4gIHJldHVybiB2O1xufVxuXG5mdW5jdGlvbiBvbmVPZih2LCBjaG9pY2VzKSB7XG4gIGlmIChjaG9pY2VzLmluY2x1ZGVzKHYpID09PSBmYWxzZSkge1xuICAgIHRocm93IG5ldyBFcnJvcihcIm11c3QgYmUgb25lIG9mIFwiICsgY2hvaWNlcy5qb2luKFwiLCBcIikpO1xuICB9XG4gIHJldHVybiB2O1xufVxuXG5mdW5jdGlvbiBsaXN0KHYsIG1heCwgaXRlbSkge1xuICBpZiAoQXJyYXkuaXNBcnJheSh2KSA9PT0gZmFsc2UgfHwgdi5sZW5ndGggPiBtYXgpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJtdXN0IGJlIGEgbGlzdCBvZiBhdCBtb3N0IFwiICsgbWF4KTtcbiAgfVxuICByZXR1cm4gdi5tYXAoaXRlbSk7XG59XG5cbi8vIGFuIG9iamVjdCB3aXRoIG9ubHkgdGhlIGtleXMgb2YgY2hlY2tzLCBlYWNoIGNoZWNrZWQ7IGVycm9ycyBuYW1lIHRoZSBrZXlcbmZ1bmN0aW9uIGZpZWxkcyh2LCBjaGVja3MsIHJlcXVpcmVkID0gW10pIHtcbiAgaWYgKGlzT2JqZWN0KHYpID09PSBmYWxzZSkgdGhyb3cgbmV3IEVycm9yKFwibXVzdCBiZSBhbiBvYmplY3RcIik7XG4gIGNvbnN0IG91dCA9IHt9O1xuICBjb25zdCBlcnJvcnMgPSBbXTtcbiAgZm9yIChjb25zdCBrZXkgb2YgcmVxdWlyZWQpIHtcbiAgICBpZiAoT2JqZWN0Lmhhc093bih2LCBrZXkpID09PSBmYWxzZSkgZXJyb3JzLnB1c2goa2V5ICsgXCIgaXMgcmVxdWlyZWRcIik7XG4gIH1cbiAgZm9yIChjb25zdCBba2V5LCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXModikpIHtcbiAgICBpZiAoT2JqZWN0Lmhhc093bihjaGVja3MsIGtleSkgPT09IGZhbHNlKSB7XG4gICAgICBlcnJvcnMucHVzaChrZXkgKyBcIiBpc24ndCBhIHNldHRpbmdcIik7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIG91dFtrZXldID0gY2hlY2tzW2tleV0odmFsdWUpO1xuICAgIH0gY2F0Y2ggKGUpIHtcbiAgICAgIGVycm9ycy5wdXNoKGtleSArIFwiOiBcIiArIGUubWVzc2FnZSk7XG4gICAgfVxuICB9XG4gIGlmIChlcnJvcnMubGVuZ3RoID4gMCkgdGhyb3cgbmV3IEVycm9yKGVycm9ycy5qb2luKFwiOyBcIikpO1xuICByZXR1cm4gb3V0O1xufVxuXG5jb25zdCBDSEVDS1MgPSB7XG4gIGlkOiB0ZXh0LFxuICBuYW1lOiB0ZXh0LFxuICBzaG9ydE5hbWU6IHRleHQsXG4gIGRlc2NyaXB0aW9uOiB0ZXh0LFxuICB1cmw6IHBhZ2VBZGRyZXNzLFxuICBzb3VyY2U6ICh2KSA9PiBhZGRyZXNzKHYsIFtcImh0dHBzOlwiXSkuaHJlZixcbiAgY29udGFjdCxcbiAgaWNvbjogZmlsZU5hbWUsXG4gIHNoYXJlSW1hZ2U6IGZpbGVOYW1lLFxuICBmaXJzdE1hcDogKHYpID0+IHtcbiAgICBpZiAoZ2FtZVNldHRpbmdzSXNNYXBOYW1lKHYpID09PSBmYWxzZSkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICBcIm11c3QgYmUgYSBtYXAncyBuYW1lIG9mIGxldHRlcnMsIGRpZ2l0cyBhbmQgXywgYXQgbW9zdCAzMiwgd2l0aG91dCBcIiArXG4gICAgICAgICAgXCJtYXBzLyBvciAuYnNwXCIsXG4gICAgICApO1xuICAgIH1cbiAgICByZXR1cm4gdjtcbiAgfSxcbiAgcGxheWVyczogKHYpID0+IHtcbiAgICBjb25zdCBwbGF5ZXJzID0gZmllbGRzKHYsIHtcbiAgICAgIGRlZmF1bHQ6IChuKSA9PiBjb3VudChuLCBHQU1FX1NFVFRJTkdTX01BWF9QTEFZRVJTKSxcbiAgICAgIG1heDogKG4pID0+IGNvdW50KG4sIEdBTUVfU0VUVElOR1NfTUFYX1BMQVlFUlMpLFxuICAgIH0pO1xuICAgIGlmIChwbGF5ZXJzLmRlZmF1bHQgPiBwbGF5ZXJzLm1heCkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiZGVmYXVsdCBpcyBvdmVyIG1heFwiKTtcbiAgICB9XG4gICAgcmV0dXJuIHBsYXllcnM7XG4gIH0sXG4gIHJvb21zOiAodikgPT5cbiAgICBmaWVsZHModiwge1xuICAgICAgdHlwZTogKHQpID0+IG9uZU9mKHQsIEdBTUVfU0VUVElOR1NfUk9PTV9UWVBFUyksXG4gICAgICBoaWRlOiAocm93cykgPT5cbiAgICAgICAgbGlzdChcbiAgICAgICAgICByb3dzLFxuICAgICAgICAgIEdBTUVfU0VUVElOR1NfUk9PTV9ST1dTLmxlbmd0aCxcbiAgICAgICAgICAocm93KSA9PiBvbmVPZihyb3csIEdBTUVfU0VUVElOR1NfUk9PTV9ST1dTKSxcbiAgICAgICAgKSxcbiAgICB9KSxcbiAgbG9iYnksXG4gIHRvdWNoOiAodikgPT5cbiAgICBsaXN0KHYsIEdBTUVfU0VUVElOR1NfVE9VQ0hfQlVUVE9OUywgKGJ1dHRvbikgPT5cbiAgICAgIGZpZWxkcyhidXR0b24sIHtcbiAgICAgICAgbGFiZWw6ICh0KSA9PiB7XG4gICAgICAgICAgaWYgKGdhbWVTZXR0aW5nc0lzVG91Y2hMYWJlbCh0KSA9PT0gZmFsc2UpIHtcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICAgICAgXCJtdXN0IGJlIGEgbGluZSBvZiB0ZXh0IG9mIGF0IG1vc3QgXCIgK1xuICAgICAgICAgICAgICAgIEdBTUVfU0VUVElOR1NfVE9VQ0hfTEFCRUwgKyBcIiBjaGFyYWN0ZXJzXCIsXG4gICAgICAgICAgICApO1xuICAgICAgICAgIH1cbiAgICAgICAgICByZXR1cm4gdDtcbiAgICAgICAgfSxcbiAgICAgICAgaW1wdWxzZTogKG4pID0+IGNvdW50KG4sIEdBTUVfU0VUVElOR1NfSU1QVUxTRV9NQVgpLFxuICAgICAgICBzdGF0OiAobikgPT4ge1xuICAgICAgICAgIGlmIChcbiAgICAgICAgICAgIE51bWJlci5pc0ludGVnZXIobikgPT09IGZhbHNlIHx8IG4gPCAwIHx8IG4gPiBHQU1FX1NFVFRJTkdTX1NUQVRfTUFYXG4gICAgICAgICAgKSB7XG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgICAgICAgIFwibXVzdCBiZSBhIHdob2xlIG51bWJlciBmcm9tIDAgdG8gXCIgKyBHQU1FX1NFVFRJTkdTX1NUQVRfTUFYLFxuICAgICAgICAgICAgKTtcbiAgICAgICAgICB9XG4gICAgICAgICAgcmV0dXJuIG47XG4gICAgICAgIH0sXG4gICAgICB9LCBbXCJsYWJlbFwiLCBcImltcHVsc2VcIl0pKSxcbn07XG5cbi8qKlxuICogVGhlIHNldHRpbmdzIGluIGpzb24sIGFuIGljYXJvLmpzb24gZm9yIGdhbWUsIHdpdGggYWRkcmVzc2VzIG5vcm1hbGl6ZWQuXG4gKiBUaHJvd3MgbmFtaW5nIGV2ZXJ5dGhpbmcgd3Jvbmcgd2l0aCBpdDogbm90IEpTT04sIGEgcmVxdWlyZWQgc2V0dGluZ1xuICogbWlzc2luZywgb25lIHRoYXQgaXNuJ3QgYSBzZXR0aW5nLCBhIGJhZCB2YWx1ZSwgb3IgYW4gaWQgdGhhdCBpc24ndCBnYW1lLlxuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X0dhbWVTZXR0aW5ncyhqc29uLCBnYW1lKSB7XG4gIGxldCBwYXJzZWQ7XG4gIHRyeSB7XG4gICAgcGFyc2VkID0gSlNPTi5wYXJzZShqc29uKTtcbiAgfSBjYXRjaCAoZSkge1xuICAgIHRocm93IG5ldyBFcnJvcihcIm5vdCBKU09OOiBcIiArIGUubWVzc2FnZSk7XG4gIH1cbiAgY29uc3Qgc2V0dGluZ3MgPSBmaWVsZHMocGFyc2VkLCBDSEVDS1MsIFtcImlkXCIsIFwibmFtZVwiLCBcImRlc2NyaXB0aW9uXCIsIFwidXJsXCJdKTtcbiAgaWYgKHNldHRpbmdzLmlkICE9PSBnYW1lKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgXCJpZCBpcyBcIiArIEpTT04uc3RyaW5naWZ5KHNldHRpbmdzLmlkKSArIFwiLCBidXQgdGhlIGdhbWUgaXMgXCIgKyBnYW1lLFxuICAgICk7XG4gIH1cbiAgcmV0dXJuIHNldHRpbmdzO1xufVxuXG4vKiogQSBQTkcncyB7IHdpZHRoLCBoZWlnaHQgfSwgZnJvbSBpdHMgaGVhZGVyLiBUaHJvd3MgaWYgaXQgaXNuJ3Qgb25lLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9QbmdTaXplKGJ5dGVzKSB7XG4gIGNvbnN0IHNpZ25hdHVyZSA9IFsxMzcsIDgwLCA3OCwgNzEsIDEzLCAxMCwgMjYsIDEwXTtcbiAgaWYgKFxuICAgIGJ5dGVzLmJ5dGVMZW5ndGggPCAyNCB8fCBzaWduYXR1cmUuc29tZSgoYiwgaSkgPT4gYnl0ZXNbaV0gIT09IGIpIHx8XG4gICAgU3RyaW5nLmZyb21DaGFyQ29kZSguLi5ieXRlcy5zdWJhcnJheSgxMiwgMTYpKSAhPT0gXCJJSERSXCJcbiAgKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwibm90IGEgUE5HXCIpO1xuICB9XG4gIGNvbnN0IHZpZXcgPSBuZXcgRGF0YVZpZXcoYnl0ZXMuYnVmZmVyLCBieXRlcy5ieXRlT2Zmc2V0LCAyNCk7XG4gIGNvbnN0IHNpemUgPSB7IHdpZHRoOiB2aWV3LmdldFVpbnQzMigxNiksIGhlaWdodDogdmlldy5nZXRVaW50MzIoMjApIH07XG4gIGlmIChzaXplLndpZHRoID09PSAwIHx8IHNpemUuaGVpZ2h0ID09PSAwKSB0aHJvdyBuZXcgRXJyb3IoXCJhbiBlbXB0eSBQTkdcIik7XG4gIHJldHVybiBzaXplO1xufVxuXG4vKiogVGhyb3dzIHVubGVzcyBieXRlcyBpcyBhIFBORyBmaXQgdG8gYmUgYSBnYW1lJ3MgaWNvbi4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfQ2hlY2tJY29uKGJ5dGVzKSB7XG4gIGNvbnN0IHsgd2lkdGgsIGhlaWdodCB9ID0gQ2xpZW50X1BuZ1NpemUoYnl0ZXMpO1xuICBpZiAod2lkdGggIT09IElDT05fU0laRSB8fCBoZWlnaHQgIT09IElDT05fU0laRSkge1xuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIFwiYW4gaWNvbiBpcyBcIiArIElDT05fU0laRSArIFwiIHBpeGVscyBzcXVhcmUsIG5vdCBcIiArIHdpZHRoICsgXCJ4XCIgKyBoZWlnaHQsXG4gICAgKTtcbiAgfVxufVxuXG5jb25zdCBFTlRJVElFUyA9IHtcbiAgXCImXCI6IFwiJmFtcDtcIixcbiAgXCI8XCI6IFwiJmx0O1wiLFxuICBcIj5cIjogXCImZ3Q7XCIsXG4gICdcIic6IFwiJnF1b3Q7XCIsXG4gIFwiJ1wiOiBcIiYjMzk7XCIsXG59O1xuXG4vLyBmb3IgZWxlbWVudCB0ZXh0IGFuZCBmb3IgcXVvdGVkIGF0dHJpYnV0ZXNcbmNvbnN0IGVzY2FwZSA9IChzKSA9PiBzLnJlcGxhY2UoL1smPD5cIiddL2csIChjKSA9PiBFTlRJVElFU1tjXSk7XG5cbi8vIFJlcGxhY2VzIHRoZSBvbmUgbWF0Y2ggb2YgcGF0dGVybiAoYSBnbG9iYWwgUmVnRXhwKSB3aXRoIG1ha2UoLi4uZ3JvdXBzKTtcbi8vIHRocm93cyB1bmxlc3MgdGhlcmUgaXMgZXhhY3RseSBvbmUsIHNvIGEgY2hhbmdlZCBwYWdlIGZhaWxzIHRoZSBidWlsZFxuLy8gcmF0aGVyIHRoYW4ga2VlcGluZyBJY2FybydzIHRleHQuIEEgZnVuY3Rpb24ncyByZXN1bHQgaXMgdGFrZW4gYXMgaXQgaXMsIHNvXG4vLyBhICQgaW4gYSB2YWx1ZSBzdGF5cyBhICQuXG5mdW5jdGlvbiByZXBsYWNlT25lKHBhZ2UsIHBhdHRlcm4sIG1ha2UpIHtcbiAgaWYgKFsuLi5wYWdlLm1hdGNoQWxsKHBhdHRlcm4pXS5sZW5ndGggIT09IDEpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJ0aGUgYnVpbHQgcGFnZSBoYXMgbm8gc2luZ2xlIFwiICsgcGF0dGVybi5zb3VyY2UpO1xuICB9XG4gIHJldHVybiBwYWdlLnJlcGxhY2UocGF0dGVybiwgKF8sIC4uLmdyb3VwcykgPT4gbWFrZSguLi5ncm91cHMpKTtcbn1cblxuLy8gdGhlIHZhbHVlIG9mIGF0dHJpYnV0ZSBpbiB0aGUgb25lIHRhZyB0aGF0IHN0YXJ0cyB3aXRoIHN0YXJ0XG5mdW5jdGlvbiBzZXRBdHRyaWJ1dGUocGFnZSwgc3RhcnQsIGF0dHJpYnV0ZSwgdmFsdWUpIHtcbiAgcmV0dXJuIHJlcGxhY2VPbmUoXG4gICAgcGFnZSxcbiAgICBuZXcgUmVnRXhwKFwiKFwiICsgc3RhcnQgKyBcIltePl0qPyBcIiArIGF0dHJpYnV0ZSArICc9XCIpW15cIl0qKFwiKScsIFwiZ1wiKSxcbiAgICAoYmVmb3JlLCBhZnRlcikgPT4gYmVmb3JlICsgZXNjYXBlKHZhbHVlKSArIGFmdGVyLFxuICApO1xufVxuXG4vKipcbiAqIFRoZSBidWlsdCBpbmRleC5odG1sIHdpdGggdGhlIGdhbWUncyB0aXRsZSwgZGVzY3JpcHRpb24sIGFkZHJlc3MsIHNoYXJlIGNhcmRcbiAqIGFuZCBpY29ucywgaXRzIG5hbWUgYW5kIGxvYmJ5IGZvciB0aGUgZW5naW5lLCBhbmQgd2l0aG91dCBJY2FybydzIGxhdW5jaFxuICogaW1hZ2VzLiBzaGFyZSBpcyB0aGUgc2hhcmUgcGljdHVyZSdzIHtcbiAqIHdpZHRoLCBoZWlnaHQgfSwgb3IgbnVsbCBmb3Igbm9uZTsgaWNvbiB3aGV0aGVyIHRoZSBnYW1lIGhhcyBvbmUuIFdpdGhcbiAqIG5laXRoZXIsIHRoZSBjYXJkIGhhcyBubyBwaWN0dXJlOyB3aXRob3V0IGFuIGljb24sIEljYXJvJ3MgbWFyayBzdGF5cy5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9TZXR0aW5nc1BhZ2UocGFnZSwgc2V0dGluZ3MsIHsgaWNvbiwgc2hhcmUgfSkge1xuICBjb25zdCB7IG5hbWUsIGRlc2NyaXB0aW9uLCB1cmwgfSA9IHNldHRpbmdzO1xuICBsZXQgb3V0ID0gcmVwbGFjZU9uZShcbiAgICBwYWdlLFxuICAgIC88dGl0bGU+W148XSo8XFwvdGl0bGU+L2csXG4gICAgKCkgPT4gXCI8dGl0bGU+XCIgKyBlc2NhcGUobmFtZSkgKyBcIjwvdGl0bGU+XCIsXG4gICk7XG4gIGNvbnN0IG1ldGEgPSAoa2V5LCB2YWx1ZSkgPT4ge1xuICAgIG91dCA9IHNldEF0dHJpYnV0ZShvdXQsIFwiPG1ldGEgXCIgKyBrZXkgKyAnXCInLCBcImNvbnRlbnRcIiwgdmFsdWUpO1xuICB9O1xuICBjb25zdCBmb3JFbmdpbmUgPSBbW1BBR0VfTkFNRV9NRVRBLCBuYW1lXV07XG4gIGlmIChzZXR0aW5ncy5sb2JieSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgLy8gYXMgP3NlcnZlcj0gd3JpdGVzIGl0LCBzbyBhIGxpbmsgdG8gaXQgaXNuJ3QgYXNrZWQgYWJvdXRcbiAgICBmb3JFbmdpbmUucHVzaChbUEFHRV9MT0JCWV9NRVRBLCBzZXR0aW5ncy5sb2JieS5yZXBsYWNlKC9cXC9sb2JieSQvLCBcIlwiKV0pO1xuICB9XG4gIG91dCA9IENsaWVudF9SZXBsYWNlT25jZShcbiAgICBvdXQsXG4gICAgXCI8L2hlYWQ+XCIsXG4gICAgZm9yRW5naW5lLm1hcCgoW2tleSwgdmFsdWVdKSA9PlxuICAgICAgJzxtZXRhIG5hbWU9XCInICsga2V5ICsgJ1wiIGNvbnRlbnQ9XCInICsgZXNjYXBlKHZhbHVlKSArICdcIj5cXG4nXG4gICAgKS5qb2luKFwiXCIpICsgXCI8L2hlYWQ+XCIsXG4gICAgXCJpbmRleC5odG1sIGhhcyBubyBzaW5nbGUgPC9oZWFkPlwiLFxuICApO1xuICBtZXRhKCduYW1lPVwiZGVzY3JpcHRpb24nLCBkZXNjcmlwdGlvbik7XG4gIG1ldGEoJ3Byb3BlcnR5PVwib2c6dXJsJywgdXJsKTtcbiAgbWV0YSgncHJvcGVydHk9XCJvZzp0aXRsZScsIG5hbWUpO1xuICBtZXRhKCdwcm9wZXJ0eT1cIm9nOmRlc2NyaXB0aW9uJywgZGVzY3JpcHRpb24pO1xuICBtZXRhKFxuICAgICduYW1lPVwiYXBwbGUtbW9iaWxlLXdlYi1hcHAtdGl0bGUnLFxuICAgIHNldHRpbmdzLnNob3J0TmFtZSA/PyBuYW1lLFxuICApO1xuICBvdXQgPSBzZXRBdHRyaWJ1dGUob3V0LCAnPGxpbmsgcmVsPVwiY2Fub25pY2FsXCInLCBcImhyZWZcIiwgdXJsKTtcblxuICBjb25zdCBwaWN0dXJlID0gc2hhcmUgPz9cbiAgICAoaWNvbiA/IHsgd2lkdGg6IElDT05fU0laRSwgaGVpZ2h0OiBJQ09OX1NJWkUgfSA6IG51bGwpO1xuICBpZiAocGljdHVyZSA9PT0gbnVsbCkge1xuICAgIGZvciAoY29uc3Qga2V5IG9mIFtcIlwiLCBcIjp0eXBlXCIsIFwiOndpZHRoXCIsIFwiOmhlaWdodFwiLCBcIjphbHRcIl0pIHtcbiAgICAgIG91dCA9IHJlcGxhY2VPbmUoXG4gICAgICAgIG91dCxcbiAgICAgICAgbmV3IFJlZ0V4cCgnWyBcXFxcdF0qPG1ldGEgcHJvcGVydHk9XCJvZzppbWFnZScgKyBrZXkgKyAnXCJbXj5dKj5cXFxcbicsIFwiZ1wiKSxcbiAgICAgICAgKCkgPT4gXCJcIixcbiAgICAgICk7XG4gICAgfVxuICB9IGVsc2Uge1xuICAgIGNvbnN0IHBhdGggPSBzaGFyZSA9PT0gbnVsbCA/IENMSUVOVF9HQU1FX0lDT04gOiBDTElFTlRfR0FNRV9TSEFSRTtcbiAgICBtZXRhKCdwcm9wZXJ0eT1cIm9nOmltYWdlJywgbmV3IFVSTChwYXRoLCB1cmwpLmhyZWYpO1xuICAgIG1ldGEoJ3Byb3BlcnR5PVwib2c6aW1hZ2U6dHlwZScsIFwiaW1hZ2UvcG5nXCIpO1xuICAgIG1ldGEoJ3Byb3BlcnR5PVwib2c6aW1hZ2U6d2lkdGgnLCBTdHJpbmcocGljdHVyZS53aWR0aCkpO1xuICAgIG1ldGEoJ3Byb3BlcnR5PVwib2c6aW1hZ2U6aGVpZ2h0JywgU3RyaW5nKHBpY3R1cmUuaGVpZ2h0KSk7XG4gICAgbWV0YSgncHJvcGVydHk9XCJvZzppbWFnZTphbHQnLCBuYW1lKTtcbiAgICBtZXRhKFxuICAgICAgJ25hbWU9XCJ0d2l0dGVyOmNhcmQnLFxuICAgICAgcGljdHVyZS53aWR0aCA+IHBpY3R1cmUuaGVpZ2h0ID8gXCJzdW1tYXJ5X2xhcmdlX2ltYWdlXCIgOiBcInN1bW1hcnlcIixcbiAgICApO1xuICB9XG5cbiAgb3V0ID0gcmVwbGFjZU9uZShcbiAgICBvdXQsXG4gICAgL1sgXFx0XSo8IS0tIHNwbGFzaDpbXFxzXFxTXSo/PCEtLSBcXC9zcGxhc2ggLS0+XFxuL2csXG4gICAgKCkgPT4gXCJcIixcbiAgKTtcbiAgb3V0ID0gcmVwbGFjZU9uZShcbiAgICBvdXQsXG4gICAgLyg8cCBjbGFzcz1cImxvYWRpbmctbmFtZVwiPilbXjxdKig8XFwvcD4pL2csXG4gICAgKGJlZm9yZSwgYWZ0ZXIpID0+IGJlZm9yZSArIGVzY2FwZShuYW1lKSArIGFmdGVyLFxuICApO1xuICBvdXQgPSByZXBsYWNlT25lKFxuICAgIG91dCxcbiAgICAvKDxwIGNsYXNzPVwibG9hZGluZy1saW5lXCI+KVtePF0qKDxcXC9wPikvZyxcbiAgICAoYmVmb3JlLCBhZnRlcikgPT4gYmVmb3JlICsgZXNjYXBlKGRlc2NyaXB0aW9uKSArIGFmdGVyLFxuICApO1xuICBpZiAoaWNvbiA9PT0gZmFsc2UpIHJldHVybiBvdXQ7XG5cbiAgb3V0ID0gcmVwbGFjZU9uZShcbiAgICBvdXQsXG4gICAgLzxsaW5rIHJlbD1cImljb25cIltePl0qPi9nLFxuICAgICgpID0+ICc8bGluayByZWw9XCJpY29uXCIgdHlwZT1cImltYWdlL3BuZ1wiIGhyZWY9XCInICsgQ0xJRU5UX0dBTUVfSUNPTiArICdcIj4nLFxuICApO1xuICBvdXQgPSBzZXRBdHRyaWJ1dGUoXG4gICAgb3V0LFxuICAgICc8bGluayByZWw9XCJhcHBsZS10b3VjaC1pY29uXCInLFxuICAgIFwiaHJlZlwiLFxuICAgIENMSUVOVF9HQU1FX0lDT04sXG4gICk7XG4gIHJldHVybiByZXBsYWNlT25lKFxuICAgIG91dCxcbiAgICAvPHN2ZyBjbGFzcz1cImxvYWRpbmctbWFya1wiW1xcc1xcU10qPzxcXC9zdmc+L2csXG4gICAgKCkgPT4gJzxpbWcgY2xhc3M9XCJsb2FkaW5nLW1hcmtcIiBzcmM9XCInICsgQ0xJRU5UX0dBTUVfSUNPTiArICdcIiBhbHQ9XCJcIj4nLFxuICApO1xufVxuXG4vKiogbWFuaWZlc3Qud2VibWFuaWZlc3QncyB0ZXh0IGZvciB0aGUgaW5zdGFsbGVkIGFwcCBvZiBhIGdhbWUuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X1NldHRpbmdzTWFuaWZlc3QoanNvbiwgc2V0dGluZ3MsIHsgaWNvbiB9KSB7XG4gIGNvbnN0IG1hbmlmZXN0ID0gSlNPTi5wYXJzZShqc29uKTtcbiAgbWFuaWZlc3QubmFtZSA9IHNldHRpbmdzLm5hbWU7XG4gIG1hbmlmZXN0LnNob3J0X25hbWUgPSBzZXR0aW5ncy5zaG9ydE5hbWUgPz8gc2V0dGluZ3MubmFtZTtcbiAgbWFuaWZlc3QuZGVzY3JpcHRpb24gPSBzZXR0aW5ncy5kZXNjcmlwdGlvbjtcbiAgaWYgKGljb24pIHtcbiAgICAvLyBub3QgXCJtYXNrYWJsZVwiOiBub3RoaW5nIHNheXMgdGhlIGdhbWUncyBpY29uIGhhcyByb29tIHRvIGJlIGNyb3BwZWRcbiAgICBtYW5pZmVzdC5pY29ucyA9IFt7XG4gICAgICBzcmM6IENMSUVOVF9HQU1FX0lDT04sXG4gICAgICBzaXplczogSUNPTl9TSVpFICsgXCJ4XCIgKyBJQ09OX1NJWkUsXG4gICAgICB0eXBlOiBcImltYWdlL3BuZ1wiLFxuICAgICAgcHVycG9zZTogXCJhbnlcIixcbiAgICB9XTtcbiAgfVxuICByZXR1cm4gSlNPTi5zdHJpbmdpZnkobWFuaWZlc3QsIG51bGwsIDIpICsgXCJcXG5cIjtcbn1cblxuLyoqXG4gKiBwcml2YWN5L2luZGV4Lmh0bWwgbmFtaW5nIHRoZSBnYW1lLCB3aXRoIGl0cyBjb250YWN0IGluIHBsYWNlIG9mIEljYXJvJ3MsIG9yXG4gKiB3aXRoIG5vIGNvbnRhY3Qgc2VjdGlvbiB3aGVuIGl0IGdpdmVzIG5vbmUuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfU2V0dGluZ3NQcml2YWN5KHBhZ2UsIHNldHRpbmdzKSB7XG4gIGNvbnN0IG5hbWUgPSBlc2NhcGUoc2V0dGluZ3MubmFtZSk7XG4gIGxldCBzZWN0aW9uID0gXCJcIjtcbiAgaWYgKHNldHRpbmdzLmNvbnRhY3QgIT09IHVuZGVmaW5lZCkge1xuICAgIGNvbnN0IGhyZWYgPSBlc2NhcGUoc2V0dGluZ3MuY29udGFjdCk7XG4gICAgY29uc3QgbGFiZWwgPSBlc2NhcGUoc2V0dGluZ3MuY29udGFjdC5yZXBsYWNlKC9ebWFpbHRvOi8sIFwiXCIpKTtcbiAgICBzZWN0aW9uID0gXCI8aDI+Q29udGFjdDwvaDI+XFxuXFx0PHA+Rm9yIHF1ZXN0aW9ucyBhYm91dCBwcml2YWN5IG9uIHRoaXMgXCIgK1xuICAgICAgXCJzaXRlLCBcIiArIChzZXR0aW5ncy5jb250YWN0LnN0YXJ0c1dpdGgoXCJtYWlsdG86XCIpID8gXCJ3cml0ZSB0b1wiIDogXCJzZWVcIikgK1xuICAgICAgJ1xcblxcdFxcdDxhIGhyZWY9XCInICsgaHJlZiArICdcIiByZWw9XCJub29wZW5lclwiPicgKyBsYWJlbCArIFwiPC9hPi48L3A+XFxuXCI7XG4gIH1cbiAgLy8gSWNhcm8ncyBjb250YWN0IG91dCBmaXJzdCwgdGhlbiBpdHMgbmFtZSwgdGhlbiB0aGUgZ2FtZSdzIGNvbnRhY3QgaW46IGFcbiAgLy8gY29udGFjdCBvciBuYW1lIGhvbGRpbmcgXCJJY2Fyb1wiIGlzIGxlZnQgYXMgd3JpdHRlblxuICBjb25zdCBtYXJrZXIgPSBcIjwhLS0gY29udGFjdCAtLT5cIjtcbiAgY29uc3Qgd2l0aG91dCA9IHJlcGxhY2VPbmUoXG4gICAgcGFnZSxcbiAgICAvPGgyPkNvbnRhY3Q8XFwvaDI+W1xcc1xcU10qPzxcXC9wPlxcbi9nLFxuICAgICgpID0+IG1hcmtlcixcbiAgKTtcbiAgcmV0dXJuIENsaWVudF9SZXBsYWNlT25jZShcbiAgICB3aXRob3V0LnNwbGl0KC9cXGJJY2Fyb1xcYi8pLmpvaW4obmFtZSksXG4gICAgbWFya2VyLFxuICAgIHNlY3Rpb24sXG4gICAgXCJwcml2YWN5L2luZGV4Lmh0bWwgaGFzIGEgXCIgKyBtYXJrZXIgKyBcIiBvZiBpdHMgb3duXCIsXG4gICk7XG59XG5cbi8qKiBzdy5qcyBwcmVjYWNoaW5nIG9ubHkgdGhlIGljb24gb2YgSWNhcm8ncyB0aGF0IGEgZ2FtZSdzIGljb24gcmVwbGFjZXMuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X1NldHRpbmdzU2VydmljZVdvcmtlcihzdywgeyBpY29uIH0pIHtcbiAgaWYgKGljb24gPT09IGZhbHNlKSByZXR1cm4gc3c7XG4gIHJldHVybiBDTElFTlRfSUNBUk9fSUNPTlMucmVkdWNlKFxuICAgIChvdXQsIHBhdGgpID0+XG4gICAgICBDbGllbnRfUmVwbGFjZU9uY2UoXG4gICAgICAgIG91dCxcbiAgICAgICAgJyAgXCInICsgcGF0aCArICdcIixcXG4nLFxuICAgICAgICBcIlwiLFxuICAgICAgICBcInN3LmpzIGRvZXNuJ3QgcHJlY2FjaGUgXCIgKyBwYXRoICsgXCIgb25jZVwiLFxuICAgICAgKSxcbiAgICBzdyxcbiAgKTtcbn1cbiIsIi8vIE9yaWdpbjogSWNhcm9cbi8vIFF1YWtlJ3MgcHJvZHVjdCBmYWN0cyBmb3IgdGhlIGJyb3dzZXIgbGF1bmNoZXIsIFVSTCBjb25maWd1cmF0aW9uIGFuZCBnYW1lXG4vLyBkYXRhIGltcG9ydCAoZGF0YSBvbmx5OiBubyBmdW5jdGlvbnMsIG5vIG11dGFibGUgc3RhdGUsIG5vIHJ1bnRpbWUgaW1wb3J0cykuXG5cbmltcG9ydCB0eXBlIHsgUGxhdGZvcm1Qcm9kdWN0cyB9IGZyb20gXCIuLi8uLi9wbGF0Zm9ybS9wb3J0cy9wcm9kdWN0c19wb3J0LnRzXCI7XG5cbi8qKiBGcm96ZW4gcHJvZHVjdCBmYWN0cyBmb3IgUXVha2UsIGl0cyBtaXNzaW9uIHBhY2tzLCByZXJlbGVhc2UgYW5kIExpYnJlUXVha2UuICovXG5leHBvcnQgY29uc3QgcXVha2VQcm9kdWN0czogUGxhdGZvcm1Qcm9kdWN0cyA9IE9iamVjdC5mcmVlemUoe1xuICBtaXNzaW9uUGFja3M6IE9iamVjdC5mcmVlemUoW1xuICAgIFwicm9ndWVcIixcbiAgICBcImhpcG5vdGljXCIsXG4gICAgXCJxdW90aFwiLFxuICBdKSxcbiAgYmFzZURpcnM6IE9iamVjdC5mcmVlemUoe1xuICAgIHJlcmVsZWFzZTogXCJzdGF0aWMvcmVyZWxlYXNlXCIsXG4gICAgbGlicmVxdWFrZTogXCJzdGF0aWMvbGlicmVxdWFrZVwiLFxuICB9KSxcbiAgLy8gRXZlcnkgMjAyMSByZXJlbGVhc2UgcGFrIGhhcyBhIGJvdHMvIGRpcmVjdG9yeSBhbmQgbm8gb3JpZ2luYWwgcGFrIGRvZXMuXG4gIC8vIE9yZGVyIG1hdHRlcnM6IG1hcGRiLmpzb24gY29tZXMgZmlyc3QgKGlnbm9yaW5nIGJvdHMvKTsgcm9ndWUgY29tZXMgYmVmb3JlXG4gIC8vIGN0ZiBiZWNhdXNlIHRoZSByb2d1ZSBwYWsgaGFzIGN0ZjEuYnNwIHRvby5cbiAgcGFrUnVsZXM6IE9iamVjdC5mcmVlemUoW1xuICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgaGFzOiBPYmplY3QuZnJlZXplKFtcIm1hcGRiLmpzb25cIl0pLFxuICAgICAgYm90czogXCJhbnlcIixcbiAgICAgIGRpcjogXCJyZXJlbGVhc2UvaWQxXCIsXG4gICAgICBsYWJlbDogXCJRdWFrZSAoMjAyMSByZXJlbGVhc2UpXCIsXG4gICAgfSksXG4gICAgT2JqZWN0LmZyZWV6ZSh7XG4gICAgICBoYXM6IE9iamVjdC5mcmVlemUoW1wibWFwcy9oaXAxbTEuYnNwXCJdKSxcbiAgICAgIGJvdHM6IFwicmVxdWlyZWRcIixcbiAgICAgIGRpcjogXCJyZXJlbGVhc2UvaGlwbm90aWNcIixcbiAgICAgIGxhYmVsOiBcIlNjb3VyZ2Ugb2YgQXJtYWdvbiAocmVyZWxlYXNlKVwiLFxuICAgIH0pLFxuICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgaGFzOiBPYmplY3QuZnJlZXplKFtcIm1hcHMvaGlwMW0xLmJzcFwiXSksXG4gICAgICBib3RzOiBcImZvcmJpZGRlblwiLFxuICAgICAgZGlyOiBcImhpcG5vdGljXCIsXG4gICAgICBsYWJlbDogXCJTY291cmdlIG9mIEFybWFnb25cIixcbiAgICB9KSxcbiAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgIGhhczogT2JqZWN0LmZyZWV6ZShbXCJtYXBzL3IxbTEuYnNwXCJdKSxcbiAgICAgIGJvdHM6IFwicmVxdWlyZWRcIixcbiAgICAgIGRpcjogXCJyZXJlbGVhc2Uvcm9ndWVcIixcbiAgICAgIGxhYmVsOiBcIkRpc3NvbHV0aW9uIG9mIEV0ZXJuaXR5IChyZXJlbGVhc2UpXCIsXG4gICAgfSksXG4gICAgT2JqZWN0LmZyZWV6ZSh7XG4gICAgICBoYXM6IE9iamVjdC5mcmVlemUoW1wibWFwcy9yMW0xLmJzcFwiXSksXG4gICAgICBib3RzOiBcImZvcmJpZGRlblwiLFxuICAgICAgZGlyOiBcInJvZ3VlXCIsXG4gICAgICBsYWJlbDogXCJEaXNzb2x1dGlvbiBvZiBFdGVybml0eVwiLFxuICAgIH0pLFxuICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgaGFzOiBPYmplY3QuZnJlZXplKFtcIm1hcHMvZTJtMS5ic3BcIl0pLFxuICAgICAgbGFja3M6IE9iamVjdC5mcmVlemUoW1wicHJvZ3MuZGF0XCJdKSxcbiAgICAgIGJvdHM6IFwiZm9yYmlkZGVuXCIsXG4gICAgICBkaXI6IFwiaWQxXCIsXG4gICAgICBsYWJlbDogXCJRdWFrZSAocmVnaXN0ZXJlZClcIixcbiAgICB9KSxcbiAgICAvLyBpZDEncyBwYWswLnBhaywgdGhlIHNoYXJld2FyZSBlcGlzb2RlJ3MgcGFrIChMaWJyZVF1YWtlIGhhcyBscV8gbWFwcylcbiAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgIGhhczogT2JqZWN0LmZyZWV6ZShbXCJwcm9ncy5kYXRcIiwgXCJtYXBzL2UxbTEuYnNwXCJdKSxcbiAgICAgIGJvdHM6IFwiZm9yYmlkZGVuXCIsXG4gICAgICBkaXI6IFwiaWQxL3BhazBcIixcbiAgICAgIGxhYmVsOiBcIlF1YWtlIChwYWswLnBhaylcIixcbiAgICB9KSxcbiAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgIGhhczogT2JqZWN0LmZyZWV6ZShbXCJtYXBzL2U1bTEuYnNwXCJdKSxcbiAgICAgIGJvdHM6IFwicmVxdWlyZWRcIixcbiAgICAgIGRpcjogXCJyZXJlbGVhc2UvZG9wYVwiLFxuICAgICAgbGFiZWw6IFwiRGltZW5zaW9uIG9mIHRoZSBQYXN0XCIsXG4gICAgfSksXG4gICAgT2JqZWN0LmZyZWV6ZSh7XG4gICAgICBoYXM6IE9iamVjdC5mcmVlemUoW1wibWctZGF3bi5uZm9cIl0pLFxuICAgICAgYm90czogXCJyZXF1aXJlZFwiLFxuICAgICAgZGlyOiBcInJlcmVsZWFzZS9tZzNcIixcbiAgICAgIGxhYmVsOiBcIkRhd24gb2YgdGhlIE1hY2hpbmVcIixcbiAgICB9KSxcbiAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgIGhhczogT2JqZWN0LmZyZWV6ZShbXCJtYXBzL2hvcmRlMS5ic3BcIl0pLFxuICAgICAgYm90czogXCJyZXF1aXJlZFwiLFxuICAgICAgZGlyOiBcInJlcmVsZWFzZS9tZzFcIixcbiAgICAgIGxhYmVsOiBcIkRpbWVuc2lvbiBvZiB0aGUgTWFjaGluZVwiLFxuICAgIH0pLFxuICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgaGFzOiBPYmplY3QuZnJlZXplKFtcIm1hcHMvY3RmMS5ic3BcIl0pLFxuICAgICAgYm90czogXCJyZXF1aXJlZFwiLFxuICAgICAgZGlyOiBcInJlcmVsZWFzZS9jdGZcIixcbiAgICAgIGxhYmVsOiBcIkNhcHR1cmUgdGhlIEZsYWcgKHJlcmVsZWFzZSlcIixcbiAgICB9KSxcbiAgXSksXG4gIHBsYXk6IE9iamVjdC5mcmVlemUoe1xuICAgIGxpYnJlUXVha2U6IE9iamVjdC5mcmVlemUoe1xuICAgICAgbGFiZWw6IFwiTGlicmVRdWFrZVwiLFxuICAgICAgcXVlcnk6IFwiP2Jhc2U9bGlicmVxdWFrZVwiLFxuICAgIH0pLFxuICAgIGJhc2VSZWdpc3RlcmVkOiBPYmplY3QuZnJlZXplKHtcbiAgICAgIGxhYmVsOiBcIlF1YWtlIChyZWdpc3RlcmVkKVwiLFxuICAgICAgcXVlcnk6IFwiP2Jhc2U9aWQxXCIsXG4gICAgfSksXG4gICAgYmFzZVNoYXJld2FyZTogT2JqZWN0LmZyZWV6ZSh7XG4gICAgICBsYWJlbDogXCJRdWFrZSAoc2hhcmV3YXJlKVwiLFxuICAgICAgcXVlcnk6IFwiP2Jhc2U9aWQxXCIsXG4gICAgfSksXG4gICAgbWlzc2lvblBhY2tzOiBPYmplY3QuZnJlZXplKFtcbiAgICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgICBkaXI6IFwiaGlwbm90aWNcIixcbiAgICAgICAgbGFiZWw6IFwiU2NvdXJnZSBvZiBBcm1hZ29uXCIsXG4gICAgICAgIHF1ZXJ5OiBcIj9nYW1lPWhpcG5vdGljXCIsXG4gICAgICB9KSxcbiAgICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgICBkaXI6IFwicm9ndWVcIixcbiAgICAgICAgbGFiZWw6IFwiRGlzc29sdXRpb24gb2YgRXRlcm5pdHlcIixcbiAgICAgICAgcXVlcnk6IFwiP2dhbWU9cm9ndWVcIixcbiAgICAgIH0pLFxuICAgIF0pLFxuICAgIG5hbWVkTW9kczogT2JqZWN0LmZyZWV6ZSh7XG4gICAgICBxdW90aDogXCJRdW90aFwiLFxuICAgIH0pLFxuICAgIHJlcmVsZWFzZTogT2JqZWN0LmZyZWV6ZSh7XG4gICAgICBkaXI6IFwicmVyZWxlYXNlL2lkMVwiLFxuICAgICAgbGFiZWw6IFwiUXVha2UgKDIwMjEgcmVyZWxlYXNlKVwiLFxuICAgICAgcXVlcnk6IFwiP2Jhc2U9cmVyZWxlYXNlXCIsXG4gICAgfSksXG4gICAgcmVyZWxlYXNlQWRkb25zOiBPYmplY3QuZnJlZXplKFtcbiAgICAgIE9iamVjdC5mcmVlemUoe1xuICAgICAgICBkaXI6IFwicmVyZWxlYXNlL2hpcG5vdGljXCIsXG4gICAgICAgIGxhYmVsOiBcIlNjb3VyZ2Ugb2YgQXJtYWdvbiAocmVyZWxlYXNlKVwiLFxuICAgICAgICBxdWVyeTogXCI/YmFzZT1yZXJlbGVhc2UmZ2FtZT1oaXBub3RpY1wiLFxuICAgICAgfSksXG4gICAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgICAgZGlyOiBcInJlcmVsZWFzZS9yb2d1ZVwiLFxuICAgICAgICBsYWJlbDogXCJEaXNzb2x1dGlvbiBvZiBFdGVybml0eSAocmVyZWxlYXNlKVwiLFxuICAgICAgICBxdWVyeTogXCI/YmFzZT1yZXJlbGVhc2UmZ2FtZT1yb2d1ZVwiLFxuICAgICAgfSksXG4gICAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgICAgZGlyOiBcInJlcmVsZWFzZS9tZzFcIixcbiAgICAgICAgbGFiZWw6IFwiRGltZW5zaW9uIG9mIHRoZSBNYWNoaW5lXCIsXG4gICAgICAgIHF1ZXJ5OiBcIj9iYXNlPXJlcmVsZWFzZSZnYW1lPW1nMVwiLFxuICAgICAgfSksXG4gICAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgICAgZGlyOiBcInJlcmVsZWFzZS9tZzNcIixcbiAgICAgICAgbGFiZWw6IFwiRGF3biBvZiB0aGUgTWFjaGluZVwiLFxuICAgICAgICBxdWVyeTogXCI/YmFzZT1yZXJlbGVhc2UmZ2FtZT1tZzNcIixcbiAgICAgIH0pLFxuICAgICAgT2JqZWN0LmZyZWV6ZSh7XG4gICAgICAgIGRpcjogXCJyZXJlbGVhc2UvZG9wYVwiLFxuICAgICAgICBsYWJlbDogXCJEaW1lbnNpb24gb2YgdGhlIFBhc3RcIixcbiAgICAgICAgcXVlcnk6IFwiP2Jhc2U9cmVyZWxlYXNlJmdhbWU9ZG9wYVwiLFxuICAgICAgfSksXG4gICAgICBPYmplY3QuZnJlZXplKHtcbiAgICAgICAgZGlyOiBcInJlcmVsZWFzZS9jdGZcIixcbiAgICAgICAgbGFiZWw6IFwiQ2FwdHVyZSB0aGUgRmxhZyAocmVyZWxlYXNlKVwiLFxuICAgICAgICBxdWVyeTogXCI/YmFzZT1yZXJlbGVhc2UmZ2FtZT1jdGZcIixcbiAgICAgIH0pLFxuICAgIF0pLFxuICB9KSxcbiAgaW50cm86IE9iamVjdC5mcmVlemUoe1xuICAgIGdhbWVMYWJlbHM6IE9iamVjdC5mcmVlemUoe1xuICAgICAgaGlwbm90aWM6IFwiU2NvdXJnZSBvZiBBcm1hZ29uXCIsXG4gICAgICByb2d1ZTogXCJEaXNzb2x1dGlvbiBvZiBFdGVybml0eVwiLFxuICAgICAgcXVvdGg6IFwiUXVvdGhcIixcbiAgICAgIG1nMTogXCJEaW1lbnNpb24gb2YgdGhlIE1hY2hpbmVcIixcbiAgICAgIG1nMzogXCJEYXduIG9mIHRoZSBNYWNoaW5lXCIsXG4gICAgICBkb3BhOiBcIkRpbWVuc2lvbiBvZiB0aGUgUGFzdFwiLFxuICAgICAgY3RmOiBcIkNhcHR1cmUgdGhlIEZsYWdcIixcbiAgICB9KSxcbiAgICB0aXRsZXM6IE9iamVjdC5mcmVlemUoe1xuICAgICAgcmVyZWxlYXNlOiBcIlF1YWtlICgyMDIxIHJlcmVsZWFzZSlcIixcbiAgICAgIGxpYnJlUXVha2U6IFwiTGlicmVRdWFrZVwiLFxuICAgICAgZGVmYXVsdEdhbWU6IFwiUXVha2VcIixcbiAgICB9KSxcbiAgICBsaWJyZVF1YWtlOiBPYmplY3QuZnJlZXplKHtcbiAgICAgIGFib3V0OiBcIkEgZnVsbCBmcmVlIGdhbWUgbWFkZSBmb3IgUXVha2UncyBlbmdpbmUuXCIsXG4gICAgICBsaWNlbmNlOlxuICAgICAgICBcIkl0cyBhcnQgaXMgdW5kZXIgdGhlIEJTRCAzLWNsYXVzZSBsaWNlbmNlIGFuZCBpdHMgUXVha2VDIHVuZGVyIHRoZSBcIiArXG4gICAgICAgIFwiR1BMLTIuXCIsXG4gICAgICB1cmw6IFwiaHR0cHM6Ly9naXRodWIuY29tL2xhdmVuZGVyZG90cGV0L0xpYnJlUXVha2VcIixcbiAgICB9KSxcbiAgICBmaWxlc0hlbHA6IE9iamVjdC5mcmVlemUoW1xuICAgICAgXCJRdWFrZTogcGFrMC5wYWsgYW5kIHBhazEucGFrIGZyb20gaXRzIGlkMSBmb2xkZXIuIE1pc3Npb24gcGFja3MgYW5kIFwiICtcbiAgICAgIFwibW9kcyBuZWVkIHRob3NlIHRvby4gVGhlIDIwMjEgcmVyZWxlYXNlIGhhcyBwYWtzIG9mIGl0cyBvd24uXCIsXG4gICAgXSksXG4gICAgbmVlZHM6IE9iamVjdC5mcmVlemUoe1xuICAgICAgYmFzZTogXCJwYWswLnBhayBmcm9tIHlvdXIgY29weSBvZiBRdWFrZVwiLFxuICAgICAgcmVnaXN0ZXJlZDogXCJwYWswLnBhayBhbmQgcGFrMS5wYWsgZnJvbSB5b3VyIGNvcHkgb2YgUXVha2VcIixcbiAgICAgIHJlcmVsZWFzZTogXCJ0aGUgcGFrcyBvZiB0aGUgMjAyMSByZXJlbGVhc2VcIixcbiAgICB9KSxcbiAgfSksXG59KTtcbiIsIi8qKlxuICogMTYtYml0IG5vbi1yZWZsZWN0ZWQgQ0NJVFQgQ1JDIGNoZWNrc3VtcyAocG9seW5vbWlhbCBgMHgxMDIxYCwgaW5pdCBgMHhmZmZmYCxcbiAqIGZpbmFsIFhPUiBgMHgwMDAwYCkgdXNlZCBmb3IgYHByb2dzLmRhdGAgYW5kIHBhayBpbnRlZ3JpdHkgY2hlY2tzLlxuICpcbiAqIE9yaWdpbjogV2luUXVha2UvY3JjLmNcbiAqXG4gKiBAbW9kdWxlXG4gKi9cblxuY29uc3QgQ1JDX0lOSVRfVkFMVUUgPSAweGZmZmY7XG5jb25zdCBDUkNfWE9SX1ZBTFVFID0gMHgwMDAwO1xuXG4vLyBBIHRhYmxlIGtlcHQgaW4gcm93czogZGVubyBmbXQgd291bGQgZ2l2ZSBlYWNoIGVudHJ5IGl0cyBvd24gbGluZVxuLy8gZGVuby1mbXQtaWdub3JlXG5jb25zdCBjcmN0YWJsZSA9IG5ldyBVaW50MTZBcnJheSggW1xuXHQweDAwMDAsIDB4MTAyMSwgMHgyMDQyLCAweDMwNjMsIDB4NDA4NCwgMHg1MGE1LCAweDYwYzYsIDB4NzBlNyxcblx0MHg4MTA4LCAweDkxMjksIDB4YTE0YSwgMHhiMTZiLCAweGMxOGMsIDB4ZDFhZCwgMHhlMWNlLCAweGYxZWYsXG5cdDB4MTIzMSwgMHgwMjEwLCAweDMyNzMsIDB4MjI1MiwgMHg1MmI1LCAweDQyOTQsIDB4NzJmNywgMHg2MmQ2LFxuXHQweDkzMzksIDB4ODMxOCwgMHhiMzdiLCAweGEzNWEsIDB4ZDNiZCwgMHhjMzljLCAweGYzZmYsIDB4ZTNkZSxcblx0MHgyNDYyLCAweDM0NDMsIDB4MDQyMCwgMHgxNDAxLCAweDY0ZTYsIDB4NzRjNywgMHg0NGE0LCAweDU0ODUsXG5cdDB4YTU2YSwgMHhiNTRiLCAweDg1MjgsIDB4OTUwOSwgMHhlNWVlLCAweGY1Y2YsIDB4YzVhYywgMHhkNThkLFxuXHQweDM2NTMsIDB4MjY3MiwgMHgxNjExLCAweDA2MzAsIDB4NzZkNywgMHg2NmY2LCAweDU2OTUsIDB4NDZiNCxcblx0MHhiNzViLCAweGE3N2EsIDB4OTcxOSwgMHg4NzM4LCAweGY3ZGYsIDB4ZTdmZSwgMHhkNzlkLCAweGM3YmMsXG5cdDB4NDhjNCwgMHg1OGU1LCAweDY4ODYsIDB4NzhhNywgMHgwODQwLCAweDE4NjEsIDB4MjgwMiwgMHgzODIzLFxuXHQweGM5Y2MsIDB4ZDllZCwgMHhlOThlLCAweGY5YWYsIDB4ODk0OCwgMHg5OTY5LCAweGE5MGEsIDB4YjkyYixcblx0MHg1YWY1LCAweDRhZDQsIDB4N2FiNywgMHg2YTk2LCAweDFhNzEsIDB4MGE1MCwgMHgzYTMzLCAweDJhMTIsXG5cdDB4ZGJmZCwgMHhjYmRjLCAweGZiYmYsIDB4ZWI5ZSwgMHg5Yjc5LCAweDhiNTgsIDB4YmIzYiwgMHhhYjFhLFxuXHQweDZjYTYsIDB4N2M4NywgMHg0Y2U0LCAweDVjYzUsIDB4MmMyMiwgMHgzYzAzLCAweDBjNjAsIDB4MWM0MSxcblx0MHhlZGFlLCAweGZkOGYsIDB4Y2RlYywgMHhkZGNkLCAweGFkMmEsIDB4YmQwYiwgMHg4ZDY4LCAweDlkNDksXG5cdDB4N2U5NywgMHg2ZWI2LCAweDVlZDUsIDB4NGVmNCwgMHgzZTEzLCAweDJlMzIsIDB4MWU1MSwgMHgwZTcwLFxuXHQweGZmOWYsIDB4ZWZiZSwgMHhkZmRkLCAweGNmZmMsIDB4YmYxYiwgMHhhZjNhLCAweDlmNTksIDB4OGY3OCxcblx0MHg5MTg4LCAweDgxYTksIDB4YjFjYSwgMHhhMWViLCAweGQxMGMsIDB4YzEyZCwgMHhmMTRlLCAweGUxNmYsXG5cdDB4MTA4MCwgMHgwMGExLCAweDMwYzIsIDB4MjBlMywgMHg1MDA0LCAweDQwMjUsIDB4NzA0NiwgMHg2MDY3LFxuXHQweDgzYjksIDB4OTM5OCwgMHhhM2ZiLCAweGIzZGEsIDB4YzMzZCwgMHhkMzFjLCAweGUzN2YsIDB4ZjM1ZSxcblx0MHgwMmIxLCAweDEyOTAsIDB4MjJmMywgMHgzMmQyLCAweDQyMzUsIDB4NTIxNCwgMHg2Mjc3LCAweDcyNTYsXG5cdDB4YjVlYSwgMHhhNWNiLCAweDk1YTgsIDB4ODU4OSwgMHhmNTZlLCAweGU1NGYsIDB4ZDUyYywgMHhjNTBkLFxuXHQweDM0ZTIsIDB4MjRjMywgMHgxNGEwLCAweDA0ODEsIDB4NzQ2NiwgMHg2NDQ3LCAweDU0MjQsIDB4NDQwNSxcblx0MHhhN2RiLCAweGI3ZmEsIDB4ODc5OSwgMHg5N2I4LCAweGU3NWYsIDB4Zjc3ZSwgMHhjNzFkLCAweGQ3M2MsXG5cdDB4MjZkMywgMHgzNmYyLCAweDA2OTEsIDB4MTZiMCwgMHg2NjU3LCAweDc2NzYsIDB4NDYxNSwgMHg1NjM0LFxuXHQweGQ5NGMsIDB4Yzk2ZCwgMHhmOTBlLCAweGU5MmYsIDB4OTljOCwgMHg4OWU5LCAweGI5OGEsIDB4YTlhYixcblx0MHg1ODQ0LCAweDQ4NjUsIDB4NzgwNiwgMHg2ODI3LCAweDE4YzAsIDB4MDhlMSwgMHgzODgyLCAweDI4YTMsXG5cdDB4Y2I3ZCwgMHhkYjVjLCAweGViM2YsIDB4ZmIxZSwgMHg4YmY5LCAweDliZDgsIDB4YWJiYiwgMHhiYjlhLFxuXHQweDRhNzUsIDB4NWE1NCwgMHg2YTM3LCAweDdhMTYsIDB4MGFmMSwgMHgxYWQwLCAweDJhYjMsIDB4M2E5Mixcblx0MHhmZDJlLCAweGVkMGYsIDB4ZGQ2YywgMHhjZDRkLCAweGJkYWEsIDB4YWQ4YiwgMHg5ZGU4LCAweDhkYzksXG5cdDB4N2MyNiwgMHg2YzA3LCAweDVjNjQsIDB4NGM0NSwgMHgzY2EyLCAweDJjODMsIDB4MWNlMCwgMHgwY2MxLFxuXHQweGVmMWYsIDB4ZmYzZSwgMHhjZjVkLCAweGRmN2MsIDB4YWY5YiwgMHhiZmJhLCAweDhmZDksIDB4OWZmOCxcblx0MHg2ZTE3LCAweDdlMzYsIDB4NGU1NSwgMHg1ZTc0LCAweDJlOTMsIDB4M2ViMiwgMHgwZWQxLCAweDFlZjBcbl0gKTtcblxuLyoqXG4gKiBSZXR1cm5zIHRoZSBpbml0aWFsIDE2LWJpdCBDQ0lUVCBDUkMgYWNjdW11bGF0b3IgdmFsdWUgKGAweGZmZmZgKS5cbiAqIEBzZWUgV2luUXVha2UvY3JjLmMgQ1JDX0luaXRcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyY0luaXQoKTogbnVtYmVyIHtcbiAgcmV0dXJuIENSQ19JTklUX1ZBTFVFO1xufVxuXG4vKipcbiAqIFVwZGF0ZXMgcnVubmluZyBgY3JjdmFsdWVgIHdpdGggb25lIGJ5dGUgYGRhdGFgIGFuZCByZXR1cm5zIHRoZSBuZXcgMTYtYml0IGFjY3VtdWxhdG9yLlxuICogQHNlZSBXaW5RdWFrZS9jcmMuYyBDUkNfUHJvY2Vzc0J5dGVcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyY1Byb2Nlc3NCeXRlKGNyY3ZhbHVlOiBudW1iZXIsIGRhdGE6IG51bWJlcik6IG51bWJlciB7XG4gIHJldHVybiAoKGNyY3ZhbHVlIDw8IDgpIF4gY3JjdGFibGVbKChjcmN2YWx1ZSA+Pj4gOCkgXiBkYXRhKSAmIDB4ZmZdKSAmXG4gICAgMHhmZmZmO1xufVxuXG4vKipcbiAqIEZpbmFsaXplcyBhIHJ1bm5pbmcgMTYtYml0IENSQyBhY2N1bXVsYXRvciBieSBhcHBseWluZyBgQ1JDX1hPUl9WQUxVRWAuXG4gKiBAc2VlIFdpblF1YWtlL2NyYy5jIENSQ19WYWx1ZVxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JjVmFsdWUoY3JjdmFsdWU6IG51bWJlcik6IG51bWJlciB7XG4gIHJldHVybiBjcmN2YWx1ZSBeIENSQ19YT1JfVkFMVUU7XG59XG5cbi8qKlxuICogQ29tcHV0ZXMgdGhlIGZpbmFsaXplZCAxNi1iaXQgQ0NJVFQgQ1JDIG92ZXIgYGRhdGFbc3RhcnQgLi4gZW5kKWAgd2l0aCB6ZXJvXG4gKiBhbGxvY2F0aW9ucy5cbiAqIEBzZWUgUVcvY2xpZW50L2NyYy5jIENSQ19CbG9ja1xuICovXG5leHBvcnQgZnVuY3Rpb24gY3JjQmxvY2soXG4gIGRhdGE6IFVpbnQ4QXJyYXksXG4gIHN0YXJ0ID0gMCxcbiAgZW5kOiBudW1iZXIgPSBkYXRhLmxlbmd0aCxcbik6IG51bWJlciB7XG4gIGNvbnN0IGZyb20gPSBzdGFydCA8IDAgPyAwIDogc3RhcnQ7XG4gIGNvbnN0IHRvID0gZW5kID4gZGF0YS5sZW5ndGggPyBkYXRhLmxlbmd0aCA6IGVuZDtcbiAgbGV0IGNyYyA9IENSQ19JTklUX1ZBTFVFO1xuICBmb3IgKGxldCBpID0gZnJvbTsgaSA8IHRvOyBpKyspIHtcbiAgICBjcmMgPSAoKGNyYyA8PCA4KSBeIGNyY3RhYmxlWygoY3JjID4+PiA4KSBeIGRhdGFbaV0pICYgMHhmZl0pICYgMHhmZmZmO1xuICB9XG4gIHJldHVybiBjcmMgXiBDUkNfWE9SX1ZBTFVFO1xufVxuIiwiLyoqXG4gKiBRdWFrZSBQQUNLIChgLnBha2ApIGJpbmFyeSBmb3JtYXQgcmVjb3JkcywgdmFsaWRhdGlvbiwgZGlyZWN0b3J5IHBhcnNpbmcsXG4gKiBMYXRpbi0xIHN0cmluZyBkZWNvZGluZywgZW50aXR5LWx1bXAgQ1JDIG5hbWluZywgYW5kIHR5cGVkIGBQYWtFcnJvcmAuXG4gKlxuICogT3JpZ2luOiBJY2FybzsgV2luUXVha2UvY29tbW9uLmM7IFF1YWtlU3Bhc20gUXVha2UvY29tbW9uLmM7IElyb253YWlsIFF1YWtlL2NvbW1vbi5jXG4gKlxuICogQG1vZHVsZVxuICovXG5cbmltcG9ydCB7IGNyY0Jsb2NrIH0gZnJvbSBcIi4uL3V0aWwvY3JjLnRzXCI7XG5cbi8qKiBNYXhpbXVtIG51bWJlciBvZiBkaXJlY3RvcnkgZW50cmllcyBwZXJtaXR0ZWQgaW4gYSBzaW5nbGUgYC5wYWtgIGZpbGUgKGBjb21tb24uY2ApLiAqL1xuZXhwb3J0IGNvbnN0IE1BWF9GSUxFU19JTl9QQUNLID0gMjA0ODtcblxuLyoqIERpcmVjdG9yeSBlbnRyeSBjb3VudCBvZiBpZCBTb2Z0d2FyZSdzIG9yaWdpbmFsIHNoYXJld2FyZS9yZWdpc3RlcmVkIGBpZDEvcGFrMC5wYWtgLiAqL1xuZXhwb3J0IGNvbnN0IFBBSzBfQ09VTlQgPSAzMzk7XG5cbi8qKiAxNi1iaXQgQ0NJVFQgQ1JDIG9mIGlkIFNvZnR3YXJlJ3Mgb3JpZ2luYWwgYGlkMS9wYWswLnBha2AgZGlyZWN0b3J5LiAqL1xuZXhwb3J0IGNvbnN0IFBBSzBfQ1JDID0gMzI5ODE7XG5cbi8qKlxuICogTm90IGluIGlkJ3MgYGNvbW1vbi5jYC4gT25lLWxpbmUgZmlsZSBpbiBhIHBhayB0aGF0IG5hbWVzIHRoZSBnYW1lIG1vZHVsZVxuICogaXRzIGNvbnRlbnQgcGxheXMgd2l0aCAoYGNvbUdhbWVNb2R1bGVOYW1lYCkuIEluIHRoZSBiYXNlJ3Mgb3duIGBwYWswLnBha2BcbiAqIGl0IGFsc28gZGVjbGFyZXMgdGhhdCB0aGUgYmFzZSBpcyBub3QgaWQncyBkYXRhIChgY29tQmFzZUlzT3duRGF0YWApLlxuICovXG5leHBvcnQgY29uc3QgR0FNRV9NT0RVTEVfRklMRSA9IFwiaWNhcm8tbW9kdWxlLnR4dFwiO1xuXG4vKipcbiAqIE5vdCBpbiBhbnkgZW5naW5lLiBUaGUgbGlzdGluZyBvZiBhIGdhbWUgZGlyZWN0b3J5J3MgbG9vc2UgZmlsZXMgdGhhdCBhIHdlYlxuICogc2VydmVyIGFuc3dlcnMgYXQgYDxkaXI+L2ljYXJvLWZpbGVzLmpzb25gLCBhcyBge1wiZmlsZXNcIjogW1tuYW1lLCBzaXplXSxcbiAqIC4uLl19YCB3aXRoIG5hbWVzIHJlbGF0aXZlIHRvIHRoZSBkaXJlY3Rvcnk6IEhUVFAgY2FuJ3QgbGlzdCBhIGZvbGRlciwgYW5kXG4gKiB3aXRob3V0IGl0IGEgbG9vc2UgZmlsZSB0aGF0IHNob3VsZCByZXBsYWNlIGEgcGFrJ3Mgd291bGQgY29zdCBhIHJlcXVlc3QgcGVyXG4gKiBmaWxlLiBXaXRoIGBcImFsbFBha3NcIjogdHJ1ZWAgaXQgYWxzbyBuYW1lcyBldmVyeSBwYWsgYXQgdGhlIHRvcCBvZiB0aGVcbiAqIGRpcmVjdG9yeSwgYW5kIG5vIG90aGVyIGBwYWtOLnBha2AgaXMgYXNrZWQgZm9yLlxuICogYHNyYy9wbGF0Zm9ybS9kZW5vL3NlcnZlX2ZpbGVzLnRzYCBgU0VSVkVfTE9PU0VfTElTVElOR2AgaXMgdGhlIGRldiBzZXJ2ZXInc1xuICogY29weS5cbiAqL1xuZXhwb3J0IGNvbnN0IExPT1NFX0xJU1RJTkdfRklMRSA9IFwiaWNhcm8tZmlsZXMuanNvblwiO1xuXG4vKiogVGhlIGZpbGUgaW4gYSBnYW1lIGRpcmVjdG9yeSB0aGF0IG5hbWVzIHBha3MgdG8gbW91bnQgYmVsb3cgaXRzXG4gKiBgcGFrTi5wYWtgIChgUXVha2VzcGFzbS1TcGlrZWRgIGBjb21BZGRHYW1lRGlyZWN0b3J5YCkuICovXG5leHBvcnQgY29uc3QgUEFLX0xJU1RfRklMRSA9IFwicGFrLmxzdFwiO1xuXG4vKipcbiAqIGBwYXRoSWRgIGFzc2lnbmVkIHRvIHRoZSBiYXNlIGdhbWUgZGlyZWN0b3J5J3MgcGFrczogZXZlcnkgZW50cnkgcG9pbnRcbiAqIG1vdW50cyB0aGUgYmFzZSBmaXJzdCwgYW5kIHN1YnNlcXVlbnQgZ2FtZSBkaXJlY3RvcmllcyByZWNlaXZlIGhpZ2hlciBJRHMuXG4gKi9cbmV4cG9ydCBjb25zdCBCQVNFX1BBVEhfSUQgPSAxO1xuXG4vKiogUHJvZ3Jlc3MgY2FsbGJhY2sgZm9yIGEgcGFrIGxvYWQgb3IgZmV0Y2gsIHJlY2VpdmluZyBhIGZyYWN0aW9uIGZyb20gYDBgIHRvIGAxYC4gKi9cbmV4cG9ydCB0eXBlIENvbVByb2dyZXNzID0gKGZyYWN0aW9uOiBudW1iZXIpID0+IHZvaWQ7XG5cbi8qKiBWYWxpZGF0aW9uIGZhaWx1cmUgY29kZXMgcmV0dXJuZWQgYnkgYHZhbGlkYXRlUGFja2AuICovXG50eXBlIFBha1ZhbGlkYXRpb25Db2RlID1cbiAgfCBcIm5vdF9wYWNrZmlsZVwiXG4gIHwgXCJiYWRfZGlyZWN0b3J5XCJcbiAgfCBcInRvb19tYW55X2ZpbGVzXCJcbiAgfCBcImZpbGVfb3V0c2lkZV9wYWtcIjtcblxuLyoqIE1hY2hpbmUtcmVhZGFibGUgZXJyb3IgY29kZXMgY2FycmllZCBieSBgUGFrRXJyb3JgLiAqL1xuZXhwb3J0IHR5cGUgUGFrRXJyb3JDb2RlID1cbiAgfCBQYWtWYWxpZGF0aW9uQ29kZVxuICB8IFwidW5yZWFkYWJsZVwiXG4gIHwgXCJub3RfbGF6eVwiXG4gIHwgXCJodHRwX3JhbmdlXCJcbiAgfCBcInNob3J0X3JlYWRcIlxuICB8IFwidW5leHBlY3RlZF9lb2ZcIjtcblxuLyoqXG4gKiBUeXBlZCBlcnJvciBjbGFzcyB0aHJvd24gZm9yIGAucGFrYCBmb3JtYXQgdmlvbGF0aW9ucywgZGlyZWN0b3J5IGJvdW5kc1xuICogZmFpbHVyZXMsIGFuZCBsYXp5IGJ5dGUtcmFuZ2UgcmVhZCBlcnJvcnMuXG4gKi9cbmV4cG9ydCBjbGFzcyBQYWtFcnJvciBleHRlbmRzIEVycm9yIHtcbiAgLyoqIE1hY2hpbmUtcmVhZGFibGUgZmFpbHVyZSBjbGFzc2lmaWNhdGlvbi4gKi9cbiAgcmVhZG9ubHkgY29kZTogUGFrRXJyb3JDb2RlO1xuXG4gIC8qKiBDcmVhdGVzIGEgYFBha0Vycm9yYCB3aXRoIGEgc3RydWN0dXJlZCBgY29kZWAgYW5kIGh1bWFuLXJlYWRhYmxlIGBtZXNzYWdlYC4gKi9cbiAgY29uc3RydWN0b3IoY29kZTogUGFrRXJyb3JDb2RlLCBtZXNzYWdlOiBzdHJpbmcpIHtcbiAgICBzdXBlcihtZXNzYWdlKTtcbiAgICB0aGlzLm5hbWUgPSBcIlBha0Vycm9yXCI7XG4gICAgdGhpcy5jb2RlID0gY29kZTtcbiAgfVxufVxuXG4vKipcbiAqIE5vdCBpbiBDOiByZWFkcyBgZS5tZXNzYWdlYCBmb3IgYSBjYXVnaHQgdmFsdWUgYXMgcGxhaW4gSmF2YVNjcmlwdCBkb2VzOlxuICogYSBgbnVsbGAgb3IgYHVuZGVmaW5lZGAgdmFsdWUgdGhyb3dzIGEgYFR5cGVFcnJvcmAgKHNvIGEgcmVqZWN0aW9uIHdpdGggbm9cbiAqIHZhbHVlIHN0aWxsIGVzY2FwZXMgdGhlIGNhdGNoIHRoYXQgcmVhZHMgaXQpLCBhbmQgYW55dGhpbmcgZWxzZSB3aXRob3V0IGFcbiAqIGBtZXNzYWdlYCBwcm9wZXJ0eSB5aWVsZHMgYHVuZGVmaW5lZGAuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb21FcnJvck1lc3NhZ2UoZTogdW5rbm93bik6IHVua25vd24ge1xuICBpZiAoZSA9PT0gbnVsbCB8fCBlID09PSB1bmRlZmluZWQpIHtcbiAgICB0aHJvdyBuZXcgVHlwZUVycm9yKFxuICAgICAgXCJDYW5ub3QgcmVhZCBwcm9wZXJ0aWVzIG9mIFwiICsgZSArIFwiIChyZWFkaW5nICdtZXNzYWdlJylcIixcbiAgICApO1xuICB9XG4gIHJldHVybiB0eXBlb2YgZSA9PT0gXCJvYmplY3RcIiAmJiBcIm1lc3NhZ2VcIiBpbiBlID8gZS5tZXNzYWdlIDogdW5kZWZpbmVkO1xufVxuXG4vKipcbiAqIE5vdCBpbiBDOiByZWFkcyBhIGJ5dGUgcmFuZ2Ugb2YgYSBsYXppbHkgb3BlbmVkIHBhayAoYGNvbUZldGNoUGFrYCkuIERlbm9cbiAqIGFsc28gcmVhZHMgb25lIHN5bmNocm9ub3VzbHkgZnJvbSBkaXNrIHZpYSBgcmVhZFN5bmNgLlxuICovXG5leHBvcnQgaW50ZXJmYWNlIFBha1JlYWRlciB7XG4gIC8qKiBBc3luY2hyb25vdXNseSByZWFkcyBgbGVuYCBieXRlcyBzdGFydGluZyBhdCBieXRlIG9mZnNldCBgcG9zYC4gKi9cbiAgcmVhZDogKHBvczogbnVtYmVyLCBsZW46IG51bWJlcikgPT4gUHJvbWlzZTxVaW50OEFycmF5PjtcbiAgLyoqIFN5bmNocm9ub3VzbHkgcmVhZHMgYGxlbmAgYnl0ZXMgKGEgZmlsZSBpbiBEZW5vLCBhIEJsb2IgaW4gYSBXb3JrZXIpLCBvciBgbnVsbGAgd2hlbiBhc3luYy1vbmx5LiAqL1xuICByZWFkU3luYzogKChwb3M6IG51bWJlciwgbGVuOiBudW1iZXIpID0+IFVpbnQ4QXJyYXkpIHwgbnVsbDtcbn1cblxuLyoqIEEgcGFrIHJlYWRlciB0aGF0IHN1cHBvcnRzIHN5bmNocm9ub3VzIGJ5dGUtcmFuZ2UgcmVhZHMuICovXG5leHBvcnQgaW50ZXJmYWNlIFBha1N5bmNSZWFkZXIgZXh0ZW5kcyBQYWtSZWFkZXIge1xuICAvKiogU3luY2hyb25vdXNseSByZWFkcyBgbGVuYCBieXRlcyBzdGFydGluZyBhdCBieXRlIG9mZnNldCBgcG9zYC4gKi9cbiAgcmVhZFN5bmM6IChwb3M6IG51bWJlciwgbGVuOiBudW1iZXIpID0+IFVpbnQ4QXJyYXk7XG59XG5cbi8qKlxuICogU2luZ2xlIGRpcmVjdG9yeSBlbnRyeSBpbnNpZGUgYSBgLnBha2AgYXJjaGl2ZSAoYFdpblF1YWtlL2NvbW1vbi5jYFxuICogYHBhY2tmaWxlX3RgKS4gRmllbGRzIHVzZSBgZGVjbGFyZWAgdG8gcHJlc2VydmUgVjggaGlkZGVuLWNsYXNzIGxheW91dC5cbiAqIEBzZWUgV2luUXVha2UvY29tbW9uLmMgcGFja2ZpbGVfdFxuICovXG5leHBvcnQgY2xhc3MgUGFja2ZpbGUge1xuICAvKiogTG93ZXItY2FzZSB2aXJ0dWFsIHBhdGggaW5zaWRlIHRoZSBwYWsgKHVwIHRvIDU2IGJ5dGVzIG9uIGRpc2spLiAqL1xuICBkZWNsYXJlIG5hbWU6IHN0cmluZztcbiAgLyoqIEJ5dGUgb2Zmc2V0IG9mIHRoZSBlbnRyeSBwYXlsb2FkIHdpdGhpbiB0aGUgcGFrIGZpbGUuICovXG4gIGRlY2xhcmUgZmlsZXBvczogbnVtYmVyO1xuICAvKiogQnl0ZSBsZW5ndGggb2YgdGhlIGVudHJ5IHBheWxvYWQuICovXG4gIGRlY2xhcmUgZmlsZWxlbjogbnVtYmVyO1xuICAvKiogRW50cnkgYnl0ZXMgb25jZSBmZXRjaGVkIGZyb20gYSBsYXppbHkgb3BlbmVkIHBhaywgb3IgYG51bGxgLiAqL1xuICBkZWNsYXJlIGRhdGE6IFVpbnQ4QXJyYXkgfCBudWxsO1xuICAvKiogTGVmdCBmb3IgYGVuc3VyZUZpbGVgIGJ5IGEgcGFnZSB0aGF0IG9wZW5lZCB0aGUgcGFrIHRvIGhvbGQgbGl0dGxlLiAqL1xuICBkZWNsYXJlIG9uRGVtYW5kOiBib29sZWFuO1xuXG4gIC8qKiBDcmVhdGVzIGFuIGVtcHR5IGRpcmVjdG9yeSBlbnRyeSByZWNvcmQuICovXG4gIGNvbnN0cnVjdG9yKCkge1xuICAgIHRoaXMubmFtZSA9IFwiXCI7XG4gICAgdGhpcy5maWxlcG9zID0gMDtcbiAgICB0aGlzLmZpbGVsZW4gPSAwO1xuICAgIHRoaXMuZGF0YSA9IG51bGw7XG4gICAgdGhpcy5vbkRlbWFuZCA9IGZhbHNlO1xuICB9XG59XG5cbi8qKlxuICogT3BlbmVkIGAucGFrYCBhcmNoaXZlIGhhbmRsZSwgYmFja2VkIGVpdGhlclxuICogYnkgYW4gaW4tbWVtb3J5IGBBcnJheUJ1ZmZlckxpa2VgIChgZGF0YWApIG9yIGEgbGF6eSBgUGFrUmVhZGVyYCAoYHJlYWRlcmApLlxuICogQHNlZSBXaW5RdWFrZS9jb21tb24uYyBwYWNrX3RcbiAqL1xuZXhwb3J0IGNsYXNzIFBhY2sge1xuICAvKiogRGlzcGxheSBmaWxlbmFtZSBvZiB0aGUgcGFrIChlLmcuIGBcInBhazAucGFrXCJgKS4gKi9cbiAgZGVjbGFyZSBmaWxlbmFtZTogc3RyaW5nO1xuICAvKiogRGlyZWN0b3J5IGVudHJpZXMgcGFyc2VkIGZyb20gdGhlIHBhay4gKi9cbiAgZGVjbGFyZSBmaWxlczogUGFja2ZpbGVbXTtcbiAgLyoqIEVudGlyZSBwYWsgYnl0ZXMgaW4gbWVtb3J5LCBvciBgbnVsbGAgd2hlbiBvcGVuZWQgbGF6aWx5LiAqL1xuICBkZWNsYXJlIGRhdGE6IEFycmF5QnVmZmVyTGlrZSB8IG51bGw7XG4gIC8qKiBCeXRlLXJhbmdlIHJlYWRlciBmb3IgYSBsYXppbHkgb3BlbmVkIHBhaywgb3IgYG51bGxgIHdoZW4gbG9hZGVkIHdob2xlLiAqL1xuICBkZWNsYXJlIHJlYWRlcjogUGFrUmVhZGVyIHwgbnVsbDtcblxuICAvKiogQ3JlYXRlcyBhbiBlbXB0eSBwYWsgaGFuZGxlLiAqL1xuICBjb25zdHJ1Y3RvcigpIHtcbiAgICB0aGlzLmZpbGVuYW1lID0gXCJcIjtcbiAgICB0aGlzLmZpbGVzID0gW107XG4gICAgdGhpcy5kYXRhID0gbnVsbDtcbiAgICB0aGlzLnJlYWRlciA9IG51bGw7XG4gIH1cbn1cblxuLyoqIFJlc3VsdCByZXR1cm5lZCBieSBgY29tRmluZEZpbGVgOiB0aGUgZW50cnkgYnl0ZXMsIGJ5dGUgbGVuZ3RoLCBhbmQgZGlyZWN0b3J5IGBwYXRoSWRgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBDb21GaWxlIHtcbiAgLyoqIEZpbGUgYnl0ZXMgKG1heSB2aWV3IGRpcmVjdGx5IGludG8gdGhlIG93bmluZyBwYWsgYnVmZmVyKS4gKi9cbiAgZGF0YTogVWludDhBcnJheTtcbiAgLyoqIEZpbGUgbGVuZ3RoIGluIGJ5dGVzLiAqL1xuICBzaXplOiBudW1iZXI7XG4gIC8qKlxuICAgKiBTZWFyY2gtcGF0aCBkaXJlY3RvcnkgaWRlbnRpZmllciwgc2hhcmVkIGJ5IGEgZ2FtZSBkaXJlY3RvcnkncyBsb29zZSBmaWxlc1xuICAgKiBhbmQgaXRzIHBha3MgKGAwYCBmb3IgdGhlIGVuZ2luZSBwYWsgYW5kIGxvb3NlIGZpbGVzIG91dHNpZGUgYSBnYW1lXG4gICAqIGRpcmVjdG9yeSkuXG4gICAqL1xuICBwYXRoSWQ6IG51bWJlcjtcbn1cblxuLyoqIE1hcCBlbnRyeSByZXR1cm5lZCBieSBgY29tTGlzdE1hcHNgLiAqL1xuZXhwb3J0IGludGVyZmFjZSBDb21NYXAge1xuICAvKiogTWFwIGJhc2UgbmFtZSB3aXRob3V0IGBtYXBzL2AgcHJlZml4IG9yIGAuYnNwYCBleHRlbnNpb24uICovXG4gIG5hbWU6IHN0cmluZztcbiAgLyoqIFRydWUgd2hlbiB0aGUgbWFwIGV4aXN0cyBvbmx5IGluIHRoZSBiYXNlIGdhbWUgZGlyZWN0b3J5J3MgcGFrcy4gKi9cbiAgYmFzZTogYm9vbGVhbjtcbn1cblxuLyoqIE9wdGlvbmFsIGhvb2tzIHBhc3NlZCB0byBgbG9hZFBhY2tGaWxlYCBhbmQgYGxvYWRQYWNrRGlyZWN0b3J5YC4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgTG9hZFBhY2tPcHRpb25zIHtcbiAgLyoqIENhbGxlZCB3aGVuIHRoZSBsb2FkZWQgcGFrIGRpcmVjdG9yeSBkaWZmZXJzIGZyb20gaWQxJ3Mgb3JpZ2luYWwgYHBhazAucGFrYC4gKi9cbiAgb25Nb2RpZmllZD86ICgpID0+IHZvaWQ7XG4gIC8qKiBPcHRpb25hbCBjb25zb2xlIHByaW50ZiBzaW5rIGZvciBgXCJBZGRlZCBwYWNrZmlsZSAuLi5cImAgbWVzc2FnZXMuICovXG4gIGNvblByaW50Zj86IChmbXQ6IHN0cmluZywgLi4uYXJnczogdW5rbm93bltdKSA9PiB2b2lkO1xuICAvKipcbiAgICogT3B0aW9uYWwgZmF0YWwtZXJyb3IgY2FsbGJhY2sgKHdpcmVkIHRvIGBzeXNFcnJvcmAgYnkgYHNyYy9mcy9nYW1lX2ZpbGVzLnRzYCkuXG4gICAqIFdoZW4gb21pdHRlZCwgdGhyb3dzIGEgYFBha0Vycm9yYCB3aXRoIHRoZSBtYXRjaGluZyBgY29kZWAgYW5kIG1lc3NhZ2UuXG4gICAqL1xuICBmYXRhbEVycm9yPzogKG1lc3NhZ2U6IHN0cmluZywgY29kZTogUGFrRXJyb3JDb2RlKSA9PiBuZXZlcjtcbn1cblxuY29uc3QgTEFUSU4xX0NIVU5LID0gODE5MjtcblxuLyoqXG4gKiBEZWNvZGVzIHJhdyBieXRlcyBhcyBleGFjdCBMYXRpbi0xIChgMC4uMjU1YCBieXRlIHZhbHVlIHRvIFVURi0xNiBjb2RlIHVuaXQpXG4gKiB1c2luZyBjaHVua2VkIGBTdHJpbmcuZnJvbUNoYXJDb2RlYC4gUHJlc2VydmVzIGhpZ2gtYml0IFF1YWtlIGNoYXJzZXQgYnl0ZXNcbiAqIChgMHg4MC4uMHhGRmApIHRoYXQgVVRGLTggYFRleHREZWNvZGVyYCB3b3VsZCByZXBsYWNlIG9yIGNvcnJ1cHQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBkZWNvZGVMYXRpbjEoYnl0ZXM6IFVpbnQ4QXJyYXkpOiBzdHJpbmcge1xuICBjb25zdCBsZW4gPSBieXRlcy5sZW5ndGg7XG4gIGlmIChsZW4gPT09IDApIHJldHVybiBcIlwiO1xuICAvLyBhcHBseSwgbm90IGEgc3ByZWFkOiBpdCB0YWtlcyB0aGUgYXJyYXkncyBlbGVtZW50cyB3aXRob3V0IGFuIGl0ZXJhdG9yLFxuICAvLyB3aGljaCBpcyBzZXZlcmFsIHRpbWVzIGZhc3RlciBvbiBhIG1lZ2FieXRlXG4gIGlmIChsZW4gPD0gTEFUSU4xX0NIVU5LKSB7XG4gICAgcmV0dXJuIFN0cmluZy5mcm9tQ2hhckNvZGUuYXBwbHkobnVsbCwgYnl0ZXMgYXMgdW5rbm93biBhcyBudW1iZXJbXSk7XG4gIH1cbiAgbGV0IG91dCA9IFwiXCI7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgbGVuOyBpICs9IExBVElOMV9DSFVOSykge1xuICAgIGNvbnN0IGVuZCA9IGkgKyBMQVRJTjFfQ0hVTksgPCBsZW4gPyBpICsgTEFUSU4xX0NIVU5LIDogbGVuO1xuICAgIG91dCArPSBTdHJpbmcuZnJvbUNoYXJDb2RlLmFwcGx5KFxuICAgICAgbnVsbCxcbiAgICAgIGJ5dGVzLnN1YmFycmF5KGksIGVuZCkgYXMgdW5rbm93biBhcyBudW1iZXJbXSxcbiAgICApO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbi8qKiBSZXR1cm5zIHRydWUgd2hlbiBgYnl0ZXNgIGJlZ2lucyB3aXRoIHRoZSA0LWJ5dGUgYFwiUEFDS1wiYCBtYWdpYyBhbmQgaGFzIGEgMTItYnl0ZSBoZWFkZXIuICovXG5leHBvcnQgZnVuY3Rpb24gaXNQYWNrKGJ5dGVzOiBVaW50OEFycmF5KTogYm9vbGVhbiB7XG4gIGlmIChieXRlcy5ieXRlTGVuZ3RoIDwgMTIpIHJldHVybiBmYWxzZTtcbiAgcmV0dXJuIGJ5dGVzWzBdID09PSAweDUwICYmIGJ5dGVzWzFdID09PSAweDQxICYmIGJ5dGVzWzJdID09PSAweDQzICYmXG4gICAgYnl0ZXNbM10gPT09IDB4NEI7XG59XG5cbi8qKiBSZXR1cm5zIHRoZSBodW1hbi1yZWFkYWJsZSBkZXNjcmlwdGlvbiBmb3IgYSBgUGFrVmFsaWRhdGlvbkNvZGVgLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHBha1ZhbGlkYXRpb25NZXNzYWdlKGNvZGU6IFBha1ZhbGlkYXRpb25Db2RlKTogc3RyaW5nIHtcbiAgc3dpdGNoIChjb2RlKSB7XG4gICAgY2FzZSBcIm5vdF9wYWNrZmlsZVwiOlxuICAgICAgcmV0dXJuIFwibm90IGEgcGFja2ZpbGVcIjtcbiAgICBjYXNlIFwiYmFkX2RpcmVjdG9yeVwiOlxuICAgICAgcmV0dXJuIFwiYSBiYWQgZGlyZWN0b3J5XCI7XG4gICAgY2FzZSBcInRvb19tYW55X2ZpbGVzXCI6XG4gICAgICByZXR1cm4gXCJ0b28gbWFueSBmaWxlc1wiO1xuICAgIGNhc2UgXCJmaWxlX291dHNpZGVfcGFrXCI6XG4gICAgICByZXR1cm4gXCJhIGZpbGUgb3V0c2lkZSB0aGUgcGFrXCI7XG4gICAgZGVmYXVsdDoge1xuICAgICAgY29uc3QgX2V4aGF1c3RpdmU6IG5ldmVyID0gY29kZTtcbiAgICAgIHJldHVybiBfZXhoYXVzdGl2ZTtcbiAgICB9XG4gIH1cbn1cblxuLyoqIFdoZXRoZXIgYSBkaXJlY3RvcnkgZW50cnkncyBieXRlcyByZWFjaCBvdXRzaWRlIGEgcGFrIG9mIGBwYWtzaXplYCBieXRlcy4gKi9cbmZ1bmN0aW9uIGVudHJ5T3V0c2lkZVBhayhcbiAgZmlsZXBvczogbnVtYmVyLFxuICBmaWxlbGVuOiBudW1iZXIsXG4gIHBha3NpemU6IG51bWJlcixcbik6IGJvb2xlYW4ge1xuICByZXR1cm4gZmlsZXBvcyA8IDAgfHwgZmlsZWxlbiA8IDAgfHwgZmlsZXBvcyArIGZpbGVsZW4gPiBwYWtzaXplO1xufVxuXG4vKipcbiAqIFZhbGlkYXRlcyB0aGUgaGVhZGVyLCBkaXJlY3RvcnkgYm91bmRzLCBlbnRyeSBjb3VudCwgYW5kIHBlci1lbnRyeSBieXRlXG4gKiByYW5nZXMgb2YgYGJ5dGVzYC4gUmV0dXJucyBgbnVsbGAgd2hlbiB2YWxpZCBvciBhIGBQYWtWYWxpZGF0aW9uQ29kZWAuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiB2YWxpZGF0ZVBhY2soYnl0ZXM6IFVpbnQ4QXJyYXkpOiBQYWtWYWxpZGF0aW9uQ29kZSB8IG51bGwge1xuICBpZiAoIWlzUGFjayhieXRlcykpIHJldHVybiBcIm5vdF9wYWNrZmlsZVwiO1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KGJ5dGVzLmJ1ZmZlciwgYnl0ZXMuYnl0ZU9mZnNldCwgYnl0ZXMuYnl0ZUxlbmd0aCk7XG4gIGNvbnN0IGRpcm9mcyA9IHZpZXcuZ2V0SW50MzIoNCwgdHJ1ZSk7XG4gIGNvbnN0IGRpcmxlbiA9IHZpZXcuZ2V0SW50MzIoOCwgdHJ1ZSk7XG4gIGlmIChcbiAgICBkaXJvZnMgPCAxMiB8fCBkaXJsZW4gPCAwIHx8IGRpcmxlbiAlIDY0ICE9PSAwIHx8XG4gICAgZGlyb2ZzICsgZGlybGVuID4gYnl0ZXMuYnl0ZUxlbmd0aFxuICApIHtcbiAgICByZXR1cm4gXCJiYWRfZGlyZWN0b3J5XCI7XG4gIH1cbiAgaWYgKGRpcmxlbiAvIDY0ID4gTUFYX0ZJTEVTX0lOX1BBQ0spIHJldHVybiBcInRvb19tYW55X2ZpbGVzXCI7XG4gIGZvciAobGV0IGVudHJ5ID0gZGlyb2ZzOyBlbnRyeSA8IGRpcm9mcyArIGRpcmxlbjsgZW50cnkgKz0gNjQpIHtcbiAgICBjb25zdCBmaWxlcG9zID0gdmlldy5nZXRJbnQzMihlbnRyeSArIDU2LCB0cnVlKTtcbiAgICBjb25zdCBmaWxlbGVuID0gdmlldy5nZXRJbnQzMihlbnRyeSArIDYwLCB0cnVlKTtcbiAgICBpZiAoZW50cnlPdXRzaWRlUGFrKGZpbGVwb3MsIGZpbGVsZW4sIGJ5dGVzLmJ5dGVMZW5ndGgpKSB7XG4gICAgICByZXR1cm4gXCJmaWxlX291dHNpZGVfcGFrXCI7XG4gICAgfVxuICB9XG4gIHJldHVybiBudWxsO1xufVxuXG5mdW5jdGlvbiByZXBvcnRGYXRhbChcbiAgbWVzc2FnZTogc3RyaW5nLFxuICBjb2RlOiBQYWtFcnJvckNvZGUsXG4gIG9wdGlvbnM/OiBMb2FkUGFja09wdGlvbnMsXG4pOiBuZXZlciB7XG4gIGlmIChvcHRpb25zICE9PSB1bmRlZmluZWQgJiYgb3B0aW9ucy5mYXRhbEVycm9yICE9PSB1bmRlZmluZWQpIHtcbiAgICBvcHRpb25zLmZhdGFsRXJyb3IobWVzc2FnZSwgY29kZSk7XG4gIH1cbiAgdGhyb3cgbmV3IFBha0Vycm9yKGNvZGUsIG1lc3NhZ2UpO1xufVxuXG4vKipcbiAqIERpcmVjdG9yeS1wYXJzaW5nIGhhbGYgb2YgYFdpblF1YWtlL2NvbW1vbi5jYCBgQ09NX0xvYWRQYWNrRmlsZWA6IGJ1aWxkcyBhXG4gKiBgUGFja2AgZnJvbSByYXcgNjQtYnl0ZSBkaXJlY3RvcnkgZW50cmllcyBhbG9uZSBzbyBsYXppbHkgb3BlbmVkIHBha3MgbmV2ZXJcbiAqIHJlcXVpcmUgdGhlIGZ1bGwgYXJjaGl2ZSBpbiBtZW1vcnkuIENhbGxlciBhc3NpZ25zIGBwYWNrLmRhdGFgIG9yIGBwYWNrLnJlYWRlcmAuXG4gKlxuICogR2l2ZW4gYHBha3NpemVgICh0aGUgd2hvbGUgcGFrJ3MgbGVuZ3RoIGluIGJ5dGVzKSwgYW4gZW50cnkgd2hvc2UgYnl0ZXMgcmVhY2hcbiAqIG91dHNpZGUgdGhlIHBhayBpcyBkcm9wcGVkIHdpdGggYSB3YXJuaW5nIGFuZCB0aGUgcmVzdCBzdGlsbCBtb3VudC5cbiAqIERldmlhdGlvbjogaWQncyBhbmQgUXVha2VTcGFzbSdzIGBDT01fTG9hZFBhY2tGaWxlYCBrZWVwIHN1Y2ggYW4gZW50cnkgYW5kXG4gKiByZWFkIHNob3J0IGZyb20gaXQ7IGhlcmUgaXRzIHZpZXcgd291bGQgdGhyb3cgb24gZXZlcnkgbG9va3VwLlxuICovXG5leHBvcnQgZnVuY3Rpb24gbG9hZFBhY2tEaXJlY3RvcnkoXG4gIGZpbGVuYW1lOiBzdHJpbmcsXG4gIGRpcjogVWludDhBcnJheSxcbiAgb3B0aW9ucz86IExvYWRQYWNrT3B0aW9ucyxcbiAgcGFrc2l6ZT86IG51bWJlcixcbik6IFBhY2sge1xuICBjb25zdCBkaXJsZW4gPSBkaXIuYnl0ZUxlbmd0aDtcbiAgY29uc3QgdmlldyA9IG5ldyBEYXRhVmlldyhkaXIuYnVmZmVyLCBkaXIuYnl0ZU9mZnNldCwgZGlybGVuKTtcbiAgY29uc3QgbnVtcGFja2ZpbGVzID0gTWF0aC5mbG9vcihkaXJsZW4gLyA2NCk7XG5cbiAgaWYgKG51bXBhY2tmaWxlcyA+IE1BWF9GSUxFU19JTl9QQUNLKSB7XG4gICAgcmVwb3J0RmF0YWwoXG4gICAgICBmaWxlbmFtZSArIFwiIGhhcyB0b28gbWFueSBmaWxlcyAoXCIgKyBudW1wYWNrZmlsZXMgKyBcIilcIixcbiAgICAgIFwidG9vX21hbnlfZmlsZXNcIixcbiAgICAgIG9wdGlvbnMsXG4gICAgKTtcbiAgfVxuXG4gIGNvbnN0IHBhY2sgPSBuZXcgUGFjaygpO1xuICBwYWNrLmZpbGVuYW1lID0gZmlsZW5hbWU7XG5cbiAgLy8gUXVha2VTcGFzbSBRdWFrZS9jb21tb24uYyBDT01fTG9hZFBhY2tGaWxlOiB3YXJuZWQgYW5kIGlnbm9yZWQsIGJlZm9yZVxuICAvLyB0aGUgQ1JDIGNoZWNrIG1hcmtzIHRoZSBnYW1lIG1vZGlmaWVkLiBBIG1vdW50IHN0b3BzIGl0cyBwYWtOIGxvb3AgaGVyZS5cbiAgaWYgKG51bXBhY2tmaWxlcyA9PT0gMCkge1xuICAgIG9wdGlvbnM/LmNvblByaW50Zj8uKFwiV0FSTklORzogJXMgaGFzIG5vIGZpbGVzLCBpZ25vcmVkXFxuXCIsIGZpbGVuYW1lKTtcbiAgICByZXR1cm4gcGFjaztcbiAgfVxuXG4gIGZvciAobGV0IGkgPSAwOyBpIDwgbnVtcGFja2ZpbGVzOyBpKyspIHtcbiAgICBjb25zdCBlbnRyeU9mZnNldCA9IGkgKiA2NDtcbiAgICBjb25zdCBmaWxlID0gbmV3IFBhY2tmaWxlKCk7XG5cbiAgICBsZXQgbmFtZUVuZCA9IDA7XG4gICAgd2hpbGUgKG5hbWVFbmQgPCA1NiAmJiBkaXJbZW50cnlPZmZzZXQgKyBuYW1lRW5kXSAhPT0gMCkge1xuICAgICAgbmFtZUVuZCsrO1xuICAgIH1cbiAgICBmaWxlLm5hbWUgPSBkZWNvZGVMYXRpbjEoXG4gICAgICBkaXIuc3ViYXJyYXkoZW50cnlPZmZzZXQsIGVudHJ5T2Zmc2V0ICsgbmFtZUVuZCksXG4gICAgKS50b0xvd2VyQ2FzZSgpO1xuICAgIGZpbGUuZmlsZXBvcyA9IHZpZXcuZ2V0SW50MzIoZW50cnlPZmZzZXQgKyA1NiwgdHJ1ZSk7XG4gICAgZmlsZS5maWxlbGVuID0gdmlldy5nZXRJbnQzMihlbnRyeU9mZnNldCArIDYwLCB0cnVlKTtcblxuICAgIGlmIChcbiAgICAgIHBha3NpemUgIT09IHVuZGVmaW5lZCAmJlxuICAgICAgZW50cnlPdXRzaWRlUGFrKGZpbGUuZmlsZXBvcywgZmlsZS5maWxlbGVuLCBwYWtzaXplKVxuICAgICkge1xuICAgICAgaWYgKG9wdGlvbnMgIT09IHVuZGVmaW5lZCAmJiBvcHRpb25zLmNvblByaW50ZiAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIG9wdGlvbnMuY29uUHJpbnRmKFxuICAgICAgICAgIFwiV2FybmluZzogJXM6ICVzIGlzIG91dHNpZGUgdGhlIHBhaywgc2tpcHBlZFxcblwiLFxuICAgICAgICAgIGZpbGVuYW1lLFxuICAgICAgICAgIGZpbGUubmFtZSxcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cblxuICAgIHBhY2suZmlsZXMucHVzaChmaWxlKTtcbiAgfVxuXG4gIGlmIChudW1wYWNrZmlsZXMgIT09IFBBSzBfQ09VTlQgfHwgY3JjQmxvY2soZGlyKSAhPT0gUEFLMF9DUkMpIHtcbiAgICBpZiAob3B0aW9ucyAhPT0gdW5kZWZpbmVkICYmIG9wdGlvbnMub25Nb2RpZmllZCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBvcHRpb25zLm9uTW9kaWZpZWQoKTtcbiAgICB9XG4gIH1cblxuICBpZiAob3B0aW9ucyAhPT0gdW5kZWZpbmVkICYmIG9wdGlvbnMuY29uUHJpbnRmICE9PSB1bmRlZmluZWQpIHtcbiAgICBvcHRpb25zLmNvblByaW50ZihcbiAgICAgIFwiQWRkZWQgcGFja2ZpbGUgXCIgKyBmaWxlbmFtZSArIFwiIChcIiArIHBhY2suZmlsZXMubGVuZ3RoICsgXCIgZmlsZXMpXFxuXCIsXG4gICAgKTtcbiAgfVxuXG4gIHJldHVybiBwYWNrO1xufVxuXG4vKipcbiAqIFRoZSBkaXJlY3RvcnkgY2hlY2tzIG9mIGBDT01fTG9hZFBhY2tGaWxlYCB0aGF0IG5lZWQgb25seSB0aGUgaGVhZGVyOiBhXG4gKiBuZWdhdGl2ZSBkaXJlY3RvcnksIG9uZSB0aGUgcGFrIGNhbid0IGhvbGQsIG9yIG1vcmUgdGhhbiBgTUFYX0ZJTEVTX0lOX1BBQ0tgXG4gKiBlbnRyaWVzIGFyZSBmYXRhbCAoYFN5c19FcnJvcmApLiBBIGxhenkgb3BlbiBydW5zIHRoZW0gYmVmb3JlIGl0IHJlYWRzIHRoZVxuICogZGlyZWN0b3J5LCBzbyBhIGNvcnJ1cHQgaGVhZGVyIGNvc3RzIG5vIGFsbG9jYXRpb24gb3IgZG93bmxvYWQuIGBwYWtzaXplYFxuICogaXMgYHVuZGVmaW5lZGAgd2hlcmUgdGhlIHBhaydzIGxlbmd0aCBpc24ndCBrbm93bi5cbiAqIEBzZWUgUXVha2VTcGFzbSBRdWFrZS9jb21tb24uYyBDT01fTG9hZFBhY2tGaWxlXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjaGVja1BhY2tEaXJlY3RvcnkoXG4gIGZpbGVuYW1lOiBzdHJpbmcsXG4gIGRpcm9mczogbnVtYmVyLFxuICBkaXJsZW46IG51bWJlcixcbiAgcGFrc2l6ZTogbnVtYmVyIHwgdW5kZWZpbmVkLFxuICBvcHRpb25zPzogTG9hZFBhY2tPcHRpb25zLFxuKTogdm9pZCB7XG4gIGlmIChkaXJvZnMgPCAwIHx8IGRpcmxlbiA8IDApIHtcbiAgICByZXBvcnRGYXRhbChcbiAgICAgIFwiSW52YWxpZCBwYWNrZmlsZSBcIiArIGZpbGVuYW1lICsgXCIgKGRpcmxlbjogXCIgKyBkaXJsZW4gKyBcIiwgZGlyb2ZzOiBcIiArXG4gICAgICAgIGRpcm9mcyArIFwiKVwiLFxuICAgICAgXCJiYWRfZGlyZWN0b3J5XCIsXG4gICAgICBvcHRpb25zLFxuICAgICk7XG4gIH1cbiAgaWYgKHBha3NpemUgIT09IHVuZGVmaW5lZCAmJiBkaXJvZnMgKyBkaXJsZW4gPiBwYWtzaXplKSB7XG4gICAgcmVwb3J0RmF0YWwoXCJFcnJvciByZWFkaW5nIFwiICsgZmlsZW5hbWUsIFwiYmFkX2RpcmVjdG9yeVwiLCBvcHRpb25zKTtcbiAgfVxuICBjb25zdCBudW1wYWNrZmlsZXMgPSBNYXRoLmZsb29yKGRpcmxlbiAvIDY0KTtcbiAgaWYgKG51bXBhY2tmaWxlcyA+IE1BWF9GSUxFU19JTl9QQUNLKSB7XG4gICAgcmVwb3J0RmF0YWwoXG4gICAgICBmaWxlbmFtZSArIFwiIGhhcyB0b28gbWFueSBmaWxlcyAoXCIgKyBudW1wYWNrZmlsZXMgKyBcIilcIixcbiAgICAgIFwidG9vX21hbnlfZmlsZXNcIixcbiAgICAgIG9wdGlvbnMsXG4gICAgKTtcbiAgfVxufVxuXG4vKipcbiAqIFdoZXRoZXIgYGVgIGlzIGEgYFBha0Vycm9yYCBmb3IgYSBwYWsgdGhhdCBpcyBpdHNlbGYgd3JvbmcgKG5vdCBhIHBhY2tmaWxlLFxuICogYSBiYWQgZGlyZWN0b3J5LCB0b28gbWFueSBmaWxlcyksIHdoaWNoIGBTeXNfRXJyb3JgcyBpbiBDLCBhbmQgbm90IGEgcmVhZFxuICogdGhhdCBmYWlsZWQgb24gdGhlIHdheSAoYHNob3J0X3JlYWRgLCBgaHR0cF9yYW5nZWAsIGB1bmV4cGVjdGVkX2VvZmApLlxuICovXG5leHBvcnQgZnVuY3Rpb24gaXNQYWtGb3JtYXRFcnJvcihlOiB1bmtub3duKTogZSBpcyBQYWtFcnJvciB7XG4gIHJldHVybiBlIGluc3RhbmNlb2YgUGFrRXJyb3IgJiYgKFxuICAgIGUuY29kZSA9PT0gXCJub3RfcGFja2ZpbGVcIiB8fCBlLmNvZGUgPT09IFwiYmFkX2RpcmVjdG9yeVwiIHx8XG4gICAgZS5jb2RlID09PSBcInRvb19tYW55X2ZpbGVzXCIgfHwgZS5jb2RlID09PSBcImZpbGVfb3V0c2lkZV9wYWtcIlxuICApO1xufVxuXG4vKipcbiAqIFBhcnNlcyBhbiBpbi1tZW1vcnkgYC5wYWtgIGBBcnJheUJ1ZmZlckxpa2VgIGludG8gYSBgUGFja2BcbiAqIChgV2luUXVha2UvY29tbW9uLmNgIGBDT01fTG9hZFBhY2tGaWxlYCkuIFRocm93cyBgUGFrRXJyb3JgIChvciBpbnZva2VzXG4gKiBgb3B0aW9ucy5mYXRhbEVycm9yYCkgaWYgdGhlIGhlYWRlciBtYWdpYyBpcyBpbnZhbGlkLCB0aGUgZGlyZWN0b3J5IGxpZXNcbiAqIG91dHNpZGUgdGhlIHBhayAoUXVha2VTcGFzbSdzIGNoZWNrcykgb3IgZmlsZSBjb3VudCBleGNlZWRzXG4gKiBgTUFYX0ZJTEVTX0lOX1BBQ0tgLiBFbnRyaWVzIG91dHNpZGUgdGhlIHBhayBhcmUgZHJvcHBlZFxuICogKGBsb2FkUGFja0RpcmVjdG9yeWApLlxuICovXG5leHBvcnQgZnVuY3Rpb24gbG9hZFBhY2tGaWxlKFxuICBmaWxlbmFtZTogc3RyaW5nLFxuICBidWZmZXI6IEFycmF5QnVmZmVyTGlrZSxcbiAgb3B0aW9ucz86IExvYWRQYWNrT3B0aW9ucyxcbik6IFBhY2sge1xuICBpZiAoIWlzUGFjayhuZXcgVWludDhBcnJheShidWZmZXIpKSkge1xuICAgIHJlcG9ydEZhdGFsKGZpbGVuYW1lICsgXCIgaXMgbm90IGEgcGFja2ZpbGVcIiwgXCJub3RfcGFja2ZpbGVcIiwgb3B0aW9ucyk7XG4gIH1cblxuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KGJ1ZmZlcik7XG4gIGNvbnN0IGRpcm9mcyA9IHZpZXcuZ2V0SW50MzIoNCwgdHJ1ZSk7XG4gIGNvbnN0IGRpcmxlbiA9IHZpZXcuZ2V0SW50MzIoOCwgdHJ1ZSk7XG4gIGNoZWNrUGFja0RpcmVjdG9yeShmaWxlbmFtZSwgZGlyb2ZzLCBkaXJsZW4sIGJ1ZmZlci5ieXRlTGVuZ3RoLCBvcHRpb25zKTtcblxuICBjb25zdCBwYWNrID0gbG9hZFBhY2tEaXJlY3RvcnkoXG4gICAgZmlsZW5hbWUsXG4gICAgbmV3IFVpbnQ4QXJyYXkoYnVmZmVyLCBkaXJvZnMsIGRpcmxlbiksXG4gICAgb3B0aW9ucyxcbiAgICBidWZmZXIuYnl0ZUxlbmd0aCxcbiAgKTtcbiAgcGFjay5kYXRhID0gYnVmZmVyO1xuICByZXR1cm4gcGFjaztcbn1cblxuLyoqXG4gKiBOb3QgaW4gaWQncyBgY29tbW9uLmNgLiBSZXR1cm5zIHRoZSBDUkMtcXVhbGlmaWVkIGV4dGVybmFsIGVudGl0eSBmaWxlbmFtZVxuICogUXVha2VTcGFzbSdzIGBNb2RfTG9hZEVudGl0aWVzYCB0cmllcyBiZWZvcmUgYG1hcHMvPG5hbWU+LmVudGA6IGBiYXNlbmFtZWBcbiAqIChubyBleHRlbnNpb24pLCBgQGAsIGFuZCB0aGUgMTYtYml0IENDSVRUIENSQyBvZiBgbHVtcGAgZXhjbHVkaW5nIGl0cyBmaW5hbFxuICogTlVMIGJ5dGUgKGAwYCBmb3IgYW4gZW1wdHkgbHVtcCkuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb21FbnRGaWxlQ1JDTmFtZShcbiAgYmFzZW5hbWU6IHN0cmluZyxcbiAgbHVtcDogVWludDhBcnJheSxcbik6IHN0cmluZyB7XG4gIGNvbnN0IGNyYyA9IGx1bXAubGVuZ3RoID4gMCA/IGNyY0Jsb2NrKGx1bXAsIDAsIGx1bXAubGVuZ3RoIC0gMSkgOiAwO1xuICByZXR1cm4gYmFzZW5hbWUgKyBcIkBcIiArIGNyYy50b1N0cmluZygxNikucGFkU3RhcnQoNCwgXCIwXCIpICsgXCIuZW50XCI7XG59XG4iLCIvLyBXaGF0IHRoZSBjbGllbnQgYnVpbGQgbWF5IGRlcGxveSAoYnVpbGQuanMpLiBPbmx5IGZpbGVzIGdpdCB0cmFja3MgYXJlXG4vLyBjb3BpZWQgb3IgYWxsb3dlZCBpbnRvIHRoZSBidW5kbGUncyBzb3VyY2UgbWFwcywgc28gZ2l0aWdub3JlZCBkYXRhIChwYWtzLFxuLy8gQ0QgcmlwcywgY2VydHMpIGNhbid0IGdldCBpbiwgYW5kIGV2ZXJ5IGZpbGUgdGhhdCBsYW5kcyBpbiBkaXN0LyBnb2VzXG4vLyB0aHJvdWdoIGEgZGVueSBjaGVjayBhcyBhIHNlY29uZCBndWFyZC5cblxuaW1wb3J0IHsgQkFTRV9QQUtfUEFUSCB9IGZyb20gXCIuLi8uLi9jb250ZW50L2Jhc2UvZ2VuL2J1aWxkLmpzXCI7XG5pbXBvcnQgeyBFTkdJTkVfUEFLX1BBVEggfSBmcm9tIFwiLi4vLi4vY29udGVudC9iYXNlL2dlbi9lbmdpbmVfcGFrLmpzXCI7XG5pbXBvcnQgeyBMT09TRV9MSVNUSU5HX0ZJTEUgfSBmcm9tIFwiLi4vLi4vc3JjL2ZzL3Bha19mb3JtYXQudHNcIjtcblxuLyoqXG4gKiBUaGUgZm9sZGVyIHRoYXQgaG9sZHMgd2hhdCB0aGUgc2l0ZSBzZXJ2ZXMgYXQgaXRzIHJvb3Q6IGEgZmlsZSBhdFxuICogYXBwcy93ZWIvPHBhdGg+IGxhbmRzIGF0IGRpc3QvPHBhdGg+IChDbGllbnRfRGlzdFBhdGgpLlxuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX1dFQiA9IFwiYXBwcy93ZWIvXCI7XG5cbi8qKiBGaWxlcyB0aGUgYnVpbGQgbmVlZHM6IHRoZSBmaWxlcyB0aGUgcGFnZSBsb2FkcywgYW5kIGFwcHMvd2ViL3N0YXRpYy9sbG1zLnR4dC4gKi9cbmV4cG9ydCBjb25zdCBDTElFTlRfRklMRVMgPSBbXG4gIFwiYXBwcy93ZWIvaW5kZXguaHRtbFwiLFxuICBcImFwcHMvd2ViL3NyYy9tYWluLnRzXCIsXG4gIFwiYXBwcy93ZWIvc3cuanNcIixcbiAgXCJhcHBzL3dlYi9tYW5pZmVzdC53ZWJtYW5pZmVzdFwiLFxuICAvLyB0aGUgbGF1bmNoZXIgbGlua3MgaXQsIGFuZCBzdy5qcyBrZWVwcyBpdCBmb3Igb2ZmbGluZVxuICBcImFwcHMvd2ViL3ByaXZhY3kvaW5kZXguaHRtbFwiLFxuICBcIkxJQ0VOU0VcIixcbiAgLy8gaW5kZXguaHRtbCBsaW5rcyBpdCAodGhlIHBsYXkgc3VyZmFjZSwgZm9yIGFnZW50cyk6IGEgYnVpbGQgd2l0aG91dCBpdCBmYWlsc1xuICBcImFwcHMvd2ViL3N0YXRpYy9sbG1zLnR4dFwiLFxuXTtcblxuLyoqIEZvbGRlcnMgd2hvc2UgdHJhY2tlZCBmaWxlcyBhcmUgY29waWVkIHdob2xlIG9yIGNvbnN1bWVkIGJ5IFZpdGUuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0RJUlMgPSBbXG4gIFwic3JjL1wiLFxuICBcImFwcHMvd2ViL3NyYy9cIixcbiAgXCJhcHBzL3dlYi9zdGF0aWMvXCIsXG4gIFwiYXBwcy9oZWFkbGVzcy9hZ2VudC9cIixcbiAgXCJ2ZW5kb3IvXCIsXG5dO1xuXG4vKiogVGhlIC5wYWtzIGRpc3QvIG1heSBob2xkLCBidWlsdCBoZXJlIGZyb20gY29udGVudC9iYXNlLywgbmV2ZXIgY29waWVkLiAqL1xuZXhwb3J0IGNvbnN0IENMSUVOVF9CQVNFX1BBSyA9IFwic3RhdGljL1wiICsgQkFTRV9QQUtfUEFUSDtcbmV4cG9ydCBjb25zdCBDTElFTlRfRU5HSU5FX1BBSyA9IFwic3RhdGljL1wiICsgRU5HSU5FX1BBS19QQVRIO1xuZXhwb3J0IGNvbnN0IENMSUVOVF9QQUtTID0gW0NMSUVOVF9CQVNFX1BBSywgQ0xJRU5UX0VOR0lORV9QQUtdO1xuXG4vKiogVGhlIGxpc3Rpbmcgb2YgbG9vc2UgZmlsZXMgYmVzaWRlIGEgcGFrIChhIHBhdGggaW4gZGlzdC8pLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9MaXN0aW5nUGF0aChwYWspIHtcbiAgcmV0dXJuIHBhay5zbGljZSgwLCBwYWsubGFzdEluZGV4T2YoXCIvXCIpICsgMSkgKyBMT09TRV9MSVNUSU5HX0ZJTEU7XG59XG5cbi8qKiBXaGF0IGl0IGhvbGRzOiBubyBsb29zZSBmaWxlcyBzaGlwLCBzbyB0aGUgZW5naW5lIGFza3MgZm9yIG5vbmVcbiAqIChzcmMvZnMvdmlydHVhbF9mcy50cykuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0VNUFRZX0xJU1RJTkcgPSAne1wiZmlsZXNcIjpbXX1cXG4nO1xuXG4vKiogV2hhdCB0aGUgcGFrcyBhcmUgYnVpbHQgZnJvbTogdGhlaXIgc291cmNlcyBhbmQgdGhlaXIgYnVpbGRlcnMuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX1BBS19ESVJTID0gW1wiY29udGVudC9iYXNlL1wiLCBcInRvb2xzL2Zvcm1hdHMvXCJdO1xuXG4vKiogV29ya2VycyBzdGF0aWMgYXNzZXRzIHJlZnVzZSBhIGZpbGUgb3ZlciAyNSBNaUIuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX01BWF9GSUxFX0JZVEVTID0gMjUgKiAxMDI0ICogMTAyNDtcblxuLy8gVGhlIGRhdGEgZm9sZGVyIG5hbWVzIHRoZSBidWlsZCBndWFyZHMgYWdhaW5zdCwgb25lIHJvdyBlYWNoICguZ2l0aWdub3JlLFxuLy8gQUdFTlRTLm1kIFwiR2FtZSBkYXRhXCIpLiBFdmVyeSBvbmUgaXMgcmVmdXNlZCBhcyBhIGZvbGRlciBhbnl3aGVyZSBpbiBhXG4vLyBkZXBsb3llZCBwYXRoIChDbGllbnRfRGVueVJlYXNvbikgYW5kIGFzIGEgZ2FtZSBkaXJlY3RvcnkncyBuYW1lXG4vLyAoQ2xpZW50X0dhbWVEZW55UmVhc29uKSwgaW4gYW55IGNhc2UuIGNvbW1lcmNpYWwgbWFya3MgaWQncyBvciBvdGhlclxuLy8gY29tbWVyY2lhbCBkYXRhLCB3aG9zZSBwYWtzIGEgZ2FtZSdzIG1heSBub3QgcmVwZWF0IGEgZmlsZSBvZlxuLy8gKENsaWVudF9Db21tZXJjaWFsTWF0Y2hlcyk7IExpYnJlUXVha2UgaXNuJ3QgY29tbWVyY2lhbCAoaXRzIGxpY2VuY2VzIGxldCBhXG4vLyBnYW1lIHNoaXAgaXRzIGZpbGVzKSBidXQgaXRzIHBha3MgYXJlIG92ZXIgdGhlIGFzc2V0IHNpemUgbGltaXQgYW5kIGFyZVxuLy8gc2VydmVkIGZyb20gZWxzZXdoZXJlIChzcmMvcGxhdGZvcm0vbGlicmVxdWFrZV9yZWxlYXNlLnRzIExRX0RPV05MT0FEX0JBU0UpLFxuLy8gYW5kIG11c2ljLyBob2xkcyBhIHBsYXllcidzIENEIHJpcHMuXG5leHBvcnQgY29uc3QgQ0xJRU5UX0RBVEFfRElSUyA9IE9iamVjdC5mcmVlemUoW1xuICB7IG5hbWU6IFwiaWQxXCIsIGNvbW1lcmNpYWw6IHRydWUgfSxcbiAgeyBuYW1lOiBcImhpcG5vdGljXCIsIGNvbW1lcmNpYWw6IHRydWUgfSxcbiAgeyBuYW1lOiBcInJvZ3VlXCIsIGNvbW1lcmNpYWw6IHRydWUgfSxcbiAgeyBuYW1lOiBcInJlcmVsZWFzZVwiLCBjb21tZXJjaWFsOiB0cnVlIH0sXG4gIHsgbmFtZTogXCJtZzFcIiwgY29tbWVyY2lhbDogdHJ1ZSB9LFxuICB7IG5hbWU6IFwibWczXCIsIGNvbW1lcmNpYWw6IHRydWUgfSxcbiAgeyBuYW1lOiBcImRvcGFcIiwgY29tbWVyY2lhbDogdHJ1ZSB9LFxuICB7IG5hbWU6IFwiY3RmXCIsIGNvbW1lcmNpYWw6IHRydWUgfSxcbiAgeyBuYW1lOiBcImxpYnJlcXVha2VcIiwgY29tbWVyY2lhbDogZmFsc2UgfSxcbiAgeyBuYW1lOiBcIm11c2ljXCIsIGNvbW1lcmNpYWw6IGZhbHNlIH0sXG5dKTtcbmNvbnN0IERFTklFRF9ESVJTID0gbmV3IFNldChDTElFTlRfREFUQV9ESVJTLm1hcCgocm93KSA9PiByb3cubmFtZSkpO1xuXG5jb25zdCBTRUNSRVRfRklMRSA9IC9cXC4ocGVtfGtleXxjcnQpJC9pO1xuY29uc3QgRU5WX0ZJTEUgPSAvXihcXC5lbnYoXFwuLiopP3xcXC5kZXZcXC52YXJzKSQvO1xuXG4vKiogVGhlIHBhdGggaW4gZGlzdC8gKGFuZCBvbiB0aGUgc2l0ZSkgb2YgYSBzZWxlY3RlZCByZXBvc2l0b3J5IGZpbGUuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X0Rpc3RQYXRoKHBhdGgpIHtcbiAgcmV0dXJuIHBhdGguc3RhcnRzV2l0aChDTElFTlRfV0VCKSA/IHBhdGguc2xpY2UoQ0xJRU5UX1dFQi5sZW5ndGgpIDogcGF0aDtcbn1cblxuLyoqIFdoZXRoZXIgYSByZXBvc2l0b3J5IHBhdGggaXMgb24gdGhlIGFsbG93bGlzdCAoYmVmb3JlIHRoZSBkZW55IGNoZWNrKS4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfQWxsb3dlZChwYXRoKSB7XG4gIGlmIChDTElFTlRfRklMRVMuaW5jbHVkZXMocGF0aCkpIHJldHVybiB0cnVlO1xuICByZXR1cm4gQ0xJRU5UX0RJUlMuc29tZSgoZGlyKSA9PiBwYXRoLnN0YXJ0c1dpdGgoZGlyKSk7XG59XG5cbi8qKlxuICogV2h5IGEgcGF0aCBtdXN0IG5ldmVyIGJlIGRlcGxveWVkLCBvciBudWxsIGlmIGl0IG1heSBiZS4gVGhlIGFsbG93bGlzdFxuICogZGVjaWRlcyB3aGF0IGlzIGNvcGllZDsgdGhpcyBjYXRjaGVzIHdoYXQgc2hvdWxkIG5ldmVyIGhhdmUgZ290IG9udG8gaXQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfRGVueVJlYXNvbihwYXRoKSB7XG4gIGlmIChwYXRoLmxlbmd0aCA9PT0gMCB8fCBwYXRoLnN0YXJ0c1dpdGgoXCIvXCIpIHx8IHBhdGguaW5jbHVkZXMoXCJcXFxcXCIpKSB7XG4gICAgcmV0dXJuIFwibm90IGEgcmVsYXRpdmUgcmVwb3NpdG9yeSBwYXRoXCI7XG4gIH1cbiAgY29uc3QgcGFydHMgPSBwYXRoLnNwbGl0KFwiL1wiKTtcbiAgaWYgKHBhcnRzLnNvbWUoKHBhcnQpID0+IHBhcnQgPT09IFwiXCIgfHwgcGFydCA9PT0gXCIuXCIgfHwgcGFydCA9PT0gXCIuLlwiKSkge1xuICAgIHJldHVybiBcIm5vdCBhIG5vcm1hbGlzZWQgcGF0aFwiO1xuICB9XG4gIGNvbnN0IG5hbWUgPSBwYXJ0c1twYXJ0cy5sZW5ndGggLSAxXTtcbiAgaWYgKC9cXC5wYWskL2kudGVzdChuYW1lKSkgcmV0dXJuIFwiYSBwYWsgKG5vIGdhbWUgZGF0YSBpcyBkZXBsb3llZClcIjtcbiAgZm9yIChjb25zdCBkaXIgb2YgcGFydHMuc2xpY2UoMCwgLTEpKSB7XG4gICAgaWYgKERFTklFRF9ESVJTLmhhcyhkaXIudG9Mb3dlckNhc2UoKSkpIHtcbiAgICAgIHJldHVybiBcInJlZ2lzdGVyZWQgZGF0YSBvciBDRCByaXBzIChcIiArIGRpciArIFwiLylcIjtcbiAgICB9XG4gIH1cbiAgaWYgKFNFQ1JFVF9GSUxFLnRlc3QobmFtZSkgfHwgRU5WX0ZJTEUudGVzdChuYW1lKSkge1xuICAgIHJldHVybiBcImEga2V5LCBjZXJ0aWZpY2F0ZSBvciBlbnYgZmlsZVwiO1xuICB9XG4gIGlmIChwYXJ0cy5zb21lKChwYXJ0KSA9PiBwYXJ0LnN0YXJ0c1dpdGgoXCIuXCIpKSkgcmV0dXJuIFwiYSBkb3RmaWxlXCI7XG4gIHJldHVybiBudWxsO1xufVxuXG4vKipcbiAqIFRoZSBmaWxlcyB0byBkZXBsb3kgZnJvbSBnaXQncyBsaXN0IG9mIHRyYWNrZWQgcGF0aHM6IHsgZmlsZXMsIGRlbmllZCxcbiAqIG1pc3NpbmcgfS4gZGVuaWVkIGxpc3RzIGFsbG93bGlzdGVkIHBhdGhzIHRoYXQgZmFpbGVkIHRoZSBkZW55IGNoZWNrLCB3aXRoXG4gKiB0aGUgcmVhc29uOyBtaXNzaW5nIGxpc3RzIENMSUVOVF9GSUxFUyB0aGF0IGdpdCBkb2Vzbid0IHRyYWNrLiBUaGUgYnVpbGRcbiAqIGdvZXMgYWhlYWQgb25seSB3aGVuIGJvdGggYXJlIGVtcHR5LlxuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X1NlbGVjdEZpbGVzKHRyYWNrZWQpIHtcbiAgY29uc3QgZmlsZXMgPSBbXTtcbiAgY29uc3QgZGVuaWVkID0gW107XG4gIGZvciAoY29uc3QgcGF0aCBvZiB0cmFja2VkKSB7XG4gICAgaWYgKENsaWVudF9BbGxvd2VkKHBhdGgpID09PSBmYWxzZSkgY29udGludWU7XG4gICAgY29uc3QgcmVhc29uID0gQ2xpZW50X0RlbnlSZWFzb24ocGF0aCk7XG4gICAgaWYgKHJlYXNvbiAhPT0gbnVsbCkgZGVuaWVkLnB1c2goeyBwYXRoLCByZWFzb24gfSk7XG4gICAgZWxzZSBmaWxlcy5wdXNoKHBhdGgpO1xuICB9XG4gIGZpbGVzLnNvcnQoKTtcbiAgY29uc3QgbWlzc2luZyA9IENMSUVOVF9GSUxFUy5maWx0ZXIoKHBhdGgpID0+IGZpbGVzLmluY2x1ZGVzKHBhdGgpID09PSBmYWxzZSk7XG4gIHJldHVybiB7IGZpbGVzLCBkZW5pZWQsIG1pc3NpbmcgfTtcbn1cblxuLyoqXG4gKiBQYXRocyBmb3VuZCBpbiBkaXN0LyB0aGF0IHNob3VsZG4ndCBiZSB0aGVyZTogZGVuaWVkLCBvciBub3QgYW1vbmcgdGhlXG4gKiBzZWxlY3RlZCBmaWxlcy4gcGFrcyAoQ0xJRU5UX1BBS1MsIGFuZCBhIGdhbWUncyBDbGllbnRfR2FtZVBha1BhdGggcGF0aHMpLFxuICogYnkgdGhvc2UgZXhhY3QgcGF0aHMsIGFyZSB0aGUgb25seSBleGNlcHRpb25zIHRvIHRoZSBkZW55IGNoZWNrLiBBIGNvdW50XG4gKiBtaXNtYXRjaCB3aXRoIG5vIHN0cmF5IG1lYW5zIGEgc2VsZWN0ZWQgZmlsZSBpcyBtaXNzaW5nLCB3aGljaCB0aGUgY2FsbGVyXG4gKiByZXBvcnRzLlxuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X0NoZWNrRGlzdChsYW5kZWQsIGZpbGVzLCBwYWtzID0gQ0xJRU5UX1BBS1MpIHtcbiAgY29uc3Qgc2VsZWN0ZWQgPSBuZXcgU2V0KGZpbGVzKTtcbiAgcmV0dXJuIGxhbmRlZC5maWx0ZXIoKHBhdGgpID0+XG4gICAgc2VsZWN0ZWQuaGFzKHBhdGgpID09PSBmYWxzZSB8fFxuICAgIChwYWtzLmluY2x1ZGVzKHBhdGgpID09PSBmYWxzZSAmJiBDbGllbnRfRGVueVJlYXNvbihwYXRoKSAhPT0gbnVsbClcbiAgKTtcbn1cbiIsIi8vIFdoZXRoZXIgYSBmb3JrJ3Mgb3duIGdhbWUgZGlyZWN0b3J5IG1heSBzaGlwIHdpdGggdGhlIGNsaWVudCBidWlsZFxuLy8gKGJ1aWxkLmpzIC0tZ2FtZSA8Z2FtZT4pLCBhbmQgaXRzIHBha3MgaWYgc286IHRoZSBwYWtzIG9mXG4vLyA8ZGF0YT4vaWNhcm8vPGdhbWU+LywgdGhlIG9uZSB0aGluZyBldmVyIGNvcGllZCBmcm9tIHRoZSBkYXRhIGZvbGRlciwgdG9cbi8vIHN0YXRpYy9pY2Fyby88Z2FtZT4vcGFrTi5wYWsgKENsaWVudF9HYW1lUGFrUGF0aCksIGFuZCB0aGUgZ2FtZSBuYW1lZCBpblxuLy8gZGlzdC9pbmRleC5odG1sIHNvIHRoZSBwYWdlIHBsYXlzIGl0IGJ5IGRlZmF1bHQgKGpvaW4uanMgQ2xpZW50X0dhbWVQYWdlKS5cbi8vIENsaWVudF9HYW1lRGVueVJlYXNvbiByZWZ1c2VzIHRoZSBuYW1lcyBvZiBpZCdzLCBjb21tZXJjaWFsIGFuZFxuLy8gTGlicmVRdWFrZSdzIGZvbGRlcnMgYW5kIHRoZSByZXNlcnZlZCBvbmVzOyBDbGllbnRfR2FtZVBha3MgdGFrZXMgb25seVxuLy8gcGFrMC5wYWssIHBhazEucGFrLCAuLi4gaW4gb3JkZXIsIG5ldmVyIGEgc3ltbGluazsgYW5kXG4vLyBDbGllbnRfQ29tbWVyY2lhbE1hdGNoZXMgcmVmdXNlcyBhIHBhayBob2xkaW5nIGEgZmlsZSBvZiBpZCdzIG9yIGNvbW1lcmNpYWxcbi8vIGRhdGEgZm91bmQgaW4gdGhlIHNhbWUgZGF0YSBmb2xkZXIgKENMSUVOVF9DT01NRVJDSUFMX0RJUlMpLiBMb29zZSBmaWxlcyBpblxuLy8gdGhlIGdhbWUgZGlyZWN0b3J5IGRvbid0IHNoaXAsIGJ1dCBmb3Igd2hhdCBpdHMgaWNhcm8uanNvbiBhc2tzIG9mIHRoZSBwYWdlXG4vLyAoZ2FtZV9zZXR0aW5ncy5qcyk6IHRoZSBpY29uIGFuZCBzaGFyZSBwaWN0dXJlIGl0IG5hbWVzLlxuLy9cbi8vIFRoZSBwYWsgcmVhZGVyIGhlcmUgaXMgdGhlIGJ1aWxkJ3Mgb3duLCBhIHB1cmUgZnVuY3Rpb246IHNyYy9mcy9nYW1lX2ZpbGVzLnRzXG4vLyBDT01fTG9hZFBhY2tEaXJlY3Rvcnkgd3JpdGVzIGNvbU1vZGlmaWVkLCBwcmludHMgYW5kIHJlY29yZHMgdGhlIHBhY2suXG5cbmltcG9ydCB7XG4gIENsaWVudF9DaGVja0ljb24sXG4gIENsaWVudF9HYW1lU2V0dGluZ3MsXG4gIENsaWVudF9QbmdTaXplLFxuICBDTElFTlRfU0VUVElOR1NfRklMRSxcbn0gZnJvbSBcIi4vZ2FtZV9zZXR0aW5ncy5qc1wiO1xuaW1wb3J0IHsgcXVha2VQcm9kdWN0cyB9IGZyb20gXCIuLi8uLi9zcmMvZ2FtZXMvcXVha2UvcHJvZHVjdHMudHNcIjtcbmltcG9ydCB7IE1BWF9GSUxFU19JTl9QQUNLIH0gZnJvbSBcIi4uLy4uL3NyYy9mcy9wYWtfZm9ybWF0LnRzXCI7XG5pbXBvcnQgeyBjb21HYW1lRGlySXNWYWxpZCB9IGZyb20gXCIuLi8uLi9zcmMvcGxhdGZvcm0vc3lzLnRzXCI7XG5pbXBvcnQgeyBDTElFTlRfREFUQV9ESVJTLCBDTElFTlRfTUFYX0ZJTEVfQllURVMgfSBmcm9tIFwiLi9wb2xpY3kuanNcIjtcblxuLyoqXG4gKiBUaGUgZ2FtZSBuYW1lZCBieSAtLWdhbWUgPGdhbWU+IGluIGFyZ3MgKHRoZSBidWlsZCdzIGNvbW1hbmQgbGluZSksIG9yIG51bGxcbiAqIHdpdGhvdXQgLS1nYW1lLiBUaHJvd3MgaWYgLS1nYW1lIGlzbid0IGZvbGxvd2VkIGJ5IGEgbmFtZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9HYW1lQXJnKGFyZ3MpIHtcbiAgY29uc3QgYXQgPSBhcmdzLmluZGV4T2YoXCItLWdhbWVcIik7XG4gIGlmIChhdCA9PT0gLTEpIHJldHVybiBudWxsO1xuICBjb25zdCBnYW1lID0gYXJnc1thdCArIDFdO1xuICBpZiAoZ2FtZSA9PT0gdW5kZWZpbmVkIHx8IGdhbWUuc3RhcnRzV2l0aChcIi0tXCIpKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwiLS1nYW1lIG5lZWRzIGEgZ2FtZSBkaXJlY3RvcnkncyBuYW1lXCIpO1xuICB9XG4gIHJldHVybiBnYW1lO1xufVxuXG4vKiogV2hlcmUgYSBnYW1lIGRpcmVjdG9yeSdzIHBha3MgZ28gaW4gZGlzdC8sIGJlc2lkZSBJY2FybydzIGJhc2UuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0dBTUVfUk9PVCA9IFwic3RhdGljL2ljYXJvL1wiO1xuXG4vKiogVGhlIHBhdGggaW4gZGlzdC8gKGFuZCBvbiB0aGUgc2l0ZSkgb2YgYSBnYW1lJ3MgcGFrIG51bWJlciBpbmRleC4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfR2FtZVBha1BhdGgoZ2FtZSwgaW5kZXgpIHtcbiAgcmV0dXJuIENMSUVOVF9HQU1FX1JPT1QgKyBnYW1lICsgXCIvcGFrXCIgKyBpbmRleCArIFwiLnBha1wiO1xufVxuXG4vKipcbiAqIFdoeSBnYW1lIGNhbid0IGJlIGRlcGxveWVkIGFzIGEgZ2FtZSBkaXJlY3RvcnksIG9yIG51bGwgaWYgaXQgbWF5IGJlOiBhXG4gKiBuYW1lIHRoZSBlbmdpbmUgdGFrZXMgYXMgYSBnYW1lIGRpcmVjdG9yeSAoY29tR2FtZURpcklzVmFsaWQsIHdoaWNoIGFsc29cbiAqIHJlZnVzZXMgdGhlIHJlc2VydmVkIG9uZXMpLCBhbmQgbm9uZSBvZiBDTElFTlRfREFUQV9ESVJTIG9yIHRoZSBtaXNzaW9uIHBhY2tzJ1xuICogP2dhbWU9IHJlYWRzIGFzIGEgZmxhZyAocXVha2VQcm9kdWN0cy5taXNzaW9uUGFja3MpLCBpbiBhbnkgY2FzZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9HYW1lRGVueVJlYXNvbihnYW1lKSB7XG4gIGlmIChjb21HYW1lRGlySXNWYWxpZChnYW1lKSA9PT0gZmFsc2UpIHtcbiAgICByZXR1cm4gXCJub3QgYSBnYW1lIGRpcmVjdG9yeSBuYW1lICgxIHRvIDMyIGxldHRlcnMsIGRpZ2l0cywgXywgLSBhbmQgLiwgXCIgK1xuICAgICAgXCJub3QgYSByZXNlcnZlZCBvbmUpXCI7XG4gIH1cbiAgY29uc3QgbG93ZXIgPSBnYW1lLnRvTG93ZXJDYXNlKCk7XG4gIGlmIChDTElFTlRfREFUQV9ESVJTLnNvbWUoKHJvdykgPT4gcm93Lm5hbWUgPT09IGxvd2VyKSkge1xuICAgIHJldHVybiBcInJlZ2lzdGVyZWQgZGF0YSBvciBDRCByaXBzIChcIiArIGdhbWUgKyBcIilcIjtcbiAgfVxuICBpZiAocXVha2VQcm9kdWN0cy5taXNzaW9uUGFja3MuaW5jbHVkZXMobG93ZXIpKSB7XG4gICAgcmV0dXJuIFwiYSBtaXNzaW9uIHBhY2sncyBuYW1lIChcIiArIGdhbWUgKyBcIilcIjtcbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cblxuLyoqXG4gKiBUaGUgcGFrcyB0byBzaGlwIGZyb20gYSBnYW1lIGRpcmVjdG9yeSdzIGxpc3RpbmcsIGVudHJpZXMgYXMgRGVuby5yZWFkRGlyXG4gKiBnaXZlcyB0aGVtICh7IG5hbWUsIGlzRmlsZSwgaXNEaXJlY3RvcnksIGlzU3ltbGluayB9KTogeyBwYWtzLCBza2lwcGVkLFxuICogZXJyb3IgfS4gcGFrcyBhcmUgdGhlIG5hbWVzIG9mIHBhazAucGFrLCBwYWsxLnBhaywgLi4uIGluIG9yZGVyIChpbiBhbnlcbiAqIGNhc2UsIGFzIGNvbUFkZFBha1NlcXVlbmNlIHRyaWVzIGJvdGgpLCBza2lwcGVkIHdoYXQgZWxzZSBpcyB0aGVyZSwgd2hpY2hcbiAqIGRvZXNuJ3Qgc2hpcC4gZXJyb3IgaXMgc2V0IGZvciBhIHN5bWxpbmssIGEgbWlzc2luZyBwYWswLnBhaywgb3IgYSBwYWsgdGhhdFxuICogd291bGQgbmV2ZXIgbG9hZCBiZWNhdXNlIG9uZSBiZWZvcmUgaXQgaXMgbWlzc2luZy5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9HYW1lUGFrcyhlbnRyaWVzKSB7XG4gIGNvbnN0IGJ5SW5kZXggPSBuZXcgTWFwKCk7XG4gIGNvbnN0IHNraXBwZWQgPSBbXTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiBlbnRyaWVzKSB7XG4gICAgaWYgKGVudHJ5LmlzU3ltbGluayA9PT0gdHJ1ZSkge1xuICAgICAgcmV0dXJuIHsgcGFrczogW10sIHNraXBwZWQsIGVycm9yOiBlbnRyeS5uYW1lICsgXCIgaXMgYSBzeW1saW5rXCIgfTtcbiAgICB9XG4gICAgY29uc3QgbSA9IC9ecGFrKDB8WzEtOV1bMC05XSopXFwucGFrJC9pLmV4ZWMoZW50cnkubmFtZSk7XG4gICAgaWYgKG0gPT09IG51bGwgfHwgZW50cnkuaXNGaWxlICE9PSB0cnVlKSB7XG4gICAgICBza2lwcGVkLnB1c2goZW50cnkubmFtZSk7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG4gICAgY29uc3QgaW5kZXggPSBOdW1iZXIobVsxXSk7XG4gICAgaWYgKGJ5SW5kZXguaGFzKGluZGV4KSkge1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgcGFrczogW10sXG4gICAgICAgIHNraXBwZWQsXG4gICAgICAgIGVycm9yOiBcInR3byBwYWtzIG51bWJlcmVkIFwiICsgaW5kZXggKyBcIjogXCIgKyBieUluZGV4LmdldChpbmRleCkgK1xuICAgICAgICAgIFwiIGFuZCBcIiArIGVudHJ5Lm5hbWUsXG4gICAgICB9O1xuICAgIH1cbiAgICBieUluZGV4LnNldChpbmRleCwgZW50cnkubmFtZSk7XG4gIH1cbiAgY29uc3QgcGFrcyA9IFtdO1xuICB3aGlsZSAoYnlJbmRleC5oYXMocGFrcy5sZW5ndGgpKSBwYWtzLnB1c2goYnlJbmRleC5nZXQocGFrcy5sZW5ndGgpKTtcbiAgaWYgKHBha3MubGVuZ3RoID09PSAwKSB7XG4gICAgcmV0dXJuIHsgcGFrcywgc2tpcHBlZCwgZXJyb3I6IFwibm8gcGFrMC5wYWtcIiB9O1xuICB9XG4gIGlmIChieUluZGV4LnNpemUgIT09IHBha3MubGVuZ3RoKSB7XG4gICAgY29uc3Qgc3RyYXkgPSBbLi4uYnlJbmRleC52YWx1ZXMoKV0uZmlsdGVyKChuKSA9PlxuICAgICAgcGFrcy5pbmNsdWRlcyhuKSA9PT0gZmFsc2VcbiAgICApO1xuICAgIHJldHVybiB7XG4gICAgICBwYWtzOiBbXSxcbiAgICAgIHNraXBwZWQsXG4gICAgICBlcnJvcjogc3RyYXkuam9pbihcIiwgXCIpICsgXCIgd291bGQgbmV2ZXIgbG9hZDogcGFrXCIgKyBwYWtzLmxlbmd0aCArXG4gICAgICAgIFwiLnBhayBpcyBtaXNzaW5nXCIsXG4gICAgfTtcbiAgfVxuICBza2lwcGVkLnNvcnQoKTtcbiAgcmV0dXJuIHsgcGFrcywgc2tpcHBlZCwgZXJyb3I6IG51bGwgfTtcbn1cblxuY29uc3QgUEFLX0hFQURFUl9CWVRFUyA9IDEyO1xuY29uc3QgUEFLX0VOVFJZX0JZVEVTID0gNjQ7XG5jb25zdCBQQUtfTkFNRV9CWVRFUyA9IDU2O1xuXG4vKiogV2hldGhlciBoZWFkZXIgKGEgcGFrJ3MgZmlyc3QgMTIgYnl0ZXMsIG9yIG1vcmUpIHN0YXJ0cyB3aXRoIFwiUEFDS1wiLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9Jc1BhayhoZWFkZXIpIHtcbiAgcmV0dXJuIGhlYWRlci5ieXRlTGVuZ3RoID49IFBBS19IRUFERVJfQllURVMgJiZcbiAgICBTdHJpbmcuZnJvbUNoYXJDb2RlKGhlYWRlclswXSwgaGVhZGVyWzFdLCBoZWFkZXJbMl0sIGhlYWRlclszXSkgPT09IFwiUEFDS1wiO1xufVxuXG4vKipcbiAqIEEgcGFrJ3MgZGlyZWN0b3J5IGZyb20gaXRzIDEyLWJ5dGUgaGVhZGVyLCB0aGUgZGlyZWN0b3J5J3MgYnl0ZXMgKG51bGwgdG9cbiAqIGdldCBvbmx5IHdoZXJlIGl0IGlzKSBhbmQgdGhlIGZpbGUncyBzaXplOiB7IGRpcm9mcywgZGlybGVuLCBlbnRyaWVzIH0sIGVhY2hcbiAqIGVudHJ5IHsgbmFtZSwgb2Zmc2V0LCBzaXplIH0uIFRocm93cyBvbiBhbnl0aGluZyB0aGF0IGlzbid0IGEgcGFrIHdob3NlXG4gKiBlbnRyaWVzIGFsbCBsaWUgaW5zaWRlIHRoZSBmaWxlLlxuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X1Bha0RpcmVjdG9yeShoZWFkZXIsIGRpciwgZmlsZVNpemUpIHtcbiAgaWYgKENsaWVudF9Jc1BhayhoZWFkZXIpID09PSBmYWxzZSkgdGhyb3cgbmV3IEVycm9yKFwibm90IGEgcGFrXCIpO1xuICBjb25zdCB2aWV3ID0gbmV3IERhdGFWaWV3KGhlYWRlci5idWZmZXIsIGhlYWRlci5ieXRlT2Zmc2V0LCAxMik7XG4gIGNvbnN0IGRpcm9mcyA9IHZpZXcuZ2V0SW50MzIoNCwgdHJ1ZSk7XG4gIGNvbnN0IGRpcmxlbiA9IHZpZXcuZ2V0SW50MzIoOCwgdHJ1ZSk7XG4gIGlmIChcbiAgICBkaXJvZnMgPCBQQUtfSEVBREVSX0JZVEVTIHx8IGRpcmxlbiA8IDAgfHwgZGlybGVuICUgUEFLX0VOVFJZX0JZVEVTICE9PSAwIHx8XG4gICAgZGlyb2ZzICsgZGlybGVuID4gZmlsZVNpemVcbiAgKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwibm90IGEgcGFrIChiYWQgZGlyZWN0b3J5KVwiKTtcbiAgfVxuICBpZiAoZGlyID09PSBudWxsKSByZXR1cm4geyBkaXJvZnMsIGRpcmxlbiwgZW50cmllczogW10gfTtcbiAgY29uc3QgZHYgPSBuZXcgRGF0YVZpZXcoZGlyLmJ1ZmZlciwgZGlyLmJ5dGVPZmZzZXQsIGRpci5ieXRlTGVuZ3RoKTtcbiAgY29uc3QgZW50cmllcyA9IFtdO1xuICBmb3IgKGxldCBwb3MgPSAwOyBwb3MgKyBQQUtfRU5UUllfQllURVMgPD0gZGlybGVuOyBwb3MgKz0gUEFLX0VOVFJZX0JZVEVTKSB7XG4gICAgbGV0IG5hbWUgPSBcIlwiO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgUEFLX05BTUVfQllURVMgJiYgZGlyW3BvcyArIGldICE9PSAwOyBpKyspIHtcbiAgICAgIG5hbWUgKz0gU3RyaW5nLmZyb21DaGFyQ29kZShkaXJbcG9zICsgaV0pO1xuICAgIH1cbiAgICBjb25zdCBvZmZzZXQgPSBkdi5nZXRJbnQzMihwb3MgKyBQQUtfTkFNRV9CWVRFUywgdHJ1ZSk7XG4gICAgY29uc3Qgc2l6ZSA9IGR2LmdldEludDMyKHBvcyArIFBBS19OQU1FX0JZVEVTICsgNCwgdHJ1ZSk7XG4gICAgaWYgKG9mZnNldCA8IDAgfHwgc2l6ZSA8IDAgfHwgb2Zmc2V0ICsgc2l6ZSA+IGZpbGVTaXplKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJub3QgYSBwYWsgKFwiICsgbmFtZSArIFwiIGxpZXMgb3V0c2lkZSBpdClcIik7XG4gICAgfVxuICAgIGVudHJpZXMucHVzaCh7IG5hbWUsIG9mZnNldCwgc2l6ZSB9KTtcbiAgfVxuICByZXR1cm4geyBkaXJvZnMsIGRpcmxlbiwgZW50cmllcyB9O1xufVxuXG4vKiogVGhlIGRpcmVjdG9yeSBvZiBhIHBhayBoZWxkIHdob2xlIGluIGJ5dGVzIChDbGllbnRfUGFrRGlyZWN0b3J5KS4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfUGFrRW50cmllcyhieXRlcykge1xuICBjb25zdCB7IGRpcm9mcywgZGlybGVuIH0gPSBDbGllbnRfUGFrRGlyZWN0b3J5KGJ5dGVzLCBudWxsLCBieXRlcy5ieXRlTGVuZ3RoKTtcbiAgcmV0dXJuIENsaWVudF9QYWtEaXJlY3RvcnkoXG4gICAgYnl0ZXMsXG4gICAgYnl0ZXMuc3ViYXJyYXkoZGlyb2ZzLCBkaXJvZnMgKyBkaXJsZW4pLFxuICAgIGJ5dGVzLmJ5dGVMZW5ndGgsXG4gICkuZW50cmllcztcbn1cblxuLyoqXG4gKiBUaGUgcGFrIGJ5dGVzIHdpdGggZGF0YSBhZGRlZCBhcyBuYW1lLCBpbiBwbGFjZSBvZiBhbnkgZmlsZSBvZiB0aGF0IG5hbWUuXG4gKiBUaGUgZmlsZXMga2VlcCB0aGVpciBieXRlcyBhbmQgb3JkZXI6IG9ubHkgdGhlIGRpcmVjdG9yeSBpcyB3cml0dGVuIGFuZXcuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfUGFrQWRkKGJ5dGVzLCBuYW1lLCBkYXRhKSB7XG4gIGNvbnN0IHsgZGlyb2ZzLCBkaXJsZW4gfSA9IENsaWVudF9QYWtEaXJlY3RvcnkoYnl0ZXMsIG51bGwsIGJ5dGVzLmJ5dGVMZW5ndGgpO1xuICBjb25zdCBlbnRyaWVzID0gQ2xpZW50X1Bha0RpcmVjdG9yeShcbiAgICBieXRlcyxcbiAgICBieXRlcy5zdWJhcnJheShkaXJvZnMsIGRpcm9mcyArIGRpcmxlbiksXG4gICAgYnl0ZXMuYnl0ZUxlbmd0aCxcbiAgKS5lbnRyaWVzO1xuICBjb25zdCBrZXB0ID0gW107XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgZW50cmllcy5sZW5ndGg7IGkrKykge1xuICAgIGlmIChlbnRyaWVzW2ldLm5hbWUudG9Mb3dlckNhc2UoKSA9PT0gbmFtZS50b0xvd2VyQ2FzZSgpKSBjb250aW51ZTtcbiAgICBjb25zdCBhdCA9IGRpcm9mcyArIGkgKiBQQUtfRU5UUllfQllURVM7XG4gICAga2VwdC5wdXNoKGJ5dGVzLnN1YmFycmF5KGF0LCBhdCArIFBBS19FTlRSWV9CWVRFUykpO1xuICB9XG4gIC8vIHRoZSBlbmdpbmUgcmVmdXNlcyB0byBtb3VudCBhIHBhayBvZiBtb3JlXG4gIGlmIChrZXB0Lmxlbmd0aCA+PSBNQVhfRklMRVNfSU5fUEFDSykge1xuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIFwidGhlIHBhayBhbHJlYWR5IGhvbGRzIFwiICsga2VwdC5sZW5ndGggKyBcIiBmaWxlcywgd2l0aCBubyByb29tIGZvciBcIiArXG4gICAgICAgIG5hbWUgKyBcIjogc3BsaXQgaXQgaW50byBtb3JlIHBha3NcIixcbiAgICApO1xuICB9XG4gIGNvbnN0IG5ld0Rpcm9mcyA9IGJ5dGVzLmJ5dGVMZW5ndGggKyBkYXRhLmJ5dGVMZW5ndGg7XG4gIGNvbnN0IG5ld0RpcmxlbiA9IChrZXB0Lmxlbmd0aCArIDEpICogUEFLX0VOVFJZX0JZVEVTO1xuICBjb25zdCBvdXQgPSBuZXcgVWludDhBcnJheShuZXdEaXJvZnMgKyBuZXdEaXJsZW4pO1xuICBvdXQuc2V0KGJ5dGVzKTtcbiAgb3V0LnNldChkYXRhLCBieXRlcy5ieXRlTGVuZ3RoKTtcbiAga2VwdC5mb3JFYWNoKChyZWNvcmQsIGkpID0+IG91dC5zZXQocmVjb3JkLCBuZXdEaXJvZnMgKyBpICogUEFLX0VOVFJZX0JZVEVTKSk7XG4gIGNvbnN0IGFkZGVkID0gbmV3RGlyb2ZzICsga2VwdC5sZW5ndGggKiBQQUtfRU5UUllfQllURVM7XG4gIGZvciAobGV0IGkgPSAwOyBpIDwgbmFtZS5sZW5ndGg7IGkrKykgb3V0W2FkZGVkICsgaV0gPSBuYW1lLmNoYXJDb2RlQXQoaSk7XG4gIGNvbnN0IHZpZXcgPSBuZXcgRGF0YVZpZXcob3V0LmJ1ZmZlcik7XG4gIHZpZXcuc2V0SW50MzIoYWRkZWQgKyBQQUtfTkFNRV9CWVRFUywgYnl0ZXMuYnl0ZUxlbmd0aCwgdHJ1ZSk7XG4gIHZpZXcuc2V0SW50MzIoYWRkZWQgKyBQQUtfTkFNRV9CWVRFUyArIDQsIGRhdGEuYnl0ZUxlbmd0aCwgdHJ1ZSk7XG4gIHZpZXcuc2V0SW50MzIoNCwgbmV3RGlyb2ZzLCB0cnVlKTtcbiAgdmlldy5zZXRJbnQzMig4LCBuZXdEaXJsZW4sIHRydWUpO1xuICByZXR1cm4gb3V0O1xufVxuXG4vKipcbiAqIFRoZSBmb2xkZXJzIHVuZGVyIHRoZSBkYXRhIGZvbGRlciB3aG9zZSBwYWtzIGhvbGQgaWQncyBvciBvdGhlciBjb21tZXJjaWFsXG4gKiBkYXRhIChDTElFTlRfREFUQV9ESVJTIHJvd3MgbWFya2VkIGNvbW1lcmNpYWwpOiBhIGdhbWUncyBwYWtzIG1heSBub3QgcmVwZWF0IGEgZmlsZVxuICogb2YgdGhlaXJzIChDbGllbnRfQ29tbWVyY2lhbE1hdGNoZXMpLlxuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0NPTU1FUkNJQUxfRElSUyA9IE9iamVjdC5mcmVlemUoXG4gIENMSUVOVF9EQVRBX0RJUlMuZmlsdGVyKChyb3cpID0+IHJvdy5jb21tZXJjaWFsKS5tYXAoKHJvdykgPT4gcm93Lm5hbWUpLFxuKTtcblxuLyoqXG4gKiBGaWxlcyBzbWFsbGVyIHRoYW4gdGhpcyBhcmVuJ3QgY29tcGFyZWQ6IGEgZmV3IGJ5dGVzIG9mIGNvbmZpZyBjb3VsZCBtYXRjaFxuICogYnkgY2hhbmNlLlxuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX01BVENIX01JTl9CWVRFUyA9IDEwMjQ7XG5cbi8qKlxuICogV2hlcmUgYSBnYW1lJ3MgcGFrcyByZXBlYXQgYSBmaWxlIG9mIGlkJ3Mgb3IgY29tbWVyY2lhbCBkYXRhOiBhIGxpc3Qgb2ZcbiAqIFwiPGdhbWUgcGFrPjogPGVudHJ5PiBpcyA8Y29tbWVyY2lhbCBwYWs+OiA8ZW50cnk+XCIuIGdhbWUgaXMgW3sgcGF0aCwgYnl0ZXNcbiAqIH1dOyBjb21tZXJjaWFsIGlzIFt7IHBhdGgsIGVudHJpZXMsIHJlYWQoZW50cnkpIH1dIHdpdGggcmVhZCByZXNvbHZpbmcgdG8gYW5cbiAqIGVudHJ5J3MgYnl0ZXMgKHRoZSBwYWtzIGZvdW5kIHVuZGVyIENMSUVOVF9DT01NRVJDSUFMX0RJUlMpOyBvd24gaG9sZHMgdGhlXG4gKiBieXRlcyBvZiBJY2FybydzIG93biBwYWtzLCB3aG9zZSBmaWxlcyBhIGdhbWUgbWF5IHJlcGVhdC4gRmlsZXMgYXJlIG1hdGNoZWRcbiAqIGJ5IHNpemUsIHRoZW4gU0hBLTI1Niwgd2hhdGV2ZXIgdGhlaXIgbmFtZXMuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBDbGllbnRfQ29tbWVyY2lhbE1hdGNoZXMoZ2FtZSwgY29tbWVyY2lhbCwgb3duKSB7XG4gIGNvbnN0IGJ5U2l6ZSA9IG5ldyBNYXAoKTtcbiAgZm9yIChjb25zdCBwYWsgb2YgY29tbWVyY2lhbCkge1xuICAgIGZvciAoY29uc3QgZW50cnkgb2YgcGFrLmVudHJpZXMpIHtcbiAgICAgIGlmIChlbnRyeS5zaXplIDwgQ0xJRU5UX01BVENIX01JTl9CWVRFUykgY29udGludWU7XG4gICAgICBjb25zdCBsaXN0ID0gYnlTaXplLmdldChlbnRyeS5zaXplKTtcbiAgICAgIGlmIChsaXN0ID09PSB1bmRlZmluZWQpIGJ5U2l6ZS5zZXQoZW50cnkuc2l6ZSwgW3sgcGFrLCBlbnRyeSB9XSk7XG4gICAgICBlbHNlIGxpc3QucHVzaCh7IHBhaywgZW50cnkgfSk7XG4gICAgfVxuICB9XG4gIGNvbnN0IG93bmVkID0gbmV3IFNldCgpO1xuICBmb3IgKGNvbnN0IGJ5dGVzIG9mIG93bikge1xuICAgIGZvciAoY29uc3QgZW50cnkgb2YgQ2xpZW50X1Bha0VudHJpZXMoYnl0ZXMpKSB7XG4gICAgICBpZiAoYnlTaXplLmhhcyhlbnRyeS5zaXplKSA9PT0gZmFsc2UpIGNvbnRpbnVlO1xuICAgICAgb3duZWQuYWRkKFxuICAgICAgICBhd2FpdCBDbGllbnRfU2hhMjU2KFxuICAgICAgICAgIGJ5dGVzLnN1YmFycmF5KGVudHJ5Lm9mZnNldCwgZW50cnkub2Zmc2V0ICsgZW50cnkuc2l6ZSksXG4gICAgICAgICksXG4gICAgICApO1xuICAgIH1cbiAgfVxuICBjb25zdCBoYXNoZXMgPSBuZXcgTWFwKCk7XG4gIGNvbnN0IG1hdGNoZXMgPSBbXTtcbiAgZm9yIChjb25zdCB7IHBhdGgsIGJ5dGVzIH0gb2YgZ2FtZSkge1xuICAgIGZvciAoY29uc3QgZW50cnkgb2YgQ2xpZW50X1Bha0VudHJpZXMoYnl0ZXMpKSB7XG4gICAgICBjb25zdCBjYW5kaWRhdGVzID0gYnlTaXplLmdldChlbnRyeS5zaXplKTtcbiAgICAgIGlmIChjYW5kaWRhdGVzID09PSB1bmRlZmluZWQpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgaGFzaCA9IGF3YWl0IENsaWVudF9TaGEyNTYoXG4gICAgICAgIGJ5dGVzLnN1YmFycmF5KGVudHJ5Lm9mZnNldCwgZW50cnkub2Zmc2V0ICsgZW50cnkuc2l6ZSksXG4gICAgICApO1xuICAgICAgaWYgKG93bmVkLmhhcyhoYXNoKSkgY29udGludWU7XG4gICAgICBmb3IgKGNvbnN0IGMgb2YgY2FuZGlkYXRlcykge1xuICAgICAgICBjb25zdCBrZXkgPSBjLnBhay5wYXRoICsgXCJcXDBcIiArIGMuZW50cnkub2Zmc2V0O1xuICAgICAgICBsZXQgdGhlaXJzID0gaGFzaGVzLmdldChrZXkpO1xuICAgICAgICBpZiAodGhlaXJzID09PSB1bmRlZmluZWQpIHtcbiAgICAgICAgICB0aGVpcnMgPSBhd2FpdCBDbGllbnRfU2hhMjU2KGF3YWl0IGMucGFrLnJlYWQoYy5lbnRyeSkpO1xuICAgICAgICAgIGhhc2hlcy5zZXQoa2V5LCB0aGVpcnMpO1xuICAgICAgICB9XG4gICAgICAgIGlmICh0aGVpcnMgPT09IGhhc2gpIHtcbiAgICAgICAgICBtYXRjaGVzLnB1c2goXG4gICAgICAgICAgICBwYXRoICsgXCI6IFwiICsgZW50cnkubmFtZSArIFwiIGlzIFwiICsgYy5wYWsucGF0aCArIFwiOiBcIiArXG4gICAgICAgICAgICAgIGMuZW50cnkubmFtZSxcbiAgICAgICAgICApO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICB9XG4gIHJldHVybiBtYXRjaGVzO1xufVxuXG4vKiogSGV4IFNIQS0yNTYgb2YgYnl0ZXMuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gQ2xpZW50X1NoYTI1NihieXRlcykge1xuICBjb25zdCBkaWdlc3QgPSBuZXcgVWludDhBcnJheShhd2FpdCBjcnlwdG8uc3VidGxlLmRpZ2VzdChcIlNIQS0yNTZcIiwgYnl0ZXMpKTtcbiAgcmV0dXJuIEFycmF5LmZyb20oZGlnZXN0LCAoYikgPT4gYi50b1N0cmluZygxNikucGFkU3RhcnQoMiwgXCIwXCIpKS5qb2luKFwiXCIpO1xufVxuXG4vLyBsZW5ndGggYnl0ZXMgb2YgZmlsZSBmcm9tIG9mZnNldFxuYXN5bmMgZnVuY3Rpb24gcmVhZEF0KGZpbGUsIG9mZnNldCwgbGVuZ3RoKSB7XG4gIGNvbnN0IG91dCA9IG5ldyBVaW50OEFycmF5KGxlbmd0aCk7XG4gIGF3YWl0IGZpbGUuc2VlayhvZmZzZXQsIERlbm8uU2Vla01vZGUuU3RhcnQpO1xuICBsZXQgcG9zID0gMDtcbiAgd2hpbGUgKHBvcyA8IGxlbmd0aCkge1xuICAgIGNvbnN0IG4gPSBhd2FpdCBmaWxlLnJlYWQob3V0LnN1YmFycmF5KHBvcykpO1xuICAgIGlmIChuID09PSBudWxsKSB0aHJvdyBuZXcgRXJyb3IoXCJzaG9ydCByZWFkXCIpO1xuICAgIHBvcyArPSBuO1xuICB9XG4gIHJldHVybiBvdXQ7XG59XG5cbi8vIFRoZSAucGFrIGZpbGVzIHVuZGVyIGRpciwgdHdvIGZvbGRlcnMgZGVlcCAocmVyZWxlYXNlLzxhZGQtb24+LykuIFN5bWxpbmtzXG4vLyBhcmUgZm9sbG93ZWQ6IGlkJ3MgZGF0YSBsaW5rZWQgaW50byB0aGUgZGF0YSBmb2xkZXIgaXMgc3RpbGwgaWQncyBkYXRhLlxuYXN5bmMgZnVuY3Rpb24gZmluZFBha3MoZGlyLCBkZXB0aCwgb3V0KSB7XG4gIGxldCBlbnRyaWVzO1xuICB0cnkge1xuICAgIGVudHJpZXMgPSBhd2FpdCBBcnJheS5mcm9tQXN5bmMoRGVuby5yZWFkRGlyKGRpcikpO1xuICB9IGNhdGNoIChlKSB7XG4gICAgaWYgKGUgaW5zdGFuY2VvZiBEZW5vLmVycm9ycy5Ob3RGb3VuZCkgcmV0dXJuIG91dDtcbiAgICB0aHJvdyBlO1xuICB9XG4gIGZvciAoY29uc3QgZW50cnkgb2YgZW50cmllcykge1xuICAgIGNvbnN0IHBhdGggPSBkaXIgKyBcIi9cIiArIGVudHJ5Lm5hbWU7XG4gICAgbGV0IGluZm8gPSBlbnRyeTtcbiAgICBpZiAoZW50cnkuaXNTeW1saW5rKSB7XG4gICAgICB0cnkge1xuICAgICAgICBpbmZvID0gYXdhaXQgRGVuby5zdGF0KHBhdGgpO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIGNvbnRpbnVlOyAvLyBhIGJyb2tlbiBsaW5rXG4gICAgICB9XG4gICAgfVxuICAgIGlmIChpbmZvLmlzRGlyZWN0b3J5ICYmIGRlcHRoIDwgMikgYXdhaXQgZmluZFBha3MocGF0aCwgZGVwdGggKyAxLCBvdXQpO1xuICAgIGVsc2UgaWYgKGluZm8uaXNGaWxlICYmIC9cXC5wYWskL2kudGVzdChlbnRyeS5uYW1lKSkgb3V0LnB1c2gocGF0aCk7XG4gIH1cbiAgcmV0dXJuIG91dDtcbn1cblxuLy8gVGhlIHBha3Mgb2YgaWQncyBhbmQgY29tbWVyY2lhbCBkYXRhIGluIHRoZSBkYXRhIGZvbGRlciwgZm9yXG4vLyBDbGllbnRfQ29tbWVyY2lhbE1hdGNoZXM6IG9ubHkgdGhlaXIgZGlyZWN0b3JpZXMgYXJlIHJlYWQsIGFuZCBhbiBlbnRyeSdzXG4vLyBieXRlcyB3aGVuIGEgZ2FtZSdzIGZpbGUgaGFzIGl0cyBzaXplLiBDbG9zZSBlYWNoIG9uZSdzIGZpbGUgYWZ0ZXIgdXNlLlxuYXN5bmMgZnVuY3Rpb24gY29tbWVyY2lhbFBha3MoZGF0YURpcikge1xuICBjb25zdCBwYXRocyA9IFtdO1xuICAvLyB0aGUgZm9sZGVycyBpbiBhbnkgY2FzZSAoSUQxLyBvbiBhIGNhc2Utc2Vuc2l0aXZlIGRpc2spXG4gIGxldCBuYW1lcyA9IFtdO1xuICB0cnkge1xuICAgIG5hbWVzID0gKGF3YWl0IEFycmF5LmZyb21Bc3luYyhEZW5vLnJlYWREaXIoZGF0YURpcikpKS5tYXAoKGUpID0+IGUubmFtZSk7XG4gIH0gY2F0Y2ggKGUpIHtcbiAgICBpZiAoKGUgaW5zdGFuY2VvZiBEZW5vLmVycm9ycy5Ob3RGb3VuZCkgPT09IGZhbHNlKSB0aHJvdyBlO1xuICB9XG4gIGZvciAoY29uc3QgbmFtZSBvZiBuYW1lcykge1xuICAgIGlmIChDTElFTlRfQ09NTUVSQ0lBTF9ESVJTLmluY2x1ZGVzKG5hbWUudG9Mb3dlckNhc2UoKSkpIHtcbiAgICAgIGF3YWl0IGZpbmRQYWtzKGRhdGFEaXIgKyBuYW1lLCAwLCBwYXRocyk7XG4gICAgfVxuICB9XG4gIC8vIE9ubHkgYSBmaWxlIHdpdGhvdXQgYSBwYWsncyBtYWdpYyBpcyBwYXNzZWQgb3Zlci4gQW55IG90aGVyIGZhaWx1cmUgKGFcbiAgLy8gc2hvcnQgcmVhZCwgYSBiYWQgZGlyZWN0b3J5LCBhIHBlcm1pc3Npb25zIGVycm9yKSBzdG9wcyB0aGUgYnVpbGQ6IGEgcGFrXG4gIC8vIHRoYXQgaXNuJ3QgcmVhZCBjYW4ndCBiZSBjb21wYXJlZCwgc28gdGhlIGNoZWNrIHdvdWxkIHBhc3MgaXRcbiAgY29uc3QgcGFrcyA9IFtdO1xuICB0cnkge1xuICAgIGZvciAoY29uc3QgcGF0aCBvZiBwYXRocykge1xuICAgICAgY29uc3QgcGFrID0gYXdhaXQgY29tbWVyY2lhbFBhayhwYXRoKTtcbiAgICAgIGlmIChwYWsgIT09IG51bGwpIHBha3MucHVzaChwYWspO1xuICAgIH1cbiAgfSBjYXRjaCAoZSkge1xuICAgIGZvciAoY29uc3QgcGFrIG9mIHBha3MpIHBhay5maWxlLmNsb3NlKCk7XG4gICAgdGhyb3cgZTtcbiAgfVxuICByZXR1cm4gcGFrcztcbn1cblxuLy8gT25lIGNvbW1lcmNpYWwgcGFrIG9wZW5lZCBmb3IgQ2xpZW50X0NvbW1lcmNpYWxNYXRjaGVzLCBvciBudWxsIGZvciBhIGZpbGVcbi8vIHRoYXQgaXNuJ3QgYSBwYWsgYXQgYWxsIChubyBcIlBBQ0tcIiBtYWdpYykuIFRocm93cywgbmFtaW5nIHBhdGgsIG9uIGFueXRoaW5nXG4vLyBlbHNlIHRoYXQgc3RvcHMgaXQgYmVpbmcgcmVhZC5cbmFzeW5jIGZ1bmN0aW9uIGNvbW1lcmNpYWxQYWsocGF0aCkge1xuICBsZXQgZmlsZSA9IG51bGw7XG4gIHRyeSB7XG4gICAgZmlsZSA9IGF3YWl0IERlbm8ub3BlbihwYXRoKTtcbiAgICBjb25zdCBzaXplID0gKGF3YWl0IGZpbGUuc3RhdCgpKS5zaXplO1xuICAgIGlmIChzaXplIDwgUEFLX0hFQURFUl9CWVRFUykge1xuICAgICAgZmlsZS5jbG9zZSgpO1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICAgIGNvbnN0IGhlYWRlciA9IGF3YWl0IHJlYWRBdChmaWxlLCAwLCBQQUtfSEVBREVSX0JZVEVTKTtcbiAgICBpZiAoQ2xpZW50X0lzUGFrKGhlYWRlcikgPT09IGZhbHNlKSB7XG4gICAgICBmaWxlLmNsb3NlKCk7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gICAgY29uc3QgeyBkaXJvZnMsIGRpcmxlbiB9ID0gQ2xpZW50X1Bha0RpcmVjdG9yeShoZWFkZXIsIG51bGwsIHNpemUpO1xuICAgIGNvbnN0IHsgZW50cmllcyB9ID0gQ2xpZW50X1Bha0RpcmVjdG9yeShcbiAgICAgIGhlYWRlcixcbiAgICAgIGF3YWl0IHJlYWRBdChmaWxlLCBkaXJvZnMsIGRpcmxlbiksXG4gICAgICBzaXplLFxuICAgICk7XG4gICAgcmV0dXJuIHtcbiAgICAgIHBhdGgsXG4gICAgICBlbnRyaWVzLFxuICAgICAgcmVhZDogKGVudHJ5KSA9PiByZWFkQXQoZmlsZSwgZW50cnkub2Zmc2V0LCBlbnRyeS5zaXplKSxcbiAgICAgIGZpbGUsXG4gICAgfTtcbiAgfSBjYXRjaCAoZSkge1xuICAgIGlmIChmaWxlICE9PSBudWxsKSBmaWxlLmNsb3NlKCk7XG4gICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgXCJjYW4ndCByZWFkIFwiICsgcGF0aCArIFwiIHRvIGNvbXBhcmUgYSBnYW1lJ3MgcGFrcyB3aXRoIGl0OiBcIiArXG4gICAgICAgIChlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSkpLFxuICAgICk7XG4gIH1cbn1cblxuLy8gVGhlIGJ5dGVzIG9mIHRoZSBmaWxlIGNhbGxlZCBuYW1lIGluIGRpciwgb3IgbnVsbCBpZiB0aGVyZSBpcyBub25lLiBUaHJvd3Ncbi8vIG9uIGFueXRoaW5nIGJ1dCBhIHBsYWluIGZpbGUgdW5kZXIgdGhlIGFzc2V0IGxpbWl0XG5hc3luYyBmdW5jdGlvbiByZWFkUGxhaW5GaWxlKGRpciwgbmFtZSkge1xuICBjb25zdCBwYXRoID0gZGlyICsgXCIvXCIgKyBuYW1lO1xuICBsZXQgaW5mbztcbiAgdHJ5IHtcbiAgICBpbmZvID0gYXdhaXQgRGVuby5sc3RhdChwYXRoKTtcbiAgfSBjYXRjaCAoZSkge1xuICAgIGlmIChlIGluc3RhbmNlb2YgRGVuby5lcnJvcnMuTm90Rm91bmQpIHJldHVybiBudWxsO1xuICAgIHRocm93IGU7XG4gIH1cbiAgaWYgKGluZm8uaXNTeW1saW5rKSB0aHJvdyBuZXcgRXJyb3IocGF0aCArIFwiIGlzIGEgc3ltbGlua1wiKTtcbiAgaWYgKGluZm8uaXNGaWxlID09PSBmYWxzZSkgdGhyb3cgbmV3IEVycm9yKHBhdGggKyBcIiBpcyBub3QgYSBmaWxlXCIpO1xuICBpZiAoaW5mby5zaXplID4gQ0xJRU5UX01BWF9GSUxFX0JZVEVTKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKHBhdGggKyBcIiBpcyBvdmVyIHRoZSAyNSBNaUIgYXNzZXQgbGltaXRcIik7XG4gIH1cbiAgcmV0dXJuIGF3YWl0IERlbm8ucmVhZEZpbGUocGF0aCk7XG59XG5cbi8vIFdoYXQgZ2FtZURpcidzIGljYXJvLmpzb24gYXNrcyBvZiB0aGUgcGFnZTogeyBzZXR0aW5ncywgaWNvbiwgc2hhcmVJbWFnZSB9LFxuLy8gdGhlIGxhc3QgdHdvIHRoZSBmaWxlcycgYnl0ZXMgb3IgbnVsbC4gTnVsbCB3aXRob3V0IGFuIGljYXJvLmpzb25cbmFzeW5jIGZ1bmN0aW9uIHJlYWRTZXR0aW5ncyhnYW1lRGlyLCBnYW1lKSB7XG4gIGNvbnN0IGJ5dGVzID0gYXdhaXQgcmVhZFBsYWluRmlsZShnYW1lRGlyLCBDTElFTlRfU0VUVElOR1NfRklMRSk7XG4gIGlmIChieXRlcyA9PT0gbnVsbCkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHBhdGggPSBnYW1lRGlyICsgXCIvXCIgKyBDTElFTlRfU0VUVElOR1NfRklMRTtcbiAgbGV0IHNldHRpbmdzO1xuICB0cnkge1xuICAgIHNldHRpbmdzID0gQ2xpZW50X0dhbWVTZXR0aW5ncyhuZXcgVGV4dERlY29kZXIoKS5kZWNvZGUoYnl0ZXMpLCBnYW1lKTtcbiAgfSBjYXRjaCAoZSkge1xuICAgIHRocm93IG5ldyBFcnJvcihwYXRoICsgXCI6IFwiICsgZS5tZXNzYWdlKTtcbiAgfVxuICBjb25zdCBpbWFnZSA9IGFzeW5jIChuYW1lLCBjaGVjaykgPT4ge1xuICAgIGlmIChuYW1lID09PSB1bmRlZmluZWQpIHJldHVybiBudWxsO1xuICAgIGNvbnN0IGZpbGUgPSBhd2FpdCByZWFkUGxhaW5GaWxlKGdhbWVEaXIsIG5hbWUpO1xuICAgIGlmIChmaWxlID09PSBudWxsKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IocGF0aCArIFwiIG5hbWVzIFwiICsgbmFtZSArIFwiLCB3aGljaCBpc24ndCB0aGVyZVwiKTtcbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIGNoZWNrKGZpbGUpO1xuICAgIH0gY2F0Y2ggKGUpIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihnYW1lRGlyICsgXCIvXCIgKyBuYW1lICsgXCI6IFwiICsgZS5tZXNzYWdlKTtcbiAgICB9XG4gICAgcmV0dXJuIGZpbGU7XG4gIH07XG4gIHJldHVybiB7XG4gICAgc2V0dGluZ3MsXG4gICAgZmlsZTogYnl0ZXMsXG4gICAgaWNvbjogYXdhaXQgaW1hZ2Uoc2V0dGluZ3MuaWNvbiwgQ2xpZW50X0NoZWNrSWNvbiksXG4gICAgc2hhcmVJbWFnZTogYXdhaXQgaW1hZ2Uoc2V0dGluZ3Muc2hhcmVJbWFnZSwgQ2xpZW50X1BuZ1NpemUpLFxuICB9O1xufVxuXG4vKipcbiAqIEEgZ2FtZSBkaXJlY3RvcnkncyBwYWtzIGZyb20gPGRhdGFEaXI+L2ljYXJvLzxnYW1lPi8gKGRhdGFEaXIgZW5kaW5nIGluXG4gKiBcIi9cIiksIGNoZWNrZWQ6IHRoZSBuYW1lIChDbGllbnRfR2FtZURlbnlSZWFzb24pLCB0aGUgbGlzdGluZ1xuICogKENsaWVudF9HYW1lUGFrcyksIG5vIHN5bWxpbmsgb24gdGhlIHdheSwgZWFjaCBhIHBhayB1bmRlciB0aGUgYXNzZXQgbGltaXQsXG4gKiBhbmQgbm9uZSByZXBlYXRpbmcgYSBmaWxlIG9mIGlkJ3Mgb3IgY29tbWVyY2lhbCBkYXRhIGluIHRoZSBzYW1lIGRhdGEgZm9sZGVyXG4gKiAoQ2xpZW50X0NvbW1lcmNpYWxNYXRjaGVzOyBvd24gYXJlIEljYXJvJ3Mgb3duIHBha3MpLiBJdHMgaWNhcm8uanNvbiwgaWYgaXRcbiAqIGhhcyBvbmUsIGlzIGNoZWNrZWQgd2l0aCB0aGUgZmlsZXMgaXQgbmFtZXMgKGdhbWVfc2V0dGluZ3MuanMpLiBSZXNvbHZlcyB0b1xuICogeyBwYWtzLCBza2lwcGVkLCBjb21wYXJlZCwgcGFnZSB9OiBwYWtzIFt7IHBhdGgsIGZyb20sIGJ5dGVzIH1dIHdpdGggcGF0aCBpblxuICogZGlzdC8sIHNraXBwZWQgdGhlIG5hbWVzIGxlZnQgb3V0LCBjb21wYXJlZCBob3cgbWFueSBjb21tZXJjaWFsIHBha3Mgd2VyZVxuICogcmVhZCwgcGFnZSB7IHNldHRpbmdzLCBpY29uLCBzaGFyZUltYWdlIH0gb3IgbnVsbC4gVGhyb3dzIG9uIGEgcHJvYmxlbS4gTmVlZHMgLS1hbGxvdy1yZWFkIGZvciB0aGUgZGF0YSBmb2xkZXIuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBDbGllbnRfUmVhZEdhbWUoZGF0YURpciwgZ2FtZSwgb3duKSB7XG4gIGNvbnN0IHJlYXNvbiA9IENsaWVudF9HYW1lRGVueVJlYXNvbihnYW1lKTtcbiAgaWYgKHJlYXNvbiAhPT0gbnVsbCkge1xuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIFwid29uJ3QgZGVwbG95IGdhbWUgXCIgKyBKU09OLnN0cmluZ2lmeShnYW1lKSArIFwiOiBcIiArIHJlYXNvbixcbiAgICApO1xuICB9XG4gIGNvbnN0IGljYXJvRGlyID0gZGF0YURpciArIFwiaWNhcm9cIjtcbiAgY29uc3QgZ2FtZURpciA9IGljYXJvRGlyICsgXCIvXCIgKyBnYW1lO1xuICBmb3IgKGNvbnN0IGRpciBvZiBbaWNhcm9EaXIsIGdhbWVEaXJdKSB7XG4gICAgbGV0IGluZm87XG4gICAgdHJ5IHtcbiAgICAgIGluZm8gPSBhd2FpdCBEZW5vLmxzdGF0KGRpcik7XG4gICAgfSBjYXRjaCAoZSkge1xuICAgICAgaWYgKGUgaW5zdGFuY2VvZiBEZW5vLmVycm9ycy5Ob3RGb3VuZCkge1xuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoZGlyICsgXCIvIGRvZXNuJ3QgZXhpc3RcIik7XG4gICAgICB9XG4gICAgICB0aHJvdyBlO1xuICAgIH1cbiAgICBpZiAoaW5mby5pc1N5bWxpbmspIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgZGlyICsgXCIgaXMgYSBzeW1saW5rOiBhIGdhbWUncyBwYWtzIG11c3QgYmUgaW4gaXRzIG93biBmb2xkZXJcIixcbiAgICAgICk7XG4gICAgfVxuICAgIGlmIChpbmZvLmlzRGlyZWN0b3J5ID09PSBmYWxzZSkgdGhyb3cgbmV3IEVycm9yKGRpciArIFwiIGlzIG5vdCBhIGZvbGRlclwiKTtcbiAgfVxuXG4gIGNvbnN0IHsgcGFrczogbmFtZXMsIHNraXBwZWQsIGVycm9yIH0gPSBDbGllbnRfR2FtZVBha3MoXG4gICAgYXdhaXQgQXJyYXkuZnJvbUFzeW5jKERlbm8ucmVhZERpcihnYW1lRGlyKSksXG4gICk7XG4gIGlmIChlcnJvciAhPT0gbnVsbCkgdGhyb3cgbmV3IEVycm9yKGdhbWVEaXIgKyBcIi86IFwiICsgZXJyb3IpO1xuXG4gIGNvbnN0IHBhZ2UgPSBhd2FpdCByZWFkU2V0dGluZ3MoZ2FtZURpciwgZ2FtZSk7XG4gIGNvbnN0IHVzZWQgPSBwYWdlID09PSBudWxsID9cbiAgICBbXSA6XG4gICAgW0NMSUVOVF9TRVRUSU5HU19GSUxFLCBwYWdlLnNldHRpbmdzLmljb24sIHBhZ2Uuc2V0dGluZ3Muc2hhcmVJbWFnZV07XG5cbiAgY29uc3QgcGFrcyA9IFtdO1xuICBmb3IgKGxldCBpID0gMDsgaSA8IG5hbWVzLmxlbmd0aDsgaSsrKSB7XG4gICAgY29uc3QgZnJvbSA9IGdhbWVEaXIgKyBcIi9cIiArIG5hbWVzW2ldO1xuICAgIGNvbnN0IGluZm8gPSBhd2FpdCBEZW5vLmxzdGF0KGZyb20pO1xuICAgIGlmIChpbmZvLmlzRmlsZSA9PT0gZmFsc2UpIHRocm93IG5ldyBFcnJvcihmcm9tICsgXCIgaXMgbm90IGEgZmlsZVwiKTtcbiAgICBpZiAoaW5mby5zaXplID4gQ0xJRU5UX01BWF9GSUxFX0JZVEVTKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgIGZyb20gKyBcIiBpcyBcIiArIGluZm8uc2l6ZSArIFwiIGJ5dGVzLCBvdmVyIHRoZSAyNSBNaUIgYXNzZXQgbGltaXQ6IFwiICtcbiAgICAgICAgICBcInNwbGl0IGl0IGludG8gbW9yZSBwYWtzXCIsXG4gICAgICApO1xuICAgIH1cbiAgICBjb25zdCBieXRlcyA9IGF3YWl0IERlbm8ucmVhZEZpbGUoZnJvbSk7XG4gICAgdHJ5IHtcbiAgICAgIENsaWVudF9QYWtFbnRyaWVzKGJ5dGVzKTtcbiAgICB9IGNhdGNoIChlKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoZnJvbSArIFwiOiBcIiArIGUubWVzc2FnZSk7XG4gICAgfVxuICAgIHBha3MucHVzaCh7IHBhdGg6IENsaWVudF9HYW1lUGFrUGF0aChnYW1lLCBpKSwgZnJvbSwgYnl0ZXMgfSk7XG4gIH1cblxuICBjb25zdCBjb21tZXJjaWFsID0gYXdhaXQgY29tbWVyY2lhbFBha3MoZGF0YURpcik7XG4gIHRyeSB7XG4gICAgY29uc3QgbWF0Y2hlcyA9IGF3YWl0IENsaWVudF9Db21tZXJjaWFsTWF0Y2hlcyhcbiAgICAgIHBha3MubWFwKChwKSA9PiAoeyBwYXRoOiBwLmZyb20sIGJ5dGVzOiBwLmJ5dGVzIH0pKSxcbiAgICAgIGNvbW1lcmNpYWwsXG4gICAgICBvd24sXG4gICAgKTtcbiAgICBpZiAobWF0Y2hlcy5sZW5ndGggPiAwKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgIFwicmVmdXNpbmcgdG8gZGVwbG95IGZpbGVzIG9mIGlkJ3Mgb3IgY29tbWVyY2lhbCBkYXRhOlxcblwiICtcbiAgICAgICAgICBtYXRjaGVzLm1hcCgobSkgPT4gXCIgIFwiICsgbSkuam9pbihcIlxcblwiKSxcbiAgICAgICk7XG4gICAgfVxuICB9IGZpbmFsbHkge1xuICAgIGZvciAoY29uc3QgcGFrIG9mIGNvbW1lcmNpYWwpIHBhay5maWxlLmNsb3NlKCk7XG4gIH1cbiAgY29uc3QgZmlyc3RNYXAgPSBwYWdlPy5zZXR0aW5ncy5maXJzdE1hcDtcbiAgaWYgKGZpcnN0TWFwICE9PSB1bmRlZmluZWQpIHtcbiAgICAvLyB0aGUgZW5naW5lIGZpbmRzIGZpbGVzIHdoYXRldmVyIHRoZWlyIGNhc2VcbiAgICBjb25zdCBic3AgPSAoXCJtYXBzL1wiICsgZmlyc3RNYXAgKyBcIi5ic3BcIikudG9Mb3dlckNhc2UoKTtcbiAgICBjb25zdCBmb3VuZCA9IFsuLi5wYWtzLm1hcCgocCkgPT4gcC5ieXRlcyksIC4uLm93bl0uc29tZSgoYnl0ZXMpID0+XG4gICAgICBDbGllbnRfUGFrRW50cmllcyhieXRlcykuc29tZSgoZSkgPT4gZS5uYW1lLnRvTG93ZXJDYXNlKCkgPT09IGJzcClcbiAgICApO1xuICAgIGlmIChmb3VuZCA9PT0gZmFsc2UpIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgZ2FtZURpciArIFwiL1wiICsgQ0xJRU5UX1NFVFRJTkdTX0ZJTEUgKyBcIjogZmlyc3RNYXAgXCIgK1xuICAgICAgICAgIEpTT04uc3RyaW5naWZ5KGZpcnN0TWFwKSArIFwiIGhhcyBubyBcIiArIGJzcCArXG4gICAgICAgICAgXCIgaW4gdGhlIGdhbWUncyBwYWtzIG9yIEljYXJvJ3NcIixcbiAgICAgICk7XG4gICAgfVxuICB9XG4gIC8vIHRoZSBlbmdpbmUgcmVhZHMgdGhlIHNldHRpbmdzIGZyb20gdGhlIGdhbWUncyBsYXN0IHBhaywgd2hpY2ggd2lucyBvdmVyXG4gIC8vIHRoZSBvdGhlcnNcbiAgY29uc3QgbGFzdCA9IHBha3MuYXQoLTEpO1xuICBpZiAocGFnZSAhPT0gbnVsbCAmJiBsYXN0ICE9PSB1bmRlZmluZWQpIHtcbiAgICB0cnkge1xuICAgICAgbGFzdC5ieXRlcyA9IENsaWVudF9QYWtBZGQobGFzdC5ieXRlcywgQ0xJRU5UX1NFVFRJTkdTX0ZJTEUsIHBhZ2UuZmlsZSk7XG4gICAgfSBjYXRjaCAoZSkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKGxhc3QuZnJvbSArIFwiOiBcIiArIGUubWVzc2FnZSk7XG4gICAgfVxuICAgIGlmIChsYXN0LmJ5dGVzLmJ5dGVMZW5ndGggPiBDTElFTlRfTUFYX0ZJTEVfQllURVMpIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgbGFzdC5mcm9tICsgXCIgd2l0aCBcIiArIENMSUVOVF9TRVRUSU5HU19GSUxFICtcbiAgICAgICAgICBcIiBpcyBvdmVyIHRoZSAyNSBNaUIgYXNzZXQgbGltaXQ6IHNwbGl0IGl0IGludG8gbW9yZSBwYWtzXCIsXG4gICAgICApO1xuICAgIH1cbiAgfVxuICByZXR1cm4ge1xuICAgIHBha3MsXG4gICAgc2tpcHBlZDogc2tpcHBlZC5maWx0ZXIoKG5hbWUpID0+IHVzZWQuaW5jbHVkZXMobmFtZSkgPT09IGZhbHNlKSxcbiAgICBjb21wYXJlZDogY29tbWVyY2lhbC5sZW5ndGgsXG4gICAgcGFnZSxcbiAgfTtcbn1cbiIsIi8vIFdoYXQgdGhlIGNsaWVudCBidWlsZCBkb2VzIHdpdGggVml0ZSdzIG91dHB1dCAoYnVpbGQuanMpOiB3aGljaCBmaWxlcyBhcmVcbi8vIGJ1bmRsZSBpbnB1dHMgYW5kIHdoaWNoIGVtaXR0ZWQgZmlsZXMgbWF5IHNoaXAsIHNvdXJjZSBtYXBzIHJld3JpdHRlbiB0b1xuLy8gbmFtZSByZXBvc2l0b3J5IHBhdGhzLCB0aGUgc2VydmljZSB3b3JrZXIncyBwcmVjYWNoZSBhbmQgYnVpbGQgaWQsIGFuZCB0aGVcbi8vIF9oZWFkZXJzIGZpbGUgd2l0aCBpdHMgQ1NQIGhhc2hlcyBhbmQgY2FjaGluZyBydWxlcy5cblxuaW1wb3J0IHsgQ2xpZW50X1NoYTI1NiB9IGZyb20gXCIuL2dhbWVfc2hpcC5qc1wiO1xuaW1wb3J0IHsgQ2xpZW50X0RlbnlSZWFzb24sIENMSUVOVF9QQUtTLCBDTElFTlRfV0VCIH0gZnJvbSBcIi4vcG9saWN5LmpzXCI7XG5cbi8qKlxuICogVGhlIGVuZ2luZSdzIGVudHJ5IHBvaW50OiBpdHMgcmVwb3NpdG9yeSBwYXRoLCBhbmQgdGhlIFVSTCBzdy5qcydzIFNIRUxMXG4gKiBuYW1lcyBpdCBieSBiZWZvcmUgYSBidWlsZCByZXBsYWNlcyBpdCAoYXBwcy93ZWIvaW5kZXguaHRtbCBsb2FkcyBpdCBhc1xuICogc3JjL21haW4udHMsIHdoaWNoIHRoZSBkZXYgc2VydmVyIHNlcnZlcyBhdCAvYXBwcy93ZWIvc3JjL21haW4udHMpLlxuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0JVTkRMRSA9IFwiYXBwcy93ZWIvc3JjL21haW4udHNcIjtcblxuLyoqXG4gKiBUaGUgQ29udGVudC1UeXBlIF9oZWFkZXJzIGdpdmVzIHRoZSBwYWtzLiBDbG91ZGZsYXJlIGNvbXByZXNzZXMgYVxuICogcmVzcG9uc2Ugb25seSB3aGVuIGl0cyB0eXBlIGlzIG9uIGEgZml4ZWQgbGlzdCwgd2hpY2ggaGFzIG5vXG4gKiBhcHBsaWNhdGlvbi9vY3RldC1zdHJlYW07IHRoaXMgaXMgdGhlIGxpc3QncyB0eXBlIGZvciBvcGFxdWUgYmluYXJ5IGRhdGEuXG4gKiBUaGUgZW5naW5lIHJlYWRzIHRoZSBieXRlcyBhbmQgaWdub3JlcyB0aGUgdHlwZS5cbiAqL1xuZXhwb3J0IGNvbnN0IENMSUVOVF9QQUtfVFlQRSA9IFwiYXBwbGljYXRpb24veC1wcm90b2J1ZlwiO1xuXG5jb25zdCBWSVRFX0FTU0VUID0gL15hc3NldHNcXC9bXi9dK1xcLihqc3xqc1xcLm1hcHxjc3N8Y3NzXFwubWFwfHdhc20pJC87XG5jb25zdCBDQUNIRV9OQU1FX1JFID0gLyhjb25zdCBDQUNIRV9OQU1FID0gXCJpY2Fyby12XFxkKykoXCI7KS87XG5cbi8qKlxuICogV2hldGhlciBhIHNlbGVjdGVkIGZpbGUgaXMgY29uc3VtZWQgYnkgVml0ZSAob3IgcmVwbGFjZWQgYnkgaXRzIG91dHB1dClcbiAqIHJhdGhlciB0aGFuIGNvcGllZCByYXcgaW50byBkaXN0Ly5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9Jc0J1bmRsZUlucHV0KHBhdGgpIHtcbiAgcmV0dXJuIHBhdGggPT09IENMSUVOVF9CVU5ETEUgfHwgcGF0aCA9PT0gQ0xJRU5UX1dFQiArIFwiaW5kZXguaHRtbFwiIHx8XG4gICAgcGF0aC5zdGFydHNXaXRoKFwic3JjL1wiKSB8fCBwYXRoLnN0YXJ0c1dpdGgoQ0xJRU5UX1dFQiArIFwic3JjL1wiKSB8fFxuICAgIHBhdGguc3RhcnRzV2l0aChcImFwcHMvaGVhZGxlc3MvYWdlbnQvXCIpIHx8XG4gICAgcGF0aC5zdGFydHNXaXRoKFwidmVuZG9yL1wiKTtcbn1cblxuLyoqIFdoZXRoZXIgYSBwYXRoIGVtaXR0ZWQgYnkgVml0ZSBpcyBhbGxvd2VkIGluIGRpc3QvLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9Jc1ZpdGVBc3NldChwYXRoKSB7XG4gIGlmIChDbGllbnRfRGVueVJlYXNvbihwYXRoKSAhPT0gbnVsbCkgcmV0dXJuIGZhbHNlO1xuICByZXR1cm4gcGF0aCA9PT0gXCJpbmRleC5odG1sXCIgfHwgVklURV9BU1NFVC50ZXN0KHBhdGgpO1xufVxuXG4vKiogQXJndW1lbnRzIGZvciBgZGVubyBydW5gIG9mIHRoZSBWaXRlIHByb2R1Y3Rpb24gYnVpbGQuIFRoZSB2ZXJzaW9uIGlzXG4gKiBkZW5vLmpzb24ncyBgdml0ZWAgaW1wb3J0LiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9WaXRlQXJncygpIHtcbiAgcmV0dXJuIFtcbiAgICBcInJ1blwiLFxuICAgIFwiLUFcIixcbiAgICBcInZpdGVcIixcbiAgICBcImJ1aWxkXCIsXG4gICAgXCItLWNvbmZpZ1wiLFxuICAgIFwidml0ZS5jb25maWcudHNcIixcbiAgXTtcbn1cblxuLyoqIFRoZSBucG0gcGFja2FnZXMgdGhlIHBhZ2UgYnVuZGxlcyAoZGVuby5qc29uLCBUSElSRF9QQVJUWS5tZCkgKi9cbmV4cG9ydCBjb25zdCBCVU5ETEVEX1BBQ0tBR0VTID0gW1widGhyZWVcIiwgXCJsZWFuLXFyXCIsIFwiZmZsYXRlXCJdO1xuY29uc3QgREVOT19TVE9SRSA9IFwiL25vZGVfbW9kdWxlcy8uZGVuby9cIjtcblxuLyoqXG4gKiBtYXAgd2l0aCBlYWNoIHNvdXJjZSBuYW1lZCBieSBpdHMgcmVwb3NpdG9yeSBwYXRoOiB0aGUgYnVuZGxlciB3cml0ZXMgcGF0aHNcbiAqIHJlbGF0aXZlIHRvIG1hcFVSTCwgd2hpY2ggbmFtZSB0aGUgYnVpbGQgbWFjaGluZSdzIGZvbGRlcnMgd2hlbiB0aGF0IGlzXG4gKiBvdXRzaWRlIHRoZSByZXBvc2l0b3J5LiBUaHJvd3MgaWYgYSBzb3VyY2UgaXNuJ3Qgb25lIG9mIGlucHV0cyAob3IgVml0ZSdzXG4gKiBlbXB0eSBicm93c2VyIGV4dGVybmFsIHN0dWIpLCBzbyBub3RoaW5nIGdpdCBkb2Vzbid0IHRyYWNrIGdldHMgaW50byB0aGVcbiAqIGJ1bmRsZS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9Tb3VyY2VNYXAobWFwLCBtYXBVUkwsIHJvb3RVUkwsIGlucHV0cykge1xuICBjb25zdCBwYXRocyA9IG5ldyBNYXAoXG4gICAgaW5wdXRzLm1hcCgocGF0aCkgPT4gW25ldyBVUkwocGF0aCwgcm9vdFVSTCkuaHJlZiwgcGF0aF0pLFxuICApO1xuICBjb25zdCBzb3VyY2VzID0gbWFwLnNvdXJjZXMubWFwKChzb3VyY2UpID0+IHtcbiAgICBpZiAoXG4gICAgICBzb3VyY2UgPT09IFwiX192aXRlLWJyb3dzZXItZXh0ZXJuYWxcIiB8fFxuICAgICAgc291cmNlLmVuZHNXaXRoKFwiL19fdml0ZS1icm93c2VyLWV4dGVybmFsXCIpXG4gICAgKSB7XG4gICAgICByZXR1cm4gXCJfX3ZpdGUtYnJvd3Nlci1leHRlcm5hbFwiO1xuICAgIH1cbiAgICBjb25zdCByZXNvbHZlZCA9IG5ldyBVUkwoc291cmNlLCBtYXBVUkwpLmhyZWY7XG4gICAgY29uc3QgcGF0aCA9IHBhdGhzLmdldChyZXNvbHZlZCk7XG4gICAgaWYgKHBhdGggIT09IHVuZGVmaW5lZCkge1xuICAgICAgcmV0dXJuIHBhdGg7XG4gICAgfVxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBCVU5ETEVEX1BBQ0tBR0VTKSB7XG4gICAgICBjb25zdCBwcmVmaXggPSBuZXcgVVJMKFwibm9kZV9tb2R1bGVzL1wiICsgbmFtZSArIFwiL1wiLCByb290VVJMKS5ocmVmO1xuICAgICAgaWYgKHJlc29sdmVkLnN0YXJ0c1dpdGgocHJlZml4KSkge1xuICAgICAgICBjb25zdCByZWwgPSBcIm5vZGVfbW9kdWxlcy9cIiArIG5hbWUgKyBcIi9cIiArXG4gICAgICAgICAgcmVzb2x2ZWQuc2xpY2UocHJlZml4Lmxlbmd0aCk7XG4gICAgICAgIGlmIChDbGllbnRfRGVueVJlYXNvbihyZWwpID09PSBudWxsKSByZXR1cm4gcmVsO1xuICAgICAgfVxuICAgICAgLy8gRGVubydzIG5vZGVfbW9kdWxlcy88bmFtZT4gaXMgYSBzeW1saW5rIGludG8gbm9kZV9tb2R1bGVzLy5kZW5vLywgYW5kXG4gICAgICAvLyBhIHBhY2thZ2UncyBvd24gZGVwZW5kZW5jaWVzIGFyZSBvbmx5IHRoZXJlLiBWaXRlIHJlY29yZHMgdGhlIHJlYWxcbiAgICAgIC8vIHBhdGguIE5hbWUgaXQgYXMgbm9kZV9tb2R1bGVzLzxuYW1lPi8gc28gdGhlIG1hcCBtYXRjaGVzIHRoZSBhbGxvd2xpc3RcbiAgICAgIC8vIGFuZCBkb2Vzbid0IHJlY29yZCB0aGUgc3RvcmUgbGF5b3V0LlxuICAgICAgY29uc3QgbWFya2VyID0gXCIvbm9kZV9tb2R1bGVzL1wiICsgbmFtZSArIFwiL1wiO1xuICAgICAgY29uc3QgbWFya2VyQXQgPSByZXNvbHZlZC5sYXN0SW5kZXhPZihtYXJrZXIpO1xuICAgICAgaWYgKHJlc29sdmVkLmluY2x1ZGVzKERFTk9fU1RPUkUpID09PSB0cnVlICYmIG1hcmtlckF0ICE9PSAtMSkge1xuICAgICAgICBjb25zdCByZWwgPSBcIm5vZGVfbW9kdWxlcy9cIiArIG5hbWUgKyBcIi9cIiArXG4gICAgICAgICAgcmVzb2x2ZWQuc2xpY2UobWFya2VyQXQgKyBtYXJrZXIubGVuZ3RoKTtcbiAgICAgICAgaWYgKENsaWVudF9EZW55UmVhc29uKHJlbCkgPT09IG51bGwpIHJldHVybiByZWw7XG4gICAgICB9XG4gICAgfVxuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIFwidGhlIGJ1bmRsZSBob2xkcyBhIGZpbGUgdGhlIGJ1aWxkIGRpZG4ndCBzZWxlY3Q6IFwiICtcbiAgICAgICAgc291cmNlLFxuICAgICk7XG4gIH0pO1xuICByZXR1cm4geyAuLi5tYXAsIHNvdXJjZXMgfTtcbn1cblxuLyoqXG4gKiBUaGUgV29ya2VycyBhbmQgd29ya2xldHMgVml0ZSBlbWl0cyBiZXNpZGUgdGhlIHBhZ2UncyBvd24gYXNzZXRzLCB3aGljaCB0aGVcbiAqIHNlcnZpY2Ugd29ya2VyIHByZWNhY2hlcyBzbyB0aGV5IGFsc28gd29yayBvZmZsaW5lOiB0aGUgaGlkZGVuLXRhYiBob3N0XG4gKiB0aWNrLCB0aGUgdHJhY2tlciBtdXNpYywgdGhlIHVuZGVyd2F0ZXIgc291bmQgZmlsdGVyLCBhIHByb2dyYW0ncyBxdWV1ZWQgYXVkaW9cbiAqIGFuZCB0aGUgbG9jYWwgc2VydmVyLiBFYWNoIGlzIGxvYWRlZCBieSBVUkwgYXQgcnVuIHRpbWUsIHNvIHRoZVxuICogYnVpbGQgZmFpbHMgaWYgb25lIGlzIG1pc3NpbmcgcmF0aGVyIHRoYW4gc2hpcCBhIGNsaWVudCB0aGF0IHNpbGVudGx5IGxvc2VzXG4gKiBpdCBvZmZsaW5lLlxuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX1dPUktFUl9BU1NFVFMgPSBPYmplY3QuZnJlZXplKFtcbiAgXCJob3N0X3RpY2tfd29ya2VyXCIsXG4gIFwiYmdtX3RyYWNrZXJfd29ya2xldFwiLFxuICBcIndhdGVyZnhfd29ya2xldFwiLFxuICBcInN0cmVhbV93b3JrbGV0XCIsXG4gIFwic2VydmVyX3dvcmtlclwiLFxuXSk7XG5cbi8qKlxuICogVGhlIGVtaXR0ZWQgZmlsZXMgb2YgQ0xJRU5UX1dPUktFUl9BU1NFVFMgYW1vbmcgdml0ZUZpbGVzIChwYXRocyBpbiBkaXN0Lyk6XG4gKiB7IGFzc2V0cywgbWlzc2luZyB9LCBtaXNzaW5nIHRoZSBuYW1lcyBWaXRlIGVtaXR0ZWQgbm90aGluZyBmb3IuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfV29ya2VyQXNzZXRzKHZpdGVGaWxlcykge1xuICBjb25zdCBhc3NldHMgPSBbXTtcbiAgY29uc3QgbWlzc2luZyA9IFtdO1xuICBmb3IgKGNvbnN0IG5hbWUgb2YgQ0xJRU5UX1dPUktFUl9BU1NFVFMpIHtcbiAgICBjb25zdCBwcmVmaXggPSBcImFzc2V0cy9cIiArIG5hbWUgKyBcIi1cIjtcbiAgICBjb25zdCBmb3VuZCA9IHZpdGVGaWxlcy5maWx0ZXIoKHBhdGgpID0+XG4gICAgICBwYXRoLnN0YXJ0c1dpdGgocHJlZml4KSAmJiBwYXRoLmVuZHNXaXRoKFwiLmpzXCIpICYmXG4gICAgICBwYXRoLmluY2x1ZGVzKFwiL1wiLCBwcmVmaXgubGVuZ3RoKSA9PT0gZmFsc2VcbiAgICApO1xuICAgIGlmIChmb3VuZC5sZW5ndGggPT09IDApIG1pc3NpbmcucHVzaChuYW1lKTtcbiAgICBhc3NldHMucHVzaCguLi5mb3VuZCk7XG4gIH1cbiAgcmV0dXJuIHsgYXNzZXRzLCBtaXNzaW5nIH07XG59XG5cbi8qKlxuICogUGF0aHMgdW5kZXIgYXNzZXRzLyB0aGF0IGEgYnVpbHQgaW5kZXguaHRtbCBsb2FkcyBvbiBzdGFydHVwIChtb2R1bGUgc2NyaXB0c1xuICogYW5kIG1vZHVsZXByZWxvYWQgbGlua3MpLiBUaHJvd3MgaWYgbm9uZSBhcmUgZm91bmQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfSW5kZXhBc3NldHMoaW5kZXhIdG1sKSB7XG4gIGNvbnN0IGFzc2V0cyA9IFtdO1xuICBmb3IgKGNvbnN0IG0gb2YgaW5kZXhIdG1sLm1hdGNoQWxsKC88KHNjcmlwdHxsaW5rKVxcYihbXj5dKik+L2dpKSkge1xuICAgIGNvbnN0IHRhZyA9IG1bMV0udG9Mb3dlckNhc2UoKTtcbiAgICBjb25zdCBhdHRycyA9IG1bMl07XG4gICAgbGV0IG1hdGNoID0gbnVsbDtcbiAgICBpZiAodGFnID09PSBcInNjcmlwdFwiKSB7XG4gICAgICBtYXRjaCA9IC9cXGJzcmM9XCIoPzpcXC5cXC8pPyhhc3NldHNcXC9bXlwiXSspXCIvaS5leGVjKGF0dHJzKTtcbiAgICB9IGVsc2UgaWYgKC9cXGJyZWw9XCJtb2R1bGVwcmVsb2FkXCIvaS50ZXN0KGF0dHJzKSkge1xuICAgICAgbWF0Y2ggPSAvXFxiaHJlZj1cIig/OlxcLlxcLyk/KGFzc2V0c1xcL1teXCJdKylcIi9pLmV4ZWMoYXR0cnMpO1xuICAgIH1cbiAgICBpZiAobWF0Y2ggIT09IG51bGwgJiYgYXNzZXRzLmluY2x1ZGVzKG1hdGNoWzFdKSA9PT0gZmFsc2UpIHtcbiAgICAgIGFzc2V0cy5wdXNoKG1hdGNoWzFdKTtcbiAgICB9XG4gIH1cbiAgaWYgKGFzc2V0cy5sZW5ndGggPT09IDApIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJidWlsdCBpbmRleC5odG1sIGxvYWRzIG5vIGFzc2V0cy8gc2NyaXB0c1wiKTtcbiAgfVxuICByZXR1cm4gYXNzZXRzO1xufVxuXG4vKiogdGV4dCB3aXRoIGl0cyBvbmUgb2NjdXJyZW5jZSBvZiBmaW5kIHJlcGxhY2VkLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9SZXBsYWNlT25jZSh0ZXh0LCBmaW5kLCByZXBsYWNlbWVudCwgd2hhdCkge1xuICBjb25zdCBwYXJ0cyA9IHRleHQuc3BsaXQoZmluZCk7XG4gIGlmIChwYXJ0cy5sZW5ndGggIT09IDIpIHRocm93IG5ldyBFcnJvcih3aGF0KTtcbiAgcmV0dXJuIHBhcnRzLmpvaW4ocmVwbGFjZW1lbnQpO1xufVxuXG4vKipcbiAqIHN3LmpzIHVwZGF0ZWQgZm9yIGEgcHJvZHVjdGlvbiBidWlsZDogcmVwbGFjZXMgQ0xJRU5UX0JVTkRMRSBpbiBTSEVMTCB3aXRoIHRoZVxuICogY29udGVudC1oYXNoZWQgZW50cnkvcHJlbG9hZCBhc3NldHMsIGFuZCBhcHBlbmRzIGJ1aWxkSWQgdG8gQ0FDSEVfTkFNRSBzb1xuICogc3RhbGUgZGVwbG95IGNhY2hlcyBhcmUgcHVyZ2VkIGF1dG9tYXRpY2FsbHkgb24gYWN0aXZhdGUuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfU2VydmljZVdvcmtlcihzdywgYXNzZXRzLCBidWlsZElkKSB7XG4gIGlmIChBcnJheS5pc0FycmF5KGFzc2V0cykgPT09IGZhbHNlIHx8IGFzc2V0cy5sZW5ndGggPT09IDApIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJzdy5qcyBuZWVkcyBhdCBsZWFzdCBvbmUgYnVpbHQgYXNzZXQgdG8gcHJlY2FjaGVcIik7XG4gIH1cbiAgaWYgKHR5cGVvZiBidWlsZElkICE9PSBcInN0cmluZ1wiIHx8IC9eW2EtejAtOV8tXSskL2kudGVzdChidWlsZElkKSA9PT0gZmFsc2UpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJpbnZhbGlkIGJ1aWxkSWQ6IFwiICsgU3RyaW5nKGJ1aWxkSWQpKTtcbiAgfVxuICBjb25zdCByZXBsYWNlbWVudCA9IFwiXFxuXCIgK1xuICAgIGFzc2V0cy5tYXAoKHVybCkgPT4gJyAgXCInICsgdXJsICsgJ1wiLCcpLmpvaW4oXCJcXG5cIikgK1xuICAgIFwiXFxuXCI7XG4gIGNvbnN0IHdpdGhTaGVsbCA9IENsaWVudF9SZXBsYWNlT25jZShcbiAgICBzdyxcbiAgICAnXFxuICBcIicgKyBDTElFTlRfQlVORExFLnNsaWNlKENMSUVOVF9XRUIubGVuZ3RoKSArICdcIixcXG4nLFxuICAgIHJlcGxhY2VtZW50LFxuICAgIFwic3cuanMgZG9lc24ndCBwcmVjYWNoZSBcIiArIENMSUVOVF9CVU5ETEUgKyBcIiBvbmNlXCIsXG4gICk7XG4gIGlmIChDQUNIRV9OQU1FX1JFLnRlc3Qod2l0aFNoZWxsKSA9PT0gZmFsc2UpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJzdy5qcyBoYXMgbm8gQ0FDSEVfTkFNRSBkZWNsYXJhdGlvblwiKTtcbiAgfVxuICByZXR1cm4gd2l0aFNoZWxsLnJlcGxhY2UoQ0FDSEVfTkFNRV9SRSwgXCIkMS1cIiArIGJ1aWxkSWQgKyBcIiQyXCIpO1xufVxuXG4vKipcbiAqIFRoZSBpZCBpbiBDQUNIRV9OQU1FOiBhIGhhc2ggb2YgdGhlIGJ1aWx0IHBhZ2UgYW5kIHRoZSBuYW1lcyBvZiB0aGUgZmlsZXNcbiAqIFZpdGUgZW1pdHRlZCAocGF0aHMgaW4gZGlzdC8sIGluIGFueSBvcmRlcikuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBDbGllbnRfQnVpbGRJZChwYWdlLCB2aXRlRmlsZXMpIHtcbiAgY29uc3QgdGV4dCA9IHBhZ2UgKyBcIlxcblwiICsgWy4uLnZpdGVGaWxlc10uc29ydCgpLmpvaW4oXCJcXG5cIik7XG4gIHJldHVybiAoYXdhaXQgQ2xpZW50X1NoYTI1NihuZXcgVGV4dEVuY29kZXIoKS5lbmNvZGUodGV4dCkpKS5zbGljZSgwLCAxMik7XG59XG5cbi8qKiBUaGUgaGVhZGVycyBmaWxlIFdvcmtlcnMgc3RhdGljIGFzc2V0cyByZWFkIGZyb20gdGhlIGFzc2V0cyBmb2xkZXIuICovXG5leHBvcnQgY29uc3QgQ0xJRU5UX0hFQURFUlNfRklMRSA9IFwiX2hlYWRlcnNcIjtcblxuLy8gU291cmNlcyB0aGUgcGFnZSBuZWVkcyBiZXlvbmQgaXRzIG93biBvcmlnaW46IHRoZSBUdXJuc3RpbGUgd2lkZ2V0J3Mgc2NyaXB0XG4vLyBhbmQgaWZyYW1lIChzcmMvcGxhdGZvcm0vYnJvd3Nlci90dXJuc3RpbGUudHMpLiBjb25uZWN0LXNyYyBhbGxvd3MgYW55IGh0dHBzOlxuLy8gb3Igd3NzOiBob3N0IGJlY2F1c2UgP3NlcnZlcj0gbWF5IG5hbWUgYW55IGxvYmJ5LiBTdHlsZXMgYWxsb3cgaW5saW5lOiBpbmRleC5odG1sIGhhcyBhIDxzdHlsZT4gYmxvY2ssIGFuZCB0b3VjaFxuLy8gY29udHJvbHMgc3R5bGUgdGhlaXIgZWxlbWVudHMuICd3YXNtLXVuc2FmZS1ldmFsJyBsZXRzIHRoZSBwYWdlIGNvbXBpbGVcbi8vIFdlYkFzc2VtYmx5IChsaWJvcGVubXB0IGFuZCB6aXAuanMpOyBpdCBkb2Vzbid0IGFsbG93IGV2YWwoKSBvciBuZXdcbi8vIEZ1bmN0aW9uKCkgZm9yIEphdmFTY3JpcHQuXG5jb25zdCBDU1BfU0NSSVBUX0hPU1RTID0gW1wiaHR0cHM6Ly9jaGFsbGVuZ2VzLmNsb3VkZmxhcmUuY29tXCJdO1xuY29uc3QgQ1NQX0ZSQU1FX0hPU1RTID0gW1wiaHR0cHM6Ly9jaGFsbGVuZ2VzLmNsb3VkZmxhcmUuY29tXCJdO1xuXG4vKiogVGhlIGlubGluZSA8c2NyaXB0PiBib2RpZXMgaW4gYW4gSFRNTCBwYWdlLCBhcyB3cml0dGVuLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIENsaWVudF9JbmxpbmVTY3JpcHRzKGh0bWwpIHtcbiAgY29uc3Qgc2NyaXB0cyA9IFtdO1xuICBmb3IgKFxuICAgIGNvbnN0IG0gb2YgaHRtbC5tYXRjaEFsbCgvPHNjcmlwdFxcYihbXj5dKik+KFtcXHNcXFNdKj8pPFxcL3NjcmlwdFxcYltePl0qPi9naSlcbiAgKSB7XG4gICAgaWYgKC9cXGJzcmNcXHMqPS9pLnRlc3QobVsxXSkpIGNvbnRpbnVlO1xuICAgIHNjcmlwdHMucHVzaChtWzJdKTtcbiAgfVxuICByZXR1cm4gc2NyaXB0cztcbn1cblxuLyoqIENTUCBzb3VyY2UgZm9yIGEgc2NyaXB0IGJvZHk6ICdzaGEyNTYtPGJhc2U2ND4nLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIENsaWVudF9TY3JpcHRIYXNoKHRleHQpIHtcbiAgY29uc3QgZGlnZXN0ID0gbmV3IFVpbnQ4QXJyYXkoXG4gICAgYXdhaXQgY3J5cHRvLnN1YnRsZS5kaWdlc3QoXCJTSEEtMjU2XCIsIG5ldyBUZXh0RW5jb2RlcigpLmVuY29kZSh0ZXh0KSksXG4gICk7XG4gIHJldHVybiBcIidzaGEyNTYtXCIgKyBidG9hKFN0cmluZy5mcm9tQ2hhckNvZGUoLi4uZGlnZXN0KSkgKyBcIidcIjtcbn1cblxuLyoqIFRoZSBfaGVhZGVycyBydWxlcyB0aGF0IGdpdmUgcGFrcyAocGF0aHMgaW4gZGlzdC8pIENMSUVOVF9QQUtfVFlQRS4gKi9cbmV4cG9ydCBmdW5jdGlvbiBDbGllbnRfUGFrSGVhZGVycyhwYWtzKSB7XG4gIHJldHVybiBwYWtzLmZsYXRNYXAoKHBhdGgpID0+IFtcbiAgICBcIi9cIiArIHBhdGgsXG4gICAgXCIgIENvbnRlbnQtVHlwZTogXCIgKyBDTElFTlRfUEFLX1RZUEUsXG4gICAgXCJcIixcbiAgXSkuam9pbihcIlxcblwiKTtcbn1cblxuLyoqXG4gKiBUaGUgX2hlYWRlcnMgZmlsZSBmb3IgZGlzdC86IHNlY3VyaXR5IGhlYWRlcnMgb24gZXZlcnkgcmVzcG9uc2UgKHdpdGggYVxuICogQ29udGVudC1TZWN1cml0eS1Qb2xpY3kgd2hvc2Ugc2NyaXB0LXNyYyBoYXNoZXMgYW55IGlubGluZSBzY3JpcHQgaW5cbiAqIGluZGV4SHRtbCDigJQgbm9uZSBpbiB0aGUgVml0ZSBwcm9kdWN0aW9uIG91dHB1dCksIGltbXV0YWJsZSBjYWNoaW5nIGZvclxuICogY29udGVudC1oYXNoZWQgVml0ZSBidW5kbGVzIHVuZGVyIC9hc3NldHMvKiwgYW5kIGEgY29tcHJlc3NpYmxlXG4gKiBDb250ZW50LVR5cGUgZm9yIEljYXJvJ3MgdHdvIHBha3MuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBDbGllbnRfSGVhZGVycyhpbmRleEh0bWwpIHtcbiAgY29uc3QgaGFzaGVzID0gW107XG4gIGZvciAoY29uc3Qgc2NyaXB0IG9mIENsaWVudF9JbmxpbmVTY3JpcHRzKGluZGV4SHRtbCkpIHtcbiAgICBoYXNoZXMucHVzaChhd2FpdCBDbGllbnRfU2NyaXB0SGFzaChzY3JpcHQpKTtcbiAgfVxuICBjb25zdCBjc3AgPSBbXG4gICAgXCJkZWZhdWx0LXNyYyAnc2VsZidcIixcbiAgICBbXCJzY3JpcHQtc3JjICdzZWxmJyAnd2FzbS11bnNhZmUtZXZhbCdcIiwgLi4uQ1NQX1NDUklQVF9IT1NUUywgLi4uaGFzaGVzXVxuICAgICAgLmpvaW4oXCIgXCIpLFxuICAgIFwic3R5bGUtc3JjICdzZWxmJyAndW5zYWZlLWlubGluZSdcIixcbiAgICBcImltZy1zcmMgJ3NlbGYnIGRhdGE6IGJsb2I6XCIsXG4gICAgXCJtZWRpYS1zcmMgJ3NlbGYnIGJsb2I6XCIsXG4gICAgXCJjb25uZWN0LXNyYyAnc2VsZicgaHR0cHM6IHdzczpcIixcbiAgICBbXCJmcmFtZS1zcmNcIiwgLi4uQ1NQX0ZSQU1FX0hPU1RTXS5qb2luKFwiIFwiKSxcbiAgICBcIndvcmtlci1zcmMgJ3NlbGYnXCIsXG4gICAgXCJtYW5pZmVzdC1zcmMgJ3NlbGYnXCIsXG4gICAgXCJvYmplY3Qtc3JjICdub25lJ1wiLFxuICAgIFwiYmFzZS11cmkgJ25vbmUnXCIsXG4gICAgXCJmb3JtLWFjdGlvbiAnbm9uZSdcIixcbiAgICBcImZyYW1lLWFuY2VzdG9ycyAnbm9uZSdcIixcbiAgXS5qb2luKFwiOyBcIik7XG4gIHJldHVybiBbXG4gICAgXCIjIEdlbmVyYXRlZCBieSBidWlsZC5qczogZWRpdCBpdCB0aGVyZSwgbm90IGhlcmVcIixcbiAgICBcIi8qXCIsXG4gICAgXCIgIENvbnRlbnQtU2VjdXJpdHktUG9saWN5OiBcIiArIGNzcCxcbiAgICBcIiAgWC1Db250ZW50LVR5cGUtT3B0aW9uczogbm9zbmlmZlwiLFxuICAgIFwiICBYLUZyYW1lLU9wdGlvbnM6IERFTllcIixcbiAgICBcIiAgUmVmZXJyZXItUG9saWN5OiBzdHJpY3Qtb3JpZ2luLXdoZW4tY3Jvc3Mtb3JpZ2luXCIsXG4gICAgXCIgIENyb3NzLU9yaWdpbi1PcGVuZXItUG9saWN5OiBzYW1lLW9yaWdpblwiLFxuICAgIFwiICBQZXJtaXNzaW9ucy1Qb2xpY3k6IGNhbWVyYT0oKSwgbWljcm9waG9uZT0oKSwgZ2VvbG9jYXRpb249KCksIHBheW1lbnQ9KCksIHVzYj0oKVwiLFxuICAgIFwiICBTdHJpY3QtVHJhbnNwb3J0LVNlY3VyaXR5OiBtYXgtYWdlPTMxNTM2MDAwXCIsXG4gICAgXCJcIixcbiAgICBcIi9hc3NldHMvKlwiLFxuICAgIFwiICBDYWNoZS1Db250cm9sOiBwdWJsaWMsIG1heC1hZ2U9MzE1MzYwMDAsIGltbXV0YWJsZVwiLFxuICAgIFwiXCIsXG4gICAgQ2xpZW50X1Bha0hlYWRlcnMoQ0xJRU5UX1BBS1MpLFxuICBdLmpvaW4oXCJcXG5cIik7XG59XG4iLCIvLyBUaGUgbGljZW5jZSB0ZXh0cyB0aGUgc2l0ZSBzZXJ2ZXMgYXMgb25lIGZpbGUsIHdoaWNoIHRoZSBsYXVuY2hlciBsaW5rczogdGhlXG4vLyBlbmdpbmUncyBHUEwsIHRoZW4gdGhvc2Ugb2YgZXZlcnkgbGlicmFyeSB0aGUgYnVpbGQgYnVuZGxlcy4gYnVpbGQuanMgd3JpdGVzXG4vLyBpdCBpbnRvIGRpc3QvLCBhbmQgdGhlIGRldiBzZXJ2ZXIgbWFrZXMgaXQgb24gcmVxdWVzdCAodG9vbHMvdml0ZS9wbHVnaW5zLnRzKS5cblxuaW1wb3J0IHsgSUNBUk9fU09VUkNFX1VSTCB9IGZyb20gXCIuLi8uLi9zcmMvcGxhdGZvcm0vc291cmNlX3VybC50c1wiO1xuaW1wb3J0IHsgQlVORExFRF9QQUNLQUdFUyB9IGZyb20gXCIuL2J1bmRsZS5qc1wiO1xuXG4vKiogVGhlIGZpbGUncyBwYXRoIGluIGRpc3QvIChhcHBzL3dlYi9zcmMvaW50cm8udHMgbGlua3MgaXQpLiAqL1xuZXhwb3J0IGNvbnN0IENMSUVOVF9MSUNFTkNFU19GSUxFID0gXCJzdGF0aWMvbGljZW5jZXMudHh0XCI7XG5cbmNvbnN0IFJVTEUgPSBcIj1cIi5yZXBlYXQoNzIpO1xuXG4vKipcbiAqIFRoZSBsaWNlbmNlIHRleHRzIGFzIGEgbGlzdCBvZiB7IHRpdGxlLCB0ZXh0IH06IG9uZSBmb3IgZWFjaCBMSUNFTlNFIGZpbGUgaW5cbiAqIGEgbGlicmFyeSdzIGZvbGRlciB1bmRlciB2ZW5kb3IvIChwYXRocywgcmVwb3NpdG9yeSBwYXRocyB0aGF0IG1heSBob2xkXG4gKiBvdGhlcnMpLCBhbmQgb25lIGZvciBlYWNoIG5wbSBwYWNrYWdlIHRoZSBwYWdlIGJ1bmRsZXMuIENsaWVudF9Tb3VyY2VNYXBcbiAqIGxldHMgdGhlIGJ1bmRsZSBob2xkIG5vdGhpbmcgZWxzZS4gcmVhZChwYXRoKSByZXNvbHZlcyB0byBhIHJlcG9zaXRvcnlcbiAqIGZpbGUncyB0ZXh0LiBUaHJvd3MgaWYgYSBsaWJyYXJ5IGhhcyBubyBsaWNlbmNlLlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gQ2xpZW50X0xpYnJhcnlMaWNlbmNlcyhwYXRocywgcmVhZCkge1xuICBjb25zdCB2ZW5kb3JlZCA9IG5ldyBNYXAoKTtcbiAgZm9yIChjb25zdCBwYXRoIG9mIFsuLi5wYXRoc10uc29ydCgpKSB7XG4gICAgY29uc3QgcGFydHMgPSBwYXRoLnNwbGl0KFwiL1wiKTtcbiAgICBpZiAocGFydHNbMF0gIT09IFwidmVuZG9yXCIgfHwgcGFydHMubGVuZ3RoIDwgMykgY29udGludWU7XG4gICAgY29uc3QgdGV4dHMgPSB2ZW5kb3JlZC5nZXQocGFydHNbMV0pID8/IFtdO1xuICAgIHZlbmRvcmVkLnNldChwYXJ0c1sxXSwgdGV4dHMpO1xuICAgIGlmIChwYXJ0cy5sZW5ndGggPT09IDMgJiYgcGFydHNbMl0uc3RhcnRzV2l0aChcIkxJQ0VOU0VcIikpIHRleHRzLnB1c2gocGF0aCk7XG4gIH1cbiAgY29uc3QgbGljZW5jZXMgPSBbXTtcbiAgZm9yIChjb25zdCBuYW1lIG9mIEJVTkRMRURfUEFDS0FHRVMpIHtcbiAgICBjb25zdCBkaXIgPSBcIm5vZGVfbW9kdWxlcy9cIiArIG5hbWUgKyBcIi9cIjtcbiAgICBjb25zdCB7IHZlcnNpb24gfSA9IEpTT04ucGFyc2UoYXdhaXQgcmVhZChkaXIgKyBcInBhY2thZ2UuanNvblwiKSk7XG4gICAgbGljZW5jZXMucHVzaCh7XG4gICAgICB0aXRsZTogbmFtZSArIFwiIFwiICsgdmVyc2lvbixcbiAgICAgIHRleHQ6IGF3YWl0IHJlYWQoZGlyICsgXCJMSUNFTlNFXCIpLFxuICAgIH0pO1xuICB9XG4gIGZvciAoY29uc3QgW2xpYnJhcnksIHRleHRzXSBvZiB2ZW5kb3JlZCkge1xuICAgIGlmICh0ZXh0cy5sZW5ndGggPT09IDApIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcInZlbmRvci9cIiArIGxpYnJhcnkgKyBcIi8gaGFzIG5vIExJQ0VOU0UgZmlsZVwiKTtcbiAgICB9XG4gICAgZm9yIChjb25zdCBwYXRoIG9mIHRleHRzKSB7XG4gICAgICBsaWNlbmNlcy5wdXNoKHtcbiAgICAgICAgdGl0bGU6IHBhdGguc2xpY2UoXCJ2ZW5kb3IvXCIubGVuZ3RoKSxcbiAgICAgICAgdGV4dDogYXdhaXQgcmVhZChwYXRoKSxcbiAgICAgIH0pO1xuICAgIH1cbiAgfVxuICByZXR1cm4gbGljZW5jZXM7XG59XG5cbi8qKlxuICogVGhlIHdob2xlIGZpbGUuIGdwbCBpcyBMSUNFTlNFJ3MgdGV4dCwgbGljZW5jZXMgQ2xpZW50X0xpYnJhcnlMaWNlbmNlcydzXG4gKiBsaXN0LCBhbmQgY29tbWl0IHRoZSBvbmUgdGhlIGJ1aWxkIHdhcyBtYWRlIGZyb20sIHdob3NlIHNvdXJjZSB0aGUgZmlsZVxuICogbGlua3MsIG9yIG51bGwgd2hlbiB0aGUgYnVpbGQgaXNuJ3QgZXhhY3RseSB3aGF0IGEgY29tbWl0IGhvbGRzLlxuICovXG5leHBvcnQgZnVuY3Rpb24gQ2xpZW50X0xpY2VuY2VzVGV4dChncGwsIGxpY2VuY2VzLCBjb21taXQpIHtcbiAgY29uc3Qgc291cmNlID0gY29tbWl0ID09PSBudWxsID9cbiAgICBJQ0FST19TT1VSQ0VfVVJMICsgXCJcXG4odGhpcyBidWlsZCBoYXMgY2hhbmdlcyB0aGF0IG5vIGNvbW1pdCB0aGVyZSBob2xkcylcIiA6XG4gICAgSUNBUk9fU09VUkNFX1VSTCArIFwiL3RyZWUvXCIgKyBjb21taXQ7XG4gIGNvbnN0IHNlY3Rpb24gPSAodGl0bGUsIHRleHQpID0+XG4gICAgUlVMRSArIFwiXFxuXCIgKyB0aXRsZSArIFwiXFxuXCIgKyBSVUxFICsgXCJcXG5cXG5cIiArXG4gICAgdGV4dC5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpLnRyaW0oKSArIFwiXFxuXCI7XG4gIC8vIGEgYnl0ZSBvcmRlciBtYXJrLCBhcyBhIHBsYWluIHNlcnZlciBtYXkgbmFtZSBubyBjaGFyc2V0XG4gIHJldHVybiBcIu+7v1wiICsgW1xuICAgIFwiSWNhcm8gRW5naW5lIGlzIGZyZWUgc29mdHdhcmUgdW5kZXIgdGhlIEdOVSBHZW5lcmFsIFB1YmxpYyBMaWNlbnNlLFxcblwiICtcbiAgICBcInZlcnNpb24gMi4gSXQgY29tZXMgd2l0aCBubyB3YXJyYW50eS4gQSBnYW1lIG1hZGUgd2l0aCBJY2FybyBtYXkgaG9sZFxcblwiICtcbiAgICBcImZpbGVzIHVuZGVyIG90aGVyIHRlcm1zLCB3aGljaCB0aGlzIHBhZ2UgZG9lc24ndCBjb3Zlci5cXG5cXG5cIiArXG4gICAgXCJTb3VyY2UgY29kZTpcXG5cIiArIHNvdXJjZSArIFwiXFxuXFxuXCIgK1xuICAgIFwiVEhJUkRfUEFSVFkubWQgdGhlcmUgbGlzdHMgdGhlIHByb2plY3RzIEljYXJvIGlzIHBvcnRlZCBmcm9tLiBUaGVcXG5cIiArXG4gICAgXCJsaWNlbmNlLCBhbmQgdGhvc2Ugb2YgdGhlIGxpYnJhcmllcyBidWlsdCBpbnRvIEljYXJvLCBmb2xsb3c6XFxuXFxuXCIgK1xuICAgIFtcIkdOVSBHZW5lcmFsIFB1YmxpYyBMaWNlbnNlLCB2ZXJzaW9uIDJcIiwgLi4ubGljZW5jZXMubWFwKChsKSA9PiBsLnRpdGxlKV1cbiAgICAgIC5tYXAoKHRpdGxlKSA9PiBcIi0gXCIgKyB0aXRsZSArIFwiXFxuXCIpLmpvaW4oXCJcIiksXG4gICAgc2VjdGlvbihcIkdOVSBHZW5lcmFsIFB1YmxpYyBMaWNlbnNlLCB2ZXJzaW9uIDJcIiwgZ3BsKSxcbiAgICAuLi5saWNlbmNlcy5tYXAoKHsgdGl0bGUsIHRleHQgfSkgPT4gc2VjdGlvbih0aXRsZSwgdGV4dCkpLFxuICBdLmpvaW4oXCJcXG5cIik7XG59XG4iLCIvLyBWaXRlIHBsdWdpbnMgZm9yIHRoZSBkZXYgc2VydmVyIGFuZCB0aGUgY2xpZW50IGJ1aWxkLiB2aXRlLmNvbmZpZy50cyBzdGF5c1xuLy8gYSB0aGluIGRlZmluZUNvbmZpZy4gUGF0aHMgYXJlIGZyb20gdGhlIHJlcG9zaXRvcnkgcm9vdCwgbm90IHRoaXMgZm9sZGVyLlxuXG5pbXBvcnQgeyBjcmVhdGVSZWFkU3RyZWFtIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IHJlYWRkaXIsIHJlYWRGaWxlLCBzdGF0IH0gZnJvbSBcIm5vZGU6ZnMvcHJvbWlzZXNcIjtcbmltcG9ydCB0eXBlIHsgSW5jb21pbmdNZXNzYWdlLCBTZXJ2ZXJSZXNwb25zZSB9IGZyb20gXCJub2RlOmh0dHBcIjtcbmltcG9ydCB7IGRpcm5hbWUsIGV4dG5hbWUsIHBvc2l4LCByZXNvbHZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBmaWxlVVJMVG9QYXRoIH0gZnJvbSBcIm5vZGU6dXJsXCI7XG5pbXBvcnQgdHlwZSB7IFBsdWdpbiB9IGZyb20gXCJ2aXRlXCI7XG5pbXBvcnQge1xuICBTZXJ2ZV9Jc0FsbG93ZWRHYW1lRmlsZSxcbiAgU2VydmVfTGlzdGluZ0RpcixcbiAgU2VydmVfTGlzdExvb3NlRmlsZXMsXG4gIFNFUlZFX0xPT1NFX0xJU1RJTkcsXG4gIFNlcnZlX1BhcnNlUmFuZ2UsXG4gIFNlcnZlX1NhZmVQYXRoLFxufSBmcm9tIFwiLi4vLi4vc3JjL3BsYXRmb3JtL2Rlbm8vc2VydmVfZmlsZXMudHNcIjtcbmltcG9ydCB7IERhdGFEaXJfR2V0IH0gZnJvbSBcIi4uLy4uL3NyYy9wbGF0Zm9ybS9kZW5vL2RhdGFfZGlyLnRzXCI7XG5pbXBvcnQgeyBEYXRhRGlyX0NhbmRpZGF0ZXMgfSBmcm9tIFwiLi4vLi4vc3JjL3BsYXRmb3JtL2Rlbm8vZGF0YV9maWxlcy50c1wiO1xuaW1wb3J0IHsgQkFTRV9QQUtfUEFUSCB9IGZyb20gXCIuLi8uLi9jb250ZW50L2Jhc2UvZ2VuL2J1aWxkLmpzXCI7XG5pbXBvcnQgeyBCYXNlX0RldlBhayB9IGZyb20gXCIuLi8uLi9jb250ZW50L2Jhc2UvZ2VuL2Rldl9wYWsuanNcIjtcbmltcG9ydCB7XG4gIEVOR0lORV9QQUtfUEFUSCxcbiAgRW5naW5lUGFrX0J1aWxkLFxufSBmcm9tIFwiLi4vLi4vY29udGVudC9iYXNlL2dlbi9lbmdpbmVfcGFrLmpzXCI7XG5pbXBvcnQge1xuICBMYXVuY2hlckFydF9CdWlsZCxcbiAgTGF1bmNoZXJBcnRfUGF0aHMsXG59IGZyb20gXCIuLi8uLi9jb250ZW50L2Jhc2UvZ2VuL2xhdW5jaGVyX2FydC5qc1wiO1xuaW1wb3J0IHsgQmFzZV9SZWFkU291cmNlcyB9IGZyb20gXCIuLi8uLi9jb250ZW50L2Jhc2UvZ2VuL3NvdXJjZXMuanNcIjtcbmltcG9ydCB7XG4gIENsaWVudF9MaWJyYXJ5TGljZW5jZXMsXG4gIENMSUVOVF9MSUNFTkNFU19GSUxFLFxuICBDbGllbnRfTGljZW5jZXNUZXh0LFxufSBmcm9tIFwiLi4vY2xpZW50LWJ1aWxkL2xpY2VuY2VzLmpzXCI7XG5cbmV4cG9ydCBjb25zdCByb290RGlyID0gZmlsZVVSTFRvUGF0aChuZXcgVVJMKFwiLi4vLi4vXCIsIGltcG9ydC5tZXRhLnVybCkpO1xuZXhwb3J0IGNvbnN0IGRpc3RBc3NldHNEaXIgPSByZXNvbHZlKHJvb3REaXIsIFwiYXBwcy93ZWIvZGlzdC9hc3NldHNcIik7XG5leHBvcnQgY29uc3QgZnJvbVJvb3QgPSAocmVsOiBzdHJpbmcpID0+XG4gIGZpbGVVUkxUb1BhdGgobmV3IFVSTChyZWwsIG5ldyBVUkwoXCIuLi8uLi9cIiwgaW1wb3J0Lm1ldGEudXJsKSkpO1xuXG4vKipcbiAqIEFkYXB0cyBgYXBwcy93ZWIvaW5kZXguaHRtbGAgZm9yIFZpdGU6XG4gKiAtIFN0cmlwcyB0aGUgZGV2LW9ubHkgYDxzY3JpcHQgdHlwZT1cImltcG9ydG1hcFwiPmAgKGFuZCBpdHMgY29tbWVudCkgc28gVml0ZVxuICogICByZXNvbHZlcyBiYXJlIHNwZWNpZmllcnMgZGlyZWN0bHkgYW5kIHRoZSBwcm9kdWN0aW9uIHBhZ2UgaGFzIHplcm8gaW5saW5lXG4gKiAgIGA8c2NyaXB0PmAgdGFncy4gU291cmNlIGBhcHBzL3dlYi9pbmRleC5odG1sYCBrZWVwcyBpdCBhcyB0aGUgbGlzdCBvZiB2ZW5kb3JlZFxuICogICBsaWJyYXJpZXMgYW5kIHRoZWlyIGludGVncml0eSBoYXNoZXMuXG4gKiAtIER1cmluZyBidWlsZHMsIHByZXNlcnZlcyBgc3RhdGljLypgIGFuZCBgbWFuaWZlc3Qud2VibWFuaWZlc3RgIGA8bGluaz5gXG4gKiAgIGhyZWZzIGF0IHRoZWlyIGNhbm9uaWNhbCBwYXRoczsgYHRvb2xzL2NsaWVudC1idWlsZC9idWlsZC5qc2AgY29waWVzIHRob3NlXG4gKiAgIGdpdC10cmFja2VkIGFsbG93bGlzdGVkIGZpbGVzIGRpcmVjdGx5IGludG8gYGRpc3QvYC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGljYXJvSHRtbFBsdWdpbigpOiBQbHVnaW4ge1xuICBsZXQgaXNCdWlsZCA9IGZhbHNlO1xuICByZXR1cm4ge1xuICAgIG5hbWU6IFwiaWNhcm8taHRtbFwiLFxuICAgIGNvbmZpZ1Jlc29sdmVkKGNvbmZpZykge1xuICAgICAgaXNCdWlsZCA9IGNvbmZpZy5jb21tYW5kID09PSBcImJ1aWxkXCI7XG4gICAgfSxcbiAgICB0cmFuc2Zvcm1JbmRleEh0bWw6IHtcbiAgICAgIG9yZGVyOiBcInByZVwiLFxuICAgICAgaGFuZGxlcihodG1sKSB7XG4gICAgICAgIGxldCBvdXQgPSBodG1sLnJlcGxhY2UoXG4gICAgICAgICAgL1xccyo8IS0tKD86KD8hLS0+KVtcXHNcXFNdKSo/dmVuZG9yXFwvUkVBRE1FXFwubWQoPzooPyEtLT4pW1xcc1xcU10pKj8tLT5cXHMqPHNjcmlwdCB0eXBlPVwiaW1wb3J0bWFwXCI+W1xcc1xcU10qPzxcXC9zY3JpcHQ+L2ksXG4gICAgICAgICAgXCJcIixcbiAgICAgICAgKS5yZXBsYWNlKFxuICAgICAgICAgIC9cXHMqPHNjcmlwdCB0eXBlPVwiaW1wb3J0bWFwXCI+W1xcc1xcU10qPzxcXC9zY3JpcHQ+L2ksXG4gICAgICAgICAgXCJcIixcbiAgICAgICAgKTtcbiAgICAgICAgaWYgKGlzQnVpbGQpIHtcbiAgICAgICAgICBvdXQgPSBvdXQucmVwbGFjZShcbiAgICAgICAgICAgIC9cXGJocmVmPVwiKHN0YXRpY1xcL1teXCJdK3xtYW5pZmVzdFxcLndlYm1hbmlmZXN0KVwiL2csXG4gICAgICAgICAgICAnZGF0YS1pY2Fyby1zdGF0aWMtaHJlZj1cIiQxXCInLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIG91dDtcbiAgICAgIH0sXG4gICAgfSxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGljYXJvSHRtbFJlc3RvcmVQbHVnaW4oKTogUGx1Z2luIHtcbiAgbGV0IGlzQnVpbGQgPSBmYWxzZTtcbiAgcmV0dXJuIHtcbiAgICBuYW1lOiBcImljYXJvLWh0bWwtcmVzdG9yZVwiLFxuICAgIGNvbmZpZ1Jlc29sdmVkKGNvbmZpZykge1xuICAgICAgaXNCdWlsZCA9IGNvbmZpZy5jb21tYW5kID09PSBcImJ1aWxkXCI7XG4gICAgfSxcbiAgICB0cmFuc2Zvcm1JbmRleEh0bWw6IHtcbiAgICAgIG9yZGVyOiBcInBvc3RcIixcbiAgICAgIGhhbmRsZXIoaHRtbCkge1xuICAgICAgICBpZiAoIWlzQnVpbGQpIHJldHVybiBodG1sO1xuICAgICAgICByZXR1cm4gaHRtbC5yZXBsYWNlKFxuICAgICAgICAgIC9cXGJkYXRhLWljYXJvLXN0YXRpYy1ocmVmPVwiKFteXCJdKylcIi9nLFxuICAgICAgICAgICdocmVmPVwiJDFcIicsXG4gICAgICAgICk7XG4gICAgICB9LFxuICAgIH0sXG4gIH07XG59XG5cbi8qKlxuICogYXBwcy93ZWIvc3JjL21haW4udHMgbG9hZHMgdGhlIGVuZ2luZSAoYXBwcy93ZWIvc3JjL2VuZ2luZV9zdGFydC50cyBhbmQgZXZlcnl0aGluZyBpdCBwdWxscyBpbixcbiAqIHRocmVlLmpzIGluY2x1ZGVkKSBhbmQgdGhlIGdhbWVzIChjbGllbnRfcmVnaXN0cnkudHMpIHdpdGggYSBkeW5hbWljIGltcG9ydCgpXG4gKiBzbyB0aGUgaW50cm8gcGFnZSBkb2Vzbid0IHdhaXQgZm9yIHRoZW0uIFZpdGUgYWRkcyBtb2R1bGVwcmVsb2FkIGxpbmtzIG9ubHlcbiAqIGZvciBzdGF0aWMgaW1wb3J0cywgc28gdGhpcyBhZGRzIGxpbmtzIGZvciBldmVyeSBjaHVuayB0aGUgZW50cnkgaW1wb3J0c1xuICogZHluYW1pY2FsbHksIGFsbCBvZiB3aGljaCBldmVyeSBzdGFydCBhd2FpdHMsIGFuZCB0aGVpciBzdGF0aWMgaW1wb3J0cyB0byB0aGVcbiAqIGJ1aWx0IGluZGV4Lmh0bWw6XG4gKiAtIHRoZSBicm93c2VyIGZldGNoZXMgdGhlbSB3aGlsZSBpdCBmZXRjaGVzIHRoZSBlbnRyeSBjaHVuaywgbm90IGFmdGVyXG4gKiAgIHJ1bm5pbmcgaXQ7XG4gKiAtIHRvb2xzL2NsaWVudC1idWlsZC9idW5kbGUuanMgcmVhZHMgbW9kdWxlcHJlbG9hZCBsaW5rcyB0byBmaWxsIHN3LmpzJ3MgU0hFTEwsXG4gKiAgIHNvIHRoZSBpbnN0YWxsIHN0ZXAgcHJlY2FjaGVzIHRoZW0gYWxsIGFuZCBvZmZsaW5lIHBsYXkgc3RpbGwgd29ya3MsIGFsc28gb25cbiAqICAgdGhlIGZpcnN0IHZpc2l0IGFmdGVyIGEgZGVwbG95LlxuICovXG5leHBvcnQgZnVuY3Rpb24gaWNhcm9FbmdpbmVQcmVsb2FkUGx1Z2luKCk6IFBsdWdpbiB7XG4gIHJldHVybiB7XG4gICAgbmFtZTogXCJpY2Fyby1lbmdpbmUtcHJlbG9hZFwiLFxuICAgIHRyYW5zZm9ybUluZGV4SHRtbDoge1xuICAgICAgb3JkZXI6IFwicG9zdFwiLFxuICAgICAgaGFuZGxlcihodG1sLCBjdHgpIHtcbiAgICAgICAgY29uc3QgYnVuZGxlID0gY3R4LmJ1bmRsZTtcbiAgICAgICAgaWYgKGJ1bmRsZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gaHRtbDtcbiAgICAgICAgY29uc3QgZW5naW5lID0gT2JqZWN0LnZhbHVlcyhidW5kbGUpLmZpbmQoKGl0ZW0pID0+XG4gICAgICAgICAgaXRlbS50eXBlID09PSBcImNodW5rXCIgJiYgaXRlbS5pc0R5bmFtaWNFbnRyeSAmJlxuICAgICAgICAgIGl0ZW0uZmFjYWRlTW9kdWxlSWQgIT09IG51bGwgJiZcbiAgICAgICAgICBpdGVtLmZhY2FkZU1vZHVsZUlkLnJlcGxhY2VBbGwoXCJcXFxcXCIsIFwiL1wiKS5lbmRzV2l0aChcbiAgICAgICAgICAgIFwiYXBwcy93ZWIvc3JjL2VuZ2luZV9zdGFydC50c1wiLFxuICAgICAgICAgIClcbiAgICAgICAgKTtcbiAgICAgICAgaWYgKGVuZ2luZSA9PT0gdW5kZWZpbmVkIHx8IGVuZ2luZS50eXBlICE9PSBcImNodW5rXCIpIHtcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJpY2Fyby1lbmdpbmUtcHJlbG9hZDogbm8gZW5naW5lX3N0YXJ0IGNodW5rXCIpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGZpbGVzOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgICBjb25zdCB2aXNpdCA9IChuYW1lOiBzdHJpbmcpID0+IHtcbiAgICAgICAgICBpZiAoZmlsZXMuaW5jbHVkZXMobmFtZSkpIHJldHVybjtcbiAgICAgICAgICBjb25zdCBjaHVuayA9IGJ1bmRsZVtuYW1lXTtcbiAgICAgICAgICBpZiAoY2h1bmsgPT09IHVuZGVmaW5lZCB8fCBjaHVuay50eXBlICE9PSBcImNodW5rXCIpIHJldHVybjtcbiAgICAgICAgICBmaWxlcy5wdXNoKG5hbWUpO1xuICAgICAgICAgIGZvciAoY29uc3QgZGVwIG9mIGNodW5rLmltcG9ydHMpIHZpc2l0KGRlcCk7XG4gICAgICAgIH07XG4gICAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBPYmplY3QudmFsdWVzKGJ1bmRsZSkpIHtcbiAgICAgICAgICBpZiAoaXRlbS50eXBlICE9PSBcImNodW5rXCIgfHwgaXRlbS5pc0VudHJ5ID09PSBmYWxzZSkgY29udGludWU7XG4gICAgICAgICAgZm9yIChjb25zdCBuYW1lIG9mIGl0ZW0uZHluYW1pY0ltcG9ydHMpIHZpc2l0KG5hbWUpO1xuICAgICAgICB9XG4gICAgICAgIGlmIChmaWxlcy5pbmNsdWRlcyhlbmdpbmUuZmlsZU5hbWUpID09PSBmYWxzZSkge1xuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICAgIFwiaWNhcm8tZW5naW5lLXByZWxvYWQ6IHRoZSBlbnRyeSBoYXMgbm8gZW5naW5lX3N0YXJ0XCIsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBsaW5rcyA9IGZpbGVzXG4gICAgICAgICAgLmZpbHRlcigoZmlsZSkgPT5cbiAgICAgICAgICAgIGh0bWwuaW5jbHVkZXMoYGhyZWY9XCIuLyR7ZmlsZX1cImApID09PSBmYWxzZSAmJlxuICAgICAgICAgICAgaHRtbC5pbmNsdWRlcyhgc3JjPVwiLi8ke2ZpbGV9XCJgKSA9PT0gZmFsc2VcbiAgICAgICAgICApXG4gICAgICAgICAgLm1hcCgoZmlsZSkgPT5cbiAgICAgICAgICAgIGA8bGluayByZWw9XCJtb2R1bGVwcmVsb2FkXCIgY3Jvc3NvcmlnaW4gaHJlZj1cIi4vJHtmaWxlfVwiPmBcbiAgICAgICAgICApO1xuICAgICAgICBpZiAobGlua3MubGVuZ3RoID09PSAwKSByZXR1cm4gaHRtbDtcbiAgICAgICAgcmV0dXJuIGh0bWwucmVwbGFjZShcIjwvaGVhZD5cIiwgYCAgJHtsaW5rcy5qb2luKFwiXFxuICBcIil9XFxuPC9oZWFkPmApO1xuICAgICAgfSxcbiAgICB9LFxuICB9O1xufVxuXG4vKiogVGhlIHBhdGggb2YgYSBmaWxlLCBvciBvZiB0aGUgZmlsZSBvZiB0aGUgc2FtZSBuYW1lIGluIGFub3RoZXIgY2FzZS4gKi9cbmFzeW5jIGZ1bmN0aW9uIGZpbmRGaWxlKHBhdGg6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nIHwgbnVsbD4ge1xuICB0cnkge1xuICAgIGlmICgoYXdhaXQgc3RhdChwYXRoKSkuaXNGaWxlKCkpIHJldHVybiBwYXRoO1xuICB9IGNhdGNoIHsgLyogdHJ5IHRoZSBvdGhlciBjYXNlcyAqLyB9XG4gIHRyeSB7XG4gICAgY29uc3QgZGlyID0gZGlybmFtZShwYXRoKTtcbiAgICBjb25zdCB3YW50ID0gcGF0aC5zbGljZShkaXIubGVuZ3RoICsgMSkudG9Mb3dlckNhc2UoKTtcbiAgICBjb25zdCBuYW1lID0gKGF3YWl0IHJlYWRkaXIoZGlyKSkuZmluZCgobikgPT4gbi50b0xvd2VyQ2FzZSgpID09PSB3YW50KTtcbiAgICBpZiAobmFtZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gbnVsbDtcbiAgICBjb25zdCBmb3VuZCA9IHJlc29sdmUoZGlyLCBuYW1lKTtcbiAgICByZXR1cm4gKGF3YWl0IHN0YXQoZm91bmQpKS5pc0ZpbGUoKSA/IGZvdW5kIDogbnVsbDtcbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cbn1cblxuY29uc3QgR0FNRV9DT05URU5UX1RZUEVTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xuICBcIi5qc29uXCI6IFwiYXBwbGljYXRpb24vanNvblwiLFxuICBcIi50eHRcIjogXCJ0ZXh0L3BsYWluOyBjaGFyc2V0PXV0Zi04XCIsXG4gIFwiLnppcFwiOiBcImFwcGxpY2F0aW9uL3ppcFwiLFxuICBcIi5wbmdcIjogXCJpbWFnZS9wbmdcIixcbiAgXCIuanBnXCI6IFwiaW1hZ2UvanBlZ1wiLFxuICBcIi5vZ2dcIjogXCJhdWRpby9vZ2dcIixcbiAgXCIubXAzXCI6IFwiYXVkaW8vbXBlZ1wiLFxuICBcIi53YXZcIjogXCJhdWRpby93YXZcIixcbn07XG5cbi8qKlxuICogQW5zd2VycyBhIEdFVCBvciBIRUFEIGZvciBhIGZpbGUgb2Ygc2l6ZSBieXRlcywgd2l0aCBIVFRQIFJhbmdlIGFzIHRoZVxuICogZW5naW5lJ3MgcGFrIHJlYWRzIG5lZWQuIHNlbmQgd3JpdGVzIGJ5dGVzIHN0YXJ0IHRvIGVuZCAoaW5jbHVzaXZlKSBhbmQgZW5kc1xuICogdGhlIHJlc3BvbnNlLlxuICovXG5mdW5jdGlvbiBzZW5kUmFuZ2VkKFxuICByZXE6IEluY29taW5nTWVzc2FnZSxcbiAgcmVzOiBTZXJ2ZXJSZXNwb25zZSxcbiAgc2l6ZTogbnVtYmVyLFxuICBjb250ZW50VHlwZTogc3RyaW5nLFxuICBzZW5kOiAoc3RhcnQ6IG51bWJlciwgZW5kOiBudW1iZXIpID0+IHZvaWQsXG4pOiB2b2lkIHtcbiAgY29uc3QgcmFuZ2UgPSBTZXJ2ZV9QYXJzZVJhbmdlKFxuICAgIHJlcS5oZWFkZXJzLnJhbmdlID09PSB1bmRlZmluZWQgPyBudWxsIDogU3RyaW5nKHJlcS5oZWFkZXJzLnJhbmdlKSxcbiAgICBzaXplLFxuICApO1xuICByZXMuc2V0SGVhZGVyKFwiYWNjZXB0LXJhbmdlc1wiLCBcImJ5dGVzXCIpO1xuICByZXMuc2V0SGVhZGVyKFwiY2FjaGUtY29udHJvbFwiLCBcIm5vLWNhY2hlXCIpO1xuICByZXMuc2V0SGVhZGVyKFwiY29udGVudC10eXBlXCIsIGNvbnRlbnRUeXBlKTtcbiAgaWYgKHJhbmdlID09PSBmYWxzZSkge1xuICAgIHJlcy5zdGF0dXNDb2RlID0gNDE2O1xuICAgIHJlcy5zZXRIZWFkZXIoXCJjb250ZW50LXJhbmdlXCIsIFwiYnl0ZXMgKi9cIiArIHNpemUpO1xuICAgIHJlcy5lbmQoKTtcbiAgICByZXR1cm47XG4gIH1cbiAgY29uc3Qgc3RhcnQgPSByYW5nZSA9PT0gbnVsbCA/IDAgOiByYW5nZS5zdGFydDtcbiAgY29uc3QgZW5kID0gcmFuZ2UgPT09IG51bGwgPyBzaXplIC0gMSA6IHJhbmdlLmVuZDtcbiAgaWYgKHJhbmdlICE9PSBudWxsKSB7XG4gICAgcmVzLnN0YXR1c0NvZGUgPSAyMDY7XG4gICAgcmVzLnNldEhlYWRlcihcImNvbnRlbnQtcmFuZ2VcIiwgYGJ5dGVzICR7c3RhcnR9LSR7ZW5kfS8ke3NpemV9YCk7XG4gIH1cbiAgcmVzLnNldEhlYWRlcihcImNvbnRlbnQtbGVuZ3RoXCIsIFN0cmluZyhlbmQgLSBzdGFydCArIDEpKTtcbiAgaWYgKHJlcS5tZXRob2QgPT09IFwiSEVBRFwiIHx8IHNpemUgPT09IDApIHtcbiAgICByZXMuZW5kKCk7XG4gICAgcmV0dXJuO1xuICB9XG4gIHNlbmQoc3RhcnQsIGVuZCk7XG59XG5cbi8qKlxuICogVGhlIGxpY2VuY2UgdGV4dHMgaW4gdGhlIGRldiBzZXJ2ZXIsIHdoaWNoIHRoZSBsYXVuY2hlciBsaW5rcztcbiAqIHRvb2xzL2NsaWVudC1idWlsZC9idWlsZC5qcyB3cml0ZXMgdGhlbSBpbnRvIGRpc3QvLlxuICovXG5leHBvcnQgZnVuY3Rpb24gaWNhcm9MaWNlbmNlc1BsdWdpbigpOiBQbHVnaW4ge1xuICByZXR1cm4ge1xuICAgIG5hbWU6IFwiaWNhcm8tbGljZW5jZXNcIixcbiAgICBhcHBseTogXCJzZXJ2ZVwiLFxuICAgIGNvbmZpZ3VyZVNlcnZlcihzZXJ2ZXIpIHtcbiAgICAgIHNlcnZlci5taWRkbGV3YXJlcy51c2UoXCIvXCIgKyBDTElFTlRfTElDRU5DRVNfRklMRSwgYXN5bmMgKF9yZXEsIHJlcykgPT4ge1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGNvbnN0IHZlbmRvcmVkID0gYXdhaXQgcmVhZGRpcihmcm9tUm9vdChcIi4vdmVuZG9yXCIpLCB7XG4gICAgICAgICAgICByZWN1cnNpdmU6IHRydWUsXG4gICAgICAgICAgfSk7XG4gICAgICAgICAgY29uc3QgcmVhZCA9IChwYXRoOiBzdHJpbmcpID0+XG4gICAgICAgICAgICByZWFkRmlsZShmcm9tUm9vdChcIi4vXCIgKyBwYXRoKSwgXCJ1dGY4XCIpO1xuICAgICAgICAgIGNvbnN0IHRleHQgPSBDbGllbnRfTGljZW5jZXNUZXh0KFxuICAgICAgICAgICAgYXdhaXQgcmVhZChcIkxJQ0VOU0VcIiksXG4gICAgICAgICAgICBhd2FpdCBDbGllbnRfTGlicmFyeUxpY2VuY2VzKFxuICAgICAgICAgICAgICB2ZW5kb3JlZC5tYXAoKHBhdGgpID0+IFwidmVuZG9yL1wiICsgcGF0aC5yZXBsYWNlQWxsKFwiXFxcXFwiLCBcIi9cIikpLFxuICAgICAgICAgICAgICByZWFkLFxuICAgICAgICAgICAgKSxcbiAgICAgICAgICAgIG51bGwsXG4gICAgICAgICAgKTtcbiAgICAgICAgICByZXMuc2V0SGVhZGVyKFwiY29udGVudC10eXBlXCIsIFwidGV4dC9wbGFpbjsgY2hhcnNldD11dGYtOFwiKTtcbiAgICAgICAgICByZXMuZW5kKHRleHQpO1xuICAgICAgICB9IGNhdGNoIChlKSB7XG4gICAgICAgICAgc2VydmVyLmNvbmZpZy5sb2dnZXIuZXJyb3IoXCJpY2Fyby1saWNlbmNlczogXCIgKyAoZSBhcyBFcnJvcikubWVzc2FnZSk7XG4gICAgICAgICAgcmVzLnN0YXR1c0NvZGUgPSA1MDA7XG4gICAgICAgICAgcmVzLmVuZCgpO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICB9LFxuICB9O1xufVxuXG4vKipcbiAqIEljYXJvJ3Mgb3duIHR3byBwYWtzIGluIHRoZSBkZXYgc2VydmVyOiBhbnN3ZXJzIC9zdGF0aWMvaWNhcm8vaWNhcm8vcGFrMC5wYWtcbiAqICg/YmFzZT1pY2FybykgYW5kIC9zdGF0aWMvaWNhcm8vZW5naW5lLnBhayB3aXRoIGJ1aWxkcyBvZiBjb250ZW50L2Jhc2UvIGhlbGQgaW5cbiAqIG1lbW9yeSAoY29udGVudC9iYXNlL2dlbi9kZXZfcGFrLmpzKSwgZWFjaCBtYWRlIG9uIHRoZSBmaXJzdCByZXF1ZXN0IGFuZCBhZ2FpblxuICogYWZ0ZXIgY29udGVudC9iYXNlLyBjaGFuZ2VzLCBzbyBubyB0YXNrIGhhcyB0byBydW4gZmlyc3QuIHByb2dzLmRhdCBpcyB0aGUgY29tbWl0dGVkXG4gKiBjb250ZW50L2Jhc2UvcWMvcHJvZ3MuZGF0OiBhZnRlciBhIFF1YWtlQyBjaGFuZ2UsIHJ1biBgZGVubyB0YXNrIGJhc2UtcWNgLiBBIGNoYW5nZVxuICogdG8gdGhlIGdlbmVyYXRvcnMgaW4gY29udGVudC9iYXNlL2dlbi8gcmVzdGFydHMgdGhlIHNlcnZlciwgYXMgdGhleSBhcmUgaW1wb3J0ZWRcbiAqIGhlcmUuIFRoZSBwcmV2aWV3IHNlcnZlciBhbmQgdGhlIGJ1aWx0IGNsaWVudCBkb24ndCB1c2UgdGhpczogY2xpZW50LWJ1aWxkXG4gKiB3cml0ZXMgdGhlIHBha3MgaW50byBkaXN0Ly5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGljYXJvQmFzZVBha1BsdWdpbigpOiBQbHVnaW4ge1xuICBjb25zdCBiYXNlRGlyID0gZnJvbVJvb3QoXCIuL2NvbnRlbnQvYmFzZVwiKTtcbiAgcmV0dXJuIHtcbiAgICBuYW1lOiBcImljYXJvLWJhc2UtcGFrXCIsXG4gICAgYXBwbHk6IFwic2VydmVcIixcbiAgICBjb25maWd1cmVTZXJ2ZXIoc2VydmVyKSB7XG4gICAgICBjb25zdCBsb2cgPSBzZXJ2ZXIuY29uZmlnLmxvZ2dlcjtcbiAgICAgIGNvbnN0IHBha3MgPSBuZXcgTWFwKFtcbiAgICAgICAgW1wiL3N0YXRpYy9cIiArIEJBU0VfUEFLX1BBVEgsIEJhc2VfRGV2UGFrKGJhc2VEaXIpXSxcbiAgICAgICAgW1wiL3N0YXRpYy9cIiArIEVOR0lORV9QQUtfUEFUSCwgQmFzZV9EZXZQYWsoYmFzZURpciwgRW5naW5lUGFrX0J1aWxkKV0sXG4gICAgICBdKTtcbiAgICAgIHNlcnZlci53YXRjaGVyLmFkZChiYXNlRGlyKTtcbiAgICAgIHNlcnZlci53YXRjaGVyLm9uKFwiYWxsXCIsIChfZXZlbnQsIGZpbGUpID0+IHtcbiAgICAgICAgaWYgKHJlc29sdmUoZmlsZSkuc3RhcnRzV2l0aChyZXNvbHZlKGJhc2VEaXIpICsgc2VwKSkge1xuICAgICAgICAgIGZvciAoY29uc3QgcGFrIG9mIHBha3MudmFsdWVzKCkpIHBhay5pbnZhbGlkYXRlKCk7XG4gICAgICAgIH1cbiAgICAgIH0pO1xuICAgICAgc2VydmVyLm1pZGRsZXdhcmVzLnVzZShhc3luYyAocmVxLCByZXMsIG5leHQpID0+IHtcbiAgICAgICAgaWYgKHJlcS5tZXRob2QgIT09IFwiR0VUXCIgJiYgcmVxLm1ldGhvZCAhPT0gXCJIRUFEXCIpIHJldHVybiBuZXh0KCk7XG4gICAgICAgIGNvbnN0IHBhayA9IHBha3MuZ2V0KChyZXEudXJsID8/IFwiXCIpLnNwbGl0KFwiP1wiKVswXSk7XG4gICAgICAgIGlmIChwYWsgPT09IHVuZGVmaW5lZCkgcmV0dXJuIG5leHQoKTtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBjb25zdCBieXRlcyA9IGF3YWl0IHBhay5nZXQoKTtcbiAgICAgICAgICBzZW5kUmFuZ2VkKFxuICAgICAgICAgICAgcmVxLFxuICAgICAgICAgICAgcmVzLFxuICAgICAgICAgICAgYnl0ZXMuYnl0ZUxlbmd0aCxcbiAgICAgICAgICAgIFwiYXBwbGljYXRpb24vb2N0ZXQtc3RyZWFtXCIsXG4gICAgICAgICAgICAoc3RhcnQsIGVuZCkgPT4gcmVzLmVuZChieXRlcy5zdWJhcnJheShzdGFydCwgZW5kICsgMSkpLFxuICAgICAgICAgICk7XG4gICAgICAgIH0gY2F0Y2ggKGUpIHtcbiAgICAgICAgICBsb2cuZXJyb3IoXCJpY2Fyby1iYXNlLXBhazogXCIgKyAoZSBhcyBFcnJvcikubWVzc2FnZSk7XG4gICAgICAgICAgcmVzLnN0YXR1c0NvZGUgPSA1MDA7XG4gICAgICAgICAgcmVzLmVuZCgpO1xuICAgICAgICB9XG4gICAgICB9KTtcbiAgICB9LFxuICB9O1xufVxuXG4vKipcbiAqIFNlcnZlcyB0aGUgbGF1bmNoZXIncyBhcnQgKGNvbnRlbnQvYmFzZS9nZW4vbGF1bmNoZXJfYXJ0LmpzOiBiYWNrZHJvcHMsIGljb25zIGFuZFxuICogbGF1bmNoIGltYWdlcykgaW4gdGhlIGRldiBhbmQgcHJldmlldyBzZXJ2ZXJzLCBlYWNoIGZpbGUgZHJhd24gZnJvbSBjb250ZW50L2Jhc2UvXG4gKiB3aGVuIGZpcnN0IGFza2VkIGZvci4gY2xpZW50LWJ1aWxkIHdyaXRlcyB0aGUgc2FtZSBmaWxlcyBpbnRvIGRpc3QvLlxuICovXG5leHBvcnQgZnVuY3Rpb24gaWNhcm9BcnRQbHVnaW4oKTogUGx1Z2luIHtcbiAgY29uc3QgcGF0aHMgPSBuZXcgU2V0KExhdW5jaGVyQXJ0X1BhdGhzKCkubWFwKChwYXRoKSA9PiBcIi9cIiArIHBhdGgpKTtcbiAgY29uc3QgYnVpbHQgPSBuZXcgTWFwPHN0cmluZywgVWludDhBcnJheT4oKTtcbiAgY29uc3QgaGFuZGxlciA9IChcbiAgICByZXE6IEluY29taW5nTWVzc2FnZSxcbiAgICByZXM6IFNlcnZlclJlc3BvbnNlLFxuICAgIG5leHQ6ICgpID0+IHZvaWQsXG4gICkgPT4ge1xuICAgIGlmIChyZXEubWV0aG9kICE9PSBcIkdFVFwiICYmIHJlcS5tZXRob2QgIT09IFwiSEVBRFwiKSByZXR1cm4gbmV4dCgpO1xuICAgIGNvbnN0IHVybCA9IChyZXEudXJsID8/IFwiXCIpLnNwbGl0KFwiP1wiKVswXTtcbiAgICBpZiAocGF0aHMuaGFzKHVybCkgPT09IGZhbHNlKSByZXR1cm4gbmV4dCgpO1xuICAgIHRyeSB7XG4gICAgICBsZXQgYnl0ZXMgPSBidWlsdC5nZXQodXJsKTtcbiAgICAgIGlmIChieXRlcyA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIGNvbnN0IHNvdXJjZXMgPSBCYXNlX1JlYWRTb3VyY2VzKGZyb21Sb290KFwiLi9jb250ZW50L2Jhc2VcIikpO1xuICAgICAgICBieXRlcyA9IExhdW5jaGVyQXJ0X0J1aWxkKHVybC5zbGljZSgxKSwgc291cmNlcykgYXMgVWludDhBcnJheTtcbiAgICAgICAgYnVpbHQuc2V0KHVybCwgYnl0ZXMpO1xuICAgICAgfVxuICAgICAgY29uc3QgZm91bmQgPSBieXRlcztcbiAgICAgIHNlbmRSYW5nZWQoXG4gICAgICAgIHJlcSxcbiAgICAgICAgcmVzLFxuICAgICAgICBmb3VuZC5ieXRlTGVuZ3RoLFxuICAgICAgICB1cmwuZW5kc1dpdGgoXCIud29mZlwiKSA/IFwiZm9udC93b2ZmXCIgOiBcImltYWdlL3BuZ1wiLFxuICAgICAgICAoc3RhcnQsIGVuZCkgPT4gcmVzLmVuZChmb3VuZC5zdWJhcnJheShzdGFydCwgZW5kICsgMSkpLFxuICAgICAgKTtcbiAgICB9IGNhdGNoIChlKSB7XG4gICAgICBjb25zb2xlLmVycm9yKFwiaWNhcm8tYXJ0OiBcIiArIChlIGFzIEVycm9yKS5tZXNzYWdlKTtcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gNTAwO1xuICAgICAgcmVzLmVuZCgpO1xuICAgIH1cbiAgfTtcbiAgcmV0dXJuIHtcbiAgICBuYW1lOiBcImljYXJvLWFydFwiLFxuICAgIGNvbmZpZ3VyZVNlcnZlcihzZXJ2ZXIpIHtcbiAgICAgIHNlcnZlci5taWRkbGV3YXJlcy51c2UoaGFuZGxlcik7XG4gICAgfSxcbiAgICBjb25maWd1cmVQcmV2aWV3U2VydmVyKHNlcnZlcikge1xuICAgICAgc2VydmVyLm1pZGRsZXdhcmVzLnVzZShoYW5kbGVyKTtcbiAgICB9LFxuICB9O1xufVxuXG4vKipcbiAqIFNlcnZlcyB0aGUgYnJvd3NlcidzIC9zdGF0aWMvPGdhbWU+Ly4uLiBVUkxzIGZyb20gdGhlIGdhbWUgZGF0YSBmb2xkZXJcbiAqIG91dHNpZGUgdGhlIHJlcG9zaXRvcnkgKHNyYy9wbGF0Zm9ybS9kZW5vL2RhdGFfZGlyLnRzOiAkSUNBUk9fREFUQSwgZWxzZSB+Ly5xdWFrZSkgaW5cbiAqIHRoZSBkZXYgYW5kIHByZXZpZXcgc2VydmVycywgc28gdGhlIHBhZ2UsIHNyYy9mcy9nYW1lX2ZpbGVzLnRzIGFuZCBzdy5qcyBrZWVwXG4gKiB0aGVpciBVUkxzLiBEYXRhRGlyX0NhbmRpZGF0ZXMgbWFwcyB0aGVtIChpZDEncyBwYWtzIGFuZCBsb29zZSBmaWxlcyB0b1xuICogPGRhdGE+L2lkMS8sIGdhbWUgZGlyZWN0b3JpZXMgYW5kID9iYXNlPSBmb2xkZXJzIHRvIDxkYXRhPi88bmFtZT4vKS4gT25seVxuICogZ2FtZSBmaWxlIGV4dGVuc2lvbnMgKGFuZCAuemlwKSBhcmUgc2VydmVkLCBHRVQgYW5kIEhFQUQgb25seSwgd2l0aCBIVFRQXG4gKiBSYW5nZSBhcyB0aGUgZW5naW5lJ3MgcGFrIHJlYWRzIG5lZWQuIFdoYXQgdGhlIGRhdGEgZm9sZGVyIGxhY2tzIGZhbGxzXG4gKiB0aHJvdWdoIHRvIFZpdGUsIHdoaWNoIHNlcnZlcyB0aGUgcmVwb3NpdG9yeSdzIG93biBzdGF0aWMvIGZpbGVzICh0aGUgU1ZHXG4gKiBpY29uLCBzY3JlZW5zaG90cywgdmVuZG9yKS4gQSBnYW1lIGRpcmVjdG9yeSdzIGljYXJvLWZpbGVzLmpzb24gaXMgdGhlXG4gKiBsaXN0aW5nIChzcmMvcGxhdGZvcm0vZGVuby9zZXJ2ZV9maWxlcy50cyBTZXJ2ZV9MaXN0TG9vc2VGaWxlcykgb2Ygd2hhdCBib3RoXG4gKiBmb2xkZXJzIGhvbGQgZm9yIGl0LCBzbyB0aGUgZW5naW5lIGFza3MgZm9yIG5vIGZpbGUgb3IgcGFrIHRoYXQgaXNuJ3QgdGhlcmU7XG4gKiBJY2FybydzIGJhc2UsIHdoaWNoIHRoZSBkZXYgc2VydmVyIGJ1aWxkcyBpbiBtZW1vcnksIGhhcyBhbiBlbXB0eSBvbmUgd2hlblxuICogbmVpdGhlciBoYXMgc3VjaCBhIGRpcmVjdG9yeS5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGljYXJvR2FtZURhdGFQbHVnaW4oKTogUGx1Z2luIHtcbiAgbGV0IGRhdGE6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICB0cnkge1xuICAgIGRhdGEgPSBEYXRhRGlyX0dldCgpO1xuICB9IGNhdGNoIChlKSB7XG4gICAgY29uc29sZS53YXJuKFwiaWNhcm8tZ2FtZS1kYXRhOiBcIiArIChlIGFzIEVycm9yKS5tZXNzYWdlKTtcbiAgfVxuICBjb25zdCBoYW5kbGVyID0gYXN5bmMgKFxuICAgIHJlcTogSW5jb21pbmdNZXNzYWdlLFxuICAgIHJlczogU2VydmVyUmVzcG9uc2UsXG4gICAgbmV4dDogKCkgPT4gdm9pZCxcbiAgKSA9PiB7XG4gICAgdHJ5IHtcbiAgICAgIGlmIChkYXRhID09PSBudWxsIHx8IChyZXEubWV0aG9kICE9PSBcIkdFVFwiICYmIHJlcS5tZXRob2QgIT09IFwiSEVBRFwiKSkge1xuICAgICAgICByZXR1cm4gbmV4dCgpO1xuICAgICAgfVxuICAgICAgY29uc3QgcGF0aG5hbWUgPSAocmVxLnVybCA/PyBcIlwiKS5zcGxpdChcIj9cIilbMF07XG4gICAgICBpZiAocGF0aG5hbWUuc3RhcnRzV2l0aChcIi9zdGF0aWMvXCIpID09PSBmYWxzZSkgcmV0dXJuIG5leHQoKTtcbiAgICAgIGNvbnN0IHBhdGggPSBTZXJ2ZV9TYWZlUGF0aChwYXRobmFtZSk7XG4gICAgICBpZiAocGF0aCA9PT0gbnVsbCkgcmV0dXJuIG5leHQoKTtcbiAgICAgIGNvbnN0IHJlc3QgPSBwYXRoLnNsaWNlKFwic3RhdGljL1wiLmxlbmd0aCk7XG4gICAgICBjb25zdCBsaXN0aW5nRGlyID0gU2VydmVfTGlzdGluZ0RpcihwYXRoKTtcbiAgICAgIGlmIChsaXN0aW5nRGlyICE9PSBudWxsKSB7XG4gICAgICAgIC8vIGJ5IGxvd2VyLWNhc2UgbmFtZTogdGhlIGRhdGEgZm9sZGVyJ3MgY29weSBpcyB0aGUgb25lIHNlcnZlZFxuICAgICAgICBjb25zdCBmaWxlcyA9IG5ldyBNYXA8c3RyaW5nLCBbc3RyaW5nLCBudW1iZXJdPigpO1xuICAgICAgICBsZXQgZm91bmQgPSBmYWxzZTtcbiAgICAgICAgbGV0IGFsbFBha3MgPSB0cnVlO1xuICAgICAgICAvLyBBIGdhbWUgZGlyZWN0b3J5IGlzIG5ldmVyIGlkMSdzIHN1YmZvbGRlciAoc3RhdGljL21hcHMvIGlzIGlkMSdzXG4gICAgICAgIC8vIG1hcHMsIG5vdCBhIGdhbWUgY2FsbGVkIG1hcHMpOiBvbmx5IGlkMSdzIG93biBsaXN0aW5nIGNvbWVzIGZyb20gaXRcbiAgICAgICAgY29uc3QgY2FuZGlkYXRlcyA9IERhdGFEaXJfQ2FuZGlkYXRlcyhyZXN0LCBkYXRhKS5maWx0ZXIoKHBhdGgpID0+XG4gICAgICAgICAgbGlzdGluZ0RpciA9PT0gXCJcIiB8fCBwYXRoID09PSBkYXRhICsgcmVzdFxuICAgICAgICApO1xuICAgICAgICAvLyB0aGUgcmVwb3NpdG9yeSdzIHN0YXRpYy8gZmlsZXMsIHdoaWNoIFZpdGUgc2VydmVzIGFmdGVyIHRoZXNlXG4gICAgICAgIGNhbmRpZGF0ZXMucHVzaChmcm9tUm9vdChcIi4vYXBwcy93ZWIvc3RhdGljL1wiKSArIHJlc3QpO1xuICAgICAgICBmb3IgKGNvbnN0IGNhbmRpZGF0ZSBvZiBjYW5kaWRhdGVzKSB7XG4gICAgICAgICAgY29uc3QgYm9keSA9IGF3YWl0IFNlcnZlX0xpc3RMb29zZUZpbGVzKFxuICAgICAgICAgICAgY2FuZGlkYXRlLnNsaWNlKDAsIC1TRVJWRV9MT09TRV9MSVNUSU5HLmxlbmd0aCksXG4gICAgICAgICAgKTtcbiAgICAgICAgICBpZiAoYm9keSA9PT0gbnVsbCkgY29udGludWU7XG4gICAgICAgICAgZm91bmQgPSB0cnVlO1xuICAgICAgICAgIGNvbnN0IGxpc3RpbmcgPSBKU09OLnBhcnNlKGJvZHkpIGFzIHtcbiAgICAgICAgICAgIGFsbFBha3M6IGJvb2xlYW47XG4gICAgICAgICAgICBmaWxlczogW3N0cmluZywgbnVtYmVyXVtdO1xuICAgICAgICAgIH07XG4gICAgICAgICAgYWxsUGFrcyAmJj0gbGlzdGluZy5hbGxQYWtzO1xuICAgICAgICAgIGZvciAoY29uc3QgZmlsZSBvZiBsaXN0aW5nLmZpbGVzKSB7XG4gICAgICAgICAgICBjb25zdCBrZXkgPSBmaWxlWzBdLnRvTG93ZXJDYXNlKCk7XG4gICAgICAgICAgICBpZiAoIWZpbGVzLmhhcyhrZXkpKSBmaWxlcy5zZXQoa2V5LCBmaWxlKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgaWYgKCFmb3VuZCAmJiBsaXN0aW5nRGlyICE9PSBkaXJuYW1lKEJBU0VfUEFLX1BBVEgpICsgXCIvXCIpIHtcbiAgICAgICAgICByZXR1cm4gbmV4dCgpO1xuICAgICAgICB9XG4gICAgICAgIGNvbnN0IGJvZHkgPSBKU09OLnN0cmluZ2lmeSh7IGFsbFBha3MsIGZpbGVzOiBbLi4uZmlsZXMudmFsdWVzKCldIH0pO1xuICAgICAgICByZXMuc2V0SGVhZGVyKFwiQ29udGVudC1UeXBlXCIsIFwiYXBwbGljYXRpb24vanNvblwiKTtcbiAgICAgICAgcmVzLnNldEhlYWRlcihcIkNhY2hlLUNvbnRyb2xcIiwgXCJuby1jYWNoZVwiKTtcbiAgICAgICAgcmVzLmVuZChyZXEubWV0aG9kID09PSBcIkhFQURcIiA/IHVuZGVmaW5lZCA6IGJvZHkpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBpZiAoXG4gICAgICAgIFNlcnZlX0lzQWxsb3dlZEdhbWVGaWxlKHJlc3QpID09PSBmYWxzZSAmJlxuICAgICAgICAvXFwuemlwJC9pLnRlc3QocmVzdCkgPT09IGZhbHNlXG4gICAgICApIHJldHVybiBuZXh0KCk7XG4gICAgICBsZXQgZmlsZTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gICAgICBmb3IgKGNvbnN0IGNhbmRpZGF0ZSBvZiBEYXRhRGlyX0NhbmRpZGF0ZXMocmVzdCwgZGF0YSkpIHtcbiAgICAgICAgZmlsZSA9IGF3YWl0IGZpbmRGaWxlKGNhbmRpZGF0ZSk7XG4gICAgICAgIGlmIChmaWxlICE9PSBudWxsKSBicmVhaztcbiAgICAgIH1cbiAgICAgIGlmIChmaWxlID09PSBudWxsKSByZXR1cm4gbmV4dCgpO1xuXG4gICAgICBjb25zdCBmb3VuZCA9IGZpbGU7XG4gICAgICBzZW5kUmFuZ2VkKFxuICAgICAgICByZXEsXG4gICAgICAgIHJlcyxcbiAgICAgICAgKGF3YWl0IHN0YXQoZm91bmQpKS5zaXplLFxuICAgICAgICBHQU1FX0NPTlRFTlRfVFlQRVNbZXh0bmFtZShmb3VuZCkudG9Mb3dlckNhc2UoKV0gPz9cbiAgICAgICAgICBcImFwcGxpY2F0aW9uL29jdGV0LXN0cmVhbVwiLFxuICAgICAgICAoc3RhcnQsIGVuZCkgPT4ge1xuICAgICAgICAgIGNyZWF0ZVJlYWRTdHJlYW0oZm91bmQsIHsgc3RhcnQsIGVuZCB9KVxuICAgICAgICAgICAgLm9uKFwiZXJyb3JcIiwgKCkgPT4gcmVzLmRlc3Ryb3koKSlcbiAgICAgICAgICAgIC5waXBlKHJlcyk7XG4gICAgICAgIH0sXG4gICAgICApO1xuICAgIH0gY2F0Y2gge1xuICAgICAgbmV4dCgpO1xuICAgIH1cbiAgfTtcbiAgcmV0dXJuIHtcbiAgICBuYW1lOiBcImljYXJvLWdhbWUtZGF0YVwiLFxuICAgIGNvbmZpZ3VyZVNlcnZlcihzZXJ2ZXIpIHtcbiAgICAgIHNlcnZlci5taWRkbGV3YXJlcy51c2UoaGFuZGxlcik7XG4gICAgfSxcbiAgICBjb25maWd1cmVQcmV2aWV3U2VydmVyKHNlcnZlcikge1xuICAgICAgc2VydmVyLm1pZGRsZXdhcmVzLnVzZShoYW5kbGVyKTtcbiAgICB9LFxuICB9O1xufVxuXG4vKiogRWFjaCBBdWRpb1dvcmtsZXQgbW9kdWxlIGFuZCB0aGUgZmlsZSB0aGF0IGxvYWRzIGl0IGJ5IFVSTCAqL1xuY29uc3QgQVVESU9fV09SS0xFVFMgPSBbXG4gIHtcbiAgICB3b3JrbGV0OiBcInNyYy9wbGF0Zm9ybS9icm93c2VyL2F1ZGlvL2JnbV90cmFja2VyX3dvcmtsZXQudHNcIixcbiAgICBsb2FkZXI6IFwic3JjL3BsYXRmb3JtL2Jyb3dzZXIvYXVkaW8vYmdtX3RyYWNrZXIudHNcIixcbiAgfSxcbiAge1xuICAgIHdvcmtsZXQ6IFwic3JjL3BsYXRmb3JtL2Jyb3dzZXIvYXVkaW8vd2F0ZXJmeF93b3JrbGV0LnRzXCIsXG4gICAgbG9hZGVyOiBcInNyYy9wbGF0Zm9ybS9icm93c2VyL2F1ZGlvL3dlYl9hdWRpb19kZXZpY2UudHNcIixcbiAgfSxcbiAge1xuICAgIHdvcmtsZXQ6IFwic3JjL3BsYXRmb3JtL2Jyb3dzZXIvYXVkaW8vc3RyZWFtX3dvcmtsZXQudHNcIixcbiAgICBsb2FkZXI6IFwic3JjL3BsYXRmb3JtL2Jyb3dzZXIvYXVkaW8vd2ViX2F1ZGlvX3N0cmVhbS50c1wiLFxuICB9LFxuXTtcblxuLyoqXG4gKiBCdW5kbGVzIGVhY2ggb2YgYEFVRElPX1dPUktMRVRTYCBhcyBhIHN0YW5kYWxvbmUgY29udGVudC1oYXNoZWQgQXVkaW9Xb3JrbGV0XG4gKiBjaHVuayB3aXRoIHNvdXJjZW1hcHMgYW5kIHJld3JpdGVzIHRoZSBVUkwgaW4gaXRzIGxvYWRlciBkdXJpbmcgcHJvZHVjdGlvblxuICogYnVpbGRzLCB3aGlsZSBrZWVwaW5nIHVuYnVuZGxlZCBFU00gd29ya2luZyB1bmRlciB0aGUgZGV2IHNlcnZlciBhbmQgRGVub1xuICogdGVzdHMuIFRoZSBsb2FkZXIgbmFtZXMgdGhlIHdvcmtsZXQgYXMgYG5ldyBVUkwoXCI8cGF0aCBmcm9tIHRoZSBsb2FkZXI+XCIsXG4gKiBpbXBvcnQubWV0YS51cmwpYDsgYSBsb2FkZXIgd2l0aG91dCBpdCBmYWlscyB0aGUgYnVpbGQsIHNvIGEgbW92ZWQgZmlsZVxuICogY2FuJ3QgZHJvcCBpdHMgd29ya2xldCBmcm9tIHRoZSBidW5kbGUgdW5ub3RpY2VkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gaWNhcm9BdWRpb1dvcmtsZXRQbHVnaW4oKTogUGx1Z2luIHtcbiAgbGV0IGlzQnVpbGQgPSBmYWxzZTtcbiAgY29uc3QgcmVmSWRzID0gbmV3IE1hcDxzdHJpbmcsIHN0cmluZz4oKTtcbiAgcmV0dXJuIHtcbiAgICBuYW1lOiBcImljYXJvLWF1ZGlvLXdvcmtsZXRcIixcbiAgICBjb25maWdSZXNvbHZlZChjb25maWcpIHtcbiAgICAgIGlzQnVpbGQgPSBjb25maWcuY29tbWFuZCA9PT0gXCJidWlsZFwiO1xuICAgIH0sXG4gICAgYnVpbGRTdGFydCgpIHtcbiAgICAgIGlmICghaXNCdWlsZCkgcmV0dXJuO1xuICAgICAgZm9yIChjb25zdCB7IHdvcmtsZXQsIGxvYWRlciB9IG9mIEFVRElPX1dPUktMRVRTKSB7XG4gICAgICAgIHJlZklkcy5zZXQoXG4gICAgICAgICAgbG9hZGVyLFxuICAgICAgICAgIHRoaXMuZW1pdEZpbGUoe1xuICAgICAgICAgICAgdHlwZTogXCJjaHVua1wiLFxuICAgICAgICAgICAgaWQ6IGZyb21Sb290KGAuLyR7d29ya2xldH1gKSxcbiAgICAgICAgICAgIG5hbWU6IHdvcmtsZXQuc2xpY2Uod29ya2xldC5sYXN0SW5kZXhPZihcIi9cIikgKyAxLCAtXCIudHNcIi5sZW5ndGgpLFxuICAgICAgICAgIH0pLFxuICAgICAgICApO1xuICAgICAgfVxuICAgIH0sXG4gICAgdHJhbnNmb3JtKGNvZGUsIGlkKSB7XG4gICAgICBpZiAoIWlzQnVpbGQpIHJldHVybiBudWxsO1xuICAgICAgY29uc3QgcGF0aCA9IGlkLnJlcGxhY2VBbGwoXCJcXFxcXCIsIFwiL1wiKTtcbiAgICAgIGNvbnN0IGVudHJ5ID0gQVVESU9fV09SS0xFVFMuZmluZCgodykgPT4gcGF0aC5lbmRzV2l0aCh3LmxvYWRlcikpO1xuICAgICAgaWYgKGVudHJ5ID09PSB1bmRlZmluZWQpIHJldHVybiBudWxsO1xuICAgICAgbGV0IHJlbCA9IHBvc2l4LnJlbGF0aXZlKHBvc2l4LmRpcm5hbWUoZW50cnkubG9hZGVyKSwgZW50cnkud29ya2xldCk7XG4gICAgICBpZiAoIXJlbC5zdGFydHNXaXRoKFwiLlwiKSkgcmVsID0gXCIuL1wiICsgcmVsO1xuICAgICAgY29uc3QgbmVlZGxlID0gYG5ldyBVUkwoXCIke3JlbH1cIiwgaW1wb3J0Lm1ldGEudXJsKWA7XG4gICAgICBpZiAoIWNvZGUuaW5jbHVkZXMobmVlZGxlKSkge1xuICAgICAgICB0aGlzLmVycm9yKFxuICAgICAgICAgIGAke2VudHJ5LmxvYWRlcn0gZG9lcyBub3QgbG9hZCAke2VudHJ5LndvcmtsZXR9IGFzICR7bmVlZGxlfWAsXG4gICAgICAgICk7XG4gICAgICB9XG4gICAgICByZXR1cm4ge1xuICAgICAgICBjb2RlOiBjb2RlLnJlcGxhY2UoXG4gICAgICAgICAgbmVlZGxlLFxuICAgICAgICAgIGBuZXcgVVJMKGltcG9ydC5tZXRhLlJPTExVUF9GSUxFX1VSTF8ke3JlZklkcy5nZXQoZW50cnkubG9hZGVyKX0pYCxcbiAgICAgICAgKSxcbiAgICAgICAgbWFwOiBudWxsLFxuICAgICAgfTtcbiAgICB9LFxuICB9O1xufVxuIiwiaW1wb3J0IHsgcmVsYXRpdmUsIHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgcHJvY2VzcyBmcm9tIFwibm9kZTpwcm9jZXNzXCI7XG5pbXBvcnQgeyBkZWZpbmVDb25maWcgfSBmcm9tIFwidml0ZVwiO1xuaW1wb3J0IHtcbiAgZGlzdEFzc2V0c0RpcixcbiAgZnJvbVJvb3QsXG4gIGljYXJvQXJ0UGx1Z2luLFxuICBpY2Fyb0F1ZGlvV29ya2xldFBsdWdpbixcbiAgaWNhcm9CYXNlUGFrUGx1Z2luLFxuICBpY2Fyb0VuZ2luZVByZWxvYWRQbHVnaW4sXG4gIGljYXJvR2FtZURhdGFQbHVnaW4sXG4gIGljYXJvSHRtbFBsdWdpbixcbiAgaWNhcm9IdG1sUmVzdG9yZVBsdWdpbixcbiAgaWNhcm9MaWNlbmNlc1BsdWdpbixcbiAgcm9vdERpcixcbn0gZnJvbSBcIi4vdG9vbHMvdml0ZS9wbHVnaW5zLnRzXCI7XG5cbi8vIEEgVml0ZSB0aGF0IGEgZGV2ZWxvcGVyIHRvb2wgc3RhcnRlZCAodG9vbHMvYnJvd3Nlci9saWIuanMgc3Bhd25WaXRlKSBlbmRzXG4vLyB3aXRoIHRoYXQgdG9vbDogaXRzIHN0ZGluIGlzIHRoZSB0b29sJ3MgcGlwZSwgd2hpY2ggY2xvc2VzIHdoZW4gdGhlIHRvb2xcbi8vIGRvZXMsIGhvd2V2ZXIgaXQgZW5kcywgc28gYSBraWxsZWQgc2Vzc2lvbiBsZWF2ZXMgbm8gc2VydmVyIGJlaGluZC5cbmlmIChwcm9jZXNzLmVudi5JQ0FST19WSVRFX0VYSVRfV0lUSF9TVERJTiA9PT0gXCIxXCIpIHtcbiAgcHJvY2Vzcy5zdGRpbi5vbihcImVuZFwiLCAoKSA9PiBwcm9jZXNzLmV4aXQoMCkpO1xuICBwcm9jZXNzLnN0ZGluLnJlc3VtZSgpO1xufVxuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb25maWcoe1xuICAvLyBhcHBzL3dlYi8gaXMgd2hhdCB0aGUgc2l0ZSBzZXJ2ZXMgYXQgaXRzIHJvb3QgKGluZGV4Lmh0bWwsIHN3LmpzLCB0aGUgbWFuaWZlc3RcbiAgLy8gYW5kIHN0YXRpYy8pOyB0aGUgcGFnZSdzIG1vZHVsZXMgYXJlIGluIHNyYy8sIG91dHNpZGUgaXRcbiAgcm9vdDogZnJvbVJvb3QoXCIuL2FwcHMvd2ViXCIpLFxuICBjYWNoZURpcjogZnJvbVJvb3QoXCIuL25vZGVfbW9kdWxlcy8udml0ZVwiKSxcbiAgYmFzZTogXCIuL1wiLFxuICAvLyBObyBTUEEgZmFsbGJhY2s6IGEgbWlzc2luZyBmaWxlIG11c3QgYmUgYSA0MDQsIGFzIGZyb20gdGhlIGNsaWVudCBXb3JrZXJcbiAgLy8gKG5vdF9mb3VuZF9oYW5kbGluZyBcIm5vbmVcIikuIFRoZSBlbmdpbmUgcHJvYmVzIGZvciBsb29zZSBnYW1lIGZpbGVzXG4gIC8vIGJlZm9yZSBpdHMgcGFrcywgYW5kIGluZGV4Lmh0bWwgc2VydmVkIGZvciBhIG1pc3NpbmcgbWFwcy8qLmJzcCB3b3VsZCBiZVxuICAvLyByZWFkIGFzIHRoZSBtYXAuXG4gIGFwcFR5cGU6IFwibXBhXCIsXG4gIHB1YmxpY0RpcjogZmFsc2UsXG4gIHBsdWdpbnM6IFtcbiAgICBpY2Fyb0h0bWxQbHVnaW4oKSxcbiAgICBpY2Fyb0h0bWxSZXN0b3JlUGx1Z2luKCksXG4gICAgaWNhcm9FbmdpbmVQcmVsb2FkUGx1Z2luKCksXG4gICAgaWNhcm9BdWRpb1dvcmtsZXRQbHVnaW4oKSxcbiAgICBpY2Fyb0xpY2VuY2VzUGx1Z2luKCksXG4gICAgLy8gYmVmb3JlIHRoZSBkYXRhIGZvbGRlciwgd2hvc2UgcGFrIG1heSBiZSBhbiBvbGRlciBidWlsZFxuICAgIGljYXJvQmFzZVBha1BsdWdpbigpLFxuICAgIC8vIGJlZm9yZSB0aGUgZGF0YSBmb2xkZXIsIHdoaWNoIGEgbG9vc2UgZmlsZSBvZiB0aGUgc2FtZSBuYW1lIGlzIGluXG4gICAgaWNhcm9BcnRQbHVnaW4oKSxcbiAgICBpY2Fyb0dhbWVEYXRhUGx1Z2luKCksXG4gIF0sXG4gIHJlc29sdmU6IHtcbiAgICBhbGlhczogW1xuICAgICAgLy8gUm91dGUgYmFyZSBcInRocmVlXCIgdG8gdGhyZWUvd2ViZ3B1IHNvIFZpdGUgbmV2ZXIgYnVuZGxlcyB0aGUgdW51c2VkXG4gICAgICAvLyBsZWdhY3kgV2ViR0xSZW5kZXJlciArIEdMU0wgU2hhZGVyTGliIGFsb25nc2lkZSBXZWJHUFVSZW5kZXJlciArIFRTTC5cbiAgICAgIHtcbiAgICAgICAgZmluZDogL150aHJlZSQvLFxuICAgICAgICByZXBsYWNlbWVudDogZnJvbVJvb3QoXCIuL25vZGVfbW9kdWxlcy90aHJlZS9idWlsZC90aHJlZS53ZWJncHUuanNcIiksXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBmaW5kOiBcIkB6aXAuanMvemlwLmpzXCIsXG4gICAgICAgIHJlcGxhY2VtZW50OiBmcm9tUm9vdChcbiAgICAgICAgICBcIi4vdmVuZG9yL3ppcC5qcy0yLjI1LjEvemlwLWNvcmUtZXh0ZXJuYWwubWluLmpzXCIsXG4gICAgICAgICksXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBmaW5kOiBcImxpYm9wZW5tcHRcIixcbiAgICAgICAgcmVwbGFjZW1lbnQ6IGZyb21Sb290KFxuICAgICAgICAgIFwiLi92ZW5kb3IvY2hpcHR1bmUzLTAuOC4xMC9saWJvcGVubXB0LndvcmtsZXQuanNcIixcbiAgICAgICAgKSxcbiAgICAgIH0sXG4gICAgXSxcbiAgfSxcbiAgd29ya2VyOiB7XG4gICAgZm9ybWF0OiBcImVzXCIsXG4gICAgcm9sbGRvd25PcHRpb25zOiB7XG4gICAgICBvdXRwdXQ6IHtcbiAgICAgICAgLy8gVml0ZSdzIHdvcmtlciBzdWItYnVpbGQgY29tcHV0ZXMgcmVsYXRpdmUgc291cmNlbWFwIHBhdGhzIGZyb20gYVxuICAgICAgICAvLyB0ZW1wb3JhcnkgZGlzdC9hc3NldHMvIGRlcHRoIGluc3RlYWQgb2YgYXBwcy93ZWIvZGlzdC9hc3NldHMvLlxuICAgICAgICAvLyBSZWJhc2UgcmVhbCByZXBvc2l0b3J5IGZpbGVzIG9udG8gZGlzdEFzc2V0c0RpciBzbyBDbGllbnRfU291cmNlTWFwXG4gICAgICAgIC8vIHZlcmlmaWVzIGV2ZXJ5IHdvcmtlciBpbnB1dCBpZGVudGljYWxseSB0byBtYWluIGNodW5rcy5cbiAgICAgICAgc291cmNlbWFwUGF0aFRyYW5zZm9ybShyZWwpIHtcbiAgICAgICAgICBjb25zdCBhYnMgPSByZXNvbHZlKHJvb3REaXIsIHJlbC5yZXBsYWNlKC9eKFxcLlxcLlxcLykrLywgXCJcIikpO1xuICAgICAgICAgIHJldHVybiByZWxhdGl2ZShkaXN0QXNzZXRzRGlyLCBhYnMpLnJlcGxhY2VBbGwoXCJcXFxcXCIsIFwiL1wiKTtcbiAgICAgICAgfSxcbiAgICAgIH0sXG4gICAgfSxcbiAgfSxcbiAgYnVpbGQ6IHtcbiAgICAvLyBSZWxhdGl2ZSB0byByb290IChhcHBzL3dlYi8pOiB0aGUgZGV2IHNlcnZlcidzIGRlcGVuZGVuY3kgc2NhbiBza2lwcyB0aGVcbiAgICAvLyBvdXRwdXQgZm9sZGVyIGJ5IHRoaXMgbmFtZSwgd2hpY2ggYW4gYWJzb2x1dGUgcGF0aCB3b3VsZG4ndCBtYXRjaC5cbiAgICBvdXREaXI6IFwiZGlzdFwiLFxuICAgIGVtcHR5T3V0RGlyOiB0cnVlLFxuICAgIHNvdXJjZW1hcDogdHJ1ZSxcbiAgICBhc3NldHNJbmxpbmVMaW1pdDogMCxcbiAgICB0YXJnZXQ6IFwiZXMyMDI2XCIsXG4gICAgLy8gVml0ZSdzIENTUyBtaW5pZmllciBuYW1lcyBubyBFUyB5ZWFyIGFmdGVyIDIwMjUgYW5kIHdvdWxkIHRha2VcbiAgICAvLyBidWlsZC50YXJnZXQ7IFwiZXNuZXh0XCIga2VlcHMgdGhlIENTUyBhcyB3cml0dGVuLlxuICAgIGNzc1RhcmdldDogXCJlc25leHRcIixcbiAgICAvLyBOYXRpdmUgbW9kdWxlcHJlbG9hZCBhdCBidWlsZC50YXJnZXQuIFNraXBzIHRoZSBlbnRyeSBwb2x5ZmlsbDtcbiAgICAvLyB0aGUgZHluYW1pYy1pbXBvcnQgaGVscGVyIGNoZWNrcyBzdXBwb3J0IGF0IHJ1bnRpbWUgaW5zdGVhZC5cbiAgICBtb2R1bGVQcmVsb2FkOiB7IHBvbHlmaWxsOiBmYWxzZSB9LFxuICAgIC8vIEd6aXAgb2YgdGhlIHRocmVlIGFuZCBlbmdpbmUgY2h1bmtzIGRvbWluYXRlcyB0aGUgYnVpbGQuXG4gICAgcmVwb3J0Q29tcHJlc3NlZFNpemU6IGZhbHNlLFxuICAgIGNodW5rU2l6ZVdhcm5pbmdMaW1pdDogMjAwMCxcbiAgICByb2xsZG93bk9wdGlvbnM6IHtcbiAgICAgIG91dHB1dDoge1xuICAgICAgICBjb2RlU3BsaXR0aW5nOiB7XG4gICAgICAgICAgZ3JvdXBzOiBbXG4gICAgICAgICAgICB7XG4gICAgICAgICAgICAgIG5hbWU6IFwidGhyZWVcIixcbiAgICAgICAgICAgICAgdGVzdDogL25vZGVfbW9kdWxlc1xcL3RocmVlXFwvLyxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgXSxcbiAgICAgICAgfSxcbiAgICAgIH0sXG4gICAgfSxcbiAgfSxcbiAgc2VydmVyOiB7XG4gICAgaG9zdDogXCIxMjcuMC4wLjFcIixcbiAgICBwb3J0OiA1MTczLFxuICAgIC8vIFNldHRpbmcgYWxsb3cgZGlzYWJsZXMgdGhlIHdvcmtzcGFjZSBzZWFyY2guIGRlbm8uanNvbidzIHdvcmtzcGFjZVxuICAgIC8vIGZpZWxkIHdvdWxkIGFsbG93IHRoaXMgcmVwbyBmcm9tIHJvb3Qgd2ViLzsgbmFtZSBpdCBoZXJlLlxuICAgIGZzOiB7IGFsbG93OiBbcm9vdERpcl0gfSxcbiAgICAvLyBSZWxhdGl2ZSB0byByb290IChhcHBzL3dlYi8pLiBUaGUgaW50cm8gZW50cnkgb25seTogZW5naW5lX3N0YXJ0IGlzIHRoZVxuICAgIC8vIHJlc3Qgb2YgdGhlIGdyYXBoLlxuICAgIHdhcm11cDoge1xuICAgICAgY2xpZW50RmlsZXM6IFtcIi4vc3JjL21haW4udHNcIl0sXG4gICAgfSxcbiAgfSxcbn0pO1xuIl0sIm1hcHBpbmdzIjoiOzs7Ozs7OztBQVNBLE1BQU0sNEJBQVksSUFBSSxPQUNwQixxSkFFQSxHQUNGOzs7Ozs7QUFjQSxTQUFnQixpQkFBaUIsTUFBNkI7Q0FDNUQsSUFBSSxTQUFTLDJCQUFpQyxPQUFPO0NBQ3JELElBQ0UsS0FBSyxXQUFXLFNBQVMsTUFBTSxTQUMvQixLQUFLLFNBQVMsbUJBQXlCLE1BQU0sT0FFN0MsT0FBTztDQUVULE9BQU8sS0FBSyxNQUFNLEdBQWtCLEdBQTJCO0FBQ2pFOztBQUdBLFNBQWdCLHdCQUF3QixTQUEwQjtDQUNoRSxPQUFPLFVBQVUsS0FBSyxPQUFPO0FBQy9COzs7Ozs7QUFPQSxTQUFnQixlQUFlLFVBQWlDO0NBQzlELElBQUk7Q0FDSixJQUFJO0VBQ0YsT0FBTyxtQkFBbUIsUUFBUTtDQUNwQyxRQUFRO0VBQ04sT0FBTztDQUNUO0NBQ0EsSUFBSSxTQUFTLEtBQUssT0FBTztDQUN6QixJQUFJLEtBQUssV0FBVyxHQUFHLE1BQU0sT0FBTyxPQUFPO0NBQzNDLE1BQU0sUUFBUSxLQUFLLE1BQU0sQ0FBQyxDQUFDLENBQUMsTUFBTSxHQUFHO0NBQ3JDLEtBQUssTUFBTSxRQUFRLE9BQ2pCLElBQUksU0FBUyxNQUFNLEtBQUssV0FBVyxHQUFHLEtBQUssVUFBVSxLQUFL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QU0sWUFBWTtDQUNoQixNQUFNO0NBQ04sT0FBTztFQUFDO0dBQUM7R0FBSTtHQUFJO0VBQUc7RUFBRztHQUFDO0dBQUc7R0FBRztFQUFDO0VBQUc7R0FBQztHQUFHO0dBQUc7RUFBQztFQUFHO0dBQUM7R0FBRztHQUFHO0VBQUU7Q0FBQztBQUN6RDtBQUNBLE1BQU0sWUFBWTtDQUNoQixNQUFNO0NBQ04sT0FBTztFQUFDO0dBQUM7R0FBSTtHQUFLO0VBQUU7RUFBRztHQUFDO0dBQUk7R0FBRztFQUFDO0VBQUc7R0FBQztHQUFHO0dBQUk7RUFBQztFQUFHO0dBQUM7R0FBRztHQUFHO0VBQUU7Q0FBQztBQUMzRDtBQUNBLE1BQU0sWUFBWTtDQUNoQixNQUFNO0NBQ04sT0FBTztFQUFDO0dBQUM7R0FBSTtHQUFJO0VBQUM7RUFBRztHQUFDO0dBQUc7R0FBRztFQUFDO0VBQUc7R0FBQztHQUFHO0dBQUc7RUFBQztFQUFHO0dBQUM7R0FBRztHQUFHO0VBQUU7Q0FBQztBQUN2RDtBQUNBLE1BQU0sWUFBWTtDQUNoQixNQUFNO0NBQ04sT0FBTztFQUFDO0dBQUM7R0FBSTtHQUFLO0VBQUM7RUFBRztHQUFDO0dBQUc7R0FBRztFQUFDO0VBQUc7R0FBQztHQUFHO0dBQUc7RUFBQztFQUFHO0dBQUM7R0FBRztHQUFHO0VBQUU7Q0FBQztBQUN4RDtBQUNBLE1BQU0sV0FBVztDQUNmLE1BQU07Q0FDTixPQUFPO0VBQUM7R0FBQztHQUFJO0dBQUk7RUFBRTtFQUFHO0dBQUM7R0FBSTtHQUFHO0VBQUM7RUFBRztHQUFDO0dBQUc7R0FBSTtFQUFDO0VBQUc7R0FBQztHQUFHO0dBQUc7RUFBRTtDQUFDO0FBQzFEO0FBQ0EsTUFBTSxjQUFjO0NBQ2xCLE1BQU07Q0FDTixPQUFPO0VBQUM7R0FBQztHQUFHO0dBQUk7RUFBRTtFQUFHO0dBQUM7R0FBRztHQUFHO0VBQUM7RUFBRztHQUFDO0dBQUc7R0FBSTtFQUFDO0VBQUc7R0FBQztHQUFHO0dBQUc7RUFBQztDQUFDO0FBQ3ZEO0FBR0EsTUFBTSxlQUFlO0NBQUUsR0FBRztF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V0FBVztFQUNiLENBQUM7Q0FDSCxDQUFDO0FBQ0gsQ0FBQztBQzlLZ0IsSUFBSSxZQUFhO0NBQ2pDO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQ3hEO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQ3hEO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQ3hEO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQ3hEO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQ3hEO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQ3hEO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FDeEQ7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NBQVE7Q0FBUTtDQUN4RDtDQUFRO0NBQVE7Q0FBUTtDQUFRO0NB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

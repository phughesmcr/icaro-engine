// deno task base-render <folder>: renders the base's 2D art to PNG files in
// <folder>, through the base's palette, so a person can look at it, and its
// sounds to WAV files, so a person can play them (afplay <folder>/*.wav; named
// by their path in the pak: misc_menu1.wav): conchars
// (x4), conback (x3), the console pics (pics.png), the menu, screen and
// intermission pics (menus.png), the status bars, numbers, icons and faces
// (hud-*.png, faces.png), the six help pages (help0.png-help5.png, x2), the
// maps' two textures with their mips (maptex.png, x3) and a top-down sketch of
// each map (map-<name>.png, one pixel to two units, north up), and the player
// model's skin (player-skin.png, x4) and its two frames seen from the front,
// the side and the back (player-views.png, x3).
// Transparent pixels show as a dark blue. The files are for looking at and
// listening to, never committed.

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Base_ReadSources } from "./sources.js";
import { Gfx_Build } from "./gfx.js";
import { WEAPON_NAMES } from "./icons.js";
import { Png_Encode, Png_Expand } from "./png.js";
import { BASE_MAP_NAMES, Map_Describe } from "./map.js";
import { Maptex_Floor, Maptex_Wall } from "./maptex.js";
import { Mdl_Parse, Mdl_Render } from "./mdlview.js";
import { PlayerMdl_Build } from "./player_mdl.js";
import { Room_Sketch } from "./room.js";
import { Sound_Build } from "./sound.js";

const BG = [24, 24, 40];

/** Reads a qpic lump: { width, height, data } */
function qpic(lump) {
  const view = new DataView(lump.buffer, lump.byteOffset, lump.byteLength);
  return {
    width: view.getInt32(0, true),
    height: view.getInt32(4, true),
    data: lump.subarray(8),
  };
}

/** The qpic lumps of a WAD, by name */
function wadPics(wad) {
  const view = new DataView(wad.buffer, wad.byteOffset, wad.byteLength);
  const count = view.getInt32(4, true);
  const dir = view.getInt32(8, true);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const e = dir + i * 32;
    if (wad[e + 12] !== 66) continue;
    let name = "";
    for (let j = 0; j < 16 && wad[e + 16 + j] !== 0; j++) {
      name += String.fromCharCode(wad[e + 16 + j]);
    }
    const pos = view.getInt32(e, true);
    out.set(name, qpic(wad.subarray(pos, pos + view.getInt32(e + 8, true))));
  }
  return out;
}

/**
 * Lays pictures out left to right in rows at most maxWidth wide, each scaled,
 * and returns the PNG's bytes.
 */
async function sheet(pics, scale, maxWidth, palette) {
  const gap = 4;
  const rows = [];
  let row = [];
  let rowWidth = gap;
  for (const p of pics) {
    const w = p.width * scale + gap;
    if (row.length > 0 && rowWidth + w > maxWidth) {
      rows.push(row);
      row = [];
      rowWidth = gap;
    }
    row.push(p);
    rowWidth += w;
  }
  if (row.length > 0) rows.push(row);

  const width = Math.max(
    ...rows.map((r) => r.reduce((n, p) => n + p.width * scale + gap, gap)),
  );
  const rowHeights = rows.map((r) =>
    Math.max(...r.map((p) => p.height)) * scale + gap
  );
  const height = rowHeights.reduce((n, h) => n + h, gap);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set(BG, i * 3);
  let y0 = gap;
  for (let r = 0; r < rows.length; r++) {
    let x0 = gap;
    for (const p of rows[r]) {
      const part = Png_Expand(
        p.width,
        p.height,
        p.data,
        palette,
        scale,
        255,
        BG,
      );
      for (let y = 0; y < p.height * scale; y++) {
        rgb.set(
          part.subarray(y * p.width * scale * 3, (y + 1) * p.width * scale * 3),
          ((y0 + y) * width + x0) * 3,
        );
      }
      x0 += p.width * scale + gap;
    }
    y0 += rowHeights[r];
  }
  return await Png_Encode(width, height, rgb);
}

/**
 * Renders the art of the sources (a Map as Base_ReadSources makes) and returns
 * { "<file>.png": bytes }.
 */
export async function Render_Art(sources) {
  const palette = sources.get("gfx/palette.lmp");
  const gfx = Gfx_Build(
    new TextDecoder().decode(sources.get("fonts/small.glyphs")),
    palette,
  );
  const out = {};

  out["conchars.png"] = await Png_Encode(
    512,
    512,
    Png_Expand(128, 128, gfx.conchars, palette, 4, 0, BG),
  );

  const conback = qpic(gfx.lmps.find((l) => l.name === "gfx/conback.lmp").data);
  out["conback.png"] = await Png_Encode(
    conback.width * 3,
    conback.height * 3,
    Png_Expand(conback.width, conback.height, conback.data, palette, 3, -1, BG),
  );

  const lumps = wadPics(gfx.wad);
  const get = (name) => {
    const pic = lumps.get(name);
    if (pic === undefined) throw new Error("no lump " + name);
    return pic;
  };
  const getAll = (names) => names.map(get);

  out["pics.png"] = await sheet(
    getAll(["backtile", "disc", "net", "turtle"]),
    4,
    800,
    palette,
  );

  const loose = gfx.lmps.filter((l) =>
    l.name !== "gfx/conback.lmp" && /^gfx\/help\d\.lmp$/.test(l.name) === false
  ).map((l) => qpic(l.data));
  out["menus.png"] = await sheet(loose, 2, 1000, palette);

  out["hud-bars.png"] = await sheet(
    getAll(["sbar", "ibar", "scorebar"]),
    3,
    980,
    palette,
  );

  const digits = [];
  for (const prefix of ["num_", "anum_"]) {
    for (let d = 0; d < 10; d++) digits.push(prefix + d);
    digits.push(prefix + "minus", prefix + "colon", prefix + "slash");
  }
  out["hud-numbers.png"] = await sheet(getAll(digits), 4, 1100, palette);

  const icons = [];
  for (
    const prefix of ["inv", "inv2", "inva1", "inva2", "inva3", "inva4", "inva5"]
  ) {
    for (const w of WEAPON_NAMES) icons.push(prefix + "_" + w);
  }
  icons.push(
    "sb_shells",
    "sb_nails",
    "sb_rocket",
    "sb_cells",
    "sb_armor1",
    "sb_armor2",
    "sb_armor3",
    "sb_key1",
    "sb_key2",
    "sb_invis",
    "sb_invuln",
    "sb_suit",
    "sb_quad",
    "sb_sigil1",
    "sb_sigil2",
    "sb_sigil3",
    "sb_sigil4",
  );
  out["hud-icons.png"] = await sheet(getAll(icons), 4, 1100, palette);

  const faces = [];
  for (let n = 1; n <= 5; n++) faces.push("face" + n);
  for (let n = 1; n <= 5; n++) faces.push("face_p" + n);
  faces.push("face_invis", "face_invul2", "face_inv2", "face_quad");
  out["faces.png"] = await sheet(getAll(faces), 8, 1000, palette);

  for (const l of gfx.lmps) {
    const m = /^gfx\/help(\d)\.lmp$/.exec(l.name);
    if (m === null) continue;
    const page = qpic(l.data);
    out["help" + m[1] + ".png"] = await Png_Encode(
      page.width * 2,
      page.height * 2,
      Png_Expand(page.width, page.height, page.data, palette, 2, -1, BG),
    );
  }

  return out;
}

/**
 * The base's sounds as they are in the pak, and { "<dir>_<name>.wav": bytes }:
 * sound/misc/menu1.wav is misc_menu1.wav, so one folder holds them all and
 * plays with afplay.
 */
export function Render_Sounds(sources) {
  const out = {};
  for (const wav of Sound_Build(sources)) {
    out[wav.name.slice("sound/".length).replace("/", "_")] = wav.data;
  }
  return out;
}

/**
 * The maps' textures (every mip, floor then wall, in maptex.png) and a
 * top-down sketch of each room (map-<name>.png), as { "<file>.png": bytes }.
 */
export async function Render_Maps(sources) {
  const palette = sources.get("gfx/palette.lmp");
  const out = {};
  const mips = [];
  for (const tex of [Maptex_Floor(), Maptex_Wall()]) {
    for (const m of tex.mips) mips.push(m);
  }
  out["maptex.png"] = await sheet(mips, 3, 800, palette);
  for (const bsp of BASE_MAP_NAMES) {
    const sketch = Room_Sketch(Map_Describe(sources, bsp));
    const name = bsp.slice("maps/".length, -".bsp".length);
    out["map-" + name + ".png"] = await sheet([sketch], 1, 2000, palette);
  }
  return out;
}

/**
 * The player model's skin (x4) and a sheet of its frames, each from the
 * front, the side and the back (x3), as { "<file>.png": bytes }.
 */
export async function Render_Model(sources) {
  const palette = sources.get("gfx/palette.lmp");
  const mdl = Mdl_Parse(PlayerMdl_Build());
  const out = {};
  out["player-skin.png"] = await Png_Encode(
    mdl.skinwidth * 4,
    mdl.skinheight * 4,
    Png_Expand(mdl.skinwidth, mdl.skinheight, mdl.skin, palette, 4, -1, BG),
  );

  const views = [];
  for (let f = 0; f < mdl.frames.length; f++) {
    for (const dir of ["front", "side", "back"]) views.push([f, dir]);
  }
  const W = 96;
  const H = 96;
  const pixels = new Uint8Array(W * views.length * H).fill(255);
  views.forEach(([f, dir], i) => {
    const r = Mdl_Render(mdl, f, dir, 2, [W, H]);
    for (let y = 0; y < H; y++) {
      pixels.set(
        r.pixels.subarray(y * W, (y + 1) * W),
        y * W * views.length + i * W,
      );
    }
  });
  out["player-views.png"] = await Png_Encode(
    W * views.length * 3,
    H * 3,
    Png_Expand(W * views.length, H, pixels, palette, 3, 255, BG),
  );
  return out;
}

if (import.meta.main) {
  const dir = Deno.args[0];
  if (dir === undefined) {
    console.error("usage: deno task base-render <folder>");
    Deno.exit(2);
  }
  const sources = Base_ReadSources(
    fileURLToPath(new URL("../../base", import.meta.url)),
  );
  mkdirSync(dir, { recursive: true });
  const files = {
    ...(await Render_Art(sources)),
    ...(await Render_Maps(sources)),
    ...(await Render_Model(sources)),
    ...Render_Sounds(sources),
  };
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(dir + "/" + name, bytes);
    console.log("Wrote " + dir + "/" + name + " (" + bytes.length + " bytes)");
  }
}

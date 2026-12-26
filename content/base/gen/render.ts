// deno task base-render <folder>: renders the base's 2D art to PNG files in
// <folder>, through the base's palette, so a person can look at it, and its
// sounds to WAV files, so a person can play them (afplay <folder>/*.wav; named
// by their path in the pak: misc_menu1.wav): conchars
// (x4), conback (x3), the console pics (pics.png), the menu, screen and
// intermission pics (menus.png), the status bars, numbers, icons and faces
// (hud-*.png, faces.png), the six help pages (help0.png-help5.png, x2), the
// map textures with their mips (maptex.png, x3) and a top-down sketch of
// each map (map-<name>.png, one pixel to two units, north up), and the player
// model's skin (player-skin.png, x4) and its two frames seen from the front,
// the side and the back (player-views.png, x3).
// Transparent pixels show as a dark blue. The files are for looking at and
// listening to, never committed.

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Base_ReadSources, type Sources } from "./sources.ts";
import { Gfx_Build } from "./gfx.ts";
import { WAD_TYP_QPIC } from "../../../tools/formats/wad.ts";
import { Png_Encode, Png_Expand } from "../../../tools/formats/png.ts";
import { Source_Get } from "./lump.ts";
import { BASE_ROOM_NAMES, Map_Describe } from "./map.ts";
import { Maptex_All } from "./maptex.ts";
import { Mdl_Parse, Mdl_Render, type MdlSide } from "./mdlview.ts";
import { PlayerMdl_Build } from "./player_mdl.ts";
import { Room_Sketch } from "./room.ts";
import { Sound_Build } from "./sound.ts";

/** A picture in palette indices */
interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The files a render makes, by name */
type RenderedFiles = Record<string, Uint8Array>;

const BG: readonly [number, number, number] = [24, 24, 40];

/** Reads a qpic lump */
function qpic(lump: Uint8Array): Picture {
  const view = new DataView(lump.buffer, lump.byteOffset, lump.byteLength);
  return {
    width: view.getInt32(0, true),
    height: view.getInt32(4, true),
    data: lump.subarray(8),
  };
}

/**
 * Lays pictures out left to right in rows at most maxWidth wide, each scaled,
 * and returns the PNG's bytes.
 */
async function sheet(
  pics: readonly Picture[],
  scale: number,
  maxWidth: number,
  palette: Uint8Array,
): Promise<Uint8Array> {
  const gap = 4;
  const rows: Picture[][] = [];
  let row: Picture[] = [];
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
 * Renders the art of the sources (what Base_ReadSources returns) as
 * "<file>.png".
 */
export async function Render_Art(sources: Sources): Promise<RenderedFiles> {
  const palette = Source_Get(sources, "gfx/palette.lmp");
  const gfx = Gfx_Build(
    new TextDecoder().decode(Source_Get(sources, "fonts/small.glyphs")),
    palette,
  );
  const out: RenderedFiles = {};

  out["conchars.png"] = await Png_Encode(
    512,
    512,
    Png_Expand(128, 128, gfx.conchars, palette, 4, 0, BG),
  );

  const conbackLump = gfx.lmps.find((l) => l.name === "gfx/conback.lmp");
  if (conbackLump === undefined) throw new Error("no lump gfx/conback.lmp");
  const conback = qpic(conbackLump.data);
  out["conback.png"] = await Png_Encode(
    conback.width * 3,
    conback.height * 3,
    Png_Expand(conback.width, conback.height, conback.data, palette, 3, -1, BG),
  );

  // gfx.wad's qpics by name; every one lands on a sheet
  const rest = new Map(
    gfx.wadLumps.filter((l) => l.type === WAD_TYP_QPIC)
      .map((l) => [l.name, qpic(l.data)]),
  );
  /** The pictures whose names match, in the WAD's order, taken off rest */
  const take = (pattern: RegExp): Picture[] => {
    const found = [...rest].filter(([name]) => pattern.test(name));
    if (found.length === 0) throw new Error("no lump " + pattern);
    return found.map(([name, pic]) => {
      rest.delete(name);
      return pic;
    });
  };
  const bars = take(/^(sbar|ibar|scorebar)$/);
  const digits = take(/^a?num_/);
  const icons = take(/^(inva?\d?|sb)_/);
  const faces = take(/^face/);
  const others = [...rest.values()];

  out["pics.png"] = await sheet(others, 4, 800, palette);

  const loose = gfx.lmps.filter((l) =>
    l.name !== "gfx/conback.lmp" && /^gfx\/help\d\.lmp$/.test(l.name) === false
  ).map((l) => qpic(l.data));
  out["menus.png"] = await sheet(loose, 2, 1000, palette);

  out["hud-bars.png"] = await sheet(bars, 3, 980, palette);
  out["hud-numbers.png"] = await sheet(digits, 4, 1100, palette);
  out["hud-icons.png"] = await sheet(icons, 4, 1100, palette);
  out["faces.png"] = await sheet(faces, 8, 1000, palette);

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
 * The base's sounds as they are in the pak, as "<dir>_<name>.wav":
 * sound/misc/menu1.wav is misc_menu1.wav, so one folder holds them all and
 * plays with afplay.
 */
export function Render_Sounds(sources: Sources): RenderedFiles {
  const out: RenderedFiles = {};
  for (const wav of Sound_Build(sources)) {
    out[wav.name.slice("sound/".length).replace("/", "_")] = wav.data;
  }
  return out;
}

/**
 * The map textures (every mip, in maptex.png) and a top-down sketch of each
 * room (map-<name>.png).
 */
export async function Render_Maps(sources: Sources): Promise<RenderedFiles> {
  const palette = Source_Get(sources, "gfx/palette.lmp");
  const out: RenderedFiles = {};
  const mips: Picture[] = [];
  for (const tex of Maptex_All()) {
    for (const m of tex.mips) mips.push(m);
  }
  out["maptex.png"] = await sheet(mips, 3, 800, palette);
  for (const bsp of BASE_ROOM_NAMES) {
    const sketch = Room_Sketch(Map_Describe(sources, bsp));
    const name = bsp.slice("maps/".length, -".bsp".length);
    out["map-" + name + ".png"] = await sheet([sketch], 1, 2000, palette);
  }
  return out;
}

/**
 * The player model's skin (x4) and a sheet of its frames, each from the
 * front, the side and the back (x3).
 */
export async function Render_Model(sources: Sources): Promise<RenderedFiles> {
  const palette = Source_Get(sources, "gfx/palette.lmp");
  const mdl = Mdl_Parse(PlayerMdl_Build());
  const out: RenderedFiles = {};
  out["player-skin.png"] = await Png_Encode(
    mdl.skinwidth * 4,
    mdl.skinheight * 4,
    Png_Expand(mdl.skinwidth, mdl.skinheight, mdl.skin, palette, 4, -1, BG),
  );

  const views: [frame: number, dir: MdlSide][] = [];
  const sides: readonly MdlSide[] = ["front", "side", "back"];
  for (let f = 0; f < mdl.frames.length; f++) {
    for (const dir of sides) views.push([f, dir]);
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
    fileURLToPath(new URL("../", import.meta.url)),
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

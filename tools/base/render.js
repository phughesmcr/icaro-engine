// deno task base-render <folder>: renders the base's 2D art to PNG files in
// <folder>, through the base's palette, so a person can look at it: conchars
// (x4), conback (x3) and the gfx.wad pics (x8, on one sheet). Transparent
// pixels show as a dark blue. The PNGs are for looking at, never committed.

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Base_ReadSources } from "./sources.js";
import { Gfx_Build } from "./gfx.js";
import { Png_Encode, Png_Expand } from "./png.js";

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

/**
 * Renders the art of the sources (a Map as Base_ReadSources makes) and returns
 * { "conchars.png": bytes, "conback.png": bytes, "pics.png": bytes }.
 */
export async function Render_Art(sources) {
  const palette = sources.get("gfx/palette.lmp");
  const gfx = Gfx_Build(
    new TextDecoder().decode(sources.get("fonts/small.glyphs")),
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

  // the wad's small pics side by side, 8x
  const pics = ["backtile", "disc", "net", "turtle"].map((name) => {
    const view = new DataView(gfx.wad.buffer);
    const count = view.getInt32(4, true);
    const dir = view.getInt32(8, true);
    for (let i = 0; i < count; i++) {
      const e = dir + i * 32;
      let n = "";
      for (let j = 0; j < 16 && gfx.wad[e + 16 + j] !== 0; j++) {
        n += String.fromCharCode(gfx.wad[e + 16 + j]);
      }
      if (n === name) {
        return qpic(
          gfx.wad.subarray(
            view.getInt32(e, true),
            view.getInt32(e, true) + view.getInt32(e + 8, true),
          ),
        );
      }
    }
    throw new Error("no lump " + name);
  });
  const scale = 4;
  const gap = 4;
  const w = pics.reduce((n, p) => n + p.width * scale + gap, gap);
  const h = Math.max(...pics.map((p) => p.height)) * scale + gap * 2;
  const sheet = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) sheet.set(BG, i * 3);
  let x0 = gap;
  for (const p of pics) {
    const rgb = Png_Expand(p.width, p.height, p.data, palette, scale, 255, BG);
    for (let y = 0; y < p.height * scale; y++) {
      sheet.set(
        rgb.subarray(y * p.width * scale * 3, (y + 1) * p.width * scale * 3),
        ((y + gap) * w + x0) * 3,
      );
    }
    x0 += p.width * scale + gap;
  }
  out["pics.png"] = await Png_Encode(w, h, sheet);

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
  const files = await Render_Art(sources);
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(dir + "/" + name, bytes);
    console.log("Wrote " + dir + "/" + name + " (" + bytes.length + " bytes)");
  }
}

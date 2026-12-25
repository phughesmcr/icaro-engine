// The setup the CSQC drawing tests share (text.ts, pics.ts, primitives.ts and
// canvas.ts, after Ironwail's gl_draw.c and pr_cmds.c): Icaro's base mounted,
// gfx.wad loaded, a test palette and drawInit; and readers of the 2D command
// list the functions append to.

import type {
  D2DImage,
  D2DTexture,
} from "../../src/platform/ports/draw2d_port.ts";
import { assertExists } from "./assert.ts";
import { stubGlobal } from "./stub_global.ts";
import { TD_MountBase } from "./test_data.ts";

await import("../../src/render/world_surfaces.ts");

const { drawBeginFrame, drawGetUIScale, drawSetExternals } = await import(
  "../../src/ui/canvas.ts"
);
const { drawCharacter } = await import("../../src/ui/text.ts");
const { drawInit } = await import("../../src/ui/draw_init.ts");
const {
  D2D_B_COUNT,
  D2D_B_START,
  D2D_B_TEX,
  D2D_BATCH_INTS,
  d2dGetTexture,
  d2dList,
} = await import("../../src/ui/draw2d.ts");
const pak = await import("../../src/fs/game_files.ts");
const wad = await import("../../src/fs/wad.ts");
const { vidSetPalette, d8to24table } = await import(
  "../../src/platform/vid_state.ts"
);

stubGlobal("window", { devicePixelRatio: 1 }); // canvas.ts sizes the UI from it

await TD_MountBase();
const gfxWad = pak.comFindFile("gfx.wad");
assertExists(gfxWad);
wad.wLoadWadFile(gfxWad.data.slice().buffer);

const palette = new Uint8Array(768);
for (let i = 0; i < 768; i++) palette[i] = i % 251;
vidSetPalette(palette);
drawSetExternals({ d8to24table });

drawInit();

export const round = (v: number) => Math.round(v * 1000) / 1000;

/** A quad of the 2D command list */
export interface DrawnQuad {
  /** x, y, width and height in virtual pixels */
  box: number[];
  /** its source rectangle, in texels of the page */
  texels: number[];
  /** the colour of the first vertex */
  rgba: number[];
  page: D2DTexture;
}

/** The page a quad of the list is drawn from */
export function pageOf(q: number): D2DTexture {
  for (let b = 0; b < d2dList.batchCount; b++) {
    const o = b * D2D_BATCH_INTS;
    const start = d2dList.batches[o + D2D_B_START];
    if (q >= start && q < start + d2dList.batches[o + D2D_B_COUNT]) {
      const page = d2dGetTexture(d2dList.batches[o + D2D_B_TEX]);
      assertExists(page, "quad " + q + " is on a released page");
      return page;
    }
  }
  throw new Error("quad " + q + " is in no batch");
}

/** The quads the list holds */
export function listed(): DrawnQuad[] {
  const scale = drawGetUIScale();
  const { pos, uv, color } = d2dList;
  const out: DrawnQuad[] = [];
  for (let q = 0; q < d2dList.quads; q++) {
    const page = pageOf(q);
    out.push({
      box: [
        pos[q * 8] / scale,
        pos[q * 8 + 1] / scale,
        (pos[q * 8 + 4] - pos[q * 8]) / scale,
        (pos[q * 8 + 5] - pos[q * 8 + 1]) / scale,
      ].map(round),
      texels: [
        uv[q * 8] * page.width,
        uv[q * 8 + 1] * page.height,
        (uv[q * 8 + 4] - uv[q * 8]) * page.width,
        (uv[q * 8 + 5] - uv[q * 8 + 1]) * page.height,
      ].map(round),
      rgba: Array.from(color.subarray(q * 16, q * 16 + 4)),
      page,
    });
  }
  return out;
}

/** What the list holds after fn drew a frame */
export function drawn(fn: () => void): DrawnQuad[] {
  drawBeginFrame();
  fn();
  return listed();
}

/** A quad's source rectangle in the picture's own texels */
export function within(quad: DrawnQuad, image: D2DImage): number[] {
  const [x, y, w, h] = quad.texels;
  return [round(x - image.x), round(y - image.y), w, h];
}

/** A picture's RGBA bytes, row by row */
export function pixelsOf(image: D2DImage): number[] {
  const out: number[] = [];
  const page = image.tex;
  for (let y = 0; y < image.height; y++) {
    const from = ((image.y + y) * page.width + image.x) * 4;
    out.push(...page.pixels.subarray(from, from + image.width * 4));
  }
  return out;
}

// The charset is in a page too: its origin is found from the glyph 'A', which
// sits at column 1, row 4 of the 16 x 16 grid
export const charsetAt = (() => {
  const [x, y] = drawn(() => drawCharacter(0, 0, 65))[0].texels;
  return [x - 8, y - 32];
})();

/** A glyph's source rectangle in the charset's grid, from a quad's */
export function glyphOf(quad: DrawnQuad): number[] {
  return [
    round(quad.texels[0] - charsetAt[0]),
    round(quad.texels[1] - charsetAt[1]),
  ];
}

/** A .lmp of w x h in the loose files */
export function addPic(name: string, w: number, h: number): void {
  const data = new Uint8Array(8 + w * h);
  const view = new DataView(data.buffer);
  view.setInt32(0, w, true);
  view.setInt32(4, h, true);
  pak.comAddVirtualFile(name, data);
}

export const white = [1, 1, 1];
export const red = [1, 0, 0];

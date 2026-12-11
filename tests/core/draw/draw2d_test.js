// draw2d.ts: the 2D command list and its atlas.

import { assertEqual } from "../../support/assert.js";
import {
  D2D_B_CH,
  D2D_B_CLIP,
  D2D_B_COUNT,
  D2D_B_CW,
  D2D_B_CX,
  D2D_B_CY,
  D2D_B_START,
  D2D_B_TEX,
  D2D_BATCH_INTS,
  D2D_MAX_QUADS,
  D2D_WHITE,
  d2dBeginFrame,
  d2dCreateImage,
  d2dDrawImage,
  d2dFillRect,
  d2dGetTexture,
  d2dList,
  d2dReleased,
  d2dReleaseImage,
  d2dResetClip,
  d2dRGBA,
  d2dSetAlpha,
  d2dSetClip,
  d2dSetScale,
  d2dWriteImage,
} from "../../../src/core/draw/draw2d.ts";

function batch(n) {
  const o = n * D2D_BATCH_INTS;
  const b = d2dList.batches;
  return {
    tex: b[o + D2D_B_TEX],
    clip: b[o + D2D_B_CLIP],
    rect: [b[o + D2D_B_CX], b[o + D2D_B_CY], b[o + D2D_B_CW], b[o + D2D_B_CH]],
    start: b[o + D2D_B_START],
    count: b[o + D2D_B_COUNT],
  };
}

function quadPos(q) {
  return Array.from(d2dList.pos.subarray(q * 8, q * 8 + 8));
}

Deno.test("small images share an atlas page and big ones get their own", () => {
  const a = d2dCreateImage(8, 8);
  const b = d2dCreateImage(24, 16);
  const big = d2dCreateImage(320, 200);
  assertEqual(a.tex, b.tex, "atlas page shared");
  assertEqual(a.tex.atlas, true, "atlas");
  assertEqual(big.tex.atlas, false, "own page");
  assertEqual(big.tex.width, 320, "own page width");
  // no two rectangles of a page overlap, and none touches the white texel
  const overlap = a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height;
  assertEqual(overlap, false, "rectangles apart");
  assertEqual(a.y >= 2 || a.x >= 2, true, "clear of the white texel");
});

Deno.test("an atlas page starts with a white texel and writing a picture raises the version", () => {
  const img = d2dCreateImage(2, 2);
  const px = img.tex.pixels;
  assertEqual(Array.from(px.subarray(0, 4)).join(), "255,255,255,255", "white");
  const v = img.tex.version;
  d2dWriteImage(img, new Uint8Array(16).fill(9));
  assertEqual(img.tex.version, v + 1, "version");
  const o = (img.y * img.tex.width + img.x) * 4;
  assertEqual(px[o], 9, "texels written");
  assertEqual(px[o + img.tex.width * 4], 9, "second row written");
});

Deno.test("quads batch while page and clip stay, and fills ride along on an atlas page", () => {
  const a = d2dCreateImage(8, 8);
  const big = d2dCreateImage(300, 10);
  d2dBeginFrame(640, 480);
  d2dDrawImage(a, 0, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  d2dFillRect(10, 10, 4, 4, d2dRGBA(255, 0, 0, 255));
  d2dDrawImage(a, 0, 0, 8, 8, 20, 0, 8, 8, D2D_WHITE);
  assertEqual(d2dList.quads, 3, "quads");
  assertEqual(d2dList.batchCount, 1, "one batch");
  assertEqual(batch(0).count, 3, "count");

  d2dDrawImage(big, 0, 0, 300, 10, 0, 20, 300, 10, D2D_WHITE);
  d2dFillRect(0, 0, 1, 1, D2D_WHITE); // back to an atlas page
  assertEqual(d2dList.batchCount, 3, "pages split the batch");
  assertEqual(batch(1).tex, big.tex.id, "big page");
  assertEqual(batch(2).tex, a.tex.id, "fill on the atlas");
  assertEqual(batch(2).start, 4, "start");
});

Deno.test("a fill after a big picture uses the first atlas page's white texel", () => {
  const big = d2dCreateImage(300, 10);
  d2dBeginFrame(640, 480);
  d2dFillRect(0, 0, 4, 4, d2dRGBA(1, 2, 3, 255));
  const page = d2dGetTexture(batch(0).tex);
  assertEqual(page.atlas, true, "atlas page");
  const u = d2dList.uv[0];
  assertEqual(u, 1 / page.width, "centre of the white block");
  assertEqual(big.tex.atlas, false, "sanity");
});

Deno.test("scale and alpha are baked in when a quad is appended", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(640, 480);
  d2dSetScale(3);
  d2dSetAlpha(0.5);
  d2dDrawImage(a, 0, 0, 8, 8, 10, 20, 8, 8, D2D_WHITE);
  assertEqual(quadPos(0).join(), "30,60,54,60,54,84,30,84", "positions");
  // alpha byte: round( 255 * 0.5 )
  assertEqual(d2dList.color[3], 128, "alpha byte");
  assertEqual(d2dList.color[0], 255, "colour kept");
  d2dSetAlpha(1);
  d2dSetScale(1);
  d2dDrawImage(a, 0, 0, 8, 8, 0, 0, 8, 8, d2dRGBA(10, 20, 30, 255));
  assertEqual(
    Array.from(d2dList.color.subarray(16, 20)).join(),
    "10,20,30,255",
    "tint",
  );
});

Deno.test("a clip rectangle splits the batch, snaps outward and ends with the reset", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  d2dSetScale(2);
  d2dDrawImage(a, 0, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  d2dSetClip(1.25, 2, 10, 100); // 2.5, 4 to 22.5, beyond the screen's bottom
  d2dDrawImage(a, 0, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  d2dResetClip();
  d2dDrawImage(a, 0, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  assertEqual(d2dList.batchCount, 3, "batches");
  assertEqual(batch(0).clip, 0, "unclipped");
  assertEqual(batch(1).clip, 1, "clipped");
  assertEqual(batch(1).rect.join(), "2,4,21,76", "scissor");
  assertEqual(batch(2).clip, 0, "unclipped again");
});

Deno.test("an empty clip rectangle draws nothing", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  d2dSetClip(0, 0, 0, 10);
  d2dDrawImage(a, 0, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  d2dFillRect(0, 0, 8, 8, D2D_WHITE);
  assertEqual(d2dList.quads, 0, "nothing");
  d2dResetClip();
  d2dFillRect(0, 0, 8, 8, D2D_WHITE);
  assertEqual(d2dList.quads, 1, "drawn after the reset");
});

Deno.test("the part of a source outside its picture draws nothing", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  // the left half of the source is outside the picture: x from -8 to 8
  d2dDrawImage(a, -8, 0, 16, 8, 0, 0, 32, 8, D2D_WHITE);
  assertEqual(quadPos(0).join(), "16,0,32,0,32,8,16,8", "the right half");
  const u0 = d2dList.uv[0];
  assertEqual(u0, a.x / a.tex.width, "starts at the picture's edge");
  // wholly outside
  d2dDrawImage(a, 8, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  assertEqual(d2dList.quads, 1, "nothing for a source past the edge");
});

Deno.test("a negative size covers the rectangle it spans, unmirrored", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  d2dDrawImage(a, 0, 0, 8, 8, 20, 10, -8, 8, D2D_WHITE);
  assertEqual(quadPos(0).join(), "12,10,20,10,20,18,12,18", "positions");
  assertEqual(d2dList.uv[0] < d2dList.uv[2], true, "u runs forward");
});

Deno.test("a full list drops the rest and keeps what it has", () => {
  d2dBeginFrame(100, 80);
  const warn = console.warn;
  let warnings = 0;
  console.warn = () => warnings++;
  try {
    for (let i = 0; i < D2D_MAX_QUADS + 10; i++) {
      d2dFillRect(0, 0, 1, 1, D2D_WHITE);
    }
  } finally {
    console.warn = warn;
  }
  assertEqual(d2dList.quads, D2D_MAX_QUADS, "capped");
  assertEqual(warnings <= 1, true, "one warning at most");
});

Deno.test("releasing a picture on its own page queues the page for the renderer", () => {
  const big = d2dCreateImage(300, 10);
  const id = big.tex.id;
  d2dReleased.length = 0;
  d2dReleaseImage(big);
  assertEqual(d2dGetTexture(id), null, "gone");
  assertEqual(d2dReleased.length, 1, "queued");
  d2dReleased.length = 0;
  const small = d2dCreateImage(4, 4);
  d2dReleaseImage(small);
  assertEqual(d2dReleased.length, 0, "an atlas rectangle stays");
});

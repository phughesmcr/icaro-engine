// draw2d.ts: the 2D command list and its atlas.

import { assertEqual, assertExists } from "../support/assert.ts";
import {
  D2D_B_BLEND,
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
  d2dCreateTargetImage,
  d2dDrawFan,
  d2dDrawImage,
  d2dDrawLine,
  d2dDrawRotImage,
  d2dFillRect,
  d2dFlushList,
  d2dGetTexture,
  d2dList,
  d2dReleased,
  d2dReleaseImage,
  d2dResetClip,
  d2dRGBA,
  d2dSetAlpha,
  d2dSetBlend,
  d2dSetClip,
  d2dSetScale,
  d2dWriteImage,
} from "../../src/ui/draw2d.ts";
import {
  D2D_BLEND_ADD,
  D2D_BLEND_ALPHA,
  D2D_BLEND_MODULATE,
} from "../../src/platform/ports/draw_flags.ts";

function batch(n: number) {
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

function quadPos(q: number): number[] {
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
  assertExists(page);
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

Deno.test("a negative size covers the rectangle it spans, mirrored", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  d2dDrawImage(a, 0, 0, 8, 8, 20, 10, -8, 8, D2D_WHITE);
  assertEqual(quadPos(0).join(), "12,10,20,10,20,18,12,18", "positions");
  assertEqual(d2dList.uv[0] > d2dList.uv[2], true, "u runs backward");
  assertEqual(d2dList.uv[1] < d2dList.uv[5], true, "v runs forward");
  d2dDrawImage(a, 0, 0, 8, 8, 20, 18, 8, -8, D2D_WHITE);
  assertEqual(d2dList.uv[9] > d2dList.uv[13], true, "v runs backward");
  d2dDrawImage(a, 8, 0, -8, 8, 20, 10, -8, 8, D2D_WHITE);
  assertEqual(d2dList.uv[16] < d2dList.uv[18], true, "two negatives cancel");
});

Deno.test("a mirrored source that runs off the picture is trimmed at the matching edge", () => {
  const a = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  d2dDrawImage(a, -4, 0, 8, 8, 20, 0, -8, 8, D2D_WHITE);
  assertEqual(quadPos(0).join(), "12,0,16,0,16,8,12,8", "past the left edge");
  d2dDrawImage(a, 4, 0, 8, 8, 20, 0, -8, 8, D2D_WHITE);
  assertEqual(quadPos(1).join(), "16,0,20,0,20,8,16,8", "past the right edge");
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

Deno.test("a blend mode splits batches and is kept in the batch", () => {
  const image = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  d2dDrawImage(image, 0, 0, 8, 8, 0, 0, 8, 8, D2D_WHITE);
  d2dSetBlend(D2D_BLEND_ADD);
  d2dDrawImage(image, 0, 0, 8, 8, 8, 0, 8, 8, D2D_WHITE);
  d2dDrawImage(image, 0, 0, 8, 8, 16, 0, 8, 8, D2D_WHITE);
  d2dSetBlend(D2D_BLEND_MODULATE);
  d2dFillRect(0, 0, 4, 4, D2D_WHITE);
  d2dSetBlend(99); // not a mode: the plain blend
  d2dFillRect(0, 0, 4, 4, D2D_WHITE);
  const modes = [];
  for (let b = 0; b < d2dList.batchCount; b++) {
    modes.push(d2dList.batches[b * D2D_BATCH_INTS + D2D_B_BLEND]);
  }
  assertEqual(
    modes.join(),
    [D2D_BLEND_ALPHA, D2D_BLEND_ADD, D2D_BLEND_MODULATE, D2D_BLEND_ALPHA]
      .join(),
    "a batch a run of one mode",
  );
  d2dBeginFrame(100, 80);
  d2dFillRect(0, 0, 4, 4, D2D_WHITE);
  assertEqual(
    d2dList.batches[D2D_B_BLEND],
    D2D_BLEND_ALPHA,
    "a frame starts with the plain blend",
  );
});

Deno.test("a polygon is a fan of triangles with a colour a vertex, its texture held to the picture", () => {
  const image = d2dCreateImage(16, 16);
  d2dBeginFrame(100, 80);
  d2dSetScale(2);
  // a pentagon: three triangles; the fifth vertex's s is out of range
  const verts = new Float32Array([
    0,
    0,
    0,
    0,
    10,
    0,
    1,
    0,
    14,
    8,
    1,
    1,
    5,
    12,
    0.5,
    2,
    -2,
    6,
    -1,
    0.5,
  ]);
  const colors = new Uint32Array([
    d2dRGBA(255, 0, 0, 255),
    d2dRGBA(0, 255, 0, 255),
    d2dRGBA(0, 0, 255, 255),
    d2dRGBA(9, 9, 9, 255),
    d2dRGBA(8, 8, 8, 255),
  ]);
  assertEqual(d2dDrawFan(image, verts, colors, 5), true);
  assertEqual(d2dList.quads, 3, "n - 2 triangles");
  // triangle 1 is vertices 0, 1, 2 with the fourth corner a repeat of the third
  assertEqual(
    quadPos(0).join(),
    [0, 0, 20, 0, 28, 16, 28, 16].join(),
    "scaled positions, the last repeated",
  );
  assertEqual(
    Array.from(d2dList.color.subarray(0, 16)).join(),
    [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255].join(),
    "a colour each, the third again",
  );
  // the third triangle has vertices 0, 3, 4: the texture is clamped to 0..1
  const tex = image.tex;
  const v = (q: number, k: number) => [
    d2dList.uv[q * 8 + k * 2] * tex.width - image.x,
    d2dList.uv[q * 8 + k * 2 + 1] * tex.height - image.y,
  ];
  assertEqual(v(1, 2).join(), [8, 16].join(), "t 2 is held to 1");
  assertEqual(v(2, 2).join(), [0, 8].join(), "s -1 is held to 0");
  assertEqual(d2dDrawFan(image, verts, colors, 2), true, "two draw nothing");
  assertEqual(d2dList.quads, 3);
});

Deno.test("a polygon without a picture is a flat colour on a white texel", () => {
  d2dBeginFrame(100, 80);
  const verts = new Float32Array([0, 0, 0, 0, 4, 0, 0, 0, 4, 4, 0, 0]);
  const colors = new Uint32Array([D2D_WHITE, D2D_WHITE, D2D_WHITE]);
  d2dDrawFan(null, verts, colors, 3);
  const tex = d2dGetTexture(d2dList.batches[D2D_B_TEX]);
  assertExists(tex);
  assertEqual(tex.atlas, true, "an atlas page's");
  const u = d2dList.uv[0] * tex.width;
  assertEqual(u, 1, "the middle of the white 2x2 block");
  assertEqual(tex.pixels[0], 255, "white");
});

Deno.test("a line is a quad of its width centred on it, and a rotated picture turns about its pivot", () => {
  d2dBeginFrame(100, 80);
  d2dDrawLine(10, 10, 30, 10, 4, D2D_WHITE);
  assertEqual(d2dList.quads, 1);
  assertEqual(
    quadPos(0).join(),
    [10, 12, 30, 12, 30, 8, 10, 8].join(),
    "two pixels each side",
  );
  d2dDrawLine(5, 5, 5, 5, 4, D2D_WHITE);
  d2dDrawLine(5, 5, 9, 5, 0, D2D_WHITE);
  assertEqual(d2dList.quads, 1, "no length or no width draws nothing");

  const image = d2dCreateImage(8, 8);
  d2dBeginFrame(100, 80);
  // 90 degrees about (50, 40): the corner at (-4, -4) goes to (4, -4)
  d2dDrawRotImage(image, 0, 0, 8, 8, 50, 40, -4, -4, 4, 4, 90, D2D_WHITE);
  const p = quadPos(0).map((x) => Math.round(x));
  assertEqual(
    p.join(),
    [54, 36, 54, 44, 46, 44, 46, 36].join(),
    "turned a quarter, clockwise on the screen",
  );
  const u = (k: number) =>
    Math.round(d2dList.uv[k] * image.tex.width - image.x);
  assertEqual([u(0), u(2), u(4), u(6)].join(), [0, 8, 8, 0].join(), "texels");
});

Deno.test("flushing the list empties it and keeps the screen's state, so what follows is a list of its own", () => {
  d2dBeginFrame(100, 80);
  d2dFillRect(0, 0, 10, 10, D2D_WHITE);
  d2dSetBlend(D2D_BLEND_ADD);
  d2dFillRect(10, 0, 10, 10, D2D_WHITE);
  assertEqual(d2dList.batchCount, 2);
  d2dFlushList();
  assertEqual(d2dList.quads + d2dList.batchCount, 0, "emptied");
  assertEqual(d2dList.width, 100, "the screen's size stays");
  d2dFillRect(0, 0, 10, 10, D2D_WHITE);
  assertEqual(d2dList.quads, 1);
  assertEqual(d2dList.batchCount, 1, "a batch opens again");
  assertEqual(
    d2dList.batches[D2D_B_BLEND],
    D2D_BLEND_ADD,
    "the blend mode stays",
  );
});

Deno.test("a render target is a picture on a page of its own with no texels, drawn as any picture, and releasing it queues the page", () => {
  const image = d2dCreateTargetImage(64, 32, 2, true);
  assertEqual(image.tex.pixels.length, 0, "no texels");
  assertEqual(image.tex.atlas, false);
  assertEqual(
    image.tex.target?.format + "," + image.tex.target?.nearest,
    "2,true",
  );

  d2dBeginFrame(100, 80);
  d2dDrawImage(image, 0, 0, 64, 32, 0, 0, 64, 32, D2D_WHITE);
  assertEqual(d2dList.batchCount, 1);
  assertEqual(d2dList.batches[D2D_B_TEX], image.tex.id, "its own page");
  assertEqual(d2dList.uv[1], 0, "v runs from the top row, as a page's");
  assertEqual(d2dList.uv[5], 1);

  d2dReleaseImage(image);
  assertEqual(image.tex.released, true);
  assertEqual(d2dReleased.includes(image.tex), true, "the renderer drops it");
  d2dReleased.length = 0;
});

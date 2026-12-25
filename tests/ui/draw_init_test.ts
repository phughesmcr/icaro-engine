// draw_init.ts: Draw_Init stamps "(gl 1.00) 1.09" onto gfx/conback.lmp
// (port-inventory gap G7).

import type { D2DTexture } from "../../src/platform/ports/draw2d_port.ts";
import { assertEqual, assertExists } from "../support/assert.ts";
import { stubGlobal } from "../support/stub_global.ts";
import { TD_MountBase } from "../support/test_data.ts";

await import("../../src/render/world_surfaces.ts");

const { drawSetExternals } = await import("../../src/ui/canvas.ts");
const { drawConbackVersion } = await import("../../src/ui/pics.ts");
const { drawInit } = await import("../../src/ui/draw_init.ts");
const pak = await import("../../src/fs/game_files.ts");
const wad = await import("../../src/fs/wad.ts");
const { d2dGetTexture, d2dPageCount } = await import(
  "../../src/ui/draw2d.ts"
);

Deno.test("Draw_Init stamps a copy of gfx/conback.lmp with the loaded conchars", async () => {
  await TD_MountBase();
  const gfxWad = pak.comFindFile("gfx.wad");
  assertExists(gfxWad);
  wad.wLoadWadFile(gfxWad.data.slice().buffer);
  const cb = pak.comFindFile("gfx/conback.lmp");
  assertExists(cb);
  const before = cb.data.slice();

  // An identity palette, so each canvas pixel's red channel is its index
  const identity = new Uint32Array(256);
  for (let i = 0; i < 256; i++) identity[i] = i;

  using _window = stubGlobal("window", { devicePixelRatio: 1 });
  const pagesBefore = d2dPageCount();
  drawSetExternals({ d8to24table: identity });
  drawInit();

  // the conback is bigger than an atlas takes, so it has a page of its own
  let conback: D2DTexture | undefined;
  for (let id = pagesBefore; id < d2dPageCount(); id++) {
    const page = d2dGetTexture(id);
    assertExists(page);
    if (page.width === 320 && page.height === 200) conback = page;
  }
  if (conback === undefined) throw new Error("no 320x200 conback page");

  const lump = wad.wGetLumpName("conchars");
  const expected = before.slice(8);
  drawConbackVersion(
    expected,
    320,
    200,
    lump.data.subarray(lump.offset, lump.offset + lump.size),
  );
  let stamped = 0;
  for (let i = 0; i < 320 * 200; i++) {
    if (conback.pixels[i * 4] !== expected[i]) {
      throw new Error(
        `conback pixel ${i}: expected ${expected[i]}, got ${
          conback.pixels[i * 4]
        }`,
      );
    }
    if (expected[i] !== before[8 + i]) stamped++;
  }

  if (stamped < 100) throw new Error(`only ${stamped} pixels stamped`);
  assertEqual(
    cb.data.every((v, i) => v === before[i]),
    true,
    "the PAK's conback bytes are unchanged",
  );
});

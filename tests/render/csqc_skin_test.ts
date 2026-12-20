// The images CSQC custom skins name (src/render/csqc_skin.ts). What the draw
// does with a loaded one is in mesh_test.ts.

import { assertEquals } from "@std/assert";
import { comAddPack, comFindFile } from "../../src/fs/game_files.ts";
import { gl_picmip } from "../../src/render/definitions.ts";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { rCustomSkinImage } from "../../src/render/csqc_skin.ts";
import { handPack } from "../support/hand_pack.ts";

Deno.test("a row with no image asks for none, and a missing one is reported once", () => {
  const printed: unknown[] = [];
  conSetPrintFunctions((_fmt, name) => printed.push(name), () => {});
  try {
    assertEquals(rCustomSkinImage(""), null);
    assertEquals(printed, [], "nothing looked for");
    assertEquals(rCustomSkinImage("skins/__none.tga"), null);
    assertEquals(rCustomSkinImage("skins/__none.tga"), null);
    assertEquals(printed, ["skins/__none.tga"], "once");
  } finally {
    conSetPrintFunctions(null, null);
  }
});

Deno.test("gl_picmip shrinks a custom skin's image and lets its file go", async () => {
  const file = new Uint8Array(18 + 4 * 4 * 4).fill(255, 18);
  file.set([4, 0, 4, 0, 32, 0x28], 12); // 4x4, 32 bits, top-left origin
  file[2] = 2; // truecolor
  comAddPack(handPack({
    filename: "skins.pak",
    files: [{
      name: "skins/__big.tga",
      filepos: 0,
      filelen: file.length,
      data: null,
      onDemand: false,
    }],
    data: null,
    reader: { read: () => Promise.resolve(file), readSync: null },
  }));
  gl_picmip.value = 1;
  try {
    rCustomSkinImage("skins/__big.tga");
    while (rCustomSkinImage("skins/__big.tga") === null) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const { image } = rCustomSkinImage("skins/__big.tga")!;
    assertEquals((image as { width: number }).width, 2);
    assertEquals(comFindFile("skins/__big.tga"), null, "its file is let go");
  } finally {
    gl_picmip.value = 0;
  }
});

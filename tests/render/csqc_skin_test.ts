// The images CSQC custom skins name (src/render/csqc_skin.ts). What the draw
// does with a loaded one is in mesh_test.ts.

import { assertEquals } from "@std/assert";
import { conSetPrintFunctions } from "../../src/console/print.ts";
import { rCustomSkinImage } from "../../src/render/csqc_skin.ts";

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

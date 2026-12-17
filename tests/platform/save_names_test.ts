// The settings keys saves are stored under (src/platform/save_names.ts).

import { assertEquals } from "@std/assert";
import {
  saveDir,
  saveKey,
  saveKeyParts,
  saveSetContent,
  saveSetGameDir,
} from "../../src/platform/save_names.ts";

Deno.test("each base and game directory has its own save keys", () => {
  try {
    assertEquals(saveKey("s0"), "quake_save_s0");
    saveSetGameDir("hipnotic");
    assertEquals(saveKey("s0"), "quake_save:hipnotic:s0");
    saveSetContent("static/librequake");
    assertEquals(saveDir(), "librequake/hipnotic");
    saveSetGameDir(null);
    assertEquals(saveKey("s0"), "quake_save:librequake/id1:s0");
    saveSetContent("static");
    assertEquals(saveKey("s0"), "quake_save_s0");
  } finally {
    saveSetContent("static");
    saveSetGameDir(null);
  }
});

Deno.test("no slot name is read as another directory's", () => {
  for (const dir of ["id1", "hipnotic", "librequake/id1"]) {
    for (const slot of ["s0", "hipnotic:s0", ":s0", "_s0", "autosave/e1m1"]) {
      assertEquals(saveKeyParts(saveKey(slot, dir)), { dir, slot });
    }
  }
  assertEquals(saveKeyParts("quake_config"), null);
});

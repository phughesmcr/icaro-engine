// The settings keys saves are stored under (src/platform/save_names.ts).

import { assertEquals } from "@std/assert";
import {
  saveDir,
  saveKey,
  saveKeyParts,
  saveSetContent,
  saveSetGameDir,
} from "../../src/platform/save_names.ts";
import { COM_RESERVED_GAMEDIRS } from "../../src/platform/sys.ts";
import { URLCFG_BASE_DIRS } from "../../src/platform/browser/url_config.ts";
import { quakeProducts } from "../../src/games/quake/products.ts";

Deno.test("each base and game directory has its own save keys", () => {
  try {
    assertEquals(saveKey("s0"), "quake_save_s0");
    saveSetGameDir("hipnotic");
    assertEquals(saveKey("s0"), "quake_save:hipnotic:s0");
    saveSetContent("static/librequake");
    assertEquals(saveDir(), "librequake/hipnotic");
    saveSetGameDir(null);
    assertEquals(saveDir(), "librequake");
    assertEquals(saveKey("s0"), "librequake_save_s0");
    saveSetContent("static/icaro");
    assertEquals(saveKey("s0"), "icaro_save_s0");
    saveSetGameDir("npc");
    assertEquals(saveKey("s0"), "icaro_save:npc:s0");
    saveSetContent("static/rerelease");
    assertEquals(saveKey("s0"), "rerelease_save:npc:s0");
    saveSetContent("static");
    assertEquals(saveKey("s0"), "quake_save:npc:s0");
    saveSetGameDir(null);
    assertEquals(saveKey("s0"), "quake_save_s0");
  } finally {
    saveSetContent("static");
    saveSetGameDir(null);
  }
});

Deno.test("no slot name is read as another directory's", () => {
  const dirs = [
    "id1",
    "hipnotic",
    "icaro",
    "icaro/npc",
    "librequake/hipnotic",
    // a headless -game path's, longer than a game directory may be named
    "icaro-worker-test-0123456789abcdef",
  ];
  const keys = new Map<string, string>();
  for (const dir of dirs) {
    for (const slot of ["s0", "npc:s0", ":s0", "_s0", "autosave/e1m1"]) {
      const key = saveKey(slot, dir);
      assertEquals(saveKeyParts(key), { dir, slot });
      assertEquals(keys.get(key), undefined, key);
      keys.set(key, dir);
    }
  }
});

Deno.test("a base's name is one no game directory or other base's key can have", () => {
  // a base's saves are <base>_save_<slot>, a mod's over id's data
  // quake_save:<mod>:<slot>: a base whose name a mod could have would share
  // its keys, and one with an underscore could share another base's
  const bases = [
    ...Object.values(URLCFG_BASE_DIRS),
    ...Object.values(quakeProducts.baseDirs),
  ].map((dir) => dir.slice("static/".length));
  for (const base of bases) {
    assertEquals(COM_RESERVED_GAMEDIRS.includes(base), true, base);
    assertEquals(/^[a-z0-9]+$/.test(base) && base !== "quake", true, base);
    assertEquals(saveKey("s0", base), base + "_save_s0");
  }
});

Deno.test("no other setting is read as a save", () => {
  for (
    const key of [
      "quake_config",
      "icaro_config_npc",
      "icaro_files_config.cfg",
      "icaro_file_autoexec.cfg",
      "librequake_cvar_sensitivity",
      "quake_savetime:quake_save_s0",
      "quake_autosave_meta:icaro",
      // a directory's save under another name than its own
      "quake_save:id1:s0",
      "quake_save:icaro:s0",
      "icaro_save:id1:s0",
      "icaro_save::s0",
    ]
  ) {
    assertEquals(saveKeyParts(key), null, key);
  }
});

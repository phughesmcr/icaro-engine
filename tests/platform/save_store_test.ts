// The stored form of a save, and storing one when browser storage is full (src/platform/save_store.ts).

import { assert, assertEquals } from "@std/assert";
import {
  type SettingsStore,
  storageGetSetting,
  storageRegisterSettings,
  storageSetSetting,
} from "../../src/platform/ports/storage_port.ts";
import {
  saveDecode,
  saveEncode,
  savePruneAutosaves,
  saveStore,
} from "../../src/platform/save_store.ts";

/** Runs fn with a localStorage that holds at most room characters of values */
function withRoom(room: number, fn: () => void): void {
  const map = new Map<string, string>();
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (key: string) => map.get(key) ?? null,
      removeItem: (key: string) => map.delete(key),
      setItem(key: string, value: string) {
        let used = value.length;
        for (const [k, v] of map) if (k !== key) used += v.length;
        if (used > room) throw new DOMException("full", "QuotaExceededError");
        map.set(key, value);
      },
    },
  });
  storageRegisterSettings(null);
  try {
    fn();
  } finally {
    if (saved !== undefined) {
      Object.defineProperty(globalThis, "localStorage", saved);
    } else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

Deno.test("a save takes the room of the autosave/ saves only", () => {
  withRoom(10, () => {
    storageSetSetting("quake_save_s0", "1234");
    storageSetSetting("quake_save_autosave", "12");
    storageSetSetting("quake_save_autosave/e1m1", "1234");
    assertEquals(saveStore("s1", "1234"), {
      stored: true,
      pruned: ["autosave/e1m1"],
    });
    assertEquals(storageGetSetting("quake_save_autosave/e1m1"), null);
    assertEquals(storageGetSetting("quake_save_s0"), "1234");
    assertEquals(storageGetSetting("quake_save_autosave"), "12");
    assertEquals(storageGetSetting("quake_save_s1"), "1234");
  });
});

Deno.test("another game directory's autosave/ save gives way only to a full store", () => {
  const theirs = "quake_save:hipnotic:autosave/e1m1";
  withRoom(10, () => {
    storageSetSetting(theirs, "1234");
    storageSetSetting("quake_save_autosave/e1m1", "12");
    // the periodic autosave's own pruning is its directory's
    assertEquals(savePruneAutosaves("autosave/e1m2"), ["autosave/e1m1"]);
    assertEquals(storageGetSetting(theirs), "1234");
    // a full store takes it, and names none of this directory's
    assertEquals(saveStore("s1", "1234567890"), { stored: true, pruned: [] });
    assertEquals(storageGetSetting(theirs), null);
  });
});

Deno.test("a save with no room even so leaves every save as it was", () => {
  withRoom(10, () => {
    storageSetSetting("quake_save_s1", "12");
    storageSetSetting("quake_save_autosave/e1m1", "1234");
    assertEquals(saveStore("s1", "12345678901"), { stored: false, pruned: [] });
    assertEquals(storageGetSetting("quake_save_s1"), "12");
    assertEquals(storageGetSetting("quake_save_autosave/e1m1"), "1234");
  });
});

Deno.test("pruning the autosave/ saves keeps the one named", () => {
  const map = new Map([
    ["quake_save_autosave/e1m1", "a"],
    ["quake_save_autosave/e1m2", "b"],
    ["quake_save_autosave", "c"],
  ]);
  const store: SettingsStore = {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => map.set(key, value),
    remove: (key) => map.delete(key),
    keys: () => [...map.keys()],
  };
  storageRegisterSettings(store);
  try {
    assertEquals(savePruneAutosaves("autosave/e1m2"), ["autosave/e1m1"]);
    assertEquals([...map.values()], ["b", "c"]);
  } finally {
    storageRegisterSettings(null);
  }
});

Deno.test("an encoded save decodes to the same text", () => {
  const head = "5\nthe_comment___\n100\n";
  // every length of the packed tail, Quake's high characters and non-ASCII
  for (let n = 0; n < 64; n++) {
    const text = head + '{\n"netname" "\ufeffa\x80\xff\u4e00"\n}\n'.slice(0, n);
    assertEquals(saveDecode(saveEncode(text)), text);
  }
  let seed = 1;
  let noise = head;
  for (let i = 0; i < 200_000; i++) {
    seed = (seed * 48271) % 2147483647;
    noise += String.fromCharCode(seed % 256);
  }
  assertEquals(saveDecode(saveEncode(noise)), noise);
});

Deno.test("an encoded save keeps its first lines readable and is far smaller", () => {
  const edict = '{\n"classname" "monster_army"\n"health" "30"\n}\n';
  const text = "6\nid1\nThe_Comment\r\n" + edict.repeat(5000);
  const stored = saveEncode(text);
  assertEquals(stored.split("\n", 3), ["6", "id1", "The_Comment\r"]);
  assert(stored.length < text.length / 20, "stored " + stored.length);
  // a surrogate is what a store might not keep
  assert(!/[\ud800-\udfff]/.test(stored), "surrogate");
});

Deno.test("a damaged save decodes to null", () => {
  assertEquals(saveDecode("5\ncomment\n100\n\u7fff\u7fff"), null);
  assertEquals(saveDecode("5\ncomment\n100\n"), null);
});

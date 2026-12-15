// Storing a save when browser storage is full (src/platform/save_store.ts).

import { assertEquals } from "@std/assert";
import {
  type SettingsStore,
  storageGetSetting,
  storageRegisterSettings,
  storageSetSetting,
} from "../../src/platform/ports/storage_port.ts";
import {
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

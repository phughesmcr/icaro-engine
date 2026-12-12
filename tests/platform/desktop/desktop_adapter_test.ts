// Unit tests for src/platform/desktop/adapter.ts (strict TypeScript).
// Verifies SettingsStore hydration + async IPC flush without touching
// localStorage, StorageStore ("desktop") via UD_OpenStore, native CLI argv,
// trusted WebTransport cert hashes, and clean reset.

import { conDebugPort } from "../../../src/platform/ports/condebug_port.ts";
import {
  desktopFlushSettings,
  desktopGetBootConfig,
  desktopInit,
  desktopIsPresent,
  desktopReset,
  type IcaroDesktopBridge,
} from "../../../src/platform/desktop/adapter.ts";
import {
  storageGetSetting,
  storageHasCustomSettings,
  storageHasSetting,
  storageListSettings,
  storageRemoveSetting,
  storageSetSetting,
} from "../../../src/platform/ports/storage_port.ts";
import { wtGetTrustedCertHashes } from "../../../src/platform/net/net_framing.ts";
import {
  udOpenStore,
  udRememberChoice,
} from "../../../src/platform/browser/userdata.ts";
import {
  autosaveConsume,
  autosaveReadMeta,
  autosaveWriteMeta,
} from "../../../src/platform/browser/autosave.ts";

function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

const SAMPLE_HEX =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function createMockBridge() {
  const diskSettings = new Map<string, string>([
    ["icaro_played", "1"],
    ["quake_cvar_fov", "105"],
  ]);
  const diskFiles = new Map<string, Uint8Array>([
    ["static/pak0.pak", new Uint8Array([0x50, 0x41, 0x43, 0x4b])],
  ]);
  const calls: string[] = [];
  const logged: string[] = [];

  const bridge: IcaroDesktopBridge = {
    getBootConfig() {
      calls.push("getBootConfig");
      const initialSettings: Record<string, string> = {};
      for (const [k, v] of diskSettings.entries()) initialSettings[k] = v;
      return Promise.resolve({
        argv: ["icaro", "-hipnotic", "-particles", "4096"],
        startupCommands: ["map hip1m1", "skill 2"],
        base: "id1",
        basedir: "/games/quake",
        renderer: "webgl",
        trustedCertHashes: [SAMPLE_HEX],
        initialSettings,
      });
    },
    settingsSet(key: string, value: string) {
      calls.push(`settingsSet:${key}`);
      diskSettings.set(key, value);
      return Promise.resolve();
    },
    settingsRemove(key: string) {
      calls.push(`settingsRemove:${key}`);
      diskSettings.delete(key);
      return Promise.resolve();
    },
    storeList() {
      calls.push("storeList");
      const out = [];
      for (const [key, data] of diskFiles.entries()) {
        out.push({ key, size: data.byteLength });
      }
      return Promise.resolve(out);
    },
    storeGet(key: string) {
      calls.push(`storeGet:${key}`);
      const hit = diskFiles.get(key);
      return Promise.resolve(hit !== undefined ? new Uint8Array(hit) : null);
    },
    storePut(key: string, data: Uint8Array) {
      calls.push(`storePut:${key}`);
      diskFiles.set(key, new Uint8Array(data));
      return Promise.resolve();
    },
    storeRemove(key: string) {
      calls.push(`storeRemove:${key}`);
      diskFiles.delete(key);
      return Promise.resolve();
    },
    logAppend(text: string) {
      logged.push(text);
      return Promise.resolve();
    },
  };

  return { bridge, diskSettings, diskFiles, calls, logged };
}

Deno.test("desktop adapter: returns null cleanly when no desktop bridge exists", async () => {
  desktopReset();
  assertEqual(desktopIsPresent(), false, "not present");
  const cfg = await desktopInit(null);
  assertEqual(cfg, null, "init returns null");
  assertEqual(desktopGetBootConfig(), null, "boot config null");
});

Deno.test("desktop adapter: captures 100% of settings without touching globalThis.localStorage", async () => {
  const { bridge, diskSettings } = createMockBridge();
  const origDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let localStorageTouched = false;

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      localStorageTouched = true;
      throw new Error("localStorage must not be touched on desktop");
    },
  });

  try {
    const cfg = await desktopInit(bridge);
    assert(cfg !== null, "desktop init succeeded");
    assertEqual(desktopIsPresent(), true, "desktop present");
    assertEqual(storageHasCustomSettings(), true, "custom settings active");

    // Hydrated synchronous reads
    assertEqual(storageGetSetting("icaro_played"), "1", "hydrated played");
    assertEqual(storageGetSetting("quake_cvar_fov"), "105", "hydrated fov");
    assertEqual(storageHasSetting("quake_cvar_fov"), true, "has fov");
    assertEqual(storageHasSetting("missing_key"), false, "missing key");

    // Synchronous writes + async IPC flush across storage_port, userdata, autosave
    assertEqual(storageSetSetting("quake_save_s0", "5\ntest\n"), true, "save");
    udRememberChoice("id1");
    assertEqual(autosaveWriteMeta(123456, "hip1m1"), true, "autosave meta");
    assert(autosaveReadMeta() !== null, "autosave meta readable");
    autosaveConsume();
    assertEqual(autosaveReadMeta(), null, "autosave meta consumed");

    storageRemoveSetting("quake_cvar_fov");
    assertEqual(storageGetSetting("quake_cvar_fov"), null, "removed sync");
    assert(
      storageListSettings().includes("quake_save_s0"),
      "list settings includes save",
    );

    await desktopFlushSettings();

    assertEqual(
      diskSettings.get("quake_save_s0"),
      "5\ntest\n",
      "save flushed to disk",
    );
    assertEqual(diskSettings.get("icaro_content"), "id1", "choice flushed");
    assertEqual(
      diskSettings.has("quake_cvar_fov"),
      false,
      "removal flushed to disk",
    );
    assertEqual(
      diskSettings.has("quake_autosave_meta"),
      false,
      "autosave consume flushed",
    );
    assertEqual(localStorageTouched, false, "localStorage never touched");
  } finally {
    desktopReset();
    if (origDesc !== undefined) {
      Object.defineProperty(globalThis, "localStorage", origDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  }
});

Deno.test("desktop adapter: registers desktop StorageStore, native argv, renderer, and WT cert hashes", async () => {
  const { bridge, diskFiles } = createMockBridge();
  const hostGlobal = globalThis as Record<string, unknown>;
  hostGlobal.__icaroDesktop = bridge;

  try {
    assertEqual(desktopIsPresent(), true, "detected from globalThis");
    const cfg = await desktopInit();
    assert(cfg !== null, "boot config returned");
    assertEqual(
      cfg.argv,
      ["icaro", "-hipnotic", "-particles", "4096"],
      "native argv",
    );
    assertEqual(
      cfg.startupCommands,
      ["map hip1m1", "skill 2"],
      "startup commands",
    );
    assertEqual(cfg.base, "id1", "base");
    assertEqual(cfg.basedir, "/games/quake", "basedir");
    assertEqual(cfg.renderer, "webgl", "renderer override");

    // Trusted WT cert hashes registered
    const hashes = wtGetTrustedCertHashes();
    assertEqual(hashes.length, 1, "cert hash registered");
    assertEqual(hashes[0].algorithm, "sha-256", "cert hash algorithm");
    assertEqual(hashes[0].value[0], 0x01, "cert hash first byte");

    // userdata.ts UD_OpenStore honors Storage_RegisterStoreOpener
    const store = await udOpenStore();
    assert(store !== null, "UD_OpenStore returned store");
    assertEqual(store.kind, "desktop", "store kind is desktop");

    const listed = await store.list();
    assertEqual(
      listed,
      [{ key: "static/pak0.pak", size: 4 }],
      "initial store list",
    );

    const pakBlob = await store.get("static/pak0.pak");
    assert(pakBlob !== null, "pak blob loaded");
    assertEqual(
      Array.from(new Uint8Array(await pakBlob.arrayBuffer())),
      [0x50, 0x41, 0x43, 0x4b],
      "pak bytes match",
    );

    await store.put("demos/run1.dem", new Blob([new Uint8Array([1, 2, 3])]));
    assertEqual(
      Array.from(diskFiles.get("demos/run1.dem") ?? []),
      [1, 2, 3],
      "put persisted to disk bridge",
    );

    await store.remove("demos/run1.dem");
    assertEqual(diskFiles.has("demos/run1.dem"), false, "removed from bridge");
  } finally {
    delete hostGlobal.__icaroDesktop;
    desktopReset();
    assertEqual(wtGetTrustedCertHashes(), [], "reset cleared cert hashes");
  }
});

Deno.test("desktop adapter: -condebug log text reaches the host in order", async () => {
  desktopReset();
  const { bridge, logged } = createMockBridge();
  await desktopInit(bridge);
  assert(conDebugPort.open !== null, "adapter registers the log opener");
  const sink = conDebugPort.open();
  assert(sink !== null, "opener returns a writer");
  sink("a\n");
  sink("b\n");
  assertEqual(logged.length, 0, "text waits for the microtask");
  await Promise.resolve();
  assertEqual(logged, ["a\nb\n"], "one ordered message");
  desktopReset();
  assert(conDebugPort.open === null, "reset clears the opener");
});

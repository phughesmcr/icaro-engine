// Unit tests for src/platform/desktop/adapter.ts (strict TypeScript).
// Verifies SettingsStore hydration + async IPC flush without touching
// localStorage, StorageStore ("desktop") via UD_OpenStore, native CLI argv,
// trusted WebTransport cert hashes, and clean reset.

import {
  Desktop_FlushSettings,
  Desktop_GetArgv,
  Desktop_GetBootConfig,
  Desktop_GetRenderer,
  Desktop_GetStartupCommands,
  Desktop_Init,
  Desktop_IsPresent,
  Desktop_Reset,
  Desktop_ToggleFullscreen,
  type IcaroDesktopBridge,
} from "../src/platform/desktop/adapter.ts";
import {
  Storage_GetSetting,
  Storage_HasCustomSettings,
  Storage_HasSetting,
  Storage_ListSettings,
  Storage_RemoveSetting,
  Storage_SetSetting,
} from "../src/platform/storage_port.ts";
import { WT_GetTrustedCertHashes } from "../src/platform/net_framing.ts";
import {
  UD_OpenStore,
  UD_RememberChoice,
} from "../src/platform/browser/userdata.js";
import {
  Autosave_Consume,
  Autosave_ReadMeta,
  Autosave_WriteMeta,
} from "../src/platform/browser/autosave.js";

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
  let fullscreen = false;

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
    toggleFullscreen() {
      calls.push("toggleFullscreen");
      fullscreen = !fullscreen;
      return Promise.resolve(fullscreen);
    },
  };

  return { bridge, diskSettings, diskFiles, calls };
}

Deno.test("desktop adapter: returns null cleanly when no desktop bridge exists", async () => {
  Desktop_Reset();
  assertEqual(Desktop_IsPresent(), false, "not present");
  const cfg = await Desktop_Init(null);
  assertEqual(cfg, null, "init returns null");
  assertEqual(Desktop_GetBootConfig(), null, "boot config null");
  assertEqual(Desktop_GetArgv(), null, "argv null");
  assertEqual(Desktop_GetStartupCommands(), [], "startup commands empty");
  assertEqual(Desktop_GetRenderer(), null, "renderer null");
  assertEqual(await Desktop_ToggleFullscreen(), false, "fullscreen false");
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
    const cfg = await Desktop_Init(bridge);
    assert(cfg !== null, "desktop init succeeded");
    assertEqual(Desktop_IsPresent(), true, "desktop present");
    assertEqual(Storage_HasCustomSettings(), true, "custom settings active");

    // Hydrated synchronous reads
    assertEqual(Storage_GetSetting("icaro_played"), "1", "hydrated played");
    assertEqual(Storage_GetSetting("quake_cvar_fov"), "105", "hydrated fov");
    assertEqual(Storage_HasSetting("quake_cvar_fov"), true, "has fov");
    assertEqual(Storage_HasSetting("missing_key"), false, "missing key");

    // Synchronous writes + async IPC flush across storage_port, userdata, autosave
    assertEqual(Storage_SetSetting("quake_save_s0", "5\ntest\n"), true, "save");
    UD_RememberChoice("id1");
    assertEqual(Autosave_WriteMeta(123456, "hip1m1"), true, "autosave meta");
    assert(Autosave_ReadMeta() !== null, "autosave meta readable");
    Autosave_Consume();
    assertEqual(Autosave_ReadMeta(), null, "autosave meta consumed");

    Storage_RemoveSetting("quake_cvar_fov");
    assertEqual(Storage_GetSetting("quake_cvar_fov"), null, "removed sync");
    assert(
      Storage_ListSettings().includes("quake_save_s0"),
      "list settings includes save",
    );

    await Desktop_FlushSettings();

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
    Desktop_Reset();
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
    assertEqual(Desktop_IsPresent(), true, "detected from globalThis");
    const cfg = await Desktop_Init();
    assert(cfg !== null, "boot config returned");
    assertEqual(
      Desktop_GetArgv(),
      ["icaro", "-hipnotic", "-particles", "4096"],
      "native argv",
    );
    assertEqual(
      Desktop_GetStartupCommands(),
      ["map hip1m1", "skill 2"],
      "startup commands",
    );
    assertEqual(cfg.base, "id1", "base");
    assertEqual(cfg.basedir, "/games/quake", "basedir");
    assertEqual(Desktop_GetRenderer(), "webgl", "renderer override");

    // Trusted WT cert hashes registered
    const hashes = WT_GetTrustedCertHashes();
    assertEqual(hashes.length, 1, "cert hash registered");
    assertEqual(hashes[0].algorithm, "sha-256", "cert hash algorithm");
    assertEqual(hashes[0].value[0], 0x01, "cert hash first byte");

    // Fullscreen IPC
    assertEqual(await Desktop_ToggleFullscreen(), true, "fullscreen on");
    assertEqual(await Desktop_ToggleFullscreen(), false, "fullscreen off");

    // userdata.js UD_OpenStore honors Storage_RegisterStoreOpener
    const store = await UD_OpenStore();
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
    Desktop_Reset();
    assertEqual(WT_GetTrustedCertHashes(), [], "reset cleared cert hashes");
  }
});

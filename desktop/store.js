// Disk-backed settings.json and userdata/ StorageStore for the Electron
// desktop host. Uses atomic temp+rename writes and strict key/path
// sanitization to prevent corruption and directory traversal.
//
// Settings change in memory at once and reach settings.json a moment later,
// so writing a config (one setting per cvar) rewrites the file once, not once
// per key. desktop/main.js calls flushSettingsSync when the app quits.

import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { randomBytes } from "node:crypto";

const MAX_KEY_LENGTH = 256;
// deno-lint-ignore no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const FORBIDDEN_SETTING_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const TEMP_FILE_PREFIX = ".tmp-";
/** How long settings changes wait to be written together (ms). */
export const DESKTOP_SETTINGS_WRITE_DELAY = 250;

/** Default platform app-data directory when not supplied by Electron app.getPath. */
export function Desktop_DefaultDataDir(appName = "icaro-engine") {
  const platform = globalThis.process?.platform ?? "linux";
  const env = globalThis.process?.env ?? {};
  if (platform === "darwin") {
    return join(homedir(), "Library", "Application Support", appName);
  }
  if (platform === "win32") {
    const base = env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    return join(base, appName);
  }
  const base = env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(base, appName);
}

/**
 * Validates a userdata store key (e.g. "static/pak0.pak", "demos/run1.dem").
 * Rejects traversal (".."), leading/trailing slashes, empty or dotfile
 * segments, backslashes, colons, NUL/control characters, and oversized keys.
 */
export function Desktop_SafeStoreKey(key) {
  if (
    typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH
  ) {
    throw new Error("Invalid store key length");
  }
  if (
    CONTROL_CHARS.test(key) || key.includes("\\") || key.includes(":") ||
    key.startsWith("/") || key.endsWith("/")
  ) {
    throw new Error("Invalid store key characters: " + key);
  }
  const parts = key.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === ".." || part.startsWith(".")) {
      throw new Error("Invalid store key segment: " + key);
    }
  }
  return key;
}

/** Validates a persistent settings.json key. */
export function Desktop_SafeSettingKey(key) {
  if (
    typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH
  ) {
    throw new Error("Invalid setting key length");
  }
  if (CONTROL_CHARS.test(key) || FORBIDDEN_SETTING_KEYS.has(key)) {
    throw new Error("Invalid setting key");
  }
  return key;
}

async function atomicWriteFile(targetPath, dir, data) {
  await mkdir(dir, { recursive: true });
  const tempPath = join(
    dir,
    TEMP_FILE_PREFIX + randomBytes(12).toString("hex"),
  );
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, targetPath);
  } catch (e) {
    await unlink(tempPath).catch(() => {});
    throw e;
  }
}

function atomicWriteFileSync(targetPath, dir, data) {
  const tempPath = join(
    dir,
    TEMP_FILE_PREFIX + randomBytes(12).toString("hex"),
  );
  try {
    writeFileSync(tempPath, data);
    renameSync(tempPath, targetPath);
  } catch (e) {
    try {
      unlinkSync(tempPath);
    } catch { /* already gone */ }
    throw e;
  }
}

function isWithinDir(realFile, realDir) {
  const prefix = realDir.endsWith(sep) ? realDir : realDir + sep;
  return realFile.startsWith(prefix);
}

/**
 * Creates a disk-backed store in dataDir:
 * - settings.json: atomic JSON key/value map
 * - userdata/: disk-backed StorageStore ("desktop") for paks, loose files, demos
 */
export function Desktop_CreateStore(
  dataDir,
  writeDelay = DESKTOP_SETTINGS_WRITE_DELAY,
) {
  if (typeof dataDir !== "string" || dataDir.length === 0) {
    throw new Error("Desktop_CreateStore: dataDir is required");
  }

  const settingsPath = join(dataDir, "settings.json");
  const userdataDir = join(dataDir, "userdata");

  const settings = Object.create(null);
  let settingsLoaded = false;
  let writeChain = Promise.resolve();
  // settings differ from settings.json
  let dirty = false;
  let writeTimer = null;

  const serializeSettings = () => JSON.stringify(settings, null, 2) + "\n";

  /** Writes settings.json now if anything changed; resolves once written. */
  function flushSettings() {
    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (dirty === true) {
      dirty = false;
      const snapshot = serializeSettings();
      writeChain = writeChain.catch(() => {}).then(() =>
        atomicWriteFile(settingsPath, dataDir, snapshot)
      );
    }
    return writeChain;
  }

  /** Writes settings.json before returning, for the app's quit event. */
  function flushSettingsSync() {
    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (dirty === true) {
      dirty = false;
      atomicWriteFileSync(settingsPath, dataDir, serializeSettings());
    }
  }

  const scheduleSettingsWrite = () => {
    dirty = true;
    if (writeTimer === null) {
      writeTimer = setTimeout(() => {
        writeTimer = null;
        flushSettings().catch((e) => {
          console.warn("Desktop settings write failed: " + e.message);
        });
      }, writeDelay);
    }
  };

  async function loadSettings() {
    await mkdir(dataDir, { recursive: true });
    let raw = null;
    try {
      raw = await readFile(settingsPath, "utf8");
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }

    for (const k of Object.keys(settings)) delete settings[k];
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw);
        if (
          parsed !== null && typeof parsed === "object" &&
          !Array.isArray(parsed)
        ) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v !== "string") continue;
            try {
              Desktop_SafeSettingKey(k);
              settings[k] = v;
            } catch {
              // ignore invalid persisted keys
            }
          }
        }
      } catch {
        // corrupt JSON falls back to empty settings rather than crashing launch
      }
    }
    settingsLoaded = true;
    return getSettingsSnapshot();
  }

  function getSettingsSnapshot() {
    const out = {};
    for (const k of Object.keys(settings)) out[k] = settings[k];
    return out;
  }

  // Desktop_StartHost loads the settings before any IPC can arrive.
  function setSetting(key, value) {
    Desktop_SafeSettingKey(key);
    if (settingsLoaded === false) {
      throw new Error("Desktop store: settings not loaded");
    }
    settings[key] = String(value);
    scheduleSettingsWrite();
  }

  function removeSetting(key) {
    Desktop_SafeSettingKey(key);
    if (settingsLoaded === false) {
      throw new Error("Desktop store: settings not loaded");
    }
    delete settings[key];
    scheduleSettingsWrite();
  }

  function encodedPath(key) {
    const safeKey = Desktop_SafeStoreKey(key);
    const fileName = encodeURIComponent(safeKey);
    if (
      fileName.startsWith(".") || fileName.includes("/") ||
      fileName.includes("\\")
    ) {
      throw new Error("Invalid encoded store key");
    }
    return join(userdataDir, fileName);
  }

  async function list() {
    await mkdir(userdataDir, { recursive: true });
    const realBase = await realpath(userdataDir);
    const entries = await readdir(userdataDir);
    const out = [];
    for (const name of entries) {
      if (name.startsWith(TEMP_FILE_PREFIX) || name.startsWith(".")) continue;
      let key;
      try {
        key = Desktop_SafeStoreKey(decodeURIComponent(name));
      } catch {
        continue;
      }
      const fullPath = join(userdataDir, name);
      try {
        const realFile = await realpath(fullPath);
        if (isWithinDir(realFile, realBase) === false) continue;
        const info = await stat(realFile);
        if (info.isFile()) out.push({ key, size: info.size });
      } catch {
        // skip broken entries
      }
    }
    out.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    return out;
  }

  async function get(key) {
    const target = encodedPath(key);
    await mkdir(userdataDir, { recursive: true });
    const realBase = await realpath(userdataDir);
    let realFile;
    try {
      realFile = await realpath(target);
    } catch (e) {
      if (e?.code === "ENOENT") return null;
      throw e;
    }
    if (isWithinDir(realFile, realBase) === false) {
      throw new Error("Store key escaped userdata directory");
    }
    const buf = await readFile(realFile);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  async function put(key, data) {
    const target = encodedPath(key);
    let bytes;
    if (data instanceof Uint8Array) {
      bytes = data;
    } else if (data instanceof ArrayBuffer) {
      bytes = new Uint8Array(data);
    } else {
      throw new Error("Desktop store.put expects Uint8Array or ArrayBuffer");
    }
    await atomicWriteFile(target, userdataDir, bytes);
  }

  async function remove(key) {
    const target = encodedPath(key);
    try {
      await unlink(target);
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }
  }

  return {
    kind: "desktop",
    dataDir,
    settingsPath,
    userdataDir,
    loadSettings,
    getSettingsSnapshot,
    setSetting,
    removeSetting,
    flushSettings,
    flushSettingsSync,
    list,
    get,
    put,
    remove,
  };
}

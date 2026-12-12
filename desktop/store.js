// Disk-backed settings.json and userdata/ StorageStore for the Electron
// desktop host. Uses atomic temp+rename writes and strict key/path
// sanitization to prevent corruption and directory traversal.
//
// Settings change in memory at once and reach settings.json a moment later,
// so writing a config (one setting per cvar) rewrites the file once, not once
// per key. desktop/main.js calls flushSettings when the app quits.

import { appendFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Desktop_IsPathWithinRoot } from "./paths.js";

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
  // settings differ from settings.json
  let dirty = false;
  let writeTimer = null;

  /**
   * Writes the current settings to settings.json before returning, if they
   * changed. The one writer: the debounce timer and the app's quit both call
   * it, so no older snapshot can land after a newer one. A failed write
   * leaves the settings dirty for the next call, and throws.
   */
  function flushSettings() {
    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (dirty === false) return;
    atomicWriteFileSync(
      settingsPath,
      dataDir,
      JSON.stringify(settings, null, 2) + "\n",
    );
    dirty = false;
  }

  const scheduleSettingsWrite = () => {
    dirty = true;
    if (writeTimer === null) {
      writeTimer = setTimeout(() => {
        writeTimer = null;
        try {
          flushSettings();
        } catch (e) {
          console.warn("Desktop settings write failed: " + e.message);
        }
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
        if (Desktop_IsPathWithinRoot(realFile, realBase) === false) continue;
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
    // the directory itself is never a key: encodedPath names a file inside it
    if (Desktop_IsPathWithinRoot(realFile, realBase) === false) {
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

  const logPath = join(dataDir, "qconsole.log");

  /** Empties qconsole.log (-condebug), as QuakeSpasm's LOG_Init does. */
  function resetConsoleLog() {
    writeFileSync(logPath, "");
  }

  /** Appends console text to qconsole.log; resetConsoleLog came first. */
  function appendConsoleLog(text) {
    if (typeof text !== "string") throw new Error("Invalid log text");
    appendFileSync(logPath, text);
  }

  return {
    kind: "desktop",
    logPath,
    resetConsoleLog,
    appendConsoleLog,
    dataDir,
    settingsPath,
    userdataDir,
    loadSettings,
    getSettingsSnapshot,
    setSetting,
    removeSetting,
    flushSettings,
    list,
    get,
    put,
    remove,
  };
}

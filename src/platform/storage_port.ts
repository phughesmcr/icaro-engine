// Origin: Icaro
// Target-neutral settings and userdata-store ports
// (docs/archive/architecture-plan-2026-11.md step 11, P5).
// The userdata hooks, the host-hidden port and the URL-config menu pages
// are userdata_port.ts, host_hidden_port.ts and url_config_port.ts.
// Nothing here touches window, document or navigator at import time.

export interface SettingsStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): string[];
}

export interface StorageStoreItem {
  key: string;
  size: number;
}

export interface StorageStore {
  kind: string;
  list(): Promise<StorageStoreItem[]>;
  get(key: string): Promise<Blob | null>;
  put(key: string, data: Blob): Promise<void>;
  remove(key: string): Promise<void>;
}

// PERSISTENT STORAGE (web-only)

let _persistRequested = false;

/**
 * Asks the browser, once per page, to keep this origin's storage: Safari may
 * evict it for sites that aren't installed. `answered` runs with the reply,
 * and not at all when there was no need or no way to ask.
 */
export function Storage_RequestPersistence(
  answered: (granted: boolean) => void,
): void {
  if (_persistRequested === true) return;
  if (typeof navigator === "undefined" || navigator === null) return;
  const storage = navigator.storage;
  if (
    storage === undefined || storage === null ||
    typeof storage.persist !== "function"
  ) return;
  _persistRequested = true;

  try {
    const ask = () =>
      storage.persist().then(
        (granted) => answered(granted === true),
        () => {},
      );

    if (typeof storage.persisted === "function") {
      storage.persisted().then(
        (already) => already === true ? undefined : ask(),
        () => {},
      );
    } else {
      ask();
    }
  } catch {
    // fire and forget
  }
}

// SETTINGS (key/value persistence, e.g. browser localStorage or desktop file)

let _settingsBackend: SettingsStore | null = null;

/**
 * Registers a custom key/value settings backend ({ get, set, remove, keys }).
 * Pass null to restore the default globalThis.localStorage fallback.
 */
export function Storage_RegisterSettings(backend: SettingsStore | null): void {
  _settingsBackend = backend;
}

function _defaultLocalStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ?
      globalThis.localStorage :
      null;
  } catch {
    return null;
  }
}

export function Storage_HasCustomSettings(): boolean {
  return _settingsBackend !== null;
}

export function Storage_HasSettings(): boolean {
  if (_settingsBackend !== null) return true;
  return _defaultLocalStorage() !== null;
}

export function Storage_HasSetting(key: string): boolean {
  if (_settingsBackend !== null) return _settingsBackend.get(key) !== null;
  const ls = _defaultLocalStorage();
  if (ls === null) return false;
  try {
    for (let i = 0; i < ls.length; i++) {
      if (ls.key(i) === key) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function Storage_GetSetting(key: string): string | null {
  if (_settingsBackend !== null) return _settingsBackend.get(key);
  const ls = _defaultLocalStorage();
  if (ls === null) return null;
  try {
    return ls.getItem(key);
  } catch {
    return null;
  }
}

export function Storage_SetSetting(key: string, value: string): boolean {
  if (_settingsBackend !== null) {
    _settingsBackend.set(key, value);
    return true;
  }
  const ls = _defaultLocalStorage();
  if (ls === null) return false;
  try {
    ls.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function Storage_RemoveSetting(key: string): void {
  if (_settingsBackend !== null) {
    _settingsBackend.remove(key);
    return;
  }
  const ls = _defaultLocalStorage();
  if (ls === null) return;
  try {
    ls.removeItem(key);
  } catch {
    // ignore
  }
}

export function Storage_ListSettingKeys(): string[] {
  if (_settingsBackend !== null) return _settingsBackend.keys();
  const ls = _defaultLocalStorage();
  if (ls === null) return [];
  const out: string[] = [];
  try {
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k !== null) out.push(k);
    }
  } catch {
    // ignore
  }
  return out;
}

export function Storage_ListSettings(): string[] {
  return Storage_ListSettingKeys();
}

let _customStoreOpener: (() => Promise<StorageStore | null>) | null = null;
let _customStoreOpenerVersion = 0;

/**
 * Registers a custom userdata StorageStore opener (e.g. desktop disk store).
 * Pass null to restore browser OPFS / IndexedDB fallback.
 */
export function Storage_RegisterStoreOpener(
  opener: (() => Promise<StorageStore | null>) | null,
): void {
  _customStoreOpener = opener;
  _customStoreOpenerVersion++;
}

/** Returns the registered custom userdata store opener, or null if none. */
export function Storage_GetStoreOpener():
  | (() => Promise<StorageStore | null>)
  | null {
  return _customStoreOpener;
}

/** Monotonic version incremented when Storage_RegisterStoreOpener is called. */
export function Storage_GetStoreOpenerVersion(): number {
  return _customStoreOpenerVersion;
}

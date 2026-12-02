// Target-neutral storage, settings, host-hidden, and URL-config ports
// (docs/architecture-plan.md step 11, P5).
// Decouples core and game modules from browser-only userdata.js, autosave.js,
// host_hidden.js, url_config.js, and raw localStorage globals, and provides
// clean seams for browser, Deno, and desktop backends.

import { Sys_Printf } from "./sys.ts";
import type { SizeBufLike } from "./net_framing.ts";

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

export interface StoragePort {
  comAddVirtualFile: (name: string, data: Uint8Array | ArrayBuffer) => void;
  comSetUserFiles: (files: unknown) => void;
  comSetUserPaks: (paks: unknown) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  cbufAddText: (text: string) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  getKeyDest: () => number;
  keyWriteBindings: () => string;
  cvarWriteVariables: () => string;
}

export interface UserdataDriver {
  keepDemo: (name: string, data: Uint8Array) => void;
  openStore: (() => Promise<StorageStore>) | null;
}

export interface DynResStateLike {
  level: number;
}

export interface HostHiddenPort {
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  msgWriteByte: (sb: SizeBufLike, c: number) => void;
  msgWriteString: (sb: SizeBufLike, s: string | null | undefined) => void;
  svcPrint: number;
  svs: unknown;
  dynresResetTiming: (st: DynResStateLike) => void;
  dynresState: DynResStateLike;
  dynresSteps: readonly number[];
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

// USERDATA PORT (core hooks for userdata.js + driver hook for cl_demo.ts)

export const storage_port: StoragePort = {
  comAddVirtualFile: (_name: string, _data: Uint8Array | ArrayBuffer) => {},
  comSetUserFiles: (_files: unknown) => {},
  comSetUserPaks: (_paks: unknown) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  getKeyDest: () => 0,
  keyWriteBindings: () => "",
  cvarWriteVariables: () => "",
};

export function STORAGE_RegisterPort(hooks: Partial<StoragePort>): void {
  const target = storage_port as unknown as Record<string, unknown>;
  for (const key of Object.keys(hooks)) {
    const val = (hooks as Record<string, unknown>)[key];
    if (Object.hasOwn(storage_port, key) && val !== undefined) {
      target[key] = val;
    }
  }
}

const _userdataDriver: UserdataDriver = {
  keepDemo: (name: string, data: Uint8Array) => {
    const demo = name.endsWith(".dem") ? name : name + ".dem";
    storage_port.comAddVirtualFile(name, data);
    storage_port.comAddVirtualFile(demo, data);
  },
  openStore: null,
};

export function STORAGE_RegisterUserdata(
  driver: Partial<UserdataDriver>,
): void {
  if (driver.keepDemo !== undefined) _userdataDriver.keepDemo = driver.keepDemo;
  if (driver.openStore !== undefined) {
    _userdataDriver.openStore = driver.openStore;
  }
}

/** Keeps a recorded demo via the registered userdata store (if any). */
export function UD_KeepDemo(name: string, data: Uint8Array): void {
  _userdataDriver.keepDemo(name, data);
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

// HOST_HIDDEN PORT (core/game hooks for browser host_hidden.js)

export const host_hidden_port: HostHiddenPort = {
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
  msgWriteByte: (_sb: SizeBufLike, _c: number) => {},
  msgWriteString: (_sb: SizeBufLike, _s: string | null | undefined) => {},
  svcPrint: 8,
  svs: null,
  dynresResetTiming: (_st: DynResStateLike) => {},
  dynresState: { level: 0 },
  dynresSteps: [1],
};

export function HOSTHIDDEN_RegisterPort(hooks: Partial<HostHiddenPort>): void {
  const target = host_hidden_port as unknown as Record<string, unknown>;
  for (const key of Object.keys(hooks)) {
    const val = (hooks as Record<string, unknown>)[key];
    if (Object.hasOwn(host_hidden_port, key) && val !== undefined) {
      target[key] = val;
    }
  }
}

// URL CONFIG MENU-CVAR PAGES PORT (menu_cvars.js -> url_config.js)

let _urlMenuPages: readonly unknown[] | null = null;
const _urlMenuPageListeners: ((pages: readonly unknown[]) => void)[] = [];

export function URLCfg_RegisterMenuPages(pages: readonly unknown[]): void {
  _urlMenuPages = pages;
  for (let i = 0; i < _urlMenuPageListeners.length; i++) {
    _urlMenuPageListeners[i](pages);
  }
}

export function URLCfg_GetMenuPages(): readonly unknown[] | null {
  return _urlMenuPages;
}

export function URLCfg_OnMenuPages(
  listener: (pages: readonly unknown[]) => void,
): void {
  _urlMenuPageListeners.push(listener);
  if (_urlMenuPages !== null) {
    listener(_urlMenuPages);
  }
}

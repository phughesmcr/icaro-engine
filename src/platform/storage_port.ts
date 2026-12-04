// Target-neutral storage, settings, host-hidden, and URL-config ports
// (docs/archive/architecture-plan-2026-11.md step 11, P5).
// Decouples core and game modules from browser-only userdata.ts, autosave.ts,
// host_hidden.ts, url_config.ts, and raw localStorage globals, and provides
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
  comAddVirtualFile: (name: string, data: Uint8Array) => void;
  comSetUserFiles: (files: Map<string, Blob>) => void;
  comSetUserPaks: (paks: Map<string, Blob>) => void;
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  cbufAddText: (text: string) => void;
  cmdAddCommand: (name: string, fn: () => void) => void;
  getKeyDest: () => number;
  keyWriteBindings: () => string;
  cvarWriteVariables: () => string;
  /** The settings key of the running game's saved config (host.ts) */
  configKey: () => string;
  /** The game directories' names, first searched first (host.ts) */
  gameDirs: () => string[];
}

export interface UserdataDriver {
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => void;
  openStore: (() => Promise<StorageStore | null>) | null;
}

/** The dynamic resolution controller's state (vid_dynres.ts DynRes_NewState) */
export interface DynResStateLike {
  /** index into DYNRES_STEPS */
  level: number;
  /** time of the previous sample, 0 = none */
  last: number;
  ema: number;
  /** estimated refresh interval, Infinity = none yet */
  vsync: number;
  /** seconds in the current block of frames */
  blockTime: number;
  blockFrames: number;
  /** blocks in a row shorter than vsync */
  held: number;
  /** the shortest and longest mean intervals among them */
  heldMin: number;
  heldMax: number;
  /** mean interval that started this run of slow steps, 0 = none */
  from: number;
  /** level that run started at */
  fromLevel: number;
  /** seconds slow in a row */
  slow: number;
  /** frames in them */
  slowFrames: number;
  /** seconds keeping up in a row */
  fast: number;
  /** seconds before the next decision */
  settle: number;
  upDelay: number;
  /** time of the last step up still on probation, 0 = none */
  probeAt: number;
}

/** What HostHidden_TellJoiners reads of a client_t (server.ts). */
export interface HostHiddenClientLike {
  active: boolean;
  spawned: boolean;
  netconnection: { driver: number } | null;
  message: SizeBufLike;
}

/** What HostHidden_TellJoiners reads of svs (server.ts server_static_t). */
export interface HostHiddenServerLike {
  maxclients: number;
  clients: HostHiddenClientLike[] | null;
}

export interface HostHiddenPort {
  conPrintf: (fmt: string, ...args: unknown[]) => void;
  msgWriteByte: (sb: SizeBufLike, c: number) => void;
  msgWriteString: (sb: SizeBufLike, s: string | null | undefined) => void;
  svcPrint: number;
  svs: HostHiddenServerLike | null;
  dynresResetTiming: (st: DynResStateLike) => void;
  dynresState: DynResStateLike;
  dynresSteps: readonly number[];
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

// USERDATA PORT (core hooks for userdata.ts + driver hook for cl_demo.ts)

export const storage_port: StoragePort = {
  comAddVirtualFile: (_name: string, _data: Uint8Array) => {},
  comSetUserFiles: (_files: Map<string, Blob>) => {},
  comSetUserPaks: (_paks: Map<string, Blob>) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  getKeyDest: () => 0,
  keyWriteBindings: () => "",
  cvarWriteVariables: () => "",
  configKey: () => "quake_config",
  gameDirs: () => [],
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
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => {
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
export function UD_KeepDemo(
  name: string,
  data: Uint8Array<ArrayBuffer>,
): void {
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

// HOST_HIDDEN PORT (core/game hooks for browser host_hidden.ts)

export const host_hidden_port: HostHiddenPort = {
  conPrintf: (fmt: string, ...args: unknown[]) => Sys_Printf(fmt, ...args),
  msgWriteByte: (_sb: SizeBufLike, _c: number) => {},
  msgWriteString: (_sb: SizeBufLike, _s: string | null | undefined) => {},
  svcPrint: 8,
  svs: null,
  dynresResetTiming: (_st: DynResStateLike) => {},
  dynresState: {
    level: 0,
    last: 0,
    ema: 0,
    vsync: Infinity,
    blockTime: 0,
    blockFrames: 0,
    held: 0,
    heldMin: 0,
    heldMax: 0,
    from: 0,
    fromLevel: 0,
    slow: 0,
    slowFrames: 0,
    fast: 0,
    settle: 0,
    upDelay: 0,
    probeAt: 0,
  },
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

// URL CONFIG MENU-CVAR PAGES PORT (menu_cvars.ts -> url_config.ts)

/**
 * A row of the Options menu's Advanced pages (menu_cvars.ts), as url_config.ts
 * reads it: a slider (min and max), a choice (values) or a toggle (neither).
 */
export type URLCfgMenuRow =
  | {
    readonly cvar: string;
    readonly min: number;
    readonly max: number;
    readonly values?: undefined;
  }
  | {
    readonly cvar: string;
    readonly min?: undefined;
    readonly values: readonly number[];
  }
  | {
    readonly cvar: string;
    readonly min?: undefined;
    readonly values?: undefined;
  };

/** A page of the Options menu's Advanced pages (menu_cvars.ts) */
export interface URLCfgMenuPage {
  readonly items: readonly URLCfgMenuRow[];
}

let _urlMenuPages: readonly URLCfgMenuPage[] | null = null;
const _urlMenuPageListeners: ((pages: readonly URLCfgMenuPage[]) => void)[] =
  [];

export function URLCfg_RegisterMenuPages(
  pages: readonly URLCfgMenuPage[],
): void {
  _urlMenuPages = pages;
  for (let i = 0; i < _urlMenuPageListeners.length; i++) {
    _urlMenuPageListeners[i](pages);
  }
}

export function URLCfg_OnMenuPages(
  listener: (pages: readonly URLCfgMenuPage[]) => void,
): void {
  _urlMenuPageListeners.push(listener);
  if (_urlMenuPages !== null) {
    listener(_urlMenuPages);
  }
}

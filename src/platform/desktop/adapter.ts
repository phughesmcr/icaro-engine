// Desktop platform adapter (Electron preload bridge -> platform storage/net seams).
// Detects globalThis.__icaroDesktop exposed by desktop/preload.cjs via
// Electron contextBridge, hydrates a synchronous SettingsStore mirror backed
// by async disk IPC, registers a disk-backed StorageStore ("desktop"), applies
// trusted WebTransport cert hashes, and exposes native CLI argv to main.js.

import {
  type SettingsStore,
  Storage_RegisterSettings,
  Storage_RegisterStoreOpener,
  type StorageStore,
  type StorageStoreItem,
} from "../storage_port.ts";
import {
  WT_SetTrustedCertHashes,
  type WTCertHashInput,
} from "../net_framing.ts";
import { Sys_Printf } from "../sys.ts";

export type DesktopRendererOverride = "webgpu" | "webgl" | null;

export interface DesktopBootConfig {
  argv?: readonly string[];
  startupCommands?: readonly string[];
  base?: string | null;
  basedir?: string | null;
  renderer?: DesktopRendererOverride;
  trustedCertHashes?: readonly WTCertHashInput[];
  initialSettings?: Readonly<Record<string, string>>;
}

export interface DesktopSessionConfig {
  readonly argv: readonly string[];
  readonly startupCommands: readonly string[];
  readonly base: string | null;
  readonly basedir: string | null;
  readonly renderer: DesktopRendererOverride;
  readonly trustedCertHashesCount: number;
}

export interface IcaroDesktopBridge {
  getBootConfig(): Promise<DesktopBootConfig>;
  settingsSet(key: string, value: string): Promise<void>;
  settingsRemove(key: string): Promise<void>;
  storeList(): Promise<StorageStoreItem[]>;
  storeGet(key: string): Promise<Uint8Array | ArrayBuffer | null>;
  storePut(key: string, data: Uint8Array): Promise<void>;
  storeRemove(key: string): Promise<void>;
  toggleFullscreen(): Promise<boolean>;
}

let _activeBridge: IcaroDesktopBridge | null = null;
let _bootConfig: DesktopSessionConfig | null = null;
let _pendingSettingsFlush: Promise<void> = Promise.resolve();

function _isValidBridge(value: unknown): value is IcaroDesktopBridge {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.getBootConfig === "function" &&
    typeof candidate.settingsSet === "function" &&
    typeof candidate.settingsRemove === "function" &&
    typeof candidate.storeList === "function" &&
    typeof candidate.storeGet === "function" &&
    typeof candidate.storePut === "function" &&
    typeof candidate.storeRemove === "function" &&
    typeof candidate.toggleFullscreen === "function";
}

function _getGlobalBridge(): IcaroDesktopBridge | null {
  const candidate = (globalThis as Record<string, unknown>).__icaroDesktop;
  return _isValidBridge(candidate) ? candidate : null;
}

function _normalizeStringList(list: readonly string[] | undefined): string[] {
  if (Array.isArray(list) === false) return [];
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (typeof item === "string" && item.length > 0) out.push(item);
  }
  return out;
}

function _normalizeRenderer(value: unknown): DesktopRendererOverride {
  if (value === "webgpu" || value === "webgl") return value;
  return null;
}

function _queueSettingsWrite(op: () => Promise<void>): void {
  _pendingSettingsFlush = _pendingSettingsFlush.then(op).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    Sys_Printf("Desktop settings write failed: %s\n", msg);
  });
}

function _createDesktopSettingsStore(
  bridge: IcaroDesktopBridge,
  initial: Readonly<Record<string, string>> | undefined,
): SettingsStore {
  const mirror = new Map<string, string>();
  if (
    initial !== null && initial !== undefined && typeof initial === "object"
  ) {
    for (const [k, v] of Object.entries(initial)) {
      if (typeof k === "string" && typeof v === "string") {
        mirror.set(k, v);
      }
    }
  }

  return {
    get(key: string): string | null {
      const v = mirror.get(key);
      return v !== undefined ? v : null;
    },
    set(key: string, value: string): void {
      const str = String(value);
      mirror.set(key, str);
      _queueSettingsWrite(() => bridge.settingsSet(key, str));
    },
    remove(key: string): void {
      mirror.delete(key);
      _queueSettingsWrite(() => bridge.settingsRemove(key));
    },
    keys(): string[] {
      return Array.from(mirror.keys());
    },
  };
}

function _createDesktopStorageStore(bridge: IcaroDesktopBridge): StorageStore {
  return {
    kind: "desktop",
    async list(): Promise<StorageStoreItem[]> {
      const items = await bridge.storeList();
      if (Array.isArray(items) === false) return [];
      const out: StorageStoreItem[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (
          item !== null &&
          typeof item === "object" &&
          typeof item.key === "string" &&
          typeof item.size === "number" &&
          Number.isFinite(item.size)
        ) {
          out.push({ key: item.key, size: item.size });
        }
      }
      return out;
    },
    async get(key: string): Promise<Blob | null> {
      const raw = await bridge.storeGet(key);
      if (raw === null || raw === undefined) return null;
      if (raw instanceof Uint8Array) {
        return new Blob([new Uint8Array(raw)]);
      }
      if (raw instanceof ArrayBuffer) {
        return new Blob([new Uint8Array(raw)]);
      }
      return null;
    },
    async put(key: string, data: Blob): Promise<void> {
      const bytes = new Uint8Array(await data.arrayBuffer());
      await bridge.storePut(key, bytes);
    },
    async remove(key: string): Promise<void> {
      await bridge.storeRemove(key);
    },
  };
}

/** Whether a desktop preload bridge is available on globalThis. */
export function Desktop_IsPresent(): boolean {
  return _activeBridge !== null || _getGlobalBridge() !== null;
}

/**
 * Initializes the desktop platform adapter when running inside the Electron
 * desktop host. Call in main.js before Intro_Gate and UD_MountPaks.
 * Returns null when running in a standard browser tab.
 */
export async function Desktop_Init(
  bridgeOverride?: IcaroDesktopBridge | null,
): Promise<DesktopSessionConfig | null> {
  const bridge = bridgeOverride !== undefined ?
    bridgeOverride :
    _getGlobalBridge();
  if (bridge === null || _isValidBridge(bridge) === false) {
    return null;
  }

  const raw = await bridge.getBootConfig();
  const argv = Object.freeze(_normalizeStringList(raw?.argv));
  const startupCommands = Object.freeze(
    _normalizeStringList(raw?.startupCommands),
  );
  const base = typeof raw?.base === "string" && raw.base.length > 0 ?
    raw.base :
    null;
  const basedir = typeof raw?.basedir === "string" && raw.basedir.length > 0 ?
    raw.basedir :
    null;
  const renderer = _normalizeRenderer(raw?.renderer);

  const settingsStore = _createDesktopSettingsStore(
    bridge,
    raw?.initialSettings,
  );
  Storage_RegisterSettings(settingsStore);

  const storageStore = _createDesktopStorageStore(bridge);
  Storage_RegisterStoreOpener(() => Promise.resolve(storageStore));

  let trustedCertHashesCount = 0;
  if (
    Array.isArray(raw?.trustedCertHashes) && raw.trustedCertHashes.length > 0
  ) {
    WT_SetTrustedCertHashes(raw.trustedCertHashes);
    trustedCertHashesCount = raw.trustedCertHashes.length;
  }

  _activeBridge = bridge;
  _bootConfig = Object.freeze({
    argv,
    startupCommands,
    base,
    basedir,
    renderer,
    trustedCertHashesCount,
  });

  return _bootConfig;
}

/** Returns the initialized desktop session config, or null in a browser tab. */
export function Desktop_GetBootConfig(): DesktopSessionConfig | null {
  return _bootConfig;
}

/** Returns native CLI argv supplied by the desktop host, or null. */
export function Desktop_GetArgv(): readonly string[] | null {
  if (_bootConfig === null || _bootConfig.argv.length === 0) return null;
  return _bootConfig.argv;
}

/** Returns trusted CLI startup commands (+map, +cvar, etc.) from desktop host. */
export function Desktop_GetStartupCommands(): readonly string[] {
  return _bootConfig !== null ? _bootConfig.startupCommands : [];
}

/** Returns the desktop CLI renderer override, or null for auto. */
export function Desktop_GetRenderer(): DesktopRendererOverride {
  return _bootConfig !== null ? _bootConfig.renderer : null;
}

/** Requests a fullscreen toggle from the desktop window host. */
export async function Desktop_ToggleFullscreen(): Promise<boolean> {
  if (_activeBridge === null) return false;
  return await _activeBridge.toggleFullscreen();
}

/** Awaits completion of queued async settings IPC writes. */
export function Desktop_FlushSettings(): Promise<void> {
  return _pendingSettingsFlush;
}

/** Resets desktop adapter registrations (for tests). */
export function Desktop_Reset(): void {
  _activeBridge = null;
  _bootConfig = null;
  _pendingSettingsFlush = Promise.resolve();
  Storage_RegisterSettings(null);
  Storage_RegisterStoreOpener(null);
  WT_SetTrustedCertHashes(null);
}

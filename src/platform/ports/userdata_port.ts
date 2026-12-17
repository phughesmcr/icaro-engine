// Origin: Icaro
// Userdata port: core hooks for userdata.ts and the demo driver for
// demo.ts.
// The realm's wiring (src/wire/) installs storagePort and _userdataDriver.
// UserdataDriver.openStore names StorageStore. That type stays in
// storage_port.ts with the opener, so this import is type-only.

import { sysPrintf } from "../sys.ts";
import type { StorageStore } from "./storage_port.ts";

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
  /** Forgets slot as the running server's last save, which autoload loads */
  invalidateSave: (slot: string) => void;
}

export interface UserdataDriver {
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => void;
  openStore: (() => Promise<StorageStore | null>) | null;
}

// USERDATA PORT (core hooks for userdata.ts + driver hook for demo.ts)

export const storageDefaults: Readonly<StoragePort> = Object.freeze({
  comAddVirtualFile: (_name: string, _data: Uint8Array) => {},
  comSetUserFiles: (_files: Map<string, Blob>) => {},
  comSetUserPaks: (_paks: Map<string, Blob>) => {},
  conPrintf: (fmt: string, ...args: unknown[]) => sysPrintf(fmt, ...args),
  cbufAddText: (_text: string) => {},
  cmdAddCommand: (_name: string, _fn: () => void) => {},
  getKeyDest: () => 0,
  keyWriteBindings: () => "",
  cvarWriteVariables: () => "",
  configKey: () => "quake_config",
  gameDirs: () => [],
  invalidateSave: (_slot: string) => {},
});

export const storagePort: StoragePort = { ...storageDefaults };

/** Installs the whole port. */
export function storageInstall(port: StoragePort): void {
  Object.assign(storagePort, port);
}

export const userdataDefaults: Readonly<UserdataDriver> = Object.freeze({
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => {
    const demo = name.endsWith(".dem") ? name : name + ".dem";
    storagePort.comAddVirtualFile(name, data);
    storagePort.comAddVirtualFile(demo, data);
  },
  openStore: null,
});

const _userdataDriver: UserdataDriver = { ...userdataDefaults };

/** The userdata callbacks installed. */
export function userdataDriverRecord(): Readonly<UserdataDriver> {
  return _userdataDriver;
}

/** Installs the whole driver. */
export function userdataInstall(driver: UserdataDriver): void {
  Object.assign(_userdataDriver, driver);
}

/** Keeps a recorded demo via the registered userdata store (if any). */
export function udKeepDemo(
  name: string,
  data: Uint8Array<ArrayBuffer>,
): void {
  _userdataDriver.keepDemo(name, data);
}

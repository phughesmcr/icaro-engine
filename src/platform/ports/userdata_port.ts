// Origin: Icaro
// Userdata port: core hooks for userdata.ts and the demo driver for
// demo.ts (docs/archive/architecture-plan-2026-11.md step 11, P5).
// Registered hooks live on storagePort and _userdataDriver, once.
// UserdataDriver.openStore names StorageStore. That type stays in
// storage_port.ts with the opener, so this import is type-only.

import { sysPrintf } from "../sys.ts";
import type { StorageStore } from "./storage_port.ts";
import { portRegister } from "./port_register.ts";

interface StoragePort {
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

interface UserdataDriver {
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => void;
  openStore: (() => Promise<StorageStore | null>) | null;
}

// USERDATA PORT (core hooks for userdata.ts + driver hook for demo.ts)

export const storagePort: StoragePort = {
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
};

export function storageRegisterPort(hooks: Partial<StoragePort>): void {
  portRegister(storagePort, hooks);
}

const _userdataDriver: UserdataDriver = {
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => {
    const demo = name.endsWith(".dem") ? name : name + ".dem";
    storagePort.comAddVirtualFile(name, data);
    storagePort.comAddVirtualFile(demo, data);
  },
  openStore: null,
};

/** The userdata callbacks, for tools/wiring_snapshot.ts. */
export function userdataDriverRecord(): Readonly<UserdataDriver> {
  return _userdataDriver;
}

export function storageRegisterUserdata(
  driver: Partial<UserdataDriver>,
): void {
  if (driver.keepDemo !== undefined) _userdataDriver.keepDemo = driver.keepDemo;
  if (driver.openStore !== undefined) {
    _userdataDriver.openStore = driver.openStore;
  }
}

/** Keeps a recorded demo via the registered userdata store (if any). */
export function udKeepDemo(
  name: string,
  data: Uint8Array<ArrayBuffer>,
): void {
  _userdataDriver.keepDemo(name, data);
}

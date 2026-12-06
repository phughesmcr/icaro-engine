// Origin: Icaro
// Userdata port: core hooks for userdata.ts and the demo driver for
// cl_demo.ts (docs/archive/architecture-plan-2026-11.md step 11, P5).
// Registered hooks live on storage_port and _userdataDriver, once.
// UserdataDriver.openStore names StorageStore. That type stays in
// storage_port.ts with the opener, so this import is type-only.

import { Sys_Printf } from "./sys.ts";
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
}

export interface UserdataDriver {
  keepDemo: (name: string, data: Uint8Array<ArrayBuffer>) => void;
  openStore: (() => Promise<StorageStore | null>) | null;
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

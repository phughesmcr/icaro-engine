/**
 * Thin C-API facade for 2021 rerelease localization (`LOC_*`), owning
 * `defaultLocalization` (`src/core/common/loc_store.ts`) wired to `COM_LoadFile`,
 * `Sys_GetPreferredLanguages`, `Cvar_RegisterVariable`, and console printers.
 *
 * Origin: Ironwail Quake/common.c
 *
 * @module
 */

import { Sys_GetPreferredLanguages } from "../platform/sys.ts";
import { Con_DPrintf, Con_Printf } from "./common/con_print.ts";
import {
  LocalizationStore,
  type LocalizationStoreOptions,
  type LocFileLoader,
  UTF8_ToQuake,
} from "./common/loc_store.ts";
import { Cvar_RegisterVariable } from "./console/cvar.ts";
import { COM_LoadFile } from "./pak.ts";

export {
  LocalizationStore,
  type LocalizationStoreOptions,
  type LocFileLoader,
  UTF8_ToQuake,
};

/**
 * Single default `LocalizationStore` instance backing the C-named `LOC_*`
 * facade functions.
 */
export const defaultLocalization: LocalizationStore = new LocalizationStore({
  loadFile: COM_LoadFile,
  preferredLanguages: Sys_GetPreferredLanguages,
  registerCvar: Cvar_RegisterVariable,
  conPrintf: Con_Printf,
  conDPrintf: Con_DPrintf,
});

/** Clears existing localization entries and loads strings from `file`. */
export function LOC_LoadFile(file: string | null): boolean {
  return defaultLocalization.loadFile(file);
}

/** Merges mod localization overrides from `file` into the loaded table. */
export function LOC_LoadModFile(file: string | null): boolean {
  return defaultLocalization.loadModFile(file);
}

/** Loads the active language's localization table, falling back to English. */
export function LOC_Load(): void {
  defaultLocalization.load();
}

/** Detects the preferred Quake language name from system/browser preferences. */
export function LOC_GetSystemLanguage(): string {
  return defaultLocalization.getSystemLanguage();
}

/** Updates the active language from the `language` cvar and reloads strings. */
export function LOC_Language_f(): void {
  defaultLocalization.languageChanged();
}

/** Registers the `language` cvar and loads the initial localization table. */
export function LOC_Init(): void {
  defaultLocalization.init();
}

/** Clears loaded localization entries and resets initialization state. */
export function LOC_Shutdown(): void {
  defaultLocalization.shutdown();
}

/** Looks up a `$key` localization entry, returning `null` if absent. */
export function LOC_GetRawString(key: string | null): string | null {
  return defaultLocalization.getRawString(key);
}

/** Looks up a `$key` localization entry, falling back to `key` if absent. */
export function LOC_GetString(key: string): string {
  return defaultLocalization.getString(key);
}

/** Returns true if `str` contains `{n}` localization placeholders while entries are loaded. */
export function LOC_HasPlaceholders(str: string): boolean {
  return defaultLocalization.hasPlaceholders(str);
}

/** Formats `format` by substituting `{n}` placeholders via `getarg_fn`. */
export function LOC_Format<T = unknown>(
  format: string,
  getarg_fn: (argindex: number, userdata: T) => string,
  userdata: T,
): string {
  return defaultLocalization.format(format, getarg_fn, userdata);
}

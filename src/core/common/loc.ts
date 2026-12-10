/**
 * Thin C-API facade for 2021 rerelease localization (`LOC_*`), owning
 * `defaultLocalization` (`src/core/common/loc_store.ts`) wired to `COM_LoadFile`,
 * `Sys_GetPreferredLanguages`, `cvarRegisterVariable`, and console printers.
 *
 * Origin: Ironwail Quake/common.c
 *
 * @module
 */

import { Sys_GetPreferredLanguages } from "../../platform/sys.ts";
import { conDPrintf, conPrintf } from "./con_print.ts";
import { LocalizationStore } from "./loc_store.ts";
import { cvarRegisterVariable } from "../console/cvar.ts";
import { COM_LoadFile } from "../pak/pak.ts";

/**
 * Single default `LocalizationStore` instance backing the C-named `LOC_*`
 * facade functions.
 */
export const defaultLocalization: LocalizationStore = new LocalizationStore({
  loadFile: COM_LoadFile,
  preferredLanguages: Sys_GetPreferredLanguages,
  registerCvar: cvarRegisterVariable,
  conPrintf,
  conDPrintf,
});

/**
 * Clears existing localization entries and loads strings from `file`.
 * @see QuakeSpasm Quake/common.c LOC_LoadFile
 */
export function locLoadFile(file: string | null): boolean {
  return defaultLocalization.loadFile(file);
}

/** Merges mod localization overrides from `file` into the loaded table. */
export function locLoadModFile(file: string | null): boolean {
  return defaultLocalization.loadModFile(file);
}

/**
 * Loads the active language's localization table, falling back to English.
 * @see Ironwail Quake/common.c LOC_Load
 */
export function locLoad(): void {
  defaultLocalization.load();
}

/**
 * Detects the preferred Quake language name from system/browser preferences.
 * @see Ironwail Quake/common.c LOC_GetSystemLanguage
 */
export function locGetSystemLanguage(): string {
  return defaultLocalization.getSystemLanguage();
}

/**
 * Updates the active language from the `language` cvar and reloads strings.
 * @see Ironwail Quake/common.c LOC_Language_f
 */
export function locLanguageF(): void {
  defaultLocalization.languageChanged();
}

/**
 * Registers the `language` cvar and loads the initial localization table.
 * @see QuakeSpasm Quake/common.c LOC_Init
 */
export function locInit(): void {
  defaultLocalization.init();
}

/**
 * Clears loaded localization entries and resets initialization state.
 * @see QuakeSpasm Quake/common.c LOC_Shutdown
 */
export function locShutdown(): void {
  defaultLocalization.shutdown();
}

/**
 * Looks up a `$key` localization entry, returning `null` if absent.
 * @see QuakeSpasm Quake/common.c LOC_GetRawString
 */
export function locGetRawString(key: string | null): string | null {
  return defaultLocalization.getRawString(key);
}

/**
 * Looks up a `$key` localization entry, falling back to `key` if absent.
 * @see QuakeSpasm Quake/common.c LOC_GetString
 */
export function locGetString(key: string): string {
  return defaultLocalization.getString(key);
}

/**
 * Returns true if `str` contains `{n}` localization placeholders while entries are loaded.
 * @see QuakeSpasm Quake/common.c LOC_HasPlaceholders
 */
export function locHasPlaceholders(str: string): boolean {
  return defaultLocalization.hasPlaceholders(str);
}

/**
 * Formats `format` by substituting `{n}` placeholders via `getArgFn`.
 * @see QuakeSpasm Quake/common.c LOC_Format
 */
export function locFormat<T = unknown>(
  format: string,
  getArgFn: (argindex: number, userdata: T) => string,
  userdata: T,
): string {
  return defaultLocalization.format(format, getArgFn, userdata);
}

/**
 * Localization state (`locState`): the `$key` string table, the active
 * language, and the `"language"` cvar. A fresh state is the just-started
 * state. Imports only types so any module can import it without altering
 * module load order.
 *
 * Origin: Ironwail Quake/common.c
 *
 * @module
 */

import type { Cvar } from "./cvar_registry.ts";

/** The 2021 rerelease localization table (Ironwail `common.c`). */
export interface LocState {
  /** Loaded `$key` strings, keyed without the `$`. */
  entries: Map<string, string>;
  /** The `"language"` cvar, or `null` before `locInit`. */
  languageVar: Cvar | null;
  /** The active Quake language name (e.g. `"english"`). */
  userLang: string;
  /** True between `locInit` and `locShutdown`. */
  initialized: boolean;
  /** The `"language"` cvar's string when the table was last loaded. */
  cvarString: string | null;
}

/** Creates a fresh, default-initialised `LocState`. */
export function createLocState(): LocState {
  return {
    entries: new Map(),
    languageVar: null,
    userLang: "english",
    initialized: false,
    cvarString: null,
  };
}

/** The localization state. */
export const locState: LocState = createLocState();

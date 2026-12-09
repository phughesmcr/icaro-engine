/**
 * Shared cvar registry state (`cvar_state`), exposing the `cvar_vars` global
 * from `cvar.c` / `cvar.h` on one object under its C name. Imports only types
 * so `cmd.ts`, `cvar.ts`, and `console.ts` can import it without altering
 * module load order or creating import cycles.
 *
 * Origin: WinQuake/cvar.c; WinQuake/cvar.h
 *
 * @module
 */

import type { cvar_t } from "./cvar_registry.ts";

/** Cvar registry state (WinQuake `cvar.h` / `cvar.c`). */
export interface cvar_state_t {
  /** Registered cvars keyed by exact name (insertion order is oldest first). */
  cvar_vars: Map<string, cvar_t>;
}

/** Creates a fresh, empty `cvar_state_t` instance for isolated console systems. */
export function createCvarState(): cvar_state_t {
  return {
    cvar_vars: new Map(),
  };
}

/** The cvar state (WinQuake cvar.h / cvar.c globals). */
export const cvar_state: cvar_state_t = createCvarState();

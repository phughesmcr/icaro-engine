/**
 * Shared cvar registry state (`cvarState`), exposing the `cvarVars` global
 * from `cvar.c` / `cvar.h` on one object. Imports only types
 * so `cmd.ts`, `cvar.ts`, and `console.ts` can import it without altering
 * module load order or creating import cycles.
 *
 * Origin: WinQuake/cvar.c; WinQuake/cvar.h
 *
 * @module
 */

import type { Cvar } from "./cvar_registry.ts";

/** Cvar registry state (WinQuake `cvar.h` / `cvar.c`). */
export interface CvarState {
  /**
   * Registered cvars keyed by exact name (insertion order is oldest first).
   * @see WinQuake/cvar.c cvar_vars
   */
  cvarVars: Map<string, Cvar>;
}

/** Creates a fresh, empty `CvarState` instance for isolated console systems. */
export function createCvarState(): CvarState {
  return {
    cvarVars: new Map(),
  };
}

/** The cvar state (WinQuake cvar.h / cvar.c globals). */
export const cvarState: CvarState = createCvarState();

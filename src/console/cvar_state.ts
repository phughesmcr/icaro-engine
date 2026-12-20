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

/**
 * Web-only: what a cvar's value overlays hold, while one is over the player's.
 * A cvar has a record only while an overlay is active.
 */
export interface CvarOverlay {
  /** The player's value: what `writeVariables` emits, whatever is shown. */
  player: string;
  /** A URL parameter's value is shown (or under a server's). */
  url: boolean;
  /** A remote server's change is shown: the value to put back on disconnect. */
  server: string | null;
  /** `setTemporary`'s value is shown: the value to put back. */
  temporary: string | null;
}

/** Cvar registry state (WinQuake `cvar.h` / `cvar.c`). */
export interface CvarState {
  /**
   * Registered cvars keyed by exact name (insertion order is oldest first).
   * @see WinQuake/cvar.c cvar_vars
   */
  cvarVars: Map<string, Cvar>;
  /**
   * Deviation (web-only, no C equivalent): a record for each cvar a remote
   * server changed through svc_stufftext, a URL parameter set for this page
   * load, or setTemporary changed.
   */
  overlays: Map<string, CvarOverlay>;
  /** Broadcasts `server`-flagged cvar changes to clients, or null. */
  serverBroadcast: ((msg: string) => void) | null;
  /** Called when an `autocvar`-flagged cvar changes (`progs_init.ts`), or null. */
  autocvarChanged: ((variable: Cvar) => void) | null;
  /** Web-only: called when any cvar's value changes (the server Worker's mirror), or null. */
  changeListener: ((variable: Cvar) => void) | null;
}

/** Creates a fresh, empty `CvarState` instance (the shared one is created below). */
export function createCvarState(): CvarState {
  return {
    cvarVars: new Map(),
    overlays: new Map(),
    serverBroadcast: null,
    autocvarChanged: null,
    changeListener: null,
  };
}

/** The cvar state (WinQuake cvar.h / cvar.c globals). */
export const cvarState: CvarState = createCvarState();

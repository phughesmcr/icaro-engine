// Origin: WinQuake/cvar.c; WinQuake/cvar.h
// The cvar global cvar.c defines and cvar.h extern's. In C it is a plain
// global; here it is the field of one object cvar.ts owns, under the C name,
// so the code still reads against the reference.
//
// This module imports only types, so cmd.ts, cvar.ts and console.ts can
// import it without changing which modules load, or in which order.

import type { cvar_t } from "./cvar.ts";

/** Cvar registry state (WinQuake `cvar.h` / `cvar.c`). */
export interface cvar_state_t {
  /** Registered cvars keyed by exact name (insertion order is oldest first). */
  cvar_vars: Map<string, cvar_t>;
}

/** The cvar state (WinQuake cvar.h / cvar.c globals). */
export const cvar_state: cvar_state_t = {
  cvar_vars: new Map(),
};

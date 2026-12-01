// The cvar global cvar.c defines and cvar.h extern's. In C it is a plain
// global; here it is the field of one object cvar.js owns, under the C name,
// so the code still reads against the reference.
//
// This module imports only types, so cmd.js and cvar.js (which import each
// other) and console.js can import it without joining that cycle or changing
// which modules load, or in which order.

import type { cvar_t } from "./cvar.js";

export interface cvar_state_t {
  /** the registered cvars, newest first (Cvar_FindVar looks them up by map) */
  cvar_vars: cvar_t | null;
}

/** The cvar state (WinQuake cvar.h / cvar.c globals). */
export const cvar_state: cvar_state_t = {
  cvar_vars: null,
};

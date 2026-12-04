// The menu globals menu.c defines. In C each is a plain global; here they are
// the fields of one object menu.ts owns, under the C names, so the code still
// reads against the reference.
//
// This module imports only a type (erased when run), so menu.ts, the client
// modules it shares a cycle with, and the tests can all import it without
// joining that cycle or changing which modules load, or in which order. The
// object is plain data, every field initialised here in a fixed order and none
// behind an accessor.
// The key handlers change m_state mid-event, so code reads it afresh.

import type { m_state_t } from "./menu.ts";

export interface menu_state_t {
  /** the menu showing: m_none, m_main, ... (menu.ts) */
  m_state: m_state_t;
  /** play the menu-entry sound on the next M_Draw */
  m_entersound: boolean;
}

/** The menu state (WinQuake menu.c globals). */
export const menu_state: menu_state_t = {
  m_state: 0, // m_none (menu.ts); a literal, so menu.ts isn't loaded
  m_entersound: false,
};

// The menu globals menu.c defines. In C each is a plain global; here they are
// the fields of one object menu.ts owns, under the C names, so the code still
// reads against the reference.
//
// This module imports only a type (erased when run), so menu.ts, the client
// modules it shares a cycle with, and the tests can all import it without
// joining that cycle or changing which modules load, or in which order.
// menu_state is plain data, every field initialised here in a fixed order and
// none behind an accessor. The key handlers change m_state mid-event, so code
// reads it afresh.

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

/**
 * What a menu screen calls back in menu.ts: the menu it returns to, and the
 * input dispatch. In C the menus call each other directly; here the screens
 * go through this object, so that one in a file of its own needn't import
 * menu.ts, which imports it.
 */
export interface menu_calls_t {
  M_Menu_Main_f: () => void;
  M_Menu_SinglePlayer_f: () => void;
  M_Menu_Options_f: () => void;
  M_Keydown: (key: number) => void;
  /** the row under the mouse takes the cursor, after a list has scrolled */
  M_UpdateHover: () => void;
}

function M_NotRegistered(): never {
  throw new Error("menu_calls: menu.ts isn't loaded");
}

/** menu.ts fills it as it loads (M_RegisterMenuCalls). */
export const menu_calls: menu_calls_t = {
  M_Menu_Main_f: M_NotRegistered,
  M_Menu_SinglePlayer_f: M_NotRegistered,
  M_Menu_Options_f: M_NotRegistered,
  M_Keydown: M_NotRegistered,
  M_UpdateHover: M_NotRegistered,
};

export function M_RegisterMenuCalls(calls: menu_calls_t): void {
  Object.assign(menu_calls, calls);
}

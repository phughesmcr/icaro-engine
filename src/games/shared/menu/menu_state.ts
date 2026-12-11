// Origin: WinQuake/menu.c; WinQuake/menu.h; Ironwail Quake/menu.c
// what the menu files share
//
// The menu states, the globals of menu.c that more than one file uses, and what
// a menu screen is made of. In C each global is a plain one; here they are the
// fields of one object, under the C names, so the code still reads against the
// reference.
//
// This module imports only key_state.ts, which imports nothing, so the
// menu files and the tests can all import it without changing which modules
// load, or in which order.
// menu_state is plain data, every field initialised here in a fixed order and
// none behind an accessor. The key handlers change m_state mid-event, so code
// reads it afresh.

import { keyState } from "../../../core/keys/key_state.ts";
import { type keydest_t } from "../../../platform/ports/input_port.ts";

// MENU STATES

export const m_none = 0;
export const m_main = 1;
export const m_singleplayer = 2;
export const m_load = 3;
export const m_save = 4;
export const m_multiplayer = 5;
export const m_setup = 6;
export const m_net = 7;
export const m_options = 8;
export const m_video = 9;
export const m_keys = 10;
export const m_help = 11;
export const m_quit = 12;
export const m_serialconfig = 13;
export const m_modemconfig = 14;
export const m_lanconfig = 15;
export const m_gameoptions = 16;
export const m_search = 17;
export const m_slist = 18;
export const m_credits = 19;
export const m_touch = 20;
export const m_advanced = 21; // web-only: the Advanced page list
export const m_advpage = 22; // web-only: one Advanced page
export const m_maps = 23; // Ironwail's Levels menu
export const m_mods = 24; // Ironwail's Mods menu

// The agent's names for the menus. A state with none is reported as its number.
const MENU_NAMES: Record<number, string | undefined> = {
  [m_none]: "none",
  [m_main]: "main",
  [m_singleplayer]: "singleplayer",
  [m_load]: "load",
  [m_save]: "save",
  [m_multiplayer]: "multiplayer",
  [m_setup]: "setup",
  [m_net]: "net",
  [m_options]: "options",
  [m_video]: "video",
  [m_keys]: "keys",
  [m_help]: "help",
  [m_quit]: "quit",
  [m_lanconfig]: "lanconfig",
  [m_gameoptions]: "gameoptions",
  [m_search]: "search",
  [m_slist]: "serverlist",
  [m_credits]: "credits",
  [m_touch]: "touch",
  [m_advanced]: "advanced",
  [m_advpage]: "advanced_page",
  [m_maps]: "maps",
  [m_mods]: "mods",
};

/** The agent's name for a menu state (M_AgentState). */
export function M_MenuName(state: number): string {
  return MENU_NAMES[state] ?? String(state);
}

/** A value of menu_state.m_state. */
export type m_state_t =
  | typeof m_none
  | typeof m_main
  | typeof m_singleplayer
  | typeof m_load
  | typeof m_save
  | typeof m_multiplayer
  | typeof m_setup
  | typeof m_net
  | typeof m_options
  | typeof m_video
  | typeof m_keys
  | typeof m_help
  | typeof m_quit
  | typeof m_serialconfig
  | typeof m_modemconfig
  | typeof m_lanconfig
  | typeof m_gameoptions
  | typeof m_search
  | typeof m_slist
  | typeof m_credits
  | typeof m_touch
  | typeof m_advanced
  | typeof m_advpage
  | typeof m_maps
  | typeof m_mods;

export interface menu_state_t {
  /** the menu showing: m_none, m_main, ... */
  m_state: m_state_t;
  /** play the menu-entry sound on the next M_Draw */
  m_entersound: boolean;
  /** the menu a failed connection goes back to, if m_return_onerror */
  m_return_state: m_state_t;
  m_return_onerror: boolean;
  /** why it failed, or why a room menu refused */
  m_return_reason: string;
  /** the keys menu takes the next key as a binding */
  bind_grab: boolean;
  /** the key the last grab bound; its autorepeats are dropped */
  bind_grab_key: number;
  /**
   * not in C: when the last yes/no prompt (SCR_ModalMessage, the quit menu)
   * opened, for M_TouchInput and M_Quit_Touch
   */
  m_modal_time: number;
}

/** The menu state (WinQuake menu.c globals). */
export const menu_state: menu_state_t = {
  m_state: m_none,
  m_entersound: false,
  m_return_state: m_none,
  m_return_onerror: false,
  m_return_reason: "",
  bind_grab: false,
  bind_grab_key: -1,
  m_modal_time: 0,
};

/** Seconds after m_modal_time that a tap can't answer the prompt */
export const MODAL_TOUCH_DELAY = 0.5;

export function getKeyDest(): keydest_t {
  return keyState.keyDest;
}

export function setKeyDest(val: keydest_t): void {
  keyState.keyDest = val;
}

// MENU ROWS
//
// Web-only: the open menu as text, for the agent API (Agent_MenuItems) and for
// anything that mirrors the menu outside the canvas. Built on demand, so a
// caller that polls should not do it every frame.

/** What Enter or left/right does to a row. */
export type MenuRowKind = "button" | "toggle" | "slider" | "choice" | "binding";

/** One row of the open menu. */
export interface MenuRow {
  /**
   * "menu.row" in [a-z0-9_] (safe in a DOM id), stable across releases and
   * independent of the row's position
   */
  id: string;
  /** the visible text (for a menu drawn as pictures, the words in them) */
  label: string;
  kind: MenuRowKind;
  /**
   * What the row shows: "on" or "off", a slider's position in percent (an
   * Advanced page's: its number), a choice's name, the bound keys ("???" for
   * none), or null.
   */
  value: string | null;
}

export function M_Row(
  id: string,
  label: string,
  kind: MenuRowKind = "button",
  value: string | null = null,
): MenuRow {
  return { id: id, label: label.trim(), kind: kind, value: value };
}

export function M_OnOff(on: boolean): "on" | "off" {
  return on ? "on" : "off";
}

export function M_Percent(r: number): string {
  return Math.round(Math.min(Math.max(r, 0), 1) * 100) + "%";
}

// MENU SCREENS
//
// One record per m_state: what the dispatchers in menu_dispatch.ts (menu.c's
// M_Keydown and M_Draw switches, and the port's mouse, touch and agent ones) do for it. A
// state without a member does nothing there.

export interface MenuScreen {
  draw?: () => void;
  key?: (key: number) => void;
  /** the cursor row at menu y, or -1 */
  rowAt: (vy: number, slack: number) => number;
  /**
   * the row under the mouse takes the cursor; M_TouchSelectFirst uses it too,
   * and relies on cursor() to tell whether it did
   */
  hover?: (row: number) => void;
  /** a tap or click on a row */
  click?: (row: number, vx: number) => void;
  /** a tap or click anywhere on a screen that picks no row */
  clickPage?: (vx: number, vy: number) => void;
  /** the mouse is at a point, on a screen whose choices aren't rows */
  hoverAt?: (vx: number, vy: number) => void;
  /**
   * a tap or click on what scrolls the list (the "more" rows, a scrollbar);
   * true when it was one
   */
  clickScroll?: (vx: number, vy: number) => boolean;
  /**
   * the mouse wheel: "keys" passes it to key(), "off" drops it. Without it the
   * wheel moves the cursor
   */
  wheel?: "keys" | "off";
  cursor?: () => number;
  /** rows under 20 units apart: a tap on another row only selects it */
  dense?: boolean;
  /** the rows as text (M_MenuRows) */
  rows?: () => MenuRow[];
}

function M_NoRowAt() {
  return -1;
}

export function M_Screen(members: Partial<MenuScreen> = {}): MenuScreen {
  return { rowAt: M_NoRowAt, ...members };
}

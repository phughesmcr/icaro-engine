// Origin: WinQuake/menu.c; WinQuake/menu.h; Ironwail Quake/menu.c
// what the menu files share
//
// The menu states, the globals of menu.c that more than one file uses, and what
// a menu screen is made of. In C each global is a plain one; here they are the
// fields of one object, each citing its C global, so the code still reads against
// the reference.
//
// This module imports only key_state.ts, which imports nothing, so the
// menu files and the tests can all import it without changing which modules
// load, or in which order.
// menuState is plain data, every field initialised here in a fixed order and
// none behind an accessor. The key handlers change mState mid-event, so code
// reads it afresh.

import { keyState } from "../../console/keys/key_state.ts";
import { type KeyDest } from "../../platform/key_codes.ts";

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
export const m_invite = 25; // web-only: the room's link to share
export const m_players = 26; // web-only: the host removes a player
export const m_joinfailed = 27; // web-only: a room join failed, what next
export const m_skill = 28; // Ironwail's Skill menu, after a map is chosen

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
  [m_invite]: "invite",
  [m_players]: "players",
  [m_joinfailed]: "joinfailed",
  [m_skill]: "skill",
};

/** The agent's name for a menu state (mAgentState). */
export function mMenuName(state: number): string {
  return MENU_NAMES[state] ?? String(state);
}

/** A value of menuState.mState. */
export type MState =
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
  | typeof m_mods
  | typeof m_invite
  | typeof m_players
  | typeof m_joinfailed
  | typeof m_skill;

interface MenuState {
  /**
   * the menu showing: m_none, m_main, ...
   * @see WinQuake/menu.c m_state
   */
  mState: MState;
  /**
   * play the menu-entry sound on the next mDraw
   * @see WinQuake/menu.c m_entersound
   */
  mEntersound: boolean;
  /**
   * the menu a failed connection goes back to, if mReturnOnerror
   * @see WinQuake/menu.c m_return_state
   */
  mReturnState: MState;
  /** @see WinQuake/menu.c m_return_onerror */
  mReturnOnerror: boolean;
  /**
   * why it failed, or why a room menu refused
   * @see WinQuake/menu.c m_return_reason
   */
  mReturnReason: string;
  /**
   * the keys menu takes the next key as a binding
   * @see WinQuake/menu.c bind_grab
   */
  bindGrab: boolean;
  /** the key the last grab bound; its autorepeats are dropped */
  bindGrabKey: number;
  /**
   * not in C: when the last yes/no prompt (SCR_ModalMessage, the quit menu)
   * opened, for mTouchInput and mQuitTouch
   */
  mModalTime: number;
}

/** The menu state (WinQuake menu.c globals). */
export const menuState: MenuState = {
  mState: m_none,
  mEntersound: false,
  mReturnState: m_none,
  mReturnOnerror: false,
  mReturnReason: "",
  bindGrab: false,
  bindGrabKey: -1,
  mModalTime: 0,
};

/** Seconds after mModalTime that a tap can't answer the prompt */
export const MODAL_TOUCH_DELAY = 0.5;

export function getKeyDest(): KeyDest {
  return keyState.keyDest;
}

export function setKeyDest(val: KeyDest): void {
  keyState.keyDest = val;
}

// MENU ROWS
//
// Web-only: the open menu as text, for the agent API (Agent_MenuItems) and for
// anything that mirrors the menu outside the canvas. Built on demand, so a
// caller that polls should not do it every frame.

/**
 * What a row is, and so what its value means (game_module.ts
 * ClientMenuRowKind has the same values):
 * - button: Enter acts, or the row is a line of text that does nothing;
 *   value is null, or what the row shows beside its label (a save slot's
 *   comment, a level's title)
 * - toggle: value is "on" or "off"
 * - choice: value is the choice's name
 * - binding: value is the bound keys, "???" for none
 * - slider: value is the position, in the setting's own units, from min (the
 *   left end) to max (the right end); max is below min where the setting
 *   falls as the slider rises (Brightness, which lowers gamma).
 *   A slider whose screen prints its value as text (the Advanced pages)
 *   carries that text, with min and max null
 * - pic: the row is a picture; value is its pak path
 * - text: value is the string; caret is where typing goes while the row
 *   takes it, else null
 */
export type MenuRowKind =
  | "button"
  | "toggle"
  | "slider"
  | "choice"
  | "binding"
  | "pic"
  | "text";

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
  /** what the row shows, by kind (MenuRowKind), or null */
  value: string | null;
  /** a slider's left end, else null */
  min: number | null;
  /** a slider's right end, else null */
  max: number | null;
  /** a text row's typing position, 0 to value.length, else null */
  caret: number | null;
}

export function mRow(
  id: string,
  label: string,
  kind: MenuRowKind = "button",
  value: string | null = null,
): MenuRow {
  return {
    id: id,
    label: label.trim(),
    kind: kind,
    value: value,
    min: null,
    max: null,
    caret: null,
  };
}

// Drops float noise (0.1 * 3 = 0.30000000000000004), to 4 decimals as the
// Advanced pages show their numbers
function mRowNumber(v: number): string {
  return String(Math.round(v * 1e4) / 1e4);
}

/**
 * A slider row at fraction r (0 to 1, clamped as mDrawSlider clamps) of the
 * way from min to max
 */
export function mSliderRow(
  id: string,
  label: string,
  r: number,
  min: number,
  max: number,
): MenuRow {
  const row = mRow(id, label, "slider");
  const f = r >= 0 ? (r <= 1 ? r : 1) : 0; // also catches NaN
  row.value = mRowNumber(min + f * (max - min));
  row.min = min;
  row.max = max;
  return row;
}

/** A text row; caret is null when the row doesn't take typing now */
export function mTextRow(
  id: string,
  label: string,
  text: string,
  caret: number | null,
): MenuRow {
  const row = mRow(id, label, "text", text);
  row.caret = caret;
  return row;
}

/** A picture row: path is the picture's pak path */
export function mPicRow(id: string, label: string, path: string): MenuRow {
  return mRow(id, label, "pic", path);
}

export function mOnOff(on: boolean): "on" | "off" {
  return on ? "on" : "off";
}

/** A row id's part from free text: lower case, [a-z0-9_] */
export function mRowSlug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") ||
    "_";
}

// MENU SCREENS
//
// One record per m_state: what the dispatchers in dispatch.ts (menu.c's
// M_Keydown and M_Draw switches, and the port's mouse, touch and agent ones) do for it. A
// state without a member does nothing there.

/**
 * A menu as rows tall enough for a finger (big_rows.ts), shown while the menu
 * takes taps. Keys and clicks still go to the screen's own members, and a tap on
 * a row acts at once.
 */
export interface BigRows {
  /** the rows, in cursor order; those past the cursor's take taps only */
  count: () => number;
  /** draws a row's text, y being the top of a line in its middle */
  drawRow: (row: number, y: number) => void;
  /** the title's picture, a pak path */
  pic?: () => string;
  /** the title as text, without a picture */
  title?: () => string;
  /** the plaque at the left, which the rows then keep clear of */
  plaque?: boolean;
  /** false for a row that takes no cursor, tap or click (a gap); without it all do */
  selectable?: (row: number) => boolean;
  /** where the arrow at the cursor row goes; without it, Quake's turning dot */
  cursorX?: number;
  /** what goes under the rows, and the height it needs */
  drawFooter?: (y: number) => void;
  footerHeight?: number;
  /** for a mouse too */
  always?: boolean;
}

export interface MenuScreen {
  draw?: () => void;
  key?: (key: number) => void;
  /** the cursor row at menu y, or -1 */
  rowAt: (vy: number) => number;
  /** its rows for a finger, which stand in for draw, rowAt and clickScroll */
  big?: BigRows;
  /** the row under the mouse takes the cursor */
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
  /** the rows as text (mMenuRows), in cursor order */
  rows?: () => MenuRow[];
  /**
   * the cursor's index into rows(), where it isn't cursor() (a list that can
   * show no rows); -1 for none
   */
  rowCursor?: () => number;
}

function mNoRowAt() {
  return -1;
}

export function mScreen(members: Partial<MenuScreen> = {}): MenuScreen {
  return { rowAt: mNoRowAt, ...members };
}

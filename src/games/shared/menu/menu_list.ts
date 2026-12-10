// Origin: Ironwail Quake/menu.c
// Ironwail Quake/menu.c (3fa96fe): the list box (menulist_t, M_List_*) and
// the scrolling ticker (menuticker_t, M_Ticker_*) behind its Levels and Mods
// menus. GPL-2.0.
//
// Only the state is here; menu_maps.ts draws it. Differences from Ironwail: the
// scrollbar jumps to a click but can't be dragged, Ctrl+Backspace doesn't
// clear the search, the search cursor doesn't fade, and the search timeout is
// its default (no ui_search_timeout).

import {
  K_BACKSPACE,
  K_DOWNARROW,
  K_END,
  K_ESCAPE,
  K_HOME,
  K_LEFTARROW,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_PGDN,
  K_PGUP,
  K_RIGHTARROW,
  K_UPARROW,
} from "../../../platform/ports/input_port.ts";

const SEARCH_TYPE_TIMEOUT = 1.5;
const SEARCH_ERASE_TIMEOUT = 1.5;
const SEARCH_NAV_TIMEOUT = 2.0;
const SEARCH_ERROR_STATUS_TIMEOUT = 0.25;
const SEARCH_MAXLEN = 255;

export interface menulist_t {
  cursor: number;
  numitems: number;
  viewsize: number;
  scroll: number;
  /** false for headings and blank lines, which the cursor skips */
  isactive: (index: number) => boolean;
  /** whether the item matches the (lower case) search text */
  match: (index: number, text: string) => boolean;
  /** the type-ahead search text and its remaining times, in seconds */
  search: string;
  search_timeout: number;
  search_errtimeout: number;
}

/** Plays a menu sound (M_ThrottledSound) */
export type menulist_sound_t = (name: string) => void;

export function M_List_New(
  isactive: (index: number) => boolean,
  match: (index: number, text: string) => boolean,
): menulist_t {
  return {
    cursor: 0,
    numitems: 0,
    viewsize: 1,
    scroll: 0,
    isactive,
    match,
    search: "",
    search_timeout: 0,
    search_errtimeout: 0,
  };
}

export function M_List_ClearSearch(list: menulist_t): void {
  list.search = "";
  list.search_timeout = 0;
  list.search_errtimeout = 0;
}

export function M_List_KeepSearchVisible(
  list: menulist_t,
  duration: number,
): void {
  if (list.search === "") return;
  list.search_timeout = Math.max(list.search_timeout, duration);
}

export function M_List_AutoScroll(list: menulist_t): void {
  if (list.numitems <= list.viewsize) return;
  if (list.cursor < list.scroll) {
    list.scroll = list.cursor;
    // keep the headings above the cursor in view
    while (
      list.scroll > 0 && list.scroll > list.cursor - list.viewsize + 1 &&
      !list.isactive(list.scroll - 1)
    ) {
      list.scroll--;
    }
  } else if (list.cursor >= list.scroll + list.viewsize) {
    list.scroll = list.cursor - list.viewsize + 1;
  }
}

export function M_List_CenterCursor(list: menulist_t): void {
  if (list.cursor < list.viewsize) {
    list.scroll = 0;
    return;
  }

  const overflow = list.numitems - list.viewsize;
  const scroll = list.cursor + list.viewsize >= list.numitems ?
    overflow : // last page, scroll to the end
    list.cursor - (list.viewsize >> 1); // keep centered
  list.scroll = Math.max(0, Math.min(scroll, overflow));
}

export function M_List_SelectNextMatch(
  list: menulist_t,
  match: ((index: number) => boolean) | null,
  start: number,
  dir: number,
  wrap: boolean,
): boolean {
  if (list.numitems <= 0) return false;
  if (!wrap) start = Math.max(0, Math.min(start, list.numitems - 1));

  for (let i = 0, j = start; i < list.numitems; i++, j += dir) {
    if (j < 0) {
      if (!wrap) return false;
      j = list.numitems - 1;
    } else if (j >= list.numitems) {
      if (!wrap) return false;
      j = 0;
    }
    if (!list.isactive(j)) continue;
    if (match === null || match(j)) {
      list.cursor = j;
      M_List_AutoScroll(list);
      return true;
    }
  }

  return false;
}

export function M_List_SelectNextActive(
  list: menulist_t,
  start: number,
  dir: number,
  wrap: boolean,
): boolean {
  return M_List_SelectNextMatch(list, null, start, dir, wrap);
}

function M_List_SelectNextSearchMatch(
  list: menulist_t,
  start: number,
  dir: number,
): boolean {
  const text = list.search.toLowerCase();
  return M_List_SelectNextMatch(
    list,
    (i) => list.match(i, text),
    start,
    dir,
    true,
  );
}

/** The cursor follows the view after it scrolls on its own */
function M_List_CursorIntoView(list: menulist_t): void {
  const scroll = list.scroll;
  if (list.cursor < scroll) {
    M_List_SelectNextActive(list, scroll, 1, false);
  } else if (list.cursor >= scroll + list.viewsize) {
    M_List_SelectNextActive(list, scroll + list.viewsize - 1, -1, false);
  }
  list.scroll = scroll;
}

/** Scrolls by rows (the wheel, or a tap on the rows of dots) */
export function M_List_Scroll(list: menulist_t, rows: number): void {
  const overflow = Math.max(0, list.numitems - list.viewsize);
  list.scroll = Math.max(0, Math.min(list.scroll + rows, overflow));
  M_List_CursorIntoView(list);
}

/** Counts the search's times down by the seconds since the last frame */
export function M_List_Update(list: menulist_t, frametime: number): void {
  list.search_errtimeout = Math.max(0, list.search_errtimeout - frametime);
  if (list.search_timeout > 0) {
    list.search_timeout -= frametime;
    if (list.search_timeout <= 0) M_List_ClearSearch(list);
  }
}

/** Handles a list navigation key; false when the menu should */
export function M_List_Key(
  list: menulist_t,
  key: number,
  sound: menulist_sound_t,
): boolean {
  const overflow = list.numitems - list.viewsize > 0;
  const searching = list.search !== "";

  switch (key) {
    case K_BACKSPACE:
      if (!searching) return false;
      list.search = list.search.slice(0, -1);
      list.search_timeout = SEARCH_ERASE_TIMEOUT;
      return true;

    case K_ESCAPE:
      if (!searching) return false;
      M_List_ClearSearch(list);
      return true;

    case K_MWHEELUP:
    case K_MWHEELDOWN:
      if (!overflow) return false;
      M_List_Scroll(list, key === K_MWHEELUP ? -3 : 3);
      return true;

    case K_HOME:
    case K_END:
    case K_PGUP:
    case K_PGDN:
    case K_UPARROW:
    case K_DOWNARROW:
      break;

    default:
      return false;
  }

  sound("misc/menu1.wav");
  const down = key === K_HOME || key === K_PGDN || key === K_DOWNARROW;

  if (searching) {
    const start = key === K_HOME ?
      0 :
      key === K_END ?
      list.numitems - 1 :
      list.cursor + (down ? 1 : -1);
    M_List_SelectNextSearchMatch(list, start, down ? 1 : -1);
    list.search_timeout = SEARCH_NAV_TIMEOUT;
    return true;
  }

  switch (key) {
    case K_HOME:
      M_List_SelectNextActive(list, 0, 1, false);
      list.scroll = 0;
      M_List_AutoScroll(list);
      break;
    case K_END:
      M_List_SelectNextActive(list, list.numitems - 1, -1, false);
      break;
    case K_PGDN: {
      const last = list.cursor - list.scroll < list.viewsize - 1 ?
        list.scroll + list.viewsize - 1 :
        list.cursor + list.viewsize - 1;
      if (!M_List_SelectNextActive(list, last, 1, false)) {
        M_List_SelectNextActive(list, list.numitems - 1, -1, false);
      }
      break;
    }
    case K_PGUP: {
      const first = list.cursor > list.scroll ?
        list.scroll :
        list.cursor - list.viewsize + 1;
      if (!M_List_SelectNextActive(list, first, -1, false)) {
        M_List_SelectNextActive(list, 0, 1, false);
      }
      break;
    }
    case K_UPARROW:
      M_List_SelectNextActive(list, list.cursor - 1, -1, true);
      break;
    case K_DOWNARROW:
      M_List_SelectNextActive(list, list.cursor + 1, 1, true);
      break;
  }

  return true;
}

/** A typed character extends the search, if something matches it */
export function M_List_Char(
  list: menulist_t,
  key: number,
  sound: menulist_sound_t,
): void {
  if (list.numitems <= 0) return;
  // don't allow starting with a space
  if (list.search === "" && key === 32) return;

  const previous = list.search;
  if (previous.length < SEARCH_MAXLEN) {
    list.search = previous + String.fromCharCode(key);
    list.search_timeout = SEARCH_TYPE_TIMEOUT;
    const start = list.cursor + (previous === "" ? 1 : 0);
    if (M_List_SelectNextSearchMatch(list, start, 1)) return;
  }

  list.search = previous;
  list.search_timeout = SEARCH_ERASE_TIMEOUT;
  list.search_errtimeout = SEARCH_ERROR_STATUS_TIMEOUT;
  sound("misc/menu2.wav");
}

/** The scrollbar thumb: its top in pixels and its height in rows */
export const m_list_thumb = { y: 0, height: 0 };

/**
 * Fills m_list_thumb; false when the list fits. track is the scrollbar's
 * height in 8 pixel cells: the number of rows shown, unless (not in Ironwail)
 * the rows are taller than 8 pixels.
 */
export function M_List_GetScrollbar(
  list: menulist_t,
  track: number = list.viewsize,
): boolean {
  const { numitems, viewsize, scroll } = list;
  if (numitems <= viewsize) return false;
  const height = Math.max(2, Math.floor(track * viewsize / numitems + 0.5));
  m_list_thumb.height = height;
  m_list_thumb.y = Math.floor(
    scroll * 8 / (numitems - viewsize) * (track - height) + 0.5,
  );
  return true;
}

/** Puts the thumb's middle at yrel, in pixels below the first row */
export function M_List_UseScrollbar(
  list: menulist_t,
  yrel: number,
  track: number = list.viewsize,
): void {
  if (!M_List_GetScrollbar(list, track)) return;
  const overflow = list.numitems - list.viewsize;
  const range = Math.max(1, (track - m_list_thumb.height) * 8);
  const scroll = Math.floor(
    (yrel - m_list_thumb.height * 4) * overflow / range + 0.5,
  );
  list.scroll = Math.max(0, Math.min(scroll, overflow));
  M_List_CursorIntoView(list);
}

export interface menuticker_t {
  scroll_time: number;
  scroll_wait_time: number;
}

export function M_Ticker_Init(ticker: menuticker_t): void {
  ticker.scroll_time = 0;
  ticker.scroll_wait_time = 1;
}

export function M_Ticker_Update(ticker: menuticker_t, frametime: number): void {
  if (ticker.scroll_wait_time <= 0) {
    ticker.scroll_time += frametime;
  } else {
    ticker.scroll_wait_time = Math.max(0, ticker.scroll_wait_time - frametime);
  }
}

/** Left and right nudge the scrolling description */
export function M_Ticker_Key(
  ticker: menuticker_t,
  key: number,
  sound: menulist_sound_t,
): boolean {
  if (key !== K_LEFTARROW && key !== K_RIGHTARROW) return false;
  ticker.scroll_time += key === K_RIGHTARROW ? 0.25 : -0.25;
  ticker.scroll_wait_time = 1.5;
  sound("misc/menu3.wav");
  return true;
}

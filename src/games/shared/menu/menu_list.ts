// Origin: Ironwail Quake/menu.c
// Ironwail Quake/menu.c (3fa96fe): the list box (menulist_t, M_List_*) and
// the scrolling ticker (MenuTicker, M_Ticker_*) behind its Levels and Mods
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

/** @see Ironwail Quake/menu.c menulist_t */
export interface MenuList {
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
  searchTimeout: number;
  searchErrtimeout: number;
}

/** Plays a menu sound (M_ThrottledSound) */
export type MenuListSound = (name: string) => void;

export function mListNew(
  isactive: (index: number) => boolean,
  match: (index: number, text: string) => boolean,
): MenuList {
  return {
    cursor: 0,
    numitems: 0,
    viewsize: 1,
    scroll: 0,
    isactive,
    match,
    search: "",
    searchTimeout: 0,
    searchErrtimeout: 0,
  };
}

/** @see Ironwail Quake/menu.c M_List_ClearSearch */
export function mListClearSearch(list: MenuList): void {
  list.search = "";
  list.searchTimeout = 0;
  list.searchErrtimeout = 0;
}

/** @see Ironwail Quake/menu.c M_List_KeepSearchVisible */
export function mListKeepSearchVisible(
  list: MenuList,
  duration: number,
): void {
  if (list.search === "") return;
  list.searchTimeout = Math.max(list.searchTimeout, duration);
}

/** @see Ironwail Quake/menu.c M_List_AutoScroll */
export function mListAutoScroll(list: MenuList): void {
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

/** @see Ironwail Quake/menu.c M_List_CenterCursor */
export function mListCenterCursor(list: MenuList): void {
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

/** @see Ironwail Quake/menu.c M_List_SelectNextMatch */
export function mListSelectNextMatch(
  list: MenuList,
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
      mListAutoScroll(list);
      return true;
    }
  }

  return false;
}

/** @see Ironwail Quake/menu.c M_List_SelectNextActive */
export function mListSelectNextActive(
  list: MenuList,
  start: number,
  dir: number,
  wrap: boolean,
): boolean {
  return mListSelectNextMatch(list, null, start, dir, wrap);
}

/** @see Ironwail Quake/menu.c M_List_SelectNextSearchMatch */
function mListSelectNextSearchMatch(
  list: MenuList,
  start: number,
  dir: number,
): boolean {
  const text = list.search.toLowerCase();
  return mListSelectNextMatch(
    list,
    (i) => list.match(i, text),
    start,
    dir,
    true,
  );
}

/** The cursor follows the view after it scrolls on its own */
function mListCursorIntoView(list: MenuList): void {
  const scroll = list.scroll;
  if (list.cursor < scroll) {
    mListSelectNextActive(list, scroll, 1, false);
  } else if (list.cursor >= scroll + list.viewsize) {
    mListSelectNextActive(list, scroll + list.viewsize - 1, -1, false);
  }
  list.scroll = scroll;
}

/** Scrolls by rows (the wheel, or a tap on the rows of dots) */
export function mListScroll(list: MenuList, rows: number): void {
  const overflow = Math.max(0, list.numitems - list.viewsize);
  list.scroll = Math.max(0, Math.min(list.scroll + rows, overflow));
  mListCursorIntoView(list);
}

/**
 * Counts the search's times down by the seconds since the last frame
 * @see Ironwail Quake/menu.c M_List_Update
 */
export function mListUpdate(list: MenuList, frametime: number): void {
  list.searchErrtimeout = Math.max(0, list.searchErrtimeout - frametime);
  if (list.searchTimeout > 0) {
    list.searchTimeout -= frametime;
    if (list.searchTimeout <= 0) mListClearSearch(list);
  }
}

/**
 * Handles a list navigation key; false when the menu should
 * @see Ironwail Quake/menu.c M_List_Key
 */
export function mListKey(
  list: MenuList,
  key: number,
  sound: MenuListSound,
): boolean {
  const overflow = list.numitems - list.viewsize > 0;
  const searching = list.search !== "";

  switch (key) {
    case K_BACKSPACE:
      if (!searching) return false;
      list.search = list.search.slice(0, -1);
      list.searchTimeout = SEARCH_ERASE_TIMEOUT;
      return true;

    case K_ESCAPE:
      if (!searching) return false;
      mListClearSearch(list);
      return true;

    case K_MWHEELUP:
    case K_MWHEELDOWN:
      if (!overflow) return false;
      mListScroll(list, key === K_MWHEELUP ? -3 : 3);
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
    mListSelectNextSearchMatch(list, start, down ? 1 : -1);
    list.searchTimeout = SEARCH_NAV_TIMEOUT;
    return true;
  }

  switch (key) {
    case K_HOME:
      mListSelectNextActive(list, 0, 1, false);
      list.scroll = 0;
      mListAutoScroll(list);
      break;
    case K_END:
      mListSelectNextActive(list, list.numitems - 1, -1, false);
      break;
    case K_PGDN: {
      const last = list.cursor - list.scroll < list.viewsize - 1 ?
        list.scroll + list.viewsize - 1 :
        list.cursor + list.viewsize - 1;
      if (!mListSelectNextActive(list, last, 1, false)) {
        mListSelectNextActive(list, list.numitems - 1, -1, false);
      }
      break;
    }
    case K_PGUP: {
      const first = list.cursor > list.scroll ?
        list.scroll :
        list.cursor - list.viewsize + 1;
      if (!mListSelectNextActive(list, first, -1, false)) {
        mListSelectNextActive(list, 0, 1, false);
      }
      break;
    }
    case K_UPARROW:
      mListSelectNextActive(list, list.cursor - 1, -1, true);
      break;
    case K_DOWNARROW:
      mListSelectNextActive(list, list.cursor + 1, 1, true);
      break;
  }

  return true;
}

/**
 * A typed character extends the search, if something matches it
 * @see Ironwail Quake/menu.c M_List_Char
 */
export function mListChar(
  list: MenuList,
  key: number,
  sound: MenuListSound,
): void {
  if (list.numitems <= 0) return;
  // don't allow starting with a space
  if (list.search === "" && key === 32) return;

  const previous = list.search;
  if (previous.length < SEARCH_MAXLEN) {
    list.search = previous + String.fromCharCode(key);
    list.searchTimeout = SEARCH_TYPE_TIMEOUT;
    const start = list.cursor + (previous === "" ? 1 : 0);
    if (mListSelectNextSearchMatch(list, start, 1)) return;
  }

  list.search = previous;
  list.searchTimeout = SEARCH_ERASE_TIMEOUT;
  list.searchErrtimeout = SEARCH_ERROR_STATUS_TIMEOUT;
  sound("misc/menu2.wav");
}

/** The scrollbar thumb: its top in pixels and its height in rows */
export const mListThumb = { y: 0, height: 0 };

/**
 * Fills mListThumb; false when the list fits. track is the scrollbar's
 * height in 8 pixel cells: the number of rows shown, unless (not in Ironwail)
 * the rows are taller than 8 pixels.
 * @see Ironwail Quake/menu.c M_List_GetScrollbar
 */
export function mListGetScrollbar(
  list: MenuList,
  track: number = list.viewsize,
): boolean {
  const { numitems, viewsize, scroll } = list;
  if (numitems <= viewsize) return false;
  const height = Math.max(2, Math.floor(track * viewsize / numitems + 0.5));
  mListThumb.height = height;
  mListThumb.y = Math.floor(
    scroll * 8 / (numitems - viewsize) * (track - height) + 0.5,
  );
  return true;
}

/**
 * Puts the thumb's middle at yrel, in pixels below the first row
 * @see Ironwail Quake/menu.c M_List_UseScrollbar
 */
export function mListUseScrollbar(
  list: MenuList,
  yrel: number,
  track: number = list.viewsize,
): void {
  if (!mListGetScrollbar(list, track)) return;
  const overflow = list.numitems - list.viewsize;
  const range = Math.max(1, (track - mListThumb.height) * 8);
  const scroll = Math.floor(
    (yrel - mListThumb.height * 4) * overflow / range + 0.5,
  );
  list.scroll = Math.max(0, Math.min(scroll, overflow));
  mListCursorIntoView(list);
}

/** @see Ironwail Quake/menu.c menuticker_t */
export interface MenuTicker {
  /** @see Ironwail Quake/menu.c menuticker_t.scroll_time */
  scrollTime: number;
  /** @see Ironwail Quake/menu.c menuticker_t.scroll_wait_time */
  scrollWaitTime: number;
}

/** @see Ironwail Quake/menu.c M_Ticker_Init */
export function mTickerInit(ticker: MenuTicker): void {
  ticker.scrollTime = 0;
  ticker.scrollWaitTime = 1;
}

/** @see Ironwail Quake/menu.c M_Ticker_Update */
export function mTickerUpdate(ticker: MenuTicker, frametime: number): void {
  if (ticker.scrollWaitTime <= 0) {
    ticker.scrollTime += frametime;
  } else {
    ticker.scrollWaitTime = Math.max(0, ticker.scrollWaitTime - frametime);
  }
}

/**
 * Left and right nudge the scrolling description
 * @see Ironwail Quake/menu.c M_Ticker_Key
 */
export function mTickerKey(
  ticker: MenuTicker,
  key: number,
  sound: MenuListSound,
): boolean {
  if (key !== K_LEFTARROW && key !== K_RIGHTARROW) return false;
  ticker.scrollTime += key === K_RIGHTARROW ? 0.25 : -0.25;
  ticker.scrollWaitTime = 1.5;
  sound("misc/menu3.wav");
  return true;
}

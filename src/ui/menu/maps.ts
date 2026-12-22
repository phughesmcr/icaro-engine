// Origin: Ironwail Quake/menu.c
// Ironwail Quake/menu.c (3fa96fe): the Levels and Mods menus

import { cbufAddText } from "../../console/cmd.ts";
import { cmdArgc, cmdArgv } from "../../console/cmd.ts";
import { conPrintf } from "../../console/console.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";
import {
  K_ENTER,
  K_ESCAPE,
  K_MWHEELDOWN,
  K_MWHEELUP,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import {
  comBaseGameDirName,
  comListGameDirs,
  comListMaps,
} from "../../fs/game_files.ts";
import { hostClientMapName } from "../../host/commands/console_info.ts";
import {
  hostGameName,
  hostGameSwitchRefusal,
} from "../../host/commands/game_switch.ts";
import {
  type MenuList,
  type MenuTicker,
  mListCenterCursor,
  mListChar,
  mListClearSearch,
  mListGetScrollbar,
  mListKeepSearchVisible,
  mListKey,
  mListNew,
  mListScroll,
  mListSelectNextActive,
  mListThumb,
  mListUpdate,
  mListUseScrollbar,
  mTickerInit,
  mTickerKey,
  mTickerUpdate,
} from "./list.ts";
import { cl, cls } from "../../client/session.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import {
  getKeyDest,
  m_maps,
  m_mods,
  m_none,
  type MenuRow,
  type MenuScreen,
  menuState,
  mRow,
  mRowSlug,
  mScreen,
  type MState,
  setKeyDest,
} from "./menu_state.ts";
import { mInGame, mKeydown, mUpdateHover } from "./dispatch.ts";
import { menuGame } from "./game.ts";
import {
  mDrawCharacter,
  mDrawEllipsisBar,
  mDrawTextBox,
  menuRoom,
  mPrint,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import { mTapConfirm } from "./big_rows.ts";
import { mLaunchMap, mMenuSkillF } from "./skill.ts";

// LEVELS AND MODS MENUS
//
// Ironwail menu.c M_Menu_Maps_f, M_Menu_Mods_f and their M_List_ boxes
// (list.ts), over the lists of the maps and mods commands (game_files.ts).
//
// Deviations: both are laid out inside the 320x200 menu (at most 38 columns
// and 19 rows), where taps outside it go back; Ironwail uses the whole screen.
// A game without skills (MapsMenuGame.hasSkills) skips the Skill menu and
// starts the map at the current skill.
// Level titles come from the game (MapsMenuGame), not each map's worldspawn
// message, and the dots between a name and its title are left out. Mods can't be
// downloaded.
//
// Web-only: while the menu takes taps (touchMenuShown) the rows are twice as
// far apart, so fewer show, and the "x-y of n" counter follows the title: at
// the right, the touch Back button covers it.

/** What the two menus show that depends on the game's content. */
export interface MapsMenuGame {
  /** Whether the game has skills: choosing a map asks for one first */
  hasSkills(): boolean;
  /** A menu is opening: the mounted data may have changed */
  recheck(): void;
  /** Heads the base's levels when others are listed above them */
  baseHeading(): string;
  /** A level's title, or "". base: it is in the base, not a game directory */
  levelTitle(name: string, base: boolean): string;
  /** A game directory's title (its name in lower case, id1 included), or "" */
  dirTitle(dir: string): string;
}

let mapsGame: MapsMenuGame = {
  hasSkills: () => true,
  recheck() {},
  baseHeading: () => "Base levels",
  levelTitle: () => "",
  dirTitle: () => "",
};

/** The game's mInit calls it. Without it, levels and mods have no titles. */
export function mMapsSetGame(game: MapsMenuGame): void {
  mapsGame = game;
}

/** A row of a list menu; a heading, message or blank line isn't selectable */
interface MenuListItem {
  name: string;
  description: string;
  selectable: boolean;
  /** the running map or game, drawn in the other colour */
  active: boolean;
  /** how many selectable rows are above it */
  index: number;
}

interface ListMenu {
  title: string;
  items: MenuListItem[];
  list: MenuList;
  ticker: MenuTicker;
  /** @see Ironwail Quake/menu.c prev_cursor */
  prevCursor: number;
  /** columns for the name, its padding included */
  namecols: number;
  /** selectable rows */
  count: number;
  /** pixels from one row to the next (mListMenuLayout); 0 until set */
  rowheight: number;
}

const LIST_OFS = 32; // pixels from the top of the box to the first row
const LIST_COLS = 38;
const LIST_X = (320 - LIST_COLS * 8) / 2;
const QBAR = "\x1d\x1e\x1f";
const LIST_ROW = 8;

function mListMenuNew(title: string, namecols: number): ListMenu {
  const menu: ListMenu = {
    title,
    items: [],
    list: mListNew(
      (i) => menu.items[i].selectable,
      (i, text) =>
        menu.items[i].name.toLowerCase().includes(text) ||
        menu.items[i].description.toLowerCase().includes(text),
    ),
    ticker: { scrollTime: 0, scrollWaitTime: 1 },
    prevCursor: 0,
    namecols,
    count: 0,
    rowheight: 0,
  };
  return menu;
}

const mapsmenu = mListMenuNew("Levels", 14);
const modsmenu = mListMenuNew("Mods", 16);
let mModsPrevmenu: MState = m_none;
let mListRealtime = 0;

/** The list menu that is up (Levels or Mods) */
function mListMenu() {
  return menuState.mState === m_mods ? modsmenu : mapsmenu;
}

function mListMenuClear(menu: ListMenu) {
  menu.items.length = 0;
  menu.count = 0;
  mListClearSearch(menu.list);
}

function mListMenuAdd(
  menu: ListMenu,
  name: string,
  description: string,
  active: boolean,
) {
  menu.items.push({
    name,
    description,
    selectable: true,
    active,
    index: menu.count++,
  });
}

function mListMenuAddDecoration(menu: ListMenu, text: string) {
  menu.items.push({
    name: text,
    description: "",
    selectable: false,
    active: false,
    index: -1,
  });
}

// Puts the box's size and the cursor in order once the items are in
function mListMenuStart(menu: ListMenu, cursor: number) {
  const list = menu.list;
  list.numitems = menu.items.length;
  list.cursor = cursor;
  list.scroll = 0;
  if (cursor < 0) {
    list.cursor = 0;
    mListSelectNextActive(list, 0, 1, false);
  }
  menu.rowheight = 0;
  mListMenuLayout(menu);
  menu.prevCursor = list.cursor;
  mTickerInit(menu.ticker);
  mListRealtime = hostTiming.realtime;
}

// Sizes the box for how it is being used, which can change while it is up
// (the touch overlay appears a frame after a command opens the menu)
function mListMenuLayout(menu: ListMenu) {
  const list = menu.list;
  const rowheight = touchMenuShown() ? menuRoom.row : LIST_ROW;
  const viewsize = Math.min(
    list.numitems,
    Math.floor((menuRoom.height - LIST_OFS - 16) / rowheight),
  );
  if (rowheight === menu.rowheight && viewsize === list.viewsize) return;

  menu.rowheight = rowheight;
  list.viewsize = viewsize;
  mListCenterCursor(list);
}

// The scrollbar's height in 8 pixel cells
function mListMenuTrack(menu: ListMenu) {
  return menu.list.viewsize * menu.rowheight / 8;
}

// The box's top, centred in the 320x200 menu
function mListMenuTop(menu: ListMenu) {
  const height = menu.list.viewsize * menu.rowheight + LIST_OFS + 16;
  return ((200 - height) >> 1) & ~7;
}

function mListMenuRowAt(vy: number) {
  const menu = mListMenu();
  const list = menu.list;
  mListMenuLayout(menu);
  const row = mRowAt(
    vy,
    mListMenuTop(menu) + LIST_OFS,
    menu.rowheight,
    Math.min(list.viewsize, list.numitems - list.scroll),
  );
  if (row < 0 || !menu.items[list.scroll + row].selectable) return -1;
  return list.scroll + row;
}

// A click or tap on the scrollbar jumps there; one on the dots above or below
// the rows scrolls a page (touch has no wheel)
function mListMenuClickScroll(vx: number, vy: number) {
  const menu = mListMenu();
  const list = menu.list;
  mListMenuLayout(menu);
  if (list.numitems <= list.viewsize) return false;

  // the bands that page are as tall as a row
  const band = menu.rowheight;
  const top = mListMenuTop(menu) + LIST_OFS;
  const bottom = top + list.viewsize * band;
  if (vy >= top - band && vy < top && list.scroll > 0) {
    mListScroll(list, -list.viewsize);
  } else if (
    vy >= bottom && vy < bottom + band &&
    list.scroll + list.viewsize < list.numitems
  ) {
    mListScroll(list, list.viewsize);
  } else if (vx >= LIST_X + (LIST_COLS - 1) * 8 && vy >= top && vy < bottom) {
    mListUseScrollbar(list, vy - top, mListMenuTrack(menu));
  } else {
    return false;
  }

  qcServices.sLocalSound("misc/menu1.wav");
  return true;
}

// Ironwail M_PrintScroll: text too long for width characters goes round
/** @see Ironwail Quake/menu.c M_PrintScroll */
function mPrintScroll(
  x: number,
  y: number,
  width: number,
  str: string,
  time: number,
  match: string,
) {
  const len = str.length;
  const found = match === "" ? -1 : str.toLowerCase().indexOf(match);
  const scrolling = len > width;
  let ofs = 0;
  if (scrolling) {
    ofs = Math.floor(time * 4) % (len + 5);
    if (ofs < 0) ofs += len + 5;
  }

  for (let i = 0; i < (scrolling ? width : len); i++) {
    const c = ofs < len ? str.charCodeAt(ofs) : " /// ".charCodeAt(ofs - len);
    // the search's match is drawn white (COM_TintSubstring)
    const tint = found >= 0 && ofs >= found && ofs < found + match.length;
    mDrawCharacter(x + i * 8, y, tint ? c : c | 128);
    if (++ofs >= len + 5) ofs = 0;
  }
}

function mListMenuDraw() {
  const menu = mListMenu();
  const list = menu.list;
  mListMenuLayout(menu);
  const rowheight = menu.rowheight;
  const frametime = Math.max(0, hostTiming.realtime - mListRealtime);
  mListRealtime = hostTiming.realtime;

  mListUpdate(list, frametime);
  if (menu.prevCursor !== list.cursor) {
    menu.prevCursor = list.cursor;
    mTickerInit(menu.ticker);
  } else {
    mTickerUpdate(menu.ticker, frametime);
  }

  const namecols = menu.namecols;
  const desccols = LIST_COLS - 1 - namecols;
  const top = mListMenuTop(menu);
  const y = top + LIST_OFS;
  const bottom = y + list.viewsize * rowheight;
  // with the bands that page (mListMenuClickScroll)
  menuRoom.top = Math.min(0, top, y - rowheight);
  menuRoom.bottom = Math.max(200, bottom + Math.max(16, rowheight));
  const match = list.search.toLowerCase();

  mPrintWhite(LIST_X, top + 8, menu.title);
  mDrawQuakeBar(LIST_X - 8, top + 16, namecols + 1);
  mDrawQuakeBar(LIST_X + namecols * 8, top + 16, LIST_COLS + 1 - namecols);

  let first = -1;
  let visible = 0;
  const end = Math.min(list.scroll + list.viewsize, list.numitems);
  for (let idx = list.scroll; idx < end; idx++) {
    const item = menu.items[idx];
    // the text is in the middle of its row
    const iy = y + (idx - list.scroll) * rowheight + ((rowheight - 8) >> 1);

    if (!item.selectable) {
      mPrintWhite(
        LIST_X + ((LIST_COLS - item.name.length) >> 1) * 8,
        iy,
        item.name,
      );
      continue;
    }

    if (first < 0) first = item.index;
    visible++;

    const mask = item.active ? 128 : 0;
    const found = match === "" ? -1 : item.name.toLowerCase().indexOf(match);
    for (let j = 0; j < namecols - 2 && j < item.name.length; j++) {
      const tint = found >= 0 && j >= found && j < found + match.length;
      mDrawCharacter(
        LIST_X + j * 8,
        iy,
        item.name.charCodeAt(j) ^ mask ^ (tint ? 128 : 0),
      );
    }
    mPrintScroll(
      LIST_X + namecols * 8,
      iy,
      desccols,
      item.description,
      idx === list.cursor ? menu.ticker.scrollTime : 0,
      match,
    );

    if (idx === list.cursor) {
      mDrawCharacter(
        LIST_X - 8,
        iy,
        12 + (Math.floor(hostTiming.realtime * 4) & 1),
      );
    }
  }

  const range = (first + 1) + "-" + (first + visible) + " of " + menu.count;
  const shown = visible > 0 ? range : "0 of " + menu.count;
  const countcol = touchMenuShown() ?
    menu.title.length + 2 :
    LIST_COLS - shown.length;
  mPrint(LIST_X + countcol * 8, top + 8, shown);

  if (mListGetScrollbar(list, mListMenuTrack(menu))) {
    mDrawTextBox(
      LIST_X + (LIST_COLS - 1) * 8 - 4,
      y + mListThumb.y - 4,
      0,
      mListThumb.height - 1,
    );
    if (list.scroll > 0) mDrawEllipsisBar(LIST_X, y - 8, LIST_COLS);
    if (list.scroll + list.viewsize < list.numitems) {
      mDrawEllipsisBar(LIST_X, bottom, LIST_COLS);
    }
  }

  if (list.search !== "") {
    const sy = bottom + 8;
    const text = list.search.slice(-(LIST_COLS - 10));
    mPrint(LIST_X, sy, "Search:");
    mPrintWhite(LIST_X + 64, sy, text);
    mDrawCharacter(
      LIST_X + 64 + text.length * 8,
      sy,
      list.searchErrtimeout > 0 ? 11 ^ 128 : 11,
    );
  }
}

/** @see Ironwail Quake/menu.c M_DrawQuakeBar */
function mDrawQuakeBar(x: number, y: number, cols: number) {
  mDrawCharacter(x, y, 29);
  for (let i = 1; i < cols - 1; i++) mDrawCharacter(x + i * 8, y, 30);
  mDrawCharacter(x + (cols - 1) * 8, y, 31);
}

const mLocalSound = (name: string) => qcServices.sLocalSound(name);

// The keys both list menus share; true when one was used up
function mListMenuKey(menu: ListMenu, key: number) {
  mListMenuLayout(menu); // PgUp and PgDn move by the rows shown
  if (mListKey(menu.list, key, mLocalSound)) {
    // Ironwail M_List_UpdateMouseSelection: the row now under the mouse
    if (key === K_MWHEELUP || key === K_MWHEELDOWN) {
      mUpdateHover();
    }
    return true;
  }
  if (mTickerKey(menu.ticker, key, mLocalSound)) {
    mListKeepSearchVisible(menu.list, 1);
    return true;
  }
  // there is no M_Charinput: characters arrive as keys
  if (key >= 32 && key < 127) {
    mListChar(menu.list, key, mLocalSound);
    return true;
  }
  return false;
}

/** The selectable item under the cursor, or null; Enter clears the search */
function mListMenuChoose(menu: ListMenu) {
  mListClearSearch(menu.list);
  const item = menu.items[menu.list.cursor];
  return item !== undefined && item.selectable ? item : null;
}

// Ironwail ExtraMaps_Categorize, as sort keys: add-on maps by start, level,
// end and deathmatch, then id1's by start, episode, end, deathmatch and rest
const MAP_ID_START = 4;

function mMapType(name: string, base: boolean) {
  const lower = name.toLowerCase();
  if (base) {
    if (lower === "start") return MAP_ID_START;
    if (/^e[1-4]/.test(lower)) return MAP_ID_START + Number(lower[1]);
    if (lower === "end") return MAP_ID_START + 5;
    if (lower.startsWith("dm")) return MAP_ID_START + 6;
    return MAP_ID_START + 7;
  }
  if (/^start|(start|intro)$/.test(lower)) return 0;
  if (lower.endsWith("end")) return 2;
  if (lower.replace(/[0-9]+$/, "").endsWith("dm")) return 3;
  return 1;
}

/** @see Ironwail Quake/menu.c M_Maps_Init */
function mMapsInit() {
  mListMenuClear(mapsmenu);
  mapsGame.recheck();

  const running = cls.state === 2 ? hostClientMapName(cl) : ""; // ca_connected
  const maps = comListMaps()
    // a name that would not survive `map "<name>"` is left out
    // deno-lint-ignore no-control-regex
    .filter((map) => !/["\x00-\x1f]/.test(map.name))
    // Deviation: id1's b_*.bsp are item boxes, not levels. Ironwail lists the
    // ones over 32k, which LibreQuake's are
    .filter((map) => !map.base || !map.name.toLowerCase().startsWith("b_"))
    .map((map) => ({ ...map, type: mMapType(map.name, map.base) }))
    .sort((a, b) => a.type - b.type); // stable: comListMaps sorts by name

  let cursor = -1;
  let active = -1;
  let prev = -1;
  for (const map of maps) {
    // M_Maps_AddSeparator
    if (prev >= 0 && prev !== map.type && map.type >= MAP_ID_START) {
      if (prev < MAP_ID_START) {
        mListMenuAddDecoration(mapsmenu, "");
        mListMenuAddDecoration(
          mapsmenu,
          QBAR + " " + mapsGame.baseHeading() + " " + QBAR,
        );
      }
      mListMenuAddDecoration(mapsmenu, "");
    }
    prev = map.type;

    const isActive = running !== "" && map.name === running;
    const at = mapsmenu.items.length;
    if (isActive && active < 0) active = at;
    if (
      (isActive && !cls.demoplayback) ||
      (cursor < 0 && (map.type === 0 || map.type === MAP_ID_START))
    ) {
      cursor = at;
    }
    mListMenuAdd(
      mapsmenu,
      map.name,
      mapsGame.levelTitle(map.name, map.base),
      isActive,
    );
  }

  if (mapsmenu.count === 0) mListMenuAddDecoration(mapsmenu, "No maps found");
  mListMenuStart(mapsmenu, cursor >= 0 ? cursor : active);
}

/**
 * Ironwail M_Menu_Maps_f: menu_maps [map]. Deviation: with a map, Ironwail
 * goes on to its Skill menu; here the map is only selected, so a test
 * can open the list at a map (only tests use it; no script runs it with
 * one). Choosing one in the list asks for the skill.
 * @see Ironwail Quake/menu.c M_Menu_Maps_f
 */
export function mMenuMapsF(map: string | null = null): void {
  mMapsOpen(map);
}

// Opens the list, with the cursor on a map when one is named
function mMapsOpen(map: string | null): void {
  setKeyDest(key_menu);
  menuState.mState = m_maps;
  menuState.mEntersound = true;
  mMapsInit();

  if (map !== null) {
    const name = map.replace(/\.bsp$/i, "").toLowerCase();
    const at = mapsmenu.items.findIndex(
      (item) => item.selectable && item.name.toLowerCase() === name,
    );
    if (at < 0) {
      conPrintf('Couldn\'t find map "%s".\n', name);
      return;
    }
    mapsmenu.list.cursor = at;
    mListCenterCursor(mapsmenu.list);
  }
}

// A map was chosen: the skill, then the game
function mMapsChosen(name: string): void {
  if (mapsGame.hasSkills()) mMenuSkillF(name, () => mMapsOpen(name));
  else mLaunchMap(name);
}

// The command reads its argument here: the Maps row opens the menu with
// whatever the last command left in cmdArgv
export function mMenuMapsCmd(): void {
  mMenuMapsF(cmdArgc() >= 2 ? cmdArgv(1) : null);
}

/** @see Ironwail Quake/menu.c M_Maps_Key */
function mMapsKey(key: number) {
  if (mListMenuKey(mapsmenu, key)) return;

  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuSinglePlayerF();
      break;
    case K_ENTER: {
      const item = mListMenuChoose(mapsmenu);
      if (item === null) {
        qcServices.sLocalSound("misc/menu3.wav");
      } else {
        mMapsChosen(item.name);
      }
      break;
    }
  }
}

/** @see Ironwail Quake/menu.c M_Mods_Init */
function mModsInit() {
  mListMenuClear(modsmenu);
  mapsGame.recheck();

  const current = hostGameName().toLowerCase();
  const names = comListGameDirs();
  // the base's own directory (id1, or Icaro's icaro) is the way back from a mod
  const base = comBaseGameDirName();
  if (!names.some((name) => name.toLowerCase() === base)) names.push(base);
  names.sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1);

  let cursor = -1;
  let others = false;
  for (const name of names) {
    const lower = name.toLowerCase();
    const active = lower === current;
    if (active) cursor = modsmenu.items.length;
    else others = true; // the base's too, which is the way back
    mListMenuAdd(modsmenu, name, mapsGame.dirTitle(lower), active);
  }

  // Not in Ironwail, whose list also offers downloads: say why there is
  // nothing to choose, and why a choice would be refused (`game` says so only
  // on the console, which the menu hides)
  if (!others) {
    mListMenuAddDecoration(modsmenu, "");
    mListMenuAddDecoration(modsmenu, "No other mods found.");
    mListMenuAddDecoration(modsmenu, "Add a mission pack in Options,");
    mListMenuAddDecoration(modsmenu, "Game data, or open the game with");
    mListMenuAddDecoration(modsmenu, "?game=<directory> in its address.");
  }
  const refusal = hostGameSwitchRefusal();
  if (refusal !== null) {
    mListMenuAddDecoration(modsmenu, "");
    mListMenuAddDecoration(modsmenu, refusal);
  }

  mListMenuStart(modsmenu, cursor);
}

/** @see Ironwail Quake/menu.c M_Menu_Mods_f */
export function mMenuModsF(): void {
  mModsPrevmenu = getKeyDest() === key_menu &&
      menuState.mState !== m_mods ?
    menuState.mState :
    m_none;
  setKeyDest(key_menu);
  menuState.mState = m_mods;
  menuState.mEntersound = true;
  mModsInit();
}

/** @see Ironwail Quake/menu.c M_Mods_Key */
function mModsKey(key: number) {
  if (mListMenuKey(modsmenu, key)) return;

  switch (key) {
    case K_ESCAPE:
      menuState.mState = mModsPrevmenu;
      if (mModsPrevmenu === m_none) setKeyDest(key_game);
      qcServices.sLocalSound("misc/menu2.wav");
      break;
    case K_ENTER: {
      const item = mListMenuChoose(modsmenu);
      if (item === null) {
        qcServices.sLocalSound("misc/menu3.wav");
        break;
      }
      // the running game needs no command
      if (!item.active) cbufAddText('game "' + item.name + '"\n');
      menuGame.mMenuMainF();
      break;
    }
  }
}

// Whether an item is a row: blank lines are left out
function mListMenuItemIsRow(item: MenuListItem) {
  return item.selectable || item.name.trim().length !== 0;
}

// The items as rows, blank lines left out: a level or mod is a button whose
// value is its title, a heading or message a line of text
function mListMenuRows() {
  const menu = mListMenu();
  const prefix = menu === modsmenu ? "mods." : "maps.";
  const rows: MenuRow[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < menu.items.length; i++) {
    const item = menu.items[i];
    if (mListMenuItemIsRow(item) === false) continue;
    let id = prefix + (item.selectable ? "" : "line_") + mRowSlug(item.name);
    if (ids.has(id)) id += "_" + i;
    ids.add(id);
    rows.push(mRow(
      id,
      item.name,
      "button",
      item.selectable && item.description.length !== 0 ?
        item.description :
        null,
    ));
  }
  return rows;
}

// The cursor's index into mListMenuRows
function mListMenuRowCursor() {
  const menu = mListMenu();
  const cursor = menu.list.cursor;
  const at = menu.items[cursor];
  if (at === undefined || mListMenuItemIsRow(at) === false) return -1;
  let row = 0;
  for (let i = 0; i < cursor; i++) {
    if (mListMenuItemIsRow(menu.items[i])) row++;
  }
  return row;
}

// Ironwail's Levels and Mods are one list menu
const listMenuMembers: Partial<MenuScreen> = {
  clickScroll: mListMenuClickScroll,
  wheel: "keys",
  draw: mListMenuDraw,
  rowAt: mListMenuRowAt,
  hover: (row) => {
    mListMenu().list.cursor = row;
  },
  click: (row) => {
    const menu = mListMenu();
    const item = menu.items[row];
    menu.list.cursor = row;
    // choosing the running mod does nothing
    const leaves = mInGame() && !(menu === modsmenu && item.active);
    mTapConfirm(
      leaves ? "Leave this game for\n" + item.name + "?\n" : null,
      () => mKeydown(K_ENTER),
    );
  },
  cursor: () => mListMenu().list.cursor,
  rows: mListMenuRows,
  rowCursor: mListMenuRowCursor,
};

export const mapsScreen = mScreen({ ...listMenuMembers, key: mMapsKey });
export const modsScreen = mScreen({ ...listMenuMembers, key: mModsKey });

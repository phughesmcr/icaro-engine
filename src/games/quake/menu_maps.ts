// Origin: Ironwail Quake/menu.c
// Ironwail Quake/menu.c (3fa96fe): the Levels and Mods menus

import { Cbuf_AddText } from "../../core/cmd.ts";
import { Cmd_Argc, Cmd_Argv } from "../../core/cmd.ts";
import { Con_Printf } from "../../core/console.ts";
import {
  K_ENTER,
  K_ESCAPE,
  K_MWHEELDOWN,
  K_MWHEELUP,
  key_game,
  key_menu,
} from "../../core/keys.ts";
import { sv } from "../../core/server/server.ts";
import { Touch_MenuShown } from "../../platform/input_port.ts";
import { COM_ListGameDirs, COM_ListMaps } from "../../core/pak.ts";
import {
  Host_ClientMapName,
  Host_GameName,
  Host_GameSwitchRefusal,
} from "../../core/host_cmd.ts";
import {
  M_List_CenterCursor,
  M_List_Char,
  M_List_ClearSearch,
  M_List_GetScrollbar,
  M_List_KeepSearchVisible,
  M_List_Key,
  M_List_New,
  M_List_Scroll,
  M_List_SelectNextActive,
  m_list_thumb,
  M_List_Update,
  M_List_UseScrollbar,
  M_Ticker_Init,
  M_Ticker_Key,
  M_Ticker_Update,
  type menulist_t,
  type menuticker_t,
} from "./menu_list.ts";
import { cl, cls } from "../../core/client/client.ts";
import { host_timing } from "../../core/host_state.ts";
import { qc_services } from "./qc_services.ts";
import { com_args_state } from "../../core/com_args_state.ts";
import {
  getKeyDest,
  m_maps,
  m_mods,
  m_none,
  M_Screen,
  type m_state_t,
  menu_calls,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import {
  M_DrawCharacter,
  M_DrawEllipsisBar,
  M_DrawTextBox,
  M_Print,
  M_PrintWhite,
  M_RowAt,
} from "./menu_draw.ts";
import {
  hipnoticlevels,
  levels,
  M_LibreQuake,
  M_LibreQuake_Recheck,
  type MenuLevel,
  roguelevels,
} from "./menu_levels.ts";

// LEVELS AND MODS MENUS
//
// Ironwail menu.c M_Menu_Maps_f, M_Menu_Mods_f and their M_List_ boxes
// (menu_list.ts), over the lists of the maps and mods commands (pak.ts).
//
// Deviations: both are laid out inside the 320x200 menu (at most 38 columns
// and 19 rows), where taps outside it go back; Ironwail uses the whole screen.
// There is no Skill menu, so choosing a map starts it at the current skill.
// Level titles come from menu_levels.ts, not each map's worldspawn message,
// and the dots between a name and its title are left out. Mods can't be
// downloaded.
//
// Web-only: while the menu takes taps (Touch_MenuShown) the rows are twice as
// far apart, so fewer show, and the "x-y of n" counter follows the title: at
// the right, the touch Back button covers it.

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
  list: menulist_t;
  ticker: menuticker_t;
  prev_cursor: number;
  /** columns for the name, its padding included */
  namecols: number;
  /** selectable rows */
  count: number;
  /** pixels from one row to the next (M_ListMenu_Layout); 0 until set */
  rowheight: number;
}

const LIST_OFS = 32; // pixels from the top of the box to the first row
const LIST_COLS = 38;
const LIST_X = (320 - LIST_COLS * 8) / 2;
const QBAR = "\x1d\x1e\x1f";
const LIST_HEIGHT = 200 - LIST_OFS - 16; // pixels the rows can take
const LIST_ROW = 8;
// For a finger: 24 CSS pixels or more on a landscape phone 300 or more tall.
// A portrait phone's width limits the menu's scale to about 1, so 16 there
const LIST_TOUCH_ROW = 16;

function M_ListMenu_New(title: string, namecols: number): ListMenu {
  const menu: ListMenu = {
    title,
    items: [],
    list: M_List_New(
      (i) => menu.items[i].selectable,
      (i, text) =>
        menu.items[i].name.toLowerCase().includes(text) ||
        menu.items[i].description.toLowerCase().includes(text),
    ),
    ticker: { scroll_time: 0, scroll_wait_time: 1 },
    prev_cursor: 0,
    namecols,
    count: 0,
    rowheight: 0,
  };
  return menu;
}

const mapsmenu = M_ListMenu_New("Levels", 14);
const modsmenu = M_ListMenu_New("Mods", 16);
let m_mods_prevmenu: m_state_t = m_none;
let m_list_realtime = 0;

/** The list menu that is up (Levels or Mods) */
function M_ListMenu() {
  return menu_state.m_state === m_mods ? modsmenu : mapsmenu;
}

function M_ListMenu_Clear(menu: ListMenu) {
  menu.items.length = 0;
  menu.count = 0;
  M_List_ClearSearch(menu.list);
}

function M_ListMenu_Add(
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

function M_ListMenu_AddDecoration(menu: ListMenu, text: string) {
  menu.items.push({
    name: text,
    description: "",
    selectable: false,
    active: false,
    index: -1,
  });
}

// Puts the box's size and the cursor in order once the items are in
function M_ListMenu_Start(menu: ListMenu, cursor: number) {
  const list = menu.list;
  list.numitems = menu.items.length;
  list.cursor = cursor;
  list.scroll = 0;
  if (cursor < 0) {
    list.cursor = 0;
    M_List_SelectNextActive(list, 0, 1, false);
  }
  menu.rowheight = 0;
  M_ListMenu_Layout(menu);
  menu.prev_cursor = list.cursor;
  M_Ticker_Init(menu.ticker);
  m_list_realtime = host_timing.realtime;
}

// Sizes the box for how it is being used, which can change while it is up
// (the touch overlay appears a frame after a command opens the menu)
function M_ListMenu_Layout(menu: ListMenu) {
  const rowheight = Touch_MenuShown() ? LIST_TOUCH_ROW : LIST_ROW;
  if (rowheight === menu.rowheight) return;

  const list = menu.list;
  menu.rowheight = rowheight;
  list.viewsize = Math.min(
    list.numitems,
    Math.floor(LIST_HEIGHT / rowheight),
  );
  M_List_CenterCursor(list);
}

// The scrollbar's height in 8 pixel cells
function M_ListMenu_Track(menu: ListMenu) {
  return menu.list.viewsize * menu.rowheight / 8;
}

// The box's top, centred in the 320x200 menu
function M_ListMenu_Top(menu: ListMenu) {
  const height = menu.list.viewsize * menu.rowheight + LIST_OFS + 16;
  return ((200 - height) >> 1) & ~7;
}

function M_ListMenu_RowAt(vy: number, slack: number) {
  const menu = M_ListMenu();
  const list = menu.list;
  M_ListMenu_Layout(menu);
  const row = M_RowAt(
    vy,
    M_ListMenu_Top(menu) + LIST_OFS,
    menu.rowheight,
    Math.min(list.viewsize, list.numitems - list.scroll),
    slack,
  );
  if (row < 0 || !menu.items[list.scroll + row].selectable) return -1;
  return list.scroll + row;
}

// A click or tap on the scrollbar jumps there; one on the dots above or below
// the rows scrolls a page (touch has no wheel)
export function M_ListMenu_ClickScroll(vx: number, vy: number) {
  const menu = M_ListMenu();
  const list = menu.list;
  M_ListMenu_Layout(menu);
  if (list.numitems <= list.viewsize) return false;

  // the bands that page are as tall as a row
  const band = menu.rowheight;
  const top = M_ListMenu_Top(menu) + LIST_OFS;
  const bottom = top + list.viewsize * band;
  if (vy >= top - band && vy < top && list.scroll > 0) {
    M_List_Scroll(list, -list.viewsize);
  } else if (
    vy >= bottom && vy < bottom + band &&
    list.scroll + list.viewsize < list.numitems
  ) {
    M_List_Scroll(list, list.viewsize);
  } else if (vx >= LIST_X + (LIST_COLS - 1) * 8 && vy >= top && vy < bottom) {
    M_List_UseScrollbar(list, vy - top, M_ListMenu_Track(menu));
  } else {
    return false;
  }

  qc_services.S_LocalSound("misc/menu1.wav");
  return true;
}

// Ironwail M_PrintScroll: text too long for width characters goes round
function M_PrintScroll(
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
    M_DrawCharacter(x + i * 8, y, tint ? c : c | 128);
    if (++ofs >= len + 5) ofs = 0;
  }
}

function M_ListMenu_Draw() {
  const menu = M_ListMenu();
  const list = menu.list;
  M_ListMenu_Layout(menu);
  const rowheight = menu.rowheight;
  const frametime = Math.max(0, host_timing.realtime - m_list_realtime);
  m_list_realtime = host_timing.realtime;

  M_List_Update(list, frametime);
  if (menu.prev_cursor !== list.cursor) {
    menu.prev_cursor = list.cursor;
    M_Ticker_Init(menu.ticker);
  } else {
    M_Ticker_Update(menu.ticker, frametime);
  }

  const namecols = menu.namecols;
  const desccols = LIST_COLS - 1 - namecols;
  const top = M_ListMenu_Top(menu);
  const y = top + LIST_OFS;
  const bottom = y + list.viewsize * rowheight;
  const match = list.search.toLowerCase();

  M_PrintWhite(LIST_X, top + 8, menu.title);
  M_DrawQuakeBar(LIST_X - 8, top + 16, namecols + 1);
  M_DrawQuakeBar(LIST_X + namecols * 8, top + 16, LIST_COLS + 1 - namecols);

  let first = -1;
  let visible = 0;
  const end = Math.min(list.scroll + list.viewsize, list.numitems);
  for (let idx = list.scroll; idx < end; idx++) {
    const item = menu.items[idx];
    // the text is in the middle of its row
    const iy = y + (idx - list.scroll) * rowheight + ((rowheight - 8) >> 1);

    if (!item.selectable) {
      M_PrintWhite(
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
      M_DrawCharacter(
        LIST_X + j * 8,
        iy,
        item.name.charCodeAt(j) ^ mask ^ (tint ? 128 : 0),
      );
    }
    M_PrintScroll(
      LIST_X + namecols * 8,
      iy,
      desccols,
      item.description,
      idx === list.cursor ? menu.ticker.scroll_time : 0,
      match,
    );

    if (idx === list.cursor) {
      M_DrawCharacter(
        LIST_X - 8,
        iy,
        12 + (Math.floor(host_timing.realtime * 4) & 1),
      );
    }
  }

  const range = (first + 1) + "-" + (first + visible) + " of " + menu.count;
  const shown = visible > 0 ? range : "0 of " + menu.count;
  const countcol = Touch_MenuShown() ?
    menu.title.length + 2 :
    LIST_COLS - shown.length;
  M_Print(LIST_X + countcol * 8, top + 8, shown);

  if (M_List_GetScrollbar(list, M_ListMenu_Track(menu))) {
    M_DrawTextBox(
      LIST_X + (LIST_COLS - 1) * 8 - 4,
      y + m_list_thumb.y - 4,
      0,
      m_list_thumb.height - 1,
    );
    if (list.scroll > 0) M_DrawEllipsisBar(LIST_X, y - 8, LIST_COLS);
    if (list.scroll + list.viewsize < list.numitems) {
      M_DrawEllipsisBar(LIST_X, bottom, LIST_COLS);
    }
  }

  if (list.search !== "") {
    const sy = bottom + 8;
    const text = list.search.slice(-(LIST_COLS - 10));
    M_Print(LIST_X, sy, "Search:");
    M_PrintWhite(LIST_X + 64, sy, text);
    M_DrawCharacter(
      LIST_X + 64 + text.length * 8,
      sy,
      list.search_errtimeout > 0 ? 11 ^ 128 : 11,
    );
  }
}

function M_DrawQuakeBar(x: number, y: number, cols: number) {
  M_DrawCharacter(x, y, 29);
  for (let i = 1; i < cols - 1; i++) M_DrawCharacter(x + i * 8, y, 30);
  M_DrawCharacter(x + (cols - 1) * 8, y, 31);
}

const M_LocalSound = (name: string) => qc_services.S_LocalSound(name);

// The keys both list menus share; true when one was used up
function M_ListMenu_Key(menu: ListMenu, key: number) {
  M_ListMenu_Layout(menu); // PgUp and PgDn move by the rows shown
  if (M_List_Key(menu.list, key, M_LocalSound)) {
    // Ironwail M_List_UpdateMouseSelection: the row now under the mouse
    if (key === K_MWHEELUP || key === K_MWHEELDOWN) {
      menu_calls.M_UpdateHover();
    }
    return true;
  }
  if (M_Ticker_Key(menu.ticker, key, M_LocalSound)) {
    M_List_KeepSearchVisible(menu.list, 1);
    return true;
  }
  // there is no M_Charinput: characters arrive as keys
  if (key >= 32 && key < 127) {
    M_List_Char(menu.list, key, M_LocalSound);
    return true;
  }
  return false;
}

/** The selectable item under the cursor, or null; Enter clears the search */
function M_ListMenu_Choose(menu: ListMenu) {
  M_List_ClearSearch(menu.list);
  const item = menu.items[menu.list.cursor];
  return item !== undefined && item.selectable ? item : null;
}

// Ironwail ExtraMaps_Categorize, as sort keys: add-on maps by start, level,
// end and deathmatch, then id1's by start, episode, end, deathmatch and rest
const MAP_ID_START = 4;

function M_MapType(name: string, base: boolean) {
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

// The level's title in the game options menu's tables, or ""
function M_MapDescription(name: string, base: boolean) {
  const lower = name.toLowerCase();
  const lq = M_LibreQuake();
  let table: readonly MenuLevel[] = [];
  if (lq !== null && (base || lower.startsWith("lq"))) table = lq.levels;
  else if (base) table = levels;
  else if (com_args_state.hipnotic) table = hipnoticlevels;
  else if (com_args_state.rogue) table = roguelevels;
  for (const level of table) {
    if (level.name === lower) return level.description;
  }
  return "";
}

function M_Maps_Init() {
  M_ListMenu_Clear(mapsmenu);
  M_LibreQuake_Recheck();

  const running = cls.state === 2 ? Host_ClientMapName(cl) : ""; // ca_connected
  const maps = COM_ListMaps()
    // a name that would not survive `map "<name>"` is left out
    // deno-lint-ignore no-control-regex
    .filter((map) => !/["\x00-\x1f]/.test(map.name))
    // Deviation: id1's b_*.bsp are item boxes, not levels. Ironwail lists the
    // ones over 32k, which LibreQuake's are
    .filter((map) => !map.base || !map.name.toLowerCase().startsWith("b_"))
    .map((map) => ({ ...map, type: M_MapType(map.name, map.base) }))
    .sort((a, b) => a.type - b.type); // stable: COM_ListMaps sorts by name

  let cursor = -1;
  let active = -1;
  let prev = -1;
  for (const map of maps) {
    // M_Maps_AddSeparator
    if (prev >= 0 && prev !== map.type && map.type >= MAP_ID_START) {
      if (prev < MAP_ID_START) {
        M_ListMenu_AddDecoration(mapsmenu, "");
        const game = M_LibreQuake() !== null ? "LibreQuake" : "Original Quake";
        M_ListMenu_AddDecoration(
          mapsmenu,
          QBAR + " " + game + " levels " + QBAR,
        );
      }
      M_ListMenu_AddDecoration(mapsmenu, "");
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
    M_ListMenu_Add(
      mapsmenu,
      map.name,
      M_MapDescription(map.name, map.base),
      isActive,
    );
  }

  if (mapsmenu.count === 0) M_ListMenu_AddDecoration(mapsmenu, "No maps found");
  M_ListMenu_Start(mapsmenu, cursor >= 0 ? cursor : active);
}

/**
 * Ironwail M_Menu_Maps_f: menu_maps [map]. Deviation: with a map, Ironwail
 * goes on to its Skill menu; here the map is only selected.
 */
export function M_Menu_Maps_f(map: string | null = null) {
  setKeyDest(key_menu);
  menu_state.m_state = m_maps;
  menu_state.m_entersound = true;
  M_Maps_Init();

  if (map !== null) {
    const name = map.replace(/\.bsp$/i, "").toLowerCase();
    const at = mapsmenu.items.findIndex(
      (item) => item.selectable && item.name.toLowerCase() === name,
    );
    if (at < 0) {
      Con_Printf('Couldn\'t find map "%s".\n', name);
      return;
    }
    mapsmenu.list.cursor = at;
    M_List_CenterCursor(mapsmenu.list);
  }
}

// The command reads its argument here: the Maps row opens the menu with
// whatever the last command left in Cmd_Argv
export function M_MenuMaps_Cmd() {
  M_Menu_Maps_f(Cmd_Argc() >= 2 ? Cmd_Argv(1) : null);
}

// What Ironwail's Skill menu sends, at the current skill
function M_Maps_Launch(name: string) {
  setKeyDest(key_game);
  menu_state.m_state = m_none;
  qc_services.IN_RequestPointerLock();
  if (sv.active) {
    Cbuf_AddText("disconnect\n");
  }
  Cbuf_AddText("maxplayers 1\n");
  Cbuf_AddText("deathmatch 0\n");
  Cbuf_AddText("coop 0\n");
  Cbuf_AddText("campaign 0\n");
  Cbuf_AddText('map "' + name + '"\n');
}

function M_Maps_Key(key: number) {
  if (M_ListMenu_Key(mapsmenu, key)) return;

  switch (key) {
    case K_ESCAPE:
      menu_calls.M_Menu_SinglePlayer_f();
      break;
    case K_ENTER: {
      const item = M_ListMenu_Choose(mapsmenu);
      if (item === null) {
        qc_services.S_LocalSound("misc/menu3.wav");
      } else {
        M_Maps_Launch(item.name);
      }
      break;
    }
  }
}

// Ironwail Modlist_GetFullName, for the directories known here
const MOD_TITLES: Record<string, string> = {
  ad: "Arcane Dimensions",
  copper: "Copper",
  ctf: "Capture the Flag",
  dopa: "Dimension of the Past",
  hipnotic: "Scourge of Armagon",
  mg1: "Dimension of the Machine",
  mg3: "Dimension of the Doomed",
  quoth: "Quoth",
  rogue: "Dissolution of Eternity",
};

function M_Mods_Init() {
  M_ListMenu_Clear(modsmenu);
  M_LibreQuake_Recheck();

  const current = Host_GameName().toLowerCase();
  const names = COM_ListGameDirs();
  // id1 is the way back from a mod
  if (!names.some((name) => name.toLowerCase() === "id1")) names.push("id1");
  names.sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1);

  let cursor = -1;
  let others = false;
  for (const name of names) {
    const lower = name.toLowerCase();
    const active = lower === current;
    if (active) cursor = modsmenu.items.length;
    else others = true; // id1 too, which is the way back
    const title = lower === "id1" ?
      (M_LibreQuake() !== null ? "LibreQuake" : "Quake") :
      Object.hasOwn(MOD_TITLES, lower) ?
      MOD_TITLES[lower] :
      "";
    M_ListMenu_Add(modsmenu, name, title, active);
  }

  // Not in Ironwail, whose list also offers downloads: say why there is
  // nothing to choose, and why a choice would be refused (`game` says so only
  // on the console, which the menu hides)
  if (!others) {
    M_ListMenu_AddDecoration(modsmenu, "");
    M_ListMenu_AddDecoration(modsmenu, "No other mods found.");
    M_ListMenu_AddDecoration(modsmenu, "Add a mission pack in Options,");
    M_ListMenu_AddDecoration(modsmenu, "Game data, or open the game with");
    M_ListMenu_AddDecoration(modsmenu, "?game=<directory> in its address.");
  }
  const refusal = Host_GameSwitchRefusal();
  if (refusal !== null) {
    M_ListMenu_AddDecoration(modsmenu, "");
    M_ListMenu_AddDecoration(modsmenu, refusal);
  }

  M_ListMenu_Start(modsmenu, cursor);
}

export function M_Menu_Mods_f() {
  m_mods_prevmenu = getKeyDest() === key_menu &&
      menu_state.m_state !== m_mods ?
    menu_state.m_state :
    m_none;
  setKeyDest(key_menu);
  menu_state.m_state = m_mods;
  menu_state.m_entersound = true;
  M_Mods_Init();
}

function M_Mods_Key(key: number) {
  if (M_ListMenu_Key(modsmenu, key)) return;

  switch (key) {
    case K_ESCAPE:
      menu_state.m_state = m_mods_prevmenu;
      if (m_mods_prevmenu === m_none) setKeyDest(key_game);
      qc_services.S_LocalSound("misc/menu2.wav");
      break;
    case K_ENTER: {
      const item = M_ListMenu_Choose(modsmenu);
      if (item === null) {
        qc_services.S_LocalSound("misc/menu3.wav");
        break;
      }
      // the running game needs no command
      if (!item.active) Cbuf_AddText('game "' + item.name + '"\n');
      menu_calls.M_Menu_Main_f();
      break;
    }
  }
}

// Ironwail's Levels and Mods are one list menu
const listMenuMembers: Partial<MenuScreen> = {
  draw: M_ListMenu_Draw,
  rowAt: M_ListMenu_RowAt,
  hover: (row) => {
    M_ListMenu().list.cursor = row;
  },
  click: (row) => {
    M_ListMenu().list.cursor = row;
    menu_calls.M_Keydown(K_ENTER);
  },
  cursor: () => M_ListMenu().list.cursor,
  dense: true,
};

export const mapsScreen = M_Screen({ ...listMenuMembers, key: M_Maps_Key });
export const modsScreen = M_Screen({ ...listMenuMembers, key: M_Mods_Key });

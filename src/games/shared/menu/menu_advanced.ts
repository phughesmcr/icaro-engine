// Origin: Icaro
// The Options > Advanced menu: the list of pages, and one page (web-only)

import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../../platform/ports/input_port.ts";
import {
  cvarFindVar,
  cvarReset,
  cvarSetValue,
} from "../../../core/console/cvar.ts";
import { type Cvar } from "../../../core/console/cvar_registry.ts";
import {
  advancedPages,
  M_CvarItem_Format,
  M_CvarItem_Fraction,
  M_CvarItem_FromFraction,
  M_CvarItem_IsSlider,
  M_CvarItem_Step,
  M_CvarWhen_Applies,
  type MenuCvarItem,
} from "./menu_cvars.ts";
import { localServer } from "../../../core/host/local_server.ts";
import { cl, cls } from "../../../core/client/client.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import { qc_services } from "../qc_services.ts";
import {
  m_advanced,
  m_advpage,
  M_Row,
  M_Screen,
  menu_state,
  setKeyDest,
} from "./menu_state.ts";
import { M_UpdateHover } from "./menu_dispatch.ts";
import { menu_game } from "./menu_game.ts";
import {
  M_DrawCharacter,
  M_DrawEllipsisBar,
  M_DrawPic,
  M_DrawSlider,
  M_DrawTransPic,
  M_Print,
  M_PrintWhite,
  M_RowAt,
  M_SliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./menu_draw.ts";

// ADVANCED MENU
//
// Web-only addition, no Quake equivalent. Phone and tablet players have no
// console, so Options > Advanced lists pages of the player-facing cvars
// (menu_cvars.ts) that they could otherwise only set there. Each row shows the
// cvar's value; changes go through cvarSetValue like a console change, so the
// archived ones are saved with the config. Long pages scroll like the Keys
// menu, with "more" rows that a tap pages.

const ADV_TOP = 48;
const ADV_VIEWSIZE = 17; // rows 48 to 183; the "more" row below is at 184
const ADV_LABEL_RIGHT = 136; // labels are right-aligned to here
const ADV_CURSOR_X = 144;
const ADV_VALUE_X = 156; // up to 6 characters, clear of the slider at 212
const ADV_RESET_LABEL = "Reset defaults";

// The pages that apply now (M_CvarWhen_Applies), as indexes into
// advancedPages. m_advanced_cursor indexes this list.
const adv_page_list = new Int32Array(advancedPages.length);
let adv_page_count = 0;
let m_advanced_cursor = 0;

// The open page's rows: its registered cvars, then null for the reset row.
// Filled when the page opens, so drawing doesn't look the cvars up.
let ADV_MAX = 0;
for (const page of advancedPages) {
  ADV_MAX = Math.max(ADV_MAX, page.items.length + 1);
}
const adv_items: (MenuCvarItem | null)[] = new Array(ADV_MAX).fill(null);
const adv_vars: (Cvar | null)[] = new Array(ADV_MAX).fill(null);
// The value each row's text was made for, so the text is made only on a change
const adv_shown_value = new Float64Array(ADV_MAX);
const adv_shown_text: string[] = new Array(ADV_MAX).fill("");
let adv_count = 0;
let adv_page = 0;
let adv_cursor = 0;
let adv_scroll = 0;

// Connected to an online server: not this browser's server, nor a demo
function M_Advanced_Remote() {
  return cls.state === 2 && cls.demoplayback !== true &&
    localServer().active !== true; // ca_connected
}

function M_Advanced_Multiplayer() {
  return cls.state === 2 && cl.maxclients !== undefined && cl.maxclients > 1; // ca_connected
}

// Rebuilds the page list, keeping the cursor on the page it was on
function M_Advanced_ListPages() {
  const current = adv_page_count > 0 ? adv_page_list[m_advanced_cursor] : 0;
  const remote = M_Advanced_Remote();
  const multiplayer = M_Advanced_Multiplayer();

  adv_page_count = 0;
  m_advanced_cursor = 0;
  for (let i = 0; i < advancedPages.length; i++) {
    if (
      M_CvarWhen_Applies(advancedPages[i].when, remote, multiplayer) === false
    ) {
      continue;
    }
    if (i <= current) {
      m_advanced_cursor = adv_page_count;
    }
    adv_page_list[adv_page_count] = i;
    adv_page_count++;
  }
}

export function M_Menu_Advanced_f(): void {
  M_Advanced_ListPages();
  setKeyDest(key_menu);
  menu_state.m_state = m_advanced;
  menu_state.m_entersound = true;
}

// The pages leave out the Quake plaque, as the Keys menu does: their
// labels reach x 16, where the plaque is drawn
function M_Advanced_DrawHeader(title: string, plaque: boolean) {
  if (plaque === true) {
    M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  }
  const p = qc_services.Draw_CachePic(menu_game.pics.options);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);
  M_PrintWhite((320 - title.length * 8) >> 1, 32, title);
}

function M_Advanced_Draw() {
  M_Advanced_DrawHeader("Advanced", true);

  for (let i = 0; i < adv_page_count; i++) {
    const title = advancedPages[adv_page_list[i]].title;
    M_Print(ADV_LABEL_RIGHT - title.length * 8, ADV_TOP + i * 8, title);
  }

  M_DrawCharacter(
    ADV_CURSOR_X,
    ADV_TOP + m_advanced_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_Advanced_Key(key: number) {
  const count = adv_page_count;

  switch (key) {
    case K_ESCAPE:
      menu_game.M_Menu_Options_f();
      break;
    case K_ENTER:
    case K_RIGHTARROW:
      M_AdvPage_Open(adv_page_list[m_advanced_cursor]);
      break;
    case K_UPARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      m_advanced_cursor = (m_advanced_cursor + count - 1) % count;
      break;
    case K_DOWNARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      m_advanced_cursor = (m_advanced_cursor + 1) % count;
      break;
  }
}

// Opens page i with the rows whose cvars are registered (in_web.ts's are
// only registered in the browser) and that apply now
function M_AdvPage_Open(i: number) {
  const items = advancedPages[i].items;
  const remote = M_Advanced_Remote();
  const multiplayer = M_Advanced_Multiplayer();
  adv_page = i;
  adv_count = 0;
  for (let j = 0; j < items.length; j++) {
    if (M_CvarWhen_Applies(items[j].when, remote, multiplayer) === false) {
      continue;
    }
    const v = cvarFindVar(items[j].cvar);
    if (v === null) {
      continue;
    }
    adv_items[adv_count] = items[j];
    adv_vars[adv_count] = v;
    adv_count++;
  }

  adv_items[adv_count] = null; // Reset defaults
  adv_vars[adv_count] = null;
  adv_count++;

  adv_shown_value.fill(NaN);
  adv_cursor = 0;
  adv_scroll = 0;

  setKeyDest(key_menu);
  menu_state.m_state = m_advpage;
  menu_state.m_entersound = true;
}

// Keep the cursor row on screen (as M_Keys_AutoScroll)
function M_AdvPage_AutoScroll() {
  if (adv_cursor < adv_scroll) {
    adv_scroll = adv_cursor;
  } else if (adv_cursor >= adv_scroll + ADV_VIEWSIZE) {
    adv_scroll = adv_cursor - ADV_VIEWSIZE + 1;
  }
}

// Scroll by rows, keeping the cursor on screen (as M_Keys_Scroll)
function M_AdvPage_Scroll(rows: number) {
  adv_scroll = Math.min(
    Math.max(adv_scroll + rows, 0),
    Math.max(adv_count - ADV_VIEWSIZE, 0),
  );
  M_UpdateHover();
  if (adv_cursor < adv_scroll) {
    adv_cursor = adv_scroll;
  } else if (adv_cursor >= adv_scroll + ADV_VIEWSIZE) {
    adv_cursor = adv_scroll + ADV_VIEWSIZE - 1;
  }
}

// The "more" rows page the list, as in the keys menu
function M_AdvPage_ClickScroll(_vx: number, vy: number) {
  if (vy >= ADV_TOP - 8 && vy < ADV_TOP && adv_scroll > 0) {
    M_AdvPage_Scroll(-ADV_VIEWSIZE);
    return true;
  }

  const bottom = ADV_TOP + ADV_VIEWSIZE * 8;
  if (
    vy >= bottom && vy < bottom + 8 && adv_scroll + ADV_VIEWSIZE < adv_count
  ) {
    M_AdvPage_Scroll(ADV_VIEWSIZE);
    return true;
  }

  return false;
}

function M_AdvPage_Draw() {
  const page = advancedPages[adv_page];
  M_Advanced_DrawHeader(page.title, false);

  // The page's note sits where the "more" row above goes when scrolled
  if (adv_scroll > 0) {
    M_DrawEllipsisBar(0, ADV_TOP - 8, 40);
  } else if (page.note !== undefined) {
    M_Print((320 - page.note.length * 8) >> 1, ADV_TOP - 8, page.note);
  }
  if (adv_scroll + ADV_VIEWSIZE < adv_count) {
    M_DrawEllipsisBar(0, ADV_TOP + ADV_VIEWSIZE * 8, 40);
  }

  for (let row = 0; row < ADV_VIEWSIZE && adv_scroll + row < adv_count; row++) {
    const i = adv_scroll + row;
    const y = ADV_TOP + row * 8;
    const item = adv_items[i];

    if (item === null) {
      M_Print(ADV_LABEL_RIGHT - ADV_RESET_LABEL.length * 8, y, ADV_RESET_LABEL);
      continue;
    }

    M_Print(ADV_LABEL_RIGHT - item.label.length * 8, y, item.label);

    const value = adv_vars[i]!.value; // a row with an item has its cvar
    if (adv_shown_value[i] !== value) {
      adv_shown_value[i] = value;
      adv_shown_text[i] = M_CvarItem_Format(item, value);
    }

    M_PrintWhite(ADV_VALUE_X, y, adv_shown_text[i]);

    if (M_CvarItem_IsSlider(item)) {
      M_DrawSlider(220, y, M_CvarItem_Fraction(item, value));
    }
  }

  M_DrawCharacter(
    ADV_CURSOR_X,
    ADV_TOP + (adv_cursor - adv_scroll) * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );

  // The cursor row's console name, for players who also use the console
  const v = adv_vars[adv_cursor];
  if (v !== null) {
    M_Print(
      (320 - v.name.length * 8) >> 1,
      ADV_TOP + (ADV_VIEWSIZE + 1) * 8,
      v.name,
    );
  }
}

function M_AdvPage_Adjust(dir: number) {
  const item = adv_items[adv_cursor];
  if (item === null) {
    return;
  }

  qc_services.sLocalSound("misc/menu3.wav");
  cvarSetValue(
    item.cvar,
    M_CvarItem_Step(item, adv_vars[adv_cursor]!.value, dir), // as item
  );
}

// Reset defaults: this page's cvars only (resetall would also reset the
// player's name, colours and the server cvars)
function M_AdvPage_Reset() {
  qc_services.sLocalSound("misc/menu3.wav");
  for (let i = 0; i < adv_count; i++) {
    if (adv_vars[i] !== null) {
      cvarReset(adv_vars[i]!.name); // checked above
    }
  }
}

function M_AdvPage_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      M_Menu_Advanced_f();
      break;
    case K_ENTER:
      if (adv_items[adv_cursor] === null) {
        M_AdvPage_Reset();
      } else {
        M_AdvPage_Adjust(1);
      }
      break;
    case K_UPARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      adv_cursor = (adv_cursor + adv_count - 1) % adv_count;
      M_AdvPage_AutoScroll();
      break;
    case K_DOWNARROW:
      qc_services.sLocalSound("misc/menu1.wav");
      adv_cursor = (adv_cursor + 1) % adv_count;
      M_AdvPage_AutoScroll();
      break;
    case K_LEFTARROW:
      M_AdvPage_Adjust(-1);
      break;
    case K_RIGHTARROW:
      M_AdvPage_Adjust(1);
      break;
  }
}

// Advanced page: tap or click on row i. A tap on a slider sets it there;
// elsewhere on the row it acts as Enter (sliders step up, choices and
// toggles step and wrap, the last row resets the page).
function M_AdvPage_Touch(vx: number, i: number) {
  const item = adv_items[i];
  adv_cursor = i;

  if (item !== null && M_CvarItem_IsSlider(item) && vx >= SLIDER_TAP_LEFT) {
    qc_services.sLocalSound("misc/menu3.wav");
    cvarSetValue(
      item.cvar,
      M_CvarItem_FromFraction(item, M_SliderTapFraction(vx)),
    );
  } else {
    M_AdvPage_Key(K_ENTER);
  }
}

function M_AdvancedRows() {
  const rows = [];
  for (let i = 0; i < adv_page_count; i++) {
    const title = advancedPages[adv_page_list[i]].title;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    rows.push(M_Row("advanced." + slug, title));
  }
  return rows;
}

function M_AdvPageRows() {
  const rows = [];
  for (let i = 0; i < adv_count; i++) {
    const item = adv_items[i];
    if (item === null) {
      rows.push(M_Row("advpage.reset", ADV_RESET_LABEL));
      continue;
    }
    const kind = M_CvarItem_IsSlider(item) ?
      "slider" :
      item.values !== undefined ?
      "choice" :
      "toggle";
    rows.push(M_Row(
      "advpage." + item.cvar,
      item.label,
      kind,
      M_CvarItem_Format(item, adv_vars[i]!.value), // a row with an item has its cvar
    ));
  }
  return rows;
}

// The Advanced list and its pages in menuScreens
export const advancedScreen = M_Screen({
  draw: M_Advanced_Draw,
  key: M_Advanced_Key,
  rowAt: (vy, slack) => M_RowAt(vy, ADV_TOP, 8, adv_page_count, slack),
  hover: (row) => {
    m_advanced_cursor = row;
  },
  click: (row) => {
    m_advanced_cursor = row;
    M_Advanced_Key(K_ENTER);
  },
  cursor: () => m_advanced_cursor,
  dense: true,
  rows: M_AdvancedRows,
});

export const advPageScreen = M_Screen({
  draw: M_AdvPage_Draw,
  key: M_AdvPage_Key,
  clickScroll: M_AdvPage_ClickScroll,
  rowAt: (vy, slack) => {
    const row = M_RowAt(
      vy,
      ADV_TOP,
      8,
      Math.min(ADV_VIEWSIZE, adv_count - adv_scroll),
      slack,
    );
    return row < 0 ? -1 : adv_scroll + row;
  },
  hover: (row) => {
    adv_cursor = row;
  },
  click: (row, vx) => M_AdvPage_Touch(vx, row),
  cursor: () => adv_cursor,
  dense: true,
  rows: M_AdvPageRows,
});

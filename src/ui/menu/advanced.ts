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
} from "../../platform/key_codes.ts";
import { cvarFindVar, cvarReset, cvarSetValue } from "../../console/cvar.ts";
import { type Cvar } from "../../console/cvar_registry.ts";
import {
  advancedPages,
  mCvarItemFormat,
  mCvarItemFraction,
  mCvarItemFromFraction,
  mCvarItemIsSlider,
  mCvarItemStep,
  mCvarWhenApplies,
  type MenuCvarItem,
} from "./cvars.ts";
import { localServer } from "../../host/local_server.ts";
import { cl, cls } from "../../client/session.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import {
  m_advanced,
  m_advpage,
  menuState,
  mRow,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import { mUpdateHover } from "./dispatch.ts";
import { menuGame } from "./game.ts";
import {
  mDrawCursor,
  mDrawEllipsisBar,
  mDrawPic,
  mDrawSlider,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
  mSliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./draw.ts";
import { mTapConfirm } from "./big_rows.ts";

// ADVANCED MENU
//
// Web-only addition, no Quake equivalent. Phone and tablet players have no
// console, so Options > Advanced lists pages of the player-facing cvars
// (cvars.ts) that they could otherwise only set there. Each row shows the
// cvar's value; changes go through cvarSetValue like a console change, so the
// archived ones are saved with the config. Long pages scroll like the Keys
// menu, with "more" rows that a tap pages.

const ADV_TOP = 48;
const ADV_VIEWSIZE = 17; // rows 48 to 183; the "more" row below is at 184
const ADV_LABEL_RIGHT = 136; // labels are right-aligned to here
const ADV_CURSOR_X = 144;
const ADV_VALUE_X = 156; // up to 6 characters, 8 on a choice row; the slider is at 220
const ADV_RESET_LABEL = "Reset defaults";

// The pages that apply now (mCvarWhenApplies), as indexes into
// advancedPages. mAdvancedCursor indexes this list.
const advPageList = new Int32Array(advancedPages.length);
let advPageCount = 0;
let mAdvancedCursor = 0;

// The open page's rows: its registered cvars, then null for the reset row.
// Filled when the page opens, so drawing doesn't look the cvars up.
let ADV_MAX = 0;
for (const page of advancedPages) {
  ADV_MAX = Math.max(ADV_MAX, page.items.length + 1);
}
const advItems: (MenuCvarItem | null)[] = new Array(ADV_MAX).fill(null);
const advVars: (Cvar | null)[] = new Array(ADV_MAX).fill(null);
// The value each row's text was made for, so the text is made only on a change
const advShownValue = new Float64Array(ADV_MAX);
const advShownText: string[] = new Array(ADV_MAX).fill("");
let advCount = 0;
let advPage = 0;
let advCursor = 0;
let advScroll = 0;

// Connected to an online server: not this browser's server, nor a demo
function mAdvancedRemote() {
  return cls.state === 2 && cls.demoplayback !== true &&
    localServer().active !== true; // ca_connected
}

function mAdvancedMultiplayer() {
  return cls.state === 2 && cl.maxclients !== undefined && cl.maxclients > 1; // ca_connected
}

// Rebuilds the page list, keeping the cursor on the page it was on
function mAdvancedListPages() {
  const current = advPageCount > 0 ? advPageList[mAdvancedCursor] : 0;
  const remote = mAdvancedRemote();
  const multiplayer = mAdvancedMultiplayer();

  advPageCount = 0;
  mAdvancedCursor = 0;
  for (let i = 0; i < advancedPages.length; i++) {
    if (
      mCvarWhenApplies(advancedPages[i].when, remote, multiplayer) === false
    ) {
      continue;
    }
    if (i <= current) {
      mAdvancedCursor = advPageCount;
    }
    advPageList[advPageCount] = i;
    advPageCount++;
  }
}

export function mMenuAdvancedF(): void {
  mAdvancedListPages();
  setKeyDest(key_menu);
  menuState.mState = m_advanced;
  menuState.mEntersound = true;
}

// The pages leave out the Quake plaque, as the Keys menu does: their
// labels reach x 16, where the plaque is drawn
function mAdvancedDrawHeader(title: string, plaque: boolean) {
  if (plaque === true) {
    mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  }
  const p = qcServices.drawCachePic(menuGame.pics.options);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);
  mPrintWhite((320 - title.length * 8) >> 1, 32, title);
}

function mAdvancedDraw() {
  mAdvancedDrawHeader("Advanced", true);

  for (let i = 0; i < advPageCount; i++) mAdvancedDrawRow(i, ADV_TOP + i * 8);
  mDrawCursor(ADV_CURSOR_X, ADV_TOP + mAdvancedCursor * 8);
}

function mAdvancedDrawRow(i: number, y: number) {
  const title = advancedPages[advPageList[i]].title;
  mPrint(ADV_LABEL_RIGHT - title.length * 8, y, title);
}

function mAdvancedKey(key: number) {
  const count = advPageCount;

  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuOptionsF();
      break;
    case K_ENTER:
    case K_RIGHTARROW:
      mAdvPageOpen(advPageList[mAdvancedCursor]);
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mAdvancedCursor = (mAdvancedCursor + count - 1) % count;
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mAdvancedCursor = (mAdvancedCursor + 1) % count;
      break;
  }
}

// Opens page i with the rows whose cvars are registered (browser input's are
// only registered in the browser) and that apply now
function mAdvPageOpen(i: number) {
  const items = advancedPages[i].items;
  const remote = mAdvancedRemote();
  const multiplayer = mAdvancedMultiplayer();
  advPage = i;
  advCount = 0;
  for (let j = 0; j < items.length; j++) {
    if (mCvarWhenApplies(items[j].when, remote, multiplayer) === false) {
      continue;
    }
    const v = cvarFindVar(items[j].cvar);
    if (v === null) {
      continue;
    }
    advItems[advCount] = items[j];
    advVars[advCount] = v;
    advCount++;
  }

  advItems[advCount] = null; // Reset defaults
  advVars[advCount] = null;
  advCount++;

  advShownValue.fill(NaN);
  advCursor = 0;
  advScroll = 0;

  setKeyDest(key_menu);
  menuState.mState = m_advpage;
  menuState.mEntersound = true;
}

// Keep the cursor row on screen (as mKeysAutoScroll)
function mAdvPageAutoScroll() {
  if (advCursor < advScroll) {
    advScroll = advCursor;
  } else if (advCursor >= advScroll + ADV_VIEWSIZE) {
    advScroll = advCursor - ADV_VIEWSIZE + 1;
  }
}

// Scroll by rows, keeping the cursor on screen (as mKeysScroll)
function mAdvPageScroll(rows: number) {
  advScroll = Math.min(
    Math.max(advScroll + rows, 0),
    Math.max(advCount - ADV_VIEWSIZE, 0),
  );
  mUpdateHover();
  if (advCursor < advScroll) {
    advCursor = advScroll;
  } else if (advCursor >= advScroll + ADV_VIEWSIZE) {
    advCursor = advScroll + ADV_VIEWSIZE - 1;
  }
}

// The "more" rows page the list, as in the keys menu
function mAdvPageClickScroll(_vx: number, vy: number) {
  if (vy >= ADV_TOP - 8 && vy < ADV_TOP && advScroll > 0) {
    mAdvPageScroll(-ADV_VIEWSIZE);
    return true;
  }

  const bottom = ADV_TOP + ADV_VIEWSIZE * 8;
  if (
    vy >= bottom && vy < bottom + 8 && advScroll + ADV_VIEWSIZE < advCount
  ) {
    mAdvPageScroll(ADV_VIEWSIZE);
    return true;
  }

  return false;
}

function mAdvPageDraw() {
  const page = advancedPages[advPage];
  mAdvancedDrawHeader(page.title, false);

  // The page's note sits where the "more" row above goes when scrolled
  if (advScroll > 0) {
    mDrawEllipsisBar(0, ADV_TOP - 8, 40);
  } else if (page.note !== undefined) {
    mPrint((320 - page.note.length * 8) >> 1, ADV_TOP - 8, page.note);
  }
  if (advScroll + ADV_VIEWSIZE < advCount) {
    mDrawEllipsisBar(0, ADV_TOP + ADV_VIEWSIZE * 8, 40);
  }

  for (let row = 0; row < ADV_VIEWSIZE && advScroll + row < advCount; row++) {
    mAdvPageDrawRow(advScroll + row, ADV_TOP + row * 8);
  }

  mDrawCursor(ADV_CURSOR_X, ADV_TOP + (advCursor - advScroll) * 8);
  mAdvPageDrawName(ADV_TOP + (ADV_VIEWSIZE + 1) * 8);
}

function mAdvPageDrawRow(i: number, y: number) {
  const item = advItems[i];
  if (item === null) {
    mPrint(ADV_LABEL_RIGHT - ADV_RESET_LABEL.length * 8, y, ADV_RESET_LABEL);
    return;
  }

  mPrint(ADV_LABEL_RIGHT - item.label.length * 8, y, item.label);

  const value = advVars[i]!.value; // a row with an item has its cvar
  if (advShownValue[i] !== value) {
    advShownValue[i] = value;
    advShownText[i] = mCvarItemFormat(item, value);
  }

  mPrintWhite(ADV_VALUE_X, y, advShownText[i]);

  if (mCvarItemIsSlider(item)) {
    mDrawSlider(220, y, mCvarItemFraction(item, value));
  }
}

// The cursor row's console name, for players who also use the console
function mAdvPageDrawName(y: number) {
  const v = advVars[advCursor];
  if (v !== null) mPrint((320 - v.name.length * 8) >> 1, y, v.name);
}

function mAdvPageDrawFooter(y: number) {
  const note = advancedPages[advPage].note;
  if (note !== undefined) mPrint((320 - note.length * 8) >> 1, y, note);
  mAdvPageDrawName(note !== undefined ? y + 8 : y);
}

function mAdvPageAdjust(dir: number) {
  const item = advItems[advCursor];
  if (item === null) {
    return;
  }

  qcServices.sLocalSound("misc/menu3.wav");
  cvarSetValue(
    item.cvar,
    mCvarItemStep(item, advVars[advCursor]!.value, dir), // as item
  );
}

// Reset defaults: this page's cvars only (resetall would also reset the
// player's name, colours and the server cvars)
function mAdvPageReset() {
  qcServices.sLocalSound("misc/menu3.wav");
  for (let i = 0; i < advCount; i++) {
    if (advVars[i] !== null) {
      cvarReset(advVars[i]!.name); // checked above
    }
  }
}

function mAdvPageKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      mMenuAdvancedF();
      break;
    case K_ENTER:
      if (advItems[advCursor] === null) {
        mAdvPageReset();
      } else {
        mAdvPageAdjust(1);
      }
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      advCursor = (advCursor + advCount - 1) % advCount;
      mAdvPageAutoScroll();
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      advCursor = (advCursor + 1) % advCount;
      mAdvPageAutoScroll();
      break;
    case K_LEFTARROW:
      mAdvPageAdjust(-1);
      break;
    case K_RIGHTARROW:
      mAdvPageAdjust(1);
      break;
  }
}

// Advanced page: tap or click on row i. A tap on a slider sets it there;
// elsewhere on the row it acts as Enter (sliders step up, choices and
// toggles step and wrap, the last row resets the page).
function mAdvPageTouch(vx: number, i: number) {
  const item = advItems[i];
  advCursor = i;
  mAdvPageAutoScroll(); // (a big row can be off the small list's page)

  if (item !== null && mCvarItemIsSlider(item) && vx >= SLIDER_TAP_LEFT) {
    qcServices.sLocalSound("misc/menu3.wav");
    cvarSetValue(
      item.cvar,
      mCvarItemFromFraction(item, mSliderTapFraction(vx)),
    );
  } else {
    mTapConfirm(
      item === null ? "Reset this page's settings\nto their defaults?\n" : null,
      () => mAdvPageKey(K_ENTER),
    );
  }
}

function mAdvancedRows() {
  const rows = [];
  for (let i = 0; i < advPageCount; i++) {
    const title = advancedPages[advPageList[i]].title;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    rows.push(mRow("advanced." + slug, title));
  }
  return rows;
}

function mAdvPageRows() {
  const rows = [];
  for (let i = 0; i < advCount; i++) {
    const item = advItems[i];
    if (item === null) {
      rows.push(mRow("advpage.reset", ADV_RESET_LABEL));
      continue;
    }
    // The page prints every value as text beside its bar ("water", "80"), so
    // a slider carries that text and no ends, and is read as drawn
    rows.push(mRow(
      "advpage." + item.cvar,
      item.label,
      mCvarItemIsSlider(item) ?
        "slider" :
        item.values !== undefined ?
        "choice" :
        "toggle",
      mCvarItemFormat(item, advVars[i]!.value), // a row with an item has its cvar
    ));
  }
  return rows;
}

// The Advanced list and its pages in menuScreens
export const advancedScreen = mScreen({
  draw: mAdvancedDraw,
  key: mAdvancedKey,
  big: {
    title: () => "Advanced",
    count: () => advPageCount,
    drawRow: mAdvancedDrawRow,
    cursorX: ADV_CURSOR_X,
  },
  rowAt: (vy) => mRowAt(vy, ADV_TOP, 8, advPageCount),
  hover: (row) => {
    mAdvancedCursor = row;
  },
  click: (row) => {
    mAdvancedCursor = row;
    mAdvancedKey(K_ENTER);
  },
  cursor: () => mAdvancedCursor,
  rows: mAdvancedRows,
});

export const advPageScreen = mScreen({
  draw: mAdvPageDraw,
  key: mAdvPageKey,
  clickScroll: mAdvPageClickScroll,
  big: {
    title: () => advancedPages[advPage].title,
    count: () => advCount,
    drawRow: mAdvPageDrawRow,
    cursorX: ADV_CURSOR_X,
    footerHeight: 18,
    drawFooter: mAdvPageDrawFooter,
  },
  rowAt: (vy) => {
    const row = mRowAt(
      vy,
      ADV_TOP,
      8,
      Math.min(ADV_VIEWSIZE, advCount - advScroll),
    );
    return row < 0 ? -1 : advScroll + row;
  },
  hover: (row) => {
    advCursor = row;
    mAdvPageAutoScroll();
  },
  click: (row, vx) => mAdvPageTouch(vx, row),
  cursor: () => advCursor,
  rows: mAdvPageRows,
});

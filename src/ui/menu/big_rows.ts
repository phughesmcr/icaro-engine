// Origin: Icaro
// Menus as rows tall enough for a finger (BigRows), drawn in place of a screen's
// own small ones while the menu takes taps. A list too long for the screen
// scrolls with its cursor and gets a "More" button under it.

import { hostTiming } from "../../sim/frame_clock.ts";
import { touchMenuShown } from "../../platform/ports/input_port.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { scrModalMessage } from "../screen/modal.ts";
import {
  mDrawCursor,
  mDrawDot,
  mDrawPic,
  mDrawTransPic,
  menuRoom,
  mFill,
  mPrintWhite,
  mRowAt,
} from "./draw.ts";
import { menuGame } from "./game.ts";
import { type BigRows, type MenuScreen, menuState } from "./menu_state.ts";

/** From the top of the menu to the first row, under a title in text */
export const BIG_TITLE = 26;
const BIG_PIC = 30; // and under a picture
// A list that is only just too long gets rows down to this much of their height
// before it scrolls
const SQUEEZE = 0.8;

// The open menu's list, in menu units (mBigFit)
let rows: BigRows | null = null; // whose it is
let count = 0;
let first = 0; // the first row shown
let shown = 0; // how many are
let top = 0; // the first row's top
let height = 0; // of a row
let cursor = -1; // the screen's, as last seen
let inView = 0; // the row to keep on the page: the cursor's, or one past it

/** Scrolls the list back to its top, or as near as shows the cursor */
export function mBigTop(): void {
  first = inView = 0;
  cursor = -1;
}

/**
 * Keeps a row on the page until the cursor next moves, which a row that takes
 * taps only needs: the cursor never goes there
 */
export function mBigShow(row: number): void {
  inView = row;
}

// Sizes the list for the screen, and scrolls it no further than it takes to show
// the cursor, or the row a tap or "More" went to since it moved
function mBigFit(screen: MenuScreen, big: BigRows): void {
  if (big !== rows) {
    rows = big;
    mBigTop();
  }
  const header = big.pic !== undefined ? BIG_PIC : BIG_TITLE;
  const footer = big.footerHeight ?? 0;
  const room = menuRoom.height - header - footer;

  count = big.count();
  height = menuRoom.row;
  shown = count;
  if (count * height > room) {
    const squeezed = Math.floor(room / count);
    if (squeezed >= height * SQUEEZE) height = squeezed;
    else {
      // "More" takes a row's place, beside at least one
      shown = Math.max(1, Math.floor(room / height) - 1);
      height = Math.min(height, Math.floor(room / (shown + 1)));
    }
  }

  const list = (shown < count ? shown + 1 : count) * height;
  const total = header + list + footer;
  menuRoom.top = total > 200 ? (200 - total) >> 1 : 0;
  menuRoom.bottom = Math.max(200, menuRoom.top + total);
  top = menuRoom.top + header;

  const at = screen.cursor?.() ?? -1;
  if (at !== cursor) {
    cursor = at;
    if (at >= 0) inView = at;
  }
  if (inView < first) first = inView;
  else if (inView >= first + shown) first = inView - shown + 1;
  first = Math.max(0, Math.min(first, count - shown));
}

/** The row under menu y, or -1 */
export function mBigRowAt(
  screen: MenuScreen,
  big: BigRows,
  vy: number,
): number {
  mBigFit(screen, big);
  const row = mRowAt(vy, top, height, shown);
  if (row < 0 || big.selectable?.(first + row) === false) return -1;
  return first + row;
}

/** A tap at menu y: on "More" it shows the next rows, or the first again */
export function mBigClickMore(
  screen: MenuScreen,
  big: BigRows,
  vy: number,
): boolean {
  mBigFit(screen, big);
  if (shown === count || mRowAt(vy, top + shown * height, height, 1) < 0) {
    return false;
  }
  qcServices.sLocalSound("misc/menu1.wav");
  first = first + shown >= count ? 0 : Math.min(first + shown, count - shown);
  screen.hover?.(first);
  cursor = screen.cursor?.() ?? -1;
  inView = first;
  return true;
}

export function mBigDraw(screen: MenuScreen, big: BigRows): void {
  mBigFit(screen, big);

  const y = menuRoom.top;
  if (big.plaque === true) {
    mDrawTransPic(16, y + 4, qcServices.drawCachePic(menuGame.pics.plaque));
  }
  if (big.pic !== undefined) {
    const p = qcServices.drawCachePic(big.pic());
    mDrawPic((320 - (p !== null ? p.width : 0)) / 2, y + 4, p);
  } else if (big.title !== undefined) {
    const title = big.title();
    mPrintWhite((320 - title.length * 8) >> 1, y + 10, title);
  }

  // with a plaque, clear of it
  const x = big.plaque === true ? 52 : 0;
  const width = big.plaque === true ? 260 : 320;
  const text = (height - 8) >> 1; // from a row's top to its line of text
  for (let i = 0; i < shown; i++) {
    const rowTop = top + i * height;
    mFill(x, rowTop + 1, width, height - 2, 0);
    big.drawRow(first + i, rowTop + text);
    if (first + i !== cursor) continue;
    if (big.cursorX !== undefined) mDrawCursor(big.cursorX, rowTop + text);
    else mDrawDot(rowTop + text);
  }

  let bottom = top + shown * height;
  if (shown < count) {
    const label = first + shown >= count ? "Back to the top" : "More...";
    mFill(x, bottom + 1, width, height - 2, 0);
    mPrintWhite(x + ((width - label.length * 8) >> 1), bottom + text, label);
    bottom += height;
  }
  big.drawFooter?.(bottom + 2);
}

/**
 * Does act for a tap or click on a row. One tap is enough on big rows, so there
 * the player is asked first when question says what act throws away.
 */
export function mTapConfirm(question: string | null, act: () => void): void {
  if (question === null || !touchMenuShown()) {
    act();
    return;
  }
  menuState.mModalTime = hostTiming.realtime;
  scrModalMessage(question, (yes) => {
    if (yes) act();
  });
}

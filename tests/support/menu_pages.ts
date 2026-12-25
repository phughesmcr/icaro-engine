// The open menu's rows as text, and the finger-sized menus' "More" button
// (src/ui/menu/big_rows.ts), for the tests of several menus.

import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
} from "../../src/ui/canvas.ts";
import {
  mDraw,
  mMenuRowAt,
  mMenuRows,
  mTouchInput,
} from "../../src/ui/menu/dispatch.ts";
import type { MenuRow } from "../../src/ui/menu/menu_state.ts";
import { assertExists } from "./assert.ts";

/** The open menu's rows as text; it must be a menu that has some */
export function menuRows(): MenuRow[] {
  const rows = mMenuRows();
  assertExists(rows, "the open menu has no rows");
  return rows;
}

// The rows on the page now, as a string, and the y of the last of them
function page(): [string, number] {
  mDraw();
  const rows: number[] = [];
  let last = 0;
  for (let y = 0; y < 200; y++) {
    const row = mMenuRowAt(160, y);
    if (row < 0) continue;
    if (rows[rows.length - 1] !== row) rows.push(row);
    last = y;
  }
  return [rows.join(), last];
}

/** The rows on the open menu's pages, in order, tapping "More" eight times */
export function pagedRows(): number[] {
  const seen = new Set<number>();
  const w = drawGetVirtualWidth();
  const h = drawGetVirtualHeight();
  for (let n = 0; n < 9; n++) {
    const [rows, last] = page();
    for (const row of rows.split(",")) if (row !== "") seen.add(+row);
    // "More" is the slot after the rows, or after a gap that ends the page
    // (a tap on a gap or below the list does nothing)
    for (let below = 12; below < 120; below += 12) {
      mTouchInput(w / 2, last + below + (h - 200) / 2, w, h);
      if (page()[0] !== rows) break;
    }
  }
  return [...seen].sort((a, b) => a - b);
}

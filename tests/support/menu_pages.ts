// The finger-sized menus' "More" button (src/ui/menu/big_rows.ts), for the tests
// of several menus.

import {
  drawGetVirtualHeight,
  drawGetVirtualWidth,
} from "../../src/ui/canvas.ts";
import { mDraw, mMenuRowAt, mTouchInput } from "../../src/ui/menu/dispatch.ts";

/** The rows on the open menu's pages, in order, tapping "More" eight times */
export function pagedRows(): number[] {
  const seen = new Set<number>();
  const w = drawGetVirtualWidth();
  const h = drawGetVirtualHeight();
  for (let page = 0; page < 9; page++) {
    mDraw();
    let last = 0;
    for (let y = 0; y < 200; y++) {
      const row = mMenuRowAt(160, y);
      if (row < 0) continue;
      seen.add(row);
      last = y;
    }
    mTouchInput(w / 2, last + 12 + (h - 200) / 2, w, h);
  }
  return [...seen].sort((a, b) => a - b);
}

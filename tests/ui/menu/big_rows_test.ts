// The menus' finger-sized rows: their size on phones held either way, one tap
// to act, "More", and what asks first.

import { keyState } from "../../../src/console/keys/key_state.ts";
import { assertEqual, assertExists } from "../../support/assert.ts";
import { TC_BindClient } from "../../support/client_bind.ts";
import { cls } from "../../../src/client/session.ts";
import * as cmd from "../../../src/console/cmd.ts";
import * as keys from "../../../src/console/keys/keys.ts";
import { keyStringToKeynum } from "../../../src/console/keys/tables.ts";
import * as keyCodes from "../../../src/platform/key_codes.ts";
import {
  inputDriverInstall,
  inputDriverRecord,
} from "../../../src/platform/ports/input_port.ts";
import { storageSetSetting } from "../../../src/platform/ports/storage_port.ts";
import { hostTiming } from "../../../src/sim/frame_clock.ts";
import { drawSetExternals } from "../../../src/ui/canvas.ts";
import * as dispatch from "../../../src/ui/menu/dispatch.ts";
import { mMenuCanvasScale } from "../../../src/ui/menu/draw.ts";
import { type MenuGame, menuGame } from "../../../src/ui/menu/game.ts";
import { keysScreen, mMenuKeysF } from "../../../src/ui/menu/keys.ts";
import * as state from "../../../src/ui/menu/menu_state.ts";
import {
  loadScreen,
  mMenuLoadF,
  saveScreen,
} from "../../../src/ui/menu/save.ts";
import { saveKey } from "../../../src/platform/save_names.ts";

const ran: string[] = [];
const acted: number[] = [];
let count = 0;
let cursor = 0;
let footer = NaN;
let footerHeight = 10;

// A game's own screen, with big rows and without
const list = state.mScreen({
  rowAt: (vy) => vy >= 32 && vy < 32 + count * 8 ? (vy - 32) >> 3 : -1,
  hover: (row) => cursor = row,
  click: (row) => {
    cursor = row;
    acted.push(row);
  },
  cursor: () => cursor,
});
const bigList: state.MenuScreen = {
  ...list,
  big: {
    title: () => "A list",
    count: () => count,
    drawRow: () => {},
    get footerHeight() {
      return footerHeight;
    },
    drawFooter: (y) => footer = y,
  },
};

// what it leaves out throws, as before a game sets its menus
const game: MenuGame = {
  ...menuGame,
  screens: {
    [state.m_options]: bigList,
    [state.m_help]: list,
    [state.m_load]: loadScreen,
    [state.m_save]: saveScreen,
    [state.m_keys]: keysScreen,
  },
  mMenuMainF: () => {},
  mMenuSinglePlayerF: () => {},
  mMenuOptionsF: () => {},
  pics: {
    ...menuGame.pics,
    plaque: "plaque",
    keys: "keys",
    load: "load",
    save: "save",
  },
  bindnames: [
    ["+attack", "fire"],
    ["+jump", "jump"],
    ...Array.from(
      { length: 28 },
      (_, i) => ["impulse " + (i + 1), "i" + i] as const,
    ),
  ],
};

let w = 0;
let h = 0;
function setScreen(width: number, height: number): void {
  w = width;
  h = height;
  drawSetExternals({ vid: { width, height } });
}

// A tap at a point in menu space
function tap(vx: number, vy: number): void {
  const scale = mMenuCanvasScale();
  dispatch.mTouchInput(
    (vx - 160) * scale + w / 2,
    (vy - 100) * scale + h / 2,
    w,
    h,
  );
}

interface ShownRow {
  /** its height in CSS pixels */
  css: number;
  /** the menu y of its middle */
  y: number;
}

function shownRows(): Map<number, ShownRow> {
  dispatch.mDraw();
  const found = new Map<number, number[]>();
  for (let y = -400; y < 600; y++) {
    const row = dispatch.mMenuRowAt(160, y);
    if (row >= 0) found.set(row, [...(found.get(row) ?? []), y]);
  }
  const scale = mMenuCanvasScale();
  return new Map(
    [...found].map(([row, ys]) => [
      row,
      { css: ys.length * scale, y: ys[0] + ys.length / 2 },
    ]),
  );
}

function rowOf(rows: Map<number, ShownRow>, row: number): ShownRow {
  const shown = rows.get(row);
  assertExists(shown, "no row " + row);
  return shown;
}

function tapRow(row: number): void {
  tap(160, rowOf(shownRows(), row).y);
  cmd.cbufExecute();
}

function tapMore() {
  const [above, last] = [...shownRows().values()].slice(-2);
  tap(160, 2 * last.y - above.y);
}

function open(id: state.MState): void {
  state.menuState.mState = id;
  state.setKeyDest(keyCodes.key_menu);
}

function answer(letter: string): void {
  assertEqual(keys.keyModalActive(), true, "asks first");
  keys.keyEvent(letter.charCodeAt(0), true);
  keys.keyEvent(letter.charCodeAt(0), false);
  cmd.cbufExecute();
}

function keysCursor(): number {
  const { cursor } = keysScreen;
  assertExists(cursor);
  return cursor();
}

function bigTest(
  name: string,
  fn: (touch: (on: boolean) => void) => void,
): void {
  Deno.test(name, () => {
    const driver = { ...inputDriverRecord() };
    const saved = { state: cls.state, realtime: hostTiming.realtime };
    try {
      cmd.cbufInit();
      cmd.cmdInit();
      keys.keyInit();
      for (const name of ["load", "save"]) {
        cmd.cmdAddCommand(
          name,
          () => ran.push(name + " " + cmd.cmdArgv(1)),
        );
      }
      TC_BindClient({ drawCachePic: () => ({ width: 100, height: 20 }) });
      dispatch.mInitMenus(game);
      ran.length = acted.length = 0;
      cursor = 0;
      setScreen(740, 360);
      inputDriverInstall({ ...driver, touchMenuShown: () => true });
      fn((on) => inputDriverInstall({ ...driver, touchMenuShown: () => on }));
    } finally {
      inputDriverInstall(driver);
      Object.assign(cls, { state: saved.state });
      hostTiming.realtime = saved.realtime;
      drawSetExternals({ vid: { width: 640, height: 480 } });
      state.menuState.mState = state.m_none;
      state.setKeyDest(keyCodes.key_game);
    }
  });
}

bigTest("a phone held sideways: one tap acts, and More shows the rest", () => {
  count = 14;
  open(state.m_options);
  let rows = shownRows();
  assertEqual([...rows.keys()].join(), "0,1,2,3,4", "the first page");
  assertEqual(rowOf(rows, 0).css > 40, true, "tall: " + rowOf(rows, 0).css);

  tapRow(3);
  assertEqual(acted.join(), "3", "one tap, on a row without the cursor");

  tapMore();
  rows = shownRows();
  assertEqual([...rows.keys()].join(), "5,6,7,8,9", "the next page");
  assertEqual(cursor, 5, "the cursor comes along");
  tapMore();
  assertEqual([...shownRows().keys()].join(), "9,10,11,12,13", "the last");
  tapMore();
  assertEqual([...shownRows().keys()].join(), "0,1,2,3,4", "and the first");
  assertEqual(acted.length, 1, "More is no row");

  // keys move the cursor, which scrolls the list
  cursor = 12;
  assertEqual([...shownRows().keys()].join(), "8,9,10,11,12", "to the cursor");
});

bigTest(
  "a list that is only just too long gets shorter rows, not pages",
  () => {
    count = 7;
    open(state.m_options);
    const rows = shownRows();
    assertEqual(rows.size, 7, "all there");
    assertEqual(
      rowOf(rows, 6).css > 36,
      true,
      "still tall: " + rowOf(rows, 6).css,
    );
  },
);

bigTest("a screen too short for two rows still shows one, and More", () => {
  count = 4;
  footerHeight = 100;
  setScreen(740, 200);
  open(state.m_options);
  try {
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      const rows = [...shownRows()];
      assertEqual(rows.length, 1, "one row");
      const [row, { css, y }] = rows[0];
      seen.push(row);
      tap(160, y + css);
    }
    assertEqual(seen.join(), "0,1,2,3", "each in turn");
  } finally {
    footerHeight = 10;
  }
});

bigTest(
  "a phone held upright: a list taller than the menu's box, and taps on all of it",
  () => {
    setScreen(375, 812);
    count = 14;
    open(state.m_options);
    const rows = shownRows();
    assertEqual(rows.size, 14, "no pages");
    assertEqual(rowOf(rows, 0).css > 42, true, "tall: " + rowOf(rows, 0).css);
    assertEqual(
      rowOf(rows, 0).y < 0 && rowOf(rows, 13).y > 200,
      true,
      "past the box",
    );
    assertEqual(footer > rowOf(rows, 13).y, true, "the footer is under it");

    tapRow(0);
    tapRow(13);
    assertEqual(acted.join(), "0,13", "its ends take taps");
  },
);

bigTest(
  "a mouse, and a game's screen without big rows, keep the small ones",
  (touch) => {
    count = 14;
    open(state.m_help);
    assertEqual(shownRows().size, 14, "its own rows");
    tap(160, 32 + 9 * 8 + 4);
    assertEqual(acted.join(), "9", "a tap acts");

    touch(false);
    open(state.m_options);
    assertEqual(
      dispatch.mMenuRowAt(160, 32 + 9 * 8 + 4),
      9,
      "the mouse's rows",
    );
  },
);

bigTest(
  "tapping a used slot asks before saving over it, or leaving a game",
  (touch) => {
    storageSetSetting(saveKey("s1"), "5\nthe_slipgate\n");
    cls.state = 2;
    mMenuLoadF(); // reads the slots
    open(state.m_save);

    tapRow(1);
    answer("n");
    assertEqual(ran.join(), "", "kept");
    assertEqual(state.menuState.mState, state.m_save, "still in the menu");
    tapRow(1);
    answer("y");
    assertEqual(ran.join(), "save s1", "saved over");

    open(state.m_save);
    tapRow(2);
    assertEqual(ran.join(), "save s1,save s2", "an unused slot doesn't ask");

    open(state.m_load);
    tapRow(1);
    answer("y");
    assertEqual(ran.at(-1), "load s1", "loaded");

    // keys and the mouse act at once, as in Quake
    open(state.m_save);
    dispatch.mKeydown(keyCodes.K_ENTER);
    cmd.cbufExecute();
    assertEqual(ran.at(-1), "save s1", "Enter");
    touch(false);
    open(state.m_save);
    tap(160, 32 + 8 + 4);
    cmd.cbufExecute();
    assertEqual(ran.length, 5, "a click");
  },
);

bigTest("a gap in the keys list takes no tap", () => {
  const rows = game.bindnames;
  game.bindnames = [["+attack", "fire"], ["", ""], ["+jump", "jump"]];
  try {
    mMenuKeysF();
    const shown = shownRows();
    assertEqual([...shown.keys()].join(), "0,2", "the gap is no row");
    // the middle of the slot between the rows
    const gapY = (rowOf(shown, 0).y + rowOf(shown, 2).y) / 2;
    assertEqual(dispatch.mMenuRowAt(160, gapY), -1, "nothing there");
    tap(160, gapY);
    assertEqual(
      state.menuState.bindGrab,
      false,
      "a tap on it waits for no key",
    );
    assertEqual(keysCursor(), 0, "or moves the cursor");
    tapRow(2);
    assertEqual(state.menuState.bindGrab, true, "the row after it does");
    assertEqual(keysCursor(), 2, "and takes it");
  } finally {
    state.menuState.bindGrab = false;
    game.bindnames = rows;
  }
});

bigTest(
  "a tap while a key is awaited cancels, and leaves the old binding",
  (touch) => {
    const ctrl = keyStringToKeynum("CTRL");
    const bound = () => keyState.keybindings[ctrl];
    keys.keySetBinding(ctrl, "+attack");
    mMenuKeysF();
    tapRow(0);
    assertEqual(state.menuState.bindGrab, true, "waits for a key");
    tapRow(1);
    assertEqual(state.menuState.bindGrab, false, "cancelled");
    assertEqual(bound(), "+attack", "still bound");

    // two keys are the most an action has: a new one takes their place
    keys.keySetBinding(keyStringToKeynum("z"), "+attack");
    tapRow(0);
    assertEqual(bound(), "+attack", "until the new key comes");
    dispatch.mKeydown(keyStringToKeynum("x"));
    cmd.cbufExecute();
    assertEqual(bound() ?? "", "", "then it goes");

    // a tap on anything else cancels as well, and only that
    keys.keySetBinding(ctrl, "+attack");
    for (
      const [what, tapIt] of [
        ["More", tapMore],
        ["the title", () => tap(160, 10)],
        ["beside the menu", () => tap(-20, 100)],
      ] as const
    ) {
      tapRow(0);
      assertEqual(state.menuState.bindGrab, true, "waits again");
      tapIt();
      assertEqual(state.menuState.bindGrab, false, what + " cancels");
      assertEqual(state.menuState.mState, state.m_keys, what + " stays");
      assertEqual(keysCursor(), 0, what + " leaves the cursor");
      assertEqual(bound(), "+attack", what + " leaves the key");
    }

    // a mouse then finds the cursor on the small list's page
    for (let i = 0; i < 4; i++) tapMore();
    const at = keysCursor();
    assertEqual(at > 17, true, "paged to " + at);
    touch(false);
    assertEqual(shownRows().has(at), true, "the small list shows it");
  },
);

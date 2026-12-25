// Menu mouse support, the scrolling key-binding menu, scr_showfps/scr_clock
// formatting

import { keyState } from "../../../src/console/keys/key_state.ts";
import { assertEqual } from "../../support/assert.ts";
import { stubGlobal } from "../../support/stub_global.ts";
const cmd = await import("../../../src/console/cmd.ts");
const keys = await import("../../../src/console/keys/keys.ts");
const keyCodes = await import("../../../src/platform/key_codes.ts");
import { menuState } from "../../../src/ui/menu/menu_state.ts";
const menu = await import("../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../src/ui/menu/dispatch.ts"
);
const menu_state_ns = await import(
  "../../../src/ui/menu/menu_state.ts"
);
const { drawGetVirtualHeight, drawGetVirtualWidth } = await import(
  "../../../src/ui/canvas.ts"
);
const { scrFormatClock, scrFormatFPS, scrIsClockVisible } = await import(
  "../../../src/ui/screen/overlays.ts"
);
const { scr_clock, scrScores } = await import(
  "../../../src/ui/screen/cvars.ts"
);
const { cl } = await import("../../../src/client/session.ts");

/** Moves the mouse to a point in the 320x200 menu space */
type Move = (vx: number, vy: number) => void;
/** Presses a mouse button at a point, as web_input.ts does */
type Press = (vx: number, vy: number, key: number) => void;

// Runs fn with the menu set up and a window stub for gl_draw's virtual size
function withMenu(fn: (move: Move, press: Press) => void): void {
  using _window = stubGlobal("window", { devicePixelRatio: 1 });
  const oldBindings = keyState.keybindings.slice();
  const oldMouse = menu_dispatch.ui_mouse.value;

  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();

    const w = drawGetVirtualWidth();
    const h = drawGetVirtualHeight();
    const move: Move = (vx, vy) =>
      menu_dispatch.mMousemove(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
    const press: Press = (vx, vy, key) => {
      menu_dispatch.mMouseButton(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
      menu_dispatch.mKeydown(key);
    };
    fn(move, press);
  } finally {
    menu_dispatch.ui_mouse.value = oldMouse;
    menu_dispatch.ui_mouse.string = String(oldMouse);
    keyState.keybindings.splice(0, keyState.keybindings.length, ...oldBindings);
  }
}

// The keys menu shows 18 rows from y 48; its first visible row is the scroll
function keysScroll() {
  return menu_dispatch.mMenuRowAt(100, 48 + 4);
}

// Scrolls the keys menu to the top and puts the cursor on row
function keysSelect(move: Move, row: number): void {
  for (let i = 0; i < 20; i++) menu_dispatch.mKeydown(keyCodes.K_MWHEELUP);
  assertEqual(keysScroll(), 0, "keys menu scrolled to the top");
  move(100, 48 + row * 8 + 4);
}

Deno.test("menu hit test maps rows and rejects points outside the menu", () => {
  withMenu(() => {
    cmd.cmdExecuteString("menu_main");
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 32 + 4),
      0,
      "first main menu row",
    );
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 32 + 2 * 20 + 19),
      2,
      "bottom edge of the third row",
    );
    assertEqual(menu_dispatch.mMenuRowAt(100, 31), -1, "above the list");
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 32 + 6 * 20),
      -1,
      "below the list",
    );
    assertEqual(menu_dispatch.mMenuRowAt(-1, 40), -1, "left of the menu");
    assertEqual(menu_dispatch.mMenuRowAt(321, 40), -1, "right of the menu");

    cmd.cmdExecuteString("menu_options");
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 32 + 14 * 8 + 4),
      14,
      "options rows are 8 pixels",
    );

    cmd.cmdExecuteString("menu_setup");
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 124),
      3,
      "setup uses its cursor table",
    );
    assertEqual(menu_dispatch.mMenuRowAt(100, 100), -1, "between setup rows");
  });
});

Deno.test("hovering moves the cursor and MOUSE1 selects the hovered row", () => {
  withMenu((move, press) => {
    cmd.cmdExecuteString("menu_main");
    move(100, 32 + 1 * 20 + 10); // Multiplayer
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "Enter after hovering Multiplayer",
    );

    menu_dispatch.mKeydown(keyCodes.K_MOUSE2);
    assertEqual(menuState.mState, menu_state_ns.m_main, "MOUSE2 goes back");

    // Ironwail: the mouse back button (MOUSE4) goes back too; MOUSE5 does
    // nothing
    cmd.cmdExecuteString("menu_multiplayer");
    menu_dispatch.mKeydown(keyCodes.K_MOUSE5);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "MOUSE5 does nothing",
    );
    menu_dispatch.mKeydown(keyCodes.K_MOUSE4);
    assertEqual(menuState.mState, menu_state_ns.m_main, "MOUSE4 goes back");

    // A MOUSE1 without a mouse click (the gamepad's right trigger) doesn't
    // click where the mouse last was
    move(100, 32 + 2 * 20 + 10); // Options
    menu_dispatch.mKeydown(keyCodes.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "MOUSE1 with no click position",
    );

    press(100, 32 + 2 * 20 + 10, keyCodes.K_MOUSE1); // Options
    assertEqual(
      menuState.mState,
      menu_state_ns.m_options,
      "MOUSE1 selects the row under the mouse",
    );

    // A click away from any row does nothing; outside the menu goes back
    press(100, 196, keyCodes.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_options,
      "click between rows",
    );
    press(330, 100, keyCodes.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "click outside the menu goes back",
    );

    // The wheel moves the cursor in menus without a list to scroll
    move(100, 32 + 2 * 20 + 10); // Options
    menu_dispatch.mKeydown(keyCodes.K_MWHEELUP);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "wheel up moves the cursor up",
    );
  });
});

// web_input.ts once dropped the surface size on its way to the menu, so the
// menu saw x / undefined = NaN and set mMainCursor to NaN: clicks opened
// nothing and Down, Up and Enter stopped working until the next good hover.
Deno.test("a mouse position without a surface size leaves the cursor alone", () => {
  withMenu((move) => {
    cmd.cmdExecuteString("menu_main");
    assertEqual(
      menu_dispatch.mMenuRowAt(NaN, NaN),
      -1,
      "NaN point hits no row",
    );
    assertEqual(menu_dispatch.mMenuRowAt(100, NaN), -1, "NaN y hits no row");

    move(100, 32 + 1 * 20 + 10); // cursor on Multiplayer
    // typed as numbers, but there are none: the size is undefined
    const noSize: number[] = [];
    menu_dispatch.mMousemove(400, 300, noSize[0], noSize[1]);
    menu_dispatch.mMousemove(400, 300, 0, 0);
    menu_dispatch.mMouseButton(400, 300, 1024, noSize[1]);
    menu_dispatch.mKeydown(keyCodes.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "the bad click opens nothing",
    );
    menu_dispatch.mTouchInput(400, 300, 1024, noSize[1]);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "the bad tap opens nothing",
    );

    menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_options,
      "Down and Enter still move from Multiplayer to Options",
    );
  });
});

Deno.test("ui_mouse 0 ignores the mouse in menus", () => {
  withMenu((move, press) => {
    cmd.cmdExecuteString("menu_main");
    move(100, 32 + 10); // cursor on Single Player
    menu_dispatch.ui_mouse.value = 0;
    press(100, 32 + 2 * 20 + 10, keyCodes.K_MOUSE1); // Options
    menu_dispatch.mKeydown(keyCodes.K_MOUSE2);
    menu_dispatch.mKeydown(keyCodes.K_MWHEELDOWN);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "mouse keys do nothing",
    );
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_singleplayer,
      "hover did not move the cursor",
    );
  });
});

Deno.test("the mouse does not move the cursor behind a modal dialog", () => {
  withMenu((move) => {
    cmd.cmdExecuteString("menu_main");
    move(100, 32 + 10); // cursor on Single Player
    let answer: boolean | null = null;
    keys.keyBeginModal((yes) => {
      answer = yes;
    });
    try {
      move(100, 32 + 2 * 20 + 10); // Options
    } finally {
      keys.keyEvent(110, true); // 'n' ends the dialog
      keys.keyEvent(110, false);
    }

    assertEqual(answer, false, "dialog answered no");
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_singleplayer,
      "hover during the dialog was ignored",
    );
  });
});

Deno.test("key binding menu scrolls and has the weapon rows", () => {
  withMenu((move) => {
    cmd.cmdExecuteString("menu_keys");
    keysSelect(move, 0);

    // The wheel scrolls the list three rows at a time, up to the last page
    menu_dispatch.mKeydown(keyCodes.K_MWHEELDOWN);
    assertEqual(keysScroll(), 3, "one wheel step");
    for (let i = 0; i < 10; i++) {
      menu_dispatch.mKeydown(keyCodes.K_MWHEELDOWN);
    }
    const last = keysScroll();
    assertEqual(last > 0, true, "the list scrolls");
    assertEqual(
      menu_dispatch.mMenuRowAt(100, 48 + 18 * 8 + 4),
      -1,
      "nothing below the last row",
    );

    // Moving the cursor off the top of the view scrolls the list
    keysSelect(move, 0);
    // (the gap after the weapons takes no step)
    for (let i = 0; i < 17; i++) {
      menu_dispatch.mKeydown(keyCodes.K_DOWNARROW);
    }
    assertEqual(keysScroll(), 1, "cursor row 18 scrolls one row");
    menu_dispatch.mKeydown(keyCodes.K_UPARROW);
    assertEqual(keysScroll(), 1, "no scroll while the cursor is visible");

    // Tapping the "more" row below the list scrolls a page
    keysSelect(move, 0);
    const w = drawGetVirtualWidth();
    const h = drawGetVirtualHeight();
    const tapBelow = () =>
      menu_dispatch.mTouchInput(
        100 + (w - 320) / 2,
        48 + 18 * 8 + 4 + (h - 200) / 2,
        w,
        h,
      );
    tapBelow();
    assertEqual(keysScroll(), 18, "tap below the list scrolls a page");
    tapBelow();
    assertEqual(keysScroll(), last, "and the next to the end");
    const tapAbove = () =>
      menu_dispatch.mTouchInput(
        100 + (w - 320) / 2,
        48 - 4 + (h - 200) / 2,
        w,
        h,
      );
    tapAbove();
    assertEqual(
      keysScroll(),
      last - 18,
      "tap above the list scrolls a page back",
    );
    tapAbove();
    assertEqual(keysScroll(), 0, "and the next to the top");

    // Row 3 is the axe. Binding it leaves impulse 10 and 12 keys alone:
    // id's prefix match took them for impulse 1 keys and unbound them.
    keyState.keybindings.fill(null);
    keyState.keybindings[50] = "impulse 10";
    keyState.keybindings[51] = "impulse 12";
    keysSelect(move, 3);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    menu_dispatch.mKeydown(52);
    cmd.cbufExecute();
    assertEqual(keyState.keybindings[52], "impulse 1", "axe bound");
    assertEqual(keyState.keybindings[50], "impulse 10", "next weapon kept");
    assertEqual(keyState.keybindings[51], "impulse 12", "prev weapon kept");

    // Row 2 is Ironwail's previous weapon
    keysSelect(move, 2);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    menu_dispatch.mKeydown(53);
    cmd.cbufExecute();
    assertEqual(keyState.keybindings[53], "impulse 12", "prev weapon bound");

    // Mouse buttons and the wheel can still be bound while grabbing
    keysSelect(move, 0);
    menu_dispatch.mKeydown(keyCodes.K_ENTER);
    menu_dispatch.mKeydown(keyCodes.K_MWHEELUP);
    cmd.cbufExecute();
    assertEqual(
      keyState.keybindings[keyCodes.K_MWHEELUP],
      "+attack",
      "wheel bound",
    );
    keysSelect(move, 0); // leave the cursor on row 0 for other tests
  });
});

Deno.test("scr_showfps and scr_clock format as QuakeSpasm does", () => {
  assertEqual(
    scrFormatFPS(59.6),
    "  60 fps",
    "%4.0f pads to four columns",
  );
  assertEqual(scrFormatFPS(0), "   0 fps", "zero");
  assertEqual(
    scrFormatFPS(12345.2),
    "12345 fps",
    "wider than four columns",
  );

  assertEqual(scrFormatClock(0), "0:00", "start of the level");
  assertEqual(scrFormatClock(65.9), "1:05", "seconds are truncated");
  assertEqual(scrFormatClock(3600), "60:00", "minutes keep counting");
});

Deno.test("the clock shows with scr_clock, or while the scores are up", () => {
  const savedClock = scr_clock.value;
  const savedHealth = cl.stats[0];
  try {
    cl.stats[0] = 100;
    scr_clock.value = 0;
    scrScores.held = false;
    assertEqual(scrIsClockVisible(), false, "off");
    scrScores.held = true;
    assertEqual(scrIsClockVisible(), true, "+showscores held");
    scrScores.held = false;
    cl.stats[0] = 0;
    assertEqual(scrIsClockVisible(), true, "dead: the scores show");
    cl.stats[0] = 100;
    scr_clock.value = 2;
    assertEqual(scrIsClockVisible(), true, "any non-zero scr_clock");
  } finally {
    scr_clock.value = savedClock;
    cl.stats[0] = savedHealth;
    scrScores.held = false;
  }
});

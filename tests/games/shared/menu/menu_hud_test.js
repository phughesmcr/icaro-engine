// Menu mouse support, the scrolling key-binding menu, scr_showfps/scr_clock
// formatting and the r_waterwarp contents test

import { assertEqual, assertNear } from "../../../support/assert.js";
const cmd = await import("../../../../src/core/console/cmd.ts");
const keys = await import("../../../../src/core/keys/keys.ts");
const inputPort = await import("../../../../src/platform/ports/input_port.ts");
const { keybindings } = await import("../../../../src/core/keys/key_tables.ts");
import { menuState } from "../../../../src/games/shared/menu/menu_state.ts";
const menu = await import("../../../../src/games/quake/menu.ts");
const menu_dispatch = await import(
  "../../../../src/games/shared/menu/menu_dispatch.ts"
);
const menu_state_ns = await import(
  "../../../../src/games/shared/menu/menu_state.ts"
);
const draw = await import("../../../../src/core/draw/gl_draw.ts");
const screen = await import("../../../../src/core/draw/gl_screen.ts");
const screenwarp = await import("../../../../src/render/gl_screenwarp.ts");
const bspfile = await import("../../../../src/core/model/bspfile.ts");

// Runs fn with the menu set up and a window stub for gl_draw's virtual size
function withMenu(fn) {
  const hadWindow = "window" in globalThis;
  if (!hadWindow) globalThis.window = { devicePixelRatio: 1 };
  const oldBindings = keybindings.slice();
  const oldMouse = menu_dispatch.ui_mouse.value;

  try {
    cmd.cbufInit();
    cmd.cmdInit();
    keys.keyInit();
    menu.mInit();

    const w = draw.drawGetVirtualWidth();
    const h = draw.drawGetVirtualHeight();
    // Move the mouse to a point in the 320x200 menu space
    const move = (vx, vy) =>
      menu_dispatch.mMousemove(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
    // Press a mouse button at a point, as in_web.ts does
    const press = (vx, vy, key) => {
      menu_dispatch.mMouseButton(vx + (w - 320) / 2, vy + (h - 200) / 2, w, h);
      menu_dispatch.mKeydown(key);
    };
    fn(move, press);
  } finally {
    menu_dispatch.ui_mouse.value = oldMouse;
    menu_dispatch.ui_mouse.string = String(oldMouse);
    keybindings.splice(0, keybindings.length, ...oldBindings);
    if (!hadWindow) delete globalThis.window;
  }
}

// The keys menu shows 18 rows from y 48; its first visible row is the scroll
function keysScroll() {
  return menu_dispatch.mMenuRowAt(100, 48 + 4);
}

// Scrolls the keys menu to the top and puts the cursor on row
function keysSelect(move, row) {
  for (let i = 0; i < 20; i++) menu_dispatch.mKeydown(inputPort.K_MWHEELUP);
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
    menu_dispatch.mKeydown(inputPort.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "Enter after hovering Multiplayer",
    );

    menu_dispatch.mKeydown(inputPort.K_MOUSE2);
    assertEqual(menuState.mState, menu_state_ns.m_main, "MOUSE2 goes back");

    // Ironwail: the mouse back button (MOUSE4) goes back too; MOUSE5 does
    // nothing
    cmd.cmdExecuteString("menu_multiplayer");
    menu_dispatch.mKeydown(inputPort.K_MOUSE5);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "MOUSE5 does nothing",
    );
    menu_dispatch.mKeydown(inputPort.K_MOUSE4);
    assertEqual(menuState.mState, menu_state_ns.m_main, "MOUSE4 goes back");

    // A MOUSE1 without a mouse click (the gamepad's right trigger) doesn't
    // click where the mouse last was
    move(100, 32 + 2 * 20 + 10); // Options
    menu_dispatch.mKeydown(inputPort.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "MOUSE1 with no click position",
    );

    press(100, 32 + 2 * 20 + 10, inputPort.K_MOUSE1); // Options
    assertEqual(
      menuState.mState,
      menu_state_ns.m_options,
      "MOUSE1 selects the row under the mouse",
    );

    // A click away from any row does nothing; outside the menu goes back
    press(100, 196, inputPort.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_options,
      "click between rows",
    );
    press(330, 100, inputPort.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "click outside the menu goes back",
    );

    // The wheel moves the cursor in menus without a list to scroll
    move(100, 32 + 2 * 20 + 10); // Options
    menu_dispatch.mKeydown(inputPort.K_MWHEELUP);
    menu_dispatch.mKeydown(inputPort.K_ENTER);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_multiplayer,
      "wheel up moves the cursor up",
    );
  });
});

// in_web.ts once dropped the surface size on its way to the menu, so the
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
    menu_dispatch.mMousemove(400, 300, undefined, undefined);
    menu_dispatch.mMousemove(400, 300, 0, 0);
    menu_dispatch.mMouseButton(400, 300, 1024, undefined);
    menu_dispatch.mKeydown(inputPort.K_MOUSE1);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "the bad click opens nothing",
    );
    menu_dispatch.mTouchInput(400, 300, 1024, undefined);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "the bad tap opens nothing",
    );

    menu_dispatch.mKeydown(inputPort.K_DOWNARROW);
    menu_dispatch.mKeydown(inputPort.K_ENTER);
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
    press(100, 32 + 2 * 20 + 10, inputPort.K_MOUSE1); // Options
    menu_dispatch.mKeydown(inputPort.K_MOUSE2);
    menu_dispatch.mKeydown(inputPort.K_MWHEELDOWN);
    assertEqual(
      menuState.mState,
      menu_state_ns.m_main,
      "mouse keys do nothing",
    );
    menu_dispatch.mKeydown(inputPort.K_ENTER);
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
    let answer = null;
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
    menu_dispatch.mKeydown(inputPort.K_ENTER);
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
    menu_dispatch.mKeydown(inputPort.K_MWHEELDOWN);
    assertEqual(keysScroll(), 3, "one wheel step");
    for (let i = 0; i < 10; i++) {
      menu_dispatch.mKeydown(inputPort.K_MWHEELDOWN);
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
    for (let i = 0; i < 18; i++) {
      menu_dispatch.mKeydown(inputPort.K_DOWNARROW);
    }
    assertEqual(keysScroll(), 1, "cursor row 18 scrolls one row");
    menu_dispatch.mKeydown(inputPort.K_UPARROW);
    assertEqual(keysScroll(), 1, "no scroll while the cursor is visible");

    // Tapping the "more" row below the list scrolls a page
    keysSelect(move, 0);
    const w = draw.drawGetVirtualWidth();
    const h = draw.drawGetVirtualHeight();
    menu_dispatch.mTouchInput(
      100 + (w - 320) / 2,
      48 + 18 * 8 + 4 + (h - 200) / 2,
      w,
      h,
    );
    assertEqual(keysScroll(), last, "tap below the list scrolls to the end");
    menu_dispatch.mTouchInput(
      100 + (w - 320) / 2,
      48 - 4 + (h - 200) / 2,
      w,
      h,
    );
    assertEqual(keysScroll(), 0, "tap above the list scrolls back");

    // Row 3 is the axe. Binding it leaves impulse 10 and 12 keys alone:
    // id's prefix match took them for impulse 1 keys and unbound them.
    keybindings.fill(null);
    keybindings[50] = "impulse 10";
    keybindings[51] = "impulse 12";
    keysSelect(move, 3);
    menu_dispatch.mKeydown(inputPort.K_ENTER);
    menu_dispatch.mKeydown(52);
    cmd.cbufExecute();
    assertEqual(keybindings[52], "impulse 1", "axe bound");
    assertEqual(keybindings[50], "impulse 10", "next weapon kept");
    assertEqual(keybindings[51], "impulse 12", "prev weapon kept");

    // Row 2 is Ironwail's previous weapon
    keysSelect(move, 2);
    menu_dispatch.mKeydown(inputPort.K_ENTER);
    menu_dispatch.mKeydown(53);
    cmd.cbufExecute();
    assertEqual(keybindings[53], "impulse 12", "prev weapon bound");

    // Mouse buttons and the wheel can still be bound while grabbing
    keysSelect(move, 0);
    menu_dispatch.mKeydown(inputPort.K_ENTER);
    menu_dispatch.mKeydown(inputPort.K_MWHEELUP);
    cmd.cbufExecute();
    assertEqual(keybindings[inputPort.K_MWHEELUP], "+attack", "wheel bound");
    keysSelect(move, 0); // leave the cursor on row 0 for other tests
  });
});

Deno.test("scr_showfps and scr_clock format as QuakeSpasm does", () => {
  assertEqual(
    screen.scrFormatFPS(59.6),
    "  60 fps",
    "%4.0f pads to four columns",
  );
  assertEqual(screen.scrFormatFPS(0), "   0 fps", "zero");
  assertEqual(
    screen.scrFormatFPS(12345.2),
    "12345 fps",
    "wider than four columns",
  );

  assertEqual(screen.scrFormatClock(0), "0:00", "start of the level");
  assertEqual(screen.scrFormatClock(65.9), "1:05", "seconds are truncated");
  assertEqual(screen.scrFormatClock(3600), "60:00", "minutes keep counting");
});

Deno.test("r_waterwarp 1 warps in water, slime, lava or when forced", () => {
  const active = screenwarp.rWaterWarpActive;
  assertEqual(active(1, bspfile.CONTENTS_WATER, false), true, "water");
  assertEqual(active(1, bspfile.CONTENTS_SLIME, false), true, "slime");
  assertEqual(active(1, bspfile.CONTENTS_LAVA, false), true, "lava");
  assertEqual(active(1, bspfile.CONTENTS_EMPTY, false), false, "air");
  assertEqual(active(0, bspfile.CONTENTS_WATER, false), false, "off");
  assertEqual(
    active(2, bspfile.CONTENTS_WATER, false),
    false,
    "2 is the FOV warp, not the screen warp",
  );
  assertEqual(active(1, bspfile.CONTENTS_EMPTY, true), true, "forced in air");
  assertEqual(active(0, bspfile.CONTENTS_EMPTY, true), false, "forced, off");
  assertEqual(
    active(2, bspfile.CONTENTS_EMPTY, true),
    false,
    "forced, but 2 is the FOV warp",
  );
  const fov = screenwarp.rWaterWarpFovActive;
  assertEqual(fov(2, bspfile.CONTENTS_WATER, false), true, "FOV warp: water");
  assertEqual(fov(2, bspfile.CONTENTS_LAVA, false), true, "FOV warp: lava");
  assertEqual(fov(2, bspfile.CONTENTS_EMPTY, false), false, "FOV warp: air");
  assertEqual(fov(2, bspfile.CONTENTS_EMPTY, true), true, "FOV warp: forced");
  assertEqual(fov(1, bspfile.CONTENTS_WATER, false), false, "1 is the screen");
  assertEqual(fov(0, bspfile.CONTENTS_WATER, false), false, "FOV warp: off");
  // Ironwail's 0.97 + sin( t * 1.5 ) * 0.03 across, the reverse up
  assertEqual(screenwarp.rWaterWarpFovScaleX(0), 0.97, "x at t = 0");
  assertEqual(screenwarp.rWaterWarpFovScaleY(0), 1.03, "y at t = 0");
  const t = Math.PI / 3; // sin( 1.5 t ) = 1
  assertNear(screenwarp.rWaterWarpFovScaleX(t), 1, 1e-12, "x at the peak");
  assertNear(screenwarp.rWaterWarpFovScaleY(t), 1, 1e-12, "y at the peak");
});

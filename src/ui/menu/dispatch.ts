// Origin: WinQuake/menu.c; Ironwail Quake/menu.c
// the menus' dispatch: keys, drawing, mouse, touch and the rows as text go to the
// open menu's screen (MenuScreen), which the game lists in its MenuGame

import { cls } from "../../client/session.ts";
import { drawSetCanvasScale } from "../canvas.ts";
import { scrModalYesNoAt } from "../screen/modal.ts";
import { scrState } from "../screen_state.ts";
import { conToggleConsoleF } from "../../console/console.ts";
import { cvarFindVar, cvarRegisterVariable } from "../../console/cvar.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import {
  keyEvent,
  keyModalActive,
  keySetModalYes,
} from "../../console/keys/keys.ts";
import { localServer, localServerDropSpawn } from "../../host/local_server.ts";
import {
  K_DOWNARROW,
  K_ESCAPE,
  K_LEFTARROW,
  K_MOUSE1,
  K_MOUSE2,
  K_MOUSE3,
  K_MOUSE4,
  K_MOUSE5,
  K_MWHEELDOWN,
  K_MWHEELUP,
  K_RIGHTARROW,
  K_UPARROW,
  key_console,
  key_game,
  key_menu,
} from "../../platform/key_codes.ts";
import { cbufAddText } from "../../console/cmd.ts";
import { _vid, mMenuCanvasScale, scr_menuscale } from "./draw.ts";
import { type MenuGame, menuGame, setMenuGame } from "./game.ts";
import {
  getKeyDest,
  m_keys,
  m_main,
  m_none,
  type MenuRow,
  type MenuScreen,
  menuState,
  mMenuName,
  MODAL_TOUCH_DELAY,
  mScreen,
  setKeyDest,
} from "./menu_state.ts";
import type { MState } from "./menu_state.ts";
import { qcServices } from "../../games/shared/qc_services.ts";

/**
 * The game's mInit calls it: sets the game's menus and registers the cvars the
 * dispatch reads.
 */
export function mInitMenus(game: MenuGame): void {
  setMenuGame(game);

  if (cvarFindVar(ui_mouse.name) === null) {
    cvarRegisterVariable(ui_mouse);
  }
  if (cvarFindVar(scr_menuscale.name) === null) {
    cvarRegisterVariable(scr_menuscale);
  }
}

const noScreen = mScreen();

/** The open menu's screen; one that does nothing if the game has none for it */
function mCurrentScreen(): MenuScreen {
  return menuGame.screens[menuState.mState] ?? noScreen;
}

/** @see WinQuake/menu.c m_recursiveDraw */
let mRecursiveDraw = false;

/** @see WinQuake/menu.c M_ToggleMenu_f */
export function mToggleMenuF(): void {
  menuState.mEntersound = true;

  if (getKeyDest() === key_menu) {
    if (menuState.mState !== m_main) {
      menuGame.mMenuMainF();
      return;
    }

    setKeyDest(key_game);
    menuState.mState = m_none;
    return;
  }

  if (getKeyDest() === key_console) {
    conToggleConsoleF();
  } else {
    menuGame.mMenuMainF();
  }
}

// Check if we're currently playing (not watching demos)
export function mInGame(): boolean {
  // ca_connected = 2 in client.ts
  // Don't show Continue during demo playback - only when actually playing
  if (cls.demoplayback) {
    return false;
  }

  return localServer().active || cls.state === 2;
}

/**
 * Ends the local game, running or still starting, before a menu queues the
 * next one's commands: a running server refuses maxplayers. A starting one is
 * dropped now, not by a queued disconnect, which would also cancel the room
 * the menu is about to host.
 */
export function mEndLocalGame(): void {
  localServerDropSpawn();
  if (localServer().active) cbufAddText("disconnect\n");
}

/**
 * Ironwail M_Keydown: only a few navigational keys repeat in menus, which
 * reduces sound spam. Escape is left out (a held Escape would back out of
 * every level and close the menu), and so is a key while it is being bound
 * or is still held from being bound, so the repeat doesn't move the cursor.
 */
export function mKeyRepeats(key: number): boolean {
  if (menuState.bindGrab || key === menuState.bindGrabKey) {
    return false;
  }

  return key === K_UPARROW || key === K_DOWNARROW ||
    key === K_LEFTARROW || key === K_RIGHTARROW;
}

/** @see WinQuake/menu.c M_Keydown */
export function mKeydown(key: number): void {
  // Ironwail M_Keydown: mouse keys only work with ui_mouse, except while
  // binding a key (they are bound then). The wheel and MOUSE2 map to the
  // keys each menu already handles: Ironwail scrolls its list menus with the
  // wheel, and the port's other menus move the cursor with it.
  const click = mMouseClick;
  mMouseClick = false;

  // A fresh press (or another key's repeat) ends the hold on a grabbed key
  if (menuState.bindGrab === false) {
    menuState.bindGrabKey = -1;
  }

  // Ironwail's list menus scroll with the wheel themselves
  const wheel = mCurrentScreen().wheel;

  if (menuState.bindGrab === false) {
    switch (key) {
      case K_MOUSE1:
        if (ui_mouse.value !== 0 && click === true && mMouseValid === true) {
          mMenuClick(mMousex, mMousey);
        }
        return;
      case K_MOUSE2:
      case K_MOUSE4: // Ironwail: the back button goes back too
        if (ui_mouse.value === 0) return;
        key = K_ESCAPE;
        break;
      case K_MWHEELUP:
        if (ui_mouse.value === 0 || wheel === "off") return;
        if (wheel !== "keys") key = K_UPARROW;
        break;
      case K_MWHEELDOWN:
        if (ui_mouse.value === 0 || wheel === "off") return;
        if (wheel !== "keys") key = K_DOWNARROW;
        break;
      default:
        if ((key >= K_MOUSE1 && key <= K_MOUSE3) || key === K_MOUSE5) return;
        break;
    }
  }

  mCurrentScreen().key?.(key);
}

/** @see WinQuake/menu.c M_Draw */
export function mDraw(): void {
  if (menuState.mState === m_none || getKeyDest() !== key_menu) {
    return;
  }

  if (!mRecursiveDraw) {
    if (scrState.scrConCurrent !== 0) {
      qcServices.drawConsoleBackground(_vid.height);
    } else {
      qcServices.drawFadeScreen();
    }
  } else {
    mRecursiveDraw = false;
  }

  drawSetCanvasScale(mMenuCanvasScale()); // GL_SetCanvas( CANVAS_MENU )
  try {
    mDrawState();
  } finally {
    drawSetCanvasScale(0);
  }

  if (menuState.mEntersound) {
    qcServices.sLocalSound("misc/menu2.wav");
    menuState.mEntersound = false;
  }
}

// mDraw's dispatch, drawn on the menu canvas
function mDrawState() {
  mCurrentScreen().draw?.();
}

// MENU MOUSE AND TOUCH
//
// Ironwail (menu.c M_Mousemove, M_UpdateCursor): the mouse moves the menu
// cursor and MOUSE1 selects. Touch taps and mouse clicks share one hit test:
// a tap or click on a row selects it, as before. Ironwail's M_UpdateCursor
// clamps the mouse to the nearest row, and MOUSE1 then activates the cursor
// row wherever the mouse is; here hover and clicks only act on the row under
// the pointer, and a click outside the 320x200 menu goes back, as taps do.

// Ironwail ui_mouse: 0 ignores the mouse in menus
export const ui_mouse = {
  name: "ui_mouse",
  string: "1",
  value: 1,
  archive: true,
};

// Last mouse position in the 320x200 menu space (Ironwail m_mousex/m_mousey)
/** @see Ironwail Quake/menu.c m_mousex */
let mMousex = 0;
/** @see Ironwail Quake/menu.c m_mousey */
let mMousey = 0;
let mMouseValid = false;
// Set by mMouseButton for the mouse key press that follows it. Other
// senders of K_MOUSE1 (the gamepad's right trigger) carry no position.
let mMouseClick = false;

// mToMenuSpace result
let mVx = 0;
let mVy = 0;
// The same point on the automatic UI scale's virtual screen, where
// scrModalMessage's YES/NO is drawn
let mSx = 0;
let mSy = 0;

/**
 * Maps a point on the element the menu is drawn into (CSS pixels, w x h) to
 * the 320x200 menu space (Ironwail M_Mousemove's CANVAS_MENU transform). The
 * menu is drawn centred in _vid on the menu canvas (scr_menuscale), so
 * drawing x = menu x + (_vid.width - 320) / 2, and the same for y. Returns
 * false when the point is not finite (a zero or missing surface size), so a
 * bad position can't reach a menu cursor.
 */
function mToMenuSpace(x: number, y: number, w: number, h: number) {
  mSx = (x / w) * _vid.width;
  mSy = (y / h) * _vid.height;

  drawSetCanvasScale(mMenuCanvasScale());
  try {
    mVx = (x / w) * _vid.width - (_vid.width - 320) / 2;
    mVy = (y / h) * _vid.height - (_vid.height - 200) / 2;
  } finally {
    drawSetCanvasScale(0);
  }

  return Number.isFinite(mVx) && Number.isFinite(mVy);
}

/**
 * The cursor row of the current menu under a point in menu space, or -1.
 * Rows are the values the menu's cursor takes. slack (menu units) lets a tap
 * just above or below an evenly spaced list take its end row.
 */
export function mMenuRowAt(vx: number, vy: number, slack = 0): number {
  // NaN fails every comparison below, so it would come back as a NaN row
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || vx < 0 || vx > 320) {
    return -1;
  }

  return mCurrentScreen().rowAt(vy, slack);
}

/** Ironwail M_<menu>_Mousemove: the row under the mouse takes the cursor */
export function mUpdateHover(): void {
  if (mMouseValid === false || menuState.bindGrab || ui_mouse.value === 0) {
    return;
  }

  const screen = mCurrentScreen();
  if (screen.hoverAt !== undefined) {
    screen.hoverAt(mMousex, mMousey);
    return;
  }

  const row = mMenuRowAt(mMousex, mMousey);
  if (row < 0) {
    return;
  }

  screen.hover?.(row);
}

/**
 * Ironwail M_Mousemove. web_input.ts calls this while a menu is up and the
 * pointer is not locked: x, y are relative to the element the menu is drawn
 * into, which is w x h CSS pixels.
 * @see Ironwail Quake/menu.c M_Mousemove
 */
export function mMousemove(x: number, y: number, w: number, h: number): void {
  if (!mToMenuSpace(x, y, w, h)) {
    // Forget the last position too, so a MOUSE1 that follows doesn't click
    mMouseValid = false;
    return;
  }

  mMousex = mVx;
  mMousey = mVy;
  mMouseValid = true;

  if (keyModalActive()) {
    // the choice under the mouse takes the selection
    if (ui_mouse.value !== 0) {
      const choice = scrModalYesNoAt(mSx, mSy);
      if (choice >= 0) keySetModalYes(choice === 1);
    }

    return;
  }

  mUpdateHover();
}

/**
 * web_input.ts calls this with the cursor position just before it sends a mouse
 * button key in a menu (Ironwail's in_sdl.c calls M_Mousemove on button
 * events). Only a K_MOUSE1 sent this way clicks at the mouse position.
 */
export function mMouseButton(
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  mMousemove(x, y, w, h);
  mMouseClick = true;
}

/**
 * Touch tap (or, while scrModalMessage is up, mouse click) on the menu.
 * Converts element coordinates to the 320x200 menu space and selects there.
 * fromTouch is true when touch.ts passes a finger tap (see mMenuClick).
 */
export function mTouchInput(
  touchX: number,
  touchY: number,
  screenWidth: number,
  screenHeight: number,
  fromTouch = false,
): void {
  // If no menu is shown (e.g. during demo playback), show the menu
  if (menuState.mState === m_none) {
    mToggleMenuF();
    return;
  }

  if (!mToMenuSpace(touchX, touchY, screenWidth, screenHeight)) {
    return;
  }

  const vx = mVx;
  const vy = mVy;

  // scrModalMessage is up: no Y key on touch, so a tap on its YES or NO
  // answers it and other taps do nothing. Taps right after the dialog
  // opens are ignored, so a double click on "New Game" can't confirm it.
  if (keyModalActive()) {
    if (hostTiming.realtime - menuState.mModalTime < MODAL_TOUCH_DELAY) {
      return;
    }

    const choice = scrModalYesNoAt(mSx, mSy);
    if (choice < 0) {
      return;
    }

    const k = choice === 1 ? 121 : 110; // 'y' : 'n'
    keyEvent(k, true);
    keyEvent(k, false);
    return;
  }

  mMenuClick(vx, vy, fromTouch === true);
}

/** A tap or MOUSE1 at a point in menu space. touch is true for a finger tap. */
function mMenuClick(vx: number, vy: number, touch = false) {
  // Click outside menu area acts like pressing escape (go back)
  if (vx < 0 || vx > 320 || vy < 0 || vy > 200) {
    mKeydown(K_ESCAPE);
    return;
  }

  const screen = mCurrentScreen();
  // The long lists' "more" rows, scrollbar and rows of dots
  if (screen.clickScroll?.(vx, vy) === true) {
    return;
  }

  const row = mMenuRowAt(
    vx,
    vy,
    touch && mIsDenseList() ? TOUCH_ROW_SLACK : 0,
  );

  // Deviation (web-only): the dense lists' rows
  // are 8 to 12 menu units apart, about as wide as a fingertip on a phone,
  // so a tap that lands on the neighbour must not act on it. A tap on
  // another row only moves the cursor there; a tap on the cursor row acts.
  if (touch && row >= 0 && mTouchSelectFirst(row)) {
    qcServices.sLocalSound("misc/menu1.wav");
    return;
  }

  if (screen.clickPage !== undefined) {
    screen.clickPage(vx, vy);
  } else if (row >= 0) {
    screen.click?.(row, vx);
  }
}

// Menu units a tap may land above or below a list and still take its end row
const TOUCH_ROW_SLACK = 4;

// Menus whose rows are under 20 units apart
function mIsDenseList() {
  return mCurrentScreen().dense === true;
}

// For a tap on row of a dense list: if row is not the cursor row, move the
// cursor there and return true (the tap is used up). Other menus, and taps
// on the cursor row, return false. Not while the keys menu waits for a key
// to bind, and not in a room list long enough to scroll: the list follows
// the cursor, so the second tap would land on another room.
function mTouchSelectFirst(row: number) {
  const screen = mCurrentScreen();
  if (
    menuState.bindGrab || screen.dense !== true || row === screen.cursor?.()
  ) {
    return false;
  }

  screen.hover?.(row);
  // a scrolled room list doesn't take a hover, so the tap isn't used up
  return screen.cursor?.() === row;
}

// MENU ROWS (menu_state.ts)

/**
 * The open menu's rows in cursor order (mAgentState's cursor indexes them).
 * Every menu a player can reach has rows; null for the states with no screen
 * (m_none, and menu.c's net, serial, modem, search and server list states,
 * which nothing opens).
 */
export function mMenuRows(): MenuRow[] | null {
  return mCurrentScreen().rows?.() ?? null;
}

/** The open menu as the agent sees it (mAgentState). */
interface MenuAgentState {
  state: MState;
  cursor: number;
  inGame: boolean;
  grab: boolean;
  name: string;
  rows: MenuRow[] | null;
}

/**
 * Web-only: the open menu's cursor row, for apps/headless/agent/text.ts
 * (mMenuRows has the
 * rows' text). Rows count as the menu draws them; the main menu's first row is the
 * port's Continue row while in a game.
 */
export function mAgentState(): MenuAgentState {
  const screen = mCurrentScreen();
  const cursor = screen.rowCursor?.() ?? screen.cursor?.() ?? -1;

  return {
    state: menuState.mState,
    cursor: cursor,
    inGame: mInGame(),
    /** the Customize controls menu takes the next key as a binding */
    grab: menuState.mState === m_keys && menuState.bindGrab,
    name: mMenuName(menuState.mState),
    rows: mMenuRows(),
  };
}

// Origin: WinQuake/menu.c; Ironwail Quake/menu.c
// the menus' dispatch: keys, drawing, mouse, touch and the rows as text go to the
// open menu's screen (MenuScreen), which the game lists in its MenuGame

import { cls } from "../../../core/client/client.ts";
import { Draw_SetCanvasScale } from "../../../core/draw/gl_draw.ts";
import { SCR_ModalYesNoAt } from "../../../core/draw/gl_screen.ts";
import { scr_state } from "../../../core/draw/scr_state.ts";
import { conToggleConsoleF } from "../../../core/console/console.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
} from "../../../core/console/cvar.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  keyEvent,
  keyModalActive,
  keySetModalYes,
} from "../../../core/keys/keys.ts";
import { localServer } from "../../../core/host/local_server.ts";
import {
  INPUT_RegisterPort,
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
} from "../../../platform/ports/input_port.ts";
import { _vid, M_MenuCanvasScale, scr_menuscale } from "./menu_draw.ts";
import { menu_game, type MenuGame, set_menu_game } from "./menu_game.ts";
import {
  getKeyDest,
  m_keys,
  m_lanconfig,
  m_main,
  M_MenuName,
  m_none,
  M_Screen,
  menu_state,
  type MenuRow,
  type MenuScreen,
  MODAL_TOUCH_DELAY,
  setKeyDest,
} from "./menu_state.ts";
import type { m_state_t } from "./menu_state.ts";
import { qc_services } from "../qc_services.ts";

/**
 * The game's M_Init calls it: sets the game's menus and registers the cvars the
 * dispatch reads.
 */
export function M_InitMenus(game: MenuGame): void {
  set_menu_game(game);

  if (cvarFindVar(ui_mouse.name) === null) {
    cvarRegisterVariable(ui_mouse);
  }
  if (cvarFindVar(scr_menuscale.name) === null) {
    cvarRegisterVariable(scr_menuscale);
  }
}

const noScreen = M_Screen();

/** The open menu's screen; one that does nothing if the game has none for it */
function M_CurrentScreen(): MenuScreen {
  return menu_game.screens[menu_state.m_state] ?? noScreen;
}

let m_recursiveDraw = false;

INPUT_RegisterPort({
  mMouseButton: M_MouseButton,
  mMousemove: M_Mousemove,
  mTouchInput: M_TouchInput,
  menuBindGrab: () => menu_state.m_state === m_keys && menu_state.bind_grab,
});

export function M_ToggleMenu_f(): void {
  menu_state.m_entersound = true;

  if (getKeyDest() === key_menu) {
    if (menu_state.m_state !== m_main) {
      menu_game.M_Menu_Main_f();
      return;
    }

    setKeyDest(key_game);
    menu_state.m_state = m_none;
    return;
  }

  if (getKeyDest() === key_console) {
    conToggleConsoleF();
  } else {
    menu_game.M_Menu_Main_f();
  }
}

// Check if we're currently playing (not watching demos)
export function M_InGame(): boolean {
  // ca_connected = 2 in client.ts
  // Don't show Continue during demo playback - only when actually playing
  if (cls.demoplayback) {
    return false;
  }

  return localServer().active || cls.state === 2;
}

/**
 * Ironwail M_Keydown: only a few navigational keys repeat in menus, which
 * reduces sound spam. Escape is left out (a held Escape would back out of
 * every level and close the menu), and so is a key while it is being bound
 * or is still held from being bound, so the repeat doesn't move the cursor.
 */
export function M_KeyRepeats(key: number): boolean {
  if (menu_state.bind_grab || key === menu_state.bind_grab_key) {
    return false;
  }

  return key === K_UPARROW || key === K_DOWNARROW ||
    key === K_LEFTARROW || key === K_RIGHTARROW;
}

export function M_Keydown(key: number): void {
  // Ironwail M_Keydown: mouse keys only work with ui_mouse, except while
  // binding a key (they are bound then). The wheel and MOUSE2 map to the
  // keys each menu already handles: Ironwail scrolls its list menus with the
  // wheel, and the port's other menus move the cursor with it.
  const click = m_mouse_click;
  m_mouse_click = false;

  // A fresh press (or another key's repeat) ends the hold on a grabbed key
  if (menu_state.bind_grab === false) {
    menu_state.bind_grab_key = -1;
  }

  // Ironwail's list menus scroll with the wheel themselves
  const wheel = M_CurrentScreen().wheel;

  if (menu_state.bind_grab === false) {
    switch (key) {
      case K_MOUSE1:
        if (ui_mouse.value !== 0 && click === true && m_mouse_valid === true) {
          M_MenuClick(m_mousex, m_mousey);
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

  M_CurrentScreen().key?.(key);
}

export function M_Draw(): void {
  if (menu_state.m_state === m_none || getKeyDest() !== key_menu) {
    return;
  }

  if (!m_recursiveDraw) {
    if (scr_state.scr_con_current !== 0) {
      qc_services.Draw_ConsoleBackground(_vid.height);
    } else {
      qc_services.Draw_FadeScreen();
    }
  } else {
    m_recursiveDraw = false;
  }

  Draw_SetCanvasScale(M_MenuCanvasScale()); // GL_SetCanvas( CANVAS_MENU )
  try {
    M_DrawState();
  } finally {
    Draw_SetCanvasScale(0);
  }

  if (menu_state.m_entersound) {
    qc_services.sLocalSound("misc/menu2.wav");
    menu_state.m_entersound = false;
  }
}

// M_Draw's dispatch, drawn on the menu canvas
function M_DrawState() {
  M_CurrentScreen().draw?.();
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
let m_mousex = 0;
let m_mousey = 0;
let m_mouse_valid = false;
// Set by M_MouseButton for the mouse key press that follows it. Other
// senders of K_MOUSE1 (the gamepad's right trigger) carry no position.
let m_mouse_click = false;

// M_ToMenuSpace result
let m_vx = 0;
let m_vy = 0;
// The same point on the automatic UI scale's virtual screen, where
// SCR_ModalMessage's YES/NO is drawn
let m_sx = 0;
let m_sy = 0;

/**
 * Maps a point on the element the menu is drawn into (CSS pixels, w x h) to
 * the 320x200 menu space (Ironwail M_Mousemove's CANVAS_MENU transform). The
 * menu is drawn centred in _vid on the menu canvas (scr_menuscale), so
 * drawing x = menu x + (_vid.width - 320) / 2, and the same for y. Returns
 * false when the point is not finite (a zero or missing surface size), so a
 * bad position can't reach a menu cursor.
 */
function M_ToMenuSpace(x: number, y: number, w: number, h: number) {
  m_sx = (x / w) * _vid.width;
  m_sy = (y / h) * _vid.height;

  Draw_SetCanvasScale(M_MenuCanvasScale());
  try {
    m_vx = (x / w) * _vid.width - (_vid.width - 320) / 2;
    m_vy = (y / h) * _vid.height - (_vid.height - 200) / 2;
  } finally {
    Draw_SetCanvasScale(0);
  }

  return Number.isFinite(m_vx) && Number.isFinite(m_vy);
}

/**
 * The cursor row of the current menu under a point in menu space, or -1.
 * Rows are the values the menu's cursor takes. slack (menu units) lets a tap
 * just above or below an evenly spaced list take its end row.
 */
export function M_MenuRowAt(vx: number, vy: number, slack = 0): number {
  // NaN fails every comparison below, so it would come back as a NaN row
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || vx < 0 || vx > 320) {
    return -1;
  }

  return M_CurrentScreen().rowAt(vy, slack);
}

/** Ironwail M_<menu>_Mousemove: the row under the mouse takes the cursor */
export function M_UpdateHover(): void {
  if (m_mouse_valid === false || menu_state.bind_grab || ui_mouse.value === 0) {
    return;
  }

  const screen = M_CurrentScreen();
  if (screen.hoverAt !== undefined) {
    screen.hoverAt(m_mousex, m_mousey);
    return;
  }

  const row = M_MenuRowAt(m_mousex, m_mousey);
  if (row < 0) {
    return;
  }

  screen.hover?.(row);
}

/**
 * Ironwail M_Mousemove. in_web.ts calls this while a menu is up and the
 * pointer is not locked: x, y are relative to the element the menu is drawn
 * into, which is w x h CSS pixels.
 */
export function M_Mousemove(x: number, y: number, w: number, h: number): void {
  if (!M_ToMenuSpace(x, y, w, h)) {
    // Forget the last position too, so a MOUSE1 that follows doesn't click
    m_mouse_valid = false;
    return;
  }

  m_mousex = m_vx;
  m_mousey = m_vy;
  m_mouse_valid = true;

  if (keyModalActive()) {
    // the choice under the mouse takes the selection
    if (ui_mouse.value !== 0) {
      const choice = SCR_ModalYesNoAt(m_sx, m_sy);
      if (choice >= 0) keySetModalYes(choice === 1);
    }

    return;
  }

  M_UpdateHover();
}

/**
 * in_web.ts calls this with the cursor position just before it sends a mouse
 * button key in a menu (Ironwail's in_sdl.c calls M_Mousemove on button
 * events). Only a K_MOUSE1 sent this way clicks at the mouse position.
 */
export function M_MouseButton(
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  M_Mousemove(x, y, w, h);
  m_mouse_click = true;
}

/**
 * Touch tap (or, while SCR_ModalMessage is up, mouse click) on the menu.
 * Converts element coordinates to the 320x200 menu space and selects there.
 * fromTouch is true when touch.ts passes a finger tap (see M_MenuClick).
 */
export function M_TouchInput(
  touchX: number,
  touchY: number,
  screenWidth: number,
  screenHeight: number,
  fromTouch = false,
): void {
  // If no menu is shown (e.g. during demo playback), show the menu
  if (menu_state.m_state === m_none) {
    M_ToggleMenu_f();
    return;
  }

  if (!M_ToMenuSpace(touchX, touchY, screenWidth, screenHeight)) {
    return;
  }

  const vx = m_vx;
  const vy = m_vy;

  // SCR_ModalMessage is up: no Y key on touch, so a tap on its YES or NO
  // answers it and other taps do nothing. Taps right after the dialog
  // opens are ignored, so a double click on "New Game" can't confirm it.
  if (keyModalActive()) {
    if (host_timing.realtime - menu_state.m_modal_time < MODAL_TOUCH_DELAY) {
      return;
    }

    const choice = SCR_ModalYesNoAt(m_sx, m_sy);
    if (choice < 0) {
      return;
    }

    const k = choice === 1 ? 121 : 110; // 'y' : 'n'
    keyEvent(k, true);
    keyEvent(k, false);
    return;
  }

  M_MenuClick(vx, vy, fromTouch === true);
}

/** A tap or MOUSE1 at a point in menu space. touch is true for a finger tap. */
function M_MenuClick(vx: number, vy: number, touch = false) {
  // Click outside menu area acts like pressing escape (go back)
  if (vx < 0 || vx > 320 || vy < 0 || vy > 200) {
    M_Keydown(K_ESCAPE);
    return;
  }

  const screen = M_CurrentScreen();
  // The long lists' "more" rows, scrollbar and rows of dots
  if (screen.clickScroll?.(vx, vy) === true) {
    return;
  }

  const row = M_MenuRowAt(
    vx,
    vy,
    touch && M_IsDenseList() ? TOUCH_ROW_SLACK : 0,
  );

  // Deviation (web-only, docs/mobile-roadmap.md B3): the dense lists' rows
  // are 8 to 12 menu units apart, about as wide as a fingertip on a phone,
  // so a tap that lands on the neighbour must not act on it. A tap on
  // another row only moves the cursor there; a tap on the cursor row acts.
  if (touch && row >= 0 && M_TouchSelectFirst(row)) {
    qc_services.sLocalSound("misc/menu1.wav");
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
function M_IsDenseList() {
  return M_CurrentScreen().dense === true;
}

// For a tap on row of a dense list: if row is not the cursor row, move the
// cursor there and return true (the tap is used up). Other menus, and taps
// on the cursor row, return false. Not while the keys menu waits for a key
// to bind, and not in a room list long enough to scroll: the list follows
// the cursor, so the second tap would land on another room.
function M_TouchSelectFirst(row: number) {
  const screen = M_CurrentScreen();
  if (
    menu_state.bind_grab || screen.dense !== true || row === screen.cursor?.()
  ) {
    return false;
  }

  screen.hover?.(row);
  // a scrolled room list doesn't take a hover, so the tap isn't used up
  return screen.cursor?.() === row;
}

// MENU ROWS (menu_state.ts)

/**
 * The open menu's rows in cursor order (M_AgentState's cursor indexes them):
 * main, single player, multiplayer, quit, options, Customize controls, Touch
 * controls, Advanced and its pages. Null for the other menus.
 */
export function M_MenuRows(): MenuRow[] | null {
  return M_CurrentScreen().rows?.() ?? null;
}

/** The open menu as the agent sees it (M_AgentState). */
export interface MenuAgentState {
  state: m_state_t;
  cursor: number;
  in_game: boolean;
  grab: boolean;
  name: string;
  rows: MenuRow[] | null;
}

/**
 * Web-only: the open menu's cursor row, for src/core/agent/agent_text.ts
 * (M_MenuRows has the
 * rows' text). Rows count as the menu draws them; the main menu's first row is the
 * port's Continue row while in a game.
 */
export function M_AgentState(): MenuAgentState {
  // Join Game's list cursor isn't reported (m_slist reports it)
  const cursor = menu_state.m_state === m_lanconfig ?
    -1 :
    M_CurrentScreen().cursor?.() ?? -1;

  return {
    state: menu_state.m_state,
    cursor: cursor,
    in_game: M_InGame(),
    /** the Customize controls menu takes the next key as a binding */
    grab: menu_state.m_state === m_keys && menu_state.bind_grab,
    name: M_MenuName(menu_state.m_state),
    rows: M_MenuRows(),
  };
}

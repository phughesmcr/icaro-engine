/// <reference lib="dom" />
// Origin: Icaro
// The row of small buttons beside the menu button

import { touchArea, touchPort } from "../../ports/touch_port.ts";
import { ca_connected } from "../../key_codes.ts";
import { storageHasSetting } from "../../ports/storage_port.ts";
import { tlHidden } from "./touch_layout.ts";
import { touchState } from "./touch_state.ts";
import { touch_lefthanded, touch_opacity, touch_size } from "./touch_cvars.ts";
import { touchEls } from "./touch_dom.ts";
import {
  type BarButton,
  barButtons,
  type BarKey,
  PAUSE_SIZE,
} from "./touch_controls.ts";

// What the quick buttons need (set by touchFrame)
const QUICK_SAVE_KEY = "quake_save_quick"; // host/commands/save.ts: SAVE_STORAGE_PREFIX + 'quick'
const barVisible: Record<BarKey, boolean> = {
  save: false,
  load: false,
  console: false,
  chat: false,
};
let barKey = -1;
let quickSaveExists = false;
let quickSaveChecked = 0;

// touchLayoutBar
//
// The row of small buttons (SAVE, LOAD, CON, CHAT) to the inside of the menu
// button, in the top corner on the stick side. Hidden ones leave no gap. The
// row shrinks below touch_size when it would run off a narrow screen.

// The bar's button scale: touch_size, shrunk so `count` buttons starting
// `start` px in fit `width` with a 12 px margin, but never below 0.5
export function touchBarScale(
  size: number,
  start: number,
  width: number,
  count: number,
): number {
  if (count <= 0 || width <= 0) return size;
  const fit = (width - start - 12 - 6 * (count - 1)) / (44 * count);
  return Math.max(Math.min(size, fit), 0.5);
}

export function touchLayoutBar() {
  if (touchEls.overlay === null) return;

  const size = Math.min(Math.max(touch_size.value || 1, 0.5), 2);
  const opacity = Math.min(Math.max(touch_opacity.value, 0.1), 1);
  const far = touch_lefthanded.value !== 0 ? "right" : "left";
  let x = 12 + PAUSE_SIZE * size + 8; // past the menu button
  let shown = 0;
  for (const b of barButtons) if (touchBarShown(b)) shown++;
  const width =
    typeof window !== "undefined" && typeof window.innerWidth === "number" ?
      window.innerWidth :
      0;
  const scale = touchBarScale(size, x, width, shown);
  const w = 44 * scale;
  const h = 32 * scale;

  for (const b of barButtons) {
    if (!touchBarShown(b)) {
      b.el.style.display = "none";
      continue;
    }

    b.el.style.display = "flex";
    b.el.style.borderStyle = tlHidden(b.id) ? "dashed" : "solid";
    b.el.style.borderRadius = "8px";
    b.el.style.width = w + "px";
    b.el.style.height = h + "px";
    b.el.style.top = "calc(env(safe-area-inset-top, 0px) + 12px)";
    b.el.style[far] = `calc(env(safe-area-inset-${far}, 0px) + ${x}px)`;
    b.el.style[far === "left" ? "right" : "left"] = "";
    b.el.style.bottom = "";
    b.el.style.fontSize = Math.round(11 * scale) + "px";
    b.el.style.opacity = String(tlHidden(b.id) ? opacity * 0.35 : opacity);
    x += w + 6;
  }
  touchUpdateNotifyTop();
}

// A bar button shows when the game wants it and the layout doesn't hide it.
// The layout editor shows all four, so each can be hidden or brought back.
function touchBarShown(b: BarButton): boolean {
  if (touchState.editing) return true;
  return barVisible[b.bar] !== false && !tlHidden(b.id);
}

// Measure the top buttons for a client program's HUD (touchArea), and tell the
// console how far down they reach, so the notify lines (pickup messages) start
// below them. Nothing covers the top when the game controls are hidden.
export function touchUpdateNotifyTop() {
  const s = touchArea;
  s.barLeft =
    s.barTop =
    s.barRight =
    s.barBottom =
      0;
  if (
    touchState.enabled === false || touchEls.pauseButton === null ||
    typeof touchEls.pauseButton.getBoundingClientRect !== "function"
  ) {
    touchPort.conSetNotifyTop(0);
    return;
  }
  const pause = touchEls.pauseButton.getBoundingClientRect();
  s.barLeft = pause.left;
  s.barTop = pause.top;
  s.barRight = pause.right;
  s.barBottom = pause.bottom;
  for (const b of barButtons) {
    if (b.el.style.display === "none") continue;
    const r = b.el.getBoundingClientRect();
    s.barLeft = Math.min(s.barLeft, r.left);
    s.barRight = Math.max(s.barRight, r.right);
    s.barBottom = Math.max(s.barBottom, r.bottom);
  }
  touchPort.conSetNotifyTop(s.barBottom > 0 ? s.barBottom + 4 : 0);
}

/**
 * Which of the small buttons show. Quick save and load need a local
 * single-player game (the C's save refuses anything else), and load needs the
 * slot to exist; chat is for games with other players. Fills out and returns it.
 */
export function touchButtonsVisible(
  singleplayer: boolean,
  multiplayer: boolean,
  quickSave: boolean,
  out: Record<BarKey, boolean>,
): Record<BarKey, boolean> {
  out.save = singleplayer;
  out.load = singleplayer && quickSave;
  out.console = singleplayer || multiplayer;
  out.chat = multiplayer;
  return out;
}

// Whether the quick slot is in persistent settings. Checks presence rather
// than reading the (large) save, and only twice a second.
function touchCheckQuickSave(): void {
  const now = Date.now();
  if (now - quickSaveChecked < 500 && now >= quickSaveChecked) return;
  quickSaveChecked = now;
  quickSaveExists = storageHasSetting(QUICK_SAVE_KEY);
}

export function touchUpdateBar(): void {
  const cl = touchPort.cl;
  const cls = touchPort.cls;
  const server = touchPort.server;
  if (
    touchEls.overlay === null || cls === null || cl === null ||
    cls.state !== ca_connected || cl.worldmodel === null
  ) return;

  const playing = cls.demoplayback === false;
  const singleplayer = playing && server !== null &&
    server.active === true && server.maxClients === 1 &&
    cl.intermission === 0;
  const multiplayer = playing && singleplayer === false &&
    cl.intermission === 0;
  if (singleplayer) touchCheckQuickSave();

  touchButtonsVisible(singleplayer, multiplayer, quickSaveExists, barVisible);
  const key = (barVisible.save ? 1 : 0) | (barVisible.load ? 2 : 0) |
    (barVisible.console ? 4 : 0) | (barVisible.chat ? 8 : 0);

  if (key !== barKey) {
    barKey = key;
    touchLayoutBar();
  }
}

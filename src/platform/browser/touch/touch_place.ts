/// <reference lib="dom" />
// Origin: Icaro
// Sizes and places the game controls

import { touchArea, touchPort } from "../../ports/touch_port.ts";
import {
  TL_MOVABLE,
  tlActive,
  tlAtDefault,
  tlButton,
  tlHudEdges,
  tlHudLift,
  tlState,
  tlStickSide,
  tlUpright,
} from "./touch_layout.ts";
import { touchState } from "./touch_state.ts";
import {
  touch_lefthanded,
  touch_opacity,
  touch_size,
  touch_stick,
  touchLayoutScale,
  touchUpright,
} from "./touch_cvars.ts";
import { touchEls } from "./touch_dom.ts";
import {
  barButtons,
  type ButtonState,
  customButtons,
  type EditTarget,
  holdButtons,
  PAUSE_SIZE,
  tapButtons,
  touchButtonById,
  touchIsWeaponButton,
} from "./touch_controls.ts";
import { stickLayout } from "./touch_stick.ts";
import {
  touchReleaseCustom,
  touchReleaseHold,
  touchSetButtonPressed,
  touchSyncCustom,
} from "./touch_buttons.ts";
import { touchLayoutBar, touchUpdateNotifyTop } from "./touch_bar.ts";

// Layout inputs last applied (re-laid out when a cvar changes)
let layoutKey = "";
let layoutVersion = -1; // touch_layout.ts's tlVersion last applied

const _tlButton: ButtonState = { cx: 0, cy: 0, size: 0, hidden: false }; // tlButton's out

// The HUD the layout was fitted to (touchMeasureHud): the screen size and
// sbarGetFootprint's rectangles, as numbers to compare each frame
const HUD_RECTS = 4;
const hudSeen = new Float64Array(2 + HUD_RECTS * 4);
const hudEdges: { near: number; far: number; bottom: number; top: number }[] =
  []; // tlHudEdges of each rectangle
for (let i = 0; i < HUD_RECTS; i++) {
  hudEdges.push({ near: 0, far: 0, bottom: 0, top: 0 });
}
const liftButtons: { x: number; y: number; size: number }[] = []; // the default buttons, as tlHudLift takes them
for (let i = 0; i < TL_MOVABLE.length; i++) {
  liftButtons.push({ x: 0, y: 0, size: 0 });
}
// How far the HUD lifted the buttons still at their default centre (px)
let defaultLift = 0;
const _hudRect = { x: 0, y: 0, w: 0, h: 0 }; // a footprint rectangle

// Whether the last layout showed DOWN (touchPort.canDescend)
let downShown = true;
// Whether the last layout showed the weapon buttons (touchPort.hasWeapons)
let weaponsShown = true;

// The cvars the layout is made from
function touchLayoutKey(): string {
  return touch_size.string + "|" + touch_opacity.string + "|" +
    touch_lefthanded.string + "|" + touch_stick.string;
}

/**
 * Size and place the game controls from touch_size, touch_opacity and
 * touch_lefthanded. Positions keep clear of notches and the home indicator
 * (safe-area insets) and sit where the thumbs rest; upright, the defaults
 * stack narrower (tlUpright).
 */
export function touchLayout() {
  if (touchEls.overlay === null) return;

  const scale = touchLayoutScale();
  const upright = touchUpright();
  const opacity = Math.min(Math.max(touch_opacity.value, 0.1), 1);
  const mirror = touch_lefthanded.value !== 0;
  layoutKey = touchLayoutKey();

  // The action side is the right side unless mirrored
  const near = mirror ? "left" : "right";
  const far = mirror ? "right" : "left";
  const inset = (side: string) => `env(safe-area-inset-${side}, 0px)`;

  touchEls.moveZone.style[far] = "0";
  touchEls.moveZone.style[near] = "";
  touchEls.lookArea.style[near] = "0";
  touchEls.lookArea.style[far] = "";

  // The viewport, to keep every button on screen whatever size of screen the
  // profile was made on
  const vw = typeof window !== "undefined" && window.innerWidth > 0 ?
    window.innerWidth :
    0;
  const vh = typeof window !== "undefined" && window.innerHeight > 0 ?
    window.innerHeight :
    0;

  // Lift the buttons still at their default centre clear of the status bar
  // and its numbers. All by the same amount, so they keep their spacing (one
  // lifted alone could land on its neighbour); buttons the player moved stay
  // where they put them, and nothing is saved.
  touchMeasureHud();
  touchReadInsets();
  const insetNear = mirror ? touchArea.insetLeft : touchArea.insetRight;
  let m = 0;
  for (let i = 0; i < HUD_RECTS; i++) {
    const k = 2 + i * 4;
    _hudRect.x = hudSeen[k];
    _hudRect.y = hudSeen[k + 1];
    _hudRect.w = hudSeen[k + 2];
    _hudRect.h = hudSeen[k + 3];
    if (!(_hudRect.w > 0) || !(_hudRect.h > 0)) continue;
    tlHudEdges(_hudRect, vw, vh, mirror, hudEdges[m++]);
  }
  let n = 0;
  let highest = 0; // the top of the highest default button
  weaponsShown = touchPort.hasWeapons();
  downShown = touchPort.canDescend();
  for (const d of TL_MOVABLE) {
    if (!weaponsShown && touchIsWeaponButton(d.id)) continue;
    if (d.stickSide) continue; // the HUD lift is the action side's
    tlButton(d.id, _tlButton);
    if (_tlButton.hidden) continue;
    if (!tlAtDefault(d.id, _tlButton.cx, _tlButton.cy)) continue;
    if (upright) tlUpright(d.id, _tlButton);
    const b = liftButtons[n++];
    b.x = insetNear + _tlButton.cx * scale;
    b.y = touchArea.insetBottom + _tlButton.cy * scale;
    b.size = _tlButton.size * scale;
    highest = Math.max(highest, b.y + b.size / 2);
  }
  // No higher than the top bar's row (12 + 32 px down), unless nothing else
  // clears the HUD: an iPhone's Safari leaves about 350 px of height, and 304
  // with two tabs. The bar's buttons are on the other side.
  const room = Math.max(vh - highest, 0);
  const maxLift = Math.max(room - 56, 0);
  defaultLift = m > 0 ?
    tlHudLift(liftButtons, n, hudEdges, m, maxLift, room) :
    0;

  // Circle centred (cx, cy) px from the near (stickSide: far) and bottom
  // edges, raised lift px. Hidden ones show faintly while the layout editor is open, so they can
  // be brought back.
  const place = (
    el: HTMLElement,
    cx: number,
    cy: number,
    size: number,
    hidden: boolean,
    lift: number,
    side: "left" | "right" = near,
  ) => {
    const s = size * scale;
    let x = cx * scale;
    let y = cy * scale + lift;
    if (vw > 0) x = Math.min(Math.max(x, s / 2), Math.max(vw - s / 2, s / 2));
    if (vh > 0) y = Math.min(Math.max(y, s / 2), Math.max(vh - s / 2, s / 2));
    el.style.display = hidden && !touchState.editing ? "none" : "flex";
    el.style.width = s + "px";
    el.style.height = s + "px";
    el.style[side] = `calc(${inset(side)} + ${x - s / 2}px)`;
    el.style[side === "left" ? "right" : "left"] = "";
    el.style.bottom = `calc(${inset("bottom")} + ${y - s / 2}px)`;
    el.style.fontSize = Math.round(13 * scale * Math.min(size / 56, 1.5)) +
      "px";
    el.style.opacity = String(hidden ? opacity * 0.35 : opacity);
    el.style.borderStyle = hidden ? "dashed" : "solid";
  };

  // Set the border before place() picks its style
  for (const b of holdButtons) {
    b.el.style.border = `2px solid rgba(${b.color}, 0.8)`;
    touchSetButtonPressed(b, b.touches.size > 0);
  }

  for (const b of tapButtons) {
    b.el.style.border = "2px solid rgba(255, 255, 255, 0.5)";
    b.el.style.background = "rgba(0, 0, 0, 0.25)";
  }

  // The built-in buttons, from the active layout profile (touch_layout.ts)
  layoutVersion = tlState.tlVersion;
  for (const d of TL_MOVABLE) {
    const b = touchButtonById(d.id);
    if (b === null) continue;
    tlButton(d.id, _tlButton);
    const lift = !d.stickSide && tlAtDefault(d.id, _tlButton.cx, _tlButton.cy) ?
      defaultLift :
      0;
    if (upright) tlUpright(d.id, _tlButton);
    place(
      b.el,
      _tlButton.cx,
      _tlButton.cy,
      _tlButton.size,
      _tlButton.hidden,
      lift,
      d.stickSide ? far : near,
    );
    // A game without weapons has no weapon buttons, in the layout editor
    // either (it picks only buttons on screen); the profile keeps their place
    if (!weaponsShown && touchIsWeaponButton(d.id)) {
      b.el.style.display = "none";
    }
    // Nor DOWN out of the water, though the editor always has it; held as it
    // goes, it lets go
    if (d.id === "touch-movedown" && !downShown && !touchState.editing) {
      b.el.style.display = "none";
      if (b.touches !== undefined && b.touches.size > 0) touchReleaseHold(b);
    }
    // A hold button hidden while held lets go (the pointer on it stays, holding nothing)
    if (
      _tlButton.hidden && !touchState.editing && b.touches !== undefined &&
      b.touches.size > 0
    ) {
      touchReleaseHold(b);
    }
  }

  touchSyncCustom();
  const custom = tlActive().custom;
  for (let i = 0; i < customButtons.length; i++) {
    const b = customButtons[i];
    const c = custom[i];
    b.el.style.border = "2px solid rgba(255, 210, 110, 0.7)";
    if (b.touches.size === 0) b.el.style.background = "rgba(0, 0, 0, 0.25)";
    _tlButton.cx = c.cx;
    _tlButton.cy = c.cy;
    const lift = upright ? touchUprightCustom(_tlButton) : 0;
    place(b.el, _tlButton.cx, _tlButton.cy, c.size, c.hidden, lift);
    // A button hidden while held lets go
    if (c.hidden && !touchState.editing) touchReleaseCustom(b);
  }

  touchLayoutBar();

  // Menu button: top corner on the stick side, small
  const p = PAUSE_SIZE * scale;
  touchEls.pauseButton.style.width = p + "px";
  touchEls.pauseButton.style.height = p + "px";
  touchEls.pauseButton.style[far] = `calc(${inset(far)} + 12px)`;
  touchEls.pauseButton.style[near] = "";
  touchEls.pauseButton.style.top = `calc(${inset("top")} + 12px)`;
  touchEls.pauseButton.style.fontSize = Math.round(12 * scale) + "px";
  touchEls.pauseButton.style.background = "rgba(0, 0, 0, 0.3)";
  touchEls.pauseButton.style.border = "1px solid rgba(255, 255, 255, 0.5)";
  touchEls.pauseButton.style.opacity = String(opacity);
  touchUpdateNotifyTop();

  stickLayout();
}

// Copies the screen size and the HUD's footprint (status_bar.ts
// sbarGetFootprint, CSS px from the canvas's top left, which is the
// screen's) into hudSeen; true if any changed since the last call: the
// screen resized or turned, the HUD style, viewsize or scr_sbarscale
// changed, a deathmatch began or ended, the scoreboard opened. Runs every
// frame, so it allocates nothing.
function touchMeasureHud(): boolean {
  if (typeof window === "undefined") return false;
  const vw = window.innerWidth > 0 ? window.innerWidth : 0;
  const vh = window.innerHeight > 0 ? window.innerHeight : 0;
  let changed = touchSeenSet(0, vw);
  changed = touchSeenSet(1, vh) || changed;
  const rects = touchPort.sbarGetFootprint();
  for (let i = 0; i < HUD_RECTS; i++) {
    const k = 2 + i * 4;
    const r = i < rects.length ? rects[i] : null;
    changed = touchSeenSet(k, r !== null ? r.x : 0) || changed;
    changed = touchSeenSet(k + 1, r !== null ? r.y : 0) || changed;
    changed = touchSeenSet(k + 2, r !== null ? r.w : 0) || changed;
    changed = touchSeenSet(k + 3, r !== null ? r.h : 0) || changed;
  }
  return changed;
}

// Stores v in hudSeen[i]; true if it differed
function touchSeenSet(i: number, v: number): boolean {
  if (hudSeen[i] === v) return false;
  hudSeen[i] = v;
  return true;
}

// Reads the safe-area insets (px) from insetProbe's padding
export function touchReadInsets() {
  const s = touchArea;
  s.insetTop =
    s.insetRight =
    s.insetBottom =
    s.insetLeft =
      0;
  if (touchEls.insetProbe === null || typeof getComputedStyle !== "function") {
    return;
  }
  const cs = getComputedStyle(touchEls.insetProbe);
  s.insetTop = parseFloat(cs.paddingTop) || 0;
  s.insetRight = parseFloat(cs.paddingRight) || 0;
  s.insetBottom = parseFloat(cs.paddingBottom) || 0;
  s.insetLeft = parseFloat(cs.paddingLeft) || 0;
}

/** Lays the controls out again now (the layout editor, after a change) */
export function touchRelayout(): void {
  touchLayout();
}

/**
 * Fills out with built-in button id's centre, size and hidden flag as it is
 * shown: tlButton's, with touchLayout's lift off the status bar added to
 * cy. The layout editor drags from here, so a lifted button doesn't jump
 * down when picked up. Returns out.
 */
export function touchShownButton(
  id: string,
  out: ButtonState,
): ButtonState {
  tlButton(id, out);
  const lifted = !tlStickSide(id) && tlAtDefault(id, out.cx, out.cy);
  if (touchUpright()) tlUpright(id, out);
  if (lifted) out.cy += defaultLift / touchLayoutScale();
  return out;
}

/**
 * Moves a custom button's centre to its upright place (tlUpright) and returns
 * how far to lift it: those still where tlAddCustom put them go over the
 * action buttons, so rise with them off the HUD.
 */
export function touchUprightCustom(at: ButtonState): number {
  const { cx, cy } = at;
  tlUpright(null, at);
  return at.cx !== cx || at.cy !== cy ? defaultLift : 0;
}

/**
 * The buttons the layout editor can pick, as { id, el, custom } (custom: the
 * index in the profile's custom list, or -1). Fills and returns out.
 */
export function touchEditTargets(out: EditTarget[]): EditTarget[] {
  out.length = 0;
  for (const b of barButtons) out.push({ id: b.id, el: b.el, custom: -1 });
  for (const d of TL_MOVABLE) {
    const b = touchButtonById(d.id);
    if (b !== null) out.push({ id: d.id, el: b.el, custom: -1 });
  }
  for (let i = 0; i < customButtons.length; i++) {
    out.push({ id: customButtons[i].id, el: customButtons[i].el, custom: i });
  }
  return out;
}

/** Lays out again if the cvars, the profile, the HUD or the weapons changed */
export function touchLayoutFrame(): void {
  if (
    touchMeasureHud() || touchLayoutKey() !== layoutKey ||
    tlState.tlVersion !== layoutVersion ||
    touchPort.hasWeapons() !== weaponsShown ||
    touchPort.canDescend() !== downShown
  ) {
    touchLayout();
  }
}

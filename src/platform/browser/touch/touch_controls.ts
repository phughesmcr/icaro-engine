/// <reference lib="dom" />
// Origin: Icaro
// The built-in and custom buttons: what each is, not how it takes a finger

import { type KButtonLike, touchPort } from "../../ports/touch_port.ts";
import { NO_EL } from "./touch_dom.ts";
import { TL_GAME } from "./touch_layout.ts";

/** A button the layout editor can pick (touchEditTargets) */
export interface EditTarget {
  id: string;
  el: HTMLElement;
  custom: number;
}

/**
 * Hold buttons write kbutton state directly (not via keyEvent) and aim while
 * held: dragging a finger that started on FIRE or JUMP turns the view, so the
 * player can shoot and look with one thumb. Each tracks the touches on it.
 */
export interface HoldButton {
  id: string;
  label: string;
  getButton: () => KButtonLike;
  color: string;
  el: HTMLElement;
  touches: Set<number>;
  lastPos: Map<number, { x: number; y: number; t: number }>;
}
export const holdButtons: HoldButton[] = [];

/** The bar buttons' names in barVisible */
export type BarKey = "save" | "load" | "console" | "chat";

export interface TapButton {
  id: string;
  label: string;
  command: string;
  el: HTMLElement;
  touches?: undefined; // (touchLayout tells a hold button by its touches)
}

/** A tap button in the row beside the menu button */
export interface BarButton extends TapButton {
  bar: BarKey;
}

// Tap buttons send a console command
export const tapButtons: TapButton[] = [];

// getButton returns the kbutton: input.ts is part of an import cycle with
// this module, so its exports can't be read while this module loads
function makeHoldButton(
  id: string,
  label: string,
  getButton: () => KButtonLike,
  color: string,
): HoldButton {
  const b: HoldButton = {
    id,
    label,
    getButton,
    color,
    el: NO_EL,
    touches: new Set(),
    lastPos: new Map(),
  };
  holdButtons.push(b);
  return b;
}

const fireButton = makeHoldButton(
  "touch-fire",
  "FIRE",
  () => touchPort.inAttack,
  "255, 90, 90",
);
const jumpButton = makeHoldButton(
  "touch-jump",
  "JUMP",
  () => touchPort.inJump,
  "110, 160, 255",
);
export const weaponNextButton: TapButton = {
  id: "touch-weapon-next",
  label: "WPN▶",
  command: "impulse 10\n",
  el: NO_EL,
};
const weaponPrevButton: TapButton = {
  id: "touch-weapon-prev",
  label: "◀",
  command: "impulse 12\n",
  el: NO_EL,
};
tapButtons.push(weaponNextButton, weaponPrevButton);

// Shown only while the game says the player has weapons
export function touchIsWeaponButton(id: string): boolean {
  return id === weaponNextButton.id || id === weaponPrevButton.id;
}

// Swim down: +movedown / -movedown, held like JUMP
const downButton = makeHoldButton(
  "touch-movedown",
  "DOWN",
  () => touchPort.inDown,
  "110, 220, 200",
);

// A second FIRE on the stick side; hidden until the layout editor shows it
const fire2Button = makeHoldButton(
  "touch-fire2",
  "FIRE",
  () => touchPort.inAttack,
  "255, 90, 90",
);

/** Is either FIRE held */
export function touchFiring(): boolean {
  return fireButton.touches.size > 0 || fire2Button.touches.size > 0;
}

// The menu button's side in px at touch_size 1
export const PAUSE_SIZE = 32;

// Small buttons in a row beside the menu button. They are shown only when
// touchButtonsVisible says so. The commands are the C ones (save, load,
// toggleconsole, messagemode); the buttons are a web-only addition.
const saveButton: BarButton = {
  id: "touch-quicksave",
  label: "SAVE",
  command: "save quick\n",
  el: NO_EL,
  bar: "save",
};
const loadButton: BarButton = {
  id: "touch-quickload",
  label: "LOAD",
  command: "load quick\n",
  el: NO_EL,
  bar: "load",
};
const consoleButton: BarButton = {
  id: "touch-console",
  label: "CON",
  command: "toggleconsole\n",
  el: NO_EL,
  bar: "console",
};
const chatButton: BarButton = {
  id: "touch-chat",
  label: "CHAT",
  command: "messagemode\n",
  el: NO_EL,
  bar: "chat",
};
export const barButtons: BarButton[] = [
  saveButton,
  loadButton,
  consoleButton,
  chatButton,
];
tapButtons.push(...barButtons);

// The game's own buttons (icaro.json "touch", touch_layout.ts TL_GAME): a
// tap sends the button's impulse. touchSyncGame fills them in; one the game
// hasn't has no command and doesn't show.
export interface GameButton extends TapButton {
  /** shown only while this client stat is nonzero; null: always */
  stat: number | null;
}
export const gameButtons: GameButton[] = TL_GAME.map((d) => ({
  id: d.id,
  label: "",
  command: "",
  el: NO_EL,
  stat: null,
}));
tapButtons.push(...gameButtons);

/**
 * Which of gameButtons show now, as bits (1 << i): the game has the button,
 * and its stat, if it names one, is nonzero
 */
export function touchGameShown(stats: ArrayLike<number> | null): number {
  let shown = 0;
  for (let i = 0; i < gameButtons.length; i++) {
    const b = gameButtons[i];
    if (b.command === "") continue;
    if (b.stat !== null && (stats?.[b.stat] ?? 0) === 0) continue;
    shown |= 1 << i;
  }
  return shown;
}

// The player's own buttons (touch_layout.ts profiles), web-only: each runs a
// command like a key binding, a +command held while the finger stays on it.
// Rebuilt by touchSyncCustom when the profile changes.
export interface CustomButton {
  id: string;
  el: HTMLElement;
  key: number;
  command: string;
  down: string;
  up: string;
  held: boolean;
  touches: Set<number>;
}
export const customButtons: CustomButton[] = [];

// Weapon wheel (web-only: held WPN▶ opens it, the impulses it sends are the

/** The built-in button (hold or tap) with element id id, or null */
export function touchButtonById(id: string): HoldButton | TapButton | null {
  switch (id) {
    case "touch-fire":
      return fireButton;
    case "touch-jump":
      return jumpButton;
    case "touch-weapon-next":
      return weaponNextButton;
    case "touch-weapon-prev":
      return weaponPrevButton;
    case "touch-movedown":
      return downButton;
    case "touch-fire2":
      return fire2Button;
  }
  for (const b of gameButtons) if (b.id === id) return b;
  return null;
}

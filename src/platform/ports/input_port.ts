// Origin: Icaro
// Target-neutral input driver port.
// The driver functions called by game modules (api.ts, input.ts, connection.ts,
// menu.ts). What the drivers read of the core is in in_web_port.ts and
// touch_port.ts, and the key codes in platform/key_codes.ts.

import type { Usercmd } from "../../client/session.ts";

export interface InputDriver {
  move: (cmd: Usercmd) => void;
  setAgentDriven: (flag: boolean) => void;
  touchExitFullscreen: () => void;
  touchKeyboardShown: () => boolean;
  touchMenuShown: () => boolean;
  touchShowKeyboard: () => void;
  turnstileCancel: () => void;
}

export const inputDriverDefaults: Readonly<InputDriver> = Object.freeze({
  move: (_cmd: Usercmd) => {},
  setAgentDriven: (_flag: boolean) => {},
  touchExitFullscreen: () => {},
  touchKeyboardShown: () => false,
  touchMenuShown: () => false, // no touch driver: no menu overlay
  touchShowKeyboard: () => {},
  turnstileCancel: () => {},
});

const _driver: InputDriver = { ...inputDriverDefaults };

/** The driver callbacks installed. */
export function inputDriverRecord(): Readonly<InputDriver> {
  return _driver;
}

/** Installs the whole driver: the realm's compose puts its parts together. */
export function inputDriverInstall(driver: InputDriver): void {
  Object.assign(_driver, driver);
}

export function inMove(cmd: Usercmd): void {
  _driver.move(cmd);
}

export function inSetAgentDriven(flag: boolean): void {
  _driver.setAgentDriven(flag);
}

export function touchExitFullscreen(): void {
  _driver.touchExitFullscreen();
}

/** True while the touch menu overlay is up (draw.ts touch-fit scale). */
export function touchMenuShown(): boolean {
  return _driver.touchMenuShown();
}

/** Whether a key pressed now was typed on the on-screen keyboard */
export function touchKeyboardShown(): boolean {
  return _driver.touchKeyboardShown();
}

/** Opens the on-screen keyboard for the tap being handled, if it was a finger's. */
export function touchShowKeyboard(): void {
  _driver.touchShowKeyboard();
}

export function turnstileCancel(): void {
  _driver.turnstileCancel();
}

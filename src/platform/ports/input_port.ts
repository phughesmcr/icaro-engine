// Origin: Icaro
// Target-neutral input driver port
// (docs/archive/architecture-plan-2026-11.md step 11, P2).
// The driver functions called by game modules (api.ts, input.ts, cl_main.ts,
// menu.ts). What the drivers read of the core is in in_web_port.ts and
// touch_port.ts, and the key codes in platform/key_codes.ts.

import type { CvarDesc } from "../vid_state.ts";
import type { Usercmd } from "../../client/session.ts";

interface InputDriver {
  move: (cmd: Usercmd) => void;
  setAgentDriven: (flag: boolean) => void;
  touchExitFullscreen: () => void;
  touchMenuShown: () => boolean;
  turnstileCancel: () => void;
}

/** Helper to create a plain cvar descriptor compatible with cvarRegisterVariable. */
export function makeCvarDesc(
  name: string,
  string: string,
  archive = false,
): CvarDesc {
  return {
    name,
    string,
    value: parseFloat(string) || 0,
    archive,
  };
}

const _driver: InputDriver = {
  move: (_cmd: Usercmd) => {},
  setAgentDriven: (_flag: boolean) => {},
  touchExitFullscreen: () => {},
  touchMenuShown: () => false, // no touch driver: no menu overlay
  turnstileCancel: () => {},
};

/** The driver callbacks, for tools/wiring_snapshot.ts. */
export function inputDriverRecord(): Readonly<InputDriver> {
  return _driver;
}

export function inputRegisterDriver(driver: Partial<InputDriver>): void {
  if (driver.move !== undefined) _driver.move = driver.move;
  if (driver.setAgentDriven !== undefined) {
    _driver.setAgentDriven = driver.setAgentDriven;
  }
  if (driver.touchExitFullscreen !== undefined) {
    _driver.touchExitFullscreen = driver.touchExitFullscreen;
  }
  if (driver.touchMenuShown !== undefined) {
    _driver.touchMenuShown = driver.touchMenuShown;
  }
  if (driver.turnstileCancel !== undefined) {
    _driver.turnstileCancel = driver.turnstileCancel;
  }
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

export function turnstileCancel(): void {
  _driver.turnstileCancel();
}

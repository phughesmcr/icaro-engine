/// <reference lib="dom" />
// Origin: Icaro
// WebXR controllers: their buttons as keys, movement and turning (webxr.ts
// reads them)

import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_MOUSE1,
  K_RIGHTARROW,
  K_SPACE,
  K_UPARROW,
  key_game,
  key_menu,
} from "../../key_codes.ts";
import { inWebPort } from "../../ports/in_web_port.ts";
import { URL_SAFE } from "../../trust.ts";
import { xrInput } from "../webxr.ts";
import {
  _hostFrametime,
  _keyDest,
  inStickSpeed,
  keyEvent,
  type MoveCmd,
  YAW,
} from "./input_state.ts";

const cbufAddText = (t: string): void => inWebPort.cbufAddText(t);

// XR controller state. Each button slot holds the Quake key it sent down
// (0 = up, -1 = held but it sends nothing: mapped to no key, or its key was
// released by inXRClearStates), so a held button keeps its key even if keyDest
// changes, and sends nothing new until it is pressed again.
// Buttons that send the same key share it: it goes up when the last is released.
const _xrKeys: Record<string, number> = {
  leftTrigger: 0,
  rightTrigger: 0,
  a: 0,
  b: 0,
  y: 0,
  up: 0,
  down: 0,
  left: 0,
  right: 0,
};
let _xrUseHeld = false;
// Each grip: it was down at inXRClearStates, and still is
let _xrLeftGripHeldOff = false;
let _xrRightGripHeldOff = false;
let _xrWeaponNext = false;
let _xrWeaponPrev = false;
let _xrSnapArmed = true;

// XR turning: 0 = smooth turn with the right stick, otherwise snap by this many degrees
export const xr_snapturn = {
  name: "xr_snapturn",
  string: "0",
  value: 0,
  archive: true,
  flags: URL_SAFE,
};
// XR smooth-turn rate at full stick deflection, degrees per second (was a fixed 2 * cl_yawspeed, 280 at its default of 140)
export const xr_turnspeed = {
  name: "xr_turnspeed",
  string: "280",
  value: 280,
  archive: true,
  flags: URL_SAFE,
};

// inXRKeyEdge
//
// Press quakeKey when the button goes down; release the key that was pressed
// when it goes up.
function inXRKeyHeldByOther(slot: string, quakeKey: number): boolean {
  for (const other in _xrKeys) {
    if (other !== slot && _xrKeys[other] === quakeKey) return true;
  }

  return false;
}

function inXRKeyEdge(slot: string, isDown: boolean, quakeKey: number): void {
  const held = _xrKeys[slot];

  if (isDown && held === 0) {
    _xrKeys[slot] = quakeKey !== 0 ? quakeKey : -1;
    if (quakeKey !== 0 && !inXRKeyHeldByOther(slot, quakeKey)) {
      keyEvent(quakeKey, true);
    }
  } else if (!isDown && held !== 0) {
    _xrKeys[slot] = 0;
    if (held > 0 && !inXRKeyHeldByOther(slot, held)) keyEvent(held, false);
  }
}

// Stick direction as a button, with hysteresis
function inXRStickDown(slot: string, value: number): boolean {
  return _xrKeys[slot] !== 0 ? value > 0.3 : value > 0.6;
}

/**
 * Game:    right trigger attack, left trigger / A jump, B next weapon,
 *          X previous weapon, either grip +use, Y menu.
 * Menu:    either stick navigates, trigger / A select, B / Y back.
 * Demo:    trigger, A, B or Y opens the menu.
 * Console: B / Y opens the menu.
 * Exported for tests; inCommands calls it while XR is active.
 */
export function inXRButtons(): void {
  const cls = inWebPort.cls;
  const inGame = _keyDest() === key_game && (cls === null || !cls.demoplayback);
  const inMenu = _keyDest() === key_menu;
  const inDemo = _keyDest() === key_game && cls !== null && cls.demoplayback;

  const leftDown = xrInput.leftTrigger > 0.5;
  const rightDown = xrInput.rightTrigger > 0.5;

  let selectKey = 0;
  if (inMenu) selectKey = K_ENTER;
  else if (inDemo) selectKey = K_ESCAPE;

  inXRKeyEdge("rightTrigger", rightDown, inGame ? K_MOUSE1 : selectKey);
  inXRKeyEdge("leftTrigger", leftDown, inGame ? K_SPACE : selectKey);
  inXRKeyEdge("a", xrInput.buttonA, inGame ? K_SPACE : selectKey);
  inXRKeyEdge("b", xrInput.buttonB, inGame ? 0 : K_ESCAPE);
  inXRKeyEdge("y", xrInput.buttonY, K_ESCAPE);

  // Weapon switch: impulse 10 / 12 (cycle next / previous)
  if (inGame && xrInput.buttonB && !_xrWeaponNext) cbufAddText("impulse 10\n");
  _xrWeaponNext = xrInput.buttonB;
  if (inGame && xrInput.buttonX && !_xrWeaponPrev) cbufAddText("impulse 12\n");
  _xrWeaponPrev = xrInput.buttonX;

  // +use on either grip
  if (!xrInput.leftSqueeze) _xrLeftGripHeldOff = false;
  if (!xrInput.rightSqueeze) _xrRightGripHeldOff = false;
  const useDown = inGame &&
    ((xrInput.leftSqueeze && !_xrLeftGripHeldOff) ||
      (xrInput.rightSqueeze && !_xrRightGripHeldOff));
  if (useDown !== _xrUseHeld) {
    cbufAddText(useDown ? "+use\n" : "-use\n");
    _xrUseHeld = useDown;
  }

  // Menu navigation with either stick (stick Y is negative when pushed forward)
  const sx = Math.abs(xrInput.moveX) > Math.abs(xrInput.lookX) ?
    xrInput.moveX :
    xrInput.lookX;
  const sy = Math.abs(xrInput.moveY) > Math.abs(xrInput.lookY) ?
    xrInput.moveY :
    xrInput.lookY;
  inXRKeyEdge("up", inMenu && inXRStickDown("up", -sy), K_UPARROW);
  inXRKeyEdge("down", inMenu && inXRStickDown("down", sy), K_DOWNARROW);
  inXRKeyEdge("left", inMenu && inXRStickDown("left", -sx), K_LEFTARROW);
  inXRKeyEdge("right", inMenu && inXRStickDown("right", sx), K_RIGHTARROW);
}

/**
 * Lets go of what the XR controllers hold on focus loss, once inClearAllStates
 * has sent the keys up. What is down stays held off until it is let go, as the
 * gamepad's buttons do (gpClearStates): the next poll would press it again. The
 * weapon buttons and snap turn keep their state, so they don't repeat either.
 */
export function inXRClearStates(): void {
  for (const slot in _xrKeys) {
    if (_xrKeys[slot] !== 0) _xrKeys[slot] = -1;
  }

  if (_xrUseHeld) {
    cbufAddText("-use\n");
    _xrUseHeld = false;
  }
  _xrLeftGripHeldOff = xrInput.leftSqueeze;
  _xrRightGripHeldOff = xrInput.rightSqueeze;
}

/** Release everything the XR controllers hold, as the XR session ends (webxr.ts) */
export function inXRReleaseAll(): void {
  for (const slot in _xrKeys) {
    const held = _xrKeys[slot];
    if (held !== 0) {
      _xrKeys[slot] = 0;
      if (held > 0 && !inXRKeyHeldByOther(slot, held)) {
        keyEvent(held, false);
      }
    }
  }

  if (_xrUseHeld) {
    cbufAddText("-use\n");
    _xrUseHeld = false;
  }
  _xrLeftGripHeldOff = false;
  _xrRightGripHeldOff = false;

  _xrWeaponNext = false;
  _xrWeaponPrev = false;
  _xrSnapArmed = true;
}

export function inXRMove(cmd: MoveCmd): void {
  const cl = inWebPort.cl;
  // Left thumbstick → movement, at the same speed as the gamepad's
  // Apply deadzone to avoid drift
  const deadzone = 0.15;
  const stickX = Math.abs(xrInput.moveX) > deadzone ? xrInput.moveX : 0;
  const stickY = Math.abs(xrInput.moveY) > deadzone ? xrInput.moveY : 0;

  // Stick Y is negative when pushed forward
  const speed = inStickSpeed();
  cmd.forwardmove -= speed * stickY;
  cmd.sidemove += speed * stickX;

  // Right thumbstick → horizontal look (yaw), smooth or snap
  const lookX = xrInput.lookX;

  if (xr_snapturn.value > 0) {
    if (Math.abs(lookX) > 0.7) {
      if (_xrSnapArmed && cl !== null) {
        cl.viewangles[YAW] -= Math.sign(lookX) * xr_snapturn.value;
        _xrSnapArmed = false;
      }
    } else if (Math.abs(lookX) < 0.3) {
      _xrSnapArmed = true;
    }
  } else if (Math.abs(lookX) > deadzone && cl !== null) {
    cl.viewangles[YAW] -= lookX * xr_turnspeed.value * _hostFrametime();
  }
}

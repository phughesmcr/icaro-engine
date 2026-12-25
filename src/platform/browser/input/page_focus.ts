/// <reference lib="dom" />
// Origin: WinQuake/gl_vidnt.c
// The page around the game: it loses pointer lock or focus, is hidden or left,
// or the browser's Back is pressed

import { ca_connected, K_ESCAPE, key_game } from "../../key_codes.ts";
import { inWebPort } from "../../ports/in_web_port.ts";
import { touchIsEnabled } from "../touch/touch.ts";
import { gpEscapeHeld } from "./gamepad.ts";
import { _keyDest, inNow, inputState, keyEvent } from "./input_state.ts";
import { inClearAllStates, updateKeyboardLock } from "./keyboard.ts";

const cbufAddText = (t: string): void => inWebPort.cbufAddText(t);
const conPrintf = (...args: Parameters<typeof inWebPort.conPrintf>): void =>
  inWebPort.conPrintf(...args);
const hostAutoSave = () => inWebPort.hostAutoSave();
const hostAutosaveVisible = () => inWebPort.hostAutosaveVisible();
const sBlockSound = () => inWebPort.sBlockSound();
const sUnblockSound = () => inWebPort.sUnblockSound();

// BROWSER BACK BUTTON (web-only)
//
// TV remotes, Android's back gesture, Alt+Left and the toolbar Back button
// would leave the page mid-game. After the first user gesture we mark the
// current history entry and push a guard entry on top of it. Back then lands
// on the marked entry: we press Escape (menu in game, back a level in menus,
// as the gamepad's B/Back buttons do) and go forward to the guard again.
// history.forward() restores the guard entry as it was, including any room
// URL that replaceState wrote into it (connection.ts, join.ts). Its own popstate
// carries no marker and is ignored.
//
// Two marked entries sit under the guard, so a second Back that arrives before
// the asynchronous forward() lands (a double press, an auto-repeating remote)
// reaches the other marked entry instead of leaving the page. Three Backs
// before any forward() lands can still leave.
//
// Arming waits for a key, mouse button or touch because Chrome's Back button
// skips history entries pushed without user activation; gamepad presses,
// Escape and modifier keys don't count as activation, so where the browser
// reports navigator.userActivation we wait until it is active. The entries
// cannot be removed again, so inShutdown only stops listening, and each page
// load arms once (a reload adds entries under the old ones).

const BACK_GUARD_STATE = "icaro-back-guard";
// A browser Back this soon after an Escape from the keyboard or a gamepad
// is the same press (e.g. a remote whose Back button does both)
const BACK_GUARD_DEDUP_MS = 500;

let backGuardArmed = false;

function isModifierKey(event: { key?: string }): boolean {
  switch (event.key) {
    case "Shift":
    case "Control":
    case "Alt":
    case "AltGraph":
    case "Meta":
    case "CapsLock":
      return true;
    default:
      return false;
  }
}

export function inArmBackGuard(event: Event & { key?: string } | null): void {
  if (backGuardArmed || !inputState.initialized) return;
  if (typeof history === "undefined" || history.pushState == null) return;
  // Escape and modifier keys are not user activation in Chrome
  if (event != null && (event.key === "Escape" || isModifierKey(event))) return;
  // Neither are modifier keys; ask the browser where it can tell us
  const activation = typeof navigator !== "undefined" ?
    navigator.userActivation :
    undefined;
  if (activation != null && activation.isActive === false) return;

  backGuardArmed = true;
  try {
    history.replaceState(BACK_GUARD_STATE, "");
    history.pushState(BACK_GUARD_STATE, "");
    history.pushState(null, "");
  } catch (e) {
    conPrintf(
      "Back button guard unavailable: " +
        (e instanceof Error ? e.message : String(e)) + "\n",
    );
  }
}

export function handlePopState(event: PopStateEvent): void {
  if (!inputState.initialized || event.state !== BACK_GUARD_STATE) return;

  history.forward();

  // The gamepad poll sends (or already sent) Escape for a held B/Back/Start.
  // Our own Escape counts too: after a double Back, forward() lands on the
  // middle marked entry again, and that is not a new press.
  if (
    inNow() - inputState.lastEscapeTime < BACK_GUARD_DEDUP_MS || gpEscapeHeld()
  ) {
    return;
  }

  inputState.lastEscapeTime = inNow();
  keyEvent(K_ESCAPE, true);
  keyEvent(K_ESCAPE, false);
  updateKeyboardLock();
}

/** Arms the guard again at the next gesture (inInit) */
export function inResetBackGuard(): void {
  backGuardArmed = false;
  inputState.lastEscapeTime = -Infinity;
}

export function handlePointerLockChange(): void {
  const wasLocked = inputState.pointerLocked;
  inputState.pointerLocked =
    document.pointerLockElement === inputState.targetElement;

  if (inputState.pointerLocked) {
    inputState.pointerLockWorked = true;
    inputState.mouseactive = true;
  } else {
    inputState.mouseactive = inputState.touchMode && touchIsEnabled();

    // Unless we dropped the lock ourselves to switch to touch controls
    // (inSetTouchMode has already cleared the keys)
    if (wasLocked && !inputState.suppressLockEscape) {
      // Focus moved away from the game (Escape, alt-tab, a browser
      // dialog): nothing may stay held, as on Win32 focus loss
      inClearAllStates();

      // Show the menu when pointer lock is lost while in-game. Not for a
      // program that holds the cursor: it has a menu of its own up, and it
      // is the program that let go of the lock (setcursormode), so this
      // Escape would close that menu or open the engine's over it.
      if (_keyDest() === key_game && !inWebPort.csqcCursor()) {
        keyEvent(K_ESCAPE, true);
        keyEvent(K_ESCAPE, false);
      }
    }

    inputState.suppressLockEscape = false;
  }

  updateKeyboardLock();
}

export function handleBlur(): void {
  if (!inputState.initialized) return;

  inClearAllStates();
}

// gl_vidnt.c AppActivate: enable/disable sound on focus gain/loss. The port
// uses page visibility rather than window focus, so sound keeps playing while
// another window is in front but stops when the tab is hidden. C starts
// sound_active false and unblocks on the first activation, which drives the
// wave-out snd_blocked to -1; the port starts it true instead.
let soundActive = true;

export function inSoundActivate(active: boolean): void {
  if (active === false && soundActive === true) {
    sBlockSound();
    soundActive = false;
  } else if (active === true && soundActive === false) {
    sUnblockSound();
    soundActive = true;
  }
}

// Set by apps/headless/agent/clock.ts while an agent drives the game
let inAgentDriven = false;
export function inSetAgentDriven(driven: boolean): void {
  inAgentDriven = driven;
}

// Web-only deviation: save a single-player game into the reserved autosave
// slot when the page is hidden or going away, so the next page load can offer
// to continue (iOS discards background tabs). hostAutoSave applies the same
// refusals as `save` without printing, and writes synchronously. Not while an
// agent drives the game.
export function handlePageHide(): void {
  if (inAgentDriven === false) hostAutoSave();
}

export function inEndHidePause(): void {
  inputState.resumeDue = false;
  inputState.hidePaused = false;
  // the program's own wish for a pause is the program's to end
  if (inWebPort.csqcPauseWish() !== 1) cbufAddText("setpause 0\n");
}

export function handleVisibilityChange(): void {
  if (!inputState.initialized) return;

  if (document.visibilityState === "hidden") {
    handlePageHide();

    inClearAllStates();

    // Web-only deviation: a single-player game goes to the menu when the
    // page is hidden (tab switch, app switch, screen lock). In NQ the menu
    // halts svPhysics in single player (hostFrame: svs.maxclients > 1 ||
    // keyDest == key_game), so the game is paused when the player
    // returns. The same Escape that handlePointerLockChange sends on
    // desktop; whichever runs first leaves keyDest at key_menu, so the
    // other does nothing. Never in multiplayer or demos, or while an
    // agent drives the game (agents often run in a background tab).
    //
    // A program that holds the cursor has a menu of its own up, with keyDest
    // still key_game, and the engine's must not open over it (nor may an
    // Escape close the program's). Its game is paused with `setpause`
    // instead, which sets the state, so it can't unpause a game the program
    // had paused. Only a pause taken here is let go of, at the player's
    // first input after they return (inResumeFromHide): a program's own pause
    // stays the program's to end.
    const server = inWebPort.server;
    const cls = inWebPort.cls;
    if (
      _keyDest() === key_game && server !== null &&
      server.active === true && server.maxClients === 1 &&
      inAgentDriven === false &&
      cls !== null && cls.state === ca_connected && !cls.demoplayback
    ) {
      if (inWebPort.csqcCursor()) {
        // not when the program has asked for the pause itself: its request
        // may be only queued (a hidden page runs no frames), so cl.paused is
        // 0 still, and ending the page's would end the program's
        const cl = inWebPort.cl;
        if (cl !== null && cl.paused === 0 && inWebPort.csqcPauseWish() !== 1) {
          cbufAddText("setpause 1\n");
          inputState.hidePaused = true;
        }
      } else {
        keyEvent(K_ESCAPE, true);
        keyEvent(K_ESCAPE, false);
      }
    }
  }

  // Visible again with the page alive: the game in memory is the live one
  if (document.visibilityState !== "hidden") hostAutosaveVisible();

  inSoundActivate(document.visibilityState !== "hidden");
}

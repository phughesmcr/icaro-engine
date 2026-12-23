// Origin: Icaro
// The client wiring that the page and the headless host share. It imports neither
// render/'s three.js half nor browser drivers: each root passes its own.

import { vidRegisterContextRestoredHook } from "../platform/vid_state.ts";
import { csqcRendererRestarted } from "../client/csqc/info.ts";
import { sBlockSound, sUnblockSound, sUnlockAudio } from "../audio/output.ts";
import { clHostRegister, type ClientPlatform } from "./client_setup.ts";
import { wireClientCalls } from "./client_calls.ts";
import {
  m_forward,
  m_pitch,
  m_side,
  m_yaw,
  sensitivity,
} from "../client/connection.ts";
import {
  clCSQCIsFull,
  csqcMouseEvent,
  csqcPauseWish,
} from "../client/csqc/program.ts";
import { csqcInput } from "../client/csqc/input.ts";
import {
  cl_alwaysrun,
  cl_backspeed,
  cl_movespeedkey,
  cl_sidespeed,
  clClampPitch,
  inAttack,
  inDown,
  inJump,
  inMlook,
  inSpeed,
  inStrafe,
} from "../client/input.ts";
import { cl, cls } from "../client/session.ts";
import { vStopPitchDrift } from "../client/view/view.ts";
import { comCheckParm } from "../console/args.ts";
import {
  cbufAddText,
  cmdAddCommand,
  cmdArgc,
  cmdArgv,
} from "../console/cmd.ts";
import { conPrintf, conSetNotifyTop } from "../console/console.ts";
import { conState } from "../console/console_state.ts";
import {
  cvarFindVar,
  cvarRegisterVariable,
  cvarSetValue,
} from "../console/cvar.ts";
import { cl_forwardspeed, freelook, lookstrafe } from "../client/cvars.ts";
import { keyState } from "../console/keys/key_state.ts";
import {
  keyClearStates,
  keyEvent,
  keyModalActive,
  keyOfferTouch,
} from "../console/keys/keys.ts";
import { CSIE_MOUSEABS } from "../platform/key_codes.ts";
import type { ClientHost } from "../host/client_port.ts";
import { hostState } from "../host/host_state.ts";
import { hostTiming } from "../sim/frame_clock.ts";
import { localServerInput } from "../host/local_server.ts";
import {
  inWebDefaults,
  inWebInstall,
  type InWebMenuPort,
} from "../platform/ports/in_web_port.ts";
import { touchInstall } from "../platform/ports/touch_port.ts";
import { gameClientState } from "../host/game_client.ts";
import {
  hostAutoSave,
  hostAutosaveVisible,
} from "../host/commands/save_page.ts";
import { clViewFliesOrClimbs } from "../client/predict/prediction.ts";
import { clientMovevars } from "../client/predict/movevars.ts";
import { scrFovScale } from "../ui/screen/view_size.ts";
import { comGameSettings } from "../fs/game_settings.ts";

// GameClient.downOnlyDives, asked once a map: it reads the search path
let diveWorld: object | null = null;
let onlyDives = false;
// DOWN stays this long after it last did something: a swimmer bobbing at the
// surface is in and out of the water many times a second
const DIVE_LINGER_MS = 1000;
let diveUntil = 0;

/** TouchPort.canDescend */
function touchCanDescend(): boolean {
  if (cl.worldmodel !== diveWorld) {
    diveWorld = cl.worldmodel;
    onlyDives = gameClientState.client?.downOnlyDives() ?? false;
    diveUntil = 0;
  }
  if (!onlyDives) return true;
  const now = performance.now();
  if (cl.inwater || clViewFliesOrClimbs() || hostState.noclipAnglehack) {
    diveUntil = now + DIVE_LINGER_MS;
  }
  return now < diveUntil;
}

/**
 * Installs what the browser input modules (in_web, touch) read of the engine.
 * Without the menu's members, they keep their defaults.
 */
export function wireInput(menu: InWebMenuPort | null): void {
  inWebInstall({
    ...inWebDefaults,
    // Picked: the caller's bundle holds netPort's members too
    ...(menu === null ? {} : {
      menuBindGrab: menu.menuBindGrab,
      mMouseButton: menu.mMouseButton,
      mMousemove: menu.mMousemove,
      mTouchInput: menu.mTouchInput,
    }),
    keyEvent,
    keyClearStates,
    keyModalActive,
    getKeyDest: () => keyState.keyDest,
    getKeybindings: () => keyState.keybindings,
    checkParm: comCheckParm,
    cbufAddText,
    cmdAddCommand,
    cmdArgc,
    cmdArgv,
    cvarRegisterVariable,
    conPrintf,
    sBlockSound,
    sUnblockSound,
    sUnlockAudio,
    cl,
    cls,
    server: localServerInput,
    getHostFrametime: () => hostTiming.hostFrametime,
    hostAutoSave,
    hostAutosaveVisible,
    vStopPitchDrift,
    csqcMouse: csqcMouseEvent,
    csqcSensitivity: () => csqcInput.sensitivity,
    csqcCursor: () => csqcInput.cursor,
    csqcPauseWish,
    scrFovScale,
    movevars: clientMovevars,
    cl_backspeed,
    cl_forwardspeed,
    cl_movespeedkey,
    cl_sidespeed,
    cl_alwaysrun,
    clClampPitch,
    inMlook,
    inStrafe,
    inSpeed,
    noclipAngleHack: () => hostState.noclipAnglehack,
    freelook,
    lookstrafe,
    m_forward,
    m_pitch,
    m_side,
    m_yaw,
    sensitivity,
  });
  touchInstall({
    keyEvent,
    cbufAddText,
    cmdAddCommand,
    cmdArgc,
    cmdArgv,
    cvarFindVar,
    cvarRegisterVariable,
    cvarSetValue,
    conPrintf,
    conSetNotifyTop,
    sUnlockAudio,
    cl,
    cls,
    server: localServerInput,
    hasWeapons: () =>
      gameClientState.client?.hasWeapons(cl.items, cl.stats) ?? true,
    canDescend: touchCanDescend,
    gameButtons: () => comGameSettings().touch,
    wheelCovers: () => gameClientState.client?.wheelCoversWeapons() ?? false,
    hudBottom: () => conState.conHudTop,
    // the mouse's position goes only to a full program (csqcMouseEvent)
    csqcCursor: () => csqcInput.cursor && clCSQCIsFull(),
    csqcPointer: (device, x, y, width, height) =>
      csqcMouseEvent(CSIE_MOUSEABS, x, y, width, height, device),
    csqcPress: keyOfferTouch,
    inAttack,
    inDown,
    inJump,
  });
}

/** The engine client for a root, to pass to hostInit (clHostRegister). */
export function wireClient(platform: ClientPlatform): ClientHost {
  // A client program's render targets go with a lost graphics context
  vidRegisterContextRestoredHook(csqcRendererRestarted);
  wireClientCalls();
  return clHostRegister(platform);
}

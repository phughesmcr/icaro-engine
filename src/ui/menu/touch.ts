// Origin: Icaro
// The Options > Touch Controls menu (web-only)

import { cbufAddText } from "../../console/cmd.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../platform/key_codes.ts";
import { m_pitch } from "../../client/connection.ts";
import {
  cvarFindVar,
  cvarSetValue,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import {
  m_touch,
  menuState,
  mOnOff,
  mRow,
  mScreen,
  mSliderRow,
  setKeyDest,
} from "./menu_state.ts";
import { menuGame } from "./game.ts";
import {
  mDrawCharacter,
  mDrawCheckbox,
  mDrawPic,
  mDrawSlider,
  mDrawTransPic,
  mPrint,
  mPrintWhite,
  mRowAt,
  mSliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./draw.ts";
import {
  AIM_ASSIST_MAX,
  touchAimAssistCone,
  touchAimAssistLevelOfCone,
} from "../../platform/ports/aim_assist.ts";

// TOUCH CONTROLS MENU

/** A Touch Controls slider: cvar, range and step */
interface TouchSlider {
  id?: undefined;
  label: string;
  cvar: string;
  min: number;
  max: number;
  step: number;
  /** The value shown, when it isn't the cvar's own */
  read?: () => number;
  /** What else a change does */
  write?: (v: number) => void;
  names?: undefined;
  get?: undefined;
  set?: undefined;
  link?: undefined;
}

/** A Touch Controls choice: the cvar steps through the names, wrapping */
interface TouchChoice {
  id?: undefined;
  label: string;
  cvar: string;
  names: readonly string[];
  min?: undefined;
  get?: undefined;
  set?: undefined;
  link?: undefined;
}

/** A Touch Controls toggle: the cvar flips between 0 and 1 */
interface TouchToggle {
  id?: undefined;
  label: string;
  cvar: string;
  min?: undefined;
  names?: undefined;
  get?: undefined;
  set?: undefined;
  link?: undefined;
}

/** A Touch Controls toggle stored another way than a cvar */
interface TouchSetting {
  /** the row's mMenuRows id, there being no cvar to name it by */
  id: string;
  label: string;
  cvar?: undefined;
  min?: undefined;
  names?: undefined;
  get: () => boolean;
  set: () => void;
  link?: undefined;
}

/** A Touch Controls row that opens something: no value */
interface TouchLink {
  id: string;
  label: string;
  cvar?: undefined;
  min?: undefined;
  names?: undefined;
  get?: undefined;
  set: () => void;
  link: true;
}

type TouchItem =
  | TouchSlider
  | TouchChoice
  | TouchToggle
  | TouchSetting
  | TouchLink;

// Sliders: cvar, range and step. Toggles: cvar flipped between 0 and 1, or
// get/set for settings stored another way.
const touchItems = [
  {
    label: "            Look Speed",
    cvar: "touch_sensitivity",
    min: 0.25,
    max: 3,
    step: 0.25,
  },
  {
    label: "           Gyro Aiming",
    cvar: "touch_gyro",
    names: ["off", "always", "touching", "firing"],
  },
  {
    label: "            Gyro Speed",
    cvar: "touch_gyro_sensitivity",
    min: 0.25,
    max: 3,
    step: 0.25,
  },
  {
    label: "        Gyro Dead Zone",
    cvar: "touch_gyro_deadzone",
    min: 0,
    max: 5,
    step: 0.5,
  },
  {
    label: "        Gyro Smoothing",
    cvar: "touch_gyro_smooth",
    min: 0,
    max: 0.1,
    step: 0.02,
  },
  {
    id: "invert_look",
    label: "           Invert Look",
    get: () => m_pitch.value < 0,
    set: () => cvarSetValue("m_pitch", -m_pitch.value),
  },
  { label: "           Left-Handed", cvar: "touch_lefthanded" },
  { label: "      Look Screen-Size", cvar: "touch_look_screen" },
  {
    label: "     Look Acceleration",
    cvar: "touch_look_accel",
    min: 0,
    max: 2,
    step: 0.25,
  },
  {
    label: "           Button Size",
    cvar: "touch_size",
    min: 0.6,
    max: 2,
    step: 0.1,
  },
  {
    label: "        Button Opacity",
    cvar: "touch_opacity",
    min: 0.2,
    max: 1,
    step: 0.1,
  },
  // Web-only: opens the layout editor (touch_editor.ts)
  {
    id: "edit_layout",
    label: "           Edit Layout",
    set: () => cbufAddText("touch_editlayout\n"),
    link: true,
  },
  { label: "             Vibration", cvar: "touch_haptics" },
  // Web-only: the autoaim cone of this browser's own server (touch.ts)
  {
    label: "            Aim Assist",
    cvar: "touch_aimassist",
    min: 0,
    max: AIM_ASSIST_MAX,
    step: 1,
    // the cone in use, which the console and the Autoaim row also set
    read: () => touchAimAssistLevelOfCone(cvarVariableValue("sv_aim")),
    write: (v) => cvarSetValue("sv_aim", touchAimAssistCone(v)),
  },
  // Last, and only for a game with the cvar (Quake): the HUD along the top
  { label: "             Touch HUD", cvar: "touch_hud" },
] satisfies TouchItem[];

// The rows this game shows: all but the last where it has no touch HUD
function mTouchCount(): number {
  return touchItems.length - (cvarFindVar("touch_hud") === null ? 1 : 0);
}

/** The Touch Controls row that sets cvar, or -1 (for tests). */
export function mTouchRow(cvar: string): number {
  return touchItems.findIndex((item) => item.cvar === cvar);
}
const TOUCH_TOP = 48;
let mTouchCursor = 0;

export function mMenuTouchF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_touch;
  menuState.mEntersound = true;
}

function mTouchItemIsSlider(item: TouchItem): item is TouchSlider {
  return item.min !== undefined;
}

function mTouchItemValue(item: TouchSlider): number {
  return item.read !== undefined ? item.read() : cvarVariableValue(item.cvar);
}

function mTouchItemFraction(item: TouchSlider): number {
  return (mTouchItemValue(item) - item.min) / (item.max - item.min);
}

// Set a slider to a fraction of its range, snapped to its step
function mTouchItemSetFraction(item: TouchSlider, r: number) {
  r = Math.min(Math.max(r, 0), 1);
  const steps = Math.round(r * (item.max - item.min) / item.step);
  const v = item.min + steps * item.step;
  const value = Math.round(v * 100) / 100;
  cvarSetValue(item.cvar, value);
  item.write?.(value);
}

function mTouchItemAdjust(item: TouchItem, dir: number) {
  qcServices.sLocalSound("misc/menu3.wav");

  if (mTouchItemIsSlider(item)) {
    const v = mTouchItemValue(item) + dir * item.step;
    mTouchItemSetFraction(item, (v - item.min) / (item.max - item.min));
  } else if (item.set !== undefined) {
    item.set();
  } else if (item.names !== undefined) {
    // a choice: step through the names, wrapping
    const n = item.names.length;
    const v = Math.trunc(cvarVariableValue(item.cvar));
    cvarSetValue(item.cvar, (((v + dir) % n) + n) % n);
  } else {
    cvarSetValue(item.cvar, cvarVariableValue(item.cvar) !== 0 ? 0 : 1);
  }
}

function mTouchDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const p = qcServices.drawCachePic(menuGame.pics.options);
  mDrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  mPrintWhite(112, 32, "Touch Controls");

  const count = mTouchCount();
  for (let i = 0; i < count; i++) {
    const item = touchItems[i];
    const y = TOUCH_TOP + i * 8;
    mPrint(16, y, item.label);

    if (mTouchItemIsSlider(item)) {
      mDrawSlider(220, y, mTouchItemFraction(item));
    } else if (item.names !== undefined) {
      const v = Math.trunc(cvarVariableValue(item.cvar));
      mPrint(220, y, item.names[v] !== undefined ? item.names[v] : String(v));
    } else {
      if (item.link === true) continue; // opens something: no value
      mDrawCheckbox(
        220,
        y,
        item.get !== undefined ?
          item.get() :
          cvarVariableValue(item.cvar) !== 0,
      );
    }
  }

  mDrawCharacter(
    200,
    TOUCH_TOP + mTouchCursor * 8,
    12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
  );
}

function mTouchKey(key: number) {
  switch (key) {
    case K_ESCAPE:
      menuGame.mMenuOptionsF();
      break;
    case K_ENTER:
      menuState.mEntersound = true;
      mTouchItemAdjust(touchItems[mTouchCursor], 1);
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mTouchCursor = (mTouchCursor + mTouchCount() - 1) % mTouchCount();
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mTouchCursor = (mTouchCursor + 1) % mTouchCount();
      break;
    case K_LEFTARROW:
      // Arrows don't open a link row; Enter does (as in mOptionsKey)
      if (touchItems[mTouchCursor].link === true) break;
      mTouchItemAdjust(touchItems[mTouchCursor], -1);
      break;
    case K_RIGHTARROW:
      if (touchItems[mTouchCursor].link === true) break;
      mTouchItemAdjust(touchItems[mTouchCursor], 1);
      break;
  }
}

// Touch Controls menu: tap or click on row i
function mTouchTouch(vx: number, i: number) {
  const item = touchItems[i];
  mTouchCursor = i;

  if (mTouchItemIsSlider(item) && vx >= SLIDER_TAP_LEFT) {
    qcServices.sLocalSound("misc/menu3.wav");
    mTouchItemSetFraction(item, mSliderTapFraction(vx));
  } else {
    mTouchKey(K_ENTER);
  }
}

function mTouchMenuRow(item: TouchItem) {
  const id = "touch." + (item.id ?? item.cvar.replace(/^touch_/, ""));
  if (mTouchItemIsSlider(item)) {
    return mSliderRow(
      id,
      item.label,
      mTouchItemFraction(item),
      item.min,
      item.max,
    );
  }
  if (item.names !== undefined) {
    const v = Math.trunc(cvarVariableValue(item.cvar));
    return mRow(id, item.label, "choice", item.names[v] ?? String(v));
  }
  if (item.link === true) return mRow(id, item.label);
  const on = item.get !== undefined ?
    item.get() :
    cvarVariableValue(item.cvar) !== 0;
  return mRow(id, item.label, "toggle", mOnOff(on));
}

// The Touch Controls menu in menuScreens
export const touchScreen = mScreen({
  draw: mTouchDraw,
  key: mTouchKey,
  rowAt: (vy, slack) => mRowAt(vy, TOUCH_TOP, 8, mTouchCount(), slack),
  hover: (row) => {
    mTouchCursor = row;
  },
  click: (row, vx) => mTouchTouch(vx, row),
  cursor: () => mTouchCursor,
  dense: true,
  rows: () => touchItems.slice(0, mTouchCount()).map(mTouchMenuRow),
});

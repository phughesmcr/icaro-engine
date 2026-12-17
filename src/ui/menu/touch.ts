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
import { AIM_SLOW_MAX } from "../../client/view/aim_slow.ts";
import {
  cvarFindVar,
  cvarSetValue,
  cvarVariableValue,
} from "../../console/cvar.ts";
import { hostTiming } from "../../sim/frame_clock.ts";
import { qcServices } from "../../games/shared/qc_services.ts";
import { gameClientState } from "../../host/game_client.ts";
import {
  m_touch,
  type MenuRow,
  menuState,
  mOnOff,
  mRow,
  mScreen,
  mSliderRow,
  setKeyDest,
} from "./menu_state.ts";
import { menuGame } from "./game.ts";
import {
  M_BIG_ROW,
  mBigMoreAt,
  mBigRowAt,
  mBigRowsFirst,
  mBigRowsNext,
  mBigRowsShown,
  mDrawBigMore,
  mDrawBigRow,
  mDrawCharacter,
  mDrawCheckbox,
  mDrawSlider,
  mDrawTransPic,
  mFill,
  mPrint,
  mPrintWhite,
  mSliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./draw.ts";
import {
  AIM_ASSIST_MAX,
  touchAimAssistCone,
  touchAimAssistLevelOfCone,
} from "../../platform/ports/aim_assist.ts";

// TOUCH CONTROLS MENU

/** A row of either page */
type TouchItem =
  /** the three presets side by side */
  | { kind: "preset"; label: string }
  | {
    kind: "slider";
    label: string;
    cvar: string;
    min: number;
    max: number;
    step: number;
    /** The value shown, when it isn't the cvar's own */
    read?: () => number;
    /** What else a change does */
    write?: (v: number) => void;
    /** false hides the row in the running game */
    shown?: () => boolean;
  }
  /** the cvar steps through the names, wrapping */
  | {
    kind: "choice";
    label: string;
    cvar: string;
    names: readonly string[];
  }
  /** the cvar flips between 0 and 1 */
  | {
    kind: "toggle";
    label: string;
    cvar: string;
    /** shown only in a game that has the cvar */
    optional?: true;
    /** false hides the row in the running game */
    shown?: () => boolean;
  }
  /** a toggle stored another way than a cvar */
  | {
    kind: "setting";
    /** the row's mMenuRows id, there being no cvar to name it by */
    id: string;
    label: string;
    get: () => boolean;
    set: () => void;
  }
  /** opens something: no value */
  | { kind: "link"; id: string; label: string; open: () => void };

type TouchSlider = Extract<TouchItem, { kind: "slider" }>;

/** Whether the running game says what an enemy is (client/view/touch_aim.ts) */
const mTouchHasEnemies = () =>
  (gameClientState.client?.autoFireRules() ?? null) !== null;

// The first page: what most players change
const mainItems: readonly TouchItem[] = [
  { kind: "preset", label: "Preset" },
  {
    kind: "slider",
    label: "Look Speed",
    cvar: "touch_sensitivity",
    min: 0.25,
    max: 3,
    step: 0.25,
  },
  // Web-only: the autoaim cone of this browser's own server (touch.ts)
  {
    kind: "slider",
    label: "Aim Assist",
    cvar: "touch_aimassist",
    min: 0,
    max: AIM_ASSIST_MAX,
    step: 1,
    // the cone in use, which the console and the Autoaim row also set
    read: () => touchAimAssistLevelOfCone(cvarVariableValue("sv_aim")),
    write: (v) => cvarSetValue("sv_aim", touchAimAssistCone(v)),
  },
  // Only where the game has auto-fire rules (client/view/auto_fire.ts)
  {
    kind: "toggle",
    label: "Auto-Fire",
    cvar: "touch_autofire",
    optional: true,
    shown: mTouchHasEnemies,
  },
  {
    kind: "slider",
    label: "Button Size",
    cvar: "touch_size",
    min: 0.6,
    max: 2,
    step: 0.1,
  },
  // Web-only: opens the layout editor (touch_editor.ts)
  {
    kind: "link",
    id: "edit_layout",
    label: "Edit Layout",
    open: () => cbufAddText("touch_editlayout\n"),
  },
  {
    kind: "link",
    id: "advanced",
    label: "Advanced",
    open: () => mTouchShowPage(advancedItems),
  },
];

const advancedItems: readonly TouchItem[] = [
  // How much slower a drag turns on an enemy (client/view/aim_slow.ts)
  {
    kind: "slider",
    label: "Aim Slowdown",
    cvar: "touch_aimslow",
    min: 0,
    max: AIM_SLOW_MAX,
    step: 0.1,
    shown: mTouchHasEnemies,
  },
  { kind: "toggle", label: "Left-Handed", cvar: "touch_lefthanded" },
  {
    kind: "choice",
    label: "Gyro Aiming",
    cvar: "touch_gyro",
    names: ["off", "always", "touching", "firing"],
  },
  {
    kind: "slider",
    label: "Gyro Speed",
    cvar: "touch_gyro_sensitivity",
    min: 0.25,
    max: 3,
    step: 0.25,
  },
  {
    kind: "slider",
    label: "Gyro Dead Zone",
    cvar: "touch_gyro_deadzone",
    min: 0,
    max: 5,
    step: 0.5,
  },
  {
    kind: "slider",
    label: "Gyro Smoothing",
    cvar: "touch_gyro_smooth",
    min: 0,
    max: 0.1,
    step: 0.02,
  },
  {
    kind: "setting",
    id: "invert_look",
    label: "Invert Look",
    get: () => m_pitch.value < 0,
    set: () => cvarSetValue("m_pitch", -m_pitch.value),
  },
  { kind: "toggle", label: "Look Screen-Size", cvar: "touch_look_screen" },
  {
    kind: "slider",
    label: "Look Acceleration",
    cvar: "touch_look_accel",
    min: 0,
    max: 2,
    step: 0.25,
  },
  {
    kind: "choice",
    label: "Move Stick",
    cvar: "touch_stick",
    names: ["floating", "trailing", "fixed"],
  },
  { kind: "toggle", label: "Run Lock", cvar: "touch_runlock" },
  {
    kind: "slider",
    label: "Button Opacity",
    cvar: "touch_opacity",
    min: 0.2,
    max: 1,
    step: 0.1,
  },
  { kind: "toggle", label: "Vibration", cvar: "touch_haptics" },
  // Turning it on shows all the first-run hints again, also while only the
  // weapons one is still owed (touch_hints 2)
  {
    kind: "setting",
    id: "show_hints",
    label: "Show Hints",
    get: () => cvarVariableValue("touch_hints") === 1,
    set: () =>
      cvarSetValue(
        "touch_hints",
        cvarVariableValue("touch_hints") === 1 ? 0 : 1,
      ),
  },
  // The HUD along the top (Quake)
  { kind: "toggle", label: "Touch HUD", cvar: "touch_hud", optional: true },
];

// PRESETS

export const TOUCH_PRESET_NAMES = ["Simple", "Standard", "Gyro"] as const;

// One line per cvar: its value in each preset, in TOUCH_PRESET_NAMES order.
// null is the cvar's default.
export const TOUCH_PRESETS: Readonly<
  Record<string, readonly [number | null, number | null, number | null]>
> = {
  touch_gyro: [0, null, 2], // 2: while a finger aims
  touch_aimassist: [2, null, null],
  touch_size: [1.3, null, null],
  touch_sensitivity: [null, null, 0.75], // the gyro does the fine aiming
};
const presetCvars = Object.keys(TOUCH_PRESETS);
// Each one's slider row, for the read and write that go with it
const presetSliders: (TouchSlider | undefined)[] = presetCvars.map((cvar) =>
  [...mainItems, ...advancedItems].find((item): item is TouchSlider =>
    item.kind === "slider" && item.cvar === cvar
  )
);

function mTouchPresetValue(cvar: string, preset: number): number {
  return TOUCH_PRESETS[cvar][preset] ??
    Number(cvarFindVar(cvar)?.defaultString ?? 0);
}

/** The preset whose values are all in use, or -1 (Custom) */
export function mTouchPreset(): number {
  for (let p = 0; p < TOUCH_PRESET_NAMES.length; p++) {
    let match = true;
    for (let i = 0; match && i < presetCvars.length; i++) {
      const cvar = presetCvars[i];
      const value = presetSliders[i]?.read?.() ?? cvarVariableValue(cvar);
      match = Math.abs(value - mTouchPresetValue(cvar, p)) < 1e-3;
    }
    if (match) return p;
  }
  return -1;
}

// Sets the cvars at once, not through the command buffer: iOS only takes the
// gyro's permission request from inside the tap
function mTouchSetPreset(preset: number) {
  for (let i = 0; i < presetCvars.length; i++) {
    const value = mTouchPresetValue(presetCvars[i], preset);
    cvarSetValue(presetCvars[i], value);
    presetSliders[i]?.write?.(value);
  }
}

// From Custom, forward starts at the first preset and back at the last
function mTouchStepPreset(dir: number) {
  const n = TOUCH_PRESET_NAMES.length;
  const now = mTouchPreset();
  mTouchSetPreset(now < 0 ? (dir > 0 ? 0 : n - 1) : (now + dir + n) % n);
}

// PAGES

/** The menu y of the first row */
export const TOUCH_TOP = 26;
// The preset names: x of the text, and of the left edge of what a tap takes
const PRESET_X = [120, 180, 256];
const PRESET_LEFT = [112, 174, 250];

let mTouchPage = mainItems; // mainItems or advancedItems
let mTouchItems = mainItems; // the page's rows in this game
let mTouchCursor = 1; // not the presets, which a stray sideways drag would set
let mTouchFirst = 0; // the first row on screen
let mTouchMainCursor = 1; // the first page's, while on Advanced

function mTouchShowPage(items: readonly TouchItem[]) {
  if (mTouchPage === mainItems) mTouchMainCursor = mTouchCursor;
  mTouchFirst = 0;
  mTouchPage = items;
  mTouchItems = items.filter((item) =>
    (item.kind !== "toggle" || item.optional !== true ||
      cvarFindVar(item.cvar) !== null) &&
    (!("shown" in item) || item.shown?.() !== false)
  );
  // another game may show fewer rows than the last time
  mTouchCursor = items === mainItems ?
    Math.min(mTouchMainCursor, mTouchItems.length - 1) :
    0;
}

function mTouchScroll() {
  mTouchFirst = mBigRowsFirst(mTouchFirst, mTouchCursor, mTouchItems.length);
}

/**
 * Puts the cursor on the row that sets cvar, on its page and scrolled into
 * view, and returns the menu y of the row's middle (for tests).
 */
export function mTouchShowRow(cvar: string): number {
  const has = (item: TouchItem) => "cvar" in item && item.cvar === cvar;
  mTouchShowPage(mainItems.some(has) ? mainItems : advancedItems);
  mTouchCursor = mTouchItems.findIndex(has);
  mTouchScroll();
  return TOUCH_TOP + (mTouchCursor - mTouchFirst + 0.5) * M_BIG_ROW;
}

export function mMenuTouchF(): void {
  setKeyDest(key_menu);
  menuState.mState = m_touch;
  menuState.mEntersound = true;
  mTouchShowPage(mainItems); // the rows depend on the running game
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

  switch (item.kind) {
    case "preset":
      mTouchStepPreset(dir);
      break;
    case "slider": {
      const v = mTouchItemValue(item) + dir * item.step;
      mTouchItemSetFraction(item, (v - item.min) / (item.max - item.min));
      break;
    }
    case "choice": {
      const n = item.names.length;
      const v = Math.trunc(cvarVariableValue(item.cvar));
      cvarSetValue(item.cvar, (((v + dir) % n) + n) % n);
      break;
    }
    case "toggle":
      cvarSetValue(item.cvar, cvarVariableValue(item.cvar) !== 0 ? 0 : 1);
      break;
    case "setting":
      item.set();
      break;
    case "link":
      item.open();
      break;
  }
}

function mTouchItemOn(
  item: Extract<TouchItem, { kind: "toggle" | "setting" }>,
): boolean {
  return item.kind === "setting" ?
    item.get() :
    cvarVariableValue(item.cvar) !== 0;
}

function mTouchChoiceName(
  item: Extract<TouchItem, { kind: "choice" }>,
): string {
  const v = Math.trunc(cvarVariableValue(item.cvar));
  return item.names[v] ?? String(v);
}

// The preset row: its label, "Custom" under it, and the names
function mTouchDrawPresets(label: string, y: number) {
  const now = mTouchPreset();
  mPrint(56, now < 0 ? y - 4 : y, label);
  if (now < 0) mPrintWhite(56, y + 5, "Custom");
  for (let p = 0; p < TOUCH_PRESET_NAMES.length; p++) {
    const name = TOUCH_PRESET_NAMES[p];
    if (p === now) {
      mFill(PRESET_X[p] - 4, y - 4, name.length * 8 + 8, 16, 73);
      mPrintWhite(PRESET_X[p], y, name);
    } else {
      mPrint(PRESET_X[p], y, name);
    }
  }
}

function mTouchDraw() {
  mDrawTransPic(16, 4, qcServices.drawCachePic(menuGame.pics.plaque));
  const title = mTouchPage === mainItems ? "Touch Controls" : "Touch: Advanced";
  mPrintWhite((320 - title.length * 8) >> 1, 10, title);

  mTouchScroll();
  const count = mTouchItems.length;
  const end = mTouchFirst + mBigRowsShown(count);
  for (let i = mTouchFirst; i < end; i++) {
    const item = mTouchItems[i];
    const top = TOUCH_TOP + (i - mTouchFirst) * M_BIG_ROW;
    const y = top + 8;
    mDrawBigRow(top);

    if (item.kind === "preset") {
      mTouchDrawPresets(item.label, y);
    } else {
      mPrint(192 - item.label.length * 8, y, item.label);
      if (item.kind === "slider") {
        mDrawSlider(220, y, mTouchItemFraction(item));
      } else if (item.kind === "choice") {
        mPrint(220, y, mTouchChoiceName(item));
      } else if (item.kind !== "link") {
        mDrawCheckbox(220, y, mTouchItemOn(item));
      }
    }

    if (i === mTouchCursor) {
      mDrawCharacter(
        item.kind === "preset" ? 106 : 200,
        y,
        12 + ((Math.floor(hostTiming.realtime * 4)) & 1),
      );
    }
  }
  mDrawBigMore(TOUCH_TOP, mTouchFirst, count);
}

function mTouchKey(key: number) {
  const item = mTouchItems[mTouchCursor];
  const count = mTouchItems.length;

  switch (key) {
    case K_ESCAPE:
      if (mTouchPage === mainItems) {
        menuGame.mMenuOptionsF();
      } else {
        menuState.mEntersound = true;
        mTouchShowPage(mainItems);
      }
      break;
    case K_ENTER:
      menuState.mEntersound = true;
      mTouchItemAdjust(item, 1);
      break;
    case K_UPARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mTouchCursor = (mTouchCursor + count - 1) % count;
      break;
    case K_DOWNARROW:
      qcServices.sLocalSound("misc/menu1.wav");
      mTouchCursor = (mTouchCursor + 1) % count;
      break;
    case K_LEFTARROW:
      // Arrows don't open a link row; Enter does (as in mOptionsKey)
      if (item.kind !== "link") mTouchItemAdjust(item, -1);
      break;
    case K_RIGHTARROW:
      if (item.kind !== "link") mTouchItemAdjust(item, 1);
      break;
  }
}

// Touch Controls menu: tap or click on row i
function mTouchTouch(vx: number, i: number) {
  const item = mTouchItems[i];
  mTouchCursor = i;

  if (item.kind === "preset") {
    // a name picks that preset; the label only takes the cursor
    let p = PRESET_LEFT.length - 1;
    while (p >= 0 && vx < PRESET_LEFT[p]) p--;
    qcServices.sLocalSound("misc/menu3.wav");
    if (p >= 0) mTouchSetPreset(p);
  } else if (item.kind === "slider" && vx >= SLIDER_TAP_LEFT) {
    qcServices.sLocalSound("misc/menu3.wav");
    mTouchItemSetFraction(item, mSliderTapFraction(vx));
  } else {
    mTouchKey(K_ENTER);
  }
}

// The "More" button
function mTouchClickMore(_vx: number, vy: number): boolean {
  const count = mTouchItems.length;
  if (!mBigMoreAt(vy, TOUCH_TOP, count)) return false;
  qcServices.sLocalSound("misc/menu1.wav");
  mTouchFirst = mBigRowsNext(mTouchFirst, count);
  mTouchCursor = mTouchFirst;
  return true;
}

function mTouchMenuRow(item: TouchItem): MenuRow {
  const name = item.kind === "link" || item.kind === "setting" ?
    item.id :
    item.kind === "preset" ?
    "preset" :
    item.cvar.replace(/^touch_/, "");
  const id = "touch." + name;

  switch (item.kind) {
    case "preset":
      return mRow(
        id,
        item.label,
        "choice",
        TOUCH_PRESET_NAMES[mTouchPreset()] ?? "Custom",
      );
    case "slider":
      return mSliderRow(
        id,
        item.label,
        mTouchItemFraction(item),
        item.min,
        item.max,
      );
    case "choice":
      return mRow(id, item.label, "choice", mTouchChoiceName(item));
    case "link":
      return mRow(id, item.label);
    default:
      return mRow(id, item.label, "toggle", mOnOff(mTouchItemOn(item)));
  }
}

// The Touch Controls menu in menuScreens. Its rows are big enough that a tap
// acts at once (no dense).
export const touchScreen = mScreen({
  draw: mTouchDraw,
  key: mTouchKey,
  rowAt: (vy) => {
    mTouchScroll();
    return mBigRowAt(vy, TOUCH_TOP, mTouchFirst, mTouchItems.length);
  },
  hover: (row) => {
    mTouchCursor = row;
  },
  click: (row, vx) => mTouchTouch(vx, row),
  clickScroll: mTouchClickMore,
  cursor: () => mTouchCursor,
  rows: () => mTouchItems.map(mTouchMenuRow),
});

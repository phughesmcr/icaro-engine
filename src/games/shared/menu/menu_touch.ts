// Origin: Icaro
// The Options > Touch Controls menu (web-only)

import { Cbuf_AddText } from "../../../core/console/cmd.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../../core/keys/keys.ts";
import { m_pitch } from "../../../core/client/cl_main.ts";
import {
  Cvar_SetValue,
  Cvar_VariableValue,
} from "../../../core/console/cvar.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import { qc_services } from "../qc_services.ts";
import {
  M_OnOff,
  M_Percent,
  M_Row,
  M_Screen,
  m_touch,
  menu_state,
  setKeyDest,
} from "./menu_state.ts";
import { menu_game } from "./menu_game.ts";
import {
  M_DrawCharacter,
  M_DrawCheckbox,
  M_DrawPic,
  M_DrawSlider,
  M_DrawTransPic,
  M_Print,
  M_PrintWhite,
  M_RowAt,
  M_SliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./menu_draw.ts";
import {
  AIM_ASSIST_MAX,
  Touch_AimAssistCone,
  Touch_AimAssistLevelOfCone,
} from "../../../platform/ports/aim_assist.ts";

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
  /** the row's M_MenuRows id, there being no cvar to name it by */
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
    set: () => Cvar_SetValue("m_pitch", -m_pitch.value),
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
    set: () => Cbuf_AddText("touch_editlayout\n"),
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
    read: () => Touch_AimAssistLevelOfCone(Cvar_VariableValue("sv_aim")),
    write: (v) => Cvar_SetValue("sv_aim", Touch_AimAssistCone(v)),
  },
] satisfies TouchItem[];
const TOUCH_ITEMS = touchItems.length;

/** The Touch Controls row that sets cvar, or -1 (for tests). */
export function M_TouchRow(cvar: string): number {
  return touchItems.findIndex((item) => item.cvar === cvar);
}
const TOUCH_TOP = 48;
let m_touch_cursor = 0;

export function M_Menu_Touch_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_touch;
  menu_state.m_entersound = true;
}

function M_TouchItem_IsSlider(item: TouchItem): item is TouchSlider {
  return item.min !== undefined;
}

function M_TouchItem_Value(item: TouchSlider): number {
  return item.read !== undefined ? item.read() : Cvar_VariableValue(item.cvar);
}

function M_TouchItem_Fraction(item: TouchSlider): number {
  return (M_TouchItem_Value(item) - item.min) / (item.max - item.min);
}

// Set a slider to a fraction of its range, snapped to its step
function M_TouchItem_SetFraction(item: TouchSlider, r: number) {
  r = Math.min(Math.max(r, 0), 1);
  const steps = Math.round(r * (item.max - item.min) / item.step);
  const v = item.min + steps * item.step;
  const value = Math.round(v * 100) / 100;
  Cvar_SetValue(item.cvar, value);
  item.write?.(value);
}

function M_TouchItem_Adjust(item: TouchItem, dir: number) {
  qc_services.S_LocalSound("misc/menu3.wav");

  if (M_TouchItem_IsSlider(item)) {
    const v = M_TouchItem_Value(item) + dir * item.step;
    M_TouchItem_SetFraction(item, (v - item.min) / (item.max - item.min));
  } else if (item.set !== undefined) {
    item.set();
  } else if (item.names !== undefined) {
    // a choice: step through the names, wrapping
    const n = item.names.length;
    const v = Math.trunc(Cvar_VariableValue(item.cvar));
    Cvar_SetValue(item.cvar, (((v + dir) % n) + n) % n);
  } else {
    Cvar_SetValue(item.cvar, Cvar_VariableValue(item.cvar) !== 0 ? 0 : 1);
  }
}

function M_Touch_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  const p = qc_services.Draw_CachePic(menu_game.pics.options);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  M_PrintWhite(112, 32, "Touch Controls");

  for (let i = 0; i < TOUCH_ITEMS; i++) {
    const item = touchItems[i];
    const y = TOUCH_TOP + i * 8;
    M_Print(16, y, item.label);

    if (M_TouchItem_IsSlider(item)) {
      M_DrawSlider(220, y, M_TouchItem_Fraction(item));
    } else if (item.names !== undefined) {
      const v = Math.trunc(Cvar_VariableValue(item.cvar));
      M_Print(220, y, item.names[v] !== undefined ? item.names[v] : String(v));
    } else {
      if (item.link === true) continue; // opens something: no value
      M_DrawCheckbox(
        220,
        y,
        item.get !== undefined ?
          item.get() :
          Cvar_VariableValue(item.cvar) !== 0,
      );
    }
  }

  M_DrawCharacter(
    200,
    TOUCH_TOP + m_touch_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

function M_Touch_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      menu_game.M_Menu_Options_f();
      break;
    case K_ENTER:
      menu_state.m_entersound = true;
      M_TouchItem_Adjust(touchItems[m_touch_cursor], 1);
      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_touch_cursor = (m_touch_cursor + TOUCH_ITEMS - 1) % TOUCH_ITEMS;
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_touch_cursor = (m_touch_cursor + 1) % TOUCH_ITEMS;
      break;
    case K_LEFTARROW:
      // Arrows don't open a link row; Enter does (as in M_Options_Key)
      if (touchItems[m_touch_cursor].link === true) break;
      M_TouchItem_Adjust(touchItems[m_touch_cursor], -1);
      break;
    case K_RIGHTARROW:
      if (touchItems[m_touch_cursor].link === true) break;
      M_TouchItem_Adjust(touchItems[m_touch_cursor], 1);
      break;
  }
}

// Touch Controls menu: tap or click on row i
function M_Touch_Touch(vx: number, i: number) {
  const item = touchItems[i];
  m_touch_cursor = i;

  if (M_TouchItem_IsSlider(item) && vx >= SLIDER_TAP_LEFT) {
    qc_services.S_LocalSound("misc/menu3.wav");
    M_TouchItem_SetFraction(item, M_SliderTapFraction(vx));
  } else {
    M_Touch_Key(K_ENTER);
  }
}

function M_TouchMenuRow(item: TouchItem) {
  const id = "touch." + (item.id ?? item.cvar.replace(/^touch_/, ""));
  if (M_TouchItem_IsSlider(item)) {
    return M_Row(
      id,
      item.label,
      "slider",
      M_Percent(M_TouchItem_Fraction(item)),
    );
  }
  if (item.names !== undefined) {
    const v = Math.trunc(Cvar_VariableValue(item.cvar));
    return M_Row(id, item.label, "choice", item.names[v] ?? String(v));
  }
  if (item.link === true) return M_Row(id, item.label);
  const on = item.get !== undefined ?
    item.get() :
    Cvar_VariableValue(item.cvar) !== 0;
  return M_Row(id, item.label, "toggle", M_OnOff(on));
}

// The Touch Controls menu in menuScreens
export const touchScreen = M_Screen({
  draw: M_Touch_Draw,
  key: M_Touch_Key,
  rowAt: (vy, slack) => M_RowAt(vy, TOUCH_TOP, 8, TOUCH_ITEMS, slack),
  hover: (row) => {
    m_touch_cursor = row;
  },
  click: (row, vx) => M_Touch_Touch(vx, row),
  cursor: () => m_touch_cursor,
  dense: true,
  rows: () => touchItems.map(M_TouchMenuRow),
});

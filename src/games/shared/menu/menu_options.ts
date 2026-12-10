// Origin: WinQuake/menu.c; QuakeSpasm Quake/menu.c
// the Options menu, and the Video menu that stands in for C's

import {
  cl_alwaysrun,
  cl_forwardspeed,
} from "../../../core/client/cl_input.ts";
import {
  lookspring,
  lookstrafe,
  m_pitch,
  sensitivity,
} from "../../../core/client/cl_main.ts";
import { SCR_ModalMessage } from "../../../core/draw/gl_screen.ts";
import { scr_viewsize } from "../../../core/draw/scr_state.ts";
import { bgmvolume, volume } from "../../../core/sound/sound.ts";
import { v_gamma } from "../../../core/client/view.ts";
import { Cbuf_AddText } from "../../../core/console/cmd.ts";
import { Con_ToggleConsole_f } from "../../../core/console/console.ts";
import {
  Cvar_SetValue,
  Cvar_VariableValue,
} from "../../../core/console/cvar.ts";
import { GL_LINEAR } from "../../../core/draw/gl_texfilter.ts";
import { gl_texfilter } from "../../../core/draw/gl_texfilter_state.ts";
import { host_timing } from "../../../core/host/host_state.ts";
import {
  K_DOWNARROW,
  K_ENTER,
  K_ESCAPE,
  K_LEFTARROW,
  K_RIGHTARROW,
  K_UPARROW,
  key_menu,
} from "../../../core/keys/keys.ts";
import { M_Menu_Advanced_f } from "./menu_advanced.ts";
import {
  M_DrawCharacter,
  M_DrawCheckbox,
  M_DrawPic,
  M_DrawSlider,
  M_DrawTransPic,
  M_Print,
  M_RowAt,
  M_SliderTapFraction,
  SLIDER_TAP_LEFT,
} from "./menu_draw.ts";
import { menu_game } from "./menu_game.ts";
import { M_Menu_Keys_f } from "./menu_keys.ts";
import {
  m_none,
  M_OnOff,
  m_options,
  M_Percent,
  M_Row,
  M_Screen,
  m_video,
  menu_state,
  type MenuScreen,
  setKeyDest,
} from "./menu_state.ts";
import { M_Menu_Touch_f } from "./menu_touch.ts";
import { qc_services } from "../qc_services.ts";

// OPTIONS MENU HELPERS

function M_AdjustSliders(dir: number) {
  qc_services.S_LocalSound("misc/menu3.wav");

  switch (m_options_cursor) {
    case 3: // texture filtering (port addition): flips the gl_texturemode
      // command between GLQuake's default and a nearest-texel mode
      Cbuf_AddText(
        gl_texfilter.gl_filter_max === GL_LINEAR ?
          "gl_texturemode GL_NEAREST_MIPMAP_LINEAR\n" :
          "gl_texturemode GL_LINEAR_MIPMAP_NEAREST\n",
      );
      break;

    case 4: // screen size
      Cvar_SetValue("viewsize", scr_viewsize.value + dir * 10);
      if (scr_viewsize.value < 30) {
        Cvar_SetValue("viewsize", 30);
      }
      if (scr_viewsize.value > 120) {
        Cvar_SetValue("viewsize", 120);
      }
      break;

    case 5: // gamma
      Cvar_SetValue("gamma", v_gamma.value - dir * 0.05);
      if (v_gamma.value < 0.5) {
        Cvar_SetValue("gamma", 0.5);
      }
      if (v_gamma.value > 1) {
        Cvar_SetValue("gamma", 1);
      }
      break;

    case 6: // mouse speed
      Cvar_SetValue("sensitivity", sensitivity.value + dir * 0.5);
      if (sensitivity.value < 1) {
        Cvar_SetValue("sensitivity", 1);
      }
      if (sensitivity.value > 11) {
        Cvar_SetValue("sensitivity", 11);
      }
      break;

    case 7: // music volume
      Cvar_SetValue("bgmvolume", bgmvolume.value + dir * 0.1);
      if (bgmvolume.value < 0) {
        Cvar_SetValue("bgmvolume", 0);
      }
      if (bgmvolume.value > 1) {
        Cvar_SetValue("bgmvolume", 1);
      }
      break;

    case 8: // sfx volume
      Cvar_SetValue("volume", volume.value + dir * 0.1);
      if (volume.value < 0) {
        Cvar_SetValue("volume", 0);
      }
      if (volume.value > 1) {
        Cvar_SetValue("volume", 1);
      }
      break;

    case 9: // always run
      // QuakeSpasm's cl_alwaysrun also counts as on, and turning off clears it
      if (cl_forwardspeed.value > 200 || cl_alwaysrun.value !== 0) {
        Cvar_SetValue("cl_alwaysrun", 0);
        Cvar_SetValue("cl_forwardspeed", 200);
        Cvar_SetValue("cl_backspeed", 200);
      } else {
        Cvar_SetValue("cl_forwardspeed", 400);
        Cvar_SetValue("cl_backspeed", 400);
      }

      break;

    case 10: // invert mouse
      Cvar_SetValue("m_pitch", -m_pitch.value);
      break;

    case 11: // lookspring
      Cvar_SetValue("lookspring", lookspring.value === 0 ? 1 : 0);
      break;

    case 12: // lookstrafe
      Cvar_SetValue("lookstrafe", lookstrafe.value === 0 ? 1 : 0);
      break;

    case 13: // crosshair
      Cvar_SetValue("crosshair", Cvar_VariableValue("crosshair") !== 0 ? 0 : 1);
      break;
  }
}

// OPTIONS MENU

/**
 * An options row: its stable id (web-only, M_MenuRows), the text as drawn
 * (M_Options_Draw pads it to line up) and, for a row with a value, how to read
 * it. The rows are in cursor order (M_Options_Key and M_AdjustSliders go by
 * index).
 */
interface OptionsRow {
  readonly id: string;
  readonly label: string;
  /** a toggle's state */
  readonly on?: () => boolean;
  /** a slider's position, 0 to 1 (M_DrawSlider clamps it) */
  readonly slider?: () => number;
}

const optionsRows: readonly OptionsRow[] = [
  { id: "options.controls", label: "    Customize controls" },
  { id: "options.console", label: "         Go to console" },
  { id: "options.reset", label: "     Reset to defaults" },
  {
    id: "options.texture_filtering",
    label: "     Texture Filtering",
    on: () => gl_texfilter.gl_filter_max === GL_LINEAR,
  },
  {
    id: "options.screen_size",
    label: "           Screen size",
    slider: () => (scr_viewsize.value - 30) / (120 - 30),
  },
  {
    id: "options.brightness",
    label: "            Brightness",
    slider: () => (1.0 - v_gamma.value) / 0.5,
  },
  {
    id: "options.mouse_speed",
    label: "           Mouse Speed",
    slider: () => (sensitivity.value - 1) / 10,
  },
  {
    id: "options.music_volume",
    label: "       CD Music Volume",
    slider: () => bgmvolume.value,
  },
  {
    id: "options.sound_volume",
    label: "          Sound Volume",
    slider: () => volume.value,
  },
  {
    id: "options.always_run",
    label: "            Always Run",
    on: () => cl_forwardspeed.value > 200 || cl_alwaysrun.value !== 0,
  },
  {
    id: "options.invert_mouse",
    label: "          Invert Mouse",
    on: () => m_pitch.value < 0,
  },
  {
    id: "options.lookspring",
    label: "            Lookspring",
    on: () => lookspring.value !== 0,
  },
  {
    id: "options.lookstrafe",
    label: "            Lookstrafe",
    on: () => lookstrafe.value !== 0,
  },
  {
    id: "options.crosshair",
    label: "             Crosshair",
    on: () => Cvar_VariableValue("crosshair") !== 0,
  },
  { id: "options.touch", label: "        Touch controls" },
  // Web-only: the Advanced pages (M_Advanced_*) for cvars that phone and
  // tablet players could otherwise only set from the console
  { id: "options.advanced", label: "              Advanced" },
  // Web-only: the Game data panel (src/platform/browser/userdata.ts), where a
  // player adds
  // their own registered or mission-pack paks and moves saves and demos
  { id: "options.game_data", label: "             Game data" },
  // Port addition: the main menu's Help row is C's Help again, so the
  // credits screen (attribution and source link) is reached from here,
  // which mouse and touch players can use without the console.
  { id: "options.credits", label: "               Credits" },
];
const OPTIONS_ITEMS = optionsRows.length;
let m_options_cursor = 0;

export function M_Menu_Options_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_options;
  menu_state.m_entersound = true;
}

function M_Options_Draw() {
  M_DrawTransPic(16, 4, qc_services.Draw_CachePic(menu_game.pics.plaque));
  const p = qc_services.Draw_CachePic(menu_game.pics.options);
  M_DrawPic((320 - (p !== null ? p.width : 0)) / 2, 4, p);

  for (let i = 0; i < OPTIONS_ITEMS; i++) {
    const row = optionsRows[i];
    const y = 32 + i * 8;
    M_Print(16, y, row.label);
    if (row.slider !== undefined) M_DrawSlider(220, y, row.slider());
    else if (row.on !== undefined) M_DrawCheckbox(220, y, row.on());
  }

  // cursor
  M_DrawCharacter(
    200,
    32 + m_options_cursor * 8,
    12 + ((Math.floor(host_timing.realtime * 4)) & 1),
  );
}

// QuakeSpasm menu.c OPT_DEFAULTS: asks, then resets the archived cvars and
// runs default.cfg, which unbinds all. exec adds the web defaults as at first
// run (host.ts Host_ExecFilter). C's prompt also gives up after 15 s.
function M_Options_ResetDefaults() {
  menu_state.m_modal_time = host_timing.realtime;
  SCR_ModalMessage(
    "This will reset all controls\nand stored cvars. Continue? (y/n)\n",
    function (yes) {
      if (yes) {
        Cbuf_AddText("resetcfg\n");
        Cbuf_AddText("exec default.cfg\n");
      }
    },
  );
}

function M_Options_Key(key: number) {
  switch (key) {
    case K_ESCAPE:
      menu_game.M_Menu_Main_f();
      break;
    case K_ENTER:
      menu_state.m_entersound = true;
      switch (m_options_cursor) {
        case 0:
          M_Menu_Keys_f();
          break;
        case 1:
          menu_state.m_state = m_none;
          Con_ToggleConsole_f();
          break;
        case 14:
          M_Menu_Touch_f();
          break;
        case 15:
          M_Menu_Advanced_f();
          break;
        case 16:
          Cbuf_AddText("menu_gamedata\n");
          break;
        case 17:
          menu_game.M_Menu_Credits_f();
          break;
        case 2:
          M_Options_ResetDefaults();
          break;
        default:
          M_AdjustSliders(1);
          break;
      }

      break;
    case K_UPARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_options_cursor--;
      if (m_options_cursor < 0) {
        m_options_cursor = OPTIONS_ITEMS - 1;
      }
      break;
    case K_DOWNARROW:
      qc_services.S_LocalSound("misc/menu1.wav");
      m_options_cursor++;
      if (m_options_cursor >= OPTIONS_ITEMS) {
        m_options_cursor = 0;
      }
      break;
    case K_LEFTARROW:
      M_AdjustSliders(-1);
      break;
    case K_RIGHTARROW:
      M_AdjustSliders(1);
      break;
  }
}

// Set an Options slider (rows 4 to 8) from a fraction of its range
function M_Options_SetSlider(item: number, r: number) {
  qc_services.S_LocalSound("misc/menu3.wav");

  switch (item) {
    case 4: // screen size, 30 to 120 in steps of 10
      Cvar_SetValue("viewsize", 30 + Math.round(r * 9) * 10);
      break;
    case 5: // gamma, 1 (dark) to 0.5 (bright)
      Cvar_SetValue("gamma", Math.round((1 - r * 0.5) * 20) / 20);
      break;
    case 6: // mouse speed, 1 to 11 in steps of 0.5
      Cvar_SetValue("sensitivity", 1 + Math.round(r * 20) / 2);
      break;
    case 7: // music volume
      Cvar_SetValue("bgmvolume", Math.round(r * 10) / 10);
      break;
    case 8: // sound volume
      Cvar_SetValue("volume", Math.round(r * 10) / 10);
      break;
  }
}

function M_OptionsRow(row: OptionsRow) {
  if (row.slider !== undefined) {
    return M_Row(row.id, row.label, "slider", M_Percent(row.slider()));
  }
  if (row.on !== undefined) {
    return M_Row(row.id, row.label, "toggle", M_OnOff(row.on()));
  }
  return M_Row(row.id, row.label);
}

export const optionsScreen: MenuScreen = M_Screen({
  draw: M_Options_Draw,
  key: M_Options_Key,
  rowAt: (vy, slack) => M_RowAt(vy, 32, 8, OPTIONS_ITEMS, slack),
  hover: (row) => {
    m_options_cursor = row;
  },
  click: (row, vx) => {
    m_options_cursor = row;

    // Tapping on a slider sets it there (Enter only ever raises it)
    if (row >= 4 && row <= 8 && vx >= SLIDER_TAP_LEFT) {
      M_Options_SetSlider(row, M_SliderTapFraction(vx));
      return;
    }

    M_Options_Key(K_ENTER);
  },
  cursor: () => m_options_cursor,
  dense: true,
  rows: () => optionsRows.map(M_OptionsRow),
});

// VIDEO MENU (stub)

export function M_Menu_Video_f(): void {
  setKeyDest(key_menu);
  menu_state.m_state = m_video;
  menu_state.m_entersound = true;
}

function M_Video_Draw() {
  M_Print(16, 32, "Video settings not available in browser");
}

function M_Video_Key(key: number) {
  if (key === K_ESCAPE) {
    M_Menu_Options_f();
  }
}

export const videoScreen: MenuScreen = M_Screen({
  draw: M_Video_Draw,
  key: M_Video_Key,
});
